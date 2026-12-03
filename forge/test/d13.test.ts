// D13 (judges round build-r4, 2026-12-01): the "today, no owner step" list.
// P0 4: the page said display names are not hashed; the credited person's display name is (period.ts rowLine, column 3).
//       The freeze box now lists exactly what is hashed; this test derives both lists from the code and from the hash.
// P0 6: a quarter frozen before its last day said "Complete" and hashed complete=true with nothing about the open period.
//       New freezes are v4: period_closed in the hashed header, "Complete as of <frozen_at>; period still open" in the
//       file and the frozen view. v3 files (builds 0.9.0-d9 to 0.12.0-d12) still recompute; the nine Python lines read both.
// P1:   the tool description says what the tool writes; the deploy stamp (build · commit · environment version).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { loadFixtures, fakeJira, deps, MemStore } from './fake.ts';
import { runScan } from '../src/scan.ts';
import { pageData, setViewers } from '../src/page.ts';
import { exportFreeze, freezePopulation, getFreeze, pageWithFreeze } from '../src/freeze.ts';
import { classifyApproval } from '../src/mcp.ts';
import {
  CSV_COLUMNS, FP_COLUMNS, FP_V3, FP_V4, FP_V5, FP_VERSION, FINGERPRINT_METHOD, FINGERPRINT_METHOD_V3, RECOMPUTE_PY, WORKED_EXAMPLE, WORKED_EXAMPLE_V4, WORKED_EXAMPLE_TEXT,
  canonical, completenessWords, fingerprint, fingerprintOf, fpHeaderOf, headerLine, periodClosedAt, type FreezeMeta, type FrozenRow,
} from '../src/period.ts';
import { APP_BUILD, deployStamp } from '../src/ports.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const ADMIN = '712020:0000aaaa-0000-4000-8000-00000000ad01';
const AUDITOR = '712020:9b2e44a0-0000-4000-8000-0000000000a1';
const admin = { accountId: ADMIN, isAdmin: async () => true };
const guest = { accountId: AUDITOR, isAdmin: async () => false };
const DAY = 86_400_000;

async function site() {
  const j = fakeJira(FX, 100, { people: { [ADMIN]: 'Roman P.' } });
  const d = deps(j, new MemStore());
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  assert.equal(p.phase, 'done');
  await setViewers(d, admin, [AUDITOR]);
  return Object.assign(d, { j });
}
const csvOf = async (d: Awaited<ReturnType<typeof site>>, id: string) => ((await exportFreeze(d, guest, { id, format: 'csv' })) as any).content as string;
const headLines = (csv: string) => csv.split('\r\n').filter((l) => l.startsWith('# '));

test('build is 0.13.0-d13 or later', () => {
  const m = /^0\.(\d+)\.\d+-d(\d+)$/.exec(APP_BUILD);
  assert.ok(m && Number(m[1]) >= 13 && m[1] === m[2], APP_BUILD);
});

test('P0 4: what the fingerprint covers is derived from the code: the credited display name IS hashed; other names, sentences and self-attested answers are not', async () => {
  const d = await site();
  const fr: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  assert.equal(fr.ok, true, fr.sentence);
  const g: any = await getFreeze(d, guest, fr.freeze.id);
  const rows: FrozenRow[] = g.rows;
  const meta: FreezeMeta = g.freeze;
  const i = rows.findIndex((r) => r.verdict === 'GHOST' || r.verdict === 'GHOST_NO_SNAPSHOT');
  assert.ok(i >= 0 && rows[i]!.credited && rows[i]!.credited !== '—', 'a ghost row with a credited display name');
  const base = fingerprintOf(meta, rows);
  assert.equal(base, meta.fingerprint);
  const edit = (f: keyof FrozenRow, v: string) => fingerprintOf(meta, rows.map((r, n) => (n === i ? { ...r, [f]: v } : r)));
  // hashed: the 13 columns, the credited person's display name among them (the sentence "display names are not hashed" was false)
  const HASHED: (keyof FrozenRow)[] = ['key', 'verdict', 'credited', 'creditedAccountId', 'recordedVote', 'completedDate', 'approverDecisions', 'transitionId', 'stepId', 'disposition', 'dispositionReason', 'dispositionByAccountId', 'dispositionAt'];
  for (const f of HASHED) assert.notEqual(edit(f, 'edited'), base, `${f} is in the fingerprint`);
  assert.notEqual(edit('credited', 'Somebody Else'), base, 'editing the credited display name breaks the fingerprint');
  // not hashed: everything after column 13
  const NOT: (keyof FrozenRow)[] = ['dispositionBy', 'approverNames', 'created', 'periodBasis', 'requestType', 'answer', 'howApproved', 'exceptionKey', 'sentence', 'ruleCandidates', 'ruleOwners', 'ruleActors', 'ruleLastEdited'];
  for (const f of NOT) assert.equal(edit(f, 'edited'), base, `${f} is not in the fingerprint`);
  assert.equal(HASHED.length, FP_COLUMNS.v4);
  assert.equal(HASHED.length + NOT.length, CSV_COLUMNS.length, 'every CSV column is on one of the two lists');
  // the freeze box, the method and the file say the same thing
  const aud = readFileSync(new URL('../ui/src/audit.js', import.meta.url), 'utf8');
  const box = /h\('p', \{ class: 'fp' \}, `(A freeze first re-reads[^`]*)`\)/.exec(aud)?.[1] ?? '';
  const [covered, rest] = box.split('are not in the fingerprint');
  assert.ok(covered && rest !== undefined, 'the freeze box has both lists');
  const inList = covered!.slice(covered!.indexOf('the first 13 of the 26 columns of every row'), covered!.lastIndexOf('. The scan time'));
  const outList = covered!.slice(covered!.lastIndexOf('. The scan time'));
  for (const w of ['key', 'verdict', 'the credited person’s display name and account id', 'the recorded vote', 'when the approval completed', 'every approver’s decision by account id', 'the History entry id', 'the approval step id', 'the disposition (value, reason, who set it by account id, when)']) assert.ok(inList.includes(w), `covered list names "${w}"`);
  for (const w of ['The scan time', 'approvers’ display names', 'the name of who set a disposition or froze the population', 'the created date', 'the request-type column', 'sentences', 'the linked exception key', 'self-attested answers', 'the four rule-candidate columns']) assert.ok(outList.includes(w), `not-covered list names "${w}"`);
  assert.doesNotMatch(outList, /credited/, 'the credited name is not on the "not in the fingerprint" list');
  for (const f of ['period-closed', 'the account id that froze it']) assert.ok(covered!.includes(f), `header list names ${f}`);
  assert.doesNotMatch(aud, /The scan time, display names, sentences/);
  // the frozen-by display name and the scan time sit in unhashed comment lines of the file
  const csv = await csvOf(d, meta.id);
  const tampered = csv.replace(/^# frozen_by: .*$/m, '# frozen_by: Mallory (account id x)').replace(/^# scan: .*$/m, '# scan: edited');
  assert.notEqual(tampered, csv);
  assert.equal(recompute(tampered), meta.fingerprint, 'comment lines other than the header line are not hashed');
  assert.notEqual(recompute(csv.replace(new RegExp(`,${escapeRe(rows[i]!.credited)},`), ',Somebody Else,')), meta.fingerprint, 'the credited name in the file is hashed');
});

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** An auditor's recompute from the file alone, in JS (the Python is run for real in the next tests). */
function recompute(csv: string): string {
  const nl = csv.includes('\r\n') ? '\r\n' : '\n';
  const lines = csv.split(nl);
  const line1 = lines.find((l) => l.startsWith('# fingerprint_header_line: '))!.split(': ').slice(1).join(': ');
  const body = lines.filter((l) => !l.startsWith('#') && l.length).slice(1);
  const cells = (l: string) => { const out: string[] = []; let cur = '', q = false; for (let i = 0; i < l.length; i++) { const c = l[i]!; if (q) { if (c === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out; };
  const u = (c: string) => (c.startsWith("'") ? c.slice(1) : c);
  // no row in the 45 fixtures holds a line break inside a cell
  const text = [line1, ...body.map((l) => JSON.stringify(cells(l).slice(0, 13).map(u)))].join('\n');
  return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

test('P0 6: a quarter frozen before its last day is "Complete as of <frozen_at>; period still open", in the file, the frozen view and the hashed header (v4; v5 since D16)', async () => {
  const d = await site();
  const now = d.now(); // the fake clock: 29 Nov 2026, inside Q4 2026
  assert.ok(now < Date.UTC(2027, 0, 1) && now > Date.UTC(2026, 9, 1));
  const fr: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  assert.equal(fr.ok, true, fr.sentence);
  const m: FreezeMeta = fr.freeze;
  // D16: new freezes are v5 (rows_read after period_closed); period_closed is where v4 put it. test/d16.test.ts covers v5 itself and a stored v4 freeze.
  assert.equal(FP_VERSION, FP_V5);
  assert.deepEqual([m.fpVersion, m.complete, m.periodClosed], [FP_V5, true, false]);
  // the header line: 12 values, period_closed after complete
  const h = JSON.parse(m.headerLine!);
  assert.equal(h.length, 12);
  assert.deepEqual([h[0], h[1], h[2], h[7], h[8], h[10], h[11]], [FP_V5, '2026-10-01', '2026-12-31', 'true', 'false', AUDITOR, m.frozenAt]);
  assert.match(FINGERPRINT_METHOD, /"ghost-approval-freeze-v5", period_from, period_to, jql, request_type_ids, count, truncated, complete, period_closed, rows_read, frozen_by_account_id, frozen_at\]/);
  // flipping period_closed (or complete) in the header breaks the fingerprint
  const rows: FrozenRow[] = ((await getFreeze(d, guest, m.id)) as any).rows;
  assert.equal(fingerprintOf(m, rows), m.fingerprint);
  assert.notEqual(fingerprintOf({ ...m, periodClosed: true }, rows), m.fingerprint, 'period_closed is hashed');
  assert.notEqual(fingerprintOf({ ...m, complete: false }, rows), m.fingerprint);
  // the words: never a bare "Complete" for an open period
  const want = `Complete as of ${m.frozenAt}; period still open`;
  assert.ok(fr.sentence.includes(want), fr.sentence);
  assert.ok(m.coverage!.startsWith(`${want} (its last day is 2026-12-31, UTC), so changes approved or created after this freeze are not in it: The scan read every change of the population.`), m.coverage);
  const csv = await csvOf(d, m.id);
  const head = headLines(csv);
  const rowsLine = head.find((l) => l.startsWith('# rows: '))!;
  assert.ok(rowsLine.includes(` · ${want} (its last day is 2026-12-31, UTC)`), rowsLine);
  assert.ok(head.includes('# period_closed: false (in the fingerprinted header line)'));
  for (const l of head.filter((x) => !x.startsWith('# fingerprint_') && !x.startsWith('# py| '))) assert.doesNotMatch(l, /\bcomplete: Complete\b|· complete:|Complete: the scan/i, l);
  const g: any = await getFreeze(d, guest, m.id);
  assert.deepEqual([g.completeness.closed, g.completeness.status.startsWith(want)], [false, true]);
  const pg: any = await pageWithFreeze(d, guest, {});
  assert.deepEqual([pg.frozen.latest.complete, pg.frozen.latest.periodClosed], [true, false]);
  // the JSON export carries the same words and the flag
  const js = JSON.parse(((await exportFreeze(d, guest, { id: m.id, format: 'json' })) as any).content);
  assert.equal(js.freeze.periodClosed, false);
  assert.ok(js.freeze.coverage.startsWith(want));
});

test('P0 6: a closed period says "period closed" and hashes period_closed=true; "all dates" has no last day and is never closed; the day boundary is the end of the last day (UTC)', async () => {
  const d = await site();
  const q3: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q3' } });
  assert.equal(q3.ok, true, q3.sentence);
  assert.deepEqual([q3.freeze.periodClosed, JSON.parse(q3.freeze.headerLine)[8]], [true, 'true']);
  assert.ok(q3.freeze.coverage.startsWith(`Complete as of ${q3.freeze.frozenAt}; period closed: `), q3.freeze.coverage);
  assert.ok(headLines(await csvOf(d, q3.freeze.id)).includes('# period_closed: true (in the fingerprinted header line)'));
  const all: any = await freezePopulation(d, guest, {});
  assert.equal(all.ok, true, all.sentence);
  assert.deepEqual([all.freeze.periodClosed, JSON.parse(all.freeze.headerLine)[8]], [false, 'false']);
  assert.ok(all.freeze.coverage.startsWith(`Complete as of ${all.freeze.frozenAt}; all dates has no last day, so changes approved or created after this freeze are not in it: `), all.freeze.coverage);
  // boundary: the last day itself is still open; the first millisecond after it is closed
  assert.equal(periodClosedAt({ to: '2026-12-31' }, '2026-12-31T23:59:59.999Z'), false);
  assert.equal(periodClosedAt({ to: '2026-12-31' }, '2027-01-01T00:00:00.000Z'), true);
  assert.equal(periodClosedAt(null, '2030-01-01T00:00:00.000Z'), false);
  assert.equal(periodClosedAt({ to: 'not a date' }, '2030-01-01T00:00:00.000Z'), false);
  // an incomplete freeze is never dressed as complete, open or closed
  const inc = completenessWords({ complete: false, frozenAt: '2027-01-04T10:00:00.000Z', period: { to: '2026-12-31' }, coverage: 'Incomplete: the scan read only changes updated since 2026-11-01 (it stopped at 2000 changes, newest-updated first), so this period may be missing changes.' });
  assert.deepEqual([inc.status, inc.closed], ['Incomplete', true]);
  assert.match(inc.text, /^Incomplete: The scan read only changes updated since 2026-11-01/);
  // said once: running the words over an already-worded coverage does not stack them
  const once = completenessWords({ complete: true, frozenAt: q3.freeze.frozenAt, period: q3.freeze.period, coverage: q3.freeze.coverage });
  assert.equal(once.text, q3.freeze.coverage);
  const once2 = completenessWords({ complete: true, frozenAt: all.freeze.frozenAt, period: null, coverage: all.freeze.coverage });
  assert.equal(once2.text, all.freeze.coverage);
});

test('P0 6: the v4 worked example recomputes; the v3 one is unchanged and still printed for v3 files', () => {
  const text = canonical(WORKED_EXAMPLE_V4.rows, WORKED_EXAMPLE_V4.header);
  const lines = text.split('\n');
  assert.equal(lines.length, 3);
  assert.deepEqual(JSON.parse(lines[0]!), ['ghost-approval-freeze-v4', '2026-10-01', '2026-12-31', 'issuetype in (10009) ORDER BY key ASC', '108', '2', 'false', 'true', 'true', '712020:00000000-0000-4000-8000-0000000000a1', '2027-01-04T10:00:00.000Z']);
  assert.equal(createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'), WORKED_EXAMPLE_V4.sha256);
  assert.equal(WORKED_EXAMPLE.sha256, '01797f4b04c527b6eb3576bce24d64c984a204547e568331c97bec13b50644d8', 'the v3 example printed in files of builds 0.9.0-d9 to 0.12.0-d12');
  assert.notEqual(WORKED_EXAMPLE_V4.sha256, WORKED_EXAMPLE.sha256);
  assert.equal(JSON.parse(headerLine(WORKED_EXAMPLE.header)).length, 10, 'a v3 header line has no period_closed');
  assert.ok(WORKED_EXAMPLE_TEXT(FP_V4).includes(WORKED_EXAMPLE_V4.sha256) && WORKED_EXAMPLE_TEXT(FP_V4).includes('"ghost-approval-freeze-v4"'), 'D16: the v4 example is printed for v4 files; new files print the v5 one');
  assert.ok(WORKED_EXAMPLE_TEXT(FP_V3).includes(WORKED_EXAMPLE.sha256) && WORKED_EXAMPLE_TEXT(FP_V3).includes('"ghost-approval-freeze-v3"'));
  assert.equal(fingerprint(WORKED_EXAMPLE_V4.rows, { ...WORKED_EXAMPLE_V4.header, periodClosed: 'false' }) === WORKED_EXAMPLE_V4.sha256, false);
});

test('P0 6: a v3 freeze (builds 0.9.0-d9 to 0.12.0-d12) still verifies; its file now says "complete as of …; period still open" and the nine Python lines print the stored fingerprint for v3 and v4 files, CRLF and LF', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const d = await site();
  const { setDisposition } = await import('../src/disposition.ts');
  assert.equal(((await setDisposition(d, admin, { key: 'ENGS-40', value: 'exception', reason: '=rule "CAB auto", ran as the approver' })) as any).ok, true);
  const fr: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  const rows: FrozenRow[] = ((await getFreeze(d, guest, fr.freeze.id)) as any).rows;
  // the same population as build 0.12.0-d12 stored it: v3 header (10 values), its own method text, the old coverage sentence, no periodClosed
  const { periodClosed: _pc, ...rest } = fr.freeze as FreezeMeta;
  const old: FreezeMeta = { ...rest, id: 'f-d12', fpVersion: FP_V3, method: FINGERPRINT_METHOD_V3, build: '0.12.0-d12', fingerprint: '', headerLine: '',
    coverage: 'Complete: the scan read every change of the population. Checked at the freeze: no change was created or updated after the last scan.' };
  old.headerLine = headerLine(fpHeaderOf(old));
  old.fingerprint = fingerprint(rows, fpHeaderOf(old));
  assert.equal(JSON.parse(old.headerLine).length, 10);
  assert.notEqual(old.fingerprint, fr.freeze.fingerprint);
  await d.store.set(K.freezeChunk('f-d12', 0), rows);
  await d.store.set(K.freezeIndex, { freezes: [old, fr.freeze] });
  const g: any = await getFreeze(d, guest, 'f-d12');
  assert.equal(fingerprintOf(old, g.rows), old.fingerprint, 'a v3 freeze still verifies by its own header');
  assert.ok(g.columnNotes && g.example.includes('"ghost-approval-freeze-v3"'), 'a v3 freeze keeps its column notes and its own worked example');
  assert.deepEqual([g.completeness.closed, g.completeness.status.startsWith(`Complete as of ${old.frozenAt}; period still open`)], [false, true]);
  const oldCsv = await csvOf(d, 'f-d12');
  const newCsv = await csvOf(d, fr.freeze.id);
  const oh = headLines(oldCsv);
  assert.ok(oh.find((l) => l.startsWith('# rows: '))!.includes(`· Complete as of ${old.frozenAt}; period still open (its last day is 2026-12-31, UTC), so changes approved or created after this freeze are not in it: The scan read every change of the population.`));
  assert.ok(oh.includes('# period_closed: false (worked out from the period and frozen_at; this older file does not carry it in its fingerprint)'));
  assert.ok(oh.some((l) => l === `# fingerprint_header_line: ${old.headerLine}`) && oh.some((l) => l === `# fingerprint_method: ${FINGERPRINT_METHOD_V3}`));
  assert.equal(recompute(oldCsv), old.fingerprint);
  assert.equal(recompute(newCsv), fr.freeze.fingerprint);
  if (spawnSync('python3', ['--version']).status !== 0) { t.skip('python3 is not installed here'); return; }
  const dir = mkdtempSync(join(tmpdir(), 'ga-d13-'));
  try {
    for (const [name, csv, fp] of [['v3_old', oldCsv, old.fingerprint], ['v4_new', newCsv, fr.freeze.fingerprint]] as const) {
      const py = csv.split('\r\n').filter((l) => l.startsWith('# py| ')).map((l) => l.slice('# py| '.length));
      assert.deepEqual(py, RECOMPUTE_PY, `${name}: the file prints the nine lines`);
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

test('P1: the tool description says what the tool writes (never "Read-only"), and the tool writes exactly that', async () => {
  const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const desc = /- key: classify-approval\n[\s\S]*?description: >-\n([\s\S]*?)\n      inputs:/.exec(manifest)?.[1]?.replace(/\s+/g, ' ').trim() ?? '';
  assert.ok(desc.startsWith('Never writes to Jira.'), desc);
  assert.doesNotMatch(desc, /read-only/i);
  assert.match(desc, /Stores the row and a call log in the app's own storage\./);
  assert.ok(desc.length <= 255, `Forge allows 255 characters for an action description, this one has ${desc.length}`);
  const skill = readFileSync(new URL('../skills/sweep-ghost-approvals/SKILL.md', import.meta.url), 'utf8');
  assert.doesNotMatch(skill, /read-only/i);
  assert.match(skill, /It never changes Jira\. It writes only to the app's own storage/);
  assert.match(skill, /callers who are neither Jira admins nor on the app's viewer list/);
  // behaviour: a call writes the call log and, for a change with no stored row, that row; nothing is sent to Jira but reads
  const j = fakeJira(FX);
  const d = deps(j, new MemStore());
  await d.store.set(K.viewers, { accountIds: [AUDITOR] });
  await d.store.set(K.config, { periodDays: null, maxIssues: 2000, mcpProjects: ['ENGS'] });
  const before = new Set(d.store.m.keys());
  const out = JSON.parse(await classifyApproval(d, { issueKey: 'ENGS-40' }, { principal: { accountId: AUDITOR } }));
  assert.equal(out.key, 'ENGS-40');
  const wrote = [...d.store.m.keys()].filter((k) => !before.has(k)).sort();
  assert.ok(wrote.includes(K.row('ENGS-40')) && wrote.includes(K.mcpLog), wrote.join(', '));
  for (const k of wrote) assert.ok(k === K.row('ENGS-40') || k === K.mcpLog || k === K.fields, `unexpected stored value ${k}`);
  const log: any = await d.store.get(K.mcpLog);
  assert.deepEqual(Object.keys(log.calls[0]).sort(), ['at', 'caller', 'key', 'outcome']);
  assert.equal(log.calls[0].caller, AUDITOR.slice(0, 12));
  for (let i = 0; i < 25; i++) await classifyApproval(d, { issueKey: 'ENGS-40' }, { principal: { accountId: AUDITOR } });
  assert.equal(((await d.store.get(K.mcpLog)) as any).calls.length, 20);
  assert.ok(j.calls.every((c) => c.method === 'GET'), 'the tool only reads from Jira');
  assert.deepEqual([j.writes.issues.length, j.writes.links.length, j.writes.comments.size], [0, 0, 0]);
});

test('deploy stamp: the page names build · commit · environment version; unknown parts are said, never guessed', async () => {
  assert.equal(deployStamp('0.13.0-d13', { commit: 'fd2f28a', env: 'PRODUCTION', version: '2.17.0' }).line, '0.13.0-d13 · fd2f28a · prod 2.17.0');
  assert.equal(deployStamp('0.13.0-d13', { commit: 'fd2f28a+dirty', env: 'DEVELOPMENT', version: '3.24.0' }).line, '0.13.0-d13 · fd2f28a+dirty · dev 3.24.0');
  assert.equal(deployStamp('0.13.0-d13', { commit: 'abcdef1', env: 'STAGING', version: '1.0.0' }).env, 'staging');
  assert.equal(deployStamp('0.13.0-d13', undefined).line, '0.13.0-d13 · commit unknown · environment unknown version unknown');
  assert.equal(deployStamp('0.13.0-d13', { commit: '<img src=x>', env: 'PRODUCTION; rm', version: 'latest' }).line, '0.13.0-d13 · commit unknown · environment unknown version unknown', 'only a hash, a plain word and x.y.z reach the page');
  // two production deploys of one build get two labels
  assert.notEqual(deployStamp(APP_BUILD, { commit: 'fd2f28a', env: 'PRODUCTION', version: '2.12.0' }).line, deployStamp(APP_BUILD, { commit: 'fd2f28a', env: 'PRODUCTION', version: '2.13.0' }).line);
  const d = await site();
  const none: any = await pageData(d, admin, {});
  assert.equal(none.health.stamp.line, `${APP_BUILD} · commit unknown · environment unknown version unknown`);
  d.stamp = () => ({ commit: 'fd2f28a', env: 'PRODUCTION', version: '2.17.0' });
  const pg: any = await pageData(d, guest, {});
  assert.deepEqual([pg.health.build, pg.health.stamp.line], [APP_BUILD, `${APP_BUILD} · fd2f28a · prod 2.17.0`]);
  d.stamp = () => { throw new Error('no runtime'); };
  assert.equal(((await pageData(d, admin, {})) as any).health.stamp.commit, 'commit unknown');
  // the footer prints that line; the build script writes the commit just before a deploy and the bundle reads it at its own side
  const lst = readFileSync(new URL('../ui/src/list.js', import.meta.url), 'utf8');
  assert.match(lst, /Ghost Approval build \$\{hl\.stamp && hl\.stamp\.line \? hl\.stamp\.line : hl\.build \|\| ''\}/);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(pkg.scripts['deploy:prod'], /^node scripts\/stamp\.mjs && npx -y @forge\/cli@latest deploy -e production$/);
  assert.match(pkg.scripts.build, /--external:\.\/stamp\.json/);
  assert.match(readFileSync(new URL('../.gitignore', import.meta.url), 'utf8'), /^src\/gen\/stamp\.json$/m);
});
