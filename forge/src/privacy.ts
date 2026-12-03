// D19 (judges' round 6, P0 3): Atlassian's personal data reporting, and the erasure it asks for.
// The app keeps account ids and display names in its storage: who Jira credits, every approver Jira named, who recorded a
// disposition, who answered "Was this you?", who froze a population, the viewer and change-manager lists, the owners and
// actors of the loaded Automation rules, and the name cache (people.ts). Atlassian's user privacy guide for apps says an
// app that stores personal data reports the account ids it holds (POST /app/report-accounts, at most 90 per call, once
// per cycle: 7 days by default; the profile-visibility page of 2026-12-02 says every 15 days, and 7 covers both) and,
// for every account that comes back "closed" or "updated", erases what it holds or reads it again.
// What this module does for such an account:
//   - the name cache entry is removed (the next read asks Jira's user API again);
//   - the names beside its dispositions, its "Was this you?" answers, the rules file and "frozen by" are blanked; the
//     account id, the decision and the time stay, they are the audit record;
//   - every live row that names it is deleted. The row holds the display name inside its sentence, so it cannot be
//     patched; the hourly scan that runs right after this (index.ts) reads the change again from Jira;
//   - approval-time snapshots hold account ids only, no names, and are left.
//   - in frozen populations the two names outside the fingerprint, "frozen by" and disposition_by, are blanked.
// What it does not do: rewrite what a freeze hashes. A freeze is evidence, and its fingerprint covers the credited
// person's display name; the frozen rows that still name the account as credited are counted and said to the admin.
// approver_names (also outside the hash) is left too: it is one text cell per row, not a field per person.
// The call needs the scope report:personal-data. Without it there is no port (forge.ts), nothing is called, and the
// state says "off".
import type { Deps, PersonalDataUpdate } from './ports.ts';
import { K } from './keys.ts';
import { ACCOUNT_ID } from './ids.ts';
import { loadRows, markRowDirty, type StoredRow } from './scan.ts';
import type { StoredDisposition } from './disposition.ts';
import type { StoredAnswer } from './loop.ts';
import type { StoredSnaps } from './snapshot.ts';
import type { RulesState } from './rules.ts';
import { loadFrozenRows, type FreezeMeta, type FrozenRow } from './period.ts';

export const REPORT_CYCLE_MS = 7 * 86_400_000;
/** D21: Atlassian takes at most 90 accounts per call. @forge/api splits a longer list itself; the app sends them in
 *  chunks of 90 anyway, one call after the other, so the limit holds whatever the helper does. */
export const REPORT_LIMIT = 90;
/** D21: the scope the reporting API needs. forge.ts gives the app the port only when the deploy's scope list has it. */
export const REPORT_SCOPE = 'report:personal-data';
export function canReport(scopes: readonly string[]): boolean { return scopes.includes(REPORT_SCOPE); }

export interface PrivacyState {
  outcome: 'reported' | 'off' | 'failed';
  /** When the app last tried. */
  at: string;
  /** When Atlassian last took a report (the cycle counts from here). */
  lastReportAt?: string;
  reported?: number; closed?: number; updated?: number;
  /** Rows of frozen populations that still name an account Atlassian reported closed or updated (never rewritten). */
  frozenRows?: number;
  /** HTTP status of a refused report, when there was one. */
  status?: number;
  sentence: string;
}

const OFF = 'Personal data reporting is off: this install does not have the scope report:personal-data, so the account ids the app stores are not reported to Atlassian.';

/** Every account id the app's storage holds, once, with the latest time the app stored something about it. */
export async function storedAccounts(deps: Deps): Promise<{ accountId: string; updatedAt: string }[]> {
  const at = new Map<string, number>();
  const nowIso = new Date(deps.now()).toISOString();
  const add = (id: unknown, when?: string) => {
    if (typeof id !== 'string' || !ACCOUNT_ID.test(id)) return;
    const t = Date.parse(when ?? nowIso);
    const ms = Number.isFinite(t) ? t : deps.now();
    if (!at.has(id) || at.get(id)! < ms) at.set(id, ms);
  };
  // D20: loadRows gives each row with the time it was last read (a row the hourly run found unchanged is not rewritten).
  for (const r of await loadRows(deps)) {
    if (!r) continue;
    add(r.credited?.accountId, r.scannedAt);
    for (const s of r.approvers ?? []) for (const v of s.votes) add(v.accountId, r.scannedAt);
  }
  for (const { value: d } of await deps.store.list<StoredDisposition>(K.dispPrefix)) {
    if (!d) continue;
    add(d.by?.accountId, d.at);
    for (const h of d.history ?? []) add(h.by?.accountId, h.at);
  }
  for (const { key, value: a } of await deps.store.list<StoredAnswer>(K.answerPrefix)) if (a && !key.startsWith('ans-lock:')) add(a.by?.accountId, a.updatedAt ?? a.at);
  for (const { key, value: s } of await deps.store.list<StoredSnaps>('snap:')) {
    if (key.startsWith(K.snapMeta)) continue; // D22: row digests and dirty marks, not snapshots
    for (const sn of Object.values(s?.snaps ?? {})) {
      add(sn.actor?.accountId, sn.storedAt);
      for (const st of sn.steps ?? []) for (const ap of (st as { approvers?: { approver?: { accountId?: string } }[] }).approvers ?? []) add(ap.approver?.accountId, sn.storedAt);
    }
  }
  for (const k of [K.viewers, K.managers]) for (const id of (await deps.store.get<{ accountIds: string[] }>(k))?.accountIds ?? []) add(id);
  for (const id of Object.keys((await deps.store.get<{ names?: Record<string, string> }>(K.people))?.names ?? {})) add(id);
  const rules = await deps.store.get<RulesState>(K.rules);
  if (rules) {
    add(rules.loadedBy, rules.loadedAt);
    for (const r of rules.rules ?? []) { add(r.owner, rules.loadedAt); add(r.actor, rules.loadedAt); }
  }
  for (const fz of (await deps.store.get<{ freezes: FreezeMeta[] }>(K.freezeIndex))?.freezes ?? []) {
    add(fz.frozenBy, fz.frozenAt);
    for (const row of await loadFrozenRows(deps, fz)) {
      add(row.creditedAccountId, fz.frozenAt);
      add(row.dispositionByAccountId, fz.frozenAt);
      for (const m of String(row.approverDecisions ?? '').matchAll(/([A-Za-z0-9:_-]+)=(?:approved|declined|pending)/g)) add(m[1], fz.frozenAt);
    }
  }
  return [...at.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([accountId, ms]) => ({ accountId, updatedAt: new Date(ms).toISOString() }));
}

/** Erase what the app holds about these accounts beyond the id (see the head of this file). Returns the number of rows
 *  of frozen populations that still name one of them. */
async function eraseNames(deps: Deps, ids: Set<string>): Promise<number> {
  if (!ids.size) return 0;
  const people = await deps.store.get<{ names: Record<string, string>; misses?: Record<string, number> }>(K.people);
  if (people && Object.keys(people.names ?? {}).some((id) => ids.has(id))) {
    await deps.store.set(K.people, { ...people, names: Object.fromEntries(Object.entries(people.names).filter(([id]) => !ids.has(id))) });
  }
  for (const { key, value: d } of await deps.store.list<StoredDisposition>(K.dispPrefix)) {
    if (!d) continue;
    let hit = false;
    const blank = <T extends { by: { accountId: string; displayName: string } }>(e: T): T => (e.by && ids.has(e.by.accountId) && e.by.displayName ? (hit = true, { ...e, by: { ...e.by, displayName: '' } }) : e);
    const next = { ...blank(d), history: (d.history ?? []).map(blank) };
    if (hit) await deps.store.set(key, next);
  }
  for (const { key, value: a } of await deps.store.list<StoredAnswer>(K.answerPrefix)) {
    if (a && !key.startsWith('ans-lock:') && a.by && ids.has(a.by.accountId) && a.by.displayName) await deps.store.set(key, { ...a, by: { accountId: a.by.accountId } });
  }
  const rules = await deps.store.get<RulesState>(K.rules);
  if (rules && ((rules.loadedByName && ids.has(rules.loadedBy)) || Object.keys(rules.names ?? {}).some((id) => ids.has(id)))) {
    await deps.store.set(K.rules, { ...rules, loadedByName: ids.has(rules.loadedBy) ? '' : rules.loadedByName, names: Object.fromEntries(Object.entries(rules.names ?? {}).filter(([id]) => !ids.has(id))) });
  }
  for (const { key, value: r } of await deps.store.list<StoredRow>(K.rowPrefix)) {
    if (!r) continue;
    const named = (r.credited && ids.has(r.credited.accountId) && !!r.credited.displayName) || (r.approvers ?? []).some((s) => s.votes.some((v) => ids.has(v.accountId) && !!v.displayName));
    if (named) { await markRowDirty(deps, key.slice(K.rowPrefix.length)); await deps.store.del(key); }
  }
  let frozenRows = 0;
  const index = await deps.store.get<{ freezes: FreezeMeta[] }>(K.freezeIndex);
  if (index?.freezes?.length) {
    let dirty = false;
    const freezes = [];
    for (const fz of index.freezes) {
      for (let i = 0; i < fz.chunks; i++) {
        const chunk = (await deps.store.get<FrozenRow[]>(K.freezeChunk(fz.id, i))) ?? [];
        let touched = false;
        const next = chunk.map((row) => {
          // The credited name (column 3) and the sentence are evidence under the fingerprint: counted, never rewritten.
          if (row.creditedAccountId && ids.has(row.creditedAccountId)) frozenRows += 1;
          // disposition_by is a name beside the hashed id and is outside the fingerprint: it is blanked.
          if (row.dispositionBy && row.dispositionByAccountId && ids.has(row.dispositionByAccountId)) { touched = true; return { ...row, dispositionBy: '' }; }
          return row;
        });
        if (touched) await deps.store.set(K.freezeChunk(fz.id, i), next);
      }
      // "frozen by" is a name beside the hashed id and is not in the fingerprint: it is blanked.
      if (fz.frozenByName && ids.has(fz.frozenBy)) { dirty = true; freezes.push({ ...fz, frozenByName: '' }); } else freezes.push(fz);
    }
    if (dirty) await deps.store.set(K.freezeIndex, { ...index, freezes });
  }
  return frozenRows;
}

/** One line for a Jira admin (Diagnostics). No name and no account id in it. */
export function privacyWords(s: PrivacyState | undefined): string {
  if (!s) return 'Personal data reporting: not run yet (it runs with the hourly re-check, once every 7 days).';
  return s.outcome === 'off' ? `Not reported. ${s.sentence}` : s.sentence;
}

/** Called by the hourly run, before its scan. Reports at most once per cycle; a failed report is tried again on the next
 *  run. Never throws. */
export async function reportCycle(deps: Deps): Promise<PrivacyState> {
  const at = new Date(deps.now()).toISOString();
  const prev = await deps.store.get<PrivacyState>(K.privacy).catch(() => undefined);
  const keep = async (s: PrivacyState) => { await deps.store.set(K.privacy, s).catch(() => undefined); return s; };
  if (!deps.reportPersonalData) return prev?.outcome === 'off' ? prev : keep({ outcome: 'off', at, ...(prev?.lastReportAt ? { lastReportAt: prev.lastReportAt } : {}), sentence: OFF });
  if (prev?.outcome === 'reported' && prev.lastReportAt && deps.now() - Date.parse(prev.lastReportAt) < REPORT_CYCLE_MS) return prev;
  let accounts: { accountId: string; updatedAt: string }[] = [];
  let updates: PersonalDataUpdate[];
  try {
    accounts = await storedAccounts(deps);
    updates = [];
    for (let i = 0; i < accounts.length; i += REPORT_LIMIT) {
      const got = await deps.reportPersonalData(accounts.slice(i, i + REPORT_LIMIT));
      if (Array.isArray(got)) updates.push(...got);
    }
  } catch (e) {
    const status = Number((e as { status?: unknown })?.status);
    deps.log('privacy: report failed', { accounts: accounts.length, ...(Number.isFinite(status) ? { status } : {}) });
    return keep({ outcome: 'failed', at, ...(prev?.lastReportAt ? { lastReportAt: prev.lastReportAt } : {}), ...(Number.isFinite(status) ? { status } : {}),
      sentence: `Personal data reporting failed${Number.isFinite(status) ? ` (Atlassian answered ${status})` : ''}: nothing was reported and nothing was erased. The next hourly re-check tries again.` });
  }
  const sent = new Set(accounts.map((a) => a.accountId));
  const hit = (Array.isArray(updates) ? updates : []).filter((u) => u && sent.has(u.accountId) && (u.status === 'closed' || u.status === 'updated'));
  const closed = new Set(hit.filter((u) => u.status === 'closed').map((u) => u.accountId));
  const updated = new Set(hit.filter((u) => u.status === 'updated').map((u) => u.accountId));
  let frozenRows = 0;
  try { frozenRows = await eraseNames(deps, new Set([...closed, ...updated])); } catch {
    deps.log('privacy: erase failed', { closed: closed.size, updated: updated.size });
    return keep({ outcome: 'failed', at, ...(prev?.lastReportAt ? { lastReportAt: prev.lastReportAt } : {}), sentence: 'Personal data reporting: Atlassian named accounts to erase, and the app could not finish erasing them. The next hourly re-check tries again.' });
  }
  const n = closed.size + updated.size;
  const erased = n ? ` Atlassian said ${closed.size} closed and ${updated.size} updated: the names the app held for ${n === 1 ? 'that account' : 'those accounts'} were erased and the rows are read again from Jira.` : ' None was closed or updated, so nothing was erased.';
  const frozen = frozenRows ? ` ${frozenRows} row${frozenRows === 1 ? '' : 's'} of frozen populations still ${frozenRows === 1 ? 'names' : 'name'} such an account: a frozen population is never rewritten.` : '';
  deps.log('privacy: reported', { accounts: accounts.length, closed: closed.size, updated: updated.size, frozenRows });
  return keep({ outcome: 'reported', at, lastReportAt: at, reported: accounts.length, closed: closed.size, updated: updated.size, ...(frozenRows ? { frozenRows } : {}),
    sentence: `Reported ${accounts.length} account id${accounts.length === 1 ? '' : 's'} to Atlassian on ${at.slice(0, 16).replace('T', ' ')} UTC (once every 7 days).${erased}${frozen}` });
}
