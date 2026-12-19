/**
 * Feed registry, RSS parser, and incident normalizers.
 *
 * Every record emitted here is a public report. Ransomware leak-site claims stay
 * marked as unverified claims; news reports stay marked as reported, not proven.
 */

import { createHash } from 'node:crypto';
import { locationFromCountryCode, matchLocation } from './locations.mjs';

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
  const atomMatch = block.match(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\/?>/i);
  if (atomMatch) return sanitizeUrl(atomMatch[1]);
  const guid = getTag(block, ['guid']);
  if (guid && /^https?:\/\//i.test(unwrapCdata(guid).trim())) return sanitizeUrl(guid);
  return null;
}

export function parseFeedItems(xml) {
  const text = String(xml || '');
  const blocks = [];
  const rssItemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  const atomEntryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let match;
  while ((match = rssItemRe.exec(text)) !== null) blocks.push(match[1]);
  if (blocks.length === 0) {
    while ((match = atomEntryRe.exec(text)) !== null) blocks.push(match[1]);
  }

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
      pubDate: cleanText(getTag(block, ['pubDate', 'published', 'updated', 'dc:date']), 80),
      categories
    };
  });
}

function parseReportedAt(value, fallbackNow) {
  if (!value) return fallbackNow.toISOString();
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return fallbackNow.toISOString();
  // Some feeds publish in the future because of timezone mistakes.
  const maxFuture = fallbackNow.getTime() + 24 * 60 * 60 * 1000;
  if (parsed.getTime() > maxFuture) return fallbackNow.toISOString();
  if (parsed.getTime() < Date.UTC(2000, 0, 1)) return fallbackNow.toISOString();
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
    victim,
    group,
    sector,
    dataSize,
    location,
    country: location?.country || null,
    countryCode: location?.countryCode || null,
    reportedAt,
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
  if (/\b(data\s+)?breach|\bdata (leak|theft|exposure)|\bleaked\b|\bstolen\b|\bexposed\b|\bcompromised\b|\bexfiltrat|\baccount takeover|\bcredential theft|\bfuite\b|\bvol[eé]es?\b|\bexpos[eé]es?\b|vazamento|datenleck|情報漏えい|유출|утечк/i.test(value)) {
    return 'breach';
  }
  return 'cyberattack';
}

const INCIDENT_INCLUDE_RE = /\b(hacked|hacking|hacks?|hackers? (?:hit|target(?:s|ed|ing)?|steal|stole|breach(?:ed)?|dump(?:ed)?|leak(?:ed)?|claim(?:ed)?)|breach(?:es|ed)?|security incident|ransomware|ransom\b|extort(?:ed|ion)?|cyber[- ]?attacks?|cyber[- ]?incidents?|cybersecurity incident|data (?:leak|theft|exposure)|leaked|compromised|intrusion|ddos|wiper|defaced|defacement|account takeover|stolen|exposed|hit by|(?:takes?|took|taken|went|goes|knocked).{0,80}\boffline\b)\b/i;

const INCIDENT_EXCLUDE_RE = /\b(patch tuesday|cisa adds|known exploited|how to|guide|review|podcast|webinar|opinion|roundup|in other news|sponsored|jobs|appoints|funding|acquisition|settles?|settlement|lawsuit|sued?|indicted|sentenced|prison|jailed|convicted|charged|pleads? (?:guilty|not guilty)|arrest(?:ed|s)?|take down|takedown|shows signs|identifies new|research(?:ers?)?|analy[sz]is|prevention|protection|insurance|pays? \$|max-severity|flaws? under attack|under attack|vulnerability|zero-day flaw|campaign targeting|wiper (?:targets?|targeting))\b/i;

export function isIncidentReport(title) {
  const value = stripHtml(title);
  if (!value || value.length < 12) return false;
  return INCIDENT_INCLUDE_RE.test(value) && !INCIDENT_EXCLUDE_RE.test(value);
}

function normalizeClaims(source, item, now) {
  const rawTitle = item.title.replace(/^[^\p{L}\p{N}]+/u, '').trim();
  const victimMatch = rawTitle.match(/^(.+?)\s+has just published a new victim\s*:\s*(.+)$/i);
  const group = victimMatch ? victimMatch[1].trim() : null;
  const victim = victimMatch ? victimMatch[2].trim() : rawTitle;
  if (!victim) return null;

  const countryCode = item.categories.find((c) => /^[A-Z]{2}$/i.test(c) && locationFromCountryCode(c));
  const location = locationFromCountryCode(countryCode);

  const plainDesc = stripHtml(item.description);
  const sector = (plainDesc.match(/\bSector:\s*([^|\n]+)/i)?.[1] || '').trim() || null;
  const status = (plainDesc.match(/\bStatus:\s*([^|\n]+)/i)?.[1] || '').trim() || null;
  const dataSize = (plainDesc.match(/\bData size:\s*([^|\n]+)/i)?.[1] || '').trim() || null;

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
  const summarySource = [metaLine, descriptionBody].filter(Boolean).join(' — ') || `${victim} was listed by ${group || 'a ransomware group'} on a leak site.`;

  return buildIncident({
    id: hashId('rl-claim', item.link || `${group}|${victim}|${item.pubDate}`),
    kind: 'ransomware_claim',
    title: victim,
    headline: rawTitle,
    summary: cleanText(summarySource, 620),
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
      note: 'This is a ransomware group claim mirrored by Ransomware.live. A leak-site listing is not proof that data was stolen. ThreatSphere has not independently verified it.'
    }
  });
}

const GENERIC_ATTACK_TITLES = /^(today'?s information|cybersecurity incident|cyber incident|informacja.*|證期權|報道資料|お知らせ)$/i;

function normalizeCyberattack(source, item, now) {
  const title = item.title.trim();
  if (!title) return null;

  const rawDescription = item.description.trim();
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
    const isoMatch = rawDescription.match(/\[([A-Za-z]{3})\]/);
    if (isoMatch) iso3 = isoMatch[1].toUpperCase();
    body = rawDescription.replace(/^Victim:.*?\[[A-Za-z]{3}\]\s*/s, '');
  }

  const summary = cleanText(body, 620);
  const location = locationFromCountryCode(iso3) || matchLocation(title, summary);
  const kind = detectKind(`${title} ${summary}`);

  const displayTitle = victim || (GENERIC_ATTACK_TITLES.test(title) ? 'Reported cyberattack' : title);
  const headline = title;

  return buildIncident({
    id: hashId('rl-attack', item.link || `${victim}|${title}|${item.pubDate}`),
    kind,
    title: displayTitle,
    headline,
    summary: summary || `${displayTitle}${location ? ` (${location.country})` : ''} was reported as a cyberattack victim.`,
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
      note: 'This incident was publicly reported and summarized by Ransomware.live from the linked article. ThreatSphere has not independently verified it.'
    }
  });
}

function normalizeNews(source, item, now) {
  const title = item.title.trim();
  if (!title) return null;

  const summary = cleanText(item.description, 620);
  const location = matchLocation(title, summary);
  const kind = detectKind(`${title} ${summary}`);

  return buildIncident({
    id: hashId('news', item.link || `${title}|${item.pubDate}`),
    kind,
    title,
    headline: title,
    summary: summary || 'No summary was provided in the feed. Open the original report for details.',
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
      note: `Reported by ${source.name}. ThreatSphere has not independently verified this report.`
    }
  });
}

/**
 * Parses a feed and returns normalized incidents, newest first.
 */
export function normalizeSourceItems(source, xml, now = new Date()) {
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
      if (!isIncidentReport(item.title)) {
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

  incidents.sort((a, b) => new Date(b.reportedAt) - new Date(a.reportedAt));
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
