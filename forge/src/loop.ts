// "Was this you?" loop (PLAN §4 rows jira:issuePanel + Issue create). The person Jira credits on a GHOST row answers
// Yes / No / "I set up this rule" with an optional note. The answer and its time are stored in KVS first; then, asApp:
//   - "No": an exception work item in the admin's exception project, linked to the change ("Relates");
//   - every answer: an internal comment on the change that records the question, the answer, the time and the note.
// Idempotent: a repeat call with the same answer only finishes the steps that are still missing (each step also checks
// Jira for its own earlier result before writing, so a lost store write never duplicates a comment or an item).
// A different second answer is refused: the first answer is the record. Every failure is a sentence + an action (C8).
import type { Deps, HttpResult } from './ports.ts';
import { K } from './keys.ts';
import { getConfig, type ScanConfig, type StoredRow } from './scan.ts';
import { NOTE_MAX } from './settings.ts';

export type Answer = 'yes' | 'no' | 'rule';
export const ANSWERS: Record<Answer, { label: string; said: string; status: 'ratified' | 'disputed' | 'rule' }> = {
  yes: { label: 'Yes, this was me', said: 'Yes, this was me', status: 'ratified' },
  no: { label: 'No, this was not me', said: 'No, this was not me', status: 'disputed' },
  rule: { label: 'I set up this rule', said: 'I set up the rule that approved it', status: 'rule' },
};
export const EXCEPTION_LABEL = 'ghost-approval-exception';

type Step = 'done' | 'failed' | 'not_configured' | 'not_needed';
export interface StoredAnswer {
  key: string;
  answer: Answer;
  note: string;
  by: { accountId: string; displayName?: string };
  at: string;
  /** The approval transition the question was about; a later approval asks again. */
  transitionId: string;
  verdict: string;
  comment: { step: Step; id?: string };
  exception: { step: Step; key?: string; linked?: boolean };
  updatedAt: string;
}

export interface AnswerViewer { accountId?: string }
export type AnswerResult =
  | { ok: true; answer: PublicAnswer; sentence: string; action: string }
  | { ok: false; sentence: string; action: string; answer?: PublicAnswer };

export interface PublicAnswer {
  answer: Answer; status: 'ratified' | 'disputed' | 'rule'; by: string; at: string; note: string;
  exceptionKey: string | null; commentWritten: boolean; complete: boolean;
}

export function toPublic(a: StoredAnswer): PublicAnswer {
  return {
    answer: a.answer, status: ANSWERS[a.answer].status, by: a.by.displayName || 'the credited person', at: a.at, note: a.note,
    exceptionKey: a.exception.key ?? null, commentWritten: a.comment.step === 'done', complete: isComplete(a),
  };
}

const isComplete = (a: StoredAnswer) => a.comment.step === 'done' && (a.answer !== 'no' || (a.exception.step === 'done' && a.exception.linked === true));

/** Pure: is this viewer asked, and is the answer well-formed? */
export function checkAnswer(row: StoredRow | undefined, viewer: AnswerViewer, answer: unknown, note: unknown):
  { ok: true; answer: Answer; note: string } | { ok: false; sentence: string; action: string } {
  if (!row) return { ok: false, sentence: 'This change has not been scanned yet, so there is no question to answer.', action: 'Wait for the hourly re-check, then reload.' };
  if (row.verdict !== 'GHOST' && row.verdict !== 'GHOST_NO_SNAPSHOT') return { ok: false, sentence: 'The records for this change agree, so there is nothing to confirm.', action: 'No action needed.' };
  if (!viewer.accountId || !row.credited || row.credited.accountId !== viewer.accountId) {
    return { ok: false, sentence: 'Only the person Jira credits with this approval can answer.', action: 'Ask that person to open this change.' };
  }
  if (answer !== 'yes' && answer !== 'no' && answer !== 'rule') return { ok: false, sentence: 'Choose one of the three answers.', action: 'Pick Yes, No, or "I set up this rule".' };
  const n = note === undefined || note === null ? '' : String(note);
  // eslint-disable-next-line no-control-regex
  const clean = n.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (clean.length > NOTE_MAX) return { ok: false, sentence: `The note is longer than ${NOTE_MAX} characters.`, action: 'Shorten the note and send again.' };
  return { ok: true, answer, note: clean };
}

const marker = (a: StoredAnswer) => `ghost-approval:${a.key}:${a.transitionId}`;

function adf(paragraphs: string[]) {
  return { type: 'doc', version: 1, content: paragraphs.filter(Boolean).map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })) };
}

function utc(iso: string): string { return iso.replace('T', ' ').replace(/:\d\d\.\d+Z$|:\d\dZ$/, ' UTC'); }

export function commentText(a: StoredAnswer): string[] {
  const who = a.by.displayName || 'The credited person';
  return [
    `Ghost Approval: Jira credits ${who} with the approval of this change, but ${who}'s own vote was not recorded as approved. ${who} was asked "Was this you?".`,
    `Answer: "${ANSWERS[a.answer].said}", ${utc(a.at)}.`,
    a.note ? `Note from ${who}: "${a.note}"` : '',
    a.answer === 'no' ? (a.exception.key ? `Exception work item: ${a.exception.key}.` : a.exception.step === 'not_configured' ? 'No exception project is set, so no exception item was opened. A Jira admin can choose one in Ghost Approval Settings.' : 'The exception item could not be opened yet; Ghost Approval retries when the answer is sent again.') : '',
    `Approval transition ${a.transitionId}. [${marker(a)}]`,
  ];
}

async function call(deps: Deps, method: 'GET' | 'POST', path: string, body?: unknown): Promise<HttpResult> {
  let r = await deps.jira(method, path, body);
  if (r.status === 429) { await deps.sleep(Math.min(Math.max(r.retryAfter ?? 2, 1), 5) * 1000); r = await deps.jira(method, path, body); }
  return r;
}

/** Internal comment (JSM: sd.public.comment internal=true). Looks for its own marker first. */
async function writeComment(deps: Deps, a: StoredAnswer): Promise<void> {
  const m = marker(a);
  const existing = await call(deps, 'GET', `/rest/api/3/issue/${encodeURIComponent(a.key)}/comment?orderBy=-created&maxResults=100`);
  if (existing.status === 200) {
    const found = (existing.body?.comments ?? []).find((c: any) => JSON.stringify(c?.body ?? '').includes(m));
    if (found) { a.comment = { step: 'done', id: String(found.id) }; return; }
  }
  const r = await call(deps, 'POST', `/rest/api/3/issue/${encodeURIComponent(a.key)}/comment`, {
    body: adf(commentText(a)),
    properties: [{ key: 'sd.public.comment', value: { internal: true } }],
  });
  if (r.status === 201 || r.status === 200) a.comment = { step: 'done', id: String(r.body?.id ?? '') };
  else { a.comment = { step: 'failed' }; deps.log('loop: comment not written', { key: a.key, status: r.status }); }
}

export function exceptionSummary(a: StoredAnswer): string {
  return `Approval exception: ${a.key} credited to ${a.by.displayName || 'a person'}, who says it was not them`;
}

async function openException(deps: Deps, a: StoredAnswer, cfg: ScanConfig): Promise<void> {
  if (!cfg.exception) { a.exception = { step: 'not_configured' }; return; }
  const summary = exceptionSummary(a);
  if (!a.exception.key) {
    // Earlier item from a lost store write? Same project, our label, exact summary.
    const jql = `project = "${cfg.exception.projectKey}" AND labels = "${EXCEPTION_LABEL}" ORDER BY created DESC`;
    const s = await call(deps, 'POST', '/rest/api/3/search/jql', { jql, fields: ['summary'], maxResults: 100 });
    const hit = s.status === 200 ? (s.body?.issues ?? []).find((i: any) => i?.fields?.summary === summary) : undefined;
    if (hit) a.exception = { step: 'done', key: String(hit.key), linked: false };
    else {
      const labels = [EXCEPTION_LABEL, ...(cfg.exceptionLabels ?? [])];
      const r = await call(deps, 'POST', '/rest/api/3/issue', {
        fields: {
          project: { key: cfg.exception.projectKey },
          issuetype: { id: cfg.exception.issueTypeId },
          summary,
          labels: [...new Set(labels)],
          description: adf([
            `Jira credits ${a.by.displayName || 'a person'} with approving ${a.key} (approval transition ${a.transitionId}), but their own vote is not recorded as approved.`,
            `Asked "Was this you?", they answered "${ANSWERS.no.said}" at ${utc(a.at)}.`,
            a.note ? `Their note: "${a.note}"` : '',
            'Opened by Ghost Approval. Record this as a change-approval exception, or document the control that approved it.',
          ]),
        },
      });
      if (r.status === 201 && r.body?.key) a.exception = { step: 'done', key: String(r.body.key), linked: false };
      else { a.exception = { step: 'failed' }; deps.log('loop: exception not created', { key: a.key, status: r.status }); return; }
    }
  }
  if (a.exception.key && !a.exception.linked) {
    const got = await call(deps, 'GET', `/rest/api/3/issue/${encodeURIComponent(a.key)}?fields=issuelinks`);
    const linked = got.status === 200 && (got.body?.fields?.issuelinks ?? []).some((l: any) => l?.inwardIssue?.key === a.exception.key || l?.outwardIssue?.key === a.exception.key);
    if (linked) { a.exception.linked = true; return; }
    const r = await call(deps, 'POST', '/rest/api/3/issueLink', { type: { name: 'Relates' }, inwardIssue: { key: a.exception.key }, outwardIssue: { key: a.key } });
    if (r.status === 201 || r.status === 200) a.exception.linked = true;
    else deps.log('loop: link not created', { key: a.key, status: r.status });
  }
}

const LOCK_MS = 30_000;

export async function answerGhost(deps: Deps, viewer: AnswerViewer, issueKey: unknown, answer: unknown, note: unknown): Promise<AnswerResult> {
  const key = String(issueKey ?? '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,9}$/.test(key)) return { ok: false, sentence: 'No work item in view.', action: 'Open the change and answer from its panel.' };
  const row = await deps.store.get<StoredRow>(K.row(key));
  const chk = checkAnswer(row, viewer, answer, note);
  if (!chk.ok) return chk;
  const transitionId = row!.evidence.approvalTransitionId ?? 'unknown';

  const lock = await deps.store.get<{ until: number }>(K.answerLock(key));
  if (lock && lock.until > deps.now()) return { ok: false, sentence: 'Your answer is being saved.', action: 'Wait a few seconds, then reload.' };
  await deps.store.set(K.answerLock(key), { until: deps.now() + LOCK_MS });
  try {
    let a = await deps.store.get<StoredAnswer>(K.answer(key));
    if (a && a.transitionId === transitionId && a.answer !== chk.answer) {
      return { ok: false, sentence: `You already answered "${ANSWERS[a.answer].said}" on ${utc(a.at)}. That answer is on the record.`, action: 'If it was wrong, add a comment on this change explaining why.', answer: toPublic(a) };
    }
    if (!a || a.transitionId !== transitionId) {
      const at = new Date(deps.now()).toISOString();
      a = {
        key, answer: chk.answer, note: chk.note, by: { accountId: viewer.accountId!, ...(row!.credited?.displayName ? { displayName: row!.credited.displayName } : {}) },
        at, transitionId, verdict: row!.verdict,
        comment: { step: 'failed' }, exception: { step: chk.answer === 'no' ? 'failed' : 'not_needed' }, updatedAt: at,
      };
      await deps.store.set(K.answer(key), a); // the answer and its time are on record before any Jira write
    }
    const cfg = await getConfig(deps);
    if (a.answer === 'no' && !(a.exception.step === 'done' && a.exception.linked)) await openException(deps, a, cfg);
    if (a.comment.step !== 'done') await writeComment(deps, a);
    a.updatedAt = new Date(deps.now()).toISOString();
    await deps.store.set(K.answer(key), a);
    const pub = toPublic(a);
    if (isComplete(a)) {
      return { ok: true, answer: pub, sentence: a.answer === 'no' ? `Recorded. Exception item ${a.exception.key} is open and linked; an internal comment records your answer.` : 'Recorded. An internal comment on this change records your answer and its time.', action: '' };
    }
    if (a.answer === 'no' && a.exception.step === 'not_configured') {
      return { ok: true, answer: pub, sentence: `Your answer is recorded${a.comment.step === 'done' ? ' and written to the change as an internal comment' : ''}. No exception project is set, so no exception item was opened.`, action: 'Ask a Jira admin to choose an exception project in Ghost Approval Settings, then send the answer again.' };
    }
    return { ok: true, answer: pub, sentence: 'Your answer is recorded, but Jira did not accept every write-back yet.', action: 'Send the same answer again in a minute; finished steps are not repeated.' };
  } finally {
    await deps.store.del(K.answerLock(key));
  }
}

/** Answers for these rows, only where the answer is about the row's current approval transition. */
export async function answersFor(deps: Deps, rows: { key: string; evidence: { approvalTransitionId?: string } }[]): Promise<Map<string, PublicAnswer>> {
  const all = await deps.store.list<StoredAnswer>(K.answerPrefix);
  const tr = new Map(rows.map((r) => [r.key, r.evidence.approvalTransitionId ?? 'unknown']));
  const m = new Map<string, PublicAnswer>();
  for (const { value } of all) if (value && tr.get(value.key) === value.transitionId) m.set(value.key, toPublic(value));
  return m;
}
