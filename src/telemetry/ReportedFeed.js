/**
 * Live connection to the local tracker server.
 *
 * The server sends a full snapshot when the stream opens, then one "incident"
 * event for each new report. If EventSource is unavailable, the adapter falls
 * back to polling /api/incidents.
 */

export class ReportedIncidentsAdapter {
  constructor() {
    this.handlers = new Map();
    this.eventSource = null;
    this.reconnectTimer = null;
    this.pollTimer = null;
    this.healthTimer = null;
    this.isRunning = false;
    this.connectionState = 'idle';
    this.connectionAttempts = 0;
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

    if (typeof EventSource === 'undefined') {
      this._startPolling();
      return;
    }

    this._connectStream();
  }

  stop() {
    this.isRunning = false;
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pollTimer);
    clearInterval(this.healthTimer);
    this.reconnectTimer = null;
    this.pollTimer = null;
    this.healthTimer = null;
    this._setConnection('idle');
  }

  _connectStream() {
    if (!this.isRunning) return;
    this._setConnection(this.connectionAttempts === 0 ? 'connecting' : 'reconnecting');
    this.connectionAttempts += 1;

    let source;
    try {
      source = new EventSource('/api/stream');
    } catch (error) {
      console.warn('[ThreatSphere] Could not open report stream:', error);
      this._checkServerHealth();
      this._scheduleReconnect();
      return;
    }

    this.eventSource = source;

    source.onopen = () => {
      if (this.eventSource !== source) return;
      this.connectionAttempts = 0;
      this._setConnection('live');
    };

    source.addEventListener('snapshot', (event) => {
      const payload = this._parse(event.data);
      if (payload) this._emit('snapshot', payload);
    });

    source.addEventListener('incident', (event) => {
      const incident = this._parse(event.data);
      if (incident) this._emit('incident', incident);
    });

    source.addEventListener('status', (event) => {
      const payload = this._parse(event.data);
      if (payload) this._emit('status', payload);
    });

    source.onerror = () => {
      if (this.eventSource !== source) return;
      if (source.readyState === EventSource.CLOSED) {
        this.eventSource = null;
        this._setConnection('reconnecting');
        this._checkServerHealth();
        this._scheduleReconnect();
      } else {
        this._setConnection('reconnecting');
      }
    };
  }

  _parse(raw) {
    try {
      return JSON.parse(raw);
    } catch (error) {
      console.warn('[ThreatSphere] Ignored malformed stream payload:', error);
      return null;
    }
  }

  _scheduleReconnect() {
    if (!this.isRunning || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._connectStream();
    }, 5000);
  }

  async _checkServerHealth() {
    try {
      const response = await fetch('/api/health', { cache: 'no-store' });
      if (response.ok) {
        this._setConnection('reconnecting');
        return;
      }
    } catch {
      // Fall through to offline.
    }
    if (this.isRunning) this._setConnection('offline');
  }

  _startPolling() {
    this._setConnection('connecting');
    const refresh = async () => {
      try {
        const response = await fetch('/api/incidents', { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = await response.json();
        this._setConnection('live');
        this._emit('snapshot', payload);
      } catch (error) {
        console.warn('[ThreatSphere] Report polling failed:', error);
        this._setConnection('offline');
      }
    };

    refresh();
    this.pollTimer = setInterval(refresh, 20_000);
  }
}
