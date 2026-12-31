/**
 * Hosted collector bootstrap helpers. The only remote seed is the project's
 * public GitHub Pages snapshot; arbitrary client-supplied URLs are never used.
 */
import { stat, readFile } from 'node:fs/promises';
import { SOURCES } from './feeds.mjs';
import { validateSnapshot, MAX_STORED_INCIDENTS } from './tracker.mjs';

export const PUBLIC_SEED_URL = 'https://hattyhats.github.io/Hatty-s-Cyber-Threat/data/snapshot.json';
export const PUBLIC_ORIGIN = 'https://hattyhats.github.io';
export const SEED_MAX_BYTES = 4_000_000;
const SEED_TIMEOUT_MS = 8_000;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const knownIds = new Set(SOURCES.map(source=>source.id));
const states = new Set(['online','degraded','offline','connecting']);

function clock(value, upperLimit) {
  if (typeof value !== 'string' || !ISO.test(value)) return null;
  const ts=Date.parse(value);
  if (!Number.isFinite(ts) || ts < Date.UTC(2000,0,1) || ts > upperLimit) return null;
  const normalized=new Date(ts).toISOString();
  if (normalized.slice(0,19)!==value.slice(0,19)) return null;
  return normalized;
}

/** Keep real source times intact. Fail closed on invalid seed shapes or IDs. */
export function validateCollectorSeed(raw, now=Date.now()) {
  validateSnapshot(raw);
  const generatedAt = clock(raw.generatedAt, now + 60_000);
  if (!generatedAt || raw.loading !== false || !raw.sources.length || raw.incidents.length > MAX_STORED_INCIDENTS ||
      raw.sources.some(source=>!knownIds.has(source.id)) ||
      raw.incidents.some(incident=>!knownIds.has(incident.sourceId || incident.source?.id) ||
        !(typeof incident.title==='string'&&incident.title.trim()||typeof incident.headline==='string'&&incident.headline.trim()))) {
    throw new Error('Invalid collector archive seed');
  }
  const cap = Math.min(now+60_000,Date.parse(generatedAt)+60_000);
  const sources=raw.sources.map(source=>{
    const lastSuccessAt=clock(source.lastSuccessAt,cap);
    const lastAttemptAt=clock(source.lastAttemptAt,cap);
    const lastErrorAt=clock(source.lastErrorAt,cap);
    return {...source,lastSuccessAt,lastAttemptAt,lastErrorAt,
      status: states.has(source.status) && (source.status!=='online'||lastSuccessAt) ? source.status : 'connecting'};
  });
  return {...raw,generatedAt,sources};
}

async function boundedJson(response) {
  const declared=Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > SEED_MAX_BYTES) throw new Error('Archive seed too large');
  if (/text\/html/i.test(response.headers?.get?.('content-type') || '')) throw new Error('Not a JSON seed');
  if (!response.body?.getReader) {
    const text=await response.text();
    if (Buffer.byteLength(text)>SEED_MAX_BYTES) throw new Error('Archive seed too large');
    return JSON.parse(text);
  }
  const reader=response.body.getReader();
  const decoder=new TextDecoder();
  let text='',bytes=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      bytes+=value.byteLength;
      if (bytes>SEED_MAX_BYTES) { await reader.cancel().catch(()=>{}); throw new Error('Archive seed too large'); }
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  } finally { reader.releaseLock(); }
}

async function loadLocalFile(pathname, now, io) {
  const info=await io.stat(pathname);
  if (!info.isFile() || info.size>SEED_MAX_BYTES) throw new Error('Invalid local seed');
  const file=await io.readFile(pathname);
  if (file.byteLength>SEED_MAX_BYTES) throw new Error('Local seed too large');
  return validateCollectorSeed(JSON.parse(file.toString('utf8')),now);
}

/** Private explicit file is never reflected in the public API. If unavailable,
 * collection proceeds without it. No network seed URL can be supplied. */
export async function loadCollectorSeed({
  localFile=null, defaultLocalFile=null, remote=false, now=Date.now(),
  fetchImpl=globalThis.fetch, io={stat,readFile}, timeoutMs=SEED_TIMEOUT_MS
}={}) {
  if (localFile) {
    try {return {snapshot:await loadLocalFile(localFile,now,io),status:'local-seed'};}
    catch {return {snapshot:null,status:'unavailable'};}
  }
  if (defaultLocalFile) {
    try{return {snapshot:await loadLocalFile(defaultLocalFile,now,io),status:'local-seed'};}
    catch{/* no usable local seed */}
  }
  if (!remote) return {snapshot:null,status:'unavailable'};
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  try {
    const response=await fetchImpl(PUBLIC_SEED_URL,{
      signal:controller.signal,redirect:'error',credentials:'omit',cache:'no-store',
      headers:{Accept:'application/json'}
    });
    if (!response.ok) throw new Error('Archive seed unavailable');
    const seed=validateCollectorSeed(await boundedJson(response),now);
    if (controller.signal.aborted) throw new Error('Archive seed timeout');
    return {snapshot:seed,status:'archive-seed'};
  } catch {
    return {snapshot:null,status:'unavailable'};
  } finally {clearTimeout(timer);}
}

export function seededPollDelay(state,intervalMs,now=Date.now()) {
  const stamp = state?.lastAttemptAt || state?.lastSuccessAt || state?.lastErrorAt;
  const time=typeof stamp==='string'?Date.parse(stamp):NaN;
  return Number.isFinite(time)&&time<=now+60_000 ? Math.max(0,intervalMs-(now-time)) : 0;
}

function explicitLoopbackOrigin(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url=new URL(value);
    return value===url.origin && ['http:','https:'].includes(url.protocol) &&
      ['localhost','127.0.0.1','[::1]'].includes(url.hostname) ? value : null;
  } catch {return null;}
}

/** CORS is a read permission, not authentication. Public endpoints remain
 * curl-accessible while unapproved web origins receive no cross-origin access. */
export function publicCors(origin, devOrigin=null) {
  const headers={Vary:'Origin'};
  if (origin===undefined) return {allowed:true,headers};
  const configured=explicitLoopbackOrigin(devOrigin);
  if (origin===PUBLIC_ORIGIN || (configured&&origin===configured)) {
    return {allowed:true,headers:{...headers,'Access-Control-Allow-Origin':origin}};
  }
  return {allowed:false,headers};
}

export function allowPreflight(req) {
  const method=req.headers['access-control-request-method'];
  const raw=req.headers['access-control-request-headers'] || '';
  return typeof req.headers.origin==='string' && ['GET','HEAD'].includes(method)
    && raw.split(',').map(x=>x.trim().toLowerCase()).filter(Boolean).every(x=>x==='accept');
}
