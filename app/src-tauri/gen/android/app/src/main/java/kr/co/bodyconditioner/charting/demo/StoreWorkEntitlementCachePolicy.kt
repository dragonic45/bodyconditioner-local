package kr.co.bodyconditioner.charting.demo

import org.json.JSONArray
import org.json.JSONObject

internal object StoreWorkEntitlementCachePolicy {
  const val PROOF_KEY = "storeWorkEntitlementProof"
  const val LOCAL_OPERATION_KEY = "storeWorkEntitlementLocalOperation"
  const val STORE_DENIAL_KEY = "storeWorkEntitlementDenial"
  const val ACTOR_DENIALS_KEY = "storeWorkEntitlementActorDenials"
  const val DEVICE_LEASE_DENIAL_KEY = "storeDeviceLeaseDenial"

  fun baseScope(profile: PairedHubProtocol.DeviceProfile, authorityInstanceId: String?): JSONObject = JSONObject()
    .put("realmId", profile.realmId)
    .put("storeId", profile.storeId)
    .put("deviceId", profile.deviceId)
    .put("spki", profile.spkiSha256)
    .put("authority", authorityInstanceId ?: JSONObject.NULL)

  fun actorScope(baseScope: JSONObject, actorId: String, role: String?, authorizationVersion: Long?): JSONObject = JSONObject(baseScope.toString())
    .put("actorId", actorId)
    .put("role", role ?: JSONObject.NULL)
    .put("authorizationVersion", authorizationVersion ?: JSONObject.NULL)

  fun denialKey(code: String): String = if (code == "HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN") ACTOR_DENIALS_KEY else STORE_DENIAL_KEY

  fun denialScope(code: String, baseScope: JSONObject, actorScope: JSONObject): JSONObject =
    if (denialKey(code) == ACTOR_DENIALS_KEY) actorScope else baseScope

  fun sameScope(saved: JSONObject?, scope: JSONObject): Boolean {
    val savedScope = saved?.optJSONObject("scope") ?: return false
    return PairedHubProtocol.canonicalJson(savedScope) == PairedHubProtocol.canonicalJson(scope)
  }


  fun actorDenialRecord(code: String, actorScope: JSONObject): JSONObject = JSONObject()
    .put("scope", actorScope)
    .put("code", code)

  fun matchingActorDenial(saved: JSONObject?, actorScope: JSONObject): JSONObject? {
    val items = saved?.optJSONArray("items") ?: return null
    for (i in 0 until items.length()) {
      val item = items.optJSONObject(i) ?: continue
      if (sameScope(item, actorScope)) return item
    }
    return null
  }

  fun putActorDenial(saved: JSONObject?, record: JSONObject): JSONObject {
    val items = saved?.optJSONArray("items") ?: JSONArray()
    val next = JSONArray()
    for (i in 0 until items.length()) {
      val item = items.optJSONObject(i) ?: continue
      if (!sameScope(item, record.getJSONObject("scope"))) next.put(item)
    }
    next.put(record)
    return JSONObject().put("items", next)
  }

  fun removeActorDenial(saved: JSONObject?, actorScope: JSONObject): JSONObject? {
    val items = saved?.optJSONArray("items") ?: return null
    val next = JSONArray()
    for (i in 0 until items.length()) {
      val item = items.optJSONObject(i) ?: continue
      if (!sameScope(item, actorScope)) next.put(item)
    }
    return if (next.length() == 0) null else JSONObject().put("items", next)
  }

  fun deviceLeaseScope(baseScope: JSONObject, proof: JSONObject): JSONObject {
    val payload = proof.getJSONObject("payload")
    val policy = payload.optJSONObject("devicePolicy")
    return JSONObject(baseScope.toString())
      .put("organizationId", payload.getString("organizationId"))
      .put("centralStoreId", payload.getString("storeId"))
      .put("destinationId", payload.getString("destinationId"))
      .put("periodKind", policy?.optString("periodKind")?.takeIf { it.isNotBlank() } ?: "legacy")
      .put("periodId", policy?.opt("periodId") ?: JSONObject.NULL)
      .put("settingsRevision", policy?.opt("settingsRevision") ?: JSONObject.NULL)
      .put("capturedAt", policy?.opt("capturedAt") ?: JSONObject.NULL)
  }

  fun deviceLeaseDenialRecord(code: String, baseScope: JSONObject, proof: JSONObject): JSONObject = JSONObject()
    .put("scope", deviceLeaseScope(baseScope, proof))
    .put("code", code)

  fun localOperationView(): JSONObject = JSONObject()
    .put("freshness", "local_operation")
    .put("evidenceState", "local_operation")
    .put("proof", JSONObject.NULL)

  // Called only after the plugin checks current auth, denials and cached proof scope.
  fun fallbackView(proof: JSONObject?, code: String, localOperation: () -> JSONObject?): JSONObject {
    if (proof != null) return JSONObject().put("freshness", "last_confirmed")
      .put("evidenceState", StoreWorkEntitlementProtocol.evidenceState(proof)).put("proof", proof)
    if (code != "HQ_STORE_PAID_CONFIRMATION_PENDING") localOperation()?.let { return it }
    return JSONObject().put("freshness", "unavailable").put("evidenceState", "unavailable").put("proof", JSONObject.NULL)
  }
}
