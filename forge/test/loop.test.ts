// "Was this you?" loop handlers, no network: fake Jira serves the 45 real fixture records and records every write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFixtures, fakeJira, deps, MemStore } from './fake.ts';
import { runScan } from '../src/scan.ts';
import { answerGhost, checkAnswer, commentText, EXCEPTION_LABEL, exceptionSummary, type StoredAnswer } from '../src/loop.ts';
import { pageData, panelData } from '../src/page.ts';
import { classifyApproval } from '../src/mcp.ts';
import { setViewers } from '../src/page.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const admin = { accountId: 'admin-0001', isAdmin: async () => true };

async function scanned(exception = true) {
  const j = fakeJira(FX);
  const d = deps(j, new MemStore());
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 50);
  if (exception) await d.store.set(K.config, { ...(await d.store.get(K.config) ?? {}), periodDays: null, maxIssues: 2000, exception: { projectKey: 'EXC', issueTypeId: '10002', issueTypeName: 'Task' }, exceptionLabels: ['ghost-approval-demo'] });
  const ghost: any = await d.store.get(K.row('ENGS-40'));
  const lee = { accountId: ghost.credited.accountId };
  return { j, d, ghost, lee };
}
const writes = (j: ReturnType<typeof fakeJira>) => j.calls.filter((c) => c.method === 'POST' && c.path !== '/rest/api/3/search/jql');

test('loop: "No" stores answer + time, opens a labelled exception item asApp, links it, writes an internal comment', async () => {
  const { j, d, lee } = await scanned();
  const r: any = await answerGhost(d, lee, 'ENGS-40', 'no', '  I was on leave that day \u0007 ');
  assert.equal(r.ok, true, r.sentence);
  assert.equal(r.answer.status, 'disputed');
  assert.equal(r.answer.exceptionKey, 'EXC-901');
  assert.equal(r.answer.complete, true);
  assert.equal(r.answer.note, 'I was on leave that day', 'note trimmed, control characters dropped');
  const stored = (await d.store.get(K.answer('ENGS-40'))) as StoredAnswer;
  assert.equal(stored.at, new Date(Date.parse(stored.at)).toISOString(), 'time stored as ISO');
  assert.equal(stored.by.displayName, 'Roman P.');
  const exc = j.writes.issues[0]!;
  assert.equal(exc.fields.project.key, 'EXC');
  assert.equal(exc.fields.issuetype.id, '10002');
  assert.deepEqual(exc.fields.labels, [EXCEPTION_LABEL, 'ghost-approval-demo']);
  assert.equal(exc.fields.summary, exceptionSummary(stored));
  assert.deepEqual(j.writes.links, [{ type: { name: 'Relates' }, inwardIssue: { key: 'EXC-901' }, outwardIssue: { key: 'ENGS-40' } }]);
  const c = j.writes.comments.get('ENGS-40')!;
  assert.equal(c.length, 1);
  assert.deepEqual(c[0]!.properties, [{ key: 'sd.public.comment', value: { internal: true } }], 'internal comment');
  const text = JSON.stringify(c[0]!.body);
  assert.match(text, /No, this was not me/);
  assert.match(text, /EXC-901/);
  assert.match(text, /I was on leave that day/);
});

test('loop: idempotent — the same answer again writes nothing new; a different answer is refused', async () => {
  const { j, d, lee } = await scanned();
  await answerGhost(d, lee, 'ENGS-40', 'no', '');
  const n = writes(j).length;
  const again: any = await answerGhost(d, lee, 'ENGS-40', 'no', '');
  assert.equal(again.ok, true);
  assert.equal(writes(j).length, n, 'no second item, link or comment');
  const other: any = await answerGhost(d, lee, 'ENGS-40', 'yes', '');
  assert.equal(other.ok, false);
  assert.match(other.sentence, /already answered "No, this was not me"/);
  assert.equal(writes(j).length, n);
  assert.equal(j.writes.issues.length, 1);
});

test('loop: a lost store write never duplicates — the comment marker and the exception summary are found in Jira', async () => {
  const { j, d, lee } = await scanned();
  await answerGhost(d, lee, 'ENGS-40', 'no', '');
  // Simulate a crash after the Jira writes: the stored progress is reset to "nothing done".
  const a = (await d.store.get(K.answer('ENGS-40'))) as StoredAnswer;
  await d.store.set(K.answer('ENGS-40'), { ...a, comment: { step: 'failed' }, exception: { step: 'failed' } });
  const r: any = await answerGhost(d, lee, 'ENGS-40', 'no', '');
  assert.equal(r.ok, true);
  assert.equal(r.answer.exceptionKey, 'EXC-901');
  assert.equal(j.writes.issues.length, 1);
  assert.equal(j.writes.links.length, 1);
  assert.equal(j.writes.comments.get('ENGS-40')!.length, 1);
});

test('loop: "Yes" and "I set up this rule" write a comment and open no item', async () => {
  const { j, d, lee } = await scanned();
  const y: any = await answerGhost(d, lee, 'ENGS-41', 'yes', 'clicked from my phone');
  assert.equal(y.ok, true);
  assert.equal(y.answer.status, 'ratified');
  const r: any = await answerGhost(d, lee, 'ENGS-42', 'rule', '');
  assert.equal(r.answer.status, 'rule');
  assert.equal(j.writes.issues.length, 0);
  assert.equal(j.writes.links.length, 0);
  assert.match(JSON.stringify(j.writes.comments.get('ENGS-42')![0]!.body), /I set up the rule that approved it/);
});

test('loop: only the credited person, only on a ghost row, only the three answers, note ≤ 1000', async () => {
  const { j, d, lee } = await scanned();
  const n = j.calls.length;
  assert.match((await answerGhost(d, { accountId: 'someone-else-01' }, 'ENGS-40', 'no', '') as any).sentence, /Only the person Jira credits/);
  assert.match((await answerGhost(d, {}, 'ENGS-40', 'no', '') as any).sentence, /Only the person Jira credits/);
  assert.match((await answerGhost(d, lee, 'ENGS-47', 'no', '') as any).sentence, /records for this change agree/, 'hand approval: nothing to confirm');
  assert.match((await answerGhost(d, lee, 'ENGS-40', 'maybe', '') as any).sentence, /Choose one of the three/);
  assert.match((await answerGhost(d, lee, 'ENGS-40', 'no', 'x'.repeat(1001)) as any).sentence, /longer than 1000/);
  assert.match((await answerGhost(d, lee, 'NOPE-0', 'no', '') as any).sentence, /No work item/);
  assert.match((await answerGhost(d, lee, 'ENGS-999', 'no', '') as any).sentence, /not been scanned/);
  assert.equal(j.calls.length, n, 'refusals make no Jira call');
  assert.equal(await d.store.get(K.answer('ENGS-40')), undefined, 'and store nothing');
});

test('loop: no exception project → answer + comment still recorded, sentence says what to do; later retry opens the item', async () => {
  const { j, d, lee } = await scanned(false);
  const r: any = await answerGhost(d, lee, 'ENGS-40', 'no', '');
  assert.equal(r.ok, true);
  assert.equal(r.answer.exceptionKey, null);
  assert.match(r.sentence, /No exception item was opened, because this site has no exception project set in Ghost Approval\./);
  assert.equal(r.answer.exceptionState, 'not_configured');
  assert.match(r.action, /Apps → Ghost Approval → Settings → "Exception project"\. Then press "Open the exception item" here/);
  assert.equal(j.writes.issues.length, 0);
  assert.match(JSON.stringify(j.writes.comments.get('ENGS-40')![0]!.body), /No exception project is set/);
  await d.store.set(K.config, { ...(await d.store.get(K.config)), exception: { projectKey: 'EXC', issueTypeId: '10002' } });
  const r2: any = await answerGhost(d, lee, 'ENGS-40', 'no', '');
  assert.equal(r2.answer.exceptionKey, 'EXC-901');
  assert.equal(j.writes.issues.length, 1);
});

test('loop: Jira refuses a write → sentence + action, no raw Jira text, retry finishes only the missing step', async () => {
  const { j, d, lee } = await scanned();
  j.faults.push({ match: '/rest/api/3/issue', status: 403, body: { errorMessages: ['RAW-JIRA-TEXT you cannot'] } });
  const r: any = await answerGhost(d, lee, 'ENGS-40', 'no', '');
  assert.equal(r.ok, true);
  assert.equal(r.answer.complete, false);
  assert.match(r.sentence, /did not accept every write-back/);
  assert.match(r.action, /Send the same answer again/);
  assert.ok(!JSON.stringify(r).includes('RAW-JIRA-TEXT'));
  assert.ok(!JSON.stringify([...d.store.m.values()]).includes('RAW-JIRA-TEXT'));
  const r2: any = await answerGhost(d, lee, 'ENGS-40', 'no', '');
  assert.equal(r2.answer.complete, true);
  assert.equal(j.writes.issues.length, 1);
  assert.equal(j.writes.comments.get('ENGS-40')!.length, 1);
});

test('loop: a concurrent second click is refused while the first is saving', async () => {
  const { d, lee } = await scanned();
  await d.store.set(K.answerLock('ENGS-40'), { until: d.now() + 10_000 });
  const r: any = await answerGhost(d, lee, 'ENGS-40', 'no', '');
  assert.equal(r.ok, false);
  assert.match(r.sentence, /being saved/);
});

test('loop: row, panel and MCP show "confirmed (self-attested)" / "disputed → key"; page render still makes no Jira call', async () => {
  const { j, d, lee } = await scanned();
  await answerGhost(d, lee, 'ENGS-40', 'no', '');
  await answerGhost(d, lee, 'ENGS-41', 'yes', '');
  const n = j.calls.length;
  const pg: any = await pageData(d, admin);
  const r40 = pg.rows.find((r: any) => r.key === 'ENGS-40');
  const r41 = pg.rows.find((r: any) => r.key === 'ENGS-41');
  assert.equal(r40.answer.status, 'disputed');
  assert.equal(r40.answer.exceptionKey, 'EXC-901');
  assert.equal(r41.answer.status, 'ratified');
  assert.equal(r41.answer.by, 'Roman P.');
  assert.deepEqual(pg.answered, { ratified: 1, disputed: 1, rule: 0 });
  assert.equal(r40.verdict, 'GHOST', 'the verdict is not rewritten by the answer: the records still disagree');
  const p: any = await panelData(d, { ...lee, isAdmin: async () => false }, 'ENGS-40');
  assert.equal(p.wasThisYou.answered.status, 'disputed');
  assert.equal(p.wasThisYou.options.length, 3);
  assert.equal(j.calls.length, n);
  await setViewers(d, admin, ['agent-user-01']);
  const out = JSON.parse(await classifyApproval(d, { issueKey: 'ENGS-40' }, { principal: { accountId: 'agent-user-01' } }));
  assert.equal(out.wasThisYou.status, 'disputed');
  assert.equal(out.wasThisYou.exceptionKey, 'EXC-901');
});

test('loop: an answer about an older approval transition does not carry over to a new approval', async () => {
  const { d, lee } = await scanned();
  await answerGhost(d, lee, 'ENGS-40', 'yes', '');
  const row: any = await d.store.get(K.row('ENGS-40'));
  await d.store.set(K.row('ENGS-40'), { ...row, evidence: { ...row.evidence, approvalTransitionId: 'new-transition' } });
  const p: any = await panelData(d, { ...lee, isAdmin: async () => false }, 'ENGS-40');
  assert.equal(p.wasThisYou.answered, null, 'asked again');
  const r: any = await answerGhost(d, lee, 'ENGS-40', 'no', '');
  assert.equal(r.ok, true, 'a new answer for the new transition is accepted');
});

test('loop: the scan and the page never write to Jira (write:jira-work is used only by an answer)', async () => {
  const { j, d } = await scanned();
  await pageData(d, admin);
  assert.equal(writes(j).length, 0);
});

test('MCP: every call is logged (allowed and refused) with a shortened caller id', async () => {
  const { d } = await scanned();
  await setViewers(d, admin, ['agent-user-0123456789']);
  await classifyApproval(d, { issueKey: 'ENGS-40' }, { principal: { accountId: 'agent-user-0123456789' } });
  await assert.rejects(classifyApproval(d, { issueKey: 'PAY-1' }, { principal: { accountId: 'agent-user-0123456789' } }), /Refused: /); // D17: a refusal is thrown
  await assert.rejects(classifyApproval(d, { issueKey: 'ENGS-40' }, { principal: { accountId: 'nobody-0001' } }), /Refused: /);
  const log: any = await d.store.get(K.mcpLog);
  assert.deepEqual(log.calls.map((c: any) => c.outcome), ['refused:caller_off_list', 'refused:key_off_list', 'answered:GHOST']);
  assert.equal(log.calls[2].caller, 'agent-user-0');
});

test('comment text: says what was asked, the answer, the time; never "pending" unless measured', () => {
  const a: StoredAnswer = { key: 'ENGS-1', answer: 'yes', note: '', by: { accountId: 'x', displayName: 'M. Lee' }, at: '2026-11-29T12:31:05.000Z', transitionId: '42', verdict: 'GHOST', comment: { step: 'failed' }, exception: { step: 'not_needed' }, updatedAt: '' };
  const t = commentText(a).filter(Boolean);
  assert.match(t[0]!, /Jira credits M\. Lee/);
  assert.match(t[1]!, /"Yes, this was me", 2026-11-29 12:31 UTC/);
  assert.ok(!t.join(' ').includes('pending'));
  assert.equal(checkAnswer(undefined, { accountId: 'x' }, 'yes', '').ok, false);
});

test('getRow (Custom UI detail): row + snapshot facts for an allowed viewer; refuses others; no Jira call', async () => {
  const { rowDetail } = await import('../src/page.ts');
  const { handleUpdated } = await import('../src/snapshot.ts');
  const { rawEvent } = await import('./fake.ts');
  const j = fakeJira(FX);
  const d = deps(j, new MemStore());
  const fx = FX.find((f) => f.key === 'ENGS-66')!;
  await handleUpdated(rawEvent(fx), d);
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000 }); n++; } while (p.phase !== 'done' && n < 50);
  const calls = j.calls.length;
  const r: any = await rowDetail(d, admin, 'engs-66');
  assert.equal(r.ok, true);
  assert.equal(r.row.verdict, 'GHOST');
  assert.equal(r.detail.transitionId, fx.event.changelog.id);
  assert.equal(r.detail.approverCount, 4);
  assert.equal(r.detail.votedCount, 0, 'nobody voted: the ghost');
  assert.equal(r.detail.finalDecision, 'approved');
  assert.ok(r.detail.stepCompletedAt && r.detail.transitionAt && r.detail.snapshotAt);
  assert.equal(typeof r.detail.stepCompletedAt, 'string', 'ISO string, not a JiraDate object');
  assert.ok(Math.abs(Date.parse(r.detail.stepCompletedAt) - Date.parse(r.detail.transitionAt)) < 15_000, 'step completed within the snapshot window of the transition');
  assert.equal(r.detail.raw.key, 'ENGS-66');
  const none: any = await rowDetail(d, admin, 'ENGS-40');
  assert.equal(none.ok, true);
  assert.equal(none.detail.approverCount, null, 'no snapshot → null, never invented');
  assert.equal((await rowDetail(d, { accountId: 'x-000001', isAdmin: async () => false }, 'ENGS-66') as any).allowed, false);
  assert.match((await rowDetail(d, admin, 'ENGS-99999') as any).sentence, /not in the last scan/);
  assert.match((await rowDetail(d, admin, '../etc') as any).sentence, /not a work item key/);
  assert.equal(j.calls.length, calls);
});
