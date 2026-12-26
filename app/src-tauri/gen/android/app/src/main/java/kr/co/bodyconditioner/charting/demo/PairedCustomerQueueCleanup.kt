package kr.co.bodyconditioner.charting.demo

import org.json.JSONArray
import org.json.JSONObject

/** Only called with a PC response received by the native authenticated transport.
 * Projections below are retained evidence, never sync envelopes or PC ACKs. */
internal object PairedCustomerQueueCleanup {
  private const val SCHEMA = "customer-native-queue-cleanup-v1"
  private val digest = Regex("^sha256:[A-Za-z0-9_-]{43}$")
  private val wholeStores = setOf("visits", "intakes", "careRecords", "chartSessions", "returnCheckIns")
  private val memoFields = mapOf("customers" to setOf("concern"), "sharedNotes" to setOf("text"),
    "careEpisodes" to setOf("goals", "bodyAreas"))
  private val generalFields = setOf("name", "birth", "phone", "job", "referral", "residenceRegion", "workRegion")
  private fun generalField(store: String, field: String?): String? = when {
    store == "customers" && field in generalFields -> field
    store == "intakes" && field?.startsWith("form.") == true && field.substring(5) in generalFields -> field.substring(5)
    else -> null
  }
  private fun generalValue(source: JSONObject, store: String, field: String): Any? {
    if (store == "intakes") {
      val form = source.optJSONObject("form") ?: return JSONObject.NULL
      val questions = form.optJSONObject("consultationSnapshot")?.optJSONArray("questions")
      val answers = JSONArray()
      if (questions != null) for (index in 0 until questions.length()) {
        val question = questions.optJSONObject(index) ?: continue
        if (question.optString("field") != field) continue
        answers.put(JSONObject().put("index", index).put("id", question.opt("id") ?: JSONObject.NULL).also { answer ->
          listOf("answer", "answerLabels").filter(question::has).forEach { answer.put(it, question.get(it)) }
        })
      }
      if (answers.length() > 0) return JSONObject().put("consultationAnswers", answers).also { if (form.has(field)) it.put("value", form.get(field)) }
      return form.opt(field) ?: JSONObject.NULL
    }
    val fields = when (field) { "phone" -> listOf("phone", "phoneNormalized"); "birth" -> listOf("birth", "age"); else -> null }
    return if (fields == null) source.opt(field) ?: JSONObject.NULL else JSONObject().also { value ->
      fields.filter(source::has).forEach { value.put(it, source.get(it)) }
    }
  }
  private val careFields = listOf("specialNote", "beforeNote", "responseLevel", "responseTags", "responseNote", "nextVisitNote", "beforeAfterNote", "assessmentType")
  private val intakeFields = listOf("concerns", "goals", "allergy", "pressure", "heat", "aroma", "preferredCare", "dislikedCare", "sectionNotes", "specialNote", "customAnswers", "consultationSnapshot")
  private val chartFields = listOf("assessment", "records", "customFields", "memo", "annotationsByView")
  private val returnFields = listOf("priorityCare", "precautions", "recommendation", "overrideReasonCode", "overrideReasonNote")
  private data class Proof(val request: JSONObject, val targets: List<JSONObject>, val scope: PairedSyncQueueStore.QueueScope,
    val receipt: JSONObject? = null, val managedSalesTargets: List<JSONObject> = emptyList()) {
    val id get() = request.getString("requestId")
    val customer get() = request.getString("customerId")
  }
  private data class Projection(val value: JSONObject, val basis: JSONObject, val changed: Boolean, val pending: Boolean, val matched: Boolean = false)

  private fun copy(value: JSONObject) = JSONObject(PairedHubProtocol.canonicalJson(value))
  private fun objects(value: JSONArray?): List<JSONObject> = if (value == null) emptyList() else
    (0 until value.length()).map { value.optJSONObject(it) ?: invalid() }
  private fun hash(value: Any?) = "sha256:${PairedHubProtocol.sha256Base64Url(PairedHubProtocol.canonicalJson(value).toByteArray(Charsets.UTF_8))}"
  private fun invalid(): Nothing = throw QueueStoreException("INVALID_ACK")
  fun appReports(value: JSONArray): JSONArray {
    if (value.length() > 100 || objects(value).any { it.optString("source") != "indexeddb" })
      throw QueueStoreException("CUSTOMER_DEVICE_RESULT_INVALID")
    return JSONArray(PairedHubProtocol.canonicalJson(value))
  }
  fun hasResultExtension(response: JSONObject) = listOf("customerDeviceResultBinding", "customerDeviceResultRequests",
    "customerDeviceResultAcknowledgements", "customerDeviceResultRejections").any { response.has(it) }
  private fun targetKey(value: JSONObject) = PairedHubProtocol.canonicalJson(JSONArray().put(value.optString("storeName"))
    .put(value.optString("recordId")).put(value.opt("field") ?: JSONObject.NULL).put(value.optString("hash")))
  private fun slot(store: String, id: String, field: String?) = PairedHubProtocol.canonicalJson(JSONArray().put(store).put(id).put(field ?: JSONObject.NULL))
  private fun sameScope(value: JSONObject?, scope: PairedSyncQueueStore.QueueScope) = value != null &&
    value.optString("realmId") == scope.realmId && value.optString("storeId") == scope.storeId && value.optString("deviceId") == scope.deviceId

  private fun proof(bundle: JSONObject, scope: PairedSyncQueueStore.QueueScope): Proof {
    val request = bundle.optJSONObject("request") ?: invalid()
    val receipt = bundle.optJSONObject("receipt") ?: invalid()
    val summary = receipt.optJSONObject("summary") ?: invalid()
    val customer = request.optString("customerId")
    val id = request.optString("requestId")
    val targets = objects(request.optJSONArray("targets"))
    val processed = objects(summary.optJSONArray("processedTargets"))
    val pending = objects(summary.optJSONArray("pendingTargets"))
    val actor = request.optJSONObject("requestedBy") ?: invalid()
    if (bundle.optString("schema") != "customer-data-request-sync-v1" || bundle.optString("realmId") != scope.realmId ||
      bundle.optString("storeId") != scope.storeId || bundle.optString("customerId") != customer || customer.isBlank() || id.isBlank() ||
      request.optString("storeId") != scope.storeId || request.optString("kind") !in setOf("health_record_delete", "general_information_delete") ||
      actor.optString("storeId") != scope.storeId || actor.optString("actorId").isBlank() || actor.optString("role") != "director" ||
      request.optString("deviceId").isBlank() || targets.isEmpty() || targets.size > 2000 ||
      listOf(receipt, summary).any { it.optString("requestId") != id || it.optString("storeId") != scope.storeId ||
        it.optString("customerId") != customer || it.optString("targetHash") != request.optString("targetHash") } ||
      receipt.optString("status") !in setOf("processed", "partial") || summary.optString("state") != receipt.optString("status") ||
      receipt.optLong("recordRevision") < 1 || receipt.optLong("serverSeq") < 1 ||
      !digest.matches(receipt.optString("payloadHash")) || receipt.optString("operationId").isBlank() || receipt.optString("processedAtHub").isBlank() ||
      summary.optInt("processedCount", -1) != processed.size || summary.optInt("pendingCount", -1) != pending.size ||
      (receipt.optString("status") == "processed") != pending.isEmpty()) invalid()
    val keys = targets.map(::targetKey)
    val covered = (processed + pending).map(::targetKey)
    if (keys.size != keys.toSet().size || covered.size != covered.toSet().size || keys.toSet() != covered.toSet() ||
      targets.any { it.optString("customerId") != customer || !digest.matches(it.optString("hash")) ||
        (it.has("storeId") && !it.isNull("storeId") && it.optString("storeId") != scope.storeId) }) invalid()
    if (request.optString("kind") == "general_information_delete") {
      val selection = request.optJSONObject("scope") ?: invalid()
      val selected = if (selection.optString("kind") == "all_general") generalFields
        else if (selection.optString("kind") == "selected_general") {
          val fields = selection.optJSONArray("fields") ?: invalid()
          val values = (0 until fields.length()).map { fields.optString(it) }
          if (values.isEmpty() || values.toSet().size != values.size || values.any { it !in generalFields }) invalid()
          values.toSet()
        } else invalid()
      if (targets.any { it.optString("kind") != "generalField" ||
          generalField(it.optString("storeName"), it.optString("field")) !in selected ||
          (it.optString("storeName") == "customers" && it.optString("recordId") != customer) }) invalid()
    } else if (targets.any { it.optString("kind") == "generalField" ||
        generalField(it.optString("storeName"), it.optString("field")) != null }) invalid()
    val targetHash = hash(JSONObject().put("version", 1).put("storeId", scope.storeId).put("customerId", customer)
      .put("scope", request.optJSONObject("scope") ?: invalid()).put("targets", request.getJSONArray("targets")))
    val admission = JSONObject().put("version", 1).put("requestId", id).put("schema", "customer-data-request-v1")
      .put("kind", request.getString("kind")).put("storeId", scope.storeId).put("customerId", customer)
      .put("scope", request.getJSONObject("scope")).put("targets", request.getJSONArray("targets"))
      .put("targetHash", targetHash).put("actorId", actor.getString("actorId")).put("deviceId", request.getString("deviceId"))
    if (targetHash != request.optString("targetHash") || hash(admission) != request.optString("requestHash")) invalid()
    val managedSalesTargets = if (!bundle.has("managedSalesCopies")) emptyList() else {
      val authority = bundle.optJSONObject("managedSalesCopies") ?: invalid()
      val salesFields = mapOf("salesLedgerEntries" to setOf("note", "reasonNote"), "salesProposals" to setOf("decisionReason"))
      val expected = targets.filter { target ->
        val revision = target.opt("revision")
        target.optString("kind") == "memoField" && target.optString("field") in (salesFields[target.optString("storeName")] ?: emptySet()) &&
          revision is Number && revision.toDouble().isFinite() && revision.toDouble() > 0 && revision.toDouble() <= 9_007_199_254_740_991.0 &&
          revision.toDouble() == revision.toLong().toDouble()
      }.map { target ->
        if (target.optString("recordId").isBlank()) invalid()
        JSONObject().put("storeName", target.getString("storeName")).put("recordId", target.getString("recordId"))
          .put("field", target.getString("field")).put("revision", target.get("revision")).put("hash", target.getString("hash"))
      }
      val expectedAuthority = JSONObject().put("schema", "customer-sales-managed-copies-v1").put("evidenceSource", "pc-request-manifest")
        .put("managedCopiesOnly", true).put("requestId", id).put("requestHash", request.getString("requestHash"))
        .put("targetHash", request.getString("targetHash")).put("targets", JSONArray(expected))
      if (expected.isEmpty() || PairedHubProtocol.canonicalJson(authority) != PairedHubProtocol.canonicalJson(expectedAuthority)) invalid()
      expected
    }
    val selected = processed.map(::targetKey).toSet()
    return Proof(request, targets.filter { targetKey(it) in selected }, scope, receipt, managedSalesTargets)
  }

  /** Guard checks happen before enqueue writes any new plaintext-bearing copy. */
  fun rejectReintroduced(root: JSONObject, operations: JSONArray) {
    val guards = objects(root.optJSONArray("customerCleanupGuards"))
    for (operation in objects(operations)) {
      // An unconfirmed original already present in the queue stays usable by
      // its existing PC review path. Do not erase or strand it on a duplicate enqueue.
      if (objects(root.optJSONArray("entries")).any { it.optString("operationId") == operation.optString("operationId") &&
          it.optJSONObject("envelope") != null && it.optString("fingerprint") == hash(operation) }) continue
      for (guard in guards) {
        val scope = guard.getJSONObject("scope")
        if (operation.optString("realmId") != scope.optString("realmId") || operation.optString("deviceId") != scope.optString("deviceId") ||
          operation.optJSONObject("payload")?.optString("storeId") != scope.optString("storeId")) continue
        if (objects(guard.optJSONArray("operations")).any { it.optString("operationId") == operation.optString("operationId") })
          throw QueueStoreException("OPERATION_ID_REUSED")
        PairedCustomerFinancialQueueInspection.rejectReintroduced(root, PairedSyncQueueStore.QueueScope(
          scope.getString("realmId"), scope.getString("deviceId"), scope.getString("storeId")),
          operation.getJSONObject("payload"), operation.optString("storeName"))
        if (operation.optString("storeName") != "customerWorkspaces" || operation.optString("recordId") != guard.optString("customerId")) continue
        val checked = Proof(guard, objects(guard.optJSONArray("targets")), PairedSyncQueueStore.QueueScope(
          scope.getString("realmId"), scope.getString("deviceId"), scope.getString("storeId")))
        if (project(operation.getJSONObject("payload"), checked, null).changed)
          throw QueueStoreException("CUSTOMER_DATA_REQUEST_CLEANUP_PENDING")
      }
    }
  }

  fun summaries(root: JSONObject, scope: PairedSyncQueueStore.QueueScope?): JSONArray = JSONArray(
    objects(root.optJSONArray("customerCleanupResults")).filter { scope == null || sameScope(it.optJSONObject("scope"), scope) })

  /** Native authenticated response, not renderer JSON. Receiving a proof here
   * only records/inspects; it never rewrites an unconfirmed queue envelope. */
  fun observe(root: JSONObject, scope: PairedSyncQueueStore.QueueScope, response: JSONObject) {
    if (!hasResultExtension(response)) return
    val binding = response.optString("customerDeviceResultBinding")
    if (!digest.matches(binding) || response.optString("realmId") != scope.realmId || response.optInt("contractVersion") != 1) invalid()
    for (bundle in (objects(response.optJSONArray("customerDataRequests")) + objects(response.optJSONArray("customerDeviceResultRequests")))) {
      val checked = proof(bundle, scope)
      val stored = guard(root, checked)
      stored.put("receipt", JSONObject().put("recordRevision", checked.receipt!!.getLong("recordRevision"))
        .put("serverSeq", checked.receipt.getLong("serverSeq")).put("payloadHash", checked.receipt.getString("payloadHash")))
        .put("bindingHash", binding).put("inspectionTargets", checked.request.getJSONArray("targets"))
    }
    for (guard in objects(root.optJSONArray("customerCleanupGuards")))
      if (sameScope(guard.optJSONObject("scope"), scope)) guard.put("bindingHash", binding)
  }

  fun collectReports(root: JSONObject, scope: PairedSyncQueueStore.QueueScope, now: Long, benefitQueue: JSONObject? = null): JSONArray {
    PairedCustomerFinancialQueueInspection.applyConfirmed(root, benefitQueue, scope, now)
    val saved = objects(root.optJSONArray("customerDeviceResults")).toMutableList()
    val outgoing = JSONArray()
    for (guard in objects(root.optJSONArray("customerCleanupGuards"))) {
      if (!sameScope(guard.optJSONObject("scope"), scope) || guard.optJSONObject("receipt") == null || !digest.matches(guard.optString("bindingHash"))) continue
      val checked = Proof(guard, objects(guard.optJSONArray("inspectionTargets") ?: guard.optJSONArray("targets")), scope)
      val areas = JSONArray()
      for (area in listOf("entries", "results", "archivedEntries", "archivedResults")) {
        var complete = 0; var pending = 0
        fun inspect(payload: JSONObject, prior: JSONObject?, header: JSONObject?, fingerprint: String?) {
          if (payload.optString("id") != checked.customer) return
          val invalidMark = prior != null && (header == null || fingerprint == null || !validProjection(prior, payload, header, fingerprint))
          val projection = project(payload, checked, prior?.optJSONObject("basis"))
          if (invalidMark || projection.changed || projection.pending) pending++ else if (projection.matched) complete++
        }
        for (entry in objects(root.optJSONArray(area))) {
          if (!sameScope(entry.optJSONObject("scope"), scope)) continue
          val marker = entry.optJSONObject("customerCleanup")
          if (area == "entries" || area == "archivedEntries") {
            val envelope = entry.optJSONObject("envelope") ?: entry.optJSONObject("originalEnvelope") ?: continue
            if (envelope.optString("storeName") != "customerWorkspaces" || envelope.optString("recordId") != checked.customer) continue
            val payload = entry.optJSONObject("retainedProjection") ?: envelope.optJSONObject("payload")
            if (payload == null) { pending++; continue }
            if (marker == null && (hash(envelope) != entry.optString("fingerprint") || payloadHash(payload) != envelope.optString("payloadHash"))) pending++
            else inspect(payload, marker, envelope, entry.optString("fingerprint"))
          } else {
            entry.optJSONObject("retainedProjection")?.let { inspect(it, marker, entry.optJSONObject("originalAcknowledgement"), marker?.optString("originalFingerprint")) }
            for (ack in objects(entry.optJSONObject("response")?.optJSONArray("acknowledgements")))
              ack.optJSONObject("currentPayload")?.let { inspect(it, null, null, null) }
          }
        }
        areas.put(JSONObject().put("area", area).put("state", if (pending == 0) "complete" else "pending")
          .put("processedCount", complete).put("pendingCount", pending).put("reason", if (pending == 0) JSONObject.NULL else "original_not_confirmed"))
      }
      areas.put(PairedCustomerFinancialQueueInspection.inspect(root, benefitQueue, guard, scope))
      val prior = saved.firstOrNull { sameScope(it.optJSONObject("report")?.optJSONObject("scope"), scope) && it.getJSONObject("report").optString("requestId") == checked.id }
      val body = JSONObject().put("schema", "customer-managed-device-result-v1").put("scope", scope.toJson())
        .put("requestId", checked.id).put("customerId", checked.customer).put("targetHash", guard.getString("targetHash"))
        .put("requestHash", guard.getString("requestHash")).put("receipt", guard.getJSONObject("receipt"))
        .put("bindingHash", guard.getString("bindingHash")).put("source", "android-native").put("areas", areas)
      val old = prior?.getJSONObject("report")
      val equivalent = old != null && body.keys().asSequence().all { PairedHubProtocol.canonicalJson(body.get(it)) == PairedHubProtocol.canonicalJson(old.get(it)) }
      val report = if (equivalent) old!! else body.put("revision", maxOf(now, (old?.optLong("revision") ?: 0) + 1)).put("observedAt", now)
        .also { it.put("reportId", hash(it)) }
      if (!equivalent) {
        if (prior != null) saved.remove(prior)
        saved.add(JSONObject().put("report", report))
      }
      if (!equivalent || prior?.optJSONObject("acknowledgement")?.optString("reportId") != report.getString("reportId")) outgoing.put(report)
    }
    root.put("customerDeviceResults", JSONArray(saved))
    return outgoing
  }

  fun acknowledgeReports(root: JSONObject, scope: PairedSyncQueueStore.QueueScope, acknowledgements: JSONArray, sentReports: JSONArray? = null) {
    for (ack in objects(acknowledgements).filter { it.optString("source") == "android-native" }) {
      val stored = objects(root.optJSONArray("customerDeviceResults")).firstOrNull {
        sameScope(it.optJSONObject("report")?.optJSONObject("scope"), scope) && it.getJSONObject("report").optString("reportId") == ack.optString("reportId") }
      val report = if (sentReports != null) objects(sentReports).firstOrNull { sameScope(it.optJSONObject("scope"), scope)
        && it.optString("reportId") == ack.optString("reportId") } ?: invalid() else stored?.getJSONObject("report") ?: invalid()
      if (ack.optString("schema") != "customer-managed-device-ack-v1" || ack.optString("deviceId") != scope.deviceId ||
        listOf("requestId", "bindingHash", "revision").any { ack.opt(it) != report.opt(it) } || ack.optString("receivedAt").isBlank()) invalid()
      stored?.put("acknowledgement", copy(ack))
    }
  }

  fun apply(root: JSONObject, batch: PairedSyncQueueStore.PendingBatch, response: JSONObject, now: Long) {
    val bundles = objects(response.optJSONArray("customerDataRequests"))
    if (bundles.isEmpty()) return
    val scope = PairedSyncQueueStore.QueueScope(batch.realmId, batch.deviceId, batch.storeId)
    if (response.optInt("contractVersion") != 1 || response.optString("realmId") != scope.realmId) invalid()
    val operations = objects(batch.operations).associateBy { it.getString("operationId") }
    val acknowledgements = objects(response.optJSONArray("acknowledgements"))
    val proofs = bundles.map { bundle ->
      val checked = proof(bundle, scope)
      if (acknowledgements.none { ack ->
        val operation = operations[ack.optString("operationId")]
        val ids = ack.optJSONArray("customerDataRequestIds") ?: JSONArray()
        operation != null && operation.optString("realmId") == scope.realmId && operation.optString("deviceId") == scope.deviceId &&
          operation.optJSONObject("payload")?.optString("storeId") == scope.storeId &&
          operation.optString("storeName") == "customerWorkspaces" && operation.optString("recordId") == checked.customer &&
          ack.optString("status") in setOf("applied", "duplicate", "conflict", "redacted_by_customer_request") &&
          ack.optString("payloadHash") == operation.optString("payloadHash") &&
          (0 until ids.length()).any { ids.optString(it) == checked.id }
      }) invalid()
      checked
    }
    if (proofs.map { it.id }.toSet().size != proofs.size) invalid()
    for (proof in proofs) {
      val previous = objects(root.optJSONArray("customerCleanupResults")).firstOrNull {
        sameScope(it.optJSONObject("scope"), scope) && it.optString("requestId") == proof.id }
      if (previous != null && (previous.optString("targetHash") != proof.request.optString("targetHash") ||
          previous.optString("requestHash") != proof.request.optString("requestHash"))) invalid()
      val report = JSONObject().put("schema", SCHEMA).put("scope", scope.toJson()).put("requestId", proof.id)
        .put("customerId", proof.customer).put("targetHash", proof.request.getString("targetHash"))
        .put("requestHash", proof.request.getString("requestHash")).put("state", "partial").put("allCopiesCleaned", false)
        .put("indexedDbState", "unverified").put("items", JSONArray()).put("checkedAt", now)
      val guard = guard(root, proof)
      val activeProof = proof.copy(targets = objects(guard.optJSONArray("targets")))
      val known = knownOperations(root, response, scope)
      for (area in listOf("entries", "archivedEntries")) for (entry in objects(root.optJSONArray(area))) {
        if (!sameScope(entry.optJSONObject("scope"), scope)) continue
        val envelope = entry.optJSONObject("envelope") ?: entry.optJSONObject("originalEnvelope") ?: continue
        if (envelope.optString("storeName") != "customerWorkspaces" || envelope.optString("recordId") != proof.customer) continue
        val payload = entry.optJSONObject("retainedProjection") ?: envelope.optJSONObject("payload") ?: continue
        val id = entry.optString("operationId")
        val prior = entry.optJSONObject("customerCleanup")
        if (envelope.optString("operationId") != id || envelope.optString("realmId") != scope.realmId ||
          envelope.optString("deviceId") != scope.deviceId ||
          (prior == null && (hash(envelope) != entry.optString("fingerprint") || payloadHash(payload) != envelope.optString("payloadHash"))) ||
          (prior != null && !validProjection(prior, payload, envelope, entry.optString("fingerprint")))) {
          item(report, area, id, "pending", "source_mismatch"); continue
        }
        if (known[id] != envelope.optString("payloadHash") && entry.optJSONObject("customerCleanup") == null) {
          item(report, area, id, "pending", "original_not_confirmed"); continue
        }
        val projected = project(payload, activeProof, prior?.optJSONObject("basis"))
        if (projected.changed) {
          val original = copy(envelope).also { it.remove("payload") }
          val originalFingerprint = entry.getString("fingerprint")
          entry.remove("envelope")
          entry.put("originalEnvelope", original).put("retainedProjection", projected.value)
            .put("state", "review_required").put("lastErrorCode", "CUSTOMER_DATA_REQUEST_CLEANUP_PENDING").put("nextAttemptAt", JSONObject.NULL)
          entry.put("customerCleanup", marker(proof, originalFingerprint, projected, original))
          val operationGuards = guard.getJSONArray("operations")
          if (objects(operationGuards).none { it.optString("operationId") == id }) operationGuards.put(JSONObject().put("operationId", id)
            .put("fingerprint", originalFingerprint).put("payloadHash", envelope.getString("payloadHash")))
        }
        item(report, area, id, projectionState(projected), if (projected.pending) "source_mismatch" else null)
      }
      cleanResults(root, activeProof, report, now)
      val all = objects(root.optJSONArray("customerCleanupResults")).filterNot {
        sameScope(it.optJSONObject("scope"), scope) && it.optString("requestId") == proof.id }
      root.put("customerCleanupResults", JSONArray(all).put(report))
    }
  }

  private fun guard(root: JSONObject, proof: Proof): JSONObject {
    val guards = root.optJSONArray("customerCleanupGuards") ?: JSONArray().also { root.put("customerCleanupGuards", it) }
    val existing = objects(guards).firstOrNull { sameScope(it.optJSONObject("scope"), proof.scope) && it.optString("requestId") == proof.id }
    if (existing != null && (existing.optString("customerId") != proof.customer ||
      existing.optString("targetHash") != proof.request.optString("targetHash") ||
      existing.optString("requestHash") != proof.request.optString("requestHash"))) invalid()
    val value = existing ?: JSONObject().put("scope", proof.scope.toJson()).put("requestId", proof.id)
      .put("customerId", proof.customer).put("targetHash", proof.request.getString("targetHash"))
      .put("requestHash", proof.request.getString("requestHash")).put("operations", JSONArray()).also { guards.put(it) }
    // This native-only authority comes from the PC's persisted request, not a
    // sales completion claim or renderer's local transaction report. Absence
    // in an old bundle must never synthesize new sales cleanup authority.
    if (proof.managedSalesTargets.isNotEmpty()) value.put("managedSalesSelections", JSONArray(proof.managedSalesTargets))
    // Store only body-free target descriptors. A later partial receipt may add
    // confirmed targets but cannot undo earlier durable replay guards.
    val targets = objects(value.optJSONArray("targets")).associateBy(::targetKey).toMutableMap()
    for (target in proof.targets) targets[targetKey(target)] = JSONObject().put("storeName", target.getString("storeName"))
      .put("recordId", target.getString("recordId")).put("field", target.opt("field") ?: JSONObject.NULL)
      .put("hash", target.getString("hash"))
    return value.put("targets", JSONArray(targets.values.toList()))
  }

  private fun payloadHash(payload: JSONObject) = hash(JSONObject().put("storeName", "customerWorkspaces")
    .put("recordId", payload.optString("id")).put("operation", "upsert").put("tombstone", false).put("payload", payload))

  private fun validProjection(marker: JSONObject, payload: JSONObject, header: JSONObject, fingerprint: String) =
    marker.optString("schema") == SCHEMA && marker.opt("replayAllowed") == false &&
      marker.optString("originalFingerprint") == fingerprint && marker.optString("projectionHash") == hash(payload) &&
      marker.optString("headerHash") == hash(header)

  private fun marker(proof: Proof, fingerprint: String, projected: Projection, header: JSONObject) = JSONObject().put("schema", SCHEMA)
    .put("requestId", proof.id).put("targetHash", proof.request.getString("targetHash"))
    .put("originalFingerprint", fingerprint).put("basis", projected.basis).put("replayAllowed", false)
    .put("projectionHash", hash(projected.value)).put("headerHash", hash(header))

  private fun projectionState(value: Projection) = if (value.pending) "pending" else if (value.matched) "applied" else "unaffected"

  private fun item(report: JSONObject, area: String, id: String, state: String, reason: String?) {
    report.getJSONArray("items").put(JSONObject().put("area", area).put("id", id).put("state", state)
      .put("reason", reason ?: JSONObject.NULL))
  }

  private fun knownOperations(root: JSONObject, response: JSONObject, scope: PairedSyncQueueStore.QueueScope): Map<String, String> {
    val known = linkedMapOf<String, String>()
    fun add(value: JSONObject) {
      if (value.optInt("contractVersion") != 1 || value.optString("realmId") != scope.realmId) return
      for (ack in objects(value.optJSONArray("acknowledgements"))) if (digest.matches(ack.optString("payloadHash")) &&
        ack.optString("status") in setOf("applied", "duplicate", "redacted_by_customer_request")) {
        known[ack.optString("operationId")] = ack.getString("payloadHash")
      }
    }
    for (area in listOf("results", "archivedResults")) for (entry in objects(root.optJSONArray(area))) {
      if (sameScope(entry.optJSONObject("scope"), scope)) entry.optJSONObject("response")?.let(::add)
    }
    add(response)
    return known
  }

  private fun project(payload: JSONObject, proof: Proof, prior: JSONObject?): Projection {
    val value = copy(payload)
    val basis = prior?.let(::copy) ?: JSONObject()
    if (payload.optString("id") != proof.customer || payload.optString("customerId", proof.customer) != proof.customer ||
      payload.optString("storeId") != proof.scope.storeId) return Projection(value, basis, false, true)
    var changed = false
    var pending = false
    var matched = false
    for (target in proof.targets) {
      val store = target.optString("storeName")
      val id = target.optString("recordId")
      val field = if (target.isNull("field") || !target.has("field")) null else target.optString("field")
      val general = generalField(store, field)
      val records = if (store == "customers") listOfNotNull(value.optJSONObject("customer")) else objects(value.optJSONArray(store))
      val source = records.firstOrNull { it.optString("id") == id } ?: continue
      if (source.optString("customerId", if (store == "customers") id else "") != proof.customer ||
        source.optString("storeId", proof.scope.storeId) != proof.scope.storeId ||
        (field == null && store !in wholeStores) || (field != null && general == null && field !in (memoFields[store] ?: emptySet()))) { pending = true; continue }
      val normalized = copy(source).also { if (store != "customers" && (!it.has("storeId") || it.isNull("storeId"))) it.put("storeId", proof.scope.storeId) }
      val related = if (store == "sharedNotes") objects(value.optJSONArray("sharedNoteEvents")).filter { it.optString("noteId") == id }
        .map { copy(it).also { row -> if (!row.has("storeId") || row.isNull("storeId")) row.put("storeId", proof.scope.storeId) } }
        .sortedBy { it.optString("id") } else emptyList()
      val originalHash = if (field == null) hash(JSONObject().put("storeName", store).put("record", normalized)) else
        hash(JSONObject().put("storeName", store).put("recordId", id).put("field", field)
          .put("value", if (general != null) generalValue(normalized, store, general) else normalized.opt(field) ?: JSONObject.NULL)
          .put("revision", normalized.opt("revision") ?: 0).put("relatedEvents", JSONArray(related)))
      val slot = slot(store, id, field)
      if (target.optString("hash") != originalHash && target.optString("hash") != basis.optString(slot)) { pending = true; continue }
      matched = true
      basis.put(slot, target.getString("hash"))
      fun clear(row: JSONObject, key: String) { if (row.has(key) && !row.isNull(key)) { row.put(key, JSONObject.NULL); changed = true } }
      if (field != null) {
        if (general != null) {
          if (store == "intakes") source.optJSONObject("form")?.let { form ->
            clear(form, general)
            val questions = form.optJSONObject("consultationSnapshot")?.optJSONArray("questions")
            if (questions != null) for (index in 0 until questions.length()) {
              val question = questions.optJSONObject(index) ?: continue
              if (question.optString("field") == general) listOf("answer", "answerLabels").forEach { clear(question, it) }
            }
          }
          else {
            clear(source, general)
            if (general == "phone") clear(source, "phoneNormalized")
            if (general == "birth") clear(source, "age")
          }
        } else clear(source, field)
        if (store == "sharedNotes") for (event in objects(value.optJSONArray("sharedNoteEvents")).filter { it.optString("noteId") == id }) {
          for (name in listOf("text", "textSnapshot", "categorySnapshot")) clear(event, name)
          if (event.opt("requestFingerprint") is String && !digest.matches(event.optString("requestFingerprint"))) pending = true
        }
      } else when (store) {
        "visits" -> listOf("goals", "concerns", "memo").forEach { clear(source, it) }
        "intakes" -> source.optJSONObject("form")?.let { form -> intakeFields.forEach { clear(form, it) } }
        "careRecords" -> { careFields.forEach { clear(source, it) }; for (ref in objects(source.optJSONArray("voiceSummaryRefs"))) clear(ref, "text") }
        "chartSessions" -> {
          clear(source, "assessment")
          source.optJSONObject("payload")?.let { chart ->
            chartFields.forEach { clear(chart, it) }
            chart.optJSONObject("document")?.let { doc -> listOf("blocks", "originals").forEach { clear(doc, it) } }
          }
        }
        "returnCheckIns" -> returnFields.forEach { clear(source, it) }
      }
      // Raw replay identities may contain additional, unselected input. They
      // require their own exact source proof; a memo match cannot erase them.
      if (source.opt("requestFingerprint") is String && !digest.matches(source.optString("requestFingerprint"))) pending = true
    }
    return Projection(value, basis, changed, pending, matched)
  }

  private fun cleanResults(root: JSONObject, proof: Proof, report: JSONObject, now: Long) {
    val newArchives = mutableListOf<JSONObject>()
    for (area in listOf("results", "archivedResults")) {
      val retained = JSONArray()
      for (result in objects(root.optJSONArray(area))) {
        if (!sameScope(result.optJSONObject("scope"), proof.scope)) { retained.put(result); continue }
        val prior = result.optJSONObject("customerCleanup")
        val priorPayload = result.optJSONObject("retainedProjection")
        val originalAck = result.optJSONObject("originalAcknowledgement")
        if (prior != null && priorPayload != null && originalAck != null) {
          if (priorPayload.optString("id") == proof.customer) {
            if (!validProjection(prior, priorPayload, originalAck, prior.optString("originalFingerprint"))) {
              item(report, area, originalAck.optString("operationId"), "pending", "source_mismatch")
            } else {
              val projected = project(priorPayload, proof, prior.optJSONObject("basis"))
              if (projected.changed) result.put("retainedProjection", projected.value)
                .put("customerCleanup", marker(proof, prior.getString("originalFingerprint"), projected, originalAck))
              item(report, area, originalAck.optString("operationId"), projectionState(projected), if (projected.pending) "source_mismatch" else null)
            }
          }
          retained.put(result); continue
        }
        val response = result.optJSONObject("response")
        if (response == null) { retained.put(result); continue }
        val acknowledgements = objects(response.optJSONArray("acknowledgements"))
        val kept = JSONArray()
        val removed = linkedSetOf<String>()
        for (ack in acknowledgements) {
          val payload = ack.optJSONObject("currentPayload")
          if (payload == null || payload.optString("id") != proof.customer) { kept.put(ack); continue }
          if (response.optInt("contractVersion") != 1 || response.optString("realmId") != proof.scope.realmId ||
            (ack.has("recordId") && ack.optString("recordId") != proof.customer) ||
            (ack.has("storeName") && ack.optString("storeName") != "customerWorkspaces") ||
            (ack.has("storeId") && ack.optString("storeId") != proof.scope.storeId) ||
            (ack.has("realmId") && ack.optString("realmId") != proof.scope.realmId) ||
            (ack.has("currentPayloadHash") && ack.optString("currentPayloadHash") != payloadHash(payload))) {
            kept.put(ack); item(report, area, ack.optString("operationId"), "pending", "source_mismatch"); continue
          }
          val projected = project(payload, proof, null)
          if (!projected.changed) { kept.put(ack); if (projected.pending) item(report, area, ack.optString("operationId"), "pending", "source_mismatch"); continue }
          val original = copy(ack).also { it.remove("currentPayload") }
          val operationGuards = guard(root, proof).getJSONArray("operations")
          if (objects(operationGuards).none { it.optString("operationId") == ack.optString("operationId") })
            operationGuards.put(JSONObject().put("operationId", ack.getString("operationId"))
              .put("acknowledgementHash", hash(ack)).put("payloadHash", ack.optString("payloadHash")))
          newArchives += JSONObject().put("scope", result.getJSONObject("scope")).put("receiptId", result.getString("receiptId"))
            .put("operationIds", JSONArray().put(ack.getString("operationId"))).put("authority", result.opt("authority") ?: JSONObject.NULL)
            .put("originalAcknowledgement", original).put("retainedProjection", projected.value)
            .put("sourceResponseFingerprint", result.optString("sourceResponseFingerprint").ifBlank { hash(response) })
            .put("customerCleanup", marker(proof, hash(ack), projected, original)).put("archivedAt", now).put("archiveReason", "CUSTOMER_DATA_REQUEST")
          removed += ack.getString("operationId")
          item(report, area, ack.getString("operationId"), if (projected.pending) "pending" else "applied", null)
        }
        if (removed.isEmpty()) { retained.put(result); continue }
        if (kept.length() > 0) {
          val next = copy(result)
          val nextResponse = copy(response).put("acknowledgements", kept)
          next.put("response", nextResponse).put("operationIds", JSONArray(objects(kept).map { it.getString("operationId") }))
          next.put("sourceResponseFingerprint", result.optString("sourceResponseFingerprint").ifBlank { hash(response) })
          retained.put(next)
        }
      }
      root.put(area, retained)
    }
    val archive = root.optJSONArray("archivedResults") ?: JSONArray().also { root.put("archivedResults", it) }
    newArchives.forEach { archive.put(it) }
  }
}
