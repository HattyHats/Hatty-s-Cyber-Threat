/**
 * Official CISA KEV catalog aggregate for the separate defensive alert center.
 * Only count and dates are exposed. Never include raw vulnerability records,
 * product details, target data or exploit instructions in the public snapshot.
 */
export const KEV_CATALOG_URL = 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog';
export const KEV_FEED_URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';
export const KEV_REFRESH_MS = 6 * 60 * 60_000;
export const KEV_RETRY_MS = 60 * 60_000;
export const KEV_MAX_AGE_MS = 12 * 60 * 60_000;
const MAX_BYTES = 8_000_000;
const MAX_COUNT = 25_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CVE = /^CVE-\d{4}-\d{4,}$/;
const validDate = v => typeof v === 'string' && DATE.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const timestamp = value => typeof value === 'string' && value.length ? Date.parse(value) : NaN;
const knownTime = (value, now) => {
  const ms = timestamp(value);
  return Number.isFinite(ms) && ms <= now.getTime() ? new Date(ms).toISOString() : null;
};

function emptyState() {
  return {
    source: 'CISA Known Exploited Vulnerabilities (KEV)',
    sourceUrl: KEV_CATALOG_URL,
    status: 'unavailable',
    catalogCount: null,
    catalogPublishedAt: null,
    latestAddedDate: null,
    checkedAt: null,
    lastAttemptAt: null
  };
}

/** Return only validated, aggregate data even when restoring a previous file. */
export function normalizeDefensiveAlerts(previous, now = new Date()) {
  const base = emptyState();
  if (!previous || typeof previous !== 'object') return base;
  const today = now.toISOString().slice(0, 10);
  base.lastAttemptAt = knownTime(previous.lastAttemptAt, now);
  if (!Number.isSafeInteger(previous.catalogCount) || previous.catalogCount <= 0 ||
      previous.catalogCount > MAX_COUNT ||
      !validDate(previous.latestAddedDate) || previous.latestAddedDate > today) return base;
  base.checkedAt = knownTime(previous.checkedAt, now);
  if (!base.checkedAt) return base;
  base.catalogCount = previous.catalogCount;
  base.catalogPublishedAt = knownTime(previous.catalogPublishedAt, now);
  base.latestAddedDate = previous.latestAddedDate;
  if (!base.lastAttemptAt || timestamp(base.lastAttemptAt) < timestamp(base.checkedAt)) {
    base.lastAttemptAt = base.checkedAt;
  }
  const isOld = now.getTime() - timestamp(base.checkedAt) >= KEV_MAX_AGE_MS;
  const failedLastAttempt = previous.status !== 'current' ||
    timestamp(base.lastAttemptAt) > timestamp(base.checkedAt);
  base.status = isOld || failedLastAttempt ? 'stale' : 'current';
  return base;
}

/** Parse an official catalog without emitting any per-vulnerability records. */
export function curateDefensiveAlerts(data, now = new Date()) {
  if (!data || !Array.isArray(data.vulnerabilities) || data.vulnerabilities.length === 0 ||
      data.vulnerabilities.length > MAX_COUNT ||
      !Number.isSafeInteger(data.count) || data.count !== data.vulnerabilities.length) {
    throw new Error('Invalid or incomplete CISA KEV catalog');
  }
  const today = now.toISOString().slice(0, 10);
  const seen = new Set();
  let latest = null;
  for (const item of data.vulnerabilities) {
    if (!CVE.test(item?.cveID || '') || !validDate(item?.dateAdded) || item.dateAdded > today ||
        seen.has(item.cveID)) throw new Error('Invalid CISA KEV record');
    seen.add(item.cveID);
    if (!latest || item.dateAdded > latest) latest = item.dateAdded;
  }
  return {
    ...emptyState(),
    status: 'current',
    catalogCount: seen.size,
    catalogPublishedAt: knownTime(data.dateReleased, now),
    latestAddedDate: latest,
    checkedAt: now.toISOString(),
    lastAttemptAt: now.toISOString()
  };
}

async function boundedJson(response) {
  if (Number(response.headers.get('Content-Length')) > MAX_BYTES) throw new Error('CISA catalog too large');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing CISA response body');
  let total = 0;
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BYTES) {
        await reader.cancel();
        throw new Error('CISA catalog too large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

/**
 * Static deploys may run every five minutes, but the KEV catalog is checked
 * at most every six hours (one hour on failure). A restart can use prior data.
 * Errors leave the previous successful aggregate intact.
 */
export async function fetchDefensiveAlerts(previous = null, {
  fetchImpl = globalThis.fetch,
  now = new Date(),
  signal = null
} = {}) {
  const cached = normalizeDefensiveAlerts(previous, now);
  const lastAttemptMs = timestamp(cached.lastAttemptAt);
  const minInterval = cached.status === 'current' ? KEV_REFRESH_MS : KEV_RETRY_MS;
  if (Number.isFinite(lastAttemptMs) && now.getTime() - lastAttemptMs < minInterval) return cached;

  const timeout = AbortSignal.timeout(20_000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const res = await fetchImpl(KEV_FEED_URL, {
      signal: combinedSignal,
      headers: { Accept: 'application/json', 'User-Agent': 'ThreatSphere/2.2 defensive-catalog summary' },
      cache: 'no-cache'
    });
    if (!res.ok) throw new Error('CISA KEV feed unavailable');
    return curateDefensiveAlerts(await boundedJson(res), now);
  } catch {
    return {
      ...cached,
      status: cached.checkedAt ? 'stale' : 'unavailable',
      lastAttemptAt: now.toISOString()
    };
  }
}
