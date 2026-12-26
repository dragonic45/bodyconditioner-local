package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject
import org.json.JSONArray
import java.net.URI
import java.security.MessageDigest
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.interfaces.ECKey
import java.security.interfaces.RSAKey
import java.time.Instant
import java.util.Base64

/** An account receipt identifies an approved author. It is never a PC grant. */
internal object MobileAccountLoginProtocol {
  const val AUTHOR_SCHEMA = "BC-MOBILE-ACCOUNT-AUTHOR-1"
  const val MAX_WORK_MILLIS = 86_400_000L
  private val id = Regex("^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$")
  private val digest = Regex("^[a-f0-9]{64}$")
  private fun exact(v: JSONObject, keys: Set<String>) = v.keys().asSequence().toSet() == keys
  private fun positive(v: Any?) = v is Number && v.toDouble() == v.toLong().toDouble() && v.toLong() > 0
  fun iso(at: Long): String = java.time.format.DateTimeFormatterBuilder().appendInstant(3).toFormatter().format(Instant.ofEpochMilli(at))
  fun keyHash(der: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(der).joinToString("") { "%02x".format(it.toInt() and 255) }
  fun approvalMatchesStaff(approved: JSONObject, staff: JSONArray): Boolean {
    val mapping = approved.getJSONObject("mapping")
    val member = (0 until staff.length()).mapNotNull(staff::optJSONObject)
      .singleOrNull { it.optString("id", it.optString("staffId")) == mapping.getString("localStaffId") } ?: return false
    return member.optString("employmentState", "active") == "active" && member.optString("storeId") == mapping.getString("localStoreId")
      && member.optString("role") == mapping.getString("role") && member.optLong("authVersion") == mapping.getLong("localStaffAuthVersion")
  }
  fun approval(v: JSONObject, profile: PairedHubProtocol.DeviceProfile, deviceKeyHash: String): JSONObject {
    require(exact(v, setOf("schema", "approvalId", "realmId", "deviceId", "deviceKeyHash", "deviceGrantEpoch", "sourceDeviceId", "source", "mapping", "destination", "approvedAt"))
      && v.getString("schema") == "BC-MOBILE-ACCOUNT-APPROVAL-1" && digest.matches(v.getString("approvalId"))
      && v.getString("realmId") == profile.realmId && v.getString("deviceId") == profile.deviceId
      && v.getString("deviceKeyHash") == deviceKeyHash && digest.matches(deviceKeyHash) && positive(v.opt("deviceGrantEpoch"))) { "HQ_MOBILE_ACCOUNT_APPROVAL_INVALID" }
    val m = v.getJSONObject("mapping")
    // Existing local staff/store keys are opaque, trimmed strings (including Korean).
    // Keep their exact value; central account identifiers use a different contract.
    require(exact(m, setOf("organizationId", "centralStoreId", "centralAccountId", "centralAuthorizationVersion", "localStaffId", "localStaffAuthVersion", "localStoreId", "role"))
      && listOf("organizationId", "centralStoreId", "centralAccountId").all { id.matches(m.getString(it)) }
      && listOf("localStaffId", "localStoreId").all { key ->
        val value = m.opt(key)
        value is String && value.isNotBlank() && value == value.trim()
      }
      && m.getString("localStoreId") == profile.storeId && m.getString("role") in setOf("director", "therapist")
      && positive(m.opt("centralAuthorizationVersion")) && positive(m.opt("localStaffAuthVersion"))) { "HQ_MOBILE_ACCOUNT_APPROVAL_INVALID" }
    val d = v.getJSONObject("destination"); val endpoint = URI(d.getString("endpoint"))
    require(exact(d, setOf("endpoint", "organizationId", "audienceId", "issuerFingerprint256"))
      && d.getString("organizationId") == m.getString("organizationId") && id.matches(d.getString("audienceId"))
      && Regex("^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$").matches(d.getString("issuerFingerprint256"))
      && endpoint.scheme == "https" && !endpoint.host.isNullOrBlank() && endpoint.rawUserInfo == null
      && endpoint.rawQuery == null && endpoint.rawFragment == null
      && endpoint.path in setOf("/functions/v1/headquarters-pc/hq/v1/mobile-account-login", "/functions/v1/headquarters-pc-validation/hq/v1/mobile-account-login")) { "HQ_MOBILE_ACCOUNT_APPROVAL_INVALID" }
    val source = v.getJSONObject("source")
    require(source.getString("deviceId") == v.getString("sourceDeviceId") && source.getString("realmId") == profile.realmId
      && source.getString("storeId") == profile.storeId && source.getString("status") == "active"
      && source.getString("platform") in setOf("pc", "windows")) { "HQ_MOBILE_ACCOUNT_APPROVAL_INVALID" }
    Instant.parse(v.getString("approvedAt"))
    val metadata = JSONObject(v.toString()).also { it.remove("approvalId"); it.remove("approvedAt") }
    require(keyHash(PairedHubProtocol.canonicalJson(metadata).toByteArray()) == v.getString("approvalId")) { "HQ_MOBILE_ACCOUNT_APPROVAL_INVALID" }
    return JSONObject(v.toString())
  }
  fun proof(v: JSONObject, approved: JSONObject, now: Long, requireFresh: Boolean = true): JSONObject {
    require(exact(v, setOf("payload", "certificatePem", "signature")) && v.getString("certificatePem").length <= 16384) { "HQ_MOBILE_ACCOUNT_PROOF_INVALID" }
    val p = v.getJSONObject("payload"); val m = approved.getJSONObject("mapping"); val d = approved.getJSONObject("destination")
    require(exact(p, setOf("schema", "organizationId", "audienceId", "operationId", "deviceId", "deviceKeyHash", "accountId", "storeId", "role", "authorizationVersion", "issuedAt", "expiresAt"))
      && p.getString("schema") == "BC-MOBILE-ACCOUNT-PROOF-1" && Regex("^MOBILEAUTH-[a-f0-9]{48}$").matches(p.getString("operationId"))
      && p.getString("organizationId") == m.getString("organizationId") && p.getString("audienceId") == d.getString("audienceId")
      && p.getString("deviceId") == approved.getString("deviceId") && p.getString("deviceKeyHash") == approved.getString("deviceKeyHash")
      && p.getString("accountId") == m.getString("centralAccountId") && p.getString("storeId") == m.getString("centralStoreId")
      && p.getString("role") == m.getString("role") && p.getLong("authorizationVersion") == m.getLong("centralAuthorizationVersion")) { "HQ_EMAIL_STAFF_LINK_REQUIRED" }
    val issued = Instant.parse(p.getString("issuedAt")).toEpochMilli(); val expires = Instant.parse(p.getString("expiresAt")).toEpochMilli()
    require(expires > issued && expires - issued <= 300000 && issued >= Instant.parse(approved.getString("approvedAt")).toEpochMilli()
      && (!requireFresh || now >= issued && now < expires)) { "HQ_MOBILE_ACCOUNT_PROOF_EXPIRED" }
    val cert = CertificateFactory.getInstance("X.509").generateCertificate(v.getString("certificatePem").byteInputStream()) as X509Certificate
    val fingerprint = MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString(":") { "%02X".format(it.toInt() and 255) }
    val key = cert.publicKey
    require(fingerprint == d.getString("issuerFingerprint256") && cert.basicConstraints < 0
      && (key is RSAKey && key.modulus.bitLength() >= 2048 || key is ECKey && key.params.curve.field.fieldSize == 256)
      && issued >= cert.notBefore.time && expires <= cert.notAfter.time) { "HQ_MOBILE_ACCOUNT_SIGNATURE_INVALID" }
    val verifier = Signature.getInstance(if (key is RSAKey) "SHA256withRSA" else "SHA256withECDSA")
    verifier.initVerify(key); verifier.update(("BC-MOBILE-ACCOUNT-PROOF-1\n" + PairedHubProtocol.canonicalJson(p)).toByteArray())
    require(verifier.verify(Base64.getDecoder().decode(v.getString("signature")))) { "HQ_MOBILE_ACCOUNT_SIGNATURE_INVALID" }
    return JSONObject(v.toString())
  }
  fun authorId(approvalId: String, operationId: String): String {
    val text = AUTHOR_SCHEMA + "\n" + PairedHubProtocol.canonicalJson(JSONObject().put("approvalId", approvalId).put("operationId", operationId))
    return "offline_author_" + PairedHubProtocol.base64Url(MessageDigest.getInstance("SHA-256").digest(text.toByteArray()))
  }
  fun authorEvidence(approved: JSONObject, receipt: JSONObject, now: Long, hours: Int = 24): JSONObject {
    proof(receipt, approved, now)
    require(hours in 8..24) { "HQ_MOBILE_ACCOUNT_PROOF_INVALID" }
    val expires = Instant.parse(receipt.getJSONObject("payload").getString("issuedAt")).plusSeconds(hours * 3600L)
    return JSONObject().put("schema", AUTHOR_SCHEMA).put("approvalId", approved.getString("approvalId"))
      .put("proof", receipt).put("sessionHours", hours).put("expiresAt", iso(expires.toEpochMilli()))
  }
  fun rawP256Signature(der: ByteArray): String {
    require(der.size in 8..72 && der[0].toInt() == 48 && (der[1].toInt() and 255) == der.size - 2) { "HQ_MOBILE_ACCOUNT_SIGNATURE_INVALID" }
    var offset = 2
    fun integer(): ByteArray {
      require(offset + 2 <= der.size && der[offset++].toInt() == 2) { "HQ_MOBILE_ACCOUNT_SIGNATURE_INVALID" }
      val length = der[offset++].toInt() and 255
      require(length in 1..33 && offset + length <= der.size) { "HQ_MOBILE_ACCOUNT_SIGNATURE_INVALID" }
      var value = der.copyOfRange(offset, offset + length); offset += length
      if (value.size == 33) { require(value[0].toInt() == 0); value = value.copyOfRange(1, 33) }
      require(value.size <= 32)
      return ByteArray(32 - value.size) + value
    }
    val raw = integer() + integer(); require(offset == der.size)
    return PairedHubProtocol.base64Url(raw)
  }
}
