// DEV ONLY. Fixture backend with the same resolver names and response shapes as app/forge/src (page.ts, loop.ts,
// settings.ts). Counts mirror the dev site's 12:13Z scan (D3): 634 changes · 1 ghost · 584 no approval record ·
// 48 person · 1 cannot determine. People here are fictional (F). Query switches:
//   view=page|panel  key=ENGS-71  as=admin|lee|viewer|outsider  state=empty|noscan|blocked|failure|notmeasured|error
//   state=zero (no ghost: the "Reproduce it here" card)  live=1 (a ghost lands 5 s after load, as the trigger would)
//   answered=yes|no|rule|partial  noexc=1 (no exception project)  vote=absent (asApp group-step form)  getrow=0 (no getRow)
const NOW = Date.parse('2026-11-29T15:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const ADMIN = '712020:0e31ef96-0000-4000-8000-00000000ad01';
const LEE = '712020:5a7c1d22-0000-4000-8000-0000000001ee';
const VIEWER = '712020:9b2e44a0-0000-4000-8000-0000000000a1';

const LABEL = { GHOST: 'Approval not attributable (ghost)', GHOST_NO_SNAPSHOT: 'Approval not attributable (ghost, no snapshot)', CANNOT_DETERMINE: 'Cannot determine', NOT_MEASURED: 'Not measured', AUTOMATION_APP: 'Automation (app)', NO_APPROVAL_RECORD: 'No approval record', STANDARD: 'Standard', PERSON: 'Person' };
const SEV = { GHOST: 7, GHOST_NO_SNAPSHOT: 6, CANNOT_DETERMINE: 5, NOT_MEASURED: 4, AUTOMATION_APP: 3, NO_APPROVAL_RECORD: 2, STANDARD: 1, PERSON: 0 };
const PEOPLE = ['Dana R.', 'Sam K.', 'Priya N.', 'Jo T.', 'Alex M.', 'Chris B.'];

function makeRows(q) {
  const rows = [];
  const scannedAt = iso(NOW - 47 * 60_000);
  const absent = q.get('vote') === 'absent';
  rows.push({
    key: 'ENGS-71', verdict: 'GHOST', label: LABEL.GHOST, red: true, credited: 'M. Lee',
    recordedVote: absent ? 'no vote recorded' : 'pending (approval-time snapshot)',
    sentence: absent ? 'Jira credits M. Lee with the approval. No vote from M. Lee is recorded.' : "Jira credits M. Lee with the approval. M. Lee's own vote is still pending.",
    action: 'Ask M. Lee "Was this you?" from the change panel. Until then, treat this approval as unverified.',
    requestType: 'Request a change', scannedAt, answer: null,
  });
  rows.push({ key: 'ITO-9618', verdict: 'CANNOT_DETERMINE', label: 'Cannot determine', red: false, credited: '—', recordedVote: '—', sentence: 'The approval step is still pending, so there is no approval to attribute yet.', action: 'The hourly re-check will classify it once the step is decided.', requestType: 'Request a change', scannedAt, answer: null });
  if (q.get('state') === 'notmeasured') rows.push({ key: 'SECOPS-171', verdict: 'NOT_MEASURED', label: 'Not measured', red: false, credited: 'Dana R.', recordedVote: '—', sentence: "The app can't read approvals in this project.", action: "Ask a Jira admin to re-approve the app's access.", requestType: 'Request a change', scannedAt, answer: null });
  for (let i = 0; i < 48; i++) {
    const p = i === 0 ? 'Dana R.' : PEOPLE[i % PEOPLE.length];
    rows.push({ key: i === 0 ? 'ENGS-70' : `ENGS-${12 + i}`, verdict: 'PERSON', label: 'Person', red: false, credited: p, recordedVote: 'approved', sentence: `Jira credits ${p} with the approval, and ${p}'s own approved vote is recorded. An agent acting on ${p}'s account would look the same.`, action: 'No action needed.', requestType: 'Request a change', scannedAt, answer: null });
  }
  const proj = ['ITS', 'ITO', 'HR', 'FAC'];
  for (let i = 0; i < 584; i++) {
    const kind = i % 3 === 0;
    rows.push({ key: `${proj[i % 4]}-${6000 + i}`, verdict: 'NO_APPROVAL_RECORD', label: 'No approval record', red: false, credited: kind ? '—' : 'Automation for Jira (app)', recordedVote: '—', sentence: kind ? 'Not a service request: no approval record exists.' : 'No approval step on this request.', action: kind ? 'If this change needs approval, raise it through a request type that has an approval step.' : 'If this change type needs approval, add an approval step to its workflow, or mark its request type as a standard change.', requestType: kind ? '—' : ['Decommission laptop', 'Onboard a new hire', 'Request a change'][i % 3], scannedAt, answer: null });
  }
  return rows.sort((a, b) => SEV[b.verdict] - SEV[a.verdict] || a.key.localeCompare(b.key, 'en', { numeric: true }));
}

function counts(rows) {
  const c = { total: rows.length, ghost: 0, noRecord: 0, byVerdict: {} };
  for (const r of rows) { c.byVerdict[r.verdict] = (c.byVerdict[r.verdict] || 0) + 1; if (r.red) c.ghost++; if (r.verdict === 'NO_APPROVAL_RECORD') c.noRecord++; }
  return c;
}

export function mockApi(q) {
  const view = q.get('view') || 'page';
  const who = q.get('as') || (view === 'panel' ? 'lee' : 'admin');
  const accountId = who === 'admin' ? ADMIN : who === 'lee' ? LEE : who === 'viewer' ? VIEWER : '712020:00000000-0000-4000-8000-000000000999';
  const admin = who === 'admin';
  const state = q.get('state') || '';
  let rows = state === 'empty' || state === 'noscan' ? [] : makeRows(q);
  const ghostRow = rows.find((r) => r.key === 'ENGS-71');
  if (state === 'zero') rows = rows.filter((r) => !r.red);
  const t0 = Date.now(); let pulse = null;
  const answers = {};
  const pre = q.get('answered');
  if (pre) {
    const at = iso(NOW - 29 * 60_000);
    const st = pre === 'yes' ? 'ratified' : pre === 'rule' ? 'rule' : 'disputed';
    answers['ENGS-71'] = { answer: pre === 'partial' ? 'no' : pre, status: st, by: 'M. Lee', at, note: pre === 'rule' ? 'The CAB rule approves this request type under my name.' : '', exceptionKey: pre === 'no' && !q.get('noexc') ? 'EXC-3' : null, commentWritten: pre !== 'partial', complete: pre !== 'partial' && !(pre === 'no' && q.get('noexc')) };
  }
  const withAnswers = () => rows.map((r) => ({ ...r, answer: answers[r.key] || null }));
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
    viewers: [VIEWER],
  };
  const notAllowed = { allowed: false, sentence: "You're not on this app's viewer list.", action: 'Ask a Jira admin to add your account on the Ghost Approval page.' };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let scanStep = 0;

  const resolvers = {
    async getPage() {
      if (state === 'error') return { error: true, sentence: 'Something went wrong on our side. Nothing was changed.', action: 'Reload the page; if it repeats, the hourly re-check keeps the results current.' };
      if (state === 'blocked' || who === 'outsider') return notAllowed;
      const c = counts(rows);
      const scanned = state !== 'noscan';
      return {
        allowed: true, admin,
        countsLine: scanned ? `${c.total} change${c.total === 1 ? '' : 's'} · ${c.ghost} ghost · ${c.noRecord} no approval record` : 'No scan yet.',
        counts: c, rows: withAnswers(),
        answered: { ratified: 0, disputed: 0, rule: 0 },
        health: { build: '0.6.0-d6', mode: 'trigger snapshot + asApp re-read (scheduled hourly)', lastScan: scanned ? { id: 's1', startedAt: iso(NOW - 49 * 60_000), finishedAt: iso(NOW - 47 * 60_000), total: c.total, counts: c, jql: 'issuetype in (10010) ORDER BY created DESC', truncated: false } : undefined, trigger: { events: 9, snapshots: 2 } },
        scan: state === 'failure' ? { phase: 'failed', done: 0, total: 0, failure: "The app can't list the service spaces, so the population of changes is unknown." } : scanned ? { phase: 'done', done: c.total, total: c.total, failure: null } : null,
        schedule: scanned ? { runs: 3, lastStartAt: iso(NOW - 47 * 60_000), recent: [] } : null,
        live: pulse,
        mcpCalls: admin ? [{ at: iso(NOW - 20 * 60_000), key: 'ENGS-71', outcome: 'GHOST' }] : [],
        config: { periodDays: 90 }, viewers: admin ? [VIEWER] : [],
      };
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
        ok: true, row,
        detail: {
          transitionId: '10457', transitionAt: '2026-11-29T12:06:12.000Z', statusFrom: 'Authorize', statusTo: 'Awaiting implementation',
          stepName: 'Change approval', finalDecision: ghost || row.verdict === 'PERSON' ? 'approved' : null, stepCompletedAt: '2026-11-29T12:06:12.000Z',
          approverCount: ghost ? 1 : null, votedCount: ghost ? 0 : null, snapshotAt: ghost ? '2026-11-29T12:06:14.000Z' : null,
          voteSource: ghost ? 'snapshot' : 'asApp', notes: ghost ? ['approval-time snapshot used: group step, asApp re-read lists only decided approvers'] : [],
          raw: { key, verdict: row.verdict, reason: ghost ? 'ghost_vote_pending' : 'x', credited: { accountId: LEE, displayName: 'M. Lee', accountType: 'atlassian' }, recordedVote: 'pending', voteSource: 'snapshot', evidence: { approvalTransitionId: '10457', approvalStepId: '7', approvalsStatus: 200, views: ['asApp', 'snapshot'], requestType: '108', notes: [] } },
        },
      };
    },
    async getSettings() { if (!admin) return { ok: false, sentence: 'Only a Jira admin can open Settings.', action: 'Ask a Jira admin to change these settings.' }; await wait(150); return JSON.parse(JSON.stringify(settings)); },
    async saveSettings(p) {
      await wait(300);
      const errors = [];
      if (p.periodDays !== '' && !/^\d+$/.test(String(p.periodDays))) errors.push({ field: 'periodDays', sentence: 'The period must be a whole number of days between 1 and 3650, or empty for all time.' });
      if ((p.viewers || []).some((v) => !/^[0-9a-f]{24}$|^\d{6}:[0-9a-f-]{36}$/.test(v))) errors.push({ field: 'viewers', sentence: "1 entry is not an Atlassian account id. An id looks like 712020:0e31ef96-…; copy it from the person's profile URL." });
      if (errors.length) return { ok: false, sentence: 'Nothing was saved: fix the fields below.', action: '', errors };
      settings = { ...settings, periodDays: p.periodDays === '' ? null : Number(p.periodDays), changeRequestTypes: p.changeRequestTypes, standardRequestTypes: p.standardRequestTypes, viewers: p.viewers };
      return { ok: true, sentence: 'Settings saved. 3 request types count as changes (default: every request type on "[System] Change"); exceptions go to EXC as Task; 1 viewer. The next scan uses them.', action: '', errors: [] };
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
        } : null,
      };
    },
    async answer({ answer, note }) {
      await wait(500);
      const key = q.get('key') || 'ENGS-71';
      const prev = answers[key];
      if (prev && prev.answer !== answer) return { ok: false, sentence: `You already answered "${prev.answer}". That answer is on the record.`, action: 'If it was wrong, add a comment on this change explaining why.', answer: prev };
      const noexc = !!q.get('noexc');
      const a = { answer, status: answer === 'yes' ? 'ratified' : answer === 'rule' ? 'rule' : 'disputed', by: 'M. Lee', at: iso(Date.now()), note: note || '', exceptionKey: answer === 'no' && !noexc ? 'EXC-4' : null, commentWritten: true, complete: !(answer === 'no' && noexc) };
      answers[key] = a;
      if (answer === 'no' && noexc) return { ok: true, answer: a, sentence: 'Your answer is recorded and written to the change as an internal comment. No exception project is set, so no exception item was opened.', action: 'Ask a Jira admin to choose an exception project in Ghost Approval Settings, then send the answer again.' };
      return { ok: true, answer: a, sentence: answer === 'no' ? 'Recorded. Exception item EXC-4 is open and linked; an internal comment records your answer.' : 'Recorded. An internal comment on this change records your answer and its time.', action: '' };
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
