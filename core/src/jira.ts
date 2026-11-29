// Shapes of the Jira records the core reads, as measured on one-atlas-tgca (spikes 4-5, CDE2, D1).
// Only the fields the classifier needs are typed; everything else is ignored.

export type AccountType = 'atlassian' | 'app' | 'customer' | 'unknown';

export interface JiraUser {
  accountId: string;
  displayName?: string;
  accountType?: AccountType;
  active?: boolean;
}

export type Decision = 'approved' | 'declined' | 'pending';

/** One approver row in GET /rest/servicedeskapi/request/{key}/approval or the Approvals (sd-approvals) field. */
export interface ApproverRow {
  approver: JiraUser;
  approverDecision: Decision;
}

/** One approval step. No per-approver "answered at"/"answered by" exists in the API (spike 4/5). */
export interface ApprovalStep {
  id: string;
  name: string;
  finalDecision: Decision;
  canAnswerApproval?: boolean;
  approvers: ApproverRow[];
  createdDate?: JiraDate;
  completedDate?: JiraDate;
}

export interface JiraDate {
  iso8601: string;
  epochMillis: number;
  jira?: string;
  friendly?: string;
}

/** Result of one approvals read. D1: 200 + size 0 for a change without an approval step; 404 vpOriginMissing without a request type. */
export type ApprovalsRead =
  | { kind: 'ok'; status: 200; steps: ApprovalStep[]; view: ApprovalsView }
  | { kind: 'no-request-type'; status: 404; i18nKey: 'sd.customerview.error.vpOriginMissing' }
  | { kind: 'error'; status: number; i18nKey?: string };

/**
 * Who read the record matters (D1): asApp and a non-admin user see a group-derived approver list
 * filtered to approvers who have decided; a site admin and the avi:jira:updated:issue payload see all.
 */
export type ApprovalsView = 'admin-rest' | 'asApp' | 'asUser' | 'trigger-event';

export interface ChangelogItem {
  field: string;
  fieldtype?: string;
  fieldId?: string;
  from?: string | null;
  fromString?: string | null;
  to?: string | null;
  toString?: string | null;
}

export interface ChangelogEntry {
  id: string;
  author?: JiraUser;
  created: string;
  items: ChangelogItem[];
  historyMetadata?: Record<string, unknown>;
}

/** Subset of the avi:jira:updated:issue payload (spike 1 key set; D1 customFieldsStatus = "INCLUDED"). */
export interface UpdatedIssueEvent {
  atlassianId: string;
  associatedUsers: { accountId: string; accountType: AccountType }[];
  selfGenerated: boolean;
  changelog?: { id: string; items: ChangelogItem[] };
  customFieldsStatus?: string;
  /** Value of the sd-approvals field when present in customFields (present on the approval transition, D1 n = 4). */
  approvalsField?: ApprovalStep[] | null;
}
