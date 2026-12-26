package kr.co.bodyconditioner.charting.demo

internal const val LOCAL_PIN_MAX_FAILURES = 5
internal const val LOCAL_PIN_LOCK_MILLIS = 30_000L

internal data class LocalPinLockState(
  val failedAttempts: Int = 0,
  val lockedUntilEpochMillis: Long = 0,
  val lockSetElapsedRealtimeMillis: Long = 0,
  val lockSetBootCount: Int = -1,
)

internal data class LocalPinGate(
  val locked: Boolean,
  val remainingMillis: Long,
  val state: LocalPinLockState,
)

internal object LocalPinPolicy {
  fun gate(
    state: LocalPinLockState,
    nowEpochMillis: Long,
    elapsedRealtimeMillis: Long,
    bootCount: Int,
  ): LocalPinGate {
    if (state.failedAttempts < LOCAL_PIN_MAX_FAILURES || state.lockedUntilEpochMillis <= 0) {
      return LocalPinGate(false, 0, state)
    }

    val wallRemaining = state.lockedUntilEpochMillis - nowEpochMillis
    val sameBoot = if (bootCount >= 0 && state.lockSetBootCount >= 0) {
      bootCount == state.lockSetBootCount
    } else {
      elapsedRealtimeMillis >= state.lockSetElapsedRealtimeMillis
    }
    val elapsedRemaining = LOCAL_PIN_LOCK_MILLIS - (elapsedRealtimeMillis - state.lockSetElapsedRealtimeMillis)
    val remaining = (if (sameBoot) elapsedRemaining else wallRemaining).coerceIn(0, LOCAL_PIN_LOCK_MILLIS)
    if (remaining <= 0) {
      return LocalPinGate(false, 0, LocalPinLockState())
    }
    val boundedState = if (!sameBoot && wallRemaining > LOCAL_PIN_LOCK_MILLIS) {
      state.copy(
        lockedUntilEpochMillis = nowEpochMillis + LOCAL_PIN_LOCK_MILLIS,
        lockSetElapsedRealtimeMillis = elapsedRealtimeMillis,
        lockSetBootCount = bootCount,
      )
    } else {
      state
    }
    return LocalPinGate(true, remaining, boundedState)
  }

  fun failed(
    state: LocalPinLockState,
    nowEpochMillis: Long,
    elapsedRealtimeMillis: Long,
    bootCount: Int,
  ): LocalPinLockState {
    val failures = (state.failedAttempts + 1).coerceAtMost(LOCAL_PIN_MAX_FAILURES)
    return if (failures >= LOCAL_PIN_MAX_FAILURES) {
      LocalPinLockState(
        failedAttempts = LOCAL_PIN_MAX_FAILURES,
        lockedUntilEpochMillis = nowEpochMillis + LOCAL_PIN_LOCK_MILLIS,
        lockSetElapsedRealtimeMillis = elapsedRealtimeMillis,
        lockSetBootCount = bootCount,
      )
    } else {
      LocalPinLockState(failedAttempts = failures)
    }
  }

  fun succeeded(): LocalPinLockState = LocalPinLockState()
}
