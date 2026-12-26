package kr.co.bodyconditioner.charting.demo

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Separate encrypted transport replica, not the financial ledger or chart queue.
 * The JS journal remains authoritative. A result is removed only after its exact
 * receipt has been committed to IndexedDB. One process-owned instance per file. */
internal class BenefitSyncQueueStore internal constructor(
  private val blob: BlobIo,
  private val keyProvider: () -> SecretKey,
  private val clock: () -> Long = System::currentTimeMillis,
  private val maxBytes: Int = 32 * 1024 * 1024,
  private val resultReserve: Int = 11 * 1024 * 1024,
) {
  interface BlobIo { fun read(): ByteArray?; fun write(bytes: ByteArray) }
  data class Pending(val queueId: String, val attemptId: String, val scope: JSONObject,
    val action: String, val request: JSONObject, val requestHash: String)
  private var recovered = false

  constructor(context: Context) : this(AtomicBlob(File(context.noBackupFilesDir, "benefit-sync-queue-v1/queue.enc")), { androidKey() })

  @Synchronized fun enqueue(raw: JSONObject, beforeNewCopy: ((JSONObject) -> Unit)? = null): JSONObject {
    val input = BenefitNativeProtocol.validateInput(raw)
    val scope = scope(input.getJSONObject("expected"))
    val action = input.getString("action"); val request = input.getJSONObject("request")
    val original = when (action) { "push" -> request.getJSONObject("transaction"); "adopt" -> request.getJSONObject("review"); "resolve" -> request.getJSONObject("resolution"); else -> null }
    if (original != null) {
      require(original.opt("deviceId") == scope.getString("deviceId") && original.opt("storeId") == scope.getString("storeId")
        && original.opt("customerId") == request.getString("customerId") && validId(original.opt("id"))) { "BENEFIT_QUEUE_SCOPE_MISMATCH" }
    }
    val requestHash = hash(request)
    val key = JSONObject().put("scope", scope).put("action", action).put("customerId", request.getString("customerId"))
      .put("originalId", original?.getString("id") ?: requestHash)
    val queueId = hash(key)
    val root = read(); val entries = rows(root, "entries"); val results = rows(root, "results")
    val previous = (entries + results).firstOrNull { it.getString("queueId") == queueId }
    if (previous != null) require(previous.getString("requestHash") == requestHash) { "BENEFIT_QUEUE_ORIGINAL_CHANGED" }
    else {
      beforeNewCopy?.invoke(request)
      require(entries.size + results.size < MAX_ITEMS) { "BENEFIT_QUEUE_CAPACITY_REACHED" }
      entries.add(JSONObject().put("queueId", queueId).put("scope", scope).put("action", action).put("request", request)
        .put("requestHash", requestHash).put("state", "queued").put("attemptCount", 0).put("nextAttemptAt", 0)
        .put("createdAt", clock()).put("lastErrorCode", JSONObject.NULL))
      root.put("entries", JSONArray(entries)).put("jobAttempts", 0)
      write(root, maxBytes - resultReserve)
    }
    return JSONObject().put("queueId", queueId).put("requestHash", requestHash).put("durableReplica", true)
      .put("pcAcknowledged", false).put("duplicate", previous != null)
  }

  @Synchronized fun begin(requiredScope: JSONObject): Pending? {
    val required = scope(requiredScope); val root = read(); val entries = rows(root, "entries")
    // Never spend the storage needed to preserve a successful response. The UI
    // must collect existing results before another transfer can start.
    if (bytes(root).size > maxBytes - resultReserve || entries.any { it.optString("state") == "transferring" }) return null
    val entry = entries.firstOrNull { same(it.getJSONObject("scope"), required)
      && it.getString("state") in setOf("queued", "awaiting_network") && it.getLong("nextAttemptAt") <= clock() } ?: return null
    val attemptId = UUID.randomUUID().toString()
    entry.put("state", "transferring").put("attemptId", attemptId).put("attemptCount", entry.getInt("attemptCount") + 1)
    write(root)
    return Pending(entry.getString("queueId"), attemptId, copy(required), entry.getString("action"), copy(entry.getJSONObject("request")), entry.getString("requestHash"))
  }

  @Synchronized fun complete(batch: Pending, response: JSONObject) {
    val root = read(); val entries = rows(root, "entries"); val entry = current(entries, batch)
    BenefitNativeProtocol.validateResponse(JSONObject().put("expected", batch.scope).put("request", batch.request), response)
    val result = JSONObject().put("receiptId", UUID.randomUUID().toString()).put("queueId", batch.queueId)
      .put("scope", copy(batch.scope)).put("action", batch.action).put("request", copy(batch.request))
      .put("requestHash", batch.requestHash).put("response", copy(response)).put("responseHash", hash(response))
    val results = rows(root, "results"); results.add(result)
    entries.remove(entry)
    root.put("entries", JSONArray(entries)).put("results", JSONArray(results))
    write(root) // Failure leaves the old transmitting original intact.
  }

  @Synchronized fun fail(batch: Pending, errorCode: String) {
    val root = read(); val entries = rows(root, "entries")
    val entry = runCatching { current(entries, batch) }.getOrNull() ?: return // a newer pause wins
    val code = PairedHubProtocol.queuedErrorCode(errorCode) ?: "BENEFIT_EXCHANGE_FAILED"
    entry.put("state", when (disposition(code)) { "auth" -> "awaiting_auth"; "review" -> "review_required"; else -> "awaiting_network" })
      .put("lastErrorCode", code).put("nextAttemptAt", PairedSyncQueuePolicy.nextAttemptAt(clock(), entry.getInt("attemptCount")))
    entry.remove("attemptId"); write(root)
  }

  @Synchronized fun pause(errorCode: String) {
    val root = read(); var changed = false
    val code = PairedHubProtocol.queuedErrorCode(errorCode) ?: "AUTH_REQUIRED"
    for (entry in rows(root, "entries")) if (entry.getString("state") != "review_required") {
      entry.put("state", "awaiting_auth").put("lastErrorCode", code).put("nextAttemptAt", 0)
      entry.remove("attemptId"); changed = true
    }
    if (changed) write(root)
  }

  @Synchronized fun retry(requiredScope: JSONObject) {
    val required = scope(requiredScope); val root = read(); var changed = root.getInt("jobAttempts") != 0
    for (entry in rows(root, "entries")) if (same(entry.getJSONObject("scope"), required)
      && entry.getString("state") in setOf("awaiting_network", "awaiting_auth")) {
      entry.put("state", "queued").put("nextAttemptAt", 0).put("lastErrorCode", JSONObject.NULL); changed = true
    }
    root.put("jobAttempts", 0); if (changed) write(root)
  }

  @Synchronized fun noteJobAttempt() { val root = read(); root.put("jobAttempts", minOf(6, root.getInt("jobAttempts") + 1)); write(root) }

  @Synchronized fun status(requiredScope: JSONObject): JSONObject {
    val required = scope(requiredScope); val root = read()
    val entries = rows(root, "entries").filter { same(it.getJSONObject("scope"), required) }
    val resultCount = rows(root, "results").count { same(it.getJSONObject("scope"), required) }
    val counts = JSONObject(); STATES.forEach { state -> counts.put(state, entries.count { it.getString("state") == state }) }
    val collecting = bytes(root).size > maxBytes - resultReserve
    return JSONObject().put("scope", required).put("counts", counts).put("pendingCount", entries.size).put("resultCount", resultCount)
      .put("awaitingCollection", collecting).put("retryScheduled", !collecting && root.getInt("jobAttempts") < 6
        && entries.any { it.getString("state") in setOf("queued", "transferring", "awaiting_network") })
      .put("operations", JSONArray(entries.map { JSONObject().put("queueId", it.getString("queueId"))
        .put("requestHash", it.getString("requestHash")).put("action", it.getString("action")).put("state", it.getString("state"))
        .put("lastErrorCode", it.opt("lastErrorCode")).put("nextAttemptAt", it.getLong("nextAttemptAt")) }))
  }

  @Synchronized fun results(requiredScope: JSONObject): JSONObject {
    val required = scope(requiredScope)
    // One bounded response + original per IPC; do not return the whole queue.
    val matches = rows(read(), "results").filter { same(it.getJSONObject("scope"), required) }
    return JSONObject().put("scope", required).put("results", JSONArray(matches.take(1).map(::copy))).put("hasMore", matches.size > 1)
  }

  /** Native-only snapshot. Keep this file locked until the common queue saves
   * its verified retention cleanup and report; never recover or write a benefit
   * transfer while inspecting this snapshot. */
  @Synchronized fun <T> withCustomerCopyInspection(inspect: (JSONObject?) -> T): T {
    val root = try { read(recoverInterruptedTransfer = false) } catch (_: Exception) { null }
    return inspect(root)
  }

  @Synchronized fun acknowledge(requiredScope: JSONObject, ack: JSONObject, beforeRemove: ((JSONObject) -> Unit)? = null): JSONObject {
    val required = scope(requiredScope)
    require(ack.keys().asSequence().toSet() == setOf("receiptId", "queueId", "requestHash", "responseHash")
      && validUuid(ack.opt("receiptId")) && listOf("queueId", "requestHash", "responseHash").all { validHash(ack.opt(it)) }) { "BENEFIT_QUEUE_ACK_INVALID" }
    val root = read(); val results = rows(root, "results")
    val result = results.firstOrNull { it.getString("receiptId") == ack.getString("receiptId") }
    if (result != null) {
      require(same(result.getJSONObject("scope"), required) && listOf("queueId", "requestHash", "responseHash").all { result.get(it) == ack.get(it) }) { "BENEFIT_QUEUE_ACK_INVALID" }
      // Preserve native-verified body-free cleanup evidence before the normal
      // exact business ACK removes its transport receipt. A failed save leaves
      // that receipt available for the same ACK to resume.
      beforeRemove?.invoke(root)
      results.remove(result); root.put("results", JSONArray(results)); write(root)
    }
    return JSONObject().put("acknowledged", true).put("receiptId", ack.getString("receiptId"))
  }

  private fun current(entries: List<JSONObject>, batch: Pending): JSONObject {
    val entry = entries.firstOrNull { it.getString("queueId") == batch.queueId }
    require(entry != null && entry.optString("state") == "transferring" && entry.optString("attemptId") == batch.attemptId
      && entry.getString("requestHash") == batch.requestHash && hash(batch.request) == batch.requestHash
      && entry.getString("action") == batch.action && same(entry.getJSONObject("scope"), batch.scope)) { "BENEFIT_QUEUE_ATTEMPT_CHANGED" }
    return entry
  }

  private fun read(recoverInterruptedTransfer: Boolean = true): JSONObject {
    val encoded = blob.read()
    val root = if (encoded == null) JSONObject().put("version", 1).put("entries", JSONArray()).put("results", JSONArray()).put("jobAttempts", 0) else decrypt(encoded)
    try {
      require(root.getInt("version") == 1 && root.getInt("jobAttempts") in 0..6)
      val entries = rows(root, "entries"); val results = rows(root, "results")
      require(entries.size + results.size <= MAX_ITEMS)
      val ids = mutableSetOf<String>()
      for (entry in entries + results) {
        require(validHash(entry.opt("queueId")) && ids.add(entry.getString("queueId")) && validHash(entry.opt("requestHash")))
        scope(entry.getJSONObject("scope")); require(entry.getString("action") in BenefitNativeProtocol.actions)
        require(hash(entry.getJSONObject("request")) == entry.getString("requestHash"))
      }
      for (entry in entries) require(entry.getString("state") in STATES && entry.getInt("attemptCount") >= 0 && entry.getLong("nextAttemptAt") >= 0)
      for (result in results) require(validUuid(result.opt("receiptId")) && hash(result.getJSONObject("response")) == result.getString("responseHash"))
      if (recoverInterruptedTransfer && !recovered) {
        var changed = false
        for (entry in entries) if (entry.getString("state") == "transferring") {
          entry.put("state", "queued").put("nextAttemptAt", 0).put("lastErrorCode", "PROCESS_INTERRUPTED"); entry.remove("attemptId"); changed = true
        }
        if (changed) write(root)
        recovered = true
      }
      return root
    } catch (error: Exception) {
      if (error.message?.startsWith("BENEFIT_QUEUE_STORAGE") == true) throw error
      throw IllegalStateException("BENEFIT_QUEUE_STORAGE_INVALID", error)
    }
  }

  private fun write(root: JSONObject, limit: Int = maxBytes) {
    val plain = bytes(root)
    require(plain.size <= limit) { "BENEFIT_QUEUE_CAPACITY_REACHED" }
    try {
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, keyProvider()) // AndroidKeyStore generates its own IV.
      require(cipher.iv.size == 12); cipher.updateAAD(AAD)
      val encrypted = cipher.doFinal(plain)
      val output = ByteArrayOutputStream()
      DataOutputStream(output).use { it.writeInt(MAGIC); it.write(cipher.iv); it.writeInt(encrypted.size); it.write(encrypted) }
      blob.write(output.toByteArray())
    } catch (error: Exception) { throw IllegalStateException("BENEFIT_QUEUE_STORAGE_FAILED", error) }
  }

  private fun decrypt(encoded: ByteArray): JSONObject {
    try {
      require(encoded.size <= maxBytes + 36)
      DataInputStream(ByteArrayInputStream(encoded)).use { input ->
        require(input.readInt() == MAGIC)
        val iv = ByteArray(12); input.readFully(iv)
        val size = input.readInt(); require(size in 16..(maxBytes + 16) && input.available() == size)
        val ciphertext = ByteArray(size); input.readFully(ciphertext)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding"); cipher.init(Cipher.DECRYPT_MODE, keyProvider(), GCMParameterSpec(128, iv)); cipher.updateAAD(AAD)
        return JSONObject(String(cipher.doFinal(ciphertext), Charsets.UTF_8))
      }
    } catch (error: Exception) { throw IllegalStateException("BENEFIT_QUEUE_STORAGE_AUTH_FAILED", error) }
  }

  private class AtomicBlob(target: File) : BlobIo {
    private val file = AtomicFile(target)
    override fun read(): ByteArray? = try {
      // AtomicFile also recovers its backup after an interrupted replacement.
      file.openRead().use { input ->
        val result = ByteArrayOutputStream(); val chunk = ByteArray(8192)
        while (true) { val n = input.read(chunk); if (n < 0) break
          require(result.size() <= 32 * 1024 * 1024 + 36 - n) { "BENEFIT_QUEUE_STORAGE_AUTH_FAILED" }; result.write(chunk, 0, n) }
        result.toByteArray()
      }
    } catch (error: java.io.FileNotFoundException) {
      if (file.baseFile.exists() || File(file.baseFile.path + ".bak").exists()) throw IllegalStateException("BENEFIT_QUEUE_STORAGE_FAILED", error)
      null
    }
    override fun write(bytes: ByteArray) {
      file.baseFile.parentFile?.let { require(it.isDirectory || it.mkdirs()) { "BENEFIT_QUEUE_STORAGE_FAILED" } }
      val stream = file.startWrite()
      try { stream.write(bytes); file.finishWrite(stream) } catch (error: Exception) { file.failWrite(stream); throw error }
    }
  }

  companion object {
    const val KEY_ALIAS = "bc_benefit_sync_queue_v1"
    private const val MAGIC = 0x42434231
    private const val MAX_ITEMS = 256
    private val AAD = "bc-benefit-sync-queue-v1".toByteArray(Charsets.UTF_8)
    private val STATES = setOf("queued", "transferring", "awaiting_network", "awaiting_auth", "review_required")
    fun scope(value: JSONObject): JSONObject {
      val result = JSONObject(); for (key in listOf("realmId", "deviceId", "storeId")) {
        require(validId(value.opt(key))) { "BENEFIT_QUEUE_SCOPE_MISMATCH" }; result.put(key, value.getString(key))
      }; return result
    }
    fun disposition(code: String): String = when {
      code in setOf("BENEFIT_SESSION_CHANGED", "BENEFIT_CURRENT_SESSION_REQUIRED", "BENEFIT_AUTHORIZATION_REQUIRED", "BENEFIT_DEVICE_AUTHORIZATION_REQUIRED")
        || PairedSyncQueuePolicy.failureDisposition(code) == PairedSyncQueuePolicy.FailureDisposition.WAIT_FOR_AUTH -> "auth"
      code in setOf("INVALID_BENEFIT_REQUEST", "BENEFIT_REQUEST_TOO_LARGE", "BENEFIT_RESPONSE_TOO_LARGE", "BENEFIT_RESPONSE_INVALID", "BENEFIT_SOURCE_CHANGED",
        "BENEFIT_REVIEW_CHANGED", "INVALID_BENEFIT_RESOLUTION", "BENEFIT_RESOLUTION_ID_REUSED",
        "BENEFIT_QUEUE_SCOPE_MISMATCH", "BENEFIT_QUEUE_ORIGINAL_CHANGED", "BENEFIT_QUEUE_ACK_INVALID", "BENEFIT_QUEUE_STORAGE_INVALID", "BENEFIT_QUEUE_STORAGE_AUTH_FAILED") -> "review"
      else -> "network"
    }
    private fun validId(value: Any?) = value is String && value.isNotEmpty() && value.length <= 2048 && value.trim() == value
    private fun validHash(value: Any?) = value is String && Regex("^sha256:[A-Za-z0-9_-]{43}$").matches(value)
    private fun validUuid(value: Any?) = value is String && Regex("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$").matches(value)
    private fun bytes(value: JSONObject) = PairedHubProtocol.canonicalJson(value).toByteArray(Charsets.UTF_8)
    private fun hash(value: JSONObject) = "sha256:" + PairedHubProtocol.sha256Base64Url(bytes(value))
    private fun copy(value: JSONObject) = JSONObject(PairedHubProtocol.canonicalJson(value))
    private fun same(a: JSONObject, b: JSONObject) = PairedHubProtocol.canonicalJson(a) == PairedHubProtocol.canonicalJson(b)
    private fun rows(root: JSONObject, key: String): MutableList<JSONObject> = root.getJSONArray(key).let { a -> (0 until a.length()).map { a.getJSONObject(it) }.toMutableList() }
    private fun androidKey(): SecretKey {
      val store = KeyStore.getInstance("AndroidKeyStore"); store.load(null)
      if (store.containsAlias(KEY_ALIAS)) return store.getKey(KEY_ALIAS, null) as SecretKey
      val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
      generator.init(KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setRandomizedEncryptionRequired(true).setUserAuthenticationRequired(false).build())
      return generator.generateKey()
    }
  }
}
