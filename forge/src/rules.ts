// D15 (r4 P0 9): which Automation rule could have made this approval, and who owns it.
//
// What the spike measured (d15/SPIKE.md, 2026-12-01): Jira's History entry and the JSM approvals record carry no rule
// reference. Automation's own audit log does name the rule per work item, and Atlassian's Rule Management API lists
// rules with owner and actor, but a Forge app can call neither ("Forge and OAuth2 apps cannot access this REST
// resource"; 401 from our install). So the app cannot read rules by itself, with any scope.
//
// What it does instead: a Jira admin loads Automation's own export file (More actions → Export flows) in Settings. The
// page reads the file in the browser and sends only the rules that hold an approve/decline action, cut down to the
// fields below. For a row, the rules that can approve as the very account Jira's History credits, in that change's
// project, and that existed at the approval, are listed as CANDIDATES. A candidate is not proof: the file is a copy
// from the day it was exported, and a rule deleted or edited since is not in it as it was.
import type { Deps } from './ports.ts';
import { K } from './keys.ts';
import { ACCOUNT_ID } from './ids.ts';
import { displayNameOf, namesFromRows, personWords } from './people.ts';
import { loadRows, type StoredRow } from './scan.ts';
import type { VerdictClass } from './core-adapter.ts';

/** One rule as the app keeps it. Nothing else of the export file is stored. */
export interface SlimRule {
  uuid: string; name: string;
  state: 'ENABLED' | 'DISABLED' | 'UNKNOWN';
  /** authorAccountId in Automation's file: the rule's owner. '' = not in the file. */
  owner: string;
  /** actor.type in the file ("ACCOUNT_ID" = one fixed account) and that account. */
  actorType: string; actor: string;
  /** Epoch ms; 0 = not in the file. */
  created: number; updated: number;
  /** Project ids the rule is scoped to; '*' = the whole site; '?' = a scope the app could not read. */
  scope: string[];
  trigger: string;
  /** 'Approve' / 'Decline' (the values of jira.auto.approve.action), or 'Other'. */
  actions: string[];
}

export interface RulesState {
  loadedAt: string; loadedBy: string; loadedByName: string; fileName: string;
  /** Rules in the file, rules with an approve/decline action, and how many of those are kept (≤ MAX_RULES). */
  total: number; approving: number;
  rules: SlimRule[];
  /** Display names for owners and actors, looked up when the file was loaded ('' is never stored). */
  names: Record<string, string>;
  /** Project key → project id, read from Jira (rules are scoped by project id; rows carry the key). */
  projects: Record<string, string>;
}

export const MAX_RULES = 300;
export const MAX_SHOWN = 10;
const NAME_MAX = 200;
/** Verdicts that get a "which rule?" answer: the two ghost forms and an approval authored by an app account. */
export const RULE_VERDICTS: VerdictClass[] = ['GHOST', 'GHOST_NO_SNAPSHOT', 'AUTOMATION_APP'];
export const hasRuleQuestion = (v: string): boolean => (RULE_VERDICTS as string[]).includes(v);

export const WHY_A_FILE = "Jira's History does not name the rule, and Atlassian does not let apps read Automation rules or Automation's audit log.";
export const HOW_TO_EXPORT = 'Jira settings (⚙) → System → Global automation → More actions → Export flows → Next → Done';
export const NOT_LOADED_ACTION = `A Jira admin can load Automation's export file in this app's Settings (${HOW_TO_EXPORT}).`;

const clean = (v: unknown, max: number): string => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const ms = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  // The export file writes epoch milliseconds; the REST API writes seconds with a fraction. Both are accepted.
  return Math.round(n < 1e11 ? n * 1000 : n);
};

/** "ari:cloud:jira:<cloudId>:project/10018" → "10018"; "ari:cloud:jira::site/<cloudId>" → "*"; anything else → "?". */
export function scopeOf(ari: unknown): string {
  const s = String(ari ?? '');
  const p = /^ari:cloud:jira:[A-Za-z0-9-]*:project\/(\d{1,12})$/.exec(s);
  if (p) return p[1]!;
  if (/^ari:cloud:jira:[A-Za-z0-9-]*:site\/[A-Za-z0-9-]+$/.test(s)) return '*';
  return '?';
}

/** Never trust the page: every field of every rule is re-checked and cut to size here. A rule with no name or no id is
 *  dropped and counted. */
export function acceptRule(x: any): SlimRule | null {
  if (!x || typeof x !== 'object') return null;
  const uuid = clean(x.uuid, 64), name = clean(x.name, NAME_MAX);
  if (!/^[A-Za-z0-9-]{1,64}$/.test(uuid) || !name) return null;
  const state = x.state === 'ENABLED' || x.state === 'DISABLED' ? x.state : 'UNKNOWN';
  const id = (v: unknown) => (typeof v === 'string' && ACCOUNT_ID.test(v) ? v : '');
  const actorType = /^[A-Z][A-Z0-9_]{0,39}$/.test(String(x.actorType ?? '')) ? String(x.actorType) : 'UNKNOWN';
  const rawScope: unknown[] = Array.isArray(x.scope) ? x.scope.slice(0, 50) : [];
  const scope = [...new Set(rawScope.map(scopeOf))];
  const trigger = /^[A-Za-z0-9_.:-]{1,100}$/.test(String(x.trigger ?? '')) ? String(x.trigger) : '';
  const rawActions: unknown[] = Array.isArray(x.actions) ? x.actions.slice(0, 20) : [];
  const actions = [...new Set(rawActions.map((a) => (a === 'Approve' || a === 'Decline' ? a : 'Other')))];
  return { uuid, name, state, owner: id(x.owner), actorType, actor: id(x.actor), created: ms(x.created), updated: ms(x.updated), scope: scope.length ? scope : ['?'], trigger, actions: actions.length ? actions : ['Other'] };
}

export interface RulesInput { fileName?: unknown; total?: unknown; approving?: unknown; rules?: unknown }

export function acceptRules(input: RulesInput): { ok: true; fileName: string; total: number; approving: number; rules: SlimRule[]; dropped: number } | { ok: false; sentence: string; action: string } {
  if (!input || !Array.isArray(input.rules)) return { ok: false, sentence: 'Nothing was loaded: the page did not send a list of rules.', action: `Choose the file Automation exported (${HOW_TO_EXPORT}).` };
  const total = Number(input.total);
  if (!Number.isInteger(total) || total < 0 || total > 100_000) return { ok: false, sentence: 'Nothing was loaded: the rule count sent with the file is not a whole number.', action: 'Reload the page and choose the file again.' };
  const seen = new Set<string>();
  const rules: SlimRule[] = [];
  let dropped = 0;
  for (const x of input.rules.slice(0, MAX_RULES * 4)) {
    const r = acceptRule(x);
    if (!r || seen.has(r.uuid)) { dropped += 1; continue; }
    seen.add(r.uuid);
    if (rules.length < MAX_RULES) rules.push(r); else dropped += 1;
  }
  const approving = Number.isInteger(Number(input.approving)) ? Math.max(Number(input.approving), rules.length) : rules.length;
  return { ok: true, fileName: clean(input.fileName, 120) || 'a file with no name', total: Math.max(total, rules.length), approving, rules, dropped };
}

export const ADMIN_ONLY_RULES = { ok: false as const, sentence: 'Only a Jira admin can load or remove the Automation rules file.', action: 'Ask a Jira admin to do it in Settings.' };

export async function getRulesState(deps: Deps): Promise<RulesState | undefined> {
  const s = await deps.store.get<RulesState>(K.rules);
  return s && Array.isArray(s.rules) ? s : undefined;
}

/** Project key → id for the keys given, read once per project and kept with the rules. A project Jira does not answer
 *  for stays unknown (never guessed) and is tried again the next time. Returns the state, written if it changed. */
export async function ensureProjects(deps: Deps, st: RulesState, projectKeys: string[]): Promise<RulesState> {
  const missing = [...new Set(projectKeys)].filter((k) => /^[A-Z][A-Z0-9_]{1,49}$/.test(k) && !st.projects[k]).slice(0, 25);
  if (!missing.length) return st;
  let changed = false;
  for (const k of missing) {
    const r = await deps.jira('GET', `/rest/api/3/project/${k}`);
    const id = String(r.body?.id ?? '');
    if (r.status === 200 && /^\d{1,12}$/.test(id)) { st.projects[k] = id; changed = true; }
    else deps.log('rules: project id not read', { project: k, status: r.status });
  }
  if (changed) await deps.store.set(K.rules, st).catch(() => undefined);
  return st;
}

export function summaryOf(st: RulesState | undefined) {
  if (!st) return { loaded: false as const, sentence: 'No Automation rules file is loaded, so the app cannot list which rules could have made an approval.', why: WHY_A_FILE, how: HOW_TO_EXPORT };
  return {
    loaded: true as const, loadedAt: st.loadedAt, loadedBy: personWords(st.loadedByName, st.loadedBy), fileName: st.fileName,
    total: st.total, approving: st.approving, kept: st.rules.length,
    sentence: `Loaded ${st.loadedAt.slice(0, 16).replace('T', ' ')} UTC from ${st.fileName}: ${st.total} rule${st.total === 1 ? '' : 's'} in the file, ${st.approving} with an approve or decline action${st.rules.length < st.approving ? ` (the first ${st.rules.length} kept)` : ''}.`,
    why: WHY_A_FILE, how: HOW_TO_EXPORT,
    rules: st.rules.map((r) => ({ name: r.name, state: r.state, owner: personWords(st.names[r.owner] ?? '', r.owner || 'unknown'), actor: actorWords(r, st, undefined), updated: r.updated ? new Date(r.updated).toISOString() : '' })),
  };
}

/** Admin: keep the rules the page cut out of Automation's export file. Replaces any earlier load. */
export async function loadRules(deps: Deps, v: { accountId?: string; isAdmin: () => Promise<boolean> }, input: RulesInput) {
  if (!(await v.isAdmin().catch(() => false))) return ADMIN_ONLY_RULES;
  const a = acceptRules(input);
  if (!a.ok) return a;
  const ledger = await deps.store.get<{ keys: string[] }>(K.ledger);
  const rows = await loadRows(deps, ledger?.keys).catch(() => [] as StoredRow[]);
  const known = namesFromRows(rows);
  const names: Record<string, string> = {};
  const ids = [...new Set(a.rules.flatMap((r) => [r.owner, r.actor]).filter(Boolean))].slice(0, 40);
  for (const id of ids) {
    const n = await displayNameOf(deps, id, known).catch(() => '');
    if (n) names[id] = n;
  }
  const by = v.accountId && ACCOUNT_ID.test(v.accountId) ? v.accountId : 'unknown';
  let st: RulesState = {
    loadedAt: new Date(deps.now()).toISOString(), loadedBy: by, loadedByName: await displayNameOf(deps, v.accountId, known).catch(() => ''),
    fileName: a.fileName, total: a.total, approving: a.approving, rules: a.rules, names, projects: {},
  };
  try { await deps.store.set(K.rules, st); } catch (e) {
    deps.log('rules: storage refused the rule list', { kept: a.rules.length, name: (e as { name?: string })?.name ?? 'unknown' });
    return { ok: false as const, sentence: `Nothing was loaded: the app's storage did not take the ${a.rules.length} rules.`, action: 'Try again in a minute. The rules loaded before, if any, are unchanged.' };
  }
  st = await ensureProjects(deps, st, [...new Set((ledger?.keys ?? []).map((k) => k.split('-')[0]!))]);
  deps.log('rules: loaded', { total: a.total, approving: a.approving, kept: a.rules.length, dropped: a.dropped });
  const s = summaryOf(st);
  return { ok: true as const, rules: s, sentence: `${s.sentence}${a.dropped ? ` ${a.dropped} entr${a.dropped === 1 ? 'y was' : 'ies were'} left out (no name, no id, a repeat, or over the limit of ${MAX_RULES}).` : ''} Ghost rows now list the rules that could have approved as the credited account: candidates, not proof.`, action: a.rules.length ? '' : 'No rule in this file has an approve or decline action, so no row will list a candidate.' };
}

export async function clearRules(deps: Deps, v: { isAdmin: () => Promise<boolean> }) {
  if (!(await v.isAdmin().catch(() => false))) return ADMIN_ONLY_RULES;
  await deps.store.del(K.rules);
  return { ok: true as const, rules: summaryOf(undefined), sentence: 'The loaded Automation rules were removed from the app. Rows say “Not measured” for the rule again. Frozen populations keep what they recorded.', action: '' };
}

// ---- matching ----

export interface RuleCandidate {
  name: string; uuid: string; state: SlimRule['state'];
  owner: string; ownerAccountId: string;
  actor: string; actorIsCredited: boolean;
  /** ISO, '' when the file has no date. */
  lastEdited: string; created: string;
  /** true = the rule was edited after this approval, so the file may not show the rule as it ran. null = not known. */
  editedAfter: boolean | null;
  scope: string; actions: string; trigger: string;
}

export type RuleStatus = 'not_loaded' | 'project_unknown' | 'none' | 'some';
export interface RuleFinding {
  status: RuleStatus;
  /** A short line for the list row. */
  line: string;
  heading: string; sentence: string; action: string;
  candidates: RuleCandidate[];
  more: number;
  file: { fileName: string; loadedAt: string; loadedBy: string; total: number; approving: number } | null;
}

function actorWords(r: SlimRule, st: RulesState, creditedId: string | undefined): string {
  if (r.actorType === 'ACCOUNT_ID' && r.actor) {
    const who = personWords(st.names[r.actor] ?? '', r.actor);
    return creditedId && r.actor === creditedId ? `runs as ${who}: the account Jira credits` : `runs as ${who}`;
  }
  if (r.actorType === 'ACCOUNT_ID') return 'runs as one fixed account, which the app could not read from the file';
  return `actor setting “${r.actorType}”: not one fixed account, so the rule can act as different people`;
}

const scopeWords = (r: SlimRule, pid: string, project: string): string =>
  r.scope.includes(pid) ? (r.scope.length > 1 ? `${project} and ${r.scope.length - 1} more scope${r.scope.length === 2 ? '' : 's'}` : `${project} only`)
    : r.scope.includes('*') ? 'the whole site' : 'a scope the app could not read';

export interface RuleQuestion { key: string; verdict: string; creditedAccountId?: string; creditedName?: string; completedAt?: string }

const utcMinute = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`;

/** The audit-log pointer: the one place that does name the rule, which a person can open and the app cannot. */
export function auditPointer(q: RuleQuestion): string {
  const t = Date.parse(q.completedAt ?? '');
  return `Automation's audit log names the rule that ran: ${HOW_TO_EXPORT.split(' → More actions')[0]} → Audit log${Number.isFinite(t) ? `, the entries for ${q.key} around ${utcMinute(new Date(t).toISOString())}` : `, the entries for ${q.key}`}. Apps cannot read that log.`;
}

/** The rules of the loaded file that could have made this row's approval. Pure: storage is read by the caller. */
export function candidatesFor(q: RuleQuestion, st: RulesState | undefined): RuleFinding | null {
  if (!hasRuleQuestion(q.verdict)) return null;
  const project = q.key.split('-')[0]!;
  const who = q.creditedName || 'the credited account';
  const heading = `Rules that can approve as ${who} in ${project}: candidates, not proof`;
  if (!st) {
    return { status: 'not_loaded', line: 'Rule: not measured', heading, sentence: `Which rule: Not measured. ${WHY_A_FILE}`, action: `${NOT_LOADED_ACTION} ${auditPointer(q)}`, candidates: [], more: 0, file: null };
  }
  const file = { fileName: st.fileName, loadedAt: st.loadedAt, loadedBy: personWords(st.loadedByName, st.loadedBy), total: st.total, approving: st.approving };
  const fileWords = `the loaded file (${st.fileName}, loaded ${utcMinute(st.loadedAt)}: ${st.total} rule${st.total === 1 ? '' : 's'}, ${st.approving} with an approve or decline action)`;
  const pid = st.projects[project];
  if (!pid) {
    return { status: 'project_unknown', line: 'Rule: not measured', heading, sentence: `Which rule: Not measured. Rules are scoped by project id, and the app has not read the id of project ${project} from Jira yet.`, action: `Open this change again in a minute; the app reads the id when a change of ${project} is opened. ${auditPointer(q)}`, candidates: [], more: 0, file };
  }
  const at = Date.parse(q.completedAt ?? '');
  const known = Number.isFinite(at);
  let tooNew = 0;
  const hits = st.rules.filter((r) => {
    if (!(r.scope.includes(pid) || r.scope.includes('*') || r.scope.includes('?'))) return false;
    if (r.actorType === 'ACCOUNT_ID' && r.actor && r.actor !== q.creditedAccountId) return false;
    if (known && r.created && r.created > at) { tooNew += 1; return false; }
    return true;
  }).sort((a, b) => Number(b.state === 'ENABLED') - Number(a.state === 'ENABLED') || Number(b.actor === q.creditedAccountId) - Number(a.actor === q.creditedAccountId) || a.name.localeCompare(b.name, 'en'));
  const candidates: RuleCandidate[] = hits.slice(0, MAX_SHOWN).map((r) => ({
    name: r.name, uuid: r.uuid, state: r.state,
    owner: r.owner ? personWords(st.names[r.owner] ?? '', r.owner) : 'not in the file', ownerAccountId: r.owner,
    actor: actorWords(r, st, q.creditedAccountId), actorIsCredited: !!r.actor && r.actor === q.creditedAccountId,
    lastEdited: r.updated ? new Date(r.updated).toISOString() : '', created: r.created ? new Date(r.created).toISOString() : '',
    editedAfter: known && r.updated ? r.updated > at : null,
    scope: scopeWords(r, pid, project), actions: r.actions.join(' / '), trigger: r.trigger,
  }));
  const newer = tooNew ? ` ${tooNew} more ${tooNew === 1 ? 'was' : 'were'} created after this approval and ${tooNew === 1 ? 'is' : 'are'} left out.` : '';
  if (!hits.length) {
    return { status: 'none', line: 'Rule: none in the loaded file', heading,
      sentence: `No rule in ${fileWords} can approve as ${who} in ${project}.${newer} The rule that did may have been deleted or changed before the file was exported.`,
      action: auditPointer(q), candidates: [], more: 0, file };
  }
  const n = hits.length;
  return { status: 'some', line: n === 1 ? `Rule (candidate): ${hits[0]!.name}` : `Rule: ${n} candidates`, heading,
    sentence: `${n} rule${n === 1 ? '' : 's'} in ${fileWords} can approve as ${who} in ${project}.${newer} ${n === 1 ? 'It is a candidate' : 'They are candidates'}, not proof: the file is a copy from the day it was exported, and Jira's History does not say which rule ran.`,
    action: auditPointer(q), candidates, more: Math.max(0, n - candidates.length), file };
}

export const questionOf = (r: Pick<StoredRow, 'key' | 'verdict' | 'credited' | 'completedAt'>): RuleQuestion => ({
  key: r.key, verdict: r.verdict,
  ...(r.credited?.accountId ? { creditedAccountId: r.credited.accountId } : {}),
  ...(r.credited?.displayName ? { creditedName: r.credited.displayName } : {}),
  ...(r.completedAt ? { completedAt: r.completedAt } : {}),
});

// ---- CSV cells (not fingerprinted) ----

export interface RuleCells { ruleCandidates: string; ruleOwners: string; ruleActors: string; ruleLastEdited: string }
export const NOT_MEASURED_RULE = 'Not measured';

/** Four cells for the exported file. '' on rows that have no "which rule?" question. Candidates are joined by " | " in
 *  the same order in every cell. */
export function ruleCells(f: RuleFinding | null): RuleCells {
  if (!f) return { ruleCandidates: '', ruleOwners: '', ruleActors: '', ruleLastEdited: '' };
  if (f.status === 'not_loaded') return { ruleCandidates: `${NOT_MEASURED_RULE}: no Automation rules file was loaded`, ruleOwners: NOT_MEASURED_RULE, ruleActors: NOT_MEASURED_RULE, ruleLastEdited: NOT_MEASURED_RULE };
  if (f.status === 'project_unknown') return { ruleCandidates: `${NOT_MEASURED_RULE}: the project id was not read`, ruleOwners: NOT_MEASURED_RULE, ruleActors: NOT_MEASURED_RULE, ruleLastEdited: NOT_MEASURED_RULE };
  if (f.status === 'none') return { ruleCandidates: 'none in the loaded file', ruleOwners: '', ruleActors: '', ruleLastEdited: '' };
  const j = (g: (c: RuleCandidate) => string) => f.candidates.map(g).join(' | ') + (f.more ? ` | and ${f.more} more` : '');
  return {
    ruleCandidates: j((c) => `${c.name}${c.state === 'ENABLED' ? '' : ` (${c.state === 'DISABLED' ? 'disabled' : 'state unknown'} in the file)`}`),
    ruleOwners: j((c) => c.owner), ruleActors: j((c) => c.actor),
    ruleLastEdited: j((c) => (c.lastEdited ? `${c.lastEdited}${c.editedAfter ? ' (after this approval)' : ''}` : NOT_MEASURED_RULE)),
  };
}

/** The line of a frozen file's header that says where the rule columns came from. */
export function rulesFileWords(file: RuleFinding['file'] | undefined | null): string {
  return file
    ? `from Automation's export file ${file.fileName}, loaded ${file.loadedAt} by ${file.loadedBy}: ${file.total} rules, ${file.approving} with an approve or decline action`
    : 'no Automation rules file was loaded when this population was frozen';
}
