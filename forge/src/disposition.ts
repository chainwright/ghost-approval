// D9 (build-r2 P0 9, seats 02 + 13): the change manager's disposition of an exception row. The credited person's
// "Was this you?" answer is their own statement and cures nothing; what an auditor wants beside every exception is what
// management decided: an exception, a control that is documented, or a standard (pre-approved) change, with a short
// reason and who set it and when. Stored in the app's own storage only (nothing is written to Jira), shown on the row,
// frozen with the population and exported. Who may set it: a Jira admin, or an account on the admin-set change-manager
// list. D16 (r4 P0 8, seat 13): never the person Jira credits on the row. Until 0.15.0-d15 that person could record the
// disposition of their own ghost and the record only said so (ENGS-71 on our site). Now it is refused: a second person
// must record it. A disposition stored earlier by the credited person is left exactly as it is, still flagged
// (byIsCredited) wherever it is shown or exported.
import type { Deps } from './ports.ts';
import { K } from './keys.ts';
import { EXCEPTION_VERDICTS } from './core-adapter.ts';
import type { StoredRow } from './scan.ts';
import { displayNameOf, namesFor, namesFromRows, type NameMap } from './people.ts';

export type DispositionValue = 'exception' | 'control_documented' | 'standard_change';
export const DISPOSITIONS: Record<DispositionValue, { label: string; csv: string; help: string }> = {
  exception: { label: 'Exception', csv: 'exception', help: 'Record it as a change-approval exception.' },
  control_documented: { label: 'Control documented', csv: 'control documented', help: 'Another control approved it, and that control is documented (say where).' },
  standard_change: { label: 'Standard change (pre-approved)', csv: 'standard change (pre-approved)', help: 'This kind of change is on the approved standard-change list (say which entry).' },
};
export const REASON_MIN = 3;
export const REASON_MAX = 300;
const HISTORY_MAX = 20;

export interface DispositionEntry { value: DispositionValue; reason: string; by: { accountId: string; displayName: string }; byIsCredited: boolean; at: string }
export interface StoredDisposition extends DispositionEntry {
  key: string;
  /** The approval transition the row was about ('none' for a change that went ahead with no approval). A later
   *  approval of the same change needs its own disposition. */
  transitionId: string;
  verdict: string;
  /** Earlier dispositions of the same row, newest first. A disposition can be changed; it is never silently replaced. */
  history: DispositionEntry[];
}
export interface PublicDisposition {
  value: DispositionValue; label: string; reason: string; by: string; byAccountId: string; byIsCredited: boolean; at: string; changes: number;
}

export interface DispositionViewer { accountId?: string; isAdmin: () => Promise<boolean> }

export async function getManagers(deps: Deps): Promise<string[]> {
  return (await deps.store.get<{ accountIds: string[] }>(K.managers))?.accountIds ?? [];
}

export async function canDispose(deps: Deps, v: DispositionViewer): Promise<boolean> {
  if (!v.accountId) return false;
  if (await v.isAdmin().catch(() => false)) return true;
  return (await getManagers(deps)).includes(v.accountId);
}

/** D16 (P0 8): said to the credited person instead of the form, and returned if they try anyway. */
export const SELF_DISPOSITION = {
  sentence: 'A second person must record the disposition of a change Jira credits to you.',
  action: 'Ask another Jira admin or a change manager on the list in Settings to record it. Your own account of this approval goes in "Was this you?" on the change.',
};
/** Is this viewer the account Jira credits on the row? Only exception rows carry a disposition, so only they are asked. */
export const isOwnChange = (row: Pick<StoredRow, 'credited' | 'verdict'>, accountId: string | undefined): boolean =>
  !!accountId && needsDisposition(row.verdict) && !!row.credited && row.credited.accountId === accountId;

export const transitionOf = (r: { evidence: { approvalTransitionId?: string } }) => r.evidence.approvalTransitionId ?? 'none';
export const needsDisposition = (verdict: string) => (EXCEPTION_VERDICTS as readonly string[]).includes(verdict);

/** D18: `names` fills in a display name the stored record does not hold (recorded on a build up to 0.17.0-d17 by
 *  someone the app could not name then). The stored record is left as it is; the id is always carried beside it. */
export function toPublicDisposition(d: StoredDisposition, names?: NameMap): PublicDisposition {
  return { value: d.value, label: DISPOSITIONS[d.value].label, reason: d.reason, by: d.by.displayName || names?.get(d.by.accountId) || '', byAccountId: d.by.accountId, byIsCredited: d.byIsCredited, at: d.at, changes: d.history.length };
}
/** D18: names for the dispositions that were stored without one (cache first; a few asked of Jira, misses remembered). */
export async function missingNames(deps: Deps, ds: StoredDisposition[]): Promise<NameMap> {
  return namesFor(deps, ds.filter((d) => !d.by.displayName).map((d) => d.by.accountId));
}

// eslint-disable-next-line no-control-regex
const clean = (s: unknown) => String(s ?? '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();

export async function setDisposition(deps: Deps, v: DispositionViewer, input: unknown) {
  const o = (input ?? {}) as { key?: unknown; value?: unknown; reason?: unknown };
  if (!(await canDispose(deps, v))) return { ok: false as const, sentence: 'Only a Jira admin or a change manager on the list in Settings can record a disposition.', action: 'Ask a Jira admin to add your account under "Change managers" in Ghost Approval Settings.' };
  const key = String(o.key ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,9}$/.test(key)) return { ok: false as const, sentence: 'That is not a work item key.', action: 'Open an exception row from the list.' };
  const row = await deps.store.get<StoredRow>(K.row(key));
  if (!row) return { ok: false as const, sentence: 'This change is not in the last scan.', action: 'Run a scan, then open it again.' };
  if (!needsDisposition(row.verdict)) return { ok: false as const, sentence: 'A disposition is recorded only on exception rows (not attributable, went ahead without approval, approved after it went ahead, self-approved, implemented with no approval step).', action: 'No action needed on this row.' };
  if (isOwnChange(row, v.accountId)) {
    deps.log('disposition: refused, the setter is the credited account', { key });
    return { ok: false as const, ...SELF_DISPOSITION };
  }
  if (o.value !== 'exception' && o.value !== 'control_documented' && o.value !== 'standard_change') return { ok: false as const, sentence: 'Choose one of the three dispositions.', action: 'Pick Exception, Control documented, or Standard change (pre-approved).' };
  const reason = clean(o.reason);
  if (reason.length < REASON_MIN) return { ok: false as const, sentence: 'A short reason is needed, so the next reader knows why.', action: 'Write one line: for example where the control or the standard-change entry is documented.' };
  if (reason.length > REASON_MAX) return { ok: false as const, sentence: `The reason is longer than ${REASON_MAX} characters.`, action: 'Shorten it and save again.' };
  const at = new Date(deps.now()).toISOString();
  const displayName = await displayNameOf(deps, v.accountId, namesFromRows([row]));
  const entry: DispositionEntry = { value: o.value, reason, by: { accountId: v.accountId!, displayName }, byIsCredited: false, at }; // D16: the credited account is refused above; true only on entries stored before 0.16.0-d16
  const prev = await deps.store.get<StoredDisposition>(K.disp(key));
  const sameRow = prev && prev.transitionId === transitionOf(row);
  if (sameRow && prev.value === entry.value && prev.reason === entry.reason) return { ok: true as const, disposition: toPublicDisposition(prev), sentence: 'That disposition is already recorded.', action: '' };
  const { key: _k, transitionId: _t, verdict: _v, history: _h, ...prevEntry } = prev ?? ({} as StoredDisposition);
  const stored: StoredDisposition = { ...entry, key, transitionId: transitionOf(row), verdict: row.verdict, history: sameRow ? [prevEntry as DispositionEntry, ...prev.history].slice(0, HISTORY_MAX) : [] };
  await deps.store.set(K.disp(key), stored);
  deps.log('disposition: stored', { key, value: stored.value, changes: stored.history.length });
  return {
    ok: true as const, disposition: toPublicDisposition(stored),
    sentence: `Disposition recorded: ${DISPOSITIONS[stored.value].label}.`,
    action: 'It shows on the row and goes into the next frozen population and its CSV. A population frozen earlier keeps what it held.',
  };
}

/** Dispositions for these rows, only where the disposition is about the row's current approval transition and the row
 *  is still an exception. */
export async function dispositionsFor(deps: Deps, rows: { key: string; verdict: string; evidence: { approvalTransitionId?: string } }[]): Promise<Map<string, PublicDisposition>> {
  const all = await deps.store.list<StoredDisposition>(K.dispPrefix);
  const want = new Map(rows.filter((r) => needsDisposition(r.verdict)).map((r) => [r.key, transitionOf(r)]));
  const mine = all.map((x) => x.value).filter((value) => value && want.get(value.key) === value.transitionId);
  const names = await missingNames(deps, mine);
  const m = new Map<string, PublicDisposition>();
  for (const value of mine) m.set(value.key, toPublicDisposition(value, names));
  return m;
}
