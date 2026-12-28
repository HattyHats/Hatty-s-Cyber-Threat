import test from 'node:test';
import assert from 'node:assert/strict';
import { FILTER_DEFAULTS, countryKey, matchesObservatory, publishedTime, summarizeReports } from '../src/ui/Observatory.js';
const now = Date.parse('2026-12-28T15:00:00Z');
const mk = (reportedAt, status = 'reported', countryCode = 'US') => ({
  reportedAt,
  verification: {status},
  kind: status === 'unverified-claim' ? 'ransomware_claim' : 'breach',
  kindGroup: status === 'unverified-claim' ? 'RANSOMWARE' : 'BREACH',
  location: countryCode ? {countryCode, country: countryCode === 'US' ? 'United States' : 'Canada'} : null,
});
const data = [
  mk('2026-12-28T12:00:00Z'),
  mk('2026-12-22T12:00:00Z', 'unverified-claim','CA'),
  mk(null,'reported',null),
  mk('2026-12-29T12:00:00Z','reported','CA'),
  mk('2026-11-15T12:00:00Z','unverified-claim','US'),
];
const filter = props => data.filter(i=>matchesObservatory(i,{...FILTER_DEFAULTS,...props},now));
test('never interpret missing, invalid or non-string dates as current or epoch',()=>{
  for (const value of [null,undefined,'',42,'invalid']) assert.equal(publishedTime({reportedAt:value}),null);
  assert.equal(publishedTime(data[0]),Date.parse(data[0].reportedAt));
});
test('rolling time windows exclude unknown/future dates and compose with evidence and country',()=>{
  assert.deepEqual(filter({window:'1'}),[data[0]]);
  assert.deepEqual(filter({window:'7'}),data.slice(0,2));
  assert.deepEqual(filter({window:'7', verification:'claims', country:'CA'}),[data[1]]);
  assert.deepEqual(filter({window:'unknown', country:'unknown'}),[data[2]]);
  assert.equal(countryKey(data[2]),'unknown');
});
test('claims and public reports are distinct labels, not verified incidents',()=>{
  assert.deepEqual(filter({verification:'claims'}),[data[1],data[4]]);
  assert.deepEqual(filter({verification:'reports'}),[data[0],data[2],data[3]]);
  const unknown = {...data[0], verification: undefined};
  assert.equal(matchesObservatory(unknown,{...FILTER_DEFAULTS,verification:'reports'},now),false);
});
test('summaries count actual retained reports and omit unknown/future dates from UTC bins',()=>{
  const summary = summarizeReports(data,now);
  assert.equal(summary.total,5); assert.equal(summary.claims,2); assert.equal(summary.reported,3);
  assert.equal(summary.unknownDates,1); assert.equal(summary.unknownLocations,1);
  assert.deepEqual(summary.days.map(x=>x.count),[1,0,0,0,0,0,1]);
  assert.equal(summary.regions.find(x=>x.code==='US').count,2);
  assert.equal(summary.regions.find(x=>x.code==='CA').count,2);
});
