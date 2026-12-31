import test from 'node:test';
import assert from 'node:assert/strict';
import { SOURCES, isExpandedIncidentReport, normalizeSourceItems } from '../server/feeds.mjs';
import { TrackerStore } from '../server/tracker.mjs';
import { validateCollectorSeed } from '../server/hosted-bootstrap.mjs';
const NOW = new Date('2026-12-31T20:40:00Z');
const tech=SOURCES.find(x=>x.id==='techcrunch-security');
const jp=SOURCES.find(x=>x.id==='security-next');
const escape=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
function rss(items) {return '<rss version="2.0"><channel>'+items.map(([title,url,description='',date='Thu, 31 Dec 2026 19:35:00 GMT'])=>'<item><title>'+escape(title)+'</title><link>'+escape(url)+'</link><pubDate>'+escape(date)+'</pubDate><description>'+escape(description)+'</description></item>').join('')+'</channel></rss>';}
test('Eight bounded publisher feeds extend existing ten without weakening their schedule or identity',()=>{
 const ids=SOURCES.map(s=>s.id);
 assert.equal(ids.length,19);assert.equal(new Set(ids).size,19);
 assert.equal(ids[18],'washington-ag-disclosures');
 assert.deepEqual(ids.slice(0,10),['ransomware-live-claims','ransomware-live-attacks','bleepingcomputer','the-record','databreaches','cyberscoop','darkreading','securityweek','cybersecurity-dive','the-register']);
 for(const s of SOURCES.slice(10,18)) {
  assert.match(s.url,/^https:\/\//);assert.equal(s.coveragePolicy,'incident-headline');
  assert(s.intervalMs >= 180000 && s.intervalMs<=600000);assert(s.maxItems<=20);assert.equal(s.articleHosts.length,1);
 }
});
test('Expanded feeds exclude year-end trend articles, advice, unsupported attacker claims and ambiguous outages',()=>{
 const rejected=['The worst hacks, breaches, and cyberattacks of 2026','North Korean crypto hacks are reportedly powered by artificial intelligence','Company reports 900% jump in cyberattack response calls','US states secure $59M from Company after dual breaches exposed customer data','UK must plan better to combat evolving ransomware threat','Company takes online services offline over a security concern','Police disrupt ransomware gang in global law enforcement operation','Hackers claim to have breached a hospital','Company finds a critical vulnerability in account system','Nation holds cyber-attack exercise'];
 for(const title of rejected)assert.equal(isExpandedIncidentReport(title),false,title);
 for(const title of ['Canadian firm confirms data breach','Retailer in Australia reports ransomware attack','Data of customers was exposed by a third-party breach','Company confirms unauthorized access to employee records'])assert.equal(isExpandedIncidentReport(title),true,title);
 assert.equal(isExpandedIncidentReport('Company takes hosted service offline after named attack','en','The company restored some systems after a documented cyberattack.'),true);
 assert.equal(isExpandedIncidentReport('Company takes hosted service offline after named attack','en','[AI generated] The company restored some systems after a documented cyberattack.'),false);
});
test('Japanese incidents accepted by explicit event language but not vulnerability news, missing documents or generic advice',()=>{
 for(const title of ['通販システムで個人情報が流出 - 企業','システムにサイバー攻撃 - サービスを一時停止','複数システムで侵害 - 企業'])assert.equal(isExpandedIncidentReport(title,'ja'),true,title);
 for(const title of ['脆弱性悪用で注意喚起 - 米当局','クレカ情報流出時の対応ガイド - 初動の証拠保全を重視','生徒の個人情報含む私物USBメモリを紛失 - 市役所','先週注目された記事'])assert.equal(isExpandedIncidentReport(title,'ja'),false,title);
 const result=normalizeSourceItems(jp,rss([['通販システムで個人情報が流出 - テスト企業','https://www.security-next.com/test-fixture','原文の説明']]),NOW);
 assert.equal(result.incidents.length,1);assert.equal(result.incidents[0].kind,'breach');assert.equal(result.incidents[0].location,null);
});
test('New publisher feeds require their own HTTPS article URL, preserve publication time, and never republish RSS body',()=>{
 const result=normalizeSourceItems(tech,rss([
  ['Canadian firm confirms data breach','https://techcrunch.com/test-article','A detailed publisher-only source description about a breach.'],
  ['Canadian firm confirms data breach','https://example.org/unsafe','Not an authorized publisher link.'],
  ['Canadian firm confirms data breach','http://techcrunch.com/insecure','Insecure link.'],
  ['Most damaging cyberattacks of 2026','https://techcrunch.com/roundup','Year-end recap.'],
  ['Australian firm reports ransomware attack','https://techcrunch.com/unknown','[AI generated] Not source evidence.','invalid']
 ]),NOW);
 assert.equal(result.incidents.length,2);
 const record=result.incidents.find(i=>i.source.url.endsWith('/test-article'));
 assert.equal(record.reportedAt,'2026-12-31T19:35:00.000Z');
 assert.equal(record.firstSeenAt,NOW.toISOString());
 assert.equal(record.verification.status,'reported');assert.equal(record.countryCode,'CA');
 assert.equal(record.summaryProvenance,'publisher-headline-only');
 assert.doesNotMatch(JSON.stringify(record),/detailed publisher-only source description/);
 const unknown=result.incidents.find(i=>i.source.url.endsWith('/unknown'));
 assert.equal(unknown.reportedAt,null);assert.equal(unknown.summaryProvenance,'source-ai-omitted');
});
test('Collector can recover a previous ten-feed archive before new feeds have been checked',()=>{
 const sources=SOURCES.slice(0,10).map(s=>({id:s.id,status:'online',lastSuccessAt:NOW.toISOString(),lastAttemptAt:NOW.toISOString()}));
 const prev={loading:false,generatedAt:NOW.toISOString(),sources,incidents:[]};
 assert.equal(validateCollectorSeed(prev,NOW.valueOf()).sources.length,10);
});

test('Cold restoration preserves accepted Japanese report and does not invent a legacy-filter warning',()=>{
 const result=normalizeSourceItems(jp,rss([['通販システムで個人情報が流出 - テスト企業','https://www.security-next.com/test-fixture','原文の説明']]),NOW);
 const restored=new TrackerStore({previousSnapshot:{generatedAt:NOW.toISOString(),incidents:result.incidents,sources:[]},now:()=>NOW}).sortedIncidents()[0];
 assert.equal(restored.legacyFilterReview,undefined);
 assert.equal(restored.reportedAt,result.incidents[0].reportedAt);
 assert.equal(restored.location,result.incidents[0].location);
});
