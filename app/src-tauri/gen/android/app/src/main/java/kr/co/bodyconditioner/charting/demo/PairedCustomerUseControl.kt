package kr.co.bodyconditioner.charting.demo

import org.json.JSONArray
import org.json.JSONObject

/** Called only while committing a response from the pinned current PC. It
 * stores authority metadata, never edits an author's queued envelope. */
internal object PairedCustomerUseControl {
  private const val KEY = "customerUseControls"
  private fun objects(values: JSONArray) = (0 until values.length()).map { values.getJSONObject(it) }
  private fun canonical(value: Any?) = PairedHubProtocol.canonicalJson(value)
  private fun hash(value: Any?) = "sha256:${PairedHubProtocol.sha256Base64Url(canonical(value).toByteArray(Charsets.UTF_8))}"
  private fun invalid(): Nothing = throw QueueStoreException("CUSTOMER_USE_RECEIPT_INVALID")

  fun observe(root: JSONObject, scope: PairedSyncQueueStore.QueueScope, response: JSONObject) {
    if (!response.has(KEY)) return
    if (response.optString("realmId") != scope.realmId) invalid()
    val received = response.optJSONArray(KEY) ?: invalid()
    if (received.length() > 5000) invalid()
    val known = objects(root.optJSONArray(KEY) ?: JSONArray()).associateBy { "${it.optString("realmId")}:${it.optString("requestId")}" }.toMutableMap()
    for (control in objects(received)) {
      val selection = control.optJSONObject("selection") ?: invalid()
      val state = control.optString("state")
      val revision = control.optInt("revision")
      val body = JSONObject(canonical(control)); body.remove("authorityHash")
      if (control.optString("schema") != "customer-data-use-control-v1" || control.optString("realmId") != scope.realmId ||
        control.optString("storeId") != scope.storeId || control.optString("requestId").isBlank() ||
        selection.optString("customerId") != control.optString("customerId") || selection.optString("requestId") != control.optString("requestId") ||
        selection.optString("storeId") != scope.storeId || selection.optString("kind") != "health_record_use_restriction" ||
        !((state == "restricted" && revision == 1) || (state == "resumed" && revision == 2)) ||
        hash(body) != control.optString("authorityHash") || selection.optJSONArray("targets") == null) invalid()
      val key = "${scope.realmId}:${control.getString("requestId")}"
      val old = known[key]
      if (old != null && (revision < old.getInt("revision") || canonical(old.getJSONObject("selection")) != canonical(selection) ||
          revision == old.getInt("revision") && canonical(old) != canonical(control))) invalid()
      known[key] = JSONObject(canonical(control))
    }
    root.put(KEY, JSONArray().also { values -> known.values.forEach { values.put(it) } })
  }

  fun allowed(root: JSONObject, operation: JSONObject): Boolean {
    if (operation.optString("storeName") != "customerWorkspaces") return true
    val payload = operation.optJSONObject("payload") ?: return false
    val controls = objects(root.optJSONArray(KEY) ?: JSONArray()).filter { it.optString("realmId") == operation.optString("realmId") &&
      it.optString("customerId") == operation.optString("recordId") && it.optString("storeId") == payload.optString("storeId") }
    val active = controls.filter { it.optString("state") == "restricted" }
    if (active.isEmpty()) return true
    val refs = JSONArray().also { values -> controls.sortedBy { it.getString("requestId") }.forEach { control -> values.put(JSONObject()
      .put("requestId", control.getString("requestId")).put("revision", control.getInt("revision")).put("authorityHash", control.getString("authorityHash"))) } }
    if (canonical(payload.optJSONObject("metadata")?.optJSONArray("customerUseProjection")) != canonical(refs)) return false
    for (control in active) for (target in objects(control.getJSONObject("selection").getJSONArray("targets"))) {
      val store = target.optString("storeName")
      val id = target.optString("recordId")
      val record = if (store == "customers") payload.optJSONObject("customer") else objects(payload.optJSONArray(store) ?: JSONArray()).find { it.optString("id") == id }
      if (target.isNull("field")) { if (record != null) return false }
      else if (record == null || !record.isNull(target.getString("field"))) return false
      val history = if (store == "sharedNotes") "sharedNoteEvents" else if (store == "careEpisodes") "careEpisodeEvents" else null
      val link = if (store == "sharedNotes") "noteId" else "episodeId"
      if (history != null && objects(payload.optJSONArray(history) ?: JSONArray()).any { it.optString(link) == id }) return false
    }
    return true
  }
}
