/**
 * ThreatSphere 3D - HUD & Metrics Controller
 * UTC clock, report counts, 24-hour report histogram, source health, top locations.
 */

import {
  escapeHtml,
  formatClockUTC,
  formatNumber,
  formatShortUTC,
  formatUTCDateTime,
  reportTimestamp
} from './format.js';

import { sourceCheckMaxAgeMs } from '../telemetry/shared/source-freshness.js?v=27';

const HOUR_MS = 60 * 60 * 1000;
const HISTORY_HOURS = 24;

// GitHub Pages refreshes on a roughly five-minute schedule, which is not
// guaranteed. Snapshot freshness remains 15 minutes. The regulator source has its own slower scheduled check window.
export const STALE_AFTER_MS = 15 * 60_000;
const CLOCK_SKEW_MS = 60_000;

function ageLabel(timestamp, now) {
  if (timestamp === null) return 'not known';
  const elapsed = now - timestamp;
  if (elapsed < 0) return 'future-dated';
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 1) return 'less than 1 min ago';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

function displayTime(timestamp, now) {
  return timestamp === null ? 'Not recorded' :
    `${formatUTCDateTime(timestamp)} (${ageLabel(timestamp, now)})`;
}

function latestTimestamp(...timestamps) {
  const valid = timestamps.filter((value) => value !== null);
  return valid.length ? Math.max(...valid) : null;
}

/** Pure source status model shared by the HUD and tests. */
export function deriveSourceHealth(sources, generatedAt, now = Date.now(), connectionState = 'live', loading = false) {
  const generatedMs = reportTimestamp(generatedAt);
  const snapshotStale = generatedMs !== null && now - generatedMs >= STALE_AFTER_MS;
  const invalidSnapshotTime = generatedMs !== null && generatedMs > now + CLOCK_SKEW_MS;
  const checked = (Array.isArray(sources) ? sources : []).map((source) => {
    const success = reportTimestamp(source?.lastSuccessAt);
    const errorAt = reportTimestamp(source?.lastErrorAt);
    // Older snapshots omit lastAttemptAt; preserve the best observed data.
    const attempt = latestTimestamp(reportTimestamp(source?.lastAttemptAt), success, errorAt);
    const timeCredible = success !== null && success <= now + CLOCK_SKEW_MS &&
      (generatedMs === null || success <= generatedMs + CLOCK_SKEW_MS);
    const recentSuccess = timeCredible && now - success < sourceCheckMaxAgeMs(source);
    let status, label;
    if (source?.status === 'offline') {
      status = 'offline'; label = 'UNAVAILABLE';
    } else if (source?.status === 'degraded' || (errorAt !== null && (success === null || errorAt > success))) {
      status = 'degraded'; label = 'LAST POLL FAILED';
    } else if (source?.status === 'online' && timeCredible && recentSuccess && !snapshotStale && !invalidSnapshotTime) {
      status = 'fresh'; label = 'CURRENT';
    } else if (source?.status === 'online' && timeCredible) {
      status = 'stale'; label = 'STALE';
    } else {
      status = 'unknown'; label = 'NOT CONFIRMED';
    }
    return { source, success, attempt, errorAt, status, label };
  });
  const fresh = checked.filter(entry => entry.status === 'fresh').length;
  const total = checked.length;
  const credible = timestamp => timestamp !== null && timestamp <= now + CLOCK_SKEW_MS &&
    (generatedMs === null || timestamp <= generatedMs + CLOCK_SKEW_MS) ? timestamp : null;
  const lastSuccessMs = latestTimestamp(...checked.map(entry => credible(entry.success)));
  const lastAttemptMs = latestTimestamp(...checked.map(entry => credible(entry.attempt)));
  let status = 'loading';
  if (connectionState === 'offline' || (connectionState === 'reconnecting' && generatedMs === null)) status = 'offline';
  else if (connectionState === 'reconnecting') status = 'reconnecting';
  else if (loading || connectionState === 'connecting' || connectionState === 'idle' || generatedMs === null) status = 'loading';
  else if (snapshotStale || invalidSnapshotTime) status = 'stale';
  else if (total > 0 && fresh === total) status = 'current';
  else if (fresh > 0) status = 'partial';
  else status = 'unavailable';
  return { status, snapshotStale, invalidSnapshotTime, generatedMs, lastSuccessMs, lastAttemptMs, checked, fresh, total };
}

const HEALTH_LABELS = {
  loading: ['LOADING REPORT DATA', 'LOADING', 'cyan', 'mode-loading'],
  offline: ['DATA UNAVAILABLE · RETRYING', 'OFFLINE', 'red', 'mode-offline'],
  reconnecting: ['REFRESH FAILED · LAST SNAPSHOT', 'RETRYING', 'yellow', 'mode-degraded'],
  stale: ['SNAPSHOT OUTDATED', 'STALE', 'yellow', 'mode-degraded'],
  current: ['REPORT DATA CURRENT', 'CURRENT', 'green', 'mode-live'],
  partial: ['SOURCE DATA PARTIAL', 'PARTIAL', 'yellow', 'mode-degraded'],
  unavailable: ['NO RECENT SOURCE SUCCESS', 'STALE', 'red', 'mode-offline']
};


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
    this.countryCounts = new Map();
    this.historyBuckets = new Array(HISTORY_HOURS).fill(0);
    this.sources = [];
    this.sourceStats = null;
    this.generatedAt = null;
    this.connectionState = 'connecting';
    this.loading = true;
    this.requestState = {};
    this.directFeed = null;
    this.directOnly = 0;
    this.collector = null;
    this._healthRenderKey = null;
    this._lastHour = null;

    this.sparklineCanvas = elements.sparklineCanvas;
    this.sparklineCtx = this.sparklineCanvas ? this.sparklineCanvas.getContext('2d') : null;

    this._initControls();
    this._initSourceHealth();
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
      // Age the health badge even without a changed snapshot or if a request
      // cannot complete. A static snapshot never becomes fresh by download.
      this._updateFeedIndicator();
      const hour = Math.floor(Date.now() / HOUR_MS);
      if (this._lastHour !== null && hour !== this._lastHour && this.incidents.length) this._recompute();
      this._lastHour = hour;
    };
    updateTime();
    setInterval(updateTime, 1000);
  }

  setIncidents(incidents) {
    this.incidents = Array.isArray(incidents) ? [...incidents] : [];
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

      const reportedMs = reportTimestamp(incident.reportedAt);
      if (reportedMs !== null && reportedMs <= now.getTime()) {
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

  _initSourceHealth() {
    const original = this.elements.feedIndicatorEl;
    if (!original) return;
    // Keep the original header ID and styling, but expose a real keyboard-
    // operable button. The header's center is hidden on small screens, so a
    // second compact control is shown alongside the mobile controls.
    const indicator = original.tagName === 'BUTTON' ? original : document.createElement('button');
    if (indicator !== original) {
      indicator.id = original.id;
      indicator.className = original.className;
      original.replaceWith(indicator);
      this.elements.feedIndicatorEl = indicator;
    }
    indicator.type = 'button';
    indicator.title = 'Open report source health';
    const mobile = document.createElement('button');
    mobile.id = 'source-health-mobile';
    mobile.type = 'button';
    mobile.title = 'Open report source health';
    mobile.className = 'feed-indicator source-health-mobile mode-loading';
    const audio = this.elements.audioBtn;
    if (audio?.parentNode) audio.parentNode.insertBefore(mobile, audio);
    this.healthButtons = [indicator, mobile];
    for (const button of this.healthButtons) {
      button.setAttribute('aria-haspopup', 'dialog');
      button.setAttribute('aria-controls', 'source-health-dialog');
      button.setAttribute('aria-expanded', 'false');
      const dot = document.createElement('span');
      dot.className = 'live-dot cyan';
      dot.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span');
      text.className = 'indicator-text';
      text.textContent = button === mobile ? 'LOADING' : 'LOADING REPORT DATA';
      button.replaceChildren(dot, text);
      button.addEventListener('click', () => this._openSourceHealth(button));
    }

    const dialog = document.createElement('dialog');
    dialog.id = 'source-health-dialog';
    dialog.className = 'source-health-dialog';
    dialog.setAttribute('aria-labelledby', 'source-health-title');
    dialog.innerHTML = `
      <div class="source-health-shell">
        <header class="source-health-heading">
          <div>
            <span class="source-health-kicker">PUBLIC REPORT COVERAGE</span>
            <h2 id="source-health-title">Source health</h2>
          </div>
          <button type="button" class="source-health-close" aria-label="Close source health">✕</button>
        </header>
        <div class="source-health-body">
          <p class="source-health-note">A downloaded snapshot is not a live attack stream. GitHub Pages is scheduled to generate snapshots about every five minutes, but updates may be delayed. Some public publisher feeds can also be checked directly in your browser. Source status reflects the most recent real check, not the time an incident occurred. The Washington AG notice dataset is checked every six hours; it is not a live attack feed.</p>
          <div class="source-health-overview"></div>
          <section class="source-health-collector-block" hidden>
            <h3>Hosted report collector</h3>
            <div class="source-health-row source-health-collector"></div>
          </section>
          <h3>Direct publisher refresh</h3>
          <div class="source-health-row source-health-direct"></div>
          <h3>Snapshot feed coverage</h3>
          <div class="source-health-list" aria-label="Individual source status"></div>
          <p class="source-health-note">Report totals count published entries, including separately labeled unverified claims and potentially multiple reports of one event. They are not a worldwide attack count or proof that an allegation is true.</p>
        </div>
      </div>`;
    document.body.appendChild(dialog);
    this.healthDialog = dialog;
    this.healthOverview = dialog.querySelector('.source-health-overview');
    this.healthList = dialog.querySelector('.source-health-list');
    this.healthDirect = dialog.querySelector('.source-health-direct');
    this.healthCollectorBlock = dialog.querySelector('.source-health-collector-block');
    this.healthCollector = dialog.querySelector('.source-health-collector');
    dialog.querySelector('.source-health-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      for (const button of this.healthButtons) button.setAttribute('aria-expanded', 'false');
      this.healthOpener?.focus();
      this.healthOpener = null;
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
  }

  _openSourceHealth(button) {
    if (!this.healthDialog || this.healthDialog.open) return;
    this.healthOpener = button;
    this._healthRenderKey = null;
    this._updateFeedIndicator();
    this.healthDialog.showModal();
    for (const control of this.healthButtons) control.setAttribute('aria-expanded', 'true');
    // Ensure data is refreshed on opening even though the dialog wasn't yet
    // visible during the first badge update.
    this._updateFeedIndicator();
    this.healthDialog.querySelector('.source-health-close').focus();
  }

  updateSources(sources, stats, generatedAt) {
    this.sources = Array.isArray(sources) ? sources : [];
    this.sourceStats = stats || null;
    this.generatedAt = generatedAt || null;
    this._healthRenderKey = null;
    this._updateFeedIndicator();
  }

  updateRequest(state = {}) {
    this.requestState = state;
    this._healthRenderKey = null;
    this._updateFeedIndicator();
  }

  updateCollector(state = null) {
    this.collector = state;
    this._healthRenderKey = null;
    this._updateFeedIndicator();
  }

  updateDirect(state = null, directOnly) {
    this.directFeed = state;
    if (Number.isSafeInteger(directOnly) && directOnly >= 0) this.directOnly = directOnly;
    this._healthRenderKey = null;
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

    const now = Date.now();
    const health = deriveSourceHealth(this.sources, this.generatedAt, now, this.connectionState, this.loading);
    let [label, short, dotClass, modeClass] = HEALTH_LABELS[health.status];
    const directSuccess = reportTimestamp(this.directFeed?.lastSuccessAt);
    const directCurrent = this.directFeed?.status === 'online' && directSuccess !== null &&
      directSuccess <= now + CLOCK_SKEW_MS && now - directSuccess < STALE_AFTER_MS;
    if (directCurrent && health.status !== 'current') {
      label = 'DIRECT FEED CURRENT · ARCHIVE ' + (health.snapshotStale ? 'STALE' : 'PARTIAL');
      short = 'DIRECT';
      dotClass = 'yellow';
      modeClass = 'mode-degraded';
    }
    const collector = this.collector;
    const collectorEnabled = collector?.enabled === true;
    const collectorSuccess = reportTimestamp(collector?.lastSuccessAt);
    const collectorFailure = reportTimestamp(collector?.lastErrorAt);
    const collectorFresh = collectorEnabled && (collector?.status === 'online' || (collector?.status === 'degraded' && collector?.active)) &&
      collectorSuccess !== null && (collectorFailure === null || collectorFailure <= collectorSuccess) &&
      collectorSuccess <= now + CLOCK_SKEW_MS && now - collectorSuccess < STALE_AFTER_MS;
    const actualCollectorSources = Array.isArray(collector?.sources) ? collector.sources.map(source =>
      source.transport === 'collector' ? source : { ...source, status:'connecting', lastSuccessAt:null, lastAttemptAt:null, lastErrorAt:null }
    ) : [];
    const collectorHealth = collectorEnabled && actualCollectorSources.length
      ? deriveSourceHealth(actualCollectorSources, collector.generatedAt, now, collectorFresh ? 'live' : 'reconnecting', false) : null;
    const collectorCurrent = collectorFresh && collector?.status === 'online' && collectorHealth?.status === 'current';
    // A recent official archive check is adequate until its slower poll is
    // due, but it must never be counted as an actual hosted collector poll.
    const officialSeed = collector?.sources?.find(source => source.id === 'washington-ag-disclosures' && source.transport === 'archive-seed');
    const seedHealth = officialSeed ? deriveSourceHealth([officialSeed], collector.generatedAt, now, 'live', false) : null;
    const archiveOfficialCurrent = Boolean(collectorFresh && seedHealth?.fresh === 1 &&
      collectorHealth && collectorHealth.fresh === collectorHealth.total - 1);

    const collectorNote = document.getElementById('intel-collector-status');
    if (collectorNote) {
      collectorNote.hidden = !collectorEnabled;
      if (collectorEnabled) {
        let note;
        if (collectorCurrent) note = 'Hosted collector current · ' + collectorHealth.fresh + '/' + collectorHealth.total + ' feeds checked recently.';
        else if (archiveOfficialCurrent) note = 'Hosted publisher feeds current · official notices from the recent archive; next regulator check when due.';
        else if (collectorFresh) note = 'Hosted collector connected · some source data is delayed or unavailable.';
        else if (collector?.status === 'connecting') note = 'Connecting to hosted collector · showing available GitHub reports while it wakes.';
        else note = 'Hosted collector unavailable or delayed · retaining available reports and retrying.';
        if (collectorNote.textContent !== note) collectorNote.textContent = note;
        collectorNote.dataset.status = collectorCurrent || archiveOfficialCurrent ? 'current' : 'degraded';
      }
    }
    if (collectorEnabled) {
      if (collectorCurrent) { label = 'COLLECTOR CURRENT'; short = 'COLLECTOR'; dotClass = 'green'; modeClass = 'mode-live'; }
      else if (archiveOfficialCurrent) { label = 'COLLECTOR CURRENT · OFFICIAL ARCHIVE'; short = 'COLLECTOR'; dotClass = 'green'; modeClass = 'mode-live'; }
      else if (collectorFresh) { label = 'COLLECTOR CONNECTED · SOURCE DATA PARTIAL'; short = 'PARTIAL'; dotClass = 'yellow'; modeClass = 'mode-degraded'; }
      else if (collector?.status === 'connecting') { label = 'COLLECTOR CONNECTING · SAVED REPORTS'; short = 'WAKING'; dotClass = 'yellow'; modeClass = 'mode-degraded'; }
      else { label = 'COLLECTOR DELAYED · FALLBACK DATA'; short = 'FALLBACK'; dotClass = 'yellow'; modeClass = 'mode-degraded'; }
    }
    const viewedHealth = collectorFresh && collectorHealth ? collectorHealth : health;
    const labelEl = document.getElementById('fresh-source-label');
    if (labelEl) labelEl.textContent = collectorFresh && collectorHealth ? 'FRESH COLLECTOR SOURCES' : 'FRESH SNAPSHOT SOURCES';
    const directStatus = directCurrent ? 'current'  : this.directFeed?.status === 'online' ? 'stale' : this.directFeed?.status || 'connecting';
    const directNote = document.getElementById('intel-direct-status');
    if (directNote) {
      const text = !this.directFeed ? 'Direct report feed: checking…'
        : directCurrent ? 'Direct publisher refresh current · ' + formatUTCDateTime(directSuccess) + ' · ' + this.directOnly + ' additional session report' + (this.directOnly === 1 ? '' : 's')
        : 'Direct publisher refresh: ' + (directStatus === 'stale' ? 'last check is stale' : directStatus === 'offline' || directStatus === 'degraded' ? 'last check unavailable' : 'checking…') + (directSuccess !== null ? ' · Last success ' + formatUTCDateTime(directSuccess) : '');
      if (directNote.textContent !== text) directNote.textContent = text;
      directNote.dataset.status = directCurrent ? 'current' : directStatus === 'connecting' ? 'connecting' : 'degraded';
    }
    const desktopText = viewedHealth.total && (collectorCurrent || (!collectorEnabled && ['current','partial'].includes(health.status)))
      ? `${label} · ${viewedHealth.fresh}/${viewedHealth.total}` : label;
    for (const button of this.healthButtons || [indicator]) {
      const mobile = button.id === 'source-health-mobile';
      const buttonClass = `feed-indicator ${mobile ? 'source-health-mobile ' : ''}${modeClass}`;
      if (button.className !== buttonClass) button.className = buttonClass;
      const dot = button.querySelector('.live-dot');
      const text = button.querySelector('.indicator-text');
      if (dot && dot.className !== `live-dot ${dotClass}`) dot.className = `live-dot ${dotClass}`;
      const nextText = mobile ? short : desktopText;
      if (text && text.textContent !== nextText) text.textContent = nextText;
      const accessible = `Source health: ${label.toLowerCase()}. Open source status details.`;
      if (button.getAttribute('aria-label') !== accessible) button.setAttribute('aria-label', accessible);
    }

    const count = this.elements.sourcesOnlineEl;
    if (count) {
      const display = `${viewedHealth.fresh} / ${viewedHealth.total}`;
      if (count.textContent !== display) count.textContent = display;
      count.style.color = viewedHealth.total && viewedHealth.fresh === viewedHealth.total ? '#00ff9d' : viewedHealth.fresh ? '#ffcc00' : '#ff0055';
      count.title = 'Sources with a successful recent check in the selected data source';
    }
    const last = this.elements.lastSyncEl;
    if (last) {
      last.textContent = viewedHealth.lastSuccessMs === null ? '—' : formatClockUTC(viewedHealth.lastSuccessMs);
      last.title = displayTime(viewedHealth.lastSuccessMs, now);
    }

    if (this.healthDialog?.open) {
      const renderKey = `${Math.floor(now / 60_000)}|${health.status}|${health.checked.map(entry => entry.status).join(',')}|${directStatus}|${directSuccess}|${collector?.status}|${collectorSuccess}|${collectorHealth?.status}`;
      if (renderKey !== this._healthRenderKey) {
        this._healthRenderKey = renderKey;
        this._renderSourceHealth(health, now);
      }
    }
  }

  _renderSourceHealth(health, now) {
    const statusLabel = HEALTH_LABELS[health.status][0];
    const browserAttempt = reportTimestamp(this.requestState.lastAttemptAt);
    const browserSuccess = reportTimestamp(this.requestState.lastSuccessAt);
    const browserError = reportTimestamp(this.requestState.lastErrorAt);
    const transportLabel = ['offline', 'reconnecting'].includes(this.connectionState)
      ? 'Latest browser refresh failed. Keeping any previously loaded reports.'
      : browserSuccess === null ? 'Waiting for a successful download.'
        : 'Downloaded a snapshot successfully. This does not prove sources are current.';

    this.healthOverview.innerHTML = `
      <div class="source-health-summary-status"><strong>${escapeHtml(statusLabel)}</strong><span>${health.fresh} / ${health.total} sources current</span></div>
      <dl class="source-health-metadata">
        <div><dt>Snapshot generated</dt><dd>${escapeHtml(displayTime(health.generatedMs, now))}</dd></div>
        <div><dt>Latest feed attempt</dt><dd>${escapeHtml(displayTime(health.lastAttemptMs, now))}</dd></div>
        <div><dt>Latest feed success</dt><dd>${escapeHtml(displayTime(health.lastSuccessMs, now))}</dd></div>
        <div><dt>Browser download attempt</dt><dd>${escapeHtml(displayTime(browserAttempt, now))}</dd></div>
        <div><dt>Browser download success</dt><dd>${escapeHtml(displayTime(browserSuccess, now))}</dd></div>
        ${browserError === null ? '' : `<div><dt>Browser refresh failure</dt><dd>${escapeHtml(displayTime(browserError, now))}</dd></div>`}
      </dl>
      <p class="source-health-note">${escapeHtml(transportLabel)} ${health.snapshotStale ? 'Snapshot is 15 minutes old or older.' : ''}</p>`;

    const collector = this.collector;
    if (this.healthCollectorBlock) this.healthCollectorBlock.hidden = collector?.enabled !== true;
    if (this.healthCollector && collector?.enabled) {
      const lastSuccess = reportTimestamp(collector.lastSuccessAt);
      const lastAttempt = reportTimestamp(collector.lastAttemptAt);
      const lastError = reportTimestamp(collector.lastErrorAt);
      const current = (collector.status === 'online' || (collector.status === 'degraded' && collector.active)) &&
        lastSuccess !== null && (lastError === null || lastError <= lastSuccess) && lastSuccess <= now + CLOCK_SKEW_MS && now - lastSuccess < STALE_AFTER_MS;
      const actualSources = Array.isArray(collector.sources) ? collector.sources.map(source =>
        source.transport === 'collector' ? source : {...source,status:'connecting',lastSuccessAt:null,lastAttemptAt:null,lastErrorAt:null}
      ) : [];
      const h = deriveSourceHealth(actualSources, collector.generatedAt, now, current ? 'live' : 'reconnecting', false);
      const rows = h.checked.map(item => `<div class="collector-source-row"><span>${escapeHtml(item.source?.label || item.source?.name || 'Public source')}</span><span class="source-health-badge is-${item.status}">${escapeHtml(item.source?.transport === 'archive-seed' ? 'ARCHIVE SEED' : item.label)}</span></div>`).join('');
      this.healthCollector.innerHTML = `
        <div class="source-health-row-head"><h4>Render report collector</h4><span class="source-health-badge is-${current && h.status === 'current' ? 'fresh' : 'stale'}">${current ? 'CONNECTED' : collector.status === 'connecting' ? 'CONNECTING' : 'DELAYED'}</span></div>
        <dl class="source-health-metadata">
          <div><dt>Latest request</dt><dd>${escapeHtml(displayTime(lastAttempt,now))}</dd></div>
          <div><dt>Latest successful download</dt><dd>${escapeHtml(displayTime(lastSuccess,now))}</dd></div>
          <div><dt>Collector snapshot generated</dt><dd>${escapeHtml(displayTime(h.generatedMs,now))}</dd></div>
          <div><dt>Recently checked sources</dt><dd>${h.fresh} / ${h.total}</dd></div>
        </dl>
        <p class="source-health-note">If the free collector sleeps, the GitHub archive and direct publisher feed remain available. New reports can be missed during sleep; a successful download does not establish attack timing.</p>
        <div class="collector-source-list">${rows}</div>`;
    }
    const direct = this.directFeed;
    if (this.healthDirect) {
      const success = reportTimestamp(direct?.lastSuccessAt);
      const attempt = reportTimestamp(direct?.lastAttemptAt);
      const fresh = direct?.status === 'online' && success !== null && success <= now + CLOCK_SKEW_MS && now - success < STALE_AFTER_MS;
      const label = fresh ? 'CURRENT' : direct?.status === 'online' ? 'STALE' : direct?.status === 'degraded' || direct?.status === 'offline' ? 'UNAVAILABLE' : 'NOT CONFIRMED';
      this.healthDirect.innerHTML = `
        <div class="source-health-row-head"><h4>${escapeHtml(direct?.name || 'The Record')} · browser-direct</h4><span class="source-health-badge is-${fresh ? 'fresh' : 'stale'}">${label}</span></div>
        <dl class="source-health-metadata">
          <div><dt>Direct check attempt</dt><dd>${escapeHtml(displayTime(attempt, now))}</dd></div>
          <div><dt>Direct check success</dt><dd>${escapeHtml(displayTime(success, now))}</dd></div>
        </dl>
        <p class="source-health-note">${this.directOnly} additional report${this.directOnly === 1 ? '' : 's'} in this browser session. Direct checks can find newly published reports between snapshot builds. They do not refresh other sources, and publication is not the time of an attack.</p>`;
    }
    this.healthList.innerHTML = health.checked.length ? health.checked.map(({ source, status, label, attempt, success, errorAt }) => {
      const included = Number.isFinite(source?.accepted) ? String(source.accepted) : 'Not recorded';
      const errorMessage = typeof source?.lastError === 'string' && source.lastError.trim()
        ? source.lastError.slice(0, 180) : 'Unspecified error';
      return `
        <article class="source-health-row">
          <div class="source-health-row-head">
            <h4>${escapeHtml(source?.label || source?.name || 'Public source')}</h4>
            <span class="source-health-badge is-${status}">${escapeHtml(label)}</span>
          </div>
          <dl class="source-health-metadata">
            <div><dt>Feed attempt</dt><dd>${escapeHtml(displayTime(attempt, now))}</dd></div>
            <div><dt>Last success</dt><dd>${escapeHtml(displayTime(success, now))}</dd></div>
            <div><dt>Report entries from last successful poll</dt><dd>${escapeHtml(included)}</dd></div>
            ${errorAt !== null ? `<div><dt>Last failure</dt><dd>${escapeHtml(displayTime(errorAt, now))}</dd></div>` : ''}
          </dl>
          ${errorAt !== null ? `<p class="source-health-error">${escapeHtml(errorMessage)}</p>` : ''}
        </article>`;
    }).join('') : '<p class="source-health-note">No source status has been downloaded yet.</p>';
  }
}
