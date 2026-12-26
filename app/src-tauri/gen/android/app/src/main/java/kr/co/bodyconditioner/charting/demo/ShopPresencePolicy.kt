package kr.co.bodyconditioner.charting.demo

/** A continuous OS Wi-Fi connection, verified by the already registered PC's
 * pinned TLS key. Neither an SSID, Internet availability nor a PC timeout is proof.
 * This is an ordinary-device display policy, not physical geolocation/root defence. */
internal object ShopPresencePolicy {
  // Local access is supplied only by this process's verified native actor:
  // either PIN work or a current bounded, PC-approved account receipt session.
  // A saved transport grant, Wi-Fi name or a previous process is not sufficient.
  fun permitsLocalWork(registeredScope: String?, authorizedScope: String?): Boolean =
    !registeredScope.isNullOrBlank() && registeredScope == authorizedScope

  data class Proof(val scope: String, val network: Long, val boot: Int)
  fun permits(proof: Proof?, scope: String?, boot: Int, wifiNetworks: Set<Long>): Boolean =
    proof != null && !scope.isNullOrBlank() && proof.scope == scope && boot >= 0 &&
      proof.boot == boot && proof.network != 0L && proof.network in wifiNetworks
}
