/** Optional, visitor-driven transport for a specifically configured hosted tracker.
 * Archive, publisher and collector freshness remain separate. No service pings are
 * required when this page is hidden, stopped, or the collector is not configured. */
import { reportTimestamp } from '../ui/format.js';
import { sourceCheckMaxAgeMs } from './shared/source-freshness.js?v=27';
import { mergeDirectArchive } from './DirectReportedFeed.js?v=27';

const MAX_SNAPSHOT_BYTES = 8_000_000;
const MAX_SESSION_COLLECTOR_RECORDS = 720;
const MAX_STORED_COLLECTOR_KEYS = 2500;
const SOURCE_MAX_AGE_MS = 15 * 60_000;
const CLOCK_SKEW_MS = 60_000;
const COLLECTOR_PATHS = new Set(['/api/incidents', '/data/snapshot.json']);
const LOOPBACK = new Set(['localhost','127.0.0.1','::1','[::1]']);
export const COLLECTOR_INTERVAL_MS = 60_000;
export const LIVE_WATCH_INTERVAL_MS = 15_000;
export const COLLECTOR_TIMEOUT_MS = 90_000;
export const COLLECTOR_MAX_RETRY_MS = 5 * 60_000;

/** Accept an exact configured service address, never a visitor-supplied remote
 * proxy URL. Loopback is restricted to a loopback-hosted development preview. */
export function resolveCollectorUrl(value, pageHostname = globalThis.location?.hostname) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.username || url.password || url.search || url.hash || !COLLECTOR_PATHS.has(url.pathname)) return null;
    const deployed = url.protocol === 'https:' && !url.port &&
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.onrender\.com$/.test(url.hostname);
    const local = LOOPBACK.has(String(pageHostname || '').toLowerCase()) &&
      LOOPBACK.has(url.hostname.toLowerCase()) && ['http:','https:'].includes(url.protocol);
    return deployed || local ? url.href : null;
  } catch { return null; }
}

export async function readCollectorJson(response, maxBytes = MAX_SNAPSHOT_BYTES) {
  const type = response.headers?.get?.('content-type') || '';
  if (!/^application\/(?:json|[\w.+-]+\+json)(?:\s*;|\s*$)/i.test(type)) {
    throw new Error('Collector did not return JSON');
  }
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('Collector response exceeds size limit');
  if (!response.body?.getReader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).length > maxBytes) throw new Error('Collector response exceeds size limit');
    return JSON.parse(text);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '', total = 0;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(()=>{});
        throw new Error('Collector response exceeds size limit');
      }
      text += decoder.decode(value,{stream:true});
    }
    return JSON.parse(text + decoder.decode());
  } finally { reader.releaseLock(); }
}

export function createCollectorState(url) {
  return {
    enabled: Boolean(url), status: url ? 'connecting' : 'disabled', origin: url ? new URL(url).origin : null,
    lastAttemptAt:null,lastSuccessAt:null,lastErrorAt:null,lastError:null,
    generatedAt:null,lastCollectionAt:null,archiveGeneratedAt:null,sources:[],
    accepted:0,retained:0,active:false,seedStatus:null,ready:false,
    liveWatch:false,watchActive:false,intervalMs:COLLECTOR_INTERVAL_MS,syncMode:null,
    paused:false,checking:false,nextCheckAt:null
  };
}

function temporal(value) {
  return typeof value === 'string' ? reportTimestamp(value) : null;
}

function canonicalUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value);
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password) return null;
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$)/i.test(key)) url.searchParams.delete(key);
    }
    if (/^#(?:comments?|respond|utm_[\w-]+)$/i.test(url.hash)) url.hash = '';
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
    url.searchParams.sort();
    return url.href;
  } catch { return null; }
}

/** Match only same-publisher, same-verification records, never by headline or by
 * geography. IDs are a second authoritative identity because historic archives
 * may use legacy URL normalization. */
export function collectorIdentity(incident) {
  const source = incident?.sourceId || incident?.source?.id;
  const status = incident?.verification?.status;
  const url = canonicalUrl(incident?.source?.url);
  return typeof source === 'string' && source && typeof status === 'string' && url
    ? JSON.stringify([source,status,url]) : null;
}
function keyFor(incident) { return collectorIdentity(incident) || 'id:' + incident.id; }
function equivalentIdentity(a,b) {
  const aSource = a?.sourceId || a?.source?.id, bSource = b?.sourceId || b?.source?.id;
  return aSource === bSource && a?.verification?.status === b?.verification?.status;
}
function sortTime(incident) { return temporal(incident?.reportedAt) ?? temporal(incident?.firstSeenAt) ?? 0; }

export function collectorSourceCurrent(source, generatedMs, now = Date.now()) {
  const success = temporal(source?.lastSuccessAt);
  const failure = temporal(source?.lastErrorAt);
  // An archive seed is not evidence of an actual collector feed check.
  return source?.transport === 'collector' && source.status === 'online' &&
    generatedMs !== null && generatedMs <= now + CLOCK_SKEW_MS && now - generatedMs < SOURCE_MAX_AGE_MS &&
    success !== null && success <= now + CLOCK_SKEW_MS && success <= generatedMs + CLOCK_SKEW_MS &&
    now - success < sourceCheckMaxAgeMs(source) && (failure === null || failure <= success);
}

export function collectorSnapshotReady(payload, now = Date.now()) {
  const collectionTime = payload?.collector?.lastCollectionAt;
  const lastCollectionMs = typeof collectionTime === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(collectionTime)
    ? temporal(collectionTime) : null;
  const generatedMs = temporal(payload?.generatedAt);
  return !payload?.loading && payload?.collector?.ready === true &&
    payload?.collector?.bootstrapComplete === true &&
    lastCollectionMs !== null && generatedMs !== null && lastCollectionMs >= Date.UTC(2000,0,1) &&
    lastCollectionMs <= generatedMs + CLOCK_SKEW_MS && lastCollectionMs <= now + CLOCK_SKEW_MS;
}

export function updateCollectorOverlay(overlay, incoming, now = Date.now()) {
  const next = new Map(overlay);
  const byId = new Map([...next.entries()].map(([key,item])=>[item.id,key]));
  const observedAt = new Date(now).toISOString();
  for (const item of incoming) {
    const key = byId.get(item.id) || keyFor(item);
    const old = next.get(key);
    if (old && !equivalentIdentity(old,item)) continue;
    const oldTime = temporal(old?.firstSeenAt), newTime = temporal(item.firstSeenAt);
    next.set(key,{
      ...item, id:old?.id || item.id,
      firstSeenAt: oldTime !== null && (newTime === null || oldTime < newTime) ? old.firstSeenAt : item.firstSeenAt,
      source:{...item.source,retrieval:'remote-collector',transport:'remote-collector',collectorObservedAt:observedAt}
    });
    byId.set(item.id,key);
  }
  if (next.size <= MAX_SESSION_COLLECTOR_RECORDS) return next;
  return new Map([...next.entries()].sort(([,a],[,b])=>sortTime(b)-sortTime(a)).slice(0,MAX_SESSION_COLLECTOR_RECORDS));
}

/** Apply only explicit removals from an authoritative incremental baseline.
 * The collector overlay may use a legacy archive ID for the same canonical
 * report, so match same source, verification and canonical identity as well. */
export function removeCollectorOverlayRecords(overlay, removed) {
  if (!removed.length) return overlay;
  const next=new Map(overlay);
  const deletedById=new Map(removed.map(item=>[item.id,item]));
  const deletedByKey=new Map(removed.map(item=>[keyFor(item),item]));
  for (const [key,item] of next) {
    const deleted=deletedById.get(item.id) || deletedByKey.get(key) || deletedByKey.get(keyFor(item));
    if (deleted && equivalentIdentity(item,deleted)) next.delete(key);
  }
  return next;
}

export function rememberCollectorKeys(known, incidents) {
  for (const incident of incidents) {
    known.add(keyFor(incident));
    known.add('id:' + incident.id);
  }
  while (known.size > MAX_STORED_COLLECTOR_KEYS) known.delete(known.values().next().value);
}

export function identifyCollectorNewReports(incoming, {known, archive, directOverlay, collectorOverlay,
    previousSuccessAt, previousCollector, currentCollector, mode, now, hasLoaded}) {
  // A protocol full/pending/unchanged response is not proof that retained or
  // recovered history is a new arrival. Legacy full-only deployments retain
  // the earlier, conservatively publication-based rule while rolling over.
  if (!hasLoaded || !['delta','legacy'].includes(mode)) return [];
  const prior = temporal(previousSuccessAt);
  const priorCollection = temporal(previousCollector?.collector?.lastCollectionAt) ?? temporal(previousCollector?.generatedAt);
  const currentCollection = temporal(currentCollector?.collector?.lastCollectionAt) ?? temporal(currentCollector?.generatedAt);
  if ((mode === 'legacy' && prior === null) ||
      (mode === 'delta' && (priorCollection === null || currentCollection === null))) return [];
  const priorSources = new Map((previousCollector?.sources || []).filter(s=>s?.transport==='collector').map(s=>[s.id,s]));
  const other = new Set();
  for (const report of [...(archive?.incidents || []),...directOverlay.values(),...collectorOverlay.values()]) {
    other.add(keyFor(report)); other.add('id:' + report.id);
  }
  const dayAgo = now - 86_400_000;
  return incoming.filter(report => {
    const published = temporal(report.reportedAt);
    if (published === null || published > now || published < dayAgo ||
      known.has(keyFor(report)) || known.has('id:' + report.id) ||
      other.has(keyFor(report)) || other.has('id:' + report.id)) return false;
    if (mode === 'legacy') return published >= prior;
    // The same source's last successful completed poll is the strongest
    // evidence boundary. Sources are concurrent and a received report may
    // finish translation after a different source advances the global clock.
    // Fall back to the accepted collector generation when no real previous
    // same-source success is known. Never use a browser download timestamp.
    const observed = temporal(report.firstSeenAt);
    const priorSource = temporal(priorSources.get(report.sourceId || report.source?.id)?.lastSuccessAt);
    const cutoff = priorSource !== null && priorSource <= priorCollection ? priorSource : priorCollection;
    return observed !== null && observed >= cutoff && observed <= now &&
      observed <= currentCollection && published <= observed;
  }).map(report=>report.id);
}

function betterIntelligence(archive, hosted, key, now) {
  const a = archive?.[key], h = hosted?.[key];
  const timeField = key === 'sensorSummary' ? 'lastSuccessAt' : 'checkedAt';
  const aMs = temporal(a?.[timeField]), hMs = temporal(h?.[timeField]);
  const aAttempt = temporal(a?.lastAttemptAt), hAttempt = temporal(h?.lastAttemptAt);
  // Prefer a newer successful source check; on the same accepted data time
  // the most recent attempt is meaningful (including failure/cached status).
  const usableH = hMs !== null && hMs <= now + CLOCK_SKEW_MS;
  const usableA = aMs !== null && aMs <= now + CLOCK_SKEW_MS;
  const useHosted = usableH && (!usableA || hMs > aMs || (hMs === aMs && hAttempt !== null && hAttempt > (aAttempt ?? 0)));
  if (useHosted) return [h,'remote-collector'];
  if (a !== undefined) return [a,'archive'];
  if (h !== undefined) return [h,'remote-collector'];
  return [undefined,undefined];
}

/** Merge the bounded session collector overlay beside the independently read
 * archive. An overlapping canonical archive record remains authoritative;
 * collector-only records do not change the archive time or its source counts.
 * Direct publisher reports continue as their own overlay. */
export function mergeCollectorArchive(archive, overlay, latestCollector, state, directOverlay, directState,
    directEnabled, collectorNewIds = [], directNewIds = [], now = Date.now()) {
  const base = archive?.loading ? null : archive;
  const incidents = [...(base?.incidents || [])];
  const identities = new Map(incidents.map((item,index)=>[keyFor(item),index]));
  const ids = new Map(incidents.map((item,index)=>[item.id,index]));
  const hostedOnly = new Set();
  for (const item of overlay.values()) {
    const existingIndex = identities.get(keyFor(item)) ?? ids.get(item.id);
    if (existingIndex !== undefined) {
      const existing = incidents[existingIndex];
      if (!equivalentIdentity(existing,item)) continue;
      const oldSeen = temporal(existing.firstSeenAt), hostedSeen = temporal(item.firstSeenAt);
      // Keep earlier observed time if supplied by the collector; the rest of
      // the matching archive record, including verification/ID, stays intact.
      if (hostedSeen !== null && (oldSeen === null || hostedSeen < oldSeen)) {
        incidents[existingIndex] = {...existing,firstSeenAt:item.firstSeenAt,firstSeenProvenance:'remote-collector',
          archiveFirstSeenAt:existing.firstSeenAt || null};
      }
      continue;
    }
    const index = incidents.length;
    incidents.push(item); identities.set(keyFor(item),index); ids.set(item.id,index);
    hostedOnly.add(item.id);
  }

  let merged = { ...(base || {generatedAt:null,sources:[]}), loading:false, incidents,
    stats:{...(base?.stats || {})},
    collectorState:{...state,sources:[...state.sources]},
    collectorOnly:hostedOnly.size,collectorOnlyIds:[...hostedOnly],
    collectorNewIds:collectorNewIds.filter(id=>hostedOnly.has(id)),
    collectorGeneratedAt: latestCollector?.generatedAt || null,
    intelProvenance:{}
  };
  for (const key of ['sensorSummary','defensiveAlerts']) {
    const [value,provenance] = betterIntelligence(base,latestCollector,key,now);
    if (value !== undefined) {
      merged[key] = value;
      merged.intelProvenance[key] = provenance;
    }
  }
  if (directEnabled) merged = mergeDirectArchive(merged,directOverlay,directState,directNewIds,now);
  else {
    merged.incidents.sort((a,b)=>sortTime(b)-sortTime(a));
    Object.assign(merged.stats,{
      total:merged.incidents.length,located:merged.incidents.filter(i=>i.location).length,
      last24h:merged.incidents.filter(i=>{const ms=temporal(i.reportedAt); return ms!==null&&ms>=now-86_400_000&&ms<=now;}).length,
      dateUnknown:merged.incidents.filter(i=>temporal(i.reportedAt)===null).length,
      unverifiedClaims:merged.incidents.filter(i=>i.verification?.status==='unverified-claim').length
    });
  }
  merged.stats.collectorOnly = hostedOnly.size;
  return merged;
}
