package kr.co.bodyconditioner.charting.demo

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** Existing transport copies and exact, native-PC-confirmed retention cleanup.
 * A projection is never a signed envelope or an acknowledgement of a business job. */
internal object PairedCustomerFinancialQueueInspection {
  private const val SCHEMA = "customer-native-financial-queue-cleanup-v1"
  private val fields = mapOf("benefitLedgerEntries" to setOf("note", "reasonNote"),
    "bundlePurchases" to setOf("exchange.reason"), "salesLedgerEntries" to setOf("note", "reasonNote"),
    "salesProposals" to setOf("decisionReason"))
  private val benefitStores = setOf("benefitLedgerEntries", "bundlePurchases")
  private val salesStores = setOf("salesLedgerEntries", "salesProposals")
  private val bodyFreeFingerprint = Regex("^sha256:[a-f0-9]{64}$")
  private fun rows(value: JSONArray?) = if (value == null) emptyList() else
    (0 until value.length()).map { value.getJSONObject(it) }
  private fun hash(value: Any?) = "sha256:${PairedHubProtocol.sha256Base64Url(PairedHubProtocol.canonicalJson(value).toByteArray(Charsets.UTF_8))}"
  private fun sameScope(value: JSONObject?, scope: PairedSyncQueueStore.QueueScope) = value != null &&
    value.optString("realmId") == scope.realmId && value.optString("deviceId") == scope.deviceId && value.optString("storeId") == scope.storeId
  private fun store(selection: JSONObject) = selection.optString("storeName", "benefitLedgerEntries")
  private fun revision(value: JSONObject): Long? = (value.opt("revision") ?: 0).let {
    if (it is Number && it.toDouble().isFinite() && it.toDouble() >= 0 && it.toDouble() <= 9_007_199_254_740_991.0 &&
      it.toDouble() == it.toLong().toDouble()) it.toLong() else null
  }
  private fun sameTarget(value: JSONObject, target: JSONObject) = store(value) == target.optString("storeName") &&
    value.optString("recordId") == target.optString("recordId") && value.optString("field") == target.optString("field") &&
    value.optString("targetHash", value.optString("hash")) == target.optString("hash")
  private fun copy(value: JSONObject) = JSONObject(PairedHubProtocol.canonicalJson(value))
  private fun targets(guard: JSONObject) = rows(guard.optJSONArray("inspectionTargets") ?: guard.optJSONArray("targets"))
    .filter { it.optString("field") in (fields[it.optString("storeName")] ?: emptySet()) }
  private fun payloadHash(store: String, id: String, payload: JSONObject) = hash(JSONObject().put("storeName", store)
    .put("recordId", id).put("operation", "upsert").put("tombstone", false).put("payload", payload))
  private fun fieldHash(record: JSONObject, target: JSONObject): String? {
    val parent = if (target.optString("field") == "exchange.reason") record.optJSONObject("exchange") else record
    val field = if (target.optString("field") == "exchange.reason") "reason" else target.optString("field")
    if (parent == null || !parent.has(field) || revision(record) == null || revision(record) != revision(target)) return null
    return hash(JSONObject().put("storeName", target.getString("storeName")).put("recordId", record.optString("id"))
      .put("field", target.getString("field")).put("value", parent.get(field)).put("revision", revision(record)).put("relatedEvents", JSONArray()))
  }
  private fun isProjection(entry: JSONObject) = entry.optJSONObject("customerCleanup")?.optString("schema") == SCHEMA
  private fun validProjection(entry: JSONObject): Boolean {
    val marker = entry.optJSONObject("customerCleanup") ?: return false
    val header = entry.optJSONObject("originalEnvelope") ?: entry.optJSONObject("originalAcknowledgement") ?: return false
    val payload = entry.optJSONObject("retainedProjection") ?: return false
    return marker.optString("schema") == SCHEMA && marker.opt("replayAllowed") == false &&
      marker.optString("headerHash") == hash(header) && marker.optString("projectionHash") == hash(payload) &&
      marker.optString("recordId") == payload.optString("id") && fields.containsKey(marker.optString("storeName")) &&
      marker.optJSONArray("basis") != null && marker.optString("originalFingerprint").isNotBlank() &&
      (!entry.has("originalEnvelope") || marker.optString("originalFingerprint") == entry.optString("fingerprint"))
  }

  /** Called while both native queue locks (and, at the caller, the current
   * connection fence) are held. The common queue atomically saves proofs,
   * projections, replay guards and the subsequent body-free report together. */
  fun applyConfirmed(root: JSONObject, benefitQueue: JSONObject?, scope: PairedSyncQueueStore.QueueScope, now: Long) {
    try { applyConfirmedChecked(root, benefitQueue, scope, now) }
    catch (_: JSONException) {
      // No unchecked source is edited. Any preceding edits already have their
      // own exact proof; inspect() records this malformed area as incomplete.
    }
  }

  private fun applyConfirmedChecked(root: JSONObject, benefitQueue: JSONObject?, scope: PairedSyncQueueStore.QueueScope, now: Long) {
    for (guard in rows(root.optJSONArray("customerCleanupGuards"))) {
      if (!sameScope(guard.optJSONObject("scope"), scope) || guard.optJSONObject("receipt") == null) continue
      val targets = targets(guard)
      val proofFields = setOf("storeName", "recordId", "field", "revision", "targetHash", "requestId", "requestHash",
        "cleanupTargetHash", "storeId", "customerId", "entryHash", "requestFingerprintHash", "replayFingerprint")
      // This persisted collection is sourced only from the benefit transport.
      // Its representation name never authorizes a sales field, even if a
      // malformed PC receipt happens to contain a matching sales descriptor.
      val saved = rows(guard.optJSONArray("financialSelections")).filter { store(it) in benefitStores }.toMutableList()
      if (benefitQueue != null) for (selection in trustedSelections(benefitQueue, guard, scope, targets)) {
        val safe = JSONObject().also { for (key in proofFields) if (selection.has(key)) it.put(key, selection.get(key)) }
        if (saved.none { PairedHubProtocol.canonicalJson(it) == PairedHubProtocol.canonicalJson(safe) }) saved.add(safe)
      }
      if (saved.isNotEmpty()) guard.put("financialSelections", JSONArray(saved))
      // A separate native-validated PC manifest grants managed-copy cleanup;
      // it makes no claim about the PC sales ledger or app IDB completion.
      val sales = rows(guard.optJSONArray("managedSalesSelections"))
      val selected = targets.filter { target -> (if (target.optString("storeName") in salesStores) sales else saved)
        .any { sameTarget(it, target) && revision(it) == revision(target) } }
      if (selected.isEmpty()) continue
      val results = (rows(root.optJSONArray("results")) + rows(root.optJSONArray("archivedResults")))
        .filter { sameScope(it.optJSONObject("scope"), scope) }
      fun confirmed(envelope: JSONObject) = results.any { result ->
        val response = result.optJSONObject("response")
        response?.optInt("contractVersion") == 1 && response.optString("realmId") == scope.realmId &&
          rows(response.optJSONArray("acknowledgements")).any { ack ->
            ack.optString("operationId") == envelope.optString("operationId") && ack.optString("payloadHash") == envelope.optString("payloadHash") &&
              ack.optString("status") in setOf("applied", "duplicate", "redacted_by_customer_request") &&
              listOf("storeName", "recordId").all { !ack.has(it) || ack.optString(it) == envelope.optString(it) } &&
              (!ack.has("storeId") || ack.optString("storeId") == scope.storeId) && (!ack.has("realmId") || ack.optString("realmId") == scope.realmId)
          }
      }
      for (area in listOf("entries", "archivedEntries")) for (entry in rows(root.optJSONArray(area))) {
        if (!sameScope(entry.optJSONObject("scope"), scope)) continue
        val envelope = entry.optJSONObject("envelope") ?: entry.optJSONObject("originalEnvelope") ?: continue
        val store = envelope.optString("storeName"); val id = envelope.optString("recordId")
        val applicable = selected.filter { it.optString("storeName") == store && it.optString("recordId") == id }
        if (applicable.isEmpty()) continue
        val prior = isProjection(entry)
        val payload = if (prior) entry.optJSONObject("retainedProjection") else envelope.optJSONObject("payload")
        if (payload == null || envelope.optString("operationId") != entry.optString("operationId") ||
          envelope.optString("realmId") != scope.realmId || envelope.optString("deviceId") != scope.deviceId ||
          envelope.optString("operation") != "upsert" || envelope.opt("tombstone") != false || payload.optString("id") != id ||
          (prior && !validProjection(entry)) || (!prior && (hash(envelope) != entry.optString("fingerprint") ||
            payloadHash(store, id, payload) != envelope.optString("payloadHash") || !confirmed(envelope)))) continue
        val header = copy(envelope).also { it.remove("payload") }
        if (project(entry, payload, header, store, applicable, guard, scope, entry.getString("fingerprint"))) {
          entry.remove("envelope"); entry.put("originalEnvelope", header)
            .put("state", "review_required").put("lastErrorCode", "CUSTOMER_DATA_REQUEST_CLEANUP_PENDING").put("nextAttemptAt", JSONObject.NULL)
          rememberOperation(guard, entry.optString("operationId"), envelope.optString("payloadHash"), entry.getString("fingerprint"))
        }
      }
      // Active results disappear only after the app's exact normal ACK. They
      // must not be rewritten into fake successful receipts. Retention cleanup
      // operates on the archive, which is never returned as a business result.
      val archives = JSONArray()
      for (result in rows(root.optJSONArray("archivedResults"))) {
        if (!sameScope(result.optJSONObject("scope"), scope)) { archives.put(result); continue }
        if (isProjection(result)) {
          if (validProjection(result)) {
            val marker = result.getJSONObject("customerCleanup"); val header = result.getJSONObject("originalAcknowledgement")
            project(result, result.getJSONObject("retainedProjection"), header, marker.getString("storeName"), selected,
              guard, scope, marker.getString("originalFingerprint"))
          }
          archives.put(result); continue
        }
        val response = result.optJSONObject("response")
        if (response?.optInt("contractVersion") != 1 || response.optString("realmId") != scope.realmId) { archives.put(result); continue }
        val kept = JSONArray(); val created = mutableListOf<JSONObject>()
        for (ack in rows(response.optJSONArray("acknowledgements"))) {
          val payload = ack.optJSONObject("currentPayload"); val store = ack.optString("storeName"); val id = ack.optString("recordId")
          if (payload == null || !fields.containsKey(store) || id != payload.optString("id") || ack.optString("operationId").isBlank() ||
            ack.optString("status") !in setOf("applied", "duplicate", "conflict", "redacted_by_customer_request") ||
            (!ack.has("storeId") || ack.optString("storeId") != scope.storeId) ||
            ack.optString("currentPayloadHash") != payloadHash(store, id, payload)) { kept.put(ack); continue }
          val header = copy(ack).also { it.remove("currentPayload") }
          val retained = JSONObject().put("scope", copy(result.getJSONObject("scope"))).put("receiptId", result.opt("receiptId") ?: JSONObject.NULL)
            .put("operationIds", JSONArray().put(ack.getString("operationId"))).put("authority", result.opt("authority") ?: JSONObject.NULL)
            .put("originalAcknowledgement", header).put("sourceResponseFingerprint", result.optString("sourceResponseFingerprint").ifBlank { hash(response) })
            .put("archivedAt", now).put("archiveReason", "CUSTOMER_DATA_REQUEST")
          if (!project(retained, payload, header, store, selected, guard, scope, hash(ack))) { kept.put(ack); continue }
          rememberOperation(guard, ack.getString("operationId"), ack.optString("payloadHash"), hash(ack))
          created.add(retained)
        }
        if (created.isEmpty()) archives.put(result) else {
          if (kept.length() > 0) archives.put(copy(result).put("response", copy(response).put("acknowledgements", kept))
            .put("operationIds", JSONArray(rows(kept).map { it.optString("operationId") }))
            .put("sourceResponseFingerprint", result.optString("sourceResponseFingerprint").ifBlank { hash(response) }))
          created.forEach { archives.put(it) }
        }
      }
      root.put("archivedResults", archives)
    }
  }

  private fun rememberOperation(guard: JSONObject, id: String, payloadHash: String, fingerprint: String) {
    val operations = guard.getJSONArray("operations")
    if (rows(operations).none { it.optString("operationId") == id }) operations.put(JSONObject()
      .put("operationId", id).put("payloadHash", payloadHash).put("fingerprint", fingerprint))
  }

  private fun project(entry: JSONObject, payload: JSONObject, header: JSONObject, store: String, targets: List<JSONObject>,
    guard: JSONObject, scope: PairedSyncQueueStore.QueueScope, originalFingerprint: String): Boolean {
    if (payload.optString("storeId") != scope.storeId || payload.optString("customerId") != guard.optString("customerId")) return false
    val output = copy(payload)
    val basis = rows(entry.optJSONObject("customerCleanup")?.optJSONArray("basis")).toMutableList()
    val replay = rows(guard.optJSONArray("financialReplays")).toMutableList()
    var changed = false
    for (target in targets.filter { it.optString("storeName") == store && it.optString("recordId") == payload.optString("id") }) {
      if (fieldHash(payload, target) != target.optString("hash")) continue
      val parent = if (target.optString("field") == "exchange.reason") output.optJSONObject("exchange") else output
      val key = if (target.optString("field") == "exchange.reason") "reason" else target.optString("field")
      if (parent == null || parent.isNull(key)) continue
      parent.put(key, JSONObject.NULL); changed = true
      val evidence = copy(target).put("requestId", guard.getString("requestId")).put("requestHash", guard.getString("requestHash"))
        .put("cleanupTargetHash", guard.getString("targetHash"))
        .put("evidenceSource", if (store in salesStores) "pc-request-manifest" else "benefit-pc-receipt")
      if (basis.none { sameTarget(it, evidence) && it.optString("requestId") == evidence.optString("requestId") }) basis.add(evidence)
      if (replay.none { sameTarget(it, evidence) }) replay.add(evidence)
    }
    if (!changed) return false
    entry.put("retainedProjection", output).put("customerCleanup", JSONObject().put("schema", SCHEMA).put("storeName", store)
      .put("recordId", payload.getString("id")).put("originalFingerprint", originalFingerprint).put("replayAllowed", false)
      .put("headerHash", hash(header)).put("projectionHash", hash(output)).put("basis", JSONArray(basis)))
    guard.put("financialReplays", JSONArray(replay))
    return true
  }

  /** Only exact fields previously projected by this native store are replay
   * guards. Different revisions and new, unconfirmed inputs remain intact. */
  fun rejectReintroduced(root: JSONObject, scope: PairedSyncQueueStore.QueueScope, value: JSONObject, storeHint: String? = null) {
    for (guard in rows(root.optJSONArray("customerCleanupGuards"))) {
      if (!sameScope(guard.optJSONObject("scope"), scope)) continue
      val targets = rows(guard.optJSONArray("financialReplays"))
      fun walk(input: Any?, hint: String?, customer: String, store: String, depth: Int) {
        if (depth > 64) return
        if (input is JSONArray) { for (i in 0 until input.length()) walk(input.opt(i), hint, customer, store, depth + 1); return }
        if (input !is JSONObject) return
        val hereCustomer = input.optString("customerId", customer); val hereStore = input.optString("storeId", store)
        if (hereCustomer != guard.optString("customerId") || hereStore != scope.storeId) return
        val inferred = hint ?: when { input.has("accountId") && input.has("action") -> "benefitLedgerEntries"
          input.optJSONArray("lines") != null && input.optJSONObject("exchange") != null -> "bundlePurchases"; else -> null }
        if (targets.any { it.optString("storeName") == inferred && it.optString("recordId") == input.optString("id") &&
            fieldHash(input, it) == it.optString("hash") }) throw QueueStoreException("CUSTOMER_DATA_REQUEST_CLEANUP_PENDING")
        for (key in input.keys()) {
          if (key == "proof" || key == "cleanupReceipts") continue
          walk(input.opt(key), when (key) { "entries", "references" -> "benefitLedgerEntries"; "purchase", "purchases" -> "bundlePurchases"; else -> null },
            hereCustomer, hereStore, depth + 1)
        }
      }
      walk(value, storeHint, value.optString("customerId"), scope.storeId, 0)
    }
  }

  private class Observation {
    var matched = false
    var pending = false
    var mismatch = false
    var incomplete = false
    fun remaining(changed: Boolean = false) { matched = true; pending = true; mismatch = mismatch || changed }
  }

  fun inspect(root: JSONObject, benefitQueue: JSONObject?, guard: JSONObject, scope: PairedSyncQueueStore.QueueScope): JSONObject = try {
    inspectChecked(root, benefitQueue, guard, scope)
  } catch (_: JSONException) {
    JSONObject().put("area", "otherQueues").put("state", "pending").put("processedCount", 0)
      .put("pendingCount", 1).put("reason", "inspection_incomplete")
  }

  private fun inspectChecked(root: JSONObject, benefitQueue: JSONObject?, guard: JSONObject, scope: PairedSyncQueueStore.QueueScope): JSONObject {
    val targets = rows(guard.optJSONArray("inspectionTargets") ?: guard.optJSONArray("targets"))
      .filter { fields.containsKey(it.optString("storeName")) }
    var processed = 0; var pending = 0; var incomplete = false; var mismatch = false
    fun count(observed: Observation) {
      incomplete = incomplete || observed.incomplete
      mismatch = mismatch || observed.mismatch
      if (observed.pending) pending++ else if (observed.matched && !observed.incomplete) processed++
    }
    val benefits = targets.filter { it.optString("storeName") in benefitStores }
    if (targets.isNotEmpty()) {
      val proofs = rows(guard.optJSONArray("financialSelections")).filter { store(it) in benefitStores } +
        (if (benefitQueue == null) emptyList() else trustedSelections(benefitQueue, guard, scope, benefits))
      for (area in listOf("entries", "archivedEntries", "results", "archivedResults")) for (entry in rows(root.optJSONArray(area))) {
        if (!sameScope(entry.optJSONObject("scope"), scope)) continue
        val observed = Observation()
        if (isProjection(entry)) {
          val marker = entry.getJSONObject("customerCleanup")
          val selected = targets.filter { it.optString("storeName") == marker.optString("storeName") && it.optString("recordId") == marker.optString("recordId") }
          if (selected.isEmpty()) continue
          if (!validProjection(entry)) observed.remaining(true)
          else inspectValue(entry.getJSONObject("retainedProjection"), marker.getString("storeName"), selected, guard, scope,
            proofs + rows(marker.optJSONArray("basis")).filter { basis -> basis.optString("requestId") == guard.optString("requestId") &&
              basis.optString("requestHash") == guard.optString("requestHash") && basis.optString("cleanupTargetHash") == guard.optString("targetHash") &&
              (basis.optString("storeName") !in salesStores || (basis.optString("evidenceSource") == "pc-request-manifest" &&
                rows(guard.optJSONArray("managedSalesSelections")).any { sameTarget(it, basis) && revision(it) == revision(basis) })) }, observed)
          count(observed); continue
        }
        if (area == "entries" || area == "archivedEntries") {
          val envelope = entry.optJSONObject("envelope") ?: continue // Body-free headers do not contain memo copies.
          val storeName = envelope.optString("storeName")
          if (!fields.containsKey(storeName)) continue
          val selected = targets.filter { it.optString("storeName") == storeName && it.optString("recordId") == envelope.optString("recordId") }
          if (selected.isEmpty()) continue
          inspectValue(envelope.optJSONObject("payload"), storeName, selected, guard, scope, proofs, observed)
          val payload = envelope.optJSONObject("payload")
          if (payload == null || payload.optString("id") != envelope.optString("recordId") ||
            envelope.optString("realmId") != scope.realmId || envelope.optString("deviceId") != scope.deviceId ||
            hash(envelope) != entry.optString("fingerprint") || envelope.optString("payloadHash") != hash(JSONObject()
              .put("storeName", storeName).put("recordId", envelope.opt("recordId")).put("operation", envelope.opt("operation"))
              .put("tombstone", envelope.opt("tombstone")).put("payload", payload))) observed.remaining(true)
        } else {
          for (ack in rows(entry.optJSONObject("response")?.optJSONArray("acknowledgements"))) {
            val storeName = ack.optString("storeName")
            if (!fields.containsKey(storeName)) {
              val payload = ack.optJSONObject("currentPayload")
              if (payload != null && payload.optString("customerId") == guard.optString("customerId") &&
                targets.any { it.optString("recordId") == payload.optString("id") }) observed.incomplete = true
              continue
            }
            val selected = targets.filter { it.optString("storeName") == storeName && it.optString("recordId") == ack.optString("recordId") }
            if (selected.isEmpty()) continue
            if (ack.has("currentPayload") && !ack.isNull("currentPayload")) ack.getJSONObject("currentPayload").let {
              if (it.optString("id") != ack.optString("recordId")) observed.remaining(true)
              else inspectValue(it, storeName, selected, guard, scope, proofs, observed)
            }
          }
        }
        count(observed)
      }
      if (benefits.isNotEmpty()) {
        if (benefitQueue == null) incomplete = true
        else for (area in listOf("entries", "results")) for (entry in rows(benefitQueue.optJSONArray(area))) {
          if (!sameScope(entry.optJSONObject("scope"), scope) || entry.optJSONObject("request")?.optString("customerId") != guard.optString("customerId")) continue
          val observed = Observation()
          inspectValue(entry.getJSONObject("request"), null, benefits, guard, scope, proofs, observed)
          entry.optJSONObject("response")?.optJSONObject("data")?.let { inspectValue(it, null, benefits, guard, scope, proofs, observed) }
          count(observed)
        }
      }
    }
    return JSONObject().put("area", "otherQueues").put("state", if (pending == 0 && !incomplete) "complete" else "pending")
      .put("processedCount", processed).put("pendingCount", if (incomplete) maxOf(1, pending) else pending)
      .put("reason", when { incomplete -> "inspection_incomplete"; mismatch -> "source_mismatch"; pending > 0 -> "original_not_confirmed"; else -> JSONObject.NULL })
  }

  /** Only responses already committed by the authenticated native benefit
   * exchange supply null-field evidence. Renderer request.proof is not read. */
  private fun trustedSelections(root: JSONObject, guard: JSONObject, scope: PairedSyncQueueStore.QueueScope, targets: List<JSONObject>): List<JSONObject> {
    val result = mutableListOf<JSONObject>()
    for (entry in rows(root.optJSONArray("results"))) {
      if (!sameScope(entry.optJSONObject("scope"), scope) || entry.optJSONObject("request")?.optString("customerId") != guard.optString("customerId")) continue
      val response = entry.optJSONObject("response") ?: continue
      if (hash(response) != entry.optString("responseHash") || response.opt("ok") != true || response.optString("realmId") != scope.realmId ||
        response.optString("storeId") != scope.storeId || response.optString("customerId") != guard.optString("customerId")) continue
      for (receipt in rows(response.optJSONArray("cleanupReceipts"))) {
        val proof = receipt.optJSONObject("proof") ?: continue
        if (receipt.optString("representation") != "benefit-memo-projection-v1" || receipt.optString("requestId") != guard.optString("requestId") ||
          receipt.optString("state") !in setOf("processed", "partial", "applied") ||
          receipt.optString("requestHash") != guard.optString("requestHash") || receipt.optString("targetHash") != guard.optString("targetHash") ||
          receipt.optString("storeId") != scope.storeId || receipt.optString("customerId") != guard.optString("customerId") ||
          proof.optString("realmId") != scope.realmId || proof.optString("storeId") != scope.storeId || proof.optString("customerId") != guard.optString("customerId")) continue
        val processed = rows(receipt.optJSONArray("processedTargets")); val pending = rows(receipt.optJSONArray("pendingTargets"))
        for (selection in rows(proof.optJSONArray("selections"))) if (store(selection) in benefitStores && targets.any { target ->
            sameTarget(selection, target) && processed.any { sameTarget(it, target) } && pending.none { sameTarget(it, target) } && revision(selection) == revision(target) &&
              selection.optString("requestId") == guard.optString("requestId") && selection.optString("requestHash") == guard.optString("requestHash") &&
              selection.optString("cleanupTargetHash") == guard.optString("targetHash") && selection.optString("storeId") == scope.storeId &&
              selection.optString("customerId") == guard.optString("customerId") }) result.add(selection)
      }
    }
    return result
  }

  private fun inspectValue(value: Any?, storeHint: String?, targets: List<JSONObject>, guard: JSONObject,
    scope: PairedSyncQueueStore.QueueScope, proofs: List<JSONObject>, observed: Observation) {
    val customer = guard.getString("customerId")
    fun walk(input: Any?, hint: String?, inheritedStore: String, inheritedCustomer: String, depth: Int) {
      if (depth > 64) { observed.incomplete = true; return }
      if (input is JSONArray) { for (index in 0 until input.length()) walk(input.get(index), hint, inheritedStore, inheritedCustomer, depth + 1); return }
      if (input !is JSONObject) return
      val storeId = input.optString("storeId", inheritedStore); val customerId = input.optString("customerId", inheritedCustomer)
      if (storeId != scope.storeId || customerId != customer) return
      val inferred = when {
        fields.containsKey(hint) -> hint
        input.has("accountId") && input.has("action") -> "benefitLedgerEntries"
        input.optJSONArray("lines") != null && input.optJSONObject("exchange") != null -> "bundlePurchases"
        else -> hint
      }
      val matching = targets.filter { it.optString("recordId") == input.optString("id") && it.optString("storeName") == inferred }
      // A financial row without its record identity cannot prove absence of
      // the selected copy, even if the surrounding transport is well formed.
      if (input.optString("id").isBlank() && targets.any { it.optString("storeName") == inferred &&
          (if (it.optString("field") == "exchange.reason") input.optJSONObject("exchange")?.has("reason") == true else input.has(it.optString("field"))) })
        observed.incomplete = true
      if (inferred == null && targets.any { it.optString("recordId") == input.optString("id") }) observed.incomplete = true
      for (target in matching) {
        val field = target.optString("field"); val targetStore = target.optString("storeName")
        val parent = if (field == "exchange.reason") input.optJSONObject("exchange") else input
        val key = if (field == "exchange.reason") "reason" else field
        observed.matched = true
        if (field !in fields.getValue(targetStore) || parent == null || !parent.has(key) || revision(input) == null || revision(input) != revision(target)) {
          observed.remaining(true); continue
        }
        if (parent.isNull(key)) {
          if (proofs.none { sameTarget(it, target) && revision(it) == revision(input) }) observed.remaining(true)
        } else {
          val selectedHash = hash(JSONObject().put("storeName", targetStore).put("recordId", input.getString("id"))
            .put("field", field).put("value", parent.get(key)).put("revision", revision(input)).put("relatedEvents", JSONArray()))
          observed.remaining(selectedHash != target.optString("hash"))
        }
      }
      // Exchange events also retain their own copy of the after-purchase reason.
      if (input.optString("action") == "exchange" && input.has("reason")) {
        val after = input.optJSONObject("after")
        if (targets.any { it.optString("storeName") == "bundlePurchases" && it.optString("recordId") == input.optString("purchaseId") }) {
          if (after == null) { observed.incomplete = true; return }
          val projected = JSONObject(PairedHubProtocol.canonicalJson(after))
          val exchange = projected.optJSONObject("exchange") ?: JSONObject().also { projected.put("exchange", it) }
          exchange.put("reason", input.get("reason")); walk(projected, "bundlePurchases", storeId, customerId, depth + 1)
        }
      }
      for (key in input.keys()) {
        if (key == "proof" || key == "cleanupReceipts") continue
        val child = input.get(key)
        if (key in setOf("requestFingerprint", "operationFingerprint") && child is String && !bodyFreeFingerprint.matches(child)) {
          val selected = proofs.any { it.optString("requestFingerprintHash") == hash(child) }
          if (selected) observed.remaining() else if (matching.isNotEmpty()) observed.remaining(true) else observed.incomplete = true
        }
        val nextHint = when (key) { "entries", "references" -> "benefitLedgerEntries"; "purchases", "purchase" -> "bundlePurchases"; else -> null }
        walk(child, nextHint, storeId, customerId, depth + 1)
      }
    }
    walk(value, storeHint, scope.storeId, customer, 0)
  }
}
