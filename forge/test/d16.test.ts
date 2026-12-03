// D16 (judges round build-r4, P0 8 and P0 7; D14 todo #2 and #3).
// P0 8: the person Jira credits could record the disposition of their own ghost (Q4 CSV, ENGS-71). The app now refuses:
//       a second person must record it. Dispositions stored before this build stay as they are, readable and flagged.
// P0 7: a classify that failed during a scan was only logged; the freeze did not check the stored rows against the scan.
//       The scan now counts what it could not read, the page says it, the freeze refuses while any change is unread, and
//       new freezes are v5: rows_read "N of M" in the hashed header. v3 and v4 files still recompute.
// #2:   the JSON export of a freeze made before 0.13.0-d13 printed the stored "Complete: …" sentence; it now carries the
//       same completeness words as the CSV and the frozen view. Nothing stored changes; the fingerprint still recomputes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { loadFixtures, fakeJira, deps, MemStore } from './fake.ts';
import { runScan } from '../src/scan.ts';
import * as scanMod from '../src/scan.ts';
import { pageData, rowDetail, setViewers } from '../src/page.ts';
import { exportFreeze, freezePopulation, getFreeze, pageWithFreeze } from '../src/freeze.ts';
import { isOwnChange, setDisposition, type StoredDisposition } from '../src/disposition.ts';
import * as periodMod from '../src/period.ts';
import {
  CSV_COLUMNS, FP_V3, FP_V4, FP_VERSION, FINGERPRINT_METHOD, FINGERPRINT_METHOD_V3, RECOMPUTE_PY, WORKED_EXAMPLE, WORKED_EXAMPLE_V4,
  canonical, fingerprint, fingerprintOf, fpHeaderOf, headerLine, rowLine, type FreezeMeta, type FrozenRow,
} from '../src/period.ts';
import { APP_BUILD } from '../src/ports.ts';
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
const FP_V5 = 'ghost-approval-freeze-v5';
const SELF = 'A second person must record the disposition of a change Jira credits to you.';

/** A store whose write of one change's row fails while `failing` holds that key: the classify of that change throws. */
class FlakyStore extends MemStore {
  failing = new Set<string>();
  async set(k: string, v: unknown) { if (this.failing.has(k)) throw new Error('boom: raw storage error text'); return super.set(k, v); }
}
async function scanAll(d: ReturnType<typeof deps>) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  return p;
}
async function site(store: MemStore = new MemStore()) {
  const j = fakeJira(FX, 100, { people: PEOPLE });
  const d = deps(j, store);
  const p = await scanAll(d);
  await setViewers(d, admin, [AUDITOR]);
  await d.store.set(K.managers, { accountIds: [MANAGER] });
  return Object.assign(d, { j, first: p });
}
const csvOf = async (d: Awaited<ReturnType<typeof site>>, id: string) => ((await exportFreeze(d, guest, { id, format: 'csv' })) as any).content as string;
const headLines = (csv: string) => csv.split('\r\n').filter((l) => l.startsWith('# '));
const col = (name: string) => CSV_COLUMNS.findIndex((c) => c.head === name);
const csvRow = (csv: string, key: string): string[] => {
  const line = csv.split('\r\n').find((l) => l.startsWith(key + ','))!;
  const out: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < line.length; i++) { const ch = line[i]!; if (q) { if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cell); cell = ''; } else cell += ch; }
  out.push(cell); return out;
};

test('build is 0.16.0-d16 or later', () => {
  const m = /^0\.(\d+)\.\d+-d(\d+)$/.exec(APP_BUILD);
  assert.ok(m && Number(m[1]) >= 16 && m[1] === m[2], APP_BUILD);
});

// ---- P0 8: self-disposition ----

test('P0 8: the person Jira credits cannot record the disposition of their own change, as a Jira admin or as a listed change manager; a second person can', async () => {
  const d = await site();
  await d.store.set(K.managers, { accountIds: [MANAGER, ROMAN] });
  for (const who of [{ accountId: ROMAN, isAdmin: async () => true }, { accountId: ROMAN, isAdmin: async () => false }]) {
    const r: any = await setDisposition(d, who, { key: 'ENGS-41', value: 'standard_change', reason: 'Standard change SC-12 (patch window)' });
    assert.equal(r.ok, false);
    assert.equal(r.sentence, SELF);
    assert.match(r.action, /another Jira admin or a change manager/i);
    assert.match(r.action, /"Was this you\?"/, 'the action says where the credited person’s own word goes');
  }
  assert.equal(await d.store.get(K.disp('ENGS-41')), undefined, 'nothing was stored');
  // the detail says so before the form is filled in, and offers no form to that viewer
  const own: any = await rowDetail(d, { accountId: ROMAN, isAdmin: async () => true }, 'ENGS-41');
  assert.deepEqual([own.ok, own.canDispose], [true, false]);
  assert.ok(own.disposeBlocked.startsWith(SELF), own.disposeBlocked);
  const other: any = await rowDetail(d, admin, 'ENGS-41');
  assert.deepEqual([other.canDispose, other.disposeBlocked], [true, null]);
  // a hand approval credited to the same person is not an exception row: the older refusal comes first, no self line
  const plain: any = await rowDetail(d, { accountId: ROMAN, isAdmin: async () => true }, 'ENGS-31');
  assert.equal(plain.disposeBlocked, null);
  // a second person: a listed change manager, then another admin
  const ok: any = await setDisposition(d, manager, { key: 'ENGS-41', value: 'exception', reason: 'no CAB minute found' });
  assert.equal(ok.ok, true, ok.sentence);
  assert.deepEqual([ok.disposition.byAccountId, ok.disposition.byIsCredited], [MANAGER, false]);
  assert.doesNotMatch(ok.sentence, /You are also the person Jira credits/);
  // the credited person cannot change what the second person recorded either
  const again: any = await setDisposition(d, { accountId: ROMAN, isAdmin: async () => true }, { key: 'ENGS-41', value: 'control_documented', reason: 'I approved it in the CAB' });
  assert.equal(again.sentence, SELF);
  const st = (await d.store.get<StoredDisposition>(K.disp('ENGS-41')))!;
  assert.deepEqual([st.value, st.by.accountId, st.history.length], ['exception', MANAGER, 0]);
  // only an exception row that credits the viewer is their own: a row with no credited person (implemented with no
  // approval step, went ahead) refuses nobody on this ground, nor does a row that credits somebody else
  assert.equal(isOwnChange({ verdict: 'NO_APPROVAL_IMPLEMENTED', credited: null } as any, ROMAN), false);
  assert.equal(isOwnChange({ verdict: 'PROCEEDED_UNAPPROVED', credited: null } as any, ROMAN), false);
  assert.equal(isOwnChange({ verdict: 'SELF_APPROVED', credited: { accountId: MANAGER } } as any, ROMAN), false);
  assert.equal(isOwnChange({ verdict: 'SELF_APPROVED', credited: { accountId: ROMAN } } as any, ROMAN), true, 'a self-approved change is not signed off by its own approver either');
  assert.equal(isOwnChange({ verdict: 'GHOST', credited: { accountId: ROMAN } } as any, undefined), false);
  assert.equal(isOwnChange({ verdict: 'PERSON', credited: { accountId: ROMAN } } as any, ROMAN), false, 'not an exception row: no disposition to speak of');
  // end to end: an exception row with no credited person takes a disposition from the same account that is refused on its own ghost
  const j2 = fakeJira(FX, 100, { people: PEOPLE, approvals: { 'ENGS-31': { status: 200, body: { size: 0, values: [] } } }, status: { 'ENGS-31': 'Implementing' } });
  const d2 = deps(j2, new MemStore());
  await scanAll(d2);
  const r31: any = await d2.store.get(K.row('ENGS-31'));
  assert.deepEqual([r31.verdict, r31.credited], ['NO_APPROVAL_IMPLEMENTED', null]);
  const roman = { accountId: ROMAN, isAdmin: async () => true };
  assert.equal(((await rowDetail(d2, roman, 'ENGS-31')) as any).disposeBlocked, null);
  const free: any = await setDisposition(d2, roman, { key: 'ENGS-31', value: 'standard_change', reason: 'Standard change SC-3' });
  assert.equal(free.ok, true, free.sentence);
  assert.equal(((await setDisposition(d2, roman, { key: 'ENGS-40', value: 'exception', reason: 'my own ghost' })) as any).sentence, SELF);
});

test('P0 8: a self-disposition stored by an earlier build stays readable and flagged, and nothing stored is rewritten', async () => {
  const d = await site();
  const row: any = await d.store.get(K.row('ENGS-41'));
  // exactly what build 0.15.0-d15 stored when Roman P. disposed his own ghost (ENGS-71 on our site)
  const old: StoredDisposition = {
    key: 'ENGS-41', transitionId: row.evidence.approvalTransitionId, verdict: row.verdict, value: 'standard_change', reason: 'Standard change SC-12 (patch window)',
    by: { accountId: ROMAN, displayName: 'Roman P.' }, byIsCredited: true, at: '2026-12-01T09:00:00.000Z', history: [],
  };
  await d.store.set(K.disp('ENGS-41'), old);
  const frozenCopy = JSON.stringify(old);
  // readable and flagged: page row, detail, freeze, CSV
  const pg: any = await pageWithFreeze(d, guest, {});
  const pr = pg.rows.find((r: any) => r.key === 'ENGS-41');
  assert.deepEqual([pr.disposition.label, pr.disposition.by, pr.disposition.byIsCredited, pr.needsDisposition], ['Standard change (pre-approved)', 'Roman P.', true, false]);
  const det: any = await rowDetail(d, admin, 'ENGS-41');
  assert.equal(det.row.disposition.byIsCredited, true);
  const fr: any = await freezePopulation(d, guest, {});
  assert.equal(fr.ok, true, fr.sentence);
  const cells = csvRow(await csvOf(d, fr.freeze.id), 'ENGS-41');
  assert.equal(cells[col('disposition')], 'standard change (pre-approved)');
  assert.equal(cells[col('disposition_by_account_id')], ROMAN);
  assert.equal(cells[col('disposition_by')], 'Roman P. (also the person Jira credits)');
  // reading, freezing, exporting and a refused attempt by the credited person rewrite nothing
  const r: any = await setDisposition(d, { accountId: ROMAN, isAdmin: async () => true }, { key: 'ENGS-41', value: 'standard_change', reason: 'Standard change SC-12 (patch window)' });
  assert.deepEqual([r.ok, r.sentence], [false, SELF]);
  assert.equal(JSON.stringify(await d.store.get(K.disp('ENGS-41'))), frozenCopy);
  // a second person changes it: the earlier self-disposition is kept in the history, still flagged
  const b: any = await setDisposition(d, admin, { key: 'ENGS-41', value: 'exception', reason: 'SC-12 does not cover production' });
  assert.equal(b.ok, true, b.sentence);
  const st = (await d.store.get<StoredDisposition>(K.disp('ENGS-41')))!;
  assert.deepEqual([st.value, st.byIsCredited, st.history.length, st.history[0]!.value, st.history[0]!.by.accountId, st.history[0]!.byIsCredited, st.history[0]!.at],
    ['exception', false, 1, 'standard_change', ROMAN, true, '2026-12-01T09:00:00.000Z']);
});

// ---- D14 todo #2: the JSON export of a freeze made before 0.13.0-d13 ----

test('D14 #2: the JSON export of a v3 freeze (builds 0.9.0-d9 to 0.12.0-d12) says "Complete as of <frozen_at>; period still open", like its CSV; the stored freeze and its fingerprint are untouched and still recompute', async () => {
  const d = await site();
  const fr: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  assert.equal(fr.ok, true, fr.sentence);
  const rows: FrozenRow[] = ((await getFreeze(d, guest, fr.freeze.id)) as any).rows;
  // the same population as build 0.11.0-d11 stored it: v3 header (10 values), its own method text, the old coverage sentence
  const { periodClosed: _pc, rowsRead: _rr, ...rest } = fr.freeze as FreezeMeta & { rowsRead?: unknown };
  const OLD_SENTENCE = 'Complete: the scan read every change of the population. Checked at the freeze: no change was created or updated after the last scan.';
  const old: FreezeMeta = { ...(rest as FreezeMeta), id: 'f-d11', fpVersion: FP_V3, method: FINGERPRINT_METHOD_V3, build: '0.11.0-d11', fingerprint: '', headerLine: '', coverage: OLD_SENTENCE };
  old.headerLine = headerLine(fpHeaderOf(old));
  old.fingerprint = fingerprint(rows, fpHeaderOf(old));
  assert.equal(JSON.parse(old.headerLine).length, 10);
  await d.store.set(K.freezeChunk('f-d11', 0), rows);
  await d.store.set(K.freezeIndex, { freezes: [old, fr.freeze] });
  const storedBefore = JSON.stringify(await d.store.get(K.freezeIndex)) + JSON.stringify(await d.store.get(K.freezeChunk('f-d11', 0)));
  const ex: any = await exportFreeze(d, guest, { id: 'f-d11', format: 'json' });
  assert.equal(ex.ok, true);
  const js = JSON.parse(ex.content);
  const want = `Complete as of ${old.frozenAt}; period still open (its last day is 2026-12-31, UTC), so changes approved or created after this freeze are not in it: The scan read every change of the population.`;
  assert.ok(js.freeze.coverage.startsWith(want), js.freeze.coverage);
  assert.doesNotMatch(ex.content, /"coverage": "Complete: the scan read/);
  assert.doesNotMatch(js.freeze.coverage, /^Complete: /);
  // the same words as the CSV of the same freeze
  const rowsLine = headLines(await csvOf(d, 'f-d11')).find((l) => l.startsWith('# rows: '))!;
  assert.ok(rowsLine.endsWith(` · ${js.freeze.coverage}`), rowsLine);
  // nothing stored was rewritten
  assert.equal(JSON.stringify(await d.store.get(K.freezeIndex)) + JSON.stringify(await d.store.get(K.freezeChunk('f-d11', 0))), storedBefore);
  // the fingerprint is unchanged and recomputes from the JSON file alone: its header line + the 13 columns of each row
  assert.deepEqual([js.freeze.fingerprint, js.freeze.fpVersion, js.freeze.headerLine, js.freeze.method], [old.fingerprint, FP_V3, old.headerLine, FINGERPRINT_METHOD_V3]);
  assert.equal(fingerprintOf(js.freeze, js.rows), old.fingerprint);
  const text = [js.freeze.headerLine, ...js.rows.map((r: FrozenRow) => rowLine(r, true))].join('\n');
  assert.equal(createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'), old.fingerprint);
  // a freeze of this build reads the same in JSON as it is stored; an incomplete old freeze is never dressed as complete
  const now = JSON.parse(((await exportFreeze(d, guest, { id: fr.freeze.id, format: 'json' })) as any).content);
  assert.equal(now.freeze.coverage, fr.freeze.coverage);
  const inc: FreezeMeta = { ...old, id: 'f-inc', complete: false, coverage: 'Incomplete: the scan read only changes updated since 2026-11-01 (it stopped at 2000 changes, newest-updated first), so this period may be missing changes.', fingerprint: '', headerLine: '' };
  inc.headerLine = headerLine(fpHeaderOf(inc)); inc.fingerprint = fingerprint(rows, fpHeaderOf(inc));
  await d.store.set(K.freezeChunk('f-inc', 0), rows);
  await d.store.set(K.freezeIndex, { freezes: [inc, old, fr.freeze] });
  const ji = JSON.parse(((await exportFreeze(d, guest, { id: 'f-inc', format: 'json' })) as any).content);
  assert.match(ji.freeze.coverage, /^Incomplete: The scan read only changes updated since 2026-11-01/);
});

// ---- P0 7: a failed classify is counted, said, and blocks the freeze; rows_read in a v5 header ----

test('P0 7: a classify that fails during a scan is counted and said on the page, and the freeze refuses until every change is read', async () => {
  const store = new FlakyStore();
  store.failing.add(K.row('ENGS-40'));
  const d = await site(store);
  assert.equal(d.first.phase, 'done');
  assert.match(d.first.sentence, /^Scan finished: 44 of 45 changes read; 1 could not be read \(ENGS-40\)\./, d.first.sentence);
  assert.ok(d.logs.includes('scan: classify failed'));
  const health: any = await d.store.get(K.health);
  assert.deepEqual([health.lastScan.total, health.lastScan.rowsRead, health.lastScan.unread, health.lastScan.unreadKeys], [45, 44, 1, ['ENGS-40']]);
  const pg: any = await pageData(d, admin, {});
  assert.deepEqual([pg.unread.n, pg.unread.total, pg.unread.keys], [1, 45, ['ENGS-40']]);
  assert.match(pg.unread.sentence, /^1 of the 45 changes in the population could not be read in the last scan \(ENGS-40\)\./);
  assert.equal(pg.counts.total, 44, 'the missing row is not counted as if it had been read');
  // the freeze refuses, for any period: the app cannot know which period an unread change belongs to
  for (const period of [undefined, { quarter: '2026-Q4' }]) {
    const fr: any = await freezePopulation(d, guest, period ? { period } : {});
    assert.equal(fr.ok, false);
    assert.ok(fr.sentence.startsWith('1 change could not be read; Scan now, then freeze.'), fr.sentence);
    assert.match(fr.sentence, /ENGS-40/);
    assert.match(fr.sentence, /Nothing was frozen\./);
    assert.match(fr.action, /Scan now/);
  }
  assert.equal(((await d.store.get<{ freezes: unknown[] }>(K.freezeIndex))?.freezes ?? []).length, 0);
  // once the change reads again, the next scan clears it and the freeze goes through
  store.failing.clear();
  const p2 = await scanAll(d);
  assert.equal(p2.sentence, 'Scan finished: 45 changes classified.');
  assert.equal(((await pageData(d, admin, {})) as any).unread, null);
  const ok: any = await freezePopulation(d, guest, {});
  assert.equal(ok.ok, true, ok.sentence);
  assert.deepEqual(ok.freeze.rowsRead, { read: 45, total: 45 });
});

test('P0 7: a row left over from an earlier scan does not pass for a fresh one: the change the last scan could not read is unread, and two failures are both named', async () => {
  const store = new FlakyStore();
  const d = await site(store);
  assert.equal(d.first.sentence, 'Scan finished: 45 changes classified.');
  const stale: any = await d.store.get(K.row('ENGS-40'));
  store.failing.add(K.row('ENGS-40')); store.failing.add(K.row('ENGS-31'));
  await d.sleep(3_600_000);
  const p = await scanAll(d);
  assert.match(p.sentence, /^Scan finished: 43 of 45 changes read; 2 could not be read \(ENGS-31, ENGS-40\)\./, p.sentence);
  assert.deepEqual(await d.store.get(K.row('ENGS-40')), stale, 'the old row is still there, as last read an hour earlier');
  const pg: any = await pageData(d, admin, {});
  assert.deepEqual([pg.unread.n, pg.unread.keys, pg.counts.total], [2, ['ENGS-31', 'ENGS-40'], 45]);
  assert.match(pg.unread.sentence, /last read earlier/);
  const fr: any = await freezePopulation(d, guest, {});
  assert.equal(fr.ok, false);
  assert.ok(fr.sentence.startsWith('2 changes could not be read; Scan now, then freeze.'), fr.sentence);
  // the pure check: no row, an older row, a row with no time; keys sorted the way the file sorts them
  const rc = scanMod.readCheck(['B-10', 'B-9', 'A-1', 'A-2'], [{ key: 'A-1', scannedAt: '2026-12-01T10:00:00.000Z' }, { key: 'B-9', scannedAt: '2026-12-01T08:59:59.999Z' }, { key: 'B-10', scannedAt: '' }, { key: 'Z-1', scannedAt: '2026-12-01T10:00:00.000Z' }], '2026-12-01T09:00:00.000Z');
  assert.deepEqual(rc, { total: 4, read: 1, unread: ['A-2', 'B-9', 'B-10'] });
  assert.deepEqual(scanMod.readCheck(['A-1'], [{ key: 'A-1', scannedAt: '2026-12-01T09:00:00.000Z' }], '2026-12-01T09:00:00.000Z'), { total: 1, read: 1, unread: [] }, 'read at the very start counts');
});

test('P0 7: a new freeze is v5: rows_read "N of M" is in the hashed header line, in the file, the JSON and the frozen view', async () => {
  const d = await site();
  const fr: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  assert.equal(fr.ok, true, fr.sentence);
  const m: FreezeMeta & { rowsRead?: { read: number; total: number } } = fr.freeze;
  assert.equal(FP_VERSION, FP_V5);
  assert.deepEqual([m.fpVersion, m.rowsRead, m.build], [FP_V5, { read: 45, total: 45 }, APP_BUILD]);
  assert.ok(m.count < 45, 'rows_read is about the whole scanned population, not only the rows of the period');
  const h = JSON.parse(m.headerLine!);
  assert.equal(h.length, 12);
  assert.deepEqual([h[0], h[1], h[2], h[5], h[7], h[8], h[9], h[10], h[11]], [FP_V5, '2026-10-01', '2026-12-31', String(m.count), 'true', 'false', '45 of 45', AUDITOR, m.frozenAt]);
  assert.match(FINGERPRINT_METHOD, /"ghost-approval-freeze-v5", period_from, period_to, jql, request_type_ids, count, truncated, complete, period_closed, rows_read, frozen_by_account_id, frozen_at\]/);
  assert.match(FINGERPRINT_METHOD, /rows_read is "N of M"/);
  const g: any = await getFreeze(d, guest, m.id);
  const rows: FrozenRow[] = g.rows;
  assert.equal(fingerprintOf(m, rows), m.fingerprint);
  assert.notEqual(fingerprintOf({ ...m, rowsRead: { read: 44, total: 45 } } as FreezeMeta, rows), m.fingerprint, 'rows_read is hashed');
  assert.notEqual(fingerprintOf({ ...m, periodClosed: true }, rows), m.fingerprint, 'period_closed is still hashed');
  assert.ok(g.example.includes('"ghost-approval-freeze-v5"'));
  const csv = await csvOf(d, m.id);
  const head = headLines(csv);
  assert.ok(head.some((l) => l.startsWith('# rows_read: 45 of 45 changes of the scanned population') && l.includes('(in the fingerprinted header line)')), head.find((l) => l.startsWith('# rows_read')));
  assert.ok(head.includes('# period_closed: false (in the fingerprinted header line)'));
  assert.ok(head.some((l) => l === `# fingerprint_method: ${FINGERPRINT_METHOD}`));
  // the unhashed comment line may be edited without breaking the hash; the header line may not
  assert.equal(recompute(csv), m.fingerprint);
  assert.equal(recompute(csv.replace(/^# rows_read: .*$/m, '# rows_read: edited')), m.fingerprint);
  assert.notEqual(recompute(csv.replace('"45 of 45"', '"44 of 45"')), m.fingerprint);
  const js = JSON.parse(((await exportFreeze(d, guest, { id: m.id, format: 'json' })) as any).content);
  assert.deepEqual(js.freeze.rowsRead, { read: 45, total: 45 });
  // the page's freeze box and the frozen view name the new header value
  const aud = readFileSync(new URL('../ui/src/audit.js', import.meta.url), 'utf8');
  assert.match(aud, /rows read/);
  assert.match(aud, /fact\('Rows read'/);
});

test('P0 7: the v5 worked example recomputes; the v3 and v4 examples are unchanged', () => {
  const ex = (periodMod as any).WORKED_EXAMPLE_V5;
  assert.ok(ex, 'WORKED_EXAMPLE_V5 is exported');
  const text = canonical(ex.rows, ex.header);
  const lines = text.split('\n');
  assert.equal(lines.length, 3);
  assert.deepEqual(JSON.parse(lines[0]!), [FP_V5, '2026-10-01', '2026-12-31', 'issuetype in (10009) ORDER BY key ASC', '108', '2', 'false', 'true', 'true', '2 of 2', '712020:00000000-0000-4000-8000-0000000000a1', '2027-01-04T10:00:00.000Z']);
  assert.equal(createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'), ex.sha256);
  assert.equal(WORKED_EXAMPLE.sha256, '01797f4b04c527b6eb3576bce24d64c984a204547e568331c97bec13b50644d8');
  assert.equal(WORKED_EXAMPLE_V4.sha256, 'f3d0b851f805cb03f4758b3c4b6932e420ac3109b704c0f72383df4673f96785');
  assert.equal(new Set([ex.sha256, WORKED_EXAMPLE.sha256, WORKED_EXAMPLE_V4.sha256]).size, 3);
  assert.ok(periodMod.WORKED_EXAMPLE_TEXT().includes(ex.sha256) && periodMod.WORKED_EXAMPLE_TEXT(FP_V5).includes(`"${FP_V5}"`));
  assert.ok(periodMod.WORKED_EXAMPLE_TEXT(FP_V4).includes(WORKED_EXAMPLE_V4.sha256) && periodMod.WORKED_EXAMPLE_TEXT(FP_V3).includes(WORKED_EXAMPLE.sha256));
});

test('P0 7: v3, v4 and v5 freezes all verify, each file prints its own header and method, and the nine Python lines print the stored fingerprint for all three (CRLF and LF)', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const d = await site();
  assert.equal(((await setDisposition(d, admin, { key: 'ENGS-40', value: 'exception', reason: '=rule "CAB auto", ran as the approver' })) as any).ok, true);
  const fr: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  assert.equal(fr.ok, true, fr.sentence);
  const rows: FrozenRow[] = ((await getFreeze(d, guest, fr.freeze.id)) as any).rows;
  const { periodClosed, rowsRead: _rr, ...rest } = fr.freeze as FreezeMeta & { rowsRead?: unknown };
  // as build 0.12.0-d12 stored it (v3: 10 header values) and as builds 0.13.0-d13 to 0.15.0-d15 stored it (v4: 11)
  const METHOD_V4 = (periodMod as any).FINGERPRINT_METHOD_V4 as string;
  assert.match(METHOD_V4 ?? '', /"ghost-approval-freeze-v4", period_from, period_to, jql, request_type_ids, count, truncated, complete, period_closed, frozen_by_account_id, frozen_at\]/, 'the v4 method text is kept for v4 files');
  const v3: FreezeMeta = { ...(rest as FreezeMeta), id: 'f-v3', fpVersion: FP_V3, method: FINGERPRINT_METHOD_V3, build: '0.12.0-d12', fingerprint: '', headerLine: '',
    coverage: 'Complete: the scan read every change of the population. Checked at the freeze: no change was created or updated after the last scan.' };
  const v4: FreezeMeta = { ...(rest as FreezeMeta), periodClosed, id: 'f-v4', fpVersion: FP_V4, method: METHOD_V4, build: '0.15.0-d15', fingerprint: '', headerLine: '' };
  for (const m of [v3, v4]) { m.headerLine = headerLine(fpHeaderOf(m)); m.fingerprint = fingerprint(rows, fpHeaderOf(m)); }
  assert.deepEqual([JSON.parse(v3.headerLine!).length, JSON.parse(v4.headerLine!).length, JSON.parse(fr.freeze.headerLine).length], [10, 11, 12]);
  assert.deepEqual([JSON.parse(v3.headerLine!)[0], JSON.parse(v4.headerLine!)[0], JSON.parse(fr.freeze.headerLine)[0]], [FP_V3, FP_V4, FP_V5]);
  assert.equal(new Set([v3.fingerprint, v4.fingerprint, fr.freeze.fingerprint]).size, 3);
  await d.store.set(K.freezeChunk('f-v3', 0), rows);
  await d.store.set(K.freezeChunk('f-v4', 0), rows);
  await d.store.set(K.freezeIndex, { freezes: [v4, v3, fr.freeze] });
  const files: [string, string, string][] = [];
  for (const m of [v3, v4, fr.freeze as FreezeMeta]) {
    const g: any = await getFreeze(d, guest, m.id);
    assert.equal(g.ok, true);
    assert.equal(fingerprintOf(m, g.rows), m.fingerprint, `${m.fpVersion} verifies by its own header`);
    assert.ok(g.columnNotes && g.example.includes(`"${m.fpVersion}"`), `${m.fpVersion}: its own worked example`);
    const csv = await csvOf(d, m.id);
    const head = headLines(csv);
    assert.ok(head.includes(`# fingerprint_header_line: ${m.headerLine}`) && head.includes(`# fingerprint_method: ${m.method}`), m.fpVersion);
    assert.equal(csv.split('\r\n').find((l) => !l.startsWith('#'))!.split(',').length, 26, 'the same 26 columns in all three');
    assert.equal(recompute(csv), m.fingerprint, m.fpVersion);
    files.push([m.fpVersion!.slice(-2), csv, m.fingerprint]);
    // rows_read: in the hash for v5, said as not recorded for the older two (never a made-up number)
    const rr = head.find((l) => l.startsWith('# rows_read: '))!;
    if (m.fpVersion === FP_V5) assert.match(rr, /^# rows_read: 45 of 45 /); else assert.match(rr, new RegExp(`^# rows_read: not recorded: this population was frozen by build ${m.build.replace(/\./g, '\\.')}`));
    assert.ok(head.includes(`# period_closed: false ${m.fpVersion === FP_V3 ? '(worked out from the period and frozen_at; this older file does not carry it in its fingerprint)' : '(in the fingerprinted header line)'}`), m.fpVersion);
  }
  if (spawnSync('python3', ['--version']).status !== 0) { t.skip('python3 is not installed here'); return; }
  const dir = mkdtempSync(join(tmpdir(), 'ga-d16-'));
  try {
    for (const [name, csv, fp] of files) {
      const py = csv.split('\r\n').filter((l) => l.startsWith('# py| ')).map((l) => l.slice('# py| '.length));
      assert.deepEqual(py, RECOMPUTE_PY, `${name}: the file prints the same nine lines`);
      assert.equal(py.length, 9);
      writeFileSync(join(dir, `${name}.py`), py.join('\n') + '\n');
      writeFileSync(join(dir, `${name}_crlf.csv`), csv);
      writeFileSync(join(dir, `${name}_lf.csv`), csv.replace(/\r\n/g, '\n'));
      for (const f of [`${name}_crlf.csv`, `${name}_lf.csv`]) {
        const r = spawnSync('python3', ['-I', join(dir, `${name}.py`), join(dir, f)], { encoding: 'utf8' });
        assert.equal(r.status, 0, `${f}: ${r.stderr}`);
        assert.equal(r.stdout.trim(), fp, f);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('P0 7: a scan state and a health record written by build 0.15.0-d15 (no unread fields) still read: the check is made from the rows themselves', async () => {
  const d = await site();
  const health: any = await d.store.get(K.health);
  delete health.lastScan.rowsRead; delete health.lastScan.unread; delete health.lastScan.unreadKeys; health.build = '0.15.0-d15';
  await d.store.set(K.health, health);
  assert.equal(((await pageData(d, admin, {})) as any).unread, null);
  const fr: any = await freezePopulation(d, guest, {});
  assert.equal(fr.ok, true, fr.sentence);
  assert.deepEqual(fr.freeze.rowsRead, { read: 45, total: 45 });
  // and a row that went missing after that scan is caught at the freeze, whatever the scan recorded
  await d.store.del(K.row('ENGS-44'));
  const no: any = await freezePopulation(d, guest, {});
  assert.equal(no.ok, false);
  assert.ok(no.sentence.startsWith('1 change could not be read; Scan now, then freeze.'), no.sentence);
});

/** An auditor's recompute from the file alone, in JS (the Python is run for real above). */
function recompute(csv: string): string {
  const nl = csv.includes('\r\n') ? '\r\n' : '\n';
  const lines = csv.split(nl);
  const line1 = lines.find((l) => l.startsWith('# fingerprint_header_line: '))!.split(': ').slice(1).join(': ');
  const body = lines.filter((l) => !l.startsWith('#') && l.length).slice(1);
  const cells = (l: string) => { const out: string[] = []; let cur = '', q = false; for (let i = 0; i < l.length; i++) { const c = l[i]!; if (q) { if (c === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out; };
  const u = (c: string) => (c.startsWith("'") ? c.slice(1) : c);
  const text = [line1, ...body.map((l) => JSON.stringify(cells(l).slice(0, 13).map(u)))].join('\n');
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}
