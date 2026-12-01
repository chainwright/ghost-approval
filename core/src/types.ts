import type { AccountType, ApprovalStep, ApprovalsRead, ApprovalsView, ChangelogEntry, Decision, UpdatedIssueEvent } from './jira.ts';

/** Verdict column (PLAN §5, D2 brief). One per change. */
export type VerdictClass =
  | 'PERSON'             // the credited person's own approved vote is recorded
  | 'AUTOMATION_APP'     // the approval transition was authored by an accountType "app" (rule default actor, apps)
  | 'GHOST'              // credited to a person whose own vote is not approved while the step is approved
  | 'GHOST_NO_SNAPSHOT'  // same, seen only on an asApp re-read of a group step (trigger lost): the vote is absent
  | 'NO_APPROVAL_RECORD' // 404 vpOriginMissing (not a service request) or 200 size 0 (no approval step)
  | 'CANNOT_DETERMINE'   // records disagree, required votes unmet/unknown, author type unknown, approver list filtered
  | 'NOT_MEASURED'       // essential data missing or unreadable: never PASS (claim C4)
  | 'STANDARD'           // no approval step, and the request type is on the admin's standard-change list
  | 'PROCEEDED_UNAPPROVED' // D8 (P0 5): the step is pending or declined, yet the change sits in an implementation-like status
  | 'SELF_APPROVED'      // D8 (P0 5): the credited person's own approved vote is recorded, and that person is the reporter
  | 'APPROVED_AFTER_START'     // D10 (P0 5): the approval was decided after the change first moved into an implementation-like status
  | 'NO_APPROVAL_IMPLEMENTED'; // D10 (P0 5): no approval step, not a standard change, and the change sits in an implementation-like status

export type NoRecordKind = 'not_service_request' | 'no_approval_step';

/** Step type decides whether an asApp read can be trusted to list pending approvers (D1 Q1). */
export type StepType = 'user' | 'group' | 'unknown';

/** What the record says about the credited person's own vote. */
export type RecordedVote = Decision | 'absent' | 'not-visible';

/** The changelog entry that moved the issue out of the approval status (essential). */
export interface ApprovalTransition {
  changelogId: string;
  author: { accountId: string; displayName?: string; accountType?: AccountType };
  at: string;
  fromStatus?: string;
  toStatus?: string;
}

/** The approvals field captured by avi:jira:updated:issue at the approval transition (full approver list). */
export interface ApprovalSnapshot {
  /** changelog.id carried by the event; a snapshot is used only when it matches the approval transition. */
  changelogId?: string;
  actor?: { accountId: string; accountType: AccountType };
  steps: ApprovalStep[];
}

/** Everything the classifier reads for one change. Built by the Forge layer (or by prepareInput); the core never calls Jira. */
export interface ClassifyInput {
  key: string;
  /** Essential. The render/scheduled re-read of the approvals endpoint. undefined = not read. */
  approvals?: ApprovalsRead;
  /** Essential. Approval transition per approved step id. undefined = changelog not read; null = read, none found. */
  transitions?: Record<string, ApprovalTransition | null>;
  /** Enrichment (essential on group steps when the re-read is filtered, PLAN §9.1). */
  snapshot?: ApprovalSnapshot;
  /** Enrichment. Unknown → an absent vote on a filtered read is CANNOT_DETERMINE. */
  stepType?: StepType;
  /** Enrichment: request type of the change (name shown per row, PLAN §9.5). */
  requestType?: { present: boolean; id?: string; name?: string };
  /** Enrichment: request type ids or names the admin marks as standard (pre-approved) changes. */
  standardChangeRequestTypes?: string[];
  /** Enrichment: votes the workflow condition needs, or 'unknown-condition' when the condition can't be read. */
  requiredVotes?: number | 'unknown-condition';
  /** Enrichment (D8): the change's current status name, from the same population read. Unknown → no "went ahead" row. */
  currentStatus?: string;
  /** Enrichment (D8): the change's reporter, from the same population read. Unknown → no self-approval row. */
  reporter?: { accountId: string };
  /** Enrichment (D10): the first History entry that moved the change into an implementation-like status (a status that
   *  is not an approval step's own). From the changelog already read; null = read, none found; undefined = not looked for. */
  firstImplementation?: { at: string; status: string; changelogId: string } | null;
}

/** Raw records as read from Jira, before the approval transition is located. */
export interface RawChangeRecords {
  key: string;
  approvals?: ApprovalsRead;
  changelog?: ChangelogEntry[];
  event?: UpdatedIssueEvent;
  stepType?: StepType;
  requestType?: ClassifyInput['requestType'];
  standardChangeRequestTypes?: string[];
  requiredVotes?: ClassifyInput['requiredVotes'];
  currentStatus?: string;
  reporter?: { accountId: string };
}

export type ReasonCode =
  | 'person_vote_recorded'
  | 'app_author'
  | 'ghost_vote_pending' | 'ghost_vote_declined' | 'ghost_vote_absent'
  | 'ghost_no_snapshot'
  | 'not_service_request' | 'no_approval_step'
  | 'standard_change'
  | 'required_votes_unmet' | 'required_votes_unknown'
  | 'author_type_unknown' | 'actor_records_disagree' | 'votes_records_disagree'
  | 'approver_list_filtered' | 'transition_not_found' | 'step_not_in_reread'
  | 'step_pending' | 'step_declined'
  | 'proceeded_while_pending' | 'proceeded_while_declined' | 'self_approved'
  | 'approved_after_start' | 'no_approval_step_implemented'
  | 'approvals_not_read' | 'changelog_not_read'
  | 'no_access' | 'no_access_as_user' | 'issue_deleted' | 'rate_limited' | 'not_measured_this_time' | 'unmapped';

/** One row of the result table. */
export interface Row {
  key: string;
  verdict: VerdictClass;
  noRecordKind?: NoRecordKind;
  reason: ReasonCode;
  /** Who Jira credits: the author of the approval transition. */
  credited: ApprovalTransition['author'] | null;
  /** The credited person's own vote as recorded, and where it was read. */
  recordedVote: RecordedVote | null;
  voteSource: ApprovalsView | 'snapshot' | null;
  /** Plain sentence for the UI; never a raw err.message (claim C8). */
  sentence: string;
  action: string;
  evidence: {
    approvalTransitionId?: string;
    approvalStepId?: string;
    approvalsStatus?: number;
    views: string[];
    requestType?: string;
    notes: string[];
  };
}

export type Classify = (input: ClassifyInput) => Row;
