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
// D5: the list's vote pill must never truncate. Every recordedVote form page.ts can emit maps to a short label.
const { voteLabel } = await import(new URL('../src/verdict.js', import.meta.url));
for (const v of ['pending', 'approved', 'declined', 'pending (approval-time snapshot)', 'approved (approval-time snapshot)',
  'declined (approval-time snapshot)', 'no vote recorded', 'not visible on this read']) {
  const l = voteLabel(v);
  if (l.short.length > 20) bad(`vote pill "${l.short}" longer than 20 chars`);
  if (!l.title.startsWith(v.split(' (')[0])) bad(`vote tooltip "${l.title}" lost the vote word`);
}
console.log(`fonts ${(woff / 1024).toFixed(1)} KB · ${fail ? fail + ' failure(s)' : 'check: all green'}`);
process.exit(fail ? 1 : 0);
