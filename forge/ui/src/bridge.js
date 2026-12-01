// D13 (r4 P1 safety, hound G / ADV-05-8): where the page gets its data from. Inside Jira the Forge bridge is present and
// is the only source. The fixture mock (fictional people and rows) is for local development and screenshots only: it
// loads on a developer's own machine (vite dev, or a build served from localhost) and nowhere else. Anywhere else with
// no bridge the page fails closed: "Could not reach Jira", never fabricated rows.
export function bridgeMode({ hasBridge, dev, hostname }) {
  if (hasBridge) return 'forge';
  if (dev === true || hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') return 'mock';
  return 'unreachable';
}
export const UNREACHABLE = { error: true, unreachable: true, sentence: 'Could not reach Jira: this page did not get its connection to Jira (the Forge bridge), so it has nothing to show.', action: 'Reload the page. If it repeats, open Ghost Approval again from Jira’s Apps menu. Nothing was changed.' };
