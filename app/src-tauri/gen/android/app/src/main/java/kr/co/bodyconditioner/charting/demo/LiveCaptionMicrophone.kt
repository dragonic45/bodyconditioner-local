package kr.co.bodyconditioner.charting.demo

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean

internal class LiveCaptionMicrophone(private val foreground: () -> Boolean) {
  private val monitor = Handler(Looper.getMainLooper())
  private val lock = Any()
  private var capture: Capture? = null
  private var failed = false

  private class Capture(val id: String, val recorder: AudioRecord) {
    val running = AtomicBoolean(true)
    @Volatile var lastReply = SystemClock.elapsedRealtime()
  }

  fun active(): Boolean = synchronized(lock) { capture != null }

  fun status(): JSONObject = synchronized(lock) {
    JSONObject().put("capturing", capture?.running?.get() == true).put("closing", capture?.running?.get() == false)
      .put("interrupted", failed)
  }

  @SuppressLint("MissingPermission") // The Tauri permission callback and foreground check precede this call.
  fun start(id: String, allowed: () -> Boolean = { true }, exchange: (JSONObject) -> JSONObject) {
    val sampleRate = 16000
    val inputSize = AudioRecord.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    require(inputSize > 0 && foreground() && allowed()) { "LIVE_CAPTION_MICROPHONE_UNAVAILABLE" }
    val selected = synchronized(lock) {
      check(capture == null) { "LIVE_CAPTION_DEVICE_BUSY" }
      val recorder = AudioRecord.Builder().setAudioSource(MediaRecorder.AudioSource.MIC)
        .setAudioFormat(AudioFormat.Builder().setSampleRate(sampleRate).setChannelMask(AudioFormat.CHANNEL_IN_MONO)
          .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
        .setBufferSizeInBytes(maxOf(16000, inputSize)).build()
      try {
        check(recorder.state == AudioRecord.STATE_INITIALIZED) { "LIVE_CAPTION_MICROPHONE_UNAVAILABLE" }
        recorder.startRecording()
        check(recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) { "LIVE_CAPTION_MICROPHONE_UNAVAILABLE" }
      } catch (error: Exception) {
        recorder.release()
        throw error
      }
      failed = false
      Capture(id, recorder).also { capture = it }
    }
    val watchdog = object : Runnable {
      override fun run() {
        if (!selected.running.get()) return
        if (!foreground() || !allowed() || SystemClock.elapsedRealtime() - selected.lastReply >= 6000) {
          synchronized(lock) { failed = true }
          stop(selected)
        } else monitor.postDelayed(this, 400)
      }
    }
    monitor.post(watchdog)
    Thread({
      var sequence = 0
      try {
        val raw = ShortArray(4000)
        val pcm = ByteBuffer.allocate(raw.size * 2).order(ByteOrder.LITTLE_ENDIAN)
        while (selected.running.get() && foreground() && allowed()) {
          val count = selected.recorder.read(raw, 0, raw.size, AudioRecord.READ_BLOCKING)
          if (!selected.running.get() || !allowed()) break
          check(count > 0) { "LIVE_CAPTION_MICROPHONE_UNAVAILABLE" }
          pcm.clear()
          for (index in 0 until count) pcm.putShort(raw[index])
          val data = Base64.encodeToString(pcm.array(), 0, count * 2, Base64.NO_WRAP)
          val reply = exchange(JSONObject().put("action", "frame").put("id", id).put("sequence", ++sequence).put("pcm", data))
          if (reply.optString("phase") != "recording") break
          check(reply.optInt("sequence") == sequence) { "LIVE_CAPTION_SEQUENCE" }
          selected.lastReply = SystemClock.elapsedRealtime()
        }
      } catch (_: Exception) {
        if (selected.running.get()) synchronized(lock) { failed = true }
      } finally {
        stop(selected)
        monitor.removeCallbacks(watchdog)
        runCatching { selected.recorder.release() }
        runCatching { exchange(JSONObject().put("action", "release").put("id", selected.id)) }
        synchronized(lock) { if (capture === selected) capture = null }
      }
    }, "live-chart-microphone").apply { isDaemon = true; start() }
  }

  fun stop() { synchronized(lock) { capture }?.let(::stop) }

  private fun stop(selected: Capture) {
    if (selected.running.getAndSet(false)) runCatching { selected.recorder.stop() }
  }
}
