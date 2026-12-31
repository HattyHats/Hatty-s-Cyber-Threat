import assert from 'node:assert/strict';
import test from 'node:test';
import {
  KEV_CATALOG_URL, KEV_FEED_URL, KEV_REFRESH_MS, KEV_RETRY_MS,
  KEV_MAX_AGE_MS, curateDefensiveAlerts, fetchDefensiveAlerts,
  normalizeDefensiveAlerts
} from '../server/defensive-alerts.mjs';
import { deriveDefensiveAlertView, renderDefensiveAlerts } from '../src/ui/DefensiveAlerts.js';

const now = new Date('2026-12-31T15:00:00Z');
const at = ms => new Date(now.getTime() + ms);
const row = {
  cveID: 'CVE-2025-1234', dateAdded: '2025-05-06',
  vendorProject: 'SECRET VENDOR FIELD', product: 'PRODUCT NOT FOR DISPLAY',
  requiredAction: 'RAW INSTRUCTIONS NOT FOR DISPLAY'
};
const raw = {
  count: 2,
  dateReleased: '2026-12-31T12:00:00Z',
  vulnerabilities: [row, {...row,cveID:'CVE-2025-5678',dateAdded:'2026-12-30'}]
};
const good = () => curateDefensiveAlerts(raw, now);
const json = data => new Response(JSON.stringify(data), { headers: {'Content-Type':'application/json'} });

test('official catalog retains only aggregate data and official source URL', () => {
  const aggregate = good();
  assert.deepEqual(aggregate, {
    source: 'CISA Known Exploited Vulnerabilities (KEV)',
    sourceUrl: KEV_CATALOG_URL,
    status: 'current',
    catalogCount: 2,
    catalogPublishedAt: '2026-12-31T12:00:00.000Z',
    latestAddedDate: '2026-12-30',
    checkedAt: now.toISOString(),
    lastAttemptAt: now.toISOString()
  });
  assert.doesNotMatch(JSON.stringify(aggregate), /CVE-2025|SECRET VENDOR|RAW INSTRUCTIONS|PRODUCT NOT FOR DISPLAY/);
});

test('malformed, incomplete, future, duplicate, or impossible-date catalog rejected', () => {
  for (const bad of [null, {}, {...raw,count:3},
    {...raw,vulnerabilities:[row,row]},
    {...raw,vulnerabilities:[row,{...row,cveID:'not-a-cve'}]},
    {...raw,vulnerabilities:[row,{...row,cveID:'CVE-2025-4567',dateAdded:'2025-02-30'}]},
    {...raw,vulnerabilities:[row,{...row,cveID:'CVE-2025-4567',dateAdded:'2027-01-01'}]}
  ]) assert.throws(() => curateDefensiveAlerts(bad,now));
  assert.equal(curateDefensiveAlerts({...raw,dateReleased:'2999-01-01'},now).catalogPublishedAt,null);
});

test('checks CISA endpoint at most every six hours and caches successful data', async () => {
  let calls=0;
  const fetchImpl=async url=>{assert.equal(url,KEV_FEED_URL);calls++;return json(raw);};
  const first=await fetchDefensiveAlerts(null,{fetchImpl,now});
  assert.equal(calls,1);
  const cached=await fetchDefensiveAlerts(first,{fetchImpl,now:at(KEV_REFRESH_MS-1)});
  assert.deepEqual(cached,first);
  assert.equal(calls,1);
  const refreshed=await fetchDefensiveAlerts(first,{fetchImpl,now:at(KEV_REFRESH_MS)});
  assert.equal(calls,2);
  assert.equal(refreshed.checkedAt,at(KEV_REFRESH_MS).toISOString());
});

test('failed upstream retains last good aggregate, exposes stale state and throttles retries', async () => {
  let calls=0;
  const fetchImpl=async()=>{calls++;throw new Error('network unavailable');};
  const previous=good();
  const when=at(KEV_REFRESH_MS);
  const stale=await fetchDefensiveAlerts(previous,{fetchImpl,now:when});
  assert.equal(stale.status,'stale');
  assert.equal(stale.catalogCount,previous.catalogCount);
  assert.equal(stale.checkedAt,previous.checkedAt);
  assert.equal(stale.lastAttemptAt,when.toISOString());
  assert.equal(calls,1);
  const reused=await fetchDefensiveAlerts(stale,{fetchImpl,now:at(KEV_REFRESH_MS+KEV_RETRY_MS-1)});
  assert.deepEqual(reused,stale);
  assert.equal(calls,1);
  const recovered=await fetchDefensiveAlerts(stale,{fetchImpl:async()=>{calls++;return json(raw);},now:at(KEV_REFRESH_MS+KEV_RETRY_MS)});
  assert.equal(recovered.status,'current');
  assert.equal(calls,2);
});

test('initial failure and invalid/oversized responses never display zero as a valid catalog count', async () => {
  for (const response of [
    new Response('error',{status:503}),
    new Response('invalid JSON'),
    json({count:2,vulnerabilities:[row]}),
    new Response('{}',{headers:{'Content-Length':'8000001'}})
  ]) {
    const result=await fetchDefensiveAlerts(null,{fetchImpl:async()=>response,now});
    assert.equal(result.status,'unavailable');
    assert.equal(result.catalogCount,null);
  }
  const stale=await fetchDefensiveAlerts(good(),{fetchImpl:async()=>json({}),now:at(KEV_REFRESH_MS)});
  assert.equal(stale.status,'stale');
  assert.equal(stale.catalogCount,2);
});

test('previous snapshot validates, strips extra fields and refuses future timestamps', () => {
  const valid=good(), previous={...valid,rawTechnicals:['not for display'],sourceUrl:'https://untrusted.invalid'};
  assert.deepEqual(normalizeDefensiveAlerts(previous, now),valid);
  assert.equal(normalizeDefensiveAlerts({...previous,checkedAt:at(1000).toISOString()},now).status,'unavailable');
  assert.equal(normalizeDefensiveAlerts(valid,at(KEV_MAX_AGE_MS)).status,'stale');
});

test('browser independently detects old catalog snapshots and unknown data', () => {
  const valid=good();
  const current=deriveDefensiveAlertView(valid,now.getTime());
  assert.equal(current.status,'current');
  assert.equal(current.count,2);
  assert.equal(deriveDefensiveAlertView(valid,at(KEV_MAX_AGE_MS).getTime()).status,'stale');
  assert.equal(deriveDefensiveAlertView({...valid,checkedAt:at(1000).toISOString()},now.getTime()).status,'unavailable');
  assert.equal(deriveDefensiveAlertView(null,now.getTime()).count,null);
});

test('browser only renders fixed links and derived aggregate data', () => {
  const element={innerHTML:''};
  renderDefensiveAlerts(element,{...good(),sourceUrl:'javascript:alert(1)',product:'<img src=x onerror=alert(1)>'},now.getTime());
  assert.match(element.innerHTML,/CATALOG ENTRIES/);
  assert.match(element.innerHTML,/2026-12-30/);
  assert.match(element.innerHTML,/https:\/\/www\.cisa\.gov\/known-exploited-vulnerabilities-catalog/);
  assert.doesNotMatch(element.innerHTML,/javascript:|onerror|<img|CVE-2025/);
  renderDefensiveAlerts(element,null,now.getTime());
  assert.match(element.innerHTML,/No successful check/);
  assert.match(element.innerHTML,/Unavailable/);
});
