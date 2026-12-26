package kr.co.bodyconditioner.charting.demo

import org.json.JSONArray
import org.json.JSONObject
import java.security.SecureRandom

/** Public stable HQ metadata only. OAuth and the HQ exchange have different origins. */
internal object MobileWorkspaceAuthority {
  const val ENDPOINT = "https://offline-db2b2f5b.invalid/functions/v1/headquarters-pc/hq/v1/mobile-account-login"
  const val ORGANIZATION = "local-only-disabled"
  const val AUDIENCE = "bc-hq-supabase-veakgnjtcidlmqbhxyqq"
  const val ISSUER = "03:60:5C:29:2A:0C:DC:69:48:4B:E5:1C:2F:7F:5D:76:F9:A8:09:ED:C0:B6:77:5E:14:AA:2E:BE:CC:3A:C5:43"

  fun localMatch(scope: StaffFieldBinding, sid: String, proof: MobileWorkspaceProof, reply: JSONObject): Boolean {
    if (scope.customerHome || proof.mode != "store" || reply.opt("sessionId") != sid ||
      reply.opt("storeId") != scope.store || reply.opt("deviceId") != scope.device ||
      reply.opt("realmId") != scope.realm || reply.opt("authorityInstanceId") != scope.authority) return false
    val match = reply.opt("membership") as? String ?: return false
    return proof.memberships.singleOrNull {
      val fields = JSONArray(listOf("BC-FIELD-MEMBER-1",sid,scope.realm,scope.store,scope.device,
        reply.fieldText("staffId"),reply.fieldNumber("authVersion"),reply.fieldText("role"),
        ORGANIZATION,it.storeId,it.accountId,it.authorizationVersion))
      it.role == reply.getString("role") &&
        MobileAccountLoginProtocol.keyHash(PairedHubProtocol.canonicalJson(fields).toByteArray()) == match
    } != null
  }

  fun approved(proof: MobileWorkspaceProof, approvals: List<JSONObject>): JSONObject? {
    if (proof.mode != "store") return null
    return approvals.map { it.getJSONObject("approval") }.singleOrNull { item ->
      val d = item.getJSONObject("destination")
      val m = item.getJSONObject("mapping")
      d.opt("endpoint") == ENDPOINT && d.opt("organizationId") == ORGANIZATION &&
        d.opt("audienceId") == AUDIENCE && d.opt("issuerFingerprint256") == ISSUER &&
        m.opt("organizationId") == ORGANIZATION && proof.memberships.any {
          it.accountId == m.opt("centralAccountId") && it.storeId == m.opt("centralStoreId") &&
          it.role == m.opt("role") && it.authorizationVersion == m.getLong("centralAuthorizationVersion")
        }
    }
  }

  fun localAuthor(profile: PairedHubProtocol.DeviceProfile, approved: JSONObject, proof: JSONObject,
    employee: JSONObject, now: Long): LocalOfflineAuthorization {
    val m = approved.getJSONObject("mapping")
    fieldCheck(m.getString("localStoreId") == profile.storeId && m.opt("localStaffId") == employee.opt("staffId")
      && m.opt("role") == employee.opt("role") && m.getLong("localStaffAuthVersion") == employee.getLong("authVersion"),
      "FIELD_MEMBER_MISMATCH")
    // No ordinary grant, saved login, staff directory or central session is changed.
    val evidence = MobileAccountLoginProtocol.authorEvidence(approved,proof,now)
    val p = proof.getJSONObject("payload")
    return LocalOfflineAuthorization(
      id = MobileAccountLoginProtocol.authorId(approved.getString("approvalId"),p.getString("operationId")),
      resumeSecret = PairedHubProtocol.base64Url(ByteArray(32).also(SecureRandom()::nextBytes)),
      staffId = employee.getString("staffId"), displayName = employee.getString("displayName"),
      role = employee.getString("role"), storeId = profile.storeId, realmId = profile.realmId,
      deviceId = profile.deviceId, issuedAt = p.getString("issuedAt"), authVersion = employee.getLong("authVersion"),
      centralSessionExpiresAt = fieldTime(evidence.getString("expiresAt")), accountProof = evidence)
  }
}

/**
 * An OAuth round trip may temporarily background the app before sign-in.
 * Once a proof has been consumed even one interruption locks the workspace.
 * Proof validity gates entry. Local use is separately bounded to this foreground shift.
 */
internal class MemberWorkspaceGate(private val clock: () -> StaffFieldClock) {
  class Attempt internal constructor(val sid: String, val paired: StaffFieldBinding?, val generation: Long,
    val started: StaffFieldClock) {
    @Volatile var client: MobileWorkspaceLogin? = null
    @Volatile internal var admitted: StaffFieldClock? = null
    @Volatile var proof: MobileWorkspaceProof? = null
      internal set
    @Volatile var fieldId: String? = null
      internal set
    fun expiresAt() = admitted?.wall?.plus(8 * 3600000L) ?: started.wall + 300000L
    fun verified() = proof ?: throw StaffFieldFailure("MEMBER_AUTH_REQUIRED")
  }

  @Volatile private var active: Attempt? = null
  fun occupied() = active != null
  @Synchronized fun start(sid: String, paired: StaffFieldBinding?, generation: Long): Attempt {
    fieldCheck(active == null && paired?.customerHome != true,"FIELD_BUSY")
    return Attempt(sid,paired,generation,clock()).also { active = it }
  }
  fun get(sid: String) = active?.takeIf { it.sid == sid } ?: throw StaffFieldFailure("MEMBER_AUTH_REQUIRED")
  fun check(attempt: Attempt) {
    val now = clock()
    val start = attempt.admitted ?: attempt.started
    val end = attempt.expiresAt()
    fieldCheck(active === attempt && start.boot >= 0 && now.boot == start.boot &&
      now.wall in start.wall until end && now.elapsed - start.elapsed in 0L until (end - start.wall),
      "MEMBER_AUTH_REQUIRED")
  }
  @Synchronized fun admit(attempt: Attempt, proof: MobileWorkspaceProof) {
    check(attempt)
    val stamp = clock()
    fieldCheck(attempt.proof == null && stamp.wall in proof.issuedAt until proof.expiresAt, "MEMBER_AUTH_REQUIRED")
    attempt.admitted = stamp
    attempt.proof = proof
  }
  @Synchronized fun attach(sid: String, fieldId: String, paired: StaffFieldBinding): Attempt {
    val attempt = get(sid)
    check(attempt)
    fieldCheck(attempt.paired == paired && !paired.customerHome && attempt.verified().mode == "store" &&
      attempt.fieldId == null && clock().wall < attempt.verified().expiresAt, "MEMBER_AUTH_REQUIRED")
    attempt.fieldId = fieldId
    return attempt
  }
  @Synchronized fun detach(attempt: Attempt, fieldId: String) {
    if (active === attempt && attempt.fieldId == fieldId) attempt.fieldId = null
  }
  @Synchronized fun release(id: String? = null, owner: Attempt? = null): Attempt? {
    val old = active ?: return null
    if (id != null && id != old.sid || owner != null && owner !== old) return null
    active = null
    return old
  }
  fun closeIfAuthenticated(): Boolean {
    val old = synchronized(this) { active?.takeIf { it.admitted != null }?.let { release(owner = it) } } ?: return false
    old.client?.invalidate()
    return true
  }
  fun dispose() { release()?.client?.invalidate() }
}
