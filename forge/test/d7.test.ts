// D7 (build-r1 P0 4 + P0 10): period on the approval-completed date, frozen population with a SHA-256 fingerprint,
// CSV/JSON export of frozen data only, "changed since freeze", and the pending-step action copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadFixtures, fakeJira, deps, MemStore } from './fake.ts';
import { runScan, getConfig, isoTime } from '../src/scan.ts';
import { setViewers } from '../src/page.ts';
import { exportFreeze, freezePopulation, getFreeze, pageWithFreeze } from '../src/freeze.ts';
import {
  canonical, csvCell, dayMs, fingerprint, fingerprintOf, inPeriod, parsePeriod, quarterPeriod, toCsv, filterPeriod, compareKeys,
  type FpRow, type FrozenRow, type FreezeMeta,
} from '../src/period.ts';
import { classifyChange, toApprovalsRead } from '../src/core-adapter.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const admin = { accountId: 'admin-0001', isAdmin: async () => true };
const AUDITOR = '712020:9b2e44a0-0000-4000-8000-0000000000a1';
const guest = { accountId: AUDITOR, isAdmin: async () => false };
const stranger = { accountId: '712020:00000000-0000-4000-8000-000000000999', isAdmin: async () => false };

async function scanAll(d: ReturnType<typeof deps>) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  return p;
}
async function ready(cfg: Record<string, unknown> = {}) {
  const store = new MemStore();
  const d = deps(fakeJira(FX), store);
  if (Object.keys(cfg).length) await store.set(K.config, { ...(await getConfig(d)), ...cfg });
  await scanAll(d);
  await setViewers(d, admin, [AUDITOR]);
  return d;
}

const R = (over: Partial<FpRow> = {}): FpRow => ({ key: 'ENGS-71', verdict: 'GHOST', credited: 'Roman P.', recordedVote: 'pending (approval-time snapshot)', completedDate: '2026-11-29T12:06:12.000Z', ...over });

test('fingerprint: same rows in any order → same hash; any one field changed → a different hash', () => {
  const rows = [R(), R({ key: 'ENGS-9', verdict: 'PERSON', credited: 'Dana R.', recordedVote: 'approved' }), R({ key: 'ITO-9618', verdict: 'CANNOT_DETERMINE', credited: '—', recordedVote: '—', completedDate: '' })];
  const h = fingerprint(rows);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(fingerprint([...rows].reverse()), h);
  assert.equal(fingerprint([rows[1]!, rows[2]!, rows[0]!]), h);
  // re-performable: the documented method over the documented lines
  assert.equal(createHash('sha256').update(canonical(rows), 'utf8').digest('hex'), h);
  assert.equal(canonical(rows).split('\n')[0], JSON.stringify(['ENGS-9', 'PERSON', 'Dana R.', 'approved', '2026-11-29T12:06:12.000Z']), 'ENGS-9 sorts before ENGS-71 (number, not text)');
  for (const field of ['key', 'verdict', 'credited', 'recordedVote', 'completedDate'] as const) {
    const changed = rows.map((r, i) => (i === 0 ? { ...r, [field]: r[field] + 'x' } : r));
    assert.notEqual(fingerprint(changed), h, `changing ${field} changes the hash`);
  }
  assert.notEqual(fingerprint(rows.slice(1)), h, 'a missing row changes the hash');
  assert.notEqual(fingerprint([...rows, R({ key: 'ENGS-72' })]), h, 'an extra row changes the hash');
  // no field-boundary ambiguity: moving text between two fields changes the hash
  assert.notEqual(fingerprint([R({ credited: 'Roman', recordedVote: 'P.pending' })]), fingerprint([R({ credited: 'Roman P.', recordedVote: 'pending' })]));
  assert.ok(compareKeys('ENGS-9', 'ENGS-10') < 0 && compareKeys('ENGS-10', 'ITO-1') < 0);
});

test('period boundaries: quarter and custom range are whole UTC days, start inclusive, last day inclusive', () => {
  const q4 = quarterPeriod(2026, 4);
  assert.deepEqual([q4.from, q4.to, q4.label], ['2026-10-01', '2026-12-31', 'Q4 2026']);
  const at = (completedAt: string) => ({ completedAt });
  assert.equal(inPeriod(at('2026-10-01T00:00:00.000Z'), q4), true);
  assert.equal(inPeriod(at('2026-09-30T23:59:59.999Z'), q4), false);
  assert.equal(inPeriod(at('2026-12-31T23:59:59.999Z'), q4), true);
  assert.equal(inPeriod(at('2027-01-01T00:00:00.000Z'), q4), false);
  const q1 = parsePeriod({ quarter: '2027-Q1' });
  assert.ok(q1.ok && q1.period && q1.period.to === '2027-03-31');
  const leap = parsePeriod({ quarter: '2028-Q1' });
  assert.ok(leap.ok && leap.period && leap.period.endMs === Date.UTC(2028, 3, 1));
  // the approval-completed date wins over created; created only when no step was decided; no date → outside any period
  assert.equal(inPeriod({ completedAt: '2026-10-02T00:00:00.000Z', createdAt: '2026-09-01T00:00:00.000Z' }, q4), true);
  assert.equal(inPeriod({ completedAt: '2027-01-02T00:00:00.000Z', createdAt: '2026-11-01T00:00:00.000Z' }, q4), false, 'created in Q4 but approved in Q1 → Q1');
  assert.equal(inPeriod({ createdAt: '2026-11-01T00:00:00.000Z' }, q4), true);
  assert.equal(inPeriod({}, q4), false);
  const f = filterPeriod([{ completedAt: '2026-11-01T00:00:00Z' }, { createdAt: '2026-11-02T00:00:00Z' }, {}], q4);
  assert.deepEqual([f.rows.length, f.undated, f.byCreated], [2, 1, 1]);
  assert.equal(filterPeriod([{}, {}], null).rows.length, 2, 'no period = every row');
  // custom range: one day
  const day = parsePeriod({ from: '2026-11-28', to: '2026-11-28' });
  assert.ok(day.ok && day.period);
  assert.equal(inPeriod(at('2026-11-28T23:59:59.999Z'), day.period), true);
  assert.equal(inPeriod(at('2026-11-29T00:00:00.000Z'), day.period), false);
  // Jira's offset times are converted, not read as local text: 23:17 at -0500 on the 28th is the 29th in UTC
  assert.equal(isoTime('2026-11-28T23:17:56-0500'), '2026-11-29T04:17:56.000Z');
  // refused inputs
  for (const bad of [{ from: '2026-02-30', to: '2026-03-01' }, { from: '2026-12-31', to: '2026-10-01' }, { quarter: '2026-Q5' }, { quarter: 'Q4' }, { from: '2026-10-01' }, 'Q4', { from: '2000-01-01', to: '2015-01-01' }]) {
    const r = parsePeriod(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
  }
  assert.equal(dayMs('2026-13-01'), undefined);
  const all = parsePeriod({ kind: 'all' });
  assert.ok(all.ok && all.period === null);
});

test('CSV escaping: commas, quotes, line breaks and formula-like cells survive; header carries the fingerprint', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line1\nline2'), '"line1\nline2"');
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('-1'), "'-1");
  assert.equal(csvCell('@x'), "'@x");
  assert.equal(csvCell('—'), '—');
  assert.equal(csvCell("'quoted"), "''quoted", 'D8: a leading apostrophe is guarded too, so removing one always restores the value');
  assert.equal(csvCell(null), '');
  const row: FrozenRow = { ...R({ credited: 'O\'Neil, "Pat"' }), requestType: 'Request a change', created: '', periodBasis: 'approval', sentence: 'Line one.\nLine two, with a comma.', answer: '', exceptionKey: '' };
  const meta = { id: 'f1', frozenAt: 'T', frozenBy: 'me', build: 'b', period: { from: '2026-10-01', to: '2026-12-31', label: 'Q4 2026' }, basis: 'basis', jql: 'issuetype in (10009)\nORDER BY key', population: 'p', scanId: 's', scanStartedAt: 'a', scanFinishedAt: 'b', count: 1, truncated: true, maxIssues: 2000, outsidePeriod: 0, undated: 0, withheldProjects: 0, projects: ['ENGS'], fingerprint: 'ab'.repeat(32), method: 'm', chunks: 1 } satisfies FreezeMeta;
  const csv = toCsv(meta, [row], 0);
  const lines = csv.split('\r\n');
  assert.equal(lines[1], `# fingerprint_sha256: ${'ab'.repeat(32)}`);
  assert.ok(lines.some((l) => l === '# jql: issuetype in (10009) ORDER BY key'), 'a line break inside a header value cannot start a new CSV line');
  assert.ok(lines.some((l) => /truncated: the scan stopped at 2000 changes/.test(l)));
  // parse it back with a minimal RFC 4180 reader
  const body = csv.split('\r\n').filter((l) => !l.startsWith('#')).join('\r\n');
  const cells: string[][] = []; let cur: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (q) { if (ch === '"' && body[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { cur.push(cell); cell = ''; } else if (ch === '\r' && body[i + 1] === '\n') { cur.push(cell); cells.push(cur); cur = []; cell = ''; i++; } else cell += ch;
  }
  assert.equal(cells.length, 2);
  assert.equal(cells[0]![0], 'key');
  assert.equal(cells[1]![2], 'O\'Neil, "Pat"');
  assert.equal(cells[1]![10], 'Line one.\nLine two, with a comma.');
  assert.equal(cells[1]!.length, cells[0]!.length);
});

test('scan stores the approval-completed date; the page filters on it and names the period', async () => {
  const d = await ready();
  const row: any = await d.store.get(K.row('ITO-9642'));
  assert.equal(row.completedAt, '2026-11-29T04:17:56.762Z', 'epochMillis of the step completedDate');
  const all: any = await pageWithFreeze(d, admin, {});
  assert.equal(all.period, null);
  assert.equal(all.counts.total, 45);
  const q4: any = await pageWithFreeze(d, admin, { period: { quarter: '2026-Q4' } });
  assert.equal(q4.period.label, 'Q4 2026');
  assert.equal(q4.counts.total, 40, 'the 5 no-record changes have no decided step and no created date in the fake → outside');
  assert.equal(q4.period.undated, 5);
  const q3: any = await pageWithFreeze(d, admin, { period: { quarter: '2026-Q3' } });
  assert.equal(q3.counts.total, 0);
  const bad: any = await pageWithFreeze(d, admin, { period: { from: '2026-12-31', to: '2026-01-01' } });
  assert.equal(bad.period, null);
  assert.match(bad.periodError, /first date is after/);
  assert.match(all.population, /Request a change/);
  assert.equal(all.truncated, null);
});

test('freeze: a Guest on the viewer list can freeze and download; the frozen view is fixed; later scans show what changed', async () => {
  const d = await ready();
  assert.equal(((await freezePopulation(d, stranger, {})) as any).allowed, false);
  const fr: any = await freezePopulation(d, guest, { period: { quarter: '2026-Q4' } });
  assert.equal(fr.ok, true);
  const m = fr.freeze;
  assert.equal(m.count, 40);
  assert.equal(m.frozenBy, AUDITOR);
  assert.match(m.jql, /^issuetype in \(10009\) AND \(cf\[10010\] in \("Request a change"\) OR cf\[10010\] is EMPTY\) AND updated >= "2026-09-30" AND created < "2027-01-02" ORDER BY key ASC$/);
  assert.match(m.population, /Request a change/);
  assert.equal(m.truncated, false);
  assert.equal(m.undated, 5);
  // the stored fingerprint is the fingerprint of the stored rows
  const g1: any = await getFreeze(d, guest, m.id);
  assert.equal(g1.rows.length, 40);
  assert.equal(fingerprintOf(m, g1.rows), m.fingerprint);
  assert.equal(g1.sinceFreeze.changed, 0);
  // a later scan sees ENGS-40 differently (its vote got recorded): the freeze keeps its rows, the page counts the change
  const r40: any = await d.store.get(K.row('ENGS-40'));
  await d.store.set(K.row('ENGS-40'), { ...r40, verdict: 'PERSON', recordedVote: 'approved', voteSource: 'asApp' });
  const g2: any = await getFreeze(d, guest, m.id);
  assert.equal(fingerprintOf(m, g2.rows), m.fingerprint, 'frozen rows are not rewritten by later scans');
  assert.equal(g2.rows.find((r: any) => r.key === 'ENGS-40').verdict, 'GHOST');
  assert.equal(g2.sinceFreeze.changed, 1);
  assert.deepEqual(g2.sinceFreeze.items[0].key, 'ENGS-40');
  assert.ok(g2.sinceFreeze.items[0].changes.some((c: any) => c.field === 'verdict' && c.from === 'GHOST' && c.to === 'PERSON'));
  const pg: any = await pageWithFreeze(d, guest, {});
  assert.equal(pg.frozen.latest.id, m.id);
  assert.equal(pg.frozen.latest.changed, 1);
  // export: frozen only, one call, fingerprint in the header
  assert.match(((await exportFreeze(d, guest, {})) as any).sentence, /Only a frozen population/);
  assert.match(((await exportFreeze(d, guest, { id: 'f-nope' })) as any).sentence, /not found/);
  assert.equal(((await exportFreeze(d, stranger, { id: m.id })) as any).allowed, false);
  const csv: any = await exportFreeze(d, guest, { id: m.id, format: 'csv' });
  assert.equal(csv.ok, true);
  assert.equal(csv.mime, 'text/csv');
  assert.match(csv.filename, /^ghost-approval_Q4-2026_[0-9a-f]{12}\.csv$/);
  assert.ok(csv.content.includes(`# fingerprint_sha256: ${m.fingerprint}`));
  const dataLines = csv.content.trim().split('\r\n').filter((l: string) => !l.startsWith('#'));
  assert.equal(dataLines.length, 41, 'column line + 40 rows');
  assert.ok(dataLines.some((l: string) => l.startsWith('ENGS-40,GHOST,')), 'the export is the frozen row, not the later scan');
  const json: any = await exportFreeze(d, guest, { id: m.id, format: 'json' });
  const parsed = JSON.parse(json.content);
  assert.equal(parsed.freeze.fingerprint, m.fingerprint);
  assert.equal(fingerprintOf(parsed.freeze, parsed.rows), m.fingerprint, 'recomputable from the JSON alone');
  // a viewer removed from the list loses access to frozen data too
  await setViewers(d, admin, []);
  assert.equal(((await exportFreeze(d, guest, { id: m.id })) as any).allowed, false);
  assert.equal(((await getFreeze(d, guest, m.id)) as any).allowed, false);
});

test('freeze and export cover only projects on the allow-list', async () => {
  const d = await ready({ mcpProjects: ['ENGS'] });
  const fr: any = await freezePopulation(d, guest, {});
  assert.ok(fr.freeze.count > 0);
  assert.deepEqual(fr.freeze.projects, ['ENGS']);
  assert.ok(fr.freeze.withheldProjects > 0, 'ITO / ITS / SECOPS rows are left out and counted');
  const csv: any = await exportFreeze(d, guest, { id: fr.freeze.id });
  assert.ok(!/^(ITO|ITS|SECOPS)-/m.test(csv.content));
  // allow-list narrowed after an all-projects freeze: the export withholds those rows and says so
  const d2 = await ready();
  const all: any = await freezePopulation(d2, guest, {});
  assert.deepEqual(all.freeze.projects, ['ENGS', 'ITO', 'ITS', 'SECOPS']);
  await d2.store.set(K.config, { ...(await getConfig(d2)), mcpProjects: ['ENGS'] });
  const ex: any = await exportFreeze(d2, guest, { id: all.freeze.id });
  assert.ok(ex.withheld > 0);
  assert.match(ex.content, /# withheld: \d+ row\(s\) of projects no longer on the app's allow-list/);
  assert.ok(!/^ITO-/m.test(ex.content));
});

test('truncated scans say so on the page, in the freeze and in the CSV', async () => {
  const d = await ready({ maxIssues: 10 });
  const pg: any = await pageWithFreeze(d, admin, {});
  assert.equal(pg.truncated.at, 10);
  assert.equal(pg.truncated.complete, false, 'all dates on a cut scan is never complete');
  const fr: any = await freezePopulation(d, admin, {});
  assert.equal(fr.freeze.truncated, true);
  assert.equal(fr.freeze.maxIssues, 10);
  const csv: any = await exportFreeze(d, admin, { id: fr.freeze.id });
  assert.match(csv.content, /truncated: the scan stopped at 10 changes/);
});

test('P0 10: a pending or declined step tells the auditor what to check, not "nothing to do"', () => {
  const pending = classifyChange({ key: 'ITO-9618', approvals: toApprovalsRead(200, { values: [{ id: '5', name: 'Change approval', finalDecision: 'pending', approvers: [] }] }), changelog: [], snapshot: undefined, stepType: undefined, requestType: { present: true }, standardChangeRequestTypes: undefined });
  assert.equal(pending.verdict, 'CANNOT_DETERMINE');
  assert.match(pending.action, /already started, it is going ahead without an approval: open its History/);
  assert.doesNotMatch(pending.action, /^Nothing to do now/);
  const declined = classifyChange({ key: 'ITO-9619', approvals: toApprovalsRead(200, { values: [{ id: '5', name: 'Change approval', finalDecision: 'declined', approvers: [] }] }), changelog: [], snapshot: undefined, stepType: undefined, requestType: { present: true }, standardChangeRequestTypes: undefined });
  assert.match(declined.action, /went ahead anyway .* test it as a change-approval exception/);
});
