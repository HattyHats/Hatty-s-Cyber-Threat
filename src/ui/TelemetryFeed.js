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

const MAX_STORED_ITEMS = 1000;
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

    this.onSelectAttack = callbacks.onSelectAttack || (() => {});
    this.onSoundClick = callbacks.onSoundClick || (() => {});

    this.incidents = [];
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
        this._renderFilteredList();
      });
    }

    if (this.filterGroup) {
      this.filterGroup.addEventListener('click', (event) => {
        const button = event.target.closest('.filter-chip');
        if (!button) return;

        this.onSoundClick();
        for (const chip of this.filterGroup.querySelectorAll('.filter-chip')) {
          chip.classList.toggle('active', chip === button);
        }
        this.activeFilter = button.dataset.filter || 'ALL';
        this._renderFilteredList();
      });
    }

    if (this.pauseBtn) {
      this.pauseBtn.addEventListener('click', () => {
        this.onSoundClick();
        this.isPaused = !this.isPaused;
        if (!this.isPaused) {
          this.pendingCount = 0;
          this.autoScroll = true;
          this._renderFilteredList();
          if (this.listElement) this.listElement.scrollTop = 0;
        }
        this._updatePauseButton();
      });
    }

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

  _sortIncidents() {
    this.incidents.sort((a, b) => new Date(b.reportedAt) - new Date(a.reportedAt));
  }

  setIncidents(incidents) {
    this.incidents = Array.isArray(incidents) ? [...incidents] : [];
    this._sortIncidents();
    if (this.incidents.length > MAX_STORED_ITEMS) {
      this.incidents.length = MAX_STORED_ITEMS;
    }
    this.pendingCount = 0;
    this._updatePauseButton();
    this._renderFilteredList();
  }

  /**
   * Adds a newly received report in reported-time order. While paused, the
   * report is stored and the button shows how many new reports are waiting.
   */
  pushIncident(incident) {
    if (!incident?.id) return;
    if (this.incidents.some((item) => item.id === incident.id)) return;

    this.incidents.push(incident);
    this._sortIncidents();
    if (this.incidents.length > MAX_STORED_ITEMS) {
      this.incidents.length = MAX_STORED_ITEMS;
    }

    if (this.isPaused) {
      this.pendingCount += 1;
      this._updatePauseButton();
      return;
    }

    if (!this.listElement) return;
    if (!this._matchesFilter(incident)) {
      this._renderFilteredList();
      return;
    }

    const previousScrollTop = this.listElement.scrollTop;
    const shouldStickTop = this.autoScroll;
    this._renderFilteredList(incident.id);
    this.listElement.scrollTop = shouldStickTop ? 0 : previousScrollTop;

    const freshEl = this._findItemElement(incident.id);
    if (freshEl) {
      setTimeout(() => freshEl.classList.remove('is-new'), 3200);
    }
  }

  _matchesFilter(incident) {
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
    const verificationLabel = incident.verification?.label || 'PUBLIC REPORT';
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
        ${translationTag}
        <span class="feed-time" data-timestamp="${escapeHtml(incident.reportedAt)}" title="${escapeHtml(formatUTCDateTime(incident.reportedAt))}">${escapeHtml(formatRelativeTime(incident.reportedAt))}</span>
      </div>
      <div class="feed-title">${escapeHtml(title)}</div>
      ${showSubtitle ? `<div class="feed-subtitle">${escapeHtml(incident.headline)}</div>` : ''}
      <div class="feed-route">
        <span class="feed-location">${escapeHtml(location)}</span>
        <span class="flag">${escapeHtml(countryCode)}</span>
      </div>
      <div class="feed-meta">
        <span class="feed-actor">${escapeHtml(detail)}</span>
        <span class="feed-vector ${incident.verification?.status === 'unverified-claim' ? 'claim' : ''}">${escapeHtml(verificationLabel)}</span>
      </div>
    `;

    div.addEventListener('click', () => {
      this.onSoundClick();
      this.highlightItem(incident.id);
      this.onSelectAttack(incident);
    });

    return div;
  }

  _updateCoverage(shown, matched) {
    if (!this.coverageEl) return;
    const total = this.incidents.length;
    let text;

    const matchWord = (count) => `${count} ${count === 1 ? 'MATCH' : 'MATCHES'}`;
    const reportWord = (count) => `${count} ${count === 1 ? 'REPORT' : 'REPORTS'}`;

    if (total === 0) {
      text = 'NO REPORTS LOADED';
    } else if (matched === 0) {
      text = `0 MATCHES · ${total} TRACKED`;
    } else if (matched !== total) {
      text = shown < matched
        ? `SHOWING ${shown} OF ${matchWord(matched)} · ${total} TRACKED`
        : `${matchWord(matched)} · ${total} TRACKED`;
    } else {
      text = shown < total
        ? `SHOWING ${shown} OF ${reportWord(total)} · SEARCH ALL`
        : `${reportWord(total)} LOADED`;
    }

    this.coverageEl.textContent = text;
  }

  _renderFilteredList(freshId = null) {
    if (!this.listElement) return;

    this.listElement.innerHTML = '';
    const filtered = this.incidents.filter((incident) => this._matchesFilter(incident));

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'feed-empty';
      empty.textContent = this.incidents.length === 0
        ? 'WAITING FOR REPORTED INCIDENTS…'
        : 'NO REPORTS MATCH THESE FILTERS.';
      this.listElement.appendChild(empty);
      this._updateCoverage(0, 0);
      return;
    }

    const shown = filtered.slice(0, MAX_RENDERED_ITEMS);
    const fragment = document.createDocumentFragment();
    for (const incident of shown) {
      fragment.appendChild(this._createItemElement(incident, incident.id === freshId));
    }
    this.listElement.appendChild(fragment);
    this._updateCoverage(shown.length, filtered.length);
  }

  /**
   * Makes sure a selected incident is visible, clearing filters if needed.
   */
  revealIncident(incident) {
    if (!incident?.id) return;

    if (!this.incidents.some((item) => item.id === incident.id)) {
      this.incidents.push(incident);
      this._sortIncidents();
      if (this.incidents.length > MAX_STORED_ITEMS) {
        this.incidents.length = MAX_STORED_ITEMS;
      }
    }

    let needsRender = false;
    if (this.isPaused) {
      this.isPaused = false;
      this.pendingCount = 0;
      this._updatePauseButton();
      needsRender = true;
    }

    if (!this._matchesFilter(incident)) {
      this.activeFilter = 'ALL';
      this.searchQuery = '';
      if (this.searchInput) this.searchInput.value = '';
      if (this.filterGroup) {
        for (const chip of this.filterGroup.querySelectorAll('.filter-chip')) {
          chip.classList.toggle('active', chip.dataset.filter === 'ALL');
        }
      }
      needsRender = true;
    }

    if (needsRender || !this._findItemElement(incident.id)) {
      this._renderFilteredList();
    }

    this.autoScroll = true;
    this.highlightItem(incident.id);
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
      if (isSelected) {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  }
}
