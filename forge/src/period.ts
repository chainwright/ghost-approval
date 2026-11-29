// D7 (build-r1 P0 4): the auditor's period and the frozen population. Pure helpers plus the two storage reads the page
// needs. A period is a calendar range in UTC on the date the approval step was decided (JSM completedDate), not
// "created in the last N days". A change with no decided step is placed by its created date, and the page says so.
// The fingerprint is SHA-256 over the sorted rows (key, verdict, credited, recorded vote, approval completed), the same
// five columns the CSV carries, so an auditor can recompute it from the file alone.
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

/** The five fingerprinted columns, as text, exactly as they appear in the CSV. */
export interface FpRow { key: string; verdict: string; credited: string; recordedVote: string; completedDate: string }

/** Key order that does not depend on locale: project code points, then the number. */
export function compareKeys(a: string, b: string): number {
  const ma = /^(.*)-(\d+)$/.exec(a), mb = /^(.*)-(\d+)$/.exec(b);
  const pa = ma ? ma[1]! : a, pb = mb ? mb[1]! : b;
  if (pa !== pb) return pa < pb ? -1 : 1;
  const na = ma ? Number(ma[2]) : 0, nb = mb ? Number(mb[2]) : 0;
  return na - nb || (a < b ? -1 : a > b ? 1 : 0);
}

export const FINGERPRINT_METHOD = 'SHA-256 (hex) of UTF-8 lines, one per row sorted by key (project, then number), each line the JSON array [key, verdict, credited, recorded_vote, approval_completed], lines joined by \\n with no final newline.';

export function canonical(rows: FpRow[]): string {
  return [...rows].sort((a, b) => compareKeys(a.key, b.key))
    .map((r) => JSON.stringify([r.key, r.verdict, r.credited, r.recordedVote, r.completedDate])).join('\n');
}

export function fingerprint(rows: FpRow[]): string {
  return createHash('sha256').update(canonical(rows), 'utf8').digest('hex');
}

// ---- frozen populations in storage ----

export interface FrozenRow extends FpRow {
  requestType: string; created: string; periodBasis: PeriodBasis; sentence: string;
  /** "Was this you?" outcome at freeze time: confirmed (self-attested) / disputed / rule, or ''. */
  answer: string; exceptionKey: string;
}

export interface FreezeMeta {
  id: string; frozenAt: string; frozenBy: string; build: string;
  period: { from: string; to: string; label: string } | null;
  basis: string;
  jql: string; population: string;
  scanId: string; scanStartedAt: string; scanFinishedAt: string;
  count: number; truncated: boolean; maxIssues: number;
  /** Rows of the scan left out of the freeze: outside the period, no date, or a project off the allow-list. */
  outsidePeriod: number; undated: number; withheldProjects: number;
  projects: string[];
  fingerprint: string; method: string; chunks: number;
}

export const CHUNK = 400;
export const KEEP_FREEZES = 20;

export async function listFreezes(deps: Deps): Promise<FreezeMeta[]> {
  return (await deps.store.get<{ freezes: FreezeMeta[] }>(K.freezeIndex))?.freezes ?? [];
}

export async function loadFrozenRows(deps: Deps, meta: FreezeMeta): Promise<FrozenRow[]> {
  const out: FrozenRow[] = [];
  for (let i = 0; i < meta.chunks; i++) out.push(...((await deps.store.get<FrozenRow[]>(K.freezeChunk(meta.id, i))) ?? []));
  return out;
}

export interface DiffItem { key: string; kind: 'added' | 'removed' | 'changed'; changes: { field: string; from: string; to: string }[] }

const FIELDS: (keyof FpRow)[] = ['verdict', 'credited', 'recordedVote', 'completedDate'];
const FIELD_WORDS: Record<string, string> = { verdict: 'verdict', credited: 'Jira credits', recordedVote: 'vote recorded', completedDate: 'approval completed' };

/** Frozen rows vs the same period on the latest scan. Every changed row is counted; the list is capped. */
export function diffRows(frozen: FpRow[], now: FpRow[], cap = 50): { changed: number; items: DiffItem[] } {
  const a = new Map(frozen.map((r) => [r.key, r])), b = new Map(now.map((r) => [r.key, r]));
  const items: DiffItem[] = [];
  for (const [k, r] of a) {
    const n = b.get(k);
    if (!n) { items.push({ key: k, kind: 'removed', changes: [] }); continue; }
    const changes = FIELDS.filter((f) => r[f] !== n[f]).map((f) => ({ field: FIELD_WORDS[f]!, from: r[f], to: n[f] }));
    if (changes.length) items.push({ key: k, kind: 'changed', changes });
  }
  for (const k of b.keys()) if (!a.has(k)) items.push({ key: k, kind: 'added', changes: [] });
  items.sort((x, y) => compareKeys(x.key, y.key));
  return { changed: items.length, items: items.slice(0, cap) };
}

// ---- CSV ----

/** RFC 4180 quoting, plus a leading apostrophe on cells a spreadsheet would run as a formula (= + - @, tab, CR). */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_COLUMNS: { head: string; get: (r: FrozenRow) => string }[] = [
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

export function toCsv(meta: FreezeMeta, rows: FrozenRow[], withheld: number): string {
  const head = [
    `# Ghost Approval frozen population ${meta.id}`,
    `# fingerprint_sha256: ${meta.fingerprint}`,
    `# fingerprint_method: ${meta.method}`,
    "# spreadsheet safety: a cell that starts with = + - @ carries a leading ' in this file; remove it before recomputing",
    `# period: ${meta.period ? `${meta.period.label} (${meta.period.from} to ${meta.period.to} inclusive, UTC)` : 'all dates'}`,
    `# period_basis: ${meta.basis}`,
    `# rows: ${meta.count}${meta.truncated ? ` · truncated: the scan stopped at ${meta.maxIssues} changes` : ' · not truncated'}`,
    `# population: ${meta.population}`,
    `# jql: ${meta.jql}`,
    `# scan: ${meta.scanId} finished ${meta.scanFinishedAt} · frozen ${meta.frozenAt} by ${meta.frozenBy} · build ${meta.build}`,
    ...(withheld ? [`# withheld: ${withheld} row(s) of projects no longer on the app's allow-list; the fingerprint covers the full frozen population`] : []),
  ].map((l) => l.replace(/[\r\n]+/g, ' '));
  const lines = [CSV_COLUMNS.map((c) => c.head).join(','), ...[...rows].sort((a, b) => compareKeys(a.key, b.key)).map((r) => CSV_COLUMNS.map((c) => csvCell(c.get(r))).join(','))];
  return [...head, ...lines].join('\r\n') + '\r\n';
}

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
    : `Request types on "[System] Change" whose name reads like a change (change, deploy, release): ${shown || 'none found'}.`);
  parts.push('Changes with no request type on those issue types are kept.');
  if (last && last.excludedOtherType) parts.push(`${last.excludedOtherType} other request type${last.excludedOtherType === 1 ? '' : 's'}' changes on the same issue types were left out.`);
  if (cfg.periodDays) parts.push(`The scan reads only changes created in the last ${cfg.periodDays} days (admin setting).`);
  if (cfg.standardRequestTypes && cfg.standardRequestTypes.length) parts.push(`Marked standard (pre-approved): ${cfg.standardRequestTypes.map((x) => names.get(x) ?? x).join(', ')}.`);
  return parts.join(' ');
}

