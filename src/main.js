/**
 * ThreatSphere 3D - Main Application Coordinator
 * Connects the globe, reported-incident feed, dossier, and HUD to the local
 * tracker server. New reports are pushed through Server-Sent Events.
 */

import { CyberGlobe } from './core/Globe.js';
import { IncidentMarkers } from './core/IncidentMarkers.js';
import { SoundFX } from './audio/SoundFX.js';
import { ReportedIncidentsAdapter } from './telemetry/ReportedFeed.js';
import { TelemetryFeed } from './ui/TelemetryFeed.js';
import { DossierDrawer } from './ui/DossierDrawer.js';
import { HUDController } from './ui/HUD.js';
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
      return;
    }

    this.markers = new IncidentMarkers(this.globe, {
      onSelectAttack: (incident) => {
        this.selectIncident(incident, { focus: false });
      }
    });

    const drawerEl = document.getElementById('dossier-drawer');
    this.dossierDrawer = new DossierDrawer(drawerEl, {
      onFocusGlobe: (lat, lon) => {
        this.globe.focusOn(lat, lon, 220, 1100);
      },
      onSoundClick: () => {
        this.sound.playClick();
      }
    });

    const feedEl = document.getElementById('telemetry-panel');
    this.telemetryFeed = new TelemetryFeed(feedEl, {
      onSelectAttack: (incident) => {
        this.selectIncident(incident, { focus: true });
      },
      onSoundClick: () => {
        this.sound.playClick();
      }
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
        onToggleRotate: () => this.globe.toggleAutoRotate(),
        onResetView: () => this.globe.resetView(),
        onSoundClick: () => {
          this.sound.playClick();
        }
      }
    );

    this.hud.updateAudioButton(this.sound.isMuted);
    this._bindToast();
    this._bindAudioUnlock();

    this.feedAdapter = new ReportedIncidentsAdapter();
    this.feedAdapter.on('snapshot', (payload) => this._handleSnapshot(payload));
    this.feedAdapter.on('incident', (incident) => this._handleLiveIncident(incident));
    this.feedAdapter.on('status', (payload) => this._handleStatus(payload));
    this.feedAdapter.on('connection', (state) => this._handleConnection(state));
    this.feedAdapter.start();

    console.log('[ThreatSphere 3D] Operational. Waiting for reported incidents.');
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
    if (state === 'offline') {
      banner.textContent = 'Tracker server is not running. Start it with "bun run start" (or "node server.mjs"), then open http://127.0.0.1:8090';
    } else if (state === 'reconnecting') {
      banner.textContent = 'Connection to the tracker server was lost. Reconnecting…';
    } else {
      banner.textContent = 'Connecting to the tracker server…';
    }
  }

  _handleStatus(payload) {
    if (!payload) return;
    this.hud?.updateSources(payload.sources || [], payload.stats || null, payload.generatedAt);
  }

  _handleSnapshot(payload) {
    if (!payload || typeof payload !== 'object') return;

    this._handleStatus(payload);

    if (payload.loading) {
      this.hud?.setLoading(true);
      return;
    }

    window.dismissSplashScreen?.();

    const incoming = Array.isArray(payload.incidents)
      ? payload.incidents.filter((incident) => incident && typeof incident.id === 'string')
      : [];

    const isFirstBaseline = !this.hasBaseline;
    const previousIds = new Set(this.seenIds);
    const arrivedWhileDisconnected = isFirstBaseline
      ? []
      : incoming.filter((incident) => !previousIds.has(incident.id));

    this.seenIds = new Set(incoming.map((incident) => incident.id));
    this.hasBaseline = true;

    this.hud?.setLoading(false);
    this.hud?.setIncidents(incoming);
    this.telemetryFeed?.setIncidents(incoming);
    this.markers?.syncSnapshot(incoming, { animateLatest: isFirstBaseline ? 4 : 0 });

    if (!isFirstBaseline && arrivedWhileDisconnected.length > 0) {
      arrivedWhileDisconnected.sort((a, b) => new Date(a.reportedAt) - new Date(b.reportedAt));
      for (const incident of arrivedWhileDisconnected) {
        this.markers?.triggerPulse(incident.id);
        this._announceNewReport(incident);
      }
    }
  }

  _handleLiveIncident(incident) {
    if (!incident || typeof incident.id !== 'string') return;
    if (this.seenIds.has(incident.id)) return;

    this.seenIds.add(incident.id);

    this.telemetryFeed?.pushIncident(incident);
    this.hud?.recordIncident(incident);
    this.markers?.addIncident(incident, { animate: true });
    this._announceNewReport(incident);
  }

  _announceNewReport(incident) {
    this.sound.playLaunch();
    if (incident.kindGroup === 'RANSOMWARE') {
      this.sound.playAlert();
    }
    this._showToast(incident);
  }

  _showToast(incident) {
    if (!this.toastEl) return;

    this.toastIncident = incident;
    const meta = typeMeta(incident);
    const title = incident.title || incident.headline || 'New report';
    const location = locationLabel(incident);
    const kicker = incident.location
      ? 'NEW REPORT ON GLOBE'
      : 'NEW REPORT · LOCATION NOT STATED';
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
    this.telemetryFeed?.revealIncident(incident);
    this.markers?.selectIncident(incident.id);

    if (focus && incident.location && this.globe) {
      this.globe.focusOn(incident.location.lat, incident.location.lon, 220, 1100);
    }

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
    message.textContent = 'ThreatSphere 3D needs WebGL to draw the globe. Enable hardware acceleration or open the app in a current browser.';
    box.append(heading, message);
    container.appendChild(box);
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
