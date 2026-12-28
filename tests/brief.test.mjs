import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeImpact, attributionFor, canonicalReportUrl, findRelatedReports } from '../src/ui/IncidentBrief.js';
import { DossierDrawer } from '../src/ui/DossierDrawer.js';

const make = (overrides = {}) => ({
  id: 'one', kind: 'breach', kindGroup: 'BREACH', title: 'Acme Networks reports a breach',
  reportedAt: '2026-12-20T09:00:00Z', source: { name: 'Public outlet', url: 'https://example.org/articles/one' },
  verification: { status: 'reported', label: 'PUBLIC REPORT', note: 'Not independently verified.' },
  ...overrides
});

test('unverified ransomware claims never establish harm or actor confidence', () => {
  const row = make({ kind: 'ransomware_claim', group: 'Some group', dataSize: '1 TB', summary: 'The attackers stole funds and data was exposed.' });
  assert.equal(analyzeImpact(row).status, 'unverified');
  assert.equal(analyzeImpact(row).severity, 'Not assessed');
  assert.deepEqual(analyzeImpact(row).evidence, []);
  assert.equal(attributionFor(row).confidence, 'Unverified claim');
  assert.equal(attributionFor(make({location:{country:'Example Country'}})).confidence, 'Unknown');
});

test('explicit sourced loss and disruption signal consequences without invented scores', () => {
  const row = make({ headline: 'Acme Networks reports a breach', summary: 'Attackers stole $8 million. The company took its systems offline.' });
  const brief = analyzeImpact(row);
  assert.equal(brief.status, 'reported');
  assert.equal(brief.severity, 'Serious reported consequences');
  assert.deepEqual(brief.evidence.map(e => e.type), ['Financial loss / theft', 'Service / operational disruption']);
});

test('an alleged, negated or vague consequence is not treated as confirmed', () => {
  assert.equal(analyzeImpact(make({ summary:'The company says no records were stolen.' })).status, 'unknown');
  assert.equal(analyzeImpact(make({ summary:'Customer data may have been exposed.' })).status, 'uncertain');
  assert.equal(analyzeImpact(make({ summary:'A hacker group said that it stole $20 million.' })).status, 'uncertain');
  assert.equal(analyzeImpact(make({ summary:'A security incident is under investigation.' })).status, 'unknown');
  assert.notEqual(analyzeImpact(make({ summary:'Attackers gained access to an internal system that stores data.' })).severity, 'Serious reported consequences');
});

test('canonical report URL keeps article selectors, ignores marketing params and rejects unsafe/home URLs', () => {
  assert.equal(canonicalReportUrl('https://www.example.org/story/?utm_source=test&article=42#top'), 'example.org/story?article=42');
  assert.notEqual(canonicalReportUrl('https://example.org/story?article=43'), canonicalReportUrl('https://example.org/story?article=42'));
  assert.equal(canonicalReportUrl('https://example.org/?utm_source=test'), null);
  assert.equal(canonicalReportUrl('javascript:alert(1)'), null);
  assert.equal(canonicalReportUrl('https://user:password@example.org/story'), null);
});

test('direct article URL and closely timed named organization are linked, country/actor alone are not', () => {
  const row = make({group:'Some group', country:'France'});
  const duplicates = make({ id:'two', source:{url:'https://www.example.org/articles/one/?utm_campaign=test'}, title:'Different title', reportedAt:null });
  const related = make({ id:'three', source:{url:'https://new.example.org/article'}, title:'Acme Networks confirms breach' });
  const wrongOrganization = make({id:'four', group:'Some group', country:'France', source:{url:'https://new.example.org/four'}, title:'Different Networks confirms breach'});
  const tooOld = make({id:'five', source:{url:'https://new.example.org/five'}, reportedAt:'2026-12-10T09:00:00Z'});
  const unknownDate = make({id:'six', source:{url:'https://new.example.org/six'}, reportedAt:null});
  const wrongType = make({id:'seven', source:{url:'https://new.example.org/seven'}, kindGroup:'CYBERATTACK'});
  assert.deepEqual(findRelatedReports(row,[row,duplicates,related,wrongOrganization,tooOld,unknownDate,wrongType])
    .map(v => [v.incident.id,v.relation]), [['two','same-url'],['three','possible']]);
});
test('explicit multi-token source victim may link to a matching headline but missing date cannot', ()=>{
  const row=make({ victim:'Acme Networks', title:'Acme Networks', summary:'Breach announced' });
  const other=make({id:'two', title:'Software vendor Acme Networks hit by breach', source:{url:'https://news.example/other'}});
  assert.equal(findRelatedReports(row,[other])[0]?.relation,'possible');
  assert.equal(findRelatedReports({...row,reportedAt:null},[other]).length,0);
});

test('dossier renders escaped report content, accepts related selection and copies language/brief data', async () => {
  const oldWindow=globalThis.window, oldDocument=globalThis.document;
  const handlers = {};
  let copied;
  const button = name => ({
    dataset:{ relatedIndex:'0' }, innerHTML:'', setAttribute(){},
    addEventListener(event, fn){ handlers[name] = fn; }, focus(){ globalThis.document.activeElement = this; }
  });
  const buttons = {'#btn-focus-globe':button('focus'), '#btn-copy-summary':button('copy'), '#btn-export-json':button('export'), '.drawer-close':button('close')};
  const relatedButton=button('related');
  const content={innerHTML:'', scrollTop:0};
  const drawer={
    classList:{add(){},remove(){}}, setAttribute(){}, removeAttribute(){}, contains(){return false;},
    querySelector(selector){ return selector === '.dossier-content' ? content : buttons[selector]; },
    querySelectorAll(){ return [ relatedButton ]; }
  };
  globalThis.window={ location:{origin:'https://example.org'}, addEventListener(){} };
  globalThis.document={activeElement:null};
  try {
    const row=make({summary:'<img src=x onerror=alert(1)>', reportedAt:null, translation:{ translated:true, status:'translated', sourceLanguageNames:['French'], fields:{summary:'translated'} }});
    const other=make({id:'two',title:'Other outlet',source:{url:row.source.url}});
    let selected;
    const dossier=new DossierDrawer(drawer,{getIncidents:()=>[row,other],onSelectReport:i=>{selected=i;}});
    dossier._copyText=async value=>{copied=value;return true;};
    dossier.open(row);
    assert.match(content.innerHTML,/&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.doesNotMatch(content.innerHTML,/<img src=x/);
    assert.match(content.innerHTML,/SAME SOURCE URL/);
    assert.match(content.innerHTML,/Unknown time/);
    handlers.related();
    assert.equal(selected.id,'two');
    await handlers.copy();
    assert.match(copied,/Language: English \(machine translation from French\)/);
    assert.match(copied,/Impact: Not established/);
    assert.match(copied,/Reported: Unknown time/);
    dossier.close();
    assert.equal(drawer.inert,true);
  } finally {
    globalThis.window=oldWindow; globalThis.document=oldDocument;
  }
});
