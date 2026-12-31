#!/usr/bin/env node
/**
 * Builds the static report snapshot used by GitHub Pages.
 *
 * - Reads the previous snapshot (from the live site with --previous-url, or
 *   from the local output/previous file).
 * - Polls every public feed once.
 * - Translates new, corrected or previously failed reports.
 * - Merges new reports into the 700-item history and writes the snapshot.
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOURCES } from '../server/feeds.mjs';
import { TranslationService } from '../server/translate.mjs';
import { TrackerStore, MAX_STORED_INCIDENTS, validateSnapshot } from '../server/tracker.mjs';
import { fetchDefensiveAlerts } from '../server/defensive-alerts.mjs';
import { fetchSensorSummary } from '../server/sensor-summary.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PREVIOUS_TIMEOUT_MS = 20_000;
const PREVIOUS_ATTEMPTS = 2;
const PREVIOUS_RETRY_DELAY_MS = 1500;

function parseArgs(argv) {
  const options = {
    output: path.join(ROOT, 'data', 'snapshot.json'),
    previous: null,
    previousUrl: null
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const takeValue = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return argv[i];
    };

    if (arg === '--output') options.output = path.resolve(process.cwd(), takeValue());
    else if (arg.startsWith('--output=')) options.output = path.resolve(process.cwd(), arg.slice('--output='.length));
    else if (arg === '--previous') options.previous = path.resolve(process.cwd(), takeValue());
    else if (arg.startsWith('--previous=')) options.previous = path.resolve(process.cwd(), arg.slice('--previous='.length));
    else if (arg === '--previous-url') options.previousUrl = takeValue();
    else if (arg.startsWith('--previous-url=')) options.previousUrl = arg.slice('--previous-url='.length);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

async function readPreviousFile(filePath) {
  let raw;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }

  try {
    return validateSnapshot(JSON.parse(raw));
  } catch (error) {
    throw new Error(`Invalid previous snapshot at ${filePath}: ${error.message}. Stopped to preserve retained history.`);
  }
}

async function fetchPreviousSnapshot(url) {
  if (!url) return null;
  let lastError = null;

  for (let attempt = 1; attempt <= PREVIOUS_ATTEMPTS; attempt += 1) {
    const separator = url.includes('?') ? '&' : '?';
    const requestUrl = `${url}${separator}ts=${Date.now()}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PREVIOUS_TIMEOUT_MS);

    try {
      const response = await fetch(requestUrl, {
        cache: 'no-store',
        signal: controller.signal,
        headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' }
      });
      if (response.status === 404 || response.status === 410) {
        console.log('[update] No deployed snapshot found yet. Starting from the current feeds.');
        return null;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = validateSnapshot(await response.json());
      const count = Array.isArray(data?.incidents) ? data.incidents.length : 0;
      console.log(`[update] Loaded previous snapshot from the live site: ${count} report(s).`);
      return data;
    } catch (error) {
      lastError = error;
      const reason = error?.name === 'AbortError' ? 'request timed out' : String(error?.message || error);
      if (attempt < PREVIOUS_ATTEMPTS) {
        console.warn(`[update] Could not load the previous snapshot (${reason}). Retrying once...`);
        await new Promise((resolve) => setTimeout(resolve, PREVIOUS_RETRY_DELAY_MS));
      }
    } finally {
      clearTimeout(timer);
    }
  }

  const reason = lastError?.name === 'AbortError' ? 'request timed out' : String(lastError?.message || lastError);
  throw new Error(`Could not load the previous snapshot from ${url} (${reason}). Stopped before deploying, so the last good snapshot stays live.`);
}

async function writeJsonAtomic(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(value)}\n`, 'utf8');
  await rename(tempPath, filePath);
}

async function main() {
  const startedAt = Date.now();
  const options = parseArgs(process.argv.slice(2));

  let previous = null;
  if (options.previousUrl) {
    previous = await fetchPreviousSnapshot(options.previousUrl);
  } else {
    const previousPath = options.previous || options.output;
    previous = await readPreviousFile(previousPath);
    if (previous) {
      const count = Array.isArray(previous.incidents) ? previous.incidents.length : 0;
      console.log(`[update] Loaded previous snapshot: ${count} report(s).`);
    }
  }

  const translator = new TranslationService();
  const store = new TrackerStore({ previousSnapshot: previous, translator });
  console.log(`[update] Polling ${SOURCES.length} public incident feeds...`);
  // Defensive guidance and aggregate sensor observations are independent
  // of the report inventory. Each helper applies its own upstream throttle.
  const sidePanels = Promise.all([
    fetchDefensiveAlerts(previous?.defensiveAlerts),
    fetchSensorSummary(previous?.sensorSummary)
  ]);
  const results = await store.pollAll({respectSchedule:true});

  for (let index = 0; index < SOURCES.length; index += 1) {
    const source = SOURCES[index];
    const result = results[index];
    if (result.deferred) {
      console.log(`[update] ${source.id}: deferred until due; no publisher request made`);
      continue;
    }
    if (!result.ok) {
      console.warn(`[update] ${source.id}: failed (${result.error})`);
      continue;
    }
    const parts = [
      ...(result.notModified ? ['304 not modified; previous public reports retained'] : []),
      `${result.stats.totalItems} item(s)`,
      `${result.added.length} new`,
      `${result.refreshed.length} refreshed`
    ];
    const translated = result.translation?.freshlyTranslatedIncidents || 0;
    if (translated > 0) parts.push(`${translated} translated`);
    console.log(`[update] ${source.id}: ok, ${parts.join(', ')}`);
  }

  const snapshot = store.getSnapshot({ loading: false });
  [snapshot.defensiveAlerts, snapshot.sensorSummary] = await sidePanels;
  const okCount = results.filter((result) => result.ok).length;
  // An intentionally deferred source did not succeed OR fail this run.
  // A validated prior successful empty feed is still a usable archive.
  const retainedSuccess=snapshot.sources.some(source=>Number.isFinite(Date.parse(source.lastSuccessAt || '')));
  if (okCount === 0 && snapshot.stats.total === 0 && !retainedSuccess) {
    throw new Error('No successful feed check or previous report data to publish.');
  }

  await writeJsonAtomic(options.output, snapshot);

  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`[update] Wrote ${options.output}`);
  console.log(`[update] ${snapshot.stats.total} report(s), ${snapshot.stats.located} located, ${snapshot.stats.sourcesOnline}/${snapshot.stats.sourcesTotal} source(s) online, ${snapshot.incidents.length} kept (max ${MAX_STORED_INCIDENTS}). Done in ${seconds}s.`);
}

main().catch((error) => {
  console.error(`[update] Failed: ${error?.stack || error}`);
  process.exitCode = 1;
});
