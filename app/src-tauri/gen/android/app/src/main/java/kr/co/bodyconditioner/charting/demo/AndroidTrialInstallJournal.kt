package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID

// App-private local observations only; this neither installs nor sends reports.
internal class AndroidTrialInstallJournal(
  private val io: BlobIo,
  private val sign: (String) -> String,
  private val verify: (String, String) -> Boolean,
  private val processToken: String,
  private val clock: () -> String = { Instant.now().toString() },
) {
  interface BlobIo { fun read(): ByteArray?; fun write(bytes: ByteArray) }

  @Synchronized
  fun prepare(status: JSONObject, observation: JSONObject, database: JSONObject, profile: PairedHubProtocol.DeviceProfile,
    nativeStorage: JSONObject, installedApkSha256: String): JSONObject {
    validateDatabase(database, observation)
    validateStorage(nativeStorage, observation.getJSONObject("native").getJSONObject("nativeFormats"))
    require(hashValid(installedApkSha256)) { "ANDROID_INSTALL_RECORD_INVALID" }
    val body = JSONObject().put("schema", RECORD_SCHEMA).put("attemptId", UUID.randomUUID().toString())
      .put("preparedAt", clock()).put("processToken", processToken)
      .put("status", JSONObject(status.toString()))
      .put("profile", profileBinding(profile))
      .put("observation", JSONObject(observation.toString())).put("database", JSONObject(database.toString()))
      .put("nativeStorage", JSONObject(nativeStorage.toString())).put("installedApkSha256", installedApkSha256)
    val canonical = PairedHubProtocol.canonicalJson(body)
    val envelope = JSONObject().put("schema", ENVELOPE_SCHEMA).put("body", body)
      .put("bodySha256", sha256(canonical)).put("signature", sign(canonical))
    val bytes = envelope.toString().toByteArray(Charsets.UTF_8)
    require(bytes.size <= MAX_BYTES) { "ANDROID_INSTALL_RECORD_INVALID" }
    io.write(bytes)
    val saved = read() ?: throw IllegalStateException("ANDROID_INSTALL_RECORD_UNAVAILABLE")
    require(same(saved, body)) { "ANDROID_INSTALL_RECORD_INVALID" }
    return body
  }

  @Synchronized
  fun read(): JSONObject? {
    val bytes = io.read() ?: return null
    require(bytes.isNotEmpty() && bytes.size <= MAX_BYTES) { "ANDROID_INSTALL_RECORD_INVALID" }
    val envelope = JSONObject(String(bytes, Charsets.UTF_8))
    require(exact(envelope, setOf("schema", "body", "bodySha256", "signature")) && envelope.getString("schema") == ENVELOPE_SCHEMA) { "ANDROID_INSTALL_RECORD_INVALID" }
    val body = envelope.getJSONObject("body")
    val canonical = PairedHubProtocol.canonicalJson(body)
    require(envelope.getString("bodySha256") == sha256(canonical) && verify(canonical, envelope.getString("signature"))) { "ANDROID_INSTALL_RECORD_INVALID" }
    require(exact(body, setOf("schema", "attemptId", "preparedAt", "processToken", "status", "profile", "observation", "database", "nativeStorage", "installedApkSha256"))
      && body.getString("schema") == RECORD_SCHEMA && UUID.fromString(body.getString("attemptId")).toString() == body.getString("attemptId")
      && body.getString("processToken").isNotBlank() && hashValid(body.getString("installedApkSha256"))) { "ANDROID_INSTALL_RECORD_INVALID" }
    Instant.parse(body.getString("preparedAt"))
    val binding = body.getJSONObject("profile")
    require(exact(binding, setOf("realmId", "deviceId", "storeId", "spkiSha256"))) { "ANDROID_INSTALL_RECORD_INVALID" }
    val profile = PairedHubProtocol.DeviceProfile("", binding.getString("realmId"), "", binding.getString("spkiSha256"), binding.getString("deviceId"), binding.getString("storeId"))
    val observed = body.getJSONObject("observation")
    PairedHubProtocol.validateAndroidTrialStatus(body.getJSONObject("status"), observed, observed.getJSONObject("native"), profile, body.getJSONObject("status").getString("offerId"))
    validateDatabase(body.getJSONObject("database"), observed)
    validateStorage(body.getJSONObject("nativeStorage"), observed.getJSONObject("native").getJSONObject("nativeFormats"))
    return body
  }

  fun emptyResult(state: String = "none", code: String? = null): JSONObject = JSONObject()
    .put("schema", RESULT_SCHEMA).put("attemptId", JSONObject.NULL).put("state", state)
    .put("code", code ?: JSONObject.NULL).put("expected", JSONObject.NULL).put("observed", JSONObject.NULL)
    .put("observedAt", clock()).put("semantics", semantics())

  @Synchronized
  fun observe(record: JSONObject, observation: JSONObject, database: JSONObject, profile: PairedHubProtocol.DeviceProfile,
    nativeStorage: JSONObject, installedApkSha256: String, splitApksPresent: Boolean): JSONObject {
    val status = record.getJSONObject("status")
    val metadata = status.getJSONObject("metadata")
    val expected = JSONObject().put("offerId", status.getString("offerId")).put("target", status.getJSONObject("target"))
      .put("package", JSONObject().put("packageId", metadata.getString("packageId")).put("versionName", metadata.getString("versionName")).put("versionCode", metadata.getLong("versionCode")))
      .put("apkSha256", metadata.getString("sha256"))
    val result = emptyResult().put("attemptId", record.getString("attemptId")).put("expected", expected)
    if (record.getString("processToken") == processToken) return result.put("state", "awaiting_restart").put("code", "ANDROID_INSTALL_RESTART_REQUIRED")
    val current = observation.getJSONObject("native")
    result.put("observed", JSONObject().put("package", current.getJSONObject("package")).put("apkSha256", installedApkSha256)
      .put("currentSignerSha256", current.getJSONArray("currentSignerSha256")).put("nativeFormats", current.getJSONObject("nativeFormats"))
      .put("clientFormats", current.getJSONObject("clientFormats")).put("database", database))
    fun mismatch(code: String): JSONObject = result.put("state", "different_package").put("code", code)
    fun unknown(code: String): JSONObject = result.put("state", "unknown").put("code", code)
    if (!same(record.getJSONObject("profile"), profileBinding(profile))) return unknown("ANDROID_INSTALL_DEVICE_CHANGED")
    try {
      validateDatabase(database, observation)
      validateStorage(nativeStorage, current.getJSONObject("nativeFormats"))
    } catch (error: Exception) { return unknown(if (error.message == "ANDROID_INSTALL_FORMATS_CHANGED") "ANDROID_INSTALL_FORMATS_CHANGED" else "ANDROID_INSTALL_STORAGE_CHANGED") }
    if (!same(database, record.getJSONObject("database"))) return unknown("ANDROID_INSTALL_STORAGE_CHANGED")
    for (key in listOf("syncQueueDocument", "localOfflineAuth")) {
      if (record.getJSONObject("nativeStorage").getJSONObject(key).getBoolean("present") && !nativeStorage.getJSONObject(key).getBoolean("present")) return unknown("ANDROID_INSTALL_STORAGE_CHANGED")
    }
    if (splitApksPresent || !hashValid(installedApkSha256)) return mismatch("ANDROID_INSTALL_APK_CHANGED")
    val signers = current.getJSONArray("currentSignerSha256")
    if (signers.length() != 1 || signers.getString(0) != metadata.getString("signerSha256")) return mismatch("ANDROID_INSTALL_SIGNER_CHANGED")
    val before = record.getJSONObject("observation").getJSONObject("native")
    if (same(current.getJSONObject("package"), before.getJSONObject("package")) && installedApkSha256 == record.getString("installedApkSha256")) {
      return result.put("state", "previous_version").put("code", "ANDROID_INSTALL_PREVIOUS_VERSION")
    }
    if (!same(current.getJSONObject("package"), expected.getJSONObject("package")) || installedApkSha256 != metadata.getString("sha256")) return mismatch("ANDROID_INSTALL_APK_CHANGED")
    val evidence = status.getJSONObject("evidence")
    if (!same(current.getJSONObject("nativeFormats"), evidence.getJSONObject("androidCompiledFormatVerification").getJSONObject("formats"))
      || !same(current.getJSONObject("clientFormats"), evidence.getJSONObject("androidClientFormatVerification").getJSONObject("report").getJSONObject("formats"))) return unknown("ANDROID_INSTALL_FORMATS_CHANGED")
    return result.put("state", "candidate_installed").put("code", "ANDROID_INSTALL_CANDIDATE_OBSERVED")
  }

  companion object {
    val CURRENT_PROCESS_TOKEN: String = UUID.randomUUID().toString()
    const val RESULT_SCHEMA = "BC-ANDROID-TRIAL-INSTALL-RESULT-1"
    private const val RECORD_SCHEMA = "BC-ANDROID-TRIAL-INSTALL-RECORD-1"
    private const val ENVELOPE_SCHEMA = "BC-ANDROID-TRIAL-INSTALL-JOURNAL-1"
    private const val MAX_BYTES = 1024 * 1024
    fun same(a: JSONObject, b: JSONObject) = PairedHubProtocol.canonicalJson(a) == PairedHubProtocol.canonicalJson(b)
    private fun exact(value: JSONObject, keys: Set<String>) = value.keys().asSequence().toSet() == keys
    private fun hashValid(value: String) = value.matches(Regex("[a-f0-9]{64}"))
    private fun sha256(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it.toInt() and 255) }
    private fun profileBinding(profile: PairedHubProtocol.DeviceProfile) = JSONObject().put("realmId", profile.realmId)
      .put("deviceId", profile.deviceId).put("storeId", profile.storeId).put("spkiSha256", profile.spkiSha256)
    fun validateDatabase(database: JSONObject, observation: JSONObject) {
      require(exact(database, setOf("name", "version")) && database.getString("name").isNotBlank() && database.getString("name").length <= 255
        && database.getLong("version") > 0 && database.getLong("version") == observation.getLong("openedClinicDatabaseVersion")) { "ANDROID_INSTALL_STORAGE_CHANGED" }
      val native = observation.getJSONObject("native")
      require(same(native.getJSONObject("clientFormats"), observation.getJSONObject("rendererFormats"))
        && database.getLong("version") == native.getJSONObject("clientFormats").getLong("clinicDatabase")) { "ANDROID_INSTALL_FORMATS_CHANGED" }
    }
    fun validateStorage(storage: JSONObject, formats: JSONObject) {
      require(exact(storage, setOf("syncQueueDocument", "localOfflineAuth"))) { "ANDROID_INSTALL_STORAGE_CHANGED" }
      for (key in listOf("syncQueueDocument", "localOfflineAuth")) {
        val value = storage.getJSONObject(key)
        require(exact(value, setOf("present", "version")) && (if (value.getBoolean("present")) value.getInt("version") == formats.getInt(key) else value.isNull("version"))) { "ANDROID_INSTALL_STORAGE_CHANGED" }
      }
    }
    private fun semantics() = JSONObject().put("purpose", "local_native_installation_observation")
      .put("centralReception", "not_sent").put("businessReadiness", "not_checked")
  }
}
