import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SENSOR_SOURCE_ID, SENSOR_INTERVAL_MS, normalizeDShieldRows, validateSensorSummary,
  sensorSummaryStatus, utcDateWindow
} from '../src/data/SensorSummary.js';
import { fetchSensorSummary } from '../server/sensor-summary.mjs';

const now = Date.parse('2026-12-31T12:00:00.000Z');
const row = {date:'2026-12-31', records:8, sources:6, targets:2};
const reply = rows => new Response(JSON.stringify(rows), {headers:{'Content-Type':'application/json'}});
const sample = {
  source:SENSOR_SOURCE_ID, status:'ok', lastAttemptAt:new Date(now).toISOString(),
  lastSuccessAt:new Date(now).toISOString(), retryAfterAt:null, rows:[row]
};

test('public API rows only retain aggregate numeric fields and date, not arbitrary identifiers',()=>{
  assert.deepEqual(normalizeDShieldRows([
    {...row, unknownField:'ignored'}, {date:'2026-12-30',reports:900,sources:6,targets:12}
  ],now),[
    {date:'2026-12-30',records:900,sources:6,targets:12},row
  ]);
  assert.deepEqual(utcDateWindow(now),['2026-12-25','2026-12-26','2026-12-27','2026-12-28','2026-12-29','2026-12-30','2026-12-31']);
});
test('invalid, absent, future, duplicate and out-of-window data never masquerade as zero records',()=>{
  for (const value of [[],{},[null],[{...row,records:null}],[{...row,records:'8'}],
    [{...row,records:-1}],[{...row,date:'2027-01-01'}],[{...row,date:'2026-12-24'}],
    [{...row,date:'2026-12-32'}],[row,row]]) {
    assert.throws(()=>normalizeDShieldRows(value,now));
  }
  assert.equal(normalizeDShieldRows([{...row, records:0}],now)[0].records,0);
});
test('actual dated rows checked at most hourly, no new fetch when prior attempt recent', async ()=>{
  let calls = 0;
  const fetchImpl = async (url,options) => {
    calls++;
    assert.equal(url,'https://isc.sans.edu/api/dailysummary/2026-12-25/2026-12-31?json');
    assert.equal(options.headers.Accept,'application/json');
    return reply([row]);
  };
  const first = await fetchSensorSummary(null,{now,fetchImpl});
  assert.deepEqual(first,sample);
  assert.deepEqual(await fetchSensorSummary(first,{now:now+SENSOR_INTERVAL_MS-1,fetchImpl}),sample);
  assert.equal(calls,1);
  assert.equal((await fetchSensorSummary(first,{now:now+SENSOR_INTERVAL_MS,fetchImpl})).status,'ok');
  assert.equal(calls,2);
});
test('error and malformed upstream payload keep last good dated summary, never overwrite with fake data',async ()=>{
  for (const fetchImpl of [async()=>{throw new Error('down')},async()=>new Response('not json'),async()=>reply([]),async()=>new Response('Unavailable',{status:503})]) {
    const failed = await fetchSensorSummary(sample,{now:now+SENSOR_INTERVAL_MS,fetchImpl});
    assert.deepEqual(failed.rows,[row]); assert.equal(failed.lastSuccessAt,sample.lastSuccessAt);
    assert.equal(failed.status,'error');
    assert.equal(sensorSummaryStatus(failed,now+SENSOR_INTERVAL_MS).state,'cached');
    assert.ok(validateSensorSummary(failed));
  }
});
test('first fetch failure creates empty unavailable summary, even if retried within hour',async ()=>{
  const first = await fetchSensorSummary(null,{now,fetchImpl:async()=>reply([])});
  assert.equal(first.status,'error'); assert.deepEqual(first.rows,[]);
  assert.equal(sensorSummaryStatus(first,now).state,'unavailable');
  let called = false;
  const second = await fetchSensorSummary(first,{now:now+1000,fetchImpl:async()=>{called=true;return reply([row])}});
  assert.equal(called,false); assert.deepEqual(second,first);
});
test('429 respects the Retry-After and no further upstream request until permitted',async ()=>{
  const errored = await fetchSensorSummary(sample,{now:now+SENSOR_INTERVAL_MS,fetchImpl:async()=>new Response(null,{status:429,headers:{'Retry-After':'7200'}})});
  assert.equal(Date.parse(errored.retryAfterAt),now+3*SENSOR_INTERVAL_MS);
  let called=false;
  await fetchSensorSummary(errored,{now:now+2*SENSOR_INTERVAL_MS,fetchImpl:async()=>{called=true;return reply([row])}});
  assert.equal(called,false);
});
test('status distinguishes cached, delayed and unavailable without calling it live attacks',()=>{
  assert.equal(sensorSummaryStatus(sample,now+1000).state,'current');
  assert.equal(sensorSummaryStatus(sample,now+3*SENSOR_INTERVAL_MS).state,'stale');
  assert.equal(sensorSummaryStatus({...sample,rows:[{...row,date:'2026-12-29'}]},now).state,'stale');
  assert.equal(sensorSummaryStatus(null,now).state,'unavailable');
  assert.equal(validateSensorSummary({...sample,rows:[{...row,records:-4}]}),null);
  assert.equal(validateSensorSummary({...sample,status:'ok',lastSuccessAt:null}),null);
});
test('explicit abort does not issue a request; preserves previous valid data',async ()=>{
  const controller = new AbortController();controller.abort();
  const result = await fetchSensorSummary(sample,{now:now+SENSOR_INTERVAL_MS,signal:controller.signal,fetchImpl:async()=>{throw new Error('should not fetch')}});
  assert.equal(result.status,'error'); assert.deepEqual(result.rows,[row]);
});
