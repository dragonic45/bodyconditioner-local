package kr.co.bodyconditioner.charting.demo

internal object PairedSyncQueuePolicy {
  const val MAX_BATCH_OPERATIONS = 100
  const val MAX_JOB_RETRIES = 6
  const val INITIAL_BACKOFF_MS = 30_000L

  enum class State(val wireName: String) {
    QUEUED("queued"),
    TRANSFERRING("transferring"),
    AWAITING_NETWORK("awaiting_network"),
    AWAITING_AUTH("awaiting_auth"),
    REVIEW_REQUIRED("review_required"),
    ACKNOWLEDGED("acknowledged"),
  }

  enum class FailureDisposition {
    RETRY_NETWORK,
    WAIT_FOR_AUTH,
    REQUIRE_REVIEW,
  }

  fun failureDisposition(code: String): FailureDisposition = when (code.trim().uppercase()) {
    "AUTH_GRANT_EXPIRED",
    "AUTH_REQUIRED",
    "AUTH_SESSION_SUPERSEDED",
    "DEVICE_REVOKED",
    "INVALID_OFFLINE_AUTHORIZATION",
    "LOCAL_AUTH_REQUIRED",
    "LOGOUT_PENDING",
    "PROFILE_INCOMPLETE",
    "ROLE_NOT_ALLOWED",
    "STORE_WIFI_SUGGESTION_CLEANUP_FAILED",
    "UNPAIRED",
    "UNPAIR_CONFIRMATION_PENDING" -> FailureDisposition.WAIT_FOR_AUTH

    "INVALID_ACK",
    "EMERGENCY_PROOF_INVALID",
    "EMERGENCY_PROOF_REVIEW_REQUIRED",
    "INVALID_ENVELOPE",
    "INVALID_PAYLOAD_HASH",
    "OPERATION_ID_REUSED",
    "OPERATION_IMMUTABLE_MISMATCH",
    "PAYLOAD_HASH_MISMATCH",
    "REQUEST_TOO_LARGE",
    "SYNC_QUEUE_CAPACITY_REACHED",
    "SYNC_QUEUE_SCOPE_MISMATCH" -> FailureDisposition.REQUIRE_REVIEW

    else -> FailureDisposition.RETRY_NETWORK
  }

  fun nextAttemptAt(nowMs: Long, attemptCount: Int): Long {
    val exponent = (attemptCount - 1).coerceIn(0, 5)
    return nowMs + (INITIAL_BACKOFF_MS shl exponent)
  }

  fun shouldScheduleJob(jobAttemptCount: Int, retryableCount: Int): Boolean {
    return retryableCount > 0 && jobAttemptCount < MAX_JOB_RETRIES
  }
}
