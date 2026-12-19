/**
 * ThreatSphere 3D - Reported Incident Dossier Drawer
 * Shows only what the public report states: summary, location, source,
 * timestamps, and verification status.
 */

import {
  escapeHtml,
  formatUTCDateTime,
  locationLabel,
  safeUrl,
  translationInfo,
  translationLabel,
  typeMeta
} from './format.js';

export class DossierDrawer {
  /**
   * @param {HTMLElement} drawerElement
   * @param {object} callbacks
   */
  constructor(drawerElement, callbacks = {}) {
    this.drawer = drawerElement;
    this.onFocusGlobe = callbacks.onFocusGlobe || (() => {});
    this.onSoundClick = callbacks.onSoundClick || (() => {});

    this.currentAttack = null;
    this.isOpen = false;

    this._initElements();
    this._initListeners();
  }

  _initElements() {
    this.closeBtn = this.drawer.querySelector('.drawer-close');
    this.contentContainer = this.drawer.querySelector('.dossier-content');
  }

  _initListeners() {
    if (this.closeBtn) {
      this.closeBtn.addEventListener('click', () => {
        this.onSoundClick();
        this.close();
      });
    }

    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.isOpen) {
        this.close();
      }
    });
  }

  open(incident) {
    this.currentAttack = incident;
    this.isOpen = true;
    this.drawer.classList.add('open');
    this._renderDossier(incident);
  }

  close() {
    this.isOpen = false;
    this.drawer.classList.remove('open');
  }

  _hasUsableLocation(incident) {
    const location = incident?.location;
    if (!location) return false;
    return Number.isFinite(Number(location.lat)) && Number.isFinite(Number(location.lon));
  }

  _renderDossier(incident) {
    if (!this.contentContainer) return;

    const meta = typeMeta(incident);
    const typeLabel = incident.typeLabel || meta.label;
    const title = incident.title || incident.headline || 'Untitled report';
    const headline = incident.headline || title;
    const summary = incident.summary || 'No summary was provided by the source.';
    const verification = incident.verification || {
      status: 'reported',
      label: 'PUBLIC REPORT',
      note: 'This is a public report. ThreatSphere has not independently verified it.'
    };
    const isClaim = verification.status === 'unverified-claim';
    const source = incident.source || { name: 'Public source', url: null, homepage: null, via: '' };
    const sourceUrl = safeUrl(source.url);
    const sourceHome = safeUrl(source.homepage);
    const sourceDomain = sourceUrl ? new URL(sourceUrl).hostname.replace(/^www\./, '') : 'No link available';
    const hasLocation = this._hasUsableLocation(incident);
    const location = incident.location;
    const locationText = locationLabel(incident);

    const precisionLabels = {
      city: 'CITY',
      region: 'REGION',
      country: 'COUNTRY'
    };

    const tags = [];
    if (incident.victim && incident.victim !== title) tags.push(`Victim: ${incident.victim}`);
    if (incident.group) tags.push(`Claimed by: ${incident.group}`);
    if (incident.sector) tags.push(`Sector: ${incident.sector}`);
    if (incident.dataSize) tags.push(`Data size: ${incident.dataSize}`);

    const tInfo = translationInfo(incident);
    const translationNote = translationLabel(incident);
    const headlineTranslated = tInfo.fields.headline === 'translated';
    const headlineFailed = tInfo.fields.headline === 'failed';
    const failedFieldsNote = tInfo.failedFields.length
      ? ` Fields not translated: ${tInfo.failedFields.join(', ')}.`
      : '';
    const translationDetail = tInfo.partial
      ? `Some fields could not be translated and remain in the original language.${failedFieldsNote}`
      : `Machine translation by ${tInfo.provider}.`;
    const translationBlock = tInfo.translated
      ? `<div class="translation-note${tInfo.partial ? ' is-warning' : ''}">${escapeHtml(translationNote)} · ${escapeHtml(translationDetail)} Original text is kept in the exported JSON.</div>`
      : tInfo.untranslated
        ? `<div class="translation-note is-warning">Translation unavailable. The original source text is shown.${escapeHtml(failedFieldsNote)}</div>`
        : '';
    const headlineBlock = headline !== title
      ? `<div class="banner-headline">SOURCE HEADLINE${headlineTranslated ? ' (TRANSLATED TO ENGLISH)' : headlineFailed ? ' (NOT TRANSLATED · ORIGINAL TEXT)' : ''}: ${escapeHtml(headline)}</div>`
      : '';
    const languageValue = tInfo.translated
      ? `English (${tInfo.partial ? 'partial machine translation' : 'machine translation'} from ${tInfo.languages})`
      : tInfo.untranslated
        ? 'Original text shown (translation unavailable)'
        : 'English';

    const tagsBlock = tags.length > 0
      ? `<div class="dossier-tags">${tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('')}</div>`
      : '';

    const locationBlock = hasLocation
      ? `
        <div class="trajectory-card target">
          <div class="card-header">
            <span class="card-type">REPORTED LOCATION</span>
            <span class="geo-flag">${escapeHtml(location.countryCode || '--')}</span>
          </div>
          <div class="city-name">${escapeHtml(location.place && location.place !== location.country ? location.place : location.country)}</div>
          ${location.place && location.place !== location.country ? `<div class="country-name">${escapeHtml(location.country)}</div>` : ''}
          <div class="coord-val">LAT: ${Number(location.lat).toFixed(4)} | LON: ${Number(location.lon).toFixed(4)}</div>
          <div class="sector-tag">${escapeHtml(precisionLabels[location.precision] || 'APPROXIMATE')} PRECISION</div>
          <div class="location-note">${escapeHtml(location.note || 'Location stated in the report.')}</div>
        </div>
      `
      : `
        <div class="trajectory-card missing-location">
          <div class="card-header">
            <span class="card-type">REPORTED LOCATION</span>
            <span class="geo-flag">--</span>
          </div>
          <div class="city-name">Location not stated</div>
          <div class="location-note">This report does not name a place. It is shown in the feed but is not plotted on the globe.</div>
        </div>
      `;

    const iocSourceType = source.via && source.via !== source.name
      ? `${source.name} — ${source.via}`
      : source.name;

    this.contentContainer.innerHTML = `
      <div class="dossier-banner">
        <div class="banner-top">
          <span class="classification-tag ${isClaim ? 'claim' : 'reported'}">${escapeHtml(verification.label)}</span>
          <span class="timestamp-tag">REPORTED ${escapeHtml(formatUTCDateTime(incident.reportedAt))}</span>
        </div>
        <div class="banner-main">
          <h2 class="threat-id">${escapeHtml(title)}</h2>
          <span class="threat-badge ${meta.badgeClass}">${escapeHtml(typeLabel)}</span>
        </div>
        <div class="banner-status">
          <span class="status-pulse"></span>
          <span class="status-text" id="dossier-status-text">${escapeHtml(verification.label)} · NOT INDEPENDENTLY VERIFIED</span>
        </div>
        ${translationBlock}
        ${headlineBlock}
      </div>

      <div class="dossier-section">
        <div class="section-title">
          <span class="section-icon">📝</span>
          <h3>WHAT WAS REPORTED</h3>
        </div>
        <div class="dossier-summary-box">
          <p class="dossier-summary">${escapeHtml(summary)}</p>
          ${tagsBlock}
        </div>
      </div>

      <div class="dossier-section">
        <div class="section-title">
          <span class="section-icon">🌐</span>
          <h3>WHERE</h3>
        </div>
        ${locationBlock}
      </div>

      <div class="dossier-section">
        <div class="section-title">
          <span class="section-icon">🔎</span>
          <h3>SOURCE & VERIFICATION</h3>
        </div>
        <div class="actor-card">
          <div class="actor-name">${escapeHtml(source.name)}</div>
          <div class="actor-meta-grid">
            <div class="meta-item">
              <span class="label">REPORTED BY</span>
              <span class="val">${escapeHtml(iocSourceType)}</span>
            </div>
            <div class="meta-item">
              <span class="label">REPORTED AT</span>
              <span class="val">${escapeHtml(formatUTCDateTime(incident.reportedAt))}</span>
            </div>
            <div class="meta-item">
              <span class="label">FIRST SEEN BY TRACKER</span>
              <span class="val">${escapeHtml(formatUTCDateTime(incident.firstSeenAt))}</span>
            </div>
            <div class="meta-item">
              <span class="label">VERIFICATION STATUS</span>
              <span class="val confidence-val">${escapeHtml(verification.label)}</span>
            </div>
            <div class="meta-item">
              <span class="label">LANGUAGE</span>
              <span class="val">${escapeHtml(languageValue)}</span>
            </div>
          </div>
          <div class="actor-signature">
            <span class="label">VERIFICATION NOTE</span>
            <div class="sig-val">${escapeHtml(verification.note)}</div>
          </div>
        </div>
      </div>

      <div class="dossier-section">
        <div class="section-title">
          <span class="section-icon">🔗</span>
          <h3>ORIGINAL REPORT</h3>
        </div>
        <div class="source-link-box">
          <div class="source-url">${escapeHtml(sourceDomain)}</div>
          ${sourceUrl
            ? `<a class="source-link" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer">OPEN ORIGINAL REPORT ↗</a>`
            : '<span class="source-link unavailable">NO SOURCE LINK AVAILABLE</span>'}
          ${sourceHome && sourceHome !== sourceUrl
            ? `<a class="source-home-link" href="${escapeHtml(sourceHome)}" target="_blank" rel="noopener noreferrer">SOURCE HOME ↗</a>`
            : ''}
        </div>
      </div>

      <div class="dossier-actions">
        <button class="btn btn-focus" id="btn-focus-globe" ${hasLocation ? '' : 'disabled'}>
          <span class="btn-icon">🎯</span> FOCUS GLOBE
        </button>
        ${sourceUrl
          ? `<a class="btn btn-source" href="${escapeHtml(sourceUrl)}" target="_blank" rel="noopener noreferrer"><span class="btn-icon">↗</span> OPEN REPORT</a>`
          : ''}
        <button class="btn btn-copy" id="btn-copy-summary">
          <span class="btn-icon">📋</span> COPY SUMMARY
        </button>
        <button class="btn btn-export" id="btn-export-json">
          <span class="btn-icon">💾</span> EXPORT JSON
        </button>
      </div>
    `;

    this._bindActionButtons(incident, hasLocation, locationText);
  }

  _bindActionButtons(incident, hasLocation, locationText) {
    const focusBtn = this.drawer.querySelector('#btn-focus-globe');
    if (focusBtn) {
      focusBtn.addEventListener('click', () => {
        if (!hasLocation) return;
        this.onSoundClick();
        this.onFocusGlobe(incident.location.lat, incident.location.lon);
      });
    }

    const copyBtn = this.drawer.querySelector('#btn-copy-summary');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        this.onSoundClick();
        const sourceUrl = safeUrl(incident.source?.url);
        const lines = [
          'ThreatSphere 3D - Reported incident',
          `Type: ${incident.typeLabel || 'PUBLIC REPORT'}`,
          `Title: ${incident.title || incident.headline || 'Untitled'}`,
          incident.headline && incident.headline !== incident.title ? `Source headline: ${incident.headline}` : null,
          incident.victim && incident.victim !== incident.title ? `Victim: ${incident.victim}` : null,
          incident.group ? `Claimed by: ${incident.group}` : null,
          `Location: ${locationText}${incident.location?.precision ? ` (${incident.location.precision} precision)` : ''}`,
          `Reported: ${formatUTCDateTime(incident.reportedAt)}`,
          `First seen: ${formatUTCDateTime(incident.firstSeenAt)}`,
          `Source: ${incident.source?.name || 'Public source'}${sourceUrl ? ` — ${sourceUrl}` : ''}`,
          `Verification: ${incident.verification?.label || 'PUBLIC REPORT'} — ${incident.verification?.note || 'Not independently verified.'}`,
          tInfo.translated || tInfo.untranslated ? `Language: ${languageValue}` : null,
          `Summary: ${incident.summary || 'No summary provided.'}`
        ].filter(Boolean);

        const ok = await this._copyText(lines.join('\n'));
        copyBtn.innerHTML = ok
          ? '<span class="btn-icon">✓</span> COPIED!'
          : '<span class="btn-icon">!</span> COPY FAILED';
        setTimeout(() => {
          copyBtn.innerHTML = '<span class="btn-icon">📋</span> COPY SUMMARY';
        }, 2000);
      });
    }

    const exportBtn = this.drawer.querySelector('#btn-export-json');
    if (exportBtn) {
      exportBtn.addEventListener('click', () => {
        this.onSoundClick();
        const jsonStr = JSON.stringify(incident, null, 2);
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        const safeId = String(incident.id || 'incident').replace(/[^a-zA-Z0-9_-]/g, '_');
        anchor.href = url;
        anchor.download = `ThreatSphere_${safeId}.json`;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    }
  }

  async _copyText(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // Fall through to the legacy path.
    }

    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      textarea.remove();
      return ok;
    } catch {
      return false;
    }
  }
}
