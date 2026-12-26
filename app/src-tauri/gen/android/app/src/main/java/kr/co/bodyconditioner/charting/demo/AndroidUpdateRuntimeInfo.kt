package kr.co.bodyconditioner.charting.demo

import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

// Runtime module declarations and installed package facts only. This does not
// inspect or migrate stored queue/auth data, open a DB, or grant installation.
internal object AndroidUpdateRuntimeInfo {
  private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L

  fun currentSignerDigests(multiple: Boolean, contents: List<ByteArray>, history: List<ByteArray>?): List<String> {
    val current = if (multiple) contents else listOfNotNull(history?.lastOrNull())
    require(current.isNotEmpty() && current.all { it.isNotEmpty() })
    return current.map { certificate ->
      MessageDigest.getInstance("SHA-256").digest(certificate).joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }.distinct().sorted()
  }

  fun report(packageId: String, expectedPackageId: String, versionName: String?, versionCode: Long,
    currentSigners: List<String>, pairedHubProtocol: Int, syncQueueDocument: Int, localOfflineAuth: Int): JSONObject {
    require(packageId == expectedPackageId && packageId.matches(Regex("[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+")))
    require(!versionName.isNullOrBlank() && versionName == versionName.trim() && versionName.length <= 160
      && versionName.none { it.code < 32 || it.code == 127 || it == '\u2028' || it == '\u2029' })
    require(versionCode in 1..MAX_SAFE_INTEGER)
    require(currentSigners.isNotEmpty() && currentSigners == currentSigners.distinct().sorted()
      && currentSigners.all { it.matches(Regex("[a-f0-9]{64}")) })
    require(pairedHubProtocol > 0 && syncQueueDocument > 0 && localOfflineAuth > 0)
    return JSONObject().put("schema", "BC-ANDROID-RUNTIME-INFO-1").put("platform", "android")
      .put("package", JSONObject().put("packageId", packageId).put("versionName", versionName).put("versionCode", versionCode))
      .put("currentSignerSha256", JSONArray(currentSigners))
      .put("nativeFormats", JSONObject().put("pairedHubProtocol", pairedHubProtocol)
        .put("syncQueueDocument", syncQueueDocument).put("localOfflineAuth", localOfflineAuth))
  }
}
