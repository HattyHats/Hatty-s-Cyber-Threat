/**
 * Feed polling, translation, and incident store.
 *
 * Shared by the local live server (server.mjs) and the static snapshot
 * updater (scripts/update-data.mjs), so both produce the same snapshot shape.
 */

import { SOURCES, normalizeSourceItems, canonicalReportUrl, parseReportedAt, omitMarkedAiReport, isIncidentReport } from './feeds.mjs';
import { translationService } from './translate.mjs';
import { matchLocation } from './locations.mjs';
import { reportContentFingerprint } from './report-revisions.mjs';

export const MAX_STORED_INCIDENTS = 700;
export const MAX_FEED_BYTES = 3_000_000;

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
    failureCount: 0
  };
}

function stringOrNull(value) {
  return typeof value === 'string' && value ? value : null;
}

function restoreSourceState(previous, source) {
  const state = createSourceState(source);
  if (!previous || typeof previous !== 'object') return state;

  const knownStatuses = new Set(['online', 'degraded', 'offline', 'connecting']);
  if (knownStatuses.has(previous.status)) state.status = previous.status;
  state.lastSuccessAt = stringOrNull(previous.lastSuccessAt);
  state.lastAttemptAt = stringOrNull(previous.lastAttemptAt) || [state.lastSuccessAt, stringOrNull(previous.lastErrorAt)].filter(Boolean).sort().pop() || null;
  state.lastError = stringOrNull(previous.lastError);
  state.lastErrorAt = stringOrNull(previous.lastErrorAt);
  if (Number.isFinite(previous.itemCount)) state.itemCount = previous.itemCount;
  if (Number.isFinite(previous.accepted)) state.accepted = previous.accepted;
  if (Number.isInteger(previous.failureCount) && previous.failureCount >= 0) state.failureCount = previous.failureCount;
  return state;
}

async function readTextWithLimit(response, maxBytes) {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error('Feed response is too large');
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    if (text.length > maxBytes) throw new Error('Feed response is too large');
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

async function fetchSourceXml(source, fetchImpl, maxBytes = MAX_FEED_BYTES) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), source.timeoutMs);

  try {
    const response = await fetchImpl(source.url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'ThreatSphere/2.0 (reported-incident tracker)',
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
      }
    });

    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      const retryAfter = response.headers.get('retry-after');
      if (retryAfter) {
        const seconds = Number(retryAfter);
        if (Number.isFinite(seconds)) error.retryAfterMs = Math.min(seconds * 1000, 10 * 60 * 1000);
      }
      throw error;
    }

    const xml = await readTextWithLimit(response, maxBytes);
    if (!xml || !xml.trim()) throw new Error('Empty feed response');
    if (/text\/html/i.test(response.headers.get('content-type') || '')) throw new Error('HTML response, not RSS/Atom XML');
    return xml;
  } finally {
    clearTimeout(timer);
  }
}

function millis(value) {
  return typeof value === 'string' && value ? Date.parse(value) : NaN;
}

export function reportSortTime(incident) {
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
    incident.reportedAt, incident.verification?.status, incident.source?.via, incident.summaryProvenance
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
  let location = incident.location || null;
  if (incident.kind === 'ransomware_claim') {
    if (!location?.note?.startsWith('Country reported by the source.')) location = null;
  } else if (!location?.note?.startsWith('Country reported by the source.')) {
    location = matchLocation(incident.headline || incident.title, `${incident.title || ''} ${incident.summary || ''}`);
  }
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
      this.sourceStates.set(source.id, restoreSourceState(previous, source));
    }

    if (previousSnapshot) {
      validateSnapshot(previousSnapshot);
      for (const raw of previousSnapshot.incidents) {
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
    if (this.incidents.size <= MAX_STORED_INCIDENTS) return;
    const oldest = this.sortedIncidents().slice(MAX_STORED_INCIDENTS);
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
      failureCount: state.failureCount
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

    state.lastAttemptAt = now.toISOString();
    try {
      const xml = await fetchSourceXml(source, this.fetchImpl);
      const { incidents: incoming, stats } = normalizeSourceItems(source, xml, now);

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
      if (toTranslate.length > 0 && this.translator) {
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
        // Claim feed country codes are explicit source labels only. A translated
        // company description naming its offices does not establish a victim location.
        if (incident.kind === 'ransomware_claim' && !incident.location?.note?.startsWith('Country reported by the source.')) {
          incident.location = null;
          incident.country = null;
          incident.countryCode = null;
        }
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
          incident.updatedAt = now.toISOString();
          this.incidents.set(incident.id, incident);
          refreshed.push(incident);
        }
      }

      this.pruneStore();
      state.status = 'online';
      state.lastSuccessAt = now.toISOString();
      state.lastError = null;
      state.lastErrorAt = null;
      state.itemCount = stats.totalItems;
      state.accepted = stats.accepted;
      state.failureCount = 0;

      return { ok: true, added, refreshed, stats, translation };
    } catch (error) {
      state.failureCount += 1;
      state.status = state.lastSuccessAt ? 'degraded' : 'offline';
      state.lastError = error?.name === 'AbortError' ? 'Request timed out' : String(error?.message || error);
      state.lastErrorAt = now.toISOString();
      return {
        ok: false,
        added: [],
        refreshed: [],
        stats: null,
        translation: null,
        error: state.lastError,
        retryAfterMs: error?.retryAfterMs || 0
      };
    }
  }

  async pollAll(options = {}) {
    const now = options.now instanceof Date ? options.now : this.now();
    return Promise.all(this.sources.map((source) => this.pollSource(source, { now })));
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
