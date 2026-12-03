// Storage layout (Forge KVS, one namespace per install). Keys are short and prefix-queryable.
export const K = {
  fields: 'cfg:fields',          // FieldIds, cached 24 h
  config: 'cfg:scan',            // ScanConfig (admin-set)
  viewers: 'cfg:viewers',        // { accountIds: string[] } (admin-set allow-list)
  scanState: 'scan:state',       // ScanState (resumable); D12: without the queue
  scanQueue: (scanId: string, i: number) => `scan:q:${scanId}:${i}`, // D12: the scan's queue, cut by size (KVS value limit)
  scanQueuePrefix: 'scan:q:',
  seen: (scanId: string, from: number) => `scan:seen:${scanId}:${from}`, // D20: read marks of the hourly run (scan.ts SeenPart): changes read again and found unchanged
  seenPrefix: 'scan:seen:',
  // D22: kept under the snapshots' prefix on purpose, so the hourly run gets snapshots, digests and dirty marks with one
  // query (Forge meters a read that finds nothing as 1 KB). Work item keys never start with "#" (and "~" is not a valid KVS key character).
  snapMeta: 'snap:#',
  sums: 'snap:#sums',            // D22: RowSums, a digest of every row as the hourly run last found it (scan.ts), so it reads no row to compare
  rowDirty: (key: string) => `snap:#dirty:${key}`, // D22: { at }: a row written or removed by anything but the hourly run; its digest is not trusted
  rowDirtyPrefix: 'snap:#dirty:',
  ledger: 'scan:ledger',         // { scanId, at, keys: string[] }
  health: 'health',              // Health record (About block)
  trigger: 'health:trigger',     // trigger counters
  schedule: 'health:schedule',   // scheduled-trigger runs (proof the hourly re-check fires)
  mcpLog: 'health:mcp',
  privacy: 'health:privacy',     // D19: PrivacyState, the last personal-data report to Atlassian (privacy.ts)
  live: 'health:live',           // D6: last change classified at the approval moment (the page polls it to flip live)          // last rovo:mcp calls: time, caller (shortened), key, outcome
  catalog: 'cfg:catalog',        // request-type catalogue, cached 1 h (Settings + population)
  catalogAt: 'cfg:catalog:at',   // D20: { at } when the catalogue was last read from Jira and found unchanged (the catalogue itself is not written again)
  liveAsk: 'live:asked',         // D18: { asked: {requestTypeId: time}, reads: time[] } bound on catalogue reads by the live path
  snap: (key: string) => `snap:${key}`,
  answer: (key: string) => `ans:${key}`,       // "Was this you?" answer + write-back progress
  answerLock: (key: string) => `ans-lock:${key}`,
  answerPrefix: 'ans:',
  row: (key: string) => `row:${key}`,
  rowPrefix: 'row:',
  managers: 'cfg:managers',      // D9: { accountIds: string[] } change managers who may record dispositions (admin-set)
  people: 'people',              // D9: { names: { [accountId]: displayName } } names looked up for "frozen by" / "disposition by"
  disp: (key: string) => `disp:${key}`,        // D9: change-manager disposition of an exception row
  dispPrefix: 'disp:',
  rules: 'cfg:rules',            // D15: RulesState, the rules a Jira admin loaded from Automation's export file (approve/decline rules only)
  freezeIndex: 'frz-index',      // D7: { freezes: FreezeMeta[] } newest first (≤ 20)
  freezeChunk: (id: string, i: number) => `frz:${id}:${i}`, // D7: frozen rows, 400 per value (KVS value limit)
} as const;
