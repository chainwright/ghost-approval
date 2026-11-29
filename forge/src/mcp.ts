// rovo:mcp action classify-approval: an agent asks "classify CHG-212" and gets the deterministic row with both records.
// Refuses callers and projects off the allow-list before any Jira read (claim C7, via the core guard).
import type { Deps } from './ports.ts';
import { K } from './keys.ts';
import { checkMcpRequest } from './core-adapter.ts';
import { classifyKey, getConfig, type StoredRow } from './scan.ts';
import { getViewers, toPageRow } from './page.ts';

export async function classifyApproval(deps: Deps, payload: any, context: any): Promise<string> {
  try {
    const caller = context?.principal?.accountId ?? payload?.context?.principal?.accountId;
    const key = String(payload?.issueKey ?? '').trim().toUpperCase();
    const cfg = await getConfig(deps);
    const ledger = await deps.store.get<{ keys: string[] }>(K.ledger);
    const projects = cfg.mcpProjects ?? [...new Set((ledger?.keys ?? []).map((k) => k.split('-')[0]!))];
    const g = checkMcpRequest({ key, callerAccountId: caller }, { projects, callers: await getViewers(deps) });
    if (!g.ok) return `Refused: ${g.sentence} ${g.action}`;
    const row = (await deps.store.get<StoredRow>(K.row(key))) ?? (await classifyKey(deps, key, cfg));
    const p = toPageRow(row);
    return JSON.stringify({
      key: p.key, verdict: p.verdict, label: p.label, jiraCredits: p.credited, recordedVote: p.recordedVote,
      sentence: p.sentence, action: p.action, requestType: p.requestType, scannedAt: p.scannedAt, evidence: row.evidence,
    });
  } catch {
    deps.log('mcp: unmapped failure');
    return 'Not measured: the tool could not read this change right now. Ask again in a minute.';
  }
}
