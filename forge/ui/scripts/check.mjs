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
// D8 (build-r2 P0 6, 12, 13 and the hound's on-screen list): no false assurance, no endless motion, no clichés.
const css = readFileSync(new URL('style.css', src), 'utf8');
if (/\binfinite\b/.test(css)) bad('style.css: an infinite animation is back (P0 12: no blink/pulse loops)');
if (/\.lr\.g:after|\.lr\.g\{background/.test(css)) bad('style.css: red side stripe / red wash on ghost rows is back (P0 12)');
if (/cubic-bezier\([^)]*1\.[1-9]/.test(css)) bad('style.css: an overshooting (bouncy) easing is back (P0 12)');
if (/scale\((0|0?\.[0-4]\d*)\)/.test(css.slice(css.indexOf('@keyframes ignite')).split('}}')[0])) bad('style.css: ignite starts from a tiny scale (P0 12)');
const fl = readFileSync(new URL('flap.js', src), 'utf8');
if (!/export function flipOnce/.test(fl) || !/flipOnce\(el, `hero:/.test(lst)) bad('hero must flip once per new count, not on every render (P0 12)');
const rv = /export const REVEAL = (\{[^}]+\})/.exec(det);
const REVEAL = rv ? Function(`return (${rv[1]})`)() : null;
if (!REVEAL) bad('detail.js: REVEAL timings not found');
else {
  const line = 11 * REVEAL.tile + REVEAL.side + REVEAL.ghostR; // last tile of the 12-tile ghost line settles
  const total = REVEAL.start + 2 * REVEAL.step + REVEAL.ghostLit + REVEAL.after; // 3 lines; headline + after-block
  if (line > 420 || 11 * REVEAL.tile + REVEAL.spin > 400) bad(`reveal: a line takes ${line} ms (> ~400, ADS 150–400 ms)`);
  if (total > 1200) bad(`reveal: the board takes ${total} ms (> 1.2 s)`);
  console.log(`reveal: line ≤ ${line} ms · ≠ + headline at ${REVEAL.start + 2 * REVEAL.step + REVEAL.ghostLit} ms · done ${total} ms`);
}
const panel = readFileSync(new URL('panel.js', src), 'utf8');
if (/blink/.test(panel)) bad('panel.js: blinking lamp is back');
if (/o\.value === 'yes' \? ' pri'/.test(panel)) bad('panel.js: "Yes" is the primary button again (nudges self-attestation)');
const BANNED8 = [
  [/until \$\{[^}]+\} confirms/, 'a later answer clears the ghost (P0 6)'],
  [/Later scans never change it\./, 'freeze permanence without the no-eviction rule (P0 6)'],
  [/No departures yet/, 'metaphor on the auditor-facing empty state (hound P2)'],
  [/Recording of the three steps/, 'recording aria over-claims (hound P2)'],
];
for (const f of files(src)) {
  if (!f.pathname.endsWith('.js') || f.pathname.endsWith('mock.js')) continue;
  const t = readFileSync(f, 'utf8');
  for (const [re, why] of BANNED8) if (re.test(t)) bad(`${f.pathname.split('/src/')[1]}: ${why}`);
}
const cfb = aud.slice(aud.indexOf('export function copyFallback'), aud.indexOf('export function diffText'));
if (!/copyFallback\(st, act\)/.test(aud.slice(aud.indexOf('export function frozenView'))) || !/copyFallback\(st, act\)/.test(aud.slice(aud.indexOf('export function freezeBox'), aud.indexOf('export function copyFallback'))) || !/Download blocked\? Copy the file instead/.test(cfb)) bad('the freeze box or the frozen view lost its copy fallback (hound C)');
const vj = await import(new URL('../src/verdict.js', import.meta.url));
for (const v of ['PROCEEDED_UNAPPROVED', 'SELF_APPROVED']) if (!vj.META[v] || !vj.EXCEPTIONS.includes(v)) bad(`${v} must have a label and count as an exception (P0 5)`);
for (const v of ['CANNOT_DETERMINE', 'NOT_MEASURED']) if (vj.EXCEPTIONS.includes(v)) bad(`${v} must not count as an exception (P0 8)`);
// D9 (build-r2 P0 9, 10, 11): disposition on exception rows, the follow-up question, identity in the frozen view, and a
// first screen that does not depend on the period or on a finished scan and never calls a failed scan "not scanned".
const st9 = readFileSync(new URL('states.js', src), 'utf8');
if (!/export const showReproduce = \(d\) => \(d\.site \? d\.site\.ghost === 0/.test(lst)) bad('the reproduce card must hang on the whole site (d.site), not on the period in view (P0 11)');
if (/c\.ghost === 0 && c\.total > 0 && !d\.period \? reproduceCard/.test(lst)) bad('the reproduce card is hidden again when a period is picked (P0 11)');
if (/!never \? reproduceCard/.test(st9)) bad('the reproduce card is hidden again before the first scan (P0 11)');
if (!/phase === 'failed'/.test(st9) || !/The scan failed\./.test(st9)) bad('a failed scan must say it failed on the empty state (P0 11, ADV-01-9)');
if (!/'Your latest approved change, '/.test(lst) || !/latest\.mine \?/.test(lst)) bad('"Your latest approved change" must be said only when the change is the viewer\'s own (P0 11)');
if (!/site\.waiting/.test(lst) || !/site\.approved/.test(lst) || !/matchBoard\(/.test(lst)) bad('the card must list the site\'s own waiting and approved changes and play the board (P0 11)');
if (!/function dispositionBox/.test(det) || !/DISPOSITION_OPTIONS/.test(det)) bad('detail view lost the disposition control (P0 9)');
if (!/dispositionLine\(r\.disposition\)/.test(lst) || !/No disposition yet/.test(lst)) bad('list rows must show the disposition or that none is recorded (P0 9)');
if (!/call\('answerHow'/.test(panel) || !/not approval evidence/.test(panel)) bad('panel lost "How did you approve?" or its self-attested wording (P0 9)');
if (/msg ok[^\n]*answerLine/.test(det)) bad('detail.js: a self-attested answer is shown as a green success again');
const fzv = aud.slice(aud.indexOf('export function frozenView'), aud.indexOf('export function download'));
if (!/Frozen by/.test(fzv) || !/frozenByName/.test(fzv) || !/creditedAccountId/.test(fzv) || !/x\.disposition/.test(fzv)) bad('frozen view must show who froze it (name and id), account ids and dispositions (P0 9, P0 10)');
for (const o of vj.DISPOSITION_OPTIONS.map((x) => x.label)) if (!['Exception', 'Control documented', 'Standard change (pre-approved)'].includes(o)) bad(`unexpected disposition "${o}"`);
if (vj.DISPOSITION_OPTIONS.length !== 3) bad('there are exactly three dispositions (P0 9)');
// D10 (build-r3 P0 5, 6, 7, 8): two more exception rows; no flap hero without a ghost; persona lines above the counter;
// counts that add up; plain words instead of "snapshot" on chips and captions; a live ghost opens its board; a running
// first scan shows its count; the freeze box says exactly what the fingerprint covers.
for (const v of ['APPROVED_AFTER_START', 'NO_APPROVAL_IMPLEMENTED']) if (!vj.META[v] || !vj.EXCEPTIONS.includes(v) || !vj.ORDER.includes(v)) bad(`${v} must have a label, a place in the order and count as an exception (P0 5)`);
if (vj.EXCEPTION_WORDS.flatMap(([vs]) => vs).sort().join() !== [...vj.EXCEPTIONS].sort().join()) bad('the counter breakdown (EXCEPTION_WORDS) must cover exactly the exception verdicts, so it sums to the Exceptions chip (P0 8)');
for (const v of vj.ORDER) if (/snapshot/i.test(vj.META[v].chip) || /snapshot/i.test(vj.META[v].label)) bad(`${v}: "snapshot" is back on a chip or label (P0 8: plain words)`);
if (vj.META.GHOST.chip !== vj.META.GHOST_NO_SNAPSHOT.chip) bad('both ghost kinds share one chip, so the chip equals the counter (P0 8)');
for (const v of ['pending (approval-time snapshot)', 'approved (approval-time snapshot)']) { const l = vj.voteLabel(v); if (/snapshot/i.test(l.cap) || !l.cap) bad(`vote caption for "${v}" must be plain words, got "${l.cap}" (P0 8)`); }
const heroSrc = lst.slice(lst.indexOf('function hero(d)'), lst.indexOf('export function leadFinding'));
const gate = heroSrc.indexOf('if (g > 0) {'), firstFlap = heroSrc.indexOf('flap('), plain = heroSrc.indexOf("class: 'heroP'");
if (gate < 0 || firstFlap < gate || plain < 0 || /flap\(/.test(heroSrc.slice(plain))) bad('list.js hero: the split-flap counter must show only when there is a ghost (no "0 GHOSTS" flap) (P0 6)');
if (/flap\(`\$\{c\.total\} CHECKED`/.test(lst)) bad('list.js hero: the "N CHECKED" flap is back (seat 12: flaps on plain counts are a gimmick)');
if (!/personaLines\(d\),\n\s+hero\(d\),/.test(lst) || !/'Change manager: '/.test(lst) || !/'Auditor: '/.test(lst)) bad('one plain line per persona must sit above the counter (P0 8)');
if (!/leadFinding\(d, act\),/.test(lst) || !/d\.site\.ghost !== 0\) return null/.test(lst)) bad('with no ghost, the most serious real finding must lead the first screen (P0 6)');
if (!/chip\(GHOSTS_FILTER, c\.ghost,/.test(lst)) bad('the ghost chip must carry the same count as the counter (P0 8)');
if (/Reproduce it here in 90 s/.test(lst)) bad('the card heading is the plain invitation now (seat 12)');
if (!/if \(ghost && !st\.key && !st\.fz && st\.tab === 'changes'[^\n]*await open\(L\.key\)/.test(mn)) bad('main.js: a live ghost must open its own board (P0 6, ADV-12-2)');
if (!/export function scanRunning/.test(st9) || !/run \? run\.head : never \? 'Not scanned yet\.'/.test(st9)) bad('states.js: a running first scan must show its count instead of "Not scanned yet." (P0 6)');
const setupSrc = st9.slice(st9.indexOf('const SETUP = {'), st9.indexOf('/** No scan yet, or the population is empty. */'));
if (!setupSrc || /fail|eboard\(/i.test(setupSrc) || !/Scan again/.test(setupSrc) || !/reproduceCard\(/.test(setupSrc)) bad('states.js: a site with nothing to scan yet (no Approvals field) must get a calm setup state: no "failed", no board, "Scan again" and the recipe kept');
if (!/d\.scan\.setup && SETUP\[d\.scan\.setup\]\) return setupState/.test(st9)) bad('states.js: the setup state must be chosen before the failed state');
if (/fingerprint of all of it/.test(aud)) bad('audit.js: "fingerprint of all of it" is back (P0 7: say exactly what is hashed)');
if (!/the first 13 of the 26 columns of every row/.test(aud) || !/are not in the fingerprint/.test(aud)) bad('audit.js: the freeze box must say what the fingerprint covers and what it does not (P0 7)');
for (const f of files(src)) {
  if (!f.pathname.endsWith('.js')) continue;
  const t = readFileSync(f, 'utf8');
  // Element.append(…, cond ? node : null) prints the text "null" (seat 02's stray line in the answered panel).
  for (const m of t.matchAll(/\.append\(([^;]*?)\);/gs)) if (/: null\s*\)?$/.test(m[1].trim()) && !/filter\(Boolean\)/.test(m[1])) bad(`${f.pathname.split('/src/')[1]}: .append() may receive null and print "null"`);
}
// D11 (fresh-site test 01.12): a third way to take the file; the board sized from its own width; a refusal to freeze
// shows its next step; an empty request-type list in Settings says why; the setup state names what the scan found.
if (!/h\('textarea', \{ id: 'ftext'[^\n]*readonly: true/.test(cfb) || !/show the file as text/.test(cfb)) bad('audit.js: the read-only text box with the file (third fallback) is gone (D11, deviation 9)');
if (!/copied: \(ok\) => \{ if \(!ok\) st\.ftext = true;/.test(mn)) bad('main.js: a failed clipboard copy must open the text box (D11, deviation 9)');
if (!/\[r\.sentence \|\| 'The population was not frozen\.', r\.action\]/.test(mn)) bad('main.js: a refused freeze must show its action ("Scan now first", D11, deviation 7)');
if (!/re-reads any change created or updated since the last scan/.test(aud)) bad('audit.js: the freeze box must say a freeze re-reads newer changes first (D11, deviation 7)');
const d11 = css.slice(css.indexOf('/* ------ D11'));
if (!/\.cmp\.full\{container-type:inline-size\}/.test(d11) || !/\.cmp\.full \.flap\{--w:clamp\([^;]*100cqw/.test(d11) || /\.cmp\.full[^{]*\{[^}]*100vw/.test(css)) bad('style.css: the detail board must size its tiles from its own width (cqw), not the viewport (D11, deviation 8)');
if (!/@container \(max-width:340px\)\{[^@]*\.cmp\.full \.brow \.fb\{grid-column:1;grid-row:4/.test(d11)) bad('style.css: under 340 px of board the two boards must go one under the other (6 px tiles are not readable) (D11, deviation 8)');
if (!/class: 'cmp arm' \+ \(match \? '' : ' full'\)/.test(det)) bad('detail.js: the detail board lost its "full" class (D11, deviation 8)');
const setj = readFileSync(new URL('settings.js', src), 'utf8');
if (!/rt\.length \? null : h\('p'/.test(setj)) bad('settings.js: an empty request-type list must say why (D11, deviation 2)');
if (!/found: d\.scan\.setup === 'no_change_types' \? d\.scan\.failure : null/.test(st9) || !/'Found on this site: '/.test(st9)) bad('states.js: the setup state must name what the scan found (D11, deviation 1)');
if (!/a\.exceptionState === 'not_configured'/.test(panel) || !/Settings → “Exception project”/.test(panel) || !/'Open the exception item'/.test(panel)) bad('panel.js: a "No" with no exception project must say whose step it is and where (D11)');
// D12: the recipe card uses today's Jira words, the same as the judges' guide (fresh free site, 2026-12-01): Create flow,
// the actor under ⋯ → Settings with its fallback, Enable (D20: Jira drafts; Save and enable before), the free-plan step, Scan now before Freeze.
const card = lst.slice(lst.indexOf('export function reproduceCard'), lst.indexOf('function row(r, open)'));
for (const w of ['Space settings → Automation → Create flow → Create from scratch', "'Work item commented'", "'Approve/Decline request'", '⋯ (top right) → Settings → ', "'Actor: you'", "'User who triggered the event'", 'not Automation for Jira', "'Enable'", ' (top right; older Jira: Save and enable).',
  "'Free plan first: '", "'Scan now before Freeze: '", 'Raise it yourself: a rule approval stays a ghost', 'whose change requests have a working approval step']) {
  if (!card.includes(w)) bad(`list.js recipe card: "${w}" is missing (D12: the card and the guide say the same thing)`);
}
for (const [re, why] of [[/Project settings → Automation/, '"Project settings → Automation"'], [/Create rule/, '"Create rule"'], [/Rule details/, '"Rule details"'], [/on behalf of a colleague/, '"on behalf of a colleague"'], [/Turn it on\.'/, '"Turn it on."']]) {
  if (re.test(card)) bad(`list.js recipe card: Jira's older words are back: ${why} (D12)`);
}
// D13 (judges round build-r4, 2026-12-01).
// P0 5: the Free-plan line carries EVERY click, in order. The D12 card stopped at "Update approval" and the D12 rule
// above passed, because it looked for phrases, not for the whole ordered list. The list below is the one in
// kit/JUDGES_GUIDE.md ("Before step 1", item 2) and in the Devpost "Free plan first" row (d13/card_vs_guide.py compares
// the three texts step by step).
// D17 (judges round build-r5, P0 1): the Free-plan path is the one walked in the Jira screens of a Free site on 2026-12-02
// (d17/FREE_PATH_WALK.md): four chains, every click, in order. The D13 list began at "the Change Management workflow", a
// workflow a Free site cannot get from the UI. The card and the new-site setup state print the same list from one array.
const FREE_PATH = [
  ['A service space', ['Spaces', 'Create space', '“Basic IT service management”', 'Use template', 'name, and any Team type (required; we picked “Information technology (IT)”)', 'Create space']],
  ['A request type with an approval step', ['Space settings', 'Request management', 'Request types', 'Service requests', 'Create request type', 'Create blank', 'Name “Request a change”', 'any Portal group', 'Work type “[System] Service request with approvals”', 'Add to space']],
  ['Let yourself approve', ['Space settings', 'Request management', 'Workflows', 'Edit workflow on “Service Request Fulfilment with Approvals”', 'status “Waiting for approval”', '“1 person added to the Approvers field must approve”', 'Next', 'under “Exclude approvers from:” remove Reporter and Assignee', 'Add', 'Update workflow']],
  ['A request waiting for you', ['Create', 'Request type “Request a change”', 'switch off “Use request type fields”', 'Approvers: you', 'Create']],
];
const fps = /export const FREE_PATH = (\[\n[\s\S]*?\n\]);/.exec(lst);
const cardFree = fps ? Function(`return (${fps[1]})`)() : null;
if (!cardFree) bad('list.js: FREE_PATH (the Free-plan clicks, in order) is missing (D17, r5 P0 1)');
else if (JSON.stringify(cardFree) !== JSON.stringify(FREE_PATH)) bad(`list.js: the Free-plan path is not the walked one. Card: ${JSON.stringify(cardFree)} (D17, r5 P0 1)`);
if (!/'Free plan first: '\), FREE_WHY\), freePath\(\), h\('p', \{ class: 'cand' \}, FREE_AFTER\)/.test(card)) bad('list.js recipe card: the "Free plan first" block must print FREE_WHY, every step of FREE_PATH (freePath()), then FREE_AFTER (D17, r5 P0 1)');
const st17 = readFileSync(new URL('states.js', src), 'utf8');
if (!/no_approvals_field: \{[\s\S]*?steps: \[\(\) => \[[^\]]*FREE_WHY, freePath\(\), FREE_AFTER\]/.test(st17)) bad('states.js: step 1 of the new-site state must be the Free-plan path (FREE_WHY, freePath(), FREE_AFTER) (D17, r5 P0 1)');
if (!/freeShown: true/.test(st17) || !/act\.freeShown \? null/.test(card)) bad('states.js / list.js: the setup state prints the path once; the card under it must not repeat it (D17)');
if (!/marked Premium/.test(lst) || !/Premium or Enterprise/.test(lst)) bad('list.js: the path must say why (the IT service management template is marked Premium on Free) and that the template works on Premium or Enterprise (D17)');
for (const f of files(src)) {
  if (!f.pathname.endsWith('.js')) continue;
  const tt = readFileSync(f, 'utf8'); const name = f.pathname.split('/src/')[1];
  for (const [re, why] of [[/from the IT service management template/, 'the first step as a Premium-only template (FALSE on a Free site, r5 P0 1)'], [/the Change Management workflow/, 'the Change Management workflow, which a Free site cannot make from the UI'], [/about 5 min|≈ ?5 min|4\.5 min|about 25 min/, 'the site-2 times ("about 5 min", "4.5 min", "about 25 min"), stale since the Dec 2 run (r5 P0 6)'],
    [/can still record its disposition/, 'the pre-D16 sentence that the credited person can record their own disposition']]) {
    if (re.test(tt)) bad(`${name}: ${why} (D17)`);
  }
}
// The rule's clicks, in order, in the card's own text (markup and quotes dropped).
const cardText = card.replace(/'\s*,\s*h\('[a-z]+',\s*(null|\{[^}]*\}),\s*'|'\),\s*'|[“”"]/g, '').replace(/\s+/g, ' ');
let at = cardText.indexOf('Add a rule: ');
for (const step of ['Space settings → Automation → Create flow → Create from scratch', 'Work item commented', 'Approve/Decline request', '→ Approve', '⋯ (top right) → Settings → ', 'Actor: you', 'User who triggered the event', 'not Automation for Jira', 'Enable']) {
  const i = at < 0 ? -1 : cardText.indexOf(step, at);
  if (i < 0) { bad(`list.js recipe card: the rule step "${step}" is missing or out of order (D13, r4 P0 5)`); break; }
  at = i + step.length;
}
// P0 4 (text truth): no "90 s" (the rule alone took 4.5 min the one time it was timed), no "never voted / never gave"
// (the records show the vote as still pending), the delete step said once, and the fingerprint sentence names the
// credited person's display name as hashed (period.ts rowLine, column 3).
for (const f of files(src)) {
  if (!f.pathname.endsWith('.js')) continue;
  const name = f.pathname.split('/src/')[1];
  const tt = readFileSync(f, 'utf8');
  for (const [re, why] of [[/\b90[ -]?s\b|90 seconds/, '"90 s" (unmeasured; the rule alone took 4.5 min)'], [/never (voted|gave|cast)/i, '"never voted / never gave" (the app says "own vote is still pending")'], [/Delete the rule afterwards/, 'the delete step twice on the card (D13_TODO)'],
    [/display names, sentences and self-attested answers are not in the fingerprint/, 'the false "display names are not hashed" sentence (the credited name is hashed)'], [/in 5 minutes|5-minute/i, '"5 minutes" (not a measured time)']]) {
    if (re.test(tt)) bad(`${name}: ${why} (D13, r4 P0 4)`);
  }
}
if (!/approval while your own vote is still pending/.test(card) || !/11 min 59 s from the install link to the ghost on this page/.test(card) || !/clicks were sent by a script/.test(card) || /7 min 19 s|the one time we timed it|opened the boards 8 s after/.test(lst)) bad('list.js recipe card: the heading must say "own vote is still pending" and the card must give ONE measured setup time and say what it spans and how it was measured (11 min 59 s, the install link to the ghost, one walk, clicks sent by a script); the D17 numbers are gone (D19, r6 P0 7)');
if (/no rescan|without a new scan|no new scan/i.test(lst) || !/export the flows first/.test(card) || !/put Reporter and Assignee back/.test(card) || !/'Show the steps'/.test(lst)) bad('list.js: never "no rescan" (the trigger does scan; say no "Scan now"); the card says to export the flows before deleting and to put the exclusion back; the link reads "Show the steps" (D19)');
if (!/the credited person’s display name and account id/.test(aud) || !/approvers’ display names, the name of who set a disposition or froze the population/.test(aud)) bad('audit.js: the freeze box must say the credited display name IS in the fingerprint and which names are not (D13, r4 P0 4)');
// P0 6: "complete" is as of the freeze; an open period is said to be open, on the list and in the frozen view.
if (!/complete as of the freeze; \$\{L\.periodClosed \? 'period closed' : L\.period \? 'period still open'/.test(aud) || !/r\.completeness/.test(fzv) || !/'Period closed at the freeze'/.test(fzv) || /\? 'complete' : 'incomplete'/.test(aud)) bad('audit.js: the freeze box and the frozen view must say "complete as of the freeze" with whether the period is still open; no bare "complete" (D13, r4 P0 6)');
// P0 13: the live watch is visible, says when it stopped, and can be started again. Its rules, run here with a fake clock.
const W = await import(new URL('../src/watch.js', import.meta.url));
{
  let clock = 0, polls = 0; const states = [];
  const sleep = async (ms) => { clock += ms; };
  const w = W.makeWatch({ poll: async () => { polls += 1; }, onChange: (s) => states.push({ ...s }), now: () => clock, sleep });
  await w.start();
  const expected = W.LIVE_FOR_MS / W.LIVE_EVERY_MS - 1;
  if (W.LIVE_FOR_MS !== 30 * 60_000 || W.LIVE_EVERY_MS !== 4000) bad('watch.js: the watch is 30 min of 4-s checks (change the page words and the guide with it)');
  if (polls !== expected) bad(`watch.js: ${polls} polls in one run, expected ${expected}`);
  if (states.length !== 2 || !states[0].watching || states[0].stopped || states[1].watching || !states[1].stopped) bad('watch.js: a run must report "watching", then "stopped" by itself');
  const off = W.watchWords(w.state());
  if (off.text !== 'Watching for new approvals… stopped after 30 min.' || off.again !== true) bad(`watch.js: a stopped watch must say so and offer "Watch again", got "${off.text}"`);
  // restartable: "Watch again" runs another full 30 minutes
  const before = polls; const p2 = w.start();
  const on = W.watchWords(w.state(), () => 'T');
  if (!/^Watching for new approvals… this page checks every 4 s while its tab is visible, until T \(30 min\)\.$/.test(on.text) || on.again) bad(`watch.js: a running watch must say what it does and until when, got "${on.text}"`);
  await p2;
  if (polls - before !== expected || !w.state().stopped) bad('watch.js: "Watch again" must run another full 30 minutes and stop again');
  // a restart while running replaces the old run (no double polling), and a failing poll does not end the watch
  let c2 = 0, n2 = 0; let w2;
  w2 = W.makeWatch({ poll: async () => { n2 += 1; if (n2 === 3) w2.start(); if (n2 === 5) throw new Error('x'); }, now: () => c2, sleep: async (ms) => { c2 += ms; } });
  await w2.start();
  await new Promise((r) => setTimeout(r, 20));
  if (!w2.state().stopped || n2 !== 3 + expected) bad(`watch.js: a restart must replace the running watch (polls ${n2}, expected ${3 + expected})`);
}
if (!/import \{ makeWatch, watchWords, pulseAction \} from '\.\/watch\.js'/.test(mn) || /LIVE_FOR_MS/.test(mn) || !/act\.watchAgain = /.test(mn)) bad('main.js: the live watch must come from watch.js and be restartable (D13, r4 P0 13)');
// D18: the pulse rules. A quiet pulse (the list behind an earlier pulse is complete) opens nothing, unless the page never
// saw the loud one; and the page carries on a scan the trigger started, with no button.
{
  const g = { seq: 1, verdict: 'GHOST', key: 'SC-1' };
  const eq = (got, want, what) => { if (JSON.stringify(got) !== JSON.stringify(want)) bad(`watch.js pulseAction: ${what}: got ${JSON.stringify(got)}`); };
  eq(W.pulseAction(null, 0), { fresh: false, loud: false, ghost: false }, 'no pulse');
  eq(W.pulseAction(g, 1), { fresh: false, loud: false, ghost: false }, 'a pulse already handled');
  eq(W.pulseAction(g, 0), { fresh: true, loud: true, ghost: true }, 'a new ghost opens its boards');
  eq(W.pulseAction({ ...g, verdict: 'PERSON' }, 0), { fresh: true, loud: true, ghost: false }, 'another verdict only reloads');
  eq(W.pulseAction({ ...g, seq: 2, quiet: true, after: 1 }, 1), { fresh: true, loud: false, ghost: true }, 'the quiet pulse after a loud one the page saw opens nothing');
  eq(W.pulseAction({ ...g, seq: 2, quiet: true, after: 1 }, 0), { fresh: true, loud: true, ghost: true }, 'both pulses between two polls: the boards still open');
  eq(W.pulseAction({ ...g, seq: 7, quiet: true, after: 6 }, 6), { fresh: true, loud: false, ghost: true }, 'quiet, later seq');
}
if (!/const a = pulseAction\(p && p\.live, liveSeq\);\n\s+if \(!a\.fresh\) return;/.test(mn) || !/const ghost = a\.ghost && a\.loud;/.test(mn)) bad('main.js: the live poll must go through pulseAction (D18: a quiet pulse opens nothing)');
if (!/await load\(\);\n\s+driveScan\(\);/.test(mn) || !/call\('scanNow', \{ force: false \}\)/.test(mn) || !/else \{ followScan\(\); driveScan\(\); \}/.test(mn)) bad('main.js: a scan the trigger started must be carried on by the open page, without a button (D18)');
if (!/export function watchLine/.test(lst) || !/'Watch again'/.test(lst) || !/watchLine\(act\),\n\s+\/\/ D13 \(D13_TODO\)/.test(card) || !/: watchLine\(act\),/.test(lst)) bad('list.js: the watch line (with "Watch again") must show on the recipe card and, with no card, on the list (D13, r4 P0 13)');
// P1 safety: the fixture mock never loads inside Forge. With no bridge anywhere but a developer's own machine the page
// fails closed with "Could not reach Jira".
const B = await import(new URL('../src/bridge.js', import.meta.url));
for (const [inp, want] of [[{ hasBridge: true, dev: false, hostname: 'x.cdn.prod.atlassian-dev.net' }, 'forge'], [{ hasBridge: true, dev: true, hostname: 'localhost' }, 'forge'],
  [{ hasBridge: false, dev: false, hostname: 'x.cdn.prod.atlassian-dev.net' }, 'unreachable'], [{ hasBridge: false, dev: false, hostname: 'one-atlas-tgca.atlassian.net' }, 'unreachable'], [{ hasBridge: false, dev: false, hostname: '' }, 'unreachable'], [{ hasBridge: false, dev: undefined, hostname: 'evil-localhost.example' }, 'unreachable'],
  [{ hasBridge: false, dev: true, hostname: 'whatever' }, 'mock'], [{ hasBridge: false, dev: false, hostname: 'localhost' }, 'mock'], [{ hasBridge: false, dev: false, hostname: '127.0.0.1' }, 'mock']]) {
  if (B.bridgeMode(inp) !== want) bad(`bridge.js: ${JSON.stringify(inp)} → ${B.bridgeMode(inp)}, expected ${want} (D13, P1 safety)`);
}
if (!/^Could not reach Jira/.test(B.UNREACHABLE.sentence) || B.UNREACHABLE.error !== true) bad('bridge.js: the fail-closed answer must be an error that starts "Could not reach Jira"');
const apiSrc = readFileSync(new URL('api.js', src), 'utf8');
if ((apiSrc.match(/import\('\.\/mock\.js'\)/g) || []).length !== 1 || !/else if \(mode === 'mock'\) \{\s*const m = await import\('\.\/mock\.js'\)/.test(apiSrc) || !/invoke: async \(\) => UNREACHABLE/.test(apiSrc)) bad('api.js: the mock may load only in mode "mock"; with no bridge elsewhere every call answers UNREACHABLE (D13, P1 safety)');
if (!/d\.unreachable \? 'Could not reach Jira\.'/.test(st9)) bad('states.js: the no-bridge state must be headed "Could not reach Jira."');
// Deploy stamp: the footer names build · commit · environment version.
if (!/hl\.stamp && hl\.stamp\.line \? hl\.stamp\.line/.test(lst)) bad('list.js: the footer must show the deploy stamp (build · commit · environment version) (D13)');
const mock = readFileSync(new URL('mock.js', src), 'utf8');
if (/approved: all\.filter\(\(r\) => \(r\.verdict === 'PERSON' \|\| r\.verdict === 'SELF_APPROVED'\)/.test(mock)) bad('mock.js: a self-approved row is the "they agree" example again (P0 7)');
// D15 (r4 P0 9): the Automation export file is cut down in the browser; only approve/decline rules leave the page, with
// eleven fields each. A made-up file in the export's real shape (top level cloud/rules/connections; actor.value; idUuid;
// ruleScope.resources; an approve action nested inside a branch).
{
  const { slimRules, approveActions, HOW_TO_EXPORT, APPROVE_ACTION } = await import(new URL('../src/rules.js', import.meta.url));
  const comp = (type, value, children = []) => ({ id: 'c', component: type.includes('condition') ? 'CONDITION' : 'ACTION', type, value, children, conditions: [], secret: 'https://hooks.example/abc' });
  const mk = (n, o = {}) => ({ id: 437113738899263 + n, idUuid: `01a187cb-159d-768b-85fb-00000000000${n}`, name: `Rule ${n}`, state: 'ENABLED', description: 'smart value {{issue.reporter.emailAddress}}', authorAccountId: '712020:6739eb4e-8dc0-4b34-9910-37763e2ad56b', actor: { type: 'ACCOUNT_ID', value: '712020:0e31ef96-0e8c-47ea-82aa-c754cbad485f' }, created: 1793279595933, updated: 1793279656581, trigger: { component: 'TRIGGER', type: 'jira.issue.event.trigger:commented', value: { eventFilters: [] } }, components: [comp('jira.issue.edit', {})], ruleScope: { resources: ['ari:cloud:jira:0a60bf0b-0000-4000-8000-000000000000:project/10018'] }, labels: [], ...o });
  const file = { cloud: true, connections: [{ id: 1, targetConfigJson: '{"token":"do-not-send"}' }], rules: [
    mk(1),
    mk(2, { components: [comp('jira.jql.condition', 'labels = x'), comp(APPROVE_ACTION, { approveAction: 'Approve' })] }),
    mk(3, { components: [comp('jira.issue.related', {}, [comp('jira.condition.container.block', {}, [comp(APPROVE_ACTION, { approveAction: 'Decline' }), comp(APPROVE_ACTION, { approveAction: 'Approve' })])])] }),
    mk(4, { state: 'DISABLED', components: [comp(APPROVE_ACTION, { approveAction: '{{smart}}' })] }),
    { nonsense: true },
  ] };
  const r = slimRules(JSON.stringify(file), 'automation-rules-202612011758.json');
  if (!r.ok) bad('rules.js: a file in the export shape was refused');
  else {
    const p = r.payload;
    if (p.total !== 4 || p.approving !== 3 || p.rules.length !== 3) bad(`rules.js: expected 4 rules, 3 with an approve/decline action, got ${p.total}/${p.approving}/${p.rules.length}`);
    if (p.rules.map((x) => x.actions.join('+')).join(',') !== 'Approve,Decline+Approve,Other') bad('rules.js: approve/decline values (also nested in a branch) are not read as written');
    const keys = Object.keys(p.rules[0]).sort().join(',');
    if (keys !== 'actions,actor,actorType,created,name,owner,scope,state,trigger,updated,uuid') bad(`rules.js: a kept rule must hold exactly the eleven fields, got ${keys}`);
    if (/do-not-send|hooks\.example|emailAddress|labels = x|components|connections/.test(JSON.stringify(p))) bad('rules.js: conditions, connections or descriptions leave the page');
    const a = p.rules[0];
    if (a.uuid !== '01a187cb-159d-768b-85fb-000000000002' || a.owner !== '712020:6739eb4e-8dc0-4b34-9910-37763e2ad56b' || a.actorType !== 'ACCOUNT_ID' || a.actor !== '712020:0e31ef96-0e8c-47ea-82aa-c754cbad485f' || a.updated !== 1793279656581 || a.scope[0] !== 'ari:cloud:jira:0a60bf0b-0000-4000-8000-000000000000:project/10018' || a.trigger !== 'jira.issue.event.trigger:commented') bad('rules.js: uuid, owner, actor, last edit, scope or trigger are not taken from the export fields');
    if (p.fileName !== 'automation-rules-202612011758.json') bad('rules.js: the file name is not kept');
  }
  if (approveActions({ components: 'x' }).length) bad('rules.js: a rule with no component list has no approve action');
  // the REST API's own form of a rule (actor.actor, uuid, ruleScopeARIs) reads too
  const api = slimRules(JSON.stringify([{ uuid: 'u-1', name: 'API form', state: 'ENABLED', authorAccountId: 'a', actor: { type: 'ACCOUNT_ID', actor: 'b' }, created: 1795950277.277, updated: 1795950277.277, trigger: { type: 't' }, components: [comp(APPROVE_ACTION, { approveAction: 'Approve' })], ruleScopeARIs: ['ari:x'] }]), 'x.json');
  if (!api.ok || api.payload.rules[0].actor !== 'b' || api.payload.rules[0].uuid !== 'u-1' || api.payload.rules[0].scope[0] !== 'ari:x') bad('rules.js: the REST API form of a rule (actor.actor, uuid, ruleScopeARIs) must read too');
  for (const [text, why] of [['', 'an empty file'], ['not json {', 'text that is not JSON'], ['{"data":[{"name":"x","uuid":"1"}]}', 'JSON with no rule list'], ['{"rules":[{"x":1}]}', 'entries that are not rules'], [JSON.stringify({ rules: [{ name: 'Summary only', uuid: 'u', state: 'ENABLED' }] }), 'a rule list with no actions (the API summary)']]) {
    const x = slimRules(text, 'f.json');
    if (x.ok || !x.sentence || !x.action || !/Nothing was loaded\.$/.test(x.action)) bad(`rules.js: ${why} must be refused with a sentence and an action`);
  }
  const empty = slimRules('{"cloud":true,"rules":[]}', 'f.json');
  if (!empty.ok || empty.payload.total !== 0) bad('rules.js: an export with no rules is a valid (empty) file');
  // one export path, said the same way on the page and by the server
  const srv = readFileSync(new URL('../../src/rules.ts', import.meta.url), 'utf8');
  if (!srv.includes(`export const HOW_TO_EXPORT = '${HOW_TO_EXPORT}';`)) bad('the export path differs between ui/src/rules.js and src/rules.ts');
  const rb = readFileSync(new URL('rulebox.js', src), 'utf8');
  const setjs = readFileSync(new URL('settings.js', src), 'utf8');
  if (!/candidates, not proof/.test(rb) || !/not measured/.test(rb)) bad('rulebox.js: the box must say "candidates, not proof", or "not measured" when the app does not know');
  if ((det.match(/ruleBox\(row\.rules\)/g) || []).length !== 2) bad('detail.js: the rule box must be on the ghost board view and on the calm card');
  if (!/ruleBox\(r\.rules\)/.test(readFileSync(new URL('panel.js', src), 'utf8'))) bad('panel.js: the credited person must see the rule candidates too');
  if (!/id: 'rulesinput', type: 'file'/.test(setjs) || !/Only rules with an approve or decline action are sent to the app/.test(setjs) || !/Atlassian does not let apps read rules or Automation’s audit log/.test(setjs)) bad('settings.js: the rules-file box must say why a file is needed and what leaves the browser');
  if (/\.innerHTML|insertAdjacentHTML/.test(rb + setjs)) bad('rule names are text from a file: never HTML');
  const { mockRules } = await import(new URL('../src/mock.js', import.meta.url));
  for (const m of ['some', 'none', 'off']) { const f = mockRules(m, 'M. Lee'); if (!f.sentence || !f.action || !f.heading.endsWith('candidates, not proof')) bad(`mock.js: the "${m}" rule finding needs a sentence, an action and the candidates heading`); }
}
// D16 (r4 P0 8, P0 7): the credited person gets a sentence instead of the disposition form; changes the last scan could
// not read are said on the list; the freeze box and the frozen view name rows read.
{
  const mainjs = readFileSync(new URL('main.js', src), 'utf8');
  const srvD = readFileSync(new URL('../../src/disposition.ts', import.meta.url), 'utf8');
  const mock = readFileSync(new URL('mock.js', src), 'utf8');
  const SELF = 'A second person must record the disposition of a change Jira credits to you.';
  if (!srvD.includes(`sentence: '${SELF}'`) || !mock.includes(SELF)) bad('the self-disposition refusal must read the same from the server and the mock');
  if (!/if \(act\.disposeBlocked\) \{\s*form = h\('p', \{ class: 'msg warn', role: 'status', id: 'dself' \}, act\.disposeBlocked\);\s*\} else if \(act\.canDispose\)/.test(det)) bad('detail.js: a viewer Jira credits on the row must get the refusal sentence, not the disposition form');
  if (!/st\.dblock = r && r\.ok && r\.disposeBlocked/.test(mainjs) || !/const blocked = st\.dblock/.test(mainjs) || !/canDispose: !!d\.canDispose && !blocked/.test(mainjs)) bad('main.js: the detail\'s disposeBlocked must switch the form off');
  if (/You are also the person Jira credits on this change; the record says so/.test(srvD)) bad('disposition.ts: the old self-disposition success sentence is back');
  if (!/who is also the person Jira credits on this change/.test(det)) bad('detail.js: a self-disposition stored by an older build must stay flagged');
  if (!/d\.unread \? h\('div', \{ class: 'msg warn', role: 'status', id: 'unread' \}/.test(aud)) bad('audit.js: changes the last scan could not read must be said on the list (D16, P0 7)');
  if (!/rows read as “N of M”/.test(aud) || !/it refuses while one could not be read/.test(aud) || !/fact\('Rows read'/.test(aud)) bad('audit.js: the freeze box and the frozen view must name the read check (rows read)');
  if (!/ghost-approval-freeze-v5/.test(mock) || /ghost-approval-freeze-v4/.test(mock)) bad('mock.js: fixture freezes are v5, like the app\'s');
}
// D19 (r6 P0 3): people by display name and avatar; a raw account id is never the proof of "who" on the page. Ids stay
// in the file, and behind "Show account ids" / the "Account ids and record ids" disclosure.
{
  const v = await import(new URL('../src/verdict.js', import.meta.url));
  if (v.who('Dana Ortiz', '712020:x') !== 'Dana Ortiz' || /account id|712020/.test(v.who('', '712020:x'))) bad('verdict.js who(): a name, or words for "no name", never an id');
  if (v.plainPeople('Sam K. (account id 712020:5c1d77b2-0000) · runs as account id 712020:9b2e44a0 (no display name on record): the account Jira credits') !== `Sam K. · runs as ${v.NO_NAME}: the account Jira credits`) bad('verdict.js plainPeople(): server sentences lose their ids on the page');
  if (v.initials('Dana Ortiz') !== 'DO' || v.initials('Roman P.') !== 'RP' || v.initials('') !== '?' || v.initials('Automation for Jira (app)') !== 'AJ') bad('verdict.js initials()');
  if (/account id \$\{|'account id ' \+|· account id '/.test(det + lst + readFileSync(new URL('verdict.js', src), 'utf8') + readFileSync(new URL('panel.js', src), 'utf8'))) bad('a row prints an account id beside or instead of a name again (D19)');
  if (!/'Recorded by ', person\(x\.by\)/.test(det) || !/fact\('Disposition recorded by'/.test(det)) bad('detail.js: the decider is shown by name and avatar; the id sits in the "Account ids and record ids" disclosure');
  if (!/fact\('Frozen by', \[person\(m\.frozenByName\)/.test(fzv) || !/idsToggle\(\)/.test(fzv) || (fzv.match(/class: 'idl[^']* acct'/g) || []).length < 3) bad('audit.js: the frozen view names people; account ids show only on "Show account ids"');
  const css = readFileSync(new URL('style.css', src), 'utf8');
  if (!/\.acct\{display:none\}/.test(css) || !/\.showids \.acct\{display:block\}/.test(css)) bad('style.css: account ids are hidden until asked for');
  const rb2 = readFileSync(new URL('rulebox.js', src), 'utf8'), set2 = readFileSync(new URL('settings.js', src), 'utf8');
  if (!/plainPeople\(c\.owner\)/.test(rb2) || !/plainPeople\(c\.actor\)/.test(rb2) || !/plainPeople\(rules\.loadedBy\)/.test(set2)) bad('rule owners and actors are shown by name on the page (ids stay in the file)');
  if (/avatarUrls|\.png|gravatar/.test(readFileSync(new URL('verdict.js', src), 'utf8'))) bad('the avatar is drawn from the name; no picture is fetched');
}
// D19: a failed scan's sentence must not outlive the failed scan (first run: the ghost landed under "No service space…").
{
  const mj = readFileSync(new URL('main.js', src), 'utf8');
  if (!/st\.note = p\.sentence; st\.noteScan = true;/.test(mj) || !/dropScanNote\(st, d\); await loadCard\(\)/.test(mj) || !/d\.scan\.phase !== 'failed'\) \{ st\.note = ''; st\.noteScan = false; \}/.test(mj)) bad('main.js: the note of a failed scan must be dropped once the stored scan is no longer failed (D19)');
}
console.log(`fonts ${(woff / 1024).toFixed(1)} KB · ${fail ? fail + ' failure(s)' : 'check: all green'}`);
process.exit(fail ? 1 : 0);
