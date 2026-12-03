// DEV ONLY. Fixture backend with the same resolver names and response shapes as app/forge/src (page.ts, loop.ts,
// settings.ts). Counts mirror the dev site's 12:13Z scan (D3): 634 changes · 1 ghost · 584 no approval record ·
// 48 person · 1 cannot determine. People here are fictional (F). Query switches:
//   view=page|panel  key=ENGS-71  as=admin|lee|viewer|outsider  state=empty|noscan|blocked|failure|notmeasured|error
//   state=zero (no ghost: the lead finding + the "make one" line)  live=1 (a ghost lands 5 s after load, as the trigger would)
//   D10: state=nosetup (fresh site: no Approvals field) / notypes (no change request type): calm setup state
//        state=clean (no exception at all: the recipe is the lead)  state=scanning (first scan running, a live count)
//        ghosts=N (N more ghosts read after the approval)  nostep=0 (no "implemented with no approval step" rows)  late=0 (no "approved after it went ahead" row)
//   answered=yes|no|rule|partial  noexc=1 (no exception project)  vote=absent (asApp group-step form)  getrow=0 (no getRow)
//   D9: as=manager (a change manager: may record dispositions)  disp=1 (ENGS-71 already has a disposition)
//       how=1 (with answered=yes|rule: "How did you approve?" already answered)  state=scanfailed (first scan failed, no rows)
const NOW = Date.parse('2026-11-29T15:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const ADMIN = '712020:0e31ef96-0000-4000-8000-00000000ad01';
const LEE = '712020:5a7c1d22-0000-4000-8000-0000000001ee';
const VIEWER = '712020:9b2e44a0-0000-4000-8000-0000000000a1';
const MANAGER = '712020:5a7c1d22-0000-4000-8000-0000000000c3';
const NAMES = { [ADMIN]: 'Sam K.', [LEE]: 'M. Lee', [VIEWER]: 'Priya N.', [MANAGER]: 'Dana R.' };
const DISP = { exception: 'Exception', control_documented: 'Control documented', standard_change: 'Standard change (pre-approved)' };
const HOW = { meeting: 'In a CAB or change meeting', message: 'In chat or email', verbal: 'In person or on a call', rule: 'The rule itself is the approval', other: 'Another way' };
const NEXT = 'Next step, for the change manager: record a disposition for this change on the Ghost Approval page (exception, control documented, or standard change).';

const LABEL = { GHOST: 'Approval not attributable (ghost)', GHOST_NO_SNAPSHOT: 'Approval not attributable (ghost, read after the approval)', PROCEEDED_UNAPPROVED: 'Went ahead without approval', APPROVED_AFTER_START: 'Approved after it went ahead', NO_APPROVAL_IMPLEMENTED: 'Implemented with no approval step', SELF_APPROVED: 'Self-approved (approver is the reporter)', CANNOT_DETERMINE: 'Cannot determine', NOT_MEASURED: 'Not measured', AUTOMATION_APP: 'Automation (app)', NO_APPROVAL_RECORD: 'No approval record', STANDARD: 'Standard', PERSON: 'Person' };
const SEV = { GHOST: 11, GHOST_NO_SNAPSHOT: 10, PROCEEDED_UNAPPROVED: 9, APPROVED_AFTER_START: 8, SELF_APPROVED: 7, NO_APPROVAL_IMPLEMENTED: 6, CANNOT_DETERMINE: 5, NOT_MEASURED: 4, AUTOMATION_APP: 3, NO_APPROVAL_RECORD: 2, STANDARD: 1, PERSON: 0 };
const EXC = ['GHOST', 'GHOST_NO_SNAPSHOT', 'PROCEEDED_UNAPPROVED', 'APPROVED_AFTER_START', 'SELF_APPROVED', 'NO_APPROVAL_IMPLEMENTED'];
const PEOPLE = ['Dana R.', 'Sam K.', 'Priya N.', 'Jo T.', 'Alex M.', 'Chris B.'];

// D15: the "which rule?" finding on the mock ghost (fictional rule and people). ?rules=some (default) | none | off
const AUDIT = "Automation's audit log names the rule that ran: Jira settings (⚙) → System → Global automation → Audit log, the entries for ENGS-71 around 2026-11-29 12:06 UTC. Apps cannot read that log.";
const FILE_WORDS = 'the loaded file (automation-rules-202611291400.json, loaded 2026-11-29 14:02 UTC: 42 rules, 3 with an approve or decline action)';
export function mockRules(mode, name) {
  const heading = `Rules that can approve as ${name} in ENGS: candidates, not proof`;
  if (mode === 'off') return { status: 'not_loaded', line: 'Rule: not measured', heading, sentence: "Which rule: Not measured. Jira's History does not name the rule, and Atlassian does not let apps read Automation rules or Automation's audit log.", action: `A Jira admin can load Automation's export file in this app's Settings (Jira settings (⚙) → System → Global automation → More actions → Export flows → Next → Done). ${AUDIT}`, candidates: [], more: 0, file: null };
  if (mode === 'none') return { status: 'none', line: 'Rule: none in the loaded file', heading, sentence: `No rule in ${FILE_WORDS} can approve as ${name} in ENGS. The rule that did may have been deleted or changed before the file was exported.`, action: AUDIT, candidates: [], more: 0, file: null };
  return { status: 'some', line: 'Rule (candidate): Auto-approve low-risk changes', heading,
    sentence: `1 rule in ${FILE_WORDS} can approve as ${name} in ENGS. It is a candidate, not proof: the file is a copy from the day it was exported, and Jira's History does not say which rule ran.`, action: AUDIT, more: 0, file: null,
    candidates: [{ name: 'Auto-approve low-risk changes', uuid: '01a0-mock', state: 'ENABLED', owner: 'Sam K. (account id 712020:5c1d77b2-0000-4000-8000-0000000000c3)', ownerAccountId: '712020:5c1d77b2-0000-4000-8000-0000000000c3', actor: `runs as ${name} (account id 712020:9b2e44a0-0000-4000-8000-0000000000f1): the account Jira credits`, actorIsCredited: true, lastEdited: '2026-11-03T09:14:00.000Z', created: '2026-09-18T15:40:00.000Z', editedAfter: false, scope: 'ENGS only', actions: 'Approve', trigger: 'jira.issue.event.trigger:commented' }] };
}
const MOCK_RULES_SUMMARY = { loaded: true, loadedAt: '2026-11-29T14:02:11.000Z', loadedBy: 'Dana R. (account id 712020:0e31ef96-0000-4000-8000-0000000000d4)', fileName: 'automation-rules-202611291400.json', total: 42, approving: 3, kept: 3,
  sentence: 'Loaded 2026-11-29 14:02 UTC from automation-rules-202611291400.json: 42 rules in the file, 3 with an approve or decline action.',
  rules: [{ name: 'Auto-approve low-risk changes', state: 'ENABLED', owner: 'Sam K. (account id 712020:5c1d77b2-0000-4000-8000-0000000000c3)', actor: 'runs as M. Lee (account id 712020:9b2e44a0-0000-4000-8000-0000000000f1)', updated: '2026-11-03T09:14:00.000Z' }] };

function makeRows(q) {
  const rows = [];
  const scannedAt = iso(NOW - 47 * 60_000);
  const absent = q.get('vote') === 'absent';
  rows.push({
    key: 'ENGS-71', verdict: 'GHOST', label: LABEL.GHOST, red: true, credited: q.get('name') || 'M. Lee', // D11: ?name= a long name fills all 12 tiles (board-width check)
    recordedVote: absent ? 'no vote recorded' : 'pending (approval-time snapshot)',
    sentence: absent ? 'Jira credits M. Lee with the approval. No vote from M. Lee is recorded.' : "Jira credits M. Lee with the approval. M. Lee's own vote is still pending.",
    action: 'Ask M. Lee "Was this you?" on ENGS-71. If the answer is no, open an exception item. A Yes is self-attested and does not clear it: the change manager still records a disposition.',
    requestType: 'Request a change', scannedAt, answer: null,
    rules: mockRules(q.get('rules') || 'some', q.get('name') || 'M. Lee'),
  });
  rows.push({ key: 'ITO-9618', verdict: 'CANNOT_DETERMINE', label: 'Cannot determine', red: false, credited: '—', recordedVote: '—', sentence: 'The approval step is still pending, so there is no approval to attribute yet.', action: 'If work on this change has already started, it is going ahead without an approval: open its History, and if it moved out of the approval status, test it as a change-approval exception. Otherwise nothing to do; the hourly re-check reads it again.', requestType: 'Request a change', scannedAt, answer: null });
  // D8 (P0 5): one change that went ahead while its step was pending, one self-approval (fictional).
  rows.push({ key: 'ITO-9620', verdict: 'PROCEEDED_UNAPPROVED', label: LABEL.PROCEEDED_UNAPPROVED, red: false, credited: '—', recordedVote: '—', sentence: 'The "Authorize" approval step is still pending, but the change is already in "Implementing": it went ahead without an approval.', action: 'Test it as a change-approval exception: open its History to see who moved it out of the approval status, and when.', requestType: 'Request an emergency change', scannedAt, answer: null });
  rows.push({ key: 'ENGS-64', verdict: 'SELF_APPROVED', label: LABEL.SELF_APPROVED, red: false, credited: 'Sam K.', recordedVote: 'approved', sentence: "Jira credits Sam K. with the approval and Sam K.'s own approved vote is recorded, but Sam K. also reported this change: the person who raised it approved it.", action: 'If your change policy does not let a requester approve their own change, test it as a segregation-of-duties exception.', requestType: 'Request a change', scannedAt, answer: null });
  // D10: ghosts=N adds N more ghosts seen only on a later read (two-digit counter, "read after the approval" caption).
  for (let i = 0; i < Number(q.get('ghosts') || 0); i++) rows.push({ key: `ENGS-${90 + i}`, verdict: 'GHOST_NO_SNAPSHOT', label: LABEL.GHOST_NO_SNAPSHOT, red: true, credited: 'M. Lee', recordedVote: 'no vote recorded', sentence: 'Jira credits M. Lee with the approval. No vote from M. Lee is recorded on this read. Decided votes showed on this kind of read in every case measured (2 of 2), so treat it as a ghost. A later "Yes" from M. Lee is self-attested, not approval evidence.', action: `Ask M. Lee "Was this you?" on ENGS-${90 + i}. If the answer is no, open an exception item. A Yes is self-attested and does not clear it: the change manager still records a disposition.`, requestType: 'Request a change', scannedAt, answer: null });
  // D10 (P0 5): one change approved after it had already moved into implementation (fictional).
  if (q.get('late') !== '0') rows.push({ key: 'ITO-9617', verdict: 'APPROVED_AFTER_START', label: LABEL.APPROVED_AFTER_START, red: false, credited: 'Jo T.', recordedVote: 'approved', sentence: 'This change first moved into "Implementing" on 2026-11-12 14:02 UTC, and its approval step was approved on 2026-11-13 09:40 UTC: it was approved after it went ahead.', action: 'Test it as a change-approval exception: an approval decided after implementation started is not a prior approval. Open its History to see who moved it on, and when.', requestType: 'Request a change', scannedAt, answer: null });
  if (q.get('state') === 'notmeasured') rows.push({ key: 'SECOPS-171', verdict: 'NOT_MEASURED', label: 'Not measured', red: false, credited: 'Dana R.', recordedVote: '—', sentence: "The app can't read approvals in this project.", action: "Ask a Jira admin to re-approve the app's access.", requestType: 'Request a change', scannedAt, answer: null });
  for (let i = 0; i < 48; i++) {
    const p = i === 0 ? 'Dana R.' : PEOPLE[i % PEOPLE.length];
    rows.push({ key: i === 0 ? 'ENGS-70' : `ENGS-${12 + i}`, verdict: 'PERSON', label: 'Person', red: false, credited: p, recordedVote: 'approved', sentence: `Jira credits ${p} with the approval, and ${p}'s own approved vote is recorded. An agent acting on ${p}'s account would look the same.`, action: 'No action needed.', requestType: 'Request a change', scannedAt, answer: null });
  }
  const proj = ['ITS', 'ITO', 'HR', 'FAC'];
  for (let i = 0; i < 584; i++) {
    const kind = i % 3 === 0;
    // D10 (P0 5): of the requests with no approval step, the ones already implemented are exceptions (fictional split).
    if (!kind && i % 5 === 1 && q.get('nostep') !== '0') { rows.push({ key: `${proj[i % 4]}-${6000 + i}`, verdict: 'NO_APPROVAL_IMPLEMENTED', label: LABEL.NO_APPROVAL_IMPLEMENTED, red: false, credited: '—', recordedVote: '—', sentence: 'No approval step on this request, and the change is in "Completed": it was implemented with no approval on record.', action: `If "${i % 2 ? 'Decommission laptop' : 'Standard change'}" is a pre-approved kind of change, mark that request type as a standard change in Settings. Otherwise test it as a change-approval exception.`, requestType: i % 2 ? 'Decommission laptop' : 'Standard change', scannedAt, answer: null }); continue; }
    rows.push({ key: `${proj[i % 4]}-${6000 + i}`, verdict: 'NO_APPROVAL_RECORD', label: 'No approval record', red: false, credited: kind ? '—' : 'Automation for Jira (app)', recordedVote: '—', sentence: kind ? 'Not a service request: no approval record exists.' : 'No approval step on this request.', action: kind ? 'If this change needs approval, raise it through a request type that has an approval step.' : 'If this change type needs approval, add an approval step to its workflow, or mark its request type as a standard change.', requestType: kind ? '—' : ['Decommission laptop', 'Onboard a new hire', 'Request a change'][i % 3], scannedAt, answer: null });
  }
  // D7: approval-completed dates across Q3–Q4 2026; no-record rows have only a created date.
  rows.forEach((r, i) => {
    const day = Date.UTC(2026, 6, 1) + ((i * 37) % 150) * 86_400_000 + 9 * 3600_000;
    if (r.key === 'ENGS-71') { r.completedAt = '2026-11-29T12:06:12.000Z'; r.createdAt = '2026-11-29T11:58:02.000Z'; }
    else if (r.verdict === 'NO_APPROVAL_RECORD' || r.verdict === 'NO_APPROVAL_IMPLEMENTED' || r.verdict === 'CANNOT_DETERMINE' || r.verdict === 'PROCEEDED_UNAPPROVED') { r.completedAt = ''; r.createdAt = iso(r.verdict === 'PROCEEDED_UNAPPROVED' ? NOW - 6 * 86_400_000 : day); }
    else { r.completedAt = iso(day); r.createdAt = iso(day - 3 * 86_400_000); }
  });
  // D9 (P0 10): identity cells, as src/page.ts toPageRow gives them (fictional ids).
  rows.forEach((r, i) => {
    const approved = r.verdict === 'PERSON' || r.verdict === 'SELF_APPROVED' || r.verdict === 'APPROVED_AFTER_START';
    const ghost = r.verdict === 'GHOST';
    const id = ghost ? LEE : approved ? `712020:00000000-0000-4000-8000-${String(100000 + PEOPLE.indexOf(r.credited)).padStart(12, '0')}` : '';
    r.creditedAccountId = id; r.transitionId = ghost || approved ? String(10457 + i) : ''; r.stepId = ghost || approved ? String(7 + i) : r.verdict === 'CANNOT_DETERMINE' || r.verdict === 'PROCEEDED_UNAPPROVED' ? String(7 + i) : '';
    r.approverDecisions = ghost ? `step ${r.stepId} approved: ${LEE}=pending@snapshot 2026-11-29T12:06:14.000Z` : approved ? `step ${r.stepId} approved: ${id}=approved` : r.stepId ? `step ${r.stepId} pending: ${LEE}=pending` : '';
    r.approverNames = ghost ? `step ${r.stepId} approved: M. Lee=pending@snapshot 2026-11-29T12:06:14.000Z` : approved ? `step ${r.stepId} approved: ${r.credited}=approved` : r.stepId ? `step ${r.stepId} pending: M. Lee=pending` : '';
    r.disposition = null; r.needsDisposition = EXC.includes(r.verdict);
  });
  return rows.sort((a, b) => SEV[b.verdict] - SEV[a.verdict] || a.key.localeCompare(b.key, 'en', { numeric: true }));
}

// D9/D10 mock of src/page.ts siteFacts: from the fixture rows themselves. Only a clean Person row is the "they agree"
// example; `lead` is the most serious exception on the site (rows are already sorted by severity).
function siteOf(all) {
  const newest = (a, b) => String(b || '').localeCompare(String(a || ''));
  const exc = all.filter((r) => EXC.includes(r.verdict));
  const top = exc[0] || null;
  return {
    total: all.length, ghost: all.filter((r) => r.red).length, exceptions: exc.length,
    lead: top ? { key: top.key, verdict: top.verdict, label: top.label, sentence: top.sentence, requestType: top.requestType } : null,
    waiting: all.filter((r) => r.verdict === 'CANNOT_DETERMINE').slice(0, 5).map((r) => ({ key: r.key, requestType: r.requestType, createdAt: r.createdAt || '' })),
    approved: all.filter((r) => r.verdict === 'PERSON' && r.completedAt).sort((a, b) => newest(a.completedAt, b.completedAt)).slice(0, 3).map((r, i) => ({ key: r.key, credited: r.credited, completedAt: r.completedAt, requestType: r.requestType, mine: false, newest: i === 0 })),
  };
}

// D7 mock of src/period.ts (same rules: UTC days, approval date first, created date as fallback).
function mockPeriod(p) {
  if (!p) return null;
  const DAY = 86_400_000, M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const hum = (t) => { const d = new Date(t); return `${d.getUTCDate()} ${M[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
  if (p.quarter) { const [y, q] = p.quarter.split('-Q').map(Number); const a = Date.UTC(y, (q - 1) * 3, 1), b = Date.UTC(y, q * 3, 1); return { from: iso(a).slice(0, 10), to: iso(b - DAY).slice(0, 10), label: `Q${q} ${y}`, a, b }; }
  const a = Date.parse(p.from + 'T00:00:00Z'), b = Date.parse(p.to + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return { error: 'Both dates are needed, as calendar dates (for example 2026-10-01 and 2026-12-31).' };
  if (a > b) return { error: 'The first date is after the last date.' };
  return { from: p.from, to: p.to, label: `${hum(a)} – ${hum(b)}`, a, b: b + DAY };
}
const rowAt = (r) => Date.parse(r.completedAt || r.createdAt || '');
async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function counts(rows) {
  const c = { total: rows.length, ghost: 0, exceptions: 0, noRecord: 0, byVerdict: {} };
  for (const r of rows) { c.byVerdict[r.verdict] = (c.byVerdict[r.verdict] || 0) + 1; if (r.red) c.ghost++; if (EXC.includes(r.verdict)) c.exceptions++; if (r.verdict === 'NO_APPROVAL_RECORD') c.noRecord++; }
  return c;
}

export function mockApi(q) {
  const view = q.get('view') || 'page';
  const who = q.get('as') || (view === 'panel' ? 'lee' : 'admin');
  const accountId = who === 'admin' ? ADMIN : who === 'lee' ? LEE : who === 'viewer' ? VIEWER : who === 'manager' ? MANAGER : '712020:00000000-0000-4000-8000-000000000999';
  const admin = who === 'admin';
  const state = q.get('state') || '';
  let rows = ['empty', 'noscan', 'scanfailed', 'scanning', 'nosetup', 'notypes'].includes(state) ? [] : makeRows(q);
  const canDispose = admin || who === 'manager';
  const disps = {};
  if (q.get('disp') === '1') disps['ENGS-71'] = { value: 'control_documented', label: DISP.control_documented, reason: 'CAB minute 3 Nov, item 4', by: 'Dana R.', byAccountId: MANAGER, byIsCredited: false, at: iso(NOW - 12 * 60_000), changes: 0 };
  const ghostRow = rows.find((r) => r.key === 'ENGS-71');
  if (state === 'zero') rows = rows.filter((r) => !r.red);
  if (state === 'clean') rows = rows.filter((r) => !EXC.includes(r.verdict));
  const t0 = Date.now(); let pulse = null;
  const answers = {};
  const pre = q.get('answered');
  if (pre) {
    const at = iso(NOW - 29 * 60_000);
    const st = pre === 'yes' ? 'ratified' : pre === 'rule' ? 'rule' : 'disputed';
    const howDone = q.get('how') === '1' && (pre === 'yes' || pre === 'rule');
    answers['ENGS-71'] = { answer: pre === 'partial' ? 'no' : pre, status: st, by: 'M. Lee', at, note: pre === 'rule' ? 'The CAB rule approves this request type under my name.' : '', exceptionKey: pre === 'no' && !q.get('noexc') ? 'EXC-3' : null, exceptionState: pre !== 'no' && pre !== 'partial' ? 'none' : pre === 'no' && !q.get('noexc') ? 'open' : pre === 'no' ? 'not_configured' : 'pending', commentWritten: pre !== 'partial', complete: pre !== 'partial' && !(pre === 'no' && q.get('noexc')),
      how: howDone ? { choice: 'meeting', label: HOW.meeting, text: 'CAB minutes 3 Nov, item 4', at: iso(NOW - 28 * 60_000), commentWritten: true } : null, howOpen: (pre === 'yes' || pre === 'rule') && !howDone };
  }
  const withAnswers = () => rows.map((r) => ({ ...r, answer: answers[r.key] || null, disposition: disps[r.key] || null, needsDisposition: EXC.includes(r.verdict) && !disps[r.key] }));
  let rulesLoaded = (q.get('rules') || 'some') !== 'off';
  let settings = {
    ok: true, failure: null, periodDays: 90, usingDefault: true,
    requestTypes: [
      { id: '108', name: 'Request a change', projectKey: 'ENGS', serviceDeskId: '3', issueTypeId: '10010', issueTypeName: '[System] Change', systemChange: true, change: true, standard: false },
      { id: '41', name: 'Standard change', projectKey: 'ITO', serviceDeskId: '2', issueTypeId: '10010', issueTypeName: '[System] Change', systemChange: true, change: true, standard: false },
      { id: '42', name: 'Decommission laptop', projectKey: 'ITS', serviceDeskId: '1', issueTypeId: '10010', issueTypeName: '[System] Change', systemChange: true, change: true, standard: false },
      { id: '77', name: 'Change request', projectKey: 'HR', serviceDeskId: '5', issueTypeId: '10012', issueTypeName: 'Change request', systemChange: false, change: false, standard: false },
    ],
    changeRequestTypes: [], standardRequestTypes: [], exception: q.get('noexc') ? null : { projectKey: 'EXC', issueTypeId: '10001', issueTypeName: 'Task' },
    exceptionTypes: [{ id: '10001', name: 'Task', subtask: false }, { id: '10004', name: 'Bug', subtask: false }],
    viewers: [VIEWER], changeManagers: [MANAGER],
  };
  const notAllowed = { allowed: false, sentence: "You're not on this app's viewer list.", action: 'Ask a Jira admin to add your account on the Ghost Approval page.' };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let scanStep = 0;

  const freezes = [];
  const POP = 'Request types whose name reads like a change (change, deploy, release), on a "Change" work type ("[System] Change" or "Change") or on "Service request with approvals": Request a change, Standard change. Changes with no request type on those issue types are kept. 57 other request types\' changes on the same issue types were left out. The scan reads only changes updated in the last 90 days (admin setting).';
  async function pageBody(P, bad, scannedCount, site) {
      if (state === 'error') return { error: true, sentence: 'Something went wrong on our side. Nothing was changed.', action: 'Reload the page; if it repeats, the hourly re-check keeps the results current.' };
      if (state === 'blocked' || who === 'outsider') return notAllowed;
      const c = counts(rows);
      const scanned = !['noscan', 'scanfailed', 'scanning', 'nosetup', 'notypes'].includes(state);
      const shown = withAnswers();
      return {
        allowed: true, admin, canDispose, site,
        // D16: ?unread=1 shows the line for changes the last scan could not read
        unread: q.get('unread') === '1' ? { n: 2, total: c.total, keys: ['ENGS-31', 'ENGS-40'], sentence: `2 of the ${c.total} changes in the population could not be read in the last scan (ENGS-31, ENGS-40). Their rows are shown as last read earlier. A Jira admin can press Scan now (the hourly re-check also retries); a freeze is refused until every change is read.` } : null,
        dispositions: { recorded: shown.filter((r) => r.disposition).length, needed: shown.filter((r) => r.needsDisposition).length },
        countsLine: scanned ? `${c.total} change${c.total === 1 ? '' : 's'} · ${c.ghost} ghost · ${c.noRecord} no approval record` : 'No scan yet.',
        counts: c, rows: shown,
        answered: { ratified: 0, disputed: 0, rule: 0 },
        health: { build: '0.20.0-d20', stamp: { commit: 'fixture', env: 'local', version: 'mock', line: '0.20.0-d20 · fixture · local mock' }, mode: 'trigger snapshot + asApp re-read (scheduled hourly)', lastScan: scanned ? { id: 's1', startedAt: iso(NOW - 49 * 60_000), finishedAt: iso(NOW - 47 * 60_000), total: c.total, counts: c, jql: 'issuetype in (10010) AND updated >= -90d ORDER BY updated DESC, key DESC', truncated: false, order: 'updated-desc', windowDays: 90 } : undefined, trigger: { events: 9, snapshots: 2 } },
        scan: state === 'failure' ? { phase: 'failed', done: 0, total: 0, failure: "The app can't list the service spaces, so the population of changes is unknown." }
          : state === 'scanfailed' ? { phase: 'failed', done: 0, total: 0, failure: 'Not measured this time: Jira did not return the population. The schedule retries.', setup: null }
          : state === 'nosetup' || state === 'notypes' ? { phase: 'failed', done: 0, total: 0, setup: state === 'nosetup' ? 'no_approvals_field' : 'no_change_types', failure: state === 'nosetup' ? 'No service space with an approval step yet: this site has no Approvals field, so there is no approval record to read.' : 'No request type on this site reads like a change (change, deploy, release). 2 request types on issue type "Change": "Upgrade a server", "Add capacity". Tick them in Settings if they are changes.' }
          : state === 'scanning' ? { phase: 'classify', done: 212, total: 580, failure: null }
          : scanned ? { phase: 'done', done: c.total, total: c.total, failure: null } : null,
        schedule: scanned ? { runs: 3, lastStartAt: iso(NOW - 47 * 60_000), recent: [] } : null,
        live: pulse,
        mcpCalls: admin ? [{ at: iso(NOW - 20 * 60_000), key: 'ENGS-71', outcome: 'GHOST' }] : [],
        config: { periodDays: 90 }, viewers: admin ? [VIEWER] : [],
        period: P ? { from: P.from, to: P.to, label: P.label, basis: 'Period by the date the approval step was decided (UTC). Changes with no decided approval step are placed by their created date.', scanned: scannedCount, undated: 0, byCreated: rows.filter((r) => !r.completedAt).length } : null,
        periodError: bad, population: POP,
        truncated: q.get('truncated') === '1' ? { at: 2000, complete: false, sentence: 'Incomplete: the scan read only changes updated since 2026-11-20 (it stopped at 2000 changes, newest-updated first), so this period may be missing changes.' } : null,
        coverage: { complete: true, sentence: 'Complete: the scan read every change of the population updated in the last 90 days (admin setting).' },
        frozen: { kept: freezes.length, max: 20, freezes: freezes.map((f) => ({ id: f.meta.id, frozenAt: f.meta.frozenAt, period: f.meta.period, count: f.meta.count, fingerprint: f.meta.fingerprint })), latest: freezes[0] ? { id: freezes[0].meta.id, period: freezes[0].meta.period, count: freezes[0].meta.count, fingerprint: freezes[0].meta.fingerprint, frozenAt: freezes[0].meta.frozenAt, complete: true, periodClosed: !!freezes[0].meta.periodClosed, changed: q.get('changed') === '1' ? 1 : 0, items: q.get('changed') === '1' ? [{ key: 'ENGS-71', kind: 'changed', changes: [{ field: 'verdict', from: 'GHOST', to: 'PERSON' }] }] : [] } : null },
      };
    }

  const resolvers = {
    async getPage(payload) {
      const per = mockPeriod(payload && payload.period);
      const bad = per && per.error ? per.error : null;
      const P = per && !per.error ? per : null;
      const all = rows;
      const inP = P ? all.filter((r) => { const t = rowAt(r); return t >= P.a && t < P.b; }) : all;
      const savedRows = rows; rows = inP;
      try { return await pageBody(P, bad, all.length, siteOf(all)); } finally { rows = savedRows; }
    },
    async freeze({ period }) {
      const P = mockPeriod(period);
      if (P && P.error) return { ok: false, sentence: P.error };
      // D11: ?stale=1 = the last scan is older than changes on the site and there are too many to re-read at the freeze.
      if (q.get('stale') === '1') return { ok: false, sentence: 'Scan now first: 23 changes were created or updated after the last scan (finished 2026-12-01 12:33 UTC), for example CHG-1. A freeze now would miss them or hold their old rows, so nothing was frozen.', action: 'A Jira admin presses "Scan now" on this page (the hourly re-check also catches up), then freeze again.' };
      const inP = (P ? rows.filter((r) => { const t = rowAt(r); return t >= P.a && t < P.b; }) : rows).slice().sort((a, b) => a.key < b.key ? -1 : 1);
      const fr = inP.map((r) => { const x = disps[r.key]; const a = answers[r.key]; return { key: r.key, verdict: r.verdict, credited: r.credited, recordedVote: r.recordedVote, completedDate: r.completedAt || '', requestType: r.requestType, created: r.createdAt || '', periodBasis: r.completedAt ? 'approval' : 'created', sentence: r.sentence,
        answer: a ? (a.status === 'ratified' ? 'confirmed (self-attested)' : a.status) : '', exceptionKey: a && a.exceptionKey ? a.exceptionKey : '', howApproved: a && a.how ? `${a.how.label}${a.how.text ? ': ' + a.how.text : ''}` : '',
        creditedAccountId: r.creditedAccountId, approverDecisions: r.approverDecisions, approverNames: r.approverNames, transitionId: r.transitionId, stepId: r.stepId,
        disposition: x ? x.label.toLowerCase() : '', dispositionReason: x ? x.reason : '', dispositionBy: x ? x.by : '', dispositionByAccountId: x ? x.byAccountId : '', dispositionAt: x ? x.at : '' }; });
      const jql = 'issuetype in (10010) AND (cf[10010] in ("Request a change", "Standard change") OR cf[10010] is EMPTY)' + (P ? ` AND updated >= "${iso(P.a - 86_400_000).slice(0, 10)}" AND created < "${iso(P.b + 86_400_000).slice(0, 10)}"` : '') + ' ORDER BY key ASC';
      const frozenAt = iso(Date.now());
      const closed = !!P && Date.now() >= P.b; // D13 (v4): was the period over at the freeze?
      const rowsRead = { read: rows.length, total: rows.length }; // D16 (v5): every change of the fixture population was read
      const headerLine = JSON.stringify(['ghost-approval-freeze-v5', P ? P.from : '', P ? P.to : '', jql, '108,109', String(fr.length), 'false', 'true', String(closed), `${rowsRead.read} of ${rowsRead.total}`, accountId, frozenAt]);
      const fp = await sha256([headerLine, ...fr.map((r) => JSON.stringify([r.key, r.verdict, r.credited, r.creditedAccountId, r.recordedVote, r.completedDate, r.approverDecisions, r.transitionId, r.stepId, r.disposition, r.dispositionReason, r.dispositionByAccountId, r.dispositionAt]))].join('\n'));
      const status = closed ? `Complete as of ${frozenAt}; period closed` : P ? `Complete as of ${frozenAt}; period still open (its last day is ${P.to}, UTC), so changes approved or created after this freeze are not in it` : `Complete as of ${frozenAt}; all dates has no last day, so changes approved or created after this freeze are not in it`;
      const detail = 'The scan read every change of the population updated in the last 90 days (admin setting). Checked at the freeze: no change was created or updated after the last scan.';
      const m = { fpVersion: 'ghost-approval-freeze-v5', rowsRead, headerLine, frozenByName: NAMES[accountId] || '', requestTypeIds: ['108', '109'], complete: true, periodClosed: closed, coverage: `${status}: ${detail}`, completeness: { closed, status, words: detail, text: `${status}: ${detail}` }, scanJql: 'issuetype in (10010) AND updated >= -90d ORDER BY updated DESC, key DESC',
        id: `f${Date.now()}`, frozenAt, frozenBy: accountId, build: '0.16.0-d16', period: P ? { from: P.from, to: P.to, label: P.label } : null, basis: 'Period by the date the approval step was decided (UTC). Changes with no decided approval step are placed by their created date.', jql, population: POP, scanId: 's1', scanStartedAt: iso(NOW - 49 * 60_000), scanFinishedAt: iso(NOW - 47 * 60_000), count: fr.length, truncated: false, maxIssues: 2000, outsidePeriod: rows.length - fr.length, undated: 0, withheldProjects: 0, projects: [...new Set(fr.map((r) => r.key.split('-')[0]))].sort(), fingerprint: fp, method: 'DEV FIXTURE: see the real method in src/period.ts (FINGERPRINT_METHOD).', chunks: 1 };
      freezes.unshift({ meta: m, rows: fr });
      return { ok: true, freeze: m, sentence: `Frozen: ${m.count} changes${m.period ? ` in ${m.period.label}` : ''}. ${status}. Fingerprint ${fp.slice(0, 12)}…` };
    },
    async getFreeze({ id }) {
      const f = freezes.find((x) => x.meta.id === id);
      if (!f) return { ok: false, sentence: 'That frozen population was not found.' };
      const changed = q.get('changed') === '1' ? [{ key: 'ENGS-71', kind: 'changed', changes: [{ field: 'verdict', from: 'GHOST', to: 'PERSON' }] }] : [];
      return { ok: true, freeze: f.meta, rows: f.rows, completeness: f.meta.completeness, rowsRead: f.meta.rowsRead ? `${f.meta.rowsRead.read} of ${f.meta.rowsRead.total} changes of the scanned population (all periods) had a row read in or after the last finished scan; a freeze is refused while any is unread (in the fingerprinted header line)` : '', sinceFreeze: { scanId: 's2', changed: changed.length, items: changed }, example: 'DEV FIXTURE: the real worked example is in src/period.ts (WORKED_EXAMPLE).', jqlNote: 'DEV FIXTURE.', columnNotes: ['DEV FIXTURE: the real column notes are in src/period.ts (COLUMN_NOTES).'] };
    },
    async exportFreeze({ id, format }) {
      if (!id) return { ok: false, sentence: 'Only a frozen population can be downloaded.' };
      const f = freezes.find((x) => x.meta.id === id);
      if (!f) return { ok: false, sentence: 'That frozen population was not found.' };
      if (format === 'json') return { ok: true, filename: 'ghost-approval_mock.json', mime: 'application/json', withheld: 0, content: JSON.stringify({ freeze: f.meta, rows: f.rows }, null, 2) };
      const cell = (v) => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = "'" + x; return /[",\r\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
      const head = [`# Ghost Approval frozen population ${f.meta.id}`, `# fingerprint_sha256: ${f.meta.fingerprint}`, 'key,verdict,credited,recorded_vote,approval_completed'];
      return { ok: true, filename: `ghost-approval_${f.meta.fingerprint.slice(0, 12)}.csv`, mime: 'text/csv', withheld: 0, content: [...head, ...f.rows.map((r) => [r.key, r.verdict, r.credited, r.recordedVote, r.completedDate].map(cell).join(','))].join('\r\n') + '\r\n' };
    },
    async getPulse() {
      if (q.get('live') === '1' && !pulse && Date.now() - t0 > 5000 && ghostRow) {
        rows = [ghostRow, ...rows.filter((r) => r.key !== 'ENGS-71')];
        pulse = { seq: 1, at: iso(Date.now()), key: 'ENGS-71', verdict: 'GHOST', credited: 'M. Lee', admitted: true };
      }
      return { allowed: true, live: pulse };
    },
    async scanNow() {
      if (!admin) return { ...notAllowed, sentence: 'Only a Jira admin can start a scan.', action: 'The hourly re-check runs on its own.' };
      await wait(400); scanStep++;
      if (scanStep < 3) return { scanId: 's2', phase: 'classify', done: scanStep * 200, total: 634, sentence: `Classifying… ${scanStep * 200} of 634.` };
      if (state === 'noscan' || state === 'empty') rows = makeRows(q);
      return { scanId: 's2', phase: 'done', done: 634, total: 634, sentence: 'Scan finished: 634 changes classified.' };
    },
    async getRow({ key }) {
      if (q.get('getrow') === '0') throw new Error('resolver not defined');
      const row = withAnswers().find((r) => r.key === key);
      if (!row) return { ok: false, sentence: 'This change is not in the last scan.', action: 'Run a scan, then open it again.' };
      const ghost = row.verdict === 'GHOST';
      return {
        // D16: ?self=1 = the viewer is the person Jira credits on this row: a sentence instead of the form
        ok: true, row, canDispose: canDispose && q.get('self') !== '1',
        disposeBlocked: q.get('self') === '1' && ghost ? 'A second person must record the disposition of a change Jira credits to you. Ask another Jira admin or a change manager on the list in Settings to record it. Your own account of this approval goes in "Was this you?" on the change.' : null,
        detail: {
          transitionId: '10457', transitionAt: '2026-11-29T12:06:12.000Z', statusFrom: 'Authorize', statusTo: 'Awaiting implementation',
          stepName: 'Change approval', finalDecision: ghost || row.verdict === 'PERSON' ? 'approved' : null, stepCompletedAt: '2026-11-29T12:06:12.000Z',
          approverCount: ghost ? 1 : null, votedCount: ghost ? 0 : null, snapshotAt: ghost ? '2026-11-29T12:06:14.000Z' : null,
          voteSource: ghost ? 'snapshot' : 'asApp', notes: ghost ? ['approval-time snapshot used: group step, asApp re-read lists only decided approvers'] : [],
          raw: { key, verdict: row.verdict, reason: ghost ? 'ghost_vote_pending' : 'x', credited: { accountId: LEE, displayName: 'M. Lee', accountType: 'atlassian' }, recordedVote: 'pending', voteSource: 'snapshot', evidence: { approvalTransitionId: '10457', approvalStepId: '7', approvalsStatus: 200, views: ['asApp', 'snapshot'], requestType: '108', notes: [] } },
        },
      };
    },
    async setDisposition({ key, value, reason }) {
      await wait(300);
      if (!canDispose) return { ok: false, sentence: 'Only a Jira admin or a change manager on the list in Settings can record a disposition.', action: 'Ask a Jira admin to add your account under "Change managers" in Ghost Approval Settings.' };
      if (accountId === LEE) return { ok: false, sentence: 'A second person must record the disposition of a change Jira credits to you.', action: 'Ask another Jira admin or a change manager on the list in Settings to record it. Your own account of this approval goes in "Was this you?" on the change.' };
      if (!DISP[value]) return { ok: false, sentence: 'Choose one of the three dispositions.', action: 'Pick Exception, Control documented, or Standard change (pre-approved).' };
      const text = String(reason || '').trim();
      if (text.length < 3) return { ok: false, sentence: 'A short reason is needed, so the next reader knows why.', action: 'Write one line: for example where the control or the standard-change entry is documented.' };
      const prev = disps[key];
      disps[key] = { value, label: DISP[value], reason: text, by: NAMES[accountId] || '', byAccountId: accountId, byIsCredited: false, at: iso(Date.now()), changes: prev ? prev.changes + 1 : 0 };
      return { ok: true, disposition: disps[key], sentence: `Disposition recorded: ${DISP[value]}.`, action: 'It shows on the row and goes into the next frozen population and its CSV. A population frozen earlier keeps what it held.' };
    },
    async getSettings() { if (!admin) return { ok: false, sentence: 'Only a Jira admin can open Settings.', action: 'Ask a Jira admin to change these settings.' }; await wait(150); return JSON.parse(JSON.stringify({ ...settings, rules: rulesLoaded ? MOCK_RULES_SUMMARY : { loaded: false } })); },
    async loadRules(p) {
      await wait(300);
      if (!admin) return { ok: false, sentence: 'Only a Jira admin can load or remove the Automation rules file.', action: 'Ask a Jira admin to do it in Settings.' };
      rulesLoaded = true;
      const sentence = `Loaded 2026-11-29 14:02 UTC from ${p.fileName}: ${p.total} rules in the file, ${p.approving} with an approve or decline action.`;
      return { ok: true, rules: { ...MOCK_RULES_SUMMARY, fileName: p.fileName, total: p.total, approving: p.approving, sentence, rules: (p.rules || []).map((r) => ({ name: r.name, state: r.state, owner: `account id ${r.owner} (no display name on record)`, actor: `runs as account id ${r.actor} (no display name on record)`, updated: r.updated ? new Date(r.updated).toISOString() : '' })) }, sentence: `${sentence} Ghost rows now list the rules that could have approved as the credited account: candidates, not proof.`, action: '' };
    },
    async clearRules() { await wait(200); rulesLoaded = false; return { ok: true, rules: { loaded: false }, sentence: 'The loaded Automation rules were removed from the app. Rows say “Not measured” for the rule again. Frozen populations keep what they recorded.', action: '' }; },
    async saveSettings(p) {
      await wait(300);
      const errors = [];
      if (p.periodDays !== '' && !/^\d+$/.test(String(p.periodDays))) errors.push({ field: 'periodDays', sentence: 'The period must be a whole number of days between 1 and 3650, or empty for all time.' });
      if ((p.viewers || []).some((v) => !/^[0-9a-f]{24}$|^\d{6}:[0-9a-f-]{36}$/.test(v))) errors.push({ field: 'viewers', sentence: "1 entry is not an Atlassian account id. An id looks like 712020:0e31ef96-…; copy it from the person's profile URL." });
      if (errors.length) return { ok: false, sentence: 'Nothing was saved: fix the fields below.', action: '', errors };
      settings = { ...settings, periodDays: p.periodDays === '' ? null : Number(p.periodDays), changeRequestTypes: p.changeRequestTypes, standardRequestTypes: p.standardRequestTypes, viewers: p.viewers, changeManagers: p.changeManagers || [] };
      return { ok: true, sentence: 'Settings saved. 3 request types count as changes (default: change-like request types on the "[System] Change" or "Change" issue type); exceptions go to EXC as Task; 1 viewer. The next scan uses them.', action: '', errors: [] };
    },
    async getPanel() {
      const key = q.get('key') || 'ENGS-71';
      const row = withAnswers().find((r) => r.key === key);
      const credited = key === 'ENGS-71' && who === 'lee';
      const allowed = admin || who === 'viewer';
      if (!allowed && !credited) return { show: false, sentence: 'Ghost Approval results are shown to the people on its viewer list.' };
      if (!row) return { show: true, sentence: 'Not scanned yet. The hourly re-check will classify this change if it is in the population.' };
      return {
        show: true, row,
        wasThisYou: credited && row.red ? {
          question: 'Jira credits you with this approval, but your own vote is not recorded as approved. Was this you?',
          options: [{ value: 'yes', label: 'Yes, this was me' }, { value: 'no', label: 'No, this was not me' }, { value: 'rule', label: 'I set up this rule' }],
          answered: answers[key] || null,
          how: answers[key] && answers[key].howOpen ? { question: 'How did you approve?', options: Object.keys(HOW).map((k) => ({ value: k, label: HOW[k] })), max: 300 } : null,
        } : null,
        nextStep: row.red && answers[key] && answers[key].answer !== 'no' && !disps[key] ? NEXT : null,
      };
    },
    async answer({ answer, note }) {
      await wait(500);
      const key = q.get('key') || 'ENGS-71';
      const prev = answers[key];
      if (prev && prev.answer !== answer) return { ok: false, sentence: `You already answered "${prev.answer}". That answer is on the record.`, action: 'If it was wrong, add a comment on this change explaining why.', answer: prev };
      const noexc = !!q.get('noexc');
      const a = { answer, status: answer === 'yes' ? 'ratified' : answer === 'rule' ? 'rule' : 'disputed', by: 'M. Lee', at: iso(Date.now()), note: note || '', exceptionKey: answer === 'no' && !noexc ? 'EXC-4' : null, exceptionState: answer !== 'no' ? 'none' : noexc ? 'not_configured' : 'open', commentWritten: true, complete: !(answer === 'no' && noexc), how: null, howOpen: answer !== 'no' };
      answers[key] = a;
      if (answer === 'no' && noexc) return { ok: true, answer: a, sentence: 'Your answer is recorded and written to the change as an internal comment. No exception item was opened, because this site has no exception project set in Ghost Approval.', action: 'A Jira admin sets it in Apps → Ghost Approval → Settings → "Exception project". Then press "Open the exception item" here; your answer stays as it is.' };
      return answer === 'no' ? { ok: true, answer: a, sentence: 'Recorded. Exception item EXC-4 is open and linked; an internal comment records your answer.', action: '' }
        : { ok: true, answer: a, sentence: 'Recorded. An internal comment on this change records your answer and its time. It is your own statement, not approval evidence, so the change still reads as not attributable.', action: `One more question below: "How did you approve?" ${NEXT}` };
    },
    async answerHow({ choice, text }) {
      await wait(400);
      const key = q.get('key') || 'ENGS-71';
      const a = answers[key];
      if (!a) return { ok: false, sentence: 'Answer "Was this you?" first.', action: 'Pick Yes, No, or "I set up this rule".' };
      if (!HOW[choice]) return { ok: false, sentence: 'Choose one of the answers.', action: 'Pick how you approved, then send.', answer: a };
      if (choice === 'other' && !String(text || '').trim()) return { ok: false, sentence: 'Say in a few words how you approved.', action: 'Write one line, then send.', answer: a };
      a.how = { choice, label: HOW[choice], text: String(text || '').trim(), at: iso(Date.now()), commentWritten: true }; a.howOpen = false;
      return { ok: true, answer: a, sentence: 'Recorded as your own statement (self-attested), and added to this change as an internal comment. It is not approval evidence.', action: NEXT };
    },
  };

  return {
    live: false,
    async invoke(name, payload) {
      const fn = resolvers[name];
      if (!fn) throw new Error(`no resolver ${name}`);
      await wait(60);
      return fn(payload || {});
    },
    view: {
      async getContext() {
        return view === 'panel'
          ? { accountId, moduleKey: 'ghost-approval-panel', extension: { type: 'jira:issuePanel', issue: { key: q.get('key') || 'ENGS-71' } } }
          : { accountId, moduleKey: 'ghost-approval-page', extension: { type: 'jira:globalPage' } };
      },
      theme: { async enable() {
        const t = q.get('theme');
        document.documentElement.setAttribute('data-color-mode', t === 'dark' || t === 'light' ? t : (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
      } },
    },
    router: { async open(url) { console.log('router.open', url); } },
  };
}
