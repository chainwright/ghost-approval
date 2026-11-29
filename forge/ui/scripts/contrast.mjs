// WCAG 2.1 contrast check of every text/background pair the UI uses, in light and dark, read from src/style.css tokens.
// AA: 4.5:1 for text, 3:1 for large text (>= 24px, or >= 18.66px bold) and for non-text marks (lamps, borders of tags).
import { readFileSync } from 'node:fs';
const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
function block(sel) {
  const i = css.indexOf(sel); const s = css.indexOf('{', i); const e = css.indexOf('}', s);
  return Object.fromEntries([...css.slice(s + 1, e).matchAll(/--([a-z0-9-]+):(#[0-9A-Fa-f]{6})/g)].map((m) => [m[1], m[2]]));
}
const light = block(':root{color-scheme:light');
const dark = block('html[data-color-mode="dark"]{');
const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// [what, fg, bg, min]
const pairs = (t, darkMode) => [
  ['body text', t.ink, t.surf, 4.5], ['secondary text', t.ink2, t.surf, 4.5], ['muted text / meta / captions', t.mut, t.surf, 4.5],
  ['muted on page bg (list header, panel aside)', t.mut, t.page, 4.5], ['ghost text on surface', t['red-text'], t.surf, 4.5],
  ['ghost text on red wash (row, tag)', t['red-text'], t['red-wash'], 4.5], ['secondary text on red wash (row sentence)', t.ink2, t['red-wash'], 4.5],
  ['muted on red wash (key column)', t.mut, t['red-wash'], 4.5],
  ['person tag', t['grn-text'], t['grn-wash'], 4.5], ['cannot-determine tag', t['amb-text'], t['amb-wash'], 4.5], ['ok message', t['grn-text'], t['grn-wash'], 4.5],
  ['primary button', t['btn-t'], t.btn, 4.5], ['pressed chip', t.surf, t.ink, 4.5],
  ['board caption on tile', t.cap, darkMode ? '#08090B' : t.tile, 4.5], ['board question on tile', t.q, darkMode ? '#08090B' : t.tile, 4.5],
  ['flap glyph on tile', t.glyph, '#22252B', 4.5], ['dim flap glyph on tile', '#B4B9C1', '#22252B', 4.5], ['white glyph on red tile (top half)', '#FFFFFF', '#E5281D', 4.5], ['white glyph on red tile (bottom half)', '#FFFFFF', '#C9241A', 4.5],
  ['NO MATCH label on board', '#FF9A92', darkMode ? '#08090B' : t.tile, 4.5], ['MATCH label on board', '#5BE39C', darkMode ? '#08090B' : t.tile, 4.5],
  ['minib label on tile', t.q, t.tile, 4.5],
  ['ghost lamp vs surface (non-text)', t.red, t.surf, 3], ['focus ring vs surface (non-text)', t.focus, t.surf, 3], ['field border vs surface (non-text, informative)', t.mut, t.surf, 3],
];
let fail = 0;
for (const [name, t, d] of [['light', light, false], ['dark', dark, true]]) {
  for (const [what, fg, bg, min] of pairs(t, d)) {
    const r = ratio(fg, bg); const ok = r >= min; if (!ok) fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name.padEnd(5)} ${r.toFixed(2).padStart(5)}:1 (min ${min}) ${what}  ${fg} on ${bg}`);
  }
}
if (fail) { console.error(`${fail} pair(s) below AA`); process.exit(1); }
console.log('contrast: all pairs AA');
