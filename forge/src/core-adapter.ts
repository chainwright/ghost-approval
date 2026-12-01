// The one place the Forge shell touches ../core. Maps raw Jira HTTP answers into the core's record shapes and calls the
// pure classifier. Nothing here calls Jira. No stubs were needed: every export used below exists in core/src/index.ts.
import { classifyRecords, errorRowFor, checkMcpRequest, REASON_COPY } from '../../core/src/index.ts';
import type {
  ApprovalStep, ApprovalsRead, ApprovalsView, ChangelogEntry, RawChangeRecords, Row, StepType, UpdatedIssueEvent, VerdictClass, AccountType,
} from '../../core/src/index.ts';

export { classifyRecords, errorRowFor, checkMcpRequest, REASON_COPY };
export type { ApprovalStep, ApprovalsRead, ChangelogEntry, RawChangeRecords, Row, StepType, VerdictClass, AccountType };

const VP_MISSING = 'sd.customerview.error.vpOriginMissing';

/** GET /rest/servicedeskapi/request/{key}/approval → ApprovalsRead (D1: 200 size 0 = no step; 404 vpOriginMissing = no request type). */
export function toApprovalsRead(status: number, body: any, view: ApprovalsView = 'asApp'): ApprovalsRead {
  if (status === 200) {
    const values = Array.isArray(body?.values) ? (body.values as ApprovalStep[]) : [];
    return { kind: 'ok', status: 200, steps: values.map(normStep), view };
  }
  const i18nKey: string | undefined = body?.i18nErrorMessage?.i18nKey;
  if (status === 404 && i18nKey === VP_MISSING) return { kind: 'no-request-type', status: 404, i18nKey: VP_MISSING };
  return i18nKey ? { kind: 'error', status, i18nKey } : { kind: 'error', status };
}

function normStep(s: any): ApprovalStep {
  const step: ApprovalStep = {
    id: String(s?.id ?? ''),
    name: String(s?.name ?? ''),
    finalDecision: s?.finalDecision === 'approved' || s?.finalDecision === 'declined' ? s.finalDecision : 'pending',
    approvers: Array.isArray(s?.approvers) ? s.approvers.map((a: any) => ({
      approver: { accountId: String(a?.approver?.accountId ?? ''), ...(a?.approver?.displayName ? { displayName: String(a.approver.displayName) } : {}) },
      approverDecision: a?.approverDecision === 'approved' || a?.approverDecision === 'declined' ? a.approverDecision : 'pending',
    })) : [],
  };
  if (s?.completedDate) step.completedDate = s.completedDate;
  if (s?.createdDate) step.createdDate = s.createdDate;
  return step;
}

export function normSteps(v: unknown): ApprovalStep[] {
  return Array.isArray(v) ? v.map(normStep) : [];
}

/** /rest/api/3/issue/{key}/changelog values → ChangelogEntry[] (author.accountType kept: it is the C3 signal). */
export function toChangelog(values: any[]): ChangelogEntry[] {
  return values.map((e) => ({
    id: String(e.id),
    created: String(e.created),
    items: Array.isArray(e.items) ? e.items : [],
    ...(e.author ? { author: { accountId: String(e.author.accountId ?? ''), ...(e.author.displayName ? { displayName: String(e.author.displayName) } : {}), accountType: asAccountType(e.author.accountType) } } : {}),
  }));
}

export function asAccountType(t: unknown): AccountType {
  return t === 'atlassian' || t === 'app' || t === 'customer' ? t : 'unknown';
}

/** A stored trigger snapshot, replayed as the subset of the avi event the core reads. */
export interface Snapshot {
  key: string;
  changelogId: string;
  at: string;
  actor: { accountId: string; accountType: AccountType };
  selfGenerated: boolean;
  statusFrom?: string;
  statusTo?: string;
  fieldId: string;
  steps: ApprovalStep[];
  storedAt: string;
}

export function snapshotToEvent(s: Snapshot): UpdatedIssueEvent {
  return {
    atlassianId: s.actor.accountId,
    associatedUsers: [{ accountId: s.actor.accountId, accountType: s.actor.accountType }],
    selfGenerated: s.selfGenerated,
    changelog: { id: s.changelogId, items: [] },
    customFieldsStatus: 'INCLUDED',
    approvalsField: s.steps,
  };
}

/** Pick the snapshot taken on a status change that is in the changelog (the core ignores a mismatched one anyway). */
export function pickSnapshot(snaps: Snapshot[], changelog: ChangelogEntry[] | undefined): Snapshot | undefined {
  if (snaps.length === 0) return undefined;
  const ids = new Set((changelog ?? []).filter((e) => e.items.some((i) => i.field === 'status')).map((e) => e.id));
  const matching = snaps.filter((s) => ids.has(s.changelogId));
  const pool = matching.length > 0 ? matching : snaps;
  return pool.reduce((a, b) => (a.at >= b.at ? a : b));
}

export interface ClassifyArgs {
  key: string;
  approvals: ApprovalsRead | undefined;
  changelog: ChangelogEntry[] | undefined;
  snapshot: Snapshot | undefined;
  stepType: StepType | undefined;
  requestType: { present: boolean; id?: string; name?: string } | undefined;
  standardChangeRequestTypes: string[] | undefined;
  /** D8 (P0 5): current status name and reporter, from the population read (no extra call). */
  currentStatus?: string;
  reporter?: string;
}

export function classifyChange(a: ClassifyArgs): Row {
  const raw: RawChangeRecords = { key: a.key };
  if (a.approvals) raw.approvals = a.approvals;
  if (a.changelog) raw.changelog = a.changelog;
  if (a.snapshot) raw.event = snapshotToEvent(a.snapshot);
  if (a.stepType) raw.stepType = a.stepType;
  if (a.requestType) raw.requestType = a.requestType;
  if (a.standardChangeRequestTypes && a.standardChangeRequestTypes.length) raw.standardChangeRequestTypes = a.standardChangeRequestTypes;
  if (a.currentStatus) raw.currentStatus = a.currentStatus;
  if (a.reporter) raw.reporter = { accountId: a.reporter };
  return classifyRecords(raw);
}

/** Display order: red rows on top. Mirrors the core's severity. */
export const SEVERITY: Record<VerdictClass, number> = {
  GHOST: 11, GHOST_NO_SNAPSHOT: 10, PROCEEDED_UNAPPROVED: 9, APPROVED_AFTER_START: 8, SELF_APPROVED: 7, NO_APPROVAL_IMPLEMENTED: 6,
  CANNOT_DETERMINE: 5, NOT_MEASURED: 4, AUTOMATION_APP: 3, NO_APPROVAL_RECORD: 2, STANDARD: 1, PERSON: 0,
};

/** D8 (P0 8, seat 02): what counts as an exception, everywhere (page chip, hero, freeze header). A pending step
 *  (Cannot determine) or an unread record (Not measured) is an open question, not an exception. */
// D10 (build-r3 P0 5): + approved after it went ahead (time order) and implemented with no approval step.
export const EXCEPTION_VERDICTS: readonly VerdictClass[] = ['GHOST', 'GHOST_NO_SNAPSHOT', 'PROCEEDED_UNAPPROVED', 'APPROVED_AFTER_START', 'SELF_APPROVED', 'NO_APPROVAL_IMPLEMENTED'];

export const VERDICT_LABEL: Record<VerdictClass, string> = {
  // D10 (P0 8, seat 02 cold test): "no snapshot" said in plain words.
  GHOST: 'Approval not attributable (ghost)', GHOST_NO_SNAPSHOT: 'Approval not attributable (ghost, read after the approval)', CANNOT_DETERMINE: 'Cannot determine', NOT_MEASURED: 'Not measured',
  AUTOMATION_APP: 'Automation (app)', NO_APPROVAL_RECORD: 'No approval record', STANDARD: 'Standard', PERSON: 'Person',
  PROCEEDED_UNAPPROVED: 'Went ahead without approval', SELF_APPROVED: 'Self-approved (approver is the reporter)',
  APPROVED_AFTER_START: 'Approved after it went ahead', NO_APPROVAL_IMPLEMENTED: 'Implemented with no approval step',
};
