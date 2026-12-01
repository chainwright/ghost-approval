// D9 (build-r2 P0 9, 10, 11): a change-manager disposition on every exception row, "How did you approve?" after Yes /
// rule (self-attested), identity columns in the export under a v3 fingerprint an auditor re-derives from the file, and
// the first-screen facts a judge's own scan offers (changes waiting for approval, latest approved changes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadFixtures, fakeJira, deps, rawEvent, MemStore } from './fake.ts';
import { runScan, getConfig, approverVotes } from '../src/scan.ts';
import { handleUpdated } from '../src/snapshot.ts';
import { panelData, rowDetail, setViewers, siteFacts } from '../src/page.ts';
import { exportFreeze, freezePopulation, getFreeze, pageWithFreeze } from '../src/freeze.ts';
import { answerGhost, answerHow, HOW_CHOICES, NEXT_STEP_MANAGER } from '../src/loop.ts';
import { setDisposition, DISPOSITIONS } from '../src/disposition.ts';
import { getSettings, saveSettings } from '../src/settings.ts';
import {
  CSV_COLUMNS, CSV_COLUMNS_V2, FP_COLUMNS, FP_V2, FINGERPRINT_METHOD, FINGERPRINT_METHOD_V2, RECOMPUTE_PY, WORKED_EXAMPLE, WORKED_EXAMPLE_V2, canonical, fingerprint, fingerprintOf, fpHeaderOf, headerLine,
  type FreezeMeta,
} from '../src/period.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const ADMIN = '712020:0000aaaa-0000-4000-8000-00000000ad01';
const AUDITOR = '712020:9b2e44a0-0000-4000-8000-0000000000a1';
const MANAGER = '712020:5a7c1d22-0000-4000-8000-0000000000c3';
const ROMAN = '712020:anon-01'; // the credited approver in every fixture
const admin = { accountId: ADMIN, isAdmin: async () => true };
const guest = { accountId: AUDITOR, isAdmin: async () => false };
const manager = { accountId: MANAGER, isAdmin: async () => false };
const PEOPLE = { [ADMIN]: 'Sam Okafor', [AUDITOR]: 'Priya Nair', [MANAGER]: 'Dana Ortiz' };

async function scanAll(d: ReturnType<typeof deps>) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  return p;
}
async function ready(opts: Parameters<typeof fakeJira>[2] = {}, fxs = FX, snapshots: string[] = []) {
  const store = new MemStore();
  const j = fakeJira(fxs, 20, { people: PEOPLE, ...opts });
  const d = deps(j, store);
  for (const k of snapshots) await handleUpdated(rawEvent(fxs.find((f) => f.key === k)!), d);
  await scanAll(d);
  await setViewers(d, admin, [AUDITOR]);
  await d.store.set(K.managers, { accountIds: [MANAGER] });
  return Object.assign(d, { j });
}

/** An auditor's own recompute from the CSV text alone (the method printed in the file, nothing from the app). */
function auditorRecompute(csv: string, n: number): string {
  const lines = csv.split('\r\n');
  const line1 = lines.find((l) => l.startsWith('# fingerprint_header_line: '))!.slice('# fingerprint_header_line: '.length);
  const body = lines.filter((l) => !l.startsWith('#')).join('\r\n');
  const rows: string[][] = []; let cur: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (q) { if (ch === '"' && body[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { cur.push(cell); cell = ''; } else if (ch === '\r' && body[i + 1] === '\n') { cur.push(cell); rows.push(cur); cur = []; cell = ''; i++; } else cell += ch;
  }
  const u = (c: string) => (c.startsWith("'") ? c.slice(1) : c);
  const text = [line1, ...rows.slice(1).filter((r) => r.length > 1).map((r) => JSON.stringify(r.slice(0, n).map(u)))].join('\n');
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
const csvRow = (csv: string, key: string): string[] => {
  const line = csv.split('\r\n').find((l) => l.startsWith(key + ','))!;
  const out: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < line.length; i++) { const ch = line[i]!; if (q) { if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cell); cell = ''; } else cell += ch; }
  out.push(cell); return out;
};
const col = (name: string) => CSV_COLUMNS.findIndex((c) => c.head === name);

// ---- P0 9: disposition ----

test('P0 9: a Jira admin or a listed change manager records a disposition with a reason on an exception row; viewers and others cannot', async () => {
  const d = await ready();
  const no: any = await setDisposition(d, guest, { key: 'ENGS-40', value: 'exception', reason: 'no CAB minute found' });
  assert.equal(no.ok, false);
  assert.match(no.sentence, /Only a Jira admin or a change manager/);
  assert.equal(await d.store.get(K.disp('ENGS-40')), undefined, 'the auditor on the viewer list cannot set it');
  for (const [input, re] of [
    [{ key: 'ENGS-40', value: 'approved', reason: 'fine' }, /one of the three dispositions/],
    [{ key: 'ENGS-40', value: 'exception', reason: ' ' }, /short reason is needed/],
    [{ key: 'ENGS-40', value: 'exception', reason: 'x'.repeat(301) }, /longer than 300/],
    [{ key: 'ENGS-31', value: 'exception', reason: 'a hand approval' }, /only on exception rows/],
    [{ key: 'NOPE-1', value: 'exception', reason: 'unknown key' }, /not in the last scan/],
    [{ key: 'x', value: 'exception', reason: 'bad key' }, /not a work item key/],
  ] as const) {
    const r: any = await setDisposition(d, admin, input);
    assert.equal(r.ok, false, JSON.stringify(input)); assert.match(r.sentence, re); assert.ok(r.action, 'a refusal carries an action');
  }
  const ok: any = await setDisposition(d, manager, { key: 'engs-40', value: 'control_documented', reason: '  CAB minute 2026-11-03,\titem 4 \u0007 ' });
  assert.equal(ok.ok, true, ok.sentence);
  assert.deepEqual([ok.disposition.value, ok.disposition.label, ok.disposition.reason, ok.disposition.by, ok.disposition.byAccountId, ok.disposition.byIsCredited, ok.disposition.changes],
    ['control_documented', 'Control documented', 'CAB minute 2026-11-03, item 4', 'Dana Ortiz', MANAGER, false, 0]);
  assert.equal(ok.disposition.at, new Date(Date.parse(ok.disposition.at)).toISOString(), 'when: ISO time');
  assert.equal(d.j.calls.filter((c) => c.method === 'POST' && !c.path.endsWith('/search/jql')).length, 0, 'a disposition writes nothing to Jira');
  // shown on the page row; the count of rows still needing one drops by one; the manager can open the page
  const pg: any = await pageWithFreeze(d, manager, {});
  assert.equal(pg.allowed, true, 'a change manager may open the page');
  assert.equal(pg.canDispose, true);
  const row = pg.rows.find((r: any) => r.key === 'ENGS-40');
  assert.equal(row.disposition.label, 'Control documented');
  assert.equal(row.needsDisposition, false);
  assert.deepEqual(pg.dispositions, { recorded: 1, needed: 10 }, '11 ghosts, 1 with a disposition');
  assert.equal(((await pageWithFreeze(d, guest, {})) as any).canDispose, false);
  assert.equal(pg.rows.find((r: any) => r.key === 'ENGS-31').needsDisposition, false, 'a hand approval needs none');
});

test('P0 9: a disposition can be changed, never silently replaced; the credited person cannot set it (D16: until 0.15.0-d15 they could, and the record only said so)', async () => {
  const d = await ready();
  const credited = { accountId: ROMAN, isAdmin: async () => true };
  const self: any = await setDisposition(d, credited, { key: 'ENGS-41', value: 'standard_change', reason: 'Standard change SC-12 (patch window)' });
  assert.equal(self.ok, false, 'D16 (r4 P0 8): refused; test/d16.test.ts covers the refusal and self-dispositions stored by older builds');
  assert.equal(self.sentence, 'A second person must record the disposition of a change Jira credits to you.');
  const a: any = await setDisposition(d, manager, { key: 'ENGS-41', value: 'standard_change', reason: 'Standard change SC-12 (patch window)' });
  assert.equal(a.ok, true);
  assert.equal(a.disposition.byIsCredited, false);
  assert.equal(a.disposition.by, 'Dana Ortiz');
  assert.doesNotMatch(a.sentence, /You are also the person Jira credits/);
  const same: any = await setDisposition(d, manager, { key: 'ENGS-41', value: 'standard_change', reason: 'Standard change SC-12 (patch window)' });
  assert.equal(same.disposition.changes, 0, 'the same disposition again adds nothing');
  const b: any = await setDisposition(d, admin, { key: 'ENGS-41', value: 'exception', reason: 'SC-12 does not cover production' });
  assert.equal(b.disposition.changes, 1);
  const st: any = await d.store.get(K.disp('ENGS-41'));
  assert.deepEqual([st.value, st.by.displayName, st.history.length, st.history[0].value, st.history[0].by.accountId], ['exception', 'Sam Okafor', 1, 'standard_change', MANAGER]);
  // a later approval of the same change (another transition) starts clean
  const row: any = await d.store.get(K.row('ENGS-41'));
  await d.store.set(K.row('ENGS-41'), { ...row, evidence: { ...row.evidence, approvalTransitionId: 'later-1' } });
  const pg: any = await pageWithFreeze(d, admin, {});
  assert.equal(pg.rows.find((r: any) => r.key === 'ENGS-41').disposition, null);
  assert.equal(pg.rows.find((r: any) => r.key === 'ENGS-41').needsDisposition, true);
});

test('P0 9: "Yes" and "I set up this rule" no longer dead-end: the answer names the change manager\'s next step and asks "How did you approve?"', async () => {
  const d = await ready();
  const lee = { accountId: ROMAN };
  const yes: any = await answerGhost(d, lee, 'ENGS-40', 'yes', '');
  assert.equal(yes.ok, true);
  assert.match(yes.sentence, /your own statement, not approval evidence, so the change still reads as not attributable/);
  assert.ok(yes.action.includes('"How did you approve?"') && yes.action.includes(NEXT_STEP_MANAGER));
  assert.equal(yes.answer.howOpen, true);
  let pn: any = await panelData(d, { accountId: ROMAN, isAdmin: async () => false }, 'ENGS-40');
  assert.equal(pn.wasThisYou.how.question, 'How did you approve?');
  assert.deepEqual(pn.wasThisYou.how.options.map((o: any) => o.value), Object.keys(HOW_CHOICES));
  assert.equal(pn.nextStep, NEXT_STEP_MANAGER);
  // refusals
  assert.match(((await answerHow(d, guest, 'ENGS-40', 'meeting', '')) as any).sentence, /Only the person Jira credits/);
  assert.match(((await answerHow(d, lee, 'ENGS-40', 'because', '')) as any).sentence, /Choose one of the answers/);
  assert.match(((await answerHow(d, lee, 'ENGS-40', 'other', '  ')) as any).sentence, /Say in a few words/);
  assert.match(((await answerHow(d, lee, 'ENGS-40', 'meeting', 'y'.repeat(301))) as any).sentence, /longer than 300/);
  assert.match(((await answerHow(d, lee, 'ENGS-42', 'meeting', '')) as any).sentence, /Answer "Was this you\?" first/);
  // Jira refuses the comment once: the answer is stored, nothing is duplicated on the retry
  d.j.faults.push({ match: '/issue/ENGS-40/comment', status: 503 }, { match: '/issue/ENGS-40/comment', status: 503 });
  const half: any = await answerHow(d, lee, 'ENGS-40', 'meeting', ' CAB 3 Nov,\n item 4 ');
  assert.equal(half.ok, true); assert.match(half.sentence, /did not accept the internal comment yet/);
  const how: any = await answerHow(d, lee, 'ENGS-40', 'meeting', 'CAB 3 Nov, item 4');
  assert.equal(how.ok, true, how.sentence);
  assert.match(how.sentence, /your own statement \(self-attested\).*not approval evidence/);
  assert.equal(how.action, NEXT_STEP_MANAGER);
  assert.deepEqual([how.answer.how.choice, how.answer.how.label, how.answer.how.text, how.answer.how.commentWritten, how.answer.howOpen], ['meeting', 'In a CAB or change meeting', 'CAB 3 Nov, item 4', true, false]);
  const again: any = await answerHow(d, lee, 'ENGS-40', 'meeting', 'CAB 3 Nov, item 4');
  assert.equal(again.ok, true);
  const other: any = await answerHow(d, lee, 'ENGS-40', 'verbal', '');
  assert.equal(other.ok, false); assert.match(other.sentence, /already answered "In a CAB or change meeting"/);
  const comments = d.j.writes.comments.get('ENGS-40')!;
  assert.equal(comments.length, 2, 'the answer comment and one follow-up comment, no duplicate');
  const text = JSON.stringify(comments[1]!.body);
  assert.ok(text.includes('How did you approve?') && text.includes('In a CAB or change meeting') && text.includes('CAB 3 Nov, item 4'));
  assert.match(text, /Self-attested: Roman P\.'s own statement after the fact, not approval evidence\./);
  assert.deepEqual(comments[1]!.properties, [{ key: 'sd.public.comment', value: { internal: true } }], 'internal comment');
  // the verdict is untouched and the row still needs the change manager
  const pg: any = await pageWithFreeze(d, admin, {});
  const row = pg.rows.find((r: any) => r.key === 'ENGS-40');
  assert.equal(row.verdict, 'GHOST'); assert.equal(row.needsDisposition, true);
  pn = await panelData(d, { accountId: ROMAN, isAdmin: async () => false }, 'ENGS-40');
  assert.equal(pn.wasThisYou.how, null, 'asked once');
  // "I set up this rule" gets the same follow-up; "No" does not
  const rule: any = await answerGhost(d, lee, 'ENGS-41', 'rule', '');
  assert.equal(rule.answer.howOpen, true);
  assert.equal(((await answerHow(d, lee, 'ENGS-41', 'rule', '')) as any).answer.how.label, 'The rule itself is the approval');
  const no: any = await answerGhost(d, lee, 'ENGS-42', 'no', '');
  assert.equal(no.answer.howOpen, false);
  assert.match(((await answerHow(d, lee, 'ENGS-42', 'meeting', '')) as any).sentence, /nothing to describe/);
  // once the change manager has disposed of it, the panel stops pointing at them
  await setDisposition(d, manager, { key: 'ENGS-40', value: 'exception', reason: 'no CAB minute for 3 Nov' });
  pn = await panelData(d, { accountId: ROMAN, isAdmin: async () => false }, 'ENGS-40');
  assert.equal(pn.nextStep, null);
  assert.equal(pn.row.disposition.label, 'Exception');
});

// ---- P0 10: identity columns + v3 fingerprint ----

test('P0 10: the v3 worked example is real: 13 cells per row, header with who froze and when, compact UTF-8, "" for empty', () => {
  const text = canonical(WORKED_EXAMPLE.rows, WORKED_EXAMPLE.header);
  const lines = text.split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], '["ghost-approval-freeze-v3","2026-10-01","2026-12-31","issuetype in (10009) ORDER BY key ASC","108","2","false","true","712020:00000000-0000-4000-8000-0000000000a1","2027-01-04T10:00:00.000Z"]');
  assert.equal(lines[1], '["CHG-9","NO_APPROVAL_RECORD","—","","—","","","","","","","",""]');
  assert.equal(lines[2], '["CHG-10","GHOST","Lee Müller","712020:00000000-0000-4000-8000-0000000001ee","pending (approval-time snapshot)","2026-11-03T09:15:00.000Z","step 7 approved: 712020:00000000-0000-4000-8000-0000000001ee=pending@snapshot 2026-11-03T09:15:01.000Z","10457","7","exception","Rule “CAB auto-approve” ran as Lee; no CAB minute.","712020:00000000-0000-4000-8000-0000000000c3","2026-11-04T08:00:00.000Z"]');
  for (const l of lines.slice(1)) assert.equal(JSON.parse(l).length, FP_COLUMNS.v3);
  assert.ok(!/\\u|null|", |": /.test(text), 'no \\u escapes, no null, no spaces after separators');
  assert.equal(createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'), WORKED_EXAMPLE.sha256);
  assert.notEqual(WORKED_EXAMPLE.sha256, WORKED_EXAMPLE_V2.sha256);
  // every new part is covered by the hash
  const base = fingerprint(WORKED_EXAMPLE.rows, WORKED_EXAMPLE.header);
  assert.notEqual(fingerprint(WORKED_EXAMPLE.rows, { ...WORKED_EXAMPLE.header, frozenBy: '712020:someone-else' }), base, 'frozen by');
  assert.notEqual(fingerprint(WORKED_EXAMPLE.rows, { ...WORKED_EXAMPLE.header, frozenAt: '2027-01-04T10:00:01.000Z' }), base, 'frozen at');
  for (const f of ['creditedAccountId', 'approverDecisions', 'transitionId', 'stepId', 'disposition', 'dispositionReason', 'dispositionByAccountId', 'dispositionAt'] as const) {
    assert.notEqual(fingerprint([WORKED_EXAMPLE.rows[0]!, { ...WORKED_EXAMPLE.rows[1]!, [f]: 'x' }], WORKED_EXAMPLE.header), base, `editing ${f} breaks the hash`);
  }
  assert.deepEqual(CSV_COLUMNS.slice(0, FP_COLUMNS.v3).map((c) => c.head), ['key', 'verdict', 'credited', 'credited_account_id', 'recorded_vote', 'approval_completed', 'approver_decisions', 'approval_transition_id', 'approval_step_id', 'disposition', 'disposition_reason', 'disposition_by_account_id', 'disposition_at'],
    'the fingerprinted columns are the first 13 of the file, in the order the method names them');
  for (const h of CSV_COLUMNS.slice(0, FP_COLUMNS.v3)) assert.ok(FINGERPRINT_METHOD.includes(h.head), `method names ${h.head}`);
  assert.equal(RECOMPUTE_PY.length, 9);
  assert.ok(RECOMPUTE_PY[7]!.includes('r[:13]'));
});

test('P0 10: approver decisions merge the re-read with the approval-time snapshot, by account id', async () => {
  // ENGS-66: a group step; the app's later read lists nobody (nobody decided), the snapshot lists all four approvers pending
  const d = await ready({}, FX, ['ENGS-66', 'ENGS-64']);
  const ghost: any = await d.store.get(K.row('ENGS-66'));
  assert.equal(ghost.verdict, 'GHOST');
  assert.equal(ghost.approvers.length, 1);
  assert.deepEqual(ghost.approvers[0].votes.map((v: any) => [v.accountId, v.decision, v.source]), [ROMAN, '712020:anon-02', '712020:anon-03', '712020:anon-04'].map((id) => [id, 'pending', 'snapshot']));
  assert.match(ghost.approvers[0].votes[0].at, /^\d{4}-\d\d-\d\dT/);
  const hand: any = await d.store.get(K.row('ENGS-64'));
  assert.deepEqual(hand.approvers[0].votes.map((v: any) => [v.accountId, v.decision, v.source]), [[ROMAN, 'approved', 'reread'], ...['712020:anon-02', '712020:anon-03', '712020:anon-04'].map((id) => [id, 'pending', 'snapshot'])], 'the re-read wins for the approver it lists');
  const det: any = await rowDetail(d, admin, 'ENGS-66');
  assert.match(det.row.approverDecisions, new RegExp(`^step 3850 approved: ${ROMAN}=pending@snapshot \\S+Z; 712020:anon-02=pending@snapshot \\S+Z; 712020:anon-03=pending@snapshot \\S+Z; 712020:anon-04=pending@snapshot \\S+Z$`));
  assert.match(det.row.approverNames, /^step 3850 approved: Roman P\.=pending@snapshot /);
  assert.deepEqual([det.row.creditedAccountId, det.row.transitionId, det.row.stepId], [ROMAN, '244149', '3850']);
  assert.deepEqual(approverVotes(undefined, undefined), []);
  const none: any = await d.store.get(K.row('SECOPS-165'));
  assert.equal(none.approvers, undefined, 'no approval record → no approver list');
});

test('P0 10 + P0 9: the export carries account ids, every approver\'s decision, transition and step ids, who froze it (name and id) and the disposition; an auditor re-derives the hash from the file alone', async () => {
  const d = await ready({}, FX, ['ENGS-66']);
  await answerGhost(d, { accountId: ROMAN }, 'ENGS-40', 'yes', '');
  await answerHow(d, { accountId: ROMAN }, 'ENGS-40', 'message', 'Slack #cab, 3 Nov');
  await setDisposition(d, manager, { key: 'ENGS-40', value: 'control_documented', reason: 'CAB minute “3 Nov”, item 4, "approved"' });
  await setDisposition(d, admin, { key: 'ENGS-66', value: 'exception', reason: '=no minute; rule ran as the approver' });
  const fr: any = await freezePopulation(d, guest, {});
  assert.equal(fr.ok, true, fr.sentence);
  const m: FreezeMeta = fr.freeze;
  assert.deepEqual([m.fpVersion, m.frozenBy, m.frozenByName], ['ghost-approval-freeze-v5', AUDITOR, 'Priya Nair']);
  assert.equal(m.headerLine, headerLine(fpHeaderOf(m)));
  assert.deepEqual(JSON.parse(m.headerLine!).slice(-2), [AUDITOR, m.frozenAt], 'who froze it and when are in the hashed header line');
  const csv: any = await exportFreeze(d, guest, { id: m.id, format: 'csv' });
  const c: string = csv.content;
  assert.equal(auditorRecompute(c, 13), m.fingerprint, 'recomputed from the file alone');
  assert.notEqual(auditorRecompute(c, 5), m.fingerprint);
  assert.ok(c.includes(`# frozen_by: Priya Nair (account id ${AUDITOR})`));
  assert.ok(c.includes(`# frozen_at: ${m.frozenAt}`));
  for (const l of ['# identity: credited_account_id', '# approver_decisions: per approval step', '# disposition: set by a Jira admin or a change manager', '# self_attested: ', "# py| lines = [line1] + [json.dumps([u(c) for c in r[:13]]"]) assert.ok(c.includes(l), l);
  const head = c.split('\r\n').find((l) => l.startsWith('key,'))!;
  assert.equal(head, CSV_COLUMNS.map((x) => x.head).join(','));
  const r40 = csvRow(c, 'ENGS-40');
  assert.equal(r40[col('credited')], 'Roman P.');
  assert.equal(r40[col('credited_account_id')], ROMAN);
  assert.match(r40[col('approver_decisions')]!, new RegExp(`^step 3824 approved: ${ROMAN}=pending; 712020:anon-02=`));
  assert.match(r40[col('approver_names')]!, /^step 3824 approved: Roman P\.=pending; /);
  assert.match(r40[col('approval_transition_id')]!, /^\d+$/);
  assert.equal(r40[col('approval_step_id')], '3824');
  assert.deepEqual([r40[col('disposition')], r40[col('disposition_reason')], r40[col('disposition_by_account_id')], r40[col('disposition_by')]],
    ['control documented', 'CAB minute “3 Nov”, item 4, "approved"', MANAGER, 'Dana Ortiz']);
  assert.match(r40[col('disposition_at')]!, /^2026-11-29T/);
  assert.equal(r40[col('was_this_you_self_attested')], 'confirmed (self-attested)');
  assert.equal(r40[col('how_approved_self_attested')], 'In chat or email: Slack #cab, 3 Nov');
  const r66 = csvRow(c, 'ENGS-66');
  assert.match(r66[col('approver_decisions')]!, /=pending@snapshot \S+Z; 712020:anon-02=pending@snapshot/);
  assert.equal(r66[col('disposition_reason')], "'=no minute; rule ran as the approver", 'formula guard on a fingerprinted cell, undone by the recompute');
  const r31 = csvRow(c, 'ENGS-31');
  assert.deepEqual([r31[col('disposition')], r31[col('disposition_reason')], r31[col('disposition_by_account_id')], r31[col('disposition_at')]], ['', '', '', ''], 'no disposition on a row that is not an exception');
  // JSON export and frozen view carry the same facts
  const js: any = JSON.parse(((await exportFreeze(d, guest, { id: m.id, format: 'json' })) as any).content);
  assert.equal(js.freeze.frozenByName, 'Priya Nair');
  assert.equal(js.rows.find((r: any) => r.key === 'ENGS-40').dispositionByAccountId, MANAGER);
  const g: any = await getFreeze(d, guest, m.id);
  assert.equal(fingerprintOf(m, g.rows), m.fingerprint);
  assert.equal(g.sinceFreeze.changed, 0);
  assert.ok(Array.isArray(g.columnNotes) && g.columnNotes.length === 5) /* D15: + the rule-candidate columns note */;
  // a disposition recorded after the freeze does not touch the frozen copy; it shows as a change since the freeze
  await setDisposition(d, manager, { key: 'ENGS-41', value: 'exception', reason: 'no approval evidence' });
  const g2: any = await getFreeze(d, guest, m.id);
  assert.equal(g2.rows.find((r: any) => r.key === 'ENGS-41').disposition, '');
  assert.equal(fingerprintOf(m, g2.rows), m.fingerprint);
  assert.deepEqual(g2.sinceFreeze.items.map((i: any) => [i.key, i.changes.map((x: any) => `${x.field}: ${x.from}→${x.to}`).join('|')]), [['ENGS-41', 'disposition: →exception|disposition reason: →no approval evidence']]);
  // an account the app holds no name for is said as such, with its id
  const stranger = { accountId: '712020:ffffffff-0000-4000-8000-00000000beef', isAdmin: async () => true };
  const fr2: any = await freezePopulation(d, stranger, {});
  assert.equal(fr2.freeze.frozenByName, '');
  assert.ok(((await exportFreeze(d, stranger, { id: fr2.freeze.id })) as any).content.includes(`# frozen_by: account id ${stranger.accountId} (no display name on record)`));
});

test('P0 10: a freeze made by build 0.8.0-d8 (v2) still verifies and exports with its own five columns, method and Python', async () => {
  const d = await ready();
  const fr: any = await freezePopulation(d, admin, { period: { quarter: '2026-Q4' } });
  const rows: any[] = ((await getFreeze(d, admin, fr.freeze.id)) as any).rows.map((r: any) => ({ key: r.key, verdict: r.verdict, credited: r.credited, recordedVote: r.recordedVote, completedDate: r.completedDate, requestType: r.requestType, created: r.created, periodBasis: r.periodBasis, sentence: r.sentence, answer: r.answer, exceptionKey: r.exceptionKey }));
  const { frozenByName: _n, ...rest } = fr.freeze as FreezeMeta;
  const old: FreezeMeta = { ...rest, id: 'f-d8', fpVersion: FP_V2, method: FINGERPRINT_METHOD_V2, build: '0.8.0-d8', fingerprint: '', headerLine: '' };
  old.headerLine = headerLine(fpHeaderOf(old));
  old.fingerprint = fingerprint(rows, fpHeaderOf(old));
  assert.equal(JSON.parse(old.headerLine).length, 8, 'a v2 header line has no frozen-by cells');
  await d.store.set(K.freezeChunk('f-d8', 0), rows);
  await d.store.set(K.freezeIndex, { freezes: [old, fr.freeze] });
  const g: any = await getFreeze(d, admin, 'f-d8');
  assert.equal(fingerprintOf(old, g.rows), old.fingerprint);
  assert.equal(g.sinceFreeze.changed, 0, 'the new columns are not compared against a v2 freeze');
  assert.equal(g.columnNotes, undefined);
  const csv: string = ((await exportFreeze(d, admin, { id: 'f-d8' })) as any).content;
  assert.equal(csv.split('\r\n').find((l) => l.startsWith('key,')), CSV_COLUMNS_V2.map((c) => c.head).join(','));
  assert.ok(csv.includes('r[:5]') && !csv.includes('r[:13]') && !csv.includes('# frozen_by:'));
  assert.ok(csv.includes(`the SHA-256 ${WORKED_EXAMPLE_V2.sha256}`), 'the v2 worked example');
  assert.equal(auditorRecompute(csv, 5), old.fingerprint);
});

test('P0 9: the change-manager list is an admin setting; an older Settings page that does not send it leaves it alone', async () => {
  const d = await ready();
  const base = { periodDays: '', changeRequestTypes: [], standardRequestTypes: [], exceptionProjectKey: '', viewers: [AUDITOR] };
  const bad: any = await saveSettings(d, admin, { ...base, changeManagers: ['not an id'] });
  assert.equal(bad.ok, false); assert.deepEqual(bad.errors.map((e: any) => e.field), ['changeManagers']);
  const ok: any = await saveSettings(d, admin, { ...base, changeManagers: [MANAGER, AUDITOR, MANAGER] });
  assert.equal(ok.ok, true, ok.sentence);
  assert.deepEqual(((await getSettings(d, admin)) as any).changeManagers, [MANAGER, AUDITOR]);
  await saveSettings(d, admin, base);
  assert.deepEqual(((await d.store.get(K.managers)) as any).accountIds, [MANAGER, AUDITOR], 'left alone');
  assert.equal(((await saveSettings(d, guest, { ...base, changeManagers: [] })) as any).ok, false, 'admins only');
});

// ---- P0 11: the first screen on a judge's own site ----

test('P0 11: a site with no ghost offers its own latest approved changes and the changes waiting for approval, whatever period is picked; nothing is made up', async () => {
  const noGhosts = FX.filter((f) => f.expectedClass !== 'ghost');
  const waiting = { status: 200, body: { values: [{ id: '9002', name: 'Authorize', finalDecision: 'pending', approvers: [{ approver: { accountId: ROMAN }, approverDecision: 'pending' }] }] } };
  const d = await ready({ approvals: { 'ENGS-35': waiting }, status: { 'ENGS-35': 'Authorize' } }, noGhosts);
  const all: any = await pageWithFreeze(d, admin, {});
  assert.equal(all.counts.ghost, 0);
  assert.deepEqual([all.site.ghost, all.site.total], [0, noGhosts.length]);
  assert.deepEqual(all.site.waiting.map((w: any) => w.key), ['ENGS-35'], 'a step still pending in the approval status');
  assert.equal(all.site.approved.length, 3);
  const keys = new Set(noGhosts.map((f) => f.key));
  for (const a of all.site.approved) {
    assert.ok(keys.has(a.key), 'from this scan');
    const row: any = await d.store.get(K.row(a.key));
    assert.equal(row.verdict, 'PERSON', 'D10: only a row where the two records agree and nothing else is flagged');
    assert.deepEqual([a.credited, a.completedAt], [row.credited.displayName, row.completedAt], 'the row\'s own credited name and approval time');
  }
  const times = all.site.approved.map((a: any) => a.completedAt);
  assert.deepEqual(times, [...times].sort().reverse(), 'newest approval first');
  const everyApproved = (await d.store.list<any>(K.rowPrefix)).map((x) => x.value).filter((r) => r.completedAt && r.verdict === 'PERSON').map((r) => r.completedAt).sort().reverse();
  assert.equal(times[0], everyApproved[0], 'the board plays on the latest approved change of the site');
  assert.deepEqual([all.site.approved[0].newest, all.site.approved[0].mine], [true, false], 'the admin approved none of them');
  // the viewer's own latest approval comes first ("land on your own name"); a deleted account's is not picked for the board
  const mine = siteFacts((await d.store.list<any>(K.rowPrefix)).map((x) => x.value), ROMAN);
  assert.deepEqual([mine.approved[0]!.mine, mine.approved[0]!.completedAt], [true, everyApproved[0]]);
  const rowsNow = (await d.store.list<any>(K.rowPrefix)).map((x) => x.value);
  const newestKey = all.site.approved[0].key;
  const former = siteFacts(rowsNow.map((r) => (r.key === newestKey ? { ...r, credited: { ...r.credited, accountId: 'gone-000001', displayName: 'Former user' } } : r)));
  assert.notEqual(former.approved[0]!.key, newestKey, 'a deleted account is not the name the board lands on');
  assert.equal(former.approved[0]!.newest, false);
  assert.ok(former.approved.some((a) => a.key === newestKey), 'but it stays in the list');
  // a period with no rows in it still carries the site-wide facts (the card used to vanish here)
  const old: any = await pageWithFreeze(d, admin, { period: { quarter: '2020-Q1' } });
  assert.equal(old.counts.total, 0);
  assert.deepEqual(old.site, all.site);
  // a site with ghosts: the card's condition is the site count, not the period's
  const withGhosts = await ready();
  const q: any = await pageWithFreeze(withGhosts, admin, { period: { quarter: '2020-Q1' } });
  assert.deepEqual([q.counts.ghost, q.site.ghost], [0, 11], 'no ghost in that period, but the site has them: no "not reproduced yet" card');
  assert.deepEqual(siteFacts([]), { total: 0, ghost: 0, exceptions: 0, lead: null, waiting: [], approved: [] });
  assert.deepEqual(siteFacts([], ROMAN), { total: 0, ghost: 0, exceptions: 0, lead: null, waiting: [], approved: [] });
});

test('P0 11: a scan that failed says so on the page (phase and sentence), never "not scanned yet"', async () => {
  const store = new MemStore();
  const j = fakeJira(FX);
  j.faults.push({ match: '/rest/servicedeskapi/servicedesk?', status: 403, once: false });
  const d = deps(j, store);
  const p = await runScan(d, { budgetMs: 20_000, force: true });
  assert.equal(p.phase, 'failed');
  const pg: any = await pageWithFreeze(d, admin, {});
  assert.equal(pg.scan.phase, 'failed');
  assert.ok(pg.scan.failure && pg.scan.failure.length > 20, 'a plain sentence');
  assert.equal(pg.health.lastScan, undefined, 'no finished scan: the empty state must read the failure, not "never scanned"');
  assert.equal(pg.counts.total, 0);
});

test('P0 9: the disposition labels are the three the brief names', () => {
  assert.deepEqual(Object.values(DISPOSITIONS).map((x) => x.label), ['Exception', 'Control documented', 'Standard change (pre-approved)']);
  assert.deepEqual(Object.values(DISPOSITIONS).map((x) => x.csv), ['exception', 'control documented', 'standard change (pre-approved)']);
});
