import { benefitBindingFromStatus } from "./benefitNativeClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { invokePairedBusinessExchange } from "./pairedHubClient.js";
import { isNoticeReceptionRequest } from "../domain/noticeRequestScheduling.js";

// Share a lane across screen/automation wrappers, before the native response
// deadline starts. A new login must not create a second lane for the same PC.
const pcLanes = new Map();
const localActions = new Set(["status", "connection.inspect", "connection.apply", "connection.status",
  "connection.prepared.status", "connection.prepared.apply", "employee.access.files", "staff.payStatement.files", "documents.offlineScope",
  "saju.trial.status", "saju.trial.generate", "saju.trial.get"]);
const changesAccount = action => ["directory.login", "directory.logout", "connection.prepared.login"].includes(action);
const sessionChanged = () => Object.assign(new Error("본사 계정이 바뀌었습니다. 다시 확인해주세요."), { code: "HQ_DIRECTORY_SESSION_CHANGED" });
const backgroundDeferred = () => Object.assign(new Error("직접 요청한 업무를 먼저 확인합니다."), { code: "HQ_BACKGROUND_DEFERRED" });
const mayDefer = request => request.action === "directory.connection.status" || request.action === "directory.business"
  && ["closes.list", "reports.list", "employeeData.dailyCopies.proof", "employeeData.monthlyCopies.proof"].includes(request.request?.action);
const laneKey = binding => JSON.stringify([binding.realmId, binding.storeId, binding.deviceId]);
const shareableStatus = request => request?.action === "directory.connection.status"
  && (Object.keys(request).sort().join() === "action,storeId"
    || Object.keys(request).sort().join() === "action,includeStores,storeId" && request.includeStores === true)
  && typeof request.storeId === "string";

function releaseLane(key, lane) {
  if (!lane.running && !lane.noticeRunning && !lane.immediate && !lane.foreground.length && !lane.background.length
    && !lane.notices.length && pcLanes.get(key) === lane) pcLanes.delete(key);
}

async function drainLane(key, lane, notices = false) {
  const running = notices ? "noticeRunning" : "running";
  if (lane[running] || lane.immediate) return;
  lane[running] = true;
  try {
    while (!lane.immediate && (notices ? lane.notices.length : lane.foreground.length || lane.background.length)) {
      const task = notices ? lane.notices.shift() : lane.foreground.shift() ?? lane.background.shift();
      try { task.resolve(await task.run()); } catch (error) { task.reject(error); }
    }
  } finally { lane[running] = false; releaseLane(key, lane); }
}

function pendingStatus(key, lane, expected, request, invoke, priority, check, beforeDispatch) {
  let reads = lane.statusReads.get(invoke);
  if (!reads) { reads = new Map(); lane.statusReads.set(invoke, reads); }
  const identity = JSON.stringify([expected, lane.epoch, request.storeId, request.includeStores === true]);
  let entry = reads.get(identity);
  if (!entry) {
    entry = { waiters: [], task: null };
    const forget = () => { if (reads.get(identity) === entry) reads.delete(identity); };
    const finish = (failure, result, failed) => {
      forget();
      for (const waiter of entry.waiters) {
        if (waiter.settled) continue;
        try { waiter.check(); if (failed) throw failure; waiter.resolve(structuredClone(result)); }
        catch (error) { waiter.reject(error); }
        waiter.settled = true;
      }
    };
    entry.task = { priority, resolve() {}, reject(error) { finish(error, undefined, true); }, async run() {
      // One obsolete caller must neither send work nor invalidate another
      // still-current caller with exactly the same PC/account binding.
      let currentWaiters = 0;
      for (const waiter of entry.waiters) {
        try { waiter.check(); waiter.beforeDispatch(); currentWaiters++; }
        catch (error) { waiter.settled = true; waiter.reject(error); }
      }
      if (!currentWaiters) { forget(); return; }
      try { finish(undefined, await invoke({ expected, request, ...(entry.task.priority === "notices" ? { scheduling: "notices" } : {}) }), false); }
      catch (error) { finish(error, undefined, true); }
    } };
    reads.set(identity, entry);
    lane[priority].push(entry.task);
  } else if (priority === "foreground") {
    for (const queue of [lane.background, lane.notices]) {
      const index = queue.indexOf(entry.task);
      if (index !== -1) { queue.splice(index, 1); entry.task.priority = "foreground"; lane.foreground.push(entry.task); }
    }
  }
  return new Promise((resolve, reject) => {
    entry.waiters.push({ check, beforeDispatch, resolve, reject, settled: false });
    void drainLane(key, lane, priority === "notices");
  });
}

export function createBusinessNativeExchange(getStatus, { priority = "foreground", assertCurrent, shouldDefer,
  invoke = invokePairedBusinessExchange } = {}) {
  if (typeof getStatus !== "function" || typeof invoke !== "function" || !["foreground", "background", "notices"].includes(priority)) throw new TypeError("HQ_NATIVE_TRANSPORT_REQUIRED");
  return async request => {
    assertCurrent?.();
    const status = getStatus(), expected = benefitBindingFromStatus(status), captured = structuredClone(request);
    const current = () => { assertCurrent?.(); requireBenefitBinding(expected, benefitBindingFromStatus(getStatus())); };
    const run = async () => {
      current(); const result = await invoke({ expected, request: captured,
        ...(status.platform === "windows" && priority === "notices" && isNoticeReceptionRequest(captured) ? { scheduling: "notices" } : {}) });
      const after = getStatus(), transition = result?.localSessionAfterApply;
      // The native authority transaction can end its own local grant. Accept
      // only that exact receipt and one native-attested generation transition;
      // a later logout/login, another PC, or an ordinary reply still fails.
      const ownRevocation = captured.action === "directory.authority.apply" && result?.applied === true && result.loginRequired === true
        && result.operationId === captured.operationId && result.previewHash === captured.expectedPreviewHash
        && transition?.beforeGeneration === expected.generation && transition?.afterGeneration === expected.generation + 1
        && after?.nativeAvailable === true && after.paired === true && !after.statusError && !after.logoutPending
        && !after.unpairConfirmationPending && !after.networkCleanupPending && !after.directoryVerificationPending
        && after.localAuthenticated !== true && after.authenticated !== true
        && after.realmId === expected.realmId && after.storeId === expected.storeId && after.deviceId === expected.deviceId
        && after.benefitSessionGeneration === transition.afterGeneration;
      if (!ownRevocation) current();
      return result;
    };
    // Local custody, managed files and cached paper policy must remain usable
    // while HQ is slow. A live paper refresh still uses the shared server lane.
    // Android retains its existing transport and concurrency behavior.
    const cachedPaper = captured?.action === "customer.paper.policy" && captured.mode === "cached";
    if (status.platform !== "windows" || localActions.has(captured?.action) || captured?.action?.startsWith("close.custody.") || cachedPaper) return run();
    if (priority === "notices" && !isNoticeReceptionRequest(captured)) throw new TypeError("HQ_NOTICE_SCHEDULING_INVALID");
    const key = laneKey(expected);
    let lane = pcLanes.get(key);
    if (!lane) { lane = { epoch: 0, running: false, noticeRunning: false, immediate: 0, foreground: [], background: [], notices: [], statusReads: new WeakMap() }; pcLanes.set(key, lane); }
    if (changesAccount(captured.action)) lane.epoch += 1;
    const epoch = lane.epoch;
    const check = () => { if (lane.epoch !== epoch) throw sessionChanged(); current(); };
    const beforeDispatch = () => {
      if (priority === "background" && mayDefer(captured) && shouldDefer?.()) throw backgroundDeferred();
      if (priority === "notices" && shouldDefer?.()) throw backgroundDeferred();
    };
    const guarded = async () => {
      if (lane.epoch !== epoch) throw sessionChanged();
      beforeDispatch();
      const result = await run();
      if (lane.epoch !== epoch) throw sessionChanged();
      return result;
    };
    // Forget central access immediately; never wait behind a slow request.
    // Already-sent work is not cancelled or replayed. Stale replies are refused.
    if (captured.action === "directory.logout") {
      lane.immediate += 1;
      try { return await guarded(); }
      finally { lane.immediate -= 1; void drainLane(key, lane); void drainLane(key, lane, true); releaseLane(key, lane); }
    }
    // Only identical, unfinished status reads share an invocation. Completed
    // results (including errors) are never cached; writes are never combined.
    if (shareableStatus(captured)) return pendingStatus(key, lane, expected, captured, invoke, priority, check, beforeDispatch);
    return new Promise((resolve, reject) => {
      lane[priority].push({ run: guarded, resolve, reject }); void drainLane(key, lane, priority === "notices");
    });
  };
}
