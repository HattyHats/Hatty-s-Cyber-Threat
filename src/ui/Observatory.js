import { isOfficialDisclosure } from './Disclosure.js?v=27';
/** Observatory summaries are counts of retained report records, never estimates
 * of unique incidents or attack volumes. Unknown dates remain unknown. */
export const FILTER_DEFAULTS = Object.freeze({ window: 'all', verification: 'all', country: 'all' });
const DAY = 86_400_000;
export function publishedTime(incident) {
  const value = incident?.reportedAt;
  if (typeof value !== 'string' || !value.trim()) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}
export function countryKey(incident) {
  return incident?.location?.countryCode || incident?.countryCode || 'unknown';
}
export function coordinateKey(incident) {
  const lat = incident?.location?.lat, lon = incident?.location?.lon;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat)>90 || Math.abs(lon)>180) return null;
  return `${lat.toFixed(2)},${lon.toFixed(2)}`;
}
export function isClaim(incident) {
  return incident?.verification?.status === 'unverified-claim' || incident?.kind === 'ransomware_claim';
}
export function matchesObservatory(incident, filters = FILTER_DEFAULTS, now = Date.now()) {
  const time = publishedTime(incident);
  if (filters.window === 'unknown' && time !== null) return false;
  if (filters.window !== 'all' && filters.window !== 'unknown') {
    const days = Number(filters.window);
    if (!Number.isFinite(days) || time === null || time < now - days * DAY || time > now) return false;
  }
  if (filters.verification === 'official' && !isOfficialDisclosure(incident)) return false;
  if (filters.verification === 'claims' && !isClaim(incident)) return false;
  if (filters.verification === 'reports' && (isClaim(incident) || incident?.verification?.status !== 'reported')) return false;
  if (filters.country !== 'all' && filters.country !== countryKey(incident)) return false;
  return true;
}
export function summarizeReports(incidents, now = Date.now()) {
  const regions = new Map();
  const types = new Map();
  const days = Array.from({ length: 7 }, (_, index) => ({
    day: new Date(Math.floor(now / DAY) * DAY - (6-index)*DAY).toISOString().slice(0,10),
    count: 0
  }));
  const dayIndex = new Map(days.map((bucket, i) => [bucket.day, i]));
  let claims = 0, reported = 0, official = 0, unknownDates = 0, unknownLocations = 0;
  for (const incident of incidents) {
    if (isClaim(incident)) claims++;
    else if (incident?.verification?.status === 'reported') reported++;
    if (isOfficialDisclosure(incident)) official++;
    const code = countryKey(incident);
    if (code === 'unknown') unknownLocations++;
    else {
      const label = incident?.location?.country || incident?.country || code;
      const region = regions.get(code) || { code, label, count: 0 };
      region.count++;
      regions.set(code, region);
    }
    const type = incident.kindGroup || 'OTHER';
    types.set(type, (types.get(type) || 0) + 1);
    const time = publishedTime(incident);
    if (time === null) unknownDates++;
    else if (time <= now) {
      const i = dayIndex.get(new Date(time).toISOString().slice(0, 10));
      if (i !== undefined) days[i].count++;
    }
  }
  return { total: incidents.length, claims, reported, official, unknownDates, unknownLocations, regions: [...regions.values()].sort((a,b)=>b.count-a.count || a.label.localeCompare(b.label)), types: [...types.entries()], days };
}
const fmt = number => number.toLocaleString('en-US');
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}

export class Observatory {
  constructor(container, { onChange = () => {}, onReset = () => {} } = {}) {
    this.container = container;
    this.filters = { ...FILTER_DEFAULTS };
    this.onChange = onChange;
    this.onReset = onReset;
    this.selects = Object.fromEntries(['window','verification','country'].map(name => [name, container.querySelector('#obs-'+name)]));
    this.count = container.querySelector('.obs-count');
    this.summary = container.querySelector('.obs-summary');
    this.chart = container.querySelector('.obs-chart');
    this.regions = container.querySelector('.obs-regions');
    this.types = container.querySelector('.obs-types');
    this.coverage = container.querySelector('.obs-coverage');
    for (const [name, select] of Object.entries(this.selects)) {
      select.addEventListener('change', () => {
        this.filters[name] = select.value;
        this.onChange({ ...this.filters });
      });
    }
    container.querySelector('.obs-clear').addEventListener('click', () => {
      this.filters = { ...FILTER_DEFAULTS };
      for (const [name, select] of Object.entries(this.selects)) select.value = this.filters[name];
      this.onReset({ ...this.filters });
    });
  }
  reset() {
    this.filters = { ...FILTER_DEFAULTS };
    for (const [name, select] of Object.entries(this.selects)) select.value = this.filters[name];
  }
  setDataset(incidents) {
    const select = this.selects.country;
    const previous = this.filters.country;
    const records = summarizeReports(incidents).regions.sort((a,b)=>a.label.localeCompare(b.label));
    const options = [new Option('All countries','all'), new Option('Location unknown','unknown'), ...records.map(r=>new Option(r.label,r.code))];
    if (!options.some(option=>option.value === previous)) options.push(new Option('No longer in retained records',previous));
    select.replaceChildren(...options);
    select.value = previous;
  }
  render(incidents, datasetCount, markerStats) {
    const data = summarizeReports(incidents);
    this.count.textContent = `${fmt(data.total)} / ${fmt(datasetCount)} reports`;
    this.summary.replaceChildren(
      ...[['Public reports', data.reported],['Unverified claims',data.claims],['No publication time',data.unknownDates],['Unknown location',data.unknownLocations]].map(([label,num]) => {
        const box = el('div','obs-metric');
        box.append(el('strong','',fmt(num)),el('span','',label));
        return box;
      })
    );
    const officialButton = el('button','obs-official-filter',`Official disclosures · ${fmt(data.official)} in view →`);
    officialButton.type = 'button';
    officialButton.title = 'Browse all notices separately by submission date';
    officialButton.addEventListener('click',()=>{
      this.filters = { ...FILTER_DEFAULTS, verification:'official' };
      for (const [name, select] of Object.entries(this.selects)) select.value = this.filters[name];
      this.onReset({ ...this.filters });
    });
    this.summary.append(officialButton);
    const max = Math.max(1,...data.days.map(bucket=>bucket.count));
    const bars = data.days.map(bucket=>{
      const cell = el('div','obs-bar-cell');
      const track = el('div','obs-bar-track');
      const bar = el('div','obs-bar');
      bar.style.height = `${bucket.count / max * 100}%`;
      track.append(bar);
      cell.append(el('span','obs-bar-value',fmt(bucket.count)),track,el('span','obs-bar-day',bucket.day.slice(5)));
      cell.title = `${bucket.day} UTC: ${fmt(bucket.count)} reports`;
      return cell;
    });
    this.chart.replaceChildren(...bars);
    this.chart.setAttribute('aria-label', data.days.map(x=>`${x.day} UTC: ${x.count} reports`).join('; '));
    const shownRegions = data.regions.slice(0,6);
    this.regions.replaceChildren(...(shownRegions.length ? shownRegions.map(region=>{
      const button = el('button','obs-region');
      button.type = 'button';
      button.title = `Filter to ${region.label}`;
      button.append(el('span','',region.label),el('strong','',fmt(region.count)));
      button.addEventListener('click',()=>{
        this.filters.country = region.code;
        this.selects.country.value = region.code;
        this.onChange({ ...this.filters });
      });
      return button;
    }) : [el('p','obs-empty','No stated countries in this view.')]));
    const labels = { RANSOMWARE:'Ransomware', BREACH:'Data breaches', CYBERATTACK:'Cyberattacks', OTHER:'Other' };
    this.types.replaceChildren(...(data.types.length ? data.types.sort((a,b)=>b[1]-a[1]).map(([type,count])=>el('span','obs-type',`${labels[type] || 'Other'} · ${fmt(count)}`)) : [el('span','obs-empty','No reports in this view.')]));
    this.coverage.textContent = markerStats
      ? `${fmt(markerStats.plottedReports)} reports in ${fmt(markerStats.displayedClusters)} plotted clusters of ${fmt(markerStats.totalClusters)} known-coordinate clusters. ${fmt(incidents.length - markerStats.locatedReports)} without usable coordinates.`
      : 'Map coverage unavailable.';
  }
}
