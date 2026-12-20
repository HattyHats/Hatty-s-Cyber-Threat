/**
 * Feed polling, translation, and incident store.
 *
 * Shared by the local live server (server.mjs) and the static snapshot
 * updater (scripts/update-data.mjs), so both produce the same snapshot shape.
 */

import { SOURCES, normalizeSourceItems } from './feeds.mjs';
import { translationService } from './translate.mjs';

export const MAX_STORED_INCIDENTS = 700;
export const MAX_FEED_BYTES = 3_000_000;

export function createSourceState(source) {
  return {
    id: source.id,
    name: source.name,
    label: source.label,
    homepage: source.homepage,
    status: 'connecting',
    lastSuccessAt: null,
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
  state.lastError = stringOrNull(previous.lastError);
  state.lastErrorAt = stringOrNull(previous.lastErrorAt);
  if (Number.isFinite(previous.itemCount)) state.itemCount = previous.itemCount;
  if (Number.isFinite(previous.accepted)) state.accepted = previous.accepted;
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
    if (!xml || xml.length < 80) throw new Error('Empty feed response');
    return xml;
  } finally {
    clearTimeout(timer);
  }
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
    /** @type {Map<string, object>} */
    this.sourceStates = new Map();

    const previousSources = Array.isArray(previousSnapshot?.sources) ? previousSnapshot.sources : [];
    for (const source of sources) {
      const previous = previousSources.find((entry) => entry && entry.id === source.id);
      this.sourceStates.set(source.id, restoreSourceState(previous, source));
    }

    if (previousSnapshot && Array.isArray(previousSnapshot.incidents)) {
      for (const incident of previousSnapshot.incidents) {
        if (incident && typeof incident.id === 'string' && incident.id) {
          this.incidents.set(incident.id, incident);
        }
      }
      this.pruneStore();
    }
  }

  pruneStore() {
    if (this.incidents.size <= MAX_STORED_INCIDENTS) return;
    const oldest = this.sortedIncidents().slice(MAX_STORED_INCIDENTS);
    for (const incident of oldest) this.incidents.delete(incident.id);
  }

  sortedIncidents() {
    return [...this.incidents.values()].sort((a, b) => new Date(b.reportedAt) - new Date(a.reportedAt));
  }

  sourceStatusList() {
    return [...this.sourceStates.values()].map((state) => ({
      id: state.id,
      name: state.name,
      label: state.label,
      homepage: state.homepage,
      status: state.status,
      lastSuccessAt: state.lastSuccessAt,
      lastErrorAt: state.lastErrorAt,
      lastError: state.lastError,
      itemCount: state.itemCount,
      accepted: state.accepted,
      intervalMs: state.intervalMs
    }));
  }

  statsFor(list = this.sortedIncidents()) {
    const dayAgo = this.now().getTime() - 24 * 60 * 60 * 1000;
    const sources = this.sourceStatusList();
    return {
      total: list.length,
      located: list.filter((incident) => incident.location).length,
      last24h: list.filter((incident) => new Date(incident.reportedAt).getTime() >= dayAgo).length,
      sourcesTotal: sources.length,
      sourcesOnline: sources.filter((source) => source.status === 'online').length,
      sourcesDegraded: sources.filter((source) => source.status === 'degraded').length,
      sourcesOffline: sources.filter((source) => source.status === 'offline' || source.status === 'connecting').length
    };
  }

  /**
   * Fetches one source, translates new or previously failed reports, and
   * merges the result into the store. Never throws for feed/translation errors;
   * check result.ok instead.
   */
  async pollSource(source, options = {}) {
    const state = this.sourceStates.get(source.id);
    const now = options.now instanceof Date ? options.now : this.now();

    try {
      const xml = await fetchSourceXml(source, this.fetchImpl);
      const { incidents: incoming, stats } = normalizeSourceItems(source, xml, now);

      // Existing translated reports are kept as-is. Only new reports and
      // earlier failures go through the translator again.
      const toTranslate = incoming.filter((incident) => {
        const existing = this.incidents.get(incident.id);
        if (!existing) return true;
        const status = existing.translation?.status;
        return status === 'failed' || status === 'partial';
      });

      let translation = null;
      if (toTranslate.length > 0 && this.translator) {
        const translated = await this.translator.translateIncidents(toTranslate, { source });
        translation = { requestedIncidents: toTranslate.length, ...translated };
      }

      const added = [];
      const refreshed = [];
      for (const incident of incoming) {
        const existing = this.incidents.get(incident.id);
        if (!existing) {
          this.incidents.set(incident.id, incident);
          added.push(incident);
          continue;
        }

        const existingFailed = existing.translation?.status === 'failed' || existing.translation?.status === 'partial';
        const incomingFailed = incident.translation?.status === 'failed' || incident.translation?.status === 'partial';
        if (existingFailed && !incomingFailed) {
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
