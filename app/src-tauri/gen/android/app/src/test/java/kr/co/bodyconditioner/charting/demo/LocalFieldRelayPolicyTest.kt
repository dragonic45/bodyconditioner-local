package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec

class LocalFieldRelayPolicyTest {
  private val policy = LocalFieldRelayPolicy
  private val profile = PairedHubProtocol.DeviceProfile("https://pc.invalid", "demo-paired-fold",
    "fixture", "pin-hash", "tablet", "store")
  private val binding = StaffFieldBinding(profile.realmId,profile.storeId,profile.deviceId,
    profile.spkiSha256,"authority",9L,true,localAssigned=true,volatileOnly=true)
  private val owner = StaffFieldGate.Attempt("session",binding)
  private fun body() = JSONObject().put("action","open").put("contractVersion",2).put("sessionId",owner.id)
    .put("deviceId",profile.deviceId).put("realmId",profile.realmId).put("storeId",profile.storeId)
    .put("syntheticDataOnly",false).put("realCustomerDataAllowed",true)
    .put("staffId","test-user").put("pin","0".repeat(6))
  private fun route() = JSONObject().put("url","wss://relay.invalid/charting-relay/v1")
    .put("route","a".repeat(32)).put("key","c".repeat(64))
  private fun denied(block: () -> Unit) { assertThrows(StaffFieldFailure::class.java) { block() } }

  @Test fun deviceOnlyFieldCalls() {
    policy.requireRequest(policy.PATH,owner,body(),profile)
    for (path in listOf("/staff/v1/field","/staff/v2/field?extra","/auth/v1/login","/charts/v1/live","/"))
      denied { policy.requireRequest(path,owner,body(),profile) }
    for (key in listOf("deviceId","realmId","storeId","sessionId","contractVersion","requestActorId","member","relay"))
      denied { policy.requireRequest(policy.PATH,owner,body().put(key,"wrong"),profile) }
    denied { policy.requireRequest(policy.PATH,owner,body(),profile.copy(spkiSha256="other")) }
    denied { policy.requireRequest(policy.PATH,StaffFieldGate.Attempt(owner.id,binding.copy(localAssigned=false)),body(),profile) }
    val exchange = body().apply { remove("staffId");remove("pin") }.put("ticket","ticket").put("action","exchange")
    for (scope in listOf("assigned-charts-v1","assigned-preview-v1","assigned-import-v1"))
      policy.requireRequest(policy.PATH,owner,exchange.put("request",JSONObject().put("scope",scope)),profile)
    denied { policy.requireRequest(policy.PATH,owner,exchange.put("request",JSONObject().put("scope","all")),profile) }
    denied { policy.requireRequest(policy.PATH,owner,exchange.put("pin","unused"),profile) }
  }

  @Test fun onlyLanOpenCanProposeAChangeAndSecretsAreStripped() {
    for (lan in listOf(true,false)) for (success in listOf(true,false)) {
      val reply = JSONObject().put("ok",success).put("relay",route())
      val accepted = policy.take(reply,lan)
      assertEquals(lan && success,accepted != null)
      assertFalse(reply.has("relay"))
      assertFalse(reply.toString().contains("relay.invalid"))
      assertFalse(accepted?.route.toString().contains("relay.invalid"))
    }
    assertNull(policy.take(JSONObject().put("ok",true),true))
    val disabled = JSONObject().put("ok",true).put("relay",JSONObject.NULL)
    assertNull(policy.take(disabled,true)!!.route)
    assertFalse(disabled.has("relay"))
    assertNull(policy.take(disabled.put("relay",JSONObject.NULL),false))
  }

  @Test fun noLooseOriginOrCredentialParsing() {
    for (url in listOf("ws://relay.invalid/charting-relay/v1","wss://x@relay.invalid/charting-relay/v1",
      "wss://relay.invalid/charting-relay/v1?z","wss://relay.invalid/charting-relay/v1#x",
      "wss://relay.invalid:123/charting-relay/v1","wss://relay.invalid/other","wss://localhost/charting-relay/v1")) {
      val response = JSONObject().put("ok",true).put("relay",route().put("url",url))
      denied { policy.take(response,true) }
      assertFalse(response.has("relay"))
    }
    for (invalid in listOf(route().put("key","a"),route().put("route","A".repeat(32)),route().put("pin",true),true,17)) {
      val response = JSONObject().put("ok",true).put("relay",invalid)
      denied { policy.take(response,true) }
      assertFalse(response.has("relay"))
    }
  }

  @Test fun syntheticRouteCannotBeReusedAcrossRegistrationOrSigningScope() {
    fun aad(p: PairedHubProtocol.DeviceProfile=profile, authority: String="authority",
            registration: String="epoch", signer: String="testSigner") = policy.scope(p,authority,registration,signer)
    val key = KeyGenerator.getInstance("AES").apply { init(128) }.generateKey()
    val enc = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE,key);updateAAD(aad()) }
    val plain = route().toString().toByteArray()
    val sealed = enc.doFinal(plain)
    fun read(scope: ByteArray) = Cipher.getInstance("AES/GCM/NoPadding").run {
      init(Cipher.DECRYPT_MODE,key,GCMParameterSpec(128,enc.iv));updateAAD(scope);doFinal(sealed)
    }
    assertArrayEquals(plain,read(aad()))
    for (scope in listOf(aad(profile.copy(deviceId="other")),aad(profile.copy(storeId="other")),
      aad(profile.copy(realmId="other")),aad(profile.copy(spkiSha256="other")),aad(authority="changed"),
      aad(registration="changed"),aad(signer="changed"))) {
      assertThrows(java.security.GeneralSecurityException::class.java) { read(scope) }
    }
  }

  @Test fun onlyAnExplicitLanOpenIsProvisionedBeforeSigning() {
    val lan = body()
    assertTrue(policy.prepareRequest(policy.PATH,owner,lan,profile,false))
    assertEquals(true,lan.opt("provisionRelay"))
    assertEquals(body().length()+1,lan.length())
    val remote = body()
    val old = remote.toString()
    assertFalse(policy.prepareRequest(policy.PATH,owner,remote,profile,true))
    assertEquals(old,remote.toString())
    for (cell in listOf(true,false)) {
      denied { policy.prepareRequest(policy.PATH,owner,body().put("provisionRelay",true),profile,cell) }
      val exchange = body().apply { remove("staffId");remove("pin") }.put("ticket","ticket")
        .put("action","exchange").put("request",JSONObject().put("scope","assigned-preview-v1"))
      assertFalse(policy.prepareRequest(policy.PATH,owner,exchange,profile,cell))
      assertFalse(exchange.has("provisionRelay"))
    }
  }

  @Test fun refuseAmbiguousOrUnverifiedCellularAndNeverProvisionViaVpn() {
    for (explicit in listOf(false,true)) {
      assertTrue(policy.useRelay(explicit,true,false,false,true))
      denied { policy.useRelay(explicit,true,true,false,true) }
      denied { policy.useRelay(explicit,true,false,false,false) }
      denied { policy.useRelay(explicit,false,true,true,true) }
      denied { policy.useRelay(explicit,true,false,true,true) }
    }
    assertFalse(policy.useRelay(false,false,true,false,false))
    assertFalse(policy.useRelay(false,false,false,false,false))
  }

  @Test fun hotspotRequiresExplicitVerifiedInternetAndCannotFallBackToLan() {
    assertFalse(policy.useRelay(false,false,true,false,true))
    assertTrue(policy.useRelay(true,false,true,false,true))
    denied { policy.useRelay(true,false,true,false,false) }
    denied { policy.useRelay(true,false,false,false,true) }
    denied { policy.useRelay(true,false,false,false,false) }
    val request = body()
    assertFalse(policy.prepareRequest(policy.PATH,owner,request,profile,policy.useRelay(true,false,true,false,true)))
    assertFalse(request.has("provisionRelay"))
    denied { policy.requireRequest(policy.PATH,owner,body().put("viaRelay",true),profile) }
  }

  @Test fun relayChoiceOnlyOnLocalBuildOnlineStaffOpenAndNotCarriedToNextSession() {
    fun fresh() = JSONObject().put("action","open").put("sessionId","fixture").put("local",false)
      .put("staffId","test").put("pin","0".repeat(6))
    fun explicit() = fresh().put("viaRelay",true)
    val first = explicit()
    assertTrue(policy.takeChoice(first,true))
    assertFalse(first.has("viaRelay"))
    assertEquals(5,first.length())
    assertFalse(policy.takeChoice(fresh(),true))
    denied { policy.takeChoice(explicit(),false) }
    denied { policy.takeChoice(explicit().put("local",true),true) }
    for (v in listOf(false,JSONObject.NULL,"true",1)) denied { policy.takeChoice(fresh().put("viaRelay",v),true) }
    for (key in listOf("workspaceId","relay","url","key","route","provisionRelay"))
      denied { policy.takeChoice(explicit().put(key,"bad"),true) }
    for (other in listOf("inspect","exchange","transfer","vault","close","archive","customer-lobby"))
      denied { policy.takeChoice(explicit().put("action",other),true) }
    denied { policy.takeChoice(explicit().apply { remove("pin") }.put("url","bad"),true) }
  }
}
