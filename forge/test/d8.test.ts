// D8 (build-r2 P0 5, 6, 7, 8): two gap rows end to end, no freeze ever evicted, a fingerprint an auditor can re-derive
// (header hashed, compact UTF-8 JSON, "" never null, worked example), a reproducible JQL, and a population that keeps
// the newest changes when the cap is hit, with the Exceptions count matching the Exceptions list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadFixtures, fakeJira, deps, MemStore, fakeUpdated } from './fake.ts';
import { runScan, getConfig } from '../src/scan.ts';
import { setViewers } from '../src/page.ts';
import { exportFreeze, freezePopulation, getFreeze, pageWithFreeze } from '../src/freeze.ts';
import {
  MAX_FREEZES, WORKED_EXAMPLE, WORKED_EXAMPLE_V2, canonical, coverage, fingerprint, fingerprintOf, headerLine, fpHeaderOf, quarterPeriod, reproducibleJql, RECOMPUTE_PY,
  type FpRow,
} from '../src/period.ts';
import { EXCEPTION_VERDICTS } from '../src/core-adapter.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const admin = { accountId: 'admin-0001', isAdmin: async () => true };
const AUDITOR = '712020:9b2e44a0-0000-4000-8000-0000000000a1';
const guest = { accountId: AUDITOR, isAdmin: async () => false };
const ROMAN = '712020:anon-01'; // the credited approver in every fixture

async function scanAll(d: ReturnType<typeof deps>) {
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  return p;
}
async function ready(cfg: Record<string, unknown> = {}, opts: Parameters<typeof fakeJira>[2] = {}) {
  const store = new MemStore();
  const d = deps(fakeJira(FX, 20, opts), store);
  if (Object.keys(cfg).length) await store.set(K.config, { ...(await getConfig(d)), ...cfg });
  await scanAll(d);
  await setViewers(d, admin, [AUDITOR]);
  return d;
}

/** An auditor's own recompute from the CSV text alone (the method printed in the file, nothing from the app). */
function auditorRecompute(csv: string, n = 13): string {
  const lines = csv.split('\r\n');
  const line1 = lines.find((l) => l.startsWith('# fingerprint_header_line: '))!.slice('# fingerprint_header_line: '.length);
  const body = lines.filter((l) => !l.startsWith('#')).join('\r\n');
  const rows: string[][] = []; let cur: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (q) { if (ch === '"' && body[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { cur.push(cell); cell = ''; } else if (ch === '\r' && body[i + 1] === '\n') { cur.push(cell); rows.push(cur); cur = []; cell = ''; i++; } else cell += ch;
  }
  const u = (c: string) => (c.startsWith("'") ? c.slice(1) : c);
  const text = [line1, ...rows.slice(1).filter((r) => r.length > 1).map((r) => JSON.stringify(r.slice(0, n).map(u)))].join('\n');
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

test('P0 7: the D8 (v2) worked example is real, compact, UTF-8 and uses "" for empty values (kept for D8 freezes; the v3 one is in d9.test.ts)', () => {
  const WORKED_EXAMPLE = WORKED_EXAMPLE_V2;
  const text = canonical(WORKED_EXAMPLE.rows, WORKED_EXAMPLE.header);
  const lines = text.split('\n');
  assert.equal(lines.length, 3);
  assert.equal(lines[0], '["ghost-approval-freeze-v2","2026-10-01","2026-12-31","issuetype in (10009) ORDER BY key ASC","108","2","false","true"]');
  assert.equal(lines[1], '["CHG-9","NO_APPROVAL_RECORD","—","—",""]', 'CHG-9 before CHG-10; — kept literal; empty date is ""');
  assert.equal(lines[2], '["CHG-10","GHOST","Lee Müller","pending (approval-time snapshot)","2026-11-03T09:15:00.000Z"]');
  assert.ok(!/\\u|null|, |": /.test(text), 'no \\u escapes, no null, no spaces after separators');
  assert.equal(createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'), WORKED_EXAMPLE.sha256);
  assert.match(WORKED_EXAMPLE.sha256, /^[0-9a-f]{64}$/);
});

test('P0 7: the header is fingerprinted: period, JQL, request-type ids, count, truncation and completeness each change the hash', () => {
  const rows = WORKED_EXAMPLE.rows; const h = WORKED_EXAMPLE.header;
  const base = fingerprint(rows, h);
  assert.notEqual(base, fingerprint(rows), 'v2 differs from rows-only');
  for (const [k, v] of [['periodFrom', '2026-07-01'], ['periodTo', '2026-12-30'], ['jql', h.jql + ' '], ['requestTypeIds', '108,109'], ['count', '3'], ['truncated', 'true'], ['complete', 'false']] as const) {
    assert.notEqual(fingerprint(rows, { ...h, [k]: v }), base, `editing ${k} breaks the hash`);
  }
});

test('P0 7: an auditor recomputes a real export from the CSV alone: undated rows, — and a guarded leading apostrophe included', async () => {
  const d = await ready();
  // make two stored rows awkward: a credited name that starts with an apostrophe and one with = (formula guard)
  const r = (k: string) => d.store.get<any>(K.row(k));
  const r40 = await r('ENGS-40'); await d.store.set(K.row('ENGS-40'), { ...r40, credited: { ...r40.credited, displayName: "'Quote Müller" } });
  const r41 = await r('ENGS-41'); await d.store.set(K.row('ENGS-41'), { ...r41, credited: { ...r41.credited, displayName: '=Formula' } });
  const fr: any = await freezePopulation(d, guest, {});
  assert.equal(fr.ok, true);
  const m = fr.freeze;
  assert.equal(m.fpVersion, 'ghost-approval-freeze-v5', 'D9: 13 columns per row line; D13: v4 (period_closed in the header); D16: v5 (rows_read in the header)');
  assert.equal(m.headerLine, headerLine(fpHeaderOf(m)));
  const csv: any = await exportFreeze(d, guest, { id: m.id, format: 'csv' });
  assert.ok(/^ENGS-40,GHOST,''Quote Müller,/m.test(csv.content) && /^ENGS-41,GHOST,'=Formula,/m.test(csv.content));
  assert.ok(/^SECOPS-165,NO_APPROVAL_RECORD,—,,—,,/m.test(csv.content), 'an undated row: empty account id and approval_completed cells');
  assert.equal(auditorRecompute(csv.content), m.fingerprint);
  for (const l of ['# fingerprint_header_line: ', '# fingerprint_example: ', '# request_type_ids: 108', '# jql_note: ', '# scan_jql: issuetype in (10009) ORDER BY updated DESC, key DESC', '# py| import csv']) assert.ok(csv.content.includes(l), l);
  assert.equal(RECOMPUTE_PY.length, 9);
  const g: any = await getFreeze(d, guest, m.id);
  assert.equal(fingerprintOf(m, g.rows), m.fingerprint);
});

test('P0 7: the printed JQL is re-runnable: issue types, request types by name, the period one day wider each side', () => {
  const q4 = quarterPeriod(2026, 4);
  assert.equal(reproducibleJql({ issueTypeIds: ['10009'], requestTypeNames: ['Request a change', 'Deploy "blue"'], requestTypeField: 'customfield_10010', period: q4 }),
    'issuetype in (10009) AND (cf[10010] in ("Request a change", "Deploy \\"blue\\"") OR cf[10010] is EMPTY) AND updated >= "2026-09-30" AND created < "2027-01-02" ORDER BY key ASC');
  assert.equal(reproducibleJql({ issueTypeIds: ['10009', '10012'], period: null }), 'issuetype in (10009, 10012) ORDER BY key ASC');
  assert.equal(reproducibleJql({ issueTypeIds: ['10009'], requestTypeNames: ['A'], period: null }), 'issuetype in (10009) AND ("Request Type" in ("A") OR "Request Type" is EMPTY) ORDER BY key ASC');
});

test('P0 6: freezes are never deleted automatically; the 21st is refused with a sentence and nothing is removed', async () => {
  const d = await ready();
  const ids: string[] = [];
  for (let i = 0; i < MAX_FREEZES; i++) { const fr: any = await freezePopulation(d, guest, i % 2 ? { period: { quarter: '2026-Q4' } } : {}); assert.equal(fr.ok, true, `freeze ${i + 1}`); ids.push(fr.freeze.id); }
  const chunksBefore = [...d.store.m.keys()].filter((k) => k.startsWith('frz:')).length;
  const no: any = await freezePopulation(d, guest, {});
  assert.equal(no.ok, false);
  assert.match(no.sentence, /already keeps 20 frozen populations.*never deleted automatically, so none was removed/);
  assert.equal([...d.store.m.keys()].filter((k) => k.startsWith('frz:')).length, chunksBefore, 'no chunk deleted');
  const idx: any = await d.store.get(K.freezeIndex);
  assert.equal(idx.freezes.length, MAX_FREEZES);
  for (const id of ids) assert.equal(((await getFreeze(d, guest, id)) as any).ok, true, `${id} still opens`);
  const pg: any = await pageWithFreeze(d, guest, {});
  assert.deepEqual([pg.frozen.kept, pg.frozen.max], [20, 20]);
});

test('P0 8: the cap keeps the newest-updated changes; coverage per period is said honestly on the page and in the freeze', async () => {
  const d = await ready({ maxIssues: 10 });
  const ledger: any = await d.store.get(K.ledger);
  const order = FX.map((f) => f.key).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  assert.deepEqual(ledger.keys, order.slice(0, 10), 'the 10 most recently updated (first in the updated-DESC search)');
  const h: any = await d.store.get(K.health);
  assert.equal(h.lastScan.truncated, true);
  assert.equal(h.lastScan.readFrom, fakeUpdated(9), 'cut-off = updated time of the last change kept');
  assert.equal(h.lastScan.order, 'updated-desc');
  // a period that starts after the cut-off is complete; one that starts before it is not
  const after = coverage(h.lastScan, { from: '', to: '', label: 'x', startMs: Date.parse(fakeUpdated(9)), endMs: Date.parse('2027-01-01T00:00:00Z') });
  assert.equal(after.complete, true);
  assert.match(after.sentence, /read every change updated since .* so this period is complete/);
  const q4 = coverage(h.lastScan, quarterPeriod(2026, 4));
  assert.equal(q4.complete, false);
  assert.match(q4.sentence, /^Incomplete: the scan read only changes updated since 2026-11-20 \(it stopped at 10 changes, newest-updated first\)/);
  const pg: any = await pageWithFreeze(d, admin, { period: { quarter: '2026-Q4' } });
  assert.equal(pg.truncated.complete, false);
  const fr: any = await freezePopulation(d, admin, { period: { quarter: '2026-Q4' } });
  assert.equal(fr.freeze.complete, false);
  assert.match(fr.sentence, /incomplete/);
  const csv: any = await exportFreeze(d, admin, { id: fr.freeze.id });
  assert.match(csv.content, /# rows: \d+ · truncated: the scan stopped at 10 changes · INCOMPLETE: The scan read only changes updated since/);
  // an untruncated scan is complete for every period
  const full = await ready();
  const hf: any = await full.store.get(K.health);
  assert.equal(coverage(hf.lastScan, quarterPeriod(2026, 4)).complete, true);
  assert.equal(coverage(hf.lastScan, null).complete, true);
  // a scan from before D8 (key order, no cut-off) is never claimed complete when it was cut
  assert.equal(coverage({ ...h.lastScan, order: undefined, readFrom: undefined }, quarterPeriod(2026, 4)).complete, false);
});

test('P0 8 + P0 5: Exceptions = ghosts + went ahead + self-approved; a pending step is not counted; status and reporter come from the search', async () => {
  // ENGS-31 (a hand approval) reported by its own approver; ENGS-34's step pending while the change sits in "Implementing"
  const pending = { status: 200, body: { values: [{ id: '9001', name: 'Authorize', finalDecision: 'pending', approvers: [{ approver: { accountId: ROMAN }, approverDecision: 'pending' }] }] } };
  const waiting = { status: 200, body: { values: [{ id: '9002', name: 'Authorize', finalDecision: 'pending', approvers: [{ approver: { accountId: ROMAN }, approverDecision: 'pending' }] }] } };
  const d = await ready({}, { reporter: (k) => (k === 'ENGS-31' ? ROMAN : '712020:dana'), approvals: { 'ENGS-34': pending, 'ENGS-35': waiting }, status: { 'ENGS-34': 'Implementing', 'ENGS-35': 'Authorize' } });
  const r31: any = await d.store.get(K.row('ENGS-31'));
  assert.equal(r31.verdict, 'SELF_APPROVED');
  assert.equal(r31.label, 'Self-approved (approver is the reporter)');
  const r34: any = await d.store.get(K.row('ENGS-34'));
  assert.equal(r34.verdict, 'PROCEEDED_UNAPPROVED');
  assert.match(r34.sentence, /"Authorize" approval step is still pending, but the change is already in "Implementing"/);
  const r35: any = await d.store.get(K.row('ENGS-35'));
  assert.equal(r35.verdict, 'CANNOT_DETERMINE', 'waiting in the approval status is not an exception');
  const pg: any = await pageWithFreeze(d, admin, {});
  const want = pg.rows.filter((x: any) => EXCEPTION_VERDICTS.includes(x.verdict)).length;
  assert.equal(pg.counts.exceptions, want);
  assert.equal(pg.counts.exceptions, 11 + 1 + 1, '11 ghosts + 1 went ahead + 1 self-approved');
  assert.equal(pg.counts.byVerdict.CANNOT_DETERMINE, 1, 'the pending step is shown, not counted as an exception');
  const others = pg.rows.filter((x: any) => x.verdict === 'PERSON').length;
  assert.equal(others, 22 - 3, 'the other hand approvals stay Person');
});
