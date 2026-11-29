// rovo:mcp action classify-approval: an agent asks "classify CHG-212" and gets the deterministic row with both records.
// Refuses callers and projects off the allow-list before any Jira read (claim C7, via the core guard). Every call is
// logged in KVS (time, shortened caller id, key, outcome) so a live agent call can be shown on the page's About block.
import type { Deps } from './ports.ts';
import { K } from './keys.ts';
import { checkMcpRequest } from './core-adapter.ts';
import { classifyKey, getConfig, type StoredRow } from './scan.ts';
import { getViewers, toPageRow } from './page.ts';
import { answersFor } from './loop.ts';

export interface McpLogEntry { at: string; caller: string; key: string; outcome: string }

async function logCall(deps: Deps, e: McpLogEntry): Promise<void> {
  try {
    const cur = (await deps.store.get<{ calls: McpLogEntry[] }>(K.mcpLog)) ?? { calls: [] };
    cur.calls = [e, ...cur.calls].slice(0, 20);
    await deps.store.set(K.mcpLog, cur);
  } catch { deps.log('mcp: log not written'); }
}

export async function classifyApproval(deps: Deps, payload: any, context: any): Promise<string> {
  const caller = context?.principal?.accountId ?? payload?.context?.principal?.accountId;
  const key = String(payload?.issueKey ?? '').trim().toUpperCase();
  const at = new Date(deps.now()).toISOString();
  const short = typeof caller === 'string' ? caller.slice(0, 12) : 'none';
  try {
    const cfg = await getConfig(deps);
    const ledger = await deps.store.get<{ keys: string[] }>(K.ledger);
    const projects = cfg.mcpProjects ?? [...new Set((ledger?.keys ?? []).map((k) => k.split('-')[0]!))];
    const g = checkMcpRequest({ key, callerAccountId: caller }, { projects, callers: await getViewers(deps) });
    if (!g.ok) {
      await logCall(deps, { at, caller: short, key: key.slice(0, 60), outcome: `refused:${g.reason}` });
      return `Refused: ${g.sentence} ${g.action}`;
    }
    const row = (await deps.store.get<StoredRow>(K.row(key))) ?? (await classifyKey(deps, key, cfg));
    const ans = (await answersFor(deps, [row])).get(key) ?? null;
    const p = toPageRow(row, ans);
    await logCall(deps, { at, caller: short, key, outcome: `answered:${p.verdict}` });
    return JSON.stringify({
      key: p.key, verdict: p.verdict, label: p.label, jiraCredits: p.credited, recordedVote: p.recordedVote,
      sentence: p.sentence, action: p.action, requestType: p.requestType, scannedAt: p.scannedAt,
      wasThisYou: ans ? { status: ans.status, by: ans.by, at: ans.at, exceptionKey: ans.exceptionKey } : null,
      evidence: row.evidence,
    });
  } catch {
    deps.log('mcp: unmapped failure');
    await logCall(deps, { at, caller: short, key: key.slice(0, 60), outcome: 'not_measured' });
    return 'Not measured: the tool could not read this change right now. Ask again in a minute.';
  }
}
