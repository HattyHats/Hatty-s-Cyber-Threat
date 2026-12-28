import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReportedIncidentsAdapter, validateSnapshot } from '../src/telemetry/ReportedFeed.js';
import { deriveSourceHealth, STALE_AFTER_MS } from '../src/ui/HUD.js';
import { formatUTCDateTime, formatRelativeTime, formatShortUTC, reportTimestamp } from '../src/ui/format.js';

const NOW = Date.parse('2026-12-28T21:04:30.000Z');
const iso = timestamp => new Date(timestamp).toISOString();
const source = (options = {}) => ({
  id: 'fixture-news', name: 'Local test fixture', status: 'online',
  lastSuccessAt: iso(NOW - 120_000), lastErrorAt: null, ...options
});
const report = (options = {}) => ({
  id: 'local-test-report', title: 'Test fixture (not production data)', kind: 'cyberattack',
  reportedAt: iso(NOW - 600_000), firstSeenAt: iso(NOW - 300_000),
  location: null, source: { name: 'Local test fixture' },
  verification: { status: 'reported', label: 'PUBLIC REPORT' }, ...options
});
const snapshot = (options = {}) => ({
  loading: false, generatedAt: iso(NOW - 60_000),
  incidents: [report()], sources: [source()], stats: {}, ...options
});
const response = payload => ({ ok: true, json: async () => payload });
const settle = () => new Promise(resolve => setImmediate(resolve));

test('null / empty / invalid time is unknown (not 1970); future report has a visible source-time label', () => {
  for (const value of [null, undefined, '', false, [], 'unknown']) {
    assert.equal(reportTimestamp(value), null);
    assert.equal(formatUTCDateTime(value), 'Unknown time');
    assert.equal(formatShortUTC(value), 'Unknown time');
    assert.equal(formatRelativeTime(value, NOW), 'Unknown time');
  }
  assert.match(formatRelativeTime(iso(NOW + 600_000), NOW), /^Future-dated/);
  assert.equal(formatRelativeTime(iso(NOW), NOW), 'just now');
  assert.equal(formatRelativeTime(iso(NOW - 60_000), NOW), '1m ago');
});

test('source freshness is unrelated to browser poll and ages with the clock', () => {
  const data = snapshot();
  const current = deriveSourceHealth(data.sources, data.generatedAt, NOW);
  assert.equal(current.status, 'current');
  assert.equal(current.fresh, 1);
  assert.equal(current.total, 1);
  assert.equal(current.lastAttemptMs, reportTimestamp(data.sources[0].lastSuccessAt));
  const sourceOld = deriveSourceHealth(data.sources, data.generatedAt, NOW + STALE_AFTER_MS - 120_000);
  assert.equal(sourceOld.status, 'unavailable');
  assert.equal(sourceOld.fresh, 0);
  const snapshotOld = deriveSourceHealth(data.sources, data.generatedAt, NOW + STALE_AFTER_MS);
  assert.equal(snapshotOld.status, 'stale');
  assert.equal(snapshotOld.fresh, 0);
  const reconnecting = deriveSourceHealth(data.sources, data.generatedAt, NOW, 'reconnecting');
  assert.equal(reconnecting.status, 'reconnecting');
  assert.equal(reconnecting.fresh, 1, 'last known upstream successes still have a valid timestamp');
  assert.equal(deriveSourceHealth([], null, NOW, 'offline').status, 'offline');
});

test('mixed feed health distinguishes unavailable, failed, stale, and current sources', () => {
  const sources = [
    source(),
    source({ id: 'degraded', status: 'degraded', lastAttemptAt: iso(NOW - 90_000), lastErrorAt: iso(NOW - 90_000) }),
    source({ id: 'offline', status: 'offline', lastSuccessAt: null, lastErrorAt: iso(NOW - 90_000) }),
    source({ id: 'old', lastSuccessAt: iso(NOW - STALE_AFTER_MS) }),
    source({ id: 'unknown', lastSuccessAt: null }),
    source({ id: 'future', lastSuccessAt: iso(NOW + 3_600_000) }),
  ];
  const health = deriveSourceHealth(sources, iso(NOW - 60_000), NOW);
  assert.equal(health.status, 'partial');
  assert.equal(health.fresh, 1);
  assert.equal(health.total, 6);
  assert.deepEqual(health.checked.map(entry => entry.status), ['fresh','degraded','offline','stale','unknown','unknown']);
  assert.equal(health.checked[1].attempt, NOW - 90_000);
});

test('validateSnapshot rejects malformed/duplicate or impossible top-level data; normalizes individual unknown data', () => {
  for (const invalid of [null, [], {}, snapshot({sources: []}), snapshot({generatedAt:null}),
    snapshot({generatedAt: '2026-02-31T00:00:00Z'}),
    snapshot({generatedAt: iso(NOW + 2*60_000)}),
    snapshot({incidents:[report(), report()]}), snapshot({sources:[source(), source()]})]) {
    assert.throws(() => validateSnapshot(invalid, NOW));
  }
  const data = validateSnapshot(snapshot({
    incidents: [
      report({reportedAt:'garbled',firstSeenAt:null,location:{lat:100,lon:30,country:'Test'}}),
      report({id:'different',reportedAt:'2026-02-31T00:00:00Z',kind:'ransomware_claim',verification:{status:'reported'}})
    ],
    sources: [source({lastSuccessAt:'garbled',lastAttemptAt:'garbled'})]
  }), NOW);
  assert.equal(data.incidents[0].reportedAt, null);
  assert.equal(data.incidents[0].firstSeenAt, null);
  assert.equal(data.incidents[0].location, null);
  assert.equal(data.incidents[1].reportedAt, null);
  assert.equal(data.incidents[1].verification.status, 'unverified-claim');
  assert.equal(data.sources[0].lastSuccessAt, null);
  assert.equal(data.sources[0].lastAttemptAt, null);
});

test('adapter keeps last real data across error, rollback, and loading payload; deduplicates unchanged snapshots and recovers', async () => {
  let next = snapshot();
  let reject = false;
  let currentTime = NOW;
  const events = { snapshots: [], status: [], requests: [] };
  const adapter = new ReportedIncidentsAdapter({
    now: () => currentTime,
    pollIntervalMs: 100_000, retryIntervalMs: 100_000,
    fetchImpl: async () => {
      if (reject) throw new Error('fixture offline');
      return response(next);
    }
  });
  adapter.on('snapshot', x => events.snapshots.push(x))
    .on('connection', x => events.status.push(x)).on('request', x => events.requests.push(x));
  adapter.isRunning = true;
  try {
    await adapter._refresh();
    assert.equal(events.status.at(-1), 'live');
    assert.equal(events.snapshots.length, 1);
    currentTime += 1000;
    await adapter._refresh(); // same generatedAt only updates transport health
    assert.equal(events.snapshots.length, 1);
    assert.equal(events.requests.at(-1).lastSuccessAt, iso(currentTime));

    next = snapshot({generatedAt:iso(NOW - 180_000),incidents:[]});
    await adapter._refresh();
    assert.equal(events.status.at(-1), 'reconnecting');
    assert.equal(events.snapshots.length, 1);
    assert.equal(events.requests.at(-1).lastErrorAt, iso(currentTime));
    next = snapshot({generatedAt:iso(currentTime),loading:true,incidents:[]});
    await adapter._refresh();
    assert.equal(events.snapshots.length, 1);

    reject = true;
    await adapter._refresh();
    assert.equal(events.status.at(-1), 'reconnecting');
    assert.equal(events.snapshots.length, 1);
    reject = false;
    currentTime += 1000;
    next = snapshot({generatedAt:iso(currentTime),incidents:[report({id:'second'})]});
    await adapter._refresh();
    assert.equal(events.status.at(-1), 'live');
    assert.equal(events.requests.at(-1).lastErrorAt, null);
    assert.equal(events.snapshots.length, 2);
    assert.equal(events.snapshots.at(-1).incidents[0].id, 'second');
  } finally {
    adapter.stop();
  }
});

test('hidden tab cancels in-flight read and ignores a late result, resumes exactly one immediate check', async () => {
  const priorDocument = globalThis.document;
  const doc = new EventTarget();
  doc.visibilityState = 'visible';
  globalThis.document = doc;
  const pending = [], accepted = [];
  const adapter = new ReportedIncidentsAdapter({
    now: () => NOW, pollIntervalMs: 100_000,
    fetchImpl: (_, options) => new Promise(resolve => pending.push({resolve, signal:options.signal}))
  });
  adapter.on('snapshot', x => accepted.push(x));
  try {
    adapter.start();
    assert.equal(pending.length, 1);
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(pending[0].signal.aborted, true);
    assert.equal(adapter.activeController, null);
    assert.equal(adapter.timer, null);
    pending[0].resolve(response(snapshot()));
    await settle();
    assert.equal(accepted.length, 0);
    assert.equal(adapter.timer, null);
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    assert.equal(pending.length, 2);
    pending[1].resolve(response(snapshot()));
    await settle();
    assert.equal(accepted.length, 1);
    assert.equal(adapter.connectionState, 'live');
    assert.ok(adapter.timer);
  } finally {
    adapter.stop();
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  }
});
