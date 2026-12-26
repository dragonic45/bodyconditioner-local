package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject
import java.time.Instant
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.interfaces.RSAKey
import java.security.interfaces.ECKey
import java.util.Base64

// Trust is established by the already paired, SPKI-pinned store PC channel.
// The proof certificate is only the central issuer evidence inside that fence.
internal object StoreWorkEntitlementProtocol {
  const val PATH = "/store-work-entitlement/v1/exchange"
  const val ROLE_FEATURE_POLICY = "store-role-access-20261124"
  const val LEASE_RENEW_PATH = "/store-device-lease/v1/renew"
  const val LEASE_RELEASE_PATH = "/store-device-lease/v1/release"
  const val DEVICE_USAGE_STATUS_PATH = "/store-device-usage/v1/status"
  private fun exact(v: JSONObject, keys: Set<String>) = v.keys().asSequence().toSet() == keys
  private val id = Regex("^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$")
  private val uuid = Regex("(?i)^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$")
  private val operations = setOf("customer-basic-create", "intake-create", "chart-create", "care-record-create", "appointment-create", "benefit-account-register", "benefit-adjustment-post", "bundle-purchase-register", "program-bundle-save", "staff-payment-record", "staff-pay-statement-file", "staff-settlement-confirm")
  private val freeOperations = setOf("customer-basic-create", "intake-create", "chart-create", "care-record-create")
  private val planOrder = listOf("free", "light", "middle1", "middle2", "middle3", "hard")
  private val operationMinimumPlan = mapOf("customer-basic-create" to "free", "intake-create" to "free", "chart-create" to "free", "care-record-create" to "free", "appointment-create" to "middle1", "benefit-account-register" to "middle1", "benefit-adjustment-post" to "middle1", "bundle-purchase-register" to "middle1", "staff-payment-record" to "light", "staff-pay-statement-file" to "light", "staff-settlement-confirm" to "light", "program-bundle-save" to "middle3")
  private fun positive(v: Any?) = v is Number && v.toDouble() == v.toLong().toDouble() && v.toLong() in 1L..9007199254740991L
  private fun safe(v: String) = v.isNotEmpty() && v.length <= 256 && v.none { it.code < 32 || it.code == 127 }
  private fun stamp(v: String) = try { Instant.parse(v); true } catch (_: Exception) { false }
  private fun allowedForMode(operation: String, mode: String, planId: String?) = when (mode) {
    "development", "internal_operation", "trial" -> operation in operations
    "free" -> if (planId == "light") operationMinimumPlan[operation] in setOf("free", "light") else operation in freeOperations
    "paid" -> {
      val opIndex = planOrder.indexOf(operationMinimumPlan[operation] ?: "")
      val planIndex = planOrder.indexOf(planId ?: "")
      opIndex >= 0 && planIndex >= 0 && opIndex <= planIndex
    }
    else -> false
  }
  fun request(v: JSONObject): JSONObject {
    val hasFreeLight = v.has("supportsFreeLight")
    val hasRoleAccess = v.has("supportsRoleFeatureAccess")
    require(exact(v, setOf("action", "requestId") + (if (hasFreeLight) setOf("supportsFreeLight") else emptySet()) + (if (hasRoleAccess) setOf("supportsRoleFeatureAccess") else emptySet()))
      && v.getString("action") == "issue" && uuid.matches(v.getString("requestId"))
      && (!hasFreeLight || v.opt("supportsFreeLight") == true)
      && (!hasRoleAccess || v.opt("supportsRoleFeatureAccess") == true)) { "HQ_STORE_WORK_ENTITLEMENT_INVALID" }
    return v
  }
  fun validate(input: JSONObject): JSONObject {
    require(input.toString().toByteArray(Charsets.UTF_8).size <= 8192 && exact(input, setOf("expected", "request"))) { "HQ_STORE_WORK_ENTITLEMENT_INVALID" }
    input.getJSONObject("expected")
    return request(input.getJSONObject("request"))
  }
  private fun decision(v: JSONObject): JSONObject {
    val keys = setOf("allowed", "reason", "mode", "planId", "trialPhase", "grantId", "grantRevision", "trialEndsAt", "operationRevision", "allowedOperations")
    val hasPaid = v.has("paid")
    val hasVerification = v.has("businessVerification")
    val paid = if (hasPaid && !v.isNull("paid")) v.getJSONObject("paid") else null
    require(exact(v, keys + (if (hasPaid) setOf("paid") else emptySet()) + (if (hasVerification) setOf("businessVerification") else emptySet()))
      && v.opt("allowed") is Boolean && v.getString("mode") in setOf("development", "internal_operation", "free", "trial", "paid", "confirmation_pending", "unavailable")
      && v.getString("reason") in setOf("allowed", "entitlement_unavailable", "revoked", "feature_denied", "confirmation_pending")
      && (v.isNull("planId") || v.getString("planId") in setOf("free", "trial", "light", "middle1", "middle2", "middle3", "hard"))
      && (v.isNull("trialPhase") || v.getString("trialPhase") in setOf("active", "ended", "not_started", "internal_operation", "clock_uncertain"))
      && (v.isNull("grantId") || uuid.matches(v.getString("grantId")))
      && (v.isNull("grantRevision") || positive(v.opt("grantRevision")))
      && (v.isNull("trialEndsAt") || stamp(v.getString("trialEndsAt")))
      && (paid == null || exact(paid, setOf("state", "startsAt", "endsAt", "graceUntil")) && paid.getString("state") in setOf("paid", "grace")
        && stamp(paid.getString("startsAt")) && stamp(paid.getString("endsAt")) && (paid.isNull("graceUntil") || stamp(paid.getString("graceUntil"))))
      && (v.isNull("operationRevision") || positive(v.opt("operationRevision")))) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    require(v.getBoolean("allowed") == (v.getString("reason") == "allowed")) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    val allowedOperations = v.getJSONArray("allowedOperations")
    val seen = mutableSetOf<String>()
    for (i in 0 until allowedOperations.length()) {
      val op = allowedOperations.getString(i)
      require(op in operations && seen.add(op) && allowedForMode(op, v.getString("mode"), if (v.isNull("planId")) null else v.getString("planId"))) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    }
    require(!v.getBoolean("allowed") || allowedOperations.length() > 0) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    if (hasVerification) {
      val b = v.getJSONObject("businessVerification")
      require(exact(b, setOf("policyId", "state", "revision", "restricted"))
        && b.getString("policyId") == "business-registration-v1"
        && b.getString("state") in setOf("unsubmitted", "submitted", "needs-changes", "approved")
        && positive(b.opt("revision")) && b.opt("restricted") == (b.getString("state") != "approved")
        && (b.opt("restricted") != true || v.getString("mode") == "free" && v.getString("planId") == "free")) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    }
    return v
  }
  private fun devicePolicy(v: JSONObject): JSONObject {
    val keys = setOf("state", "periodKind", "settingsRevision", "capturedAt", "limit")
    val hasPeriodId = v.has("periodId")
    require(exact(v, if (hasPeriodId) keys + "periodId" else keys)
      && v.getString("state") in setOf("not_applicable", "not_configured", "not_recorded", "configured")
      && (v.isNull("periodKind") || v.getString("periodKind") in setOf("free", "trial", "paid"))
      && (!hasPeriodId || v.isNull("periodId") || safe(v.getString("periodId")))
      && (v.isNull("settingsRevision") || positive(v.opt("settingsRevision")))
      && (v.isNull("capturedAt") || stamp(v.getString("capturedAt")))) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    if (v.isNull("limit")) {
      require(v.getString("state") != "configured") { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    } else {
      val limit = v.getJSONObject("limit")
      require(v.getString("state") == "configured" && exact(limit, setOf("planId", "pc", "smart"))
        && limit.getString("planId") in setOf("free", "trial30", "light", "middle1", "middle2", "middle3", "hard")
        && listOf("pc", "smart").all { limit.isNull(it) || (limit.opt(it) is Number && (limit.opt(it) as Number).toDouble() == (limit.opt(it) as Number).toLong().toDouble() && (limit.opt(it) as Number).toLong() in 0L..9007199254740991L) }) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    }
    if (v.getString("state") == "not_applicable") {
      require(v.isNull("periodKind") && (!hasPeriodId || v.isNull("periodId")) && v.isNull("settingsRevision") && v.isNull("capturedAt") && v.isNull("limit")) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    }
    return v
  }
  fun proof(v: JSONObject): JSONObject {
    require(exact(v, setOf("payload", "certificatePem", "signature")) && v.getString("certificatePem").length <= 16384
      && Regex("^[A-Za-z0-9+/]{80,1400}={0,2}$").matches(v.getString("signature"))) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    val p = v.getJSONObject("payload")
    val payloadKeys = setOf("schema", "audienceId", "organizationId", "storeId", "destinationId", "source", "linkRevision", "sequence", "issuedBy", "request", "decision", "issuedAt", "expiresAt")
    val hasDevicePolicy = p.has("devicePolicy")
    require(exact(p, if (hasDevicePolicy) payloadKeys + "devicePolicy" else payloadKeys)
      && p.getString("schema") == "BC-STORE-WORK-ENTITLEMENT-PROOF-1" && listOf("audienceId", "organizationId", "storeId").all { id.matches(p.getString(it)) }
      && Regex("^[a-f0-9]{64}$").matches(p.getString("destinationId")) && positive(p.opt("linkRevision")) && positive(p.opt("sequence"))) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    val source = p.getJSONObject("source")
    require(exact(source, setOf("realmId", "authorityInstanceId", "localStoreId", "deviceId", "grantEpoch", "keyFingerprint"))
      && listOf("realmId", "authorityInstanceId", "localStoreId", "deviceId").all { safe(source.getString(it)) }
      && positive(source.opt("grantEpoch")) && Regex("^sha256:[A-Za-z0-9_-]{43}$").matches(source.getString("keyFingerprint"))) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    val issuedBy = p.getJSONObject("issuedBy")
    require(exact(issuedBy, setOf("staffId", "accountId", "role", "authorizationVersion")) && safe(issuedBy.getString("staffId"))
      && id.matches(issuedBy.getString("accountId")) && issuedBy.getString("role") in setOf("director", "therapist")
      && positive(issuedBy.opt("authorizationVersion"))) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    val issued = Instant.parse(p.getString("issuedAt")); val expires = Instant.parse(p.getString("expiresAt"))
    require(stamp(p.getString("issuedAt")) && stamp(p.getString("expiresAt")) && expires > issued && expires <= issued.plusSeconds(900)) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    request(p.getJSONObject("request")); decision(p.getJSONObject("decision"))
    if (hasDevicePolicy) devicePolicy(p.getJSONObject("devicePolicy"))
    val cert = CertificateFactory.getInstance("X.509").generateCertificate(v.getString("certificatePem").byteInputStream()) as X509Certificate
    val key = cert.publicKey
    require(cert.basicConstraints < 0 && (key is RSAKey && key.modulus.bitLength() >= 2048 || key is ECKey && key.params.curve.field.fieldSize == 256)
      && issued.toEpochMilli() >= cert.notBefore.time && expires.toEpochMilli() <= cert.notAfter.time) { "HQ_STORE_WORK_ENTITLEMENT_SIGNATURE_INVALID" }
    val verifier = Signature.getInstance(if (key is RSAKey) "SHA256withRSA" else "SHA256withECDSA")
    verifier.initVerify(key)
    verifier.update(("BC-STORE-WORK-ENTITLEMENT-SIGNATURE-1\n" + PairedHubProtocol.canonicalJson(p)).toByteArray(Charsets.UTF_8))
    require(verifier.verify(Base64.getDecoder().decode(v.getString("signature")))) { "HQ_STORE_WORK_ENTITLEMENT_SIGNATURE_INVALID" }
    return v
  }
  fun evidenceState(proof: JSONObject, now: Instant = Instant.now()): String {
    val p = proof.getJSONObject("payload")
    // Only signed issuance tolerates small PC/issuer clock skew; expiry stays strict.
    return if (now >= Instant.parse(p.getString("expiresAt"))) "recheck_due"
      else if (now < Instant.parse(p.getString("issuedAt")).minusMillis(5_000)) "clock_uncertain" else "current"
  }
  fun view(v: JSONObject): JSONObject {
    val localOperation = v.optString("freshness") == "local_operation" && v.optString("evidenceState") == "local_operation" && v.isNull("proof")
    val hasPolicy = v.has("featurePolicy")
    require(exact(v, setOf("freshness", "evidenceState", "proof") + (if (hasPolicy) setOf("featurePolicy") else emptySet()))
      && (!hasPolicy || localOperation && v.opt("featurePolicy") == ROLE_FEATURE_POLICY)
      && (localOperation || v.getString("freshness") in setOf("current", "last_confirmed", "unavailable"))
      && (localOperation || v.getString("evidenceState") in setOf("current", "recheck_due", "clock_uncertain", "unavailable"))
      && (localOperation || (v.getString("freshness") == "unavailable") == v.isNull("proof"))
      && (localOperation || (v.getString("evidenceState") == "unavailable") == v.isNull("proof"))) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
    if (!v.isNull("proof")) proof(v.getJSONObject("proof"))
    return v
  }
  fun retain(previous: JSONObject?, next: JSONObject): JSONObject {
    proof(next)
    if (previous != null) {
      proof(previous)
      val a = previous.getJSONObject("payload"); val b = next.getJSONObject("payload")
      require(a.getString("organizationId") == b.getString("organizationId") && a.getString("storeId") == b.getString("storeId")
        && a.getString("destinationId") == b.getString("destinationId") && b.getLong("sequence") >= a.getLong("sequence")
        && Instant.parse(b.getString("issuedAt")) >= Instant.parse(a.getString("issuedAt"))
        && (b.getLong("sequence") != a.getLong("sequence") || PairedHubProtocol.canonicalJson(previous) == PairedHubProtocol.canonicalJson(next))) { "HQ_STORE_WORK_ENTITLEMENT_STALE" }
      val previousDecision = a.getJSONObject("decision"); val nextDecision = b.getJSONObject("decision")
      if (previousDecision.has("businessVerification")) {
        val previousVerification = previousDecision.getJSONObject("businessVerification")
        require(nextDecision.has("businessVerification")) { "HQ_STORE_WORK_ENTITLEMENT_STALE" }
        val nextVerification = nextDecision.getJSONObject("businessVerification")
        require(nextVerification.getString("policyId") == previousVerification.getString("policyId")
          && nextVerification.getLong("revision") >= previousVerification.getLong("revision")) { "HQ_STORE_WORK_ENTITLEMENT_STALE" }
      }
      if (a.has("devicePolicy") && a.getJSONObject("devicePolicy").getString("state") != "not_applicable") {
        require(b.has("devicePolicy")) { "HQ_STORE_WORK_ENTITLEMENT_STALE" }
        val ap = a.getJSONObject("devicePolicy"); val bp = b.getJSONObject("devicePolicy")
        val samePeriod = ap.optString("periodKind", "") == bp.optString("periodKind", "") &&
          if (ap.optString("periodKind", "") == "paid") ap.optString("periodId", "") == bp.optString("periodId", "")
          else ap.optString("capturedAt", "") == bp.optString("capturedAt", "")
        require(!samePeriod || ap.getString("state") != "configured" || bp.getString("state") == "configured") { "HQ_STORE_WORK_ENTITLEMENT_STALE" }
      }
    }
    return next
  }
}
