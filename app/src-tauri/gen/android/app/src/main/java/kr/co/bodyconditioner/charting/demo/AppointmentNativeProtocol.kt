package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject

internal object AppointmentNativeProtocol {
  val actions = setOf("exchange")
  private fun exact(value: JSONObject, keys: Set<String>) = value.keys().asSequence().toSet() == keys
  private fun integer(value: Any?) = value is Number && value.toDouble().isFinite() && value.toDouble() >= 0 && value.toDouble() <= 9_007_199_254_740_991L.toDouble() && value.toDouble() == value.toLong().toDouble()
  private fun id(value: Any?) = value is String && Regex("^[a-zA-Z0-9_:.-]{1,160}$").matches(value)
  fun validateInput(input: JSONObject): JSONObject {
    require(exact(input, setOf("action", "expected", "request")) && input.optString("action") == "exchange") { "INVALID_APPOINTMENT_REQUEST" }
    val expected = input.getJSONObject("expected"); val request = input.getJSONObject("request")
    val requestKeys = setOf("storeId", "cursor", "operations") + (if (request.has("page")) setOf("page") else emptySet()) + (if (request.has("widget")) setOf("widget") else emptySet())
    require(BenefitNativeProtocol.validBinding(expected) && exact(request, requestKeys)
      && request.opt("storeId") == expected.getString("storeId") && integer(request.opt("cursor"))) { "INVALID_APPOINTMENT_REQUEST" }
    val operations = request.getJSONArray("operations")
    require(operations.length() <= 100) { "INVALID_APPOINTMENT_REQUEST" }
    if (request.has("widget")) require(request.opt("widget") == true && operations.length() == 0 && !request.has("page")) { "INVALID_APPOINTMENT_REQUEST" }
    if (request.has("page")) {
      val page = request.getJSONObject("page")
      require(operations.length() == 0 && exact(page, setOf("id", "recordOffset", "decisionOffset")) && id(page.opt("id"))
        && integer(page.opt("recordOffset")) && integer(page.opt("decisionOffset"))) { "INVALID_APPOINTMENT_REQUEST" }
    }
    for (i in 0 until operations.length()) {
      val op = operations.getJSONObject(i)
      require(op.optString("schema") == "BC-APPOINTMENT-1" && id(op.opt("id")) && op.opt("storeId") == expected.getString("storeId")
        && op.opt("deviceId") == expected.getString("deviceId") && op.optString("kind") in setOf("appointment", "settings", "baseline", "review", "legacy")
        && op.optJSONObject("author") != null && op.optJSONObject("original") != null) { "INVALID_APPOINTMENT_REQUEST" }
    }
    val canonical = PairedHubProtocol.canonicalJson(input)
    require(canonical.toByteArray(Charsets.UTF_8).size <= 1024 * 1024) { "INVALID_APPOINTMENT_REQUEST" }
    return JSONObject(canonical)
  }
  fun validateResponse(input: JSONObject, response: JSONObject): JSONObject {
    val expected = input.getJSONObject("expected")
    require(response.opt("ok") == true && response.optInt("contractVersion") == 1 && response.opt("realmId") == expected.getString("realmId")
      && response.opt("storeId") == expected.getString("storeId") && response.opt("syntheticDataOnly") == true
      && response.opt("realCustomerDataAllowed") == false) { "INVALID_APPOINTMENT_RESPONSE" }
    val data = response.getJSONObject("data")
    require(data.opt("storeId") == expected.getString("storeId") && integer(data.opt("cursor")) && data.optJSONArray("records") != null
      && data.optJSONArray("decisions") != null && PairedHubProtocol.canonicalJson(response).toByteArray(Charsets.UTF_8).size <= 8 * 1024 * 1024) { "INVALID_APPOINTMENT_RESPONSE" }
    return response
  }
}
