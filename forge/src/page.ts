// Resolvers for the global page and the issue panel. They read only the app's own storage (snapshots + rows written by
// the scan), so the page is fast and makes no Jira or external call on render; "Scan now" is one exception, and (D18)
// a disposition stored without a display name is the other: its account is asked of Jira's user API once, then kept.
// Access: accountIds on the admin-set allow-list, or a Jira admin (checked asUser). ctx.accountType can't detect a Guest
// (measured in spike 1: a Guest's context read "licensed", although Atlassian's docs call Guests unlicensed), so the
// allow-list is by accountId.
import type { Deps } from './ports.ts';
import { APP_BUILD, deployStamp } from './ports.ts';
import { K } from './keys.ts';
import { countRows, countsLine, getConfig, loadRows, queuedOf, readCheck, readRow, runScan, setupOf, unreadWords, type Health, type LivePulse, type ScanState, type StoredRow, type ScanProgress } from './scan.ts';
import { SEVERITY, EXCEPTION_VERDICTS, type VerdictClass } from './core-adapter.ts';
import { snapshotsFor, type TriggerHealth } from './snapshot.ts';
import { ACCOUNT_ID } from './ids.ts';
import { ANSWERS, HOW_CHOICES, HOW_QUESTION, HOW_TEXT_MAX, NEXT_STEP_MANAGER, answersFor, type PublicAnswer, type StoredAnswer, toPublic } from './loop.ts';
import { coverage, filterPeriod, parsePeriod, populationWords, PERIOD_BASIS_WORDS, type Period } from './period.ts';
import type { Catalog } from './settings.ts';
import { canDispose, dispositionsFor, getManagers, isOwnChange, missingNames, needsDisposition, SELF_DISPOSITION, transitionOf, toPublicDisposition, type PublicDisposition, type StoredDisposition } from './disposition.ts';
import { privacyWords, type PrivacyState } from './privacy.ts';
import { candidatesFor, ensureProjects, getRulesState, hasRuleQuestion, questionOf, type RuleFinding, type RulesState } from './rules.ts';
export { ACCOUNT_ID };

export interface Viewer { accountId?: string; isAdmin: () => Promise<boolean> }


export async function getViewers(deps: Deps): Promise<string[]> {
  return (await deps.store.get<{ accountIds: string[] }>(K.viewers))?.accountIds ?? [];
}

export async function access(deps: Deps, v: Viewer): Promise<{ allowed: boolean; admin: boolean }> {
  const admin = await v.isAdmin().catch(() => false);
  // D22: a Jira admin is allowed whatever the lists say, so they are not read for one (the page polls every 4 s, and
  // Forge meters a read of a list nobody has saved yet as 1 KB).
  if (admin) return { allowed: true, admin };
  const list = await getViewers(deps);
  // D9: a change manager on the admin-set list may open the page too (they record dispositions there).
  const manager = !!v.accountId && (await getManagers(deps)).includes(v.accountId);
  return { allowed: manager || (!!v.accountId && list.includes(v.accountId)), admin };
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
  /** D9 (P0 10): identity facts an auditor re-performs from: the credited account id, the History entry and the
   *  approval step the row is about, and every approver's decision as "accountId=decision" (see approverCells). */
  creditedAccountId: string; transitionId: string; stepId: string; approverDecisions: string; approverNames: string;
  /** D9 (P0 9): the change manager's disposition, if one is recorded; needsDisposition = an exception row without one. */
  disposition: PublicDisposition | null; needsDisposition: boolean;
  /** D15 (r4 P0 9): which Automation rules could have made this approval (candidates from the file a Jira admin loaded),
   *  with owner, actor setting and last edit. null on rows with no such question (anything but a ghost or an app approval). */
  rules: RuleFinding | null;
}

/** Every approver's decision as two cells: ids (fingerprinted) and names (for reading). One step:
 *  "step 7 approved: 712020:aaa=approved; 712020:bbb=pending@snapshot 2026-11-29T12:06:14.000Z". Steps are joined by
 *  " | ". "@snapshot <time>" = read from the copy taken at the approval moment; no mark = the app's read at scan time. */
export function approverCells(r: Pick<StoredRow, 'approvers'>): { ids: string; names: string } {
  const steps = r.approvers ?? [];
  const cell = (who: (v: NonNullable<StoredRow['approvers']>[number]['votes'][number]) => string) => steps.map((s) =>
    `step ${s.stepId} ${s.finalDecision}: ${s.votes.map((v) => `${who(v)}=${v.decision}${v.source === 'snapshot' ? `@snapshot ${v.at ?? ''}`.trimEnd() : ''}`).join('; ') || 'no approver listed'}`).join(' | ');
  return { ids: cell((v) => v.accountId), names: cell((v) => v.displayName || v.accountId) };
}

export function toPageRow(r: StoredRow, answer: PublicAnswer | null = null, disposition: PublicDisposition | null = null, rules: RulesState | undefined = undefined): PageRow {
  const ap = approverCells(r);
  const credited = r.credited ? (r.credited.displayName || (r.credited.accountType === 'app' ? 'an app account' : 'a person')) + (r.credited.accountType === 'app' ? ' (app)' : '') : '—';
  const vote = r.recordedVote === null ? '—'
    : r.recordedVote === 'absent' ? 'no vote recorded'
    : r.recordedVote === 'not-visible' ? 'not visible on this read'
    : `${r.recordedVote}${r.voteSource === 'snapshot' ? ' (approval-time snapshot)' : ''}`;
  return {
    key: r.key, verdict: r.verdict, label: r.label, red: r.verdict === 'GHOST' || r.verdict === 'GHOST_NO_SNAPSHOT',
    credited, recordedVote: vote, sentence: r.sentence, action: r.action, requestType: r.requestTypeName ?? r.evidence.requestType ?? '—', scannedAt: r.scannedAt,
    answer, completedAt: r.completedAt ?? '', createdAt: r.createdAt ?? '',
    creditedAccountId: r.credited?.accountId ?? '', transitionId: r.evidence.approvalTransitionId ?? '', stepId: r.evidence.approvalStepId ?? '',
    approverDecisions: ap.ids, approverNames: ap.names,
    disposition, needsDisposition: needsDisposition(r.verdict) && !disposition,
    rules: candidatesFor(questionOf(r), rules),
  };
}

/** D15: on the list a row carries only the short rule line (the candidates come with the row's own detail), so a page
 *  of many app-approved rows does not grow by a rule list per row. */
export function briefRow(p: PageRow): PageRow {
  if (!p.rules) return p;
  const f = p.rules;
  return { ...p, rules: { status: f.status, line: f.line, heading: f.heading, sentence: '', action: '', candidates: [], more: f.candidates.length + f.more, file: null } };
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
  const disps = await dispositionsFor(deps, rows);
  const ruleState = await getRulesState(deps);
  const health = (await deps.store.get<Health>(K.health)) ?? { build: APP_BUILD, mode: 'trigger snapshot + asApp re-read (scheduled hourly)' };
  health.build = APP_BUILD; // the running build, not the one that wrote the last scan (D6: one version string)
  // D13: and which deploy of it is answering (commit · environment version), for the footer.
  const stamp = deployStamp(APP_BUILD, (() => { try { return deps.stamp?.(); } catch { return undefined; } })());
  health.trigger = (await deps.store.get<TriggerHealth>(K.trigger)) ?? { events: 0, snapshots: 0 };
  const schedule = (await deps.store.get<ScheduleHealth>(K.schedule)) ?? null;
  const cfg = await getConfig(deps);
  // D16 (r4 P0 7): changes of the population the last finished scan could not read (no row, or a row left over from an
  // earlier scan), worked out from the rows themselves, so the line goes away as soon as they are read again.
  const rc = ledger && health.lastScan ? readCheck(ledger.keys, scanned, health.lastScan.startedAt) : null;
  return {
    allowed: true as const,
    admin: acc.admin,
    unread: rc && rc.unread.length ? { n: rc.unread.length, total: rc.total, keys: rc.unread.slice(0, 20), sentence: unreadWords({ total: rc.total, n: rc.unread.length, keys: rc.unread }, scanned).page } : null,
    countsLine: ledger ? countsLine(counts) : 'No scan yet.',
    counts,
    rows: sortRows(rows.map((r) => briefRow(toPageRow(r, answers.get(r.key) ?? null, disps.get(r.key) ?? null, ruleState)))),
    // D15: is an Automation rules file loaded (the rows' "which rule?" lines come from it)?
    rulesFile: ruleState ? { fileName: ruleState.fileName, loadedAt: ruleState.loadedAt, total: ruleState.total, approving: ruleState.approving } : null,
    // D9 (P0 9): who may record a disposition, and how many exception rows in view still have none.
    canDispose: acc.admin || await canDispose(deps, v),
    dispositions: { recorded: disps.size, needed: rows.filter((r) => needsDisposition(r.verdict) && !disps.has(r.key)).length },
    // D9 (P0 11): site-wide facts for the "Reproduce it here" card, whatever period is picked.
    site: siteFacts(scanned, v.accountId),
    answered: { ratified: [...answers.values()].filter((a) => a.status === 'ratified').length, disputed: [...answers.values()].filter((a) => a.status === 'disputed').length, rule: [...answers.values()].filter((a) => a.status === 'rule').length },
    health: { ...health, stamp },
    scan: state ? { phase: state.phase, done: state.cursor, total: queuedOf(state), failure: state.failure ?? null, setup: setupOf(state) } : null,
    schedule,
    live: (await deps.store.get<LivePulse>(K.live)) ?? null,
    // D19: what the last personal-data report to Atlassian did (admins only; no name or id in the line).
    privacy: acc.admin ? privacyWords(await deps.store.get<PrivacyState>(K.privacy)) : null,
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

/**
 * D9 (P0 11, seats WOW + 01): what the first screen offers on a site with no ghost yet, from this site's own scan and
 * nothing else: changes waiting for approval right now (step 1 of the recipe), and the latest changes where the credited
 * person's own approved vote is recorded (the board plays on the first of them). Counted over the whole scan, not the
 * period in view. The first one is the viewer's own latest approval when the scan holds one ("land on your own name");
 * otherwise the newest whose approver still has a name in Jira (a deleted account reads "Former user"); otherwise
 * simply the newest.
 * D10 (build-r3 P0 7, hound ADV-05-9): only PERSON rows are the "here they agree" example. A self-approved change, or
 * one approved after it went ahead, is an exception and is never shown as the good case.
 * D10 (P0 6): `lead` is the most serious exception the scan found on the whole site, so a site with no ghost leads with
 * a real finding of its own instead of a zero; `exceptions` is the site-wide count.
 */
export function siteFacts(scanned: StoredRow[], viewerAccountId?: string) {
  let ghost = 0, exceptions = 0;
  let top: StoredRow | undefined;
  const newest = (a?: string, b?: string) => (b ?? '').localeCompare(a ?? '');
  for (const r of scanned) {
    if (r.verdict === 'GHOST' || r.verdict === 'GHOST_NO_SNAPSHOT') ghost += 1;
    if (!EXCEPTION_VERDICTS.includes(r.verdict)) continue;
    exceptions += 1;
    const when = (x: StoredRow) => x.completedAt ?? x.createdAt;
    if (!top || SEVERITY[r.verdict] > SEVERITY[top.verdict] || (SEVERITY[r.verdict] === SEVERITY[top.verdict] && newest(when(top), when(r)) < 0)) top = r;
  }
  const waiting = scanned.filter((r) => r.reason === 'step_pending').sort((a, b) => newest(a.createdAt, b.createdAt)).slice(0, 5)
    .map((r) => ({ key: r.key, requestType: r.requestTypeName ?? '', createdAt: r.createdAt ?? '' }));
  const agreed = scanned.filter((r) => r.verdict === 'PERSON' && r.completedAt && r.credited?.displayName)
    .sort((a, b) => newest(a.completedAt, b.completedAt));
  const first = (viewerAccountId ? agreed.find((r) => r.credited!.accountId === viewerAccountId) : undefined) ?? agreed.find((r) => r.credited!.displayName !== 'Former user') ?? agreed[0];
  const approved = (first ? [first, ...agreed.filter((r) => r !== first)] : []).slice(0, 3)
    .map((r) => ({ key: r.key, credited: r.credited!.displayName!, completedAt: r.completedAt!, requestType: r.requestTypeName ?? '', mine: !!viewerAccountId && r.credited!.accountId === viewerAccountId, newest: r === agreed[0] }));
  const lead = top ? { key: top.key, verdict: top.verdict, label: top.label, sentence: top.sentence, requestType: top.requestTypeName ?? '' } : null;
  return { total: scanned.length, ghost, exceptions, lead, waiting, approved };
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
  const row = await readRow(deps, issueKey);
  const acc = await access(deps, v);
  const isCredited = !!row?.credited && !!v.accountId && row.credited.accountId === v.accountId;
  if (!acc.allowed && !isCredited) return { show: false, sentence: 'Ghost Approval results are shown to the people on its viewer list.' };
  if (!row) return { show: true, sentence: 'Not scanned yet. The hourly re-check will classify this change if it is in the population.' };
  const stored = await deps.store.get<StoredAnswer>(K.answer(issueKey));
  const answer = stored && stored.transitionId === (row.evidence.approvalTransitionId ?? 'unknown') ? toPublic(stored) : null;
  const pr = toPageRow(row, answer, await dispositionOf(deps, row), await rulesFor(deps, row));
  const askYou = isCredited && pr.red;
  return {
    show: true, row: pr,
    wasThisYou: askYou ? {
      question: 'Jira credits you with this approval, but your own vote is not recorded as approved. Was this you?',
      options: (Object.keys(ANSWERS) as (keyof typeof ANSWERS)[]).map((k) => ({ value: k, label: ANSWERS[k].label })),
      answered: answer,
      // D9 (P0 9): the follow-up after "Yes" / "I set up this rule".
      how: answer && answer.howOpen ? { question: HOW_QUESTION, options: (Object.keys(HOW_CHOICES) as (keyof typeof HOW_CHOICES)[]).map((k) => ({ value: k, label: HOW_CHOICES[k] })), max: HOW_TEXT_MAX } : null,
    } : null,
    nextStep: pr.red && answer && answer.answer !== 'no' && !pr.disposition ? NEXT_STEP_MANAGER : null,
  };
}

/** D15: the loaded rules, with this row's project id read from Jira if the app does not hold it yet (one call per
 *  project, then kept). Rows with no "which rule?" question never cause a read. */
async function rulesFor(deps: Deps, row: StoredRow): Promise<RulesState | undefined> {
  if (!hasRuleQuestion(row.verdict)) return undefined;
  const st = await getRulesState(deps);
  return st ? ensureProjects(deps, st, [row.key.split('-')[0]!]) : undefined;
}

async function dispositionOf(deps: Deps, row: StoredRow): Promise<PublicDisposition | null> {
  if (!needsDisposition(row.verdict)) return null;
  const d = await deps.store.get<StoredDisposition>(K.disp(row.key));
  return d && d.transitionId === transitionOf(row) ? toPublicDisposition(d, await missingNames(deps, [d])) : null;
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
  const row = await readRow(deps, k);
  if (!row) return { ok: false, sentence: 'This change is not in the last scan.', action: 'Run a scan, then open it again.' };
  const stored = await deps.store.get<StoredAnswer>(K.answer(k));
  const answer = stored && stored.transitionId === (row.evidence.approvalTransitionId ?? 'unknown') ? toPublic(stored) : null;
  const own = isOwnChange(row, v.accountId);
  const snap = (await snapshotsFor(deps, k)).find((s) => s.changelogId === row.evidence.approvalTransitionId) ?? null;
  const step = snap?.steps.find((s) => s.id === row.evidence.approvalStepId) ?? null;
  return {
    ok: true, row: toPageRow(row, answer, await dispositionOf(deps, row), await rulesFor(deps, row)),
    // D16 (r4 P0 8): the person Jira credits on this row never gets the form; they are told a second person records it.
    canDispose: !own && (acc.admin || await canDispose(deps, v)),
    disposeBlocked: own ? `${SELF_DISPOSITION.sentence} ${SELF_DISPOSITION.action}` : null,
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
