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
import { analyzeImpact, attributionFor, findRelatedReports, isUnverifiedClaim } from './IncidentBrief.js';

export class DossierDrawer {
  /**
   * @param {HTMLElement} drawerElement
   * @param {object} callbacks
   */
  constructor(drawerElement, callbacks = {}) {
    this.drawer = drawerElement;
    this.onFocusGlobe = callbacks.onFocusGlobe || (() => {});
    this.onSoundClick = callbacks.onSoundClick || (() => {});
    this.getIncidents = typeof callbacks.getIncidents === 'function' ? callbacks.getIncidents : () => [];
    this.onSelectReport = typeof callbacks.onSelectReport === 'function' ? callbacks.onSelectReport : report => this.open(report);
    this.previousFocus = null;

    this.currentAttack = null;
    this.isOpen = false;

    this._initElements();
    this._initListeners();
    this.drawer.setAttribute('aria-label', 'Reported incident dossier');
    this.drawer.setAttribute('aria-hidden', 'true');
    this.drawer.inert = true;
    this.closeBtn?.setAttribute('aria-label', 'Close incident dossier');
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
    if (!incident) return;
    if (!this.isOpen) this.previousFocus = document.activeElement;
    this.currentAttack = incident;
    this.isOpen = true;
    this.drawer.classList.add('open');
    this.drawer.removeAttribute('aria-hidden');
    this.drawer.inert = false;
    this._renderDossier(incident);
    if (this.contentContainer) this.contentContainer.scrollTop = 0;
    this.closeBtn?.focus({ preventScroll: true });
  }

  close() {
    this.isOpen = false;
    if (this.drawer.contains(document.activeElement)) {
      if (this.previousFocus?.isConnected && !this.drawer.contains(this.previousFocus)) {
        this.previousFocus.focus?.({ preventScroll: true });
      } else {
        document.activeElement?.blur?.();
      }
    }
    this.previousFocus = null;
    this.drawer.inert = true;
    this.drawer.setAttribute('aria-hidden', 'true');
    this.drawer.classList.remove('open');
  }

  _hasUsableLocation(incident) {
    const location = incident?.location;
    if (!location) return false;
    return typeof location.lat === 'number' && typeof location.lon === 'number' && Number.isFinite(location.lat) && Number.isFinite(location.lon) && Math.abs(location.lat) <= 90 && Math.abs(location.lon) <= 180;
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
    const isClaim = isUnverifiedClaim(incident);
    const source = incident.source || { name: 'Public source', url: null, homepage: null, via: '' };
    const sourceUrl = safeUrl(source.url);
    const sourceHome = safeUrl(source.homepage);
    const sourceDomain = sourceUrl ? new URL(sourceUrl).hostname.replace(/^www\./, '') : 'No link available';
    const hasLocation = this._hasUsableLocation(incident);
    const location = incident.location;
    const locationText = hasLocation ? locationLabel(incident) : 'Location not established';

    const precisionLabels = {
      city: 'CITY',
      region: 'REGION',
      country: 'COUNTRY'
    };

    const tags = [];
    if (incident.victim && incident.victim !== title) tags.push(`Victim: ${incident.victim}`);
    if (incident.group) tags.push(`${isClaim ? 'Claimed by' : 'Group named by source'}: ${incident.group}`);
    if (incident.sector) tags.push(`Sector: ${incident.sector}`);
    if (incident.dataSize) tags.push(`${isClaim ? 'Claimed' : 'Reported'} data size: ${incident.dataSize}`);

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
          <div class="location-note">${escapeHtml(location.note || 'Approximate location from the report.')} Not an attacker location.</div>
        </div>
      `
      : `
        <div class="trajectory-card missing-location">
          <div class="card-header">
            <span class="card-type">REPORTED LOCATION</span>
            <span class="geo-flag">--</span>
          </div>
          <div class="city-name">Location not stated</div>
          <div class="location-note">The tracker has not established a usable affected location from this report. It appears in the feed without a map point.</div>
        </div>
      `;

    const iocSourceType = source.via && source.via !== source.name
      ? `${source.name} — ${source.via}`
      : source.name;

    const impact = analyzeImpact(incident);
    const attribution = attributionFor(incident);
    let related = [];
    try { related = findRelatedReports(incident, this.getIncidents()); } catch { /* Dossier remains available if a snapshot has not loaded. */ }
    const evidenceBlock = impact.evidence.length ? `
      <details class="brief-evidence">
        <summary>View report excerpts (${impact.evidence.length})</summary>
        <ul>${impact.evidence.map(item => `
          <li><strong>${escapeHtml(item.type)}${item.uncertain ? ' · POSSIBLE' : ''}</strong><p>${escapeHtml(item.text)}</p></li>
        `).join('')}</ul>
      </details>
    ` : '';
    const relatedBlock = related.length ? `
      <ul class="brief-related-list">${related.map(({ incident: item, relation }, index) => {
        const url = safeUrl(item.source?.url);
        return `<li>
          <span class="brief-relation">${relation === 'same-url' ? 'SAME SOURCE URL' : 'POTENTIALLY RELATED'} · ${isUnverifiedClaim(item) ? 'UNVERIFIED CLAIM' : 'PUBLIC REPORT'}</span>
          <button type="button" class="brief-open-report" data-related-index="${index}">${escapeHtml(item.title || item.headline || 'Untitled report')} <span aria-hidden="true">›</span></button>
          <div class="brief-related-meta">${escapeHtml(item.source?.name || 'Public source')} · ${escapeHtml(item.reportedAt ? formatUTCDateTime(item.reportedAt) : 'Unknown time')}${url ? ` · <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Source ↗</a>` : ''}</div>
        </li>`;
      }).join('')}</ul>
    ` : '<p class="brief-note">No matching reports found in the currently retained snapshot.</p>';
    this.contentContainer.innerHTML = `
      <div class="dossier-banner">
        <div class="banner-top">
          <span class="classification-tag ${isClaim ? 'claim' : 'reported'}">${escapeHtml(verification.label)}</span>
          <span class="timestamp-tag">REPORTED ${escapeHtml(incident.reportedAt ? formatUTCDateTime(incident.reportedAt) : 'Unknown time')}</span>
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
        ${incident.legacyFilterReview ? '<p class="brief-note">Archived coverage: this earlier entry no longer meets the current incident filter. Retained for context, not proof of a new incident.</p>' : ''}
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

      <section class="dossier-section" aria-labelledby="incident-brief-heading">
        <div class="section-title">
          <span class="section-icon" aria-hidden="true">◈</span>
          <h3 id="incident-brief-heading">INTELLIGENCE BRIEF</h3>
        </div>
        <div class="brief-grid">
          <div class="brief-card">
            <span class="brief-kicker">IMPACT AS DESCRIBED</span>
            <strong class="brief-value">${escapeHtml(impact.label)}</strong>
            <div class="brief-categories">${impact.evidence.map(item => `<span>${escapeHtml(item.type)}${item.uncertain ? ' (possible)' : ''}</span>`).join('')}</div>
            <span class="brief-severity">Severity: ${escapeHtml(impact.severity)}</span>
            <p class="brief-note">${escapeHtml(impact.note)}</p>
            ${evidenceBlock}
          </div>
          <div class="brief-card">
            <span class="brief-kicker">ATTRIBUTION</span>
            <strong class="brief-value">${escapeHtml(attribution.label)}</strong>
            <span class="brief-severity">Confidence: ${escapeHtml(attribution.confidence)}</span>
            <p class="brief-note">${escapeHtml(attribution.note)}</p>
          </div>
        </div>
      </section>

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
              <span class="val">${escapeHtml(incident.reportedAt ? formatUTCDateTime(incident.reportedAt) : 'Unknown time')}</span>
            </div>
            <div class="meta-item">
              <span class="label">${incident.firstSeenProvenance === 'browser-direct' ? 'FIRST SEEN IN THIS BROWSER' : incident.source?.retrieval === 'remote-collector' ? 'FIRST SEEN BY COLLECTOR' : 'FIRST SEEN BY TRACKER'}</span>
              <span class="val">${escapeHtml(incident.firstSeenAt ? formatUTCDateTime(incident.firstSeenAt) : 'Unknown time')}</span>
            </div>
            ${incident.archiveFirstSeenAt ? `<div class="meta-item"><span class="label">FIRST SEEN IN ARCHIVE</span><span class="val">${escapeHtml(formatUTCDateTime(incident.archiveFirstSeenAt))}</span></div>` : ''}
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

      <section class="dossier-section" aria-labelledby="related-brief-heading">
        <div class="section-title">
          <span class="section-icon" aria-hidden="true">≋</span>
          <h3 id="related-brief-heading">RELATED REPORTS</h3>
        </div>
        <div class="brief-card">
          <p class="brief-note">Links based on the same article URL or a closely timed report with a matching organization name and incident category. These are not independent corroboration or proof of a shared incident. Claims remain unverified.</p>
          ${relatedBlock}
        </div>
      </section>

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

    this._bindActionButtons(incident, hasLocation, locationText, tInfo, languageValue, impact, attribution);
    for (const button of this.drawer.querySelectorAll('button[data-related-index]')) {
      button.addEventListener('click', () => {
        const item = related[Number(button.dataset.relatedIndex)]?.incident;
        if (!item) return;
        this.onSoundClick();
        this.onSelectReport(item);
      });
    }
  }

  _bindActionButtons(incident, hasLocation, locationText, tInfo, languageValue, impact, attribution) {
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
          `Attribution: ${attribution.label} (${attribution.confidence})`,
          `Impact: ${impact.severity} — ${impact.label}`,
          `Location: ${locationText}${incident.location?.precision ? ` (${incident.location.precision} precision)` : ''}`,
          `Reported: ${incident.reportedAt ? formatUTCDateTime(incident.reportedAt) : 'Unknown time'}`,
          `${incident.firstSeenProvenance === 'browser-direct' ? 'First seen in this browser' : 'First seen by tracker'}: ${incident.firstSeenAt ? formatUTCDateTime(incident.firstSeenAt) : 'Unknown time'}`,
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
