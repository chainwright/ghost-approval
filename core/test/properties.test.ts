// Property-style "does NOT" tests: exhaustive mutations of the real fixtures and of synthetic group steps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, classifyRecords, prepareInput } from '../src/index.ts';
import type { AccountType, ApprovalStep, Decision } from '../src/jira.ts';
import type { ClassifyInput, StepType } from '../src/types.ts';
import { loadFixtures, rawFor } from './fixtures.ts';

const FX = loadFixtures();
const STEP_TYPES: StepType[] = ['user', 'group', 'unknown'];
const VARIANTS = ['app-realistic', 'admin', 'asApp-only'] as const;

test('a hand approval is never GHOST (22 fixtures × 2 views, 3 where an asApp view was measured × 3 step types × snapshot on/off × 4 required-vote settings = 1,104)', () => {
  let n = 0;
  for (const fx of FX.filter((f) => f.expectedClass === 'hand')) for (const v of VARIANTS) for (const st of STEP_TYPES) for (const snap of [true, false]) for (const req of [undefined, 1, 2, 'unknown-condition'] as const) {
    if (v === 'asApp-only' && !fx.asAppView) continue;
    const raw = rawFor(fx, v);
    raw.stepType = st;
    if (!snap) delete raw.event;
    if (req !== undefined) raw.requiredVotes = req;
    const r = classifyRecords(raw);
    assert.notEqual(r.verdict, 'GHOST', `${fx.key} ${v} ${st}`);
    assert.notEqual(r.verdict, 'GHOST_NO_SNAPSHOT');
    n++;
  }
  console.log(`hand never ghost: ${n} cases`);
  assert.equal(n, (20 * 2 + 2 * 3) * 3 * 2 * 4);
});

test('an app author is never GHOST, whatever the votes say (7 fixtures × 3 step types × 4 vote mutations × 2 views)', () => {
  let n = 0;
  const muts: ((s: ApprovalStep) => ApprovalStep)[] = [
    (s) => s,
    (s) => ({ ...s, approvers: [] }),
    (s) => ({ ...s, approvers: s.approvers.map((a) => ({ ...a, approverDecision: 'declined' as Decision })) }),
    (s) => ({ ...s, approvers: s.approvers.map((a) => ({ ...a, approverDecision: 'approved' as Decision })) }),
  ];
  for (const fx of FX.filter((f) => f.expectedClass === 'app')) for (const st of STEP_TYPES) for (const mut of muts) for (const view of ['admin-rest', 'asApp'] as const) {
    const raw = rawFor(fx, 'admin');
    raw.stepType = st;
    if (raw.approvals?.kind === 'ok') raw.approvals = { ...raw.approvals, view, steps: raw.approvals.steps.map(mut) };
    const r = classifyRecords(raw);
    assert.equal(r.verdict, 'AUTOMATION_APP', `${fx.key} ${st} ${view}`);
    n++;
  }
  assert.equal(n, 7 * 3 * 4 * 2);
});

test('missing approvals → NOT_MEASURED, never PERSON or any pass (45 fixtures × 3 step types × snapshot on/off × standard list on/off)', () => {
  let n = 0;
  for (const fx of FX) for (const st of STEP_TYPES) for (const snap of [true, false]) for (const std of [true, false]) {
    const raw = rawFor(fx, 'admin');
    delete raw.approvals;
    raw.stepType = st;
    if (!snap) delete raw.event;
    if (std) { raw.standardChangeRequestTypes = ['Request a change']; raw.requestType = { present: true, name: 'Request a change' }; }
    const r = classifyRecords(raw);
    assert.equal(r.verdict, 'NOT_MEASURED');
    n++;
  }
  assert.equal(n, 45 * 3 * 2 * 2);
});

test('group step, asApp only: GHOST_NO_SNAPSHOT if and only if the credited is a person, finalDecision approved and no vote shows', () => {
  const types: (AccountType | undefined)[] = ['atlassian', 'customer', 'app', 'unknown', undefined];
  const finals: Decision[] = ['approved', 'pending', 'declined'];
  const lists: { name: string; rows: ApprovalStep['approvers'] }[] = [
    { name: 'empty', rows: [] },
    { name: 'credited approved', rows: [{ approver: { accountId: 'u:lee' }, approverDecision: 'approved' }] },
    { name: 'other approved', rows: [{ approver: { accountId: 'u:kim' }, approverDecision: 'approved' }] },
  ];
  let n = 0, hits = 0;
  for (const accountType of types) for (const finalDecision of finals) for (const list of lists) for (const st of STEP_TYPES) {
    const step: ApprovalStep = { id: '1', name: 'Authorize', finalDecision, approvers: list.rows, completedDate: { iso8601: '2026-11-29T06:04:56-0500', epochMillis: 1795950296129 } };
    const input: ClassifyInput = {
      key: 'CHG-1', stepType: st,
      approvals: { kind: 'ok', status: 200, view: 'asApp', steps: [step] },
      transitions: { '1': { changelogId: '10', at: '2026-11-29T06:04:56.261-0500', author: { accountId: 'u:lee', displayName: 'Lee', ...(accountType ? { accountType } : {}) } } },
    };
    const r = classify(input);
    const expectGhost = st === 'group' && (accountType === 'atlassian' || accountType === 'customer') && finalDecision === 'approved' && list.name !== 'credited approved';
    assert.equal(r.verdict === 'GHOST_NO_SNAPSHOT', expectGhost, `${accountType} ${finalDecision} ${list.name} ${st} → ${r.verdict}`);
    if (expectGhost) { hits++; assert.equal(r.sentence, 'Jira credits Lee with the approval. No vote from Lee is recorded on this read. Decided votes showed on this kind of read in every case measured (2 of 2), so treat it as a ghost. A later "Yes" from Lee is self-attested, not approval evidence.'); }
    // the asApp read never produces a plain "still pending" claim when nothing pending is visible
    if (list.rows.every((x) => x.approverDecision !== 'pending')) assert.doesNotMatch(r.sentence, /own vote is still pending/);
    n++;
  }
  assert.equal(n, 5 * 3 * 3 * 3);
  assert.equal(hits, 4);
});

test('enrichment never upgrades: a standard-change list turns only "no approval step" into STANDARD', () => {
  let n = 0;
  for (const fx of FX) {
    const raw = rawFor(fx);
    raw.requestType = { present: fx.noRecordKind !== '404-vpOriginMissing', name: 'Request a change' };
    raw.standardChangeRequestTypes = ['Request a change'];
    const base = classifyRecords(rawFor(fx));
    const r = classifyRecords(raw);
    if (base.reason === 'no_approval_step') assert.equal(r.verdict, 'STANDARD', fx.key); else assert.equal(r.verdict, base.verdict, fx.key);
    n++;
  }
  assert.equal(n, 45);
});

test('the approval transition is found on every approved fixture (40/40), lag 0.11–0.18 s; the Review → Authorize entry is never picked', () => {
  let n = 0; const lags: number[] = [];
  for (const fx of FX.filter((f) => f.expectedClass !== 'no-record')) {
    const input = prepareInput(rawFor(fx, 'admin'));
    const t = Object.values(input.transitions!)[0];
    assert.ok(t, fx.key);
    assert.equal(t!.toStatus, 'Awaiting implementation', fx.key);
    // D6 (hound R3): the lag the README quotes is now asserted, not just stated.
    const step = (rawFor(fx, 'admin').approvals as any).steps.find((s: any) => s.finalDecision === 'approved' && s.completedDate);
    const done = Number.isFinite(step.completedDate.epochMillis) ? step.completedDate.epochMillis : Date.parse(step.completedDate.iso8601);
    const lag = Date.parse(t!.at) - done;
    lags.push(lag);
    n++;
  }
  console.log(`transition lag ms: min ${Math.min(...lags)} max ${Math.max(...lags)}`);
  // README says 0.11–0.18 s: measured 106–184 ms, i.e. 0.11–0.18 s at two decimals (D6, hound R3).
  assert.ok(Math.round(Math.min(...lags) / 10) === 11 && Math.round(Math.max(...lags) / 10) === 18, 'lag 0.11–0.18 s');
  assert.equal(n, 40);
});
