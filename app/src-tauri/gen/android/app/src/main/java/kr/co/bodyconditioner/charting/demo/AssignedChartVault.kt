package kr.co.bodyconditioner.charting.demo

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** One encrypted file and one non-exportable key per approved PC, device, store and employee.
 * Neither a grant renewal nor a PIN re-entry changes the durable namespace. */
internal class AssignedChartVault private constructor(
  private val storage: (String) -> Blob,
  private val key: (String, Boolean) -> SecretKey,
  initialMemory: MutableMap<String, Pair<Long, String>>?,
) {
  constructor(storage: (String) -> Blob, key: (String, Boolean) -> SecretKey) :
    this(storage, key, null)

  // Only a foreground session owns this instance. No disk or Android Keystore
  // callback is installed, including for the selected-transfer journal.
  private val memoryOnly = initialMemory != null
  @Volatile private var activeMemory = initialMemory
  fun closeMemory() { activeMemory = null }

  constructor(context: Context) : this(
    { tag -> AndroidBlob(File(context.noBackupFilesDir, "assigned-charts-v1/$tag.enc")) },
    ::androidKey,
  )

  internal interface Blob {
    fun read(): ByteArray?
    fun write(bytes: ByteArray)
  }

  class Failure(val code: String) : Exception(code)

  internal data class Session(
    val realmId: String, val storeId: String, val staffId: String, val deviceId: String,
    val spki: String, val authority: String, val role: String, val grant: String,
    val generation: Long, val expiresAt: Long?,
  ) {
    override fun toString() = "AssignedChartSession"
    fun requireCurrent(now: Long) {
      if (role !in setOf("therapist", "director") || grant.isBlank() || spki.isBlank()
        || authority.isBlank() || expiresAt?.let { it <= now } == true
        || listOf(realmId, storeId, staffId, deviceId).any { it.isBlank() }) throw Failure(DENIED)
    }
    fun check(expected: JSONObject, now: Long) {
      requireCurrent(now)
      val ids = listOf(realmId, storeId, staffId, deviceId)
      if (expected.length() != names.size
        || names.indices.any { expected.opt(names[it]) != ids[it] }) throw Failure(DENIED)
    }
    fun tag(): String {
      val hash = MessageDigest.getInstance("SHA-256")
      for (item in listOf("assigned-v1", realmId, storeId, staffId, deviceId, spki, authority)) {
        val bytes = item.toByteArray(Charsets.UTF_8)
        hash.update(ByteBuffer.allocate(4).putInt(bytes.size).array())
        hash.update(bytes)
      }
      return hash.digest().joinToString("") { "%02x".format(it) }
    }
  }

  // Called inside the native auth fence. This lock also serializes two plugin
  // instances if Android replaces an activity while a request is finishing.
  fun exchange(input: JSONObject, session: Session, confirm: () -> Unit): JSONObject = synchronized(if (memoryOnly) this else lock) {
    val memory = activeMemory
    if (memoryOnly && memory == null) throw Failure(DENIED)
    val expected = input.optJSONObject("expected") ?: throw Failure(INVALID)
    val action = input.opt("action")
    val writing = action == "write"
    if ((!writing && action != "read") || input.length() != (if (writing) 4 else 2)) throw Failure(INVALID)
    fun verify() {
      confirm()
      if (memoryOnly && activeMemory == null) throw Failure(DENIED)
      session.check(expected, System.currentTimeMillis())
    }
    verify()
    val next = if (writing) {
      val value = input.opt("content") as? String ?: throw Failure(INVALID)
      if (value.length > MAX || value.toByteArray(Charsets.UTF_8).size > MAX ||
        !runCatching { JSONObject(value) }.isSuccess) throw Failure(INVALID)
      value
    } else null
    val tag = session.tag()
    val file = if (memory == null) storage(tag) else null
    val original = file?.read()
    val saved = memory?.get(tag) ?: original?.let { unseal(tag, it) }
    val version = saved?.first ?: 0L
    if (next != null) {
      val supplied = input.opt("version")
      if (supplied !is Int && supplied !is Long) throw Failure(INVALID)
      val requestedVersion = (supplied as Number).toLong()
      if (requestedVersion !in 0L until LIMIT) throw Failure(INVALID)
      if (requestedVersion != version) throw Failure(CONFLICT)
      if (memory != null) {
        verify()
        memory[tag] = (version + 1) to next
      } else {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(tag, original == null))
        cipher.updateAAD(tag.toByteArray(Charsets.UTF_8))
        val data = next.toByteArray(Charsets.UTF_8)
        val raw = ByteBuffer.allocate(8 + data.size).putLong(version + 1).put(data).array()
        val encrypted = cipher.doFinal(raw)
        check(cipher.iv.size == 12)
        val bytes = cipher.iv + encrypted
        verify()
        file!!.write(bytes)
        check(bytes.contentEquals(file.read()))
      }
    }
    verify()
    JSONObject().put("ok", true).put("version", if (writing) version + 1 else version)
      .put("content", next ?: saved?.second ?: JSONObject.NULL)
  }

  private fun unseal(tag: String, bytes: ByteArray): Pair<Long, String> {
    check(bytes.size in 37..MAX + 36)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key(tag, false), GCMParameterSpec(128, bytes, 0, 12))
    cipher.updateAAD(tag.toByteArray(Charsets.UTF_8))
    val raw = ByteBuffer.wrap(cipher.doFinal(bytes, 12, bytes.size - 12))
    val version = raw.long
    check(version in 1..LIMIT)
    val text = Charsets.UTF_8.newDecoder().decode(raw).toString()
    JSONObject(text)
    return version to text
  }

  private class AndroidBlob(private val target: File) : Blob {
    private val atomic = AtomicFile(target)
    override fun read(): ByteArray? {
      val dir = target.parentFile ?: throw Failure(UNAVAILABLE)
      if (!dir.isDirectory && !dir.mkdirs()) throw Failure(UNAVAILABLE)
      // An unreadable or partial existing entry is not an empty vault.
      val entries = dir.list() ?: throw Failure(UNAVAILABLE)
      if (entries.none { it.startsWith(target.name) }) return null
      return atomic.openRead().use { stream ->
        val size = stream.channel.size()
        check(size in 37L..(MAX + 36).toLong())
        ByteArray(size.toInt()).also { bytes ->
          java.io.DataInputStream(stream).readFully(bytes)
          check(stream.read() == -1)
        }
      }
    }
    override fun write(bytes: ByteArray) {
      val stream = atomic.startWrite()
      try {
        stream.write(bytes)
        stream.fd.sync()
        atomic.finishWrite(stream)
      } catch (error: Exception) {
        atomic.failWrite(stream)
        throw error
      }
    }
  }

  companion object {
    fun sessionMemory() = AssignedChartVault(
      { throw Failure(DENIED) }, { _, _ -> throw Failure(DENIED) }, mutableMapOf(),
    )
    const val DENIED = "ASSIGNED_VAULT_DENIED"
    const val INVALID = "ASSIGNED_VAULT_INVALID"
    const val CONFLICT = "ASSIGNED_VAULT_CONFLICT"
    const val UNAVAILABLE = "ASSIGNED_VAULT_UNAVAILABLE"
    fun isAssignedPackage(name: String) = name == "kr.co.bodyconditioner.charting.demo.assigned"
    fun allowsChartScope(assigned: Boolean, scope: Any?) =
      assigned == (scope == "assigned-charts-v1" || scope == "assigned-preview-v1")

    private val lock = Any()
    private val names = listOf("realmId", "storeId", "staffId", "deviceId")
    private const val MAX = 1_572_864
    private const val LIMIT = 9_007_199_254_740_991L

    private fun androidKey(tag: String, create: Boolean): SecretKey {
      val alias = "bc_assigned_chart_v1_$tag"
      val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      if (store.containsAlias(alias)) return store.getKey(alias, null) as SecretKey
      if (!create) throw Failure(UNAVAILABLE)
      val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
      generator.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256).setRandomizedEncryptionRequired(true).build())
      return generator.generateKey()
    }
  }
}
