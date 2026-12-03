// Real implementations of the ports: Jira asApp via @forge/api, storage via @forge/kvs. Nothing else in src imports Forge.
import { asApp, asUser, assumeTrustedRoute, getAppContext, privacy } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import type { Deps, HttpResult, JiraCall, Store } from './ports.ts';
import { canReport } from './privacy.ts';

async function read(res: any): Promise<HttpResult> {
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  const ra = Number(res.headers?.get?.('retry-after'));
  return { status: res.status, body, ...(Number.isFinite(ra) && ra > 0 ? { retryAfter: ra } : {}) };
}

export const jiraAsApp: JiraCall = async (method, path, body) => {
  try {
    const res = await asApp().requestJira(assumeTrustedRoute(path), {
      method,
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return await read(res);
  } catch {
    return { status: 0, body: null };
  }
};

/** Global permission ADMINISTER for the viewer (asUser). A Guest's asUser calls fail → false. */
export async function viewerIsAdmin(): Promise<boolean> {
  try {
    const res = await asUser().requestJira(assumeTrustedRoute('/rest/api/3/mypermissions?permissions=ADMINISTER'), { headers: { Accept: 'application/json' } });
    if (res.status !== 200) return false;
    const j: any = await res.json();
    return j?.permissions?.ADMINISTER?.havePermission === true;
  } catch {
    return false;
  }
}

export const kvsStore: Store = {
  async get(key) { return (await kvs.get(key)) as any; },
  async set(key, value) { await kvs.set(key, value as any); },
  async del(key) { await kvs.delete(key); },
  async list(prefix) {
    const out: { key: string; value: any }[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 200; i++) {
      let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
      if (cursor) q = q.cursor(cursor);
      const page = await q.getMany();
      out.push(...(page.results as any[]));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    return out;
  },
};

// D13: the deploy stamp. The commit is written by scripts/stamp.mjs into src/gen/stamp.json just before `forge deploy`
// (the bundle requires it at its own side as ./stamp.json; the file is not in git, so the commit that holds the code can
// be named). Environment and app version are Forge's own, read at run time.
declare const require: (id: string) => any;
function builtFrom(): string | undefined {
  try { const s = require('./stamp.json'); return typeof s?.commit === 'string' ? s.commit : undefined; } catch { return undefined; }
}
const COMMIT = builtFrom();
// D19: the scopes of the manifest this deploy was made from (scripts/stamp.mjs copies them into stamp.json). Atlassian's
// personal data reporting needs the scope report:personal-data; the port exists only on a deploy that has it, so an
// install without it never calls an API it has no scope for.
function builtScopes(): string[] {
  try { const s = require('./stamp.json'); return Array.isArray(s?.scopes) ? s.scopes.map(String) : []; } catch { return []; }
}
const CAN_REPORT = canReport(builtScopes()); // true when the list has 'report:personal-data' (D21: it does)
function forgeStamp(): { commit?: string; env?: string; version?: string } {
  try { const c = getAppContext(); return { ...(COMMIT ? { commit: COMMIT } : {}), env: String(c.environmentType ?? ''), version: String(c.appVersion ?? '') }; }
  catch { return COMMIT ? { commit: COMMIT } : {}; }
}

export const forgeDeps: Deps = {
  stamp: forgeStamp,
  jira: jiraAsApp,
  store: kvsStore,
  now: () => Date.now(),
  log: (msg, data) => console.log(`[ghost] ${msg}`, data === undefined ? '' : JSON.stringify(data)),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  ...(CAN_REPORT ? { reportPersonalData: (accounts) => privacy.reportPersonalData(accounts) as Promise<any> } : {}),
};
