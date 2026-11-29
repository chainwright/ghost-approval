// Forge entry points. Thin: each handler wires the real deps into a tested module and never lets a raw error out.
import ResolverModule from '@forge/resolver';
// The bundle is CommonJS; @forge/resolver's class sits on `.default` of its exports object.
const Resolver: typeof ResolverModule = (ResolverModule as any).default ?? ResolverModule;
import { forgeDeps, viewerIsAdmin } from './forge.ts';
import { handleUpdated } from './snapshot.ts';
import { classifyKey, getConfig, runScan } from './scan.ts';
import { pageData, panelData, scanNow, setPeriod, setViewers, type Viewer } from './page.ts';
import { classifyApproval } from './mcp.ts';

const GENERIC = { error: true, sentence: 'Something went wrong on our side. Nothing was changed.', action: 'Reload the page; if it repeats, the hourly re-check keeps the results current.' };

function viewer(ctx: any): Viewer {
  return { accountId: ctx?.accountId, isAdmin: viewerIsAdmin };
}

async function safe<T>(name: string, fn: () => Promise<T>): Promise<T | typeof GENERIC> {
  try { return await fn(); } catch (e) {
    forgeDeps.log(`${name}: unmapped failure`, { name: (e as { name?: string })?.name ?? 'unknown' });
    return GENERIC;
  }
}

const page = new Resolver();
page.define('getPage', (req) => safe('getPage', () => pageData(forgeDeps, viewer(req.context))));
page.define('scanNow', (req) => safe('scanNow', () => scanNow(forgeDeps, viewer(req.context), (req.payload as any)?.force === true)));
page.define('setViewers', (req) => safe('setViewers', () => setViewers(forgeDeps, viewer(req.context), (req.payload as any)?.accountIds)));
page.define('setPeriod', (req) => safe('setPeriod', () => setPeriod(forgeDeps, viewer(req.context), (req.payload as any)?.periodDays)));
export const pageResolver = page.getDefinitions();

const panel = new Resolver();
panel.define('getPanel', (req) => safe('getPanel', () => panelData(forgeDeps, viewer(req.context), (req.context as any)?.extension?.issue?.key)));
export const panelResolver = panel.getDefinitions();

/** avi:jira:updated:issue → snapshot; on a stored snapshot, re-classify that change right away (fast path). */
export async function onIssueUpdated(event: any): Promise<void> {
  const r = await handleUpdated(event, forgeDeps);
  if (r.outcome === 'stored' && r.key) {
    await safe('fastPath', async () => classifyKey(forgeDeps, r.key!, await getConfig(forgeDeps)));
  }
}

/** Hourly: re-check every row of the population (a lost trigger never leaves a green row). */
export async function onSchedule(): Promise<void> {
  await safe('schedule', async () => {
    let p = await runScan(forgeDeps, { budgetMs: 800_000, force: false });
    forgeDeps.log('schedule: scan', p);
    return p;
  });
}

export async function mcpClassify(payload: any, context: any): Promise<string> {
  return classifyApproval(forgeDeps, payload, context);
}
