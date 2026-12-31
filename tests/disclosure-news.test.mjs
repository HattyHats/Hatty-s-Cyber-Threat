import test from 'node:test';
import assert from 'node:assert/strict';
import { isOfficialDisclosure, submissionDay, officialDateLabel } from '../src/ui/Disclosure.js';
import { hattyNewsStoryUrl } from '../src/ui/HattyNewsLink.js';
import { validateSnapshot } from '../src/telemetry/ReportedFeed.js';
import { FILTER_DEFAULTS, matchesObservatory, summarizeReports } from '../src/ui/Observatory.js';

const notice = {
 id:'fixture-regulatory-notice',kind:'breach',sourceId:'washington-ag-disclosures',source:{id:'washington-ag-disclosures',url:'https://data.wa.gov/resource/sb4j-ca4h.json?id=99999999999'},evidenceKind:'official-disclosure',
 verification:{status:'reported',label:'REGULATOR NOTICE'},reportedAt:null,reportDateStatus:'unknown',disclosure:{type:'regulator-notice',authority:'Washington State Attorney General’s Office',recordId:'99999999999',notifyingEntity:'PRIVATE TEST FIXTURE',affectedResidents:80,affectedRegion:'Washington, United States',cause:'Cyberattack',datePrecision:'day',submittedDate:'2026-12-15'}
};
const article={id:'fixture-news',title:'Test-only cyber incident at Example Company',verification:{status:'reported'},source:{id:'ars-technica',url:'https://arstechnica.com/security/2026/12/example/?utm_source=test',homepage:'https://arstechnica.com/'}};
test('official date is a calendar filing day, not invented UTC timestamp',()=>{
 assert.equal(isOfficialDisclosure(notice),true);
 assert.equal(submissionDay(notice),'2026-12-15');
 assert.equal(officialDateLabel(notice),'Submitted 2026-12-15 · time not published');
 assert.equal(submissionDay({...notice,disclosure:{...notice.disclosure,submittedDate:'2026-02-30'}}),null);
 assert.equal(submissionDay({...notice,disclosure:{...notice.disclosure,datePrecision:'hour'}}),null);
 assert.equal(isOfficialDisclosure({...notice,source:{id:'unknown'}}),false);
 assert.equal(isOfficialDisclosure({...notice,kind:'ransomware_claim'}),false);
 assert.equal(matchesObservatory(notice,{...FILTER_DEFAULTS,verification:'official'}),true);
 assert.equal(matchesObservatory(article,{...FILTER_DEFAULTS,verification:'official'}),false);
 assert.equal(matchesObservatory(notice,{...FILTER_DEFAULTS,window:'7'},Date.parse('2026-12-16')),false);
 assert.equal(summarizeReports([notice]).official,1);
 assert.equal(summarizeReports([notice]).days.reduce((sum,b)=>sum+b.count,0),0);
});
test('Hatty News link transfers exact publisher URL and title, not alleged match or tracking request',()=>{
 const u = new URL(hattyNewsStoryUrl(article));
 assert.equal(u.origin,'https://hattynews.org');
 assert.equal(u.searchParams.get('mode'),'world');
 assert.equal(u.searchParams.get('source'),article.source.url);
 assert.equal(u.searchParams.get('q'),article.title);
 assert.equal(new URL(hattyNewsStoryUrl(article,'crypto')).searchParams.get('mode'),'crypto');
 for (const bad of [
   {...article,verification:{status:'unverified-claim'}}, {...article,legacyFilterReview:true},
   {...article,source:{url:'javascript:alert(1)'}}, {...article,source:{url:'https://user:pw@example.org/report'}},
   {...article,source:{url:'https://example.org/'}}, {...article,source:{url:'https://example.org/section',homepage:'https://example.org/section'}},
   notice
 ]) assert.equal(hattyNewsStoryUrl(bad),null);
});

test('official evidence is verified at the browser snapshot boundary, not from raw badges',()=>{
 const now = Date.parse('2026-12-31T22:00:00Z');
 const snapshot = {generatedAt:new Date(now).toISOString(),loading:false,sources:[{id:'washington-ag-disclosures'}],incidents:[{...notice,title:'PRIVATE TEST FIXTURE notice'}]};
 const parsed=validateSnapshot(snapshot,now);
 assert.equal(parsed.incidents[0].location.countryCode,'US');
 assert.equal(parsed.incidents[0].reportedAt,null);
 assert.throws(()=>validateSnapshot({...snapshot,incidents:[{...snapshot.incidents[0],source:{id:'washington-ag-disclosures',url:'https://example.org/forged'}}]},now),/official disclosure/);
});

test('slow regulator polling has an honest freshness window while overall snapshot stays bounded', async()=>{
 const {deriveSourceHealth}=await import('../src/ui/HUD.js');
 const {collectorSourceCurrent}=await import('../src/telemetry/RemoteCollector.js');
 const now=Date.parse('2026-12-31T22:00:00Z');
 const old=new Date(now-5*3600000).toISOString();
 const source={id:'washington-ag-disclosures',transport:'collector',status:'online',lastSuccessAt:old};
 assert.equal(deriveSourceHealth([source],new Date(now).toISOString(),now).fresh,1);
 assert.equal(deriveSourceHealth([{...source,id:'news'}],new Date(now).toISOString(),now).fresh,0);
 assert.equal(deriveSourceHealth([source],new Date(now-30*60000).toISOString(),now).fresh,0);
 assert.equal(collectorSourceCurrent(source,now,now),true);
 assert.equal(collectorSourceCurrent({...source,transport:'archive-seed'},now,now),false);
 assert.equal(collectorSourceCurrent({...source,lastSuccessAt:new Date(now-7*3600000).toISOString()},now,now),false);
});
