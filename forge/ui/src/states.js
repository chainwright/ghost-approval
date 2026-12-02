// D: every non-happy state is one sentence + one action (PLAN craft 2). No raw error text.
import { h, copyText } from './dom.js';
import { flap, flipOnce } from './flap.js';
import { reproduceCard, showReproduce, freePath, FREE_WHY, FREE_AFTER } from './list.js';

function eboard(lines) {
  const b = h('div', { class: 'eboard', 'aria-hidden': 'true' }, lines.map((l) => flap(l, { cls: 'sm dim', n: 18 })));
  flipOnce(b, 'eboard:' + lines.join('|'), 120);
  return b;
}

export function blocked(d, ctx) {
  const msg = h('p', { class: 'note', role: 'status' });
  const id = ctx && ctx.accountId;
  return h('section', { class: 'dwrap', 'aria-labelledby': 'dh' },
    h('div', { class: 'over' }, 'Ghost Approval · viewer list'),
    h('h1', { id: 'dh', class: 'dh disp' }, 'Not on the list.'),
    h('p', { class: 'dp' }, d.sentence || "You're not on this app's viewer list."),
    eboard(['ACCESS', 'BY INVITATION', '']),
    h('div', { class: 'acts' },
      id ? h('button', { class: 'btn pri', onclick: async () => { msg.textContent = (await copyText(id)) ? 'Your account id is copied. Send it to a Jira admin.' : `Your account id: ${id}`; } }, 'Copy my account id') : null),
    h('p', { class: 'dp', style: { 'margin-top': '16px' } }, d.action || 'Ask a Jira admin to add your account on the Ghost Approval page.'),
    msg);
}

export function failure(d, reload) {
  return h('section', { class: 'dwrap', 'aria-labelledby': 'dh' },
    h('div', { class: 'over' }, 'Ghost Approval'),
    h('h1', { id: 'dh', class: 'dh disp' }, d.unreachable ? 'Could not reach Jira.' : 'Not loaded.'),
    h('p', { class: 'dp' }, d.sentence || 'The app did not answer.'),
    h('div', { class: 'acts' }, h('button', { class: 'btn pri', onclick: reload }, 'Reload')),
    h('p', { class: 'note' }, d.action || 'Nothing was changed.'));
}

/** D10 (build-r3 P0 6, ADV-WOW-2): is a scan running right now, and how far is it? From the page's own scan loop
 *  (`prog`, an admin pressing or auto-starting it) or from the stored scan state (`d.scan`, any viewer). */
export function scanRunning(d, prog, busy) {
  const p = prog && (prog.phase === 'search' || prog.phase === 'classify') ? prog : d.scan && (d.scan.phase === 'search' || d.scan.phase === 'classify') ? d.scan : null;
  if (!p && !busy) return null;
  const done = p ? p.done || 0 : 0, total = p ? p.total || 0 : 0;
  const finding = !p || p.phase === 'search';
  return { done, total, finding, head: finding ? (total ? `${total} changes found so far` : 'Reading this site’s changes') : `${done} of ${total} changes read` };
}

/** D10 (clean install on a fresh site): the scan had nothing to read because the site has no service space with an
 *  approval step yet, or no change request type. That is where a new site starts, not a failure: one line on what is
 *  missing, the next action, "Scan again", and the recipe. No "failed" wording, no board. */
const SETUP = {
  no_approvals_field: {
    head: 'No service space with an approval step yet',
    text: 'Ghost Approval compares two records Jira keeps for an approved change request. This site has no Approvals field yet, so there is nothing to compare: that is normal on a new site.',
    // D17 (r5 P0 1): step 1 is the path a Free site can click. It used to name the IT service management template only,
    // which is marked Premium on Free (both of our fresh sites had made that space by REST).
    steps: [() => [h('b', null, 'Create a service space whose requests have an approval step. '), FREE_WHY, freePath(), FREE_AFTER], 'Press “Scan again” here.', 'Then make a ghost with your own name: the recipe is below.'],
  },
  no_change_types: {
    head: 'No change request type found yet',
    text: 'The site has approvals, but the app found no request type that reads like a change on a “Change” or “Service request with approvals” work type, so it does not know which requests to check.',
    steps: [() => ['Press “Choose request types” and tick the request types that are changes on this site. Or add one the app finds by itself, with the Free-plan path: ', freePath(), FREE_AFTER], 'Press “Scan again” here.', 'Then make a ghost with your own name: the recipe is below.'],
  },
};
function setupState(d, kind, { scan, settings, found, ...rest }) {
  const S = SETUP[kind];
  const run = scanRunning({ scan: null }, rest.prog, rest.busy);
  return h('section', { class: 'dwrap setup', 'aria-labelledby': 'dh' },
    h('div', { class: 'over' }, 'Change approvals · nothing to check yet'),
    h('h1', { id: 'dh', class: 'dh scanning' }, S.head),
    h('p', { class: 'dp' }, S.text),
    // D11: what the scan did find on this site and the next step, in the scan's own sentence ("2 request types on issue type "Change": … Tick them in Settings").
    found ? h('p', { class: 'dp found', role: 'status' }, h('b', null, 'Found on this site: '), found) : null,
    h('ol', { class: 'steps' }, S.steps.map((t) => h('li', null, typeof t === 'function' ? t() : t))),
    d.admin
      ? h('div', { class: 'acts' },
        h('button', { class: 'btn pri', onclick: () => scan(true), disabled: !!run }, run ? 'Scanning…' : 'Scan again'),
        h('button', { class: 'btn', onclick: settings }, 'Choose request types'))
      : h('p', { class: 'dp' }, 'A Jira admin sets this up; the hourly re-check then reads the site on its own.'),
    h('p', { class: 'note' }, 'Nothing is wrong and nothing on the site was changed. No change was read, so nothing is shown as checked.'),
    reproduceCard(d, { scan, ...rest, reproOpen: true, freeShown: true }));
}

/** No scan yet, or the population is empty. */
export function empty(d, { scan, settings, ...rest }) {
  const never = !d.health || !d.health.lastScan;
  if (d.scan && d.scan.phase === 'failed' && d.scan.setup && SETUP[d.scan.setup]) return setupState(d, d.scan.setup, { scan, settings, ...rest, found: d.scan.setup === 'no_change_types' ? d.scan.failure : null });
  // D9 (P0 11, ADV-01-9): a scan that stopped says so, with its own sentence. It used to read "Not scanned yet".
  const failed = !!(d.scan && d.scan.phase === 'failed');
  // D10 (P0 6): while the first scan runs, the headline is its live count, not "Not scanned yet." for a minute.
  const run = !failed && never ? scanRunning(d, rest.prog, rest.busy) : null;
  const head = failed ? 'The scan failed.' : run ? run.head : never ? 'Not scanned yet.' : 'No changes found.';
  const text = failed
    ? (d.scan.failure || 'The scan could not read the population of changes.')
    : run
      ? (run.finding ? 'The first scan is running. It lists this site’s change requests, then reads two records for each: its History and its approvals record.' : 'The first scan is running: for each change it reads the History and the approvals record, and compares who Jira credits with whose vote is recorded. The list appears here when it finishes.')
      : never
        ? 'The app has not scanned this site yet, so there are no two records to compare.'
        : 'No Change request was found in the scan period, so there are no two records to compare.';
  return h('section', { class: 'dwrap', 'aria-labelledby': 'dh' },
    h('div', { class: 'over' }, failed ? 'Change approvals · scan failed' : run ? 'Change approvals · first scan running' : never ? 'Change approvals · not scanned' : `${d.counts ? d.counts.total : 0} changes · period ${d.config && d.config.periodDays ? d.config.periodDays + ' days' : 'all time'}`),
    h('h1', { id: 'dh', class: 'dh' + (run ? ' scanning' : ' disp'), role: run ? 'status' : null, 'aria-live': run ? 'polite' : null }, head),
    h('p', { class: 'dp', role: failed ? 'alert' : null }, text),
    run ? (run.total && !run.finding ? h('div', { class: 'sbar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(run.total), 'aria-valuenow': String(run.done), 'aria-label': 'Changes read' }, h('i', { style: { width: `${Math.round((run.done / run.total) * 100)}%` } })) : null)
      : eboard(['—— ——— ——', failed ? 'SCAN FAILED' : never ? 'NOT SCANNED' : 'NO CHANGES', '']),
    run ? null : d.admin
      ? h('div', { class: 'acts' },
        h('button', { class: 'btn pri', onclick: () => scan(true) }, failed ? 'Scan again' : 'Scan now'),
        !never || failed ? h('button', { class: 'btn', onclick: settings }, 'Choose request types') : null)
      : h('p', { class: 'dp' }, failed ? 'A Jira admin can scan again or choose the request types in Settings; the hourly re-check also tries again.' : 'The hourly re-check runs on its own; reload this page in an hour.'),
    h('p', { class: 'note' }, failed ? 'No change was read, so nothing is shown as checked. Nothing on the site was changed.' : 'Every Change request type is read as the app. Nothing on the site is changed by a scan.'),
    // D9 (P0 11): the card is here before the first scan too; after a failed scan the failure is the one thing to fix.
    !failed && showReproduce(d) ? reproduceCard(d, { scan, ...rest }) : null);
}

/** Banner over the list when the population was read but no row has an approval step, or the scan failed. */
export function banner(d, { scan, settings }) {
  if (d.scan && d.scan.phase === 'failed' && d.scan.setup) {
    return h('div', { class: 'msg banner', role: 'status' }, d.scan.failure || 'The last scan found nothing to read on this site.', ' ',
      d.admin ? h('button', { class: 'linkbtn', onclick: () => scan(true) }, 'Scan again') : 'The hourly re-check will look again.');
  }
  if (d.scan && d.scan.phase === 'failed') {
    return h('div', { class: 'msg warn banner', role: 'status' }, h('b', null, 'Scan stopped. '), d.scan.failure || 'The scan could not read the population of changes.', ' ',
      d.admin ? h('button', { class: 'linkbtn', onclick: () => scan(true) }, 'Scan again') : 'The hourly re-check will try again.');
  }
  const c = d.counts;
  if (c && c.total > 0 && (c.byVerdict.NO_APPROVAL_RECORD || 0) === c.total) {
    return h('div', { class: 'msg banner', role: 'status' }, h('b', null, 'No approval steps. '), `None of the ${c.total} Change requests has an approval step, so there are no two records to compare. `,
      d.admin ? h('button', { class: 'linkbtn', onclick: settings }, 'Mark standard changes in Settings') : null);
  }
  return null;
}
