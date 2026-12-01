// D10 (build-r3 P0 5 + P0 7): two more rows from records the scan already holds, and the ghost action that no longer
// implies a "Yes" closes the row. Every case is derived from the 45 real records in app/fixtures; only the field under
// test is changed (one History entry added, or the current status set).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRecords, prepareInput, approvedAfterStart, findFirstImplementation, REASON_COPY } from '../src/index.ts';
import type { RawChangeRecords } from '../src/types.ts';
import type { ChangelogEntry } from '../src/jira.ts';
import { loadFixtures, rawFor, type Fixture } from './fixtures.ts';

const FX = loadFixtures();
const by = (c: Fixture['expectedClass']) => FX.filter((f) => f.expectedClass === c);
const approvedStep = (fx: Fixture) => (fx.approvals.body.values as any[]).find((s) => s.finalDecision === 'approved');
const doneMs = (fx: Fixture) => approvedStep(fx).completedDate.epochMillis as number;
const jiraTime = (ms: number) => new Date(ms).toISOString().replace('Z', '+0000');
const creditedId = (fx: Fixture) => classifyRecords(rawFor(fx)).credited?.accountId ?? '';
/** The same record with one more History entry: a move into `status` at `ms` by some other account. */
function withMove(fx: Fixture, ms: number, status: string, variant: Parameters<typeof rawFor>[1] = 'app-realistic'): RawChangeRecords {
  const raw = rawFor(fx, variant);
  const extra: ChangelogEntry = { id: '999001', created: jiraTime(ms), author: { accountId: '712020:someone-else', displayName: 'Someone Else', accountType: 'atlassian' }, items: [{ field: 'status', fromString: 'Planning', toString: status }] };
  raw.changelog = [...(raw.changelog ?? []), extra];
  return raw;
}
const DAY = 86_400_000;

test('P0 5 time order: a hand approval decided after the change first moved into implementation → APPROVED_AFTER_START (22/22)', () => {
  const hands = by('hand');
  assert.equal(hands.length, 22);
  for (const fx of hands) {
    const t = doneMs(fx);
    const r = classifyRecords(withMove(fx, t - DAY, 'Implementing'));
    assert.equal(r.verdict, 'APPROVED_AFTER_START', fx.key);
    assert.equal(r.reason, 'approved_after_start');
    assert.equal(r.recordedVote, 'approved', 'the vote is still shown');
    assert.equal(r.credited?.displayName, 'Roman P.');
    const d = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
    assert.equal(r.sentence, `This change first moved into "Implementing" on ${d(t - DAY)}, and its approval step was approved on ${d(t)}: it was approved after it went ahead.`);
    assert.match(r.action, /change-approval exception: an approval decided after implementation started is not a prior approval/);
    assert.ok(r.evidence.approvalTransitionId && r.evidence.approvalStepId, 'ids kept for re-performance');
  }
});

test('P0 5 time order: no flag inside the transition window, after the approval, for a non-implementation status, or for the step\'s own status (22 hands × 5)', () => {
  for (const fx of by('hand')) {
    const t = doneMs(fx);
    const step = approvedStep(fx).name as string;
    for (const [ms, status, why] of [[t + DAY, 'Implementing', 'after the approval'], [t - DAY, 'Planning', 'not implementation'], [t - DAY, 'Declined', 'declined'], [t - DAY, step, 'the approval step itself']] as const) {
      const r = classifyRecords(withMove(fx, ms, status));
      assert.equal(r.verdict, 'PERSON', `${fx.key}: ${why}`);
    }
    // A move inside the transition window (1 s before the step completed) is the approval's own transition, never "earlier".
    assert.equal(approvedAfterStart(prepareInput(withMove(fx, t - 500, 'Implementing'))), null, `${fx.key}: inside the 1 s window`);
    assert.notEqual(classifyRecords(withMove(fx, t - 500, 'Implementing')).verdict, 'APPROVED_AFTER_START', fx.key);
  }
  // A status that is an approval step's own name never counts, even when the name reads like implementation.
  const fx = by('hand')[0]!;
  assert.deepEqual(findFirstImplementation(withMove(fx, doneMs(fx) - DAY, 'Release approval').changelog!, ['release approval']), findFirstImplementation(rawFor(fx).changelog!, ['release approval']));
});

test('P0 5 time order never hides a ghost (11 stay GHOST, with a note), relabels an app approval, and outranks self-approval', () => {
  for (const fx of by('ghost')) {
    const r = classifyRecords(withMove(fx, doneMs(fx) - DAY, 'Implementing'));
    assert.equal(r.verdict, 'GHOST', fx.key);
    assert.match(r.evidence.notes.join(' | '), /also: approved .* UTC, after the change first moved into "Implementing"/);
  }
  for (const fx of by('app')) {
    const r = classifyRecords(withMove(fx, doneMs(fx) - DAY, 'Deploying'));
    assert.equal(r.verdict, 'APPROVED_AFTER_START', fx.key);
    assert.match(r.evidence.notes.join(' | '), /made by an app account/);
  }
  for (const fx of by('hand')) {
    const r = classifyRecords({ ...withMove(fx, doneMs(fx) - DAY, 'Completed'), reporter: { accountId: creditedId(fx) } });
    assert.equal(r.verdict, 'APPROVED_AFTER_START', fx.key);
    assert.match(r.evidence.notes.join(' | '), /also self-approved/);
  }
});

test('P0 5 time order: approved once before it started and re-approved later is not flagged; a step with no time is not flagged', () => {
  const fx = by('hand')[0]!;
  const t = doneMs(fx);
  const raw = withMove(fx, t + DAY, 'Implementing'); // implementation started after the first approval
  assert.equal(raw.approvals?.kind, 'ok');
  if (raw.approvals?.kind !== 'ok') return;
  const first = raw.approvals.steps.find((s) => s.finalDecision === 'approved')!;
  const again = { ...first, id: 'again-1', completedDate: { iso8601: jiraTime(t + 2 * DAY), epochMillis: t + 2 * DAY } };
  raw.approvals = { ...raw.approvals, steps: [...raw.approvals.steps, again] };
  assert.equal(approvedAfterStart(prepareInput(raw)), null, 'the earliest approval is the one compared');
  assert.notEqual(classifyRecords(raw).verdict, 'APPROVED_AFTER_START');
  // Only the later approval left, but without a completedDate: no time order can be stated.
  const noTime = withMove(fx, t - DAY, 'Implementing');
  if (noTime.approvals?.kind === 'ok') noTime.approvals = { ...noTime.approvals, steps: noTime.approvals.steps.map((s) => { const { completedDate, ...rest } = s; return rest; }) };
  assert.notEqual(classifyRecords(noTime).verdict, 'APPROVED_AFTER_START');
});

test('P0 5 time order: the 45 real records keep their verdicts (no real record was approved after it went ahead)', () => {
  for (const fx of FX) {
    const input = prepareInput(rawFor(fx));
    assert.equal(approvedAfterStart(input), null, fx.key);
  }
  for (const fx of by('hand')) assert.equal(classifyRecords(rawFor(fx)).verdict, 'PERSON', fx.key);
});

test('P0 5 no approval step: implemented → NO_APPROVAL_IMPLEMENTED; still open, unknown status, standard or not a service request → unchanged', () => {
  const noStep = by('no-record').filter((f) => f.noRecordKind === '200-empty');
  const notReq = by('no-record').filter((f) => f.noRecordKind === '404-vpOriginMissing');
  assert.equal(noStep.length, 2); assert.equal(notReq.length, 3);
  for (const fx of noStep) {
    for (const st of ['Completed', 'Implementing', 'Awaiting implementation', 'Deployed', 'Released']) {
      const r = classifyRecords({ ...rawFor(fx), currentStatus: st, requestType: { present: true, id: '108', name: 'Request a change' } });
      assert.equal(r.verdict, 'NO_APPROVAL_IMPLEMENTED', `${fx.key} ${st}`);
      assert.equal(r.reason, 'no_approval_step_implemented');
      assert.equal(r.sentence, `No approval step on this request, and the change is in "${st}": it was implemented with no approval on record.`);
      assert.match(r.action, /mark that request type as a standard change in Settings\. Otherwise test it as a change-approval exception\.$/);
      assert.match(r.action, /"Request a change"/);
    }
    for (const st of ['Planning', 'Triage', 'Canceled', 'Declined', 'Waiting for approval', undefined]) {
      const r = classifyRecords({ ...rawFor(fx), ...(st ? { currentStatus: st } : {}) });
      assert.equal(r.verdict, 'NO_APPROVAL_RECORD', `${fx.key} ${st}`);
    }
    const std = classifyRecords({ ...rawFor(fx), currentStatus: 'Completed', requestType: { present: true, id: '108', name: 'Request a change' }, standardChangeRequestTypes: ['108'] });
    assert.equal(std.verdict, 'STANDARD', 'the admin\'s standard-change list wins');
  }
  for (const fx of notReq) {
    const r = classifyRecords({ ...rawFor(fx), currentStatus: 'Completed' });
    assert.equal(r.verdict, 'NO_APPROVAL_RECORD', fx.key);
    assert.equal(r.reason, 'not_service_request');
  }
});

test('P0 7: the ghost action says a Yes is self-attested and does not clear the row (11 ghosts, every ghost reason)', () => {
  for (const fx of by('ghost')) {
    for (const v of ['app-realistic', 'asApp-simulated'] as const) {
      const r = classifyRecords(rawFor(fx, v));
      assert.match(r.action, /^Ask Roman P\. "Was this you\?" on [A-Z]+-\d+\. If the answer is no, open an exception item\. A Yes is self-attested and does not clear it: the change manager still records a disposition\.$/, `${fx.key} ${v}`);
    }
  }
  const vars = { name: 'Lee', key: 'CHG-1', requestType: 'x', required: '?', approved: '0', step: 'Authorize', status: 'x' };
  for (const reason of ['ghost_vote_pending', 'ghost_vote_declined', 'ghost_vote_absent', 'ghost_no_snapshot'] as const) {
    assert.match(REASON_COPY[reason].action(vars), /A Yes is self-attested and does not clear it/);
    assert.doesNotMatch(REASON_COPY[reason].action(vars), /No further action|nothing more/i);
  }
});
