// rovo:mcp action classify-approval: an agent asks "classify CHG-212" and gets the deterministic row with both records.
// Refuses callers and projects off the allow-list before any Jira read (claim C7, via the core guard). Every call is
// logged in KVS (time, shortened caller id, key, outcome) so a live agent call can be shown on the page's About block.
import type { Deps } from './ports.ts';
import { K } from './keys.ts';
import { checkMcpRequest } from './core-adapter.ts';
import { classifyKey, getConfig, readRow } from './scan.ts';
import { getViewers, toPageRow } from './page.ts';
import { answersFor } from './loop.ts';

export interface McpLogEntry { at: string; caller: string; key: string; outcome: string }

/** D17 (r5 P1): a refusal is thrown, not returned. Measured on the development install on 2026-12-02
 *  (../../d17/mcp/mcp_experiment_dev_3.28.0.jsonl): whatever a Forge action RETURNS, string or object, Atlassian's gateway
 *  wraps as `isError: false`; a THROWN Error comes back as `isError: true` with the text content
 *  "MCP_OPERATION_FAILED: There was an error invoking the function - <message>". So the message is the whole refusal:
 *  the sentence and the next step. Atlassian's pages do not document this; the transcript is the evidence. */
export class McpRefusal extends Error {
  reason: string;
  constructor(reason: string, sentence: string, action: string) {
    super(`Refused: ${sentence} ${action}`);
    this.name = 'McpRefusal';
    this.reason = reason;
  }
}

async function logCall(deps: Deps, e: McpLogEntry): Promise<void> {
  try {
    const cur = (await deps.store.get<{ calls: McpLogEntry[] }>(K.mcpLog)) ?? { calls: [] };
    cur.calls = [e, ...cur.calls].slice(0, 20);
    await deps.store.set(K.mcpLog, cur);
  } catch { deps.log('mcp: log not written'); }
}

/** isAdmin: Jira ADMINISTER for the caller (asUser in Forge). Settings says "Jira admins always can"; the tool agrees (D6). */
export async function classifyApproval(deps: Deps, payload: any, context: any, isAdmin: () => Promise<boolean> = async () => false): Promise<string> {
  const caller = context?.principal?.accountId ?? payload?.context?.principal?.accountId;
  const key = String(payload?.issueKey ?? '').trim().toUpperCase();
  const at = new Date(deps.now()).toISOString();
  const short = typeof caller === 'string' ? caller.slice(0, 12) : 'none';
  try {
    const cfg = await getConfig(deps);
    const ledger = await deps.store.get<{ keys: string[] }>(K.ledger);
    const projects = cfg.mcpProjects ?? [...new Set((ledger?.keys ?? []).map((k) => k.split('-')[0]!))];
    const callers = await getViewers(deps);
    // Admins pass the caller check like the page does (page.ts access()); the project check still applies to them.
    if (typeof caller === 'string' && !callers.includes(caller) && await isAdmin().catch(() => false)) callers.push(caller);
    const g = checkMcpRequest({ key, callerAccountId: caller }, { projects, callers });
    if (!g.ok) {
      await logCall(deps, { at, caller: short, key: key.slice(0, 60), outcome: `refused:${g.reason}` });
      throw new McpRefusal(g.reason, g.sentence, g.action);
    }
    const row = (await readRow(deps, key)) ?? (await classifyKey(deps, key, cfg, undefined, undefined, undefined, { noRowYet: true }));
    const ans = (await answersFor(deps, [row])).get(key) ?? null;
    const p = toPageRow(row, ans);
    await logCall(deps, { at, caller: short, key, outcome: `answered:${p.verdict}` });
    return JSON.stringify({
      key: p.key, verdict: p.verdict, label: p.label, jiraCredits: p.credited, recordedVote: p.recordedVote,
      sentence: p.sentence, action: p.action, requestType: p.requestType, scannedAt: p.scannedAt,
      // D6 (hound B4): agents read the status word; a "Yes" is the person's own after-the-fact statement.
      wasThisYou: ans ? { status: ans.status === 'ratified' ? 'confirmed (self-attested)' : ans.status, by: ans.by, at: ans.at, exceptionKey: ans.exceptionKey } : null,
      evidence: row.evidence,
    });
  } catch (e) {
    if (e instanceof McpRefusal) throw e; // the gateway turns it into isError: true and keeps the message
    deps.log('mcp: unmapped failure');
    await logCall(deps, { at, caller: short, key: key.slice(0, 60), outcome: 'not_measured' });
    return 'Not measured: the tool could not read this change right now. Ask again in a minute.';
  }
}
