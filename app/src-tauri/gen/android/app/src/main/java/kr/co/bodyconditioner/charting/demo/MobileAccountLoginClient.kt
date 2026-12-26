package kr.co.bodyconditioner.charting.demo

import org.json.JSONArray
import org.json.JSONObject
import java.net.URL
import java.net.URI
import java.net.URLDecoder
import java.security.SecureRandom
import javax.net.ssl.HttpsURLConnection

/** Public HTTPS only. This transport never discovers, connects to or signs in through a store PC. */
internal object MobileAccountHttpTransport {
  fun post(endpoint: String, envelope: JSONObject, open: (URL) -> HttpsURLConnection = { it.openConnection() as HttpsURLConnection }): JSONObject {
    val connection = open(URL(endpoint))
    try {
      connection.requestMethod = "POST"; connection.instanceFollowRedirects = false
      connection.connectTimeout = 5000; connection.readTimeout = 20000
      connection.setRequestProperty("Content-Type", "application/json")
      connection.setRequestProperty("x-bc-account-login", "website-account-v1")
      val bytes = envelope.toString().toByteArray(Charsets.UTF_8)
      require(bytes.size <= 16384) { "HQ_MOBILE_ACCOUNT_INPUT_INVALID" }
      connection.doOutput = true; connection.setFixedLengthStreamingMode(bytes.size)
      connection.outputStream.use { it.write(bytes) }
      val status = connection.responseCode
      val stream = if (status in 200..299) connection.inputStream else connection.errorStream
      val raw = stream?.use { String(BenefitNativeProtocol.readResponse(it, 262144), Charsets.UTF_8) } ?: "{}"
      val response = JSONObject(raw)
      require(status in 200..299 && response.optBoolean("ok", false)) {
        response.optString("errorCode").takeIf { it.matches(Regex("^HQ_[A-Z0-9_]{1,100}$")) } ?: "HQ_MOBILE_ACCOUNT_UNAVAILABLE"
      }
      return response.getJSONObject("data")
    } finally { connection.disconnect() }
  }
}

internal class MobileAccountLoginClient(
  private val approvals: List<JSONObject>,
  private val deviceId: String,
  private val publicKeyPem: String,
  private val sign: (String) -> String,
  private val load: () -> JSONObject?,
  private val save: (JSONObject?) -> Unit,
  private val now: () -> Long = System::currentTimeMillis,
  private val post: (String, JSONObject) -> JSONObject = { endpoint, value -> MobileAccountHttpTransport.post(endpoint, value) },
) {
  private val random = SecureRandom()
  private val newest = approvals.maxByOrNull { it.getJSONObject("approval").getString("approvedAt") }
    ?: throw IllegalArgumentException("HQ_MOBILE_ACCOUNT_PC_APPROVAL_REQUIRED")
  private val destination = newest.getJSONObject("approval").getJSONObject("destination")
  private fun operationId() = "MOBILEAUTH-" + ByteArray(24).also(random::nextBytes).joinToString("") { "%02x".format(it.toInt() and 255) }
  private fun request(action: String, operationId: String, extra: JSONObject = JSONObject()): JSONObject {
    val body = JSONObject().put("schema", "BC-MOBILE-ACCOUNT-LOGIN-1").put("organizationId", destination.getString("organizationId"))
      .put("audienceId", destination.getString("audienceId")).put("operationId", operationId).put("action", action)
    for (key in extra.keys()) body.put(key, extra.get(key))
    body.put("signature", sign("BC-MOBILE-ACCOUNT-LOGIN-1\n" + PairedHubProtocol.canonicalJson(body)))
    return post(destination.getString("endpoint"), JSONObject().put("body", body))
  }
  private fun source() = JSONObject().put("deviceId", deviceId).put("publicKeyPem", publicKeyPem)
  private fun authorizationUrl(value: String, provider: String): String {
    MobileCentralSessionPolicy.authorizationUrl(value, provider)
    val params = URI(value).rawQuery.split('&').associate { item ->
      val pair = item.split('=', limit = 2)
      URLDecoder.decode(pair[0], "UTF-8") to URLDecoder.decode(pair[1], "UTF-8")
    }
    val redirect = URI(params.getValue("redirect_uri")); val endpoint = URI(destination.getString("endpoint"))
    require(redirect.host == endpoint.host && redirect.port == endpoint.port &&
      redirect.path == endpoint.path.removeSuffix("/mobile-account-login") + "/social-login/callback/$provider") { "HQ_SOCIAL_LOGIN_BROWSER_INVALID" }
    return value
  }
  private fun current(): JSONObject? = load()?.takeIf { it.optString("destination") == destination.getString("endpoint")
    && it.optString("operationId").matches(Regex("^MOBILEAUTH-[a-f0-9]{48}$")) }
  private fun retainObservation(response: JSONObject, operation: JSONObject) {
    val current = current()
    require(current != null && listOf("operationId", "provider", "destination").all { current.optString(it) == operation.optString(it) }
      && current.optString("terminalState").isBlank()
      && response.getString("operationId") == operation.getString("operationId")) { "AUTH_SESSION_SUPERSEDED" }
    val expiry = response.opt("expiresAt")
    require(expiry is Number && expiry.toDouble().isFinite() && expiry.toDouble() == expiry.toLong().toDouble() && expiry.toLong() > 0) {
      "HQ_MOBILE_ACCOUNT_PROOF_INVALID"
    }
    operation.put("expiresAt", expiry.toLong())
    if (response.getString("state") in setOf("expired", "cancelled", "failed", "login-required", "completed"))
      operation.put("terminalState", response.getString("state"))
    save(operation)
  }
  private fun matches(account: JSONObject): JSONObject? = approvals.filter {
    val approval = it.getJSONObject("approval"); val mapping = approval.getJSONObject("mapping")
    approval.getJSONObject("destination").getString("endpoint") == destination.getString("endpoint")
      && mapping.getString("centralAccountId") == account.optString("accountId")
      && mapping.getString("centralStoreId") == account.optString("storeId") && mapping.getString("role") == account.optString("role")
  }.maxByOrNull { it.getJSONObject("approval").getString("approvedAt") }
  private fun view(response: JSONObject, operation: JSONObject): JSONObject {
    val output = JSONObject().put("available", true).put("state", response.getString("state"))
      .put("provider", operation.getString("provider")).put("expiresAt", response.optLong("expiresAt", operation.getLong("expiresAt")))
    val accounts = response.optJSONArray("accounts")
    if (accounts != null) {
      val choices = JSONArray(); val memberships = JSONArray()
      for (i in 0 until accounts.length()) {
        val account = accounts.getJSONObject(i)
        if (account.optString("role") !in setOf("director", "therapist")) continue
        val item = JSONObject().put("accountId", account.getString("accountId")).put("displayName", account.getString("displayName"))
          .put("role", account.getString("role")).put("storeId", account.getString("storeId")).put("storeName", account.optString("storeName"))
        val approved = matches(account) != null
        memberships.put(JSONObject(item.toString()).put("scope", if (approved) "current-store" else "other-store"))
        if (approved) choices.put(item)
      }
      output.put("accounts", choices).put("memberships", memberships).put("selectionRequired", true)
    }
    return output
  }
  fun call(action: String, input: JSONObject): JSONObject {
    if (action == "providers") {
      val response = request("providers", operationId(), JSONObject().put("source", source()))
      return JSONObject().put("available", true).put("providers", response.getJSONArray("providers"))
    }
    if (action == "begin") {
      val provider = input.getString("provider")
      require(provider in setOf("google", "naver", "bodyconditioner")) { "HQ_MOBILE_ACCOUNT_INPUT_INVALID" }
      val op = JSONObject().put("operationId", operationId()).put("provider", provider).put("expiresAt", now() + 300000)
        .put("destination", destination.getString("endpoint"))
      save(op)
      val response = request("begin", op.getString("operationId"), JSONObject().put("source", source()).put("provider", provider).put("sessionHours", 24))
      val url = authorizationUrl(response.getString("authorizationUrl"), provider)
      op.put("expiresAt", response.getLong("expiresAt")).put("nativeOpenUrl", url); save(op)
      return view(response, op).put("nativeOpenUrl", url)
    }
    val op = current()
    if (action == "status" && op == null) return JSONObject().put("available", true).put("state", "idle")
    if (action == "cancel") {
      save(null)
      if (op != null) request("cancel", op.getString("operationId"))
      return JSONObject().put("available", true).put("state", "cancelled")
    }
    require(op != null) { "HQ_MOBILE_ACCOUNT_PC_APPROVAL_REQUIRED" }
    if (op.optString("terminalState").isNotBlank()) return view(JSONObject().put("state", op.getString("terminalState")), op)
    // The OAuth callback can extend the selection window. The cached begin
    // deadline restricts reopening the browser, never a read-only status query.
    if (action == "open-browser" && op.getLong("expiresAt") <= now()) return view(JSONObject().put("state", "expired"), op)
    if (action == "open-browser") return view(JSONObject().put("state", "pending"), op)
      .put("nativeOpenUrl", authorizationUrl(op.getString("nativeOpenUrl"), op.getString("provider")))
    require(action == "status") { "HQ_EMAIL_STAFF_LINK_REQUIRED" }
    val response = request("status", op.getString("operationId"))
    if (response.has("proof")) {
      val receipt = response.getJSONObject("proof"); val payload = receipt.getJSONObject("payload")
      require(payload.getString("operationId") == op.getString("operationId")) { "HQ_MOBILE_ACCOUNT_PROOF_INVALID" }
      val record = matches(payload) ?: throw IllegalArgumentException("HQ_EMAIL_STAFF_LINK_REQUIRED")
      MobileAccountLoginProtocol.proof(receipt, record.getJSONObject("approval"), now())
      require(response.getString("state") == "account-selected"
        && response.getLong("expiresAt") == java.time.Instant.parse(payload.getString("expiresAt")).toEpochMilli()) { "HQ_MOBILE_ACCOUNT_PROOF_INVALID" }
      retainObservation(response, op)
      return JSONObject().put("available", true).put("state", "ready").put("provider", op.getString("provider"))
      .put("expiresAt", response.getLong("expiresAt")).put("accounts", JSONArray().put(JSONObject()
        .put("accountId", response.getJSONObject("proof").getJSONObject("payload").getString("accountId"))
        .put("displayName", record.optString("displayName", "기존 직원"))
        .put("storeId", response.getJSONObject("proof").getJSONObject("payload").getString("storeId"))
        .put("role", response.getJSONObject("proof").getJSONObject("payload").getString("role"))))
    }
    retainObservation(response, op)
    return view(response, op)
  }
  fun select(accountId: String): JSONObject {
    val op = current() ?: throw IllegalArgumentException("HQ_MOBILE_ACCOUNT_PC_APPROVAL_REQUIRED")
    require(op.optString("terminalState").isBlank()) { "HQ_MOBILE_ACCOUNT_OPERATION_ENDED" }
    val response = request("select", op.getString("operationId"), JSONObject().put("accountId", accountId))
    val receipt = response.getJSONObject("proof"); val p = receipt.getJSONObject("payload")
    require(p.getString("operationId") == op.getString("operationId")) { "HQ_MOBILE_ACCOUNT_PROOF_INVALID" }
    val record = matches(JSONObject().put("accountId", p.getString("accountId")).put("storeId", p.getString("storeId")).put("role", p.getString("role")))
      ?: throw IllegalArgumentException("HQ_EMAIL_STAFF_LINK_REQUIRED")
    MobileAccountLoginProtocol.proof(receipt, record.getJSONObject("approval"), now())
    return JSONObject().put("approval", record.getJSONObject("approval")).put("proof", receipt)
      .put("displayName", record.optString("displayName", p.getString("accountId")))
  }
}
