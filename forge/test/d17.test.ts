// D17 (judges' round 5, P0 1 and P1):
// 1. A Free Jira Service Management site has no "Change" work type the UI can create (the IT service management template
//    with changes is Premium). What the UI does offer there is the "Service request with approvals" work type of the
//    Basic IT service management template (walked on 2026-12-02, ../../d17/FREE_PATH_WALK.md). A request type on that
//    work type whose name reads like a change is now in the default population, so the path needs no Settings step.
// 2. An MCP refusal is an error: the action throws, and Atlassian's gateway answers `isError: true` with our sentence in
//    the text content (measured on the development install, ../../d17/mcp/mcp_experiment_dev_3.28.0.jsonl). A returned
//    string, whatever it says, comes back as `isError: false`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFixtures, fakeJira, deps, MemStore } from './fake.ts';
import { runScan } from '../src/scan.ts';
import { setViewers } from '../src/page.ts';
import { classifyApproval, McpRefusal } from '../src/mcp.ts';
import { loadCatalog, effectiveChangeTypes, noChangeTypesSentence, isApprovalIssueType, saveSettings, type RequestTypeInfo } from '../src/settings.ts';
import { populationWords } from '../src/period.ts';
import { APP_BUILD } from '../src/ports.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const admin = { accountId: '712020:0000aaaa-0000-4000-8000-00000000ad01', isAdmin: async () => true };

async function scanAll(d: ReturnType<typeof deps>, force = true) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: force && n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  return p;
}

/** The Free site of the D17 walk: one service space from "Basic IT service management" plus the request type the walk
 *  adds. No "Change" work type anywhere. */
function freeSite(extra: { id: string; name: string; issueTypeId: string }[] = [{ id: '27', name: 'Request a change', issueTypeId: '10021' }]) {
  const j = fakeJira(FX);
  j.faults.push({ match: '/rest/api/3/issuetype', status: 200, once: false, body: [
    { id: '10020', name: '[System] Service request', untranslatedName: '[System] Service request' },
    { id: '10021', name: '[System] Service request with approvals', untranslatedName: '[System] Service request with approvals' },
    { id: '10022', name: '[System] Incident' }, { id: '10002', name: 'Task' }] });
  j.faults.push({ match: '/rest/servicedeskapi/servicedesk?', status: 200, once: false, body: { values: [{ id: '2', projectKey: 'ENGS' }], isLastPage: true } });
  j.faults.push({ match: '/rest/servicedeskapi/servicedesk/2/requesttype', status: 200, once: false, body: { values: [
    { id: '20', name: 'Get IT help', issueTypeId: '10020' }, { id: '21', name: 'Request new software', issueTypeId: '10020' },
    { id: '22', name: 'Report a system problem', issueTypeId: '10022' }, ...extra], isLastPage: true } });
  return j;
}

test('build is at least 0.17.0-d17', () => {
  assert.match(APP_BUILD, /^0\.(1[7-9]|[2-9]\d)\.\d+-d(1[7-9]|[2-9]\d)$/);
});

test('P0 1: "Service request with approvals" is recognised by name or untranslated name, nothing looser', () => {
  for (const ok of [{ name: '[System] Service request with approvals' }, { name: 'Service Request with Approvals' }, { name: 'Serviceanfrage mit Genehmigungen', untranslated: '[System] Service request with approvals' }, { name: ' Service request with approvals ' }]) assert.equal(isApprovalIssueType(ok), true, JSON.stringify(ok));
  for (const no of [{ name: '[System] Service request' }, { name: 'Service request' }, { name: 'Approvals' }, { name: 'Service request with approvals (old)' }, { name: '' }, undefined]) assert.equal(isApprovalIssueType(no), false, JSON.stringify(no));
});

test('P0 1: on a Free site with no "Change" work type, a change-like request type on "Service request with approvals" is the default population, and the scan runs', async () => {
  const j = freeSite();
  const d = deps(j, new MemStore());
  const cat = await loadCatalog(d);
  assert.deepEqual(cat.requestTypes.map((r) => `${r.id}:${r.systemChange}:${r.approvalType}:${r.changeLike}`), ['20:false:false:false', '21:false:false:false', '22:false:false:false', '27:false:true:true']);
  assert.deepEqual(effectiveChangeTypes({}, cat.requestTypes).map((r) => r.name), ['Request a change']);
  const p = await scanAll(d);
  assert.equal(p.phase, 'done', 'the scan does not stop at "no change request type"');
  const s: any = await d.store.get(K.scanState);
  assert.deepEqual([s.issueTypeIds, s.requestTypeIds], [['10021'], ['27']]);
  const ok: any = await saveSettings(d, admin, {});
  assert.match(ok.sentence, /^Settings saved\. 1 request type counts as changes \(default: request types whose name reads like a change, on a "Change" or "Service request with approvals" work type\)/);
  assert.match(populationWords({} as any, cat, undefined), /^Request types whose name reads like a change \(change, deploy, release\), on a "Change" work type \("\[System\] Change" or "Change"\) or on "Service request with approvals": Request a change\./);
});

test('P0 1: only change-like names join by default; a site with a "Change" work type keeps its types and gains the approvals one; the admin\'s own choice still wins', async () => {
  // not change-like on the approvals work type: stays out, and the sentence names it with the next step
  const d1 = deps(freeSite([{ id: '28', name: 'New mobile device', issueTypeId: '10021' }]), new MemStore());
  const cat1 = await loadCatalog(d1);
  assert.deepEqual(effectiveChangeTypes({}, cat1.requestTypes), []);
  const p1 = await scanAll(d1);
  assert.equal(p1.phase, 'failed');
  const s1: any = await d1.store.get(K.scanState);
  assert.equal(s1.setup, 'no_change_types');
  assert.equal(s1.failure, 'No request type on this site reads like a change (change, deploy, release). 1 request type on work type "[System] Service request with approvals": "New mobile device". Tick it in Settings if it is a change.');
  // the standard fake site: "[System] Change" types stay, nothing else changes
  const d2 = deps(fakeJira(FX), new MemStore());
  const cat2 = await loadCatalog(d2);
  assert.deepEqual(effectiveChangeTypes({}, cat2.requestTypes).map((r) => r.id), ['108']);
  // both kinds on one site
  const mixed: RequestTypeInfo[] = [
    { id: '16', name: 'Upgrade or change a server', projectKey: 'CHG', serviceDeskId: '1', issueTypeId: '10009', issueTypeName: 'Change', systemChange: true, approvalType: false, changeLike: true },
    { id: '9', name: 'New mobile device', projectKey: 'CHG', serviceDeskId: '1', issueTypeId: '10008', issueTypeName: 'Service Request with Approvals', systemChange: false, approvalType: true, changeLike: false },
    { id: '27', name: 'Request a change', projectKey: 'IR', serviceDeskId: '2', issueTypeId: '10021', issueTypeName: '[System] Service request with approvals', systemChange: false, approvalType: true, changeLike: true },
    { id: '3', name: 'Change my password', projectKey: 'IR', serviceDeskId: '2', issueTypeId: '10020', issueTypeName: '[System] Service request', systemChange: false, approvalType: false, changeLike: true }];
  assert.deepEqual(effectiveChangeTypes({}, mixed).map((r) => r.id), ['16', '27'], 'a change-like name on a plain service request stays out');
  assert.deepEqual(effectiveChangeTypes({ changeRequestTypes: ['9'] }, mixed).map((r) => r.id), ['9']);
});

test('P0 1: a catalogue cached by build 0.16.0-d16 (no approvalType field) is read again, not trusted', async () => {
  const j = freeSite();
  const store = new MemStore();
  const d = deps(j, store);
  await store.set(K.catalog, { at: d.now(), requestTypes: [{ id: '27', name: 'Request a change', projectKey: 'ENGS', serviceDeskId: '2', issueTypeId: '10021', issueTypeName: '[System] Service request with approvals', systemChange: false, changeLike: true }] });
  const cat = await loadCatalog(d);
  assert.equal(cat.requestTypes.find((r) => r.id === '27')?.approvalType, true);
  assert.ok(j.calls.some((c) => c.path === '/rest/api/3/issuetype'), 'Jira was asked again');
});

test('P0 1: the sentences name the Free route, not only the Premium template', () => {
  assert.equal(noChangeTypesSentence([]), 'No request type on this site reads like a change: the app found no request types at all. Create a service space (on the Free plan: the "Basic IT service management" template; on Premium or Enterprise: "IT service management"), then press Scan again.');
  const plain: RequestTypeInfo = { id: '3', name: 'Get IT help', projectKey: 'IR', serviceDeskId: '2', issueTypeId: '10020', issueTypeName: '[System] Service request', systemChange: false, approvalType: false, changeLike: false };
  assert.equal(noChangeTypesSentence([plain]), 'No request type on this site reads like a change: 1 request type found, none on a "Change" or "Service request with approvals" work type. Add a request type on "Service request with approvals" (the first step below), or tick the request types that are changes in Settings.');
});

test('P1: an MCP refusal throws, so the gateway answers isError true; the sentence and the action are the message; the call is still logged', async () => {
  const j = fakeJira(FX);
  const d = deps(j);
  await scanAll(d, false);
  const n0 = j.calls.length;
  const refused = async (payload: any, ctx: any, isAdmin?: () => Promise<boolean>) => {
    try { const out = await classifyApproval(d, payload, ctx, isAdmin); assert.fail(`returned instead of throwing: ${String(out).slice(0, 80)}`); }
    catch (e: any) { if (e?.code === 'ERR_ASSERTION') throw e; return e; }
  };
  const e1 = await refused({ issueKey: 'ENGS-40' }, { principal: { accountId: 'nobody-0001' } });
  assert.ok(e1 instanceof McpRefusal && e1 instanceof Error);
  assert.match(e1.message, /^Refused: .+\. .+\.$/);
  assert.equal(e1.reason, 'caller_off_list');
  await setViewers(d, { accountId: 'admin-0001', isAdmin: async () => true }, ['agent-user-01']);
  const e2 = await refused({ issueKey: 'PAY-1' }, { principal: { accountId: 'agent-user-01' } });
  assert.equal(e2.message, 'Refused: The tool does not answer for this project. Ask a Jira admin to add the project to the tool allow-list.');
  const e3 = await refused({ issueKey: 'not a key' }, { principal: { accountId: 'agent-user-01' } });
  assert.match(e3.message, /^Refused: /);
  const e4 = await refused({ issueKey: 'ENGS-40' }, {}, async () => true);
  assert.match(e4.message, /^Refused: /, 'no caller id');
  assert.equal(j.calls.length, n0, 'no Jira call before a refusal');
  // an allowed call still returns the row as a JSON string
  const out = JSON.parse(await classifyApproval(d, { issueKey: 'engs-40' }, { principal: { accountId: 'agent-user-01' } }));
  assert.equal(out.verdict, 'GHOST');
  const log: any = await d.store.get(K.mcpLog);
  assert.deepEqual(log.calls.map((c: any) => c.outcome).slice(0, 5), ['answered:GHOST', 'refused:caller_off_list', 'refused:bad_key', 'refused:key_off_list', 'refused:caller_off_list']);
  // a failure that is not a refusal is still a sentence, not a thrown error (unchanged)
  const broken = deps(fakeJira(FX));
  (broken.store as any).get = async () => { throw new Error('storage down'); };
  assert.match(await classifyApproval(broken, { issueKey: 'ENGS-40' }, { principal: { accountId: 'agent-user-01' } }), /^Not measured: /);
});
