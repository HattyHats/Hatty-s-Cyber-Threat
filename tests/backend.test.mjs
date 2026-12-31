import test from 'node:test';
import assert from 'node:assert/strict';
import { SOURCES, parseFeedItems, normalizeSourceItems, parseReportedAt, isIncidentReport, canonicalReportUrl } from '../server/feeds.mjs';
import { matchLocation } from '../server/locations.mjs';
import { TrackerStore, validateSnapshot, reportSortTime } from '../server/tracker.mjs';

const fixed = new Date('2026-12-28T20:00:00Z');
const date = 'Sun, 27 Dec 2026 22:00:00 GMT';
const source = SOURCES.find(s => s.id === 'the-record');
const news = (title = 'Canadian firm confirms data breach', opts = {}) => `<item><title>${title}</title><link>${opts.url || 'https://example.org/incident'}</link>${opts.pubDate === null ? '' : `<pubDate>${opts.pubDate || date}</pubDate>`}<description>${opts.summary || 'A firm publicly reported an incident.'}</description></item>`;
const rss = (...items) => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Audit fixture</title><link>https://example.org</link><description>Test data for validation only.</description>${items.join('')}</channel></rss>`;
const empty = rss();
const state = (store, id = source.id) => store.getSnapshot().sources.find(s => s.id === id);

test('RSS, Atom and valid empty RSS parse; malformed or HTML payloads fail closed', () => {
  assert.equal(parseFeedItems(rss(news())).length, 1);
  assert.equal(parseFeedItems(empty).length, 0);
  assert.equal(parseFeedItems('<feed xmlns="http://www.w3.org/2005/Atom"><title>Empty</title></feed>').length, 0);
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Firm discloses breach</title><link rel="self" href="https://example.org/feed"/><link rel="alternate" href="https://example.org/actual"/><published>2026-12-27T20:00:00Z</published><updated>2026-12-28T20:00:00Z</updated><summary>Reported breach.</summary></entry></feed>';
  assert.equal(parseFeedItems(atom)[0].link, 'https://example.org/actual');
  assert.equal(parseFeedItems(atom)[0].pubDate, '2026-12-27T20:00:00Z');
  for (const malformed of ['<html><body>Access denied</body></html>', '<rss><channel><item></item></rss>', '<rss><channel>', '<rss></rss>', '<rss><channel><title>bad & text</title></channel></rss>', '<rss><channel/></rss><rss><channel/></rss>', '<!DOCTYPE rss><rss><channel/></rss>']) {
    assert.throws(() => parseFeedItems(malformed), /Invalid RSS\/Atom feed XML/);
  }
  assert.equal(parseFeedItems(rss('<item><title>CDATA</title><link>https://example.org</link><description><![CDATA[<item>not a feed entry</item>&nbsp;]]></description></item>')).length, 1);
});

test('publication date is genuinely known or explicitly unknown; no fake report times', () => {
  assert.equal(parseReportedAt(date, fixed), '2026-12-27T22:00:00.000Z');
  for (const value of [null, '', 'invalid', '2026-12-29T00:00:00Z', '2026-02-30T00:00:00Z', '2026-12-28', '2026-12-27T01:00:00', '1900-01-01T00:00:00Z']) {
    assert.equal(parseReportedAt(value, fixed), null, String(value));
  }
  const result = normalizeSourceItems(source, rss(news('Canadian firm confirms breach', { pubDate: null })), fixed).incidents[0];
  assert.equal(result.reportedAt, null);
  assert.equal(result.reportDateStatus, 'unknown');
  assert.equal(result.firstSeenAt, fixed.toISOString());
  assert.equal(reportSortTime(result), fixed.getTime());
  const updatedOnly = '<feed><entry><title>Canadian firm confirms breach</title><link href="https://example.org/report"/><updated>2026-12-27T10:00:00Z</updated></entry></feed>';
  assert.equal(normalizeSourceItems(source, updatedOnly, fixed).incidents[0].reportedAt, null);
});

test('location matcher does not confuse origin or publisher with affected country', () => {
  assert.equal(matchLocation('Hospital attacked by hackers linked to Russia', 'Victim location not disclosed.'), null);
  assert.equal(matchLocation('Cyberattack reported: New York Times investigates incident', 'Victim location not disclosed.'), null);
  assert.equal(matchLocation('Russian hackers hit British firm', '').countryCode, 'GB');
  assert.equal(matchLocation('University of Arizona delays classes after cyberattack', '').countryCode, 'US');
  assert.equal(matchLocation('Canadian firm reports stolen data', '').countryCode, 'CA');
  assert.equal(matchLocation('No location stated for the breach', ''), null);
  assert.equal(matchLocation('Canadian firm and British hospital report breaches', ''), null);
  assert.equal(matchLocation('Canadian firm confirms breach', '').inferred, true);
});

test('incident filtering excludes advice, risk reporting, and vulnerability bulletins while keeping genuine research disclosures', () => {
  assert.equal(isIncidentReport('Your data exposed? Five tips to stay safe'), false);
  assert.equal(isIncidentReport('Researchers confirm hospital breached in ransomware incident'), true);
  assert.equal(isIncidentReport('As AI Finds More Flaws, Insurers Debate the Breach Risk'), false);
  assert.equal(isIncidentReport('CISA adds vulnerability to known exploited catalog'), false);
  assert.equal(isIncidentReport('Health agency confirms disruption caused by cyberattack'), true);
});

test('HTML and malformed feed failures preserve last data, record failed health; valid empty recovers', async () => {
  let body = rss(news());
  let now = fixed;
  const store = new TrackerStore({ sources:[source], now:()=> now, translator:null, fetchImpl:async()=>new Response(body) });
  assert.equal((await store.pollSource(source)).ok, true);
  const before = store.getSnapshot().incidents[0];
  now = new Date(fixed.getTime() + 60_000);
  body = '<html><body>Access denied. Please retry later.</body></html>';
  assert.equal((await store.pollSource(source)).ok, false);
  assert.equal(state(store).status, 'degraded');
  assert.equal(state(store).lastAttemptAt, now.toISOString());
  assert.equal(state(store).lastSuccessAt, fixed.toISOString());
  assert.equal(store.getSnapshot().incidents[0].id, before.id);
  body = empty;
  assert.equal((await store.pollSource(source)).deferred, true);
  now = new Date(now.getTime() + source.intervalMs);
  assert.equal((await store.pollSource(source)).ok, true);
  assert.equal(state(store).status,'online');
  assert.equal(state(store).accepted,0);
  assert.equal(store.getSnapshot().incidents.length,1);
});

test('same-source canonical correction keeps original ID and firstSeen, with updated report and date', async () => {
  let now = fixed;
  let body = rss(news('Canadian firm reports stolen data', { url: 'https://example.org/incident/?utm_source=feed', pubDate: null }));
  const store = new TrackerStore({ sources:[source], now:()=> now, translator:null, fetchImpl:async()=>new Response(body) });
  await store.pollSource(source);
  const initial = store.getSnapshot().incidents[0];
  assert.equal(initial.reportedAt, null);
  now = new Date(fixed.getTime()+120_000);
  body = rss(news('Canadian firm confirms data breach after investigation', { url: 'https://example.org/incident#comments' }), news('Canadian firm confirms data breach after investigation', { url: 'https://example.org/incident?utm_source=tracking' }));
  const result = await store.pollSource(source);
  assert.equal(result.ok,true);
  assert.equal(result.added.length, 0);
  assert.equal(result.refreshed.length, 1);
  const updated = store.getSnapshot().incidents[0];
  assert.equal(store.getSnapshot().incidents.length,1);
  assert.equal(updated.id,initial.id);
  assert.equal(updated.firstSeenAt,initial.firstSeenAt);
  assert.equal(updated.reportedAt,'2026-12-27T22:00:00.000Z');
  assert.equal(updated.updatedAt,now.toISOString());
  assert.match(updated.title,/after investigation/);
  assert.equal(canonicalReportUrl('https://example.org/incident/#comments'), 'https://example.org/incident');
  assert.notEqual(canonicalReportUrl('https://example.org/#/report1'), canonicalReportUrl('https://example.org/#/report2'));
});

test('same link reported by distinct publishers remains independent provenance', async () => {
  const second = SOURCES.find(s => s.id === 'securityweek');
  const store = new TrackerStore({ sources:[source,second], now:()=> fixed, translator:null, fetchImpl:async()=>new Response(rss(news())) });
  await store.pollAll({now:fixed});
  const reports = store.getSnapshot().incidents;
  assert.equal(reports.length,2);
  assert.notEqual(reports[0].id,reports[1].id);
  assert.equal(new Set(reports.map(i => i.sourceId)).size,2);
});

test('unverified ransomware claims cannot link directly to leak actors or be normalized as independent reports', () => {
  const claims = SOURCES.find(s=>s.id==='ransomware-live-claims');
  const sample = rss(news('Example group has just published a new victim : Example organization', {url:'https://www.ransomware.live/id/a'}), news('Example group has just published a new victim : Example organization 2',{url:'https://example.org/leak'}),news('General announcement from claim monitor',{url:'https://www.ransomware.live/id/b'}));
  const {incidents} = normalizeSourceItems(claims,sample,fixed);
  assert.equal(incidents.length,1);
  assert.equal(incidents[0].verification.status,'unverified-claim');
});

test('legacy history restoration handles detectable invented dates and inferred location, preserves ID', async () => {
  const report = normalizeSourceItems(source, rss(news()),fixed).incidents[0];
  const legacy = {...report, id:'legacy-id', reportedAt:fixed.toISOString(), firstSeenAt:fixed.toISOString(), headline:'Hospital hit by hackers linked to Russia', title:'Hospital hit by hackers linked to Russia', summary:'Affected organization location not disclosed.', location:{country:'Russia', countryCode:'RU', note:'Country named in the report.'}, country:'Russia', countryCode:'RU'};
  delete legacy.reportDateStatus;
  const previousSnapshot={generatedAt:fixed.toISOString(), sources:[], incidents:[legacy]};
  const store = new TrackerStore({previousSnapshot, sources:[source], now:()=>fixed,translator:null,fetchImpl:async()=>new Response(rss(news()))});
  assert.equal(store.getSnapshot().incidents[0].id,'legacy-id');
  assert.equal(store.getSnapshot().incidents[0].reportedAt,null);
  assert.equal(store.getSnapshot().incidents[0].location,null);
  assert.equal(store.getSnapshot().stats.last24h,0);
  assert.equal(store.getSnapshot().stats.dateUnknown,1);
  await store.pollSource(source);
  assert.equal(store.getSnapshot().incidents[0].id,'legacy-id');
  assert.equal(store.getSnapshot().incidents.length,1);
  assert.throws(()=>validateSnapshot({incidents:[]} ),/refusing to replace history/);
});

test('translation failure never prevents public report ingestion or destroys source wording', async () => {
  const store = new TrackerStore({ sources:[source], now:()=>fixed, fetchImpl:async()=>new Response(rss(news())), translator:{translateIncidents: async reports=>{reports[0].title='bad result'; throw Error('unavailable');}}});
  assert.equal((await store.pollSource(source)).ok,true);
  assert.equal(store.getSnapshot().incidents[0].title,'Canadian firm confirms data breach');
  assert.equal(store.getSnapshot().incidents[0].translation.status,'failed');
});

test('AI-marked claim descriptions omitted, explicit metadata before marker retained; historical AI originals sanitized', () => {
  const claims = SOURCES.find(s=>s.id==='ransomware-live-claims');
  const fixture = rss(news('Example group has just published a new victim : Example organization', {
    url:'https://www.ransomware.live/id/a',
    summary: 'Sector: Healthcare | Status: Claimed | Data size: 10 GB | [AI generated] N/A I do not have reliable information. Sector: Bogus | Data size: 999 GB'
  }), news('Example group has just published a new victim : Example two', {
    url:'https://www.ransomware.live/id/b',
    summary: '[AI generated] Sector: Invented | Data size: 99 TB | They lost everything.'
  }));
  const {incidents} = normalizeSourceItems(claims, fixture, fixed);
  assert.equal(incidents.length, 2);
  const a=incidents.find(i=>i.victim==='Example organization');
  const b=incidents.find(i=>i.victim==='Example two');
  assert.equal(a.sector, 'Healthcare');
  assert.equal(a.dataSize, '10 GB');
  assert.match(a.summary, /Status: Claimed/);
  assert.equal(a.summaryProvenance, 'source-ai-omitted');
  assert.equal(a.verification.status, 'unverified-claim');
  assert.doesNotMatch(JSON.stringify(a), /Bogus|999 GB|I do not have reliable/);
  assert.equal(b.sector, null);
  assert.equal(b.dataSize, null);
  assert.doesNotMatch(JSON.stringify(b), /Invented|99 TB|lost everything/);
  const legacy = {
    ...a, summary:'Translated speculative source text', original:{summary:'Sector: Healthcare | [AI generated] Unsupported 100 GB loss.'},
    summaryProvenance:undefined, sector:'Healthcare', dataSize:'100 GB'
  };
  const store = new TrackerStore({previousSnapshot:{generatedAt:fixed.toISOString(),sources:[],incidents:[legacy]},sources:[claims],now:()=>fixed,translator:null});
  const restored=store.getSnapshot().incidents[0];
  assert.equal(restored.id,a.id);
  assert.equal(restored.firstSeenAt,a.firstSeenAt);
  assert.equal(restored.dataSize,null);
  assert.equal(restored.sector,'Healthcare');
  assert.doesNotMatch(JSON.stringify(restored),/speculative|100 GB loss|AI generated\]/i);
  assert.match(restored.verification.note,/AI-generated/);
});

test('Explicit AI summaries cannot supply inferred victim locations or consequences; real reports discussing AI remain unchanged', () => {
  const ai = normalizeSourceItems(source, rss(news('Hospital reports a breach', {
    summary:'[AI generated] Hospital in Russia was attacked and lost millions.'
  })),fixed).incidents[0];
  assert.equal(ai.location,null);
  assert.match(ai.summary,/omitted/);
  assert.equal(ai.summaryProvenance,'source-ai-omitted');
  assert.doesNotMatch(JSON.stringify(ai),/lost millions/);
  const real = normalizeSourceItems(source, rss(news('Hospital reports ransomware incident', {
    summary:'The report describes AI-generated messages sent to staff.'
  })),fixed).incidents[0];
  assert.match(real.summary,/AI-generated messages/);
  assert.equal(real.summaryProvenance,undefined);
});
