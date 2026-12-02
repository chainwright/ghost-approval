// D20-kv: what the app writes to its storage, measured (no network). Forge bills KVS writes by size; on 2026-12-02 the
// developer console showed 0.379 GB written in two days. This file wraps the store, records every set (key group, calls,
// bytes of the JSON value) and prints one table per scenario:
//   (a) one full scan of the fixture site (first scan, as "Scan now" runs it),
//   (b) one live event: a ghost approved after the scan, while the page is open,
//   (c) one hourly scheduled run on a site where nothing changed, and one where a single change did,
//   (d) the page: one poll (getPulse) and one page load (getPage).
// The same for a site of 8 changes and one of 584 (the sizes of the installed sites), so a month can be estimated.
// With D20KV_OUT=<file> the tables are also written to that file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { loadFixtures, fakeJira, deps, rawEvent, MemStore, type Fx, type FakeOpts } from './fake.ts';
import { handleUpdated } from '../src/snapshot.ts';
import { runScan, classifyLive } from '../src/scan.ts';
import * as scanMod from '../src/scan.ts';
import { pageData, pulse, type ScheduleHealth } from '../src/page.ts';
import { reportCycle } from '../src/privacy.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const admin = { accountId: '712020:0000aaaa-0000-4000-8000-00000000ad01', isAdmin: async () => true };
const REPORTER = '712020:0e31ef96-0000-4000-8000-0000000000b7';
const size = (v: unknown) => new TextEncoder().encode(JSON.stringify(v) ?? '').length;

const group = (k: string) => k.startsWith('row:') ? 'row:<key>' : k.startsWith('scan:q:') ? 'scan:q:<scan>:<i>' : k.startsWith('scan:seen:') ? 'scan:seen:<scan>:<i>'
  : k.startsWith('snap:') ? 'snap:<key>' : k;

export interface Tally { calls: number; bytes: number }
export class Meter {
  writes = new Map<string, Tally>();
  reads: Tally = { calls: 0, bytes: 0 };
  dels = 0;
  on = false;
  constructor(store: MemStore) {
    const set = store.set.bind(store), get = store.get.bind(store), list = store.list.bind(store), del = store.del.bind(store);
    store.set = async (k: string, v: unknown) => {
      await set(k, v);
      if (!this.on) return;
      const t = this.writes.get(group(k)) ?? { calls: 0, bytes: 0 };
      t.calls += 1; t.bytes += size(v); this.writes.set(group(k), t);
    };
    store.get = async (k: string) => { const v = await get(k); if (this.on) { this.reads.calls += 1; this.reads.bytes += v === undefined ? 0 : size(v); } return v; };
    store.list = async (p: string) => { const v = await list(p); if (this.on) { this.reads.calls += 1; this.reads.bytes += v.reduce((n, x) => n + size(x.value), 0); } return v; };
    store.del = async (k: string) => { await del(k); if (this.on) this.dels += 1; };
  }
  /** Run fn and return what it wrote and read. */
  async of<T>(fn: () => Promise<T>): Promise<{ out: T; writes: Map<string, Tally>; total: Tally; reads: Tally; dels: number }> {
    this.writes = new Map(); this.reads = { calls: 0, bytes: 0 }; this.dels = 0; this.on = true;
    let out: T;
    try { out = await fn(); } finally { this.on = false; }
    const total = [...this.writes.values()].reduce((a, t) => ({ calls: a.calls + t.calls, bytes: a.bytes + t.bytes }), { calls: 0, bytes: 0 });
    return { out, writes: this.writes, total, reads: this.reads, dels: this.dels };
  }
}

function table(title: string, m: { writes: Map<string, Tally>; total: Tally; reads: Tally; dels: number }): string {
  const rows = [...m.writes.entries()].sort((a, b) => b[1].bytes - a[1].bytes);
  return [
    `### ${title}`, '',
    '| key | set calls | bytes written | bytes per call |', '|---|---:|---:|---:|',
    ...rows.map(([k, t]) => `| \`${k}\` | ${t.calls} | ${t.bytes} | ${Math.round(t.bytes / t.calls)} |`),
    `| **total written** | **${m.total.calls}** | **${m.total.bytes}** | ${m.total.calls ? Math.round(m.total.bytes / m.total.calls) : 0} |`,
    `| (read, for comparison) | ${m.reads.calls} | ${m.reads.bytes} | |`,
    `| (deletes) | ${m.dels} | | |`, '',
  ].join('\n');
}

/** n changes: the 45 real records repeated under new keys, each with a created time, a status and a reporter, as a real
 *  search answers. tick = fake milliseconds one Jira call takes. */
function siteOf(n: number, tick: number, opts: FakeOpts = {}) {
  const fxs: Fx[] = n === FX.length ? FX : Array.from({ length: n }, (_, i) => ({ ...FX[i % FX.length]!, key: `CHG-${i + 1}` }));
  const created: Record<string, string> = {};
  fxs.forEach((f, i) => { created[f.key] = new Date(Date.parse('2026-01-01T00:00:00Z') + i * 60_000).toISOString(); });
  const o: FakeOpts = { created, reporter: () => REPORTER, approvals: {}, ...opts };
  const j = fakeJira(fxs, 100, o);
  const store = new MemStore();
  const meter = new Meter(store);
  return { j, d: deps(j, store, tick), meter, opts: o, fxs };
}

async function scanAll(d: ReturnType<typeof deps>, force = true) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 20_000, force: force && n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 5000);
  return p;
}

/** What index.ts does on the hourly scheduled trigger. From D20 that body is src/schedule.ts; before D20 it was written
 *  out in index.ts, and is repeated here so the same measurement runs on the older code. */
async function hourly(d: ReturnType<typeof deps>) {
  const mod: any = await import('../src/schedule.ts' as string).catch(() => null);
  if (mod?.scheduledRun) return mod.scheduledRun(d);
  const start = new Date(d.now()).toISOString();
  const h = (await d.store.get<ScheduleHealth>(K.schedule)) ?? { runs: 0 };
  h.runs += 1; h.lastStartAt = start; h.firstRunAt = h.firstRunAt ?? start;
  h.recent = [start, ...(h.recent ?? [])].slice(0, 24);
  await d.store.set(K.schedule, h);
  await reportCycle(d).catch(() => undefined);
  const p = await runScan(d, { budgetMs: 800_000, force: false });
  h.lastEndAt = new Date(d.now()).toISOString();
  h.last = { phase: p.phase, done: p.done, total: p.total };
  await d.store.set(K.schedule, h);
  return p;
}

async function onEvent(d: ReturnType<typeof deps>, ev: any) {
  const r = await handleUpdated(ev, d);
  const state = await d.store.get<any>(K.scanState);
  const go: boolean = await (scanMod as any).liveGate(d, r.outcome, ev, state);
  return go ? classifyLive(d, r.key!, { scanBudgetMs: 15_000 }) : null;
}

export interface Measured { n: number; full: number; idle: number; oneChanged: number }

/** Full scan, then hourly runs: two idle (the second is the steady state: 24 timestamps in the schedule record are not
 *  yet reached, everything else is), then one after a single change moved on in Jira. */
async function measureSite(n: number, tick: number, out: string[]): Promise<Measured> {
  const s = siteOf(n, tick);
  const full = await s.meter.of(() => scanAll(s.d));
  assert.equal(full.out.phase, 'done', full.out.sentence);
  assert.equal(full.out.total, n);
  out.push(table(`(a) full scan, ${n} changes (first scan; page budget 20 s per call, ${tick} ms per Jira call)`, full));
  await s.d.sleep(3_600_000);
  await hourly(s.d); // the first hourly run also writes the one-time records (schedule, privacy)
  await s.d.sleep(3_600_000);
  const idle = await s.meter.of(() => hourly(s.d));
  assert.equal(idle.out.phase, 'done');
  out.push(table(`(c) hourly scheduled run, ${n} changes, nothing changed in Jira`, idle));
  // one change's approval record reads differently: its row differs
  const key = s.fxs[Math.min(3, n - 1)]!.key;
  s.opts.approvals![key] = { status: 404, body: { errorMessage: 'Issue does not exist' } };
  await s.d.sleep(3_600_000);
  const one = await s.meter.of(() => hourly(s.d));
  assert.equal(one.out.phase, 'done');
  assert.ok((one.writes.get('row:<key>')?.calls ?? 0) >= 1, 'the row that differs is written');
  out.push(table(`(c2) hourly scheduled run, ${n} changes, one change's approval record differs`, one));
  const pg: any = await pageData(s.d, admin, {});
  assert.equal(pg.rows.length, n);
  assert.equal(pg.unread, null, 'every change counts as read after the hourly runs');
  return { n, full: full.total.bytes, idle: idle.total.bytes, oneChanged: one.total.bytes };
}

test('D20-kv measure: bytes written per key for a full scan, a live event, an hourly run and the page', async () => {
  const out: string[] = [];
  const sites: Measured[] = [];
  sites.push(await measureSite(FX.length, 150, out));

  // (b) and (d) on the fixture site: ENGS-56 is approved by a rule after the scan, with the page open.
  const late = FX.find((f) => f.key === 'ENGS-56')!;
  const store = new MemStore();
  const meter = new Meter(store);
  const before = deps(fakeJira(FX.filter((f) => f !== late), 100), store);
  await scanAll(before);
  const after = deps(fakeJira(FX, 100), store);
  const live = await meter.of(() => onEvent(after, rawEvent(late)));
  assert.equal(live.out?.admitted, true);
  out.push(table('(b) one live event: a ghost approval lands on a change the last scan did not hold (snapshot, row, ledger, pulse)', live));
  const other = await meter.of(() => handleUpdated({ issue: { key: 'ENGS-1' }, changelog: { id: '1', items: [{ field: 'description' }] } }, after));
  out.push(table('(b2) any other work-item update on the site (the trigger counts it and stops)', other));
  const poll = await meter.of(() => pulse(after, admin));
  out.push(table('(d) the page poll (getPulse, every few seconds while the page is open)', poll));
  await pageData(after, admin, {});
  const load = await meter.of(() => pageData(after, admin, {}));
  out.push(table('(d2) one page load (getPage)', load));
  assert.equal(poll.total.bytes, 0, 'the poll writes nothing');
  assert.equal(load.total.bytes, 0, 'a page load writes nothing');

  sites.push(await measureSite(8, 150, out));
  sites.push(await measureSite(584, 150, out));

  const MB = 1e6;
  const month = (perHour: number) => perHour * 24 * 30;
  const by = (n: number) => sites.find((s) => s.n === n)!;
  const mix = by(584).idle + 3 * by(8).idle;
  const lines = [
    '### Month estimate (hourly runs only, 30 days, GB = 1e9 bytes)', '',
    '| sites | bytes per hour | MB per day | GB per month |', '|---|---:|---:|---:|',
    `| 4 × fixture site (45 changes each) | ${4 * by(45).idle} | ${(4 * by(45).idle * 24 / MB).toFixed(2)} | ${(month(4 * by(45).idle) / 1e9).toFixed(4)} |`,
    `| the installed mix: one site of 584 changes + three of 8 | ${mix} | ${(mix * 24 / MB).toFixed(2)} | ${(month(mix) / 1e9).toFixed(4)} |`,
    `| 4 × a site of 584 changes | ${4 * by(584).idle} | ${(4 * by(584).idle * 24 / MB).toFixed(2)} | ${(month(4 * by(584).idle) / 1e9).toFixed(4)} |`, '',
    `One full scan started from the page: ${by(45).full} B (45 changes), ${by(8).full} B (8), ${by(584).full} B (584).`,
    `One hourly run in which a single change differs: ${by(45).oneChanged} B (45), ${by(8).oneChanged} B (8), ${by(584).oneChanged} B (584).`,
    `One live event (b): ${live.total.bytes} B. Any other work-item update (b2): ${other.total.bytes} B.`, '',
  ];
  out.push(lines.join('\n'));
  const text = out.join('\n');
  console.log(text);
  if (process.env.D20KV_OUT) writeFileSync(process.env.D20KV_OUT, text);
});
