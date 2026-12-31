/**
 * Report snapshot adapter.
 *
 * Fetching the snapshot is not evidence that its upstream feeds are fresh.
 * The HUD derives freshness independently from the source timestamps in it.
 * While hidden we cancel downloads; returning to the page checks immediately.
 */

import { reportTimestamp } from '../ui/format.js';
import { normalizeReportLocation, isWashingtonDisclosure, WASHINGTON_AG_SOURCE_ID } from './shared/locations.js?v=27';
import { DIRECT_SOURCE, createDirectState, parseDirectXml, normalizeDirectItems, readDirectXml,
  updateDirectOverlay, directIdentity, mergeDirectArchive } from './DirectReportedFeed.js?v=27';
import { resolveCollectorUrl, createCollectorState, readCollectorJson, collectorSnapshotReady,
  collectorSourceCurrent, updateCollectorOverlay, removeCollectorOverlayRecords, rememberCollectorKeys, identifyCollectorNewReports,
  mergeCollectorArchive, COLLECTOR_INTERVAL_MS, LIVE_WATCH_INTERVAL_MS, COLLECTOR_TIMEOUT_MS, COLLECTOR_MAX_RETRY_MS
} from './RemoteCollector.js?v=27';
import { collectorSyncUrl, prepareCollectorResponse, CollectorRevisionError } from './CollectorSync.js?v=27';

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
    const claimsOfficial = incident.sourceId === WASHINGTON_AG_SOURCE_ID || incident.source?.id === WASHINGTON_AG_SOURCE_ID ||
      incident.evidenceKind === 'official-disclosure' || incident.verification?.label === 'REGULATOR NOTICE';
    if (claimsOfficial && (!isWashingtonDisclosure(incident) ||
        incident.disclosure.submittedDate > new Date(now).toISOString().slice(0,10))) {
      throw new Error('Invalid official disclosure record');
    }
    const location = normalizeReportLocation(incident);
    return {
      ...incident,
      reportedAt: isoTimestamp(incident.reportedAt),
      firstSeenAt: isoTimestamp(incident.firstSeenAt),
      location,
      country: location?.country || null,
      countryCode: location?.countryCode || null,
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

    this.directEnabled = options.directEnabled ?? (
      typeof window !== 'undefined' && typeof globalThis.DOMParser === 'function' && Boolean(globalThis.crypto?.subtle));
    this.directFetchImpl = typeof options.directFetchImpl === 'function' ? options.directFetchImpl :
      (...args)=>globalThis.fetch(...args);
    this.directParse = typeof options.directParse === 'function' ? options.directParse : parseDirectXml;
    this.directIntervalMs = DIRECT_SOURCE.intervalMs;
    this.directTimer = null;
    this.directController = null;
    this.directState = createDirectState();
    this.directOverlay = new Map();
    this.directKnown = new Set();
    this.directHasLoaded = false;
    this.latestArchive = null;

    this.collectorUrl = resolveCollectorUrl(options.collectorUrl, options.pageHostname);
    this.collectorState = createCollectorState(this.collectorUrl);
    this.collectorFetchImpl = typeof options.collectorFetchImpl === 'function' ? options.collectorFetchImpl :
      (...args)=>globalThis.fetch(...args);
    this.collectorTimer = null;
    this.collectorController = null;
    this.collectorNextAt = 0;
    // Live Watch is explicitly selected for the current visitor session only.
    // Unknown/legacy/pending collectors use the normal cadence until a
    // revision-aware baseline is known, and errors keep the normal backoff.
    this.collectorLiveWatch = false;
    this.collectorSyncMode = null;
    this.collectorLastBoundaryAt = null;
    this.collectorFailures = 0;
    this.collectorHasLoaded = false;
    this.collectorLatest = null;
    // Cursor and exact normalized inventory refer only to the hosted collector.
    // The archive and bounded visitor-session overlay remain separate.
    this.collectorRevision = null;
    this.collectorEpoch = null;
    this.collectorOverlay = new Map();
    this.collectorKnown = new Set();
    this.collectorTimeoutMs = Number.isFinite(options.collectorTimeoutMs) && options.collectorTimeoutMs > 0
      ? Math.min(options.collectorTimeoutMs,COLLECTOR_TIMEOUT_MS) : COLLECTOR_TIMEOUT_MS;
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
    this._resumeDirect();
    this._emitCollector();
    this._resumeCollector();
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
    this._cancelDirect();
    this._cancelCollector();
    this._emitCollector();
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
      this._cancelDirect();
      this._cancelCollector();
      this._emitCollector();
      return;
    }
    this._refresh();
    this._resumeDirect();
    this._emitCollector();
    this._resumeCollector();
  }

  _schedule(delay) {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.isRunning || this._isHidden()) return;
    this.timer = setTimeout(() => this._refresh(), delay);
  }

  _emitDirect() {
    this._emit('direct', {...this.directState});
  }

  _cancelDirect() {
    clearTimeout(this.directTimer);
    this.directTimer = null;
    const controller = this.directController;
    this.directController = null;
    controller?.abort();
  }

  _scheduleDirect(delay) {
    clearTimeout(this.directTimer);
    this.directTimer = null;
    if (!this.directEnabled || !this.isRunning || this._isHidden()) return;
    this.directTimer = setTimeout(()=>this._refreshDirect(), Math.max(0, delay));
  }

  _resumeDirect() {
    if (!this.directEnabled || !this.isRunning || this._isHidden() || this.directController) return;
    const previous = Date.parse(this.directState.lastAttemptAt || '');
    const wait = Number.isFinite(previous) ? this.directIntervalMs - (this.now()-previous) : 0;
    if (wait > 0) this._scheduleDirect(wait);
    else this._refreshDirect();
  }

  _publishMerged(directNewIds = [], collectorNewIds = []) {
    if (this.collectorUrl) {
      const haveArchive = this.latestArchive && !this.latestArchive.loading;
      if (haveArchive || this.collectorHasLoaded || this.directHasLoaded) {
        this._emit('snapshot', mergeCollectorArchive(
          this.latestArchive,this.collectorOverlay,this.collectorLatest,this.collectorState,
          this.directOverlay,this.directState,this.directEnabled,collectorNewIds,directNewIds,this.now()
        ));
      } else if (this.latestArchive) {
        this._emit('snapshot',{...this.latestArchive,collectorState:{...this.collectorState},
          ...(this.directEnabled ? {directFeed:{...this.directState}} : {})});
      }
      return;
    }
    if (!this.directEnabled) {
      if (this.latestArchive) this._emit('snapshot', this.latestArchive);
      return;
    }
    if (!this.latestArchive || this.latestArchive.loading) {
      // The direct feed can be useful even if the archive is temporarily
      // unavailable; retain its distinct null archive timestamp and coverage.
      if (this.directHasLoaded) this._emit('snapshot', mergeDirectArchive(null, this.directOverlay, this.directState, directNewIds, this.now()));
      else if (this.latestArchive) this._emit('snapshot',{...this.latestArchive,directFeed:{...this.directState}});
      return;
    }
    this._emit('snapshot', mergeDirectArchive(this.latestArchive, this.directOverlay, this.directState, directNewIds, this.now()));
  }

  async _refreshDirect() {
    if (!this.directEnabled || !this.isRunning || this._isHidden() || this.directController) return;
    clearTimeout(this.directTimer);
    this.directTimer = null;
    const attempt = this.now();
    const priorAttempt = Date.parse(this.directState.lastAttemptAt || '');
    if (Number.isFinite(priorAttempt) && attempt-priorAttempt < this.directIntervalMs) {
      this._scheduleDirect(this.directIntervalMs - (attempt-priorAttempt));
      return;
    }
    const controller = new AbortController();
    this.directController = controller;
    const timeout = setTimeout(()=>controller.abort(), DIRECT_SOURCE.timeoutMs);
    this.directState.lastAttemptAt = new Date(attempt).toISOString();
    this._emitDirect();
    try {
      const response = await this.directFetchImpl(DIRECT_SOURCE.url, {
        mode:'cors',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',
        headers:{Accept:'application/rss+xml, application/atom+xml, application/xml, text/xml'},
        signal:controller.signal
      });
      if (!response.ok) throw new Error(`Publisher HTTP ${response.status}`);
      const xml = await readDirectXml(response);
      const items = this.directParse(xml);
      const retrievedAt = this.now();
      const normalized = await normalizeDirectItems(items, retrievedAt);
      if (!this.isRunning || this._isHidden() || this.directController !== controller) return;
      if (controller.signal.aborted) throw new Error('Direct feed request timed out');
      const priorSuccess = Date.parse(this.directState.lastSuccessAt || '');
      const archiveKeys = new Set((this.latestArchive?.incidents || []).map(directIdentity).filter(Boolean));
      const newcomers = [];
      for (const incident of normalized.incidents) {
        const key = directIdentity(incident);
        const published = Date.parse(incident.reportedAt || '');
        if (this.directHasLoaded && !this.directKnown.has(key) && !this.directOverlay.has(key) && !archiveKeys.has(key) &&
            Number.isFinite(priorSuccess) && Number.isFinite(published) &&
            published >= priorSuccess && published <= retrievedAt) newcomers.push(incident.id);
        this.directKnown.add(key);
      }
      // Keep dedup knowledge bounded without announcing already-retained reports.
      while(this.directKnown.size>1200) this.directKnown.delete(this.directKnown.values().next().value);
      const signature = JSON.stringify([...this.directOverlay.values()].map(i=>[i.id,i.title,i.summary,i.reportedAt]));
      this.directOverlay = updateDirectOverlay(this.directOverlay, normalized.incidents);
      const nextSignature = JSON.stringify([...this.directOverlay.values()].map(i=>[i.id,i.title,i.summary,i.reportedAt]));
      const first = !this.directHasLoaded;
      this.directHasLoaded = true;
      this.directState = {...this.directState,status:'online',lastSuccessAt:new Date(retrievedAt).toISOString(),
        lastErrorAt:null,lastError:null,itemCount:normalized.itemCount,accepted:normalized.accepted};
      this._emitDirect();
      if (first || signature!==nextSignature) this._publishMerged(newcomers);
    } catch (error) {
      if (!this.isRunning || this._isHidden() || this.directController !== controller) return;
      this.directState = {...this.directState,status:this.directHasLoaded?'degraded':'offline',
        lastErrorAt:new Date(this.now()).toISOString(),
        lastError:controller.signal.aborted?'Publisher request timed out':'Could not refresh the publisher feed; retained data is unchanged.'};
      this._emitDirect();
    } finally {
      clearTimeout(timeout);
      if (this.directController === controller) {
        this.directController = null;
        this._scheduleDirect(Math.max(0,this.directIntervalMs-(this.now()-attempt)));
      }
    }
  }

  _collectorDelay() {
    if (this.collectorFailures) {
      return Math.min(COLLECTOR_MAX_RETRY_MS,COLLECTOR_INTERVAL_MS * (2 ** (this.collectorFailures - 1)));
    }
    return this.collectorLiveWatch && this.collectorSyncMode === 'incremental' &&
      this.collectorRevision && this.collectorState.ready
      ? LIVE_WATCH_INTERVAL_MS : COLLECTOR_INTERVAL_MS;
  }

  /** Change only the visitor-side collector cadence. Does not change the
   * publisher/collector upstream schedule or the independent archive polling.
   * Selecting Watch while cold/legacy/offline keeps the normal rate. */
  setLiveWatch(enabled) {
    const selected = enabled === true && Boolean(this.collectorUrl);
    if (selected === this.collectorLiveWatch) return selected;
    this.collectorLiveWatch = selected;
    // Never restart an in-flight request. If idle, recalculate the due time
    // against the last actual attempt/completion, not the toggle click.
    // The same rate gate also prevents rapid hiding/showing or toggling from
    // producing duplicate requests.
    if (!this.collectorController && this.collectorLastBoundaryAt !== null) {
      this.collectorNextAt = this.collectorLastBoundaryAt + this._collectorDelay();
    }
    this._emitCollector();
    if (!this.collectorController) this._resumeCollector();
    return selected;
  }

  _emitCollector() {
    const delay = this._collectorDelay();
    const paused = Boolean(this.collectorUrl && this._isHidden());
    const checking = Boolean(this.collectorController);
    this.collectorState = {...this.collectorState,
      liveWatch:this.collectorLiveWatch,
      watchActive:Boolean(this.isRunning && !paused && delay === LIVE_WATCH_INTERVAL_MS),
      intervalMs:delay,syncMode:this.collectorSyncMode,paused,checking,
      nextCheckAt:this.collectorUrl && this.isRunning && !paused && !checking && this.collectorNextAt > 0
        ? new Date(this.collectorNextAt).toISOString() : null
    };
    this._emit('collector',{...this.collectorState,sources:[...this.collectorState.sources]});
  }

  _cancelCollector() {
    clearTimeout(this.collectorTimer);
    this.collectorTimer = null;
    const controller = this.collectorController;
    this.collectorController = null;
    if (controller && this.collectorLastBoundaryAt !== null) {
      this.collectorNextAt = this.collectorLastBoundaryAt + this._collectorDelay();
    }
    controller?.abort();
  }

  _scheduleCollector(delay) {
    clearTimeout(this.collectorTimer);
    this.collectorTimer = null;
    if (!this.collectorUrl || !this.isRunning || this._isHidden()) return;
    this.collectorTimer = setTimeout(()=>this._refreshCollector(), Math.max(0,delay));
  }

  _resumeCollector() {
    if (!this.collectorUrl || !this.isRunning || this._isHidden() || this.collectorController) return;
    const wait = this.collectorNextAt - this.now();
    if (wait > 0) this._scheduleCollector(wait);
    else this._refreshCollector();
  }

  async _refreshCollector() {
    if (!this.collectorUrl || !this.isRunning || this._isHidden() || this.collectorController) return;
    clearTimeout(this.collectorTimer);
    this.collectorTimer = null;
    const attempt = this.now();
    if (attempt < this.collectorNextAt) {
      this._scheduleCollector(this.collectorNextAt - attempt);
      return;
    }
    const controller = new AbortController();
    this.collectorController = controller;
    const timeout = setTimeout(()=>controller.abort(),this.collectorTimeoutMs);
    // Avoid a tab repeatedly waking the collector via visibility toggling.
    this.collectorLastBoundaryAt = attempt;
    this.collectorNextAt = attempt + this._collectorDelay();
    this.collectorState = {...this.collectorState,lastAttemptAt:new Date(attempt).toISOString()};
    this._emitCollector();
    try {
      const requestUrl = collectorSyncUrl(this.collectorUrl,this.collectorRevision);
      const response = await this.collectorFetchImpl(requestUrl,{
        mode:'cors',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',
        headers:{Accept:'application/json'},signal:controller.signal
      });
      if (!response.ok) throw new Error('Collector HTTP error');
      const raw = await readCollectorJson(response);
      if (!this.isRunning || this._isHidden() || this.collectorController !== controller) return;
      if (controller.signal.aborted) throw new Error('Collector response timed out');
      const now = this.now();
      const sync = prepareCollectorResponse(raw,{
        latest:this.collectorLatest,revision:this.collectorRevision,epoch:this.collectorEpoch,now,validateSnapshot
      });
      const payload = sync.payload;
      if (sync.mode === 'pending' || !collectorSnapshotReady(payload,now)) {
        // A real hosted service may still be waking or seeding from the
        // archive. Do not treat that seed as a fresh poll or replace reports.
        const meta = payload.collector;
        const legitimatePending = typeof meta?.ready === 'boolean' && typeof meta?.bootstrapComplete === 'boolean' &&
          (sync.mode === 'pending' || !meta.ready || !meta.bootstrapComplete || meta.lastCollectionAt === null || payload.loading);
        if (legitimatePending) {
          this.collectorSyncMode = sync.mode === 'legacy' ? 'legacy' : 'incremental';
          this.collectorState = {...this.collectorState,
            status:this.collectorHasLoaded?'degraded':'connecting',active:false,ready:false,
            seedStatus:typeof meta.seedStatus === 'string' ? meta.seedStatus : this.collectorState.seedStatus,
            archiveGeneratedAt:typeof meta.archiveGeneratedAt === 'string' ? meta.archiveGeneratedAt : this.collectorState.archiveGeneratedAt,
            lastErrorAt:null,lastError:'Collector is waking or waiting for its first completed collection.'};
          this.collectorFailures = 0;
          this._emitCollector();
          return;
        }
        throw new Error('Collector readiness could not be established');
      }
      const generation = reportTimestamp(payload.generatedAt);
      const previousGeneration = reportTimestamp(this.collectorLatest?.generatedAt);
      if (previousGeneration !== null && generation < previousGeneration) {
        throw new Error('Older collector snapshot');
      }
      const previousSuccess = this.collectorState.lastSuccessAt;
      const newcomers = identifyCollectorNewReports(sync.upserts,{
        known:this.collectorKnown,archive:this.latestArchive,directOverlay:this.directOverlay,
        collectorOverlay:this.collectorOverlay,previousSuccessAt:previousSuccess,
        previousCollector:this.collectorLatest,currentCollector:payload,mode:sync.mode,now,hasLoaded:this.collectorHasLoaded
      });
      const oldFingerprint = JSON.stringify([this.collectorLatest?.generatedAt,this.collectorLatest?.sources,
        this.collectorLatest?.sensorSummary,this.collectorLatest?.defensiveAlerts]);
      const nextFingerprint = JSON.stringify([payload.generatedAt,payload.sources,payload.sensorSummary,payload.defensiveAlerts]);
      const first = !this.collectorHasLoaded;
      const changedReports = first || sync.removed.length > 0 ||
        (sync.mode === 'delta' && sync.upserts.length > 0) ||
        (sync.mode === 'full' && sync.revision !== this.collectorRevision) ||
        (sync.mode === 'legacy' && (generation !== previousGeneration ||
          JSON.stringify(this.collectorLatest?.incidents) !== JSON.stringify(payload.incidents)));
      if (changedReports) {
        let overlay = removeCollectorOverlayRecords(this.collectorOverlay,sync.removed);
        overlay = updateCollectorOverlay(overlay,sync.upserts,now);
        this.collectorOverlay = overlay;
        rememberCollectorKeys(this.collectorKnown,sync.upserts);
      }
      // Commit the new exact baseline/cursor only after all structural,
      // revision and readiness checks (and the overlay update) succeeded.
      this.collectorLatest = payload;
      this.collectorRevision = sync.revision;
      this.collectorSyncMode = sync.mode === 'legacy' ? 'legacy' : 'incremental';
      this.collectorEpoch = sync.epoch;
      this.collectorHasLoaded = true;
      this.collectorFailures = 0;
      const fresh = payload.sources.filter(source=>collectorSourceCurrent(source,generation,now)).length;
      this.collectorState = {...this.collectorState,
        status:fresh > 0 && fresh === payload.sources.length ? 'online' : 'degraded',
        ready:true,active:fresh>0,lastSuccessAt:new Date(now).toISOString(),
        lastErrorAt:null,lastError:null,generatedAt:payload.generatedAt,
        lastCollectionAt:payload.collector.lastCollectionAt,
        archiveGeneratedAt:payload.collector.archiveGeneratedAt || null,
        seedStatus:payload.collector.seedStatus || null,
        sources:payload.sources,accepted:payload.incidents.length,retained:this.collectorOverlay.size
      };
      this._emitCollector();
      if (changedReports || oldFingerprint!==nextFingerprint || generation!==previousGeneration) this._publishMerged([],newcomers);
    } catch (error) {
      if (!this.isRunning || this._isHidden() || this.collectorController !== controller) return;
      // A bad cursor/patch is never committed. The next scheduled check asks
      // for a full baseline; ordinary network failures keep the cursor so a
      // later successful request can efficiently catch up.
      if (error instanceof CollectorRevisionError) this.collectorRevision = null;
      this.collectorFailures = Math.min(8,this.collectorFailures + 1);
      this.collectorState = {...this.collectorState,
        status:this.collectorHasLoaded?'degraded':'offline',active:false,ready:false,
        lastErrorAt:new Date(this.now()).toISOString(),
        lastError:controller.signal.aborted?'Collector is taking too long to respond.':
          'Could not refresh the hosted collector; retained reports and archive are unchanged.'
      };
      this._emitCollector();
    } finally {
      clearTimeout(timeout);
      if (this.collectorController === controller) {
        this.collectorController = null;
        const delay = this._collectorDelay();
        this.collectorLastBoundaryAt = this.now();
        this.collectorNextAt = this.collectorLastBoundaryAt + delay;
        this._scheduleCollector(delay);
        this._emitCollector();
      }
    }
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
      if (changed) { this.latestArchive = payload; this._publishMerged(); }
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
