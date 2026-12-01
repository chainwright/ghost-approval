// Bridge to the Forge resolvers. Inside Jira, @forge/bridge is used; on a developer's own machine (local dev /
// screenshots) a fixture mock with the same resolver names and payloads is loaded as a separate chunk. D13: with no
// bridge anywhere else, nothing is loaded and every call answers "Could not reach Jira" (bridge.js).
// Every call returns data or a { error, sentence, action } object: no raw error text ever reaches the UI (claim C8).
import { bridgeMode, UNREACHABLE } from './bridge.js';
const FAIL = { error: true, sentence: 'The app did not answer.', action: 'Reload the page; nothing was changed.' };
let impl = null;

export async function api() {
  if (impl) return impl;
  const mode = bridgeMode({ hasBridge: typeof window !== 'undefined' && !!window.__bridge, dev: import.meta.env && import.meta.env.DEV === true, hostname: typeof location !== 'undefined' ? location.hostname : '' });
  if (mode === 'forge') {
    const b = await import('@forge/bridge');
    impl = { live: true, invoke: b.invoke, view: b.view, router: b.router };
  } else if (mode === 'mock') {
    const m = await import('./mock.js');
    impl = m.mockApi(new URLSearchParams(location.search));
  } else {
    // Fail closed: live is true so nothing on screen is labelled or treated as a fixture; every call says why.
    impl = { live: true, unreachable: true, invoke: async () => UNREACHABLE, view: { getContext: async () => ({}), theme: { enable: async () => {} } }, router: { open: async () => {} } };
  }
  return impl;
}

export async function call(name, payload) {
  const a = await api();
  try {
    const r = await a.invoke(name, payload);
    return r ?? FAIL;
  } catch (e) {
    return FAIL;
  }
}

/** Optional resolver: returns null when the backend does not define it yet (the UI then derives the detail from the row). */
export async function optional(name, payload) {
  const a = await api();
  try {
    const r = await a.invoke(name, payload);
    return r && !r.error ? r : null;
  } catch (e) {
    return null;
  }
}

export async function context() {
  const a = await api();
  try { return (await a.view.getContext()) || {}; } catch (e) { return {}; }
}

export async function enableTheme() {
  const a = await api();
  try { await a.view.theme.enable(); } catch (e) { /* the page still renders in light */ }
}

export async function openIssue(key) {
  const a = await api();
  try { await a.router.open(`/browse/${encodeURIComponent(key)}`); } catch (e) { /* link stays visible as text */ }
}
