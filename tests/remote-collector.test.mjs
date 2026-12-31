import {test} from 'node:test';
import assert from 'node:assert/strict';
import { ReportedIncidentsAdapter, validateSnapshot } from '../src/telemetry/ReportedFeed.js';
import { prepareCollectorResponse, collectorSyncUrl } from '../src/telemetry/CollectorSync.js';
import {
  resolveCollectorUrl, readCollectorJson, collectorSnapshotReady, collectorSourceCurrent,
  createCollectorState, updateCollectorOverlay, mergeCollectorArchive, identifyCollectorNewReports, COLLECTOR_INTERVAL_MS, LIVE_WATCH_INTERVAL_MS
} from '../src/telemetry/RemoteCollector.js';

const NOW=Date.parse('2026-12-31T20:00:00Z');
const URL='https://hatty-threat.onrender.com/data/snapshot.json';
const iso=t=>new Date(t).toISOString();
const source=(t=NOW,opts={})=>({id:'test-source',name:'Local fixture',status:'online',transport:'collector',
  lastSuccessAt:iso(t-1000),lastAttemptAt:iso(t-2000),lastErrorAt:null,...opts});
const report=(id,time=NOW-10_000,opts={})=>({id,title:'A public report fixture: '+id,kind:'cyberattack',
  reportedAt:time===null?null:iso(time),firstSeenAt:iso(NOW),location:null,
  sourceId:'test-source',source:{id:'test-source',name:'Local fixture',url:'https://example.test/report/'+id},
  verification:{status:'reported',label:'PUBLIC REPORT'},...opts});
const archive=(incidents=[],t=NOW-120_000,opts={})=>({loading:false,generatedAt:iso(t),
  incidents,sources:[source(t,{transport:undefined})],stats:{},...opts});
const hosted=(incidents=[],t=NOW,opts={})=>({loading:false,generatedAt:iso(t),
  incidents,sources:[source(t)],stats:{},
  collector:{ready:true,bootstrapComplete:true,seedStatus:'archive-seed',archiveGeneratedAt:iso(NOW-120_000),lastCollectionAt:iso(t)},...opts});
const json=payload=>new Response(JSON.stringify(payload),{headers:{'Content-Type':'application/json; charset=utf-8'}});
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('collector address is an exact HTTPS Render endpoint or loopback-only dev endpoint',()=>{
  assert.equal(resolveCollectorUrl(URL,'hattyhats.github.io'),URL);
  assert.equal(resolveCollectorUrl('https://hatty-threat.onrender.com/api/incidents'),'https://hatty-threat.onrender.com/api/incidents');
  assert.equal(resolveCollectorUrl('http://127.0.0.1:8090/data/snapshot.json','localhost'),'http://127.0.0.1:8090/data/snapshot.json');
  for (const bad of ['',null,'https://example.test/data/snapshot.json','http://127.0.0.1:8090/data/snapshot.json',
    'http://hatty-threat.onrender.com/data/snapshot.json','https://hatty-threat.onrender.com.evil/data/snapshot.json',
    'https://user@hatty-threat.onrender.com/data/snapshot.json','https://hatty-threat.onrender.com:8443/data/snapshot.json',
    'https://hatty-threat.onrender.com/data/snapshot.json?leak=1','https://hatty-threat.onrender.com/api/health']) {
    assert.equal(resolveCollectorUrl(bad,'hattyhats.github.io'),null);
  }
});

test('collector rejects HTML, oversized body, bad JSON, uncompleted seed, and falsely fresh source data',async()=>{
  await assert.rejects(readCollectorJson(new Response('<html>blocked</html>',{headers:{'Content-Type':'text/html'}})),/JSON/);
  await assert.rejects(readCollectorJson(new Response(JSON.stringify({big:'x'.repeat(1000)}),{headers:{'Content-Type':'application/json'}}),100),/size/);
  await assert.rejects(readCollectorJson(new Response('broken',{headers:{'Content-Type':'application/json'}})));
  assert.equal(collectorSnapshotReady(hosted(),NOW),true);
  assert.equal(collectorSnapshotReady(hosted([] ,NOW,{collector:{ready:false,bootstrapComplete:false,lastCollectionAt:null}}),NOW),false);
  assert.equal(collectorSnapshotReady(hosted([],NOW,{collector:{ready:true,bootstrapComplete:true,lastCollectionAt:iso(NOW+3_600_000)}}),NOW),false);
  assert.equal(collectorSourceCurrent(source(),NOW,NOW),true);
  assert.equal(collectorSourceCurrent(source(NOW,{transport:'archive-seed'}),NOW,NOW),false);
  assert.equal(collectorSourceCurrent(source(NOW,{lastErrorAt:iso(NOW)}),NOW,NOW),false);
  assert.equal(collectorSourceCurrent(source(),NOW,NOW+16*60_000),false);
});

test('merging keeps existing archive identity/timestamps and preserves distinct collector history across cold restart',()=>{
  const original=report('legacy-archive',NOW-10_000,{source:{id:'test-source',url:'https://example.test/report/same/?utm_source=archive'}});
  const same=report('collector-same',NOW-10_000,{source:{id:'test-source',url:'https://example.test/report/same'}});
  const separate=report('collector-separate');
  const independent=report('other-source',NOW-10_000,{sourceId:'other',source:{id:'other',url:same.source.url}});
  let overlay=updateCollectorOverlay(new Map(),[same,separate,independent],NOW);
  overlay=updateCollectorOverlay(overlay,[report('after-cold-restart')],NOW+60_000);
  assert.equal(overlay.size,4);
  const base=archive([original]);
  const remote=hosted([]);
  const result=mergeCollectorArchive(base,overlay,remote,createCollectorState(URL),new Map(),null,false,
    ['collector-separate'],[],NOW+60_000);
  assert.equal(result.generatedAt,base.generatedAt);
  assert.deepEqual(result.sources,base.sources);
  assert.equal(result.collectorGeneratedAt,remote.generatedAt);
  assert.equal(result.incidents.length,4);
  assert.equal(result.collectorOnly,3);
  assert.deepEqual(result.collectorNewIds,['collector-separate']);
  assert.ok(result.incidents.some(i=>i.id==='legacy-archive'));
  assert.ok(!result.incidents.some(i=>i.id==='collector-same'));
  assert.equal(result.incidents.find(i=>i.id==='collector-separate').source.retrieval,'remote-collector');
  const first=mergeCollectorArchive(null,overlay,remote,createCollectorState(URL),new Map(),null,false,[],[],NOW);
  assert.equal(first.generatedAt,null);
  assert.deepEqual(first.sources,[]);
  assert.equal(first.incidents.length,4);
});

test('collector chooses latest successful supplementary source check without replacing valid archive with empty state',()=>{
  const a=archive([],NOW-10_000,{
    sensorSummary:{lastSuccessAt:iso(NOW-600_000),lastAttemptAt:iso(NOW-600_000),rows:['archive sensor']},
    defensiveAlerts:{checkedAt:iso(NOW-300_000),catalogCount:100}
  });
  const h=hosted([],NOW,{
    sensorSummary:{lastSuccessAt:iso(NOW-120_000),lastAttemptAt:iso(NOW-120_000),rows:['hosted sensor']},
    defensiveAlerts:{checkedAt:null,catalogCount:null}
  });
  const p=mergeCollectorArchive(a,new Map(),h,createCollectorState(URL),new Map(),null,false,[],[],NOW);
  assert.equal(p.sensorSummary,h.sensorSummary);
  assert.equal(p.defensiveAlerts,a.defensiveAlerts);
  assert.deepEqual(p.intelProvenance,{sensorSummary:'remote-collector',defensiveAlerts:'archive'});
});

test('static archive is shown before a cold collector finishes; collector polling keeps archive, preserves its own history on failures, and recovers',async()=>{
  let time=NOW;
  let next=hosted([report('collector-old')],time);
  let collectorOptions, pendingCold;
  let first=true;
  const events={snapshots:[],collector:[]};
  const adapter=new ReportedIncidentsAdapter({collectorUrl:URL,directEnabled:false,now:()=>time,
    pollIntervalMs:600_000,fetchImpl:async()=>json(archive([report('archive')])),
    collectorFetchImpl:async(url,options)=>{
      assert.equal(url,URL+'?sync=1'); collectorOptions=options;
      if(first) { first=false; return new Promise((resolve,reject)=>{pendingCold=resolve;options.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true});}); }
      return next instanceof Response ? next : json(next);
    }});
  adapter.on('snapshot',p=>events.snapshots.push(p)).on('collector',state=>events.collector.push(state));
  try {
    adapter.start(); // Both requests start, but collector response is pending.
    for(let i=0;i<20&&!events.snapshots.length;i++)await tick();
    assert.equal(events.snapshots.length,1);
    assert.deepEqual(events.snapshots[0].incidents.map(i=>i.id),['archive']);
    assert.equal(events.snapshots[0].collectorState.status,'connecting');
    assert.equal(collectorOptions.credentials,'omit');
    assert.equal(collectorOptions.referrerPolicy,'no-referrer');
    assert.equal(collectorOptions.redirect,'error');
    pendingCold(json(next));
    for(let i=0;i<20&&!adapter.collectorHasLoaded;i++)await tick();
    assert.equal(events.collector.at(-1).status,'online');
    assert.deepEqual(events.snapshots.at(-1).collectorNewIds,[]);
    assert.equal(events.snapshots.at(-1).collectorOnly,1);

    time+=COLLECTOR_INTERVAL_MS;
    next=hosted([report('new-after-baseline',time-1000)],time);
    await adapter._refreshCollector();
    assert.deepEqual(events.snapshots.at(-1).collectorNewIds,['new-after-baseline']);
    assert.equal(events.snapshots.at(-1).incidents.length,3);
    assert.equal(events.snapshots.at(-1).generatedAt,archive().generatedAt);

    // Cold restart initially serves archive seed only; old visitor data retained.
    time+=COLLECTOR_INTERVAL_MS;
    next=hosted([],time,{collector:{ready:true,bootstrapComplete:true,lastCollectionAt:null,seedStatus:'archive-seed'}});
    await adapter._refreshCollector();
    assert.equal(events.collector.at(-1).status,'degraded');
    assert.equal(events.collector.at(-1).lastErrorAt,null,'valid archive-seeding response is not a transport failure');
    assert.equal(events.collector.at(-1).seedStatus,'archive-seed');
    assert.equal(adapter.collectorOverlay.size,2);
    assert.equal(events.snapshots.at(-1).incidents.length,3);

    // Older collector data and an HTML error cannot replace newer reports.
    time+=COLLECTOR_INTERVAL_MS;
    next=hosted([],NOW);
    await adapter._refreshCollector();
    assert.equal(adapter.collectorOverlay.size,2);
    time=adapter.collectorNextAt;
    next=new Response('<html>error</html>',{headers:{'Content-Type':'text/html'}});
    await adapter._refreshCollector();
    assert.equal(events.collector.at(-1).status,'degraded');
    assert.equal(adapter.collectorOverlay.size,2);
    assert.equal(adapter.collectorNextAt-time,2*COLLECTOR_INTERVAL_MS);
    await adapter._refresh();
    assert.equal(adapter.latestArchive.incidents[0].id,'archive');

    time=adapter.collectorNextAt;
    next=hosted([report('fresh-after-restart',time-10_000)],time);
    await adapter._refreshCollector();
    assert.equal(events.collector.at(-1).status,'online');
    assert.equal(events.collector.at(-1).lastErrorAt,null);
    assert.equal(events.snapshots.at(-1).incidents.length,4);
  }finally{adapter.stop();}
});

test('collector never requests an unconfigured service; hidden tabs abort checks and visibility cannot trigger repeated wake-ups',async()=>{
  let time=NOW;
  const originalDocument=globalThis.document;
  const doc=new EventTarget();doc.visibilityState='visible';globalThis.document=doc;
  let requests=0, activeSignal;
  const adapter=new ReportedIncidentsAdapter({collectorUrl:URL,directEnabled:false,now:()=>time,pollIntervalMs:600_000,
    fetchImpl:async()=>json(archive()),
    collectorFetchImpl:async(_,options)=>{
      requests++;activeSignal=options.signal;
      return new Promise((resolve,reject)=>{options.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true});});
    }});
  try {
    const disabled=new ReportedIncidentsAdapter({collectorUrl:'https://unknown.test/api/incidents',directEnabled:false,
      collectorFetchImpl:()=>assert.fail('unconfigured service should never be requested')});
    disabled.isRunning=true; await disabled._refreshCollector();disabled.stop();
    adapter.start();assert.equal(requests,1);
    doc.visibilityState='hidden';doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(activeSignal.aborted,true);await tick();
    assert.equal(adapter.collectorTimer,null);
    doc.visibilityState='visible';doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(requests,1);
    doc.visibilityState='hidden';doc.dispatchEvent(new Event('visibilitychange'));
    time+=COLLECTOR_INTERVAL_MS;
    doc.visibilityState='visible';doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(requests,2);
  } finally {
    adapter.stop();
    if(originalDocument===undefined)delete globalThis.document;else globalThis.document=originalDocument;
  }
});


const revision=character=>'r1-'+character.repeat(64);
const EPOCH='process-epoch-1';
function synced(mode, t, {rev=revision('a'),base=null,epoch=EPOCH,incidents=[],upserts=[],removedIds=[],meta={}}={}) {
  const {incidents:unused,...metadata}=hosted([],t,meta);
  return {protocol:1,mode,revision:rev,baseRevision:base,epoch,...metadata,
    ...(mode==='full'?{incidents}:mode==='delta'?{upserts,removedIds}:{})};
}

test('revision client validates affected records atomically; unchanged reuses the accepted inventory and metadata',()=>{
  const a=report('a'), b=report('b'), c=report('c');
  const first=prepareCollectorResponse(synced('full',NOW,{incidents:[a,b]}),{now:NOW,validateSnapshot});
  assert.equal(first.revision,revision('a'));
  const baseline=first.payload;
  const context={latest:baseline,revision:first.revision,epoch:EPOCH,now:NOW+60_000,validateSnapshot};
  assert.equal(collectorSyncUrl(URL,first.revision),URL+'?sync=1&revision='+first.revision);
  const unchanged=prepareCollectorResponse(synced('unchanged',NOW+60_000,{rev:first.revision,base:first.revision}),context);
  assert.equal(unchanged.payload.incidents,baseline.incidents,'no reconstruction/normalization of unchanged reports');
  assert.equal(unchanged.payload.generatedAt,iso(NOW+60_000));
  const next=prepareCollectorResponse(synced('delta',NOW+60_000,{rev:revision('b'),base:first.revision,
    upserts:[{...b,title:'Corrected fixture'},c],removedIds:['a'],meta:{stats:{total:2}}}),context);
  assert.deepEqual(next.payload.incidents.map(i=>i.id),['b','c']);
  assert.equal(next.payload.incidents[0].title,'Corrected fixture');
  assert.deepEqual(next.removed.map(i=>i.id),['a']);
  assert.deepEqual(baseline.incidents.map(i=>i.id),['a','b'],'prior baseline untouched');

  for(const bad of [
    synced('delta',NOW+60_000,{rev:revision('b'),base:revision('f'),upserts:[c]}),
    synced('delta',NOW+60_000,{rev:revision('b'),base:first.revision,upserts:[c],removedIds:['unknown']}),
    synced('delta',NOW+60_000,{rev:revision('b'),base:first.revision,upserts:[a],removedIds:['a']}),
    synced('delta',NOW+60_000,{rev:revision('b'),base:first.revision,upserts:[c,c]}),
    synced('delta',NOW+60_000,{rev:revision('b'),base:first.revision,upserts:[{id:'invalid'}]}),
    synced('delta',NOW+60_000,{rev:revision('b'),base:first.revision,upserts:[c],meta:{stats:{total:100}}}),
    synced('unchanged',NOW+60_000,{rev:revision('f'),base:first.revision}),
    synced('unchanged',NOW+60_000,{rev:first.revision,base:first.revision,epoch:'different-epoch'}),
  ]) assert.throws(()=>prepareCollectorResponse(bad,context));
  assert.equal(baseline.incidents.length,2);
});

test('one full baseline, tiny unchanged response and delta updates preserve the archive, dates, IDs, and explicit removals',async()=>{
  let time=NOW, next;
  const requests=[], snapshots=[], health=[];
  const archiveReport=report('archive-shared');
  const older=report('to-remove');
  const correction=report('correct-me',NOW-20_000);
  next=synced('full',NOW,{incidents:[older,correction,archiveReport]});
  const adapter=new ReportedIncidentsAdapter({collectorUrl:URL,directEnabled:false,now:()=>time,
    pollIntervalMs:600_000,fetchImpl:async()=>json(archive([archiveReport,report('archive-only')])),
    collectorFetchImpl:async(url)=>{requests.push(url);return json(next);}});
  adapter.on('snapshot',p=>snapshots.push(p)).on('collector',s=>health.push(s));
  try{
    adapter.isRunning=true;
    await adapter._refresh();
    await adapter._refreshCollector();
    assert.equal(requests[0],URL+'?sync=1');
    assert.equal(adapter.collectorRevision,revision('a'));
    assert.equal(snapshots.at(-1).collectorOnly,2);
    time+=COLLECTOR_INTERVAL_MS;
    const oldInventory=adapter.collectorLatest.incidents;
    next=synced('unchanged',time,{rev:revision('a'),base:revision('a')});
    await adapter._refreshCollector();
    assert.equal(requests.at(-1),URL+'?sync=1&revision='+revision('a'));
    assert.equal(adapter.collectorLatest.incidents,oldInventory);
    assert.equal(health.at(-1).lastSuccessAt,iso(time));
    assert.equal(health.at(-1).sources[0].lastSuccessAt,source(time).lastSuccessAt);
    assert.deepEqual(snapshots.at(-1).collectorNewIds,[]);
    time+=COLLECTOR_INTERVAL_MS;
    const newer=report('brand-new',time-1000,{firstSeenAt:iso(time)});
    next=synced('delta',time,{rev:revision('b'),base:revision('a'),removedIds:['to-remove','archive-shared'],
      upserts:[{...correction,title:'Correction received',firstSeenAt:iso(time)},newer],meta:{stats:{total:2}}});
    await adapter._refreshCollector();
    const merged=snapshots.at(-1);
    assert.equal(adapter.collectorRevision,revision('b'));
    assert.deepEqual(merged.collectorNewIds,['brand-new']);
    assert.equal(merged.generatedAt,archive().generatedAt);
    assert.equal(merged.incidents.find(i=>i.id==='correct-me').firstSeenAt,correction.firstSeenAt);
    assert.equal(merged.incidents.find(i=>i.id==='correct-me').reportedAt,correction.reportedAt);
    assert.equal(merged.incidents.find(i=>i.id==='correct-me').title,'Correction received');
    assert.ok(!merged.incidents.some(i=>i.id==='to-remove'));
    assert.ok(merged.incidents.some(i=>i.id==='archive-shared'),'collector removal cannot remove independent archive report');
    assert.ok(merged.incidents.some(i=>i.id==='archive-only'));
  }finally{adapter.stop();}
});

test('invalid delta requests full recovery; legitimate pending, outage, and cold restart retain existing reports',async()=>{
  let time=NOW, next=synced('full',NOW,{incidents:[report('historical'),report('remove-on-reset')]}), fail=false;
  const requests=[], snapshots=[], health=[];
  const adapter=new ReportedIncidentsAdapter({collectorUrl:URL,directEnabled:false,now:()=>time,
    fetchImpl:async()=>{throw Error('fixture archive unavailable');},
    collectorFetchImpl:async url=>{requests.push(url);if(fail)throw Error('fixture outage');return json(next);}});
  adapter.on('snapshot',p=>snapshots.push(p)).on('collector',s=>health.push(s));
  try{
    adapter.isRunning=true;
    await adapter._refresh();
    await adapter._refreshCollector();
    assert.equal(snapshots.at(-1).generatedAt,null,'collector-only snapshot works when archive unavailable');
    assert.equal(adapter.collectorOverlay.size,2);
    const lastGood=adapter.collectorLatest;
    time=adapter.collectorNextAt;
    next=synced('delta',time,{rev:revision('b'),base:revision('f'),removedIds:['historical']});
    await adapter._refreshCollector();
    assert.equal(adapter.collectorRevision,null,'invalid revision forces next full request');
    assert.equal(adapter.collectorLatest,lastGood);
    assert.equal(adapter.collectorOverlay.size,2);
    time=adapter.collectorNextAt;
    next=synced('full',time,{rev:revision('b'),incidents:[report('historical')]});
    await adapter._refreshCollector();
    assert.equal(requests.at(-1),URL+'?sync=1');
    assert.equal(adapter.collectorOverlay.size,1,'same epoch full reset explicitly reconciles absent inventory');
    time=adapter.collectorNextAt;
    next=synced('pending',time,{rev:null,base:null,epoch:'process-epoch-2',meta:{
      collector:{ready:false,bootstrapComplete:false,lastCollectionAt:null,seedStatus:'archive-seed'}
    }});
    await adapter._refreshCollector();
    assert.equal(adapter.collectorRevision,revision('b'));
    assert.equal(adapter.collectorEpoch,EPOCH);
    assert.equal(adapter.collectorOverlay.size,1);
    assert.equal(health.at(-1).status,'degraded');
    time=adapter.collectorNextAt;
    fail=true;
    await adapter._refreshCollector();
    assert.equal(adapter.collectorRevision,revision('b'),'ordinary network outage retains efficient cursor');
    fail=false;time=adapter.collectorNextAt;
    next=synced('full',time,{rev:revision('c'),epoch:'process-epoch-2',incidents:[report('after-restart',time-1)]});
    await adapter._refreshCollector();
    assert.equal(adapter.collectorEpoch,'process-epoch-2');
    assert.equal(adapter.collectorOverlay.size,2,'cold restart keeps previously observed reports');
    assert.deepEqual(snapshots.at(-1).incidents.map(i=>i.id).sort(),['after-restart','historical']);
  }finally{adapter.stop();}
});

test('unchanged inventory with a newer epoch resets cursor then recovers from full; stale source metadata cannot roll back',async()=>{
  let time=NOW;
  const item=report('stable-report');
  const baseline=synced('full',NOW,{rev:revision('a'),incidents:[item],meta:{stats:{total:1}}});
  let next=baseline;
  const requests=[],snapshots=[],health=[];
  const adapter=new ReportedIncidentsAdapter({collectorUrl:URL,directEnabled:false,now:()=>time,
    collectorFetchImpl:async url=>{requests.push(url);return json(next);}});
  adapter.on('snapshot',p=>snapshots.push(p)).on('collector',s=>health.push(s));
  try{
    adapter.isRunning=true;
    await adapter._refreshCollector();
    time=adapter.collectorNextAt;
    next=synced('unchanged',time,{rev:revision('a'),base:revision('a'),epoch:'process-epoch-2',meta:{stats:{total:1}}});
    await adapter._refreshCollector();
    assert.equal(adapter.collectorRevision,null);
    assert.equal(adapter.collectorOverlay.size,1);
    assert.deepEqual(snapshots.at(-1).collectorNewIds,[]);
    time=adapter.collectorNextAt;
    next=synced('full',time,{rev:revision('a'),epoch:'process-epoch-2',incidents:[item],meta:{stats:{total:1}}});
    await adapter._refreshCollector();
    assert.equal(requests.at(-1),URL+'?sync=1');
    assert.equal(adapter.collectorRevision,revision('a'));
    assert.equal(adapter.collectorEpoch,'process-epoch-2');
    assert.equal(health.at(-1).status,'online');
    assert.equal(adapter.collectorOverlay.size,1);
    const beforeGeneration=adapter.collectorLatest.generatedAt;
    const beforeSuccess=health.at(-1).lastSuccessAt;
    time=adapter.collectorNextAt;
    next=synced('unchanged',NOW,{rev:revision('a'),base:revision('a'),epoch:'process-epoch-2',meta:{stats:{total:1}}});
    await adapter._refreshCollector();
    assert.equal(adapter.collectorLatest.generatedAt,beforeGeneration);
    assert.equal(health.at(-1).lastSuccessAt,beforeSuccess);
    assert.equal(health.at(-1).status,'degraded');
    assert.equal(adapter.collectorRevision,revision('a'));
    time=adapter.collectorNextAt;
    next=synced('unchanged',time,{rev:revision('a'),base:revision('a'),epoch:'process-epoch-2',meta:{stats:{total:1}}});
    await adapter._refreshCollector();
    assert.equal(health.at(-1).status,'online');
    assert.equal(health.at(-1).sources[0].lastSuccessAt,source(time).lastSuccessAt);
    assert.equal(snapshots.at(-1).collectorGeneratedAt,iso(time));
    assert.equal(snapshots.at(-1).collectorOnly,1);
    assert.deepEqual(snapshots.at(-1).collectorNewIds,[]);
  }finally{adapter.stop();}
});

test('Live Watch is session opt-in and changes only ready incremental collector checks from 60s to 15s',async()=>{
  let time=NOW, requests=0;
  const item=report('stable-watch');
  let next=synced('full',NOW,{incidents:[item],meta:{stats:{total:1}}});
  const states=[];
  const adapter=new ReportedIncidentsAdapter({collectorUrl:URL,directEnabled:false,now:()=>time,
    collectorFetchImpl:async()=>{requests++;return json(next);}});
  adapter.on('collector',s=>states.push(s));
  try{
    adapter.isRunning=true;
    await adapter._refreshCollector();
    assert.equal(states.at(-1).liveWatch,false);
    assert.equal(states.at(-1).intervalMs,COLLECTOR_INTERVAL_MS);
    assert.equal(adapter.collectorNextAt,NOW+60_000);
    assert.equal(states.at(-1).syncMode,'incremental');

    time+=10_000;
    assert.equal(adapter.setLiveWatch(true),true);
    assert.equal(states.at(-1).watchActive,true);
    assert.equal(states.at(-1).intervalMs,LIVE_WATCH_INTERVAL_MS);
    assert.equal(adapter.collectorNextAt,NOW+15_000);
    assert.equal(states.at(-1).nextCheckAt,iso(NOW+15_000));
    assert.equal(requests,1);
    await adapter._refreshCollector();assert.equal(requests,1,'not yet due');
    time=adapter.collectorNextAt;
    next=synced('unchanged',time,{rev:revision('a'),base:revision('a'),meta:{stats:{total:1}}});
    await adapter._refreshCollector();
    assert.equal(requests,2);
    assert.equal(adapter.collectorNextAt,time+15_000);
    assert.equal(states.at(-1).lastSuccessAt,iso(time));
    assert.equal(states.at(-1).checking,false);
    assert.equal(adapter.collectorOverlay.size,1);
    // Rapid manual retries and repeated identical selection cannot duplicate.
    await adapter._refreshCollector();
    adapter.setLiveWatch(true);assert.equal(requests,2);
    const last=time;
    time+=1_000;
    assert.equal(adapter.setLiveWatch(false),false);
    assert.equal(states.at(-1).watchActive,false);
    assert.equal(states.at(-1).intervalMs,60_000);
    assert.equal(adapter.collectorNextAt,last+60_000);
    await adapter._refreshCollector();assert.equal(requests,2);
    assert.equal(new ReportedIncidentsAdapter({collectorUrl:URL,directEnabled:false}).collectorLiveWatch,false);
  }finally{adapter.stop();}
});

test('Live Watch selection waits for incremental baseline, falls back at startup/legacy, honors outage backoff, and restores only on recovery',async()=>{
  let time=NOW, requests=0, fail=false;
  let next=hosted([report('legacy-baseline')],time);
  const states=[];
  const adapter=new ReportedIncidentsAdapter({collectorUrl:URL,directEnabled:false,now:()=>time,
    collectorFetchImpl:async()=>{requests++;if(fail)throw Error('fixture outage');return json(next);}});
  adapter.on('collector',s=>states.push(s));
  try{
    adapter.setLiveWatch(true);
    assert.equal(states.at(-1).liveWatch,true);
    assert.equal(states.at(-1).intervalMs,60_000);
    assert.equal(states.at(-1).watchActive,false);
    adapter.isRunning=true;
    await adapter._refreshCollector();
    assert.equal(states.at(-1).syncMode,'legacy');
    assert.equal(adapter.collectorNextAt,time+60_000);
    time=adapter.collectorNextAt;
    next=synced('full',time,{incidents:[report('legacy-baseline')]});
    await adapter._refreshCollector();
    assert.equal(states.at(-1).watchActive,true);
    assert.equal(adapter.collectorNextAt,time+15_000);
    time=adapter.collectorNextAt;
    fail=true;
    await adapter._refreshCollector();
    assert.equal(states.at(-1).watchActive,false);
    assert.equal(states.at(-1).intervalMs,60_000);
    assert.equal(adapter.collectorNextAt,time+60_000);
    time=adapter.collectorNextAt;
    await adapter._refreshCollector();
    assert.equal(states.at(-1).intervalMs,120_000);
    const originalDue=adapter.collectorNextAt;
    time+=1_000;
    adapter.setLiveWatch(false);adapter.setLiveWatch(true);
    assert.equal(adapter.collectorNextAt,originalDue,'watch toggling cannot skip outage backoff');
    await adapter._refreshCollector();assert.equal(requests,4);

    time=adapter.collectorNextAt;
    fail=false;
    next=synced('pending',time,{rev:null,base:null,meta:{collector:{ready:false,bootstrapComplete:false,lastCollectionAt:null}}});
    await adapter._refreshCollector();
    assert.equal(states.at(-1).ready,false);
    assert.equal(states.at(-1).watchActive,false);
    assert.equal(states.at(-1).intervalMs,60_000);
    time=adapter.collectorNextAt;
    next=synced('full',time,{rev:revision('b'),epoch:'new-process-epoch',incidents:[report('new-process')]});
    await adapter._refreshCollector();
    assert.equal(states.at(-1).status,'online');
    assert.equal(states.at(-1).watchActive,true);
    assert.equal(adapter.collectorNextAt,time+15_000);
  }finally{adapter.stop();}
});

test('Live Watch never aborts/restarts for toggle or overlaps a request; hidden tab cancellation respects latest selected rate',async()=>{
  let time=NOW, requests=0, signal;
  const originalDocument=globalThis.document;
  const doc=new EventTarget();doc.visibilityState='visible';globalThis.document=doc;
  const states=[];
  const adapter=new ReportedIncidentsAdapter({collectorUrl:URL,directEnabled:false,now:()=>time,
    pollIntervalMs:600_000,fetchImpl:async()=>json(archive()),
    collectorFetchImpl:async(_,o)=>{
      requests++;
      signal=o.signal;
      if(requests===1) return json(synced('full',time,{incidents:[report('baseline-watch')]}));
      return new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(Error('fixture aborted')),{once:true});});
    }});
  adapter.on('collector',s=>states.push(s));
  try{
    adapter.start();
    for(let i=0;i<20&&!adapter.collectorHasLoaded;i++)await tick();
    assert.equal(adapter.collectorHasLoaded,true);
    adapter.setLiveWatch(true);
    time=adapter.collectorNextAt;
    const pending=adapter._refreshCollector();
    assert.equal(requests,2);
    assert.equal(states.at(-1).checking,true);
    adapter.setLiveWatch(false);adapter.setLiveWatch(true);adapter.setLiveWatch(false);
    assert.equal(signal.aborted,false,'toggle does not cancel an ongoing refresh');
    await adapter._refreshCollector();
    assert.equal(requests,2);
    const started=time;
    doc.visibilityState='hidden';doc.dispatchEvent(new Event('visibilitychange'));
    await pending;
    assert.equal(signal.aborted,true);
    assert.equal(adapter.collectorTimer,null);
    assert.equal(states.at(-1).paused,true);
    assert.equal(states.at(-1).watchActive,false);
    assert.equal(states.at(-1).nextCheckAt,null);
    assert.equal(adapter.collectorNextAt,started+60_000,'latest normal mode applies to a hidden-cancelled attempt');
    time=started+15_000;
    doc.visibilityState='visible';doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(requests,2,'no immediate extra request after cancelling or toggling');
    assert.equal(states.at(-1).paused,false);
    doc.visibilityState='hidden';doc.dispatchEvent(new Event('visibilitychange'));
    time=started+60_000;
    doc.visibilityState='visible';doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(requests,3,'one due request on resume');
  }finally{
    adapter.stop();
    if(originalDocument===undefined)delete globalThis.document;else globalThis.document=originalDocument;
  }
});

test('newly received collector deltas use actual first observation and same-source prior poll, not browser fetch or occurrence time',()=>{
  const time=NOW+15_000;
  const previouslyPublished=NOW-5*60_000;
  const a=report('concurrent-receipt',previouslyPublished,{firstSeenAt:iso(NOW-30_000)});
  const b=report('new-receipt',previouslyPublished,{firstSeenAt:iso(NOW+5_000)});
  const old=report('old-history',NOW-25*60*60_000,{firstSeenAt:iso(NOW+5_000)});
  const oldObservation=report('old-observation',previouslyPublished,{firstSeenAt:iso(NOW-120_000)});
  const future=report('future-publication',time+1,{firstSeenAt:iso(time)});
  const noDate=report('undated',null,{firstSeenAt:iso(time)});
  const noObservation=report('unobserved',previouslyPublished,{firstSeenAt:null});
  const known=report('known-correction',previouslyPublished,{firstSeenAt:iso(time)});
  const sameArchive=report('archive-copy',previouslyPublished,{firstSeenAt:iso(time)});
  const sameDirect=report('direct-copy',previouslyPublished,{firstSeenAt:iso(time)});
  const sameCollector=report('collector-copy',previouslyPublished,{firstSeenAt:iso(time)});
  const prior=hosted([],NOW,{sources:[source(NOW-90_000),source(NOW,{id:'other-source'})]});
  const input=[a,b,old,oldObservation,future,noDate,noObservation,known,sameArchive,sameDirect,sameCollector];
  const opts={hasLoaded:true,mode:'delta',now:time,previousSuccessAt:iso(NOW),
    previousCollector:prior,currentCollector:hosted([],time),
    known:new Set(['id:'+known.id]),archive:archive([sameArchive]),
    directOverlay:new Map([[sameDirect.id,sameDirect]]),
    collectorOverlay:new Map([[sameCollector.id,sameCollector]])};
  assert.deepEqual(identifyCollectorNewReports(input,opts),['concurrent-receipt','new-receipt']);
  assert.deepEqual(identifyCollectorNewReports(input,{...opts,mode:'full'}),[]);
  assert.deepEqual(identifyCollectorNewReports(input,{...opts,hasLoaded:false}),[]);
  // Without earlier evidence from this publisher, the global completed
  // collector clock is used as a conservative boundary.
  const noSourceHistory={...prior,sources:[]};
  assert.deepEqual(identifyCollectorNewReports(input,{...opts,previousCollector:noSourceHistory}),['new-receipt']);
});

test('validated collector delta announces earlier publisher date only for a genuinely new observation; correction and restart full are quiet',async()=>{
  let time=NOW;
  const base=report('existing',NOW-60_000);
  let next=synced('full',NOW,{rev:revision('a'),incidents:[base]});
  const snapshots=[];
  const adapter=new ReportedIncidentsAdapter({collectorUrl:URL,directEnabled:false,now:()=>time,
    collectorFetchImpl:async()=>json(next)});
  adapter.on('snapshot',p=>snapshots.push(p));
  try{
    adapter.setLiveWatch(true);
    adapter.isRunning=true;
    await adapter._refreshCollector();
    assert.deepEqual(snapshots.at(-1).collectorNewIds,[]);
    time=adapter.collectorNextAt;
    const delayed=report('rss-delayed',NOW-10*60_000,{firstSeenAt:iso(time-1_000)});
    const historical=report('historical-backlog',NOW-2*86_400_000,{firstSeenAt:iso(time)});
    const corrected={...base,title:'Corrected known report',firstSeenAt:iso(time)};
    next=synced('delta',time,{rev:revision('b'),base:revision('a'),upserts:[delayed,historical,corrected],meta:{stats:{total:3}}});
    await adapter._refreshCollector();
    assert.deepEqual(snapshots.at(-1).collectorNewIds,['rss-delayed']);
    assert.equal(snapshots.at(-1).incidents.find(i=>i.id==='rss-delayed').reportedAt,delayed.reportedAt);
    time=adapter.collectorNextAt;
    next=synced('delta',time,{rev:revision('c'),base:revision('b'),upserts:[{...delayed,title:'Correction to delayed RSS report'}]});
    await adapter._refreshCollector();
    assert.deepEqual(snapshots.at(-1).collectorNewIds,[]);
    time=adapter.collectorNextAt;
    next=synced('full',time,{rev:revision('d'),epoch:'restart-process',incidents:[report('restart-new',time-1_000,{firstSeenAt:iso(time)})]});
    await adapter._refreshCollector();
    assert.deepEqual(snapshots.at(-1).collectorNewIds,[]);
    assert.ok(snapshots.at(-1).incidents.some(i=>i.id==='rss-delayed'),'cold restart retains existing session reports');
  }finally{adapter.stop();}
});

test('snapshot validation uses canonical source-country land location, rejects conflicting raw geography, and does not infer claims',()=>{
  const structured=report('structured-place',NOW-1000,{
    title:'Unverified organization listing',kind:'ransomware_claim',sourceId:'ransomware-live-claims',
    source:{id:'ransomware-live-claims',url:'https://example.test/structured'},
    verification:{status:'unverified-claim',label:'UNVERIFIED CLAIM'},
    location:{countryCode:'US',country:'United States',lat:0,lon:0,note:'Country reported by the source.'},
    country:'United States',countryCode:'US'
  });
  const conflicting={...structured,id:'conflicting-location',countryCode:'GB'};
  const noSourceEvidence={...structured,id:'no-evidence',sourceId:'fixture',source:{id:'fixture'},location:{...structured.location,note:'Unverified guess'}};
  const snapshot=validateSnapshot(archive([structured,conflicting,noSourceEvidence]),NOW);
  const canonical=snapshot.incidents[0];
  assert.equal(canonical.countryCode,'US');
  assert.equal(canonical.country,canonical.location.country);
  assert.equal(canonical.location.provenance,'source-country');
  assert.ok(canonical.location.lat!==0 || canonical.location.lon!==0,'supplied ocean coordinate not used');
  assert.equal(snapshot.incidents[1].location,null);
  assert.equal(snapshot.incidents[1].countryCode,null);
  assert.equal(snapshot.incidents[2].location,null);
});
