// D22-kv: what the app READS from its storage, measured the way Forge meters it (no network). On 2026-12-03 Atlassian
// wrote that the app had used its whole free monthly read allowance (0.1 GB) by December 3. Forge's pricing page:
// "Empty KVS reads count as 1KB towards your usage, whereas non-empty reads are based on actual size." So this meter
// counts a get that finds nothing as 1,024 B, a get that finds a value as the JSON size of the value, and a query
// (Store.list) as the JSON size of every value it returns, page by page as forge.ts reads it (100 per page), with an
// empty page counted as 1,024 B.
// Scenarios: one hourly run (steady state) on sites of 584, 11, 2 and 1 changes (the installed sites, from the Forge
// logs of 2026-11-30 .. 12-03), one page load, one page poll, one live event, one other work-item update, and a full
// "Scan now". With D22KV_OUT=<file> the tables are also written to that file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { loadFixtures, fakeJira, deps, rawEvent, MemStore, type Fx, type FakeOpts } from './fake.ts';
import { handleUpdated } from '../src/snapshot.ts';
import { runScan, classifyLive, liveGate } from '../src/scan.ts';
import { pageData, pulse } from '../src/page.ts';
import { scheduledRun } from '../src/schedule.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const admin = { accountId: '712020:0000aaaa-0000-4000-8000-00000000ad01', isAdmin: async () => true };
const REPORTER = '712020:0e31ef96-0000-4000-8000-0000000000b7';
const EMPTY = 1024;
const size = (v: unknown) => new TextEncoder().encode(JSON.stringify(v) ?? '').length;
const group = (k: string) => {
  if (k.startsWith(K.rowDirtyPrefix)) return 'snap:~dirty:<…>';
  const m = /^(row|snap|scan:q|scan:seen|ans|disp|frz):/.exec(k);
  return m ? `${m[1]}:<…>` : k;
};

export interface Tally { calls: number; empty: number; bytes: number }
export class ReadMeter {
  reads = new Map<string, Tally>();
  on = false;
  constructor(store: MemStore) {
    const get = store.get.bind(store), list = store.list.bind(store);
    const add = (g: string, bytes: number, empty: boolean) => {
      if (!this.on) return;
      const t = this.reads.get(g) ?? { calls: 0, empty: 0, bytes: 0 };
      t.calls += 1; t.empty += empty ? 1 : 0; t.bytes += bytes; this.reads.set(g, t);
    };
    store.get = async (k: string) => { const v = await get(k); add(group(k), v === undefined ? EMPTY : size(v), v === undefined); return v; };
    store.list = async (p: string) => {
      const v = await list(p);
      // forge.ts kvsStore.list: pages of 100; each page is one query
      if (v.length === 0) add(`list ${p}`, EMPTY, true);
      for (let i = 0; i < v.length; i += 100) add(`list ${p}`, v.slice(i, i + 100).reduce((n, x) => n + size(x.value), 0), false);
      return v;
    };
  }
  async of<T>(fn: () => Promise<T>) {
    this.reads = new Map(); this.on = true;
    let out: T;
    try { out = await fn(); } finally { this.on = false; }
    const total = [...this.reads.values()].reduce((a, t) => ({ calls: a.calls + t.calls, empty: a.empty + t.empty, bytes: a.bytes + t.bytes }), { calls: 0, empty: 0, bytes: 0 });
    return { out, reads: this.reads, total };
  }
}

function table(title: string, m: { reads: Map<string, Tally>; total: Tally }): string {
  const rows = [...m.reads.entries()].sort((a, b) => b[1].bytes - a[1].bytes);
  return [
    `### ${title}`, '',
    '| key / query | reads | of them empty (1 KB each) | metered bytes |', '|---|---:|---:|---:|',
    ...rows.map(([k, t]) => `| \`${k}\` | ${t.calls} | ${t.empty} | ${t.bytes} |`),
    `| **total** | **${m.total.calls}** | **${m.total.empty}** | **${m.total.bytes}** |`, '',
  ].join('\n');
}

function siteOf(n: number, tick: number, opts: FakeOpts = {}) {
  const fxs: Fx[] = n === FX.length ? FX : Array.from({ length: n }, (_, i) => ({ ...FX[i % FX.length]!, key: `CHG-${i + 1}` }));
  const created: Record<string, string> = {};
  fxs.forEach((f, i) => { created[f.key] = new Date(Date.parse('2026-01-01T00:00:00Z') + i * 60_000).toISOString(); });
  const o: FakeOpts = { created, reporter: () => REPORTER, approvals: {}, ...opts };
  const j = fakeJira(fxs, 100, o);
  const store = new MemStore();
  const meter = new ReadMeter(store);
  return { j, d: deps(j, store, tick), meter, store, fxs };
}

async function scanAll(d: ReturnType<typeof deps>, force = true) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 20_000, force: force && n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 5000);
  return p;
}

export interface SiteReads { n: number; hourly: number; full: number; page: number }

async function measureSite(n: number, out: string[]): Promise<SiteReads> {
  const s = siteOf(n, 150);
  const full = await s.meter.of(() => scanAll(s.d));
  assert.equal(full.out.phase, 'done');
  out.push(table(`full scan ("Scan now"), ${n} changes, all invocations`, full));
  for (let i = 0; i < 3; i++) { await s.d.sleep(3_600_000); await scheduledRun(s.d); }
  await s.d.sleep(3_600_000);
  const hourly = await s.meter.of(() => scheduledRun(s.d));
  assert.equal(hourly.out.phase, 'done');
  out.push(table(`hourly run (steady state), ${n} changes, nothing changed in Jira`, hourly));
  const page = await s.meter.of(() => pageData(s.d, admin, {}));
  assert.equal((page.out as any).rows.length, n);
  out.push(table(`one page load (getPage), ${n} changes`, page));
  return { n, hourly: hourly.total.bytes, full: full.total.bytes, page: page.total.bytes };
}

test('D22-kv measure: bytes read per invocation, metered as Forge meters reads', async () => {
  const out: string[] = [];
  const sites: SiteReads[] = [];
  for (const n of [584, 11, 2, 1]) sites.push(await measureSite(n, out));

  // the fixture site: a poll, a live event, another work-item update
  const late = FX.find((f) => f.key === 'ENGS-56')!;
  const store = new MemStore();
  const meter = new ReadMeter(store);
  const before = deps(fakeJira(FX.filter((f) => f !== late), 100), store);
  await scanAll(before);
  const after = deps(fakeJira(FX, 100), store);
  const poll = await meter.of(() => pulse(after, admin));
  out.push(table('one page poll (getPulse; every 4 s while the page is visible, at most 30 min)', poll));
  const live = await meter.of(async () => {
    const ev = rawEvent(late);
    const r = await handleUpdated(ev, after);
    const st = await after.store.get<any>(K.scanState);
    return (await liveGate(after, r.outcome, ev, st)) ? classifyLive(after, r.key!, { scanBudgetMs: 15_000 }) : null;
  });
  out.push(table('one live event (a ghost approval lands, 45-change site)', live));
  const other = await meter.of(() => handleUpdated({ issue: { key: 'ENGS-1' }, changelog: { id: '1', items: [{ field: 'description' }] } }, after));
  out.push(table('any other work-item update on the site', other));

  const by = (n: number) => sites.find((s) => s.n === n)!;
  // Installs from the Forge logs, 2026-12-03: production on 584 (one-atlas-tgca), 11, 2, 1, 1 changes; development on 584 (same site).
  const perDay = 24 * (2 * by(584).hourly + by(11).hourly + by(2).hourly + 2 * by(1).hourly);
  const lines = [
    '### Month estimate, hourly runs only (6 installs: 2 × 584 changes, 11, 2, 1, 1; GB = 1e9 B)', '',
    `| | bytes per run | MB per day, all installs | GB per 30 days |`, '|---|---:|---:|---:|',
    ...[584, 11, 2, 1].map((n) => `| one run, ${n} changes | ${by(n).hourly} | | |`),
    `| **all six installs** | | **${(perDay / 1e6).toFixed(2)}** | **${(perDay * 30 / 1e9).toFixed(4)}** |`, '',
    `Full "Scan now" on 584 changes: ${by(584).full} B. One page load on 584 changes: ${by(584).page} B.`,
    `One poll: ${poll.total.bytes} B. One live event: ${live.total.bytes} B. Other update: ${other.total.bytes} B.`, '',
  ];
  out.push(lines.join('\n'));
  const text = out.join('\n');
  console.log(text);
  if (process.env.D22KV_OUT) writeFileSync(process.env.D22KV_OUT, text);
});
