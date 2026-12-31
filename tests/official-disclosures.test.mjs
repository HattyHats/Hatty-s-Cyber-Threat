import test from 'node:test';
import assert from 'node:assert/strict';
import { SOURCES, WASHINGTON_AG_FEED_URL, normalizeSourceItems } from '../server/feeds.mjs';
import { TrackerStore, MAX_STORED_INCIDENTS, MAX_REPORTED_INCIDENTS, MAX_OFFICIAL_DISCLOSURES, reportSortTime } from '../server/tracker.mjs';
import { validateCollectorSeed } from '../server/hosted-bootstrap.mjs';
import { RevisionJournal } from '../server/report-revisions.mjs';
import { isWashingtonDisclosure, normalizeReportLocation, locationFromCountryCode,
  WASHINGTON_AG_SOURCE_ID, WASHINGTON_AFFECTED_REGION } from '../src/telemetry/shared/locations.js';

const NOW=Date.parse('2026-12-31T23:00:00Z');
const iso=t=>new Date(t).toISOString();
const source=SOURCES.find(s=>s.id===WASHINGTON_AG_SOURCE_ID);
const row=(i=100,options={})=>({
  id:String(i),name:`Private test notifying entity ${i}`,datesubmitted:'2026-12-15T00:00:00.000',
  databreachcause:'Cyberattack',washingtoniansaffected:'1254',entitystate:'CA',
  privateTestField:'should never be carried through', ...options
});
const normalize=(rows,t=NOW)=>normalizeSourceItems(source,JSON.stringify(rows),new Date(t));
const response=(rows,headers={})=>new Response(JSON.stringify(rows),{headers:{'Content-Type':'application/json;charset=utf-8',...headers}});

test('official source exact bounded documented query, separate date-only evidence and conservative affected-residents location',()=>{
  assert.equal(SOURCES.length,19);
  assert.equal(source.intervalMs,6*60*60_000);
  assert.equal(source.maxItems,20);
  assert.equal(source.translate,false);
  const query=new URL(WASHINGTON_AG_FEED_URL);
  assert.equal(query.origin,'https://data.wa.gov');
  assert.equal(query.pathname,'/resource/sb4j-ca4h.json');
  assert.equal(query.searchParams.get('$where'),"databreachcause = 'Cyberattack'");
  assert.equal(query.searchParams.get('$limit'),'20');
  const result=normalize([row(100),row(101,{name:'Private test unknown',washingtoniansaffected:null})]);
  assert.equal(result.incidents.length,2);
  const known=result.incidents.find(i=>i.disclosure.recordId==='100');
  const unknown=result.incidents.find(i=>i.disclosure.recordId==='101');
  for(const item of [known,unknown]){
    assert.ok(isWashingtonDisclosure(item));
    assert.equal(item.reportedAt,null);
    assert.equal(item.reportDateStatus,'unknown');
    assert.equal(item.firstSeenAt,iso(NOW));
    assert.equal(item.disclosure.submittedDate,'2026-12-15');
    assert.equal(item.verification.status,'reported');
    assert.equal(item.verification.label,'REGULATOR NOTICE');
    assert.equal(item.source.url,`https://data.wa.gov/resource/sb4j-ca4h.json?id=${item.disclosure.recordId}`);
    assert.equal(item.victim,null,'notifying entity is not necessarily direct victim');
    assert.equal(item.group,null);
    assert.doesNotMatch(JSON.stringify(item),/privateTestField|entitystate|should never be carried through/);
    assert.match(item.summary,/filing date is not the incident or publication time/i);
  }
  assert.equal(known.disclosure.affectedResidents,1254);
  assert.equal(known.disclosure.affectedRegion,WASHINGTON_AFFECTED_REGION);
  assert.equal(known.location.countryCode,'US');
  assert.equal(known.location.mapPrecision,'country');
  const land=locationFromCountryCode('US');
  assert.deepEqual([known.location.lat,known.location.lon],[land.lat,land.lon]);
  assert.match(known.location.note,/not company headquarters|not.*incident site/);
  assert.equal(unknown.disclosure.affectedResidents,null);
  assert.equal(unknown.disclosure.affectedRegion,null);
  assert.equal(unknown.location,null,'regulator presence alone cannot map a report');
  assert.equal(normalizeReportLocation({...unknown,location:{country:'United States',countryCode:'US',lat:1,lon:2}}),null);
  assert.equal(isWashingtonDisclosure({...known,sourceId:'the-record'}),false);
  assert.equal(isWashingtonDisclosure({...known,source:{...known.source,url:'https://other.example/test'}}),false);
  assert.equal(isWashingtonDisclosure({...known,reportedAt:iso(NOW)}),false);
  assert.equal(normalizeReportLocation({...known,disclosure:{...known.disclosure,affectedRegion:'France'}}),null);
  assert.deepEqual(normalizeReportLocation({...known,location:{country:'France',lat:0,lon:0}}),known.location,'ignore supplied raw coordinates');
  assert.equal(reportSortTime(known),Date.parse('2026-12-15T00:00:00Z'),'filing day used internally for sorting only');
});

test('official API fails closed on wrong cause, malformed result, duplicate/missing IDs, future or invalid submission day',()=>{
  for(const bad of [
    [row(10,{databreachcause:'Unauthorized Access'})],
    [row(10,{databreachcause:'Theft or mistake'})],
    [row(10,{datesubmitted:'2026-12-15T18:30:00.000'})],
    [row(10,{datesubmitted:'2026-02-30T00:00:00.000'})],
    [row(10,{datesubmitted:'2027-01-01T00:00:00.000'})],
    [row(10,{name:''})],
    [row(10,{id:'../not-an-id'})],
    [row(10),row(10)],
    Array.from({length:21},(_,i)=>row(i)),
    {error:'not a query result'}
  ])assert.throws(()=>normalize(bad),/official disclosure/);
  assert.throws(()=>normalizeSourceItems(source,'<html>Access denied</html>',new Date(NOW)),/Invalid official disclosure JSON/);
  assert.deepEqual(normalize([]).incidents,[]);
});

test('official 6h JSON collector uses conditional validation, preserves firstSeen, only actual data corrections change record, no translation',async()=>{
  let t=NOW,calls=0;
  const store=new TrackerStore({sources:[source],now:()=>new Date(t),translator:{translateIncidents:async()=>assert.fail('Official legal entity name should not be translated')},
    fetchImpl:async(url,opts)=>{
      assert.equal(url,WASHINGTON_AG_FEED_URL);
      assert.equal(opts.headers.Accept,'application/json');
      calls++;
      if(calls===1)return response([row(100)],{ETag:'"public-fixture-v1"'});
      assert.equal(opts.headers['If-None-Match'],'"public-fixture-v1"');
      if(calls===2)return new Response(null,{status:304});
      return response([row(100,{washingtoniansaffected:'1300'})],{ETag:'"public-fixture-v2"'});
    }});
  const first=await store.pollSource(source,{respectSchedule:true});
  assert.equal(first.ok,true);
  const before=store.sortedIncidents()[0];
  const journal=new RevisionJournal();journal.publish(store.sortedIncidents());const revision=journal.revision;
  t+=5*60_000;
  assert.equal((await store.pollAll())[0].deferred,true);assert.equal(calls,1);
  t=NOW+source.intervalMs;
  const check=await store.pollSource(source,{respectSchedule:true});
  assert.equal(check.notModified,true);
  assert.equal(store.sortedIncidents()[0],before);
  assert.equal(journal.publish(store.sortedIncidents()),false);
  assert.equal(journal.revision,revision);
  t+=source.intervalMs;
  const correction=await store.pollSource(source,{respectSchedule:true});
  assert.equal(correction.refreshed.length,1);
  const after=store.sortedIncidents()[0];
  assert.equal(after.id,before.id);assert.equal(after.firstSeenAt,before.firstSeenAt);assert.equal(after.reportedAt,null);
  assert.equal(after.disclosure.affectedResidents,1300);
  assert.equal(after.updatedAt,iso(t));
  assert.equal(journal.publish(store.sortedIncidents()),true);
  assert.equal(store.getSnapshot().stats.last24h,0);
  assert.equal(store.getSnapshot().stats.officialDisclosures,1);
});

const genericReport=(i)=>({
  id:'private-test-news-'+i,kind:'breach',kindGroup:'BREACH',typeLabel:'BREACH',
  title:'Private test firm reports data breach '+i,headline:'Private test firm reports data breach '+i,
  summary:'Synthetic fixture, not public data',sourceId:'the-record',source:{id:'the-record',name:'The Record',url:'https://therecord.media/private-fixture-'+i},
  verification:{status:'reported',label:'PUBLIC REPORT'},reportedAt:iso(NOW-(i+1)*60_000),
  reportDateStatus:'published',firstSeenAt:iso(NOW-i*60_000),location:null
});

test('720-cap retains all 700 ordinary reports plus latest 20 official notices, prune only official oldest on next record; old 18-source seed accepted',async()=>{
  assert.equal(MAX_STORED_INCIDENTS,720);
  assert.equal(MAX_REPORTED_INCIDENTS,700);
  assert.equal(MAX_OFFICIAL_DISCLOSURES,20);
  const prior={generatedAt:iso(NOW-1000),loading:false,
    sources:SOURCES.slice(0,18).map(s=>({id:s.id,status:'online',lastSuccessAt:iso(NOW-1000),lastAttemptAt:iso(NOW-1000)})),
    incidents:Array.from({length:700},(_,i)=>genericReport(i))};
  assert.equal(validateCollectorSeed(prior,NOW).sources.length,18);
  let t=NOW,calls=0;
  const older=Array.from({length:20},(_,i)=>row(100+i,{datesubmitted:`2026-10-${String(i+1).padStart(2,'0')}T00:00:00.000`}));
  const moreRecent=row(999,{datesubmitted:'2026-12-15T00:00:00.000'});
  const store=new TrackerStore({previousSnapshot:prior,now:()=>new Date(t),translator:null,
    fetchImpl:async(url)=>{assert.equal(url,WASHINGTON_AG_FEED_URL);return response(++calls===1?older:[moreRecent,...older.slice(1)]);}});
  await store.pollSource(source);
  const first=store.getSnapshot();
  assert.equal(first.incidents.length,720);
  assert.equal(first.sources.length,19);
  assert.equal(first.stats.officialDisclosures,20);
  assert.equal(first.incidents.filter(i=>!isWashingtonDisclosure(i)).length,700);
  assert.equal(validateCollectorSeed(first,NOW).incidents.length,720);
  const originalIds=new Set(prior.incidents.map(i=>i.id));
  assert.equal(first.incidents.filter(i=>originalIds.has(i.id)).length,700);
  t+=source.intervalMs;
  await store.pollSource(source);
  const second=store.getSnapshot();
  assert.equal(second.incidents.length,720);
  assert.equal(second.incidents.filter(i=>originalIds.has(i.id)).length,700);
  const official=second.incidents.filter(isWashingtonDisclosure);
  assert.equal(official.length,20);
  assert.equal(official[0].disclosure.recordId,'999');
  assert.ok(!official.some(i=>i.disclosure.recordId==='100'));
  // A malformed supposedly official prior row is never promoted or mapped.
  const corrupted={...second,incidents:second.incidents.map(i=>i.disclosure?.recordId==='999'?{...i,source:{...i.source,url:'https://fake.example'}}:i)};
  const restored=new TrackerStore({previousSnapshot:corrupted,now:()=>new Date(t),translator:null});
  assert.equal(restored.sortedIncidents().length,719);
  assert.ok(!restored.sortedIncidents().some(i=>i.source?.url==='https://fake.example'));
});
