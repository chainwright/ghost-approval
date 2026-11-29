// Verdict → text label + tag class + seam symbol. Colour never carries meaning alone: every tag has its words.
import { h, timeLocal, dateTimeLocal } from './dom.js';

export const ORDER = ['GHOST', 'GHOST_NO_SNAPSHOT', 'CANNOT_DETERMINE', 'NOT_MEASURED', 'NO_APPROVAL_RECORD', 'AUTOMATION_APP', 'STANDARD', 'PERSON'];
export const META = {
  GHOST: { label: 'Ghost', tag: 'ghost', seam: '≠', dot: 'r', chip: 'Ghost' },
  GHOST_NO_SNAPSHOT: { label: 'Ghost (no snapshot)', tag: 'ghost', seam: '≠', dot: 'r', chip: 'Ghost (no snapshot)' },
  CANNOT_DETERMINE: { label: 'Cannot determine', tag: 'unk', seam: '?', dot: 'u', chip: 'Cannot determine' },
  NOT_MEASURED: { label: 'Not measured', tag: 'grey', seam: '?', dot: 'u', chip: 'Not measured' },
  NO_APPROVAL_RECORD: { label: 'No approval record', tag: 'norec', seam: '∅', dot: 'o', chip: 'No approval record' },
  AUTOMATION_APP: { label: 'Automation (app)', tag: 'grey', seam: '=', dot: '', chip: 'Automation (app)' },
  STANDARD: { label: 'Standard', tag: 'grey', seam: '=', dot: '', chip: 'Standard' },
  PERSON: { label: 'Person · voted', tag: 'ok', seam: '=', dot: 'g', chip: 'Person' },
};
export const isGhost = (v) => v === 'GHOST' || v === 'GHOST_NO_SNAPSHOT';
export const meta = (v) => META[v] || { label: v, tag: 'grey', seam: '?', dot: '', chip: v };

export function tag(v, text) {
  const m = meta(v);
  return h('span', { class: `tag ${m.tag}` }, h('i', { 'aria-hidden': 'true' }), text || m.label);
}

export function answerLine(a) {
  if (!a) return '';
  const t = timeLocal(a.at);
  if (a.status === 'ratified') return `Ratified by ${a.by} ${t}`;
  if (a.status === 'rule') return `Rule confirmed by ${a.by} ${t}`;
  return a.exceptionKey ? `Disputed by ${a.by} ${t} → ${a.exceptionKey}` : `Disputed by ${a.by} ${t} · no exception item yet`;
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

/** List pill text (D5): a short label that never truncates, plus the full text for the tooltip.
 *  "pending (approval-time snapshot)" → "pending · snapshot"; "not visible on this read" → "not visible". */
export function voteLabel(recordedVote) {
  const full = String(recordedVote ?? '');
  const m = /^(.*?) \((.+)\)$/.exec(full);
  if (m) {
    const src = /approval-time snapshot/.test(m[2]) ? 'snapshot' : m[2];
    const tip = /approval-time snapshot/.test(m[2]) ? `${m[1]}, read from the approval-time snapshot` : full;
    return { short: `${m[1]} · ${src}`, title: tip };
  }
  if (full === 'not visible on this read') return { short: 'not visible', title: full };
  return { short: full, title: full };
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
