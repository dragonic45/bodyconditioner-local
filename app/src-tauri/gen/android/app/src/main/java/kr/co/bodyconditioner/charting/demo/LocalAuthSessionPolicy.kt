package kr.co.bodyconditioner.charting.demo

import org.json.JSONArray
import org.json.JSONObject

internal object LocalAuthSessionPolicy {
  fun centralAuthorMatchesDirectory(authorization: JSONObject, staffMembers: JSONArray): Boolean {
    val current = (0 until staffMembers.length()).mapNotNull(staffMembers::optJSONObject)
      .firstOrNull { it.optString("id") == authorization.optString("staffId") }
    return current != null && current.optString("employmentState") == "active" &&
      current.optString("role") == authorization.optString("role") && current.optString("storeId") == authorization.optString("storeId") &&
      current.optLong("authVersion", -1) == authorization.optLong("authVersion", -2)
  }

  fun keepAfterDirectoryRefresh(
    activeStaffId: String?,
    activeAuthorization: LocalOfflineAuthorization?,
    verifiedCentralAuthorization: LocalOfflineAuthorization?,
    pinCredentialAvailable: Boolean,
    centralSessionActive: Boolean = false,
    storedActorRole: String? = null,
    storedAuthorizationId: String? = null,
    currentProfile: PairedHubProtocol.DeviceProfile? = null,
  ): Boolean {
    if (activeAuthorization == null && (centralSessionActive || verifiedCentralAuthorization != null)) {
      val current = verifiedCentralAuthorization ?: return false
      val profile = currentProfile ?: return false
      // A process restart leaves only protected evidence, not a live actor.
      // Preserve that exact pending restore without borrowing a PIN or
      // promoting it to an active session.
      return centralSessionActive && activeStaffId != null && current.staffId == activeStaffId &&
        current.role == storedActorRole && current.role in setOf("director", "therapist") &&
        current.id == storedAuthorizationId && current.authVersion > 0 && current.centralSessionExpiresAt != null &&
        current.realmId == profile.realmId && current.deviceId == profile.deviceId && current.storeId == profile.storeId
    }
    if (activeAuthorization?.centralSessionExpiresAt == null) return pinCredentialAvailable
    val current = verifiedCentralAuthorization ?: return false
    // The caller has revalidated the protected central record after directory
    // reconciliation, including its clock and current profile/recovery scope.
    // A stale central actor must never fall back to a separate old PIN record.
    return activeAuthorization.staffId == activeStaffId && current.staffId == activeStaffId &&
      current.id == activeAuthorization.id && current.resumeSecret == activeAuthorization.resumeSecret &&
      current.role == activeAuthorization.role && current.authVersion == activeAuthorization.authVersion &&
      current.realmId == activeAuthorization.realmId && current.deviceId == activeAuthorization.deviceId &&
      current.storeId == activeAuthorization.storeId && current.issuedAt == activeAuthorization.issuedAt &&
      current.centralSessionExpiresAt == activeAuthorization.centralSessionExpiresAt
  }

  fun nextGeneration(current: Long): Long = if (current == Long.MAX_VALUE) 1L else current + 1L

  fun isCurrent(
    expectedGeneration: Long,
    actualGeneration: Long,
    expectedAuthorizationId: String,
    actualAuthorizationId: String?,
  ): Boolean = expectedGeneration == actualGeneration && expectedAuthorizationId == actualAuthorizationId

  fun isLocalSessionActive(
    activeAuthorizationPresent: Boolean,
    identityProfileComplete: Boolean,
    logoutPending: Boolean,
    unpairConfirmationPending: Boolean,
    deviceRevoked: Boolean,
  ): Boolean = activeAuthorizationPresent && identityProfileComplete && !logoutPending &&
    !unpairConfirmationPending && !deviceRevoked

  fun isCachedPackageInstallAllowed(
    activeAuthorizationPresent: Boolean,
    activeGrantPresent: Boolean,
    identityProfileComplete: Boolean,
    logoutPending: Boolean,
    unpairConfirmationPending: Boolean,
    deviceRevoked: Boolean,
  ): Boolean = (activeAuthorizationPresent || activeGrantPresent) && identityProfileComplete &&
    !logoutPending && !unpairConfirmationPending && !deviceRevoked
}
