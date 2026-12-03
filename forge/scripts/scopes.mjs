// D21: the manifest's scope list, read the one way both scripts/stamp.mjs (into the bundle) and the tests read it.
export function scopesOf(manifestText) {
  const m = String(manifestText);
  const from = m.indexOf('permissions:');
  if (from < 0) return [];
  const to = m.indexOf('\napp:', from);
  return m.slice(from, to < 0 ? undefined : to).split('\n').filter((l) => /^\s+- /.test(l)).map((l) => l.trim().slice(2));
}
