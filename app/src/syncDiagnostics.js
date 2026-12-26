import { getOperatorConnectionIssue } from "./operatorConnectionHelp.js";

const codes = new Set([
  "CUSTOMER_DATA_REQUEST_SYNC_INVALID", "CUSTOMER_DATA_REQUEST_LOCAL_REVIEW_REQUIRED",
  "SYNC_QUEUE_SCOPE_MISMATCH", "OPERATION_ID_REUSED", "OPERATION_IMMUTABLE_MISMATCH", "INVALID_ENVELOPE", "INVALID_PAYLOAD_HASH", "PAYLOAD_HASH_MISMATCH",
  "INVALID_PAYLOAD", "INVALID_OPERATION_ID", "INVALID_ACTOR_GRANT", "INVALID_TRANSACTION", "INVALID_REVISION", "INVALID_TOMBSTONE", "UNKNOWN_FIELD",
  "STORE_NOT_ALLOWED", "OPERATION_NOT_ALLOWED", "UNSIGNED_SYNTHETIC_ONLY", "TOO_MANY_OPERATIONS", "INVALID_CONTRACT_VERSION", "INVALID_REALM", "INVALID_DEVICE",
  "SYNC_QUEUE_STORAGE_AUTH_FAILED", "SYNC_QUEUE_STORAGE_FAILED", "SYNC_QUEUE_STORAGE_INVALID",
  "NATIVE_PLUGIN_ERROR", "PAIRED_HUB_ERROR", "NATIVE_UNAVAILABLE", "SYNC_ENQUEUE_FAILED", "SYNC_ENQUEUE_RESULT_INVALID", "SYNC_QUEUE_RETRY_FAILED",
  "SYNC_QUEUE_STATUS_FAILED", "SYNC_QUEUE_RESULTS_FAILED", "SYNC_QUEUE_ACKNOWLEDGE_FAILED", "SYNC_PUSH_FAILED", "SYNC_PULL_FAILED", "HUB_PULL_FAILED", "HUB_PUSH_FAILED", "TRANSPORT_REQUIRED",
  "LOCAL_RESUME_FAILED", "LOCAL_AUTH_REQUIRED", "LOGOUT_PENDING", "FORBIDDEN", "OPERATION_IN_PROGRESS", "HUB_UNAVAILABLE", "INVALID_RECEIPTS",
  "EMERGENCY_PROOF_REVIEW_REQUIRED", "EMERGENCY_PROOF_INVALID",
  "SYNC_PREPARE_FAILED", "SYNC_RESULT_COLLECTION_FAILED", "SYNC_QUEUE_ENQUEUE_FAILED", "AUTH_SUPERSEDED", "LOCAL_AUTHORIZATION_REVOKED",
  "DEVICE_SYNC_STATUS_FAILED", "DEVICE_SYNC_REQUEST_FAILED", "DEVICE_SYNC_REQUEST_UNAVAILABLE", "SYNC_REQUEST_PROGRESS_FAILED", "SYNC_REQUEST_NOT_FOUND", "UNKNOWN_COMMAND",
  "INVALID_REQUEST", "DEVICE_NOT_FOUND", "DEVICE_SESSION_MISMATCH", "LOCAL_NETWORK_PERMISSION_REQUIRED",
  "STORE_WIFI_PERMISSION_REQUIRED", "STORE_WIFI_PERMISSION_DENIED", "STORE_WIFI_PERMISSION_PERMANENTLY_DENIED", "STORE_WIFI_RUNTIME_PERMISSION_MISSING", "STORE_WIFI_PLATFORM_RESTRICTED",
  "AUTH_REQUIRED", "ONLINE_AUTH_REQUIRED", "AUTH_GRANT_EXPIRED", "INVALID_AUTH_GRANT", "SYNC_SESSION_REQUIRED", "AUTH_SESSION_SUPERSEDED",
  "SYNC_QUEUE_RESULT_INVALID", "SYNC_QUEUE_FAILED", "SYNC_QUEUE_ACK_FAILED", "SYNC_QUEUE_CAPACITY_REACHED", "SYNC_FAILED", "INVALID_ACK",
  "HUB_UNREACHABLE", "RECONNECT_FAILED", "LOCAL_NETWORK_BLOCKED", "HUB_NETWORK_UNAVAILABLE", "STORE_NETWORK_UNAVAILABLE",
  "WIFI_DISABLED", "WIFI_REQUIRED", "INTERNET_PRESERVATION_REQUIRED", "STORE_WIFI_REJECTED", "STORE_WIFI_TIMEOUT",
  "STORE_WIFI_POLICY_CLEANUP_PENDING", "STORE_WIFI_SUGGESTION_CLEANUP_FAILED", "UNPAIR_CONFIRMATION_PENDING",
  "FINGERPRINT_MISMATCH", "SIGNATURE_INVALID", "REALM_MISMATCH", "DEVICE_SECURITY_FAILED", "PROFILE_INCOMPLETE",
  "DEVICE_REVOKED", "LOCAL_CREDENTIAL_REVOKED", "LOCAL_AUTH_REVOKED", "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED",
  "REQUEST_EXPIRED", "REQUEST_NOT_YET_VALID", "CLOCK_SKEW", "INVALID_OFFLINE_AUTHORIZATION", "ROLE_NOT_ALLOWED",
]);
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
export function safeSyncDiagnosticCode(raw) {
  const code = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  return codes.has(code) ? code : raw ? "UNCLASSIFIED" : "NONE";
}
const stages = new Set(["authorization", "transport", "result", "prepare", "receipt", "resultCollection", "receiptAck", "enqueue", "retry", "push", "pull", "ack", "status", "requestProgress"]);
export function safeSyncStage(stage) { return stages.has(stage) ? stage : "unknown"; }
const cycleStates = new Set(["success", "partial_success", "failed", "blocked"]);
const stepStates = new Set(["success", "failed", "skipped"]);
export function createSyncDiagnostics({ error, activity = {}, status = {}, summary = {}, version = "" } = {}) {
  const raw = error?.code ?? activity.errorCode ?? status.connectionError?.code;
  const code = safeSyncDiagnosticCode(raw);
  const result = activity.running ? {} : activity.result ?? {};
  const attemptReachable = typeof result.hubReachable === "boolean" ? result.hubReachable : null;
  const report = {
    report: "BC-SYNC-2",
    version: /^\d+\.\d+\.\d+$/.test(version) ? version : "unknown",
    platform: ["android", "windows", "browser"].includes(status.platform) ? status.platform : "unknown",
    problem: raw ? getOperatorConnectionIssue({ code }, { platform: status.platform, cleanupKind: status.cleanupKind })?.number ?? "199" : "none",
    code,
    stage: safeSyncStage(error?.stage ?? result.errorStage ?? activity.stage),
    cycleStatus: cycleStates.has(result.cycleStatus) ? result.cycleStatus : "unknown",
    registered: status.paired === true,
    localWorkReady: status.localAuthenticated === true,
    transferAuthorized: status.authenticated === true,
    pcReachable: attemptReachable,
    lastKnownPcReachable: status.networkConnected === true,
    pcReachabilityBasis: attemptReachable === null ? "not_verified_this_attempt" : "this_attempt",
    logoutPending: status.logoutPending === true,
    unpairPending: status.unpairConfirmationPending === true,
    cleanupPending: status.networkCleanupPending === true,
    legacyCleanupPending: status.policySuggestionCleanupPending === true,
    pending: count(summary.pendingCount), failed: count(summary.failedCount), rejected: count(summary.rejectedCount), conflicts: count(summary.conflictCount),
    acknowledged: count(result.acknowledgedCount), received: count(result.appliedPullCount),
    stages: Object.fromEntries(["prepare", "resultCollection", "enqueue", "retry", "pull", "receiptAck", "requestProgress"]
      .filter(stage => result.stageResults?.[stage])
      .map(stage => {
        const step = result.stageResults[stage];
        return [stage, { status: stepStates.has(step.status) ? step.status : "unknown", code: safeSyncDiagnosticCode(step.errorCode),
          attempted: count(step.attemptedCount), succeeded: count(step.succeededCount), preserved: count(step.preservedCount) }];
      })),
    failures: Array.isArray(result.errors) ? result.errors.slice(0, 8).map(item => ({ stage: safeSyncStage(item?.stage), code: safeSyncDiagnosticCode(item?.errorCode) })) : [],
  };
  return JSON.stringify(report, null, 2);
}
