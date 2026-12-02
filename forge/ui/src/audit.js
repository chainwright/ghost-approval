// D7 (build-r1 P0 4): the auditor's population. A period picker on the approval-completed date, "Freeze this population"
// (JQL, request types in plain words, count, scan time, SHA-256 fingerprint), a read-only frozen view with what changed
// since, and a one-click CSV / JSON download of the frozen rows. Shown to everyone who may open the page (admins and the
// viewer list, e.g. an auditor as a Jira Guest). No live export: only a frozen population leaves the page.
import { h, dateTimeLocal, plural, copyText } from './dom.js';
import { person, who, idsToggle, plainPeople } from './verdict.js';

const pad = (n) => String(n).padStart(2, '0');

/** Quarter choices: this quarter and the five before it, from the viewer's clock. */
export function quarterOptions(now = new Date()) {
  let y = now.getUTCFullYear(), q = Math.floor(now.getUTCMonth() / 3) + 1;
  const out = [];
  for (let i = 0; i < 6; i++) {
    out.push({ value: `${y}-Q${q}`, text: `Q${q} ${y}${i === 0 ? ' (this quarter)' : i === 1 ? ' (last quarter)' : ''}` });
    q -= 1; if (q === 0) { q = 4; y -= 1; }
  }
  return out;
}

export function periodLabel(d) {
  return d.period ? d.period.label : 'all dates';
}

export function periodBar(d, st, act) {
  const sel = st.periodSel || '';
  const select = h('select', { id: 'per', class: 'sel', 'aria-label': 'Period', onchange: (e) => act.pickPeriod(e.target.value) },
    h('option', { value: '' }, 'All dates'),
    quarterOptions().map((o) => h('option', { value: o.value }, o.text)),
    h('option', { value: 'custom' }, 'Custom range…'));
  select.value = sel;
  const from = h('input', { type: 'date', id: 'pfrom', class: 'date', 'aria-label': 'First day', value: st.customFrom || '' });
  const to = h('input', { type: 'date', id: 'pto', class: 'date', 'aria-label': 'Last day', value: st.customTo || '' });
  return h('div', { class: 'period', role: 'group', 'aria-label': 'Period' },
    h('label', { for: 'per', class: 'plab' }, 'Period'),
    select,
    sel === 'custom' ? [from, h('span', { class: 'plab' }, 'to'), to,
      h('button', { class: 'btn sm', onclick: () => act.customPeriod(from.value, to.value) }, 'Apply')] : null,
    h('span', { class: 'pnote' }, 'by the date the approval step was decided (UTC)'));
}

/** Plain-words lines under the hero: period basis, request-type filter, truncation. */
export function populationNotes(d) {
  const p = d.period;
  return [
    d.periodError ? h('div', { class: 'msg warn', role: 'status' }, d.periodError, ' Showing all dates.') : null,
    // D8 (P0 8): the scan keeps the most recently updated changes when it hits its cap; say whether THIS period is complete.
    d.truncated ? h('div', { class: d.truncated.complete ? 'msg' : 'msg warn', role: 'status' }, h('b', null, `Truncated at ${d.truncated.at} changes. `), d.truncated.sentence || 'The scan stopped there, so this population may be incomplete.', d.truncated.complete ? '' : ' A Jira admin can narrow the request types in Settings.') : null,
    !d.truncated && d.coverage && !d.coverage.complete ? h('div', { class: 'msg warn', role: 'status' }, d.coverage.sentence) : null,
    // D16 (r4 P0 7): changes the last scan could not read are said here, never dropped without a word.
    d.unread ? h('div', { class: 'msg warn', role: 'status', id: 'unread' }, h('b', null, 'Not read. '), d.unread.sentence) : null,
    h('p', { class: 'meta pop' }, h('b', null, 'Population: '), d.population || '',
      p ? ` ${p.basis}${p.byCreated ? ` ${plural(p.byCreated, 'change')} here ${p.byCreated === 1 ? 'is' : 'are'} placed by created date.` : ''}${p.undated ? ` ${plural(p.undated, 'change')} of the scan ${p.undated === 1 ? 'has' : 'have'} no date and ${p.undated === 1 ? 'is' : 'are'} outside every period.` : ''}` : ''),
  ];
}

const short = (fp) => (fp ? fp.slice(0, 12) + '…' : '');

function changedLine(n) {
  return n === 0 ? 'unchanged on the latest scan' : `changed since freeze: ${plural(n, 'row')}`;
}

/** The "Auditor population" box on the list page. */
export function freezeBox(d, st, act) {
  const fz = d.frozen || { freezes: [], latest: null };
  const L = fz.latest;
  const total = d.counts ? d.counts.total : 0;
  return h('section', { class: 'fbox', 'aria-labelledby': 'fboxh' },
    h('div', { class: 'fhead' },
      h('h2', { id: 'fboxh', class: 'fh' }, 'Auditor population'),
      h('button', { class: 'btn pri', onclick: act.freeze, disabled: !!st.freezing || total === 0 }, st.freezing ? 'Freezing…' : `Freeze this population (${periodLabel(d)}, ${plural(total, 'change')})`)),
    // D8 (P0 6): true as written: frozen populations are never rewritten or deleted automatically; the 21st is refused.
    // D10 (build-r3 P0 7, hound ADV-05-1): the old sentence claimed the fingerprint covered everything listed; it now says exactly what is hashed.
    h('p', { class: 'fp' }, `A freeze first re-reads any change created or updated since the last scan (up to 20; with more it asks for “Scan now” first) and checks that every change of the population has a row read in that scan or later (it refuses while one could not be read), then keeps these rows exactly as they are, with a JQL you can re-run, the request types, the count and the scan time. Its SHA-256 fingerprint covers the header fields (period, JQL, request-type ids, count, the truncated, complete and period-closed flags, rows read as “N of M”, the account id that froze it, and when) and the first 13 of the 26 columns of every row: key, verdict, the credited person’s display name and account id, the recorded vote, when the approval completed, every approver’s decision by account id, the History entry id, the approval step id, and the disposition (value, reason, who set it by account id, when). The scan time, approvers’ display names, the name of who set a disposition or froze the population, the created date, the request-type column, sentences, the linked exception key, self-attested answers and the four rule-candidate columns are not in the fingerprint. “Complete” is always as of the freeze; the file says whether the period was still open. Later scans never change a freeze, and none is ever deleted automatically: a site keeps up to ${fz.max || 20} (${fz.kept || 0} kept now), then a new freeze is refused. Only a frozen population can be downloaded.`),
    L ? h('div', { class: 'flast' },
      h('span', null, h('b', null, `Frozen: ${L.period ? L.period.label : 'all dates'} · ${plural(L.count, 'change')}`), ` · ${dateTimeLocal(L.frozenAt)} · SHA-256 `, h('code', { class: 'mono' }, short(L.fingerprint)), ' · ',
        h('b', { class: L.changed ? 'chg' : '' }, changedLine(L.changed)), L.complete === false ? [' · ', h('b', { class: 'chg' }, 'incomplete')] : null,
        // D13 (r4 P0 6): "complete" is as of the freeze; an open period is said to be open.
        L.complete === true ? ` · complete as of the freeze; ${L.periodClosed ? 'period closed' : L.period ? 'period still open' : 'all dates, no last day'}` : null),
      L.changed ? h('ul', { class: 'diff' }, L.items.map((it) => h('li', null, diffText(it))), L.changed > L.items.length ? h('li', null, `… ${L.changed - L.items.length} more in the frozen view`) : null) : null,
      h('div', { class: 'acts' },
        h('button', { class: 'btn', onclick: () => act.openFreeze(L.id) }, 'Open frozen view'),
        h('button', { class: 'btn', onclick: () => act.exportFz(L.id, 'csv') }, 'Download CSV'),
        h('button', { class: 'btn q', onclick: () => act.exportFz(L.id, 'json') }, 'JSON'))) : null,
    fz.freezes.length > 1 ? h('details', { class: 'fold' }, h('summary', null, `Earlier freezes (${fz.freezes.length - 1})`),
      fz.freezes.slice(1).map((m) => h('div', { class: 'fold-row' },
        h('span', null, `${m.period ? m.period.label : 'all dates'} · ${plural(m.count, 'change')} · ${dateTimeLocal(m.frozenAt)} · `, h('code', { class: 'mono' }, short(m.fingerprint))),
        h('button', { class: 'linkbtn', onclick: () => act.openFreeze(m.id) }, 'open'), ' ',
        h('button', { class: 'linkbtn', onclick: () => act.exportFz(m.id, 'csv') }, 'CSV')))) : null,
    st.fnote ? h('div', { class: `msg${st.fnoteWarn ? ' warn' : ' ok'}`, role: 'status' }, st.fnote) : null,
    copyFallback(st, act));
}

/** The two fallbacks under a download (D8: copy to the clipboard; D11, fresh-site test: a browser that blocks both the
 *  download and the clipboard still gets the file, as text in a read-only box to select and copy by hand). */
export function copyFallback(st, act) {
  if (!st.fcopy) return null;
  const box = st.ftext ? h('textarea', { id: 'ftext', class: 'ftext', readonly: true, rows: '8', spellcheck: 'false', wrap: 'off', 'aria-label': 'The file as text', onfocus: (e) => e.target.select() }, st.fcopy) : null;
  return h('div', { class: 'fcopy' },
    h('div', { class: 'acts' },
      h('button', { class: 'btn q', onclick: async () => { const ok = await copyText(st.fcopy); act.copied(ok); } }, 'Download blocked? Copy the file instead'),
      h('button', { class: 'btn q', 'aria-expanded': String(!!st.ftext), 'aria-controls': 'ftext', onclick: act.toggleText }, st.ftext ? 'Hide the text' : 'Or show the file as text')),
    box ? h('p', { class: 'fine' }, 'The whole file is in this box. Click in it, select all (Ctrl+A or ⌘A), copy, and paste into a new file with the name shown above.') : null,
    box);
}

export function diffText(it) {
  if (it.kind === 'added') return `${it.key}: in the period now, not in the freeze`;
  if (it.kind === 'removed') return `${it.key}: in the freeze, not on the latest scan for this period`;
  return `${it.key}: ` + it.changes.map((c) => `${c.field} ${c.from || '—'} → ${c.to || '—'}`).join('; ');
}

/** Read-only frozen view: header facts, what changed since, the frozen rows. No scan, no ask, no links into live data. */
export function frozenView(r, st, act) {
  const m = r.freeze;
  const fact = (k, v) => h('div', { class: 'fact' }, h('dt', null, k), h('dd', null, v));
  // D13 (r4 P0 6): the completeness words come from the resolver (period.ts completenessWords), for old freezes too.
  const cw = r.completeness || null;
  return h('div', { class: 'frozen' },
    h('div', { class: 'over' }, `Frozen population · read-only · ${m.period ? m.period.label : 'all dates'}`),
    h('h1', { class: 'fzh disp' }, `${plural(m.count, 'change')} frozen`),
    h('div', { class: 'acts' },
      h('button', { class: 'btn pri', onclick: () => act.exportFz(m.id, 'csv') }, 'Download CSV'),
      h('button', { class: 'btn', onclick: () => act.exportFz(m.id, 'json') }, 'Download JSON')),
    st.fnote ? h('div', { class: `msg${st.fnoteWarn ? ' warn' : ' ok'}`, role: 'status' }, st.fnote) : null,
    // D8 (hound C, main.js:56): the "copy the CSV" fallback the note points to exists here too.
    copyFallback(st, act),
    m.fpVersion && m.complete === false ? h('div', { class: 'msg warn', role: 'status' }, h('b', null, 'Incomplete. '), cw ? cw.words : m.coverage || '') : null,
    m.fpVersion && m.complete && cw ? h('div', { class: cw.closed ? 'msg' : 'msg warn', role: 'status', id: 'fzcomplete' }, cw.status + '.') : null,
    h('dl', { class: 'facts' },
      fact('Fingerprint (SHA-256)', h('code', { class: 'mono fpfull' }, m.fingerprint)),
      fact('How to recompute', m.method),
      m.headerLine ? fact('Header line (line 1)', h('code', { class: 'mono example' }, m.headerLine)) : null,
      m.fpVersion ? fact('Worked example', h('span', { class: 'example' }, r.example || '')) : null,
      fact('Period', m.period ? `${m.period.label}: ${m.period.from} to ${m.period.to}, inclusive, UTC` : 'all dates'),
      fact('Period basis', m.basis),
      fact('Population', m.population),
      m.requestTypeIds ? fact('Request type ids', m.requestTypeIds.length ? m.requestTypeIds.join(', ') : 'none (issue types only)') : null,
      fact('JQL', h('code', { class: 'mono' }, m.jql)),
      m.fpVersion ? fact('About the JQL', r.jqlNote || '') : null,
      m.scanJql ? fact('Scan JQL', h('code', { class: 'mono' }, m.scanJql)) : null,
      fact('Rows', `${m.count}${m.truncated ? ` · truncated: the scan stopped at ${m.maxIssues} changes` : ' · not truncated'}${m.fpVersion ? ` · ${!m.complete ? 'incomplete' : cw ? (cw.closed ? 'complete as of the freeze; period closed' : 'complete as of the freeze; period still open') : 'complete as of the freeze'}` : ''} · left out: ${m.outsidePeriod} outside the period (${m.undated} with no date), ${m.withheldProjects} of projects off the allow-list`),
      m.coverage ? fact('Completeness', cw ? cw.text : m.coverage) : null,
      // D16 (r4 P0 7): the read check made at the freeze (in the hashed header line of a v5 freeze; not recorded before).
      r.rowsRead ? fact('Rows read', r.rowsRead.charAt(0).toUpperCase() + r.rowsRead.slice(1) + '.') : null,
      cw && m.fpVersion ? fact('Period closed at the freeze', `${cw.closed ? 'true' : 'false'}${m.periodClosed === undefined ? ' (worked out from the period and the freeze time; this older freeze does not carry it in its fingerprint)' : ' (in the fingerprinted header line)'}`) : null,
      fact('Scan', `${m.scanId} · finished ${dateTimeLocal(m.scanFinishedAt)}`),
      // D9 (P0 10): who froze it, by name and by account id (the id is in the fingerprinted header line of a v3 freeze).
      fact('Frozen', `${dateTimeLocal(m.frozenAt)} (${m.frozenAt} UTC) · build ${m.build}`),
      // D19: by name and avatar. The account id (hashed in the header line, printed in the file) shows on "Show account ids".
      fact('Frozen by', [person(m.frozenByName), h('small', { class: 'idl acct' }, 'account id ', h('code', { class: 'mono' }, m.frozenBy))]),
      m.fpVersion ? fact('Rule columns', m.rulesFile ? `${plainPeople(m.rulesFile)}. Candidates, not proof; not in the fingerprint.` : `Not recorded: this population was frozen by build ${m.build}, before the rule columns existed.`) : null,
      r.columnNotes ? fact('Columns', h('ul', { class: 'cnotes' }, r.columnNotes.map((n) => h('li', null, n)))) : null),
    h('h2', { class: 'fh2' }, r.sinceFreeze.changed ? `Changed since freeze: ${plural(r.sinceFreeze.changed, 'row')}` : 'Unchanged on the latest scan'),
    r.sinceFreeze.changed ? h('ul', { class: 'diff' }, r.sinceFreeze.items.map((it) => h('li', null, diffText(it))), r.sinceFreeze.changed > r.sinceFreeze.items.length ? h('li', null, `… ${r.sinceFreeze.changed - r.sinceFreeze.items.length} more`) : null)
      : h('p', { class: 'fp' }, 'Every frozen row reads the same on the latest scan for this period.'),
    h('p', { class: 'fp idsline' }, 'People are shown by name. Their Atlassian account ids are in the CSV and JSON, and the fingerprint covers them. ', idsToggle()),
    h('div', { class: 'ft', role: 'table', 'aria-label': `Frozen rows: ${m.count}` },
      h('div', { class: 'ftr fth', role: 'row' }, ['Key', 'Verdict', 'Jira credits', 'Vote recorded', 'Approval completed (UTC)', 'Disposition · answer (self-attested) · rule candidates'].map((t) => h('span', { role: 'columnheader' }, t))),
      r.rows.slice(0, st.fzLimit || 200).map((x) => h('div', { class: 'ftr', role: 'row' },
        h('span', { role: 'cell', class: 'mono' }, x.key, x.transitionId ? h('small', { class: 'idl' }, `history ${x.transitionId} · step ${x.stepId || '—'}`) : null),
        h('span', { role: 'cell' }, x.verdict),
        h('span', { role: 'cell' }, x.credited, x.creditedAccountId ? h('small', { class: 'idl mono acct' }, x.creditedAccountId) : null),
        h('span', { role: 'cell' }, x.recordedVote, x.approverNames ? h('small', { class: 'idl' }, x.approverNames) : null),
        h('span', { role: 'cell', class: 'mono' }, x.completedDate ? x.completedDate.replace('T', ' ').slice(0, 19) : (x.created ? `— (created ${x.created.slice(0, 10)})` : '—')),
        h('span', { role: 'cell' },
          x.disposition ? h('span', { class: 'fdisp' }, h('b', null, x.disposition), ` · “${x.dispositionReason}” · ${who(x.dispositionBy)}`, x.dispositionByAccountId ? h('small', { class: 'idl mono acct' }, x.dispositionByAccountId) : null, h('small', { class: 'idl' }, x.dispositionAt.replace('T', ' ').slice(0, 19) + ' UTC')) : null,
          x.answer ? h('span', { class: 'fans' }, `${x.answer}${x.exceptionKey ? ' → ' + x.exceptionKey : ''}${x.howApproved ? ` · how, in their words: ${x.howApproved}` : ''}`) : null,
          // D15: the rule candidates as frozen (not fingerprinted); the owner, actor and last edit are in the file.
          x.ruleCandidates ? h('span', { class: 'fans frule' }, `Rule candidates (not proof): ${x.ruleCandidates}`, x.ruleOwners && x.ruleOwners !== 'Not measured' ? h('small', { class: 'idl' }, `owner: ${plainPeople(x.ruleOwners)}`) : null) : null))),
      r.rows.length > (st.fzLimit || 200) ? h('div', { class: 'more' }, h('button', { onclick: act.fzMore }, `Show more · ${r.rows.length - (st.fzLimit || 200)} not shown (all rows are in the CSV)`)) : null));
}

/** One click: the browser saves the file. Returns false if the iframe refused it. */
export function download(filename, mime, content) {
  try {
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: filename, class: 'sr' }, filename);
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 2000);
    return true;
  } catch (e) {
    return false;
  }
}
