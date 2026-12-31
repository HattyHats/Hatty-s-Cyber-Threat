/**
 * Conservative intelligence summaries from source-provided report text.
 * No risk score, external lookup, inferred attacker identity, or claim verification.
 * Unknown is an intentional result when available text does not document impact.
 */
import { isOfficialDisclosure, submissionDay } from './Disclosure.js?v=27';

const DAY_MS = 86_400_000;
const REPORT_WINDOW_MS = 3 * DAY_MS;
const MAX_RELATED = 6;
const GENERIC_ORGANIZATION = /^(?:unknown|undisclosed|unidentified|anonymous|unnamed|not (?:known|disclosed|named)|no name|various|several|multiple|a |an |some )|\b(?:unspecified|unidentified)\b/i;
const GENERIC_NAME_WORDS = new Set(['unknown','unnamed','company','companies','organization','organisation','victim','victims','firm','business','corporation','group','government','agency','bank','hospital','school','university','healthcare','insurance','security','technology','telecom','national','local','international','global','foreign','public','private','major','large','small','american','european','us','uk','the','of','and','provider','providers','operator','manufacturer','retailer','vendor','software','service','services','network','networks','department','authority','council','county','city','state','municipal','regional','federal','ransomware','attack','data','breach']);
const UNCERTAIN = /\b(?:may|might|could|possibly|possible|potentially|suspected|allegedly|alleged|unconfirmed|unclear|reportedly|claims?|claimed|claiming|not yet|no evidence|no indication|not confirmed|under investigation)\b/i;
const SOURCE_CLAIM = /\b(?:gang|group|hacker|attacker|criminal)s?\s+(?:says?|said|asserts?|asserted|alleges?|alleged)|\baccording to (?:the |a )?(?:gang|group|hacker|attacker|criminal)/i;
const NEGATED = /\b(?:no|not|never|neither|nor|without|unaffected|denied|denies|deny|ruled out)\b/i;

export function isUnverifiedClaim(incident) {
  return incident?.kind === 'ransomware_claim' || incident?.verification?.status === 'unverified-claim';
}

/**
 * Trusted provenance supplied by the dedicated regulator ingestion path.
 * A label in a news headline, unverified claim, or URL alone is insufficient.
 */
export function officialDisclosureInfo(incident) {
  const d = incident?.disclosure;
  if (isUnverifiedClaim(incident) || !isOfficialDisclosure(incident)) return null;
  const submittedDate = d.datePrecision === 'day' ? submissionDay(incident) : null;
  const affectedResidents = Number.isSafeInteger(d.affectedResidents) && d.affectedResidents >= 0
    ? d.affectedResidents : null;
  const notifyingEntity = typeof d.notifyingEntity === 'string' && d.notifyingEntity.trim()
    ? d.notifyingEntity.trim().slice(0,200) : null;
  return { authority:'Washington State Attorney General’s Office',submittedDate,affectedResidents,notifyingEntity };
}

const IMPACT_PATTERNS = [
  {
    type: 'Essential service / safety impact',
    serious: true,
    matches: [
      /\b(?:patient care|emergency care|ambulance services?|emergency services?|medical treatments?|surgeries|operations? and procedures)\b.{0,55}\b(?:suspended|disrupted|cancelled|canceled|delayed|diverted|unavailable|halted)\b/i,
      /\b(?:suspended|disrupted|cancelled|canceled|delayed|diverted|halted)\b.{0,55}\b(?:patient care|emergency care|ambulance services?|emergency services?|medical treatments?|surgeries)\b/i,
      /\b(?:power|electricity|drinking water|water supply)\b.{0,35}\b(?:service (?:was |were )?)?(?:cut off|interrupted|outage|suspended)\b/i
    ]
  },
  {
    type: 'Financial loss / theft',
    serious: true,
    matches: [
      /\b(?:theft of|lost|stole|stolen)\b.{0,70}(?:\$[\d,.]+|€[\d,.]+|£[\d,.]+|\b(?:cryptocurrency|funds|money|digital assets)\b)/i,
      /(?:\$[\d,.]+|€[\d,.]+|£[\d,.]+|\b(?:cryptocurrency|funds|money|digital assets)\b).{0,45}\b(?:stolen|lost)\b/i,
      /\b(?:financial losses?|funds were stolen|financial theft)\b/i
    ]
  },
  {
    type: 'Information accessed / exposed',
    matches: [
      /\b(?:unauthorized|illicit|illicitly)\b.{0,60}\baccess(?:ed)?\b.{0,60}\b(?:data|information|records|files|credentials|accounts?|environments?|sandboxes)\b/i,
      /\b(?:data|information|records|files|credentials|passwords?|identities|database)\b.{0,55}\b(?:exposed|accessed|copied|leaked|stolen|compromised|exfiltrated|encrypted|published)\b/i,
      /\b(?:exposed|accessed|copied|leaked|stolen|compromised|exfiltrated|encrypted|published)\b.{0,45}\b(?:data|information|records|files|credentials|passwords?|database)\b/i
    ]
  },
  {
    type: 'System / account access',
    matches: [
      /\b(?:intruder|hackers?|attackers?|unauthorized (?:third )?party|third party)\b.{0,45}\b(?:gained access|accessed)\b.{0,80}\b(?:systems?|accounts?|environments?|sandboxes|platforms?|network|cloud)\b/i,
      /\bunauthorized (?:third-party )?access\b.{0,55}\b(?:systems?|accounts?|environments?|sandboxes|platforms?|network|cloud)\b/i
    ]
  },
  {
    type: 'Service / operational disruption',
    matches: [
      /\b(?:shut down|take[n]? .{0,30}offline|took .{0,30}offline|knock(?:ed)? .{0,30}offline|service errors?|service outages?|outage hit|global learning platform outage)\b/i,
      /\b(?:systems?|services?|platforms?|applications?|operations?|websites?|classes)\b.{0,45}\b(?:offline|unavailable|inaccessible|disrupted|suspended|halted|delayed|cancelled|canceled|encrypted|outage|errors?)\b/i,
      /\b(?:disrupted|suspended|halted|delayed|cancelled|canceled|disrupts|delays)\b.{0,35}\b(?:systems?|services?|platforms?|applications?|operations?|websites?|classes|access)\b/i
    ]
  }
];

function sentences(incident) {
  return [...new Set([incident?.headline || incident?.title, incident?.summary]
    .filter(v => typeof v === 'string' && v.trim())
    .flatMap(v => v.trim().split(/(?<=[.!?])\s+(?=[A-Z0-9"'“])/))
    .map(v => v.trim()))];
}

function hasPattern(sentence, rule) {
  return rule.matches.some(pattern => pattern.test(sentence));
}

export function analyzeImpact(incident) {
  if (incident?.legacyFilterReview) return { status: 'uncertain', severity: 'Not assessed', label: 'Archived coverage · review', note: 'This older entry no longer meets the current incident filter; it is retained as context, not evidence of a new incident.', evidence: [] };
  const official = officialDisclosureInfo(incident);
  if (official) return {
    status:'unknown', severity:'Not established', label:'Regulator filing metadata',
    note:'The source establishes that a notice was filed. Its reported Washington resident count alone does not establish severity, precise scope or who was responsible.', evidence:[]
  };
  if (isUnverifiedClaim(incident)) {
    return {
      status: 'unverified',
      severity: 'Not assessed',
      label: 'Unverified claim',
      note: 'A leak-site listing alone does not establish a breach or its severity. Reported harm, access and data size are not independently verified.',
      evidence: []
    };
  }

  const reported = [];
  const uncertain = [];
  const text = sentences(incident);
  for (const rule of IMPACT_PATTERNS) {
    const clear = text.find(s => !NEGATED.test(s) && !UNCERTAIN.test(s) && !SOURCE_CLAIM.test(s) && hasPattern(s, rule));
    if (clear) {
      reported.push({ type: rule.type, serious: !!rule.serious, text: clear });
      continue;
    }
    const qualified = text.find(s => !NEGATED.test(s) && (UNCERTAIN.test(s) || SOURCE_CLAIM.test(s)) && hasPattern(s, rule));
    if (qualified) uncertain.push({ type: rule.type, serious: false, text: qualified, uncertain: true });
  }
  if (reported.length) {
    return {
      status: 'reported',
      severity: reported.some(e => e.serious) ? 'Serious reported consequences' : 'Reported impact; scope unknown',
      label: 'Source-described consequences',
      note: 'These impact categories reflect wording in the available report, not an independent finding or numerical severity score. Read the original report for scope and updates.',
      evidence: [...reported, ...uncertain]
    };
  }
  if (uncertain.length) {
    return {
      status: 'uncertain',
      severity: 'Not established',
      label: 'Possible consequences described',
      note: 'The available report uses qualified or uncertain language. Consequences and severity are not established.',
      evidence: uncertain
    };
  }
  return {
    status: 'unknown',
    severity: 'Not established',
    label: 'Impact not established',
    note: 'The available headline and summary do not establish consequences with sufficient specificity. This does not mean that there was no impact.',
    evidence: []
  };
}

export function attributionFor(incident) {
  if (officialDisclosureInfo(incident)) return {
    label:'No structured actor attribution', confidence:'Unknown',
    note:'The regulator filing metadata does not identify a verified perpetrator. A notifying organization or map anchor is not attacker attribution.'
  };
  if (isUnverifiedClaim(incident)) {
    return {
      label: incident?.group ? String(incident.group) : 'Claimant not stated',
      confidence: 'Unverified claim',
      note: 'Named by the claim-monitor source. The tracker has not established who conducted the incident.'
    };
  }
  if (typeof incident?.group === 'string' && incident.group.trim()) {
    return {
      label: incident.group,
      confidence: 'Source-reported attribution',
      note: 'The source names a group. Responsibility has not been independently established by this tracker.'
    };
  }
  return {
    label: 'No structured actor attribution',
    confidence: 'Unknown',
    note: 'The tracker has no explicit attributed actor field for this report. Refer to the original source for any allegations or findings. A mapped location is not an attacker location.'
  };
}

/** Only an article URL, never the site homepage, establishes a direct URL link. */
export function canonicalReportUrl(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    if (url.pathname === '/' && !url.search) return null;
    const host = url.host.toLowerCase().replace(/^www\./, '');
    const params = new URLSearchParams(url.search);
    for (const key of [...params.keys()]) {
      if (/^(utm_.*|fbclid|gclid|mc_cid|mc_eid)$/i.test(key)) params.delete(key);
    }
    params.sort();
    const path = url.pathname.replace(/\/$/, '') || '/';
    if (path === '/' && !params.size) return null;
    return host + path + (params.size ? '?' + params.toString() : '');
  } catch {
    return null;
  }
}

function normalizedName(value) {
  return String(value || '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

function credibleName(name, explicit) {
  // Avoid placeholders and generic descriptions, which would link unrelated
  // incidents across publishers. A one-word name needs explicit source fields.
  if (name.length < 5 || /^\d+$/.test(name) || GENERIC_ORGANIZATION.test(name)) return false;
  const tokens = name.split(' ');
  if (tokens.every(token => GENERIC_NAME_WORDS.has(token))) return false;
  return tokens.length >= 2 || (explicit && name.length >= 6);
}

// Use source-labelled victims and narrowly extracted capitalized names at the
// beginning of headlines. Never link records by keyword, country, attacker or sector alone.
function extractCandidateName(incident) {
  // A regulator's notifying entity is associated with the filing, not
  // assumed to be the affected party. Only use it as matching-name evidence.
  const filing = officialDisclosureInfo(incident);
  if (filing) {
    const name = normalizedName(filing.notifyingEntity);
    return credibleName(name, true) ? { name, explicit:true, filer:true } : null;
  }
  const victim = typeof incident?.victim === 'string' ? incident.victim.trim() : '';
  if (victim) {
    const norm = normalizedName(victim);
    if (credibleName(norm, true)) return { name: norm, explicit: true };
    return null;
  }
  const title = String(incident?.title || incident?.headline || '').trim();
  const prefix = title.match(/^(.{5,75}?)\s+(?:discloses?|confirms?|reports?|warns?|says?|hit by|suffers?|reveals?|notifies?|announces?|updates?|revises?|issues?|publishes?)\b/i)?.[1];
  if (!prefix) return null;
  const tokens = prefix.split(/\s+/);
  if (tokens.length < 2 || tokens.length > 6 || !tokens.every(token => /^(?:[\p{Lu}\d]|[&])|^(?:of|the|and)$/u.test(token))) return null;
  const name = normalizedName(prefix);
  if (/^(?:a|the|an|some|several|new|major|latest|global|national|local|us|uk) /.test(name) ||
      /\b(?:company|companies|hospital|hospitals|agency|agencies|organization|organisation|government|university|school|users|platform|researchers|hackers?|cyberattack|breach|attack|data|ransomware)$/.test(name)) return null;
  return credibleName(name, false) ? { name, explicit: false } : null;
}

function namedSubject(title, name) {
  const normalized = ' ' + normalizedName(title) + ' ';
  const token = ' ' + name + ' ';
  const at = normalized.indexOf(token);
  if (at < 0) return false;
  const after = normalized.slice(at + token.length);
  const before = normalized.slice(0, at + 1);
  // Do not confuse a referenced company (research source, attribution,
  // supplier, or comparison) with the party described by the alert.
  if (/\b(?:according to|reported by|researchers at|research from|unrelated to|not|without)\s*$/.test(before)) return false;
  return /^(?:hit by|targeted by|suffers?|discloses?|confirms?|reports?|warns?|reveals?|notifies?|announces?|updates?|revises?|breach|ransomware|cyberattack|cyber attack|data breach)\b/.test(after);
}

function sharedOrganization(first, second) {
  const a = extractCandidateName(first);
  const b = extractCandidateName(second);
  if (a && b && a.name === b.name) {
    // Only accept a single-token name when both records explicitly name it.
    if (a.name.includes(' ') || (a.explicit && b.explicit)) {
      return { name: a.name, reason: a.filer || b.filer ? 'filing-organization-match' :
        a.explicit && b.explicit ? 'source-named-organization' : 'named-headline-subject' };
    }
  }
  // Never override different explicit victim fields, even if one mentions
  // the other organization in a headline.
  if (a?.explicit && b?.explicit) return null;
  for (const [known, other] of [[a, second], [b, first]]) {
    if (known?.explicit && known.name.includes(' ') &&
        namedSubject(other?.headline || other?.title, known.name)) {
      return { name: known.name, reason: known.filer ? 'filing-organization-match' : 'source-name-in-headline' };
    }
  }
  return null;
}

/**
 * The publisher must overtly describe a revision/follow-up of an incident.
 * Tracker receipt timestamps, a later report, a different source or an
 * ordinary confirmation are not evidence of an update.
 */
export function sourceDescribesUpdate(incident) {
  if (!incident || incident.legacyFilterReview || isUnverifiedClaim(incident) || officialDisclosureInfo(incident)) return false;
  const headline = String(incident.headline || incident.title || '');
  if (/\b(?:no|not|without|awaiting) (?:an? |any |the )?(?:update|follow[ -]up|revision)\b/i.test(headline)) return false;
  return /\b(?:follow[ -]up (?:on|to|report|statement|notice)|(?:updates?|updated|revises?|revised|amends?|amended|corrects?|corrected) (?:its |the |their |a |an )?(?:(?:prior|previous|earlier) )?(?:breach|ransomware|cyber(?:attack| attack)|incident|security incident|data breach|breach notification|notification|disclosure|statement|affected (?:count|total)|victim count)|(?:issues?|publishes?|releases?) (?:an? |its |the )?(?:updated|follow[ -]up|revised|corrected) (?:breach|incident|security|ransomware|cyber(?:attack| attack)|disclosure|notification|statement|notice)|(?:breach|incident|ransomware|cyber(?:attack| attack)) (?:update|follow[ -]up)\s*[:–—-])\b/i.test(headline);
}

function dateValue(value) {
  if (typeof value !== 'string' || !value.trim()) return NaN;
  return Date.parse(value);
}

export function findRelatedReports(incident, incidents, limit = MAX_RELATED) {
  const related = [];
  const currentUrl = canonicalReportUrl(incident?.source?.url);
  const currentTime = dateValue(incident?.reportedAt);
  const currentFiling = officialDisclosureInfo(incident)?.submittedDate;
  const seen = new Set();
  if (!incident || !Array.isArray(incidents)) return related;

  for (const other of incidents) {
    if (!other || other.id === incident.id || !other.id || seen.has(other.id)) continue;
    const otherUrl = canonicalReportUrl(other.source?.url);
    const direct = currentUrl !== null && currentUrl === otherUrl;
    const otherTime = dateValue(other.reportedAt);
    const otherFiling = officialDisclosureInfo(other)?.submittedDate;
    const hasFilingDate = !!(currentFiling || otherFiling);
    const currentDay = currentFiling || (Number.isFinite(currentTime) ? new Date(currentTime).toISOString().slice(0,10) : null);
    const otherDay = otherFiling || (Number.isFinite(otherTime) ? new Date(otherTime).toISOString().slice(0,10) : null);
    const distance = hasFilingDate && currentDay && otherDay
      ? Math.abs(Date.parse(currentDay) - Date.parse(otherDay))
      : Number.isFinite(currentTime) && Number.isFinite(otherTime)
        ? Math.abs(currentTime - otherTime) : Infinity;
    const close = distance <= REPORT_WINDOW_MS;
    const sameType = Boolean(incident.kindGroup) && incident.kindGroup === other.kindGroup;
    const organization = !direct && close && sameType ? sharedOrganization(incident, other) : null;
    if (!direct && !organization) continue;
    if (!direct && hasFilingDate && organization.reason === 'named-headline-subject') continue;
    seen.add(other.id);
    related.push({
      incident: other,
      relation: direct ? 'same-url' : 'possible',
      evidence: direct ? 'same-article-url' : organization.reason,
      organization: organization?.name || null,
      calendarDateComparison: hasFilingDate && !direct,
      distance: close ? distance : Infinity
    });
  }
  related.sort((a, b) => Number(b.relation === 'same-url') - Number(a.relation === 'same-url')
    || a.distance - b.distance || String(a.incident.id).localeCompare(String(b.incident.id)));
  return related.slice(0, Math.max(0, Math.min(MAX_RELATED, Number.isFinite(limit) ? limit : MAX_RELATED)));
}
