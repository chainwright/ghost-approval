// Forge entry points. Thin: each handler wires the real deps into a tested module and never lets a raw error out.
import ResolverModule from '@forge/resolver';
// The bundle is CommonJS; @forge/resolver's class sits on `.default` of its exports object.
const Resolver: typeof ResolverModule = (ResolverModule as any).default ?? ResolverModule;
import { forgeDeps, viewerIsAdmin } from './forge.ts';
import { handleUpdated } from './snapshot.ts';
import { classifyLive, liveGate, runScan, type ScanState } from './scan.ts';
import { panelData, pulse, rowDetail, scanNow, setPeriod, setViewers, type ScheduleHealth, type Viewer } from './page.ts';
import { getSettings, saveSettings } from './settings.ts';
import { answerGhost, answerHow } from './loop.ts';
import { setDisposition } from './disposition.ts';
import { K } from './keys.ts';
import { classifyApproval } from './mcp.ts';
import { exportFreeze, freezePopulation, getFreeze, pageWithFreeze } from './freeze.ts';
import { clearRules, loadRules } from './rules.ts';
import { reportCycle } from './privacy.ts';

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
page.define('getPage', (req) => safe('getPage', () => pageWithFreeze(forgeDeps, viewer(req.context), (req.payload as any) ?? {})));
page.define('freeze', (req) => safe('freeze', () => freezePopulation(forgeDeps, viewer(req.context), (req.payload as any) ?? {})));
page.define('getFreeze', (req) => safe('getFreeze', () => getFreeze(forgeDeps, viewer(req.context), (req.payload as any)?.id)));
page.define('exportFreeze', (req) => safe('exportFreeze', () => exportFreeze(forgeDeps, viewer(req.context), (req.payload as any) ?? {})));
page.define('scanNow', (req) => safe('scanNow', () => scanNow(forgeDeps, viewer(req.context), (req.payload as any)?.force === true)));
page.define('setViewers', (req) => safe('setViewers', () => setViewers(forgeDeps, viewer(req.context), (req.payload as any)?.accountIds)));
page.define('setPeriod', (req) => safe('setPeriod', () => setPeriod(forgeDeps, viewer(req.context), (req.payload as any)?.periodDays)));
page.define('getSettings', (req) => safe('getSettings', () => getSettings(forgeDeps, viewer(req.context))));
page.define('saveSettings', (req) => safe('saveSettings', () => saveSettings(forgeDeps, viewer(req.context), (req.payload as any) ?? {})));
page.define('getPulse', (req) => safe('getPulse', () => pulse(forgeDeps, viewer(req.context))));
page.define('setDisposition', (req) => safe('setDisposition', () => setDisposition(forgeDeps, viewer(req.context), (req.payload as any) ?? {})));
page.define('getRow', (req) => safe('getRow', () => rowDetail(forgeDeps, viewer(req.context), (req.payload as any)?.key)));
// D15: the Automation rules a Jira admin loads from Automation's own export file (apps cannot read rules themselves).
page.define('loadRules', (req) => safe('loadRules', () => loadRules(forgeDeps, viewer(req.context), (req.payload as any) ?? {})));
page.define('clearRules', (req) => safe('clearRules', () => clearRules(forgeDeps, viewer(req.context))));
export const pageResolver = page.getDefinitions();

const panel = new Resolver();
panel.define('getPanel', (req) => safe('getPanel', () => panelData(forgeDeps, viewer(req.context), (req.context as any)?.extension?.issue?.key)));
panel.define('answer', (req) => safe('answer', () => answerGhost(forgeDeps, { accountId: (req.context as any)?.accountId }, (req.context as any)?.extension?.issue?.key, (req.payload as any)?.answer, (req.payload as any)?.note)));
panel.define('answerHow', (req) => safe('answerHow', () => answerHow(forgeDeps, { accountId: (req.context as any)?.accountId }, (req.context as any)?.extension?.issue?.key, (req.payload as any)?.choice, (req.payload as any)?.text)));
export const panelResolver = panel.getDefinitions();

/** avi:jira:updated:issue → snapshot; then classify that change at the approval moment and admit it to the population
 *  (D6), so the open page flips without waiting for the hourly run. D18: the gate and the live path no longer need the
 *  last scan to have known the change's request type; when the population changed, the live path starts its scan with
 *  what is left of this invocation (the function may run 25 s), and the page or the hourly run finishes a long one. */
const LIVE_INVOCATION_MS = 17_000;
export async function onIssueUpdated(event: any): Promise<void> {
  const t0 = forgeDeps.now();
  const r = await handleUpdated(event, forgeDeps);
  if (!r.key) return;
  const state = await forgeDeps.store.get<ScanState>(K.scanState).catch(() => undefined);
  const go = await liveGate(forgeDeps, r.outcome, event, state).catch(() => false);
  if (go) await safe('livePath', () => classifyLive(forgeDeps, r.key!, { scanBudgetMs: Math.max(0, LIVE_INVOCATION_MS - (forgeDeps.now() - t0)) }));
}

/** Hourly: re-check every row of the population (a lost trigger never leaves a green row). Each run is recorded. */
export async function onSchedule(): Promise<void> {
  const start = new Date(forgeDeps.now()).toISOString();
  await safe('schedule', async () => {
    const h = (await forgeDeps.store.get<ScheduleHealth>(K.schedule)) ?? { runs: 0 };
    h.runs += 1; h.lastStartAt = start; h.firstRunAt = h.firstRunAt ?? start;
    h.recent = [start, ...(h.recent ?? [])].slice(0, 24);
    await forgeDeps.store.set(K.schedule, h);
    // D19: personal data reporting, once per 7 days, before the scan: a row dropped because its account was closed or
    // updated is read again from Jira by the scan below. Never throws; without the scope it calls nothing.
    await reportCycle(forgeDeps).catch(() => undefined);
    const p = await runScan(forgeDeps, { budgetMs: 800_000, force: false });
    h.lastEndAt = new Date(forgeDeps.now()).toISOString();
    h.last = { phase: p.phase, done: p.done, total: p.total };
    await forgeDeps.store.set(K.schedule, h);
    forgeDeps.log('schedule: run', { run: h.runs, start, end: h.lastEndAt, phase: p.phase, done: p.done, total: p.total });
    return p;
  });
}

export async function mcpClassify(payload: any, context: any): Promise<string> {
  return classifyApproval(forgeDeps, payload, context, viewerIsAdmin);
}
