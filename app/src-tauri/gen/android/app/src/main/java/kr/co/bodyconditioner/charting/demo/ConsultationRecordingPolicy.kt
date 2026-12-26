package kr.co.bodyconditioner.charting.demo

import java.time.Instant
import java.time.temporal.ChronoUnit

internal object ConsultationRecordingPolicy {
  const val CONTRACT_VERSION = 1
  const val SEGMENT_SECONDS = 300L
  const val MAX_SEGMENT_BYTES = 30L * 1024L * 1024L
  const val MAX_CHUNK_BYTES = 256 * 1024
  const val MAX_LIST_LIMIT = 50
  const val DEFAULT_LIST_LIMIT = 25
  val supportedSampleRates = intArrayOf(16_000, 44_100, 48_000)

  data class Retention(
    val mode: String,
    val days: Int?,
  )

  data class DeleteFacts(
    val received: Boolean,
    val hasReceipt: Boolean,
    val confirmedAt: String?,
    val hasAppliedRecord: Boolean,
    val hasAppliedReceipt: Boolean,
    val protected: Boolean,
    val busy: Boolean,
    val hasError: Boolean,
    val retention: Retention,
  )

  fun segmentSampleLimit(sampleRate: Int): Long {
    require(sampleRate in supportedSampleRates) { "VOICE_SAMPLE_RATE_UNSUPPORTED" }
    return Math.multiplyExact(sampleRate.toLong(), SEGMENT_SECONDS)
  }

  fun validateChunkSize(size: Int) {
    require(size in 1..MAX_CHUNK_BYTES) { "AUDIO_CHUNK_TOO_LARGE" }
  }

  fun validateSegmentSize(size: Long) {
    require(size in 1..MAX_SEGMENT_BYTES) { "AUDIO_SEGMENT_TOO_LARGE" }
  }

  fun resumeOffset(totalBytes: Long, chunkSize: Int, nextChunkIndex: Int): Long {
    require(totalBytes >= 0 && nextChunkIndex >= 0) { "AUDIO_UPLOAD_CONFLICT" }
    validateChunkSize(chunkSize)
    val expectedChunkCount = (totalBytes + chunkSize - 1L) / chunkSize
    require(nextChunkIndex.toLong() <= expectedChunkCount) { "AUDIO_UPLOAD_CONFLICT" }
    return minOf(Math.multiplyExact(nextChunkIndex.toLong(), chunkSize.toLong()), totalBytes)
  }

  fun validateRetention(mode: String, days: Int?): Retention {
    require(mode in setOf("off", "after_confirmation", "days_after_confirmation")) {
      "VOICE_RETENTION_POLICY_INVALID"
    }
    if (mode == "days_after_confirmation") {
      require(days != null && days > 0) { "VOICE_RETENTION_POLICY_INVALID" }
    } else {
      require(days == null) { "VOICE_RETENTION_POLICY_INVALID" }
    }
    return Retention(mode, days)
  }

  fun automaticDeleteEligible(facts: DeleteFacts, now: Instant): Boolean {
    if (!facts.received || !facts.hasReceipt || facts.confirmedAt.isNullOrBlank()) return false
    if (!facts.hasAppliedRecord || !facts.hasAppliedReceipt) return false
    if (facts.protected || facts.busy || facts.hasError) return false
    val confirmedAt = runCatching { Instant.parse(facts.confirmedAt) }.getOrNull() ?: return false
    return when (facts.retention.mode) {
      "off" -> false
      "after_confirmation" -> !now.isBefore(confirmedAt)
      "days_after_confirmation" -> {
        val days = facts.retention.days ?: return false
        !now.isBefore(confirmedAt.plus(days.toLong(), ChronoUnit.DAYS))
      }
      else -> false
    }
  }

  fun allowedToManuallyDelete(ownerActorId: String, requestActorId: String, role: String): Boolean {
    return ownerActorId == requestActorId || role == "director" || role == "hq"
  }

  fun shouldStopForActorSwitch(captureActive: Boolean, currentActorId: String?, nextActorId: String): Boolean {
    return captureActive && (currentActorId.isNullOrBlank() || currentActorId != nextActorId)
  }
}
