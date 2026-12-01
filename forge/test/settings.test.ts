// Settings validation (pure) and the save/get handlers on the fake site, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFixtures, fakeJira, deps, MemStore } from './fake.ts';
import { validateSettings, getSettings, saveSettings, loadCatalog, effectiveChangeTypes, type RequestTypeInfo } from '../src/settings.ts';
import { runScan, getConfig, loadQueue } from '../src/scan.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const admin = { accountId: 'admin-0001', isAdmin: async () => true };
const agent = { accountId: 'agent-0001', isAdmin: async () => false };
const CAT: RequestTypeInfo[] = [
  { id: '108', name: 'Request a change', projectKey: 'ENGS', serviceDeskId: '9', issueTypeId: '10009', issueTypeName: '[System] Change', systemChange: true, changeLike: true },
  { id: '72', name: 'Decommission laptop', projectKey: 'ITS', serviceDeskId: '1', issueTypeId: '10009', issueTypeName: '[System] Change', systemChange: true, changeLike: false },
  { id: '41', name: 'Change request', projectKey: 'HR', serviceDeskId: '4', issueTypeId: '10012', issueTypeName: 'Change request', systemChange: false, changeLike: true },
];
const TYPES = [{ id: '10002', name: 'Task', subtask: false }, { id: '10003', name: 'Sub-task', subtask: true }, { id: '10005', name: 'Bug', subtask: false }];

test('settings: empty input is valid = defaults (all time, [System] Change types, no exception project, no viewers)', () => {
  const r = validateSettings({}, CAT);
  assert.ok(r.ok);
  assert.deepEqual(r.value, { periodDays: null, changeRequestTypes: [], standardRequestTypes: [], exception: null, viewers: [], changeManagers: [] });
  assert.deepEqual(effectiveChangeTypes({ changeRequestTypes: [] }, CAT).map((x) => x.id), ['108'], 'laptop op (72) and HR "Change request" (other issue type) excluded by default');
  assert.deepEqual(effectiveChangeTypes({ changeRequestTypes: ['41'] }, CAT).map((x) => x.id), ['41'], '…but counts when chosen');
});

test('settings: period must be a whole number 1–3650 or empty', () => {
  for (const ok of ['', null, undefined, 1, '90', ' 365 ', 3650]) assert.ok(validateSettings({ periodDays: ok }, CAT).ok, String(ok));
  for (const bad of [0, -5, 3651, 1.5, '12d', 'abc', '1e3']) {
    const r = validateSettings({ periodDays: bad }, CAT);
    assert.ok(!r.ok, String(bad));
    assert.equal(r.errors[0]!.field, 'periodDays');
  }
});

test('settings: change types must come from the catalogue; standard must be among the change types', () => {
  let r = validateSettings({ changeRequestTypes: ['108', '999'] }, CAT);
  assert.ok(!r.ok); assert.match(r.errors[0]!.sentence, /no longer on this site/);
  r = validateSettings({ changeRequestTypes: 'not-a-list' }, CAT);
  assert.ok(!r.ok);
  r = validateSettings({ standardRequestTypes: ['41'] }, CAT);
  assert.ok(!r.ok, 'HR type is not a change type by default');
  assert.match(r.errors[0]!.sentence, /"Change request" is not among the Change request types/);
  r = validateSettings({ changeRequestTypes: ['41', '108'], standardRequestTypes: ['41', 'Request a change'] }, CAT);
  assert.ok(r.ok, 'ids or exact names');
  assert.deepEqual(r.value.standardRequestTypes, ['41', 'Request a change']);
  r = validateSettings({}, CAT.filter((x) => !(x.systemChange && x.changeLike)));
  assert.ok(!r.ok); assert.match(r.errors[0]!.sentence, /No request type on this site reads like a change/);
  r = validateSettings({ standardRequestTypes: ['72'] }, CAT);
  assert.ok(!r.ok, 'laptop op is not a change type by default');
});

test('settings: exception project key format, existence, creatable non-sub-task type (Task by default)', () => {
  let r = validateSettings({ exceptionProjectKey: 'exc' }, CAT, TYPES);
  assert.ok(r.ok); assert.deepEqual(r.value.exception, { projectKey: 'EXC', issueTypeId: '10002', issueTypeName: 'Task' });
  r = validateSettings({ exceptionProjectKey: 'EXC', exceptionIssueTypeId: '10005' }, CAT, TYPES);
  assert.ok(r.ok); assert.equal(r.value.exception!.issueTypeName, 'Bug');
  r = validateSettings({ exceptionProjectKey: 'EXC', exceptionIssueTypeId: '10003' }, CAT, TYPES);
  assert.ok(!r.ok, 'sub-task refused'); assert.equal(r.errors[0]!.field, 'exceptionIssueTypeId');
  r = validateSettings({ exceptionProjectKey: 'NOPE' }, CAT, null);
  assert.ok(!r.ok); assert.match(r.errors[0]!.sentence, /Project NOPE was not found/);
  for (const bad of ['1EX', 'E', 'EXC-1', 'ABCDEFGHIJK', 'ex c']) assert.ok(!validateSettings({ exceptionProjectKey: bad }, CAT, TYPES).ok, bad);
  r = validateSettings({ exceptionProjectKey: 'EXC' }, CAT, [{ id: '10003', name: 'Sub-task', subtask: true }]);
  assert.ok(!r.ok); assert.match(r.errors[0]!.sentence, /can't create any work type/);
});

test('settings: viewers are account ids, de-duplicated, at most 200; all errors reported at once', () => {
  let r = validateSettings({ viewers: ['712020:aaaa-bbbb', '712020:aaaa-bbbb', ' 557058:cccc '] }, CAT);
  assert.ok(r.ok); assert.deepEqual(r.value.viewers, ['712020:aaaa-bbbb', '557058:cccc']);
  r = validateSettings({ viewers: ['dana@example.com'] }, CAT);
  assert.ok(!r.ok); assert.match(r.errors[0]!.sentence, /not an Atlassian account id/);
  r = validateSettings({ viewers: Array.from({ length: 201 }, (_, i) => `acct-${1000 + i}`) }, CAT);
  assert.ok(!r.ok);
  r = validateSettings({ periodDays: 0, exceptionProjectKey: '1', viewers: ['x y'] }, CAT, TYPES);
  assert.ok(!r.ok); assert.deepEqual(r.errors.map((e) => e.field), ['periodDays', 'exceptionProjectKey', 'viewers']);
});

test('settings handlers: admin only; save stores config + viewers; get shows catalogue with change/standard flags', async () => {
  const j = fakeJira(FX);
  const d = deps(j, new MemStore());
  assert.equal((await getSettings(d, agent) as any).ok, false);
  assert.equal((await saveSettings(d, agent, {}) as any).ok, false);
  assert.equal(await d.store.get(K.config), undefined, 'non-admin changed nothing');
  const bad: any = await saveSettings(d, admin, { periodDays: 'x', exceptionProjectKey: 'NOPE' });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.errors.map((e: any) => e.field), ['periodDays', 'exceptionProjectKey']);
  assert.equal(await d.store.get(K.config), undefined, 'invalid input saves nothing');
  const ok: any = await saveSettings(d, admin, { periodDays: '90', changeRequestTypes: ['108'], standardRequestTypes: [], exceptionProjectKey: 'ENGS', viewers: ['712020:dana-0001'] });
  assert.equal(ok.ok, true, ok.sentence);
  assert.match(ok.sentence, /1 request type counts as changes; exceptions go to ENGS as Task; 1 viewer/);
  const cfg = await getConfig(d);
  assert.equal(cfg.periodDays, 90);
  assert.deepEqual(cfg.exception, { projectKey: 'ENGS', issueTypeId: '10002', issueTypeName: 'Task' });
  assert.deepEqual((await d.store.get(K.viewers)).accountIds, ['712020:dana-0001']);
  const g: any = await getSettings(d, admin);
  assert.equal(g.ok, true);
  assert.equal(g.usingDefault, false);
  assert.deepEqual(g.requestTypes.filter((r: any) => r.change).map((r: any) => r.id), ['108']);
  assert.deepEqual(g.exceptionTypes.map((t: any) => t.name), ['Task', 'Bug']);
  const jira500 = fakeJira(FX); jira500.faults.push({ match: '/createmeta/EXC/', status: 503 });
  const d2 = deps(jira500, new MemStore());
  const e: any = await saveSettings(d2, admin, { exceptionProjectKey: 'EXC' });
  assert.equal(e.ok, false); assert.match(e.sentence, /Jira did not answer/); assert.match(e.action, /Nothing was saved/);
});

test('population: default = change-like request types on [System] Change (laptop op 72 and HR "Change request" 10012 excluded); a request-type choice filters the queue', async () => {
  const j = fakeJira(FX);
  const d = deps(j, new MemStore());
  const cat = await loadCatalog(d);
  assert.deepEqual(cat.requestTypes.map((r) => `${r.id}:${r.systemChange}:${r.changeLike}`), ['108:true:true', '72:true:false', '102:false:false', '41:false:true']);
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000 }); n++; } while (p.phase !== 'done' && n < 50);
  let s: any = await d.store.get(K.scanState);
  assert.deepEqual(s.issueTypeIds, ['10009']);
  assert.deepEqual(s.requestTypeIds, ['108'], 'default filters by request type too');
  assert.equal(s.queued, 45);
  // Choose only "Decommission laptop": same issue type, other request type → the 40 changes of type 108 drop out;
  // changes with no request type (not a service request) stay, they are still changes without an approval record.
  await saveSettings(d, admin, { changeRequestTypes: ['72'] });
  do { p = await runScan(d, { budgetMs: 60_000, force: true }); n++; } while (p.phase !== 'done' && n < 100);
  s = await d.store.get(K.scanState);
  assert.deepEqual(s.requestTypeIds, ['72']);
  assert.ok((await loadQueue(d, s)).every((e: any) => e[1] === '' || e[1] === '72'));
  assert.equal(s.queued, FX.filter((f) => f.expectedClass === 'no-record' && f.approvals.status === 404).length);
  await saveSettings(d, admin, { changeRequestTypes: ['41'] });
  do { p = await runScan(d, { budgetMs: 60_000, force: true }); n++; } while (p.phase !== 'done' && n < 150);
  s = await d.store.get(K.scanState);
  assert.deepEqual(s.issueTypeIds, ['10012'], 'HR type counts once chosen');
});

test('catalogue cached before D4 (no changeLike) is refetched, and isDefaultChange never reads a missing flag as false', async () => {
  const { isDefaultChange } = await import('../src/settings.ts');
  assert.equal(isDefaultChange({ systemChange: true, name: 'CI/CD Change' } as any), true);
  assert.equal(isDefaultChange({ systemChange: true, name: 'Update laptop details' } as any), false);
  const d = deps(fakeJira(FX), new MemStore());
  await d.store.set(K.catalog, { at: d.now(), requestTypes: [{ id: '108', name: 'Request a change', projectKey: 'ENGS', serviceDeskId: '1', issueTypeId: '10009', issueTypeName: '[System] Change', systemChange: true }] });
  const cat = await loadCatalog(d);
  assert.equal(cat.requestTypes.length, 4, 'refetched');
  assert.ok(cat.requestTypes.every((r) => typeof r.changeLike === 'boolean'));
});
