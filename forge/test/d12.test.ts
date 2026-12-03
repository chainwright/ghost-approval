// D12 (the open item D11 named): the scan kept its whole queue of changes in ONE stored value (about 165 B per change),
// so it passed the 240 KiB a KVS value may hold near 1,450 changes and "up to 2,000 changes per scan" could not be
// reached. The queue is now cut into stored values by size (and by count), like the frozen rows in D11.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFixtures, fakeJira, deps, MemStore, type Fx } from './fake.ts';
import { runScan, loadQueue, queuedOf, QUEUE_PART_BYTES, QUEUE_REFUSED, setupOf, type Health, type ScanState } from '../src/scan.ts';
import { pageData } from '../src/page.ts';
import { freezePopulation } from '../src/freeze.ts';
import { KVS_VALUE_MAX_BYTES } from '../src/period.ts';
import { APP_BUILD } from '../src/ports.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
const admin = { accountId: '712020:0000aaaa-0000-4000-8000-00000000ad01', isAdmin: async () => true };
const qKeys = (d: ReturnType<typeof deps>) => [...d.store.m.keys()].filter((k) => k.startsWith(K.scanQueuePrefix)).sort();
const REPORTER = '712020:0e31ef96-0000-4000-8000-0000000000b7';

/** n changes: the 45 real records repeated under new keys, each with a created time, a status and a reporter, as a real
 *  search answers (so a queue entry has its real size). */
function bigSite(n: number, store = new MemStore()) {
  const fxs: Fx[] = Array.from({ length: n }, (_, i) => ({ ...FX[i % FX.length]!, key: `CHG-${i + 1}` }));
  const created: Record<string, string> = {};
  for (let i = 0; i < n; i++) created[`CHG-${i + 1}`] = new Date(Date.parse('2026-01-01T00:00:00Z') + i * 60_000).toISOString();
  const j = fakeJira(fxs, 100, { created, reporter: () => REPORTER, status: Object.fromEntries(fxs.filter((_, i) => i % 3 === 0).map((f) => [f.key, 'Awaiting implementation'])) });
  return { j, d: deps(j, store) };
}
async function scanAll(d: ReturnType<typeof deps>, force = true) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: force && n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 400);
  return p;
}

test('build is at least 0.12.0-d12', () => {
  const m = /^0\.(\d+)\.\d+-d(\d+)$/.exec(APP_BUILD);
  assert.ok(m && Number(m[1]) >= 12 && m[1] === m[2], APP_BUILD);
});

test('a scan of 2,000 changes finishes with a store that refuses values over 240 KiB, as Forge KVS does', async () => {
  const { d } = bigSite(2000);
  const p = await scanAll(d);
  assert.equal(p.phase, 'done', p.sentence);
  assert.equal(p.total, 2000);
  const ledger: any = await d.store.get(K.ledger);
  assert.equal(ledger.keys.length, 2000);
  const h = (await d.store.get<Health>(K.health))!;
  assert.equal(h.lastScan!.total, 2000);
  assert.equal(h.lastScan!.truncated, false);
  for (const [k, v] of d.store.m) assert.ok(bytes(v) <= KVS_VALUE_MAX_BYTES, `${k}: ${bytes(v)} B`);
  const s = (await d.store.get<ScanState>(K.scanState))!;
  const queue = await loadQueue(d, s);
  assert.equal(queue.length, 2000);
  assert.equal(new Set(queue.map((e) => e[0])).size, 2000, 'no change twice');
  assert.equal((s as any).queue, undefined, 'the state no longer carries the queue');
  assert.ok(bytes(s) < 2000, `state ${bytes(s)} B`);
  assert.ok(bytes(queue) > KVS_VALUE_MAX_BYTES, `the old single value would be ${bytes(queue)} B: over the limit, that was the failure`);
  const parts = qKeys(d);
  assert.equal(parts.length, s.queueParts);
  assert.ok(parts.length >= 3, `${parts.length} stored values`);
  for (const k of parts) assert.ok(bytes(d.store.m.get(k)) <= QUEUE_PART_BYTES, `${k}: ${bytes(d.store.m.get(k))} B`);
  // what the page then carries (measured here, not on a live site)
  const pg: any = await pageData(d, admin, {});
  assert.equal(pg.rows.length, 2000);
  assert.deepEqual([pg.scan.phase, pg.scan.done, pg.scan.total], ['done', 2000, 2000]);
  console.log(`D12 measure: queue entry avg ${(bytes(queue) / 2000).toFixed(0)} B; one value would be ${bytes(queue)} B; ${parts.length} queue values, largest ${Math.max(...parts.map((k) => bytes(d.store.m.get(k))))} B; state ${bytes(s)} B; ledger ${bytes(ledger)} B; getPage payload for 2,000 rows ${bytes(pg)} B`);
  // and all 2,000 freeze
  const fr: any = await freezePopulation(d, admin, {});
  assert.equal(fr.ok, true, fr.sentence);
  assert.equal(fr.freeze.count, 2000);
});

test('2,001 and 2,150 changes: the scan stops at 2,000, newest-updated first, and says so in the existing words', async () => {
  for (const n of [2001, 2150]) {
    const { d } = bigSite(n);
    const p = await scanAll(d);
    assert.equal(p.phase, 'done', p.sentence);
    assert.equal(p.total, 2000, `${n}`);
    const h = (await d.store.get<Health>(K.health))!;
    assert.deepEqual([h.lastScan!.total, h.lastScan!.truncated, h.lastScan!.maxIssues], [2000, true, 2000]);
    assert.ok(h.lastScan!.readFrom, 'the cut has a date');
    const s = (await d.store.get<ScanState>(K.scanState))!;
    const queue = await loadQueue(d, s);
    assert.equal(queue.length, 2000);
    // newest-updated first: the fake's newest are CHG-1, CHG-2, …; the ones past the cap are left out
    assert.ok(queue.some((e) => e[0] === 'CHG-1') && queue.some((e) => e[0] === 'CHG-2000') && !queue.some((e) => e[0] === 'CHG-2001'));
    assert.equal(queue.reduce((m, e) => Math.min(m, Date.parse(e[8]!)), Infinity), Date.parse(h.lastScan!.readFrom!));
    const pg: any = await pageData(d, admin, {});
    assert.equal(pg.truncated.at, 2000);
    assert.match(pg.truncated.sentence, /^Incomplete: the scan read only changes updated since \d{4}-\d{2}-\d{2} \(it stopped at 2000 changes, newest-updated first\), so all dates may be missing changes\.$/);
    for (const [k, v] of d.store.m) assert.ok(bytes(v) <= KVS_VALUE_MAX_BYTES, `${k}: ${bytes(v)} B`);
  }
});

test('the queue survives budget-limited runs, and a new scan removes the previous scan\'s queue values', async () => {
  const { d } = bigSite(1200);
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 4200, force: n === 0 }); n++; } while (p.phase !== 'done' && n < 5000);
  assert.equal(p.phase, 'done');
  assert.ok(n > 20, `${n} runs`);
  assert.equal(p.total, 1200);
  const s1 = (await d.store.get<ScanState>(K.scanState))!;
  assert.deepEqual((await loadQueue(d, s1)).map((e) => e[0]).sort(), Array.from({ length: 1200 }, (_, i) => `CHG-${i + 1}`).sort());
  const before = qKeys(d);
  assert.ok(before.length >= 2 && before.every((k) => k.startsWith(`${K.scanQueuePrefix}${s1.id}:`)));
  await d.sleep(1000);
  p = await scanAll(d);
  const s2 = (await d.store.get<ScanState>(K.scanState))!;
  assert.notEqual(s2.id, s1.id);
  const after = qKeys(d);
  assert.equal(after.length, s2.queueParts);
  assert.ok(after.every((k) => k.startsWith(`${K.scanQueuePrefix}${s2.id}:`)), 'only the current scan keeps a queue');
});

test('a queue written by build 0.11.0-d11 (one value inside the state) still reads: finished, and mid-scan', async () => {
  const d = deps(fakeJira(FX), new MemStore());
  await scanAll(d);
  const s = (await d.store.get<ScanState>(K.scanState))!;
  const queue = await loadQueue(d, s);
  assert.equal(queue.length, 45);
  const legacy = (over: Partial<ScanState>) => { const o: any = { ...s, queue, ...over }; delete o.queued; delete o.queueParts; return o; };
  const wipe = async () => { for (const k of qKeys(d)) await d.store.del(k); };
  // finished scan in the old shape: the page still counts it, and the next scan replaces it
  await wipe(); await d.store.set(K.scanState, legacy({}));
  assert.equal(queuedOf(await d.store.get<ScanState>(K.scanState)), 45);
  const pg: any = await pageData(d, admin, {});
  assert.deepEqual([pg.scan.phase, pg.scan.done, pg.scan.total, pg.rows.length], ['done', 45, 45, 45]);
  // an old-shape scan stopped in the middle of classifying: it goes on from its cursor and ends in the new shape
  await wipe(); await d.store.set(K.scanState, legacy({ phase: 'classify', cursor: 10, finishedAt: undefined }));
  let p = await runScan(d, { budgetMs: 60_000 });
  assert.equal(p.phase, 'done');
  assert.deepEqual([p.done, p.total, p.scanId], [45, 45, s.id], 'the same scan, finished');
  const s2: any = await d.store.get(K.scanState);
  assert.equal(s2.queue, undefined);
  assert.deepEqual([s2.queued, s2.queueParts], [45, 1]);
  assert.equal(((await d.store.get<any>(K.ledger))!.keys as string[]).length, 45);
  // an old-shape scan stopped while searching
  await wipe(); await d.store.set(K.scanState, legacy({ phase: 'search', cursor: 0, queue: queue.slice(0, 20), nextPageToken: '20', finishedAt: undefined }));
  p = await runScan(d, { budgetMs: 60_000 });
  assert.deepEqual([p.phase, p.total], ['done', 45]);
});

test('a refused queue write gives a sentence and leaves no half-written scan; the last finished scan stays', async () => {
  class Picky extends MemStore { refuse = false; override async set(k: string, v: unknown) { if (this.refuse && k.startsWith('scan:q:') && Array.isArray(v) && v.length > 150) throw new Error('boom: raw storage error text'); return super.set(k, v); } }
  const store = new Picky();
  const { d } = bigSite(400, store);
  await scanAll(d);
  const ledger0 = await d.store.get(K.ledger); const health0 = await d.store.get(K.health);
  await d.sleep(1000);
  store.refuse = true; // the storage now refuses a queue value once it holds more than 150 changes (the second page)
  const p = await scanAll(d);
  assert.equal(p.phase, 'failed');
  assert.equal(p.sentence, QUEUE_REFUSED(200));
  assert.match(p.sentence, /^The scan stopped: the app's storage did not take the list of 200 changes it had found\. Nothing of this scan was kept; the results of the last finished scan are unchanged\. Press Scan again/);
  assert.ok(!/boom|raw storage/.test(JSON.stringify(p)));
  assert.deepEqual(qKeys(d), [], 'no queue value of the refused scan is left');
  const s: any = await d.store.get(K.scanState);
  assert.deepEqual([s.phase, s.queued, s.queueParts, s.cursor, s.nextPageToken, s.leaseUntil, s.queue], ['failed', 0, 0, 0, undefined, undefined, undefined]);
  assert.equal(setupOf(s), null, 'a real failure, not a setup state');
  assert.deepEqual(await d.store.get(K.ledger), ledger0);
  assert.deepEqual(await d.store.get(K.health), health0);
  const pg: any = await pageData(d, admin, {});
  assert.equal(pg.rows.length, 400, 'the page still shows the last finished scan');
  assert.equal(pg.scan.failure, QUEUE_REFUSED(200));
  store.refuse = false;
  const again = await scanAll(d);
  assert.deepEqual([again.phase, again.total], ['done', 400]);
});
