"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/index.ts
var index_exports = {};
__export(index_exports, {
  mcpClassify: () => mcpClassify,
  onIssueUpdated: () => onIssueUpdated,
  onSchedule: () => onSchedule,
  pageResolver: () => pageResolver,
  panelResolver: () => panelResolver
});
module.exports = __toCommonJS(index_exports);
var import_resolver = __toESM(require("@forge/resolver"), 1);

// src/forge.ts
var import_api = require("@forge/api");
var import_kvs = require("@forge/kvs");

// src/keys.ts
var K = {
  fields: "cfg:fields",
  // FieldIds, cached 24 h
  config: "cfg:scan",
  // ScanConfig (admin-set)
  viewers: "cfg:viewers",
  // { accountIds: string[] } (admin-set allow-list)
  scanState: "scan:state",
  // ScanState (resumable); D12: without the queue
  scanQueue: (scanId, i) => `scan:q:${scanId}:${i}`,
  // D12: the scan's queue, cut by size (KVS value limit)
  scanQueuePrefix: "scan:q:",
  seen: (scanId, from) => `scan:seen:${scanId}:${from}`,
  // D20: read marks of the hourly run (scan.ts SeenPart): changes read again and found unchanged
  seenPrefix: "scan:seen:",
  // D22: kept under the snapshots' prefix on purpose, so the hourly run gets snapshots, digests and dirty marks with one
  // query (Forge meters a read that finds nothing as 1 KB). Work item keys never start with "#" (and "~" is not a valid KVS key character).
  snapMeta: "snap:#",
  sums: "snap:#sums",
  // D22: RowSums, a digest of every row as the hourly run last found it (scan.ts), so it reads no row to compare
  rowDirty: (key) => `snap:#dirty:${key}`,
  // D22: { at }: a row written or removed by anything but the hourly run; its digest is not trusted
  rowDirtyPrefix: "snap:#dirty:",
  ledger: "scan:ledger",
  // { scanId, at, keys: string[] }
  health: "health",
  // Health record (About block)
  trigger: "health:trigger",
  // trigger counters
  schedule: "health:schedule",
  // scheduled-trigger runs (proof the hourly re-check fires)
  mcpLog: "health:mcp",
  privacy: "health:privacy",
  // D19: PrivacyState, the last personal-data report to Atlassian (privacy.ts)
  live: "health:live",
  // D6: last change classified at the approval moment (the page polls it to flip live)          // last rovo:mcp calls: time, caller (shortened), key, outcome
  catalog: "cfg:catalog",
  // request-type catalogue, cached 1 h (Settings + population)
  catalogAt: "cfg:catalog:at",
  // D20: { at } when the catalogue was last read from Jira and found unchanged (the catalogue itself is not written again)
  liveAsk: "live:asked",
  // D18: { asked: {requestTypeId: time}, reads: time[] } bound on catalogue reads by the live path
  snap: (key) => `snap:${key}`,
  answer: (key) => `ans:${key}`,
  // "Was this you?" answer + write-back progress
  answerLock: (key) => `ans-lock:${key}`,
  answerPrefix: "ans:",
  row: (key) => `row:${key}`,
  rowPrefix: "row:",
  managers: "cfg:managers",
  // D9: { accountIds: string[] } change managers who may record dispositions (admin-set)
  people: "people",
  // D9: { names: { [accountId]: displayName } } names looked up for "frozen by" / "disposition by"
  disp: (key) => `disp:${key}`,
  // D9: change-manager disposition of an exception row
  dispPrefix: "disp:",
  rules: "cfg:rules",
  // D15: RulesState, the rules a Jira admin loaded from Automation's export file (approve/decline rules only)
  freezeIndex: "frz-index",
  // D7: { freezes: FreezeMeta[] } newest first (≤ 20)
  freezeChunk: (id, i) => `frz:${id}:${i}`
  // D7: frozen rows, 400 per value (KVS value limit)
};

// src/ids.ts
var ACCOUNT_ID = /^[A-Za-z0-9:_-]{6,128}$/;

// src/ports.ts
var APP_BUILD = "0.21.0-d21";
var ENV_WORDS = { PRODUCTION: "prod", DEVELOPMENT: "dev", STAGING: "staging" };
function deployStamp(build, s) {
  const clean3 = (v, re) => typeof v === "string" && re.test(v) ? v : "";
  const commit = clean3(s?.commit, /^[0-9a-f]{7,40}(\+dirty)?$/) || "commit unknown";
  const envRaw = clean3(s?.env, /^[A-Za-z_-]{1,30}$/);
  const env = envRaw ? ENV_WORDS[envRaw.toUpperCase()] ?? envRaw.toLowerCase() : "environment unknown";
  const version = clean3(s?.version, /^\d+\.\d+\.\d+$/) || "version unknown";
  return { commit, env, version, line: `${build} \xB7 ${commit} \xB7 ${env} ${version}` };
}

// src/fields.ts
var DAY = 24 * 3600 * 1e3;
function pickFields(list, at) {
  const out = { at };
  for (const f of list) {
    const custom = String(f?.schema?.custom ?? "");
    const type = String(f?.schema?.type ?? "");
    if (!out.approvals && (custom.endsWith(":sd-approvals") || type === "sd-approvals")) out.approvals = f.id;
    else if (!out.requestType && (custom.endsWith(":vp-origin") || type === "sd-customerrequesttype")) out.requestType = f.id;
    else if (!out.approverGroups && custom.endsWith(":multigrouppicker") && f.name === "Approver groups") out.approverGroups = f.id;
    else if (!out.approvers && custom.endsWith(":multiuserpicker") && f.name === "Approvers") out.approvers = f.id;
  }
  return out;
}
async function discoverFields(deps, force = false) {
  const cached = await deps.store.get(K.fields);
  if (!force && cached?.approvals && deps.now() - cached.at < DAY) return cached;
  const r = await deps.jira("GET", "/rest/api/3/field");
  if (r.status !== 200 || !Array.isArray(r.body)) {
    deps.log("fields: discovery failed", { status: r.status });
    return cached ?? { at: deps.now(), failed: `status ${r.status}` };
  }
  const ids = pickFields(r.body, deps.now());
  if (ids.approvals) await deps.store.set(K.fields, ids);
  return ids;
}

// ../core/src/errors.ts
var ERROR_TABLE = [
  { match: "200, size 0 (values: [])", reason: "no_approval_step", verdict: "NO_APPROVAL_RECORD", noRecordKind: "no_approval_step", source: "PLAN \xA79.6; D1 Q2 n = 14" },
  { match: "404 sd.customerview.error.vpOriginMissing", reason: "not_service_request", verdict: "NO_APPROVAL_RECORD", noRecordKind: "not_service_request", source: "PLAN \xA77, \xA79.6; D1 Q2 n = 2" },
  { match: "401 / 403", reason: "no_access", verdict: "NOT_MEASURED", source: "PLAN \xA77" },
  { match: "403 sd.jsm.agent.servicedesk.error.project.nopermission.galaxia (asUser fallback only)", reason: "no_access_as_user", verdict: "NOT_MEASURED", source: "PLAN \xA79.6; D1 Q1" },
  // D13 (r4 hound D3): a 404 says only "not found". Jira answers 404 for a deleted change, a moved one and one the app may
  // not see (issue security, permissions) alike, so the row no longer asserts a deletion.
  { match: "404 (any other)", reason: "not_found", verdict: "NOT_MEASURED", source: "PLAN \xA77; D13" },
  { match: "429", reason: "rate_limited", verdict: "NOT_MEASURED", source: "PLAN \xA77" },
  { match: "5xx / timeout (status 0)", reason: "not_measured_this_time", verdict: "NOT_MEASURED", source: "PLAN \xA77" },
  { match: "anything else", reason: "unmapped", verdict: "NOT_MEASURED", source: "PLAN \xA77" }
];
var GALAXIA = "sd.jsm.agent.servicedesk.error.project.nopermission.galaxia";
function errorRowFor(read2) {
  const pick = (r) => ERROR_TABLE.find((row) => row.reason === r);
  if (read2.kind === "no-request-type") return pick("not_service_request");
  const { status, i18nKey } = read2;
  if (status === 404 && i18nKey === "sd.customerview.error.vpOriginMissing") return pick("not_service_request");
  if (status === 403 && i18nKey === GALAXIA) return pick("no_access_as_user");
  if (status === 401 || status === 403) return pick("no_access");
  if (status === 404) return pick("not_found");
  if (status === 429) return pick("rate_limited");
  if (status === 0 || status >= 500 && status <= 599) return pick("not_measured_this_time");
  return pick("unmapped");
}
var ASK = (v) => `Ask ${v.name} "Was this you?" on ${v.key}. If the answer is no, open an exception item. A Yes is self-attested and does not clear it: the change manager still records a disposition.`;
var RECHECK = () => "Nothing to do now: the scheduled re-check reads it again.";
var REASON_COPY = {
  person_vote_recorded: { sentence: (v) => `Jira credits ${v.name} with the approval, and ${v.name}'s own approved vote is recorded. An agent acting on ${v.name}'s account would look the same.`, action: () => "No action needed." },
  app_author: { sentence: (v) => `An app account (${v.name}) moved this change past approval. No person is credited.`, action: () => "Make sure the rule or app that approves this change type is documented as an approved control." },
  ghost_vote_pending: { sentence: (v) => `Jira credits ${v.name} with the approval. ${v.name}'s own vote is still pending.`, action: ASK },
  ghost_vote_declined: { sentence: (v) => `Jira credits ${v.name} with the approval. ${v.name}'s own vote is recorded as declined.`, action: ASK },
  ghost_vote_absent: { sentence: (v) => `Jira credits ${v.name} with the approval. No vote from ${v.name} is recorded.`, action: ASK },
  ghost_no_snapshot: { sentence: (v) => `Jira credits ${v.name} with the approval. No vote from ${v.name} is recorded on this read. Decided votes showed on this kind of read in every case measured (2 of 2), so treat it as a ghost. A later "Yes" from ${v.name} is self-attested, not approval evidence.`, action: ASK },
  not_service_request: { sentence: () => "Not a service request: no approval record exists.", action: () => "If this change needs approval, raise it through a request type that has an approval step." },
  no_approval_step: { sentence: () => "No approval step on this request.", action: () => "If this change type needs approval, add an approval step to its workflow, or mark its request type as a standard change." },
  standard_change: { sentence: (v) => `Standard change: "${v.requestType}" is on your pre-approved list, so no approval step is expected.`, action: () => "Confirm once a quarter that the standard-change list is still current." },
  required_votes_unmet: { sentence: (v) => `Jira shows this step approved with ${v.approved} of ${v.required} required votes recorded.`, action: () => "Check the workflow approval condition for this step, then re-check this change." },
  required_votes_unknown: { sentence: () => "The approval condition for this step could not be read, so the number of required votes is unknown.", action: () => "Check the workflow approval condition for this step, then re-check this change." },
  author_type_unknown: { sentence: () => "The account that moved this change past approval has no readable account type, so it is not known whether a person acted.", action: () => "Open the change History and check who moved it out of the approval status." },
  actor_records_disagree: { sentence: () => "The History author and the approval-time event name different kinds of actor for the same transition.", action: () => "Open the change History and the automation audit log for that time, then re-check this change." },
  votes_records_disagree: { sentence: (v) => `The re-read and the approval-time snapshot disagree about ${v.name}'s vote.`, action: () => "Re-check this change; if they still disagree, review the approval by hand." },
  approver_list_filtered: { sentence: (v) => `This read shows only the approvers who decided, and it is not known whether the step uses approver groups, so ${v.name}'s vote can't be confirmed.`, action: () => "Set the step type for this request type, or wait for the next approval-time snapshot." },
  transition_not_found: { sentence: () => "The approval step is approved, but no status change in History lines up with the approval time.", action: () => "Open the change History and check who moved it out of the approval status." },
  step_not_in_reread: { sentence: () => "The approval step from the approval-time snapshot is missing from the current approvals record.", action: () => "Review this change by hand; the approvals record may have been reset." },
  // D7 (build-r1 P0 10, seat 13 hidden target): copy only, no new rule (seat 17 F7: scope creep). The app does not read
  // History for an undecided step, so it tells the auditor what to check instead of "nothing to do".
  step_pending: { sentence: () => "The approval step is still pending, so there is no approval to attribute yet.", action: () => "If work on this change has already started, it is going ahead without an approval: open its History, and if it moved out of the approval status, test it as a change-approval exception. Otherwise nothing to do; the hourly re-check reads it again." },
  step_declined: { sentence: () => "The approval step was declined, so there is no approval to attribute.", action: () => "If the change went ahead anyway (its History shows a move out of the approval status), test it as a change-approval exception. Otherwise no action is needed." },
  // D8 (P0 5, seats 05/13/08): the two gap rows the deepest twin has, from data the scan already reads (status and
  // reporter come with the population search). No rule engine beyond these two.
  proceeded_while_pending: { sentence: (v) => `The "${v.step}" approval step is still pending, but the change is already in "${v.status}": it went ahead without an approval.`, action: () => "Test it as a change-approval exception: open its History to see who moved it out of the approval status, and when." },
  proceeded_while_declined: { sentence: (v) => `The "${v.step}" approval step was declined, but the change is in "${v.status}": it went ahead anyway.`, action: () => "Test it as a change-approval exception: open its History to see who moved it on after the decline, and when." },
  self_approved: { sentence: (v) => `Jira credits ${v.name} with the approval and ${v.name}'s own approved vote is recorded, but ${v.name} also reported this change: the person who raised it approved it.`, action: () => "If your change policy does not let a requester approve their own change, test it as a segregation-of-duties exception." },
  // D10 (build-r3 P0 5, seats 01/05/13/17): two more rows from records the scan already holds. Time order comes from
  // the History read for the approval transition; "no approval step" uses the status that came with the search.
  approved_after_start: { sentence: (v) => `This change first moved into "${v.implStatus}" on ${v.implAt}, and its approval step was approved on ${v.approvedAt}: it was approved after it went ahead.`, action: () => "Test it as a change-approval exception: an approval decided after implementation started is not a prior approval. Open its History to see who moved it on, and when." },
  no_approval_step_implemented: { sentence: (v) => `No approval step on this request, and the change is in "${v.status}": it was implemented with no approval on record.`, action: (v) => `If "${v.requestType}" is a pre-approved kind of change, mark that request type as a standard change in Settings. Otherwise test it as a change-approval exception.` },
  approvals_not_read: { sentence: () => "The approvals record was not read for this change, so no verdict is given. An approval-time snapshot alone is not enough.", action: RECHECK },
  changelog_not_read: { sentence: () => "The change History was not read, so who Jira credits is unknown.", action: RECHECK },
  // D16 (r4 hound; ITO-173 answered 403 once on 2026-12-01 and never again): one refused read is said about that change.
  // The old sentence ("The app can't read approvals in this project") claimed more than one 401/403 shows.
  no_access: { sentence: () => "Jira refused the app's read of this change's approvals record (401 or 403). That is one refused read: the app cannot tell from it whether the whole project is closed to it.", action: () => "Nothing to do now: the scheduled re-check reads it again. If the same answer comes back on many changes of one space, ask a Jira admin to check the app's access to that space." },
  no_access_as_user: { sentence: () => "Your own Jira account can't open this service space, so the licensed fallback read was refused.", action: () => "Use the app page, which reads as the app, or ask an admin for access to the space." },
  not_found: { sentence: () => "Jira answered 404 (not found) for this change: it was deleted, moved, or is hidden from the app. The app cannot tell which.", action: () => "Open the change in Jira to see which. It stays in the scan ledger as Not measured until it can be read again." },
  rate_limited: { sentence: () => "Jira asked the app to slow down. Re-checking shortly.", action: RECHECK },
  not_measured_this_time: { sentence: () => "Not measured this time: Jira did not answer.", action: RECHECK },
  unmapped: { sentence: () => "Not measured: Jira returned an answer the app does not recognise.", action: () => "The response is logged as UNMAPPED. Re-check later; if it repeats, report it." }
};

// ../core/src/classify.ts
var FULL_VIEWS = /* @__PURE__ */ new Set(["admin-rest", "trigger-event"]);
var TRANSITION_WINDOW_MS = { before: 1e3, after: 1e4 };
function parseJiraTime(s) {
  return Date.parse(s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
}
function stepCompletedMs(step) {
  const d = step.completedDate;
  if (!d) return void 0;
  if (Number.isFinite(d.epochMillis)) return d.epochMillis;
  const t = parseJiraTime(d.iso8601);
  return Number.isFinite(t) ? t : void 0;
}
function findApprovalTransition(changelog, step) {
  const done = stepCompletedMs(step);
  if (done === void 0) return null;
  let best = null;
  for (const e2 of changelog) {
    const status2 = e2.items.find((i) => i.field === "status");
    if (!status2) continue;
    const t2 = parseJiraTime(e2.created);
    if (!Number.isFinite(t2) || t2 < done - TRANSITION_WINDOW_MS.before || t2 > done + TRANSITION_WINDOW_MS.after) continue;
    if (!best || t2 < best.t) best = { e: e2, t: t2 };
  }
  if (!best) return null;
  const { e } = best;
  const status = e.items.find((i) => i.field === "status");
  const author = e.author;
  const t = {
    changelogId: e.id,
    author: author ? { accountId: author.accountId, ...author.displayName !== void 0 ? { displayName: author.displayName } : {}, ...author.accountType !== void 0 ? { accountType: author.accountType } : {} } : { accountId: "", accountType: "unknown" },
    at: e.created
  };
  if (status.fromString != null) t.fromStatus = status.fromString;
  if (status.toString != null) t.toStatus = status.toString;
  return t;
}
function inferStepType(changelog) {
  let type = "unknown";
  for (const e of changelog) for (const i of e.items) {
    const set = (i.toString ?? "").replace(/[[\]\s]/g, "") !== "";
    if (i.field === "Approver groups" && set) type = "group";
    else if (i.field === "Approvers" && set && type !== "group") type = "user";
  }
  return type;
}
function prepareInput(raw) {
  const input = { key: raw.key };
  if (raw.approvals) input.approvals = raw.approvals;
  if (raw.requestType) input.requestType = raw.requestType;
  if (raw.standardChangeRequestTypes) input.standardChangeRequestTypes = raw.standardChangeRequestTypes;
  if (raw.requiredVotes !== void 0) input.requiredVotes = raw.requiredVotes;
  if (raw.currentStatus) input.currentStatus = raw.currentStatus;
  if (raw.reporter?.accountId) input.reporter = raw.reporter;
  input.stepType = raw.stepType ?? (raw.changelog ? inferStepType(raw.changelog) : "unknown");
  const ev = raw.event;
  if (ev?.approvalsField && ev.approvalsField.length > 0) {
    const snap = { steps: ev.approvalsField };
    if (ev.changelog?.id) snap.changelogId = ev.changelog.id;
    const actor = ev.associatedUsers.find((u) => u.accountId === ev.atlassianId) ?? ev.associatedUsers[0];
    if (actor) snap.actor = { accountId: actor.accountId, accountType: actor.accountType };
    input.snapshot = snap;
  }
  if (raw.changelog) {
    const steps = raw.approvals?.kind === "ok" ? raw.approvals.steps : input.snapshot?.steps ?? [];
    const map = {};
    for (const s of steps) if (s.finalDecision === "approved") map[s.id] = findApprovalTransition(raw.changelog, s);
    input.transitions = map;
    input.firstImplementation = findFirstImplementation(raw.changelog, steps.map((s) => s.name));
  }
  return input;
}
function findFirstImplementation(changelog, stepNames = []) {
  const own = new Set(stepNames.map((n) => n.trim().toLowerCase()));
  let best = null;
  for (const e of changelog) {
    const to = e.items.find((i) => i.field === "status")?.toString;
    if (!to || own.has(to.trim().toLowerCase()) || !IMPLEMENTATION_STATUS.test(to)) continue;
    const t = parseJiraTime(e.created);
    if (!Number.isFinite(t)) continue;
    if (!best || t < best.t) best = { at: e.created, status: to.trim(), changelogId: e.id, t };
  }
  return best ? { at: best.at, status: best.status, changelogId: best.changelogId } : null;
}
function utcMinute(ms2) {
  return `${new Date(ms2).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
function approvedAfterStart(input) {
  const fi = input.firstImplementation;
  if (!fi || input.approvals?.kind !== "ok") return null;
  const implMs = parseJiraTime(fi.at);
  if (!Number.isFinite(implMs)) return null;
  let approvedMs;
  for (const s of input.approvals.steps) {
    if (s.finalDecision !== "approved") continue;
    const t = stepCompletedMs(s);
    if (t === void 0) return null;
    if (approvedMs === void 0 || t < approvedMs) approvedMs = t;
  }
  if (approvedMs === void 0) return null;
  return implMs < approvedMs - TRANSITION_WINDOW_MS.before ? { implMs, approvedMs, status: fi.status } : null;
}
var SEVERITY = {
  GHOST: 11,
  GHOST_NO_SNAPSHOT: 10,
  PROCEEDED_UNAPPROVED: 9,
  APPROVED_AFTER_START: 8,
  SELF_APPROVED: 7,
  NO_APPROVAL_IMPLEMENTED: 6,
  CANNOT_DETERMINE: 5,
  NOT_MEASURED: 4,
  AUTOMATION_APP: 3,
  NO_APPROVAL_RECORD: 2,
  STANDARD: 1,
  PERSON: 0
};
var IMPLEMENTATION_STATUS = /implement|deploy|releas|complet/i;
function proceededPastApproval(currentStatus, stepName) {
  if (!currentStatus) return false;
  const s = currentStatus.trim();
  return s.toLowerCase() !== stepName.trim().toLowerCase() && IMPLEMENTATION_STATUS.test(s);
}
function voteOf(step, accountId) {
  const row = step.approvers.find((a) => a.approver.accountId === accountId);
  return row ? row.approverDecision : "absent";
}
function classifyStep(input, step, view) {
  const notes = [];
  const base = { stepId: step.id, notes };
  const transition = input.transitions?.[step.id] ?? null;
  if (!transition) return { ...base, verdict: "CANNOT_DETERMINE", reason: "transition_not_found", recordedVote: null, voteSource: null, transition: null };
  let snap;
  const s = input.snapshot;
  if (s) {
    if (s.changelogId !== void 0 && s.changelogId !== transition.changelogId) notes.push(`snapshot from changelog ${s.changelogId} ignored: not the approval transition`);
    else {
      snap = s.steps.find((x) => x.id === step.id);
      if (s.actor && transition.author.accountType && s.actor.accountType !== transition.author.accountType) {
        return { ...base, verdict: "CANNOT_DETERMINE", reason: "actor_records_disagree", recordedVote: null, voteSource: null, transition };
      }
    }
  }
  const type = transition.author.accountType;
  if (type === "app") return { ...base, verdict: "AUTOMATION_APP", reason: "app_author", recordedVote: null, voteSource: null, transition };
  if (type !== "atlassian" && type !== "customer") return { ...base, verdict: "CANNOT_DETERMINE", reason: "author_type_unknown", recordedVote: null, voteSource: null, transition };
  const who = transition.author.accountId;
  const full = FULL_VIEWS.has(view) || (view === "asApp" || view === "asUser") && input.stepType === "user";
  const reread = voteOf(step, who);
  if (reread === "approved") {
    if (snap && voteOf(snap, who) !== "approved") notes.push("snapshot showed the vote not yet approved; the re-read shows it approved and wins");
    const req = input.requiredVotes;
    if (req === "unknown-condition") return { ...base, verdict: "CANNOT_DETERMINE", reason: "required_votes_unknown", recordedVote: "approved", voteSource: view, transition };
    if (typeof req === "number") {
      const approved = step.approvers.filter((a) => a.approverDecision === "approved").length;
      if (approved < req) return { ...base, verdict: "CANNOT_DETERMINE", reason: "required_votes_unmet", recordedVote: "approved", voteSource: view, transition, notes: [...notes, `approved=${approved} required=${req}`] };
    }
    if (input.reporter && input.reporter.accountId === who) return { ...base, verdict: "SELF_APPROVED", reason: "self_approved", recordedVote: "approved", voteSource: view, transition };
    return { ...base, verdict: "PERSON", reason: "person_vote_recorded", recordedVote: "approved", voteSource: view, transition };
  }
  const ghostReason = (v) => v === "pending" ? "ghost_vote_pending" : v === "declined" ? "ghost_vote_declined" : "ghost_vote_absent";
  if (reread === "pending" || reread === "declined" || full) {
    return { ...base, verdict: "GHOST", reason: ghostReason(reread), recordedVote: reread, voteSource: view, transition };
  }
  if (snap) {
    const sv = voteOf(snap, who);
    if (sv === "approved") return { ...base, verdict: "CANNOT_DETERMINE", reason: "votes_records_disagree", recordedVote: null, voteSource: null, transition };
    return { ...base, verdict: "GHOST", reason: ghostReason(sv), recordedVote: sv, voteSource: "snapshot", transition };
  }
  if (input.stepType === "group") {
    return { ...base, verdict: "GHOST_NO_SNAPSHOT", reason: "ghost_no_snapshot", recordedVote: "absent", voteSource: view, transition };
  }
  return { ...base, verdict: "CANNOT_DETERMINE", reason: "approver_list_filtered", recordedVote: "not-visible", voteSource: view, transition };
}
function render(input, o) {
  const credited = o.credited ?? null;
  const rt = input.requestType?.name ?? input.requestType?.id ?? "";
  const approved = input.approvals?.kind === "ok" ? input.approvals.steps.find((s) => s.id === o.stepId)?.approvers.filter((a) => a.approverDecision === "approved").length ?? 0 : 0;
  const vars = {
    name: credited?.displayName || (credited?.accountType === "app" ? "an app" : "the credited person"),
    key: input.key,
    requestType: rt || "this request type",
    required: typeof input.requiredVotes === "number" ? String(input.requiredVotes) : "?",
    approved: String(approved),
    step: (input.approvals?.kind === "ok" ? input.approvals.steps.find((s) => s.id === o.stepId)?.name : void 0) || "approval",
    status: input.currentStatus || "an implementation status",
    implStatus: o.late?.status ?? "",
    implAt: o.late ? utcMinute(o.late.implMs) : "",
    approvedAt: o.late ? utcMinute(o.late.approvedMs) : ""
  };
  const copy = REASON_COPY[o.reason];
  const views = [];
  if (input.approvals?.kind === "ok") views.push(input.approvals.view);
  else if (input.approvals) views.push(`approvals ${input.approvals.status}`);
  if (input.snapshot) views.push("snapshot");
  if (input.transitions) views.push("changelog");
  const row = {
    key: input.key,
    verdict: o.verdict,
    reason: o.reason,
    credited,
    recordedVote: o.recordedVote ?? null,
    voteSource: o.voteSource ?? null,
    sentence: copy.sentence(vars),
    action: copy.action(vars),
    evidence: { views, notes: o.notes ?? [] }
  };
  if (o.noRecordKind) row.noRecordKind = o.noRecordKind;
  if (o.transitionId) row.evidence.approvalTransitionId = o.transitionId;
  if (o.stepId) row.evidence.approvalStepId = o.stepId;
  if (input.approvals) row.evidence.approvalsStatus = input.approvals.status;
  if (rt) row.evidence.requestType = rt;
  return row;
}
function isStandard(input) {
  const list = input.standardChangeRequestTypes;
  const rt = input.requestType;
  if (!list || !rt?.present) return false;
  return rt.id !== void 0 && list.includes(rt.id) || rt.name !== void 0 && list.includes(rt.name);
}
function classify(input) {
  const a = input.approvals;
  if (!a) return render(input, { verdict: "NOT_MEASURED", reason: "approvals_not_read" });
  if (a.kind !== "ok") {
    const e = errorRowFor(a);
    return render(input, e.noRecordKind ? { verdict: e.verdict, reason: e.reason, noRecordKind: e.noRecordKind } : { verdict: e.verdict, reason: e.reason });
  }
  if (a.steps.length === 0) {
    if (isStandard(input)) return render(input, { verdict: "STANDARD", reason: "standard_change" });
    if (proceededPastApproval(input.currentStatus, "")) return render(input, { verdict: "NO_APPROVAL_IMPLEMENTED", reason: "no_approval_step_implemented", noRecordKind: "no_approval_step" });
    return render(input, { verdict: "NO_APPROVAL_RECORD", reason: "no_approval_step", noRecordKind: "no_approval_step" });
  }
  const approvedSteps = a.steps.filter((s) => s.finalDecision === "approved");
  if (approvedSteps.length === 0) {
    const declined = a.steps.some((s) => s.finalDecision === "declined");
    const last = a.steps[a.steps.length - 1];
    if (proceededPastApproval(input.currentStatus, last.name)) {
      return render(input, { verdict: "PROCEEDED_UNAPPROVED", reason: declined ? "proceeded_while_declined" : "proceeded_while_pending", stepId: last.id });
    }
    return render(input, { verdict: "CANNOT_DETERMINE", reason: declined ? "step_declined" : "step_pending", stepId: last.id });
  }
  if (!input.transitions) return render(input, { verdict: "NOT_MEASURED", reason: "changelog_not_read" });
  const notes = [];
  const snapTaken = input.snapshot && (input.snapshot.changelogId === void 0 || Object.values(input.transitions).some((t) => t?.changelogId === input.snapshot.changelogId));
  if (input.snapshot && snapTaken) for (const s of input.snapshot.steps) {
    if (s.finalDecision === "approved" && !a.steps.some((x) => x.id === s.id)) {
      return render(input, { verdict: "CANNOT_DETERMINE", reason: "step_not_in_reread", stepId: s.id });
    }
  }
  const outcomes = approvedSteps.map((s) => classifyStep(input, s, a.view));
  const worst = outcomes.reduce((x, y) => SEVERITY[y.verdict] > SEVERITY[x.verdict] ? y : x);
  if (outcomes.length > 1) notes.push(`${outcomes.length} approved steps; row shows the most severe`);
  const o = {
    verdict: worst.verdict,
    reason: worst.reason,
    credited: worst.transition?.author ?? null,
    recordedVote: worst.recordedVote,
    voteSource: worst.voteSource,
    stepId: worst.stepId,
    notes: [...worst.notes, ...notes]
  };
  if (worst.transition) o.transitionId = worst.transition.changelogId;
  const late = approvedAfterStart(input);
  if (late) {
    const said = `approved ${utcMinute(late.approvedMs)}, after the change first moved into "${late.status}" ${utcMinute(late.implMs)}`;
    if (worst.verdict === "PERSON" || worst.verdict === "SELF_APPROVED" || worst.verdict === "AUTOMATION_APP") {
      if (worst.verdict === "SELF_APPROVED") o.notes = [...o.notes ?? [], "also self-approved: the credited person reported this change"];
      if (worst.verdict === "AUTOMATION_APP") o.notes = [...o.notes ?? [], "the approval transition was made by an app account"];
      o.verdict = "APPROVED_AFTER_START";
      o.reason = "approved_after_start";
      o.late = late;
    } else o.notes = [...o.notes ?? [], `also: ${said}`];
  }
  return render(input, o);
}
function classifyRecords(raw) {
  return classify(prepareInput(raw));
}

// ../core/src/guard.ts
var KEY = /^([A-Z][A-Z0-9_]{0,49})-([1-9]\d{0,9})$/;
function checkMcpRequest(req, allow) {
  if (typeof req.callerAccountId !== "string" || !allow.callers.includes(req.callerAccountId)) {
    return { ok: false, reason: "caller_off_list", sentence: "This caller is not allowed to ask the Ghost Approval tool.", action: "Ask a Jira admin to add your account to the tool allow-list." };
  }
  const m = typeof req.key === "string" ? KEY.exec(req.key) : null;
  if (!m) return { ok: false, reason: "bad_key", sentence: "That is not a work item key.", action: "Ask again with a key such as CHG-212." };
  if (!allow.projects.includes(m[1])) {
    return { ok: false, reason: "key_off_list", sentence: "The tool does not answer for this project.", action: "Ask a Jira admin to add the project to the tool allow-list." };
  }
  return { ok: true };
}

// src/core-adapter.ts
var VP_MISSING = "sd.customerview.error.vpOriginMissing";
function toApprovalsRead(status, body, view = "asApp") {
  if (status === 200) {
    const values = Array.isArray(body?.values) ? body.values : [];
    return { kind: "ok", status: 200, steps: values.map(normStep), view };
  }
  const i18nKey = body?.i18nErrorMessage?.i18nKey;
  if (status === 404 && i18nKey === VP_MISSING) return { kind: "no-request-type", status: 404, i18nKey: VP_MISSING };
  return i18nKey ? { kind: "error", status, i18nKey } : { kind: "error", status };
}
function normStep(s) {
  const step = {
    id: String(s?.id ?? ""),
    name: String(s?.name ?? ""),
    finalDecision: s?.finalDecision === "approved" || s?.finalDecision === "declined" ? s.finalDecision : "pending",
    approvers: Array.isArray(s?.approvers) ? s.approvers.map((a) => ({
      approver: { accountId: String(a?.approver?.accountId ?? ""), ...a?.approver?.displayName ? { displayName: String(a.approver.displayName) } : {} },
      approverDecision: a?.approverDecision === "approved" || a?.approverDecision === "declined" ? a.approverDecision : "pending"
    })) : []
  };
  if (s?.completedDate) step.completedDate = s.completedDate;
  if (s?.createdDate) step.createdDate = s.createdDate;
  return step;
}
function normSteps(v) {
  return Array.isArray(v) ? v.map(normStep) : [];
}
function toChangelog(values) {
  return values.map((e) => ({
    id: String(e.id),
    created: String(e.created),
    items: Array.isArray(e.items) ? e.items : [],
    ...e.author ? { author: { accountId: String(e.author.accountId ?? ""), ...e.author.displayName ? { displayName: String(e.author.displayName) } : {}, accountType: asAccountType(e.author.accountType) } } : {}
  }));
}
function asAccountType(t) {
  return t === "atlassian" || t === "app" || t === "customer" ? t : "unknown";
}
function snapshotToEvent(s) {
  return {
    atlassianId: s.actor.accountId,
    associatedUsers: [{ accountId: s.actor.accountId, accountType: s.actor.accountType }],
    selfGenerated: s.selfGenerated,
    changelog: { id: s.changelogId, items: [] },
    customFieldsStatus: "INCLUDED",
    approvalsField: s.steps
  };
}
function pickSnapshot(snaps, changelog) {
  if (snaps.length === 0) return void 0;
  const ids = new Set((changelog ?? []).filter((e) => e.items.some((i) => i.field === "status")).map((e) => e.id));
  const matching = snaps.filter((s) => ids.has(s.changelogId));
  const pool = matching.length > 0 ? matching : snaps;
  return pool.reduce((a, b) => a.at >= b.at ? a : b);
}
function classifyChange(a) {
  const raw = { key: a.key };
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
var SEVERITY2 = {
  GHOST: 11,
  GHOST_NO_SNAPSHOT: 10,
  PROCEEDED_UNAPPROVED: 9,
  APPROVED_AFTER_START: 8,
  SELF_APPROVED: 7,
  NO_APPROVAL_IMPLEMENTED: 6,
  CANNOT_DETERMINE: 5,
  NOT_MEASURED: 4,
  AUTOMATION_APP: 3,
  NO_APPROVAL_RECORD: 2,
  STANDARD: 1,
  PERSON: 0
};
var EXCEPTION_VERDICTS = ["GHOST", "GHOST_NO_SNAPSHOT", "PROCEEDED_UNAPPROVED", "APPROVED_AFTER_START", "SELF_APPROVED", "NO_APPROVAL_IMPLEMENTED"];
var VERDICT_LABEL = {
  // D10 (P0 8, seat 02 cold test): "no snapshot" said in plain words.
  GHOST: "Approval not attributable (ghost)",
  GHOST_NO_SNAPSHOT: "Approval not attributable (ghost, read after the approval)",
  CANNOT_DETERMINE: "Cannot determine",
  NOT_MEASURED: "Not measured",
  AUTOMATION_APP: "Automation (app)",
  NO_APPROVAL_RECORD: "No approval record",
  STANDARD: "Standard",
  PERSON: "Person",
  PROCEEDED_UNAPPROVED: "Went ahead without approval",
  SELF_APPROVED: "Self-approved (approver is the reporter)",
  APPROVED_AFTER_START: "Approved after it went ahead",
  NO_APPROVAL_IMPLEMENTED: "Implemented with no approval step"
};

// src/snapshot.ts
var SNAPSHOT_WINDOW_MS = 15e3;
var MAX_SNAPS_PER_ISSUE = 10;
async function handleUpdated(event, deps) {
  try {
    return await snapshotInner(event, deps);
  } catch (e) {
    deps.log("snapshot: unmapped failure", { name: e?.name ?? "unknown" });
    return { outcome: "failed" };
  }
}
async function snapshotInner(event, deps) {
  const key = event?.issue?.key;
  await bumpTrigger(deps, "events");
  if (!key) return { outcome: "no_issue_key" };
  const items = Array.isArray(event?.changelog?.items) ? event.changelog.items : [];
  const status = items.find((i) => i?.field === "status");
  if (!status || !event?.changelog?.id) return { outcome: "not_a_transition", key };
  const fields = await discoverFields(deps);
  const fid = fields.approvals;
  if (!fid) return { outcome: "no_approvals_field", key };
  const raw = event?.customFields?.[fid] ?? event?.issue?.fields?.[fid];
  const steps = normSteps(raw);
  if (steps.length === 0) return { outcome: "no_approvals_in_payload", key };
  const at = typeof event.timestamp === "number" ? event.timestamp : deps.now();
  const decidedNow = steps.some((s) => s.finalDecision !== "pending" && s.completedDate && Math.abs((Number.isFinite(s.completedDate.epochMillis) ? s.completedDate.epochMillis : Date.parse(s.completedDate.iso8601)) - at) <= SNAPSHOT_WINDOW_MS);
  if (!decidedNow) return { outcome: "not_approval_transition", key };
  const changelogId = String(event.changelog.id);
  const store = await deps.store.get(K.snap(key)) ?? { snaps: {} };
  if (store.snaps[changelogId]) return { outcome: "duplicate", key };
  const actorId = String(event.atlassianId ?? "");
  const assoc = Array.isArray(event.associatedUsers) ? event.associatedUsers : [];
  const actor = assoc.find((u) => u?.accountId === actorId) ?? assoc[0];
  const snap = {
    key,
    changelogId,
    at: new Date(at).toISOString(),
    actor: { accountId: actorId || String(actor?.accountId ?? ""), accountType: asAccountType(actor?.accountType) },
    selfGenerated: event.selfGenerated === true,
    fieldId: fid,
    steps,
    storedAt: new Date(deps.now()).toISOString()
  };
  if (status.fromString != null) snap.statusFrom = String(status.fromString);
  if (status.toString != null) snap.statusTo = String(status.toString);
  store.snaps[changelogId] = snap;
  const ids = Object.keys(store.snaps).sort((a, b) => store.snaps[a].at.localeCompare(store.snaps[b].at));
  while (ids.length > MAX_SNAPS_PER_ISSUE) delete store.snaps[ids.shift()];
  await deps.store.set(K.snap(key), store);
  await bumpTrigger(deps, "snapshots");
  return { outcome: "stored", key };
}
async function bumpTrigger(deps, what) {
  const h = await deps.store.get(K.trigger) ?? { events: 0, snapshots: 0 };
  const now = new Date(deps.now()).toISOString();
  if (what === "events") {
    h.events += 1;
    h.lastEventAt = now;
  } else {
    h.snapshots += 1;
    h.lastSnapshotAt = now;
  }
  await deps.store.set(K.trigger, h);
}
async function snapshotsFor(deps, key) {
  const s = await deps.store.get(K.snap(key));
  return s ? Object.values(s.snaps) : [];
}

// src/people.ts
function namesFromRows(rows) {
  const m = /* @__PURE__ */ new Map();
  for (const r of rows) {
    if (r.credited?.accountId && r.credited.displayName) m.set(r.credited.accountId, r.credited.displayName);
    for (const s of r.approvers ?? []) for (const v of s.votes) if (v.accountId && v.displayName && !m.has(v.accountId)) m.set(v.accountId, v.displayName);
  }
  return m;
}
var MISS_MS = 36e5;
var CACHE_MAX = 500;
var NAME_MS = 7 * 864e5;
async function lookUp(deps, accountId) {
  const u = await deps.jira("GET", `/rest/api/3/user?accountId=${encodeURIComponent(accountId)}`);
  if (u.status === 200 && u.body?.accountId === accountId && typeof u.body.displayName === "string" && u.body.displayName.trim()) return u.body.displayName.trim();
  const jql = `reporter = "${accountId}" OR creator = "${accountId}" OR assignee = "${accountId}" ORDER BY updated DESC`;
  const r = await deps.jira("POST", "/rest/api/3/search/jql", { jql, fields: ["reporter", "creator", "assignee"], maxResults: 5 });
  if (r.status !== 200) return "";
  for (const i of r.body?.issues ?? []) {
    for (const f of ["reporter", "creator", "assignee"]) {
      const p = i?.fields?.[f];
      if (p?.accountId === accountId && typeof p.displayName === "string" && p.displayName) return p.displayName;
    }
  }
  return "";
}
async function namesFor(deps, accountIds, maxLookups = 5, known) {
  const out = /* @__PURE__ */ new Map();
  const ids = [...new Set(accountIds.filter((x) => !!x && ACCOUNT_ID.test(x)))];
  if (!ids.length) return out;
  const rest = [];
  for (const id of ids) {
    const hit = known?.get(id);
    if (hit) out.set(id, hit);
    else rest.push(id);
  }
  if (!rest.length) return out;
  const cache = await deps.store.get(K.people) ?? { names: {} };
  const misses = cache.misses ?? {};
  const at = cache.at ?? {};
  const now = deps.now();
  let asked = 0, dirty = false;
  for (const id of rest) {
    const cached = cache.names[id];
    if (cached && at[id] !== void 0 && now - at[id] < NAME_MS) {
      out.set(id, cached);
      continue;
    }
    if (!cached && misses[id] !== void 0 && now - misses[id] < MISS_MS) continue;
    if (asked >= maxLookups) {
      if (cached) out.set(id, cached);
      continue;
    }
    asked += 1;
    dirty = true;
    const name = await lookUp(deps, id).catch(() => "");
    if (name) {
      cache.names[id] = name;
      at[id] = now;
      delete misses[id];
      out.set(id, name);
    } else {
      delete cache.names[id];
      delete at[id];
      misses[id] = now;
    }
  }
  if (dirty) {
    const live = Object.fromEntries(Object.entries(misses).filter(([, t]) => now - t < MISS_MS).slice(-CACHE_MAX));
    const names = Object.fromEntries(Object.entries(cache.names).slice(-CACHE_MAX));
    await deps.store.set(K.people, { names, at: Object.fromEntries(Object.entries(at).filter(([id]) => id in names)), ...Object.keys(live).length ? { misses: live } : {} });
  }
  return out;
}
async function displayNameOf(deps, accountId, known) {
  if (!accountId || !ACCOUNT_ID.test(accountId)) return "";
  return (await namesFor(deps, [accountId], 1, known)).get(accountId) ?? "";
}
function personWords(name, accountId) {
  return name ? `${name} (account id ${accountId})` : `account id ${accountId} (no display name on record)`;
}

// src/rules.ts
var MAX_RULES = 300;
var MAX_SHOWN = 10;
var NAME_MAX = 200;
var RULE_VERDICTS = ["GHOST", "GHOST_NO_SNAPSHOT", "AUTOMATION_APP"];
var hasRuleQuestion = (v) => RULE_VERDICTS.includes(v);
var WHY_A_FILE = "Jira's History does not name the rule, and Atlassian does not let apps read Automation rules or Automation's audit log.";
var HOW_TO_EXPORT = "Jira settings (\u2699) \u2192 System \u2192 Global automation \u2192 More actions \u2192 Export flows \u2192 Next \u2192 Done";
var NOT_LOADED_ACTION = `A Jira admin can load Automation's export file in this app's Settings (${HOW_TO_EXPORT}).`;
var clean = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
var ms = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n < 1e11 ? n * 1e3 : n);
};
function scopeOf(ari) {
  const s = String(ari ?? "");
  const p = /^ari:cloud:jira:[A-Za-z0-9-]*:project\/(\d{1,12})$/.exec(s);
  if (p) return p[1];
  if (/^ari:cloud:jira:[A-Za-z0-9-]*:site\/[A-Za-z0-9-]+$/.test(s)) return "*";
  return "?";
}
function acceptRule(x) {
  if (!x || typeof x !== "object") return null;
  const uuid = clean(x.uuid, 64), name = clean(x.name, NAME_MAX);
  if (!/^[A-Za-z0-9-]{1,64}$/.test(uuid) || !name) return null;
  const state = x.state === "ENABLED" || x.state === "DISABLED" ? x.state : "UNKNOWN";
  const id = (v) => typeof v === "string" && ACCOUNT_ID.test(v) ? v : "";
  const actorType = /^[A-Z][A-Z0-9_]{0,39}$/.test(String(x.actorType ?? "")) ? String(x.actorType) : "UNKNOWN";
  const rawScope = Array.isArray(x.scope) ? x.scope.slice(0, 50) : [];
  const scope = [...new Set(rawScope.map(scopeOf))];
  const trigger = /^[A-Za-z0-9_.:-]{1,100}$/.test(String(x.trigger ?? "")) ? String(x.trigger) : "";
  const rawActions = Array.isArray(x.actions) ? x.actions.slice(0, 20) : [];
  const actions = [...new Set(rawActions.map((a) => a === "Approve" || a === "Decline" ? a : "Other"))];
  return { uuid, name, state, owner: id(x.owner), actorType, actor: id(x.actor), created: ms(x.created), updated: ms(x.updated), scope: scope.length ? scope : ["?"], trigger, actions: actions.length ? actions : ["Other"] };
}
function acceptRules(input) {
  if (!input || !Array.isArray(input.rules)) return { ok: false, sentence: "Nothing was loaded: the page did not send a list of rules.", action: `Choose the file Automation exported (${HOW_TO_EXPORT}).` };
  const total = Number(input.total);
  if (!Number.isInteger(total) || total < 0 || total > 1e5) return { ok: false, sentence: "Nothing was loaded: the rule count sent with the file is not a whole number.", action: "Reload the page and choose the file again." };
  const seen = /* @__PURE__ */ new Set();
  const rules = [];
  let dropped = 0;
  for (const x of input.rules.slice(0, MAX_RULES * 4)) {
    const r = acceptRule(x);
    if (!r || seen.has(r.uuid)) {
      dropped += 1;
      continue;
    }
    seen.add(r.uuid);
    if (rules.length < MAX_RULES) rules.push(r);
    else dropped += 1;
  }
  const approving = Number.isInteger(Number(input.approving)) ? Math.max(Number(input.approving), rules.length) : rules.length;
  return { ok: true, fileName: clean(input.fileName, 120) || "a file with no name", total: Math.max(total, rules.length), approving, rules, dropped };
}
var ADMIN_ONLY_RULES = { ok: false, sentence: "Only a Jira admin can load or remove the Automation rules file.", action: "Ask a Jira admin to do it in Settings." };
async function getRulesState(deps) {
  const s = await deps.store.get(K.rules);
  return s && Array.isArray(s.rules) ? s : void 0;
}
async function ensureProjects(deps, st, projectKeys) {
  const missing = [...new Set(projectKeys)].filter((k) => /^[A-Z][A-Z0-9_]{1,49}$/.test(k) && !st.projects[k]).slice(0, 25);
  if (!missing.length) return st;
  let changed = false;
  for (const k of missing) {
    const r = await deps.jira("GET", `/rest/api/3/project/${k}`);
    const id = String(r.body?.id ?? "");
    if (r.status === 200 && /^\d{1,12}$/.test(id)) {
      st.projects[k] = id;
      changed = true;
    } else deps.log("rules: project id not read", { project: k, status: r.status });
  }
  if (changed) await deps.store.set(K.rules, st).catch(() => void 0);
  return st;
}
function summaryOf(st) {
  if (!st) return { loaded: false, sentence: "No Automation rules file is loaded, so the app cannot list which rules could have made an approval.", why: WHY_A_FILE, how: HOW_TO_EXPORT };
  return {
    loaded: true,
    loadedAt: st.loadedAt,
    loadedBy: personWords(st.loadedByName, st.loadedBy),
    fileName: st.fileName,
    total: st.total,
    approving: st.approving,
    kept: st.rules.length,
    sentence: `Loaded ${st.loadedAt.slice(0, 16).replace("T", " ")} UTC from ${st.fileName}: ${st.total} rule${st.total === 1 ? "" : "s"} in the file, ${st.approving} with an approve or decline action${st.rules.length < st.approving ? ` (the first ${st.rules.length} kept)` : ""}.`,
    why: WHY_A_FILE,
    how: HOW_TO_EXPORT,
    rules: st.rules.map((r) => ({ name: r.name, state: r.state, owner: personWords(st.names[r.owner] ?? "", r.owner || "unknown"), actor: actorWords(r, st, void 0), updated: r.updated ? new Date(r.updated).toISOString() : "" }))
  };
}
async function loadRules(deps, v, input) {
  if (!await v.isAdmin().catch(() => false)) return ADMIN_ONLY_RULES;
  const a = acceptRules(input);
  if (!a.ok) return a;
  const ledger = await deps.store.get(K.ledger);
  const rows = await loadRows(deps, ledger?.keys).catch(() => []);
  const known = namesFromRows(rows);
  const names = {};
  const ids = [...new Set(a.rules.flatMap((r) => [r.owner, r.actor]).filter(Boolean))].slice(0, 40);
  for (const id of ids) {
    const n = await displayNameOf(deps, id, known).catch(() => "");
    if (n) names[id] = n;
  }
  const by = v.accountId && ACCOUNT_ID.test(v.accountId) ? v.accountId : "unknown";
  let st = {
    loadedAt: new Date(deps.now()).toISOString(),
    loadedBy: by,
    loadedByName: await displayNameOf(deps, v.accountId, known).catch(() => ""),
    fileName: a.fileName,
    total: a.total,
    approving: a.approving,
    rules: a.rules,
    names,
    projects: {}
  };
  try {
    await deps.store.set(K.rules, st);
  } catch (e) {
    deps.log("rules: storage refused the rule list", { kept: a.rules.length, name: e?.name ?? "unknown" });
    return { ok: false, sentence: `Nothing was loaded: the app's storage did not take the ${a.rules.length} rules.`, action: "Try again in a minute. The rules loaded before, if any, are unchanged." };
  }
  st = await ensureProjects(deps, st, [...new Set((ledger?.keys ?? []).map((k) => k.split("-")[0]))]);
  deps.log("rules: loaded", { total: a.total, approving: a.approving, kept: a.rules.length, dropped: a.dropped });
  const s = summaryOf(st);
  return { ok: true, rules: s, sentence: `${s.sentence}${a.dropped ? ` ${a.dropped} entr${a.dropped === 1 ? "y was" : "ies were"} left out (no name, no id, a repeat, or over the limit of ${MAX_RULES}).` : ""} Ghost rows now list the rules that could have approved as the credited account: candidates, not proof.`, action: a.rules.length ? "" : "No rule in this file has an approve or decline action, so no row will list a candidate." };
}
async function clearRules(deps, v) {
  if (!await v.isAdmin().catch(() => false)) return ADMIN_ONLY_RULES;
  await deps.store.del(K.rules);
  return { ok: true, rules: summaryOf(void 0), sentence: "The loaded Automation rules were removed from the app. Rows say \u201CNot measured\u201D for the rule again. Frozen populations keep what they recorded.", action: "" };
}
function actorWords(r, st, creditedId) {
  if (r.actorType === "ACCOUNT_ID" && r.actor) {
    const who = personWords(st.names[r.actor] ?? "", r.actor);
    return creditedId && r.actor === creditedId ? `runs as ${who}: the account Jira credits` : `runs as ${who}`;
  }
  if (r.actorType === "ACCOUNT_ID") return "runs as one fixed account, which the app could not read from the file";
  return `actor setting \u201C${r.actorType}\u201D: not one fixed account, so the rule can act as different people`;
}
var scopeWords = (r, pid, project) => r.scope.includes(pid) ? r.scope.length > 1 ? `${project} and ${r.scope.length - 1} more scope${r.scope.length === 2 ? "" : "s"}` : `${project} only` : r.scope.includes("*") ? "the whole site" : "a scope the app could not read";
var utcMinute2 = (iso) => `${iso.slice(0, 16).replace("T", " ")} UTC`;
function auditPointer(q) {
  const t = Date.parse(q.completedAt ?? "");
  return `Automation's audit log names the rule that ran: ${HOW_TO_EXPORT.split(" \u2192 More actions")[0]} \u2192 Audit log${Number.isFinite(t) ? `, the entries for ${q.key} around ${utcMinute2(new Date(t).toISOString())}` : `, the entries for ${q.key}`}. Apps cannot read that log.`;
}
function candidatesFor(q, st) {
  if (!hasRuleQuestion(q.verdict)) return null;
  const project = q.key.split("-")[0];
  const who = q.creditedName || "the credited account";
  const heading = `Rules that can approve as ${who} in ${project}: candidates, not proof`;
  if (!st) {
    return { status: "not_loaded", line: "Rule: not measured", heading, sentence: `Which rule: Not measured. ${WHY_A_FILE}`, action: `${NOT_LOADED_ACTION} ${auditPointer(q)}`, candidates: [], more: 0, file: null };
  }
  const file = { fileName: st.fileName, loadedAt: st.loadedAt, loadedBy: personWords(st.loadedByName, st.loadedBy), total: st.total, approving: st.approving };
  const fileWords = `the loaded file (${st.fileName}, loaded ${utcMinute2(st.loadedAt)}: ${st.total} rule${st.total === 1 ? "" : "s"}, ${st.approving} with an approve or decline action)`;
  const pid = st.projects[project];
  if (!pid) {
    return { status: "project_unknown", line: "Rule: not measured", heading, sentence: `Which rule: Not measured. Rules are scoped by project id, and the app has not read the id of project ${project} from Jira yet.`, action: `Open this change again in a minute; the app reads the id when a change of ${project} is opened. ${auditPointer(q)}`, candidates: [], more: 0, file };
  }
  const at = Date.parse(q.completedAt ?? "");
  const known = Number.isFinite(at);
  let tooNew = 0;
  const hits = st.rules.filter((r) => {
    if (!(r.scope.includes(pid) || r.scope.includes("*") || r.scope.includes("?"))) return false;
    if (r.actorType === "ACCOUNT_ID" && r.actor && r.actor !== q.creditedAccountId) return false;
    if (known && r.created && r.created > at) {
      tooNew += 1;
      return false;
    }
    return true;
  }).sort((a, b) => Number(b.state === "ENABLED") - Number(a.state === "ENABLED") || Number(b.actor === q.creditedAccountId) - Number(a.actor === q.creditedAccountId) || a.name.localeCompare(b.name, "en"));
  const candidates = hits.slice(0, MAX_SHOWN).map((r) => ({
    name: r.name,
    uuid: r.uuid,
    state: r.state,
    owner: r.owner ? personWords(st.names[r.owner] ?? "", r.owner) : "not in the file",
    ownerAccountId: r.owner,
    actor: actorWords(r, st, q.creditedAccountId),
    actorIsCredited: !!r.actor && r.actor === q.creditedAccountId,
    lastEdited: r.updated ? new Date(r.updated).toISOString() : "",
    created: r.created ? new Date(r.created).toISOString() : "",
    editedAfter: known && r.updated ? r.updated > at : null,
    scope: scopeWords(r, pid, project),
    actions: r.actions.join(" / "),
    trigger: r.trigger
  }));
  const newer = tooNew ? ` ${tooNew} more ${tooNew === 1 ? "was" : "were"} created after this approval and ${tooNew === 1 ? "is" : "are"} left out.` : "";
  if (!hits.length) {
    return {
      status: "none",
      line: "Rule: none in the loaded file",
      heading,
      sentence: `No rule in ${fileWords} can approve as ${who} in ${project}.${newer} The rule that did may have been deleted or changed before the file was exported.`,
      action: auditPointer(q),
      candidates: [],
      more: 0,
      file
    };
  }
  const n = hits.length;
  return {
    status: "some",
    line: n === 1 ? `Rule (candidate): ${hits[0].name}` : `Rule: ${n} candidates`,
    heading,
    sentence: `${n} rule${n === 1 ? "" : "s"} in ${fileWords} can approve as ${who} in ${project}.${newer} ${n === 1 ? "It is a candidate" : "They are candidates"}, not proof: the file is a copy from the day it was exported, and Jira's History does not say which rule ran.`,
    action: auditPointer(q),
    candidates,
    more: Math.max(0, n - candidates.length),
    file
  };
}
var questionOf = (r) => ({
  key: r.key,
  verdict: r.verdict,
  ...r.credited?.accountId ? { creditedAccountId: r.credited.accountId } : {},
  ...r.credited?.displayName ? { creditedName: r.credited.displayName } : {},
  ...r.completedAt ? { completedAt: r.completedAt } : {}
});
var NOT_MEASURED_RULE = "Not measured";
function ruleCells(f) {
  if (!f) return { ruleCandidates: "", ruleOwners: "", ruleActors: "", ruleLastEdited: "" };
  if (f.status === "not_loaded") return { ruleCandidates: `${NOT_MEASURED_RULE}: no Automation rules file was loaded`, ruleOwners: NOT_MEASURED_RULE, ruleActors: NOT_MEASURED_RULE, ruleLastEdited: NOT_MEASURED_RULE };
  if (f.status === "project_unknown") return { ruleCandidates: `${NOT_MEASURED_RULE}: the project id was not read`, ruleOwners: NOT_MEASURED_RULE, ruleActors: NOT_MEASURED_RULE, ruleLastEdited: NOT_MEASURED_RULE };
  if (f.status === "none") return { ruleCandidates: "none in the loaded file", ruleOwners: "", ruleActors: "", ruleLastEdited: "" };
  const j = (g) => f.candidates.map(g).join(" | ") + (f.more ? ` | and ${f.more} more` : "");
  return {
    ruleCandidates: j((c) => `${c.name}${c.state === "ENABLED" ? "" : ` (${c.state === "DISABLED" ? "disabled" : "state unknown"} in the file)`}`),
    ruleOwners: j((c) => c.owner),
    ruleActors: j((c) => c.actor),
    ruleLastEdited: j((c) => c.lastEdited ? `${c.lastEdited}${c.editedAfter ? " (after this approval)" : ""}` : NOT_MEASURED_RULE)
  };
}
function rulesFileWords(file) {
  return file ? `from Automation's export file ${file.fileName}, loaded ${file.loadedAt} by ${file.loadedBy}: ${file.total} rules, ${file.approving} with an approve or decline action` : "no Automation rules file was loaded when this population was frozen";
}

// src/settings.ts
var HOUR = 36e5;
var CHANGE_ISSUE_TYPE = /^(\[System\] )?Change$/;
var isChangeIssueType = (t) => !!t && (CHANGE_ISSUE_TYPE.test((t.untranslated ?? "").trim()) || CHANGE_ISSUE_TYPE.test((t.name ?? "").trim()));
var APPROVAL_ISSUE_TYPE = /^(\[System\] )?Service request with approvals$/i;
var isApprovalIssueType = (t) => !!t && (APPROVAL_ISSUE_TYPE.test((t.untranslated ?? "").trim()) || APPROVAL_ISSUE_TYPE.test((t.name ?? "").trim()));
var CHANGE_LIKE = /\b(change|changes|deploy\w*|release\w*)\b/i;
var isDefaultChange = (r) => (r.systemChange || r.approvalType === true) && (typeof r.changeLike === "boolean" ? r.changeLike : CHANGE_LIKE.test(r.name));
var DEFAULT_TYPES_WORDS = 'request types whose name reads like a change, on a "Change" or "Service request with approvals" work type';
var PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,9}$/;
var NOTE_MAX = 1e3;
async function call(deps, path) {
  let r = await deps.jira("GET", path);
  if (r.status === 429) {
    await deps.sleep(Math.min(Math.max(r.retryAfter ?? 2, 1), 5) * 1e3);
    r = await deps.jira("GET", path);
  }
  return r;
}
async function loadCatalog(deps, force = false) {
  let cached = await deps.store.get(K.catalog);
  if (!force && cached && deps.now() - cached.at >= HOUR) {
    const again = (await deps.store.get(K.catalogAt))?.at;
    if (typeof again === "number" && again > cached.at) cached = { ...cached, at: again };
  }
  if (!force && cached && !cached.failure && cached.requestTypes.length > 0 && deps.now() - cached.at < HOUR && cached.requestTypes.every((r) => typeof r.changeLike === "boolean" && typeof r.approvalType === "boolean")) return cached;
  const it = await call(deps, "/rest/api/3/issuetype");
  if (it.status !== 200 || !Array.isArray(it.body)) return { at: deps.now(), requestTypes: [], failure: "The app can't read the issue types, so the population of changes is unknown." };
  const types = /* @__PURE__ */ new Map();
  for (const t of it.body) types.set(String(t?.id), { name: String(t?.name ?? ""), untranslated: String(t?.untranslatedName ?? t?.name ?? "") });
  const out = [];
  for (let start = 0, pages = 0; pages < 20; pages++) {
    const r = await call(deps, `/rest/servicedeskapi/servicedesk?start=${start}&limit=50`);
    if (r.status !== 200) return { at: deps.now(), requestTypes: [], failure: "The app can't list the service spaces, so the population of changes is unknown." };
    for (const sd of r.body?.values ?? []) {
      for (let s2 = 0, p2 = 0; p2 < 20; p2++) {
        const t = await call(deps, `/rest/servicedeskapi/servicedesk/${encodeURIComponent(String(sd.id))}/requesttype?start=${s2}&limit=100`);
        if (t.status !== 200) break;
        for (const rt of t.body?.values ?? []) {
          if (!rt?.id || !rt?.issueTypeId) continue;
          const ty = types.get(String(rt.issueTypeId));
          out.push({
            id: String(rt.id),
            name: String(rt.name ?? ""),
            projectKey: String(sd.projectKey ?? ""),
            serviceDeskId: String(sd.id),
            issueTypeId: String(rt.issueTypeId),
            issueTypeName: ty?.name ?? "",
            systemChange: isChangeIssueType(ty),
            approvalType: isApprovalIssueType(ty),
            changeLike: CHANGE_LIKE.test(String(rt.name ?? ""))
          });
        }
        if (t.body?.isLastPage !== false) break;
        s2 += 100;
      }
    }
    if (r.body?.isLastPage !== false) break;
    start += 50;
  }
  const cat = { at: deps.now(), requestTypes: out };
  if (out.length > 0) {
    if (cached && !cached.failure && JSON.stringify(cached.requestTypes) === JSON.stringify(out)) await deps.store.set(K.catalogAt, { at: cat.at });
    else await deps.store.set(K.catalog, cat);
  } else if (cached) await deps.store.del(K.catalog);
  return cat;
}
function effectiveChangeTypes(cfg, catalog) {
  const chosen = cfg.changeRequestTypes ?? [];
  return chosen.length ? catalog.filter((r) => chosen.includes(r.id)) : catalog.filter(isDefaultChange);
}
function noChangeTypesSentence(catalog) {
  const head = "No request type on this site reads like a change";
  const q = (s) => `"${s}"`;
  if (catalog.length === 0) return `${head}: the app found no request types at all. Create a service space (on the Free plan: the "Basic IT service management" template; on Premium or Enterprise: "IT service management"), then press Scan again.`;
  const on = catalog.filter((r) => r.systemChange || r.approvalType === true);
  if (on.length === 0) {
    return `${head}: ${catalog.length} request type${catalog.length === 1 ? "" : "s"} found, none on a "Change" or "Service request with approvals" work type. Add a request type on "Service request with approvals" (the first step below), or tick the request types that are changes in Settings.`;
  }
  const types = [...new Set(on.map((r) => r.issueTypeName || "Change"))].map(q).join(" and ");
  const names = on.slice(0, 3).map((r) => q(r.name)).join(", ") + (on.length > 3 ? ` and ${on.length - 3} more` : "");
  const word = on.some((r) => r.approvalType === true) ? "work type" : "issue type";
  return `${head} (change, deploy, release). ${on.length} request type${on.length === 1 ? "" : "s"} on ${word} ${types}: ${names}. Tick ${on.length === 1 ? "it" : "them"} in Settings if ${on.length === 1 ? "it is a change" : "they are changes"}.`;
}
var strList = (v) => v === void 0 || v === null ? [] : Array.isArray(v) ? v.map((x) => String(x ?? "").trim()).filter(Boolean) : null;
function validateSettings(input, catalog, exceptionTypes) {
  const errors = [];
  let periodDays = null;
  const p = input.periodDays;
  if (!(p === void 0 || p === null || p === "")) {
    const n = typeof p === "number" ? p : /^\s*\d+\s*$/.test(String(p)) ? Number(p) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > 3650) errors.push({ field: "periodDays", sentence: "The period must be a whole number of days between 1 and 3650, or empty for all time." });
    else periodDays = n;
  }
  const ids = new Set(catalog.map((r) => r.id));
  const chosen = strList(input.changeRequestTypes);
  let changeRequestTypes = [];
  if (chosen === null) errors.push({ field: "changeRequestTypes", sentence: "Choose Change request types from the list." });
  else {
    const bad = chosen.filter((x) => !ids.has(x));
    if (bad.length) errors.push({ field: "changeRequestTypes", sentence: `${bad.length} chosen request type${bad.length === 1 ? " is" : "s are"} no longer on this site. Reload Settings and choose again.` });
    changeRequestTypes = [...new Set(chosen.filter((x) => ids.has(x)))].slice(0, 500);
  }
  const effective = effectiveChangeTypes({ changeRequestTypes }, catalog);
  if (errors.every((e) => e.field !== "changeRequestTypes") && effective.length === 0) {
    errors.push({ field: "changeRequestTypes", sentence: noChangeTypesSentence(catalog) });
  }
  const std = strList(input.standardRequestTypes);
  let standardRequestTypes = [];
  if (std === null) errors.push({ field: "standardRequestTypes", sentence: "Choose standard-change request types from the list." });
  else {
    const effIds = new Set(effective.map((r) => r.id));
    const effNames = new Set(effective.map((r) => r.name));
    const off = std.filter((x) => !(effIds.has(x) || effNames.has(x)));
    if (off.length) {
      const named = off.map((x) => catalog.find((r) => r.id === x)?.name ?? x).slice(0, 3).join('", "');
      errors.push({ field: "standardRequestTypes", sentence: `"${named}" ${off.length === 1 ? "is" : "are"} not among the Change request types, so marking ${off.length === 1 ? "it" : "them"} standard would have no effect.` });
    }
    if (std.some((x) => x.length > 255)) errors.push({ field: "standardRequestTypes", sentence: "A request type name is longer than 255 characters." });
    standardRequestTypes = [...new Set(std)].slice(0, 200);
  }
  let exception = null;
  const pk = String(input.exceptionProjectKey ?? "").trim().toUpperCase();
  if (pk) {
    if (!PROJECT_KEY.test(pk)) errors.push({ field: "exceptionProjectKey", sentence: "A project key is 2\u201310 capital letters or digits and starts with a letter, for example EXC." });
    else if (exceptionTypes === null || exceptionTypes === void 0) errors.push({ field: "exceptionProjectKey", sentence: `Project ${pk} was not found, or the app can't create work items in it.` });
    else {
      const creatable = exceptionTypes.filter((t) => !t.subtask);
      const want = String(input.exceptionIssueTypeId ?? "").trim();
      const pick = want ? creatable.find((t) => t.id === want) : creatable.find((t) => t.name === "Task") ?? creatable[0];
      if (!pick) errors.push({ field: "exceptionIssueTypeId", sentence: want ? `That work type can't be created in ${pk}. Choose another one.` : `The app can't create any work type in ${pk}.` });
      else exception = { projectKey: pk, issueTypeId: pick.id, issueTypeName: pick.name };
    }
  }
  const v = strList(input.viewers);
  let viewers = [];
  if (v === null) errors.push({ field: "viewers", sentence: "The viewer list must be a list of Atlassian account ids." });
  else {
    const bad = v.filter((x) => !ACCOUNT_ID.test(x));
    if (bad.length) errors.push({ field: "viewers", sentence: `${bad.length} entr${bad.length === 1 ? "y is" : "ies are"} not an Atlassian account id. An id looks like 712020:0e31ef96-\u2026; copy it from the person's profile URL.` });
    viewers = [...new Set(v.filter((x) => ACCOUNT_ID.test(x)))];
    if (viewers.length > 200) errors.push({ field: "viewers", sentence: "The viewer list holds at most 200 accounts." });
  }
  const cm = strList(input.changeManagers);
  let changeManagers = [];
  if (cm === null) errors.push({ field: "changeManagers", sentence: "The change-manager list must be a list of Atlassian account ids." });
  else {
    const bad = cm.filter((x) => !ACCOUNT_ID.test(x));
    if (bad.length) errors.push({ field: "changeManagers", sentence: `${bad.length} entr${bad.length === 1 ? "y is" : "ies are"} not an Atlassian account id. An id looks like 712020:0e31ef96-\u2026; copy it from the person's profile URL.` });
    changeManagers = [...new Set(cm.filter((x) => ACCOUNT_ID.test(x)))];
    if (changeManagers.length > 50) errors.push({ field: "changeManagers", sentence: "The change-manager list holds at most 50 accounts." });
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: { periodDays, changeRequestTypes, standardRequestTypes, exception, viewers, changeManagers } };
}
async function exceptionTypesFor(deps, projectKey) {
  if (!PROJECT_KEY.test(projectKey)) return null;
  const r = await call(deps, `/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes?maxResults=100`);
  if (r.status === 200) {
    const list = Array.isArray(r.body?.issueTypes) ? r.body.issueTypes : Array.isArray(r.body?.values) ? r.body.values : [];
    return list.map((t) => ({ id: String(t.id), name: String(t.name ?? ""), subtask: t.subtask === true }));
  }
  if (r.status === 400 || r.status === 403 || r.status === 404) return null;
  return "error";
}
var ADMIN_ONLY = { ok: false, sentence: "Only a Jira admin can open Settings.", action: "Ask a Jira admin to change these settings." };
async function getSettings(deps, v) {
  if (!await v.isAdmin().catch(() => false)) return ADMIN_ONLY;
  const cfg = await getConfig(deps);
  let cat = await loadCatalog(deps, true);
  if (cat.failure) {
    const kept = await deps.store.get(K.catalog);
    if (kept && !kept.failure && kept.requestTypes.length) cat = { ...kept, failure: cat.failure };
  }
  const viewers = (await deps.store.get(K.viewers))?.accountIds ?? [];
  const effective = new Set(effectiveChangeTypes(cfg, cat.requestTypes).map((r) => r.id));
  let exceptionTypes = [];
  if (cfg.exception?.projectKey) {
    const t = await exceptionTypesFor(deps, cfg.exception.projectKey);
    if (Array.isArray(t)) exceptionTypes = t.filter((x) => !x.subtask);
  }
  return {
    ok: true,
    failure: cat.failure ?? null,
    periodDays: cfg.periodDays,
    usingDefault: !(cfg.changeRequestTypes && cfg.changeRequestTypes.length),
    requestTypes: cat.requestTypes.map((r) => ({ ...r, change: effective.has(r.id), standard: (cfg.standardRequestTypes ?? []).includes(r.id) || (cfg.standardRequestTypes ?? []).includes(r.name) })),
    changeRequestTypes: cfg.changeRequestTypes ?? [],
    standardRequestTypes: cfg.standardRequestTypes ?? [],
    exception: cfg.exception ?? null,
    exceptionTypes,
    viewers,
    changeManagers: (await deps.store.get(K.managers))?.accountIds ?? [],
    // D15: the Automation rules file a Jira admin loaded, if any (rule candidates beside each ghost come from it).
    rules: summaryOf(await getRulesState(deps))
  };
}
async function saveSettings(deps, v, input) {
  if (!await v.isAdmin().catch(() => false)) return ADMIN_ONLY;
  const cat = await loadCatalog(deps, true);
  if (cat.failure) return { ok: false, sentence: cat.failure, action: "Nothing was saved. Try again in a minute.", errors: [] };
  const pk = String(input.exceptionProjectKey ?? "").trim().toUpperCase();
  let types;
  if (pk && PROJECT_KEY.test(pk)) {
    const t = await exceptionTypesFor(deps, pk);
    if (t === "error") return { ok: false, sentence: `Jira did not answer when the app checked project ${pk}.`, action: "Nothing was saved. Try again in a minute.", errors: [] };
    types = t;
  }
  const res = validateSettings(input, cat.requestTypes, types);
  if (!res.ok) return { ok: false, sentence: "Nothing was saved: fix the fields below.", action: "", errors: res.errors };
  const cfg = await getConfig(deps);
  const next = { ...cfg, periodDays: res.value.periodDays, changeRequestTypes: res.value.changeRequestTypes, standardRequestTypes: res.value.standardRequestTypes };
  if (res.value.exception) next.exception = res.value.exception;
  else delete next.exception;
  delete next.issueTypeIds;
  await deps.store.set(K.config, next);
  await deps.store.set(K.viewers, { accountIds: res.value.viewers });
  if (input.changeManagers !== void 0) await deps.store.set(K.managers, { accountIds: res.value.changeManagers });
  const n = effectiveChangeTypes(next, cat.requestTypes).length;
  return {
    ok: true,
    sentence: `Settings saved. ${n} request type${n === 1 ? " counts" : "s count"} as changes${next.changeRequestTypes?.length ? "" : ` (default: ${DEFAULT_TYPES_WORDS})`}; ${next.exception ? `exceptions go to ${next.exception.projectKey} as ${next.exception.issueTypeName}` : "no exception project is set"}; ${res.value.viewers.length} viewer${res.value.viewers.length === 1 ? "" : "s"}. The next scan uses them.`,
    action: "",
    errors: []
  };
}

// src/period.ts
var import_node_crypto = require("node:crypto");
var DAY2 = 864e5;
var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
var PERIOD_BASIS_WORDS = "Period by the date the approval step was decided (UTC). Changes with no decided approval step are placed by their created date.";
function dayMs(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ""));
  if (!m) return void 0;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d ? t : void 0;
}
var ymd = (t) => new Date(t).toISOString().slice(0, 10);
var human = (t) => {
  const d = new Date(t);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};
function quarterPeriod(year, q) {
  const startMs = Date.UTC(year, (q - 1) * 3, 1);
  const endMs = Date.UTC(year, q * 3, 1);
  return { from: ymd(startMs), to: ymd(endMs - DAY2), label: `Q${q} ${year}`, startMs, endMs };
}
function rangePeriod(fromMs, toMs) {
  return { from: ymd(fromMs), to: ymd(toMs), label: `${human(fromMs)} \u2013 ${human(toMs)}`, startMs: fromMs, endMs: toMs + DAY2 };
}
function parsePeriod(input) {
  if (input === null || input === void 0 || input === "") return { ok: true, period: null };
  if (typeof input !== "object") return { ok: false, sentence: "That period was not understood. Pick a quarter or two dates." };
  const o = input;
  if (o.kind === "all" || o.quarter === void 0 && o.from === void 0 && o.to === void 0) return { ok: true, period: null };
  if (o.quarter !== void 0) {
    const m = /^(\d{4})-Q([1-4])$/.exec(String(o.quarter));
    if (!m || Number(m[1]) < 2e3 || Number(m[1]) > 2100) return { ok: false, sentence: "A quarter looks like 2026-Q4." };
    return { ok: true, period: quarterPeriod(Number(m[1]), Number(m[2])) };
  }
  const f = dayMs(o.from), t = dayMs(o.to);
  if (f === void 0 || t === void 0) return { ok: false, sentence: "Both dates are needed, as calendar dates (for example 2026-10-01 and 2026-12-31)." };
  if (f > t) return { ok: false, sentence: "The first date is after the last date." };
  if (t - f > 3660 * DAY2) return { ok: false, sentence: "A period can be at most ten years." };
  return { ok: true, period: rangePeriod(f, t) };
}
function periodDateOf(r) {
  if (r.completedAt) return { at: r.completedAt, basis: "approval" };
  if (r.createdAt) return { at: r.createdAt, basis: "created" };
  return { basis: "none" };
}
function inPeriod(r, p) {
  if (!p) return true;
  const at = periodDateOf(r).at;
  const t = at ? Date.parse(at) : NaN;
  return Number.isFinite(t) && t >= p.startMs && t < p.endMs;
}
function filterPeriod(rows, p) {
  if (!p) return { rows, undated: 0, byCreated: 0 };
  const out = rows.filter((r) => inPeriod(r, p));
  return { rows: out, undated: rows.filter((r) => periodDateOf(r).basis === "none").length, byCreated: out.filter((r) => periodDateOf(r).basis === "created").length };
}
function allowedProjects(cfg, ledgerKeys) {
  return cfg.mcpProjects ?? [...new Set(ledgerKeys.map((k) => k.split("-")[0]))];
}
var projectOf = (key) => key.split("-")[0];
function compareKeys(a, b) {
  const ma = /^(.*)-(\d+)$/.exec(a), mb = /^(.*)-(\d+)$/.exec(b);
  const pa = ma ? ma[1] : a, pb = mb ? mb[1] : b;
  if (pa !== pb) return pa < pb ? -1 : 1;
  const na = ma ? Number(ma[2]) : 0, nb = mb ? Number(mb[2]) : 0;
  return na - nb || (a < b ? -1 : a > b ? 1 : 0);
}
var FP_V2 = "ghost-approval-freeze-v2";
var FP_V3 = "ghost-approval-freeze-v3";
var FP_V4 = "ghost-approval-freeze-v4";
var FP_V5 = "ghost-approval-freeze-v5";
var FP_VERSION = FP_V5;
var hasHeaderLine = (v) => v === FP_V2 || v === FP_V3 || v === FP_V4 || v === FP_V5;
var hasPeriodClosed = (v) => v === FP_V4 || v === FP_V5;
var has13Columns = (v) => v === FP_V3 || v === FP_V4 || v === FP_V5;
var isV5 = (h) => !!h && h.frozenBy !== void 0 && h.periodClosed !== void 0 && h.rowsRead !== void 0;
var isV4 = (h) => !!h && h.frozenBy !== void 0 && h.periodClosed !== void 0;
var isV3 = (h) => !!h && h.frozenBy !== void 0;
var FP_COLUMNS = { v2: 5, v3: 13, v4: 13, v5: 13 };
var fpLine = (cells) => JSON.stringify(cells.map((c) => c === null || c === void 0 ? "" : String(c)));
var headerLine = (h) => isV5(h) ? fpLine([FP_V5, h.periodFrom, h.periodTo, h.jql, h.requestTypeIds, h.count, h.truncated, h.complete, h.periodClosed, h.rowsRead, h.frozenBy, h.frozenAt ?? ""]) : isV4(h) ? fpLine([FP_V4, h.periodFrom, h.periodTo, h.jql, h.requestTypeIds, h.count, h.truncated, h.complete, h.periodClosed, h.frozenBy, h.frozenAt ?? ""]) : isV3(h) ? fpLine([FP_V3, h.periodFrom, h.periodTo, h.jql, h.requestTypeIds, h.count, h.truncated, h.complete, h.frozenBy, h.frozenAt ?? ""]) : fpLine([FP_V2, h.periodFrom, h.periodTo, h.jql, h.requestTypeIds, h.count, h.truncated, h.complete]);
var rowLine = (r, v3 = false) => v3 ? fpLine([
  r.key,
  r.verdict,
  r.credited,
  r.creditedAccountId ?? "",
  r.recordedVote,
  r.completedDate,
  r.approverDecisions ?? "",
  r.transitionId ?? "",
  r.stepId ?? "",
  r.disposition ?? "",
  r.dispositionReason ?? "",
  r.dispositionByAccountId ?? "",
  r.dispositionAt ?? ""
]) : fpLine([r.key, r.verdict, r.credited, r.recordedVote, r.completedDate]);
var ROWS_13 = `Then one line per row, sorted by key (project in code-point order, then the number), each the array of the first 13 CSV columns in file order: [key, verdict, credited, credited_account_id, recorded_vote, approval_completed, approver_decisions, approval_transition_id, approval_step_id, disposition, disposition_reason, disposition_by_account_id, disposition_at]. Every line is compact JSON: no space after "," or ":"; non-ASCII characters (for example \u2014) written as themselves, not as \\u escapes; every value a string; an empty cell is "" (never null). Before hashing, undo the spreadsheet guard: a cell that starts with ' had one ' added; remove that one character. In Python: json.dumps(cells, separators=(",", ":"), ensure_ascii=False).`;
var FINGERPRINT_METHOD_V3 = 'SHA-256, hex, of the UTF-8 bytes of these lines joined by LF (\\n), no final newline. Line 1 is the header line printed below as fingerprint_header_line: ["ghost-approval-freeze-v3", period_from, period_to, jql, request_type_ids, count, truncated, complete, frozen_by_account_id, frozen_at]. ' + ROWS_13;
var FINGERPRINT_METHOD_V4 = 'SHA-256, hex, of the UTF-8 bytes of these lines joined by LF (\\n), no final newline. Line 1 is the header line printed below as fingerprint_header_line: ["ghost-approval-freeze-v4", period_from, period_to, jql, request_type_ids, count, truncated, complete, period_closed, frozen_by_account_id, frozen_at]. complete is as of frozen_at; period_closed is "true" only when the last day of the period (UTC) had ended at frozen_at, and "false" for an open period and for all dates. ' + ROWS_13;
var FINGERPRINT_METHOD = 'SHA-256, hex, of the UTF-8 bytes of these lines joined by LF (\\n), no final newline. Line 1 is the header line printed below as fingerprint_header_line: ["ghost-approval-freeze-v5", period_from, period_to, jql, request_type_ids, count, truncated, complete, period_closed, rows_read, frozen_by_account_id, frozen_at]. complete is as of frozen_at; period_closed is "true" only when the last day of the period (UTC) had ended at frozen_at, and "false" for an open period and for all dates. rows_read is "N of M": of the M changes in the scanned population (all periods, not only this one), N had a row read in or after the last finished scan; the app refuses to freeze unless N = M. ' + ROWS_13;
function canonical(rows, header) {
  const v3 = isV3(header);
  const body = [...rows].sort((a, b) => compareKeys(a.key, b.key)).map((r) => rowLine(r, v3));
  return (header ? [headerLine(header), ...body] : body).join("\n");
}
function fingerprint(rows, header) {
  return (0, import_node_crypto.createHash)("sha256").update(canonical(rows, header), "utf8").digest("hex");
}
var WORKED_EXAMPLE_V2 = {
  header: { periodFrom: "2026-10-01", periodTo: "2026-12-31", jql: "issuetype in (10009) ORDER BY key ASC", requestTypeIds: "108", count: "2", truncated: "false", complete: "true" },
  rows: [
    { key: "CHG-9", verdict: "NO_APPROVAL_RECORD", credited: "\u2014", recordedVote: "\u2014", completedDate: "" },
    { key: "CHG-10", verdict: "GHOST", credited: "Lee M\xFCller", recordedVote: "pending (approval-time snapshot)", completedDate: "2026-11-03T09:15:00.000Z" }
  ],
  sha256: ""
};
WORKED_EXAMPLE_V2.sha256 = fingerprint(WORKED_EXAMPLE_V2.rows, WORKED_EXAMPLE_V2.header);
var WORKED_EXAMPLE = {
  header: { ...WORKED_EXAMPLE_V2.header, frozenBy: "712020:00000000-0000-4000-8000-0000000000a1", frozenAt: "2027-01-04T10:00:00.000Z" },
  rows: [
    {
      key: "CHG-9",
      verdict: "NO_APPROVAL_RECORD",
      credited: "\u2014",
      creditedAccountId: "",
      recordedVote: "\u2014",
      completedDate: "",
      approverDecisions: "",
      transitionId: "",
      stepId: "",
      disposition: "",
      dispositionReason: "",
      dispositionByAccountId: "",
      dispositionAt: ""
    },
    {
      key: "CHG-10",
      verdict: "GHOST",
      credited: "Lee M\xFCller",
      creditedAccountId: "712020:00000000-0000-4000-8000-0000000001ee",
      recordedVote: "pending (approval-time snapshot)",
      completedDate: "2026-11-03T09:15:00.000Z",
      approverDecisions: "step 7 approved: 712020:00000000-0000-4000-8000-0000000001ee=pending@snapshot 2026-11-03T09:15:01.000Z",
      transitionId: "10457",
      stepId: "7",
      disposition: "exception",
      dispositionReason: "Rule \u201CCAB auto-approve\u201D ran as Lee; no CAB minute.",
      dispositionByAccountId: "712020:00000000-0000-4000-8000-0000000000c3",
      dispositionAt: "2026-11-04T08:00:00.000Z"
    }
  ],
  sha256: ""
};
WORKED_EXAMPLE.sha256 = fingerprint(WORKED_EXAMPLE.rows, WORKED_EXAMPLE.header);
var WORKED_EXAMPLE_V4 = {
  header: { ...WORKED_EXAMPLE.header, periodClosed: "true" },
  rows: WORKED_EXAMPLE.rows,
  sha256: ""
};
WORKED_EXAMPLE_V4.sha256 = fingerprint(WORKED_EXAMPLE_V4.rows, WORKED_EXAMPLE_V4.header);
var WORKED_EXAMPLE_V5 = {
  header: { ...WORKED_EXAMPLE_V4.header, rowsRead: "2 of 2" },
  rows: WORKED_EXAMPLE.rows,
  sha256: ""
};
WORKED_EXAMPLE_V5.sha256 = fingerprint(WORKED_EXAMPLE_V5.rows, WORKED_EXAMPLE_V5.header);
var WORKED_EXAMPLE_TEXT = (version = FP_VERSION) => {
  const ex = version === FP_V2 ? WORKED_EXAMPLE_V2 : version === FP_V3 ? WORKED_EXAMPLE : version === FP_V4 ? WORKED_EXAMPLE_V4 : WORKED_EXAMPLE_V5;
  return `Example: the 2 rows CHG-10 (GHOST, "Lee M\xFCller", pending, dated${version === FP_V2 ? "" : ", disposition exception"}) and CHG-9 (NO_APPROVAL_RECORD, "\u2014", "\u2014", no date${version === FP_V2 ? "" : ", no disposition"}) under the header ${headerLine(ex.header)} give the 3 lines ${canonical(ex.rows, ex.header).split("\n").join(" | ")} (CHG-9 sorts before CHG-10) and the SHA-256 ${ex.sha256}.`;
};
function coverage(last, p) {
  if (!last) return { complete: false, truncated: false, sentence: "No finished scan yet." };
  const truncated = !!last.truncated;
  const legacyCut = truncated && (last.order !== "updated-desc" || !last.readFrom);
  const floors = [];
  if (truncated && last.readFrom) floors.push(Date.parse(last.readFrom));
  let windowFrom;
  if (last.windowDays) {
    const w = Date.parse(last.startedAt) - last.windowDays * DAY2;
    floors.push(w);
    windowFrom = new Date(w).toISOString();
  }
  const floor = floors.length ? Math.max(...floors) : void 0;
  const complete = !legacyCut && (floor === void 0 || !!p && floor <= p.startMs);
  const out = { complete, truncated, ...last.readFrom ? { readFrom: last.readFrom } : {}, ...windowFrom ? { windowFrom } : {}, sentence: "" };
  const since = floor !== void 0 ? ymd(floor) : "";
  if (legacyCut) out.sentence = `The scan stopped at ${last.maxIssues ?? "?"} changes before this build ordered it by date, so no period is known to be complete. A Jira admin can press Scan now.`;
  else if (complete) out.sentence = truncated ? `The scan stopped at ${last.maxIssues ?? "?"} changes, newest-updated first, and read every change updated since ${since}, so ${p ? "this period" : "the population"} is complete.` : `Complete: the scan read every change of the population${last.windowDays ? ` updated in the last ${last.windowDays} days (admin setting)` : ""}.`;
  else out.sentence = `Incomplete: the scan read only changes updated since ${since}${truncated ? ` (it stopped at ${last.maxIssues ?? "?"} changes, newest-updated first)` : ` (admin scan window, ${last.windowDays} days)`}, so ${p ? "this period" : "all dates"} may be missing changes.`;
  return out;
}
function periodClosedAt(period, atIso) {
  if (!period) return false;
  const last = dayMs(period.to), at = Date.parse(atIso);
  return last !== void 0 && Number.isFinite(at) && at >= last + DAY2;
}
function completenessWords(m) {
  const closed = periodClosedAt(m.period, m.frozenAt);
  const raw = (m.coverage ?? "").replace(/^(?:Complete|Incomplete)(?: as of \S+; [^:]*)?: /, "");
  const detail = raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : "";
  const status = !m.complete ? "Incomplete" : closed ? `Complete as of ${m.frozenAt}; period closed` : m.period ? `Complete as of ${m.frozenAt}; period still open (its last day is ${m.period.to}, UTC), so changes approved or created after this freeze are not in it` : `Complete as of ${m.frozenAt}; all dates has no last day, so changes approved or created after this freeze are not in it`;
  return { closed, status, words: detail, text: detail ? `${status}: ${detail}` : status };
}
var jqlString = (s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
function reproducibleJql(o) {
  const parts = [`issuetype in (${o.issueTypeIds.join(", ")})`];
  if (o.requestTypeNames && o.requestTypeNames.length) {
    const f = o.requestTypeField && /^customfield_\d+$/.test(o.requestTypeField) ? `cf[${o.requestTypeField.slice("customfield_".length)}]` : '"Request Type"';
    parts.push(`(${f} in (${[...new Set(o.requestTypeNames)].map(jqlString).join(", ")}) OR ${f} is EMPTY)`);
  }
  if (o.period) parts.push(`updated >= "${ymd(o.period.startMs - DAY2)}" AND created < "${ymd(o.period.endMs + DAY2)}"`);
  return `${parts.join(" AND ")} ORDER BY key ASC`;
}
var JQL_NOTE = "Re-run it in Jira issue search. Dates are one day wider than the period on each side (JQL reads dates in your own time zone), so it returns a superset: keep the rows whose approval date (or created date, when no step was decided) falls in the period. Request types are matched by name; their ids are listed separately.";
function fpHeaderOf(m) {
  return {
    periodFrom: m.period?.from ?? "",
    periodTo: m.period?.to ?? "",
    jql: m.jql,
    requestTypeIds: (m.requestTypeIds ?? []).join(","),
    count: String(m.count),
    truncated: m.truncated ? "true" : "false",
    complete: m.complete ? "true" : "false",
    ...has13Columns(m.fpVersion) ? { frozenBy: m.frozenBy ?? "", frozenAt: m.frozenAt ?? "" } : {},
    ...hasPeriodClosed(m.fpVersion) ? { periodClosed: m.periodClosed ? "true" : "false" } : {},
    ...m.fpVersion === FP_V5 ? { rowsRead: rowsReadCell(m.rowsRead) } : {}
  };
}
var rowsReadCell = (r) => r ? `${r.read} of ${r.total}` : "";
var CHUNK = 400;
var KVS_VALUE_MAX_BYTES = 240 * 1024;
var CHUNK_MAX_BYTES = 15e4;
var bytesOf = (v) => new TextEncoder().encode(JSON.stringify(v)).length;
function chunkRows(rows, maxBytes = CHUNK_MAX_BYTES, maxRows = CHUNK) {
  const out = [];
  let cur = [], size = 2;
  for (const r of rows) {
    const b = bytesOf(r) + 1;
    if (cur.length && (size + b > maxBytes || cur.length >= maxRows)) {
      out.push(cur);
      cur = [];
      size = 2;
    }
    cur.push(r);
    size += b;
  }
  if (cur.length || out.length === 0) out.push(cur);
  return out;
}
var MAX_FREEZES = 20;
async function listFreezes(deps) {
  return (await deps.store.get(K.freezeIndex))?.freezes ?? [];
}
async function loadFrozenRows(deps, meta) {
  const out = [];
  for (let i = 0; i < meta.chunks; i++) out.push(...await deps.store.get(K.freezeChunk(meta.id, i)) ?? []);
  return out;
}
var FIELDS_V2 = ["verdict", "credited", "recordedVote", "completedDate"];
var FIELDS_V3 = [...FIELDS_V2, "creditedAccountId", "approverDecisions", "disposition", "dispositionReason"];
var FIELD_WORDS = {
  verdict: "verdict",
  credited: "Jira credits",
  recordedVote: "vote recorded",
  completedDate: "approval completed",
  creditedAccountId: "credited account id",
  approverDecisions: "approver decisions",
  disposition: "disposition",
  dispositionReason: "disposition reason"
};
function diffRows(frozen, now, cap = 50, v3 = false) {
  const FIELDS = v3 ? FIELDS_V3 : FIELDS_V2;
  const a = new Map(frozen.map((r) => [r.key, r])), b = new Map(now.map((r) => [r.key, r]));
  const items = [];
  for (const [k, r] of a) {
    const n = b.get(k);
    if (!n) {
      items.push({ key: k, kind: "removed", changes: [] });
      continue;
    }
    const changes = FIELDS.filter((f) => (r[f] ?? "") !== (n[f] ?? "")).map((f) => ({ field: FIELD_WORDS[f], from: r[f] ?? "", to: n[f] ?? "" }));
    if (changes.length) items.push({ key: k, kind: "changed", changes });
  }
  for (const k of b.keys()) if (!a.has(k)) items.push({ key: k, kind: "added", changes: [] });
  items.sort((x, y) => compareKeys(x.key, y.key));
  return { changed: items.length, items: items.slice(0, cap) };
}
function csvCell(v) {
  let s = v === null || v === void 0 ? "" : String(v);
  if (/^[=+\-@\t\r']/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
var CSV_COLUMNS_V2 = [
  { head: "key", get: (r) => r.key },
  { head: "verdict", get: (r) => r.verdict },
  { head: "credited", get: (r) => r.credited },
  { head: "recorded_vote", get: (r) => r.recordedVote },
  { head: "approval_completed", get: (r) => r.completedDate },
  { head: "created", get: (r) => r.created },
  { head: "period_basis", get: (r) => r.periodBasis },
  { head: "request_type", get: (r) => r.requestType },
  { head: "was_this_you", get: (r) => r.answer },
  { head: "exception", get: (r) => r.exceptionKey },
  { head: "sentence", get: (r) => r.sentence }
];
var CSV_COLUMNS = [
  { head: "key", get: (r) => r.key },
  { head: "verdict", get: (r) => r.verdict },
  { head: "credited", get: (r) => r.credited },
  { head: "credited_account_id", get: (r) => r.creditedAccountId ?? "" },
  { head: "recorded_vote", get: (r) => r.recordedVote },
  { head: "approval_completed", get: (r) => r.completedDate },
  { head: "approver_decisions", get: (r) => r.approverDecisions ?? "" },
  { head: "approval_transition_id", get: (r) => r.transitionId ?? "" },
  { head: "approval_step_id", get: (r) => r.stepId ?? "" },
  { head: "disposition", get: (r) => r.disposition ?? "" },
  { head: "disposition_reason", get: (r) => r.dispositionReason ?? "" },
  { head: "disposition_by_account_id", get: (r) => r.dispositionByAccountId ?? "" },
  { head: "disposition_at", get: (r) => r.dispositionAt ?? "" },
  { head: "disposition_by", get: (r) => r.dispositionBy ?? "" },
  { head: "approver_names", get: (r) => r.approverNames ?? "" },
  { head: "created", get: (r) => r.created },
  { head: "period_basis", get: (r) => r.periodBasis },
  { head: "request_type", get: (r) => r.requestType },
  { head: "was_this_you_self_attested", get: (r) => r.answer },
  { head: "how_approved_self_attested", get: (r) => r.howApproved ?? "" },
  { head: "exception", get: (r) => r.exceptionKey },
  { head: "sentence", get: (r) => r.sentence },
  // D15: after every older column, so column positions in files of earlier builds do not move. Not fingerprinted.
  { head: "rule_candidates", get: (r) => ruleCell(r, r.ruleCandidates) },
  { head: "rule_candidate_owners", get: (r) => ruleCell(r, r.ruleOwners) },
  { head: "rule_candidate_actor_settings", get: (r) => ruleCell(r, r.ruleActors) },
  { head: "rule_candidate_last_edited", get: (r) => ruleCell(r, r.ruleLastEdited) }
];
var RULE_ROWS = ["GHOST", "GHOST_NO_SNAPSHOT", "AUTOMATION_APP"];
var ruleCell = (r, v) => v !== void 0 ? v : RULE_ROWS.includes(r.verdict) ? "Not measured" : "";
var RULE_COLUMNS_NOTE = `rule_candidate columns: Jira's History does not name the Automation rule behind an approval, and apps cannot read Automation rules or its audit log. These four cells list the rules, in the export file a Jira admin loaded into the app, that can approve or decline as the credited account in the change's project and existed at the approval: candidates, not proof (the file is a copy from the day it was exported; a rule deleted or edited since is not in it as it ran). Owner = the rule's author account in that file. Candidates are joined by " | " in the same order in each cell. Filled on ghost rows and on approvals authored by an app account; "Not measured" = no file was loaded, or the row was frozen before this column existed. Not fingerprinted`;
var COLUMN_NOTES = [
  "identity: credited_account_id is the Atlassian account id of the History author Jira credits; approval_transition_id is the id of that History (changelog) entry; approval_step_id is the id of the approval step in the approvals record. Re-perform a row from Jira with GET /rest/api/3/issue/{key}/changelog and GET /rest/servicedeskapi/request/{key}/approval",
  'approver_decisions: per approval step, "step <id> <final decision>: <account id>=<decision>; \u2026", steps joined by " | ". No mark = read from the approvals record at scan time; Jira records no time per approver there (approval_completed is when the step was decided). "@snapshot <time>" = read from the copy taken at the approval moment, with that moment. On a group step read later by the app, Jira lists only approvers who decided, so a pending approver appears only with @snapshot. approver_names repeats the cell with display names and is not fingerprinted',
  "disposition: set by a Jira admin or a change manager in the app (exception / control documented / standard change (pre-approved)), with a reason, the account id that set it and the time; empty = none recorded when the population was frozen. disposition_by is the display name and is not fingerprinted",
  "self_attested: was_this_you_self_attested and how_approved_self_attested are the credited person's own statements after the fact. They are not approval evidence and are not fingerprinted"
];
function toCsv(meta, rows, withheld) {
  const hl = hasHeaderLine(meta.fpVersion);
  const v3 = has13Columns(meta.fpVersion);
  const cols = v3 ? CSV_COLUMNS : CSV_COLUMNS_V2;
  const cw = completenessWords(meta);
  const who = v3 ? `${meta.frozenByName ? `${meta.frozenByName} (account id ${meta.frozenBy})` : `account id ${meta.frozenBy} (no display name on record)`}` : meta.frozenBy;
  const head = [
    `# Ghost Approval frozen population ${meta.id}`,
    `# fingerprint_sha256: ${meta.fingerprint}`,
    `# fingerprint_method: ${meta.method}`,
    ...hl ? [`# fingerprint_header_line: ${meta.headerLine ?? headerLine(fpHeaderOf(meta))}`, `# fingerprint_example: ${WORKED_EXAMPLE_TEXT(meta.fpVersion)}`] : [],
    "# spreadsheet safety: a cell that starts with = + - @ tab CR or ' carries one extra leading ' in this file; remove that one character before recomputing",
    `# period: ${meta.period ? `${meta.period.label} (${meta.period.from} to ${meta.period.to} inclusive, UTC)` : "all dates"}`,
    `# period_basis: ${meta.basis}`,
    `# rows: ${meta.count}${meta.truncated ? ` \xB7 truncated: the scan stopped at ${meta.maxIssues} changes` : " \xB7 not truncated"}${hl ? ` \xB7 ${meta.complete ? cw.text : `INCOMPLETE: ${cw.words}`}` : ""}`,
    ...hl ? [`# period_closed: ${cw.closed ? "true" : "false"}${hasPeriodClosed(meta.fpVersion) ? " (in the fingerprinted header line)" : " (worked out from the period and frozen_at; this older file does not carry it in its fingerprint)"}`] : [],
    // D16 (r4 P0 7): the read check made at the freeze. Older freezes did not make it, and the file says so.
    ...v3 ? [`# rows_read: ${rowsReadWords(meta)}`] : [],
    `# population: ${meta.population}`,
    ...hl ? [`# request_type_ids: ${(meta.requestTypeIds ?? []).join(",") || "none (issue types only)"}`] : [],
    `# jql: ${meta.jql}`,
    ...hl ? [`# jql_note: ${JQL_NOTE}`, `# scan_jql: ${meta.scanJql ?? ""}`] : [],
    ...v3 ? [
      `# frozen_by: ${who}`,
      `# frozen_at: ${meta.frozenAt}`,
      ...COLUMN_NOTES.map((n) => `# ${n}`),
      `# ${RULE_COLUMNS_NOTE}`,
      `# rules_file: ${meta.rulesFile ?? `not recorded: this population was frozen by build ${meta.build}, before the rule columns existed`}`
    ] : [],
    `# scan: ${meta.scanId} finished ${meta.scanFinishedAt} \xB7 frozen ${meta.frozenAt} by ${v3 ? `account id ${meta.frozenBy}` : meta.frozenBy} \xB7 build ${meta.build}`,
    ...withheld ? [`# withheld: ${withheld} row(s) of projects no longer on the app's allow-list; the fingerprint covers the full frozen population, so it will not match this file until they are back`] : [],
    ...hl ? recomputePy(v3 ? FP_COLUMNS.v3 : FP_COLUMNS.v2).map((l) => `# py| ${l}`) : []
  ].map((l) => l.replace(/[\r\n]+/g, " "));
  const lines = [cols.map((c) => c.head).join(","), ...[...rows].sort((a, b) => compareKeys(a.key, b.key)).map((r) => cols.map((c) => csvCell(c.get(r))).join(","))];
  return [...head, ...lines].join("\r\n") + "\r\n";
}
function rowsReadWords(meta) {
  return meta.fpVersion === FP_V5 && meta.rowsRead ? `${rowsReadCell(meta.rowsRead)} changes of the scanned population (all periods) had a row read in or after the last finished scan; a freeze is refused while any is unread (in the fingerprinted header line)` : `not recorded: this population was frozen by build ${meta.build}, before a freeze checked every row against the scan`;
}
var recomputePy = (n) => [
  "import csv, hashlib, io, json, sys  # usage: python3 recompute.py <this file.csv>",
  "text = open(sys.argv[1], encoding='utf-8', newline='').read(); nl = '\\r\\n' if '\\r\\n' in text else '\\n'  # LF: the file was copied as text",
  "head = [l for l in text.split(nl) if l.startswith('# ')]",
  "line1 = next(l for l in head if l.startswith('# fingerprint_header_line: ')).split(': ', 1)[1]",
  "body = nl.join(l for l in text.split(nl) if not l.startswith('#'))",
  "rows = list(csv.reader(io.StringIO(body)))[1:]  # rows are already sorted by key in this file",
  `u = lambda c: c[1:] if c.startswith("'") else c  # undo the spreadsheet guard`,
  `lines = [line1] + [json.dumps([u(c) for c in r[:${n}]], separators=(',', ':'), ensure_ascii=False) for r in rows if r]`,
  "print(hashlib.sha256('\\n'.join(lines).encode('utf-8')).hexdigest())"
];
var RECOMPUTE_PY = recomputePy(FP_COLUMNS.v3);
function populationWords(cfg, catalog, last) {
  const names = new Map((catalog?.requestTypes ?? []).map((r) => [r.id, r.name]));
  const ids = last?.requestTypeIds ?? effectiveChangeTypes(cfg, catalog?.requestTypes ?? []).map((r) => r.id);
  const listed = ids.map((id) => names.get(id) ?? `request type ${id}`);
  const shown = listed.length > 6 ? `${listed.slice(0, 6).join(", ")} and ${listed.length - 6} more` : listed.join(", ");
  const parts = [];
  parts.push(cfg.changeRequestTypes && cfg.changeRequestTypes.length ? `Request types chosen by a Jira admin: ${shown || "none"}.` : `Request types whose name reads like a change (change, deploy, release), on a "Change" work type ("[System] Change" or "Change") or on "Service request with approvals": ${shown || "none found"}.`);
  parts.push("Changes with no request type on those issue types are kept.");
  if (last && last.excludedOtherType) parts.push(`${last.excludedOtherType} other request type${last.excludedOtherType === 1 ? "" : "s"}' changes on the same issue types were left out.`);
  if (cfg.periodDays) parts.push(`The scan reads only changes updated in the last ${cfg.periodDays} days (admin setting).`);
  if (cfg.standardRequestTypes && cfg.standardRequestTypes.length) parts.push(`Marked standard (pre-approved): ${cfg.standardRequestTypes.map((x) => names.get(x) ?? x).join(", ")}.`);
  return parts.join(" ");
}

// src/scan.ts
var DEFAULT_CONFIG = { periodDays: null, maxIssues: 2e3 };
var QUEUE_PART_BYTES = 15e4;
var QUEUE_PART_ROWS = 1e3;
var queuedOf = (s) => s ? s.queued ?? s.queue?.length ?? 0 : 0;
async function loadQueue(deps, s) {
  if (s.queueParts === void 0) return s.queue ?? [];
  const out = [];
  for (let i = 0; i < s.queueParts; i++) out.push(...await deps.store.get(K.scanQueue(s.id, i)) ?? []);
  return out.slice(0, s.queued ?? out.length);
}
async function saveQueue(deps, s, queue) {
  const parts = queue.length ? chunkRows(queue, QUEUE_PART_BYTES, QUEUE_PART_ROWS) : [];
  const had = s.queueParts ?? 0;
  for (let i = Math.max(0, had - 1); i < parts.length; i++) await deps.store.set(K.scanQueue(s.id, i), parts[i]);
  for (let i = parts.length; i < had; i++) await deps.store.del(K.scanQueue(s.id, i));
  s.queueParts = parts.length;
  s.queued = queue.length;
  delete s.queue;
}
async function dropQueues(deps, keepId, only = false) {
  for (const x of await deps.store.list(K.scanQueuePrefix)) if (x.key.startsWith(`${K.scanQueuePrefix}${keepId}:`) === only) await deps.store.del(x.key);
}
var QUEUE_REFUSED = (n) => `The scan stopped: the app's storage did not take the list of ${n} changes it had found. Nothing of this scan was kept; the results of the last finished scan are unchanged. Press Scan again; if it repeats, a Jira admin can set a shorter scan window in Settings.`;
var SETUP_COPY = {
  no_approvals_field: "No service space with an approval step yet: this site has no Approvals field, so there is no approval record to read.",
  no_change_types: "No request type on this site reads like a change. A Jira admin can choose the Change request types in Settings."
};
function setupOf(s) {
  if (!s || s.phase !== "failed") return null;
  if (s.setup) return s.setup;
  if (/^This site has no Approvals field/.test(s.failure ?? "")) return "no_approvals_field";
  if (/^No request type on this site reads like a change/.test(s.failure ?? "")) return "no_change_types";
  return null;
}
var MAX_STEPS = 10;
var MAX_VOTES = 50;
function approverVotes(approvals, snapshot) {
  const out = /* @__PURE__ */ new Map();
  if (approvals && approvals.kind === "ok") {
    for (const s of approvals.steps.slice(0, MAX_STEPS)) {
      out.set(s.id, { stepId: s.id, stepName: s.name, finalDecision: s.finalDecision, votes: s.approvers.slice(0, MAX_VOTES).map((a) => ({
        accountId: a.approver.accountId,
        ...a.approver.displayName ? { displayName: a.approver.displayName } : {},
        decision: a.approverDecision,
        source: "reread"
      })) });
    }
  }
  for (const s of (snapshot?.steps ?? []).slice(0, MAX_STEPS)) {
    const cur = out.get(s.id) ?? { stepId: s.id, stepName: s.name, finalDecision: s.finalDecision, votes: [] };
    for (const a of s.approvers.slice(0, MAX_VOTES)) {
      if (cur.votes.some((v) => v.accountId === a.approver.accountId) || cur.votes.length >= MAX_VOTES) continue;
      cur.votes.push({ accountId: a.approver.accountId, ...a.approver.displayName ? { displayName: a.approver.displayName } : {}, decision: a.approverDecision, source: "snapshot", at: snapshot.at });
    }
    out.set(s.id, cur);
  }
  return [...out.values()].filter((s) => s.stepId);
}
var SEARCH_FIELDS = (f) => ["summary", "created", "updated", "status", "reporter", ...[f.requestType, f.approvers, f.approverGroups].filter((x) => !!x)];
var LEASE_MS = 6e4;
var BEAT_MS = 2e4;
var RESCAN_AFTER_MS = 55 * 6e4;
var CONCURRENCY = 5;
var SEEN_PART = 500;
async function loadMarks(deps) {
  const out = /* @__PURE__ */ new Map();
  for (const { value: p } of await deps.store.list(K.seenPrefix)) {
    if (!p || !Array.isArray(p.keys)) continue;
    p.keys.forEach((k, i) => {
      const at = p.base + (p.ms?.[i] ?? 0);
      const cur = out.get(k);
      if (Number.isFinite(at) && (!cur || cur.at < at)) out.set(k, { at, scanId: p.scanId });
    });
  }
  return out;
}
function withMark(row, marks) {
  const m = marks.get(row.key);
  if (!m) return row;
  const own = Date.parse(row.scannedAt);
  return Number.isFinite(own) && own >= m.at ? row : { ...row, scannedAt: new Date(m.at).toISOString(), scanId: m.scanId };
}
async function readRow(deps, key, marks) {
  const row = await deps.store.get(K.row(key));
  return row ? withMark(row, marks ?? await loadMarks(deps)) : void 0;
}
var canon = (v) => Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;
function sameRow(a, b) {
  const bare = (r) => {
    const { scannedAt: _at, scanId: _id, ...rest } = r;
    return JSON.stringify(canon(rest));
  };
  return bare(a) === bare(b);
}
async function settleMarks(deps, scanId) {
  try {
    const parts = await deps.store.list(K.seenPrefix);
    const older = parts.filter((x) => x.value?.scanId !== scanId);
    if (!older.length) return;
    const mine = new Set(parts.filter((x) => x.value?.scanId === scanId).flatMap((x) => x.value.keys ?? []));
    const best = /* @__PURE__ */ new Map();
    for (const { value: p } of older) (p?.keys ?? []).forEach((k, i) => {
      const at = p.base + (p.ms?.[i] ?? 0);
      if (!mine.has(k) && Number.isFinite(at) && (best.get(k)?.at ?? -Infinity) < at) best.set(k, { at, scanId: p.scanId });
    });
    for (const [key] of best) {
      const row = await deps.store.get(K.row(key));
      if (!row) continue;
      const next = withMark(row, best);
      if (next !== row) await deps.store.set(K.row(key), next);
    }
    for (const x of older) await deps.store.del(x.key);
  } catch (e) {
    deps.log("scan: older read marks not folded", { name: e?.name ?? "unknown" });
  }
}
var fnv = (str, seed) => {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
};
function rowDigest(r) {
  const { scannedAt: _at, scanId: _id, ...rest } = r;
  const text = JSON.stringify(canon(rest));
  return fnv(text, 2166136261) + fnv(text, 84696351);
}
async function markRowDirty(deps, key) {
  await deps.store.set(K.rowDirty(key), { at: deps.now() });
}
var DIRTY_MARGIN_MS = 6e4;
async function loadThrift(deps) {
  const dirty = /* @__PURE__ */ new Map();
  let sums = {};
  let snaps = /* @__PURE__ */ new Map();
  try {
    for (const { key, value } of await deps.store.list(K.snap(""))) {
      if (key === K.sums) sums = value?.sums ?? {};
      else if (key.startsWith(K.rowDirtyPrefix)) dirty.set(key.slice(K.rowDirtyPrefix.length), Number(value?.at) || 0);
      else if (!key.startsWith(K.snapMeta) && value?.snaps) snaps.set(key.slice(K.snap("").length), value);
    }
  } catch {
    sums = {};
    dirty.clear();
    snaps = null;
  }
  return { sums, dirty, snaps, next: /* @__PURE__ */ new Map(), rows: /* @__PURE__ */ new Map() };
}
async function saveThrift(deps, t, scanId, t0, keys) {
  try {
    const merged = { ...t.sums };
    for (const [k, d] of t.next) merged[k] = d;
    const sums = keys ? Object.fromEntries(keys.filter((k) => merged[k] !== void 0).map((k) => [k, merged[k]])) : merged;
    const same = Object.keys(sums).length === Object.keys(t.sums).length && Object.entries(sums).every(([k, d]) => t.sums[k] === d);
    if (!same) await deps.store.set(K.sums, { scanId, sums });
    for (const [k, at] of t.dirty) if (t.next.has(k) && at < t0 - DIRTY_MARGIN_MS) await deps.store.del(K.rowDirty(k));
    return !!keys && keys.every((k) => sums[k] !== void 0);
  } catch (e) {
    deps.log("scan: row digests not stored", { name: e?.name ?? "unknown", code: e?.code ?? "" });
    return false;
  }
}
function countRows(rows) {
  const c = { total: rows.length, ghost: 0, exceptions: 0, noRecord: 0, byVerdict: {} };
  for (const r of rows) {
    c.byVerdict[r.verdict] = (c.byVerdict[r.verdict] ?? 0) + 1;
    if (r.verdict === "GHOST" || r.verdict === "GHOST_NO_SNAPSHOT") c.ghost += 1;
    if (EXCEPTION_VERDICTS.includes(r.verdict)) c.exceptions += 1;
    if (r.verdict === "NO_APPROVAL_RECORD") c.noRecord += 1;
  }
  return c;
}
function readCheck(keys, rows, scanStartedAt) {
  const since = Date.parse(scanStartedAt);
  const at = new Map(rows.map((r) => [r.key, Date.parse(r.scannedAt)]));
  const unread = [...new Set(keys)].filter((k) => {
    const t = at.get(k);
    return t === void 0 || !Number.isFinite(t) || !Number.isFinite(since) || t < since;
  }).sort(compareKeys);
  const total = new Set(keys).size;
  return { total, read: total - unread.length, unread };
}
var SHOWN = 5;
function unreadWords(u, rows = []) {
  const { total, n } = u;
  const shown = u.keys.slice(0, SHOWN);
  const names = `${shown.join(", ")}${n > shown.length ? ` and ${n - shown.length} more` : ""}`;
  const have = new Set(rows.map((r) => r.key));
  const old = u.keys.filter((k) => have.has(k)).length;
  const where = old === 0 ? `${n === 1 ? "It is" : "They are"} not in the list or the counts below` : old === u.keys.length ? `${n === 1 ? "Its row is" : "Their rows are"} shown as last read earlier` : "Some are not in the list or the counts below, and the others are shown as last read earlier";
  return {
    scan: `Scan finished: ${total - n} of ${total} changes read; ${n} could not be read (${names}). Press Scan now to read ${n === 1 ? "it" : "them"} again; the hourly re-check also retries.`,
    page: `${n} of the ${total} changes in the population could not be read in the last scan (${names}). ${where}. A Jira admin can press Scan now (the hourly re-check also retries); a freeze is refused until every change is read.`,
    freeze: `${n} change${n === 1 ? "" : "s"} could not be read; Scan now, then freeze. The last scan left no fresh row for ${n === 1 ? "it" : "them"} (${names}), so a freeze now would miss ${n === 1 ? "it or keep its old row" : "them or keep their old rows"}. Nothing was frozen.`
  };
}
function countsLine(c) {
  return `${c.total} change${c.total === 1 ? "" : "s"} \xB7 ${c.ghost} ghost \xB7 ${c.noRecord} no approval record`;
}
async function call2(deps, method, path, body) {
  let r = await deps.jira(method, path, body);
  if (r.status === 429) {
    await deps.sleep(Math.min(Math.max(r.retryAfter ?? 2, 1), 5) * 1e3);
    r = await deps.jira(method, path, body);
  }
  return r;
}
async function populationIssueTypes(deps, cfg, fresh = false) {
  if (cfg.issueTypeIds && cfg.issueTypeIds.length && !(cfg.changeRequestTypes && cfg.changeRequestTypes.length)) return { ids: cfg.issueTypeIds };
  const cat = await loadCatalog(deps, fresh);
  if (cat.failure) return { ids: [], failure: cat.failure };
  const eff = effectiveChangeTypes(cfg, cat.requestTypes);
  const ids = [...new Set(eff.map((r) => r.issueTypeId))].sort();
  return { ids, requestTypeIds: eff.map((r) => r.id), ...ids.length === 0 ? { nothing: noChangeTypesSentence(cat.requestTypes) } : {} };
}
function buildJql(ids, periodDays) {
  const base = `issuetype in (${ids.join(", ")})`;
  return `${base}${periodDays ? ` AND updated >= -${Math.floor(periodDays)}d` : ""} ORDER BY updated DESC, key DESC`;
}
function entryFrom(issue, f) {
  const fields = issue?.fields ?? {};
  const rt = f.requestType ? fields[f.requestType] : void 0;
  const rtId = String(rt?.requestType?.id ?? "");
  const rtName = String(rt?.requestType?.name ?? "");
  const groups = f.approverGroups ? fields[f.approverGroups] : void 0;
  const users = f.approvers ? fields[f.approvers] : void 0;
  const step = Array.isArray(groups) && groups.length ? "g" : Array.isArray(users) && users.length ? "u" : "";
  const e = [String(issue.key), rtId, rtName, step, rt ? 1 : 0];
  const created = isoTime(fields.created);
  e[5] = created ?? "";
  e[6] = typeof fields.status?.name === "string" ? fields.status.name : "";
  e[7] = typeof fields.reporter?.accountId === "string" ? fields.reporter.accountId : "";
  e[8] = isoTime(fields.updated) ?? "";
  while (e.length > 5 && !e[e.length - 1]) e.pop();
  return e;
}
function isoTime(v) {
  if (v && typeof v === "object") {
    const d = v;
    if (typeof d.epochMillis === "number" && Number.isFinite(d.epochMillis)) return new Date(d.epochMillis).toISOString();
    return isoTime(d.iso8601);
  }
  if (typeof v !== "string" || !v) return void 0;
  const t = Date.parse(v.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isFinite(t) ? new Date(t).toISOString() : void 0;
}
async function readChangelog(deps, key) {
  const all = [];
  for (let startAt = 0, pages = 0; pages < 20; pages++) {
    const r = await call2(deps, "GET", `/rest/api/3/issue/${encodeURIComponent(key)}/changelog?startAt=${startAt}&maxResults=100`);
    if (r.status !== 200 || !Array.isArray(r.body?.values)) return void 0;
    all.push(...r.body.values);
    if (r.body.isLast !== false || r.body.values.length === 0) break;
    startAt += r.body.values.length;
  }
  return toChangelog(all);
}
async function classifyKey(deps, entry, cfg, scanId, seen, thrift, opts = {}) {
  let e;
  if (typeof entry === "string") {
    const f = await discoverFields(deps);
    const r = await call2(deps, "GET", `/rest/api/3/issue/${encodeURIComponent(entry)}?fields=${SEARCH_FIELDS(f).join(",")}`);
    e = r.status === 200 ? entryFrom({ ...r.body, key: entry }, f) : [entry, "", "", "", 0];
  } else e = entry;
  const [key, rtId, rtName, step, rtPresent, created, status, reporter] = e;
  const a = await call2(deps, "GET", `/rest/servicedeskapi/request/${encodeURIComponent(key)}/approval?start=0&limit=50`);
  const approvals = toApprovalsRead(a.status, a.body, "asApp");
  const needsChangelog = approvals.kind === "ok" && approvals.steps.some((s) => s.finalDecision === "approved");
  const changelog = needsChangelog ? await readChangelog(deps, key) : [];
  const stepType = step === "g" ? "group" : step === "u" ? "user" : void 0;
  const build = (snaps) => {
    const snapshot = pickSnapshot(snaps, changelog);
    const row = classifyChange({
      key,
      approvals,
      changelog,
      snapshot,
      stepType,
      requestType: { present: rtPresent === 1 || approvals.kind === "ok", ...rtId ? { id: rtId } : {}, ...rtName ? { name: rtName } : {} },
      standardChangeRequestTypes: cfg.standardRequestTypes,
      ...status ? { currentStatus: status } : {},
      ...reporter ? { reporter } : {}
    });
    const stored2 = {
      ...row,
      label: VERDICT_LABEL[row.verdict],
      scannedAt: new Date(deps.now()).toISOString(),
      snapshotUsed: row.voteSource === "snapshot" || row.evidence.views.includes("snapshot")
    };
    if (rtName) stored2.requestTypeName = rtName;
    if (scanId) stored2.scanId = scanId;
    if (approvals.kind === "ok") {
      const decided = approvals.steps.filter((x) => x.finalDecision !== "pending" && x.completedDate);
      const own = decided.find((x) => x.id === row.evidence.approvalStepId) ?? decided[decided.length - 1];
      const done = own ? isoTime(own.completedDate) : void 0;
      if (done) stored2.completedAt = done;
    }
    if (created) stored2.createdAt = created;
    const votes = approverVotes(approvals, snapshot);
    if (votes.length) stored2.approvers = votes;
    return stored2;
  };
  const snapsOf = (v) => v ? Object.values(v.snaps) : [];
  const fresh = !thrift?.snaps || thrift.dirty.has(key);
  const held = fresh ? await deps.store.get(K.snap(key)) : await Promise.resolve(thrift.snaps.get(key));
  let stored = build(snapsOf(held));
  if (approvals.kind === "error") deps.log("scan: approvals read not ok", { key, status: approvals.status, reason: stored.reason });
  if (seen && thrift) {
    let d = rowDigest(stored);
    if (!thrift.dirty.has(key) && thrift.sums[key] === d) {
      thrift.next.set(key, d);
      thrift.rows.set(key, stored);
      seen(key, Date.parse(stored.scannedAt));
      return stored;
    }
    const prev = await deps.store.get(K.row(key));
    if (prev && sameRow(prev, stored)) {
      thrift.next.set(key, d);
      thrift.rows.set(key, stored);
      seen(key, Date.parse(stored.scannedAt));
      return stored;
    }
    const now = fresh ? held : await deps.store.get(K.snap(key));
    if (!fresh && JSON.stringify(now ?? null) !== JSON.stringify(held ?? null)) {
      stored = build(snapsOf(now));
      d = rowDigest(stored);
      if (prev && sameRow(prev, stored)) {
        thrift.next.set(key, d);
        thrift.rows.set(key, stored);
        seen(key, Date.parse(stored.scannedAt));
        return stored;
      }
    }
    await deps.store.set(K.row(key), stored);
    thrift.next.set(key, d);
    thrift.rows.set(key, stored);
    return stored;
  }
  if (seen) {
    const prev = await deps.store.get(K.row(key));
    if (prev && sameRow(prev, stored)) {
      seen(key, Date.parse(stored.scannedAt));
      return stored;
    }
  }
  if (!seen && !opts.noRowYet) await markRowDirty(deps, key);
  await deps.store.set(K.row(key), stored);
  return stored;
}
function shouldClassifyLive(outcome, event, state) {
  if (outcome === "stored") return true;
  if (outcome !== "no_approvals_in_payload") return false;
  const t = event?.issue?.fields?.issuetype;
  const known = state?.issueTypeIds ?? [];
  if (t?.id === void 0 || t?.id === null) return known.length > 0;
  if (known.includes(String(t.id))) return true;
  const name = typeof t.name === "string" ? t.name : "";
  return isChangeIssueType({ name }) || isApprovalIssueType({ name });
}
async function liveGate(deps, outcome, event, state) {
  if (shouldClassifyLive(outcome, event, state)) return true;
  const id = event?.issue?.fields?.issuetype?.id;
  if (outcome !== "no_approvals_in_payload" || id === void 0 || id === null) return false;
  const chosen = (await deps.store.get(K.config))?.changeRequestTypes ?? [];
  if (!chosen.length) return false;
  const cat = await deps.store.get(K.catalog);
  return !!cat?.requestTypes.some((r) => chosen.includes(r.id) && r.issueTypeId === String(id));
}
var LIVE_FRESH_WINDOW_MS = 10 * 6e4;
var LIVE_FRESH_MAX = 6;
var LIVE_SCAN_BUDGET_MS = 12e3;
async function mayReadCatalog(deps, requestTypeId) {
  const now = deps.now();
  const st = await deps.store.get(K.liveAsk) ?? { asked: {}, reads: [] };
  const asked = Object.fromEntries(Object.entries(st.asked ?? {}).filter(([, at]) => now - at < LIVE_FRESH_WINDOW_MS));
  const reads = (st.reads ?? []).filter((at) => now - at < LIVE_FRESH_WINDOW_MS);
  if (asked[requestTypeId] !== void 0 || reads.length >= LIVE_FRESH_MAX) return false;
  asked[requestTypeId] = now;
  reads.push(now);
  await deps.store.set(K.liveAsk, { asked: Object.fromEntries(Object.entries(asked).slice(-50)), reads });
  return true;
}
async function populationNow(deps, cfg, requestTypeId) {
  if (cfg.issueTypeIds && cfg.issueTypeIds.length && !(cfg.changeRequestTypes && cfg.changeRequestTypes.length)) return populationIssueTypes(deps, cfg);
  const cached = await deps.store.get(K.catalog);
  const held = !!requestTypeId && !!cached?.requestTypes?.some((r) => r.id === requestTypeId);
  const fresh = !held && !!requestTypeId && await mayReadCatalog(deps, requestTypeId);
  return populationIssueTypes(deps, cfg, fresh);
}
async function classifyLive(deps, key, opts = {}) {
  const state = await deps.store.get(K.scanState);
  const cfg = await getConfig(deps);
  const f = await discoverFields(deps);
  const r = await call2(deps, "GET", `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${[...SEARCH_FIELDS(f), "issuetype", "created"].join(",")}`);
  if (r.status !== 200) return { admitted: false, reason: "issue_not_read" };
  const fields = r.body?.fields ?? {};
  const issueType = String(fields.issuetype?.id ?? "");
  const e = entryFrom({ ...r.body, key }, f);
  const inLists = (ids, rts) => !ids.includes(issueType) ? "not_a_change_type" : rts && e[1] && !rts.includes(e[1]) ? "other_request_type" : "ok";
  let changed = false;
  if (!state || !state.issueTypeIds?.length || inLists(state.issueTypeIds, state.requestTypeIds) !== "ok") {
    const pop = await populationNow(deps, cfg, e[1]);
    const now = pop.failure ? "population_not_read" : inLists(pop.ids, pop.requestTypeIds);
    if (now !== "ok") return { admitted: false, reason: now };
    changed = true;
  }
  const row = await classifyKey(deps, e, cfg, state?.id);
  const admit = async () => {
    const ledger = await deps.store.get(K.ledger);
    if (!ledger) return false;
    if (ledger.keys.includes(key)) return true;
    if (ledger.keys.length >= cfg.maxIssues) return false;
    ledger.keys.push(key);
    await deps.store.set(K.ledger, ledger);
    return true;
  };
  const beat = async (admitted2, quietAfter) => {
    const prev = await deps.store.get(K.live);
    const seq = (prev?.seq ?? 0) + 1;
    await deps.store.set(K.live, { seq, at: new Date(deps.now()).toISOString(), key, verdict: row.verdict, credited: row.credited?.displayName ?? null, admitted: admitted2, ...quietAfter !== void 0 ? { quiet: true, after: quietAfter } : {} });
    return seq;
  };
  if (!changed) {
    const admitted2 = await admit();
    await beat(admitted2);
    deps.log("live: classified at approval time", { key, verdict: row.verdict, admitted: admitted2 });
    return { row, admitted: admitted2, reason: "ok" };
  }
  const loud = await beat(false);
  deps.log("live: classified at approval time; the population changed since the last scan, scanning it", { key, verdict: row.verdict });
  const t0 = deps.now();
  const budget = opts.scanBudgetMs ?? LIVE_SCAN_BUDGET_MS;
  let p;
  for (let i = 0; i < 2; i++) {
    p = await runScan(deps, { budgetMs: Math.max(0, budget - (deps.now() - t0)), force: true, freshCatalog: false });
    const s2 = await deps.store.get(K.scanState);
    if (p.phase !== "done" || s2 && inLists(s2.issueTypeIds ?? [], s2.requestTypeIds) === "ok") break;
  }
  const s = await deps.store.get(K.scanState);
  const scanned = !!p && p.phase === "done" && !!s && inLists(s.issueTypeIds ?? [], s.requestTypeIds) === "ok";
  const admitted = scanned ? await admit() : false;
  if (scanned) await beat(admitted, loud);
  deps.log("live: scan after a population change", { key, phase: p?.phase ?? "none", admitted });
  return { row, admitted, reason: "ok" };
}
async function getConfig(deps) {
  return { ...DEFAULT_CONFIG, ...await deps.store.get(K.config) ?? {} };
}
function progressOf(s, busy = false) {
  const total = queuedOf(s);
  const sentence = s.phase === "failed" ? s.failure ?? "The scan could not read the population of changes." : s.phase === "done" ? s.unread ? unreadWords({ total, n: s.unread, keys: s.unreadKeys ?? [] }).scan : `Scan finished: ${total} changes classified.` : s.phase === "search" ? `Finding changes\u2026 ${total} so far.` : `Classifying\u2026 ${s.cursor} of ${total}.`;
  return { scanId: s.id, phase: s.phase, done: s.cursor, total, sentence, ...busy ? { busy } : {} };
}
async function runScan(deps, opts) {
  const t0 = deps.now();
  const cfg = await getConfig(deps);
  let s = await deps.store.get(K.scanState);
  if (s && s.phase !== "done" && s.phase !== "failed" && (s.leaseUntil ?? 0) > t0) return progressOf(s, true);
  const stale = !s || (s.phase === "done" || s.phase === "failed") && (opts.force || t0 - Date.parse(s.finishedAt ?? s.startedAt) > RESCAN_AFTER_MS);
  const prev = s ? { id: s.id, seenParts: s.seenParts, sumsOk: s.sumsOk === true, cleanQueue: s.phase === "done" && s.queueParts === 0 && !s.queue } : void 0;
  if (stale) {
    const f2 = await discoverFields(deps);
    const pop = await populationIssueTypes(deps, cfg, opts.freshCatalog ?? !!opts.force);
    s = { id: `s${t0}`, startedAt: new Date(t0).toISOString(), phase: "search", jql: "", issueTypeIds: pop.ids, queued: 0, queueParts: 0, cursor: 0, windowDays: cfg.periodDays ?? null };
    if (!(opts.thrifty && prev?.cleanQueue)) await dropQueues(deps, s.id);
    if (pop.requestTypeIds) s.requestTypeIds = pop.requestTypeIds;
    if (pop.failure || f2.failed || pop.ids.length === 0 || !f2.approvals) {
      s.phase = "failed";
      if (pop.failure) s.failure = pop.failure;
      else if (f2.failed) s.failure = "The app can't read this site's fields right now, so it can't find the approval record. The schedule retries.";
      else {
        s.setup = !f2.approvals ? "no_approvals_field" : "no_change_types";
        s.failure = s.setup === "no_change_types" && pop.nothing ? pop.nothing : SETUP_COPY[s.setup];
      }
      s.finishedAt = new Date(deps.now()).toISOString();
      await deps.store.set(K.scanState, s);
      return progressOf(s);
    }
    s.jql = buildJql(pop.ids, cfg.periodDays);
  }
  if (!s || s.phase === "done" || s.phase === "failed") return progressOf(s);
  const thrifty = !!opts.thrifty;
  const lease = async () => {
    s.leaseUntil = deps.now() + LEASE_MS;
    await deps.store.set(K.scanState, s);
  };
  let kept = s;
  let keptAt = 0;
  const beat = async () => {
    if (deps.now() - keptAt < BEAT_MS) return;
    kept = { ...kept, leaseUntil: deps.now() + LEASE_MS };
    await deps.store.set(K.scanState, kept);
    keptAt = deps.now();
  };
  const unchanged = [];
  const seen = thrifty ? (key, at) => {
    unchanged.push([key, at]);
  } : void 0;
  const thrift = thrifty ? await loadThrift(deps) : void 0;
  let failedHere = 0;
  let marksRefused = false;
  const storeMarks = async (from) => {
    for (let i = 0; i < unchanged.length; i += SEEN_PART) {
      const part = unchanged.slice(i, i + SEEN_PART);
      const base = part[0][1];
      const at = K.seen(s.id, from + i);
      await deps.store.set(at, { scanId: s.id, base, keys: part.map((p) => p[0]), ms: part.map((p) => p[1] - base) }).then(() => {
        s.seenParts = [...s.seenParts ?? [], at];
      }).catch((e) => {
        marksRefused = true;
        deps.log("scan: read marks not stored", { marks: part.length, name: e?.name ?? "unknown" });
      });
    }
    unchanged.length = 0;
  };
  let queue = await loadQueue(deps, s);
  const refused = async (e) => {
    deps.log("scan: storage refused the queue", { queued: queue.length, name: e?.name ?? "unknown" });
    await dropQueues(deps, s.id, true).catch(() => void 0);
    s.phase = "failed";
    s.failure = QUEUE_REFUSED(queue.length);
    s.finishedAt = new Date(deps.now()).toISOString();
    s.queued = 0;
    s.queueParts = 0;
    s.cursor = 0;
    delete s.queue;
    delete s.nextPageToken;
    delete s.leaseUntil;
    delete s.truncated;
    delete s.readFrom;
    await deps.store.set(K.scanState, s);
    return progressOf(s);
  };
  if (s.queue) {
    try {
      await saveQueue(deps, s, queue);
    } catch (e) {
      return refused(e);
    }
  }
  try {
    await lease();
  } catch (e) {
    return refused(e);
  }
  kept = JSON.parse(JSON.stringify(s));
  keptAt = deps.now();
  const f = await discoverFields(deps);
  const left = () => opts.budgetMs - (deps.now() - t0);
  let classifyFrom = -1;
  while (s.phase === "search" && left() > 3e3) {
    const body = { jql: s.jql, fields: SEARCH_FIELDS(f), maxResults: 100 };
    if (s.nextPageToken) body.nextPageToken = s.nextPageToken;
    const r = await call2(deps, "POST", "/rest/api/3/search/jql", body);
    if (r.status !== 200) {
      s.phase = "failed";
      s.failure = r.status === 400 ? "The population search was rejected by Jira, so the population of changes is unknown." : "Not measured this time: Jira did not return the population. The schedule retries.";
      s.finishedAt = new Date(deps.now()).toISOString();
      deps.log("scan: search failed", { status: r.status });
      break;
    }
    const keep = s.requestTypeIds ? new Set(s.requestTypeIds) : null;
    const seen2 = new Set(queue.map((q) => q[0]));
    for (const issue of r.body?.issues ?? []) {
      const e = entryFrom(issue, f);
      if (seen2.has(e[0])) continue;
      if (keep && e[1] && !keep.has(e[1])) {
        s.excludedOtherType = (s.excludedOtherType ?? 0) + 1;
        continue;
      }
      seen2.add(e[0]);
      queue.push(e);
    }
    const more = !!r.body?.nextPageToken && r.body?.isLast !== true;
    if (queue.length > cfg.maxIssues || queue.length === cfg.maxIssues && more) {
      queue = queue.slice(0, cfg.maxIssues);
      s.truncated = true;
      const last = queue[queue.length - 1];
      if (last && last[8]) s.readFrom = last[8];
    }
    if (!more || s.truncated) {
      delete s.nextPageToken;
      s.phase = "classify";
    } else s.nextPageToken = String(r.body.nextPageToken);
    try {
      if (thrifty) await beat();
      else {
        await saveQueue(deps, s, queue);
        await lease();
      }
    } catch (e) {
      return refused(e);
    }
  }
  while (s.phase === "classify" && left() > 4e3) {
    if (classifyFrom < 0) classifyFrom = s.cursor;
    const batch = queue.slice(s.cursor, s.cursor + CONCURRENCY);
    if (batch.length === 0) {
      s.phase = "done";
      break;
    }
    await Promise.all(batch.map((e) => classifyKey(deps, e, cfg, s.id, seen, thrift).catch(() => {
      s.failed = (s.failed ?? 0) + 1;
      failedHere += 1;
      deps.log("scan: classify failed", { key: e[0], failed: s.failed });
    })));
    s.cursor += batch.length;
    if (s.cursor >= queue.length) s.phase = "done";
    if (thrifty) await beat();
    else await lease();
  }
  if (thrifty) {
    if (s.phase === "search" || s.phase === "classify") {
      try {
        await saveQueue(deps, s, queue);
      } catch (e) {
        return refused(e);
      }
    } else {
      s.queued = queue.length;
      if (s.queueParts) {
        await dropQueues(deps, s.id, true).catch(() => void 0);
        s.queueParts = 0;
      }
    }
    await storeMarks(kept.cursor);
  }
  const whole = !!thrift && s.phase === "done" && classifyFrom === 0 && failedHere === 0 && !marksRefused && queue.every((e) => thrift.rows.has(e[0]));
  const sumsOk = thrift ? await saveThrift(deps, thrift, s.id, t0, s.phase === "done" ? queue.map((e) => e[0]) : null) : false;
  if (s.phase === "done") {
    if (sumsOk) s.sumsOk = true;
    else delete s.sumsOk;
    const covers = whole && !!prev && prev.id !== s.id && prev.seenParts !== void 0 && prev.sumsOk && Object.keys(thrift.sums).every((k) => thrift.rows.has(k));
    await finish(deps, s, queue, thrifty, cfg, whole ? [...thrift.rows.values()] : void 0, covers ? prev.seenParts : void 0);
  }
  delete s.leaseUntil;
  await deps.store.set(K.scanState, s);
  return progressOf(s);
}
async function finish(deps, s, queue, thrifty = false, cfg, held, dropParts) {
  s.finishedAt = new Date(deps.now()).toISOString();
  const keys = queue.map((e) => e[0]);
  const had = thrifty ? await deps.store.get(K.ledger) : void 0;
  const sameList = !!had && Array.isArray(had.keys) && had.keys.length === keys.length && had.keys.every((k, i) => k === keys[i]);
  if (!sameList) await deps.store.set(K.ledger, { scanId: s.id, at: s.finishedAt, keys });
  const rows = held ?? await loadRows(deps, keys);
  const rc = readCheck(keys, rows, s.startedAt);
  if (rc.unread.length) {
    s.unread = rc.unread.length;
    s.unreadKeys = rc.unread.slice(0, 20);
    deps.log("scan: finished with unread changes", { total: rc.total, read: rc.read, unread: rc.unread.length, thrown: s.failed ?? 0 });
  } else {
    delete s.unread;
    delete s.unreadKeys;
  }
  const health = {
    build: APP_BUILD,
    mode: "trigger snapshot + asApp re-read (scheduled hourly)",
    lastScan: {
      id: s.id,
      startedAt: s.startedAt,
      finishedAt: s.finishedAt,
      total: keys.length,
      counts: countRows(rows),
      jql: s.jql,
      truncated: !!s.truncated,
      maxIssues: (cfg ?? await getConfig(deps)).maxIssues,
      excludedOtherType: s.excludedOtherType ?? 0,
      ...s.requestTypeIds ? { requestTypeIds: s.requestTypeIds } : {},
      ...s.readFrom ? { readFrom: s.readFrom } : {},
      windowDays: s.windowDays ?? null,
      issueTypeIds: s.issueTypeIds,
      order: "updated-desc",
      rowsRead: rc.read,
      unread: rc.unread.length,
      unreadKeys: rc.unread.slice(0, 20)
    }
  };
  await deps.store.set(K.health, health);
  if (dropParts) {
    for (const k of dropParts) if (!k.startsWith(K.seen(s.id, 0).replace(/0$/, ""))) await deps.store.del(k).catch(() => void 0);
  } else await settleMarks(deps, s.id);
}
var CATCH_UP_MAX = 20;
var CATCH_UP_PAGE = 100;
async function catchUp(deps, last, issueTypeIds, createdBeforeMs) {
  const none = { newer: 0, more: false, example: "" };
  if (!issueTypeIds.length) return { ok: false, reason: "search_failed", ...none };
  const f = await discoverFields(deps);
  const cfg = await getConfig(deps);
  const r = await call2(deps, "POST", "/rest/api/3/search/jql", { jql: buildJql(issueTypeIds, null), fields: SEARCH_FIELDS(f), maxResults: CATCH_UP_PAGE });
  if (r.status !== 200 || !Array.isArray(r.body?.issues)) {
    deps.log("freeze: newer-changes search failed", { status: r.status });
    return { ok: false, reason: "search_failed", ...none };
  }
  const since = Date.parse(last.startedAt);
  const keep = last.requestTypeIds ? new Set(last.requestTypeIds) : null;
  const ledger = await deps.store.get(K.ledger) ?? { scanId: last.id, at: last.finishedAt, keys: [] };
  const inLedger = new Set(ledger.keys);
  const stale = [];
  const marks = await loadMarks(deps);
  let reachedScan = false;
  for (const issue of r.body.issues) {
    const e = entryFrom(issue, f);
    const upd = e[8] ? Date.parse(e[8]) : NaN;
    if (!Number.isFinite(upd) || upd <= since) {
      reachedScan = true;
      break;
    }
    if (keep && e[1] && !keep.has(e[1])) continue;
    if (createdBeforeMs !== void 0 && e[5] && Date.parse(e[5]) >= createdBeforeMs) continue;
    const row = await readRow(deps, e[0], marks);
    if (row && inLedger.has(e[0]) && Date.parse(row.scannedAt) >= upd) continue;
    stale.push(e);
  }
  const more = !reachedScan && r.body.issues.length >= CATCH_UP_PAGE;
  const facts = { newer: stale.length, more, example: stale[0]?.[0] ?? "" };
  if (more || stale.length > CATCH_UP_MAX) return { ok: false, reason: "too_many", ...facts };
  if (stale.length === 0) return { ok: true, reread: [] };
  const add = stale.map((e) => e[0]).filter((k) => !inLedger.has(k));
  if (ledger.keys.length + add.length > cfg.maxIssues) return { ok: false, reason: "population_full", ...facts };
  for (let i = 0; i < stale.length; i += CONCURRENCY) {
    const done = await Promise.all(stale.slice(i, i + CONCURRENCY).map((e) => classifyKey(deps, e, cfg, last.id).then(() => true, () => false)));
    if (done.includes(false)) return { ok: false, reason: "read_failed", ...facts };
  }
  if (add.length) {
    ledger.keys.push(...add);
    await deps.store.set(K.ledger, ledger);
  }
  deps.log("freeze: re-read changes newer than the last scan", { reread: stale.length, admitted: add.length });
  return { ok: true, reread: stale.map((e) => e[0]) };
}
async function loadRows(deps, keys) {
  const all = await deps.store.list(K.rowPrefix);
  const marks = await loadMarks(deps);
  const rows = all.map((x) => marks.size ? withMark(x.value, marks) : x.value);
  if (!keys) return rows;
  const want = new Set(keys);
  return rows.filter((r) => want.has(r.key));
}

// src/privacy.ts
var REPORT_CYCLE_MS = 7 * 864e5;
var REPORT_LIMIT = 90;
var REPORT_SCOPE = "report:personal-data";
function canReport(scopes) {
  return scopes.includes(REPORT_SCOPE);
}
var OFF = "Personal data reporting is off: this install does not have the scope report:personal-data, so the account ids the app stores are not reported to Atlassian.";
async function storedAccounts(deps) {
  const at = /* @__PURE__ */ new Map();
  const nowIso = new Date(deps.now()).toISOString();
  const add = (id, when) => {
    if (typeof id !== "string" || !ACCOUNT_ID.test(id)) return;
    const t = Date.parse(when ?? nowIso);
    const ms2 = Number.isFinite(t) ? t : deps.now();
    if (!at.has(id) || at.get(id) < ms2) at.set(id, ms2);
  };
  for (const r of await loadRows(deps)) {
    if (!r) continue;
    add(r.credited?.accountId, r.scannedAt);
    for (const s of r.approvers ?? []) for (const v of s.votes) add(v.accountId, r.scannedAt);
  }
  for (const { value: d } of await deps.store.list(K.dispPrefix)) {
    if (!d) continue;
    add(d.by?.accountId, d.at);
    for (const h of d.history ?? []) add(h.by?.accountId, h.at);
  }
  for (const { key, value: a } of await deps.store.list(K.answerPrefix)) if (a && !key.startsWith("ans-lock:")) add(a.by?.accountId, a.updatedAt ?? a.at);
  for (const { key, value: s } of await deps.store.list("snap:")) {
    if (key.startsWith(K.snapMeta)) continue;
    for (const sn of Object.values(s?.snaps ?? {})) {
      add(sn.actor?.accountId, sn.storedAt);
      for (const st of sn.steps ?? []) for (const ap of st.approvers ?? []) add(ap.approver?.accountId, sn.storedAt);
    }
  }
  for (const k of [K.viewers, K.managers]) for (const id of (await deps.store.get(k))?.accountIds ?? []) add(id);
  for (const id of Object.keys((await deps.store.get(K.people))?.names ?? {})) add(id);
  const rules = await deps.store.get(K.rules);
  if (rules) {
    add(rules.loadedBy, rules.loadedAt);
    for (const r of rules.rules ?? []) {
      add(r.owner, rules.loadedAt);
      add(r.actor, rules.loadedAt);
    }
  }
  for (const fz of (await deps.store.get(K.freezeIndex))?.freezes ?? []) {
    add(fz.frozenBy, fz.frozenAt);
    for (const row of await loadFrozenRows(deps, fz)) {
      add(row.creditedAccountId, fz.frozenAt);
      add(row.dispositionByAccountId, fz.frozenAt);
      for (const m of String(row.approverDecisions ?? "").matchAll(/([A-Za-z0-9:_-]+)=(?:approved|declined|pending)/g)) add(m[1], fz.frozenAt);
    }
  }
  return [...at.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([accountId, ms2]) => ({ accountId, updatedAt: new Date(ms2).toISOString() }));
}
async function eraseNames(deps, ids) {
  if (!ids.size) return 0;
  const people = await deps.store.get(K.people);
  if (people && Object.keys(people.names ?? {}).some((id) => ids.has(id))) {
    await deps.store.set(K.people, { ...people, names: Object.fromEntries(Object.entries(people.names).filter(([id]) => !ids.has(id))) });
  }
  for (const { key, value: d } of await deps.store.list(K.dispPrefix)) {
    if (!d) continue;
    let hit = false;
    const blank = (e) => e.by && ids.has(e.by.accountId) && e.by.displayName ? (hit = true, { ...e, by: { ...e.by, displayName: "" } }) : e;
    const next = { ...blank(d), history: (d.history ?? []).map(blank) };
    if (hit) await deps.store.set(key, next);
  }
  for (const { key, value: a } of await deps.store.list(K.answerPrefix)) {
    if (a && !key.startsWith("ans-lock:") && a.by && ids.has(a.by.accountId) && a.by.displayName) await deps.store.set(key, { ...a, by: { accountId: a.by.accountId } });
  }
  const rules = await deps.store.get(K.rules);
  if (rules && (rules.loadedByName && ids.has(rules.loadedBy) || Object.keys(rules.names ?? {}).some((id) => ids.has(id)))) {
    await deps.store.set(K.rules, { ...rules, loadedByName: ids.has(rules.loadedBy) ? "" : rules.loadedByName, names: Object.fromEntries(Object.entries(rules.names ?? {}).filter(([id]) => !ids.has(id))) });
  }
  for (const { key, value: r } of await deps.store.list(K.rowPrefix)) {
    if (!r) continue;
    const named = r.credited && ids.has(r.credited.accountId) && !!r.credited.displayName || (r.approvers ?? []).some((s) => s.votes.some((v) => ids.has(v.accountId) && !!v.displayName));
    if (named) {
      await markRowDirty(deps, key.slice(K.rowPrefix.length));
      await deps.store.del(key);
    }
  }
  let frozenRows = 0;
  const index = await deps.store.get(K.freezeIndex);
  if (index?.freezes?.length) {
    let dirty = false;
    const freezes = [];
    for (const fz of index.freezes) {
      for (let i = 0; i < fz.chunks; i++) {
        const chunk = await deps.store.get(K.freezeChunk(fz.id, i)) ?? [];
        let touched = false;
        const next = chunk.map((row) => {
          if (row.creditedAccountId && ids.has(row.creditedAccountId)) frozenRows += 1;
          if (row.dispositionBy && row.dispositionByAccountId && ids.has(row.dispositionByAccountId)) {
            touched = true;
            return { ...row, dispositionBy: "" };
          }
          return row;
        });
        if (touched) await deps.store.set(K.freezeChunk(fz.id, i), next);
      }
      if (fz.frozenByName && ids.has(fz.frozenBy)) {
        dirty = true;
        freezes.push({ ...fz, frozenByName: "" });
      } else freezes.push(fz);
    }
    if (dirty) await deps.store.set(K.freezeIndex, { ...index, freezes });
  }
  return frozenRows;
}
function privacyWords(s) {
  if (!s) return "Personal data reporting: not run yet (it runs with the hourly re-check, once every 7 days).";
  return s.outcome === "off" ? `Not reported. ${s.sentence}` : s.sentence;
}
async function reportCycle(deps) {
  const at = new Date(deps.now()).toISOString();
  const prev = await deps.store.get(K.privacy).catch(() => void 0);
  const keep = async (s) => {
    await deps.store.set(K.privacy, s).catch(() => void 0);
    return s;
  };
  if (!deps.reportPersonalData) return prev?.outcome === "off" ? prev : keep({ outcome: "off", at, ...prev?.lastReportAt ? { lastReportAt: prev.lastReportAt } : {}, sentence: OFF });
  if (prev?.outcome === "reported" && prev.lastReportAt && deps.now() - Date.parse(prev.lastReportAt) < REPORT_CYCLE_MS) return prev;
  let accounts = [];
  let updates;
  try {
    accounts = await storedAccounts(deps);
    updates = [];
    for (let i = 0; i < accounts.length; i += REPORT_LIMIT) {
      const got = await deps.reportPersonalData(accounts.slice(i, i + REPORT_LIMIT));
      if (Array.isArray(got)) updates.push(...got);
    }
  } catch (e) {
    const status = Number(e?.status);
    deps.log("privacy: report failed", { accounts: accounts.length, ...Number.isFinite(status) ? { status } : {} });
    return keep({
      outcome: "failed",
      at,
      ...prev?.lastReportAt ? { lastReportAt: prev.lastReportAt } : {},
      ...Number.isFinite(status) ? { status } : {},
      sentence: `Personal data reporting failed${Number.isFinite(status) ? ` (Atlassian answered ${status})` : ""}: nothing was reported and nothing was erased. The next hourly re-check tries again.`
    });
  }
  const sent = new Set(accounts.map((a) => a.accountId));
  const hit = (Array.isArray(updates) ? updates : []).filter((u) => u && sent.has(u.accountId) && (u.status === "closed" || u.status === "updated"));
  const closed = new Set(hit.filter((u) => u.status === "closed").map((u) => u.accountId));
  const updated = new Set(hit.filter((u) => u.status === "updated").map((u) => u.accountId));
  let frozenRows = 0;
  try {
    frozenRows = await eraseNames(deps, /* @__PURE__ */ new Set([...closed, ...updated]));
  } catch {
    deps.log("privacy: erase failed", { closed: closed.size, updated: updated.size });
    return keep({ outcome: "failed", at, ...prev?.lastReportAt ? { lastReportAt: prev.lastReportAt } : {}, sentence: "Personal data reporting: Atlassian named accounts to erase, and the app could not finish erasing them. The next hourly re-check tries again." });
  }
  const n = closed.size + updated.size;
  const erased = n ? ` Atlassian said ${closed.size} closed and ${updated.size} updated: the names the app held for ${n === 1 ? "that account" : "those accounts"} were erased and the rows are read again from Jira.` : " None was closed or updated, so nothing was erased.";
  const frozen = frozenRows ? ` ${frozenRows} row${frozenRows === 1 ? "" : "s"} of frozen populations still ${frozenRows === 1 ? "names" : "name"} such an account: a frozen population is never rewritten.` : "";
  deps.log("privacy: reported", { accounts: accounts.length, closed: closed.size, updated: updated.size, frozenRows });
  return keep({
    outcome: "reported",
    at,
    lastReportAt: at,
    reported: accounts.length,
    closed: closed.size,
    updated: updated.size,
    ...frozenRows ? { frozenRows } : {},
    sentence: `Reported ${accounts.length} account id${accounts.length === 1 ? "" : "s"} to Atlassian on ${at.slice(0, 16).replace("T", " ")} UTC (once every 7 days).${erased}${frozen}`
  });
}

// src/forge.ts
async function read(res) {
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  const ra = Number(res.headers?.get?.("retry-after"));
  return { status: res.status, body, ...Number.isFinite(ra) && ra > 0 ? { retryAfter: ra } : {} };
}
var jiraAsApp = async (method, path, body) => {
  try {
    const res = await (0, import_api.asApp)().requestJira((0, import_api.assumeTrustedRoute)(path), {
      method,
      headers: { Accept: "application/json", ...body !== void 0 ? { "Content-Type": "application/json" } : {} },
      ...body !== void 0 ? { body: JSON.stringify(body) } : {}
    });
    return await read(res);
  } catch {
    return { status: 0, body: null };
  }
};
async function viewerIsAdmin() {
  try {
    const res = await (0, import_api.asUser)().requestJira((0, import_api.assumeTrustedRoute)("/rest/api/3/mypermissions?permissions=ADMINISTER"), { headers: { Accept: "application/json" } });
    if (res.status !== 200) return false;
    const j = await res.json();
    return j?.permissions?.ADMINISTER?.havePermission === true;
  } catch {
    return false;
  }
}
var kvsStore = {
  async get(key) {
    return await import_kvs.kvs.get(key);
  },
  async set(key, value) {
    await import_kvs.kvs.set(key, value);
  },
  async del(key) {
    await import_kvs.kvs.delete(key);
  },
  async list(prefix) {
    const out = [];
    let cursor;
    for (let i = 0; i < 200; i++) {
      let q = import_kvs.kvs.query().where("key", import_kvs.WhereConditions.beginsWith(prefix)).limit(100);
      if (cursor) q = q.cursor(cursor);
      const page2 = await q.getMany();
      out.push(...page2.results);
      cursor = page2.nextCursor;
      if (!cursor) break;
    }
    return out;
  }
};
function builtFrom() {
  try {
    const s = require("./stamp.json");
    return typeof s?.commit === "string" ? s.commit : void 0;
  } catch {
    return void 0;
  }
}
var COMMIT = builtFrom();
function builtScopes() {
  try {
    const s = require("./stamp.json");
    return Array.isArray(s?.scopes) ? s.scopes.map(String) : [];
  } catch {
    return [];
  }
}
var CAN_REPORT = canReport(builtScopes());
function forgeStamp() {
  try {
    const c = (0, import_api.getAppContext)();
    return { ...COMMIT ? { commit: COMMIT } : {}, env: String(c.environmentType ?? ""), version: String(c.appVersion ?? "") };
  } catch {
    return COMMIT ? { commit: COMMIT } : {};
  }
}
var forgeDeps = {
  stamp: forgeStamp,
  jira: jiraAsApp,
  store: kvsStore,
  now: () => Date.now(),
  log: (msg, data) => console.log(`[ghost] ${msg}`, data === void 0 ? "" : JSON.stringify(data)),
  sleep: (ms2) => new Promise((r) => setTimeout(r, ms2)),
  ...CAN_REPORT ? { reportPersonalData: (accounts) => import_api.privacy.reportPersonalData(accounts) } : {}
};

// src/loop.ts
var ANSWERS = {
  yes: { label: "Yes, this was me", said: "Yes, this was me", status: "ratified" },
  no: { label: "No, this was not me", said: "No, this was not me", status: "disputed" },
  rule: { label: "I set up this rule", said: "I set up the rule that approved it", status: "rule" }
};
var EXCEPTION_LABEL = "ghost-approval-exception";
var HOW_QUESTION = "How did you approve?";
var HOW_CHOICES = {
  meeting: "In a CAB or change meeting",
  message: "In chat or email",
  verbal: "In person or on a call",
  rule: "The rule itself is the approval",
  other: "Another way"
};
var HOW_TEXT_MAX = 300;
var NEXT_STEP_MANAGER = "Next step, for the change manager: record a disposition for this change on the Ghost Approval page (exception, control documented, or standard change).";
function toPublic(a) {
  return {
    answer: a.answer,
    status: ANSWERS[a.answer].status,
    by: a.by.displayName || "the credited person",
    at: a.at,
    note: a.note,
    exceptionKey: a.exception.key ?? null,
    commentWritten: a.comment.step === "done",
    complete: isComplete(a),
    exceptionState: a.answer !== "no" ? "none" : a.exception.key ? "open" : a.exception.step === "not_configured" ? "not_configured" : "pending",
    how: a.how ? { choice: a.how.choice, label: HOW_CHOICES[a.how.choice], text: a.how.text, at: a.how.at, commentWritten: a.how.comment.step === "done" } : null,
    howOpen: a.answer !== "no" && !a.how
  };
}
var isComplete = (a) => a.comment.step === "done" && (a.answer !== "no" || a.exception.step === "done" && a.exception.linked === true);
function checkAnswer(row, viewer2, answer, note) {
  if (!row) return { ok: false, sentence: "This change has not been scanned yet, so there is no question to answer.", action: "Wait for the hourly re-check, then reload." };
  if (row.verdict !== "GHOST" && row.verdict !== "GHOST_NO_SNAPSHOT") return { ok: false, sentence: "The records for this change agree, so there is nothing to confirm.", action: "No action needed." };
  if (!viewer2.accountId || !row.credited || row.credited.accountId !== viewer2.accountId) {
    return { ok: false, sentence: "Only the person Jira credits with this approval can answer.", action: "Ask that person to open this change." };
  }
  if (answer !== "yes" && answer !== "no" && answer !== "rule") return { ok: false, sentence: "Choose one of the three answers.", action: 'Pick Yes, No, or "I set up this rule".' };
  const n = note === void 0 || note === null ? "" : String(note);
  const clean3 = n.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (clean3.length > NOTE_MAX) return { ok: false, sentence: `The note is longer than ${NOTE_MAX} characters.`, action: "Shorten the note and send again." };
  return { ok: true, answer, note: clean3 };
}
var marker = (a) => `ghost-approval:${a.key}:${a.transitionId}`;
var howMarker = (a) => `${marker(a)}:how`;
function howCommentText(a) {
  const who = a.by.displayName || "The credited person";
  const h = a.how;
  return [
    `Ghost Approval: after answering "${ANSWERS[a.answer].said}", ${who} was asked "${HOW_QUESTION}".`,
    `Answer: "${HOW_CHOICES[h.choice]}", ${utc(h.at)}.`,
    h.text ? `In ${who}'s words: "${h.text}"` : "",
    `Self-attested: ${who}'s own statement after the fact, not approval evidence. ${NEXT_STEP_MANAGER}`,
    `Approval transition ${a.transitionId}. [${howMarker(a)}]`
  ];
}
function adf(paragraphs) {
  return { type: "doc", version: 1, content: paragraphs.filter(Boolean).map((t) => ({ type: "paragraph", content: [{ type: "text", text: t }] })) };
}
function utc(iso) {
  return iso.replace("T", " ").replace(/:\d\d\.\d+Z$|:\d\dZ$/, " UTC");
}
function commentText(a) {
  const who = a.by.displayName || "The credited person";
  return [
    `Ghost Approval: Jira credits ${who} with the approval of this change, but ${who}'s own vote was not recorded as approved. ${who} was asked "Was this you?".`,
    `Answer: "${ANSWERS[a.answer].said}", ${utc(a.at)}.`,
    a.note ? `Note from ${who}: "${a.note}"` : "",
    a.answer === "no" ? a.exception.key ? `Exception work item: ${a.exception.key}.` : a.exception.step === "not_configured" ? "No exception project is set, so no exception item was opened. A Jira admin can choose one in Ghost Approval Settings." : "The exception item could not be opened yet; Ghost Approval retries when the answer is sent again." : "",
    `Approval transition ${a.transitionId}. [${marker(a)}]`
  ];
}
async function call3(deps, method, path, body) {
  let r = await deps.jira(method, path, body);
  if (r.status === 429) {
    await deps.sleep(Math.min(Math.max(r.retryAfter ?? 2, 1), 5) * 1e3);
    r = await deps.jira(method, path, body);
  }
  return r;
}
async function writeComment(deps, a) {
  a.comment = await postInternal(deps, a.key, `${marker(a)}]`, commentText(a));
}
async function postInternal(deps, key, m, paragraphs) {
  const existing = await call3(deps, "GET", `/rest/api/3/issue/${encodeURIComponent(key)}/comment?orderBy=-created&maxResults=100`);
  if (existing.status === 200) {
    const found = (existing.body?.comments ?? []).find((c) => JSON.stringify(c?.body ?? "").includes(m));
    if (found) return { step: "done", id: String(found.id) };
  }
  const r = await call3(deps, "POST", `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, {
    body: adf(paragraphs),
    properties: [{ key: "sd.public.comment", value: { internal: true } }]
  });
  if (r.status === 201 || r.status === 200) return { step: "done", id: String(r.body?.id ?? "") };
  deps.log("loop: comment not written", { key, status: r.status });
  return { step: "failed" };
}
function exceptionSummary(a) {
  return `Approval exception: ${a.key} credited to ${a.by.displayName || "a person"}, who says it was not them`;
}
async function openException(deps, a, cfg) {
  if (!cfg.exception) {
    a.exception = { step: "not_configured" };
    return;
  }
  const summary = exceptionSummary(a);
  if (!a.exception.key) {
    const jql = `project = "${cfg.exception.projectKey}" AND labels = "${EXCEPTION_LABEL}" ORDER BY created DESC`;
    const s = await call3(deps, "POST", "/rest/api/3/search/jql", { jql, fields: ["summary"], maxResults: 100 });
    const hit = s.status === 200 ? (s.body?.issues ?? []).find((i) => i?.fields?.summary === summary) : void 0;
    if (hit) a.exception = { step: "done", key: String(hit.key), linked: false };
    else {
      const labels = [EXCEPTION_LABEL, ...cfg.exceptionLabels ?? []];
      const r = await call3(deps, "POST", "/rest/api/3/issue", {
        fields: {
          project: { key: cfg.exception.projectKey },
          issuetype: { id: cfg.exception.issueTypeId },
          summary,
          labels: [...new Set(labels)],
          description: adf([
            `Jira credits ${a.by.displayName || "a person"} with approving ${a.key} (approval transition ${a.transitionId}), but their own vote is not recorded as approved.`,
            `Asked "Was this you?", they answered "${ANSWERS.no.said}" at ${utc(a.at)}.`,
            a.note ? `Their note: "${a.note}"` : "",
            "Opened by Ghost Approval. Record this as a change-approval exception, or document the control that approved it."
          ])
        }
      });
      if (r.status === 201 && r.body?.key) a.exception = { step: "done", key: String(r.body.key), linked: false };
      else {
        a.exception = { step: "failed" };
        deps.log("loop: exception not created", { key: a.key, status: r.status });
        return;
      }
    }
  }
  if (a.exception.key && !a.exception.linked) {
    const got = await call3(deps, "GET", `/rest/api/3/issue/${encodeURIComponent(a.key)}?fields=issuelinks`);
    const linked = got.status === 200 && (got.body?.fields?.issuelinks ?? []).some((l) => l?.inwardIssue?.key === a.exception.key || l?.outwardIssue?.key === a.exception.key);
    if (linked) {
      a.exception.linked = true;
      return;
    }
    const r = await call3(deps, "POST", "/rest/api/3/issueLink", { type: { name: "Relates" }, inwardIssue: { key: a.exception.key }, outwardIssue: { key: a.key } });
    if (r.status === 201 || r.status === 200) a.exception.linked = true;
    else deps.log("loop: link not created", { key: a.key, status: r.status });
  }
}
var LOCK_MS = 3e4;
async function answerGhost(deps, viewer2, issueKey, answer, note) {
  const key = String(issueKey ?? "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,9}$/.test(key)) return { ok: false, sentence: "No work item in view.", action: "Open the change and answer from its panel." };
  const row = await deps.store.get(K.row(key));
  const chk = checkAnswer(row, viewer2, answer, note);
  if (!chk.ok) return chk;
  const transitionId = row.evidence.approvalTransitionId ?? "unknown";
  const lock = await deps.store.get(K.answerLock(key));
  if (lock && lock.until > deps.now()) return { ok: false, sentence: "Your answer is being saved.", action: "Wait a few seconds, then reload." };
  await deps.store.set(K.answerLock(key), { until: deps.now() + LOCK_MS });
  try {
    let a = await deps.store.get(K.answer(key));
    if (a && a.transitionId === transitionId && a.answer !== chk.answer) {
      return { ok: false, sentence: `You already answered "${ANSWERS[a.answer].said}" on ${utc(a.at)}. That answer is on the record.`, action: "If it was wrong, add a comment on this change explaining why.", answer: toPublic(a) };
    }
    if (!a || a.transitionId !== transitionId) {
      const at = new Date(deps.now()).toISOString();
      a = {
        key,
        answer: chk.answer,
        note: chk.note,
        by: { accountId: viewer2.accountId, ...row.credited?.displayName ? { displayName: row.credited.displayName } : {} },
        at,
        transitionId,
        verdict: row.verdict,
        comment: { step: "failed" },
        exception: { step: chk.answer === "no" ? "failed" : "not_needed" },
        updatedAt: at
      };
      await deps.store.set(K.answer(key), a);
    }
    const cfg = await getConfig(deps);
    if (a.answer === "no" && !(a.exception.step === "done" && a.exception.linked)) await openException(deps, a, cfg);
    if (a.comment.step !== "done") await writeComment(deps, a);
    a.updatedAt = new Date(deps.now()).toISOString();
    await deps.store.set(K.answer(key), a);
    const pub = toPublic(a);
    if (isComplete(a)) {
      return a.answer === "no" ? { ok: true, answer: pub, sentence: `Recorded. Exception item ${a.exception.key} is open and linked; an internal comment records your answer.`, action: "" } : { ok: true, answer: pub, sentence: `Recorded. An internal comment on this change records your answer and its time. It is your own statement, not approval evidence, so the change still reads as not attributable.`, action: `${pub.howOpen ? `One more question below: "${HOW_QUESTION}" ` : ""}${NEXT_STEP_MANAGER}` };
    }
    if (a.answer === "no" && a.exception.step === "not_configured") {
      return { ok: true, answer: pub, sentence: `Your answer is recorded${a.comment.step === "done" ? " and written to the change as an internal comment" : ""}. No exception item was opened, because this site has no exception project set in Ghost Approval.`, action: 'A Jira admin sets it in Apps \u2192 Ghost Approval \u2192 Settings \u2192 "Exception project". Then press "Open the exception item" here; your answer stays as it is.' };
    }
    return { ok: true, answer: pub, sentence: "Your answer is recorded, but Jira did not accept every write-back yet.", action: "Send the same answer again in a minute; finished steps are not repeated." };
  } finally {
    await deps.store.del(K.answerLock(key));
  }
}
async function answerHow(deps, viewer2, issueKey, choice, text) {
  const key = String(issueKey ?? "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,9}$/.test(key)) return { ok: false, sentence: "No work item in view.", action: "Open the change and answer from its panel." };
  const row = await deps.store.get(K.row(key));
  const a = await deps.store.get(K.answer(key));
  if (!row || !viewer2.accountId || !row.credited || row.credited.accountId !== viewer2.accountId) return { ok: false, sentence: "Only the person Jira credits with this approval can answer.", action: "Ask that person to open this change." };
  if (!a || a.transitionId !== (row.evidence.approvalTransitionId ?? "unknown")) return { ok: false, sentence: 'Answer "Was this you?" first.', action: 'Pick Yes, No, or "I set up this rule".' };
  if (a.answer === "no") return { ok: false, sentence: "You answered that this was not you, so there is nothing to describe.", action: "No action needed.", answer: toPublic(a) };
  if (typeof choice !== "string" || !Object.prototype.hasOwnProperty.call(HOW_CHOICES, choice)) return { ok: false, sentence: "Choose one of the answers.", action: "Pick how you approved, then send.", answer: toPublic(a) };
  const words = String(text ?? "").replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
  if (words.length > HOW_TEXT_MAX) return { ok: false, sentence: `That line is longer than ${HOW_TEXT_MAX} characters.`, action: "Shorten it and send again.", answer: toPublic(a) };
  if (choice === "other" && !words) return { ok: false, sentence: "Say in a few words how you approved.", action: "Write one line, then send.", answer: toPublic(a) };
  if (a.how && (a.how.choice !== choice || a.how.text !== words)) {
    return { ok: false, sentence: `You already answered "${HOW_CHOICES[a.how.choice]}" on ${utc(a.how.at)}. That answer is on the record.`, action: "If it was wrong, add a comment on this change explaining why.", answer: toPublic(a) };
  }
  if (!a.how) {
    a.how = { choice, text: words, at: new Date(deps.now()).toISOString(), comment: { step: "failed" } };
    await deps.store.set(K.answer(key), a);
  }
  if (a.how.comment.step !== "done") a.how.comment = await postInternal(deps, a.key, `${howMarker(a)}]`, howCommentText(a));
  a.updatedAt = new Date(deps.now()).toISOString();
  await deps.store.set(K.answer(key), a);
  const pub = toPublic(a);
  return a.how.comment.step === "done" ? { ok: true, answer: pub, sentence: "Recorded as your own statement (self-attested), and added to this change as an internal comment. It is not approval evidence.", action: NEXT_STEP_MANAGER } : { ok: true, answer: pub, sentence: "Your answer is recorded, but Jira did not accept the internal comment yet.", action: "Send the same answer again in a minute; nothing is written twice." };
}
async function answersFor(deps, rows) {
  const all = await deps.store.list(K.answerPrefix);
  const tr = new Map(rows.map((r) => [r.key, r.evidence.approvalTransitionId ?? "unknown"]));
  const m = /* @__PURE__ */ new Map();
  for (const { value } of all) if (value && tr.get(value.key) === value.transitionId) m.set(value.key, toPublic(value));
  return m;
}

// src/disposition.ts
var DISPOSITIONS = {
  exception: { label: "Exception", csv: "exception", help: "Record it as a change-approval exception." },
  control_documented: { label: "Control documented", csv: "control documented", help: "Another control approved it, and that control is documented (say where)." },
  standard_change: { label: "Standard change (pre-approved)", csv: "standard change (pre-approved)", help: "This kind of change is on the approved standard-change list (say which entry)." }
};
var REASON_MIN = 3;
var REASON_MAX = 300;
var HISTORY_MAX = 20;
async function getManagers(deps) {
  return (await deps.store.get(K.managers))?.accountIds ?? [];
}
async function canDispose(deps, v) {
  if (!v.accountId) return false;
  if (await v.isAdmin().catch(() => false)) return true;
  return (await getManagers(deps)).includes(v.accountId);
}
var SELF_DISPOSITION = {
  sentence: "A second person must record the disposition of a change Jira credits to you.",
  action: 'Ask another Jira admin or a change manager on the list in Settings to record it. Your own account of this approval goes in "Was this you?" on the change.'
};
var isOwnChange = (row, accountId) => !!accountId && needsDisposition(row.verdict) && !!row.credited && row.credited.accountId === accountId;
var transitionOf = (r) => r.evidence.approvalTransitionId ?? "none";
var needsDisposition = (verdict) => EXCEPTION_VERDICTS.includes(verdict);
function toPublicDisposition(d, names) {
  return { value: d.value, label: DISPOSITIONS[d.value].label, reason: d.reason, by: d.by.displayName || names?.get(d.by.accountId) || "", byAccountId: d.by.accountId, byIsCredited: d.byIsCredited, at: d.at, changes: d.history.length };
}
async function missingNames(deps, ds) {
  return namesFor(deps, ds.filter((d) => !d.by.displayName).map((d) => d.by.accountId));
}
var clean2 = (s) => String(s ?? "").replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
async function setDisposition(deps, v, input) {
  const o = input ?? {};
  if (!await canDispose(deps, v)) return { ok: false, sentence: "Only a Jira admin or a change manager on the list in Settings can record a disposition.", action: 'Ask a Jira admin to add your account under "Change managers" in Ghost Approval Settings.' };
  const key = String(o.key ?? "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,9}$/.test(key)) return { ok: false, sentence: "That is not a work item key.", action: "Open an exception row from the list." };
  const row = await deps.store.get(K.row(key));
  if (!row) return { ok: false, sentence: "This change is not in the last scan.", action: "Run a scan, then open it again." };
  if (!needsDisposition(row.verdict)) return { ok: false, sentence: "A disposition is recorded only on exception rows (not attributable, went ahead without approval, approved after it went ahead, self-approved, implemented with no approval step).", action: "No action needed on this row." };
  if (isOwnChange(row, v.accountId)) {
    deps.log("disposition: refused, the setter is the credited account", { key });
    return { ok: false, ...SELF_DISPOSITION };
  }
  if (o.value !== "exception" && o.value !== "control_documented" && o.value !== "standard_change") return { ok: false, sentence: "Choose one of the three dispositions.", action: "Pick Exception, Control documented, or Standard change (pre-approved)." };
  const reason = clean2(o.reason);
  if (reason.length < REASON_MIN) return { ok: false, sentence: "A short reason is needed, so the next reader knows why.", action: "Write one line: for example where the control or the standard-change entry is documented." };
  if (reason.length > REASON_MAX) return { ok: false, sentence: `The reason is longer than ${REASON_MAX} characters.`, action: "Shorten it and save again." };
  const at = new Date(deps.now()).toISOString();
  const displayName = await displayNameOf(deps, v.accountId, namesFromRows([row]));
  const entry = { value: o.value, reason, by: { accountId: v.accountId, displayName }, byIsCredited: false, at };
  const prev = await deps.store.get(K.disp(key));
  const sameRow2 = prev && prev.transitionId === transitionOf(row);
  if (sameRow2 && prev.value === entry.value && prev.reason === entry.reason) return { ok: true, disposition: toPublicDisposition(prev), sentence: "That disposition is already recorded.", action: "" };
  const { key: _k, transitionId: _t, verdict: _v, history: _h, ...prevEntry } = prev ?? {};
  const stored = { ...entry, key, transitionId: transitionOf(row), verdict: row.verdict, history: sameRow2 ? [prevEntry, ...prev.history].slice(0, HISTORY_MAX) : [] };
  await deps.store.set(K.disp(key), stored);
  deps.log("disposition: stored", { key, value: stored.value, changes: stored.history.length });
  return {
    ok: true,
    disposition: toPublicDisposition(stored),
    sentence: `Disposition recorded: ${DISPOSITIONS[stored.value].label}.`,
    action: "It shows on the row and goes into the next frozen population and its CSV. A population frozen earlier keeps what it held."
  };
}
async function dispositionsFor(deps, rows) {
  const all = await deps.store.list(K.dispPrefix);
  const want = new Map(rows.filter((r) => needsDisposition(r.verdict)).map((r) => [r.key, transitionOf(r)]));
  const mine = all.map((x) => x.value).filter((value) => value && want.get(value.key) === value.transitionId);
  const names = await missingNames(deps, mine);
  const m = /* @__PURE__ */ new Map();
  for (const value of mine) m.set(value.key, toPublicDisposition(value, names));
  return m;
}

// src/page.ts
async function getViewers(deps) {
  return (await deps.store.get(K.viewers))?.accountIds ?? [];
}
async function access(deps, v) {
  const admin = await v.isAdmin().catch(() => false);
  if (admin) return { allowed: true, admin };
  const list = await getViewers(deps);
  const manager = !!v.accountId && (await getManagers(deps)).includes(v.accountId);
  return { allowed: manager || !!v.accountId && list.includes(v.accountId), admin };
}
var NOT_ALLOWED = {
  allowed: false,
  sentence: "You're not on this app's viewer list.",
  action: "Ask a Jira admin to add your account on the Ghost Approval page."
};
function approverCells(r) {
  const steps = r.approvers ?? [];
  const cell = (who) => steps.map((s) => `step ${s.stepId} ${s.finalDecision}: ${s.votes.map((v) => `${who(v)}=${v.decision}${v.source === "snapshot" ? `@snapshot ${v.at ?? ""}`.trimEnd() : ""}`).join("; ") || "no approver listed"}`).join(" | ");
  return { ids: cell((v) => v.accountId), names: cell((v) => v.displayName || v.accountId) };
}
function toPageRow(r, answer = null, disposition = null, rules = void 0) {
  const ap = approverCells(r);
  const credited = r.credited ? (r.credited.displayName || (r.credited.accountType === "app" ? "an app account" : "a person")) + (r.credited.accountType === "app" ? " (app)" : "") : "\u2014";
  const vote = r.recordedVote === null ? "\u2014" : r.recordedVote === "absent" ? "no vote recorded" : r.recordedVote === "not-visible" ? "not visible on this read" : `${r.recordedVote}${r.voteSource === "snapshot" ? " (approval-time snapshot)" : ""}`;
  return {
    key: r.key,
    verdict: r.verdict,
    label: r.label,
    red: r.verdict === "GHOST" || r.verdict === "GHOST_NO_SNAPSHOT",
    credited,
    recordedVote: vote,
    sentence: r.sentence,
    action: r.action,
    requestType: r.requestTypeName ?? r.evidence.requestType ?? "\u2014",
    scannedAt: r.scannedAt,
    answer,
    completedAt: r.completedAt ?? "",
    createdAt: r.createdAt ?? "",
    creditedAccountId: r.credited?.accountId ?? "",
    transitionId: r.evidence.approvalTransitionId ?? "",
    stepId: r.evidence.approvalStepId ?? "",
    approverDecisions: ap.ids,
    approverNames: ap.names,
    disposition,
    needsDisposition: needsDisposition(r.verdict) && !disposition,
    rules: candidatesFor(questionOf(r), rules)
  };
}
function briefRow(p) {
  if (!p.rules) return p;
  const f = p.rules;
  return { ...p, rules: { status: f.status, line: f.line, heading: f.heading, sentence: "", action: "", candidates: [], more: f.candidates.length + f.more, file: null } };
}
function sortRows(rows) {
  return [...rows].sort((a, b) => SEVERITY2[b.verdict] - SEVERITY2[a.verdict] || a.key.localeCompare(b.key, "en", { numeric: true }));
}
async function pageData(deps, v, payload) {
  const acc = await access(deps, v);
  if (!acc.allowed) return NOT_ALLOWED;
  const ledger = await deps.store.get(K.ledger);
  const state = await deps.store.get(K.scanState);
  const pp = parsePeriod(payload?.period ?? null);
  const period = pp.ok ? pp.period : null;
  const scanned = await loadRows(deps, ledger?.keys);
  const fp = filterPeriod(scanned, period);
  const rows = fp.rows;
  const counts = countRows(rows);
  const answers = await answersFor(deps, rows);
  const disps = await dispositionsFor(deps, rows);
  const ruleState = await getRulesState(deps);
  const health = await deps.store.get(K.health) ?? { build: APP_BUILD, mode: "trigger snapshot + asApp re-read (scheduled hourly)" };
  health.build = APP_BUILD;
  const stamp = deployStamp(APP_BUILD, (() => {
    try {
      return deps.stamp?.();
    } catch {
      return void 0;
    }
  })());
  health.trigger = await deps.store.get(K.trigger) ?? { events: 0, snapshots: 0 };
  const schedule = await deps.store.get(K.schedule) ?? null;
  const cfg = await getConfig(deps);
  const rc = ledger && health.lastScan ? readCheck(ledger.keys, scanned, health.lastScan.startedAt) : null;
  return {
    allowed: true,
    admin: acc.admin,
    unread: rc && rc.unread.length ? { n: rc.unread.length, total: rc.total, keys: rc.unread.slice(0, 20), sentence: unreadWords({ total: rc.total, n: rc.unread.length, keys: rc.unread }, scanned).page } : null,
    countsLine: ledger ? countsLine(counts) : "No scan yet.",
    counts,
    rows: sortRows(rows.map((r) => briefRow(toPageRow(r, answers.get(r.key) ?? null, disps.get(r.key) ?? null, ruleState)))),
    // D15: is an Automation rules file loaded (the rows' "which rule?" lines come from it)?
    rulesFile: ruleState ? { fileName: ruleState.fileName, loadedAt: ruleState.loadedAt, total: ruleState.total, approving: ruleState.approving } : null,
    // D9 (P0 9): who may record a disposition, and how many exception rows in view still have none.
    canDispose: acc.admin || await canDispose(deps, v),
    dispositions: { recorded: disps.size, needed: rows.filter((r) => needsDisposition(r.verdict) && !disps.has(r.key)).length },
    // D9 (P0 11): site-wide facts for the "Reproduce it here" card, whatever period is picked.
    site: siteFacts(scanned, v.accountId),
    answered: { ratified: [...answers.values()].filter((a) => a.status === "ratified").length, disputed: [...answers.values()].filter((a) => a.status === "disputed").length, rule: [...answers.values()].filter((a) => a.status === "rule").length },
    health: { ...health, stamp },
    scan: state ? { phase: state.phase, done: state.cursor, total: queuedOf(state), failure: state.failure ?? null, setup: setupOf(state) } : null,
    schedule,
    live: await deps.store.get(K.live) ?? null,
    // D19: what the last personal-data report to Atlassian did (admins only; no name or id in the line).
    privacy: acc.admin ? privacyWords(await deps.store.get(K.privacy)) : null,
    mcpCalls: acc.admin ? (await deps.store.get(K.mcpLog))?.calls ?? [] : [],
    config: { periodDays: cfg.periodDays },
    period: period ? { from: period.from, to: period.to, label: period.label, basis: PERIOD_BASIS_WORDS, scanned: scanned.length, undated: fp.undated, byCreated: fp.byCreated } : null,
    periodError: pp.ok ? null : pp.sentence,
    population: populationWords(cfg, await deps.store.get(K.catalog), health.lastScan),
    // D8 (P0 8): said per period. A cap or a scan window only warns when this period may be missing changes.
    truncated: health.lastScan?.truncated ? { at: health.lastScan.maxIssues ?? cfg.maxIssues, ...covOf(health.lastScan, period) } : null,
    coverage: health.lastScan ? covOf(health.lastScan, period) : null,
    viewers: acc.admin ? await getViewers(deps) : []
  };
}
function siteFacts(scanned, viewerAccountId) {
  let ghost = 0, exceptions = 0;
  let top;
  const newest = (a, b) => (b ?? "").localeCompare(a ?? "");
  for (const r of scanned) {
    if (r.verdict === "GHOST" || r.verdict === "GHOST_NO_SNAPSHOT") ghost += 1;
    if (!EXCEPTION_VERDICTS.includes(r.verdict)) continue;
    exceptions += 1;
    const when = (x) => x.completedAt ?? x.createdAt;
    if (!top || SEVERITY2[r.verdict] > SEVERITY2[top.verdict] || SEVERITY2[r.verdict] === SEVERITY2[top.verdict] && newest(when(top), when(r)) < 0) top = r;
  }
  const waiting = scanned.filter((r) => r.reason === "step_pending").sort((a, b) => newest(a.createdAt, b.createdAt)).slice(0, 5).map((r) => ({ key: r.key, requestType: r.requestTypeName ?? "", createdAt: r.createdAt ?? "" }));
  const agreed = scanned.filter((r) => r.verdict === "PERSON" && r.completedAt && r.credited?.displayName).sort((a, b) => newest(a.completedAt, b.completedAt));
  const first = (viewerAccountId ? agreed.find((r) => r.credited.accountId === viewerAccountId) : void 0) ?? agreed.find((r) => r.credited.displayName !== "Former user") ?? agreed[0];
  const approved = (first ? [first, ...agreed.filter((r) => r !== first)] : []).slice(0, 3).map((r) => ({ key: r.key, credited: r.credited.displayName, completedAt: r.completedAt, requestType: r.requestTypeName ?? "", mine: !!viewerAccountId && r.credited.accountId === viewerAccountId, newest: r === agreed[0] }));
  const lead = top ? { key: top.key, verdict: top.verdict, label: top.label, sentence: top.sentence, requestType: top.requestTypeName ?? "" } : null;
  return { total: scanned.length, ghost, exceptions, lead, waiting, approved };
}
function covOf(last, period) {
  const c = coverage(last, period);
  return { complete: c.complete, sentence: c.sentence, ...c.readFrom ? { readFrom: c.readFrom } : {}, ...c.windowFrom ? { windowFrom: c.windowFrom } : {} };
}
async function pulse(deps, v) {
  const acc = await access(deps, v);
  if (!acc.allowed) return NOT_ALLOWED;
  return { allowed: true, live: await deps.store.get(K.live) ?? null };
}
async function scanNow(deps, v, force) {
  const acc = await access(deps, v);
  if (!acc.admin) return { ...NOT_ALLOWED, sentence: "Only a Jira admin can start a scan.", action: "The hourly re-check runs on its own." };
  return runScan(deps, { budgetMs: 2e4, force });
}
async function setViewers(deps, v, accountIds) {
  const acc = await access(deps, v);
  if (!acc.admin) return { ok: false, sentence: "Only a Jira admin can change the viewer list." };
  const ids = Array.isArray(accountIds) ? accountIds.map((x) => String(x).trim()).filter((x) => ACCOUNT_ID.test(x)) : [];
  const uniq = [...new Set(ids)].slice(0, 200);
  await deps.store.set(K.viewers, { accountIds: uniq });
  return { ok: true, sentence: `Viewer list saved: ${uniq.length} account${uniq.length === 1 ? "" : "s"}.`, viewers: uniq };
}
async function setPeriod(deps, v, periodDays) {
  const acc = await access(deps, v);
  if (!acc.admin) return { ok: false, sentence: "Only a Jira admin can change the scan period." };
  const n = periodDays === null || periodDays === "" ? null : Number(periodDays);
  if (n !== null && (!Number.isInteger(n) || n < 1 || n > 3650)) return { ok: false, sentence: "The period must be a whole number of days between 1 and 3650, or empty for all time." };
  const cfg = await getConfig(deps);
  await deps.store.set(K.config, { ...cfg, periodDays: n });
  return { ok: true, sentence: n ? `Scan window saved: changes updated in the last ${n} days. It applies from the next scan.` : "Scan window saved: all time. It applies from the next scan." };
}
async function panelData(deps, v, issueKey) {
  if (!issueKey) return { show: false, sentence: "No work item in view." };
  const row = await readRow(deps, issueKey);
  const acc = await access(deps, v);
  const isCredited = !!row?.credited && !!v.accountId && row.credited.accountId === v.accountId;
  if (!acc.allowed && !isCredited) return { show: false, sentence: "Ghost Approval results are shown to the people on its viewer list." };
  if (!row) return { show: true, sentence: "Not scanned yet. The hourly re-check will classify this change if it is in the population." };
  const stored = await deps.store.get(K.answer(issueKey));
  const answer = stored && stored.transitionId === (row.evidence.approvalTransitionId ?? "unknown") ? toPublic(stored) : null;
  const pr = toPageRow(row, answer, await dispositionOf(deps, row), await rulesFor(deps, row));
  const askYou = isCredited && pr.red;
  return {
    show: true,
    row: pr,
    wasThisYou: askYou ? {
      question: "Jira credits you with this approval, but your own vote is not recorded as approved. Was this you?",
      options: Object.keys(ANSWERS).map((k) => ({ value: k, label: ANSWERS[k].label })),
      answered: answer,
      // D9 (P0 9): the follow-up after "Yes" / "I set up this rule".
      how: answer && answer.howOpen ? { question: HOW_QUESTION, options: Object.keys(HOW_CHOICES).map((k) => ({ value: k, label: HOW_CHOICES[k] })), max: HOW_TEXT_MAX } : null
    } : null,
    nextStep: pr.red && answer && answer.answer !== "no" && !pr.disposition ? NEXT_STEP_MANAGER : null
  };
}
async function rulesFor(deps, row) {
  if (!hasRuleQuestion(row.verdict)) return void 0;
  const st = await getRulesState(deps);
  return st ? ensureProjects(deps, st, [row.key.split("-")[0]]) : void 0;
}
async function dispositionOf(deps, row) {
  if (!needsDisposition(row.verdict)) return null;
  const d = await deps.store.get(K.disp(row.key));
  return d && d.transitionId === transitionOf(row) ? toPublicDisposition(d, await missingNames(deps, [d])) : null;
}
function isoOf(d) {
  if (!d) return null;
  if (Number.isFinite(d.epochMillis)) return new Date(d.epochMillis).toISOString();
  const t = Date.parse(String(d.iso8601 ?? ""));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
async function rowDetail(deps, v, key) {
  const acc = await access(deps, v);
  if (!acc.allowed) return NOT_ALLOWED;
  const k = String(key ?? "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,9}$/.test(k)) return { ok: false, sentence: "That is not a work item key.", action: "Open a change from the list." };
  const row = await readRow(deps, k);
  if (!row) return { ok: false, sentence: "This change is not in the last scan.", action: "Run a scan, then open it again." };
  const stored = await deps.store.get(K.answer(k));
  const answer = stored && stored.transitionId === (row.evidence.approvalTransitionId ?? "unknown") ? toPublic(stored) : null;
  const own = isOwnChange(row, v.accountId);
  const snap = (await snapshotsFor(deps, k)).find((s) => s.changelogId === row.evidence.approvalTransitionId) ?? null;
  const step = snap?.steps.find((s) => s.id === row.evidence.approvalStepId) ?? null;
  return {
    ok: true,
    row: toPageRow(row, answer, await dispositionOf(deps, row), await rulesFor(deps, row)),
    // D16 (r4 P0 8): the person Jira credits on this row never gets the form; they are told a second person records it.
    canDispose: !own && (acc.admin || await canDispose(deps, v)),
    disposeBlocked: own ? `${SELF_DISPOSITION.sentence} ${SELF_DISPOSITION.action}` : null,
    detail: {
      transitionId: row.evidence.approvalTransitionId ?? null,
      // Event time of the approval transition (≈ History created, measured 0.8–2.7 s later in spike 1).
      transitionAt: snap?.at ?? null,
      statusFrom: snap?.statusFrom ?? null,
      statusTo: snap?.statusTo ?? null,
      stepName: step?.name ?? null,
      finalDecision: step?.finalDecision ?? null,
      stepCompletedAt: isoOf(step?.completedDate),
      approverCount: step ? step.approvers.length : null,
      votedCount: step ? step.approvers.filter((a) => a.approverDecision !== "pending").length : null,
      snapshotAt: snap?.storedAt ?? null,
      voteSource: row.voteSource,
      notes: row.evidence.notes,
      raw: row
    }
  };
}

// src/mcp.ts
var McpRefusal = class extends Error {
  reason;
  constructor(reason, sentence, action) {
    super(`Refused: ${sentence} ${action}`);
    this.name = "McpRefusal";
    this.reason = reason;
  }
};
async function logCall(deps, e) {
  try {
    const cur = await deps.store.get(K.mcpLog) ?? { calls: [] };
    cur.calls = [e, ...cur.calls].slice(0, 20);
    await deps.store.set(K.mcpLog, cur);
  } catch {
    deps.log("mcp: log not written");
  }
}
async function classifyApproval(deps, payload, context, isAdmin = async () => false) {
  const caller = context?.principal?.accountId ?? payload?.context?.principal?.accountId;
  const key = String(payload?.issueKey ?? "").trim().toUpperCase();
  const at = new Date(deps.now()).toISOString();
  const short = typeof caller === "string" ? caller.slice(0, 12) : "none";
  try {
    const cfg = await getConfig(deps);
    const ledger = await deps.store.get(K.ledger);
    const projects = cfg.mcpProjects ?? [...new Set((ledger?.keys ?? []).map((k) => k.split("-")[0]))];
    const callers = await getViewers(deps);
    if (typeof caller === "string" && !callers.includes(caller) && await isAdmin().catch(() => false)) callers.push(caller);
    const g = checkMcpRequest({ key, callerAccountId: caller }, { projects, callers });
    if (!g.ok) {
      await logCall(deps, { at, caller: short, key: key.slice(0, 60), outcome: `refused:${g.reason}` });
      throw new McpRefusal(g.reason, g.sentence, g.action);
    }
    const row = await readRow(deps, key) ?? await classifyKey(deps, key, cfg, void 0, void 0, void 0, { noRowYet: true });
    const ans = (await answersFor(deps, [row])).get(key) ?? null;
    const p = toPageRow(row, ans);
    await logCall(deps, { at, caller: short, key, outcome: `answered:${p.verdict}` });
    return JSON.stringify({
      key: p.key,
      verdict: p.verdict,
      label: p.label,
      jiraCredits: p.credited,
      recordedVote: p.recordedVote,
      sentence: p.sentence,
      action: p.action,
      requestType: p.requestType,
      scannedAt: p.scannedAt,
      // D6 (hound B4): agents read the status word; a "Yes" is the person's own after-the-fact statement.
      wasThisYou: ans ? { status: ans.status === "ratified" ? "confirmed (self-attested)" : ans.status, by: ans.by, at: ans.at, exceptionKey: ans.exceptionKey } : null,
      evidence: row.evidence
    });
  } catch (e) {
    if (e instanceof McpRefusal) throw e;
    deps.log("mcp: unmapped failure");
    await logCall(deps, { at, caller: short, key: key.slice(0, 60), outcome: "not_measured" });
    return "Not measured: the tool could not read this change right now. Ask again in a minute.";
  }
}

// src/freeze.ts
var ANSWER_WORDS = { ratified: "confirmed (self-attested)", disputed: "disputed", rule: "rule" };
function frozenRowOf(r, answer, disposition = null, rules = void 0) {
  const p = toPageRow(r, answer, disposition, rules);
  const pd = periodDateOf(r);
  return {
    key: r.key,
    verdict: r.verdict,
    credited: p.credited,
    recordedVote: p.recordedVote,
    completedDate: r.completedAt ?? "",
    requestType: p.requestType,
    created: r.createdAt ?? "",
    periodBasis: pd.basis,
    sentence: r.sentence,
    answer: answer ? ANSWER_WORDS[answer.status] : "",
    exceptionKey: answer?.exceptionKey ?? "",
    // D9 (P0 10 + P0 9): identity and disposition, fingerprinted; names and the self-attested "how" for reading.
    creditedAccountId: p.creditedAccountId,
    approverDecisions: p.approverDecisions,
    transitionId: p.transitionId,
    stepId: p.stepId,
    disposition: disposition ? DISPOSITIONS[disposition.value].csv : "",
    dispositionReason: disposition?.reason ?? "",
    dispositionByAccountId: disposition?.byAccountId ?? "",
    dispositionAt: disposition?.at ?? "",
    dispositionBy: disposition ? `${disposition.by}${disposition.byIsCredited ? " (also the person Jira credits)" : ""}`.trim() : "",
    approverNames: p.approverNames,
    howApproved: answer?.how ? `${answer.how.label}${answer.how.text ? `: ${answer.how.text}` : ""}` : "",
    // D15: the rule candidates as they stood at the freeze (not fingerprinted).
    ...ruleCells(p.rules)
  };
}
async function currentPopulation(deps, p) {
  const ledger = await deps.store.get(K.ledger);
  const cfg = await getConfig(deps);
  const all = await loadRows(deps, ledger?.keys);
  const projects = allowedProjects(cfg, ledger?.keys ?? []);
  const inPeriod2 = filterPeriod(all, p);
  const allowed = inPeriod2.rows.filter((r) => projects.includes(projectOf(r.key)));
  const answers = await answersFor(deps, allowed);
  const disps = await dispositionsFor(deps, allowed);
  let ruleState = await getRulesState(deps);
  if (ruleState) ruleState = await ensureProjects(deps, ruleState, allowed.filter((r) => hasRuleQuestion(r.verdict)).map((r) => projectOf(r.key)));
  const rows = allowed.map((r) => frozenRowOf(r, answers.get(r.key) ?? null, disps.get(r.key) ?? null, ruleState)).sort((a, b) => compareKeys(a.key, b.key));
  return { ledger, cfg, all, rows, projects, ruleState, outsidePeriod: all.length - inPeriod2.rows.length, undated: inPeriod2.undated, withheldProjects: inPeriod2.rows.length - allowed.length };
}
var utcMinute3 = (iso) => `${String(iso).slice(0, 16).replace("T", " ")} UTC`;
function staleRefusal(cu, last, maxIssues) {
  const action = 'A Jira admin presses "Scan now" on this page (the hourly re-check also catches up), then freeze again.';
  const scan = `the last scan (finished ${utcMinute3(last.finishedAt)})`;
  const eg = cu.example ? `, for example ${cu.example}` : "";
  if (cu.reason === "search_failed") return { ok: false, sentence: `Not frozen: Jira did not answer when the app checked for changes newer than ${scan}, so it cannot say this population is complete.`, action: "Nothing was frozen. Try again in a minute." };
  if (cu.reason === "too_many") return { ok: false, sentence: `Scan now first: ${cu.more ? "more than 100" : cu.newer} changes were created or updated after ${scan}${eg}. A freeze now would miss them or hold their old rows, so nothing was frozen.`, action };
  if (cu.reason === "population_full") return { ok: false, sentence: `Scan now first: ${cu.newer} change${cu.newer === 1 ? " is" : "s are"} newer than ${scan}${eg}, and the population already holds the ${maxIssues} changes one scan keeps. Nothing was frozen.`, action };
  return { ok: false, sentence: `Scan now first: ${cu.newer} change${cu.newer === 1 ? " was" : "s were"} created or updated after ${scan}${eg}, and the app could not re-read ${cu.newer === 1 ? "it" : "them"} just now. Nothing was frozen.`, action };
}
async function freezePopulation(deps, v, input) {
  const acc = await access(deps, v);
  if (!acc.allowed) return NOT_ALLOWED;
  const pp = parsePeriod(input?.period ?? null);
  if (!pp.ok) return { ok: false, sentence: pp.sentence };
  const health = await deps.store.get(K.health);
  const last = health?.lastScan;
  if (!await deps.store.get(K.ledger) || !last) return { ok: false, sentence: "There is no finished scan to freeze yet.", action: "A Jira admin can press Scan now, or wait for the hourly re-check." };
  const existing = await listFreezes(deps);
  if (existing.length >= MAX_FREEZES) {
    return { ok: false, sentence: `Not frozen: this site already keeps ${MAX_FREEZES} frozen populations, the most it holds. Frozen populations are never deleted automatically, so none was removed to make room.`, action: "Open or download the frozen population you need from the list; each one stays exactly as it was frozen." };
  }
  const scanIssueTypes = last.issueTypeIds ?? (/issuetype in \(([^)]*)\)/.exec(last.jql)?.[1] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const cu = await catchUp(deps, last, scanIssueTypes, pp.period?.endMs);
  if (!cu.ok) return staleRefusal(cu, last, (await getConfig(deps)).maxIssues);
  const cur = await currentPopulation(deps, pp.period);
  if (!cur.ledger) return { ok: false, sentence: "There is no finished scan to freeze yet.", action: "A Jira admin can press Scan now, or wait for the hourly re-check." };
  const rc = readCheck(cur.ledger.keys, cur.all, last.startedAt);
  if (rc.unread.length) {
    deps.log("freeze: refused, unread changes", { total: rc.total, unread: rc.unread.length });
    return { ok: false, sentence: unreadWords({ total: rc.total, n: rc.unread.length, keys: rc.unread }, cur.all).freeze, action: 'A Jira admin presses "Scan now" on this page (the hourly re-check also retries), then freeze again.' };
  }
  const catalog = await deps.store.get(K.catalog);
  const names = new Map((catalog?.requestTypes ?? []).map((r) => [r.id, r.name]));
  const rtIds = last.requestTypeIds ?? [];
  const rtNames = rtIds.map((id2) => names.get(id2)).filter((x) => !!x);
  const issueTypeIds = scanIssueTypes;
  const fields = await discoverFields(deps);
  const cov = coverage(last, pp.period);
  const fresh = cu.reread.length ? `${cu.reread.length} change${cu.reread.length === 1 ? "" : "s"} created or updated after the last scan ${cu.reread.length === 1 ? "was" : "were"} re-read at the freeze (${cu.reread.slice(0, 5).join(", ")}${cu.reread.length > 5 ? ` and ${cu.reread.length - 5} more` : ""}).` : "Checked at the freeze: no change was created or updated after the last scan.";
  const at = new Date(deps.now()).toISOString();
  const id = `f${deps.now()}`;
  const parts = chunkRows(cur.rows);
  const chunks = parts.length;
  const meta = {
    id,
    frozenAt: at,
    frozenBy: v.accountId ?? "unknown",
    build: APP_BUILD,
    // D9 (P0 10): the name beside the account id, from the records the app already read or one work-item search.
    frozenByName: await displayNameOf(deps, v.accountId, namesFromRows(cur.all)),
    period: pp.period ? { from: pp.period.from, to: pp.period.to, label: pp.period.label } : null,
    basis: PERIOD_BASIS_WORDS,
    jql: reproducibleJql({ issueTypeIds, requestTypeNames: rtIds.length && rtNames.length === rtIds.length ? rtNames : [], ...fields.requestType ? { requestTypeField: fields.requestType } : {}, period: pp.period }),
    population: populationWords(cur.cfg, catalog, last),
    scanId: last.id,
    scanStartedAt: last.startedAt,
    scanFinishedAt: last.finishedAt,
    count: cur.rows.length,
    truncated: !!last.truncated,
    maxIssues: last.maxIssues ?? cur.cfg.maxIssues,
    outsidePeriod: cur.outsidePeriod,
    undated: cur.undated,
    withheldProjects: cur.withheldProjects,
    projects: [...new Set(cur.rows.map((r) => projectOf(r.key)))].sort(),
    fingerprint: "",
    method: FINGERPRINT_METHOD,
    chunks,
    fpVersion: FP_VERSION,
    scanJql: last.jql,
    requestTypeIds: rtIds,
    requestTypeNames: rtNames,
    complete: cov.complete,
    coverage: `${cov.sentence} ${fresh}`,
    ...cov.readFrom ? { readFrom: cov.readFrom } : {},
    // D13 (r4 P0 6): in the v4 header line. A quarter frozen before its last day is over is "complete as of" the freeze, not finished.
    periodClosed: periodClosedAt(pp.period, at),
    // D16 (r4 P0 7): in the v5 header line.
    rowsRead: { read: rc.read, total: rc.total },
    // D15: where the (not fingerprinted) rule columns of this freeze came from.
    rulesFile: rulesFileWords(cur.ruleState ? { fileName: cur.ruleState.fileName, loadedAt: cur.ruleState.loadedAt, loadedBy: personWords(cur.ruleState.loadedByName, cur.ruleState.loadedBy), total: cur.ruleState.total, approving: cur.ruleState.approving } : null)
  };
  const cw = completenessWords(meta);
  meta.coverage = cw.text;
  meta.headerLine = headerLine(fpHeaderOf(meta));
  meta.fingerprint = fingerprint(cur.rows, fpHeaderOf(meta));
  try {
    for (let i = 0; i < chunks; i++) await deps.store.set(K.freezeChunk(id, i), parts[i]);
    await deps.store.set(K.freezeIndex, { freezes: [meta, ...existing] });
  } catch (e) {
    deps.log("freeze: storage refused the frozen rows", { count: meta.count, chunks, name: e?.name ?? "unknown" });
    for (let i = 0; i < chunks; i++) await deps.store.del(K.freezeChunk(id, i)).catch(() => void 0);
    return { ok: false, sentence: `Not frozen: the app's storage did not take the ${meta.count} frozen rows${meta.period ? ` of ${meta.period.label}` : ""}. Nothing was kept, and no earlier frozen population was touched.`, action: "Try again in a minute. If it repeats, freeze a shorter period, for example one quarter." };
  }
  deps.log("freeze: stored", { id, count: meta.count, period: meta.period?.label ?? "all" });
  return { ok: true, freeze: meta, sentence: `Frozen: ${meta.count} change${meta.count === 1 ? "" : "s"}${meta.period ? ` in ${meta.period.label}` : ""}${meta.complete ? "" : " (incomplete: see the frozen view)"}. ${meta.complete ? `${cw.status}. ` : ""}Fingerprint ${meta.fingerprint.slice(0, 12)}\u2026${cu.reread.length ? ` ${cu.reread.length} change${cu.reread.length === 1 ? "" : "s"} updated since the last scan ${cu.reread.length === 1 ? "was" : "were"} re-read first.` : ""}` };
}
function periodFromMeta(m) {
  const r = m.period ? parsePeriod({ from: m.period.from, to: m.period.to }) : { ok: true, period: null };
  return r.ok && r.period ? { ...r.period, label: m.period.label } : null;
}
async function getFreeze(deps, v, id) {
  const acc = await access(deps, v);
  if (!acc.allowed) return NOT_ALLOWED;
  const meta = (await listFreezes(deps)).find((m) => m.id === String(id ?? ""));
  if (!meta) return { ok: false, sentence: "That frozen population was not found.", action: "Open one from the list of frozen populations." };
  const rows = await loadFrozenRows(deps, meta);
  const cur = await currentPopulation(deps, periodFromMeta(meta));
  const diff = diffRows(rows, cur.rows, 50, has13Columns(meta.fpVersion));
  return {
    ok: true,
    freeze: meta,
    rows,
    completeness: completenessWords(meta),
    sinceFreeze: { scanId: (await deps.store.get(K.health))?.lastScan?.id ?? null, ...diff },
    ...hasHeaderLine(meta.fpVersion) ? { example: WORKED_EXAMPLE_TEXT(meta.fpVersion), jqlNote: JQL_NOTE } : {},
    ...has13Columns(meta.fpVersion) ? { columnNotes: [...COLUMN_NOTES, RULE_COLUMNS_NOTE], rowsRead: rowsReadWords(meta) } : {}
  };
}
async function latestFreezeSummary(deps) {
  const metas = await listFreezes(deps);
  const m = metas[0];
  if (!m) return { freezes: [], latest: null, kept: 0, max: MAX_FREEZES };
  const rows = await loadFrozenRows(deps, m);
  const cur = await currentPopulation(deps, periodFromMeta(m));
  const diff = diffRows(rows, cur.rows, 20, has13Columns(m.fpVersion));
  return { freezes: metas.map((x) => ({ id: x.id, frozenAt: x.frozenAt, period: x.period, count: x.count, fingerprint: x.fingerprint })), latest: { id: m.id, period: m.period, count: m.count, fingerprint: m.fingerprint, frozenAt: m.frozenAt, complete: m.fpVersion ? !!m.complete : null, periodClosed: periodClosedAt(m.period, m.frozenAt), ...diff }, kept: metas.length, max: MAX_FREEZES };
}
async function exportFreeze(deps, v, input) {
  const acc = await access(deps, v);
  if (!acc.allowed) return NOT_ALLOWED;
  const o = input ?? {};
  if (o.id === void 0 || o.id === null || o.id === "") return { ok: false, sentence: "Only a frozen population can be downloaded.", action: 'Press "Freeze this population" first, then download it.' };
  const meta = (await listFreezes(deps)).find((m) => m.id === String(o.id));
  if (!meta) return { ok: false, sentence: "That frozen population was not found.", action: "Open one from the list of frozen populations." };
  const cfg = await getConfig(deps);
  const ledger = await deps.store.get(K.ledger);
  const projects = cfg.mcpProjects ?? (ledger ? allowedProjects(cfg, ledger.keys) : meta.projects);
  const all = await loadFrozenRows(deps, meta);
  const rows = all.filter((r) => projects.includes(projectOf(r.key)));
  const withheld = all.length - rows.length;
  const base = `ghost-approval_${meta.period ? meta.period.label.replace(/[^A-Za-z0-9]+/g, "-") : "all-dates"}_${meta.fingerprint.slice(0, 12)}`;
  deps.log("freeze: export", { id: meta.id, format: o.format === "json" ? "json" : "csv", rows: rows.length, withheld });
  if (o.format === "json") {
    const said = hasHeaderLine(meta.fpVersion) ? { ...meta, coverage: completenessWords(meta).text } : meta;
    return {
      ok: true,
      filename: `${base}.json`,
      mime: "application/json",
      withheld,
      content: JSON.stringify({ freeze: said, withheld, rows }, null, 2)
    };
  }
  return { ok: true, filename: `${base}.csv`, mime: "text/csv", withheld, content: toCsv(meta, rows, withheld) };
}
async function pageWithFreeze(deps, v, payload) {
  const d = await pageData(deps, v, payload);
  if (!("rows" in d)) return d;
  return { ...d, frozen: await latestFreezeSummary(deps) };
}

// src/schedule.ts
var SCHEDULE_BUDGET_MS = 8e5;
async function scheduledRun(deps) {
  const start = new Date(deps.now()).toISOString();
  const h = await deps.store.get(K.schedule) ?? { runs: 0 };
  h.runs += 1;
  h.lastStartAt = start;
  h.firstRunAt = h.firstRunAt ?? start;
  h.recent = [start, ...h.recent ?? []].slice(0, 24);
  await deps.store.set(K.schedule, h);
  await reportCycle(deps).catch(() => void 0);
  const p = await runScan(deps, { budgetMs: SCHEDULE_BUDGET_MS, force: false, thrifty: true });
  h.lastEndAt = new Date(deps.now()).toISOString();
  h.last = { phase: p.phase, done: p.done, total: p.total };
  await deps.store.set(K.schedule, h);
  deps.log("schedule: run", { run: h.runs, start, end: h.lastEndAt, phase: p.phase, done: p.done, total: p.total });
  return p;
}

// src/index.ts
var Resolver = import_resolver.default.default ?? import_resolver.default;
var GENERIC = { error: true, sentence: "Something went wrong on our side. Nothing was changed.", action: "Reload the page; if it repeats, the hourly re-check keeps the results current." };
function viewer(ctx) {
  return { accountId: ctx?.accountId, isAdmin: viewerIsAdmin };
}
async function safe(name, fn) {
  try {
    return await fn();
  } catch (e) {
    forgeDeps.log(`${name}: unmapped failure`, { name: e?.name ?? "unknown" });
    return GENERIC;
  }
}
var page = new Resolver();
page.define("getPage", (req) => safe("getPage", () => pageWithFreeze(forgeDeps, viewer(req.context), req.payload ?? {})));
page.define("freeze", (req) => safe("freeze", () => freezePopulation(forgeDeps, viewer(req.context), req.payload ?? {})));
page.define("getFreeze", (req) => safe("getFreeze", () => getFreeze(forgeDeps, viewer(req.context), req.payload?.id)));
page.define("exportFreeze", (req) => safe("exportFreeze", () => exportFreeze(forgeDeps, viewer(req.context), req.payload ?? {})));
page.define("scanNow", (req) => safe("scanNow", () => scanNow(forgeDeps, viewer(req.context), req.payload?.force === true)));
page.define("setViewers", (req) => safe("setViewers", () => setViewers(forgeDeps, viewer(req.context), req.payload?.accountIds)));
page.define("setPeriod", (req) => safe("setPeriod", () => setPeriod(forgeDeps, viewer(req.context), req.payload?.periodDays)));
page.define("getSettings", (req) => safe("getSettings", () => getSettings(forgeDeps, viewer(req.context))));
page.define("saveSettings", (req) => safe("saveSettings", () => saveSettings(forgeDeps, viewer(req.context), req.payload ?? {})));
page.define("getPulse", (req) => safe("getPulse", () => pulse(forgeDeps, viewer(req.context))));
page.define("setDisposition", (req) => safe("setDisposition", () => setDisposition(forgeDeps, viewer(req.context), req.payload ?? {})));
page.define("getRow", (req) => safe("getRow", () => rowDetail(forgeDeps, viewer(req.context), req.payload?.key)));
page.define("loadRules", (req) => safe("loadRules", () => loadRules(forgeDeps, viewer(req.context), req.payload ?? {})));
page.define("clearRules", (req) => safe("clearRules", () => clearRules(forgeDeps, viewer(req.context))));
var pageResolver = page.getDefinitions();
var panel = new Resolver();
panel.define("getPanel", (req) => safe("getPanel", () => panelData(forgeDeps, viewer(req.context), req.context?.extension?.issue?.key)));
panel.define("answer", (req) => safe("answer", () => answerGhost(forgeDeps, { accountId: req.context?.accountId }, req.context?.extension?.issue?.key, req.payload?.answer, req.payload?.note)));
panel.define("answerHow", (req) => safe("answerHow", () => answerHow(forgeDeps, { accountId: req.context?.accountId }, req.context?.extension?.issue?.key, req.payload?.choice, req.payload?.text)));
var panelResolver = panel.getDefinitions();
var LIVE_INVOCATION_MS = 17e3;
async function onIssueUpdated(event) {
  const t0 = forgeDeps.now();
  const r = await handleUpdated(event, forgeDeps);
  if (!r.key) return;
  const state = await forgeDeps.store.get(K.scanState).catch(() => void 0);
  const go = await liveGate(forgeDeps, r.outcome, event, state).catch(() => false);
  if (go) await safe("livePath", () => classifyLive(forgeDeps, r.key, { scanBudgetMs: Math.max(0, LIVE_INVOCATION_MS - (forgeDeps.now() - t0)) }));
}
async function onSchedule() {
  await safe("schedule", () => scheduledRun(forgeDeps));
}
async function mcpClassify(payload, context) {
  return classifyApproval(forgeDeps, payload, context, viewerIsAdmin);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  mcpClassify,
  onIssueUpdated,
  onSchedule,
  pageResolver,
  panelResolver
});
