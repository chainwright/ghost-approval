// A display name for an account id. The account id is always kept and shown beside the name: the id is the identity, the
// name is for reading (and is never in a fingerprint).
// D9 (build-r2 P0 10): with read:jira-work only, a name came from the names Jira already returned in the records the app
// read (History authors, approvers), the app's small cache, or one asApp work-item search for a change that person
// reported, created or is assigned to. A change manager or an auditor who had done none of these was shown as
// "account id … (no display name on record)" (Dana Ortiz on SC-1, 2026-12-02; judges' round 5, P0 8).
// D18: the app now asks Jira's user API, GET /rest/api/3/user?accountId=… (scope read:jira-user, added for this alone),
// before the work-item search. An account Jira gives no name for is remembered for an hour, so a page view does not ask
// again. Only the display name is read and kept; no email address, no avatar.
// D19: a cached name lives 7 days, then Jira is asked again (NAME_MS); privacy.ts drops it sooner when Atlassian reports
// the account closed or updated.
import type { Deps } from './ports.ts';
import { K } from './keys.ts';
import { ACCOUNT_ID } from './ids.ts';

export type NameMap = Map<string, string>;

/** Names the stored rows already carry: who Jira credits, and every approver Jira named. */
export function namesFromRows(rows: { credited?: { accountId?: string; displayName?: string } | null; approvers?: { votes: { accountId: string; displayName?: string }[] }[] }[]): NameMap {
  const m: NameMap = new Map();
  for (const r of rows) {
    if (r.credited?.accountId && r.credited.displayName) m.set(r.credited.accountId, r.credited.displayName);
    for (const s of r.approvers ?? []) for (const v of s.votes) if (v.accountId && v.displayName && !m.has(v.accountId)) m.set(v.accountId, v.displayName);
  }
  return m;
}

interface PeopleCache { names: Record<string, string>; at?: Record<string, number>; misses?: Record<string, number> }
const MISS_MS = 3600_000;
const CACHE_MAX = 500;
/** D19: a cached name is asked of Jira again after 7 days, so a name a person changed, or one Jira no longer gives,
 *  does not stay in the cache. A name cached by 0.18.0-d18 has no time and is asked again once. */
export const NAME_MS = 7 * 86_400_000;

/** One account: the user API first, then the work-item search. '' when neither has a name. Never throws. */
async function lookUp(deps: Deps, accountId: string): Promise<string> {
  const u = await deps.jira('GET', `/rest/api/3/user?accountId=${encodeURIComponent(accountId)}`);
  if (u.status === 200 && u.body?.accountId === accountId && typeof u.body.displayName === 'string' && u.body.displayName.trim()) return u.body.displayName.trim();
  // ACCOUNT_ID allows only letters, digits, ":", "_" and "-", so the id is safe inside the JQL string.
  const jql = `reporter = "${accountId}" OR creator = "${accountId}" OR assignee = "${accountId}" ORDER BY updated DESC`;
  const r = await deps.jira('POST', '/rest/api/3/search/jql', { jql, fields: ['reporter', 'creator', 'assignee'], maxResults: 5 });
  if (r.status !== 200) return '';
  for (const i of r.body?.issues ?? []) {
    for (const f of ['reporter', 'creator', 'assignee']) {
      const p = i?.fields?.[f];
      if (p?.accountId === accountId && typeof p.displayName === 'string' && p.displayName) return p.displayName;
    }
  }
  return '';
}

/** Names for several accounts. From the cache where it has them and they are younger than 7 days; at most maxLookups
 *  accounts are asked of Jira in one call, and an account Jira had no name for is not asked again for an hour. Accounts
 *  with no name are left out. */
export async function namesFor(deps: Deps, accountIds: (string | undefined)[], maxLookups = 5, known?: NameMap): Promise<NameMap> {
  const out: NameMap = new Map();
  const ids = [...new Set(accountIds.filter((x): x is string => !!x && ACCOUNT_ID.test(x)))];
  if (!ids.length) return out;
  const rest: string[] = [];
  for (const id of ids) { const hit = known?.get(id); if (hit) out.set(id, hit); else rest.push(id); }
  if (!rest.length) return out;
  const cache = (await deps.store.get<PeopleCache>(K.people)) ?? { names: {} };
  const misses = cache.misses ?? {};
  const at = cache.at ?? {};
  const now = deps.now();
  let asked = 0, dirty = false;
  for (const id of rest) {
    const cached = cache.names[id];
    if (cached && at[id] !== undefined && now - at[id]! < NAME_MS) { out.set(id, cached); continue; }
    if (!cached && misses[id] !== undefined && now - misses[id]! < MISS_MS) continue;
    // Over the limit for this call: a stale name is still shown; it is asked again on a later call.
    if (asked >= maxLookups) { if (cached) out.set(id, cached); continue; }
    asked += 1; dirty = true;
    const name = await lookUp(deps, id).catch(() => '');
    if (name) { cache.names[id] = name; at[id] = now; delete misses[id]; out.set(id, name); }
    else { delete cache.names[id]; delete at[id]; misses[id] = now; }
  }
  if (dirty) {
    const live = Object.fromEntries(Object.entries(misses).filter(([, t]) => now - t < MISS_MS).slice(-CACHE_MAX));
    const names = Object.fromEntries(Object.entries(cache.names).slice(-CACHE_MAX));
    await deps.store.set(K.people, { names, at: Object.fromEntries(Object.entries(at).filter(([id]) => id in names)), ...(Object.keys(live).length ? { misses: live } : {}) } satisfies PeopleCache);
  }
  return out;
}

export async function displayNameOf(deps: Deps, accountId: string | undefined, known?: NameMap): Promise<string> {
  if (!accountId || !ACCOUNT_ID.test(accountId)) return '';
  return (await namesFor(deps, [accountId], 1, known)).get(accountId) ?? '';
}

/** "Dana Ortiz (account id 712020:…)" or, when the app holds no name, "account id 712020:… (no display name on record)". */
export function personWords(name: string, accountId: string): string {
  return name ? `${name} (account id ${accountId})` : `account id ${accountId} (no display name on record)`;
}
