package kr.co.bodyconditioner.charting.demo

/** A durable sealed segment is the work item. This signal is only an optimization. */
internal object ConsultationRecordingTransferSignal {
  @Volatile private var listener: (() -> Unit)? = null
  fun attach(value: () -> Unit) { listener = value }
  fun saved() { runCatching { listener?.invoke() } }
}

/** Coalesce capture notifications; never occupy the IO queue indefinitely. */
internal class ConsultationRecordingTransferGate(private val now: () -> Long) {
  private var active = false
  private var deadline = 0L
  @Synchronized fun begin(): Boolean {
    if (active) return false
    active = true
    deadline = now() + 60_000L
    return true
  }
  @Synchronized fun permitsWork(): Boolean = active && now() < deadline
  @Synchronized fun finish() { active = false }
}
