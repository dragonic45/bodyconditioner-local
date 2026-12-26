// Serialize this PC's central login with screen/notice directory requests.
// Local PIN, charts and offline notice copies never enter this lane.
export function createCentralLoginLane() {
  const logins = [], requests = [], backgroundRequests = [], shared = new Map();
  let running = false, foregroundCount = 0;
  async function drain() {
    if (running) return;
    running = true;
    try {
      while (logins.length || requests.length || backgroundRequests.length) {
        // Login stays first; repeated screen reads cannot starve a PC receipt.
        // Started work is still never interrupted or replayed.
        const task = logins.shift() ?? (backgroundRequests.length && foregroundCount >= 3
          ? backgroundRequests.shift() : requests.shift() ?? backgroundRequests.shift());
        foregroundCount = task.background ? 0 : Math.min(foregroundCount + 1, 3);
        try { task.resolve(await task.run()); } catch (error) { task.reject(error); }
      }
    } finally { running = false; }
  }
  return async function run(task, { assertCurrent, assertResult = assertCurrent, login = false, background = false, key = null, signal = null } = {}) {
    const assertWaiting = () => {
      if (signal?.aborted) throw Object.assign(new Error("요청 대기가 취소되었습니다. 상태를 다시 확인해주세요."), { code: "AUTH_CANCELLED" });
      assertCurrent();
    };
    assertWaiting();
    let pending = key === null ? null : shared.get(key);
    if (!pending) {
      pending = new Promise((resolve, reject) => {
        (login ? logins : background ? backgroundRequests : requests).push({ resolve, reject, background: background && !login, async run() {
          // Native timeout/disconnect only cancels work not yet started. Once
          // sent, preserve its result and never abort or replay a mutation.
          assertWaiting();
          return task();
        } });
      });
      if (key !== null) shared.set(key, pending);
      void drain();
    }
    try {
      const result = await pending;
      assertResult(result);
      return result;
    } finally {
      if (key !== null && shared.get(key) === pending) shared.delete(key);
    }
  };
}
