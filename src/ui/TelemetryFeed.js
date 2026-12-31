/**
 * ThreatSphere 3D - Reported Incident Feed
 * Newest reports first, type filters, search, pause buffer, and safe rendering.
 */

import {
  escapeHtml,
  formatRelativeTime,
  formatShortUTC,
  formatUTCDateTime,
  locationLabel,
  translationInfo,
  translationLabel,
  typeMeta
} from './format.js';
import { FILTER_DEFAULTS, coordinateKey, matchesObservatory, publishedTime } from './Observatory.js?v=27';
import { isOfficialDisclosure, submissionDay } from './Disclosure.js?v=27';

const MAX_RENDERED_ITEMS = 80;

export class TelemetryFeed {
  /**
   * @param {HTMLElement} feedContainer
   * @param {object} callbacks
   */
  constructor(feedContainer, callbacks = {}) {
    this.container = feedContainer;
    this.listElement = feedContainer.querySelector('.feed-list');
    this.searchInput = feedContainer.querySelector('.feed-search-input');
    this.filterGroup = feedContainer.querySelector('.filter-group');
    this.pauseBtn = feedContainer.querySelector('.feed-pause-btn');
    this.coverageEl = feedContainer.querySelector('.feed-coverage');
    this.prevPage = feedContainer.querySelector('.feed-page-prev');
    this.nextPage = feedContainer.querySelector('.feed-page-next');
    this.pageNumber = feedContainer.querySelector('.feed-page-number');
    this.mobileToggle = feedContainer.querySelector('.feed-mobile-toggle');
    this.clusterButton = feedContainer.querySelector('.feed-cluster-btn');
    this.onViewChange = callbacks.onViewChange || (() => {});
    this.onResetObservatory = callbacks.onResetObservatory || (() => {});

    this.onSelectAttack = callbacks.onSelectAttack || (() => {});
    this.onSoundClick = callbacks.onSoundClick || (() => {});

    this.incidents = [];
    this.pendingIncidents = null;
    this.observatoryFilters = { ...FILTER_DEFAULTS };
    this.currentPage = 0;
    this.clusterCandidate = null;
    this.clusterFilter = null;
    this.lastRenderSignature = null;
    this.selectedIncidentId = null;
    this.activeFilter = 'ALL';
    this.searchQuery = '';
    this.isPaused = false;
    this.pendingCount = 0;
    this.autoScroll = true;

    this._initListeners();
    this._startClockRefresh();
  }

  _initListeners() {
    if (this.searchInput) {
      this.searchInput.addEventListener('input', (event) => {
        this.searchQuery = event.target.value.toLowerCase().trim();
        this._filtersChanged();
      });
    }

    if (this.filterGroup) {
      this.filterGroup.addEventListener('click', (event) => {
        const button = event.target.closest('.filter-chip');
        if (!button) return;

        this.onSoundClick();
        for (const chip of this.filterGroup.querySelectorAll('.filter-chip')) {
          chip.classList.toggle('active', chip === button);
          chip.setAttribute('aria-pressed', String(chip === button));
        }
        this.activeFilter = button.dataset.filter || 'ALL';
        this._filtersChanged();
      });
    }

    if (this.pauseBtn) {
      this.pauseBtn.addEventListener('click', () => {
        this.onSoundClick();
        this.isPaused = !this.isPaused;
        if (!this.isPaused) {
          if (this.pendingIncidents) this.incidents = this.pendingIncidents;
          this.pendingIncidents = null;
          this.pendingCount = 0;
          this.autoScroll = true;
          this._renderFilteredList({ resetScroll: true });
          this.onViewChange();
          if (this.listElement) this.listElement.scrollTop = 0;
        }
        this._updatePauseButton();
      });
    }

    this.clusterButton?.addEventListener('click', () => {
      this.clusterFilter = this.clusterFilter ? null : this.clusterCandidate;
      this._filtersChanged();
    });
    this.prevPage?.addEventListener('click', () => this._changePage(-1));
    this.nextPage?.addEventListener('click', () => this._changePage(1));
    this.mobileToggle?.addEventListener('click', () => this.setMobileExpanded(!this.container.classList.contains('mobile-feed-open')));
    for (const chip of this.filterGroup?.querySelectorAll('.filter-chip') || []) chip.setAttribute('aria-pressed', String(chip.dataset.filter === this.activeFilter));
    if (this.listElement) {
      this.listElement.addEventListener('scroll', () => {
        this.autoScroll = this.listElement.scrollTop < 40;
      });
    }
  }

  _startClockRefresh() {
    setInterval(() => {
      if (!this.listElement) return;
      const now = Date.now();
      for (const el of this.listElement.querySelectorAll('.feed-time[data-timestamp]')) {
        el.textContent = formatRelativeTime(el.dataset.timestamp, now);
      }
    }, 30_000);
  }

  _updatePauseButton() {
    if (!this.pauseBtn) return;
    if (this.isPaused) {
      const pending = this.pendingCount > 0 ? ` (${this.pendingCount} NEW)` : '';
      this.pauseBtn.innerHTML = `<span class="icon">▶</span> RESUME${pending}`;
      this.pauseBtn.classList.add('paused');
    } else {
      this.pauseBtn.innerHTML = '<span class="icon">⏸</span> PAUSE FEED';
      this.pauseBtn.classList.remove('paused');
    }
  }

  setMobileExpanded(expanded) {
    this.container.classList.toggle('mobile-feed-open', Boolean(expanded));
    if (this.mobileToggle) {
      this.mobileToggle.setAttribute('aria-expanded', String(Boolean(expanded)));
      this.mobileToggle.textContent = expanded ? 'Hide feed' : 'View feed';
    }
  }

  _changePage(delta) {
    this.currentPage += delta;
    this._renderFilteredList({ resetScroll: true });
  }

  _filtersChanged() {
    this.currentPage = 0;
    this._renderFilteredList({ resetScroll: true });
    this.onViewChange();
  }

  setObservatoryFilters(filters, { resetAll = false, notify = true } = {}) {
    this.observatoryFilters = { ...FILTER_DEFAULTS, ...filters };
    this.clusterFilter = null;
    this.clusterCandidate = null;
    if (resetAll) {
      this.activeFilter = 'ALL';
      this.searchQuery = '';
      if (this.searchInput) this.searchInput.value = '';
      for (const chip of this.filterGroup?.querySelectorAll('.filter-chip') || []) {
        const selected = chip.dataset.filter === 'ALL';
        chip.classList.toggle('active', selected);
        chip.setAttribute('aria-pressed', String(selected));
      }
    }
    this.currentPage = 0;
    this._renderFilteredList({ resetScroll: true });
    if (notify) this.onViewChange();
  }

  setClusterCandidate(incident) {
    this.clusterCandidate = coordinateKey(incident);
    this._updateClusterButton();
  }

  _updateClusterButton() {
    if (!this.clusterButton) return;
    const count = this.clusterCandidate
      ? this.incidents.filter(i => this._matchesFilter(i, Date.now(), true) && coordinateKey(i) === this.clusterCandidate).length : 0;
    this.clusterButton.hidden = !this.clusterFilter && count < 2;
    this.clusterButton.textContent = this.clusterFilter ? 'Clear location cluster ×' : `Browse ${count} reports at these coordinates →`;
  }

  getFilteredIncidents(now = Date.now()) {
    return this.incidents.filter(incident => this._matchesFilter(incident, now));
  }

  setIncidents(incidents) {
    const incoming = (Array.isArray(incidents) ? [...incidents] : []).sort((a,b) => {
      const left = publishedTime(a), right = publishedTime(b);
      if (left !== null || right !== null) return (right ?? -Infinity) - (left ?? -Infinity);
      return (submissionDay(b) || '').localeCompare(submissionDay(a) || '');
    });
    if (this.isPaused) {
      const previousIds = new Set(this.incidents.map(incident => incident.id));
      this.pendingIncidents = incoming;
      this.pendingCount = incoming.filter(incident => !previousIds.has(incident.id)).length;
      this._updatePauseButton();
      return;
    }
    this.incidents = incoming;
    this.pendingCount = 0;
    this._updatePauseButton();
    this._renderFilteredList();
  }

  _matchesFilter(incident, now = Date.now(), ignoreCluster = false) {
    if (!ignoreCluster && this.clusterFilter && coordinateKey(incident) !== this.clusterFilter) return false;
    if (!matchesObservatory(incident, this.observatoryFilters, now)) return false;
    if (this.activeFilter !== 'ALL' && incident.kindGroup !== this.activeFilter) {
      return false;
    }

    if (this.searchQuery) {
      const haystack = [
        incident.title,
        incident.headline,
        incident.summary,
        incident.victim,
        incident.group,
        incident.sector,
        incident.typeLabel,
        incident.kindGroup,
        incident.country,
        incident.countryCode,
        incident.disclosure?.notifyingEntity,
        incident.disclosure?.authority,
        incident.disclosure?.submittedDate,
        incident.location?.place,
        incident.location?.country,
        incident.source?.name,
        incident.verification?.label,
        incident.original?.title,
        incident.original?.headline,
        incident.original?.summary,
        incident.original?.victim,
        incident.translation?.sourceLanguageNames?.join(' ')
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(this.searchQuery)) return false;
    }

    return true;
  }

  _createItemElement(incident, fresh = false) {
    const meta = typeMeta(incident);
    const div = document.createElement('div');
    div.className = `feed-item ${meta.badgeClass} ${incident.id === this.selectedIncidentId ? 'selected' : ''}${fresh ? ' is-new' : ''}`;
    div.dataset.id = incident.id;
    div.tabIndex = 0;
    div.setAttribute('role','button');
    div.setAttribute('aria-pressed', String(incident.id === this.selectedIncidentId));

    const title = incident.title || incident.headline || 'Untitled report';
    const showSubtitle = incident.headline && incident.headline !== title;
    const location = locationLabel(incident);
    const countryCode = incident.countryCode ? `[${incident.countryCode}]` : '[--]';
    const sourceName = incident.source?.name || 'Public source';
    const detail = incident.group
      ? `Claimed by ${incident.group}`
      : incident.victim
        ? `Victim: ${incident.victim}`
        : incident.sector
          ? `Sector: ${incident.sector}`
          : '';
    const official = isOfficialDisclosure(incident);
    const submitted = submissionDay(incident);
    const verificationLabel = official ? 'REGULATOR NOTICE' : incident.legacyFilterReview ? 'ARCHIVED · REVIEW' : incident.verification?.label || 'PUBLIC REPORT';
    const tInfo = translationInfo(incident);
    const failedFieldsText = tInfo.failedFields.length ? ` · not translated: ${tInfo.failedFields.join(', ')}` : '';
    const translationTag = tInfo.untranslated
      ? `<span class="feed-translated is-warning" title="Machine translation failed; original text shown">UNTRANSLATED</span>`
      : tInfo.partial
        ? `<span class="feed-translated is-warning" title="${escapeHtml(`${translationLabel(incident)}${failedFieldsText}`)}">PART TRANSLATED</span>`
        : tInfo.translated
          ? `<span class="feed-translated" title="${escapeHtml(`${translationLabel(incident)} · machine translation`)}">TRANSLATED</span>`
          : '';

    div.innerHTML = `
      <div class="feed-item-top">
        <span class="feed-badge ${meta.badgeClass}">${escapeHtml(incident.typeLabel || meta.label)}</span>
        <span class="feed-source">${escapeHtml(sourceName)}</span>
        ${incident.source?.retrieval === 'browser-direct' ? '<span class="feed-direct" title="Retrieved directly from the publisher in this browser">DIRECT</span>' : incident.source?.retrieval === 'remote-collector' ? '<span class="feed-direct" title="Retrieved by the hosted report collector">COLLECTOR</span>' : ''}
        ${translationTag}
        ${official ? `<span class="feed-time disclosure-day" title="Calendar submission date only; publication time and incident time not provided">${submitted ? `Filed ${escapeHtml(submitted)}` : 'Date unknown'}</span>` : `<span class="feed-time" data-timestamp="${escapeHtml(incident.reportedAt || '')}" title="${escapeHtml(formatUTCDateTime(incident.reportedAt))}">${escapeHtml(formatRelativeTime(incident.reportedAt))}</span>`}
      </div>
      <div class="feed-title">${escapeHtml(title)}</div>
      ${showSubtitle ? `<div class="feed-subtitle">${escapeHtml(incident.headline)}</div>` : ''}
      <div class="feed-route">
        <span class="feed-location">${escapeHtml(location)}</span>
        <span class="flag">${escapeHtml(countryCode)}</span>
      </div>
      <div class="feed-meta">
        <span class="feed-actor">${escapeHtml(detail)}</span>
        <span class="feed-vector ${official ? 'official' : incident.verification?.status === 'unverified-claim' ? 'claim' : ''}">${escapeHtml(verificationLabel)}</span>
      </div>
    `;

    const select = () => {
      this.onSoundClick();
      this.highlightItem(incident.id);
      this.onSelectAttack(incident);
    };
    div.addEventListener('click', select);
    div.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        select();
      }
    });

    return div;
  }

  _updateCoverage(start, end, matched) {
    const pages = Math.max(1, Math.ceil(matched / MAX_RENDERED_ITEMS));
    if (this.prevPage) this.prevPage.disabled = this.currentPage <= 0;
    if (this.nextPage) this.nextPage.disabled = this.currentPage >= pages - 1;
    if (this.pageNumber) this.pageNumber.textContent = `Page ${this.currentPage + 1} / ${pages}`;
    if (this.coverageEl) {
      const text = matched
        ? `SHOWING ${start + 1}–${end} OF ${matched} MATCHING · ${this.incidents.length} RETAINED`
        : this.incidents.length ? `NO MATCHES · ${this.incidents.length} RETAINED` : 'NO REPORTS LOADED';
      if (this.coverageEl.textContent !== text) this.coverageEl.textContent = text;
    }
  }

  _renderFilteredList({ resetScroll = false } = {}) {
    if (!this.listElement) return;
    const filtered = this.getFilteredIncidents();
    this._updateClusterButton();
    const pages = Math.max(1, Math.ceil(filtered.length / MAX_RENDERED_ITEMS));
    this.currentPage = Math.max(0, Math.min(this.currentPage, pages - 1));
    const start = this.currentPage * MAX_RENDERED_ITEMS;
    const shown = filtered.slice(start, start + MAX_RENDERED_ITEMS);
    const signature = JSON.stringify(shown);
    this._updateCoverage(start, start + shown.length, filtered.length);
    if (this.lastRenderSignature === signature) {
      if (resetScroll) this.listElement.scrollTop = 0;
      return;
    }
    this.lastRenderSignature = signature;
    const focusedId = document.activeElement?.closest?.('.feed-item')?.dataset.id;
    const scrollTop = resetScroll ? 0 : this.listElement.scrollTop;
    this.listElement.replaceChildren();
    if (!shown.length) {
      const empty = document.createElement('div');
      empty.className = 'feed-empty';
      empty.textContent = this.incidents.length === 0
        ? 'WAITING FOR REPORTED INCIDENTS…'
        : 'NO REPORTS MATCH THESE FILTERS.';
      this.listElement.appendChild(empty);
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const incident of shown) fragment.appendChild(this._createItemElement(incident));
    this.listElement.appendChild(fragment);
    this.listElement.scrollTop = scrollTop;
    if (focusedId) this._findItemElement(focusedId)?.focus({ preventScroll: true });
  }

  /** Explicit selection may jump to the older report's page. If outside the
   * current filters (e.g. related report link), reset all view filters so the
   * feed and globe remain consistent with the selected report. */
  revealIncident(incident) {
    if (!incident?.id) return false;
    const paused = this.isPaused;
    if (paused && !this.incidents.some(item => item.id === incident.id) && this.pendingIncidents) {
      this.isPaused = false;
      this.incidents = this.pendingIncidents;
      this.pendingIncidents = null;
      this.pendingCount = 0;
      this._updatePauseButton();
    }
    if (!this.incidents.some(item => item.id === incident.id)) return false;
    if (!this._matchesFilter(incident)) {
      this.setObservatoryFilters(FILTER_DEFAULTS, { resetAll: true, notify: false });
      this.onResetObservatory();
    }
    const filtered = this.getFilteredIncidents();
    const index = filtered.findIndex(item => item.id === incident.id);
    if (index === -1) return false;
    this.currentPage = Math.floor(index / MAX_RENDERED_ITEMS);
    this.selectedIncidentId = incident.id;
    this._renderFilteredList();
    this.highlightItem(incident.id);
    this.onViewChange();
    return true;
  }

  _findItemElement(incidentId) {
    if (!this.listElement) return null;
    for (const el of this.listElement.querySelectorAll('.feed-item')) {
      if (el.dataset.id === incidentId) return el;
    }
    return null;
  }

  highlightItem(incidentId) {
    this.selectedIncidentId = incidentId;
    if (!this.listElement) return;

    const items = this.listElement.querySelectorAll('.feed-item');
    for (const el of items) {
      const isSelected = el.dataset.id === incidentId;
      el.classList.toggle('selected', isSelected);
      el.setAttribute('aria-pressed', String(isSelected));
      if (isSelected) {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  }
}
