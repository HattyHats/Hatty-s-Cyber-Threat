import {
  SENSOR_API, SENSOR_SOURCE_ID, SENSOR_INTERVAL_MS,
  normalizeDShieldRows, utcDateWindow, validateSensorSummary
} from '../src/data/SensorSummary.js';

const TIMEOUT_MS = 12_000;
const MAX_BYTES = 100_000;

/** Fetch an attributed daily aggregate from DShield at most once per hour,
 * shared across build jobs via the prior public snapshot. Never return raw
 * source or destination identifiers, and never affect incident feed status. */
export async function fetchSensorSummary(previous, {
  fetchImpl = globalThis.fetch,
  now = new Date(),
  timeoutMs = TIMEOUT_MS,
  signal
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(nowMs)) throw new TypeError('Invalid clock');
  const candidate = validateSensorSummary(previous);
  const old = candidate && (!candidate.lastSuccessAt || Date.parse(candidate.lastSuccessAt) <= nowMs) ? candidate : null;
  if (old) {
    const lastAttempt = Date.parse(old.lastAttemptAt);
    const retryAfter = old.retryAfterAt ? Date.parse(old.retryAfterAt) : 0;
    // Mild execution-clock skew should not trigger a duplicate request.
    if ((lastAttempt <= nowMs + 5*60*1000 && nowMs - lastAttempt < SENSOR_INTERVAL_MS)
        || retryAfter > nowMs) return old;
  }
  const timestamp = new Date(nowMs).toISOString();
  const dates = utcDateWindow(nowMs);
  const url = `${SENSOR_API}/${dates[0]}/${dates.at(-1)}?json`;
  let retryAfterAt = null;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once:true });
  const timer = setTimeout(abort, timeoutMs);
  try {
    if (controller.signal.aborted) throw new Error('Aborted');
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'ThreatSphere3D (+https://github.com/HattyHats/Hatty-s-Cyber-Threat)' },
      signal: controller.signal
    });
    if (response.status === 429) {
      const retry = response.headers?.get('retry-after');
      const ms = /^\d+$/.test(retry || '') ? nowMs + Number(retry)*1000 : Date.parse(retry);
      const waitUntil = Math.max(nowMs + SENSOR_INTERVAL_MS, Number.isFinite(ms) ? ms : 0);
      retryAfterAt = new Date(Math.min(waitUntil, nowMs+7*24*SENSOR_INTERVAL_MS)).toISOString();
    }
    if (!response.ok) throw new Error('DShield aggregate HTTP error');
    // Declared length and actual size both guarded; source is a tiny aggregate.
    const declared = Number(response.headers?.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_BYTES) throw new Error('Aggregate response too large');
    let text;
    if (response.body?.getReader) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      text = '';
      let bytes = 0;
      while (true) {
        const {done,value} = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_BYTES) { await reader.cancel(); throw new Error('Aggregate response too large'); }
        text += decoder.decode(value, {stream:true});
      }
      text += decoder.decode();
    } else {
      text = await response.text();
      if (new TextEncoder().encode(text).byteLength > MAX_BYTES) throw new Error('Aggregate response too large');
    }
    const rows = normalizeDShieldRows(JSON.parse(text), nowMs);
    return { source:SENSOR_SOURCE_ID, status:'ok', lastAttemptAt:timestamp, lastSuccessAt:timestamp, retryAfterAt:null, rows };
  } catch {
    // Keep the verified last good payload and surface stale/unavailable state.
    // Do not expose an upstream response body or internal error to users.
    return {
      source:SENSOR_SOURCE_ID, status:'error', lastAttemptAt:timestamp,
      lastSuccessAt:old?.lastSuccessAt ?? null, retryAfterAt, rows:old?.rows ?? []
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
