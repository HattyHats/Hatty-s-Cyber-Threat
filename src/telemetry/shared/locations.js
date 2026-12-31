/**
 * Location matching for reported incidents.
 *
 * A report often names a country, a region, or a city. We keep that precision
 * explicit so the UI never presents a country centroid as an exact address.
 */

import { COUNTRIES, COUNTRIES_BY_CODE, COUNTRIES_BY_CODE3 } from './countries.js';
import { COUNTRY_LAND_POINTS } from './country-land-points.js?v=26';

const MAP_NOTE = 'The marker is a representative land point in the affected country, not the organization, incident address or exact city.';
const COUNTRY_SOURCE_IDS = new Set(['ransomware-live-claims', 'ransomware-live-attacks']);
/** Validate and retrieve a country map anchor. No numeric coercion, no (0,0)
 * fallback, no guessed geography when the mapped unit is unsupported. */
export function countryLandPoint(code) {
  const key = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (!/^[A-Z]{2,3}$/.test(key)) return null;
  const country = COUNTRIES_BY_CODE[key] || COUNTRIES_BY_CODE3[key];
  if (!country || !Object.hasOwn(COUNTRY_LAND_POINTS, country.code)) return null;
  const [lat,lon] = COUNTRY_LAND_POINTS[country.code];
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
    && !(lat === 0 && lon === 0) ? {country,lat,lon} : null;
}

const PRECISION_RANK = { city: 3, region: 2, country: 1 };

/** Cities with coordinates we know exactly. */
const CITY_PLACES = [
  ['Washington, D.C.', 'US', 38.9072, -77.0369],
  ['New York', 'US', 40.7128, -74.0060],
  ['San Francisco', 'US', 37.7749, -122.4194],
  ['Chicago', 'US', 41.8781, -87.6298],
  ['Seattle', 'US', 47.6062, -122.3321],
  ['Los Angeles', 'US', 34.0522, -118.2437],
  ['San Diego', 'US', 32.7157, -117.1611],
  ['San Jose', 'US', 37.3382, -121.8863],
  ['Sacramento', 'US', 38.5816, -121.4944],
  ['Oxnard', 'US', 34.1975, -119.1771],
  ['Orange County', 'US', 33.7175, -117.8311],
  ['Phoenix', 'US', 33.4484, -112.0740],
  ['Denver', 'US', 39.7392, -104.9903],
  ['Dallas', 'US', 32.7767, -96.7970],
  ['Houston', 'US', 29.7604, -95.3698],
  ['Austin', 'US', 30.2672, -97.7431],
  ['Atlanta', 'US', 33.7490, -84.3880],
  ['Miami', 'US', 25.7617, -80.1918],
  ['Boston', 'US', 42.3601, -71.0589],
  ['Philadelphia', 'US', 39.9526, -75.1652],
  ['Detroit', 'US', 42.3314, -83.0458],
  ['Minneapolis', 'US', 44.9778, -93.2650],
  ['Omaha', 'US', 41.2565, -95.9345],
  ['Spokane', 'US', 47.6588, -117.4260],
  ['St. Louis', 'US', 38.6270, -90.1994],
  ['Kansas City', 'US', 39.0997, -94.5786],
  ['Las Vegas', 'US', 36.1699, -115.1398],
  ['Portland', 'US', 45.5152, -122.6784],
  ['Ottawa', 'CA', 45.4215, -75.6972],
  ['Toronto', 'CA', 43.6532, -79.3832],
  ['Montreal', 'CA', 45.5019, -73.5674],
  ['Vancouver', 'CA', 49.2827, -123.1207],
  ['Calgary', 'CA', 51.0447, -114.0719],
  ['Halifax', 'CA', 44.6488, -63.5752],
  ['Mexico City', 'MX', 19.4326, -99.1332],
  ['London', 'GB', 51.5074, -0.1278],
  ['Manchester', 'GB', 53.4808, -2.2426],
  ['Birmingham', 'GB', 52.4862, -1.8904],
  ['Glasgow', 'GB', 55.8642, -4.2518],
  ['Edinburgh', 'GB', 55.9533, -3.1883],
  ['Belfast', 'GB', 54.5973, -5.9301],
  ['Dublin', 'IE', 53.3498, -6.2603],
  ['Paris', 'FR', 48.8566, 2.3522],
  ['Berlin', 'DE', 52.5200, 13.4050],
  ['Frankfurt', 'DE', 50.1109, 8.6821],
  ['Munich', 'DE', 48.1351, 11.5820],
  ['Kyiv', 'UA', 50.4501, 30.5234],
  ['Moscow', 'RU', 55.7558, 37.6173],
  ['St. Petersburg', 'RU', 59.9343, 30.3351],
  ['Warsaw', 'PL', 52.2297, 21.0122],
  ['Amsterdam', 'NL', 52.3676, 4.9041],
  ['Stockholm', 'SE', 59.3293, 18.0686],
  ['Tallinn', 'EE', 59.4370, 24.7536],
  ['Helsinki', 'FI', 60.1699, 24.9384],
  ['Zurich', 'CH', 47.3769, 8.5417],
  ['Geneva', 'CH', 46.2044, 6.1432],
  ['Brussels', 'BE', 50.8503, 4.3517],
  ['Rome', 'IT', 41.9028, 12.4964],
  ['Milan', 'IT', 45.4642, 9.1900],
  ['Madrid', 'ES', 40.4168, -3.7038],
  ['Barcelona', 'ES', 41.3874, 2.1686],
  ['Lisbon', 'PT', 38.7223, -9.1393],
  ['Vienna', 'AT', 48.2082, 16.3738],
  ['Prague', 'CZ', 50.0755, 14.4378],
  ['Budapest', 'HU', 47.4979, 19.0402],
  ['Bucharest', 'RO', 44.4268, 26.1025],
  ['Athens', 'GR', 37.9838, 23.7275],
  ['Copenhagen', 'DK', 55.6761, 12.5683],
  ['Oslo', 'NO', 59.9139, 10.7522],
  ['Beijing', 'CN', 39.9042, 116.4074],
  ['Shanghai', 'CN', 31.2304, 121.4737],
  ['Shenzhen', 'CN', 22.5431, 114.0579],
  ['Hong Kong', 'HK', 22.3193, 114.1694],
  ['Tokyo', 'JP', 35.6762, 139.6503],
  ['Osaka', 'JP', 34.6937, 135.5023],
  ['Seoul', 'KR', 37.5665, 126.9780],
  ['Pyongyang', 'KP', 39.0392, 125.7625],
  ['Taipei', 'TW', 25.0330, 121.5654],
  ['Singapore', 'SG', 1.3521, 103.8198],
  ['Kuala Lumpur', 'MY', 3.1390, 101.6869],
  ['Jakarta', 'ID', -6.2088, 106.8456],
  ['Bangkok', 'TH', 13.7563, 100.5018],
  ['Hanoi', 'VN', 21.0278, 105.8342],
  ['Ho Chi Minh City', 'VN', 10.8231, 106.6297],
  ['Manila', 'PH', 14.5995, 120.9842],
  ['Sydney', 'AU', -33.8688, 151.2093],
  ['Canberra', 'AU', -35.2809, 149.1300],
  ['Melbourne', 'AU', -37.8136, 144.9631],
  ['Brisbane', 'AU', -27.4698, 153.0251],
  ['Perth', 'AU', -31.9505, 115.8605],
  ['Auckland', 'NZ', -36.8485, 174.7633],
  ['Wellington', 'NZ', -41.2866, 174.7756],
  ['New Delhi', 'IN', 28.6139, 77.2090],
  ['Mumbai', 'IN', 19.0760, 72.8777],
  ['Bengaluru', 'IN', 12.9716, 77.5946],
  ['Tel Aviv', 'IL', 32.0853, 34.7818],
  ['Tehran', 'IR', 35.6892, 51.3890],
  ['Riyadh', 'SA', 24.7136, 46.6753],
  ['Dubai', 'AE', 25.2048, 55.2708],
  ['Ankara', 'TR', 39.9334, 32.8597],
  ['Istanbul', 'TR', 41.0082, 28.9784],
  ['Doha', 'QA', 25.2854, 51.5310],
  ['São Paulo', 'BR', -23.5505, -46.6333],
  ['Buenos Aires', 'AR', -34.6037, -58.3816],
  ['Santiago', 'CL', -33.4489, -70.6693],
  ['Bogota', 'CO', 4.7110, -74.0721],
  ['Lima', 'PE', -12.0464, -77.0428],
  ['Johannesburg', 'ZA', -26.2041, 28.0473],
  ['Cape Town', 'ZA', -33.9249, 18.4241],
  ['Cairo', 'EG', 30.0444, 31.2357],
  ['Lagos', 'NG', 6.5244, 3.3792],
  ['Nairobi', 'KE', -1.2921, 36.8219],
  ['Casablanca', 'MA', 33.5731, -7.5898],
  ['Karachi', 'PK', 24.8607, 67.0011],
  ['Dhaka', 'BD', 23.8103, 90.4125],
  ['Almaty', 'KZ', 43.2220, 76.8512],
  ['Tbilisi', 'GE', 41.7151, 44.8271],
  ['Beirut', 'LB', 33.8938, 35.5018],
  ['Baghdad', 'IQ', 33.3152, 44.3661],
  ['Amman', 'JO', 31.9454, 35.9284],
  ['Caracas', 'VE', 10.4806, -66.9036],
  ['Panama City', 'PA', 8.9824, -79.5199]
];

/** Regions and provinces mapped to their country centroid. */
const REGION_PLACES = [
  // United States (Georgia is omitted because it collides with the country).
  ['Alabama', 'US'], ['Alaska', 'US'], ['Arizona', 'US'], ['Arkansas', 'US'],
  ['California', 'US'], ['Colorado', 'US'], ['Connecticut', 'US'], ['Delaware', 'US'],
  ['Florida', 'US'], ['Hawaii', 'US'], ['Idaho', 'US'], ['Illinois', 'US'],
  ['Indiana', 'US'], ['Iowa', 'US'], ['Kansas', 'US'], ['Kentucky', 'US'],
  ['Louisiana', 'US'], ['Maine', 'US'], ['Maryland', 'US'], ['Massachusetts', 'US'],
  ['Michigan', 'US'], ['Minnesota', 'US'], ['Mississippi', 'US'], ['Missouri', 'US'],
  ['Montana', 'US'], ['Nebraska', 'US'], ['Nevada', 'US'], ['New Hampshire', 'US'],
  ['New Jersey', 'US'], ['New Mexico', 'US'], ['New York State', 'US'],
  ['North Carolina', 'US'], ['North Dakota', 'US'], ['Ohio', 'US'], ['Oklahoma', 'US'],
  ['Oregon', 'US'], ['Pennsylvania', 'US'], ['Puerto Rico', 'PR'], ['Rhode Island', 'US'],
  ['South Carolina', 'US'], ['South Dakota', 'US'], ['Tennessee', 'US'], ['Texas', 'US'],
  ['Utah', 'US'], ['Vermont', 'US'], ['Virginia', 'US'], ['Washington State', 'US'],
  ['West Virginia', 'US'], ['Wisconsin', 'US'], ['Wyoming', 'US'],
  // Canada
  ['Alberta', 'CA'], ['British Columbia', 'CA'], ['Manitoba', 'CA'],
  ['New Brunswick', 'CA'], ['Newfoundland', 'CA'], ['Nova Scotia', 'CA'],
  ['Ontario', 'CA'], ['Prince Edward Island', 'CA'], ['Quebec', 'CA'],
  ['Saskatchewan', 'CA'],
  // Australia
  ['New South Wales', 'AU'], ['Queensland', 'AU'], ['South Australia', 'AU'],
  ['Tasmania', 'AU'], ['Western Australia', 'AU'],
  // United Kingdom
  ['England', 'GB'], ['Scotland', 'GB'], ['Wales', 'GB'], ['Northern Ireland', 'GB'],
  // Other commonly named regions
  ['Bavaria', 'DE'], ['Catalonia', 'ES'], ['Lombardy', 'IT'], ['Tuscany', 'IT'],
  ['Flanders', 'BE'], ['Wallonia', 'BE'], ['Zurich Canton', 'CH'],
  ['KwaZulu-Natal', 'ZA'], ['Gauteng', 'ZA'], ['Western Cape', 'ZA'],
  ['Telangana', 'IN'], ['Maharashtra', 'IN'], ['Karnataka', 'IN'],
  ['Kerala', 'IN'], ['Tamil Nadu', 'IN'], ['Gujarat', 'IN']
];

const MANUAL_COUNTRY_ALIASES = {
  US: ['u s', 'u s a', 'us based', 'united states based'],
  GB: ['uk', 'u k', 'britain', 'british isles'],
  AE: ['uae', 'u a e'],
  KR: ['republic of korea', 'rok'],
  KP: ['dprk'],
  CZ: ['czech republic', 'czechia'],
  TR: ['turkiye', 'türkiye'],
  CI: ['cote d ivoire', 'ivory coast'],
  CD: ['drc', 'dr congo', 'democratic republic of congo'],
  CG: ['congo brazzaville'],
  RU: ['russian federation'],
  VN: ['viet nam'],
  LA: ['lao pdr'],
  SY: ['syrian arab republic'],
  IR: ['islamic republic of iran'],
  BO: ['plurinational state of bolivia'],
  VE: ['bolivarian republic of venezuela'],
  TZ: ['united republic of tanzania'],
  MD: ['republic of moldova'],
  MK: ['north macedonia'],
  SZ: ['eswatini', 'swaziland'],
  CV: ['cabo verde', 'cape verde'],
  TL: ['east timor', 'timor leste'],
  FM: ['micronesia'],
  PS: ['palestine', 'palestinian territories', 'west bank', 'gaza'],
  VA: ['vatican', 'vatican city'],
  BN: ['brunei darussalam']
};

export function normalizeText(value) {
  return String(value || '')
    .replace(/\bU\.S\.A\.?|\bU\.S\.|\bUSA\b|\bUS\b/g, ' United States ')
    .replace(/\bU\.K\.|\bUK\b/g, ' United Kingdom ')
    .replace(/\bU\.A\.E\.|\bUAE\b/g, ' United Arab Emirates ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`]/g, ' ')
    .replace(/&/g, ' and ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Names that collide with brands, first names, or other common words and would
// create false locations. "Victoria's Secret" was matching the Seychelles
// capital before this guard.
const AMBIGUOUS_ALIASES = new Set(['victoria']);

function buildAliasIndex() {
  const entries = [];
  const seen = new Map();

  const add = (rawAlias, data) => {
    const map = countryLandPoint(data.code);
    if (!map) return;
    // The text may name a specific region or city. Geometry is always an
    // independently validated *country* representative, not a victim site.
    data = { ...data, lat: map.lat, lon: map.lon };
    const norm = normalizeText(rawAlias);
    if (!norm || norm.length < 3 || rawAlias.length <= 2) return;
    // Skip pronouns and political blocs that are not countries.
    if (norm === 'us' || norm === 'un' || norm === 'eu') return;
    if (AMBIGUOUS_ALIASES.has(norm)) return;

    const existing = seen.get(norm);
    if (existing) {
      // Keep the more precise entry (city > region > country).
      if (PRECISION_RANK[data.precision] > PRECISION_RANK[existing.precision]) {
        entries[existing.index] = { norm, ...data };
        seen.set(norm, { index: existing.index, precision: data.precision });
      }
      return;
    }
    const index = entries.length;
    entries.push({ norm, ...data });
    seen.set(norm, { index, precision: data.precision });
  };

  // Curated cities first so they win over country/capital aliases.
  for (const [name, code, lat, lon] of CITY_PLACES) {
    const country = COUNTRIES_BY_CODE[code];
    if (!country) continue;
    add(name, {
      place: name,
      country: country.name,
      code: country.code,
      lat,
      lon,
      precision: 'city',
      note: 'City named in the report.'
    });
  }

  // Regions use the country centroid and say so.
  for (const [name, code] of REGION_PLACES) {
    const country = COUNTRIES_BY_CODE[code];
    if (!country) continue;
    add(name, {
      place: name,
      country: country.name,
      code: country.code,
      lat: country.lat,
      lon: country.lon,
      precision: 'region',
      note: 'Region named in the report. The map point is the country centroid.'
    });
  }

  // Country names, official names, alt spellings, and demonyms.
  for (const country of COUNTRIES) {
    for (const alias of country.aliases || []) {
      add(alias, {
        place: country.name,
        country: country.name,
        code: country.code,
        lat: country.lat,
        lon: country.lon,
        precision: 'country',
        note: 'Country named in the report. The map point is the country centroid.'
      });
    }
  }

  // Capitals not already covered by the curated city list.
  for (const country of COUNTRIES) {
    for (const capital of country.capital || []) {
      add(capital, {
        place: capital,
        country: country.name,
        code: country.code,
        lat: country.lat,
        lon: country.lon,
        precision: 'country',
        note: 'Capital city named in the report. The map point is the country centroid.'
      });
    }
  }

  // Manual aliases.
  for (const [code, aliases] of Object.entries(MANUAL_COUNTRY_ALIASES)) {
    const country = COUNTRIES_BY_CODE[code];
    if (!country) continue;
    for (const alias of aliases || []) {
      add(alias, {
        place: country.name,
        country: country.name,
        code: country.code,
        lat: country.lat,
        lon: country.lon,
        precision: 'country',
        note: 'Country named in the report. The map point is the country centroid.'
      });
    }
  }

  return entries;
}

const ALIAS_INDEX = buildAliasIndex();

// Words that usually mark the named country as the attacker, suspect, or
// origin rather than the victim. These matches are skipped so a headline like
// "Russian hackers hit British firm" plots the British victim, not Russia.
const ACTOR_WORDS = new Set([
  'hacker', 'hackers', 'attacker', 'attackers', 'gang', 'gangs',
  'cybercriminal', 'cybercriminals', 'criminal', 'criminals',
  'operative', 'operatives', 'suspect', 'suspects', 'national', 'nationals',
  'man', 'men', 'woman', 'women', 'couple', 'hacktivist', 'hacktivists',
  'spy', 'spies', 'actor', 'actors', 'affiliate', 'affiliates',
  'operator', 'operators', 'researcher', 'researchers', 'mercenary', 'mercenaries'
]);

// Words that usually follow the victim or target of an incident.
const VICTIM_WORDS = new Set([
  'firm', 'firms', 'company', 'companies', 'business', 'businesses',
  'retailer', 'retailers', 'retail', 'bank', 'banks', 'banking', 'agency', 'agencies',
  'department', 'departments', 'ministry', 'ministries', 'hospital', 'hospitals',
  'healthcare', 'clinic', 'clinics', 'school', 'schools', 'university', 'universities',
  'college', 'colleges', 'district', 'districts', 'organization', 'organizations',
  'organisation', 'organisations', 'government', 'governments', 'city', 'cities',
  'county', 'counties', 'state', 'states', 'town', 'towns', 'utility', 'utilities',
  'manufacturer', 'manufacturers', 'provider', 'providers', 'energy', 'telecom',
  'insurer', 'insurers', 'system', 'systems', 'service', 'services', 'police', 'tax',
  'chain', 'store', 'stores', 'giant', 'giants', 'maker', 'makers', 'supplier', 'suppliers',
  'municipality', 'port', 'airport', 'water', 'power', 'grid', 'network', 'networks',
  'website', 'websites', 'platform', 'platforms', 'account', 'accounts', 'subsidiary',
  'division', 'brand', 'brands', 'hotel', 'hotels', 'casino', 'casinos', 'airline', 'airlines',
  'rail', 'transport', 'defense', 'defence', 'contractor', 'contractors', 'nonprofit',
  'charity', 'library', 'museum', 'newspaper', 'broadcaster', 'media', 'publisher',
  'software', 'tech', 'technology', 'gaming'
]);

const ACTOR_BEFORE_RE = /(?:hackers?|attackers?|gangs?|operatives?|criminals?|cybercriminals?|suspects?|nationals?|spies|actors?)\s+(?:(?:based|operating)\s+)?(?:in|from|out of)\s*$/;
const ORIGIN_BEFORE_RE = /(?:linked|tied|attributed|connected|affiliated|traced)\s+(?:to|with)\s*$|(?:backed|sponsored|funded|controlled)\s+by\s*$|(?:according to|reported by|report by|coverage by|news from)\s*$/;
const PUBLISHER_COLLISIONS = /^(?:times|post|tribune|herald|daily|journal)\b/;
const LOCATION_RELATION_RE = /(?:\bin|\bat|\bacross|\bwithin)\s*$/;
const INCIDENT_CONTEXT_RE = /\b(?:cyberattack|cyber attack|security incident|breach|breached|hacked|ransomware|attack|attacked|intrusion|compromised|stolen|leaked|outage|disruption|hackers? (?:hit|target(?:ed|s)?))\b/;

function wordsAfterMatch(normalizedText, match, count = 3) {
  const rest = normalizedText.slice(match.index + match.entry.norm.length).trimStart();
  return rest ? rest.split(/\s+/, count) : [];
}

function isActorContext(normalizedText, match) {
  const before = normalizedText.slice(0, match.index);
  const after = normalizedText.slice(match.index + match.entry.norm.length).trimStart();
  if (ACTOR_BEFORE_RE.test(before) || ORIGIN_BEFORE_RE.test(before) || PUBLISHER_COLLISIONS.test(after)) return true;
  if (/^(?:(?:state|government|nation)\s+)?(?:backed|sponsored|linked|aligned)\b/.test(after)) return true;
  if (/\b(?:hackers?|gangs?|actor|actors?|attackers?|suspects?)\b[^.]{0,35}\b(?:linked|tied|attributed|connected|affiliated|traced)\s+(?:to|with)\s*$/.test(before)) return true;
  return wordsAfterMatch(normalizedText, match).some((word) => ACTOR_WORDS.has(word));
}

/** Names alone aren't evidence of the affected organization or its location. */
function victimEvidence(normalizedText, match) {
  if (!INCIDENT_CONTEXT_RE.test(normalizedText)) return 0;
  const before = normalizedText.slice(0, match.index);
  const after = normalizedText.slice(match.index + match.entry.norm.length).trimStart();
  const following = wordsAfterMatch(normalizedText, match).filter(word => word !== 's' && word !== 'based');
  if (following.slice(0, 2).some(word => VICTIM_WORDS.has(word))) return 3;
  if (/\b(?:university|college|city|county|government|ministry|hospital|school|bank|municipality)\s+of\s*$/.test(before)) return 3;
  if (/^s?\s*(?:was|were|has been|is|suffer(?:s|ed)?|experience(?:s|d)?|report(?:s|ed)?|disclos(?:e|es|ed)|confirm(?:s|ed)?|hit|targeted)\b/.test(after)) return 2;
  if (LOCATION_RELATION_RE.test(before) && /\b(?:victim|affected|targeted|hit|attack|attacked|breach|breached|hacked|incident|hospital|company|firm|school|government|headquartered|based)\b/.test(before.slice(-95))) return 2;
  return 0;
}

function findMatches(normalizedText) {
  const matches = [];
  for (let i = 0; i < ALIAS_INDEX.length; i++) {
    const entry = ALIAS_INDEX[i];
    let from = 0;
    let index = -1;
    while (from <= normalizedText.length) {
      const found = normalizedText.indexOf(entry.norm, from);
      if (found === -1) break;
      const before = found === 0 ? '' : normalizedText[found - 1];
      const after = normalizedText[found + entry.norm.length] || '';
      if ((!before || before === ' ') && (!after || after === ' ')) {
        index = found;
        break;
      }
      from = found + 1;
    }
    if (index !== -1) {
      matches.push({ entry, index });
    }
  }
  matches.sort((a, b) => {
    if (a.index !== b.index) return a.index - b.index;
    const rank = PRECISION_RANK[b.entry.precision] - PRECISION_RANK[a.entry.precision];
    if (rank !== 0) return rank;
    return b.entry.norm.length - a.entry.norm.length;
  });
  return matches;
}

function toLocation(entry) {
  return {
    place: entry.place,
    country: entry.country,
    countryCode: entry.code,
    lat: entry.lat,
    lon: entry.lon,
    precision: entry.precision,
    mapPrecision: 'country',
    provenance: 'report-text',
    note: entry.note
  };
}

/**
 * Finds the most credible victim/target location in the title, then in the
 * summary. Actor and suspect locations are skipped, and an unlocated report
 * stays unplotted instead of being pinned to the attacker's country.
 */
export function matchLocation(title, summary) {
  for (const text of [title, summary]) {
    if (!text) continue;
    const normalized = normalizeText(text);
    if (!normalized) continue;

    const candidates = [];
    for (const match of findMatches(normalized)) {
      if (isActorContext(normalized, match)) continue;
      const evidence = victimEvidence(normalized, match);
      if (evidence) candidates.push({ match, evidence });
    }
    if (candidates.length === 0) continue;

    candidates.sort((a, b) => {
      if (a.evidence !== b.evidence) return b.evidence - a.evidence;
      const rank = PRECISION_RANK[b.match.entry.precision] - PRECISION_RANK[a.match.entry.precision];
      if (rank !== 0) return rank;
      if (a.match.index !== b.match.index) return a.match.index - b.match.index;
      return b.match.entry.norm.length - a.match.entry.norm.length;
    });
    // Multiple equally plausible affected countries don't justify one precise point.
    if (candidates.some(candidate => candidate.match.entry.code !== candidates[0].match.entry.code)) return null;
    const location = toLocation(candidates[0].match.entry);
    return { ...location, inferred: true, note: 'Approximate affected location inferred from the wording of the public report. Not independently verified. ' + MAP_NOTE };
  }
  return null;
}

/**
 * Resolves an ISO-2 or ISO-3 code explicitly supplied as victim/affected-country
 * metadata by a source to a vetted land representative.
 */
export function locationFromCountryCode(code) {
  const map = countryLandPoint(code);
  if (!map) return null;
  return {
    place: map.country.name,
    country: map.country.name,
    countryCode: map.country.code,
    lat: map.lat,
    lon: map.lon,
    precision: 'country',
    mapPrecision: 'country',
    provenance: 'source-country',
    note: 'Country reported by the source. ' + MAP_NOTE
  };
}

/** Exact public source and evidence schema for the official disclosure lane.
 * This is an entity-submitted regulator record, not an independent finding. */
export const WASHINGTON_AG_SOURCE_ID='washington-ag-disclosures';
export const WASHINGTON_AG_AUTHORITY='Washington State Attorney General’s Office';
export const WASHINGTON_AG_DATASET='https://data.wa.gov/resource/sb4j-ca4h.json';
export const WASHINGTON_AFFECTED_REGION='Washington, United States';

export function validDisclosureDay(value) {
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||value<'2015-07-24')return false;
  const ms=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===value;
}

export function isWashingtonDisclosure(incident) {
  const d=incident?.disclosure;
  if(!d||typeof d!=='object'||Array.isArray(d))return false;
  if(incident.sourceId!==WASHINGTON_AG_SOURCE_ID||incident.source?.id!==WASHINGTON_AG_SOURCE_ID||
    incident.kind!=='breach'||incident.evidenceKind!=='official-disclosure'||
    incident.verification?.status!=='reported'||incident.verification?.label!=='REGULATOR NOTICE'||
    incident.reportedAt!==null||incident.reportDateStatus!=='unknown'||
    d.type!=='regulator-notice'||d.authority!==WASHINGTON_AG_AUTHORITY||
    typeof d.recordId!=='string'||!/^\d{1,15}$/.test(d.recordId)||
    incident.source.url!==WASHINGTON_AG_DATASET+'?id='+d.recordId||
    typeof d.notifyingEntity!=='string'||!d.notifyingEntity.trim()||d.notifyingEntity.length>200||
    !validDisclosureDay(d.submittedDate)||d.datePrecision!=='day'||d.cause!=='Cyberattack')return false;
  const positive=Number.isSafeInteger(d.affectedResidents)&&d.affectedResidents>0&&d.affectedResidents<=1_000_000_000;
  return positive?d.affectedRegion===WASHINGTON_AFFECTED_REGION:d.affectedResidents===null&&d.affectedRegion===null;
}

function locationFromWashingtonDisclosure(incident) {
  if(!isWashingtonDisclosure(incident)||incident.disclosure.affectedRegion!==WASHINGTON_AFFECTED_REGION)return null;
  const canonical=locationFromCountryCode('US');
  if(!canonical)return null;
  return {...canonical,place:'Washington',precision:'region',mapPrecision:'country',
    provenance:'regulator-affected-residents',
    note:'The submitted notice lists affected Washington residents. The marker represents the United States, not company headquarters, attack origin or incident site. '+MAP_NOTE};
}

/**
 * Canonicalize both legacy and recent report locations at every trust boundary.
 * Ignore incoming coordinates. Only recognized victim-country metadata or
 * conservative matching against retained report wording can authorize a map
 * marker. No sensor observation, origin coordinate, unknown region, or
 * unverified claim without explicit metadata receives a location.
 */
export function normalizeReportLocation(incident) {
  if (!incident || typeof incident !== 'object' || Array.isArray(incident)) return null;
  const sourceId = incident.sourceId || incident.source?.id;
  const kind = incident.kind || '';
  if(sourceId===WASHINGTON_AG_SOURCE_ID||incident.source?.id===WASHINGTON_AG_SOURCE_ID)return locationFromWashingtonDisclosure(incident);
  if (/sensor|telemetry|dshield/i.test(String(sourceId || '')) || /sensor|telemetry|observation/i.test(String(kind))) return null;
  const supplied = incident.location;
  const structured = COUNTRY_SOURCE_IDS.has(sourceId)
    && supplied && typeof supplied === 'object'
    && (supplied.provenance === 'source-country'
      || (typeof supplied.note === 'string' && supplied.note.startsWith('Country reported by the source.')))
    && supplied.inferred !== true;
  if (structured) {
    const canonical = locationFromCountryCode(supplied.countryCode);
    if (!canonical) return null;
    // A conflicting label or top-level country code suggests corrupt metadata.
    // Do not silently map the incident to a different country.
    if (typeof supplied.country === 'string' && supplied.country.trim()
      && normalizeText(supplied.country) !== normalizeText(canonical.country)) return null;
    if (typeof incident.countryCode === 'string' && incident.countryCode.trim()
      && countryLandPoint(incident.countryCode)?.country.code !== canonical.countryCode) return null;
    return canonical;
  }
  // Leak-site claims must never infer a location from a victim's name or
  // allegation text; source-supplied country metadata is the only supported
  // map evidence for these unverified listings.
  if (kind === 'ransomware_claim' || incident.verification?.status === 'unverified-claim') return null;
  const headline = incident.headline || incident.title || '';
  const summary = incident.summary || '';
  const syntheticSummary = /^(?:No summary was provided|Reported cyberattack)|was reported as a cyberattack victim\.?$/i.test(summary);
  // Headline-only and AI-omitted summaries are presentation text, not evidence.
  const eligibleSummary = /headline-only|ai-omitted/i.test(String(incident.summaryProvenance || ''))
    || syntheticSummary ? '' : summary;
  return matchLocation(headline, eligibleSummary);
}

// Exposed for focused tests.
export const __testing = { CITY_PLACES, REGION_PLACES, ALIAS_INDEX };
