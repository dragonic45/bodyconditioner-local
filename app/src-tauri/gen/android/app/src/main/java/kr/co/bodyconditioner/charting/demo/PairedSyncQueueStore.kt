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
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class PairedSyncQueueStore internal constructor(
  private val blobIo: BlobIo,
  private val keyProvider: () -> SecretKey,
  private val clock: () -> Long = { System.currentTimeMillis() },
  private val maxDocumentBytes: Int = MAX_DOCUMENT_BYTES,
  private val acknowledgementReserveBytes: Int = ACKNOWLEDGEMENT_RESERVE_BYTES,
) {
  private var recoveredInterruptedTransfers = false

  internal interface BlobIo {
    fun read(): ByteArray?
    fun write(bytes: ByteArray)
  }

  internal data class QueueScope(
    val realmId: String,
    val deviceId: String,
    val storeId: String,
  ) {
    fun toJson(): JSONObject = JSONObject()
      .put("realmId", realmId)
      .put("deviceId", deviceId)
      .put("storeId", storeId)
  }

  internal data class PendingBatch(
    val operationIds: List<String>,
    val operations: JSONArray,
    val lastPulledServerSeq: Long,
    val realmId: String,
    val deviceId: String,
    val storeId: String,
  )

  constructor(context: Context) : this(
    AndroidAtomicBlobIo(
      File(context.noBackupFilesDir, "paired-sync-queue-v1/queue.enc"),
    ),
    { ensureAndroidKey() },
    { System.currentTimeMillis() },
  )

  @Synchronized
  fun enqueue(operations: JSONArray, lastPulledServerSeq: Long): JSONObject {
    require(operations.length() in 1..PairedSyncQueuePolicy.MAX_BATCH_OPERATIONS) { "INVALID_ENVELOPE" }
    val root = readRoot(recoverInterruptedTransfer = true)
    val entries = root.getJSONArray("entries")
    val existingById = (0 until entries.length()).associate { index ->
      val entry = entries.getJSONObject(index)
      entry.getString("operationId") to entry
    }
    val prepared = mutableListOf<Pair<JSONObject, String>>()
    val seen = linkedMapOf<String, String>()
    var incomingScope: QueueScope? = null
    for (index in 0 until operations.length()) {
      val operation = JSONObject(PairedHubProtocol.canonicalJson(operations.getJSONObject(index)))
      validateEnvelope(operation)
      val operationScope = scopeOf(operation)
      if (incomingScope == null) incomingScope = operationScope
      if (incomingScope != operationScope) throw QueueStoreException("SYNC_QUEUE_SCOPE_MISMATCH")
      val operationId = operation.getString("operationId")
      val canonical = PairedHubProtocol.canonicalJson(operation)
      val fingerprint = sha256(canonical.toByteArray(Charsets.UTF_8))
      val priorFingerprint = seen.putIfAbsent(operationId, fingerprint)
      if (priorFingerprint != null && priorFingerprint != fingerprint) {
        throw QueueStoreException("OPERATION_ID_REUSED")
      }
      val existing = existingById[operationId]
      if (existing != null && existing.getString("fingerprint") != fingerprint) {
        throw QueueStoreException("OPERATION_ID_REUSED")
      }
      prepared += operation to fingerprint
    }
    PairedCustomerQueueCleanup.rejectReintroduced(root, operations)

    val accepted = JSONArray()
    val duplicate = JSONArray()
    val now = clock()
    prepared.forEach { (operation, fingerprint) ->
      val operationId = operation.getString("operationId")
      if (existingById.containsKey(operationId)) {
        duplicate.put(operationId)
      } else {
        entries.put(JSONObject()
          .put("operationId", operationId)
          .put("fingerprint", fingerprint)
          .put("scope", incomingScope!!.toJson())
          .put("envelope", operation)
          .put("state", PairedSyncQueuePolicy.State.QUEUED.wireName)
          .put("attemptCount", 0)
          .put("lastErrorCode", JSONObject.NULL)
          .put("nextAttemptAt", JSONObject.NULL)
          .put("resultReceiptId", JSONObject.NULL)
          .put("createdAt", now)
          .put("updatedAt", now))
        accepted.put(operationId)
      }
    }
    val cursor = cursorFor(root, incomingScope!!, create = true)!!
    cursor.put("lastPulledServerSeq", maxOf(cursor.optLong("lastPulledServerSeq", 0), lastPulledServerSeq.coerceAtLeast(0)))
    root.put("jobAttemptCount", 0)
    writeRoot(root, (maxDocumentBytes - acknowledgementReserveBytes).coerceAtLeast(0))
    return JSONObject()
      .put("durableReplica", true)
      .put("pcAcknowledged", false)
      .put("acceptedOperationIds", accepted)
      .put("duplicateOperationIds", duplicate)
      .put("queueStatus", statusFromRoot(root, incomingScope))
  }

  @Synchronized
  fun customerDeviceReports(scope: QueueScope, benefitQueue: JSONObject? = null): JSONArray {
    val root = readRoot(recoverInterruptedTransfer = false)
    val before = PairedHubProtocol.canonicalJson(root)
    val reports = PairedCustomerQueueCleanup.collectReports(root, scope, clock(), benefitQueue)
    if (before != PairedHubProtocol.canonicalJson(root)) writeRoot(root)
    return reports
  }

  @Synchronized
  fun rejectFinancialReintroduced(scope: QueueScope, request: JSONObject) {
    PairedCustomerFinancialQueueInspection.rejectReintroduced(readRoot(recoverInterruptedTransfer = false), scope, request)
  }

  @Synchronized
  fun acceptCustomerDeviceResponse(scope: QueueScope, response: JSONObject, sentReports: JSONArray? = null, benefitQueue: JSONObject? = null): Boolean {
    // Older PC versions have no result extension. Preserve the pending report
    // and queue exactly; ordinary sync must remain usable during upgrades.
    if (!PairedCustomerQueueCleanup.hasResultExtension(response)) return false
    val root = readRoot(recoverInterruptedTransfer = false)
    val before = PairedHubProtocol.canonicalJson(root)
    PairedCustomerUseControl.observe(root, scope, response)
    PairedCustomerQueueCleanup.acknowledgeReports(root, scope, response.optJSONArray("customerDeviceResultAcknowledgements") ?: JSONArray(), sentReports)
    PairedCustomerQueueCleanup.observe(root, scope, response)
    val reports = PairedCustomerQueueCleanup.collectReports(root, scope, clock(), benefitQueue)
    if (before != PairedHubProtocol.canonicalJson(root)) writeRoot(root)
    return reports.length() > 0
  }

  @Synchronized
  fun beginBatch(requiredScope: QueueScope? = null): PendingBatch? {
    val root = readRoot(recoverInterruptedTransfer = true)
    val now = clock()
    val entries = root.getJSONArray("entries")
    val selected = mutableListOf<JSONObject>()
    val selectedOperations = JSONArray()
    var selectedScope = requiredScope
    var changed = false
    val entriesById = (0 until entries.length()).associate { index ->
      val entry = entries.getJSONObject(index)
      entry.getString("operationId") to entry
    }
    val dependencyIdsByResolution = linkedMapOf<String, List<String>>()
    for (index in 0 until entries.length()) {
      val entry = entries.getJSONObject(index)
      val envelope = entry.optJSONObject("envelope") ?: continue
      val dependencyIds = authorReviewDependencyIds(envelope)
      if (dependencyIds.isNotEmpty()) dependencyIdsByResolution[entry.getString("operationId")] = dependencyIds
    }
    val referencedEvidenceIds = dependencyIdsByResolution.values.flatten().toSet()
    val handledIds = linkedSetOf<String>()
    fun isReady(entry: JSONObject): Boolean {
      val state = entry.getString("state")
      return (state == "queued" || state == "awaiting_network")
        && (entry.optLongOrNull("nextAttemptAt") ?: 0L) <= now
        && entry.optJSONObject("envelope") != null
        && PairedCustomerUseControl.allowed(root, entry.getJSONObject("envelope"))
    }
    for (index in 0 until entries.length()) {
      val entry = entries.getJSONObject(index)
      val operationId = entry.getString("operationId")
      if (operationId in handledIds || operationId in referencedEvidenceIds || !isReady(entry)) continue
      val entryScope = scopeFromJson(entry.getJSONObject("scope"))
      if (selectedScope != null && selectedScope != entryScope) continue
      val groupEntries = mutableListOf<JSONObject>()
      val initialDependencies = dependencyIdsByResolution[operationId]
      if (initialDependencies == null) {
        groupEntries += entry
      } else {
        val resolutionIds = linkedSetOf(operationId)
        val evidenceIds = linkedSetOf<String>().also { it.addAll(initialDependencies) }
        var expanded = true
        while (expanded) {
          expanded = false
          dependencyIdsByResolution.forEach { (candidateId, candidateDependencies) ->
            // A reviewed envelope can itself contain a previous review. Include
            // that ancestor's evidence too, as well as sibling reviews sharing
            // evidence; otherwise a recovered chain can be sent incomplete.
            if (candidateId !in resolutionIds &&
              (candidateId in evidenceIds || candidateDependencies.any { it in evidenceIds })) {
              resolutionIds += candidateId
              evidenceIds += candidateDependencies
              expanded = true
            }
          }
        }
        val evidenceEntries = evidenceIds.mapNotNull(entriesById::get)
        val resolutionEntries = resolutionIds.mapNotNull(entriesById::get)
        val completeGroup = evidenceEntries.size == evidenceIds.size
          && resolutionEntries.size == resolutionIds.size
          && (evidenceEntries + resolutionEntries).all { candidate ->
            isReady(candidate) && scopeFromJson(candidate.getJSONObject("scope")) == entryScope
          }
        // A resolution is never sent without every referenced immutable
        // envelope. A prior evidence-only receipt may temporarily compact the
        // envelope; after JS consumes it, the preserved IndexedDB original is
        // re-enqueued and this group becomes ready again.
        if (!completeGroup) continue
        groupEntries += evidenceEntries
        groupEntries += resolutionEntries
      }
      val uniqueGroupEntries = groupEntries.distinctBy { it.getString("operationId") }
      val groupOperations = JSONArray()
      uniqueGroupEntries.forEach { candidate -> groupOperations.put(candidate.getJSONObject("envelope")) }
      val lastPulledServerSeq = cursorFor(root, entryScope, false)?.optLong("lastPulledServerSeq", 0) ?: 0
      val groupBytes = estimatePushCoreBytes(entryScope, lastPulledServerSeq, groupOperations)
      if (uniqueGroupEntries.size > PairedSyncQueuePolicy.MAX_BATCH_OPERATIONS || groupBytes > PUSH_BYTE_BUDGET) {
        val reviewEntries = if (initialDependencies == null) uniqueGroupEntries else {
          uniqueGroupEntries.filter { dependencyIdsByResolution.containsKey(it.getString("operationId")) }
        }
        reviewEntries.forEach { candidate ->
          candidate.put("state", PairedSyncQueuePolicy.State.REVIEW_REQUIRED.wireName)
          candidate.put("lastErrorCode", "REQUEST_TOO_LARGE")
          candidate.put("nextAttemptAt", JSONObject.NULL)
          candidate.put("updatedAt", now)
          handledIds += candidate.getString("operationId")
        }
        changed = true
        continue
      }
      val candidate = JSONArray(PairedHubProtocol.canonicalJson(selectedOperations))
      uniqueGroupEntries.forEach { candidate.put(it.getJSONObject("envelope")) }
      if (selected.size + uniqueGroupEntries.size > PairedSyncQueuePolicy.MAX_BATCH_OPERATIONS
        || estimatePushCoreBytes(entryScope, lastPulledServerSeq, candidate) > PUSH_BYTE_BUDGET
      ) break
      if (selectedScope == null) selectedScope = entryScope
      selected += uniqueGroupEntries
      uniqueGroupEntries.forEach { selectedOperations.put(it.getJSONObject("envelope")) }
      handledIds += uniqueGroupEntries.map { it.getString("operationId") }
      if (selected.size == PairedSyncQueuePolicy.MAX_BATCH_OPERATIONS) break
    }
    if (selected.isEmpty()) {
      if (changed) writeRoot(root)
      return null
    }
    val operations = JSONArray()
    selected.forEach { entry ->
      entry.put("state", PairedSyncQueuePolicy.State.TRANSFERRING.wireName)
      entry.put("attemptCount", entry.optInt("attemptCount", 0) + 1)
      entry.put("lastErrorCode", JSONObject.NULL)
      entry.put("nextAttemptAt", JSONObject.NULL)
      entry.put("updatedAt", now)
      operations.put(JSONObject(PairedHubProtocol.canonicalJson(entry.getJSONObject("envelope"))))
    }
    writeRoot(root)
    return PendingBatch(
      operationIds = selected.map { it.getString("operationId") },
      operations = operations,
      lastPulledServerSeq = cursorFor(root, requireNotNull(selectedScope), create = false)
        ?.optLong("lastPulledServerSeq", 0) ?: 0,
      realmId = requireNotNull(selectedScope).realmId,
      deviceId = selectedScope.deviceId,
      storeId = selectedScope.storeId,
    )
  }

  fun complete(batch: PendingBatch, response: JSONObject, commitFence: ((() -> Unit) -> Unit)? = null): JSONObject {
    var result: JSONObject? = null
    val commit = { synchronized(this) { result = completeLocked(batch, response, commitFence != null) }; Unit }
    // Always acquire the native auth/connection fence before the queue lock,
    // matching logout's lock order. No network work runs in this callback.
    if (commitFence == null) commit() else commitFence(commit)
    return result ?: throw QueueStoreException("INVALID_ACK")
  }

  private fun completeLocked(batch: PendingBatch, response: JSONObject, trustedCleanup: Boolean): JSONObject {
    val root = readRoot(recoverInterruptedTransfer = false)
    val entries = root.getJSONArray("entries")
    val byId = (0 until entries.length()).associate { index ->
      val entry = entries.getJSONObject(index)
      entry.getString("operationId") to entry
    }
    val acknowledgements = response.optJSONArray("acknowledgements")
      ?: throw QueueStoreException("INVALID_ACK")
    val acknowledgementsById = linkedMapOf<String, JSONObject>()
    for (index in 0 until acknowledgements.length()) {
      val acknowledgement = acknowledgements.optJSONObject(index) ?: throw QueueStoreException("INVALID_ACK")
      val operationId = acknowledgement.optString("operationId")
      if (operationId.isBlank() || acknowledgementsById.put(operationId, acknowledgement) != null) {
        throw QueueStoreException("INVALID_ACK")
      }
    }
    if (batch.operationIds.toSet() != acknowledgementsById.keys) throw QueueStoreException("INVALID_ACK")

    val receiptId = UUID.randomUUID().toString()
    val now = clock()
    batch.operationIds.forEach { operationId ->
      val entry = byId[operationId] ?: throw QueueStoreException("INVALID_ACK")
      if (entry.getString("state") != PairedSyncQueuePolicy.State.TRANSFERRING.wireName) {
        throw QueueStoreException("INVALID_ACK")
      }
      val acknowledgement = acknowledgementsById.getValue(operationId)
      val ackStatus = acknowledgement.optString("status")
      val nextState = when (ackStatus) {
        "applied", "duplicate" -> PairedSyncQueuePolicy.State.ACKNOWLEDGED
        "conflict", "rejected" -> PairedSyncQueuePolicy.State.REVIEW_REQUIRED
        "redacted_by_customer_request" -> {
          validateCustomerCleanupAck(entry, acknowledgement, response, batch)
          PairedSyncQueuePolicy.State.REVIEW_REQUIRED
        }
        else -> throw QueueStoreException("INVALID_ACK")
      }
      entry.put("state", nextState.wireName)
      entry.put("lastErrorCode", if (ackStatus == "redacted_by_customer_request") "CUSTOMER_DATA_REQUEST_CLEANUP_PENDING"
        else acknowledgement.optString("errorCode").takeIf { it.isNotBlank() } ?: JSONObject.NULL)
      entry.put("resultReceiptId", receiptId)
      entry.put("updatedAt", now)
      // Once the PC response is journaled atomically, IndexedDB remains the
      // original-envelope authority. Compact the native payload copy so the
      // receipt always has room; operationId/fingerprint/status remain until
      // JS applies that receipt and explicitly acknowledges it.
      entry.remove("envelope")
    }
    // The current PC response remains an ordinary durable receipt for JS. Only
    // older managed copies are projected, under a native transport commit fence.
    if (trustedCleanup) PairedCustomerQueueCleanup.apply(root, batch, response, now)
    root.getJSONArray("results").put(JSONObject()
      .put("receiptId", receiptId)
      .put("operationIds", JSONArray(batch.operationIds))
      .put("scope", QueueScope(batch.realmId, batch.deviceId, batch.storeId).toJson())
      .put("response", JSONObject(PairedHubProtocol.canonicalJson(response)))
      .put("authority", root.optJSONObject("authority") ?: JSONObject.NULL)
      .put("createdAt", now))
    root.put("jobAttemptCount", 0)
    writeRoot(root)
    return JSONObject().put("receiptId", receiptId).put("operationIds", JSONArray(batch.operationIds))
  }

  private fun validateCustomerCleanupAck(entry: JSONObject, ack: JSONObject, response: JSONObject, batch: PendingBatch) {
    val envelope = entry.optJSONObject("envelope") ?: throw QueueStoreException("INVALID_ACK")
    if (response.optInt("contractVersion") != 1 || response.optString("realmId") != batch.realmId ||
      ack.optInt("contractVersion") != 1 || ack.optString("realmId") != batch.realmId ||
      ack.optString("storeId") != batch.storeId || ack.optString("storeName") != "customerWorkspaces" ||
      envelope.optString("storeName") != "customerWorkspaces" ||
      ack.optString("recordId") != envelope.optString("recordId") ||
      ack.optString("payloadHash") != envelope.optString("payloadHash") ||
      !ack.optBoolean("redactedByCustomerDataRequest")
    ) throw QueueStoreException("INVALID_ACK")
    val ids = ack.optJSONArray("customerDataRequestIds") ?: throw QueueStoreException("INVALID_ACK")
    val bundles = response.optJSONArray("customerDataRequests") ?: throw QueueStoreException("INVALID_ACK")
    val seen = linkedSetOf<String>()
    if (ids.length() == 0) throw QueueStoreException("INVALID_ACK")
    for (index in 0 until ids.length()) {
      val id = ids.optString(index)
      if (id.isBlank() || !seen.add(id)) throw QueueStoreException("INVALID_ACK")
      val matches = (0 until bundles.length()).mapNotNull { bundles.optJSONObject(it) }
        .filter { it.optJSONObject("request")?.optString("requestId") == id }
      if (matches.size != 1) throw QueueStoreException("INVALID_ACK")
      val bundle = matches.single()
      val request = bundle.optJSONObject("request") ?: throw QueueStoreException("INVALID_ACK")
      val receipt = bundle.optJSONObject("receipt") ?: throw QueueStoreException("INVALID_ACK")
      if (bundle.optString("schema") != "customer-data-request-sync-v1" || bundle.optString("realmId") != batch.realmId ||
        bundle.optString("storeId") != batch.storeId || request.optString("storeId") != batch.storeId ||
        receipt.optString("storeId") != batch.storeId || receipt.optString("requestId") != id ||
        bundle.optString("customerId") != ack.optString("recordId") || request.optString("customerId") != ack.optString("recordId") ||
        receipt.optString("customerId") != ack.optString("recordId") ||
        !request.optString("targetHash").startsWith("sha256:") || receipt.optString("targetHash") != request.optString("targetHash") ||
        receipt.optString("status") !in setOf("processed", "partial") || receipt.optLong("serverSeq") < 1 ||
        receipt.optLong("recordRevision") < 1
      ) throw QueueStoreException("INVALID_ACK")
    }
    // JS validates the exact target hashes and commits its local projections
    // before acknowledging this durable receipt. This is not a success ACK.
  }

  @Synchronized
  fun fail(batch: PendingBatch, errorCode: String): JSONObject {
    val root = readRoot(recoverInterruptedTransfer = false)
    val disposition = PairedSyncQueuePolicy.failureDisposition(errorCode)
    val now = clock()
    val ids = batch.operationIds.toSet()
    val entries = root.getJSONArray("entries")
    for (index in 0 until entries.length()) {
      val entry = entries.getJSONObject(index)
      if (entry.getString("operationId") !in ids || entry.getString("state") != "transferring") continue
      val state = when (disposition) {
        PairedSyncQueuePolicy.FailureDisposition.RETRY_NETWORK -> PairedSyncQueuePolicy.State.AWAITING_NETWORK
        PairedSyncQueuePolicy.FailureDisposition.WAIT_FOR_AUTH -> PairedSyncQueuePolicy.State.AWAITING_AUTH
        PairedSyncQueuePolicy.FailureDisposition.REQUIRE_REVIEW -> PairedSyncQueuePolicy.State.REVIEW_REQUIRED
      }
      entry.put("state", state.wireName)
      entry.put("lastErrorCode", errorCode)
      entry.put("nextAttemptAt", if (state == PairedSyncQueuePolicy.State.AWAITING_NETWORK) {
        PairedSyncQueuePolicy.nextAttemptAt(now, entry.optInt("attemptCount", 1))
      } else JSONObject.NULL)
      entry.put("updatedAt", now)
    }
    writeRoot(root)
    return statusFromRoot(root)
  }

  @Synchronized
  fun pauseForAuthBoundary(errorCode: String): JSONObject {
    val root = readRoot(recoverInterruptedTransfer = true)
    val entries = root.getJSONArray("entries")
    val now = clock()
    for (index in 0 until entries.length()) {
      val entry = entries.getJSONObject(index)
      if (entry.getString("state") in setOf("queued", "transferring", "awaiting_network")) {
        entry.put("state", PairedSyncQueuePolicy.State.AWAITING_AUTH.wireName)
        entry.put("lastErrorCode", errorCode)
        entry.put("nextAttemptAt", JSONObject.NULL)
        entry.put("updatedAt", now)
      }
    }
    root.put("jobAttemptCount", PairedSyncQueuePolicy.MAX_JOB_RETRIES)
    writeRoot(root)
    return statusFromRoot(root)
  }

  @Synchronized
  fun beginAuthorityRecovery(
    scope: QueueScope,
    authorityInstanceId: String,
    recoveryRegistrationId: String,
  ): JSONObject {
    require(authorityInstanceId.isNotBlank() && recoveryRegistrationId.isNotBlank()) { "INVALID_REQUEST" }
    val root = readRoot(recoverInterruptedTransfer = true)
    val existingAuthority = root.optJSONObject("authority")
    if (existingAuthority?.optString("authorityInstanceId") == authorityInstanceId &&
      existingAuthority.optString("recoveryRegistrationId") == recoveryRegistrationId) {
      return statusFromRoot(root, scope)
    }
    val now = clock()
    val archivedResults = root.optJSONArray("archivedResults") ?: JSONArray().also { root.put("archivedResults", it) }
    val keptResults = JSONArray()
    val movedReceiptIds = linkedSetOf<String>()
    val results = root.getJSONArray("results")
    for (index in 0 until results.length()) {
      val result = results.getJSONObject(index)
      if (scopeFromJson(result.getJSONObject("scope")) == scope) {
        movedReceiptIds.add(result.getString("receiptId"))
        archivedResults.put(JSONObject(result.toString())
          .put("archivedAt", now)
          .put("archiveReason", "AUTHORITY_RECOVERY"))
      } else keptResults.put(result)
    }
    val archivedEntries = root.optJSONArray("archivedEntries") ?: JSONArray().also { root.put("archivedEntries", it) }
    val keptEntries = JSONArray()
    var quarantinedOperationCount = 0
    val entries = root.getJSONArray("entries")
    for (index in 0 until entries.length()) {
      val entry = entries.getJSONObject(index)
      if (entry.optString("resultReceiptId") in movedReceiptIds) {
        archivedEntries.put(JSONObject(entry.toString())
          .put("archivedAt", now)
          .put("archiveReason", "AUTHORITY_RECOVERY"))
      } else {
        val envelope = entry.optJSONObject("envelope")
        if (scopeFromJson(entry.getJSONObject("scope")) == scope && envelope != null &&
          envelope.optString("storeName") !in setOf("customerWorkspaces", "programs")
        ) {
          // Customer workspaces and programs have operation-scoped recovery
          // responses. Preserve every other immutable envelope for its existing
          // conflict UI, but never let it poison a mixed retry batch.
          entry.put("state", PairedSyncQueuePolicy.State.REVIEW_REQUIRED.wireName)
          entry.put("lastErrorCode", "AUTHORITY_RECOVERY_REVIEW_REQUIRED")
          entry.put("nextAttemptAt", JSONObject.NULL)
          entry.put("updatedAt", now)
          quarantinedOperationCount += 1
        }
        keptEntries.put(entry)
      }
    }
    root.put("results", keptResults)
    root.put("entries", keptEntries)
    cursorFor(root, scope, create = true)?.put("lastPulledServerSeq", 0)
    root.put("authority", JSONObject()
      .put("authorityInstanceId", authorityInstanceId)
      .put("recoveryRegistrationId", recoveryRegistrationId)
      .put("activatedAt", now))
    root.put("jobAttemptCount", 0)
    writeRoot(root)
    return statusFromRoot(root, scope)
      .put("archivedResultCount", movedReceiptIds.size)
      .put("quarantinedOperationCount", quarantinedOperationCount)
      .put("authorityInstanceId", authorityInstanceId)
      .put("recoveryRegistrationId", recoveryRegistrationId)
  }

  @Synchronized
  fun retry(scope: QueueScope? = null): JSONObject {
    val root = readRoot(recoverInterruptedTransfer = true)
    val entries = root.getJSONArray("entries")
    val now = clock()
    for (index in 0 until entries.length()) {
      val entry = entries.getJSONObject(index)
      if (scope != null && scopeFromJson(entry.getJSONObject("scope")) != scope) continue
      if (entry.getString("state") in setOf("awaiting_network", "awaiting_auth")) {
        entry.put("state", PairedSyncQueuePolicy.State.QUEUED.wireName)
        entry.put("lastErrorCode", JSONObject.NULL)
        entry.put("nextAttemptAt", JSONObject.NULL)
        entry.put("updatedAt", now)
      }
    }
    root.put("jobAttemptCount", 0)
    writeRoot(root)
    return statusFromRoot(root, scope)
  }

  @Synchronized
  fun incrementJobAttempt(): JSONObject {
    val root = readRoot(recoverInterruptedTransfer = true)
    root.put("jobAttemptCount", root.optInt("jobAttemptCount", 0) + 1)
    writeRoot(root)
    return statusFromRoot(root)
  }

  @Synchronized
  fun status(scope: QueueScope? = null): JSONObject = statusFromRoot(readRoot(recoverInterruptedTransfer = true), scope)

  // Inspect existing encrypted metadata without recovering entries or writing.
  @Synchronized
  fun observeStoredFormat(): JSONObject {
    val encoded = blobIo.read() ?: return JSONObject().put("present", false).put("version", JSONObject.NULL)
    val root = decrypt(encoded, existingKeyOnly = true)
    require(root.getInt("version") == DOCUMENT_VERSION) { "SYNC_QUEUE_STORAGE_INVALID" }
    root.getJSONArray("entries"); root.getJSONArray("results")
    return JSONObject().put("present", true).put("version", root.getInt("version"))
  }

  @Synchronized
  fun results(scope: QueueScope? = null): JSONObject {
    val root = readRoot(recoverInterruptedTransfer = true)
    val results = root.getJSONArray("results")
    val filtered = JSONArray()
    for (index in 0 until results.length()) {
      val result = results.getJSONObject(index)
      if (scope == null || scopeFromJson(result.getJSONObject("scope")) == scope) filtered.put(result)
    }
    return JSONObject()
      .put("results", JSONArray(PairedHubProtocol.canonicalJson(filtered)))
      .put("count", filtered.length())
      .put("scope", scope?.toJson() ?: JSONObject.NULL)
  }

  @Synchronized
  fun acknowledge(receiptIds: JSONArray): JSONObject {
    require(receiptIds.length() <= MAX_RECEIPTS_PER_ACK) { "INVALID_RECEIPTS" }
    val requested = linkedSetOf<String>()
    for (index in 0 until receiptIds.length()) {
      val id = receiptIds.optString(index).trim()
      if (!UUID_PATTERN.matches(id)) throw QueueStoreException("INVALID_RECEIPTS")
      requested += id
    }
    val root = readRoot(recoverInterruptedTransfer = true)
    val results = root.getJSONArray("results")
    val present = (0 until results.length()).map { results.getJSONObject(it).getString("receiptId") }.toSet()
    val acknowledged = requested.filter { it in present }
    val missing = requested.filter { it !in present }
    val keptResults = JSONArray()
    for (index in 0 until results.length()) {
      val result = results.getJSONObject(index)
      if (result.getString("receiptId") !in acknowledged) keptResults.put(result)
    }
    val keptEntries = JSONArray()
    val entries = root.getJSONArray("entries")
    for (index in 0 until entries.length()) {
      val entry = entries.getJSONObject(index)
      val receiptId = entry.optString("resultReceiptId")
      // Cleanup projections retain unselected data independently of JS's
      // acknowledgement of the original mixed PC response.
      if (receiptId !in acknowledged || entry.optJSONObject("customerCleanup") != null) keptEntries.put(entry)
    }
    root.put("results", keptResults)
    root.put("entries", keptEntries)
    writeRoot(root)
    return JSONObject()
      .put("acknowledgedReceiptIds", JSONArray(acknowledged))
      .put("missingReceiptIds", JSONArray(missing))
      .put("remainingResultCount", keptResults.length())
  }

  private fun validateEnvelope(operation: JSONObject) {
    try {
      require(operation.optInt("contractVersion", -1) == PairedHubProtocol.CONTRACT_VERSION)
      require(UUID_PATTERN.matches(operation.optString("operationId")))
      require(operation.optString("realmId").startsWith("demo-"))
      require(operation.optString("deviceId").isNotBlank())
      require(operation.optString("actorId").isNotBlank())
      require(operation.optString("authGrantId").isNotBlank())
      if (operation.has("operationSignature") && !operation.isNull("operationSignature")) {
        require(operation.opt("operationSignature") is String)
      }
      val payload = operation.optJSONObject("payload") ?: throw IllegalArgumentException()
      authorReviewDependencyIds(operation)
      val payloadHashInput = JSONObject()
        .put("storeName", operation.getString("storeName"))
        .put("recordId", operation.getString("recordId"))
        .put("operation", operation.getString("operation"))
        .put("tombstone", operation.getBoolean("tombstone"))
        .put("payload", payload)
      if (operation.optString("payloadHash") != PairedHubProtocol.bodySha256(payloadHashInput)) {
        throw QueueStoreException("INVALID_PAYLOAD_HASH")
      }
      val profile = PairedHubProtocol.DeviceProfile("", operation.getString("realmId"), "", "", operation.getString("deviceId"), operation.optString("storeId", PairedHubProtocol.DEFAULT_STORE_ID))
      PairedHubProtocol.buildSyncPushBody(profile, operation.getString("actorId"), operation.getString("authGrantId"), 0, JSONArray().put(operation))
    } catch (error: QueueStoreException) {
      throw error
    } catch (error: Exception) {
      throw QueueStoreException("INVALID_ENVELOPE", error)
    }
  }

  private fun authorReviewDependencyIds(operation: JSONObject): List<String> {
    if (operation.optString("storeName") != "customerWorkspaces") return emptyList()
    val metadata = operation.optJSONObject("payload")?.optJSONObject("metadata") ?: return emptyList()
    val field = when {
      metadata.has("authorReviewOf") -> "authorReviewOf"
      metadata.has("authorityRecoveryOf") -> "authorityRecoveryOf"
      else -> return emptyList()
    }
    val references = metadata.optJSONArray(field) ?: throw QueueStoreException("INVALID_ENVELOPE")
    if (references.length() !in 1..MAX_AUTHOR_REVIEW_REFERENCES) throw QueueStoreException("INVALID_ENVELOPE")
    val ids = linkedSetOf<String>()
    for (index in 0 until references.length()) {
      val reference = references.optJSONObject(index) ?: throw QueueStoreException("INVALID_ENVELOPE")
      val operationId = reference.optString("operationId").trim()
      if (!UUID_PATTERN.matches(operationId)
        || operationId == operation.optString("operationId")
        || !ids.add(operationId)
      ) throw QueueStoreException("INVALID_ENVELOPE")
    }
    return ids.toList()
  }

  private fun readRoot(recoverInterruptedTransfer: Boolean): JSONObject {
    val encoded = blobIo.read()
    if (encoded == null) {
      if (recoverInterruptedTransfer) recoveredInterruptedTransfers = true
      return emptyRoot()
    }
    val root = decrypt(encoded)
    if (root.optInt("version", -1) != DOCUMENT_VERSION) throw QueueStoreException("SYNC_QUEUE_STORAGE_INVALID")
    root.getJSONArray("entries")
    root.getJSONArray("results")
    root.optJSONArray("cursors") ?: root.put("cursors", JSONArray())
    root.optJSONArray("archivedResults") ?: root.put("archivedResults", JSONArray())
    root.optJSONArray("archivedEntries") ?: root.put("archivedEntries", JSONArray())
    if (recoverInterruptedTransfer && !recoveredInterruptedTransfers) {
      var changed = false
      val entries = root.getJSONArray("entries")
      for (index in 0 until entries.length()) {
        val entry = entries.getJSONObject(index)
        if (entry.optString("state") == PairedSyncQueuePolicy.State.TRANSFERRING.wireName) {
          entry.put("state", PairedSyncQueuePolicy.State.QUEUED.wireName)
          entry.put("lastErrorCode", "PROCESS_INTERRUPTED")
          entry.put("nextAttemptAt", JSONObject.NULL)
          changed = true
        }
      }
      if (changed) writeRoot(root)
      recoveredInterruptedTransfers = true
    }
    return root
  }

  private fun emptyRoot(): JSONObject = JSONObject()
    .put("version", DOCUMENT_VERSION)
    .put("jobAttemptCount", 0)
    .put("entries", JSONArray())
    .put("results", JSONArray())
    .put("archivedResults", JSONArray())
    .put("archivedEntries", JSONArray())
    .put("cursors", JSONArray())

  private fun scopeOf(operation: JSONObject): QueueScope {
    val payload = operation.getJSONObject("payload")
    val storeId = payload.optString("storeId", PairedHubProtocol.DEFAULT_STORE_ID)
    if (storeId.isBlank()) throw QueueStoreException("INVALID_ENVELOPE")
    return QueueScope(operation.getString("realmId"), operation.getString("deviceId"), storeId)
  }

  private fun scopeFromJson(value: JSONObject): QueueScope = QueueScope(
    value.getString("realmId"),
    value.getString("deviceId"),
    value.getString("storeId"),
  )

  private fun cursorFor(root: JSONObject, scope: QueueScope, create: Boolean): JSONObject? {
    val cursors = root.optJSONArray("cursors") ?: JSONArray().also { root.put("cursors", it) }
    for (index in 0 until cursors.length()) {
      val cursor = cursors.getJSONObject(index)
      if (scopeFromJson(cursor.getJSONObject("scope")) == scope) return cursor
    }
    if (!create) return null
    return JSONObject()
      .put("scope", scope.toJson())
      .put("lastPulledServerSeq", 0)
      .also { cursors.put(it) }
  }

  private fun writeRoot(root: JSONObject, allowedDocumentBytes: Int = maxDocumentBytes) {
    val plaintext = PairedHubProtocol.canonicalJson(root).toByteArray(Charsets.UTF_8)
    if (plaintext.size + TAG_BYTES > allowedDocumentBytes) {
      throw QueueStoreException("SYNC_QUEUE_CAPACITY_REACHED")
    }
    blobIo.write(encrypt(plaintext))
  }

  private fun statusFromRoot(root: JSONObject, scope: QueueScope? = null): JSONObject {
    val counts = JSONObject()
    PairedSyncQueuePolicy.State.values().forEach { counts.put(it.wireName, 0) }
    val publicOperations = JSONArray()
    var retryableCount = 0
    val entries = root.getJSONArray("entries")
    for (index in 0 until entries.length()) {
      val entry = entries.getJSONObject(index)
      if (scope != null && scopeFromJson(entry.getJSONObject("scope")) != scope) continue
      val state = entry.getString("state")
      counts.put(state, counts.optInt(state, 0) + 1)
      if (state in setOf("queued", "transferring", "awaiting_network")) retryableCount += 1
      publicOperations.put(JSONObject()
        .put("operationId", entry.getString("operationId"))
        .put("state", state)
        .put("attemptCount", entry.optInt("attemptCount", 0))
        .put("lastErrorCode", entry.opt("lastErrorCode") ?: JSONObject.NULL)
        .put("nextAttemptAt", entry.opt("nextAttemptAt") ?: JSONObject.NULL))
    }
    val jobAttempts = root.optInt("jobAttemptCount", 0)
    return JSONObject()
      .put("counts", counts)
      .put("pendingCount", publicOperations.length())
      .put("resultCount", resultCountForScope(root.getJSONArray("results"), scope))
      .put("lastPulledServerSeq", if (scope == null) 0 else {
        cursorFor(root, scope, create = false)?.optLong("lastPulledServerSeq", 0) ?: 0
      })
      .put("operations", publicOperations)
      .put("retryScheduled", PairedSyncQueuePolicy.shouldScheduleJob(jobAttempts, retryableCount))
      .put("jobAttemptCount", jobAttempts)
      .put("scope", scope?.toJson() ?: JSONObject.NULL)
      .put("customerDataRequestCopies", PairedCustomerQueueCleanup.summaries(root, scope))
  }

  private fun resultCountForScope(results: JSONArray, scope: QueueScope?): Int {
    if (scope == null) return results.length()
    var count = 0
    for (index in 0 until results.length()) {
      if (scopeFromJson(results.getJSONObject(index).getJSONObject("scope")) == scope) count += 1
    }
    return count
  }

  private fun encrypt(plaintext: ByteArray): ByteArray {
    try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      // Never provide an IV for encryption. AndroidKeyStore randomized-encryption
      // keys require the provider to create the nonce (0.2.35 crash regression).
      cipher.init(Cipher.ENCRYPT_MODE, keyProvider())
      val iv = cipher.iv ?: throw QueueStoreException("SYNC_QUEUE_STORAGE_FAILED")
      require(iv.size == IV_BYTES) { "SYNC_QUEUE_STORAGE_FAILED" }
      cipher.updateAAD(AAD)
      val ciphertext = cipher.doFinal(plaintext)
      return ByteArrayOutputStream().also { bytes ->
        DataOutputStream(bytes).use { output ->
          output.writeInt(FILE_MAGIC)
          output.write(iv)
          output.writeInt(ciphertext.size)
          output.write(ciphertext)
        }
      }.toByteArray()
    } catch (error: QueueStoreException) {
      throw error
    } catch (error: Exception) {
      throw QueueStoreException("SYNC_QUEUE_STORAGE_FAILED", error)
    }
  }

  private fun decrypt(encoded: ByteArray, existingKeyOnly: Boolean = false): JSONObject {
    try {
      DataInputStream(ByteArrayInputStream(encoded)).use { input ->
        if (input.readInt() != FILE_MAGIC) throw QueueStoreException("SYNC_QUEUE_STORAGE_AUTH_FAILED")
        val iv = ByteArray(IV_BYTES)
        input.readFully(iv)
        val length = input.readInt()
        if (length !in TAG_BYTES..maxDocumentBytes || input.available() != length) {
          throw QueueStoreException("SYNC_QUEUE_STORAGE_AUTH_FAILED")
        }
        val ciphertext = ByteArray(length)
        input.readFully(ciphertext)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        val key = if (existingKeyOnly && blobIo is AndroidAtomicBlobIo) requireExistingAndroidKey() else keyProvider()
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, iv))
        cipher.updateAAD(AAD)
        return JSONObject(String(cipher.doFinal(ciphertext), Charsets.UTF_8))
      }
    } catch (error: QueueStoreException) {
      throw error
    } catch (error: AEADBadTagException) {
      throw QueueStoreException("SYNC_QUEUE_STORAGE_AUTH_FAILED", error)
    } catch (error: Exception) {
      throw QueueStoreException("SYNC_QUEUE_STORAGE_AUTH_FAILED", error)
    }
  }

  private class AndroidAtomicBlobIo(target: File) : BlobIo {
    private val atomicFile: AtomicFile

    init {
      target.parentFile?.mkdirs()
      atomicFile = AtomicFile(target)
    }

    override fun read(): ByteArray? {
      if (!atomicFile.baseFile.exists()) return null
      return atomicFile.openRead().use { it.readBytes() }
    }

    override fun write(bytes: ByteArray) {
      val stream = atomicFile.startWrite()
      try {
        stream.write(bytes)
        atomicFile.finishWrite(stream)
      } catch (error: Exception) {
        atomicFile.failWrite(stream)
        throw QueueStoreException("SYNC_QUEUE_STORAGE_FAILED", error)
      }
    }
  }

  companion object {
    const val KEY_ALIAS = "bc_paired_sync_queue_v1"
    private const val DOCUMENT_VERSION = 1
    internal fun runtimeDocumentVersion(): Int = DOCUMENT_VERSION
    private const val FILE_MAGIC = 0x42435131
    private const val IV_BYTES = 12
    private const val TAG_BITS = 128
    private const val TAG_BYTES = TAG_BITS / 8
    private const val MAX_DOCUMENT_BYTES = 16 * 1024 * 1024
    private const val ACKNOWLEDGEMENT_RESERVE_BYTES = 1024 * 1024 + 64 * 1024
    private const val MAX_RECEIPTS_PER_ACK = 100
    private const val MAX_AUTHOR_REVIEW_REFERENCES = 20
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    internal const val PUSH_BYTE_BUDGET = 1024 * 1024 - 64 * 1024
    private val AAD = "bc-paired-sync-queue-v1".toByteArray(Charsets.UTF_8)
    private val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")

    private fun ensureAndroidKey(): SecretKey {
      val keyStore = KeyStore.getInstance("AndroidKeyStore")
      keyStore.load(null)
      if (keyStore.containsAlias(KEY_ALIAS)) return keyStore.getKey(KEY_ALIAS, null) as SecretKey
      val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
      generator.init(KeyGenParameterSpec.Builder(
        KEY_ALIAS,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setRandomizedEncryptionRequired(true)
        .setUserAuthenticationRequired(false)
        .build())
      return generator.generateKey()
    }

    private fun requireExistingAndroidKey(): SecretKey {
      val keyStore = KeyStore.getInstance("AndroidKeyStore"); keyStore.load(null)
      if (!keyStore.containsAlias(KEY_ALIAS)) throw QueueStoreException("SYNC_QUEUE_STORAGE_AUTH_FAILED")
      return keyStore.getKey(KEY_ALIAS, null) as SecretKey
    }

    private fun sha256(bytes: ByteArray): String {
      val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
      return "sha256:" + Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
    }

    internal fun estimatePushCoreBytes(
      scope: QueueScope,
      lastPulledServerSeq: Long,
      operations: JSONArray,
    ): Int {
      val body = JSONObject()
        .put("contractVersion", PairedHubProtocol.CONTRACT_VERSION)
        .put("realmId", scope.realmId)
        .put("deviceId", scope.deviceId)
        .put("storeId", scope.storeId)
        // Sized placeholders plus the 64 KiB margin conservatively cover the
        // current request actor/grant and signed-request wrapper.
        .put("requestActorId", "")
        .put("requestAuthGrantId", "")
        .put("lastPulledServerSeq", lastPulledServerSeq.coerceAtLeast(0))
        .put("operations", operations)
      return PairedHubProtocol.canonicalJson(body).toByteArray(Charsets.UTF_8).size
    }

    private fun JSONObject.optLongOrNull(key: String): Long? {
      if (!has(key) || isNull(key)) return null
      return optLong(key)
    }
  }
}

internal class QueueStoreException(
  val codeName: String,
  cause: Throwable? = null,
) : Exception(codeName, cause)
