// Population scan + scheduled re-check (PLAN §4 rows JQL / scheduledTrigger; §9.5). Resumable: state lives in KVS, every
// invocation works until its time budget and stops cleanly. Each change: asApp approvals read + changelog, merged with the
// trigger snapshot, classified by the pure core, stored as one row. A lost trigger never leaves a green row: every row is
// re-read on every scan.
import type { Deps, HttpResult } from './ports.ts';
import { APP_BUILD } from './ports.ts';
import { K } from './keys.ts';
import { discoverFields, type FieldIds } from './fields.ts';
import { snapshotsFor, type StoredSnaps, type TriggerHealth } from './snapshot.ts';
import { effectiveChangeTypes, isApprovalIssueType, isChangeIssueType, loadCatalog, noChangeTypesSentence, type Catalog } from './settings.ts';
import { chunkRows, compareKeys } from './period.ts';
import {
  classifyChange, pickSnapshot, toApprovalsRead, toChangelog, VERDICT_LABEL, EXCEPTION_VERDICTS,
  type ApprovalsRead, type ChangelogEntry, type Row, type Snapshot, type StepType, type VerdictClass,
} from './core-adapter.ts';

export interface ScanConfig {
  /** null = all time. */
  periodDays: number | null;
  /** Legacy override of the population issue types (D3). Settings replaces it with changeRequestTypes. */
  issueTypeIds?: string[];
  /** JSM request type ids the admin chose as Change types. Empty = the change-like request types on the change issue type. */
  changeRequestTypes?: string[];
  /** Request type ids or names the admin marks as standard (pre-approved) changes. */
  standardRequestTypes?: string[];
  /** Where "No, this was not me" opens an exception work item (asApp). Unset = no item, the answer is still stored. */
  exception?: { projectKey: string; issueTypeId: string; issueTypeName?: string };
  /** Extra labels on exception items (our site adds ghost-approval-demo). */
  exceptionLabels?: string[];
  maxIssues: number;
  /** Projects the rovo:mcp tool may answer for; default = projects in the last scan. */
  mcpProjects?: string[];
}
export const DEFAULT_CONFIG: ScanConfig = { periodDays: null, maxIssues: 2000 };

/** [key, requestTypeId, requestTypeName, stepType g|u|'', requestType present 1|0, created (ISO, D7), current status name (D8),
 *  reporter accountId (D8), updated (ISO, D8)]. The tail is absent on queues written by older builds. */
export type QueueEntry = [string, string, string, '' | 'g' | 'u', 0 | 1, string?, string?, string?, string?];

export interface ScanState {
  id: string;
  startedAt: string;
  phase: 'search' | 'classify' | 'done' | 'failed';
  jql: string;
  issueTypeIds: string[];
  /** When the admin chose request types: only changes of these request types (or with no request type) are kept. */
  requestTypeIds?: string[];
  nextPageToken?: string;
  /** Only on a state written by build 0.11.0-d11 or older: the whole queue inside this one value. D12: the queue lives
   *  in its own stored values (K.scanQueue), cut by size; `queued` is how many changes it holds, `queueParts` how many values. */
  queue?: QueueEntry[];
  queued?: number;
  queueParts?: number;
  cursor: number;
  finishedAt?: string;
  leaseUntil?: number;
  /** Plain sentence when the population itself could not be read. */
  failure?: string;
  /** D10 (clean install on a fresh site, 01.12): the scan had nothing to read because the site is not set up for change
   *  approvals yet (no Approvals field = no service space with an approval step; or no change-like request type). That
   *  is the normal state of a new site, not a failure; the page shows a calm "set this up" state. Unset = a real failure. */
  setup?: SetupKind;
  truncated?: boolean;
  /** D8 (P0 8): when the cap was hit, the "updated" time of the last change kept. The search runs newest-updated first,
   *  so every change updated at or after this time was read; older ones may be missing. */
  readFrom?: string;
  /** D8: the admin's scan window (days, on the updated date) when this scan started; null = all time. */
  windowDays?: number | null;
  /** D7: changes on the population issue types left out because their request type is not a Change type. */
  excludedOtherType?: number;
  /** D16 (r4 P0 7): classifies that threw during this scan (counted as they happen, across invocations). */
  failed?: number;
  /** D16: set when the scan finishes: changes of its population with no row read in this scan (readCheck), and up to 20 of their keys. */
  unread?: number;
  unreadKeys?: string[];
  /** D22: the read-mark parts this scan stored (hourly run only), so the next scan can remove them without reading them. */
  seenParts?: string[];
  /** D22: set when an hourly run finished this scan and the row digests (K.sums) then held every change of its population. */
  sumsOk?: boolean;
}

/** D12: one queue entry is about 165 B as JSON, so 2,000 of them in one value were about 330 KB, over the 240 KiB a
 *  stored value may hold (the same limit the freeze met in D11). The queue is cut by size and, as a second guard, by count. */
export const QUEUE_PART_BYTES = 150_000;
export const QUEUE_PART_ROWS = 1000;
export const queuedOf = (s: Pick<ScanState, 'queue' | 'queued'> | undefined | null): number => (s ? s.queued ?? s.queue?.length ?? 0 : 0);

/** The scan's queue: from its own stored values, or from inside the state when an older build wrote it there. */
export async function loadQueue(deps: Deps, s: ScanState): Promise<QueueEntry[]> {
  if (s.queueParts === undefined) return s.queue ?? [];
  const out: QueueEntry[] = [];
  for (let i = 0; i < s.queueParts; i++) out.push(...((await deps.store.get<QueueEntry[]>(K.scanQueue(s.id, i))) ?? []));
  // A part written after the state was last saved may hold more than the state knows of: the state decides.
  return out.slice(0, s.queued ?? out.length);
}

/** Write the queue's stored values, then leave the state ready to be saved. The queue only grows at its end (or is cut
 *  at the cap), so every part before the last one written earlier is unchanged and is not written again. */
async function saveQueue(deps: Deps, s: ScanState, queue: QueueEntry[]): Promise<void> {
  const parts = queue.length ? chunkRows(queue, QUEUE_PART_BYTES, QUEUE_PART_ROWS) : [];
  const had = s.queueParts ?? 0;
  for (let i = Math.max(0, had - 1); i < parts.length; i++) await deps.store.set(K.scanQueue(s.id, i), parts[i]);
  for (let i = parts.length; i < had; i++) await deps.store.del(K.scanQueue(s.id, i));
  s.queueParts = parts.length; s.queued = queue.length; delete s.queue;
}

/** Remove stored queue values: every scan's but keepId's (the previous scan's, or ones a stopped invocation left), or,
 *  with only = true, exactly keepId's (a scan whose queue the storage refused). */
async function dropQueues(deps: Deps, keepId: string, only = false): Promise<void> {
  for (const x of await deps.store.list(K.scanQueuePrefix)) if (x.key.startsWith(`${K.scanQueuePrefix}${keepId}:`) === only) await deps.store.del(x.key);
}

export const QUEUE_REFUSED = (n: number) => `The scan stopped: the app's storage did not take the list of ${n} changes it had found. Nothing of this scan was kept; the results of the last finished scan are unchanged. Press Scan again; if it repeats, a Jira admin can set a shorter scan window in Settings.`;

export type SetupKind = 'no_approvals_field' | 'no_change_types';
export const SETUP_COPY: Record<SetupKind, string> = {
  no_approvals_field: 'No service space with an approval step yet: this site has no Approvals field, so there is no approval record to read.',
  no_change_types: 'No request type on this site reads like a change. A Jira admin can choose the Change request types in Settings.',
};
/** The setup kind of a stored scan state, also for states written by builds before 0.10.0-d10 (by their sentence). */
export function setupOf(s: Pick<ScanState, 'phase' | 'failure' | 'setup'> | undefined | null): SetupKind | null {
  if (!s || s.phase !== 'failed') return null;
  if (s.setup) return s.setup;
  if (/^This site has no Approvals field/.test(s.failure ?? '')) return 'no_approvals_field';
  if (/^No request type on this site reads like a change/.test(s.failure ?? '')) return 'no_change_types';
  return null;
}

export interface StoredRow extends Row {
  label: string;
  requestTypeName?: string;
  scannedAt: string;
  scanId?: string;
  snapshotUsed: boolean;
  /** D7: when the approval step was decided (JSM completedDate, ISO). The period picker filters on it. */
  completedAt?: string;
  /** D7: when the change was created (ISO). Used for the period only when no approval was decided. */
  createdAt?: string;
  /** D9 (P0 10): every approver Jira names on each approval step, with the decision and where it was read. */
  approvers?: StepVotes[];
}

/** D9 (P0 10). source 'reread' = the app's own read of the approvals record at scan time (Jira gives no time per
 *  approver); 'snapshot' = the copy taken at the approval moment, with that moment as `at`. */
export interface ApproverVote { accountId: string; displayName?: string; decision: 'approved' | 'declined' | 'pending'; source: 'reread' | 'snapshot'; at?: string }
export interface StepVotes { stepId: string; stepName: string; finalDecision: 'approved' | 'declined' | 'pending'; votes: ApproverVote[] }

const MAX_STEPS = 10, MAX_VOTES = 50;

/** Every approver's decision per step. The re-read wins for an approver it lists; an approver only the approval-time
 *  snapshot lists (a pending vote on a group step, which a later read by the app leaves out) is added from the snapshot. */
export function approverVotes(approvals: ApprovalsRead | undefined, snapshot: Snapshot | undefined): StepVotes[] {
  const out = new Map<string, StepVotes>();
  if (approvals && approvals.kind === 'ok') {
    for (const s of approvals.steps.slice(0, MAX_STEPS)) {
      out.set(s.id, { stepId: s.id, stepName: s.name, finalDecision: s.finalDecision, votes: s.approvers.slice(0, MAX_VOTES).map((a) => ({
        accountId: a.approver.accountId, ...(a.approver.displayName ? { displayName: a.approver.displayName } : {}), decision: a.approverDecision, source: 'reread' as const,
      })) });
    }
  }
  for (const s of (snapshot?.steps ?? []).slice(0, MAX_STEPS)) {
    const cur = out.get(s.id) ?? { stepId: s.id, stepName: s.name, finalDecision: s.finalDecision, votes: [] };
    for (const a of s.approvers.slice(0, MAX_VOTES)) {
      if (cur.votes.some((v) => v.accountId === a.approver.accountId) || cur.votes.length >= MAX_VOTES) continue;
      cur.votes.push({ accountId: a.approver.accountId, ...(a.approver.displayName ? { displayName: a.approver.displayName } : {}), decision: a.approverDecision, source: 'snapshot', at: snapshot!.at });
    }
    out.set(s.id, cur);
  }
  return [...out.values()].filter((s) => s.stepId);
}

/** exceptions (D8, P0 8): ghosts + went ahead without approval + self-approved, the same set the page's Exceptions
 *  chip shows. Cannot determine and Not measured are open questions, not exceptions. */
export interface Counts { total: number; ghost: number; exceptions: number; noRecord: number; byVerdict: Partial<Record<VerdictClass, number>> }

export interface Health {
  build: string;
  mode: string;
  lastScan?: {
    id: string; startedAt: string; finishedAt: string; total: number; counts: Counts; jql: string; truncated: boolean; maxIssues?: number; excludedOtherType?: number; requestTypeIds?: string[];
    /** D8 (P0 8): coverage facts; a period is complete when every change updated since its start was read. */
    readFrom?: string; windowDays?: number | null; issueTypeIds?: string[]; order?: 'updated-desc';
    /** D16 (r4 P0 7): of `total` changes, how many had a row read in this scan, how many did not, and up to 20 of those keys. Absent on scans of older builds. */
    rowsRead?: number; unread?: number; unreadKeys?: string[];
  };
  trigger?: TriggerHealth;
}

// D8: status, reporter and updated come with the same search (P0 5 rows, P0 8 coverage); no extra call per change.
const SEARCH_FIELDS = (f: FieldIds) => ['summary', 'created', 'updated', 'status', 'reporter', ...[f.requestType, f.approvers, f.approverGroups].filter((x): x is string => !!x)];
const LEASE_MS = 60_000;
/** D20: the hourly run renews its lease this often (a third of the lease), not after every batch of five. */
export const BEAT_MS = 20_000;
const RESCAN_AFTER_MS = 55 * 60_000;
const CONCURRENCY = 5;

/**
 * D20 (storage writes; measured in test/d20kv.measure.test.ts). The hourly run read every change again and wrote every
 * row again, although on almost every run the row was the same but for its read time: 1.2 KB a change, every hour.
 * The hourly run (runScan with thrifty) now compares the new row with the stored one. A row that differs is written
 * as before. A row that is the same is not written; the change's key and the time it was read go into a read mark
 * (about 20 B), stored in parts of up to SEEN_PART marks. Everything that reads a row for its read time goes through
 * readRow / loadRows, which give the row with the later of its own time and its mark. So the page, the tool, the
 * read check and the freeze see the same `scannedAt` and `scanId` they would have seen had the row been written.
 * When a scan finishes, marks of earlier scans are folded away (settleMarks): a row that only an earlier mark vouches
 * for is written once with that time, then the older parts are removed.
 */
export interface SeenPart { scanId: string; base: number; keys: string[]; ms: number[] }
export const SEEN_PART = 500;
export type ReadMarks = Map<string, { at: number; scanId: string }>;

export async function loadMarks(deps: Deps): Promise<ReadMarks> {
  const out: ReadMarks = new Map();
  for (const { value: p } of await deps.store.list<SeenPart>(K.seenPrefix)) {
    if (!p || !Array.isArray(p.keys)) continue;
    p.keys.forEach((k, i) => {
      const at = p.base + (p.ms?.[i] ?? 0);
      const cur = out.get(k);
      if (Number.isFinite(at) && (!cur || cur.at < at)) out.set(k, { at, scanId: p.scanId });
    });
  }
  return out;
}

/** The row as last read: its own read time, or its read mark's when that is later. */
export function withMark(row: StoredRow, marks: ReadMarks): StoredRow {
  const m = marks.get(row.key);
  if (!m) return row;
  const own = Date.parse(row.scannedAt);
  return Number.isFinite(own) && own >= m.at ? row : { ...row, scannedAt: new Date(m.at).toISOString(), scanId: m.scanId };
}

/** One stored row with its read time as last read. Pass `marks` when reading several. */
export async function readRow(deps: Deps, key: string, marks?: ReadMarks): Promise<StoredRow | undefined> {
  const row = await deps.store.get<StoredRow>(K.row(key));
  return row ? withMark(row, marks ?? await loadMarks(deps)) : undefined;
}

const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v);
/** The same row but for when, and by which scan, it was read. */
export function sameRow(a: StoredRow, b: StoredRow): boolean {
  const bare = (r: StoredRow) => { const { scannedAt: _at, scanId: _id, ...rest } = r; return JSON.stringify(canon(rest)); };
  return bare(a) === bare(b);
}

/** After a finished scan: fold away the read marks of every other scan. Never throws; on a failure the older marks stay. */
async function settleMarks(deps: Deps, scanId: string): Promise<void> {
  try {
    const parts = await deps.store.list<SeenPart>(K.seenPrefix);
    const older = parts.filter((x) => x.value?.scanId !== scanId);
    if (!older.length) return;
    const mine = new Set(parts.filter((x) => x.value?.scanId === scanId).flatMap((x) => x.value.keys ?? []));
    const best: ReadMarks = new Map();
    for (const { value: p } of older) (p?.keys ?? []).forEach((k, i) => {
      const at = p.base + (p.ms?.[i] ?? 0);
      if (!mine.has(k) && Number.isFinite(at) && (best.get(k)?.at ?? -Infinity) < at) best.set(k, { at, scanId: p.scanId });
    });
    for (const [key] of best) {
      const row = await deps.store.get<StoredRow>(K.row(key));
      if (!row) continue;
      const next = withMark(row, best);
      if (next !== row) await deps.store.set(K.row(key), next);
    }
    for (const x of older) await deps.store.del(x.key);
  } catch (e) {
    deps.log('scan: older read marks not folded', { name: (e as { name?: string })?.name ?? 'unknown' });
  }
}

/**
 * D22 (storage reads; measured in test/d22kv.reads.measure.test.ts). Forge meters a read by the size of what it returns,
 * and a read that finds nothing as 1 KB. The D20 hourly run read every stored row to compare it (1.2 KB a change), read
 * them all once more when it finished, and asked for each change's approval snapshot, which almost never exists (1 KB
 * each): about 2 MB an hour on a site of 584 changes. Now the hourly run
 *  - reads all snapshots with one query (they are few) instead of one read per change; a row about to be written is
 *    checked against that change's snapshot as stored right then, so a snapshot stored during the run is not missed;
 *  - compares each new row with a digest (RowSums) instead of the stored row. Only the hourly run writes the digests.
 *    Anything else that writes or removes a row (the live path, Scan now, the freeze's catch-up, the tool, personal
 *    data reporting) first leaves a dirty mark for that change (K.rowDirty); for a marked change, or one with no digest,
 *    the hourly run reads the stored row and compares it as in D20. Marks older than the run are removed after it;
 *  - when one invocation read the whole population, finishes from the rows it holds in memory instead of reading
 *    them all again, and removes the previous scan's read marks without reading them when this scan covers them.
 * The rows, marks and times stored are the same as in D20; only what is read to get there is less.
 */
export interface RowSums { scanId: string; sums: Record<string, string> }
const fnv = (str: string, seed: number): string => {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
};
/** 64 bits over the row but for when, and by which scan, it was read (the same parts sameRow compares). */
export function rowDigest(r: StoredRow): string {
  const { scannedAt: _at, scanId: _id, ...rest } = r;
  const text = JSON.stringify(canon(rest));
  return fnv(text, 0x811c9dc5) + fnv(text, 0x050c5d1f);
}
/** Called before anything but the hourly run writes or removes the stored row of `key`. */
export async function markRowDirty(deps: Deps, key: string): Promise<void> {
  await deps.store.set(K.rowDirty(key), { at: deps.now() });
}
/** What one hourly invocation knows while it classifies (see above). */
export interface Thrift {
  sums: Record<string, string>;
  dirty: Map<string, number>;
  /** null: the one query for all snapshots failed; each change's is then read on its own. */
  snaps: Map<string, StoredSnaps> | null;
  next: Map<string, string>;
  rows: Map<string, StoredRow>;
}
const DIRTY_MARGIN_MS = 60_000;
async function loadThrift(deps: Deps): Promise<Thrift> {
  // One query (keys.ts: digests and dirty marks share the snapshots' prefix). A failed read never stops the run: no
  // digests = every stored row is read to compare (as in D20), and each change's snapshot is read on its own.
  const dirty = new Map<string, number>();
  let sums: Record<string, string> = {};
  let snaps: Map<string, StoredSnaps> | null = new Map();
  try {
    for (const { key, value } of await deps.store.list<any>(K.snap(''))) {
      if (key === K.sums) sums = (value as RowSums)?.sums ?? {};
      else if (key.startsWith(K.rowDirtyPrefix)) dirty.set(key.slice(K.rowDirtyPrefix.length), Number(value?.at) || 0);
      else if (!key.startsWith(K.snapMeta) && value?.snaps) snaps.set(key.slice(K.snap('').length), value as StoredSnaps);
    }
  } catch { sums = {}; dirty.clear(); snaps = null; }
  return { sums, dirty, snaps, next: new Map(), rows: new Map() };
}
/** After a thrifty invocation: store the digests it found (only when they differ) and remove the dirty marks it has
 *  dealt with (a mark set while it ran is kept for the next run). Never throws. */
async function saveThrift(deps: Deps, t: Thrift, scanId: string, t0: number, keys: string[] | null): Promise<boolean> {
  try {
    const merged: Record<string, string> = { ...t.sums };
    for (const [k, d] of t.next) merged[k] = d;
    const sums = keys ? Object.fromEntries(keys.filter((k) => merged[k] !== undefined).map((k) => [k, merged[k]!])) : merged;
    const same = Object.keys(sums).length === Object.keys(t.sums).length && Object.entries(sums).every(([k, d]) => t.sums[k] === d);
    if (!same) await deps.store.set(K.sums, { scanId, sums } satisfies RowSums);
    for (const [k, at] of t.dirty) if (t.next.has(k) && at < t0 - DIRTY_MARGIN_MS) await deps.store.del(K.rowDirty(k));
    return !!keys && keys.every((k) => sums[k] !== undefined);
  } catch (e) {
    deps.log('scan: row digests not stored', { name: (e as { name?: string })?.name ?? 'unknown', code: (e as { code?: string })?.code ?? '' });
    return false;
  }
}

export function countRows(rows: Pick<StoredRow, 'verdict'>[]): Counts {
  const c: Counts = { total: rows.length, ghost: 0, exceptions: 0, noRecord: 0, byVerdict: {} };
  for (const r of rows) {
    c.byVerdict[r.verdict] = (c.byVerdict[r.verdict] ?? 0) + 1;
    if (r.verdict === 'GHOST' || r.verdict === 'GHOST_NO_SNAPSHOT') c.ghost += 1;
    if (EXCEPTION_VERDICTS.includes(r.verdict)) c.exceptions += 1;
    if (r.verdict === 'NO_APPROVAL_RECORD') c.noRecord += 1;
  }
  return c;
}

/** D16 (r4 P0 7, seat 13): a classify that failed was only logged, and nothing checked the stored rows against the scan:
 *  a change with no row dropped out silently, and a row left from an earlier scan passed for a fresh one. A change is
 *  "read" when its stored row was read at or after the start of the last finished scan (by that scan, by the trigger at
 *  an approval, or by the re-read before a freeze). Everything else in the population is unread. */
export interface ReadCheck { total: number; read: number; unread: string[] }
export function readCheck(keys: string[], rows: Pick<StoredRow, 'key' | 'scannedAt'>[], scanStartedAt: string): ReadCheck {
  const since = Date.parse(scanStartedAt);
  const at = new Map(rows.map((r) => [r.key, Date.parse(r.scannedAt)]));
  const unread = [...new Set(keys)].filter((k) => { const t = at.get(k); return t === undefined || !Number.isFinite(t) || !Number.isFinite(since) || t < since; }).sort(compareKeys);
  const total = new Set(keys).size;
  return { total, read: total - unread.length, unread };
}
const SHOWN = 5;
/** The words for unread changes: after a scan, on the page, and when a freeze is refused. total = changes in the
 *  population, n = how many are unread, keys = their keys (the first ones are enough), rows = the stored rows, to say
 *  whether an unread change is missing from the list or shown with an older row. */
export function unreadWords(u: { total: number; n: number; keys: string[] }, rows: Pick<StoredRow, 'key'>[] = []): { scan: string; page: string; freeze: string } {
  const { total, n } = u;
  const shown = u.keys.slice(0, SHOWN);
  const names = `${shown.join(', ')}${n > shown.length ? ` and ${n - shown.length} more` : ''}`;
  const have = new Set(rows.map((r) => r.key));
  const old = u.keys.filter((k) => have.has(k)).length;
  const where = old === 0 ? `${n === 1 ? 'It is' : 'They are'} not in the list or the counts below`
    : old === u.keys.length ? `${n === 1 ? 'Its row is' : 'Their rows are'} shown as last read earlier`
      : 'Some are not in the list or the counts below, and the others are shown as last read earlier';
  return {
    scan: `Scan finished: ${total - n} of ${total} changes read; ${n} could not be read (${names}). Press Scan now to read ${n === 1 ? 'it' : 'them'} again; the hourly re-check also retries.`,
    page: `${n} of the ${total} changes in the population could not be read in the last scan (${names}). ${where}. A Jira admin can press Scan now (the hourly re-check also retries); a freeze is refused until every change is read.`,
    freeze: `${n} change${n === 1 ? '' : 's'} could not be read; Scan now, then freeze. The last scan left no fresh row for ${n === 1 ? 'it' : 'them'} (${names}), so a freeze now would miss ${n === 1 ? 'it or keep its old row' : 'them or keep their old rows'}. Nothing was frozen.`,
  };
}

export function countsLine(c: Counts): string {
  return `${c.total} change${c.total === 1 ? '' : 's'} · ${c.ghost} ghost · ${c.noRecord} no approval record`;
}

async function call(deps: Deps, method: 'GET' | 'POST', path: string, body?: unknown): Promise<HttpResult> {
  let r = await deps.jira(method, path, body);
  if (r.status === 429) {
    await deps.sleep(Math.min(Math.max(r.retryAfter ?? 2, 1), 5) * 1000);
    r = await deps.jira(method, path, body);
  }
  return r;
}

/** Population from the request-type choice (Settings), else change-like request types on the change issue type (D4;
 *  D11: "[System] Change" or "Change"). fresh (D11) = read the catalogue from Jira now: "Scan now" / "Scan again". */
export async function populationIssueTypes(deps: Deps, cfg: ScanConfig, fresh = false): Promise<{ ids: string[]; requestTypeIds?: string[]; failure?: string; nothing?: string }> {
  if (cfg.issueTypeIds && cfg.issueTypeIds.length && !(cfg.changeRequestTypes && cfg.changeRequestTypes.length)) return { ids: cfg.issueTypeIds };
  const cat = await loadCatalog(deps, fresh);
  if (cat.failure) return { ids: [], failure: cat.failure };
  const eff = effectiveChangeTypes(cfg, cat.requestTypes);
  const ids = [...new Set(eff.map((r) => r.issueTypeId))].sort();
  // Both the admin's choice and the default filter by request type (changes with no request type are always kept).
  return { ids, requestTypeIds: eff.map((r) => r.id), ...(ids.length === 0 ? { nothing: noChangeTypesSentence(cat.requestTypes) } : {}) };
}

/** D8 (P0 8): newest-updated first, so a cap drops the changes untouched the longest, never the current quarter. The
 *  admin's scan window is on the updated date: a change approved inside the window was updated inside it too. */
export function buildJql(ids: string[], periodDays: number | null): string {
  const base = `issuetype in (${ids.join(', ')})`;
  return `${base}${periodDays ? ` AND updated >= -${Math.floor(periodDays)}d` : ''} ORDER BY updated DESC, key DESC`;
}

export function entryFrom(issue: any, f: FieldIds): QueueEntry {
  const fields = issue?.fields ?? {};
  const rt = f.requestType ? fields[f.requestType] : undefined;
  const rtId = String(rt?.requestType?.id ?? '');
  const rtName = String(rt?.requestType?.name ?? '');
  const groups = f.approverGroups ? fields[f.approverGroups] : undefined;
  const users = f.approvers ? fields[f.approvers] : undefined;
  const step: QueueEntry[3] = Array.isArray(groups) && groups.length ? 'g' : Array.isArray(users) && users.length ? 'u' : '';
  const e: QueueEntry = [String(issue.key), rtId, rtName, step, rt ? 1 : 0];
  const created = isoTime(fields.created);
  e[5] = created ?? '';
  e[6] = typeof fields.status?.name === 'string' ? fields.status.name : '';
  e[7] = typeof fields.reporter?.accountId === 'string' ? fields.reporter.accountId : '';
  e[8] = isoTime(fields.updated) ?? '';
  while (e.length > 5 && !e[e.length - 1]) e.pop();
  return e;
}

/** Jira time ("2026-11-29T06:04:56.261-0500") or JiraDate {iso8601, epochMillis} → ISO UTC, or undefined. */
export function isoTime(v: unknown): string | undefined {
  if (v && typeof v === 'object') {
    const d = v as { epochMillis?: unknown; iso8601?: unknown };
    if (typeof d.epochMillis === 'number' && Number.isFinite(d.epochMillis)) return new Date(d.epochMillis).toISOString();
    return isoTime(d.iso8601);
  }
  if (typeof v !== 'string' || !v) return undefined;
  const t = Date.parse(v.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

async function readChangelog(deps: Deps, key: string): Promise<ChangelogEntry[] | undefined> {
  const all: any[] = [];
  for (let startAt = 0, pages = 0; pages < 20; pages++) {
    const r = await call(deps, 'GET', `/rest/api/3/issue/${encodeURIComponent(key)}/changelog?startAt=${startAt}&maxResults=100`);
    if (r.status !== 200 || !Array.isArray(r.body?.values)) return undefined; // essential → core says NOT_MEASURED
    all.push(...r.body.values);
    if (r.body.isLast !== false || r.body.values.length === 0) break;
    startAt += r.body.values.length;
  }
  return toChangelog(all);
}

/** One change, end to end. Also used by the trigger (fast path) and the MCP tool when no row is stored.
 *  seen (D20, the hourly run only): when the new row is the stored row but for its read time, the row is not written;
 *  seen(key, read time) is called instead, and the caller stores that as a read mark. */
export async function classifyKey(deps: Deps, entry: QueueEntry | string, cfg: ScanConfig, scanId?: string, seen?: (key: string, at: number) => void, thrift?: Thrift, opts: { noRowYet?: boolean } = {}): Promise<StoredRow> {
  let e: QueueEntry;
  if (typeof entry === 'string') {
    const f = await discoverFields(deps);
    const r = await call(deps, 'GET', `/rest/api/3/issue/${encodeURIComponent(entry)}?fields=${SEARCH_FIELDS(f).join(',')}`);
    e = r.status === 200 ? entryFrom({ ...r.body, key: entry }, f) : [entry, '', '', '', 0];
  } else e = entry;
  const [key, rtId, rtName, step, rtPresent, created, status, reporter] = e;

  const a = await call(deps, 'GET', `/rest/servicedeskapi/request/${encodeURIComponent(key)}/approval?start=0&limit=50`);
  const approvals = toApprovalsRead(a.status, a.body, 'asApp');
  const needsChangelog = approvals.kind === 'ok' && approvals.steps.some((s) => s.finalDecision === 'approved');
  const changelog = needsChangelog ? await readChangelog(deps, key) : [];
  const stepType: StepType | undefined = step === 'g' ? 'group' : step === 'u' ? 'user' : undefined;
  const build = (snaps: Snapshot[]): StoredRow => {
    const snapshot = pickSnapshot(snaps, changelog);
    const row = classifyChange({
      key, approvals, changelog, snapshot, stepType,
      requestType: { present: rtPresent === 1 || approvals.kind === 'ok', ...(rtId ? { id: rtId } : {}), ...(rtName ? { name: rtName } : {}) },
      standardChangeRequestTypes: cfg.standardRequestTypes,
      ...(status ? { currentStatus: status } : {}), ...(reporter ? { reporter } : {}),
    });
    const stored: StoredRow = {
      ...row, label: VERDICT_LABEL[row.verdict], scannedAt: new Date(deps.now()).toISOString(), snapshotUsed: row.voteSource === 'snapshot' || row.evidence.views.includes('snapshot'),
    };
    if (rtName) stored.requestTypeName = rtName;
    if (scanId) stored.scanId = scanId;
    // D7: the date the period picker uses. Only a decided step has a completedDate; the row's own step first.
    if (approvals.kind === 'ok') {
      const decided = approvals.steps.filter((x) => x.finalDecision !== 'pending' && x.completedDate);
      const own = decided.find((x) => x.id === row.evidence.approvalStepId) ?? decided[decided.length - 1];
      const done = own ? isoTime(own.completedDate) : undefined;
      if (done) stored.completedAt = done;
    }
    if (created) stored.createdAt = created;
    const votes = approverVotes(approvals, snapshot);
    if (votes.length) stored.approvers = votes;
    return stored;
  };
  const snapsOf = (v: StoredSnaps | undefined): Snapshot[] => (v ? Object.values(v.snaps) : []);
  // D22: the hourly run takes the snapshot from its one query, unless something else touched this change since (a dirty
  // mark: most often the trigger, which stores snapshots) or that query failed; then it reads it here, as before D22.
  const fresh = !thrift?.snaps || thrift.dirty.has(key);
  // (Awaited either way, so the row's read time is taken at the same step as when every change's snapshot was read here.)
  const held = fresh ? await deps.store.get<StoredSnaps>(K.snap(key)) : await Promise.resolve(thrift!.snaps!.get(key));
  let stored = build(snapsOf(held));
  if (approvals.kind === 'error') deps.log('scan: approvals read not ok', { key, status: approvals.status, reason: stored.reason });
  if (seen && thrift) {
    // D22: compare with the digest; read the stored row only when there is no digest to trust.
    let d = rowDigest(stored);
    if (!thrift.dirty.has(key) && thrift.sums[key] === d) { thrift.next.set(key, d); thrift.rows.set(key, stored); seen(key, Date.parse(stored.scannedAt)); return stored; }
    const prev = await deps.store.get<StoredRow>(K.row(key));
    if (prev && sameRow(prev, stored)) { thrift.next.set(key, d); thrift.rows.set(key, stored); seen(key, Date.parse(stored.scannedAt)); return stored; }
    // About to write: the change's snapshot as stored now (the trigger may have stored one since the run began).
    const now = fresh ? held : await deps.store.get<StoredSnaps>(K.snap(key));
    if (!fresh && JSON.stringify(now ?? null) !== JSON.stringify(held ?? null)) {
      stored = build(snapsOf(now)); d = rowDigest(stored);
      if (prev && sameRow(prev, stored)) { thrift.next.set(key, d); thrift.rows.set(key, stored); seen(key, Date.parse(stored.scannedAt)); return stored; }
    }
    await deps.store.set(K.row(key), stored);
    thrift.next.set(key, d); thrift.rows.set(key, stored);
    return stored;
  }
  if (seen) {
    const prev = await deps.store.get<StoredRow>(K.row(key));
    if (prev && sameRow(prev, stored)) { seen(key, Date.parse(stored.scannedAt)); return stored; }
  }
  // D22: the hourly run's digest of this row is no longer to be trusted (not needed when no row was stored: the tool).
  if (!seen && !opts.noRowYet) await markRowDirty(deps, key);
  await deps.store.set(K.row(key), stored);
  return stored;
}

/** D18: `quiet` = not a new approval: the list behind an earlier pulse is now complete (the population had changed and
 *  was scanned again). The page reloads its rows and opens nothing. `after` = the seq of the pulse it completes, so a
 *  page that polled only once between the two still opens the boards. */
export interface LivePulse { seq: number; at: string; key: string; verdict: VerdictClass; credited: string | null; admitted: boolean; quiet?: boolean; after?: number }

/** Which trigger outcomes start a live classify (D6, P0 1). A stored snapshot always does: it is an approval decided
 *  seconds ago on a request with an Approvals field, and classifyLive decides whether that change is in the population.
 *  D18: also with no scan yet, or after a scan that found no population (a judge's first run: the request type is made
 *  after the app was first opened). A status change whose payload carried no approvals (customFieldsStatus OMITTED,
 *  hound C) does too, but only on an issue type of the last scan or, D18, on a work type that carries the default
 *  population by its name ("Change", "Service request with approvals"), so ordinary status changes elsewhere on the
 *  site cost nothing. */
export function shouldClassifyLive(outcome: string, event: any, state: Pick<ScanState, 'issueTypeIds'> | undefined | null): boolean {
  if (outcome === 'stored') return true;
  if (outcome !== 'no_approvals_in_payload') return false;
  const t = event?.issue?.fields?.issuetype;
  const known = state?.issueTypeIds ?? [];
  if (t?.id === undefined || t?.id === null) return known.length > 0;
  if (known.includes(String(t.id))) return true;
  const name = typeof t.name === 'string' ? t.name : '';
  return isChangeIssueType({ name }) || isApprovalIssueType({ name });
}

/** D18: the gate with the admin's own choice in it. When request types are ticked in Settings, a status change with no
 *  approvals in its payload also goes on if a ticked request type sits on that issue type. Storage reads only (the
 *  setting, then the cached catalogue), and only for an event the pure gate turned down. Never a Jira call. */
export async function liveGate(deps: Deps, outcome: string, event: any, state: Pick<ScanState, 'issueTypeIds'> | undefined | null): Promise<boolean> {
  if (shouldClassifyLive(outcome, event, state)) return true;
  const id = event?.issue?.fields?.issuetype?.id;
  if (outcome !== 'no_approvals_in_payload' || id === undefined || id === null) return false;
  const chosen = (await deps.store.get<ScanConfig>(K.config))?.changeRequestTypes ?? [];
  if (!chosen.length) return false;
  const cat = await deps.store.get<Catalog>(K.catalog);
  return !!cat?.requestTypes.some((r) => chosen.includes(r.id) && r.issueTypeId === String(id));
}

/** D18: how often the live path may read the request-type catalogue from Jira. A request type the cached catalogue
 *  does not hold is asked about once per window; all of them together at most LIVE_FRESH_MAX times per window. One
 *  read is 2 calls plus one per service space. */
export const LIVE_FRESH_WINDOW_MS = 10 * 60_000;
export const LIVE_FRESH_MAX = 6;
/** What the trigger leaves for the scan when the population changed (the page or the hourly run goes on with it). */
export const LIVE_SCAN_BUDGET_MS = 12_000;

async function mayReadCatalog(deps: Deps, requestTypeId: string): Promise<boolean> {
  const now = deps.now();
  const st = (await deps.store.get<{ asked: Record<string, number>; reads: number[] }>(K.liveAsk)) ?? { asked: {}, reads: [] };
  const asked = Object.fromEntries(Object.entries(st.asked ?? {}).filter(([, at]) => now - at < LIVE_FRESH_WINDOW_MS));
  const reads = (st.reads ?? []).filter((at) => now - at < LIVE_FRESH_WINDOW_MS);
  if (asked[requestTypeId] !== undefined || reads.length >= LIVE_FRESH_MAX) return false;
  asked[requestTypeId] = now; reads.push(now);
  await deps.store.set(K.liveAsk, { asked: Object.fromEntries(Object.entries(asked).slice(-50)), reads });
  return true;
}

/** D18: the population as it is now, for one change the last scan's lists do not cover. The rule is the scan's own
 *  (populationIssueTypes: the admin's ticked request types, else the default). The catalogue comes from the cache when
 *  it already holds this change's request type; otherwise it is read from Jira, within the bound above. */
async function populationNow(deps: Deps, cfg: ScanConfig, requestTypeId: string) {
  if (cfg.issueTypeIds && cfg.issueTypeIds.length && !(cfg.changeRequestTypes && cfg.changeRequestTypes.length)) return populationIssueTypes(deps, cfg);
  const cached = await deps.store.get<Catalog>(K.catalog);
  const held = !!requestTypeId && !!cached?.requestTypes?.some((r) => r.id === requestTypeId);
  const fresh = !held && !!requestTypeId && await mayReadCatalog(deps, requestTypeId);
  return populationIssueTypes(deps, cfg, fresh);
}

/**
 * D6 (P0 1, seat 12 "land on your own name"): classify one change at the approval moment and admit it to the population
 * ledger, so the page shows the new row without waiting for the hourly run. Writes health:live, which the open page polls.
 *
 * D18 (found on the Free site, 2026-12-02: SC-1, raised in a request type made after the last scan, was not listed for
 * 90 s). Membership used to be the last scan's stored lists: its issue types, its request types. A request type that did
 * not exist at that scan was "another request type", and with no scan (or a scan that found no population) the live
 * path never ran. Now the last scan's lists are only the cheap path. A change they do not cover is checked against the
 * population as it is now (populationNow). If it is in: the row is classified and the pulse written at once, and
 * because the population itself has changed, a scan of it is started here (same code as "Scan now"), so the ledger,
 * the counts and what a freeze would hash all describe the new population. A second, quiet pulse says when the list is
 * complete. Cost: nothing extra for a change the last scan covers; else one storage read, at most one catalogue read
 * per unknown request type (bounded above), and one scan per change of the population.
 */
export async function classifyLive(deps: Deps, key: string, opts: { scanBudgetMs?: number } = {}): Promise<{ row?: StoredRow; admitted: boolean; reason: string }> {
  const state = await deps.store.get<ScanState>(K.scanState);
  const cfg = await getConfig(deps);
  const f = await discoverFields(deps);
  const r = await call(deps, 'GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${[...SEARCH_FIELDS(f), 'issuetype', 'created'].join(',')}`);
  if (r.status !== 200) return { admitted: false, reason: 'issue_not_read' };
  const fields = r.body?.fields ?? {};
  const issueType = String(fields.issuetype?.id ?? '');
  const e = entryFrom({ ...r.body, key }, f);
  const inLists = (ids: string[], rts: string[] | undefined) => (!ids.includes(issueType) ? 'not_a_change_type' : rts && e[1] && !rts.includes(e[1]) ? 'other_request_type' : 'ok');
  // The cheap path: the last scan's own lists cover this change.
  let changed = false;
  if (!state || !state.issueTypeIds?.length || inLists(state.issueTypeIds, state.requestTypeIds) !== 'ok') {
    const pop = await populationNow(deps, cfg, e[1]);
    const now = pop.failure ? 'population_not_read' : inLists(pop.ids, pop.requestTypeIds);
    if (now !== 'ok') return { admitted: false, reason: now };
    changed = true;
  }
  // D8: the scan window is on the updated date, and this change was just updated, so it is always inside it.
  const row = await classifyKey(deps, e, cfg, state?.id);
  const admit = async (): Promise<boolean> => {
    const ledger = await deps.store.get<{ scanId: string; at: string; keys: string[] }>(K.ledger);
    if (!ledger) return false;
    if (ledger.keys.includes(key)) return true;
    if (ledger.keys.length >= cfg.maxIssues) return false;
    ledger.keys.push(key);
    await deps.store.set(K.ledger, ledger);
    return true;
  };
  const beat = async (admitted: boolean, quietAfter?: number): Promise<number> => {
    const prev = await deps.store.get<LivePulse>(K.live);
    const seq = (prev?.seq ?? 0) + 1;
    await deps.store.set(K.live, { seq, at: new Date(deps.now()).toISOString(), key, verdict: row.verdict, credited: row.credited?.displayName ?? null, admitted, ...(quietAfter !== undefined ? { quiet: true, after: quietAfter } : {}) } satisfies LivePulse);
    return seq;
  };
  if (!changed) {
    const admitted = await admit();
    await beat(admitted);
    deps.log('live: classified at approval time', { key, verdict: row.verdict, admitted });
    return { row, admitted, reason: 'ok' };
  }
  // The population is not the one the last scan read. Pulse first (the open page opens the boards from the row), then
  // scan the population as it is now. A scan already under way is carried on, not replaced; then one more try.
  const loud = await beat(false);
  deps.log('live: classified at approval time; the population changed since the last scan, scanning it', { key, verdict: row.verdict });
  const t0 = deps.now();
  const budget = opts.scanBudgetMs ?? LIVE_SCAN_BUDGET_MS;
  let p: ScanProgress | undefined;
  for (let i = 0; i < 2; i++) {
    p = await runScan(deps, { budgetMs: Math.max(0, budget - (deps.now() - t0)), force: true, freshCatalog: false });
    const s = await deps.store.get<ScanState>(K.scanState);
    if (p.phase !== 'done' || (s && inLists(s.issueTypeIds ?? [], s.requestTypeIds) === 'ok')) break;
  }
  const s = await deps.store.get<ScanState>(K.scanState);
  const scanned = !!p && p.phase === 'done' && !!s && inLists(s.issueTypeIds ?? [], s.requestTypeIds) === 'ok';
  // Jira's search index can be seconds behind a new request: the scan may not have found it yet. It is in the population.
  const admitted = scanned ? await admit() : false;
  if (scanned) await beat(admitted, loud);
  deps.log('live: scan after a population change', { key, phase: p?.phase ?? 'none', admitted });
  return { row, admitted, reason: 'ok' };
}

export async function getConfig(deps: Deps): Promise<ScanConfig> {
  return { ...DEFAULT_CONFIG, ...((await deps.store.get<ScanConfig>(K.config)) ?? {}) };
}

export interface ScanProgress { scanId: string; phase: ScanState['phase']; done: number; total: number; sentence: string; busy?: boolean }

function progressOf(s: ScanState, busy = false): ScanProgress {
  const total = queuedOf(s);
  const sentence = s.phase === 'failed' ? (s.failure ?? 'The scan could not read the population of changes.')
    : s.phase === 'done' ? (s.unread ? unreadWords({ total, n: s.unread, keys: s.unreadKeys ?? [] }).scan : `Scan finished: ${total} changes classified.`)
    : s.phase === 'search' ? `Finding changes… ${total} so far.` : `Classifying… ${s.cursor} of ${total}.`;
  return { scanId: s.id, phase: s.phase, done: s.cursor, total, sentence, ...(busy ? { busy } : {}) };
}

/**
 * Advance the scan until budgetMs runs out. force = start a new scan even if the last one is fresh.
 * Called by the hourly scheduled trigger (re-check of every row), by the page's "Scan now" and, D18, by the live path
 * when an approval lands in a population the last scan did not read (classifyLive).
 *
 * thrifty (D20) = how the hourly run calls it: one long invocation that most often finds nothing changed. It reads
 * Jira exactly as before and stores less:
 *  - a row that is the same but for its read time is not written; a read mark is (see SeenPart);
 *  - the queue and the cursor stay in memory and are stored when the invocation stops before the scan is finished
 *    (out of budget), so the next invocation goes on from there, as before. An invocation that finishes the scan never
 *    stores the queue. One that dies without stopping leaves the state as last stored: the same scan starts over from
 *    there once the lease runs out (rows already written stay; reads are repeated, nothing is lost);
 *  - the lease is renewed every BEAT_MS, not after every batch; a second scan is refused while it holds, as before;
 *  - the ledger is written only when its list of keys differs.
 * Without thrifty ("Scan now", the live path) every step is stored as it was before D20.
 */
export async function runScan(deps: Deps, opts: { budgetMs: number; force?: boolean; freshCatalog?: boolean; thrifty?: boolean }): Promise<ScanProgress> {
  const t0 = deps.now();
  const cfg = await getConfig(deps);
  let s = await deps.store.get<ScanState>(K.scanState);
  if (s && s.phase !== 'done' && s.phase !== 'failed' && (s.leaseUntil ?? 0) > t0) return progressOf(s, true);
  const stale = !s || ((s.phase === 'done' || s.phase === 'failed') && (opts.force || t0 - Date.parse(s.finishedAt ?? s.startedAt) > RESCAN_AFTER_MS));
  // D22: the scan before this one, as far as the hourly run needs it (its id and the read marks it stored).
  const prev = s ? { id: s.id, seenParts: s.seenParts, sumsOk: s.sumsOk === true, cleanQueue: s.phase === 'done' && s.queueParts === 0 && !s.queue } : undefined;
  if (stale) {
    const f = await discoverFields(deps);
    // D18: the live path has just resolved the population itself and passes freshCatalog false, so one event reads the catalogue once.
    const pop = await populationIssueTypes(deps, cfg, opts.freshCatalog ?? !!opts.force);
    s = { id: `s${t0}`, startedAt: new Date(t0).toISOString(), phase: 'search', jql: '', issueTypeIds: pop.ids, queued: 0, queueParts: 0, cursor: 0, windowDays: cfg.periodDays ?? null };
    // D22: a scan the hourly run finished left no queue values; only after any other scan is the list read to remove them.
    if (!(opts.thrifty && prev?.cleanQueue)) await dropQueues(deps, s.id);
    if (pop.requestTypeIds) s.requestTypeIds = pop.requestTypeIds;
    if (pop.failure || f.failed || pop.ids.length === 0 || !f.approvals) {
      s.phase = 'failed';
      // A read that failed is a failure. A site with nothing to read yet (fresh install, no service space) is setup.
      if (pop.failure) s.failure = pop.failure;
      else if (f.failed) s.failure = "The app can't read this site's fields right now, so it can't find the approval record. The schedule retries.";
      else { s.setup = !f.approvals ? 'no_approvals_field' : 'no_change_types'; s.failure = s.setup === 'no_change_types' && pop.nothing ? pop.nothing : SETUP_COPY[s.setup]; }
      s.finishedAt = new Date(deps.now()).toISOString();
      await deps.store.set(K.scanState, s);
      return progressOf(s);
    }
    s.jql = buildJql(pop.ids, cfg.periodDays);
  }
  if (!s || s.phase === 'done' || s.phase === 'failed') return progressOf(s!);

  const thrifty = !!opts.thrifty;
  const lease = async () => { s!.leaseUntil = deps.now() + LEASE_MS; await deps.store.set(K.scanState, s); };
  // thrifty: `kept` is the state as it is in storage (it matches the stored queue); only its lease is renewed.
  let kept: ScanState = s;
  let keptAt = 0;
  const beat = async () => {
    if (deps.now() - keptAt < BEAT_MS) return;
    kept = { ...kept, leaseUntil: deps.now() + LEASE_MS };
    await deps.store.set(K.scanState, kept);
    keptAt = deps.now();
  };
  const unchanged: [string, number][] = [];
  const seen = thrifty ? (key: string, at: number) => { unchanged.push([key, at]); } : undefined;
  const thrift = thrifty ? await loadThrift(deps) : undefined;
  let failedHere = 0;
  /** Store the read marks gathered since the state was last stored. A part that is refused is logged; its changes then
   *  have no fresh row and no mark, and the scan reports them as not read. */
  let marksRefused = false;
  const storeMarks = async (from: number) => {
    for (let i = 0; i < unchanged.length; i += SEEN_PART) {
      const part = unchanged.slice(i, i + SEEN_PART);
      const base = part[0]![1];
      const at = K.seen(s!.id, from + i);
      await deps.store.set(at, { scanId: s!.id, base, keys: part.map((p) => p[0]), ms: part.map((p) => p[1] - base) } satisfies SeenPart)
        .then(() => { s!.seenParts = [...(s!.seenParts ?? []), at]; })
        .catch((e) => { marksRefused = true; deps.log('scan: read marks not stored', { marks: part.length, name: (e as { name?: string })?.name ?? 'unknown' }); });
    }
    unchanged.length = 0;
  };
  let queue = await loadQueue(deps, s);
  // D12: a write the storage refuses ends this scan with a sentence and removes what it had written; the rows and the
  // ledger of the last finished scan are not touched.
  const refused = async (e: unknown): Promise<ScanProgress> => {
    deps.log('scan: storage refused the queue', { queued: queue.length, name: (e as { name?: string })?.name ?? 'unknown' });
    await dropQueues(deps, s!.id, true).catch(() => undefined);
    s!.phase = 'failed'; s!.failure = QUEUE_REFUSED(queue.length); s!.finishedAt = new Date(deps.now()).toISOString();
    s!.queued = 0; s!.queueParts = 0; s!.cursor = 0; delete s!.queue; delete s!.nextPageToken; delete s!.leaseUntil; delete s!.truncated; delete s!.readFrom;
    await deps.store.set(K.scanState, s);
    return progressOf(s!);
  };
  // A state an older build left mid-scan holds its queue inside: move it to its own values before going on.
  if (s.queue) { try { await saveQueue(deps, s, queue); } catch (e) { return refused(e); } }
  try { await lease(); } catch (e) { return refused(e); }
  kept = JSON.parse(JSON.stringify(s)) as ScanState; keptAt = deps.now();
  const f = await discoverFields(deps);
  const left = () => opts.budgetMs - (deps.now() - t0);
  let classifyFrom = -1;

  while (s.phase === 'search' && left() > 3000) {
    const body: Record<string, unknown> = { jql: s.jql, fields: SEARCH_FIELDS(f), maxResults: 100 };
    if (s.nextPageToken) body.nextPageToken = s.nextPageToken;
    const r = await call(deps, 'POST', '/rest/api/3/search/jql', body);
    if (r.status !== 200) {
      s.phase = 'failed';
      s.failure = r.status === 400 ? 'The population search was rejected by Jira, so the population of changes is unknown.' : 'Not measured this time: Jira did not return the population. The schedule retries.';
      s.finishedAt = new Date(deps.now()).toISOString();
      deps.log('scan: search failed', { status: r.status });
      break;
    }
    const keep = s.requestTypeIds ? new Set(s.requestTypeIds) : null;
    // D8: an issue updated during the scan moves to the front of an updated-DESC search, so a later page can repeat a key.
    const seen = new Set(queue.map((q) => q[0]));
    for (const issue of r.body?.issues ?? []) {
      const e = entryFrom(issue, f);
      if (seen.has(e[0])) continue;
      if (keep && e[1] && !keep.has(e[1])) { s.excludedOtherType = (s.excludedOtherType ?? 0) + 1; continue; } // another request type on the same issue type (e.g. laptop ops)
      seen.add(e[0]);
      queue.push(e);
    }
    const more = !!r.body?.nextPageToken && r.body?.isLast !== true;
    if (queue.length > cfg.maxIssues || (queue.length === cfg.maxIssues && more)) {
      queue = queue.slice(0, cfg.maxIssues); s.truncated = true;
      // The last kept change is the oldest-updated one read: everything updated at or after it is in the population.
      const last = queue[queue.length - 1];
      if (last && last[8]) s.readFrom = last[8];
    }
    if (!more || s.truncated) { delete s.nextPageToken; s.phase = 'classify'; }
    else s.nextPageToken = String(r.body.nextPageToken);
    try { if (thrifty) await beat(); else { await saveQueue(deps, s, queue); await lease(); } } catch (e) { return refused(e); }
  }

  while (s.phase === 'classify' && left() > 4000) {
    if (classifyFrom < 0) classifyFrom = s.cursor;
    const batch = queue.slice(s.cursor, s.cursor + CONCURRENCY);
    if (batch.length === 0) { s.phase = 'done'; break; }
    await Promise.all(batch.map((e) => classifyKey(deps, e, cfg, s!.id, seen, thrift).catch(() => {
      // D16 (r4 P0 7): counted, not only logged. What the scan could not read is worked out again from the rows when it finishes.
      s!.failed = (s!.failed ?? 0) + 1; failedHere += 1;
      deps.log('scan: classify failed', { key: e[0], failed: s!.failed });
    })));
    s.cursor += batch.length;
    if (s.cursor >= queue.length) s.phase = 'done';
    if (thrifty) await beat(); else await lease();
  }

  if (thrifty) {
    // Stopping before the end: the queue goes to storage now, so the next invocation goes on from this cursor.
    if (s.phase === 'search' || s.phase === 'classify') { try { await saveQueue(deps, s, queue); } catch (e) { return refused(e); } }
    else {
      // Finished (or the search failed): the count is kept, the queue itself is not needed again.
      s.queued = queue.length;
      if (s.queueParts) { await dropQueues(deps, s.id, true).catch(() => undefined); s.queueParts = 0; }
    }
    await storeMarks(kept.cursor);
  }
  // D22: did this invocation read the whole population itself? Then it finishes from what it holds.
  const whole = !!thrift && s.phase === 'done' && classifyFrom === 0 && failedHere === 0 && !marksRefused && queue.every((e) => thrift.rows.has(e[0]));
  const sumsOk = thrift ? await saveThrift(deps, thrift, s.id, t0, s.phase === 'done' ? queue.map((e) => e[0]) : null) : false;
  if (s.phase === 'done') {
    if (sumsOk) s.sumsOk = true; else delete s.sumsOk;
    // The previous scan's read marks are all superseded when its whole population (its digests) was read again now.
    const covers = whole && !!prev && prev.id !== s.id && prev.seenParts !== undefined && prev.sumsOk
      && Object.keys(thrift!.sums).every((k) => thrift!.rows.has(k));
    await finish(deps, s, queue, thrifty, cfg, whole ? [...thrift!.rows.values()] : undefined, covers ? prev!.seenParts : undefined);
  }
  delete s.leaseUntil;
  await deps.store.set(K.scanState, s);
  return progressOf(s);
}

/** rows (D22): the rows of the whole population as this invocation read them; without it they are read from storage.
 *  dropParts (D22): the previous scan's read marks, all covered by this scan, removed without being read. */
async function finish(deps: Deps, s: ScanState, queue: QueueEntry[], thrifty = false, cfg?: ScanConfig, held?: StoredRow[], dropParts?: string[]): Promise<void> {
  s.finishedAt = new Date(deps.now()).toISOString();
  const keys = queue.map((e) => e[0]);
  // D20: the hourly run leaves a ledger whose list of keys is the same (same keys, same order) as it is; its scanId and
  // time then name the scan that last changed the list. Nothing reads those two.
  const had = thrifty ? await deps.store.get<{ keys: string[] }>(K.ledger) : undefined;
  const sameList = !!had && Array.isArray(had.keys) && had.keys.length === keys.length && had.keys.every((k, i) => k === keys[i]);
  if (!sameList) await deps.store.set(K.ledger, { scanId: s.id, at: s.finishedAt, keys });
  const rows = held ?? await loadRows(deps, keys);
  // D16 (r4 P0 7): reconcile the rows with this scan's own list. A change whose classify failed has no row, or the row an
  // earlier scan left; both are unread, said on the page and refused by the freeze.
  const rc = readCheck(keys, rows, s.startedAt);
  if (rc.unread.length) { s.unread = rc.unread.length; s.unreadKeys = rc.unread.slice(0, 20); deps.log('scan: finished with unread changes', { total: rc.total, read: rc.read, unread: rc.unread.length, thrown: s.failed ?? 0 }); }
  else { delete s.unread; delete s.unreadKeys; }
  const health: Health = {
    build: APP_BUILD,
    mode: 'trigger snapshot + asApp re-read (scheduled hourly)',
    lastScan: {
      id: s.id, startedAt: s.startedAt, finishedAt: s.finishedAt, total: keys.length, counts: countRows(rows), jql: s.jql, truncated: !!s.truncated,
      maxIssues: (cfg ?? await getConfig(deps)).maxIssues, excludedOtherType: s.excludedOtherType ?? 0, ...(s.requestTypeIds ? { requestTypeIds: s.requestTypeIds } : {}),
      ...(s.readFrom ? { readFrom: s.readFrom } : {}), windowDays: s.windowDays ?? null, issueTypeIds: s.issueTypeIds, order: 'updated-desc',
      rowsRead: rc.read, unread: rc.unread.length, unreadKeys: rc.unread.slice(0, 20),
    },
  };
  await deps.store.set(K.health, health);
  if (dropParts) {
    for (const k of dropParts) if (!k.startsWith(K.seen(s.id, 0).replace(/0$/, ''))) await deps.store.del(k).catch(() => undefined);
  } else await settleMarks(deps, s.id);
}

/** D11 (fresh-site test, deviation 7): a freeze is made from stored rows, so a change created or updated after the last
 *  scan would be missing or out of date while the freeze still said "complete". Before a freeze the app asks Jira for
 *  the newest-updated changes of the population (one search, the scan's own issue types and request types) and re-reads
 *  every one whose stored row is older than its last update. Up to CATCH_UP_MAX; beyond that the freeze is refused
 *  with "Scan now first". createdBeforeMs = the period end: a change created after it cannot be in the period. */
export const CATCH_UP_MAX = 20;
const CATCH_UP_PAGE = 100;
export type CatchUp =
  | { ok: true; reread: string[] }
  | { ok: false; reason: 'search_failed' | 'too_many' | 'population_full' | 'read_failed'; newer: number; more: boolean; example: string };

export async function catchUp(deps: Deps, last: NonNullable<Health['lastScan']>, issueTypeIds: string[], createdBeforeMs?: number): Promise<CatchUp> {
  const none = { newer: 0, more: false, example: '' };
  if (!issueTypeIds.length) return { ok: false, reason: 'search_failed', ...none };
  const f = await discoverFields(deps);
  const cfg = await getConfig(deps);
  const r = await call(deps, 'POST', '/rest/api/3/search/jql', { jql: buildJql(issueTypeIds, null), fields: SEARCH_FIELDS(f), maxResults: CATCH_UP_PAGE });
  if (r.status !== 200 || !Array.isArray(r.body?.issues)) { deps.log('freeze: newer-changes search failed', { status: r.status }); return { ok: false, reason: 'search_failed', ...none }; }
  const since = Date.parse(last.startedAt);
  const keep = last.requestTypeIds ? new Set(last.requestTypeIds) : null;
  const ledger = (await deps.store.get<{ scanId: string; at: string; keys: string[] }>(K.ledger)) ?? { scanId: last.id, at: last.finishedAt, keys: [] };
  const inLedger = new Set(ledger.keys);
  const stale: QueueEntry[] = [];
  const marks = await loadMarks(deps);
  let reachedScan = false;
  for (const issue of r.body.issues) {
    const e = entryFrom(issue, f);
    const upd = e[8] ? Date.parse(e[8]) : NaN;
    // Newest-updated first: the first change not updated after the scan started ends the list.
    if (!Number.isFinite(upd) || upd <= since) { reachedScan = true; break; }
    if (keep && e[1] && !keep.has(e[1])) continue;
    if (createdBeforeMs !== undefined && e[5] && Date.parse(e[5]) >= createdBeforeMs) continue;
    const row = await readRow(deps, e[0], marks);
    // Already read after its last update (by the scan itself, or by the trigger at the approval moment).
    if (row && inLedger.has(e[0]) && Date.parse(row.scannedAt) >= upd) continue;
    stale.push(e);
  }
  const more = !reachedScan && r.body.issues.length >= CATCH_UP_PAGE;
  const facts = { newer: stale.length, more, example: stale[0]?.[0] ?? '' };
  if (more || stale.length > CATCH_UP_MAX) return { ok: false, reason: 'too_many', ...facts };
  if (stale.length === 0) return { ok: true, reread: [] };
  const add = stale.map((e) => e[0]).filter((k) => !inLedger.has(k));
  if (ledger.keys.length + add.length > cfg.maxIssues) return { ok: false, reason: 'population_full', ...facts };
  for (let i = 0; i < stale.length; i += CONCURRENCY) {
    const done = await Promise.all(stale.slice(i, i + CONCURRENCY).map((e) => classifyKey(deps, e, cfg, last.id).then(() => true, () => false)));
    if (done.includes(false)) return { ok: false, reason: 'read_failed', ...facts };
  }
  if (add.length) { ledger.keys.push(...add); await deps.store.set(K.ledger, ledger); }
  deps.log('freeze: re-read changes newer than the last scan', { reread: stale.length, admitted: add.length });
  return { ok: true, reread: stale.map((e) => e[0]) };
}

export async function loadRows(deps: Deps, keys?: string[]): Promise<StoredRow[]> {
  const all = await deps.store.list<StoredRow>(K.rowPrefix);
  // D20: each row with its read time as last read (a row the hourly run found unchanged has a read mark, not a new copy).
  const marks = await loadMarks(deps);
  const rows = all.map((x) => (marks.size ? withMark(x.value, marks) : x.value));
  if (!keys) return rows;
  const want = new Set(keys);
  return rows.filter((r) => want.has(r.key));
}
