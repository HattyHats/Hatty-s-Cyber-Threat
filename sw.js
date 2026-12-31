/* ThreatSphere installable app: network-first, never cache incident evidence.
   All online requests retain the application's original freshness behavior.
   Nothing is saved to CacheStorage; offline navigation gets a truthful notice. */
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

const OFFLINE_PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#050811"><title>ThreatSphere · Offline</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#050811;color:#d8e8f8;font:16px/1.6 system-ui,sans-serif}
main{max-width:440px;padding:28px;border:1px solid #1e596d;border-radius:12px;background:#0a1729;box-shadow:0 0 40px #0ae2fd16}
svg{display:block;margin:0 auto 10px;width:64px;height:64px}
h1{font-size:22px;color:#8ffaff;margin:0 0 10px}p{margin:0 0 18px}
button{background:#10394a;color:#eaffff;border:1px solid #47e6f4;border-radius:6px;padding:10px 18px;font:inherit;cursor:pointer}
</style>
<main>
<svg viewBox="0 0 64 64" fill="none" aria-hidden="true"><path d="M32 4 56 13v18c0 14-9 23-24 29C17 54 8 45 8 31V13z" stroke="#61efff" stroke-width="3"/><circle cx="32" cy="30" r="15" stroke="#61efff" stroke-width="2"/><path d="M20 20q12 8 24 0M17 30h30M20 40q12-8 24 0M32 15c-9 9-9 21 0 30M32 15c9 9 9 21 0 30" stroke="#61efff" stroke-width="1.5"/></svg>
<h1>ThreatSphere is offline</h1>
<p>Reconnect to check the latest public cyber incident reports. No live activity or incident feed is available offline.</p>
<button type="button" onclick="location.reload()">Try again</button>
</main></html>`;

self.addEventListener('fetch', event => {
  const request = event.request;
  // Deliberately ignore data, collector/feed calls, modules, and other assets.
  // Only the app's own navigation receives the offline fallback.
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope)) return;
  const scopedRoot = new URL(self.registration.scope);
  if (url.pathname !== scopedRoot.pathname && url.pathname !== scopedRoot.pathname + 'index.html') return;
  event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => new Response(OFFLINE_PAGE, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
  })));
});
