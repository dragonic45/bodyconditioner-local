package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject
import java.net.URI
import java.net.URLDecoder
import java.security.SecureRandom
import java.time.Instant
import java.util.Base64

/** One in-memory website login. No dependency on a paired PC, its PIN, grants or local sync state.
 * Call on a worker. The browser callback enqueues a native launch, never a WebView navigation.
 */
internal class MobileWorkspaceLogin(
  private val endpoint: String,
  organizationId: String,
  audienceId: String,
  issuerFingerprint256: String,
  deviceId: String,
  private val publicKeyPem: String,
  private val sign: (String) -> String,
  private val openBrowser: (String) -> Unit,
  private val now: () -> Long = System::currentTimeMillis,
  private val post: (String, JSONObject) -> JSONObject = { url, body -> MobileAccountHttpTransport.post(url, body) },
) {
  private companion object {
    const val PROVIDER = "bodyconditioner"
    const val SCHEMA = "BC-MOBILE-ACCOUNT-LOGIN-1"
    const val PREFIX = "https://offline-db2b2f5b.invalid/functions/v1/headquarters-pc"
    const val SUFFIX = "/hq/v1/mobile-account-login"
    const val INVALID = "HQ_MOBILE_ACCOUNT_PROOF_INVALID"
    const val ENDED = "AUTH_SESSION_SUPERSEDED"
    const val EXPIRED = "HQ_MOBILE_ACCOUNT_PROOF_EXPIRED"
    val terminal = setOf("expired", "cancelled", "failed", "login-required", "completed")
    val authenticated = setOf("ready", "email-required")
  }

  private val binding = try {
    require(endpoint == PREFIX + SUFFIX || endpoint == PREFIX + "-validation" + SUFFIX)
    MobileWorkspaceProof.Companion.Binding(organizationId, audienceId, issuerFingerprint256, deviceId, publicKeyPem)
  } catch (_: Exception) {
    throw IllegalArgumentException("HQ_MOBILE_ACCOUNT_INPUT_INVALID")
  }

  private class Attempt(val id: String, val started: Long) {
    var deadline = started + 300_000L
    var callbackDeadline = deadline
    var state = "preparing"
    var busy = true
    var storeProof: MobileWorkspaceProof? = null
    fun until() = minOf(started + 300_000L, callbackDeadline, deadline, storeProof?.expiresAt ?: Long.MAX_VALUE)
  }
  private val random = SecureRandom()
  private val lock = Any()
  private var active: Attempt? = null

  private fun view(state: String, deadline: Long? = null): JSONObject = JSONObject()
    .put("available", true).put("state", state).put("provider", PROVIDER)
    .also { if (deadline != null) it.put("expiresAt", deadline) }

  private fun request(op: Attempt, action: String, accountId: String? = null): JSONObject {
    val body = JSONObject().put("schema", SCHEMA).put("organizationId", binding.organizationId)
      .put("audienceId", binding.audienceId).put("operationId", op.id).put("action", action)
    if (action == "begin") body.put("provider", PROVIDER).put("sessionHours", 24)
      .put("source", JSONObject().put("deviceId", binding.deviceId).put("publicKeyPem", publicKeyPem))
    if (action == "select") body.put("accountId", requireNotNull(accountId))
    val response = try {
      val signature = sign(SCHEMA + "\n" + PairedHubProtocol.canonicalJson(body))
      require(signature.length == 86 && Base64.getUrlEncoder().withoutPadding()
        .encodeToString(Base64.getUrlDecoder().decode(signature)) == signature)
      body.put("signature", signature)
      if (action != "cancel") synchronized(lock) { current(op) }
      post(endpoint, JSONObject().put("body", body))
    } catch (_: Exception) {
      if (action != "cancel") synchronized(lock) { current(op) }
      throw IllegalStateException("HQ_MOBILE_ACCOUNT_UNAVAILABLE")
    }
    if (action != "cancel") synchronized(lock) { current(op) }
    require(response.opt("operationId") == op.id) { INVALID }
    return response
  }

  private fun current(op: Attempt) {
    check(active === op) { ENDED }
    val at = now()
    if (at !in op.started until op.until() || op.storeProof?.let { at < it.issuedAt } == true) {
      active = null
      throw IllegalStateException(EXPIRED)
    }
  }

  private fun deadline(response: JSONObject): Long {
    val value = response.opt("expiresAt")
    require(value is Long || value is Int) { INVALID }
    return (value as Number).toLong()
  }

  private fun browserUrl(response: JSONObject): String = try {
    val value = MobileCentralSessionPolicy.authorizationUrl(response.getString("authorizationUrl"), PROVIDER)
    val uri = URI(value)
    val redirect = uri.rawQuery.split('&').single { URLDecoder.decode(it.substringBefore('='), "UTF-8") == "redirect_uri" }
    require(uri.rawPath == "/auth/v1/oauth/authorize" && URLDecoder.decode(redirect.substringAfter('='), "UTF-8") ==
      endpoint.removeSuffix("/mobile-account-login") + "/social-login/callback/$PROVIDER")
    value
  } catch (_: Exception) {
    throw IllegalArgumentException("HQ_SOCIAL_LOGIN_BROWSER_INVALID")
  }

  fun begin(): JSONObject {
    val op = synchronized(lock) {
      val at = now()
      check(active?.let { at < it.until() } != true) { "HQ_MOBILE_ACCOUNT_BUSY" }
      val id = ByteArray(24).also(random::nextBytes).joinToString("") { "%02x".format(it.toInt() and 255) }
      Attempt("MOBILEAUTH-$id", at).also { active = it }
    }
    try {
      val response = request(op, "begin")
      require(response.opt("state") == "pending") { INVALID }
      val url = browserUrl(response)
      val expires = deadline(response)
      return synchronized(lock) {
        current(op)
        require(expires in (now() + 1)..9007199254740991L) { EXPIRED }
        // The server starts its own clock after the outbound trip. Keep the signed upper
        // bound separate from the shorter local window used when accepting replies.
        op.callbackDeadline = expires
        op.deadline = expires
        try { openBrowser(url) } catch (_: Exception) { throw IllegalStateException("HQ_SOCIAL_LOGIN_BROWSER_INVALID") }
        current(op)
        op.state = "pending"
        op.busy = false
        view(op.state, op.until())
      }
    } catch (error: Exception) {
      synchronized(lock) { if (active === op) active = null }
      throw error
    }
  }

  fun status(): JSONObject {
    val op = synchronized(lock) {
      val candidate = active ?: return view("idle")
      current(candidate)
      if (candidate.busy || candidate.storeProof != null) return view(candidate.state, candidate.until())
      candidate.busy = true
      candidate
    }
    try {
      val response = request(op, "status")
      val state = response.opt("state") as? String ?: throw IllegalArgumentException(INVALID)
      require(state in terminal || state in authenticated || state in setOf("pending", "exchanging")) { INVALID }
      return synchronized(lock) {
        current(op)
        if (state in terminal) {
          active = null
          view(state)
        } else {
          // OAuth completion may advance the selection deadline, but cannot revive an expired attempt.
          val expires = deadline(response)
          require(expires in (now() + 1)..9007199254740991L) { EXPIRED }
          require(op.state !in authenticated || state in authenticated) { INVALID }
          op.deadline = expires
          op.state = state
          view(state, op.until())
        }
      }
    } finally {
      synchronized(lock) { op.busy = false }
    }
  }

  fun workspace(): MobileWorkspaceProof {
    val op = synchronized(lock) {
      val candidate = checkNotNull(active) { ENDED }
      current(candidate)
      check(!candidate.busy && candidate.state in authenticated && candidate.storeProof == null) { "HQ_MOBILE_ACCOUNT_NOT_READY" }
      candidate.busy = true
      candidate
    }
    try {
      val response = request(op, "workspace")
      val verified = MobileWorkspaceProof.verify(response, binding, op.id, minOf(op.deadline, op.callbackDeadline), now())
      return synchronized(lock) {
        current(op)
        check(now() in verified.issuedAt until verified.expiresAt) { EXPIRED }
        if (verified.mode == "store") op.storeProof = verified else active = null
        verified
      }
    } finally {
      synchronized(lock) { op.busy = false }
    }
  }

  // Only a current, native LocalOfflineAuthStore.accountApprovals(...).approval may be passed in.
  // The parent rechecks the local scope and generation before installing the resulting author.
  fun select(approved: JSONObject): JSONObject {
    val approval = try { JSONObject(approved.toString()) } catch (_: Exception) { throw IllegalArgumentException(INVALID) }
    val (op, account) = synchronized(lock) {
      val candidate = checkNotNull(active) { ENDED }
      current(candidate)
      check(!candidate.busy) { "HQ_MOBILE_ACCOUNT_BUSY" }
      val proof = checkNotNull(candidate.storeProof) { "HQ_EMAIL_STAFF_LINK_REQUIRED" }
      val match = try {
        val destination = approval.getJSONObject("destination")
        val mapping = approval.getJSONObject("mapping")
        require(approval.opt("schema") == "BC-MOBILE-ACCOUNT-APPROVAL-1" &&
          approval.opt("deviceId") == binding.deviceId && approval.opt("deviceKeyHash") == binding.deviceKeyHash &&
          destination.opt("endpoint") == endpoint && destination.opt("organizationId") == binding.organizationId &&
          destination.opt("audienceId") == binding.audienceId && destination.opt("issuerFingerprint256") == binding.issuerFingerprint256 &&
          mapping.opt("organizationId") == binding.organizationId)
        val version = mapping.opt("centralAuthorizationVersion")
        require(version is Long || version is Int)
        proof.memberships.single { it.accountId == mapping.opt("centralAccountId") && it.storeId == mapping.opt("centralStoreId") &&
          it.role == mapping.opt("role") && it.authorizationVersion == (version as Number).toLong() }
      } catch (_: Exception) { throw IllegalArgumentException("HQ_EMAIL_STAFF_LINK_REQUIRED") }
      candidate.busy = true
      candidate to match
    }
    try {
      val response = request(op, "select", account.accountId)
      val receipt = try {
        require(response.opt("state") == "account-selected")
        val checked = MobileAccountLoginProtocol.proof(response.getJSONObject("proof"), approval, now())
        val payload = checked.getJSONObject("payload")
        val expires = deadline(response)
        val version = payload.opt("authorizationVersion")
        require(payload.opt("operationId") == op.id && payload.opt("accountId") == account.accountId &&
          payload.opt("storeId") == account.storeId && payload.opt("role") == account.role &&
          (version is Int || version is Long) && (version as Number).toLong() == account.authorizationVersion &&
          expires == Instant.parse(payload.getString("expiresAt")).toEpochMilli() && expires <= op.deadline)
        checked
      } catch (_: Exception) { throw IllegalArgumentException(INVALID) }
      return synchronized(lock) {
        current(op)
        check(now() < deadline(response)) { EXPIRED }
        active = null
        receipt
      }
    } finally {
      // A lost selection response must not be replayed against a different account.
      synchronized(lock) { if (active === op) active = null }
    }
  }

  // Revocation never queues behind a network wait. A late reply belongs only to its original object.
  fun invalidate() = synchronized(lock) { active = null }

  fun cancel(): JSONObject {
    val op = synchronized(lock) { active.also { active = null } }
    if (op != null) {
      val response = request(op, "cancel")
      require(response.opt("state") == "cancelled") { INVALID }
    }
    return view("cancelled")
  }
}
