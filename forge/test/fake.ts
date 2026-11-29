// Test-only fakes: an in-memory store and a fake Jira that serves the 45 real fixture records (no network).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { Deps, HttpResult, Store } from '../src/ports.ts';

export const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures');

export interface Fx { file: string; key: string; expectedClass: 'ghost' | 'hand' | 'app' | 'no-record'; approvals: { status: number; body: any }; changelog: { values: any[] }; event?: any; asAppView?: any }

export function loadFixtures(): Fx[] {
  const index = JSON.parse(readFileSync(join(FIXTURE_DIR, 'INDEX.json'), 'utf8')) as { fixtures: { file: string }[] };
  return index.fixtures.map((f) => ({ file: f.file, ...JSON.parse(readFileSync(join(FIXTURE_DIR, f.file), 'utf8')) }));
}

export class MemStore implements Store {
  m = new Map<string, any>();
  failNext = false;
  async get(k: string) { if (this.failNext) { this.failNext = false; throw new Error('boom: raw storage error text'); } const v = this.m.get(k); return v === undefined ? undefined : structuredClone(v); }
  async set(k: string, v: unknown) { this.m.set(k, structuredClone(v)); }
  async del(k: string) { this.m.delete(k); }
  async list(p: string) { return [...this.m.entries()].filter(([k]) => k.startsWith(p)).map(([key, value]) => ({ key, value: structuredClone(value) })); }
}

/** The approvals body the app would get asApp: the D1 asApp view where measured, else the admin view. */
export function asAppBody(fx: Fx): { status: number; body: any } {
  const a = fx.asAppView;
  if (!a) return fx.approvals;
  if (a.status !== 200) return { status: a.status, body: a.body };
  const admin = fx.approvals.body?.values ?? [];
  return { status: 200, body: { size: a.size, values: a.values.map((v: any) => ({
    id: v.id, name: v.name, finalDecision: v.finalDecision,
    approvers: v.approvers.map(([accountId, approverDecision]: [string, string]) => ({ approver: { accountId }, approverDecision })),
    ...(admin.find((s: any) => s.id === v.id)?.completedDate ? { completedDate: admin.find((s: any) => s.id === v.id).completedDate } : {}),
  })) } };
}

/** Raw avi:jira:updated:issue payload rebuilt from a fixture's saved event (approvals in customFields, as measured). */
export function rawEvent(fx: Fx): any {
  const e = fx.event;
  const step = (e.approvalsField ?? []).find((s: any) => s.completedDate);
  return {
    issue: { key: fx.key }, atlassianId: e.atlassianId, associatedUsers: e.associatedUsers, selfGenerated: e.selfGenerated,
    changelog: e.changelog, customFieldsStatus: 'INCLUDED', customFields: { customfield_10026: e.approvalsField },
    timestamp: step ? step.completedDate.epochMillis + 400 : 0,
  };
}

export const FIELDS = [
  { id: 'customfield_10026', name: 'Approvals', schema: { type: 'sd-approvals', custom: 'com.atlassian.servicedesk.approvals-plugin:sd-approvals' } },
  { id: 'customfield_10010', name: 'Request Type', schema: { type: 'sd-customerrequesttype', custom: 'com.atlassian.servicedesk:vp-origin' } },
  { id: 'customfield_10003', name: 'Approvers', schema: { type: 'array', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:multiuserpicker' } },
  { id: 'customfield_10080', name: 'Approver groups', schema: { type: 'array', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:multigrouppicker' } },
  { id: 'summary', name: 'Summary', schema: { type: 'string', system: 'summary' } },
];

export interface FakeJira {
  calls: { method: string; path: string }[];
  /** path substring → status to return once (or always with `sticky`). */
  faults: { match: string; status: number; body?: any; once?: boolean }[];
  call: (method: 'GET' | 'POST', path: string, body?: any) => Promise<HttpResult>;
}

export function fakeJira(fxs: Fx[], pageSize = 20): FakeJira {
  const by = new Map(fxs.map((f) => [f.key, f]));
  const keys = fxs.map((f) => f.key).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const fj: FakeJira = {
    calls: [], faults: [],
    async call(method, path, body) {
      fj.calls.push({ method, path });
      const fi = fj.faults.findIndex((f) => path.includes(f.match));
      if (fi >= 0) { const f = fj.faults[fi]!; if (f.once !== false) fj.faults.splice(fi, 1); return { status: f.status, body: f.body ?? null, ...(f.status === 429 ? { retryAfter: 1 } : {}) }; }
      if (path === '/rest/api/3/field') return { status: 200, body: FIELDS };
      if (path.startsWith('/rest/servicedeskapi/servicedesk?')) return { status: 200, body: { values: [{ id: '1' }], isLastPage: true } };
      if (path.startsWith('/rest/servicedeskapi/servicedesk/1/requesttype')) return { status: 200, body: { values: [{ issueTypeId: '10009' }, { issueTypeId: '10007' }], isLastPage: true } };
      if (path === '/rest/api/3/issuetype') return { status: 200, body: [{ id: '10009', name: '[System] Change' }, { id: '10007', name: '[System] Service request' }, { id: '10012', name: 'Change request' }] };
      if (path === '/rest/api/3/search/jql' && method === 'POST') {
        const start = body?.nextPageToken ? Number(body.nextPageToken) : 0;
        const page = keys.slice(start, start + pageSize);
        const next = start + pageSize < keys.length ? String(start + pageSize) : undefined;
        return { status: 200, body: { issues: page.map((k) => ({ key: k, fields: { customfield_10010: by.get(k)!.expectedClass === 'no-record' && by.get(k)!.approvals.status === 404 ? null : { requestType: { id: '108', name: 'Request a change' } } } })), ...(next ? { nextPageToken: next } : { isLast: true }) } };
      }
      let m = /^\/rest\/servicedeskapi\/request\/([^/]+)\/approval/.exec(path);
      if (m) { const f = by.get(decodeURIComponent(m[1]!)); return f ? asAppBody(f) : { status: 404, body: { errorMessage: 'Issue does not exist' } }; }
      m = /^\/rest\/api\/3\/issue\/([^/]+)\/changelog/.exec(path);
      if (m) { const f = by.get(decodeURIComponent(m[1]!)); return f ? { status: 200, body: { values: f.changelog.values, isLast: true } } : { status: 404, body: null }; }
      m = /^\/rest\/api\/3\/issue\/([^/?]+)\?/.exec(path);
      if (m) { const f = by.get(decodeURIComponent(m[1]!)); return f ? { status: 200, body: { key: f.key, fields: { customfield_10010: { requestType: { id: '108', name: 'Request a change' } } } } } : { status: 404, body: null }; }
      return { status: 418, body: { errorMessage: 'unexpected path in fake: ' + path } };
    },
  };
  return fj;
}

export function deps(jira: FakeJira, store = new MemStore(), tick = 5): Deps & { store: MemStore; logs: string[] } {
  let t = Date.parse('2026-11-29T12:00:00Z');
  const logs: string[] = [];
  return {
    jira: async (m, p, b) => { t += tick; return jira.call(m, p, b); },
    store, now: () => t, log: (msg) => { logs.push(msg); }, sleep: async (ms) => { t += ms; }, logs,
  };
}
