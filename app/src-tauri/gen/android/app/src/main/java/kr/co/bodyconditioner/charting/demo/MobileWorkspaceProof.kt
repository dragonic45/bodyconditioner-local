package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.interfaces.ECKey
import java.security.interfaces.RSAKey
import java.security.spec.X509EncodedKeySpec
import java.time.Instant
import java.util.Base64
import java.util.Collections

/** Native-only routing result. Neither this proof nor a membership grants access to PC data. */
internal class MobileWorkspaceProof private constructor(
  val ownerKey: String,
  val mode: String,
  val memberships: List<Membership>,
  val issuedAt: Long,
  val expiresAt: Long,
) {
  class Membership internal constructor(
    val accountId: String, val storeId: String, val role: String, val authorizationVersion: Long,
  )

  companion object {
    private const val SCHEMA = "BC-MOBILE-WORKSPACE-1"
    private val id = Regex("[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}")
    private val hash = Regex("[a-f0-9]{64}")
    private fun JSONObject.only(vararg fields: String) = length() == fields.size && fields.all { has(it) }
    private fun JSONObject.text(field: String): String = opt(field) as? String ?: error("INVALID_FIELD")
    private fun utc(value: String): Long = Instant.parse(value).toEpochMilli().also {
      require(it > 0 && MobileAccountLoginProtocol.iso(it) == value)
    }

    /** Trust is supplied by the native build and device, never by the response. */
    internal class Binding(
      val organizationId: String, val audienceId: String, val issuerFingerprint256: String,
      val deviceId: String, publicKeyPem: String,
    ) {
      val deviceKeyHash: String
      init {
        require(listOf(organizationId, audienceId, deviceId).all(id::matches))
        require(Regex("(?:[0-9A-F]{2}:){31}[0-9A-F]{2}").matches(issuerFingerprint256))
        val pem = publicKeyPem.trim()
        require(pem.length <= 8192 && pem.startsWith("-----BEGIN PUBLIC KEY-----") && pem.endsWith("-----END PUBLIC KEY-----"))
        val der = Base64.getDecoder().decode(pem.removePrefix("-----BEGIN PUBLIC KEY-----")
          .removeSuffix("-----END PUBLIC KEY-----").replace("\n", "").replace("\r", ""))
        val key = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(der))
        require(key is ECKey && key.params.curve.field.fieldSize == 256)
        deviceKeyHash = MobileAccountLoginProtocol.keyHash(key.encoded)
      }
    }

    internal fun verify(
      response: JSONObject, binding: Binding, operationId: String, deadline: Long, now: Long,
    ): MobileWorkspaceProof = try {
      require(response.only("state", "operationId", "proof") && response.text("state") == "workspace" &&
        response.text("operationId") == operationId && Regex("MOBILEAUTH-[a-f0-9]{48}").matches(operationId))
      val proof = response.getJSONObject("proof")
      require(proof.only("payload", "certificatePem", "signature"))
      val p = proof.getJSONObject("payload")
      require(p.only("schema", "organizationId", "audienceId", "operationId", "deviceId", "deviceKeyHash",
        "ownerKey", "mode", "memberships", "issuedAt", "expiresAt"))
      require(p.text("schema") == SCHEMA && p.text("operationId") == operationId &&
        p.text("organizationId") == binding.organizationId && p.text("audienceId") == binding.audienceId &&
        p.text("deviceId") == binding.deviceId && p.text("deviceKeyHash") == binding.deviceKeyHash)
      val owner = p.text("ownerKey")
      val mode = p.text("mode")
      val rows = p.getJSONArray("memberships")
      require(hash.matches(owner) && ((mode == "personal" && rows.length() == 0) || (mode == "store" && rows.length() in 1..20)))
      val accounts = mutableSetOf<String>()
      val memberships = (0 until rows.length()).map { i ->
        val m = rows.getJSONObject(i)
        require(m.only("accountId", "storeId", "role", "authorizationVersion"))
        val account = m.text("accountId")
        val store = m.text("storeId")
        val role = m.text("role")
        val version = m.opt("authorizationVersion")
        require(id.matches(account) && accounts.add(account) && id.matches(store) && role in setOf("director", "therapist"))
        require((version is Int || version is Long) && (version as Number).toLong() in 1L..9007199254740991L)
        Membership(account, store, role, (version as Number).toLong())
      }
      val issued = utc(p.text("issuedAt"))
      val expires = utc(p.text("expiresAt"))
      require(issued <= now && now < expires && expires <= deadline && expires - issued <= 300_000L)
      val pem = proof.text("certificatePem")
      require(pem.length <= 16384)
      val cert = CertificateFactory.getInstance("X.509").generateCertificate(pem.byteInputStream()) as X509Certificate
      val fingerprint = MessageDigest.getInstance("SHA-256").digest(cert.encoded).joinToString(":") { "%02X".format(it.toInt() and 255) }
      val key = cert.publicKey
      require(fingerprint == binding.issuerFingerprint256 && cert.basicConstraints < 0 &&
        issued >= cert.notBefore.time && expires <= cert.notAfter.time &&
        (key is RSAKey && key.modulus.bitLength() >= 2048 || key is ECKey && key.params.curve.field.fieldSize == 256))
      val verifier = Signature.getInstance(if (key is RSAKey) "SHA256withRSA" else "SHA256withECDSA")
      verifier.initVerify(key)
      verifier.update((SCHEMA + "\n" + PairedHubProtocol.canonicalJson(p)).toByteArray(Charsets.UTF_8))
      require(verifier.verify(Base64.getDecoder().decode(proof.text("signature"))))
      MobileWorkspaceProof(owner, mode, Collections.unmodifiableList(memberships), issued, expires)
    } catch (_: Exception) {
      throw IllegalArgumentException("HQ_MOBILE_ACCOUNT_PROOF_INVALID")
    }
  }
}
