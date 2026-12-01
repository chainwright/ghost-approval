// A: the global page. Split-flap count headline, then the calm list (direction 1), filters by verdict.
import { h, timeLocal, plural } from './dom.js';
import { flap, flipOnce } from './flap.js';
import { ORDER, EXCEPTIONS, OPEN_QUESTIONS, meta, isGhost, tag, answerLine, voteLabel, dispositionLine } from './verdict.js';
import { matchBoard } from './detail.js';
import { openIssue } from './api.js';
import { banner } from './states.js';
import { periodBar, populationNotes, freezeBox, periodLabel } from './audit.js';

const PAGE = 60;

// D6 (P0 9): the hero says what the count is in audit words, and the no-approval-step count is context, not a failure
// rate (seat 02: "552 NO APPROVAL RECORD" read as "96% of my changes failed").
function hero(d) {
  const c = d.counts || { total: 0, ghost: 0, noRecord: 0, byVerdict: {} };
  const g = c.ghost;
  const word = g === 1 ? 'GHOST' : 'GHOSTS';
  const ctx = c.noRecord ? `${c.noRecord} ${c.noRecord === 1 ? 'request has' : 'requests have'} no approval step — context, not exceptions` : 'Every change checked has an approval step';
  const line = `${g} ${g === 1 ? 'approval' : 'approvals'} not attributable (${g === 1 ? 'ghost' : 'ghosts'}) in ${c.total} ${c.total === 1 ? 'change' : 'changes'} checked. ${ctx}.`;
  const el = h('div', { class: 'heroA' },
    h('div', { class: 'lft' },
      h('h1', { class: 'big', 'aria-label': line },
        flap(String(g), { cls: 'xl' + (g > 0 ? ' red' : '') }),
        flap(word, { cls: 'xl' })),
      h('div', { class: 'hsub', 'aria-hidden': 'true' }, `${g === 1 ? 'Approval' : 'Approvals'} not attributable to the approver of record`)),
    h('div', { class: 'cnt', 'aria-hidden': 'true' },
      h('div', { class: 'ln' }, flap(`${c.total} CHECKED`, { cls: 'md' })),
      h('div', { class: 'hctx' }, ctx)));
  // D8 (P0 12): the counter flips once per new count in this browser session: not on a filter click, a period change
  // or a reload with the same numbers.
  flipOnce(el, `hero:${g}:${c.total}`, 200);
  return el;
}

/** D6 (P0 1): a site with no ghost yet shows how to make one with your own name, instead of a dead "0 GHOSTS" page.
 *  D9 (P0 11): the card no longer depends on the period in view or on a finished first scan (the condition is the whole
 *  site's ghost count, d.site). It lists this site's own changes: the ones waiting for approval now (step 1), and the
 *  latest ones a person approved, with the two boards playing on the newest. Nothing here is seeded or invented. */
export const showReproduce = (d) => (d.site ? d.site.ghost === 0 : !!d.counts && d.counts.ghost === 0 && !d.period);

export function reproduceCard(d, act) {
  const watching = !!act.watching;
  const site = d.site || { total: 0, ghost: 0, waiting: [], approved: [] };
  const scanned = !!(d.health && d.health.lastScan);
  const latest = site.approved[0] || null;
  const card = act.card && latest && act.card.key === latest.key && act.card.row ? act.card : null;
  const mb = card ? matchBoard(card.row, card.det) : null;
  const day = (iso) => { const t = new Date(iso); return isNaN(t) ? '' : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); };
  return h('section', { class: 'repro', 'aria-labelledby': 'reproh' },
    h('div', { class: 'over' }, 'Not reproduced on this site yet'),
    h('h2', { id: 'reproh', class: 'rh disp' }, 'Reproduce it here in 90 s'),
    mb ? h('div', { class: 'rboard' },
      h('p', { class: 'dp' }, latest.mine ? 'Your latest approved change, ' : latest.newest === false ? 'A recent approved change on this site, ' : 'The latest approved change on this site, ',
        h('button', { class: 'linkbtn', onclick: () => act.open(latest.key) }, latest.key), `, approved ${day(latest.completedAt)}. Jira keeps two records of it, and here they agree:`),
      mb.cmp, mb.head,
      h('p', { class: 'dp next' }, h('b', null, 'Make the last line not match: 3 steps ↓'))) : null,
    h('p', { class: 'dp' }, scanned
      ? 'No change on this site is a ghost yet. Make one with your own name. You need project admin on a service space with change approvals.'
      : 'This site has not finished its first scan yet, so no change is listed here. The recipe works the same: make a ghost with your own name. You need project admin on a service space with change approvals.'),
    h('ol', { class: 'steps' },
      h('li', null, h('b', null, 'Pick a change waiting for approval'), ' with you as an approver. Raise it on behalf of a colleague, so you are not its reporter.',
        scanned ? h('span', { class: 'cand' }, site.waiting.length
          ? ['Waiting for approval on this site now: ', site.waiting.map((w, i) => [i ? ', ' : '', h('button', { class: 'linkbtn', title: w.requestType || '', onclick: () => openIssue(w.key) }, w.key)]), '. Check that you are one of its approvers.']
          : 'No change on this site is waiting for approval right now, so raise a new one.') : null),
      h('li', null, h('b', null, 'Add a rule: '), 'Project settings → Automation → Create rule. Trigger ', h('i', null, 'Work item commented'), ', action ', h('i', null, 'Approve/Decline request'), ' → Approve. In Rule details set ', h('b', { class: 'hl' }, 'Actor: you'), '. Turn it on.'),
      h('li', null, h('b', null, 'Comment on that change. '), 'The rule approves it under your name. The row lands here within seconds, credited to you, without waiting for the hourly re-check.')),
    scanned && site.approved.length ? h('p', { class: 'cand' }, 'Latest approved changes on this site, for comparison: ',
      site.approved.map((a, i) => [i ? ' · ' : '', h('button', { class: 'linkbtn', onclick: () => act.open(a.key) }, a.key), ` ${a.credited}, ${day(a.completedAt)}`])) : null,
    scanned && !site.approved.length ? h('p', { class: 'cand' }, site.total ? `None of the ${site.total} changes scanned on this site has an approval a person made by hand, so there is no approved change to show the boards on yet.` : 'The scan found no change on this site yet.') : null,
    h('div', { class: 'acts' },
      d.admin ? h('button', { class: 'btn pri', onclick: () => act.scan(true), disabled: !!act.busy }, 'Scan now') : null,
      h('button', { class: 'btn', 'aria-expanded': String(!!act.showRec), onclick: act.toggleRec }, act.showRec ? 'Hide the recording' : 'Watch the labelled recording')),
    act.showRec ? h('figure', { class: 'rec' },
      h('video', { src: './recording/reproduce_on_dev_site.mp4', controls: true, muted: true, playsinline: true, preload: 'metadata', 'aria-label': 'Recording of the page flipping after a rule fires, on the builder’s own dev site' }),
      h('figcaption', null, 'Recorded on the builder’s own dev site (one-atlas-tgca), 29 Nov 2026, build 0.6.0-d6: a comment fires a rule whose Actor is the builder, and the page flips by itself. Not data from this site.')) : null,
    h('p', { class: 'note', role: 'status' }, watching ? 'Watching for new approvals on this page… ' : '', 'Delete the rule afterwards. Ghost Approval never creates rules and never approves anything.'));
}

function row(r, open) {
  const m = meta(r.verdict);
  const g = isGhost(r.verdict);
  const gap = r.verdict === 'NO_APPROVAL_RECORD';
  const noPerson = !r.credited || r.credited === '—';
  // D9 (P0 9): every exception row says what the change manager decided, or that nothing is decided yet.
  const disp = r.disposition ? dispositionLine(r.disposition) : r.needsDisposition ? 'No disposition yet · open the row to record one' : '';
  const label = `${r.key}, ${m.label}. Jira credits ${noPerson ? 'nobody' : r.credited}; vote recorded: ${r.recordedVote}. ${r.sentence}${r.answer ? ' ' + answerLine(r.answer) + '.' : ''}${disp ? ' ' + disp + '.' : ''}`;
  const go = () => open(r.key);
  return h('div', { class: `lr${g ? ' g' : ''}${gap ? ' gap' : ''}`, role: 'link', tabindex: '0', 'aria-label': label,
    onclick: go, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } } },
  h('span', { class: 'k' }, r.key),
  h('span', { class: 'rt' }, r.requestType),
  h('span', { class: 'cr' }, h('span', { class: 'pill' + (noPerson ? ' dash' : '') }, noPerson ? 'nobody' : r.credited)),
  h('span', { class: 'seam', 'aria-hidden': 'true' }, g ? h('span', { class: 'ne' }, '≠') : h('span', { class: 'eq' + (m.seam === '=' ? '' : ' n') }, m.seam)),
  h('span', { class: 'rc' }, r.recordedVote === '—'
    ? h('span', { class: 'pill dash' }, gap ? 'no record' : '—')
    : [h('span', { class: 'pill', title: voteLabel(r.recordedVote).title }, voteLabel(r.recordedVote).short),
      voteLabel(r.recordedVote).src ? h('small', { class: 'src' }, voteLabel(r.recordedVote).src) : null]),
  h('span', { class: 'v' }, tag(r.verdict)),
  (g || gap || EXCEPTIONS.includes(r.verdict) || OPEN_QUESTIONS.includes(r.verdict)) ? h('span', { class: 'sent' }, g ? h('b', null, 'Ghost: not attributable. ') : null, r.sentence) : null,
  r.answer ? h('span', { class: 'ans' }, answerLine(r.answer)) : null,
  disp ? h('span', { class: 'ans dsp' + (r.disposition ? '' : ' need') }, disp) : null);
}

// Default view (Hana, D4): exceptions first, in severity order; every other verdict is ONE collapsed summary row, so a
// ghost is never one line in a wall of 584 "no approval record" rows. Filters (chips) still show any verdict in full.
export { EXCEPTIONS };
const GROUP_TEXT = {
  NO_APPROVAL_RECORD: (n) => `${n} with no approval step, or not a service request: context, not exceptions`,
  PERSON: (n) => `${n} with the credited person's own approved vote recorded (an agent acting on that person's account would look the same)`,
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
  const open = OPEN_QUESTIONS.flatMap((v) => d.rows.filter((r) => r.verdict === v));
  const rest = ORDER.filter((v) => !EXCEPTIONS.includes(v) && !OPEN_QUESTIONS.includes(v)).map((v) => [v, d.rows.filter((r) => r.verdict === v)]).filter(([, rs]) => rs.length);
  return h('div', { class: 'list', role: 'region', 'aria-label': `Exceptions: ${exc.length}; open questions: ${open.length}; other verdicts summarised` },
    h('div', { class: 'lh', 'aria-hidden': 'true' }, h('span', null, 'Key'), h('span', null, 'Request type'), h('span', { class: 'c' }, 'Jira credits'), h('span'), h('span', { class: 'r' }, 'Vote recorded'), h('span', null, 'Verdict')),
    exc.map((r) => row(r, act.open)),
    exc.length === 0 ? h('div', { class: 'more' }, 'No exceptions: no ghost, no change that went ahead without approval, no self-approval.') : null,
    exc.length && d.dispositions ? h('div', { class: 'subh' }, d.dispositions.needed ? `Dispositions: ${d.dispositions.recorded} of ${exc.length} recorded · ${d.dispositions.needed} still ${d.dispositions.needed === 1 ? 'needs' : 'need'} the change manager` : `Dispositions: all ${exc.length} recorded`) : null,
    // D8 (P0 8, seat 02): a pending step is not an exception; it is listed here, under its own heading, and not counted.
    open.length ? h('div', { class: 'subh' }, `Open questions, not counted as exceptions: ${open.length}`) : null,
    open.map((r) => row(r, act.open)),
    rest.map(([v, rs]) => summaryRow(v, rs, st, act)));
}

function page(d, st, act, c, listEl) {
  const last = d.health && d.health.lastScan;
  const next = d.schedule && d.schedule.lastStartAt ? new Date(Date.parse(d.schedule.lastStartAt) + 3600_000).toISOString() : null;
  const chip = (v, n, text, dot) => h('button', { class: 'chip', 'aria-pressed': String(st.filter === v), onclick: () => act.filter(v) },
    dot !== undefined ? h('i', { class: dot, 'aria-hidden': 'true' }) : null, text, ' ', h('b', null, String(n)));
  return h('div', null,
    h('div', { class: 'over' }, `Change approvals · ${d.period ? `${d.period.label} (${d.period.from} – ${d.period.to}, by approval date)` : periodLabel(d)} · ${plural(c.total, 'change')}`),
    periodBar(d, st, act),
    hero(d),
    // D6 (hound B1): the old lede claimed the vote never existed; the rows show it as pending. Said as the records say it.
    h('p', { class: 'lede' }, 'A ghost: Jira credits a person with the approval, but that person’s own vote is not recorded as approved. In audit terms, the approval is not attributable to the approver of record.'),
    // D9 (P0 11): on a site with no ghost the card comes right under the count, before the population small print.
    showReproduce(d) ? reproduceCard(d, act) : null,
    h('div', { class: 'meta' }, [last ? `last checked ${timeLocal(last.finishedAt)}` : 'no finished scan', next ? `next re-check ${timeLocal(next)}` : null, d.config && d.config.changeTypes ? d.config.changeTypes : 'change-like request types', d.answered && (d.answered.ratified + d.answered.disputed + d.answered.rule) ? `${d.answered.ratified} confirmed (self-attested) · ${d.answered.disputed} disputed · ${d.answered.rule} rule` : null].filter(Boolean).join(' · ')),
    populationNotes(d),
    act.liveNote ? h('div', { class: 'msg ok', role: 'status' }, act.liveNote) : null,
    act.busy ? h('div', { class: 'msg', role: 'status' }, act.busy) : null,
    act.note ? h('div', { class: 'msg warn', role: 'status' }, act.note) : null,
    banner(d, act),
    freezeBox(d, st, act),
    h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter by verdict' },
      chip('EXCEPTIONS', EXCEPTIONS.reduce((n, v) => n + ((c.byVerdict && c.byVerdict[v]) || 0), 0), 'Exceptions'),
      chip('ALL', c.total, 'All'),
      ORDER.filter((v) => c.byVerdict && c.byVerdict[v]).map((v) => chip(v, c.byVerdict[v], meta(v).chip, meta(v).dot))),
    listEl,
    about(d, act));
}

// D6 (P0 9, seat 02 "footer jargon"): everyone sees the build; engineering counters sit behind an admin-only
// Diagnostics disclosure, in plain words.
function about(d, act) {
  const hl = d.health || {};
  const t = hl.trigger || { events: 0, snapshots: 0 };
  const s = d.schedule;
  const said = (o) => String(o || '').replace(/^answered:/, 'answered ').replace(/^refused:key_off_list$/, 'refused (project not allowed)').replace(/^refused:caller_off_list$/, 'refused (caller not allowed)').replace(/^refused:/, 'refused ').replace(/_/g, ' ');
  return h('footer', { class: 'foot', 'aria-label': 'About this app' },
    h('span', null, `Ghost Approval build ${hl.build || ''}`),
    act.live ? null : h('span', null, 'dev fixture · people are fictional'),
    d.admin ? h('details', { class: 'diag' },
      h('summary', null, 'Diagnostics (admins only)'),
      h('span', null, 'How it reads: a copy of both records at the approval moment, plus an hourly re-read as the app'),
      h('span', null, `Jira update events seen ${t.events} · approval-time copies kept ${t.snapshots}`),
      h('span', null, s ? `Hourly re-check: ${plural(s.runs, 'run')} · last ${timeLocal(s.lastStartAt)}` : 'Hourly re-check: not run yet'),
      d.mcpCalls && d.mcpCalls.length ? h('span', null, `Rovo tool calls: ${d.mcpCalls.slice(0, 3).map((x) => `${timeLocal(x.at)} ${x.key} ${said(x.outcome)}`).join(' · ')}`) : null) : null,
    d.admin ? h('div', { class: 'acts' }, h('button', { class: 'btn', onclick: () => act.scan(true), disabled: !!act.busy }, 'Scan now')) : null);
}
