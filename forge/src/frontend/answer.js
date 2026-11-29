// Shared by page and panel: one line for a "Was this you?" outcome, time in the viewer's own clock.
export function whenLocal(iso) {
  try { return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + ' · ' + new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' }); } catch (e) { return iso; }
}
export function answerLine(a) {
  if (!a) return '';
  const t = whenLocal(a.at);
  if (a.status === 'ratified') return `confirmed by ${a.by} (self-attested) ${t}`; // D8: the UI Kit fallback says it the same way as the Custom UI
  if (a.status === 'rule') return `rule confirmed by ${a.by} ${t}`;
  return a.exceptionKey ? `disputed → ${a.exceptionKey} (${a.by} ${t})` : `disputed by ${a.by} ${t} (no exception item yet)`;
}
