import type { VerdictClass } from '../src/types.ts';
/** Fixture ground truth: how the approval was really made in the spike (not a classifier output). */
export type FixtureClass = 'ghost' | 'hand' | 'app' | 'no-record';
export const expectedVerdicts: Record<FixtureClass, readonly VerdictClass[]> = {
  ghost: ['GHOST', 'GHOST_NO_SNAPSHOT'],
  hand: ['PERSON'],
  app: ['AUTOMATION_APP'],
  'no-record': ['NO_APPROVAL_RECORD'],
};
