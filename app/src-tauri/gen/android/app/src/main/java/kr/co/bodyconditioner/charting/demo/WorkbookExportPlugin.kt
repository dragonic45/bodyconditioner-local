package kr.co.bodyconditioner.charting.demo

import android.app.Activity
import android.content.Intent
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONArray
import java.io.OutputStream
import java.util.UUID

// Reuses the paired plugin's existing read-only authentication checker. It
// does not create, renew, expire or otherwise change an authentication session.
internal object WorkbookExportSessionGuard {
  private var owner: Activity? = null
  private var reader: (() -> String)? = null
  @Synchronized fun install(activity: Activity, snapshot: () -> String) { owner = activity; reader = snapshot }
  @Synchronized fun clear(activity: Activity) { if (owner === activity) { owner = null; reader = null } }
  fun snapshot(activity: Activity): String {
    val selected = synchronized(this) { require(owner === activity) { "WORKBOOK_SCOPE_CHANGED" }; reader ?: error("WORKBOOK_SCOPE_CHANGED") }
    return selected()
  }
}

internal object WorkbookExportPolicy {
  const val MAX_BYTES = 32 * 1024 * 1024
  const val MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  fun filename(value: String): Boolean = value.isNotBlank() && value.length <= 180 && value.endsWith(".xlsx") && !value.startsWith(".") && value == value.trim() &&
    value.none { it.code < 32 || it.code == 127 || it in "\\/:*?\"<>|" }
  fun bytes(values: JSONArray): ByteArray {
    require(values.length() in 22..MAX_BYTES) { "WORKBOOK_INPUT_INVALID" }
    val bytes = ByteArray(values.length()) { index -> val value = values.get(index); require(value is Int && value in 0..255) { "WORKBOOK_INPUT_INVALID" }; (value as Int).toByte() }
    require(bytes.take(4) == listOf(80.toByte(),75.toByte(),3.toByte(),4.toByte()) && bytes.slice(bytes.size-22 until bytes.size-18) == listOf(80.toByte(),75.toByte(),5.toByte(),6.toByte())) { "WORKBOOK_INPUT_INVALID" }
    return bytes
  }
  fun write(bytes: ByteArray, assertCurrent: () -> Unit = {}, open: () -> OutputStream?) {
    assertCurrent()
    val output = open() ?: error("WORKBOOK_SAVE_FAILED")
    output.use { assertCurrent(); it.write(bytes); it.flush() }
  }
}

@TauriPlugin
class WorkbookExportPlugin(private val activity: Activity) : Plugin(activity) {
  private data class Pending(val ticket: String, val bytes: ByteArray, val scope: String, val uri: android.net.Uri? = null)
  @Volatile private var pending: Pending? = null
  private var selecting = false
  @Command
  fun saveWorkbook(invoke: Invoke) {
    try {
      val args = invoke.getArgs()
      when (args.optString("action")) {
        "cancel" -> { if (pending?.ticket == args.optString("ticket")) pending = null; invoke.resolve(JSObject().put("status","cancelled")); return }
        "write" -> { writeSelected(invoke,args.getString("ticket")); return }
        "select" -> Unit
        else -> error("WORKBOOK_INPUT_INVALID")
      }
      if (selecting) { invoke.reject("WORKBOOK_BUSY","WORKBOOK_BUSY"); return }
      require(WorkbookExportPolicy.filename(args.getString("filename"))) { "WORKBOOK_INPUT_INVALID" }
      val bytes = WorkbookExportPolicy.bytes(args.getJSONArray("bytes"))
      pending = Pending(UUID.randomUUID().toString(),bytes,WorkbookExportSessionGuard.snapshot(activity))
      selecting = true
      val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply { addCategory(Intent.CATEGORY_OPENABLE); type = WorkbookExportPolicy.MIME; putExtra(Intent.EXTRA_LOCAL_ONLY,true); putExtra(Intent.EXTRA_TITLE,args.getString("filename")) }
      startActivityForResult(invoke,intent,"onWorkbookDestination")
    } catch (error: Exception) { selecting = false; pending = null; invoke.reject("WORKBOOK_SAVE_FAILED","WORKBOOK_SAVE_FAILED") }
  }
  @ActivityCallback
  fun onWorkbookDestination(invoke: Invoke, result: ActivityResult) {
    selecting = false
    if (result.resultCode != Activity.RESULT_OK) { pending = null; invoke.resolve(JSObject().put("status","cancelled")); return }
    val uri = result.data?.data
    if (uri == null) { pending = null; invoke.reject("WORKBOOK_SAVE_FAILED","WORKBOOK_SAVE_FAILED"); return }
    try {
      val selected = pending ?: error("WORKBOOK_SCOPE_CHANGED")
      require(WorkbookExportSessionGuard.snapshot(activity) == selected.scope) { "WORKBOOK_SCOPE_CHANGED" }
      pending = selected.copy(uri = uri)
      invoke.resolve(JSObject().put("status","selected").put("ticket",selected.ticket))
    } catch (error: Exception) { pending = null; invoke.reject("WORKBOOK_SCOPE_CHANGED","WORKBOOK_SCOPE_CHANGED") }
  }
  private fun writeSelected(invoke: Invoke, ticket: String) {
    val selected = pending ?: error("WORKBOOK_SCOPE_CHANGED")
    require(selected.ticket == ticket && selected.uri != null) { "WORKBOOK_SCOPE_CHANGED" }
    fun requireCurrent() {
      require(pending === selected && WorkbookExportSessionGuard.snapshot(activity) == selected.scope) { "WORKBOOK_SCOPE_CHANGED" }
    }
    requireCurrent()
    // SAF may create a document before its provider fails to write/close. Do
    // not report success or promise rollback on a third-party document provider.
    Thread {
      try {
        WorkbookExportPolicy.write(selected.bytes, ::requireCurrent) { activity.contentResolver.openOutputStream(selected.uri!!,"wt") }
        activity.runOnUiThread { if (pending === selected) pending = null; invoke.resolve(JSObject().put("status","saved")) }
      } catch (error: Exception) { activity.runOnUiThread { if (pending === selected) pending = null; invoke.reject("WORKBOOK_SAVE_PARTIAL_POSSIBLE","WORKBOOK_SAVE_PARTIAL_POSSIBLE") } }
    }.start()
  }
}
