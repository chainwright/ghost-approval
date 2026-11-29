// A: the global page. Split-flap count headline, then the calm list (direction 1), filters by verdict.
import { h, timeLocal, plural } from './dom.js';
import { flap, flipIn } from './flap.js';
import { ORDER, meta, isGhost, tag, answerLine } from './verdict.js';
import { banner } from './states.js';

const PAGE = 60;

function hero(d) {
  const c = d.counts || { total: 0, ghost: 0, noRecord: 0, byVerdict: {} };
  const g = c.ghost;
  const word = g === 1 ? 'GHOST' : 'GHOSTS';
  const line = `${c.total} ${c.total === 1 ? 'change' : 'changes'} · ${g} ${g === 1 ? 'ghost' : 'ghosts'} · ${c.noRecord} no approval record`;
  const el = h('div', { class: 'heroA' },
    h('h1', { class: 'big', 'aria-label': line },
      flap(String(g), { cls: 'xl' + (g > 0 ? ' red' : '') }),
      flap(word, { cls: 'xl' })),
    h('div', { class: 'cnt', 'aria-hidden': 'true' },
      h('div', { class: 'ln' }, flap(`${c.total} CHANGES`, { cls: 'md' })),
      h('div', { class: 'ln' }, flap(`${c.noRecord} NO APPROVAL RECORD`, { cls: 'md dim' }))));
  flipIn(el, 200);
  return el;
}

function row(r, open) {
  const m = meta(r.verdict);
  const g = isGhost(r.verdict);
  const gap = r.verdict === 'NO_APPROVAL_RECORD';
  const noPerson = !r.credited || r.credited === '—';
  const label = `${r.key}, ${m.label}. Jira credits ${noPerson ? 'nobody' : r.credited}; vote recorded: ${r.recordedVote}. ${r.sentence}${r.answer ? ' ' + answerLine(r.answer) + '.' : ''}`;
  const go = () => open(r.key);
  return h('div', { class: `lr${g ? ' g' : ''}${gap ? ' gap' : ''}`, role: 'link', tabindex: '0', 'aria-label': label,
    onclick: go, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } } },
  h('span', { class: 'k' }, r.key),
  h('span', { class: 'rt' }, r.requestType),
  h('span', { class: 'cr' }, h('span', { class: 'pill' + (noPerson ? ' dash' : '') }, noPerson ? 'nobody' : r.credited)),
  h('span', { class: 'seam', 'aria-hidden': 'true' }, g ? h('span', { class: 'ne' }, '≠') : h('span', { class: 'eq' + (m.seam === '=' ? '' : ' n') }, m.seam)),
  h('span', { class: 'rc' }, h('span', { class: 'pill' + (r.recordedVote === '—' ? ' dash' : '') }, r.recordedVote === '—' ? (gap ? 'no record' : '—') : r.recordedVote)),
  h('span', { class: 'v' }, tag(r.verdict)),
  (g || gap || r.verdict === 'CANNOT_DETERMINE' || r.verdict === 'NOT_MEASURED') ? h('span', { class: 'sent' }, g ? h('b', null, 'Ghost. ') : null, r.sentence) : null,
  r.answer ? h('span', { class: 'ans' }, answerLine(r.answer)) : null);
}

export function listView(d, st, act) {
  const c = d.counts || { total: 0, byVerdict: {} };
  const rows = st.filter === 'ALL' ? d.rows : d.rows.filter((r) => r.verdict === st.filter);
  const shown = rows.slice(0, st.limit || PAGE);
  const last = d.health && d.health.lastScan;
  const next = d.schedule && d.schedule.lastStartAt ? new Date(Date.parse(d.schedule.lastStartAt) + 3600_000).toISOString() : null;
  const chip = (v, n, text, dot) => h('button', { class: 'chip', 'aria-pressed': String(st.filter === v), onclick: () => act.filter(v) },
    dot !== undefined ? h('i', { class: dot, 'aria-hidden': 'true' }) : null, text, ' ', h('b', null, String(n)));
  const listEl = h('div', { class: 'list', role: 'region', 'aria-label': `Changes, ${st.filter === 'ALL' ? 'all verdicts' : meta(st.filter).label}: ${rows.length}` },
    h('div', { class: 'lh', 'aria-hidden': 'true' }, h('span', null, 'Key'), h('span', null, 'Request type'), h('span', { class: 'c' }, 'Jira credits'), h('span'), h('span', { class: 'r' }, 'Vote recorded'), h('span', null, 'Verdict')),
    shown.map((r) => row(r, act.open)),
    rows.length > shown.length ? h('div', { class: 'more' }, h('button', { onclick: act.more }, `Show ${Math.min(PAGE * 2, rows.length - shown.length)} more · ${rows.length - shown.length} not shown`)) : null,
    rows.length === 0 ? h('div', { class: 'more' }, 'No change has this verdict.') : null);
  return h('div', null,
    h('div', { class: 'over' }, `Change approvals · ${d.config && d.config.periodDays ? 'last ' + d.config.periodDays + ' days' : 'all time'} · ${plural(c.total, 'change')} checked`),
    hero(d),
    h('p', { class: 'lede' }, 'A ghost is a change Jira credits to a person whose own vote was never recorded.'),
    h('div', { class: 'meta' }, [last ? `last scan ${timeLocal(last.finishedAt)}` : 'no finished scan', next ? `next re-check ${timeLocal(next)}` : null, 'every Change request type', d.answered && (d.answered.ratified + d.answered.disputed + d.answered.rule) ? `${d.answered.ratified} ratified · ${d.answered.disputed} disputed · ${d.answered.rule} rule` : null].filter(Boolean).join(' · ')),
    act.busy ? h('div', { class: 'msg', role: 'status' }, act.busy) : null,
    act.note ? h('div', { class: 'msg warn', role: 'status' }, act.note) : null,
    banner(d, act),
    h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter by verdict' },
      chip('ALL', c.total, 'All'),
      ORDER.filter((v) => c.byVerdict && c.byVerdict[v]).map((v) => chip(v, c.byVerdict[v], meta(v).chip, meta(v).dot))),
    listEl,
    about(d, act));
}

function about(d, act) {
  const hl = d.health || {};
  const t = hl.trigger || { events: 0, snapshots: 0 };
  const s = d.schedule;
  return h('footer', { class: 'foot', 'aria-label': 'About this app' },
    h('span', null, `Ghost Approval ${hl.build || ''}`),
    h('span', null, `mode: ${hl.mode || 'unknown'}`),
    h('span', null, `approval-time events ${t.events} · snapshots ${t.snapshots}`),
    h('span', null, s ? `hourly re-check: ${plural(s.runs, 'run')} · last ${timeLocal(s.lastStartAt)}` : 'hourly re-check: not run yet'),
    d.admin && d.mcpCalls && d.mcpCalls.length ? h('span', null, `Rovo tool calls: ${d.mcpCalls.slice(0, 3).map((x) => `${timeLocal(x.at)} ${x.key} ${x.outcome}`).join(' · ')}`) : null,
    act.live ? null : h('span', null, 'dev fixture · people are fictional'),
    d.admin ? h('div', { class: 'acts' }, h('button', { class: 'btn', onclick: () => act.scan(true), disabled: !!act.busy }, 'Scan now')) : null);
}
