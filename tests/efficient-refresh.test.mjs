import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm, stat } from 'node:fs/promises';
import { createServer as netServer } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { RevisionJournal, reportContentFingerprint } from '../server/report-revisions.mjs';
import { TrackerStore } from '../server/tracker.mjs';
import { SOURCES } from '../server/feeds.mjs';

const NOW=Date.now();
const iso=n=>new Date(n).toISOString();
const record=(n)=>({
  id:`fixture-${n}`,kind:'breach',kindGroup:'BREACH',typeLabel:'BREACH',
  title:`Canadian firm ${n} confirms a data breach (synthetic test only)`,
  headline:`Canadian firm ${n} confirms a data breach (synthetic test only)`,
  summary:Array.from({length:8},(_,i)=>createHash('sha256').update(`synthetic-only-${n}-${i}`).digest('hex')).join(' '),
  reportedAt:iso(NOW-(700-n)*60_000),firstSeenAt:iso(NOW-(700-n)*60_000+1000),reportDateStatus:'published',
  sourceId:'the-record',source:{id:'the-record',name:'The Record',homepage:'https://therecord.media/',url:`https://therecord.media/private-test-${n}`},
  verification:{status:'reported',label:'PUBLIC REPORT',note:'Synthetic regression fixture; not public data'},
  location:null, country:null, countryCode:null, group:null, victim:null, sector:null, dataSize:null
});
const data=Array.from({length:700},(_,i)=>record(i));
const snapshot=(incidents=data,overrides={})=>({loading:false,generatedAt:iso(NOW-5000),
  sources:[{id:'the-record',status:'online',lastSuccessAt:iso(NOW-10000)}],
  stats:{total:incidents.length},collector:{ready:true,bootstrapComplete:true,seedStatus:'local-seed'},
  defensiveAlerts:null,sensorSummary:null,incidents,...overrides});
const wire=value=>Buffer.from(JSON.stringify(value));
const compressed=value=>brotliCompressSync(wire(value),{params:{[constants.BROTLI_PARAM_QUALITY]:4}}).length;

test('inventory revision ignores poll-only updatedAt and property order, refreshes health, and emits atomic changed/pruned records',t=>{
  const journal=new RevisionJournal();
  assert.equal(journal.publish(data),true);
  const initial=journal.response(snapshot(),null);
  const cursor=initial.revision;
  assert.equal(initial.mode,'full');
  assert.match(cursor,/^r1-[a-f0-9]{64}$/);
  assert.match(initial.epoch,/^[a-f0-9]{16}$/);
  const reordered=[...data].reverse().map(report=>({...report,updatedAt:iso(NOW)}));
  assert.equal(journal.publish(reordered),false);
  const nextSources=[{id:'the-record',status:'degraded',lastSuccessAt:iso(NOW-10000),lastAttemptAt:iso(NOW),lastErrorAt:iso(NOW)}];
  const unchanged=journal.response(snapshot(reordered,{generatedAt:iso(NOW),sources:nextSources}),cursor);
  assert.equal(unchanged.mode,'unchanged');
  assert.equal(unchanged.baseRevision,cursor);
  assert.equal(unchanged.revision,cursor);
  assert.deepEqual(unchanged.sources,nextSources);
  assert.equal(unchanged.generatedAt,iso(NOW));
  assert.equal('incidents' in unchanged,false);
  assert.equal('upserts' in unchanged,false);
  assert.equal('removedIds' in unchanged,false);
  const changed={...data[699],title:'Canadian firm confirms corrected breach figures'};
  const newReport=record(700);
  const final=[...data.slice(1,699),changed,newReport];
  assert.equal(journal.publish(final),true);
  const delta=journal.response(snapshot(final),cursor);
  assert.equal(delta.mode,'delta');assert.equal(delta.baseRevision,cursor);
  assert.notEqual(delta.revision,cursor);
  assert.deepEqual(delta.removedIds,['fixture-0']);
  assert.deepEqual(delta.upserts.map(i=>i.id),['fixture-699','fixture-700']);
  const restored=new Map(initial.incidents.map(i=>[i.id,i]));
  for(const id of delta.removedIds)restored.delete(id);
  for(const incident of delta.upserts)restored.set(incident.id,incident);
  assert.deepEqual([...restored.values()].sort((a,b)=>a.id.localeCompare(b.id)),[...final].sort((a,b)=>a.id.localeCompare(b.id)));
  assert.equal(restored.size,700);
  const sizes={full:wire(initial).length,unchanged:wire(unchanged).length,delta:wire(delta).length,
    fullBrotli:compressed(initial),unchangedBrotli:compressed(unchanged),deltaBrotli:compressed(delta),
    fullGzip:gzipSync(wire(initial)).length,unchangedGzip:gzipSync(wire(unchanged)).length};
  assert.ok(sizes.unchanged<sizes.full/100);
  assert.ok(sizes.unchangedBrotli<sizes.fullBrotli/20);
  assert.ok(sizes.deltaBrotli<sizes.fullBrotli/20);
  t.diagnostic(JSON.stringify(sizes));
});

test('revision history bounded, old cursor reset/restart full, pending cannot erase inventory',()=>{
  const journal=new RevisionJournal({historyLimit:2,epoch:'fixtureEpoch1'});
  journal.publish(data.slice(0,1));
  const first=journal.revision;
  journal.publish(data.slice(0,2));
  const second=journal.revision;
  journal.publish(data.slice(0,3));
  assert.equal(journal.history.size,2);
  assert.equal(journal.response(snapshot(data.slice(0,3)),first).mode,'full');
  assert.equal(journal.response(snapshot(data.slice(0,3)),second).mode,'delta');
  const next=new RevisionJournal({epoch:'fixtureEpoch2'});
  next.publish(data.slice(0,4));
  const reset=next.response(snapshot(data.slice(0,4)),journal.revision);
  assert.equal(reset.mode,'full');
  assert.equal(reset.epoch,'fixtureEpoch2');
  const pending=journal.response(snapshot([],{loading:true,collector:{ready:false}}),first);
  assert.equal(pending.mode,'pending');
  assert.equal(pending.revision,null);
  assert.equal('incidents' in pending,false);
  assert.equal('upserts' in pending,false);
  assert.equal('removedIds' in pending,false);
  assert.notEqual(reportContentFingerprint(data[0]),reportContentFingerprint({...data[0],verification:{status:'unverified-claim'}}));
  assert.equal(reportContentFingerprint(data[0]),reportContentFingerprint(Object.fromEntries(Object.entries(data[0]).reverse())));
});

function feedItem(title,url,date,summary='Synthetic local test report'){
  return `<item><title>${title}</title><link>${url}</link><pubDate>${date}</pubDate><description>${summary}</description></item>`;
}
function rss(items=[]){return `<rss version="2.0"><channel><title>Synthetic test only</title>${items.join('')}</channel></rss>`;}

test('TrackerStore does not bump updatedAt on identical normalized content, while source freshness and genuine corrections advance',async()=>{
  const source=SOURCES.find(s=>s.id==='the-record');
  let t=NOW;
  let title='Canadian firm confirms a data breach';
  const store=new TrackerStore({sources:[source],now:()=>new Date(t),
    fetchImpl:async()=>new Response(rss([feedItem(title,'https://therecord.media/synthetic-correction',iso(NOW-10000),'Unchanged publisher summary')])),
    translator:{translateIncidents:async reports=>{
      // Simulate a normalizer having to sanitize/canonicalize text again
      // before each comparison. The final public report does not change.
      for(const report of reports){report.summary='Normalized synthetic summary';report.translation={status:'source-english'};}
      return {};
    }}
  });
  const once=await store.pollSource(source);
  assert.equal(once.added.length,1);
  const first=store.sortedIncidents()[0];
  t+=60_000;
  const repeated=await store.pollSource(source);
  assert.equal(repeated.refreshed.length,0,'updatedAt alone must not look like corrected content');
  assert.equal(store.sortedIncidents()[0],first);
  assert.equal(store.sourceStatusList()[0].lastSuccessAt,iso(t));
  title='Canadian firm confirms a data breach following investigation';t+=60_000;
  const corrected=await store.pollSource(source);
  assert.equal(corrected.refreshed.length,1);
  assert.equal(store.sortedIncidents()[0].firstSeenAt,first.firstSeenAt);
  assert.equal(store.sortedIncidents()[0].updatedAt,iso(t));
});

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function freePort(){
  const server=netServer();
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port=server.address().port;
  await new Promise(resolve=>server.close(resolve));
  return port;
}

test('actual localhost sync HTTP entry sends only upserts/removals on new reports, retains partial failures and legacy API',async t=>{
  // This child process uses a synthetic, private temp seed and a fetch shim:
  // no publisher, translation, defensive catalog, or SANS network calls.
  const folder=await mkdtemp(path.join(os.tmpdir(),'threatsphere-sync-test-'));
  const port=await freePort();
  const date=iso(NOW-180_000), day=date.slice(0,10);
  const seed=snapshot(data,{generatedAt:date,
    sources:SOURCES.map(source=>({id:source.id,name:source.name,label:source.label,status:'online',lastSuccessAt:date,lastAttemptAt:date,lastErrorAt:null})),
    defensiveAlerts:{status:'current',catalogCount:5,latestAddedDate:day,checkedAt:date,lastAttemptAt:date},
    sensorSummary:{source:'sans-isc-dshield-daily',status:'ok',lastAttemptAt:date,lastSuccessAt:date,retryAfterAt:null,rows:[{date:day,records:5,sources:4,targets:3}]}
  });
  const seedFile=path.join(folder,'seed.json'), shim=path.join(folder,'fetch.mjs');
  await writeFile(seedFile,JSON.stringify(seed));
  const realSource=SOURCES.find(s=>s.id==='the-record');
  const failingSource=SOURCES.find(s=>s.id==='securityweek');
  const newDate=iso(NOW-1000);
  const corrected=rss([
    feedItem('Canadian firm confirms a corrected data breach in test fixture',data[699].source.url,data[699].reportedAt,'Corrected test-only summary.'),
    feedItem('Canadian firm confirms a new data breach in test fixture','https://therecord.media/new-private-test',newDate,'New synthetic report.')
  ]);
  const wait=2200;
  await writeFile(shim,`globalThis.fetch=async(url)=>{await new Promise(r=>setTimeout(r,${wait}));const s=String(url);if(s===${JSON.stringify(realSource.url)})return new Response(${JSON.stringify(corrected)});if(s===${JSON.stringify(failingSource.url)})return new Response('synthetic failure',{status:503});return new Response(${JSON.stringify(rss())});};`);
  const root=fileURLToPath(new URL('../',import.meta.url));
  const child=spawn(process.execPath,['--import',pathToFileURL(shim).href,'server.mjs'],{cwd:root,env:{...process.env,HOST:'127.0.0.1',PORT:String(port),THREATSPHERE_SEED_FILE:seedFile},stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
  const base=`http://127.0.0.1:${port}`;
  const poll=async(fn,timeout=6000)=>{const until=Date.now()+timeout;while(Date.now()<until){try{const x=await fn();if(x)return x;}catch{/* waiting for local test process */}await sleep(70);}throw Error(logs||'Local mock collector not ready');};
  try{
    const first=await poll(async()=>{
      const r=await fetch(base+'/api/incidents?sync=1',{headers:{Origin:'https://hattyhats.github.io'}});
      const payload=await r.json();
      if(payload.mode==='full'&&payload.collector.seedStatus==='local-seed')return {r,payload};
    });
    assert.equal(first.payload.incidents.length,700);
    assert.equal(first.r.headers.get('access-control-allow-origin'),'https://hattyhats.github.io');
    assert.equal(first.payload.generatedAt,date);
    const cursor=first.payload.revision;
    const pre=await fetch(base+`/api/incidents?sync=1&revision=${cursor}`).then(r=>r.json());
    assert.equal(pre.mode,'unchanged');
    assert.equal('incidents' in pre,false);
    const delta=await poll(async()=>{
      const payload=await fetch(base+`/data/snapshot.json?sync=1&revision=${cursor}`).then(r=>r.json());
      return payload.mode==='delta'&&payload.collector.bootstrapComplete?payload:null;
    });
    assert.equal(delta.baseRevision,cursor);
    assert.equal(delta.upserts.length,2);
    assert.equal(delta.removedIds.length,1);
    assert.deepEqual(delta.removedIds,['fixture-0']);
    assert.ok(delta.upserts.some(report=>report.id==='fixture-699'&&report.firstSeenAt===data[699].firstSeenAt));
    assert.equal(delta.stats.total,700);
    assert.equal(delta.sources.find(s=>s.id===failingSource.id).status,'degraded');
    assert.equal(delta.sources.find(s=>s.id===failingSource.id).lastSuccessAt,date);
    const unchanged=await fetch(base+`/api/incidents?sync=1&revision=${delta.revision}`).then(r=>r.json());
    assert.equal(unchanged.mode,'unchanged');
    assert.equal(unchanged.baseRevision,delta.revision);
    assert.ok(wire(unchanged).length<wire(first.payload).length/50);
    assert.ok(wire(delta).length<wire(first.payload).length/30);
    const old=await fetch(base+'/api/incidents').then(r=>r.json());
    assert.equal(old.incidents.length,700);
    assert.equal('protocol' in old,false);
    assert.equal((await fetch(base+'/api/incidents?sync=1&revision=x&revision=y')).status,400);
    assert.equal((await fetch(base+'/api/incidents?sync=1&revision='+ 'x'.repeat(130))).status,400);
    const unknown=await fetch(base+'/api/incidents?sync=1&revision=r1-'+ '0'.repeat(64)).then(r=>r.json());
    assert.equal(unknown.mode,'full');
    assert.equal(unknown.revision,delta.revision);
    assert.equal(unknown.epoch,first.payload.epoch);
    // PWA artifacts may be delivered by a parallel task; when present verify
    // that the actual server grants only their explicit root routes.
    for(const [file,mime] of [['manifest.webmanifest',/^application\/manifest\+json/],['sw.js',/javascript/]]){
      try{await stat(path.join(root,file));}catch{continue;}
      const r=await fetch(base+'/'+file);
      assert.equal(r.status,200);assert.match(r.headers.get('content-type'),mime);
      assert.match(r.headers.get('cache-control'),/no-cache/);
    }
    t.diagnostic(`HTTP synthetic 700-report full ${wire(first.payload).length} bytes; unchanged ${wire(unchanged).length}; two-upsert/one-removal delta ${wire(delta).length}.`);
  } finally {
    child.kill('SIGTERM');
    if(child.exitCode===null)await Promise.race([new Promise(resolve=>child.once('exit',resolve)),sleep(2000)]);
    if(child.exitCode===null)child.kill('SIGKILL');
    await rm(folder,{recursive:true,force:true});
  }
});
