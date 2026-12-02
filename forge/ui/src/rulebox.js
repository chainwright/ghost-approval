// D15 (r4 P0 9): "Which rule?" beside a ghost (and beside an approval an app account authored). The server sends the
// finding (src/rules.ts): candidates from the Automation export file a Jira admin loaded, or "Not measured" with what
// to do. The heading always says "candidates, not proof": Jira's History does not name the rule, and apps cannot read
// Automation's audit log, which does.
import { h } from './dom.js';
import { plainPeople } from './verdict.js';

export const utc = (iso) => (iso ? `${String(iso).slice(0, 16).replace('T', ' ')} UTC` : 'not in the file');
const STATE = { ENABLED: 'enabled in the file', DISABLED: 'disabled in the file', UNKNOWN: 'state not in the file' };

function candidate(c) {
  const fact = (k, v) => h('div', { class: 'fact' }, h('dt', null, k), h('dd', null, v));
  return h('li', { class: 'rcand' },
    h('p', { class: 'rname' }, h('b', null, c.name), ' ', h('span', { class: 'rstate' + (c.state === 'ENABLED' ? '' : ' off') }, STATE[c.state] || STATE.UNKNOWN)),
    h('dl', { class: 'facts rfacts' },
      fact('Rule owner', plainPeople(c.owner)),
      fact('Actor setting', plainPeople(c.actor)),
      fact('Last edited', [utc(c.lastEdited), c.editedAfter === true ? h('b', { class: 'rwarn' }, ' · edited after this approval, so the file may not show the rule as it ran') : null]),
      fact('Scope · action', `${c.scope} · ${c.actions}`)));
}

/** f = row.rules. Returns null on rows with no "which rule?" question. `brief` findings (list rows) show the line only. */
export function ruleBox(f) {
  if (!f) return null;
  const some = f.status === 'some';
  return h('section', { class: 'rbox' + (some ? '' : ' nm'), 'aria-labelledby': 'rboxh' },
    h('h2', { id: 'rboxh', class: 'fh' }, 'Which rule? ', h('span', { class: 'rtag' }, some ? 'candidates, not proof' : f.status === 'none' ? 'none in the loaded file' : 'not measured')),
    some ? h('p', { class: 'rhead' }, String(f.heading).replace(/: candidates, not proof$/, '')) : null,
    h('p', { class: 'dcur' }, f.sentence || f.line),
    some ? h('ol', { class: 'rlist', 'aria-label': f.heading }, f.candidates.map(candidate), f.more ? h('li', { class: 'rcand' }, `… and ${f.more} more match in the file; the app shows the first ten.`) : null) : null,
    f.action ? h('p', { class: 'note' }, f.action) : null);
}

/** One short line for the list row and the frozen table. */
export function ruleLine(f) {
  return f && f.line ? f.line : '';
}
