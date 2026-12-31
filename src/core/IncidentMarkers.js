/**
 * ThreatSphere 3D - Reported Incident Markers
 *
 * Draws one pulsing beacon per reported location. Reports that share the same
 * coordinates (for example, many country-level U.S. reports at the country
 * land anchor) are grouped into one counted cluster. New reports get a beam pop
 * and expanding shockwave. There are no invented attack origin arcs: a marker
 * represents a country supported by the public report, not an exact incident location.
 */

import * as THREE from 'three';
import { GLOBE_RADIUS, latLonToVector3 } from './Coordinates.js?v=27';
import { INCIDENT_TYPES } from '../config.js';
import {
  escapeHtml,
  formatRelativeTime,
  formatShortUTC,
  locationLabel,
  translationInfo,
  translationLabel,
  typeMeta
} from '../ui/format.js';
import { getTooltipBounds } from '../ui/HUD.js?v=27';
import { isOfficialDisclosure, officialDateLabel } from '../ui/Disclosure.js?v=27';
import { isCanonicalMapLocation } from '../ui/LiveWatch.js?v=27';

const MAX_SNAPSHOT_MARKERS = 55;
const MAX_MARKERS = 90;
const MARKER_MAX_AGE_SECONDS = 24 * 60 * 60;
const BEAM_BASE_Y = 0.9;
const NORMAL_BEAM_HEIGHT = 9;
const SELECTED_BEAM_HEIGHT = 14;
const LOCATION_KEY_DECIMALS = 2;

function hasUsableLocation(incident) {
  return isCanonicalMapLocation(incident?.location);
}

function locationKey(incident) {
  const { lat, lon } = incident.location;
  return `${Number(lat).toFixed(LOCATION_KEY_DECIMALS)},${Number(lon).toFixed(LOCATION_KEY_DECIMALS)}`;
}

function timeValue(incident) {
  const reported = typeof incident?.reportedAt === 'string' ? Date.parse(incident.reportedAt) : NaN;
  return Number.isFinite(reported) ? reported : -Infinity;
}

function sortNewestFirst(incidents) {
  return [...incidents].sort((a, b) => timeValue(b) - timeValue(a));
}

export class IncidentMarkers {
  /**
   * @param {CyberGlobe} globe
   * @param {object} options
   */
  constructor(globe, options = {}) {
    this.globe = globe;
    this.scene = globe.scene;
    this.camera = globe.camera;
    this.container = globe.container;

    this.onSelectAttack = options.onSelectAttack || (() => {});

    this.markersGroup = new THREE.Group();
    this.effectsGroup = new THREE.Group();
    this.scene.add(this.markersGroup);
    this.scene.add(this.effectsGroup);

    /** @type {Map<string, object>} Keyed by rounded coordinates. */
    this.markers = new Map();
    this.effects = [];
    this.selectedIncidentId = null;
    this.hoveredIncident = null;
    this.hoveredMarkerKey = null;

    this.raycaster = new THREE.Raycaster();
    this.mouse = new THREE.Vector2();
    this.pointerDown = null;
    this.motionPreference = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
    this._worldPos = new THREE.Vector3();
    this._normal = new THREE.Vector3();
    this._toCamera = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0);
    this._forward = new THREE.Vector3(0, 0, 1);

    this._initSharedGeometry();
    this._initTooltip();
    this._initRaycasting();

    this.globe.registerAnimation((delta) => this.update(delta));
  }

  _initSharedGeometry() {
    this.geometries = {
      core: new THREE.SphereGeometry(1.15, 14, 14),
      ring: new THREE.RingGeometry(1.8, 2.8, 32),
      beam: new THREE.CylinderGeometry(0.14, 0.22, 1, 8, 1, false),
      tip: new THREE.SphereGeometry(0.62, 12, 12),
      hit: new THREE.SphereGeometry(4.2, 8, 8),
      shock: new THREE.RingGeometry(0.7, 1.6, 36)
    };
  }

  _initTooltip() {
    this.tooltip = document.createElement('div');
    this.tooltip.className = 'globe-tooltip';
    this.tooltip.style.display = 'none';
    const overlayRoot = this.container.closest('.app-container') || document.body;
    overlayRoot.appendChild(this.tooltip);
  }

  _initRaycasting() {
    const dom = this.globe.renderer.domElement;

    dom.addEventListener('pointermove', (event) => {
      const hit = this._hitMarkerAt(event.clientX,event.clientY,dom);
      if (hit) {
        this.hoveredMarkerKey = hit.key;
        this.hoveredIncident = hit.incident;
        dom.style.cursor = 'pointer';
        this._showTooltip(hit.incident, hit.incidents.length, event.clientX, event.clientY);
        if (this.globe.cityTooltip) {
          this.globe.cityTooltip.style.display = 'none';
          this.globe.hoveredCity = null;
        }
      } else {
        this.hoveredMarkerKey = null;
        this.hoveredIncident = null;
        dom.style.cursor = 'default';
        this._hideTooltip();
      }
    });

    dom.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      this.pointerDown = { x: event.clientX, y: event.clientY };
    });

    dom.addEventListener('pointerup', (event) => {
      if (event.button !== 0 || !this.pointerDown) return;
      const distance = Math.hypot(event.clientX - this.pointerDown.x, event.clientY - this.pointerDown.y);
      this.pointerDown = null;
      if (distance > 6) return;

      const data = this._hitMarkerAt(event.clientX, event.clientY, dom);
      const incident = data?.incident;
      if (!incident) return;

      this.hoveredMarkerKey = null;
      this.hoveredIncident = null;
      dom.style.cursor = 'default';
      this._hideTooltip();
      this.selectIncident(incident.id);
      this.onSelectAttack(incident);
    });

    dom.addEventListener('pointerleave', () => {
      this.pointerDown = null;
      this.hoveredMarkerKey = null;
      this.hoveredIncident = null;
      this._hideTooltip();
    });
  }

  _hitMarkerAt(clientX, clientY, dom) {
      const rect = dom.getBoundingClientRect();
      this.mouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      this.mouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;

      this.raycaster.setFromCamera(this.mouse, this.camera);
      const intersects = this.raycaster.intersectObjects(this.markersGroup.children, true);


      for (const intersection of intersects) {
        let object = intersection.object;
        while (object && !object.userData.markerKey) object = object.parent;
        if (!object) continue;

        const data = this.markers.get(object.userData.markerKey);
        if (!data) continue;

        data.group.getWorldPosition(this._worldPos);
        this._normal.copy(this._worldPos).normalize();
        this._toCamera.copy(this.camera.position).sub(this._worldPos).normalize();
        if (this._normal.dot(this._toCamera) <= 0.04) continue;

        return data;
      }

      return null;
  }

  _showTooltip(incident, clusterCount, clientX, clientY) {
    const meta = typeMeta(incident);
    const title = incident.title || incident.headline || 'Untitled report';
    const location = locationLabel(incident);
    const sourceName = incident.source?.name || 'Public source';
    const statusLabel = isOfficialDisclosure(incident) ? 'REGULATOR NOTICE' : incident.typeLabel || meta.label;
    const tInfo = translationInfo(incident);
    const translationNote = translationLabel(incident);
    const translationLine = translationNote
      ? `${translationNote}${tInfo.translated && !tInfo.partial ? ' · machine translation' : ''}`
      : '';
    const translationTooltip = translationLine
      ? `<div class="tooltip-vector">${escapeHtml(translationLine)}</div>`
      : '';
    const clusterNote = clusterCount > 1
      ? `<div class="tooltip-more">${clusterCount} reports at these coordinates · click newest; country filter in Observatory</div>`
      : '';

    this.tooltip.innerHTML = `
      <div class="tooltip-header">
        <span class="tooltip-badge ${meta.badgeClass}">${escapeHtml(statusLabel)}</span>
        <span class="tooltip-id">${escapeHtml(sourceName)}</span>
      </div>
      <div class="tooltip-target">${escapeHtml(title)}</div>
      <div class="tooltip-actor">${escapeHtml(location)} · country map anchor</div>
      <div class="tooltip-vector">${isOfficialDisclosure(incident) ? escapeHtml(officialDateLabel(incident)) : `Reported ${escapeHtml(formatRelativeTime(incident.reportedAt))} · ${escapeHtml(formatShortUTC(incident.reportedAt))}`}</div>
      ${translationTooltip}
      ${clusterNote}
    `;
    this.tooltip.style.display = 'block';

    const tooltipWidth = this.tooltip.offsetWidth;
    const tooltipHeight = this.tooltip.offsetHeight;
    const bounds = getTooltipBounds(tooltipWidth, tooltipHeight);
    let left = clientX + 16;
    let top = clientY + 12;
    if (left + tooltipWidth > window.innerWidth - 8) {
      left = clientX - 16 - tooltipWidth;
    }
    left = Math.max(bounds.minLeft, Math.min(left, bounds.maxLeft));
    top = Math.max(bounds.minTop, Math.min(top, bounds.maxTop));
    this.tooltip.style.left = `${left}px`;
    this.tooltip.style.top = `${top}px`;
  }

  _hideTooltip() {
    if (this.tooltip) this.tooltip.style.display = 'none';
  }

  _setBeamHeight(data, height) {
    data.beam.scale.y = height;
    data.beam.position.y = BEAM_BASE_Y + height / 2;
    data.tip.position.y = BEAM_BASE_Y + height;
  }

  _createCluster(key, incidents, { animate = false } = {}) {
    const sorted = sortNewestFirst(incidents);
    const incident = sorted[0];
    if (!incident || !hasUsableLocation(incident)) return null;

    const location = incident.location;
    const position = latLonToVector3(location.lat, location.lon, GLOBE_RADIUS + 0.5);
    const normal = position.clone().normalize();
    const meta = INCIDENT_TYPES[incident.kindGroup] || INCIDENT_TYPES.CYBERATTACK;

    const group = new THREE.Group();
    group.position.copy(position);
    group.quaternion.setFromUnitVectors(this._up, normal);
    group.userData.markerKey = key;
    group.userData.incident = incident;

    const coreMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.98
    });
    const core = new THREE.Mesh(this.geometries.core, coreMaterial);
    core.position.y = BEAM_BASE_Y;
    group.add(core);

    const ringMaterial = new THREE.MeshBasicMaterial({
      color: meta.colorHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const ring = new THREE.Mesh(this.geometries.ring, ringMaterial);
    ring.position.y = 0.25;
    ring.rotation.x = Math.PI / 2;
    group.add(ring);

    const beamMaterial = new THREE.MeshBasicMaterial({
      color: meta.colorHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const beam = new THREE.Mesh(this.geometries.beam, beamMaterial);
    group.add(beam);

    const tipMaterial = new THREE.MeshBasicMaterial({
      color: meta.colorHex,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const tip = new THREE.Mesh(this.geometries.tip, tipMaterial);
    group.add(tip);

    // Invisible, larger sphere so the marker is easy to hover and click.
    const hitMaterial = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false
    });
    const hit = new THREE.Mesh(this.geometries.hit, hitMaterial);
    hit.position.y = 2.6;
    group.add(hit);

    const initialHeight = animate ? 0.5 : NORMAL_BEAM_HEIGHT;
    const data = {
      key,
      incidents: sorted,
      incident,
      group,
      core,
      ring,
      beam,
      tip,
      hit,
      materials: {
        core: coreMaterial,
        ring: ringMaterial,
        beam: beamMaterial,
        tip: tipMaterial,
        hit: hitMaterial
      },
      colorHex: meta.colorHex,
      age: 0,
      createdAt: performance.now(),
      maxAge: MARKER_MAX_AGE_SECONDS,
      currentHeight: initialHeight,
      targetHeight: NORMAL_BEAM_HEIGHT,
      spawnElapsed: animate ? 0 : 1,
      spawnDuration: 0.6,
      flash: animate ? 1 : 0,
      recentUntil: 0,
      pulseOffset: Math.random() * Math.PI * 2,
      selected: false
    };

    this._setBeamHeight(data, initialHeight);
    this.markers.set(key, data);
    this.markersGroup.add(group);

    if (animate) {
      this._spawnShockwave(position, meta.colorHex, 0, 0.9, 5.2, 1.5);
      this._spawnShockwave(position, 0xffffff, 0.12, 0.7, 4.2, 1.3);
    }

    return data;
  }

  _updateClusterData(data, incidents) {
    const sorted = sortNewestFirst(incidents);
    const newest = sorted[0];
    if (!newest) return;

    data.incidents = sorted;
    data.incident = newest;
    data.group.userData.incident = newest;

    const meta = INCIDENT_TYPES[newest.kindGroup] || INCIDENT_TYPES.CYBERATTACK;
    if (data.colorHex !== meta.colorHex) {
      data.colorHex = meta.colorHex;
      this._applySelectionStyle(data, this._markerIsSelected(data));
    }
  }

  _findMarkerByIncident(incidentId) {
    for (const data of this.markers.values()) {
      if (data.incidents.some((incident) => incident.id === incidentId)) return data;
    }
    return null;
  }

  _markerIsSelected(data) {
    if (!this.selectedIncidentId) return false;
    return data.incidents.some((incident) => incident.id === this.selectedIncidentId);
  }

  _spawnShockwave(position, colorHex, delay = 0, startScale = 1, maxScale = 5, duration = 1.4) {
    const normal = position.clone().normalize();
    const material = new THREE.MeshBasicMaterial({
      color: colorHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(this.geometries.shock, material);
    mesh.position.copy(position).addScaledVector(normal, 0.55);
    mesh.quaternion.setFromUnitVectors(this._forward, normal);
    mesh.scale.setScalar(startScale);
    mesh.visible = false;
    this.effectsGroup.add(mesh);

    this.effects.push({
      mesh,
      material,
      elapsed: 0,
      delay,
      startScale,
      maxScale,
      duration
    });
  }

  /**
   * Replaces the marker set with the latest located snapshot.
   * Reports at the same coordinates are grouped into one cluster marker.
   */
  syncSnapshot(incidents, { animateLatest = 0, selectedIncidentId = this.selectedIncidentId } = {}) {
    const located = (Array.isArray(incidents) ? incidents : [])
      .filter(hasUsableLocation)
      .sort((a, b) => timeValue(b) - timeValue(a));

    const grouped = new Map();
    for (const incident of located) {
      const key = locationKey(incident);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(incident);
    }

    this.selectedIncidentId = located.some(incident => incident.id === selectedIncidentId) ? selectedIncidentId : null;
    const entries = [...grouped.entries()];
    // Explicit selection of an older report has priority, but never exceeds cap.
    const selectedIndex = entries.findIndex(([,items]) => items.some(item=>item.id === this.selectedIncidentId));
    if (selectedIndex >= MAX_SNAPSHOT_MARKERS) entries.unshift(...entries.splice(selectedIndex,1));
    const targetClusters = entries.slice(0, MAX_SNAPSHOT_MARKERS);
    const targetKeys = new Set(targetClusters.map(([key]) => key));
    const selected = this.selectedIncidentId;
    for (const key of [...this.markers.keys()]) {
      if (!targetKeys.has(key)) this._removeMarker(key);
    }
    this.selectedIncidentId = selected;
    this._hideTooltip();

    const animateIds = new Set(located.slice(0, Math.max(0, animateLatest)).map((incident) => incident.id));
    for (const [key, clusterIncidents] of targetClusters) {
      const existing = this.markers.get(key);
      if (existing) {
        this._updateClusterData(existing, clusterIncidents);
        this._applySelectionStyle(existing, this._markerIsSelected(existing));
        continue;
      }
      this._createCluster(key, clusterIncidents, {
        animate: clusterIncidents.some((incident) => animateIds.has(incident.id))
      });
    }

    this._enforceMarkerLimit();
    this.selectIncident(this.selectedIncidentId);
    return {
      totalClusters: grouped.size,
      displayedClusters: this.markers.size,
      locatedReports: located.length,
      plottedReports: [...this.markers.values()].reduce((total, marker) => total + marker.incidents.length, 0)
    };
  }

  /**
   * Adds one newly reported incident to its location cluster.
   * Returns true when a new location marker was created.
   */
  addIncident(incident, { animate = true } = {}) {
    if (!hasUsableLocation(incident)) return false;
    const key = locationKey(incident);
    const existing = this.markers.get(key);

    if (existing) {
      if (!existing.incidents.some((item) => item.id === incident.id)) {
        existing.age = 0;
        this._updateClusterData(existing, [...existing.incidents, incident]);
        if (animate) this.triggerPulse(incident.id);
      }
      return false;
    }

    const marker = this._createCluster(key, [incident], { animate });
    if (!marker) return false;
    this._enforceMarkerLimit();
    return true;
  }

  triggerPulse(incidentId) {
    const data = this._findMarkerByIncident(incidentId);
    if (!data) return false;
    // A longer-lived halo makes a genuine newly received report easier to spot.
    // The timer is set only by triggerPulse, never by the routine render loop.
    data.recentUntil = performance.now() + 12_000;
    if (this.motionPreference?.matches) return true;

    const worldPosition = new THREE.Vector3();
    data.group.getWorldPosition(worldPosition);
    this._spawnShockwave(worldPosition, data.colorHex, 0, 0.9, 5.2, 1.5);
    this._spawnShockwave(worldPosition, 0xffffff, 0.12, 0.7, 4.2, 1.3);
    data.spawnElapsed = 0;
    data.flash = 1;
    data.age = 0;
    return true;
  }

  _enforceMarkerLimit() {
    if (this.markers.size <= MAX_MARKERS) return;
    const oldest = [...this.markers.entries()]
      .filter(([, data]) => !this._markerIsSelected(data))
      .sort((a, b) => a[1].createdAt - b[1].createdAt);

    while (this.markers.size > MAX_MARKERS && oldest.length > 0) {
      const [key] = oldest.shift();
      this._removeMarker(key);
    }
  }

  _applySelectionStyle(data, selected) {
    data.selected = selected;
    data.targetHeight = selected ? SELECTED_BEAM_HEIGHT : NORMAL_BEAM_HEIGHT;

    const ringColor = selected ? 0xffffff : data.colorHex;
    const beamColor = selected ? 0xffffff : data.colorHex;
    data.materials.ring.color.setHex(ringColor);
    data.materials.beam.color.setHex(beamColor);
    data.materials.tip.color.setHex(beamColor);
    data.materials.ring.opacity = selected ? 1 : 0.9;
    data.materials.beam.opacity = selected ? 0.95 : 0.5;
  }

  selectIncident(incidentId) {
    this.selectedIncidentId = incidentId;
    this.markers.forEach((data) => {
      this._applySelectionStyle(data, this._markerIsSelected(data));
    });
  }

  update(delta) {
    const dt = Math.min(Math.max(delta, 0), 0.1);
    const toRemove = [];
    const now = performance.now();
    const reducedMotion = this.motionPreference?.matches;

    this.markers.forEach((data, key) => {
      data.age += dt;

      if (data.spawnElapsed < data.spawnDuration) {
        data.spawnElapsed = Math.min(data.spawnDuration, data.spawnElapsed + dt);
        const progress = data.spawnElapsed / data.spawnDuration;
        const ease = 1 - Math.pow(1 - progress, 3);
        data.currentHeight = 0.5 + (data.targetHeight - 0.5) * ease;
      } else {
        data.currentHeight += (data.targetHeight - data.currentHeight) * Math.min(1, dt * 8);
      }
      this._setBeamHeight(data, data.currentHeight);

      const recent = data.recentUntil > now;
      const baseScale = data.selected ? 1.55 : recent ? 1.65 : 1.0;
      const pulse = baseScale + (reducedMotion ? 0 : Math.sin(data.age * 3.2 + data.pulseOffset) * (data.selected ? 0.1 : 0.15));
      data.ring.scale.setScalar(pulse);

      if (data.flash > 0) {
        data.flash = Math.max(0, data.flash - dt * 2.1);
        const scale = 1 + data.flash * 1.9;
        data.core.scale.setScalar(scale);
      } else {
        data.core.scale.setScalar(1);
      }

      data.materials.beam.opacity = Math.min(1, (data.selected || recent ? 0.9 : 0.5) + (reducedMotion ? 0 : Math.sin(data.age * 4 + data.pulseOffset) * 0.12));
      data.materials.ring.opacity = data.selected || recent ? 1 : 0.78 + (reducedMotion ? 0 : Math.sin(data.age * 3 + data.pulseOffset) * 0.12);

      if (data.age > data.maxAge && !this._markerIsSelected(data)) {
        toRemove.push(key);
      }
    });

    for (const key of toRemove) this._removeMarker(key);

    for (let i = this.effects.length - 1; i >= 0; i--) {
      const effect = this.effects[i];
      effect.elapsed += dt;
      if (effect.elapsed < effect.delay) continue;
      effect.mesh.visible = true;

      const progress = Math.min(1, (effect.elapsed - effect.delay) / effect.duration);
      const ease = 1 - Math.pow(1 - progress, 2);
      const scale = effect.startScale + (effect.maxScale - effect.startScale) * ease;
      effect.mesh.scale.setScalar(scale);
      effect.material.opacity = Math.max(0, 0.9 * (1 - progress));

      if (progress >= 1) {
        this.effectsGroup.remove(effect.mesh);
        effect.material.dispose();
        this.effects.splice(i, 1);
      }
    }
  }

  _removeMarker(key) {
    const data = this.markers.get(key);
    if (!data) return;

    this.markersGroup.remove(data.group);
    for (const material of Object.values(data.materials)) {
      material.dispose();
    }
    this.markers.delete(key);

    if (this._markerIsSelected(data)) this.selectedIncidentId = null;
    if (this.hoveredMarkerKey === key) {
      this.hoveredMarkerKey = null;
      this.hoveredIncident = null;
      this._hideTooltip();
    }
  }

  clear() {
    for (const key of [...this.markers.keys()]) this._removeMarker(key);
    for (const effect of this.effects) {
      this.effectsGroup.remove(effect.mesh);
      effect.material.dispose();
    }
    this.effects = [];
    this.selectedIncidentId = null;
    this.hoveredIncident = null;
    this.hoveredMarkerKey = null;
  }
}
