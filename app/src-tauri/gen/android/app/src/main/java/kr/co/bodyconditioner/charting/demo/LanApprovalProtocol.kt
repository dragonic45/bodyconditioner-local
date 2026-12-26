package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject
import java.security.MessageDigest
import java.time.Instant

internal object LanApprovalProtocol {
  const val PROTOCOL = "bc-lan-approval-v1"
  const val REQUEST_TYPE = "bc-lan-approval-request-v1"
  const val INFO_PATH = "/pair/v3/lan/info"
  const val HELLO_PATH = "/pair/v3/lan/hello"
  const val REVEAL_PATH = "/pair/v3/lan/reveal"
  const val CONFIRM_PATH = "/pair/v3/lan/confirm"
  const val STATUS_PATH = "/pair/v3/lan/status"
  const val CANCEL_PATH = "/pair/v3/lan/cancel"

  private val sessionPattern = Regex("^lan_[A-Za-z0-9_-]{8,128}$")
  private val devicePattern = Regex("^dev_[A-Za-z0-9_-]{8,128}$")
  private val noncePattern = Regex("^[A-Za-z0-9_-]{43}$")
  private val hashPattern = Regex("^[a-f0-9]{64}$")

  data class ServerInfo(
    val base: JSONObject,
    val endpoint: String,
    val serverCommit: String,
    val expiresAt: String,
  )

  fun parseServerInfo(
    value: JSONObject,
    expectedEndpoint: String,
    expectedRealmId: String,
    expectedSpkiSha256: String,
    now: Instant = Instant.now(),
  ): ServerInfo {
    require(value.optString("protocol") == PROTOCOL) { "LAN_APPROVAL_PROTOCOL_MISMATCH" }
    require(value.optString("state") == "waiting") { "LAN_APPROVAL_INVALID_STATE" }
    require(value.optString("endpoint") == expectedEndpoint) { "LAN_APPROVAL_ENDPOINT_MISMATCH" }
    require(value.optString("realmId") == expectedRealmId) { "LAN_APPROVAL_REALM_MISMATCH" }
    require(PairedHubProtocol.normalizeSpkiSha256Fingerprint(value.optString("hubSpkiSha256")) == expectedSpkiSha256) {
      "LAN_APPROVAL_SPKI_MISMATCH"
    }
    val sessionId = value.optString("sessionId")
    val expiresAt = value.optString("expiresAt")
    val commit = value.optString("serverCommit")
    require(sessionPattern.matches(sessionId) && hashPattern.matches(commit)) { "LAN_APPROVAL_INVALID_RESPONSE" }
    require(runCatching { Instant.parse(expiresAt).isAfter(now) }.getOrDefault(false)) { "LAN_APPROVAL_EXPIRED" }
    val storeId = value.optString("storeId")
    val authorityInstanceId = value.optString("authorityInstanceId")
    require(storeId.isNotBlank() && authorityInstanceId.isNotBlank()) { "LAN_APPROVAL_INVALID_RESPONSE" }
    return ServerInfo(
      base = JSONObject()
        .put("protocol", PROTOCOL)
        .put("sessionId", sessionId)
        .put("expiresAt", expiresAt)
        .put("realmId", expectedRealmId)
        .put("storeId", storeId)
        .put("authorityInstanceId", authorityInstanceId)
        .put("hubSpkiSha256", expectedSpkiSha256),
      endpoint = expectedEndpoint,
      serverCommit = commit,
      expiresAt = expiresAt,
    )
  }

  fun clientContext(
    info: ServerInfo,
    deviceId: String,
    publicKeyFingerprint: String,
    mode: String,
    previousHubSpkiSha256: String,
  ): JSONObject {
    require(devicePattern.matches(deviceId)) { "INVALID_DEVICE" }
    require(mode == "new" || mode == "recover") { "LAN_APPROVAL_INVALID_MODE" }
    require(PairedHubProtocol.normalizeSpkiSha256Fingerprint(publicKeyFingerprint).startsWith("sha256:")) {
      "LAN_APPROVAL_INVALID_KEY"
    }
    if (mode == "new") require(previousHubSpkiSha256.isEmpty()) { "LAN_APPROVAL_INVALID_MODE" }
    if (mode == "recover") PairedHubProtocol.normalizeSpkiSha256Fingerprint(previousHubSpkiSha256)
    return JSONObject(info.base.toString())
      .put("endpoint", info.endpoint)
      .put("serverCommit", info.serverCommit)
      .put("deviceId", deviceId)
      .put("publicKeyFingerprint", publicKeyFingerprint)
      .put("mode", mode)
      .put("previousHubSpkiSha256", previousHubSpkiSha256)
  }

  fun clientCommit(context: JSONObject, clientNonce: String): String {
    require(noncePattern.matches(clientNonce)) { "LAN_APPROVAL_INVALID_NONCE" }
    return sha256Hex(JSONObject(context.toString()).put("type", "bc-lan-client-commit-v1").put("clientNonce", clientNonce))
  }

  fun verifyServerReveal(info: ServerInfo, revealed: JSONObject): String {
    require(revealed.optString("state") == "committed") { "LAN_APPROVAL_INVALID_STATE" }
    info.base.keys().forEach { key ->
      require(revealed.optString(key) == info.base.optString(key)) {
        if (key == "sessionId") "LAN_APPROVAL_SESSION_MISMATCH" else "LAN_APPROVAL_COMMIT_MISMATCH"
      }
    }
    require(revealed.optString("endpoint") == info.endpoint) { "LAN_APPROVAL_ENDPOINT_MISMATCH" }
    require(revealed.optString("serverCommit") == info.serverCommit) { "LAN_APPROVAL_COMMIT_MISMATCH" }
    val serverNonce = revealed.optString("serverNonce")
    require(noncePattern.matches(serverNonce)) { "LAN_APPROVAL_INVALID_NONCE" }
    val actual = sha256Hex(JSONObject(info.base.toString()).put("type", "bc-lan-server-commit-v1").put("serverNonce", serverNonce))
    require(actual == info.serverCommit) { "LAN_APPROVAL_COMMIT_MISMATCH" }
    return serverNonce
  }

  fun transcriptHash(
    context: JSONObject,
    clientCommit: String,
    clientNonce: String,
    serverNonce: String,
  ): String {
    require(hashPattern.matches(clientCommit) && noncePattern.matches(clientNonce) && noncePattern.matches(serverNonce)) {
      "LAN_APPROVAL_INVALID_TRANSCRIPT"
    }
    return sha256Hex(
      JSONObject(context.toString())
        .put("type", "bc-lan-comparison-v1")
        .put("clientCommit", clientCommit)
        .put("clientNonce", clientNonce)
        .put("serverNonce", serverNonce),
    )
  }

  fun sas(transcriptHash: String): String {
    require(hashPattern.matches(transcriptHash)) { "LAN_APPROVAL_INVALID_TRANSCRIPT" }
    val bytes = ByteArray(4) { index -> transcriptHash.substring(index * 2, index * 2 + 2).toInt(16).toByte() }
    val value = ((bytes[0].toLong() and 0xff) shl 24) or
      ((bytes[1].toLong() and 0xff) shl 16) or
      ((bytes[2].toLong() and 0xff) shl 8) or
      (bytes[3].toLong() and 0xff)
    return (value % 1_000_000L).toString().padStart(6, '0')
  }

  fun requestPayload(action: String, sessionId: String, deviceId: String, fields: JSONObject = JSONObject()): JSONObject {
    require(action in setOf("hello", "reveal", "confirm", "status", "cancel")) { "LAN_APPROVAL_INVALID_ACTION" }
    require(sessionPattern.matches(sessionId) && devicePattern.matches(deviceId)) { "LAN_APPROVAL_INVALID_REQUEST" }
    val payload = JSONObject()
      .put("type", REQUEST_TYPE)
      .put("action", action)
      .put("sessionId", sessionId)
      .put("deviceId", deviceId)
      .put("requestNonce", randomNonce())
    fields.keys().forEach { key ->
      require(key !in setOf("type", "action", "sessionId", "deviceId", "requestNonce")) { "LAN_APPROVAL_INVALID_REQUEST" }
      payload.put(key, fields.get(key))
    }
    return payload
  }

  fun signedEnvelope(payload: JSONObject, signature: String): JSONObject {
    require(signature.isNotBlank() && !signature.startsWith("p256-sha256:")) { "LAN_APPROVAL_INVALID_SIGNATURE" }
    return JSONObject().put("payload", payload).put("signature", signature)
  }

  fun validateComparisonResponse(response: JSONObject, sessionId: String, transcriptHash: String, expiresAt: String) {
    require(response.optString("state") == "comparison" && response.optString("sessionId") == sessionId) {
      "LAN_APPROVAL_INVALID_STATE"
    }
    require(response.optString("expiresAt") == expiresAt && response.optString("transcriptHash") == transcriptHash) {
      "LAN_APPROVAL_TRANSCRIPT_MISMATCH"
    }
    require(!response.has("pairingBootstrap")) { "LAN_APPROVAL_SECRET_EARLY" }
  }

  fun validateStatusResponse(response: JSONObject, sessionId: String): String {
    require(response.optString("sessionId") == sessionId) { "LAN_APPROVAL_SESSION_MISMATCH" }
    val state = response.optString("state")
    require(state in setOf("committed", "comparison", "waiting_for_pc", "approved", "cancelled", "rejected", "expired")) {
      "LAN_APPROVAL_INVALID_STATE"
    }
    if (state != "approved") require(!response.has("pairingBootstrap")) { "LAN_APPROVAL_SECRET_EARLY" }
    return state
  }

  fun randomNonce(): String = PairedHubProtocol.base64Url(ByteArray(32).also(java.security.SecureRandom()::nextBytes))

  private fun sha256Hex(value: JSONObject): String = MessageDigest.getInstance("SHA-256")
    .digest(PairedHubProtocol.canonicalJson(value).toByteArray(Charsets.UTF_8))
    .joinToString("") { byte -> "%02x".format(byte) }
}

internal object LanApprovalAttemptPolicy {
  fun isCurrent(
    expectedGeneration: Long,
    currentGeneration: Long,
    expectedProfileFence: String?,
    currentProfileFence: String?,
  ): Boolean = expectedGeneration == currentGeneration && expectedProfileFence == currentProfileFence

  fun isCompletionCurrent(
    expectedApprovalEpoch: Long,
    currentApprovalEpoch: Long,
    attemptStillCurrent: Boolean,
    expectedGeneration: Long,
    currentGeneration: Long,
    profileMatches: Boolean,
  ): Boolean = expectedApprovalEpoch == currentApprovalEpoch && attemptStillCurrent &&
    expectedGeneration == currentGeneration && profileMatches
}
