// Population scan + scheduled re-check (PLAN §4 rows JQL / scheduledTrigger; §9.5). Resumable: state lives in KVS, every
// invocation works until its time budget and stops cleanly. Each change: asApp approvals read + changelog, merged with the
// trigger snapshot, classified by the pure core, stored as one row. A lost trigger never leaves a green row: every row is
// re-read on every scan.
import type { Deps, HttpResult } from './ports.ts';
import { APP_BUILD } from './ports.ts';
import { K } from './keys.ts';
import { discoverFields, type FieldIds } from './fields.ts';
import { snapshotsFor, type TriggerHealth } from './snapshot.ts';
import { effectiveChangeTypes, loadCatalog, noChangeTypesSentence } from './settings.ts';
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
const RESCAN_AFTER_MS = 55 * 60_000;
const CONCURRENCY = 5;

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

/** One change, end to end. Also used by the trigger (fast path) and the MCP tool when no row is stored. */
export async function classifyKey(deps: Deps, entry: QueueEntry | string, cfg: ScanConfig, scanId?: string): Promise<StoredRow> {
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
  const snaps = await snapshotsFor(deps, key);
  const snapshot = pickSnapshot(snaps, changelog);
  const stepType: StepType | undefined = step === 'g' ? 'group' : step === 'u' ? 'user' : undefined;
  const row = classifyChange({
    key, approvals, changelog, snapshot, stepType,
    requestType: { present: rtPresent === 1 || approvals.kind === 'ok', ...(rtId ? { id: rtId } : {}), ...(rtName ? { name: rtName } : {}) },
    standardChangeRequestTypes: cfg.standardRequestTypes,
    ...(status ? { currentStatus: status } : {}), ...(reporter ? { reporter } : {}),
  });
  if (approvals.kind === 'error') deps.log('scan: approvals read not ok', { key, status: approvals.status, reason: row.reason });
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
  await deps.store.set(K.row(key), stored);
  return stored;
}

export interface LivePulse { seq: number; at: string; key: string; verdict: VerdictClass; credited: string | null; admitted: boolean }

/** Which trigger outcomes start a live classify (D6, P0 1). A stored snapshot always does. A status change whose payload
 *  carried no approvals (customFieldsStatus OMITTED, hound C) does too, but only on a population issue type when the
 *  payload names one, so ordinary status changes elsewhere on the site cost nothing. */
export function shouldClassifyLive(outcome: string, event: any, state: Pick<ScanState, 'issueTypeIds'> | undefined): boolean {
  if (!state || !state.issueTypeIds?.length) return false;
  if (outcome === 'stored') return true;
  if (outcome !== 'no_approvals_in_payload') return false;
  const it = event?.issue?.fields?.issuetype?.id;
  return it === undefined || it === null || state.issueTypeIds.includes(String(it));
}

/**
 * D6 (P0 1, seat 12 "land on your own name"): classify one change at the approval moment and admit it to the population
 * ledger, so the page shows the new row without waiting for the hourly run. Membership is the last scan's rule: its issue
 * types, its request types and its period. Writes health:live, which the open page polls.
 */
export async function classifyLive(deps: Deps, key: string): Promise<{ row?: StoredRow; admitted: boolean; reason: string }> {
  const state = await deps.store.get<ScanState>(K.scanState);
  if (!state || !state.issueTypeIds?.length) return { admitted: false, reason: 'no_scan_yet' };
  const cfg = await getConfig(deps);
  const f = await discoverFields(deps);
  const r = await call(deps, 'GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${[...SEARCH_FIELDS(f), 'issuetype', 'created'].join(',')}`);
  if (r.status !== 200) return { admitted: false, reason: 'issue_not_read' };
  const fields = r.body?.fields ?? {};
  if (!state.issueTypeIds.includes(String(fields.issuetype?.id ?? ''))) return { admitted: false, reason: 'not_a_change_type' };
  const e = entryFrom({ ...r.body, key }, f);
  if (state.requestTypeIds && e[1] && !state.requestTypeIds.includes(e[1])) return { admitted: false, reason: 'other_request_type' };
  // D8: the scan window is on the updated date, and this change was just updated, so it is always inside it.
  const row = await classifyKey(deps, e, cfg, state.id);
  const ledger = await deps.store.get<{ scanId: string; at: string; keys: string[] }>(K.ledger);
  let admitted = !!ledger && ledger.keys.includes(key);
  if (ledger && !admitted && ledger.keys.length < cfg.maxIssues) {
    ledger.keys.push(key);
    await deps.store.set(K.ledger, ledger);
    admitted = true;
  }
  const prev = await deps.store.get<LivePulse>(K.live);
  await deps.store.set(K.live, { seq: (prev?.seq ?? 0) + 1, at: new Date(deps.now()).toISOString(), key, verdict: row.verdict, credited: row.credited?.displayName ?? null, admitted } satisfies LivePulse);
  deps.log('live: classified at approval time', { key, verdict: row.verdict, admitted });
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
 * Called by the hourly scheduled trigger (re-check of every row) and by the page's "Scan now".
 */
export async function runScan(deps: Deps, opts: { budgetMs: number; force?: boolean }): Promise<ScanProgress> {
  const t0 = deps.now();
  const cfg = await getConfig(deps);
  let s = await deps.store.get<ScanState>(K.scanState);
  if (s && s.phase !== 'done' && s.phase !== 'failed' && (s.leaseUntil ?? 0) > t0) return progressOf(s, true);
  const stale = !s || ((s.phase === 'done' || s.phase === 'failed') && (opts.force || t0 - Date.parse(s.finishedAt ?? s.startedAt) > RESCAN_AFTER_MS));
  if (stale) {
    const f = await discoverFields(deps);
    const pop = await populationIssueTypes(deps, cfg, !!opts.force);
    s = { id: `s${t0}`, startedAt: new Date(t0).toISOString(), phase: 'search', jql: '', issueTypeIds: pop.ids, queued: 0, queueParts: 0, cursor: 0, windowDays: cfg.periodDays ?? null };
    await dropQueues(deps, s.id);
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

  const lease = async () => { s!.leaseUntil = deps.now() + LEASE_MS; await deps.store.set(K.scanState, s); };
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
  const f = await discoverFields(deps);
  const left = () => opts.budgetMs - (deps.now() - t0);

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
    try { await saveQueue(deps, s, queue); await lease(); } catch (e) { return refused(e); }
  }

  while (s.phase === 'classify' && left() > 4000) {
    const batch = queue.slice(s.cursor, s.cursor + CONCURRENCY);
    if (batch.length === 0) { s.phase = 'done'; break; }
    await Promise.all(batch.map((e) => classifyKey(deps, e, cfg, s!.id).catch(() => {
      // D16 (r4 P0 7): counted, not only logged. What the scan could not read is worked out again from the rows when it finishes.
      s!.failed = (s!.failed ?? 0) + 1;
      deps.log('scan: classify failed', { key: e[0], failed: s!.failed });
    })));
    s.cursor += batch.length;
    if (s.cursor >= queue.length) s.phase = 'done';
    await lease();
  }

  if (s.phase === 'done') await finish(deps, s, queue);
  delete s.leaseUntil;
  await deps.store.set(K.scanState, s);
  return progressOf(s);
}

async function finish(deps: Deps, s: ScanState, queue: QueueEntry[]): Promise<void> {
  s.finishedAt = new Date(deps.now()).toISOString();
  const keys = queue.map((e) => e[0]);
  await deps.store.set(K.ledger, { scanId: s.id, at: s.finishedAt, keys });
  const rows = await loadRows(deps, keys);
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
      maxIssues: (await getConfig(deps)).maxIssues, excludedOtherType: s.excludedOtherType ?? 0, ...(s.requestTypeIds ? { requestTypeIds: s.requestTypeIds } : {}),
      ...(s.readFrom ? { readFrom: s.readFrom } : {}), windowDays: s.windowDays ?? null, issueTypeIds: s.issueTypeIds, order: 'updated-desc',
      rowsRead: rc.read, unread: rc.unread.length, unreadKeys: rc.unread.slice(0, 20),
    },
  };
  await deps.store.set(K.health, health);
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
  let reachedScan = false;
  for (const issue of r.body.issues) {
    const e = entryFrom(issue, f);
    const upd = e[8] ? Date.parse(e[8]) : NaN;
    // Newest-updated first: the first change not updated after the scan started ends the list.
    if (!Number.isFinite(upd) || upd <= since) { reachedScan = true; break; }
    if (keep && e[1] && !keep.has(e[1])) continue;
    if (createdBeforeMs !== undefined && e[5] && Date.parse(e[5]) >= createdBeforeMs) continue;
    const row = await deps.store.get<StoredRow>(K.row(e[0]));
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
  const rows = all.map((x) => x.value);
  if (!keys) return rows;
  const want = new Set(keys);
  return rows.filter((r) => want.has(r.key));
}
