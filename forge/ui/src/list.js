// A: the global page. Split-flap count headline, then the calm list (direction 1), filters by verdict.
import { h, timeLocal, plural } from './dom.js';
import { flap, flipOnce } from './flap.js';
import { ORDER, EXCEPTIONS, OPEN_QUESTIONS, EXCEPTION_WORDS, GHOSTS_FILTER, meta, isGhost, tag, answerLine, voteLabel, dispositionLine, avatar } from './verdict.js';
import { matchBoard } from './detail.js';
import { openIssue } from './api.js';
import { banner } from './states.js';
import { periodBar, populationNotes, freezeBox, periodLabel } from './audit.js';

const PAGE = 60;

// D10 (build-r3 P0 6, 8, 13; seats 02, 12, WOW). The first screen, top to bottom:
//   1. one plain line per persona (change manager, auditor), above the counter;
//   2. the counter. The split-flap board is spent only when there is a ghost to announce (g ≥ 1). With no ghost there is
//      no giant "0 GHOSTS": a plain count of the exceptions the scan did find, and the most serious one leads;
//   3. every number adds up: the breakdown line sums to the Exceptions chip ("1 GHOST" vs "Exceptions 3" no longer reads
//      as two different counts).
export function exceptionCounts(c) {
  const bv = (c && c.byVerdict) || {};
  const parts = EXCEPTION_WORDS.map(([vs, words]) => [vs.reduce((n, v) => n + (bv[v] || 0), 0), words]).filter(([n]) => n > 0);
  return { total: parts.reduce((n, [x]) => n + x, 0), parts, text: parts.map(([n, w]) => `${n} ${w}`).join(' · ') };
}

/** One plain line per persona, above the counter. No jargon: what you do here today. */
export function personaLines(d) {
  const c = d.counts || { total: 0 };
  const ex = exceptionCounts(c);
  const need = d.dispositions ? d.dispositions.needed : ex.total;
  const where = d.period ? `in ${d.period.label}` : 'on this site';
  const look = `${plural(ex.total, 'change')} ${where} ${ex.total === 1 ? 'needs' : 'need'} a second look before the audit`;
  const mgr = !c.total ? (d.period ? `No change is dated in ${d.period.label}.` : 'No change has been checked yet.')
    : !ex.total ? `Nothing ${where} needs your decision: no exception in ${plural(c.total, 'change')} checked.`
      : need ? `${look}; ${need} still ${need === 1 ? 'waits' : 'wait'} for your decision. Open a row to record it.`
        : `${look}; your decision is recorded on each.`;
  const aud = c.total
    ? `Pick the period, press “Freeze this population”, then download the CSV. It lists who Jira credits, every vote on record and each decision above, and you can re-check its fingerprint yourself.`
    : 'Once the changes are read, you freeze a period and download it as a CSV you can re-check yourself.';
  return h('div', { class: 'who', role: 'group', 'aria-label': 'What this page is for' },
    h('p', null, h('b', null, 'Change manager: '), mgr),
    h('p', null, h('b', null, 'Auditor: '), aud));
}

function hero(d) {
  const c = d.counts || { total: 0, ghost: 0, noRecord: 0, byVerdict: {} };
  const g = c.ghost;
  const ex = exceptionCounts(c);
  const checked = `${plural(c.total, 'change')} checked`;
  const ctx = c.noRecord ? `${c.noRecord} more ${c.noRecord === 1 ? 'request has' : 'requests have'} no approval step and ${c.noRecord === 1 ? 'is' : 'are'} not implemented yet, or ${c.noRecord === 1 ? 'is' : 'are'} not service ${c.noRecord === 1 ? 'request' : 'requests'}: listed below as context.` : '';
  if (g > 0) {
    const word = g === 1 ? 'GHOST' : 'GHOSTS';
    const others = ex.total - g;
    const line = `${g} ${g === 1 ? 'approval' : 'approvals'} not attributable (${g === 1 ? 'ghost' : 'ghosts'}) in ${checked}. ${plural(ex.total, 'exception')} in total: ${ex.text}.`;
    const el = h('div', { class: 'heroA' },
      h('div', { class: 'lft' },
        h('h1', { class: 'big', 'aria-label': line },
          flap(String(g), { cls: 'xl red' }),
          flap(word, { cls: 'xl' })),
        h('div', { class: 'hsub', 'aria-hidden': 'true' }, `${g === 1 ? 'Approval' : 'Approvals'} not attributable to the approver of record`)),
      h('div', { class: 'cnt', 'aria-hidden': 'true' },
        h('div', { class: 'hsum' }, others > 0 ? `${plural(ex.total, 'exception')} in ${checked}: ` : `${plural(ex.total, 'exception')} in ${checked}.`, others > 0 ? h('span', null, ex.text + '.') : null),
        ctx ? h('div', { class: 'hctx' }, ctx) : null));
    // D8 (P0 12): the counter flips once per new count in this browser session: not on a filter click, a period change
    // or a reload with the same numbers.
    flipOnce(el, `hero:${g}:${c.total}`, 200);
    return el;
  }
  // No ghost: say what the scan did find, in plain type. The "make one" card and the lead finding carry the screen.
  const head = ex.total ? `${plural(ex.total, 'exception')} in ${checked}` : c.total ? `No exception in ${checked}` : d.period ? `No change dated in ${d.period.label}` : 'No change checked yet';
  return h('div', { class: 'heroP' },
    h('h1', { class: 'hplain' }, head),
    h('p', { class: 'hsum' }, ex.total ? [h('span', null, ex.text + '. '), 'No approval is mis-credited (0 ghosts).'] : c.total ? 'No approval is mis-credited, none went ahead unapproved, none was self-approved.' : ''),
    ctx ? h('p', { class: 'hctx' }, ctx) : null);
}

/** D10 (P0 6): with no ghost on the site, the first thing under the count is the most serious exception the scan did
 *  find on this site's own data (for example a self-approved sample change), with its sentence and one button. */
export function leadFinding(d, act) {
  if (!d.site || d.site.ghost !== 0) return null;
  const inView = (d.rows || []).find((r) => EXCEPTIONS.includes(r.verdict));
  const L = inView ? { key: inView.key, verdict: inView.verdict, sentence: inView.sentence, requestType: inView.requestType } : d.site.lead;
  if (!L) return null;
  const n = inView ? exceptionCounts(d.counts).total : d.site.exceptions;
  return h('section', { class: 'lead', 'aria-labelledby': 'leadh' },
    h('div', { class: 'over' }, inView || !d.period ? 'Most serious finding on this site' : 'Most serious finding on this site · outside the period in view'),
    h('h2', { id: 'leadh', class: 'leadh' }, tag(L.verdict, meta(L.verdict).label), h('span', { class: 'leadk' }, L.key), L.requestType ? h('span', { class: 'leadrt' }, L.requestType) : null),
    h('p', { class: 'leads' }, L.sentence),
    h('div', { class: 'acts' },
      h('button', { class: 'btn pri', onclick: () => act.open(L.key) }, `Open ${L.key}`),
      n > 1 ? h('span', { class: 'leadn' }, `${n - 1} more ${n - 1 === 1 ? 'exception' : 'exceptions'} in the list below`) : null));
}

/** D6 (P0 1): a site with no ghost yet shows how to make one with your own name, instead of a dead "0 GHOSTS" page.
 *  D9 (P0 11): the card no longer depends on the period in view or on a finished first scan (the condition is the whole
 *  site's ghost count, d.site). It lists this site's own changes: the ones waiting for approval now (step 1), and the
 *  latest ones a person approved, with the two boards playing on the newest. Nothing here is seeded or invented. */
export const showReproduce = (d) => (d.site ? d.site.ghost === 0 : !!d.counts && d.counts.ghost === 0 && !d.period);

/** D17 (r5 P0 1): the Free-plan path, click by click, as walked in the Jira screens of a Free site on 2026-12-02 with no
 *  REST call and no trial (../../../../d17/FREE_PATH_WALK.md). The D13 list started at the change-management workflow,
 *  which a Free site cannot have: the template that brings it is marked Premium, and both of our fresh sites had made that
 *  space by REST. The same four chains, word for word, are in kit/JUDGES_GUIDE.md ("Before step 1") and in the Devpost
 *  "Free plan first" row; scripts/check.mjs and d17/path_vs_texts.py compare them. */
export const FREE_PATH = [
  ['A service space', ['Spaces', 'Create space', '“Basic IT service management”', 'Use template', 'name, and any Team type (required; we picked “Information technology (IT)”)', 'Create space']],
  ['A request type with an approval step', ['Space settings', 'Request management', 'Request types', 'Service requests', 'Create request type', 'Create blank', 'Name “Request a change”', 'any Portal group', 'Work type “[System] Service request with approvals”', 'Add to space']],
  ['Let yourself approve', ['Space settings', 'Request management', 'Workflows', 'Edit workflow on “Service Request Fulfilment with Approvals”', 'status “Waiting for approval”', '“1 person added to the Approvers field must approve”', 'Next', 'under “Exclude approvers from:” remove Reporter and Assignee', 'Add', 'Update workflow']],
  ['A request waiting for you', ['Create', 'Request type “Request a change”', 'switch off “Use request type fields”', 'Approvers: you', 'Create']],
];
export const FREE_PLAN_STEPS = FREE_PATH.flatMap(([, steps]) => steps);
export const freePath = () => h('ol', { class: 'steps free' }, FREE_PATH.map(([head, steps]) => h('li', null, h('b', null, head + ': '), steps.join(' → ') + '.')));
export const FREE_WHY = 'On the Free plan the “IT service management” template, the one with change requests, is marked Premium. The Basic one is enough:';
export const FREE_AFTER = 'Step 3 is there because that workflow keeps the reporter and the assignee out of the approvers, and alone on a site you are the reporter. A request raised before step 3 does not list you: raise a new one. On Premium or Enterprise the “IT service management” template works as well; its change requests come with an approval step.';
export function reproduceCard(d, act) {
  // D10 (P0 6, seat 02): when a real finding leads the screen, the recipe waits behind one line; it is open by default
  // only when the scan found nothing to show (then it is the lead), or before the first scan.
  if (act.reproOpen === false) {
    return h('section', { class: 'repro shut', 'aria-labelledby': 'reproh' },
      h('p', { id: 'reproh', class: 'rline' }, h('b', null, 'No ghost on this site yet. '), 'A ghost is an approval Jira credits to a person whose own vote is not recorded. You can make one with your own name on a test request. On a brand-new Free site our one timed walk took 11 min 59 s from the install link to the ghost on this page. ',
        h('button', { class: 'linkbtn', 'aria-expanded': 'false', onclick: act.toggleRepro }, 'Show the steps')));
  }
  const site = d.site || { total: 0, ghost: 0, waiting: [], approved: [] };
  const scanned = !!(d.health && d.health.lastScan);
  const latest = site.approved[0] || null;
  const card = act.card && latest && act.card.key === latest.key && act.card.row ? act.card : null;
  const mb = card ? matchBoard(card.row, card.det) : null;
  const day = (iso) => { const t = new Date(iso); return isNaN(t) ? '' : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); };
  return h('section', { class: 'repro', 'aria-labelledby': 'reproh' },
    h('div', { class: 'over' }, 'No ghost on this site yet'),
    // D13 (r4 P0 4): the heading promises no time and says what the records say: the vote is still pending.
    // D17 (r5 P0 6): measured times only; the rounded guesses of the first site are gone.
    // D19 (r6 P0 7, P0 4): ONE setup number, and it says what it spans: the walk of 2026-12-02 on a brand-new Free site,
    // production 3.0.0, from the install link to the ghost on this page (d19/SITE4_WALK.md: 869 s; rule on at 701 s;
    // approval +3.36 s by our poll; boards +13.49 s; no "Scan again", no "Scan now"). The page times are the six runs of
    // 1–2 Dec 2026: 7.53, 7.98, 8.96, 9.65, 10.3 and 13.49 s. The D17 time (a second space on a site that already had
    // the app and a scan) is no longer quoted here.
    h('h2', { id: 'reproh', class: 'rh' }, 'Make Jira credit you with an approval while your own vote is still pending'),
    h('p', { class: 'cand' }, h('b', null, 'How long: '), '11 min 59 s from the install link to the ghost on this page, on a brand-new Free site with nothing set up, production 3.1.0. That is one walk (2 Dec 2026): the clicks were sent by a script, with stops to read each screen, so allow about that by hand. Jira decided the approval within 4 s of the comment, and this page opened the boards 7.5 to 13.5 s after it (six runs, 1–2 Dec 2026) with no “Scan now”.'),
    mb ? h('div', { class: 'rboard' },
      h('p', { class: 'dp' }, latest.mine ? 'Your latest approved change, ' : latest.newest === false ? 'A recent approved change on this site, ' : 'The latest approved change on this site, ',
        h('button', { class: 'linkbtn', onclick: () => act.open(latest.key) }, latest.key), `, approved ${day(latest.completedAt)}. Jira keeps two records of it, and here they agree:`),
      mb.cmp, mb.head,
      h('p', { class: 'dp next' }, h('b', null, 'Make the last line not match: 3 steps ↓'))) : null,
    h('p', { class: 'dp' }, scanned
      ? 'No change on this site is a ghost yet. Make one with your own name. You need project admin on a service space whose change requests have a working approval step.'
      : 'No change from this site is listed here yet. The recipe works the same: make a ghost with your own name. You need project admin on a service space whose change requests have a working approval step.'),
    // D12: the card says what kit/JUDGES_GUIDE.md says, in today's Jira words (fresh free site, 2026-12-01).
    // D17: on the new-site setup state the same path is the first step of the page, so the card does not print it twice.
    act.freeShown ? null : [h('p', { class: 'cand' }, h('b', null, 'Free plan first: '), FREE_WHY), freePath(), h('p', { class: 'cand' }, FREE_AFTER)],
    h('ol', { class: 'steps' },
      h('li', null, h('b', null, 'Pick a change waiting for approval'), ' with you as an approver. Alone on the site? Raise it yourself: a rule approval stays a ghost.',
        scanned ? h('span', { class: 'cand' }, site.waiting.length
          ? ['Waiting for approval on this site now: ', site.waiting.map((w, i) => [i ? ', ' : '', h('button', { class: 'linkbtn', title: w.requestType || '', onclick: () => openIssue(w.key) }, w.key)]), '. Check that you are one of its approvers.']
          : 'No change on this site is waiting for approval right now, so raise a new one.') : null),
      h('li', null, h('b', null, 'Add a rule: '), 'Space settings → Automation → Create flow → Create from scratch. Trigger ', h('i', null, 'Work item commented'), ', action ', h('i', null, 'Approve/Decline request'), ' → Approve. Then ⋯ (top right) → Settings → ', h('b', { class: 'hl' }, 'Actor: you'), '. If you are not offered, pick ', h('i', null, 'User who triggered the event'), ' (then the comment in step 3 must be your own), not Automation for Jira. ', h('b', null, 'Enable'), ' (top right; older Jira: Save and enable).'),
      h('li', null, h('b', null, 'Comment on that change, then come back to this tab. '), 'The rule approves it under your name. Within seconds, without waiting for the hourly re-check, this page opens the two boards for that change, with your name on them.')),
    h('p', { class: 'cand' }, h('b', null, 'Scan now before Freeze: '), 'if you go on to freeze a period for the auditor, a Jira admin presses Scan now first, so the freeze holds this change as Jira has it now. When you are done: export the flows first if you want “Which rule?” to name yours (Space settings → Automation → Global administration → More actions → Export flows, then load the file in Settings here), delete the flow (Automation → the flow’s ⋯ → Delete flow), and on a site you keep, put Reporter and Assignee back under “Exclude approvers from:” (the same workflow dialog as in the Free-plan steps).'),
    scanned && site.approved.length ? h('p', { class: 'cand' }, 'Latest approved changes on this site, for comparison: ',
      site.approved.map((a, i) => [i ? ' · ' : '', h('button', { class: 'linkbtn', onclick: () => act.open(a.key) }, a.key), ` ${a.credited}, ${day(a.completedAt)}`])) : null,
    scanned && !site.approved.length ? h('p', { class: 'cand' }, site.total ? `None of the ${site.total} changes scanned on this site has an approval a person made by hand, so there is no approved change to show the boards on yet.` : 'The scan found no change on this site yet.') : null,
    h('div', { class: 'acts' },
      d.admin ? h('button', { class: 'btn pri', onclick: () => act.scan(true), disabled: !!act.busy }, 'Scan now') : null,
      h('button', { class: 'btn', 'aria-expanded': String(!!act.showRec), onclick: act.toggleRec }, act.showRec ? 'Hide the recording' : 'Watch the labelled recording'),
      act.toggleRepro && act.reproOpen === true && act.reproCanShut ? h('button', { class: 'btn q', 'aria-expanded': 'true', onclick: act.toggleRepro }, 'Hide the steps') : null),
    act.showRec ? h('figure', { class: 'rec' },
      h('video', { src: './recording/reproduce_on_dev_site.mp4', controls: true, muted: true, playsinline: true, preload: 'metadata', 'aria-label': 'Recording of the page flipping after a rule fires, on the builder’s own dev site' }),
      h('figcaption', null, 'Recorded on the builder’s own dev site (one-atlas-tgca), 29 Nov 2026, build 0.6.0-d6: a comment fires a rule whose Actor is the builder, and the page flips by itself. Not data from this site.')) : null,
    watchLine(act),
    // D13 (D13_TODO): the delete step is said once, above; this line no longer repeats it.
    h('p', { class: 'note' }, 'Ghost Approval never creates rules and never approves anything.'));
}

/** D13 (r4 P0 13): what the live watch is doing, in both states, with a way to start it again. Shown on the recipe card
 *  and, when there is no card, under the page's meta line. */
export function watchLine(act) {
  const w = act.watch;
  if (!w || !w.text) return null;
  return h('p', { class: 'note watch' + (w.again ? ' off' : ''), role: 'status', id: 'watchline', tabindex: '-1' }, w.text,
    w.again ? [' ', h('button', { class: 'linkbtn', onclick: act.watchAgain }, 'Watch again')] : null);
}

function row(r, open) {
  const m = meta(r.verdict);
  const g = isGhost(r.verdict);
  const gap = r.verdict === 'NO_APPROVAL_RECORD';
  const noPerson = !r.credited || r.credited === '—';
  // D9 (P0 9): every exception row says what the change manager decided, or that nothing is decided yet.
  const disp = r.disposition ? dispositionLine(r.disposition) : r.needsDisposition ? 'No disposition yet · open the row to record one' : '';
  // D15: the rule line. On a ghost always (also "not measured"); on an app-authored approval only when the loaded file names a candidate.
  const rl = r.rules && (g || r.rules.status === 'some') ? r.rules.line : '';
  const label = `${r.key}, ${m.label}. Jira credits ${noPerson ? 'nobody' : r.credited}; vote recorded: ${r.recordedVote}. ${r.sentence}${r.answer ? ' ' + answerLine(r.answer) + '.' : ''}${disp ? ' ' + disp + '.' : ''}${rl ? ' ' + rl + '.' : ''}`;
  const go = () => open(r.key);
  return h('div', { class: `lr${g ? ' g' : ''}${gap ? ' gap' : ''}`, role: 'link', tabindex: '0', 'aria-label': label,
    onclick: go, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } } },
  h('span', { class: 'k' }, r.key),
  h('span', { class: 'rt' }, r.requestType),
  // D19: a person Jira credits gets an initials avatar beside the name (an app account does not).
  h('span', { class: 'cr' }, h('span', { class: 'pill' + (noPerson ? ' dash' : '') }, noPerson || / \(app\)$/.test(r.credited) ? null : avatar(r.credited), noPerson ? 'nobody' : r.credited)),
  h('span', { class: 'seam', 'aria-hidden': 'true' }, g ? h('span', { class: 'ne' }, '≠') : h('span', { class: 'eq' + (m.seam === '=' ? '' : ' n') }, m.seam)),
  h('span', { class: 'rc' }, r.recordedVote === '—'
    ? h('span', { class: 'pill dash' }, gap ? 'no record' : '—')
    : [h('span', { class: 'pill', title: voteLabel(r.recordedVote).title }, voteLabel(r.recordedVote).short),
      voteLabel(r.recordedVote).cap ? h('small', { class: 'src' }, voteLabel(r.recordedVote).cap) : r.verdict === 'GHOST_NO_SNAPSHOT' ? h('small', { class: 'src', title: 'The app was not watching when this approval happened, so it reads the records afterwards; Jira then lists only the approvers who decided.' }, 'read after the approval') : null]),
  h('span', { class: 'v' }, tag(r.verdict)),
  (g || gap || EXCEPTIONS.includes(r.verdict) || OPEN_QUESTIONS.includes(r.verdict)) ? h('span', { class: 'sent' }, g ? h('b', null, 'Ghost: not attributable. ') : null, r.sentence) : null,
  rl ? h('span', { class: 'ans rule' + (r.rules.status === 'some' ? '' : ' nm') }, rl) : null,
  r.answer ? h('span', { class: 'ans' }, answerLine(r.answer)) : null,
  disp ? h('span', { class: 'ans dsp' + (r.disposition ? '' : ' need') }, disp) : null);
}

// Default view (D4): exceptions first, in severity order; every other verdict is ONE collapsed summary row, so a
// ghost is never one line in a wall of 584 "no approval record" rows. Filters (chips) still show any verdict in full.
export { EXCEPTIONS };
const GROUP_TEXT = {
  NO_APPROVAL_RECORD: (n) => `${n} with no approval step and not implemented yet, or not a service request: context, not exceptions`,
  // D10 (P0 5): counted as exceptions; one line when there are many, so they never bury the rows above.
  NO_APPROVAL_IMPLEMENTED: (n) => `${n} implemented with no approval step on record: exceptions, unless that kind of change is pre-approved (a Jira admin marks the request type as a standard change in Settings)`,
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
  const detail = v === 'NO_APPROVAL_RECORD' || v === 'NO_APPROVAL_IMPLEMENTED' ? ` — by request type: ${byRequestType(rows)}` : '';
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
  const rows = st.filter === 'ALL' ? d.rows : st.filter === GHOSTS_FILTER ? d.rows.filter((r) => isGhost(r.verdict)) : d.rows.filter((r) => r.verdict === st.filter);
  const shown = rows.slice(0, st.limit || PAGE);
  const last = d.health && d.health.lastScan;
  const next = d.schedule && d.schedule.lastStartAt ? new Date(Date.parse(d.schedule.lastStartAt) + 3600_000).toISOString() : null;
  const chip = (v, n, text, dot) => h('button', { class: 'chip', 'aria-pressed': String(st.filter === v), onclick: () => act.filter(v) },
    dot !== undefined ? h('i', { class: dot, 'aria-hidden': 'true' }) : null, text, ' ', h('b', null, String(n)));
  const listEl = h('div', { class: 'list', role: 'region', 'aria-label': `Changes, ${st.filter === 'ALL' ? 'all verdicts' : st.filter === GHOSTS_FILTER ? 'approval not attributable (ghost)' : meta(st.filter).label}: ${rows.length}` },
    h('div', { class: 'lh', 'aria-hidden': 'true' }, h('span', null, 'Key'), h('span', null, 'Request type'), h('span', { class: 'c' }, 'Jira credits'), h('span'), h('span', { class: 'r' }, 'Vote recorded'), h('span', null, 'Verdict')),
    shown.map((r) => row(r, act.open)),
    rows.length > shown.length ? h('div', { class: 'more' }, h('button', { onclick: act.more }, `Show ${Math.min(PAGE * 2, rows.length - shown.length)} more · ${rows.length - shown.length} not shown`)) : null,
    rows.length === 0 ? h('div', { class: 'more' }, 'No change has this verdict.') : null);
  return page(d, st, act, c, listEl);
}

const BULK = 'NO_APPROVAL_IMPLEMENTED', BULK_INLINE = 5;
function exceptionsList(d, st, act) {
  // D10 (P0 5): "implemented with no approval step" can be most of a site. Up to 5 are listed like any exception; more
  // than that become one counted line (still exceptions, still in the count) under the rows that name a person.
  const bulk = d.rows.filter((r) => r.verdict === BULK);
  const fold = bulk.length > BULK_INLINE;
  const exc = EXCEPTIONS.filter((v) => !(fold && v === BULK)).flatMap((v) => d.rows.filter((r) => r.verdict === v));
  const total = exc.length + (fold ? bulk.length : 0);
  const open = OPEN_QUESTIONS.flatMap((v) => d.rows.filter((r) => r.verdict === v));
  const rest = ORDER.filter((v) => !EXCEPTIONS.includes(v) && !OPEN_QUESTIONS.includes(v)).map((v) => [v, d.rows.filter((r) => r.verdict === v)]).filter(([, rs]) => rs.length);
  return h('div', { class: 'list', role: 'region', 'aria-label': `Exceptions: ${total}; open questions: ${open.length}; other verdicts summarised` },
    h('div', { class: 'lh', 'aria-hidden': 'true' }, h('span', null, 'Key'), h('span', null, 'Request type'), h('span', { class: 'c' }, 'Jira credits'), h('span'), h('span', { class: 'r' }, 'Vote recorded'), h('span', null, 'Verdict')),
    exc.map((r) => row(r, act.open)),
    fold ? summaryRow(BULK, bulk, st, act) : null,
    total === 0 ? h('div', { class: 'more' }, 'No exceptions: no ghost, no change that went ahead without approval or was approved late, no self-approval, none implemented with no approval step.') : null,
    total && d.dispositions ? h('div', { class: 'subh' }, d.dispositions.needed ? `Decisions (dispositions): ${d.dispositions.recorded} of ${total} recorded · ${d.dispositions.needed} still ${d.dispositions.needed === 1 ? 'needs' : 'need'} the change manager` : `Decisions (dispositions): all ${total} recorded`) : null,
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
    personaLines(d),
    hero(d),
    // D6 (hound B1): the old lede claimed the vote never existed; the rows show it as pending. Said as the records say it.
    h('p', { class: 'lede' }, 'A ghost: Jira credits a person with the approval, but that person’s own vote is not recorded as approved. In audit terms, the approval is not attributable to the approver of record.'),
    // D10 (P0 6): no ghost → the most serious real finding of this site leads, then the "make one" card.
    leadFinding(d, act),
    // D9 (P0 11): on a site with no ghost the card comes right under the count, before the population small print.
    showReproduce(d) ? reproduceCard(d, act) : null,
    h('div', { class: 'meta' }, [last ? `last checked ${timeLocal(last.finishedAt)}` : 'no finished scan', next ? `next re-check ${timeLocal(next)}` : null, d.config && d.config.changeTypes ? d.config.changeTypes : 'change-like request types', d.answered && (d.answered.ratified + d.answered.disputed + d.answered.rule) ? `${d.answered.ratified} confirmed (self-attested) · ${d.answered.disputed} disputed · ${d.answered.rule} rule` : null].filter(Boolean).join(' · ')),
    populationNotes(d),
    // D13 (r4 P0 13): with no recipe card on screen (a site that already has a ghost) the watch still says what it does.
    showReproduce(d) && act.reproOpen !== false ? null : watchLine(act),
    act.liveNote ? h('div', { class: 'msg ok', role: 'status' }, act.liveNote) : null,
    act.busy ? h('div', { class: 'msg', role: 'status' }, act.busy) : null,
    act.note ? h('div', { class: 'msg warn', role: 'status' }, act.note) : null,
    banner(d, act),
    freezeBox(d, st, act),
    h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter by verdict' },
      chip('EXCEPTIONS', EXCEPTIONS.reduce((n, v) => n + ((c.byVerdict && c.byVerdict[v]) || 0), 0), 'Exceptions'),
      chip('ALL', c.total, 'All'),
      // D10 (P0 8): one chip for both ghost kinds, so the chip equals the counter; the row says where the vote was read.
      c.ghost ? chip(GHOSTS_FILTER, c.ghost, meta('GHOST').chip, 'r') : null,
      ORDER.filter((v) => !isGhost(v) && c.byVerdict && c.byVerdict[v]).map((v) => chip(v, c.byVerdict[v], meta(v).chip, meta(v).dot))),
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
// D13 (r4): build · short commit · Forge environment and app version, so one build name never covers two deploys.
    h('span', { id: 'stamp' }, `Ghost Approval build ${hl.stamp && hl.stamp.line ? hl.stamp.line : hl.build || ''}`),
    act.live ? null : h('span', null, 'dev fixture · people are fictional'),
    d.admin ? h('details', { class: 'diag' },
      h('summary', null, 'Diagnostics (admins only)'),
      h('span', null, 'How it reads: a copy of both records at the approval moment, plus an hourly re-read as the app'),
      h('span', null, `Jira update events seen ${t.events} · approval-time copies kept ${t.snapshots}`),
      h('span', null, s ? `Hourly re-check: ${plural(s.runs, 'run')} · last ${timeLocal(s.lastStartAt)}` : 'Hourly re-check: not run yet'),
      d.privacy ? h('span', null, d.privacy) : null,
      d.mcpCalls && d.mcpCalls.length ? h('span', null, `Rovo tool calls: ${d.mcpCalls.slice(0, 3).map((x) => `${timeLocal(x.at)} ${x.key} ${said(x.outcome)}`).join(' · ')}`) : null) : null,
    d.admin ? h('div', { class: 'acts' }, h('button', { class: 'btn', onclick: () => act.scan(true), disabled: !!act.busy }, 'Scan now')) : null);
}
