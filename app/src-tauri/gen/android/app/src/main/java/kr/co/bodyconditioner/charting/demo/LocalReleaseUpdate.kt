package kr.co.bodyconditioner.charting.demo

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Base64
import android.util.JsonReader
import android.util.JsonToken
import androidx.core.content.FileProvider
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.StringReader
import java.net.Proxy
import java.nio.ByteBuffer
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Response

private const val APP_ID = "kr.co.bodyconditioner.charting.demo.local"
private const val MANIFEST = "https://raw.githubusercontent.com/dragonic45/bodyconditioner-local/main/updates/android.json"
private const val RELEASES = "https://github.com/dragonic45/bodyconditioner-local/releases/download/"
private const val PUBLIC_KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAErzJFUgPw2w3YCsutWXc2VbHRUvDglVV1q6s2auaRWZ1Gly35yeT+JMWdJYP2Mr3p9BzQf1IIGIoi2BgIH7RmXQ=="
private const val MAX_MANIFEST = 16384
private const val INVALID = "UPDATE_INVALID"
private const val CHANGED = "UPDATE_CHANGED"
private const val INSTALL_FAILED = "UPDATE_INSTALL_FAILED"
private const val DOWNLOAD_FAILED = "UPDATE_DOWNLOAD_FAILED"
private const val SPACE = "UPDATE_SPACE"
private class UpdateError(val code: String) : Exception()
private fun verify(valid: Boolean, code: String = INVALID) {
  if (!valid) throw UpdateError(code)
}

private data class Release(
  val version: String, val versionCode: Long, val tag: String,
  val file: String, val bytes: Long, val sha256: String,
)

private val versionPattern = Regex("(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})")
private fun compareVersions(a: String, b: String): Int {
  verify(versionPattern.matches(a) && versionPattern.matches(b))
  val right = b.split('.')
  for ((index, value) in a.split('.').withIndex()) {
    val order = value.toInt().compareTo(right[index].toInt())
    if (order != 0) return order
  }
  return 0
}

private fun decode(value: String): ByteArray {
  val decoded = Base64.decode(value, Base64.NO_WRAP)
  verify(decoded.isNotEmpty() && Base64.encodeToString(decoded, Base64.NO_WRAP) == value)
  return decoded
}

// JSON object keys must be unique. Numeric fields cannot be strings or floating point.
private fun fields(bytes: ByteArray, numbers: Set<String>, strings: Set<String>): Map<String, String> {
  val text = Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
  val values = mutableMapOf<String, String>()
  JsonReader(StringReader(text)).use { reader ->
    reader.beginObject()
    while (reader.hasNext()) {
      val name = reader.nextName()
      verify(name !in values && (name in numbers || name in strings))
      verify(reader.peek() == if (name in numbers) JsonToken.NUMBER else JsonToken.STRING)
      values[name] = reader.nextString()
    }
    reader.endObject()
    verify(reader.peek() == JsonToken.END_DOCUMENT && values.size == numbers.size + strings.size)
  }
  return values
}

private fun parseManifest(bytes: ByteArray): Release {
  verify(bytes.size in 1..MAX_MANIFEST)
  val envelope = fields(bytes, emptySet(), setOf("payload", "signature"))
  val payload = decode(envelope.getValue("payload"))
  val publicKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(decode(PUBLIC_KEY)))
  val verifier = Signature.getInstance("SHA256withECDSA")
  verifier.initVerify(publicKey)
  verifier.update(payload)
  verify(verifier.verify(decode(envelope.getValue("signature"))))
  val data = fields(payload, setOf("schema", "versionCode", "bytes"),
    setOf("platform", "appId", "version", "tag", "file", "sha256"))
  verify(data["schema"] == "1" && data["platform"] == "android" && data["appId"] == APP_ID)
  val version = data.getValue("version")
  val code = data.getValue("versionCode").toLong()
  val size = data.getValue("bytes").toLong()
  val tag = data.getValue("tag")
  val file = data.getValue("file")
  val hash = data.getValue("sha256")
  verify(versionPattern.matches(version) && code in 1..2100000000L && size in 1..536870912L)
  verify(tag.startsWith("v") && tag.endsWith("-local.1") &&
    versionPattern.matches(tag.removePrefix("v").removeSuffix("-local.1")))
  verify(file == "BodyConditioner-Local-$version-$code-arm64.apk")
  verify(Regex("[a-f0-9]{64}").matches(hash))
  return Release(version, code, tag, file, size, hash)
}

internal class LocalReleaseUpdate(private val activity: Activity) {
  private val busy = AtomicBoolean()
  private val worker = Executors.newSingleThreadExecutor()
  private val client by lazy {
    OkHttpClient.Builder().proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false)
      .retryOnConnectionFailure(false).connectTimeout(10, TimeUnit.SECONDS)
      .readTimeout(20, TimeUnit.SECONDS).callTimeout(5, TimeUnit.MINUTES).build()
  }
  @Volatile private var checked: Release? = null
  @Volatile private var ready: Release? = null
  @Volatile private var closed = false
  private val directory get() = File(activity.cacheDir, "android-updates/local-release")
  private val apk get() = File(directory, "verified.apk")

  fun close() {
    closed = true
    worker.shutdownNow()
    if (busy.get()) client.dispatcher.cancelAll()
  }

  fun execute(invoke: Invoke) {
    val args = invoke.getArgs()
    val action = args.opt("action") as? String
    val version = args.opt("version") as? String
    if (!BuildConfig.BC_LOCAL_ONLY || activity.packageName != APP_ID || closed ||
      action !in setOf("check", "download", "install") || version == null ||
      (action == "check" && version.isNotEmpty()) ||
      (action != "check" && !versionPattern.matches(version))) return invoke.reject(INVALID, INVALID)
    if (!busy.compareAndSet(false, true)) return invoke.reject("UPDATE_BUSY", "UPDATE_BUSY")
    try {
      worker.execute {
        try {
          val current = installed()
          val release = manifest()
          if (action != "check" && (checked != release || version != release.version)) {
            checked = null
            ready = null
            throw UpdateError(CHANGED)
          }
          val comparison = compareVersions(release.version, current.versionName ?: "")
          verify(comparison.compareTo(0) == release.versionCode.compareTo(code(current)))
          val state = when (action) {
            "check" -> {
              checked = if (comparison > 0) release else null
              if (ready != checked) ready = null
              if (comparison > 0) "available" else "current"
            }
            "download" -> {
              verify(comparison > 0 && checked == release && version == release.version, CHANGED)
              ready = null
              download(release, current)
              ready = release
              "ready"
            }
            else -> {
              verify(comparison > 0 && checked == release && ready == release && version == release.version, CHANGED)
              verifyApk(release, apk, current)
              "install"
            }
          }
          val result = JSObject().put("platform", "android").put("current", current.versionName)
            .put("version", release.version).put("bytes", release.bytes)
          activity.runOnUiThread {
            try {
              verify(!closed && !activity.isFinishing && !activity.isDestroyed, INSTALL_FAILED)
              val response = if (state == "install") openInstaller() else state
              if (response == "installing") {
                checked = null
                ready = null
              }
              invoke.resolve(JSObject.fromJSONObject(result.put("state", response)))
            } catch (_: Exception) {
              invoke.reject(INSTALL_FAILED, INSTALL_FAILED)
            } finally {
              busy.set(false)
            }
          }
        } catch (e: Exception) {
          val error = (e as? UpdateError)?.code ?: INVALID
          busy.set(false)
          invoke.reject(error, error)
        }
      }
    } catch (_: Exception) {
      busy.set(false)
      invoke.reject(INSTALL_FAILED, INSTALL_FAILED)
    }
  }

  private fun <T> request(url: String, asset: Boolean, consume: (Response) -> T): T {
    var target = url.toHttpUrl()
    repeat(6) {
      verify(target.isHttps && target.port == 443 && target.username.isEmpty() && target.password.isEmpty())
      verify(if (asset) target.host in setOf("github.com", "release-assets.githubusercontent.com")
        else target.host == "raw.githubusercontent.com")
      val request = okhttp3.Request.Builder().url(target).header("Accept-Encoding", "identity")
        .header("Cache-Control", "no-cache").build()
      client.newCall(request).execute().use { response ->
        if (response.code == 200) return consume(response)
        if (response.code !in setOf(301, 302, 303, 307, 308)) {
          throw UpdateError(if (asset) DOWNLOAD_FAILED else "UPDATE_OFFLINE")
        }
        verify(asset)
        target = target.resolve(response.header("Location") ?: throw UpdateError(INVALID))
          ?: throw UpdateError(INVALID)
      }
    }
    throw UpdateError(INVALID)
  }

  private fun manifest(): Release {
    val bytes = try {
      request(MANIFEST, false) { response ->
        val body = response.body ?: throw UpdateError(INVALID)
        verify(body.contentLength() <= MAX_MANIFEST)
        val source = body.source()
        verify(!source.request(MAX_MANIFEST + 1L))
        source.readByteArray()
      }
    } catch (_: IOException) {
      throw UpdateError("UPDATE_OFFLINE")
    }
    return parseManifest(bytes)
  }

  private fun download(release: Release, current: PackageInfo) {
    verify(directory.isDirectory || directory.mkdirs(), SPACE)
    verify(directory.usableSpace >= release.bytes + 8L * 1024 * 1024, SPACE)
    val part = try {
      File.createTempFile("release-", ".part", directory)
    } catch (_: IOException) {
      throw UpdateError(DOWNLOAD_FAILED)
    }
    try {
      request("$RELEASES${release.tag}/${release.file}", true) { response ->
        val body = response.body ?: throw UpdateError(DOWNLOAD_FAILED)
        verify(body.contentLength() == -1L || body.contentLength() == release.bytes)
        val input = body.byteStream()
        FileOutputStream(part).use { output ->
          var total = 0L
          val buffer = ByteArray(64 * 1024)
          while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            total += count
            verify(total <= release.bytes)
            output.write(buffer, 0, count)
          }
          verify(total == release.bytes)
          output.fd.sync()
        }
      }
      verifyApk(release, part, current)
      verify(part.renameTo(apk), DOWNLOAD_FAILED)
    } catch (_: IOException) {
      throw UpdateError(if (directory.usableSpace < release.bytes - part.length()) SPACE else DOWNLOAD_FAILED)
    } finally {
      part.delete()
    }
  }

  @Suppress("DEPRECATION")
  private val flags get() = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES
    else PackageManager.GET_SIGNATURES

  @Suppress("DEPRECATION")
  private fun installed(): PackageInfo = activity.packageManager.getPackageInfo(APP_ID, flags)

  @Suppress("DEPRECATION")
  private fun code(info: PackageInfo): Long = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode
    else info.versionCode.toLong()

  @Suppress("DEPRECATION")
  private fun signers(info: PackageInfo): Set<String> {
    val signatures = if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners else info.signatures
    return signatures.orEmpty().map { it.toCharsString() }.toSet().also { verify(it.isNotEmpty()) }
  }

  private fun verifyApk(release: Release, file: File, current: PackageInfo) {
    verify(file.isFile && file.length() == release.bytes)
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val buffer = ByteArray(64 * 1024)
      while (true) {
        val count = input.read(buffer)
        if (count < 0) break
        digest.update(buffer, 0, count)
      }
    }
    verify(digest.digest().joinToString("") { "%02x".format(it) } == release.sha256)
    @Suppress("DEPRECATION")
    val info = activity.packageManager.getPackageArchiveInfo(file.absolutePath, flags) ?: throw UpdateError(INVALID)
    verify(info.packageName == APP_ID && info.versionName == release.version &&
      code(info) == release.versionCode && code(info) > code(current) && signers(info) == signers(current))
  }

  private fun openInstaller(): String {
    if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
      activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$APP_ID")))
      return "permission"
    }
    val uri = FileProvider.getUriForFile(activity, "$APP_ID.fileprovider", apk)
    activity.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION))
    return "installing"
  }
}
