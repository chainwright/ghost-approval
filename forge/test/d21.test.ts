// D21: the app asks for report:personal-data. The deploy stamp's scope list (scripts/stamp.mjs, read with
// scripts/scopes.mjs) now has the line, so forge.ts gives the app the reporting port, and the hourly run reports the
// stored account ids to Atlassian at most 90 per call, once per 7-day cycle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { loadFixtures, fakeJira, deps, MemStore } from './fake.ts';
import { scheduledRun } from '../src/schedule.ts';
import { APP_BUILD, type PersonalDataUpdate } from '../src/ports.ts';
import { K } from '../src/keys.ts';
import { REPORT_CYCLE_MS, REPORT_LIMIT, REPORT_SCOPE, canReport, type PrivacyState } from '../src/privacy.ts';
// @ts-ignore: a plain .mjs module, no types
import { scopesOf } from '../scripts/scopes.mjs';

const FX = loadFixtures();
const HOUR = 3_600_000;
const manifest = () => readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
const many = (n: number) => Array.from({ length: n }, (_, i) => `712020:d21d21d2-0000-4000-8000-${String(i).padStart(12, '0')}`);

test('build is 0.21.0-d21 or later', () => {
  const m = /^0\.(\d+)\.0-d(\d+)$/.exec(APP_BUILD);
  assert.ok(m && Number(m[1]) >= 21 && m[1] === m[2], APP_BUILD);
});

test('D21: the scope list the deploy stamp carries has report:personal-data, so CAN_REPORT is true', () => {
  const scopes: string[] = scopesOf(manifest());
  assert.equal(scopes.length, 6);
  assert.equal(scopes.at(-1), REPORT_SCOPE);
  assert.equal(canReport(scopes), true);
  assert.equal(canReport(scopes.filter((s) => s !== REPORT_SCOPE)), false, 'without the line there is no port');
  // stamp.mjs reads the scopes with the same function, and forge.ts switches the port with canReport.
  const stamp = readFileSync(new URL('../scripts/stamp.mjs', import.meta.url), 'utf8');
  assert.match(stamp, /scopes = scopesOf\(m\)/);
  const forge = readFileSync(new URL('../src/forge.ts', import.meta.url), 'utf8');
  assert.match(forge, /const CAN_REPORT = canReport\(builtScopes\(\)\)/);
  assert.match(forge, /CAN_REPORT \? \{ reportPersonalData: \(accounts\) => privacy\.reportPersonalData\(accounts\)/);
});

test('D21: the hourly run reports every stored id, at most 90 per call, once per 7-day cycle', async () => {
  const j = fakeJira(FX, 100);
  const d = deps(j, new MemStore());
  const ids = many(205);
  await d.store.set(K.viewers, { accountIds: ids });
  const calls: string[][] = [];
  (d as any).reportPersonalData = async (a: { accountId: string; updatedAt: string }[]): Promise<PersonalDataUpdate[]> => { calls.push(a.map((x) => x.accountId)); return []; };
  /** Runs that reported (sent at least one call). */
  const reportingRuns: number[] = [];
  let run = 0;
  const hourly = async () => { const n = calls.length; await scheduledRun(d); run += 1; if (calls.length > n) reportingRuns.push(run); };
  await hourly();
  assert.ok(calls.length >= 3, `${calls.length} calls`);
  for (const c of calls) assert.ok(c.length <= REPORT_LIMIT && c.length > 0, `call of ${c.length}`);
  assert.equal(REPORT_LIMIT, 90);
  const sent = calls.flat();
  assert.equal(new Set(sent).size, sent.length, 'no id twice in one report');
  for (const id of ids) assert.ok(sent.includes(id), `missing ${id}`);
  const s1 = (await d.store.get<PrivacyState>(K.privacy))!;
  assert.equal(s1.outcome, 'reported');
  assert.equal(s1.reported, sent.length);
  const first = calls.length;
  // hourly runs inside the cycle report nothing
  for (let h = 1; h <= 6; h++) { await d.sleep(HOUR); await hourly(); }
  await d.sleep(REPORT_CYCLE_MS - 8 * HOUR); await hourly();
  assert.equal(calls.length, first, 'not again inside 7 days');
  assert.deepEqual(reportingRuns, [1]);
  // the first hourly run after 7 days reports again, once (the scan has stored more ids by then: the credited people)
  await d.sleep(3 * HOUR); await hourly();
  await d.sleep(HOUR); await hourly();
  assert.deepEqual(reportingRuns, [1, 9], 'once more after 7 days, not twice');
  const second = calls.slice(first).flat();
  assert.ok(second.length >= ids.length && new Set(second).size === second.length);
  for (const c of calls) assert.ok(c.length > 0 && c.length <= REPORT_LIMIT, `call of ${c.length}`);
});

test('D21: @forge/api\'s own helper also sends at most 90 accounts per POST to /app/report-accounts', async () => {
  const require = createRequire(import.meta.url);
  const { createReportPersonalData, LIMIT, URL } = require('@forge/api/out/privacy/index.js');
  assert.equal(LIMIT, 90);
  const posts: { url: string; n: number }[] = [];
  const fake = async (url: string, init: any) => {
    const n = JSON.parse(init.body).accounts.length; posts.push({ url, n });
    return { status: 204, json: async () => ({}) };
  };
  const out = await createReportPersonalData(fake)(many(181).map((accountId) => ({ accountId, updatedAt: '2026-12-02T00:00:00Z' })));
  assert.deepEqual(out, []);
  assert.deepEqual(posts.map((p) => p.n), [90, 90, 1]);
  assert.ok(posts.every((p) => p.url === URL && URL === '/app/report-accounts'));
});
