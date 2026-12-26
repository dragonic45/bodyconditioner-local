package kr.co.bodyconditioner.charting.demo

import android.util.AtomicFile
import java.io.File
import java.io.ByteArrayOutputStream

internal class AndroidTrialInstallJournalAndroid(private val target: File) : AndroidTrialInstallJournal.BlobIo {
  private val file by lazy { AtomicFile(target) }
  override fun read(): ByteArray? {
    if (!target.exists() && !File(target.path + ".bak").exists()) return null
    return file.openRead().use { stream ->
      val output = ByteArrayOutputStream()
      val buffer = ByteArray(8192)
      while (true) {
        val count = stream.read(buffer)
        if (count < 0) break
        require(output.size() + count <= 1024 * 1024) { "ANDROID_INSTALL_RECORD_INVALID" }
        output.write(buffer, 0, count)
      }
      output.toByteArray()
    }
  }
  override fun write(bytes: ByteArray) {
    val parent = requireNotNull(target.parentFile)
    require(parent.isDirectory || parent.mkdirs()) { "ANDROID_INSTALL_RECORD_UNAVAILABLE" }
    val stream = file.startWrite()
    try { stream.write(bytes); file.finishWrite(stream) }
    catch (error: Exception) { file.failWrite(stream); throw error }
  }
}
