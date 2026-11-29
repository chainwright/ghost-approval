// D: every non-happy state is one sentence + one action (PLAN craft 2). No raw error text.
import { h, copyText } from './dom.js';
import { flap, flipOnce } from './flap.js';
import { reproduceCard } from './list.js';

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
    h('h1', { id: 'dh', class: 'dh disp' }, 'Not loaded.'),
    h('p', { class: 'dp' }, d.sentence || 'The app did not answer.'),
    h('div', { class: 'acts' }, h('button', { class: 'btn pri', onclick: reload }, 'Reload')),
    h('p', { class: 'note' }, d.action || 'Nothing was changed.'));
}

/** No scan yet, or the population is empty. */
export function empty(d, { scan, settings, ...rest }) {
  const never = !d.health || !d.health.lastScan;
  const head = never ? 'Not scanned yet.' : 'No changes found.';
  const text = never
    ? 'The app has not scanned this site yet, so there are no two records to compare.'
    : 'No Change request was found in the scan period, so there are no two records to compare.';
  return h('section', { class: 'dwrap', 'aria-labelledby': 'dh' },
    h('div', { class: 'over' }, never ? 'Change approvals · not scanned' : `${d.counts ? d.counts.total : 0} changes · period ${d.config && d.config.periodDays ? d.config.periodDays + ' days' : 'all time'}`),
    h('h1', { id: 'dh', class: 'dh disp' }, head),
    h('p', { class: 'dp' }, text),
    eboard(['—— ——— ——', never ? 'NOT SCANNED' : 'NO CHANGES', '']),
    d.admin
      ? h('div', { class: 'acts' },
        h('button', { class: 'btn pri', onclick: () => scan(true) }, 'Scan now'),
        !never ? h('button', { class: 'btn', onclick: settings }, 'Choose request types') : null)
      : h('p', { class: 'dp' }, 'The hourly re-check runs on its own; reload this page in an hour.'),
    h('p', { class: 'note' }, 'Every Change request type is read as the app. Nothing on the site is changed by a scan.'),
    !never ? reproduceCard(d, { scan, ...rest }) : null);
}

/** Banner over the list when the population was read but no row has an approval step, or the scan failed. */
export function banner(d, { scan, settings }) {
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
