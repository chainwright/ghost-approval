// D15 (judges round build-r4 P0 9, 2026-12-01): which Automation rule could have made an approval, and who owns it.
// The spike (d15/SPIKE.md) found no API a Forge app may call for this, so a Jira admin loads Automation's own export
// file and the app lists CANDIDATES from it. These tests pin: what is kept from the file and what is refused; when a rule
// is a candidate; that "Not measured" is said when the app does not know; that the four new CSV columns sit outside the
// fingerprint; and that no new scope was added.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadFixtures, fakeJira, deps, MemStore } from './fake.ts';
import { loadRows, runScan, type StoredRow } from '../src/scan.ts';
import { pageData, panelData, rowDetail, setViewers } from '../src/page.ts';
import { exportFreeze, freezePopulation, getFreeze } from '../src/freeze.ts';
import { getSettings } from '../src/settings.ts';
import { CSV_COLUMNS, FP_COLUMNS, fingerprintOf, type FreezeMeta, type FrozenRow } from '../src/period.ts';
import { acceptRule, acceptRules, candidatesFor, clearRules, getRulesState, loadRules, questionOf, ruleCells, scopeOf, MAX_RULES, type RulesState, type SlimRule } from '../src/rules.ts';
import { APP_BUILD } from '../src/ports.ts';
import { K } from '../src/keys.ts';

const FX = loadFixtures();
const ADMIN = '712020:0000aaaa-0000-4000-8000-00000000ad01';
const AUDITOR = '712020:9b2e44a0-0000-4000-8000-0000000000a1';
const OWNER = '712020:0000bbbb-0000-4000-8000-0000000000b2';
const admin = { accountId: ADMIN, isAdmin: async () => true };
const guest = { accountId: AUDITOR, isAdmin: async () => false };
const CLOUD = '0a60bf0b-0000-4000-8000-000000000000';
const proj = (id: string) => `ari:cloud:jira:${CLOUD}:project/${id}`;
const SITE = `ari:cloud:jira::site/${CLOUD}`;

async function site(opts: Parameters<typeof fakeJira>[2] = {}) {
  const j = fakeJira(FX, 100, { people: { [ADMIN]: 'Roman P.', [OWNER]: 'Dana Ortiz' }, ...opts });
  const d = deps(j, new MemStore());
  let p; let n = 0;
  do { p = await runScan(d, { budgetMs: 60_000, force: n === 0 }); n++; } while (p.phase !== 'done' && p.phase !== 'failed' && n < 200);
  assert.equal(p.phase, 'done');
  await setViewers(d, admin, [AUDITOR]);
  const ledger = await d.store.get<{ keys: string[] }>(K.ledger);
  const rows = await loadRows(d, ledger!.keys);
  return Object.assign(d, { j, rows });
}
const ghostOf = (rows: StoredRow[]) => rows.find((r) => r.verdict === 'GHOST' && r.credited?.accountId && r.completedAt && r.key.startsWith('ENGS-'))!;
const appOf = (rows: StoredRow[]) => rows.find((r) => r.verdict === 'AUTOMATION_APP' && r.credited?.accountId && r.completedAt)!;
/** A rule as the page sends it after cutting Automation's export file down. */
const rule = (o: Partial<Record<keyof SlimRule, unknown>> & { uuid: string; name: string }) => ({ state: 'ENABLED', owner: OWNER, actorType: 'ACCOUNT_ID', actor: '', created: Date.parse('2026-10-01T00:00:00Z'), updated: Date.parse('2026-10-02T00:00:00Z'), scope: [proj('10018')], trigger: 'jira.issue.event.trigger:commented', actions: ['Approve'], ...o });

test('build is 0.15.0-d15 or later', () => {
  assert.match(APP_BUILD, /^0\.(1[5-9]|[2-9]\d)\.\d+-d(1[5-9]|[2-9]\d)$/);
});

test('no scope for Automation: the manifest asks for the D15 four plus read:jira-user (D18, display names only) and report:personal-data (D21), and the app never calls an Automation endpoint', () => {
  const man = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
  const scopes = man.slice(man.indexOf('permissions:'), man.indexOf('app:\n')).split('\n').filter((l) => /^\s+- /.test(l)).map((l) => l.trim().slice(2));
  assert.deepEqual(scopes, ['read:jira-work', 'read:jira-user', 'read:servicedesk-request', 'storage:app', 'write:jira-work', 'report:personal-data']);
  assert.doesNotMatch(man, /external:|fetch:|remotes:/, 'no egress');
  const src = readFileSync(new URL('../src/rules.ts', import.meta.url), 'utf8');
  const calls = [...src.matchAll(/deps\.jira\(\s*'(\w+)',\s*`?'?([^,`')]+)/g)].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual(calls, ['GET /rest/api/3/project/${k}'], 'the only Jira call the rules module makes is the project id read');
  assert.doesNotMatch(src, /requestAtlassian|\/automation\/|cb-automation/);
});

test('scope strings: a project ARI gives its id, the site ARI gives "*", anything else is "?" (never guessed)', () => {
  assert.equal(scopeOf(proj('10018')), '10018');
  assert.equal(scopeOf(SITE), '*');
  assert.equal(scopeOf('ari:cloud:jira:x:project/abc'), '?');
  assert.equal(scopeOf('ari:cloud:confluence:x:space/1'), '?');
  assert.equal(scopeOf(undefined), '?');
});

test('the server re-checks every field the page sends: bad ids, long names, markup, wrong types', () => {
  const r = acceptRule({ uuid: '01a2318f-cbef-73c8-beb3-e949470b00be', name: '  Approve\u0000 <b>low</b>\nrisk  ' + 'x'.repeat(400), state: 'ENABLED; DROP', owner: 'not an id!', actorType: 'account_id', actor: ADMIN, created: 1793279595.933, updated: 1793279656581, scope: [proj('10018'), SITE, 'junk'], trigger: 'jira.issue.event.trigger:commented', actions: ['Approve', 'rm -rf', 'Decline'] })!;
  assert.equal(r.name.length, 200);
  assert.ok(r.name.startsWith('Approve <b>low</b> risk'), 'kept as plain text (the page never renders HTML); control characters and line breaks are gone');
  assert.equal(r.state, 'UNKNOWN');
  assert.equal(r.owner, '');
  assert.equal(r.actorType, 'UNKNOWN');
  assert.equal(r.actor, ADMIN);
  assert.equal(r.created, 1793279595933, 'seconds (REST API form) become milliseconds');
  assert.equal(r.updated, 1793279656581, 'milliseconds (export file form) stay');
  assert.deepEqual(r.scope, ['10018', '*', '?']);
  assert.deepEqual(r.actions, ['Approve', 'Other', 'Decline']);
  assert.equal(acceptRule({ uuid: 'has space', name: 'x' }), null);
  assert.equal(acceptRule({ uuid: 'abc', name: '   ' }), null);
  assert.equal(acceptRule('text'), null);
  const many = acceptRules({ fileName: 'automation-rules-202612011758.json', total: 5000, approving: 400, rules: Array.from({ length: 400 }, (_, i) => rule({ uuid: `u-${i}`, name: `Rule ${i}` })) });
  assert.ok(many.ok && many.rules.length === MAX_RULES && many.dropped === 100 && many.approving === 400 && many.total === 5000);
  const dup = acceptRules({ fileName: 'f.json', total: 2, rules: [rule({ uuid: 'same', name: 'A' }), rule({ uuid: 'same', name: 'B' }), { nonsense: true }] });
  assert.ok(dup.ok && dup.rules.length === 1 && dup.dropped === 2);
  for (const bad of [{}, { rules: 'x', total: 1 }, { rules: [], total: -1 }, { rules: [], total: 1.5 }, { rules: [] }]) {
    const x: any = acceptRules(bad as any);
    assert.equal(x.ok, false);
    assert.ok(x.sentence.startsWith('Nothing was loaded') && x.action, 'a sentence and an action');
  }
});

test('only a Jira admin loads or removes the rules; what is stored is the cut-down list and nothing else of the file', async () => {
  const d = await site();
  const g = ghostOf(d.rows);
  const payload = { fileName: 'automation-rules-202612011758.json', total: 186, approving: 2, rules: [
    { ...rule({ uuid: 'r-1', name: 'Auto-approve low risk', actor: g.credited!.accountId }), components: [{ secret: 'webhook-token' }], connections: ['x'], description: 'long text' },
    rule({ uuid: 'r-2', name: 'Decline stale', actor: ADMIN, actions: ['Decline'] }),
  ] };
  const no: any = await loadRules(d, guest, payload);
  assert.equal(no.ok, false);
  assert.match(no.sentence, /Only a Jira admin/);
  assert.equal(await getRulesState(d), undefined);
  const ok: any = await loadRules(d, admin, payload);
  assert.equal(ok.ok, true, ok.sentence);
  assert.match(ok.sentence, /186 rules in the file, 2 with an approve or decline action/);
  assert.match(ok.sentence, /candidates, not proof/);
  const st = (await getRulesState(d))!;
  assert.deepEqual(Object.keys(st.rules[0]!).sort(), ['actions', 'actor', 'actorType', 'created', 'name', 'owner', 'scope', 'state', 'trigger', 'updated', 'uuid']);
  assert.doesNotMatch(JSON.stringify(st), /webhook-token|long text|connections/);
  assert.equal(st.loadedBy, ADMIN);
  assert.equal(st.loadedByName, 'Roman P.');
  assert.equal(st.names[OWNER], 'Dana Ortiz', 'the owner is named from the records the app may read (no user scope)');
  assert.equal(st.projects.ENGS, '10018', 'project ids of the scanned changes are read at load');
  const s: any = await getSettings(d, admin);
  assert.equal(s.rules.loaded, true);
  assert.equal(s.rules.rules.length, 2);
  assert.match(s.rules.rules[0].owner, /^Dana Ortiz \(account id /);
  const gone: any = await clearRules(d, guest);
  assert.equal(gone.ok, false);
  const cleared: any = await clearRules(d, admin);
  assert.equal(cleared.ok, true);
  assert.equal(await getRulesState(d), undefined);
  assert.equal(((await getSettings(d, admin)) as any).rules.loaded, false);
});

test('a storage refusal while loading is a sentence, and the earlier rules are untouched', async () => {
  const d = await site();
  await loadRules(d, admin, { fileName: 'first.json', total: 1, rules: [rule({ uuid: 'r-1', name: 'First' })] });
  d.store.maxValueBytes = 200;
  const r: any = await loadRules(d, admin, { fileName: 'second.json', total: 2, rules: [rule({ uuid: 'r-1', name: 'First' }), rule({ uuid: 'r-2', name: 'Second' })] });
  assert.equal(r.ok, false);
  assert.match(r.sentence, /^Nothing was loaded: the app's storage did not take the 2 rules\.$/);
  assert.doesNotMatch(JSON.stringify(r), /boom/);
  d.store.maxValueBytes = 240 * 1024;
  assert.equal((await getRulesState(d))!.fileName, 'first.json');
});

test('no file loaded → "Not measured" with what to do; never an empty answer on a ghost', async () => {
  const d = await site();
  const g = ghostOf(d.rows);
  const det: any = await rowDetail(d, admin, g.key);
  const f = det.row.rules;
  assert.equal(f.status, 'not_loaded');
  assert.match(f.sentence, /^Which rule: Not measured\. Jira's History does not name the rule, and Atlassian does not let apps read Automation rules or Automation's audit log\.$/);
  assert.match(f.action, /A Jira admin can load Automation's export file in this app's Settings \(Jira settings \(⚙\) → System → Global automation → More actions → Export flows → Next → Done\)/);
  assert.match(f.action, new RegExp(`Audit log, the entries for ${g.key} around \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} UTC`));
  assert.equal(f.line, 'Rule: not measured');
  // a row with no such question carries nothing
  const person = d.rows.find((r) => r.verdict === 'PERSON')!;
  assert.equal(((await rowDetail(d, admin, person.key)) as any).row.rules, null);
  assert.equal(candidatesFor(questionOf(person), undefined), null);
});

test('which rules are candidates for a ghost: same project or whole site, acting as the credited account, existing at the approval', async () => {
  const d = await site();
  const g = ghostOf(d.rows);
  const who = g.credited!.accountId;
  const at = Date.parse(g.completedAt!);
  const rules = [
    rule({ uuid: 'yes-1', name: 'Auto-approve low risk', actor: who, updated: at - 86_400_000 }),
    rule({ uuid: 'yes-2', name: 'Site-wide approve', actor: who, scope: [SITE], updated: at + 3_600_000 }),
    rule({ uuid: 'yes-3', name: 'Approve as whoever triggers', actorType: 'TRIGGER_USER', actor: '' }),
    rule({ uuid: 'yes-4', name: 'Old approve rule, now off', actor: who, state: 'DISABLED' }),
    rule({ uuid: 'no-other-actor', name: 'Runs as somebody else', actor: OWNER }),
    rule({ uuid: 'no-other-project', name: 'HR approve', actor: who, scope: [proj('10005')] }),
    rule({ uuid: 'no-too-new', name: 'Made after the approval', actor: who, created: at + 60_000, updated: at + 60_000 }),
  ];
  const ok: any = await loadRules(d, admin, { fileName: 'automation-rules-202612011758.json', total: 186, approving: rules.length, rules });
  assert.equal(ok.ok, true, ok.sentence);
  const det: any = await rowDetail(d, admin, g.key);
  const f = det.row.rules;
  assert.equal(f.status, 'some');
  assert.deepEqual(f.candidates.map((c: any) => c.uuid), ['yes-1', 'yes-2', 'yes-3', 'yes-4'], 'enabled first, the credited account first, then by name');
  assert.equal(f.heading, `Rules that can approve as ${g.credited!.displayName} in ENGS: candidates, not proof`);
  assert.match(f.sentence, /^4 rules in the loaded file \(automation-rules-202612011758\.json, loaded \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC: 186 rules, 7 with an approve or decline action\) can approve as .+ in ENGS\. 1 more was created after this approval and is left out\. They are candidates, not proof: /);
  assert.match(f.action, /^Automation's audit log names the rule that ran: .* Apps cannot read that log\.$/);
  const [a, b, c, off] = f.candidates;
  assert.match(a.owner, /^Dana Ortiz \(account id 712020:0000bbbb/);
  assert.match(a.actor, /^runs as .+ \(account id .+\): the account Jira credits$/);
  assert.equal(a.actorIsCredited, true);
  assert.equal(a.editedAfter, false);
  assert.equal(a.lastEdited, new Date(at - 86_400_000).toISOString());
  assert.equal(a.scope, 'ENGS only');
  assert.equal(a.actions, 'Approve');
  assert.equal(b.editedAfter, true, 'edited after the approval is said: the file may not show the rule as it ran');
  assert.equal(b.scope, 'the whole site');
  assert.match(c.actor, /^actor setting “TRIGGER_USER”: not one fixed account/);
  assert.equal(off.state, 'DISABLED');
  // the list row carries the short line only (no rule list per row on a long page)
  const page: any = await pageData(d, admin, {});
  const lr = page.rows.find((r: any) => r.key === g.key);
  assert.equal(lr.rules.line, 'Rule: 4 candidates');
  assert.deepEqual(lr.rules.candidates, []);
  assert.equal(lr.rules.more, 4);
  assert.equal(page.rulesFile.fileName, 'automation-rules-202612011758.json');
  // the credited person's own panel shows the same finding
  const pn: any = await panelData(d, { accountId: who, isAdmin: async () => false }, g.key);
  assert.equal(pn.row.rules.candidates.length, 4);
  // one candidate reads as one
  await loadRules(d, admin, { fileName: 'one.json', total: 1, rules: [rules[0]] });
  const one = ((await rowDetail(d, admin, g.key)) as any).row.rules;
  assert.equal(one.line, 'Rule (candidate): Auto-approve low risk');
  assert.match(one.sentence, /^1 rule in the loaded file .* It is a candidate, not proof/);
});

test('no matching rule in the file is said as that, with the reason a deleted rule would give and the audit-log pointer', async () => {
  const d = await site();
  const g = ghostOf(d.rows);
  await loadRules(d, admin, { fileName: 'automation-rules-202612011758.json', total: 186, approving: 1, rules: [rule({ uuid: 'app-rule', name: 'Runs as the app', actor: OWNER })] });
  const f = ((await rowDetail(d, admin, g.key)) as any).row.rules;
  assert.equal(f.status, 'none');
  assert.equal(f.line, 'Rule: none in the loaded file');
  assert.match(f.sentence, /^No rule in the loaded file \(.*\) can approve as .+ in ENGS\. The rule that did may have been deleted or changed before the file was exported\.$/);
  assert.match(f.action, /Audit log/);
  assert.deepEqual(ruleCells(f), { ruleCandidates: 'none in the loaded file', ruleOwners: '', ruleActors: '', ruleLastEdited: '' });
});

test('an approval authored by an app account lists the rules that run as that same app account', async () => {
  const d = await site();
  const a = appOf(d.rows);
  assert.ok(a, 'the fixtures hold an app-authored approval');
  const p = a.key.split('-')[0]!;
  const st0 = { ENGS: '10018', ITO: '10003', HR: '10005' } as Record<string, string>;
  await loadRules(d, admin, { fileName: 'f.json', total: 3, rules: [
    rule({ uuid: 'app-1', name: 'Low risk change: approve', actor: a.credited!.accountId, scope: [proj(st0[p]!)] }),
    rule({ uuid: 'person-1', name: 'Runs as a person', actor: ADMIN, scope: [proj(st0[p]!)] }),
  ] });
  const f = ((await rowDetail(d, admin, a.key)) as any).row.rules;
  assert.equal(f.status, 'some');
  assert.deepEqual(f.candidates.map((c: any) => c.uuid), ['app-1']);
});

test('the project id is read from Jira once and kept; when Jira does not answer the row says "Not measured" and the next open tries again', async () => {
  const d = await site({ projects: {} });
  const g = ghostOf(d.rows);
  await loadRules(d, admin, { fileName: 'f.json', total: 1, rules: [rule({ uuid: 'yes-1', name: 'Auto-approve low risk', actor: g.credited!.accountId })] });
  let f = ((await rowDetail(d, admin, g.key)) as any).row.rules;
  assert.equal(f.status, 'project_unknown');
  assert.match(f.sentence, /^Which rule: Not measured\. Rules are scoped by project id, and the app has not read the id of project ENGS from Jira yet\.$/);
  assert.equal(ruleCells(f).ruleCandidates, 'Not measured: the project id was not read');
  // Jira answers now
  const d2 = await site();
  const g2 = ghostOf(d2.rows);
  await loadRules(d2, admin, { fileName: 'f.json', total: 1, rules: [rule({ uuid: 'yes-1', name: 'Auto-approve low risk', actor: g2.credited!.accountId })] });
  const st = (await getRulesState(d2))!;
  st.projects = {};
  await d2.store.set(K.rules, st);
  const before = d2.j.calls.filter((c) => c.path.startsWith('/rest/api/3/project/')).length;
  f = ((await rowDetail(d2, admin, g2.key)) as any).row.rules;
  assert.equal(f.status, 'some');
  await rowDetail(d2, admin, g2.key);
  await rowDetail(d2, admin, g2.key);
  assert.equal(d2.j.calls.filter((c) => c.path.startsWith('/rest/api/3/project/')).length, before + 1, 'one read, then kept');
  // the list page itself never calls Jira for this
  const n = d2.j.calls.length;
  await pageData(d2, admin, {});
  assert.equal(d2.j.calls.length, n);
});

test('the file: four rule columns after every older column, outside the fingerprint; the header says where they came from', async () => {
  const d = await site();
  const g = ghostOf(d.rows);
  const who = g.credited!.accountId;
  const at = Date.parse(g.completedAt!);
  await loadRules(d, admin, { fileName: 'automation-rules-202612011758.json', total: 186, approving: 2, rules: [
    rule({ uuid: 'yes-1', name: 'Auto-approve low risk', actor: who, updated: at - 86_400_000 }),
    rule({ uuid: 'yes-2', name: 'Old approve, now off', actor: who, state: 'DISABLED', updated: at + 1000 }),
  ] });
  const fr: any = await freezePopulation(d, guest, { period: null });
  assert.equal(fr.ok, true, fr.sentence);
  const got: any = await getFreeze(d, guest, fr.freeze.id);
  const meta: FreezeMeta = got.freeze; const rows: FrozenRow[] = got.rows;
  assert.equal(CSV_COLUMNS.length, 26);
  assert.deepEqual(CSV_COLUMNS.slice(22).map((c) => c.head), ['rule_candidates', 'rule_candidate_owners', 'rule_candidate_actor_settings', 'rule_candidate_last_edited']);
  assert.equal(CSV_COLUMNS[21]!.head, 'sentence', 'older columns keep their positions');
  assert.equal(FP_COLUMNS.v4, 13);
  const fz = rows.find((r) => r.key === g.key)!;
  assert.equal(fz.ruleCandidates, 'Auto-approve low risk | Old approve, now off (disabled in the file)');
  assert.match(fz.ruleOwners!, /^Dana Ortiz \(account id [^)]+\) \| Dana Ortiz \(account id [^)]+\)$/);
  assert.match(fz.ruleActors!, /the account Jira credits \| runs as /);
  assert.equal(fz.ruleLastEdited, `${new Date(at - 86_400_000).toISOString()} | ${new Date(at + 1000).toISOString()} (after this approval)`);
  const person = rows.find((r) => r.verdict === 'PERSON')!;
  assert.equal(person.ruleCandidates, '', 'rows with no "which rule?" question stay empty');
  // outside the fingerprint: editing any rule cell leaves it as it was; the stored one still verifies
  assert.equal(fingerprintOf(meta, rows), meta.fingerprint);
  for (const f of ['ruleCandidates', 'ruleOwners', 'ruleActors', 'ruleLastEdited'] as const) {
    assert.equal(fingerprintOf(meta, rows.map((r) => ({ ...r, [f]: 'edited' }))), meta.fingerprint, `${f} is not in the fingerprint`);
  }
  const csv: string = ((await exportFreeze(d, guest, { id: meta.id, format: 'csv' })) as any).content;
  const head = csv.split('\r\n').filter((l) => l.startsWith('# '));
  assert.ok(head.some((l) => /^# rules_file: from Automation's export file automation-rules-202612011758\.json, loaded \S+ by Roman P\. \(account id [^)]+\): 186 rules, 2 with an approve or decline action$/.test(l)), 'rules_file line');
  assert.ok(head.some((l) => l.startsWith('# rule_candidate columns: ') && /candidates, not proof/.test(l) && /Not fingerprinted$/.test(l)));
  const body = csv.split('\r\n').filter((l) => l && !l.startsWith('#'));
  assert.ok(body[0]!.endsWith(',sentence,rule_candidates,rule_candidate_owners,rule_candidate_actor_settings,rule_candidate_last_edited'));
  assert.ok(body.find((l) => l.startsWith(`${g.key},`))!.includes('Auto-approve low risk | Old approve'));

  // a freeze made with no rules file says so on every ghost row; a row frozen by an older build (no rule cells stored) reads "Not measured" too
  await clearRules(d, admin);
  const fr2: any = await freezePopulation(d, guest, { period: null });
  const got2: any = await getFreeze(d, guest, fr2.freeze.id);
  assert.equal(got2.rows.find((r: FrozenRow) => r.key === g.key).ruleCandidates, 'Not measured: no Automation rules file was loaded');
  const csv2: string = ((await exportFreeze(d, guest, { id: fr2.freeze.id, format: 'csv' })) as any).content;
  assert.ok(csv2.includes('# rules_file: no Automation rules file was loaded when this population was frozen'));
  const m2: FreezeMeta = got2.freeze;
  const idx = (await d.store.get<{ freezes: FreezeMeta[] }>(K.freezeIndex))!;
  for (const m of idx.freezes) if (m.id === m2.id) { delete m.rulesFile; m.build = '0.13.0-d13'; }
  await d.store.set(K.freezeIndex, idx);
  for (let i = 0; i < m2.chunks; i++) {
    const part = (await d.store.get<FrozenRow[]>(K.freezeChunk(m2.id, i)))!;
    for (const r of part) { delete r.ruleCandidates; delete r.ruleOwners; delete r.ruleActors; delete r.ruleLastEdited; }
    await d.store.set(K.freezeChunk(m2.id, i), part);
  }
  const old: string = ((await exportFreeze(d, guest, { id: m2.id, format: 'csv' })) as any).content;
  assert.ok(old.includes('# rules_file: not recorded: this population was frozen by build 0.13.0-d13, before the rule columns existed'));
  const oldLine = old.split('\r\n').find((l) => l.startsWith(`${g.key},`))!;
  assert.ok(oldLine.endsWith(',Not measured,Not measured,Not measured,Not measured'));
  const oldPerson = old.split('\r\n').find((l) => l.startsWith(`${person.key},`))!;
  assert.ok(oldPerson.endsWith(',,,,'));
  // and the older freeze still verifies: the new columns never entered its fingerprint
  const again: any = await getFreeze(d, guest, m2.id);
  assert.equal(fingerprintOf(again.freeze, again.rows), m2.fingerprint);
});
