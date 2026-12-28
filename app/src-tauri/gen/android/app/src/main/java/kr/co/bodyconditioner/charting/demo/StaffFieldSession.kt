package kr.co.bodyconditioner.charting.demo

import java.time.Instant
import org.json.JSONArray
import org.json.JSONObject

/** One attempt belongs to a single foreground activity. Closing it does not wait for network I/O. */
internal class StaffFieldGate {
  class Attempt(val id: String, val binding: StaffFieldBinding) {
    @Volatile var session: StaffFieldSession? = null
    @Volatile var abort: (() -> Unit)? = null
    @Volatile var member: MemberWorkspaceGate.Attempt? = null
    @Volatile var detach: (() -> Unit)? = null
  }
  @Volatile private var active: Attempt? = null
  fun occupied() = active != null
  @Synchronized fun acquire(id: String, scope: StaffFieldBinding, open: Boolean): Attempt {
    if (open) {
      fieldCheck(active == null,"FIELD_BUSY")
      active = Attempt(id,scope)
    }
    return active?.takeIf { it.id == id && it.binding == scope } ?: throw StaffFieldFailure("FIELD_ACCESS_DENIED")
  }
  fun check(attempt: Attempt) = fieldCheck(active === attempt)
  @Synchronized fun close(id: String? = null, owner: Attempt? = null) {
    val current = active ?: return
    if (id != null) fieldCheck(current.id == id)
    if (owner != null && owner !== current) return
    active = null
    current.session?.close()
    current.session = null
    current.detach?.invoke()
    current.member = null
    current.abort?.invoke()
  }
}

// Optional member context is native-only. A confirmed local employee and a
// matching site membership are both required before the read-only archive opens.
internal class StaffFieldMember(
  val sid: String,
  val matches: (JSONObject) -> Boolean,
  val openRemote: (JSONObject) -> (JSONObject) -> JSONObject,
  val readArchive: (JSONObject) -> JSONObject,
)

internal class StaffFieldSession(
  private val sid: String,
  private val scope: StaffFieldBinding,
  vault: AssignedChartVault,
  private val clock: () -> StaffFieldClock,
  kdf: String,
  private val validate: () -> Unit,
  private val post: (JSONObject) -> JSONObject,
) {
  private val vault = if (scope.volatileOnly) AssignedChartVault.sessionMemory() else vault
  private val access = StaffFieldAccess(this.vault,scope,clock,kdf,validate)
  @Volatile private var closed = false
  private lateinit var row: JSONObject
  private var ticket: String? = null
  private var member: StaffFieldMember? = null
  private var remote: ((JSONObject) -> JSONObject)? = null
  private val online get() = ticket != null || remote != null
  private var pending: JSONObject? = null
  private var sequence = 0L
  private var stream: String? = null
  private val id get() = row.getString("staffId")
  private val expected get() = scope.expected(id)

  fun close() {
    closed = true
    vault.closeMemory()
  }

  private fun send(body: JSONObject, name: String): JSONObject {
    validate()
    val result = try {
      val privatePath = remote
      if (privatePath != null) {
        fieldCheck(body.opt("action") == "exchange")
        privatePath(body.getJSONObject("request"))
      } else post(body.put("contractVersion",if (scope.localAssigned) 2 else 1).put("realmId",scope.realm).put("storeId",scope.store)
        .put("deviceId",scope.device).put("syntheticDataOnly",!scope.localAssigned)
        .put("realCustomerDataAllowed",scope.localAssigned).put("sessionId",sid))
    } catch (error: StaffFieldFailure) {
      validate()
      if (error.code in setOf("ASSIGNED_CHART_DENIED","DEVICE_REVOKED","FIELD_ACCESS_DENIED","FIELD_LOGIN_FAILED","PIN_LOCKED")) {
        access.deny(name,error.code == "DEVICE_REVOKED")
      }
      throw error
    }
    validate()
    fieldCheck(result.opt("ok") == true && result.opt("realmId") == scope.realm &&
      result.opt("storeId") == scope.store && result.opt("syntheticDataOnly") == !scope.localAssigned &&
      result.opt("realCustomerDataAllowed") == scope.localAssigned)
    return result
  }

  fun open(input: JSONObject, account: StaffFieldMember? = null): JSONObject {
    fieldCheck(!closed && !this::row.isInitialized)
    if (scope.volatileOnly) {
      fieldCheck(scope.localAssigned && account == null)
      fieldCheck(input.opt("local") == false,"FIELD_NOT_PREPARED")
    }
    fieldCheck(input.opt("local") is Boolean && if (account == null) input.length() == 5 && !input.has("workspaceId")
      else input.length() == 6 && input.opt("workspaceId") == account.sid && !scope.customerHome)
    val name = input.fieldText("staffId")
    val pin = input.fieldText("pin",6)
    fieldCheck(pin.matches(Regex("[0-9]{6}")),"FIELD_LOGIN_FAILED")
    if (input.getBoolean("local")) {
      row = access.local(name,pin)
      // A verifier without the matching prepared file must never enable offline use.
      val stored = load().second ?: throw StaffFieldFailure("FIELD_NOT_PREPARED")
      fieldCheck(stored.getString("issuedAt") == row.getString("assignedAt") &&
        stored.getString("expiresAt") == row.getString("assignedUntil"),"FIELD_NOT_PREPARED")
      if (account != null) remote = account.openRemote(row)
    } else {
      val request = JSONObject().put("action","open").put("staffId",name).put("pin",pin)
      if (account != null) request.put("member",true)
      val sent = clock()
      val reply = send(request,name)
      fieldCheck(reply.opt("sessionId") == sid && reply.opt("deviceId") == scope.device &&
        reply.opt("authorityInstanceId") == scope.authority && reply.opt("fieldVersion") == (if (scope.localAssigned) 2 else 1) &&
        name in listOf(reply.fieldText("staffId"),reply.fieldText("displayName")))
      if (account != null) fieldCheck(account.matches(reply), "FIELD_MEMBER_MISMATCH")
      ticket = reply.fieldText("ticket",43).also { fieldCheck(it.matches(Regex("[A-Za-z0-9_-]{43}"))) }
      row = access.prepare(reply,pin,sent)
    }
    member = account
    return inspect()
  }

  fun current() {
    fieldCheck(!closed)
    validate()
    clock().requireLive(row)
  }

  fun inspect(): JSONObject {
    current()
    val actor = expected.put("id",id).put("displayName",row.getString("displayName"))
      .put("role",row.getString("role"))
    actor.remove("staffId")
    return JSONObject().put("ok",true).put("sessionId",sid).put("actor",actor)
      .put("online",online).put("expiresAt",fieldIso(row.getLong("until")))
      .put("fieldVersion", if (scope.localAssigned) 2 else 1)
  }

  fun exchange(request: JSONObject): JSONObject {
    current()
    fieldCheck(online)
    val list = request.opt("scope") == "assigned-charts-v1"
    val streamId = request.fieldText("sessionId")
    val cursor = request.fieldNumber("sequence")
    val customer = request.fieldText("customerId")
    fieldCheck(streamId.matches(Regex("(?i)[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")))
    fieldCheck(request.opt("version") == 1 && (stream == null || stream == streamId) && cursor > sequence)
    if (list) {
      fieldCheck(customer == "assigned" && request.length() == 5)
    } else {
      fieldCheck(row.getBoolean("ready") && pending == null && request.opt("scope") == "assigned-preview-v1" &&
        request.length() == 6 && request.optJSONArray("records") != null &&
        load().second?.getJSONArray("customers")?.fieldRows()?.any { it.opt("id") == customer } == true)
    }
    stream = streamId
    sequence = cursor
    val result = send(JSONObject().put("action","exchange").put("ticket",ticket).put("request",request),id)
    current()
    if (list) {
      // Once the PC answered, no old snapshot may be opened on parse or write failure.
      access.setReady(row,false)
      pending = null
    }
    fieldCheck(result.opt("staffId") == id && result.opt("version") == 1 && result.opt("sessionId") == streamId &&
      result.opt("customerId") == customer && result.fieldNumber("sequence") == cursor)
    val fields = setOf("ok","version","realmId","storeId","customerId","sessionId","sequence",
      "syntheticDataOnly","realCustomerDataAllowed","staffId") +
      if (list) setOf("issuedAt","expiresAt","customers") else setOf("previews")
    fieldCheck(result.keys().asSequence().toSet() == fields)
    if (!list) fieldCheck(result.optJSONArray("previews")?.length() == 0)
    if (list) {
      val issued = access.localTimestamp(result.fieldText("issuedAt"))
      val proposed = access.localTimestamp(result.fieldText("expiresAt"))
      // A remotely renewed projection cannot renew the Wi-Fi PIN lease.
      val end = if (remote == null) proposed else minOf(proposed,row.getLong("until"))
      val now = clock().wall
      fieldCheck(issued >= row.getLong("issued") && issued <= now && now < end &&
        end <= row.getLong("grantEnd") && result.optJSONArray("customers") != null,"FIELD_LOCAL_EXPIRED")
      // JS refresh and vault CAS must see exactly the same local projection.
      result.put("issuedAt",fieldIso(issued)).put("expiresAt",fieldIso(end))
      pending = result
    }
    return result
  }

  fun archive(request: JSONObject): JSONObject {
    current()
    fieldCheck(online && row.getBoolean("ready") && pending == null && request.opt("action") in setOf("list","read"))
    val account = member ?: throw StaffFieldFailure("FIELD_MEMBER_MISMATCH")
    val result = account.readArchive(request)
    current()
    return result.put("ok",true)
  }

  private val transfers by lazy {
    StaffChartTransfer(this.vault,scope,id,clock,::current,{
      fieldCheck(row.getBoolean("ready") && pending == null)
      val saved = load().second ?: throw StaffFieldFailure("FIELD_NOT_PREPARED")
      fieldCheck(saved.getString("issuedAt") == row.getString("assignedAt") &&
        saved.getString("expiresAt") == row.getString("assignedUntil") &&
        clock().wall < fieldTime(saved.getString("expiresAt")), "FIELD_LOCAL_EXPIRED")
      // Limit even native review to the same visible projection as the editor.
      val customers = saved.getJSONArray("customers")
      val visible = saved.getJSONArray("entries").fieldRows().filter { !it.getBoolean("held") && matches(it,customers) }
      saved.put("entries",JSONArray(visible))
    },{ chartId -> archive(JSONObject().put("action","read").put("id",chartId)).getJSONObject("chart") },
      { request -> send(JSONObject().put("action","exchange").put("ticket",ticket).put("request",request),id) })
  }

  fun transfer(request: JSONObject): JSONObject {
    current()
    fieldCheck(online && pending == null)
    return transfers.perform(request)
  }

  private fun dataSession() = scope.session("charts-" + row.getLong("authVersion"),id,
    row.getString("role"),row.getLong("until"))

  private fun load(): Pair<Long,JSONObject?> {
    val saved = vault.exchange(JSONObject().put("action","read").put("expected",expected),dataSession(),::current)
    val data = if (saved.isNull("content")) null else JSONObject(saved.getString("content"))
    return saved.getLong("version") to data
  }

  private fun equal(a: Any?, b: Any?) = PairedHubProtocol.canonicalJson(a) == PairedHubProtocol.canonicalJson(b)

  // The JS editor adds an empty originals array and normalizes absent visit IDs.
  private fun customersOf(list: JSONObject): JSONArray {
    val customers = JSONArray(list.getJSONArray("customers").toString())
    customers.fieldRows().forEach { customer ->
      customer.getJSONArray("charts").fieldRows().forEach { chart ->
        if (!chart.has("visitId")) chart.put("visitId",JSONObject.NULL)
        chart.getJSONObject("payload").optJSONObject("document")?.put("originals",JSONArray())
      }
    }
    return customers
  }

  private fun matches(entry: JSONObject, customers: JSONArray): Boolean {
    val customer = customers.fieldRows().singleOrNull { it.opt("id") == entry.opt("customerId") } ?: return false
    val visit = entry.opt("visitId")
    val visits = customer.getJSONArray("visitIds")
    if (visit != JSONObject.NULL && (0 until visits.length()).none { visits.get(it) == visit }) return false
    val chart = customer.getJSONArray("charts").fieldRows().firstOrNull { it.opt("id") == entry.opt("id") }
    val revision = entry.getLong("baseRevision")
    if (revision == 0L) return chart == null && (visit != JSONObject.NULL || customer.isNull("visitId"))
    return chart != null && chart.getLong("revision") == revision && chart.opt("visitId") == visit
  }

  fun document(request: JSONObject): JSONObject {
    current()
    fieldCheck(equal(request.opt("expected"),expected))
    val (version,old) = load()
    val list = pending
    val ready = row.getBoolean("ready")
    val customers = when {
      list != null -> customersOf(list)
      ready -> old!!.getJSONArray("customers")
      else -> JSONArray()
    }
    val saved = old?.getJSONArray("entries")?.fieldRows().orEmpty()
    val (visible,quarantine) = saved.partition { entry ->
      !entry.getBoolean("held") && matches(entry,customers) && (list == null ||
        old!!.getJSONArray("customers").fieldRows().any { previous ->
          previous.opt("id") == entry.opt("customerId") && matches(entry,JSONArray().put(previous)) &&
            customers.fieldRows().any { next -> next.opt("id") == previous.opt("id") &&
              equal(previous.getJSONArray("charts").fieldRows().find { it.opt("id") == entry.opt("id") },
                next.getJSONArray("charts").fieldRows().find { it.opt("id") == entry.opt("id") }) }
        })
    }
    val issued = list?.getString("issuedAt") ?: if (ready) row.getString("assignedAt") else Instant.EPOCH.toString()
    // The JS refresh first reads the current CAS version. Its empty projection
    // needs ordered timestamps, but must never constitute a live assignment.
    val expiry = list?.getString("expiresAt") ?: if (ready) row.getString("assignedUntil") else Instant.ofEpochMilli(1).toString()
    if (list != null) fieldCheck(clock().wall < fieldTime(expiry),"FIELD_LOCAL_EXPIRED")
    val view = JSONObject().put("schema",1).put("expected",expected).put("issuedAt",issued)
      .put("expiresAt",expiry).put("customers",customers).put("entries",JSONArray(visible))
    if (request.opt("action") == "read") {
      fieldCheck(request.length() == 2)
      return JSONObject().put("ok",true).put("version",version)
        .put("content",if (version == 0L) JSONObject.NULL else view.toString())
    }
    fieldCheck((ready || list != null) && request.opt("action") == "write" && request.length() == 4)
    val raw = request.opt("content") as? String ?: throw StaffFieldFailure(AssignedChartVault.INVALID)
    fieldCheck(raw.toByteArray().size <= 1572864,AssignedChartVault.INVALID)
    val incoming = JSONObject(raw)
    val entries = incoming.getJSONArray("entries")
    if (list != null) fieldCheck(equal(entries,view.getJSONArray("entries")))
    fieldCheck(equal(incoming.put("entries",JSONArray()),view.put("entries",JSONArray())))
    val ids = mutableSetOf<String>()
    entries.fieldRows().forEach {
      val body = it.getJSONObject("content")
      fieldCheck(it.keys().asSequence().toSet() == setOf("id","customerId","visitId","at","date",
        "baseRevision","content","pendingDrawingText","held") && it.opt("held") == false &&
        it.opt("pendingDrawingText") is String && body.length() == 2 &&
        body.optJSONArray("blocks") != null && body.optJSONObject("drawings") != null &&
        ids.add(it.fieldText("id")) && matches(it,customers))
    }
    quarantine.forEach {
      fieldCheck(ids.add(it.fieldText("id")),AssignedChartVault.CONFLICT)
      entries.put(it.put("held",true))
    }
    val commit = JSONObject(request.toString()).put("content",incoming.put("entries",entries).toString())
    val output = vault.exchange(commit,dataSession(),::current)
    if (list != null) {
      row.put("assignedAt",issued).put("assignedUntil",expiry)
      access.setReady(row,true,fieldTime(expiry))
      pending = null
    }
    return output.put("content",raw)
  }
}

