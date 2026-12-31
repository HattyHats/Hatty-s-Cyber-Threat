#!/usr/bin/env node
/**
 * ThreatSphere 3D - local tracker server.
 *
 * - Serves the static app on 127.0.0.1 by default, or on HOST when set.
 * - Polls public reported-incident feeds and normalizes them.
 * - Serves live report data at /data/snapshot.json. GitHub Pages serves the
 *   same path as a static file built by scripts/update-data.mjs, so the
 *   browser uses one data path everywhere.
 */

import http from 'node:http';
import path from 'node:path';
import { readFile, stat, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { SOURCES } from './server/feeds.mjs';
import { getTranslationStats } from './server/translate.mjs';
import { TrackerStore } from './server/tracker.mjs';
import { fetchDefensiveAlerts, normalizeDefensiveAlerts } from './server/defensive-alerts.mjs';
import { fetchSensorSummary } from './server/sensor-summary.mjs';
import { validateSensorSummary } from './src/data/SensorSummary.js';
import { loadCollectorSeed, seededPollDelay, publicCors, allowPreflight } from './server/hosted-bootstrap.mjs';
import { RevisionJournal } from './server/report-revisions.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST || '127.0.0.1';
const PORT = process.env.PORT ? Number(process.env.PORT) : 8090;
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('PORT must be a valid TCP port');
const HOSTED = HOST === '0.0.0.0' || HOST === '::';
const DEV_ORIGIN = process.env.THREATSPHERE_DEV_ORIGIN || null;
const URL_HOST = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

const PUBLIC_ROOTS = new Set(['css', 'src', 'assets']);
const ROOT_STATIC = new Set(['index.html','sw.js','manifest.webmanifest']);
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY'
};

let store = new TrackerStore();
const revisions = new RevisionJournal();
const collectorPolled = new Set();
const publishedSourceStates = new Map(store.sourceStatusList().map(source=>[source.id,source]));
let seedStatus = 'loading';
let archiveGeneratedAt = null;
let lastCollectionAt = null;
let collectorGeneratedAt = null;
let collectorHasData = false;
const pollTimers = new Map();

let bootstrapDone = false;
let shuttingDown = false;
// These separately labelled panels cannot alter incident counts or maps.
let defensiveAlerts = normalizeDefensiveAlerts(null);
let sensorSummary = null;
let sidePanelTimer = null;
const sidePanelController = new AbortController();
const SIDE_PANEL_CHECK_MS = 60 * 60_000;

async function refreshSidePanels({ firstHostedCheck = false } = {}) {
  if (shuttingDown) return;
  const options = { signal: sidePanelController.signal };
  const work = [fetchDefensiveAlerts(defensiveAlerts, options).then(result => { defensiveAlerts = result; })];
  // Free hosts may sleep and restart repeatedly. Keep the seed's validated
  // SANS daily aggregate, and don't make another request on each cold start.
  if (!firstHostedCheck) work.push(fetchSensorSummary(sensorSummary, options).then(result => { sensorSummary = result; }));
  await Promise.all(work).catch(error => console.warn('[tracker] Independent panel refresh failed:', error.message));
  if (!shuttingDown) sidePanelTimer = setTimeout(refreshSidePanels, SIDE_PANEL_CHECK_MS);
}

function restoreSidePanels(snapshot) {
  defensiveAlerts = normalizeDefensiveAlerts(snapshot?.defensiveAlerts);
  sensorSummary = validateSensorSummary(snapshot?.sensorSummary);
}

function currentSnapshot() {
  const loading = seedStatus === 'loading' || (!bootstrapDone && !collectorHasData);
  const snapshot = store.getSnapshot({ loading });
  return {
    ...snapshot,
    // An HTTP response is not a collection event. Preserve the archive's
    // original generation until a real collector poll completes.
    generatedAt: collectorGeneratedAt || snapshot.generatedAt,
    sources: snapshot.sources.map(source=>({...publishedSourceStates.get(source.id)||source,
      transport:collectorPolled.has(source.id)?'collector':archiveGeneratedAt?'archive-seed':'collector-awaiting'})),
    collector:{
      ready:collectorHasData, bootstrapComplete:bootstrapDone, seedStatus,
      archiveGeneratedAt,lastCollectionAt
    },
    defensiveAlerts:normalizeDefensiveAlerts(defensiveAlerts),sensorSummary
  };
}

async function pollAndLog(source, { silent = false } = {}) {
  const result = await store.pollSource(source);
  if (result.added.length || result.refreshed.length) revisions.publish(store.sortedIncidents());
  collectorPolled.add(source.id);
  const completedState=store.sourceStatusList().find(state=>state.id===source.id);
  if (completedState) publishedSourceStates.set(source.id,completedState);
  lastCollectionAt = new Date().toISOString();
  // Avoid generation rollback even with small machine-clock differences.
  if (!collectorGeneratedAt || Date.parse(lastCollectionAt) > Date.parse(collectorGeneratedAt)) collectorGeneratedAt = lastCollectionAt;
  if (result.ok) collectorHasData = true;

  if (!result.ok) {
    console.warn(`[tracker] ${source.id} fetch failed: ${result.error}`);
    return result;
  }

  const translated = result.translation?.freshlyTranslatedIncidents || 0;

  if (silent) {
    if (translated > 0) {
      console.log(`[tracker] ${source.id}: translated ${translated} report(s) to English`);
    }
    return result;
  }

  result.added.sort((a, b) => new Date(a.reportedAt) - new Date(b.reportedAt));
  if (result.added.length > 0) {
    console.log(`[tracker] ${source.id}: ${result.added.length} new report(s) [${result.stats.accepted}/${result.stats.totalItems} items accepted]`);
  }
  if (translated > 0) {
    console.log(`[tracker] ${source.id}: translated ${translated} new report(s) to English`);
  }
  if (result.refreshed.length > 0) {
    console.log(`[tracker] ${source.id}: refreshed ${result.refreshed.length} report(s) after translation`);
  }
  return result;
}

function scheduleSource(source, delayMs) {
  if (shuttingDown) return;
  const existing = pollTimers.get(source.id);
  if (existing) clearTimeout(existing);

  const jitter = 0.92 + Math.random() * 0.16;
  const delay = Math.max(10_000, Math.round(delayMs * jitter));
  const timer = setTimeout(async () => {
    if (shuttingDown) return;
    const result = await pollAndLog(source);
    const state = store.sourceStates.get(source.id);
    let nextDelay = source.intervalMs;

    if (!result.ok) {
      const backoff = Math.min(30_000 * Math.max(1, state.failureCount), 5 * 60_000);
      nextDelay = Math.max(result.retryAfterMs || 0, backoff);
    }

    scheduleSource(source, nextDelay);
  }, delay);
  pollTimers.set(source.id, timer);
}

async function bootstrap() {
  console.log(`[tracker] Loading ${SOURCES.length} public incident feeds...`);

  await Promise.all(SOURCES.map(async (source) => {
    const state = store.sourceStates.get(source.id);
    const delay = seededPollDelay(state, source.intervalMs);
    if (delay > 0) {
      scheduleSource(source, delay);
      return;
    }
    const result = await pollAndLog(source, { silent: true });
    let nextDelay = source.intervalMs;
    if (!result.ok) {
      nextDelay = Math.max(result.retryAfterMs || 0, Math.min(30_000 * Math.max(1, state.failureCount), 5 * 60_000));
    }
    scheduleSource(source, nextDelay);
  }));

  bootstrapDone = true;
  const snapshot = currentSnapshot();
  const translationStats = getTranslationStats();
  console.log(`[tracker] Ready: ${snapshot.stats.total} reports (${snapshot.stats.located} located), ${snapshot.stats.sourcesOnline}/${snapshot.stats.sourcesTotal} sources online.`);
  console.log(`[tracker] Translation: ${translationStats.freshlyTranslatedFields} field(s) translated to English, ${translationStats.failures} batch failure(s).`);
}

async function initialize() {
  const result=await loadCollectorSeed({
    localFile:process.env.THREATSPHERE_SEED_FILE || null,
    defaultLocalFile:path.join(__dirname,'data','snapshot.json'),
    remote:HOSTED || process.env.THREATSPHERE_SEED_REMOTE==='1'
  });
  if (shuttingDown) return;
  seedStatus=result.status;
  if (result.snapshot) {
    try {
      store=new TrackerStore({previousSnapshot:result.snapshot});
      revisions.publish(store.sortedIncidents());
      for (const source of store.sourceStatusList()) publishedSourceStates.set(source.id,source);
      archiveGeneratedAt=result.snapshot.generatedAt;
      collectorGeneratedAt=archiveGeneratedAt;
      collectorHasData=true;
      restoreSidePanels(result.snapshot);
      console.log(`[tracker] Seeded ${store.incidents.size} public reports from ${result.status}.`);
    } catch {
      seedStatus='unavailable';
      console.warn('[tracker] Archive seed could not be restored; polling public sources.');
    }
  } else console.log('[tracker] No usable archive seed; polling public sources.');
  void refreshSidePanels({firstHostedCheck:HOSTED});
  await bootstrap();
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    ...(res.collectorCors || {}),
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload)
  });
  res.end(res.req?.method === 'HEAD' ? undefined : payload);
}

function sendText(res, statusCode, text) {
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(text);
}

function isAllowedStaticPath(pathname) {
  if (pathname === '/' || ROOT_STATIC.has(pathname.slice(1))) return true;
  const clean = pathname.replace(/^\/+/, '');
  if (!clean || clean.includes('..') || clean.includes('\\') || clean.includes('\0')) return false;
  const firstSegment = clean.split('/')[0];
  return PUBLIC_ROOTS.has(firstSegment);
}

async function serveStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendText(res, 400, 'Bad request');
    return;
  }

  if (!isAllowedStaticPath(decoded)) {
    sendText(res, 404, 'Not found');
    return;
  }

  const relative = decoded === '/' ? 'index.html' : decoded.slice(1);
  const filePath = path.resolve(__dirname, relative);
  const rootPrefix = __dirname.endsWith(path.sep) ? __dirname : __dirname + path.sep;
  if (!filePath.startsWith(rootPrefix)) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  // Extra guard: static routing must never expose server code or tests.
  const firstSegment = path.relative(__dirname, filePath).split(path.sep)[0];
  if (!ROOT_STATIC.has(firstSegment) && !PUBLIC_ROOTS.has(firstSegment)) {
    sendText(res, 404, 'Not found');
    return;
  }

  try {
    const actualPath = await realpath(filePath);
    if (!actualPath.startsWith(rootPrefix) || (!ROOT_STATIC.has(path.relative(__dirname,actualPath).split(path.sep)[0]) && !PUBLIC_ROOTS.has(path.relative(__dirname,actualPath).split(path.sep)[0]))) {
      sendText(res,404,'Not found'); return;
    }
    const info = await stat(actualPath);
    if (!info.isFile()) {
      sendText(res, 404, 'Not found');
      return;
    }

    const data = await readFile(actualPath);
    const extension = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME_TYPES[extension] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache'
    });
    if (req.method === 'HEAD') res.end();
    else res.end(data);
  } catch {
    sendText(res, 404, 'Not found');
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) {
      sendText(res,400,'Bad request'); return;
    }
    const url = new URL(req.url, `http://${URL_HOST}:${PORT}`);
    const apiPath = ['/data/snapshot.json','/api/incidents','/api/health'].includes(url.pathname);
    if (apiPath) {
      const cors=publicCors(req.headers.origin,DEV_ORIGIN);
      res.collectorCors=cors.headers;
      if (!cors.allowed) { sendJson(res,403,{error:'Origin is not allowed'}); return; }
      if (req.method==='OPTIONS') {
        if (!allowPreflight(req)) { sendJson(res,405,{error:'Read-only API'}); return; }
        res.writeHead(204,{...SECURITY_HEADERS,...cors.headers,
          'Access-Control-Allow-Methods':'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers':'Accept','Access-Control-Max-Age':'600'});
        res.end(); return;
      }
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...SECURITY_HEADERS, ...(res.collectorCors||{}), Allow: apiPath?'GET, HEAD, OPTIONS':'GET, HEAD' });
      res.end('Method not allowed');
      return;
    }

    if (url.pathname === '/data/snapshot.json' || url.pathname === '/api/incidents') {
      const snapshot=currentSnapshot();
      if (url.searchParams.get('sync')==='1') {
        const cursors=url.searchParams.getAll('revision');
        if (cursors.length>1 || (cursors[0]||'').length>128) {
          sendJson(res,400,{error:'Invalid sync revision'});return;
        }
        sendJson(res,200,revisions.response(snapshot,cursors[0]||null));
      } else sendJson(res,200,snapshot); // unchanged legacy full API
      return;
    }

    // Liveness is HTTP 200 even during start or publisher failure; ready and
    // genuine source timestamps are independent operational status.
    if (url.pathname === '/api/health') {
      const snapshot = currentSnapshot();
      sendJson(res, 200, {
        ok: true,
        protocol:1,epoch:revisions.epoch,revision:snapshot.collector.ready?revisions.revision:null,
        ready:snapshot.collector.ready,
        loading: snapshot.loading,
        incidents: snapshot.stats.total,
        sourcesOnline: snapshot.stats.sourcesOnline,
        sourcesTotal: snapshot.stats.sourcesTotal,
        collectorSourcesPolled:collectorPolled.size,
        collectorSourcesOnline:snapshot.sources.filter(source=>source.transport==='collector' && source.status==='online').length,
        generatedAt:snapshot.generatedAt,
        collector:snapshot.collector
      });
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Unknown API endpoint' });
      return;
    }

    await serveStatic(req, res, url.pathname);
  } catch (error) {
    console.error('[tracker] Request error:', error);
    if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
    else res.end();
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`[tracker] Port ${PORT} is already in use. Stop the other server or set PORT to a free port.`);
  } else {
    console.error('[tracker] Server error:', error);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const address = HOST === '0.0.0.0' || HOST === '::' ? `port ${PORT} on all network interfaces` : `http://${HOST}:${PORT}`;
  console.log(`[tracker] ThreatSphere 3D tracker running at ${address}`);
  void initialize().catch(error=>{
    console.error('[tracker] Collector initialization error:',error.message);
    if (seedStatus==='loading') seedStatus='unavailable';
    void bootstrap().catch(err=>console.error('[tracker] Collection unavailable:',err.message));
  });
});

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[tracker] ${signal} received, shutting down...`);
  for (const timer of pollTimers.values()) clearTimeout(timer);
  clearTimeout(sidePanelTimer);
  sidePanelController.abort();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
