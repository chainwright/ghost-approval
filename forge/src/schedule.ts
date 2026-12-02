// The hourly scheduled trigger's body, with injected deps so it runs in tests (index.ts only wires the real ones).
// Each run is recorded (proof the hourly re-check fires), then the personal-data report (once per 7 days), then the
// re-check of every row. D20: the re-check runs thrifty (scan.ts runScan): it reads Jira as before and stores only
// what changed.
import type { Deps } from './ports.ts';
import { K } from './keys.ts';
import { runScan, type ScanProgress } from './scan.ts';
import { reportCycle } from './privacy.ts';
import type { ScheduleHealth } from './page.ts';

export const SCHEDULE_BUDGET_MS = 800_000;

export async function scheduledRun(deps: Deps): Promise<ScanProgress> {
  const start = new Date(deps.now()).toISOString();
  const h = (await deps.store.get<ScheduleHealth>(K.schedule)) ?? { runs: 0 };
  h.runs += 1; h.lastStartAt = start; h.firstRunAt = h.firstRunAt ?? start;
  h.recent = [start, ...(h.recent ?? [])].slice(0, 24);
  await deps.store.set(K.schedule, h);
  // D19: personal data reporting, once per 7 days, before the scan: a row dropped because its account was closed or
  // updated is read again from Jira by the scan below. Never throws; without the scope it calls nothing.
  await reportCycle(deps).catch(() => undefined);
  const p = await runScan(deps, { budgetMs: SCHEDULE_BUDGET_MS, force: false, thrifty: true });
  h.lastEndAt = new Date(deps.now()).toISOString();
  h.last = { phase: p.phase, done: p.done, total: p.total };
  await deps.store.set(K.schedule, h);
  deps.log('schedule: run', { run: h.runs, start, end: h.lastEndAt, phase: p.phase, done: p.done, total: p.total });
  return p;
}
