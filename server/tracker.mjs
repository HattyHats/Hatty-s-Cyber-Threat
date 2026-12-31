/**
 * Feed polling, translation, and incident store.
 *
 * Shared by the local live server (server.mjs) and the static snapshot
 * updater (scripts/update-data.mjs), so both produce the same snapshot shape.
 */

import { SOURCES, normalizeSourceItems, canonicalReportUrl, parseReportedAt, omitMarkedAiReport, isIncidentReport } from './feeds.mjs';
import { translationService } from './translate.mjs';
import { normalizeReportLocation, isWashingtonDisclosure, WASHINGTON_AG_SOURCE_ID } from './locations.mjs';
import { reportContentFingerprint } from './report-revisions.mjs';

export const MAX_REPORTED_INCIDENTS = 700;
export const MAX_OFFICIAL_DISCLOSURES = 20;
export const MAX_STORED_INCIDENTS = MAX_REPORTED_INCIDENTS + MAX_OFFICIAL_DISCLOSURES;
export const MAX_FEED_BYTES = 3_000_000;
const FULL_RECHECK_MS = 6 * 60 * 60_000;
const TRANSLATION_RECHECK_MS = 30 * 60_000;
const MAX_FAILURE_BACKOFF_MS = 30 * 60_000;
export const MAX_RETRY_AFTER_MS = 365 * 24 * 60 * 60_000;

function safeHttpEtag(value) {
  return typeof value === 'string' && value.length <= 256 && /^(?:W\/)?"[\x21\x23-\x7e]*"$/.test(value) ? value : null;
}

function safeLastModified(value, nowMs) {
  if (typeof value !== 'string' || value.length > 80 || !/GMT$/i.test(value.trim())) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || ms < Date.UTC(2000,0,1) || ms > nowMs + 60_000) return null;
  return new Date(ms).toUTCString();
}

function safeTimestamp(value, maxMs) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return null;
  const ms=Date.parse(value);
  if (!Number.isFinite(ms) || ms < Date.UTC(2000,0,1) || ms > maxMs || new Date(ms).toISOString().slice(0,19)!==value.slice(0,19)) return null;
  return new Date(ms).toISOString();
}

/** Honor seconds or HTTP-date Retry-After, including longer publisher cooling
 * periods. Only an extreme >1-year deadline is capped for resource safety. */
export function parseRetryAfter(value, nowMs=Date.now()) {
  if (typeof value !== 'string' || !value.trim() || value.length>100) return 0;
  const raw=value.trim();
  let ms;
  if (/^\d+$/.test(raw)) {
    const seconds=Number(raw);
    ms=Number.isFinite(seconds)?Math.min(MAX_RETRY_AFTER_MS,seconds*1000):MAX_RETRY_AFTER_MS;
  } else {
    // Reject numeric garbage interpreted by permissive Date.parse.
    if (!/[a-z]{3}/i.test(raw)) return 0;
    ms=Date.parse(raw)-nowMs;
  }
  return Number.isFinite(ms) ? Math.max(0,Math.min(MAX_RETRY_AFTER_MS,ms)) : 0;
}

function intervalFor(source) {
  const ms=Number(source?.intervalMs);
  return Number.isFinite(ms)&&ms>0 ? ms : 60_000;
}

/** A failure never retries faster than the publisher's normal cadence. */
export function sourceFailureDelay(source, failureCount, requestedMs=0) {
  const interval=intervalFor(source);
  const count=Math.max(1,Math.min(12,Number(failureCount)||1));
  return Math.max(interval,Math.min(MAX_FAILURE_BACKOFF_MS,interval*2**(count-1)),
    Number.isFinite(requestedMs)?Math.max(0,Math.min(MAX_RETRY_AFTER_MS,requestedMs)):0);
}

export function sourceDueDelay(source, state, nowMs=Date.now(), {respectInterval=true}={}) {
  const attempt=Date.parse(state?.lastAttemptAt || state?.lastSuccessAt || state?.lastErrorAt || '');
  const retryAt=Date.parse(state?.retryNotBeforeAt || '');
  const publisherAt=Date.parse(state?.publisherRetryAfterAt || '');
  const normalDue=respectInterval && Number.isFinite(attempt) && attempt<=nowMs+60_000 ? attempt+intervalFor(source) : 0;
  const fallbackFailureDue=Number.isFinite(attempt) && attempt<=nowMs+60_000 && (state?.failureCount||0)>0
    ? attempt+sourceFailureDelay(source,state.failureCount) : 0;
  return Math.max(0,normalDue-nowMs,fallbackFailureDue-nowMs,
    Number.isFinite(retryAt)?retryAt-nowMs:0,Number.isFinite(publisherAt)?publisherAt-nowMs:0);
}

/** Delay used by the collector timer after an actual check or a deferred one. */
export function sourcePollDelay(source,state,result,nowMs=Date.now()) {
  const due=sourceDueDelay(source,state,nowMs);
  if (result?.deferred) return Math.max(due,result.retryAfterMs||0);
  if (result?.ok) return Math.max(intervalFor(source),due);
  return Math.max(due,sourceFailureDelay(source,state?.failureCount||1,result?.retryAfterMs||0));
}

// Positive-only jitter keeps requests distributed without violating a minimum
// cadence or Retry-After. Node timers cannot represent >~24 days; a chunk wakes
// and re-checks the persisted deadline without contacting the publisher.
export function sourceTimerDelay(delayMs, random=Math.random) {
  const duration=Number.isFinite(delayMs)?Math.max(0,delayMs):60_000;
  const jitter=1+Math.max(0,Math.min(1,Number(random())||0))*0.08;
  return Math.min(2_147_000_000,Math.max(10_000,Math.ceil(duration*jitter)));
}

function restoreHttpCache(raw,source,state,nowMs) {
  if (!raw || typeof raw!=='object' || raw.url!==source.url) return null;
  const payloadAt=safeTimestamp(raw.validatedAt,nowMs+60_000);
  const previousSuccess=Date.parse(state.lastSuccessAt || '');
  if (!payloadAt || !Number.isFinite(previousSuccess) || Date.parse(payloadAt)>previousSuccess+60_000) return null;
  const etag=safeHttpEtag(raw.etag);
  const lastModified=safeLastModified(raw.lastModified,nowMs);
  return etag||lastModified ? {url:source.url,etag,lastModified,validatedAt:payloadAt} : null;
}


export function createSourceState(source) {
  return {
    id: source.id,
    name: source.name,
    label: source.label,
    homepage: source.homepage,
    sourceType: source.sourceType || 'news',
    status: 'connecting',
    lastSuccessAt: null,
    lastAttemptAt: null,
    lastError: null,
    lastErrorAt: null,
    itemCount: 0,
    accepted: 0,
    intervalMs: source.intervalMs,
    failureCount: 0,
    lastHttpStatus: null,
    lastPayloadAt: null,
    httpCache: null,
    retryNotBeforeAt: null,
    publisherRetryAfterAt: null
  };
}

function stringOrNull(value) {
  return typeof value === 'string' && value ? value : null;
}

function restoreSourceState(previous, source, nowMs) {
  const state = createSourceState(source);
  if (!previous || typeof previous !== 'object') return state;

  const knownStatuses = new Set(['online', 'degraded', 'offline', 'connecting']);
  if (knownStatuses.has(previous.status)) state.status = previous.status;
  state.lastSuccessAt = safeTimestamp(previous.lastSuccessAt,nowMs+60_000);
  state.lastErrorAt = safeTimestamp(previous.lastErrorAt,nowMs+60_000);
  state.lastAttemptAt = safeTimestamp(previous.lastAttemptAt,nowMs+60_000) ||
    [state.lastSuccessAt,state.lastErrorAt].filter(Boolean).sort().pop() || null;
  state.lastError = stringOrNull(previous.lastError);
  if (state.status==='online'&&!state.lastSuccessAt) state.status='connecting';
  if (Number.isFinite(previous.itemCount)) state.itemCount = previous.itemCount;
  if (Number.isFinite(previous.accepted)) state.accepted = previous.accepted;
  if (Number.isInteger(previous.failureCount) && previous.failureCount >= 0) state.failureCount = Math.min(12,previous.failureCount);
  state.lastHttpStatus = Number.isInteger(previous.lastHttpStatus) && previous.lastHttpStatus>=100 && previous.lastHttpStatus<=599 ? previous.lastHttpStatus : null;
  state.lastPayloadAt=safeTimestamp(previous.lastPayloadAt,nowMs+60_000);
  state.httpCache=restoreHttpCache(previous.httpCache,source,state,nowMs);
  if (state.httpCache) state.lastPayloadAt=state.httpCache.validatedAt;
  if (state.failureCount>0 || ['degraded','offline'].includes(state.status)) {
    state.retryNotBeforeAt=safeTimestamp(previous.retryNotBeforeAt,nowMs+MAX_RETRY_AFTER_MS+60_000);
    state.publisherRetryAfterAt=safeTimestamp(previous.publisherRetryAfterAt,nowMs+MAX_RETRY_AFTER_MS+60_000);
  }
  return state;
}

async function readTextWithLimit(response, maxBytes) {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error('Feed response is too large');
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    if (Buffer.byteLength(text) > maxBytes) throw new Error('Feed response is too large');
    return text;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancellation failures; the size limit still applies.
        }
        throw new Error('Feed response is too large');
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The reader may already be released after cancel().
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

async function fetchSourceXml(source, fetchImpl, { cache=null, now=()=>Date.now(), maxBytes=MAX_FEED_BYTES }={}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), source.timeoutMs);
  const headers={
    'User-Agent': 'ThreatSphere/2.7 (reported-incident tracker)',
    Accept: source.format==='json'?'application/json':'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
  };
  if (cache?.etag) headers['If-None-Match']=cache.etag;
  if (cache?.lastModified) headers['If-Modified-Since']=cache.lastModified;
  const conditionalSent=Boolean(headers['If-None-Match'] || headers['If-Modified-Since']);

  try {
    const response = await fetchImpl(source.url, {
      redirect: 'follow',
      credentials:'omit',
      cache:'no-cache',
      signal: controller.signal,
      headers
    });
    const receivedAt=now();
    const sameRepresentation=!response.url || response.url===source.url;
    const etag=safeHttpEtag(response.headers.get('etag'));
    const lastModified=safeLastModified(response.headers.get('last-modified'),receivedAt);
    const status=response.status;

    if (status===304) {
      // A 304 only validates an already parsed representation of this exact
      // configured feed URL. Never treat unsolicited or redirected 304 as data.
      if (!conditionalSent || !cache || !sameRepresentation) {
        const error=new Error('Unexpected 304 without a matching validated feed response');
        error.status=304;
        error.clearCache=true;
        throw error;
      }
      if (controller.signal.aborted) throw new Error('Feed request timed out');
      return { status, notModified:true, cache:{...cache,etag:etag||cache.etag,lastModified:lastModified||cache.lastModified} };
    }

    if (status!==200 || !response.ok) {
      const error = new Error(`HTTP ${status}`);
      error.status = status;
      error.retryAfterMs=parseRetryAfter(response.headers.get('retry-after'),receivedAt);
      throw error;
    }

    const contentType=response.headers.get('content-type')||'';
    if (/text\/html/i.test(contentType)||(source.format==='json'&&!/^application\/json(?:;|$)/i.test(contentType))) {
      const error=new Error('Unexpected publisher response content type');error.status=status;throw error;
    }
    const xml = await readTextWithLimit(response, Math.min(maxBytes, Number(source.maxBytes)||maxBytes));
    if (controller.signal.aborted) throw new Error('Feed request timed out');
    if (!xml || !xml.trim()) {const error=new Error('Empty feed response');error.status=status;throw error;}
    // A changed or redirected feed endpoint must earn a fresh validated body;
    // don't transfer validators from another resource on future polls.
    return { status, notModified:false, xml,
      cache:sameRepresentation && (etag||lastModified)
        ? {url:source.url,etag,lastModified,validatedAt:new Date(receivedAt).toISOString()} : null };
  } finally {
    clearTimeout(timer);
  }
}

function millis(value) {
  return typeof value === 'string' && value ? Date.parse(value) : NaN;
}

export function reportSortTime(incident) {
  // A date-only official disclosure uses its submission day for archive
  // ordering only; reportedAt remains null and never enters time-based stats.
  if(isWashingtonDisclosure(incident))return Date.parse(incident.disclosure.submittedDate+'T00:00:00Z');
  const published = millis(incident?.reportedAt);
  if (Number.isFinite(published)) return published;
  const observed = millis(incident?.firstSeenAt);
  return Number.isFinite(observed) ? observed : 0;
}

function reportIdentity(incident) {
  const sourceId = incident.sourceId || incident.source?.id;
  const url = canonicalReportUrl(incident.source?.url);
  const verification = incident.verification?.status || (incident.kind === 'ransomware_claim' ? 'unverified-claim' : 'reported');
  return sourceId && url ? JSON.stringify([sourceId, verification, url]) : null;
}

function originalText(incident, field) {
  return incident.original && Object.hasOwn(incident.original, field) ? incident.original[field] : incident[field];
}

function sourceSignature(incident) {
  return JSON.stringify([
    ...['title', 'headline', 'summary', 'victim'].map(field => originalText(incident, field) ?? null),
    incident.kind, incident.group, incident.sector, incident.dataSize,
    // Translation may add an inferred location; don't retranslate on each poll.
    incident.location && !incident.location.inferred ? incident.location.countryCode : null,
    incident.reportedAt, incident.verification?.status, incident.source?.via, incident.summaryProvenance,incident.evidenceKind,incident.disclosure
  ]);
}

function restoreIncident(incident, now) {
  incident = omitMarkedAiReport(incident);
  const previousDate = parseReportedAt(incident.reportedAt, now);
  // Earlier builds replaced missing publication times with the poll time.
  // Equality with firstSeen is the detectable legacy ambiguity; don't claim
  // the fabricated value as publication. Other legacy dates cannot be audited
  // automatically unless the publisher is polled again.
  const reportedAt = incident.reportDateStatus === 'unknown' ||
    (!incident.reportDateStatus && previousDate && previousDate === incident.firstSeenAt) ? null : previousDate;
  const location = normalizeReportLocation(incident);
  const source = SOURCES.find(source => source.id === (incident.sourceId || incident.source?.id));
  return {
    ...incident,
    ...(source?.parser === 'news' && source.coveragePolicy !== 'incident-headline' && !isIncidentReport(incident.original?.headline || incident.headline || incident.title) ? { legacyFilterReview: true } : {}),
    reportedAt,
    reportDateStatus: reportedAt ? 'published' : 'unknown',
    location,
    country: location?.country || null,
    countryCode: location?.countryCode || null
  };
}

export function validateSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.incidents) ||
      !Array.isArray(snapshot.sources) || !Number.isFinite(millis(snapshot.generatedAt)) ||
      snapshot.sources.some(source => !source || typeof source.id !== 'string' || !source.id) ||
      new Set(snapshot.sources.map(source => source.id)).size !== snapshot.sources.length ||
      snapshot.incidents.some(incident => !incident || typeof incident.id !== 'string' || !incident.id ||
        !incident.source || typeof (incident.sourceId || incident.source.id) !== 'string') ||
      new Set(snapshot.incidents.map(incident => incident.id)).size !== snapshot.incidents.length) {
    throw new Error('Invalid previous report snapshot; refusing to replace history');
  }
  return snapshot;
}

export class TrackerStore {
  constructor({
    previousSnapshot = null,
    sources = SOURCES,
    translator = translationService,
    fetchImpl = globalThis.fetch,
    now = () => new Date()
  } = {}) {
    this.sources = sources;
    this.translator = translator;
    this.fetchImpl = fetchImpl;
    this.now = typeof now === 'function' ? now : () => new Date();

    /** @type {Map<string, object>} */
    this.incidents = new Map();
    this.incidentKeys = new Map();
    /** @type {Map<string, object>} */
    this.sourceStates = new Map();

    const previousSources = Array.isArray(previousSnapshot?.sources) ? previousSnapshot.sources : [];
    for (const source of sources) {
      const previous = previousSources.find((entry) => entry && entry.id === source.id);
      this.sourceStates.set(source.id, restoreSourceState(previous, source, this.now().getTime()));
    }

    if (previousSnapshot) {
      validateSnapshot(previousSnapshot);
      for (const raw of previousSnapshot.incidents) {
        const sourceId=raw.sourceId||raw.source?.id;
        if(sourceId===WASHINGTON_AG_SOURCE_ID||raw.source?.id===WASHINGTON_AG_SOURCE_ID) {
          if(!isWashingtonDisclosure(raw)||raw.disclosure.submittedDate>this.now().toISOString().slice(0,10))continue;
        }
        const incident = restoreIncident(raw, this.now());
        const key = reportIdentity(incident);
        const existingId = key ? this.incidentKeys.get(key) : null;
        if (existingId) {
          // The canonical duplicate has the same source and verification.
          // Preserve the first retained record/ID and earliest observed time.
          const existing = this.incidents.get(existingId);
          const times = [existing.firstSeenAt, incident.firstSeenAt].filter(value => Number.isFinite(millis(value))).sort();
          existing.firstSeenAt = times[0] || null;
          continue;
        }
        this.incidents.set(incident.id, incident);
        if (key) this.incidentKeys.set(key, incident.id);
      }
      this.pruneStore();
    }
  }

  pruneStore() {
    // Official date-only notices have separate bounded space. The existing
    // 700 report archive is neither reduced nor dominated by old notices.
    const reports=[],disclosures=[];
    for(const incident of this.sortedIncidents())(isWashingtonDisclosure(incident)?disclosures:reports).push(incident);
    const oldest=[...reports.slice(MAX_REPORTED_INCIDENTS),...disclosures.slice(MAX_OFFICIAL_DISCLOSURES)];
    for (const incident of oldest) {
      this.incidents.delete(incident.id);
      const key = reportIdentity(incident);
      if (this.incidentKeys.get(key) === incident.id) this.incidentKeys.delete(key);
    }
  }

  sortedIncidents() {
    return [...this.incidents.values()].sort((a, b) => reportSortTime(b) - reportSortTime(a));
  }

  sourceStatusList() {
    return [...this.sourceStates.values()].map((state) => ({
      id: state.id,
      name: state.name,
      label: state.label,
      homepage: state.homepage,
      sourceType: state.sourceType,
      status: state.status,
      lastSuccessAt: state.lastSuccessAt,
      lastAttemptAt: state.lastAttemptAt,
      lastErrorAt: state.lastErrorAt,
      lastError: state.lastError,
      itemCount: state.itemCount,
      accepted: state.accepted,
      intervalMs: state.intervalMs,
      failureCount: state.failureCount,
      lastHttpStatus:state.lastHttpStatus,lastPayloadAt:state.lastPayloadAt,
      httpCache:state.httpCache ? {...state.httpCache} : null,
      retryNotBeforeAt:state.retryNotBeforeAt,publisherRetryAfterAt:state.publisherRetryAfterAt
    }));
  }

  statsFor(list = this.sortedIncidents()) {
    const now = this.now().getTime();
    const dayAgo = now - 24 * 60 * 60 * 1000;
    const sources = this.sourceStatusList();
    return {
      total: list.length,
      located: list.filter((incident) => incident.location).length,
      last24h: list.filter((incident) => millis(incident.reportedAt) >= dayAgo && millis(incident.reportedAt) <= now).length,
      dateUnknown: list.filter(incident => !Number.isFinite(millis(incident.reportedAt))).length,
      unverifiedClaims: list.filter(incident => incident.verification?.status === 'unverified-claim').length,
      officialDisclosures:list.filter(isWashingtonDisclosure).length,
      sourcesTotal: sources.length,
      sourcesOnline: sources.filter((source) => source.status === 'online').length,
      sourcesDegraded: sources.filter((source) => source.status === 'degraded').length,
      sourcesOffline: sources.filter((source) => source.status === 'offline' || source.status === 'connecting').length
    };
  }

  /**
   * Fetches one source, translates new, corrected or previously failed reports, and
   * merges the result into the store. Never throws for feed/translation errors;
   * check result.ok instead.
   */
  async pollSource(source, options = {}) {
    const state = this.sourceStates.get(source.id);
    const now = options.now instanceof Date ? options.now : this.now();

    const nowMs=now.getTime();
    const observedNow=()=>options.now instanceof Date?nowMs:Math.max(nowMs,this.now().getTime());
    const dueDelay=sourceDueDelay(source,state,nowMs,{respectInterval:options.respectSchedule===true});
    if (dueDelay>0) {
      return {ok:false,deferred:true,added:[],refreshed:[],stats:null,translation:null,
        error:state.lastError || 'Source check not yet due',retryAfterMs:dueDelay};
    }

    state.lastAttemptAt = now.toISOString();
    state.lastHttpStatus=null;
    try {
      const lastPayloadMs=Date.parse(state.lastPayloadAt || '');
      const needsTranslationRetry=[...this.incidents.values()].some(incident=>
        (incident.sourceId||incident.source?.id)===source.id &&
        ['failed','partial'].includes(incident.translation?.status));
      const configuredFullInterval=Math.min(7*24*60*60_000,Number(source.fullRecheckMs)||FULL_RECHECK_MS);
      const fullInterval=needsTranslationRetry?TRANSLATION_RECHECK_MS:Math.max(FULL_RECHECK_MS,configuredFullInterval);
      const allowConditional=Number.isFinite(lastPayloadMs)&&nowMs-lastPayloadMs<fullInterval;
      const response=await fetchSourceXml(source,this.fetchImpl,{cache:allowConditional?state.httpCache:null,now:observedNow});
      state.lastHttpStatus=response.status;
      if (response.notModified) {
        state.httpCache=response.cache;
        state.status='online';
        state.lastSuccessAt=new Date(observedNow()).toISOString();
        state.lastError=null;state.lastErrorAt=null;state.failureCount=0;
        state.retryNotBeforeAt=null;state.publisherRetryAfterAt=null;
        return {ok:true,notModified:true,added:[],refreshed:[],
          stats:{totalItems:state.itemCount,accepted:state.accepted},translation:null};
      }
      const receivedAt = new Date(observedNow());
      const { incidents: incoming, stats } = normalizeSourceItems(source, response.xml, receivedAt);

      const candidates = [];
      const seen = new Set();
      for (const incident of incoming) {
        const key = reportIdentity(incident);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const existingId = this.incidentKeys.get(key);
        const existing = existingId ? this.incidents.get(existingId) : null;
        if (existing) {
          incident.id = existing.id;
          incident.firstSeenAt = existing.firstSeenAt;
          // Retain an earlier valid disclosed date if the publisher omits it
          // temporarily; unknown legacy dates stay unknown until confirmed.
          if (!incident.reportedAt && existing.reportedAt) {
            incident.reportedAt = existing.reportedAt;
            incident.reportDateStatus = 'published';
          }
        }
        const changed = !existing || sourceSignature(existing) !== sourceSignature(incident);
        const existingFailed = existing?.translation?.status === 'failed' || existing?.translation?.status === 'partial';
        if (changed || existingFailed) candidates.push({ incident, key, existing, changed });
      }
      stats.accepted = seen.size;

      let translation = null;
      const toTranslate = candidates.map(({ incident }) => incident);
      if (toTranslate.length > 0 && this.translator && source.translate!==false) {
        const rawReports = toTranslate.map(incident => structuredClone(incident));
        try {
          const translated = await this.translator.translateIncidents(toTranslate, { source });
          translation = { requestedIncidents: toTranslate.length, ...translated };
        } catch {
          // Translation service must not prevent trustworthy public ingestion.
          for (const [index, incident] of toTranslate.entries()) {
            for (const field of Object.keys(incident)) delete incident[field];
            Object.assign(incident, rawReports[index]);
            incident.translation = {
              status: 'failed', translated: false, note: 'Translation was not available. Original source text is shown.'
            };
          }
        }
      }

      const added = [];
      const refreshed = [];
      for (const { incident, key, existing, changed } of candidates) {
        // Canonicalize after translation as well as on archive restoration:
        // source-country evidence or conservative retained text only.
        incident.location=normalizeReportLocation(incident);
        incident.country=incident.location?.country || null;
        incident.countryCode=incident.location?.countryCode || null;
        const incomingFailed = incident.translation?.status === 'failed' || incident.translation?.status === 'partial';
        if (!existing) {
          this.incidents.set(incident.id, incident);
          this.incidentKeys.set(key, incident.id);
          added.push(incident);
          continue;
        }
        if (changed || (!incomingFailed && incident.translation)) {
          // Some feeds/translation retries are normalized again even when
          // nothing visible changed. Do not fabricate a report correction
          // merely because a poll completed or updatedAt would differ.
          if (reportContentFingerprint(existing) === reportContentFingerprint(incident)) continue;
          incident.updatedAt = receivedAt.toISOString();
          this.incidents.set(incident.id, incident);
          refreshed.push(incident);
        }
      }

      this.pruneStore();
      state.status = 'online';
      state.lastSuccessAt = new Date(observedNow()).toISOString();
      state.lastPayloadAt=receivedAt.toISOString();
      state.httpCache=response.cache ? {...response.cache,validatedAt:state.lastPayloadAt} : null;
      state.retryNotBeforeAt=null;state.publisherRetryAfterAt=null;
      state.lastError = null;
      state.lastErrorAt = null;
      state.itemCount = stats.totalItems;
      state.accepted = stats.accepted;
      state.failureCount = 0;

      return { ok: true, added, refreshed, stats, translation };
    } catch (error) {
      const failedAt=observedNow();
      state.failureCount=Math.min(12,state.failureCount+1);
      state.status = state.lastSuccessAt ? 'degraded' : 'offline';
      if (error?.clearCache) state.httpCache=null;
      if (Number.isInteger(error?.status)) state.lastHttpStatus=error.status;
      state.lastError = error?.name === 'AbortError' ? 'Request timed out' : String(error?.message || error);
      state.lastErrorAt = new Date(failedAt).toISOString();
      const requested=error?.retryAfterMs || 0;
      const delay=sourceFailureDelay(source,state.failureCount,requested);
      state.publisherRetryAfterAt=requested>0?new Date(failedAt+requested).toISOString():null;
      state.retryNotBeforeAt=new Date(failedAt+delay).toISOString();
      return {
        ok: false,
        added: [],
        refreshed: [],
        stats: null,
        translation: null,
        error: state.lastError,
        retryAfterMs: delay
      };
    }
  }

  async pollAll(options = {}) {
    return Promise.all(this.sources.map(source=>this.pollSource(source,{
      ...(options.now instanceof Date?{now:options.now}:{}),respectSchedule:options.respectSchedule!==false
    })));
  }

  getSnapshot({ loading = false } = {}) {
    const list = this.sortedIncidents();
    return {
      loading,
      generatedAt: this.now().toISOString(),
      stats: this.statsFor(list),
      sources: this.sourceStatusList(),
      incidents: list
    };
  }
}
