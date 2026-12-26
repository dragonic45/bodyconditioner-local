import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

export { observeOpenedClinicDatabaseVersion } from './storage/clinicDatabaseObservation.js';

export function createDesktopExitProbeReply(payload, current) {
  if (!/^exit_[a-f0-9]{32}$/.test(payload?.requestId ?? '')) return null;
  let clinicDatabaseVersion = null;
  if (payload.reason === 'update_install') {
    try {
      // The request carries no version authority; only an input-free callback
      // into the currently mounted clinic store can supply this observation.
      const observed = current.observeClinicDatabaseVersion?.();
      if (Number.isSafeInteger(observed) && observed > 0) clinicDatabaseVersion = observed;
    } catch { /* Native rejects an unavailable observation. */ }
  }
  return { requestId: payload.requestId, dirty: current.dirty === true,
    recording: current.recording === true, clinicDatabaseVersion };
}

export async function prepareDesktopExitProbeReply(payload, readCurrent) {
  const initial = createDesktopExitProbeReply(payload, readCurrent());
  if (!initial) return null;
  // Installation retains the stricter saved-work and database-version checks.
  if (payload.reason !== 'full_exit') return initial;
  let draftsPreserved = false;
  try {
    const current = readCurrent();
    draftsPreserved = !current.dirty || await current.prepareExitDraft?.() === true;
  } catch { /* Native offers a deliberate exit/cancel choice, without login. */ }
  const latest = createDesktopExitProbeReply(payload, readCurrent());
  if (!initial.dirty && latest.dirty) draftsPreserved = false;
  return { ...latest, draftsPreserved };
}

function freezeModalInputs() {
  const previous = new Map();
  const freeze = () => {
    // Native modal dialogs escape ancestor inertness. Freeze these explicitly,
    // including ones mounted by an already-running asynchronous operation.
    for (const element of document.querySelectorAll('dialog,[aria-modal=true]')) {
      if (!previous.has(element)) previous.set(element, element.inert);
      element.inert = true;
    }
  };
  freeze();
  // Inert does not stop window-level keyboard listeners when focus falls back
  // to the document. Prevent shortcuts from creating another draft after ACK.
  const stopKey = event => { event.preventDefault(); event.stopImmediatePropagation(); };
  window.addEventListener('keydown', stopKey, true);
  window.addEventListener('keyup', stopKey, true);
  const observer = new MutationObserver(freeze);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'aria-modal'] });
  return () => {
    observer.disconnect();
    window.removeEventListener('keydown', stopKey, true);
    window.removeEventListener('keyup', stopKey, true);
    for (const [element, inert] of previous) element.inert = inert;
  };
}

// All windows participate, including hidden windows containing a draft.
export function useDesktopWorkWindow({ enabled, dirty, recording, prepareExitDraft, observeClinicDatabaseVersion }) {
  const current = useRef();
  current.current = { dirty, recording, prepareExitDraft, observeClinicDatabaseVersion };
  const [frozen, setFrozen] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false, releases = [], safetyTimer, probing = false, releaseModalInputs;
    const unfreeze = () => { probing = false; clearTimeout(safetyTimer); releaseModalInputs?.(); releaseModalInputs = null; if (!stopped) setFrozen(false); };
    Promise.all([import('@tauri-apps/api/event'), import('@tauri-apps/api/core')]).then(async ([events, core]) => {
      // Recover a missed release event, but never use elapsed time as authority
      // to resume editing while native shutdown is still in progress.
      const reconcile = async () => {
        if (stopped || !probing) return;
        try {
          const status = await core.invoke('desktop_work_window_context');
          if (status?.exitFrozen === false) { unfreeze(); return; }
        } catch { /* Keep input frozen until the native exit decision is known. */ }
        if (!stopped && probing) safetyTimer = setTimeout(reconcile, 1000);
      };
      const retain = (release) => { if (stopped) release(); else releases.push(release); };
      const probe = await events.listen('desktop-work-exit-probe', async ({ payload }) => {
        if (stopped || !/^exit_[a-f0-9]{32}$/.test(payload?.requestId ?? '')) return;
        // Commit the input barrier before acknowledging: a late keystroke cannot
        // become a new unreported draft while native shutdown waits for peers.
        flushSync(() => setFrozen(true));
        releaseModalInputs ??= freezeModalInputs();
        probing = true;
        clearTimeout(safetyTimer); safetyTimer = setTimeout(reconcile, 1000);
        try { await core.invoke('desktop_work_window_exit_reply', await prepareDesktopExitProbeReply(payload, () => current.current)); }
        catch { /* The native probe times out safely; reconcile confirms release. */ }
      });
      retain(probe);
      const release = await events.listen('desktop-work-exit-release', unfreeze);
      retain(release);
    }).catch(() => { if (!probing) unfreeze(); });
    return () => { stopped = true; clearTimeout(safetyTimer); releaseModalInputs?.(); releases.forEach(release => release()); };
  }, [enabled]);
  return { frozen };
}
