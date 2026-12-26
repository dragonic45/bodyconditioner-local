package kr.co.bodyconditioner.charting.demo

import org.json.JSONArray
import org.json.JSONObject

internal object LocalStaffDirectoryPolicy {
  // Readiness is native credential custody, not a renderer/server ready flag.
  fun preparationState(credentialAvailable: Boolean, previous: String?): String = when {
    credentialAvailable -> "ready"
    previous == "refresh_required" -> "refresh_required"
    else -> "first_use"
  }

  fun markRefreshRequired(root: JSONObject, staffId: String) {
    val preparation = root.optJSONObject("credentialPreparation") ?: JSONObject().also {
      root.put("credentialPreparation", it)
    }
    preparation.put(staffId, "refresh_required")
  }

  fun credentialPrepared(root: JSONObject, staffId: String) {
    root.optJSONObject("credentialPreparation")?.remove(staffId)
  }

  fun reconcileCredentials(root: JSONObject, staffMembers: JSONArray, legacyStaffIds: Set<String>) {
    val credentials = root.optJSONObject("authorizations") ?: return
    val staffById = (0 until staffMembers.length()).mapNotNull(staffMembers::optJSONObject)
      .associateBy { it.optString("id") }
    for (staffId in credentials.keys().asSequence().toList()) {
      val credential = credentials.optJSONObject(staffId) ?: continue
      val staff = staffById[staffId]
      // Preserve explicitly isolated legacy identities during PC recovery.
      if (staff == null && staffId in legacyStaffIds) continue
      if (staff == null || staff.optString("employmentState") != "active" ||
          staff.optString("role") != credential.optString("role") ||
          staff.optString("storeId") != credential.optString("storeId") ||
          staff.optLong("authVersion", -1) != credential.optLong("authVersion", -2)) {
        markRefreshRequired(root, staffId)
        credentials.remove(staffId)
      }
    }
  }

  fun emptyDirectory(
    profile: PairedHubProtocol.DeviceProfile,
    lastHubVerifiedAt: String?,
  ): JSONObject = JSONObject()
    .put("realmId", profile.realmId)
    .put("deviceId", profile.deviceId)
    .put("storeId", profile.storeId)
    .put("staffMembers", JSONArray())
    .put("cached", true)
    .put("lastHubVerifiedAt", lastHubVerifiedAt ?: JSONObject.NULL)
    .put("syntheticDataOnly", true)
    .put("realCustomerDataAllowed", false)
}
