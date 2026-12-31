/** Compact deterministic report inventory revisions for the read-only collector.
 * Source polling/side-panel metadata is deliberately independent of inventory. */
import { createHash, randomBytes } from 'node:crypto';

const HISTORY_LIMIT=32;
const REVISION_RE=/^r1-[0-9a-f]{64}$/;

function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value==='object') {
    return Object.fromEntries(Object.keys(value).sort().filter(key=>value[key]!==undefined)
      .map(key=>[key,canonicalJson(value[key])]));
  }
  return value;
}

/** updatedAt is server bookkeeping, not evidence of a publisher correction.
 * Every actual report field including source, reported/first-seen time,
 * verification, translated text and map evidence remains part of the digest. */
export function reportContentFingerprint(report) {
  const {updatedAt: _volatile, ...content}=report;
  return createHash('sha256').update(JSON.stringify(canonicalJson(content))).digest('hex');
}
function revisionFor(hashes) {
  const digest=createHash('sha256');
  for(const [id,hash] of [...hashes].sort(([a],[b])=>a<b?-1:a>b?1:0)) {
    digest.update(JSON.stringify([id,hash])+'\n');
  }
  return 'r1-'+digest.digest('hex');
}

/** Bounded process-local inventory history, never one cache per visitor.
 * History stores report IDs and fingerprints only, not old report bodies. */
export class RevisionJournal {
  constructor({historyLimit=HISTORY_LIMIT,epoch=randomBytes(8).toString('hex')}={}) {
    this.historyLimit=Math.max(2,Math.min(HISTORY_LIMIT,Number.isInteger(historyLimit)?historyLimit:HISTORY_LIMIT));
    this.epoch=epoch;
    this.history=new Map();
    this.revision=null;
    this.hashes=new Map();
    this.publish([]);
  }

  publish(incidents) {
    const hashes=new Map();
    for(const report of incidents) {
      if (!report || typeof report.id!=='string' || !report.id || hashes.has(report.id)) {
        throw new Error('Invalid report inventory for sync');
      }
      hashes.set(report.id,reportContentFingerprint(report));
    }
    const revision=revisionFor(hashes);
    if (this.revision===revision) return false;
    this.revision=revision;
    this.hashes=hashes;
    this.history.delete(revision);
    this.history.set(revision,hashes);
    while(this.history.size>this.historyLimit) this.history.delete(this.history.keys().next().value);
    return true;
  }

  /** Caller publishes on actual inventory changes, not request arrival.
   * Each response carries fresh independently labelled source metadata. */
  response(snapshot,cursor=null) {
    const {incidents,...metadata}=snapshot;
    const envelope={protocol:1,epoch:this.epoch,...metadata};
    if (snapshot.loading || snapshot.collector?.ready!==true) {
      return {...envelope,mode:'pending',revision:null,baseRevision:null};
    }
    if (cursor===this.revision) {
      return {...envelope,mode:'unchanged',revision:this.revision,baseRevision:cursor};
    }
    const base=typeof cursor==='string'&&REVISION_RE.test(cursor)?this.history.get(cursor):null;
    if (!base) return {...envelope,mode:'full',revision:this.revision,baseRevision:null,incidents};
    const upserts=incidents.filter(report=>base.get(report.id)!==this.hashes.get(report.id));
    const removedIds=[...base.keys()].filter(id=>!this.hashes.has(id));
    return {...envelope,mode:'delta',revision:this.revision,baseRevision:cursor,upserts,removedIds};
  }
}
