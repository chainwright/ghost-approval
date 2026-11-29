// Prints the per-record result table for README (markdown). Run: npm run report
import { classifyRecords } from '../src/index.ts';
import { loadFixtures, rawFor } from './fixtures.ts';
const FX = loadFixtures();
console.log('| # | Key | Source | Ground truth | Verdict | Verdict, asApp only (simulated) | Jira credits | Recorded vote (source) |');
console.log('|---:|---|---|---|---|---|---|---|');
FX.forEach((fx, i) => {
  const r = classifyRecords(rawFor(fx));
  const s = classifyRecords(rawFor(fx, 'asApp-simulated'));
  const credited = r.credited ? `${r.credited.displayName ?? '?'} (${r.credited.accountType ?? '?'})` : '–';
  const vote = r.recordedVote ? `${r.recordedVote} (${r.voteSource})` : '–';
  const v = r.verdict + (r.noRecordKind ? ` (${r.noRecordKind})` : '');
  console.log(`| ${i + 1} | ${fx.key} | ${fx.origin} | ${fx.expectedClass} | ${v} | ${s.verdict} | ${credited} | ${vote} |`);
});
