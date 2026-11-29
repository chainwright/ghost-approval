// D8 (build-r2 P0 5 + P0 6): the two gap rows from data the scan already reads, and the GHOST_NO_SNAPSHOT copy.
// Every case is derived from the 45 real records in app/fixtures; only the field under test is changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRecords, proceededPastApproval, REASON_COPY } from '../src/index.ts';
import type { RawChangeRecords } from '../src/types.ts';
import { loadFixtures, rawFor, type Fixture } from './fixtures.ts';

const FX = loadFixtures();
const by = (c: Fixture['expectedClass']) => FX.filter((f) => f.expectedClass === c);
const approved = FX.filter((f) => (f.approvals.body?.values ?? []).some((s: any) => s.finalDecision === 'approved'));
/** The status the change ended in, from its own History (last status item). */
const lastStatus = (fx: Fixture) => [...fx.changelog.values].reverse().flatMap((e) => e.items).find((i) => i.field === 'status')?.toString ?? undefined;
/** Credited account of a fixture (the approval transition author), via the classifier itself. */
const creditedId = (fx: Fixture) => classifyRecords(rawFor(fx)).credited?.accountId ?? '';

/** The same record, with every approval step undecided (or declined): what JSM holds when nobody voted. */
function undecided(fx: Fixture, decision: 'pending' | 'declined', status: string | undefined): RawChangeRecords {
  const raw = rawFor(fx, 'admin');
  if (raw.approvals?.kind === 'ok') {
    raw.approvals = { ...raw.approvals, steps: raw.approvals.steps.map((s) => {
      const { completedDate, ...rest } = s;
      return { ...rest, finalDecision: decision, approvers: s.approvers.map((a) => ({ ...a, approverDecision: decision === 'declined' && a === s.approvers[0] ? 'declined' : 'pending' })) };
    }) };
  }
  delete raw.event;
  if (status !== undefined) raw.currentStatus = status;
  return raw;
}

test('P0 5 self-approval: approver = reporter on a hand approval → SELF_APPROVED (22/22); another reporter → PERSON (22/22)', () => {
  const hands = by('hand');
  assert.equal(hands.length, 22);
  for (const fx of hands) {
    const who = creditedId(fx);
    assert.ok(who, fx.key);
    const self = classifyRecords({ ...rawFor(fx), reporter: { accountId: who } });
    assert.equal(self.verdict, 'SELF_APPROVED', fx.key);
    assert.equal(self.reason, 'self_approved');
    assert.equal(self.recordedVote, 'approved');
    assert.equal(self.sentence, "Jira credits Roman P. with the approval and Roman P.'s own approved vote is recorded, but Roman P. also reported this change: the person who raised it approved it.");
    assert.match(self.action, /segregation-of-duties exception/);
    const other = classifyRecords({ ...rawFor(fx), reporter: { accountId: '712020:someone-else' } });
    assert.equal(other.verdict, 'PERSON', fx.key);
    assert.equal(classifyRecords(rawFor(fx)).verdict, 'PERSON', `${fx.key}: no reporter known → unchanged`);
  }
});

test('P0 5 self-approval never hides a ghost or relabels an app (11 ghosts stay GHOST, 7 apps stay AUTOMATION_APP)', () => {
  for (const fx of by('ghost')) assert.equal(classifyRecords({ ...rawFor(fx), reporter: { accountId: creditedId(fx) } }).verdict, 'GHOST', fx.key);
  for (const fx of by('app')) assert.equal(classifyRecords({ ...rawFor(fx), reporter: { accountId: creditedId(fx) } }).verdict, 'AUTOMATION_APP', fx.key);
});

test('P0 5 went ahead: pending step + implementation-like status → PROCEEDED_UNAPPROVED (40/40 real records, their own last status)', () => {
  assert.equal(approved.length, 40);
  for (const fx of approved) {
    const st = lastStatus(fx);
    assert.ok(st && proceededPastApproval(st, 'Authorize'), `${fx.key} ends in "${st}"`);
    const r = classifyRecords(undecided(fx, 'pending', st));
    assert.equal(r.verdict, 'PROCEEDED_UNAPPROVED', fx.key);
    assert.equal(r.reason, 'proceeded_while_pending');
    assert.match(r.sentence, new RegExp(`approval step is still pending, but the change is already in "${st}": it went ahead without an approval\\.$`));
    assert.match(r.action, /change-approval exception/);
    const d = classifyRecords(undecided(fx, 'declined', st));
    assert.equal(d.verdict, 'PROCEEDED_UNAPPROVED', fx.key);
    assert.equal(d.reason, 'proceeded_while_declined');
  }
});

test('P0 5 went ahead: no flag while the change waits in the approval status, is declined/cancelled, or the status is unknown', () => {
  const fx = approved[0]!;
  const step = (fx.approvals.body.values as any[])[0].name as string;
  for (const [st, want] of [[step, 'step_pending'], [step.toUpperCase(), 'step_pending'], ['Declined', 'step_pending'], ['Canceled', 'step_pending'], ['Review', 'step_pending'], [undefined, 'step_pending']] as const) {
    const r = classifyRecords(undecided(fx, 'pending', st));
    assert.equal(r.verdict, 'CANNOT_DETERMINE', `status ${st}`);
    assert.equal(r.reason, want);
  }
  assert.equal(classifyRecords(undecided(fx, 'declined', 'Declined')).reason, 'step_declined');
  for (const st of ['Awaiting implementation', 'Implementing', 'Completed', 'Deploying', 'Released']) assert.ok(proceededPastApproval(st, step), st);
  for (const st of ['Authorize', 'Planning', 'Declined', 'Canceled', 'Waiting for approval', '']) assert.ok(!proceededPastApproval(st, step), st);
});

test('P0 5: with the real last status and an unrelated reporter, the 45 records keep their 45/45 verdicts', () => {
  for (const fx of FX) {
    const base = classifyRecords(rawFor(fx));
    const enriched = classifyRecords({ ...rawFor(fx), ...(lastStatus(fx) ? { currentStatus: lastStatus(fx)! } : {}), reporter: { accountId: '712020:someone-else' } });
    assert.equal(enriched.verdict, base.verdict, fx.key);
    assert.equal(enriched.sentence, base.sentence, fx.key);
  }
});

test('P0 6: GHOST_NO_SNAPSHOT copy never says a later answer clears the ghost', () => {
  const s = REASON_COPY.ghost_no_snapshot.sentence({ name: 'Lee', key: 'CHG-1', requestType: 'x', required: '?', approved: '0', step: 'Authorize', status: 'x' });
  assert.doesNotMatch(s, /until|confirms/);
  assert.match(s, /so treat it as a ghost\. A later "Yes" from Lee is self-attested, not approval evidence\.$/);
  for (const fx of by('ghost').filter((f) => f.asAppView)) assert.doesNotMatch(classifyRecords(rawFor(fx, 'asApp-only')).sentence, /until .* confirms/);
});
