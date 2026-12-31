/**
 * Separate defensive alert center: official catalog aggregate only.
 * No vulnerability inventory, exploit details, target information or
 * risk-ranking. Never mix catalog entries with incident/map counts.
 */
const CATALOG_URL = 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog';
const MAX_AGE_MS = 12 * 60 * 60_000;
const lastRendered = new WeakMap();
const DATE = /^\d{4}-\d{2}-\d{2}$/;
function time(value, now) {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms <= now ? ms : null;
}
function validDate(value, now) {
  if (typeof value !== 'string' || !DATE.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,10) === value &&
    value <= new Date(now).toISOString().slice(0,10) ? value : null;
}
function fmtTime(ms) {
  return ms === null ? 'Not recorded' : new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(new Date(ms)) + ' UTC';
}
function ageLabel(ms, now) {
  if (ms === null) return '';
  const minutes = Math.floor((now - ms) / 60_000);
  if (minutes < 1) return 'less than 1 min ago';
  if (minutes < 60) return minutes + ' min ago';
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? hours + ' hr ago' : Math.floor(hours / 24) + ' d ago';
}
export function deriveDefensiveAlertView(data, now = Date.now()) {
  const lastAttemptMs = time(data?.lastAttemptAt, now);
  const checkedMs = time(data?.checkedAt, now);
  const latestAddedDate = validDate(data?.latestAddedDate, now);
  const count = data?.catalogCount;
  const haveData = checkedMs !== null && latestAddedDate !== null &&
    Number.isSafeInteger(count) && count > 0 && count <= 25_000;
  if (!haveData) return {
    status: 'unavailable', label: 'Unavailable',
    count: null, latestAddedDate: null, published: 'Not recorded',
    checked: 'No successful check',
    attempt: fmtTime(lastAttemptMs),
    description: 'The tracker has not obtained a valid catalog snapshot. CISA remains the authoritative source.'
  };
  const stale = data.status !== 'current' || now - checkedMs >= MAX_AGE_MS ||
    (lastAttemptMs !== null && lastAttemptMs > checkedMs);
  return {
    status: stale ? 'stale' : 'current',
    label: stale ? 'Last known data' : 'Catalog recently checked',
    count, latestAddedDate,
    published: fmtTime(time(data.catalogPublishedAt, now)),
    checked: fmtTime(checkedMs) + ' (' + ageLabel(checkedMs, now) + ')',
    attempt: fmtTime(lastAttemptMs),
    description: stale
      ? 'The information below is from the last successful check. A refresh may be delayed or unavailable. Use the official catalog for the newest guidance.'
      : 'CISA identifies vulnerabilities known to have been exploited. Catalog entries are not individual cyberattack reports. This summary updates about every six hours.'
  };
}
export function renderDefensiveAlerts(element, data, now = Date.now()) {
  if (!element) return;
  const v = deriveDefensiveAlertView(data, now);
  // All interpolated values come from fixed labels, number and date formatting.
  // The source URL is a constant, never accepted from remote report data.
  const signature = JSON.stringify(v);
  if (lastRendered.get(element) === signature) return;
  // Repeated refreshes must not interrupt keyboard focus on the source link.
  const previousFocus = typeof document !== 'undefined' &&
    element.contains?.(document.activeElement) && document.activeElement?.matches?.('.defensive-alerts-link');
  element.innerHTML = `
    <div class="defensive-alerts-header">
      <div>
        <div class="defensive-alerts-eyebrow">OFFICIAL DEFENSIVE GUIDANCE</div>
        <h2 id="defensive-alerts-heading">CISA KEV catalog</h2>
      </div>
      <span class="defensive-alerts-status is-${v.status}">${v.label}</span>
    </div>
    <p class="defensive-alerts-description">${v.description}</p>
    <div class="defensive-alerts-stats">
      <div><span>CATALOG ENTRIES</span><strong>${v.count === null ? '—' : v.count.toLocaleString('en-US')}</strong></div>
      <div><span>MOST RECENT ADDITION (UTC)</span><strong>${v.latestAddedDate || '—'}</strong></div>
    </div>
    <dl class="defensive-alerts-dates">
      <div><dt>Catalog publication</dt><dd>${v.published}</dd></div>
      <div><dt>Tracker last successful check</dt><dd>${v.checked}</dd></div>
      <div><dt>Tracker last check attempt</dt><dd>${v.attempt}</dd></div>
    </dl>
    <div class="defensive-alerts-actions">
      <h3>Protect systems you administer</h3>
      <ul>
        <li>Review the official catalog and applicable vendor guidance.</li>
        <li>Apply supported security updates and enable multi-factor authentication.</li>
        <li>Maintain an up-to-date asset inventory, monitor for unusual activity and follow official guidance where no mitigation is available.</li>
      </ul>
    </div>
    <a class="defensive-alerts-link" href="${CATALOG_URL}" target="_blank" rel="noopener noreferrer">Open official CISA catalog ↗</a>
    <a class="defensive-alerts-link" href="https://www.cisa.gov/news-events/cybersecurity-advisories" target="_blank" rel="noopener noreferrer">Official security advisories ↗</a>
    <a class="defensive-alerts-link" href="https://www.cisa.gov/secure-our-world" target="_blank" rel="noopener noreferrer">Protect yourself online ↗</a>
  `;
  lastRendered.set(element, signature);
  if (previousFocus) element.querySelector?.('.defensive-alerts-link')?.focus({preventScroll:true});
}
