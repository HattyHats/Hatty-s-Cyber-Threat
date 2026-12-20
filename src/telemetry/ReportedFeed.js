/**
 * Report data adapter.
 *
 * Polls the snapshot at ./data/snapshot.json. On GitHub Pages this is a
 * static file refreshed by a scheduled GitHub Actions workflow. On the local
 * tracker server, the same path returns the live in-memory snapshot.
 *
 * Polling pauses while the tab is hidden and refreshes as soon as the tab
 * becomes visible again.
 */

export class ReportedIncidentsAdapter {
  constructor(options = {}) {
    this.snapshotUrl = typeof options.snapshotUrl === 'string' && options.snapshotUrl
      ? options.snapshotUrl
      : './data/snapshot.json';
    this.pollIntervalMs = Number.isFinite(options.pollIntervalMs) && options.pollIntervalMs > 0
      ? options.pollIntervalMs
      : 30_000;
    this.retryIntervalMs = Number.isFinite(options.retryIntervalMs) && options.retryIntervalMs > 0
      ? options.retryIntervalMs
      : 10_000;
    this.timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : 20_000;
    this.fetchImpl = typeof options.fetchImpl === 'function'
      ? options.fetchImpl
      : (...args) => globalThis.fetch(...args);

    this.handlers = new Map();
    this.timer = null;
    this.activeController = null;
    this.visibilityHandler = null;
    this.isRunning = false;
    this.hasLoaded = false;
    this.connectionState = 'idle';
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

  _setConnection(state) {
    if (this.connectionState === state) return;
    this.connectionState = state;
    this._emit('connection', state);
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this._setConnection('connecting');
    if (typeof document !== 'undefined') {
      this.visibilityHandler = () => this._handleVisibility();
      document.addEventListener('visibilitychange', this.visibilityHandler);
    }
    this._refresh();
  }

  stop() {
    this.isRunning = false;
    clearTimeout(this.timer);
    this.timer = null;
    if (this.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
    if (this.activeController) {
      try {
        this.activeController.abort();
      } catch {
        // The request may already be finished.
      }
      this.activeController = null;
    }
    this._setConnection('idle');
  }

  _handleVisibility() {
    if (!this.isRunning || typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      clearTimeout(this.timer);
      this.timer = null;
      return;
    }
    this._refresh();
  }

  _schedule(delay) {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.isRunning) return;
    this.timer = setTimeout(() => this._refresh(), delay);
  }

  async _refresh() {
    if (!this.isRunning) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.timer = null;
      return;
    }
    if (this.activeController) {
      try {
        this.activeController.abort();
      } catch {
        // The earlier request may already be finished.
      }
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this.activeController = controller;
    const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;
    const separator = this.snapshotUrl.includes('?') ? '&' : '?';

    try {
      const response = await this.fetchImpl(`${this.snapshotUrl}${separator}ts=${Date.now()}`, {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller?.signal
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (!payload || typeof payload !== 'object' || !Array.isArray(payload.incidents)) {
        throw new Error('Invalid snapshot payload');
      }
      if (!this.isRunning || this.activeController !== controller) return;

      this.hasLoaded = true;
      this._setConnection('live');
      this._emit('snapshot', payload);
      this._schedule(this.pollIntervalMs);
    } catch (error) {
      if (!this.isRunning || this.activeController !== controller) return;
      console.warn('[ThreatSphere] Report data request failed:', error?.message || error);
      this._setConnection(this.hasLoaded ? 'reconnecting' : 'offline');
      this._schedule(this.retryIntervalMs);
    } finally {
      clearTimeout(timer);
      if (this.activeController === controller) this.activeController = null;
    }
  }
}
