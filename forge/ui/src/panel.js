// C: issue panel. For the person Jira credits on a ghost row: "Was this you?" with Yes / No / "I set up this rule" + an
// optional note (resolver `answer`, contract in app/forge/src/loop.ts). Answered states show the time, the internal
// comment and the exception item. Everyone else on the viewer list sees the row, calm.
import { h, mount, dateTimeLocal } from './dom.js';
import { flap, flipOnce } from './flap.js';
import { call, openIssue } from './api.js';
import { ruleBox } from './rulebox.js';
import { tag, isGhost, answerLine, voteKind, dispositionLine } from './verdict.js';

const KBD = { yes: 'Y', no: 'N', rule: 'R' };
const NOTE_MAX = 1000;

export async function panelApp(root) {
  let d = null, res = null, busy = false, note = '', how = '', howText = '';
  const load = async () => { d = await call('getPanel'); render(); };
  const send = async (answer) => {
    if (busy) return;
    busy = true; render();
    res = await call('answer', { answer, note });
    busy = false;
    d = await call('getPanel');
    render(true);
  };
  // D9 (P0 9): the follow-up after "Yes" / "I set up this rule". One choice, one line; kept as self-attested.
  const sendHow = async () => {
    if (busy) return;
    if (!how) { res = { ok: false, sentence: 'Choose one of the answers.', action: 'Pick how you approved, then send.' }; render(true); return; }
    busy = true; render();
    res = await call('answerHow', { choice: how, text: howText });
    busy = false;
    d = await call('getPanel');
    render(true);
  };
  const onKey = (e) => {
    if (e.target && /TEXTAREA|INPUT/.test(e.target.tagName)) return;
    const w = d && d.wasThisYou;
    if (!w || w.answered || busy || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const v = k === 'y' ? 'yes' : k === 'n' ? 'no' : k === 'r' ? 'rule' : null;
    if (v && w.options.some((o) => o.value === v)) { e.preventDefault(); send(v); }
  };
  document.addEventListener('keydown', onKey);

  function answered(a) {
    // D8 (P0 6, seat 13): a "Yes" is self-attested, not approval evidence, so it gets no green lamp.
    const lamp = a.status === 'disputed' ? 'r' : '';
    const title = a.status === 'ratified' ? 'Answered: yes, this was me' : a.status === 'disputed' ? 'Answered: no, not me' : 'Answered: I set up this rule';
    const color = a.status === 'disputed' ? 'var(--red-text)' : 'var(--ink2)';
    return h('div', { class: 'done' },
      h('span', { class: 'lampw', style: { color } }, h('span', { class: 'lamp ' + lamp, 'aria-hidden': 'true' }), title),
      h('p', null, `Recorded ${dateTimeLocal(a.at)}. `, a.commentWritten ? 'Added to this change as an internal comment.' : 'The internal comment is not written yet.'),
      a.status !== 'disputed' ? h('p', null, 'Self-attested: your word, not approval evidence. The change still reads as not attributable to an approval.') : null,
      a.note ? h('p', null, `Your note: “${a.note}”`) : null,
      a.how ? h('p', null, h('b', null, 'How you approved, in your words: '), a.how.label, a.how.text ? ` · “${a.how.text}”` : '', a.how.commentWritten ? '' : ' (the internal comment is not written yet)') : null,
      a.how && !a.how.commentWritten ? h('div', { class: 'acts' }, h('button', { class: 'btn', disabled: busy, onclick: () => { how = a.how.choice; howText = a.how.text; sendHow(); } }, busy ? 'Sending…' : 'Finish the write-back')) : null,
      howForm(),
      d.nextStep ? h('p', { class: 'nextstep' }, d.nextStep) : null,
      a.status === 'disputed' ? h('p', null, a.exceptionKey
        ? ['Exception ', h('button', { class: 'linkbtn', onclick: () => openIssue(a.exceptionKey) }, a.exceptionKey), ' is open and linked for the change manager.']
        // D11: say why, and whose step it is. "Not open yet" alone left the person and the change manager guessing.
        : a.exceptionState === 'not_configured'
          ? [h('b', null, 'No exception item was opened: '), 'no exception project was set in Ghost Approval when you answered. Your answer is on record. A Jira admin sets the project in Apps → Ghost Approval → Settings → “Exception project”. Once it is set, press “Open the exception item” here.']
          : 'No exception item is open yet: Jira did not take it. Press “Finish the write-back”.') : null,
      !a.complete ? h('div', { class: 'acts' }, h('button', { class: 'btn', disabled: busy, onclick: () => send(a.answer) }, busy ? 'Sending…' : a.exceptionState === 'not_configured' && a.commentWritten ? 'Open the exception item' : 'Finish the write-back')) : null);
  }

  function howForm() {
    const w = d && d.wasThisYou;
    const q = w && w.how;
    if (!q) return null;
    const max = q.max || 300;
    const cnt = h('div', { id: 'howcount', class: 'count' }, `${howText.length} / ${max}`);
    const inp = h('input', { id: 'howtext', type: 'text', maxlength: String(max), 'aria-describedby': 'howcount', value: howText, placeholder: 'For example: CAB minutes 3 Nov, item 4', oninput: (e) => { howText = e.target.value; cnt.textContent = `${howText.length} / ${max}`; } });
    return h('form', { class: 'howq', 'aria-labelledby': 'howh', onsubmit: (e) => { e.preventDefault(); sendHow(); } },
      h('h3', { class: 'ask disp', id: 'howh' }, q.question),
      h('fieldset', { class: 'dopts' }, h('legend', { class: 'sr' }, q.question),
        q.options.map((o) => h('label', { class: 'dopt' }, h('input', { type: 'radio', name: 'how', value: o.value, checked: how === o.value, onchange: () => { how = o.value; } }), h('span', null, o.label)))),
      h('label', { class: 'lbl', for: 'howtext' }, 'In your words: where is it written down? (needed for “Another way”)'), inp, cnt,
      h('div', { class: 'acts' }, h('button', { class: 'btn', type: 'submit', disabled: busy }, busy ? 'Sending…' : 'Send')),
      h('p', { class: 'fine' }, 'Added to the change as an internal comment, as your own statement. It is not approval evidence.'));
  }

  function render(focusResult = false) {
    if (!d) { mount(root, h('p', { class: 'sub', role: 'status' }, 'Loading…')); return; }
    if (d.error) { mount(root, h('div', { class: 'pcard' }, h('p', { class: 'sub' }, d.sentence), h('p', { class: 'fine' }, d.action), h('div', { class: 'acts' }, h('button', { class: 'btn', onclick: load }, 'Try again')))); return; }
    if (!d.row) { mount(root, h('div', { class: 'pcard' }, h('div', { class: 'hd' }, h('span', { class: 'over' }, 'Ghost Approval')), h('p', { class: 'sub' }, d.sentence))); return; }
    const r = d.row, w = d.wasThisYou;
    const a = (w && w.answered) || r.answer;
    const g = isGhost(r.verdict);
    const k = voteKind(r.recordedVote);
    const card = h('section', { class: 'pcard', 'aria-label': 'Ghost Approval' },
      h('div', { class: 'hd' }, h('span', { class: 'over' }, 'Ghost Approval'),
        g ? h('span', { class: 'lampw', style: { color: 'var(--red-text)' } }, h('span', { class: 'lamp r', 'aria-hidden': 'true' }), r.label) : tag(r.verdict)));
    if (w && !a) {
      const mb = h('div', { class: 'minib', role: 'group', 'aria-label': `Jira History credits you. Approvals record: your vote ${k === 'pending' ? 'is pending' : 'is not recorded'}.` },
        h('div', { class: 'mr' }, h('small', null, 'Jira History'), flap('CREDITS YOU', { cls: 'sm', n: 11 })),
        h('div', { class: 'mr' }, h('small', null, 'Approvals record · your vote'), flap(k === 'pending' ? 'PENDING' : k === 'declined' ? 'DECLINED' : 'NONE', { cls: 'sm red', n: 11 })));
      flipOnce(mb, 'panel:' + r.key + ':' + k, 120);
      const ta = h('textarea', { id: 'note', maxlength: String(NOTE_MAX), 'aria-describedby': 'notecount', placeholder: 'For example: the CAB rule approves this request type under my name',
        oninput: (e) => { note = e.target.value; cnt.textContent = `${note.length} / ${NOTE_MAX}`; } });
      ta.value = note;
      const cnt = h('div', { id: 'notecount', class: 'count' }, `${note.length} / ${NOTE_MAX}`);
      card.append(mb,
        h('h2', { class: 'ask disp', id: 'askq' }, 'Was this you?'),
        h('p', { class: 'sub' }, w.question),
        h('label', { class: 'lbl', for: 'note' }, 'Note (optional)'), ta, cnt,
        h('div', { class: 'acts', role: 'group', 'aria-labelledby': 'askq' }, w.options.map((o) =>
          h('button', { class: 'btn', disabled: busy, 'aria-keyshortcuts': KBD[o.value], onclick: () => send(o.value) },
            o.label, KBD[o.value] ? h('kbd', { 'aria-hidden': 'true' }, KBD[o.value]) : null))),
        h('p', { class: 'fine' }, 'Often an automation rule runs under a person’s name. You haven’t done anything wrong. Your answer and its time are added to the change as an internal comment.'));
    } else {
      // D10 (seat 02, ADV-02-6): Element.append() turns a null argument into the text "null"; an answered ghost with no
      // disposition yet showed a stray "null" line. Null parts are dropped before appending.
      card.append(...[
        h('p', { class: 'kv' }, h('b', null, 'Jira credits: '), r.credited, ' · ', h('b', null, 'Their recorded vote: '), r.recordedVote),
        h('p', { class: 'kv' }, r.sentence),
        a ? (w ? answered(a) : h('p', { class: 'kv' }, h('b', null, answerLine(a)), a.exceptionKey ? [' · ', h('button', { class: 'linkbtn', onclick: () => openIssue(a.exceptionKey) }, `Open ${a.exceptionKey}`)] : null))
          : h('p', { class: 'fine' }, r.action),
        // D9 (P0 9): what the change manager decided, for everyone who sees this panel.
        r.disposition ? h('p', { class: 'kv' }, dispositionLine(r.disposition)) : null].filter(Boolean));
    }
    const out = [card];
    // D15: which rule could have made this approval (candidates from the loaded export file), for the credited person too.
    const rb = ruleBox(r.rules); if (rb) out.push(rb);
    if (res) out.push(h('div', { class: 'msg ' + (res.ok ? 'ok' : 'warn'), role: 'status', tabindex: '-1', id: 'res' }, res.sentence, res.action ? ' ' + res.action : ''));
    mount(root, ...out);
    if (focusResult) { const el = root.querySelector('#res'); el && el.focus(); }
  }
  render();
  await load();
}
