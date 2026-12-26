package kr.co.bodyconditioner.charting.demo

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.provider.Settings
import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.util.UUID
import java.util.concurrent.CopyOnWriteArraySet

/** No customer records, PINs, Wi-Fi credentials or staff grants are cached here. */
internal class ShopPresenceGuard private constructor(private val context: Context) {
  private val prefs = context.getSharedPreferences("bc_shop_presence_v1", Context.MODE_PRIVATE)
  private val profile = context.getSharedPreferences("bc_paired_hub_profile_v1", Context.MODE_PRIVATE)
  private val connectivity = context.getSystemService(ConnectivityManager::class.java)
  private val listeners = CopyOnWriteArraySet<() -> Unit>()
  private val wifi = mutableSetOf<Long>()
  private var emergency: Emergency? = null
  private var revision = 1L
  private var lastMode = ""
  private var connectionEpoch = 0L
  @Volatile private var localAuthorizer: (() -> String?)? = null
  data class Emergency(val id: String, val scope: String, val actor: String, val authorization: String, val generation: Long)
  init {
    refreshNetworks()
    runCatching {
      connectivity.registerNetworkCallback(NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(),
        object : ConnectivityManager.NetworkCallback() {
          override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
            synchronized(this@ShopPresenceGuard) {
              if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && !capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) wifi.add(network.networkHandle)
              else { connectionEpoch++; wifi.remove(network.networkHandle); forgetNetwork(network.networkHandle) }
            }
            changed()
          }
          override fun onLost(network: Network) {
            synchronized(this@ShopPresenceGuard) { connectionEpoch++; wifi.remove(network.networkHandle); forgetNetwork(network.networkHandle) }
            changed()
          }
        })
    }.onFailure { synchronized(this) { wifi.clear(); forgetNetwork(prefs.getLong("network", 0)) } }
  }
  private fun boot() = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1)
  private fun scope(): String? {
    if (profile.getBoolean("unpairConfirmationPending", false) || profile.getBoolean("localAuthorizationRevoked", false)) return null
    val keys = listOf("realmId", "deviceId", "storeId", "spkiSha256")
    val values = keys.map { profile.getString(it, null)?.takeIf(String::isNotBlank) ?: return null }
    return JSONArray(values).toString()
  }
  @Synchronized private fun refreshNetworks() {
    wifi.clear()
    runCatching { connectivity.allNetworks.forEach { network ->
      connectivity.getNetworkCapabilities(network)?.let { caps ->
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) wifi.add(network.networkHandle)
      }
    } }
  }
  private fun proof(): ShopPresencePolicy.Proof? = prefs.getString("scope", null)?.let {
    ShopPresencePolicy.Proof(it, prefs.getLong("network", 0), prefs.getInt("boot", -1))
  }
  private fun forgetNetwork(handle: Long) {
    if (prefs.getLong("network", 0) == handle) prefs.edit().remove("scope").remove("network").remove("boot").commit()
  }
  private fun changed() { synchronized(this) { revision++ }; listeners.forEach { it() } }
  fun listen(listener: () -> Unit) { listeners.add(listener) }
  fun unlisten(listener: () -> Unit) { listeners.remove(listener) }
  fun attachLocalAuthorizer(authorizer: () -> String?) { localAuthorizer = authorizer; changed() }
  fun detachLocalAuthorizer(authorizer: () -> String?) {
    if (localAuthorizer === authorizer) { localAuthorizer = null; changed() }
  }
  fun authorizationChanged() = changed()

  @Synchronized fun networkEpoch(): Long = connectionEpoch
  fun observePinned(profile: PairedHubProtocol.DeviceProfile, network: Network, expectedEpoch: Long) {
    synchronized(this) {
      refreshNetworks()
      val expected = JSONArray(listOf(profile.realmId, profile.deviceId, profile.storeId, profile.spkiSha256)).toString()
      if (connectionEpoch != expectedEpoch || scope() != expected || network.networkHandle !in wifi || boot() < 0) return
      val next = ShopPresencePolicy.Proof(expected, network.networkHandle, boot())
      if (proof() == next && emergency == null) return
      check(prefs.edit().putString("scope", expected).putLong("network", next.network).putInt("boot", next.boot)
        .putString("verifiedAt", Instant.now().toString()).commit()) { "DEVICE_SECURITY_FAILED" }
      endEmergency("store_connection_restored")
    }
    changed()
  }

  @Synchronized fun status(): JSONObject {
    refreshNetworks()
    val key = scope()
    val normal = ShopPresencePolicy.permits(proof(), key, boot(), wifi)
    val local = ShopPresencePolicy.permitsLocalWork(key, runCatching { localAuthorizer?.invoke() }.getOrNull())
    val exception = emergency?.takeIf { it.scope == key }
    val mode = if (normal) "store" else if (exception != null) "emergency" else if (local) "local" else "protected"
    if (mode != lastMode) { lastMode = mode; revision++ }
    return JSONObject().put("available", true).put("protected", !normal && !local && exception == null)
      .put("localWorkSupported", true)
      .put("mode", mode)
      .put("revision", revision).put("emergencySessionId", exception?.id ?: JSONObject.NULL)
      .put("lastVerifiedAt", prefs.getString("verifiedAt", null) ?: JSONObject.NULL)
  }
  fun requireVisible() { check(!status().getBoolean("protected")) { "SHOP_CUSTOMER_DATA_PROTECTED" } }
  @Synchronized fun startEmergency(actor: String, authorization: String, generation: Long): Emergency {
    val key = scope() ?: error("UNPAIRED")
    val next = Emergency(UUID.randomUUID().toString(), key, actor, authorization, generation)
    audit("start", next, "manager_confirmed") // Durable before revealing any records.
    emergency = next; changed(); return next
  }
  @Synchronized fun validateEmergency(actor: String?, authorization: String?, generation: Long, designated: Boolean) {
    val current = emergency ?: return
    if (!designated || current.actor != actor || current.authorization != authorization || current.generation != generation || current.scope != scope()) endEmergency("authorization_changed")
  }
  @Synchronized fun endEmergency(reason: String) {
    val current = emergency ?: return
    emergency = null // Fail closed even if audit storage has failed.
    try { audit("end", current, reason) } finally { changed() }
  }
  private fun audit(action: String, entry: Emergency, reason: String) {
    val folder = File(context.filesDir, "shop-presence-audit"); check(folder.exists() || folder.mkdir())
    val original = JSONObject().put("schema", "BC-SHOP-EMERGENCY-1").put("action", action).put("sessionId", entry.id)
      .put("actorId", entry.actor).put("scope", entry.scope).put("at", Instant.now().toString()).put("reason", reason)
    val file = AtomicFile(File(folder, "${entry.id}-$action.json"))
    val out = file.startWrite()
    try { out.write(original.toString().toByteArray(Charsets.UTF_8)); file.finishWrite(out) }
    catch (error: Exception) { file.failWrite(out); throw error }
  }
  @Synchronized fun publishCalendar(input: JSONArray) {
    requireVisible()
    val safe = BusyTimeProjection.normalize(input)
    val key = scope() ?: error("UNPAIRED")
    check(prefs.edit().putString("busyScope", key).putString("busy", safe.toString())
      .putString("busySavedAt", Instant.now().toString()).commit()) { "DEVICE_SECURITY_FAILED" }
  }
  @Synchronized fun calendar(): JSONObject = JSONObject().put("savedAt", if (prefs.getString("busyScope", null) == scope()) prefs.getString("busySavedAt", null) else JSONObject.NULL)
    .put("blocks", if (scope() != null && prefs.getString("busyScope", null) == scope()) runCatching { BusyTimeProjection.normalize(JSONArray(prefs.getString("busy", "[]"))) }.getOrDefault(JSONArray()) else JSONArray())

  companion object {
    @Volatile private var instance: ShopPresenceGuard? = null
    fun get(context: Context): ShopPresenceGuard = instance ?: synchronized(this) {
      instance ?: ShopPresenceGuard(context.applicationContext).also { instance = it }
    }
  }
}

/** Strictly allowlisted and merged occupancy: no names, program, notes, IDs or headcount. */
internal object BusyTimeProjection {
  fun normalize(input: JSONArray): JSONArray {
    require(input.length() <= 4000) { "BUSY_CALENDAR_TOO_LARGE" }
    val days = sortedMapOf<String, MutableList<Pair<String, String>>>()
    for (index in 0 until input.length()) {
      val row = input.getJSONObject(index)
      require(row.keys().asSequence().toSet() == setOf("date", "start", "end")) { "BUSY_CALENDAR_PRIVATE_FIELD" }
      val date = row.getString("date"); val start = row.getString("start"); val end = row.getString("end")
      require(date.matches(Regex("\\d{4}-\\d{2}-\\d{2}")) && LocalDate.parse(date).toString() == date)
      require(start.matches(Regex("\\d{2}:\\d{2}")) && end.matches(Regex("\\d{2}:\\d{2}")))
      val begin = LocalTime.parse(start).toSecondOfDay()
      val finish = if (end == "24:00") 86400 else LocalTime.parse(end).toSecondOfDay()
      require(begin < finish)
      days.getOrPut(date) { mutableListOf() }.add(start to end)
    }
    val result = JSONArray()
    days.forEach { (date, times) ->
      var active: Pair<String, String>? = null
      fun emit() { active?.let { result.put(JSONObject().put("date", date).put("start", it.first).put("end", it.second)) } }
      times.sortedBy { it.first }.forEach { next ->
        val last = active
        if (last != null && next.first <= last.second) active = last.first to maxOf(last.second, next.second)
        else { emit(); active = next }
      }
      emit()
    }
    return result
  }
}
