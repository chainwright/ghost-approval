// D11 (fixes from the clean install on a fresh free site, 2026-12-01, ../../d11_site2/SITE2_REPORT.md):
// 1. the change issue type may be named "Change" as well as "[System] Change", and the no-population sentence names what
//    was found and the next step; 2. an empty request-type catalogue is never cached, and "Scan again" and opening
//    Settings read it from Jira; 7. a freeze re-reads changes newer than the last scan, or refuses with "Scan now first",
//    so "complete" is never said over a stale scan. (8 and 9 are UI: ui/scripts/check.mjs and ../../d11/d11_shoot_local.py.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFixtures, fakeJira, deps, MemStore, type FakeOpts } from './fake.ts';
import { runScan, catchUp, CATCH_UP_MAX, setupOf, type Health, type StoredRow } from '../src/scan.ts';
import { setViewers } from '../src/page.ts';
import { exportFreeze, freezePopulation, pageWithFreeze } from '../src/freeze.ts';
import { getSettings, saveSettings, loadCatalog, validateSettings, noChangeTypesSentence, isChangeIssueType, type RequestTypeInfo } from '../src/settings.ts';
import { listFreezes } from '../src/period.ts';
import { APP_BUILD } from '../src/ports.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const ADMIN = '712020:0000aaaa-0000-4000-8000-00000000ad01';
const AUDITOR = '712020:9b2e44a0-0000-4000-8000-0000000000a1';
const admin = { accountId: ADMIN, isAdmin: async () => true };
const guest = { accountId: AUDITOR, isAdmin: async () => false };
const HOUR = 3_600_000;

async function scanAll(d: ReturnType<typeof deps>, force = true) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: force && n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  return p;
}
const calls = (j: ReturnType<typeof fakeJira>, part: string) => j.calls.filter((c) => c.path.includes(part)).length;

test('build is at least 0.11.0-d11', () => {
  const m = /^0\.(\d+)\.\d+-d(\d+)$/.exec(APP_BUILD);
  assert.ok(m && Number(m[1]) >= 11 && m[1] === m[2], APP_BUILD);
});

test('deviation 1: an issue type named "Change" is the change issue type too (name or untranslatedName), nothing looser', async () => {
  for (const ok of [{ name: 'Change' }, { name: '[System] Change' }, { name: 'Änderung', untranslated: 'Change' }, { name: 'Änderung', untranslated: '[System] Change' }, { name: ' Change ', untranslated: '' }]) assert.equal(isChangeIssueType(ok), true, JSON.stringify(ok));
  for (const no of [{ name: 'Change request' }, { name: 'Changes' }, { name: 'Emergency Change' }, { name: '[System] Service request' }, { name: 'change' }, { name: '' }, undefined]) assert.equal(isChangeIssueType(no), false, JSON.stringify(no));
  // The fresh free site of 2026-12-01: the template's change issue type is "Change" (untranslatedName "Change").
  const j = fakeJira(FX);
  j.faults.push({ match: '/rest/api/3/issuetype', status: 200, once: false, body: [{ id: '10009', name: 'Change', untranslatedName: 'Change' }, { id: '10007', name: 'Service request', untranslatedName: 'Service request' }, { id: '10012', name: 'Change request' }, { id: '10002', name: 'Task' }] });
  const d = deps(j, new MemStore());
  const cat = await loadCatalog(d);
  assert.deepEqual(cat.requestTypes.map((r) => `${r.id}:${r.issueTypeName}:${r.systemChange}`), ['108:Change:true', '72:Change:true', '102:Service request:false', '41:Change request:false']);
  const p = await scanAll(d);
  assert.equal(p.phase, 'done', 'the first scan no longer stops with "no change request type"');
  const s: any = await d.store.get(K.scanState);
  assert.deepEqual([s.issueTypeIds, s.requestTypeIds, s.queued], [['10009'], ['108'], 45]);
  const ok: any = await saveSettings(d, admin, {});
  assert.match(ok.sentence, /1 request type counts as changes \(default: request types whose name reads like a change, on a "Change" or "Service request with approvals" work type\)/);
});

test('deviation 1: the no-population sentence names what was found and the next step, on the page and in Settings', async () => {
  const rt = (id: string, name: string, issueTypeName: string, systemChange: boolean): RequestTypeInfo => ({ id, name, projectKey: 'CHG', serviceDeskId: '1', issueTypeId: systemChange ? '10009' : '10007', issueTypeName, systemChange, changeLike: false });
  const two = [rt('16', 'Upgrade a server', 'Change', true), rt('17', 'Add capacity', 'Change', true), rt('3', 'Get IT help', 'Service request', false)];
  const s2 = noChangeTypesSentence(two);
  assert.equal(s2, 'No request type on this site reads like a change (change, deploy, release). 2 request types on issue type "Change": "Upgrade a server", "Add capacity". Tick them in Settings if they are changes.');
  assert.match(noChangeTypesSentence([two[0]!]), /1 request type on issue type "Change": "Upgrade a server"\. Tick it in Settings if it is a change\.$/);
  assert.match(noChangeTypesSentence([...two, rt('18', 'Patch', 'Change', true), rt('19', 'Reboot', 'Change', true)].filter((r) => r.systemChange)), /4 request types on issue type "Change": "Upgrade a server", "Add capacity", "Patch" and 1 more\./);
  assert.match(noChangeTypesSentence([two[2]!]), /^No request type on this site reads like a change: 1 request type found, none on a "Change" or "Service request with approvals" work type\. Add a request type on "Service request with approvals" \(the first step below\), or tick the request types that are changes in Settings\.$/);
  assert.match(noChangeTypesSentence([]), /the app found no request types at all\. Create a service space \(on the Free plan: the "Basic IT service management" template; on Premium or Enterprise: "IT service management"\), then press Scan again\.$/);
  for (const c of [two, [two[2]!], []]) { assert.doesNotMatch(noChangeTypesSentence(c), /fail|error/i); assert.equal(setupOf({ phase: 'failed', failure: noChangeTypesSentence(c) }), 'no_change_types', 'an older page still reads it as the setup state'); }
  const v = validateSettings({}, two);
  assert.ok(!v.ok); assert.equal(v.errors[0]!.sentence, s2);
  // end to end: the site has two request types on "Change" whose names do not read like a change
  const j = fakeJira(FX);
  j.faults.push({ match: '/rest/api/3/issuetype', status: 200, once: false, body: [{ id: '10009', name: 'Change', untranslatedName: 'Change' }, { id: '10007', name: 'Service request' }] });
  j.faults.push({ match: '/rest/servicedeskapi/servicedesk/1/requesttype', status: 200, once: false, body: { values: [{ id: '16', name: 'Upgrade a server', issueTypeId: '10009' }, { id: '17', name: 'Add capacity', issueTypeId: '10009' }, { id: '3', name: 'Get IT help', issueTypeId: '10007' }], isLastPage: true } });
  j.faults.push({ match: '/rest/servicedeskapi/servicedesk/4/requesttype', status: 200, once: false, body: { values: [], isLastPage: true } });
  const d = deps(j, new MemStore());
  const p = await scanAll(d);
  assert.equal(p.phase, 'failed');
  assert.equal(p.sentence, s2);
  const pg: any = await pageWithFreeze(d, admin, {});
  assert.deepEqual([pg.scan.setup, pg.scan.failure], ['no_change_types', s2]);
  // the admin ticks them in Settings, as the sentence says, and the next scan reads the site
  const saved: any = await saveSettings(d, admin, { changeRequestTypes: ['16', '17'] });
  assert.equal(saved.ok, true, saved.sentence);
  assert.match(saved.sentence, /2 request types count as changes;/);
  assert.equal((await scanAll(d)).phase, 'done');
});

test('deviation 2: an empty catalogue is never cached; "Scan again" and opening Settings read it from Jira', async () => {
  const j = fakeJira(FX);
  // First visit, before the service space exists: Jira lists no service space.
  j.faults.push({ match: '/rest/servicedeskapi/servicedesk?', status: 200, once: false, body: { values: [], isLastPage: true } });
  const d = deps(j, new MemStore());
  const empty = await loadCatalog(d);
  assert.deepEqual([empty.requestTypes.length, empty.failure], [0, undefined]);
  assert.equal(await d.store.get(K.catalog), undefined, 'the empty list is not kept');
  const g0: any = await getSettings(d, admin);
  assert.deepEqual([g0.ok, g0.requestTypes.length], [true, 0]);
  assert.equal(await d.store.get(K.catalog), undefined);
  // The space is created a minute later. No forced read is needed: nothing empty was cached.
  j.faults.length = 0;
  await d.sleep(60_000);
  assert.equal((await loadCatalog(d)).requestTypes.length, 4);
  assert.equal(((await getSettings(d, admin)) as any).requestTypes.length, 4, 'Settings lists the request types');
  // An empty catalogue kept by build 0.10.0-d10 is not served either, and is dropped when the site is still empty.
  await d.store.set(K.catalog, { at: d.now(), requestTypes: [] });
  assert.equal((await loadCatalog(d)).requestTypes.length, 4);
  await d.store.set(K.catalog, { at: d.now(), requestTypes: [] });
  j.faults.push({ match: '/rest/servicedeskapi/servicedesk?', status: 200, once: false, body: { values: [], isLastPage: true } });
  assert.equal((await loadCatalog(d)).requestTypes.length, 0);
  assert.equal(await d.store.get(K.catalog), undefined);
  j.faults.length = 0;
  // Opening Settings always asks Jira, even over a fresh non-empty cache: a request type made a minute ago is listed.
  const one = { at: d.now(), requestTypes: [{ id: '108', name: 'Request a change', projectKey: 'ENGS', serviceDeskId: '1', issueTypeId: '10009', issueTypeName: '[System] Change', systemChange: true, approvalType: false, changeLike: true }] };
  await d.store.set(K.catalog, one);
  assert.equal((await loadCatalog(d)).requestTypes.length, 1, 'an ordinary read within the hour uses the cache');
  let before = calls(j, '/rest/servicedeskapi/servicedesk?');
  assert.equal(((await getSettings(d, admin)) as any).requestTypes.length, 4);
  assert.equal(calls(j, '/rest/servicedeskapi/servicedesk?'), before + 1);
  // "Scan now" / "Scan again" (force) asks Jira too; the hourly re-check within the hour does not.
  await d.store.set(K.catalog, one);
  before = calls(j, '/rest/servicedeskapi/servicedesk?');
  await scanAll(d, true);
  assert.equal(calls(j, '/rest/servicedeskapi/servicedesk?'), before + 1, 'one fresh catalogue read per forced scan');
  assert.equal(((await d.store.get(K.catalog)) as any).requestTypes.length, 4);
  // A failed read is still never cached and never served as "no request types".
  j.faults.push({ match: '/rest/servicedeskapi/servicedesk?', status: 503, once: false });
  const f = await loadCatalog(d, true);
  assert.match(f.failure ?? '', /can't list the service spaces/);
  assert.equal(((await d.store.get(K.catalog)) as any).requestTypes.length, 4, 'the last good catalogue is kept');
  const gf: any = await getSettings(d, admin);
  assert.deepEqual([gf.ok, gf.requestTypes.length], [true, 4], 'Settings shows the last good list');
  assert.match(gf.failure, /can't list the service spaces/, '…under the sentence that says Jira did not answer');
});

/** A scanned fake site whose search answers newest-updated first; `opts.updated` / `opts.created` can be changed later. */
async function site() {
  const opts: FakeOpts = { people: { [ADMIN]: 'Sam Okafor' }, updated: {}, created: {} };
  const j = fakeJira(FX, 100, opts);
  const d = deps(j, new MemStore());
  // every change was last updated before the scan starts (the fake's default times are 29 Nov 11:00 UTC and earlier)
  await scanAll(d);
  await setViewers(d, admin, [AUDITOR]);
  await d.sleep(HOUR); // an hour passes: the stored rows are an hour old
  return Object.assign(d, { j, opts });
}
const iso = (ms: number) => new Date(ms).toISOString();

test('deviation 7: nothing newer than the last scan → the freeze goes ahead and says it checked (one search, no re-read)', async () => {
  const d = await site();
  const searches = calls(d.j, '/search/jql'), approvals = calls(d.j, '/approval');
  const fr: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  assert.equal(fr.ok, true, fr.sentence);
  assert.equal(fr.freeze.count, 40);
  assert.equal(fr.freeze.complete, true);
  // D13 (r4 P0 6): the fake clock is 29 Nov 2026, inside Q4: "complete" is said as of the freeze, with the period still open.
  assert.match(fr.freeze.coverage, /^Complete as of \S+; period still open \(its last day is 2026-12-31, UTC\), so changes approved or created after this freeze are not in it: The scan read every change of the population\. Checked at the freeze: no change was created or updated after the last scan\.$/);
  assert.doesNotMatch(fr.sentence, /re-read/);
  assert.equal(calls(d.j, '/approval'), approvals, 'no change is re-read');
  // one search for newer changes (+ one to name the account that froze it, as before)
  const mine = d.j.calls.slice(-10).filter((c) => c.path.includes('/search/jql') && /^issuetype in /.test(String(c.body?.jql)));
  assert.equal(mine.length, 1);
  assert.deepEqual([mine[0]!.body.jql, mine[0]!.body.maxResults], ['issuetype in (10009) ORDER BY updated DESC, key DESC', 100]);
  assert.ok(calls(d.j, '/search/jql') <= searches + 2);
});

test('deviation 7: a change raised or updated after the last scan is re-read at the freeze and is in it (site 2: CHG-1 was missing while the freeze said complete)', async () => {
  const d = await site();
  // ENGS-40 was commented on after the scan; ENGS-41 was raised after it (the last scan never saw it).
  const ledger: any = await d.store.get(K.ledger);
  await d.store.set(K.ledger, { ...ledger, keys: ledger.keys.filter((k: string) => k !== 'ENGS-41') });
  await d.store.del(K.row('ENGS-41'));
  assert.equal(((await pageWithFreeze(d, guest, { period: { quarter: '2026-Q4' } })) as any).counts.total, 39);
  d.opts.updated!['ENGS-40'] = iso(d.now() - 5 * 60_000);
  d.opts.updated!['ENGS-41'] = iso(d.now() - 2 * 60_000);
  const old40 = (await d.store.get<StoredRow>(K.row('ENGS-40')))!.scannedAt;
  const fr: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  assert.equal(fr.ok, true, fr.sentence);
  assert.equal(fr.freeze.count, 40, 'the change the scan never saw is in the frozen population');
  assert.match(fr.sentence, /2 changes updated since the last scan were re-read first\.$/);
  assert.match(fr.freeze.coverage, /2 changes created or updated after the last scan were re-read at the freeze \(ENGS-41, ENGS-40\)\.$/);
  assert.equal(fr.freeze.complete, true);
  assert.ok((await d.store.get<StoredRow>(K.row('ENGS-40')))!.scannedAt > old40, 'the stale row was read again');
  assert.ok(((await d.store.get(K.ledger)) as any).keys.includes('ENGS-41'), 'and the new change joined the population');
  const csv: any = await exportFreeze(d, guest, { id: fr.freeze.id, format: 'csv' });
  assert.ok(/^ENGS-41,/m.test(csv.content));
  assert.match(csv.content, /# rows: 40 · not truncated · Complete as of \S+; period still open \(its last day is 2026-12-31, UTC\)[^\r\n]* were re-read at the freeze \(ENGS-41, ENGS-40\)\./);
  // a second freeze right after re-reads nothing: both rows are now newer than their last update
  const approvals = calls(d.j, '/approval');
  const again: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  assert.equal(again.ok, true);
  assert.equal(calls(d.j, '/approval'), approvals);
  assert.match(again.freeze.coverage, /no change was created or updated after the last scan\.$/);
});

test('deviation 7: too many newer changes, or no answer from Jira → refused with "Scan now first", nothing frozen, never "complete"', async () => {
  const d = await site();
  const keys = FX.map((f) => f.key).filter((k) => k.startsWith('ENGS-')).slice(0, CATCH_UP_MAX + 1);
  assert.equal(keys.length, CATCH_UP_MAX + 1);
  keys.forEach((k, i) => { d.opts.updated![k] = iso(d.now() - (i + 1) * 1000); d.opts.created![k] = '2026-11-29T05:00:00.000Z'; });
  const approvals = calls(d.j, '/approval');
  const no: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  assert.equal(no.ok, false);
  const fin = ((await d.store.get<Health>(K.health))!.lastScan!.finishedAt).slice(0, 16).replace('T', ' ');
  assert.equal(no.sentence, `Scan now first: 21 changes were created or updated after the last scan (finished ${fin} UTC), for example ${keys[0]}. A freeze now would miss them or hold their old rows, so nothing was frozen.`);
  assert.match(no.action, /A Jira admin presses "Scan now" on this page .* then freeze again\./);
  assert.equal((await listFreezes(d)).length, 0, 'nothing was frozen');
  assert.equal(calls(d.j, '/approval'), approvals, 'and nothing was half re-read');
  // a period that ended before these changes were created cannot hold them: Q3 is not blocked by them
  const q3: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q3' } });
  assert.equal(q3.ok, true, q3.sentence);
  // the admin scans, as the sentence says; then the freeze goes through
  await scanAll(d);
  const ok: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  assert.equal(ok.ok, true, ok.sentence);
  assert.equal(ok.freeze.complete, true);
  // Jira does not answer the check: fail closed
  const before = (await listFreezes(d)).length;
  d.j.faults.push({ match: '/rest/api/3/search/jql', status: 503 });
  const down: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  assert.equal(down.ok, false);
  assert.match(down.sentence, /^Not frozen: Jira did not answer when the app checked for changes newer than the last scan \(finished .* UTC\), so it cannot say this population is complete\.$/);
  assert.match(down.action, /Nothing was frozen\. Try again in a minute\./);
  assert.equal((await listFreezes(d)).length, before);
  // a re-read that fails is a refusal too, with the same next step
  d.opts.updated!['ENGS-40'] = iso(d.now() + 1000);
  const real = d.store.set.bind(d.store);
  d.store.set = async (k: string, v: unknown) => { if (k === K.row('ENGS-40')) throw new Error('boom'); return real(k, v); };
  const half: any = await freezePopulation(d, guest, {});
  d.store.set = real;
  assert.equal(half.ok, false);
  assert.match(half.sentence, /^Scan now first: 1 change was created or updated after the last scan .*for example ENGS-40, and the app could not re-read it just now\. Nothing was frozen\.$/);
  assert.equal((await listFreezes(d)).length, before);
});

test('deviation 7: a change the trigger already re-read at its approval is not "newer"; other request types are not counted; the cap of one scan holds', async () => {
  const d = await site();
  const last = (await d.store.get<Health>(K.health))!.lastScan!;
  // updated after the scan started, but its stored row was written after that update (the live path did it)
  const row = (await d.store.get<StoredRow>(K.row('ENGS-40')))!;
  d.opts.updated!['ENGS-40'] = iso(d.now() - 60_000);
  await d.store.set(K.row('ENGS-40'), { ...row, scannedAt: iso(d.now() - 30_000) });
  assert.deepEqual(await catchUp(d, last, ['10009']), { ok: true, reread: [] });
  // the same change with a row older than its update is re-read
  await d.store.set(K.row('ENGS-40'), row);
  assert.deepEqual(await catchUp(d, last, ['10009']), { ok: true, reread: ['ENGS-40'] });
  // a population already at the cap cannot take a change it has never held
  const ledger: any = await d.store.get(K.ledger);
  await d.store.set(K.ledger, { ...ledger, keys: ledger.keys.filter((k: string) => k !== 'ENGS-41') });
  await d.store.del(K.row('ENGS-41'));
  d.opts.updated!['ENGS-41'] = iso(d.now() - 1000);
  await d.store.set(K.config, { maxIssues: 44 });
  const full = await catchUp(d, last, ['10009']);
  assert.deepEqual([full.ok, (full as any).reason, (full as any).example], [false, 'population_full', 'ENGS-41']);
  const no: any = await freezePopulation(d, guest, {});
  assert.match(no.sentence, /^Scan now first: 1 change is newer than the last scan .*for example ENGS-41, and the population already holds the 44 changes one scan keeps\./);
  // with no issue types on record the app cannot check, so it does not claim it did
  assert.deepEqual([(await catchUp(d, last, [])).ok], [false]);
});

test('deviation 9: the file copied as text (LF line ends, from the read-only box) recomputes with the same nine lines as the downloaded one (CRLF)', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { RECOMPUTE_PY } = await import('../src/period.ts');
  assert.equal(RECOMPUTE_PY.length, 9);
  if (spawnSync('python3', ['--version']).status !== 0) { t.skip('python3 is not installed here'); return; }
  const d = await site();
  // a reason that starts like a formula and holds a comma and a quote: the guarded, quoted cell must survive both forms
  const { setDisposition } = await import('../src/disposition.ts');
  const disp: any = await setDisposition(d, admin, { key: 'ENGS-40', value: 'exception', reason: '=rule "CAB auto", ran as the approver' });
  assert.equal(disp.ok, true, disp.sentence);
  const fr: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  const csv: any = await exportFreeze(d, guest, { id: fr.freeze.id, format: 'csv' });
  assert.ok(csv.content.includes('\r\n') && /'=rule ""CAB auto"", ran as the approver/.test(csv.content));
  const dir = mkdtempSync(join(tmpdir(), 'ga-d11-'));
  try {
    const py = csv.content.split('\r\n').filter((l: string) => l.startsWith('# py| ')).map((l: string) => l.slice('# py| '.length));
    assert.deepEqual(py, RECOMPUTE_PY, 'the file prints the nine lines');
    writeFileSync(join(dir, 'recompute.py'), py.join('\n') + '\n');
    writeFileSync(join(dir, 'downloaded.csv'), csv.content);
    // what a browser's <textarea> gives back when the text is selected and copied: LF line ends
    writeFileSync(join(dir, 'copied.csv'), csv.content.replace(/\r\n/g, '\n'));
    writeFileSync(join(dir, 'copied_no_last_newline.csv'), csv.content.replace(/\r\n/g, '\n').trimEnd());
    for (const f of ['downloaded.csv', 'copied.csv', 'copied_no_last_newline.csv']) {
      const r = spawnSync('python3', ['-I', join(dir, 'recompute.py'), join(dir, f)], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${f}: ${r.stderr}`);
      assert.equal(r.stdout.trim(), fr.freeze.fingerprint, f);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('found while recording: "All dates" with 600 changes freezes (rows are cut into stored values under the 240 KiB limit); a refused write says so and leaves nothing behind', async () => {
  const { chunkRows, CHUNK_MAX_BYTES, KVS_VALUE_MAX_BYTES, fingerprintOf, loadFrozenRows } = await import('../src/period.ts');
  const { getFreeze } = await import('../src/freeze.ts');
  const d = await site();
  // 600 changes: the 45 real rows repeated under new keys in the same project, admitted to the population
  const ledger: any = await d.store.get(K.ledger);
  const base = (await Promise.all(ledger.keys.map((k: string) => d.store.get<StoredRow>(K.row(k))))) as StoredRow[];
  const keys: string[] = [...ledger.keys];
  for (let i = 0; keys.length < 600; i++) { const r = base[i % base.length]!; const key = `ENGS-${5000 + i}`; await d.store.set(K.row(key), { ...r, key }); keys.push(key); }
  await d.store.set(K.ledger, { ...ledger, keys });
  const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
  const fr: any = await freezePopulation(d, guest, {});
  assert.equal(fr.ok, true, fr.sentence);
  assert.equal(fr.freeze.count, 600);
  assert.ok(fr.freeze.chunks >= 3, `${fr.freeze.chunks} stored values`);
  const rows = await loadFrozenRows(d, fr.freeze);
  assert.equal(rows.length, 600);
  assert.ok(bytes(rows.slice(0, 400)) > KVS_VALUE_MAX_BYTES, 'the old cut (400 rows in one value) is over the limit: that was the failure');
  for (let i = 0; i < fr.freeze.chunks; i++) { const b = bytes(await d.store.get(K.freezeChunk(fr.freeze.id, i))); assert.ok(b <= CHUNK_MAX_BYTES && b < KVS_VALUE_MAX_BYTES, `chunk ${i}: ${b} B`); }
  assert.equal(fingerprintOf(fr.freeze, rows), fr.freeze.fingerprint, 'the fingerprint is of all 600 rows');
  const view: any = await getFreeze(d, guest, fr.freeze.id);
  assert.deepEqual([view.ok, view.rows.length, view.sinceFreeze.changed], [true, 600, 0]);
  const csv: any = await exportFreeze(d, guest, { id: fr.freeze.id, format: 'csv' });
  assert.equal(csv.content.trim().split('\r\n').filter((l: string) => !l.startsWith('#')).length, 601);
  assert.ok(bytes(await d.store.get(K.freezeIndex)) < KVS_VALUE_MAX_BYTES);
  // the cut itself: by size and by count, order kept, nothing lost, an empty population is one empty value
  const parts = chunkRows(rows);
  assert.deepEqual(parts.flat().map((r) => r.key), rows.map((r) => r.key));
  assert.deepEqual(chunkRows([]), [[]]);
  assert.deepEqual(chunkRows([1, 2, 3, 4, 5], 1_000_000, 2), [[1, 2], [3, 4], [5]]);
  assert.equal(chunkRows([{ a: 'x'.repeat(100) }, { a: 'y'.repeat(100) }], 150).length, 2);
  // the storage refuses a value (any reason): one sentence, an action, no index entry, no stray rows
  const before = (await listFreezes(d)).length;
  const real = d.store.set.bind(d.store);
  d.store.set = async (k: string, v: unknown) => { if (/^frz:.*:1$/.test(k)) throw new Error('boom: raw storage text'); return real(k, v); };
  const no: any = await freezePopulation(d, guest, {});
  d.store.set = real;
  assert.equal(no.ok, false);
  assert.equal(no.sentence, "Not frozen: the app's storage did not take the 600 frozen rows. Nothing was kept, and no earlier frozen population was touched.");
  assert.match(no.action, /freeze a shorter period/);
  assert.doesNotMatch(JSON.stringify(no), /boom/);
  assert.equal((await listFreezes(d)).length, before);
  assert.equal((await d.store.list('frz:')).length, fr.freeze.chunks, 'only the first freeze\'s values are stored');
});

test('found while recording: a "No" with no exception project says whose step it is, in the answer and in what the panel reads later', async () => {
  const { answerGhost, toPublic } = await import('../src/loop.ts');
  const { panelData } = await import('../src/page.ts');
  const d = await site();
  const ROMAN = '712020:anon-01';
  const lee = { accountId: ROMAN, isAdmin: async () => false };
  const r: any = await answerGhost(d, lee, 'ENGS-40', 'no', '');
  assert.equal(r.ok, true);
  assert.equal(r.sentence, 'Your answer is recorded and written to the change as an internal comment. No exception item was opened, because this site has no exception project set in Ghost Approval.');
  assert.equal(r.action, 'A Jira admin sets it in Apps → Ghost Approval → Settings → "Exception project". Then press "Open the exception item" here; your answer stays as it is.');
  const p: any = await panelData(d, lee, 'ENGS-40');
  assert.deepEqual([p.wasThisYou.answered.exceptionState, p.wasThisYou.answered.exceptionKey, p.wasThisYou.answered.complete], ['not_configured', null, false]);
  // the admin sets the project; the same answer sent again opens the item
  await d.store.set(K.config, { ...(await d.store.get(K.config)), exception: { projectKey: 'EXC', issueTypeId: '10002' } });
  const again: any = await answerGhost(d, lee, 'ENGS-40', 'no', '');
  assert.equal(again.ok, true, again.sentence);
  assert.deepEqual([again.answer.exceptionState, again.answer.complete], ['open', true]);
  assert.match(again.answer.exceptionKey, /^EXC-\d+$/);
  assert.equal(toPublic({ answer: 'yes', by: {}, at: '', note: '', exception: { step: 'not_needed' }, comment: { step: 'done' } } as any).exceptionState, 'none');
});
