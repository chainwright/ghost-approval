// avi:jira:updated:issue → snapshot of both records at the approval transition (PLAN §4, §9.1: essential on group steps,
// where an asApp re-read hides pending approvers). Idempotent per changelog id. Never throws.
import type { Deps } from './ports.ts';
import { K } from './keys.ts';
import { discoverFields } from './fields.ts';
import { asAccountType, normSteps, type Snapshot } from './core-adapter.ts';

/** A decided step whose completedDate is this close to the event counts as "this event is the approval transition". */
export const SNAPSHOT_WINDOW_MS = 15_000;
const MAX_SNAPS_PER_ISSUE = 10;

export type SnapshotOutcome =
  | 'stored' | 'duplicate' | 'no_issue_key' | 'not_a_transition' | 'no_approvals_field' | 'no_approvals_in_payload'
  | 'not_approval_transition' | 'failed';

export interface StoredSnaps { snaps: Record<string, Snapshot> }

export async function handleUpdated(event: any, deps: Deps): Promise<{ outcome: SnapshotOutcome; key?: string }> {
  try {
    return await snapshotInner(event, deps);
  } catch (e) {
    deps.log('snapshot: unmapped failure', { name: (e as { name?: string })?.name ?? 'unknown' });
    return { outcome: 'failed' };
  }
}

async function snapshotInner(event: any, deps: Deps): Promise<{ outcome: SnapshotOutcome; key?: string }> {
  const key: string | undefined = event?.issue?.key;
  await bumpTrigger(deps, 'events');
  if (!key) return { outcome: 'no_issue_key' };
  const items: any[] = Array.isArray(event?.changelog?.items) ? event.changelog.items : [];
  const status = items.find((i) => i?.field === 'status');
  if (!status || !event?.changelog?.id) return { outcome: 'not_a_transition', key };

  const fields = await discoverFields(deps);
  const fid = fields.approvals;
  if (!fid) return { outcome: 'no_approvals_field', key };
  const raw = event?.customFields?.[fid] ?? event?.issue?.fields?.[fid];
  const steps = normSteps(raw);
  if (steps.length === 0) return { outcome: 'no_approvals_in_payload', key };

  const at = typeof event.timestamp === 'number' ? event.timestamp : deps.now();
  const decidedNow = steps.some((s) => s.finalDecision !== 'pending' && s.completedDate
    && Math.abs((Number.isFinite(s.completedDate.epochMillis) ? s.completedDate.epochMillis : Date.parse(s.completedDate.iso8601)) - at) <= SNAPSHOT_WINDOW_MS);
  if (!decidedNow) return { outcome: 'not_approval_transition', key };

  const changelogId = String(event.changelog.id);
  const store = (await deps.store.get<StoredSnaps>(K.snap(key))) ?? { snaps: {} };
  if (store.snaps[changelogId]) return { outcome: 'duplicate', key };

  const actorId = String(event.atlassianId ?? '');
  const assoc = Array.isArray(event.associatedUsers) ? event.associatedUsers : [];
  const actor = assoc.find((u: any) => u?.accountId === actorId) ?? assoc[0];
  const snap: Snapshot = {
    key, changelogId, at: new Date(at).toISOString(),
    actor: { accountId: actorId || String(actor?.accountId ?? ''), accountType: asAccountType(actor?.accountType) },
    selfGenerated: event.selfGenerated === true,
    fieldId: fid, steps, storedAt: new Date(deps.now()).toISOString(),
  };
  if (status.fromString != null) snap.statusFrom = String(status.fromString);
  if (status.toString != null) snap.statusTo = String(status.toString);
  store.snaps[changelogId] = snap;
  const ids = Object.keys(store.snaps).sort((a, b) => store.snaps[a]!.at.localeCompare(store.snaps[b]!.at));
  while (ids.length > MAX_SNAPS_PER_ISSUE) delete store.snaps[ids.shift()!];
  await deps.store.set(K.snap(key), store);
  await bumpTrigger(deps, 'snapshots');
  return { outcome: 'stored', key };
}

export interface TriggerHealth { events: number; snapshots: number; lastEventAt?: string; lastSnapshotAt?: string }

async function bumpTrigger(deps: Deps, what: 'events' | 'snapshots'): Promise<void> {
  const h = (await deps.store.get<TriggerHealth>(K.trigger)) ?? { events: 0, snapshots: 0 };
  const now = new Date(deps.now()).toISOString();
  if (what === 'events') { h.events += 1; h.lastEventAt = now; } else { h.snapshots += 1; h.lastSnapshotAt = now; }
  await deps.store.set(K.trigger, h);
}

export async function snapshotsFor(deps: Deps, key: string): Promise<Snapshot[]> {
  const s = await deps.store.get<StoredSnaps>(K.snap(key));
  return s ? Object.values(s.snaps) : [];
}
