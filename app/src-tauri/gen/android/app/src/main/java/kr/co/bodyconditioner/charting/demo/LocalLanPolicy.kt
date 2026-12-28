package kr.co.bodyconditioner.charting.demo

import java.net.Inet4Address
import java.net.InetAddress
import java.net.URI

/** Additional restrictions only for the isolated local distribution. */
internal object LocalLanPolicy {
  private const val PACKAGE = "kr.co.bodyconditioner.charting.demo.local"

  fun fieldPackage(name: String, debug: Boolean): Boolean =
    name == if (debug) "$PACKAGE.debug" else PACKAGE

  // Numeric RFC1918 only. Never resolve a QR hostname or send it to a proxy.
  fun permitsHost(host: String?): Boolean {
    val parts = host?.split('.') ?: return false
    if (parts.size != 4) return false
    val bytes = parts.map { part ->
      val n = part.toIntOrNull() ?: return false
      if (n !in 0..255 || part != n.toString()) return false
      n
    }
    return bytes[0] == 10 || bytes[0] == 172 && bytes[1] in 16..31 ||
      bytes[0] == 192 && bytes[1] == 168
  }

  fun permitsTarget(target: URI, port: Int): Boolean =
    target.scheme == "https" && target.port == port && target.rawUserInfo == null &&
      target.rawFragment == null && permitsHost(target.host)

  // Manual discovery may reach one on-link Wi-Fi peer. Do not resolve names
  // or assume a /24. Reject our own addresses and either end of each subnet.
  fun discoveryPeer(host: String, links: List<Pair<InetAddress, Int>>): Inet4Address? {
    if (!permitsHost(host)) return null
    val peer = InetAddress.getByAddress(host.split('.').map { it.toInt().toByte() }.toByteArray()) as Inet4Address
    fun bits(ip: Inet4Address) = ip.address.fold(0) { value, byte ->
      (value shl 8) or (byte.toInt() and 255)
    }
    val target = bits(peer)
    var onLink = false
    for ((address, prefix) in links) {
      if (address == peer) return null
      if (address !is Inet4Address || !permitsHost(address.hostAddress)) continue
      if (prefix !in 1..32) return null
      val mask = -1 shl (32 - prefix)
      val network = bits(address) and mask
      if ((target and mask) != network) continue
      if (target == network || target == (network or mask.inv())) return null
      onLink = true
    }
    return peer.takeIf { onLink }
  }

  // An encrypted PC grant on disk cannot identify the person opening the app.
  fun matchesPinSession(
    staff: String?, grant: String?, savedStaff: String?, savedGrant: String?,
    central: Boolean, revoked: Boolean,
  ): Boolean = !central && !revoked && !staff.isNullOrBlank() && !grant.isNullOrBlank() &&
    staff == savedStaff && grant == savedGrant
}
