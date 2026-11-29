// A: the global page. Split-flap count headline, then the calm list (direction 1), filters by verdict.
import { h, timeLocal, plural } from './dom.js';
import { flap, flipIn } from './flap.js';
import { ORDER, meta, isGhost, tag, answerLine, voteLabel } from './verdict.js';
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
  h('span', { class: 'rc' }, r.recordedVote === '—'
    ? h('span', { class: 'pill dash' }, gap ? 'no record' : '—')
    : h('span', { class: 'pill', title: voteLabel(r.recordedVote).title }, voteLabel(r.recordedVote).short)),
  h('span', { class: 'v' }, tag(r.verdict)),
  (g || gap || r.verdict === 'CANNOT_DETERMINE' || r.verdict === 'NOT_MEASURED') ? h('span', { class: 'sent' }, g ? h('b', null, 'Ghost. ') : null, r.sentence) : null,
  r.answer ? h('span', { class: 'ans' }, answerLine(r.answer)) : null);
}

// Default view (Hana, D4): exceptions first, in severity order; every other verdict is ONE collapsed summary row, so a
// ghost is never one line in a wall of 584 "no approval record" rows. Filters (chips) still show any verdict in full.
export const EXCEPTIONS = ['GHOST', 'GHOST_NO_SNAPSHOT', 'CANNOT_DETERMINE', 'NOT_MEASURED'];
const GROUP_TEXT = {
  NO_APPROVAL_RECORD: (n) => `${n} with no approval record`,
  PERSON: (n) => `${n} approved by the person Jira credits`,
  AUTOMATION_APP: (n) => `${n} moved past approval by an app or rule account`,
  STANDARD: (n) => `${n} standard (pre-approved) changes`,
};

function byRequestType(rows) {
  const m = new Map();
  for (const r of rows) m.set(r.requestType || '—', (m.get(r.requestType || '—') || 0) + 1);
  const top = [...m.entries()].sort((a, b) => b[1] - a[1]);
  const shown = top.slice(0, 4).map(([k, n]) => `${k} ${n}`);
  return shown.join(' · ') + (top.length > 4 ? ` · ${top.length - 4} more types` : '');
}

function summaryRow(v, rows, st, act) {
  const open = !!(st.open && st.open[v]);
  const text = (GROUP_TEXT[v] || ((n) => `${n} ${meta(v).label.toLowerCase()}`))(rows.length);
  const detail = v === 'NO_APPROVAL_RECORD' ? ` — by request type: ${byRequestType(rows)}` : '';
  const lim = (st.openLimit && st.openLimit[v]) || PAGE;
  return h('div', { class: 'grp' },
    h('button', { class: 'lr sum', 'aria-expanded': String(open), onclick: () => act.toggleGroup(v) },
      h('span', { class: 'v' }, tag(v)),
      h('span', { class: 'sent' }, text + detail + ' '), h('b', null, open ? '(hide)' : '(show)')),
    open ? rows.slice(0, lim).map((r) => row(r, act.open)) : null,
    open && rows.length > lim ? h('div', { class: 'more' }, h('button', { onclick: () => act.moreGroup(v) }, `Show ${Math.min(PAGE * 2, rows.length - lim)} more · ${rows.length - lim} not shown`)) : null);
}

export function listView(d, st, act) {
  const c = d.counts || { total: 0, byVerdict: {} };
  if (st.filter === 'EXCEPTIONS') return page(d, st, act, c, exceptionsList(d, st, act));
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
  return page(d, st, act, c, listEl);
}

function exceptionsList(d, st, act) {
  const exc = EXCEPTIONS.flatMap((v) => d.rows.filter((r) => r.verdict === v));
  const rest = ORDER.filter((v) => !EXCEPTIONS.includes(v)).map((v) => [v, d.rows.filter((r) => r.verdict === v)]).filter(([, rs]) => rs.length);
  return h('div', { class: 'list', role: 'region', 'aria-label': `Exceptions: ${exc.length}; other verdicts summarised` },
    h('div', { class: 'lh', 'aria-hidden': 'true' }, h('span', null, 'Key'), h('span', null, 'Request type'), h('span', { class: 'c' }, 'Jira credits'), h('span'), h('span', { class: 'r' }, 'Vote recorded'), h('span', null, 'Verdict')),
    exc.map((r) => row(r, act.open)),
    exc.length === 0 ? h('div', { class: 'more' }, 'No exceptions: every change with an approval step credits a person who voted, or an app.') : null,
    rest.map(([v, rs]) => summaryRow(v, rs, st, act)));
}

function page(d, st, act, c, listEl) {
  const last = d.health && d.health.lastScan;
  const next = d.schedule && d.schedule.lastStartAt ? new Date(Date.parse(d.schedule.lastStartAt) + 3600_000).toISOString() : null;
  const chip = (v, n, text, dot) => h('button', { class: 'chip', 'aria-pressed': String(st.filter === v), onclick: () => act.filter(v) },
    dot !== undefined ? h('i', { class: dot, 'aria-hidden': 'true' }) : null, text, ' ', h('b', null, String(n)));
  return h('div', null,
    h('div', { class: 'over' }, `Change approvals · ${d.config && d.config.periodDays ? 'last ' + d.config.periodDays + ' days' : 'all time'} · ${plural(c.total, 'change')} checked`),
    hero(d),
    h('p', { class: 'lede' }, 'A ghost is a change Jira credits to a person whose own vote was never recorded.'),
    h('div', { class: 'meta' }, [last ? `last scan ${timeLocal(last.finishedAt)}` : 'no finished scan', next ? `next re-check ${timeLocal(next)}` : null, d.config && d.config.changeTypes ? d.config.changeTypes : 'change-like request types', d.answered && (d.answered.ratified + d.answered.disputed + d.answered.rule) ? `${d.answered.ratified} ratified · ${d.answered.disputed} disputed · ${d.answered.rule} rule` : null].filter(Boolean).join(' · ')),
    act.busy ? h('div', { class: 'msg', role: 'status' }, act.busy) : null,
    act.note ? h('div', { class: 'msg warn', role: 'status' }, act.note) : null,
    banner(d, act),
    h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter by verdict' },
      chip('EXCEPTIONS', EXCEPTIONS.reduce((n, v) => n + ((c.byVerdict && c.byVerdict[v]) || 0), 0), 'Exceptions'),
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
