package kr.co.bodyconditioner.charting.demo

import java.io.ByteArrayInputStream
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.PublicKey
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.spec.X509EncodedKeySpec
import java.time.Duration
import java.time.Instant
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

internal object EmergencyLocalProtocol {
  const val DELEGATION_TYPE = "bc.emergency-delegation"
  const val REQUEST_TYPE = "bc.emergency-request"
  const val GRANT_TYPE = "bc.emergency-grant"
  const val PROOF_TYPE = "bc.emergency-proof"
  const val VERSION = 1
  const val MAX_FILE_BYTES = 256 * 1024
  const val REQUEST_TTL_SECONDS = 10 * 60L
  private const val DOMAIN = "bc.emergency.v1"
  private val HEX_64 = Regex("^[0-9a-f]{64}$")

  data class VerifiedDelegation(
    val signed: JSONObject,
    val payload: JSONObject,
    val approverStaff: JSONObject,
    val approverDevice: JSONObject,
  )

  data class VerifiedRequest(
    val signed: JSONObject,
    val payload: JSONObject,
    val staff: JSONObject,
    val targetDevice: JSONObject,
    val requestHash: String,
  )

  data class VerifiedProof(
    val proof: JSONObject,
    val delegation: VerifiedDelegation,
    val request: VerifiedRequest,
    val grant: JSONObject,
  )

  fun signingInput(payload: JSONObject): ByteArray {
    val type = payload.getString("type")
    require(type in setOf(DELEGATION_TYPE, REQUEST_TYPE, GRANT_TYPE)) { "EMERGENCY_PROOF_INVALID" }
    return "$DOMAIN\n$type\n${PairedHubProtocol.canonicalJson(payload)}".toByteArray(Charsets.UTF_8)
  }

  fun sign(payload: JSONObject, signer: (ByteArray) -> String): JSONObject {
    return JSONObject()
      .put("payload", JSONObject(payload.toString()))
      .put("signature", signer(signingInput(payload)))
  }

  fun verifySigned(signed: JSONObject, expectedType: String, key: PublicKey): JSONObject {
    require(signed.keys().asSequence().toSet() == setOf("payload", "signature")) { "EMERGENCY_PROOF_INVALID" }
    val payload = signed.getJSONObject("payload")
    require(payload.getString("type") == expectedType && payload.getInt("version") == VERSION) {
      "EMERGENCY_PROOF_INVALID"
    }
    val signatureBytes = decodeBase64Url(signed.getString("signature"))
    require(signatureBytes.size in 64..80) { "EMERGENCY_PROOF_INVALID" }
    val verifier = Signature.getInstance("SHA256withECDSA")
    verifier.initVerify(key)
    verifier.update(signingInput(payload))
    require(verifier.verify(signatureBytes)) { "EMERGENCY_PROOF_INVALID" }
    return payload
  }

  fun verifyDelegation(signed: JSONObject, profile: PairedHubProtocol.DeviceProfile): VerifiedDelegation {
    val payload = verifySigned(signed, DELEGATION_TYPE, hubPublicKey(profile))
    require(payload.getString("realmId") == profile.realmId && payload.getString("storeId") == profile.storeId) {
      "EMERGENCY_PROOF_INVALID"
    }
    require(PairedHubProtocol.normalizeSpkiSha256Fingerprint(payload.getString("hubSpkiSha256")) == profile.spkiSha256) {
      "EMERGENCY_PROOF_INVALID"
    }
    require(payload.getString("delegationId").isNotBlank() && payload.getLong("delegationEpoch") > 0) {
      "EMERGENCY_PROOF_INVALID"
    }
    require(payload.getLong("snapshotRevision") >= 0 && runCatching { Instant.parse(payload.getString("issuedAt")) }.isSuccess) {
      "EMERGENCY_PROOF_INVALID"
    }
    val scope = payload.getJSONArray("scope")
    require((0 until scope.length()).map(scope::getString).toSet() == setOf("prepare-existing-staff-local")) {
      "EMERGENCY_PROOF_INVALID"
    }
    val approverStaff = payload.getJSONObject("approverStaff")
    require(approverStaff.getString("role") == "director" && approverStaff.getLong("authVersion") > 0) {
      "EMERGENCY_PROOF_INVALID"
    }
    val approverDevice = payload.getJSONObject("approverDevice")
    require(approverDevice.getString("id").isNotBlank() && approverDevice.getLong("grantEpoch") >= 0) {
      "EMERGENCY_PROOF_INVALID"
    }
    publicKeyFromPem(approverDevice.getString("publicKeySpki"))
    require(findById(payload.getJSONArray("staffMembers"), approverStaff.getString("id")) != null) {
      "EMERGENCY_PROOF_INVALID"
    }
    require(findById(payload.getJSONArray("devices"), approverDevice.getString("id")) != null) {
      "EMERGENCY_PROOF_INVALID"
    }
    return VerifiedDelegation(JSONObject(signed.toString()), payload, approverStaff, approverDevice)
  }

  fun verifyRequest(
    signed: JSONObject,
    delegation: VerifiedDelegation,
    now: Instant,
    requireFresh: Boolean,
  ): VerifiedRequest {
    val untrusted = signed.getJSONObject("payload")
    val targetDevice = findById(delegation.payload.getJSONArray("devices"), untrusted.getString("targetDeviceId"))
      ?: throw IllegalArgumentException("EMERGENCY_PROOF_INVALID")
    val payload = verifySigned(signed, REQUEST_TYPE, publicKeyFromPem(targetDevice.getString("publicKeySpki")))
    require(payload.getString("realmId") == delegation.payload.getString("realmId")) { "EMERGENCY_PROOF_INVALID" }
    require(payload.getString("storeId") == delegation.payload.getString("storeId")) { "EMERGENCY_PROOF_INVALID" }
    require(payload.getString("hubSpkiSha256") == delegation.payload.getString("hubSpkiSha256")) {
      "EMERGENCY_PROOF_INVALID"
    }
    require(payload.getString("requestNonce").let { decodeBase64Url(it).size == 32 }) { "EMERGENCY_PROOF_INVALID" }
    require(payload.getString("offlineAuthorizationId").let {
      it.startsWith("offline_author_") && decodeBase64Url(it.removePrefix("offline_author_")).size == 32
    }) { "EMERGENCY_PROOF_INVALID" }
    require(payload.getString("resumeSecretCommitment").matches(HEX_64)) { "EMERGENCY_PROOF_INVALID" }
    val requestedAt = runCatching { Instant.parse(payload.getString("requestedAt")) }
      .getOrElse { throw IllegalArgumentException("EMERGENCY_PROOF_INVALID") }
    if (requireFresh) {
      val age = Duration.between(requestedAt, now)
      require(!age.isNegative && age <= Duration.ofSeconds(REQUEST_TTL_SECONDS)) {
        "EMERGENCY_REQUEST_EXPIRED"
      }
    }
    val staff = findById(delegation.payload.getJSONArray("staffMembers"), payload.getString("staffId"))
      ?: throw IllegalArgumentException("EMERGENCY_PROOF_INVALID")
    require(staff.getString("role") in setOf("therapist", "director") && staff.getLong("authVersion") > 0) {
      "EMERGENCY_PROOF_INVALID"
    }
    val delegationIssuedAt = Instant.parse(delegation.payload.getString("issuedAt"))
    require(!requestedAt.isBefore(delegationIssuedAt)) { "EMERGENCY_PROOF_REVIEW_REQUIRED" }
    return VerifiedRequest(
      JSONObject(signed.toString()),
      payload,
      staff,
      targetDevice,
      sha256Hex(PairedHubProtocol.canonicalJson(signed).toByteArray(Charsets.UTF_8)),
    )
  }

  fun verifyProof(
    proof: JSONObject,
    profile: PairedHubProtocol.DeviceProfile,
    now: Instant,
    requireFreshRequest: Boolean,
    expectedTargetDeviceId: String? = profile.deviceId,
  ): VerifiedProof {
    require(proof.keys().asSequence().toSet() == setOf("type", "version", "delegation", "request", "grant")) {
      "EMERGENCY_PROOF_INVALID"
    }
    require(proof.getString("type") == PROOF_TYPE && proof.getInt("version") == VERSION) { "EMERGENCY_PROOF_INVALID" }
    val delegation = verifyDelegation(proof.getJSONObject("delegation"), profile)
    val request = verifyRequest(proof.getJSONObject("request"), delegation, now, requireFreshRequest)
    if (expectedTargetDeviceId != null) {
      require(request.payload.getString("targetDeviceId") == expectedTargetDeviceId) { "EMERGENCY_PROOF_INVALID" }
    }
    val grant = verifySigned(
      proof.getJSONObject("grant"),
      GRANT_TYPE,
      publicKeyFromPem(delegation.approverDevice.getString("publicKeySpki")),
    )
    require(grant.getString("delegationId") == delegation.payload.getString("delegationId")) { "EMERGENCY_PROOF_INVALID" }
    require(grant.getLong("delegationEpoch") == delegation.payload.getLong("delegationEpoch")) { "EMERGENCY_PROOF_INVALID" }
    require(grant.getString("requestHash") == request.requestHash) { "EMERGENCY_PROOF_INVALID" }
    require(grant.getString("staffProofHash") == staffProofHash(request.staff)) { "EMERGENCY_PROOF_INVALID" }
    require(grant.getString("targetDeviceId") == request.payload.getString("targetDeviceId")) { "EMERGENCY_PROOF_INVALID" }
    require(grant.getLong("targetDeviceGrantEpoch") == request.targetDevice.getLong("grantEpoch")) {
      "EMERGENCY_PROOF_INVALID"
    }
    for (field in listOf("staffId", "offlineAuthorizationId", "resumeSecretCommitment")) {
      require(grant.getString(field) == request.payload.getString(field)) { "EMERGENCY_PROOF_INVALID" }
    }
    require(grant.getString("role") == request.staff.getString("role")) { "EMERGENCY_PROOF_INVALID" }
    require(grant.getLong("authVersion") == request.staff.getLong("authVersion")) { "EMERGENCY_PROOF_INVALID" }
    require(grant.getString("reason").trim().isNotBlank()) { "EMERGENCY_PROOF_INVALID" }
    val approvedAt = runCatching { Instant.parse(grant.getString("approvedAt")) }
      .getOrElse { throw IllegalArgumentException("EMERGENCY_PROOF_INVALID") }
    require(!approvedAt.isBefore(Instant.parse(request.payload.getString("requestedAt")))) { "EMERGENCY_PROOF_INVALID" }
    require(!approvedAt.isAfter(Instant.parse(request.payload.getString("requestedAt")).plusSeconds(REQUEST_TTL_SECONDS))) {
      "EMERGENCY_PROOF_REVIEW_REQUIRED"
    }
    require(!approvedAt.isAfter(now)) { "EMERGENCY_PROOF_REVIEW_REQUIRED" }
    return VerifiedProof(JSONObject(proof.toString()), delegation, request, grant)
  }

  fun requireObservedStaffCurrent(observed: JSONObject?, delegated: JSONObject, expectedStoreId: String) {
    require(observed != null) { "EMERGENCY_PROOF_REVIEW_REQUIRED" }
    require(observed.optString("employmentState", "active") == "active") { "EMERGENCY_PROOF_REVIEW_REQUIRED" }
    require(observed.optString("storeId") == expectedStoreId) { "EMERGENCY_PROOF_REVIEW_REQUIRED" }
    require(observed.optString("role") == delegated.optString("role")) { "EMERGENCY_PROOF_REVIEW_REQUIRED" }
    require(observed.optLong("authVersion", -1) == delegated.optLong("authVersion", -2)) {
      "EMERGENCY_PROOF_REVIEW_REQUIRED"
    }
  }

  fun seedUnobservedStaff(existing: JSONObject?, staffMembers: JSONArray, storeId: String): JSONObject {
    val merged = JSONObject((existing ?: JSONObject()).toString())
    for (index in 0 until staffMembers.length()) {
      val staff = staffMembers.getJSONObject(index)
      val id = staff.getString("id")
      if (!merged.has(id)) {
        merged.put(id, JSONObject(staff.toString())
          .put("storeId", storeId)
          .put("employmentState", "active"))
      }
    }
    return merged
  }

  fun mergeCompleteStaffObservation(previous: JSONObject?, current: JSONArray): JSONObject {
    val merged = JSONObject()
    for (index in 0 until current.length()) {
      val staff = current.getJSONObject(index)
      merged.put(staff.getString("id"), JSONObject(staff.toString()))
    }
    val prior = previous ?: JSONObject()
    for (id in prior.keys().asSequence().toList()) {
      if (merged.has(id)) continue
      // The hub directory is a complete snapshot. Absence after a previous
      // observation is a durable exclusion, not permission for an old signed
      // delegation snapshot to seed this identity as active again.
      merged.put(id, JSONObject(prior.getJSONObject(id).toString())
        .put("employmentState", "departed")
        .put("observationExcluded", true))
    }
    return merged
  }

  fun requireDelegationNotOlder(state: JSONObject, payload: JSONObject) {
    val epoch = payload.getLong("delegationEpoch")
    val revision = payload.getLong("snapshotRevision")
    val observedEpoch = state.optLong("latestDelegationEpoch", -1)
    val observedRevision = state.optLong("latestSnapshotRevision", -1)
    require(epoch > observedEpoch || (epoch == observedEpoch && revision >= observedRevision)) {
      "EMERGENCY_PROOF_REVIEW_REQUIRED"
    }
    if (epoch == observedEpoch && revision == observedRevision) {
      require(state.optBoolean("delegationActive", true)) { "EMERGENCY_PROOF_REVIEW_REQUIRED" }
      val observedId = state.optString("latestDelegationId")
      require(observedId.isBlank() || observedId == payload.getString("delegationId")) {
        "EMERGENCY_PROOF_REVIEW_REQUIRED"
      }
    }
  }

  fun rememberNewerDelegation(state: JSONObject, payload: JSONObject) {
    val epoch = payload.getLong("delegationEpoch")
    val revision = payload.getLong("snapshotRevision")
    val observedEpoch = state.optLong("latestDelegationEpoch", -1)
    val observedRevision = state.optLong("latestSnapshotRevision", -1)
    if (epoch > observedEpoch || (epoch == observedEpoch && revision > observedRevision)) {
      state.put("latestDelegationEpoch", epoch)
      state.put("latestSnapshotRevision", revision)
      state.put("latestDelegationId", payload.getString("delegationId"))
      state.put("delegationActive", true)
    }
  }

  fun buildRequestPayload(
    profile: PairedHubProtocol.DeviceProfile,
    staffId: String,
    requestNonce: String,
    offlineAuthorizationId: String,
    resumeSecret: String,
    requestedAt: Instant,
  ): JSONObject {
    require(decodeBase64Url(requestNonce).size == 32 && decodeBase64Url(resumeSecret).size == 32) {
      "EMERGENCY_PROOF_INVALID"
    }
    require(offlineAuthorizationId.startsWith("offline_author_") &&
      decodeBase64Url(offlineAuthorizationId.removePrefix("offline_author_")).size == 32) {
      "EMERGENCY_PROOF_INVALID"
    }
    return JSONObject()
      .put("type", REQUEST_TYPE)
      .put("version", VERSION)
      .put("realmId", profile.realmId)
      .put("storeId", profile.storeId)
      .put("hubSpkiSha256", profile.spkiSha256)
      .put("targetDeviceId", profile.deviceId)
      .put("staffId", staffId)
      .put("requestNonce", requestNonce)
      .put("offlineAuthorizationId", offlineAuthorizationId)
      .put("resumeSecretCommitment", resumeSecretCommitment(resumeSecret))
      .put("requestedAt", requestedAt.toString())
  }

  fun buildGrantPayload(request: VerifiedRequest, delegation: VerifiedDelegation, reason: String, approvedAt: Instant): JSONObject {
    require(reason.trim().isNotBlank()) { "REASON_REQUIRED" }
    return JSONObject()
      .put("type", GRANT_TYPE)
      .put("version", VERSION)
      .put("delegationId", delegation.payload.getString("delegationId"))
      .put("delegationEpoch", delegation.payload.getLong("delegationEpoch"))
      .put("requestHash", request.requestHash)
      .put("staffProofHash", staffProofHash(request.staff))
      .put("targetDeviceId", request.payload.getString("targetDeviceId"))
      .put("targetDeviceGrantEpoch", request.targetDevice.getLong("grantEpoch"))
      .put("staffId", request.payload.getString("staffId"))
      .put("role", request.staff.getString("role"))
      .put("authVersion", request.staff.getLong("authVersion"))
      .put("offlineAuthorizationId", request.payload.getString("offlineAuthorizationId"))
      .put("resumeSecretCommitment", request.payload.getString("resumeSecretCommitment"))
      .put("approvedAt", approvedAt.toString())
      .put("reason", reason.trim())
  }

  fun buildProof(delegation: JSONObject, request: JSONObject, grant: JSONObject): JSONObject = JSONObject()
    .put("type", PROOF_TYPE)
    .put("version", VERSION)
    .put("delegation", JSONObject(delegation.toString()))
    .put("request", JSONObject(request.toString()))
    .put("grant", JSONObject(grant.toString()))

  fun staffProofHash(staff: JSONObject): String =
    sha256Hex(PairedHubProtocol.canonicalJson(staff).toByteArray(Charsets.UTF_8))

  fun resumeSecretCommitment(resumeSecret: String): String = sha256Hex(decodeBase64Url(resumeSecret))

  fun sha256Hex(value: ByteArray): String = MessageDigest.getInstance("SHA-256")
    .digest(value)
    .joinToString("") { "%02x".format(it) }

  fun publicKeyFromPem(pem: String): PublicKey {
    val body = pem.trim()
      .removePrefix("-----BEGIN PUBLIC KEY-----")
      .removeSuffix("-----END PUBLIC KEY-----")
      .replace(Regex("\\s"), "")
    val encoded = runCatching { Base64.getDecoder().decode(body) }
      .getOrElse { throw IllegalArgumentException("EMERGENCY_PROOF_INVALID") }
    return runCatching { KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(encoded)) }
      .getOrElse { throw IllegalArgumentException("EMERGENCY_PROOF_INVALID") }
  }

  fun hubPublicKey(profile: PairedHubProtocol.DeviceProfile): PublicKey {
    val der = runCatching { Base64.getDecoder().decode(profile.certDerBase64) }
      .getOrElse { throw IllegalArgumentException("EMERGENCY_PROOF_INVALID") }
    val certificate = CertificateFactory.getInstance("X.509")
      .generateCertificate(ByteArrayInputStream(der)) as X509Certificate
    require(PairedHubProtocol.spkiSha256(certificate) == profile.spkiSha256) { "EMERGENCY_PROOF_INVALID" }
    return certificate.publicKey
  }

  fun findById(array: JSONArray, id: String): JSONObject? {
    for (index in 0 until array.length()) {
      val item = array.optJSONObject(index) ?: continue
      if (item.optString("id") == id) return item
    }
    return null
  }

  private fun decodeBase64Url(value: String): ByteArray = runCatching {
    Base64.getUrlDecoder().decode(value)
  }.getOrElse { throw IllegalArgumentException("EMERGENCY_PROOF_INVALID") }
}
