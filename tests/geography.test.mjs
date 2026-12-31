import test from 'node:test';
import assert from 'node:assert/strict';
import { COUNTRIES } from '../src/telemetry/shared/countries.js';
import { COUNTRY_LAND_POINTS } from '../src/telemetry/shared/country-land-points.js';
import {
  countryLandPoint, locationFromCountryCode, matchLocation, normalizeReportLocation
} from '../src/telemetry/shared/locations.js';

const claim = {
  kind:'ransomware_claim', sourceId:'ransomware-live-claims',
  headline:'Claim listing only', verification:{status:'unverified-claim'},
  location:{countryCode:'PH', country:'Philippines',lat:13,lon:122,note:'Country reported by the source.'}
};
const report = {
  kind:'cyberattack', sourceId:'the-record', verification:{status:'reported'},
  headline:'University of Arizona delays classes after cyberattack',
  summary:'Public report summary.',
  location:{countryCode:'US',country:'United States',lat:0,lon:0}
};

test('verified representative anchors cover known map units and never use Null Island',()=>{
  assert.equal(Object.keys(COUNTRY_LAND_POINTS).length,249);
  assert.equal(COUNTRIES.length,250);
  assert.equal(countryLandPoint('UM'),null);
  for(const c of COUNTRIES) {
    if (c.code === 'UM') continue;
    const p=countryLandPoint(c.code);
    assert.ok(p,c.code);
    assert.equal(p.country.code,c.code);assert.equal(countryLandPoint(c.code3).country.code,c.code);
    assert.ok(Number.isFinite(p.lat)&&Math.abs(p.lat)<=90,c.code);
    assert.ok(Number.isFinite(p.lon)&&Math.abs(p.lon)<=180,c.code);
    assert.ok(p.lat!==0||p.lon!==0,c.code);
  }
  for (const value of [null,undefined,'','ZZ','XYZ','__proto__',0,1,{}]) {
    assert.equal(countryLandPoint(value),null);
    assert.equal(locationFromCountryCode(value),null);
  }
});
test('known legacy ocean/out-of-unit centroids have corrected land anchors',()=>{
  for (const [code,old] of [['PH',[13,122]],['BM',[32.333,-64.75]],['TT',[11,-61]],['IL',[31.47,35.13]]]) {
    const p=locationFromCountryCode(code);
    assert.ok(p,code);
    assert.notDeepEqual([p.lat,p.lon],old,code);
    assert.equal(p.mapPrecision,'country');
    assert.match(p.note,/representative land point/);
  }
  assert.ok(locationFromCountryCode('TW'),'Taiwan distinct cartographic map unit');
  assert.ok(locationFromCountryCode('RE'),'Réunion distinct geographic territory');
});
test('recognized explicit source-country metadata canonicalizes coordinates, never infers a claim',()=>{
  const p=normalizeReportLocation(claim);
  assert.deepEqual(p,locationFromCountryCode('PH'));
  assert.deepEqual(normalizeReportLocation({...claim, location:{...claim.location,lat:null,lon:Infinity}}),p);
  assert.deepEqual(normalizeReportLocation({...claim, location:{...p,lat:0,lon:0}}),p);
  for (const record of [
    {...claim,sourceId:'unknown'},
    {...claim,location:{...claim.location,note:'Guess based on text'}},
    {...claim,location:{...claim.location,countryCode:'ZZ'}},
    {...claim,location:{...claim.location,country:'Russia'}},
    {...claim,countryCode:'RU'},
    {...claim,location:null,headline:'Philippine company suffered a cyberattack'}
  ]) assert.equal(normalizeReportLocation(record),null);
});
test('legacy public reports are re-derived from retained victim wording; numbers never authorize a marker',()=>{
  const p=normalizeReportLocation(report);
  assert.equal(p.countryCode,'US');assert.equal(p.place,'Arizona');assert.equal(p.precision,'region');
  assert.equal(p.mapPrecision,'country');assert.equal(p.inferred,true);
  assert.deepEqual([p.lat,p.lon],COUNTRY_LAND_POINTS.US);
  assert.equal(normalizeReportLocation({...report,headline:'Cyberattack on an unnamed hospital',location:{countryCode:'US',lat:38,lon:-97}}),null);
  assert.equal(normalizeReportLocation({...report,headline:'Unknown organization confirms breach',summary:'French firm suffered breach',summaryProvenance:'source-ai-omitted'}),null);
  assert.equal(normalizeReportLocation({...report,headline:'Unknown organization confirms breach',summary:'Canadian company was reported as a cyberattack victim.'}),null);
  assert.equal(normalizeReportLocation({...report,headline:'Russian actors linked to hospital incident',summary:'Victim location unknown.'}),null);
  assert.equal(normalizeReportLocation({...report,headline:'Canadian firm and British hospital report breaches',summary:''}),null);
  assert.equal(matchLocation('Russian hackers hit British firm','').countryCode,'GB');
});
test('sensor observations or unknown-country reports cannot acquire incident coordinates',()=>{
  assert.equal(normalizeReportLocation({...report,sourceId:'sans-isc-dshield'}),null);
  assert.equal(normalizeReportLocation({...report,kind:'sensor_observation'}),null);
  assert.equal(normalizeReportLocation(null),null);
});
