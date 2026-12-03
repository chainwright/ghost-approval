// D20-kv: the hourly run stores only what changed (scan.ts runScan with thrifty, schedule.ts). These tests hold it to
// two things: what a viewer, the tool, a freeze and its CSV get is the same as when every row was written every hour;
// and the lease and the resume after a stop or a dead invocation still work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadFixtures, fakeJira, deps, rawEvent, MemStore, type FakeOpts } from './fake.ts';
import { runScan, classifyLive, loadMarks, sameRow, BEAT_MS, SEEN_PART, type Health, type ScanState, type SeenPart, type StoredRow } from '../src/scan.ts';
import { handleUpdated } from '../src/snapshot.ts';
import { scheduledRun, SCHEDULE_BUDGET_MS } from '../src/schedule.ts';
import { pageData, panelData, rowDetail, setViewers } from '../src/page.ts';
import { classifyApproval } from '../src/mcp.ts';
import { exportFreeze, freezePopulation } from '../src/freeze.ts';
import { loadCatalog } from '../src/settings.ts';
import { storedAccounts } from '../src/privacy.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const ADMIN = '712020:0000aaaa-0000-4000-8000-00000000ad01';
const admin = { accountId: ADMIN, isAdmin: async () => true };
const GONE = { status: 404, body: { errorMessage: 'Issue does not exist' } };

/** A store that can refuse chosen writes and reads, and counts the writes per key. */
class WatchedStore extends MemStore {
  failSet = new Set<string>();
  failGet = new Set<string>();
  sets: string[] = [];
  override async set(k: string, v: unknown) { if (this.failSet.has(k)) throw new Error('boom: raw storage error text'); this.sets.push(k); return super.set(k, v); }
  override async get(k: string) { if (this.failGet.has(k)) throw new Error('boom: raw storage error text'); return super.get(k); }
  keys(prefix: string) { return [...this.m.keys()].filter((k) => k.startsWith(prefix)).sort(); }
}

function site(opts: FakeOpts = {}, tick = 5, fxs = FX) {
  const o: FakeOpts = { approvals: {}, ...opts };
  const store = new WatchedStore();
  const j = fakeJira(fxs, 100, o);
  return Object.assign(deps(j, store, tick), { j, opts: o, store });
}
type Site = ReturnType<typeof site>;
async function scanNow(d: Site) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 400);
  return p;
}
const hourly = (d: Site, thrifty = true) => runScan(d, { budgetMs: SCHEDULE_BUDGET_MS, force: false, thrifty });
const HOUR = 3_600_000;
const approvalCalls = (d: Site, key: string, from = 0) => d.j.calls.slice(from).filter((c) => c.path.startsWith(`/rest/servicedeskapi/request/${key}/approval`)).length;

/** Everything a person or an agent can get out of the app about the scan, in one value. */
async function view(d: Site) {
  const state = (await d.store.get<ScanState>(K.scanState))!;
  return {
    page: await pageData(d, admin, {}),
    quarter: await pageData(d, admin, { period: { quarter: '2026-Q4' } }),
    details: [await rowDetail(d, admin, 'ENGS-40'), await rowDetail(d, admin, 'ENGS-41'), await rowDetail(d, admin, 'ENGS-31')],
    panel: await panelData(d, admin, 'ENGS-41'),
    tool: await classifyApproval(d, { issueKey: 'ENGS-41' }, { principal: { accountId: ADMIN } }, async () => true),
    health: await d.store.get<Health>(K.health),
    state: [state.id, state.phase, state.cursor, state.queued, state.failed, state.unread, state.unreadKeys, state.finishedAt, state.leaseUntil],
  };
}

/** The same site and the same hours, with the hourly run storing every row (as before D20) or only what changed. */
async function story(thrifty: boolean) {
  const d = site();
  const views: unknown[] = [];
  await scanNow(d);
  await setViewers(d, admin, [ADMIN]);
  // hour 1: nothing changed
  await d.sleep(HOUR); await hourly(d, thrifty); views.push(await view(d));
  // hour 2: one change's approval record is gone
  d.opts.approvals!['ENGS-41'] = GONE;
  await d.sleep(HOUR); await hourly(d, thrifty); views.push(await view(d));
  // hour 3: one change cannot be read (its classify throws)
  await d.store.set(K.rowDirty('ENGS-40'), { at: d.now() }); // D22: see the read-marks test below
  d.store.failGet.add(K.snap('ENGS-40'));
  await d.sleep(HOUR); await hourly(d, thrifty);
  d.store.failGet.clear(); views.push(await view(d));
  // hour 4: it reads again; then a ghost lands live, and the population is frozen
  await d.sleep(HOUR); await hourly(d, thrifty); views.push(await view(d));
  const late = FX.find((f) => f.key === 'ENGS-56')!;
  await handleUpdated(rawEvent(late), d);
  const live = await classifyLive(d, late.key);
  views.push(live, await view(d));
  const fr: any = await freezePopulation(d, admin, {});
  const csv: any = await exportFreeze(d, admin, { id: fr.freeze?.id, format: 'csv' });
  const json: any = await exportFreeze(d, admin, { id: fr.freeze?.id, format: 'json' });
  return { d, views, fr, csv: csv.content as string, json: json.content as string };
}

test('the page, the row detail, the panel, the tool, the freeze, its CSV and its fingerprint are the same whether the hourly run writes every row or only what changed', async () => {
  const plain = await story(false);
  const thrifty = await story(true);
  assert.equal(plain.fr.ok, true, plain.fr.sentence);
  assert.deepEqual(thrifty.views, plain.views);
  assert.deepEqual(thrifty.fr, plain.fr);
  assert.equal(thrifty.fr.freeze.fingerprint, plain.fr.freeze.fingerprint);
  assert.equal(thrifty.csv, plain.csv);
  assert.equal(thrifty.json, plain.json);
  // and the story did contain what it claims: an unread change in hour 3, read again in hour 4
  const v: any[] = plain.views;
  assert.equal(v[0].page.unread, null);
  assert.deepEqual([v[2].page.unread.n, v[2].page.unread.keys], [1, ['ENGS-40']]);
  assert.match(v[2].page.unread.sentence, /shown as last read earlier/);
  assert.equal(v[3].page.unread, null);
  assert.notEqual(v[1].details[1].row.verdict, v[0].details[1].row.verdict, 'hour 2 changed the row of ENGS-41');
  // the thrifty story wrote far fewer rows
  const rowSets = (s: typeof plain) => s.d.store.sets.filter((k) => k.startsWith('row:')).length;
  assert.ok(rowSets(plain) >= 5 * 44, `${rowSets(plain)}`);
  assert.ok(rowSets(thrifty) <= 45 + 6, `${rowSets(thrifty)} row writes in the thrifty story`);
});

test('an hourly run that finds nothing changed writes no row, no queue and no ledger; every row still reads as read in that run', async () => {
  const d = site();
  await scanNow(d);
  const rowsBefore = JSON.stringify(await d.store.list(K.rowPrefix));
  const ledgerBefore = await d.store.get(K.ledger);
  await d.sleep(HOUR);
  d.store.sets.length = 0;
  const start = d.now();
  const p = await hourly(d);
  assert.deepEqual([p.phase, p.done, p.total, p.sentence], ['done', 45, 45, 'Scan finished: 45 changes classified.']);
  const wrote = [...new Set(d.store.sets)].sort();
  // D22: the first hourly run after a "Scan now" also stores the row digests (K.sums); a later quiet run does not.
  assert.deepEqual(wrote.filter((k) => !k.startsWith(K.seenPrefix)), [K.catalogAt, K.health, K.scanState, K.sums].sort(), wrote.join(', '));
  assert.equal(d.store.sets.filter((k) => k === K.scanState).length, 2, 'the state is written when the run takes the lease and when it ends');
  assert.equal(JSON.stringify(await d.store.list(K.rowPrefix)), rowsBefore, 'the stored rows are untouched');
  assert.deepEqual(await d.store.get(K.ledger), ledgerBefore);
  assert.deepEqual(d.store.keys(K.scanQueuePrefix), [], 'no queue value');
  for (const f of FX) assert.equal(approvalCalls(d, f.key, 0) >= 2, true, `${f.key} was read from Jira again`);
  const s = (await d.store.get<ScanState>(K.scanState))!;
  assert.deepEqual([s.queued, s.queueParts, s.cursor, s.leaseUntil], [45, 0, 45, undefined]);
  const marks = await loadMarks(d);
  assert.equal(marks.size, 45);
  const h = (await d.store.get<Health>(K.health))!;
  assert.deepEqual([h.lastScan!.id, h.lastScan!.total, h.lastScan!.rowsRead, h.lastScan!.unread], [s.id, 45, 45, 0]);
  const pg: any = await pageData(d, admin, {});
  assert.equal(pg.unread, null);
  assert.equal(pg.rows.length, 45);
  for (const r of pg.rows) assert.ok(Date.parse(r.scannedAt) >= start, `${r.key} reads as checked in this run (${r.scannedAt})`);
  // the personal-data report gives each account the time its row was last read, as before
  const who = (await d.store.get<StoredRow>(K.row('ENGS-40')))!.credited!.accountId;
  assert.ok(Date.parse((await storedAccounts(d)).find((a) => a.accountId === who)!.updatedAt) >= start);
  // the stored row keeps its older time; the read mark carries the new one, to the millisecond the row was read
  const raw = (await d.store.get<StoredRow>(K.row('ENGS-40')))!;
  assert.ok(Date.parse(raw.scannedAt) < start);
  const det: any = await rowDetail(d, admin, 'ENGS-40');
  assert.equal(det.row.scannedAt, new Date(marks.get('ENGS-40')!.at).toISOString());
  assert.equal(det.detail.raw.scanId, s.id);
});

test('a row that differs is written; the others are not', async () => {
  const d = site();
  await scanNow(d);
  d.opts.approvals!['ENGS-41'] = GONE;
  await d.sleep(HOUR);
  d.store.sets.length = 0;
  await hourly(d);
  assert.deepEqual(d.store.sets.filter((k) => k.startsWith('row:')), [K.row('ENGS-41')]);
  const row = (await d.store.get<StoredRow>(K.row('ENGS-41')))!;
  const s = (await d.store.get<ScanState>(K.scanState))!;
  assert.equal(row.scanId, s.id);
  assert.ok(!(await loadMarks(d)).has('ENGS-41'), 'a written row needs no mark');
  assert.equal(((await pageData(d, admin, {})) as any).unread, null);
});

test('sameRow: only the read time and the scan id may differ', () => {
  const a = { key: 'A-1', verdict: 'PERSON', sentence: 's', evidence: { views: ['asApp'], notes: [] }, scannedAt: '2026-12-01T10:00:00.000Z', scanId: 's1' } as unknown as StoredRow;
  assert.ok(sameRow(a, { ...a, scannedAt: '2026-12-01T11:00:00.000Z', scanId: 's2' }));
  assert.ok(sameRow(a, JSON.parse(JSON.stringify({ scanId: 's9', evidence: { notes: [], views: ['asApp'] }, sentence: 's', verdict: 'PERSON', key: 'A-1', scannedAt: 'x' }))), 'key order does not matter');
  assert.ok(!sameRow(a, { ...a, sentence: 's.' }));
  assert.ok(!sameRow(a, { ...a, completedAt: '2026-12-01T09:00:00.000Z' }));
  assert.ok(!sameRow(a, { ...a, evidence: { ...a.evidence, views: ['asApp', 'snapshot'] } } as StoredRow));
});

test('the first scan of a site, run by the hourly trigger, writes every row', async () => {
  const d = site();
  const p = await hourly(d);
  assert.deepEqual([p.phase, p.total], ['done', 45]);
  assert.equal(d.store.keys(K.rowPrefix).length, 45);
  assert.equal((await loadMarks(d)).size, 0);
  assert.equal(((await d.store.get<any>(K.ledger)).keys as string[]).length, 45);
});

test('the lease: while an hourly run is under way a second scan is refused, also minutes into the run', async () => {
  const d = site({}, 2000); // one Jira call takes two seconds: the run lasts minutes
  await scanNow(d);
  await d.sleep(HOUR);
  const seen: { at: number; busy: boolean | undefined; phase: string }[] = [];
  const inner = d.jira;
  let calls = 0, t0 = 0, nested = false, searched = false;
  d.jira = async (m, p, b) => {
    const r = await inner(m, p, b);
    calls += 1;
    if (p === '/rest/api/3/search/jql') searched = true;
    // from the first search on: the lease is taken just before it (the catalogue is read before that, as it always was)
    if (!nested && searched && calls % 25 === 0) {
      nested = true;
      for (const force of [false, true]) {
        const q = await runScan(d, { budgetMs: 20_000, force });
        seen.push({ at: d.now() - t0, busy: q.busy, phase: q.phase });
      }
      nested = false;
    }
    return r;
  };
  d.store.sets.length = 0;
  t0 = d.now();
  const p = await hourly(d);
  d.jira = inner;
  assert.equal(p.phase, 'done');
  assert.ok(d.now() - t0 > 90_000, `the run took ${d.now() - t0} ms, longer than one lease`);
  assert.ok(seen.length >= 6 && seen.some((x) => x.at > 70_000), JSON.stringify(seen));
  for (const x of seen) assert.equal(x.busy, true, `a scan asked for at ${x.at} ms was let in`);
  // the lease was renewed about every BEAT_MS, not after each batch of five
  const stateWrites = d.store.sets.filter((k) => k === K.scanState).length;
  assert.ok(stateWrites >= 3 && stateWrites <= Math.ceil((d.now() - t0) / BEAT_MS) + 2, `${stateWrites} state writes in ${d.now() - t0} ms`);
  assert.equal((await d.store.get<ScanState>(K.scanState))!.leaseUntil, undefined, 'and released at the end');
  assert.equal((await runScan(d, { budgetMs: 20_000, force: true })).busy, undefined, 'a scan can start again');
});

test('an hourly run that runs out of budget stores its queue and cursor; the next run goes on from there and reads nothing twice', async () => {
  const d = site({}, 150);
  await scanNow(d);
  await d.sleep(HOUR);
  const from = d.j.calls.length;
  let p = await runScan(d, { budgetMs: 6000, thrifty: true });
  assert.equal(p.phase, 'classify');
  assert.ok(p.done > 0 && p.done < 45, `${p.done}`);
  const s1 = (await d.store.get<ScanState>(K.scanState))!;
  assert.deepEqual([s1.phase, s1.cursor, s1.queued, s1.queueParts, s1.leaseUntil], ['classify', p.done, 45, 1, undefined]);
  assert.deepEqual(d.store.keys(K.scanQueuePrefix), [K.scanQueue(s1.id, 0)]);
  assert.equal((await loadMarks(d)).size >= p.done, true, 'the changes read so far are marked');
  let n = 1;
  while (p.phase !== 'done' && n < 50) { p = await runScan(d, { budgetMs: 6000, thrifty: true }); n++; }
  assert.equal(p.phase, 'done');
  assert.ok(n >= 3, `${n} invocations`);
  assert.equal(p.scanId, s1.id, 'the same scan');
  for (const f of FX) assert.equal(approvalCalls(d, f.key, from), 1, `${f.key} read once`);
  assert.deepEqual(d.store.keys(K.scanQueuePrefix), [], 'a finished scan keeps no queue value');
  const s2 = (await d.store.get<ScanState>(K.scanState))!;
  assert.deepEqual([s2.queued, s2.queueParts, s2.cursor], [45, 0, 45]);
  assert.equal(((await pageData(d, admin, {})) as any).unread, null);
  // a stopped hourly run can also be finished from the page ("Scan now" stores every step, as before)
  await d.sleep(HOUR);
  p = await runScan(d, { budgetMs: 6000, thrifty: true });
  assert.equal(p.phase, 'classify');
  p = await runScan(d, { budgetMs: 60_000 });
  assert.deepEqual([p.phase, p.total], ['done', 45]);
  assert.equal(((await pageData(d, admin, {})) as any).unread, null);
});

test('an hourly run that dies mid-way: the lease blocks a second scan until it runs out, then the same scan starts over and finishes', async () => {
  const d = site({}, 1000);
  await scanNow(d);
  d.opts.approvals!['ENGS-31'] = GONE; // the first batch holds a row that differs, so something is written before the death
  await d.sleep(HOUR);
  // the invocation dies at its second lease renewal (a storage error nothing catches, like a killed function)
  const set = d.store.set.bind(d.store);
  let stateWrites = 0;
  d.store.set = async (k: string, v: unknown) => { if (k === K.scanState && ++stateWrites === 3) throw new Error('killed'); return set(k, v); };
  await assert.rejects(hourly(d), /killed/);
  d.store.set = set;
  const dead = (await d.store.get<ScanState>(K.scanState))!;
  assert.deepEqual([dead.phase, dead.cursor, dead.queued, dead.queueParts], ['search', 0, 0, 0], 'the state is as last stored: nothing half-written');
  assert.ok((dead.leaseUntil ?? 0) > d.now());
  const blocked = await runScan(d, { budgetMs: 20_000, force: true });
  assert.equal(blocked.busy, true, 'the lease of the dead run still blocks a second scan');
  assert.equal(((await pageData(d, admin, {})) as any).rows.length, 45, 'the page still shows the last finished scan');
  await d.sleep(61_000);
  const p = await hourly(d);
  assert.deepEqual([p.phase, p.total, p.scanId], ['done', 45, dead.id]);
  assert.equal(p.sentence, 'Scan finished: 45 changes classified.');
  const pg: any = await pageData(d, admin, {});
  assert.equal(pg.unread, null);
  assert.equal(pg.rows.length, 45);
  const h = (await d.store.get<Health>(K.health))!;
  assert.deepEqual([h.lastScan!.id, h.lastScan!.rowsRead, h.lastScan!.unread], [dead.id, 45, 0]);
});

test('read marks are folded when the next scan finishes: older parts go, and a change the newer scan could not read keeps the time it was last read', async () => {
  const d = site();
  await scanNow(d);
  await d.sleep(HOUR); await hourly(d);
  const s1 = (await d.store.get<ScanState>(K.scanState))!;
  const at1 = (await loadMarks(d)).get('ENGS-40')!.at;
  assert.deepEqual(d.store.keys(K.seenPrefix), [K.seen(s1.id, 0)]);
  // D22: the hourly run reads a change's snapshot on its own only when something else has touched the change (a dirty
  // mark); until D22 it read it for every change. The mark makes the failing read happen as before.
  await d.store.set(K.rowDirty('ENGS-40'), { at: d.now() });
  d.store.failGet.add(K.snap('ENGS-40'));
  await d.sleep(HOUR);
  const p = await hourly(d);
  d.store.failGet.clear();
  assert.match(p.sentence, /^Scan finished: 44 of 45 changes read; 1 could not be read \(ENGS-40\)\./);
  const s2 = (await d.store.get<ScanState>(K.scanState))!;
  assert.deepEqual(d.store.keys(K.seenPrefix), [K.seen(s2.id, 0)], 'only the last finished scan keeps marks');
  const kept = (await d.store.get<StoredRow>(K.row('ENGS-40')))!;
  assert.deepEqual([kept.scannedAt, kept.scanId], [new Date(at1).toISOString(), s1.id], 'its row now carries the time of the read an hour earlier');
  const pg: any = await pageData(d, admin, {});
  assert.deepEqual([pg.unread.n, pg.unread.keys, pg.counts.total], [1, ['ENGS-40'], 45]);
  const fr: any = await freezePopulation(d, admin, {});
  assert.equal(fr.ok, false);
  assert.ok(fr.sentence.startsWith('1 change could not be read; Scan now, then freeze.'), fr.sentence);
  // "Scan now" writes every row again and leaves no mark behind
  await d.sleep(1000);
  await scanNow(d);
  assert.deepEqual(d.store.keys(K.seenPrefix), []);
  const s3 = (await d.store.get<ScanState>(K.scanState))!;
  for (const { value } of await d.store.list<StoredRow>(K.rowPrefix)) assert.equal(value.scanId, s3.id);
  assert.equal(((await pageData(d, admin, {})) as any).unread, null);
});

test('read marks are stored in parts of at most SEEN_PART; a refused part leaves its changes unread, and says so', async () => {
  const fxs = Array.from({ length: 1100 }, (_, i) => ({ ...FX[i % FX.length]!, key: `CHG-${i + 1}` }));
  const d = site({}, 5, fxs);
  await scanNow(d);
  await d.sleep(HOUR); await hourly(d);
  const s = (await d.store.get<ScanState>(K.scanState))!;
  const parts = await d.store.list<SeenPart>(K.seenPrefix);
  assert.deepEqual(parts.map((x) => x.key).sort(), [0, 500, 1000].map((i) => K.seen(s.id, i)).sort());
  assert.deepEqual(parts.map((x) => x.value.keys.length).sort((a, b) => a - b), [100, SEEN_PART, SEEN_PART]);
  assert.equal(((await pageData(d, admin, {})) as any).unread, null);
  await d.sleep(HOUR);
  const next = `s${d.now()}`;
  d.store.failSet.add(K.seen(next, 500));
  const p = await hourly(d);
  assert.equal(p.scanId, next);
  assert.match(p.sentence, /^Scan finished: 600 of 1100 changes read; 500 could not be read /);
  assert.ok(d.logs.includes('scan: read marks not stored'));
  assert.equal(((await pageData(d, admin, {})) as any).unread.n, 500);
});

test('a new change in the population: the hourly run writes the ledger with it; an unchanged list is left alone', async () => {
  const late = FX.find((f) => f.key === 'ENGS-56')!;
  const store = new WatchedStore();
  const jb = fakeJira(FX.filter((f) => f !== late), 100);
  const before: Site = Object.assign(deps(jb, store), { j: jb, opts: {} as FakeOpts, store });
  await scanNow(before);
  const l0: any = await store.get(K.ledger);
  await before.sleep(HOUR); await hourly(before);
  assert.deepEqual(await store.get(K.ledger), l0);
  const after = deps(fakeJira(FX, 100), store);
  await after.sleep(2 * HOUR);
  const p = await runScan(after, { budgetMs: SCHEDULE_BUDGET_MS, thrifty: true });
  assert.deepEqual([p.phase, p.total], ['done', 45]);
  const l1: any = await store.get(K.ledger);
  assert.equal(l1.keys.length, 45);
  assert.ok(l1.keys.includes('ENGS-56'));
  assert.equal(l1.scanId, p.scanId);
  assert.ok(await store.get(K.row('ENGS-56')));
});

test('the request-type catalogue: read again and found the same, only the time of the read is stored; a changed list is stored whole', async () => {
  const d = site();
  const first = await loadCatalog(d);
  const stored: any = await d.store.get(K.catalog);
  assert.equal(stored.at, first.at);
  d.store.sets.length = 0;
  await d.sleep(HOUR + 1000);
  const calls = d.j.calls.length;
  const again = await loadCatalog(d);
  assert.ok(d.j.calls.length > calls, 'an hour on, Jira is asked again');
  assert.deepEqual(again.requestTypes, first.requestTypes);
  assert.deepEqual(d.store.sets, [K.catalogAt]);
  assert.deepEqual(await d.store.get(K.catalog), stored, 'the catalogue value is not written again');
  // within the next hour the cache answers, by the time of that second read
  await d.sleep(HOUR - 5000);
  const c2 = d.j.calls.length;
  const cachedRead = await loadCatalog(d);
  assert.equal(d.j.calls.length, c2, 'no Jira call inside the hour');
  assert.deepEqual(cachedRead.requestTypes, first.requestTypes);
  await d.sleep(10_000);
  await loadCatalog(d);
  assert.ok(d.j.calls.length > c2, 'and it runs out an hour after that read');
  // "Scan now" reads fresh; the same list still costs only the time
  d.store.sets.length = 0;
  await loadCatalog(d, true);
  assert.deepEqual(d.store.sets, [K.catalogAt]);
  // a request type is added in Jira: the whole catalogue is stored
  d.j.faults.push({ match: '/rest/servicedeskapi/servicedesk/4/requesttype', status: 200, once: false, body: { values: [{ id: '41', name: 'Change request', issueTypeId: '10012' }, { id: '42', name: 'Emergency change', issueTypeId: '10012' }], isLastPage: true } });
  d.store.sets.length = 0;
  const grown = await loadCatalog(d, true);
  assert.equal(grown.requestTypes.length, first.requestTypes.length + 1);
  assert.deepEqual(d.store.sets, [K.catalog]);
  assert.equal(((await d.store.get<any>(K.catalog)).requestTypes as unknown[]).length, grown.requestTypes.length);
});

test('the scheduled trigger runs the thrifty re-check and records the run; index.ts hands it the real deps', async () => {
  const d = site();
  await scanNow(d);
  await d.sleep(HOUR);
  d.store.sets.length = 0;
  const p = await scheduledRun(d);
  assert.deepEqual([p.phase, p.total], ['done', 45]);
  assert.equal(d.store.sets.filter((k) => k.startsWith('row:') || k.startsWith(K.scanQueuePrefix) || k === K.ledger).length, 0);
  assert.equal(d.store.sets.filter((k) => k === K.schedule).length, 2);
  const h: any = await d.store.get(K.schedule);
  assert.deepEqual([h.runs, h.last], [1, { phase: 'done', done: 45, total: 45 }]);
  assert.ok(h.lastStartAt && h.lastEndAt && h.recent.length === 1);
  assert.ok(d.logs.includes('schedule: run'));
  // inside the hour the next trigger finds the scan fresh and starts nothing
  await d.sleep(10 * 60_000);
  d.store.sets.length = 0;
  await scheduledRun(d);
  assert.deepEqual([...new Set(d.store.sets)], [K.schedule]);
  const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.match(index, /export async function onSchedule\(\): Promise<void> \{\s*await safe\('schedule', \(\) => scheduledRun\(forgeDeps\)\);\s*\}/);
});
