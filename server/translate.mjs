/**
 * English translation for reported incidents.
 *
 * Uses Google Translate's public web endpoint (no API key), batches texts,
 * caches results on disk, and fails open: if translation is unavailable, the
 * original report text stays in place and the incident is marked as failed.
 *
 * Only display text is translated. The original fields are kept in
 * incident.original for provenance and JSON export.
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchLocation } from './locations.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CACHE_PATH = path.join(__dirname, '..', '.cache', 'translations.json');
const ENDPOINT = 'https://clients5.google.com/translate_a/t';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PROVIDER_NAME = 'Google Translate';
const MAX_BATCH_ITEMS = 20;
const MAX_BATCH_CHARS = 5000;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 2;
const MAX_CACHE_ENTRIES = 5000;

const LANGUAGE_NAMES = {
  af: 'Afrikaans',
  am: 'Amharic',
  ar: 'Arabic',
  be: 'Belarusian',
  bg: 'Bulgarian',
  bn: 'Bengali',
  ca: 'Catalan',
  cs: 'Czech',
  da: 'Danish',
  de: 'German',
  el: 'Greek',
  es: 'Spanish',
  et: 'Estonian',
  eu: 'Basque',
  fa: 'Persian',
  fi: 'Finnish',
  fr: 'French',
  ga: 'Irish',
  gl: 'Galician',
  gu: 'Gujarati',
  he: 'Hebrew',
  hi: 'Hindi',
  hr: 'Croatian',
  hu: 'Hungarian',
  hy: 'Armenian',
  id: 'Indonesian',
  is: 'Icelandic',
  it: 'Italian',
  ja: 'Japanese',
  ka: 'Georgian',
  kk: 'Kazakh',
  km: 'Khmer',
  kn: 'Kannada',
  ko: 'Korean',
  lt: 'Lithuanian',
  lv: 'Latvian',
  mk: 'Macedonian',
  ml: 'Malayalam',
  mn: 'Mongolian',
  mr: 'Marathi',
  ms: 'Malay',
  mt: 'Maltese',
  my: 'Burmese',
  ne: 'Nepali',
  nl: 'Dutch',
  no: 'Norwegian',
  pa: 'Punjabi',
  pl: 'Polish',
  pt: 'Portuguese',
  ro: 'Romanian',
  ru: 'Russian',
  si: 'Sinhala',
  sk: 'Slovak',
  sl: 'Slovenian',
  sq: 'Albanian',
  sr: 'Serbian',
  sv: 'Swedish',
  sw: 'Swahili',
  ta: 'Tamil',
  te: 'Telugu',
  th: 'Thai',
  tl: 'Tagalog',
  tr: 'Turkish',
  uk: 'Ukrainian',
  ur: 'Urdu',
  uz: 'Uzbek',
  vi: 'Vietnamese',
  zh: 'Chinese',
  zu: 'Zulu'
};

const ENGLISH_MARKERS = new Set([
  'the', 'and', 'of', 'to', 'in', 'for', 'with', 'from', 'by', 'at', 'as', 'is', 'are', 'was', 'were',
  'be', 'been', 'being', 'has', 'have', 'had', 'that', 'this', 'these', 'those', 'it', 'its', 'after',
  'before', 'over', 'under', 'about', 'into', 'not', 'but', 'or', 'said', 'says', 'new', 'more', 'than',
  'which', 'who', 'whom', 'whose', 'will', 'can', 'could', 'would', 'should', 'may', 'might', 'must',
  'their', 'they', 'them', 'his', 'her', 'he', 'she', 'we', 'you', 'an', 'a', 'due', 'amid',
  'following', 'against', 'between', 'through', 'during', 'also', 'some', 'all', 'up', 'out', 'off', 'on',
  'if', 'while', 'when', 'where', 'how', 'why', 'what', 'both', 'each', 'other', 'others', 'such', 'only',
  'own', 'same', 'so', 'too', 'very', 'just', 'now', 'then', 'there', 'here', 'one', 'two', 'three', 'four',
  'five', 'first', 'last', 'latest', 'report', 'reports', 'reported', 'reporting', 'incident', 'incidents',
  'cyberattack', 'cyberattacks', 'cyber', 'attack', 'attacks', 'breach', 'breaches', 'data', 'hackers',
  'hacker', 'security', 'company', 'companies', 'firm', 'firms', 'victim', 'victims', 'affected', 'exposed',
  'stolen', 'leaked', 'ransomware', 'systems', 'network', 'service', 'services', 'website', 'online',
  'customers', 'accounts', 'million', 'thousands', 'hundreds', 'confirm', 'confirms', 'confirmed',
  'disclosure', 'disclosed', 'hit', 'hits', 'targeting', 'targets', 'targeted', 'warns', 'warning', 'outage',
  'offline', 'provider', 'platform', 'group', 'groups', 'gang', 'claims', 'claimed', 'stole', 'published',
  'compromised', 'exposes', 'leak', 'leaks', 'impacting', 'disrupts', 'disrupted', 'systems'
]);

// French function words plus words common in French cyber-incident reports.
const FRENCH_MARKERS = new Set([
  'le', 'la', 'les', 'un', 'une', 'des', 'du', 'de', 'au', 'aux', 'et', 'en', 'dans', 'pour', 'par', 'sur',
  'avec', 'sans', 'sous', 'entre', 'vers', 'chez', 'est', 'sont', 'ont', 'ete', 'etre', 'qui', 'que', 'quoi',
  'dont', 'ou', 'ce', 'cet', 'cette', 'ces', 'son', 'sa', 'ses', 'leur', 'leurs', 'nous', 'vous', 'ils',
  'elles', 'il', 'elle', 'se', 'ne', 'pas', 'plus', 'moins', 'tres', 'apres', 'avant', 'selon', 'face',
  'suite', 'lors', 'depuis', 'pendant', 'comme', 'mais', 'donc', 'car', 'si', 'tout', 'tous', 'toute',
  'toutes', 'autre', 'autres', 'meme', 'aussi', 'encore', 'deja', 'fait', 'faire', 'peut', 'peuvent', 'doit',
  'doivent', 'victime', 'victimes', 'attaque', 'attaques', 'cyberattaque', 'cyberattaques', 'donnees',
  'volees', 'exposees', 'piratage', 'pirates', 'rancongiciel', 'securite', 'incident', 'incidents',
  'entreprise', 'entreprises', 'societe', 'groupe', 'groupes', 'clients', 'client', 'service', 'services',
  'systeme', 'systemes', 'ministere', 'gouvernement', 'agence', 'autorite', 'police', 'gendarmerie',
  'douanes', 'ville', 'commune', 'departement', 'region', 'province', 'etat', 'pays', 'nationale',
  'nationaux', 'nationales', 'general', 'generale', 'publique', 'publics', 'publiques', 'sante', 'sociale',
  'sociaux', 'inspection', 'federal', 'federale', 'nouvelle', 'nouveau', 'ecosse', 'suedoise', 'suede',
  'finlande', 'alberta', 'entrepot', 'reservation', 'electronique', 'enseignement', 'superieur', 'superieure',
  'etablissement', 'etablissements', 'gestion', 'peche', 'chasse', 'plateforme', 'filiale', 'application',
  'centrale', 'clinique', 'hopital', 'hopitaux', 'universite', 'ecole', 'banque', 'agricole', 'transports',
  'energie', 'electricite', 'telecom', 'operateur', 'fournisseur', 'hebergeur', 'logiciel', 'editeur',
  'employes', 'patients', 'etudiants', 'mairie', 'prefecture', 'caisse', 'assurance', 'mutuelle', 'tribunal',
  'cour', 'conseil', 'chambre', 'assemblee', 'office', 'institution', 'fondation', 'federation', 'ordre',
  'direction', 'centre', 'reseau', 'compagnie', 'municipalite', 'francais', 'francaise', 'belge', 'suisse',
  'canadienne', 'quebecois', 'allemande', 'allemand', 'espagnole', 'espagnol', 'italienne', 'italien',
  'neerlandaise', 'polonaise', 'polonais', 'europeenne', 'speciale', 'affaires', 'interieur', 'exterieur',
  'defense', 'justice', 'finances', 'economie', 'industrie', 'numerique', 'eau', 'foret', 'culture',
  'recherche', 'emploi', 'travail', 'logement', 'tourisme', 'jeunesse', 'famille', 'enfance', 'solidarite',
  'acces', 'comptes', 'fuite', 'fuites', 'revendique', 'revendication', 'confirme', 'confirmee', 'aurait',
  'auraient', 'apres', 'communaute', 'agglomeration', 'pharmacie', 'laboratoire'
]);

// Markers that point to a language other than French. Used only to route
// short victim names to auto-detection instead of forcing French.
const OTHER_MARKERS = new Set([
  // Spanish
  'agencia', 'comision', 'nacional', 'regulacion', 'transporte', 'ministerio', 'gobierno', 'policia',
  'seguridad', 'empresa', 'compania', 'ataque', 'ciberataque', 'datos', 'filtracion', 'del', 'los', 'las',
  'el', 'y', 'direccion', 'consejeria', 'salud', 'universidad', 'caja', 'fiscalia', 'hospital', 'municipal',
  'ayuntamiento', 'diputacion', 'generalitat', 'junta', 'estado', 'administracion', 'hacienda', 'tributos',
  'tributaria', 'sociedad', 'servicios', 'servicio',
  // Portuguese
  'universidade', 'da', 'do', 'dos', 'das', 'em', 'nao', 'governo', 'dados', 'camara', 'servicos',
  'ministerio', 'saude', 'fazenda', 'prefeitura', 'municipio', 'policia', 'tribunal',
  // German
  'und', 'der', 'die', 'das', 'den', 'dem', 'fur', 'von', 'zu', 'mit', 'bei', 'apotheken', 'arzte',
  'abrechnungszentrum', 'cyberangriff', 'angriff', 'daten', 'unternehmen', 'erziehungsverein',
  'staatsschutz', 'universitat', 'krankenhaus', 'gemeinde', 'stadt', 'landkreis', 'polizei', 'ministerium',
  'behorde', 'versicherung', 'gesellschaft', 'verein', 'verband', 'genossenschaft', 'sparkasse',
  'volksbank', 'wirtschaft', 'kreiskrankenhaus',
  // Dutch
  'technische', 'universiteit', 'gemeente', 'politie', 'ziekenhuis', 'van', 'het', 'voor', 'ministerie',
  'overheid', 'provincie', 'waterschap', 'hogeschool', 'stichting', 'vereniging',
  // Italian
  'della', 'dei', 'degli', 'delle', 'comune', 'azienda', 'banca', 'regione', 'ministero', 'governo',
  'universita', 'ospedale', 'sanita', 'servizi', 'agenzia', 'ente', 'istituto', 'fondazione', 'societa',
  'gruppo', 'trasporti',
  // Polish
  'wojewodztwo', 'urzad', 'gmina', 'miasto', 'szpital', 'policja', 'ministerstwo', 'rzad', 'spolka',
  'towarzystwo', 'ubezpieczen', 'zycie', 'sprzedaz', 'energetyka', 'uczelnia', 'uniwersytet', 'politechnika',
  'instytut', 'fundacja', 'stowarzyszenie', 'agencja', 'na',
  // Nordic
  'och', 'att', 'med', 'till', 'av', 'pa', 'og', 'ikke', 'det', 'som', 'polisen', 'myndigheten', 'kommun',
  'sjukhus', 'universitet', 'hogskola', 'foretag', 'sakerhet', 'angrepp', 'dataintrang', 'tietoturva',
  'hyokkays', 'sairaala', 'yliopisto', 'virasto', 'kunta', 'yritys',
  // Turkish
  've', 'bir', 'icin', 'ile', 'kamu', 'belediye', 'bakanlik', 'universite', 'hastane', 'sirket', 'kurum',
  'kurulus', 'saldiri', 'ithalat', 'ihracat', 'pazarlama',
  // Lithuanian / Latvian / Estonian / other common institutional terms
  'ir', 'apie', 'kad', 'nuo', 'buvo', 'yra', 'kai', 'tai', 'bei', 'del', 'duomenys', 'duomenu', 'pacientu',
  'poliklinika', 'poliklinikos', 'serverio', 'isilauzta', 'kibernetine', 'kibernetinis', 'un', 'ar', 'par', 'ka',
  'ja', 'et', 'ei', 'kui', 'mis', 'ning', 'andmeid'
]);

const NON_ENGLISH_MARKERS = new Set([...FRENCH_MARKERS, ...OTHER_MARKERS]);

// Words that mark a short victim name as a description instead of a brand.
// Shared English/French words are kept out so English legal names are skipped.
const FRENCH_VICTIM_WORDS = new Set([
  'gouvernement', 'ministere', 'societe', 'systeme', 'plateforme', 'gestion', 'peche', 'chasse', 'securite',
  'sante', 'sociale', 'sociales', 'generale', 'ville', 'agglomeration', 'communaute', 'departement',
  'region', 'mairie', 'prefecture', 'hopital', 'hopitaux', 'clinique', 'centrale', 'universite', 'ecole',
  'institut', 'agence', 'autorite', 'caisse', 'mutuelle', 'assurance', 'energie', 'transports', 'publics',
  'publiques', 'reservation', 'electronique', 'enseignement', 'superieur', 'superieure', 'etablissement',
  'etablissements', 'entrepot', 'etat', 'affaires', 'interieur', 'exterieur', 'defense', 'justice',
  'finances', 'economie', 'industrie', 'numerique', 'telecom', 'foret', 'recherche', 'emploi', 'travail',
  'logement', 'tourisme', 'jeunesse', 'famille', 'enfance', 'solidarite', 'reseau', 'compagnie',
  'municipalite', 'francais', 'francaise', 'suedoise', 'finlande', 'finlandais', 'belge', 'suisse',
  'canadienne', 'quebecois', 'allemande', 'espagnole', 'italienne', 'neerlandaise', 'polonaise',
  'europeenne', 'speciale', 'douanes', 'ecosse', 'nouvelle', 'application', 'filiale', 'entreprise',
  'entreprises', 'victime', 'victimes', 'attaque', 'attaques', 'cyberattaque', 'donnees', 'piratage',
  'rancongiciel', 'hebergeur', 'operateur', 'fournisseur', 'logiciel', 'editeur', 'employes', 'patients',
  'etudiants', 'tribunal', 'conseil', 'chambre', 'assemblee', 'fondation', 'federation', 'ordre',
  'pharmacie', 'laboratoire', 'communal', 'communale', 'departemental', 'universitaire', 'scolaire'
]);

const OTHER_VICTIM_WORDS = new Set([
  // Spanish
  'agencia', 'comision', 'nacional', 'regulacion', 'transporte', 'ministerio', 'gobierno', 'policia',
  'seguridad', 'empresa', 'compania', 'direccion', 'consejeria', 'salud', 'universidad', 'caja', 'fiscalia',
  'municipal', 'ayuntamiento', 'diputacion', 'generalitat', 'junta', 'administracion',
  'hacienda', 'tributos', 'tributaria', 'sociedad',
  // Portuguese
  'universidade', 'governo', 'empresa', 'camara', 'ministerio', 'saude', 'fazenda', 'prefeitura',
  'municipio',
  // German
  'apotheken', 'arzte', 'abrechnungszentrum', 'erziehungsverein', 'staatsschutz', 'universitat',
  'krankenhaus', 'gemeinde', 'stadt', 'landkreis', 'polizei', 'ministerium', 'behorde', 'versicherung',
  'gesellschaft', 'verein', 'verband', 'genossenschaft', 'sparkasse', 'volksbank', 'wirtschaft',
  'kreiskrankenhaus',
  // Dutch
  'technische', 'universiteit', 'gemeente', 'politie', 'ziekenhuis', 'ministerie', 'overheid', 'provincie',
  'waterschap', 'hogeschool', 'stichting', 'vereniging',
  // Italian
  'comune', 'azienda', 'regione', 'ministero', 'governo', 'universita', 'ospedale', 'sanita', 'servizi',
  'agenzia', 'istituto', 'fondazione', 'societa', 'gruppo', 'trasporti',
  // Polish
  'wojewodztwo', 'urzad', 'gmina', 'miasto', 'szpital', 'policja', 'ministerstwo', 'rzad', 'spolka',
  'towarzystwo', 'ubezpieczen', 'zycie', 'sprzedaz', 'energetyka', 'uczelnia', 'uniwersytet',
  'politechnika', 'instytut', 'fundacja', 'stowarzyszenie', 'agencja',
  // Nordic
  'polisen', 'myndigheten', 'kommun', 'sjukhus', 'universitet', 'hogskola', 'foretag', 'sakerhet',
  'angrepp', 'dataintrang', 'tietoturva', 'hyokkays', 'sairaala', 'yliopisto', 'virasto', 'kunta', 'yritys',
  // Turkish and other institutional words
  'bakanlik', 'universite', 'hastane', 'sirket', 'kurum', 'kurulus', 'belediye', 'ithalat', 'ihracat',
  'pazarlama', 'poliklinika'
]);

const LATIN_ACCENT_RE = /[\u00C0-\u024F\u1E00-\u1EFF]/;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanTranslation(value) {
  return String(value ?? '')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value) {
  const raw = String(value || '').toLowerCase().replace(/[\u2019']/g, ' ');
  const matches = raw.match(/[\p{L}\p{N}]+/gu) || [];
  return matches.map((token) => token.normalize('NFD').replace(/\p{M}/gu, ''));
}

function hasNonLatinLetters(value) {
  for (const char of String(value || '')) {
    if (!/\p{L}/u.test(char)) continue;
    if (!/\p{Script=Latin}/u.test(char)) return true;
  }
  return false;
}

function isPrimarilyNonLatin(text) {
  return hasNonLatinLetters(text) && !tokenize(text).some((token) => ENGLISH_MARKERS.has(token));
}

function scriptLanguageHint(value) {
  const text = String(value || '');
  if (/[\u3040-\u30FF]/.test(text)) return 'ja';
  if (/[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/.test(text)) return 'ko';
  if (/[\u4E00-\u9FFF\u3400-\u4DBF]/.test(text)) return 'zh';
  return null;
}

function normalizeLangCode(code) {
  const value = String(code || '').trim().toLowerCase().split(/[-_]/)[0];
  if (!value) return 'unknown';
  if (value === 'iw') return 'he';
  if (value === 'jw') return 'jv';
  return value;
}

function languageName(code) {
  const normalized = normalizeLangCode(code);
  if (LANGUAGE_NAMES[normalized]) return LANGUAGE_NAMES[normalized];
  if (!normalized || normalized === 'unknown') return 'Unknown language';
  return normalized.toUpperCase();
}

/**
 * Heuristic check for whether a piece of display text needs translation.
 * Ambiguous text with no known marker (for example short brand-like titles)
 * is only sent when includeAmbiguous is true, on feeds known to be multilingual.
 */
export function needsTranslation(value, { includeAmbiguous = false } = {}) {
  const text = String(value || '').trim();
  if (!text) return false;
  if (hasNonLatinLetters(text)) return true;

  const tokens = tokenize(text);
  if (tokens.length === 0) return false;

  let english = 0;
  let nonEnglish = 0;
  for (const token of tokens) {
    if (ENGLISH_MARKERS.has(token)) english += 1;
    if (NON_ENGLISH_MARKERS.has(token)) nonEnglish += 1;
  }

  if (nonEnglish > 0 && nonEnglish >= english) return true;
  if (english > 0) return false;
  return includeAmbiguous;
}

/**
 * Decides whether a victim name is a descriptive non-English name rather
 * than a proper brand name that should be left alone.
 */
export function victimNeedsTranslation(value) {
  const text = String(value || '').trim();
  if (!text) return false;
  if (hasNonLatinLetters(text)) return true;

  const tokens = tokenize(text);
  if (tokens.length < 2) return false;
  if (tokens.some((token) => FRENCH_VICTIM_WORDS.has(token) || OTHER_VICTIM_WORDS.has(token))) return true;
  if (/\b[dl]'/i.test(text)) return true;
  if (LATIN_ACCENT_RE.test(text)) return true;
  return false;
}

/**
 * Picks the source language hint for a victim name. French descriptions get
 * sl=fr because auto-detection is unreliable on short names. Other languages
 * use auto-detection.
 */
export function victimSourceLang(value) {
  const text = String(value || '');
  const tokens = tokenize(text);
  let french = 0;
  let other = 0;
  for (const token of tokens) {
    if (FRENCH_MARKERS.has(token)) french += 1;
    if (OTHER_MARKERS.has(token)) other += 1;
  }
  if (/\b[dl]'/i.test(text)) french += 2;
  if (french > 0 && other === 0) return 'fr';
  return 'auto';
}

function parseTranslationResponse(data, texts, sourceLang) {
  if (!Array.isArray(data) || data.length !== texts.length) {
    throw new Error('Unexpected translation response shape');
  }

  return data.map((row, index) => {
    let translated = '';
    let language = '';

    if (typeof row === 'string') {
      translated = row;
      language = sourceLang === 'auto' ? '' : sourceLang;
    } else if (Array.isArray(row)) {
      const first = row[0];
      if (Array.isArray(first)) {
        translated = row
          .map((segment) => (Array.isArray(segment) ? String(segment[0] ?? '') : String(segment ?? '')))
          .join('');
        language = row[0]?.[1] || '';
      } else {
        translated = String(first ?? '');
        language = String(row[1] ?? '');
      }
    } else if (row && typeof row === 'object' && typeof row.translatedText === 'string') {
      translated = row.translatedText;
      language = row.detectedSourceLanguage || row.language || '';
    }

    if (!language && sourceLang !== 'auto') language = sourceLang;
    const cleaned = cleanTranslation(translated);
    return {
      translated: cleaned || texts[index],
      language: normalizeLangCode(language)
    };
  });
}

/**
 * Default batch translator. Calls Google Translate's public web endpoint with
 * POST form data so long batches stay inside URL limits.
 */
async function requestGoogleBatch(texts, { sourceLang = 'auto', fetchImpl = globalThis.fetch } = {}) {
  const sl = sourceLang === 'fr' ? 'fr' : 'auto';
  const params = new URLSearchParams({ client: 'dict-chrome-ex', sl, tl: 'en' });
  for (const text of texts) params.append('q', text);

  let lastError = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchImpl(`${ENDPOINT}?client=dict-chrome-ex&sl=${sl}&tl=en`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': USER_AGENT,
          Accept: 'application/json'
        },
        body: params,
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      return parseTranslationResponse(data, texts, sl);
    } catch (error) {
      lastError = error;
      if (attempt + 1 < MAX_ATTEMPTS) await delay(400 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error('Translation request failed');
}

function chunkPending(pending, maxItems = MAX_BATCH_ITEMS, maxChars = MAX_BATCH_CHARS) {
  const batches = [];
  let current = [];
  let chars = 0;

  for (const item of pending) {
    const length = item.text.length;
    if (current.length > 0 && (current.length >= maxItems || chars + length > maxChars)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(item);
    chars += length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

export class TranslationService {
  constructor(options = {}) {
    this.requestBatch = typeof options.requestBatch === 'function' ? options.requestBatch : requestGoogleBatch;
    this.cachePath = options.cachePath === undefined ? DEFAULT_CACHE_PATH : options.cachePath;
    this.maxCacheEntries = Number.isInteger(options.maxCacheEntries) && options.maxCacheEntries > 0
      ? options.maxCacheEntries
      : MAX_CACHE_ENTRIES;
    this.cache = new Map();
    this.cacheLoaded = false;
    this.cacheLoading = null;
    this.persistChain = Promise.resolve();
    this.stats = {
      requests: 0,
      failures: 0,
      cacheHits: 0,
      freshlyTranslatedFields: 0,
      freshlyFailedFields: 0
    };
  }

  _cacheKey(text, sourceLang) {
    return createHash('sha1').update(`${sourceLang}\n${text}`).digest('hex');
  }

  async _loadCache() {
    if (this.cacheLoaded) return;
    if (!this.cacheLoading) {
      this.cacheLoading = (async () => {
        if (!this.cachePath) {
          this.cacheLoaded = true;
          return;
        }
        try {
          const raw = await readFile(this.cachePath, 'utf8');
          const parsed = JSON.parse(raw);
          const entries = parsed && typeof parsed.entries === 'object' && parsed.entries ? parsed.entries : {};
          for (const [key, value] of Object.entries(entries)) {
            if (value && typeof value.t === 'string' && typeof value.l === 'string') {
              this.cache.set(key, { t: value.t, l: value.l });
            }
          }
        } catch (error) {
          if (error?.code !== 'ENOENT') {
            console.warn(`[translate] Could not read translation cache: ${error?.message || error}`);
          }
        } finally {
          this.cacheLoaded = true;
        }
      })();
    }
    await this.cacheLoading;
  }

  _trimCache() {
    while (this.cache.size > this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
  }

  async _persistCache() {
    if (!this.cachePath) return;
    const dir = path.dirname(this.cachePath);
    const tempPath = `${this.cachePath}.${process.pid}.${Date.now()}.tmp`;
    this.persistChain = this.persistChain
      .then(async () => {
        this._trimCache();
        const entries = {};
        for (const [key, value] of this.cache) entries[key] = { t: value.t, l: value.l };
        const payload = JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), entries });
        await mkdir(dir, { recursive: true });
        await writeFile(tempPath, payload, 'utf8');
        await rename(tempPath, this.cachePath);
      })
      .catch((error) => {
        console.warn(`[translate] Could not write translation cache: ${error?.message || error}`);
      });
    await this.persistChain;
  }

  async translateMany(tasks) {
    await this._loadCache();

    const results = new Map();
    const pendingBySource = new Map();

    for (const task of tasks) {
      const text = typeof task?.text === 'string' ? task.text : '';
      if (!text.trim()) continue;
      const sourceLang = task.sourceLang === 'fr' ? 'fr' : 'auto';
      const lookupKey = `${sourceLang}\u0000${text}`;
      if (results.has(lookupKey)) continue;

      const cached = this.cache.get(this._cacheKey(text, sourceLang));
      // An unchanged echo is never a useful cached result unless the text is
      // English. Ignore stale echoes so the text is requested again.
      const staleEcho = Boolean(cached && cached.t === text && (cached.l !== 'en' || isPrimarilyNonLatin(text)));
      if (cached && !staleEcho) {
        results.set(lookupKey, {
          translated: cached.t,
          language: cached.l,
          changed: cached.t !== text && cached.l !== 'en',
          fromCache: true,
          failed: false
        });
        this.stats.cacheHits += 1;
        continue;
      }

      if (!pendingBySource.has(sourceLang)) pendingBySource.set(sourceLang, []);
      pendingBySource.get(sourceLang).push({ text, lookupKey, fields: task.fields || [] });
    }

    let dirty = false;

    for (const [sourceLang, pending] of pendingBySource) {
      const batches = chunkPending(pending);
      for (const batch of batches) {
        this.stats.requests += 1;
        let rows;
        try {
          rows = await this.requestBatch(batch.map((item) => item.text), { sourceLang });
          if (!Array.isArray(rows) || rows.length !== batch.length) {
            throw new Error('Invalid translation batch response');
          }
        } catch (error) {
          this.stats.failures += 1;
          this.stats.freshlyFailedFields += batch.length;
          console.warn(`[translate] Batch failed (${sourceLang}): ${error?.message || error}`);
          for (const item of batch) {
            results.set(item.lookupKey, {
              translated: item.text,
              language: sourceLang === 'auto' ? 'unknown' : sourceLang,
              changed: false,
              fromCache: false,
              failed: true
            });
          }
          continue;
        }

        for (let index = 0; index < batch.length; index++) {
          const item = batch[index];
          const row = rows[index] || {};
          let language = normalizeLangCode(row.language ?? (sourceLang === 'auto' ? 'unknown' : sourceLang));
          let translated = cleanTranslation(row.translated ?? item.text) || item.text;
          const sourceNeedsScript = isPrimarilyNonLatin(item.text);

          if (language === 'en' && !sourceNeedsScript) {
            translated = item.text;
          } else if (sourceNeedsScript) {
            // Short non-Latin text is sometimes mislabeled as English by the
            // public endpoint. Trust a changed translation and infer the script.
            const scriptHint = scriptLanguageHint(item.text) || scriptLanguageHint(translated);
            if ((language === 'en' || language === 'unknown') && translated !== item.text) {
              language = scriptHint || 'unknown';
            } else if (language === 'en') {
              language = scriptHint || language;
            }
          }

          const changed = translated !== item.text && language !== 'en';
          if (!changed && (language !== 'en' || sourceNeedsScript)) {
            const isName = item.fields.length > 0 && item.fields.every((field) => field === 'victim');
            if (isName && !sourceNeedsScript) {
              // Latin place and company names often come back unchanged.
              // Keep them as-is without a warning or a retry.
              this.cache.set(this._cacheKey(item.text, sourceLang), { t: item.text, l: 'en' });
              dirty = true;
              results.set(item.lookupKey, {
                translated: item.text,
                language: 'en',
                changed: false,
                fromCache: false,
                failed: false
              });
              continue;
            }
            this.stats.freshlyFailedFields += 1;
            results.set(item.lookupKey, {
              translated: item.text,
              language,
              changed: false,
              fromCache: false,
              failed: true
            });
            continue;
          }

          this.cache.set(this._cacheKey(item.text, sourceLang), { t: translated, l: language });
          dirty = true;

          results.set(item.lookupKey, {
            translated,
            language,
            changed,
            fromCache: false,
            failed: false
          });
        }
      }
    }

    if (dirty) {
      this._trimCache();
      await this._persistCache();
    }
    return results;
  }

  /**
   * Translates a list of normalized incidents in place. Returns per-call counts.
   */
  async translateIncidents(incidents, { source = null } = {}) {
    const list = Array.isArray(incidents) ? incidents : [];
    const multilingual = source?.parser === 'ransomware_attacks';
    const plans = [];
    const tasks = [];
    const taskByKey = new Map();

    for (const incident of list) {
      if (!incident || typeof incident !== 'object') continue;

      const plan = {
        incident,
        entries: [],
        titleFromVictim: false,
        titleFromHeadline: false,
        original: {
          title: incident.title,
          headline: incident.headline,
          summary: incident.summary,
          victim: incident.victim
        }
      };

      const addField = (field, text, sourceLang) => {
        if (typeof text !== 'string' || !text.trim()) return;
        const lookupKey = `${sourceLang}\u0000${text}`;
        let entry = plan.entries.find((item) => item.lookupKey === lookupKey);
        if (!entry) {
          entry = { lookupKey, text, sourceLang, fields: [] };
          plan.entries.push(entry);
        }
        if (!entry.fields.includes(field)) entry.fields.push(field);
        let task = taskByKey.get(lookupKey);
        if (!task) {
          task = { text, sourceLang, fields: [] };
          taskByKey.set(lookupKey, task);
          tasks.push(task);
        }
        if (!task.fields.includes(field)) task.fields.push(field);
      };

      const { title, headline, summary, victim } = incident;
      const titleIsVictim = Boolean(victim && title === victim);
      const titleIsHeadline = Boolean(title && headline && title === headline);
      plan.titleFromVictim = titleIsVictim;
      plan.titleFromHeadline = titleIsHeadline;

      if (typeof victim === 'string' && victimNeedsTranslation(victim)) {
        addField('victim', victim, victimSourceLang(victim));
      }

      if (title && !titleIsVictim && needsTranslation(title, { includeAmbiguous: multilingual })) {
        addField('title', title, 'auto');
      }

      if (headline && headline !== title && headline !== victim) {
        if (needsTranslation(headline, { includeAmbiguous: multilingual })) {
          addField('headline', headline, 'auto');
        }
      }

      if (summary && summary !== title && summary !== headline && summary !== victim) {
        if (needsTranslation(summary, { includeAmbiguous: multilingual })) {
          addField('summary', summary, 'auto');
        }
      }

      plans.push(plan);
    }

    const results = tasks.length > 0 ? await this.translateMany(tasks) : new Map();

    let freshlyTranslatedIncidents = 0;
    let freshlyTranslatedFields = 0;

    for (const plan of plans) {
      const incident = plan.incident;
      const languages = [];
      const fieldStatus = { title: 'source', headline: 'source', summary: 'source', victim: 'source' };
      let failed = false;
      let freshFields = 0;
      let freshTranslated = false;

      for (const entry of plan.entries) {
        const result = results.get(entry.lookupKey);
        if (!result || result.failed) {
          failed = true;
          for (const field of entry.fields) fieldStatus[field] = 'failed';
          if (entry.fields.includes('victim') && plan.titleFromVictim) fieldStatus.title = 'failed';
          if (entry.fields.includes('victim') && plan.titleFromHeadline) fieldStatus.headline = 'failed';
          if (entry.fields.includes('title') && plan.titleFromHeadline) fieldStatus.headline = 'failed';
          continue;
        }

        if (!result.changed) continue;

        if (result.language && result.language !== 'en' && result.language !== 'unknown') {
          if (!languages.includes(result.language)) languages.push(result.language);
        }

        const changedFields = [];
        for (const field of entry.fields) {
          if (field === 'victim') {
            incident.victim = result.translated;
            changedFields.push('victim');
            if (plan.titleFromVictim) {
              incident.title = result.translated;
              changedFields.push('title');
            }
            if (plan.titleFromHeadline) {
              incident.headline = result.translated;
              changedFields.push('headline');
            }
          } else if (field === 'title') {
            incident.title = result.translated;
            changedFields.push('title');
            if (plan.titleFromHeadline) {
              incident.headline = result.translated;
              changedFields.push('headline');
            }
          } else if (field === 'headline') {
            incident.headline = result.translated;
            changedFields.push('headline');
          } else if (field === 'summary') {
            incident.summary = result.translated;
            changedFields.push('summary');
          }
        }
        for (const field of changedFields) fieldStatus[field] = 'translated';
        if (!result.fromCache) {
          freshFields += changedFields.length;
          freshTranslated = true;
        }
      }

      // A report's location may only match after its text is in English.
      if (!incident.location) {
        const location = matchLocation(
          incident.headline || incident.title || '',
          `${incident.title || ''} ${incident.summary || ''}`
        );
        if (location) {
          incident.location = location;
          incident.country = location.country;
          incident.countryCode = location.countryCode;
        }
      }

      const translated = Object.values(fieldStatus).includes('translated');
      const partial = failed && translated;
      const sourceLanguageNames = languages.map(languageName);

      if (translated) {
        incident.original = { ...plan.original };
        freshlyTranslatedFields += freshFields;
        if (freshTranslated) freshlyTranslatedIncidents += 1;
      }

      incident.translation = {
        translated,
        status: failed ? (translated ? 'partial' : 'failed') : (translated ? 'translated' : 'source-english'),
        fields: fieldStatus,
        failedFields: Object.keys(fieldStatus).filter((field) => fieldStatus[field] === 'failed'),
        sourceLanguages: languages,
        sourceLanguageNames,
        provider: translated || failed ? PROVIDER_NAME : null,
        note: translated
          ? partial
            ? `Partial machine translation from ${sourceLanguageNames.join(', ') || 'the source language'} using ${PROVIDER_NAME}. Some text could not be translated and remains in the original language. Original text is kept in the exported JSON.`
            : `Machine translation from ${sourceLanguageNames.join(', ') || 'the source language'} using ${PROVIDER_NAME}. Original text is kept in the exported JSON.`
          : failed
            ? 'Translation was not available for this report. The original text is shown.'
            : 'Reported in English. No translation was needed.'
      };
    }

    this.stats.freshlyTranslatedFields += freshlyTranslatedFields;
    return {
      translatedIncidents: plans.filter((plan) => plan.incident.translation?.translated).length,
      freshlyTranslatedIncidents,
      freshlyTranslatedFields,
      failedIncidents: plans.filter((plan) => plan.incident.translation?.status === 'failed' || plan.incident.translation?.status === 'partial').length,
      languages: [...new Set(plans.flatMap((plan) => plan.incident.translation?.sourceLanguages || []))]
    };
  }
}

export const translationService = new TranslationService();

export function translateIncidents(incidents, options = {}) {
  return translationService.translateIncidents(incidents, options);
}

export function getTranslationStats() {
  return { ...translationService.stats };
}

export const __testing = {
  parseTranslationResponse,
  chunkPending
};
