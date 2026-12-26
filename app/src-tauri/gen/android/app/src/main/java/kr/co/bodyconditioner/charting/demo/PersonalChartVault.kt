package kr.co.bodyconditioner.charting.demo

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.system.Os
import android.system.OsConstants
import org.json.JSONArray
import org.json.JSONObject
import java.io.DataInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.security.KeyStore
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Device-local personal chart copies. Only the native caller supplies the verified owner and auth fence. */
internal class PersonalChartVault internal constructor(
  private val root: () -> File,
  private val keyFor: (String, Boolean) -> SecretKey,
  private val replace: (File, File) -> Unit,
  private val syncDirectory: (File) -> Unit,
  private val now: () -> Long = System::currentTimeMillis,
) {
  constructor(context: Context) : this(
    { File(context.noBackupFilesDir, NAMESPACE) }, ::androidKey,
    { source, target -> Os.rename(source.path, target.path) }, ::androidSyncDirectory,
  )

  class Failure(val code: String) : Exception(code)

  fun exchange(ownerKey: String, storeMode: Boolean, input: JSONObject, validate: () -> Unit): JSONObject {
    validate()
    requireValid(OWNER.matches(ownerKey))
    val action = input.opt("action")
    val id = when (action) {
      "list" -> { requireValid(input.length() == 1); null }
      "read" -> { requireValid(input.length() == 2); chartId(input) }
      "save" -> { requireValid(input.length() == CONTENT_FIELDS.size + 2); chartId(input) }
      else -> throw Failure(INVALID)
    }
    if (action == "save" && storeMode) throw Failure(READ_ONLY)
    val content = if (action == "save") chartContent(input) else null
    val expected = if (action == "save") revision(input, "expectedRevision", 0) else 0L
    val tag = ownerTag(ownerKey)

    return synchronized(processLock) {
      val dir = storage {
        root().also {
          if (!it.isDirectory && it.mkdirs()) syncDirectory(checkNotNull(it.parentFile))
          check(it.isDirectory)
        }
      }
      // The monitor prevents overlapping Java locks. The file lock fences separate app processes.
      val handle = storage { RandomAccessFile(File(dir, "vault.lock"), "rw") }
      try {
        val lock = storage { handle.channel.lock() }
        try {
          val target = File(dir, "$tag.enc")
          val saved = storage { readEntries(dir, target, tag) }
          val result = when (action) {
            "list" -> list(saved)
            "read" -> chartResult(saved[id] ?: throw Failure(MISSING))
            else -> save(saved, checkNotNull(id), expected, checkNotNull(content), dir, target, tag, validate)
          }
          validate()
          result
        } finally {
          storage { lock.release() }
        }
      } finally {
        storage { handle.close() }
      }
    }
  }

  private fun save(
    saved: LinkedHashMap<String, JSONObject>, id: String, expected: Long, content: JSONObject,
    dir: File, target: File, tag: String, validate: () -> Unit,
  ): JSONObject {
    val previous = saved[id]
    val current = previous?.getLong("revision") ?: 0L
    if (expected != current) {
      if (previous != null && expected == current - 1 && CONTENT_FIELDS.all { sameJson(previous.opt(it), content.opt(it)) }) {
        validate()
        // A previous attempt may have committed the rename and failed before confirming durability.
        storage { syncDirectory(dir) }
        return chartResult(previous)
      }
      throw Failure(CONFLICT)
    }
    if (current == MAX_REVISION || (previous == null && saved.size >= MAX_CHARTS)) throw Failure(LIMIT)

    val timestamp = storage { isoTime(now()) }
    val chart = content.put("revision", current + 1).put("updatedAt", timestamp)
    val newFile = saved.isEmpty()
    saved[id] = chart
    val plaintext = encode(JSONObject().put("charts", JSONArray(saved.values)).toString())
    try {
      if (plaintext.size > MAX_BYTES) throw Failure(LIMIT)
      // Check authority before creating a new key or starting a staged write.
      validate()
      val encrypted = storage { encrypt(tag, plaintext, newFile) }
      writeEntries(dir, target, encrypted, validate)
    } finally {
      plaintext.fill(0)
    }
    return chartResult(chart)
  }

  private fun readEntries(dir: File, target: File, tag: String): LinkedHashMap<String, JSONObject> {
    val entries = linkedMapOf<String, JSONObject>()
    if (!checkNotNull(dir.list()).contains(target.name)) return entries
    val bytes = target.inputStream().use { input ->
      val length = input.channel.size()
      check(length in (HEADER + TAG_BYTES + 1).toLong()..(HEADER + TAG_BYTES + MAX_BYTES).toLong())
      ByteArray(length.toInt()).also {
        DataInputStream(input).readFully(it)
        check(input.read() == -1)
      }
    }
    check(bytes[0] == VERSION)
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, keyFor(tag, false), GCMParameterSpec(128, bytes, 1, IV_BYTES))
    cipher.updateAAD(aad(tag))
    val plain = cipher.doFinal(bytes, HEADER, bytes.size - HEADER)
    try {
      val envelope = JSONObject(Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(plain)).toString())
      val charts = envelope.getJSONArray("charts")
      check(envelope.length() == 1 && charts.length() in 1..MAX_CHARTS)
      for (index in 0 until charts.length()) {
        val chart = charts.getJSONObject(index)
        val id = chartId(chart)
        check(chart.length() == CONTENT_FIELDS.size + 2 && !entries.containsKey(id))
        val updatedAt = chart.opt("updatedAt") as? String ?: error(STORAGE)
        check(UTC_TIME.matches(updatedAt) && validDate(updatedAt.substring(0, 10)))
        entries[id] = chartContent(chart).put("revision", revision(chart, "revision", 1)).put("updatedAt", updatedAt)
      }
      return entries
    } finally {
      plain.fill(0)
    }
  }

  private fun encrypt(tag: String, plaintext: ByteArray, createKey: Boolean): ByteArray {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, keyFor(tag, createKey))
    cipher.updateAAD(aad(tag))
    val nonce = cipher.iv
    check(nonce.size == IV_BYTES)
    return byteArrayOf(VERSION) + nonce + cipher.doFinal(plaintext)
  }

  private fun writeEntries(dir: File, target: File, bytes: ByteArray, validate: () -> Unit) {
    // A process interruption can leave one encrypted staging file per owner. The next save overwrites it.
    val staged = File(dir, target.name + ".pending")
    try {
      storage {
        FileOutputStream(staged).use { output ->
          output.write(bytes)
          output.fd.sync()
        }
      }
      // Validate at the point where the snapshot becomes visible to subsequent requests.
      validate()
      storage {
        replace(staged, target)
        syncDirectory(dir)
      }
    } finally {
      runCatching { staged.delete() }
    }
  }

  companion object {
    private const val NAMESPACE = "personal-charts-v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val VERSION: Byte = 1
    private const val IV_BYTES = 12
    private const val TAG_BYTES = 16
    private const val HEADER = IV_BYTES + 1
    private const val MAX_BYTES = 1_572_864
    private const val MAX_CHARTS = 200
    private const val MAX_REVISION = 9_007_199_254_740_991L
    private const val MAX_DRAWING_TEXT = 20_000
    private const val INVALID = "PERSONAL_INVALID"
    private const val STORAGE = "PERSONAL_STORAGE"
    private const val CONFLICT = "PERSONAL_CONFLICT"
    private const val LIMIT = "PERSONAL_LIMIT"
    private const val READ_ONLY = "PERSONAL_READ_ONLY"
    private const val MISSING = "PERSONAL_MISSING"
    private val processLock = Any()
    private val OWNER = Regex("[0-9a-f]{64}")
    private val UUID_V4 = Regex("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", RegexOption.IGNORE_CASE)
    private val DATE = Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}")
    private val UTC_TIME = Regex("[0-9]{4}-[0-9]{2}-[0-9]{2}T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]\\.[0-9]{3}Z")
    private val VIEW = Regex("[a-zA-Z0-9_-]{1,80}")
    private val COLORS = setOf("ink", "blue", "red")
    private val TOOLS = setOf("brush", "line", "point", "text")
    private val CONTENT_FIELDS = listOf("id", "title", "date", "blocks", "annotationsByView", "pendingDrawingText")
    private val DRAWING_FIELDS = listOf("symptom", "severity", "color", "label", "size", "text")

    private fun requireValid(condition: Boolean) { if (!condition) throw Failure(INVALID) }

    private inline fun <T> storage(work: () -> T): T = try {
      work()
    } catch (_: Exception) {
      throw Failure(STORAGE)
    }

    private fun ownerTag(owner: String): String = MessageDigest.getInstance("SHA-256")
      .digest("$NAMESPACE:$owner".toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(Locale.ROOT, it) }

    private fun aad(tag: String) = "$NAMESPACE:$tag".toByteArray(Charsets.UTF_8)

    private fun androidKey(tag: String, create: Boolean): SecretKey {
      val alias = "$NAMESPACE.$tag"
      val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      val existing = store.getKey(alias, null)
      if (existing != null) return existing as SecretKey
      check(create)
      return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
        init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setRandomizedEncryptionRequired(true).setKeySize(256).build())
      }.generateKey()
    }

    private fun androidSyncDirectory(dir: File) {
      val descriptor = Os.open(dir.path, OsConstants.O_RDONLY, 0)
      try { Os.fsync(descriptor) } finally { Os.close(descriptor) }
    }

    private fun isoTime(millis: Long): String = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT)
      .apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date(millis))
      .also { check(UTC_TIME.matches(it) && validDate(it.substring(0, 10))) }

    private fun validDate(date: String): Boolean {
      if (!DATE.matches(date)) return false
      val year = date.substring(0, 4).toInt()
      val maxDay = when (date.substring(5, 7).toInt()) {
        1, 3, 5, 7, 8, 10, 12 -> 31
        4, 6, 9, 11 -> 30
        2 -> if (year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)) 29 else 28
        else -> return false
      }
      return date.substring(8).toInt() in 1..maxDay
    }

    private fun chartId(row: JSONObject): String = string(row, "id").also { requireValid(UUID_V4.matches(it)) }.lowercase(Locale.ROOT)

    private fun revision(row: JSONObject, name: String, minimum: Long): Long {
      val value = when (val raw = row.opt(name)) {
        is Int -> raw.toLong()
        is Long -> raw
        else -> throw Failure(INVALID)
      }
      requireValid(value in minimum..MAX_REVISION)
      return value
    }

    private fun string(row: JSONObject, name: String): String = row.opt(name) as? String ?: throw Failure(INVALID)

    private fun finite(value: Any?): Double {
      val number = (value as? Number)?.toDouble() ?: throw Failure(INVALID)
      requireValid(number.isFinite())
      return number
    }

    private fun chartContent(row: JSONObject): JSONObject {
      val title = string(row, "title")
      val date = string(row, "date")
      val pending = string(row, "pendingDrawingText")
      requireValid(title.codePointCount(0, title.length) <= 80 && title.none { Character.isISOControl(it) } && validDate(date))
      if (pending.length > MAX_DRAWING_TEXT) throw Failure(LIMIT)
      return JSONObject().put("id", chartId(row)).put("title", title).put("date", date)
        .put("blocks", blocks(row.optJSONArray("blocks") ?: throw Failure(INVALID)))
        .put("annotationsByView", drawings(row.optJSONObject("annotationsByView") ?: throw Failure(INVALID)))
        .put("pendingDrawingText", pending)
    }

    private fun blocks(input: JSONArray): JSONArray {
      requireValid(input.length() > 0)
      if (input.length() > 3000) throw Failure(LIMIT)
      val ids = hashSetOf<String>()
      var textLength = 0L
      return JSONArray().apply {
        for (index in 0 until input.length()) {
          val block = input.optJSONObject(index) ?: throw Failure(INVALID)
          val id = string(block, "id")
          val text = string(block, "text")
          val color = string(block, "color")
          val bold = block.opt("bold") as? Boolean ?: throw Failure(INVALID)
          val size = finite(block.opt("size"))
          requireValid(id.isNotEmpty() && id.length <= 128 && ids.add(id) && color in COLORS && size in 12.0..32.0)
          textLength += text.length
          if (textLength > 200_000) throw Failure(LIMIT)
          val value = JSONObject().put("id", id).put("text", text).put("bold", bold).put("color", color).put("size", size)
          if (block.opt("kind") == "paragraph") value.put("kind", "paragraph")
          put(value)
        }
      }
    }

    private fun drawings(input: JSONObject): JSONObject {
      if (input.length() > 80) throw Failure(LIMIT)
      var markCount = 0L
      var pointCount = 0L
      var textLength = 0L
      return JSONObject().apply {
        for (view in input.keys().asSequence().sorted()) {
          requireValid(VIEW.matches(view))
          val marks = input.optJSONArray(view) ?: throw Failure(INVALID)
          markCount += marks.length()
          if (markCount > 3000) throw Failure(LIMIT)
          val normalized = JSONArray()
          for (index in 0 until marks.length()) {
            val mark = marks.optJSONObject(index) ?: throw Failure(INVALID)
            val id = string(mark, "id")
            val tool = string(mark, "tool")
            val points = mark.optJSONArray("points") ?: throw Failure(INVALID)
            requireValid(id.length in 1..160 && id.trim() == id && tool in TOOLS && points.length() > 0)
            pointCount += points.length()
            if (pointCount > 60_000) throw Failure(LIMIT)
            val value = JSONObject().put("id", id).put("tool", tool)
            for (field in DRAWING_FIELDS) {
              if (!mark.has(field)) continue
              val fieldValue = mark.opt(field)
              if (fieldValue is String) {
                textLength += fieldValue.length
                if (textLength > 200_000) throw Failure(LIMIT)
                value.put(field, fieldValue)
              } else value.put(field, finite(fieldValue))
            }
            val coordinates = JSONArray()
            for (offset in 0 until points.length()) {
              val point = points.optJSONObject(offset) ?: throw Failure(INVALID)
              coordinates.put(JSONObject().put("x", finite(point.opt("x"))).put("y", finite(point.opt("y"))))
            }
            normalized.put(value.put("points", coordinates))
          }
          put(view, normalized)
        }
      }
    }

    private fun encode(value: String): ByteArray = try {
      val buffer = Charsets.UTF_8.newEncoder().encode(CharBuffer.wrap(value))
      ByteArray(buffer.remaining()).also { buffer.get(it) }
    } catch (_: java.nio.charset.CharacterCodingException) {
      throw Failure(INVALID)
    }

    private fun list(saved: Map<String, JSONObject>): JSONObject = JSONObject().put("items", JSONArray().apply {
      val ordered = saved.values.sortedWith(compareByDescending<JSONObject> { it.getString("date") }
        .thenByDescending { it.getString("updatedAt") }.thenBy { it.getString("id") })
      for (chart in ordered) {
        put(JSONObject().put("id", chart.getString("id")).put("title", chart.getString("title"))
          .put("date", chart.getString("date")).put("revision", chart.getLong("revision"))
          .put("updatedAt", chart.getString("updatedAt")))
      }
    })

    private fun chartResult(chart: JSONObject) = JSONObject().put("chart", chart)

    private fun sameJson(left: Any?, right: Any?): Boolean = when (left) {
      is JSONObject -> right is JSONObject && left.length() == right.length() && left.keys().asSequence().all {
        right.has(it) && sameJson(left.opt(it), right.opt(it))
      }
      is JSONArray -> right is JSONArray && left.length() == right.length() &&
        (0 until left.length()).all { sameJson(left.opt(it), right.opt(it)) }
      is Number -> right is Number && left.toDouble() == right.toDouble()
      else -> left == right
    }
  }
}
