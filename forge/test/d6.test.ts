// D6 (build-r1 P0 fixes): admins may ask the MCP tool; a change is classified at the approval moment and joins the page
// without the hourly run; auditor wording; one build string.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFixtures, fakeJira, deps, rawEvent, MemStore } from './fake.ts';
import { handleUpdated } from '../src/snapshot.ts';
import { runScan, classifyLive, shouldClassifyLive } from '../src/scan.ts';
import { pageData, pulse, setViewers, NOT_ALLOWED } from '../src/page.ts';
import { classifyApproval } from '../src/mcp.ts';
import { answerGhost } from '../src/loop.ts';
import { VERDICT_LABEL } from '../src/core-adapter.ts';
import { APP_BUILD } from '../src/ports.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const admin = { accountId: 'admin-0001', isAdmin: async () => true };
const stranger = { accountId: 'someone-0001', isAdmin: async () => false };

async function scanAll(d: ReturnType<typeof deps>) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  return p;
}

test('P0 2: a Jira admin who is not on the viewer list may ask the MCP tool (Settings: "Jira admins always can")', async () => {
  const j = fakeJira(FX);
  const d = deps(j);
  await scanAll(d);
  const isAdmin = async () => true, notAdmin = async () => false;
  await assert.rejects(classifyApproval(d, { issueKey: 'ENGS-40' }, { principal: { accountId: 'admin-0001' } }, notAdmin), /Refused: /, 'non-admin off the list: refused');
  const out = JSON.parse(await classifyApproval(d, { issueKey: 'ENGS-40' }, { principal: { accountId: 'admin-0001' } }, isAdmin));
  assert.equal(out.verdict, 'GHOST');
  await assert.rejects(classifyApproval(d, { issueKey: 'PAY-1' }, { principal: { accountId: 'admin-0001' } }, isAdmin), /Refused: The tool does not answer for this project/, 'admins still get the project check');
  await assert.rejects(classifyApproval(d, { issueKey: 'ENGS-40' }, {}, isAdmin), /Refused: /, 'no caller id: refused even if the check says admin');
  const throws = async () => { throw new Error('asUser failed'); };
  await assert.rejects(classifyApproval(d, { issueKey: 'ENGS-40' }, { principal: { accountId: 'admin-0001' } }, throws), /Refused: /, 'admin check failing → refused, not an error');
  const log: any = await d.store.get(K.mcpLog);
  assert.ok(log.calls.some((c: any) => c.outcome === 'answered:GHOST'));
  // the viewer list is not changed by an admin call
  assert.deepEqual((await d.store.get<any>(K.viewers))?.accountIds ?? [], []);
});

test('P0 1: a ghost made after the last scan is classified at the approval moment and joins the page; the pulse ticks', async () => {
  const late = FX.find((f) => f.key === 'ENGS-56')!;
  const store = new MemStore();
  const before = deps(fakeJira(FX.filter((f) => f !== late)), store);
  await scanAll(before);
  const pg0: any = await pageData(before, admin);
  const g0 = pg0.counts.ghost;
  assert.equal(pg0.live, null);
  assert.equal(((await pulse(before, admin)) as any).live, null);
  // the judge's rule fires: the trigger stores the snapshot, then the live path runs (no scan, no hourly run)
  const after = deps(fakeJira(FX), store);
  const ev = rawEvent(late);
  const r = await handleUpdated(ev, after);
  assert.equal(r.outcome, 'stored');
  assert.ok(shouldClassifyLive(r.outcome, ev, await store.get(K.scanState)));
  const live = await classifyLive(after, late.key);
  assert.equal(live.reason, 'ok');
  assert.equal(live.admitted, true);
  assert.equal(live.row!.verdict, 'GHOST');
  const pg1: any = await pageData(after, admin);
  assert.equal(pg1.counts.ghost, g0 + 1, 'ghost count flips without a scan');
  assert.ok(pg1.rows.some((x: any) => x.key === late.key && x.red));
  const p: any = await pulse(after, admin);
  assert.equal(p.live.seq, 1);
  assert.equal(p.live.key, late.key);
  assert.equal(p.live.credited, 'Roman P.');
  assert.deepEqual(await pulse(after, stranger), NOT_ALLOWED, 'pulse is behind the same access check');
  // idempotent: a second event for the same change does not duplicate the ledger entry
  await classifyLive(after, late.key);
  const ledger: any = await store.get(K.ledger);
  assert.equal(ledger.keys.filter((k: string) => k === late.key).length, 1);
  assert.equal(((await pulse(after, admin)) as any).live.seq, 2);
});

// D18: the population rule is kept, but it is asked of the population as it is now, not of the last scan's stored lists
// (a request type made after that scan was "another request type" for an hour); and the live path also runs before a
// first scan. test/d18.test.ts has the cases; here: what the last scan's lists do not cover is checked again.
test('P0 1: live classify keeps the population rule (issue type, request type); D18: checked against the population as it is now', async () => {
  const d = deps(fakeJira(FX));
  assert.equal((await classifyLive(d, 'ENGS-56')).reason, 'ok', 'D18: before a first scan the change is classified if the population holds it');
  await scanAll(d);
  const s: any = await d.store.get(K.scanState);
  // the scan's lists are only the cheap path: lists that do not cover the change send it to the population as it is now
  await d.store.set(K.scanState, { ...s, issueTypeIds: ['99999'] });
  assert.equal((await classifyLive(d, 'ENGS-56')).reason, 'ok');
  await d.store.set(K.scanState, { ...(await d.store.get<any>(K.scanState)), requestTypeIds: ['72'] });
  assert.equal((await classifyLive(d, 'ENGS-56')).reason, 'ok');
  assert.equal((await classifyLive(d, 'NOPE-1')).reason, 'issue_not_read');
  // a change whose issue type or request type is outside today's population stays out
  const other = fakeJira(FX, 20, { it: { 'ENGS-56': '10007' }, rt: { 'ENGS-57': { id: '72', name: 'Decommission laptop' } } });
  const d2 = deps(other);
  await scanAll(d2);
  assert.equal((await classifyLive(d2, 'ENGS-56')).reason, 'not_a_change_type');
  assert.equal((await classifyLive(d2, 'ENGS-57')).reason, 'other_request_type');
});

test('P0 1: which trigger outcomes start the live path', () => {
  const st = { issueTypeIds: ['10009'] };
  assert.equal(shouldClassifyLive('stored', {}, st), true);
  assert.equal(shouldClassifyLive('stored', {}, undefined), true, 'D18: an approval before any scan goes on (it was false until 0.17.0-d17)');
  assert.equal(shouldClassifyLive('no_approvals_in_payload', { issue: { fields: { issuetype: { id: '10009' } } } }, st), true, 'payload omitted approvals on a change type');
  assert.equal(shouldClassifyLive('no_approvals_in_payload', { issue: { fields: { issuetype: { id: '10002' } } } }, st), false, 'a Task changing status costs nothing');
  for (const o of ['duplicate', 'not_a_transition', 'not_approval_transition', 'no_approvals_field', 'failed']) assert.equal(shouldClassifyLive(o, {}, st), false, o);
});

test('P0 9: auditor wording on stored rows; P0 3: one build string on the page', async () => {
  assert.equal(VERDICT_LABEL.GHOST, 'Approval not attributable (ghost)');
  assert.equal(VERDICT_LABEL.GHOST_NO_SNAPSHOT, 'Approval not attributable (ghost, read after the approval)');
  const d = deps(fakeJira(FX));
  await scanAll(d);
  await d.store.set(K.health, { ...(await d.store.get<any>(K.health)), build: '0.4.0-d4' });
  const pg: any = await pageData(d, admin);
  assert.equal(pg.health.build, APP_BUILD, 'an old scan record never shows an old build');
  const row = pg.rows.find((r: any) => r.verdict === 'PERSON');
  assert.match(row.sentence, /An agent acting on .+'s account would look the same\.$/);
  await setViewers(d, admin, []);
});

test('P0 3: a "Yes" reaches agents as "confirmed (self-attested)", never "ratified"', async () => {
  const d = deps(fakeJira(FX));
  await scanAll(d);
  const row: any = await d.store.get(K.row('ENGS-41'));
  await answerGhost(d, { accountId: row.credited.accountId }, 'ENGS-41', 'yes', '');
  await setViewers(d, admin, ['agent-user-01']);
  const out = JSON.parse(await classifyApproval(d, { issueKey: 'ENGS-41' }, { principal: { accountId: 'agent-user-01' } }));
  assert.equal(out.wasThisYou.status, 'confirmed (self-attested)');
  assert.doesNotMatch(JSON.stringify(out), /ratif/i);
});
