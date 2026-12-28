package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject

/** Only a device/PC binding is durable. Documents, choices and ink stay in memory. */
internal class CustomerSignatureHandoffPolicy(private val persistence: Persistence) {
  interface Persistence {
    fun read(): String?
    fun commit(value: String?): Boolean
  }
  data class Binding(val realmId: String, val storeId: String, val deviceId: String, val spkiSha256: String) {
    fun json() = JSONObject().put("realmId", realmId).put("storeId", storeId).put("deviceId", deviceId).put("spkiSha256", spkiSha256)
  }

  @Synchronized fun active(): Boolean = persistence.read() != null

  @Synchronized fun customerOnly(): Boolean = persistence.read()?.let { JSONObject(it).optBoolean("customerOnly") } == true
  @Synchronized fun customerHome(): Boolean = customerOnly() && persistence.read()?.let { JSONObject(it).optBoolean("home") } == true

  // Process-local ownership only. A pending PC call must never reopen a staff
  // screen, create a document or replace another owner's handoff.
  class Standby(val binding: Binding, val requestId: String, val action: String) {
    fun body(actor: String?, grant: String?): JSONObject {
      val result = JSONObject().put("contractVersion", 1).put("realmId", binding.realmId)
        .put("storeId", binding.storeId).put("deviceId", binding.deviceId)
        .put("request", JSONObject().put("action", action).put("requestId", requestId))
      if (action == "customer-lobby") {
        require(actor == null && grant == null) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        return result
      }
      require(action == "customer-standby" && !actor.isNullOrBlank() && !grant.isNullOrBlank()) { "AUTH_REQUIRED" }
      return result.put("requestActorId", actor).put("requestAuthGrantId", grant)
    }
  }
  private var pendingStandby: Standby? = null
  private var standbyRevision = 0L
  @Synchronized fun standbyRevision(): Long = standbyRevision

  @Synchronized fun reserveStandby(binding: Binding, request: JSONObject): Standby {
    val action = validateMobileRequest(request)
    require(action == "customer-standby" || action == "customer-lobby") { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
    requireStaffEntry()
    check(pendingStandby == null) { "CUSTOMER_SIGNATURE_HANDOFF_ACTIVE" }
    return Standby(binding, request.getString("requestId"), action).also { pendingStandby = it }
  }

  @Synchronized fun cancelStandby(attempt: Standby) {
    if (pendingStandby === attempt) pendingStandby = null
  }

  @Synchronized fun requireStandby(attempt: Standby, binding: Binding) {
    check(pendingStandby === attempt && binding == attempt.binding) { "CUSTOMER_SIGNATURE_HANDOFF_CHANGED" }
    requireStaffEntry()
  }

  @Synchronized fun acceptStandby(attempt: Standby, binding: Binding, response: JSONObject): JSONObject {
    requireStandby(attempt, binding)
    val data = validateEnvelope(binding, response)
    require(response.keys().asSequence().all { it in standbyEnvelope } &&
      (!response.has("devicePresentationSupported") || response.opt("devicePresentationSupported") == true) &&
      response.opt("contractVersion") == 1 && response.opt("realmId") == binding.realmId &&
      response.opt("storeId") == binding.storeId && response.opt("deviceId") == binding.deviceId &&
      data.keys().asSequence().toSet() == setOf("requestId", "customerHome", "customerOnly", "handoff", "state") &&
      data.opt("requestId") == attempt.requestId && data.opt("customerHome") == true && data.opt("customerOnly") == true &&
      data.isNull("handoff") && data.opt("state") == "standby") { "INVALID_CUSTOMER_SIGNATURE_RESPONSE" }
    // Only the durable customer boundary survives a lost JS reply or process death.
    pendingStandby = null
    standbyRevision++
    save(binding, null, true)
    requireCustomerHome(binding)
    return JSONObject(data.toString()).put("customerHandoffActive", true)
  }

  private fun save(binding: Binding, id: String?, terminal: Boolean) {
    check(persistence.commit(JSONObject().put("version", 1).put("binding", binding.json())
      .put("id", id ?: JSONObject.NULL).put("customerOnly", terminal).put("home", terminal && id == null).toString())) {
      "CUSTOMER_SIGNATURE_HANDOFF_STORAGE_FAILED"
    }
  }

  @Synchronized fun prepareCustomerHome(binding: Binding, id: String) {
    requireSubmission(binding, id)
    // Persist the customer-only boundary before the network request. A lost
    // reply, process restart or a remote end cannot reveal staff screens.
    save(binding, id, true)
  }

  @Synchronized fun requireCustomerHome(binding: Binding) {
    requireBinding(binding)
    check(customerHome()) { "CUSTOMER_SIGNATURE_HANDOFF_REQUIRED" }
  }

  @Synchronized fun requireCustomerTerminal(binding: Binding) {
    requireBinding(binding)
    check(active() && customerOnly()) { "CUSTOMER_SIGNATURE_CUSTOMER_ONLY_REQUIRED" }
  }

  @Synchronized fun requireTerminalLedgerHome(binding: Binding) {
    requireCustomerTerminal(binding)
    requireCustomerHome(binding)
  }

  @Synchronized fun acceptTerminalLedgerResponse(binding: Binding, request: JSONObject, response: JSONObject): JSONObject {
    requireTerminalLedgerHome(binding)
    val data = validateEnvelope(binding, response)
    require(data.optString("requestId") == request.getString("requestId")) { "INVALID_CUSTOMER_SIGNATURE_RESPONSE" }
    return JSONObject(data.toString()).put("customerHandoffActive", true).put("customerOnly", true).put("customerHome", true)
  }

  @Synchronized fun acceptTerminalResponse(binding: Binding, request: JSONObject, response: JSONObject): JSONObject {
    requireCustomerTerminal(binding)
    val data=validateEnvelope(binding,response)
    require(data.optString("requestId")==request.getString("requestId")) { "INVALID_CUSTOMER_SIGNATURE_RESPONSE" }
    val action=request.getString("action")
    if(action=="terminal-cancel") {
      requireSubmission(binding,request.getString("id"))
      require(data.optString("id")==request.getString("id") && data.opt("closed")==true) { "INVALID_CUSTOMER_SIGNATURE_RESPONSE" }
      save(binding,null,true)
      return JSONObject(data.toString()).put("handoff",JSONObject.NULL).put("customerHandoffActive",true).put("customerOnly",true).put("customerHome",true)
    }
    if(action=="terminal-end") {
      requireCustomerHome(binding)
      require(data.opt("closed")==true) { "INVALID_CUSTOMER_SIGNATURE_RESPONSE" }
      return JSONObject(data.toString()).put("handoff",JSONObject.NULL).put("customerHandoffActive",true).put("customerOnly",true).put("customerHome",true)
    }
    require(data.optString("state") in setOf("queued","processing","complete","failed")) { "INVALID_CUSTOMER_SIGNATURE_RESPONSE" }
    val result=data.optJSONObject("result")
    if(data.optString("state")=="complete" && result?.optString("state")=="prepared" && result.optJSONObject("document")!=null) {
      val document=result.getJSONObject("document")
      require(validId(result.optString("id")) && result.optString("state")=="prepared" && document.optString("kind")=="ledger_ack"
        && document.optString("id")==result.optString("id")) { "INVALID_CUSTOMER_SIGNATURE_RESPONSE" }
      check(customerHome() || activeId(binding)==result.getString("id")) { "CUSTOMER_SIGNATURE_HANDOFF_CHANGED" }
      save(binding,result.getString("id"),true)
      return JSONObject(data.toString()).put("handoff",result).put("customerHandoffActive",true).put("customerOnly",true).put("customerHome",false)
    }
    return JSONObject(data.toString()).put("customerHandoffActive",true).put("customerOnly",true).put("customerHome",customerHome())
  }

  @Synchronized fun acceptCustomerHome(binding: Binding, request: JSONObject, response: JSONObject): JSONObject {
    requireSubmission(binding, request.getString("id"))
    val data = validateEnvelope(binding, response)
    require(data.optString("id") == request.getString("id") && data.optString("requestId") == request.getString("requestId")
      && data.optString("state") == "ended" && data.optBoolean("customerHome") && data.isNull("handoff")) { "INVALID_CUSTOMER_SIGNATURE_RESPONSE" }
    save(binding, null, true)
    return JSONObject().put("handoff", JSONObject.NULL).put("customerHandoffActive", true).put("customerOnly", true).put("customerHome", true)
  }

  @Synchronized fun acceptCustomerNext(binding: Binding, request: JSONObject, response: JSONObject): JSONObject {
    requireCustomerHome(binding)
    val data = validateEnvelope(binding, response)
    val handoff = data.optJSONObject("handoff")
    require(data.optString("requestId") == request.getString("requestId") && handoff != null
      && validId(handoff.optString("id")) && handoff.optString("state") == "prepared"
      && handoff.optJSONObject("document")?.optString("kind") == "self_intake") { "INVALID_CUSTOMER_SIGNATURE_RESPONSE" }
    save(binding, handoff!!.getString("id"), true)
    return JSONObject(data.toString()).put("customerHandoffActive", true).put("customerOnly", true).put("customerHome", false)
  }

  @Synchronized fun requireStaffEntry() {
    check(!active()) { "CUSTOMER_SIGNATURE_HANDOFF_ACTIVE" }
  }

  @Synchronized fun requireBinding(binding: Binding) {
    val saved = persistence.read() ?: return
    val marker = runCatching { JSONObject(saved) }.getOrNull()
    check(marker != null && marker.optInt("version") == 1 && marker.optJSONObject("binding")?.let {
      listOf("realmId", "storeId", "deviceId", "spkiSha256").all { key -> it.optString(key) == binding.json().optString(key) }
    } == true) { "CUSTOMER_SIGNATURE_HANDOFF_BINDING_CHANGED" }
  }

  @Synchronized fun begin(binding: Binding, id: String) {
    require(validId(id)) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
    requireBinding(binding)
    check(pendingStandby == null) { "CUSTOMER_SIGNATURE_HANDOFF_ACTIVE" }
    check(persistence.commit(JSONObject().put("version", 1).put("binding", binding.json()).put("id", id).toString())) {
      "CUSTOMER_SIGNATURE_HANDOFF_STORAGE_FAILED"
    }
  }

  @Synchronized fun requireSubmission(binding: Binding, id: String) {
    check(activeId(binding) == id) { "CUSTOMER_SIGNATURE_HANDOFF_REQUIRED" }
  }

  @Synchronized fun activeId(binding: Binding): String? {
    requireBinding(binding)
    val marker = persistence.read()?.let(::JSONObject) ?: return null
    if (customerHome()) return null
    val id = marker.optString("id")
    check(validId(id)) { "CUSTOMER_SIGNATURE_HANDOFF_BINDING_CHANGED" }
    return id
  }

  @Synchronized fun statusRequest(binding: Binding): JSONObject {
    val id = activeId(binding)
    return JSONObject().put("action", "status").apply { if (id != null) put("id", id) }
  }

  fun validateEnvelope(binding: Binding, response: JSONObject): JSONObject {
    require(response.opt("ok") == true && response.optInt("contractVersion") == 1
      && response.optString("realmId") == binding.realmId && response.optString("storeId") == binding.storeId
      && response.optString("deviceId") == binding.deviceId && response.optJSONObject("data") != null) {
      "INVALID_CUSTOMER_SIGNATURE_RESPONSE"
    }
    return response.getJSONObject("data")
  }

  @Synchronized fun acceptVerifiedSubmission(binding: Binding, request: JSONObject, response: JSONObject): JSONObject {
    requireSubmission(binding, request.getString("id"))
    val data = validateEnvelope(binding, response)
    val receipt = data.optJSONObject("receipt")
    val expectedStatus = if (request.isNull("signaturePng")) "declined" else "signed"
    require(data.optString("id") == request.getString("id") && data.optString("requestId") == request.getString("requestId")
      && data.optString("status") == expectedStatus) {
      "INVALID_CUSTOMER_SIGNATURE_RESPONSE"
    }
    require(receipt != null && receipt.optString("id") == request.getString("id")
      && receipt.optString("requestId") == request.getString("requestId") && receipt.optString("storeId") == binding.storeId
      && receipt.optString("retainedOn") == "store_pc") { "INVALID_CUSTOMER_SIGNATURE_RESPONSE" }
    return JSONObject().put("id", data.getString("id")).put("requestId", data.getString("requestId"))
      .put("status", data.getString("status")).put("receipt", receipt).put("customerHandoffActive", true)
  }

  @Synchronized fun acceptVerifiedIntakeSubmission(binding: Binding, request: JSONObject, response: JSONObject): JSONObject {
    requireSubmission(binding,request.getString("id"))
    val data=validateEnvelope(binding,response)
    val receipt=data.optJSONObject("receipt")
    require(data.optString("id")==request.getString("id") && data.optString("requestId")==request.getString("requestId")
      && data.optString("status")=="answered" && receipt!=null && receipt.optString("id")==request.getString("id")
      && receipt.optString("requestId")==request.getString("requestId") && receipt.optString("storeId")==binding.storeId
      && receipt.optString("retainedOn")=="store_pc") { "INVALID_CUSTOMER_SIGNATURE_RESPONSE" }
    return JSONObject().put("id",data.getString("id")).put("requestId",data.getString("requestId"))
      .put("status","answered").put("receipt",receipt).put("customerHandoffActive",true)
  }

  /** Must only run after the pinned TLS exchange and the current native binding check. */
  @Synchronized fun acceptVerifiedStatus(binding: Binding, response: JSONObject, requestedId: String? = null,
    observedStandbyRevision: Long = standbyRevision): JSONObject {
    // Staff status and customer home both poll without an id. Never adopt a
    // document from a poll that started before this customer-only transition.
    check(observedStandbyRevision == standbyRevision) { "CUSTOMER_SIGNATURE_HANDOFF_CHANGED" }
    val currentId = activeId(binding)
    check(currentId == requestedId) { "CUSTOMER_SIGNATURE_HANDOFF_CHANGED" }
    val data = validateEnvelope(binding, response)
    require(data.has("handoff") && (data.isNull("handoff") || data.optJSONObject("handoff") != null)) {
      "INVALID_CUSTOMER_SIGNATURE_RESPONSE"
    }
    val handoff = data.optJSONObject("handoff")
    if (handoff != null) require(validId(handoff.optString("id")) && handoff.optString("state").isNotBlank()) {
      "INVALID_CUSTOMER_SIGNATURE_RESPONSE"
    }
    if (!active()) {
      // Polling never takes over an employee's unsaved workspace.
      val pending = handoff?.let {
        JSONObject().put("id", it.getString("id")).put("state", it.getString("state"))
          .put("kind", it.optJSONObject("document")?.optString("kind") ?: JSONObject.NULL)
          .put("title", it.optJSONObject("document")?.optString("title") ?: JSONObject.NULL)
      }
      return JSONObject().put("handoff", JSONObject.NULL).put("pendingHandoff", pending ?: JSONObject.NULL)
        .put("customerHandoffActive", false)
    }
    if (handoff == null) {
      if (customerOnly()) {
        save(binding, null, true)
        return JSONObject().put("handoff", JSONObject.NULL).put("customerHandoffActive", true).put("customerOnly", true).put("customerHome", true)
      }
      check(persistence.commit(null)) { "CUSTOMER_SIGNATURE_HANDOFF_STORAGE_FAILED" }
      return JSONObject().put("handoff", JSONObject.NULL).put("pendingHandoff", JSONObject.NULL).put("customerHandoffActive", false)
    }
    // A different customer must return through staff's explicit begin action.
    if (customerHome()) save(binding, handoff.getString("id"), true)
    else check(handoff.getString("id") == currentId) { "CUSTOMER_SIGNATURE_HANDOFF_CHANGED" }
    return JSONObject(data.toString()).put("customerHandoffActive", true).put("customerOnly", customerOnly()).put("customerHome", false)
  }

  companion object {
    // Layout and model hints may select the lobby, never authorize an operation.
    // Cellular tablets can advertise telephony. Use the same size and fold hints as device presentation.
    fun localTablet(local: Boolean, smallestWidthDp: Int, folding: Boolean): Boolean =
      local && smallestWidthDp >= 600 && !folding

    const val PATH = "/customer-signatures/v1/exchange"
    const val MAX_REQUEST_BYTES = 1024 * 1024
    private val standbyId = Regex("(?i)[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
    private val standbyEnvelope = setOf("ok", "contractVersion", "realmId", "storeId", "deviceId", "devicePresentationSupported", "data")
    fun validId(value: String) = value.isNotBlank() && value == value.trim() && value.length <= 256
    fun validateMobileRequest(request: JSONObject): String {
      require(request.toString().toByteArray(Charsets.UTF_8).size <= MAX_REQUEST_BYTES) { "CUSTOMER_SIGNATURE_REQUEST_TOO_LARGE" }
      val action = request.optString("action")
      val keys = request.keys().asSequence().toSet()
      when (action) {
        "customer-standby", "customer-lobby" -> require(keys == setOf("action", "requestId") && request.opt("action") == action &&
          standbyId.matches(request.opt("requestId") as? String ?: "")) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        "terminal-request" -> {
          require(keys==setOf("action","requestId","operation","payload") && validId(request.optString("requestId"))) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
          val operation=request.optString("operation")
          val payload=request.optJSONObject("payload")
          require(operation in setOf("search","select","overview","prepare","signature-read") && payload!=null) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
          val allowed=when(operation){"search"->setOf("query","unsignedOnly");"select"->setOf("customerId");"overview"->setOf("offset","revision");"prepare"->setOf("rowId","revision");else->setOf("id")}
          require(payload!!.keys().asSequence().all{it in allowed}) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
          if(operation=="search") require(payload.opt("query") is String && payload.getString("query").trim().length in 2..80 && (!payload.has("unsignedOnly") || payload.opt("unsignedOnly") is Boolean)) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
          if(operation=="select") require(payload.keys().asSequence().toSet()==allowed && validId(payload.optString("customerId"))) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
          if(operation=="prepare") require(payload.keys().asSequence().toSet()==allowed && validId(payload.optString("rowId")) && Regex("^[a-f0-9]{64}$").matches(payload.optString("revision"))) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
          if(operation=="signature-read") require(payload.keys().asSequence().toSet()==allowed && validId(payload.optString("id"))) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
          if(operation=="overview" && payload.has("offset")) require(payload.opt("offset") is Number && payload.getDouble("offset")>=0 && payload.getDouble("offset")%1.0==0.0) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
          if(operation=="overview" && payload.has("revision")) require(Regex("^[a-f0-9]{64}$").matches(payload.optString("revision"))) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        }
        "terminal-status","terminal-end" -> require(keys==setOf("action","requestId") && validId(request.optString("requestId"))) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        "terminal-ledger-work" -> require(keys == setOf("action", "requestId", "operation", "payload")
          && validId(request.optString("requestId")) && request.optJSONObject("payload") != null
          && request.optString("operation") in setOf("unlock", "check", "lock", "status", "staff-ledger-search", "staff-ledger-read", "staff-ledger-save")) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        "terminal-cancel" -> require(keys==setOf("action","id","requestId") && validId(request.optString("id")) && validId(request.optString("requestId"))) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        "portal-request" -> require(keys==setOf("action","requestId","operation","payload") && validId(request.optString("requestId"))
          && request.optString("operation") in setOf("overview","prepare","intake-start","intake-list","intake-read","intake-link","signature-read",
            "staff-ledger-search","staff-ledger-read","staff-ledger-save")
          && request.optJSONObject("payload")!=null) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        "portal-status" -> require(keys==setOf("action","requestId") && validId(request.optString("requestId"))) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        "staff-return" -> require(keys==setOf("action","id","requestId") && validId(request.optString("id")) && validId(request.optString("requestId"))) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        "customer-home" -> require(keys==setOf("action","id","requestId") && validId(request.optString("id")) && validId(request.optString("requestId"))) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        "customer-next" -> require(keys==setOf("action","requestId") && validId(request.optString("requestId"))) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        "submit-intake" -> require(keys==setOf("action","id","requestId","form") && validId(request.optString("id"))
          && validId(request.optString("requestId")) && request.optJSONObject("form")!=null) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        "status" -> require(keys == setOf("action")) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        "begin" -> require(keys == setOf("action", "id") && validId(request.optString("id"))) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        "submit" -> {
          val declined = request.opt("signaturePng") == JSONObject.NULL && request.optString("decision") == "declined"
          val signed = request.optString("signaturePng").startsWith("data:image/png;base64,")
            && request.optString("signaturePng").length in 32..(699052 + 22) && !request.has("decision")
          require((keys == setOf("action", "id", "requestId", "signaturePng", "choices", "signer")
            || keys == setOf("action", "id", "requestId", "signaturePng", "choices", "signer", "decision"))
            && validId(request.optString("id")) && validId(request.optString("requestId"))
            && (signed || declined) && request.optJSONObject("choices") != null
            && (request.optJSONObject("signer") != null || (declined && request.opt("signer") == JSONObject.NULL))) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
        }
        else -> error("CUSTOMER_SIGNATURE_MOBILE_ACTION_FORBIDDEN")
      }
      return action
    }
  }
}
