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
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { SOURCES } from './server/feeds.mjs';
import { getTranslationStats } from './server/translate.mjs';
import { TrackerStore } from './server/tracker.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 8090;
const URL_HOST = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon'
};

const PUBLIC_ROOTS = new Set(['css', 'src', 'assets']);
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY'
};

const store = new TrackerStore();
const pollTimers = new Map();

let bootstrapDone = false;
let shuttingDown = false;

function currentSnapshot() {
  return store.getSnapshot({ loading: !bootstrapDone });
}

async function pollAndLog(source, { silent = false } = {}) {
  const result = await store.pollSource(source);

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
    const result = await pollAndLog(source, { silent: true });
    const state = store.sourceStates.get(source.id);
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

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload)
  });
  res.end(payload);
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
  if (pathname === '/' || pathname === '/index.html') return true;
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
  if (firstSegment !== 'index.html' && !PUBLIC_ROOTS.has(firstSegment)) {
    sendText(res, 404, 'Not found');
    return;
  }

  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      sendText(res, 404, 'Not found');
      return;
    }

    const data = await readFile(filePath);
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
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...SECURITY_HEADERS, Allow: 'GET, HEAD' });
      res.end('Method not allowed');
      return;
    }

    const url = new URL(req.url || '/', `http://${URL_HOST}:${PORT}`);

    // Live data for the local server. GitHub Pages serves the static file
    // generated by scripts/update-data.mjs at this same path.
    if (url.pathname === '/data/snapshot.json') {
      sendJson(res, 200, currentSnapshot());
      return;
    }

    if (url.pathname === '/api/incidents') {
      sendJson(res, 200, currentSnapshot());
      return;
    }

    if (url.pathname === '/api/health') {
      const snapshot = currentSnapshot();
      sendJson(res, 200, {
        ok: true,
        loading: snapshot.loading,
        incidents: snapshot.stats.total,
        sourcesOnline: snapshot.stats.sourcesOnline,
        sourcesTotal: snapshot.stats.sourcesTotal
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
  bootstrap();
});

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[tracker] ${signal} received, shutting down...`);
  for (const timer of pollTimers.values()) clearTimeout(timer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
