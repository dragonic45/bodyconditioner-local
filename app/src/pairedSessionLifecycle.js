export function createPairedSessionCoordinator() {
  let generation = 0;
  let logoutInFlight = null;
  let logoutReason = null;

  return Object.freeze({
    begin() {
      generation += 1;
      return generation;
    },
    currentGeneration() {
      return generation;
    },
    isCurrent(candidate) {
      return candidate === generation;
    },
    currentLogout() {
      return logoutInFlight;
    },
    currentLogoutReason() {
      return logoutReason;
    },
    trackLogout(operation, { reason = null } = {}) {
      logoutInFlight = operation;
      logoutReason = reason;
      void operation.finally(() => {
        if (logoutInFlight === operation) {
          logoutInFlight = null;
          logoutReason = null;
        }
      }).catch(() => {
        // The caller owns the original rejection. This branch only settles the cleanup chain.
      });
      return operation;
    },
    async waitForLogout() {
      const operation = logoutInFlight;
      if (!operation) return;
      try {
        await operation;
      } catch {
        // A deliberate PIN login may recover after a failed durable logout attempt.
      }
    },
  });
}

export function applyLocalLogoutBoundary(status, pending) {
  if (!pending) return status;
  return {
    ...status,
    authenticated: false,
    localAuthenticated: false,
    actorId: null,
    actorRole: null,
    actorDisplayName: null,
    authorizationSource: null,
    masterStoreContext: null,
    masterIdentity: null,
    localActorId: null,
    localActorRole: null,
    localAuthorizationId: null,
    authMode: "none",
    reauthRequired: true,
    logoutPending: true,
  };
}

export function decideStartupLogoutBoundary(status, localPending) {
  if (!localPending) return { action: "none", status };
  const reason = localPending === "idle_lock" ? "idle_lock" : "explicit_logout";
  const trustedNativeStatus = status?.nativeAvailable === true && !status?.statusError;
  if (!trustedNativeStatus) {
    return { action: "hold", reason, status: applyLocalLogoutBoundary(status, true) };
  }
  if (reason === "explicit_logout" || status.authenticated === true || status.localAuthenticated === true || status.logoutPending === true) {
    return { action: "retry_logout", reason, status: applyLocalLogoutBoundary(status, true) };
  }
  return { action: "clear_local", reason, status };
}

function pendingLogoutRecoveryError(code, message, statusError = null) {
  return Object.assign(new Error(message), { code, statusError });
}

function isTrustedWindowsLogoutStatus(current, status) {
  if (status?.nativeAvailable !== true || status?.platform !== "windows" || status?.statusError
    || status?.paired !== true || !status.realmId || !status.deviceId
    || status.authenticated === true || status.localAuthenticated === true || status.logoutPending === true
    || status.unpairConfirmationPending === true || status.networkCleanupPending === true) return false;
  if (current?.realmId && current?.deviceId && !isSamePairedProfile(current, status)) return false;
  return true;
}

// Windows may start while its bundled helper is unavailable. A durable logout
// marker must remain fail-closed, but it must also be retryable when the helper
// returns. The logout response is deliberately ignored: only a subsequent,
// complete status read can confirm the boundary before the login roster reloads.
export async function recoverDurableWindowsLogout({
  current,
  reason = "explicit_logout",
  logout,
  getStatus,
  commitStatus = async () => {},
  clearLocalPending = async () => {},
  refreshStaffDirectory = async () => [],
  isCurrent = () => true,
}) {
  const boundary = applyLocalLogoutBoundary(current, true);
  if (current?.platform !== "windows" || current?.nativeAvailable !== true
    || current?.unpairConfirmationPending === true || current?.networkCleanupPending === true) {
    return { recovered: false, blocked: true, status: boundary, staffMembers: [] };
  }

  const assertCurrent = () => {
    if (!isCurrent()) {
      throw pendingLogoutRecoveryError(
        "RECOVERY_SUPERSEDED",
        "다른 기기 수명주기 작업이 먼저 시작되어 로그아웃 복구를 중단했습니다.",
      );
    }
  };

  let locked;
  try {
    assertCurrent();
    await logout({ reason });
    assertCurrent();
    const verified = await getStatus();
    assertCurrent();
    if (!isTrustedWindowsLogoutStatus(current, verified)) {
      throw pendingLogoutRecoveryError(
        "LOGOUT_CONFIRMATION_PENDING",
        "PC 로그아웃 상태를 아직 신뢰할 수 있게 확인하지 못했습니다.",
        verified?.statusError ?? null,
      );
    }
    locked = {
      ...clearPairedStaffAuthorization({ ...current, ...verified }),
      statusError: null,
      connectionError: null,
      logoutPending: false,
      logoutError: null,
      reauthRequired: true,
      restoreStaffSession: false,
    };
    await commitStatus(locked);
  } catch (error) {
    const failed = {
      ...boundary,
      statusError: error?.statusError ?? boundary.statusError,
      logoutError: error,
      restoreStaffSession: false,
    };
    if (isCurrent()) await commitStatus(failed);
    throw error;
  }
  assertCurrent();
  await clearLocalPending(reason);
  assertCurrent();
  const staffMembers = await refreshStaffDirectory();
  assertCurrent();
  return { recovered: true, blocked: false, status: locked, staffMembers };
}

// An old Android client could carry an actor borrowed from the paired PC.
// That identity is never evidence of the person holding the phone or tablet.
function hasOwnDeviceSession(status) {
  return status?.platform !== 'android' || !status.pcCurrentSessionRevision;
}

export function isPairedSessionAuthorized(status) {
  return hasOwnDeviceSession(status)
    && status?.paired === true
    && status?.authenticated === true
    && status?.customerHandoffActive !== true
    && status?.identityRecoveryInProgress !== true
    && status?.authorityStoragePending !== true
    && status?.logoutPending !== true
    && status?.unpairConfirmationPending !== true
    && status?.networkCleanupPending !== true;
}

function hasSafePairedBoundary(status) {
  return hasOwnDeviceSession(status)
    && status?.nativeAvailable === true
    && status?.paired === true
    && status?.customerHandoffActive !== true
    && status?.identityRecoveryInProgress !== true
    && status?.logoutPending !== true
    && status?.unpairConfirmationPending !== true
    && status?.networkCleanupPending !== true;
}

function validStaffRole(role) {
  return ["therapist", "director", "hq"].includes(String(role ?? ""));
}

export function isPairedWorkspaceAuthorized(status) {
  if (!hasSafePairedBoundary(status)) return false;
  const online = status.authenticated === true
    && Boolean(status.actorId && validStaffRole(status.actorRole) && status.attributionAuthGrantId);
  const local = status.localAuthenticated === true
    && Boolean(status.localActorId && validStaffRole(status.localActorRole)
      && /^offline_author_[A-Za-z0-9._:-]+$/.test(String(status.localAuthorizationId ?? "")));
  return online || local;
}

// Native owns request-grant refresh. A locally authenticated session may ask
// native to resume, but JS never receives or reuses the resume secret.
export function isPairedSyncRequestAuthorized(status) {
  return status?.authorityStoragePending !== true && isPairedWorkspaceAuthorized(status);
}

export function isLocalOperationMode(status) {
  return status?.localAuthenticated === true
    && (status?.authMode === "local" || status?.authenticated !== true || status?.networkConnected !== true);
}

export function getLocalCanonicalAvailability(status, { deviceId = status?.deviceId, allowWhileConnected = false } = {}) {
  if (status?.nativeAvailable !== true || status?.platform !== "android") {
    return { available: false, reason: "android_local_only" };
  }
  if (!allowWhileConnected && !isLocalOperationMode(status)) {
    return { available: false, reason: "online_session" };
  }
  // A Wi-Fi link is not proof that the PC responds. Explicit local work may
  // use the already verified local author without waiting for a failed probe.
  // It must not cross a logout/recovery boundary or change the current author.
  if (!hasSafePairedBoundary(status) || status.authorityStoragePending === true
    || !status.realmId || !status.deviceId || String(deviceId ?? "") !== String(status.deviceId)
    || status.localAuthenticated !== true || !status.localActorId || !validStaffRole(status.localActorRole)
    || (status.authenticated === true && (status.actorId !== status.localActorId
      || status.actorRole !== status.localActorRole || status.attributionAuthGrantId !== status.localAuthorizationId))
    || !/^offline_author_[A-Za-z0-9._:-]+$/.test(String(status.localAuthorizationId ?? ""))) {
    return { available: false, reason: "local_authorization_required" };
  }
  return { available: true, reason: null };
}

// A failed status read is not an authoritative logout. Keep the verified local
// identity and profile until native returns a complete status or a hard
// authorization boundary explicitly clears it.
export function mergePairedStatusRefresh(current, incoming) {
  if (!incoming?.statusError) return { ...incoming,
    ...(current?.identityRecoveryInProgress ? { identityRecoveryInProgress: true } : {}),
    ...(current?.authorityStoragePending ? { authorityStoragePending: true } : {}),
  };
  if (incoming.logoutPending === true) {
    return { ...applyLocalLogoutBoundary(current, true), statusError: incoming.statusError };
  }
  if (isHardPairedAuthorizationFailure(incoming.statusError?.code)) {
    return { ...clearPairedStaffAuthorization(current), statusError: incoming.statusError };
  }
  return { ...current, statusError: incoming.statusError };
}

// Native registration can succeed before IndexedDB preservation completes.
// Once native succeeds, never pretend to restore the old PC on a later failure.
// A concurrent logout may suppress UI publication, but preservation must still
// finish before that logout continues against the newly registered profile.
export async function runPairedIdentityRecovery({ previous, recover, archive, commit, isCurrent = () => true }) {
  let registered = null;
  let archived = false;
  const assertCurrent = () => {
    if (!isCurrent()) throw Object.assign(new Error("직원 상태가 바뀌어 복구 결과를 다시 확인해야 합니다."), { code: "AUTH_SUPERSEDED" });
  };
  try {
    assertCurrent();
    commit({ ...previous, identityRecoveryInProgress: true });
    registered = await recover();
    if (isCurrent()) commit({ ...registered, identityRecoveryInProgress: true, authorityStoragePending: true });
    await archive(registered);
    archived = true;
    assertCurrent();
    const completed = { ...registered, identityRecoveryInProgress: false, authorityStoragePending: false };
    commit(completed);
    return completed;
  } catch (error) {
    if (isCurrent()) commit(registered
      ? { ...registered, identityRecoveryInProgress: false, authorityStoragePending: !archived }
      : { ...previous, identityRecoveryInProgress: false });
    throw error;
  }
}

export function clearPairedStaffAuthorization(status, { reauthRequired = true } = {}) {
  return {
    ...status,
    authenticated: false,
    localAuthenticated: false,
    actorId: null,
    actorRole: null,
    actorDisplayName: null,
    authorizationSource: null,
    masterStoreContext: null,
    masterIdentity: null,
    attributionAuthGrantId: null,
    localActorId: null,
    localActorRole: null,
    localAuthorizationId: null,
    authMode: "none",
    reauthRequired,
  };
}

export function isSamePairedProfile(left, right) {
  return Boolean(
    left?.nativeAvailable === true
    && right?.nativeAvailable === true
    && left.realmId
    && left.deviceId
    && String(left.realmId) === String(right.realmId)
    && String(left.deviceId) === String(right.deviceId)
    && (left.authorityInstanceId ?? null) === (right.authorityInstanceId ?? null)
    && (left.recoveryRegistrationId ?? null) === (right.recoveryRegistrationId ?? null),
  );
}

export function isHardPairedAuthorizationFailure(code) {
  return [
    "INVALID_OFFLINE_AUTHORIZATION",
    "ROLE_NOT_ALLOWED",
    "DEVICE_REVOKED",
  ].includes(String(code ?? "").trim().toUpperCase());
}

export async function resolvePairedAuthorizationRecheck({
  current,
  expectedProfile = current,
  activeActor = null,
  hardFailure = false,
  getStatus,
  actorMatchesStatus = () => false,
}) {
  let authoritative;
  try {
    authoritative = await getStatus();
  } catch {
    authoritative = { statusError: true };
  }
  const trustedProfile = !authoritative?.statusError
    && isSamePairedProfile(expectedProfile, authoritative);
  if (!trustedProfile) {
    return {
      status: hardFailure ? clearPairedStaffAuthorization(current) : current,
      actorInvalidated: hardFailure,
      trustedProfile: false,
    };
  }

  let next = { ...current, ...authoritative };
  const actorChanged = Boolean(activeActor?.id) && !actorMatchesStatus(activeActor, next);
  if (hardFailure || actorChanged) next = clearPairedStaffAuthorization(next);
  return {
    status: next,
    actorInvalidated: hardFailure || actorChanged,
    trustedProfile: true,
  };
}

// Native has already verified a local PIN. Refresh the local IndexedDB snapshot
// before entering the workspace, but never couple that transition to a PC-backed
// directory request. The directory remains useful for the next staff switch and
// can finish in the background whenever the hub returns.
export async function refreshAfterPairedAuthentication({
  localMode,
  refreshSnapshot,
  refreshStaffDirectory,
}) {
  if (localMode) {
    await refreshSnapshot();
    try {
      void Promise.resolve(refreshStaffDirectory()).catch(() => {});
    } catch {
      // refreshStaffDirectory owns directory errors. A synchronous bridge error
      // must not turn successful native local authentication into a failed login.
    }
    return;
  }
  await refreshStaffDirectory();
  await refreshSnapshot();
}

export function canRestoreNativeStaffSession(status, { ready = true, alreadyRestored = false } = {}) {
  // Android keeps a request grant across process death, but the PIN-verified
  // local author lives only in native memory. That grant may deliver queued
  // originals; it cannot reopen the staff workspace with no local write authority.
  // A retained local session (ordinary screen/background return) still restores,
  // and a fresh local PIN works without the PC. Windows uses its own hub session.
  const nativeAuthorReady = status?.platform !== "android"
    || getLocalCanonicalAvailability(status, { allowWhileConnected: true }).available;
  return ready && !alreadyRestored
    && status?.nativeAvailable === true
    && !status.statusError
    && !status.logoutPending
    && status.customerHandoffActive !== true
    && status.restoreStaffSession !== false
    && nativeAuthorReady
    && isPairedWorkspaceAuthorized(status);
}

export function restorePairedSessionAfterUnpairFailure(previous, nativeStatus, error) {
  const trustedNativeStatus = nativeStatus?.nativeAvailable === true && !nativeStatus?.statusError;
  if (!trustedNativeStatus) {
    return {
      ...previous,
      authenticated: false,
      localAuthenticated: false,
      actorId: null,
      actorRole: null,
      actorDisplayName: null, authorizationSource: null, masterStoreContext: null, masterIdentity: null,
      localActorId: null,
      localActorRole: null,
      localAuthorizationId: null,
      authMode: "none",
      reauthRequired: false,
      unpairConfirmationPending: true,
      profileState: "unpair_confirmation_pending",
      connectionState: "disconnected",
      networkConnected: false,
      unpairError: error,
    };
  }
  const restored = { ...previous, ...nativeStatus, unpairError: error };
  if (isPairedSessionAuthorized(restored)) return restored;
  return {
    ...restored,
    authenticated: false,
    localAuthenticated: false,
    actorId: null,
    actorRole: null,
    actorDisplayName: null, authorizationSource: null, masterStoreContext: null, masterIdentity: null,
    localActorId: null,
    localActorRole: null,
    localAuthorizationId: null,
    authMode: "none",
  };
}
