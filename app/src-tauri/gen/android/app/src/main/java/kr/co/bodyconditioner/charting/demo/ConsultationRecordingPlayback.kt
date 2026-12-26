package kr.co.bodyconditioner.charting.demo

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

internal object ConsultationRecordingPlayback {
  private val executor = Executors.newSingleThreadExecutor { task ->
    Thread(task, "bc-consultation-playback").apply { isDaemon = true }
  }
  private val stopRequested = AtomicBoolean(false)
  @Volatile private var activeTrack: AudioTrack? = null
  @Volatile private var activeSegmentId: String? = null

  fun play(
    context: Context,
    segmentId: String,
    identity: ConsultationRecordingStore.Identity,
    callback: (Result<JSONObject>) -> Unit,
  ) {
    if (activeSegmentId != null) {
      callback(Result.failure(VoiceStorageException("VOICE_PLAYBACK_ACTIVE")))
      return
    }
    val store = ConsultationRecordingStore.get(context)
    val segment = try {
      store.publicSegmentById(segmentId, identity)
    } catch (error: Exception) {
      callback(Result.failure(error))
      return
    }
    val sampleRate = segment.getInt("sampleRate")
    val minimum = AudioTrack.getMinBufferSize(
      sampleRate,
      AudioFormat.CHANNEL_OUT_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
    )
    if (minimum <= 0) {
      callback(Result.failure(VoiceStorageException("VOICE_PLAYBACK_UNAVAILABLE")))
      return
    }
    stopRequested.set(false)
    activeSegmentId = segmentId
    executor.execute {
      var track: AudioTrack? = null
      try {
        track = AudioTrack(
          AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build(),
          AudioFormat.Builder().setSampleRate(sampleRate).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build(),
          maxOf(minimum, ConsultationRecordingPolicy.MAX_CHUNK_BYTES),
          AudioTrack.MODE_STREAM,
          AudioManager.AUDIO_SESSION_ID_GENERATE,
        )
        if (track.state != AudioTrack.STATE_INITIALIZED) throw VoiceStorageException("VOICE_PLAYBACK_UNAVAILABLE")
        activeTrack = track
        track.play()
        callback(Result.success(JSONObject().put("segmentId", segmentId).put("playing", true)))
        var offset = 0L
        val total = segment.getLong("byteLength")
        while (!stopRequested.get() && offset < total) {
          val bytes = store.readChunk(segmentId, offset, minOf(64 * 1024L, total - offset).toInt())
          var written = 0
          while (!stopRequested.get() && written < bytes.size) {
            val count = track.write(bytes, written, bytes.size - written, AudioTrack.WRITE_BLOCKING)
            if (count <= 0) throw VoiceStorageException("VOICE_PLAYBACK_FAILED")
            written += count
          }
          offset += bytes.size
        }
      } catch (error: Exception) {
        if (activeTrack == null) callback(Result.failure(error))
      } finally {
        runCatching { track?.stop() }
        runCatching { track?.release() }
        activeTrack = null
        activeSegmentId = null
        stopRequested.set(false)
      }
    }
  }

  fun stop(): JSONObject {
    val id = activeSegmentId
    stopRequested.set(true)
    runCatching { activeTrack?.pause() }
    return JSONObject().put("segmentId", id ?: JSONObject.NULL).put("playing", false)
  }
}
