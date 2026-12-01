// Verdict → text label + tag class + seam symbol. Colour never carries meaning alone: every tag has its words.
import { h, timeLocal, dateTimeLocal } from './dom.js';

export const ORDER = ['GHOST', 'GHOST_NO_SNAPSHOT', 'PROCEEDED_UNAPPROVED', 'APPROVED_AFTER_START', 'SELF_APPROVED', 'NO_APPROVAL_IMPLEMENTED', 'CANNOT_DETERMINE', 'NOT_MEASURED', 'NO_APPROVAL_RECORD', 'AUTOMATION_APP', 'STANDARD', 'PERSON'];
// D8 (P0 8): the one definition of "exception" (same as EXCEPTION_VERDICTS in src/core-adapter.ts). Cannot determine
// (e.g. a step still pending) and Not measured are open questions, listed under the exceptions but never counted.
// D10 (build-r3 P0 5): + approved after it went ahead, and implemented with no approval step.
export const EXCEPTIONS = ['GHOST', 'GHOST_NO_SNAPSHOT', 'PROCEEDED_UNAPPROVED', 'APPROVED_AFTER_START', 'SELF_APPROVED', 'NO_APPROVAL_IMPLEMENTED'];
// D10 (P0 8, seat 02: "1 GHOST" vs "Exceptions 3"): the words the counter and the persona lines use for each
// exception kind, so every number on the first screen adds up to the Exceptions chip.
export const EXCEPTION_WORDS = [
  [['GHOST', 'GHOST_NO_SNAPSHOT'], 'not attributable (ghost)'],
  [['PROCEEDED_UNAPPROVED'], 'went ahead without approval'],
  [['APPROVED_AFTER_START'], 'approved after it went ahead'],
  [['SELF_APPROVED'], 'self-approved'],
  [['NO_APPROVAL_IMPLEMENTED'], 'implemented with no approval step'],
];
export const GHOSTS_FILTER = 'GHOSTS';
export const OPEN_QUESTIONS = ['CANNOT_DETERMINE', 'NOT_MEASURED'];
// D6 (P0 9, auditor cold test): the verdict is said in audit words; "ghost" stays as the nickname. `tagText` is the
// short form in the list's verdict column; `label` is the full name (headings, aria, tooltips).
export const META = {
  GHOST: { label: 'Approval not attributable (ghost)', tagText: 'Not attributable', tag: 'ghost', seam: '≠', dot: 'r', chip: 'Not attributable (ghost)' },
  // D10 (P0 8): "no snapshot" in plain words. Both ghost kinds share one chip; the row says where the vote was read.
  GHOST_NO_SNAPSHOT: { label: 'Approval not attributable (ghost, read after the approval)', tagText: 'Not attributable', tag: 'ghost', seam: '≠', dot: 'r', chip: 'Not attributable (ghost)' },
  // D8 (P0 5): the two gap rows. Red words, no ghost board: Jira's own records agree with each other here.
  PROCEEDED_UNAPPROVED: { label: 'Went ahead without approval', tagText: 'Went ahead', tag: 'ghost', seam: '∅', dot: 'r', chip: 'Went ahead without approval' },
  SELF_APPROVED: { label: 'Self-approved (approver is the reporter)', tagText: 'Self-approved', tag: 'ghost', seam: '=', dot: 'r', chip: 'Self-approved' },
  // D10 (P0 5): two more exception rows from records already read.
  APPROVED_AFTER_START: { label: 'Approved after it went ahead', tagText: 'Approved late', tag: 'ghost', seam: '=', dot: 'r', chip: 'Approved after it went ahead' },
  NO_APPROVAL_IMPLEMENTED: { label: 'Implemented with no approval step', tagText: 'No approval step', tag: 'ghost', seam: '∅', dot: 'r', chip: 'Implemented, no approval step' },
  CANNOT_DETERMINE: { label: 'Cannot determine', tag: 'unk', seam: '?', dot: 'u', chip: 'Cannot determine' },
  NOT_MEASURED: { label: 'Not measured', tag: 'grey', seam: '?', dot: 'u', chip: 'Not measured' },
  NO_APPROVAL_RECORD: { label: 'No approval record', tag: 'norec', seam: '∅', dot: 'o', chip: 'No approval record' },
  AUTOMATION_APP: { label: 'Automation (app)', tag: 'grey', seam: '=', dot: '', chip: 'Automation (app)' },
  STANDARD: { label: 'Standard', tag: 'grey', seam: '=', dot: '', chip: 'Standard' },
  PERSON: { label: 'Person · vote recorded', tagText: 'Vote recorded', tag: 'ok', seam: '=', dot: 'g', chip: 'Person' },
};
export const isGhost = (v) => v === 'GHOST' || v === 'GHOST_NO_SNAPSHOT';
export const meta = (v) => META[v] || { label: v, tag: 'grey', seam: '?', dot: '', chip: v };

export function tag(v, text) {
  const m = meta(v);
  return h('span', { class: `tag ${m.tag}`, title: m.label }, h('i', { 'aria-hidden': 'true' }), text || m.tagText || m.label);
}

export function answerLine(a) {
  if (!a) return '';
  const t = timeLocal(a.at);
  // D6 (hound B4): the credited person's own after-the-fact answer is a self-attestation, not an approval.
  // D9 (P0 9): the follow-up "How did you approve?" rides on the same line, still as the person's own statement.
  const how = a.how ? ` · how, in their words: ${a.how.label}` : '';
  if (a.status === 'ratified') return `Confirmed by ${a.by} (self-attested) ${t}${how}`;
  if (a.status === 'rule') return `Rule confirmed by ${a.by} (self-attested) ${t}${how}`;
  return a.exceptionKey ? `Disputed by ${a.by} ${t} → ${a.exceptionKey}` : `Disputed by ${a.by} ${t} · no exception item yet`;
}

// D9 (P0 9): the change manager's disposition of an exception row (src/disposition.ts DISPOSITIONS).
export const DISPOSITION_OPTIONS = [
  { value: 'exception', label: 'Exception', help: 'Record it as a change-approval exception.' },
  { value: 'control_documented', label: 'Control documented', help: 'Another control approved it, and that control is documented. Say where.' },
  { value: 'standard_change', label: 'Standard change (pre-approved)', help: 'This kind of change is on the approved standard-change list. Say which entry.' },
];
export const who = (name, accountId) => (name ? `${name} (account id ${accountId})` : `account id ${accountId} (no display name on record)`);
export function dispositionLine(x) {
  if (!x) return '';
  return `Disposition: ${x.label} · “${x.reason}” · ${x.by || 'account id ' + x.byAccountId}${x.byIsCredited ? ' (also the person Jira credits)' : ''} · ${dateTimeLocal(x.at)}`;
}

/** Vote kind from the row's recordedVote text (page.ts toPageRow). */
export function voteKind(recordedVote) {
  const s = String(recordedVote || '').toLowerCase();
  if (s.startsWith('pending')) return 'pending';
  if (s.startsWith('declined')) return 'declined';
  if (s.startsWith('no vote')) return 'absent';
  if (s.startsWith('approved')) return 'approved';
  if (s.startsWith('not visible')) return 'not-visible';
  return 'none';
}

/** List vote cell (D6, P0 8 "vote pill full"): the pill holds the whole vote word, never cut; where the vote was read
 *  from goes on a caption line under it. "pending (approval-time snapshot)" → pill "pending" + caption
 *  "approval-time snapshot"; "not visible on this read" → pill "not visible" + caption "on this read". */
export function voteLabel(recordedVote) {
  const full = String(recordedVote ?? '');
  const m = /^(.*?) \((.+)\)$/.exec(full);
  // D10 (P0 8): `cap` is the caption as shown, in plain words ("approval-time snapshot" → "copied at the approval").
  if (m) { const snap = /approval-time snapshot/.test(m[2]); return { short: m[1], src: m[2], cap: snap ? 'copied at the approval' : m[2], title: snap ? `${m[1]}: read from the copy the app took at the moment of approval` : full }; }
  if (full === 'not visible on this read') return { short: 'not visible', src: 'on this read', cap: 'on this read', title: full };
  return { short: full, src: '', cap: '', title: full };
}

/** B headline from the row copy: pending → "X's own vote is still pending"; absent → "No vote from X is recorded". */
export function headline(row) {
  const name = row.credited && row.credited !== '—' ? row.credited : 'the credited person';
  const k = voteKind(row.recordedVote);
  const l1 = `Jira credits ${name} with the approval.`;
  const l2 = k === 'pending' ? `${name}'s own vote is still pending.`
    : k === 'declined' ? `${name}'s own vote is recorded as declined.`
    : `No vote from ${name} is recorded.`;
  return [l1, l2];
}

export { dateTimeLocal };
