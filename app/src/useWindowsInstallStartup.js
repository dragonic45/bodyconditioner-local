import { useEffect, useRef } from "react";

const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const requestIdValid = value => /^startup_[a-f0-9]{32}$/u.test(value ?? "");

// Observe the normal startup; never log in, open a database, or perform repairs.
// Native owns the installation attempt and verifies this limited observation.
export function createWindowsInstallStartupObserver({ invoke, current,
  schedule = setTimeout, cancel = clearTimeout, now = () => performance.now() }) {
  let stopped = false, started = false, timer, deadline, attempts = 0;
  const live = () => !stopped && now() < deadline;
  const stop = () => { stopped = true; if (timer !== undefined) cancel(timer); timer = undefined; };
  const retry = () => {
    if (!live() || attempts >= 60) { stop(); return; }
    timer = schedule(() => { timer = undefined; return step(); }, Math.min(2000, deadline - now()));
  };
  async function step() {
    if (!live()) { stop(); return; }
    attempts++;
    let probe;
    try { probe = await invoke("windows_install_startup_probe"); }
    catch { stop(); return; }
    if (!live()) { stop(); return; }
    if (exact(probe, ["active"]) && probe.active === false) { stop(); return; }
    if (!exact(probe, ["active", "requestId"]) || probe.active !== true || !requestIdValid(probe.requestId)) { stop(); return; }
    let observed;
    try {
      const view = current();
      if (view?.ready !== true || view.error || view.recoveryBlocked === true) { retry(); return; }
      observed = view.observeClinicDatabaseVersion?.();
    } catch { retry(); return; }
    if (!Number.isSafeInteger(observed) || observed < 1) { retry(); return; }
    try {
      const result = await invoke("windows_install_startup_respond", {
        payload: { requestId: probe.requestId, clinicDatabaseVersion: observed },
      });
      if (!live()) { stop(); return; }
      if (!exact(result, ["state"]) || !["reported", "pending", "inactive"].includes(result.state)) { stop(); return; }
      if (result.state === "pending") retry();
      else stop(); // "reported" does not establish application-wide success.
    } catch { retry(); }
  }
  return {
    start() { if (started || stopped) return Promise.resolve(); started = true; deadline = now() + 120000; return step(); },
    dispose: stop,
  };
}

export function useWindowsInstallStartup({ enabled, ready, error, recoveryBlocked, observeClinicDatabaseVersion }) {
  const current = useRef(null);
  current.current = { ready, error, recoveryBlocked, observeClinicDatabaseVersion };
  useEffect(() => {
    if (!enabled) return;
    let disposed = false, observer;
    void import("@tauri-apps/api/core").then(({ invoke }) => {
      if (disposed) return;
      observer = createWindowsInstallStartupObserver({ invoke, current: () => current.current });
      return observer.start();
    }).catch(() => { /* A missing native observation cannot establish success. */ });
    return () => { disposed = true; observer?.dispose(); };
  }, [enabled]);
}
