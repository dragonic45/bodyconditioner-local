package kr.co.bodyconditioner.charting.demo

import java.net.URI

internal object StaffPrivateConnectionPolicy {
  const val PORT = 43204
  const val RESUME = "/auth/v1/staff-private-resume"
  const val STATUS = "/staff-private/v1/status"
  const val RELAY_SETTINGS = "/staff-private/v1/relay-settings"
  val workPaths = setOf("/sync/v1/push", "/sync/v1/pull", "/edit/v1/session", "/charts/v1/live",
    "/appointments/v1/exchange", "/benefit/v1/snapshot", "/benefit/v1/pull", "/benefit/v1/push")
  val publicErrors = setOf("STAFF_PRIVATE_NOT_APPROVED", "STAFF_PRIVATE_VPN_REQUIRED", "STAFF_PRIVATE_OFFLINE",
    "STAFF_PRIVATE_SIGN_IN_REQUIRED", "STAFF_PRIVATE_INVALID_ADDRESS", "STAFF_PRIVATE_UNAVAILABLE")

  data class CheckAttempt(val scope: String, val generation: Long, val networkHandle: Long, val endpoint: URI, val atMs: Long) {
    fun isDueAfter(previous: CheckAttempt?): Boolean = previous == null || previous.copy(atMs = atMs) != this
      || atMs - previous.atMs >= 25_000
  }

  fun endpoint(input: String): URI? {
    val address = input.trim()
    if (!address.matches(Regex("(?:0|[1-9][0-9]{0,2})(?:\\.(?:0|[1-9][0-9]{0,2})){3}"))) return null
    val octets = address.split('.').map(String::toInt)
    if (octets[0] != 100 || octets[1] !in 64..127 || octets.drop(2).any { it !in 0..255 }) return null
    return URI("https://$address:$PORT")
  }

  fun vpnEndpoint(routes: Iterable<String>, interfaceAddresses: Set<String>): URI? {
    return routes.asSequence()
      .filter { it.endsWith("/32") }
      .map { it.removeSuffix("/32") }
      .filterNot { it in interfaceAddresses }
      .mapNotNull(::endpoint)
      .distinct()
      .singleOrNull()
  }
}
