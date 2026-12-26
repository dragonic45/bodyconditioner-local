package kr.co.bodyconditioner.charting.demo

internal class NearbyBondPolicy(
  private val timeoutMs: Long,
  private val startGraceMs: Long,
) {
  enum class Action {
    REQUEST_BOND,
    WAIT,
    RETRY_READ,
    FAIL_START,
    FAIL_CANCELLED,
    FAIL_TIMEOUT,
  }

  companion object {
    const val STATE_NONE = 0
    const val STATE_BONDING = 1
    const val STATE_BONDED = 2

    fun authenticationFailureCode(alreadyRetried: Boolean): String? =
      if (alreadyRetried) "BLUETOOTH_GATT_AUTHENTICATION_FAILED_AFTER_BOND" else null
  }

  private var requested = false
  private var bondingObserved = false
  private var requestStartedAtMs = 0L
  private var deadlineAtMs = 0L

  fun nextAction(bondState: Int, nowMs: Long): Action {
    if (bondState == STATE_BONDED) return Action.RETRY_READ
    if (!requested) return Action.REQUEST_BOND
    if (deadlineAtMs > 0L && nowMs >= deadlineAtMs) return Action.FAIL_TIMEOUT

    if (bondState == STATE_BONDING) {
      if (!bondingObserved) {
        bondingObserved = true
        deadlineAtMs = nowMs + timeoutMs
      }
      return Action.WAIT
    }
    if (bondingObserved) return Action.FAIL_CANCELLED
    return if (nowMs - requestStartedAtMs >= startGraceMs) {
      Action.FAIL_START
    } else {
      Action.WAIT
    }
  }

  fun recordCreateBondResult(started: Boolean, nowMs: Long): Action {
    if (!started) return Action.FAIL_START
    requested = true
    requestStartedAtMs = nowMs
    deadlineAtMs = nowMs + timeoutMs
    return Action.WAIT
  }
}
