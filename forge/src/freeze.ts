// D7 (build-r1 P0 4): "Freeze this population", the read-only frozen view and its export. Who may do it: the same people
// who may open the page (a Jira admin, or an account on the viewer list, e.g. the auditor as a Guest). A freeze copies the
// rows of the last scan that fall in the chosen period and belong to a project on the app's allow-list, with the JQL,
// the request types in plain words, the count, the scan time and the fingerprint. It is never changed afterwards, and
// never deleted automatically (D8, P0 6): when a site holds MAX_FREEZES, the next freeze is refused with a sentence.
// Export is of a frozen population only, never of the live rows.
import type { Deps } from './ports.ts';
import { APP_BUILD } from './ports.ts';
import { K } from './keys.ts';
import { catchUp, getConfig, loadRows, readCheck, unreadWords, type CatchUp, type Health, type ScanConfig, type StoredRow } from './scan.ts';
import { access, NOT_ALLOWED, pageData, toPageRow, type Viewer } from './page.ts';
import { answersFor, type PublicAnswer } from './loop.ts';
import { DISPOSITIONS, dispositionsFor, type PublicDisposition } from './disposition.ts';
import { displayNameOf, namesFromRows, personWords } from './people.ts';
import type { Catalog } from './settings.ts';
import {
  chunkRows, MAX_FREEZES, FINGERPRINT_METHOD, FP_VERSION, has13Columns, completenessWords, periodClosedAt, hasHeaderLine, COLUMN_NOTES, RULE_COLUMNS_NOTE, PERIOD_BASIS_WORDS, allowedProjects, compareKeys, coverage, diffRows, filterPeriod,
  fingerprint, fpHeaderOf, headerLine, rowsReadWords, JQL_NOTE, WORKED_EXAMPLE_TEXT, listFreezes, loadFrozenRows, parsePeriod, periodDateOf, populationWords, projectOf, reproducibleJql, toCsv,
  type FreezeMeta, type FrozenRow, type Period,
} from './period.ts';
import { discoverFields } from './fields.ts';
import { ensureProjects, getRulesState, hasRuleQuestion, ruleCells, rulesFileWords, type RulesState } from './rules.ts';

const ANSWER_WORDS: Record<PublicAnswer['status'], string> = { ratified: 'confirmed (self-attested)', disputed: 'disputed', rule: 'rule' };

export function frozenRowOf(r: StoredRow, answer: PublicAnswer | null, disposition: PublicDisposition | null = null, rules: RulesState | undefined = undefined): FrozenRow {
  const p = toPageRow(r, answer, disposition, rules);
  const pd = periodDateOf(r);
  return {
    key: r.key, verdict: r.verdict, credited: p.credited, recordedVote: p.recordedVote, completedDate: r.completedAt ?? '',
    requestType: p.requestType, created: r.createdAt ?? '', periodBasis: pd.basis, sentence: r.sentence,
    answer: answer ? ANSWER_WORDS[answer.status] : '', exceptionKey: answer?.exceptionKey ?? '',
    // D9 (P0 10 + P0 9): identity and disposition, fingerprinted; names and the self-attested "how" for reading.
    creditedAccountId: p.creditedAccountId, approverDecisions: p.approverDecisions, transitionId: p.transitionId, stepId: p.stepId,
    disposition: disposition ? DISPOSITIONS[disposition.value].csv : '', dispositionReason: disposition?.reason ?? '',
    dispositionByAccountId: disposition?.byAccountId ?? '', dispositionAt: disposition?.at ?? '',
    dispositionBy: disposition ? `${disposition.by}${disposition.byIsCredited ? ' (also the person Jira credits)' : ''}`.trim() : '',
    approverNames: p.approverNames,
    howApproved: answer?.how ? `${answer.how.label}${answer.how.text ? `: ${answer.how.text}` : ''}` : '',
    // D15: the rule candidates as they stood at the freeze (not fingerprinted).
    ...ruleCells(p.rules),
  };
}

async function currentPopulation(deps: Deps, p: Period | null) {
  const ledger = await deps.store.get<{ scanId: string; at: string; keys: string[] }>(K.ledger);
  const cfg = await getConfig(deps);
  const all = await loadRows(deps, ledger?.keys);
  const projects = allowedProjects(cfg, ledger?.keys ?? []);
  const inPeriod = filterPeriod(all, p);
  const allowed = inPeriod.rows.filter((r) => projects.includes(projectOf(r.key)));
  const answers = await answersFor(deps, allowed);
  const disps = await dispositionsFor(deps, allowed);
  // D15: the loaded Automation rules, with the project ids of the rows that ask "which rule?".
  let ruleState = await getRulesState(deps);
  if (ruleState) ruleState = await ensureProjects(deps, ruleState, allowed.filter((r) => hasRuleQuestion(r.verdict)).map((r) => projectOf(r.key)));
  const rows = allowed.map((r) => frozenRowOf(r, answers.get(r.key) ?? null, disps.get(r.key) ?? null, ruleState)).sort((a, b) => compareKeys(a.key, b.key));
  return { ledger, cfg, all, rows, projects, ruleState, outsidePeriod: all.length - inPeriod.rows.length, undated: inPeriod.undated, withheldProjects: inPeriod.rows.length - allowed.length };
}

const utcMinute = (iso: string) => `${String(iso).slice(0, 16).replace('T', ' ')} UTC`;

/** D11: why a freeze was refused because the stored rows are behind Jira. One sentence and one action. */
export function staleRefusal(cu: Extract<CatchUp, { ok: false }>, last: NonNullable<Health['lastScan']>, maxIssues: number) {
  const action = 'A Jira admin presses "Scan now" on this page (the hourly re-check also catches up), then freeze again.';
  const scan = `the last scan (finished ${utcMinute(last.finishedAt)})`;
  const eg = cu.example ? `, for example ${cu.example}` : '';
  if (cu.reason === 'search_failed') return { ok: false, sentence: `Not frozen: Jira did not answer when the app checked for changes newer than ${scan}, so it cannot say this population is complete.`, action: 'Nothing was frozen. Try again in a minute.' };
  if (cu.reason === 'too_many') return { ok: false, sentence: `Scan now first: ${cu.more ? 'more than 100' : cu.newer} changes were created or updated after ${scan}${eg}. A freeze now would miss them or hold their old rows, so nothing was frozen.`, action };
  if (cu.reason === 'population_full') return { ok: false, sentence: `Scan now first: ${cu.newer} change${cu.newer === 1 ? ' is' : 's are'} newer than ${scan}${eg}, and the population already holds the ${maxIssues} changes one scan keeps. Nothing was frozen.`, action };
  return { ok: false, sentence: `Scan now first: ${cu.newer} change${cu.newer === 1 ? ' was' : 's were'} created or updated after ${scan}${eg}, and the app could not re-read ${cu.newer === 1 ? 'it' : 'them'} just now. Nothing was frozen.`, action };
}

export async function freezePopulation(deps: Deps, v: Viewer, input: unknown) {
  const acc = await access(deps, v);
  if (!acc.allowed) return NOT_ALLOWED;
  const pp = parsePeriod((input as { period?: unknown } | null)?.period ?? null);
  if (!pp.ok) return { ok: false, sentence: pp.sentence };
  const health = await deps.store.get<Health>(K.health);
  const last = health?.lastScan;
  if (!(await deps.store.get(K.ledger)) || !last) return { ok: false, sentence: 'There is no finished scan to freeze yet.', action: 'A Jira admin can press Scan now, or wait for the hourly re-check.' };
  const existing = await listFreezes(deps);
  if (existing.length >= MAX_FREEZES) {
    return { ok: false, sentence: `Not frozen: this site already keeps ${MAX_FREEZES} frozen populations, the most it holds. Frozen populations are never deleted automatically, so none was removed to make room.`, action: 'Open or download the frozen population you need from the list; each one stays exactly as it was frozen.' };
  }
  // D11: the rows must not be older than Jira. Changes updated after the last scan are re-read first (a few), or the
  // freeze is refused with "Scan now first" (many, or Jira did not answer): "complete" is never said over a stale scan.
  const scanIssueTypes = last.issueTypeIds ?? (/issuetype in \(([^)]*)\)/.exec(last.jql)?.[1] ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  const cu = await catchUp(deps, last, scanIssueTypes, pp.period?.endMs);
  if (!cu.ok) return staleRefusal(cu, last, (await getConfig(deps)).maxIssues);
  const cur = await currentPopulation(deps, pp.period);
  if (!cur.ledger) return { ok: false, sentence: 'There is no finished scan to freeze yet.', action: 'A Jira admin can press Scan now, or wait for the hourly re-check.' };
  // D16 (r4 P0 7): the rows are checked against the scan's own list before anything is frozen. A change the last scan
  // could not read has no row, or the row an earlier scan left; the app cannot tell which period it belongs to, so the
  // freeze is refused for every period until it is read. What was counted goes into the hashed header line (v5).
  const rc = readCheck(cur.ledger.keys, cur.all, last.startedAt);
  if (rc.unread.length) {
    deps.log('freeze: refused, unread changes', { total: rc.total, unread: rc.unread.length });
    return { ok: false, sentence: unreadWords({ total: rc.total, n: rc.unread.length, keys: rc.unread }, cur.all).freeze, action: 'A Jira admin presses "Scan now" on this page (the hourly re-check also retries), then freeze again.' };
  }
  const catalog = await deps.store.get<Catalog>(K.catalog);
  // D8 (P0 7/8): the request types by id and name, a JQL an auditor can re-run, and whether this period is complete.
  const names = new Map((catalog?.requestTypes ?? []).map((r) => [r.id, r.name]));
  // The ids the scan actually filtered on (none when an old issue-type override was used).
  const rtIds = last.requestTypeIds ?? [];
  const rtNames = rtIds.map((id) => names.get(id)).filter((x): x is string => !!x);
  const issueTypeIds = scanIssueTypes;
  const fields = await discoverFields(deps);
  const cov = coverage(last, pp.period);
  const fresh = cu.reread.length
    ? `${cu.reread.length} change${cu.reread.length === 1 ? '' : 's'} created or updated after the last scan ${cu.reread.length === 1 ? 'was' : 'were'} re-read at the freeze (${cu.reread.slice(0, 5).join(', ')}${cu.reread.length > 5 ? ` and ${cu.reread.length - 5} more` : ''}).`
    : 'Checked at the freeze: no change was created or updated after the last scan.';
  const at = new Date(deps.now()).toISOString();
  const id = `f${deps.now()}`;
  const parts = chunkRows(cur.rows);
  const chunks = parts.length;
  const meta: FreezeMeta = {
    id, frozenAt: at, frozenBy: v.accountId ?? 'unknown', build: APP_BUILD,
    // D9 (P0 10): the name beside the account id, from the records the app already read or one work-item search.
    frozenByName: await displayNameOf(deps, v.accountId, namesFromRows(cur.all)),
    period: pp.period ? { from: pp.period.from, to: pp.period.to, label: pp.period.label } : null,
    basis: PERIOD_BASIS_WORDS,
    jql: reproducibleJql({ issueTypeIds, requestTypeNames: rtIds.length && rtNames.length === rtIds.length ? rtNames : [], ...(fields.requestType ? { requestTypeField: fields.requestType } : {}), period: pp.period }),
    population: populationWords(cur.cfg, catalog, last),
    scanId: last.id, scanStartedAt: last.startedAt, scanFinishedAt: last.finishedAt,
    count: cur.rows.length, truncated: !!last.truncated, maxIssues: last.maxIssues ?? cur.cfg.maxIssues,
    outsidePeriod: cur.outsidePeriod, undated: cur.undated, withheldProjects: cur.withheldProjects,
    projects: [...new Set(cur.rows.map((r) => projectOf(r.key)))].sort(),
    fingerprint: '', method: FINGERPRINT_METHOD, chunks,
    fpVersion: FP_VERSION, scanJql: last.jql, requestTypeIds: rtIds, requestTypeNames: rtNames,
    complete: cov.complete, coverage: `${cov.sentence} ${fresh}`, ...(cov.readFrom ? { readFrom: cov.readFrom } : {}),
    // D13 (r4 P0 6): in the v4 header line. A quarter frozen before its last day is over is "complete as of" the freeze, not finished.
    periodClosed: periodClosedAt(pp.period, at),
    // D16 (r4 P0 7): in the v5 header line.
    rowsRead: { read: rc.read, total: rc.total },
    // D15: where the (not fingerprinted) rule columns of this freeze came from.
    rulesFile: rulesFileWords(cur.ruleState ? { fileName: cur.ruleState.fileName, loadedAt: cur.ruleState.loadedAt, loadedBy: personWords(cur.ruleState.loadedByName, cur.ruleState.loadedBy), total: cur.ruleState.total, approving: cur.ruleState.approving } : null),
  };
  // Said once, as of the freeze: never a bare "Complete" over an open period (the JSON export carries this text too).
  const cw = completenessWords(meta);
  meta.coverage = cw.text;
  meta.headerLine = headerLine(fpHeaderOf(meta));
  meta.fingerprint = fingerprint(cur.rows, fpHeaderOf(meta));
  // D11: a write the storage refuses is said in a sentence, and a half-written freeze leaves nothing behind.
  try {
    for (let i = 0; i < chunks; i++) await deps.store.set(K.freezeChunk(id, i), parts[i]);
    // D8 (P0 6): nothing is evicted; the cap is enforced above by refusing.
    await deps.store.set(K.freezeIndex, { freezes: [meta, ...existing] });
  } catch (e) {
    deps.log('freeze: storage refused the frozen rows', { count: meta.count, chunks, name: (e as { name?: string })?.name ?? 'unknown' });
    for (let i = 0; i < chunks; i++) await deps.store.del(K.freezeChunk(id, i)).catch(() => undefined);
    return { ok: false, sentence: `Not frozen: the app's storage did not take the ${meta.count} frozen rows${meta.period ? ` of ${meta.period.label}` : ''}. Nothing was kept, and no earlier frozen population was touched.`, action: 'Try again in a minute. If it repeats, freeze a shorter period, for example one quarter.' };
  }
  deps.log('freeze: stored', { id, count: meta.count, period: meta.period?.label ?? 'all' });
  return { ok: true, freeze: meta, sentence: `Frozen: ${meta.count} change${meta.count === 1 ? '' : 's'}${meta.period ? ` in ${meta.period.label}` : ''}${meta.complete ? '' : ' (incomplete: see the frozen view)'}. ${meta.complete ? `${cw.status}. ` : ''}Fingerprint ${meta.fingerprint.slice(0, 12)}…${cu.reread.length ? ` ${cu.reread.length} change${cu.reread.length === 1 ? '' : 's'} updated since the last scan ${cu.reread.length === 1 ? 'was' : 'were'} re-read first.` : ''}` };
}

function periodFromMeta(m: FreezeMeta): Period | null {
  const r = m.period ? parsePeriod({ from: m.period.from, to: m.period.to }) : { ok: true as const, period: null };
  return r.ok && r.period ? { ...r.period, label: m.period!.label } : null;
}

/** The frozen view: the stored rows (read-only), plus what changed since on the latest scan for the same period. */
export async function getFreeze(deps: Deps, v: Viewer, id: unknown) {
  const acc = await access(deps, v);
  if (!acc.allowed) return NOT_ALLOWED;
  const meta = (await listFreezes(deps)).find((m) => m.id === String(id ?? ''));
  if (!meta) return { ok: false, sentence: 'That frozen population was not found.', action: 'Open one from the list of frozen populations.' };
  const rows = await loadFrozenRows(deps, meta);
  const cur = await currentPopulation(deps, periodFromMeta(meta));
  const diff = diffRows(rows, cur.rows, 50, has13Columns(meta.fpVersion));
  return { ok: true, freeze: meta, rows, completeness: completenessWords(meta), sinceFreeze: { scanId: (await deps.store.get<Health>(K.health))?.lastScan?.id ?? null, ...diff },
    ...(hasHeaderLine(meta.fpVersion) ? { example: WORKED_EXAMPLE_TEXT(meta.fpVersion), jqlNote: JQL_NOTE } : {}),
    ...(has13Columns(meta.fpVersion) ? { columnNotes: [...COLUMN_NOTES, RULE_COLUMNS_NOTE], rowsRead: rowsReadWords(meta) } : {}) };
}

/** Summary line for the page: the newest freeze and how many of its rows differ on the latest scan. */
export async function latestFreezeSummary(deps: Deps) {
  const metas = await listFreezes(deps);
  const m = metas[0];
  if (!m) return { freezes: [], latest: null, kept: 0, max: MAX_FREEZES };
  const rows = await loadFrozenRows(deps, m);
  const cur = await currentPopulation(deps, periodFromMeta(m));
  const diff = diffRows(rows, cur.rows, 20, has13Columns(m.fpVersion));
  return { freezes: metas.map((x) => ({ id: x.id, frozenAt: x.frozenAt, period: x.period, count: x.count, fingerprint: x.fingerprint })), latest: { id: m.id, period: m.period, count: m.count, fingerprint: m.fingerprint, frozenAt: m.frozenAt, complete: m.fpVersion ? !!m.complete : null, periodClosed: periodClosedAt(m.period, m.frozenAt), ...diff }, kept: metas.length, max: MAX_FREEZES };
}

/** CSV or JSON of a frozen population. Only frozen data; only projects still on the allow-list. */
export async function exportFreeze(deps: Deps, v: Viewer, input: unknown) {
  const acc = await access(deps, v);
  if (!acc.allowed) return NOT_ALLOWED;
  const o = (input ?? {}) as { id?: unknown; format?: unknown };
  if (o.id === undefined || o.id === null || o.id === '') return { ok: false, sentence: 'Only a frozen population can be downloaded.', action: 'Press "Freeze this population" first, then download it.' };
  const meta = (await listFreezes(deps)).find((m) => m.id === String(o.id));
  if (!meta) return { ok: false, sentence: 'That frozen population was not found.', action: 'Open one from the list of frozen populations.' };
  const cfg = await getConfig(deps);
  const ledger = await deps.store.get<{ keys: string[] }>(K.ledger);
  const projects = cfg.mcpProjects ?? (ledger ? allowedProjects(cfg, ledger.keys) : meta.projects);
  const all = await loadFrozenRows(deps, meta);
  const rows = all.filter((r) => projects.includes(projectOf(r.key)));
  const withheld = all.length - rows.length;
  const base = `ghost-approval_${meta.period ? meta.period.label.replace(/[^A-Za-z0-9]+/g, '-') : 'all-dates'}_${meta.fingerprint.slice(0, 12)}`;
  deps.log('freeze: export', { id: meta.id, format: o.format === 'json' ? 'json' : 'csv', rows: rows.length, withheld });
  if (o.format === 'json') {
    // D16 (D14 todo #2): the same completeness words as the CSV and the frozen view, also for a freeze made before
    // 0.13.0-d13, whose stored sentence starts with a bare "Complete:". Only the copy in the file is worded; the stored
    // freeze is not touched, and the sentence is not in the fingerprint.
    const said = hasHeaderLine(meta.fpVersion) ? { ...meta, coverage: completenessWords(meta).text } : meta;
    return { ok: true, filename: `${base}.json`, mime: 'application/json', withheld,
      content: JSON.stringify({ freeze: said, withheld, rows }, null, 2) };
  }
  return { ok: true, filename: `${base}.csv`, mime: 'text/csv', withheld, content: toCsv(meta, rows, withheld) };
}

/** getPage: the page data plus the newest freeze and what changed since it (D7). */
export async function pageWithFreeze(deps: Deps, v: Viewer, payload?: { period?: unknown }) {
  const d = await pageData(deps, v, payload);
  if (!('rows' in d)) return d;
  return { ...d, frozen: await latestFreezeSummary(deps) };
}
