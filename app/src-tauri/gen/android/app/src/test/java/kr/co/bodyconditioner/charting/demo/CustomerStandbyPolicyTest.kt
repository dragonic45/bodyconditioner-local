package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CustomerStandbyPolicyTest {
  private class Memory : CustomerSignatureHandoffPolicy.Persistence {
    var marker: String? = null
    var mode = "save"
    var writes = 0
    override fun read() = marker
    override fun commit(value: String?): Boolean {
      writes++
      if (mode == "save") marker = value
      return mode != "reject"
    }
  }

  private val disk = Memory()
  private val policy = CustomerSignatureHandoffPolicy(disk)
  private val binding = CustomerSignatureHandoffPolicy.Binding("demo-test", "store", "handset", "test-pin")
  private val nonce = "00000000-0000-4000-8000-000000000003"
  private fun request() = JSONObject().put("action", "customer-standby").put("requestId", nonce)
  private fun data() = JSONObject().put("requestId", nonce).put("customerHome", true)
    .put("customerOnly", true).put("handoff", JSONObject.NULL).put("state", "standby")
  private fun envelope(body: JSONObject = data()) = JSONObject().put("ok", true).put("contractVersion", 1)
    .put("realmId", binding.realmId).put("storeId", binding.storeId).put("deviceId", binding.deviceId)
    .put("devicePresentationSupported", true).put("data", body)
  private fun reserve() = policy.reserveStandby(binding, request())
  private fun denied(block: () -> Unit) {
    assertThrows(RuntimeException::class.java) { block() }
  }

  @Test fun requestIsExactAndTyped() {
    assertEquals("customer-standby", CustomerSignatureHandoffPolicy.validateMobileRequest(request()))
    val bad = listOf<Any>(true, 13, JSONObject.NULL, "", "  " + nonce, nonce + "\n", nonce.drop(1), "not-a-uuid")
    bad.forEach { denied { policy.reserveStandby(binding, request().put("requestId", it)) } }
    for (name in listOf("actorId", "requestActorId", "requestAuthGrantId", "role", "payload", "id", "customerOnly"))
      denied { policy.reserveStandby(binding, request().put(name, true)) }
    denied { policy.reserveStandby(binding, JSONObject().put("action","customer-standby")) }
    denied { policy.reserveStandby(binding, JSONObject().put("action","status")) }
    assertFalse(policy.active())
    assertEquals(0, disk.writes)
  }

  @Test fun onlyTheVerifiedFiveFieldReplyCanCommit() {
    val a = reserve()
    data().keys().asSequence().toList().forEach { key ->
      val body = data().apply { remove(key) }
      denied { policy.acceptStandby(a, binding, envelope(body)) }
    }
    listOf(data().put("customerHome", "true"), data().put("customerOnly", false),
      data().put("customerOnly","true"), data().put("handoff", JSONObject()), data().put("state","queued"),
      data().put("requestId", nonce.dropLast(1) + "4"), data().put("customerHandoffActive", true),
      data().put("document", JSONObject())).forEach { body ->
      denied { policy.acceptStandby(a, binding, envelope(body)) }
    }
    for (key in listOf("ok","deviceId","storeId","realmId","contractVersion","data"))
      denied { policy.acceptStandby(a, binding, envelope().put(key, "invalid")) }
    denied { policy.acceptStandby(a, binding, envelope().put("contractVersion","1")) }
    denied { policy.acceptStandby(a, binding, envelope().put("actorId","other")) }
    denied { policy.acceptStandby(a, binding, envelope().put("devicePresentationSupported","true")) }
    denied { policy.acceptStandby(a, binding.copy(spkiSha256="replacement"), envelope()) }
    assertEquals(0, disk.writes)
    assertFalse(policy.active())
  }

  @Test fun simultaneousRequestsAndLateResponsesCannotReplaceAnAttempt() {
    val first = reserve()
    denied { reserve() }
    denied { policy.begin(binding, "other") }
    policy.cancelStandby(first)
    val retry = reserve()
    policy.cancelStandby(first)
    denied { policy.acceptStandby(first, binding, envelope()) }
    assertFalse(policy.active())
    policy.acceptStandby(retry, binding, envelope())
    denied { policy.acceptStandby(retry, binding, envelope()) }
    assertEquals(1, disk.writes)
  }

  @Test fun nonPresentingPcStillRequiresTheSameHomeAndNoExtraAuthority() {
    val response = envelope().apply { remove("devicePresentationSupported") }
    val data = policy.acceptStandby(reserve(), binding, response)
    assertTrue(data.getBoolean("customerHandoffActive"))
    assertTrue(policy.customerHome())
    denied { policy.requireStaffEntry() }
  }

  @Test fun lostReplyCanBeRetriedButCancelledAttemptCannotTakeOverAnExistingDocument() {
    val lost = reserve()
    policy.cancelStandby(lost)
    assertFalse(policy.active())
    policy.begin(binding, "existing")
    denied { policy.acceptStandby(lost, binding, envelope()) }
    denied { reserve() }
    policy.requireSubmission(binding, "existing")
    assertFalse(policy.customerOnly())
  }

  @Test fun failedOrUnobservablePersistenceNeverAcknowledgesStandby() {
    for (mode in listOf("reject","ignored")) {
      disk.mode = mode
      val a = reserve()
      denied { policy.acceptStandby(a, binding, envelope()) }
      assertFalse(policy.active())
    }
    disk.mode = "save"
    assertTrue(policy.acceptStandby(reserve(), binding, envelope()).getBoolean("customerHandoffActive"))
  }

  @Test fun durableCustomerHomeSurvivesRestartAndLostClientAcknowledgement() {
    val received = policy.acceptStandby(reserve(), binding, envelope())
    assertEquals(6, received.length())
    assertTrue(received.getBoolean("customerHandoffActive"))
    assertTrue(received.getBoolean("customerHome") && received.getBoolean("customerOnly"))
    assertTrue(received.has("handoff") && received.isNull("handoff"))
    assertFalse(disk.marker!!.contains(nonce))
    val restart = CustomerSignatureHandoffPolicy(disk)
    restart.requireCustomerHome(binding)
    restart.requireTerminalLedgerHome(binding)
    denied { restart.requireStaffEntry() }
    denied { restart.requireCustomerHome(binding.copy(deviceId="other")) }
    denied { restart.requireSubmission(binding, "null") }
    denied { reserve() }
    assertEquals(1, restart.statusRequest(binding).length())
    val status = restart.acceptVerifiedStatus(binding, envelope(JSONObject().put("handoff", JSONObject.NULL)))
    assertTrue(status.getBoolean("customerHome"))
    denied { restart.requireStaffEntry() }
  }

  @Test fun preTransitionPollCannotReplaceStandbyWithAnOldSurvey() {
    val before = policy.standbyRevision()
    policy.acceptStandby(reserve(), binding, envelope())
    val stale = JSONObject().put("handoff", JSONObject().put("id","old").put("state","prepared"))
    denied { policy.acceptVerifiedStatus(binding, envelope(stale), null, before) }
    policy.requireCustomerHome(binding)
    assertEquals(1, disk.writes)
  }

  @Test fun existingCustomerHomeStillRequiresAnActiveHandoffAndMatchedEnd() {
    val req = JSONObject().put("id","survey").put("action","customer-home").put("requestId",nonce)
    val end = data().put("state","ended").put("id","survey")
    denied { policy.prepareCustomerHome(binding,"survey") }
    denied { policy.acceptCustomerHome(binding,req,envelope(end)) }
    policy.begin(binding,"survey")
    policy.prepareCustomerHome(binding,"survey")
    denied { policy.acceptCustomerHome(binding,req,envelope(data())) }
    policy.requireSubmission(binding,"survey")
    assertTrue(policy.acceptCustomerHome(binding,req,envelope(end)).getBoolean("customerHome"))
    denied { policy.requireStaffEntry() }
  }
}
