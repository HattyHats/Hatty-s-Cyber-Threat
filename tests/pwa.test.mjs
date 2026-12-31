import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const root = new URL('../', import.meta.url);
const fromRoot = (path) => readFile(new URL(path, root));
const manifest = JSON.parse(await fromRoot('manifest.webmanifest'));
const workerSource = (await fromRoot('sw.js')).toString();

test('Installable app manifest resolves at both deployment scopes with correctly sized PNG artwork', async () => {
  for (const location of ['https://hattyhats.github.io/Hatty-s-Cyber-Threat/', 'https://hatty-s-cyber-threat.onrender.com/']) {
    const manifestUrl = new URL('manifest.webmanifest', location);
    assert.equal(new URL(manifest.start_url, manifestUrl).href, location);
    assert.equal(new URL(manifest.scope, manifestUrl).href, location);
    assert.equal(new URL(manifest.id, manifestUrl).href, location);
    assert.equal(manifest.display, 'standalone');
  }
  const standard = manifest.icons.filter(icon => icon.purpose === 'any');
  assert.deepEqual(standard.map(icon => icon.sizes), ['192x192','512x512']);
  assert.equal(manifest.icons.some(icon => icon.purpose === 'maskable' && icon.sizes === '512x512'), true);
  for (const icon of manifest.icons) {
    const bytes = await fromRoot(icon.src);
    assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal(bytes.subarray(12,16).toString(),'IHDR');
    const [w,h] = icon.sizes.split('x').map(Number);
    assert.equal(bytes.readUInt32BE(16), w);
    assert.equal(bytes.readUInt32BE(20), h);
  }
  const html = (await fromRoot('index.html')).toString();
  assert.match(html, /rel="manifest" href="\.\/manifest\.webmanifest"/);
  assert.match(html, /rel="icon"[^>]+threatsphere\.svg/);
  assert.match(html, /id="install-app"/);
  assert.match(html, /src="\.\/src\/install-app\.js\?v=25"/);
  const workflow = (await fromRoot('.github/workflows/update-site.yml')).toString();
  assert.match(workflow, /cp index\.html manifest\.webmanifest sw\.js _site\//);
  assert.match(workflow, /cp -R css src assets _site\//);
});

function harness(scope, network) {
  const handlers = new Map();
  const origin = new URL(scope).origin;
  const calls = [];
  runInNewContext(workerSource, {
    self: {
      location: { origin },
      registration: { scope },
      addEventListener: (event, handler) => handlers.set(event,handler),
      skipWaiting: async () => {},
      clients: { claim: async () => {} }
    },
    fetch: (...args) => {
      calls.push(args);
      return network(...args);
    },
    URL, Response
  });
  return {
    calls,
    dispatch(url, { mode = 'navigate', method = 'GET' } = {}) {
      let result;
      handlers.get('fetch')({
        request: { url, mode, method },
        respondWith: (response) => { result = response; }
      });
      return result;
    }
  };
}

test('The app worker refreshes navigation from the network, never intercepts reports, assets or collector', async () => {
  for (const scope of ['https://hattyhats.github.io/Hatty-s-Cyber-Threat/','https://hatty-s-cyber-threat.onrender.com/']) {
    const h = harness(scope, async () => new Response('CURRENT INDEX'));
    assert.equal(await (await h.dispatch(scope)).text(),'CURRENT INDEX');
    assert.equal(await (await h.dispatch(scope+'index.html?foo=bar')).text(),'CURRENT INDEX');
    assert.equal(h.calls.every(args => args[1].cache === 'no-store'), true);
    assert.equal(h.dispatch(scope+'data/snapshot.json?ts=1'), undefined);
    assert.equal(h.dispatch(scope+'data/snapshot.json?ts=1',{mode:'cors'}), undefined);
    assert.equal(h.dispatch(scope+'src/main.js',{mode:'cors'}), undefined);
    assert.equal(h.dispatch(scope+'api/health',{mode:'cors'}), undefined);
    assert.equal(h.dispatch('https://other.example/data/snapshot.json',{mode:'cors'}), undefined);
    assert.equal(h.dispatch('https://other.example/'), undefined);
    assert.equal(h.dispatch(scope,{method:'POST'}), undefined);
    assert.equal(h.calls.length,2);
  }
});

test('Offline navigation returns a clear unavailability notice, not stale or generated incident data',async () => {
  const scope = 'https://hattyhats.github.io/Hatty-s-Cyber-Threat/';
  const h = harness(scope, async () => { throw new Error('offline'); });
  const page = await h.dispatch(scope);
  assert.equal(page.status,503);
  assert.equal(page.headers.get('Cache-Control'),'no-store');
  const text = await page.text();
  assert.match(text,/ThreatSphere is offline/);
  assert.match(text,/No live activity or incident feed is available offline/);
  assert.match(text,/Try again/);
});
