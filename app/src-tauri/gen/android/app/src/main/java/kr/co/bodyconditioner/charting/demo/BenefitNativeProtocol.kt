package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream

/** Current-session intent and size boundaries only; the PC validates immutable
 * authors, originals and ledger transitions. No Wi-Fi or login side effects. */
internal object BenefitNativeProtocol {
  const val REQUEST_MAX_BYTES = 6 * 1024 * 1024
  const val RESPONSE_MAX_BYTES = 10 * 1024 * 1024
  val actions = setOf("snapshot", "sources", "adopt", "push", "pull", "resolve")
  private val bindingKeys = setOf("realmId", "storeId", "deviceId", "actorId", "authorizationId", "generation")
  private fun exact(value: JSONObject, keys: Set<String>) = value.keys().asSequence().toSet() == keys
  private fun id(value: Any?) = value is String && value.isNotEmpty() && value.length <= 2048 && value.trim() == value
  private fun integer(value: Any?, maximum: Long): Boolean = value is Number &&
    value.toDouble().isFinite() && value.toDouble() >= 0 && value.toDouble() <= maximum.toDouble() && value.toDouble() == value.toLong().toDouble()

  fun validBinding(value: JSONObject): Boolean = exact(value, bindingKeys) &&
    bindingKeys.filter { it != "generation" }.all { id(value.opt(it)) } && integer(value.opt("generation"), 9_007_199_254_740_991L)

  fun requireBinding(expected: JSONObject, current: JSONObject) {
    require(validBinding(expected) && validBinding(current) && bindingKeys.all {
      if (it == "generation") expected.getLong(it) == current.getLong(it) else expected.get(it) == current.get(it)
    }) { "BENEFIT_SESSION_CHANGED" }
  }

  fun validateInput(input: JSONObject): JSONObject {
    require(exact(input, setOf("action", "request", "expected"))) { "INVALID_BENEFIT_REQUEST" }
    val action = input.opt("action")
    require(action is String && action in actions) { "INVALID_BENEFIT_REQUEST" }
    val expected = input.optJSONObject("expected")
    require(expected != null && validBinding(expected)) { "INVALID_BENEFIT_REQUEST" }
    val request = input.optJSONObject("request")
    val valueKey = when (action) { "snapshot" -> "source"; "adopt" -> "review"; "push" -> "transaction"; else -> null }
    val keys = if (action == "resolve") setOf("customerId", "transaction", "resolution") else if (valueKey == null) setOf("customerId", "after", "limit") else setOf("customerId", valueKey)
    require(request != null && exact(request, keys) && id(request.opt("customerId"))) { "INVALID_BENEFIT_REQUEST" }
    if (action == "resolve") {
      require(request.optJSONObject("transaction") != null && request.optJSONObject("resolution") != null) { "INVALID_BENEFIT_REQUEST" }
    } else if (valueKey == null) {
      require(integer(request.opt("after"), 9_007_199_254_740_991L) && integer(request.opt("limit"), 50)
        && request.getLong("limit") >= 1) { "INVALID_BENEFIT_REQUEST" }
    } else require(request.optJSONObject(valueKey) != null) { "INVALID_BENEFIT_REQUEST" }
    val canonical = PairedHubProtocol.canonicalJson(input)
    require(canonical.toByteArray(Charsets.UTF_8).size <= REQUEST_MAX_BYTES) { "BENEFIT_REQUEST_TOO_LARGE" }
    return JSONObject(canonical)
  }

  fun path(action: String): String {
    require(action in actions) { "INVALID_BENEFIT_REQUEST" }
    return "/benefit/v1/$action"
  }
  fun isPath(path: String): Boolean = actions.any { path == "/benefit/v1/$it" }

  fun validateResponse(input: JSONObject, response: JSONObject): JSONObject {
    val expected = input.getJSONObject("expected")
    val keys = mutableSetOf("ok", "contractVersion", "realmId", "storeId", "customerId", "syntheticDataOnly", "realCustomerDataAllowed", "data")
    if (response.has("cleanupReceipts")) {
      keys.add("cleanupReceipts")
      val receipts = response.optJSONArray("cleanupReceipts")
      require(receipts != null && receipts.length() > 0) { "BENEFIT_RESPONSE_INVALID" }
      for (index in 0 until receipts.length()) {
        val receipt = receipts.optJSONObject(index)
        require(receipt != null && receipt.opt("storeId") == expected.getString("storeId")
          && receipt.opt("customerId") == input.getJSONObject("request").getString("customerId")
          && receipt.optJSONObject("proof")?.opt("realmId") == expected.getString("realmId")) { "BENEFIT_RESPONSE_INVALID" }
      }
    }
    require(exact(response, keys)
      && response.opt("ok") == true && integer(response.opt("contractVersion"), 1) && response.getLong("contractVersion") == 1L && response.opt("syntheticDataOnly") == true
      && response.opt("realCustomerDataAllowed") == false && response.opt("realmId") == expected.getString("realmId")
      && response.opt("storeId") == expected.getString("storeId") && response.opt("customerId") == input.getJSONObject("request").getString("customerId")
      && response.optJSONObject("data") != null) { "BENEFIT_RESPONSE_INVALID" }
    require(PairedHubProtocol.canonicalJson(response).toByteArray(Charsets.UTF_8).size <= RESPONSE_MAX_BYTES) { "BENEFIT_RESPONSE_TOO_LARGE" }
    return response
  }

  fun body(input: JSONObject, profile: PairedHubProtocol.DeviceProfile, actorId: String, requestGrantId: String): JSONObject {
    val checked = validateInput(input)
    val expected = checked.getJSONObject("expected")
    require(expected.getString("realmId") == profile.realmId && expected.getString("storeId") == profile.storeId
      && expected.getString("deviceId") == profile.deviceId && expected.getString("actorId") == actorId) { "BENEFIT_SESSION_CHANGED" }
    require(id(requestGrantId)) { "AUTH_REQUIRED" }
    val body = JSONObject().put("contractVersion", 1).put("realmId", profile.realmId).put("storeId", profile.storeId)
      .put("deviceId", profile.deviceId).put("requestActorId", actorId).put("requestAuthGrantId", requestGrantId)
      .put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("request", checked.getJSONObject("request"))
    require(PairedHubProtocol.canonicalJson(body).toByteArray(Charsets.UTF_8).size <= REQUEST_MAX_BYTES) { "BENEFIT_REQUEST_TOO_LARGE" }
    return body
  }

  // Kept testable with a real stream: reject before returning a truncated or
  // partial JSON page. Ordinary traffic retains its existing smaller limit.
  fun readResponse(input: InputStream?, limit: Int): ByteArray {
    if (input == null) return ByteArray(0)
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    input.use {
      while (true) {
        val count = it.read(buffer)
        if (count < 0) break
        require(output.size() <= limit - count) { "BENEFIT_RESPONSE_TOO_LARGE" }
        output.write(buffer, 0, count)
      }
    }
    return output.toByteArray()
  }
}
