// D15: read Automation's own export file in the browser and keep only what the app needs to answer "which rule could
// have made this approval?": the rules that hold an approve/decline action, each cut down to name, state, owner and
// actor account ids, dates, scope, trigger type and the approve/decline values. Conditions, smart values, connections,
// webhook addresses and every other rule never leave this page. The server checks every field again (src/rules.ts).
// Pure (no DOM), so scripts/check.mjs runs it on a made-up file.

export const APPROVE_ACTION = 'jira.auto.approve.action';
export const MAX_FILE_BYTES = 30 * 1024 * 1024;
export const MAX_SENT = 1200;
export const HOW_TO_EXPORT = 'Jira settings (⚙) → System → Global automation → More actions → Export flows → Next → Done';
const fail = (sentence) => ({ ok: false, sentence, action: `Choose the file Automation saved (${HOW_TO_EXPORT}); its name starts with “automation-rules-”. Nothing was loaded.` });

/** Every component of a rule, however deep (branches and if/else blocks nest under children and conditions). */
function* walk(list, depth = 0) {
  if (!Array.isArray(list) || depth > 12) return;
  for (const c of list) {
    if (!c || typeof c !== 'object') continue;
    yield c;
    yield* walk(c.children, depth + 1);
    yield* walk(c.conditions, depth + 1);
  }
}

export function approveActions(rule) {
  const out = [];
  for (const c of walk(rule && rule.components)) {
    if (c.type !== APPROVE_ACTION) continue;
    const v = c.value && typeof c.value === 'object' ? c.value.approveAction : undefined;
    out.push(v === 'Approve' || v === 'Decline' ? v : 'Other');
  }
  return [...new Set(out)];
}

/** One rule of the export file → the eleven fields the app keeps. The export writes actor.value and idUuid; the REST
 *  API's form of the same rule writes actor.actor and uuid: both are read. */
export function slimRule(rule, actions) {
  const actor = rule.actor && typeof rule.actor === 'object' ? rule.actor : {};
  const scope = rule.ruleScope && Array.isArray(rule.ruleScope.resources) ? rule.ruleScope.resources : Array.isArray(rule.ruleScopeARIs) ? rule.ruleScopeARIs : [];
  return {
    uuid: String(rule.idUuid ?? rule.uuid ?? rule.id ?? ''),
    name: String(rule.name ?? '').slice(0, 300),
    state: String(rule.state ?? ''),
    owner: String(rule.authorAccountId ?? ''),
    actorType: String(actor.type ?? ''),
    actor: String(actor.value ?? actor.actor ?? ''),
    created: Number(rule.created) || 0,
    updated: Number(rule.updated) || 0,
    scope: scope.slice(0, 50).map(String),
    trigger: String((rule.trigger && rule.trigger.type) || ''),
    actions,
  };
}

/** The text of the chosen file → what is sent to the app, or a sentence saying why it is not Automation's export. */
export function slimRules(text, fileName) {
  if (typeof text !== 'string' || !text.trim()) return fail('That file is empty.');
  if (text.length > MAX_FILE_BYTES) return fail('That file is larger than 30 MB, more than this page reads.');
  let data;
  try { data = JSON.parse(text); } catch (e) { return fail('That file is not JSON, so it is not Automation’s export.'); }
  const rules = Array.isArray(data) ? data : data && Array.isArray(data.rules) ? data.rules : null;
  if (!rules) return fail('That JSON file has no list of rules in it, so it is not Automation’s export.');
  const real = rules.filter((r) => r && typeof r === 'object' && typeof r.name === 'string' && (r.idUuid || r.uuid || r.id));
  if (rules.length && !real.length) return fail('The entries in that file do not look like Automation rules (no name or id).');
  const hasComponents = real.some((r) => Array.isArray(r.components));
  if (real.length && !hasComponents) return fail('The rules in that file carry no actions (it may be a rule list from the API, not the export), so the app cannot tell which of them approve.');
  const keep = [];
  for (const r of real) {
    const a = approveActions(r);
    if (a.length) keep.push(slimRule(r, a));
  }
  return { ok: true, payload: { fileName: String(fileName || '').slice(0, 120), total: real.length, approving: keep.length, rules: keep.slice(0, MAX_SENT) } };
}
