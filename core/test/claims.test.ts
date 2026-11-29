// Claims C1–C8 (PLAN §7, amended §9) against the 45 real records in app/fixtures. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, classifyRecords, prepareInput, ERROR_TABLE, REASON_COPY, errorRowFor, checkMcpRequest } from '../src/index.ts';
import type { Row, VerdictClass } from '../src/types.ts';
import { loadFixtures, rawFor, expectedVerdicts, type Fixture } from './fixtures.ts';

const FX = loadFixtures();
const by = (c: Fixture['expectedClass']) => FX.filter((f) => f.expectedClass === c);
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

test('dataset: 45 real records, 11 ghost / 22 hand / 7 app / 5 no-record', () => {
  assert.equal(FX.length, 45);
  assert.deepEqual([by('ghost').length, by('hand').length, by('app').length, by('no-record').length], [11, 22, 7, 5]);
});

test('confusion table: fixture ground truth vs verdict = 45/45', () => {
  const verdicts: VerdictClass[] = ['PERSON', 'AUTOMATION_APP', 'GHOST', 'GHOST_NO_SNAPSHOT', 'NO_APPROVAL_RECORD', 'CANNOT_DETERMINE', 'NOT_MEASURED', 'STANDARD'];
  const classes = ['ghost', 'hand', 'app', 'no-record'] as const;
  const m = new Map<string, number>();
  let ok = 0;
  const wrong: string[] = [];
  for (const fx of FX) {
    const r = classifyRecords(rawFor(fx));
    m.set(`${fx.expectedClass}|${r.verdict}`, (m.get(`${fx.expectedClass}|${r.verdict}`) ?? 0) + 1);
    if (expectedVerdicts[fx.expectedClass].includes(r.verdict)) ok++; else wrong.push(`${fx.key}: ${fx.expectedClass} → ${r.verdict} (${r.reason})`);
  }
  const used = verdicts.filter((v) => classes.some((c) => m.has(`${c}|${v}`)));
  const lines = [`| ground truth \\ verdict | ${used.join(' | ')} |`, `|---|${used.map(() => '---:').join('|')}|`];
  for (const c of classes) lines.push(`| ${c} (${by(c).length}) | ${used.map((v) => m.get(`${c}|${v}`) ?? 0).join(' | ')} |`);
  console.log(`\nCONFUSION (variant app-realistic): ${ok}/${FX.length}\n${lines.join('\n')}\n`);
  assert.deepEqual(wrong, []);
  assert.equal(ok, 45);
});

test('C1: ghost when the credited person\'s vote is not approved and the step is approved (11/11)', () => {
  const ghosts = by('ghost');
  let n = 0;
  for (const fx of ghosts) {
    const r = classifyRecords(rawFor(fx));
    assert.equal(r.verdict, 'GHOST', fx.key);
    assert.equal(r.credited?.displayName, 'Roman P.');
    assert.equal(r.credited?.accountType, 'atlassian');
    assert.equal(r.recordedVote, 'pending', fx.key);
    assert.equal(r.sentence, "Jira credits Roman P. with the approval. Roman P.'s own vote is still pending.");
    assert.match(r.action, /Was this you\?/);
    n++;
  }
  assert.equal(n, 11);
});

test('C1 / §9.2: asApp re-read of a group step without snapshot → GHOST_NO_SNAPSHOT, copy "No vote … is recorded" (2/2)', () => {
  const d1 = by('ghost').filter((f) => f.asAppView);
  assert.equal(d1.length, 2);
  for (const fx of d1) {
    const r = classifyRecords(rawFor(fx, 'asApp-only'));
    assert.equal(r.verdict, 'GHOST_NO_SNAPSHOT', fx.key);
    assert.equal(r.recordedVote, 'absent');
    assert.equal(r.voteSource, 'asApp');
    assert.match(r.sentence, /^Jira credits Roman P\. with the approval\. No vote from Roman P\. is recorded on this read\. .*\(2 of 2\)/);
    assert.doesNotMatch(r.sentence, /would show/, 'D6 (hound B2): no certainty claim on n = 2');
    assert.doesNotMatch(r.sentence, /pending/);
  }
});

test('C1 / §9.1: asApp re-read + trigger snapshot → GHOST with "still pending" read from the snapshot (2/2)', () => {
  for (const fx of by('ghost').filter((f) => f.asAppView)) {
    const r = classifyRecords(rawFor(fx, 'app-realistic'));
    assert.equal(r.verdict, 'GHOST');
    assert.equal(r.voteSource, 'snapshot');
    assert.match(r.sentence, /own vote is still pending\.$/);
  }
});

test('C2: does NOT call a hand approval a ghost (22/22, every variant)', () => {
  let n = 0;
  for (const fx of by('hand')) {
    for (const v of ['app-realistic', 'admin', 'asApp-only'] as const) {
      if (v === 'asApp-only' && !fx.asAppView) continue;
      const r = classifyRecords(rawFor(fx, v));
      assert.equal(r.verdict, 'PERSON', `${fx.key} ${v}`);
      assert.equal(r.recordedVote, 'approved');
      // D6 (hound B3): PERSON copy says an agent on the person's account would look the same.
      assert.match(r.sentence, /own approved vote is recorded\. An agent acting on Roman P\.'s account would look the same\.$/);
    }
    n++;
  }
  assert.equal(n, 22);
});

test('C3: does NOT call an app author a ghost (7/7); credited is Automation for Jira, accountType app', () => {
  let n = 0;
  for (const fx of by('app')) {
    for (const v of ['app-realistic', 'admin'] as const) {
      const r = classifyRecords(rawFor(fx, v));
      assert.equal(r.verdict, 'AUTOMATION_APP', `${fx.key} ${v}`);
      assert.equal(r.credited?.accountType, 'app');
      assert.equal(r.credited?.displayName, 'Automation for Jira');
    }
    n++;
  }
  assert.equal(n, 7);
});

test('C4: missing approvals data → NOT_MEASURED, never PERSON (45/45); missing changelog → NOT_MEASURED (40/40 with an approved step)', () => {
  let a = 0, c = 0;
  for (const fx of FX) {
    const raw = rawFor(fx);
    delete raw.approvals;
    const r = classifyRecords(raw);
    assert.equal(r.verdict, 'NOT_MEASURED', fx.key);
    assert.equal(r.reason, 'approvals_not_read');
    a++;
    if (fx.expectedClass !== 'no-record') {
      const raw2 = rawFor(fx);
      delete raw2.changelog;
      const r2 = classifyRecords(raw2);
      assert.equal(r2.verdict, 'NOT_MEASURED', fx.key);
      assert.equal(r2.reason, 'changelog_not_read');
      c++;
    }
  }
  assert.deepEqual([a, c], [45, 40]);
  for (const status of [0, 401, 403, 404, 429, 500, 503, 418]) {
    const r = classify({ key: 'ENGS-1', approvals: { kind: 'error', status } });
    assert.equal(r.verdict, 'NOT_MEASURED', String(status));
  }
});

test('C4: no-record fixtures → NO_APPROVAL_RECORD with the right kind (3 not_service_request, 2 no_approval_step)', () => {
  const kinds = by('no-record').map((fx) => classifyRecords(rawFor(fx)).noRecordKind).sort();
  assert.deepEqual(kinds, ['no_approval_step', 'no_approval_step', 'not_service_request', 'not_service_request', 'not_service_request']);
  const r = classifyRecords(rawFor(FX.find((f) => f.key === 'ITO-9641')!));
  assert.equal(r.sentence, 'No approval step on this request.');
  const r2 = classifyRecords(rawFor(FX.find((f) => f.key === 'ENGS-68')!));
  assert.equal(r2.sentence, 'Not a service request: no approval record exists.');
});

test('C5: fewer votes than required, or an unknown condition → CANNOT_DETERMINE (22/22 hand); ghosts stay GHOST (11/11)', () => {
  for (const fx of by('hand')) {
    const two = classifyRecords({ ...rawFor(fx), requiredVotes: 2 });
    assert.equal(two.verdict, 'CANNOT_DETERMINE', fx.key);
    assert.equal(two.reason, 'required_votes_unmet');
    assert.equal(two.sentence, 'Jira shows this step approved with 1 of 2 required votes recorded.');
    assert.equal(classifyRecords({ ...rawFor(fx), requiredVotes: 'unknown-condition' }).reason, 'required_votes_unknown');
    assert.equal(classifyRecords({ ...rawFor(fx), requiredVotes: 1 }).verdict, 'PERSON');
  }
  for (const fx of by('ghost')) assert.equal(classifyRecords({ ...rawFor(fx), requiredVotes: 2 }).verdict, 'GHOST');
});

test('C6: does NOT trust the trigger alone; the re-read wins', () => {
  const ghostEv = FX.find((f) => f.key === 'ENGS-56')!.event!;   // snapshot: Roman pending
  // (a) snapshot says pending, re-read says approved → PERSON (14 hand fixtures with an admin read + transplanted snapshot)
  let n = 0;
  for (const fx of by('hand')) {
    const raw = rawFor(fx, 'admin');
    const input = prepareInput({ ...raw, event: ghostEv });
    const t = Object.values(input.transitions!)[0]!;
    input.snapshot!.changelogId = t.changelogId;   // pretend the snapshot was taken on this transition
    const stepId = Object.keys(input.transitions!)[0]!;
    input.snapshot!.steps = input.snapshot!.steps.map((s) => ({ ...s, id: stepId }));
    const r = classify(input);
    assert.equal(r.verdict, 'PERSON', fx.key);
    assert.ok(r.evidence.notes.some((x) => /re-read shows it approved and wins/.test(x)));
    n++;
  }
  assert.equal(n, 22);
  // (b) snapshot only, no re-read → NOT_MEASURED (11 ghosts, 22 hands)
  for (const fx of [...by('ghost'), ...by('hand')]) {
    const raw = rawFor(fx);
    delete raw.approvals;
    raw.event = fx.event ?? ghostEv;
    assert.equal(classifyRecords(raw).verdict, 'NOT_MEASURED');
  }
  // (c) a snapshot from another transition is ignored: asApp ghost falls back to GHOST_NO_SNAPSHOT
  for (const fx of by('ghost').filter((f) => f.asAppView)) {
    const raw = rawFor(fx);
    raw.event = { ...fx.event!, changelog: { id: '999999', items: [] } };
    const r = classifyRecords(raw);
    assert.equal(r.verdict, 'GHOST_NO_SNAPSHOT');
    assert.ok(r.evidence.notes.some((x) => /ignored/.test(x)));
  }
  // (d) History author and event actor disagree on the same transition → CANNOT_DETERMINE
  const appEv = FX.find((f) => f.key === 'ENGS-53')!.event!;
  for (const fx of by('ghost').filter((f) => f.event)) {
    const raw = rawFor(fx);
    raw.event = { ...fx.event!, atlassianId: appEv.atlassianId, associatedUsers: appEv.associatedUsers };
    assert.equal(classifyRecords(raw).reason, 'actor_records_disagree', fx.key);
  }
  // (e) the snapshot says approved, the filtered re-read shows nothing → disagree, not PERSON
  const fx66 = FX.find((f) => f.key === 'ENGS-66')!;
  const handEv = FX.find((f) => f.key === 'ENGS-64')!.event!;
  const raw = rawFor(fx66);
  raw.event = { ...fx66.event!, approvalsField: handEv.approvalsField!.map((s) => ({ ...s, id: '3850' })) };
  assert.equal(classifyRecords(raw).reason, 'votes_records_disagree');
});

test('C7: the MCP guard refuses off-list keys and callers (45 keys × 3 cases)', () => {
  const allow = { projects: ['ENGS', 'ITO', 'ITS', 'SECOPS'], callers: ['712020:anon-01'] };
  let n = 0;
  for (const fx of FX) {
    assert.deepEqual(checkMcpRequest({ key: fx.key, callerAccountId: '712020:anon-01' }, allow), { ok: true });
    const offKey = checkMcpRequest({ key: fx.key, callerAccountId: '712020:anon-01' }, { ...allow, projects: ['HR'] });
    assert.equal(offKey.ok, false); if (!offKey.ok) assert.equal(offKey.reason, 'key_off_list');
    const offCaller = checkMcpRequest({ key: fx.key, callerAccountId: '712020:anon-99' }, allow);
    assert.equal(offCaller.ok, false); if (!offCaller.ok) assert.equal(offCaller.reason, 'caller_off_list');
    n++;
  }
  assert.equal(n, 45);
  for (const key of ['engs-1', 'ENGS-0', 'ENGS 1', '', 42, null, 'ENGS-1 OR 1=1']) {
    const r = checkMcpRequest({ key, callerAccountId: '712020:anon-01' }, allow);
    assert.equal(r.ok, false, String(key));
  }
  assert.equal(checkMcpRequest({ key: 'ENGS-1', callerAccountId: undefined }, allow).ok, false);
});

test('C8: every row has a sentence and an action, never a raw err.message', () => {
  const raws = new Set<string>();
  for (const fx of FX) { const m = fx.approvals.body?.errorMessage; if (m) raws.add(m); const m2 = fx.asAppView?.body?.errorMessage; if (m2) raws.add(m2); }
  assert.ok(raws.size >= 1);
  const rows: Row[] = [];
  for (const fx of FX) for (const v of ['app-realistic', 'admin', 'asApp-only'] as const) rows.push(classifyRecords(rawFor(fx, v)));
  for (const r of rows) {
    assert.ok(r.sentence.length > 10 && r.action.length > 5, r.key);
    for (const m of raws) assert.ok(!r.sentence.includes(m) && !r.action.includes(m));
    assert.doesNotMatch(r.sentence + r.action, /undefined|null|\[object|NaN|\{|\}/);
  }
  for (const row of ERROR_TABLE) {
    const c = REASON_COPY[row.reason];
    const v = { name: 'Lee', key: 'CHG-1', requestType: 'Request a change', required: '2', approved: '1', step: 'Authorize', status: 'Implementing' };
    assert.ok(c.sentence(v).length > 10 && c.action(v).length > 5, row.reason);
  }
  assert.equal(errorRowFor({ kind: 'error', status: 403, i18nKey: 'sd.jsm.agent.servicedesk.error.project.nopermission.galaxia' }).reason, 'no_access_as_user');
  // grep: the core never reads .message off an error
  const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const f of readdirSync(SRC)) assert.doesNotMatch(code(readFileSync(join(SRC, f), 'utf8')), /\.message\b|errorMessage/, f);
});

test('purity: src/ imports only its own files (zero Forge or platform imports)', () => {
  for (const f of readdirSync(SRC)) {
    const text = readFileSync(join(SRC, f), 'utf8');
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) assert.match(m[1]!, /^\.\/[a-z_]+\.ts$/, `${f}: ${m[1]}`);
    assert.doesNotMatch(text, /@forge\/|node:|require\(|fetch\(|Date\.now|new Date\(\)|Math\.random/, f);
  }
});

test('C6: a snapshot from another transition never triggers "step missing" (11 ghosts, foreign event with other step ids)', () => {
  const foreign = FX.find((f) => f.key === 'ENGS-53')!.event!;   // other issue: other changelog id, other step id
  for (const fx of by('ghost')) {
    const raw = rawFor(fx);
    raw.event = foreign;
    const r = classifyRecords(raw);
    assert.notEqual(r.reason, 'step_not_in_reread', fx.key);
    assert.ok(r.verdict === 'GHOST' || r.verdict === 'GHOST_NO_SNAPSHOT', fx.key);
  }
});

test('simulated asApp, no snapshot (D1 filter applied to every group step): still 45/45, ghosts split GHOST / GHOST_NO_SNAPSHOT', () => {
  const tally: Record<string, number> = {};
  let ok = 0;
  for (const fx of FX) {
    const r = classifyRecords(rawFor(fx, 'asApp-simulated'));
    tally[`${fx.expectedClass}|${r.verdict}`] = (tally[`${fx.expectedClass}|${r.verdict}`] ?? 0) + 1;
    if (expectedVerdicts[fx.expectedClass].includes(r.verdict)) ok++;
  }
  console.log('SIMULATED asApp, no snapshot:', JSON.stringify(tally));
  assert.equal(ok, 45);
  // 10 ENGS ghosts are group steps → GHOST_NO_SNAPSHOT; ITO-9652 is a user-field step → its pending vote stays visible → GHOST
  assert.equal(tally['ghost|GHOST_NO_SNAPSHOT'], 10);
  assert.equal(tally['ghost|GHOST'], 1);
});
