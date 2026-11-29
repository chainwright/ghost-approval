// Field discovery without hard-coded ids (D1 Q3): the sd-approvals field by schema.custom, plus enrichment fields.
import type { Deps } from './ports.ts';
import { K } from './keys.ts';

export interface FieldIds {
  approvals?: string;
  requestType?: string;
  approvers?: string;
  approverGroups?: string;
  at: number;
  /** Reason when discovery failed; the cache is not written then. */
  failed?: string;
}

const DAY = 24 * 3600 * 1000;

export function pickFields(list: any[], at: number): FieldIds {
  const out: FieldIds = { at };
  for (const f of list) {
    const custom = String(f?.schema?.custom ?? '');
    const type = String(f?.schema?.type ?? '');
    if (!out.approvals && (custom.endsWith(':sd-approvals') || type === 'sd-approvals')) out.approvals = f.id;
    else if (!out.requestType && (custom.endsWith(':vp-origin') || type === 'sd-customerrequesttype')) out.requestType = f.id;
    else if (!out.approverGroups && custom.endsWith(':multigrouppicker') && f.name === 'Approver groups') out.approverGroups = f.id;
    else if (!out.approvers && custom.endsWith(':multiuserpicker') && f.name === 'Approvers') out.approvers = f.id;
  }
  return out;
}

export async function discoverFields(deps: Deps, force = false): Promise<FieldIds> {
  const cached = await deps.store.get<FieldIds>(K.fields);
  if (!force && cached?.approvals && deps.now() - cached.at < DAY) return cached;
  const r = await deps.jira('GET', '/rest/api/3/field');
  if (r.status !== 200 || !Array.isArray(r.body)) {
    deps.log('fields: discovery failed', { status: r.status });
    return cached ?? { at: deps.now(), failed: `status ${r.status}` };
  }
  const ids = pickFields(r.body, deps.now());
  if (ids.approvals) await deps.store.set(K.fields, ids);
  return ids;
}
