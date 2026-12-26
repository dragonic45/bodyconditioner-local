package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate

internal object CloseRequestProtocol {
  private val id = Regex("^[a-zA-Z0-9_:.-]{1,160}$")
  private fun exact(value: JSONObject, keys: Set<String>) = value.keys().asSequence().toSet() == keys

  fun validate(input: JSONObject): JSONObject {
    require(input.toString().toByteArray(Charsets.UTF_8).size <= 128 * 1024
      && exact(input, setOf("expected", "request"))) { "INVALID_CLOSE_REQUEST" }
    val expected = input.getJSONObject("expected")
    val request = input.getJSONObject("request")
    require(exact(request, setOf("storeId", "cursor", "operations"))
      && id.matches(request.getString("storeId")) && request.getString("storeId") == expected.getString("storeId")) { "INVALID_CLOSE_REQUEST" }
    val cursor = request.get("cursor")
    require(cursor is Number && cursor.toString().matches(Regex("^[0-9]+$"))
      && cursor.toLong() in 0..9007199254740991L) { "INVALID_CLOSE_REQUEST" }
    val operations = request.getJSONArray("operations")
    require(operations.length() <= 25) { "INVALID_CLOSE_REQUEST" }
    val ids = mutableSetOf<String>()
    for (index in 0 until operations.length()) {
      val op = operations.getJSONObject(index)
      require(exact(op, setOf("schema", "id", "kind", "realmId", "storeId", "businessDate", "deviceId", "author", "authoredAt", "note"))
        && op.getString("schema") == "BC-CLOSE-REQUEST-1" && op.getString("kind") == "request"
        && listOf("id", "realmId", "storeId", "deviceId").all { id.matches(op.getString(it)) }
        && ids.add(op.getString("id"))
        && listOf("realmId", "storeId", "deviceId").all { op.getString(it) == expected.getString(it) }) { "INVALID_CLOSE_REQUEST" }
      require(LocalDate.parse(op.getString("businessDate")).toString() == op.getString("businessDate")) { "INVALID_CLOSE_REQUEST" }
      Instant.parse(op.getString("authoredAt"))
      val author = op.getJSONObject("author")
      require(exact(author, setOf("id", "role", "authorizationId")) && id.matches(author.getString("id"))
        && id.matches(author.getString("authorizationId")) && author.getString("role") in setOf("therapist", "director", "hq")) { "INVALID_CLOSE_REQUEST" }
      val note = op.getString("note")
      require(note.length <= 500 && note.trim() == note) { "INVALID_CLOSE_REQUEST" }
    }
    return request
  }
}
