// Split-flap engine (direction 3). Tiles are aria-hidden; the readable text lives on the parent's aria-label or on a
// visually hidden twin, so screen readers never hear the random glyphs while a tile spins.
import { h } from './dom.js';

const CH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789:-.';
const timers = new Set();
export const still = () => new URLSearchParams(location.search).get('still') === '1' || matchMedia('(prefers-reduced-motion: reduce)').matches;

export function flap(text, opts = {}) {
  const txt = String(text ?? '').toUpperCase();
  const n = opts.n || txt.length || 1;
  const f = h('span', { class: 'flap ' + (opts.cls || ''), 'aria-hidden': 'true' });
  for (let i = 0; i < n; i++) {
    const c = txt[i] || ' ';
    const t = h('span', { class: 't' });
    t.dataset.c = c;
    t.textContent = opts.blank ? ' ' : c;
    f.appendChild(t);
  }
  return f;
}

/** Fit text into n tiles: keep it whole if it fits, else initial + surname, else cut with a dot. */
export function fit(text, n) {
  const s = String(text ?? '').toUpperCase().trim();
  if (s.length <= n) return s;
  const parts = s.split(/\s+/);
  if (parts.length > 1) { const short = parts[0][0] + '. ' + parts[parts.length - 1]; if (short.length <= n) return short; }
  return s.slice(0, n - 1) + '.';
}

function later(fn, ms) { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); }
export function cancelAll() { for (const id of timers) clearTimeout(id); timers.clear(); }

export function spin(t, start, dur) {
  const target = t.dataset.c;
  later(() => {
    const t0 = performance.now();
    (function step() {
      if (performance.now() - t0 >= dur) { t.textContent = target; t.classList.remove('fl'); void t.offsetWidth; t.classList.add('fl'); return; }
      t.textContent = CH[Math.floor(Math.random() * CH.length)];
      t.classList.remove('fl'); void t.offsetWidth; t.classList.add('fl');
      later(step, 55);
    })();
  }, start);
}

/** One-shot flip-in for hero counts (A, C, D). Blank target tiles stay blank. D8 (P0 12, ADS 150–400 ms): one family of
 *  tiles settles within ~400 ms of its start (12 ms stagger, 240 ms spin). */
export function flipIn(root, base = 120) {
  if (still()) return;
  root.querySelectorAll('.flap .t').forEach((t, i) => {
    if (t.dataset.c === ' ') { t.textContent = ' '; return; }
    t.textContent = ' ';
    spin(t, base + (i % 12) * 12, 240);
  });
}

/** D8 (P0 12): play a flip at most once per `key` in this browser session (a filter click, a period change or a reload
 *  that shows the same numbers keeps the board still). Storage can be blocked; then it plays once per page load. */
const playedHere = new Set();
export function seenOnce(key) {
  if (playedHere.has(key)) return true;
  playedHere.add(key);
  try {
    if (sessionStorage.getItem('ga:' + key)) return true;
    sessionStorage.setItem('ga:' + key, '1');
  } catch (e) { /* private mode: the in-memory set still stops repeats on this page */ }
  return false;
}
export function flipOnce(root, key, base = 120) {
  if (seenOnce(key)) return;
  flipIn(root, base);
}
export { later };
