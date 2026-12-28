package kr.co.bodyconditioner.charting.demo

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.util.Base64

internal fun staffFieldHome(active: Boolean, requireBoundHome: () -> Unit): Boolean =
  active && runCatching { requireBoundHome(); true }.getOrDefault(false)

internal fun fieldHttpError(status: Int?, code: String): String = when {
  status == 404 -> "FIELD_HUB_UPDATE_REQUIRED"
  status == 413 && code in setOf("RESPONSE_TOO_LARGE","ASSIGNED_IMPORT_TOO_LARGE","REQUEST_TOO_LARGE") -> "ASSIGNED_TOO_LARGE"
  status == 403 && code == "FIELD_MEMBER_MISMATCH" -> code
  status == 400 && code == "INVALID_ASSIGNED_DRAWING" -> "FIELD_DRAWING_INVALID"
  status in listOf(401,403) && code in setOf("DEVICE_REVOKED","FIELD_LOGIN_FAILED",
    "FIELD_ACCESS_DENIED","ASSIGNED_CHART_DENIED") -> code
  status == 429 && code == "PIN_LOCKED" -> code
  status == 400 && code == "INVALID_ASSIGNED_REQUEST" -> "FIELD_HUB_UPDATE_REQUIRED"
  status == 409 && code == "ASSIGNED_IMPORT_CONFLICT" -> "FIELD_TARGET_CHANGED"
  status == 503 && code == "ASSIGNED_IMPORT_UNCONFIRMED" -> "FIELD_IMPORT_UNCONFIRMED"
  status == 409 && code == "FIELD_BUSY" -> code
  status == 403 -> "FIELD_ACCESS_DENIED"
  else -> "FIELD_STORE_UNAVAILABLE"
}

internal class StaffFieldFailure(val code: String) : Exception(code)
internal fun fieldCheck(test: Boolean, code: String = "FIELD_ACCESS_DENIED") {
  if (!test) throw StaffFieldFailure(code)
}
internal fun JSONObject.fieldText(name: String, limit: Int = 160): String {
  val text = opt(name) as? String ?: throw StaffFieldFailure("FIELD_ACCESS_DENIED")
  fieldCheck(text.isNotBlank() && text.length <= limit && text == text.trim() && text.none(Char::isISOControl))
  return text
}
internal fun JSONObject.fieldNumber(name: String): Long {
  val n = opt(name)
  fieldCheck(n is Int || n is Long)
  return (n as Number).toLong().also { fieldCheck(it in 1..9007199254740991L) }
}
internal fun JSONArray.fieldRows() = (0 until length()).map { getJSONObject(it) }
internal fun fieldTime(value: String) = Instant.parse(value).toEpochMilli()
internal fun fieldIso(ms: Long): String {
  val iso = Instant.ofEpochMilli(ms).toString()
  return if (ms % 1000L == 0L) iso.dropLast(1) + ".000Z" else iso
}

internal data class StaffFieldBinding(
  val realm: String, val store: String, val device: String, val pinHash: String,
  val authority: String, val generation: Long, val customerHome: Boolean,
  val localAssigned: Boolean = false,
  val volatileOnly: Boolean = false,
) {
  override fun toString() = "StaffFieldBinding"
  fun expected(id: String) = JSONObject().put("realmId",realm).put("storeId",store)
    .put("deviceId",device).put("staffId",id)
  fun session(partition: String, id: String, role: String = "therapist", deadline: Long? = null) =
    AssignedChartVault.Session(realm, store, id, device, pinHash,
      JSONArray(listOf(if (localAssigned && partition == "credentials") "staff-field-v2" else "staff-field-v1", partition, authority)).toString(), role,
      "staff-field", generation, deadline)
}

// Credentials are an encrypted, device-bound index, never an ordinary PC
// grant. Its records and PIN failure counters never cross the WebView boundary.
internal class StaffFieldAccess(
  private val vault: AssignedChartVault,
  val binding: StaffFieldBinding,
  private val clock: () -> StaffFieldClock,
  private val kdf: String,
  private val check: () -> Unit,
) {
  private val indexSession = binding.session("credentials", "field-index")
  private val query = JSONObject().put("action","read").put("expected",binding.expected(indexSession.staffId))
  private val stored = if (binding.volatileOnly) null else vault.exchange(query,indexSession,check)
  private var version = stored?.getLong("version") ?: 0L
  private val records = if (version == 0L) JSONObject() else JSONObject(stored!!.getString("content"))

  private fun save() {
    if (binding.volatileOnly) return
    val write = JSONObject(query.toString()).put("action","write").put("version",version)
      .put("content",records.toString())
    version = vault.exchange(write,indexSession,check).getLong("version")
  }

  private fun matches(name: String) = records.keys().asSequence().map { records.getJSONObject(it) }
    .filter { it.getString("staffId") == name || it.getString("displayName") == name }.toList()

  fun deny(name: String, device: Boolean) {
    if (binding.volatileOnly) return
    // A local PIN check may have advanced the index while the PC was replying.
    // Revoke against the latest CAS without undoing another employee's update.
    repeat(3) {
      val latest = vault.exchange(query,indexSession,check)
      if (latest.isNull("content")) return
      val index = JSONObject(latest.getString("content"))
      val affected = index.keys().asSequence().map { index.getJSONObject(it) }.filter {
        device || it.getString("staffId") == name || (!index.has(name) && it.getString("displayName") == name)
      }.toList()
      if (affected.isEmpty()) return
      affected.forEach { it.put("ready",false) }
      val write = JSONObject(query.toString()).put("action","write").put("version",latest.getLong("version"))
        .put("content",index.toString())
      try {
        vault.exchange(write,indexSession,check)
        return
      } catch (e: AssignedChartVault.Failure) {
        if (e.code != AssignedChartVault.CONFLICT) throw e
      }
    }
    throw AssignedChartVault.Failure(AssignedChartVault.CONFLICT)
  }

  // One verified PC reply anchors this session. Never move a deadline later,
  // and never learn a second offset from a later assignment or a local open.
  private var pcAheadMs = 0L
  fun localTimestamp(value: String): Long = fieldTime(value) - pcAheadMs

  fun prepare(reply: JSONObject, pin: String, sent: StaffFieldClock): JSONObject {
    val now = clock()
    val issued = fieldTime(reply.fieldText("issuedAt"))
    val expires = fieldTime(reply.fieldText("expiresAt"))
    val transit = now.elapsed - sent.elapsed
    fieldCheck(sent.boot >= 0 && now.boot == sent.boot && transit in 0L..120_000L &&
      now.wall - sent.wall in 0L..120_000L && issued in (sent.wall - 120_000L)..(sent.wall + 120_000L) &&
      expires > issued && expires - issued <= 28_800_000L, "FIELD_LOCAL_EXPIRED")
    pcAheadMs = maxOf(0L,issued - sent.wall)
    val start = issued - pcAheadMs
    val end = expires - pcAheadMs
    fieldCheck(start <= now.wall && now.wall < end && transit < end - sent.wall, "FIELD_LOCAL_EXPIRED")
    val id = reply.fieldText("staffId")
    val role = reply.fieldText("role")
    fieldCheck(role in setOf("therapist", "director"))
    val row = JSONObject().put("staffId",id).put("role",role).put("displayName",reply.fieldText("displayName"))
      .put("authVersion",reply.fieldNumber("authVersion")).put("issued",start).put("until",end).put("grantEnd",end)
      .put("pcAheadMs",pcAheadMs)
      .put("boot",now.boot).put("elapsed",now.elapsed).put("wall",now.wall)
      .put("transitDebt",maxOf(0L,transit - (now.wall - sent.wall)))
      .put("ready",false)
    // A shared tablet trusts only this PC response. Never create an offline PIN verifier.
    if (binding.volatileOnly) return row
    val salt = ByteArray(16).also { SecureRandom().nextBytes(it) }
    val hash = deriveLocalPinVerifier(pin,salt,kdf)
    row.put("salt",Base64.getEncoder().encodeToString(salt)).put("kdf",kdf)
      .put("verifier",Base64.getEncoder().encodeToString(hash))
    hash.fill(0)
    records.put(id,row)
    save()
    return row
  }

  fun setReady(row: JSONObject, ready: Boolean, until: Long = row.getLong("until")) {
    row.put("ready",ready).put("until",minOf(row.getLong("grantEnd"),until))
    save()
  }

  fun local(name: String, pin: String): JSONObject {
    fieldCheck(!binding.volatileOnly,"FIELD_NOT_PREPARED")
    val row = matches(name).singleOrNull() ?: throw StaffFieldFailure("FIELD_NOT_PREPARED")
    fieldCheck(row.getBoolean("ready"),"FIELD_NOT_PREPARED")
    val now = clock()
    now.requireLive(row)
    val gate = LocalPinPolicy.gate(LocalPinLockState(row.optInt("attempts"),row.optLong("lockedUntil"),
      row.optLong("lockElapsed"),row.optInt("lockBoot",-1)),now.wall,now.elapsed,now.boot)
    if (gate.locked) throw StaffFieldFailure("PIN_LOCKED")
    val hash = deriveLocalPinVerifier(pin,Base64.getDecoder().decode(row.getString("salt")),row.getString("kdf"))
    val good = MessageDigest.isEqual(hash,Base64.getDecoder().decode(row.getString("verifier")))
    hash.fill(0)
    val state = if (good) LocalPinPolicy.succeeded() else LocalPinPolicy.failed(gate.state,now.wall,now.elapsed,now.boot)
    row.put("attempts",state.failedAttempts).put("lockedUntil",state.lockedUntilEpochMillis)
      .put("lockElapsed",state.lockSetElapsedRealtimeMillis).put("lockBoot",state.lockSetBootCount)
    save()
    fieldCheck(good,"FIELD_LOGIN_FAILED")
    // Reuse only the previously verified Wi-Fi sample. A remote list cannot
    // extend the cached lease or provide a new clock anchor. Old rows have none.
    pcAheadMs = if (row.has("pcAheadMs")) row.getLong("pcAheadMs") else 0L
    fieldCheck(pcAheadMs in 0L..120_000L,"FIELD_LOCAL_EXPIRED")
    return row
  }
}

internal data class StaffFieldClock(val wall: Long, val elapsed: Long, val boot: Int) {
  fun requireLive(row: JSONObject) {
    val delta = elapsed - row.getLong("elapsed")
    val end = row.getLong("until")
    fieldCheck(boot >= 0 && boot == row.getInt("boot") && delta >= 0 && wall >= row.getLong("wall")
      && wall < end && delta < end - row.getLong("wall") - row.optLong("transitDebt",0L), "FIELD_LOCAL_EXPIRED")
  }
}

