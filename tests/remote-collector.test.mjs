import {test} from 'node:test';
import assert from 'node:assert/strict';
import { ReportedIncidentsAdapter } from '../src/telemetry/ReportedFeed.js';
import {
  resolveCollectorUrl, readCollectorJson, collectorSnapshotReady, collectorSourceCurrent,
  createCollectorState, updateCollectorOverlay, mergeCollectorArchive, COLLECTOR_INTERVAL_MS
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
      assert.equal(url,URL); collectorOptions=options;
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
