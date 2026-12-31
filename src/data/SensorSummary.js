// DShield aggregate records only. All figures refer to one source's
// observations of network traffic, never unique hacks/people.
export const SENSOR_SOURCE_ID = 'sans-isc-dshield-daily';
export const SENSOR_API = 'https://isc.sans.edu/api/dailysummary';
export const SENSOR_ATTRIBUTION = 'SANS Technology Institute, Internet Storm Center (DShield)';
export const SENSOR_SOURCE_URL = 'https://isc.sans.edu/';
export const SENSOR_LICENSE_URL = 'https://creativecommons.org/licenses/by-nc-sa/4.0/';
export const SENSOR_API_DOCS = 'https://isc.sans.edu/api/';
export const SENSOR_INTERVAL_MS = 60 * 60 * 1000;
const DAY_MS = 24 * SENSOR_INTERVAL_MS;
export const SENSOR_WINDOW_DAYS = 7;

export function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
    && new Date(Date.parse(value + 'T00:00:00Z')).toISOString().slice(0, 10) === value;
}
function validInstant(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value;
}
const asCount = value => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid aggregate count');
  return value;
};
export function utcDateWindow(now = Date.now()) {
  const end = Math.floor(now / DAY_MS) * DAY_MS;
  return Array.from({ length: SENSOR_WINDOW_DAYS }, (_, index) =>
    new Date(end - (SENSOR_WINDOW_DAYS - 1 - index) * DAY_MS).toISOString().slice(0, 10));
}
/** Read only documented date/count fields. Accept records or documented reports
 * naming, require all daily counts, strip all unrelated properties. Empty
 * responses are treated as unavailable, not synthesized zeros. */
export function normalizeDShieldRows(value, now = Date.now()) {
  if (!Array.isArray(value) || !value.length || value.length > SENSOR_WINDOW_DAYS) throw new Error('Unexpected DShield summary');
  const window = new Set(utcDateWindow(now));
  const byDate = new Map();
  for (const row of value) {
    if (!row || typeof row !== 'object' || !validDate(row.date) || !window.has(row.date) || byDate.has(row.date)) {
      throw new Error('Invalid or duplicate aggregate date');
    }
    byDate.set(row.date, {
      date: row.date,
      records: asCount(row.records ?? row.reports),
      sources: asCount(row.sources),
      targets: asCount(row.targets)
    });
  }
  return [...byDate.values()].sort((a,b) => a.date.localeCompare(b.date));
}
/** Validate and reconstruct the published aggregate summary. Null indicates
 * unavailable/unsupported; no untrusted HTML or extra fields are passed through. */
export function validateSensorSummary(value) {
  if (!value || typeof value !== 'object' || value.source !== SENSOR_SOURCE_ID || !validInstant(value.lastAttemptAt)) return null;
  if (!['ok','error'].includes(value.status)) return null;
  const lastSuccessAt = value.lastSuccessAt === null ? null : (validInstant(value.lastSuccessAt) ? value.lastSuccessAt : undefined);
  if (lastSuccessAt === undefined || (lastSuccessAt && Date.parse(lastSuccessAt) > Date.parse(value.lastAttemptAt))) return null;
  let rows = [];
  try {
    if (lastSuccessAt) rows = normalizeDShieldRows(value.rows, Date.parse(lastSuccessAt));
    else if (!Array.isArray(value.rows) || value.rows.length > 0) return null;
  } catch { return null; }
  if (value.status === 'ok' && (!lastSuccessAt || rows.length === 0 || value.lastAttemptAt !== lastSuccessAt)) return null;
  const retryAfterAt = validInstant(value.retryAfterAt) && Date.parse(value.retryAfterAt) > Date.parse(value.lastAttemptAt)
    && Date.parse(value.retryAfterAt) - Date.parse(value.lastAttemptAt) <= 7*DAY_MS ? value.retryAfterAt : null;
  return {
    source: SENSOR_SOURCE_ID,
    status: value.status,
    lastAttemptAt: value.lastAttemptAt,
    lastSuccessAt,
    retryAfterAt,
    rows
  };
}

export function sensorSummaryStatus(value, now = Date.now()) {
  const summary = validateSensorSummary(value);
  if (!summary) return { state:'unavailable', summary:null };
  if (!summary.rows.length) return { state:'unavailable', summary };
  const age = now - Date.parse(summary.lastSuccessAt);
  const latest = summary.rows.at(-1).date;
  const sourceAgeDays = (Math.floor(now/DAY_MS)*DAY_MS - Date.parse(latest+'T00:00:00Z')) / DAY_MS;
  const stale = age < -5*60*1000 || age > 2*SENSOR_INTERVAL_MS || sourceAgeDays < 0 || sourceAgeDays > 1;
  return { state: summary.status === 'error' ? 'cached' : stale ? 'stale' : 'current', summary };
}
