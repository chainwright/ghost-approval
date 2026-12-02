// B: ghost detail. Two split-flap boards announce the same change; each line flips, settles and lights MATCH; the last
// line lands the credited name against the recorded vote and NO MATCH lights. D8 (P0 12, ADS 150–400 ms): each line
// settles within ~400 ms of its start and the whole board (headline included) within ~1.1 s, once per change per
// session; later opens show the final frame at once ("↻ replay" plays it again). prefers-reduced-motion (or ?still=1)
// always shows the final frame. Non-ghost rows get the calm card (direction 1), NOT MEASURED its own card.
import { h, timeLocal, dateTimeLocal, copyText } from './dom.js';
import { flap, fit, spin, still, later, cancelAll, seenOnce } from './flap.js';
import { meta, isGhost, tag, answerLine, headline, voteKind, EXCEPTIONS, DISPOSITION_OPTIONS, person } from './verdict.js';
import { openIssue } from './api.js';
import { ruleBox } from './rulebox.js';

const tileTime = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }); };
const day = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };

function boardLines(row, det, match = false) {
  const k = voteKind(row.recordedVote);
  const vote = k === 'pending' ? 'PENDING' : k === 'declined' ? 'DECLINED' : 'NO VOTE';
  // D6 (P0 8, ADV-12-2): no "Which change?" line: it always matched (same key) and pushed ≠ below the fold.
  const lines = [
    { q: 'Outcome?', a: 'APPROVED', b: det && det.finalDecision && det.finalDecision !== 'approved' ? det.finalDecision.toUpperCase() : 'APPROVED', ca: det && det.statusFrom ? `${det.statusFrom} → ${det.statusTo}` : 'status moved past approval', cb: 'finalDecision' },
  ];
  if (det && det.transitionAt && det.stepCompletedAt) {
    lines.push({ q: 'When?', a: tileTime(det.transitionAt), b: tileTime(det.stepCompletedAt), ca: `history.created · ${day(det.transitionAt)}`, cb: `completedDate · ${day(det.stepCompletedAt)}` });
  }
  const voted = det && det.approverCount != null ? `${det.votedCount ?? 0} of ${det.approverCount} approver${det.approverCount === 1 ? '' : 's'} voted` : `vote: ${row.recordedVote}`;
  // D9 (P0 11): the same board on a hand approval: the credited name against that person's own approved vote. It matches.
  if (match) lines.push({ q: 'Who approved?', a: row.credited, b: 'APPROVED', ca: `“${row.credited} changed the Status” · person`, cb: `${row.credited}'s own vote`, match: true, last: true });
  else lines.push({ q: 'Who approved?', a: row.credited, b: vote, ca: `“${row.credited} changed the Status” · person`, cb: voted, ghost: true, last: true });
  return lines;
}

function board(row, det, match = false) {
  const lines = boardLines(row, det, match);
  const n = Math.min(12, Math.max(9, ...lines.map((l) => Math.max(String(l.a).length, String(l.b).length))));
  const cmp = h('ol', { class: 'cmp arm' + (match ? '' : ' full'), 'aria-label': match ? `Two records compared line by line: all ${lines.length} lines match` : `Two records compared line by line: ${lines.length - 1} lines match, 1 does not` });
  cmp.style.setProperty('--n', n);
  cmp.appendChild(h('li', { class: 'ch', 'aria-hidden': 'true', style: { '--d': '0ms' } }, h('div'), h('div', null, 'Board 1', h('b', null, 'What Jira History says')), h('div'), h('div', null, 'Board 2', h('b', null, 'What the approvals record says'))));
  const rows = lines.map((l, i) => {
    const a = fit(l.a, n), b = fit(l.b, n);
    const same = l.ghost ? false : l.match ? true : a === b;
    const word = l.ghost ? 'NO MATCH' : same ? 'MATCH' : 'CLOSE';
    const li = h('li', { class: 'brow' + (l.ghost ? ' g' : ''), tabindex: '0',
      'aria-label': `${l.q} Board 1, Jira History: ${l.a} (${l.ca}). Board 2, approvals record: ${l.b} (${l.cb}). ${l.ghost ? 'No match.' : same ? 'Match.' : 'Close match.'}` },
    h('span', { class: 'q', 'aria-hidden': 'true' }, l.q),
    flap(a, { cls: 'fa', n, blank: !still() }),
    h('span', { class: 'mid', 'aria-hidden': 'true' }, h('span', { class: 'bulb' }, l.ghost ? '≠' : same ? '=' : '≈'), h('span', null, word)),
    flap(b, { cls: 'fb' + (l.ghost ? ' red' : ''), n, blank: !still() }),
    h('span', { class: 'cap', 'aria-hidden': 'true' }, l.ca), h('span', { class: 'cap r', 'aria-hidden': 'true' }, l.cb));
    const s0 = REVEAL.start + i * REVEAL.step;
    li.dataset.s = String(s0);
    li.style.setProperty('--d', `${Math.max(0, s0 - 60)}ms`);
    if (l.last) li.dataset.long = '1';
    return li;
  });
  rows.forEach((r) => cmp.appendChild(r));
  if (!match) cmp.appendChild(h('li', { class: 'ghostglow', 'aria-hidden': 'true' }));
  return cmp;
}

/** D9 (P0 11, ADV-WOW-1): the two boards on a change a person approved by hand, from this site's own scan. Every line
 *  settles on a match; the sentence under it appears with the last light, like the ghost headline does. */
export function matchBoard(row, det) {
  const cmp = board(row, det, true);
  const name = row.credited && row.credited !== '—' ? row.credited : 'the credited person';
  const head = h('p', { class: 'find disp rev mfind' + (still() ? '' : ' arm') }, `Jira credits ${name} with the approval.`, h('span', { class: 'l2 ok' }, `${name}'s own approved vote is recorded.`));
  cmp.heads = [head];
  return { cmp, head };
}

/** D8 (P0 12): reveal timings in ms. A line's tiles start `start + i·step`, stagger `tile` ms each and spin `spin`
 *  (ghost line: `ghostL` / `ghostR`, the right board `side` ms later); the line lights `lit` / `ghostLit` after its
 *  start. With 3 lines and 12 tiles the ≠ and the headline land at ≈ 80 + 2·150 + 430 = 810 ms, the rest by ≈ 1,010. */
export const REVEAL = { start: 80, step: 150, tile: 7, spin: 220, ghostL: 240, ghostR: 300, side: 30, lit: 320, ghostLit: 430, after: 200 };

// D6 (P0 8, ADV-12-1 / ADV-WOW-2): the verdict headline (cmp.head) appears in the same tick as the ≠ lights, never
// before; reduced motion (or instant) shows everything at once.
export function play(cmp, after, instant = false, keepTimers = false) {
  // keepTimers: the board sits on the list page beside the hero count, whose own one-off flip must not be cancelled.
  if (!keepTimers) cancelAll();
  if (!cmp) return;
  const rows = [...cmp.querySelectorAll('.brow')];
  const heads = cmp.heads || [];
  if (still() || instant) {
    cmp.classList.remove('arm'); after && after.classList.remove('arm');
    heads.forEach((x) => { x.classList.remove('arm'); x.classList.add('go'); });
    rows.forEach((r) => { r.classList.add('lit'); r.querySelectorAll('.t').forEach((t) => { t.textContent = t.dataset.c; }); });
    cmp.classList.add('final');
    return;
  }
  cmp.classList.remove('go', 'final'); after && after.classList.remove('go');
  heads.forEach((x) => { x.classList.add('arm'); x.classList.remove('go'); });
  rows.forEach((r) => { r.classList.remove('lit'); r.querySelectorAll('.t').forEach((t) => { t.textContent = ' '; }); });
  void cmp.offsetWidth; cmp.classList.add('go');
  rows.forEach((r) => {
    const s0 = +r.dataset.s, long = r.dataset.long;
    r.querySelectorAll('.flap').forEach((f, side) => f.querySelectorAll('.t').forEach((t, i) => spin(t, s0 + i * REVEAL.tile + (side ? REVEAL.side : 0), long ? (side ? REVEAL.ghostR : REVEAL.ghostL) : REVEAL.spin)));
    later(() => { r.classList.add('lit'); if (long) { cmp.classList.add('final'); heads.forEach((x) => x.classList.add('go')); later(() => after && after.classList.add('go'), REVEAL.after); } }, s0 + (long ? REVEAL.ghostLit : REVEAL.lit));
  });
}

/** D6: the count follows the board (the key line is gone; no snapshot → no "When?" line). */
export function matchLine(n) {
  return n === 1 ? 'One line matches.' : `${['No', 'One', 'Two', 'Three', 'Four'][n] ?? n} lines match.`;
}

/** D8: play the full board once per change per browser session; afterwards the final frame shows at once. */
export const firstOpen = (key) => !seenOnce('board:' + key);

function askText(row) {
  const k = voteKind(row.recordedVote);
  const own = k === 'pending' ? 'your own vote is still pending' : k === 'declined' ? 'your own vote is recorded as declined' : "no vote from you is recorded";
  return `Hi ${row.credited}, Jira credits you with approving ${row.key}, but ${own}. Could you open ${row.key} and answer "Was this you?" in the Approval record check panel? It takes ten seconds.`;
}

/** D9 (P0 10): what an auditor needs to re-perform the row from Jira: ids, not display names. */
function identity(row) {
  if (!row.creditedAccountId && !row.transitionId && !row.stepId && !row.approverDecisions && !(row.disposition && row.disposition.byAccountId)) return null;
  const fact = (k, v) => (v ? h('div', { class: 'fact' }, h('dt', null, k), h('dd', null, v)) : null);
  return h('details', { class: 'fold idn' }, h('summary', null, 'Account ids and record ids (to re-perform this row from Jira)'),
    h('dl', { class: 'facts' },
      fact('Jira credits', row.creditedAccountId ? h('span', null, `${row.credited} · `, h('code', { class: 'mono' }, row.creditedAccountId)) : ''),
      // D19: the decider's account id sits here, not beside the name on the row.
      fact('Disposition recorded by', row.disposition && row.disposition.byAccountId ? h('span', null, `${row.disposition.by || 'no display name on record'} · `, h('code', { class: 'mono' }, row.disposition.byAccountId)) : ''),
      fact('History entry id', row.transitionId ? h('code', { class: 'mono' }, row.transitionId) : ''),
      fact('Approval step id', row.stepId ? h('code', { class: 'mono' }, row.stepId) : ''),
      fact('Every approver, by name', row.approverNames || ''),
      fact('Every approver, by account id', row.approverDecisions ? h('code', { class: 'mono' }, row.approverDecisions) : '')),
    h('p', { class: 'note' }, 'No mark = read from the approvals record at the last scan; Jira keeps no time per approver there. “@snapshot” = read from the copy taken at the approval moment, with that moment.'));
}

/** D9 (P0 9): the change manager's disposition. Everyone who may open the page sees it; a Jira admin or a change manager
 *  on the Settings list can record or change it, with a reason. The credited person's answer never fills this in. */
function dispositionBox(row, st, act) {
  if (!EXCEPTIONS.includes(row.verdict)) return null;
  const x = row.disposition;
  const answered = row.answer && row.answer.status !== 'disputed';
  const cur = x ? h('p', { class: 'dcur' }, h('b', null, x.label), ` · “${x.reason}”`, h('br'), 'Recorded by ', person(x.by), `${x.byIsCredited ? ', who is also the person Jira credits on this change' : ''} · ${dateTimeLocal(x.at)}${x.changes ? ` · changed ${x.changes === 1 ? 'once' : x.changes + ' times'} before` : ''}`)
    : h('p', { class: 'dcur' }, h('b', null, 'No disposition yet. '), answered ? 'The credited person has answered; that is their own statement, not approval evidence. The change manager now decides what this row is.' : 'The change manager decides what this row is: an exception, a documented control, or a standard change.');
  let form = null;
  // D16 (r4 P0 8): the person Jira credits on this row is told a second person records it, and gets no form.
  if (act.disposeBlocked) {
    form = h('p', { class: 'msg warn', role: 'status', id: 'dself' }, act.disposeBlocked);
  } else if (act.canDispose) {
    const val = st.dval || (x ? x.value : '');
    const input = h('input', { id: 'dreason', type: 'text', maxlength: '300', 'aria-describedby': 'dhelp', value: st.dreason ?? (x ? x.reason : ''), placeholder: 'For example: CAB minute 3 Nov, item 4', oninput: (e) => { st.dreason = e.target.value; } });
    form = h('form', { class: 'dform', onsubmit: (e) => { e.preventDefault(); act.dispose(row.key, st.dval || (x ? x.value : ''), input.value); } },
      h('fieldset', { class: 'dopts' }, h('legend', { class: 'lbl' }, x ? 'Change the disposition' : 'Record a disposition'),
        DISPOSITION_OPTIONS.map((o) => h('label', { class: 'dopt' },
          h('input', { type: 'radio', name: 'dval', value: o.value, checked: val === o.value, onchange: () => { st.dval = o.value; } }),
          h('span', null, h('b', null, o.label), h('small', null, o.help))))),
      h('label', { class: 'lbl', for: 'dreason' }, 'Reason (one line, required)'), input,
      h('p', { id: 'dhelp', class: 'fine' }, 'Kept in the app with your account and the time, shown on this row, and frozen and exported with the next population. Nothing is written to the change.'),
      h('div', { class: 'acts' }, h('button', { class: 'btn pri', type: 'submit', disabled: !!st.dbusy }, st.dbusy ? 'Saving…' : x ? 'Save the change' : 'Record disposition')));
  } else if (!x) {
    form = h('p', { class: 'fine' }, 'A Jira admin, or a change manager a Jira admin listed in Settings, records it here.');
  }
  return h('section', { class: 'dbox' + (x ? '' : ' need'), 'aria-labelledby': 'dboxh' },
    h('h2', { id: 'dboxh', class: 'fh' }, 'Disposition · change manager'),
    cur, form,
    st.dnote ? h('div', { class: 'msg ' + (st.dwarn ? 'warn' : 'ok'), role: 'status', id: 'dnote', tabindex: '-1' }, st.dnote) : null);
}

function ghostDetail(row, det, st, act) {
  const [l1, l2] = headline(row);
  const cmp = board(row, det);
  const snapLine = det && det.snapshotAt
    ? `Snapshot ${timeLocal(det.snapshotAt)} · re-read ${timeLocal(row.scannedAt)} agrees`
    : /snapshot/.test(row.recordedVote) ? `Approval-time snapshot · re-read ${timeLocal(row.scannedAt)}` : `Re-read ${timeLocal(row.scannedAt)} as the app · no approval-time snapshot`;
  const name = row.credited;
  const ans = row.answer;
  const ask = st.ask ? h('div', { class: 'askbox', role: 'group', 'aria-label': `Ask ${name}` },
    h('label', { class: 'lbl', for: 'asktext' }, `Send this to ${name}; they answer on the change's panel`),
    h('textarea', { id: 'asktext', readonly: true }, askText(row)),
    h('div', { class: 'acts' },
      h('button', { class: 'btn pri', onclick: async (e) => { const ok = await copyText(askText(row)); e.target.textContent = ok ? 'Copied' : 'Select the text and copy it'; } }, 'Copy message'),
      h('button', { class: 'btn', onclick: () => openIssue(row.key) }, `Open ${row.key}`))) : null;
  const raw = st.raw ? h('pre', { class: 'raw', tabindex: '0', 'aria-label': 'Raw JSON of this row' }, JSON.stringify(det && det.raw ? { row, detail: det } : row, null, 2)) : null;
  const after = h('div', { class: 'after arm' },
    h('div', { class: 'under' }, h('span', null, `${matchLine(cmp.querySelectorAll('.brow').length - 1)} One never does. `, h('i', null, `Not ${name}'s vote: likely a rule running as ${name} (inferred).`))),
    h('ol', { class: 'chain', 'aria-label': 'Delegation chain' },
      h('li', null, `Jira credits: ${name}, a person`), h('li', { class: 'arr', 'aria-hidden': 'true' }, '→'),
      h('li', { class: 'b' }, `What acted: not ${name}'s vote`), h('li', { class: 'arr', 'aria-hidden': 'true' }, '→'),
      h('li', { class: 'b' }, `Vote recorded: ${voteKind(row.recordedVote) === 'pending' ? name + ', pending' : voteKind(row.recordedVote) === 'declined' ? name + ', declined' : 'none'}`)),
    h('div', { class: 'snap' }, snapLine),
    // D8/D9: a "Yes" is the person's own statement, so it is shown plain, not as a green success.
    ans ? h('div', { class: 'msg' + (ans.status === 'disputed' ? ' warn' : ''), role: 'status' }, h('b', null, answerLine(ans) + '. '),
      ans.note ? `Note: “${ans.note}” ` : '',
      ans.how && ans.how.text ? `How, in their words: “${ans.how.text}” ` : '',
      ans.status !== 'disputed' ? 'Self-attested: not approval evidence. ' : '',
      ans.exceptionKey ? h('button', { class: 'linkbtn', onclick: () => openIssue(ans.exceptionKey) }, `Open ${ans.exceptionKey}`) : null) : null,
    // D15 (r4 P0 9): which rule could have made this approval, and who owns it (candidates from the loaded export file).
    ruleBox(row.rules),
    dispositionBox(row, st, act),
    h('div', { class: 'acts', style: { 'margin-top': '20px' } },
      ans ? null : h('button', { class: 'btn pri', 'aria-expanded': String(!!st.ask), onclick: act.toggleAsk }, `Ask ${name} “Was this you?”`),
      h('button', { class: 'btn', 'aria-expanded': String(!!st.raw), onclick: act.toggleRaw }, st.raw ? 'Hide raw JSON' : 'Raw JSON'),
      h('button', { class: 'btn q', onclick: () => openIssue(row.key) }, `Open ${row.key} in Jira`)),
    ask, identity(row), raw);
  const verdictLamp = h('span', { class: 'lampw rev' + (still() ? '' : ' arm'), style: { color: 'var(--red-text)' } }, h('span', { class: 'lamp r', 'aria-hidden': 'true' }), meta(row.verdict).label);
  const head = h('h1', { class: 'find disp rev' + (still() ? '' : ' arm') }, l1, h('span', { class: 'l2' }, l2));
  cmp.heads = [verdictLamp, head];
  const el = h('div', null,
    h('div', { class: 'btop' }, h('span', { class: 't2' }, `${row.key} · ${row.requestType}`), verdictLamp),
    cmp, head, after);
  return { el, cmp, after };
}

function calmDetail(row, det, st, act) {
  const nm = row.verdict === 'NOT_MEASURED';
  const noPerson = !row.credited || row.credited === '—';
  const m = meta(row.verdict);
  const el = h('div', null,
    h('div', { class: 'btop' }, tag(row.verdict), h('span', { class: 't2' }, `${row.key} · ${row.requestType}`)),
    h('h1', { class: 'dh disp', style: { 'margin-top': '22px' } }, nm ? 'Not measured.' : m.label + '.'),
    h('section', { class: 'calm' + (nm ? ' nm' : ''), 'aria-label': `${row.key} records` },
      h('div', { class: 'pp' },
        h('div', null, h('small', null, 'Jira credits'), h('span', { class: 'pill' + (noPerson ? ' dash' : '') }, noPerson ? 'nobody' : row.credited)),
        h('span', { class: 'o', 'aria-hidden': 'true' }, m.seam),
        h('div', null, h('small', null, 'Vote recorded'), h('span', { class: 'pill' + (row.recordedVote === '—' ? ' dash' : '') }, row.recordedVote === '—' ? (nm ? "can't read" : 'no record') : row.recordedVote))),
      h('p', null, row.sentence),
      h('p', null, h('b', null, 'Next: '), row.action),
      nm ? h('p', { class: 'note' }, 'Grey, never red: a row the app could not read is never counted as a pass. Re-checked every hour.') : null,
      ruleBox(row.rules),
      dispositionBox(row, st, act),
      h('div', { class: 'acts' },
        nm ? h('button', { class: 'btn pri', onclick: async (e) => { const ok = await copyText(`Ghost Approval can't read approvals for ${row.key}. ${row.action}`); e.target.textContent = ok ? 'Copied' : 'Copy failed: select the sentence above'; } }, 'Copy note for admin') : null,
        nm && act.admin ? h('button', { class: 'btn', onclick: () => act.scan(true) }, 'Re-check now') : null,
        h('button', { class: 'btn', 'aria-expanded': String(!!st.raw), onclick: act.toggleRaw }, st.raw ? 'Hide raw JSON' : 'Raw JSON'),
        h('button', { class: 'btn q', onclick: () => openIssue(row.key) }, `Open ${row.key} in Jira`)),
      identity(row),
      st.raw ? h('pre', { class: 'raw', tabindex: '0', 'aria-label': 'Raw JSON of this row' }, JSON.stringify(det && det.raw ? { row, detail: det } : row, null, 2)) : null,
      h('div', { class: 'snap' }, `Checked ${dateTimeLocal(row.scannedAt)}`)));
  return { el, cmp: null, after: null };
}

export function detailView(row, det, st, act) {
  return isGhost(row.verdict) ? ghostDetail(row, det, st, act) : calmDetail(row, det, st, act);
}
