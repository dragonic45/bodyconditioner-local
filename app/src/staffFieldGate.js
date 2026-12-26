// A temporary signature handoff never becomes a staff entry point.
export function mobileStaffDoor(status, { locked, blocked, handoff }) {
  if (!locked || blocked || !status?.nativeAvailable || status.platform !== 'android' || !status.paired
    || status.identityRecoveryInProgress || status.recoveryReviewRequired || status.unpairConfirmationPending
    || status.networkCleanupPending || status.statusError || status.logoutPending || status.revoked || status.pairingState === 'revoked'
    || handoff?.busy || handoff?.handoff?.state === 'prepared') return null;
  if (status.customerHandoffActive || handoff?.active) {
    if (!status.customerHandoffActive || !status.staffFieldHome || handoff?.handoff?.document) return null;
    return 'terminal';
  }
  return 'phone';
}

export function fieldDeviceKey(status, door) {
  return JSON.stringify([door, status?.realmId, status?.storeId, status?.deviceId, status?.authorityInstanceId]);
}

// Only the setup screen or a locked, personal device can open an account.
// A shared customer terminal never inherits the browser's signed-in member.
export function mobileMemberDoor(status, { setup, phone, blocked, handoff }) {
  if (blocked || !status?.nativeAvailable || status.platform !== 'android' ||
    status.customerHandoffActive || status.customerOnly || handoff?.active || handoff?.busy ||
    handoff?.handoff?.document || handoff?.handoff?.state === 'prepared' || status.authenticated ||
    status.identityRecoveryInProgress || status.recoveryReviewRequired || status.unpairConfirmationPending ||
    status.networkCleanupPending || status.statusError || status.logoutPending || status.revoked ||
    status.pairingState === 'revoked' || status.directoryVerificationPending) return null;
  if (phone && status.paired === true) return 'phone';
  return setup && status.paired === false ? 'member-setup' : null;
}
