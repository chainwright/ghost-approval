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
  /** D11: like Forge KVS, one value holds at most 240 KiB; a larger write is refused. */
  maxValueBytes = 240 * 1024;
  // Forge KVS key format (developer.atlassian.com/platform/forge/limits-kvs-ce/, checked 2026-12-03): a key the real
  // store refuses must fail here too (D22 shipped "snap:~" keys to development and every digest write failed).
  static readonly KEY_RE = /^(?!\s+$)[a-zA-Z0-9:._\s\-#]+$/;
  private checkKey(k: string) { if (k.length > 500 || !MemStore.KEY_RE.test(k)) throw new Error(`boom: invalid KVS key ${JSON.stringify(k)}`); }
  async set(k: string, v: unknown) { this.checkKey(k); if (new TextEncoder().encode(JSON.stringify(v) ?? '').length > this.maxValueBytes) throw new Error('boom: value too large'); this.m.set(k, structuredClone(v)); }
  async del(k: string) { this.checkKey(k); this.m.delete(k); }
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

export interface FakeWrites {
  comments: Map<string, { id: string; body: any; properties?: any[] }[]>;
  issues: { key: string; fields: any }[];
  links: { type: any; inwardIssue: { key: string }; outwardIssue: { key: string } }[];
}

export interface FakeJira {
  calls: { method: string; path: string; body?: any }[];
  writes: FakeWrites;
  /** path substring → status to return once (or always with `sticky`). */
  faults: { match: string; status: number; body?: any; once?: boolean }[];
  call: (method: 'GET' | 'POST', path: string, body?: any) => Promise<HttpResult>;
}

/** D8: options for the population search. updated = newest first in key order (the search is updated DESC); status = the
 *  fixture's own last status in History; reporter = none unless given (fixtures carry no reporter). */
/** D9: people = account id → display name, served by the "reported / created / assigned" work-item search the app uses to
 *  name an account without a user-read scope. */
/** D11: updated / created = per-key times served by the population search (ISO). When `updated` holds any key, the
 *  search answers newest-updated first, as Jira does for ORDER BY updated DESC; the object may be changed after a scan. */
/** D18: rt / it = per-key request type and issue type id (default: "Request a change" 108 on 10009), so a test can put
 *  a change on a request type the last scan did not know; users = account id → display name, served by the user API
 *  (GET /rest/api/3/user, scope read:jira-user). Without `users` that call answers 404, as for an unknown account. */
export interface FakeOpts { reporter?: (key: string) => string | undefined; approvals?: Record<string, { status: number; body: any }>; status?: Record<string, string>; people?: Record<string, string>; updated?: Record<string, string>; created?: Record<string, string>; projects?: Record<string, string>; rt?: Record<string, { id: string; name: string }>; it?: Record<string, string>; users?: Record<string, string> }
export const FAKE_PROJECTS: Record<string, string> = { ENGS: '10018', ITO: '10003', HR: '10005' };
export const lastStatusOf = (fx: Fx): string | undefined => [...(fx.changelog?.values ?? [])].reverse().flatMap((e: any) => e.items ?? []).find((i: any) => i.field === 'status')?.toString ?? undefined;
export const FAKE_UPDATED_BASE = Date.parse('2026-11-29T11:00:00Z');
export const fakeUpdated = (i: number) => new Date(FAKE_UPDATED_BASE - i * 86_400_000).toISOString();

export function fakeJira(fxs: Fx[], pageSize = 20, opts: FakeOpts = {}): FakeJira {
  const by = new Map(fxs.map((f) => [f.key, f]));
  const keys = fxs.map((f) => f.key).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const fj: FakeJira = {
    calls: [], faults: [], writes: { comments: new Map(), issues: [], links: [] },
    async call(method, path, body) {
      fj.calls.push({ method, path, ...(body !== undefined ? { body } : {}) });
      const fi = fj.faults.findIndex((f) => path.includes(f.match));
      if (fi >= 0) { const f = fj.faults[fi]!; if (f.once !== false) fj.faults.splice(fi, 1); return { status: f.status, body: f.body ?? null, ...(f.status === 429 ? { retryAfter: 1 } : {}) }; }
      let m0: RegExpExecArray | null;
      if (path === '/rest/api/3/field') return { status: 200, body: FIELDS };
      m0 = /^\/rest\/api\/3\/user\?accountId=([^&]+)$/.exec(path);
      if (m0) { const id = decodeURIComponent(m0[1]!); const name = opts.users?.[id]; return name ? { status: 200, body: { accountId: id, accountType: 'atlassian', displayName: name, active: true } } : { status: 404, body: { errorMessages: ['Specified user does not exist or you do not have required permissions'] } }; }
      // D15: project key → id (Automation rules are scoped by project id).
      m0 = /^\/rest\/api\/3\/project\/([A-Z][A-Z0-9_]+)$/.exec(path);
      if (m0) { const id = (opts.projects ?? FAKE_PROJECTS)[m0[1]!]; return id ? { status: 200, body: { id, key: m0[1] } } : { status: 404, body: { errorMessages: ['No project could be found with key'] } }; }
      if (path.startsWith('/rest/servicedeskapi/servicedesk?')) return { status: 200, body: { values: [{ id: '1', projectKey: 'ENGS' }, { id: '4', projectKey: 'HR' }], isLastPage: true } };
      if (path.startsWith('/rest/servicedeskapi/servicedesk/1/requesttype')) return { status: 200, body: { values: [{ id: '108', name: 'Request a change', issueTypeId: '10009' }, { id: '72', name: 'Decommission laptop', issueTypeId: '10009' }, { id: '102', name: 'Get support', issueTypeId: '10007' }], isLastPage: true } };
      if (path.startsWith('/rest/servicedeskapi/servicedesk/4/requesttype')) return { status: 200, body: { values: [{ id: '41', name: 'Change request', issueTypeId: '10012' }], isLastPage: true } };
      if (path === '/rest/api/3/issuetype') return { status: 200, body: [{ id: '10009', name: '[System] Change', untranslatedName: '[System] Change' }, { id: '10007', name: '[System] Service request' }, { id: '10012', name: 'Change request' }, { id: '10002', name: 'Task' }] };
      m0 = /^\/rest\/api\/3\/issue\/createmeta\/([^/]+)\/issuetypes/.exec(path);
      if (m0) return m0[1] === 'EXC' || m0[1] === 'ENGS' ? { status: 200, body: { issueTypes: [{ id: '10002', name: 'Task', subtask: false }, { id: '10003', name: 'Sub-task', subtask: true }, { id: '10005', name: 'Bug', subtask: false }] } } : { status: 404, body: null };
      if (path === '/rest/api/3/search/jql' && method === 'POST' && String(body?.jql ?? '').includes('ghost-approval-exception')) {
        const pk = /project = "([^"]+)"/.exec(String(body.jql))?.[1];
        return { status: 200, body: { issues: fj.writes.issues.filter((i) => i.fields.project.key === pk && (i.fields.labels ?? []).includes('ghost-approval-exception')).map((i) => ({ key: i.key, fields: { summary: i.fields.summary } })), isLast: true } };
      }
      if (path === '/rest/api/3/search/jql' && method === 'POST' && /^reporter = "/.test(String(body?.jql ?? ''))) {
        const id = /^reporter = "([^"]+)"/.exec(String(body.jql))![1]!;
        const name = opts.people?.[id];
        return { status: 200, body: { issues: name ? [{ key: 'ENGS-1', fields: { reporter: { accountId: 'someone-else', displayName: 'Someone Else' }, creator: null, assignee: { accountId: id, displayName: name } } }] : [] } };
      }
      if (path === '/rest/api/3/issue' && method === 'POST') {
        const key = `${body.fields.project.key}-${900 + fj.writes.issues.length + 1}`;
        fj.writes.issues.push({ key, fields: body.fields });
        return { status: 201, body: { id: String(20000 + fj.writes.issues.length), key } };
      }
      if (path === '/rest/api/3/issueLink' && method === 'POST') { fj.writes.links.push(body); return { status: 201, body: null }; }
      m0 = /^\/rest\/api\/3\/issue\/([^/?]+)\/comment/.exec(path);
      if (m0) {
        const k = decodeURIComponent(m0[1]!);
        const list = fj.writes.comments.get(k) ?? [];
        if (method === 'GET') return { status: 200, body: { comments: list, total: list.length } };
        const c = { id: String(30000 + list.length + 1), body: body.body, properties: body.properties };
        fj.writes.comments.set(k, [...list, c]);
        return { status: 201, body: { id: c.id } };
      }
      m0 = /^\/rest\/api\/3\/issue\/([^/?]+)\?fields=issuelinks/.exec(path);
      if (m0) {
        const k = decodeURIComponent(m0[1]!);
        return { status: 200, body: { key: k, fields: { issuelinks: fj.writes.links.filter((l) => l.outwardIssue.key === k || l.inwardIssue.key === k).map((l) => (l.outwardIssue.key === k ? { inwardIssue: l.inwardIssue } : { outwardIssue: l.outwardIssue })) } } };
      }
      if (path === '/rest/api/3/search/jql' && method === 'POST') {
        const start = body?.nextPageToken ? Number(body.nextPageToken) : 0;
        const upd = (k: string) => opts.updated?.[k] ?? fakeUpdated(keys.indexOf(k));
        const order = opts.updated && Object.keys(opts.updated).length ? [...keys].sort((x, y) => Date.parse(upd(y)) - Date.parse(upd(x))) : keys;
        const size = Math.min(pageSize, Number(body?.maxResults ?? pageSize));
        const page = order.slice(start, start + size);
        const next = start + size < order.length ? String(start + size) : undefined;
        return { status: 200, body: { issues: page.map((k) => {
          const fx = by.get(k)!; const st = opts.status?.[k] ?? lastStatusOf(fx); const rep = opts.reporter?.(k);
          return { key: k, fields: {
            customfield_10010: fx.expectedClass === 'no-record' && fx.approvals.status === 404 ? null : { requestType: opts.rt?.[k] ?? { id: '108', name: 'Request a change' } },
            updated: upd(k), ...(opts.created?.[k] ? { created: opts.created[k] } : {}), ...(st ? { status: { name: st } } : {}), ...(rep ? { reporter: { accountId: rep } } : {}),
          } };
        }), ...(next ? { nextPageToken: next } : { isLast: true }) } };
      }
      let m = /^\/rest\/servicedeskapi\/request\/([^/]+)\/approval/.exec(path);
      if (m) { const k = decodeURIComponent(m[1]!); if (opts.approvals?.[k]) return opts.approvals[k]!; const f = by.get(k); return f ? asAppBody(f) : { status: 404, body: { errorMessage: 'Issue does not exist' } }; }
      m = /^\/rest\/api\/3\/issue\/([^/]+)\/changelog/.exec(path);
      if (m) { const f = by.get(decodeURIComponent(m[1]!)); return f ? { status: 200, body: { values: f.changelog.values, isLast: true } } : { status: 404, body: null }; }
      m = /^\/rest\/api\/3\/issue\/([^/?]+)\?/.exec(path);
      if (m) { const f = by.get(decodeURIComponent(m[1]!)); return f ? { status: 200, body: { key: f.key, fields: { customfield_10010: { requestType: opts.rt?.[f.key] ?? { id: '108', name: 'Request a change' } }, issuetype: { id: opts.it?.[f.key] ?? '10009' }, created: '2026-11-29T05:00:00.000-0600' } } } : { status: 404, body: null }; }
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
