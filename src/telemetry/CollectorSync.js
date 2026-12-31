/** Version-1, memory-only collector cursor. A validated full snapshot is the
 * baseline; a delta cannot mutate it until every metadata/change check succeeds.
 * The independently fetched archive remains authoritative for matching reports. */
const REVISION = /^r1-[a-f0-9]{64}$/;
const MAX_RECORDS = 1000;
const MAX_SOURCES = 100;
const validRevision = value => typeof value === 'string' && REVISION.test(value);
const validEpoch = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function collectorSyncUrl(address, revision = null) {
  const url = new URL(address);
  url.searchParams.set('sync','1');
  if (validRevision(revision)) url.searchParams.set('revision',revision);
  return url.href;
}

export class CollectorRevisionError extends Error {
  constructor(message) { super(message); this.name = 'CollectorRevisionError'; }
}

function requireChange(condition,message) {
  if (!condition) throw new CollectorRevisionError(message);
}

function checkIdList(values) {
  requireChange(Array.isArray(values) && values.length <= MAX_RECORDS, 'Invalid collector removal list');
  const ids = new Set();
  for (const id of values) {
    requireChange(typeof id === 'string' && id.trim().length > 0 && id.length <= 1024 && !ids.has(id),
      'Invalid or duplicate collector removal ID');
    ids.add(id);
  }
  return ids;
}

function checkCount(payload) {
  const count=payload.stats?.total;
  if (count !== undefined) requireChange(Number.isSafeInteger(count) && count===payload.incidents.length,
    'Collector record count does not match resulting inventory');
}

function validateMetadata(metadata, changed, now, validateSnapshot) {
  requireChange(record(metadata) && Array.isArray(metadata.sources) && metadata.sources.length <= MAX_SOURCES &&
    Array.isArray(changed) && changed.length <= MAX_RECORDS,'Invalid collector response shape');
  try { return validateSnapshot({...metadata,incidents:changed},now); }
  catch (error) { throw new CollectorRevisionError('Collector snapshot validation failed'); }
}

/** Validate only transmitted records. Metadata is validated on every response.
 * Previously accepted records are immutable and reused. Explicit removals can
 * remove collector-only retained records but must never affect the archive. */
export function prepareCollectorResponse(raw, { latest=null, revision=null, epoch=null, now=Date.now(), validateSnapshot }={}) {
  requireChange(record(raw),'Invalid collector response');
  if (!Object.hasOwn(raw,'protocol') && !Object.hasOwn(raw,'mode')) {
    // Rolling deployment: older collectors ignore the opt-in query and still
    // return a complete original-format snapshot.
    const payload = validateMetadata(raw,raw.incidents,now,validateSnapshot);
    return {mode:'legacy',payload,upserts:payload.incidents,removed:[],revision:null,epoch:null};
  }
  const { protocol,mode,revision:nextRevision,baseRevision,epoch:incomingEpoch,
    incidents,upserts,removedIds,...metadata }=raw;
  requireChange(protocol === 1 && ['full','delta','unchanged','pending'].includes(mode),'Unsupported collector protocol');
  requireChange(incomingEpoch === undefined || incomingEpoch === null || validEpoch(incomingEpoch),'Invalid collector epoch');
  const nextEpoch = validEpoch(incomingEpoch) ? incomingEpoch : null;

  if (mode === 'pending') {
    requireChange(incidents === undefined && upserts === undefined && removedIds === undefined,
      'Pending collector response must not change records');
    const payload = validateMetadata(metadata,[],now,validateSnapshot);
    return {mode,payload,upserts:[],removed:[],revision,epoch};
  }
  requireChange(validRevision(nextRevision),'Invalid collector revision');

  if (mode === 'full') {
    requireChange(Array.isArray(incidents) && upserts === undefined && removedIds === undefined,
      'Invalid full collector response');
    const payload = validateMetadata(metadata,incidents,now,validateSnapshot);
    checkCount(payload);
    const incomingIds = new Set(payload.incidents.map(i=>i.id));
    // If after a bounded-history reset the same process knows its entire
    // inventory, omitted records are removals. On a collector restart or
    // legacy response without an epoch, preserve previously observed history;
    // we cannot safely infer that absent historical entries were deleted.
    const removed = latest && epoch && nextEpoch === epoch
      ? latest.incidents.filter(item=>!incomingIds.has(item.id)) : [];
    return {mode,payload,upserts:payload.incidents,removed,revision:nextRevision,epoch:nextEpoch};
  }

  requireChange(latest && validRevision(revision) && baseRevision === revision &&
    (!epoch || !nextEpoch || epoch===nextEpoch),'Collector cursor no longer matches; full snapshot required');
  requireChange(incidents === undefined,'Incremental collector response must not contain a full incident array');

  if (mode === 'unchanged') {
    requireChange(nextRevision===revision && upserts===undefined && removedIds===undefined,
      'Unchanged collector revision mismatch');
    const payload = validateMetadata(metadata,[],now,validateSnapshot);
    payload.incidents=latest.incidents;
    checkCount(payload);
    return {mode,payload,upserts:[],removed:[],revision:nextRevision,epoch:nextEpoch || epoch};
  }

  requireChange(nextRevision!==revision && Array.isArray(upserts),'Invalid collector delta revision');
  const remove=checkIdList(removedIds);
  const normalized=validateMetadata(metadata,upserts,now,validateSnapshot);
  const existing=new Map(latest.incidents.map(item=>[item.id,item]));
  const removed=[];
  for (const id of remove) {
    requireChange(existing.has(id),'Collector attempted to remove an unknown ID');
    removed.push(existing.get(id));
    existing.delete(id);
  }
  for (const item of normalized.incidents) {
    requireChange(!remove.has(item.id),'Collector delta both removed and updated one ID');
    existing.set(item.id,item);
  }
  requireChange(existing.size <= MAX_RECORDS,'Collector delta exceeds record limit');
  const changed=normalized.incidents;
  normalized.incidents=[...existing.values()];
  checkCount(normalized);
  return {mode,payload:normalized,upserts:changed,removed,revision:nextRevision,epoch:nextEpoch || epoch};
}
