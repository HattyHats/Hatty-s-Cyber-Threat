/** UI presentation only: arrivals are supplied by the real snapshot adapter.
 * No timer generates events. One bounded pulse per estimated location. */
import { coordinateKey, publishedTime, isClaim } from './Observatory.js?v=27';
import { countryLandPoint } from '../telemetry/shared/locations.js?v=27';

export function isCanonicalMapLocation(location) {
  const anchor = countryLandPoint(location?.countryCode);
  return Boolean(anchor && location.mapPrecision === 'country' && location.lat === anchor.lat && location.lon === anchor.lon);
}

export function summarizeArrivalBatch(arrivals) {
  if (!Array.isArray(arrivals)) return null;
  const unique = new Map();
  for (const report of arrivals) {
    if (typeof report?.id === 'string' && publishedTime(report) !== null && !unique.has(report.id)) unique.set(report.id, report);
  }
  const sorted = [...unique.values()].sort((a, b) => publishedTime(b) - publishedTime(a));
  if (!sorted.length) return null;
  const coordinates = new Set(), pulseIds = [];
  for (const report of sorted) {
    const key = isCanonicalMapLocation(report.location) ? coordinateKey(report) : null;
    if (!key || coordinates.has(key)) continue;
    coordinates.add(key);
    pulseIds.push(report.id);
    if (pulseIds.length === 8) break;
  }
  return {
    latest: sorted[0],
    latestIsClaim: isClaim(sorted[0]),
    count: sorted.length,
    claims: sorted.filter(isClaim).length,
    pulseIds
  };
}

export function watchCadenceLabel(state, requested) {
  if (!state) return requested ? 'Waiting for collector' : 'Every 60s';
  if (state.enabled === false) return 'Collector unavailable';
  if (state.paused) return 'Paused in background';
  if (state.checking && !state.ready) return 'Connecting…';
  const seconds = Math.max(15, Math.round((Number(state.intervalMs) || 60000) / 1000));
  if (requested && (state.syncMode !== 'incremental' || seconds !== 15)) return `Waiting · ${seconds}s`;
  return `Every ${seconds}s · visible`;
}

// A publisher may publish before the last archive update but post the item to
// its feed later. Use the collector's first observation, not the event date.
export function isNewArchiveArrival(report, previousGeneration, now = Date.now()) {
  if (['browser-direct','remote-collector'].includes(report?.source?.retrieval)) return false;
  const published = publishedTime(report);
  const firstSeen = typeof report?.firstSeenAt === 'string' ? Date.parse(report.firstSeenAt) : NaN;
  return Number.isFinite(previousGeneration) && Number.isFinite(firstSeen) && firstSeen >= previousGeneration &&
    firstSeen <= now && published !== null && published <= now && published >= now - 86_400_000;
}
