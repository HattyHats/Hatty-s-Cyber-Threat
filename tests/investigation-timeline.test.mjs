import assert from 'node:assert/strict';
import test from 'node:test';
import { findRelatedReports, officialDisclosureInfo, sourceDescribesUpdate } from '../src/ui/IncidentBrief.js';
import { buildInvestigationTimeline, renderInvestigationTimeline } from '../src/ui/InvestigationTimeline.js';
import { DossierDrawer } from '../src/ui/DossierDrawer.js';

const make = (overrides={})=>({
  id:'current',kind:'breach',kindGroup:'BREACH',title:'Acme Networks reports a breach',
  reportedAt:'2026-12-30T10:00:00Z', source:{id:'news',name:'Public outlet',url:'https://example.org/news/current'},
  verification:{status:'reported',label:'PUBLIC REPORT',note:'Not independently verified.'}, ...overrides
});
const separate = (id, overrides={})=>make({id,source:{id:'news2',name:'Another outlet',url:'https://news.example/story/'+id},...overrides});
const official = (overrides={})=>make({
  id:'notice',kind:'breach',kindGroup:'BREACH',title:'Acme Networks regulator filing',
  sourceId:'washington-ag-disclosures', reportDateStatus:'unknown',
  victim:null, reportedAt:null,firstSeenAt:'2026-12-31T10:00:00Z',
  verification:{status:'reported',label:'REGULATOR NOTICE',note:'Public filing; not independently verified.'},
  source:{id:'washington-ag-disclosures',name:'Washington State AG',url:'https://data.wa.gov/resource/sb4j-ca4h.json?id=99999999999'},
  evidenceKind:'official-disclosure',
  disclosure:{type:'regulator-notice',authority:'Washington State Attorney General’s Office',recordId:'99999999999', notifyingEntity:'Acme Networks', affectedRegion:'Washington, United States',cause:'Cyberattack',
    submittedDate:'2026-12-31',datePrecision:'day',affectedResidents:80},
  ...overrides
});
function html(model) {
  const old=globalThis.window;
  globalThis.window={location:{origin:'https://example.org'}};
  try { return renderInvestigationTimeline(model, Date.parse('2027-01-01T00:00:00Z')); }
  finally { globalThis.window=old; }
}

test('timeline chronology uses source publication times only and distinguishes unknown dates',()=>{
  const row=make();
  const earlier=separate('before',{reportedAt:'2026-12-29T09:00:00Z',title:'Acme Networks discloses data breach',firstSeenAt:'2026-12-31T21:00:00Z'});
  const later=separate('after',{reportedAt:'2026-12-31T09:00:00Z',title:'Acme Networks confirms breach',updatedAt:'2026-12-20T08:00:00Z'});
  const unknown=make({id:'unknown',reportedAt:null,firstSeenAt:'2026-12-01T09:00:00Z',source:{url:row.source.url},title:'Unknown-date repeat'});
  const model=buildInvestigationTimeline(row,[row,unknown,later,earlier]);
  assert.deepEqual(model.events.map(e=>e.incident.id),['before','current','after','unknown']);
  assert.equal(model.events.at(-1).publishedMs,null);
  const markup=html(model);
  assert.match(markup,/PUBLICATION TIME UNKNOWN/);
  assert.match(markup,/Unknown time/);
  assert.doesNotMatch(markup,/1970|2026-12-01T09:00|2026-12-20T08:00/);
});

test('repeat article URLs do not count as independent corroboration; named coverage remains potential',()=>{
  const row=make();
  const repeat=separate('repeat',{source:{name:'Repeat coverage',url:row.source.url+'?utm_source=example'},reportedAt:'2026-12-30T10:01:00Z'});
  const other=separate('other',{title:'Acme Networks confirms data breach'});
  const model=buildInvestigationTimeline(row,[row,repeat,other]);
  assert.equal(model.events.find(e=>e.incident.id==='repeat').evidence,'same-article-url');
  assert.equal(model.events.find(e=>e.incident.id==='other').relation,'possible');
  const markup=html(model);
  assert.match(markup,/SAME SOURCE URL · REPEAT COVERAGE/);
  assert.match(markup,/does not independently corroborate/);
  assert.match(markup,/POTENTIALLY RELATED/);
});

test('source-described updates require explicit headline wording, never inference from arrival or later publication',()=>{
  const row=make();
  const update=separate('update',{title:'Acme Networks updates its breach notice'});
  const ordinary=separate('ordinary',{title:'Acme Networks confirms breach',updatedAt:'2026-12-31T09:00:00Z'});
  assert.equal(sourceDescribesUpdate(update),true);
  assert.equal(sourceDescribesUpdate(ordinary),false);
  assert.equal(sourceDescribesUpdate(separate('denial',{title:'Acme Networks reports no update on incident'})),false);
  const claim=separate('claim',{...update,id:'claim',kind:'ransomware_claim',verification:{status:'unverified-claim'}});
  assert.equal(sourceDescribesUpdate(claim),false);
  const markup=html(buildInvestigationTimeline(row,[update,ordinary,claim]));
  assert.match(markup,/SOURCE-DESCRIBED UPDATE/);
  assert.match(markup,/UNVERIFIED CLAIM/);
});

test('unrelated country, actor, vague name, or conflicting explicit organization do not form matches',()=>{
  const row=make({victim:'Acme Networks',country:'US',group:'Group A'});
  const onlyCountryActor=separate('country',{victim:'Different Org',country:'US',group:'Group A'});
  const sourceMention=separate('mention',{title:'Other Firm reports a breach according to Acme Networks researchers',country:'US'});
  const conflict=separate('conflict',{title:'Acme Networks reports breach',victim:'Different Corp'});
  assert.deepEqual(findRelatedReports(row,[onlyCountryActor,sourceMention,conflict]),[]);
  const generic=make({title:'Security Firm reports a breach',victim:'Security Firm'});
  assert.deepEqual(findRelatedReports(generic,[separate('another',{title:'Security Firm confirms breach',victim:'Security Firm'})]),[]);
});

test('official filing uses verified source provenance, calendar day and reported resident count; never a fabricated publication timestamp',()=>{
  const row=official();
  assert.equal(officialDisclosureInfo(row).submittedDate,'2026-12-31');
  assert.equal(officialDisclosureInfo(row).affectedResidents,80);
  assert.equal(officialDisclosureInfo({...row,source:{...row.source,id:'news'}}),null);
  assert.equal(officialDisclosureInfo({...row,kind:'ransomware_claim'}),null);
  assert.equal(officialDisclosureInfo({...row,disclosure:{...row.disclosure,submittedDate:'2026-02-30'}}),null);
  const model=buildInvestigationTimeline(row,[make()]);
  assert.equal(model.events.find(e=>e.incident.id==='notice').publishedMs,null);
  assert.equal(model.related.length,1);
  const markup=html(model);
  assert.match(markup,/REGULATOR FILINGS · CALENDAR DATE ONLY/);
  assert.match(markup,/FILING SUBMITTED: <time datetime="2026-12-31">2026-12-31<\/time> · calendar day only/);
  assert.doesNotMatch(markup,/2026-12-31T00:00/);
  assert.match(markup,/80 affected Washington residents reported in filing/);
  assert.match(markup,/filer is not necessarily the affected party/);
});

test('timeline links never include unsafe schemes; source title escapes HTML',()=>{
  const row=make({title:'<img src=x onerror=alert(1)>',source:{url:'javascript:alert(1)'}});
  const markup=html(buildInvestigationTimeline(row,[]));
  assert.match(markup,/&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(markup,/<img|href="javascript:/);
});

test('dossier invokes optional local external-coverage mount and keeps regulator fields separate',()=>{
  const mount={innerHTML:''}, content={innerHTML:'',scrollTop:0};
  const oldWindow=globalThis.window,oldDocument=globalThis.document;
  const drawer={
    classList:{add(){},remove(){}},setAttribute(){},removeAttribute(){},contains(){return false;},
    querySelector(s){return s==='.dossier-content'?content:s==='[data-dossier-additional-reports]'?mount:null;},
    querySelectorAll(){return [];}
  };
  globalThis.window={location:{origin:'https://example.org'},addEventListener(){}};
  globalThis.document={activeElement:null};
  try {
    let selected;
    const dossier=new DossierDrawer(drawer,{onRenderAdditionalReports:(el,incident)=>{assert.equal(el,mount);selected=incident.id;}});
    dossier.open(official());
    assert.equal(selected,'notice');
    assert.match(content.innerHTML,/SUBMITTED 2026-12-31 · DAY ONLY/);
    assert.match(content.innerHTML,/Notifying entity: Acme Networks/);
    assert.match(content.innerHTML,/Affected Washington residents: 80/);
    assert.match(content.innerHTML,/Publication time is not provided/);
    assert.match(content.innerHTML,/NOT INDEPENDENTLY VERIFIED/);
    assert.match(content.innerHTML,/data-dossier-additional-reports/);
  } finally {globalThis.window=oldWindow;globalThis.document=oldDocument;}
});
