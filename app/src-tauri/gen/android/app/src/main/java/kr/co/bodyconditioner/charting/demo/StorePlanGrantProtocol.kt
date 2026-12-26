package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject
import java.time.Instant
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.interfaces.RSAKey
import java.security.interfaces.ECKey
import java.util.Base64

// Trust is the already paired, SPKI-pinned store PC that verified the central
// issuer with its private connection configuration. A certificate supplied in
// this proof alone never establishes trust; the caller must enforce that fence.
internal object StorePlanGrantProtocol {
  const val PATH = "/store-plan/v1/exchange"
  private fun exact(v: JSONObject, keys: Set<String>) = v.keys().asSequence().toSet() == keys
  private val id = Regex("^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$")
  private val uuid = Regex("(?i)^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$")
  private fun positive(v: Any?) = v is Number && v.toDouble() == v.toLong().toDouble() && v.toLong() in 1L..9007199254740991L
  fun request(v: JSONObject): JSONObject {
    require(uuid.matches(v.optString("requestId")) && when (v.optString("action")) {
      "status" -> exact(v, setOf("action", "requestId"))
      "issue" -> exact(v, setOf("action", "requestId", "planId", "confirmed")) && v.optString("planId") == "free" && v.opt("confirmed") == true
      else -> false
    }) { "HQ_STORE_PLAN_INVALID" }
    return v
  }
  fun validate(input: JSONObject): JSONObject {
    require(input.toString().toByteArray(Charsets.UTF_8).size <= 8192 && exact(input, setOf("expected", "request"))) { "HQ_STORE_PLAN_INVALID" }
    input.getJSONObject("expected")
    return request(input.getJSONObject("request"))
  }
  fun proof(v: JSONObject): JSONObject {
    require(exact(v, setOf("payload", "certificatePem", "signature")) && v.getString("certificatePem").length <= 16384
      && Regex("^[A-Za-z0-9+/]{80,1400}={0,2}$").matches(v.getString("signature"))) { "HQ_STORE_PLAN_INVALID_RESPONSE" }
    val p = v.getJSONObject("payload")
    require(exact(p, setOf("schema", "audienceId", "organizationId", "storeId", "destinationId", "source", "linkRevision", "sequence", "grant", "request", "issuedAt", "expiresAt"))
      && p.getString("schema") == "BC-STORE-PLAN-PROOF-1" && listOf("audienceId", "organizationId", "storeId").all { id.matches(p.getString(it)) }
      && Regex("^[a-f0-9]{64}$").matches(p.getString("destinationId")) && positive(p.opt("linkRevision")) && positive(p.opt("sequence"))) { "HQ_STORE_PLAN_INVALID_RESPONSE" }
    val source = p.getJSONObject("source")
    require(exact(source, setOf("realmId", "authorityInstanceId", "localStoreId", "deviceId", "grantEpoch", "keyFingerprint"))
      && listOf("realmId", "authorityInstanceId", "localStoreId", "deviceId").all { source.getString(it).let { text -> text.isNotEmpty() && text.length <= 256 && text.none { c -> c.code < 32 || c.code == 127 } } }
      && positive(source.opt("grantEpoch")) && Regex("^sha256:[A-Za-z0-9_-]{43}$").matches(source.getString("keyFingerprint"))) { "HQ_STORE_PLAN_INVALID_RESPONSE" }
    val issued = Instant.parse(p.getString("issuedAt")); val expires = Instant.parse(p.getString("expiresAt"))
    require(expires > issued && expires <= issued.plusSeconds(900)) { "HQ_STORE_PLAN_INVALID_RESPONSE" }
    request(p.getJSONObject("request"))
    if (!p.isNull("grant")) {
      val grant = p.getJSONObject("grant")
      require(exact(grant, setOf("schema", "organizationId", "storeId", "id", "planId", "revision", "grantedAt", "endsAt"))
        && grant.getString("schema") == "BC-STORE-PLAN-1" && grant.getString("organizationId") == p.getString("organizationId")
        && grant.getString("storeId") == p.getString("storeId") && uuid.matches(grant.getString("id")) && grant.getString("planId") == "free"
        && positive(grant.opt("revision")) && grant.isNull("endsAt")) { "HQ_STORE_PLAN_INVALID_RESPONSE" }
      require(Instant.parse(grant.getString("grantedAt")) <= issued) { "HQ_STORE_PLAN_INVALID_RESPONSE" }
    }
    require(p.getJSONObject("request").getString("action") != "issue" || !p.isNull("grant")) { "HQ_STORE_PLAN_INVALID_RESPONSE" }
    val cert = CertificateFactory.getInstance("X.509").generateCertificate(v.getString("certificatePem").byteInputStream()) as X509Certificate
    val key = cert.publicKey
    require(cert.basicConstraints < 0 && (key is RSAKey && key.modulus.bitLength() >= 2048 || key is ECKey && key.params.curve.field.fieldSize == 256)
      && issued.toEpochMilli() >= cert.notBefore.time && expires.toEpochMilli() <= cert.notAfter.time) { "HQ_STORE_PLAN_SIGNATURE_INVALID" }
    val verifier = Signature.getInstance(if (key is RSAKey) "SHA256withRSA" else "SHA256withECDSA")
    verifier.initVerify(key)
    verifier.update(("BC-STORE-PLAN-SIGNATURE-1\n" + PairedHubProtocol.canonicalJson(p)).toByteArray(Charsets.UTF_8))
    require(verifier.verify(Base64.getDecoder().decode(v.getString("signature")))) { "HQ_STORE_PLAN_SIGNATURE_INVALID" }
    return v
  }
  fun evidenceState(proof: JSONObject, now: Instant = Instant.now()): String {
    val p = proof.getJSONObject("payload")
    return if (now < Instant.parse(p.getString("issuedAt"))) "clock_uncertain" else if (now >= Instant.parse(p.getString("expiresAt"))) "recheck_due" else "current"
  }
  fun view(v: JSONObject): JSONObject {
    require(exact(v, setOf("freshness", "evidenceState", "proof")) && v.getString("freshness") in setOf("current", "last_confirmed", "unavailable")
      && v.getString("evidenceState") in setOf("current", "recheck_due", "clock_uncertain", "unavailable")
      && (v.getString("freshness") == "unavailable") == v.isNull("proof") && (v.getString("evidenceState") == "unavailable") == v.isNull("proof")) { "HQ_STORE_PLAN_INVALID_RESPONSE" }
    if (!v.isNull("proof")) proof(v.getJSONObject("proof"))
    return v
  }
  fun retain(previous: JSONObject?, next: JSONObject): JSONObject {
    proof(next)
    if (previous != null) {
      proof(previous)
      val a = previous.getJSONObject("payload"); val b = next.getJSONObject("payload")
      require(a.getString("organizationId") == b.getString("organizationId") && a.getString("storeId") == b.getString("storeId")
        && b.getLong("sequence") >= a.getLong("sequence") && Instant.parse(b.getString("issuedAt")) >= Instant.parse(a.getString("issuedAt"))
        && (b.getLong("sequence") != a.getLong("sequence") || PairedHubProtocol.canonicalJson(previous) == PairedHubProtocol.canonicalJson(next))
        && (a.isNull("grant") || !b.isNull("grant") && PairedHubProtocol.canonicalJson(a.getJSONObject("grant")) == PairedHubProtocol.canonicalJson(b.getJSONObject("grant")))) { "HQ_STORE_PLAN_STALE" }
    }
    return next
  }
}
