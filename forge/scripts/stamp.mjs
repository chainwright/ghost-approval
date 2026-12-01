// D13: writes src/gen/stamp.json = { commit } for the deploy stamp in the page footer ("0.13.0-d13 · fd2f28a · prod 2.17.0").
// Run right before `forge deploy` (npm run deploy:dev / deploy:prod do it). The file is not in git: the commit it names is
// the one that holds the code being deployed. A work tree that differs from that commit is said as "+dirty".
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
const here = new URL('..', import.meta.url);
const git = (...a) => execFileSync('git', a, { cwd: here, encoding: 'utf8' }).trim();
let commit = 'unknown';
try {
  commit = git('rev-parse', '--short=7', 'HEAD');
  // tracked files only; stamp.json itself is ignored
  if (git('status', '--porcelain', '--untracked-files=no')) commit += '+dirty';
} catch { /* not a git checkout: the footer says "commit unknown" */ }
mkdirSync(new URL('src/gen/', here), { recursive: true });
writeFileSync(new URL('src/gen/stamp.json', here), JSON.stringify({ commit, at: new Date().toISOString() }) + '\n');
console.log(`stamp: ${commit}`);
