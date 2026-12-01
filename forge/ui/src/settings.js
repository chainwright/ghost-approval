// Settings tab (Jira admins only): resolvers getSettings / saveSettings (app/forge/src/settings.ts). Native form controls,
// every field labelled, errors shown under their field as sentences.
import { h, mount } from './dom.js';
import { call } from './api.js';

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
  const errs = (f) => (msg && msg.errors ? msg.errors.filter((e) => e.field === f) : []).map((e) => h('p', { class: 'err', role: 'alert' }, e.sentence));
  const toggle = (list, id, on) => { const i = list.indexOf(id); if (on && i < 0) list.push(id); if (!on && i >= 0) list.splice(i, 1); };
  const isChange = (r) => (form.changeRequestTypes.length ? form.changeRequestTypes.includes(r.id) : (r.systemChange && r.changeLike));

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
      h('p', { class: 'help' }, s.usingDefault && !form.changeRequestTypes.length ? 'Default: request types on the change issue type ("[System] Change", or "Change" on some sites) whose name reads like a change (change, deploy, release). Laptop operations or an HR "Change request" type count only if you tick them.' : 'Only the ticked request types are scanned.'),
      // D11: an empty list says why and what to do, instead of an empty box.
      rt.length ? null : h('p', { class: 'help', role: 'status' }, 'Jira lists no request types on this site right now. Create a service space (IT service management template), then open Settings again: the list is read from Jira each time Settings opens.'),
      h('div', { class: 'checks' }, rt.map((r) => h('label', null,
        h('input', { type: 'checkbox', checked: isChange(r), onchange: (e) => {
          if (!form.changeRequestTypes.length) form.changeRequestTypes = rt.filter((x) => x.systemChange && x.changeLike).map((x) => x.id);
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
      h('p', { class: 'help' }, 'Jira admins can always record a disposition on an exception row (exception, control documented, standard change). Add change managers who are not Jira admins by Atlassian account id, one per line. They can open this page too. The person Jira credits on a row can still record its disposition if they are listed, and the record then says so.'),
      h('label', { class: 'lbl', for: 'managers' }, 'Account ids'),
      h('textarea', { id: 'managers', rows: '3', oninput: (e) => { form.changeManagers = e.target.value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean); } }, form.changeManagers.join('\n')),
      errs('changeManagers')),
    h('div', { class: 'acts' }, h('button', { class: 'btn pri', type: 'submit', disabled: saving }, saving ? 'Saving…' : 'Save settings')),
    msg && msg.sentence ? h('div', { id: 'setmsg', tabindex: '-1', class: 'msg ' + (msg.ok ? 'ok' : 'warn'), role: 'status' }, msg.sentence, msg.action ? ' ' + msg.action : '') : null));
  }
  render();
}
