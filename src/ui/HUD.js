/**
 * ThreatSphere 3D - HUD & Metrics Controller
 * UTC clock, report counts, 24-hour report histogram, source health, top locations.
 */

import {
  escapeHtml,
  formatClockUTC,
  formatNumber,
  formatShortUTC,
  formatUTCDateTime
} from './format.js';

const HOUR_MS = 60 * 60 * 1000;
const HISTORY_HOURS = 24;

/**
 * Clamp a tooltip to the visible globe area. It stays right of the feed panel
 * when that space fits the tooltip, and between the header and footer when possible.
 */
export function getTooltipBounds(width, height) {
  const margin = 8;
  let minLeft = margin;
  let maxLeft = Math.max(margin, window.innerWidth - margin - width);

  const panel = document.querySelector('.telemetry-panel');
  if (panel) {
    const rect = panel.getBoundingClientRect();
    if (rect.width > 0 && window.innerWidth - rect.right - margin * 2 >= width) {
      minLeft = Math.max(minLeft, rect.right + margin);
    }
  }

  let minTop = margin;
  let maxTop = Math.max(margin, window.innerHeight - margin - height);

  const header = document.querySelector('.hud-header');
  if (header) {
    const rect = header.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom + margin + height + margin <= window.innerHeight) {
      minTop = Math.max(minTop, rect.bottom + margin);
    }
  }

  const footer = document.querySelector('.hud-footer');
  if (footer) {
    const rect = footer.getBoundingClientRect();
    if (rect.height > 0 && rect.top - margin - height >= minTop) {
      maxTop = Math.min(maxTop, rect.top - margin - height);
    }
  }

  return { minLeft, maxLeft, minTop, maxTop };
}

export class HUDController {
  /**
   * @param {object} elements
   * @param {object} callbacks
   */
  constructor(elements, callbacks = {}) {
    this.elements = elements;
    this.onToggleAudio = callbacks.onToggleAudio || (() => {});
    this.onToggleRotate = callbacks.onToggleRotate || (() => {});
    this.onResetView = callbacks.onResetView || (() => {});
    this.onSoundClick = callbacks.onSoundClick || (() => {});

    this.incidents = [];
    this.seenIds = new Set();
    this.countryCounts = new Map();
    this.historyBuckets = new Array(HISTORY_HOURS).fill(0);
    this.sources = [];
    this.sourceStats = null;
    this.generatedAt = null;
    this.connectionState = 'connecting';
    this.loading = true;

    this.sparklineCanvas = elements.sparklineCanvas;
    this.sparklineCtx = this.sparklineCanvas ? this.sparklineCanvas.getContext('2d') : null;

    this._initControls();
    this._startClock();
  }

  _initControls() {
    if (this.elements.audioBtn) {
      this.elements.audioBtn.addEventListener('click', () => {
        const isMuted = this.onToggleAudio();
        this.updateAudioButton(isMuted);
      });
    }

    if (this.elements.rotateBtn) {
      this.elements.rotateBtn.addEventListener('click', () => {
        this.onSoundClick();
        const isRotating = this.onToggleRotate();
        this.elements.rotateBtn.classList.toggle('active', isRotating);
        this.elements.rotateBtn.title = isRotating ? 'Auto-Rotate: ON' : 'Auto-Rotate: OFF';
      });
    }

    if (this.elements.resetBtn) {
      this.elements.resetBtn.addEventListener('click', () => {
        this.onSoundClick();
        this.onResetView();
      });
    }
  }

  updateAudioButton(isMuted) {
    if (!this.elements.audioBtn) return;
    this.elements.audioBtn.innerHTML = isMuted
      ? '<span class="icon">🔇</span> AUDIO OFF'
      : '<span class="icon">🔊</span> AUDIO ON';
    this.elements.audioBtn.classList.toggle('muted', isMuted);
  }

  _startClock() {
    const updateTime = () => {
      if (this.elements.clockEl) {
        this.elements.clockEl.textContent = `${formatClockUTC()} UTC`;
      }
    };
    updateTime();
    setInterval(updateTime, 1000);
  }

  setIncidents(incidents) {
    this.incidents = Array.isArray(incidents) ? [...incidents] : [];
    this.seenIds = new Set(this.incidents.map((incident) => incident.id));
    this._recompute();
  }

  recordIncident(incident) {
    if (!incident?.id || this.seenIds.has(incident.id)) return;
    this.seenIds.add(incident.id);
    this.incidents.push(incident);
    this._recompute();
  }

  _recompute() {
    this.countryCounts = new Map();
    this.historyBuckets = new Array(HISTORY_HOURS).fill(0);

    const now = new Date();
    const currentHourStart = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      now.getUTCHours()
    );

    let locatedCount = 0;

    for (const incident of this.incidents) {
      if (incident.location) {
        locatedCount += 1;
        const country = incident.location.country || incident.location.place || 'Unknown location';
        this.countryCounts.set(country, (this.countryCounts.get(country) || 0) + 1);
      }

      const reportedMs = new Date(incident.reportedAt).getTime();
      if (!Number.isNaN(reportedMs)) {
        const reportedHourStart = Math.floor(reportedMs / HOUR_MS) * HOUR_MS;
        const hoursAgo = Math.round((currentHourStart - reportedHourStart) / HOUR_MS);
        if (hoursAgo >= 0 && hoursAgo < HISTORY_HOURS) {
          this.historyBuckets[HISTORY_HOURS - 1 - hoursAgo] += 1;
        }
      }
    }

    this.locatedCount = locatedCount;
    this._renderMetrics();
    this._renderLocations();
    this._renderSparkline();
    this._updateFeedIndicator();
  }

  _renderMetrics() {
    const total = this.incidents.length;
    const located = this.locatedCount || 0;
    const ratio = total > 0 ? ((located / total) * 100).toFixed(0) : '0';

    if (this.elements.totalIncidentsEl) {
      this.elements.totalIncidentsEl.textContent = formatNumber(total);
    }
    if (this.elements.locatedRatioEl) {
      this.elements.locatedRatioEl.textContent = `${ratio}%`;
    }
  }

  _renderLocations() {
    const container = this.elements.locationsContainer;
    if (!container) return;

    const top = [...this.countryCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);

    const totalLocated = this.locatedCount || 0;
    if (top.length === 0 || totalLocated === 0) {
      container.innerHTML = '<div class="stat-empty">NO LOCATED REPORTS YET</div>';
      return;
    }

    container.innerHTML = top.map(([country, count]) => {
      const pct = Math.max(1, Math.round((count / totalLocated) * 100));
      return `
        <div class="stat-progress-row" title="${escapeHtml(country)}: ${count} report${count === 1 ? '' : 's'}">
          <span class="stat-name">${escapeHtml(country)}</span>
          <div class="stat-bar-track">
            <div class="stat-bar-fill" style="width: ${pct}%"></div>
          </div>
          <span class="stat-pct">${pct}%</span>
        </div>
      `;
    }).join('');
  }

  _renderSparkline() {
    if (!this.sparklineCtx || !this.sparklineCanvas) return;

    const ctx = this.sparklineCtx;
    const w = this.sparklineCanvas.width;
    const h = this.sparklineCanvas.height;
    const values = this.historyBuckets;
    const maxVal = Math.max(3, ...values);

    ctx.clearRect(0, 0, w, h);

    // Faint baseline and mid grid.
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h - 2);
    ctx.lineTo(w, h - 2);
    ctx.moveTo(0, Math.round(h / 2));
    ctx.lineTo(w, Math.round(h / 2));
    ctx.stroke();

    const stepX = w / (values.length - 1);
    const points = values.map((value, index) => ({
      x: index * stepX,
      y: h - 4 - (value / maxVal) * (h - 10)
    }));

    // Gradient area under the line.
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (const point of points) ctx.lineTo(point.x, point.y);
    ctx.lineTo(w, h);
    ctx.closePath();
    const gradient = ctx.createLinearGradient(0, 0, 0, h);
    gradient.addColorStop(0, 'rgba(0, 240, 255, 0.38)');
    gradient.addColorStop(1, 'rgba(0, 240, 255, 0.02)');
    ctx.fillStyle = gradient;
    ctx.fill();

    // Line.
    ctx.beginPath();
    points.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    });
    ctx.strokeStyle = '#00f0ff';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Latest hour marker.
    const latest = points[points.length - 1];
    ctx.beginPath();
    ctx.arc(latest.x - 2, latest.y, 3, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
  }

  updateSources(sources, stats, generatedAt) {
    this.sources = Array.isArray(sources) ? sources : [];
    this.sourceStats = stats || null;
    if (generatedAt) this.generatedAt = generatedAt;

    const online = this.sources.filter((source) => source.status === 'online').length;
    const total = this.sources.length;
    const lastSuccessMs = Math.max(
      0,
      ...this.sources
        .map((source) => new Date(source.lastSuccessAt).getTime())
        .filter((value) => Number.isFinite(value))
    );

    if (this.elements.sourcesOnlineEl) {
      this.elements.sourcesOnlineEl.textContent = `${online} / ${total}`;
      this.elements.sourcesOnlineEl.style.color = total > 0 && online === total
        ? '#00ff9d'
        : online > 0
          ? '#ffcc00'
          : '#ff0055';
      this.elements.sourcesOnlineEl.title = this.sources
        .map((source) => `${source.label || source.name}: ${source.status}`)
        .join('\n');
    }

    if (this.elements.lastSyncEl) {
      if (lastSuccessMs > 0) {
        this.elements.lastSyncEl.textContent = formatClockUTC(new Date(lastSuccessMs));
        this.elements.lastSyncEl.title = formatUTCDateTime(lastSuccessMs);
      } else {
        this.elements.lastSyncEl.textContent = '—';
        this.elements.lastSyncEl.title = 'No successful feed sync yet';
      }
    }

    this._updateFeedIndicator();
  }

  setLoading(isLoading) {
    this.loading = Boolean(isLoading);
    this._updateFeedIndicator();
  }

  setConnectionState(state) {
    this.connectionState = state;
    this._updateFeedIndicator();
  }

  _updateFeedIndicator() {
    const indicator = this.elements.feedIndicatorEl;
    if (!indicator) return;

    const online = this.sources.filter((source) => source.status === 'online').length;
    const total = this.sources.length;
    const totalIncidents = this.incidents.length;
    const located = this.locatedCount || 0;

    let dotClass = 'cyan';
    let modeClass = 'mode-loading';
    let text = 'CONNECTING TO TRACKER SERVER…';

    if (this.connectionState === 'offline') {
      dotClass = 'red';
      modeClass = 'mode-offline';
      text = 'TRACKER SERVER OFFLINE — START SERVER.MJS';
    } else if (this.connectionState === 'connecting' || this.connectionState === 'reconnecting') {
      dotClass = 'yellow';
      modeClass = 'mode-loading';
      text = this.connectionState === 'reconnecting'
        ? 'RECONNECTING TO TRACKER SERVER…'
        : 'CONNECTING TO TRACKER SERVER…';
    } else if (this.loading) {
      dotClass = 'cyan';
      modeClass = 'mode-loading';
      text = 'LOADING REPORTED INCIDENTS FROM PUBLIC FEEDS…';
    } else if (totalIncidents === 0) {
      dotClass = 'yellow';
      modeClass = 'mode-degraded';
      text = 'CONNECTED — WAITING FOR FIRST REPORT';
    } else if (total > 0 && online === total) {
      dotClass = 'green';
      modeClass = 'mode-live';
      text = `LIVE FEEDS · ${formatNumber(totalIncidents)} REPORTS · ${formatNumber(located)} LOCATED`;
    } else if (online > 0) {
      dotClass = 'yellow';
      modeClass = 'mode-degraded';
      text = `FEEDS DEGRADED · ${online}/${total} ONLINE · SHOWING LAST REPORTS`;
    } else {
      dotClass = 'red';
      modeClass = 'mode-offline';
      text = 'FEEDS OFFLINE · RETRYING…';
    }

    indicator.className = `feed-indicator ${modeClass}`;
    indicator.innerHTML = `<span class="live-dot ${dotClass}"></span><span class="indicator-text"></span>`;
    const textEl = indicator.querySelector('.indicator-text');
    if (textEl) textEl.textContent = text;
  }
}
