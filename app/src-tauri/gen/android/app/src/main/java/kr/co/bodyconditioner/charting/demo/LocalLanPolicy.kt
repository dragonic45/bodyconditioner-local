package kr.co.bodyconditioner.charting.demo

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

  // An encrypted PC grant on disk cannot identify the person opening the app.
  fun matchesPinSession(
    staff: String?, grant: String?, savedStaff: String?, savedGrant: String?,
    central: Boolean, revoked: Boolean,
  ): Boolean = !central && !revoked && !staff.isNullOrBlank() && !grant.isNullOrBlank() &&
    staff == savedStaff && grant == savedGrant
}
