import test from 'node:test';
import assert from 'node:assert/strict';
import { configuredCollectorUrl, configuredFeedOptions } from '../src/config.js';
const prod = new URL('https://hattyhats.github.io/Hatty-s-Cyber-Threat/');
const local = new URL('http://127.0.0.1:4233/');
test('Hosted collector stays off until configured, uses HTTPS onrender origin only',()=>{
  assert.equal(configuredCollectorUrl(prod,''),'');
  assert.equal(configuredCollectorUrl(prod,'https://hatty-example.onrender.com/data/snapshot.json'),'https://hatty-example.onrender.com/data/snapshot.json');
  for (const bad of ['http://hatty-example.onrender.com/data/snapshot.json','https://example.com/data/snapshot.json','https://hatty-example.onrender.com/api/health','https://user@hatty-example.onrender.com/data/snapshot.json','https://hatty-example.onrender.com/data/snapshot.json?x=y','https://hatty-example.onrender.com/data/snapshot.json#test','https://hatty-example.onrender.com.evil.test/data/snapshot.json']) assert.equal(configuredCollectorUrl(prod,bad),'');
});
test('Local test override restricted to local page, no public query override, same origin ignored',()=>{
  assert.equal(configuredCollectorUrl(new URL(local+'?collector='+encodeURIComponent('http://127.0.0.1:4234/data/snapshot.json')),''),'http://127.0.0.1:4234/data/snapshot.json');
  assert.equal(configuredCollectorUrl(new URL(prod+'?collector='+encodeURIComponent('http://127.0.0.1:4234/data/snapshot.json')),''),'');
  assert.equal(configuredCollectorUrl(local,'http://127.0.0.1:4233/data/snapshot.json'),'');
});

test('The configured Render root uses incremental collector with independent GitHub Pages archive',()=>{
 const hosted=new URL('https://hatty-s-cyber-threat.onrender.com/');
 const endpoint=hosted.origin+'/data/snapshot.json';
 assert.deepEqual(configuredFeedOptions(hosted,endpoint),{collectorUrl:endpoint,snapshotUrl:'https://hattyhats.github.io/Hatty-s-Cyber-Threat/data/snapshot.json'});
 assert.deepEqual(configuredFeedOptions(prod,endpoint),{collectorUrl:endpoint});
 assert.deepEqual(configuredFeedOptions(local,'http://127.0.0.1:4233/data/snapshot.json'),{collectorUrl:''});
});
