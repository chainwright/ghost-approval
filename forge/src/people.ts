// D9 (build-r2 P0 10): a display name for an account id, without a user-read scope. The app has read:jira-work only, so
// it cannot call the user API. A name comes from, in order: the names Jira already returned in the records the app read
// (History authors, approvers), the app's small cache, and one asApp work-item search for a change that person
// reported, created or is assigned to (the user object on that work item carries the display name). Not found → ''.
// The account id is always kept and shown beside the name: the id is the identity, the name is for reading.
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

export async function displayNameOf(deps: Deps, accountId: string | undefined, known?: NameMap): Promise<string> {
  if (!accountId || !ACCOUNT_ID.test(accountId)) return '';
  const hit = known?.get(accountId);
  if (hit) return hit;
  const cache = (await deps.store.get<{ names: Record<string, string> }>(K.people)) ?? { names: {} };
  if (cache.names[accountId]) return cache.names[accountId]!;
  // ACCOUNT_ID allows only letters, digits, ":", "_" and "-", so the id is safe inside the JQL string.
  const jql = `reporter = "${accountId}" OR creator = "${accountId}" OR assignee = "${accountId}" ORDER BY updated DESC`;
  const r = await deps.jira('POST', '/rest/api/3/search/jql', { jql, fields: ['reporter', 'creator', 'assignee'], maxResults: 5 });
  if (r.status !== 200) return '';
  for (const i of r.body?.issues ?? []) {
    for (const f of ['reporter', 'creator', 'assignee']) {
      const u = i?.fields?.[f];
      if (u?.accountId === accountId && typeof u.displayName === 'string' && u.displayName) {
        const names = Object.entries({ ...cache.names, [accountId]: u.displayName }).slice(-500);
        await deps.store.set(K.people, { names: Object.fromEntries(names) });
        return u.displayName;
      }
    }
  }
  return '';
}

/** "Dana Ortiz (account id 712020:…)" or, when the app holds no name, "account id 712020:… (no display name on record)". */
export function personWords(name: string, accountId: string): string {
  return name ? `${name} (account id ${accountId})` : `account id ${accountId} (no display name on record)`;
}
