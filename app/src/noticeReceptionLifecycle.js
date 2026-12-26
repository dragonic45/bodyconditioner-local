// Background receipt is a stored-copy fact, never a person's read or consent.
// This controller owns only the current session's cursor and small UI summary.
export function createNoticeReceptionLifecycle({ receive, onChange, visible = () => true, online = () => true,
  schedule = (fn, delay) => setTimeout(fn, delay), cancel = id => clearTimeout(id), interval = 30000, pageDelay = 250,
  now = () => Date.now() }) {
  let stopped = false, running = false, timer = null, cursor = null;
  let nextWakeAt = 0, wasOnline = online();
  let view = { state: "checking", storedCount: null, pendingCount: null, checkedAt: null, cycleComplete: false };
  const emit = next => { if (!stopped) { view = next; onChange({ ...view }); } };
  const assertCurrent = () => { if (stopped) throw Object.assign(new Error("Notice reception stopped"), { code: "HQ_NOTICE_RECEPTION_STOPPED" }); };
  const plan = delay => { if (!stopped) { if (timer !== null) cancel(timer); timer = schedule(() => { timer = null; void run(); }, delay); } };
  async function run() {
    if (stopped || running) return;
    if (timer !== null) { cancel(timer); timer = null; }
    if (!visible()) { plan(interval); return; }
    if (!online()) { emit({ ...view, state: "unconfirmed" }); plan(interval); return; }
    running = true; emit({ ...view, state: "checking" });
    let delay = interval;
    try {
      const result = await receive({ cursor, assertCurrent }); assertCurrent();
      if (result?.available !== true) {
        cursor = null;
        emit({ state: "unconfirmed", storedCount: null, pendingCount: null, checkedAt: null, cycleComplete: false });
      } else {
        if (!Number.isSafeInteger(result.storedCount) || result.storedCount < 0 || !Number.isSafeInteger(result.pendingCount) || result.pendingCount < 0
          || !Number.isFinite(Date.parse(result.checkedAt)) || !(result.cursor === null || result.cursor && typeof result.cursor === "object")) throw new Error("Invalid notice summary");
        cursor = result.cursor;
        emit({ state: "ready", storedCount: result.storedCount, pendingCount: result.pendingCount, checkedAt: result.checkedAt, cycleComplete: cursor === null });
        if (cursor !== null) delay = pageDelay;
      }
    } catch (error) {
      // A failed page retains its exact cursor. A new authority cannot use it:
      // the store adapter binds it to account/destination/version and local PC.
      if (error?.code === "HQ_BUSINESS_SCOPE_CHANGED" || error?.code === "HQ_FORBIDDEN" || /^HQ_(AUTH|SESSION)(_|$)/.test(error?.code ?? "")) {
        cursor = null; emit({ state: "unconfirmed", storedCount: null, pendingCount: null, checkedAt: null, cycleComplete: false });
      } else emit({ ...view, state: "unconfirmed" });
    } finally { running = false; nextWakeAt = now() + delay; plan(delay); }
  }
  emit(view);
  return { trigger: run,
    // Focus/visibility events may occur in bursts. Keep the planned poll and
    // cursor instead of restarting a complete network scan on every event.
    // Returning online still retries promptly; explicit trigger stays available.
    wake() {
      const connected = online(), reconnected = connected && !wasOnline; wasOnline = connected;
      if (connected && !reconnected && now() < nextWakeAt) return Promise.resolve();
      return run();
    },
    stop() { stopped = true; cursor = null; if (timer !== null) cancel(timer); timer = null; } };
}
