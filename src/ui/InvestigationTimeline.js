/**
 * A local coverage timeline, not a reconstructed attack timeline.
 * No new incidents are produced; no records become independently verified.
 */
import { escapeHtml, formatUTCDateTime, safeUrl } from './format.js';
import { findRelatedReports, isUnverifiedClaim, sourceDescribesUpdate, officialDisclosureInfo, canonicalReportUrl } from './IncidentBrief.js?v=27';

function sourceTime(report) {
  if (typeof report?.reportedAt !== 'string' || !report.reportedAt.trim()) return null;
  const ms = Date.parse(report.reportedAt);
  return Number.isFinite(ms) ? ms : null;
}

export function buildInvestigationTimeline(selected, reports) {
  if (!selected || typeof selected.id !== 'string') return { events: [], related: [] };
  const related = findRelatedReports(selected, reports);
  const events = [
    { incident:selected, selected:true, relation:'selected', evidence:'selected-report', organization:null, relatedIndex:null },
    ...related.map((item, relatedIndex) => ({ ...item, selected:false, relatedIndex }))
  ].map(event => ({
    ...event,
    publishedMs: officialDisclosureInfo(event.incident) ? null : sourceTime(event.incident),
    filingDate: officialDisclosureInfo(event.incident)?.submittedDate || null,
    official: officialDisclosureInfo(event.incident),
    update: sourceDescribesUpdate(event.incident),
    claim: isUnverifiedClaim(event.incident)
  }));
  events.sort((a,b) => {
    if (a.publishedMs === null && b.publishedMs !== null) return 1;
    if (a.publishedMs !== null && b.publishedMs === null) return -1;
    return (a.publishedMs ?? 0) - (b.publishedMs ?? 0) ||
      String(a.incident.id).localeCompare(String(b.incident.id));
  });
  return { events, related };
}

function evidenceText(event) {
  if (event.relation === 'selected') return 'The report currently open in the dossier.';
  if (event.relation === 'same-url') return 'Same canonical source article URL; repeat coverage does not independently corroborate the incident.';
  if (event.calendarDateComparison) return 'A common named organization and incident category, with filing or publication calendar dates within three days. The filer is not necessarily the affected party; possibly related, not a confirmed shared incident.';
  return 'Matching organization and incident category, with source publication times within three days. Possibly the same incident.';
}

function provenance(event) {
  const report = event.incident;
  if (event.claim) return 'UNVERIFIED CLAIM';
  if (event.official) return 'REGULATOR NOTICE';
  if (report.legacyFilterReview) return 'ARCHIVED COVERAGE';
  return report.verification?.status === 'reported' ? 'PUBLIC REPORT' : 'PUBLIC SOURCE';
}

function relationship(event) {
  if (event.selected) return 'SELECTED REPORT';
  if (event.relation === 'same-url') return 'SAME SOURCE URL · REPEAT COVERAGE';
  if (event.update) return 'SOURCE-DESCRIBED UPDATE';
  return 'POTENTIALLY RELATED';
}

function renderEvent(event, now) {
  const incident = event.incident;
  const title = incident.title || incident.headline || 'Untitled report';
  const url = canonicalReportUrl(incident.source?.url) ? safeUrl(incident.source?.url) : null;
  const shownHeadline = incident.headline && incident.headline !== title
    ? `<p class="timeline-source-headline">${escapeHtml(incident.headline)}</p>` : '';
  const published = event.official
    ? `FILING SUBMITTED: ${event.filingDate ? `<time datetime="${event.filingDate}">${event.filingDate}</time> · calendar day only` : 'Date not supplied'}`
    : event.publishedMs === null
      ? 'PUBLISHED: <span>Unknown time · no date supplied</span>'
      : `PUBLISHED: <time datetime="${new Date(event.publishedMs).toISOString()}">${escapeHtml(formatUTCDateTime(event.publishedMs))}</time>${event.publishedMs > now ? ' · source time is future-dated' : ''}`;
  return `<li class="timeline-event${event.selected ? ' is-selected' : ''}">
    <div class="timeline-date">${published}</div>
    <div class="timeline-labels">
      <span>${escapeHtml(relationship(event))}</span>
      <span class="${event.claim ? 'timeline-claim' : 'timeline-provenance'}">${escapeHtml(provenance(event))}</span>
    </div>
    ${event.selected
      ? `<strong class="timeline-title">${escapeHtml(title)}</strong>`
      : `<button type="button" class="brief-open-report timeline-open" data-related-index="${event.relatedIndex}">${escapeHtml(title)} <span aria-hidden="true">›</span></button>`}
    ${shownHeadline}
    <p class="timeline-source">${escapeHtml(incident.source?.name || 'Public source')}${url ? ` · <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Read source ↗</a>` : ''}</p>
    ${event.official ? `<p class="timeline-evidence">Regulator filing: ${event.official.affectedResidents === null ? 'Affected Washington residents not stated.' : `${event.official.affectedResidents.toLocaleString('en-US')} affected Washington residents reported in filing.`} Not independently verified.</p>` : ''}
    <p class="timeline-evidence">${escapeHtml(evidenceText(event))}${event.update ? ' The source headline explicitly describes an update; timing alone is not evidence.' : ''}</p>
  </li>`;
}

export function renderInvestigationTimeline(model, now = Date.now()) {
  const events = Array.isArray(model?.events) ? model.events : [];
  const relatedCount = Math.max(0, events.length - 1);
  const dated = events.filter(event => event.publishedMs !== null);
  const filed = events.filter(event => event.official).sort((a,b) => (a.filingDate || '9999').localeCompare(b.filingDate || '9999'));
  const undated = events.filter(event => !event.official && event.publishedMs === null);
  return `
    <section class="dossier-section investigation-timeline" aria-labelledby="related-brief-heading">
      <div class="section-title"><span class="section-icon" aria-hidden="true">≋</span><h3 id="related-brief-heading">INVESTIGATION TIMELINE</h3></div>
      <div class="brief-card">
        <p class="timeline-intro"><strong>${relatedCount === 0 ? 'No matching coverage found' : `${relatedCount} related report${relatedCount === 1 ? '' : 's'}`}</strong> · Selected report and up to six matching reports in the retained snapshot.</p>
        <p class="brief-note">Chronology uses source publication dates, not attack dates or tracker receipt times. Regulator submission days are listed separately because they are not publication timestamps. This is possible related coverage, not proof of a shared incident or independent corroboration. Claims remain unverified.</p>
        ${dated.length ? `<ol class="timeline-list" aria-label="Dated coverage, oldest first">${dated.map(event => renderEvent(event, now)).join('')}</ol>` : ''}
        ${filed.length ? `<h4 class="timeline-unknown-heading">REGULATOR FILINGS · CALENDAR DATE ONLY</h4><ul class="timeline-list" aria-label="Regulator filing days">${filed.map(event => renderEvent(event, now)).join('')}</ul>` : ''}
        ${undated.length ? `<h4 class="timeline-unknown-heading">PUBLICATION TIME UNKNOWN</h4><ul class="timeline-list" aria-label="Reports without a publication time">${undated.map(event => renderEvent(event, now)).join('')}</ul>` : ''}
      </div>
    </section>`;
}
