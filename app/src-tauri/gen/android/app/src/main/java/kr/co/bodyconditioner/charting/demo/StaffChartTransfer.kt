package kr.co.bodyconditioner.charting.demo

import java.security.MessageDigest
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

/**
 * Only a reviewed source from protected storage can be added to a visit. An edit
 * creates a different review. Delivery is keyed by the source, not by the button
 * click. A retried delivery can therefore never silently switch its recipient.
 */
internal class StaffChartTransfer(
  private val vault: AssignedChartVault,
  private val scope: StaffFieldBinding,
  private val actor: String,
  private val clock: () -> StaffFieldClock,
  private val current: () -> Unit,
  private val snapshot: () -> JSONObject,
  private val personal: ((String) -> JSONObject)?,
  private val post: (JSONObject) -> JSONObject,
) {
  private class Review(
    val request: JSONObject, val key: String, val recipient: String, val document: JSONObject,
    val details: JSONObject, val created: Long, val handle: String = UUID.randomUUID().toString(),
  )
  private var active: Review? = null
  private val channel = UUID.randomUUID().toString()
  private var sequence = 0L
  private val journal = scope.session("selected-transfers-v1",actor)
  private val expected = scope.expected(actor)
  private fun digest(value: Any) = MessageDigest.getInstance("SHA-256")
    .digest(PairedHubProtocol.canonicalJson(value).toByteArray(Charsets.UTF_8))
    .joinToString("") { "%02x".format(it.toInt() and 255) }

  private fun resolve(request: JSONObject): Review {
    current()
    val kind = request.fieldText("source")
    val id = request.fieldText("id")
    val customerId = request.fieldText("customerId")
    val visit = request.fieldText("visitId")
    fieldCheck(request.opt("action") == "review" && request.length() == if (kind == "personal") 6 else 5)
    val stored = snapshot()
    val recipient = stored.getJSONArray("customers").fieldRows().singleOrNull { it.opt("id") == customerId }
    fieldCheck(recipient != null && recipient.opt("visitId") == visit && visit.isNotBlank(), "FIELD_TARGET_CHANGED")
    val blocks: JSONArray
    val drawings: JSONObject
    val source: JSONObject
    when (kind) {
      "personal" -> {
        source = personal?.invoke(id) ?: throw StaffFieldFailure("FIELD_ACCESS_DENIED")
        fieldCheck(source.opt("id") == id && request.fieldNumber("revision") == source.fieldNumber("revision"),
          "FIELD_SOURCE_CHANGED")
        blocks = source.getJSONArray("blocks")
        drawings = source.getJSONObject("annotationsByView")
      }
      "draft" -> {
        source = stored.getJSONArray("entries").fieldRows().singleOrNull {
          it.opt("held") == false && it.opt("id") == id && it.opt("customerId") == customerId
        } ?: throw StaffFieldFailure("FIELD_SOURCE_CHANGED")
        fieldCheck(source.opt("visitId") == visit, "FIELD_TARGET_CHANGED")
        val content = source.getJSONObject("content")
        blocks = content.getJSONArray("blocks")
        drawings = content.getJSONObject("drawings")
      }
      else -> throw StaffFieldFailure("FIELD_ACCESS_DENIED")
    }
    val document = JSONObject().put("date",source.fieldText("date",10)).put("blocks",blocks)
      .put("annotationsByView",drawings)
    val text = blocks.fieldRows().joinToString("\n") { it.getString("text") }.trim()
    val count = drawings.keys().asSequence().sumOf { drawings.getJSONArray(it).length() }
    fieldCheck(text.isNotEmpty() || count > 0, "FIELD_EMPTY_CHART")
    fieldCheck(PairedHubProtocol.canonicalJson(document).toByteArray().size <= 360 * 1024,"ASSIGNED_TOO_LARGE")
    // Never put the title, text, annotations or any reusable authority into the delivery journal.
    val key = digest(JSONArray().put(kind).put(id).put(document))
    val destination = digest(JSONArray().put(customerId).put(visit))
    val details = JSONObject().put("name",recipient!!.getString("name")).put("date",source.getString("date"))
      .put("visitId",visit).put("customerId",customerId).put("marks",count)
      .put("sample",text.take(120).dropLastWhile { it.isHighSurrogate() })
      .put("unplaced",source.optString("pendingDrawingText").isNotBlank())
    return Review(JSONObject(request.toString()),key,destination,document,details,clock().elapsed)
  }

  private fun operation(review: Review, create: Boolean): String? {
    current()
    val query = JSONObject().put("action","read").put("expected",expected)
    val stored = vault.exchange(query,journal,current)
    val entries = if (stored.getLong("version") == 0L) JSONObject() else JSONObject(stored.getString("content"))
    if (entries.has(review.key)) {
      val previous = entries.getJSONObject(review.key)
      fieldCheck(previous.opt("destination") == review.recipient,"FIELD_TARGET_BOUND")
      return previous.fieldText("transferId")
    }
    if (!create) return null
    val id = UUID.randomUUID().toString()
    entries.put(review.key,JSONObject().put("transferId",id).put("destination",review.recipient))
    // The journal uses the same encrypted, atomic CAS storage as the employee's drafts.
    vault.exchange(query.put("action","write").put("version",stored.getLong("version"))
      .put("content",entries.toString()),journal,current)
    return id
  }

  private fun send(review: Review, id: String, writing: Boolean): Boolean {
    val request = JSONObject().put("scope","assigned-import-v1").put("version",1)
      .put("sessionId",channel).put("sequence",++sequence).put("transferId",id)
      .put("customerId",review.request.getString("customerId")).put("visitId",review.request.getString("visitId"))
      .put("action",if (writing) "commit" else "status")
    if (writing) request.put("document",review.document)
    current()
    val result = post(request)
    current()
    fieldCheck(result.opt("ok") == true && result.opt("realmId") == scope.realm &&
      result.opt("storeId") == scope.store && result.opt("staffId") == actor &&
      result.opt("syntheticDataOnly") == !scope.localAssigned && result.opt("realCustomerDataAllowed") == scope.localAssigned &&
      result.opt("version") == 1 && result.opt("sessionId") == channel && result.fieldNumber("sequence") == sequence &&
      listOf("transferId","customerId","visitId").all { result.opt(it) == request.opt(it) })
    val done = result.opt("state") == "committed" && result.opt("recordId") == "CHART-DOC-" + id
    fieldCheck(done || (!writing && result.opt("state") == "absent" && result.has("recordId") && result.isNull("recordId")),
      "FIELD_IMPORT_UNCONFIRMED")
    return done
  }

  @Synchronized fun perform(input: JSONObject): JSONObject {
    current()
    val action = input.fieldText("action")
    if (action == "review") {
      active = null
      val review = resolve(input)
      val previous = operation(review,false)
      current()
      active = review
      return JSONObject(review.details.toString()).put("ok",true).put("reviewId",review.handle)
        .put("state",if (previous == null) "ready" else "check")
    }
    val reviewing = active ?: throw StaffFieldFailure("FIELD_SOURCE_CHANGED")
    val commit = action == "commit"
    fieldCheck(input.opt("reviewId") == reviewing.handle && ((commit && input.opt("confirmed") == true && input.length()==3) ||
      (action == "status" && input.length()==2)))
    fun checkSource() {
      fieldCheck(clock().elapsed - reviewing.created in 0..180000L,"FIELD_SOURCE_CHANGED")
      val fresh = resolve(reviewing.request)
      fieldCheck(fresh.key == reviewing.key && fresh.recipient == reviewing.recipient &&
        digest(fresh.details) == digest(reviewing.details),"FIELD_SOURCE_CHANGED")
    }
    checkSource()
    val id = operation(reviewing,commit)
    val existed = id != null && send(reviewing,id,false)
    if (!existed && commit) {
      checkSource()
      send(reviewing,id!!,true)
    }
    val done = existed || commit
    if (done) active = null
    return JSONObject().put("ok",true).put("reviewId",reviewing.handle)
      .put("state",if (done) "committed" else "absent").put("alreadyAdded",existed)
  }
}
