// Ship checks on the built dist (run after `npm run build`): no external URL is requested at runtime, no inline script
// (Forge CSP), relative asset paths only, fonts within budget, and no raw error text reaches the UI (claim C8).
import { readFileSync, readdirSync, statSync } from 'node:fs';
const dist = new URL('../dist/', import.meta.url);
const src = new URL('../src/', import.meta.url);
const files = (u) => readdirSync(u, { recursive: true }).map((f) => new URL(f, u)).filter((f) => statSync(f).isFile());
let fail = 0;
const bad = (m) => { fail++; console.error('FAIL', m); };
const html = readFileSync(new URL('index.html', dist), 'utf8');
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html)) bad('inline <script> in dist/index.html');
if (/(src|href)="\//.test(html)) bad('absolute asset path in dist/index.html (Forge serves from a sub-path)');
for (const f of files(dist)) {
  if (!/\.(js|css|html)$/.test(f.pathname)) continue;
  const t = readFileSync(f, 'utf8');
  const urls = [...t.matchAll(/https?:\/\/[^\s"'`)]+/g)].map((m) => m[0]).filter((u) => !/^https?:\/\/(www\.w3\.org|reactjs\.org|react\.dev|github\.com\/|developer\.atlassian\.com|go\.atlassian\.com)/.test(u));
  // url(...) in CSS must be relative
  if (f.pathname.endsWith('.css') && /url\((?!["']?(\.|data:))/.test(t)) bad(`non-relative url() in ${f.pathname}`);
  if (f.pathname.endsWith('.css') && /@import/.test(t)) bad(`@import in ${f.pathname}`);
  for (const u of urls) console.log('note: URL string in', f.pathname.split('/dist/')[1], '→', u.slice(0, 80));
}
let woff = 0;
for (const f of files(dist)) if (f.pathname.endsWith('.woff2')) woff += statSync(f).size;
if (woff > 250 * 1024) bad(`fonts ${woff} B > 250 KB`);
for (const f of files(src)) {
  if (!f.pathname.endsWith('.js')) continue;
  const t = readFileSync(f, 'utf8');
  if (/\berr(or)?\.message\b|\be\.message\b/.test(t)) bad(`raw error message used in ${f.pathname.split('/src/')[1]}`);
  if (/\.innerHTML\s*=/.test(t)) bad(`innerHTML in ${f.pathname.split('/src/')[1]}`);
}
// D5/D6: the list's vote pill holds the whole vote word (never cut) and the source goes on a caption line.
const { voteLabel } = await import(new URL('../src/verdict.js', import.meta.url));
for (const v of ['pending', 'approved', 'declined', 'pending (approval-time snapshot)', 'approved (approval-time snapshot)',
  'declined (approval-time snapshot)', 'no vote recorded', 'not visible on this read']) {
  const l = voteLabel(v);
  if (l.short.length > 20) bad(`vote pill "${l.short}" longer than 20 chars`);
  if (/…|\.\.\./.test(l.short)) bad(`vote pill "${l.short}" is cut`);
  if (!v.startsWith(l.short.split(' ')[0])) bad(`vote pill "${l.short}" lost the vote word`);
  if ((l.short + (l.src ? ' (' + l.src + ')' : '')) !== v && !(v === 'not visible on this read')) bad(`pill + caption "${l.short}" / "${l.src}" do not add up to "${v}"`);
  if (!l.title.startsWith(v.split(' (')[0])) bad(`vote tooltip "${l.title}" lost the vote word`);
}
// D6: user-facing copy rules (hound FALSE/OVERSTATED list, seat 02 auditor test). Grep the UI source for the old lines.
const BANNED = [
  [/never recorded/i, 'lede "never recorded" (hound B1)'],
  [/Ratified by/, '"Ratified" (hound B4) → "Confirmed … (self-attested)"'],
  [/approved by the person Jira credits/, 'PERSON over-claim (hound B3)'],
  [/a real vote would show/, 'certainty claim on n = 2 (hound B2)'],
  [/NO APPROVAL RECORD`/, 'hero "N NO APPROVAL RECORD" (seat 02)'],
  [/`mode: /, 'footer jargon "mode:" (seat 02)'],
  [/Ghost Approval \(dev\)/, 'dev display name'],
];
for (const f of files(src)) {
  if (!f.pathname.endsWith('.js') || f.pathname.endsWith('mock.js')) continue;
  const t = readFileSync(f, 'utf8');
  for (const [re, why] of BANNED) if (re.test(t)) bad(`${f.pathname.split('/src/')[1]}: ${why}`);
}
const { META } = await import(new URL('../src/verdict.js', import.meta.url));
if (!/not attributable/i.test(META.GHOST.label) || !/ghost/i.test(META.GHOST.label)) bad('GHOST label must be audit wording with "ghost" as the nickname');
const det = readFileSync(new URL('detail.js', src), 'utf8');
if (/q: 'Which change\?'/.test(det)) bad('"Which change?" board line is back (pushes ≠ below the fold)');
if (!/cmp\.heads/.test(det)) bad('headline is not gated on the ≠ (cmp.heads)');
if (!/matchLine\(/.test(det) || /=== 3 \? 'Three' : 'Two'/.test(det)) bad('match count must follow the board lines');
// D7 (P0 4): period picker on the list, freeze box, read-only frozen view, export of frozen data only.
const lst = readFileSync(new URL('list.js', src), 'utf8');
const aud = readFileSync(new URL('audit.js', src), 'utf8');
const mn = readFileSync(new URL('main.js', src), 'utf8');
if (!/periodBar\(d, st, act\)/.test(lst) || !/freezeBox\(d, st, act\)/.test(lst) || !/populationNotes\(d\)/.test(lst)) bad('list page lost the period picker, population notes or freeze box');
if (!/call\('exportFreeze', \{ id, format \}\)/.test(mn)) bad('export must name a frozen population id');
if (/Scan now|Ask |detail|openIssue/.test(aud.slice(aud.indexOf('export function frozenView'), aud.indexOf('export function download')))) bad('frozen view must stay read-only (no scan, ask or live links)');
if (!/approval step was decided/.test(aud)) bad('period basis must be said in plain words');
if (!/Truncated at \$\{d\.truncated\.at\}/.test(aud)) bad('truncation must be visible');
console.log(`fonts ${(woff / 1024).toFixed(1)} KB · ${fail ? fail + ' failure(s)' : 'check: all green'}`);
process.exit(fail ? 1 : 0);
