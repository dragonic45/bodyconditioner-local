import { safeSyncDiagnosticCode } from "../syncDiagnostics.js";

export const SUPPORT_DIAGNOSTICS_SCHEMA = "BC-SUPPORT-DIAGNOSTICS-1";
const keys = ["schema", "version", "platform", "errorCode", "hubReachable", "headquartersReachable"];
const versionValid = value => value === "unknown" || typeof value === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/u.test(value);
const platforms = new Set(["windows", "android", "browser", "unknown"]);
const reachabilityValid = value => value === null || typeof value === "boolean";
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, fields) => plain(value) && Object.keys(value).sort().join() === [...fields].sort().join();
const safeCode = value => typeof value === "string"
  && (["NONE", "UNCLASSIFIED"].includes(value) || safeSyncDiagnosticCode(value) === value);
const cycleStates = new Set(["success", "partial_success", "failed", "blocked"]);
const stageNames = ["prepare", "resultCollection", "enqueue", "retry", "pull", "receiptAck", "requestProgress"];
const stepStates = new Set(["success", "failed", "skipped"]);
const countValid = value => value === null || Number.isSafeInteger(value) && value >= 0;
const measuredCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const attemptValid = value => exact(value, ["state", "stages"])
  && (cycleStates.has(value.state) || value.state === "running") && Array.isArray(value.stages)
  && value.stages.length <= stageNames.length && (value.state !== "running" || value.stages.length === 0)
  && value.stages.every(step => exact(step, ["stage", "status", "errorCode", "attempted", "succeeded", "preserved"])
    && stageNames.includes(step.stage) && stepStates.has(step.status) && safeCode(step.errorCode)
    && [step.attempted, step.succeeded, step.preserved].every(countValid))
  && new Set(value.stages.map(step => step.stage)).size === value.stages.length;

// Read only a completed, already-observed sync attempt. Running work never
// inherits a previous success. Counts that were not measured remain unknown.
function lastSyncAttempt(activity) {
  if (!plain(activity)) return null;
  if (activity.running === true) return { state: "running", stages: [] };
  const result = activity.result;
  if (activity.running !== false || !plain(result) || !cycleStates.has(result.cycleStatus)) return null;
  return { state: result.cycleStatus, stages: stageNames.flatMap(stage => {
    const step = result.stageResults?.[stage];
    if (!plain(step) || !stepStates.has(step.status)) return [];
    return [{ stage, status: step.status, errorCode: safeSyncDiagnosticCode(step.errorCode),
      attempted: measuredCount(step.attemptedCount), succeeded: measuredCount(step.succeededCount), preserved: measuredCount(step.preservedCount) }];
  }) };
}

// A fixed allowlist, never an arbitrary error, log, URL, account or device ID.
export function validateSupportDiagnostics(value) {
  if (value === null) return value;
  if (!value || typeof value !== "object" || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    || !exact(value, [...keys, ...(Object.hasOwn(value, "syncAttempt") ? ["syncAttempt"] : [])]) || value.schema !== SUPPORT_DIAGNOSTICS_SCHEMA
    || !versionValid(value.version) || !platforms.has(value.platform)
    || typeof value.errorCode !== "string"
    || !["NONE", "UNCLASSIFIED"].includes(value.errorCode) && safeSyncDiagnosticCode(value.errorCode) !== value.errorCode
    || !reachabilityValid(value.hubReachable) || !reachabilityValid(value.headquartersReachable)
    || Object.hasOwn(value, "syncAttempt") && !attemptValid(value.syncAttempt)) {
    throw Object.assign(new Error("HQ_SUPPORT_DIAGNOSTICS_INVALID"), { code: "HQ_SUPPORT_DIAGNOSTICS_INVALID" });
  }
  return value;
}

export function createSupportDiagnostics({ version, platform, errorCode, hubReachable, headquartersReachable, syncActivity } = {}) {
  const syncAttempt = lastSyncAttempt(syncActivity);
  return validateSupportDiagnostics({
    schema: SUPPORT_DIAGNOSTICS_SCHEMA,
    version: versionValid(version) ? version : "unknown",
    platform: platforms.has(platform) ? platform : "unknown",
    errorCode: safeSyncDiagnosticCode(errorCode),
    hubReachable: typeof hubReachable === "boolean" ? hubReachable : null,
    headquartersReachable: typeof headquartersReachable === "boolean" ? headquartersReachable : null,
    ...(syncAttempt ? { syncAttempt } : {}),
  });
}
