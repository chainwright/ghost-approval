import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFixtures, fakeJira, deps, rawEvent, MemStore } from './fake.ts';
import { pickFields } from '../src/fields.ts';
import { toApprovalsRead, pickSnapshot } from '../src/core-adapter.ts';
import { handleUpdated, snapshotsFor } from '../src/snapshot.ts';
import { runScan, loadRows, countRows, countsLine, buildJql, classifyKey, DEFAULT_CONFIG } from '../src/scan.ts';
import { pageData, setViewers, scanNow, panelData, NOT_ALLOWED } from '../src/page.ts';
import { classifyApproval } from '../src/mcp.ts';
import { K } from '../src/keys.ts';
import { FIELDS } from './fake.ts';

const FX = loadFixtures();
const EXPECT: Record<string, string[]> = { ghost: ['GHOST', 'GHOST_NO_SNAPSHOT'], hand: ['PERSON'], app: ['AUTOMATION_APP'], 'no-record': ['NO_APPROVAL_RECORD'] };
const admin = { accountId: 'admin-0001', isAdmin: async () => true };
const stranger = { accountId: 'someone-0001', isAdmin: async () => false };

async function scanAll(d: ReturnType<typeof deps>, budgetMs = 60_000) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  return { p, invocations: n };
}

test('fixtures: 45 real records load', () => { assert.equal(FX.length, 45); });

test('field discovery picks sd-approvals by schema, not by id', () => {
  const f = pickFields(FIELDS, 1);
  assert.equal(f.approvals, 'customfield_10026');
  assert.equal(f.requestType, 'customfield_10010');
  assert.equal(f.approverGroups, 'customfield_10080');
  assert.equal(f.approvers, 'customfield_10003');
  assert.equal(pickFields([{ id: 'customfield_1', schema: { custom: 'x:sd-approvals' } }], 1).approvals, 'customfield_1');
});

test('approvals read mapping: 200 size 0, 404 vpOriginMissing, 403', () => {
  assert.deepEqual(toApprovalsRead(200, { size: 0, values: [] }), { kind: 'ok', status: 200, steps: [], view: 'asApp' });
  assert.equal(toApprovalsRead(404, { i18nErrorMessage: { i18nKey: 'sd.customerview.error.vpOriginMissing' } }).kind, 'no-request-type');
  const e = toApprovalsRead(403, { errorMessage: 'You do not have permission' });
  assert.deepEqual(e, { kind: 'error', status: 403 });
});

test('snapshot: stored on every approval transition with a payload (n = events in fixtures), idempotent', async () => {
  const withEvent = FX.filter((f) => f.event);
  assert.ok(withEvent.length >= 19, `events in fixtures: ${withEvent.length}`);
  const d = deps(fakeJira(FX));
  for (const fx of withEvent) {
    assert.equal((await handleUpdated(rawEvent(fx), d)).outcome, 'stored', fx.key);
    assert.equal((await handleUpdated(rawEvent(fx), d)).outcome, 'duplicate', fx.key);
    const s = await snapshotsFor(d, fx.key);
    assert.equal(s.length, 1);
    assert.equal(s[0]!.changelogId, fx.event.changelog.id);
    assert.equal(s[0]!.steps[0]!.approvers.length, fx.event.approvalsField[0].approvers.length, 'full approver list kept');
  }
  const t = await d.store.get(K.trigger);
  assert.equal(t.snapshots, withEvent.length);
});

test('snapshot: does NOT store non-approval events, and never throws', async () => {
  const fx = FX.find((f) => f.event)!;
  const d = deps(fakeJira(FX));
  const ev = rawEvent(fx);
  assert.equal((await handleUpdated({ ...ev, changelog: { id: '1', items: [{ field: 'labels' }] } }, d)).outcome, 'not_a_transition');
  assert.equal((await handleUpdated({ ...ev, customFields: {} }, d)).outcome, 'no_approvals_in_payload');
  assert.equal((await handleUpdated({ ...ev, timestamp: ev.timestamp + 3_600_000 }, d)).outcome, 'not_approval_transition');
  assert.equal((await handleUpdated({}, d)).outcome, 'no_issue_key');
  d.store.failNext = true;
  assert.equal((await handleUpdated(ev, d)).outcome, 'failed');
  assert.equal(await d.store.get(K.snap(fx.key)), undefined);
});

test('population JQL: Change issue types from request types; period optional', async () => {
  // D8 (P0 8): newest-updated first, so a cap keeps the current quarter; the admin window is on the updated date.
  assert.equal(buildJql(['10009'], null), 'issuetype in (10009) ORDER BY updated DESC, key DESC');
  assert.equal(buildJql(['10009', '10012'], 90), 'issuetype in (10009, 10012) AND updated >= -90d ORDER BY updated DESC, key DESC');
  const d = deps(fakeJira(FX));
  await runScan(d, { budgetMs: 60_000 });
  const s = await d.store.get(K.scanState);
  assert.deepEqual(s.issueTypeIds, ['10009'], '10012 is a Change type but no request type uses it; 10007 is not a Change type');
});

test('scan + snapshots on 45 real records: confusion 45/45, resumable across budget-limited runs', async () => {
  const d = deps(fakeJira(FX), new MemStore(), 50);
  for (const fx of FX.filter((f) => f.event)) await handleUpdated(rawEvent(fx), d);
  const { p, invocations } = await scanAll(d, 8_000);
  assert.equal(p.phase, 'done');
  assert.ok(invocations > 1, `resumed across ${invocations} invocations`);
  const rows = await loadRows(d);
  assert.equal(rows.length, 45);
  const table: Record<string, Record<string, number>> = {};
  let ok = 0;
  for (const fx of FX) {
    const r = rows.find((x) => x.key === fx.key)!;
    (table[fx.expectedClass] ??= {})[r.verdict] = (table[fx.expectedClass]![r.verdict] ?? 0) + 1;
    if (EXPECT[fx.expectedClass]!.includes(r.verdict)) ok++;
  }
  console.log('confusion (fixture class → verdict):', JSON.stringify(table));
  assert.equal(ok, 45);
  const c = countRows(rows);
  console.log('counts line:', countsLine(c));
  assert.equal(c.ghost, 11);
  assert.equal(c.noRecord, 5);
  const ledger = await d.store.get(K.ledger);
  assert.equal(ledger.keys.length, 45);
  const health = await d.store.get(K.health);
  assert.equal(health.lastScan.total, 45);
  assert.equal(health.lastScan.counts.ghost, 11);
});

test('trigger lost (no snapshots): a ghost is never PERSON; group asApp ghosts read GHOST_NO_SNAPSHOT', async () => {
  const d = deps(fakeJira(FX));
  await scanAll(d);
  const rows = await loadRows(d);
  for (const fx of FX.filter((f) => f.expectedClass === 'ghost')) {
    const r = rows.find((x) => x.key === fx.key)!;
    assert.notEqual(r.verdict, 'PERSON', fx.key);
    assert.ok(EXPECT.ghost!.includes(r.verdict), `${fx.key} → ${r.verdict}`);
    if (fx.asAppView) assert.equal(r.verdict, 'GHOST_NO_SNAPSHOT', fx.key);
  }
});

test('snapshot is used: group-step ghost with snapshot says "still pending"', async () => {
  const fx = FX.find((f) => f.key === 'ENGS-66')!;
  const d = deps(fakeJira(FX));
  await handleUpdated(rawEvent(fx), d);
  const r = await classifyKey(d, fx.key, DEFAULT_CONFIG);
  assert.equal(r.verdict, 'GHOST');
  assert.equal(r.recordedVote, 'pending');
  assert.match(r.sentence, /still pending/);
  assert.equal(pickSnapshot([], undefined), undefined);
});

test('errors become sentences: 403, 429 retry, 5xx, changelog failure; no raw Jira text stored', async () => {
  const ghost = FX.find((f) => f.key === 'ENGS-40')!;
  const j = fakeJira(FX);
  const d = deps(j);
  j.faults.push({ match: `/request/${ghost.key}/approval`, status: 403, body: { errorMessage: 'RAW-JIRA-TEXT forbidden' } });
  let r = await classifyKey(d, ghost.key, DEFAULT_CONFIG);
  assert.equal(r.verdict, 'NOT_MEASURED');
  assert.match(r.sentence, /refused the app's read of this change's approvals record/); // D16: one refused read is said about that change, not the project
  j.faults.push({ match: `/request/${ghost.key}/approval`, status: 429 });
  r = await classifyKey(d, ghost.key, DEFAULT_CONFIG);
  assert.equal(r.verdict, 'GHOST', '429 retried once after Retry-After');
  j.faults.push({ match: `/request/${ghost.key}/approval`, status: 503, once: false });
  r = await classifyKey(d, ghost.key, DEFAULT_CONFIG);
  assert.equal(r.verdict, 'NOT_MEASURED');
  assert.equal(r.reason, 'not_measured_this_time');
  j.faults.length = 0;
  j.faults.push({ match: `/issue/${ghost.key}/changelog`, status: 500 });
  r = await classifyKey(d, ghost.key, DEFAULT_CONFIG);
  assert.equal(r.verdict, 'NOT_MEASURED', 'changelog missing → never PERSON');
  const dump = JSON.stringify([...d.store.m.values()]);
  assert.ok(!dump.includes('RAW-JIRA-TEXT'));
  assert.ok(!dump.includes("Either you don't have access"));
});

test('population unreadable → failed scan with a sentence, not a crash', async () => {
  const j = fakeJira(FX);
  j.faults.push({ match: '/rest/servicedeskapi/servicedesk?', status: 403 });
  const d = deps(j);
  const p = await runScan(d, { budgetMs: 60_000 });
  assert.equal(p.phase, 'failed');
  assert.match(p.sentence, /can't list the service spaces/);
});

test('page: allow-list by accountId; admin always; red rows on top; counts line', async () => {
  const d = deps(fakeJira(FX));
  for (const fx of FX.filter((f) => f.event)) await handleUpdated(rawEvent(fx), d);
  await scanAll(d);
  assert.deepEqual(await pageData(d, stranger), NOT_ALLOWED);
  assert.equal((await setViewers(d, stranger, ['someone-0001'])).ok, false, 'non-admin cannot edit the list');
  const sv = await setViewers(d, admin, ['someone-0001', 'bad id with spaces', 'someone-0001']);
  assert.deepEqual(sv.viewers, ['someone-0001']);
  const pg: any = await pageData(d, stranger);
  assert.equal(pg.allowed, true);
  assert.equal(pg.admin, false);
  assert.deepEqual(pg.viewers, [], 'list only shown to admins');
  assert.equal(pg.countsLine, '45 changes · 11 ghost · 5 no approval record');
  const firstNonRed = pg.rows.findIndex((r: any) => !r.red);
  assert.equal(firstNonRed, 11);
  assert.ok(pg.rows.slice(firstNonRed).every((r: any) => !r.red));
  assert.equal(pg.rows[0].credited, 'Roman P.');
  const s: any = await scanNow(d, stranger, true);
  assert.equal(s.allowed, false);
});

test('page render makes no Jira call', async () => {
  const j = fakeJira(FX);
  const d = deps(j);
  await scanAll(d);
  const before = j.calls.length;
  await pageData(d, admin);
  await panelData(d, admin, 'ENGS-40');
  assert.equal(j.calls.length, before);
});

test('panel: "Was this you?" only for the credited person on a red row', async () => {
  const d = deps(fakeJira(FX));
  await scanAll(d);
  const ghost: any = await d.store.get(K.row('ENGS-40'));
  const me = { accountId: ghost.credited.accountId, isAdmin: async () => false };
  const p: any = await panelData(d, me, 'ENGS-40');
  assert.ok(p.wasThisYou);
  const hand: any = await panelData(d, me, 'ENGS-47');
  assert.equal(hand.show, true, 'the credited person sees their own row');
  assert.equal(hand.wasThisYou, null, 'no question on a hand approval');
  const other: any = await panelData(d, stranger, 'ENGS-40');
  assert.equal(other.show, false, 'not on list, not credited → hidden');
  const adm: any = await panelData(d, admin, 'ENGS-40');
  assert.equal(adm.wasThisYou, null);
});

test('MCP: refuses caller/project off the list before any Jira call; answers allowed callers', async () => {
  const j = fakeJira(FX);
  const d = deps(j);
  await scanAll(d);
  const n0 = j.calls.length;
  await assert.rejects(classifyApproval(d, { issueKey: 'ENGS-40' }, { principal: { accountId: 'nobody-0001' } }), /Refused:/);
  await setViewers(d, admin, ['agent-user-01']);
  await assert.rejects(classifyApproval(d, { issueKey: 'PAY-1' }, { principal: { accountId: 'agent-user-01' } }), /Refused: The tool does not answer for this project/);
  assert.equal(j.calls.length, n0);
  const out = JSON.parse(await classifyApproval(d, { issueKey: 'engs-40' }, { principal: { accountId: 'agent-user-01' } }));
  assert.equal(out.verdict, 'GHOST');
  assert.equal(out.jiraCredits, 'Roman P.');
});

test('C8: no err.message anywhere in the Forge shell or its UI', () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const files: string[] = [];
  const walk = (p: string) => { for (const n of readdirSync(p)) { const q = join(p, n); statSync(q).isDirectory() ? walk(q) : files.push(q); } };
  walk(src);
  for (const f of files) {
    const t = readFileSync(f, 'utf8');
    assert.ok(!/\.message\b/.test(t), `${f} uses .message`);
    assert.ok(!/\berrorMessage\b/.test(t), `${f} reads errorMessage`);
  }
});

test('manifest: modules and exactly the six scopes (write:jira-work only for the loop; D18: read:jira-user for display names; D21: report:personal-data)', () => {
  const m = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'manifest.yml'), 'utf8');
  for (const s of ['jira:globalPage:', 'unlicensedAccess:', 'jira:issuePanel:', 'avi:jira:updated:issue', 'scheduledTrigger:', 'interval: hour', 'rovo:mcp:', 'classify-approval']) assert.ok(m.includes(s), s);
  const scopes = m.split('scopes:')[1]!.split('\napp:')[0]!.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
  assert.deepEqual(scopes, ['read:jira-work', 'read:jira-user', 'read:servicedesk-request', 'storage:app', 'write:jira-work', 'report:personal-data']);
  assert.match(m, /write:jira-work\s+"Was this you\?" loop only/, 'scope justified in the manifest');
  assert.match(m, /read:jira-user\s+GET \/rest\/api\/3\/user\?accountId=/, 'the D18 scope is justified too');
});
