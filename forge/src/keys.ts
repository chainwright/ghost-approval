// Storage layout (Forge KVS, one namespace per install). Keys are short and prefix-queryable.
export const K = {
  fields: 'cfg:fields',          // FieldIds, cached 24 h
  config: 'cfg:scan',            // ScanConfig (admin-set)
  viewers: 'cfg:viewers',        // { accountIds: string[] } (admin-set allow-list)
  scanState: 'scan:state',       // ScanState (resumable)
  ledger: 'scan:ledger',         // { scanId, at, keys: string[] }
  health: 'health',              // Health record (About block)
  trigger: 'health:trigger',     // trigger counters
  snap: (key: string) => `snap:${key}`,
  row: (key: string) => `row:${key}`,
  rowPrefix: 'row:',
} as const;
