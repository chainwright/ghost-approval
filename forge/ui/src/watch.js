// D13 (r4 P0 13): the live watch, as its own small module so its rules can be tested without a browser.
// While the page is open it polls the one-key pulse the trigger writes when it classifies a change at the approval
// moment. It runs for LIVE_FOR_MS and then stops, so an abandoned tab does not call the app all night. Until D13 the
// stop was silent: a judge who spent 25 minutes setting up a fresh site came back to a page that no longer watched.
// Now the page says, in both states, what it is doing, and "Watch again" starts another 30 minutes.
export const LIVE_EVERY_MS = 4000;
export const LIVE_FOR_MS = 30 * 60_000;
export const WATCH_MINUTES = Math.round(LIVE_FOR_MS / 60_000);

/**
 * poll: async () => void, called every everyMs while the watch runs (the caller skips its own work when the tab is hidden).
 * onChange: called when the watch starts and when it stops by itself.
 * start() while running restarts the clock; only the newest run keeps polling.
 */
export function makeWatch({ poll, onChange = () => {}, everyMs = LIVE_EVERY_MS, forMs = LIVE_FOR_MS, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let run = 0;
  const st = { watching: false, stopped: false, until: 0, starts: 0 };
  async function start() {
    const my = ++run;
    st.watching = true; st.stopped = false; st.until = now() + forMs; st.starts += 1;
    onChange(st);
    while (run === my && now() < st.until) {
      await sleep(everyMs);
      if (run !== my) return;
      if (now() >= st.until) break;
      try { await poll(); } catch (e) { /* a failed poll is not the end of the watch */ }
    }
    if (run !== my) return;
    st.watching = false; st.stopped = true;
    onChange(st);
  }
  return { start, state: () => ({ ...st }), stop: () => { run += 1; st.watching = false; st.stopped = true; } };
}

/** What the page says about the watch. `again` = show the "Watch again" button. */
export function watchWords(w, fmt = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })) {
  if (w && w.watching) return { text: `Watching for new approvals… this page checks every ${Math.round(LIVE_EVERY_MS / 1000)} s while its tab is visible, until ${fmt(w.until)} (${WATCH_MINUTES} min).`, again: false };
  if (w && w.stopped) return { text: `Watching for new approvals… stopped after ${WATCH_MINUTES} min.`, again: true };
  return { text: '', again: false };
}

/**
 * D18: what the page does with the pulse it just read. The trigger writes one pulse when it classifies a change at the
 * approval moment. When that change sits in a request type made after the last scan, the app scans the new population
 * and writes a second, quiet pulse (`quiet`, `after` = the seq of the first) once the list is complete.
 * fresh = a pulse this page has not handled; loud = open the boards / say what landed (a quiet pulse is loud only when
 * the page never saw the one it completes: both were written between two polls); ghost = the change is a ghost.
 */
export function pulseAction(L, lastSeq) {
  if (!L || typeof L.seq !== 'number' || L.seq === lastSeq) return { fresh: false, loud: false, ghost: false };
  const ghost = L.verdict === 'GHOST' || L.verdict === 'GHOST_NO_SNAPSHOT';
  const missed = !!L.quiet && typeof L.after === 'number' && (lastSeq || 0) < L.after;
  return { fresh: true, loud: !L.quiet || missed, ghost };
}
