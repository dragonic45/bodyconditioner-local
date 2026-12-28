package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject
import java.net.URI
import java.time.Instant

/** Role-only replies for the isolated LAN app. No proof, ticket, cache or network fallback. */
internal object LocalStoreWorkProtocol {
  private val uuid = Regex("(?i)[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")
  private const val INVALID = "HQ_STORE_WORK_ENTITLEMENT_INVALID"

  fun validate(input: JSONObject, statusOnly: Boolean): JSONObject {
    require(input.toString().toByteArray(Charsets.UTF_8).size <= 8192 &&
      input.length() == (if (statusOnly) 1 else 2)) { INVALID }
    val expected = input.optJSONObject("expected")
    require(expected != null && BenefitNativeProtocol.validBinding(expected)) { INVALID }
    if (!statusOnly) {
      val request = input.optJSONObject("request")
      require(request != null && request.opt("action") == "issue" &&
        request.opt("supportsRoleFeatureAccess") == true &&
        uuid.matches(request.opt("requestId") as? String ?: "") &&
        (if (request.has("supportsFreeLight")) request.length() == 4 && request.opt("supportsFreeLight") == true
         else request.length() == 3)) { INVALID }
    }
    return expected
  }

  fun requireStaff(author: LocalOfflineAuthorization, profile: PairedHubProtocol.DeviceProfile, port: Int) {
    require(profile.realmId == "demo-paired-fold" && LocalLanPolicy.permitsTarget(URI(profile.endpoint), port) &&
      author.realmId == profile.realmId && author.storeId == profile.storeId && author.deviceId == profile.deviceId &&
      author.role in setOf("director", "therapist") && author.authVersion > 0 &&
      author.centralSessionExpiresAt == null && author.accountProof == null && author.emergencyProof == null) {
      "AUTH_REQUIRED"
    }
  }

  // Missing parts of an online login must not be interpreted as an offline PIN login.
  fun requireOnlineGrant(
    author: LocalOfflineAuthorization, actor: String?, role: String?, authorization: String?,
    expiration: String?, grant: JSONObject, now: Instant = Instant.now(),
  ) {
    require(author.staffId == actor && author.id == authorization
      && author.role == role) { "BENEFIT_SESSION_CHANGED" }
    require(expiration != null && grant.opt("expiresAt") == expiration &&
      (grant.opt("authGrantId") as? String)?.isNotBlank() == true &&
      !PairedHubProtocol.isGrantExpired(expiration, now)) { "AUTH_GRANT_EXPIRED" }
  }

  fun reply(expected: JSONObject, current: JSONObject): JSONObject {
    BenefitNativeProtocol.requireBinding(expected, current)
    val view = JSONObject().put("freshness", "local_operation").put("evidenceState", "local_operation")
      .put("proof", JSONObject.NULL).put("featurePolicy", "store-role-access-20261124")
    return JSONObject().put("ok", true).put("contractVersion", 1)
      .put("realmId", current.getString("realmId")).put("storeId", current.getString("storeId"))
      .put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("data", view)
  }
}
