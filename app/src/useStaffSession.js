import { useCallback, useEffect, useRef, useState } from "react";

export const STAFF_SESSION_LOCK_REASONS = Object.freeze({
  STARTUP: "startup",
  MANUAL: "manual",
  IDLE: "idle",
  BACKGROUND: "background",
});

export function normalizeIdleLockMinutes(value, fallback = 10) {
  const minutes = Number(value);
  if (!Number.isFinite(minutes)) return fallback;
  return Math.min(30, Math.max(5, Math.round(minutes)));
}

export function idleLockDelayMs(value) {
  return normalizeIdleLockMinutes(value) * 60 * 1000;
}

export function useStaffSession({ idleLockMinutes = 10, externalIdleLock = false } = {}) {
  const [actor, setActor] = useState(null);
  const [lastActor, setLastActor] = useState(null);
  const [lockReason, setLockReason] = useState(STAFF_SESSION_LOCK_REASONS.STARTUP);
  const [sessionGeneration, setSessionGeneration] = useState(0);
  const timerRef = useRef(null);
  const lastActivityAtRef = useRef(Date.now());

  const clearIdleTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const lock = useCallback((reason = STAFF_SESSION_LOCK_REASONS.MANUAL) => {
    clearIdleTimer();
    setSessionGeneration((value) => value + 1);
    setActor((current) => {
      if (current) setLastActor(current);
      return null;
    });
    setLockReason(reason);
  }, [clearIdleTimer]);

  const unlock = useCallback((nextActor) => {
    if (!nextActor?.id) return false;
    setSessionGeneration((value) => value + 1);
    lastActivityAtRef.current = Date.now();
    setActor(nextActor);
    setLastActor(nextActor);
    setLockReason(null);
    return true;
  }, []);

  useEffect(() => {
    if (!actor || externalIdleLock) {
      clearIdleTimer();
      return undefined;
    }

    const centralDeadline = Date.parse(actor.centralSessionExpiresAt);
    if (Number.isFinite(centralDeadline)) {
      // A mobile central login has an absolute lifetime. Activity cannot extend
      // it; native code independently enforces the same boundary for writes.
      const checkDeadline = () => {
        clearIdleTimer();
        const remaining = centralDeadline - Date.now();
        if (remaining <= 0) lock(STAFF_SESSION_LOCK_REASONS.IDLE);
        else timerRef.current = window.setTimeout(checkDeadline, remaining);
      };
      const visible = () => { if (document.visibilityState === 'visible') checkDeadline(); };
      document.addEventListener('visibilitychange', visible);
      checkDeadline();
      return () => { clearIdleTimer(); document.removeEventListener('visibilitychange', visible); };
    }

    const armIdleTimer = ({ recordActivity = false } = {}) => {
      if (recordActivity) lastActivityAtRef.current = Date.now();
      clearIdleTimer();
      const delay = idleLockDelayMs(idleLockMinutes);
      const remaining = Math.max(0, delay - (Date.now() - lastActivityAtRef.current));
      if (remaining === 0) {
        lock(STAFF_SESSION_LOCK_REASONS.IDLE);
        return;
      }
      timerRef.current = window.setTimeout(
        () => lock(STAFF_SESSION_LOCK_REASONS.IDLE),
        remaining,
      );
    };
    const recordActivity = () => armIdleTimer({ recordActivity: true });
    const handleVisibility = () => {
      if (document.visibilityState === "visible") armIdleTimer();
    };

    const activityEvents = ["pointerdown", "keydown", "touchstart"];
    activityEvents.forEach((eventName) => window.addEventListener(eventName, recordActivity, true));
    document.addEventListener("visibilitychange", handleVisibility);
    armIdleTimer({ recordActivity: true });

    return () => {
      activityEvents.forEach((eventName) => window.removeEventListener(eventName, recordActivity, true));
      document.removeEventListener("visibilitychange", handleVisibility);
      clearIdleTimer();
    };
  }, [actor, clearIdleTimer, idleLockMinutes, lock, externalIdleLock]);

  return {
    actor,
    lastActor,
    locked: !actor,
    lockReason,
    sessionGeneration,
    lock,
    unlock,
  };
}
