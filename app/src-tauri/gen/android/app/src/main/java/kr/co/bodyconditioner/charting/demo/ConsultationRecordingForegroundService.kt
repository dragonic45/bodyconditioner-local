package kr.co.bodyconditioner.charting.demo

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class ConsultationRecordingForegroundService : Service() {
  private val captureExecutor = Executors.newSingleThreadExecutor { task ->
    Thread(task, "bc-consultation-capture").apply { isDaemon = true }
  }
  private val stopRequested = AtomicBoolean(false)
  private var audioRecord: AudioRecord? = null
  private var wakeLock: PowerManager.WakeLock? = null
  private var recordingId: String? = null
  private var stopReason: String = "explicit_stop"
  private var promoted = false
  private val stopCallbacks = CopyOnWriteArrayList<(Result<JSONObject>) -> Unit>()

  override fun onCreate() {
    super.onCreate()
    activeService = this
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    try {
      promoteToForeground()
    } catch (_: Exception) {
      completeStart(intent?.getStringExtra(EXTRA_REQUEST_ID), Result.failure(VoiceStorageException("VOICE_FOREGROUND_START_FAILED")))
      stopSelfResult(startId)
      return START_NOT_STICKY
    }
    when (intent?.action) {
      ACTION_START -> beginCapture(intent, startId)
      ACTION_STOP -> requestStop(intent.getStringExtra(EXTRA_REASON) ?: "explicit_stop")
      else -> requestStop("VOICE_SERVICE_INVALID_INTENT")
    }
    return START_NOT_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onDestroy() {
    if (activeService === this) activeService = null
    requestStop("VOICE_SERVICE_INTERRUPTED")
    runCatching { audioRecord?.release() }
    releaseWakeLock()
    captureExecutor.shutdownNow()
    super.onDestroy()
  }

  private fun beginCapture(intent: Intent, startId: Int) {
    val requestId = intent.getStringExtra(EXTRA_REQUEST_ID)
    val id = intent.getStringExtra(EXTRA_RECORDING_ID)
    if (requestId.isNullOrBlank() || id.isNullOrBlank()) {
      completeStart(requestId, Result.failure(VoiceStorageException("VOICE_RECORDING_NOT_FOUND")))
      stopSelfResult(startId)
      return
    }
    if (recordingId != null) {
      completeStart(requestId, Result.failure(VoiceStorageException("VOICE_RECORDING_ACTIVE")))
      return
    }
    recordingId = id
    stopRequested.set(false)
    captureExecutor.execute { captureLoop(id, requestId, startId) }
  }

  private fun captureLoop(id: String, requestId: String, startId: Int) {
    var store: ConsultationRecordingStore? = null
    var normalStop = false
    var terminalError: Exception? = null
    try {
      val activeStore = try {
        ConsultationRecordingStore.get(this)
      } catch (error: Exception) {
        throw VoiceStorageException("VOICE_STORAGE_UNAVAILABLE", error)
      }
      store = activeStore
      if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
        throw VoiceStorageException("MICROPHONE_PERMISSION_REQUIRED")
      }
      val selected = createAudioRecord()
      val recorder = selected.first
      val sampleRate = selected.second
      audioRecord = recorder
      activeStore.beginSegment(id, sampleRate)
      registerSilenceCallback(recorder, id, activeStore)
      acquireWakeLock()
      recorder.startRecording()
      if (recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
        throw VoiceStorageException("VOICE_CAPTURE_START_FAILED")
      }
      completeStart(requestId, Result.success(activeStore.status().getJSONObject("recording")))
      val bufferBytes = captureBufferBytes(sampleRate)
      val buffer = ByteArray(bufferBytes)
      while (!stopRequested.get()) {
        val count = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          recorder.read(buffer, 0, buffer.size, AudioRecord.READ_BLOCKING)
        } else {
          @Suppress("DEPRECATION")
          recorder.read(buffer, 0, buffer.size)
        }
        when {
          count > 0 -> activeStore.appendPcm(id, sampleRate, if (count == buffer.size) buffer else buffer.copyOf(count - (count % 2)))
          count == 0 -> Unit
          count == AudioRecord.ERROR_DEAD_OBJECT -> throw VoiceStorageException("VOICE_MICROPHONE_LOST")
          else -> throw VoiceStorageException("VOICE_CAPTURE_READ_FAILED")
        }
      }
      normalStop = true
    } catch (error: Exception) {
      terminalError = error
      completeStart(requestId, Result.failure(error))
      val code = (error as? VoiceStorageException)?.codeName ?: "VOICE_CAPTURE_FAILED"
      store?.let { activeStore -> runCatching { activeStore.markCaptureFailure(id, code) } }
    } finally {
      runCatching { audioRecord?.stop() }
      runCatching { audioRecord?.release() }
      audioRecord = null
      releaseWakeLock()
      val finalStore = store
      val stopped = if (normalStop && finalStore != null) runCatching {
        finalStore.stopRecording(id, "stopped", stopReason.takeUnless { it == "explicit_stop" })
          ?: throw VoiceStorageException("VOICE_RECORDING_NOT_ACTIVE")
      } else Result.failure(terminalError ?: VoiceStorageException("VOICE_CAPTURE_FAILED"))
      stopCallbacks.forEach { it(stopped) }
      stopCallbacks.clear()
      recordingId = null
      stopForegroundCompat()
      stopSelfResult(startId)
    }
  }

  private fun createAudioRecord(): Pair<AudioRecord, Int> {
    ConsultationRecordingPolicy.supportedSampleRates.forEach { rate ->
      val minimum = AudioRecord.getMinBufferSize(
        rate,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT,
      )
      if (minimum <= 0) return@forEach
      val recorder = try {
        AudioRecord.Builder()
          .setAudioSource(MediaRecorder.AudioSource.MIC)
          .setAudioFormat(
            AudioFormat.Builder()
              .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
              .setSampleRate(rate)
              .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
              .build(),
          )
          .setBufferSizeInBytes(maxOf(minimum * 2, captureBufferBytes(rate)))
          .build()
      } catch (_: Exception) {
        null
      }
      if (recorder?.state == AudioRecord.STATE_INITIALIZED) return recorder to rate
      runCatching { recorder?.release() }
    }
    throw VoiceStorageException("VOICE_AUDIO_FORMAT_UNAVAILABLE")
  }

  private fun registerSilenceCallback(
    recorder: AudioRecord,
    id: String,
    store: ConsultationRecordingStore,
  ) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    recorder.registerAudioRecordingCallback(
      mainExecutor,
      object : AudioManager.AudioRecordingCallback() {
        override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>) {
          val own = configs.firstOrNull { it.clientAudioSessionId == recorder.audioSessionId }
          store.setInputSilenced(id, own?.isClientSilenced == true)
        }
      },
    )
  }

  private fun requestStop(reason: String) {
    stopReason = reason
    stopRequested.set(true)
  }

  private fun promoteToForeground() {
    if (promoted) return
    createNotificationChannel()
    ServiceCompat.startForeground(
      this,
      NOTIFICATION_ID,
      buildNotification(),
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0,
    )
    promoted = true
  }

  private fun buildNotification(): Notification {
    val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
    val openPendingIntent = launchIntent?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
    val stopIntent = Intent(this, ConsultationRecordingForegroundService::class.java)
      .setAction(ACTION_STOP)
      .putExtra(EXTRA_REASON, "notification_stop")
    val stopPendingIntent = PendingIntent.getService(
      this,
      1,
      stopIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setContentTitle(getString(R.string.app_name))
      .setContentText("상담 녹음 중 · 화면이 꺼져도 계속됩니다.")
      .setOngoing(true)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setOnlyAlertOnce(true)
      .setContentIntent(openPendingIntent)
      .addAction(0, "녹음 중지", stopPendingIntent)
      .build()
  }

  private fun createNotificationChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    getSystemService(NotificationManager::class.java).createNotificationChannel(
      NotificationChannel(CHANNEL_ID, "상담 녹음", NotificationManager.IMPORTANCE_LOW).apply {
        description = "사용자가 시작한 상담 녹음이 진행되는 동안 표시됩니다."
        setShowBadge(false)
      },
    )
  }

  private fun acquireWakeLock() {
    if (wakeLock?.isHeld == true) return
    val manager = getSystemService(Context.POWER_SERVICE) as PowerManager
    wakeLock = manager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:consultation-recording").apply {
      setReferenceCounted(false)
      acquire()
    }
  }

  private fun releaseWakeLock() {
    wakeLock?.let { if (it.isHeld) runCatching { it.release() } }
    wakeLock = null
  }

  private fun stopForegroundCompat() {
    if (!promoted) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE)
    else @Suppress("DEPRECATION") stopForeground(true)
    promoted = false
  }

  companion object {
    private const val CHANNEL_ID = "consultation_recording"
    private const val NOTIFICATION_ID = 43185
    private const val ACTION_START = "kr.co.bodyconditioner.charting.demo.voice.START"
    private const val ACTION_STOP = "kr.co.bodyconditioner.charting.demo.voice.STOP"
    private const val EXTRA_RECORDING_ID = "recordingId"
    private const val EXTRA_REQUEST_ID = "requestId"
    private const val EXTRA_REASON = "reason"
    private val callbacks = ConcurrentHashMap<String, (Result<JSONObject>) -> Unit>()
    @Volatile private var activeService: ConsultationRecordingForegroundService? = null

    internal fun start(
      context: Context,
      recordingId: String,
      callback: (Result<JSONObject>) -> Unit,
    ) {
      if (!ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
        callback(Result.failure(VoiceStorageException("VOICE_FOREGROUND_REQUIRED")))
        return
      }
      val requestId = UUID.randomUUID().toString()
      callbacks[requestId] = callback
      val intent = Intent(context, ConsultationRecordingForegroundService::class.java)
        .setAction(ACTION_START)
        .putExtra(EXTRA_RECORDING_ID, recordingId)
        .putExtra(EXTRA_REQUEST_ID, requestId)
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (error: Exception) {
        callbacks.remove(requestId)
        callback(Result.failure(VoiceStorageException("VOICE_FOREGROUND_START_FAILED", error)))
      }
    }

    internal fun stop(context: Context, reason: String) {
      activeService?.requestStop(reason) ?: runCatching {
        context.startService(
          Intent(context, ConsultationRecordingForegroundService::class.java)
            .setAction(ACTION_STOP)
            .putExtra(EXTRA_REASON, reason),
        )
      }
    }

    internal fun stop(
      _context: Context,
      recordingId: String,
      callback: (Result<JSONObject>) -> Unit,
    ) {
      val service = activeService
      if (service == null || service.recordingId != recordingId) {
        callback(Result.failure(VoiceStorageException("VOICE_RECORDING_NOT_ACTIVE")))
        return
      }
      service.stopCallbacks += callback
      service.requestStop("explicit_stop")
    }

    internal fun isRecording(): Boolean = activeService?.recordingId != null

    private fun completeStart(requestId: String?, result: Result<JSONObject>) {
      if (requestId != null) callbacks.remove(requestId)?.invoke(result)
    }

    private fun captureBufferBytes(sampleRate: Int): Int {
      val twentiethSecond = (sampleRate * 2 / 20).coerceAtLeast(2)
      return twentiethSecond + (twentiethSecond % 2)
    }
  }
}
