/**
 * ThreatSphere 3D - Main Application Coordinator
 * Connects the globe, reported-incident feed, dossier, and HUD to the
 * report snapshot. New reports are picked up on each snapshot refresh.
 */

import { configuredCollectorUrl } from './config.js';
import { CyberGlobe } from './core/Globe.js';
import { IncidentMarkers } from './core/IncidentMarkers.js';
import { SoundFX } from './audio/SoundFX.js';
import { ReportedIncidentsAdapter } from './telemetry/ReportedFeed.js';
import { TelemetryFeed } from './ui/TelemetryFeed.js';
import { Observatory, publishedTime } from './ui/Observatory.js';
import { DossierDrawer } from './ui/DossierDrawer.js';
import { HUDController } from './ui/HUD.js';
import { renderSensorSummary } from './ui/SensorActivity.js';
import { renderDefensiveAlerts } from './ui/DefensiveAlerts.js';
import { escapeHtml, locationLabel, translationLabel, typeMeta } from './ui/format.js';

class ThreatSphereApp {
  constructor() {
    this.globe = null;
    this.markers = null;
    this.sound = null;
    this.feedAdapter = null;
    this.telemetryFeed = null;
    this.dossierDrawer = null;
    this.hud = null;
    this.observatory = null;
    this.currentIncidents = [];
    this.selectedIncidentId = null;
    this.lastSnapshotTime = null;
    this.directFeed = null;
    this.collectorState = null;
    this.snapshotConnectionState = 'connecting';
    this.sensorSummary = null;
    this.defensiveAlerts = null;

    this.seenIds = new Set();
    this.hasBaseline = false;

    this.toastEl = null;
    this.toastIncident = null;
    this.toastTimer = null;

    this._bootstrap();
  }

  _bootstrap() {
    console.log('[ThreatSphere 3D] Initializing reported-incident tracker...');

    this._bindFooterClearance();
    this.sound = new SoundFX();

    const globeContainer = document.getElementById('globe-canvas-container');
    try {
      this.globe = new CyberGlobe(globeContainer);
    } catch (error) {
      this._showFatalError(globeContainer, error);
      for (const id of ['btn-rotate','btn-reset-view']) {
        const button = document.getElementById(id);
        if (button) { button.disabled = true; button.title = '3D globe unavailable in this browser'; }
      }
    }

    if (this.globe) this.markers = new IncidentMarkers(this.globe, {
      onSelectAttack: (incident) => {
        this.selectIncident(incident, { focus: false });
        this.telemetryFeed?.setClusterCandidate(incident);
      }
    });

    const drawerEl = document.getElementById('dossier-drawer');
    this.dossierDrawer = new DossierDrawer(drawerEl, {
      getIncidents: () => this.currentIncidents,
      onSelectReport: (incident) => this.selectIncident(incident, { focus: true }),
      onFocusGlobe: (lat, lon) => {
        this.globe?.focusOn(lat, lon, 220, 1100);
      },
      onSoundClick: () => {
        this.sound.playClick();
      }
    });

    const feedEl = document.getElementById('telemetry-panel');
    this.telemetryFeed = new TelemetryFeed(feedEl, {
      onViewChange: () => this._refreshView(),
      onResetObservatory: () => this.observatory?.reset(),
      onSelectAttack: (incident) => {
        this.selectIncident(incident, { focus: true });
      },
      onSoundClick: () => {
        this.sound.playClick();
      }
    });

    const obsEl = document.getElementById('observatory-panel');
    this.observatory = new Observatory(obsEl, {
      onChange: filters => this.telemetryFeed.setObservatoryFilters(filters),
      onReset: filters => this.telemetryFeed.setObservatoryFilters(filters, { resetAll: true })
    });
    this._bindIntelligenceTabs(obsEl);
    obsEl.addEventListener('toggle', () => {
      if (obsEl.open && window.matchMedia('(max-width: 768px)').matches) this.telemetryFeed.setMobileExpanded(false);
    });
    feedEl.querySelector('.feed-mobile-toggle')?.addEventListener('click', () => {
      if (feedEl.classList.contains('mobile-feed-open')) obsEl.open = false;
    });

    this.hud = new HUDController(
      {
        totalIncidentsEl: document.getElementById('metric-total-incidents'),
        locatedRatioEl: document.getElementById('metric-located-ratio'),
        sourcesOnlineEl: document.getElementById('metric-sources-online'),
        lastSyncEl: document.getElementById('metric-last-sync'),
        locationsContainer: document.getElementById('locations-breakdown'),
        sparklineCanvas: document.getElementById('sparkline-canvas'),
        clockEl: document.getElementById('hud-clock'),
        audioBtn: document.getElementById('btn-audio'),
        rotateBtn: document.getElementById('btn-rotate'),
        resetBtn: document.getElementById('btn-reset-view'),
        feedIndicatorEl: document.getElementById('feed-status-indicator')
      },
      {
        onToggleAudio: () => this.sound.toggleMute(),
        onToggleRotate: () => this.globe?.toggleAutoRotate() || false,
        onResetView: () => this.globe?.resetView(),
        onSoundClick: () => {
          this.sound.playClick();
        }
      }
    );

    this.hud.updateAudioButton(this.sound.isMuted);
    this._bindToast();
    this._bindAudioUnlock();

    this.feedAdapter = new ReportedIncidentsAdapter({ collectorUrl: configuredCollectorUrl() });
    this.feedAdapter.on('snapshot', (payload) => this._handleSnapshot(payload));
    this.feedAdapter.on('connection', (state) => this._handleConnection(state));
    this.feedAdapter.on('direct', state => this._handleDirect(state));
    this.feedAdapter.on('collector', state => this._handleCollector(state));
    this.feedAdapter.on('request', payload => this.hud?.updateRequest?.(payload));
    this.feedAdapter.start();

    console.log('[ThreatSphere 3D] Operational. Waiting for published reports and independent intelligence feeds.');
  }

  _bindIntelligenceTabs(container) {
    const tabs = Array.from(container.querySelectorAll('.intel-tabs [role="tab"]'));
    const activate = (tab, focus = false) => {
      for (const button of tabs) {
        const selected = button === tab;
        button.setAttribute('aria-selected', String(selected));
        button.tabIndex = selected ? 0 : -1;
        const panel = document.getElementById(button.getAttribute('aria-controls'));
        if (panel) panel.hidden = !selected;
      }
      if (focus) tab.focus();
      this._renderIntelligence();
    };
    for (const tab of tabs) {
      tab.addEventListener('click', () => activate(tab));
      tab.addEventListener('keydown', event => {
        const index = tabs.indexOf(tab);
        let next;
        if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
        else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = tabs.length - 1;
        else return;
        event.preventDefault();
        activate(tabs[next], true);
      });
    }
    this._renderIntelligence();
    // Age labels must change even if a static snapshot does not.
    this.intelligenceTimer = setInterval(() => {
      if (container.open && document.visibilityState !== 'hidden') this._renderIntelligence();
    }, 60_000);
  }

  _renderIntelligence() {
    // Independent panels intentionally do not feed incident counters or markers.
    const sensor = document.getElementById('sensor-summary');
    const alerts = document.getElementById('defensive-alerts');
    try { if (sensor) renderSensorSummary(sensor, this.sensorSummary); }
    catch (error) { console.warn('Sensor summary unavailable:', error); sensor.textContent = 'Sensor activity unavailable.'; }
    try { if (alerts) renderDefensiveAlerts(alerts, this.defensiveAlerts); }
    catch (error) { console.warn('Defensive alerts unavailable:', error); alerts.textContent = 'Defensive alerts unavailable.'; }
  }

  _handleCollector(state) {
    this.collectorState = state || null;
    this.hud?.updateCollector(this.collectorState);
    if (this.snapshotConnectionState !== 'live') this._handleConnection(this.snapshotConnectionState);
  }

  _handleDirect(state, directOnly) {
    this.directFeed = state || null;
    this.hud?.updateDirect(this.directFeed, directOnly);
    if (this.snapshotConnectionState !== 'live') this._handleConnection(this.snapshotConnectionState);
  }

  _bindFooterClearance() {
    const footer = document.querySelector('.hud-footer');
    if (!footer) return;

    const apply = () => {
      const height = Math.ceil(footer.getBoundingClientRect().height);
      document.documentElement.style.setProperty('--hud-footer-height', `${height}px`);
    };

    if (typeof ResizeObserver !== 'undefined') {
      this.footerResizeObserver = new ResizeObserver(apply);
      this.footerResizeObserver.observe(footer);
    } else {
      window.addEventListener('resize', apply);
    }
    apply();
  }

  _bindAudioUnlock() {
    const unlockAudio = () => {
      this.sound.initContext();
      window.removeEventListener('pointerdown', unlockAudio);
      window.removeEventListener('keydown', unlockAudio);
    };
    window.addEventListener('pointerdown', unlockAudio, { once: true });
    window.addEventListener('keydown', unlockAudio, { once: true });
  }

  _bindToast() {
    this.toastEl = document.getElementById('live-toast');
    if (!this.toastEl) return;
    this.toastEl.addEventListener('click', () => {
      if (this.toastIncident) {
        this.selectIncident(this.toastIncident, { focus: true });
      }
      this._hideToast();
    });
  }

  _handleConnection(state) {
    this.snapshotConnectionState = state;
    this.hud?.setConnectionState(state);
    if (state === 'offline' || state === 'reconnecting') {
      window.dismissSplashScreen?.();
    }

    const banner = document.getElementById('connection-banner');
    if (!banner) return;

    if (state === 'live') {
      banner.hidden = true;
      banner.textContent = '';
      return;
    }

    banner.hidden = false;
    if (['offline','reconnecting'].includes(state) && this.collectorState?.lastSuccessAt) {
      banner.textContent = 'GitHub archive unavailable · showing the latest available collector reports and retained session data.';
      return;
    }
    if (['offline','reconnecting'].includes(state) && this.directFeed?.lastSuccessAt) {
      banner.textContent = 'Published snapshot unavailable · showing available direct publisher reports and last downloaded archive, if any.';
      return;
    }
    if (state === 'offline') {
      const isLocal = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(window.location.hostname);
      banner.textContent = isLocal
        ? 'Report data is not loading. Is the local server running? Start it with "bun run start" (or "node server.mjs"), then reload.'
        : 'Report data is not available right now. Check your internet connection, then reload this page.';
    } else if (state === 'reconnecting') {
      banner.textContent = 'Couldn\'t refresh report data. Showing last downloaded snapshot; retrying…';
    } else {
      banner.textContent = 'Loading the latest report data…';
    }
  }

  _handleStatus(payload) {
    if (!payload) return;
    this.hud?.updateSources(payload.sources || [], payload.stats || null, payload.generatedAt);
  }

  _handleSnapshot(payload) {
    if (!payload || typeof payload !== 'object') return;

    this._handleStatus(payload);
    if (payload.directFeed) this._handleDirect(payload.directFeed, payload.directOnly);
    if (payload.collectorState) this._handleCollector(payload.collectorState);
    // A direct-only update does not erase previously downloaded supplementary data.
    if (Object.hasOwn(payload, 'sensorSummary')) this.sensorSummary = payload.sensorSummary;
    if (Object.hasOwn(payload, 'defensiveAlerts')) this.defensiveAlerts = payload.defensiveAlerts;
    this._renderIntelligence();

    if (payload.loading) {
      this.hud?.setLoading(true);
      return;
    }

    window.dismissSplashScreen?.();

    const incoming = Array.isArray(payload.incidents)
      ? payload.incidents.filter((incident) => incident && typeof incident.id === 'string')
      : [];

    const isFirstBaseline = !this.hasBaseline;
    const previousSnapshotTime = this.lastSnapshotTime;
    const now = Date.now();
    const validSnapshotTime = typeof payload.generatedAt === 'string' ? Date.parse(payload.generatedAt) : NaN;
    const hasStaticTime = Number.isFinite(validSnapshotTime);
    if (!hasStaticTime && !payload.directFeed && !payload.collectorState) return;
    if (hasStaticTime && previousSnapshotTime !== null && validSnapshotTime < previousSnapshotTime) return;
    const directNewIds = new Set(Array.isArray(payload.directNewIds) ? payload.directNewIds : []);
    const collectorNewIds = new Set(Array.isArray(payload.collectorNewIds) ? payload.collectorNewIds : []);
    const archiveAdvanced = hasStaticTime && previousSnapshotTime !== null && validSnapshotTime > previousSnapshotTime;
    const arrivedSinceLastSnapshot = isFirstBaseline ? [] : incoming.filter(incident => {
      const published = publishedTime(incident);
      if (this.seenIds.has(incident.id) || published === null || published > now) return false;
      // The first browser-direct batch may contain old reports, not new attacks.
      // A publisher-only change may pulse only after the adapter's next successful check.
      return directNewIds.has(incident.id) || collectorNewIds.has(incident.id) || (archiveAdvanced && published >= previousSnapshotTime &&
        !['browser-direct','remote-collector'].includes(incident.source?.retrieval));
    });
    // A correction or a returning historical record is not a new incident.
    for (const incident of incoming) this.seenIds.add(incident.id);
    while (this.seenIds.size > 12000) this.seenIds.delete(this.seenIds.values().next().value);
    this.hasBaseline = true;
    if (hasStaticTime) this.lastSnapshotTime = validSnapshotTime;
    this.currentIncidents = incoming;

    this.hud?.setLoading(false);
    this.telemetryFeed?.setIncidents(incoming);
    const visible = this._refreshView({ animateLatest: 0 });
    if (!isFirstBaseline && !this.telemetryFeed?.isPaused && arrivedSinceLastSnapshot.length > 0) {
      const visibleIds = new Set(visible.map(incident => incident.id));
      for (const incident of arrivedSinceLastSnapshot.filter(i=>visibleIds.has(i.id)).sort((a,b)=>publishedTime(a)-publishedTime(b))) {
        const plotted = this.markers?.triggerPulse(incident.id) || false;
        this._announceNewReport(incident, plotted);
      }
    }
  }

  _refreshView({ animateLatest = 0 } = {}) {
    const retained = this.telemetryFeed?.incidents || [];
    const filtered = this.telemetryFeed?.getFilteredIncidents() || [];
    if (!filtered.some(i=>i.id === this.selectedIncidentId)) this.selectedIncidentId = null;
    this.hud?.setIncidents(filtered);
    const coverage = this.markers?.syncSnapshot(filtered, { animateLatest, selectedIncidentId: this.selectedIncidentId });
    if (this.observatory) {
      this.observatory.setDataset(retained);
      this.observatory.render(filtered, retained.length, coverage);
    }
    return filtered;
  }

  _announceNewReport(incident, plotted) {
    this.sound.playLaunch();
    if (incident.kindGroup === 'RANSOMWARE') {
      this.sound.playAlert();
    }
    this._showToast(incident, plotted);
  }

  _showToast(incident, plotted) {
    if (!this.toastEl) return;

    this.toastIncident = incident;
    const meta = typeMeta(incident);
    const title = incident.title || incident.headline || 'New report';
    const location = locationLabel(incident);
    const kicker = plotted
      ? 'NEW REPORT ON GLOBE'
      : incident.location ? 'NEW REPORT RECEIVED' : 'NEW REPORT · LOCATION NOT STATED';
    const translationNote = translationLabel(incident);

    this.toastEl.innerHTML = `
      <span class="toast-kicker ${meta.badgeClass}">${escapeHtml(kicker)}</span>
      <span class="toast-title">${escapeHtml(title)}</span>
      <span class="toast-meta">${escapeHtml(incident.typeLabel || meta.label)} · ${escapeHtml(location)} · ${escapeHtml(incident.source?.name || 'Public source')}${translationNote ? ` · ${escapeHtml(translationNote.toUpperCase())}` : ''}</span>
    `;
    this.toastEl.hidden = false;
    this.toastEl.classList.remove('show');
    // Restart the slide-in animation for each report.
    void this.toastEl.offsetWidth;
    this.toastEl.classList.add('show');

    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this._hideToast(), 6500);
  }

  _hideToast() {
    clearTimeout(this.toastTimer);
    if (!this.toastEl) return;
    this.toastEl.classList.remove('show');
    this.toastEl.hidden = true;
  }

  selectIncident(incident, { focus = true } = {}) {
    if (!incident) return;

    this.sound.playClick();
    this.selectedIncidentId = incident.id;
    this.telemetryFeed?.revealIncident(incident);
    this.markers?.selectIncident(incident.id);
    if (focus && incident.location && this.globe && Number.isFinite(incident.location.lat) && Number.isFinite(incident.location.lon)) {
      this.globe.focusOn(incident.location.lat, incident.location.lon, 220, 1100);
    }
    if (this.observatory?.container) this.observatory.container.open = false;
    this.dossierDrawer?.open(incident);
  }

  _showFatalError(container, error) {
    console.error('[ThreatSphere 3D] Globe initialization failed:', error);
    if (!container) return;
    container.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'fatal-error';
    const heading = document.createElement('h2');
    heading.textContent = 'WEBGL UNAVAILABLE';
    const message = document.createElement('p');
    message.textContent = 'The 3D globe needs WebGL. The incident feed, report details and observatory remain available. Enable hardware acceleration or try another current browser to see the map.';
    box.append(heading, message);
    container.appendChild(box);
    container.classList.add('globe-unavailable');
  }
}

function bootstrapApp() {
  if (!window.threatSphere) {
    window.threatSphere = new ThreatSphereApp();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrapApp);
} else {
  bootstrapApp();
}
