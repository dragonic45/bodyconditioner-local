package kr.co.bodyconditioner.charting.demo

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import org.json.JSONArray
import org.json.JSONObject

private const val LOCAL_AUTH_PREFS_NAME = "bc_local_offline_auth_v1"
internal const val LOCAL_AUTH_KEY_ALIAS = "bc_local_offline_auth_v1"
private const val LOCAL_AUTH_VERSION = 1
internal fun localOfflineAuthRuntimeVersion(): Int = LOCAL_AUTH_VERSION
private const val LOCAL_PIN_KDF_ITERATIONS = 120_000
private const val LOCAL_PIN_SALT_BYTES = 16
private const val LOCAL_PIN_VERIFIER_BITS = 256
private val LOCAL_AUTH_AAD = "body-conditioner-local-offline-auth-v1".toByteArray(Charsets.UTF_8)

internal class LocalOfflineAuthException(val codeName: String) : Exception(codeName)

internal data class LocalOfflineAuthorization(
  val id: String,
  val resumeSecret: String,
  val staffId: String,
  val displayName: String,
  val role: String,
  val storeId: String,
  val realmId: String,
  val deviceId: String,
  val issuedAt: String,
  val authVersion: Long,
  val emergencyProof: JSONObject? = null,
  val centralSessionExpiresAt: Long? = null,
  val accountProof: JSONObject? = null,
)

internal class LocalOfflineAuthStore(private val context: Context) {
  private val prefs: SharedPreferences =
    context.getSharedPreferences(LOCAL_AUTH_PREFS_NAME, Context.MODE_PRIVATE)
  private val random = SecureRandom()

  @Synchronized
  fun observeStoredFormat(): JSONObject {
    if (!prefs.contains("blobIv") && !prefs.contains("encryptedBlob")) return JSONObject().put("present", false).put("version", JSONObject.NULL)
    val root = loadRoot() // requireKey(), never ensureKey() or saveRoot().
    return JSONObject().put("present", true).put("version", root.getInt("version"))
  }

  @Synchronized
  fun storeCentralSession(raw: JSONObject, expiresAt: Long, profile: PairedHubProtocol.DeviceProfile,
    now: Long, elapsed: Long, bootCount: Int, email: String? = null): LocalOfflineAuthorization {
    val clock = MobileCentralSessionPolicy.clock(expiresAt, now, elapsed, bootCount)
    val record = JSONObject(raw.toString()).put("centralSessionExpiresAt", expiresAt)
    val authorization = parseAuthorization(record, profile)
    require(authorization.role in setOf("director", "therapist")) { "ROLE_NOT_ALLOWED" }
    val root = loadRoot()
    val recovery = root.optJSONObject("authorityRecovery")
    root.put("centralSession", JSONObject().put("authorization", record).put("clock", clock)
      .put("email", email?.takeIf { it.length <= 254 } ?: JSONObject.NULL)
      .put("authorityInstanceId", recovery?.optString("authorityInstanceId") ?: JSONObject.NULL)
      .put("recoveryRegistrationId", recovery?.optString("recoveryRegistrationId") ?: JSONObject.NULL))
    // Kept separately from PIN authorizations: no password, verifier or
    // fabricated local PIN is created, and old PIN records remain untouched.
    saveRoot(root)
    return centralSession(profile, now, elapsed, bootCount) ?: throw LocalOfflineAuthException("DEVICE_SECURITY_FAILED")
  }

  @Synchronized
  fun storeAccountApproval(raw: JSONObject, profile: PairedHubProtocol.DeviceProfile, deviceKeyHash: String, displayName: String) {
    val approved = MobileAccountLoginProtocol.approval(raw, profile, deviceKeyHash)
    val root = loadRoot(); val records = root.optJSONObject("accountApprovals") ?: JSONObject().also { root.put("accountApprovals", it) }
    records.put(approved.getString("approvalId"), JSONObject().put("approval", approved)
      .put("scope", MobileCentralSessionPolicy.socialScope(profile)).put("displayName", displayName.take(160)))
    saveRoot(root)
  }

  @Synchronized
  fun hasPendingAccountAuthorizations(profile: PairedHubProtocol.DeviceProfile): Boolean {
    val archives = loadRoot().optJSONObject("accountAuthorArchives") ?: return false
    return archives.keys().asSequence().any { id ->
      val entry = archives.getJSONObject(id); val author = entry.getJSONObject("authorization")
      author.optString("realmId") == profile.realmId && author.optString("deviceId") == profile.deviceId
        && author.optString("storeId") == profile.storeId && entry.optString("serverAdoptedAt").isBlank()
        && entry.optString("serverReviewRequiredAt").isBlank()
    }
  }

  @Synchronized
  fun recordAccountAdoptions(response: JSONObject) {
    val results = response.optJSONArray("accountAdoptions") ?: return
    val root = loadRoot(); val archives = root.optJSONObject("accountAuthorArchives") ?: return
    var changed = false
    for (i in 0 until results.length()) {
      val result = results.getJSONObject(i); val archive = archives.optJSONObject(result.optString("offlineAuthorizationId")) ?: continue
      if (result.optString("status") in setOf("adopted", "already-adopted")) {
        val at = result.optString("registeredAt")
        if (runCatching { Instant.parse(at) }.isSuccess) { archive.put("serverAdoptedAt", at); changed = true }
      } else if (result.optString("status") == "review_required") {
        archive.put("serverReviewRequiredAt", Instant.now().toString()); changed = true
      }
    }
    if (changed) saveRoot(root)
  }

  @Synchronized
  fun accountApprovals(profile: PairedHubProtocol.DeviceProfile, deviceKeyHash: String, authority: String?): List<JSONObject> {
    val root = loadRoot()
    val records = root.optJSONObject("accountApprovals") ?: return emptyList()
    return records.keys().asSequence().mapNotNull { key -> runCatching {
      val record = records.getJSONObject(key)
      require(!record.optBoolean("scopeReviewRequired", false))
      require(record.getString("scope") == MobileCentralSessionPolicy.socialScope(profile))
      val approved = MobileAccountLoginProtocol.approval(record.getJSONObject("approval"), profile, deviceKeyHash)
      require(authority != null && approved.getJSONObject("source").getString("authorityInstanceId") == authority)
      JSONObject(record.toString())
    }.getOrNull() }.toList()
  }

  @Synchronized
  fun accountOperation(profile: PairedHubProtocol.DeviceProfile): JSONObject? = loadRoot().optJSONObject("accountOperation")?.let {
    if (it.optString("scope") == MobileCentralSessionPolicy.socialScope(profile)) JSONObject(it.toString()) else null
  }

  @Synchronized
  fun storeAccountOperation(profile: PairedHubProtocol.DeviceProfile, value: JSONObject?) {
    val root = loadRoot()
    if (value == null) root.remove("accountOperation") else root.put("accountOperation", JSONObject(value.toString()).put("scope", MobileCentralSessionPolicy.socialScope(profile)))
    saveRoot(root)
  }

  @Synchronized
  fun acceptAccountProof(approved: JSONObject, receipt: JSONObject, profile: PairedHubProtocol.DeviceProfile,
    displayName: String, now: Long, elapsed: Long, bootCount: Int): LocalOfflineAuthorization {
    val evidence = MobileAccountLoginProtocol.authorEvidence(approved, receipt, now)
    val p = receipt.getJSONObject("payload"); val mapping = approved.getJSONObject("mapping")
    val id = MobileAccountLoginProtocol.authorId(approved.getString("approvalId"), p.getString("operationId"))
    val expiresAt = Instant.parse(evidence.getString("expiresAt")).toEpochMilli()
    val root = loadRoot(); val archives = root.optJSONObject("accountAuthorArchives") ?: JSONObject().also { root.put("accountAuthorArchives", it) }
    val existing = archives.optJSONObject(id)
    val raw = if (existing != null) {
      require(PairedHubProtocol.canonicalJson(existing.getJSONObject("accountProof")) == PairedHubProtocol.canonicalJson(evidence)) { "HQ_MOBILE_ACCOUNT_PROOF_INVALID" }
      JSONObject(existing.getJSONObject("authorization").toString())
    } else JSONObject().put("id", id).put("resumeSecret", base64Url(ByteArray(32).also(random::nextBytes)))
      .put("staffId", mapping.getString("localStaffId")).put("displayName", displayName.take(160).ifBlank { mapping.getString("localStaffId") })
      .put("role", mapping.getString("role")).put("storeId", profile.storeId).put("realmId", profile.realmId).put("deviceId", profile.deviceId)
      .put("issuedAt", p.getString("issuedAt")).put("authVersion", mapping.getLong("localStaffAuthVersion"))
      .put("centralSessionExpiresAt", expiresAt).put("accountProof", evidence)
    parseAuthorization(raw, profile)
    archives.put(id, JSONObject().put("accountProof", evidence).put("authorization", raw))
    val recovery = root.optJSONObject("authorityRecovery")
    root.put("centralSession", JSONObject().put("authorization", raw).put("clock", MobileCentralSessionPolicy.clock(expiresAt, now, elapsed, bootCount))
      .put("email", JSONObject.NULL).put("authorityInstanceId", recovery?.optString("authorityInstanceId") ?: JSONObject.NULL)
      .put("recoveryRegistrationId", recovery?.optString("recoveryRegistrationId") ?: JSONObject.NULL))
    saveRoot(root)
    return centralSession(profile, now, elapsed, bootCount) ?: throw LocalOfflineAuthException("DEVICE_SECURITY_FAILED")
  }

  @Synchronized
  fun centralSession(profile: PairedHubProtocol.DeviceProfile, now: Long, elapsed: Long, bootCount: Int,
    readOnly: Boolean = false): LocalOfflineAuthorization? {
    val root = loadRoot()
    val saved = root.optJSONObject("centralSession") ?: return null
    val clock = saved.optJSONObject("clock") ?: throw LocalOfflineAuthException("HQ_EMAIL_SESSION_INVALID")
    if (!MobileCentralSessionPolicy.current(clock, now, elapsed, bootCount) ||
      !MobileCentralSessionPolicy.currentAuthority(saved, root.optJSONObject("authorityRecovery"))) {
      if (!readOnly) { root.remove("centralSession"); saveRoot(root) }; return null
    }
    val authorization = parseAuthorization(saved.getJSONObject("authorization"), profile)
    require(authorization.centralSessionExpiresAt == clock.getLong("expiresAt")) { "HQ_EMAIL_SESSION_INVALID" }
    if (!readOnly && now - clock.optLong("lastWall", now) >= 30_000) {
      clock.put("lastWall", now); saveRoot(root)
    }
    return authorization
  }

  @Synchronized
  fun centralSessionEmail(): String? = loadRoot().optJSONObject("centralSession")?.let {
    if (it.isNull("email")) null else it.optString("email").takeIf(String::isNotBlank)
  }

  @Synchronized
  fun clearCentralSession() {
    val root = loadRoot()
    if (root.has("centralSession")) { root.remove("centralSession"); saveRoot(root) }
  }

  @Synchronized
  fun endCentralSession() {
    val root = loadRoot()
    val saved = root.optJSONObject("centralSession") ?: return
    val authorization = saved.getJSONObject("authorization")
    MobileCentralSessionPolicy.centralLogoutRecord(authorization)?.let { record ->
      val pending = root.optJSONObject("pendingCentralLogouts") ?: JSONObject().also { root.put("pendingCentralLogouts", it) }
      pending.put(record.getString("id"), record)
    }
    root.remove("centralSession")
    saveRoot(root)
  }

  @Synchronized
  fun pendingCentralLogouts(profile: PairedHubProtocol.DeviceProfile): List<String> {
    val root = loadRoot()
    val pending = root.optJSONObject("pendingCentralLogouts") ?: return emptyList()
    val now = System.currentTimeMillis()
    var changed = false
    val result = pending.keys().asSequence().toList().mapNotNull { key ->
      val entry = pending.getJSONObject(key)
      if (entry.getLong("expiresAt") <= now) { pending.remove(key); changed = true; null }
      else key.takeIf { entry.getString("realmId") == profile.realmId && entry.getString("deviceId") == profile.deviceId }
    }
    if (changed) saveRoot(root)
    return result
  }

  @Synchronized
  fun acknowledgeCentralLogout(id: String) {
    val root = loadRoot()
    val pending = root.optJSONObject("pendingCentralLogouts") ?: return
    if (pending.remove(id) != null) saveRoot(root)
  }

  @Synchronized
  fun storeAuthorization(
    raw: JSONObject,
    pin: String,
    profile: PairedHubProtocol.DeviceProfile,
  ): LocalOfflineAuthorization {
    require(pin.matches(Regex("^\\d{6}$"))) { "PIN_INVALID" }
    val authorization = parseAuthorization(raw, profile)
    val salt = ByteArray(LOCAL_PIN_SALT_BYTES).also(random::nextBytes)
    val kdf = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      "PBKDF2WithHmacSHA256"
    } else {
      "PBKDF2WithHmacSHA1"
    }
    val verifier = deriveLocalPinVerifier(pin, salt, kdf)
    val root = loadRoot()
    val records = root.optJSONObject("authorizations") ?: JSONObject().also {
      root.put("authorizations", it)
    }
    val recovery = root.optJSONObject("authorityRecovery")
    val prior = records.optJSONObject(authorization.staffId)
    if (recovery != null && prior != null && recovery.optJSONArray("legacyStaffIds")?.let { ids ->
        (0 until ids.length()).any { ids.optString(it) == authorization.staffId }
      } == true) {
      val archives = recovery.optJSONObject("legacyAuthorizationArchives") ?: JSONObject().also {
        recovery.put("legacyAuthorizationArchives", it)
      }
      archives.put(prior.optString("id", authorization.staffId), JSONObject(prior.toString()))
      recovery.put("legacyStaffIds", JSONArray((0 until recovery.getJSONArray("legacyStaffIds").length())
        .map { recovery.getJSONArray("legacyStaffIds").optString(it) }
        .filter { it != authorization.staffId }))
    }
    records.put(authorization.staffId, JSONObject()
      .put("id", authorization.id)
      .put("resumeSecret", authorization.resumeSecret)
      .put("staffId", authorization.staffId)
      .put("displayName", authorization.displayName)
      .put("role", authorization.role)
      .put("storeId", authorization.storeId)
      .put("realmId", authorization.realmId)
      .put("deviceId", authorization.deviceId)
      .put("issuedAt", authorization.issuedAt)
      .put("authVersion", authorization.authVersion)
      .put("emergencyProof", authorization.emergencyProof ?: JSONObject.NULL)
      .put("pinKdf", kdf)
      .put("pinSalt", base64Url(salt))
      .put("pinVerifier", base64Url(verifier))
      .put("failedAttempts", 0)
      .put("lockedUntilEpochMillis", 0)
      .put("lockSetElapsedRealtimeMillis", 0))
    verifier.fill(0)
    LocalStaffDirectoryPolicy.credentialPrepared(root, authorization.staffId)
    saveRoot(root)
    return authorization
  }

  @Synchronized
  fun authenticate(
    staffId: String,
    pin: String,
    profile: PairedHubProtocol.DeviceProfile,
    nowEpochMillis: Long,
    elapsedRealtimeMillis: Long,
  ): LocalOfflineAuthorization {
    require(pin.matches(Regex("^\\d{6}$"))) { "PIN_INVALID" }
    val root = loadRoot()
    val records = root.optJSONObject("authorizations") ?: throw LocalOfflineAuthException("LOCAL_CREDENTIAL_UNAVAILABLE")
    val record = records.optJSONObject(staffId) ?: throw LocalOfflineAuthException("LOCAL_CREDENTIAL_UNAVAILABLE")
    val authorization = parseStoredAuthorization(record, profile)
    val bootCount = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1)
    val gate = LocalPinPolicy.gate(lockState(record), nowEpochMillis, elapsedRealtimeMillis, bootCount)
    if (gate.state != lockState(record)) {
      writeLockState(record, gate.state)
      saveRoot(root)
    }
    if (gate.locked) throw LocalOfflineAuthException("PIN_LOCKED")

    val salt = decodeBase64(record.getString("pinSalt"))
    val expected = decodeBase64(record.getString("pinVerifier"))
    val actual = deriveLocalPinVerifier(pin, salt, record.getString("pinKdf"))
    val matches = MessageDigest.isEqual(expected, actual)
    actual.fill(0)
    expected.fill(0)
    if (!matches) {
      writeLockState(record, LocalPinPolicy.failed(gate.state, nowEpochMillis, elapsedRealtimeMillis, bootCount))
      saveRoot(root)
      throw LocalOfflineAuthException("INVALID_PIN")
    }

    writeLockState(record, LocalPinPolicy.succeeded())
    saveRoot(root)
    return authorization
  }

  @Synchronized
  fun hasCredential(staffId: String? = null): Boolean {
    val records = loadRoot().optJSONObject("authorizations") ?: return false
    return if (staffId.isNullOrBlank()) records.length() > 0 else records.has(staffId)
  }

  @Synchronized
  fun removeAuthorization(staffId: String) {
    val root = loadRoot()
    if (root.optJSONObject("centralSession")?.optJSONObject("authorization")?.optString("staffId") == staffId) root.remove("centralSession")
    if (root.optJSONObject("authorizations")?.has(staffId) == true) {
      LocalStaffDirectoryPolicy.markRefreshRequired(root, staffId)
    }
    root.optJSONObject("authorizations")?.remove(staffId)
    saveRoot(root)
  }

  @Synchronized
  fun invalidateAllCredentials() {
    val root = loadRoot()
    root.remove("centralSession")
    root.put("authorizations", JSONObject())
    root.optJSONObject("emergency")?.apply {
      // A confirmed device revocation stops all live approval/use paths. Keep
      // immutable proof/secret archives so queued historical records retain
      // their original author evidence for later PC review.
      remove("approver")
      remove("pendingRequest")
      remove("importedRequest")
      remove("incomingProof")
      remove("outgoingProofs")
      remove("selectedOutgoingHash")
      put("stateRevision", optLong("stateRevision", 0) + 1)
    }
    saveRoot(root)
  }

  @Synchronized
  fun cacheDirectory(response: JSONObject) {
    val root = loadRoot()
    val authorizations = root.optJSONObject("authorizations") ?: JSONObject().also {
      root.put("authorizations", it)
    }
    val sanitized = JSONArray()
    val recovery = root.optJSONObject("authorityRecovery")
    val legacyStaffIds = recovery?.optJSONArray("legacyStaffIds")?.let { ids ->
      (0 until ids.length()).map { ids.optString(it) }.filter(String::isNotBlank).toSet()
    } ?: emptySet()
    val source = response.optJSONArray("staffMembers") ?: JSONArray()
    for (index in 0 until source.length()) {
      val staff = source.optJSONObject(index) ?: continue
      val staffId = staff.optString("id", staff.optString("staffId")).trim()
      val displayName = staff.optString("displayName").trim()
      val role = staff.optString("role").trim()
      val storeId = staff.optString("storeId").trim()
      val authVersion = staff.optLong("authVersion", 0)
      if (
        staffId.isBlank() || displayName.isBlank() || storeId.isBlank() || authVersion <= 0 ||
        role !in setOf("therapist", "director", "hq")
      ) continue
      val employmentState = staff.optString("employmentState", staff.optString("status", "active"))
      sanitized.put(JSONObject()
        .put("id", staffId)
        .put("staffId", staffId)
        .put("displayName", displayName)
        .put("role", role)
        .put("storeId", storeId)
        .put("employmentState", employmentState)
        .put("authVersion", authVersion)
        .put("authorityState", "current")
        .put("transmissionPolicy", "normal"))
    }
    LocalStaffDirectoryPolicy.reconcileCredentials(root, sanitized, legacyStaffIds)
    // Only a new authenticated PC observation supersedes an approval. Keep
    // its immutable metadata for historical authors, but do not let external
    // Google restore a locally known revoked/changed employment scope.
    root.optJSONObject("accountApprovals")?.let { records ->
      for (key in records.keys()) {
        val record = records.optJSONObject(key) ?: continue
        if (!MobileAccountLoginProtocol.approvalMatchesStaff(record.getJSONObject("approval"), sanitized))
          record.put("scopeReviewRequired", true)
      }
    }
    root.optJSONObject("centralSession")?.optJSONObject("authorization")?.let { saved ->
      if (!LocalAuthSessionPolicy.centralAuthorMatchesDirectory(saved, sanitized)) root.remove("centralSession")
    }
    val emergency = root.optJSONObject("emergency") ?: JSONObject().also { root.put("emergency", it) }
    emergency.put("stateRevision", emergency.optLong("stateRevision", 0) + 1)
    emergency.put("observationRevision", emergency.optLong("observationRevision", 0) + 1)
    val observedStaff = EmergencyLocalProtocol.mergeCompleteStaffObservation(
      emergency.optJSONObject("observedStaff"),
      sanitized,
    )
    emergency.put("observedStaff", observedStaff)
    response.optJSONObject("emergencyDelegationState")?.let { delegationState ->
      val nextEpoch = delegationState.optLong("delegationEpoch", 0)
      val nextRevision = delegationState.optLong("snapshotRevision", 0)
      val priorEpoch = emergency.optLong("latestDelegationEpoch", -1)
      val priorRevision = emergency.optLong("latestSnapshotRevision", -1)
      if (nextEpoch > priorEpoch || (nextEpoch == priorEpoch && nextRevision >= priorRevision)) {
        emergency.put("latestDelegationEpoch", nextEpoch)
        emergency.put("latestSnapshotRevision", nextRevision)
        emergency.put("latestDelegationId", delegationState.optString("delegationId"))
        emergency.put("delegationActive", delegationState.optBoolean("active", false))
        val prepared = emergency.optJSONObject("approver")
          ?.optJSONObject("delegation")?.optJSONObject("payload")
        if (
          !delegationState.optBoolean("active", false) || prepared == null ||
          prepared.optString("delegationId") != delegationState.optString("delegationId") ||
          prepared.optLong("delegationEpoch", -1) != nextEpoch ||
          prepared.optLong("snapshotRevision", -1) != nextRevision
        ) emergency.remove("approver")
        for (staffId in authorizations.keys().asSequence().toList()) {
          val authorization = authorizations.optJSONObject(staffId) ?: continue
          val proofDelegation = authorization.optJSONObject("emergencyProof")
            ?.optJSONObject("delegation")?.optJSONObject("payload") ?: continue
          if (
            !delegationState.optBoolean("active", false) ||
            proofDelegation.optString("delegationId") != delegationState.optString("delegationId") ||
            proofDelegation.optLong("delegationEpoch", -1) != nextEpoch
          ) authorizations.remove(staffId)
        }
      }
    }
    emergency.optJSONObject("approver")?.let { approver ->
      val approverId = approver.optString("staffId")
      val current = (0 until sanitized.length())
        .mapNotNull(sanitized::optJSONObject)
        .firstOrNull { it.optString("id") == approverId }
      if (
        current == null || current.optString("employmentState") != "active" ||
        current.optString("role") != "director" ||
        current.optLong("authVersion", -1) != approver.optLong("authVersion", -2)
      ) {
        emergency.remove("approver")
      }
    }
    root.put("staffDirectory", sanitized)
    saveRoot(root)
  }

  @Synchronized
  fun decorateDirectory(response: JSONObject): JSONObject {
    val output = JSONObject(response.toString())
    val root = loadRoot()
    val credentials = root.optJSONObject("authorizations")
    val preparation = root.optJSONObject("credentialPreparation")
    val members = output.optJSONArray("staffMembers") ?: JSONArray().also { output.put("staffMembers", it) }
    for (index in 0 until members.length()) {
      val staff = members.optJSONObject(index) ?: continue
      val staffId = staff.optString("id", staff.optString("staffId"))
      val available = credentials?.has(staffId) == true
      staff.put("localCredentialAvailable", available)
      staff.put("localCredentialState", LocalStaffDirectoryPolicy.preparationState(
        available, preparation?.optString(staffId),
      ))
    }
    return output
  }

  @Synchronized
  fun cachedDirectory(profile: PairedHubProtocol.DeviceProfile, lastHubVerifiedAt: String?): JSONObject? {
    val root = loadRoot()
    val members = JSONArray()
    val cachedMembers = root.optJSONArray("staffDirectory") ?: JSONArray()
    for (index in 0 until cachedMembers.length()) {
      val staff = cachedMembers.optJSONObject(index) ?: continue
      val staffId = staff.optString("id", staff.optString("staffId")).trim()
      val displayName = staff.optString("displayName").trim()
      val role = staff.optString("role").trim()
      val storeId = staff.optString("storeId").trim()
      val authVersion = staff.optLong("authVersion", 0)
      if (
        staffId.isBlank() || displayName.isBlank() || storeId.isBlank() || authVersion <= 0 ||
        role !in setOf("therapist", "director", "hq")
      ) continue
      members.put(JSONObject(staff.toString())
        .put("authorityState", staff.optString("authorityState", "current"))
        .put("transmissionPolicy", staff.optString("transmissionPolicy", "normal")))
    }
    val recovery = root.optJSONObject("authorityRecovery")
    val legacyIds = recovery?.optJSONArray("legacyStaffIds")?.let { ids ->
      (0 until ids.length()).map { ids.optString(it) }.filter(String::isNotBlank).toSet()
    } ?: emptySet()
    val legacyDirectory = recovery?.optJSONArray("legacyDirectory") ?: JSONArray()
    val currentIds = (0 until members.length()).mapNotNull { members.optJSONObject(it)?.optString("id") }.toMutableSet()
    for (index in 0 until legacyDirectory.length()) {
      val staff = legacyDirectory.optJSONObject(index) ?: continue
      val staffId = staff.optString("id", staff.optString("staffId")).trim()
      if (staffId.isBlank() || staffId in currentIds) continue
      members.put(JSONObject(staff.toString())
        .put("authorityState", "legacy_local_only")
        .put("transmissionPolicy", "manager_review_required"))
      currentIds.add(staffId)
    }
    val includedStaffIds = mutableSetOf<String>()
    for (index in 0 until members.length()) {
      members.optJSONObject(index)?.optString("id")?.takeIf(String::isNotBlank)?.let(includedStaffIds::add)
    }
    val authorizations = root.optJSONObject("authorizations")
    if (authorizations != null) {
      for (staffId in authorizations.keys()) {
        if (staffId in includedStaffIds) continue
        val stored = authorizations.optJSONObject(staffId) ?: continue
        val authorization = runCatching { parseStoredAuthorization(stored, profile) }.getOrNull() ?: continue
        members.put(JSONObject()
          .put("id", authorization.staffId)
          .put("staffId", authorization.staffId)
          .put("displayName", authorization.displayName)
          .put("role", authorization.role)
          .put("storeId", authorization.storeId)
          .put("employmentState", "active")
          .put("authVersion", authorization.authVersion)
          .put("authorityState", if (staffId in legacyIds) "legacy_local_only" else "current")
          .put("transmissionPolicy", if (staffId in legacyIds) "manager_review_required" else "normal"))
      }
    }
    if (members.length() == 0) return null
    return decorateDirectory(JSONObject()
      .put("realmId", profile.realmId)
      .put("deviceId", profile.deviceId)
      .put("storeId", profile.storeId)
      .put("staffMembers", members)
      .put("cached", true)
      .put("lastHubVerifiedAt", lastHubVerifiedAt ?: JSONObject.NULL)
      .put("authorityInstanceId", recovery?.optString("authorityInstanceId") ?: JSONObject.NULL)
      .put("recoveryRegistrationId", recovery?.optString("recoveryRegistrationId") ?: JSONObject.NULL)
      .put("recoveryReviewRequired", recovery != null)
      .put("source", "native-local-directory")
      .put("syntheticDataOnly", true)
      .put("realCustomerDataAllowed", false))
  }

  @Synchronized
  fun localDirectory(profile: PairedHubProtocol.DeviceProfile, lastHubVerifiedAt: String?): JSONObject {
    return cachedDirectory(profile, lastHubVerifiedAt)
      ?: LocalStaffDirectoryPolicy.emptyDirectory(profile, lastHubVerifiedAt)
  }

  @Synchronized
  fun clearAll() {
    if (!prefs.edit().clear().commit()) throw LocalOfflineAuthException("DEVICE_SECURITY_FAILED")
    val keyStore = KeyStore.getInstance("AndroidKeyStore")
    keyStore.load(null)
    if (keyStore.containsAlias(LOCAL_AUTH_KEY_ALIAS)) keyStore.deleteEntry(LOCAL_AUTH_KEY_ALIAS)
  }

  @Synchronized
  fun beginAuthorityRecovery(
    authorityInstanceId: String,
    recoveryRegistrationId: String,
    previousHubSpkiSha256: String,
    currentHubSpkiSha256: String,
  ): JSONObject {
    require(authorityInstanceId.isNotBlank() && recoveryRegistrationId.isNotBlank()) { "INVALID_REQUEST" }
    val root = loadRoot()
    val removedCentralSession = root.remove("centralSession") != null
    val records = root.optJSONObject("authorizations") ?: JSONObject()
    val legacyStaffIds = records.keys().asSequence().toList().sorted()
    val legacyDirectory = root.optJSONArray("staffDirectory") ?: JSONArray()
    val prior = root.optJSONObject("authorityRecovery")
    if (prior != null) {
      require(prior.optString("authorityInstanceId") == authorityInstanceId &&
        prior.optString("recoveryRegistrationId") == recoveryRegistrationId) {
        "DEVICE_RECOVERY_IDENTITY_CONFLICT"
      }
      if (removedCentralSession) saveRoot(root)
      return JSONObject(prior.toString())
    }
    val recovery = JSONObject()
      .put("authorityInstanceId", authorityInstanceId)
      .put("recoveryRegistrationId", recoveryRegistrationId)
      .put("previousHubSpkiSha256", previousHubSpkiSha256)
      .put("currentHubSpkiSha256", currentHubSpkiSha256)
      .put("recoveredAt", Instant.now().toString())
      .put("legacyStaffIds", JSONArray(legacyStaffIds))
      .put("legacyDirectory", JSONArray(legacyDirectory.toString()))
      .put("legacyAuthorizationArchives", JSONObject())
    root.put("authorityRecovery", recovery)
    saveRoot(root)
    return JSONObject(recovery.toString())
  }

  @Synchronized
  fun authorityRecoveryState(): JSONObject? = loadRoot().optJSONObject("authorityRecovery")
    ?.let { JSONObject(it.toString()) }

  @Synchronized
  fun currentBenefitAuthorityVerified(active: LocalOfflineAuthorization, profile: PairedHubProtocol.DeviceProfile): Boolean {
    val root = loadRoot()
    val raw = if (active.centralSessionExpiresAt != null) root.optJSONObject("centralSession")?.optJSONObject("authorization")
      else root.optJSONObject("authorizations")?.optJSONObject(active.staffId)
    if (raw == null) return false
    val stored = runCatching { parseStoredAuthorization(raw, profile) }.getOrNull()
    if (active.centralSessionExpiresAt != null) {
      // This fresh central proof belongs to the current PC authority. Do not
      // remove old staff IDs from recovery: their existing PIN proofs remain legacy.
      return MobileCentralSessionPolicy.currentAuthority(root.getJSONObject("centralSession"), root.optJSONObject("authorityRecovery")) &&
        BenefitAuthorityPolicy.current(null, active, stored)
    }
    return BenefitAuthorityPolicy.current(root.optJSONObject("authorityRecovery"), active, stored)
  }

  @Synchronized
  fun legacyCredentialCount(): Int {
    val recovery = loadRoot().optJSONObject("authorityRecovery") ?: return 0
    return recovery.optJSONArray("legacyStaffIds")?.length() ?: 0
  }

  /** Emergency material shares this store's AndroidKeyStore-backed AES/GCM blob,
   * but remains independent from ordinary login records and logout state. */
  @Synchronized
  fun emergencyState(): JSONObject {
    val root = loadRoot()
    val state = root.optJSONObject("emergency") ?: JSONObject()
    if (!state.has("observedStaff")) {
      val observed = JSONObject()
      val directory = root.optJSONArray("staffDirectory") ?: JSONArray()
      for (index in 0 until directory.length()) {
        val staff = directory.optJSONObject(index) ?: continue
        val id = staff.optString("id", staff.optString("staffId"))
        if (id.isNotBlank()) observed.put(id, JSONObject(staff.toString()))
      }
      state.put("observedStaff", observed)
    }
    return JSONObject(state.toString())
  }

  @Synchronized
  fun saveEmergencyState(state: JSONObject) {
    val root = loadRoot()
    val revision = root.optJSONObject("emergency")?.optLong("stateRevision", 0) ?: 0
    root.put("emergency", JSONObject(state.toString()).put("stateRevision", revision + 1))
    saveRoot(root)
  }

  @Synchronized
  fun storeApproverVerifier(
    delegation: JSONObject,
    staffId: String,
    authVersion: Long,
    pin: String,
  ) {
    require(pin.matches(Regex("^\\d{6}$"))) { "PIN_INVALID" }
    val state = emergencyState()
    val payload = delegation.getJSONObject("payload")
    val nextEpoch = payload.getLong("delegationEpoch")
    val nextRevision = payload.getLong("snapshotRevision")
    val observedEpoch = state.optLong("latestDelegationEpoch", -1)
    val observedRevision = state.optLong("latestSnapshotRevision", -1)
    require(nextEpoch > observedEpoch || (nextEpoch == observedEpoch && nextRevision >= observedRevision)) {
      "EMERGENCY_PROOF_REVIEW_REQUIRED"
    }
    val salt = ByteArray(LOCAL_PIN_SALT_BYTES).also(random::nextBytes)
    val kdf = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) "PBKDF2WithHmacSHA256" else "PBKDF2WithHmacSHA1"
    val verifier = deriveLocalPinVerifier(pin, salt, kdf)
    state.put("approver", JSONObject()
      .put("staffId", staffId)
      .put("authVersion", authVersion)
      .put("delegation", JSONObject(delegation.toString()))
      .put("pinKdf", kdf)
      .put("pinSalt", base64Url(salt))
      .put("pinVerifier", base64Url(verifier))
      .put("failedAttempts", 0)
      .put("lockedUntilEpochMillis", 0)
      .put("lockSetElapsedRealtimeMillis", 0)
      .put("lockSetBootCount", -1))
    state.put("latestDelegationEpoch", nextEpoch)
    state.put("latestSnapshotRevision", nextRevision)
    state.put("latestDelegationId", payload.getString("delegationId"))
    state.put("delegationActive", true)
    state.put("observedStaff", EmergencyLocalProtocol.seedUnobservedStaff(
      state.optJSONObject("observedStaff"),
      payload.getJSONArray("staffMembers"),
      payload.getString("storeId"),
    ))
    verifier.fill(0)
    saveEmergencyState(state)
  }

  @Synchronized
  fun invalidateApproverVerifier() {
    val root = loadRoot()
    root.optJSONObject("emergency")?.apply {
      remove("approver")
      put("delegationActive", false)
      put("stateRevision", optLong("stateRevision", 0) + 1)
    }
    saveRoot(root)
  }

  @Synchronized
  fun verifyApproverPin(pin: String, nowEpochMillis: Long, elapsedRealtimeMillis: Long): JSONObject {
    require(pin.matches(Regex("^\\d{6}$"))) { "PIN_INVALID" }
    val state = emergencyState()
    val record = state.optJSONObject("approver") ?: throw LocalOfflineAuthException("EMERGENCY_PROVISIONING_UNAVAILABLE")
    val bootCount = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1)
    val currentLock = lockState(record)
    val gate = LocalPinPolicy.gate(currentLock, nowEpochMillis, elapsedRealtimeMillis, bootCount)
    if (gate.state != currentLock) {
      writeLockState(record, gate.state)
      saveEmergencyState(state)
    }
    if (gate.locked) throw LocalOfflineAuthException("PIN_LOCKED")
    val expected = decodeBase64(record.getString("pinVerifier"))
    val actual = deriveLocalPinVerifier(pin, decodeBase64(record.getString("pinSalt")), record.getString("pinKdf"))
    val matches = MessageDigest.isEqual(expected, actual)
    expected.fill(0)
    actual.fill(0)
    if (!matches) {
      writeLockState(record, LocalPinPolicy.failed(gate.state, nowEpochMillis, elapsedRealtimeMillis, bootCount))
      saveEmergencyState(state)
      throw LocalOfflineAuthException("INVALID_PIN")
    }
    writeLockState(record, LocalPinPolicy.succeeded())
    saveEmergencyState(state)
    return JSONObject(record.toString())
  }

  @Synchronized
  fun applyEmergencyAuthorization(
    raw: JSONObject,
    pin: String,
    proof: JSONObject,
    requestHash: String,
    profile: PairedHubProtocol.DeviceProfile,
  ): LocalOfflineAuthorization {
    require(pin.matches(Regex("^\\d{6}$"))) { "PIN_INVALID" }
    val authorization = parseAuthorization(raw.put("emergencyProof", proof), profile)
    val root = loadRoot()
    val emergency = root.optJSONObject("emergency") ?: JSONObject().also { root.put("emergency", it) }
    val consumed = emergency.optJSONObject("consumedRequests") ?: JSONObject().also { emergency.put("consumedRequests", it) }
    if (consumed.has(requestHash)) throw LocalOfflineAuthException("EMERGENCY_REQUEST_CONSUMED")
    val salt = ByteArray(LOCAL_PIN_SALT_BYTES).also(random::nextBytes)
    val kdf = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) "PBKDF2WithHmacSHA256" else "PBKDF2WithHmacSHA1"
    val verifier = deriveLocalPinVerifier(pin, salt, kdf)
    val records = root.optJSONObject("authorizations") ?: JSONObject().also { root.put("authorizations", it) }
    records.put(authorization.staffId, authorizationRecord(authorization, kdf, salt, verifier))
    val archives = emergency.optJSONObject("archives") ?: JSONObject().also { emergency.put("archives", it) }
    archives.put(authorization.id, JSONObject()
      .put("emergencyProof", JSONObject(proof.toString()))
      .put("offlineAuthorizationId", authorization.id)
      .put("resumeSecret", authorization.resumeSecret)
      .put("staffId", authorization.staffId)
      .put("approvedAt", authorization.issuedAt))
    consumed.put(requestHash, authorization.id)
    emergency.remove("pendingRequest")
    emergency.remove("incomingProof")
    emergency.put("stateRevision", emergency.optLong("stateRevision", 0) + 1)
    verifier.fill(0)
    saveRoot(root)
    return authorization
  }

  @Synchronized
  fun decorateLocalResumeBody(body: JSONObject): JSONObject {
    val output = JSONObject(body.toString())
    val state = emergencyState()
    val activeId = output.optString("offlineAuthorizationId")
    val archives = state.optJSONObject("archives") ?: JSONObject()
    val activeArchive = archives.optJSONObject(activeId)
    if (activeArchive != null && activeArchive.optString("serverAdoptedAt").isBlank()) {
      activeArchive.optJSONObject("emergencyProof")?.let { output.put("emergencyProof", it) }
    }
    val array = JSONArray()
    val maxEmergencyBytes = 700 * 1024
    for (id in archives.keys().asSequence().toList().sorted()) {
      val item = archives.optJSONObject(id) ?: continue
      if (id == activeId || item.optString("serverAdoptedAt").isNotBlank() ||
        item.optString("serverReviewRequiredAt").isNotBlank()) continue
      val proof = item.optJSONObject("emergencyProof") ?: continue
      val secret = item.optString("resumeSecret")
      if (secret.isBlank()) continue
      val candidate = JSONObject()
        .put("emergencyProof", proof)
        .put("offlineAuthorizationId", id)
        .put("resumeSecret", secret)
      array.put(candidate)
      val probe = JSONObject(output.toString()).put("emergencyAuthorizations", array)
      if (probe.toString().toByteArray(Charsets.UTF_8).size > maxEmergencyBytes) {
        array.remove(array.length() - 1)
        break
      }
    }
    if (array.length() > 0) output.put("emergencyAuthorizations", array)
    val accountArchives = loadRoot().optJSONObject("accountAuthorArchives") ?: JSONObject()
    val accountItems = JSONArray()
    val ids = accountArchives.keys().asSequence().toList().sorted().let { list -> list.filter { it == activeId } + list.filter { it != activeId } }
    for (id in ids) {
      val archive = accountArchives.getJSONObject(id)
      if (archive.optString("serverAdoptedAt").isNotBlank() || archive.optString("serverReviewRequiredAt").isNotBlank()) continue
      val authorization = archive.getJSONObject("authorization")
      accountItems.put(JSONObject().put("accountProof", archive.getJSONObject("accountProof"))
        .put("offlineAuthorizationId", id).put("resumeSecret", authorization.getString("resumeSecret")))
      if (accountItems.length() > 100 || JSONObject(output.toString()).put("accountAuthorizations", accountItems)
        .toString().toByteArray().size > 700 * 1024) { accountItems.remove(accountItems.length() - 1); break }
    }
    if (accountItems.length() > 0) output.put("accountAuthorizations", accountItems)
    return output
  }

  @Synchronized
  fun recordEmergencyAdoptions(response: JSONObject) {
    val adoptions = response.optJSONArray("emergencyAdoptions") ?: return
    if (adoptions.length() == 0) return
    val root = loadRoot()
    val archives = root.optJSONObject("emergency")?.optJSONObject("archives") ?: return
    var changed = false
    for (index in 0 until adoptions.length()) {
      val adoption = adoptions.optJSONObject(index) ?: continue
      val id = adoption.optString("offlineAuthorizationId")
      val status = adoption.optString("status")
      if (status !in setOf("adopted", "already-adopted")) continue
      val archive = archives.optJSONObject(id) ?: continue
      val registeredAt = adoption.optString("registeredAt")
      if (runCatching { Instant.parse(registeredAt) }.isFailure) continue
      archive.put("serverAdoptedAt", registeredAt)
      changed = true
    }
    for (index in 0 until adoptions.length()) {
      val adoption = adoptions.optJSONObject(index) ?: continue
      if (adoption.optString("status") != "review_required" ||
        adoption.optString("code") != "EMERGENCY_PROOF_REVIEW_REQUIRED") continue
      val archive = archives.optJSONObject(adoption.optString("offlineAuthorizationId")) ?: continue
      archive.put("serverReviewRequiredAt", Instant.now().toString())
      changed = true
    }
    if (changed) {
      val emergency = root.getJSONObject("emergency")
      emergency.put("stateRevision", emergency.optLong("stateRevision", 0) + 1)
      saveRoot(root)
    }
  }

  private fun parseAuthorization(raw: JSONObject, profile: PairedHubProtocol.DeviceProfile): LocalOfflineAuthorization {
    val authorization = LocalOfflineAuthorization(
      id = raw.getString("id"),
      resumeSecret = raw.getString("resumeSecret"),
      staffId = raw.getString("staffId"),
      displayName = raw.getString("displayName"),
      role = raw.getString("role"),
      storeId = raw.getString("storeId"),
      realmId = raw.getString("realmId"),
      deviceId = raw.getString("deviceId"),
      issuedAt = raw.getString("issuedAt"),
      authVersion = raw.getLong("authVersion"),
      emergencyProof = raw.optJSONObject("emergencyProof")?.let { JSONObject(it.toString()) },
      centralSessionExpiresAt = if (raw.has("centralSessionExpiresAt")) raw.getLong("centralSessionExpiresAt") else null,
      accountProof = raw.optJSONObject("accountProof")?.let { JSONObject(it.toString()) },
    )
    require(authorization.id.startsWith("offline_author_") && authorization.id.length <= 128) { "INVALID_OFFLINE_AUTHORIZATION" }
    require(decodeBase64(authorization.id.removePrefix("offline_author_")).size == 32) { "INVALID_OFFLINE_AUTHORIZATION" }
    require(decodeBase64(authorization.resumeSecret).size >= 32) { "INVALID_OFFLINE_AUTHORIZATION" }
    require(authorization.staffId.isNotBlank() && authorization.staffId.length <= 128) { "INVALID_OFFLINE_AUTHORIZATION" }
    require(authorization.displayName.isNotBlank() && authorization.displayName.length <= 160) { "INVALID_OFFLINE_AUTHORIZATION" }
    require(authorization.role in setOf("therapist", "director", "hq")) { "ROLE_NOT_ALLOWED" }
    require(authorization.storeId == profile.storeId && authorization.realmId == profile.realmId && authorization.deviceId == profile.deviceId) {
      "INVALID_OFFLINE_AUTHORIZATION"
    }
    require(authorization.authVersion > 0 && runCatching { Instant.parse(authorization.issuedAt) }.isSuccess) {
      "INVALID_OFFLINE_AUTHORIZATION"
    }
    return authorization
  }

  private fun parseStoredAuthorization(record: JSONObject, profile: PairedHubProtocol.DeviceProfile): LocalOfflineAuthorization {
    return parseAuthorization(record, profile)
  }

  private fun authorizationRecord(
    authorization: LocalOfflineAuthorization,
    kdf: String,
    salt: ByteArray,
    verifier: ByteArray,
  ): JSONObject = JSONObject()
    .put("id", authorization.id)
    .put("resumeSecret", authorization.resumeSecret)
    .put("staffId", authorization.staffId)
    .put("displayName", authorization.displayName)
    .put("role", authorization.role)
    .put("storeId", authorization.storeId)
    .put("realmId", authorization.realmId)
    .put("deviceId", authorization.deviceId)
    .put("issuedAt", authorization.issuedAt)
    .put("authVersion", authorization.authVersion)
    .put("emergencyProof", authorization.emergencyProof ?: JSONObject.NULL)
    .put("pinKdf", kdf)
    .put("pinSalt", base64Url(salt))
    .put("pinVerifier", base64Url(verifier))
    .put("failedAttempts", 0)
    .put("lockedUntilEpochMillis", 0)
    .put("lockSetElapsedRealtimeMillis", 0)
    .put("lockSetBootCount", -1)

  private fun lockState(record: JSONObject) = LocalPinLockState(
    failedAttempts = record.optInt("failedAttempts", 0),
    lockedUntilEpochMillis = record.optLong("lockedUntilEpochMillis", 0),
    lockSetElapsedRealtimeMillis = record.optLong("lockSetElapsedRealtimeMillis", 0),
    lockSetBootCount = record.optInt("lockSetBootCount", -1),
  )

  private fun writeLockState(record: JSONObject, state: LocalPinLockState) {
    record
      .put("failedAttempts", state.failedAttempts)
      .put("lockedUntilEpochMillis", state.lockedUntilEpochMillis)
      .put("lockSetElapsedRealtimeMillis", state.lockSetElapsedRealtimeMillis)
      .put("lockSetBootCount", state.lockSetBootCount)
  }

  private fun loadRoot(): JSONObject {
    val hasIv = prefs.contains("blobIv")
    val hasCiphertext = prefs.contains("encryptedBlob")
    if (!hasIv && !hasCiphertext) return JSONObject()
      .put("version", LOCAL_AUTH_VERSION)
      .put("authorizations", JSONObject())
    if (!hasIv || !hasCiphertext) throw LocalOfflineAuthException("DEVICE_SECURITY_FAILED")
    return try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, requireKey(), GCMParameterSpec(128, decodeBase64(prefs.getString("blobIv", "") ?: "")))
      cipher.updateAAD(LOCAL_AUTH_AAD)
      val plaintext = cipher.doFinal(decodeBase64(prefs.getString("encryptedBlob", "") ?: ""))
      val root = JSONObject(String(plaintext, Charsets.UTF_8))
      require(root.optInt("version") == LOCAL_AUTH_VERSION)
      root
    } catch (error: LocalOfflineAuthException) {
      throw error
    } catch (_: Exception) {
      throw LocalOfflineAuthException("DEVICE_SECURITY_FAILED")
    }
  }

  private fun saveRoot(root: JSONObject) {
    try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, ensureKey())
      cipher.updateAAD(LOCAL_AUTH_AAD)
      val ciphertext = cipher.doFinal(root.toString().toByteArray(Charsets.UTF_8))
      if (!prefs.edit()
          .putString("blobIv", base64Url(cipher.iv))
          .putString("encryptedBlob", base64Url(ciphertext))
          .commit()) {
        throw LocalOfflineAuthException("DEVICE_SECURITY_FAILED")
      }
    } catch (error: LocalOfflineAuthException) {
      throw error
    } catch (_: Exception) {
      throw LocalOfflineAuthException("DEVICE_SECURITY_FAILED")
    }
  }

  private fun ensureKey(): SecretKey {
    val keyStore = KeyStore.getInstance("AndroidKeyStore")
    keyStore.load(null)
    if (keyStore.containsAlias(LOCAL_AUTH_KEY_ALIAS)) return keyStore.getKey(LOCAL_AUTH_KEY_ALIAS, null) as SecretKey
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(KeyGenParameterSpec.Builder(
      LOCAL_AUTH_KEY_ALIAS,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setRandomizedEncryptionRequired(true)
      .build())
    return generator.generateKey()
  }

  private fun requireKey(): SecretKey {
    val keyStore = KeyStore.getInstance("AndroidKeyStore")
    keyStore.load(null)
    if (!keyStore.containsAlias(LOCAL_AUTH_KEY_ALIAS)) throw LocalOfflineAuthException("DEVICE_SECURITY_FAILED")
    return keyStore.getKey(LOCAL_AUTH_KEY_ALIAS, null) as SecretKey
  }

  private fun base64Url(value: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(value)

  private fun decodeBase64(value: String): ByteArray = try {
    Base64.getUrlDecoder().decode(value)
  } catch (_: Exception) {
    throw LocalOfflineAuthException("INVALID_OFFLINE_AUTHORIZATION")
  }
}

internal fun deriveLocalPinVerifier(pin: String, salt: ByteArray, algorithm: String): ByteArray {
  require(algorithm == "PBKDF2WithHmacSHA256" || algorithm == "PBKDF2WithHmacSHA1") { "DEVICE_SECURITY_FAILED" }
  val spec = PBEKeySpec(pin.toCharArray(), salt, LOCAL_PIN_KDF_ITERATIONS, LOCAL_PIN_VERIFIER_BITS)
  return try {
    SecretKeyFactory.getInstance(algorithm).generateSecret(spec).encoded
  } finally {
    spec.clearPassword()
  }
}
