package kr.co.bodyconditioner.charting.demo

import android.app.job.JobParameters
import android.app.job.JobService
import android.os.Handler
import android.os.Looper

class PairedSyncQueueJobService : JobService() {
  private val mainHandler = Handler(Looper.getMainLooper())
  @Volatile private var stopped = false

  override fun onStartJob(params: JobParameters): Boolean {
    stopped = false
    return try {
      val coordinator = PairedSyncQueueCoordinator.get(this)
      coordinator.noteJobAttempt()
      val accepted = coordinator.requestDrain(
        PairedSyncQueueCoordinator.Trigger(PairedSyncQueueCoordinator.TriggerSource.JOB),
        completion = {
          if (!stopped) {
            val reschedule = runCatching { coordinator.shouldRescheduleJob() }.getOrDefault(false)
            jobFinished(params, reschedule)
          }
        },
      )
      if (!accepted) {
        // JobService callbacks run on the main thread. Complete asynchronously so
        // JobScheduler applies its bounded backoff instead of blocking this callback.
        mainHandler.post {
          if (!stopped) {
            val reschedule = runCatching { coordinator.shouldRescheduleJob() }.getOrDefault(false)
            jobFinished(params, reschedule)
          }
        }
      }
      true
    } catch (_: Exception) {
      // A corrupt/unavailable encrypted queue must not crash the process. Keep
      // the file untouched; the foreground command will expose the storage code.
      false
    }
  }

  override fun onStopJob(params: JobParameters): Boolean {
    stopped = true
    return runCatching {
      PairedSyncQueueCoordinator.get(this).shouldRescheduleJob()
    }.getOrDefault(false)
  }
}
