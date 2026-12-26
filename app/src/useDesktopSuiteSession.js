import { useEffect, useRef } from "react";
import { getDesktopSuiteStatus, touchDesktopSuite } from "./native/desktopAddonClient.js";
import { evaluateDesktopSuiteStatus } from "./desktopSuiteLifecycle.js";
import { subscribeWorkspaceChanges } from './storage/workspaceChanges.js';

export function useDesktopSuiteSession({ enabled, actor, centralSessionHours = 8, lock, onAuthorityChange }) {
  const current = useRef({ actor, lock, onAuthorityChange });
  current.current = { actor, lock, onAuthorityChange };
  useEffect(() => {
    if (!enabled) return undefined;
    let stopped = false, inFlight = false, boundarySet = false, lastTouch = 0, authorityKey = null;
    let deadlineTimer;
    const quarantine = () => {
      if (stopped || boundarySet || !current.current.actor) return;
      boundarySet = true;
      current.current.lock("manual");
      // A stale window must not revoke a NEW session authenticated elsewhere.
      // The broker owns idle/logout; this window hides first, then re-reads it.
    };
    const check = async (activity = false) => {
      if (stopped || inFlight) return;
      inFlight = true;
      try {
        const snapshot = activity && current.current.actor ? await touchDesktopSuite({ centralSessionHours }) : await getDesktopSuiteStatus();
        if (stopped) return;
        const result = evaluateDesktopSuiteStatus(snapshot, current.current.actor);
        window.clearTimeout(deadlineTimer);
        if (result.locked) quarantine();
        else { boundarySet = false; deadlineTimer = window.setTimeout(() => { void check(); }, Math.max(1, result.deadline - Date.now())); }
        const nextKey = JSON.stringify([snapshot.state, snapshot.generation, snapshot.actor?.staffId, snapshot.actor?.role, snapshot.actor?.storeId, result.reason === 'idle']);
        if (nextKey !== authorityKey) {
          authorityKey = nextKey;
          await current.current.onAuthorityChange?.();
        }
      } catch { quarantine(); authorityKey = null; }
      finally { inFlight = false; }
    };
    const activity = (event) => {
      if (!event.isTrusted || Date.now() - lastTouch < 3000) return;
      lastTouch = Date.now(); void check(true);
    };
    const visible = () => { if (document.visibilityState === "visible") void check(); };
    const unsubscribe = subscribeWorkspaceChanges(({ kind }) => {
      if (kind === 'auth') { quarantine(); authorityKey = null; void check(); }
    });
    window.addEventListener("pointerdown", activity, true);
    window.addEventListener("keydown", activity, true);
    window.addEventListener("wheel", activity, { capture: true, passive: true });
    document.addEventListener("visibilitychange", visible);
    // A successful local PIN starts a shared work session; polling thereafter never renews it.
    void check(true);
    const polling = window.setInterval(() => { void check(); }, 2000);
    return () => {
      stopped = true; unsubscribe(); window.clearInterval(polling); window.clearTimeout(deadlineTimer);
      window.removeEventListener("pointerdown", activity, true);
      window.removeEventListener("keydown", activity, true);
      window.removeEventListener("wheel", activity, true);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [enabled, centralSessionHours]);
}
