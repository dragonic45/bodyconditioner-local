package kr.co.bodyconditioner.charting.demo

import java.net.URI
import java.net.URLDecoder
import org.json.JSONObject
import org.json.JSONArray

/** Only native, centrally verified login results enter this bounded session. */
internal object MobileCentralSessionPolicy {
  const val MAX_SESSION_MILLIS = 86_400_000L

  fun centralLogoutRecord(authorization: JSONObject): JSONObject? {
    // Direct account receipts never created a PC central-login session. Their
    // encrypted author archives remain available for historical sync instead.
    if (authorization.optJSONObject("accountProof") != null) return null
    return JSONObject().put("id", authorization.getString("id")).put("realmId", authorization.getString("realmId"))
      .put("deviceId", authorization.getString("deviceId")).put("expiresAt", authorization.getLong("centralSessionExpiresAt"))
  }

  fun socialRead(action: String): Boolean = action == "providers" || action == "status"

  // Older releases could leave the marker behind after a PIN login. Such a
  // local author no longer has an active central session and must be preserved.
  fun retiredPcSession(centralSessionActive: Boolean, pcRevisionPresent: Boolean): Boolean =
    centralSessionActive && pcRevisionPresent

  fun socialGeneration(action: String, currentGeneration: Long, activeGeneration: Long?): Long {
    if (socialRead(action)) return currentGeneration
    require(activeGeneration != null) { "HQ_CENTRAL_SOCIAL_LOGIN_REQUIRED" }
    require(activeGeneration == currentGeneration) { "AUTH_SESSION_SUPERSEDED" }
    return activeGeneration
  }

  fun socialScope(profile: PairedHubProtocol.DeviceProfile): String = JSONArray(listOf(
    profile.realmId, profile.deviceId, profile.storeId, profile.spkiSha256,
  )).toString()

  fun requireSocialCurrent(expectedGeneration: Long, currentGeneration: Long, expectedScope: String, currentScope: String) {
    require(expectedGeneration == currentGeneration && expectedScope == currentScope) { "AUTH_SESSION_SUPERSEDED" }
  }

  fun observedSocialGeneration(state: String, expectedGeneration: Long, currentGeneration: Long,
    activeGeneration: Long?, observationAllowed: Boolean): Long? {
    require(expectedGeneration == currentGeneration) { "AUTH_SESSION_SUPERSEDED" }
    if (state !in setOf("preparing", "pending", "exchanging", "email-required", "email-sent", "ready")) return null
    require(observationAllowed && (activeGeneration == null || activeGeneration == currentGeneration)) { "AUTH_SESSION_SUPERSEDED" }
    return currentGeneration
  }

  fun clock(expiresAt: Long, now: Long, elapsed: Long, bootCount: Int): JSONObject {
    require(now > 0 && elapsed >= 0 && expiresAt > now && expiresAt - now <= MAX_SESSION_MILLIS) {
      "HQ_EMAIL_SESSION_INVALID"
    }
    return JSONObject().put("expiresAt", expiresAt).put("issuedWall", now)
      .put("issuedElapsed", elapsed).put("lastWall", now).put("bootCount", bootCount)
  }

  fun current(clock: JSONObject, now: Long, elapsed: Long, bootCount: Int): Boolean {
    val issued = clock.optLong("issuedWall", -1)
    val expires = clock.optLong("expiresAt", -1)
    val anchor = clock.optLong("issuedElapsed", -1)
    if (issued <= 0 || expires <= issued || expires - issued > MAX_SESSION_MILLIS || anchor < 0 ||
      now < clock.optLong("lastWall", issued) || now < issued || elapsed < anchor ||
      clock.optInt("bootCount", -2) != bootCount) return false
    // Moving the wall clock backwards cannot extend the original duration.
    val duration = elapsed - anchor
    return now < expires && duration < expires - issued
  }

  fun currentAuthority(savedSession: JSONObject, recovery: JSONObject?): Boolean {
    if (recovery == null) return true
    return listOf("authorityInstanceId", "recoveryRegistrationId").all { key ->
      recovery.optString(key).isNotBlank() && recovery.optString(key) == savedSession.optString(key)
    }
  }

  fun authorizationUrl(value: String, provider: String): String {
    require(value.length in 1..4096 && provider in setOf("google", "naver", "bodyconditioner")) { "HQ_SOCIAL_LOGIN_BROWSER_INVALID" }
    val url = URI(value)
    val host = when (provider) { "google" -> "accounts.google.com"; "naver" -> "nid.naver.com"; else -> "offline-e8410ff1.invalid" }
    val path = when (provider) { "google" -> "/o/oauth2/v2/auth"; "naver" -> "/oauth2/authorize"; else -> "/auth/v1/oauth/authorize" }
    require(url.scheme == "https" && url.host == host && url.port == -1 && url.rawUserInfo == null &&
      url.rawFragment == null && url.path == path) { "HQ_SOCIAL_LOGIN_BROWSER_INVALID" }
    val pairs = (url.rawQuery ?: "").split('&').map { item ->
      val pair = item.split('=', limit = 2)
      require(pair.size == 2) { "HQ_SOCIAL_LOGIN_BROWSER_INVALID" }
      URLDecoder.decode(pair[0], "UTF-8") to URLDecoder.decode(pair[1], "UTF-8")
    }
    val params = pairs.toMap()
    val allowed = setOf("client_id", "redirect_uri", "response_type", "scope", "state", "nonce", "code_challenge",
      "code_challenge_method", "prompt", "auth_type", "access_type")
    require(params.size == pairs.size && params.keys.all { it in allowed } && !params["client_id"].isNullOrBlank() &&
      params["response_type"] == "code" && params["code_challenge_method"] == "S256" &&
      listOf("state", "nonce", "code_challenge").all { params[it]?.matches(Regex("^[A-Za-z0-9_-]{43}$")) == true } &&
      params["scope"] == (if (provider == "naver") "openid" else "openid email")) { "HQ_SOCIAL_LOGIN_BROWSER_INVALID" }
    require(if (provider == "google") params["prompt"] == "select_account" && params["access_type"] == "online" && "auth_type" !in params
      else if (provider == "naver") params["auth_type"] == "reauthenticate" && "prompt" !in params && "access_type" !in params
      else "auth_type" !in params && "prompt" !in params && "access_type" !in params) { "HQ_SOCIAL_LOGIN_BROWSER_INVALID" }
    val redirect = URI(params.getValue("redirect_uri"))
    require(redirect.scheme == "https" && !redirect.host.isNullOrBlank() && redirect.rawUserInfo == null &&
      redirect.rawQuery == null && redirect.rawFragment == null && redirect.port == -1 &&
      redirect.path in setOf("/functions/v1/headquarters-pc/hq/v1/social-login/callback/$provider",
        "/functions/v1/headquarters-pc-validation/hq/v1/social-login/callback/$provider")) { "HQ_SOCIAL_LOGIN_BROWSER_INVALID" }
    return value
  }
}
