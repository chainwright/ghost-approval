// Loads the 45 real records in ../../fixtures and turns them into classifier inputs. Test-only (uses node:fs).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import type { ApprovalStep, ApprovalsRead, ChangelogEntry, UpdatedIssueEvent } from '../src/jira.ts';
import type { FixtureClass } from './expect.ts';
import type { RawChangeRecords, VerdictClass } from '../src/types.ts';
import { inferStepType } from '../src/classify.ts';

export const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures');

export interface Fixture {
  file: string;
  key: string;
  expectedClass: FixtureClass;
  how: string;
  origin: string;
  noRecordKind?: '404-vpOriginMissing' | '200-empty';
  approvals: { status: number; body: any };
  changelog: { values: ChangelogEntry[] };
  event?: UpdatedIssueEvent;
  asAppView?: { status: number; size: number | null; values: { id: string; name: string; finalDecision: ApprovalStep['finalDecision']; approvers: [string, ApprovalStep['finalDecision']][] }[]; body: any };
}

export function loadFixtures(): Fixture[] {
  const index = JSON.parse(readFileSync(join(FIXTURE_DIR, 'INDEX.json'), 'utf8')) as { total: number; fixtures: { file: string }[] };
  return index.fixtures.map((f) => ({ file: f.file, ...JSON.parse(readFileSync(join(FIXTURE_DIR, f.file), 'utf8')) }) as Fixture);
}

function readFrom(status: number, body: any, view: 'admin-rest' | 'asApp', steps: ApprovalStep[] | undefined): ApprovalsRead {
  if (status === 200) return { kind: 'ok', status: 200, steps: steps ?? [], view };
  const i18nKey: string | undefined = body?.i18nErrorMessage?.i18nKey;
  if (status === 404 && i18nKey === 'sd.customerview.error.vpOriginMissing') return { kind: 'no-request-type', status: 404, i18nKey };
  return i18nKey ? { kind: 'error', status, i18nKey } : { kind: 'error', status };
}

export function adminRead(fx: Fixture): ApprovalsRead {
  return readFrom(fx.approvals.status, fx.approvals.body, 'admin-rest', fx.approvals.body?.values);
}

export function asAppRead(fx: Fixture): ApprovalsRead | undefined {
  const a = fx.asAppView;
  if (!a) return undefined;
  const steps: ApprovalStep[] = a.values.map((v) => ({
    id: v.id, name: v.name, finalDecision: v.finalDecision,
    approvers: v.approvers.map(([accountId, approverDecision]) => ({ approver: { accountId }, approverDecision })),
    // asApp view in D1 kept no dates; the step's completedDate is the same record, taken from the admin read.
    ...completed(fx, v.id),
  }));
  return readFrom(a.status, a.body, 'asApp', steps);
}

function completed(fx: Fixture, id: string): Partial<ApprovalStep> {
  const s = (fx.approvals.body?.values as ApprovalStep[] | undefined)?.find((x) => x.id === id);
  return s?.completedDate ? { completedDate: s.completedDate } : {};
}

export type Variant = 'app-realistic' | 'admin' | 'asApp-only' | 'asApp-simulated';

/**
 * app-realistic (default, the confusion table): what the Forge app would hold. Re-read = asApp view where D1 measured one,
 *   else the admin read (spikes 4-5, CDE2 have admin views only); snapshot = trigger payload where saved.
 * admin: admin read + snapshot.   asApp-only: asApp read, no snapshot (trigger lost, PLAN §9.3).
 */
export function rawFor(fx: Fixture, variant: Variant = 'app-realistic'): RawChangeRecords {
  const raw: RawChangeRecords = { key: fx.key, changelog: fx.changelog.values };
  const asApp = asAppRead(fx);
  if (variant === 'asApp-simulated') {
    // D1 Q1 rule applied to the admin read: on group steps an asApp read lists only approvers who decided. No snapshot.
    const a = asApp ?? adminRead(fx);
    const group = inferStepType(fx.changelog.values) === 'group';
    raw.approvals = a.kind === 'ok' && !asApp
      ? { ...a, view: 'asApp', steps: a.steps.map((s) => ({ ...s, approvers: group ? s.approvers.filter((x) => x.approverDecision !== 'pending') : s.approvers })) }
      : a;
    raw.requestType = { present: fx.noRecordKind !== '404-vpOriginMissing' };
    return raw;
  }
  if (variant === 'admin') raw.approvals = adminRead(fx);
  else if (variant === 'asApp-only') { if (asApp) raw.approvals = asApp; }
  else raw.approvals = asApp ?? adminRead(fx);
  if (variant !== 'asApp-only' && fx.event) raw.event = fx.event;
  raw.requestType = { present: fx.noRecordKind !== '404-vpOriginMissing' };
  return raw;
}

export { expectedVerdicts } from './expect.ts';
export type { VerdictClass };
