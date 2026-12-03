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
  /** D13: which deploy is answering (commit of the code, Forge environment, Forge app version). Absent in tests. */
  stamp?: () => Partial<DeployStamp>;
  /** D19: Atlassian's personal data reporting API (POST /app/report-accounts through @forge/api). Present only on a
   *  deploy whose manifest asks for the scope report:personal-data; absent in most tests. May throw (a refused call). */
  reportPersonalData?: (accounts: { accountId: string; updatedAt: string }[]) => Promise<PersonalDataUpdate[]>;
}
export interface PersonalDataUpdate { accountId: string; status: 'closed' | 'updated' }

export const APP_BUILD = '0.20.0-d20';

/** D13 (r4 tie-break: one build name covered two production deploys, 2.12.0 and 2.13.0, with different first-run code).
 *  The footer names the build, the short commit the deploy was built from, and the Forge environment with its app
 *  version, so two deploys never share one label. commit comes from scripts/stamp.mjs at deploy time; env and version
 *  from Forge's own app context at run time. A part that is not known is said as "unknown", never guessed. */
export interface DeployStamp { commit: string; env: string; version: string; line: string }
const ENV_WORDS: Record<string, string> = { PRODUCTION: 'prod', DEVELOPMENT: 'dev', STAGING: 'staging' };
export function deployStamp(build: string, s: Partial<DeployStamp> | undefined): DeployStamp {
  const clean = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v) ? v : '');
  const commit = clean(s?.commit, /^[0-9a-f]{7,40}(\+dirty)?$/) || 'commit unknown';
  const envRaw = clean(s?.env, /^[A-Za-z_-]{1,30}$/);
  const env = envRaw ? ENV_WORDS[envRaw.toUpperCase()] ?? envRaw.toLowerCase() : 'environment unknown';
  const version = clean(s?.version, /^\d+\.\d+\.\d+$/) || 'version unknown';
  return { commit, env, version, line: `${build} · ${commit} · ${env} ${version}` };
}
