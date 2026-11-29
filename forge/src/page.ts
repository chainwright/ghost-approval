// Resolvers for the global page and the issue panel. They read only the app's own storage (snapshots + rows written by
// the scan), so the page is fast and makes no Jira or external call on render; "Scan now" is the one exception.
// Access: accountIds on the admin-set allow-list, or a Jira admin (checked asUser). ctx.accountType can't detect a Guest
// (measured in spike 1: a Guest's context read "licensed", although Atlassian's docs call Guests unlicensed), so the
// allow-list is by accountId.
import type { Deps } from './ports.ts';
import { APP_BUILD } from './ports.ts';
import { K } from './keys.ts';
import { countRows, countsLine, getConfig, loadRows, runScan, type Health, type LivePulse, type ScanState, type StoredRow, type ScanProgress } from './scan.ts';
import { SEVERITY, type VerdictClass } from './core-adapter.ts';
import { snapshotsFor, type TriggerHealth } from './snapshot.ts';
import { ACCOUNT_ID } from './ids.ts';
import { ANSWERS, answersFor, type PublicAnswer, type StoredAnswer, toPublic } from './loop.ts';
import { coverage, filterPeriod, parsePeriod, populationWords, PERIOD_BASIS_WORDS, type Period } from './period.ts';
import type { Catalog } from './settings.ts';
export { ACCOUNT_ID };

export interface Viewer { accountId?: string; isAdmin: () => Promise<boolean> }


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
  /** "Was this you?" outcome, if the credited person answered: ratified / disputed (→ exception key) / rule. */
  answer: PublicAnswer | null;
  /** D7: when the approval step was decided, and when the change was created (ISO, '' if unknown). */
  completedAt: string; createdAt: string;
}

export function toPageRow(r: StoredRow, answer: PublicAnswer | null = null): PageRow {
  const credited = r.credited ? (r.credited.displayName || (r.credited.accountType === 'app' ? 'an app account' : 'a person')) + (r.credited.accountType === 'app' ? ' (app)' : '') : '—';
  const vote = r.recordedVote === null ? '—'
    : r.recordedVote === 'absent' ? 'no vote recorded'
    : r.recordedVote === 'not-visible' ? 'not visible on this read'
    : `${r.recordedVote}${r.voteSource === 'snapshot' ? ' (approval-time snapshot)' : ''}`;
  return {
    key: r.key, verdict: r.verdict, label: r.label, red: r.verdict === 'GHOST' || r.verdict === 'GHOST_NO_SNAPSHOT',
    credited, recordedVote: vote, sentence: r.sentence, action: r.action, requestType: r.requestTypeName ?? r.evidence.requestType ?? '—', scannedAt: r.scannedAt,
    answer, completedAt: r.completedAt ?? '', createdAt: r.createdAt ?? '',
  };
}

export function sortRows(rows: PageRow[]): PageRow[] {
  return [...rows].sort((a, b) => SEVERITY[b.verdict] - SEVERITY[a.verdict] || a.key.localeCompare(b.key, 'en', { numeric: true }));
}

export async function pageData(deps: Deps, v: Viewer, payload?: { period?: unknown }) {
  const acc = await access(deps, v);
  if (!acc.allowed) return NOT_ALLOWED;
  const ledger = await deps.store.get<{ scanId: string; at: string; keys: string[] }>(K.ledger);
  const state = await deps.store.get<ScanState>(K.scanState);
  // D7 (P0 4): the viewer's period, on the approval-completed date. A bad period falls back to all dates with a sentence.
  const pp = parsePeriod(payload?.period ?? null);
  const period = pp.ok ? pp.period : null;
  const scanned = await loadRows(deps, ledger?.keys);
  const fp = filterPeriod(scanned, period);
  const rows = fp.rows;
  const counts = countRows(rows);
  const answers = await answersFor(deps, rows);
  const health = (await deps.store.get<Health>(K.health)) ?? { build: APP_BUILD, mode: 'trigger snapshot + asApp re-read (scheduled hourly)' };
  health.build = APP_BUILD; // the running build, not the one that wrote the last scan (D6: one version string)
  health.trigger = (await deps.store.get<TriggerHealth>(K.trigger)) ?? { events: 0, snapshots: 0 };
  const schedule = (await deps.store.get<ScheduleHealth>(K.schedule)) ?? null;
  const cfg = await getConfig(deps);
  return {
    allowed: true as const,
    admin: acc.admin,
    countsLine: ledger ? countsLine(counts) : 'No scan yet.',
    counts,
    rows: sortRows(rows.map((r) => toPageRow(r, answers.get(r.key) ?? null))),
    answered: { ratified: [...answers.values()].filter((a) => a.status === 'ratified').length, disputed: [...answers.values()].filter((a) => a.status === 'disputed').length, rule: [...answers.values()].filter((a) => a.status === 'rule').length },
    health,
    scan: state ? { phase: state.phase, done: state.cursor, total: state.queue.length, failure: state.failure ?? null } : null,
    schedule,
    live: (await deps.store.get<LivePulse>(K.live)) ?? null,
    mcpCalls: acc.admin ? ((await deps.store.get<{ calls: unknown[] }>(K.mcpLog))?.calls ?? []) : [],
    config: { periodDays: cfg.periodDays },
    period: period ? { from: period.from, to: period.to, label: period.label, basis: PERIOD_BASIS_WORDS, scanned: scanned.length, undated: fp.undated, byCreated: fp.byCreated } : null,
    periodError: pp.ok ? null : pp.sentence,
    population: populationWords(cfg, await deps.store.get<Catalog>(K.catalog), health.lastScan),
    // D8 (P0 8): said per period. A cap or a scan window only warns when this period may be missing changes.
    truncated: health.lastScan?.truncated ? { at: health.lastScan.maxIssues ?? cfg.maxIssues, ...covOf(health.lastScan, period) } : null,
    coverage: health.lastScan ? covOf(health.lastScan, period) : null,
    viewers: acc.admin ? await getViewers(deps) : [],
  };
}

/** D6: the open page polls this every few seconds; one KVS read, no Jira call. */
function covOf(last: NonNullable<Health['lastScan']>, period: Period | null) {
  const c = coverage(last, period);
  return { complete: c.complete, sentence: c.sentence, ...(c.readFrom ? { readFrom: c.readFrom } : {}), ...(c.windowFrom ? { windowFrom: c.windowFrom } : {}) };
}

export async function pulse(deps: Deps, v: Viewer) {
  const acc = await access(deps, v);
  if (!acc.allowed) return NOT_ALLOWED;
  return { allowed: true as const, live: (await deps.store.get<LivePulse>(K.live)) ?? null };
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
  return { ok: true, sentence: n ? `Scan window saved: changes updated in the last ${n} days. It applies from the next scan.` : 'Scan window saved: all time. It applies from the next scan.' };
}

export interface ScheduleHealth { runs: number; firstRunAt?: string; lastStartAt?: string; lastEndAt?: string; last?: { phase: string; done: number; total: number } ; recent?: string[] }

/** Issue panel: the row for this change; "Was this you?" for the credited person on a ghost row, with the answer once given. */
export async function panelData(deps: Deps, v: Viewer, issueKey: string | undefined) {
  if (!issueKey) return { show: false, sentence: 'No work item in view.' };
  const row = await deps.store.get<StoredRow>(K.row(issueKey));
  const acc = await access(deps, v);
  const isCredited = !!row?.credited && !!v.accountId && row.credited.accountId === v.accountId;
  if (!acc.allowed && !isCredited) return { show: false, sentence: 'Ghost Approval results are shown to the people on its viewer list.' };
  if (!row) return { show: true, sentence: 'Not scanned yet. The hourly re-check will classify this change if it is in the population.' };
  const stored = await deps.store.get<StoredAnswer>(K.answer(issueKey));
  const answer = stored && stored.transitionId === (row.evidence.approvalTransitionId ?? 'unknown') ? toPublic(stored) : null;
  const pr = toPageRow(row, answer);
  const askYou = isCredited && pr.red;
  return {
    show: true, row: pr,
    wasThisYou: askYou ? {
      question: 'Jira credits you with this approval, but your own vote is not recorded as approved. Was this you?',
      options: (Object.keys(ANSWERS) as (keyof typeof ANSWERS)[]).map((k) => ({ value: k, label: ANSWERS[k].label })),
      answered: answer,
    } : null,
  };
}

/** JiraDate {iso8601, epochMillis} → ISO string for the UI (it parses strings only). */
function isoOf(d: { iso8601?: string; epochMillis?: number } | undefined): string | null {
  if (!d) return null;
  if (Number.isFinite(d.epochMillis)) return new Date(d.epochMillis!).toISOString();
  const t = Date.parse(String(d.iso8601 ?? ''));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** Detail for one row (Custom UI "B" view): the stored row plus the approval-time snapshot facts. Reads storage only. */
export async function rowDetail(deps: Deps, v: Viewer, key: unknown) {
  const acc = await access(deps, v);
  if (!acc.allowed) return NOT_ALLOWED;
  const k = String(key ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,9}$/.test(k)) return { ok: false, sentence: 'That is not a work item key.', action: 'Open a change from the list.' };
  const row = await deps.store.get<StoredRow>(K.row(k));
  if (!row) return { ok: false, sentence: 'This change is not in the last scan.', action: 'Run a scan, then open it again.' };
  const stored = await deps.store.get<StoredAnswer>(K.answer(k));
  const answer = stored && stored.transitionId === (row.evidence.approvalTransitionId ?? 'unknown') ? toPublic(stored) : null;
  const snap = (await snapshotsFor(deps, k)).find((s) => s.changelogId === row.evidence.approvalTransitionId) ?? null;
  const step = snap?.steps.find((s) => s.id === row.evidence.approvalStepId) ?? null;
  return {
    ok: true, row: toPageRow(row, answer),
    detail: {
      transitionId: row.evidence.approvalTransitionId ?? null,
      // Event time of the approval transition (≈ History created, measured 0.8–2.7 s later in spike 1).
      transitionAt: snap?.at ?? null, statusFrom: snap?.statusFrom ?? null, statusTo: snap?.statusTo ?? null,
      stepName: step?.name ?? null, finalDecision: step?.finalDecision ?? null, stepCompletedAt: isoOf(step?.completedDate),
      approverCount: step ? step.approvers.length : null,
      votedCount: step ? step.approvers.filter((a) => a.approverDecision !== 'pending').length : null,
      snapshotAt: snap?.storedAt ?? null, voteSource: row.voteSource, notes: row.evidence.notes,
      raw: row,
    },
  };
}
