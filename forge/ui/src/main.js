// One bundle for both modules: the global page (A, B, D, Settings) and the issue panel (C). The module is chosen from
// the Forge context (extension.type), so the manifest can point both modules at the same resource.
import './style.css';
import { h, mount } from './dom.js';
import { api, call, optional, context, enableTheme } from './api.js';
import { cancelAll, still } from './flap.js';
import { listView } from './list.js';
import { detailView, play } from './detail.js';
import { panelApp } from './panel.js';
import { settingsView } from './settings.js';
import { blocked, failure, empty } from './states.js';

const root = document.getElementById('root');

async function pageApp(ctx, live) {
  const st = { tab: 'changes', filter: 'EXCEPTIONS', open: {}, openLimit: {}, limit: 60, key: null, det: null, raw: false, ask: false, busy: '', note: '' };
  const q = new URLSearchParams(location.search);
  if (!live) { if (q.get('tab') === 'settings') st.tab = 'settings'; if (q.get('filter')) st.filter = q.get('filter'); }
  let d = null;

  const load = async () => { d = await call('getPage'); };
  const scan = async (force) => {
    if (st.busy) return;
    st.busy = 'Scanning…'; st.note = ''; render();
    let first = true;
    for (let i = 0; i < 200; i++) {
      const p = await call('scanNow', { force: first && force });
      first = false;
      if (p.error || p.allowed === false) { st.note = p.sentence; break; }
      st.busy = p.sentence; render();
      if (p.phase === 'done' || p.phase === 'failed') { if (p.phase === 'failed') st.note = p.sentence; break; }
      if (p.busy) await new Promise((r) => setTimeout(r, 3000));
    }
    st.busy = '';
    await load(); render();
  };
  const open = async (key) => {
    st.key = key; st.raw = false; st.ask = false; st.det = null;
    const r = await optional('getRow', { key });
    st.det = r && r.ok ? r.detail || null : null;
    if (r && r.ok && r.row) { const i = d.rows.findIndex((x) => x.key === key); if (i >= 0) d.rows[i] = r.row; }
    render(true);
    window.scrollTo(0, 0);
  };
  const back = () => { cancelAll(); st.key = null; render(); const el = root.querySelector('.lr'); el && el.focus({ preventScroll: true }); };
  const goSettings = () => { st.tab = 'settings'; st.key = null; render(); };
  const act = {
    live, scan, open, settings: goSettings,
    filter: (v) => { st.filter = v; st.limit = 60; render(); },
    more: () => { st.limit += 120; render(); },
    toggleGroup: (v) => { st.open[v] = !st.open[v]; render(false); },
    moreGroup: (v) => { st.openLimit[v] = (st.openLimit[v] || 60) + 120; render(false); },
    toggleRaw: () => { st.raw = !st.raw; render(false); },
    toggleAsk: () => { st.ask = !st.ask; render(false); const t = root.querySelector('#asktext'); t && t.focus(); },
  };

  function bar() {
    return h('nav', { class: 'bar', 'aria-label': 'Ghost Approval' },
      st.key ? h('button', { class: 'back', onclick: back }, '← All changes') : h('span', { class: 'hidem' }, 'Jira / Apps /'),
      st.key ? h('span', { class: 'crumbk' }, st.key) : h('span', { class: 'crumbk' }, 'Ghost Approval'),
      h('span', { class: 'sp' }),
      st.key && st.cmp ? h('button', { class: 'replay', onclick: () => play(st.cmp, st.after), 'aria-label': 'Replay the comparison' }, '↻ replay') : null,
      !st.key && d && d.admin ? h('div', { class: 'tabs', role: 'tablist' },
        h('button', { class: 'tab', role: 'tab', 'aria-selected': String(st.tab === 'changes'), onclick: () => { st.tab = 'changes'; render(); } }, 'Changes'),
        h('button', { class: 'tab', role: 'tab', 'aria-selected': String(st.tab === 'settings'), onclick: goSettings }, 'Settings')) : null);
  }

  function render(animate = true) {
    cancelAll();
    st.cmp = null; st.after = null;
    if (!d) { mount(root, h('p', { class: 'pad sub', role: 'status' }, 'Loading…')); return; }
    if (d.error) { mount(root, h('main', { class: 'pad' }, failure(d, async () => { d = null; render(); await load(); render(); }))); return; }
    if (d.allowed === false) { mount(root, h('main', { class: 'pad' }, blocked(d, ctx))); return; }
    if (st.tab === 'settings' && d.admin && !st.key) {
      const holder = h('main', { class: 'pad' });
      mount(root, bar(), holder);
      settingsView(holder, async () => { await load(); });
      return;
    }
    if (st.key) {
      const row = d.rows.find((r) => r.key === st.key);
      if (!row) { st.key = null; return render(); }
      const v = detailView(row, st.det, st, { ...act, admin: d.admin });
      st.cmp = v.cmp; st.after = v.after;
      mount(root, bar(), h('main', { class: 'pad' }, v.el));
      if (v.cmp) {
        const auto = live || q.get('manual') !== '1';
        if (!animate || still()) play(v.cmp, v.after, true);
        else if (auto) document.fonts.ready.then(() => setTimeout(() => play(v.cmp, v.after), live ? 150 : +(q.get('delay') || 250)));
      }
      return;
    }
    const total = d.counts ? d.counts.total : 0;
    if (total === 0) { mount(root, bar(), h('main', { class: 'pad' }, empty(d, act), act.busy || st.busy ? h('div', { class: 'msg', role: 'status' }, st.busy) : null, st.note ? h('div', { class: 'msg warn', role: 'status' }, st.note) : null)); return; }
    mount(root, bar(), h('main', { class: 'pad' }, listView(d, st, { ...act, busy: st.busy, note: st.note })));
  }

  render();
  await load();
  if (!live && q.get('key')) { await open(q.get('key')); return; }
  render();
  if (d && d.allowed && d.admin && !d.scan && live) scan(false);
}

(async () => {
  const a = await api();
  await enableTheme();
  const ctx = await context();
  const isPanel = String(ctx?.extension?.type || '').includes('issuePanel') || ctx?.moduleKey === 'ghost-approval-panel';
  if (isPanel) { document.body.classList.add('panel'); root.classList.add('pad-panel'); await panelApp(root); }
  else await pageApp(ctx, a.live);
})();
