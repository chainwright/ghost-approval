// D10 (build-r3 P0 5, 6, 7): "Approved after it went ahead" and "Implemented with no approval step" end to end from the
// records the scan already reads (no extra Jira call), counted as exceptions everywhere; the first-screen facts never
// show an exception as the "they agree" example and name the most serious real finding; the ghost action (page, MCP
// tool) says a Yes is self-attested and does not clear the row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFixtures, fakeJira, deps, MemStore, type Fx } from './fake.ts';
import { runScan } from '../src/scan.ts';
import { setViewers, siteFacts } from '../src/page.ts';
import { exportFreeze, freezePopulation, pageWithFreeze } from '../src/freeze.ts';
import { setDisposition } from '../src/disposition.ts';
import { classifyApproval } from '../src/mcp.ts';
import { EXCEPTION_VERDICTS, SEVERITY, VERDICT_LABEL } from '../src/core-adapter.ts';
import { APP_BUILD } from '../src/ports.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const ADMIN = '712020:0000aaaa-0000-4000-8000-00000000ad01';
const AUDITOR = '712020:9b2e44a0-0000-4000-8000-0000000000a1';
const ROMAN = '712020:anon-01'; // the credited approver in every fixture
const admin = { accountId: ADMIN, isAdmin: async () => true };
const DAY = 86_400_000;

async function scanAll(d: ReturnType<typeof deps>) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  return p;
}
async function ready(fxs: Fx[], opts: Parameters<typeof fakeJira>[2] = {}) {
  const j = fakeJira(fxs, 20, { people: { [ADMIN]: 'Sam Okafor' }, ...opts });
  const d = deps(j, new MemStore());
  await scanAll(d);
  await setViewers(d, admin, [AUDITOR]);
  return Object.assign(d, { j });
}
const approvedMs = (fx: Fx) => (fx.approvals.body.values as any[]).find((s) => s.finalDecision === 'approved').completedDate.epochMillis as number;
/** The fixture with one more History entry: a move into `status` one day before its approval step was approved. */
function startedEarly(fx: Fx, status = 'Implementing'): Fx {
  const c = structuredClone(fx);
  c.changelog.values.push({ id: '999001', created: new Date(approvedMs(fx) - DAY).toISOString().replace('Z', '+0000'), author: { accountId: '712020:someone-else', displayName: 'Someone Else', accountType: 'atlassian' }, items: [{ field: 'status', fromString: 'Planning', toString: status }] });
  return c;
}

test(`the two D10 rows are exceptions with labels (the build line is checked in d11.test.ts)`, () => {
  assert.match(APP_BUILD, /^0\.\d+\.\d+-d\d+$/);
  for (const v of ['APPROVED_AFTER_START', 'NO_APPROVAL_IMPLEMENTED'] as const) assert.ok(EXCEPTION_VERDICTS.includes(v), v);
  assert.equal(VERDICT_LABEL.APPROVED_AFTER_START, 'Approved after it went ahead');
  assert.equal(VERDICT_LABEL.NO_APPROVAL_IMPLEMENTED, 'Implemented with no approval step');
  assert.ok(SEVERITY.GHOST > SEVERITY.APPROVED_AFTER_START && SEVERITY.APPROVED_AFTER_START > SEVERITY.SELF_APPROVED && SEVERITY.SELF_APPROVED > SEVERITY.NO_APPROVAL_IMPLEMENTED && SEVERITY.NO_APPROVAL_IMPLEMENTED > SEVERITY.CANNOT_DETERMINE);
  assert.doesNotMatch(VERDICT_LABEL.GHOST_NO_SNAPSHOT, /snapshot/, 'plain words on the chip and the row (P0 8)');
});

test('P0 5 end to end: time order and no-approval-step rows come out of the same reads; Exceptions counts them; no extra Jira call', async () => {
  const base = await ready(FX);
  const basePage: any = await pageWithFreeze(base, admin, {});
  assert.equal(basePage.counts.exceptions, 11, 'the 45 real records: 11 ghosts, nothing else');
  assert.equal(basePage.counts.byVerdict.NO_APPROVAL_RECORD, 5);

  // ENGS-31 and ENGS-32 (hand approvals) moved into implementation a day before they were approved; ITO-9641 and
  // ITS-6263 (no approval step) now sit in an implementation-like status; ENGS-68 (not a service request) too.
  const fxs = FX.map((f) => (f.key === 'ENGS-31' ? startedEarly(f) : f.key === 'ENGS-32' ? startedEarly(f, 'Deployed') : f));
  const d = await ready(fxs, { status: { 'ITO-9641': 'Completed', 'ITS-6263': 'Implementing', 'ENGS-68': 'Completed' } });
  assert.equal(d.j.calls.length, base.j.calls.length, 'same number of Jira calls as before: data already read');
  const r31: any = await d.store.get(K.row('ENGS-31'));
  assert.equal(r31.verdict, 'APPROVED_AFTER_START');
  assert.equal(r31.label, 'Approved after it went ahead');
  assert.match(r31.sentence, /^This change first moved into "Implementing" on \d{4}-\d\d-\d\d \d\d:\d\d UTC, and its approval step was approved on \d{4}-\d\d-\d\d \d\d:\d\d UTC: it was approved after it went ahead\.$/);
  assert.equal(r31.credited.displayName, 'Roman P.');
  assert.ok(r31.completedAt, 'still dated by its approval, so it lands in the right period');
  assert.equal(((await d.store.get(K.row('ENGS-32'))) as any).verdict, 'APPROVED_AFTER_START');
  const r9641: any = await d.store.get(K.row('ITO-9641'));
  assert.equal(r9641.verdict, 'NO_APPROVAL_IMPLEMENTED');
  assert.equal(r9641.label, 'Implemented with no approval step');
  assert.equal(r9641.sentence, 'No approval step on this request, and the change is in "Completed": it was implemented with no approval on record.');
  assert.equal(((await d.store.get(K.row('ITS-6263'))) as any).verdict, 'NO_APPROVAL_IMPLEMENTED');
  assert.equal(((await d.store.get(K.row('ENGS-68'))) as any).verdict, 'NO_APPROVAL_RECORD', 'not a service request: no approval record to expect');

  const pg: any = await pageWithFreeze(d, admin, {});
  assert.equal(pg.counts.exceptions, 11 + 2 + 2, '11 ghosts + 2 approved late + 2 implemented with no approval step');
  assert.equal(pg.counts.exceptions, pg.rows.filter((x: any) => EXCEPTION_VERDICTS.includes(x.verdict)).length);
  assert.equal(pg.counts.byVerdict.NO_APPROVAL_RECORD, 3, 'the context bucket shrinks by the two that are now exceptions');
  assert.equal(pg.counts.noRecord, 3);
  assert.equal(pg.counts.byVerdict.PERSON, 20);
  assert.equal(pg.dispositions.needed, 15, 'every exception row waits for the change manager');
  // order: ghosts, then approved late, then implemented with no approval step
  const order = pg.rows.filter((x: any) => EXCEPTION_VERDICTS.includes(x.verdict)).map((x: any) => x.verdict);
  assert.deepEqual([...new Set(order)], ['GHOST', 'GHOST_NO_SNAPSHOT', 'APPROVED_AFTER_START', 'NO_APPROVAL_IMPLEMENTED']);

  // a disposition can be recorded on both new rows, and the frozen file carries the verdict
  for (const k of ['ENGS-31', 'ITO-9641']) {
    const s = await setDisposition(d, admin, { key: k, value: k === 'ITO-9641' ? 'standard_change' : 'exception', reason: 'Checked against the CAB minute of 3 Nov' });
    assert.equal(s.ok, true, k);
  }
  const refuse = await setDisposition(d, admin, { key: 'ENGS-68', value: 'exception', reason: 'not an exception row' });
  assert.equal(refuse.ok, false);
  assert.match(refuse.sentence, /approved after it went ahead, self-approved, implemented with no approval step/);
  const fz: any = await freezePopulation(d, admin, {});
  assert.equal(fz.ok, true);
  const ex: any = await exportFreeze(d, admin, { id: fz.freeze.id, format: 'csv' });
  assert.match(ex.content, /\r\nENGS-31,APPROVED_AFTER_START,Roman P\.,/);
  assert.match(ex.content, /\r\nITO-9641,NO_APPROVAL_IMPLEMENTED,/);
  assert.match(ex.content, /standard change \(pre-approved\),Checked against the CAB minute of 3 Nov/);
});

test('P0 5: a standard-change request type turns "implemented with no approval step" into Standard (the admin\'s one-click answer)', async () => {
  const j = fakeJira(FX, 20, { status: { 'ITO-9641': 'Completed' } });
  const d = deps(j, new MemStore());
  await d.store.set(K.config, { periodDays: null, maxIssues: 2000, standardRequestTypes: ['108'] });
  await scanAll(d);
  assert.equal(((await d.store.get(K.row('ITO-9641'))) as any).verdict, 'STANDARD');
});

test('P0 7: an exception row is never the "here they agree" example on the first screen; P0 6: the first screen names the most serious real finding', async () => {
  const noGhosts = FX.filter((f) => f.expectedClass !== 'ghost');
  // every hand approval reported by its own approver → all 22 are Self-approved: nothing agrees cleanly
  const allSelf = await ready(noGhosts, { reporter: () => ROMAN });
  const p1: any = await pageWithFreeze(allSelf, admin, {});
  assert.equal(p1.counts.byVerdict.SELF_APPROVED, 22);
  assert.deepEqual(p1.site.approved, [], 'no self-approved change is offered as the board\'s matching example');
  assert.equal(p1.site.ghost, 0);
  assert.equal(p1.site.exceptions, 22);
  assert.equal(p1.site.lead.verdict, 'SELF_APPROVED');
  assert.match(p1.site.lead.sentence, /also reported this change/);
  // one of them was also approved after it went ahead: that is the more serious finding, and it leads
  const fxs = noGhosts.map((f) => (f.key === 'ENGS-44' ? startedEarly(f) : f));
  const mixed = await ready(fxs, { reporter: (k) => (k === 'ENGS-31' ? ROMAN : '712020:dana'), status: { 'ITO-9641': 'Completed' } });
  const p2: any = await pageWithFreeze(mixed, admin, { period: { quarter: '2020-Q1' } });
  assert.equal(p2.counts.total, 0, 'an empty period in view');
  assert.deepEqual([p2.site.lead.key, p2.site.lead.verdict], ['ENGS-44', 'APPROVED_AFTER_START'], 'site-wide, whatever period is picked');
  assert.equal(p2.site.exceptions, 3);
  for (const a of p2.site.approved) {
    const row: any = await mixed.store.get(K.row(a.key));
    assert.equal(row.verdict, 'PERSON', `${a.key} is a clean match`);
    assert.ok(!['ENGS-31', 'ENGS-44'].includes(a.key));
  }
  // with ghosts on the site, a ghost leads
  const withGhosts = await ready(FX, { reporter: () => ROMAN });
  const p3: any = await pageWithFreeze(withGhosts, admin, {});
  assert.equal(p3.site.lead.verdict, 'GHOST');
  // a clean site has no lead
  const rows = (await allSelf.store.list<any>(K.rowPrefix)).map((x) => x.value).filter((r) => r.verdict === 'NO_APPROVAL_RECORD');
  assert.equal(siteFacts(rows).lead, null);
});

test('P0 7: the ghost action on the page and from the MCP tool says a Yes is self-attested and does not clear it', async () => {
  const d = await ready(FX);
  const pg: any = await pageWithFreeze(d, admin, {});
  const ghosts = pg.rows.filter((r: any) => r.red);
  assert.equal(ghosts.length, 11);
  for (const g of ghosts) assert.match(g.action, /If the answer is no, open an exception item\. A Yes is self-attested and does not clear it: the change manager still records a disposition\.$/);
  const out = JSON.parse(await classifyApproval(d, { issueKey: ghosts[0].key }, { principal: { accountId: ADMIN } }, async () => true));
  assert.match(out.action, /A Yes is self-attested and does not clear it/);
  assert.doesNotMatch(out.action, /No further action/i);
});

test('P0 7: the freeze box says what the fingerprint covers, and the numbers it names are the code\'s own', async () => {
  const { readFileSync } = await import('node:fs');
  const { CSV_COLUMNS, FP_COLUMNS, FINGERPRINT_METHOD } = await import('../src/period.ts');
  const aud = readFileSync(new URL('../ui/src/audit.js', import.meta.url), 'utf8');
  assert.equal(CSV_COLUMNS.length, 26); // D15: + the four rule-candidate columns, after every older column
  assert.equal(FP_COLUMNS.v3, 13);
  assert.match(aud, /the first 13 of the 26 columns of every row/);
  assert.doesNotMatch(aud, /fingerprint of all of it/);
  // D13 (r4 P0 4): that sentence was false (the credited person's display name is column 3 of the 13); test/d13.test.ts checks the new one against the code.
  assert.doesNotMatch(aud, /The scan time, display names, sentences and self-attested answers are not in the fingerprint/);
  // the header fields the sentence lists are the ones the method hashes; the scan time is not among them
  for (const f of ['period_from', 'period_to', 'jql', 'request_type_ids', 'count', 'truncated', 'complete', 'frozen_by_account_id', 'frozen_at']) assert.ok(FINGERPRINT_METHOD.includes(f), f);
  // D16: the v5 header names rows_read ("of the scanned population … the last finished scan"); it still holds no scan time or scan id
  assert.ok(!/scan(ned)?[ _](time|at|id)|scan_/i.test(FINGERPRINT_METHOD.split('Then one line per row')[0] ?? ''), 'no scan time in the hashed header');
  assert.ok(FINGERPRINT_METHOD.includes('rows_read') && FINGERPRINT_METHOD.includes('period_closed'));
});

test('P0 4: the skill names the measured production tool name and the two new verdicts', async () => {
  const { readFileSync } = await import('node:fs');
  const skill = readFileSync(new URL('../skills/sweep-ghost-approvals/SKILL.md', import.meta.url), 'utf8');
  assert.match(skill, /on a production install it is `classify-approval`, and on a development install it is `classify-approval_development`/);
  assert.match(skill, /`APPROVED_AFTER_START`/); assert.match(skill, /`NO_APPROVAL_IMPLEMENTED`/);
  assert.match(skill, /A ghost is not closed by the credited person saying "Yes, this was me"/);
});

test('fresh site: no Approvals field, or no change request type, is a setup state, not a failure; a read that fails stays a failure', async () => {
  const { FIELDS } = await import('./fake.ts');
  const { setupOf, SETUP_COPY } = await import('../src/scan.ts');
  // 1. a brand-new site: the field list has no Approvals field
  const j1 = fakeJira(FX, 20); j1.faults.push({ match: '/rest/api/3/field', status: 200, body: FIELDS.filter((x) => x.name !== 'Approvals'), once: false });
  const d1 = deps(j1, new MemStore());
  const p1 = await runScan(d1, { budgetMs: 60_000, force: true });
  assert.equal(p1.phase, 'failed');
  assert.equal(p1.sentence, SETUP_COPY.no_approvals_field);
  assert.doesNotMatch(p1.sentence, /fail|error|could not/i);
  const pg1: any = await pageWithFreeze(d1, admin, {});
  assert.deepEqual([pg1.scan.phase, pg1.scan.setup], ['failed', 'no_approvals_field']);
  assert.equal(pg1.counts.total, 0);
  assert.equal(j1.calls.filter((c) => c.path.includes('/search/jql') || c.path.includes('/approval')).length, 0, 'nothing was read, nothing is shown as checked');
  // 2. approvals exist, but no request type reads like a change
  const j2 = fakeJira(FX, 20);
  j2.faults.push({ match: '/rest/servicedeskapi/servicedesk/1/requesttype', status: 200, body: { values: [{ id: '102', name: 'Get support', issueTypeId: '10007' }], isLastPage: true }, once: false });
  j2.faults.push({ match: '/rest/servicedeskapi/servicedesk/4/requesttype', status: 200, body: { values: [], isLastPage: true }, once: false });
  const d2 = deps(j2, new MemStore());
  await runScan(d2, { budgetMs: 60_000, force: true });
  const pg2: any = await pageWithFreeze(d2, admin, {});
  assert.deepEqual([pg2.scan.phase, pg2.scan.setup], ['failed', 'no_change_types']);
  // 3. real failures stay failures: the service spaces or the fields can't be read
  const j3 = fakeJira(FX, 20); j3.faults.push({ match: '/rest/servicedeskapi/servicedesk?', status: 500, once: false });
  const d3 = deps(j3, new MemStore());
  await runScan(d3, { budgetMs: 60_000, force: true });
  const pg3: any = await pageWithFreeze(d3, admin, {});
  assert.deepEqual([pg3.scan.phase, pg3.scan.setup], ['failed', null]);
  assert.match(pg3.scan.failure, /can't list the service spaces/);
  const j4 = fakeJira(FX, 20); j4.faults.push({ match: '/rest/api/3/field', status: 503, once: false });
  const d4 = deps(j4, new MemStore());
  await runScan(d4, { budgetMs: 60_000, force: true });
  const pg4: any = await pageWithFreeze(d4, admin, {});
  assert.deepEqual([pg4.scan.phase, pg4.scan.setup], ['failed', null]);
  assert.match(pg4.scan.failure, /can't read this site's fields right now/);
  // 4. a state stored by an older build (no `setup` field) is recognised by its sentence
  assert.equal(setupOf({ phase: 'failed', failure: 'This site has no Approvals field, so there is no approval record to read.' }), 'no_approvals_field');
  assert.equal(setupOf({ phase: 'failed', failure: 'Not measured this time: Jira did not return the population. The schedule retries.' }), null);
  // 5. once the site is set up, "Scan again" reads it
  j1.faults.length = 0;
  let p; let n = 0;
  do { p = await runScan(d1, { budgetMs: 60_000, force: n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  assert.equal(p.phase, 'done');
  assert.equal(((await pageWithFreeze(d1, admin, {})) as any).scan.setup, null);
});
