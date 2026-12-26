package kr.co.bodyconditioner.charting.demo

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner

class PairedSyncForegroundService : Service() {
  private val handler = Handler(Looper.getMainLooper())
  private var wakeLock: PowerManager.WakeLock? = null
  private var promoted = false
  private var lastStartId = 0
  private val startGenerations = mutableMapOf<Int, Long>()

  private val deadlineRunnable = Runnable {
    val snapshot = policy.snapshot(SystemClock.elapsedRealtime())
    applyPolicySnapshot(snapshot)
  }

  override fun onCreate() {
    super.onCreate()
    activeService = this
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    lastStartId = startId
    val startGeneration = intent?.getLongExtra(EXTRA_GENERATION, 0L) ?: 0L
    startGenerations[startId] = startGeneration
    try {
      promoteToForeground()
    } catch (_: Exception) {
      policy.hardTimeout(startGenerations[startId] ?: 0L, SystemClock.elapsedRealtime())
      stopSelfResult(startId)
      return START_NOT_STICKY
    }
    applyPolicySnapshot(policy.serviceStartDecision(startGeneration, SystemClock.elapsedRealtime()))
    runCatching {
      PairedSyncQueueCoordinator.get(this).requestDrain(
        PairedSyncQueueCoordinator.Trigger(PairedSyncQueueCoordinator.TriggerSource.FOREGROUND_SERVICE),
      )
    }
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    applyPolicySnapshot(policy.hardTimeout(startGenerations.remove(startId) ?: 0L, SystemClock.elapsedRealtime()))
    runCatching { PairedSyncQueueCoordinator.get(this).scheduleRetryJob() }
    stopSelf(startId)
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onDestroy() {
    if (activeService === this) {
      activeService = null
    }
    handler.removeCallbacks(deadlineRunnable)
    releaseWakeLock()
    super.onDestroy()
  }

  private fun promoteToForeground() {
    if (promoted) return
    createNotificationChannel()
    ServiceCompat.startForeground(
      this,
      NOTIFICATION_ID,
      buildNotification(),
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
      } else {
        0
      },
    )
    promoted = true
  }

  private fun applyPolicySnapshot(snapshot: PairedSyncForegroundPolicy.Snapshot) {
    handler.removeCallbacks(deadlineRunnable)
    if (!snapshot.hasActiveOperations) {
      stopIfIdle()
      return
    }

    val now = SystemClock.elapsedRealtime()
    val remainingMs = snapshot.remainingMs(now)
    if (remainingMs <= 0) {
      applyPolicySnapshot(policy.hardTimeout(snapshot.generation, now))
      return
    }

    acquireWakeLock(remainingMs)
    handler.postDelayed(deadlineRunnable, remainingMs)
  }

  private fun buildNotification(): Notification {
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
      ?.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    val pendingIntent = launchIntent?.let { intent ->
      PendingIntent.getActivity(
        this,
        0,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    }
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.stat_notify_sync)
      .setContentTitle(getString(R.string.app_name))
      .setContentText("PC 동기화를 마무리하는 중입니다.")
      .setOngoing(true)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setOnlyAlertOnce(true)
      .setContentIntent(pendingIntent)
      .build()
  }

  private fun createNotificationChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(NotificationManager::class.java)
    val channel = NotificationChannel(
      CHANNEL_ID,
      "PC 동기화",
      NotificationManager.IMPORTANCE_LOW,
    ).apply {
      description = "저장된 변경사항을 PC 허브로 전송하는 동안 표시됩니다."
      setShowBadge(false)
    }
    manager.createNotificationChannel(channel)
  }

  private fun acquireWakeLock(durationMs: Long) {
    val timeoutMs = durationMs.coerceAtMost(PairedSyncForegroundPolicy.MAX_DURATION_MS) + WAKE_LOCK_GRACE_MS
    val current = wakeLock
    if (current?.isHeld == true) {
      runCatching { current.acquire(timeoutMs) }
      return
    }
    val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
    wakeLock = powerManager.newWakeLock(
      PowerManager.PARTIAL_WAKE_LOCK,
      "$packageName:paired-sync",
    ).apply {
      setReferenceCounted(false)
      runCatching { acquire(timeoutMs) }
    }
  }

  private fun releaseWakeLock() {
    wakeLock?.let { lock ->
      if (lock.isHeld) {
        runCatching { lock.release() }
      }
    }
    wakeLock = null
  }

  private fun stopForegroundCompat() {
    if (!promoted) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
    promoted = false
  }

  private fun stopIfIdle() {
    releaseWakeLock()
    val startId = lastStartId
    if (startId == 0) return

    val stopped = stopSelfResult(startId)
    val latest = policy.snapshot(SystemClock.elapsedRealtime())
    when (PairedSyncForegroundPolicy.idleServiceAction(stopped, latest.hasActiveOperations)) {
      PairedSyncForegroundPolicy.IdleServiceAction.STOP_FOREGROUND -> {
        stopForegroundCompat()
      }
      PairedSyncForegroundPolicy.IdleServiceAction.KEEP_FOREGROUND_FOR_ACTIVE_WORK -> {
        applyPolicySnapshot(latest)
      }
      PairedSyncForegroundPolicy.IdleServiceAction.WAIT_FOR_NEWER_START -> Unit
    }
  }

  companion object {
    private const val CHANNEL_ID = "paired_sync_foreground"
    private const val NOTIFICATION_ID = 43182
    private const val EXTRA_GENERATION = "kr.co.bodyconditioner.charting.demo.PAIRED_SYNC_GENERATION"
    private const val WAKE_LOCK_GRACE_MS = 1_000L
    private val policy = PairedSyncForegroundPolicy()
    @Volatile private var activeService: PairedSyncForegroundService? = null

    internal fun begin(context: Context): PairedSyncForegroundPolicy.Token? {
      return try {
        if (!isForegroundLaunchEligible()) return null
        val appContext = context.applicationContext
        val token = policy.begin(SystemClock.elapsedRealtime())
        val intent = Intent(appContext, PairedSyncForegroundService::class.java)
          .putExtra(EXTRA_GENERATION, token.generation)
        try {
          ContextCompat.startForegroundService(appContext, intent)
          notifyActiveService()
          token
        } catch (_: Exception) {
          policy.finish(token, SystemClock.elapsedRealtime())
          notifyActiveService()
          null
        }
      } catch (_: Exception) {
        null
      }
    }

    @Suppress("UNUSED_PARAMETER")
    internal fun finish(context: Context, token: PairedSyncForegroundPolicy.Token?) {
      runCatching {
        policy.finish(token, SystemClock.elapsedRealtime())
        notifyActiveService()
      }
    }

    private fun isForegroundLaunchEligible(): Boolean {
      return ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
    }

    private fun notifyActiveService() {
      val service = activeService ?: return
      if (!service.promoted) return
      service.handler.post {
        if (activeService === service && service.promoted) {
          service.applyPolicySnapshot(policy.snapshot(SystemClock.elapsedRealtime()))
        }
      }
    }
  }
}
