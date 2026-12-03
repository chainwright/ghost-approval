// D22-kv: the hourly run reads far less (scan.ts: row digests, one query for snapshots, dirty marks, finish from memory).
// These tests hold it to: a quiet hourly run reads no row and no snapshot per change; whatever else writes or removes a
// row makes the next hourly run read that row again; a snapshot stored while the run is going is not lost; and what the
// page shows is the same as with the D20 run (the five-step story in d20kv.test.ts compares that value for value).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFixtures, fakeJira, deps, rawEvent, MemStore, type FakeOpts } from './fake.ts';
import { runScan, classifyLive, loadMarks, rowDigest, type RowSums, type ScanState, type StoredRow } from '../src/scan.ts';
import { handleUpdated } from '../src/snapshot.ts';
import { SCHEDULE_BUDGET_MS } from '../src/schedule.ts';
import { pageData } from '../src/page.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const admin = { accountId: '712020:0000aaaa-0000-4000-8000-00000000ad01', isAdmin: async () => true };
const HOUR = 3_600_000;

/** A store that records every read (key or query prefix). */
class ReadStore extends MemStore {
  gets: string[] = [];
  lists: string[] = [];
  hideSnaps = false;
  override async get(k: string) { this.gets.push(k); return super.get(k); }
  override async list(p: string) { this.lists.push(p); const all = await super.list(p); return this.hideSnaps && p === K.snap('') ? all.filter((x) => x.key.startsWith(K.snapMeta)) : all; }
  reset() { this.gets.length = 0; this.lists.length = 0; }
}
function site(opts: FakeOpts = {}, fxs = FX) {
  const o: FakeOpts = { approvals: {}, ...opts };
  const store = new ReadStore();
  const j = fakeJira(fxs, 100, o);
  return Object.assign(deps(j, store, 5), { j, opts: o, store });
}
type Site = ReturnType<typeof site>;
async function scanNow(d: Site) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 400);
  return p;
}
const hourly = (d: Site) => runScan(d, { budgetMs: SCHEDULE_BUDGET_MS, force: false, thrifty: true });

test('a quiet hourly run reads no row and no snapshot per change, and no read marks; the page still reads every change as read', async () => {
  const d = site();
  await scanNow(d);
  await d.sleep(HOUR); await hourly(d); // the first run after "Scan now" compares with the stored rows and stores the digests
  const sums = (await d.store.get<RowSums>(K.sums))!;
  assert.equal(Object.keys(sums.sums).length, FX.length);
  for (const { key, value } of await d.store.list<StoredRow>(K.rowPrefix)) assert.equal(sums.sums[key.slice(4)], rowDigest(value));
  assert.deepEqual(await d.store.list(K.rowDirtyPrefix), [], 'the dirty marks "Scan now" left are gone');
  await d.sleep(HOUR);
  d.store.reset();
  const p = await hourly(d);
  assert.deepEqual([p.phase, p.total, p.sentence], ['done', FX.length, `Scan finished: ${FX.length} changes classified.`]);
  assert.deepEqual(d.store.gets.filter((k) => k.startsWith(K.rowPrefix) || (k.startsWith('snap:') && !k.startsWith(K.snapMeta))), []);
  assert.ok(!d.store.lists.includes(K.rowPrefix), 'the rows are not read again to finish');
  assert.ok(!d.store.lists.includes(K.seenPrefix), 'the previous read marks are removed without being read');
  assert.ok(!d.store.lists.includes(K.scanQueuePrefix), 'no queue to clear after an hourly run');
  const s = (await d.store.get<ScanState>(K.scanState))!;
  assert.deepEqual((await d.store.list(K.seenPrefix)).map((x) => x.key), s.seenParts, 'only this scan keeps read marks');
  const marks = await loadMarks(d);
  assert.equal(marks.size, FX.length);
  const pg: any = await pageData(d, admin, {});
  assert.equal(pg.unread, null);
  assert.ok(pg.rows.every((r: any) => r.scannedAt === new Date(marks.get(r.key)!.at).toISOString()));
});

test('a row written by "Scan now" or the live path is read again by the next hourly run, which then trusts it again', async () => {
  const late = FX.find((f) => f.key === 'ENGS-56')!;
  const store = new ReadStore();
  const jb = fakeJira(FX.filter((f) => f !== late), 100);
  const before: Site = Object.assign(deps(jb, store, 5), { j: jb, opts: {} as FakeOpts, store });
  await scanNow(before);
  await before.sleep(HOUR); await hourly(before);
  // a ghost lands live on a change the last scan did not hold
  const ja = fakeJira(FX, 100);
  const d: Site = Object.assign(deps(ja, store, 5), { j: ja, opts: {} as FakeOpts, store });
  await d.sleep(HOUR);
  const ev = rawEvent(late);
  const r = await handleUpdated(ev, d);
  assert.equal(r.outcome, 'stored');
  const live = await classifyLive(d, late.key);
  assert.equal(live.admitted, true);
  assert.ok(await d.store.get(K.rowDirty(late.key)), 'the live path leaves a dirty mark');
  await d.sleep(HOUR); // the live path scanned the changed population; the next hourly run is due an hour later
  store.reset();
  await hourly(d);
  assert.deepEqual(store.gets.filter((k) => k.startsWith(K.rowPrefix)), [K.row(late.key)], 'only the touched row is read');
  assert.ok(store.gets.includes(K.snap(late.key)), 'and its snapshot on its own');
  assert.equal(await d.store.get(K.rowDirty(late.key)), undefined, 'the mark is removed once dealt with');
  const row = (await d.store.get<StoredRow>(K.row(late.key)))!;
  assert.equal((await d.store.get<RowSums>(K.sums))!.sums[late.key], rowDigest(row));
  assert.equal(row.verdict, live.row!.verdict);
  await d.sleep(HOUR);
  store.reset();
  await hourly(d);
  assert.deepEqual(store.gets.filter((k) => k.startsWith(K.rowPrefix)), []);
});

test('a dirty mark set while the hourly run goes on is kept for the next run', async () => {
  const d = site();
  await scanNow(d);
  await d.sleep(HOUR); await hourly(d);
  await d.sleep(HOUR);
  const t0 = d.now();
  await d.store.set(K.rowDirty('ENGS-40'), { at: t0 + 1 });
  await hourly(d);
  assert.ok(await d.store.get(K.rowDirty('ENGS-40')), 'a mark newer than the run start stays');
});

test('a row removed outside the hourly run (personal data reporting) is written again, not left missing', async () => {
  const d = site();
  await scanNow(d);
  await d.sleep(HOUR); await hourly(d);
  // what privacy.ts eraseNames does for a row that names a closed account
  const { markRowDirty } = await import('../src/scan.ts');
  await markRowDirty(d, 'ENGS-40');
  await d.store.del(K.row('ENGS-40'));
  await d.sleep(HOUR);
  const p = await hourly(d);
  assert.equal(p.sentence, `Scan finished: ${FX.length} changes classified.`);
  assert.ok(await d.store.get(K.row('ENGS-40')), 'the row is back');
  assert.equal(((await pageData(d, admin, {})) as any).unread, null);
});

test('without digests or dirty marks (an older build) a row whose stored copy differs is still written', async () => {
  const d = site();
  await scanNow(d);
  await d.sleep(HOUR); await hourly(d);
  await d.store.del(K.sums);
  const stale = (await d.store.get<StoredRow>(K.row('ENGS-41')))!;
  await d.store.set(K.row('ENGS-41'), { ...stale, sentence: 'written by an older build' });
  await d.sleep(HOUR);
  await hourly(d);
  assert.notEqual((await d.store.get<StoredRow>(K.row('ENGS-41')))!.sentence, 'written by an older build');
});

test('a snapshot stored after the run read all snapshots is used when that change\'s row is written', async () => {
  // the reference: the same story with snapshots visible
  const ghost = FX.find((f) => f.expectedClass === 'ghost' && f.event)!;
  const run = async (hide: boolean) => {
    const d = site();
    await scanNow(d);
    await d.sleep(HOUR); await hourly(d);
    await d.store.del(K.rowDirty(ghost.key));
    // the trigger stores the snapshot, but this run's one query does not see it (it was made a moment before)
    const r = await handleUpdated(rawEvent(ghost), d);
    assert.equal(r.outcome, 'stored');
    await d.store.del(K.rowDirty(ghost.key));
    await d.store.del(K.row(ghost.key));
    await d.store.del(K.sums);
    d.store.hideSnaps = hide;
    await d.sleep(HOUR);
    await hourly(d);
    d.store.hideSnaps = false;
    const { scannedAt: _a, scanId: _b, ...row } = (await d.store.get<StoredRow>(K.row(ghost.key)))!;
    return row;
  };
  const seen = await run(false);
  const hidden = await run(true);
  assert.deepEqual(hidden, seen);
});
