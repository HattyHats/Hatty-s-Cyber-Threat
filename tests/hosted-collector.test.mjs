import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer as netServer } from 'node:net';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOURCES } from '../server/feeds.mjs';
import { PUBLIC_SEED_URL, PUBLIC_ORIGIN, loadCollectorSeed, validateCollectorSeed,
  seededPollDelay, publicCors, allowPreflight } from '../server/hosted-bootstrap.mjs';

const NOW=Date.now();
const iso=n=>new Date(n).toISOString();
const day=iso(NOW).slice(0,10);
const makeSeed=(at=NOW-1000)=>({
  loading:false,generatedAt:iso(at),stats:{},
  sources:SOURCES.map(source=>({id:source.id,name:source.name,label:source.label,status:'online',
    lastSuccessAt:iso(at),lastAttemptAt:iso(at),lastErrorAt:null,itemCount:1,accepted:1})),
  incidents:[{
    id:'fixture-report-not-public',kind:'cyberattack',kindGroup:'CYBERATTACK',typeLabel:'CYBERATTACK',
    title:'Test organization reports cyberattack — fixture only',headline:'Test fixture only',summary:'Private test fixture, not a real report',
    reportedAt:iso(at-60_000),firstSeenAt:iso(at-30_000),reportDateStatus:'published',sourceId:'the-record',
    source:{id:'the-record',name:'The Record',url:'https://therecord.media/fixture-only',homepage:'https://therecord.media/'},
    verification:{status:'reported',label:'PUBLIC REPORT'},location:null
  }],
  defensiveAlerts:{status:'current',catalogCount:10,latestAddedDate:day,catalogPublishedAt:iso(at),checkedAt:iso(at),lastAttemptAt:iso(at)},
  sensorSummary:{source:'sans-isc-dshield-daily',status:'ok',lastAttemptAt:iso(at),lastSuccessAt:iso(at),retryAfterAt:null,
    rows:[{date:day,records:5,sources:4,targets:3}]}
});

test('only fixed trusted public archive is fetched; seed retains timestamps and accepts no unbounded or malformed response',async()=>{
  const seed=makeSeed();
  let called;
  const result=await loadCollectorSeed({remote:true,now:NOW,fetchImpl:async(url,opts)=>{
    called=url;assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');
    return new Response(JSON.stringify(seed),{headers:{'Content-Type':'application/json'}});
  }});
  assert.equal(called,PUBLIC_SEED_URL);
  assert.equal(result.status,'archive-seed');
  assert.equal(result.snapshot.generatedAt,seed.generatedAt);
  assert.equal(result.snapshot.incidents[0].firstSeenAt,seed.incidents[0].firstSeenAt);
  assert.deepEqual(result.snapshot.sources.map(s=>s.lastSuccessAt),seed.sources.map(s=>s.lastSuccessAt));
  for(const response of [
    new Response('<html>Blocked</html>',{headers:{'Content-Type':'text/html'}}),
    new Response('{}'),
    new Response(JSON.stringify({...seed,generatedAt:iso(NOW+120_000)})),
    new Response('{}',{headers:{'Content-Length':'5000000'}}),
    new Response('Unavailable',{status:503})
  ]){
    const rejected=await loadCollectorSeed({remote:true,now:NOW,fetchImpl:async()=>response});
    assert.equal(rejected.snapshot,null);
    assert.equal(rejected.status,'unavailable');
  }
  const invalidLocal=await loadCollectorSeed({localFile:'/not-a-real-test-path',remote:true,now:NOW,
    io:{stat:async()=>{throw Error('missing');}},fetchImpl:async()=>{assert.fail('Explicit private seed must not forward to arbitrary URL');}});
  assert.equal(invalidLocal.snapshot,null);
});

test('stale archive data stays stale and invalid source time cannot become online',()=>{
  const stale=makeSeed(NOW-2*60*60_000);
  const result=validateCollectorSeed(stale,NOW);
  assert.equal(result.generatedAt,stale.generatedAt);
  assert.equal(result.sources[0].lastSuccessAt,stale.sources[0].lastSuccessAt);
  assert.equal(seededPollDelay(result.sources[0],60_000,NOW),0);
  assert.ok(seededPollDelay(makeSeed().sources[0],60_000,NOW)>0);
  const bad=makeSeed();bad.sources[0].lastSuccessAt='not a timestamp';
  assert.equal(validateCollectorSeed(bad,NOW).sources[0].status,'connecting');
  assert.throws(()=>validateCollectorSeed({...bad,loading:true},NOW),/Invalid/);
});

test('CORS exact GitHub origin and one explicit loopback only; no credentials or non-read preflight',()=>{
  const dev='http://127.0.0.1:41999';
  assert.deepEqual(publicCors(PUBLIC_ORIGIN,dev),{allowed:true,headers:{Vary:'Origin','Access-Control-Allow-Origin':PUBLIC_ORIGIN}});
  assert.equal(publicCors(dev,dev).allowed,true);
  assert.equal(publicCors('http://127.0.0.1:42001',dev).allowed,false);
  assert.equal(publicCors(dev).allowed,false);
  for(const origin of ['https://hattyhats.github.io.evil.test','https://evil.test','null','https://hattyhats.github.io/','https://user@hattyhats.github.io']){
    assert.equal(publicCors(origin,dev).allowed,false);
  }
  assert.equal(publicCors('https://evil.test','https://evil.test').allowed,false);
  assert.equal(publicCors(undefined,dev).allowed,true);
  const req=(method,headers='')=>({headers:{origin:PUBLIC_ORIGIN,'access-control-request-method':method,'access-control-request-headers':headers}});
  assert.equal(allowPreflight(req('GET','Accept')),true);
  assert.equal(allowPreflight(req('HEAD')),true);
  assert.equal(allowPreflight(req('POST')),false);
  assert.equal(allowPreflight(req('GET','Authorization')),false);
});

async function getEphemeralPort(){
  const server=netServer();
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  return port;
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

test('private collector HTTP entry serves valid seeded history, health, GET/HEAD/CORS, and rejects writes/unknown routes',async()=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'threatsphere-hosted-test-'));
  const port=await getEphemeralPort();
  const seed=makeSeed(Date.now()-1000);
  const seedFile=path.join(folder,'seed.json');
  await writeFile(seedFile,JSON.stringify(seed));
  const dev='http://127.0.0.1:41999';
  const root=fileURLToPath(new URL('../',import.meta.url));
  const child=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,HOST:'127.0.0.1',PORT:String(port),
    THREATSPHERE_SEED_FILE:seedFile,THREATSPHERE_DEV_ORIGIN:dev},stdio:['ignore','pipe','pipe']});
  let logs='';
  child.stdout.on('data',b=>{logs+=String(b);});child.stderr.on('data',b=>{logs+=String(b);});
  const base=`http://127.0.0.1:${port}`;
  try{
    let healthy;
    for(let i=0;i<50;i++){
      try{const response=await fetch(base+'/api/health');const data=await response.json();
        if(data.ready && data.collector.bootstrapComplete){healthy=data;break;}}catch{/* starting */}
      await sleep(100);
    }
    assert.ok(healthy,logs);
    assert.equal(healthy.ok,true);
    assert.equal(healthy.collector.seedStatus,'local-seed');
    assert.equal(healthy.generatedAt,seed.generatedAt,'request time must not overwrite archive generation');
    assert.equal(healthy.collector.lastCollectionAt,null);
    assert.equal(healthy.collectorSourcesPolled,0,'recent seed prevents redundant upstream polls');
    const reportResponse=await fetch(base+'/api/incidents',{headers:{Origin:PUBLIC_ORIGIN}});
    assert.equal(reportResponse.status,200);
    assert.match(reportResponse.headers.get('content-type'),/^application\/json/);
    assert.equal(reportResponse.headers.get('access-control-allow-origin'),PUBLIC_ORIGIN);
    assert.equal(reportResponse.headers.get('access-control-allow-credentials'),null);
    assert.match(reportResponse.headers.get('vary'),/Origin/);
    const report=await reportResponse.json();
    assert.equal(report.generatedAt,seed.generatedAt);
    assert.equal(report.incidents[0].id,seed.incidents[0].id);
    assert.equal(report.incidents[0].firstSeenAt,seed.incidents[0].firstSeenAt);
    assert.ok(report.sources.every(s=>s.transport==='archive-seed'&&s.lastSuccessAt===seed.generatedAt));
    assert.equal(report.sensorSummary.lastAttemptAt,seed.sensorSummary.lastAttemptAt);
    const head=await fetch(base+'/data/snapshot.json',{method:'HEAD',headers:{Origin:dev}});
    assert.equal(head.status,200);assert.equal(head.headers.get('access-control-allow-origin'),dev);
    assert.equal(await head.text(),'');
    const preflight=await fetch(base+'/api/incidents',{method:'OPTIONS',headers:{Origin:PUBLIC_ORIGIN,'Access-Control-Request-Method':'GET','Access-Control-Request-Headers':'Accept'}});
    assert.equal(preflight.status,204);
    assert.equal(preflight.headers.get('access-control-allow-methods'),'GET, HEAD, OPTIONS');
    const denied=await fetch(base+'/api/incidents',{headers:{Origin:'https://unapproved.test'}});
    assert.equal(denied.status,403);assert.equal(denied.headers.get('access-control-allow-origin'),null);
    assert.equal((await fetch(base+'/api/incidents',{method:'POST',headers:{Origin:PUBLIC_ORIGIN}})).status,405);
    assert.equal((await fetch(base+'/api/unknown')).status,404);
    assert.equal((await fetch(base+'/server.mjs')).status,404);
    assert.equal((await fetch(base+'/')).status,200);
  } finally {
    child.kill('SIGTERM');
    if(child.exitCode===null) await Promise.race([new Promise(resolve=>child.once('exit',resolve)),sleep(1800)]);
    if(child.exitCode===null) child.kill('SIGKILL');
    await rm(folder,{recursive:true,force:true});
  }
});
