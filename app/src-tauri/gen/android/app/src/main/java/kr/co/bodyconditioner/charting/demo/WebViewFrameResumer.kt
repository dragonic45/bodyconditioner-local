package kr.co.bodyconditioner.charting.demo

/** Display-only boundary: no navigation, storage, authentication or WebView replacement. */
internal interface ResumeFrameTarget {
  fun isDrawable(): Boolean
  fun postFrame(frame: Runnable)
  fun removeFrame(frame: Runnable)
  fun refreshBoundsAndDraw()
  fun awaitVisualState(requestId: Long, complete: (Long) -> Unit)
  fun drawReadyFrame()
}

/** Main-thread only. Coalesce resume/focus/resize, and ignore callbacks from an old lifecycle. */
internal class WebViewFrameResumer {
  private var target: ResumeFrameTarget? = null
  private var resumed = false
  private var disposed = false
  private var generation = 0L
  private var pendingFrame: Runnable? = null

  fun attach(next: ResumeFrameTarget) {
    if (disposed) return
    cancelPending()
    target = next
    requestFrame()
  }

  fun resume() {
    if (disposed) return
    resumed = true
    requestFrame()
  }

  fun pause() {
    resumed = false
    cancelPending()
  }

  fun focusChanged(focused: Boolean) {
    if (focused) requestFrame() else cancelPending()
  }

  fun requestFrame() {
    val current = target ?: return
    if (disposed || !resumed || !current.isDrawable() || pendingFrame != null) return
    val requestId = ++generation
    lateinit var frame: Runnable
    frame = Runnable {
      if (pendingFrame !== frame) return@Runnable
      pendingFrame = null
      if (!isCurrent(current, requestId)) return@Runnable
      current.refreshBoundsAndDraw()
      // This callback is not a watchdog or a reload timer. No retry loop is started
      // if the renderer is unresponsive; the next real lifecycle event can retry.
      current.awaitVisualState(requestId) { completedId ->
        if (completedId == requestId && isCurrent(current, requestId)) current.drawReadyFrame()
      }
    }
    pendingFrame = frame
    current.postFrame(frame)
  }

  fun dispose() {
    pause()
    disposed = true
    target = null
  }

  private fun isCurrent(current: ResumeFrameTarget, requestId: Long) =
    !disposed && resumed && target === current && generation == requestId && current.isDrawable()

  private fun cancelPending() {
    ++generation
    pendingFrame?.let { target?.removeFrame(it) }
    pendingFrame = null
  }
}
