package kr.co.bodyconditioner.charting.demo

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.net.URI
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.util.Base64
import java.util.Locale

internal object PairedHubProtocol {
  const val CONTRACT_VERSION = 1
  const val LOCAL_RESUME_PATH = "/auth/v1/local-resume"
  const val DEFAULT_STORE_ID = "STORE-DEFAULT"
  const val PAIRING_QR_V1_PREFIX = "bc-pair-v1."
  const val PAIRING_QR_PREFIX = PAIRING_QR_V1_PREFIX
  const val PAIRING_QR_V2_PREFIX = "bc-pair-v2."
  const val STORE_NETWORK_QR_PREFIX = "bc-edge-v1."
  const val PAIRING_QR_TYPE = "body-conditioner.synthetic-paired-tls-bootstrap"
  const val MAX_PAIRING_QR_CHARS = 8192
  const val MAX_PAIRING_QR_V2_CHARS = 512
  const val MAX_STORE_NETWORK_QR_CHARS = 640
  const val ANDROID_PACKAGE_STATUS_PATH = "/app/v1/android-package/status"
  const val ANDROID_PACKAGE_CHUNK_PATH = "/app/v1/android-package/chunk"
  const val ANDROID_TRIAL_PACKAGE_STATUS_PATH = "/app/v1/android-trial-package/status"
  const val ANDROID_TRIAL_PACKAGE_CHUNK_PATH = "/app/v1/android-trial-package/chunk"
  const val ANDROID_TRIAL_PACKAGE_RECHECK_PATH = "/app/v1/android-trial-package/recheck"
  const val ANDROID_PACKAGE_CHUNK_BYTES = 512 * 1024
  private const val MAX_PAIRING_QR_V2_TTL_SECONDS = 6 * 60L

  data class DeviceProfile(
    val endpoint: String,
    val realmId: String,
    val certDerBase64: String,
    val spkiSha256: String,
    val deviceId: String,
    val storeId: String,
  )

  data class PairingOffer(
    val raw: String,
    val pairingVersion: Int,
    val version: Int,
    val endpoint: URI,
    val realmId: String,
    val certDerBase64: String?,
    val spkiSha256: String,
    val codeId: String,
    val expiresAt: String,
    val syntheticDataOnly: Boolean,
  ) {
    fun certificate(): X509Certificate {
      val encodedDer = requireNotNull(certDerBase64) { "PAIRING_CERTIFICATE_REQUIRED" }
      val der = Base64.getDecoder().decode(encodedDer)
      val factory = CertificateFactory.getInstance("X.509")
      return factory.generateCertificate(ByteArrayInputStream(der)) as X509Certificate
    }
  }

  data class PairingBootstrap(
    val offer: PairingOffer,
    val pairingCode: String,
    val hubSpkiSha256: String,
    val expiresAt: String,
  )

  data class StoreNetwork(
    val ssid: String,
    val passphrase: String,
  )

  data class ScannedPairingBootstrap(
    val pairing: PairingBootstrap,
    val storeNetwork: StoreNetwork?,
  )

  data class RequestGrant(val authGrantId: String, val expiresAt: String)
  fun validateAndroidTrialStatus(status: JSONObject, observation: JSONObject, current: JSONObject, profile: DeviceProfile, expectedOfferId: String? = null) {
    fun same(a: JSONObject, b: JSONObject) = a.keys().asSequence().toSet() == b.keys().asSequence().toSet()
      && a.keys().asSequence().all { key -> a.get(key).toString() == b.get(key).toString() }
    require(status.getBoolean("ok") && status.getBoolean("available") && status.getBoolean("syntheticDataOnly")
      && !status.getBoolean("realCustomerDataAllowed")) { "ANDROID_UPDATE_TRIAL_EVIDENCE_INVALID" }
    val offerId = status.getString("offerId")
    require(offerId.isNotBlank() && offerId.length <= 255 && (expectedOfferId == null || expectedOfferId == offerId)) { "ANDROID_UPDATE_TRIAL_SELECTION_CHANGED" }
    val observed = observation.getJSONObject("native")
    require(observation.getString("schema") == "BC-ANDROID-UPDATE-OBSERVATION-1"
      && same(observed.getJSONObject("package"), current.getJSONObject("package"))
      && same(observed.getJSONObject("nativeFormats"), current.getJSONObject("nativeFormats"))
      && observed.getJSONArray("currentSignerSha256").toString() == current.getJSONArray("currentSignerSha256").toString()) { "ANDROID_RUNTIME_CONTEXT_CHANGED" }
    val metadata = status.getJSONObject("metadata")
    val evidence = status.getJSONObject("evidence")
    val request = status.getJSONObject("evidenceRequest")
    // The central store identity belongs to the authenticated headquarters
    // receipt; the paired profile has the local hub's separate store identity.
    // Bind both through the live, authenticated selected-target response.
    val target = status.getJSONObject("target")
    require(target.keys().asSequence().toSet() == setOf("realmId", "deviceId", "storeId", "centralStoreId")
      && target.getString("realmId") == profile.realmId && target.getString("deviceId") == profile.deviceId
      && target.getString("storeId") == profile.storeId) { "ANDROID_UPDATE_TRIAL_SELECTION_CHANGED" }
    require(evidence.getString("schema") == "BC-HQ-ANDROID-INSTALL-EVIDENCE-1"
      && request.getString("action") == "release.transfer.androidInstallEvidence"
      && target.getString("centralStoreId").isNotBlank() && request.getString("storeId") == target.getString("centralStoreId")
      && listOf("storeId", "requestId", "transferId", "receiveId", "jobId").all { request.getString(it) == evidence.getString(it) }) { "ANDROID_UPDATE_TRIAL_EVIDENCE_INVALID" }
    val apk = evidence.getJSONObject("androidPackage")
    val file = evidence.getJSONObject("apkFile")
    val signer = evidence.getString("expectedSignerSha256")
    require(listOf("packageId", "versionName", "versionCode").all { metadata.get(it).toString() == apk.get(it).toString() }
      && metadata.getLong("bytes") == file.getLong("bytes") && metadata.getString("sha256") == file.getString("sha256")
      && metadata.getString("signerSha256") == signer && apk.getString("declaredSignerSha256") == signer
      && apk.getString("packageId") == current.getJSONObject("package").getString("packageId")
      && apk.getLong("versionCode") > current.getJSONObject("package").getLong("versionCode")
      && current.getJSONArray("currentSignerSha256").length() == 1 && current.getJSONArray("currentSignerSha256").getString(0) == signer) { "ANDROID_UPDATE_TRIAL_EVIDENCE_INVALID" }
    val nativeFormats = evidence.getJSONObject("androidCompiledFormatVerification")
    val clientFormats = evidence.getJSONObject("androidClientFormatVerification")
    require(nativeFormats.getString("apkSha256") == file.getString("sha256") && clientFormats.getString("apkSha256") == file.getString("sha256")
      && same(nativeFormats.getJSONObject("formats"), current.getJSONObject("nativeFormats"))
      && same(clientFormats.getJSONObject("report").getJSONObject("formats"), observed.getJSONObject("clientFormats"))
      && same(observation.getJSONObject("rendererFormats"), observed.getJSONObject("clientFormats"))
      && observation.getLong("openedClinicDatabaseVersion") == observed.getJSONObject("clientFormats").getLong("clinicDatabase")) { "ANDROID_UPDATE_TRIAL_FORMATS_MISMATCH" }
  }
  data class AttributionGrant(
    val actorId: String,
    val attributionAuthGrantId: String,
    val expiresAt: String,
    val role: String,
    val deviceId: String,
    val realmId: String,
    val storeId: String,
  )

  fun parsePairingOffer(raw: String): PairingOffer {
    val encoded = raw.removePrefix("bc-hub-v1.").trim()
    val json = JSONObject(String(base64UrlDecode(encoded), Charsets.UTF_8))
    require(json.getInt("version") == CONTRACT_VERSION) { "PAIRING_OFFER_INVALID" }
    val endpoint = URI(json.getString("endpoint"))
    require(endpoint.scheme == "https") { "HTTPS_REQUIRED" }
    require(isPrivateOrLoopbackIpv4(endpoint.host ?: "")) { "PRIVATE_IPV4_REQUIRED" }
    val realmId = json.getString("realmId")
    require(realmId.startsWith("demo-")) { "DEMO_REALM_REQUIRED" }
    require(json.optBoolean("syntheticDataOnly", false)) { "SYNTHETIC_ONLY_REQUIRED" }
    require(!json.optBoolean("realCustomerDataAllowed", false)) { "REAL_CUSTOMER_DATA_DENIED" }
    return PairingOffer(
      raw = raw,
      pairingVersion = 1,
      version = json.getInt("version"),
      endpoint = endpoint,
      realmId = realmId,
      certDerBase64 = json.getString("certDerBase64"),
      spkiSha256 = normalizeFingerprint(json.getString("spkiSha256")),
      codeId = json.getString("codeId"),
      expiresAt = json.getString("expiresAt"),
      syntheticDataOnly = json.getBoolean("syntheticDataOnly"),
    )
  }

  fun parsePairingBootstrap(raw: String, now: Instant = Instant.now()): PairingBootstrap {
    val value = raw.trim()
    require(value.length <= MAX_PAIRING_QR_CHARS) { "QR_PAYLOAD_TOO_LARGE" }
    return when {
      value.startsWith(PAIRING_QR_V1_PREFIX) -> parsePairingBootstrapV1(value, now)
      value.startsWith(PAIRING_QR_V2_PREFIX) -> parsePairingBootstrapV2(value, now)
      else -> throw IllegalArgumentException("QR_PAYLOAD_INVALID")
    }
  }

  fun parseScannedPairingBootstrap(
    raw: String,
    now: Instant = Instant.now(),
  ): ScannedPairingBootstrap {
    val value = raw.trim()
    if (!value.startsWith(STORE_NETWORK_QR_PREFIX)) {
      return ScannedPairingBootstrap(
        pairing = parsePairingBootstrap(value, now),
        storeNetwork = null,
      )
    }
    require(value.length <= MAX_STORE_NETWORK_QR_CHARS) { "QR_PAYLOAD_TOO_LARGE" }
    val parts = value.removePrefix(STORE_NETWORK_QR_PREFIX).split('.')
    require(parts.size == 3 && parts.all(String::isNotBlank)) { "QR_PAYLOAD_INVALID" }
    val ssid = try {
      String(base64UrlDecode(parts[0]), Charsets.UTF_8)
    } catch (_: Exception) {
      throw IllegalArgumentException("QR_PAYLOAD_INVALID")
    }
    val passphrase = try {
      String(base64UrlDecode(parts[1]), Charsets.UTF_8)
    } catch (_: Exception) {
      throw IllegalArgumentException("QR_PAYLOAD_INVALID")
    }
    require(ssid.isNotBlank() && ssid.toByteArray(Charsets.UTF_8).size <= 32) {
      "STORE_WIFI_INVALID"
    }
    require(passphrase.length in 8..63 && passphrase.all { it.code in 0x20..0x7e }) {
      "STORE_WIFI_INVALID"
    }
    return ScannedPairingBootstrap(
      pairing = parsePairingBootstrap("${PAIRING_QR_V2_PREFIX}${parts[2]}", now),
      storeNetwork = StoreNetwork(ssid = ssid, passphrase = passphrase),
    )
  }

  private fun parsePairingBootstrapV1(value: String, now: Instant): PairingBootstrap {
    val encoded = value.removePrefix(PAIRING_QR_V1_PREFIX)
    val json = try {
      JSONObject(String(base64UrlDecode(encoded), Charsets.UTF_8))
    } catch (_: Exception) {
      throw IllegalArgumentException("QR_PAYLOAD_INVALID")
    }

    require(json.getInt("version") == CONTRACT_VERSION) { "QR_PAYLOAD_INVALID" }
    require(json.getString("type") == PAIRING_QR_TYPE) { "QR_PAYLOAD_INVALID" }
    require(json.optBoolean("syntheticDataOnly", false)) { "SYNTHETIC_ONLY_REQUIRED" }
    require(!json.optBoolean("realCustomerDataAllowed", false)) { "REAL_CUSTOMER_DATA_DENIED" }

    val pairingCode = json.getString("pairingCode").trim()
    require(pairingCode.matches(Regex("^\\d{8}$"))) { "INVALID_PAIRING_CODE" }
    val expiresAt = json.getString("expiresAt").trim()
    require(!isGrantExpired(expiresAt, now)) { "PAIRING_CODE_EXPIRED" }

    val offer = parsePairingOffer(json.getString("offer"))
    val hubSpkiSha256 = normalizeFingerprint(json.getString("hubSpkiSha256"))
    require(hubSpkiSha256 == offer.spkiSha256) { "FINGERPRINT_MISMATCH" }
    require(expiresAt == offer.expiresAt) { "QR_PAYLOAD_INVALID" }
    require(!isGrantExpired(offer.expiresAt, now)) { "PAIRING_CODE_EXPIRED" }

    return PairingBootstrap(
      offer = offer,
      pairingCode = pairingCode,
      hubSpkiSha256 = hubSpkiSha256,
      expiresAt = expiresAt,
    )
  }

  private fun parsePairingBootstrapV2(value: String, now: Instant): PairingBootstrap {
    require(value.length <= MAX_PAIRING_QR_V2_CHARS) { "QR_PAYLOAD_TOO_LARGE" }
    val encoded = value.removePrefix(PAIRING_QR_V2_PREFIX)
    val json = try {
      JSONObject(String(base64UrlDecode(encoded), Charsets.UTF_8))
    } catch (_: Exception) {
      throw IllegalArgumentException("QR_PAYLOAD_INVALID")
    }

    require(json.keys().asSequence().toSet() == setOf("v", "e", "r", "s", "i", "c", "x", "d")) { "QR_PAYLOAD_INVALID" }
    require(json.getInt("v") == 2) { "QR_PAYLOAD_INVALID" }
    require(json.getInt("d") == 1) { "SYNTHETIC_ONLY_REQUIRED" }

    val endpoint = validatePairingEndpoint(URI(json.getString("e")))
    val realmId = json.getString("r").trim()
    require(realmId.matches(Regex("^demo-[A-Za-z0-9_-]{1,64}$"))) { "DEMO_REALM_REQUIRED" }
    val hubSpkiSha256 = normalizeSpkiSha256Digest(json.getString("s"))
    val codeId = json.getString("i").trim()
    require(codeId.matches(Regex("^pair_[A-Za-z0-9_-]{1,128}$"))) { "PAIRING_CODE_INVALID" }
    val pairingCode = json.getString("c").trim()
    require(pairingCode.matches(Regex("^\\d{8}$"))) { "INVALID_PAIRING_CODE" }

    val expiry = Instant.ofEpochSecond(json.getLong("x"))
    require(expiry.isAfter(now)) { "PAIRING_CODE_EXPIRED" }
    require(!expiry.isAfter(now.plusSeconds(MAX_PAIRING_QR_V2_TTL_SECONDS))) { "QR_PAYLOAD_INVALID" }
    val expiresAt = expiry.toString()

    val offer = PairingOffer(
      raw = "",
      pairingVersion = 2,
      version = CONTRACT_VERSION,
      endpoint = endpoint,
      realmId = realmId,
      certDerBase64 = null,
      spkiSha256 = hubSpkiSha256,
      codeId = codeId,
      expiresAt = expiresAt,
      syntheticDataOnly = true,
    )

    return PairingBootstrap(
      offer = offer,
      pairingCode = pairingCode,
      hubSpkiSha256 = hubSpkiSha256,
      expiresAt = expiresAt,
    )
  }

  fun buildPairRegisterBody(
    rawOffer: String,
    offer: PairingOffer,
    pairingCode: String,
    publicKeyPem: String,
    displayedHubFingerprint: String,
    name: String,
  ): JSONObject {
    require(pairingCode.matches(Regex("^\\d{8}$"))) { "PAIRING_CODE_INVALID" }
    return JSONObject()
      .put("offer", rawOffer)
      .put("codeId", offer.codeId)
      .put("pairingCode", pairingCode)
      .put("publicKeyPem", publicKeyPem)
      .put("displayedHubFingerprint", normalizeFingerprint(displayedHubFingerprint))
      .put("platform", "android")
      .put("name", name)
  }

  fun buildPairRegisterBodyV2(
    offer: PairingOffer,
    pairingCode: String,
    publicKeyPem: String,
    name: String,
    deviceId: String? = null,
  ): JSONObject {
    require(offer.pairingVersion == 2) { "QR_PAYLOAD_INVALID" }
    require(pairingCode.matches(Regex("^\\d{8}$"))) { "PAIRING_CODE_INVALID" }
    val body = JSONObject()
      .put("version", 2)
      .put("endpoint", offer.endpoint.toString())
      .put("realmId", offer.realmId)
      .put("hubSpkiSha256", offer.spkiSha256)
      .put("codeId", offer.codeId)
      .put("pairingCode", pairingCode)
      .put("publicKeyPem", publicKeyPem)
      .put("expiresAt", offer.expiresAt)
      .put("platform", "android")
      .put("name", name)
      .put("syntheticDataOnly", true)
      .put("realCustomerDataAllowed", false)
    deviceId?.let {
      require(it.matches(Regex("^dev_[A-Za-z0-9_-]{8,128}$"))) { "INVALID_DEVICE" }
      body.put("deviceId", it)
    }
    return body
  }

  fun buildDeviceRecoveryProof(
    offer: PairingOffer,
    profile: DeviceProfile,
    publicKeyFingerprint: String,
    nonce: String,
  ): JSONObject = JSONObject()
    .put("version", 1)
    .put("type", "body-conditioner.device-recovery-registration")
    .put("realmId", profile.realmId)
    .put("storeId", profile.storeId)
    .put("deviceId", profile.deviceId)
    .put("hubSpkiSha256", offer.spkiSha256)
    .put("previousHubSpkiSha256", profile.spkiSha256)
    .put("publicKeyFingerprint", publicKeyFingerprint)
    .put("codeId", offer.codeId)
    .put("expiresAt", offer.expiresAt)
    .put("nonce", nonce)

  fun buildDeviceRecoveryBody(
    offer: PairingOffer,
    pairingCode: String,
    profile: DeviceProfile,
    publicKeyPem: String,
    publicKeyFingerprint: String,
    nonce: String,
    proofSignature: String,
    name: String,
  ): JSONObject {
    require(offer.pairingVersion == 2) { "QR_PAYLOAD_INVALID" }
    require(offer.realmId == profile.realmId) { "REALM_MISMATCH" }
    require(pairingCode.matches(Regex("^\\d{8}$"))) { "PAIRING_CODE_INVALID" }
    val proof = buildDeviceRecoveryProof(offer, profile, publicKeyFingerprint, nonce)
    return JSONObject()
      .put("version", 1)
      .put("endpoint", offer.endpoint.toString())
      .put("realmId", offer.realmId)
      .put("hubSpkiSha256", offer.spkiSha256)
      .put("codeId", offer.codeId)
      .put("pairingCode", pairingCode)
      .put("expiresAt", offer.expiresAt)
      .put("deviceId", profile.deviceId)
      .put("publicKeyPem", publicKeyPem)
      .put("platform", "android")
      .put("name", name)
      .put("proof", JSONObject().put("payload", proof))
      .put("proofSignature", "p256-sha256:$proofSignature")
      .put("syntheticDataOnly", true)
      .put("realCustomerDataAllowed", false)
  }

  fun buildAuthPublicResult(response: JSONObject, profile: DeviceProfile): JSONObject {
    val attribution = attributionGrant(response)
    validateGrantScope(
      label = "ATTRIBUTION_GRANT_SCOPE_MISMATCH",
      deviceId = attribution.deviceId,
      realmId = attribution.realmId,
      storeId = attribution.storeId,
      profile = profile,
    )
    require(attribution.role in setOf("therapist", "director", "hq")) { "ROLE_NOT_ALLOWED" }
    return JSONObject()
      .put("authenticated", true)
      .put("deviceId", profile.deviceId)
      .put("realmId", profile.realmId)
      .put("storeId", attribution.storeId)
      .put("actorId", attribution.actorId)
      .put("role", attribution.role)
      .put("attributionAuthGrantId", attribution.attributionAuthGrantId)
      .put("expiresAt", attribution.expiresAt)
      .put("syntheticDataOnly", true)
  }

  fun requestGrant(response: JSONObject, profile: DeviceProfile? = null): RequestGrant {
    val grant = response.getJSONObject("requestGrant")
    if (profile != null) {
      validateGrantScope(
        label = "REQUEST_GRANT_SCOPE_MISMATCH",
        deviceId = grant.getString("deviceId"),
        realmId = grant.getString("realmId"),
        storeId = grant.getString("storeId"),
        profile = profile,
      )
    }
    return RequestGrant(
      authGrantId = grant.getString("authGrantId"),
      expiresAt = grant.getString("expiresAt"),
    )
  }

  fun attributionGrant(response: JSONObject): AttributionGrant {
    val grant = response.getJSONObject("attributionGrant")
    return AttributionGrant(
      actorId = grant.getString("staffId"),
      attributionAuthGrantId = grant.getString("authGrantId"),
      expiresAt = grant.optString("expiresAt"),
      role = grant.getString("role"),
      deviceId = grant.getString("deviceId"),
      realmId = grant.getString("realmId"),
      storeId = grant.getString("storeId"),
    )
  }

  fun buildLocalResumeBody(
    profile: DeviceProfile,
    authorization: LocalOfflineAuthorization,
  ): JSONObject {
    require(authorization.deviceId == profile.deviceId) { "INVALID_OFFLINE_AUTHORIZATION" }
    require(authorization.realmId == profile.realmId) { "INVALID_OFFLINE_AUTHORIZATION" }
    require(authorization.storeId == profile.storeId) { "INVALID_OFFLINE_AUTHORIZATION" }
    return JSONObject()
      .put("contractVersion", CONTRACT_VERSION)
      .put("realmId", profile.realmId)
      .put("deviceId", profile.deviceId)
      .put("storeId", profile.storeId)
      .put("staffId", authorization.staffId)
      .put("offlineAuthorizationId", authorization.id)
      .put("resumeSecret", authorization.resumeSecret)
      .put("syntheticDataOnly", true)
  }

  fun validateLocalResumeResponse(
    response: JSONObject,
    profile: DeviceProfile,
    authorization: LocalOfflineAuthorization,
  ): RequestGrant {
    val grant = requestGrant(response, profile)
    val actor = response.getJSONObject("actor")
    require(actor.optBoolean("authenticated", false)) { "INVALID_OFFLINE_AUTHORIZATION" }
    require(actor.getString("id") == authorization.staffId) { "INVALID_OFFLINE_AUTHORIZATION" }
    require(actor.getString("role") == authorization.role) { "INVALID_OFFLINE_AUTHORIZATION" }
    require(actor.getString("storeId") == profile.storeId) { "INVALID_OFFLINE_AUTHORIZATION" }
    require(actor.optString("authorizationSource") == "paired-native-pin") { "INVALID_OFFLINE_AUTHORIZATION" }
    return grant
  }

  fun buildSyncPushBody(
    profile: DeviceProfile,
    requestActorId: String,
    requestAuthGrantId: String,
    lastPulledServerSeq: Long,
    operations: JSONArray,
    syncRequestId: String? = null,
  ): JSONObject {
    validateSyntheticSyncOperations(operations)
    val body = JSONObject()
      .put("contractVersion", CONTRACT_VERSION)
      .put("realmId", profile.realmId)
      .put("deviceId", profile.deviceId)
      .put("storeId", profile.storeId)
      .put("requestActorId", requestActorId)
      .put("requestAuthGrantId", requestAuthGrantId)
      .put("lastPulledServerSeq", lastPulledServerSeq.coerceAtLeast(0))
      .put("operations", operations)
    if (syncRequestId != null) body.put("syncRequestId", validateSyncRequestId(syncRequestId))
    return body
  }

  fun buildSyncPullBody(
    profile: DeviceProfile,
    requestActorId: String,
    requestAuthGrantId: String,
    cursor: JSONObject?,
    limit: Int,
    syncRequestProgress: JSONObject? = null,
  ): JSONObject {
    val afterServerSeq = cursor?.optLong("afterServerSeq", cursor.optLong("nextAfterServerSeq", 0)) ?: 0
    val highWatermark: Any = if (
      cursor != null &&
      cursor.has("highWatermarkServerSeq") &&
      !cursor.isNull("highWatermarkServerSeq")
    ) {
      cursor.optLong("highWatermarkServerSeq", 0).coerceAtLeast(0)
    } else {
      JSONObject.NULL
    }
    val body = JSONObject()
      .put("contractVersion", CONTRACT_VERSION)
      .put("realmId", profile.realmId)
      .put("deviceId", profile.deviceId)
      .put("storeId", profile.storeId)
      .put("requestActorId", requestActorId)
      .put("requestAuthGrantId", requestAuthGrantId)
      .put("afterServerSeq", afterServerSeq.coerceAtLeast(0))
      .put("limit", limit.coerceIn(1, 500))
      .put("highWatermarkServerSeq", highWatermark)
    if (syncRequestProgress != null) {
      body.put("syncRequestProgress", validateSyncRequestProgress(syncRequestProgress))
    }
    return body
  }

  private fun validateSyncRequestId(raw: String): String {
    val value = raw
    require(value.length in 1..160 && value.all {
      it.code in 'A'.code..'Z'.code
        || it.code in 'a'.code..'z'.code
        || it.code in '0'.code..'9'.code
        || it in setOf('-', '.', '_', '~')
    }) { "INVALID_REQUEST" }
    return value
  }

  private fun validateSyncRequestProgress(raw: JSONObject): JSONObject {
    val fields = setOf(
      "requestId", "phase", "pendingCount", "failedCount", "receivedCount",
      "appliedThroughServerSeq", "applyStatus",
    )
    require(raw.keys().asSequence().toSet() == fields) { "INVALID_REQUEST" }
    val phase = raw.getString("phase")
    val applyStatus = raw.getString("applyStatus")
    require(phase in setOf("received", "completed")) { "INVALID_REQUEST" }
    require(applyStatus in setOf("success", "failed")) { "INVALID_REQUEST" }
    for (field in listOf("pendingCount", "failedCount", "receivedCount", "appliedThroughServerSeq")) {
      val value = raw.get(field)
      require(value is Number) { "INVALID_REQUEST" }
      val numeric = value.toDouble()
      require(
        numeric.isFinite()
          && numeric >= 0
          && numeric <= 9_007_199_254_740_991.0
          && numeric == kotlin.math.floor(numeric)
      ) { "INVALID_REQUEST" }
    }
    return JSONObject(canonicalJson(raw))
      .put("requestId", validateSyncRequestId(raw.getString("requestId")))
  }

  fun buildStaffDirectoryBody(
    profile: DeviceProfile,
    unpairConfirmationPending: Boolean = false,
    networkCleanupPending: Boolean = false,
  ): JSONObject {
    // Login choices precede staff authentication. Only the registered device's
    // signed request may authorize this minimal directory, never a staff grant.
    require(!networkCleanupPending) { "STORE_WIFI_SUGGESTION_CLEANUP_FAILED" }
    require(!unpairConfirmationPending) { "UNPAIR_CONFIRMATION_PENDING" }
    require(
      profile.realmId.startsWith("demo-") &&
        profile.deviceId.isNotBlank() && profile.storeId.isNotBlank()
    ) { "PROFILE_INCOMPLETE" }
    return JSONObject()
      .put("contractVersion", CONTRACT_VERSION)
      .put("realmId", profile.realmId)
      .put("deviceId", profile.deviceId)
      .put("storeId", profile.storeId)
      .put("syntheticDataOnly", true)
      .put("realCustomerDataAllowed", false)
  }

  fun buildEditSessionBody(
    profile: DeviceProfile,
    requestAuthGrantId: String,
    request: JSONObject,
  ): JSONObject {
    validateEditSessionRequest(request)
    return JSONObject()
      .put("contractVersion", CONTRACT_VERSION)
      .put("realmId", profile.realmId)
      .put("deviceId", profile.deviceId)
      .put("storeId", profile.storeId)
      .put("requestAuthGrantId", requestAuthGrantId)
      .put("request", request)
      .put("syntheticDataOnly", true)
      .put("realCustomerDataAllowed", false)
  }

  fun buildAndroidPackageStatusBody(
    profile: DeviceProfile,
    requestActorId: String,
    requestAuthGrantId: String,
  ): JSONObject {
    return JSONObject()
      .put("contractVersion", CONTRACT_VERSION)
      .put("realmId", profile.realmId)
      .put("deviceId", profile.deviceId)
      .put("storeId", profile.storeId)
      .put("requestActorId", requestActorId)
      .put("requestAuthGrantId", requestAuthGrantId)
      .put("syntheticDataOnly", true)
      .put("realCustomerDataAllowed", false)
  }

  fun buildAndroidPackageChunkBody(
    profile: DeviceProfile,
    requestActorId: String,
    requestAuthGrantId: String,
    packageId: String,
    versionCode: Long,
    index: Long,
  ): JSONObject {
    require(packageId == "kr.co.bodyconditioner.charting.demo.debug" || packageId == "kr.co.bodyconditioner.charting.demo") {
      "ANDROID_UPDATE_PACKAGE_MISMATCH"
    }
    require(versionCode > 0) { "ANDROID_UPDATE_VERSION_INVALID" }
    require(index >= 0) { "ANDROID_UPDATE_CHUNK_INVALID" }
    return JSONObject()
      .put("contractVersion", CONTRACT_VERSION)
      .put("realmId", profile.realmId)
      .put("deviceId", profile.deviceId)
      .put("storeId", profile.storeId)
      .put("requestActorId", requestActorId)
      .put("requestAuthGrantId", requestAuthGrantId)
      .put("packageId", packageId)
      .put("versionCode", versionCode)
      .put("index", index)
      .put("limit", ANDROID_PACKAGE_CHUNK_BYTES)
      .put("syntheticDataOnly", true)
      .put("realCustomerDataAllowed", false)
  }

  fun buildUnpairBody(profile: DeviceProfile, staffId: String, pin: String, reason: String): JSONObject {
    return JSONObject()
      .put("realmId", profile.realmId)
      .put("deviceId", profile.deviceId)
      .put("staffId", staffId)
      .put("pin", pin)
      .put("reason", reason)
  }

  fun buildSignedRequest(
    profile: DeviceProfile,
    path: String,
    body: JSONObject,
    nonce: String,
    timestamp: String,
    signature: String,
  ): JSONObject {
    return JSONObject()
      .put("deviceId", profile.deviceId)
      .put("requestRealmId", profile.realmId)
      .put("nonce", nonce)
      .put("timestamp", timestamp)
      .put("method", "POST")
      .put("path", path)
      .put("bodySha256", bodySha256(body))
      .put("signature", signature)
  }

  fun canonicalSignedRequest(
    deviceId: String,
    realmId: String,
    nonce: String,
    timestamp: String,
    method: String,
    path: String,
    bodySha256: String,
  ): String {
    return listOf(
      "deviceId:$deviceId",
      "realmId:$realmId",
      "nonce:$nonce",
      "timestamp:$timestamp",
      "method:$method",
      "path:$path",
      "bodySha256:$bodySha256",
    ).joinToString("\n")
  }

  fun signedEnvelope(request: JSONObject, body: JSONObject): JSONObject {
    return JSONObject().put("request", request).put("body", body)
  }

  fun bodySha256(body: JSONObject): String {
    return "sha256:${sha256Base64Url(canonicalJson(body).toByteArray(Charsets.UTF_8))}"
  }

  fun canonicalJson(value: Any?): String {
    return when (value) {
      null, JSONObject.NULL -> "null"
      is Boolean -> value.toString()
      is Number -> canonicalNumber(value)
      is String -> EcmaCanonicalJson.quote(value)
      is JSONArray -> {
        val items = (0 until value.length()).joinToString(",") { canonicalJson(value.get(it)) }
        "[$items]"
      }
      is JSONObject -> {
        val keys = value.keys().asSequence().toList().sorted()
        val body = keys.joinToString(",") { key ->
          EcmaCanonicalJson.quote(key) + ":" + canonicalJson(value.get(key))
        }
        "{$body}"
      }
      else -> EcmaCanonicalJson.quote(value.toString())
    }
  }

  fun spkiSha256(certificate: X509Certificate): String {
    return "sha256:${sha256Base64Url(certificate.publicKey.encoded)}"
  }

  fun canonicalNumber(value: Number): String = EcmaCanonicalJson.number(value)

  fun sha256Base64Url(bytes: ByteArray): String {
    return base64Url(MessageDigest.getInstance("SHA-256").digest(bytes))
  }

  fun base64Url(bytes: ByteArray): String {
    return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
  }

  fun base64UrlDecode(value: String): ByteArray {
    return Base64.getUrlDecoder().decode(value)
  }

  fun normalizeFingerprint(value: String): String {
    val compact = value.trim().replace(" ", "")
    return if (compact.startsWith("sha256:", ignoreCase = true)) {
      "sha256:${compact.substringAfter(":")}"
    } else {
      "sha256:$compact"
    }
  }

  fun normalizeSpkiSha256Fingerprint(value: String): String {
    val normalized = normalizeFingerprint(value)
    require(normalized.matches(Regex("^sha256:[A-Za-z0-9_-]{43}$"))) { "FINGERPRINT_INVALID" }
    return normalized
  }

  private fun normalizeSpkiSha256Digest(value: String): String {
    val digest = value.trim()
    require(digest.matches(Regex("^[A-Za-z0-9_-]{43}$"))) { "FINGERPRINT_INVALID" }
    return "sha256:$digest"
  }

  fun isJsonContentType(contentType: String): Boolean {
    return contentType.lowercase(Locale.ROOT).substringBefore(";").trim() == "application/json"
  }

  fun isGrantExpired(expiresAt: String, now: Instant = Instant.now()): Boolean {
    if (expiresAt.isBlank()) return true
    return try {
      !Instant.parse(expiresAt).isAfter(now)
    } catch (_: Exception) {
      true
    }
  }

  fun localDiscoveryCandidates(
    localHost: String,
    preferredHost: String? = null,
    prefixLength: Int = 24,
    discoveredHosts: List<String> = emptyList(),
  ): List<String> {
    val local = requireNotNull(ipv4Parts(localHost)) { "PRIVATE_IPV4_REQUIRED" }
    require(isPrivateOrLoopbackIpv4(localHost) && local[0] != 127) { "PRIVATE_IPV4_REQUIRED" }
    require(prefixLength in 1..32) { "PRIVATE_IPV4_REQUIRED" }
    fun numeric(parts: List<Int>): Long = parts.fold(0L) { value, octet -> (value shl 8) or octet.toLong() }
    fun mask(bits: Int): Long = (0xffff_ffffL shl (32 - bits)) and 0xffff_ffffL
    fun host(value: Long): String = (3 downTo 0).joinToString(".") { ((value shr (it * 8)) and 255).toString() }
    val localNumber = numeric(local)
    val network = localNumber and mask(prefixLength)
    val broadcast = network or (0xffff_ffffL xor mask(prefixLength))
    val candidates = linkedSetOf<String>()
    fun add(value: String?) {
      val parts = ipv4Parts(value ?: "") ?: return
      val normalized = parts.joinToString(".")
      if (!isPrivateOrLoopbackIpv4(normalized) || parts[0] == 127 || parts == local) return
      val address = numeric(parts)
      if (prefixLength < 31 && (address == network || address == broadcast)) return
      candidates.add(normalized)
    }
    // A saved private PC may remain routed through another AP/subnet. It is a
    // candidate, not trusted by reachability: every probe still pins its SPKI.
    add(preferredHost)
    discoveredHosts.take(3).forEach(::add)
    // An incomplete UDP reply must not suppress fallback. Bound the speculative
    // sweep to one /24 window, clipped to the actual link prefix (e.g. /26).
    // Broader LANs use UDP/direct saved hosts, never an unbounded /16 sweep.
    val windowMask = mask(maxOf(prefixLength, 24))
    val first = localNumber and windowMask
    val last = first or (0xffff_ffffL xor windowMask)
    for (address in first..last) add(host(address))
    return candidates.take(256)
  }

  // This is transport validation, not the public allowlist. Rust owns the
  // exact work codes; a safe unknown candidate is rejected there as generic.
  fun workPublicErrorCandidate(raw: String): String? {
    val code = raw.trim().uppercase(Locale.ROOT)
    if (code.length !in 1..110 || !code.all { it in 'A'..'Z' || it in '0'..'9' || it == '_' }) return null
    return code.takeIf {
      it.startsWith("HQ_STORE_WORK_ENTITLEMENT_") || it.startsWith("HQ_STORE_BUSINESS_VERIFICATION_")
        || it.startsWith("HQ_STORE_DEVICE_LIMIT_")
    }
  }

  // Queue persistence keeps a work candidate until the command-specific Rust
  // status boundary decides whether it is public. This does not authorize it.
  fun queuedErrorCode(raw: String): String? = allowlistedErrorCode(raw) ?: workPublicErrorCandidate(raw)

  // The chart queue historically retains HTTP_n for unrecognized server
  // codes. Keep that fallback beside a bounded work candidate in the existing
  // string field; only Rust may turn it into a public lastErrorCode.
  fun queuedWorkHttpError(code: String, status: Int?): String? {
    val candidate = workPublicErrorCandidate(code) ?: return null
    if (status == null || status !in 100..599 || status in 200..299) return null
    return "__bcNativeWorkHttpError:1:$status:$candidate"
  }

  fun workPublicErrorEnvelope(raw: String): JSONObject? {
    val code = workPublicErrorCandidate(raw) ?: return null
    return JSONObject().put("__bcNativePublicError", JSONObject()
      .put("version", 1).put("family", "store-work").put("code", code))
  }

  fun allowlistedErrorCode(errorCode: String, path: String? = null, httpStatus: Int? = null): String? {
    if (path == "/staff/v1/field" || path == "/staff/v2/field") return when (httpStatus) {
      401, 403 -> errorCode.takeIf { it in setOf("DEVICE_REVOKED","FIELD_LOGIN_FAILED","FIELD_ACCESS_DENIED","ASSIGNED_CHART_DENIED","FIELD_MEMBER_MISMATCH") }
      400 -> errorCode.takeIf { it in setOf("INVALID_ASSIGNED_REQUEST","INVALID_ASSIGNED_DRAWING") }
      409 -> errorCode.takeIf { it in setOf("FIELD_BUSY","ASSIGNED_IMPORT_CONFLICT") }
      503 -> errorCode.takeIf { it == "ASSIGNED_IMPORT_UNCONFIRMED" }
      413 -> errorCode.takeIf { it in setOf("RESPONSE_TOO_LARGE","ASSIGNED_IMPORT_TOO_LARGE","REQUEST_TOO_LARGE") }
      429 -> errorCode.takeIf { it == "PIN_LOCKED" }
      else -> null
    }
    // Only the pinned chart endpoint can explicitly withdraw this assignment.
    // Exception messages, local timeouts and unrelated HTTP failures are not a denial.
    if (errorCode == "ASSIGNED_CHART_DENIED") {
      return errorCode.takeIf { path == "/charts/v1/live" && httpStatus == 403 }
    }
    val normalized = errorCode.trim().uppercase(Locale.ROOT)
    if (path == "/charts/v1/live" && normalized == "DEVICE_REVOKED") {
      return errorCode.takeIf { it == normalized && (httpStatus == 401 || httpStatus == 403) }
    }
    return when (normalized) {
      "ANDROID_INSTALL_RECORD_INVALID",
      "ANDROID_INSTALL_RECORD_UNAVAILABLE",
      "ANDROID_INSTALL_STORAGE_CHANGED",
      "ANDROID_INSTALL_DEVICE_CHANGED",
      "ANDROID_INSTALL_FORMATS_CHANGED",
      "ANDROID_INSTALL_OBSERVATION_UNAVAILABLE",
      "ANDROID_INSTALL_RESTART_REQUIRED",
      "ANDROID_INSTALL_PREVIOUS_VERSION",
      "ANDROID_INSTALL_SIGNER_CHANGED",
      "ANDROID_INSTALL_APK_CHANGED",
      "ANDROID_INSTALL_CANDIDATE_OBSERVED",

      "ANDROID_RUNTIME_CONTEXT_CHANGED",
      "ANDROID_UPDATE_TRIAL_EVIDENCE_INVALID",
      "ANDROID_UPDATE_TRIAL_SELECTION_CHANGED",
      "ANDROID_UPDATE_TRIAL_FORMATS_MISMATCH",
      "ANDROID_UPDATE_CURRENT_SIGNER_MISMATCH",
      "ANDROID_UPDATE_TRANSFER_IN_PROGRESS",
      "ANDROID_TRIAL_INVALID_REQUEST",
      "ANDROID_TRIAL_UNAVAILABLE",
      "ANDROID_TRIAL_NOT_SELECTED",
      "ANDROID_TRIAL_DEVICE_CHANGED",
      "ANDROID_TRIAL_CANDIDATE_CHANGED",
      "ANDROID_TRIAL_SELECTION_CHANGED",
      "ANDROID_TRIAL_CLOSED",
      "ANDROID_TRIAL_STORAGE_CHANGED",
      "ANDROID_TRIAL_OPERATION_CHANGED",
      "ANDROID_TRIAL_CONFIGURATION_REQUIRED",
      "ANDROID_TRIAL_CLIENT_FORMATS_REQUIRED",

      "HQ_STORE_TRIAL_INVALID", "HQ_STORE_TRIAL_INVALID_RESPONSE", "HQ_STORE_TRIAL_SCOPE_CHANGED", "HQ_STORE_TRIAL_STALE",
      "HQ_STORE_TRIAL_DIRECTOR_REQUIRED", "HQ_STORE_TRIAL_PROOF_EXPIRED", "HQ_STORE_TRIAL_SIGNATURE_INVALID", "HQ_STORE_PAID_CONFIRMATION_PENDING",
      "HQ_AUTHORITY_LINK_REQUIRED", "HQ_DIRECTORY_NOT_CONFIGURED", "HQ_SOURCE_AUTHORITY_CHANGED", "HQ_SOURCE_DEVICE_CHANGED",
      "INVALID_BENEFIT_REQUEST",
      "BENEFIT_SESSION_CHANGED",
      "BENEFIT_CURRENT_SESSION_REQUIRED",
      "BENEFIT_EXCHANGE_FAILED",
      "BENEFIT_REVIEW_CHANGED", "INVALID_BENEFIT_RESOLUTION", "BENEFIT_RESOLUTION_ID_REUSED", "BENEFIT_RESOLUTION_AUTH_REQUIRED",
      "APPOINTMENT_EXCHANGE_FAILED", "APPOINTMENT_SERVICE_UNAVAILABLE", "APPOINTMENT_AUTHOR_REQUIRED", "INVALID_APPOINTMENT_REQUEST", "INVALID_APPOINTMENT_RESPONSE", "APPOINTMENT_AUTH_REQUIRED", "APPOINTMENT_DEPENDENCY_PENDING",
      "APPOINTMENT_PAGE_EXPIRED", "APPOINTMENT_PAGE_INVALID", "APPOINTMENT_ITEM_TOO_LARGE", "APPOINTMENT_SNAPSHOT_TOO_LARGE", "APPOINTMENT_OPERATION_TOO_LARGE",
      "APPOINTMENT_QUEUE_SCOPE_MISMATCH", "APPOINTMENT_QUEUE_ORIGINAL_CHANGED", "APPOINTMENT_QUEUE_ACK_INVALID", "APPOINTMENT_QUEUE_ATTEMPT_CHANGED",
      "APPOINTMENT_QUEUE_CAPACITY_REACHED", "APPOINTMENT_QUEUE_STORAGE_INVALID", "APPOINTMENT_QUEUE_STORAGE_AUTH_FAILED", "APPOINTMENT_QUEUE_STORAGE_FAILED",
      "BENEFIT_QUEUE_SCOPE_MISMATCH",
      "BENEFIT_QUEUE_ORIGINAL_CHANGED",
      "BENEFIT_QUEUE_ACK_INVALID",
      "BENEFIT_QUEUE_ATTEMPT_CHANGED",
      "BENEFIT_QUEUE_CAPACITY_REACHED",
      "BENEFIT_QUEUE_STORAGE_INVALID",
      "BENEFIT_QUEUE_STORAGE_AUTH_FAILED",
      "BENEFIT_QUEUE_STORAGE_FAILED",
      "BENEFIT_REQUEST_TOO_LARGE",
      "BENEFIT_RESPONSE_TOO_LARGE",
      "BENEFIT_RESPONSE_INVALID",
      "BENEFIT_CUSTOMER_NOT_READY",
      "BENEFIT_SERVICE_UNAVAILABLE",
      "BENEFIT_DEVICE_AUTHORIZATION_REQUIRED",
      "BENEFIT_AUTHORIZATION_REQUIRED",
      "BENEFIT_SOURCE_CHANGED",
      "BENEFIT_SOURCE_REQUIRED",
      "INVALID_PIN",
      "PIN_LOCKED",
      "INVALID_PAIRING_CODE",
      "PAIRING_CODE_EXPIRED",
      "PAIRING_CODE_USED",
      "PAIRING_CODE_LOCKED",
      "PAIRING_CODE_CANCELLED",
      "QR_SCAN_CANCELLED",
      "QR_SCANNER_UNAVAILABLE",
      "QR_PAYLOAD_INVALID",
      "QR_PAYLOAD_TOO_LARGE",
      "PAIRING_IN_PROGRESS",
      "STORE_WIFI_INVALID",
      "STORE_WIFI_PERMISSION_REQUIRED",
      "STORE_WIFI_PERMISSION_DENIED",
      "STORE_WIFI_PERMISSION_PERMANENTLY_DENIED",
      "STORE_WIFI_MANIFEST_PERMISSION_MISSING",
      "STORE_WIFI_RUNTIME_PERMISSION_MISSING",
      "STORE_WIFI_PLATFORM_RESTRICTED",
      "STORE_WIFI_SECURITY",
      "STORE_WIFI_UNSUPPORTED",
      "STORE_WIFI_REQUEST_FAILED",
      "STORE_WIFI_TIMEOUT",
      "STORE_WIFI_REJECTED",
      "PAIRING_PERMISSION_DENIED",
      "PAIRING_PERMISSION_PERMANENTLY_DENIED",
      "PAIRING_PERMISSION_SECURITY",
      "PERMISSION_SETTINGS_UNAVAILABLE",
      "BLUETOOTH_GATT_CONNECT_FAILED",
      "BLUETOOTH_GATT_SERVICE_FAILED",
      "BLUETOOTH_GATT_PAYLOAD_FAILED",
      "BLUETOOTH_GATT_PAYLOAD_INVALID",
      "BLUETOOTH_GATT_AUTHENTICATION_REQUIRED",
      "LAN_APPROVAL_FAILED",
      "LAN_APPROVAL_INVALID_ACTION",
      "LAN_APPROVAL_INVALID_REQUEST",
      "LAN_APPROVAL_INVALID_RESPONSE",
      "LAN_APPROVAL_NOT_OPEN",
      "LAN_APPROVAL_IN_PROGRESS",
      "LAN_APPROVAL_CANDIDATE_NOT_FOUND",
      "LAN_APPROVAL_SESSION_NOT_FOUND",
      "LAN_APPROVAL_SESSION_MISMATCH",
      "LAN_APPROVAL_ATTEMPT_SUPERSEDED",
      "LAN_APPROVAL_PROTOCOL_MISMATCH",
      "LAN_APPROVAL_ENDPOINT_MISMATCH",
      "LAN_APPROVAL_REALM_MISMATCH",
      "LAN_APPROVAL_SPKI_MISMATCH",
      "LAN_APPROVAL_COMMIT_MISMATCH",
      "LAN_APPROVAL_TRANSCRIPT_MISMATCH",
      "LAN_APPROVAL_INVALID_TRANSCRIPT",
      "LAN_APPROVAL_INVALID_NONCE",
      "LAN_APPROVAL_INVALID_SIGNATURE",
      "LAN_APPROVAL_INVALID_KEY",
      "LAN_APPROVAL_INVALID_MODE",
      "LAN_APPROVAL_INVALID_STATE",
      "LAN_APPROVAL_SECRET_EARLY",
      "LAN_APPROVAL_COMPARISON_REJECTED",
      "LAN_APPROVAL_CANCELLED",
      "LAN_APPROVAL_REJECTED",
      "LAN_APPROVAL_EXPIRED",
      "LAN_APPROVAL_NOT_READY",
      "LAN_APPROVAL_ALREADY_COMPLETED",
      "LAN_APPROVAL_BOOTSTRAP_MISMATCH",
      "WIFI_REQUIRED",
      "HUB_UNREACHABLE",
      "LOCAL_NETWORK_PERMISSION_REQUIRED",
      "DEVICE_SECURITY_FAILED",
      "INVALID_REQUEST",
      "FINGERPRINT_MISMATCH",
      "FINGERPRINT_INVALID",
      "DEVICE_REVOKED",
      "DEVICE_NOT_FOUND",
      "DEVICE_SESSION_MISMATCH",
      "DEVICE_RECOVERY_CONFIRMATION_REQUIRED",
      "DEVICE_RECOVERY_IDENTITY_CONFLICT",
      "RECOVERY_PROFILE_INVALID",
      "AUTHORITY_RECOVERY_REVIEW_REQUIRED",
      "REQUEST_EXPIRED",
      "SESSION_EXPIRED",
      "INVALID_SESSION",
      "INVALID_AUTH_GRANT",
      "AUTH_GRANT_EXPIRED",
      "INVALID_OFFLINE_AUTHORIZATION",
      "LOCAL_CREDENTIAL_UNAVAILABLE",
      "LOCAL_AUTH_FAILED",
      "LOCAL_RESUME_FAILED",
      "AUTH_SESSION_SUPERSEDED",
      "LOGOUT_PENDING",
      "ROLE_NOT_ALLOWED",
      "PROFILE_INCOMPLETE",
      "UNPAIR_CONFIRMATION_PENDING",
      "STORE_WIFI_SUGGESTION_CLEANUP_FAILED",
      "STAFF_DIRECTORY_FAILED",
      "MANAGE_STAFF_FAILED",
      "EDIT_SESSION_FAILED",
      "LEASE_CONFLICT",
      "LEASE_NOT_FOUND",
      "ANDROID_UPDATE_UNAVAILABLE",
      "ANDROID_UPDATE_FAILED",
      "ANDROID_UPDATE_PACKAGE_MISMATCH",
      "ANDROID_UPDATE_VERSION_INVALID",
      "ANDROID_UPDATE_SIGNER_MISMATCH",
      "ANDROID_UPDATE_HASH_MISMATCH",
      "ANDROID_UPDATE_CHUNK_INVALID",
      "ANDROID_UPDATE_INSTALL_PERMISSION_REQUIRED",
      "SYNC_PUSH_FAILED",
      "SYNC_PULL_FAILED",
      "REALM_MISMATCH",
      "SIGNATURE_INVALID" -> normalized
      else -> null
    }
  }

  fun validateEditSessionRequest(request: JSONObject) {
    val allowed = setOf(
      "action",
      "customerId",
      "recordKind",
      "recordId",
      "leaseId",
      "generation",
      "acknowledgedOperationId",
    )
    require(request.keys().asSequence().all { it in allowed }) { "INVALID_REQUEST" }
    val action = request.optString("action")
    require(action in setOf("presence", "acquire", "heartbeat", "request-handoff", "release")) {
      "INVALID_REQUEST"
    }
    require(request.optString("customerId").isNotBlank()) { "INVALID_REQUEST" }
    require(request.optString("recordId").isNotBlank()) { "INVALID_REQUEST" }
    require(request.optString("recordKind") in setOf("careRecord", "chartSession")) {
      "INVALID_REQUEST"
    }
    if (action in setOf("heartbeat", "request-handoff", "release")) {
      require(request.optString("leaseId").isNotBlank()) { "INVALID_REQUEST" }
    }
    if (request.has("generation") && !request.isNull("generation")) {
      require(request.optLong("generation", -1) >= 0) { "INVALID_REQUEST" }
    }
  }

  private fun validateSyntheticSyncOperations(operations: JSONArray) {
    require(operations.length() <= 100) { "TOO_MANY_OPERATIONS" }
    for (index in 0 until operations.length()) {
      val operation = operations.getJSONObject(index)
      val payload = operation.optJSONObject("payload") ?: JSONObject()
      require(payload.optBoolean("synthetic", false)) { "SYNTHETIC_PAYLOAD_REQUIRED" }
      when (operation.optString("storeName")) {
        "programs" -> Unit
        "customerWorkspaces" -> validateSyntheticCustomerWorkspaceOperation(operation, payload)
        else -> throw IllegalArgumentException("STORE_NOT_ALLOWED")
      }
    }
  }

  private fun validateSyntheticCustomerWorkspaceOperation(operation: JSONObject, payload: JSONObject) {
    val recordId = operation.optString("recordId")
    val payloadId = payload.optString("id")
    val generatedTrial = recordId.matches(Regex("^BC-SYNTH-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"))
    require(generatedTrial || isEnrolledDemoCustomerWorkspace(recordId, payload)) {
      "SYNTHETIC_CUSTOMER_WORKSPACE_ID_REQUIRED"
    }
    require(payloadId == recordId) { "SYNTHETIC_CUSTOMER_WORKSPACE_ID_MISMATCH" }
  }

  private fun isEnrolledDemoCustomerWorkspace(recordId: String, payload: JSONObject): Boolean {
    if (!recordId.matches(Regex("^BC-[0-9]{6}-[A-Za-z0-9-]{1,80}$"))) return false
    val customer = payload.optJSONObject("customer") ?: return false
    val enrollment = customer.optJSONObject("syncEnrollment") ?: return false
    val fields = setOf("kind", "version", "actorId", "deviceId", "confirmedAt", "sourceCustomerId")
    fun validIdentity(key: String): Boolean {
      val value = enrollment.opt(key) as? String ?: return false
      return value.isNotEmpty() && value.length <= 128 && value.trim() == value
    }
    return customer.opt("id") == recordId && customer.opt("synthetic") == true &&
      customer.opt("syncScope") == "customerWorkspaces" &&
      enrollment.keys().asSequence().toSet() == fields &&
      enrollment.opt("kind") == "confirmed-demo" && enrollment.opt("version") == 1 &&
      enrollment.opt("sourceCustomerId") == recordId &&
      validIdentity("actorId") && validIdentity("deviceId") &&
      isEnrollmentTimestamp(enrollment.opt("confirmedAt") as? String ?: "")
  }

  private fun isEnrollmentTimestamp(value: String): Boolean {
    val match = Regex("^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\\.[0-9]{1,3})?(?:Z|([+-])([0-9]{2}):([0-9]{2}))$")
      .matchEntire(value) ?: return false
    return runCatching {
      val fields = match.groupValues
      LocalDate.of(fields[1].toInt(), fields[2].toInt(), fields[3].toInt())
      LocalTime.of(fields[4].toInt(), fields[5].toInt(), fields[6].toInt())
      fields[7].isEmpty() || (fields[8].toInt() <= 23 && fields[9].toInt() <= 59)
    }.getOrDefault(false)
  }

  private fun validateGrantScope(
    label: String,
    deviceId: String,
    realmId: String,
    storeId: String,
    profile: DeviceProfile,
  ) {
    require(deviceId == profile.deviceId) { label }
    require(realmId == profile.realmId) { label }
    require(storeId == profile.storeId) { label }
  }

  private fun isPrivateOrLoopbackIpv4(host: String): Boolean {
    val parts = ipv4Parts(host) ?: return false
    return parts[0] == 10 ||
      parts[0] == 127 ||
      (parts[0] == 172 && parts[1] in 16..31) ||
      (parts[0] == 192 && parts[1] == 168)
  }

  private fun ipv4Parts(host: String): List<Int>? {
    val chunks = host.split(".")
    if (chunks.size != 4) return null
    val parts = chunks.map { it.toIntOrNull() ?: return null }
    return parts.takeIf { values -> values.all { it in 0..255 } }
  }

  private fun validatePairingEndpoint(endpoint: URI): URI {
    require(endpoint.scheme == "https") { "HTTPS_REQUIRED" }
    require(endpoint.userInfo == null && endpoint.rawQuery == null && endpoint.rawFragment == null) { "QR_PAYLOAD_INVALID" }
    require(endpoint.rawPath.isNullOrBlank() || endpoint.rawPath == "/") { "QR_PAYLOAD_INVALID" }
    require(endpoint.port in 1..65535) { "QR_PAYLOAD_INVALID" }
    require(isPrivateOrLoopbackIpv4(endpoint.host ?: "")) { "PRIVATE_IPV4_REQUIRED" }
    return endpoint
  }
}
