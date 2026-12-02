// Settings tab (Jira admins only): resolvers getSettings / saveSettings (app/forge/src/settings.ts). Native form controls,
// every field labelled, errors shown under their field as sentences.
import { h, mount } from './dom.js';
import { call } from './api.js';
import { slimRules, HOW_TO_EXPORT } from './rules.js';
import { utc } from './rulebox.js';
import { plainPeople } from './verdict.js';

export async function settingsView(root, onSaved) {
  mount(root, h('p', { class: 'sub', role: 'status' }, 'Loading settings…'));
  const s = await call('getSettings');
  if (!s || s.error || !s.ok) {
    mount(root, h('div', { class: 'dwrap' }, h('h1', { class: 'dh disp' }, 'Settings.'), h('p', { class: 'dp' }, (s && s.sentence) || 'Settings could not load.'), h('p', { class: 'note' }, (s && s.action) || 'Reload to try again.')));
    return;
  }
  const form = {
    periodDays: s.periodDays == null ? '' : String(s.periodDays),
    changeRequestTypes: [...(s.changeRequestTypes || [])],
    standardRequestTypes: [...(s.standardRequestTypes || [])],
    exceptionProjectKey: s.exception ? s.exception.projectKey : '',
    exceptionIssueTypeId: s.exception ? s.exception.issueTypeId : '',
    viewers: [...(s.viewers || [])],
    changeManagers: [...(s.changeManagers || [])],
  };
  let msg = null, saving = false;
  // D15: the Automation rules file. Loaded and removed on its own, not with "Save settings".
  let rules = s.rules || { loaded: false }, rmsg = null, rbusy = false;
  async function pickRules(file) {
    if (!file || rbusy) return;
    rbusy = true; rmsg = null; render();
    let text = '';
    try { text = await file.text(); } catch (e) { text = ''; }
    const cut = slimRules(text, file.name);
    const r = cut.ok ? await call('loadRules', cut.payload) : cut;
    if (r && r.ok && r.rules) rules = r.rules;
    rmsg = r; rbusy = false; render();
    const m = root.querySelector('#rulemsg'); m && m.focus();
  }
  async function dropRules() {
    if (rbusy) return;
    rbusy = true; rmsg = null; render();
    const r = await call('clearRules');
    if (r && r.ok && r.rules) rules = r.rules;
    rmsg = r; rbusy = false; render();
    const m = root.querySelector('#rulemsg'); m && m.focus();
  }
  const errs = (f) => (msg && msg.errors ? msg.errors.filter((e) => e.field === f) : []).map((e) => h('p', { class: 'err', role: 'alert' }, e.sentence));
  const toggle = (list, id, on) => { const i = list.indexOf(id); if (on && i < 0) list.push(id); if (!on && i >= 0) list.splice(i, 1); };
  const isChange = (r) => (form.changeRequestTypes.length ? form.changeRequestTypes.includes(r.id) : ((r.systemChange || r.approvalType) && r.changeLike));

  function render() {
    const rt = s.requestTypes || [];
    const changeTypes = rt.filter(isChange);
    mount(root, h('form', { class: 'set', 'aria-label': 'Ghost Approval settings', onsubmit: async (e) => {
      e.preventDefault(); if (saving) return;
      saving = true; render();
      msg = await call('saveSettings', { ...form });
      saving = false; render();
      if (msg && msg.ok) onSaved && onSaved();
      const m = root.querySelector('#setmsg'); m && m.focus();
    } },
    h('div', { class: 'over' }, 'Settings · Jira admins only'),
    h('h1', { class: 'dh disp', style: { 'margin-bottom': '22px' } }, 'Settings.'),
    s.failure ? h('div', { class: 'msg warn', role: 'status', style: { 'margin-bottom': '16px' } }, s.failure) : null,
    h('fieldset', null, h('legend', null, 'Scan window'),
      h('label', { class: 'lbl', for: 'periodDays' }, 'Days back from today, by the date a change was last updated (empty = all time)'),
      h('input', { id: 'periodDays', type: 'text', inputmode: 'numeric', value: form.periodDays, oninput: (e) => { form.periodDays = e.target.value; } }),
      errs('periodDays')),
    h('fieldset', null, h('legend', null, 'Request types that are changes'),
      h('p', { class: 'help' }, s.usingDefault && !form.changeRequestTypes.length ? 'Default: request types whose name reads like a change (change, deploy, release), on a “Change” work type ("[System] Change", or "Change" on some sites) or on “Service request with approvals”. Laptop operations or an HR "Change request" type count only if you tick them.' : 'Only the ticked request types are scanned.'),
      // D11: an empty list says why and what to do, instead of an empty box.
      rt.length ? null : h('p', { class: 'help', role: 'status' }, 'Jira lists no request types on this site right now. Create a service space (on the Free plan: the “Basic IT service management” template), then open Settings again: the list is read from Jira each time Settings opens.'),
      h('div', { class: 'checks' }, rt.map((r) => h('label', null,
        h('input', { type: 'checkbox', checked: isChange(r), onchange: (e) => {
          if (!form.changeRequestTypes.length) form.changeRequestTypes = rt.filter((x) => (x.systemChange || x.approvalType) && x.changeLike).map((x) => x.id);
          toggle(form.changeRequestTypes, r.id, e.target.checked); render();
        } }),
        h('span', null, `${r.projectKey} · ${r.name} `, h('small', null, r.issueTypeName || `issue type ${r.issueTypeId}`))))),
      errs('changeRequestTypes')),
    h('fieldset', null, h('legend', null, 'Standard (pre-approved) changes'),
      h('p', { class: 'help' }, 'A change of one of these request types with no approval step reads "Standard", not "No approval record".'),
      h('div', { class: 'checks' }, changeTypes.length ? changeTypes.map((r) => h('label', null,
        h('input', { type: 'checkbox', checked: form.standardRequestTypes.includes(r.id) || form.standardRequestTypes.includes(r.name), onchange: (e) => { toggle(form.standardRequestTypes, r.id, e.target.checked); } }),
        h('span', null, `${r.projectKey} · ${r.name}`))) : h('p', { class: 'help' }, 'Choose the change request types first.')),
      errs('standardRequestTypes')),
    h('fieldset', null, h('legend', null, 'Exception project'),
      h('p', { class: 'help' }, 'When the credited person answers "No, this was not me", the app opens a linked work item here. Empty = no item; the answer is still recorded.'),
      h('div', { class: 'row2' },
        h('div', null, h('label', { class: 'lbl', for: 'exk' }, 'Project key'), h('input', { id: 'exk', type: 'text', value: form.exceptionProjectKey, placeholder: 'EXC', autocapitalize: 'characters', oninput: (e) => { form.exceptionProjectKey = e.target.value.toUpperCase(); } })),
        (s.exceptionTypes || []).length ? h('div', null, h('label', { class: 'lbl', for: 'ext' }, 'Work type'),
          h('select', { id: 'ext', onchange: (e) => { form.exceptionIssueTypeId = e.target.value; } }, (s.exceptionTypes || []).map((t) => { const o = h('option', { value: t.id }, t.name); if (t.id === form.exceptionIssueTypeId) o.selected = true; return o; }))) : null),
      errs('exceptionProjectKey'), errs('exceptionIssueTypeId')),
    h('fieldset', null, h('legend', null, 'Who else can open this page'),
      h('p', { class: 'help' }, 'Jira admins always can, on the page and in the Rovo tool. Add others, for example an auditor with the Guest role, by Atlassian account id, one per line. The same list may ask the Rovo tool.'),
      h('label', { class: 'lbl', for: 'viewers' }, 'Account ids'),
      h('textarea', { id: 'viewers', rows: '4', oninput: (e) => { form.viewers = e.target.value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean); } }, form.viewers.join('\n')),
      errs('viewers')),
    // D9 (P0 9): who may record a disposition on an exception row, besides Jira admins.
    h('fieldset', null, h('legend', null, 'Change managers'),
      h('p', { class: 'help' }, 'Jira admins can always record a disposition on an exception row (exception, control documented, standard change). Add change managers who are not Jira admins by Atlassian account id, one per line. They can open this page too. The person Jira credits on a row cannot record its disposition, listed or not: a second person has to.'),
      h('label', { class: 'lbl', for: 'managers' }, 'Account ids'),
      h('textarea', { id: 'managers', rows: '3', oninput: (e) => { form.changeManagers = e.target.value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean); } }, form.changeManagers.join('\n')),
      errs('changeManagers')),
    // D15 (r4 P0 9): the only way the app can learn rule names and owners: Automation's own export file, loaded by an admin.
    h('fieldset', { id: 'rulesfile' }, h('legend', null, 'Automation rules file (which rule approved?)'),
      h('p', { class: 'help' }, 'Jira’s History does not say which Automation rule made an approval, and Atlassian does not let apps read rules or Automation’s audit log. To see candidate rules beside each ghost, with owner, actor setting and last edit, export the rules from Automation and choose the file here.'),
      h('p', { class: 'help' }, h('b', null, 'Export: '), `${HOW_TO_EXPORT}. Your browser saves a file named automation-rules-….json.`),
      h('p', { class: 'help' }, 'The file is read in this browser. Only rules with an approve or decline action are sent to the app, cut down to name, state, owner and actor account ids, dates, scope, trigger type and that action. Conditions, connections and every other rule stay on your computer. A new file replaces the one before. Loading is immediate; “Save settings” is not needed.'),
      h('p', { class: 'rnow', role: 'status' }, rules.loaded ? [h('b', null, 'Loaded. '), `${rules.sentence} By ${plainPeople(rules.loadedBy)}.`] : [h('b', null, 'Nothing loaded. '), 'Ghost rows say “Which rule: Not measured”.']),
      rules.loaded && (rules.rules || []).length ? h('details', { class: 'fold' }, h('summary', null, `The ${rules.rules.length} rule${rules.rules.length === 1 ? '' : 's'} kept`),
        h('ul', { class: 'cnotes' }, rules.rules.map((r) => h('li', null, h('b', null, r.name), ` · ${r.state === 'ENABLED' ? 'enabled' : r.state === 'DISABLED' ? 'disabled' : 'state not in the file'} · owner ${plainPeople(r.owner)} · ${plainPeople(r.actor)} · last edited ${utc(r.updated)}`)))) : null,
      h('label', { class: 'lbl', for: 'rulesinput' }, rules.loaded ? 'Replace with a newer export (automation-rules-….json)' : 'Automation’s export file (automation-rules-….json)'),
      h('input', { id: 'rulesinput', type: 'file', accept: '.json,application/json', disabled: rbusy, onchange: (e) => pickRules(e.target.files && e.target.files[0]) }),
      h('div', { class: 'acts' },
        rbusy ? h('span', { class: 'help', role: 'status' }, 'Reading the file…') : null,
        rules.loaded ? h('button', { class: 'btn', type: 'button', disabled: rbusy, onclick: dropRules }, 'Remove the loaded rules') : null),
      rmsg && rmsg.sentence ? h('div', { id: 'rulemsg', tabindex: '-1', class: 'msg ' + (rmsg.ok ? 'ok' : 'warn'), role: 'status' }, rmsg.sentence, rmsg.action ? ' ' + rmsg.action : '') : null),
    h('div', { class: 'acts' }, h('button', { class: 'btn pri', type: 'submit', disabled: saving }, saving ? 'Saving…' : 'Save settings')),
    msg && msg.sentence ? h('div', { id: 'setmsg', tabindex: '-1', class: 'msg ' + (msg.ok ? 'ok' : 'warn'), role: 'status' }, msg.sentence, msg.action ? ' ' + msg.action : '') : null));
  }
  render();
}
