import test from 'node:test';
import assert from 'node:assert/strict';
import { COUNTRY_LAND_POINTS } from '../src/telemetry/shared/country-land-points.js';
import { locationFromCountryCode } from '../src/telemetry/shared/locations.js';
import { summarizeArrivalBatch, watchCadenceLabel, isNewArchiveArrival } from '../src/ui/LiveWatch.js';
const report = (id, day, location, claim = false) => ({ id, reportedAt: day, location, verification: { status: claim ? 'unverified-claim' : 'reported' } });
test('arrivals are grouped and bounded without inventing map locations', () => {
  const rows = [report('a','2026-12-30T00:00:00Z',locationFromCountryCode('PH')), report('b','2026-12-31T00:00:00Z',locationFromCountryCode('PH'),true), report('c','2026-12-31T01:00:00Z',null)];
  const batch = summarizeArrivalBatch([...rows,rows[0],report('invalid',null,null)]);
  assert.equal(batch.count,3); assert.equal(batch.claims,1); assert.equal(batch.latest.id,'c'); assert.deepEqual(batch.pulseIds,['b']);
  assert.equal(summarizeArrivalBatch([]),null);
  assert.equal(summarizeArrivalBatch(Array.from({length:20},(_,i)=>report(String(i),'2026-12-31T00:00:00Z',locationFromCountryCode(Object.keys(COUNTRY_LAND_POINTS)[i])))).pulseIds.length,8);
});
test('fast cadence is not promised before incremental readiness', () => {
  assert.equal(watchCadenceLabel(null,true),'Waiting for collector');
  assert.equal(watchCadenceLabel({syncMode:'legacy',intervalMs:60000},true),'Waiting · 60s');
  assert.equal(watchCadenceLabel({syncMode:'incremental',intervalMs:15000},true),'Every 15s · visible');
});

test('archive arrivals may have an earlier publication than collection, never relabel old archive items', () => {
  const now = Date.parse('2026-12-31T22:00:00Z');
  const report = {reportedAt:'2026-12-31T21:50:00Z',firstSeenAt:'2026-12-31T21:59:00Z'};
  assert.equal(isNewArchiveArrival(report,now-120000,now),true);
  assert.equal(isNewArchiveArrival({...report,firstSeenAt:'2026-12-31T21:00:00Z'},now-120000,now),false);
  assert.equal(isNewArchiveArrival({...report,reportedAt:'2026-12-29T21:00:00Z'},now-120000,now),false);
});
