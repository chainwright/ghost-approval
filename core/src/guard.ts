// Claim C7: the rovo:mcp tool refuses keys and callers that are off the admin's allow-list. Pure; the Forge layer passes the lists.
export interface McpAllowList {
  /** Project keys the tool may answer about (e.g. ["ENGS", "ITO"]). Empty = none. */
  projects: readonly string[];
  /** accountIds allowed to call the tool. Empty = none. */
  callers: readonly string[];
}

export type McpGuardResult =
  | { ok: true }
  | { ok: false; reason: 'bad_key' | 'key_off_list' | 'caller_off_list'; sentence: string; action: string };

const KEY = /^([A-Z][A-Z0-9_]{0,49})-([1-9]\d{0,9})$/;

export function checkMcpRequest(req: { key: unknown; callerAccountId: unknown }, allow: McpAllowList): McpGuardResult {
  if (typeof req.callerAccountId !== 'string' || !allow.callers.includes(req.callerAccountId)) {
    return { ok: false, reason: 'caller_off_list', sentence: 'This caller is not allowed to ask the Ghost Approval tool.', action: 'Ask a Jira admin to add your account to the tool allow-list.' };
  }
  const m = typeof req.key === 'string' ? KEY.exec(req.key) : null;
  if (!m) return { ok: false, reason: 'bad_key', sentence: 'That is not a work item key.', action: 'Ask again with a key such as CHG-212.' };
  if (!allow.projects.includes(m[1]!)) {
    return { ok: false, reason: 'key_off_list', sentence: 'The tool does not answer for this project.', action: 'Ask a Jira admin to add the project to the tool allow-list.' };
  }
  return { ok: true };
}
