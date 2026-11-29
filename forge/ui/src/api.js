// Bridge to the Forge resolvers. Inside Jira, @forge/bridge is used; outside (local dev / screenshots) a fixture mock
// with the same resolver names and payloads is loaded as a separate chunk that the Jira iframe never requests.
// Every call returns data or a { error, sentence, action } object: no raw error text ever reaches the UI (claim C8).
const FAIL = { error: true, sentence: 'The app did not answer.', action: 'Reload the page; nothing was changed.' };
let impl = null;

export async function api() {
  if (impl) return impl;
  if (typeof window !== 'undefined' && window.__bridge) {
    const b = await import('@forge/bridge');
    impl = { live: true, invoke: b.invoke, view: b.view, router: b.router };
  } else {
    const m = await import('./mock.js');
    impl = m.mockApi(new URLSearchParams(location.search));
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
