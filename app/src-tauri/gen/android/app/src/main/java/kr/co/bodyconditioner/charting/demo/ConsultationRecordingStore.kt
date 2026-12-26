package kr.co.bodyconditioner.charting.demo

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Duration
import java.time.Instant
import java.util.UUID

internal class RetryableVoiceStoreAccess<T>(
  private val initializer: () -> T,
) {
  fun get(): T = initializer()
}

internal class ConsultationRecordingStore private constructor(
  private val directory: File,
  private val crypto: ConsultationRecordingCrypto,
) {
  data class Identity(
    val realmId: String,
    val storeId: String,
    val deviceId: String,
    val actorId: String,
    val offlineAuthorizationId: String,
    val actorRole: String,
  )

  private val manifestFile = File(directory, MANIFEST_NAME)

  private constructor(context: Context) : this(
    File(context.noBackupFilesDir, DIRECTORY_NAME),
    ConsultationRecordingCrypto(),
  )

  init {
    synchronized(globalLock) {
      directory.mkdirs()
      val root = loadLocked()
      recoverInterruptedLocked(root)
    }
  }

  fun startRecording(identity: Identity, rawScope: JSONObject): JSONObject = synchronized(globalLock) {
    val root = loadLocked()
    if (stringOrNull(root, "currentRecordingId") != null) throw VoiceStorageException("VOICE_RECORDING_ACTIVE")
    val scope = validateScope(rawScope)
    val now = Instant.now().toString()
    val recording = JSONObject()
      .put("recordingId", id("voice_recording"))
      .put("realmId", identity.realmId)
      .put("storeId", identity.storeId)
      .put("deviceId", identity.deviceId)
      .put("actorId", identity.actorId)
      .put("actorRole", identity.actorRole)
      .put("offlineAuthorizationId", identity.offlineAuthorizationId)
      .put("scope", scope)
      .put("startedAt", now)
      .put("stoppedAt", JSONObject.NULL)
      .put("state", "recording")
      .put("retentionPolicy", copy(root.getJSONObject("policy")))
      .put("stopReason", JSONObject.NULL)
    root.getJSONArray("recordings").put(recording)
    root.put("currentRecordingId", recording.getString("recordingId"))
    root.put("inputSilenced", false)
    root.put("lastErrorCode", JSONObject.NULL)
    saveLocked(root)
    publicRecording(recording)
  }

  fun beginSegment(recordingId: String, sampleRate: Int): JSONObject = synchronized(globalLock) {
    require(sampleRate in ConsultationRecordingPolicy.supportedSampleRates) { "VOICE_SAMPLE_RATE_UNSUPPORTED" }
    val root = loadLocked()
    val recording = requireActiveRecording(root, recordingId)
    findOpenSegment(root, recordingId)?.let { return@synchronized publicSegment(it) }
    val prior = segmentsFor(root, recordingId)
    val startSample = prior.maxOfOrNull { it.optLong("endSample", 0L) } ?: 0L
    val segment = JSONObject()
      .put("segmentId", id("voice_segment"))
      .put("recordingId", recordingId)
      .put("sequence", (prior.maxOfOrNull { it.optInt("sequence", -1) } ?: -1) + 1)
      .put("startSample", startSample)
      .put("endSample", startSample)
      .put("sampleRate", sampleRate)
      .put("channels", 1)
      .put("codec", "pcm_s16le")
      .put("startedAt", Instant.now().toString())
      .put("endedAt", JSONObject.NULL)
      .put("byteLength", 0L)
      .put("contentHash", JSONObject.NULL)
      .put("state", INTERNAL_CAPTURE_OPEN)
      .put("receiptId", JSONObject.NULL)
      .put("pcAcknowledgedAt", JSONObject.NULL)
      .put("protected", false)
      .put("revision", 1)
      .put("processingState", "engine_required")
      .put("rawTranscript", JSONObject.NULL)
      .put("summaryDraft", JSONObject.NULL)
      .put("confirmedSummaryId", JSONObject.NULL)
      .put("confirmedActorId", JSONObject.NULL)
      .put("confirmedAt", JSONObject.NULL)
      .put("appliedRecordId", JSONObject.NULL)
      .put("appliedAt", JSONObject.NULL)
      .put("appliedReceiptId", JSONObject.NULL)
      .put("audioDeletedAt", JSONObject.NULL)
      .put("errorCode", JSONObject.NULL)
      .put("storageName", "block_${UUID.randomUUID()}.bcv")
      .put("blockCount", 0)
    root.getJSONArray("segments").put(segment)
    recording.put("sampleRate", sampleRate)
    saveLocked(root)
    publicSegment(segment)
  }

  fun appendPcm(recordingId: String, sampleRate: Int, pcm: ByteArray) = synchronized(globalLock) {
    require(pcm.isNotEmpty() && pcm.size % PCM_BYTES_PER_SAMPLE == 0) { "VOICE_CAPTURE_INVALID" }
    val root = loadLocked()
    requireActiveRecording(root, recordingId)
    var offset = 0
    while (offset < pcm.size) {
      var segment = findOpenSegment(root, recordingId)
      if (segment == null) {
        segment = createSegmentLocked(root, recordingId, sampleRate)
      }
      require(segment.getInt("sampleRate") == sampleRate) { "VOICE_SAMPLE_RATE_CHANGED" }
      val segmentLimit = segment.getLong("startSample") + ConsultationRecordingPolicy.segmentSampleLimit(sampleRate)
      val remainingSamples = segmentLimit - segment.getLong("endSample")
      if (remainingSamples <= 0) {
        sealSegmentLocked(root, segment)
        continue
      }
      val wantedBytes = minOf(
        pcm.size - offset,
        (remainingSamples * PCM_BYTES_PER_SAMPLE).coerceAtMost(ConsultationRecordingCrypto.MAX_PLAINTEXT_BLOCK_BYTES.toLong()).toInt(),
      )
      val block = pcm.copyOfRange(offset, offset + wantedBytes)
      val file = segmentFile(segment)
      crypto.appendFrame(
        file,
        recordingId,
        segment.getString("segmentId"),
        segment.getInt("blockCount"),
        segment.getLong("endSample"),
        block,
      )
      segment.put("blockCount", segment.getInt("blockCount") + 1)
      segment.put("endSample", segment.getLong("endSample") + wantedBytes / PCM_BYTES_PER_SAMPLE)
      segment.put("byteLength", segment.getLong("byteLength") + wantedBytes)
      saveLocked(root)
      offset += wantedBytes
      if (segment.getLong("endSample") == segmentLimit) sealSegmentLocked(root, segment)
    }
  }

  fun flush(recordingId: String): JSONObject = synchronized(globalLock) {
    val root = loadLocked()
    requireActiveRecording(root, recordingId)
    val open = findOpenSegment(root, recordingId)
    val sealed = if (open != null && open.getLong("byteLength") > 0L) {
      sealSegmentLocked(root, open)
      publicSegment(open)
    } else null
    saveLocked(root)
    JSONObject().put("recording", publicRecording(findRecording(root, recordingId)!!))
      .put("segment", sealed ?: JSONObject.NULL)
  }

  fun stopRecording(recordingId: String?, state: String, reason: String?): JSONObject? = synchronized(globalLock) {
    val root = loadLocked()
    val activeId = stringOrNull(root, "currentRecordingId") ?: return@synchronized null
    if (recordingId != null && recordingId != activeId) throw VoiceStorageException("VOICE_RECORDING_MISMATCH")
    val recording = findRecording(root, activeId) ?: throw VoiceStorageException("VOICE_RECORDING_NOT_FOUND")
    findOpenSegment(root, activeId)?.let { segment ->
      if (segment.getLong("byteLength") > 0L) {
        sealSegmentLocked(root, segment)
      } else {
        segmentFile(segment).delete()
        removeJsonObject(root.getJSONArray("segments"), segment)
      }
    }
    recording.put("state", state)
      .put("stoppedAt", Instant.now().toString())
      .put("stopReason", reason ?: JSONObject.NULL)
    root.put("currentRecordingId", JSONObject.NULL)
    root.put("inputSilenced", false)
    if (reason != null) root.put("lastErrorCode", reason)
    saveLocked(root)
    publicRecording(recording)
  }

  fun markCaptureFailure(recordingId: String, code: String) = synchronized(globalLock) {
    val root = loadLocked()
    findOpenSegment(root, recordingId)?.let { segment ->
      val scan = runCatching {
        crypto.scan(segmentFile(segment), recordingId, segment.getString("segmentId"), true)
      }.getOrNull()
      val validBytes = scan?.frames?.sumOf { it.plaintext.size.toLong() } ?: 0L
      if (validBytes > 0L && scan != null) {
        segment.put("blockCount", scan.frames.size)
          .put("byteLength", validBytes)
          .put("endSample", segment.getLong("startSample") + validBytes / PCM_BYTES_PER_SAMPLE)
          .put("contentHash", ConsultationRecordingCrypto.sha256(scan.frames))
          .put("endedAt", Instant.now().toString())
          .put("state", "error")
          .put("errorCode", code)
          .put("revision", segment.getInt("revision") + 1)
      } else {
        segmentFile(segment).delete()
        removeJsonObject(root.getJSONArray("segments"), segment)
      }
    }
    findRecording(root, recordingId)?.put("state", "error")?.put("stoppedAt", Instant.now().toString())
      ?.put("stopReason", code)
    if (stringOrNull(root, "currentRecordingId") == recordingId) root.put("currentRecordingId", JSONObject.NULL)
    root.put("lastErrorCode", code).put("inputSilenced", false)
    saveLocked(root)
  }

  fun setInputSilenced(recordingId: String, silenced: Boolean) = synchronized(globalLock) {
    val root = loadLocked()
    if (stringOrNull(root, "currentRecordingId") != recordingId) return@synchronized
    root.put("inputSilenced", silenced)
    if (silenced) root.put("lastErrorCode", "VOICE_INPUT_SILENCED")
    saveLocked(root)
  }

  fun status(): JSONObject = synchronized(globalLock) {
    val root = loadLocked()
    val activeId = stringOrNull(root, "currentRecordingId")
    val recording = activeId?.let { findRecording(root, it) }
    val segments = jsonObjects(root.getJSONArray("segments"))
    val startedAt = recording?.let { stringOrNull(it, "startedAt") }
    val elapsed = startedAt?.let { value ->
      runCatching { Duration.between(Instant.parse(value), Instant.now()).seconds.coerceAtLeast(0) }.getOrDefault(0)
    } ?: 0
    JSONObject()
      .put("recording", recording?.let(::publicRecording) ?: JSONObject.NULL)
      .put("elapsed", elapsed)
      .put("inputSilenced", root.optBoolean("inputSilenced", false))
      .put("storedCount", segments.count {
        it.optString("state") != INTERNAL_CAPTURE_OPEN && stringOrNull(it, "audioDeletedAt") == null
      })
      .put("pendingCount", segments.count {
        it.optString("state") in setOf("sealed", "upload_pending") && stringOrNull(it, "audioDeletedAt") == null
      })
      .put("engine", publicEngine(root.getJSONObject("engine")))
  }

  fun list(input: JSONObject, identity: Identity): JSONObject = synchronized(globalLock) {
    val root = loadLocked()
    val limit = input.optInt("limit", ConsultationRecordingPolicy.DEFAULT_LIST_LIMIT)
    require(limit in 1..ConsultationRecordingPolicy.MAX_LIST_LIMIT) { "VOICE_LIST_LIMIT_INVALID" }
    val scope = input.optJSONObject("scope")?.let(::validateScope)
    val offset = input.optString("cursor", "0").toIntOrNull() ?: throw VoiceStorageException("VOICE_CURSOR_INVALID")
    require(offset >= 0) { "VOICE_CURSOR_INVALID" }
    val recordings = jsonObjects(root.getJSONArray("recordings"))
      .filter { it.optString("realmId") == identity.realmId && it.optString("storeId") == identity.storeId }
      .filter { it.optString("actorId") == identity.actorId || identity.actorRole in setOf("director", "hq") }
      .filter { scope == null || scopesEqual(it.getJSONObject("scope"), scope) }
      .sortedByDescending { it.optString("startedAt") }
    val recordingIds = recordings.map { it.getString("recordingId") }.toSet()
    val segments = jsonObjects(root.getJSONArray("segments"))
      .filter { it.optString("state") != INTERNAL_CAPTURE_OPEN && it.getString("recordingId") in recordingIds }
      .sortedWith(compareByDescending<JSONObject> { it.optString("startedAt") }.thenByDescending { it.optInt("sequence") })
    val page = segments.drop(offset).take(limit)
    val pageRecordingIds = page.map { it.getString("recordingId") }.toMutableSet()
    recordings.firstOrNull { it.optString("state") == "recording" }?.let { pageRecordingIds += it.getString("recordingId") }
    JSONObject()
      .put("recordings", JSONArray(recordings.filter { it.getString("recordingId") in pageRecordingIds }.map(::publicRecording)))
      .put("segments", JSONArray(page.map(::publicSegment)))
      .put("nextCursor", if (offset + page.size < segments.size) (offset + page.size).toString() else JSONObject.NULL)
      .put("policy", copy(root.getJSONObject("policy")))
      .put("engine", publicEngine(root.getJSONObject("engine")))
  }

  fun pendingSegments(identity: Identity): List<Pair<JSONObject, JSONObject>> = synchronized(globalLock) {
    val root = loadLocked()
    jsonObjects(root.getJSONArray("segments"))
      .filter {
        it.optString("state") in setOf("sealed", "upload_pending") && stringOrNull(it, "contentHash") != null &&
          stringOrNull(it, "audioDeletedAt") == null
      }
      .mapNotNull { segment ->
        findRecording(root, segment.getString("recordingId"))
          ?.takeIf { it.optString("realmId") == identity.realmId && it.optString("storeId") == identity.storeId }
          ?.let { publicRecording(it) to publicSegment(segment) }
      }
  }

  fun statusPullSegmentIds(identity: Identity): JSONArray = synchronized(globalLock) {
    val root = loadLocked()
    val ids = JSONArray()
    jsonObjects(root.getJSONArray("segments"))
      .sortedByDescending { it.optString("startedAt") }
      .forEach { segment ->
        if (ids.length() >= ConsultationRecordingPolicy.MAX_LIST_LIMIT) return@forEach
        val recording = findRecording(root, segment.getString("recordingId")) ?: return@forEach
        val permitted = recording.optString("realmId") == identity.realmId && recording.optString("storeId") == identity.storeId &&
          (recording.optString("actorId") == identity.actorId || identity.actorRole in setOf("director", "hq"))
        if (permitted && segment.optString("state") != INTERNAL_CAPTURE_OPEN) ids.put(segment.getString("segmentId"))
      }
    ids
  }

  fun mergeServerStatus(response: JSONObject): List<JSONObject> = synchronized(globalLock) {
    val merged = mutableListOf<JSONObject>()
    val remoteSegments = response.optJSONArray("segments") ?: JSONArray()
    require(remoteSegments.length() <= ConsultationRecordingPolicy.MAX_LIST_LIMIT) { "INVALID_AUDIO_REQUEST" }
    for (index in 0 until remoteSegments.length()) {
      merged += mergeServerSegment(remoteSegments.getJSONObject(index), allowOlderRevision = true)
    }
    val root = loadLocked()
    response.optJSONObject("engine")?.let { root.put("engine", copy(it)) }
    if (jsonObjects(root.getJSONArray("pendingActions")).none { it.optString("path") == "/audio/v1/policy" }) {
      response.optJSONObject("policy")?.let { root.put("policy", copy(it)) }
    }
    saveLocked(root)
    merged
  }

  fun markUploadPending(segmentId: String): JSONObject = synchronized(globalLock) {
    val root = loadLocked()
    val segment = requireSegment(root, segmentId)
    require(stringOrNull(segment, "audioDeletedAt") == null) { "VOICE_AUDIO_DELETED" }
    require(segment.optString("state") in setOf("sealed", "upload_pending")) { "VOICE_SEGMENT_STATE_INVALID" }
    segment.put("state", "upload_pending")
    saveLocked(root)
    publicSegment(segment)
  }

  fun markAuthorizationReviewRequired(segmentId: String): JSONObject = synchronized(globalLock) {
    val root = loadLocked()
    val segment = requireSegment(root, segmentId)
    segment.put("processingState", "review")
      .put("errorCode", "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED")
    if (segment.optString("state") == "upload_pending") segment.put("state", "sealed")
    saveLocked(root)
    publicSegment(segment)
  }

  fun readChunk(segmentId: String, offset: Long, requestedBytes: Int): ByteArray = synchronized(globalLock) {
    ConsultationRecordingPolicy.validateChunkSize(requestedBytes)
    val root = loadLocked()
    val segment = requireSegment(root, segmentId)
    require(stringOrNull(segment, "audioDeletedAt") == null) { "VOICE_AUDIO_DELETED" }
    require(offset >= 0 && offset <= segment.getLong("byteLength")) { "INVALID_AUDIO_REQUEST" }
    val frames = crypto.scan(segmentFile(segment), segment.getString("recordingId"), segmentId, false).frames
    val result = ByteArray(minOf(requestedBytes.toLong(), segment.getLong("byteLength") - offset).toInt())
    var sourcePosition = 0L
    var destination = 0
    frames.forEach { frame ->
      val frameEnd = sourcePosition + frame.plaintext.size
      if (offset < frameEnd && destination < result.size) {
        val start = (offset - sourcePosition).coerceAtLeast(0).toInt()
        val count = minOf(frame.plaintext.size - start, result.size - destination)
        frame.plaintext.copyInto(result, destination, start, start + count)
        destination += count
      }
      sourcePosition = frameEnd
    }
    if (destination != result.size) throw VoiceStorageException("VOICE_STORAGE_AUTH_FAILED")
    result
  }

  fun markReceived(segmentId: String, receipt: JSONObject): JSONObject = synchronized(globalLock) {
    val root = loadLocked()
    val segment = requireSegment(root, segmentId)
    require(receipt.getString("segmentId") == segmentId &&
      receipt.getString("contentHash") == segment.getString("contentHash") &&
      receipt.getLong("byteLength") == segment.getLong("byteLength")) { "AUDIO_UPLOAD_CONFLICT" }
    val receiptId = receipt.getString("receiptId").also { require(it.isNotBlank()) }
    val acknowledgedAt = receipt.getString("pcAcknowledgedAt").also { Instant.parse(it) }
    segment.put("state", "received")
      .put("receiptId", receiptId)
      .put("pcAcknowledgedAt", acknowledgedAt)
    jsonObjects(root.getJSONArray("pendingActions"))
      .filter { it.optString("segmentId") == segmentId && it.optString("path") == "/audio/v1/update" }
      .forEach { action ->
        val updateInput = action.getJSONObject("input")
        updateInput.put("expectedRevision", updateInput.getInt("expectedRevision") + 1)
      }
    segment.put("revision", segment.getInt("revision") + 1)
    if (segment.optString("errorCode") == "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED") {
      segment.put("errorCode", JSONObject.NULL).put("processingState", "engine_required")
    }
    saveLocked(root)
    publicSegment(segment)
  }

  fun update(input: JSONObject, identity: Identity): JSONObject = synchronized(globalLock) {
    val root = loadLocked()
    val segment = requireExpectedSegment(root, input)
    val recording = findRecording(root, segment.getString("recordingId")) ?: throw VoiceStorageException("VOICE_RECORDING_NOT_FOUND")
    requireIdentity(recording, identity)
    val action = input.getString("action")
    val operationId = id("voice_operation")
    val serverInput = JSONObject()
      .put("segmentId", segment.getString("segmentId"))
      .put("expectedRevision", segment.getInt("revision"))
      .put("action", action)
      .put("operationId", operationId)
    when (action) {
      "draft" -> {
        val text = boundedText(input, "text")
        segment.put("summaryDraft", text)
        serverInput.put("text", text)
      }
      "protect" -> {
        val protected = input.getBoolean("protected")
        segment.put("protected", protected)
        serverInput.put("protected", protected)
      }
      "confirm" -> {
        val summaryId = stringOrNull(input, "summaryId")
          ?: id("voice_summary")
        requireId(summaryId, "VOICE_SUMMARY_INVALID")
        val confirmedAt = stringOrNull(input, "confirmedAt")
          ?.also { Instant.parse(it) } ?: Instant.now().toString()
        segment.put("summaryDraft", boundedText(input, "text"))
          .put("confirmedSummaryId", summaryId)
          .put("confirmedActorId", identity.actorId)
          .put("confirmedAt", confirmedAt)
        serverInput.put("text", segment.getString("summaryDraft"))
          .put("summaryId", summaryId)
          .put("confirmedAt", confirmedAt)
      }
      "mark_applied" -> {
        require(recording.getJSONObject("scope").getString("kind") == "visit") { "VOICE_SCOPE_NOT_BOUND" }
        require(input.getString("summaryId") == segment.optString("confirmedSummaryId")) { "VOICE_SUMMARY_INVALID" }
        segment.put("appliedRecordId", requireId(input.getString("appliedRecordId"), "VOICE_RECORD_INVALID"))
          .put("appliedAt", input.getString("appliedAt").also { Instant.parse(it) })
          .put("appliedReceiptId", JSONObject.NULL)
        serverInput.put("summaryId", segment.getString("confirmedSummaryId"))
          .put("appliedRecordId", segment.getString("appliedRecordId"))
          .put("appliedAt", segment.getString("appliedAt"))
      }
      else -> throw VoiceStorageException("VOICE_UPDATE_ACTION_INVALID")
    }
    if (action == "protect" && recording.getString("actorId") != identity.actorId && identity.actorRole !in setOf("director", "hq")) {
      throw VoiceStorageException("ROLE_NOT_ALLOWED")
    }
    segment.put("revision", segment.getInt("revision") + 1)
    root.getJSONArray("pendingActions").put(JSONObject()
      .put("operationId", operationId)
      .put("path", "/audio/v1/update")
      .put("recordingId", recording.getString("recordingId"))
      .put("segmentId", segment.getString("segmentId"))
      .put("actorId", identity.actorId)
      .put("offlineAuthorizationId", identity.offlineAuthorizationId)
      .put("input", serverInput)
      .put("createdAt", Instant.now().toString()))
    saveLocked(root)
    publicSegment(segment)
  }

  fun pendingRemoteActions(identity: Identity): List<JSONObject> = synchronized(globalLock) {
    val root = loadLocked()
    jsonObjects(root.getJSONArray("pendingActions")).filter { action ->
      val recording = stringOrNull(action, "recordingId")?.let { findRecording(root, it) }
      (recording != null && recording.optString("realmId") == identity.realmId && recording.optString("storeId") == identity.storeId) ||
        (action.optString("realmId") == identity.realmId && action.optString("storeId") == identity.storeId)
    }.filter { action ->
      action.optString("actorId", identity.actorId) == identity.actorId &&
        action.optString("offlineAuthorizationId", identity.offlineAuthorizationId) == identity.offlineAuthorizationId
    }.filter { action ->
      val segment = stringOrNull(action, "segmentId")?.let { id ->
        jsonObjects(root.getJSONArray("segments")).firstOrNull { it.optString("segmentId") == id }
      }
      segment == null || stringOrNull(segment, "audioDeletedAt") == null || stringOrNull(segment, "receiptId") != null
    }.map(::copy)
  }

  fun completeRemoteAction(operationId: String, response: JSONObject): JSONObject? = synchronized(globalLock) {
    val firstRoot = loadLocked()
    val pending = jsonObjects(firstRoot.getJSONArray("pendingActions"))
      .firstOrNull { it.optString("operationId") == operationId }
      ?: return@synchronized null
    val merged = when (pending.getString("path")) {
      "/audio/v1/update" -> mergeServerSegment(response.getJSONObject("segment"), allowOlderRevision = true)
      "/audio/v1/policy" -> {
        val policy = response.getJSONObject("policy")
        val policyRoot = loadLocked()
        policyRoot.put("policy", copy(policy))
        saveLocked(policyRoot)
        null
      }
      else -> null
    }
    val root = loadLocked()
    jsonObjects(root.getJSONArray("pendingActions"))
      .firstOrNull { it.optString("operationId") == operationId }
      ?.let { removeJsonObject(root.getJSONArray("pendingActions"), it) }
    saveLocked(root)
    merged
  }

  fun mergeServerSegment(raw: JSONObject, allowOlderRevision: Boolean = false): JSONObject = synchronized(globalLock) {
    val root = loadLocked()
    val segment = requireSegment(root, raw.getString("segmentId"))
    if (raw.has("contentHash")) require(raw.getString("contentHash") == segment.optString("contentHash")) { "AUDIO_HASH_MISMATCH" }
    if (raw.has("byteLength")) require(raw.getLong("byteLength") == segment.getLong("byteLength")) { "AUDIO_UPLOAD_CONFLICT" }
    val remoteRevision = raw.optInt("revision", segment.getInt("revision"))
    if (remoteRevision < segment.getInt("revision")) {
      if (!allowOlderRevision) throw VoiceStorageException("REVISION_CONFLICT")
      return@synchronized publicSegment(segment)
    }
    val mutable = setOf(
      "processingState", "rawTranscript", "summaryDraft", "confirmedSummaryId", "confirmedAt",
      "confirmedActorId", "appliedRecordId", "appliedAt", "appliedReceiptId", "errorCode",
    )
    mutable.forEach { key -> if (raw.has(key)) segment.put(key, raw.opt(key) ?: JSONObject.NULL) }
    if (raw.has("revision")) {
      segment.put("revision", raw.getInt("revision"))
    }
    saveLocked(root)
    publicSegment(segment)
  }

  fun bind(input: JSONObject, identity: Identity): JSONObject = synchronized(globalLock) {
    val root = loadLocked()
    val intakeDraftId = requireId(input.getString("intakeDraftId"), "VOICE_SCOPE_INVALID")
    val customerId = requireId(input.getString("customerId"), "VOICE_SCOPE_INVALID")
    val visitId = requireId(input.getString("visitId"), "VOICE_SCOPE_INVALID")
    val affected = mutableListOf<JSONObject>()
    jsonObjects(root.getJSONArray("recordings")).forEach { recording ->
      if (recording.optString("realmId") != identity.realmId || recording.optString("storeId") != identity.storeId) return@forEach
      if (recording.optString("actorId") != identity.actorId && identity.actorRole !in setOf("director", "hq")) return@forEach
      val scope = recording.getJSONObject("scope")
      if (scope.optString("kind") == "intake_draft" && scope.optString("intakeDraftId") == intakeDraftId) {
        val prior = recording.optJSONObject("boundScope")
        val next = JSONObject().put("kind", "visit").put("customerId", customerId).put("visitId", visitId)
        if (prior != null && !scopesEqual(prior, next)) throw VoiceStorageException("VOICE_SCOPE_ALREADY_BOUND")
        recording.put("scope", next).put("boundFromIntakeDraftId", intakeDraftId).put("boundScope", copy(next))
        affected += publicRecording(recording)
      }
    }
    val responseScope = JSONObject().put("kind", "visit").put("customerId", customerId).put("visitId", visitId)
    if (affected.isEmpty()) {
      return@synchronized JSONObject().put("recordings", JSONArray()).put("intakeDraftId", intakeDraftId)
        .put("scope", responseScope)
    }
    root.getJSONArray("pendingActions").put(JSONObject()
      .put("operationId", id("voice_operation"))
      .put("path", "/audio/v1/bind")
      .put("recordingId", affected.first().getString("recordingId"))
      .put("realmId", identity.realmId)
      .put("storeId", identity.storeId)
      .put("actorId", identity.actorId)
      .put("offlineAuthorizationId", identity.offlineAuthorizationId)
      .put("input", JSONObject().put("intakeDraftId", intakeDraftId)
        .put("customerId", customerId).put("visitId", visitId))
      .put("createdAt", Instant.now().toString()))
    saveLocked(root)
    JSONObject().put("recordings", JSONArray(affected)).put("intakeDraftId", intakeDraftId)
      .put("scope", responseScope)
  }

  fun policy(input: JSONObject?, identity: Identity): JSONObject = synchronized(globalLock) {
    val root = loadLocked()
    if (input != null && input.length() > 0) {
      require(identity.actorRole in setOf("director", "hq")) { "ROLE_NOT_ALLOWED" }
      val policyInput = input.optJSONObject("retentionPolicy") ?: input
      val retention = ConsultationRecordingPolicy.validateRetention(
        policyInput.getString("mode"),
        policyInput.optInt("days").takeIf { policyInput.has("days") && !policyInput.isNull("days") },
      )
      root.put("policy", retentionJson(retention))
      root.getJSONArray("pendingActions").put(JSONObject()
        .put("operationId", id("voice_operation"))
        .put("path", "/audio/v1/policy")
        .put("realmId", identity.realmId)
        .put("storeId", identity.storeId)
        .put("actorId", identity.actorId)
        .put("offlineAuthorizationId", identity.offlineAuthorizationId)
        .put("input", JSONObject().put("policy", retentionJson(retention)))
        .put("createdAt", Instant.now().toString()))
      saveLocked(root)
    }
    JSONObject().put("policy", copy(root.getJSONObject("policy")))
  }

  fun deletePreviewRequest(input: JSONObject, identity: Identity): JSONObject = synchronized(globalLock) {
    val targets = input.optJSONArray("segments") ?: throw VoiceStorageException("VOICE_DELETE_TARGETS_REQUIRED")
    val serverInput = JSONObject()
      .put("targets", copy(targets))
      .put("reason", input.getString("reason"))
      .put("mode", "manual")
    val decision = deleteDecisionLocked(loadLocked(), serverInput, identity)
    if (decision.getJSONArray("blocked").length() != 0) throw VoiceStorageException("VOICE_DELETE_NOT_ALLOWED")
    serverInput
  }

  fun createLocalDeletePreview(input: JSONObject, identity: Identity): JSONObject = synchronized(globalLock) {
    val targets = input.optJSONArray("segments") ?: throw VoiceStorageException("VOICE_DELETE_TARGETS_REQUIRED")
    val request = JSONObject()
      .put("targets", copy(targets))
      .put("reason", input.getString("reason"))
      .put("mode", "manual")
    createLocalDeletePreviewLocked(request, identity)
  }

  fun createLocalAutomaticDeletePreview(identity: Identity): JSONObject? = synchronized(globalLock) {
    val request = automaticDeletePreviewRequest(identity) ?: return@synchronized null
    createLocalDeletePreviewLocked(request, identity)
  }

  private fun createLocalDeletePreviewLocked(request: JSONObject, identity: Identity): JSONObject {
    val targets = request.getJSONArray("targets")
    val root = loadLocked()
    val decision = deleteDecisionLocked(root, request, identity)
    require(decision.getJSONArray("blocked").length() == 0) { "VOICE_DELETE_NOT_ALLOWED" }
    val previewId = id("voice_delete_preview")
    val expiresAt = Instant.now().plusSeconds(LOCAL_DELETE_PREVIEW_SECONDS).toString()
    val segments = JSONArray()
    val expectedRevisions = JSONObject()
    targetPairs(targets).forEach { (segmentId, revision) ->
      segments.put(publicSegment(requireSegment(root, segmentId)))
      expectedRevisions.put(segmentId, revision)
    }
    root.getJSONArray("deletePreviews").put(JSONObject()
      .put("previewId", previewId)
      .put("source", "local")
      .put("realmId", identity.realmId)
      .put("storeId", identity.storeId)
      .put("actorId", identity.actorId)
      .put("offlineAuthorizationId", identity.offlineAuthorizationId)
      .put("expiresAt", expiresAt)
      .put("request", request))
    saveLocked(root)
    return JSONObject()
      .put("previewId", previewId)
      .put("segments", segments)
      .put("expectedRevisions", expectedRevisions)
      .put("reason", request.getString("reason"))
      .put("expiresAt", expiresAt)
  }

  fun completeLocalDeleteApply(input: JSONObject, identity: Identity): JSONObject = synchronized(globalLock) {
    require(input.optBoolean("confirmed", false)) { "VOICE_DELETE_CONFIRMATION_REQUIRED" }
    val previewId = requireId(input.getString("previewId"), "VOICE_DELETE_PREVIEW_INVALID")
    val root = loadLocked()
    val preview = jsonObjects(root.getJSONArray("deletePreviews"))
      .firstOrNull { it.optString("previewId") == previewId && it.optString("source") == "local" }
      ?: throw VoiceStorageException("VOICE_DELETE_PREVIEW_NOT_FOUND")
    require(preview.getString("realmId") == identity.realmId && preview.getString("storeId") == identity.storeId) {
      "AUDIO_SCOPE_MISMATCH"
    }
    require(preview.getString("actorId") == identity.actorId &&
      preview.getString("offlineAuthorizationId") == identity.offlineAuthorizationId) { "AUDIO_IDENTITY_MISMATCH" }
    require(Instant.parse(preview.getString("expiresAt")).isAfter(Instant.now())) { "VOICE_DELETE_PREVIEW_EXPIRED" }
    val request = preview.getJSONObject("request")
    val decision = deleteDecisionLocked(root, request, identity)
    require(decision.getJSONArray("blocked").length() == 0) { "REVISION_CONFLICT" }
    val revisions = JSONObject()
    val segmentIds = JSONArray()
    targetPairs(request.getJSONArray("targets")).forEach { (segmentId, expectedRevision) ->
      segmentIds.put(segmentId)
      revisions.put(segmentId, expectedRevision + 1)
    }
    completeDeleteApply(
      JSONObject()
        .put("previewId", previewId)
        .put("deletionReceiptId", id("voice_deletion_receipt"))
        .put("segmentIds", segmentIds)
        .put("revisions", revisions)
        .put("deletedAt", Instant.now().toString()),
      identity,
    ).apply { remove("deletedCount") }
  }

  fun saveDeletePreview(
    serverPreview: JSONObject,
    request: JSONObject,
    identity: Identity,
  ): JSONObject = synchronized(globalLock) {
    val previewId = requireId(serverPreview.getString("previewId"), "VOICE_DELETE_PREVIEW_INVALID")
    val expiresAt = serverPreview.getString("expiresAt").also { require(Instant.parse(it).isAfter(Instant.now())) }
    require(serverPreview.getString("reason") == request.getString("reason")) { "VOICE_DELETE_PREVIEW_INVALID" }
    require(targetPairs(serverPreview.getJSONArray("targets")) == targetPairs(request.getJSONArray("targets"))) {
      "VOICE_DELETE_PREVIEW_INVALID"
    }
    val root = loadLocked()
    val entry = JSONObject()
      .put("previewId", previewId)
      .put("source", "remote")
      .put("realmId", identity.realmId)
      .put("storeId", identity.storeId)
      .put("actorId", identity.actorId)
      .put("offlineAuthorizationId", identity.offlineAuthorizationId)
      .put("expiresAt", expiresAt)
      .put("request", copy(request))
    val previews = root.getJSONArray("deletePreviews")
    jsonObjects(previews).firstOrNull { it.optString("previewId") == previewId }?.let { previews.remove(previewsIndex(previews, it)) }
    previews.put(entry)
    saveLocked(root)
    copy(serverPreview)
  }

  fun automaticDeletePreviewRequest(identity: Identity): JSONObject? = synchronized(globalLock) {
    val root = loadLocked()
    val targets = JSONArray()
    jsonObjects(root.getJSONArray("segments")).forEach { segment ->
      if (targets.length() >= ConsultationRecordingPolicy.MAX_LIST_LIMIT) return@forEach
      val recording = findRecording(root, segment.getString("recordingId")) ?: return@forEach
      if (recording.optString("realmId") != identity.realmId || recording.optString("storeId") != identity.storeId) return@forEach
      if (recording.optString("actorId") != identity.actorId && identity.actorRole !in setOf("director", "hq")) return@forEach
      val single = JSONObject()
        .put("targets", JSONArray().put(JSONObject()
          .put("segmentId", segment.getString("segmentId"))
          .put("expectedRevision", segment.getInt("revision"))))
        .put("reason", "retention_policy")
        .put("mode", "automatic")
      if (deleteDecisionLocked(root, single, identity).getJSONArray("blocked").length() == 0) {
        targets.put(single.getJSONArray("targets").getJSONObject(0))
      }
    }
    if (targets.length() == 0) null else JSONObject()
      .put("targets", targets).put("reason", "retention_policy").put("mode", "automatic")
  }

  fun pendingAutomaticDeleteApplies(identity: Identity): List<JSONObject> = synchronized(globalLock) {
    val root = loadLocked()
    jsonObjects(root.getJSONArray("deletePreviews")).filter { preview ->
      preview.optString("realmId") == identity.realmId && preview.optString("storeId") == identity.storeId &&
        preview.optString("actorId") == identity.actorId &&
        preview.optString("offlineAuthorizationId") == identity.offlineAuthorizationId &&
        preview.optJSONObject("request")?.optString("mode") == "automatic" &&
        (preview.has("applyAttemptedAt") ||
          runCatching { Instant.parse(preview.getString("expiresAt")).isAfter(Instant.now()) }.getOrDefault(false))
    }.map { JSONObject().put("previewId", it.getString("previewId")).put("confirmed", true) }
  }

  fun deleteApplyRequest(input: JSONObject, identity: Identity): JSONObject = synchronized(globalLock) {
    require(input.optBoolean("confirmed", false)) { "VOICE_DELETE_CONFIRMATION_REQUIRED" }
    val previewId = requireId(input.getString("previewId"), "VOICE_DELETE_PREVIEW_INVALID")
    val root = loadLocked()
    val preview = jsonObjects(root.getJSONArray("deletePreviews"))
      .firstOrNull { it.optString("previewId") == previewId }
      ?: throw VoiceStorageException("VOICE_DELETE_PREVIEW_NOT_FOUND")
    require(preview.getString("realmId") == identity.realmId && preview.getString("storeId") == identity.storeId) {
      "AUDIO_SCOPE_MISMATCH"
    }
    require(preview.getString("actorId") == identity.actorId &&
      preview.getString("offlineAuthorizationId") == identity.offlineAuthorizationId) { "AUDIO_IDENTITY_MISMATCH" }
    require(preview.has("applyAttemptedAt") || Instant.parse(preview.getString("expiresAt")).isAfter(Instant.now())) {
      "VOICE_DELETE_PREVIEW_EXPIRED"
    }
    val decision = deleteDecisionLocked(root, preview.getJSONObject("request"), identity)
    require(decision.getJSONArray("blocked").length() == 0) { "VOICE_DELETE_NOT_ALLOWED" }
    JSONObject().put("previewId", previewId).put("confirmed", true)
  }

  fun markDeleteApplyAttempt(previewId: String, identity: Identity) = synchronized(globalLock) {
    val root = loadLocked()
    val preview = jsonObjects(root.getJSONArray("deletePreviews"))
      .firstOrNull { it.optString("previewId") == previewId }
      ?: throw VoiceStorageException("VOICE_DELETE_PREVIEW_NOT_FOUND")
    require(preview.getString("actorId") == identity.actorId &&
      preview.getString("offlineAuthorizationId") == identity.offlineAuthorizationId) { "AUDIO_IDENTITY_MISMATCH" }
    preview.put("applyAttemptedAt", stringOrNull(preview, "applyAttemptedAt")
      ?: Instant.now().toString())
    saveLocked(root)
  }

  fun completeDeleteApply(
    response: JSONObject,
    identity: Identity,
  ): JSONObject = synchronized(globalLock) {
    val previewId = requireId(response.getString("previewId"), "VOICE_DELETE_PREVIEW_INVALID")
    val receiptId = requireId(response.getString("deletionReceiptId"), "VOICE_DELETE_RECEIPT_INVALID")
    val deletedAt = response.getString("deletedAt").also { Instant.parse(it) }
    val root = loadLocked()
    val previews = root.getJSONArray("deletePreviews")
    val preview = jsonObjects(previews).firstOrNull { it.optString("previewId") == previewId }
      ?: throw VoiceStorageException("VOICE_DELETE_PREVIEW_NOT_FOUND")
    require(preview.getString("realmId") == identity.realmId && preview.getString("storeId") == identity.storeId) {
      "AUDIO_SCOPE_MISMATCH"
    }
    require(preview.getString("actorId") == identity.actorId &&
      preview.getString("offlineAuthorizationId") == identity.offlineAuthorizationId) { "AUDIO_IDENTITY_MISMATCH" }
    val request = preview.getJSONObject("request")
    val targets = targetPairs(request.getJSONArray("targets"))
    val responseIds = response.getJSONArray("segmentIds")
    val returnedIds = (0 until responseIds.length()).map { responseIds.getString(it) }.toSet()
    require(returnedIds == targets.map { it.first }.toSet()) { "VOICE_DELETE_RECEIPT_INVALID" }
    val revisions = response.getJSONObject("revisions")
    targets.forEach { (segmentId, expectedRevision) ->
      require(revisions.getInt(segmentId) > expectedRevision) { "VOICE_DELETE_RECEIPT_INVALID" }
    }
    val decision = deleteDecisionLocked(root, request, identity)
    require(decision.getJSONArray("blocked").length() == 0) { "REVISION_CONFLICT" }
    val deleted = root.getJSONArray("deletedSegments")
    targets.forEach { (segmentId, _) ->
      val segment = requireSegment(root, segmentId)
      segmentFile(segment).let { file ->
        if (file.exists() && !file.delete()) throw VoiceStorageException("VOICE_STORAGE_FAILED")
      }
      deleted.put(JSONObject()
        .put("segmentId", segmentId)
        .put("recordingId", segment.getString("recordingId"))
        .put("contentHash", segment.opt("contentHash") ?: JSONObject.NULL)
        .put("revision", revisions.getInt(segmentId))
        .put("deletedAt", deletedAt)
        .put("deletionReceiptId", receiptId))
      segment.put("audioDeletedAt", deletedAt)
        .put("revision", revisions.getInt(segmentId))
    }
    previews.remove(previewsIndex(previews, preview))
    saveLocked(root)
    copy(response).put("deletedCount", targets.size)
  }

  fun publicSegmentById(segmentId: String, identity: Identity): JSONObject = synchronized(globalLock) {
    val root = loadLocked()
    val segment = requireSegment(root, segmentId)
    val recording = findRecording(root, segment.getString("recordingId")) ?: throw VoiceStorageException("VOICE_RECORDING_NOT_FOUND")
    requireIdentity(recording, identity)
    publicSegment(segment)
  }

  private fun recoverInterruptedLocked(root: JSONObject) {
    val currentId = stringOrNull(root, "currentRecordingId") ?: return
    val recording = findRecording(root, currentId)
    findOpenSegment(root, currentId)?.let { segment ->
      val scan = crypto.scan(segmentFile(segment), currentId, segment.getString("segmentId"), true)
      val byteLength = scan.frames.sumOf { it.plaintext.size.toLong() }
      if (byteLength == 0L) {
        segmentFile(segment).delete()
        removeJsonObject(root.getJSONArray("segments"), segment)
      } else {
        segment.put("blockCount", scan.frames.size)
          .put("byteLength", byteLength)
          .put("endSample", segment.getLong("startSample") + byteLength / PCM_BYTES_PER_SAMPLE)
          .put("contentHash", ConsultationRecordingCrypto.sha256(scan.frames))
          .put("endedAt", Instant.now().toString())
          .put("state", "sealed")
          .put("errorCode", if (scan.truncatedTail) "VOICE_INCOMPLETE_TAIL_RECOVERED" else JSONObject.NULL)
      }
    }
    recording?.put("state", "interrupted")?.put("stoppedAt", Instant.now().toString())
      ?.put("stopReason", "VOICE_PROCESS_INTERRUPTED")
    root.put("currentRecordingId", JSONObject.NULL).put("inputSilenced", false)
      .put("lastErrorCode", "VOICE_PROCESS_INTERRUPTED")
    saveLocked(root)
  }

  private fun deleteDecisionLocked(root: JSONObject, input: JSONObject, identity: Identity): JSONObject {
    val targets = parseTargets(input)
    val reason = input.getString("reason")
    require(reason.isNotBlank() && reason.toByteArray(Charsets.UTF_8).size <= MAX_DELETE_REASON_BYTES) {
      "VOICE_DELETE_REASON_REQUIRED"
    }
    val automatic = input.optString("mode") == "automatic"
    val eligible = JSONArray()
    val blocked = JSONArray()
    var bytes = 0L
    targets.forEach { (segmentId, expectedRevision) ->
      val segment = requireSegment(root, segmentId)
      val recording = findRecording(root, segment.getString("recordingId")) ?: throw VoiceStorageException("VOICE_RECORDING_NOT_FOUND")
      requireIdentity(recording, identity)
      var code: String? = null
      if (segment.getInt("revision") != expectedRevision) code = "REVISION_CONFLICT"
      if (code == null && stringOrNull(segment, "audioDeletedAt") != null) code = "VOICE_AUDIO_DELETED"
      if (code == null && automatic) {
        val retentionJson = recording.getJSONObject("retentionPolicy")
        val facts = ConsultationRecordingPolicy.DeleteFacts(
          received = segment.optString("state") == "received",
          hasReceipt = stringOrNull(segment, "receiptId") != null,
          confirmedAt = stringOrNull(segment, "confirmedAt"),
          hasAppliedRecord = stringOrNull(segment, "appliedRecordId") != null,
          hasAppliedReceipt = stringOrNull(segment, "appliedReceiptId") != null,
          protected = segment.optBoolean("protected"),
          busy = segment.optString("processingState") in setOf("queued", "processing") || segment.optString("state") == "upload_pending",
          hasError = stringOrNull(segment, "errorCode") != null || segment.optString("state") == "error",
          retention = ConsultationRecordingPolicy.Retention(
            retentionJson.getString("mode"),
            retentionJson.optInt("days").takeIf { retentionJson.has("days") && !retentionJson.isNull("days") },
          ),
        )
        if (!ConsultationRecordingPolicy.automaticDeleteEligible(facts, Instant.now())) code = "VOICE_DELETE_NOT_ELIGIBLE"
      }
      if (code == null && !automatic && !ConsultationRecordingPolicy.allowedToManuallyDelete(
          recording.getString("actorId"), identity.actorId, identity.actorRole,
        )) code = "ROLE_NOT_ALLOWED"
      if (code == null && segment.optBoolean("protected")) code = "VOICE_SEGMENT_PROTECTED"
      if (code == null) {
        eligible.put(segmentId)
        bytes += segment.getLong("byteLength")
      } else {
        blocked.put(JSONObject().put("segmentId", segmentId).put("errorCode", code))
      }
    }
    return JSONObject().put("eligibleSegmentIds", eligible).put("blocked", blocked).put("totalBytes", bytes)
  }

  private fun parseTargets(input: JSONObject): List<Pair<String, Int>> {
    val targets = input.optJSONArray("targets") ?: throw VoiceStorageException("VOICE_DELETE_TARGETS_REQUIRED")
    require(targets.length() in 1..ConsultationRecordingPolicy.MAX_LIST_LIMIT) { "VOICE_DELETE_TARGETS_REQUIRED" }
    return targetPairs(targets)
  }

  private fun targetPairs(targets: JSONArray): List<Pair<String, Int>> {
    require(targets.length() in 1..ConsultationRecordingPolicy.MAX_LIST_LIMIT) { "VOICE_DELETE_TARGETS_REQUIRED" }
    return (0 until targets.length()).map { index ->
      val target = targets.getJSONObject(index)
      requireId(target.getString("segmentId"), "VOICE_SEGMENT_NOT_FOUND") to target.getInt("expectedRevision")
    }.also { require(it.map(Pair<String, Int>::first).toSet().size == it.size) { "VOICE_DELETE_TARGETS_REQUIRED" } }
  }

  private fun createSegmentLocked(root: JSONObject, recordingId: String, sampleRate: Int): JSONObject {
    val prior = segmentsFor(root, recordingId)
    val startSample = prior.maxOfOrNull { it.optLong("endSample", 0L) } ?: 0L
    val segment = JSONObject()
      .put("segmentId", id("voice_segment")).put("recordingId", recordingId)
      .put("sequence", (prior.maxOfOrNull { it.optInt("sequence", -1) } ?: -1) + 1)
      .put("startSample", startSample).put("endSample", startSample).put("sampleRate", sampleRate)
      .put("channels", 1).put("codec", "pcm_s16le").put("startedAt", Instant.now().toString())
      .put("endedAt", JSONObject.NULL).put("byteLength", 0L).put("contentHash", JSONObject.NULL)
      .put("state", INTERNAL_CAPTURE_OPEN).put("receiptId", JSONObject.NULL).put("pcAcknowledgedAt", JSONObject.NULL)
      .put("protected", false).put("revision", 1).put("processingState", "engine_required")
      .put("rawTranscript", JSONObject.NULL).put("summaryDraft", JSONObject.NULL)
      .put("confirmedSummaryId", JSONObject.NULL).put("confirmedAt", JSONObject.NULL)
      .put("confirmedActorId", JSONObject.NULL)
      .put("appliedRecordId", JSONObject.NULL).put("appliedAt", JSONObject.NULL)
      .put("appliedReceiptId", JSONObject.NULL).put("audioDeletedAt", JSONObject.NULL)
      .put("errorCode", JSONObject.NULL)
      .put("storageName", "block_${UUID.randomUUID()}.bcv").put("blockCount", 0)
    root.getJSONArray("segments").put(segment)
    return segment
  }

  private fun sealSegmentLocked(root: JSONObject, segment: JSONObject) {
    if (segment.optString("state") != INTERNAL_CAPTURE_OPEN) return
    val byteLength = segment.getLong("byteLength")
    ConsultationRecordingPolicy.validateSegmentSize(byteLength)
    val scan = crypto.scan(segmentFile(segment), segment.getString("recordingId"), segment.getString("segmentId"), false)
    require(scan.frames.sumOf { it.plaintext.size.toLong() } == byteLength) { "VOICE_STORAGE_AUTH_FAILED" }
    segment.put("contentHash", ConsultationRecordingCrypto.sha256(scan.frames))
      .put("endedAt", Instant.now().toString()).put("state", "sealed")
    saveLocked(root)
    // Dispatch only after encrypted metadata is durable. No microphone-thread IO.
    ConsultationRecordingTransferSignal.saved()
  }

  private fun loadLocked(): JSONObject {
    val bytes = crypto.readEncryptedJson(manifestFile, MANIFEST_AAD) ?: return emptyRoot().also(::saveLocked)
    return try {
      JSONObject(String(bytes, Charsets.UTF_8)).also { root ->
        require(root.getInt("version") == 1) { "VOICE_STORAGE_VERSION_UNSUPPORTED" }
        if (!root.has("pendingActions")) root.put("pendingActions", JSONArray())
        if (!root.has("deletePreviews")) root.put("deletePreviews", JSONArray())
        if (!root.has("engine")) root.put("engine", JSONObject().put("state", "engine_required"))
      }
    } catch (error: VoiceStorageException) {
      throw error
    } catch (error: Exception) {
      throw VoiceStorageException("VOICE_STORAGE_AUTH_FAILED", error)
    }
  }

  private fun saveLocked(root: JSONObject) {
    crypto.writeEncryptedJsonAtomic(manifestFile, MANIFEST_AAD, root.toString().toByteArray(Charsets.UTF_8))
  }

  private fun emptyRoot(): JSONObject = JSONObject()
    .put("version", 1)
    .put("policy", retentionJson(ConsultationRecordingPolicy.Retention("off", null)))
    .put("recordings", JSONArray())
    .put("segments", JSONArray())
    .put("deletedSegments", JSONArray())
    .put("pendingActions", JSONArray())
    .put("deletePreviews", JSONArray())
    .put("currentRecordingId", JSONObject.NULL)
    .put("inputSilenced", false)
    .put("lastErrorCode", JSONObject.NULL)
    .put("engine", JSONObject().put("state", "engine_required"))

  private fun requireActiveRecording(root: JSONObject, recordingId: String): JSONObject {
    if (stringOrNull(root, "currentRecordingId") != recordingId) throw VoiceStorageException("VOICE_RECORDING_NOT_ACTIVE")
    return findRecording(root, recordingId) ?: throw VoiceStorageException("VOICE_RECORDING_NOT_FOUND")
  }

  private fun requireIdentity(recording: JSONObject, identity: Identity) {
    if (recording.optString("realmId") != identity.realmId || recording.optString("storeId") != identity.storeId) {
      throw VoiceStorageException("AUDIO_SCOPE_MISMATCH")
    }
    if (recording.optString("actorId") != identity.actorId && identity.actorRole !in setOf("director", "hq")) {
      throw VoiceStorageException("ROLE_NOT_ALLOWED")
    }
  }

  private fun findRecording(root: JSONObject, recordingId: String): JSONObject? =
    jsonObjects(root.getJSONArray("recordings")).firstOrNull { it.optString("recordingId") == recordingId }

  private fun requireSegment(root: JSONObject, segmentId: String): JSONObject =
    jsonObjects(root.getJSONArray("segments")).firstOrNull { it.optString("segmentId") == segmentId }
      ?: throw VoiceStorageException("VOICE_SEGMENT_NOT_FOUND")

  private fun requireExpectedSegment(root: JSONObject, input: JSONObject): JSONObject {
    val segment = requireSegment(root, requireId(input.getString("segmentId"), "VOICE_SEGMENT_NOT_FOUND"))
    require(segment.getInt("revision") == input.getInt("expectedRevision")) { "REVISION_CONFLICT" }
    return segment
  }

  private fun findOpenSegment(root: JSONObject, recordingId: String): JSONObject? =
    jsonObjects(root.getJSONArray("segments")).firstOrNull {
      it.optString("recordingId") == recordingId && it.optString("state") == INTERNAL_CAPTURE_OPEN
    }

  private fun segmentsFor(root: JSONObject, recordingId: String): List<JSONObject> =
    jsonObjects(root.getJSONArray("segments")).filter { it.optString("recordingId") == recordingId }

  private fun segmentFile(segment: JSONObject): File = File(directory, segment.getString("storageName"))

  private fun publicRecording(source: JSONObject): JSONObject = copy(source).apply {
    remove("actorRole"); remove("stopReason"); remove("sampleRate"); remove("boundScope"); remove("boundFromIntakeDraftId")
  }

  private fun publicSegment(source: JSONObject): JSONObject = copy(source).apply {
    remove("storageName"); remove("blockCount")
    if (!has("audioDeletedAt")) put("audioDeletedAt", JSONObject.NULL)
    if (!has("confirmedActorId")) put("confirmedActorId", JSONObject.NULL)
    if (optString("state") == INTERNAL_CAPTURE_OPEN) put("state", "sealed")
  }

  private fun publicEngine(source: JSONObject): JSONObject {
    val state = source.optString("state", "engine_required")
    require(state in setOf("engine_required", "ready", "error")) { "VOICE_ENGINE_STATE_INVALID" }
    return JSONObject().put("state", state)
  }

  private fun validateScope(source: JSONObject): JSONObject {
    return when (source.optString("kind")) {
      "visit" -> JSONObject().put("kind", "visit")
        .put("customerId", requireId(source.getString("customerId"), "VOICE_SCOPE_INVALID"))
        .put("visitId", requireId(source.getString("visitId"), "VOICE_SCOPE_INVALID"))
      "intake_draft" -> JSONObject().put("kind", "intake_draft")
        .put("intakeDraftId", requireId(source.getString("intakeDraftId"), "VOICE_SCOPE_INVALID"))
      else -> throw VoiceStorageException("VOICE_SCOPE_INVALID")
    }
  }

  private fun scopesEqual(left: JSONObject, right: JSONObject): Boolean = left.toString() == right.toString()

  private fun boundedText(input: JSONObject, key: String): String {
    val value = input.getString(key)
    require(value.isNotBlank() && value.length <= MAX_TEXT_CHARS) { "VOICE_TEXT_INVALID" }
    return value
  }

  private fun requireId(value: String, code: String): String {
    val clean = value.trim()
    if (clean.length !in 3..200 || clean.contains('/') || clean.contains('\\') || clean.contains("..")) {
      throw VoiceStorageException(code)
    }
    return clean
  }

  private fun retentionJson(value: ConsultationRecordingPolicy.Retention): JSONObject = JSONObject()
    .put("version", 1).put("mode", value.mode).put("days", value.days ?: JSONObject.NULL)

  private fun jsonObjects(array: JSONArray): MutableList<JSONObject> =
    (0 until array.length()).mapTo(mutableListOf()) { array.getJSONObject(it) }

  private fun removeJsonObject(array: JSONArray, target: JSONObject) {
    for (index in 0 until array.length()) {
      if (array.getJSONObject(index) === target) {
        array.remove(index)
        return
      }
    }
  }

  private fun copy(value: JSONObject): JSONObject = JSONObject(value.toString())
  private fun copy(value: JSONArray): JSONArray = JSONArray(value.toString())
  private fun previewsIndex(array: JSONArray, target: JSONObject): Int {
    for (index in 0 until array.length()) if (array.getJSONObject(index) === target) return index
    throw VoiceStorageException("VOICE_DELETE_PREVIEW_NOT_FOUND")
  }
  private fun id(prefix: String): String = "${prefix}_${UUID.randomUUID()}"
  private fun stringOrNull(value: JSONObject, key: String): String? {
    if (!value.has(key) || value.isNull(key)) return null
    return value.optString(key).takeIf { it.isNotBlank() && it != "null" }
  }

  companion object {
    private const val DIRECTORY_NAME = "consultation-voice"
    private const val MANIFEST_NAME = "manifest.bcm"
    private const val MANIFEST_AAD = "bc-consultation-recording-manifest-v1"
    private const val INTERNAL_CAPTURE_OPEN = "capture_open"
    private const val PCM_BYTES_PER_SAMPLE = 2
    private const val MAX_TEXT_CHARS = 200_000
    private const val MAX_DELETE_REASON_BYTES = 1_000
    private const val LOCAL_DELETE_PREVIEW_SECONDS = 10 * 60L
    private val globalLock = Any()
    @Volatile private var instance: ConsultationRecordingStore? = null

    fun get(context: Context): ConsultationRecordingStore {
      return instance ?: synchronized(globalLock) {
        instance ?: ConsultationRecordingStore(context.applicationContext).also { instance = it }
      }
    }

    internal fun openForTest(directory: File, crypto: ConsultationRecordingCrypto): ConsultationRecordingStore {
      return ConsultationRecordingStore(directory, crypto)
    }
  }
}
