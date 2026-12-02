// D7 (build-r1 P0 4): the auditor's period and the frozen population. Pure helpers plus the two storage reads the page
// needs. A period is a calendar range in UTC on the date the approval step was decided (JSM completedDate), not
// "created in the last N days". A change with no decided step is placed by its created date, and the page says so.
// The fingerprint (D8, P0 7) is SHA-256 over one header line (period, JQL, request-type ids, count, truncation) plus the
// sorted rows, each written as compact JSON. The CSV prints the method, the exact header line and a worked example, so an
// auditor can recompute it from the file alone. D9 (P0 10), version v3: the header line also carries who froze it and
// when, and a row is the first 13 CSV columns: the D8 five plus the credited account id, every approver's decision, the
// History entry id, the approval step id and the change manager's disposition (value, reason, who, when). Freezes made
// by D8 (v2) and D7 (rows only) still verify by their own stored method.
import { createHash } from 'node:crypto';
import type { Deps } from './ports.ts';
import { K } from './keys.ts';
import type { Health, ScanConfig, StoredRow } from './scan.ts';
import { effectiveChangeTypes, type Catalog } from './settings.ts';

export interface Period { from: string; to: string; label: string; startMs: number; endMs: number }
export type PeriodBasis = 'approval' | 'created' | 'none';

const DAY = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const PERIOD_BASIS_WORDS = 'Period by the date the approval step was decided (UTC). Changes with no decided approval step are placed by their created date.';

/** "2026-10-01" → epoch ms at 00:00 UTC, or undefined for anything that is not a real calendar date. */
export function dayMs(s: unknown): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ''));
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d ? t : undefined;
}

const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
const human = (t: number) => { const d = new Date(t); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };

export function quarterPeriod(year: number, q: number): Period {
  const startMs = Date.UTC(year, (q - 1) * 3, 1);
  const endMs = Date.UTC(year, q * 3, 1);
  return { from: ymd(startMs), to: ymd(endMs - DAY), label: `Q${q} ${year}`, startMs, endMs };
}

export function rangePeriod(fromMs: number, toMs: number): Period {
  return { from: ymd(fromMs), to: ymd(toMs), label: `${human(fromMs)} – ${human(toMs)}`, startMs: fromMs, endMs: toMs + DAY };
}

/** Input from the page: null / {} / {kind:'all'} = all dates; {quarter:'2026-Q4'}; {from:'2026-10-01', to:'2026-12-31'} (inclusive). */
export function parsePeriod(input: unknown): { ok: true; period: Period | null } | { ok: false; sentence: string } {
  if (input === null || input === undefined || input === '') return { ok: true, period: null };
  if (typeof input !== 'object') return { ok: false, sentence: 'That period was not understood. Pick a quarter or two dates.' };
  const o = input as { kind?: unknown; quarter?: unknown; from?: unknown; to?: unknown };
  if (o.kind === 'all' || (o.quarter === undefined && o.from === undefined && o.to === undefined)) return { ok: true, period: null };
  if (o.quarter !== undefined) {
    const m = /^(\d{4})-Q([1-4])$/.exec(String(o.quarter));
    if (!m || Number(m[1]) < 2000 || Number(m[1]) > 2100) return { ok: false, sentence: 'A quarter looks like 2026-Q4.' };
    return { ok: true, period: quarterPeriod(Number(m[1]), Number(m[2])) };
  }
  const f = dayMs(o.from), t = dayMs(o.to);
  if (f === undefined || t === undefined) return { ok: false, sentence: 'Both dates are needed, as calendar dates (for example 2026-10-01 and 2026-12-31).' };
  if (f > t) return { ok: false, sentence: 'The first date is after the last date.' };
  if (t - f > 3660 * DAY) return { ok: false, sentence: 'A period can be at most ten years.' };
  return { ok: true, period: rangePeriod(f, t) };
}

/** The date a row is placed by, and on what basis. */
export function periodDateOf(r: Pick<StoredRow, 'completedAt' | 'createdAt'>): { at?: string; basis: PeriodBasis } {
  if (r.completedAt) return { at: r.completedAt, basis: 'approval' };
  if (r.createdAt) return { at: r.createdAt, basis: 'created' };
  return { basis: 'none' };
}

/** Start inclusive, end exclusive (the day after the last day, 00:00 UTC). No period = every row. */
export function inPeriod(r: Pick<StoredRow, 'completedAt' | 'createdAt'>, p: Period | null): boolean {
  if (!p) return true;
  const at = periodDateOf(r).at;
  const t = at ? Date.parse(at) : NaN;
  return Number.isFinite(t) && t >= p.startMs && t < p.endMs;
}

export function filterPeriod<T extends Pick<StoredRow, 'completedAt' | 'createdAt'>>(rows: T[], p: Period | null): { rows: T[]; undated: number; byCreated: number } {
  if (!p) return { rows, undated: 0, byCreated: 0 };
  const out = rows.filter((r) => inPeriod(r, p));
  return { rows: out, undated: rows.filter((r) => periodDateOf(r).basis === 'none').length, byCreated: out.filter((r) => periodDateOf(r).basis === 'created').length };
}

/** Projects whose rows may leave the app (the same allow-list the Rovo tool uses): admin-set, else the population's. */
export function allowedProjects(cfg: { mcpProjects?: string[] }, ledgerKeys: string[]): string[] {
  return cfg.mcpProjects ?? [...new Set(ledgerKeys.map((k) => k.split('-')[0]!))];
}
export const projectOf = (key: string) => key.split('-')[0]!;

// ---- fingerprint ----

/** The fingerprinted columns, as text, exactly as they appear in the CSV: five in v2, thirteen in v3 (D9). */
export interface FpRow {
  key: string; verdict: string; credited: string; recordedVote: string; completedDate: string;
  /** v3 (D9, P0 10 + P0 9). Absent on rows frozen by D7/D8. */
  creditedAccountId?: string; approverDecisions?: string; transitionId?: string; stepId?: string;
  disposition?: string; dispositionReason?: string; dispositionByAccountId?: string; dispositionAt?: string;
}

/** Key order that does not depend on locale: project code points, then the number. */
export function compareKeys(a: string, b: string): number {
  const ma = /^(.*)-(\d+)$/.exec(a), mb = /^(.*)-(\d+)$/.exec(b);
  const pa = ma ? ma[1]! : a, pb = mb ? mb[1]! : b;
  if (pa !== pb) return pa < pb ? -1 : 1;
  const na = ma ? Number(ma[2]) : 0, nb = mb ? Number(mb[2]) : 0;
  return na - nb || (a < b ? -1 : a > b ? 1 : 0);
}

/** D8 (P0 7): the header the fingerprint covers. Every value is a string; an empty value is "" (never null). */
export interface FpHeader {
  periodFrom: string; periodTo: string; jql: string; requestTypeIds: string; count: string; truncated: 'true' | 'false'; complete: 'true' | 'false';
  /** v3 (D9): the account id that froze the population and the freeze time. Present = a v3 (or v4) header. */
  frozenBy?: string; frozenAt?: string;
  /** v4 (D13): was the period over when the population was frozen? Present = a v4 header. "false" for a period whose
   *  last day had not ended at frozen_at, and for "all dates" (no last day). */
  periodClosed?: 'true' | 'false';
  /** v5 (D16): "N of M": of the M changes in the scanned population, N had a row read in or after the last finished
   *  scan. Present = a v5 header. A freeze is refused unless N = M, so a stored v5 freeze always reads "M of M". */
  rowsRead?: string;
}
export const FP_V2 = 'ghost-approval-freeze-v2';
export const FP_V3 = 'ghost-approval-freeze-v3';
export const FP_V4 = 'ghost-approval-freeze-v4';
export const FP_V5 = 'ghost-approval-freeze-v5';
/** The version new freezes are made with. */
export const FP_VERSION = FP_V5;
export const hasHeaderLine = (v: string | undefined) => v === FP_V2 || v === FP_V3 || v === FP_V4 || v === FP_V5;
/** v4 and v5 headers carry period_closed. */
export const hasPeriodClosed = (v: string | undefined) => v === FP_V4 || v === FP_V5;
/** v3 and v4 files share the column layout (26 columns since D15: the four rule-candidate columns were added after the older 22) and the 13 fingerprinted columns; v4 only adds period_closed to the header, and v5 (D16) rows_read after it. */
export const has13Columns = (v: string | undefined) => v === FP_V3 || v === FP_V4 || v === FP_V5;
const isV5 = (h: FpHeader | undefined) => !!h && h.frozenBy !== undefined && h.periodClosed !== undefined && h.rowsRead !== undefined;
const isV4 = (h: FpHeader | undefined) => !!h && h.frozenBy !== undefined && h.periodClosed !== undefined;
const isV3 = (h: FpHeader | undefined) => !!h && h.frozenBy !== undefined;
/** How many leading CSV columns a row's fingerprint line holds. */
export const FP_COLUMNS = { v2: 5, v3: 13, v4: 13, v5: 13 } as const;

/** One line of the canonical text: a JSON array of strings, compact (no spaces), non-ASCII left as UTF-8, "" for empty. */
export const fpLine = (cells: string[]): string => JSON.stringify(cells.map((c) => (c === null || c === undefined ? '' : String(c))));
export const headerLine = (h: FpHeader): string => isV5(h)
  ? fpLine([FP_V5, h.periodFrom, h.periodTo, h.jql, h.requestTypeIds, h.count, h.truncated, h.complete, h.periodClosed!, h.rowsRead!, h.frozenBy!, h.frozenAt ?? ''])
  : isV4(h)
  ? fpLine([FP_V4, h.periodFrom, h.periodTo, h.jql, h.requestTypeIds, h.count, h.truncated, h.complete, h.periodClosed!, h.frozenBy!, h.frozenAt ?? ''])
  : isV3(h)
  ? fpLine([FP_V3, h.periodFrom, h.periodTo, h.jql, h.requestTypeIds, h.count, h.truncated, h.complete, h.frozenBy!, h.frozenAt ?? ''])
  : fpLine([FP_V2, h.periodFrom, h.periodTo, h.jql, h.requestTypeIds, h.count, h.truncated, h.complete]);
/** v3 = the first 13 CSV columns, in CSV order; otherwise the D8 five. */
export const rowLine = (r: FpRow, v3 = false): string => v3
  ? fpLine([r.key, r.verdict, r.credited, r.creditedAccountId ?? '', r.recordedVote, r.completedDate, r.approverDecisions ?? '', r.transitionId ?? '', r.stepId ?? '',
    r.disposition ?? '', r.dispositionReason ?? '', r.dispositionByAccountId ?? '', r.dispositionAt ?? ''])
  : fpLine([r.key, r.verdict, r.credited, r.recordedVote, r.completedDate]);

/** D8 freezes carry this text in their own stored `method`; kept for the tests and the README. */
export const FINGERPRINT_METHOD_V2 = 'SHA-256, hex, of the UTF-8 bytes of these lines joined by LF (\\n), no final newline. '
  + 'Line 1 is the header line printed below as fingerprint_header_line: ["ghost-approval-freeze-v2", period_from, period_to, jql, request_type_ids, count, truncated, complete]. '
  + 'Then one line per row, sorted by key (project in code-point order, then the number), each the array [key, verdict, credited, recorded_vote, approval_completed] taken from those CSV columns. '
  + 'Every line is compact JSON: no space after "," or ":"; non-ASCII characters (for example —) written as themselves, not as \\u escapes; every value a string; an empty cell is "" (never null). '
  + "Before hashing, undo the spreadsheet guard: a cell that starts with ' had one ' added; remove that one character. "
  + 'In Python: json.dumps(cells, separators=(",", ":"), ensure_ascii=False).';

const ROWS_13 = 'Then one line per row, sorted by key (project in code-point order, then the number), each the array of the first 13 CSV columns in file order: '
  + '[key, verdict, credited, credited_account_id, recorded_vote, approval_completed, approver_decisions, approval_transition_id, approval_step_id, disposition, disposition_reason, disposition_by_account_id, disposition_at]. '
  + 'Every line is compact JSON: no space after "," or ":"; non-ASCII characters (for example —) written as themselves, not as \\u escapes; every value a string; an empty cell is "" (never null). '
  + "Before hashing, undo the spreadsheet guard: a cell that starts with ' had one ' added; remove that one character. "
  + 'In Python: json.dumps(cells, separators=(",", ":"), ensure_ascii=False).';

/** v3 freezes (builds 0.9.0-d9 to 0.12.0-d12) carry this text in their own stored `method`; kept for the tests. */
export const FINGERPRINT_METHOD_V3 = 'SHA-256, hex, of the UTF-8 bytes of these lines joined by LF (\\n), no final newline. '
  + 'Line 1 is the header line printed below as fingerprint_header_line: ["ghost-approval-freeze-v3", period_from, period_to, jql, request_type_ids, count, truncated, complete, frozen_by_account_id, frozen_at]. '
  + ROWS_13;

/** D13 (v4, r4 P0 6): the header also says whether the period was over at the freeze (period_closed), so "complete"
 *  can never be read as "the quarter is finished". complete = the scan had read every change of the period that
 *  existed at frozen_at. v4 freezes (builds 0.13.0-d13 to 0.15.0-d15) carry this text in their own stored `method`. */
export const FINGERPRINT_METHOD_V4 = 'SHA-256, hex, of the UTF-8 bytes of these lines joined by LF (\\n), no final newline. '
  + 'Line 1 is the header line printed below as fingerprint_header_line: ["ghost-approval-freeze-v4", period_from, period_to, jql, request_type_ids, count, truncated, complete, period_closed, frozen_by_account_id, frozen_at]. '
  + 'complete is as of frozen_at; period_closed is "true" only when the last day of the period (UTC) had ended at frozen_at, and "false" for an open period and for all dates. '
  + ROWS_13;

/** D16 (v5, r4 P0 7): the header also carries rows_read, "N of M". Until 0.15.0-d15 a change the scan failed to read
 *  dropped out of the population without a word (or kept the row of an earlier scan), and the freeze did not check.
 *  Now the freeze counts, refuses unless N = M, and writes what it counted into the hashed line. */
export const FINGERPRINT_METHOD = 'SHA-256, hex, of the UTF-8 bytes of these lines joined by LF (\\n), no final newline. '
  + 'Line 1 is the header line printed below as fingerprint_header_line: ["ghost-approval-freeze-v5", period_from, period_to, jql, request_type_ids, count, truncated, complete, period_closed, rows_read, frozen_by_account_id, frozen_at]. '
  + 'complete is as of frozen_at; period_closed is "true" only when the last day of the period (UTC) had ended at frozen_at, and "false" for an open period and for all dates. '
  + 'rows_read is "N of M": of the M changes in the scanned population (all periods, not only this one), N had a row read in or after the last finished scan; the app refuses to freeze unless N = M. '
  + ROWS_13;

export function canonical(rows: FpRow[], header?: FpHeader): string {
  const v3 = isV3(header);
  const body = [...rows].sort((a, b) => compareKeys(a.key, b.key)).map((r) => rowLine(r, v3));
  return (header ? [headerLine(header), ...body] : body).join('\n');
}

/** A header with frozenBy = v3 (D9, 13 columns per row); a header without = v2 (D8, 5 columns); no header = the D7
 *  rows-only form. Older freezes still verify by the form they were made with. */
export function fingerprint(rows: FpRow[], header?: FpHeader): string {
  return createHash('sha256').update(canonical(rows, header), 'utf8').digest('hex');
}

/** The D8 (v2) worked example: still printed in the CSV of a freeze made by build 0.8.0-d8. A test recomputes it. */
export const WORKED_EXAMPLE_V2 = {
  header: { periodFrom: '2026-10-01', periodTo: '2026-12-31', jql: 'issuetype in (10009) ORDER BY key ASC', requestTypeIds: '108', count: '2', truncated: 'false', complete: 'true' } as FpHeader,
  rows: [
    { key: 'CHG-9', verdict: 'NO_APPROVAL_RECORD', credited: '—', recordedVote: '—', completedDate: '' },
    { key: 'CHG-10', verdict: 'GHOST', credited: 'Lee Müller', recordedVote: 'pending (approval-time snapshot)', completedDate: '2026-11-03T09:15:00.000Z' },
  ] as FpRow[],
  sha256: '',
};
WORKED_EXAMPLE_V2.sha256 = fingerprint(WORKED_EXAMPLE_V2.rows, WORKED_EXAMPLE_V2.header);

/** The worked example printed in the CSV header, the frozen view and the README (v3, D9). A test recomputes it. The
 *  account ids are made up. */
export const WORKED_EXAMPLE = {
  header: { ...WORKED_EXAMPLE_V2.header, frozenBy: '712020:00000000-0000-4000-8000-0000000000a1', frozenAt: '2027-01-04T10:00:00.000Z' } as FpHeader,
  rows: [
    { key: 'CHG-9', verdict: 'NO_APPROVAL_RECORD', credited: '—', creditedAccountId: '', recordedVote: '—', completedDate: '', approverDecisions: '', transitionId: '', stepId: '',
      disposition: '', dispositionReason: '', dispositionByAccountId: '', dispositionAt: '' },
    { key: 'CHG-10', verdict: 'GHOST', credited: 'Lee Müller', creditedAccountId: '712020:00000000-0000-4000-8000-0000000001ee', recordedVote: 'pending (approval-time snapshot)', completedDate: '2026-11-03T09:15:00.000Z',
      approverDecisions: 'step 7 approved: 712020:00000000-0000-4000-8000-0000000001ee=pending@snapshot 2026-11-03T09:15:01.000Z', transitionId: '10457', stepId: '7',
      disposition: 'exception', dispositionReason: 'Rule “CAB auto-approve” ran as Lee; no CAB minute.', dispositionByAccountId: '712020:00000000-0000-4000-8000-0000000000c3', dispositionAt: '2026-11-04T08:00:00.000Z' },
  ] as FpRow[],
  sha256: '',
};
WORKED_EXAMPLE.sha256 = fingerprint(WORKED_EXAMPLE.rows, WORKED_EXAMPLE.header);
/** D13 (v4): the same two rows under a v4 header. The example quarter (Q4 2026) was frozen on 2027-01-04, after its
 *  last day, so period_closed is "true". A test recomputes it. */
export const WORKED_EXAMPLE_V4 = {
  header: { ...WORKED_EXAMPLE.header, periodClosed: 'true' } as FpHeader,
  rows: WORKED_EXAMPLE.rows,
  sha256: '',
};
WORKED_EXAMPLE_V4.sha256 = fingerprint(WORKED_EXAMPLE_V4.rows, WORKED_EXAMPLE_V4.header);
/** D16 (v5): the same two rows under a v5 header: the scanned population held 2 changes and both were read. A test recomputes it. */
export const WORKED_EXAMPLE_V5 = {
  header: { ...WORKED_EXAMPLE_V4.header, rowsRead: '2 of 2' } as FpHeader,
  rows: WORKED_EXAMPLE.rows,
  sha256: '',
};
WORKED_EXAMPLE_V5.sha256 = fingerprint(WORKED_EXAMPLE_V5.rows, WORKED_EXAMPLE_V5.header);
export const WORKED_EXAMPLE_TEXT = (version: string = FP_VERSION): string => {
  const ex = version === FP_V2 ? WORKED_EXAMPLE_V2 : version === FP_V3 ? WORKED_EXAMPLE : version === FP_V4 ? WORKED_EXAMPLE_V4 : WORKED_EXAMPLE_V5;
  return `Example: the 2 rows CHG-10 (GHOST, "Lee Müller", pending, dated${version === FP_V2 ? '' : ', disposition exception'}) and CHG-9 (NO_APPROVAL_RECORD, "—", "—", no date${version === FP_V2 ? '' : ', no disposition'}) under the header ${headerLine(ex.header)} give the 3 lines `
    + `${canonical(ex.rows, ex.header).split('\n').join(' | ')} (CHG-9 sorts before CHG-10) and the SHA-256 ${ex.sha256}.`;
};

// ---- coverage (D8, P0 8) ----

export interface Coverage { complete: boolean; truncated: boolean; readFrom?: string; windowFrom?: string; sentence: string }

/** Is every change of this period in the scan? The search runs newest-updated first; a change approved (or created) on
 *  or after the period start was updated on or after it, so the period is complete when the scan read every change
 *  updated since the period start. All dates is complete only when nothing was cut and no window applied. */
export function coverage(last: Health['lastScan'] | undefined, p: Period | null): Coverage {
  if (!last) return { complete: false, truncated: false, sentence: 'No finished scan yet.' };
  const truncated = !!last.truncated;
  // A scan from before D8 ran oldest key first: a cut there says nothing about dates.
  const legacyCut = truncated && (last.order !== 'updated-desc' || !last.readFrom);
  const floors: number[] = [];
  if (truncated && last.readFrom) floors.push(Date.parse(last.readFrom));
  let windowFrom: string | undefined;
  if (last.windowDays) { const w = Date.parse(last.startedAt) - last.windowDays * DAY; floors.push(w); windowFrom = new Date(w).toISOString(); }
  const floor = floors.length ? Math.max(...floors) : undefined;
  const complete = !legacyCut && (floor === undefined || (!!p && floor <= p.startMs));
  const out: Coverage = { complete, truncated, ...(last.readFrom ? { readFrom: last.readFrom } : {}), ...(windowFrom ? { windowFrom } : {}), sentence: '' };
  const since = floor !== undefined ? ymd(floor) : '';
  if (legacyCut) out.sentence = `The scan stopped at ${last.maxIssues ?? '?'} changes before this build ordered it by date, so no period is known to be complete. A Jira admin can press Scan now.`;
  else if (complete) out.sentence = truncated
    ? `The scan stopped at ${last.maxIssues ?? '?'} changes, newest-updated first, and read every change updated since ${since}, so ${p ? 'this period' : 'the population'} is complete.`
    : `Complete: the scan read every change of the population${last.windowDays ? ` updated in the last ${last.windowDays} days (admin setting)` : ''}.`;
  else out.sentence = `Incomplete: the scan read only changes updated since ${since}${truncated ? ` (it stopped at ${last.maxIssues ?? '?'} changes, newest-updated first)` : ` (admin scan window, ${last.windowDays} days)`}, so ${p ? 'this period' : 'all dates'} may be missing changes.`;
  return out;
}

// ---- complete as of the freeze; is the period over? (D13, r4 P0 6) ----

/** Was the period over at `atIso`? A period ends when its last day (UTC) ends. "All dates" has no last day: never closed. */
export function periodClosedAt(period: { to: string } | null | undefined, atIso: string): boolean {
  if (!period) return false;
  const last = dayMs(period.to), at = Date.parse(atIso);
  return last !== undefined && Number.isFinite(at) && at >= last + DAY;
}

/** The completeness words of a freeze. Never a bare "Complete" for an open period: a Q4 freeze taken on 1 December said
 *  "Complete" (and hashed complete=true) with 30 days of the quarter still to come. `detail` is the stored coverage
 *  sentence; a leading "Complete: " / "Incomplete: " is dropped so the status is said once, here. */
export function completenessWords(m: { complete?: boolean; frozenAt: string; period: { to: string; label?: string } | null; coverage?: string }): { closed: boolean; status: string; words: string; text: string } {
  const closed = periodClosedAt(m.period, m.frozenAt);
  const raw = (m.coverage ?? '').replace(/^(?:Complete|Incomplete)(?: as of \S+; [^:]*)?: /, '');
  const detail = raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : '';
  const status = !m.complete ? 'Incomplete'
    : closed ? `Complete as of ${m.frozenAt}; period closed`
      : m.period ? `Complete as of ${m.frozenAt}; period still open (its last day is ${m.period.to}, UTC), so changes approved or created after this freeze are not in it`
        : `Complete as of ${m.frozenAt}; all dates has no last day, so changes approved or created after this freeze are not in it`;
  return { closed, status, words: detail, text: detail ? `${status}: ${detail}` : status };
}

// ---- reproducible JQL (D8, P0 7) ----

const jqlString = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * A JQL an auditor can re-run in Jira's issue search: the population issue types, the request types BY NAME (Jira's JQL
 * does not filter request types by id; the ids are printed beside it), and the period widened by one day on each side,
 * because JQL reads dates in the time zone of whoever runs it. It returns a superset of the frozen rows: changes whose
 * approval date falls outside the period drop out, and the count reconciles with "left out" in the header.
 */
export function reproducibleJql(o: { issueTypeIds: string[]; requestTypeNames?: string[]; requestTypeField?: string; period: Period | null }): string {
  const parts = [`issuetype in (${o.issueTypeIds.join(', ')})`];
  if (o.requestTypeNames && o.requestTypeNames.length) {
    const f = o.requestTypeField && /^customfield_\d+$/.test(o.requestTypeField) ? `cf[${o.requestTypeField.slice('customfield_'.length)}]` : '"Request Type"';
    parts.push(`(${f} in (${[...new Set(o.requestTypeNames)].map(jqlString).join(', ')}) OR ${f} is EMPTY)`);
  }
  if (o.period) parts.push(`updated >= "${ymd(o.period.startMs - DAY)}" AND created < "${ymd(o.period.endMs + DAY)}"`);
  return `${parts.join(' AND ')} ORDER BY key ASC`;
}
export const JQL_NOTE = 'Re-run it in Jira issue search. Dates are one day wider than the period on each side (JQL reads dates in your own time zone), so it returns a superset: keep the rows whose approval date (or created date, when no step was decided) falls in the period. Request types are matched by name; their ids are listed separately.';

// ---- frozen populations in storage ----

export interface FrozenRow extends FpRow {
  requestType: string; created: string; periodBasis: PeriodBasis; sentence: string;
  /** "Was this you?" outcome at freeze time: confirmed (self-attested) / disputed / rule, or ''. */
  answer: string; exceptionKey: string;
  /** D9, not fingerprinted (for reading): approver names, who set the disposition by name, and the credited person's
   *  own answer to "How did you approve?" (self-attested). */
  approverNames?: string; dispositionBy?: string; howApproved?: string;
  /** D15, not fingerprinted: the Automation rules that could have made this approval, from the file a Jira admin loaded
   *  (candidates, not proof), with each one's owner, actor setting and last edit. Absent on rows frozen before D15. */
  ruleCandidates?: string; ruleOwners?: string; ruleActors?: string; ruleLastEdited?: string;
}

export interface FreezeMeta {
  id: string; frozenAt: string; frozenBy: string; build: string;
  /** D9 (P0 10): display name of the account in frozenBy, when the app holds one ('' = none on record). */
  frozenByName?: string;
  period: { from: string; to: string; label: string } | null;
  basis: string;
  jql: string; population: string;
  scanId: string; scanStartedAt: string; scanFinishedAt: string;
  count: number; truncated: boolean; maxIssues: number;
  /** Rows of the scan left out of the freeze: outside the period, no date, or a project off the allow-list. */
  outsidePeriod: number; undated: number; withheldProjects: number;
  projects: string[];
  fingerprint: string; method: string; chunks: number;
  /** D8 (P0 7/8). Absent on D7 freezes, whose fingerprint covers the rows only. */
  fpVersion?: string;
  headerLine?: string;
  scanJql?: string;
  requestTypeIds?: string[];
  requestTypeNames?: string[];
  complete?: boolean;
  coverage?: string;
  readFrom?: string;
  /** D13 (v4): was the period over at frozenAt? In the fingerprinted header line of a v4 freeze. Absent on older ones. */
  periodClosed?: boolean;
  /** D15: where the rule columns came from, as one sentence. Absent on freezes made before D15 (no rule columns). */
  rulesFile?: string;
  /** D16 (v5): the read check made at the freeze: of `total` changes in the scanned population, `read` had a row read in
   *  or after the last finished scan. In the fingerprinted header line as "read of total". Absent on older freezes. */
  rowsRead?: { read: number; total: number };
}

/** The fingerprinted header of a v2 (D8) or v3 (D9) freeze; v3 adds who froze it and when. */
export function fpHeaderOf(m: Pick<FreezeMeta, 'period' | 'jql' | 'requestTypeIds' | 'count' | 'truncated' | 'complete'> & Partial<Pick<FreezeMeta, 'fpVersion' | 'frozenBy' | 'frozenAt' | 'periodClosed' | 'rowsRead'>>): FpHeader {
  return {
    periodFrom: m.period?.from ?? '', periodTo: m.period?.to ?? '', jql: m.jql, requestTypeIds: (m.requestTypeIds ?? []).join(','),
    count: String(m.count), truncated: m.truncated ? 'true' : 'false', complete: m.complete ? 'true' : 'false',
    ...(has13Columns(m.fpVersion) ? { frozenBy: m.frozenBy ?? '', frozenAt: m.frozenAt ?? '' } : {}),
    ...(hasPeriodClosed(m.fpVersion) ? { periodClosed: m.periodClosed ? 'true' as const : 'false' as const } : {}),
    ...(m.fpVersion === FP_V5 ? { rowsRead: rowsReadCell(m.rowsRead) } : {}),
  };
}

/** "583 of 583": the rows_read value as the v5 header line and the file print it. */
export const rowsReadCell = (r: { read: number; total: number } | undefined): string => (r ? `${r.read} of ${r.total}` : '');

/** Recompute a stored freeze's fingerprint from its rows, the way its own method says (v5/v4/v3/v2 with their header, D7 rows only). */
export function fingerprintOf(m: FreezeMeta, rows: FpRow[]): string {
  return hasHeaderLine(m.fpVersion) ? fingerprint(rows, fpHeaderOf(m)) : fingerprint(rows);
}

export const CHUNK = 400;
/** D11 (found while recording, 2026-12-01): a frozen row is about 0.8 KB as JSON, so 400 of them were about 310 KB, over
 *  the 240 KiB one stored value may hold; freezing "all dates" (582 changes) on our own site failed with the generic
 *  sentence. Chunks are now cut by size as well as by count, well under the limit. */
export const KVS_VALUE_MAX_BYTES = 240 * 1024;
export const CHUNK_MAX_BYTES = 150_000;
const bytesOf = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
export function chunkRows<T>(rows: T[], maxBytes = CHUNK_MAX_BYTES, maxRows = CHUNK): T[][] {
  const out: T[][] = [];
  let cur: T[] = [], size = 2;
  for (const r of rows) {
    const b = bytesOf(r) + 1;
    if (cur.length && (size + b > maxBytes || cur.length >= maxRows)) { out.push(cur); cur = []; size = 2; }
    cur.push(r); size += b;
  }
  if (cur.length || out.length === 0) out.push(cur);
  return out;
}
/** D8 (P0 6): a site keeps at most this many frozen populations. None is ever deleted automatically: the next freeze
 *  is refused with a sentence instead. */
export const MAX_FREEZES = 20;

export async function listFreezes(deps: Deps): Promise<FreezeMeta[]> {
  return (await deps.store.get<{ freezes: FreezeMeta[] }>(K.freezeIndex))?.freezes ?? [];
}

export async function loadFrozenRows(deps: Deps, meta: FreezeMeta): Promise<FrozenRow[]> {
  const out: FrozenRow[] = [];
  for (let i = 0; i < meta.chunks; i++) out.push(...((await deps.store.get<FrozenRow[]>(K.freezeChunk(meta.id, i))) ?? []));
  return out;
}

export interface DiffItem { key: string; kind: 'added' | 'removed' | 'changed'; changes: { field: string; from: string; to: string }[] }

const FIELDS_V2: (keyof FpRow)[] = ['verdict', 'credited', 'recordedVote', 'completedDate'];
/** D9: a v3 freeze also shows a disposition recorded or changed after the freeze, and a vote that arrived later. */
const FIELDS_V3: (keyof FpRow)[] = [...FIELDS_V2, 'creditedAccountId', 'approverDecisions', 'disposition', 'dispositionReason'];
const FIELD_WORDS: Record<string, string> = { verdict: 'verdict', credited: 'Jira credits', recordedVote: 'vote recorded', completedDate: 'approval completed',
  creditedAccountId: 'credited account id', approverDecisions: 'approver decisions', disposition: 'disposition', dispositionReason: 'disposition reason' };

/** Frozen rows vs the same period on the latest scan. Every changed row is counted; the list is capped. */
export function diffRows(frozen: FpRow[], now: FpRow[], cap = 50, v3 = false): { changed: number; items: DiffItem[] } {
  const FIELDS = v3 ? FIELDS_V3 : FIELDS_V2;
  const a = new Map(frozen.map((r) => [r.key, r])), b = new Map(now.map((r) => [r.key, r]));
  const items: DiffItem[] = [];
  for (const [k, r] of a) {
    const n = b.get(k);
    if (!n) { items.push({ key: k, kind: 'removed', changes: [] }); continue; }
    const changes = FIELDS.filter((f) => (r[f] ?? '') !== (n[f] ?? '')).map((f) => ({ field: FIELD_WORDS[f]!, from: r[f] ?? '', to: n[f] ?? '' }));
    if (changes.length) items.push({ key: k, kind: 'changed', changes });
  }
  for (const k of b.keys()) if (!a.has(k)) items.push({ key: k, kind: 'added', changes: [] });
  items.sort((x, y) => compareKeys(x.key, y.key));
  return { changed: items.length, items: items.slice(0, cap) };
}

// ---- CSV ----

/** RFC 4180 quoting, plus a leading apostrophe on cells a spreadsheet would run as a formula (= + - @, tab, CR) and on
 *  cells that already start with an apostrophe (D8), so "remove one leading ' " always restores the value exactly. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r']/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

type Col = { head: string; get: (r: FrozenRow) => string };
/** D8 files (v2 freezes): the first 5 columns are the fingerprinted ones. */
export const CSV_COLUMNS_V2: Col[] = [
  { head: 'key', get: (r) => r.key },
  { head: 'verdict', get: (r) => r.verdict },
  { head: 'credited', get: (r) => r.credited },
  { head: 'recorded_vote', get: (r) => r.recordedVote },
  { head: 'approval_completed', get: (r) => r.completedDate },
  { head: 'created', get: (r) => r.created },
  { head: 'period_basis', get: (r) => r.periodBasis },
  { head: 'request_type', get: (r) => r.requestType },
  { head: 'was_this_you', get: (r) => r.answer },
  { head: 'exception', get: (r) => r.exceptionKey },
  { head: 'sentence', get: (r) => r.sentence },
];
/** D9 files (v3 freezes): the first 13 columns are the fingerprinted ones, in the order the method lists them. */
export const CSV_COLUMNS: Col[] = [
  { head: 'key', get: (r) => r.key },
  { head: 'verdict', get: (r) => r.verdict },
  { head: 'credited', get: (r) => r.credited },
  { head: 'credited_account_id', get: (r) => r.creditedAccountId ?? '' },
  { head: 'recorded_vote', get: (r) => r.recordedVote },
  { head: 'approval_completed', get: (r) => r.completedDate },
  { head: 'approver_decisions', get: (r) => r.approverDecisions ?? '' },
  { head: 'approval_transition_id', get: (r) => r.transitionId ?? '' },
  { head: 'approval_step_id', get: (r) => r.stepId ?? '' },
  { head: 'disposition', get: (r) => r.disposition ?? '' },
  { head: 'disposition_reason', get: (r) => r.dispositionReason ?? '' },
  { head: 'disposition_by_account_id', get: (r) => r.dispositionByAccountId ?? '' },
  { head: 'disposition_at', get: (r) => r.dispositionAt ?? '' },
  { head: 'disposition_by', get: (r) => r.dispositionBy ?? '' },
  { head: 'approver_names', get: (r) => r.approverNames ?? '' },
  { head: 'created', get: (r) => r.created },
  { head: 'period_basis', get: (r) => r.periodBasis },
  { head: 'request_type', get: (r) => r.requestType },
  { head: 'was_this_you_self_attested', get: (r) => r.answer },
  { head: 'how_approved_self_attested', get: (r) => r.howApproved ?? '' },
  { head: 'exception', get: (r) => r.exceptionKey },
  { head: 'sentence', get: (r) => r.sentence },
  // D15: after every older column, so column positions in files of earlier builds do not move. Not fingerprinted.
  { head: 'rule_candidates', get: (r) => ruleCell(r, r.ruleCandidates) },
  { head: 'rule_candidate_owners', get: (r) => ruleCell(r, r.ruleOwners) },
  { head: 'rule_candidate_actor_settings', get: (r) => ruleCell(r, r.ruleActors) },
  { head: 'rule_candidate_last_edited', get: (r) => ruleCell(r, r.ruleLastEdited) },
];
/** A row frozen before D15 holds no rule cells: a ghost or app-approved row then says "Not measured", never an empty
 *  cell that would read as "no rule". */
const RULE_ROWS = ['GHOST', 'GHOST_NO_SNAPSHOT', 'AUTOMATION_APP'];
const ruleCell = (r: FrozenRow, v: string | undefined): string => (v !== undefined ? v : RULE_ROWS.includes(r.verdict) ? 'Not measured' : '');
export const RULE_COLUMNS_NOTE = "rule_candidate columns: Jira's History does not name the Automation rule behind an approval, and apps cannot read Automation rules or its audit log. These four cells list the rules, in the export file a Jira admin loaded into the app, that can approve or decline as the credited account in the change's project and existed at the approval: candidates, not proof (the file is a copy from the day it was exported; a rule deleted or edited since is not in it as it ran). Owner = the rule's author account in that file. Candidates are joined by \" | \" in the same order in each cell. Filled on ghost rows and on approvals authored by an app account; \"Not measured\" = no file was loaded, or the row was frozen before this column existed. Not fingerprinted";

export const COLUMN_NOTES = [
  'identity: credited_account_id is the Atlassian account id of the History author Jira credits; approval_transition_id is the id of that History (changelog) entry; approval_step_id is the id of the approval step in the approvals record. Re-perform a row from Jira with GET /rest/api/3/issue/{key}/changelog and GET /rest/servicedeskapi/request/{key}/approval',
  'approver_decisions: per approval step, "step <id> <final decision>: <account id>=<decision>; …", steps joined by " | ". No mark = read from the approvals record at scan time; Jira records no time per approver there (approval_completed is when the step was decided). "@snapshot <time>" = read from the copy taken at the approval moment, with that moment. On a group step read later by the app, Jira lists only approvers who decided, so a pending approver appears only with @snapshot. approver_names repeats the cell with display names and is not fingerprinted',
  'disposition: set by a Jira admin or a change manager in the app (exception / control documented / standard change (pre-approved)), with a reason, the account id that set it and the time; empty = none recorded when the population was frozen. disposition_by is the display name and is not fingerprinted',
  "self_attested: was_this_you_self_attested and how_approved_self_attested are the credited person's own statements after the fact. They are not approval evidence and are not fingerprinted",
];

export function toCsv(meta: FreezeMeta, rows: FrozenRow[], withheld: number): string {
  const hl = hasHeaderLine(meta.fpVersion);
  const v3 = has13Columns(meta.fpVersion);
  const cols = v3 ? CSV_COLUMNS : CSV_COLUMNS_V2;
  // D13 (r4 P0 6): "complete" is said as of the freeze, with whether the period was over. Also for files of older
  // freezes (these comment lines are not hashed, so an old file still recomputes).
  const cw = completenessWords(meta);
  const who = v3 ? `${meta.frozenByName ? `${meta.frozenByName} (account id ${meta.frozenBy})` : `account id ${meta.frozenBy} (no display name on record)`}` : meta.frozenBy;
  const head = [
    `# Ghost Approval frozen population ${meta.id}`,
    `# fingerprint_sha256: ${meta.fingerprint}`,
    `# fingerprint_method: ${meta.method}`,
    ...(hl ? [`# fingerprint_header_line: ${meta.headerLine ?? headerLine(fpHeaderOf(meta))}`, `# fingerprint_example: ${WORKED_EXAMPLE_TEXT(meta.fpVersion)}`] : []),
    "# spreadsheet safety: a cell that starts with = + - @ tab CR or ' carries one extra leading ' in this file; remove that one character before recomputing",
    `# period: ${meta.period ? `${meta.period.label} (${meta.period.from} to ${meta.period.to} inclusive, UTC)` : 'all dates'}`,
    `# period_basis: ${meta.basis}`,
    `# rows: ${meta.count}${meta.truncated ? ` · truncated: the scan stopped at ${meta.maxIssues} changes` : ' · not truncated'}${hl ? ` · ${meta.complete ? cw.text : `INCOMPLETE: ${cw.words}`}` : ''}`,
    ...(hl ? [`# period_closed: ${cw.closed ? 'true' : 'false'}${hasPeriodClosed(meta.fpVersion) ? ' (in the fingerprinted header line)' : ' (worked out from the period and frozen_at; this older file does not carry it in its fingerprint)'}`] : []),
    // D16 (r4 P0 7): the read check made at the freeze. Older freezes did not make it, and the file says so.
    ...(v3 ? [`# rows_read: ${rowsReadWords(meta)}`] : []),
    `# population: ${meta.population}`,
    ...(hl ? [`# request_type_ids: ${(meta.requestTypeIds ?? []).join(',') || 'none (issue types only)'}`] : []),
    `# jql: ${meta.jql}`,
    ...(hl ? [`# jql_note: ${JQL_NOTE}`, `# scan_jql: ${meta.scanJql ?? ''}`] : []),
    ...(v3 ? [`# frozen_by: ${who}`, `# frozen_at: ${meta.frozenAt}`, ...COLUMN_NOTES.map((n) => `# ${n}`), `# ${RULE_COLUMNS_NOTE}`,
      `# rules_file: ${meta.rulesFile ?? `not recorded: this population was frozen by build ${meta.build}, before the rule columns existed`}`] : []),
    `# scan: ${meta.scanId} finished ${meta.scanFinishedAt} · frozen ${meta.frozenAt} by ${v3 ? `account id ${meta.frozenBy}` : meta.frozenBy} · build ${meta.build}`,
    ...(withheld ? [`# withheld: ${withheld} row(s) of projects no longer on the app's allow-list; the fingerprint covers the full frozen population, so it will not match this file until they are back`] : []),
    ...(hl ? recomputePy(v3 ? FP_COLUMNS.v3 : FP_COLUMNS.v2).map((l) => `# py| ${l}`) : []),
  ].map((l) => l.replace(/[\r\n]+/g, ' '));
  const lines = [cols.map((c) => c.head).join(','), ...[...rows].sort((a, b) => compareKeys(a.key, b.key)).map((r) => cols.map((c) => csvCell(c.get(r))).join(','))];
  return [...head, ...lines].join('\r\n') + '\r\n';
}

/** D16: the rows_read line of the file and the frozen view. */
export function rowsReadWords(meta: Pick<FreezeMeta, 'rowsRead' | 'build' | 'fpVersion'>): string {
  return meta.fpVersion === FP_V5 && meta.rowsRead
    ? `${rowsReadCell(meta.rowsRead)} changes of the scanned population (all periods) had a row read in or after the last finished scan; a freeze is refused while any is unread (in the fingerprinted header line)`
    : `not recorded: this population was frozen by build ${meta.build}, before a freeze checked every row against the scan`;
}

/** Nine lines of Python 3 (standard library) that recompute the fingerprint from this file alone; printed in the CSV.
 *  n = how many leading columns a row line holds (13 for v3 files, 5 for D8 files). D11: the downloaded file has CRLF
 *  line ends; a copy taken from the page's text box (the third fallback) has LF, and the same lines read both. */
export const recomputePy = (n: number): string[] => [
  'import csv, hashlib, io, json, sys  # usage: python3 recompute.py <this file.csv>',
  "text = open(sys.argv[1], encoding='utf-8', newline='').read(); nl = '\\r\\n' if '\\r\\n' in text else '\\n'  # LF: the file was copied as text",
  "head = [l for l in text.split(nl) if l.startswith('# ')]",
  "line1 = next(l for l in head if l.startswith('# fingerprint_header_line: ')).split(': ', 1)[1]",
  "body = nl.join(l for l in text.split(nl) if not l.startswith('#'))",
  'rows = list(csv.reader(io.StringIO(body)))[1:]  # rows are already sorted by key in this file',
  "u = lambda c: c[1:] if c.startswith(\"'\") else c  # undo the spreadsheet guard",
  `lines = [line1] + [json.dumps([u(c) for c in r[:${n}]], separators=(',', ':'), ensure_ascii=False) for r in rows if r]`,
  "print(hashlib.sha256('\\n'.join(lines).encode('utf-8')).hexdigest())",
];
export const RECOMPUTE_PY = recomputePy(FP_COLUMNS.v3);

/** The population rule in plain words: which request types are in, what was left out, what the admin narrowed. */
export function populationWords(cfg: ScanConfig, catalog: Catalog | undefined, last: Health['lastScan'] | undefined): string {
  const names = new Map((catalog?.requestTypes ?? []).map((r) => [r.id, r.name]));
  // The last scan's own list when it recorded one (D7 scans do), else the rule applied to the cached catalogue.
  const ids = last?.requestTypeIds ?? effectiveChangeTypes(cfg, catalog?.requestTypes ?? []).map((r) => r.id);
  const listed = ids.map((id) => names.get(id) ?? `request type ${id}`);
  const shown = listed.length > 6 ? `${listed.slice(0, 6).join(', ')} and ${listed.length - 6} more` : listed.join(', ');
  const parts: string[] = [];
  parts.push(cfg.changeRequestTypes && cfg.changeRequestTypes.length
    ? `Request types chosen by a Jira admin: ${shown || 'none'}.`
    : `Request types whose name reads like a change (change, deploy, release), on a "Change" work type ("[System] Change" or "Change") or on "Service request with approvals": ${shown || 'none found'}.`);
  parts.push('Changes with no request type on those issue types are kept.');
  if (last && last.excludedOtherType) parts.push(`${last.excludedOtherType} other request type${last.excludedOtherType === 1 ? '' : 's'}' changes on the same issue types were left out.`);
  if (cfg.periodDays) parts.push(`The scan reads only changes updated in the last ${cfg.periodDays} days (admin setting).`);
  if (cfg.standardRequestTypes && cfg.standardRequestTypes.length) parts.push(`Marked standard (pre-approved): ${cfg.standardRequestTypes.map((x) => names.get(x) ?? x).join(', ')}.`);
  return parts.join(' ');
}

