import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import {
  DIRECT_SOURCE, canonicalDirectUrl, directReportedAt, normalizeDirectItems,
  mergeDirectArchive, updateDirectOverlay, createDirectState, readDirectXml
} from '../src/telemetry/DirectReportedFeed.js';
import { ReportedIncidentsAdapter } from '../src/telemetry/ReportedFeed.js';

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis,'crypto',{value:webcrypto,configurable:true});
const NOW = Date.parse('2026-12-31T20:00:00Z');
const iso = t=>new Date(t).toISOString();
const entry = (suffix='sample', options={})=>({
  title:'Canadian firm confirms ransomware incident', url:`https://therecord.media/${suffix}`,
  summary:'The publisher reports disrupted services in the affected organization.',
  published:iso(NOW - 60_000), ...options
});
const normalize = (items,t=NOW)=>normalizeDirectItems(items,t,webcrypto.subtle);
const payload = (incidents=[],options={})=>({generatedAt:iso(NOW-120_000),loading:false,sources:[{id:'the-record',status:'online',lastSuccessAt:iso(NOW-140_000)}],stats:{sourcesOnline:1},incidents,...options});

test('browser direct accepts only source-linked incident coverage, redacts raw IP and omits AI-marked summaries',async()=>{
  const result = await normalize([
    entry('sample',{url:'https://therecord.media/sample/?utm_source=feed',summary:'Reported by staff. 198.51.100.7 https://example.test/report was quoted.'}),
    entry('sample',{url:'https://therecord.media/sample#comments'}),
    entry('no',{title:'Five tips to stay safe from ransomware'}),
    entry('offsite',{url:'https://example.test/report'}),
    entry('userinfo',{url:'https://foo@therecord.media/unsafe'}),
    entry('future',{published:iso(NOW+60_000)}),
    entry('fake-ai',{title:'Hospital reports a breach',summary:'[AI generated] Hospital in Russia was attacked and lost millions.'}),
    entry('source-not-victim',{title:'Hospital confirms cyberattack by hackers linked to Russia'})
  ]);
  assert.equal(result.itemCount,8);
  assert.equal(result.incidents.length,4);
  const good=result.incidents[0];
  assert.equal(good.id,`news-${createHash('sha1').update('the-record|https://therecord.media/sample').digest('hex').slice(0,16)}`);
  assert.equal(good.countryCode,'CA');
  assert.equal(good.verification.status,'reported');
  assert.equal(good.source.retrieval,'browser-direct');
  assert.equal(good.firstSeenAt,iso(NOW));
  assert.equal(good.firstSeenProvenance,'browser-direct');
  assert.doesNotMatch(good.summary,/198\.51\.100\.7|example\.test/);
  assert.equal(result.incidents.find(i=>i.source.url.endsWith('/future')).reportedAt,null);
  const ai=result.incidents.find(i=>i.source.url.endsWith('/fake-ai'));
  assert.equal(ai.location,null);
  assert.equal(ai.summaryProvenance,'source-ai-omitted');
  assert.doesNotMatch(JSON.stringify(ai),/lost millions/);
  assert.equal(result.incidents.find(i=>i.source.url.endsWith('/source-not-victim')).location,null);
  assert.equal(canonicalDirectUrl('https://therecord.media/feed'),null);
  assert.equal(canonicalDirectUrl('http://therecord.media/report'),null);
  assert.notEqual(canonicalDirectUrl('https://therecord.media/article#part1'),canonicalDirectUrl('https://therecord.media/article#part2'));
  for (const value of ['',null,'2026-02-30T10:00:00Z','2026-12-31','2026-12-31T18:00:00']) assert.equal(directReportedAt(value,NOW),null);
});

test('same-source canonical URL reconciles archive and direct provenance without replacing archive generation or health',async()=>{
  const {incidents:[directA,directB]}=await normalize([entry('same'),entry('new')]);
  const archived={...directA,id:'legacy-archive-id',firstSeenAt:iso(NOW+60_000),firstSeenProvenance:undefined,
    location:{country:'Archive verified location'},source:{...directA.source,retrieval:undefined,url:'https://therecord.media/same/?utm_source=archive'}};
  const separate={...directB,id:'independent-publisher',sourceId:'independent',source:{id:'independent',url:directB.source.url}};
  const base=payload([archived,separate]);
  const overlay=updateDirectOverlay(new Map(),[directA,directB]);
  const merged=mergeDirectArchive(base,overlay,createDirectState(),[directA.id,directB.id],NOW);
  assert.equal(merged.generatedAt,base.generatedAt);
  assert.deepEqual(merged.sources,base.sources);
  assert.equal(merged.incidents.length,3);
  assert.equal(merged.directOnly,1);
  assert.deepEqual(merged.directNewIds,[directB.id]);
  const same=merged.incidents.find(i=>i.id===archived.id);
  assert.equal(same.location.country,'Archive verified location');
  assert.equal(same.firstSeenAt,iso(NOW));
  assert.equal(same.archiveFirstSeenAt,archived.firstSeenAt);
  const directOnly=mergeDirectArchive(null,overlay,createDirectState(),[],NOW);
  assert.equal(directOnly.generatedAt,null);
  assert.deepEqual(directOnly.sources,[]);
  assert.equal(directOnly.directOnly,2);
});

test('direct corrections preserve ID, first observation and usable publication time',async()=>{
  const {incidents:[a]}=await normalize([entry('same')]);
  const {incidents:[corrected]}=await normalize([entry('same',{title:'Canadian firm confirms stolen data following investigation',published:null})],NOW+180_000);
  const overlay=updateDirectOverlay(updateDirectOverlay(new Map(),[a]),[corrected]);
  const b=[...overlay.values()][0];
  assert.equal(b.id,a.id);
  assert.equal(b.firstSeenAt,a.firstSeenAt);
  assert.equal(b.reportedAt,a.reportedAt);
  assert.equal(b.title,corrected.title);
  assert.equal(overlay.size,1);
});

test('direct polling and archive fallback operate independently; first refresh is silent, only genuinely new dated records announced',async()=>{
  let time=NOW;
  let entries=[entry('baseline')];
  let directFails=false, archiveFails=false, polls=0, requestOptions;
  const events={snapshots:[],health:[]};
  const adapter=new ReportedIncidentsAdapter({
    directEnabled:true,now:()=>time, pollIntervalMs:600_000,
    fetchImpl:async()=>{if(archiveFails)throw Error('archive unreachable');return {ok:true,json:async()=>payload()};},
    directFetchImpl:async(url,options)=>{assert.equal(url,DIRECT_SOURCE.url);polls++;requestOptions=options;if(directFails)throw Error('publisher unavailable');return new Response('<rss/>',{headers:{'Content-Type':'application/rss+xml'}});},
    directParse:()=>entries
  });
  adapter.on('snapshot',s=>events.snapshots.push(s)).on('direct',h=>events.health.push(h));
  adapter.isRunning=true;
  try {
    // Public direct reports available even before static archive download.
    await adapter._refreshDirect();
    assert.equal(events.snapshots.at(-1).generatedAt,null);
    assert.deepEqual(events.snapshots.at(-1).directNewIds,[]);
    assert.equal(events.snapshots.at(-1).directOnly,1);
    assert.equal(requestOptions.credentials,'omit');
    assert.equal(requestOptions.mode,'cors');
    assert.equal(requestOptions.referrerPolicy,'no-referrer');
    await adapter._refreshDirect();
    assert.equal(polls,1,'rate-limited repeated refresh');
    await adapter._refresh();
    assert.equal(events.snapshots.at(-1).generatedAt,payload().generatedAt);
    assert.equal(events.snapshots.at(-1).sources.length,1);
    time+=DIRECT_SOURCE.intervalMs;
    entries=[entry('baseline'),entry('fresh',{published:iso(time-1000)}),entry('undated',{published:null}),entry('old',{published:iso(NOW-600_000)})];
    await adapter._refreshDirect();
    let result=events.snapshots.at(-1);
    assert.equal(result.directOnly,4);
    assert.equal(result.directNewIds.length,1);
    assert.equal(result.incidents.find(i=>i.id===result.directNewIds[0]).source.url,'https://therecord.media/fresh');
    time+=DIRECT_SOURCE.intervalMs;
    directFails=true;
    await adapter._refreshDirect();
    assert.equal(events.health.at(-1).status,'degraded');
    assert.equal(adapter.directOverlay.size,4);
    archiveFails=true;
    await adapter._refresh();
    assert.equal(adapter.latestArchive.generatedAt,payload().generatedAt);
    assert.equal(adapter.directOverlay.size,4);
  } finally{adapter.stop();}
});

test('direct XML reader rejects HTML and excessive content',async()=>{
  await assert.rejects(readDirectXml(new Response('<html>blocked</html>',{headers:{'Content-Type':'text/html'}})),/HTML/);
  await assert.rejects(readDirectXml(new Response('x'.repeat(1025)),1024),/size/);
  assert.equal(await readDirectXml(new Response('<rss><channel/></rss>')),'<rss><channel/></rss>');
});
