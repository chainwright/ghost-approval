// D18 (found while re-shooting on the Free site, 2026-12-02 03:02–03:05; judges' round 5, P0 8).
// 1. The live watch missed a request type created after the last scan. SC-1 was approved by a rule 2 s after a comment,
//    and the open page did not list it for 90 s: the trigger's live path asked "is this change in the population?" of
//    the LAST SCAN's stored request-type list, which was written before the request type existed. On a judge's first
//    run (create the request type, raise a request, comment) the page stayed silent until "Scan now". The live path now
//    resolves the population at the event: the configured or default rule over the request-type catalogue, read again
//    from Jira when the change's request type is not in the cached one. A population that changed gets a real scan.
// 2. Whoever records a disposition or freezes a population was shown as "account id … (no display name on record)"
//    unless they happened to have reported a work item. The app now asks Jira's user API (scope read:jira-user).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadFixtures, fakeJira, deps, rawEvent, MemStore, type FakeOpts } from './fake.ts';
import { handleUpdated } from '../src/snapshot.ts';
import { runScan, classifyLive, shouldClassifyLive } from '../src/scan.ts';
import * as scanMod from '../src/scan.ts';
import * as peopleMod from '../src/people.ts';
import { pageData, pulse, rowDetail, setViewers } from '../src/page.ts';
import { exportFreeze, freezePopulation } from '../src/freeze.ts';
import { setDisposition, type StoredDisposition } from '../src/disposition.ts';
import { loadCatalog } from '../src/settings.ts';
import { CSV_COLUMNS, FP_VERSION, fingerprint, fpHeaderOf, loadFrozenRows } from '../src/period.ts';
import { APP_BUILD } from '../src/ports.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const ADMIN = '712020:0000aaaa-0000-4000-8000-00000000ad01';
const MANAGER = '712020:5a7c1d22-0000-4000-8000-0000000000c3';
const admin = { accountId: ADMIN, isAdmin: async () => true };
const manager = { accountId: MANAGER, isAdmin: async () => false };

type Rt = { id: string; name: string; issueTypeId: string };
const APPROVALS_TYPE = '10021';
const A_CHANGE: Rt = { id: '27', name: 'Request a change', issueTypeId: APPROVALS_TYPE };

/** A Free site as the D17 walk left it: service requests, plus "Service request with approvals". `rts` is the list of
 *  request types Jira serves; a test adds to it to "create" a request type after a scan. Every fixture change sits on
 *  request type 27 unless `rt` says otherwise. */
function freeSite(rts: Rt[], opts: FakeOpts = {}) {
  const rt: Record<string, { id: string; name: string }> = Object.fromEntries(FX.map((f) => [f.key, { id: '27', name: 'Request a change' }]));
  const it: Record<string, string> = Object.fromEntries(FX.map((f) => [f.key, APPROVALS_TYPE]));
  const rtMap = { ...rt, ...(opts.rt ?? {}) };
  const j = Object.assign(fakeJira(FX, 100, { ...opts, rt: rtMap, it: { ...it, ...(opts.it ?? {}) } }), { rtMap });
  j.faults.push({ match: '/rest/api/3/issuetype', status: 200, once: false, body: [
    { id: '10020', name: '[System] Service request', untranslatedName: '[System] Service request' },
    { id: APPROVALS_TYPE, name: '[System] Service request with approvals', untranslatedName: '[System] Service request with approvals' },
    { id: '10002', name: 'Task' }] });
  j.faults.push({ match: '/rest/servicedeskapi/servicedesk?', status: 200, once: false, body: { values: [{ id: '2', projectKey: 'ENGS' }], isLastPage: true } });
  j.faults.push({ match: '/rest/servicedeskapi/servicedesk/2/requesttype', status: 200, once: false, body: { values: rts, isLastPage: true } });
  return j;
}
async function scanAll(d: ReturnType<typeof deps>, force = true) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: force && n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  return p;
}
/** What index.ts does on avi:jira:updated:issue: snapshot, the gate, then the live path. On a build before D18 there is
 *  no liveGate; the old gate stands in, so these tests fail there on what the app did, not on a missing name. */
async function onEvent(d: ReturnType<typeof deps>, ev: any, scanBudgetMs = 15_000) {
  const r = await handleUpdated(ev, d);
  const state = await d.store.get<any>(K.scanState);
  const gate = (scanMod as any).liveGate ?? (async (_d: unknown, o: string, e: any, s: any) => shouldClassifyLive(o, e, s));
  const go: boolean = await gate(d, r.outcome, ev, state);
  return { outcome: r.outcome, go, live: go ? await (classifyLive as any)(d, r.key!, { scanBudgetMs }) : null };
}
const catalogReads = (j: ReturnType<typeof fakeJira>, from = 0) => j.calls.slice(from).filter((c) => c.path === '/rest/api/3/issuetype').length;
const searches = (j: ReturnType<typeof fakeJira>, from = 0) => j.calls.slice(from).filter((c) => c.path === '/rest/api/3/search/jql' && /^issuetype in/.test(String(c.body?.jql ?? ''))).length;

test('build is 0.18.0-d18 or later', () => {
  assert.match(APP_BUILD, /^0\.(1[8-9]|[2-9]\d)\.\d+-d(1[8-9]|[2-9]\d)$/);
});

// ---- 1. the live watch and a request type the last scan did not know ----

test('P0: a request type created after the last scan. Its first approval is on the page by itself: classified, listed, scanned, no "Scan now"', async () => {
  const rts: Rt[] = [{ id: '20', name: 'Get IT help', issueTypeId: '10020' }, A_CHANGE];
  // ENGS-56 is the request the judge raises later, in a request type that does not exist yet (id 31).
  const j = freeSite(rts, { rt: { 'ENGS-56': { id: '31', name: 'Request a change' } } });
  const d = deps(j);
  assert.equal((await scanAll(d)).phase, 'done');
  const s0: any = await d.store.get(K.scanState);
  assert.deepEqual(s0.requestTypeIds, ['27']);
  assert.ok(!(await d.store.get<any>(K.ledger)).keys.includes('ENGS-56'));
  const pg0: any = await pageData(d, admin);
  assert.ok(!pg0.rows.some((x: any) => x.key === 'ENGS-56'));

  // The judge: a new request type "Request a change" on the same work type, a request, a comment. The rule approves.
  rts.push({ id: '31', name: 'Request a change', issueTypeId: APPROVALS_TYPE });
  const n0 = j.calls.length;
  const out = await onEvent(d, rawEvent(FX.find((f) => f.key === 'ENGS-56')!));
  assert.equal(out.outcome, 'stored');
  assert.equal(out.go, true);
  assert.equal(out.live.reason, 'ok', 'the change is in the default population as Jira has it now');
  assert.equal(out.live.row.verdict, 'GHOST');
  assert.equal(out.live.admitted, true);

  // what the open page gets, with nobody pressing anything
  const p: any = await pulse(d, admin);
  assert.equal(p.live.key, 'ENGS-56');
  const pg1: any = await pageData(d, admin);
  assert.ok(pg1.rows.some((x: any) => x.key === 'ENGS-56' && x.red), 'listed');
  assert.equal(pg1.counts.ghost, pg0.counts.ghost + 1);
  assert.equal(pg1.unread, null);
  assert.match(pg1.population, /Request a change, Request a change\./, 'the population sentence names both request types');

  // the population changed, so the app scanned it again by itself: one catalogue read, one scan
  const s1: any = await d.store.get(K.scanState);
  assert.notEqual(s1.id, s0.id);
  assert.equal(s1.phase, 'done');
  assert.deepEqual([...s1.requestTypeIds].sort(), ['27', '31']);
  assert.deepEqual([...(await d.store.get<any>(K.health)).lastScan.requestTypeIds].sort(), ['27', '31']);
  assert.equal(catalogReads(j, n0), 1, 'exactly one read of the request-type catalogue');
  assert.equal(searches(j, n0), 1, 'exactly one population search');
  // two pulses: the approval (the page opens its boards), then a quiet one when the list is complete
  assert.equal(p.live.seq, 2);
  assert.equal(p.live.quiet, true);
  assert.equal(p.live.after, 1);

  // the next approval in that request type is the cheap path again: no catalogue read, no search
  const n1 = j.calls.length;
  assert.equal((await (classifyLive as any)(d, 'ENGS-56')).reason, 'ok');
  assert.deepEqual(j.calls.slice(n1).map((c) => c.path.replace(/\?.*/, '')), ['/rest/api/3/issue/ENGS-56', '/rest/servicedeskapi/request/ENGS-56/approval', '/rest/api/3/issue/ENGS-56/changelog']);
});

test('P0: the first run. The last scan found nothing to scan (or never ran); the request type is made afterwards, and its first approval still lands on the page', async () => {
  for (const scanFirst of [true, false]) {
    const rts: Rt[] = [{ id: '20', name: 'Get IT help', issueTypeId: '10020' }];
    const j = freeSite(rts);
    const d = deps(j);
    if (scanFirst) {
      assert.equal((await scanAll(d)).phase, 'failed');
      assert.equal(((await pageData(d, admin)) as any).scan.setup, 'no_change_types');
    }
    rts.push(A_CHANGE);
    const out = await onEvent(d, rawEvent(FX.find((f) => f.key === 'ENGS-56')!));
    assert.equal(out.go, true, `the gate lets an approval through with ${scanFirst ? 'a setup state' : 'no scan state'}`);
    assert.equal(out.live.reason, 'ok');
    assert.equal(out.live.row.verdict, 'GHOST');
    const pg: any = await pageData(d, admin);
    assert.equal(pg.scan.phase, 'done');
    assert.equal(pg.scan.setup, null, 'the setup state is over');
    assert.ok(pg.rows.some((x: any) => x.key === 'ENGS-56' && x.red));
    assert.equal(((await pulse(d, admin)) as any).live.key, 'ENGS-56');
  }
});

test('P0: the cost is bounded. A known request type costs nothing extra; an unknown one costs one catalogue read, once; never more than 6 reads in 10 minutes', async () => {
  const rts: Rt[] = [{ id: '20', name: 'Get IT help', issueTypeId: '10020' }, A_CHANGE];
  const j = freeSite(rts);
  const d = deps(j);
  await scanAll(d);
  const s0: any = await d.store.get(K.scanState);
  const setRt = (key: string, v: { id: string; name: string }) => { j.rtMap[key] = v; };

  // known: issue, approvals, History. Nothing else.
  let n = j.calls.length;
  assert.equal((await (classifyLive as any)(d, 'ENGS-57')).reason, 'ok');
  assert.equal(catalogReads(j, n) + searches(j, n), 0);

  // a new request type on the approvals work type whose name does not read like a change: one read, then it is known
  rts.push({ id: '32', name: 'New laptop', issueTypeId: APPROVALS_TYPE });
  setRt('ENGS-58', { id: '32', name: 'New laptop' });
  n = j.calls.length;
  assert.equal((await (classifyLive as any)(d, 'ENGS-58')).reason, 'other_request_type');
  assert.equal(catalogReads(j, n), 1, 'the catalogue is read once for a request type the app has not seen');
  n = j.calls.length;
  assert.equal((await (classifyLive as any)(d, 'ENGS-58')).reason, 'other_request_type');
  assert.equal(catalogReads(j, n), 0, 'and not again');
  assert.equal(searches(j), 1, 'no scan was started for it');
  assert.equal((await d.store.get<any>(K.scanState)).id, s0.id);
  assert.equal(((await pulse(d, admin)) as any).live.key, 'ENGS-57', 'no pulse for a change outside the population');

  // a request type Jira does not list at all (deleted, or hidden from the app): asked once, then remembered
  setRt('ENGS-58', { id: '99', name: 'Gone' });
  n = j.calls.length;
  await (classifyLive as any)(d, 'ENGS-58');
  await (classifyLive as any)(d, 'ENGS-58');
  await (classifyLive as any)(d, 'ENGS-58');
  assert.equal(catalogReads(j, n), 1);

  // a burst of unknown request types: capped
  n = j.calls.length;
  for (let i = 0; i < 12; i++) { setRt('ENGS-58', { id: String(900 + i), name: 'Gone' }); await (classifyLive as any)(d, 'ENGS-58'); }
  const burst = catalogReads(j, 0) - 1; // minus the scan's own read
  assert.ok(burst <= 6, `at most 6 live catalogue reads in 10 minutes, got ${burst}`);
  assert.ok(catalogReads(j, n) >= 1 && catalogReads(j, n) <= 4);
});

test('P0: the admin\'s own choice still decides. A new change-like request type stays out while request types are ticked by hand, and comes in once it is ticked', async () => {
  const rts: Rt[] = [{ id: '20', name: 'Get IT help', issueTypeId: '10020' }, A_CHANGE];
  const j = freeSite(rts, { rt: { 'ENGS-56': { id: '31', name: 'Request a change' } } });
  const d = deps(j);
  await d.store.set(K.config, { changeRequestTypes: ['27'] });
  await scanAll(d);
  const s0: any = await d.store.get(K.scanState);
  rts.push({ id: '31', name: 'Request a change', issueTypeId: APPROVALS_TYPE });
  const out = await onEvent(d, rawEvent(FX.find((f) => f.key === 'ENGS-56')!));
  assert.equal(out.live.reason, 'other_request_type');
  assert.equal(out.live.admitted, false);
  assert.equal(((await pulse(d, admin)) as any).live, null);
  assert.equal((await d.store.get<any>(K.scanState)).id, s0.id, 'no scan');
  // Settings: the admin ticks it (saveSettings reads the catalogue and stores the choice); no scan is pressed
  await loadCatalog(d, true);
  await d.store.set(K.config, { changeRequestTypes: ['27', '31'] });
  const again = await (classifyLive as any)(d, 'ENGS-56', { scanBudgetMs: 15_000 });
  assert.equal(again.reason, 'ok');
  assert.equal(again.admitted, true);
  assert.deepEqual([...(await d.store.get<any>(K.scanState)).requestTypeIds].sort(), ['27', '31']);
  assert.ok(((await pageData(d, admin)) as any).rows.some((x: any) => x.key === 'ENGS-56' && x.red));
});

test('P0: a site too big to scan inside the trigger. The boards still open at once; the scan is left started and the page (or the hourly run) finishes it', async () => {
  const rts: Rt[] = [{ id: '20', name: 'Get IT help', issueTypeId: '10020' }, A_CHANGE];
  const j = freeSite(rts, { rt: { 'ENGS-56': { id: '31', name: 'Request a change' } } });
  const d = deps(j);
  await scanAll(d);
  rts.push({ id: '31', name: 'Request a change', issueTypeId: APPROVALS_TYPE });
  const out = await onEvent(d, rawEvent(FX.find((f) => f.key === 'ENGS-56')!), 0);
  assert.equal(out.live.reason, 'ok');
  const p: any = await pulse(d, admin);
  assert.deepEqual([p.live.seq, p.live.key, p.live.verdict, !!p.live.quiet], [1, 'ENGS-56', 'GHOST', false], 'the loud pulse is written before the scan');
  assert.equal(((await rowDetail(d, admin, 'ENGS-56')) as any).ok, true, 'the row is there for the boards');
  const s: any = await d.store.get(K.scanState);
  assert.ok(s.phase === 'search' || s.phase === 'classify', `a scan of the new population is under way (${s.phase})`);
  assert.deepEqual([...s.requestTypeIds].sort(), ['27', '31']);
  // the page's own driver: scanNow without force goes on with the running scan
  assert.equal((await scanAll(d, false)).phase, 'done');
  assert.ok((await d.store.get<any>(K.ledger)).keys.includes('ENGS-56'));
  assert.ok(((await pageData(d, admin)) as any).rows.some((x: any) => x.key === 'ENGS-56' && x.red));
});

test('P0: the gate. A stored approval always goes on; a status change with no approvals in its payload goes on for a known work type, a default work type by name, or one a ticked request type sits on', async () => {
  const st = { issueTypeIds: ['10009'] };
  const ev = (id: string, name?: string) => ({ issue: { fields: { issuetype: { id, ...(name ? { name } : {}) } } } });
  assert.equal(shouldClassifyLive('stored', {}, st), true);
  assert.equal(shouldClassifyLive('stored', {}, undefined), true, 'an approval before any scan');
  assert.equal(shouldClassifyLive('stored', {}, { issueTypeIds: [] }), true, 'an approval after a scan that found no population');
  assert.equal(shouldClassifyLive('no_approvals_in_payload', ev('10009'), st), true);
  assert.equal(shouldClassifyLive('no_approvals_in_payload', ev('10021', '[System] Service request with approvals'), st), true, 'a default work type the last scan did not hold');
  assert.equal(shouldClassifyLive('no_approvals_in_payload', ev('10777', 'Change'), undefined), true);
  assert.equal(shouldClassifyLive('no_approvals_in_payload', ev('10002', 'Task'), st), false, 'a Task changing status costs nothing');
  assert.equal(shouldClassifyLive('no_approvals_in_payload', ev('10002', 'Task'), undefined), false);
  for (const o of ['duplicate', 'not_a_transition', 'not_approval_transition', 'no_approvals_field', 'failed']) assert.equal(shouldClassifyLive(o, {}, st), false, o);

  const liveGate = (scanMod as any).liveGate;
  assert.equal(typeof liveGate, 'function');
  const j = freeSite([{ id: '20', name: 'Get IT help', issueTypeId: '10020' }, A_CHANGE]);
  const d = deps(j);
  await loadCatalog(d, true);
  const n = j.calls.length;
  assert.equal(await liveGate(d, 'no_approvals_in_payload', ev('10020', '[System] Service request'), st), false, 'default population: a plain service request is not watched');
  await d.store.set(K.config, { changeRequestTypes: ['20'] });
  assert.equal(await liveGate(d, 'no_approvals_in_payload', ev('10020', '[System] Service request'), st), true, 'the admin ticked a request type on it');
  assert.equal(await liveGate(d, 'no_approvals_in_payload', ev('10002', 'Task'), st), false);
  assert.equal(j.calls.length, n, 'the gate never calls Jira');
});

// ---- 2. a name for whoever records a disposition or freezes ----

const csvCells = (csv: string, key: string): string[] => {
  const line = csv.split('\r\n').find((l) => l.startsWith(key + ','))!;
  const out: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < line.length; i++) { const ch = line[i]!; if (q) { if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cell); cell = ''; } else cell += ch; }
  out.push(cell); return out;
};
const col = (name: string) => CSV_COLUMNS.findIndex((c) => c.head === name);

async function nameSite(users: Record<string, string> | undefined, store = new MemStore()) {
  // No `people`: the second person has never reported, created or been assigned a work item (Dana Ortiz on SC-1).
  const j = fakeJira(FX, 100, users ? { users } : {});
  const d = deps(j, store);
  await scanAll(d);
  await setViewers(d, admin, []);
  await d.store.set(K.managers, { accountIds: [MANAGER] });
  return Object.assign(d, { j });
}

test('P0 8: the manifest asks for read:jira-user, says why, and still has no egress', () => {
  const m = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const scopes = m.slice(m.indexOf('permissions:'), m.indexOf('app:\n')).split('\n').filter((l) => /^\s+- /.test(l)).map((l) => l.trim().slice(2));
  assert.deepEqual(scopes, ['read:jira-work', 'read:jira-user', 'read:servicedesk-request', 'storage:app', 'write:jira-work', 'report:personal-data']);
  assert.match(m, /#\s+read:jira-user\s+GET \/rest\/api\/3\/user/);
  assert.doesNotMatch(m, /Not requested: read:jira-user/);
  assert.doesNotMatch(m, /\n\s+external:/);
});

test('P0 8: a second person with no work item of their own records a disposition and freezes; the row, the CSV and the freeze carry "Name (account id …)"', async () => {
  const d = await nameSite({ [MANAGER]: 'Dana Ortiz', [ADMIN]: 'Sam Okafor' });
  const r: any = await setDisposition(d, manager, { key: 'ENGS-40', value: 'exception', reason: 'Rule ran as the approver; no CAB minute.' });
  assert.equal(r.ok, true);
  assert.deepEqual([r.disposition.by, r.disposition.byAccountId], ['Dana Ortiz', MANAGER], 'the id stays beside the name');
  assert.equal((await d.store.get<StoredDisposition>(K.disp('ENGS-40')))!.by.displayName, 'Dana Ortiz');
  assert.equal(((await rowDetail(d, manager, 'ENGS-40')) as any).row.disposition.by, 'Dana Ortiz');
  assert.equal(((await pageData(d, manager)) as any).rows.find((x: any) => x.key === 'ENGS-40').disposition.by, 'Dana Ortiz');
  assert.equal(d.j.calls.filter((c) => c.path.startsWith('/rest/api/3/user?accountId=')).length, 1, 'asked once, then kept');

  const fr: any = await freezePopulation(d, manager, { period: null });
  assert.equal(fr.ok, true, fr.sentence);
  assert.equal(fr.freeze.frozenByName, 'Dana Ortiz');
  const csv: string = ((await exportFreeze(d, manager, { id: fr.freeze.id, format: 'csv' })) as any).content;
  assert.ok(csv.includes(`# frozen_by: Dana Ortiz (account id ${MANAGER})`));
  const cells = csvCells(csv, 'ENGS-40');
  assert.deepEqual([cells[col('disposition_by')], cells[col('disposition_by_account_id')]], ['Dana Ortiz', MANAGER]);

  // The name is for reading: it is not hashed. Same fingerprint with the names blanked; the method is still v5.
  assert.equal(FP_VERSION, 'ghost-approval-freeze-v5');
  const rows = await loadFrozenRows(d, fr.freeze);
  assert.equal(fingerprint(rows.map((x) => ({ ...x, dispositionBy: '' })), fpHeaderOf({ ...fr.freeze, frozenByName: '' })), fr.freeze.fingerprint);
});

test('P0 8: a disposition an older build stored without a name gets its name when read; the stored record is not rewritten', async () => {
  const d = await nameSite({ [MANAGER]: 'Dana Ortiz' });
  const row: any = await d.store.get(K.row('ENGS-40'));
  const old: StoredDisposition = { key: 'ENGS-40', transitionId: row.evidence.approvalTransitionId, verdict: row.verdict, value: 'exception', reason: 'Recorded on build 0.17.0-d17.', by: { accountId: MANAGER, displayName: '' }, byIsCredited: false, at: '2026-12-02T09:14:00.000Z', history: [] };
  await d.store.set(K.disp('ENGS-40'), old);
  const n0 = d.j.calls.length;
  const pg: any = await pageData(d, admin);
  const shown = pg.rows.find((x: any) => x.key === 'ENGS-40').disposition;
  assert.deepEqual([shown.by, shown.byAccountId, shown.at], ['Dana Ortiz', MANAGER, old.at]);
  assert.equal(((await rowDetail(d, admin, 'ENGS-40')) as any).row.disposition.by, 'Dana Ortiz');
  await pageData(d, admin);
  assert.equal(d.j.calls.slice(n0).filter((c) => c.path.startsWith('/rest/api/3/user?')).length, 1, 'one user read for the whole of it');
  assert.deepEqual(await d.store.get(K.disp('ENGS-40')), old, 'stored record byte for byte');
  const fr: any = await freezePopulation(d, admin, { period: null });
  const cells = csvCells(((await exportFreeze(d, admin, { id: fr.freeze.id, format: 'csv' })) as any).content, 'ENGS-40');
  assert.equal(cells[col('disposition_by')], 'Dana Ortiz');
});

test('P0 8: when Jira gives no name (an install that has not consented to the new scope, a deleted account), the id is shown as before and Jira is not asked on every page view', async () => {
  const d = await nameSite(undefined);
  d.j.faults.push({ match: '/rest/api/3/user?accountId=', status: 403, once: false });
  const r: any = await setDisposition(d, manager, { key: 'ENGS-40', value: 'exception', reason: 'No name to be had.' });
  assert.equal(r.ok, true);
  assert.deepEqual([r.disposition.by, r.disposition.byAccountId], ['', MANAGER]);
  const n0 = d.j.calls.length;
  for (let i = 0; i < 3; i++) assert.equal(((await pageData(d, admin)) as any).rows.find((x: any) => x.key === 'ENGS-40').disposition.by, '');
  assert.equal(d.j.calls.length, n0, 'a miss is remembered: the page view makes no Jira call');
  const fr: any = await freezePopulation(d, manager, { period: null });
  assert.ok(((await exportFreeze(d, manager, { id: fr.freeze.id, format: 'csv' })) as any).content.includes(`# frozen_by: account id ${MANAGER} (no display name on record)`));
  // the older way still works where the user API does not: a work item that person reported, created or is assigned to
  const d2 = await (async () => { const j = fakeJira(FX, 100, { people: { [MANAGER]: 'Dana Ortiz' } }); const x = deps(j); await scanAll(x); await x.store.set(K.managers, { accountIds: [MANAGER] }); return x; })();
  assert.equal(((await setDisposition(d2, manager, { key: 'ENGS-40', value: 'exception', reason: 'Found by the work-item search.' })) as any).disposition.by, 'Dana Ortiz');
  assert.equal(typeof (peopleMod as any).namesFor, 'function');
});
