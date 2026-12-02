// One bundle for both modules: the global page (A, B, D, Settings) and the issue panel (C). The module is chosen from
// the Forge context (extension.type), so the manifest can point both modules at the same resource.
import './style.css';
import { h, mount } from './dom.js';
import { api, call, optional, context, enableTheme } from './api.js';
import { cancelAll, still } from './flap.js';
import { listView } from './list.js';
import { detailView, play, firstOpen } from './detail.js';
import { panelApp } from './panel.js';
import { settingsView } from './settings.js';
import { blocked, failure, empty } from './states.js';
import { frozenView, download } from './audit.js';
import { makeWatch, watchWords, pulseAction } from './watch.js';

const root = document.getElementById('root');

async function pageApp(ctx, live) {
  const st = { tab: 'changes', filter: 'EXCEPTIONS', open: {}, openLimit: {}, limit: 60, key: null, det: null, raw: false, ask: false, busy: '', note: '', liveNote: '', showRec: false, watch: { watching: false, stopped: false, until: 0 }, period: null, periodSel: '', customFrom: '', customTo: '', fz: null, fzLimit: 200, freezing: false, fnote: '', fnoteWarn: false, fcopy: '', ftext: false, fname: '', dval: '', dreason: '', dnote: '', dwarn: false, dbusy: false, card: null, prog: null, repro: null };
  const q = new URLSearchParams(location.search);
  if (!live) { if (q.get('tab') === 'settings') st.tab = 'settings'; if (q.get('filter')) st.filter = q.get('filter'); }
  let d = null;

  // D9 (P0 11): on a site with no ghost, the card plays the two boards on the site's latest approved change. Its
  // record facts come from the same getRow the detail view uses (storage only), fetched once per key.
  const loadCard = async () => {
    const latest = d && d.site && d.site.ghost === 0 && d.site.approved && d.site.approved[0];
    if (!latest) { st.card = null; return; }
    if (st.card && st.card.key === latest.key) return;
    const r = await optional('getRow', { key: latest.key });
    st.card = { key: latest.key, row: r && r.ok ? r.row : null, det: r && r.ok ? r.detail || null : null };
  };
  // D19 (found on the site-4 walk, 2026-12-02): the sentence of a failed scan was kept in st.note for the life of the
  // page. On a first run the first scan finds nothing to scan ("No service space with an approval step yet…"); when
  // the trigger later scanned the new population and the ghost landed, that sentence still sat under it on the list.
  // A scan note now lives only while the stored scan is still the failed one.
  const dropScanNote = (st, d) => { if (st.noteScan && d && d.scan && d.scan.phase !== 'failed') { st.note = ''; st.noteScan = false; } };
  const load = async () => { d = await call('getPage', { period: st.period }); dropScanNote(st, d); await loadCard(); };
  // D7 (P0 4): period, freeze, frozen view, export.
  const setNote = (text, warn = false) => { st.fnote = text; st.fnoteWarn = warn; };
  const pickPeriod = async (v) => {
    st.periodSel = v; setNote(''); st.fcopy = ''; st.ftext = false;
    if (v === 'custom') { render(false); return; }
    st.period = v ? { quarter: v } : null;
    await load(); render(false);
  };
  const customPeriod = async (from, to) => {
    st.customFrom = from; st.customTo = to; setNote(''); st.fcopy = ''; st.ftext = false;
    st.period = { from, to };
    await load(); render(false);
  };
  const freeze = async () => {
    if (st.freezing) return;
    st.freezing = true; setNote(''); st.fcopy = ''; st.ftext = false; render(false);
    const r = await call('freeze', { period: st.period });
    st.freezing = false;
    // D11: a refusal ("Scan now first: …") carries its next step.
    if (r.error || r.allowed === false || !r.ok) setNote([r.sentence || 'The population was not frozen.', r.action].filter(Boolean).join(' '), true);
    else setNote(r.sentence);
    await load(); render(false);
  };
  const openFreeze = async (id) => {
    setNote(''); st.fcopy = ''; st.ftext = false;
    const r = await call('getFreeze', { id });
    if (r.error || r.allowed === false || !r.ok) { setNote(r.sentence || 'The frozen population did not load.', true); render(false); return; }
    st.fz = r; st.fzLimit = 200; render(false); window.scrollTo(0, 0);
  };
  const exportFz = async (id, format) => {
    setNote(''); st.fcopy = ''; st.ftext = false;
    const r = await call('exportFreeze', { id, format });
    if (r.error || r.allowed === false || !r.ok) { setNote(r.sentence || 'The file was not made.', true); render(false); return; }
    const ok = download(r.filename, r.mime, r.content);
    setNote(ok ? `Download started: ${r.filename}${r.withheld ? ` (${r.withheld} rows withheld: project no longer on the allow-list)` : ''}. If no file appears, use “Copy the file instead”, or “show the file as text” and copy it by hand.` : `This browser blocked the download of ${r.filename}. Use “Copy the file instead”, or “show the file as text” and copy it by hand.`, !ok);
    st.fcopy = r.content; st.fname = r.filename; st.ftext = false;
    render(false);
  };
  const scan = async (force) => {
    if (st.busy) return;
    st.busy = 'Scanning…'; st.note = ''; render();
    let first = true;
    for (let i = 0; i < 200; i++) {
      const p = await call('scanNow', { force: first && force });
      first = false;
      if (p.error || p.allowed === false) { st.note = p.sentence; break; }
      // D10 (P0 6): the first screen shows the scan's own count while it runs.
      st.busy = p.sentence; st.prog = { phase: p.phase, done: p.done || 0, total: p.total || 0 }; render(false);
      if (p.phase === 'done' || p.phase === 'failed') { if (p.phase === 'failed') { st.note = p.sentence; st.noteScan = true; } break; } // the note shows only for a real failure on a page with rows
      if (p.busy) await new Promise((r) => setTimeout(r, 3000));
    }
    st.busy = ''; st.prog = null;
    await load(); render();
  };
  // D10 (P0 6): a viewer who is not an admin can't start a scan; while one runs, the page re-reads its progress.
  const followScan = async () => {
    for (let i = 0; i < 150; i++) {
      if (!d || d.allowed === false || d.error || !d.scan || (d.scan.phase !== 'search' && d.scan.phase !== 'classify') || st.busy) return;
      await new Promise((r) => setTimeout(r, 4000));
      if (document.hidden || st.busy || st.key || st.fz || st.tab !== 'changes') continue;
      await load(); render(false);
    }
  };
  const open = async (key) => {
    st.key = key; st.raw = false; st.ask = false; st.det = null; st.dnote = ''; st.dbusy = false; st.dblock = '';
    const r = await optional('getRow', { key });
    st.det = r && r.ok ? r.detail || null : null;
    // D16 (r4 P0 8): the viewer is the person Jira credits on this row: a sentence instead of the disposition form.
    st.dblock = r && r.ok && r.disposeBlocked ? String(r.disposeBlocked) : '';
    // A change opened from the card may be outside the period in view: show it anyway (D9).
    if (r && r.ok && r.row) { const i = d.rows.findIndex((x) => x.key === key); if (i >= 0) d.rows[i] = r.row; else d.rows.push(r.row); }
    const cur = d.rows.find((x) => x.key === key);
    st.dval = cur && cur.disposition ? cur.disposition.value : ''; st.dreason = cur && cur.disposition ? cur.disposition.reason : '';
    render(true);
    window.scrollTo(0, 0);
  };
  // D9 (P0 9): record or change the change manager's disposition of an exception row.
  const dispose = async (key, value, reason) => {
    if (st.dbusy) return;
    st.dbusy = true; st.dnote = ''; st.dval = value; st.dreason = reason; render(false);
    const r = await call('setDisposition', { key, value, reason });
    st.dbusy = false;
    st.dwarn = !!(r.error || r.allowed === false || !r.ok);
    st.dnote = [r.sentence, r.action].filter(Boolean).join(' ') || 'The disposition was not saved.';
    if (!st.dwarn) { await load(); const g = await optional('getRow', { key }); if (g && g.ok && g.row) { const i = d.rows.findIndex((x) => x.key === key); if (i >= 0) d.rows[i] = g.row; else d.rows.push(g.row); } }
    render(false);
    const el = root.querySelector('#dnote'); el && el.focus();
  };
  const back = () => { cancelAll(); st.key = null; st.fz = null; render(); const el = root.querySelector('.lr'); el && el.focus({ preventScroll: true }); };
  const goSettings = () => { st.tab = 'settings'; st.key = null; render(); };
  // D10 (P0 6): the "make a ghost" recipe is the lead only when the scan found no exception to show; otherwise it
  // waits behind one line until asked for.
  const hasLead = () => !!(d && d.site && d.site.ghost === 0 && (d.site.lead || (d.rows || []).some((r) => r.needsDisposition || r.disposition)));
  const reproOpen = () => (st.repro === null ? !hasLead() : st.repro);
  const act = {
    live, scan, open, dispose, settings: goSettings, pickPeriod, customPeriod, freeze, openFreeze, exportFz,
    note: (t) => { setNote(t); render(false); },
    // D11: the third way out. A failed clipboard copy opens the text box by itself.
    copied: (ok) => { if (!ok) st.ftext = true; setNote(ok ? `The file is copied to your clipboard. Paste it into a new file named ${st.fname}.` : `Copy did not work in this browser. The file is in the box below as text: select it all and copy it by hand, into a file named ${st.fname}.`, !ok); render(false); const t = root.querySelector('#ftext'); if (!ok && t) t.focus(); },
    toggleText: () => { st.ftext = !st.ftext; render(false); const t = root.querySelector('#ftext'); t && t.focus(); },
    fzMore: () => { st.fzLimit += 400; render(false); },
    filter: (v) => { st.filter = v; st.limit = 60; render(); },
    more: () => { st.limit += 120; render(); },
    toggleGroup: (v) => { st.open[v] = !st.open[v]; render(false); },
    moreGroup: (v) => { st.openLimit[v] = (st.openLimit[v] || 60) + 120; render(false); },
    toggleRaw: () => { st.raw = !st.raw; render(false); },
    toggleAsk: () => { st.ask = !st.ask; render(false); const t = root.querySelector('#asktext'); t && t.focus(); },
    toggleRec: () => { st.showRec = !st.showRec; render(false); },
    toggleRepro: () => { st.repro = !reproOpen(); render(true); },
  };

  // D6 (P0 1): while the page is open, poll the one-key pulse the trigger writes when it classifies a change at the
  // approval moment. A new pulse reloads the page data, the hero flips to the new count, and a line says what landed.
  // D13 (r4 P0 13): the watch runs for 30 minutes (watch.js), says so on the page, says when it has stopped, and
  // "Watch again" starts another 30 minutes. It used to stop silently.
  let liveSeq = null;
  const fmt = (iso) => { const t = new Date(iso); return isNaN(t) ? '' : t.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); };
  async function pollLive() {
    if (document.hidden || st.busy) return;
    const p = await optional('getPulse');
    // D18: a quiet pulse (the list behind an earlier pulse is complete) reloads the rows and opens nothing, unless this
    // page never saw the pulse it completes (watch.js pulseAction).
    const a = pulseAction(p && p.live, liveSeq);
    if (!a.fresh) return;
    liveSeq = p.live.seq;
    const L = p.live;
    const ghost = a.ghost && a.loud;
    // Only a ghost earns a line; any other re-check (e.g. a change entering approval) just refreshes the rows.
    if (ghost) st.liveNote = `Reproduced on this site, ${fmt(L.at)}: ${L.key}. Jira credits ${L.credited || 'a person'} with the approval; that person's own vote is not recorded as approved.`;
    await load();
    driveScan();
    // D10 (P0 6, ADV-12-2): a ghost that lands while the list is open opens its own two boards, with the credited
    // name on them, instead of asking the viewer to find the new row. Never while another view or a form is open.
    if (ghost && !st.key && !st.fz && st.tab === 'changes' && !st.freezing) { await open(L.key); return; }
    if (!st.key && st.tab === 'changes') render(a.loud);
  }
  const onList = () => !st.key && !st.fz && st.tab === 'changes';
  // D18: an approval in a request type made after the last scan makes the app scan the new population from its trigger.
  // On a large site that scan does not finish in the trigger's own run. A Jira admin's open page carries it on, without
  // a button and without redrawing an open board; anyone else's page follows it until the hourly run has finished it.
  let driving = false;
  async function driveScan() {
    const running = () => !!(d && d.scan && (d.scan.phase === 'search' || d.scan.phase === 'classify'));
    if (!live || driving || st.busy || !running()) return;
    if (!d.admin) { followScan(); return; }
    driving = true;
    try {
      for (let i = 0; i < 200 && !st.busy; i++) {
        const p = await call('scanNow', { force: false });
        if (!p || p.error || p.allowed === false || p.phase === 'done' || p.phase === 'failed') break;
        if (p.busy) await new Promise((r) => setTimeout(r, 3000));
      }
      if (!st.busy) { await load(); if (onList()) render(false); }
    } finally { driving = false; }
  }
  const watch = makeWatch({ poll: pollLive, onChange: (w) => { st.watch = { ...w }; if (w.stopped && d && onList() && !st.busy) render(false); } });
  function watchLive() {
    if (!d || d.allowed === false || d.error) { st.watch = { watching: false, stopped: false, until: 0 }; return; }
    if (liveSeq === null) liveSeq = d.live ? d.live.seq : 0;
    watch.start();
  }
  act.watchAgain = () => { watchLive(); if (onList()) render(false); const b = root.querySelector('#watchline'); b && b.focus(); };

  function bar() {
    return h('nav', { class: 'bar', 'aria-label': 'Ghost Approval' },
      st.key || st.fz ? h('button', { class: 'back', onclick: back }, '← All changes') : h('span', { class: 'hidem' }, 'Jira / Apps /'),
      st.key ? h('span', { class: 'crumbk' }, st.key) : h('span', { class: 'crumbk' }, st.fz ? 'Frozen population' : 'Ghost Approval'),
      h('span', { class: 'sp' }),
      st.key && st.cmp ? h('button', { class: 'replay', onclick: () => play(st.cmp, st.after), 'aria-label': 'Replay the comparison' }, '↻ replay') : null,
      !st.key && !st.fz && d && d.admin ? h('div', { class: 'tabs', role: 'tablist' },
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
    if (st.fz) { mount(root, bar(), h('main', { class: 'pad' }, frozenView(st.fz, st, act))); return; }
    if (st.key) {
      const row = d.rows.find((r) => r.key === st.key);
      if (!row) { st.key = null; return render(); }
      // D16: the detail's own answer decides (the credited person never gets the form); the page-level flag until it loads.
      const blocked = st.dblock || '';
      const v = detailView(row, st.det, st, { ...act, admin: d.admin, canDispose: !!d.canDispose && !blocked, disposeBlocked: blocked });
      st.cmp = v.cmp; st.after = v.after;
      mount(root, bar(), h('main', { class: 'pad' }, v.el));
      if (v.cmp) {
        const auto = live || q.get('manual') !== '1';
        // D8 (P0 12): the full reveal plays once per change per session; a re-render or a second open shows the result.
        if (!animate || still() || !firstOpen(row.key)) play(v.cmp, v.after, true);
        else if (auto) document.fonts.ready.then(() => setTimeout(() => play(v.cmp, v.after), live ? 60 : +(q.get('delay') || 60)));
      }
      return;
    }
    const total = d.counts ? d.counts.total : 0;
    const ro = reproOpen();
    if (total === 0 && !d.period) mount(root, bar(), h('main', { class: 'pad' }, empty(d, { ...act, showRec: st.showRec, watch: watchWords(st.watch), card: st.card, busy: st.busy, prog: st.prog, reproOpen: true }), st.busy && d.health && d.health.lastScan ? h('div', { class: 'msg', role: 'status' }, st.busy) : null, st.note && !(d.scan && d.scan.phase === 'failed') ? h('div', { class: 'msg warn', role: 'status' }, st.note) : null));
    else mount(root, bar(), h('main', { class: 'pad' }, listView(d, st, { ...act, busy: st.busy, note: st.note, liveNote: st.liveNote, showRec: st.showRec, watch: watchWords(st.watch), card: st.card, reproOpen: ro, reproCanShut: hasLead() })));
    // D9 (P0 11): the card's board plays once per change per session, like the detail board; later renders show the result.
    const cb = root.querySelector('.repro .cmp');
    if (cb && st.card) {
      if (!animate || still() || !firstOpen('card:' + st.card.key)) play(cb, null, true, true);
      else document.fonts.ready.then(() => setTimeout(() => { if (cb.isConnected) play(cb, null, false, true); }, 120));
    }
  }

  render();
  await load();
  if (!live && q.get('key')) { await open(q.get('key')); return; }
  watchLive(); // before the render, so the first screen already says the page is watching, and until when
  // Local fixture only: ?watch=stopped shows the stopped state without waiting 30 minutes.
  if (!live && q.get('watch') === 'stopped') { watch.stop(); st.watch = watch.state(); }
  render();
  if (d && d.allowed && d.admin && !d.scan && live) scan(false);
  else { followScan(); driveScan(); }
}

(async () => {
  const a = await api();
  await enableTheme();
  const ctx = await context();
  const isPanel = String(ctx?.extension?.type || '').includes('issuePanel') || ctx?.moduleKey === 'ghost-approval-panel';
  if (isPanel) { document.body.classList.add('panel'); root.classList.add('pad-panel'); await panelApp(root); }
  else await pageApp(ctx, a.live);
})();
