// The PLAN §7 error table with the D1 amendments (§9.6), as data, plus the copy for every reason code.
// Rule: the UI shows `sentence` + `action` from here; it never shows a raw err.message or Jira errorMessage (claim C8).
import type { ApprovalsRead } from './jira.ts';
import type { NoRecordKind, ReasonCode, VerdictClass } from './types.ts';

export interface ErrorTableRow {
  /** What was observed on the approvals read. */
  match: string;
  reason: ReasonCode;
  verdict: VerdictClass;
  noRecordKind?: NoRecordKind;
  /** Where the row came from. */
  source: string;
}

export const ERROR_TABLE: readonly ErrorTableRow[] = [
  { match: '200, size 0 (values: [])', reason: 'no_approval_step', verdict: 'NO_APPROVAL_RECORD', noRecordKind: 'no_approval_step', source: 'PLAN §9.6; D1 Q2 n = 14' },
  { match: '404 sd.customerview.error.vpOriginMissing', reason: 'not_service_request', verdict: 'NO_APPROVAL_RECORD', noRecordKind: 'not_service_request', source: 'PLAN §7, §9.6; D1 Q2 n = 2' },
  { match: '401 / 403', reason: 'no_access', verdict: 'NOT_MEASURED', source: 'PLAN §7' },
  { match: '403 sd.jsm.agent.servicedesk.error.project.nopermission.galaxia (asUser fallback only)', reason: 'no_access_as_user', verdict: 'NOT_MEASURED', source: 'PLAN §9.6; D1 Q1' },
  // D13 (r4 hound D3): a 404 says only "not found". Jira answers 404 for a deleted change, a moved one and one the app may
  // not see (issue security, permissions) alike, so the row no longer asserts a deletion.
  { match: '404 (any other)', reason: 'not_found', verdict: 'NOT_MEASURED', source: 'PLAN §7; D13' },
  { match: '429', reason: 'rate_limited', verdict: 'NOT_MEASURED', source: 'PLAN §7' },
  { match: '5xx / timeout (status 0)', reason: 'not_measured_this_time', verdict: 'NOT_MEASURED', source: 'PLAN §7' },
  { match: 'anything else', reason: 'unmapped', verdict: 'NOT_MEASURED', source: 'PLAN §7' },
];

const GALAXIA = 'sd.jsm.agent.servicedesk.error.project.nopermission.galaxia';

/** Maps a non-ok approvals read to its table row. Pure; reads only status and i18nKey. */
export function errorRowFor(read: Exclude<ApprovalsRead, { kind: 'ok' }>): ErrorTableRow {
  const pick = (r: ReasonCode): ErrorTableRow => ERROR_TABLE.find((row) => row.reason === r)!;
  if (read.kind === 'no-request-type') return pick('not_service_request');
  const { status, i18nKey } = read;
  if (status === 404 && i18nKey === 'sd.customerview.error.vpOriginMissing') return pick('not_service_request');
  if (status === 403 && i18nKey === GALAXIA) return pick('no_access_as_user');
  if (status === 401 || status === 403) return pick('no_access');
  if (status === 404) return pick('not_found');
  if (status === 429) return pick('rate_limited');
  if (status === 0 || (status >= 500 && status <= 599)) return pick('not_measured_this_time');
  return pick('unmapped');
}

export interface CopyVars {
  /** Display name of the credited account; falls back to a neutral phrase. */
  name: string;
  key: string;
  requestType: string;
  required: string;
  approved: string;
  /** D8: approval step name and the change's current status, for the "went ahead" row. */
  step: string;
  status: string;
  /** D10: for the time-order row: the status the change first moved into, when (UTC), and when the step was approved (UTC). */
  implStatus?: string;
  implAt?: string;
  approvedAt?: string;
}

type Template = (v: CopyVars) => string;
export interface ReasonCopy { sentence: Template; action: Template }

// D10 (build-r3 P0 7, hound ADV-05-2): the old line stopped at "If the answer is no, open an exception item", which read
// as if a Yes closed the matter (an outside MCP agent duly wrote "No further action is needed").
const ASK: Template = (v) => `Ask ${v.name} "Was this you?" on ${v.key}. If the answer is no, open an exception item. A Yes is self-attested and does not clear it: the change manager still records a disposition.`;
const RECHECK: Template = () => 'Nothing to do now: the scheduled re-check reads it again.';

/** Copy for every reason code. PLAN §9.2: "pending" only when a full list shows it; otherwise "No vote ... is recorded". */
export const REASON_COPY: Record<ReasonCode, ReasonCopy> = {
  person_vote_recorded: { sentence: (v) => `Jira credits ${v.name} with the approval, and ${v.name}'s own approved vote is recorded. An agent acting on ${v.name}'s account would look the same.`, action: () => 'No action needed.' },
  app_author: { sentence: (v) => `An app account (${v.name}) moved this change past approval. No person is credited.`, action: () => 'Make sure the rule or app that approves this change type is documented as an approved control.' },
  ghost_vote_pending: { sentence: (v) => `Jira credits ${v.name} with the approval. ${v.name}'s own vote is still pending.`, action: ASK },
  ghost_vote_declined: { sentence: (v) => `Jira credits ${v.name} with the approval. ${v.name}'s own vote is recorded as declined.`, action: ASK },
  ghost_vote_absent: { sentence: (v) => `Jira credits ${v.name} with the approval. No vote from ${v.name} is recorded.`, action: ASK },
  ghost_no_snapshot: { sentence: (v) => `Jira credits ${v.name} with the approval. No vote from ${v.name} is recorded on this read. Decided votes showed on this kind of read in every case measured (2 of 2), so treat it as a ghost. A later "Yes" from ${v.name} is self-attested, not approval evidence.`, action: ASK },
  not_service_request: { sentence: () => 'Not a service request: no approval record exists.', action: () => 'If this change needs approval, raise it through a request type that has an approval step.' },
  no_approval_step: { sentence: () => 'No approval step on this request.', action: () => 'If this change type needs approval, add an approval step to its workflow, or mark its request type as a standard change.' },
  standard_change: { sentence: (v) => `Standard change: "${v.requestType}" is on your pre-approved list, so no approval step is expected.`, action: () => 'Confirm once a quarter that the standard-change list is still current.' },
  required_votes_unmet: { sentence: (v) => `Jira shows this step approved with ${v.approved} of ${v.required} required votes recorded.`, action: () => 'Check the workflow approval condition for this step, then re-check this change.' },
  required_votes_unknown: { sentence: () => 'The approval condition for this step could not be read, so the number of required votes is unknown.', action: () => 'Check the workflow approval condition for this step, then re-check this change.' },
  author_type_unknown: { sentence: () => 'The account that moved this change past approval has no readable account type, so it is not known whether a person acted.', action: () => 'Open the change History and check who moved it out of the approval status.' },
  actor_records_disagree: { sentence: () => 'The History author and the approval-time event name different kinds of actor for the same transition.', action: () => 'Open the change History and the automation audit log for that time, then re-check this change.' },
  votes_records_disagree: { sentence: (v) => `The re-read and the approval-time snapshot disagree about ${v.name}'s vote.`, action: () => 'Re-check this change; if they still disagree, review the approval by hand.' },
  approver_list_filtered: { sentence: (v) => `This read shows only the approvers who decided, and it is not known whether the step uses approver groups, so ${v.name}'s vote can't be confirmed.`, action: () => 'Set the step type for this request type, or wait for the next approval-time snapshot.' },
  transition_not_found: { sentence: () => 'The approval step is approved, but no status change in History lines up with the approval time.', action: () => 'Open the change History and check who moved it out of the approval status.' },
  step_not_in_reread: { sentence: () => 'The approval step from the approval-time snapshot is missing from the current approvals record.', action: () => 'Review this change by hand; the approvals record may have been reset.' },
  // D7 (build-r1 P0 10, seat 13 hidden target): copy only, no new rule (seat 17 F7: scope creep). The app does not read
  // History for an undecided step, so it tells the auditor what to check instead of "nothing to do".
  step_pending: { sentence: () => 'The approval step is still pending, so there is no approval to attribute yet.', action: () => 'If work on this change has already started, it is going ahead without an approval: open its History, and if it moved out of the approval status, test it as a change-approval exception. Otherwise nothing to do; the hourly re-check reads it again.' },
  step_declined: { sentence: () => 'The approval step was declined, so there is no approval to attribute.', action: () => 'If the change went ahead anyway (its History shows a move out of the approval status), test it as a change-approval exception. Otherwise no action is needed.' },
  // D8 (P0 5, seats 05/13/08): the two gap rows the deepest twin has, from data the scan already reads (status and
  // reporter come with the population search). No rule engine beyond these two.
  proceeded_while_pending: { sentence: (v) => `The "${v.step}" approval step is still pending, but the change is already in "${v.status}": it went ahead without an approval.`, action: () => 'Test it as a change-approval exception: open its History to see who moved it out of the approval status, and when.' },
  proceeded_while_declined: { sentence: (v) => `The "${v.step}" approval step was declined, but the change is in "${v.status}": it went ahead anyway.`, action: () => 'Test it as a change-approval exception: open its History to see who moved it on after the decline, and when.' },
  self_approved: { sentence: (v) => `Jira credits ${v.name} with the approval and ${v.name}'s own approved vote is recorded, but ${v.name} also reported this change: the person who raised it approved it.`, action: () => 'If your change policy does not let a requester approve their own change, test it as a segregation-of-duties exception.' },
  // D10 (build-r3 P0 5, seats 01/05/13/17): two more rows from records the scan already holds. Time order comes from
  // the History read for the approval transition; "no approval step" uses the status that came with the search.
  approved_after_start: { sentence: (v) => `This change first moved into "${v.implStatus}" on ${v.implAt}, and its approval step was approved on ${v.approvedAt}: it was approved after it went ahead.`, action: () => 'Test it as a change-approval exception: an approval decided after implementation started is not a prior approval. Open its History to see who moved it on, and when.' },
  no_approval_step_implemented: { sentence: (v) => `No approval step on this request, and the change is in "${v.status}": it was implemented with no approval on record.`, action: (v) => `If "${v.requestType}" is a pre-approved kind of change, mark that request type as a standard change in Settings. Otherwise test it as a change-approval exception.` },
  approvals_not_read: { sentence: () => 'The approvals record was not read for this change, so no verdict is given. An approval-time snapshot alone is not enough.', action: RECHECK },
  changelog_not_read: { sentence: () => 'The change History was not read, so who Jira credits is unknown.', action: RECHECK },
  // D16 (r4 hound; ITO-173 answered 403 once on 2026-12-01 and never again): one refused read is said about that change.
  // The old sentence ("The app can't read approvals in this project") claimed more than one 401/403 shows.
  no_access: { sentence: () => "Jira refused the app's read of this change's approvals record (401 or 403). That is one refused read: the app cannot tell from it whether the whole project is closed to it.", action: () => "Nothing to do now: the scheduled re-check reads it again. If the same answer comes back on many changes of one space, ask a Jira admin to check the app's access to that space." },
  no_access_as_user: { sentence: () => "Your own Jira account can't open this service space, so the licensed fallback read was refused.", action: () => 'Use the app page, which reads as the app, or ask an admin for access to the space.' },
  not_found: { sentence: () => 'Jira answered 404 (not found) for this change: it was deleted, moved, or is hidden from the app. The app cannot tell which.', action: () => 'Open the change in Jira to see which. It stays in the scan ledger as Not measured until it can be read again.' },
  rate_limited: { sentence: () => 'Jira asked the app to slow down. Re-checking shortly.', action: RECHECK },
  not_measured_this_time: { sentence: () => 'Not measured this time: Jira did not answer.', action: RECHECK },
  unmapped: { sentence: () => 'Not measured: Jira returned an answer the app does not recognise.', action: () => 'The response is logged as UNMAPPED. Re-check later; if it repeats, report it.' },
};
