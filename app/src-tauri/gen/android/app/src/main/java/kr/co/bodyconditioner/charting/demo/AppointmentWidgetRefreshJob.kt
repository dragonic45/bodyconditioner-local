package kr.co.bodyconditioner.charting.demo

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context

/** Best-effort current-LAN refresh while the existing authenticated native
 * session is alive. No WebView launch, PIN, hotspot switching or keep-alive. */
class AppointmentWidgetRefreshJob : JobService() {
  @Volatile private var stopped = false
  override fun onStartJob(params: JobParameters): Boolean {
    stopped = false
    val accepted = runCatching {
      PairedSyncQueueCoordinator.get(this).requestDrain(
        PairedSyncQueueCoordinator.Trigger(PairedSyncQueueCoordinator.TriggerSource.WIDGET),
        completion = { if (!stopped) jobFinished(params, false) },
      )
    }.getOrDefault(false)
    return accepted
  }
  override fun onStopJob(params: JobParameters): Boolean { stopped = true; return false }
  companion object {
    private const val JOB_ID = 43185
    fun schedule(context: Context) {
      val widgets = AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, AppointmentWidgetProvider::class.java))
      if (widgets.isEmpty()) { cancel(context); return }
      val scheduler = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
      if (scheduler.getPendingJob(JOB_ID) != null) return
      scheduler.schedule(JobInfo.Builder(JOB_ID, ComponentName(context, AppointmentWidgetRefreshJob::class.java))
        .setPeriodic(JobInfo.getMinPeriodMillis()).setRequiresBatteryNotLow(true).build())
    }
    fun cancel(context: Context) { (context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler).cancel(JOB_ID) }
  }
}
