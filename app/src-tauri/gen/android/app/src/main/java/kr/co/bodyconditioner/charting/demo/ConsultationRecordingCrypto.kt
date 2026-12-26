package kr.co.bodyconditioner.charting.demo

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.system.Os
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.security.KeyStore
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class ConsultationRecordingCrypto(
  private val keyProvider: () -> SecretKey = { ensureAndroidKey() },
) {
  data class Frame(
    val blockIndex: Int,
    val startSample: Long,
    val plaintext: ByteArray,
  )

  data class ScanResult(
    val frames: List<Frame>,
    val validBytes: Long,
    val truncatedTail: Boolean,
  )

  fun appendFrame(
    file: File,
    recordingId: String,
    segmentId: String,
    blockIndex: Int,
    startSample: Long,
    plaintext: ByteArray,
  ) {
    require(blockIndex >= 0 && startSample >= 0 && plaintext.isNotEmpty()) { "VOICE_STORAGE_INVALID" }
    require(plaintext.size <= MAX_PLAINTEXT_BLOCK_BYTES) { "VOICE_STORAGE_INVALID" }
    file.parentFile?.mkdirs()
    val encrypted = encrypt(
      plaintext,
      aad(recordingId, segmentId, blockIndex, startSample, plaintext.size),
    )
    FileOutputStream(file, true).use { stream ->
      DataOutputStream(stream).use { output ->
        output.writeInt(FRAME_MAGIC)
        output.writeInt(blockIndex)
        output.writeLong(startSample)
        output.writeInt(plaintext.size)
        output.write(encrypted.iv)
        output.writeInt(encrypted.ciphertext.size)
        output.write(encrypted.ciphertext)
        output.flush()
        stream.fd.sync()
      }
    }
  }

  fun scan(
    file: File,
    recordingId: String,
    segmentId: String,
    repairIncompleteTail: Boolean,
  ): ScanResult {
    if (!file.exists()) return ScanResult(emptyList(), 0L, false)
    val frames = mutableListOf<Frame>()
    var validEnd = 0L
    var incompleteTail = false
    RandomAccessFile(file, if (repairIncompleteTail) "rw" else "r").use { input ->
      while (input.filePointer < input.length()) {
        val frameStart = input.filePointer
        if (input.length() - frameStart < FIXED_FRAME_HEADER_BYTES) {
          incompleteTail = true
          break
        }
        if (input.readInt() != FRAME_MAGIC) throw VoiceStorageException("VOICE_STORAGE_AUTH_FAILED")
        val blockIndex = input.readInt()
        val startSample = input.readLong()
        val plainLength = input.readInt()
        val iv = ByteArray(IV_BYTES)
        input.readFully(iv)
        val cipherLength = input.readInt()
        if (blockIndex != frames.size || startSample < 0 || plainLength !in 1..MAX_PLAINTEXT_BLOCK_BYTES ||
          cipherLength != plainLength + TAG_BYTES
        ) {
          throw VoiceStorageException("VOICE_STORAGE_AUTH_FAILED")
        }
        if (input.length() - input.filePointer < cipherLength) {
          incompleteTail = true
          break
        }
        val ciphertext = ByteArray(cipherLength)
        input.readFully(ciphertext)
        val plaintext = try {
          val cipher = Cipher.getInstance(TRANSFORMATION)
          cipher.init(Cipher.DECRYPT_MODE, keyProvider(), GCMParameterSpec(TAG_BITS, iv))
          cipher.updateAAD(aad(recordingId, segmentId, blockIndex, startSample, plainLength))
          cipher.doFinal(ciphertext)
        } catch (_: AEADBadTagException) {
          throw VoiceStorageException("VOICE_STORAGE_AUTH_FAILED")
        }
        frames += Frame(blockIndex, startSample, plaintext)
        validEnd = input.filePointer
      }
      if (repairIncompleteTail && incompleteTail) {
        input.setLength(validEnd)
        input.fd.sync()
      }
    }
    return ScanResult(frames, validEnd, incompleteTail)
  }

  fun writeEncryptedJsonAtomic(target: File, aadLabel: String, plaintext: ByteArray) {
    target.parentFile?.mkdirs()
    val encrypted = encrypt(plaintext, aadLabel.toByteArray(Charsets.UTF_8))
    val temp = File(target.parentFile, "${target.name}.tmp")
    FileOutputStream(temp, false).use { stream ->
      DataOutputStream(stream).use { output ->
        output.writeInt(MANIFEST_MAGIC)
        output.write(encrypted.iv)
        output.writeInt(encrypted.ciphertext.size)
        output.write(encrypted.ciphertext)
        output.flush()
        stream.fd.sync()
      }
    }
    try {
      Os.rename(temp.absolutePath, target.absolutePath)
    } catch (error: Exception) {
      temp.delete()
      throw VoiceStorageException("VOICE_STORAGE_FAILED", error)
    }
  }

  fun readEncryptedJson(target: File, aadLabel: String): ByteArray? {
    if (!target.exists()) return null
    try {
      RandomAccessFile(target, "r").use { input ->
        if (input.length() < MANIFEST_FIXED_BYTES || input.readInt() != MANIFEST_MAGIC) {
          throw VoiceStorageException("VOICE_STORAGE_AUTH_FAILED")
        }
        val iv = ByteArray(IV_BYTES)
        input.readFully(iv)
        val cipherLength = input.readInt()
        if (cipherLength < TAG_BYTES || cipherLength > MAX_MANIFEST_BYTES || input.length() - input.filePointer != cipherLength.toLong()) {
          throw VoiceStorageException("VOICE_STORAGE_AUTH_FAILED")
        }
        val ciphertext = ByteArray(cipherLength)
        input.readFully(ciphertext)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, keyProvider(), GCMParameterSpec(TAG_BITS, iv))
        cipher.updateAAD(aadLabel.toByteArray(Charsets.UTF_8))
        return cipher.doFinal(ciphertext)
      }
    } catch (error: VoiceStorageException) {
      throw error
    } catch (error: Exception) {
      throw VoiceStorageException("VOICE_STORAGE_AUTH_FAILED", error)
    }
  }

  private data class EncryptedValue(
    val iv: ByteArray,
    val ciphertext: ByteArray,
  )

  private fun encrypt(plaintext: ByteArray, aad: ByteArray): EncryptedValue {
    return try {
      val cipher = Cipher.getInstance(TRANSFORMATION)
      // Android Keystore keys with randomized encryption required reject a
      // caller-provided IV. The provider generates the nonce during init.
      cipher.init(Cipher.ENCRYPT_MODE, keyProvider())
      val iv = cipher.iv ?: throw VoiceStorageException("VOICE_STORAGE_FAILED")
      if (iv.size != IV_BYTES) throw VoiceStorageException("VOICE_STORAGE_FAILED")
      cipher.updateAAD(aad)
      EncryptedValue(iv.copyOf(), cipher.doFinal(plaintext))
    } catch (error: VoiceStorageException) {
      throw error
    } catch (error: Exception) {
      throw VoiceStorageException("VOICE_STORAGE_FAILED", error)
    }
  }

  companion object {
    const val KEY_ALIAS = "bc_consultation_recording_v1"
    const val MAX_PLAINTEXT_BLOCK_BYTES = 64 * 1024
    private const val IV_BYTES = 12
    private const val TAG_BITS = 128
    private const val TAG_BYTES = TAG_BITS / 8
    private const val FRAME_MAGIC = 0x42435631
    private const val MANIFEST_MAGIC = 0x42434d31
    private const val FIXED_FRAME_HEADER_BYTES = 4 + 4 + 8 + 4 + IV_BYTES + 4
    private const val MANIFEST_FIXED_BYTES = 4 + IV_BYTES + 4 + TAG_BYTES
    private const val MAX_MANIFEST_BYTES = 4 * 1024 * 1024
    private const val TRANSFORMATION = "AES/GCM/NoPadding"

    private fun ensureAndroidKey(): SecretKey {
      val keyStore = KeyStore.getInstance("AndroidKeyStore")
      keyStore.load(null)
      if (keyStore.containsAlias(KEY_ALIAS)) {
        return keyStore.getKey(KEY_ALIAS, null) as SecretKey
      }
      val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
      generator.init(
        KeyGenParameterSpec.Builder(
          KEY_ALIAS,
          KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setRandomizedEncryptionRequired(true)
          .setUserAuthenticationRequired(false)
          .build(),
      )
      return generator.generateKey()
    }

    fun sha256(bytes: ByteArray): String {
      val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
      return "sha256:" + Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
    }

    fun sha256(frames: Iterable<Frame>): String {
      val digest = MessageDigest.getInstance("SHA-256")
      frames.forEach { digest.update(it.plaintext) }
      return "sha256:" + Base64.getUrlEncoder().withoutPadding().encodeToString(digest.digest())
    }

    private fun aad(
      recordingId: String,
      segmentId: String,
      blockIndex: Int,
      startSample: Long,
      plainLength: Int,
    ): ByteArray {
      val stream = ByteArrayOutputStream()
      DataOutputStream(stream).use { output ->
        output.writeUTF("bc-voice-block-v1")
        output.writeUTF(recordingId)
        output.writeUTF(segmentId)
        output.writeInt(blockIndex)
        output.writeLong(startSample)
        output.writeInt(plainLength)
      }
      return stream.toByteArray()
    }
  }
}

internal class VoiceStorageException(
  val codeName: String,
  cause: Throwable? = null,
) : Exception(codeName, cause)
