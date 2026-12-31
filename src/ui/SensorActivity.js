import {
  sensorSummaryStatus, utcDateWindow, SENSOR_ATTRIBUTION,
  SENSOR_SOURCE_URL, SENSOR_LICENSE_URL, SENSOR_API_DOCS
} from '../data/SensorSummary.js';

const formatter = new Intl.NumberFormat('en-US');
const formatUTC = value => value ? value.slice(0,16).replace('T',' ') + ' UTC' : 'Not yet available';
function node(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}
function link(label, url) {
  const el = node('a','sensor-attribution-link',label);
  el.href = url; el.target = '_blank'; el.rel = 'noopener noreferrer';
  return el;
}
function card(label, value, description) {
  const el = node('div','sensor-metric');
  el.append(node('span','sensor-metric-title',label),node('strong','',value),node('span','sensor-metric-caption',description));
  return el;
}
/** Render into an independent sensor activity section. Does not mutate
 * Reported Incidents data, filters, globe markers, or source status. */
export function renderSensorSummary(el, payload, now = Date.now()) {
  if (!el) return;
  const { state, summary } = sensorSummaryStatus(payload, now);
  // Preserve expanded details and scroll position on identical re-renders.
  const oldDetails = el.querySelector('details.sensor-explainer');
  const wasExpanded = oldDetails?.open === true;
  el.classList.add('sensor-panel');
  const title = node('div','sensor-heading');
  title.append(node('h2','','Network sensor activity'),node('span',`sensor-state sensor-state-${state}`,
    ({current:'Source checked',cached:'Cached data',stale:'Delayed data',unavailable:'Unavailable'})[state]));
  const explanation = node('p','sensor-note','Separate from the incident feed: actual aggregate firewall/sensor observations. These figures are packets reported, not confirmed attacks, hacked devices, or worldwide totals.');
  const content = [title, explanation];
  if (summary?.rows.length) {
    const latest = summary.rows.at(-1);
    const today = new Date(now).toISOString().slice(0,10);
    content.push(node('p','sensor-period',`${latest.date} UTC · ${latest.date === today ? 'Day-to-date, provisional' : 'Daily source summary'}`));
    const stats = node('div','sensor-metric-grid');
    stats.append(
      card('Packets reported',formatter.format(latest.records),'Source-reported observations'),
      card('Source IPs',formatter.format(latest.sources),'Distinct origins for this day'),
      card('Target IPs',formatter.format(latest.targets),'Distinct destinations for this day')
    );
    content.push(stats);
    const previous = summary.rows.filter(row => row.date < today).at(-1);
    if (latest.date === today && previous) {
      const context = node('div', 'sensor-previous-day');
      context.append(node('span', '', 'Previous reported date · ' + previous.date + ' UTC'),
        node('strong', '', formatter.format(previous.records) + ' packets'));
      content.push(context, node('p','sensor-note sensor-provisional','The current UTC day may be incomplete or delayed. Do not interpret the difference as a change in actual attack volume.'));
    }
    content.push(node('h3','','Reported packets · 7 UTC dates'));
    const dates = utcDateWindow(Date.parse(summary.lastSuccessAt));
    const byDate = new Map(summary.rows.map(row => [row.date,row]));
    const maximum = Math.max(1,...summary.rows.map(row=>row.records));
    const chart = node('div','sensor-chart');
    chart.setAttribute('role','img');
    chart.setAttribute('aria-label',dates.map(date=>`${date}: ${byDate.has(date) ? formatter.format(byDate.get(date).records)+' packets reported' : 'no data supplied'}`).join('; '));
    for (const date of dates) {
      const row = byDate.get(date);
      const column = node('div','sensor-chart-column');
      const count = node('span','sensor-chart-count',row ? new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:1}).format(row.records) : '—');
      const track = node('div','sensor-chart-track');
      if (row) {
        const bar = node('div','sensor-chart-bar');
        bar.style.height = `${100*row.records/maximum}%`;
        track.append(bar);
      } else track.classList.add('sensor-chart-missing');
      column.title = `${date} UTC: ${row ? formatter.format(row.records)+' packets reported' : 'no data supplied'}`;
      column.append(count,track,node('span','sensor-chart-date',date.slice(5)));
      chart.append(column);
    }
    content.push(chart);
    if (state === 'cached') content.push(node('p','sensor-warning','The most recent source request failed. Retaining the last good dated summary.'));
    if (state === 'stale') content.push(node('p','sensor-warning','The most recent available source summary is delayed; no activity is inferred.'));
  } else content.push(node('p','sensor-warning','No valid sensor aggregate is available yet. No estimates or sample numbers are displayed.'));
  const timing = node('div','sensor-timing');
  timing.append(node('span','',`Last source attempt: ${formatUTC(summary?.lastAttemptAt)}`),node('span','',`Last successful fetch: ${formatUTC(summary?.lastSuccessAt)}`));
  content.push(timing);
  const details = node('details','sensor-explainer');
  details.open = wasExpanded;
  details.append(node('summary','','About these figures'),node('p','','The provider publishes daily totals and may update the current day during collection. This dashboard attempts retrieval no more than once per hour, as a best-effort feed. Missing dates remain blank. Individual identities, exact places, attack paths and compromise status are not provided by the aggregate feed, so no geographic markers are drawn from these figures.'));
  const attribution = node('p','sensor-attribution');
  attribution.append('Data source: ',link(SENSOR_ATTRIBUTION,SENSOR_SOURCE_URL),' · ',link('API documentation',SENSOR_API_DOCS),' · ',link('CC BY-NC-SA 4.0',SENSOR_LICENSE_URL),'. Data presented as daily aggregate cards/chart, not resold.');
  details.append(attribution);
  content.push(details);
  el.replaceChildren(...content);
}
