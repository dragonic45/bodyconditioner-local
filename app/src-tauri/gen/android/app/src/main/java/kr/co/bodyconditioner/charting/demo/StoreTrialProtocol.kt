package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject
import java.time.Instant

internal object StoreTrialProtocol {
  const val PATH = "/store-trial/v1/exchange"
  private fun exact(v: JSONObject, keys: Set<String>) = v.keys().asSequence().toSet() == keys
  private val id = Regex("^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$")
  fun validate(input: JSONObject): JSONObject {
    require(input.toString().toByteArray(Charsets.UTF_8).size <= 8192 && exact(input, setOf("expected", "request"))) { "HQ_STORE_TRIAL_INVALID" }
    input.getJSONObject("expected")
    val request = input.getJSONObject("request")
    require(when (request.optString("action")) {
      "status" -> exact(request, setOf("action"))
      "start" -> exact(request, setOf("action", "confirmed")) && request.opt("confirmed") == true
      else -> false
    }) { "HQ_STORE_TRIAL_INVALID" }
    return request
  }
  fun status(value: JSONObject): JSONObject {
    val operation = if (value.has("operation")) value.getJSONObject("operation") else null
    if (operation != null) {
      val revision = operation.opt("revision")
      require(exact(operation, setOf("mode", "revision")) && operation.optString("mode") in setOf("standard", "internal_operation")
        && revision is Number && revision.toDouble() == revision.toLong().toDouble() && revision.toLong() in 1L..9007199254740991L) { "HQ_STORE_TRIAL_INVALID_RESPONSE" }
    }
    val internal = operation?.getString("mode") == "internal_operation"
    require(exact(value, setOf("schema", "organizationId", "storeId", "storeName", "checkedAt", "trial", "phase") + if (operation != null) setOf("operation") else emptySet())
      && value.getString("schema") == "BC-STORE-TRIAL-1" && id.matches(value.getString("organizationId")) && id.matches(value.getString("storeId"))
      && value.getString("storeName").isNotBlank() && value.getString("storeName").length <= 120) { "HQ_STORE_TRIAL_INVALID_RESPONSE" }
    val checked = Instant.parse(value.getString("checkedAt"))
    val trial = if (value.isNull("trial")) null else value.getJSONObject("trial")
    val phase = if (trial == null) "not_started" else {
      require(exact(trial, setOf("startedAt", "endsAt"))) { "HQ_STORE_TRIAL_INVALID_RESPONSE" }
      val start = Instant.parse(trial.getString("startedAt")); val end = Instant.parse(trial.getString("endsAt"))
      require(end == start.plusSeconds(30L * 24 * 60 * 60)) { "HQ_STORE_TRIAL_INVALID_RESPONSE" }
      if (checked < start) "clock_uncertain" else if (checked >= end) "ended" else "active"
    }
    require(value.getString("phase") == if (internal) "internal_operation" else phase) { "HQ_STORE_TRIAL_INVALID_RESPONSE" }
    return value
  }
  fun view(value: JSONObject): JSONObject {
    require(exact(value, setOf("freshness", "status")) && value.optString("freshness") in setOf("current", "last_confirmed", "unavailable")
      && ((value.getString("freshness") == "unavailable") == value.isNull("status"))) { "HQ_STORE_TRIAL_INVALID_RESPONSE" }
    if (!value.isNull("status")) status(value.getJSONObject("status"))
    return value
  }
  fun retain(previous: JSONObject?, next: JSONObject): JSONObject {
    status(next)
    if (previous != null) {
      status(previous)
      require(previous.getString("organizationId") == next.getString("organizationId") && previous.getString("storeId") == next.getString("storeId")
        && Instant.parse(next.getString("checkedAt")) >= Instant.parse(previous.getString("checkedAt"))) { "HQ_STORE_TRIAL_STALE" }
      if (previous.has("operation")) {
        val old = previous.getJSONObject("operation"); val incoming = next.optJSONObject("operation")
        require(incoming != null && incoming.getLong("revision") >= old.getLong("revision")
          && (incoming.getLong("revision") != old.getLong("revision") || incoming.getString("mode") == old.getString("mode"))) { "HQ_STORE_TRIAL_STALE" }
      }
      if (!previous.isNull("trial")) {
        val old = previous.getJSONObject("trial"); val incoming = next.optJSONObject("trial")
        require(incoming != null && old.getString("startedAt") == incoming.getString("startedAt") && old.getString("endsAt") == incoming.getString("endsAt")) { "HQ_STORE_TRIAL_STALE" }
      }
    }
    return next
  }
}
