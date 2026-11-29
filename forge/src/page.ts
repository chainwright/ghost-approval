// Resolvers for the global page and the issue panel. They read only the app's own storage (snapshots + rows written by
// the scan), so the page is fast and makes no Jira or external call on render; "Scan now" is the one exception.
// Access: accountIds on the admin-set allow-list, or a Jira admin (checked asUser). ctx.accountType can't detect a Guest
// (spike 1: a Guest reads "licensed"), so the allow-list is by accountId.
import type { Deps } from './ports.ts';
import { APP_BUILD } from './ports.ts';
import { K } from './keys.ts';
import { countRows, countsLine, getConfig, loadRows, runScan, type Health, type ScanState, type StoredRow, type ScanProgress } from './scan.ts';
import { SEVERITY, type VerdictClass } from './core-adapter.ts';
import type { TriggerHealth } from './snapshot.ts';

export interface Viewer { accountId?: string; isAdmin: () => Promise<boolean> }

export const ACCOUNT_ID = /^[A-Za-z0-9:_-]{6,128}$/;

export async function getViewers(deps: Deps): Promise<string[]> {
  return (await deps.store.get<{ accountIds: string[] }>(K.viewers))?.accountIds ?? [];
}

export async function access(deps: Deps, v: Viewer): Promise<{ allowed: boolean; admin: boolean }> {
  const list = await getViewers(deps);
  const admin = await v.isAdmin().catch(() => false);
  return { allowed: admin || (!!v.accountId && list.includes(v.accountId)), admin };
}

export const NOT_ALLOWED = {
  allowed: false as const,
  sentence: "You're not on this app's viewer list.",
  action: 'Ask a Jira admin to add your account on the Ghost Approval page.',
};

export interface PageRow {
  key: string; verdict: VerdictClass; label: string; red: boolean;
  credited: string; recordedVote: string; sentence: string; action: string; requestType: string; scannedAt: string;
}

export function toPageRow(r: StoredRow): PageRow {
  const credited = r.credited ? (r.credited.displayName || (r.credited.accountType === 'app' ? 'an app account' : 'a person')) + (r.credited.accountType === 'app' ? ' (app)' : '') : '—';
  const vote = r.recordedVote === null ? '—'
    : r.recordedVote === 'absent' ? 'no vote recorded'
    : r.recordedVote === 'not-visible' ? 'not visible on this read'
    : `${r.recordedVote}${r.voteSource === 'snapshot' ? ' (approval-time snapshot)' : ''}`;
  return {
    key: r.key, verdict: r.verdict, label: r.label, red: r.verdict === 'GHOST' || r.verdict === 'GHOST_NO_SNAPSHOT',
    credited, recordedVote: vote, sentence: r.sentence, action: r.action, requestType: r.requestTypeName ?? r.evidence.requestType ?? '—', scannedAt: r.scannedAt,
  };
}

export function sortRows(rows: PageRow[]): PageRow[] {
  return [...rows].sort((a, b) => SEVERITY[b.verdict] - SEVERITY[a.verdict] || a.key.localeCompare(b.key, 'en', { numeric: true }));
}

export async function pageData(deps: Deps, v: Viewer) {
  const acc = await access(deps, v);
  if (!acc.allowed) return NOT_ALLOWED;
  const ledger = await deps.store.get<{ scanId: string; at: string; keys: string[] }>(K.ledger);
  const state = await deps.store.get<ScanState>(K.scanState);
  const rows = await loadRows(deps, ledger?.keys);
  const counts = countRows(rows);
  const health = (await deps.store.get<Health>(K.health)) ?? { build: APP_BUILD, mode: 'trigger snapshot + asApp re-read (scheduled hourly)' };
  health.trigger = (await deps.store.get<TriggerHealth>(K.trigger)) ?? { events: 0, snapshots: 0 };
  const cfg = await getConfig(deps);
  return {
    allowed: true as const,
    admin: acc.admin,
    countsLine: ledger ? countsLine(counts) : 'No scan yet.',
    counts,
    rows: sortRows(rows.map(toPageRow)),
    health,
    scan: state ? { phase: state.phase, done: state.cursor, total: state.queue.length, failure: state.failure ?? null } : null,
    config: { periodDays: cfg.periodDays },
    viewers: acc.admin ? await getViewers(deps) : [],
  };
}

export async function scanNow(deps: Deps, v: Viewer, force: boolean): Promise<ScanProgress | typeof NOT_ALLOWED> {
  const acc = await access(deps, v);
  if (!acc.admin) return { ...NOT_ALLOWED, sentence: 'Only a Jira admin can start a scan.', action: 'The hourly re-check runs on its own.' };
  return runScan(deps, { budgetMs: 20_000, force });
}

export async function setViewers(deps: Deps, v: Viewer, accountIds: unknown) {
  const acc = await access(deps, v);
  if (!acc.admin) return { ok: false, sentence: 'Only a Jira admin can change the viewer list.' };
  const ids = Array.isArray(accountIds) ? accountIds.map((x) => String(x).trim()).filter((x) => ACCOUNT_ID.test(x)) : [];
  const uniq = [...new Set(ids)].slice(0, 200);
  await deps.store.set(K.viewers, { accountIds: uniq });
  return { ok: true, sentence: `Viewer list saved: ${uniq.length} account${uniq.length === 1 ? '' : 's'}.`, viewers: uniq };
}

export async function setPeriod(deps: Deps, v: Viewer, periodDays: unknown) {
  const acc = await access(deps, v);
  if (!acc.admin) return { ok: false, sentence: 'Only a Jira admin can change the scan period.' };
  const n = periodDays === null || periodDays === '' ? null : Number(periodDays);
  if (n !== null && (!Number.isInteger(n) || n < 1 || n > 3650)) return { ok: false, sentence: 'The period must be a whole number of days between 1 and 3650, or empty for all time.' };
  const cfg = await getConfig(deps);
  await deps.store.set(K.config, { ...cfg, periodDays: n });
  return { ok: true, sentence: n ? `Period saved: changes created in the last ${n} days. It applies from the next scan.` : 'Period saved: all time. It applies from the next scan.' };
}

/** Issue panel: the row for this change; "Was this you?" placeholder for the credited person on a ghost row. */
export async function panelData(deps: Deps, v: Viewer, issueKey: string | undefined) {
  if (!issueKey) return { show: false, sentence: 'No work item in view.' };
  const row = await deps.store.get<StoredRow>(K.row(issueKey));
  const acc = await access(deps, v);
  const isCredited = !!row?.credited && !!v.accountId && row.credited.accountId === v.accountId;
  if (!acc.allowed && !isCredited) return { show: false, sentence: 'Ghost Approval results are shown to the people on its viewer list.' };
  if (!row) return { show: true, sentence: 'Not scanned yet. The hourly re-check will classify this change if it is in the population.' };
  const pr = toPageRow(row);
  const askYou = isCredited && pr.red;
  return {
    show: true, row: pr,
    wasThisYou: askYou ? { question: 'Jira credits you with this approval. Was this you?', note: 'Answering here is coming next; for now, tell your change manager.' } : null,
  };
}
