// D19 (judges' round 6, P0 3; hound ADV-05-3). The app stores account ids and display names (who Jira credits, every
// approver, who recorded a disposition, who froze, who answered, the viewer and change-manager lists). Atlassian's user
// privacy guide: "All apps storing personal data must report user personal data, using the Personal data reporting API",
// and for an account that comes back "closed" or "updated" the app erases what it holds or reads it again. Until
// 0.18.0-d18 the app reported nothing and had no way to drop a name.
//   - src/privacy.ts collects every stored account id, reports them once per 7-day cycle (the guide's default; the
//     profile-visibility page of 2026-12-02 says "every 15 days", so 7 covers both), and erases the names of the accounts
//     Atlassian names: the name cache, the live rows (deleted, so the hourly scan that follows reads them again from
//     Jira), the names beside dispositions, answers, the rules file and "frozen by". Account ids stay.
//   - Frozen populations are evidence and their fingerprint covers the credited display name, so a freeze is not
//     rewritten; the state says how many frozen rows still name the account.
//   - The call needs the scope report:personal-data. The manifest does not ask for it yet (a sixth scope is a major
//     version and a new consent on every install; the owner decides). Without the scope the port is absent and the app
//     calls nothing and says "off".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadFixtures, fakeJira, deps, MemStore } from './fake.ts';
import { runScan } from '../src/scan.ts';
import { pageData, rowDetail, setViewers } from '../src/page.ts';
import { freezePopulation, exportFreeze } from '../src/freeze.ts';
import { setDisposition, type StoredDisposition } from '../src/disposition.ts';
import { fingerprint, fpHeaderOf, loadFrozenRows } from '../src/period.ts';
import { APP_BUILD, type PersonalDataUpdate } from '../src/ports.ts';
import { K } from '../src/keys.ts';
import { NAME_MS, namesFor } from '../src/people.ts';
import { REPORT_CYCLE_MS, reportCycle, storedAccounts, privacyWords, type PrivacyState } from '../src/privacy.ts';

const FX = loadFixtures();
const ADMIN = '712020:0000aaaa-0000-4000-8000-00000000ad01';
const MANAGER = '712020:5a7c1d22-0000-4000-8000-0000000000c3';
const VIEWER = '712020:77777777-0000-4000-8000-0000000000e5';
const admin = { accountId: ADMIN, isAdmin: async () => true };
const manager = { accountId: MANAGER, isAdmin: async () => false };

async function scanAll(d: ReturnType<typeof deps>) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  return p;
}
type Reported = { accountId: string; updatedAt: string }[];
/** A site with a scan, a viewer, a change manager who recorded one disposition, and one frozen population. `answer` is
 *  what Atlassian's reporting API says back. */
async function site(answer: (a: Reported) => PersonalDataUpdate[] | Promise<PersonalDataUpdate[]> = () => [], withPort = true) {
  const j = fakeJira(FX, 100, { users: { [MANAGER]: 'Dana Ortiz', [ADMIN]: 'Sam Okafor' } });
  const d = deps(j, new MemStore());
  await scanAll(d);
  await setViewers(d, admin, [VIEWER]);
  await d.store.set(K.managers, { accountIds: [MANAGER] });
  const r: any = await setDisposition(d, manager, { key: 'ENGS-40', value: 'exception', reason: 'Rule ran as the approver; no CAB minute.' });
  assert.equal(r.ok, true, r.sentence);
  const fr: any = await freezePopulation(d, admin, { period: null });
  assert.equal(fr.ok, true, fr.sentence);
  const reports: Reported[] = [];
  const dd = Object.assign(d, { j, reports, freeze: fr.freeze });
  if (withPort) (dd as any).reportPersonalData = async (a: Reported) => { reports.push(a); return answer(a); };
  return dd;
}
const credited = async (d: Awaited<ReturnType<typeof site>>) => ((await d.store.get<any>(K.row('ENGS-40')))!.credited.accountId as string);

test('build is 0.19.0-d19 or later', () => {
  const m = /^0\.(\d+)\.0-d(\d+)$/.exec(APP_BUILD);
  assert.ok(m && Number(m[1]) >= 19 && m[1] === m[2], APP_BUILD);
});

test('P0 3: every stored account id is collected once, with the time the app last stored something about it', async () => {
  const d = await site();
  const acc = await storedAccounts(d);
  const ids = acc.map((a) => a.accountId);
  assert.equal(new Set(ids).size, ids.length, 'no account twice');
  for (const must of [await credited(d), MANAGER, ADMIN, VIEWER]) assert.ok(ids.includes(must), `missing ${must}`);
  for (const a of acc) { assert.match(a.accountId, /^[A-Za-z0-9:_-]{1,128}$/); assert.match(a.updatedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/, 'RFC 3339'); }
  // every approver Jira named on a stored row is in the report
  const rows = (await d.store.list<any>(K.rowPrefix)).map((x) => x.value);
  for (const r of rows) for (const s of r.approvers ?? []) for (const v of s.votes) assert.ok(ids.includes(v.accountId), `approver of ${r.key}`);
});

test('P0 3: one report per 7-day cycle; nothing to erase leaves the storage as it was', async () => {
  const d = await site();
  const before = JSON.stringify([...d.store.m.entries()].filter(([k]) => k !== K.privacy));
  const s1 = await reportCycle(d);
  assert.equal(s1.outcome, 'reported');
  assert.equal(d.reports.length, 1);
  assert.equal(s1.reported, d.reports[0]!.length);
  assert.ok(s1.reported! >= 4);
  assert.equal(JSON.stringify([...d.store.m.entries()].filter(([k]) => k !== K.privacy)), before, 'a report with no closed or updated account changes nothing');
  await reportCycle(d);
  assert.equal(d.reports.length, 1, 'not again inside the cycle');
  await d.sleep(REPORT_CYCLE_MS + 1000);
  const s3 = await reportCycle(d);
  assert.equal(d.reports.length, 2, 'again after 7 days');
  assert.equal(s3.outcome, 'reported');
  assert.equal(REPORT_CYCLE_MS, 7 * 86_400_000);
});

test('P0 3: a closed account. Its names go from the cache, the disposition and the unhashed cells of a freeze; ids stay; the freeze still verifies', async () => {
  const d = await site((a) => a.filter((x) => x.accountId === MANAGER).map((x) => ({ accountId: x.accountId, status: 'closed' as const })));
  assert.equal((await d.store.get<any>(K.people)).names[MANAGER], 'Dana Ortiz');
  const s = await reportCycle(d);
  assert.deepEqual([s.outcome, s.closed, s.updated], ['reported', 1, 0]);
  assert.equal((await d.store.get<any>(K.people))?.names?.[MANAGER], undefined, 'name cache');
  const disp = (await d.store.get<StoredDisposition>(K.disp('ENGS-40')))!;
  assert.deepEqual([disp.by.accountId, disp.by.displayName, disp.value], [MANAGER, '', 'exception'], 'the decision and the id stay; the name goes');
  const fz = (await d.store.get<any>(K.freezeIndex)).freezes[0];
  // The freeze is evidence: untouched, and its nine-line recompute still prints the stored fingerprint.
  const rows = await loadFrozenRows(d, fz);
  assert.equal(fingerprint(rows, fpHeaderOf(fz)), d.freeze.fingerprint);
  // The two names a freeze keeps outside its fingerprint go as well; the hashed id beside them stays.
  const frozen40 = rows.find((x) => x.key === 'ENGS-40')!;
  assert.deepEqual([frozen40.dispositionBy, frozen40.dispositionByAccountId], ['', MANAGER]);
  assert.equal(s.frozenRows, undefined, 'the manager is credited on no frozen row');
  assert.equal(JSON.stringify(s).includes('Dana Ortiz'), false, 'the state itself holds no name');
  // Jira is asked again when the row is next shown (it answers "Former user" for a closed account; here the fake still knows the name).
  d.j.calls.length = 0;
  const shown = ((await rowDetail(d, admin, 'ENGS-40')) as any).row.disposition;
  assert.equal(shown.byAccountId, MANAGER);
  assert.equal(d.j.calls.filter((c) => c.path.startsWith('/rest/api/3/user?accountId=')).length, 1);
});

test('P0 3: an updated account that Jira credits. Its rows are dropped and the scan that follows reads them again; frozen rows that name it are counted, not rewritten', async () => {
  let who = '';
  const d = await site((a) => a.filter((x) => x.accountId === who).map((x) => ({ accountId: x.accountId, status: 'updated' as const })));
  who = await credited(d);
  const mine = (await d.store.list<any>(K.rowPrefix)).filter((x) => JSON.stringify(x.value).includes(who)).map((x) => x.value.key);
  assert.ok(mine.includes('ENGS-40'));
  const s = await reportCycle(d);
  assert.deepEqual([s.closed, s.updated], [0, 1]);
  assert.equal(await d.store.get(K.row('ENGS-40')), undefined, 'the stored row (name, sentence with the name) is gone');
  assert.ok((s.frozenRows ?? 0) >= 1, 'frozen rows naming the account are counted');
  const csv: string = ((await exportFreeze(d, admin, { id: d.freeze.id, format: 'csv' })) as any).content;
  assert.ok(csv.includes(d.freeze.fingerprint), 'the freeze is as it was');
  // What index.ts does next in the same hourly run: the scan reads the dropped rows again.
  await scanAll(d);
  const again = await d.store.get<any>(K.row('ENGS-40'));
  assert.equal(again.credited.accountId, who);
  const pg: any = await pageData(d, admin);
  assert.equal(pg.unread, null, 'nothing is left unread after that scan');
  assert.equal(pg.rows.find((x: any) => x.key === 'ENGS-40').disposition.byAccountId, MANAGER, 'the disposition of the row is still there');
});

test('P0 3: without the scope there is no port. The app calls nothing, erases nothing and says so', async () => {
  const d = await site(() => [], false);
  const before = JSON.stringify([...d.store.m.entries()]);
  const s = await reportCycle(d);
  assert.equal(s.outcome, 'off');
  assert.match(s.sentence, /report:personal-data/);
  assert.equal(JSON.stringify([...d.store.m.entries()].filter(([k]) => k !== K.privacy)), JSON.stringify(JSON.parse(before).filter(([k]: [string]) => k !== K.privacy)));
  assert.match(privacyWords(s), /not reported/i);
});

test('P0 3: a refused or failed report erases nothing, is said, and is tried again on the next hourly run, not a week later', async () => {
  let fail = true;
  const d = await site(() => { if (fail) throw Object.assign(new Error('raw text that must not reach a user'), { status: 403 }); return []; });
  const s = await reportCycle(d);
  assert.equal(s.outcome, 'failed');
  assert.equal(JSON.stringify(s).includes('raw text'), false);
  assert.equal((await d.store.get<any>(K.people)).names[MANAGER], 'Dana Ortiz');
  fail = false;
  const s2 = await reportCycle(d);
  assert.equal(s2.outcome, 'reported');
  assert.equal(d.reports.length, 2);
});

test('P0 3: the page tells a Jira admin, and only an admin, what the last report did', async () => {
  const d = await site();
  await reportCycle(d);
  const pg: any = await pageData(d, admin);
  assert.match(pg.privacy, /Reported \d+ account ids to Atlassian/);
  const pm: any = await pageData(d, manager);
  assert.equal(pm.privacy, null);
  const st = (await d.store.get<PrivacyState>(K.privacy))!;
  assert.equal(st.outcome, 'reported');
});

test('P0 3: the name cache. A name is kept 7 days, then asked of Jira again; a name Jira no longer gives is dropped; a name cached by 0.18.0-d18 (no time) is asked again once', async () => {
  const users: Record<string, string> = { [MANAGER]: 'Dana Ortiz' };
  const j = fakeJira(FX, 100, { users });
  const d = deps(j, new MemStore());
  const asks = () => j.calls.filter((c) => c.path.startsWith('/rest/api/3/user?accountId=')).length;
  assert.equal((await namesFor(d, [MANAGER])).get(MANAGER), 'Dana Ortiz');
  await namesFor(d, [MANAGER]);
  assert.equal(asks(), 1, 'from the cache inside 7 days');
  await d.sleep(NAME_MS + 1000);
  users[MANAGER] = 'Dana Ortiz-Reyes';
  assert.equal((await namesFor(d, [MANAGER])).get(MANAGER), 'Dana Ortiz-Reyes', 'after 7 days the current name');
  assert.equal(asks(), 2);
  await d.sleep(NAME_MS + 1000);
  delete users[MANAGER];
  assert.equal((await namesFor(d, [MANAGER])).get(MANAGER), undefined, 'Jira gives no name any more: none is shown');
  assert.equal((await d.store.get<any>(K.people)).names[MANAGER], undefined, 'and none is kept');
  await d.store.set(K.people, { names: { [ADMIN]: 'Sam Okafor' } }); // as 0.18.0-d18 stored it
  users[ADMIN] = 'Sam Okafor';
  const n0 = asks();
  assert.equal((await namesFor(d, [ADMIN])).get(ADMIN), 'Sam Okafor');
  await namesFor(d, [ADMIN]);
  assert.equal(asks(), n0 + 1, 'asked once, then it has a time');
});

test('P0 3 (D21): the manifest has exactly six scopes, the sixth report:personal-data, and no egress; the deploy stamp carries the scope list the port is switched by', () => {
  const m = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const scopes = m.slice(m.indexOf('permissions:'), m.indexOf('app:\n')).split('\n').filter((l) => /^\s+- /.test(l)).map((l) => l.trim().slice(2));
  assert.deepEqual(scopes, ['read:jira-work', 'read:jira-user', 'read:servicedesk-request', 'storage:app', 'write:jira-work', 'report:personal-data']);
  assert.equal(/external:/.test(m), false);
  assert.match(m, /#\s+report:personal-data\s+Atlassian's personal data reporting API/, 'the manifest comment says what the sixth scope is for');
  assert.doesNotMatch(m, /Not requested: report:personal-data/);
  const stamp = readFileSync(new URL('../scripts/stamp.mjs', import.meta.url), 'utf8');
  assert.match(stamp, /scopes/);
  const forge = readFileSync(new URL('../src/forge.ts', import.meta.url), 'utf8');
  assert.match(forge, /report:personal-data/);
  assert.match(forge, /reportPersonalData/);
});
