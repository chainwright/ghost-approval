// Pure classifier. Input: plain Jira records. Output: one Row. No Forge, no network, no clock, no platform imports.
import type { ApprovalStep, ApprovalsView, ChangelogEntry, JiraDate } from './jira.ts';
import type {
  ApprovalSnapshot, ApprovalTransition, ClassifyInput, RawChangeRecords, ReasonCode, RecordedVote, Row, StepType, VerdictClass, NoRecordKind,
} from './types.ts';
import { REASON_COPY, errorRowFor } from './errors.ts';

/** Views that list every approver, pending ones included (D1 Q1). asApp/asUser do so only on user-field steps. */
const FULL_VIEWS: ReadonlySet<ApprovalsView> = new Set<ApprovalsView>(['admin-rest', 'trigger-event']);

/** The approval transition is the first status change at or just after the step's completedDate. Measured lag 0.11–0.18 s (n = 40). */
export const TRANSITION_WINDOW_MS = { before: 1_000, after: 10_000 } as const;

export function parseJiraTime(s: string): number {
  // Jira writes "2026-11-29T06:04:56.261-0500"; add the colon so every engine parses the offset.
  return Date.parse(s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
}

function stepCompletedMs(step: ApprovalStep): number | undefined {
  const d: JiraDate | undefined = step.completedDate;
  if (!d) return undefined;
  if (Number.isFinite(d.epochMillis)) return d.epochMillis;
  const t = parseJiraTime(d.iso8601);
  return Number.isFinite(t) ? t : undefined;
}

export function findApprovalTransition(changelog: readonly ChangelogEntry[], step: ApprovalStep): ApprovalTransition | null {
  const done = stepCompletedMs(step);
  if (done === undefined) return null;
  let best: { e: ChangelogEntry; t: number } | null = null;
  for (const e of changelog) {
    const status = e.items.find((i) => i.field === 'status');
    if (!status) continue;
    const t = parseJiraTime(e.created);
    if (!Number.isFinite(t) || t < done - TRANSITION_WINDOW_MS.before || t > done + TRANSITION_WINDOW_MS.after) continue;
    if (!best || t < best.t) best = { e, t };
  }
  if (!best) return null;
  const { e } = best;
  const status = e.items.find((i) => i.field === 'status')!;
  const author = e.author;
  const t: ApprovalTransition = {
    changelogId: e.id,
    author: author
      ? { accountId: author.accountId, ...(author.displayName !== undefined ? { displayName: author.displayName } : {}), ...(author.accountType !== undefined ? { accountType: author.accountType } : {}) }
      : { accountId: '', accountType: 'unknown' },
    at: e.created,
  };
  if (status.fromString != null) t.fromStatus = status.fromString;
  if (status.toString != null) t.toStatus = status.toString;
  return t;
}

/** Fallback when the Forge layer has no request-type config: which approver field was set in History. */
export function inferStepType(changelog: readonly ChangelogEntry[]): StepType {
  let type: StepType = 'unknown';
  for (const e of changelog) for (const i of e.items) {
    const set = (i.toString ?? '').replace(/[[\]\s]/g, '') !== '';
    if (i.field === 'Approver groups' && set) type = 'group';
    else if (i.field === 'Approvers' && set && type !== 'group') type = 'user';
  }
  return type;
}

/** Locate approval transitions and the matching snapshot. Pure. */
export function prepareInput(raw: RawChangeRecords): ClassifyInput {
  const input: ClassifyInput = { key: raw.key };
  if (raw.approvals) input.approvals = raw.approvals;
  if (raw.requestType) input.requestType = raw.requestType;
  if (raw.standardChangeRequestTypes) input.standardChangeRequestTypes = raw.standardChangeRequestTypes;
  if (raw.requiredVotes !== undefined) input.requiredVotes = raw.requiredVotes;
  if (raw.currentStatus) input.currentStatus = raw.currentStatus;
  if (raw.reporter?.accountId) input.reporter = raw.reporter;
  input.stepType = raw.stepType ?? (raw.changelog ? inferStepType(raw.changelog) : 'unknown');
  const ev = raw.event;
  if (ev?.approvalsField && ev.approvalsField.length > 0) {
    const snap: ApprovalSnapshot = { steps: ev.approvalsField };
    if (ev.changelog?.id) snap.changelogId = ev.changelog.id;
    const actor = ev.associatedUsers.find((u) => u.accountId === ev.atlassianId) ?? ev.associatedUsers[0];
    if (actor) snap.actor = { accountId: actor.accountId, accountType: actor.accountType };
    input.snapshot = snap;
  }
  if (raw.changelog) {
    const steps = raw.approvals?.kind === 'ok' ? raw.approvals.steps : (input.snapshot?.steps ?? []);
    const map: Record<string, ApprovalTransition | null> = {};
    for (const s of steps) if (s.finalDecision === 'approved') map[s.id] = findApprovalTransition(raw.changelog, s);
    input.transitions = map;
    input.firstImplementation = findFirstImplementation(raw.changelog, steps.map((s) => s.name));
  }
  return input;
}

/**
 * D10 (P0 5): the earliest History entry that moved the change into a status whose name reads like implementation
 * (the same name rule as "went ahead"), leaving out any status that is an approval step's own name. Pure.
 */
export function findFirstImplementation(changelog: readonly ChangelogEntry[], stepNames: readonly string[] = []): { at: string; status: string; changelogId: string } | null {
  const own = new Set(stepNames.map((n) => n.trim().toLowerCase()));
  let best: { at: string; status: string; changelogId: string; t: number } | null = null;
  for (const e of changelog) {
    const to = e.items.find((i) => i.field === 'status')?.toString;
    if (!to || own.has(to.trim().toLowerCase()) || !IMPLEMENTATION_STATUS.test(to)) continue;
    const t = parseJiraTime(e.created);
    if (!Number.isFinite(t)) continue;
    if (!best || t < best.t) best = { at: e.created, status: to.trim(), changelogId: e.id, t };
  }
  return best ? { at: best.at, status: best.status, changelogId: best.changelogId } : null;
}

/** "2026-11-03 09:15 UTC" from epoch ms. Pure: formats a time that came in with the records. */
function utcMinute(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * D10 (P0 5): was every approval decided only after the change had already moved into implementation? True when the
 * first move into an implementation-like status is earlier than the earliest approved step's completedDate, by more
 * than the transition window (so the approval's own transition into "Awaiting implementation" never counts). A change
 * approved once before it started and re-approved later is not flagged: the earliest approval is the one compared.
 */
export function approvedAfterStart(input: ClassifyInput): { implMs: number; approvedMs: number; status: string } | null {
  const fi = input.firstImplementation;
  if (!fi || input.approvals?.kind !== 'ok') return null;
  const implMs = parseJiraTime(fi.at);
  if (!Number.isFinite(implMs)) return null;
  let approvedMs: number | undefined;
  for (const s of input.approvals.steps) {
    if (s.finalDecision !== 'approved') continue;
    const t = stepCompletedMs(s);
    if (t === undefined) return null; // an approved step without a time: no time order can be stated
    if (approvedMs === undefined || t < approvedMs) approvedMs = t;
  }
  if (approvedMs === undefined) return null;
  return implMs < approvedMs - TRANSITION_WINDOW_MS.before ? { implMs, approvedMs, status: fi.status } : null;
}

// ---------------------------------------------------------------------------------------------------------------

interface StepOutcome {
  verdict: VerdictClass;
  reason: ReasonCode;
  recordedVote: RecordedVote | null;
  voteSource: Row['voteSource'];
  transition: ApprovalTransition | null;
  stepId: string;
  notes: string[];
}

/** Higher = shown first. A row with several approved steps takes its most severe step. */
const SEVERITY: Record<VerdictClass, number> = {
  GHOST: 11, GHOST_NO_SNAPSHOT: 10, PROCEEDED_UNAPPROVED: 9, APPROVED_AFTER_START: 8, SELF_APPROVED: 7, NO_APPROVAL_IMPLEMENTED: 6,
  CANNOT_DETERMINE: 5, NOT_MEASURED: 4, AUTOMATION_APP: 3, NO_APPROVAL_RECORD: 2, STANDARD: 1, PERSON: 0,
};

/**
 * D8 (P0 5): a status name that reads like implementation or later. Jira has no "implementation" flag on a status, so
 * this is a name rule, said on screen as such (JSM's [System] Change workflow: Awaiting implementation, Implementing,
 * Completed). Declined, Canceled and the approval status itself never match.
 */
export const IMPLEMENTATION_STATUS = /implement|deploy|releas|complet/i;
export function proceededPastApproval(currentStatus: string | undefined, stepName: string): boolean {
  if (!currentStatus) return false;
  const s = currentStatus.trim();
  return s.toLowerCase() !== stepName.trim().toLowerCase() && IMPLEMENTATION_STATUS.test(s);
}

function voteOf(step: ApprovalStep, accountId: string): RecordedVote {
  const row = step.approvers.find((a) => a.approver.accountId === accountId);
  return row ? row.approverDecision : 'absent';
}

function classifyStep(input: ClassifyInput, step: ApprovalStep, view: ApprovalsView): StepOutcome {
  const notes: string[] = [];
  const base = { stepId: step.id, notes };
  const transition = input.transitions?.[step.id] ?? null;
  if (!transition) return { ...base, verdict: 'CANNOT_DETERMINE', reason: 'transition_not_found', recordedVote: null, voteSource: null, transition: null };

  // The snapshot counts only when it was taken on this very transition.
  let snap: ApprovalStep | undefined;
  const s = input.snapshot;
  if (s) {
    if (s.changelogId !== undefined && s.changelogId !== transition.changelogId) notes.push(`snapshot from changelog ${s.changelogId} ignored: not the approval transition`);
    else {
      snap = s.steps.find((x) => x.id === step.id);
      if (s.actor && transition.author.accountType && s.actor.accountType !== transition.author.accountType) {
        return { ...base, verdict: 'CANNOT_DETERMINE', reason: 'actor_records_disagree', recordedVote: null, voteSource: null, transition };
      }
    }
  }

  const type = transition.author.accountType;
  if (type === 'app') return { ...base, verdict: 'AUTOMATION_APP', reason: 'app_author', recordedVote: null, voteSource: null, transition }; // C3
  if (type !== 'atlassian' && type !== 'customer') return { ...base, verdict: 'CANNOT_DETERMINE', reason: 'author_type_unknown', recordedVote: null, voteSource: null, transition };

  const who = transition.author.accountId;
  const full = FULL_VIEWS.has(view) || ((view === 'asApp' || view === 'asUser') && input.stepType === 'user');
  const reread = voteOf(step, who);

  if (reread === 'approved') {
    // C6: the re-read wins over the trigger. A decided vote is visible to every reader.
    if (snap && voteOf(snap, who) !== 'approved') notes.push('snapshot showed the vote not yet approved; the re-read shows it approved and wins');
    const req = input.requiredVotes;
    if (req === 'unknown-condition') return { ...base, verdict: 'CANNOT_DETERMINE', reason: 'required_votes_unknown', recordedVote: 'approved', voteSource: view, transition };
    if (typeof req === 'number') {
      const approved = step.approvers.filter((a) => a.approverDecision === 'approved').length;
      if (approved < req) return { ...base, verdict: 'CANNOT_DETERMINE', reason: 'required_votes_unmet', recordedVote: 'approved', voteSource: view, transition, notes: [...notes, `approved=${approved} required=${req}`] };
    }
    // D8 (P0 5): approver = reporter. Only on a row that would otherwise pass; a ghost stays a ghost.
    if (input.reporter && input.reporter.accountId === who) return { ...base, verdict: 'SELF_APPROVED', reason: 'self_approved', recordedVote: 'approved', voteSource: view, transition };
    return { ...base, verdict: 'PERSON', reason: 'person_vote_recorded', recordedVote: 'approved', voteSource: view, transition };
  }

  const ghostReason = (v: RecordedVote): ReasonCode => (v === 'pending' ? 'ghost_vote_pending' : v === 'declined' ? 'ghost_vote_declined' : 'ghost_vote_absent');

  if (reread === 'pending' || reread === 'declined' || full) {
    // C1: the full list (or a visible undecided row) says the credited person's own vote is not approved.
    return { ...base, verdict: 'GHOST', reason: ghostReason(reread), recordedVote: reread, voteSource: view, transition };
  }

  // Filtered read (asApp/asUser), credited person absent.
  if (snap) {
    const sv = voteOf(snap, who);
    if (sv === 'approved') return { ...base, verdict: 'CANNOT_DETERMINE', reason: 'votes_records_disagree', recordedVote: null, voteSource: null, transition };
    return { ...base, verdict: 'GHOST', reason: ghostReason(sv), recordedVote: sv, voteSource: 'snapshot', transition };
  }
  if (input.stepType === 'group') {
    // §9.3: trigger lost + group step → GHOST (no snapshot). Decided votes are visible on this read (D1 n = 2).
    return { ...base, verdict: 'GHOST_NO_SNAPSHOT', reason: 'ghost_no_snapshot', recordedVote: 'absent', voteSource: view, transition };
  }
  return { ...base, verdict: 'CANNOT_DETERMINE', reason: 'approver_list_filtered', recordedVote: 'not-visible', voteSource: view, transition };
}

function render(input: ClassifyInput, o: {
  verdict: VerdictClass; reason: ReasonCode; noRecordKind?: NoRecordKind; credited?: ApprovalTransition['author'] | null;
  recordedVote?: RecordedVote | null; voteSource?: Row['voteSource']; transitionId?: string; stepId?: string; notes?: string[];
  late?: { implMs: number; approvedMs: number; status: string } | null;
}): Row {
  const credited = o.credited ?? null;
  const rt = input.requestType?.name ?? input.requestType?.id ?? '';
  const approved = input.approvals?.kind === 'ok' ? input.approvals.steps.find((s) => s.id === o.stepId)?.approvers.filter((a) => a.approverDecision === 'approved').length ?? 0 : 0;
  const vars = {
    name: credited?.displayName || (credited?.accountType === 'app' ? 'an app' : 'the credited person'),
    key: input.key,
    requestType: rt || 'this request type',
    required: typeof input.requiredVotes === 'number' ? String(input.requiredVotes) : '?',
    approved: String(approved),
    step: (input.approvals?.kind === 'ok' ? input.approvals.steps.find((s) => s.id === o.stepId)?.name : undefined) || 'approval',
    status: input.currentStatus || 'an implementation status',
    implStatus: o.late?.status ?? '',
    implAt: o.late ? utcMinute(o.late.implMs) : '',
    approvedAt: o.late ? utcMinute(o.late.approvedMs) : '',
  };
  const copy = REASON_COPY[o.reason];
  const views: string[] = [];
  if (input.approvals?.kind === 'ok') views.push(input.approvals.view);
  else if (input.approvals) views.push(`approvals ${input.approvals.status}`);
  if (input.snapshot) views.push('snapshot');
  if (input.transitions) views.push('changelog');
  const row: Row = {
    key: input.key,
    verdict: o.verdict,
    reason: o.reason,
    credited,
    recordedVote: o.recordedVote ?? null,
    voteSource: o.voteSource ?? null,
    sentence: copy.sentence(vars),
    action: copy.action(vars),
    evidence: { views, notes: o.notes ?? [] },
  };
  if (o.noRecordKind) row.noRecordKind = o.noRecordKind;
  if (o.transitionId) row.evidence.approvalTransitionId = o.transitionId;
  if (o.stepId) row.evidence.approvalStepId = o.stepId;
  if (input.approvals) row.evidence.approvalsStatus = input.approvals.status;
  if (rt) row.evidence.requestType = rt;
  return row;
}

function isStandard(input: ClassifyInput): boolean {
  const list = input.standardChangeRequestTypes;
  const rt = input.requestType;
  if (!list || !rt?.present) return false;
  return (rt.id !== undefined && list.includes(rt.id)) || (rt.name !== undefined && list.includes(rt.name));
}

export function classify(input: ClassifyInput): Row {
  const a = input.approvals;
  // C4: essential data missing → NOT MEASURED, never PERSON. A snapshot alone is not enough (C6).
  if (!a) return render(input, { verdict: 'NOT_MEASURED', reason: 'approvals_not_read' });
  if (a.kind !== 'ok') {
    const e = errorRowFor(a);
    return render(input, e.noRecordKind ? { verdict: e.verdict, reason: e.reason, noRecordKind: e.noRecordKind } : { verdict: e.verdict, reason: e.reason });
  }
  if (a.steps.length === 0) {
    if (isStandard(input)) return render(input, { verdict: 'STANDARD', reason: 'standard_change' });
    // D10 (P0 5): no approval step, not a standard change, and the change already sits in an implementation-like
    // status (the status came with the population search). An exception row, not context. Unknown status → unchanged.
    if (proceededPastApproval(input.currentStatus, '')) return render(input, { verdict: 'NO_APPROVAL_IMPLEMENTED', reason: 'no_approval_step_implemented', noRecordKind: 'no_approval_step' });
    return render(input, { verdict: 'NO_APPROVAL_RECORD', reason: 'no_approval_step', noRecordKind: 'no_approval_step' });
  }
  const approvedSteps = a.steps.filter((s) => s.finalDecision === 'approved');
  if (approvedSteps.length === 0) {
    const declined = a.steps.some((s) => s.finalDecision === 'declined');
    const last = a.steps[a.steps.length - 1]!;
    // D8 (P0 5): the step is undecided or declined, but the change already sits in an implementation-like status.
    if (proceededPastApproval(input.currentStatus, last.name)) {
      return render(input, { verdict: 'PROCEEDED_UNAPPROVED', reason: declined ? 'proceeded_while_declined' : 'proceeded_while_pending', stepId: last.id });
    }
    return render(input, { verdict: 'CANNOT_DETERMINE', reason: declined ? 'step_declined' : 'step_pending', stepId: last.id });
  }
  if (!input.transitions) return render(input, { verdict: 'NOT_MEASURED', reason: 'changelog_not_read' });

  // A snapshot step that the re-read no longer has: flag, don't guess.
  const notes: string[] = [];
  const snapTaken = input.snapshot && (input.snapshot.changelogId === undefined
    || Object.values(input.transitions).some((t) => t?.changelogId === input.snapshot!.changelogId));
  if (input.snapshot && snapTaken) for (const s of input.snapshot.steps) {
    if (s.finalDecision === 'approved' && !a.steps.some((x) => x.id === s.id)) {
      return render(input, { verdict: 'CANNOT_DETERMINE', reason: 'step_not_in_reread', stepId: s.id });
    }
  }

  const outcomes = approvedSteps.map((s) => classifyStep(input, s, a.view));
  const worst = outcomes.reduce((x, y) => (SEVERITY[y.verdict] > SEVERITY[x.verdict] ? y : x));
  if (outcomes.length > 1) notes.push(`${outcomes.length} approved steps; row shows the most severe`);
  const o: Parameters<typeof render>[1] = {
    verdict: worst.verdict, reason: worst.reason, credited: worst.transition?.author ?? null,
    recordedVote: worst.recordedVote, voteSource: worst.voteSource, stepId: worst.stepId, notes: [...worst.notes, ...notes],
  };
  if (worst.transition) o.transitionId = worst.transition.changelogId;
  // D10 (P0 5): time order. Only a row that would otherwise pass (or be self-approved) is relabelled; a ghost stays a
  // ghost and an open question stays open, with a note.
  const late = approvedAfterStart(input);
  if (late) {
    const said = `approved ${utcMinute(late.approvedMs)}, after the change first moved into "${late.status}" ${utcMinute(late.implMs)}`;
    if (worst.verdict === 'PERSON' || worst.verdict === 'SELF_APPROVED' || worst.verdict === 'AUTOMATION_APP') {
      if (worst.verdict === 'SELF_APPROVED') o.notes = [...(o.notes ?? []), 'also self-approved: the credited person reported this change'];
      if (worst.verdict === 'AUTOMATION_APP') o.notes = [...(o.notes ?? []), 'the approval transition was made by an app account'];
      o.verdict = 'APPROVED_AFTER_START'; o.reason = 'approved_after_start'; o.late = late;
    } else o.notes = [...(o.notes ?? []), `also: ${said}`];
  }
  return render(input, o);
}

/** Convenience: raw records → row. */
export function classifyRecords(raw: RawChangeRecords): Row {
  return classify(prepareInput(raw));
}
