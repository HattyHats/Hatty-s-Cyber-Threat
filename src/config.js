/**
 * ThreatSphere 3D - Browser display configuration.
 * City hubs are permanent reference points on the globe.
 * Incident colors are categorical by report type, not a severity score.
 */

export const INCIDENT_TYPES = {
  RANSOMWARE: {
    label: 'RANSOMWARE',
    colorHex: 0xff0055,
    color: '#ff0055',
    badgeClass: 'badge-critical'
  },
  BREACH: {
    label: 'BREACH',
    colorHex: 0xff6600,
    color: '#ff6600',
    badgeClass: 'badge-high'
  },
  CYBERATTACK: {
    label: 'CYBERATTACK',
    colorHex: 0xffcc00,
    color: '#ffcc00',
    badgeClass: 'badge-medium'
  }
};

export const CITIES = [
  // North America
  { name: 'Washington, D.C.', country: 'United States', code: 'US', lat: 38.9072, lon: -77.0369 },
  { name: 'New York', country: 'United States', code: 'US', lat: 40.7128, lon: -74.0060 },
  { name: 'San Francisco', country: 'United States', code: 'US', lat: 37.7749, lon: -122.4194 },
  { name: 'Chicago', country: 'United States', code: 'US', lat: 41.8781, lon: -87.6298 },
  { name: 'Seattle', country: 'United States', code: 'US', lat: 47.6062, lon: -122.3321 },
  { name: 'Ottawa', country: 'Canada', code: 'CA', lat: 45.4215, lon: -75.6972 },
  { name: 'Toronto', country: 'Canada', code: 'CA', lat: 43.6532, lon: -79.3832 },
  { name: 'Mexico City', country: 'Mexico', code: 'MX', lat: 19.4326, lon: -99.1332 },

  // Europe
  { name: 'London', country: 'United Kingdom', code: 'GB', lat: 51.5074, lon: -0.1278 },
  { name: 'Paris', country: 'France', code: 'FR', lat: 48.8566, lon: 2.3522 },
  { name: 'Berlin', country: 'Germany', code: 'DE', lat: 52.5200, lon: 13.4050 },
  { name: 'Frankfurt', country: 'Germany', code: 'DE', lat: 50.1109, lon: 8.6821 },
  { name: 'Kyiv', country: 'Ukraine', code: 'UA', lat: 50.4501, lon: 30.5234 },
  { name: 'Moscow', country: 'Russia', code: 'RU', lat: 55.7558, lon: 37.6173 },
  { name: 'St. Petersburg', country: 'Russia', code: 'RU', lat: 59.9343, lon: 30.3351 },
  { name: 'Warsaw', country: 'Poland', code: 'PL', lat: 52.2297, lon: 21.0122 },
  { name: 'Amsterdam', country: 'Netherlands', code: 'NL', lat: 52.3676, lon: 4.9041 },
  { name: 'Stockholm', country: 'Sweden', code: 'SE', lat: 59.3293, lon: 18.0686 },
  { name: 'Tallinn', country: 'Estonia', code: 'EE', lat: 59.4370, lon: 24.7536 },
  { name: 'Helsinki', country: 'Finland', code: 'FI', lat: 60.1699, lon: 24.9384 },
  { name: 'Zurich', country: 'Switzerland', code: 'CH', lat: 47.3769, lon: 8.5417 },
  { name: 'Brussels', country: 'Belgium', code: 'BE', lat: 50.8503, lon: 4.3517 },
  { name: 'Rome', country: 'Italy', code: 'IT', lat: 41.9028, lon: 12.4964 },
  { name: 'Madrid', country: 'Spain', code: 'ES', lat: 40.4168, lon: -3.7038 },

  // Asia-Pacific
  { name: 'Beijing', country: 'China', code: 'CN', lat: 39.9042, lon: 116.4074 },
  { name: 'Shanghai', country: 'China', code: 'CN', lat: 31.2304, lon: 121.4737 },
  { name: 'Shenzhen', country: 'China', code: 'CN', lat: 22.5431, lon: 114.0579 },
  { name: 'Tokyo', country: 'Japan', code: 'JP', lat: 35.6762, lon: 139.6503 },
  { name: 'Osaka', country: 'Japan', code: 'JP', lat: 34.6937, lon: 135.5023 },
  { name: 'Seoul', country: 'South Korea', code: 'KR', lat: 37.5665, lon: 126.9780 },
  { name: 'Pyongyang', country: 'North Korea', code: 'KP', lat: 39.0392, lon: 125.7625 },
  { name: 'Taipei', country: 'Taiwan', code: 'TW', lat: 25.0330, lon: 121.5654 },
  { name: 'Singapore', country: 'Singapore', code: 'SG', lat: 1.3521, lon: 103.8198 },
  { name: 'Sydney', country: 'Australia', code: 'AU', lat: -33.8688, lon: 151.2093 },
  { name: 'Canberra', country: 'Australia', code: 'AU', lat: -35.2809, lon: 149.1300 },
  { name: 'New Delhi', country: 'India', code: 'IN', lat: 28.6139, lon: 77.2090 },
  { name: 'Mumbai', country: 'India', code: 'IN', lat: 19.0760, lon: 72.8777 },
  { name: 'Bangkok', country: 'Thailand', code: 'TH', lat: 13.7563, lon: 100.5018 },
  { name: 'Jakarta', country: 'Indonesia', code: 'ID', lat: -6.2088, lon: 106.8456 },
  { name: 'Manila', country: 'Philippines', code: 'PH', lat: 14.5995, lon: 120.9842 },

  // Middle East
  { name: 'Tel Aviv', country: 'Israel', code: 'IL', lat: 32.0853, lon: 34.7818 },
  { name: 'Tehran', country: 'Iran', code: 'IR', lat: 35.6892, lon: 51.3890 },
  { name: 'Riyadh', country: 'Saudi Arabia', code: 'SA', lat: 24.7136, lon: 46.6753 },
  { name: 'Dubai', country: 'UAE', code: 'AE', lat: 25.2048, lon: 55.2708 },
  { name: 'Ankara', country: 'Turkey', code: 'TR', lat: 39.9334, lon: 32.8597 },
  { name: 'Doha', country: 'Qatar', code: 'QA', lat: 25.2854, lon: 51.5310 },

  // Latin America & Africa
  { name: 'São Paulo', country: 'Brazil', code: 'BR', lat: -23.5505, lon: -46.6333 },
  { name: 'Buenos Aires', country: 'Argentina', code: 'AR', lat: -34.6037, lon: -58.3816 },
  { name: 'Santiago', country: 'Chile', code: 'CL', lat: -33.4489, lon: -70.6693 },
  { name: 'Bogota', country: 'Colombia', code: 'CO', lat: 4.7110, lon: -74.0721 },
  { name: 'Johannesburg', country: 'South Africa', code: 'ZA', lat: -26.2041, lon: 28.0473 },
  { name: 'Cairo', country: 'Egypt', code: 'EG', lat: 30.0444, lon: 31.2357 },
  { name: 'Lagos', country: 'Nigeria', code: 'NG', lat: 6.5244, lon: 3.3792 },
  { name: 'Nairobi', country: 'Kenya', code: 'KE', lat: -1.2921, lon: 36.8219 }
];


// Optional hosted report collector. Leave blank until its HTTPS endpoint is
// verified. GitHub Pages continues to load its own archive regardless.
export const LIVE_COLLECTOR_URL = 'https://hatty-s-cyber-threat.onrender.com/data/snapshot.json';

export function configuredCollectorUrl(location = globalThis.location, configured = LIVE_COLLECTOR_URL) {
  if (!location) return '';
  const isLocal = ['127.0.0.1','localhost','[::1]'].includes(location.hostname);
  let candidate = typeof configured === 'string' ? configured.trim() : '';
  // Loopback-only test override; public visitors cannot inject a collector.
  if (isLocal) {
    const dev = new URLSearchParams(location.search || '').get('collector');
    if (dev) candidate = dev;
  }
  if (!candidate) return '';
  try {
    const url = new URL(candidate);
    if (url.username || url.password || url.hash || url.search || url.pathname !== '/data/snapshot.json') return '';
    const hosted = url.protocol === 'https:' && /^[a-z0-9-]+\.onrender\.com$/i.test(url.hostname) && !url.port;
    const loopback = isLocal && url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname);
    if (!hosted && !loopback) return '';
    // Local same-origin overrides keep ordinary static preview behavior.
    // The configured hosted app must also use the bandwidth-efficient collector.
    return loopback && url.origin === location.origin ? '' : url.href;
  } catch { return ''; }
}

// The hosted site's archive fallback comes from GitHub Pages, not another
// full download from Render. All other origins retain their local archive.
export function configuredFeedOptions(location = globalThis.location, configured = LIVE_COLLECTOR_URL) {
  const collectorUrl = configuredCollectorUrl(location, configured);
  const hostedRoot = collectorUrl && location?.protocol === 'https:' &&
    new URL(collectorUrl).origin === location.origin;
  return {
    collectorUrl,
    ...(hostedRoot ? { snapshotUrl: 'https://hattyhats.github.io/Hatty-s-Cyber-Threat/data/snapshot.json' } : {})
  };
}
