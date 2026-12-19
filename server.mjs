#!/usr/bin/env node
/**
 * ThreatSphere 3D - Local reported-hack tracker server.
 *
 * - Serves the static app on 127.0.0.1.
 * - Polls public reported-incident feeds and normalizes them.
 * - Pushes new reports to the browser through Server-Sent Events (SSE).
 *
 * No build step and no third-party packages are required.
 */

import http from 'node:http';
import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { SOURCES, normalizeSourceItems } from './server/feeds.mjs';
import { translateIncidents, getTranslationStats } from './server/translate.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 8090;
const MAX_STORED_INCIDENTS = 700;
const MAX_FEED_BYTES = 3_000_000;
const SSE_HEARTBEAT_MS = 20_000;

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

/** @type {Map<string, object>} */
const incidents = new Map();
const sourceStates = new Map();
const sseClients = new Set();
const pollTimers = new Map();

let bootstrapDone = false;
let shuttingDown = false;

for (const source of SOURCES) {
  sourceStates.set(source.id, {
    id: source.id,
    name: source.name,
    label: source.label,
    homepage: source.homepage,
    status: 'connecting',
    lastSuccessAt: null,
    lastError: null,
    lastErrorAt: null,
    itemCount: 0,
    accepted: 0,
    intervalMs: source.intervalMs,
    failureCount: 0
  });
}

function sortedIncidents() {
  return [...incidents.values()].sort((a, b) => new Date(b.reportedAt) - new Date(a.reportedAt));
}

function sourceStatusList() {
  return [...sourceStates.values()].map((state) => ({
    id: state.id,
    name: state.name,
    label: state.label,
    homepage: state.homepage,
    status: state.status,
    lastSuccessAt: state.lastSuccessAt,
    lastErrorAt: state.lastErrorAt,
    lastError: state.lastError,
    itemCount: state.itemCount,
    accepted: state.accepted,
    intervalMs: state.intervalMs
  }));
}

function statsFor(list = sortedIncidents()) {
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const sources = sourceStatusList();
  return {
    total: list.length,
    located: list.filter((incident) => incident.location).length,
    last24h: list.filter((incident) => new Date(incident.reportedAt).getTime() >= dayAgo).length,
    sourcesTotal: sources.length,
    sourcesOnline: sources.filter((source) => source.status === 'online').length,
    sourcesDegraded: sources.filter((source) => source.status === 'degraded').length,
    sourcesOffline: sources.filter((source) => source.status === 'offline' || source.status === 'connecting').length
  };
}

function getSnapshot() {
  const list = sortedIncidents();
  return {
    loading: !bootstrapDone,
    generatedAt: new Date().toISOString(),
    stats: statsFor(list),
    sources: sourceStatusList(),
    incidents: list
  };
}

function statusPayload() {
  const list = sortedIncidents();
  return {
    generatedAt: new Date().toISOString(),
    stats: statsFor(list),
    sources: sourceStatusList()
  };
}

function pruneStore() {
  if (incidents.size <= MAX_STORED_INCIDENTS) return;
  const oldest = sortedIncidents().slice(MAX_STORED_INCIDENTS);
  for (const incident of oldest) incidents.delete(incident.id);
}

async function readTextWithLimit(response, maxBytes) {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error('Feed response is too large');
  }

  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text();
    if (text.length > maxBytes) throw new Error('Feed response is too large');
    return text;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore cancellation failures; the size limit still applies.
        }
        throw new Error('Feed response is too large');
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The reader may already be released after cancel().
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

async function fetchSourceXml(source) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), source.timeoutMs);

  try {
    const response = await fetch(source.url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'ThreatSphere/1.0 (local reported-incident tracker)',
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
      }
    });

    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}`);
      error.status = response.status;
      const retryAfter = response.headers.get('retry-after');
      if (retryAfter) {
        const seconds = Number(retryAfter);
        if (Number.isFinite(seconds)) error.retryAfterMs = Math.min(seconds * 1000, 10 * 60 * 1000);
      }
      throw error;
    }

    const xml = await readTextWithLimit(response, MAX_FEED_BYTES);
    if (!xml || xml.length < 80) throw new Error('Empty feed response');
    return xml;
  } finally {
    clearTimeout(timer);
  }
}

async function pollSource(source, { silent = false } = {}) {
  const state = sourceStates.get(source.id);

  try {
    const xml = await fetchSourceXml(source);
    const { incidents: incoming, stats } = normalizeSourceItems(source, xml, new Date());
    const translation = await translateIncidents(incoming, { source });
    const added = [];
    const refreshed = [];

    for (const incident of incoming) {
      const existing = incidents.get(incident.id);
      if (!existing) {
        incidents.set(incident.id, incident);
        added.push(incident);
        continue;
      }

      // If translation failed on an earlier attempt, replace the stored report
      // once the translator gives a final result.
      const existingFailed = existing.translation?.status === 'failed' || existing.translation?.status === 'partial';
      const incomingFailed = incident.translation?.status === 'failed' || incident.translation?.status === 'partial';
      if (existingFailed && !incomingFailed) {
        incidents.set(incident.id, incident);
        refreshed.push(incident);
      }
    }

    pruneStore();

    state.status = 'online';
    state.lastSuccessAt = new Date().toISOString();
    state.lastError = null;
    state.lastErrorAt = null;
    state.itemCount = stats.totalItems;
    state.accepted = stats.accepted;
    state.failureCount = 0;

    if (!silent) {
      added.sort((a, b) => new Date(a.reportedAt) - new Date(b.reportedAt));
      for (const incident of added) {
        broadcast('incident', incident);
      }
      if (added.length > 0) {
        console.log(`[tracker] ${source.id}: ${added.length} new report(s) [${stats.accepted}/${stats.totalItems} items accepted]`);
      }
      if (translation.freshlyTranslatedIncidents > 0) {
        console.log(`[tracker] ${source.id}: translated ${translation.freshlyTranslatedIncidents} new report(s) to English`);
      }
      if (refreshed.length > 0) {
        broadcast('snapshot', getSnapshot());
      }
      broadcast('status', statusPayload());
    } else if (translation.freshlyTranslatedIncidents > 0) {
      console.log(`[tracker] ${source.id}: translated ${translation.freshlyTranslatedIncidents} report(s) to English`);
    }

    return { ok: true, added: added.length, stats };
  } catch (error) {
    state.failureCount += 1;
    state.status = state.lastSuccessAt ? 'degraded' : 'offline';
    state.lastError = error?.name === 'AbortError' ? 'Request timed out' : String(error?.message || error);
    state.lastErrorAt = new Date().toISOString();
    if (!silent) broadcast('status', statusPayload());
    console.warn(`[tracker] ${source.id} fetch failed: ${state.lastError}`);
    return { ok: false, retryAfterMs: error?.retryAfterMs || 0 };
  }
}

function scheduleSource(source, delayMs) {
  if (shuttingDown) return;
  const existing = pollTimers.get(source.id);
  if (existing) clearTimeout(existing);

  const jitter = 0.92 + Math.random() * 0.16;
  const delay = Math.max(10_000, Math.round(delayMs * jitter));
  const timer = setTimeout(async () => {
    if (shuttingDown) return;
    const result = await pollSource(source);
    const state = sourceStates.get(source.id);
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

  await Promise.allSettled(SOURCES.map(async (source) => {
    const result = await pollSource(source, { silent: true });
    const state = sourceStates.get(source.id);
    let nextDelay = source.intervalMs;
    if (!result.ok) {
      nextDelay = Math.max(result.retryAfterMs || 0, Math.min(30_000 * Math.max(1, state.failureCount), 5 * 60_000));
    }
    scheduleSource(source, nextDelay);
  }));

  bootstrapDone = true;
  const snapshot = getSnapshot();
  const translationStats = getTranslationStats();
  console.log(`[tracker] Ready: ${snapshot.stats.total} reports (${snapshot.stats.located} located), ${snapshot.stats.sourcesOnline}/${snapshot.stats.sourcesTotal} sources online.`);
  console.log(`[tracker] Translation: ${translationStats.freshlyTranslatedFields} field(s) translated to English, ${translationStats.failures} batch failure(s).`);
  broadcast('snapshot', snapshot);
  broadcast('status', statusPayload());
}

function sseWrite(response, event, data) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function broadcast(event, data) {
  for (const response of [...sseClients]) {
    try {
      sseWrite(response, event, data);
    } catch {
      sseClients.delete(response);
    }
  }
}

function handleStream(req, res) {
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 5000\n\n');
  sseClients.add(res);

  sseWrite(res, 'snapshot', getSnapshot());

  req.on('close', () => {
    sseClients.delete(res);
  });
  res.on('error', () => {
    sseClients.delete(res);
  });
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

    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);

    if (url.pathname === '/api/stream') {
      if (req.method !== 'GET') {
        sendText(res, 405, 'Method not allowed');
        return;
      }
      handleStream(req, res);
      return;
    }

    if (url.pathname === '/api/incidents') {
      sendJson(res, 200, getSnapshot());
      return;
    }

    if (url.pathname === '/api/health') {
      const snapshot = getSnapshot();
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
  console.log(`[tracker] ThreatSphere 3D tracker running at http://${HOST}:${PORT}`);
  bootstrap();
});

const heartbeat = setInterval(() => {
  for (const response of [...sseClients]) {
    try {
      response.write(': ping\n\n');
    } catch {
      sseClients.delete(response);
    }
  }
}, SSE_HEARTBEAT_MS);
heartbeat.unref();

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[tracker] ${signal} received, shutting down...`);
  for (const timer of pollTimers.values()) clearTimeout(timer);
  for (const response of sseClients) {
    try {
      response.end();
    } catch {
      // Ignore closed streams.
    }
  }
  clearInterval(heartbeat);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
