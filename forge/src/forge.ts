// Real implementations of the ports: Jira asApp via @forge/api, storage via @forge/kvs. Nothing else in src imports Forge.
import { asApp, asUser, assumeTrustedRoute } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import type { Deps, HttpResult, JiraCall, Store } from './ports.ts';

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

export const forgeDeps: Deps = {
  jira: jiraAsApp,
  store: kvsStore,
  now: () => Date.now(),
  log: (msg, data) => console.log(`[ghost] ${msg}`, data === undefined ? '' : JSON.stringify(data)),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};
