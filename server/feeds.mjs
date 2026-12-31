/**
 * Feed registry, RSS parser, and incident normalizers.
 *
 * Every record emitted here is a public report. Ransomware leak-site claims stay
 * marked as unverified claims; news reports stay marked as reported, not proven.
 */

import { createHash } from 'node:crypto';
import { locationFromCountryCode, matchLocation, normalizeReportLocation, validDisclosureDay,
  WASHINGTON_AG_SOURCE_ID, WASHINGTON_AG_AUTHORITY, WASHINGTON_AG_DATASET, WASHINGTON_AFFECTED_REGION } from './locations.mjs';

const WA_QUERY = new URLSearchParams({
  '$select':'id,name,datesubmitted,databreachcause,washingtoniansaffected',
  '$where':"databreachcause = 'Cyberattack'",
  '$order':'datesubmitted DESC,id DESC',
  '$limit':'20'
});
export const WASHINGTON_AG_FEED_URL=WASHINGTON_AG_DATASET+'?'+WA_QUERY.toString();

export const SOURCES = [
  {
    id: 'ransomware-live-claims',
    name: 'Ransomware.live',
    label: 'Ransomware.live victim claims',
    url: 'https://ransomware.live/rss.xml',
    homepage: 'https://www.ransomware.live/',
    parser: 'ransomware_claims',
    sourceType: 'claims',
    intervalMs: 60_000,
    timeoutMs: 20_000,
    maxItems: 120
  },
  {
    id: 'ransomware-live-attacks',
    name: 'Ransomware.live',
    label: 'Ransomware.live cyberattack monitor',
    url: 'https://ransomware.live/cyberattacks.xml',
    homepage: 'https://ransomware.live/cyberattacks.xml',
    parser: 'ransomware_attacks',
    sourceType: 'attacks',
    intervalMs: 60_000,
    timeoutMs: 20_000,
    maxItems: 100
  },
  {
    id: 'bleepingcomputer',
    name: 'BleepingComputer',
    label: 'BleepingComputer',
    url: 'https://www.bleepingcomputer.com/feed/',
    homepage: 'https://www.bleepingcomputer.com/',
    parser: 'news',
    sourceType: 'news',
    intervalMs: 90_000,
    timeoutMs: 20_000,
    maxItems: 20
  },
  {
    id: 'the-record',
    name: 'The Record',
    label: 'The Record',
    url: 'https://therecord.media/feed',
    homepage: 'https://therecord.media/',
    parser: 'news',
    sourceType: 'news',
    intervalMs: 90_000,
    timeoutMs: 20_000,
    maxItems: 15
  },
  {
    id: 'databreaches',
    name: 'DataBreaches.net',
    label: 'DataBreaches.net',
    url: 'https://databreaches.net/feed/',
    homepage: 'https://databreaches.net/',
    parser: 'news',
    sourceType: 'news',
    intervalMs: 120_000,
    timeoutMs: 20_000,
    maxItems: 15
  },
  {
    id: 'cyberscoop',
    name: 'CyberScoop',
    label: 'CyberScoop',
    url: 'https://cyberscoop.com/feed/',
    homepage: 'https://cyberscoop.com/',
    parser: 'news',
    sourceType: 'news',
    intervalMs: 120_000,
    timeoutMs: 20_000,
    maxItems: 15
  },
  {
    id: 'darkreading',
    name: 'Dark Reading',
    label: 'Dark Reading',
    url: 'https://www.darkreading.com/rss.xml',
    homepage: 'https://www.darkreading.com/',
    parser: 'news',
    sourceType: 'news',
    intervalMs: 180_000,
    timeoutMs: 20_000,
    maxItems: 60
  },
  {
    id: 'securityweek',
    name: 'SecurityWeek',
    label: 'SecurityWeek',
    url: 'https://www.securityweek.com/feed/',
    homepage: 'https://www.securityweek.com/',
    parser: 'news',
    sourceType: 'news',
    intervalMs: 180_000,
    timeoutMs: 20_000,
    maxItems: 15
  },
  {
    id: 'cybersecurity-dive',
    name: 'Cybersecurity Dive',
    label: 'Cybersecurity Dive',
    url: 'https://www.cybersecuritydive.com/feeds/news/',
    homepage: 'https://www.cybersecuritydive.com/',
    parser: 'news',
    sourceType: 'news',
    intervalMs: 180_000,
    timeoutMs: 20_000,
    maxItems: 15
  },
  {
    id: 'the-register',
    name: 'The Register',
    label: 'The Register security',
    url: 'https://www.theregister.com/security/headlines.atom',
    homepage: 'https://www.theregister.com/security/',
    parser: 'news',
    sourceType: 'news',
    intervalMs: 180_000,
    timeoutMs: 20_000,
    maxItems: 30
  },
  {
    id: 'techcrunch-security',
    name: 'TechCrunch',
    label: 'TechCrunch Security',
    url: 'https://techcrunch.com/category/security/feed/',
    homepage: 'https://techcrunch.com/category/security/',
    parser: 'news',
    sourceType: 'news',
    coveragePolicy: 'incident-headline',
    language: 'en',
    articleHosts: ['techcrunch.com'],
    intervalMs: 180_000,
    timeoutMs: 20_000,
    maxItems: 20
  },
  {
    id: 'itnews-au',
    name: 'iTnews',
    label: 'iTnews Australia · Security',
    url: 'https://www.itnews.com.au/RSS/rss.ashx?ID=32&type=Category',
    homepage: 'https://www.itnews.com.au/rss',
    parser: 'news',
    sourceType: 'news',
    coveragePolicy: 'incident-headline',
    language: 'en',
    articleHosts: ['www.itnews.com.au'],
    intervalMs: 180_000,
    timeoutMs: 20_000,
    maxItems: 20
  },
  {
    id: 'the-hacker-news',
    name: 'The Hacker News',
    label: 'The Hacker News',
    url: 'https://feeds.feedburner.com/TheHackersNews',
    homepage: 'https://thehackernews.com/',
    parser: 'news',
    sourceType: 'news',
    coveragePolicy: 'incident-headline',
    language: 'en',
    articleHosts: ['thehackernews.com'],
    intervalMs: 180_000,
    timeoutMs: 20_000,
    maxItems: 20
  },
  {
    id: 'infosecurity-magazine',
    name: 'Infosecurity Magazine',
    label: 'Infosecurity Magazine · UK',
    url: 'https://www.infosecurity-magazine.com/rss/news/',
    homepage: 'https://www.infosecurity-magazine.com/news/',
    parser: 'news',
    sourceType: 'news',
    coveragePolicy: 'incident-headline',
    language: 'en',
    articleHosts: ['www.infosecurity-magazine.com'],
    intervalMs: 240_000,
    timeoutMs: 20_000,
    maxItems: 20
  },
  {
    id: 'security-next',
    name: 'Security NEXT',
    label: 'Security NEXT · Japan',
    url: 'https://www.security-next.com/feed',
    homepage: 'https://www.security-next.com/',
    parser: 'news',
    sourceType: 'news',
    coveragePolicy: 'incident-headline',
    language: 'ja',
    articleHosts: ['www.security-next.com'],
    intervalMs: 240_000,
    timeoutMs: 20_000,
    maxItems: 15
  },
  {
    id: 'computer-weekly',
    name: 'Computer Weekly',
    label: 'Computer Weekly · IT Security',
    url: 'https://www.computerweekly.com/rss/IT-security.xml',
    homepage: 'https://www.computerweekly.com/news/IT-security',
    parser: 'news',
    sourceType: 'news',
    coveragePolicy: 'incident-headline',
    language: 'en',
    articleHosts: ['www.computerweekly.com'],
    intervalMs: 300_000,
    timeoutMs: 20_000,
    maxItems: 15
  },
  {
    id: 'ars-technica-security',
    name: 'Ars Technica',
    label: 'Ars Technica · Security',
    url: 'https://arstechnica.com/security/feed/',
    homepage: 'https://arstechnica.com/security/',
    parser: 'news',
    sourceType: 'news',
    coveragePolicy: 'incident-headline',
    language: 'en',
    articleHosts: ['arstechnica.com'],
    intervalMs: 300_000,
    timeoutMs: 20_000,
    maxItems: 15
  },
  {
    id: 'krebs-on-security',
    name: 'KrebsOnSecurity',
    label: 'KrebsOnSecurity',
    url: 'https://krebsonsecurity.com/feed/',
    homepage: 'https://krebsonsecurity.com/',
    parser: 'news',
    sourceType: 'news',
    coveragePolicy: 'incident-headline',
    language: 'en',
    articleHosts: ['krebsonsecurity.com'],
    intervalMs: 600_000,
    timeoutMs: 20_000,
    maxItems: 10
  },
  {
    id: WASHINGTON_AG_SOURCE_ID,
    name: WASHINGTON_AG_AUTHORITY,
    label: 'Washington AG · Cyberattack notices',
    url: WASHINGTON_AG_FEED_URL,
    homepage: 'https://data.wa.gov/d/sb4j-ca4h',
    parser: 'washington-ag-disclosures',
    sourceType: 'official-disclosure',
    format: 'json',
    translate:false,
    // Official dataset posts daily. Four small anonymous API requests/day
    // per running collector at most, with conditional validators/backoff.
    intervalMs: 6 * 60 * 60_000,
    fullRecheckMs:48 * 60 * 60_000,
    timeoutMs: 20_000,
    maxItems: 20,
    maxBytes: 100_000
  }
];

const KIND_META = {
  ransomware_claim: { kindGroup: 'RANSOMWARE', typeLabel: 'RANSOMWARE CLAIM' },
  ransomware_report: { kindGroup: 'RANSOMWARE', typeLabel: 'RANSOMWARE' },
  breach: { kindGroup: 'BREACH', typeLabel: 'BREACH' },
  cyberattack: { kindGroup: 'CYBERATTACK', typeLabel: 'CYBERATTACK' }
};

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '-', mdash: '-', lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"',
  hellip: '...', copy: '(c)', reg: '(R)', trade: 'TM', bull: '-', middot: '-',
  eacute: 'e', egrave: 'e', agrave: 'a', ccedil: 'c', uuml: 'u', ouml: 'o',
  auml: 'a', szlig: 'ss', ntilde: 'n', iexcl: '!', iquest: '?'
};

function codePointToString(code) {
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return '';
  return String.fromCodePoint(code);
}

export function decodeEntities(value) {
  let text = String(value || '');
  for (let pass = 0; pass < 2; pass++) {
    text = text.replace(/&#x([0-9a-f]+);/gi, (_, hex) => codePointToString(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => codePointToString(parseInt(dec, 10)))
      .replace(/&([a-z][a-z0-9]+);/gi, (match, name) => {
        const key = name.toLowerCase();
        return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : match;
      });
  }
  return text;
}

function unwrapCdata(value) {
  return String(value || '').replace(/<!\[CDATA\[/g, '').replace(/\]\]>/g, '');
}

export function stripHtml(value) {
  let text = unwrapCdata(value);
  text = text.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  text = text.replace(/<br\s*\/?>/gi, ' ').replace(/<\/(p|div|li|h[1-6]|tr)>/gi, ' ');
  text = text.replace(/<[^>]+>/g, ' ');
  text = decodeEntities(text);
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  return text.replace(/\s+/g, ' ').trim();
}

function cleanText(value, maxLength = 600) {
  let text = stripHtml(value);
  text = text
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s*\[\s*(\.\.\.|…)\s*\]\s*$/g, '')
    .replace(/\s*The post .+? appeared first on .+?\.?\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > maxLength) {
    text = `${text.slice(0, maxLength - 1).trimEnd()}…`;
  }
  return text;
}

function sanitizeUrl(value) {
  let raw = decodeEntities(unwrapCdata(value)).trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.username = '';
    url.password = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$)/i.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  } catch {
    return null;
  }
}

// This key is for same-publisher duplicate detection, never cross-source incident claims.
export function canonicalReportUrl(value) {
  const sanitized = sanitizeUrl(value);
  if (!sanitized) return null;
  const url = new URL(sanitized);
  if (/^#(?:comments?|respond|utm_[\w-]+)$/i.test(url.hash)) url.hash = '';
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
  url.searchParams.sort();
  return url.href;
}

function getTag(block, tagNames) {
  for (const tag of tagNames) {
    const escaped = tag.replace(':', '\\:');
    const match = block.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i'));
    if (match) return match[1];
  }
  return '';
}

function getLink(block) {
  const textLink = getTag(block, ['link']);
  const fromText = sanitizeUrl(textLink);
  if (fromText) return fromText;
  const atomLinks = [...block.matchAll(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\/?>/gi)];
  const atomMatch = atomLinks.find(match => /\brel=["']alternate["']/i.test(match[0]))
    || atomLinks.find(match => !/\brel=/i.test(match[0]));
  if (atomMatch) return sanitizeUrl(atomMatch[1]);
  const guid = getTag(block, ['guid']);
  if (guid && /^https?:\/\//i.test(unwrapCdata(guid).trim())) return sanitizeUrl(guid);
  return null;
}

/**
 * Validate the RSS/Atom document's nesting and collect direct feed items.
 * Reject non-feed HTML, truncated XML, multiple roots, DTDs and malformed
 * element structure instead of treating them as a successful empty feed.
 * No external entities or network lookups are supported.
 */
function feedBlocks(value) {
  const text = String(value || '').replace(/^\uFEFF/, '');
  const tags = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<\/?[A-Za-z_][\w.:-]*(?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*\/?\s*>/g;
  const stack = [];
  const blocks = [];
  let cursor = 0;
  let root = null;
  let channel = false;
  let token;
  const invalid = () => { throw new Error('Invalid RSS/Atom feed XML'); };
  const invalidText = value => /[&](?!amp;|lt;|gt;|quot;|apos;|#(?:\d+|x[\da-fA-F]+);)/.test(value) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
  while ((token = tags.exec(text))) {
    const between = text.slice(cursor, token.index);
    if (between.includes('<') || invalidText(between) || (!stack.length && between.trim())) invalid();
    cursor = tags.lastIndex;
    const value = token[0];
    if (value.startsWith('<!--') || value.startsWith('<?')) continue;
    if (value.startsWith('<![CDATA[')) {
      if (!stack.length) invalid();
      continue;
    }
    if (invalidText(value)) invalid();
    const name = value.match(/^<\/?([A-Za-z_][\w.:-]*)/)[1];
    if (value.startsWith('</')) {
      if (!/^<\/[A-Za-z_][\w.:-]*\s*>$/.test(value)) invalid();
      const top = stack.pop();
      if (!top || top.name !== name) invalid();
      if (top.item) blocks.push(text.slice(top.start, token.index));
      continue;
    }
    const empty = /\/\s*>$/.test(value);
    if (!stack.length) {
      if (root || !['rss', 'feed'].includes(name)) invalid();
      root = name;
    }
    if (root === 'rss' && stack.length === 1 && name === 'channel') channel = true;
    const item = root === 'rss'
      ? stack.length === 2 && stack[1].name === 'channel' && name === 'item'
      : stack.length === 1 && name === 'entry';
    if (!empty) stack.push({ name, item, start: cursor });
    else if (item) blocks.push('');
  }
  if (stack.length || !root || text.slice(cursor).trim() || (root === 'rss' && !channel)) invalid();
  return blocks;
}

export function parseFeedItems(xml) {
  const blocks = feedBlocks(xml);
  return blocks.map((block) => {
    const categories = [];
    const categoryRe = /<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/gi;
    let catMatch;
    while ((catMatch = categoryRe.exec(block)) !== null) {
      const category = stripHtml(catMatch[1]);
      if (category) categories.push(category);
    }
    return {
      title: cleanText(getTag(block, ['title']), 400),
      link: getLink(block),
      description: stripHtml(getTag(block, ['description', 'summary', 'content:encoded', 'content'])),
      pubDate: cleanText(getTag(block, ['pubDate', 'published', 'dc:date']), 80),
      categories
    };
  });
}

export function parseReportedAt(value, now = new Date()) {
  if (typeof value !== 'string' || !value.trim()) return null;
  // Require a recognizable date; no parsing arbitrary numeric garbage.
  if (!/\b\d{4}\b/.test(value) || !/\d{1,2}:\d{2}/.test(value) ||
      !/(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC|[ECMP][SD]T)\s*$/i.test(value)) return null;
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (iso) {
    const [, y, m, d, hour, minute, second = '0'] = iso;
    const days = new Date(Date.UTC(Number(y), Number(m), 0)).getUTCDate();
    if (+m < 1 || +m > 12 || +d < 1 || +d > days || +hour > 23 || +minute > 59 || +second > 59) return null;
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return null;
  // A future or implausibly old time is not a known publication date.
  if (parsed.getTime() > now.getTime() || parsed.getTime() < Date.UTC(2000, 0, 1)) return null;
  return parsed.toISOString();
}

function hashId(prefix, value) {
  const digest = createHash('sha1').update(String(value)).digest('hex').slice(0, 16);
  return `${prefix}-${digest}`;
}

function buildIncident({
  id,
  kind,
  title,
  headline,
  summary,
  summaryProvenance = null,
  victim = null,
  group = null,
  sector = null,
  dataSize = null,
  location = null,
  reportedAt,
  firstSeenAt,
  source,
  verification
}) {
  const meta = KIND_META[kind] || KIND_META.cyberattack;
  return {
    id,
    kind,
    kindGroup: meta.kindGroup,
    typeLabel: meta.typeLabel,
    title: title || headline || 'Untitled report',
    headline: headline || title || 'Untitled report',
    summary: summary || 'No summary was provided by the source.',
    ...(summaryProvenance ? { summaryProvenance } : {}),
    victim,
    group,
    sector,
    dataSize,
    location,
    country: location?.country || null,
    countryCode: location?.countryCode || null,
    reportedAt,
    reportDateStatus: reportedAt ? 'published' : 'unknown',
    firstSeenAt,
    source,
    verification
  };
}

function detectKind(text) {
  const value = String(text || '');
  if (/ransomware|ran[cç]ongiciel|ransom\b|extort|ランサムウェア|랜섬웨어|ransomware/i.test(value)) {
    return 'ransomware_report';
  }
  if (/\b(data\s+)?breach|\bdata (leak|theft|exposure)|\bleaked\b|\bstolen\b|\bexposed\b|\bcompromised\b|\bexfiltrat|\baccount takeover|\bcredential theft|\bfuite\b|\bvol[eé]es?\b|\bexpos[eé]es?\b|vazamento|datenleck|情報漏えい|情報漏洩|情報流出|個人情報流出|個人情報が流出|顧客情報.*流出|유출|утечк/i.test(value)) {
    return 'breach';
  }
  return 'cyberattack';
}

const INCIDENT_INCLUDE_RE = /\b(hacked|hacking|hacks?|hackers? (?:hit|target(?:s|ed|ing)?|steal|stole|breach(?:ed)?|dump(?:ed)?|leak(?:ed)?|claim(?:ed)?)|breach(?:es|ed)?|security incident|ransomware|ransom\b|extort(?:ed|ion)?|cyber[- ]?attacks?|cyber[- ]?incidents?|cybersecurity incident|data (?:leak|theft|exposure)|leaked|compromised|intrusion|ddos|wiper|defaced|defacement|account takeover|stolen|exposed|hit by|(?:takes?|took|taken|went|goes|knocked).{0,80}\boffline\b)\b/i;

const INCIDENT_EXCLUDE_RE = /\b(patch tuesday|cisa adds|known exploited|how to|guide|review|podcast|webinar|opinion|roundup|recap|in other news|sponsored|jobs|appoints|funding|acquisition|settles?|settlement|lawsuit|sued?|indicted|indictment|sentenced|prison|jailed|convicted|charged|pleads? (?:guilty|not guilty)|arrest(?:ed|s)?|take down|takedown|shows signs|identifies new|prevention|protection|insurance|pays? \$|max-severity|flaws? under attack|vulnerability|zero-day flaw|campaign targeting|wiper (?:targets?|targeting)|(?:tips|ways) to (?:stay|protect|avoid|prevent)|on alert|what you need to know|who runs|breach risk|became a reality|reveal how|cyber[- ]?attack threat|needs some explaining|dangers? of)\b/i;
const CLEAR_INCIDENT_RE = /\b(?:confirm(?:s|ed)?|report(?:s|ed)?|disclos(?:es|ed)|suffer(?:s|ed)|was|were|hit by|after|following)\b.{0,85}\b(?:breach(?:es|ed)?|cyber[- ]?attack|ransomware|security incident|hacked|compromised|data (?:stolen|leak)|unauthorized access)\b|\b(?:breach|cyber[- ]?attack|ransomware|hacked|compromised|stolen)\b.{0,80}\b(?:confirmed|disclosed|reported|disrupts?|exposes?|stole|customers?|systems?|victims?)\b/i;

export function isIncidentReport(title) {
  const value = stripHtml(title);
  if (!value || value.length < 12 || !INCIDENT_INCLUDE_RE.test(value)) return false;
  if (/\?/.test(value) && !CLEAR_INCIDENT_RE.test(value)) return false;
  if (INCIDENT_EXCLUDE_RE.test(value)) return false;
  // Research or analysis can still disclose a real incident, but not general studies.
  if (/\b(research(?:ers?)?|analy[sz]is|report finds)\b/i.test(value) && !CLEAR_INCIDENT_RE.test(value)) return false;
  return true;
}

// Expanded publishers cover more than incidents. Keep their news mode
// conservative: a published incident or concrete reported compromise, not a
// roundup, trend, vulnerability bulletin, preventive shutdown or claim alone.
const COVERAGE_EXCLUDE = /\b(?:worst hacks|best hacks|(?:worst|biggest|most damaging|most significant|major) (?:hacks|breaches|cyber[- ]?attacks|cyber incidents) of 20\d{2}|top \d+|year in review|year-end review|retrospective|look(?:ing)? back|anniversary|outlook|forecast|predictions?|lessons learned|record year|record \$[\d.]+[kmb]?\b.*\b(?:in|during) 20\d\d\b|jump in|surge in|rise in|increase in|drop in|decline in|attacks? (?:up|down) \d|makes up (?:a |one )?(?:quarter|third|half)|(?:could|might|may) (?:lead to|enable|allow) (?:a |an )?(?:hack|breach|attack)|ransomware threat|hacks? (?:are|is) reportedly powered|found a new way to cause chaos|(?:hacking|ransomware) group disrupted by police|global law enforcement operation|law enforcement dismantles|(?:EU|US|UK) sanctions|cyber[- ]?attack exercise|(?:regulator|ICO|court) (?:fines|warns)|(?:states|regulators) secure \$|CISA (?:flags|warns)|botnet targets exposed|skimmer hides|(?:hacks?|breaches|attacks?) drive price hikes)\b/i;
const CONCRETE_EXPOSURE = /\b(?:data|information|credentials|records|accounts?)\b.{0,65}\b(?:was|were|has been|have been)\s+(?:stolen|leaked|exposed|compromised)\b/i;
const INCIDENT_FACT = /\b(?:breach(?:ed|es)?|ransomware attack|cyber[- ]?attack(?:s)?|cyber(?:security)? incident|unauthori[sz]ed access|compromis(?:ed|es|ing)|intrusion|hacked|hacker[s]? stole|hacker[s]? (?:hit|breached|stole)|hack hit|stolen data|data (?:theft|leak|stolen|exposed)|(?:information|data|accounts?|systems?|code|credentials|records) (?:was |were |has been |have been )?(?:stolen|leaked|exposed|breached)|(?:leaked|stolen|exposed) (?:customer |personal |patient |employee )?(?:information|data|credentials|records))\b/i;
const CLAIM_ONLY = /\b(?:hacker[s]?|hacking group|ransomware group|threat actor[s]?|cybercriminal[s]?)\b.{0,70}\bclaims? (?:to have|a breach|responsibility|it (?:stole|breached))\b/i;
const ORG_CONFIRMATION = /\b(?:company|organization|agency|officials?|operator|victim|firm)\b.{0,60}\b(?:confirm(?:s|ed)?|disclos(?:es|ed)|acknowledg(?:es|ed))\b/i;
const JP_INCIDENT = /(?:サイバー攻撃|不正アクセス|侵害|ランサムウェア(?:被害|攻撃)|(?:個人情報|顧客情報|取引先の個人情報|情報|データ)(?:など)?(?:が|の)?(?:流出|漏えい|漏洩)|(?:流出|漏えい|漏洩)(?:した|か|のおそれ|の可能性))/u;
const JP_EXCLUDE = /(?:脆弱性|注意喚起|ガイド|先週注目|対策|調査結果|訓練|演習|紛失|墨塗り|セミナー|講演|法改正|ランキング|振り返り)/u;

export function isExpandedIncidentReport(title, language = 'en', description = '') {
  const value = stripHtml(title);
  if (!value || value.length < 10) return false;
  if (language === 'ja') return JP_INCIDENT.test(value) && !JP_EXCLUDE.test(value);
  if (!isIncidentReport(value) && !/\bunauthori[sz]ed access\b/i.test(value)) return false;
  // A business-service interruption may be a confirmed cyber incident if
  // the publisher's own non-AI snippet explicitly attributes it to one.
  const excerpt = aiSummaryPrefix(description) === null ? stripHtml(description).slice(0, 620) : '';
  const confirmedOutage = /\boffline\b|\boutage\b|\bdowntime\b/i.test(value) &&
    /\b(?:after|following|caused by|due to|in response to)\b.{0,65}\b(?:cyber[- ]?attack|ransomware attack|data breach|security incident)\b/i.test(excerpt);
  if ((!INCIDENT_FACT.test(value) && !CONCRETE_EXPOSURE.test(value) && !confirmedOutage) || COVERAGE_EXCLUDE.test(value)) return false;
  if (CLAIM_ONLY.test(value) && !ORG_CONFIRMATION.test(value)) return false;
  // An outage is not a hack unless the headline attributes it to a reported
  // cyber incident; a preventive shutdown or incident investigation alone is insufficient.
  if (/\boffline\b|\boutage\b/i.test(value) && /\b(?:security concern|cybersecurity investigation)\b/i.test(value) &&
      !/\b(?:cyber[- ]?attack|ransomware|breach|security incident|compromised)\b/i.test(value)) return false;
  return true;
}

function publisherArticle(source, link) {
  try {
    const url = new URL(link);
    const hosts = source.articleHosts || [];
    return url.protocol === 'https:' && hosts.includes(url.hostname.toLowerCase()) &&
      url.pathname !== '/' && !/^\/(?:feed|rss|atom)(?:\/|\.xml)?$/i.test(url.pathname);
  } catch { return false; }
}

// Only explicit provider-generated summary labels trigger this rule; a real
// article discussing AI-generated phishing or malware is not excluded.
const AI_SUMMARY_MARKER = /\[\s*(?:AI|machine)[ -]+generated(?:\s+(?:summary|description))?\s*\]|^(?:(?:AI|machine)[ -]+generated(?:\s+(?:summary|description))?|(?:summary|description)\s+generated\s+by\s+AI)\s*:/i;
const AI_OMISSION_NOTE = 'The source marked a description as AI-generated. That description is omitted; open the linked report for the source record.';
function aiSummaryPrefix(value) {
  const text = String(value || '');
  const marker = text.match(AI_SUMMARY_MARKER);
  return marker ? text.slice(0, marker.index).trim() : null;
}
function claimMetadata(prefix) {
  const value = String(prefix || '');
  const get = label => (value.match(new RegExp(`\\b${label}:\\s*([^|\\n]+)`, 'i'))?.[1] || '').replace(/\s*[—–-]\s*$/, '').trim() || null;
  return { sector: get('Sector'), status: get('Status'), dataSize: get('Data size') };
}
function omittedClaimSummary(victim, metadata = {}) {
  const labels = [metadata.sector && `Sector: ${metadata.sector}`, metadata.status && `Status: ${metadata.status}`, metadata.dataSize && `Data size: ${metadata.dataSize}`].filter(Boolean);
  return `Ransomware.live recorded a claim naming ${victim || 'an organization'}. No independently verified incident details are established by this claim. The AI-generated source description is omitted.${labels.length ? ` Source-stated claim metadata (unverified): ${labels.join(' | ')}.` : ''}`;
}
function omittedPublicSummary() {
  return 'The source marked its summary as AI-generated, so it is omitted. Open the linked report for details.';
}

/** Sanitize older archives too, including raw translated-original text. */
export function omitMarkedAiReport(incident) {
  const originalSummary = incident.original?.summary;
  const prefix = aiSummaryPrefix(originalSummary) ?? aiSummaryPrefix(incident.summary);
  if (prefix === null) return incident;
  const claim = incident.kind === 'ransomware_claim';
  const metadata = claim ? claimMetadata(prefix) : {};
  const category = claim ? null : detectKind(incident.original?.headline || incident.headline || incident.title);
  const summary = claim ? omittedClaimSummary(incident.victim || incident.title, metadata) : omittedPublicSummary();
  return {
    ...incident,
    summary,
    ...(claim ? { sector: metadata.sector, dataSize: metadata.dataSize } : { kind: category, ...KIND_META[category] }),
    summaryProvenance: 'source-ai-omitted',
    ...(incident.original ? { original: { ...incident.original, summary } } : {}),
    verification: {
      ...incident.verification,
      note: `${incident.verification?.note || ''} ${AI_OMISSION_NOTE}`.trim()
    }
  };
}

function normalizeClaims(source, item, now) {
  const rawTitle = item.title.replace(/^[^\p{L}\p{N}]+/u, '').trim();
  const victimMatch = rawTitle.match(/^(.+?)\s+has just published a new victim\s*:\s*(.+)$/i);
  if (!victimMatch) return null;
  const hostname = new URL(item.link).hostname.toLowerCase();
  if (hostname !== 'ransomware.live' && hostname !== 'www.ransomware.live') return null;
  const group = victimMatch[1].trim();
  const victim = victimMatch ? victimMatch[2].trim() : rawTitle;
  if (!victim) return null;

  const countryCode = item.categories.find((c) => /^[A-Z]{2}$/i.test(c) && locationFromCountryCode(c));
  const location = locationFromCountryCode(countryCode);

  const rawDesc = stripHtml(item.description);
  const aiPrefix = aiSummaryPrefix(rawDesc);
  // Only source-stated structured metadata before the AI label is retained.
  const plainDesc = aiPrefix === null ? rawDesc : aiPrefix;
  const { sector, status, dataSize } = claimMetadata(plainDesc);

  let descriptionBody = plainDesc
    .replace(/\bTarget website:\s*\S+/gi, ' ')
    .replace(/\b(?:Sector|Status|Data size):\s*[^|\n]+/gi, ' ')
    .replace(/[|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (/^(n\/?a|none|null|-+)$/i.test(descriptionBody)) descriptionBody = '';

  const metaParts = [];
  if (sector) metaParts.push(`Sector: ${sector}`);
  if (status) metaParts.push(`Status: ${status}`);
  if (dataSize) metaParts.push(`Data size: ${dataSize}`);
  const metaLine = metaParts.join(' | ');
  const summarySource = aiPrefix !== null
    ? omittedClaimSummary(victim, { sector, status, dataSize })
    : [metaLine, descriptionBody].filter(Boolean).join(' — ') || `${victim} was listed by ${group || 'a ransomware group'} on a leak site.`;

  return buildIncident({
    id: hashId('rl-claim', canonicalReportUrl(item.link) || item.link || `${group}|${victim}|${item.pubDate}`),
    kind: 'ransomware_claim',
    title: victim,
    headline: rawTitle,
    summary: cleanText(summarySource, 620),
    summaryProvenance: aiPrefix !== null ? 'source-ai-omitted' : null,
    victim,
    group,
    sector,
    dataSize,
    location,
    reportedAt: parseReportedAt(item.pubDate, now),
    firstSeenAt: now.toISOString(),
    source: {
      id: source.id,
      name: 'Ransomware.live',
      homepage: source.homepage,
      url: item.link || source.homepage,
      via: 'Ransomware.live leak-site monitor'
    },
    verification: {
      status: 'unverified-claim',
      label: 'UNVERIFIED CLAIM',
      note: 'This is a ransomware group claim mirrored by Ransomware.live. A leak-site listing is not proof that data was stolen. ThreatSphere has not independently verified it.' + (aiPrefix !== null ? ` ${AI_OMISSION_NOTE}` : '')
    }
  });
}

const GENERIC_ATTACK_TITLES = /^(today'?s information|cybersecurity incident|cyber incident|informacja.*|證期權|報道資料|お知らせ)$/i;

function normalizeCyberattack(source, item, now) {
  const title = item.title.trim();
  if (!title) return null;

  const fullDescription = item.description.trim();
  const aiPrefix = aiSummaryPrefix(fullDescription);
  const rawDescription = aiPrefix !== null ? aiPrefix : fullDescription;
  const victimMatch = rawDescription.match(/^Victim:\s*(.*?)\s*(?:\(([^()]*)\))?\s*\[([A-Za-z]{3})\]\s*(.*)$/s);

  let victim = null;
  let domain = null;
  let iso3 = null;
  let body = rawDescription;

  if (victimMatch) {
    victim = cleanText(victimMatch[1], 160) || null;
    domain = cleanText(victimMatch[2], 120) || null;
    iso3 = victimMatch[3].toUpperCase();
    body = victimMatch[4] || '';
  } else {
    const isoMatch = rawDescription.match(/^Victim:[^\[\]]{1,300}\[([A-Za-z]{3})\]/i);
    if (isoMatch) iso3 = isoMatch[1].toUpperCase();
    body = rawDescription.replace(/^Victim:.*?\[[A-Za-z]{3}\]\s*/s, '');
  }

  const aiMarked = aiPrefix !== null;
  const summary = aiMarked ? '' : cleanText(body, 620);
  const location = locationFromCountryCode(iso3) || matchLocation(title, summary);
  const kind = detectKind(`${title} ${summary}`);

  const displayTitle = victim || (GENERIC_ATTACK_TITLES.test(title) ? 'Reported cyberattack' : title);
  const headline = title;

  return buildIncident({
    id: hashId('rl-attack', canonicalReportUrl(item.link) || item.link || `${victim}|${title}|${item.pubDate}`),
    kind,
    title: displayTitle,
    headline,
    summary: aiMarked ? omittedPublicSummary() : summary || `${displayTitle}${location ? ` (${location.country})` : ''} was reported as a cyberattack victim.`,
    summaryProvenance: aiMarked ? 'source-ai-omitted' : null,
    victim,
    group: null,
    sector: null,
    dataSize: null,
    location,
    reportedAt: parseReportedAt(item.pubDate, now),
    firstSeenAt: now.toISOString(),
    source: {
      id: source.id,
      name: 'Ransomware.live',
      homepage: source.homepage,
      url: item.link || source.homepage,
      via: domain ? `Ransomware.live cyberattack monitor · ${domain}` : 'Ransomware.live cyberattack monitor'
    },
    verification: {
      status: 'reported',
      label: 'PUBLIC REPORT',
      note: 'This incident was publicly reported and summarized by Ransomware.live from the linked article. ThreatSphere has not independently verified it.' + (aiMarked ? ` ${AI_OMISSION_NOTE}` : '')
    }
  });
}

function normalizeNews(source, item, now) {
  const title = item.title.trim();
  if (!title) return null;

  const headlineOnly = source.coveragePolicy === 'incident-headline';
  const aiMarked = aiSummaryPrefix(item.description) !== null;
  const summary = aiMarked ? '' : cleanText(item.description, 620);
  // For new publisher feeds retain headline metadata only; do not redistribute
  // the article body or source description. Match affected places only from
  // retained evidence so that archive restoration cannot change them.
  const location = matchLocation(title, headlineOnly ? '' : summary);
  const kind = detectKind(`${title} ${headlineOnly ? '' : summary}`);

  return buildIncident({
    id: hashId('news', `${source.id}|${canonicalReportUrl(item.link) || item.link}`),
    kind,
    title,
    headline: title,
    summary: aiMarked ? omittedPublicSummary() : headlineOnly ? 'Publisher headline and publication date only. Open the original linked report for full context.' : summary || 'No summary was provided in the feed. Open the original report for details.',
    summaryProvenance: aiMarked ? 'source-ai-omitted' : headlineOnly ? 'publisher-headline-only' : null,
    victim: null,
    group: null,
    sector: null,
    dataSize: null,
    location,
    reportedAt: parseReportedAt(item.pubDate, now),
    firstSeenAt: now.toISOString(),
    source: {
      id: source.id,
      name: source.name,
      homepage: source.homepage,
      url: item.link,
      via: source.name
    },
    verification: {
      status: 'reported',
      label: 'PUBLIC REPORT',
      note: `Reported by ${source.name}. ThreatSphere has not independently verified this report.` + (aiMarked ? ` ${AI_OMISSION_NOTE}` : '')
    }
  });
}

function submittedDay(value,now) {
  // Socrata's datesubmitted is a FLOATING date at midnight, not the time of
  // publication or attack. Read the calendar day only, never synthesize UTC.
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.000)?)?$/.test(value))return null;
  const day=value.slice(0,10);
  return validDisclosureDay(day)&&day<=now.toISOString().slice(0,10)?day:null;
}

function reportedResidentCount(value) {
  if((typeof value!=='number'&&typeof value!=='string')||!/^\d+$/.test(String(value).trim()))return null;
  const n=Number(value);
  return Number.isSafeInteger(n)&&n>0&&n<=1_000_000_000?n:null;
}

/** Read the official bounded SODA JSON result only; never fetch individual
 * notices/PDFs or personal details. Only cause explicitly labelled Cyberattack
 * is in scope (Unauthorized Access may include physical paper records). */
export function normalizeWashingtonDisclosureRows(source,payload,now=new Date()) {
  if(source?.id!==WASHINGTON_AG_SOURCE_ID)throw new Error('Unexpected official disclosure source');
  let rows;
  try{rows=typeof payload==='string'?JSON.parse(payload):payload;}catch{throw new Error('Invalid official disclosure JSON');}
  if(!Array.isArray(rows)||rows.length>20)throw new Error('Invalid official disclosure result shape');
  const seen=new Set(),incidents=[];
  for(const row of rows){
    if(!row||typeof row!=='object'||Array.isArray(row))throw new Error('Invalid official disclosure record');
    const id=typeof row.id==='string'||typeof row.id==='number'?String(row.id):'';
    const name=typeof row.name==='string'?cleanText(row.name,200):'';
    const day=submittedDay(row.datesubmitted,now);
    if(!/^\d{1,15}$/.test(id)||!name||!day||row.databreachcause!=='Cyberattack'||seen.has(id)){
      throw new Error('Unexpected official disclosure record or duplicate ID');
    }
    seen.add(id);
    const residents=reportedResidentCount(row.washingtoniansaffected);
    const disclosure={
      type:'regulator-notice',authority:WASHINGTON_AG_AUTHORITY,recordId:id,notifyingEntity:name,
      submittedDate:day,datePrecision:'day',affectedResidents:residents,
      affectedRegion:residents!==null?WASHINGTON_AFFECTED_REGION:null,cause:'Cyberattack'
    };
    const incident={
      ...buildIncident({
        id:hashId('wa-disclosure',id),
        kind:'breach',
        title:`${name} — cyberattack-related breach notice`,
        headline:`${name} submitted a cyberattack-related data breach notice`,
        summary:`The Washington AG public dataset records a breach notice submitted by ${name} on ${day}. ${residents!==null?`The notice lists ${residents.toLocaleString('en-US')} Washington residents affected.`:'No positive affected-resident count is supplied in this record.'} The cause is categorized as Cyberattack. The filing date is not the incident or publication time.`,
        summaryProvenance:'regulator-record-metadata',
        reportedAt:null,firstSeenAt:now.toISOString(),location:null,
        source:{id:WASHINGTON_AG_SOURCE_ID,name:WASHINGTON_AG_AUTHORITY,
          homepage:'https://data.wa.gov/d/sb4j-ca4h',url:WASHINGTON_AG_DATASET+'?id='+id,
          via:'Washington State Attorney General’s Office public notice dataset'},
        verification:{status:'reported',label:'REGULATOR NOTICE',
          note:'An entity submitted a cybersecurity-related breach notice to the Washington State Attorney General’s Office. This official public filing record is not an independently verified finding; it gives a submission day, not publication or attack time.'}
      }),
      sourceId:WASHINGTON_AG_SOURCE_ID,evidenceKind:'official-disclosure',disclosure
    };
    incident.location=normalizeReportLocation(incident);
    incident.country=incident.location?.country||null;
    incident.countryCode=incident.location?.countryCode||null;
    incidents.push(incident);
  }
  // Date-only ordering is separate from reportedAt. Never imply midnight
  // publication or incident chronology in source freshness and charts.
  incidents.sort((a,b)=>b.disclosure.submittedDate.localeCompare(a.disclosure.submittedDate)||b.disclosure.recordId.localeCompare(a.disclosure.recordId,undefined,{numeric:true}));
  return {incidents,stats:{totalItems:rows.length,accepted:incidents.length,skipped:0,filtered:0}};
}

/**
 * Parses a feed and returns normalized incidents, newest first.
 */
export function normalizeSourceItems(source, xml, now = new Date()) {
  if(source.parser==='washington-ag-disclosures')return normalizeWashingtonDisclosureRows(source,xml,now);
  const items = parseFeedItems(xml);
  const incidents = [];
  let skipped = 0;
  let filtered = 0;

  for (const item of items) {
    if (!item.link) {
      skipped++;
      continue;
    }

    let incident = null;
    if (source.parser === 'ransomware_claims') {
      incident = normalizeClaims(source, item, now);
    } else if (source.parser === 'ransomware_attacks') {
      incident = normalizeCyberattack(source, item, now);
    } else {
      if (source.coveragePolicy === 'incident-headline' ? (!publisherArticle(source, item.link) || !isExpandedIncidentReport(item.title, source.language, item.description)) : !isIncidentReport(item.title)) {
        filtered++;
        continue;
      }
      incident = normalizeNews(source, item, now);
    }

    if (incident) {
      incident.sourceId = source.id;
      incidents.push(incident);
    } else {
      skipped++;
    }
  }

  incidents.sort((a, b) => new Date(b.reportedAt || b.firstSeenAt) - new Date(a.reportedAt || a.firstSeenAt));
  if (source.maxItems && incidents.length > source.maxItems) {
    incidents.length = source.maxItems;
  }

  return {
    incidents,
    stats: {
      totalItems: items.length,
      accepted: incidents.length,
      skipped,
      filtered
    }
  };
}

export const __testing = {
  KIND_META,
  cleanText,
  sanitizeUrl,
  parseReportedAt,
  detectKind,
  hashId
};
