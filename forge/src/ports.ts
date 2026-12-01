// The only two things the shell talks to: Jira (as the app) and the app's own storage. Injected, so every handler
// runs in tests with fakes and no network. The real implementations live in forge.ts.

export interface HttpResult {
  /** HTTP status; 0 = no answer (network error, timeout). */
  status: number;
  body: any;
  /** Seconds, from Retry-After on a 429. */
  retryAfter?: number;
}

/** Never throws: a failure is a status, never an error object reaching the UI (claim C8). */
export type JiraCall = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<HttpResult>;

export interface Store {
  get<T = any>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  list<T = any>(prefix: string): Promise<{ key: string; value: T }[]>;
}

export interface Deps {
  jira: JiraCall;
  store: Store;
  now: () => number;
  /** Internal log only (Forge logs). Reason codes and statuses, never shown to users. */
  log: (msg: string, data?: unknown) => void;
  sleep: (ms: number) => Promise<void>;
}

export const APP_BUILD = '0.12.0-d12';
