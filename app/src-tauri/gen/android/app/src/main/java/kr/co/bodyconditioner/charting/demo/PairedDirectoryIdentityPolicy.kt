package kr.co.bodyconditioner.charting.demo

import org.json.JSONObject

internal object PairedDirectoryIdentityPolicy {
  fun recoveryRegistrationId(directory: JSONObject): String? {
    val key = "recoveryRegistrationId"
    // Android's optString turns JSON null into the text "null". An absent
    // recovery registration is normal for a device that has never recovered.
    if (!directory.has(key) || directory.isNull(key)) return null
    val value = directory.get(key)
    require(value is String) { "INVALID_REQUEST" }
    return value.takeIf(String::isNotBlank)
  }
}
