/**
 * Optional browser-direct public report overlay. Its retrieval timestamp is
 * distinct from the scheduled GitHub Pages archive generation time.
 */
import { matchLocation } from './shared/locations.js?v=26';

export const DIRECT_SOURCE = Object.freeze({
  id: 'the-record',
  name: 'The Record',
  label: 'The Record · browser direct',
  homepage: 'https://therecord.media/',
  url: 'https://therecord.media/feed',
  sourceType: 'news',
  transport: 'browser-direct',
  intervalMs: 180_000,
  timeoutMs: 15_000,
  maxItems: 15
});

const MAX_XML_BYTES = 1_000_000;
const MAX_OVERLAY = 90;
const KIND_META = {
  ransomware_report: { kindGroup: 'RANSOMWARE', typeLabel: 'RANSOMWARE' },
  breach: { kindGroup: 'BREACH', typeLabel: 'BREACH' },
  cyberattack: { kindGroup: 'CYBERATTACK', typeLabel: 'CYBERATTACK' }
};

function decodeDisplayEntities(value) {
  return String(value || '').replace(/&#(x[\da-f]+|\d+);|&(amp|lt|gt|quot|apos|nbsp);/gi, (full, numeric, named) => {
    if (named) return ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '})[named.toLowerCase()];
    const cp = numeric[0].toLowerCase() === 'x' ? parseInt(numeric.slice(1), 16) : Number(numeric);
    return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '';
  });
}

function plainText(value, limit = 620) {
  const text = decodeDisplayEntities(String(value || ''))
    .replace(/<(script|style|iframe|object)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/https?:\/\/\S+/gi, '[link omitted]')
    .replace(/(?:\b\d{1,3}\.){3}\d{1,3}\b/g, '[IP omitted]')
    .replace(/\b(?:[0-9a-f]{1,4}:){2,}[0-9a-f:]+\b|(?<![\w:])::[0-9a-f:]+\b/gi, '[IP omitted]')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

// These incident-selection rules mirror the archive's conservative news filter.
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

const INCIDENT_EXCLUDE_RE = /\b(patch tuesday|cisa adds|known exploited|how to|guide|review|podcast|webinar|opinion|roundup|recap|in other news|sponsored|jobs|appoints|funding|acquisition|settles?|settlement|lawsuit|sued?|indicted|indictment|sentenced|prison|jailed|convicted|charged|pleads? (?:guilty|not guilty)|arrest(?:ed|s)?|take down|takedown|shows signs|identifies new|prevention|protection|insurance|pays? \$|max-severity|flaws? under attack|vulnerability|zero-day flaw|campaign targeting|wiper (?:targets?|targeting)|(?:tips|ways) to (?:stay|protect|avoid|prevent)|on alert|what you need to know|who runs|breach risk|became a reality|reveal how|cyber[- ]?attack threat|needs some explaining|dangers? of)\b/i;
const CLEAR_INCIDENT_RE = /\b(?:confirm(?:s|ed)?|report(?:s|ed)?|disclos(?:es|ed)|suffer(?:s|ed)|was|were|hit by|after|following)\b.{0,85}\b(?:breach(?:es|ed)?|cyber[- ]?attack|ransomware|security incident|hacked|compromised|data (?:stolen|leak)|unauthorized access)\b|\b(?:breach|cyber[- ]?attack|ransomware|hacked|compromised|stolen)\b.{0,80}\b(?:confirmed|disclosed|reported|disrupts?|exposes?|stole|customers?|systems?|victims?)\b/i;

export function isDirectIncidentReport(title) {
  const value = plainText(title, 400);
  if (!value || value.length < 12 || !INCIDENT_INCLUDE_RE.test(value)) return false;
  if (/\?/.test(value) && !CLEAR_INCIDENT_RE.test(value)) return false;
  if (INCIDENT_EXCLUDE_RE.test(value)) return false;
  // Research or analysis can still disclose a real incident, but not general studies.
  if (/\b(research(?:ers?)?|analy[sz]is|report finds)\b/i.test(value) && !CLEAR_INCIDENT_RE.test(value)) return false;
  return true;
}

const AI_MARKER = /\[\s*(?:AI|machine)[ -]+generated(?:\s+(?:summary|description))?\s*\]|^(?:(?:AI|machine)[ -]+generated(?:\s+(?:summary|description))?|(?:summary|description)\s+generated\s+by\s+AI)\s*:/i;

export function canonicalDirectUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(decodeDisplayEntities(value).trim());
    if (url.protocol !== 'https:' || !['therecord.media','www.therecord.media'].includes(url.hostname.toLowerCase()) ||
        url.username || url.password || url.port || !url.pathname || url.pathname === '/' ||
        /^\/(?:feed|rss|atom)(?:\/|\.xml)?$/i.test(url.pathname)) return null;
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$)/i.test(key)) url.searchParams.delete(key);
    }
    if (/^#(?:comments?|respond|utm_[\w-]+)$/i.test(url.hash)) url.hash = '';
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
    url.searchParams.sort();
    return url.href;
  } catch {
    return null;
  }
}

export function directReportedAt(value, now = Date.now()) {
  if (typeof value !== 'string' || !value.trim() || !/\b\d{4}\b/.test(value) ||
      !/\d{1,2}:\d{2}/.test(value) || !/(?:Z|[+-]\d{2}:?\d{2}|GMT|UTC|[ECMP][SD]T)\s*$/i.test(value)) return null;
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (iso) {
    const [, y, m, d, hour, minute, second = '0'] = iso;
    const days = new Date(Date.UTC(Number(y), Number(m), 0)).getUTCDate();
    if (+m < 1 || +m > 12 || +d < 1 || +d > days || +hour > 23 || +minute > 59 || +second > 59) return null;
  }
  const t = Date.parse(value);
  return Number.isFinite(t) && t >= Date.UTC(2000, 0, 1) && t <= now ? new Date(t).toISOString() : null;
}

function childElements(node, name) {
  return Array.from(node?.children || []).filter(child => child.localName === name);
}
function childText(node, names) {
  for (const name of names) {
    const child = childElements(node, name)[0];
    if (child) return child.textContent || '';
  }
  return '';
}

/** Browser XML parsing only, without navigating to any supplied article or embedding markup. */
export function parseDirectXml(xml, Parser = globalThis.DOMParser) {
  if (typeof xml !== 'string' || !xml.trim() || typeof Parser !== 'function' ||
      xml.length > MAX_XML_BYTES || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('Invalid public RSS/Atom response');
  const doc = new Parser().parseFromString(xml, 'application/xml');
  const root = doc.documentElement;
  if (!root || doc.getElementsByTagName('parsererror').length ||
      !['rss','feed'].includes(root.localName)) throw new Error('Invalid public RSS/Atom response');
  let entries, atom = false;
  if (root.localName === 'rss') {
    const channels = childElements(root,'channel');
    if (channels.length !== 1) throw new Error('Invalid public RSS channel');
    entries = childElements(channels[0], 'item');
  } else {
    atom = true;
    entries = childElements(root, 'entry');
  }
  if (entries.length > 500) throw new Error('Public feed exceeds item limit');
  return entries.map(entry => {
    let url = childText(entry,['link']);
    if (atom) {
      const links = childElements(entry,'link');
      const chosen = links.find(l=>l.getAttribute('rel') === 'alternate') || links.find(l=>!l.hasAttribute('rel'));
      url = chosen?.getAttribute('href') || '';
    }
    return {
      title: childText(entry,['title']),
      url,
      summary: childText(entry,['description','summary','encoded','content']),
      published: childText(entry, atom ? ['published'] : ['pubDate','date'])
    };
  });
}

async function stableReportId(url, subtle = globalThis.crypto?.subtle) {
  if (!subtle) throw new Error('Secure browser context needed for direct feed');
  // Match server's existing content identity: SHA-1 only for dedup, not security.
  const digest = await subtle.digest('SHA-1', new TextEncoder().encode(`${DIRECT_SOURCE.id}|${url}`));
  const hex = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('');
  return `news-${hex.slice(0,16)}`;
}

export async function normalizeDirectItems(items, now = Date.now(), subtle = globalThis.crypto?.subtle) {
  if (!Array.isArray(items)) throw new Error('Invalid public feed entries');
  const seen = new Set();
  const incidents = [];
  for (const item of items) {
    const url = canonicalDirectUrl(item?.url);
    const title = plainText(item?.title, 400);
    if (!url || seen.has(url) || !isDirectIncidentReport(title)) continue;
    seen.add(url);
    const rawSummary = String(item.summary || '');
    const omitted = AI_MARKER.test(rawSummary);
    const summary = omitted ? '' : plainText(rawSummary);
    const kind = detectKind(`${title} ${summary}`);
    const location = matchLocation(title, summary);
    const reportedAt = directReportedAt(item.published, now);
    const observedAt = new Date(now).toISOString();
    incidents.push({
      id: await stableReportId(url, subtle),
      kind, ...KIND_META[kind], title, headline:title,
      summary: omitted ? 'The source marked its summary as AI-generated, so it is omitted. Open the linked report for details.' :
        summary || 'No summary provided. Open the publisher’s report for details.',
      ...(omitted ? { summaryProvenance:'source-ai-omitted' } : {}),
      victim:null, group:null, sector:null, dataSize:null,
      // Same conservative affected-location inference as the archive. Unknown
      // geography stays unknown; no IP-based, attacker or infrastructure pins.
      location, country:location?.country || null, countryCode:location?.countryCode || null,
      reportedAt, reportDateStatus: reportedAt ? 'published' : 'unknown',
      firstSeenAt:observedAt, firstSeenProvenance:'browser-direct',
      sourceId:DIRECT_SOURCE.id,
      source:{id:DIRECT_SOURCE.id,name:DIRECT_SOURCE.name,homepage:DIRECT_SOURCE.homepage,url,via:DIRECT_SOURCE.name,
        retrieval:'browser-direct',transport:'browser-direct',directObservedAt:observedAt},
      verification:{status:'reported',label:'PUBLIC REPORT',note:'Reported by The Record and retrieved directly from its public news feed by this browser. ThreatSphere has not independently verified it.' +
        (omitted ? ' AI-generated source description omitted.' : '') }
    });
    if (incidents.length >= DIRECT_SOURCE.maxItems) break;
  }
  return { incidents, itemCount:items.length, accepted:incidents.length };
}

export async function readDirectXml(response, maxBytes = MAX_XML_BYTES) {
  const contentType = response.headers?.get?.('content-type') || '';
  if (/text\/html/i.test(contentType)) throw new Error('Publisher returned HTML, not RSS');
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('Public feed exceeds size limit');
  if (!response.body?.getReader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).length > maxBytes) throw new Error('Public feed exceeds size limit');
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '', total = 0;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(()=>{});
        throw new Error('Public feed exceeds size limit');
      }
      text += decoder.decode(value,{stream:true});
    }
    return text + decoder.decode();
  } finally { reader.releaseLock(); }
}

export function directIdentity(incident) {
  if ((incident?.sourceId || incident?.source?.id) !== DIRECT_SOURCE.id || incident?.verification?.status !== 'reported') return null;
  return canonicalDirectUrl(incident?.source?.url);
}

function sortableTime(value) {
  return typeof value === 'string' ? Date.parse(value) || 0 : 0;
}

/** The archive remains authoritative for matching reports including verified map metadata. */
export function mergeDirectArchive(archive, overlay, health, newIds = [], now = Date.now()) {
  const incidents = Array.isArray(archive?.incidents) ? [...archive.incidents] : [];
  const byIdentity = new Map(incidents.map((i,index)=>[directIdentity(i),index]).filter(([key])=>key));
  const byId = new Set(incidents.map(i=>i.id));
  const directOnlyIds = new Set();
  for (const item of overlay.values()) {
    const existingIndex = byIdentity.get(directIdentity(item));
    if (existingIndex !== undefined) {
      const existing = incidents[existingIndex];
      const oldSeen = sortableTime(existing.firstSeenAt);
      const directSeen = sortableTime(item.firstSeenAt);
      // Preserve first observation provenance and the publisher's archive ID.
      if (directSeen && (!oldSeen || directSeen < oldSeen)) {
        incidents[existingIndex] = {...existing,firstSeenAt:item.firstSeenAt,
          firstSeenProvenance:'browser-direct',archiveFirstSeenAt:existing.firstSeenAt || null};
      }
      continue;
    }
    if (byId.has(item.id)) continue;
    incidents.push(item);
    directOnlyIds.add(item.id);
    byId.add(item.id);
  }
  incidents.sort((a,b)=>(sortableTime(b.reportedAt)||sortableTime(b.firstSeenAt))-(sortableTime(a.reportedAt)||sortableTime(a.firstSeenAt)));
  const stats = { ...(archive?.stats || {}),
    total:incidents.length, located:incidents.filter(i=>i.location).length,
    last24h:incidents.filter(i=>sortableTime(i.reportedAt)>0 && sortableTime(i.reportedAt)>=now-86_400_000 && sortableTime(i.reportedAt)<=now).length,
    dateUnknown:incidents.filter(i=>!sortableTime(i.reportedAt)).length,
    unverifiedClaims:incidents.filter(i=>i.verification?.status==='unverified-claim').length,
    directOnly: directOnlyIds.size, directFeedReports: overlay.size
  };
  return {
    ...(archive || { generatedAt:null,sources:[] }),
    loading:false, incidents, stats, directFeed:{...health},
    directOnly: directOnlyIds.size, directOnlyIds:[...directOnlyIds],
    directNewIds:newIds.filter(id=>directOnlyIds.has(id))
  };
}

export function createDirectState() {
  return {...DIRECT_SOURCE,status:'connecting',lastAttemptAt:null,lastSuccessAt:null,lastErrorAt:null,lastError:null,itemCount:0,accepted:0};
}

/** Merge new reports into a small session overlay. First observed time survives corrections. */
export function updateDirectOverlay(overlay, incoming) {
  const next = new Map(overlay);
  for (const item of incoming) {
    const key=directIdentity(item);
    if (!key) continue;
    const old=next.get(key);
    if (old) {
      next.set(key,{...item,id:old.id,firstSeenAt:old.firstSeenAt,
        reportedAt:item.reportedAt || old.reportedAt,
        reportDateStatus:item.reportedAt || old.reportedAt ? 'published' : 'unknown'});
    } else next.set(key,item);
  }
  if (next.size > MAX_OVERLAY) {
    const sorted=[...next.entries()].sort(([,a],[,b])=>(sortableTime(b.reportedAt)||sortableTime(b.firstSeenAt))-(sortableTime(a.reportedAt)||sortableTime(a.firstSeenAt)));
    return new Map(sorted.slice(0,MAX_OVERLAY));
  }
  return next;
}
