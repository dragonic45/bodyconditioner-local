package kr.co.bodyconditioner.charting.demo

internal class PairedSyncForegroundPolicy(
  private val maxDurationMs: Long = MAX_DURATION_MS,
) {
  data class Token internal constructor(
    val generation: Long,
    internal val operationId: Long,
  )

  data class Snapshot internal constructor(
    val generation: Long,
    val activeCount: Int,
    val windowStartedAtElapsedMs: Long?,
    val deadlineElapsedMs: Long?,
  ) {
    val hasActiveOperations: Boolean = activeCount > 0

    fun remainingMs(nowElapsedMs: Long): Long {
      return deadlineElapsedMs?.let { (it - nowElapsedMs).coerceAtLeast(0) } ?: 0
    }
  }

  enum class IdleServiceAction {
    STOP_FOREGROUND,
    KEEP_FOREGROUND_FOR_ACTIVE_WORK,
    WAIT_FOR_NEWER_START,
  }

  private var generation = 0L
  private var nextOperationId = 0L
  private var windowStartedAtElapsedMs: Long? = null
  private var deadlineElapsedMs: Long? = null
  private val activeTokens = linkedSetOf<Token>()

  @Synchronized
  fun begin(nowElapsedMs: Long): Token {
    expireIfNeeded(nowElapsedMs)
    if (activeTokens.isEmpty()) {
      generation += 1
      windowStartedAtElapsedMs = nowElapsedMs
      deadlineElapsedMs = nowElapsedMs + maxDurationMs
    }
    val token = Token(generation, ++nextOperationId)
    activeTokens.add(token)
    return token
  }

  @Synchronized
  fun finish(token: Token?, nowElapsedMs: Long): Snapshot {
    expireIfNeeded(nowElapsedMs)
    if (token != null) {
      activeTokens.remove(token)
    }
    if (activeTokens.isEmpty()) {
      clearWindow()
    }
    return snapshotLocked()
  }

  @Synchronized
  @Suppress("UNUSED_PARAMETER")
  fun serviceStartDecision(startGeneration: Long, nowElapsedMs: Long): Snapshot {
    expireIfNeeded(nowElapsedMs)
    if (activeTokens.isEmpty()) {
      clearWindow()
    }
    return snapshotLocked()
  }

  @Synchronized
  @Suppress("UNUSED_PARAMETER")
  fun hardTimeout(expectedGeneration: Long, nowElapsedMs: Long): Snapshot {
    expireIfNeeded(nowElapsedMs)
    if (expectedGeneration != generation) return snapshotLocked()
    activeTokens.clear()
    clearWindow()
    return snapshotLocked()
  }

  @Synchronized
  fun hardTimeout(nowElapsedMs: Long): Snapshot = hardTimeout(generation, nowElapsedMs)

  @Synchronized
  fun snapshot(nowElapsedMs: Long): Snapshot {
    expireIfNeeded(nowElapsedMs)
    if (activeTokens.isEmpty()) {
      clearWindow()
    }
    return snapshotLocked()
  }

  private fun expireIfNeeded(nowElapsedMs: Long) {
    val deadline = deadlineElapsedMs ?: return
    if (nowElapsedMs < deadline) return
    activeTokens.clear()
    clearWindow()
  }

  private fun clearWindow() {
    windowStartedAtElapsedMs = null
    deadlineElapsedMs = null
  }

  private fun snapshotLocked(): Snapshot {
    return Snapshot(
      generation = generation,
      activeCount = activeTokens.size,
      windowStartedAtElapsedMs = windowStartedAtElapsedMs,
      deadlineElapsedMs = deadlineElapsedMs,
    )
  }

  companion object {
    const val MAX_DURATION_MS = 120_000L

    fun idleServiceAction(
      stopSelfResult: Boolean,
      latestHasActiveOperations: Boolean,
    ): IdleServiceAction = when {
      latestHasActiveOperations -> IdleServiceAction.KEEP_FOREGROUND_FOR_ACTIVE_WORK
      stopSelfResult -> IdleServiceAction.STOP_FOREGROUND
      else -> IdleServiceAction.WAIT_FOR_NEWER_START
    }
  }
}
