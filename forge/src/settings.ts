// Admin settings (global page → Settings tab, Jira admins only): scan period, which JSM request types are Change types,
// the standard-change list, the exception project, the viewer allow-list. Validation is pure (validateSettings) and
// tested without network; saveSettings adds the two live checks (catalogue, exception project) and stores the result.
import { getRulesState, summaryOf } from './rules.ts';
import type { Deps, HttpResult } from './ports.ts';
import { K } from './keys.ts';
import { ACCOUNT_ID } from './ids.ts';
import { getConfig, type ScanConfig } from './scan.ts';

export interface RequestTypeInfo {
  id: string; name: string; projectKey: string; serviceDeskId: string;
  issueTypeId: string; issueTypeName: string;
  /** The JSM ITSM change issue type ("[System] Change", or "Change" on sites whose template names it so): the default
   *  population when the admin has chosen nothing. */
  systemChange: boolean;
  /** Name reads like a change (change / deploy / release). With systemChange, this is the default population. */
  changeLike: boolean;
}
export interface Catalog { at: number; requestTypes: RequestTypeInfo[]; failure?: string }
export interface IssueTypeOption { id: string; name: string; subtask: boolean }

const HOUR = 3600_000;
export const SYSTEM_CHANGE = '[System] Change';
/** D11 (clean install on a fresh free site, 01.12): the IT service management template there names the change issue
 *  type "Change" (untranslatedName "Change" too), not "[System] Change". Both are the change issue type. */
export const CHANGE_ISSUE_TYPE = /^(\[System\] )?Change$/;
export const isChangeIssueType = (t: { name?: string; untranslated?: string } | undefined): boolean => !!t && (CHANGE_ISSUE_TYPE.test((t.untranslated ?? '').trim()) || CHANGE_ISSUE_TYPE.test((t.name ?? '').trim()));
/** D4 (Hana): default = change-like request types only, so laptop operations on "[System] Change" don't inflate the count. */
export const CHANGE_LIKE = /\b(change|changes|deploy\w*|release\w*)\b/i;
// A catalogue cached before D4 has no changeLike field: derive it from the name rather than reading undefined as false.
export const isDefaultChange = (r: Pick<RequestTypeInfo, 'systemChange' | 'changeLike' | 'name'>) => r.systemChange && (typeof r.changeLike === 'boolean' ? r.changeLike : CHANGE_LIKE.test(r.name));
export const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,9}$/;
export const NOTE_MAX = 1000;

async function call(deps: Deps, path: string): Promise<HttpResult> {
  let r = await deps.jira('GET', path);
  if (r.status === 429) { await deps.sleep(Math.min(Math.max(r.retryAfter ?? 2, 1), 5) * 1000); r = await deps.jira('GET', path); }
  return r;
}

/** Every JSM request type with its issue type. Cached 1 h; a failed read is never cached, and neither is an empty one
 *  (D11: a first visit before the service space existed cached "no request types" for an hour, so Settings stayed empty). */
export async function loadCatalog(deps: Deps, force = false): Promise<Catalog> {
  const cached = await deps.store.get<Catalog>(K.catalog);
  if (!force && cached && !cached.failure && cached.requestTypes.length > 0 && deps.now() - cached.at < HOUR && cached.requestTypes.every((r) => typeof r.changeLike === 'boolean')) return cached;
  const it = await call(deps, '/rest/api/3/issuetype');
  if (it.status !== 200 || !Array.isArray(it.body)) return { at: deps.now(), requestTypes: [], failure: "The app can't read the issue types, so the population of changes is unknown." };
  const types = new Map<string, { name: string; untranslated: string }>();
  for (const t of it.body) types.set(String(t?.id), { name: String(t?.name ?? ''), untranslated: String(t?.untranslatedName ?? t?.name ?? '') });
  const out: RequestTypeInfo[] = [];
  for (let start = 0, pages = 0; pages < 20; pages++) {
    const r = await call(deps, `/rest/servicedeskapi/servicedesk?start=${start}&limit=50`);
    if (r.status !== 200) return { at: deps.now(), requestTypes: [], failure: "The app can't list the service spaces, so the population of changes is unknown." };
    for (const sd of r.body?.values ?? []) {
      for (let s2 = 0, p2 = 0; p2 < 20; p2++) {
        const t = await call(deps, `/rest/servicedeskapi/servicedesk/${encodeURIComponent(String(sd.id))}/requesttype?start=${s2}&limit=100`);
        if (t.status !== 200) break;
        for (const rt of t.body?.values ?? []) {
          if (!rt?.id || !rt?.issueTypeId) continue;
          const ty = types.get(String(rt.issueTypeId));
          out.push({
            id: String(rt.id), name: String(rt.name ?? ''), projectKey: String(sd.projectKey ?? ''), serviceDeskId: String(sd.id),
            issueTypeId: String(rt.issueTypeId), issueTypeName: ty?.name ?? '', systemChange: isChangeIssueType(ty),
            changeLike: CHANGE_LIKE.test(String(rt.name ?? '')),
          });
        }
        if (t.body?.isLastPage !== false) break;
        s2 += 100;
      }
    }
    if (r.body?.isLastPage !== false) break;
    start += 50;
  }
  const cat: Catalog = { at: deps.now(), requestTypes: out };
  // D11: an empty list is never kept (and an empty one kept by an older build is dropped), so the next read asks Jira again.
  if (out.length > 0) await deps.store.set(K.catalog, cat);
  else if (cached) await deps.store.del(K.catalog);
  return cat;
}

/** The request types that make up the population: the admin's choice, else every change-like request type on the change
 *  issue type ("[System] Change" or "Change"). */
export function effectiveChangeTypes(cfg: Pick<ScanConfig, 'changeRequestTypes'>, catalog: RequestTypeInfo[]): RequestTypeInfo[] {
  const chosen = cfg.changeRequestTypes ?? [];
  return chosen.length ? catalog.filter((r) => chosen.includes(r.id)) : catalog.filter(isDefaultChange);
}

/** D11: the no-population sentence names what the app did find and the next step. It keeps its first words: a scan
 *  state stored by an older build is recognised by them (scan.ts setupOf). */
export function noChangeTypesSentence(catalog: RequestTypeInfo[]): string {
  const head = 'No request type on this site reads like a change';
  const q = (s: string) => `"${s}"`;
  if (catalog.length === 0) return `${head}: the app found no request types at all. Create a service space from the IT service management template, then press Scan again.`;
  const on = catalog.filter((r) => r.systemChange);
  if (on.length === 0) {
    return `${head}: ${catalog.length} request type${catalog.length === 1 ? '' : 's'} found, none on an issue type named "Change" or "[System] Change". Tick the request types that are changes in Settings.`;
  }
  const types = [...new Set(on.map((r) => r.issueTypeName || 'Change'))].map(q).join(' and ');
  const names = on.slice(0, 3).map((r) => q(r.name)).join(', ') + (on.length > 3 ? ` and ${on.length - 3} more` : '');
  return `${head} (change, deploy, release). ${on.length} request type${on.length === 1 ? '' : 's'} on issue type ${types}: ${names}. Tick ${on.length === 1 ? 'it' : 'them'} in Settings if ${on.length === 1 ? 'it is a change' : 'they are changes'}.`;
}

export interface SettingsInput {
  periodDays?: unknown;
  changeRequestTypes?: unknown;
  standardRequestTypes?: unknown;
  exceptionProjectKey?: unknown;
  exceptionIssueTypeId?: unknown;
  viewers?: unknown;
  /** D9 (P0 9): accounts that may record a disposition besides Jira admins. */
  changeManagers?: unknown;
}
export interface SettingsValue {
  periodDays: number | null;
  changeRequestTypes: string[];
  standardRequestTypes: string[];
  exception: ScanConfig['exception'] | null;
  viewers: string[];
  changeManagers: string[];
}
export type FieldError = { field: keyof SettingsInput; sentence: string };
export type Validated = { ok: true; value: SettingsValue } | { ok: false; errors: FieldError[] };

const strList = (v: unknown): string[] | null => (v === undefined || v === null ? [] : Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : null);

/**
 * Pure. `exceptionTypes`: the creatable issue types of the chosen exception project (undefined = no project chosen,
 * null = project not found or the app can't create there).
 */
export function validateSettings(input: SettingsInput, catalog: RequestTypeInfo[], exceptionTypes?: IssueTypeOption[] | null): Validated {
  const errors: FieldError[] = [];
  // Period
  let periodDays: number | null = null;
  const p = input.periodDays;
  if (!(p === undefined || p === null || p === '')) {
    const n = typeof p === 'number' ? p : /^\s*\d+\s*$/.test(String(p)) ? Number(p) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > 3650) errors.push({ field: 'periodDays', sentence: 'The period must be a whole number of days between 1 and 3650, or empty for all time.' });
    else periodDays = n;
  }
  // Change request types (ids from the catalogue)
  const ids = new Set(catalog.map((r) => r.id));
  const chosen = strList(input.changeRequestTypes);
  let changeRequestTypes: string[] = [];
  if (chosen === null) errors.push({ field: 'changeRequestTypes', sentence: 'Choose Change request types from the list.' });
  else {
    const bad = chosen.filter((x) => !ids.has(x));
    if (bad.length) errors.push({ field: 'changeRequestTypes', sentence: `${bad.length} chosen request type${bad.length === 1 ? ' is' : 's are'} no longer on this site. Reload Settings and choose again.` });
    changeRequestTypes = [...new Set(chosen.filter((x) => ids.has(x)))].slice(0, 500);
  }
  const effective = effectiveChangeTypes({ changeRequestTypes }, catalog);
  if (errors.every((e) => e.field !== 'changeRequestTypes') && effective.length === 0) {
    errors.push({ field: 'changeRequestTypes', sentence: noChangeTypesSentence(catalog) });
  }
  // Standard-change list: request type ids from the catalogue, or exact request type names
  const std = strList(input.standardRequestTypes);
  let standardRequestTypes: string[] = [];
  if (std === null) errors.push({ field: 'standardRequestTypes', sentence: 'Choose standard-change request types from the list.' });
  else {
    const effIds = new Set(effective.map((r) => r.id));
    const effNames = new Set(effective.map((r) => r.name));
    const off = std.filter((x) => !(effIds.has(x) || effNames.has(x)));
    if (off.length) {
      const named = off.map((x) => catalog.find((r) => r.id === x)?.name ?? x).slice(0, 3).join('", "');
      errors.push({ field: 'standardRequestTypes', sentence: `"${named}" ${off.length === 1 ? 'is' : 'are'} not among the Change request types, so marking ${off.length === 1 ? 'it' : 'them'} standard would have no effect.` });
    }
    if (std.some((x) => x.length > 255)) errors.push({ field: 'standardRequestTypes', sentence: 'A request type name is longer than 255 characters.' });
    standardRequestTypes = [...new Set(std)].slice(0, 200);
  }
  // Exception project
  let exception: SettingsValue['exception'] = null;
  const pk = String(input.exceptionProjectKey ?? '').trim().toUpperCase();
  if (pk) {
    if (!PROJECT_KEY.test(pk)) errors.push({ field: 'exceptionProjectKey', sentence: 'A project key is 2–10 capital letters or digits and starts with a letter, for example EXC.' });
    else if (exceptionTypes === null || exceptionTypes === undefined) errors.push({ field: 'exceptionProjectKey', sentence: `Project ${pk} was not found, or the app can't create work items in it.` });
    else {
      const creatable = exceptionTypes.filter((t) => !t.subtask);
      const want = String(input.exceptionIssueTypeId ?? '').trim();
      const pick = want ? creatable.find((t) => t.id === want) : (creatable.find((t) => t.name === 'Task') ?? creatable[0]);
      if (!pick) errors.push({ field: 'exceptionIssueTypeId', sentence: want ? `That work type can't be created in ${pk}. Choose another one.` : `The app can't create any work type in ${pk}.` });
      else exception = { projectKey: pk, issueTypeId: pick.id, issueTypeName: pick.name };
    }
  }
  // Viewers
  const v = strList(input.viewers);
  let viewers: string[] = [];
  if (v === null) errors.push({ field: 'viewers', sentence: 'The viewer list must be a list of Atlassian account ids.' });
  else {
    const bad = v.filter((x) => !ACCOUNT_ID.test(x));
    if (bad.length) errors.push({ field: 'viewers', sentence: `${bad.length} entr${bad.length === 1 ? 'y is' : 'ies are'} not an Atlassian account id. An id looks like 712020:0e31ef96-…; copy it from the person's profile URL.` });
    viewers = [...new Set(v.filter((x) => ACCOUNT_ID.test(x)))];
    if (viewers.length > 200) errors.push({ field: 'viewers', sentence: 'The viewer list holds at most 200 accounts.' });
  }
  // Change managers (D9): the same shape as the viewer list
  const cm = strList(input.changeManagers);
  let changeManagers: string[] = [];
  if (cm === null) errors.push({ field: 'changeManagers', sentence: 'The change-manager list must be a list of Atlassian account ids.' });
  else {
    const bad = cm.filter((x) => !ACCOUNT_ID.test(x));
    if (bad.length) errors.push({ field: 'changeManagers', sentence: `${bad.length} entr${bad.length === 1 ? 'y is' : 'ies are'} not an Atlassian account id. An id looks like 712020:0e31ef96-…; copy it from the person's profile URL.` });
    changeManagers = [...new Set(cm.filter((x) => ACCOUNT_ID.test(x)))];
    if (changeManagers.length > 50) errors.push({ field: 'changeManagers', sentence: 'The change-manager list holds at most 50 accounts.' });
  }
  return errors.length ? { ok: false, errors } : { ok: true, value: { periodDays, changeRequestTypes, standardRequestTypes, exception, viewers, changeManagers } };
}

/** Creatable issue types of a project (asApp). null = not found / not allowed; 'error' = Jira did not answer. */
export async function exceptionTypesFor(deps: Deps, projectKey: string): Promise<IssueTypeOption[] | null | 'error'> {
  if (!PROJECT_KEY.test(projectKey)) return null;
  const r = await call(deps, `/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}/issuetypes?maxResults=100`);
  if (r.status === 200) {
    const list = Array.isArray(r.body?.issueTypes) ? r.body.issueTypes : Array.isArray(r.body?.values) ? r.body.values : [];
    return list.map((t: any) => ({ id: String(t.id), name: String(t.name ?? ''), subtask: t.subtask === true }));
  }
  if (r.status === 400 || r.status === 403 || r.status === 404) return null;
  return 'error';
}

export interface AdminViewer { accountId?: string; isAdmin: () => Promise<boolean> }
export const ADMIN_ONLY = { ok: false as const, sentence: 'Only a Jira admin can open Settings.', action: 'Ask a Jira admin to change these settings.' };

export async function getSettings(deps: Deps, v: AdminViewer) {
  if (!(await v.isAdmin().catch(() => false))) return ADMIN_ONLY;
  const cfg = await getConfig(deps);
  // D11: opening Settings always reads the catalogue from Jira, so a space or request type made a minute ago is listed.
  let cat = await loadCatalog(deps, true);
  if (cat.failure) {
    // Jira did not answer just now: show the last good list under the warning rather than an empty box.
    const kept = await deps.store.get<Catalog>(K.catalog);
    if (kept && !kept.failure && kept.requestTypes.length) cat = { ...kept, failure: cat.failure };
  }
  const viewers = (await deps.store.get<{ accountIds: string[] }>(K.viewers))?.accountIds ?? [];
  const effective = new Set(effectiveChangeTypes(cfg, cat.requestTypes).map((r) => r.id));
  let exceptionTypes: IssueTypeOption[] = [];
  if (cfg.exception?.projectKey) {
    const t = await exceptionTypesFor(deps, cfg.exception.projectKey);
    if (Array.isArray(t)) exceptionTypes = t.filter((x) => !x.subtask);
  }
  return {
    ok: true as const,
    failure: cat.failure ?? null,
    periodDays: cfg.periodDays,
    usingDefault: !(cfg.changeRequestTypes && cfg.changeRequestTypes.length),
    requestTypes: cat.requestTypes.map((r) => ({ ...r, change: effective.has(r.id), standard: (cfg.standardRequestTypes ?? []).includes(r.id) || (cfg.standardRequestTypes ?? []).includes(r.name) })),
    changeRequestTypes: cfg.changeRequestTypes ?? [],
    standardRequestTypes: cfg.standardRequestTypes ?? [],
    exception: cfg.exception ?? null,
    exceptionTypes,
    viewers,
    changeManagers: (await deps.store.get<{ accountIds: string[] }>(K.managers))?.accountIds ?? [],
    // D15: the Automation rules file a Jira admin loaded, if any (rule candidates beside each ghost come from it).
    rules: summaryOf(await getRulesState(deps)),
  };
}

export async function saveSettings(deps: Deps, v: AdminViewer, input: SettingsInput) {
  if (!(await v.isAdmin().catch(() => false))) return ADMIN_ONLY;
  const cat = await loadCatalog(deps, true);
  if (cat.failure) return { ok: false as const, sentence: cat.failure, action: 'Nothing was saved. Try again in a minute.', errors: [] };
  const pk = String(input.exceptionProjectKey ?? '').trim().toUpperCase();
  let types: IssueTypeOption[] | null | undefined;
  if (pk && PROJECT_KEY.test(pk)) {
    const t = await exceptionTypesFor(deps, pk);
    if (t === 'error') return { ok: false as const, sentence: `Jira did not answer when the app checked project ${pk}.`, action: 'Nothing was saved. Try again in a minute.', errors: [] };
    types = t;
  }
  const res = validateSettings(input, cat.requestTypes, types);
  if (!res.ok) return { ok: false as const, sentence: 'Nothing was saved: fix the fields below.', action: '', errors: res.errors };
  const cfg = await getConfig(deps);
  const next: ScanConfig = { ...cfg, periodDays: res.value.periodDays, changeRequestTypes: res.value.changeRequestTypes, standardRequestTypes: res.value.standardRequestTypes };
  if (res.value.exception) next.exception = res.value.exception; else delete next.exception;
  delete next.issueTypeIds; // the request-type choice replaces the old issue-type override
  await deps.store.set(K.config, next);
  await deps.store.set(K.viewers, { accountIds: res.value.viewers });
  // D9: a Settings page loaded before this build sends no changeManagers field; then the stored list is left as it is.
  if (input.changeManagers !== undefined) await deps.store.set(K.managers, { accountIds: res.value.changeManagers });
  const n = effectiveChangeTypes(next, cat.requestTypes).length;
  return {
    ok: true as const,
    sentence: `Settings saved. ${n} request type${n === 1 ? ' counts' : 's count'} as changes${next.changeRequestTypes?.length ? '' : ' (default: change-like request types on the "[System] Change" or "Change" issue type)'}; ${next.exception ? `exceptions go to ${next.exception.projectKey} as ${next.exception.issueTypeName}` : 'no exception project is set'}; ${res.value.viewers.length} viewer${res.value.viewers.length === 1 ? '' : 's'}. The next scan uses them.`,
    action: '',
    errors: [],
  };
}
