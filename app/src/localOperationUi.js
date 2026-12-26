// Presentation only. Native local PIN and server upload authorization remain
// the authority; a cached employee name never grants access.
export { isLocalOperationMode } from "./pairedSessionLifecycle.js";

// Readiness is informational; only native PIN verification grants access.
export function getLocalCredentialState(staff) {
  if (staff?.localCredentialAvailable === true) return "ready";
  return staff?.localCredentialState === "refresh_required" ? "refresh_required" : "first_use";
}

export function getMobilePinPreparation(status, staff, { refreshRequested = false } = {}) {
  const mobile = status?.platform === "android" && status?.paired === true;
  if (!mobile || !staff) return { required: false, refresh: false, mode: "online" };
  const ready = canOfferLocalLogin(status, staff);
  const refresh = getLocalCredentialState(staff) === "refresh_required" || (ready && refreshRequested);
  return { required: !ready || refresh, refresh, mode: ready && !refresh ? "local" : "online" };
}

export function canOfferLocalLogin(status, staff) {
  return status?.nativeAvailable === true
    && status?.platform === "android"
    && status?.paired === true
    && !status.customerOnly && !status.customerHandoffActive && !status.logoutPending
    && !staff?.deletedAt && (!staff?.employmentState || staff.employmentState === "active")
    && status?.unpairConfirmationPending !== true
    && status?.networkCleanupPending !== true
    && staff?.localCredentialAvailable === true;
}

// A connected Wi-Fi radio alone does not establish that the store PC is reachable.
export function needsOfflineStaffCharts(status, presence) {
  return status?.nativeAvailable === true && status.platform === "android" && status.paired === true
    && (status.customerOnly || status.customerHandoffActive || presence?.mode === "local"
      || presence?.protected || status.authMode === "local" || !status.authenticated
      || !status.networkConnected || !!status.statusError || !!status.connectionError);
}
