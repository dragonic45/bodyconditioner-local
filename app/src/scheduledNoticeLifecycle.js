import { createNoticeReceptionLifecycle } from "./noticeReceptionLifecycle.js";

// Only due local copies reach the view. Receiving a schedule is neither its
// central publication nor a person's read/consent event.
export function dueScheduledNotices(items, now = Date.now()) {
  if (!Array.isArray(items)) return [];
  return items.filter(item => item && ["scheduled", "published"].includes(item.state)
    && typeof item.scheduleId === "string" && Number.isSafeInteger(item.revision) && item.revision > 0
    && typeof item.publishAt === "string" && Number.isFinite(Date.parse(item.publishAt)) && Date.parse(item.publishAt) <= now
    && typeof item.document?.title === "string" && typeof item.document?.body === "string");
}

export function createScheduledNoticeLifecycle({ receive, load, onChange, visible = () => true, online = () => true,
  now = () => Date.now(), schedule = (fn, delay) => setTimeout(fn, delay), cancel = id => clearTimeout(id), interval = 30000 }) {
  let stopped = false, running = false, rerun = false, timer = null, generation = 0;
  let view = { state: "checking", items: [], nextPublishAt: null, reception: null };
  const emit = patch => { if (!stopped) { view = { ...view, ...patch }; onChange({ ...view, items: [...view.items] }); } };
  const assertCurrent = token => {
    if (stopped || token !== generation) throw Object.assign(new Error("Scheduled notice view changed"), { code: "HQ_SCHEDULED_NOTICE_VIEW_CHANGED" });
  };
  const clearTimer = () => { if (timer !== null) cancel(timer); timer = null; };
  const plan = () => {
    if (stopped) return;
    clearTimer();
    const remaining = Date.parse(view.nextPublishAt) - now();
    const delay = Number.isFinite(remaining) && remaining > 0 ? Math.min(interval, remaining) : interval;
    timer = schedule(() => { timer = null; void refreshLocal(); }, Math.max(1, delay));
  };
  async function runLocal() {
    running = true;
    try {
      do {
        rerun = false;
        const token = generation;
        if (!visible()) break;
        try {
          // Local time checking deliberately has no online guard.
          const result = await load({ assertCurrent: () => assertCurrent(token) });
          assertCurrent(token);
          if (result?.available !== true) emit({ state: "unconfirmed", items: [], nextPublishAt: null });
          else if (!Array.isArray(result.items) || result.nextPublishAt !== null && !Number.isFinite(Date.parse(result.nextPublishAt)))
            throw new Error("Invalid local schedule summary");
          else emit({ state: "ready", items: dueScheduledNotices(result.items, now()), nextPublishAt: result.nextPublishAt });
        } catch {
          // A queued reload supersedes its predecessor even in one account.
          // Cancellation/permission failures never keep an old open body.
          if (!stopped && token === generation) emit({ state: "unconfirmed", items: [], nextPublishAt: null });
        }
      } while (!stopped && rerun);
    } finally { running = false; plan(); }
  }
  function refreshLocal() {
    if (stopped) return Promise.resolve();
    generation++; clearTimer();
    if (running) { rerun = true; return Promise.resolve(); }
    return runLocal();
  }
  const receiver = createNoticeReceptionLifecycle({ receive, visible, online, schedule, cancel, interval, now,
    onChange: reception => {
      emit({ reception });
      // A completed page may have cancelled or replaced a stored schedule.
      if (reception.state !== "checking") void refreshLocal();
    } });
  return {
    trigger() { return Promise.all([refreshLocal(), receiver.trigger()]); },
    wake() { return Promise.all([refreshLocal(), receiver.wake()]); },
    refreshLocal,
    stop() { stopped = true; generation++; rerun = false; receiver.stop(); clearTimer(); },
  };
}
