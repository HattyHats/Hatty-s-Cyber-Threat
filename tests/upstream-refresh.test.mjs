import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { TrackerStore, parseRetryAfter, sourceFailureDelay, sourceDueDelay, sourcePollDelay, sourceTimerDelay, MAX_RETRY_AFTER_MS } from '../server/tracker.mjs';
import { seededPollDelay } from '../server/hosted-bootstrap.mjs';
import { RevisionJournal } from '../server/report-revisions.mjs';
import { SOURCES } from '../server/feeds.mjs';

const NOW=Date.parse('2026-12-31T20:00:00.000Z');
const iso=t=>new Date(t).toISOString();
const source=SOURCES.find(s=>s.id==='the-record');
const url='https://therecord.media/test-fixture-only';
const fixture=(title='Canadian firm confirms a data breach')=>
  `<rss version="2.0"><channel><title>Private synthetic test</title><item><title>${title}</title><link>${url}</link><description>Local test fixture only, not a public incident.</description><pubDate>${iso(NOW-60000)}</pubDate></item></channel></rss>`;
const empty='<rss version="2.0"><channel><title>Private test</title></channel></rss>';
const state=store=>store.sourceStatusList()[0];
const headers={'ETag':'W/"fixture-v1"','Last-Modified':new Date(NOW-60_000).toUTCString(),'Content-Type':'application/rss+xml'};

test('validated 200 -> conditional 304 preserves records, exact times, revision, translation and counts; genuine 200 correction updates',async()=>{
  let t=NOW, calls=[], step=0, translations=0;
  const store=new TrackerStore({sources:[source],now:()=>new Date(t),
    translator:{translateIncidents:async items=>{translations++;for(const i of items)i.translation={status:'source-english'};return {};}},
    fetchImpl:async(_url,options)=>{
      calls.push(options.headers);step++;
      if(step===1)return new Response(fixture(),{headers});
      if(step===2)return new Response(null,{status:304,headers:{ETag:headers.ETag}});
      return new Response(fixture('Canadian firm confirms corrected data breach following investigation'),{headers:{ETag:'"fixture-v2"'}});
    }});
  const first=await store.pollSource(source);
  assert.equal(first.ok,true);assert.equal(first.added.length,1);
  assert.equal(calls[0]['If-None-Match'],undefined);
  assert.equal(state(store).lastHttpStatus,200);
  const before=store.sortedIncidents()[0], oldState=state(store);
  const journal=new RevisionJournal();journal.publish(store.sortedIncidents());const cursor=journal.revision;
  t+=source.intervalMs;
  const check=await store.pollSource(source,{respectSchedule:true});
  assert.equal(check.ok,true);assert.equal(check.notModified,true);
  assert.equal(calls[1]['If-None-Match'],headers.ETag);
  assert.equal(calls[1]['If-Modified-Since'],headers['Last-Modified']);
  assert.equal(annotations(check),0);
  assert.equal(translations,1);
  assert.equal(store.sortedIncidents()[0],before);
  assert.equal(state(store).lastPayloadAt,oldState.lastPayloadAt);
  assert.equal(state(store).lastSuccessAt,iso(t));
  assert.equal(state(store).lastHttpStatus,304);
  assert.equal(state(store).accepted,oldState.accepted);
  assert.equal(state(store).itemCount,oldState.itemCount);
  assert.equal(journal.publish(store.sortedIncidents()),false);
  assert.equal(journal.revision,cursor);
  t+=source.intervalMs;
  const corrected=await store.pollSource(source,{respectSchedule:true});
  assert.equal(corrected.refreshed.length,1);
  const after=store.sortedIncidents()[0];
  assert.equal(after.id,before.id);assert.equal(after.firstSeenAt,before.firstSeenAt);
  assert.equal(after.reportedAt,before.reportedAt);assert.equal(after.updatedAt,iso(t));
  assert.equal(state(store).httpCache.etag,'"fixture-v2"');
  assert.equal(state(store).lastPayloadAt,iso(t));
  assert.equal(journal.publish(store.sortedIncidents()),true);
});
function annotations(result){return result.added.length+result.refreshed.length;}

test('archive restores public validators tied to exact source; unsolicited/mismatched 304 never marks source successful',async()=>{
  let t=NOW;
  const initial=new TrackerStore({sources:[source],now:()=>new Date(t),translator:null,fetchImpl:async()=>new Response(fixture(),{headers})});
  await initial.pollSource(source);
  const prior=initial.getSnapshot();t+=source.intervalMs;
  let requestHeaders;
  const restarted=new TrackerStore({previousSnapshot:prior,sources:[source],now:()=>new Date(t),translator:null,
    fetchImpl:async(_u,options)=>{requestHeaders=options.headers;return new Response(null,{status:304});}});
  assert.equal((await restarted.pollSource(source,{respectSchedule:true})).notModified,true);
  assert.equal(requestHeaders['If-None-Match'],headers.ETag);
  assert.equal(restarted.sortedIncidents()[0].firstSeenAt,prior.incidents[0].firstSeenAt);
  const changedSource={...source,url:source.url+'-changed-test'};
  const mismatch=new TrackerStore({previousSnapshot:prior,sources:[changedSource],now:()=>new Date(t),translator:null,
    fetchImpl:async(_u,options)=>{assert.equal(options.headers['If-None-Match'],undefined);return new Response(null,{status:304});}});
  const bad=await mismatch.pollSource(changedSource);
  assert.equal(bad.ok,false);assert.match(bad.error,/Unexpected 304/);
  assert.equal(state(mismatch).status,'degraded');
  assert.equal(state(mismatch).lastSuccessAt,prior.sources[0].lastSuccessAt);
  const unseeded=new TrackerStore({sources:[source],now:()=>new Date(t),translator:null,fetchImpl:async()=>new Response(null,{status:304})});
  assert.equal((await unseeded.pollSource(source)).ok,false);
  assert.equal(state(unseeded).lastSuccessAt,null);
  assert.equal(state(unseeded).status,'offline');
});

test('malformed 200 never overwrites the validator, redirect never caches a different resource, absent validators clear old cache',async()=>{
  let t=NOW, step=0;
  const seen=[];
  const store=new TrackerStore({sources:[source],now:()=>new Date(t),translator:null,
    fetchImpl:async(_u,o)=>{seen.push(o.headers);step++;
      if(step===1)return new Response(fixture(),{headers});
      if(step===2)return new Response('<rss><invalid>',{headers:{ETag:'"bad"'}});
      if(step===3)return new Response(null,{status:304});
      if(step===4)return new Response(fixture());
      const redirect=new Response(fixture(),{headers});
      Object.defineProperty(redirect,'url',{value:'https://therecord.media/other-feed'});
      return redirect;
    }});
  await store.pollSource(source);t+=source.intervalMs;
  assert.equal((await store.pollSource(source)).ok,false);
  assert.equal(state(store).httpCache.etag,headers.ETag);
  assert.equal(state(store).lastPayloadAt,iso(NOW));t+=source.intervalMs;
  assert.equal((await store.pollSource(source)).notModified,true);
  assert.equal(seen[2]['If-None-Match'],headers.ETag);
  t+=source.intervalMs;
  assert.equal((await store.pollSource(source)).ok,true);
  assert.equal(state(store).httpCache,null);t+=source.intervalMs;
  assert.equal((await store.pollSource(source)).ok,true);
  assert.equal(seen[4]['If-None-Match'],undefined);
  assert.equal(state(store).httpCache,null);
});

test('failed translation remains labelled, periodic unconditional request retries after 30m instead of refetching every minute',async()=>{
  let t=NOW, requests=[], translated=0;
  const store=new TrackerStore({sources:[source],now:()=>new Date(t),fetchImpl:async(_u,o)=>{
    requests.push(o.headers);
    return o.headers['If-None-Match']?new Response(null,{status:304}):new Response(fixture(),{headers});
  },translator:{translateIncidents:async items=>{
    translated++;if(translated===1)throw Error('Synthetic translation failure');
    for(const i of items)i.translation={status:'source-english',translated:false};return {};
  }}});
  await store.pollSource(source);
  assert.equal(store.sortedIncidents()[0].translation.status,'failed');
  t+=source.intervalMs;
  assert.equal((await store.pollSource(source)).notModified,true);
  assert.equal(translated,1);
  t=NOW+30*60_000;
  const retry=await store.pollSource(source);
  assert.equal(requests[2]['If-None-Match'],undefined);
  assert.equal(retry.refreshed.length,1);
  assert.equal(store.sortedIncidents()[0].translation.status,'source-english');
});

test('429 Retry-After seconds and date survive archive/restarter, block early calls, no fake attempts; failures back off at least normal cadence',async()=>{
  let t=NOW,requests=0;
  const store=new TrackerStore({sources:[source],now:()=>new Date(t),translator:null,fetchImpl:async()=>{
    requests++;
    if(requests===1)return new Response(fixture(),{headers});
    return new Response('Rate limited',{status:429,headers:{'Retry-After':'900'}});
  }});
  await store.pollSource(source);t+=source.intervalMs;
  const failure=await store.pollSource(source,{respectSchedule:true});
  assert.equal(failure.ok,false);
  assert.equal(failure.retryAfterMs,900_000);
  const limitedState=state(store);
  assert.equal(limitedState.publisherRetryAfterAt,iso(t+900_000));
  assert.equal(limitedState.retryNotBeforeAt,iso(t+900_000));
  t+=1000;
  const early=await store.pollSource(source);
  assert.equal(early.deferred,true);assert.equal(requests,2);
  assert.deepEqual(state(store),limitedState);
  const restarted=new TrackerStore({previousSnapshot:store.getSnapshot(),sources:[source],now:()=>new Date(t),translator:null,
    fetchImpl:async()=>{requests++;return new Response('Unavailable',{status:503,headers:{'Retry-After':new Date(t+3600_000).toUTCString()}});}});
  assert.equal(seededPollDelay(restarted.sourceStates.get(source.id),source.intervalMs,t),899_000);
  assert.equal((await restarted.pollAll())[0].deferred,true);
  assert.equal(requests,2);
  t+=899_000;
  const second=await restarted.pollSource(source,{respectSchedule:true});
  assert.equal(second.ok,false);assert.equal(second.retryAfterMs,3600_000);assert.equal(requests,3);
  assert.equal(state(restarted).lastSuccessAt,iso(NOW));
  assert.equal(state(restarted).publisherRetryAfterAt,iso(t+3600_000));
  assert.equal(sourceDueDelay(source,state(restarted),t,{respectInterval:false}),3600_000);
  assert.equal(sourcePollDelay(source,state(restarted),second,t),3600_000);
  assert.equal(sourceFailureDelay(source,1),source.intervalMs);
  assert.equal(sourceFailureDelay(source,2),source.intervalMs*2);
  assert.ok(sourceFailureDelay(source,12)>=source.intervalMs);
  for(const random of [()=>0,()=>0.5,()=>1])assert.ok(sourceTimerDelay(3600_000,random)>=3600_000);
  assert.equal(parseRetryAfter('1200',NOW),1_200_000);
  assert.equal(parseRetryAfter(new Date(NOW+1200_000).toUTCString(),NOW),1_200_000);
  assert.equal(parseRetryAfter('invalid',NOW),0);
  assert.equal(parseRetryAfter('-1',NOW),0);
  assert.equal(parseRetryAfter('9'.repeat(100),NOW),MAX_RETRY_AFTER_MS);
});

test('scheduled pollAll respects existing source cadence and returns deferred without altering source freshness',async()=>{
  let t=NOW,requests=0;
  const store=new TrackerStore({sources:[source],now:()=>new Date(t),translator:null,fetchImpl:async()=>{requests++;return new Response(empty,{headers});}});
  assert.equal((await store.pollAll())[0].ok,true);
  const prior=state(store);t+=60_000;
  const notDue=(await store.pollAll())[0];
  assert.equal(notDue.deferred,true);assert.equal(notDue.retryAfterMs,source.intervalMs-60_000);
  assert.deepEqual(state(store),prior);assert.equal(requests,1);
  t=NOW+source.intervalMs;
  assert.equal((await store.pollAll())[0].ok,true);assert.equal(requests,2);
});

test('actual scheduled archive updater succeeds when all validated previously empty sources are not due, without any upstream call',async()=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'threatsphere-upstream-test-'));
  const now=Date.now()-1000,date=iso(now),day=date.slice(0,10);
  const seed={generatedAt:date,loading:false,incidents:[],
    sources:SOURCES.map(s=>({id:s.id,status:'online',lastSuccessAt:date,lastAttemptAt:date,itemCount:0,accepted:0})),
    defensiveAlerts:{status:'current',catalogCount:5,latestAddedDate:day,checkedAt:date,lastAttemptAt:date},
    sensorSummary:{source:'sans-isc-dshield-daily',status:'ok',lastAttemptAt:date,lastSuccessAt:date,retryAfterAt:null,rows:[{date:day,records:5,sources:4,targets:3}]}};
  const seedFile=path.join(folder,'seed.json'),out=path.join(folder,'out.json'),shim=path.join(folder,'no-network.mjs'),calls=path.join(folder,'calls');
  await writeFile(seedFile,JSON.stringify(seed));
  await writeFile(shim,`import {appendFileSync} from 'node:fs';globalThis.fetch=async()=>{appendFileSync(${JSON.stringify(calls)},'called\\n');throw Error('Synthetic test forbids upstream requests');};`);
  const root=fileURLToPath(new URL('../',import.meta.url));
  try{
    const proc=spawn(process.execPath,['--import',pathToFileURL(shim).href,'scripts/update-data.mjs','--previous',seedFile,'--output',out],{cwd:root,stdio:['ignore','pipe','pipe']});
    let logs='';proc.stdout.on('data',b=>logs+=b);proc.stderr.on('data',b=>logs+=b);
    const code=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{proc.kill('SIGKILL');reject(Error('Synthetic updater timed out'));},10000);proc.once('exit',code=>{clearTimeout(timer);resolve(code)});});
    assert.equal(code,0,logs);
    await assert.rejects(stat(calls),/ENOENT/);
    const result=JSON.parse(await readFile(out,'utf8'));
    assert.equal(result.incidents.length,0);
    assert.equal(result.sources.length,SOURCES.length);
    assert.ok(result.sources.every(s=>s.lastSuccessAt===date&&s.lastAttemptAt===date));
    assert.equal((logs.match(/deferred until due/g)||[]).length,SOURCES.length);
  }finally{await rm(folder,{recursive:true,force:true});}
});
