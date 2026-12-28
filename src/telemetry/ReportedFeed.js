/**
 * Report snapshot adapter.
 *
 * Fetching the snapshot is not evidence that its upstream feeds are fresh.
 * The HUD derives freshness independently from the source timestamps in it.
 * While hidden we cancel downloads; returning to the page checks immediately.
 */

import { reportTimestamp } from '../ui/format.js';

const CLOCK_SKEW_MS = 60_000;
const SOURCE_STATES = new Set(['online', 'degraded', 'offline', 'connecting']);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isoTimestamp(value) {
  // The API publishes ISO-8601 timestamps. Do not turn invalid, empty,
  // relative or numerical values into implied publication dates.
  if (typeof value !== 'string') return null;
  const parts = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/);
  if (!parts) return null;
  const [, year, month, day, hour, minute, second] = parts.map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth ||
      hour > 23 || minute > 59 || second > 59) return null;
  const timestamp = reportTimestamp(value);
  return timestamp !== null && timestamp >= Date.UTC(2000, 0, 1)
    ? new Date(timestamp).toISOString() : null;
}

function validLocation(value) {
  return isRecord(value) &&
    typeof value.lat === 'number' && Number.isFinite(value.lat) && Math.abs(value.lat) <= 90 &&
    typeof value.lon === 'number' && Number.isFinite(value.lon) && Math.abs(value.lon) <= 180 &&
    (typeof value.country === 'string' && value.country.trim() || typeof value.place === 'string' && value.place.trim());
}

/** Validate top-level data and normalize uncertain/invalid record timestamps.
 *  Structurally incomplete payloads fail closed, preserving the last good
 *  snapshot instead of replacing reports with an error-shaped response. */
export function validateSnapshot(payload, now = Date.now()) {
  if (!isRecord(payload) || !Array.isArray(payload.incidents) ||
      !Array.isArray(payload.sources) || !payload.sources.length ||
      typeof payload.loading !== 'boolean') {
    throw new Error('Invalid snapshot payload');
  }
  const generatedAt = isoTimestamp(payload.generatedAt);
  const generatedMs = reportTimestamp(generatedAt);
  if (generatedMs === null || generatedMs > now + CLOCK_SKEW_MS) {
    throw new Error('Invalid snapshot timestamp');
  }

  const sourceIds = new Set();
  const sources = payload.sources.map((source) => {
    if (!isRecord(source) || typeof source.id !== 'string' || !source.id.trim() || sourceIds.has(source.id)) {
      throw new Error('Invalid or duplicate source record');
    }
    sourceIds.add(source.id);
    return {
      ...source,
      status: SOURCE_STATES.has(source.status) ? source.status : 'connecting',
      lastAttemptAt: isoTimestamp(source.lastAttemptAt),
      lastSuccessAt: isoTimestamp(source.lastSuccessAt),
      lastErrorAt: isoTimestamp(source.lastErrorAt)
    };
  });

  const incidentIds = new Set();
  const incidents = payload.incidents.map((incident) => {
    if (!isRecord(incident) || typeof incident.id !== 'string' || !incident.id.trim() ||
        incidentIds.has(incident.id) || !(typeof incident.title === 'string' && incident.title.trim() ||
          typeof incident.headline === 'string' && incident.headline.trim())) {
      throw new Error('Invalid or duplicate incident record');
    }
    incidentIds.add(incident.id);
    const location = validLocation(incident.location) ? incident.location : null;
    return {
      ...incident,
      reportedAt: isoTimestamp(incident.reportedAt),
      firstSeenAt: isoTimestamp(incident.firstSeenAt),
      location,
      country: location ? incident.country || location.country : null,
      countryCode: location ? incident.countryCode || location.countryCode : null,
      source: isRecord(incident.source) ? incident.source : null,
      verification: incident.kind === 'ransomware_claim' || incident.verification?.status === 'unverified-claim'
        ? { ...(isRecord(incident.verification) ? incident.verification : {}), status: 'unverified-claim', label: 'UNVERIFIED CLAIM' }
        : incident.verification?.status === 'reported' && isRecord(incident.verification)
          ? incident.verification
          : { status: 'unknown', label: 'VERIFICATION UNKNOWN', note: 'Source verification status was not recorded.' }
    };
  });

  return { ...payload, generatedAt, incidents, sources, stats: isRecord(payload.stats) ? payload.stats : {} };
}

export class ReportedIncidentsAdapter {
  constructor(options = {}) {
    this.snapshotUrl = typeof options.snapshotUrl === 'string' && options.snapshotUrl
      ? options.snapshotUrl : './data/snapshot.json';
    this.pollIntervalMs = Number.isFinite(options.pollIntervalMs) && options.pollIntervalMs > 0
      ? options.pollIntervalMs : 30_000;
    this.retryIntervalMs = Number.isFinite(options.retryIntervalMs) && options.retryIntervalMs > 0
      ? options.retryIntervalMs : 10_000;
    this.timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs : 20_000;
    this.fetchImpl = typeof options.fetchImpl === 'function'
      ? options.fetchImpl : (...args) => globalThis.fetch(...args);
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();

    this.handlers = new Map();
    this.timer = null;
    this.activeController = null;
    this.visibilityHandler = null;
    this.isRunning = false;
    this.hasLoaded = false;
    this.hasCompleteSnapshot = false;
    this.latestGeneratedMs = null;
    this.latestLoading = null;
    this.connectionState = 'idle';
    this.lastAttemptAt = null;
    this.lastSuccessAt = null;
    this.lastErrorAt = null;
  }

  on(event, callback) {
    if (!this.handlers.has(event)) this.handlers.set(event, []);
    this.handlers.get(event).push(callback);
    return this;
  }

  _emit(event, data) {
    const callbacks = this.handlers.get(event);
    if (!callbacks) return;
    for (const callback of callbacks) {
      try {
        callback(data);
      } catch (error) {
        console.error(`[ThreatSphere] Handler error for "${event}":`, error);
      }
    }
  }

  _emitRequest() {
    // These refer to the browser's download, not the upstream source polls.
    this._emit('request', {
      lastAttemptAt: this.lastAttemptAt,
      lastSuccessAt: this.lastSuccessAt,
      lastErrorAt: this.lastErrorAt
    });
  }

  _setConnection(state) {
    if (this.connectionState === state) return;
    this.connectionState = state;
    this._emit('connection', state);
  }

  _isHidden() {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this._setConnection(this.hasLoaded ? 'reconnecting' : 'connecting');
    if (typeof document !== 'undefined') {
      this.visibilityHandler = () => this._handleVisibility();
      document.addEventListener('visibilitychange', this.visibilityHandler);
    }
    this._refresh();
  }

  _cancelWork() {
    clearTimeout(this.timer);
    this.timer = null;
    const controller = this.activeController;
    // Detach the old request before aborting it; its completion must never
    // update the state or schedule another request, even if fetch ignores abort.
    this.activeController = null;
    controller?.abort();
  }

  stop() {
    this.isRunning = false;
    this._cancelWork();
    if (this.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
    this._setConnection('idle');
  }

  _handleVisibility() {
    if (!this.isRunning) return;
    if (this._isHidden()) {
      this._cancelWork();
      return;
    }
    this._refresh();
  }

  _schedule(delay) {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.isRunning || this._isHidden()) return;
    this.timer = setTimeout(() => this._refresh(), delay);
  }

  async _refresh() {
    this._cancelWork();
    if (!this.isRunning || this._isHidden()) return;
    const controller = new AbortController();
    this.activeController = controller;
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const separator = this.snapshotUrl.includes('?') ? '&' : '?';

    this.lastAttemptAt = new Date(this.now()).toISOString();
    this._emitRequest();

    try {
      const response = await this.fetchImpl(`${this.snapshotUrl}${separator}ts=${this.now()}`, {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const raw = await response.json();
      if (!this.isRunning || this._isHidden() || this.activeController !== controller) return;
      if (controller.signal.aborted) throw new Error('Snapshot request timed out');
      const payload = validateSnapshot(raw, this.now());

      const generatedMs = reportTimestamp(payload.generatedAt);
      if ((this.latestGeneratedMs !== null && generatedMs < this.latestGeneratedMs) ||
          (payload.loading && this.hasCompleteSnapshot)) {
        throw new Error('Older snapshot received; retaining last downloaded snapshot');
      }
      const changed = generatedMs !== this.latestGeneratedMs || this.latestLoading !== payload.loading;
      this.latestGeneratedMs = generatedMs;
      this.latestLoading = payload.loading;
      this.hasLoaded = true;
      if (!payload.loading) this.hasCompleteSnapshot = true;
      this.lastSuccessAt = new Date(this.now()).toISOString();
      this.lastErrorAt = null;
      this._emitRequest();
      // A static snapshot often stays identical across successful downloads.
      // Keep the browser health fresh without needlessly rerendering the feed.
      if (changed) this._emit('snapshot', payload);
      this._setConnection('live'); // Transport only; freshness is derived by the HUD.
      this._schedule(this.pollIntervalMs);
    } catch (error) {
      if (!this.isRunning || this._isHidden() || this.activeController !== controller) return;
      console.warn('[ThreatSphere] Report data request failed:', error?.message || error);
      this.lastErrorAt = new Date(this.now()).toISOString();
      this._emitRequest();
      this._setConnection(this.hasLoaded ? 'reconnecting' : 'offline');
      this._schedule(this.retryIntervalMs);
    } finally {
      clearTimeout(timer);
      if (this.activeController === controller) this.activeController = null;
    }
  }
}
