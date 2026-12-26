package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject

/** A recovery archive is permanent provenance, not a permanent session lock.
 * Only a matching credential issued by the current PC can cross this boundary.
 * Nothing here adopts an older journal or clears its original author. */
internal object BenefitAuthorityPolicy {
  fun current(recovery: JSONObject?, active: LocalOfflineAuthorization?, stored: LocalOfflineAuthorization?): Boolean {
    if (active == null || stored == null || active.id != stored.id || active.staffId != stored.staffId ||
      active.realmId != stored.realmId || active.storeId != stored.storeId || active.deviceId != stored.deviceId ||
      active.role != stored.role || active.authVersion != stored.authVersion ||
      active.issuedAt != stored.issuedAt || active.resumeSecret != stored.resumeSecret) return false
    if (recovery == null) return true
    if (recovery.optString("authorityInstanceId").isBlank() || recovery.optString("recoveryRegistrationId").isBlank()) return false
    val legacy = recovery.optJSONArray("legacyStaffIds") ?: return false
    // A local emergency authorization is not evidence of current-PC approval.
    if (active.emergencyProof != null || stored.emergencyProof != null) return false
    return (0 until legacy.length()).none { legacy.optString(it) == active.staffId }
  }
}
