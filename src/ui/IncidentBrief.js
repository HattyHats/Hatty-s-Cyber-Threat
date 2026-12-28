/**
 * Conservative intelligence summaries from source-provided report text.
 * No risk score, external lookup, inferred attacker identity, or claim verification.
 * Unknown is an intentional result when available text does not document impact.
 */
const DAY_MS = 86_400_000;
const REPORT_WINDOW_MS = 3 * DAY_MS;
const MAX_RELATED = 6;
const UNCERTAIN = /\b(?:may|might|could|possibly|possible|potentially|suspected|allegedly|alleged|unconfirmed|unclear|reportedly|claims?|claimed|claiming|not yet|no evidence|no indication|not confirmed|under investigation)\b/i;
const SOURCE_CLAIM = /\b(?:gang|group|hacker|attacker|criminal)s?\s+(?:says?|said|asserts?|asserted|alleges?|alleged)|\baccording to (?:the |a )?(?:gang|group|hacker|attacker|criminal)/i;
const NEGATED = /\b(?:no|not|never|neither|nor|without|unaffected|denied|denies|deny|ruled out)\b/i;

export function isUnverifiedClaim(incident) {
  return incident?.kind === 'ransomware_claim' || incident?.verification?.status === 'unverified-claim';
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

// Use source-labelled victims and narrowly extracted capitalized names at the
// beginning of headlines. Never link records by keyword, country, attacker or sector alone.
function extractCandidateName(incident) {
  const victim = typeof incident?.victim === 'string' ? incident.victim.trim() : '';
  if (victim) {
    const norm = normalizedName(victim);
    if (norm.length >= 5 && !/^\d+$/.test(norm)) return { name: norm, explicit: true };
    return null;
  }
  const title = String(incident?.title || incident?.headline || '').trim();
  const prefix = title.match(/^(.{5,75}?)\s+(?:discloses?|confirms?|reports?|warns?|says?|hit by|suffers?|reveals?|notifies?|announces?)\b/i)?.[1];
  if (!prefix) return null;
  const tokens = prefix.split(/\s+/);
  if (tokens.length < 2 || tokens.length > 6 || !tokens.every(token => /^(?:[\p{Lu}\d]|[&])|^(?:of|the|and)$/u.test(token))) return null;
  const name = normalizedName(prefix);
  if (/^(?:a|the|an|some|several|new|major|latest|global|national|local|us|uk) /.test(name) ||
      /\b(?:company|companies|hospital|hospitals|agency|agencies|organization|organisation|government|university|school|users|platform|researchers|hackers?|cyberattack|breach|attack|data|ransomware)$/.test(name)) return null;
  return { name, explicit: false };
}

function hasName(title, name) {
  return (' ' + normalizedName(title) + ' ').includes(' ' + name + ' ');
}

function clearlySharedName(first, second) {
  const a = extractCandidateName(first);
  const b = extractCandidateName(second);
  if (a && b && a.name === b.name) return true;
  // A source-labelled victim name can occur within another source headline,
  // but require a multi-token name (single brand words can be ambiguous).
  for (const [known, other] of [[a, second], [b, first]]) {
    if (known?.explicit && known.name.split(' ').length >= 2 &&
        hasName(other?.headline || other?.title, known.name)) return true;
  }
  return false;
}

function dateValue(value) {
  if (typeof value !== 'string' || !value.trim()) return NaN;
  return Date.parse(value);
}

export function findRelatedReports(incident, incidents, limit = MAX_RELATED) {
  const related = [];
  const currentUrl = canonicalReportUrl(incident?.source?.url);
  const currentTime = dateValue(incident?.reportedAt);
  const seen = new Set();
  if (!incident || !Array.isArray(incidents)) return related;

  for (const other of incidents) {
    if (!other || other.id === incident.id || !other.id || seen.has(other.id)) continue;
    const otherUrl = canonicalReportUrl(other.source?.url);
    const direct = currentUrl !== null && currentUrl === otherUrl;
    const otherTime = dateValue(other.reportedAt);
    const close = Number.isFinite(currentTime) && Number.isFinite(otherTime) &&
      Math.abs(currentTime - otherTime) <= REPORT_WINDOW_MS;
    const sameType = Boolean(incident.kindGroup) && incident.kindGroup === other.kindGroup;
    if (!direct && (!close || !sameType || !clearlySharedName(incident, other))) continue;
    seen.add(other.id);
    related.push({
      incident: other,
      relation: direct ? 'same-url' : 'possible',
      distance: close ? Math.abs(currentTime - otherTime) : Infinity
    });
  }
  related.sort((a, b) => Number(b.relation === 'same-url') - Number(a.relation === 'same-url')
    || a.distance - b.distance || String(a.incident.id).localeCompare(String(b.incident.id)));
  return related.slice(0, Math.max(0, Math.min(MAX_RELATED, Number.isFinite(limit) ? limit : MAX_RELATED)));
}
