// D5: the rovo:skill SKILL.md and the open-source app/skill/skill.md must stay identical, and the skill must name only
// tools this app declares (Forge: allowed-tools ⊇ dependencies.tools, both action keys of this app).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const forgeSkill = readFileSync(new URL('../skills/sweep-ghost-approvals/SKILL.md', import.meta.url), 'utf8');
const openSkill = readFileSync(new URL('../../skill/skill.md', import.meta.url), 'utf8');
const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');

test('skill: Forge SKILL.md is byte-identical to app/skill/skill.md', () => {
  assert.equal(forgeSkill, openSkill);
});

test('skill: frontmatter name matches the directory, description length within Forge limits', () => {
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(forgeSkill);
  assert.ok(fm, 'frontmatter present');
  const name = /^name: (.+)$/m.exec(fm![1]!)![1]!.trim();
  assert.equal(name, 'sweep-ghost-approvals');
  assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.ok(name.length <= 55);
  const desc = /^description: (.+)$/m.exec(fm![1]!)![1]!.trim();
  assert.ok(desc.length >= 50 && desc.length <= 1024, `description ${desc.length} chars`);
  assert.ok(forgeSkill.split('\n').length <= 500);
});

test('skill: allowed-tools are exactly the declared action keys used by rovo:skill', () => {
  const allowed = /^allowed-tools: (.+)$/m.exec(forgeSkill)![1]!.trim().split(/\s+/);
  // D6: Rovo calls it by its action key; external MCP clients see an environment suffix on dev (d7/MCP_PROOF).
  assert.deepEqual(allowed, ['classify-approval', 'classify-approval_development']);
  assert.match(forgeSkill, /classify-approval_development/);
  assert.match(manifest, /  action:\n    - key: classify-approval\n/);
  assert.match(manifest, /rovo:skill:[\s\S]*?dependencies:\n        tools:\n          - classify-approval\n/);
});

test('skill: quotes the real ghost copy, not a paraphrase', () => {
  assert.match(forgeSkill, /Lee's own vote is still pending\./);
  assert.doesNotMatch(forgeSkill, /Lee Park/, 'D16: one made-up name, the same as on the page and in the guide (Lee)');
  assert.match(forgeSkill, /Ask Lee "Was this you\?" on CHG-212\. If the answer is no, open an exception item\. A Yes is self-attested and does not clear it: the change manager still records a disposition\./);
});
