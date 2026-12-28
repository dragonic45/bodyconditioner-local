package kr.co.bodyconditioner.charting.demo

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.UUID
import javax.crypto.KeyGenerator

class StaffFieldVolatileTest {
  private val scope = StaffFieldBinding("realm","store","device","pinHash","authority",1,true,
    localAssigned = true, volatileOnly = true)
  private val sid = UUID.randomUUID().toString()
  private val stream = UUID.randomUUID().toString()
  private val now = System.currentTimeMillis()
  private var clock = StaffFieldClock(now,100,1)
  private val expected = scope.expected("staff")
  private val blocked = AssignedChartVault({ error("disk") }, { _,_ -> error("keystore") })
  private val calls = mutableListOf<String>()
  private fun input(local: Boolean = false) = JSONObject().put("action","open").put("sessionId",sid)
    .put("local",local).put("staffId","staff").put("pin","123456")

  private fun pc(body: JSONObject): JSONObject {
    val action = body.getString("action")
    calls.add(action)
    val reply = JSONObject().put("ok",true).put("realmId",scope.realm).put("storeId",scope.store)
      .put("realCustomerDataAllowed",true).put("syntheticDataOnly",false).put("staffId","staff")
    if (action == "open") {
      if (body.getString("pin") != "123456") throw StaffFieldFailure("FIELD_LOGIN_FAILED")
      return reply.put("sessionId",sid).put("deviceId",scope.device).put("authorityInstanceId",scope.authority)
        .put("fieldVersion",2).put("ticket","a".repeat(43)).put("displayName","staff")
        .put("role","therapist").put("authVersion",1).put("issuedAt",fieldIso(now))
        .put("expiresAt",fieldIso(now+28_800_000))
    }
    val req = body.getJSONObject("request")
    reply.put("version",1).put("sessionId",req.get("sessionId")).put("sequence",req.get("sequence"))
      .put("customerId",req.get("customerId"))
    return when (req.getString("scope")) {
      "assigned-charts-v1" -> reply.put("issuedAt",fieldIso(now)).put("expiresAt",fieldIso(now+28_800_000))
        .put("customers",JSONArray().put(JSONObject().put("id","customer").put("name","customer")
          .put("visitId","visit").put("visitIds",JSONArray().put("visit")).put("charts",JSONArray())))
      "assigned-preview-v1" -> reply.put("previews",JSONArray())
      "assigned-import-v1" -> {
        val id = req.getString("transferId")
        val commit = req.getString("action") == "commit"
        calls.add(req.getString("action"))
        reply.put("visitId","visit").put("transferId",id).put("state",if (commit) "committed" else "absent")
          .put("recordId",if (commit) "CHART-DOC-" + id else JSONObject.NULL)
      }
      else -> error("unexpected request")
    }
  }

  private fun session(binding: StaffFieldBinding = scope, vault: AssignedChartVault = blocked) =
    StaffFieldSession(sid,binding,vault,{clock},"PBKDF2WithHmacSHA256",{},::pc)

  private fun read(s: StaffFieldSession) = s.document(JSONObject().put("expected",expected).put("action","read"))
  private fun write(s: StaffFieldSession, version: Long, content: JSONObject) =
    s.document(JSONObject().put("expected",expected).put("action","write").put("version",version)
      .put("content",content.toString()))
  private fun fetch(s: StaffFieldSession) {
    val reply = s.exchange(JSONObject().put("scope","assigned-charts-v1").put("version",1)
      .put("customerId","assigned").put("sessionId",stream).put("sequence",1))
    val content = JSONObject().put("schema",1).put("expected",expected).put("issuedAt",reply.get("issuedAt"))
      .put("expiresAt",reply.get("expiresAt")).put("customers",reply.get("customers")).put("entries",JSONArray())
    write(s,read(s).getLong("version"),content)
  }

  @Test fun sharedDeviceRequiresOnlinePinWithoutAccessingPreviousFiles() {
    val failure = assertThrows(StaffFieldFailure::class.java) { session().open(input(true)) }
    assertEquals("FIELD_NOT_PREPARED",failure.code)
    assertTrue(calls.isEmpty())
    assertThrows(StaffFieldFailure::class.java) { session().open(input().put("pin","000000")) }
    assertEquals(listOf("open"),calls)
    val s = session()
    assertTrue(s.open(input()).getBoolean("online"))
    fetch(s)
    assertEquals(1L,read(s).getLong("version"))
    val next = session()
    next.open(input())
    assertEquals(0L,read(next).getLong("version"))
  }

  @Test fun memoryDraftSupportsPreviewAndConfirmedTransferUntilGateCloses() {
    val gate = StaffFieldGate()
    val owner = gate.acquire(sid,scope,true)
    val s = session()
    owner.session = s
    s.open(input())
    fetch(s)
    val content = JSONObject(read(s).getString("content"))
    val body = JSONObject().put("blocks",JSONArray().put(JSONObject().put("text","synthetic")))
      .put("drawings",JSONObject())
    content.getJSONArray("entries").put(JSONObject().put("id","draft").put("customerId","customer")
      .put("visitId","visit").put("at",fieldIso(now)).put("date","2026-01-01").put("baseRevision",0)
      .put("pendingDrawingText","").put("held",false).put("content",body))
    write(s,1,content)
    assertThrows(AssignedChartVault.Failure::class.java) { write(s,1,content) }
    s.exchange(JSONObject().put("version",1).put("scope","assigned-preview-v1").put("sessionId",stream)
      .put("sequence",2).put("customerId","customer").put("records",JSONArray()))
    val review = s.transfer(JSONObject().put("action","review").put("source","draft").put("id","draft")
      .put("customerId","customer").put("visitId","visit"))
    assertEquals("ready",review.getString("state"))
    val result = s.transfer(JSONObject().put("action","commit").put("reviewId",review.getString("reviewId"))
      .put("confirmed",true))
    assertEquals("committed",result.getString("state"))
    assertEquals(1,calls.count { it == "commit" })
    gate.close(sid)
    assertThrows(StaffFieldFailure::class.java) { read(s) }
    assertThrows(StaffFieldFailure::class.java) { s.inspect() }
    assertFalse(gate.occupied())
  }

  @Test fun personalDeviceRetainsOfflineLeaseAndSharedSessionCannotOverwriteIt() {
    val files = mutableMapOf<String,ByteArray>()
    val key = KeyGenerator.getInstance("AES").generateKey()
    val vault = AssignedChartVault({ tag -> object : AssignedChartVault.Blob {
      override fun read() = files[tag]
      override fun write(bytes: ByteArray) { files[tag] = bytes }
    } }, { _,_ -> key })
    val personal = scope.copy(volatileOnly = false,customerHome = false)
    val first = session(personal,vault)
    first.open(input())
    fetch(first)
    first.close()
    val before = files.toMap()
    val shared = session(scope,vault)
    shared.open(input())
    fetch(shared)
    shared.close()
    assertEquals(before,files)
    val offline = session(personal,vault)
    assertFalse(offline.open(input(true)).getBoolean("online"))
    assertEquals(1L,read(offline).getLong("version"))
    clock = clock.copy(wall=now+28_800_000,elapsed=28_800_100)
    assertThrows(StaffFieldFailure::class.java) { offline.inspect() }
  }
}
