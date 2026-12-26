package kr.co.bodyconditioner.charting.demo

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.Manifest
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiInfo
import android.net.wifi.WifiManager
import android.net.wifi.WifiNetworkSuggestion
import android.net.wifi.WifiNetworkSpecifier
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import android.os.SystemClock
import android.provider.Settings
import android.net.Uri
import androidx.core.content.FileProvider
import androidx.core.app.NotificationCompat
import androidx.activity.result.ActivityResult
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ProcessLifecycleOwner
import app.tauri.PermissionState
import app.tauri.annotation.Command
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStreamWriter
import java.net.ConnectException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NoRouteToHostException
import java.net.Proxy
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URI
import java.net.UnknownHostException
import java.security.GeneralSecurityException
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec
import java.time.Instant
import java.time.Duration
import java.util.Base64
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.Executors
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLPeerUnverifiedException
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManager
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager

private const val PREFS_NAME = "bc_paired_hub_profile_v1"
private const val SIGNING_ALIAS = "bc_paired_hub_signing_v1"
private const val GRANT_ALIAS = "bc_paired_hub_grant_v1"
private const val STORE_NETWORK_ALIAS = "bc_store_network_v1"
private const val MAX_RESPONSE_BYTES = 1024 * 1024
private val fieldVisitDevelopmentApk = BuildConfig.APPLICATION_ID == "kr.co.bodyconditioner.charting.demo.fieldvisitdev"
private val HUB_PORT = if (fieldVisitDevelopmentApk) 43281 else 43181
private val HUB_DISCOVERY_PORT = if (fieldVisitDevelopmentApk) 43283 else 43183
private const val FIELD_VISIT_DEVELOPMENT_REALM = "demo-paired-fold-validation"

private fun allowsFieldVisitPairing(realmId: String) =
  if (BuildConfig.BC_LOCAL_ONLY) realmId == "demo-paired-fold"
  else fieldVisitDevelopmentApk == (realmId == FIELD_VISIT_DEVELOPMENT_REALM)
private const val HUB_DISCOVERY_MARKER = "BCDISC2"
private const val HUB_DISCOVERY_PACKET_BYTES = 512
private const val HUB_DISCOVERY_WAIT_MS = 6_000L
private const val WIFI_READY_WAIT_MS = 20_000L
private const val LAN_READY_WAIT_MS = 1_500L
private const val DISCOVERY_PARALLELISM = 24
private const val DISCOVERY_CONNECT_TIMEOUT_MS = 600
private const val DISCOVERY_READ_TIMEOUT_MS = 900
private const val DISCOVERY_BUDGET_MS = 8_000L
private const val BLE_SCAN_TIMEOUT_MS = 12_000L
private const val BLE_GATT_OPERATION_TIMEOUT_MS = 30_000L
private const val BLE_BOND_POLL_INTERVAL_MS = 500L
private const val BLE_BOND_TIMEOUT_MS = 90_000L
private const val BLE_BOND_START_GRACE_MS = 5_000L
private const val BLE_PERMISSION_ALIAS = "bluetoothNearby"
private const val PAIRING_PERMISSION_ALIAS = "pairingNearbyAll"
private const val PAIRING_S_PERMISSION_ALIAS = "pairingNearbyS"
private const val BLE_LEGACY_LOCATION_ALIAS = "bluetoothLegacyLocation"
private const val STORE_WIFI_PERMISSION_ALIAS = "storeWifiNearby"
private const val CONSULTATION_MICROPHONE_PERMISSION_ALIAS = "consultationMicrophone"
private const val TABLET_CAPTION_WAIT_MS = 120_000L
private const val STORE_WIFI_CONNECT_TIMEOUT_MS = 30_000L
private val BLE_PROVISIONING_SERVICE_UUID = UUID.fromString("8d9a5f10-6a2f-4b3a-9d71-4cb831ec2a01")
private val BLE_PROVISIONING_PAYLOAD_UUID = UUID.fromString("8d9a5f11-6a2f-4b3a-9d71-4cb831ec2a01")

@TauriPlugin(permissions = [
  Permission(
    strings = [Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT],
    alias = BLE_PERMISSION_ALIAS,
  ),
  Permission(
    strings = [Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.NEARBY_WIFI_DEVICES],
    alias = PAIRING_PERMISSION_ALIAS,
  ),
  Permission(
    strings = [Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.ACCESS_FINE_LOCATION],
    alias = PAIRING_S_PERMISSION_ALIAS,
  ),
  Permission(
    strings = [Manifest.permission.ACCESS_FINE_LOCATION],
    alias = BLE_LEGACY_LOCATION_ALIAS,
  ),
  Permission(
    strings = [Manifest.permission.NEARBY_WIFI_DEVICES],
    alias = STORE_WIFI_PERMISSION_ALIAS,
  ),
  Permission(
    strings = [Manifest.permission.RECORD_AUDIO],
    alias = CONSULTATION_MICROPHONE_PERMISSION_ALIAS,
  ),
])
class PairedHubPlugin(private val activity: Activity) : Plugin(activity) {
  private data class PreparedSignedHubPost(
    val offer: PairedHubProtocol.PairingOffer,
    val path: String,
    val envelope: JSONObject,
    val signed: JSONObject,
  )
  private val shopPresence = ShopPresenceGuard.get(activity)
  private val customerHandoff = CustomerSignatureHandoffStore.get(activity)
  @Volatile private var signaturePresentationBinding:CustomerSignatureHandoffPolicy.Binding?=null
  private val prefs: SharedPreferences =
    activity.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  private val offlineAuthStore = LocalOfflineAuthStore(activity)
  private val voiceStoreAccess = RetryableVoiceStoreAccess {
    ConsultationRecordingStore.get(activity)
  }
  private val voiceStore: ConsultationRecordingStore
    get() = try {
      voiceStoreAccess.get()
    } catch (error: Exception) {
      throw HubException("VOICE_STORAGE_UNAVAILABLE")
    }
  private val authStateLock = Any()
  private val androidTrialInstallJournal by lazy {
    AndroidTrialInstallJournal(AndroidTrialInstallJournalAndroid(File(activity.noBackupFilesDir, "android-trial-install-v1/latest.json")),
      sign = { value -> signBase64Url(value, existingSigningKeyPairForRecovery().private) },
      verify = { value, encoded ->
        val signature = Signature.getInstance("SHA256withECDSA")
        signature.initVerify(existingSigningKeyPairForRecovery().public)
        signature.update(value.toByteArray(Charsets.UTF_8))
        signature.verify(PairedHubProtocol.base64UrlDecode(encoded))
      }, processToken = AndroidTrialInstallJournal.CURRENT_PROCESS_TOKEN)
  }
  private val networkExecutor = Executors.newSingleThreadExecutor { task ->
    Thread(task, "bc-paired-hub-io").apply { isDaemon = true }
  }
  private val assignedOnly = AssignedChartVault.isAssignedPackage(activity.packageName)
  // No ordinary queue instance, dispatcher, activation or retry on the field app.
  private val generalQueue = if (assignedOnly) null else PairedSyncQueueCoordinator.get(activity)
  private val syncQueueCoordinator get() = generalQueue ?: throw HubException("ASSIGNED_SCOPE_REQUIRED")
  private val voiceTransferGate = ConsultationRecordingTransferGate(SystemClock::elapsedRealtime)
  private val voiceTransferHandler = Handler(Looper.getMainLooper())
  private val liveCaptionPermission = AtomicBoolean(false)
  private val liveCaptionLock = Any()
  private var liveCaptionGeneration = 0L
  private data class TabletCaptionWait(val receiptId: String, val activationId: String,
    val binding: CustomerSignatureHandoffPolicy.Binding, @Volatile var expiresAt: Long)
  private var tabletCaptionScreenHeld = false
  @Volatile private var tabletCaptionWait: TabletCaptionWait? = null
  private val liveCaptionMicrophone = LiveCaptionMicrophone {
    ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
  }
  private val shopPrivacyListener: () -> Unit = {
    voiceTransferHandler.post {
      if (shopPresence.status().optBoolean("protected", true)) stopVoiceCapture("customer_data_protected")
    }
  }
  private val syncQueueDispatcher = PairedSyncQueueCoordinator.DrainDispatcher { trigger, completion ->
    dispatchQueuedSync(trigger, completion)
  }
  private val localAuthExecutor = Executors.newSingleThreadExecutor { task ->
    Thread(task, "bc-local-auth").apply { isDaemon = true }
  }
  private val accountLoginExecutor = Executors.newSingleThreadExecutor { task ->
    Thread(task, "bc-mobile-account-login").apply { isDaemon = true }
  }
  @Volatile private var mobileDirectAccountMode = false
  @Volatile private var mobileSocialGeneration: Long? = null
  @Volatile private var nearbyPairingSession: NearbyPairingSession? = null
  @Volatile private var pendingStoreNetworkPairing: PendingStoreNetworkPairing? = null
  @Volatile private var storeNetworkLease: StoreNetworkLease? = null
  @Volatile private var lastPinnedNetwork: Network? = null
  @Volatile private var lastVerifiedAuthorityInstanceId: String? = null
  private data class StaffPrivateRoute(val endpoint: URI, val network: Network, val relay: StaffHttpsRelayRoute? = null)
  private data class StaffPrivateSession(val scope: String, val route: StaffPrivateRoute,
    val authorizationId: String, val generation: Long, val grant: JSONObject)
  @Volatile private var staffPrivateSession: StaffPrivateSession? = null
  @Volatile private var staffPrivateVerifiedAt = 0L
  @Volatile private var staffPrivateError: String? = null
  @Volatile private var localAuthorization: LocalOfflineAuthorization? = null
    set(value) {
      field = value
      if (value == null) shopPresence.authorizationChanged()
    }
  private val shopLocalAuthorizer: () -> String? = {
    runCatching {
      val author = localAuthorization ?: return@runCatching null
      ensureAuthenticationEntryAllowed(readOnly = true)
      val profile = currentProfile()
      if (author.realmId != profile.realmId || author.deviceId != profile.deviceId || author.storeId != profile.storeId
        || author.role !in setOf("therapist", "director", "hq")) return@runCatching null
      // Covers both PIN work and an already verified, device-bound account
      // receipt. Merely possessing a saved PC approval never opens records.
      // This callback is called under the presence lock: no auth mutation or
      // authStateLock acquisition, including when the 24-hour clock expires.
      if (author.centralSessionExpiresAt != null && currentCentralAuthorization(readOnly = true)?.id != author.id)
        return@runCatching null
      JSONArray(listOf(profile.realmId, profile.deviceId, profile.storeId, profile.spkiSha256)).toString()
    }.getOrNull()
  }
  private val lanApprovalLock = Any()
  private val lanApprovalEpoch = AtomicLong(0)
  private val lanApprovalCandidates = linkedMapOf<String, LanApprovalCandidate>()
  @Volatile private var lanApprovalAttempt: LanApprovalAttempt? = null
  @Volatile private var pendingVoiceStartFence: VoiceSessionFence? = null
  private val pendingAuthBoundConnections = mutableSetOf<HttpsURLConnection>()
  private val networkCommandContext = ThreadLocal<NetworkCommandContext?>()
  private val emergencyGeneration = ThreadLocal<Long?>()

  init {
    shopPresence.attachLocalAuthorizer(shopLocalAuthorizer)
    shopPresence.listen(shopPrivacyListener)
    if (!assignedOnly) {
      syncQueueCoordinator.attachDispatcher(syncQueueDispatcher)
      ConsultationRecordingTransferSignal.attach { voiceTransferHandler.post { requestSavedVoiceTransfer() } }
      val activeQueueScope = runCatching {
        if (!hasCompleteIdentityProfile()) return@runCatching false
        syncQueueCoordinator.activateScope(currentQueueScope())
        true
      }.getOrDefault(false)
      runCatching { syncQueueCoordinator.scheduleRetryJob() }
      runCatching {
        if (activeQueueScope && hasActiveGrant()) {
          // Queue recovery is an auxiliary transfer concern. A corrupt or
          // unavailable queue must remain diagnosable through the queue commands,
          // but must not turn a successfully persisted PIN login into auth failure.
          runCatching { generalQueue?.authenticationRestored() }
        }
      }
    }
    WorkbookExportSessionGuard.install(activity) {
      synchronized(authStateLock) {
        ensureAuthenticationEntryAllowed(readOnly = true)
        val profile = currentProfile()
        val author = localAuthorization
        val actorId = author?.staffId ?: prefs.getString("actorId", null)?.takeIf { hasActiveGrant() }
          ?: throw HubException("AUTH_REQUIRED")
        val role = author?.role ?: prefs.getString("actorRole", null)
        require(role in setOf("director", "hq")) { "FORBIDDEN" }
        if (author != null) {
          require(author.realmId == profile.realmId && author.deviceId == profile.deviceId && author.storeId == profile.storeId) { "AUTH_SESSION_SUPERSEDED" }
          require(author.centralSessionExpiresAt == null || currentCentralAuthorization(readOnly = true)?.id == author.id) { "HQ_EMAIL_SESSION_EXPIRED" }
        }
        val authorizationId = author?.id ?: prefs.getString("attributionAuthGrantId", null)?.takeIf(String::isNotBlank)
          ?: throw HubException("AUTH_REQUIRED")
        JSONArray(listOf(prefs.getLong("authGeneration", 0), profile.realmId, profile.deviceId, profile.storeId,
          actorId, role, authorizationId, author?.centralSessionExpiresAt)).toString()
      }
    }
  }

  override fun onDestroy() {
    stopLiveCaption()
    (activity as? MainActivity)?.staffFieldGate?.close()
    (activity as? MainActivity)?.memberWorkspace?.dispose()
    fieldWorker.shutdownNow()
    WorkbookExportSessionGuard.clear(activity)
    shopPresence.detachLocalAuthorizer(shopLocalAuthorizer)
    shopPresence.unlisten(shopPrivacyListener)
    super.onDestroy()
  }

  @Command
  fun hubPair(invoke: Invoke) {
    try {
      customerHandoff.policy.requireStaffEntry()
      requireNetworkCleanupComplete()
      val args = invoke.getArgs()
      if (args.optBoolean("scanQr", false)) {
        scanPairingQr(invoke)
        return
      }
      val qrPayload = args.optString("qrPayload", "").trim()
      if (qrPayload.isNotBlank()) {
        beginScannedPairing(
          invoke,
          PairedHubProtocol.parseScannedPairingBootstrap(qrPayload),
          reconnect = false,
        )
      } else {
        runNetworkCommand(invoke, "PAIR_FAILED", allowStoreNetworkSwitch = true) {
          val rawOffer = args.getString("pairingOffer", "") ?: ""
          val offer = PairedHubProtocol.parsePairingOffer(rawOffer)
          val pairingCode = args.getString("pairingCode", "") ?: ""
          val displayedFingerprint = PairedHubProtocol.normalizeFingerprint(args.getString("displayedFingerprint", "") ?: "")
          completePairing(invoke, rawOffer, offer, pairingCode, displayedFingerprint)
        }
      }
    } catch (error: Exception) {
      reject(invoke, "PAIR_FAILED", error)
    }
  }

  @Command
  fun hubReconnect(invoke: Invoke) {
    try {
      require(prefs.contains("deviceId")) { "UNPAIRED" }
      val allowStoreNetworkSwitch = invoke.getArgs().optBoolean("allowStoreNetworkSwitch", false)
      runNetworkCommand(invoke, "RECONNECT_FAILED", allowStoreNetworkSwitch = allowStoreNetworkSwitch) {
        reconnectStoredHub(invoke)
      }
    } catch (error: Exception) {
      reject(invoke, "RECONNECT_FAILED", error)
    }
  }

  @Command
  fun hubRefreshProfileFromQr(invoke: Invoke) {
    try {
      customerHandoff.policy.requireStaffEntry()
      require(prefs.contains("deviceId")) { "UNPAIRED" }
      val confirmIdentityRecovery = invoke.getArgs().optBoolean("confirmIdentityRecovery", false)
      val options = GmsBarcodeScannerOptions.Builder()
        .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
        .build()
      GmsBarcodeScanning.getClient(activity, options).startScan()
        .addOnSuccessListener { barcode ->
          val payload = barcode.rawValue ?: ""
          try {
            beginScannedPairing(
              invoke,
              PairedHubProtocol.parseScannedPairingBootstrap(payload),
              reconnect = true,
              confirmIdentityRecovery = confirmIdentityRecovery,
            )
          } catch (error: Exception) {
            reject(invoke, "RECONNECT_FAILED", error)
          }
        }
        .addOnCanceledListener {
          invoke.reject("QR_SCAN_CANCELLED", "QR_SCAN_CANCELLED")
        }
        .addOnFailureListener {
          invoke.reject("QR_SCANNER_UNAVAILABLE", "QR_SCANNER_UNAVAILABLE")
        }
    } catch (error: Exception) {
      reject(invoke, "RECONNECT_FAILED", error)
    }
  }

  @Command
  fun hubPairNearby(invoke: Invoke) {
    try {
      customerHandoff.policy.requireStaffEntry()
      requireNetworkCleanupComplete()
    } catch (error: Exception) {
      reject(invoke, "PAIR_FAILED", error)
      return
    }
    val reconnect = invoke.getArgs().optBoolean("reconnect", false)
    if (reconnect && !prefs.contains("deviceId")) {
      invoke.reject("UNPAIRED", "UNPAIRED")
      return
    }
    if (reconnect) {
      val allowStoreNetworkSwitch = invoke.getArgs().optBoolean("allowStoreNetworkSwitch", false)
      runNetworkCommand(invoke, "RECONNECT_FAILED", allowStoreNetworkSwitch = allowStoreNetworkSwitch) {
        reconnectStoredHub(invoke)
      }
      return
    }
    val alias = pairingPermissionAlias()
    if (getPermissionState(alias) != PermissionState.GRANTED) {
      prefs.edit().putBoolean("pairingPermissionRequested", true).apply()
      requestPermissionForAlias(alias, invoke, "nearbyPermissionResult")
      return
    }
    startNearbyPairing(invoke, reconnect)
  }

  @Command
  fun hubLanApproval(invoke: Invoke) {
    if (customerHandoff.active()) {
      invoke.reject("CUSTOMER_SIGNATURE_HANDOFF_ACTIVE", "CUSTOMER_SIGNATURE_HANDOFF_ACTIVE")
      return
    }
    val args = invoke.getArgs()
    val action = args.optString("action")
    val payload = args.optJSONObject("payload") ?: JSONObject()
    if (action !in setOf("discover", "begin", "confirm", "poll", "cancel", "complete")) {
      invoke.reject("LAN_APPROVAL_INVALID_ACTION", "LAN_APPROVAL_INVALID_ACTION")
      return
    }
    if (action == "cancel") {
      cancelLanApprovalImmediately(invoke, payload)
      return
    }
    runNetworkCommand(invoke, "LAN_APPROVAL_FAILED", allowStoreNetworkSwitch = false) {
      val result = when (action) {
        "discover" -> discoverLanApprovalCandidates()
        "begin" -> beginLanApproval(payload)
        "confirm" -> confirmLanApproval(payload)
        "poll" -> pollLanApproval(payload)
        "complete" -> completeLanApproval(payload)
        else -> throw HubException("LAN_APPROVAL_INVALID_ACTION")
      }
      invoke.resolve(result)
    }
  }

  @PermissionCallback
  fun nearbyPermissionResult(invoke: Invoke) {
    val reconnect = invoke.getArgs().optBoolean("reconnect", false)
    val alias = pairingPermissionAlias()
    if (getPermissionState(alias) != PermissionState.GRANTED) {
      val code = if (pairingPermissionPermanentlyDenied()) "PAIRING_PERMISSION_PERMANENTLY_DENIED" else "PAIRING_PERMISSION_DENIED"
      invoke.reject(code, code)
      return
    }
    startNearbyPairing(invoke, reconnect)
  }

  @PermissionCallback
  fun storeWifiPermissionResult(invoke: Invoke) {
    val pending = pendingStoreNetworkPairing
    pendingStoreNetworkPairing = null
    if (pending == null) {
      invoke.reject("PAIR_FAILED", "PAIR_FAILED")
      return
    }
    val alias = storeWifiPermissionAlias()
    if (getPermissionState(alias) != PermissionState.GRANTED) {
      val code = if (storeWifiPermissionPermanentlyDenied()) "STORE_WIFI_PERMISSION_PERMANENTLY_DENIED" else "STORE_WIFI_PERMISSION_DENIED"
      invoke.reject(code, code)
      return
    }
    startScannedPairing(invoke, pending.bootstrap, pending.reconnect, pending.confirmIdentityRecovery)
  }

  private fun beginScannedPairing(
    invoke: Invoke,
    bootstrap: PairedHubProtocol.ScannedPairingBootstrap,
    reconnect: Boolean,
    confirmIdentityRecovery: Boolean = false,
  ) {
    require(allowsFieldVisitPairing(bootstrap.pairing.offer.realmId)) { "REALM_MISMATCH" }
    if (bootstrap.storeNetwork == null) {
      startScannedPairing(invoke, bootstrap, reconnect, confirmIdentityRecovery)
      return
    }
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      invoke.reject("STORE_WIFI_UNSUPPORTED", "STORE_WIFI_UNSUPPORTED")
      return
    }
    val alias = storeWifiPermissionAlias()
    if (getPermissionState(alias) == PermissionState.GRANTED) {
      startScannedPairing(invoke, bootstrap, reconnect, confirmIdentityRecovery)
      return
    }
    synchronized(this) {
      if (pendingStoreNetworkPairing != null) {
        invoke.reject("PAIRING_IN_PROGRESS", "PAIRING_IN_PROGRESS")
        return
      }
      pendingStoreNetworkPairing = PendingStoreNetworkPairing(bootstrap, reconnect, confirmIdentityRecovery)
    }
    prefs.edit().putBoolean("storeWifiPermissionRequested", true).apply()
    requestPermissionForAlias(alias, invoke, "storeWifiPermissionResult")
  }

  @Command
  fun hubOpenPermissionSettings(invoke: Invoke) {
    try {
      activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.parse("package:${activity.packageName}")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      })
      invoke.resolve(JSObject().put("opened", true).put("syntheticDataOnly", true))
    } catch (_: Exception) {
      invoke.reject("PERMISSION_SETTINGS_UNAVAILABLE", "PERMISSION_SETTINGS_UNAVAILABLE")
    }
  }

  private fun startScannedPairing(
    invoke: Invoke,
    bootstrap: PairedHubProtocol.ScannedPairingBootstrap,
    reconnect: Boolean,
    confirmIdentityRecovery: Boolean = false,
  ) {
    runNetworkCommand(
      invoke,
      if (reconnect) "RECONNECT_FAILED" else "PAIR_FAILED",
      allowStoreNetworkSwitch = true,
    ) {
      val lanNetwork = currentLanWifiNetworkOrNull()
      if (lanNetwork != null) {
        QrLanRediscoveryCoordinator.connect(
          directConnect = {
            completeScannedPairing(invoke, bootstrap.pairing, reconnect, lanNetwork, confirmIdentityRecovery)
          },
          directErrorCode = { error -> classifyNativeError(error, if (reconnect) "RECONNECT_FAILED" else "PAIR_FAILED") },
          rediscoverAndConnect = {
            val rediscovered = rediscoverPairingOnNetwork(bootstrap.pairing, lanNetwork)
            if (rediscovered == null) {
              null
            } else {
              completeScannedPairing(invoke, rediscovered, reconnect, lanNetwork, confirmIdentityRecovery)
              Unit
            }
          }
        )
        return@runNetworkCommand
      }

      // A regular bc-pair QR never authorizes a store-hotspot request. The
      // credentials must be present in the explicitly selected auxiliary QR.
      val storeNetwork = bootstrap.storeNetwork ?: throw HubException("HUB_UNREACHABLE")
      val hotspotNetwork = connectStoreNetwork(storeNetwork)
      encryptAndStoreNetwork(storeNetwork)
      val pairing = rediscoverPairingOnNetwork(bootstrap.pairing, hotspotNetwork)
        ?: throw HubException("HUB_UNREACHABLE")
      completeScannedPairing(invoke, pairing, reconnect, hotspotNetwork, confirmIdentityRecovery)
    }
  }

  private fun completeScannedPairing(
    invoke: Invoke,
    pairing: PairedHubProtocol.PairingBootstrap,
    reconnect: Boolean,
    wifiNetwork: Network,
    confirmIdentityRecovery: Boolean = false,
  ) {
    if (reconnect) {
      completeReconnect(invoke, pairing, wifiNetwork, confirmIdentityRecovery)
      return
    }
    completePairing(
      invoke,
      pairing.offer.raw,
      pairing.offer,
      pairing.pairingCode,
      pairing.hubSpkiSha256,
      pairing.offer.pairingVersion,
      wifiNetwork,
    )
  }

  private fun storeWifiPermissionAlias(): String {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      STORE_WIFI_PERMISSION_ALIAS
    } else {
      BLE_LEGACY_LOCATION_ALIAS
    }
  }

  private fun pairingPermissionAlias(): String = when {
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> PAIRING_PERMISSION_ALIAS
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> PAIRING_S_PERMISSION_ALIAS
    else -> BLE_LEGACY_LOCATION_ALIAS
  }

  private fun pairingPermissionPermanentlyDenied(): Boolean {
    if (!prefs.getBoolean("pairingPermissionRequested", false)) return false
    val permissions = when {
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.NEARBY_WIFI_DEVICES)
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
      else -> listOf(Manifest.permission.ACCESS_FINE_LOCATION)
    }
    return permissions.any { permission -> !activity.shouldShowRequestPermissionRationale(permission) }
  }

  private fun storeWifiPermissionPermanentlyDenied(): Boolean {
    if (!prefs.getBoolean("storeWifiPermissionRequested", false)) return false
    val permission = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) Manifest.permission.NEARBY_WIFI_DEVICES else Manifest.permission.ACCESS_FINE_LOCATION
    return !activity.shouldShowRequestPermissionRationale(permission)
  }

  private fun hasRetiredPcSession(): Boolean = MobileCentralSessionPolicy.retiredPcSession(
    prefs.getBoolean("centralSessionActive", false), prefs.contains("pcCurrentSessionRevision"),
  )

  private fun currentCentralAuthorization(readOnly: Boolean = false): LocalOfflineAuthorization? {
    if (BuildConfig.BC_LOCAL_ONLY || hasRetiredPcSession()) return null
    return offlineAuthStore.centralSession(
      currentProfile(), System.currentTimeMillis(), SystemClock.elapsedRealtime(),
      Settings.Global.getInt(activity.contentResolver, Settings.Global.BOOT_COUNT, -1),
      readOnly = readOnly,
    )
  }

  private fun beginCentralAuthentication(): Long {
    val generation = beginAuthenticationAttempt()
    synchronized(authStateLock) {
      requireAuthenticationAttemptCurrent(generation)
      offlineAuthStore.endCentralSession()
      localAuthorization = null
      clearAuthenticationState(preserveLastActor = true)
      runCatching { generalQueue?.pauseForAuthBoundary("AUTH_REQUIRED") }
    }
    return generation
  }

  @Command
  fun hubEmailLogin(invoke: Invoke) {
    if (BuildConfig.BC_LOCAL_ONLY) return invoke.reject("PLATFORM_NOT_SUPPORTED", "PLATFORM_NOT_SUPPORTED")
    try {
      val input = invoke.getArgs().getJSONObject("input")
      when (input.getString("action")) {
        // Pairing establishes a trusted device, never the identity of its operator.
        "pc-current-status", "pc-current-adopt" -> throw HubException("HQ_PC_CURRENT_SESSION_UNAVAILABLE")
        "status" -> {
          ensureAuthenticationEntryAllowed(allowExpiredCentral = true)
          val current = currentCentralAuthorization()?.let { auth ->
            JSONObject().put("displayName", auth.displayName).put("email", offlineAuthStore.centralSessionEmail() ?: JSONObject.NULL)
              .put("expiresAt", Instant.ofEpochMilli(auth.centralSessionExpiresAt!!).toString())
          }
          invoke.resolve(JSObject().put("configured", true).put("current", current ?: JSONObject.NULL).put("accounts", JSONArray()))
        }
        "resume" -> {
          val generation = beginAuthenticationAttempt()
          localAuthExecutor.execute {
            try {
              val authorization = synchronized(authStateLock) {
                requireAuthenticationAttemptCurrent(generation)
                val saved = currentCentralAuthorization() ?: throw HubException("HQ_EMAIL_SESSION_EXPIRED")
                stopVoiceForActorSwitch(saved.staffId)
                clearAuthenticationState(preserveLastActor = true)
                if (!prefs.edit().putString("lastActorId", saved.staffId).putString("attributionAuthGrantId", saved.id)
                    .putBoolean("centralSessionActive", true).commit()) {
                  throw HubException("DEVICE_SECURITY_FAILED")
                }
                localAuthorization = saved
                saved
              }
              runCatching { generalQueue?.authenticationRestored() }
              shopPresence.authorizationChanged()
              invoke.resolve(JSObject.fromJSONObject(buildLocalAuthPublicResult(authorization).put("ok", true)))
            } catch (error: Exception) { reject(invoke, "HQ_AUTH_LOGIN_REQUIRED", error) }
          }
        }
        "login" -> {
          require(input.optString("email").length in 3..254 && input.optString("password").length in 1..128) { "HQ_AUTH_REQUEST_INVALID" }
          val generation = beginCentralAuthentication()
          val scope = synchronized(authStateLock) { MobileCentralSessionPolicy.socialScope(currentProfile()) }
          fun requireCurrent() {
            requireAuthenticationAttemptCurrent(generation)
            MobileCentralSessionPolicy.requireSocialCurrent(generation, prefs.getLong("authGeneration", 0), scope,
              MobileCentralSessionPolicy.socialScope(currentProfile()))
          }
          mobileSocialGeneration = null
          runNetworkCommand(invoke, "HQ_AUTH_LOGIN_REQUIRED") {
            try {
              requireCurrent()
              val response = centralLoginPost("email", input, assertCurrent = ::requireCurrent)
              invoke.resolve(JSObject.fromJSONObject(acceptCentralAuthentication(response, generation, input.optString("email"))))
            } finally { input.remove("password") }
          }
        }
        else -> throw HubException("HQ_AUTH_REQUEST_INVALID")
      }
    } catch (error: Exception) { reject(invoke, "HQ_AUTH_LOGIN_REQUIRED", error) }
  }

  @Command
  fun hubSocialLogin(invoke: Invoke) {
    if (BuildConfig.BC_LOCAL_ONLY) return invoke.reject("PLATFORM_NOT_SUPPORTED", "PLATFORM_NOT_SUPPORTED")
    try {
      val input = invoke.getArgs().getJSONObject("input")
      val action = input.getString("action")
      require(action in setOf("providers", "begin", "status", "open-browser", "finish", "cancel", "beginEmailLink", "confirmEmailLink", "resendEmailLink")) {
        "HQ_AUTH_REQUEST_INVALID"
      }
      val direct = synchronized(authStateLock) {
        ensureAuthenticationEntryAllowed(allowExpiredCentral = true, readOnly = true)
        mobileDirectAccountMode || directAccountApprovals().isNotEmpty() &&
          (lastPinnedNetwork?.let(::isReadyWifiNetwork) != true || lastVerifiedAuthorityInstanceId != prefs.getString("authorityInstanceId", null))
      }
      if (direct) { runDirectAccountLogin(invoke, input); return }
      val readOnly = MobileCentralSessionPolicy.socialRead(action)
      val generation = when (action) {
        "begin" -> beginCentralAuthentication().also { selected -> synchronized(authStateLock) {
          requireAuthenticationAttemptCurrent(selected)
          if (!prefs.edit().putBoolean("mobileSocialObservationAllowed", true).commit()) throw HubException("DEVICE_SECURITY_FAILED")
          mobileSocialGeneration = selected
        } }
        "cancel" -> beginAuthenticationAttempt().also { mobileSocialGeneration = null }
        else -> synchronized(authStateLock) {
          ensureAuthenticationEntryAllowed(allowExpiredCentral = true, readOnly = readOnly)
          MobileCentralSessionPolicy.socialGeneration(action, prefs.getLong("authGeneration", 0), mobileSocialGeneration)
        }
      }
      val scope = synchronized(authStateLock) {
        requireAuthenticationAttemptCurrent(generation, readOnly = readOnly)
        MobileCentralSessionPolicy.socialScope(currentProfile())
      }
      fun requireCurrent() {
        requireAuthenticationAttemptCurrent(generation, readOnly = readOnly)
        MobileCentralSessionPolicy.requireSocialCurrent(generation, prefs.getLong("authGeneration", 0), scope,
          MobileCentralSessionPolicy.socialScope(currentProfile()))
      }
      runNetworkCommand(invoke, "HQ_CENTRAL_SOCIAL_LOGIN_REQUIRED") {
        try {
          requireCurrent()
          val response = centralLoginPost("social", input, flushLogouts = !readOnly, assertCurrent = ::requireCurrent)
          requireCurrent()
          if (action == "status") synchronized(authStateLock) {
            requireCurrent()
            mobileSocialGeneration = MobileCentralSessionPolicy.observedSocialGeneration(response.optString("state"), generation,
              prefs.getLong("authGeneration", 0), mobileSocialGeneration, prefs.getBoolean("mobileSocialObservationAllowed", true))
          }
          if (action == "finish" && response.has("offlineAuthorization")) {
            val result = acceptCentralAuthentication(response, generation)
            mobileSocialGeneration = null
            invoke.resolve(JSObject.fromJSONObject(result))
          } else {
            response.optString("nativeOpenUrl").takeIf { !readOnly && it.isNotBlank() }?.let { raw ->
              val url = MobileCentralSessionPolicy.authorizationUrl(raw, response.optString("provider", input.optString("provider")))
              requireCurrent()
              activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            val public = JSONObject()
            for (key in listOf("available", "providers", "state", "provider", "expiresAt", "code", "verification", "accounts", "memberships", "selectionRequired", "signupOptions")) {
              if (response.has(key)) public.put(key, response.get(key))
            }
            invoke.resolve(JSObject.fromJSONObject(public))
          }
        } finally { input.remove("code") }
      }
    } catch (error: Exception) { reject(invoke, "HQ_CENTRAL_SOCIAL_LOGIN_REQUIRED", error) }
  }

  private fun directAccountApprovals(): List<JSONObject> {
    val key = existingSigningKeyPairForRecovery()
    return offlineAuthStore.accountApprovals(currentProfile(), MobileAccountLoginProtocol.keyHash(key.public.encoded),
      prefs.getString("authorityInstanceId", null))
  }

  private fun runDirectAccountLogin(invoke: Invoke, input: JSONObject) {
    val action = input.getString("action"); val readOnly = MobileCentralSessionPolicy.socialRead(action)
    val generation = when (action) {
      "begin" -> beginAuthenticationAttempt().also { selected -> synchronized(authStateLock) {
        prefs.edit().putBoolean("mobileSocialObservationAllowed", true).commit()
        mobileSocialGeneration = selected; mobileDirectAccountMode = true
      } }
      "cancel" -> beginAuthenticationAttempt().also { mobileSocialGeneration = null }
      else -> synchronized(authStateLock) { ensureAuthenticationEntryAllowed(allowExpiredCentral = true, readOnly = readOnly)
        MobileCentralSessionPolicy.socialGeneration(action, prefs.getLong("authGeneration", 0), mobileSocialGeneration) }
    }
    val profile = currentProfile(); val scope = MobileCentralSessionPolicy.socialScope(profile)
    fun requireCurrent() {
      requireAuthenticationAttemptCurrent(generation, readOnly = readOnly)
      MobileCentralSessionPolicy.requireSocialCurrent(generation, prefs.getLong("authGeneration", 0), scope,
        MobileCentralSessionPolicy.socialScope(currentProfile()))
    }
    accountLoginExecutor.execute {
      try {
        requireCurrent()
        val key = existingSigningKeyPairForRecovery()
        val client = MobileAccountLoginClient(directAccountApprovals(), profile.deviceId, publicKeyPem(key),
          sign = { text -> MobileAccountLoginProtocol.rawP256Signature(PairedHubProtocol.base64UrlDecode(signBase64Url(text, key.private))) },
          load = { offlineAuthStore.accountOperation(profile) }, save = { value -> synchronized(authStateLock) {
            requireCurrent(); offlineAuthStore.storeAccountOperation(profile, value)
          } })
        if (action == "finish") {
          val selected = client.select(input.getString("accountId"))
          val author = synchronized(authStateLock) {
            requireCurrent()
            require(directAccountApprovals().any { it.getJSONObject("approval").getString("approvalId") == selected.getJSONObject("approval").getString("approvalId") }) {
              "HQ_MOBILE_ACCOUNT_APPROVAL_INVALID"
            }
            val fresh = offlineAuthStore.acceptAccountProof(selected.getJSONObject("approval"), selected.getJSONObject("proof"), profile,
              selected.getString("displayName"), System.currentTimeMillis(), SystemClock.elapsedRealtime(),
              Settings.Global.getInt(activity.contentResolver, Settings.Global.BOOT_COUNT, -1))
            stopVoiceForActorSwitch(fresh.staffId)
            clearAuthenticationState(preserveLastActor = true)
            if (!prefs.edit().putString("lastActorId", fresh.staffId).putString("attributionAuthGrantId", fresh.id)
                .putBoolean("centralSessionActive", true).remove("pcCurrentSessionRevision").commit()) throw HubException("DEVICE_SECURITY_FAILED")
            localAuthorization = fresh; mobileSocialGeneration = null
            offlineAuthStore.storeAccountOperation(profile, null)
            fresh
          }
          shopPresence.authorizationChanged()
          invoke.resolve(JSObject.fromJSONObject(buildLocalAuthPublicResult(author).put("ok", true)))
        } else {
          val response = client.call(action, input).put("emailLinkSupported", false)
          requireCurrent()
          if (action == "status") synchronized(authStateLock) {
            mobileSocialGeneration = MobileCentralSessionPolicy.observedSocialGeneration(response.optString("state"), generation,
              prefs.getLong("authGeneration", 0), mobileSocialGeneration, prefs.getBoolean("mobileSocialObservationAllowed", true))
          }
          response.optString("nativeOpenUrl").takeIf { !readOnly && it.isNotBlank() }?.let { url ->
            requireCurrent(); activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
          }
          response.remove("nativeOpenUrl")
          invoke.resolve(JSObject.fromJSONObject(response))
        }
      } catch (error: Exception) { reject(invoke, "HQ_MOBILE_ACCOUNT_UNAVAILABLE", error) }
    }
  }

  private fun centralLoginPost(action: String, input: JSONObject, flushLogouts: Boolean = true, assertCurrent: (() -> Unit)? = null): JSONObject {
    assertCurrent?.invoke()
    if (flushLogouts) flushPendingCentralLogouts()
    assertCurrent?.invoke()
    val profile = currentProfile()
    return signedPost(currentOffer(), "/auth/v1/central-login", JSONObject()
      .put("realmId", profile.realmId).put("deviceId", profile.deviceId).put("action", action)
      .put("input", input).put("syntheticDataOnly", true), centralAssertCurrent = assertCurrent)
  }

  private fun flushPendingCentralLogouts() {
    if (BuildConfig.BC_LOCAL_ONLY) return
    val profile = currentProfile()
    for (id in offlineAuthStore.pendingCentralLogouts(profile)) {
      val response = signedPost(currentOffer(), "/auth/v1/central-login", JSONObject()
        .put("realmId", profile.realmId).put("deviceId", profile.deviceId).put("action", "email")
        .put("input", JSONObject().put("action", "logout").put("offlineAuthorizationId", id)).put("syntheticDataOnly", true))
      if (response.optString("state") != "idle" || response.optBoolean("authenticated", true)) throw HubException("HQ_AUTH_LOGOUT_FAILED")
      // A late acknowledgment removes only this ended proof, never a new session.
      offlineAuthStore.acknowledgeCentralLogout(id)
    }
  }

  private fun acceptCentralAuthentication(response: JSONObject, generation: Long, email: String? = null): JSONObject {
    require(response.isNull("pcCurrentSessionRevision")) { "HQ_PC_CURRENT_SESSION_UNAVAILABLE" }
    val profile = currentProfile()
    val grant = PairedHubProtocol.requestGrant(response, profile)
    val result = PairedHubProtocol.buildAuthPublicResult(response, profile)
    val expiresAt = Instant.parse(response.getString("centralSessionExpiresAt")).toEpochMilli()
    require(Instant.parse(grant.expiresAt).toEpochMilli() <= expiresAt) { "HQ_EMAIL_SESSION_INVALID" }
    val offline = response.getJSONObject("offlineAuthorization")
    require(offline.getString("staffId") == result.getString("actorId") && offline.getString("role") == result.getString("role")) {
      "INVALID_OFFLINE_AUTHORIZATION"
    }
    synchronized(authStateLock) {
      requireAuthenticationAttemptCurrent(generation)
      response.optJSONObject("accountApproval")?.let { approved ->
        val checked = MobileAccountLoginProtocol.approval(approved, profile,
          MobileAccountLoginProtocol.keyHash(existingSigningKeyPairForRecovery().public.encoded))
        val mapping = checked.getJSONObject("mapping")
        require(mapping.getString("localStaffId") == offline.getString("staffId") && mapping.getString("role") == offline.getString("role")
          && mapping.getLong("localStaffAuthVersion") == offline.getLong("authVersion")) { "HQ_MOBILE_ACCOUNT_APPROVAL_INVALID" }
        offlineAuthStore.storeAccountApproval(checked, profile, checked.getString("deviceKeyHash"), result.optString("displayName", offline.getString("displayName")))
      }
      val author = offlineAuthStore.storeCentralSession(offline, expiresAt, profile,
        System.currentTimeMillis(), SystemClock.elapsedRealtime(), Settings.Global.getInt(activity.contentResolver, Settings.Global.BOOT_COUNT, -1), email)
      require(author.staffId == result.getString("actorId") && author.role == result.getString("role")) { "INVALID_OFFLINE_AUTHORIZATION" }
      stopVoiceForActorSwitch(author.staffId)
      try {
        encryptAndStoreGrant(JSONObject().put("authGrantId", grant.authGrantId).put("expiresAt", grant.expiresAt)
          .put("authenticatedAt", Instant.now().toString()))
        if (!prefs.edit().putString("actorId", author.staffId).putString("lastActorId", author.staffId)
          .putString("actorRole", author.role).putString("attributionAuthGrantId", author.id)
          .putString("grantExpiresAt", grant.expiresAt).putString("lastHubVerifiedAt", Instant.now().toString())
          .remove("pcCurrentSessionRevision")
          .putBoolean("centralSessionActive", true).commit()) throw HubException("DEVICE_SECURITY_FAILED")
        localAuthorization = author
      } catch (error: Exception) {
        offlineAuthStore.clearCentralSession(); localAuthorization = null
        clearAuthenticationState(preserveLastActor = true); throw error
      }
      result.put("ok", true).put("displayName", author.displayName).put("attributionAuthGrantId", author.id)
        .put("authorizationSource", "paired-native-pin").put("localAuthenticated", true)
        .put("localActorId", author.staffId).put("localActorRole", author.role).put("localAuthorizationId", author.id)
        .put("benefitSessionGeneration", prefs.getLong("authGeneration", 0))
        .put("benefitCurrentAuthorityVerified", offlineAuthStore.currentBenefitAuthorityVerified(author, profile))
        .put("authMode", "online").put("expiresAt", Instant.ofEpochMilli(expiresAt).toString())
        .put("centralSessionExpiresAt", Instant.ofEpochMilli(expiresAt).toString())
        .put("localCredentialAvailable", false)
    }
    runCatching { generalQueue?.authenticationRestored() }
    shopPresence.authorizationChanged()
    return result
  }

  @Command
  fun hubAuthenticate(invoke: Invoke) {
    try {
      val args = invoke.getArgs()
      val staffId = args.getString("staffId", "") ?: ""
      val pin = args.getString("pin", "") ?: ""
      require(staffId.isNotBlank()) { "STAFF_ID_REQUIRED" }
      require(pin.matches(Regex("^\\d{6}$"))) { "PIN_INVALID" }
      val authGeneration = beginAuthenticationAttempt()
      runNetworkCommand(invoke, "AUTH_FAILED") {
        val offer = currentOffer()
        val body = JSONObject()
          .put("realmId", requirePref("realmId"))
          .put("deviceId", requirePref("deviceId"))
          .put("staffId", staffId)
          .put("pin", pin)
          .put("syntheticDataOnly", true)
        val response = signedPost(offer, "/auth/v1/login", body)
        val profile = currentProfile()
        val requestGrant = PairedHubProtocol.requestGrant(response, profile)
        val publicResult = PairedHubProtocol.buildAuthPublicResult(response, profile)
        val offlineAuthorization = response.getJSONObject("offlineAuthorization")

        synchronized(authStateLock) {
          requireAuthenticationAttemptCurrent(authGeneration)
          offlineAuthStore.storeAuthorization(offlineAuthorization, pin, profile)
          // Preparation is complete only after the encrypted blob is read back and
          // the same native PIN path succeeds. A committed write alone is not proof.
          val durableAuthorization = offlineAuthStore.authenticate(
            staffId,
            pin,
            profile,
            System.currentTimeMillis(),
            SystemClock.elapsedRealtime(),
          )
          require(durableAuthorization.staffId == publicResult.optString("actorId")) { "INVALID_OFFLINE_AUTHORIZATION" }
          require(durableAuthorization.role == publicResult.optString("role")) { "INVALID_OFFLINE_AUTHORIZATION" }
          offlineAuthStore.endCentralSession()
          stopVoiceForActorSwitch(durableAuthorization.staffId)
          val grant = JSONObject()
            .put("authGrantId", requestGrant.authGrantId)
            .put("expiresAt", requestGrant.expiresAt)
            .put("authenticatedAt", Instant.now().toString())
          encryptAndStoreGrant(grant)
          val verifiedAt = Instant.now().toString()
          val saved = prefs.edit()
            .putString("actorId", durableAuthorization.staffId)
            .putString("lastActorId", durableAuthorization.staffId)
            .putString("actorRole", durableAuthorization.role)
            .putString("attributionAuthGrantId", durableAuthorization.id)
            .putString("grantExpiresAt", requestGrant.expiresAt)
            .putString("lastHubVerifiedAt", verifiedAt)
            .remove("localAuthorizationRevoked")
            .remove("centralSessionActive")
            .remove("pcCurrentSessionRevision")
            .commit()
          if (!saved) {
            clearAuthenticationState(preserveLastActor = true)
            throw HubException("DEVICE_SECURITY_FAILED")
          }
          localAuthorization = durableAuthorization
          publicResult
            .put("attributionAuthGrantId", durableAuthorization.id)
            .put("authorizationSource", "paired-native-pin")
            .put("localAuthenticated", true)
            .put("localActorId", durableAuthorization.staffId)
            .put("localActorRole", durableAuthorization.role)
            .put("localAuthorizationId", durableAuthorization.id)
            .put("benefitSessionGeneration", prefs.getLong("authGeneration", 0))
            .put("benefitCurrentAuthorityVerified", offlineAuthStore.currentBenefitAuthorityVerified(durableAuthorization, profile))
            .put("authMode", "online")
            .put("localCredentialAvailable", true)
            .put("lastHubVerifiedAt", verifiedAt)
            .put("expiresAt", JSONObject.NULL)
        }

        // Durable authentication succeeded even if the auxiliary queue store
        // is unavailable; queue commands retain and report their own failure.
        runCatching { generalQueue?.authenticationRestored() }
        shopPresence.authorizationChanged()
        invoke.resolve(JSObject.fromJSONObject(publicResult))
      }
    } catch (error: Exception) {
      reject(invoke, "AUTH_FAILED", error)
    }
  }

  @Command
  fun hubLocalAuthenticate(invoke: Invoke) {
    try {
      val args = invoke.getArgs()
      val staffId = args.getString("staffId", "") ?: ""
      val pin = args.getString("pin", "") ?: ""
      require(staffId.isNotBlank()) { "STAFF_ID_REQUIRED" }
      require(pin.matches(Regex("^\\d{6}$"))) { "PIN_INVALID" }
      val authGeneration = beginAuthenticationAttempt()
      localAuthExecutor.execute {
        try {
          val authorization = synchronized(authStateLock) {
            requireAuthenticationAttemptCurrent(authGeneration)
            val verified = offlineAuthStore.authenticate(
              staffId,
              pin,
              currentProfile(),
              System.currentTimeMillis(),
              SystemClock.elapsedRealtime(),
            )
            requireAuthenticationAttemptCurrent(authGeneration)
            stopVoiceForActorSwitch(verified.staffId)
            offlineAuthStore.endCentralSession()
            clearAuthenticationState(preserveLastActor = true)
            if (!prefs.edit().putString("lastActorId", verified.staffId).commit()) {
              localAuthorization = null
              throw HubException("DEVICE_SECURITY_FAILED")
            }
            localAuthorization = verified
            verified
          }
          runCatching { generalQueue?.authenticationRestored() }
          shopPresence.authorizationChanged()
          invoke.resolve(JSObject.fromJSONObject(buildLocalAuthPublicResult(authorization)))
        } catch (error: Exception) {
          reject(invoke, "LOCAL_AUTH_FAILED", error)
        }
      }
    } catch (error: Exception) {
      reject(invoke, "LOCAL_AUTH_FAILED", error)
    }
  }

  @Command
  fun hubStatus(invoke: Invoke) {
    try {
      retryNetworkCleanupIfPending()
      val prepareRelay = !BuildConfig.BC_LOCAL_ONLY && reserveStaffRelaySettingsCheck()
      val checkPrivate = !BuildConfig.BC_LOCAL_ONLY && reserveAutomaticStaffPrivateCheck()
      if (prepareRelay || checkPrivate) {
        runNetworkCommand(invoke, "STATUS_FAILED") {
          if (prepareRelay) refreshStaffRelaySettings()
          if (checkPrivate) refreshStaffPrivateConnection()
          invoke.resolve(buildStatusResult())
        }
        return
      }
      invoke.resolve(buildStatusResult())
    } catch (error: Exception) {
      reject(invoke, "STATUS_FAILED", error)
    }
  }

  private var staffPrivateLastCheck: StaffPrivateConnectionPolicy.CheckAttempt? = null
  private var staffRelayLastCheckAt: Long? = null

  @Command
  fun hubStaffPrivate(invoke: Invoke) {
    if (BuildConfig.BC_LOCAL_ONLY) return invoke.reject("PLATFORM_NOT_SUPPORTED", "PLATFORM_NOT_SUPPORTED")
    val input = invoke.getArgs()
    runNetworkCommand(invoke, "STAFF_PRIVATE_UNAVAILABLE") {
      if (BuildConfig.DEBUG) throw HubException("STAFF_PRIVATE_UNAVAILABLE")
      ensureAuthenticationEntryAllowed(readOnly = true)
      val scope = staffPrivateScope(currentProfile())
      when (input.optString("action")) {
        "status" -> {
          if (reserveStaffRelaySettingsCheck()) refreshStaffRelaySettings()
          if (reserveAutomaticStaffPrivateCheck()) refreshStaffPrivateConnection()
        }
        "save" -> {
          val endpoint = StaffPrivateConnectionPolicy.endpoint(input.optString("address"))
            ?: throw HubException("STAFF_PRIVATE_INVALID_ADDRESS")
          if (!prefs.edit().putString("staffPrivateScope", scope).putString("staffPrivateAddress", endpoint.host).commit()) {
            throw HubException("STAFF_PRIVATE_UNAVAILABLE")
          }
          synchronized(authStateLock) { staffPrivateLastCheck = null }
          clearStaffPrivateSession()
        }
        "clear" -> {
          if (!prefs.edit().remove("staffPrivateScope").remove("staffPrivateAddress").commit()) {
            throw HubException("STAFF_PRIVATE_UNAVAILABLE")
          }
          synchronized(authStateLock) { staffPrivateLastCheck = null }
          clearStaffPrivateSession()
        }
        "check" -> refreshStaffPrivateConnection()
        else -> throw HubException("STAFF_PRIVATE_UNAVAILABLE")
      }
      invoke.resolve(JSObject.fromJSONObject(staffPrivateStatus()))
    }
  }

  private fun staffPrivateScope(profile: PairedHubProtocol.DeviceProfile): String =
    JSONArray(listOf(profile.realmId, profile.storeId, profile.deviceId, profile.spkiSha256)).toString()

  private fun storedStaffRelay(profile: PairedHubProtocol.DeviceProfile): StaffHttpsRelayRoute? = runCatching {
    val secret = prefs.getString("staffRelayEncrypted", null) ?: return null
    val iv = prefs.getString("staffRelayIv", null) ?: return null
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, ensureGrantKey(), GCMParameterSpec(128, PairedHubProtocol.base64UrlDecode(iv)))
    cipher.updateAAD(staffPrivateScope(profile).toByteArray(Charsets.UTF_8))
    StaffHttpsRelayRoute.parse(JSONObject(String(cipher.doFinal(PairedHubProtocol.base64UrlDecode(secret)), Charsets.UTF_8)))
  }.getOrNull()

  private fun reserveStaffRelaySettingsCheck(): Boolean = synchronized(authStateLock) {
    if (BuildConfig.DEBUG || customerHandoff.active() || !hasCurrentStaffPrivateProof()
      || lastPinnedNetwork?.let(::isReadyWifiNetwork) != true || !hasVerifiedCurrentProfileAuthority()) {
      staffRelayLastCheckAt = null
      return@synchronized false
    }
    val at = SystemClock.elapsedRealtime()
    if (staffRelayLastCheckAt?.let { at - it < 60_000L } == true) return@synchronized false
    staffRelayLastCheckAt = at
    true
  }

  private fun refreshStaffRelaySettings() {
    runCatching {
      val profile = currentProfile()
      if (profile.realmId != "demo-paired-fold") return
      val wifi = lastPinnedNetwork?.takeIf(::isReadyWifiNetwork) ?: return
      val scope = staffPrivateScope(profile)
      val authorization = localAuthorization ?: return
      val generation = prefs.getLong("authGeneration", 0)
      val grant = activeRequestGrant().getString("authGrantId")
      val body = PairedHubProtocol.buildSyncPullBody(profile, authorization.staffId, grant, null, 1)
      val response = signedPostExact(currentOffer(), StaffPrivateConnectionPolicy.RELAY_SETTINGS, body,
        trust = HubTrust.SpkiPin, wifiNetwork = wifi)
      synchronized(authStateLock) {
        require(!customerHandoff.active() && staffPrivateScope(currentProfile()) == scope && generation == prefs.getLong("authGeneration", 0)
          && localAuthorization?.id == authorization.id && lastPinnedNetwork?.let(::isReadyWifiNetwork) == true)
        if (!response.optBoolean("ok")) return
        val relay = response.optJSONObject("relay")
        if (relay == null) {
          prefs.edit().remove("staffRelayEncrypted").remove("staffRelayIv").apply()
          return
        }
        val parsed = StaffHttpsRelayRoute.parse(relay) ?: return
        if (storedStaffRelay(profile) == parsed) return
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, ensureGrantKey())
        cipher.updateAAD(scope.toByteArray(Charsets.UTF_8))
        val secret = cipher.doFinal(relay.toString().toByteArray(Charsets.UTF_8))
        prefs.edit().putString("staffRelayIv", PairedHubProtocol.base64Url(cipher.iv))
          .putString("staffRelayEncrypted", PairedHubProtocol.base64Url(secret)).apply()
      }
    }
  }

  private fun staffPrivateRoute(profile: PairedHubProtocol.DeviceProfile): StaffPrivateRoute? {
    if (BuildConfig.BC_LOCAL_ONLY) return null
    if (BuildConfig.DEBUG || profile.realmId != "demo-paired-fold") return null
    val manager = activity.getSystemService(ConnectivityManager::class.java)
    val network = manager.activeNetwork ?: return null
    val capabilities = manager.getNetworkCapabilities(network) ?: return null
    if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
      return staffPrivateEndpoint(profile)?.let { StaffPrivateRoute(it, network) }
    }
    if (!capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
      || !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) return null
    val relay = storedStaffRelay(profile) ?: return null
    return StaffPrivateRoute(URI(relay.url), network, relay)
  }

  private fun staffPrivateEndpoint(profile: PairedHubProtocol.DeviceProfile): URI? {
    if (BuildConfig.DEBUG || profile.realmId != "demo-paired-fold") return null
    if (prefs.getString("staffPrivateScope", null) == staffPrivateScope(profile)) {
      StaffPrivateConnectionPolicy.endpoint(prefs.getString("staffPrivateAddress", "").orEmpty())?.let { return it }
    }
    val network = staffPrivateVpn() ?: return null
    val manager = activity.getSystemService(ConnectivityManager::class.java)
    val links = manager.getLinkProperties(network) ?: return null
    return StaffPrivateConnectionPolicy.vpnEndpoint(
      links.routes.map { it.destination.toString() },
      links.linkAddresses.mapNotNull { it.address.hostAddress }.toSet(),
    )
  }

  private fun staffPrivateVpn(): Network? {
    val manager = activity.getSystemService(ConnectivityManager::class.java)
    val network = manager.activeNetwork ?: return null
    return network.takeIf { manager.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true }
  }

  private fun clearStaffPrivateSession(code: String? = null) {
    staffPrivateSession = null
    staffPrivateVerifiedAt = 0
    staffPrivateError = code
  }

  private fun requireStaffPrivateContext(session: StaffPrivateSession, field: FieldPrivateContext? = null) {
    field?.current?.invoke()
    ensureAuthenticationEntryAllowed(readOnly = field != null)
    val profile = currentProfile()
    val author = field?.author ?: localAuthorization ?: throw HubException("STAFF_PRIVATE_SIGN_IN_REQUIRED")
    if (session.scope != staffPrivateScope(profile)
      || session.generation != prefs.getLong("authGeneration", 0) || session.authorizationId != author.id
      || author.accountProof == null || author.centralSessionExpiresAt?.let { it <= System.currentTimeMillis() } != false) {
      throw HubException("STAFF_PRIVATE_SIGN_IN_REQUIRED")
    }
    if (staffPrivateRoute(profile) != session.route) throw HubException("STAFF_PRIVATE_OFFLINE")
  }

  private fun currentStaffPrivateSession(): StaffPrivateSession? {
    val session = staffPrivateSession ?: return null
    return session.takeIf { runCatching { requireStaffPrivateContext(it) }.isSuccess
      && !PairedHubProtocol.isGrantExpired(it.grant.optString("expiresAt")) }
  }

  private fun staffPrivateStatus(): JSONObject {
    if (BuildConfig.BC_LOCAL_ONLY) return JSONObject().put("configured", false).put("connected", false).put("relayConfigured", false)
    val profile = runCatching { currentProfile() }.getOrNull()
    val route = profile?.let(::staffPrivateRoute)
    val relayConfigured = profile?.let(::storedStaffRelay) != null
    val confirmed = staffPrivateVerifiedAt
    val connected = route != null && confirmed > 0 && SystemClock.elapsedRealtime() - confirmed < 60_000
      && currentStaffPrivateSession() != null
    val error = when {
      connected -> null
      route == null && relayConfigured -> "STAFF_PRIVATE_OFFLINE"
      route == null -> "STAFF_PRIVATE_INVALID_ADDRESS"
      !hasCurrentStaffPrivateProof() -> "STAFF_PRIVATE_SIGN_IN_REQUIRED"
      else -> staffPrivateError
    }
    return JSONObject().put("configured", route != null || relayConfigured).put("connected", connected)
      .put("transport", if (route?.relay != null) "https-relay" else if (route != null) "vpn" else JSONObject.NULL)
      .put("relayConfigured", relayConfigured)
      .put("deviceCode", profile?.deviceId?.takeLast(6)?.uppercase(java.util.Locale.ROOT) ?: JSONObject.NULL)
      .put("errorCode", error ?: JSONObject.NULL)
  }

  private fun shouldUseStaffPrivate(): Boolean = runCatching {
    !customerHandoff.active() && staffPrivateRoute(currentProfile()) != null
      && (lastPinnedNetwork?.let(::isReadyWifiNetwork) != true || !hasVerifiedCurrentProfileAuthority())
  }.getOrDefault(false)

  private fun hasCurrentStaffPrivateProof(): Boolean {
    val author = localAuthorization ?: return false
    return author.accountProof != null && author.centralSessionExpiresAt?.let { it > System.currentTimeMillis() } == true
  }

  private fun reserveAutomaticStaffPrivateCheck(): Boolean = synchronized(authStateLock) {
    if (!shouldUseStaffPrivate() || !hasCurrentStaffPrivateProof()) {
      staffPrivateLastCheck = null
      return@synchronized false
    }
    val profile = currentProfile()
    val route = staffPrivateRoute(profile) ?: return@synchronized false
    val attempt = StaffPrivateConnectionPolicy.CheckAttempt(staffPrivateScope(profile), prefs.getLong("authGeneration", 0),
      route.network.networkHandle, route.endpoint, SystemClock.elapsedRealtime())
    if (!attempt.isDueAfter(staffPrivateLastCheck)) return@synchronized false
    staffPrivateLastCheck = attempt
    true
  }

  private fun refreshStaffPrivateConnection() {
    runCatching { checkStaffPrivateConnection() }.onFailure { failure ->
      val code = (failure as? HubException)?.codeName
      clearStaffPrivateSession(code?.takeIf { it in StaffPrivateConnectionPolicy.publicErrors } ?: "STAFF_PRIVATE_OFFLINE")
    }
  }

  private fun obtainStaffPrivateSession(): StaffPrivateSession {
    val profile = currentProfile()
    val route = staffPrivateRoute(profile) ?: throw HubException("STAFF_PRIVATE_OFFLINE")
    val author = localAuthorization ?: throw HubException("STAFF_PRIVATE_SIGN_IN_REQUIRED")
    val proof = author.accountProof ?: throw HubException("STAFF_PRIVATE_SIGN_IN_REQUIRED")
    currentStaffPrivateSession()?.let { return it }
    val before = StaffPrivateSession(staffPrivateScope(profile), route, author.id,
      prefs.getLong("authGeneration", 0), JSONObject())
    val body = PairedHubProtocol.buildLocalResumeBody(profile, author).put("accountProof", proof)
    val response = postStaffPrivate(before, StaffPrivateConnectionPolicy.RESUME, body)
    val grant = PairedHubProtocol.validateLocalResumeResponse(response, profile, author)
    return synchronized(authStateLock) {
      requireStaffPrivateContext(before)
      before.copy(grant = JSONObject().put("authGrantId", grant.authGrantId).put("expiresAt", grant.expiresAt))
        .also { staffPrivateSession = it }
    }
  }

  private fun checkStaffPrivateConnection() {
    val session = obtainStaffPrivateSession()
    val profile = currentProfile()
    val body = PairedHubProtocol.buildSyncPullBody(profile, requestActorId(), session.grant.getString("authGrantId"), null, 1)
    if (!postStaffPrivate(session, StaffPrivateConnectionPolicy.STATUS, body).optBoolean("ok")) {
      throw HubException("STAFF_PRIVATE_UNAVAILABLE")
    }
    synchronized(authStateLock) {
      requireStaffPrivateContext(session)
      val endpoint = session.route.endpoint
      if (session.route.relay == null && (prefs.getString("staffPrivateScope", null) != session.scope || prefs.getString("staffPrivateAddress", null) != endpoint.host)) {
        if (!prefs.edit().putString("staffPrivateScope", session.scope).putString("staffPrivateAddress", endpoint.host).commit()) {
          throw HubException("STAFF_PRIVATE_UNAVAILABLE")
        }
      }
    }
  }

  private fun postStaffPrivate(session: StaffPrivateSession, path: String, body: JSONObject,
    sendFence: AuthBoundNetworkRequestPolicy.Fence? = null, field: FieldPrivateContext? = null): JSONObject {
    if (BuildConfig.BC_LOCAL_ONLY) throw HubException("STAFF_PRIVATE_UNAVAILABLE")
    if (field != null) {
      fieldCheck(sendFence == null && (path == StaffPrivateConnectionPolicy.RESUME ||
        (path == "/charts/v1/live" && body.opt("requestActorId") == field.author.staffId &&
          body.opt("requestAuthGrantId") == session.grant.getString("authGrantId") &&
          body.getJSONObject("request").opt("scope") in setOf("assigned-charts-v1","assigned-preview-v1","assigned-import-v1"))))
    }
    requireStaffPrivateContext(session,field)
    val profile = currentProfile()
    val (envelope) = signHubRequest(profile, path, body)
    val route = session.route
    val tunnel = try { route.relay?.let { StaffHttpsRelayTunnel.open(it, route.network) } }
      catch (_: Exception) { if (field == null) clearStaffPrivateSession("STAFF_PRIVATE_OFFLINE"); throw HubException("STAFF_PRIVATE_OFFLINE") }
    val target = (tunnel?.let { URI("https://127.0.0.1:${it.port}") } ?: route.endpoint).resolve(path)
    val connection = try {
      (if (tunnel != null) target.toURL().openConnection(Proxy.NO_PROXY)
        else route.network.openConnection(target.toURL(), Proxy.NO_PROXY)) as HttpsURLConnection
    } catch (error: Exception) {
      runCatching { tunnel?.close() }
      throw error
    }
    try {
      synchronized(authStateLock) {
        requireStaffPrivateContext(session,field)
        pendingAuthBoundConnections.add(connection)
        field?.owner?.abort = { Thread { runCatching { connection.disconnect() } }.start() }
      }
      connection.sslSocketFactory = sslContextForSpkiPin(profile.spkiSha256).socketFactory
      // The forwarded TLS connection still presents the original store key.
      connection.hostnameVerifier = javax.net.ssl.HostnameVerifier { host, handshake ->
        host == target.host && runCatching {
          val certificate = handshake.peerCertificates.first() as X509Certificate
          certificate.checkValidity()
          PairedHubProtocol.spkiSha256(certificate) == profile.spkiSha256
        }.getOrDefault(false)
      }
      connection.instanceFollowRedirects = false
      connection.useCaches = false
      connection.connectTimeout = 5_000
      connection.readTimeout = 8_000
      connection.requestMethod = "POST"
      if (tunnel != null) connection.setRequestProperty("Connection", "close")
      connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
      connection.setRequestProperty("X-Body-Conditioner-Signed", "v1")
      connection.doOutput = true
      val bytes = PairedHubProtocol.canonicalJson(envelope).toByteArray(Charsets.UTF_8)
      if (bytes.size > MAX_RESPONSE_BYTES) throw HubException("STAFF_PRIVATE_UNAVAILABLE")
      connection.setFixedLengthStreamingMode(bytes.size)
      connection.connect()
      requireStaffPrivateContext(session,field)
      val output = if (sendFence == null) connection.outputStream else openAuthBoundRequestBodyStream(connection, sendFence)
      output.use { it.write(bytes) }
      val status = connection.responseCode
      if (!PairedHubProtocol.isJsonContentType(connection.contentType.orEmpty()) || status in 300..399) {
        throw HubException("STAFF_PRIVATE_UNAVAILABLE")
      }
      val stream = if (status in 200..299) connection.inputStream else connection.errorStream
      val responseBytes = if (status !in 200..299) readBounded(stream)
        else if (path == "/appointments/v1/exchange") BenefitNativeProtocol.readResponse(stream, 8 * 1024 * 1024)
        else if (BenefitNativeProtocol.isPath(path)) BenefitNativeProtocol.readResponse(stream, BenefitNativeProtocol.RESPONSE_MAX_BYTES)
        else readBounded(stream)
      val response = JSONObject(String(responseBytes, Charsets.UTF_8))
      requireStaffPrivateContext(session,field)
      if (sendFence != null) requireAuthBoundNetworkFence(sendFence)
      if (status !in 200..299) {
        val code = response.optString("errorCode")
        val allowed = PairedHubProtocol.allowlistedErrorCode(code, path, status)
        if (field != null && path == "/charts/v1/live") {
          if (status == 409 && code == "ASSIGNED_IMPORT_CONFLICT" || status == 503 && code == "ASSIGNED_IMPORT_UNCONFIRMED"
            || status == 400 && code == "INVALID_ASSIGNED_REQUEST" || status == 413 && code == "RESPONSE_TOO_LARGE")
            throw HubException(code,status)
          if (allowed == "ASSIGNED_CHART_DENIED") throw HubException(allowed,status)
        }
        if (path == "/charts/v1/live" && allowed == "DEVICE_REVOKED") throw HubException(allowed, status)
        if (code in StaffPrivateConnectionPolicy.publicErrors) throw HubException(code)
        if (status == 401) throw HubException("STAFF_PRIVATE_SIGN_IN_REQUIRED")
        throw HubException(PairedHubProtocol.workPublicErrorCandidate(code)
          ?: allowed ?: "STAFF_PRIVATE_UNAVAILABLE")
      }
      if (field == null && path != StaffPrivateConnectionPolicy.RESUME) {
        staffPrivateVerifiedAt = SystemClock.elapsedRealtime()
        staffPrivateError = null
      }
      return response
    } catch (error: Exception) {
      if (error is StaffFieldFailure) throw error
      val code = (error as? HubException)?.codeName
      if (code == null || code in StaffPrivateConnectionPolicy.publicErrors || code == "AUTH_SESSION_SUPERSEDED") {
        val publicCode = code?.takeIf { it in StaffPrivateConnectionPolicy.publicErrors }
          ?: if (error is SSLHandshakeException || error is SSLPeerUnverifiedException) "STAFF_PRIVATE_UNAVAILABLE" else "STAFF_PRIVATE_OFFLINE"
        if (field == null) clearStaffPrivateSession(publicCode)
        throw HubException(publicCode)
      }
      throw error
    } finally {
      field?.owner?.abort = null
      synchronized(authStateLock) { pendingAuthBoundConnections.remove(connection) }
      connection.disconnect()
      runCatching { tunnel?.close() }
    }
  }

  @Command
  fun hubPrivacy(invoke: Invoke) {
    try {
      val input = invoke.getArgs()
      when (input.optString("action")) {
        "status" -> invoke.resolve(JSObject.fromJSONObject(buildPrivacyStatus()))
        "uiReady" -> {
          if (input.optBoolean("customerHandoff", false)) {
            if (!customerHandoff.active()) throw HubException("CUSTOMER_SIGNATURE_HANDOFF_REQUIRED")
            (activity as? MainActivity)?.customerSignatureUiReady()
            invoke.resolve(JSObject().put("customerHandoffActive", true))
          } else {
            customerHandoff.policy.requireStaffEntry()
            val state = buildPrivacyStatus()
            (activity as? MainActivity)?.privacyUiReady(input.optLong("revision", -1), state)
            invoke.resolve(JSObject.fromJSONObject(state))
          }
        }
        "publish" -> {
          ensureAuthenticationEntryAllowed()
          if (localAuthorization == null && !hasActiveGrant()) throw HubException("AUTH_REQUIRED")
          require(input.optString("storeId") == currentProfile().storeId) { "DEVICE_SESSION_MISMATCH" }
          buildPrivacyStatus()
          shopPresence.publishCalendar(input.getJSONArray("blocks"))
          invoke.resolve(JSObject().put("saved", true))
        }
        "endEmergency" -> { shopPresence.endEmergency("manager_ended"); invoke.resolve(JSObject.fromJSONObject(buildPrivacyStatus())) }
        "startEmergency" -> runEmergencyLocal(invoke) {
          require(input.optBoolean("confirmed", false)) { "EMERGENCY_CONFIRMATION_REQUIRED" }
          val state = offlineAuthStore.emergencyState()
          val delegation = validApprover(state, currentProfile()) ?: throw HubException("EMERGENCY_PROVISIONING_UNAVAILABLE")
          requireObservedStaffCurrent(state, delegation.approverStaff)
          val authorization = localAuthorization ?: throw HubException("AUTH_REQUIRED")
          require(authorization.role in setOf("director", "hq") && authorization.staffId == delegation.approverStaff.getString("id")) { "FORBIDDEN" }
          offlineAuthStore.verifyApproverPin(input.getString("pin"), System.currentTimeMillis(), SystemClock.elapsedRealtime())
          synchronized(authStateLock) {
            requireEmergencyGeneration()
            require(localAuthorization?.id == authorization.id) { "AUTH_SESSION_SUPERSEDED" }
            shopPresence.startEmergency(authorization.staffId, authorization.id, prefs.getLong("authGeneration", 0))
          }
          buildPrivacyStatus()
        }
        else -> throw HubException("INVALID_REQUEST")
      }
    } catch (error: Exception) { reject(invoke, "SHOP_PRIVACY_FAILED", error) }
  }

  private fun buildPrivacyStatus(): JSONObject {
    if (customerHandoff.active()) return JSONObject().put("available", true).put("protected", true)
      .put("paired", hasCompleteIdentityProfile()).put("mode", "customer_handoff")
      .put("revision", shopPresence.status().optLong("revision")).put("emergencyReady", false)
      .put("calendar", JSONObject().put("blocks", JSONArray()))
    val profile = runCatching { currentProfile() }.getOrNull()
    val state = runCatching { offlineAuthStore.emergencyState() }.getOrNull()
    val delegation = if (profile != null && state != null) validApprover(state, profile)?.takeIf {
      runCatching { requireObservedStaffCurrent(state, it.approverStaff) }.isSuccess
    } else null
    val authorization = localAuthorization?.takeIf { runCatching { ensureAuthenticationEntryAllowed() }.isSuccess }
    shopPresence.validateEmergency(authorization?.staffId, authorization?.id, prefs.getLong("authGeneration", 0), delegation != null)
    return shopPresence.status().put("paired", hasCompleteIdentityProfile())
      .put("emergencyReady", delegation != null)
      .put("approverId", delegation?.approverStaff?.optString("id") ?: JSONObject.NULL)
      .put("approverName", delegation?.approverStaff?.optString("displayName") ?: JSONObject.NULL)
      .put("calendar", shopPresence.calendar())
  }

  @Command
  fun hubLocalStaffDirectory(invoke: Invoke) {
    try {
      customerHandoff.policy.requireStaffEntry()
      ensureAuthenticationEntryAllowed()
      val profile = currentProfile()
      val response = offlineAuthStore.localDirectory(
        profile,
        prefs.getString("lastHubVerifiedAt", null),
      )
      invoke.resolve(JSObject.fromJSONObject(response))
    } catch (error: Exception) {
      reject(invoke, "STAFF_DIRECTORY_FAILED", error)
    }
  }

  @Command
  fun hubEmergency(invoke: Invoke) {
    try {
      val input = invoke.getArgs()
      if (input.optString("action") != "status") ensureAuthenticationEntryAllowed()
      when (input.optString("action")) {
        "status" -> invoke.resolve(JSObject.fromJSONObject(buildEmergencyStatus()))
        "prepare-approver" -> prepareEmergencyApprover(invoke, input)
        "create-request" -> runEmergencyLocal(invoke) { createEmergencyRequest(input) }
        "share-request" -> shareEmergencyFile(invoke, requestForSharing(), "비상-사용-요청.bc-emergency.json")
        "import-request", "import-approval" -> {
          val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("application/json")
          startActivityForResult(invoke, intent, "onEmergencyFileSelected")
        }
        "approve-request" -> runEmergencyLocal(invoke) { approveEmergencyRequest(input) }
        "share-approval" -> shareEmergencyFile(invoke, approvalForSharing(), "비상-사용-승인.bc-emergency.json")
        "apply-approval" -> runEmergencyLocal(invoke) { applyEmergencyApproval(input) }
        "cancel-request" -> runEmergencyLocal(invoke) {
          val state = offlineAuthStore.emergencyState()
          state.remove("pendingRequest")
          state.remove("incomingProof")
          saveEmergencyStateFenced(state)
          buildEmergencyStatus()
        }
        else -> throw HubException("EMERGENCY_ACTION_INVALID")
      }
    } catch (error: Exception) {
      reject(invoke, "EMERGENCY_FAILED", error)
    }
  }

  @ActivityCallback
  fun onEmergencyFileSelected(invoke: Invoke, result: ActivityResult) {
    if (result.resultCode != Activity.RESULT_OK || result.data?.data == null) {
      invoke.reject("EMERGENCY_FILE_CANCELLED", "EMERGENCY_FILE_CANCELLED")
      return
    }
    runEmergencyLocal(invoke) {
      val bytes = activity.contentResolver.openInputStream(result.data!!.data!!)?.use(::readEmergencyFile)
        ?: throw HubException("EMERGENCY_FILE_INVALID")
      val document = runCatching { JSONObject(String(bytes, Charsets.UTF_8)) }
        .getOrElse { throw HubException("EMERGENCY_FILE_INVALID") }
      when (invoke.getArgs().optString("action")) {
        "import-request" -> importEmergencyRequest(document)
        "import-approval" -> importEmergencyApproval(document)
        else -> throw HubException("EMERGENCY_ACTION_INVALID")
      }
    }
  }

  @Command
  fun hubStaffDirectory(invoke: Invoke) {
    try {
      customerHandoff.policy.requireStaffEntry()
      runNetworkCommand(invoke, "STAFF_DIRECTORY_FAILED") {
        val offer = currentOffer()
        val profile = currentProfile()
        if (!hasCompleteIdentityProfile()) throw HubException("PROFILE_INCOMPLETE")
        val body = PairedHubProtocol.buildStaffDirectoryBody(
          profile,
          unpairConfirmationPending = prefs.getBoolean("unpairConfirmationPending", false),
          networkCleanupPending = prefs.getBoolean("networkCleanupPending", false),
        )
        lastVerifiedAuthorityInstanceId = null
        val response = try {
          signedPost(offer, "/staff/v1/directory", body).also {
            val expectedAuthority = prefs.getString("authorityInstanceId", null)
            if (!expectedAuthority.isNullOrBlank()) {
              require(it.optString("authorityInstanceId") == expectedAuthority) {
                "DEVICE_RECOVERY_IDENTITY_CONFLICT"
              }
            }
            val expectedRecovery = prefs.getString("recoveryRegistrationId", null)?.takeIf(String::isNotBlank)
            require(it.optString("realmId") == profile.realmId &&
              it.optString("deviceId") == profile.deviceId &&
              PairedDirectoryIdentityPolicy.recoveryRegistrationId(it) == expectedRecovery) {
              "DEVICE_RECOVERY_IDENTITY_CONFLICT"
            }
            synchronized(authStateLock) {
              offlineAuthStore.cacheDirectory(it)
              val activeStaffId = localAuthorization?.staffId
                ?: prefs.getString("actorId", null)
              val centralSessionActive = prefs.getBoolean("centralSessionActive", false)
              val currentCentral = if (localAuthorization == null || localAuthorization?.centralSessionExpiresAt != null)
                runCatching { currentCentralAuthorization(readOnly = true) }.getOrNull() else null
              if ((activeStaffId != null || centralSessionActive) && !LocalAuthSessionPolicy.keepAfterDirectoryRefresh(
                  activeStaffId, localAuthorization, currentCentral,
                  activeStaffId != null && offlineAuthStore.hasCredential(activeStaffId),
                  centralSessionActive, prefs.getString("actorRole", null), prefs.getString("attributionAuthGrantId", null), profile)) {
                localAuthorization = null
                clearAuthenticationState(preserveLastActor = true)
              }
              if (!prefs.edit()
                  .putString("lastHubVerifiedAt", Instant.now().toString())
                  .remove("lanDirectoryVerificationPending")
                  .commit()
              ) {
                throw HubException("DEVICE_SECURITY_FAILED")
              }
            }
            lastVerifiedAuthorityInstanceId = it.optString("authorityInstanceId").takeIf(String::isNotBlank)
          }
        } catch (error: Exception) {
          if (!isOfflineDirectoryFallbackAllowed(error)) throw error
          offlineAuthStore.cachedDirectory(profile, prefs.getString("lastHubVerifiedAt", null))
            ?: throw error
        }
        invoke.resolve(JSObject.fromJSONObject(offlineAuthStore.decorateDirectory(response)))
      }
    } catch (error: Exception) {
      reject(invoke, "STAFF_DIRECTORY_FAILED", error)
    }
  }

  @Command
  fun hubEditSession(invoke: Invoke) {
    try {
      val request = invoke.getArgs().optJSONObject("request") ?: JSONObject()
      PairedHubProtocol.validateEditSessionRequest(request)
      runNetworkCommand(invoke, "EDIT_SESSION_FAILED") {
        val offer = currentOffer()
        val profile = currentProfile()
        val grant = activeRequestGrant()
        val body = PairedHubProtocol.buildEditSessionBody(
          profile,
          grant.getString("authGrantId"),
          request,
        )
        val response = signedPost(offer, "/edit/v1/session", body)
        invoke.resolve(JSObject.fromJSONObject(response))
      }
    } catch (error: Exception) {
      reject(invoke, "EDIT_SESSION_FAILED", error)
    }
  }

  @Command
  fun hubManageStaff(invoke: Invoke) {
    invoke.reject("PLATFORM_NOT_SUPPORTED", "PLATFORM_NOT_SUPPORTED")
  }

  @Command
  fun hubLogout(invoke: Invoke) {
    try {
      customerHandoff.policy.requireStaffEntry()
      stopLiveCaption()
      val requestedReason = invoke.getArgs().optString("reason", "explicit_logout")
      val reason = if (requestedReason == "idle_lock") "idle_lock" else "explicit_logout"
      runCatching { scheduleStoreDeviceLeaseRelease(reason) }
      synchronized(authStateLock) {
        val localActor = localAuthorization?.staffId
        val nextGeneration = LocalAuthSessionPolicy.nextGeneration(prefs.getLong("authGeneration", 0))
        val priorReason = prefs.getString("logoutPendingReason", null)
        val durableReason = if (priorReason == "explicit_logout" || reason == "explicit_logout") {
          "explicit_logout"
        } else {
          "idle_lock"
        }
        val pendingSaved = prefs.edit()
          .putLong("authGeneration", nextGeneration)
          .putBoolean("mobileSocialObservationAllowed", false)
          .putBoolean("logoutPending", true)
          .putString("logoutPendingReason", durableReason)
          .apply { if (localActor != null) putString("lastActorId", localActor) }
          .commit()
        if (!pendingSaved) throw HubException("DEVICE_SECURITY_FAILED")
        mobileSocialGeneration = null
        offlineAuthStore.endCentralSession()
        AppointmentWidgetProvider.clear(activity)
        invalidateLanApprovalAttemptLocally()
        runCatching { generalQueue?.pauseForAuthBoundary("LOGOUT_PENDING") }
        pendingVoiceStartFence = null
        ConsultationRecordingPlayback.stop()
        if (durableReason == "explicit_logout") stopVoiceCapture("explicit_logout")
        localAuthorization = null
        clearAuthenticationState(preserveLastActor = true)
        val completed = prefs.edit().remove("logoutPending").remove("logoutPendingReason").commit()
        if (!completed) throw HubException("DEVICE_SECURITY_FAILED")
      }
      invoke.resolve(buildStatusResult())
      // Local logout is already durable. Offline failure leaves the bounded
      // encrypted pending IDs for the next login/request, without delaying UI.
      dispatchNetworkAction(false, { flushPendingCentralLogouts() }, { _ -> })
    } catch (error: Exception) {
      reject(invoke, "LOGOUT_FAILED", error)
    }
  }

  @Command
  fun syncEnqueue(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      ensureAuthenticationEntryAllowed()
      if (localAuthorization == null && !hasActiveGrant()) throw HubException("AUTH_REQUIRED")
      val rawArgs = invoke.getArgs()
      val args = rawArgs.optJSONObject("input") ?: rawArgs
      val operations = args.optJSONArray("operations") ?: JSONArray()
      validateQueuedSyncScope(operations, currentQueueScope())
      val response = syncQueueCoordinator.enqueue(
        operations,
        args.optLong("lastPulledServerSeq", 0),
      )
      invoke.resolve(JSObject.fromJSONObject(response))
    } catch (error: Exception) {
      reject(invoke, "SYNC_QUEUE_FAILED", error)
    }
  }

  private fun currentBenefitBinding(): JSONObject = synchronized(authStateLock) {
    ensureAuthenticationEntryAllowed()
    val local = localAuthorization
    if (local == null && !hasActiveGrant()) throw HubException("AUTH_REQUIRED")
    val profile = currentProfile()
    if (offlineAuthStore.authorityRecoveryState() != null &&
      (local == null || !offlineAuthStore.currentBenefitAuthorityVerified(local, profile))) {
      throw HubException("BENEFIT_AUTHORITY_REVIEW_REQUIRED")
    }
    JSONObject().put("realmId", profile.realmId).put("storeId", profile.storeId).put("deviceId", profile.deviceId)
      .put("actorId", local?.staffId ?: prefs.getString("actorId", null))
      .put("authorizationId", local?.id ?: prefs.getString("attributionAuthGrantId", null))
      .put("generation", prefs.getLong("authGeneration", 0))
  }

  private fun customerSignatureBinding(): CustomerSignatureHandoffPolicy.Binding {
    if (!hasCompleteIdentityProfile()) throw HubException("PROFILE_INCOMPLETE")
    if (prefs.getBoolean("unpairConfirmationPending", false) || prefs.getBoolean("networkCleanupPending", false)
      || prefs.getBoolean("localAuthorizationRevoked", false)) throw HubException("CUSTOMER_SIGNATURE_DEVICE_UNAVAILABLE")
    val profile = currentProfile()
    return CustomerSignatureHandoffPolicy.Binding(profile.realmId, profile.storeId, profile.deviceId, profile.spkiSha256)
  }

  private fun devicePresentation():JSONObject=PairedDevicePresentation.json(Build.MANUFACTURER,Build.MODEL,
    activity.resources.configuration.smallestScreenWidthDp,
    activity.packageManager.hasSystemFeature("android.hardware.sensor.hinge_angle") || Build.MODEL.startsWith("SM-F",true))

  private fun addSignaturePresentation(body:JSONObject,binding:CustomerSignatureHandoffPolicy.Binding):JSONObject {
    // An old PC receives the original exact envelope. Learn this optional
    // display-only extension from a verified response on this pinned binding.
    if(signaturePresentationBinding==binding)body.put("devicePresentation",devicePresentation())
    return body
  }

  private fun acceptSignaturePresentationSupport(binding:CustomerSignatureHandoffPolicy.Binding,response:JSONObject) {
    signaturePresentationBinding=if(response.opt("devicePresentationSupported")==true) binding else null
  }

  @Command
  @Suppress("DEPRECATION")
  fun hubCustomerSignatureExchange(invoke: Invoke) {
    try {
      val raw = invoke.getArgs(); val input = raw.optJSONObject("input") ?: raw
      require(input.keys().asSequence().toSet() == setOf("request")) { "INVALID_CUSTOMER_SIGNATURE_REQUEST" }
      val request = input.getJSONObject("request")
      val action = CustomerSignatureHandoffPolicy.validateMobileRequest(request)
      val binding = customerSignatureBinding()
      customerHandoff.policy.requireBinding(binding)
      if(action.startsWith("terminal-")) {
        customerHandoff.policy.requireCustomerTerminal(binding)
        if(action=="terminal-request" && request.optString("operation") in setOf("search","select")) customerHandoff.policy.requireCustomerHome(binding)
        if(action=="terminal-cancel") customerHandoff.policy.requireSubmission(binding,request.getString("id"))
        if(action=="terminal-end") customerHandoff.policy.requireCustomerHome(binding)
        if(action=="terminal-ledger-work") customerHandoff.policy.requireTerminalLedgerHome(binding)
      }
      if (action == "staff-return") {
        customerHandoff.policy.requireSubmission(binding, request.getString("id"))
        val manager = activity.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
        require(manager.isDeviceSecure) { "CUSTOMER_SIGNATURE_STAFF_CONFIRMATION_REQUIRED" }
        val intent = manager.createConfirmDeviceCredentialIntent("직원 화면으로 돌아가기", "고객에게 받은 기기의 잠금을 확인해 주세요.")
          ?: throw HubException("CUSTOMER_SIGNATURE_STAFF_CONFIRMATION_REQUIRED")
        customerReturnBindings[invoke] = binding
        startActivityForResult(invoke, intent, "onCustomerStaffConfirmed")
        return
      }
      if(action in setOf("portal-request","portal-status")) {
        customerHandoff.policy.requireStaffEntry()
        val expected=currentBenefitBinding()
        val profile=currentProfile();val grant=activeRequestGrant();val actorId=requestActorId()
        val fence=captureAuthBoundNetworkFence(profile,actorId,grant.getString("authGrantId"),expected.getLong("generation"))
        val body=addSignaturePresentation(JSONObject().put("contractVersion",1).put("realmId",binding.realmId).put("storeId",binding.storeId)
          .put("deviceId",binding.deviceId).put("request",request).put("requestActorId",actorId).put("requestAuthGrantId",grant.getString("authGrantId")),binding)
        runNetworkCommand(invoke,"CUSTOMER_PORTAL_EXCHANGE_FAILED") {
          requireAuthBoundNetworkFence(fence)
          val response=signedPost(currentOffer(),CustomerSignatureHandoffPolicy.PATH,body,fence)
          synchronized(authStateLock) {
            requireAuthBoundNetworkFence(fence);BenefitNativeProtocol.requireBinding(expected,currentBenefitBinding())
            customerHandoff.policy.requireStaffEntry();customerHandoff.policy.validateEnvelope(binding,response)
            acceptSignaturePresentationSupport(binding,response)
            invoke.resolve(JSObject.fromJSONObject(response))
          }
        }
        return
      }
      if (action == "begin") {
        val pending = synchronized(authStateLock) {
          // An explicit staff action is required before replacing the workspace.
          currentBenefitBinding()
          customerHandoff.policy.begin(binding, request.getString("id"))
          if (!prefs.edit().putLong("authGeneration", LocalAuthSessionPolicy.nextGeneration(prefs.getLong("authGeneration", 0))).commit()) {
            throw HubException("DEVICE_SECURITY_FAILED")
          }
          val connections = pendingAuthBoundConnections.toList()
          pendingAuthBoundConnections.clear()
          connections
        }
        pending.forEach { connection -> runCatching { connection.disconnect() } }
        stopVoiceCapture("customer_signature_handoff")
        runCatching { generalQueue?.pauseForAuthBoundary("CUSTOMER_SIGNATURE_HANDOFF_ACTIVE") }
        shopPresence.authorizationChanged()
      }
      if (action == "customer-home") customerHandoff.policy.prepareCustomerHome(binding, request.getString("id"))
      if (action == "customer-next") {
        customerHandoff.policy.requireCustomerHome(binding)
        synchronized(liveCaptionLock) {
          check(!liveCaptionMicrophone.active()) { "LIVE_CAPTION_TABLET_BUSY" }
          if (tabletCaptionWait != null) stopLiveCaption()
        }
      }
      if (action in setOf("submit","submit-intake")) customerHandoff.policy.requireSubmission(binding, request.getString("id"))
      // No durable queue or central-service hop exists for the customer's ink.
      runNetworkCommand(invoke, "CUSTOMER_SIGNATURE_EXCHANGE_FAILED") {
        check(customerSignatureBinding() == binding) { "CUSTOMER_SIGNATURE_HANDOFF_BINDING_CHANGED" }
        customerHandoff.policy.requireBinding(binding)
        if(action.startsWith("terminal-")) {
          customerHandoff.policy.requireCustomerTerminal(binding)
          if(action=="terminal-request" && request.optString("operation") in setOf("search","select")) customerHandoff.policy.requireCustomerHome(binding)
          if(action=="terminal-cancel") customerHandoff.policy.requireSubmission(binding,request.getString("id"))
          if(action=="terminal-end") customerHandoff.policy.requireCustomerHome(binding)
          if(action=="terminal-ledger-work") customerHandoff.policy.requireTerminalLedgerHome(binding)
        }
        if (action == "customer-home") customerHandoff.policy.requireSubmission(binding, request.getString("id"))
        if (action == "customer-next") {
          customerHandoff.policy.requireCustomerHome(binding)
          check(!liveCaptionMicrophone.active()) { "LIVE_CAPTION_TABLET_BUSY" }
          // Older PC versions have no tablet-idle action. The normal survey
          // request remains available, with the hub's own handoff checks.
          runCatching { postLiveCaption(binding, JSONObject().put("action", "tablet-idle")) }
        }
        if (action in setOf("submit","submit-intake")) customerHandoff.policy.requireSubmission(binding, request.getString("id"))
        val wireRequest = if (action in setOf("begin", "status")) customerHandoff.policy.statusRequest(binding) else request
        val requestedHandoffId = wireRequest.optString("id").takeIf(String::isNotBlank)
        val body = addSignaturePresentation(JSONObject().put("contractVersion", 1).put("realmId", binding.realmId).put("storeId", binding.storeId)
          .put("deviceId", binding.deviceId).put("request", wireRequest),binding)
        val response = signedPost(currentOffer(), CustomerSignatureHandoffPolicy.PATH, body)
        synchronized(authStateLock) {
          check(customerSignatureBinding() == binding) { "CUSTOMER_SIGNATURE_HANDOFF_BINDING_CHANGED" }
          customerHandoff.policy.requireBinding(binding)
          val data = if(action=="terminal-ledger-work") {
            customerHandoff.policy.acceptTerminalLedgerResponse(binding,request,response)
          } else if(action.startsWith("terminal-")) {
            customerHandoff.policy.acceptTerminalResponse(binding,request,response)
          } else if(action=="customer-home") {
            customerHandoff.policy.acceptCustomerHome(binding,request,response)
          } else if(action=="customer-next") {
            customerHandoff.policy.acceptCustomerNext(binding,request,response)
          } else if(action=="submit-intake") {
            customerHandoff.policy.acceptVerifiedIntakeSubmission(binding,request,response)
          } else if (action == "submit") {
            customerHandoff.policy.acceptVerifiedSubmission(binding, request, response)
          } else customerHandoff.policy.acceptVerifiedStatus(binding, response, requestedHandoffId)
          acceptSignaturePresentationSupport(binding,response)
          invoke.resolve(JSObject.fromJSONObject(JSONObject(response.toString()).put("data", data)))
        }
      }
    } catch (error: Exception) { reject(invoke, "CUSTOMER_SIGNATURE_EXCHANGE_FAILED", error) }
  }

  private val customerReturnBindings = java.util.concurrent.ConcurrentHashMap<Invoke, CustomerSignatureHandoffPolicy.Binding>()

  @ActivityCallback
  fun onCustomerStaffConfirmed(invoke: Invoke, result: ActivityResult) {
    val expected = customerReturnBindings.remove(invoke)
    if (result.resultCode != Activity.RESULT_OK || expected == null) {
      invoke.reject("CUSTOMER_SIGNATURE_STAFF_CONFIRMATION_CANCELLED", "CUSTOMER_SIGNATURE_STAFF_CONFIRMATION_CANCELLED")
      return
    }
    try {
      val raw = invoke.getArgs(); val input = raw.optJSONObject("input") ?: raw
      val request = JSONObject(input.getJSONObject("request").toString()).put("action", "phone-end")
      runNetworkCommand(invoke, "CUSTOMER_SIGNATURE_EXCHANGE_FAILED") {
        check(customerSignatureBinding() == expected) { "CUSTOMER_SIGNATURE_HANDOFF_BINDING_CHANGED" }
        customerHandoff.policy.requireSubmission(expected, request.getString("id"))
        val body = JSONObject().put("contractVersion", 1).put("realmId", expected.realmId).put("storeId", expected.storeId)
          .put("deviceId", expected.deviceId).put("request", request)
        val response = signedPost(currentOffer(), CustomerSignatureHandoffPolicy.PATH, body)
        synchronized(authStateLock) {
          check(customerSignatureBinding() == expected) { "CUSTOMER_SIGNATURE_HANDOFF_BINDING_CHANGED" }
          val data = response.getJSONObject("data")
          require(data.optString("id") == request.getString("id") && data.optString("requestId") == request.getString("requestId") && data.optString("state") == "ended") { "INVALID_CUSTOMER_SIGNATURE_RESPONSE" }
          val accepted = customerHandoff.policy.acceptVerifiedStatus(expected, response, request.getString("id"))
          invoke.resolve(JSObject.fromJSONObject(JSONObject(response.toString()).put("data", accepted)))
        }
      }
    } catch (error: Exception) { reject(invoke, "CUSTOMER_SIGNATURE_EXCHANGE_FAILED", error) }
  }

  @Command
  fun benefitExchange(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      val raw = invoke.getArgs()
      val input = BenefitNativeProtocol.validateInput(raw.optJSONObject("input") ?: raw)
      val expected = input.getJSONObject("expected")
      BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
      val action = input.getString("action")
      runNetworkCommand(invoke, "BENEFIT_EXCHANGE_FAILED", continueSavedSync = action in setOf("snapshot", "adopt", "push", "resolve")) {
        val response = performBenefitExchange(input)
        synchronized(authStateLock) {
          BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
          invoke.resolve(JSObject.fromJSONObject(response))
        }
      }
    } catch (error: Exception) { reject(invoke, "BENEFIT_EXCHANGE_FAILED", error) }
  }

  private fun performBenefitExchange(input: JSONObject): JSONObject {
    val expected = input.getJSONObject("expected")
    BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
    val profile = currentProfile(); val grant = activeRequestGrant(); val actorId = requestActorId()
    BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
    val fence = captureAuthBoundNetworkFence(profile, actorId, grant.getString("authGrantId"), expected.getLong("generation"))
    val body = BenefitNativeProtocol.body(input, profile, actorId, grant.getString("authGrantId"))
    val response = BenefitNativeProtocol.validateResponse(input, signedPost(currentOffer(), BenefitNativeProtocol.path(input.getString("action")), body, fence))
    synchronized(authStateLock) { requireAuthBoundNetworkFence(fence); BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding()) }
    return response
  }

  @Command
  fun appointmentEnqueue(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      val raw = invoke.getArgs(); val input = AppointmentNativeProtocol.validateInput(raw.optJSONObject("input") ?: raw)
      synchronized(authStateLock) {
        BenefitNativeProtocol.requireBinding(input.getJSONObject("expected"), currentBenefitBinding())
        invoke.resolve(JSObject.fromJSONObject(syncQueueCoordinator.enqueueAppointment(input)))
      }
    } catch (error: Exception) { reject(invoke, "APPOINTMENT_EXCHANGE_FAILED", error) }
  }

  @Command
  fun appointmentQueue(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      val raw = invoke.getArgs(); val input = raw.optJSONObject("input") ?: raw
      require(input.keys().asSequence().toSet() == if (input.has("ack")) setOf("action", "expected", "ack") else setOf("action", "expected")) { "INVALID_APPOINTMENT_REQUEST" }
      synchronized(authStateLock) {
        BenefitNativeProtocol.requireBinding(input.getJSONObject("expected"), currentBenefitBinding())
        invoke.resolve(JSObject.fromJSONObject(syncQueueCoordinator.appointmentQueue(currentQueueScope(), input.getString("action"), input.optJSONObject("ack"))))
      }
    } catch (error: Exception) { reject(invoke, "APPOINTMENT_EXCHANGE_FAILED", error) }
  }

  private fun performAppointmentExchange(input: JSONObject): JSONObject {
    val checked = AppointmentNativeProtocol.validateInput(input); val expected = checked.getJSONObject("expected")
    BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
    val profile = currentProfile(); val grant = activeRequestGrant(); val actorId = requestActorId()
    val fence = captureAuthBoundNetworkFence(profile, actorId, grant.getString("authGrantId"), expected.getLong("generation"))
    val body = JSONObject().put("contractVersion", 1).put("realmId", profile.realmId).put("storeId", profile.storeId).put("deviceId", profile.deviceId)
      .put("requestActorId", actorId).put("requestAuthGrantId", grant.getString("authGrantId"))
      .put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("request", checked.getJSONObject("request"))
    val response = AppointmentNativeProtocol.validateResponse(checked, signedPost(currentOffer(), "/appointments/v1/exchange", body, fence))
    synchronized(authStateLock) { requireAuthBoundNetworkFence(fence); BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding()) }
    return response
  }

  @Command
  fun appointmentExchange(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      val raw = invoke.getArgs(); val input = raw.optJSONObject("input") ?: raw
      require(input.keys().asSequence().toSet() == setOf("expected", "request")) { "INVALID_APPOINTMENT_REQUEST" }
      val expected = input.getJSONObject("expected"); val request = input.getJSONObject("request")
      BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
      AppointmentNativeProtocol.validateInput(JSONObject().put("action", "exchange").put("expected", expected).put("request", request))
      runNetworkCommand(invoke, "APPOINTMENT_EXCHANGE_FAILED", continueSavedSync = true) {
        BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
        val profile = currentProfile(); val grant = activeRequestGrant(); val actorId = requestActorId()
        val fence = captureAuthBoundNetworkFence(profile, actorId, grant.getString("authGrantId"), expected.getLong("generation"))
        val body = JSONObject().put("contractVersion", 1).put("realmId", profile.realmId).put("storeId", profile.storeId).put("deviceId", profile.deviceId)
          .put("requestActorId", actorId).put("requestAuthGrantId", grant.getString("authGrantId"))
          .put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("request", request)
        val response = signedPost(currentOffer(), "/appointments/v1/exchange", body, fence)
        synchronized(authStateLock) {
          requireAuthBoundNetworkFence(fence); BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
          require(response.optBoolean("ok") && response.optInt("contractVersion") == 1 && response.optString("realmId") == profile.realmId
            && response.optString("storeId") == profile.storeId && response.opt("syntheticDataOnly") == true && response.opt("realCustomerDataAllowed") == false) { "INVALID_APPOINTMENT_RESPONSE" }
          invoke.resolve(JSObject.fromJSONObject(response))
        }
      }
    } catch (error: Exception) { reject(invoke, "APPOINTMENT_EXCHANGE_FAILED", error) }
  }

  @Command
  fun openFieldVisitMap(invoke: Invoke) {
    if (BuildConfig.BC_LOCAL_ONLY) return invoke.reject("PLATFORM_NOT_SUPPORTED", "PLATFORM_NOT_SUPPORTED")
    try {
      val args = invoke.getArgs()
      val url = Uri.parse(args.getString("url"))
      val allowed = url.scheme == "https" && url.userInfo == null && url.port == -1 && url.fragment == null &&
        when (url.host) {
          "map.kakao.com" -> url.query == null && url.pathSegments.size == 3 && url.pathSegments[0] == "link" &&
            url.pathSegments[1] in setOf("map", "search", "to")
          "www.google.com" -> url.path == "/maps/dir/" && url.queryParameterNames == setOf("api", "destination", "travelmode", "dir_action") &&
            url.getQueryParameter("api") == "1" && url.getQueryParameter("dir_action") == "navigate"
          "map.naver.com" -> url.query == null && (Regex("/p/entry/place/[1-9][0-9]{0,18}").matches(url.encodedPath.orEmpty()) ||
            url.pathSegments.size == 3 && url.pathSegments[0] == "p" && url.pathSegments[1] == "search" &&
            url.pathSegments[2].let { it.isNotBlank() && it.length <= 140 && it.none { char -> char.isISOControl() } })
          else -> false
        }
      require(args.keys().asSequence().toSet() == setOf("url") && allowed) { "FIELD_VISIT_DESTINATION_INVALID" }
      activity.runOnUiThread {
        try {
          synchronized(authStateLock) {
            require(!customerHandoff.active()) { "AUTH_REQUIRED" }
            currentBenefitBinding()
            val open = Intent(Intent.ACTION_VIEW, url)
            if (url.host == "map.naver.com") {
              try {
                activity.startActivity(Intent(open).setPackage("com.nhn.android.nmap"))
              } catch (_: android.content.ActivityNotFoundException) {
                activity.startActivity(open)
              }
            } else {
              activity.startActivity(open)
            }
          }
          invoke.resolve(JSObject().put("state", "requested"))
        } catch (_: Exception) { invoke.reject("FIELD_VISIT_MAP_OPEN_FAILED") }
      }
    } catch (_: Exception) { invoke.reject("FIELD_VISIT_MAP_OPEN_FAILED") }
  }

  @Command
  fun closeRequestExchange(invoke: Invoke) {
    if (BuildConfig.BC_LOCAL_ONLY) return invoke.reject("PLATFORM_NOT_SUPPORTED", "PLATFORM_NOT_SUPPORTED")
    try {
      val raw = invoke.getArgs(); val input = raw.optJSONObject("input") ?: raw
      val request = CloseRequestProtocol.validate(input); val expected = input.getJSONObject("expected")
      BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
      runNetworkCommand(invoke, "CLOSE_REQUEST_EXCHANGE_FAILED", continueSavedSync = true) {
        BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
        val profile = currentProfile(); val grant = activeRequestGrant(); val actorId = requestActorId()
        val fence = captureAuthBoundNetworkFence(profile, actorId, grant.getString("authGrantId"), expected.getLong("generation"))
        val body = JSONObject().put("contractVersion", 1).put("realmId", profile.realmId).put("storeId", profile.storeId).put("deviceId", profile.deviceId)
          .put("requestActorId", actorId).put("requestAuthGrantId", grant.getString("authGrantId"))
          .put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("request", request)
        val response = signedPost(currentOffer(), "/store-close-requests/v1/exchange", body, fence)
        synchronized(authStateLock) {
          requireAuthBoundNetworkFence(fence); BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
          require(response.optBoolean("ok") && response.optInt("contractVersion") == 1 && response.optString("realmId") == profile.realmId
            && response.optString("storeId") == profile.storeId && response.opt("syntheticDataOnly") == true
            && response.opt("realCustomerDataAllowed") == false) { "INVALID_CLOSE_REQUEST_RESPONSE" }
          invoke.resolve(JSObject.fromJSONObject(response))
        }
      }
    } catch (error: Exception) { reject(invoke, "CLOSE_REQUEST_EXCHANGE_FAILED", error) }
  }

  @Command
  fun storeTrialExchange(invoke: Invoke) {
    if (BuildConfig.BC_LOCAL_ONLY) return invoke.reject("PLATFORM_NOT_SUPPORTED", "PLATFORM_NOT_SUPPORTED")
    try {
      val raw = invoke.getArgs(); val input = raw.optJSONObject("input") ?: raw
      val request = StoreTrialProtocol.validate(input); val expected = input.getJSONObject("expected")
      fun current() {
        BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
        require((localAuthorization?.role ?: prefs.getString("actorRole", null)) == "director") { "HQ_STORE_TRIAL_DIRECTOR_REQUIRED" }
      }
      current()
      runNetworkCommand(invoke, "HQ_CONNECTION_FAILED") {
        current()
        val profile = currentProfile()
        val cacheScope = JSONObject().put("realmId", profile.realmId).put("storeId", profile.storeId).put("deviceId", profile.deviceId)
          .put("spki", profile.spkiSha256).put("authority", prefs.getString("authorityInstanceId", null))
        fun cached(): JSONObject? {
          val saved = prefs.getString("storeTrialCache", null)?.let(::JSONObject) ?: return null
          if (PairedHubProtocol.canonicalJson(saved.getJSONObject("scope")) != PairedHubProtocol.canonicalJson(cacheScope)) return null
          return StoreTrialProtocol.status(saved.getJSONObject("status"))
        }
        fun envelope(view: JSONObject) = JSONObject().put("ok", true).put("contractVersion", 1).put("realmId", profile.realmId)
          .put("storeId", profile.storeId).put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("data", view)
        val response = try {
          val grant = activeRequestGrant(); val actorId = requestActorId()
          current()
          val fence = captureAuthBoundNetworkFence(profile, actorId, grant.getString("authGrantId"), expected.getLong("generation"))
          val body = JSONObject().put("contractVersion", 1).put("realmId", profile.realmId).put("storeId", profile.storeId).put("deviceId", profile.deviceId)
            .put("requestActorId", actorId).put("requestAuthGrantId", grant.getString("authGrantId"))
            .put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("request", request)
          signedPost(currentOffer(), StoreTrialProtocol.PATH, body, fence).also { requireAuthBoundNetworkFence(fence) }
        } catch (error: Exception) {
          // A failed mutation has an unknown result; only explicit status may
          // show the last confirmed period. Never replay start automatically.
          if (request.getString("action") != "status" || !isOfflineDirectoryFallbackAllowed(error)) throw error
          synchronized(authStateLock) {
            current(); val saved = cached()
            envelope(JSONObject().put("freshness", if (saved == null) "unavailable" else "last_confirmed").put("status", saved ?: JSONObject.NULL))
          }
        }
        synchronized(authStateLock) {
          current()
          require(response.optBoolean("ok") && response.optInt("contractVersion") == 1 && response.optString("realmId") == profile.realmId
            && response.optString("storeId") == profile.storeId && response.opt("syntheticDataOnly") == true && response.opt("realCustomerDataAllowed") == false) { "HQ_STORE_TRIAL_INVALID_RESPONSE" }
          val view = StoreTrialProtocol.view(response.getJSONObject("data"))
          if (request.getString("action") == "start") require(view.getString("freshness") == "current"
            && (!view.getJSONObject("status").isNull("trial") || view.getJSONObject("status").getString("phase") == "internal_operation")) { "HQ_STORE_TRIAL_INVALID_RESPONSE" }
          if (!view.isNull("status")) {
            val next = StoreTrialProtocol.retain(cached(), view.getJSONObject("status"))
            require(prefs.edit().putString("storeTrialCache", JSONObject().put("scope", cacheScope).put("status", next).toString()).commit()) { "DEVICE_SECURITY_FAILED" }
          } else require(cached() == null) { "HQ_STORE_TRIAL_STALE" }
          invoke.resolve(JSObject.fromJSONObject(response))
        }
      }
    } catch (error: Exception) { reject(invoke, "HQ_CONNECTION_FAILED", error) }
  }

  @Command
  fun storePlanExchange(invoke: Invoke) {
    if (BuildConfig.BC_LOCAL_ONLY) return invoke.reject("PLATFORM_NOT_SUPPORTED", "PLATFORM_NOT_SUPPORTED")
    try {
      val raw = invoke.getArgs(); val input = raw.optJSONObject("input") ?: raw
      val request = StorePlanGrantProtocol.validate(input); val expected = input.getJSONObject("expected")
      fun current() {
        BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
        val role = localAuthorization?.role ?: prefs.getString("actorRole", null)
        require(role in setOf("director", "therapist") && (request.getString("action") != "issue" || role == "director")) { "HQ_STORE_PLAN_FORBIDDEN" }
      }
      current()
      runNetworkCommand(invoke, "HQ_CONNECTION_FAILED") {
        try {
          current()
          val profile = currentProfile()
          val scope = JSONObject().put("realmId", profile.realmId).put("storeId", profile.storeId).put("deviceId", profile.deviceId)
            .put("spki", profile.spkiSha256).put("authority", prefs.getString("authorityInstanceId", null))
          fun cached(): JSONObject? {
            val saved = prefs.getString("storePlanProof", null)?.let(::JSONObject) ?: return null
            if (PairedHubProtocol.canonicalJson(saved.getJSONObject("scope")) != PairedHubProtocol.canonicalJson(scope)) return null
            return StorePlanGrantProtocol.proof(saved.getJSONObject("proof"))
          }
          fun envelope(view: JSONObject) = JSONObject().put("ok", true).put("contractVersion", 1).put("realmId", profile.realmId)
            .put("storeId", profile.storeId).put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("data", view)
          val response = try {
            val grant = activeRequestGrant(); val actorId = requestActorId()
            current()
            val fence = captureAuthBoundNetworkFence(profile, actorId, grant.getString("authGrantId"), expected.getLong("generation"))
            val body = JSONObject().put("contractVersion", 1).put("realmId", profile.realmId).put("storeId", profile.storeId).put("deviceId", profile.deviceId)
              .put("requestActorId", actorId).put("requestAuthGrantId", grant.getString("authGrantId"))
              .put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("request", request)
            // Only this existing pinned/authenticated PC channel establishes
            // provenance. No renderer-supplied proof or trust key is accepted.
            signedPost(currentOffer(), StorePlanGrantProtocol.PATH, body, fence).also { requireAuthBoundNetworkFence(fence) }
          } catch (error: Exception) {
            if (request.getString("action") != "status" || !isOfflineDirectoryFallbackAllowed(error)) throw error
            synchronized(authStateLock) {
              current(); val proof = cached()
              invoke.resolve(JSObject.fromJSONObject(envelope(JSONObject().put("freshness", if (proof == null) "unavailable" else "last_confirmed")
                .put("evidenceState", if (proof == null) "unavailable" else StorePlanGrantProtocol.evidenceState(proof)).put("proof", proof ?: JSONObject.NULL))))
            }
            return@runNetworkCommand
          }
          synchronized(authStateLock) {
            current()
            require(response.optBoolean("ok") && response.optInt("contractVersion") == 1 && response.optString("realmId") == profile.realmId
              && response.optString("storeId") == profile.storeId && response.opt("syntheticDataOnly") == true && response.opt("realCustomerDataAllowed") == false) { "HQ_STORE_PLAN_INVALID_RESPONSE" }
            val view = StorePlanGrantProtocol.view(response.getJSONObject("data"))
            if (request.getString("action") == "issue") require(view.getString("freshness") == "current" && !view.getJSONObject("proof").getJSONObject("payload").isNull("grant")) { "HQ_STORE_PLAN_INVALID_RESPONSE" }
            if (!view.isNull("proof")) {
              val proof = view.getJSONObject("proof"); val p = proof.getJSONObject("payload"); val source = p.getJSONObject("source")
              require(source.getString("realmId") == profile.realmId && source.getString("localStoreId") == profile.storeId
                && source.getString("authorityInstanceId") == prefs.getString("authorityInstanceId", null)) { "HQ_STORE_PLAN_SCOPE_CHANGED" }
              if (view.getString("freshness") == "current") require(PairedHubProtocol.canonicalJson(p.getJSONObject("request")) == PairedHubProtocol.canonicalJson(request)) { "HQ_STORE_PLAN_INVALID_RESPONSE" }
              val next = StorePlanGrantProtocol.retain(cached(), proof)
              require(prefs.edit().putString("storePlanProof", JSONObject().put("scope", scope).put("proof", next).toString()).commit()) { "DEVICE_SECURITY_FAILED" }
              view.put("evidenceState", StorePlanGrantProtocol.evidenceState(next))
            } else require(cached() == null) { "HQ_STORE_PLAN_STALE" }
            invoke.resolve(JSObject.fromJSONObject(response))
          }
        } catch (error: Exception) { reject(invoke, "HQ_CONNECTION_FAILED", error) }
      }
    } catch (error: Exception) { reject(invoke, "HQ_CONNECTION_FAILED", error) }
  }

  @Command
  fun storeWorkEntitlementExchange(invoke: Invoke) {
    if (BuildConfig.BC_LOCAL_ONLY) return invoke.reject("PLATFORM_NOT_SUPPORTED", "PLATFORM_NOT_SUPPORTED")
    try {
      val raw = invoke.getArgs(); val input = raw.optJSONObject("input") ?: raw
      val request = StoreWorkEntitlementProtocol.validate(input); val expected = input.getJSONObject("expected")
      fun current() {
        BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
        val role = localAuthorization?.role ?: prefs.getString("actorRole", null)
        require(role in setOf("director", "therapist")) { "HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN" }
      }
      fun denialCode(error: Exception): String? = (error.message ?: error.javaClass.simpleName).takeIf { it in setOf("HQ_FORBIDDEN", "HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "HQ_SOURCE_AUTHORITY_CHANGED", "HQ_STORE_WORK_ENTITLEMENT_REVOKED", "HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED", "HQ_STORE_WORK_ENTITLEMENT_SIGNATURE_INVALID") }
      current()
      runNetworkCommand(invoke, "HQ_CONNECTION_FAILED") {
        try {
          current()
          val profile = currentProfile()
          val scope = StoreWorkEntitlementCachePolicy.baseScope(profile, prefs.getString("authorityInstanceId", null))
          fun actorScope(): JSONObject = StoreWorkEntitlementCachePolicy.actorScope(
            scope,
            requestActorId(),
            localAuthorization?.role ?: prefs.getString("actorRole", null),
            localAuthorization?.authVersion,
          )
          fun cached(): JSONObject? {
            val saved = prefs.getString(StoreWorkEntitlementCachePolicy.PROOF_KEY, null)?.let(::JSONObject) ?: return null
            if (!StoreWorkEntitlementCachePolicy.sameScope(saved, scope)) return null
            return StoreWorkEntitlementProtocol.proof(saved.getJSONObject("proof"))
          }
          fun cachedLocalOperation(): JSONObject? {
            val saved = prefs.getString(StoreWorkEntitlementCachePolicy.LOCAL_OPERATION_KEY, null)?.let(::JSONObject) ?: return null
            if (!StoreWorkEntitlementCachePolicy.sameScope(saved, scope)) return null
            return StoreWorkEntitlementCachePolicy.localOperationView()
          }
          fun blocked(): JSONObject? {
            val actorSaved = prefs.getString(StoreWorkEntitlementCachePolicy.ACTOR_DENIALS_KEY, null)?.let(::JSONObject)
            StoreWorkEntitlementCachePolicy.matchingActorDenial(actorSaved, actorScope())?.let { return it }
            val storeSaved = prefs.getString(StoreWorkEntitlementCachePolicy.STORE_DENIAL_KEY, null)?.let(::JSONObject)
            return storeSaved?.takeIf { StoreWorkEntitlementCachePolicy.sameScope(it, scope) }
          }
          fun deviceLeaseBlocked(proof: JSONObject): JSONObject? {
            val saved = prefs.getString(StoreWorkEntitlementCachePolicy.DEVICE_LEASE_DENIAL_KEY, null)?.let(::JSONObject) ?: return null
            return saved.takeIf { StoreWorkEntitlementCachePolicy.sameScope(it, StoreWorkEntitlementCachePolicy.deviceLeaseScope(scope, proof)) }
          }
          fun rememberDeviceLeaseDenial(proof: JSONObject, code: String = "HQ_STORE_DEVICE_LIMIT_EXCEEDED") {
            require(prefs.edit()
              .putString(StoreWorkEntitlementCachePolicy.DEVICE_LEASE_DENIAL_KEY, StoreWorkEntitlementCachePolicy.deviceLeaseDenialRecord(code, scope, proof).toString())
              .commit()) { "DEVICE_SECURITY_FAILED" }
          }
          fun rememberDenial(code: String) {
            val editor = prefs.edit().remove(StoreWorkEntitlementCachePolicy.LOCAL_OPERATION_KEY)
            if (StoreWorkEntitlementCachePolicy.denialKey(code) == StoreWorkEntitlementCachePolicy.ACTOR_DENIALS_KEY) {
              val saved = prefs.getString(StoreWorkEntitlementCachePolicy.ACTOR_DENIALS_KEY, null)?.let(::JSONObject)
              val record = StoreWorkEntitlementCachePolicy.actorDenialRecord(code, actorScope())
              editor.putString(StoreWorkEntitlementCachePolicy.ACTOR_DENIALS_KEY, StoreWorkEntitlementCachePolicy.putActorDenial(saved, record).toString())
            } else {
              val denialScope = StoreWorkEntitlementCachePolicy.denialScope(code, scope, actorScope())
              editor.putString(StoreWorkEntitlementCachePolicy.STORE_DENIAL_KEY, JSONObject().put("scope", denialScope).put("code", code).toString())
            }
            require(editor.commit()) { "DEVICE_SECURITY_FAILED" }
          }
          fun envelope(view: JSONObject) = JSONObject().put("ok", true).put("contractVersion", 1).put("realmId", profile.realmId)
            .put("storeId", profile.storeId).put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("data", view)
          try {
            val grant = activeRequestGrant(); val actorId = requestActorId()
            current()
            val fence = captureAuthBoundNetworkFence(profile, actorId, grant.getString("authGrantId"), expected.getLong("generation"))
            val body = JSONObject().put("contractVersion", 1).put("realmId", profile.realmId).put("storeId", profile.storeId).put("deviceId", profile.deviceId)
              .put("requestActorId", actorId).put("requestAuthGrantId", grant.getString("authGrantId"))
              .put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("request", request)
            val response = signedPost(currentOffer(), StoreWorkEntitlementProtocol.PATH, body, fence).also { requireAuthBoundNetworkFence(fence) }
            synchronized(authStateLock) {
              current()
              require(response.optBoolean("ok") && response.optInt("contractVersion") == 1 && response.optString("realmId") == profile.realmId
                && response.optString("storeId") == profile.storeId && response.opt("syntheticDataOnly") == true && response.opt("realCustomerDataAllowed") == false) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
              val view = StoreWorkEntitlementProtocol.view(response.getJSONObject("data"))
              if (!view.isNull("proof")) {
                val proof = view.getJSONObject("proof"); val p = proof.getJSONObject("payload"); val source = p.getJSONObject("source")
                require(source.getString("realmId") == profile.realmId && source.getString("localStoreId") == profile.storeId
                  && source.getString("authorityInstanceId") == prefs.getString("authorityInstanceId", null)) { "HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED" }
                if (view.getString("freshness") == "current") require(PairedHubProtocol.canonicalJson(p.getJSONObject("request")) == PairedHubProtocol.canonicalJson(request)) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
                val next = StoreWorkEntitlementProtocol.retain(cached(), proof)
                val editor = prefs.edit()
                  .putString(StoreWorkEntitlementCachePolicy.PROOF_KEY, JSONObject().put("scope", scope).put("proof", next).toString())
                  .remove(StoreWorkEntitlementCachePolicy.LOCAL_OPERATION_KEY)
                  .remove(StoreWorkEntitlementCachePolicy.STORE_DENIAL_KEY)
                  .remove(StoreWorkEntitlementCachePolicy.DEVICE_LEASE_DENIAL_KEY)
                val actorSaved = prefs.getString(StoreWorkEntitlementCachePolicy.ACTOR_DENIALS_KEY, null)?.let(::JSONObject)
                val nextActorDenials = StoreWorkEntitlementCachePolicy.removeActorDenial(actorSaved, actorScope())
                if (nextActorDenials == null) editor.remove(StoreWorkEntitlementCachePolicy.ACTOR_DENIALS_KEY)
                else editor.putString(StoreWorkEntitlementCachePolicy.ACTOR_DENIALS_KEY, nextActorDenials.toString())
                require(editor.commit()) { "DEVICE_SECURITY_FAILED" }
                view.put("evidenceState", StoreWorkEntitlementProtocol.evidenceState(next))
              } else if (view.getString("freshness") == "local_operation") {
                // Only a fresh, scoped, authenticated reply from the registered
                // PC can replace old commercial evidence with the owner policy.
                val roleAccess = view.optString("featurePolicy") == StoreWorkEntitlementProtocol.ROLE_FEATURE_POLICY
                if (!roleAccess) require(cached() == null && blocked() == null) { "HQ_STORE_WORK_ENTITLEMENT_STALE" }
                val editor = prefs.edit().putString(StoreWorkEntitlementCachePolicy.LOCAL_OPERATION_KEY,
                  JSONObject().put("scope", scope).put("view", view).toString())
                if (roleAccess) {
                  editor.remove(StoreWorkEntitlementCachePolicy.PROOF_KEY)
                    .remove(StoreWorkEntitlementCachePolicy.STORE_DENIAL_KEY)
                    .remove(StoreWorkEntitlementCachePolicy.DEVICE_LEASE_DENIAL_KEY)
                  val actorSaved = prefs.getString(StoreWorkEntitlementCachePolicy.ACTOR_DENIALS_KEY, null)?.let(::JSONObject)
                  val remaining = StoreWorkEntitlementCachePolicy.removeActorDenial(actorSaved, actorScope())
                  if (remaining == null) editor.remove(StoreWorkEntitlementCachePolicy.ACTOR_DENIALS_KEY)
                  else editor.putString(StoreWorkEntitlementCachePolicy.ACTOR_DENIALS_KEY, remaining.toString())
                }
                require(editor.commit()) { "DEVICE_SECURITY_FAILED" }
              } else require(cached() == null && cachedLocalOperation() == null) { "HQ_STORE_WORK_ENTITLEMENT_STALE" }
              invoke.resolve(JSObject.fromJSONObject(response))
            }
          } catch (error: Exception) {
            val code = error.message ?: error.javaClass.simpleName
            val confirmed = denialCode(error)
            if (code == "HQ_STORE_DEVICE_LIMIT_EXCEEDED") synchronized(authStateLock) {
              current()
              cached()?.let { rememberDeviceLeaseDenial(it, code) }
            }
            if (confirmed != null) synchronized(authStateLock) {
              current()
              rememberDenial(confirmed)
            }
            if (!isOfflineDirectoryFallbackAllowed(error) && code != "HQ_STORE_PAID_CONFIRMATION_PENDING") throw error
            synchronized(authStateLock) {
              current(); blocked()?.let { throw IllegalStateException(it.getString("code")) }
              val proof = cached()
              if (proof != null) deviceLeaseBlocked(proof)?.let { throw IllegalStateException(it.getString("code")) }
              val view = StoreWorkEntitlementCachePolicy.fallbackView(proof, code) { cachedLocalOperation() }
              invoke.resolve(JSObject.fromJSONObject(envelope(view)))
            }
            return@runNetworkCommand
          }
        } catch (error: Exception) { reject(invoke, "HQ_CONNECTION_FAILED", error) }
      }
    } catch (error: Exception) { reject(invoke, "HQ_CONNECTION_FAILED", error) }
  }


  @Command
  fun storeWorkEntitlementStatus(invoke: Invoke) {
    if (BuildConfig.BC_LOCAL_ONLY) return invoke.reject("PLATFORM_NOT_SUPPORTED", "PLATFORM_NOT_SUPPORTED")
    try {
      val raw = invoke.getArgs(); val input = raw.optJSONObject("input") ?: raw
      val expected = input.getJSONObject("expected")
      fun current() {
        BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
        val role = localAuthorization?.role ?: prefs.getString("actorRole", null)
        require(role in setOf("director", "therapist")) { "HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN" }
      }
      current()
      synchronized(authStateLock) {
        current()
        val profile = currentProfile()
        val scope = StoreWorkEntitlementCachePolicy.baseScope(profile, prefs.getString("authorityInstanceId", null))
        fun actorScope(): JSONObject = StoreWorkEntitlementCachePolicy.actorScope(
          scope,
          requestActorId(),
          localAuthorization?.role ?: prefs.getString("actorRole", null),
          localAuthorization?.authVersion,
        )
        fun cached(): JSONObject? {
          val saved = prefs.getString(StoreWorkEntitlementCachePolicy.PROOF_KEY, null)?.let(::JSONObject) ?: return null
          if (!StoreWorkEntitlementCachePolicy.sameScope(saved, scope)) return null
          return StoreWorkEntitlementProtocol.proof(saved.getJSONObject("proof"))
        }
        fun cachedLocalOperation(): JSONObject? {
          val saved = prefs.getString(StoreWorkEntitlementCachePolicy.LOCAL_OPERATION_KEY, null)?.let(::JSONObject) ?: return null
          if (!StoreWorkEntitlementCachePolicy.sameScope(saved, scope)) return null
          return StoreWorkEntitlementCachePolicy.localOperationView()
        }
        fun blocked(): JSONObject? {
          val actorSaved = prefs.getString(StoreWorkEntitlementCachePolicy.ACTOR_DENIALS_KEY, null)?.let(::JSONObject)
          StoreWorkEntitlementCachePolicy.matchingActorDenial(actorSaved, actorScope())?.let { return it }
          val storeSaved = prefs.getString(StoreWorkEntitlementCachePolicy.STORE_DENIAL_KEY, null)?.let(::JSONObject)
          return storeSaved?.takeIf { StoreWorkEntitlementCachePolicy.sameScope(it, scope) }
        }
        blocked()?.let { throw IllegalStateException(it.getString("code")) }
        val proof = cached()
        val view = if (proof != null) {
          val evidence = StoreWorkEntitlementProtocol.evidenceState(proof)
          JSONObject().put("freshness", if (evidence == "current") "current" else "last_confirmed").put("evidenceState", evidence).put("proof", proof)
        } else cachedLocalOperation() ?: JSONObject().put("freshness", "unavailable").put("evidenceState", "unavailable").put("proof", JSONObject.NULL)
        val response = JSONObject().put("ok", true).put("contractVersion", 1).put("realmId", profile.realmId)
          .put("storeId", profile.storeId).put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("data", view)
        invoke.resolve(JSObject.fromJSONObject(response))
      }
    } catch (error: Exception) { reject(invoke, "HQ_CONNECTION_FAILED", error) }
  }

  @Command
  fun storeDeviceUsageStatus(invoke: Invoke) {
    if (BuildConfig.BC_LOCAL_ONLY) return invoke.reject("PLATFORM_NOT_SUPPORTED", "PLATFORM_NOT_SUPPORTED")
    try {
      val raw = invoke.getArgs(); val input = raw.optJSONObject("input") ?: raw
      val expected = input.getJSONObject("expected")
      fun current() {
        BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
        val role = localAuthorization?.role ?: prefs.getString("actorRole", null)
        require(role == "director") { "HQ_STORE_TRIAL_DIRECTOR_REQUIRED" }
      }
      current()
      runNetworkCommand(invoke, "HQ_CONNECTION_FAILED") {
        try {
          current()
          val profile = currentProfile(); val grant = activeRequestGrant(); val actorId = requestActorId()
          val fence = captureAuthBoundNetworkFence(profile, actorId, grant.getString("authGrantId"), expected.getLong("generation"))
          val body = JSONObject().put("contractVersion", 1).put("realmId", profile.realmId).put("storeId", profile.storeId).put("deviceId", profile.deviceId)
            .put("requestActorId", actorId).put("requestAuthGrantId", grant.getString("authGrantId"))
            .put("syntheticDataOnly", true).put("realCustomerDataAllowed", false)
          val response = signedPost(currentOffer(), StoreWorkEntitlementProtocol.DEVICE_USAGE_STATUS_PATH, body, fence).also { requireAuthBoundNetworkFence(fence) }
          synchronized(authStateLock) {
            requireAuthBoundNetworkFence(fence); current()
            require(response.optBoolean("ok") && response.optInt("contractVersion") == 1 && response.optString("realmId") == profile.realmId
              && response.optString("storeId") == profile.storeId && response.opt("syntheticDataOnly") == true && response.opt("realCustomerDataAllowed") == false) { "HQ_STORE_DEVICE_USAGE_INVALID_RESPONSE" }
            val data = response.optJSONObject("data") ?: throw IllegalStateException("HQ_STORE_DEVICE_USAGE_INVALID_RESPONSE")
            val policy = data.optJSONObject("policy") ?: throw IllegalStateException("HQ_STORE_DEVICE_USAGE_INVALID_RESPONSE")
            require(policy.has("proofIssuedAt")) { "HQ_STORE_DEVICE_USAGE_INVALID_RESPONSE" }
            if (!policy.isNull("proofIssuedAt")) runCatching { Instant.parse(policy.getString("proofIssuedAt")) }
              .getOrElse { throw IllegalStateException("HQ_STORE_DEVICE_USAGE_INVALID_RESPONSE") }
            invoke.resolve(JSObject.fromJSONObject(response))
          }
        } catch (error: Exception) { reject(invoke, "HQ_CONNECTION_FAILED", error) }
      }
    } catch (error: Exception) { reject(invoke, "HQ_CONNECTION_FAILED", error) }
  }


  @Command
  fun storeDeviceLeaseRenew(invoke: Invoke) {
    if (BuildConfig.BC_LOCAL_ONLY) return invoke.reject("PLATFORM_NOT_SUPPORTED", "PLATFORM_NOT_SUPPORTED")
    try {
      currentBenefitBinding()
      runNetworkCommand(invoke, "HQ_CONNECTION_FAILED") {
        var fence: AuthBoundNetworkRequestPolicy.Fence? = null
        var requestLeaseScope: JSONObject? = null
        try {
          val profile = currentProfile(); val grant = activeRequestGrant(); val actorId = requestActorId()
          val scope = StoreWorkEntitlementCachePolicy.baseScope(profile, prefs.getString("authorityInstanceId", null))
          val saved = synchronized(authStateLock) {
            currentBenefitBinding()
            prefs.getString(StoreWorkEntitlementCachePolicy.PROOF_KEY, null)?.let(::JSONObject)?.takeIf { StoreWorkEntitlementCachePolicy.sameScope(it, scope) }
          } ?: throw HubException("HQ_STORE_DEVICE_LIMIT_REQUIRED")
          val proof = StoreWorkEntitlementProtocol.proof(saved.getJSONObject("proof"))
          requestLeaseScope = StoreWorkEntitlementCachePolicy.deviceLeaseScope(scope, proof)
          fence = captureAuthBoundNetworkFence(profile, actorId, grant.getString("authGrantId"))
          val body = JSONObject().put("contractVersion", 1).put("realmId", profile.realmId).put("storeId", profile.storeId).put("deviceId", profile.deviceId)
            .put("requestActorId", actorId).put("requestAuthGrantId", grant.getString("authGrantId"))
            .put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("proof", proof).put("freshness", "last_confirmed")
          val response = signedPost(currentOffer(), StoreWorkEntitlementProtocol.LEASE_RENEW_PATH, body, fence!!).also { requireAuthBoundNetworkFence(fence!!) }
          synchronized(authStateLock) {
            requireAuthBoundNetworkFence(fence!!)
            require(response.optBoolean("ok") && response.optInt("contractVersion") == 1 && response.optString("realmId") == profile.realmId
              && response.optString("storeId") == profile.storeId && response.opt("syntheticDataOnly") == true && response.opt("realCustomerDataAllowed") == false) { "HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE" }
            val currentProof = prefs.getString(StoreWorkEntitlementCachePolicy.PROOF_KEY, null)?.let(::JSONObject)?.takeIf { StoreWorkEntitlementCachePolicy.sameScope(it, scope) }
              ?.getJSONObject("proof")
            if (currentProof != null && PairedHubProtocol.canonicalJson(StoreWorkEntitlementCachePolicy.deviceLeaseScope(scope, currentProof)) == PairedHubProtocol.canonicalJson(requestLeaseScope!!)) {
              require(prefs.edit().remove(StoreWorkEntitlementCachePolicy.DEVICE_LEASE_DENIAL_KEY).commit()) { "DEVICE_SECURITY_FAILED" }
            }
            invoke.resolve(JSObject.fromJSONObject(response))
          }
        } catch (error: Exception) {
          val code = error.message ?: error.javaClass.simpleName
          val capturedFence = fence
          val capturedLeaseScope = requestLeaseScope
          if (code == "HQ_STORE_DEVICE_LIMIT_EXCEEDED" && capturedFence != null && capturedLeaseScope != null) synchronized(authStateLock) {
            requireAuthBoundNetworkFence(capturedFence)
            val profile = currentProfile(); val scope = StoreWorkEntitlementCachePolicy.baseScope(profile, prefs.getString("authorityInstanceId", null))
            val proof = prefs.getString(StoreWorkEntitlementCachePolicy.PROOF_KEY, null)?.let(::JSONObject)?.takeIf { StoreWorkEntitlementCachePolicy.sameScope(it, scope) }
              ?.getJSONObject("proof")
            if (proof != null && PairedHubProtocol.canonicalJson(StoreWorkEntitlementCachePolicy.deviceLeaseScope(scope, proof)) == PairedHubProtocol.canonicalJson(capturedLeaseScope)) require(prefs.edit()
              .putString(StoreWorkEntitlementCachePolicy.DEVICE_LEASE_DENIAL_KEY, StoreWorkEntitlementCachePolicy.deviceLeaseDenialRecord(code, scope, proof).toString())
              .commit()) { "DEVICE_SECURITY_FAILED" }
          }
          throw error
        }
      }
    } catch (error: Exception) { reject(invoke, "HQ_CONNECTION_FAILED", error) }
  }

  @Command
  fun storeDeviceLeaseRelease(invoke: Invoke) {
    if (BuildConfig.BC_LOCAL_ONLY) return invoke.reject("PLATFORM_NOT_SUPPORTED", "PLATFORM_NOT_SUPPORTED")
    try {
      val reason = invoke.getArgs().optString("reason", "release").let { if (it == "idle_lock" || it == "explicit_logout" || it == "session_expired") it else "release" }
      scheduleStoreDeviceLeaseRelease(reason)
      invoke.resolve(JSObject().put("ok", true).put("syntheticDataOnly", true).put("realCustomerDataAllowed", false))
    } catch (error: Exception) { reject(invoke, "HQ_CONNECTION_FAILED", error) }
  }

  private val fieldWorker = Executors.newSingleThreadExecutor { task ->
    Thread(task, "bc-staff-field").apply { isDaemon = true }
  }
  private val fieldActivity get() = activity as? MainActivity ?: throw StaffFieldFailure("FIELD_ACCESS_DENIED")

  // Never clear a terminal handoff or attach its registration to an ordinary staff grant.
  private fun fieldBinding(): StaffFieldBinding = synchronized(authStateLock) {
    val staffApp = if (BuildConfig.BC_LOCAL_ONLY) LocalLanPolicy.fieldPackage(activity.packageName, BuildConfig.DEBUG)
      else activity.packageName == "kr.co.bodyconditioner.charting.demo.debug"
    fieldCheck(!assignedOnly && staffApp &&
      fieldActivity.fieldForeground && !activity.isFinishing && !activity.isDestroyed)
    val manager = activity.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    fieldCheck(!manager.isDeviceLocked && !manager.isKeyguardLocked && hasCompleteIdentityProfile())
    val home = customerHandoff.active()
    if (home) {
      // A terminal may retain the suspended grant that started handoff. Never
      // consume or replace it. Only the bound, idle home permits a field login.
      customerHandoff.policy.requireCustomerHome(customerSignatureBinding())
    } else {
      ensureAuthenticationEntryAllowed(readOnly = true)
      fieldCheck(localAuthorization == null && !hasActiveGrant() && staffPrivateSession == null
        && currentCentralAuthorization(readOnly = true) == null)
    }
    fieldCheck(!prefs.getBoolean("logoutPending",false) && !prefs.getBoolean("lanDirectoryVerificationPending",false)
      && prefs.getString("authorityRecoveryState","none") == "none" && offlineAuthStore.authorityRecoveryState() == null)
    fieldCheck(!liveCaptionMicrophone.active() && !liveCaptionPermission.get() && pendingVoiceStartFence == null &&
      tabletCaptionWait == null && voiceStore.status().optJSONObject("recording")?.optString("state") != "recording","FIELD_BUSY")
    val profile = currentProfile()
    fieldCheck(profile.realmId.startsWith("demo-"))
    StaffFieldBinding(profile.realmId, profile.storeId, profile.deviceId, profile.spkiSha256,
      requirePref("authorityInstanceId"), prefs.getLong("authGeneration",0), home)
  }

  private fun fieldPost(body: JSONObject, owner: StaffFieldGate.Attempt, check: () -> Unit): JSONObject {
    val path = "/staff/v1/field"
    try {
      check()
      // Existing Wi-Fi only. No lease, discovery, retry, VPN, remote relay or offline queue.
      val network = currentLanWifiNetworkOrNull() ?: throw StaffFieldFailure("FIELD_STORE_UNAVAILABLE")
      val offer = currentOffer()
      val (envelope, signed) = signHubRequest(currentProfile(),path,body)
      check()
      return postJsonWithPeerCertificate(offer,path,envelope,signed,HubTrust.StoredCertificate,
        wifiNetwork = network,centralAssertCurrent = check,fieldOwner = owner).body
    } catch (e: StaffFieldFailure) { throw e }
    catch (e: HubException) {
      throw StaffFieldFailure(fieldHttpError(e.httpStatus,e.codeName))
    } catch (_: Exception) { throw StaffFieldFailure("FIELD_STORE_UNAVAILABLE") }
  }

  private val personalVault by lazy { PersonalChartVault(activity.applicationContext) }

  private fun memberBinding(): StaffFieldBinding? = synchronized(authStateLock) {
    fieldCheck(!assignedOnly && activity.packageName == "kr.co.bodyconditioner.charting.demo.debug" &&
      fieldActivity.fieldForeground && !activity.isFinishing && !activity.isDestroyed && !customerHandoff.active())
    val manager = activity.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
    fieldCheck(!manager.isDeviceLocked && !manager.isKeyguardLocked &&
      listOf("logoutPending","unpairConfirmationPending","networkCleanupPending","localAuthorizationRevoked",
        "lanDirectoryVerificationPending").none { prefs.getBoolean(it,false) })
    if (hasCompleteIdentityProfile()) return@synchronized fieldBinding().also { fieldCheck(!it.customerHome) }
    // A broken registration is not an unpaired installation.
    fieldCheck(listOf("deviceId","realmId","spkiSha256","certDerBase64","storeId","endpoint")
      .none { !prefs.getString(it,null).isNullOrBlank() })
    fieldCheck(nearbyPairingSession == null && pendingStoreNetworkPairing == null &&
      localAuthorization == null && staffPrivateSession == null &&
      prefs.getString("authorityRecoveryState","none") == "none" && !liveCaptionMicrophone.active())
    null
  }

  private fun checkMember(slot: MemberWorkspaceGate.Attempt) {
    val gate = fieldActivity.memberWorkspace
    gate.check(slot)
    fieldCheck(slot.generation == prefs.getLong("authGeneration",0L) && memberBinding() == slot.paired,
      "MEMBER_AUTH_REQUIRED")
    gate.check(slot)
  }

  private fun memberClient(slot: MemberWorkspaceGate.Attempt): MobileWorkspaceLogin {
    checkMember(slot)
    val key = if (slot.paired != null) existingSigningKeyPairForRecovery()
      else ensureSigningKeyPair("bc_personal_workspace_signing_v1")
    val device = slot.paired?.device ?: ("personal-" + MobileAccountLoginProtocol.keyHash(key.public.encoded))
    return MobileWorkspaceLogin(MobileWorkspaceAuthority.ENDPOINT, MobileWorkspaceAuthority.ORGANIZATION,
      MobileWorkspaceAuthority.AUDIENCE, MobileWorkspaceAuthority.ISSUER, device, publicKeyPem(key),
      sign = { text -> MobileAccountLoginProtocol.rawP256Signature(
        PairedHubProtocol.base64UrlDecode(signBase64Url(text,key.private))) },
      openBrowser = { url ->
        checkMember(slot)
        // The URL has already passed the exact issuer and callback checks in the native client.
        fieldActivity.runOnUiThread {
          try {
            checkMember(slot)
            activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
          } catch (_: Exception) {
            fieldActivity.memberWorkspace.release(owner=slot)?.client?.invalidate()
          }
        }
      })
  }

  private fun workspaceError(e: Exception): String = when (e) {
    is StaffFieldFailure -> e.code
    is PersonalChartVault.Failure -> e.code
    else -> when (e.message) {
      "HQ_MOBILE_ACCOUNT_PROOF_EXPIRED","AUTH_SESSION_SUPERSEDED" -> "MEMBER_AUTH_REQUIRED"
      "HQ_MOBILE_ACCOUNT_BUSY" -> "FIELD_BUSY"
      "HQ_SOCIAL_LOGIN_BROWSER_INVALID" -> "MEMBER_BROWSER_ERROR"
      "HQ_MOBILE_ACCOUNT_PROOF_INVALID","HQ_MOBILE_ACCOUNT_INPUT_INVALID" -> "MEMBER_PROOF_INVALID"
      "HQ_EMAIL_STAFF_LINK_REQUIRED" -> "FIELD_MEMBER_MISMATCH"
      else -> "MEMBER_NOT_AVAILABLE"
    }
  }

  @Command
  fun mobileWorkspace(invoke: Invoke) {
    if (BuildConfig.BC_LOCAL_ONLY) return invoke.reject("MEMBER_NOT_AVAILABLE", "MEMBER_NOT_AVAILABLE")
    val gate = fieldActivity.memberWorkspace
    fun fail(e: Exception) { val reason = workspaceError(e); invoke.reject(reason,reason) }
    try {
      val input = invoke.getArgs()
      val action = input.fieldText("action")
      val id = input.fieldText("sessionId")
      fieldCheck(id.matches(Regex("(?i)[a-f0-9]{8}(-[a-f0-9]{4})-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")) &&
        input.length() == if (action == "vault") 3 else 2)
      if (action == "close" || action == "cancel") {
        val former = gate.release(id)
        former?.fieldId?.let { runCatching { fieldActivity.staffFieldGate.close(it) } }
        if (former != null && action == "cancel" && former.proof == null)
          accountLoginExecutor.execute { runCatching { former.client?.cancel() } }
        else former?.client?.invalidate()
        invoke.resolve(JSObject().put("ok",true))
        return
      }
      fieldCheck(action in setOf("begin","status","inspect","vault"))
      val slot = if (action == "begin") {
        fieldCheck(!fieldActivity.staffFieldGate.occupied(), "FIELD_BUSY")
        gate.start(id,memberBinding(),prefs.getLong("authGeneration",0L))
      } else gate.get(id)
      fieldActivity.runOnUiThread {
        if (gate.occupied()) activity.window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
      }
      accountLoginExecutor.execute {
        try {
          checkMember(slot)
          val result = when(action) {
            "begin" -> {
              val login = memberClient(slot)
              slot.client = login
              checkMember(slot)
              login.begin()
            }
            "status" -> {
              val login = slot.client ?: throw StaffFieldFailure("MEMBER_AUTH_REQUIRED")
              val state = if (slot.proof == null) login.status().getString("state") else "verified"
              if (state == "ready" || state == "email-required") {
                val proof = login.workspace()
                checkMember(slot)
                gate.admit(slot,proof)
              }
              val proof = slot.proof
              if (proof == null) JSONObject().put("state",state) else {
                val remote = proof.mode == "store" && slot.paired != null &&
                  MobileWorkspaceAuthority.approved(proof,directAccountApprovals()) != null &&
                  staffPrivateRoute(currentProfile()) != null
                JSONObject().put("state",proof.mode).put("paired",slot.paired != null)
                  .put("remote",remote).put("expiresAt",slot.expiresAt())
              }
            }
            "inspect" -> JSONObject().put("state",slot.verified().mode).put("expiresAt",slot.expiresAt())
            else -> {
              val proof = slot.verified()
              fieldCheck(proof.mode == "personal" && slot.fieldId == null)
              personalVault.exchange(proof.ownerKey,false,input.getJSONObject("request")) { checkMember(slot) }
            }
          }
          // Starting the validated browser can already have paused the activity.
          if (action == "begin") gate.check(slot) else checkMember(slot)
          invoke.resolve(JSObject.fromJSONObject(result.put("ok",true).put("sessionId",slot.sid)))
        } catch (e: Exception) {
          if (e !is PersonalChartVault.Failure && !(action == "status" && e.message == "HQ_MOBILE_ACCOUNT_UNAVAILABLE")) {
            gate.release(owner=slot)?.client?.invalidate()
          }
          fail(e)
        }
      }
    } catch (e: Exception) { fail(e) }
  }

  private fun memberField(slot: MemberWorkspaceGate.Attempt, owner: StaffFieldGate.Attempt,
    check: () -> Unit): StaffFieldMember {
    val proof = slot.verified()
    fieldCheck(proof.mode == "store" && slot.paired == owner.binding && !owner.binding.customerHome)
    return StaffFieldMember(slot.sid,
      matches = { reply -> MobileWorkspaceAuthority.localMatch(owner.binding,owner.id,proof,reply) },
      openRemote = { employee -> openMemberRemote(slot,owner,employee,check) },
      readArchive = { request -> personalVault.exchange(proof.ownerKey,true,request,check) })
  }

  // This path uses exactly the same approved staff-private route, PC certificate
  // and HQ account proof as ordinary staff access. Only a previously Wi-Fi-prepared
  // employee can resume it. Neither the PIN nor the temporary grant reaches JS.
  private class FieldPrivateContext(val author: LocalOfflineAuthorization,
    val owner: StaffFieldGate.Attempt, val current: () -> Unit)

  private fun openMemberRemote(slot: MemberWorkspaceGate.Attempt, owner: StaffFieldGate.Attempt,
    employee: JSONObject, check: () -> Unit): (JSONObject) -> JSONObject {
    check()
    val profile = currentProfile()
    val route = staffPrivateRoute(profile) ?: throw StaffFieldFailure("FIELD_REMOTE_UNAVAILABLE")
    val approved = MobileWorkspaceAuthority.approved(slot.verified(),directAccountApprovals())
      ?: throw StaffFieldFailure("FIELD_MEMBER_MISMATCH")
    val mapping = approved.getJSONObject("mapping")
    fieldCheck(employee.opt("staffId") == mapping.opt("localStaffId") && employee.opt("role") == mapping.opt("role") &&
      employee.getLong("authVersion") == mapping.getLong("localStaffAuthVersion"),"FIELD_MEMBER_MISMATCH")
    val receipt = slot.client?.select(approved) ?: throw StaffFieldFailure("MEMBER_AUTH_REQUIRED")
    check()
    val author = MobileWorkspaceAuthority.localAuthor(profile,approved,receipt,employee,System.currentTimeMillis())
    val context = FieldPrivateContext(author,owner) {
      check()
      val actual = MobileWorkspaceAuthority.approved(slot.verified(),directAccountApprovals())
      fieldCheck(actual?.opt("approvalId") == approved.opt("approvalId"), "FIELD_ACCESS_DENIED")
    }
    val pending = StaffPrivateSession(staffPrivateScope(profile),route,author.id,owner.binding.generation,JSONObject())
    fun send(session: StaffPrivateSession, path: String, body: JSONObject): JSONObject {
      try {
        return postStaffPrivate(session,path,body,field = context)
      } catch (e: StaffFieldFailure) { throw e }
      catch (e: HubException) {
        throw StaffFieldFailure(when(e.codeName) {
          "STAFF_PRIVATE_NOT_APPROVED","STAFF_PRIVATE_SIGN_IN_REQUIRED" -> "FIELD_ACCESS_DENIED"
          "DEVICE_REVOKED","ASSIGNED_CHART_DENIED" -> e.codeName
          "ASSIGNED_IMPORT_CONFLICT" -> "FIELD_TARGET_CHANGED"
          "INVALID_ASSIGNED_REQUEST" -> "FIELD_HUB_UPDATE_REQUIRED"
          "RESPONSE_TOO_LARGE","ASSIGNED_IMPORT_TOO_LARGE","REQUEST_TOO_LARGE" -> "ASSIGNED_TOO_LARGE"
          "INVALID_ASSIGNED_DRAWING" -> "FIELD_DRAWING_INVALID"
          "ASSIGNED_IMPORT_UNCONFIRMED" -> "FIELD_IMPORT_UNCONFIRMED"
          else -> "FIELD_REMOTE_UNAVAILABLE"
        })
      } catch (_: Exception) { throw StaffFieldFailure("FIELD_REMOTE_UNAVAILABLE") }
    }
    val resume = PairedHubProtocol.buildLocalResumeBody(profile,author).put("accountProof",author.accountProof)
    val grant = PairedHubProtocol.validateLocalResumeResponse(
      send(pending,StaffPrivateConnectionPolicy.RESUME,resume), profile,author)
    val session = pending.copy(grant = JSONObject().put("authGrantId",grant.authGrantId).put("expiresAt",grant.expiresAt))
    return { request ->
      context.current()
      fieldCheck(!PairedHubProtocol.isGrantExpired(grant.expiresAt), "FIELD_REMOTE_UNAVAILABLE")
      fieldCheck(request.opt("scope") in setOf("assigned-charts-v1","assigned-preview-v1","assigned-import-v1"))
      val body = JSONObject().put("contractVersion",1).put("realmId",profile.realmId).put("storeId",profile.storeId)
        .put("deviceId",profile.deviceId).put("requestActorId",author.staffId).put("requestAuthGrantId",grant.authGrantId)
        .put("syntheticDataOnly",true).put("realCustomerDataAllowed",false).put("request",request)
      send(session,"/charts/v1/live",body)
    }
  }

  @Command
  fun staffField(invoke: Invoke) {
    fun reject(e: Exception) {
      val code = when (e) {
        is StaffFieldFailure -> e.code
        is AssignedChartVault.Failure -> e.code
        is PersonalChartVault.Failure -> e.code
        else -> if (e.message?.startsWith("HQ_") == true) workspaceError(e) else "FIELD_ACCESS_DENIED"
      }
      invoke.reject(code,code)
    }
    try {
      val input = invoke.getArgs()
      val action = input.fieldText("action")
      if (BuildConfig.BC_LOCAL_ONLY) fieldCheck(!input.has("workspaceId") && action != "archive", "FIELD_ACCESS_DENIED")
      val sid = input.fieldText("sessionId")
      fieldCheck(sid.matches(Regex("(?i)[a-f0-9]{8}(-[a-f0-9]{4})-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")))
      val gate = fieldActivity.staffFieldGate
      if (action == "close") {
        fieldCheck(input.length() == 2)
        gate.close(sid)
        invoke.resolve(JSObject().put("ok",true))
        return
      }
      fieldCheck(action in setOf("open","inspect","vault","exchange","archive","transfer") && input.length() == when(action) {
        "open" -> if (input.has("workspaceId")) 6 else 5
        "inspect" -> 2
        else -> 3
      })
      val work = fieldActivity.memberWorkspace
      val owner = gate.acquire(sid,fieldBinding(),action == "open")
      if (action == "open") {
        try {
          if (input.has("workspaceId")) {
            val slot = work.attach(input.fieldText("workspaceId"),sid,owner.binding)
            owner.member = slot
            owner.detach = { work.detach(slot,sid) }
          } else fieldCheck(!work.occupied(),"FIELD_BUSY")
        } catch (e: Exception) { gate.close(owner=owner); throw e }
      }
      fieldActivity.runOnUiThread {
        if (gate.occupied()) activity.window.addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE)
      }
      fieldWorker.execute {
        try {
          val check: () -> Unit = {
            gate.check(owner)
            fieldCheck(fieldBinding() == owner.binding)
            owner.member?.let { work.check(it); fieldCheck(it.fieldId == sid) }
          }
          check()
          val result = if (action == "open") {
            val session = StaffFieldSession(sid,owner.binding,assignedVaultStore,
              { StaffFieldClock(System.currentTimeMillis(),SystemClock.elapsedRealtime(),
                Settings.Global.getInt(activity.contentResolver,Settings.Global.BOOT_COUNT,-1)) },
              if (Build.VERSION.SDK_INT >= 26) "PBKDF2WithHmacSHA256" else "PBKDF2WithHmacSHA1",
              check) { body -> fieldPost(body,owner,check) }
            val response = session.open(input,owner.member?.let { memberField(it,owner,check) })
            check()
            owner.session = session
            response
          } else {
            val session = owner.session ?: throw StaffFieldFailure("FIELD_ACCESS_DENIED")
            when(action) {
              "inspect" -> session.inspect()
              "exchange" -> session.exchange(input.getJSONObject("request"))
              "archive" -> session.archive(input.getJSONObject("request"))
              "transfer" -> session.transfer(input.getJSONObject("request"))
              else -> session.document(input.getJSONObject("request"))
            }
          }
          check()
          owner.session?.current() ?: throw StaffFieldFailure("FIELD_ACCESS_DENIED")
          invoke.resolve(JSObject.fromJSONObject(result))
        } catch (e: Exception) {
          if (action == "open" || e !is AssignedChartVault.Failure && e !is PersonalChartVault.Failure &&
            (e as? StaffFieldFailure)?.code !in setOf("FIELD_STORE_UNAVAILABLE","FIELD_BUSY","ASSIGNED_TOO_LARGE",
              "FIELD_HUB_UPDATE_REQUIRED","FIELD_REMOTE_UNAVAILABLE","FIELD_SOURCE_CHANGED","FIELD_TARGET_CHANGED",
              "FIELD_TARGET_BOUND","FIELD_IMPORT_UNCONFIRMED","FIELD_EMPTY_CHART","FIELD_DRAWING_INVALID")) gate.close(owner = owner)
          reject(e)
        }
      }
    } catch (e: Exception) { reject(e) }
  }


  private val assignedVaultStore by lazy { AssignedChartVault(activity.applicationContext) }

  // Auth state is held by the caller. No network, grant refresh, roster query
  // or generic sync queue is permitted on this storage path.
  private fun assignedVaultSession(): AssignedChartVault.Session {
    try {
      check(assignedOnly && offlineAuthStore.authorityRecoveryState() == null &&
        prefs.getString("authorityRecoveryState", "none") == "none")
      ensureAuthenticationEntryAllowed(readOnly = true)
      check(!activity.isFinishing && !activity.isDestroyed)
      val manager = activity.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
      check(!manager.isDeviceLocked && !manager.isKeyguardLocked)
      check(!prefs.getBoolean("lanDirectoryVerificationPending", false))
      val privacy = shopPresence.status()
      check(!privacy.getBoolean("protected") && privacy.getString("mode") in setOf("local", "store"))
      val profile = currentProfile()
      val local = localAuthorization
      check(profile.realmId.startsWith("demo-"))
      fun onlineExpiry(): Long {
        check(hasActiveGrant())
        val grant = decryptGrant()
        check(grant.getString("authGrantId").isNotBlank())
        check(grant.getString("expiresAt") == requirePref("grantExpiresAt"))
        return Instant.parse(grant.getString("expiresAt")).toEpochMilli()
      }
      val expiry = if (local != null) {
        val online = hasActiveGrant()
        if (online) {
          check(requirePref("actorId") == local.staffId && requirePref("actorRole") == local.role &&
            requirePref("attributionAuthGrantId") == local.id)
        }
        check(local.realmId == profile.realmId && local.storeId == profile.storeId && local.deviceId == profile.deviceId)
        check(offlineAuthStore.currentBenefitAuthorityVerified(local, profile))
        if (local.centralSessionExpiresAt != null) {
          check(currentCentralAuthorization(readOnly = true)?.id == local.id)
          local.centralSessionExpiresAt
        } else {
          // An expired online request is not a fresh offline PIN login.
          // hubLocalAuthenticate clears the entire online grant before assigning local.
          check(!prefs.getBoolean("centralSessionActive", false))
          if (online || prefs.contains("actorId") || prefs.contains("encryptedGrant") ||
            prefs.contains("grantExpiresAt") || prefs.contains("grantIv")) onlineExpiry() else null
        }
      } else {
        check(!prefs.getBoolean("centralSessionActive", false))
        onlineExpiry()
      }
      return AssignedChartVault.Session(profile.realmId, profile.storeId, local?.staffId ?: requirePref("actorId"),
        profile.deviceId, profile.spkiSha256, requirePref("authorityInstanceId"), local?.role ?: requirePref("actorRole"),
        local?.id ?: requirePref("attributionAuthGrantId"), prefs.getLong("authGeneration", 0), expiry)
    } catch (_: Exception) { throw AssignedChartVault.Failure(AssignedChartVault.DENIED) }
  }

  @Command
  fun assignedVault(invoke: Invoke) {
    if (!assignedOnly) return invoke.reject(AssignedChartVault.DENIED, AssignedChartVault.DENIED)
    fun rejectVault(error: Exception) {
      val code = (error as? AssignedChartVault.Failure)?.code ?: AssignedChartVault.UNAVAILABLE
      invoke.reject(code, code)
    }
    try {
      val raw = invoke.getArgs()
      val input = raw.optJSONObject("input") ?: raw
      val generation = prefs.getLong("authGeneration", 0)
      localAuthExecutor.execute {
        try {
          synchronized(authStateLock) {
            val session = assignedVaultSession()
            if (session.generation != generation) throw AssignedChartVault.Failure(AssignedChartVault.DENIED)
            val result = assignedVaultStore.exchange(input, session) {
              if (assignedVaultSession() != session) throw AssignedChartVault.Failure(AssignedChartVault.DENIED)
            }
            invoke.resolve(JSObject.fromJSONObject(result))
          }
        } catch (error: Exception) { rejectVault(error) }
      }
    } catch (error: Exception) { rejectVault(error) }
  }

  @Command
  fun chartLiveExchange(invoke: Invoke) {
    try {
      val raw = invoke.getArgs(); val input = raw.optJSONObject("input") ?: raw
      require(input.keys().asSequence().toSet() == setOf("expected", "request") && input.toString().toByteArray(Charsets.UTF_8).size <= 256 * 1024) { "INVALID_CHART_LIVE_REQUEST" }
      val expected = input.getJSONObject("expected"); val request = input.getJSONObject("request")
      require(AssignedChartVault.allowsChartScope(assignedOnly, request.opt("scope"))) { "INVALID_CHART_LIVE_REQUEST" }
      fun requireCurrentChartBinding() = synchronized(authStateLock) {
        BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
        if (assignedOnly) {
          val session = assignedVaultSession()
          // An already verified staff-private connection has its own short-lived
          // grant. A local PIN alone must never initiate an online resumption.
          val privateActive = localAuthorization?.accountProof != null &&
            staffPrivateStatus().optBoolean("connected") && currentStaffPrivateSession()?.authorizationId == session.grant
          check(privateActive || (hasActiveGrant() && session.staffId == requirePref("actorId") &&
            session.role == requirePref("actorRole") && session.grant == requirePref("attributionAuthGrantId"))) { "AUTH_REQUIRED" }
          session.requireCurrent(System.currentTimeMillis())
        }
      }
      requireCurrentChartBinding()
      // Existing pinned store-LAN transport; never enroll a network or queue a
      // preview as a saved chart. The ordinary durable save queue is separate.
      runNetworkCommand(invoke, "CHART_LIVE_EXCHANGE_FAILED") {
        requireCurrentChartBinding()
        val profile = currentProfile(); val grant = activeRequestGrant(); val actorId = requestActorId()
        val fence = captureAuthBoundNetworkFence(profile, actorId, grant.getString("authGrantId"), expected.getLong("generation"))
        val body = JSONObject().put("contractVersion", 1).put("realmId", profile.realmId).put("storeId", profile.storeId).put("deviceId", profile.deviceId)
          .put("requestActorId", actorId).put("requestAuthGrantId", grant.getString("authGrantId"))
          .put("syntheticDataOnly", true).put("realCustomerDataAllowed", false).put("request", request)
        val response = try {
          signedPost(currentOffer(), "/charts/v1/live", body, fence)
        } catch (error: HubException) {
          if (assignedOnly && error.codeName == "ASSIGNED_CHART_DENIED") {
            synchronized(authStateLock) {
              requireAuthBoundNetworkFence(fence)
              requireCurrentChartBinding()
            }
          }
          throw error
        }
        synchronized(authStateLock) {
          requireAuthBoundNetworkFence(fence); requireCurrentChartBinding()
          require(response.optBoolean("ok") && response.optInt("version") == 1 && response.optString("realmId") == profile.realmId
            && response.optString("storeId") == profile.storeId && response.optString("customerId") == request.getString("customerId")
            && response.optString("sessionId") == request.getString("sessionId") && response.optLong("sequence") == request.getLong("sequence")) { "INVALID_CHART_LIVE_RESPONSE" }
          invoke.resolve(JSObject.fromJSONObject(response))
        }
      }
    } catch (error: Exception) { reject(invoke, "CHART_LIVE_EXCHANGE_FAILED", error) }
  }

  @Command
  fun benefitEnqueue(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      val raw = invoke.getArgs(); val input = BenefitNativeProtocol.validateInput(raw.optJSONObject("input") ?: raw)
      synchronized(authStateLock) {
        BenefitNativeProtocol.requireBinding(input.getJSONObject("expected"), currentBenefitBinding())
        invoke.resolve(JSObject.fromJSONObject(syncQueueCoordinator.enqueueBenefit(input)))
      }
    } catch (error: Exception) { reject(invoke, "BENEFIT_EXCHANGE_FAILED", error) }
  }

  @Command
  fun benefitQueue(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      val raw = invoke.getArgs(); val input = raw.optJSONObject("input") ?: raw
      synchronized(authStateLock) {
        BenefitNativeProtocol.requireBinding(input.getJSONObject("expected"), currentBenefitBinding())
        invoke.resolve(JSObject.fromJSONObject(syncQueueCoordinator.benefitQueue(currentQueueScope(), input.getString("action"), input.optJSONObject("ack"))))
      }
    } catch (error: Exception) { reject(invoke, "BENEFIT_EXCHANGE_FAILED", error) }
  }

  @Command
  fun appointmentWidget(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      val raw = invoke.getArgs(); val input = raw.optJSONObject("input") ?: raw
      synchronized(authStateLock) {
        BenefitNativeProtocol.requireBinding(input.getJSONObject("expected"), currentBenefitBinding())
        when (input.getString("action")) {
          "publish" -> { AppointmentWidgetProvider.publish(activity, input); invoke.resolve(JSObject().put("published", true)) }
          "consumeNavigation" -> invoke.resolve(JSObject.fromJSONObject(AppointmentWidgetProvider.consumeNavigation()))
          else -> throw HubException("INVALID_REQUEST")
        }
      }
    } catch (error: Exception) { reject(invoke, "INVALID_REQUEST", error) }
  }

  @Command
  fun syncQueueStatus(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      ensureAuthenticationEntryAllowed()
      invoke.resolve(JSObject.fromJSONObject(syncQueueCoordinator.status(currentQueueScope())))
    } catch (error: Exception) {
      reject(invoke, "SYNC_QUEUE_FAILED", error)
    }
  }

  @Command
  fun syncQueueResults(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      ensureAuthenticationEntryAllowed()
      invoke.resolve(JSObject.fromJSONObject(syncQueueCoordinator.results(currentQueueScope())))
    } catch (error: Exception) {
      reject(invoke, "SYNC_QUEUE_FAILED", error)
    }
  }

  @Command
  fun syncQueueAcknowledge(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      ensureAuthenticationEntryAllowed()
      val rawArgs = invoke.getArgs()
      val args = rawArgs.optJSONObject("input") ?: rawArgs
      val receiptIds = args.optJSONArray("receiptIds") ?: JSONArray()
      invoke.resolve(JSObject.fromJSONObject(syncQueueCoordinator.acknowledge(receiptIds)))
    } catch (error: Exception) {
      reject(invoke, "SYNC_QUEUE_FAILED", error)
    }
  }

  @Command
  fun syncQueueRetry(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      ensureAuthenticationEntryAllowed()
      if (localAuthorization == null && !hasActiveGrant()) throw HubException("AUTH_REQUIRED")
      val rawArgs = invoke.getArgs()
      val args = rawArgs.optJSONObject("input") ?: rawArgs
      val allowStoreNetworkSwitch = args.optBoolean("allowStoreNetworkSwitch", false)
      invoke.resolve(JSObject.fromJSONObject(syncQueueCoordinator.retry(allowStoreNetworkSwitch)))
    } catch (error: Exception) {
      reject(invoke, "SYNC_QUEUE_FAILED", error)
    }
  }

  @Command
  fun syncPush(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      val rawArgs = invoke.getArgs()
      val args = rawArgs.optJSONObject("input") ?: rawArgs
      val operations = args.optJSONArray("operations") ?: JSONArray()
      val lastPulledServerSeq = args.optLong("lastPulledServerSeq", 0)
      val syncRequestId = if (args.has("syncRequestId")) {
        if (args.isNull("syncRequestId")) throw IllegalArgumentException("INVALID_REQUEST")
        args.getString("syncRequestId")
      } else null
      runNetworkCommand(invoke, "SYNC_PUSH_FAILED", continueSavedSync = operations.length() > 0) {
        val initialAuthGeneration = synchronized(authStateLock) {
          ensureAuthenticationEntryAllowed()
          prefs.getLong("authGeneration", 0)
        }
        val offer = currentOffer()
        val profile = currentProfile()
        val grant = activeRequestGrant()
        val actorId = requestActorId()
        val sendFence = captureAuthBoundNetworkFence(
          profile = profile,
          actorId = actorId,
          authGrantId = grant.getString("authGrantId"),
          expectedGeneration = initialAuthGeneration,
        )
        val body = PairedHubProtocol.buildSyncPushBody(
          profile,
          actorId,
          grant.getString("authGrantId"),
          lastPulledServerSeq,
          operations,
          syncRequestId,
        )
        val response = signedPost(offer, "/sync/v1/push", body, sendFence)
        invoke.resolve(JSObject.fromJSONObject(response))
      }
    } catch (error: Exception) {
      reject(invoke, "SYNC_PUSH_FAILED", error)
    }
  }

  @Command
  fun syncPull(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      val rawArgs = invoke.getArgs()
      val args = rawArgs.optJSONObject("input") ?: rawArgs
      val cursor = args.optJSONObject("cursor")
      val limit = args.optInt("limit", 200)
      val allowStoreNetworkSwitch = args.optBoolean("allowStoreNetworkSwitch", false)
      val appResults = PairedCustomerQueueCleanup.appReports(args.optJSONArray("customerDeviceResults") ?: JSONArray())
      val customerUseAcks = args.optJSONArray("customerUseControlAcks") ?: JSONArray()
      require(customerUseAcks.length() <= 100) { "INVALID_REQUEST" }
      val syncRequestProgress = if (args.has("syncRequestProgress")) {
        args.optJSONObject("syncRequestProgress") ?: throw IllegalArgumentException("INVALID_REQUEST")
      } else null
      runNetworkCommand(
        invoke,
        "SYNC_PULL_FAILED",
        allowStoreNetworkSwitch = allowStoreNetworkSwitch,
      ) {
        val initialAuthGeneration = synchronized(authStateLock) {
          ensureAuthenticationEntryAllowed()
          prefs.getLong("authGeneration", 0)
        }
        val offer = currentOffer()
        val profile = currentProfile()
        val grant = activeRequestGrant()
        val actorId = requestActorId()
        val sendFence = captureAuthBoundNetworkFence(
          profile = profile,
          actorId = actorId,
          authGrantId = grant.getString("authGrantId"),
          expectedGeneration = initialAuthGeneration,
        )
        val body = PairedHubProtocol.buildSyncPullBody(
          profile,
          actorId,
          grant.getString("authGrantId"),
          cursor,
          limit,
          syncRequestProgress,
        )
        val scope = PairedSyncQueueStore.QueueScope(profile.realmId, profile.deviceId, profile.storeId)
        val nativeReports = synchronized(authStateLock) {
          requireAuthBoundNetworkFence(sendFence)
          require(currentProfile().spkiSha256 == profile.spkiSha256) { "AUTH_SESSION_SUPERSEDED" }
          val reports = JSONArray(PairedHubProtocol.canonicalJson(appResults))
          val pendingNative = syncQueueCoordinator.customerDeviceReports(scope)
          val sentNative = JSONArray()
          for (index in 0 until minOf(pendingNative.length(), 100 - reports.length())) {
            val report = pendingNative.getJSONObject(index); reports.put(report); sentNative.put(report)
          }
          body.put("customerDeviceResults", reports)
          body.put("customerUseControlAcks", customerUseAcks)
          sentNative
        }
        val response = signedPost(offer, "/sync/v1/pull", body, sendFence)
        synchronized(authStateLock) {
          requireAuthBoundNetworkFence(sendFence)
          require(currentProfile().spkiSha256 == profile.spkiSha256) { "AUTH_SESSION_SUPERSEDED" }
          response.put("customerDeviceNativeReportsPending", syncQueueCoordinator.acceptCustomerDeviceResponse(scope, response, nativeReports))
          notifyPcSyncRequest(response)
        }
        invoke.resolve(JSObject.fromJSONObject(response))
      }
    } catch (error: Exception) {
      reject(invoke, "SYNC_PULL_FAILED", error)
    }
  }

  private fun notifyPcSyncRequest(response: JSONObject) {
    val requestId = response.optJSONArray("syncRequests")?.optJSONObject(0)?.optString("requestId") ?: return
    if (!requestId.matches(Regex("^[A-Za-z0-9._~-]{1,160}$")) || prefs.getString("lastPcSyncNotification", null) == requestId) return
    // Android notifications are optional. Failure here must never fail a sync.
    runCatching {
      val manager = activity.getSystemService(NotificationManager::class.java)
      if (!manager.areNotificationsEnabled()) return
      val channelId = "paired_pc_sync_request"
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        manager.createNotificationChannel(NotificationChannel(channelId, "매장 PC 연결 요청", NotificationManager.IMPORTANCE_DEFAULT))
        if (manager.getNotificationChannel(channelId)?.importance == NotificationManager.IMPORTANCE_NONE) return
      }
      val launch = activity.packageManager.getLaunchIntentForPackage(activity.packageName) ?: return
      launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
      val pending = PendingIntent.getActivity(activity, 921, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      manager.notify(921, NotificationCompat.Builder(activity, channelId)
        .setSmallIcon(android.R.drawable.stat_notify_sync)
        .setContentTitle("매장 PC의 동기화 요청")
        .setContentText("차팅 앱에서 연결과 전송 상태를 확인할 수 있습니다.")
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setContentIntent(pending)
        .setAutoCancel(true)
        .build())
      prefs.edit().putString("lastPcSyncNotification", requestId).apply()
    }
  }

  @Command
  fun workroomPush(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      val rawArgs = invoke.getArgs()
      val args = rawArgs.optJSONObject("input") ?: rawArgs
      val operations = args.optJSONArray("operations") ?: JSONArray()
      if (operations.length() > 100) throw IllegalArgumentException("WORKROOM_INVALID_INPUT")
      runNetworkCommand(invoke, "WORKROOM_PUSH_FAILED", continueSavedSync = operations.length() > 0) {
        val initialAuthGeneration = synchronized(authStateLock) {
          ensureAuthenticationEntryAllowed()
          prefs.getLong("authGeneration", 0)
        }
        val offer = currentOffer()
        val profile = currentProfile()
        val grant = activeRequestGrant()
        val actorId = requestActorId()
        val sendFence = captureAuthBoundNetworkFence(
          profile = profile,
          actorId = actorId,
          authGrantId = grant.getString("authGrantId"),
          expectedGeneration = initialAuthGeneration,
        )
        val body = JSONObject()
          .put("contractVersion", 1)
          .put("realmId", profile.realmId)
          .put("deviceId", profile.deviceId)
          .put("storeId", profile.storeId)
          .put("requestActorId", actorId)
          .put("requestAuthGrantId", grant.getString("authGrantId"))
          .put("operations", operations)
        val response = signedPost(offer, "/workroom/v1/push", body, sendFence)
        invoke.resolve(JSObject.fromJSONObject(response))
      }
    } catch (error: Exception) {
      reject(invoke, "WORKROOM_PUSH_FAILED", error)
    }
  }

  @Command
  fun workroomPull(invoke: Invoke) {
    if (assignedOnly) return invoke.reject("ASSIGNED_SCOPE_REQUIRED", "ASSIGNED_SCOPE_REQUIRED")
    try {
      val rawArgs = invoke.getArgs()
      val args = rawArgs.optJSONObject("input") ?: rawArgs
      val afterServerSeq = args.optLong("afterServerSeq", 0)
      val highWatermarkServerSeq = if (args.has("highWatermarkServerSeq") && !args.isNull("highWatermarkServerSeq")) {
        args.getLong("highWatermarkServerSeq")
      } else null
      val limit = args.optInt("limit", 100)
      if (afterServerSeq < 0 || highWatermarkServerSeq?.let { it < afterServerSeq } == true || limit !in 1..200) {
        throw IllegalArgumentException("WORKROOM_INVALID_INPUT")
      }
      runNetworkCommand(invoke, "WORKROOM_PULL_FAILED") {
        val initialAuthGeneration = synchronized(authStateLock) {
          ensureAuthenticationEntryAllowed()
          prefs.getLong("authGeneration", 0)
        }
        val offer = currentOffer()
        val profile = currentProfile()
        val grant = activeRequestGrant()
        val actorId = requestActorId()
        val sendFence = captureAuthBoundNetworkFence(
          profile = profile,
          actorId = actorId,
          authGrantId = grant.getString("authGrantId"),
          expectedGeneration = initialAuthGeneration,
        )
        val body = JSONObject()
          .put("contractVersion", 1)
          .put("realmId", profile.realmId)
          .put("deviceId", profile.deviceId)
          .put("storeId", profile.storeId)
          .put("requestActorId", actorId)
          .put("requestAuthGrantId", grant.getString("authGrantId"))
          .put("afterServerSeq", afterServerSeq)
          .put("highWatermarkServerSeq", highWatermarkServerSeq ?: JSONObject.NULL)
          .put("limit", limit)
        val response = signedPost(offer, "/workroom/v1/pull", body, sendFence)
        invoke.resolve(JSObject.fromJSONObject(response))
      }
    } catch (error: Exception) {
      reject(invoke, "WORKROOM_PULL_FAILED", error)
    }
  }

  @Command
  fun hubCheckAppUpdate(invoke: Invoke) {
    try {
      val selectedTrial = invoke.getArgs().optJSONObject("selectedTrial")
      if (selectedTrial != null) { runAndroidTrialUpdate(invoke, selectedTrial, "check"); return }
      runNetworkCommand(invoke, "ANDROID_UPDATE_FAILED") {
        val status = fetchAndroidPackageStatus()
        val current = currentPackageInfo()
        val result = JSONObject()
          .put("currentVersionName", current.versionName)
          .put("currentVersionCode", packageInfoVersionCode(current))
          .put("requiresUnknownAppConsent", requiresUnknownAppConsent())
          .put("syntheticDataOnly", true)
          .put("realCustomerDataAllowed", false)
        status.optJSONObject("syncFormats")?.let { result.put("syncFormats", it) }
        if (!status.optBoolean("available", false)) {
          invoke.resolve(JSObject.fromJSONObject(result
            .put("available", false)
            .put("reason", status.optString("reason", "not_available"))))
          return@runNetworkCommand
        }
        try {
          val metadata = androidPackageMetadataFromStatus(status)
          result.put("available", verifyAndroidPackageMetadata(metadata, current)).put("metadata", metadata)
        } catch (error: IllegalArgumentException) {
          // An unusable APK must not hide the PC's record format check.
          result.put("available", false).put("updateErrorCode", error.message ?: "ANDROID_UPDATE_PACKAGE_MISMATCH")
        }
        invoke.resolve(JSObject.fromJSONObject(result))
      }
    } catch (error: Exception) {
      reject(invoke, "ANDROID_UPDATE_FAILED", error)
    }
  }

  @Command
  fun hubDownloadAppUpdate(invoke: Invoke) {
    try {
      val selectedTrial = invoke.getArgs().optJSONObject("selectedTrial")
      if (selectedTrial != null) { runAndroidTrialUpdate(invoke, selectedTrial, "download"); return }
      val args = invoke.getArgs()
      val packageId = args.optString("packageId")
      val requestedVersionCode = if (args.has("versionCode") && !args.isNull("versionCode")) args.optLong("versionCode") else null
      runNetworkCommand(invoke, "ANDROID_UPDATE_FAILED") {
        val status = fetchAndroidPackageStatus()
        if (!status.optBoolean("available", false)) throw HubException("ANDROID_UPDATE_UNAVAILABLE")
        val metadata = androidPackageMetadataFromStatus(status)
        require(packageId == metadata.getString("packageId")) { "ANDROID_UPDATE_PACKAGE_MISMATCH" }
        if (requestedVersionCode != null) {
          require(requestedVersionCode == metadata.getLong("versionCode")) { "ANDROID_UPDATE_VERSION_INVALID" }
        }
        require(verifyAndroidPackageMetadata(metadata)) { "ANDROID_UPDATE_VERSION_INVALID" }
        val file = downloadAndroidPackage(metadata)
        val verified = verifyCachedAndroidPackage(metadata, file)
        invoke.resolve(JSObject.fromJSONObject(JSONObject()
          .put("status", "downloaded")
          .put("packageId", metadata.getString("packageId"))
          .put("versionName", metadata.getString("versionName"))
          .put("versionCode", metadata.getLong("versionCode"))
          .put("bytes", file.length())
          .put("sha256", verified.getString("sha256"))
          .put("requiresUnknownAppConsent", requiresUnknownAppConsent())
          .put("syntheticDataOnly", true)
          .put("realCustomerDataAllowed", false)))
      }
    } catch (error: Exception) {
      reject(invoke, "ANDROID_UPDATE_FAILED", error)
    }
  }

  @Command
  fun hubInstallAppUpdate(invoke: Invoke) {
    try {
      val selectedTrial = invoke.getArgs().optJSONObject("selectedTrial")
      if (selectedTrial != null) { runAndroidTrialUpdate(invoke, selectedTrial, "install"); return }
      val args = invoke.getArgs()
      val packageId = args.optString("packageId")
      val requestedVersionCode = if (args.has("versionCode") && !args.isNull("versionCode")) args.optLong("versionCode") else null
      val installGeneration = synchronized(authStateLock) {
        ensureAuthenticationEntryAllowed()
        requireCachedPackageInstallAuthorization()
        requestActorId()
        prefs.getLong("authGeneration", 0)
      }
      val metadata = fetchCachedAndroidPackageManifest()
      require(packageId == metadata.getString("packageId")) { "ANDROID_UPDATE_PACKAGE_MISMATCH" }
      if (requestedVersionCode != null) {
        require(requestedVersionCode == metadata.getLong("versionCode")) { "ANDROID_UPDATE_VERSION_INVALID" }
      }
      val file = cachedAndroidPackageFile(metadata)
      verifyCachedAndroidPackage(metadata, file)
      synchronized(authStateLock) {
        requireAuthenticationAttemptCurrent(installGeneration)
        requireCachedPackageInstallAuthorization()
        requestActorId()
      }
      if (requiresUnknownAppConsent()) {
        invoke.resolve(JSObject.fromJSONObject(JSONObject()
          .put("status", "consent_required")
          .put("settingsRequired", true)
          .put("packageId", metadata.getString("packageId"))
          .put("versionCode", metadata.getLong("versionCode"))
          .put("syntheticDataOnly", true)
          .put("realCustomerDataAllowed", false)))
        return
      }
      val uri = FileProvider.getUriForFile(
        activity,
        "${BuildConfig.APPLICATION_ID}.fileprovider",
        file,
      )
      val intent = Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      activity.startActivity(intent)
      invoke.resolve(JSObject.fromJSONObject(JSONObject()
        .put("status", "install_prompt_opened")
        .put("packageId", metadata.getString("packageId"))
        .put("versionCode", metadata.getLong("versionCode"))
        .put("dataPreserved", true)
        .put("syntheticDataOnly", true)
        .put("realCustomerDataAllowed", false)))
    } catch (error: Exception) {
      reject(invoke, "ANDROID_UPDATE_FAILED", error)
    }
  }

  @Command
  fun hubOpenUpdateSettings(invoke: Invoke) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val intent = Intent(
          Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
          Uri.parse("package:${BuildConfig.APPLICATION_ID}"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.startActivity(intent)
      }
      invoke.resolve(JSObject.fromJSONObject(JSONObject()
        .put("status", "opened")
        .put("syntheticDataOnly", true)
        .put("realCustomerDataAllowed", false)))
    } catch (error: Exception) {
      reject(invoke, "ANDROID_UPDATE_FAILED", error)
    }
  }

  @Command
  fun hubObserveSelectedAppUpdateResult(invoke: Invoke) {
    // A local observation never uses runNetworkCommand, Wi-Fi or a new grant.
    localAuthExecutor.execute {
      var record: JSONObject? = null
      try {
        record = androidTrialInstallJournal.read()
        if (record == null) {
          invoke.resolve(JSObject.fromJSONObject(androidTrialInstallJournal.emptyResult()))
          return@execute
        }
        val profile = currentProfile()
        val binding = JSONObject().put("realmId", profile.realmId).put("deviceId", profile.deviceId)
          .put("storeId", profile.storeId).put("spkiSha256", profile.spkiSha256)
        if (!AndroidTrialInstallJournal.same(record.getJSONObject("profile"), binding)) {
          invoke.resolve(JSObject.fromJSONObject(androidTrialInstallJournal.emptyResult("unknown", "ANDROID_INSTALL_DEVICE_CHANGED")))
          return@execute
        }
        if (record.getString("processToken") == AndroidTrialInstallJournal.CURRENT_PROCESS_TOKEN) {
          invoke.resolve(JSObject.fromJSONObject(androidTrialInstallJournal.emptyResult("awaiting_restart", "ANDROID_INSTALL_RESTART_REQUIRED")
            .put("attemptId", record.getString("attemptId"))))
          return@execute
        }
        val selected = invoke.getArgs().getJSONObject("selectedTrial")
        val observation = selected.getJSONObject("observation")
        val database = selected.getJSONObject("databaseObservation")
        val installed = observeInstalledTrialApk(observation)
        val storage = observeAndroidTrialNativeStorage()
        val result = androidTrialInstallJournal.observe(record, observation, database, profile, storage,
          installed.getString("sha256"), installed.getBoolean("splitApksPresent"))
        require(AndroidTrialInstallJournal.same(androidTrialInstallJournal.read() ?: throw HubException("ANDROID_INSTALL_RECORD_INVALID"), record)) { "ANDROID_INSTALL_RECORD_INVALID" }
        require(profile == currentProfile()) { "ANDROID_INSTALL_DEVICE_CHANGED" }
        invoke.resolve(JSObject.fromJSONObject(result))
      } catch (error: Exception) {
        val known = PairedHubProtocol.allowlistedErrorCode(error.message ?: "")?.takeIf { it.startsWith("ANDROID_") }
        val code = known ?: if (record == null) "ANDROID_INSTALL_RECORD_INVALID" else "ANDROID_INSTALL_OBSERVATION_UNAVAILABLE"
        invoke.resolve(JSObject.fromJSONObject(androidTrialInstallJournal.emptyResult("unknown", code)))
      }
    }
  }

  @Command
  fun liveCaption(invoke: Invoke) {
    try {
      val raw = invoke.getArgs()
      val input = raw.optJSONObject("input") ?: raw
      when (input.optString("action")) {
        "offer" -> runNetworkCommand(invoke, "LIVE_CAPTION_CONNECTION") {
          invoke.resolve(JSObject.fromJSONObject(postLiveCaption(customerSignatureBinding(), JSONObject().put("action", "offer"))))
        }
        "status" -> invoke.resolve(JSObject.fromJSONObject(liveCaptionMicrophone.status()))
        "tablet-arm" -> armTabletCaption(invoke, input)
        "tablet-wait" -> pollTabletCaption(invoke, input)
        "tablet-leave" -> leaveTabletCaption(invoke, input)
        "release" -> {
          stopLiveCaption()
          invoke.resolve(JSObject.fromJSONObject(liveCaptionMicrophone.status()))
        }
        "claim" -> {
          customerHandoff.policy.requireStaffEntry()
          if (getPermissionState(CONSULTATION_MICROPHONE_PERMISSION_ALIAS) == PermissionState.GRANTED) {
            claimLiveCaption(invoke, input.getString("id"))
          } else {
            check(liveCaptionPermission.compareAndSet(false, true)) { "LIVE_CAPTION_DEVICE_BUSY" }
            try { requestPermissionForAlias(CONSULTATION_MICROPHONE_PERMISSION_ALIAS, invoke, "liveCaptionPermissionResult") }
            catch (error: Exception) { liveCaptionPermission.set(false); throw error }
          }
        }
        else -> throw HubException("LIVE_CAPTION_INVALID")
      }
    } catch (error: Exception) { reject(invoke, "LIVE_CAPTION_CONNECTION", error) }
  }

  @PermissionCallback
  fun liveCaptionPermissionResult(invoke: Invoke) {
    try {
      check(liveCaptionPermission.getAndSet(false) && getPermissionState(CONSULTATION_MICROPHONE_PERMISSION_ALIAS) == PermissionState.GRANTED) {
        "MICROPHONE_PERMISSION_REQUIRED"
      }
      val raw = invoke.getArgs()
      customerHandoff.policy.requireStaffEntry()
      claimLiveCaption(invoke, (raw.optJSONObject("input") ?: raw).getString("id"))
    } catch (error: Exception) { reject(invoke, "LIVE_CAPTION_MICROPHONE_UNAVAILABLE", error) }
  }

  private fun tabletCaptionVisible(wait: TabletCaptionWait): Boolean = runCatching {
    tabletCaptionWait == wait && customerSignatureBinding() == wait.binding && activity.hasWindowFocus()
      && ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
      && run { customerHandoff.policy.requireCustomerHome(wait.binding); true }
  }.getOrDefault(false)

  private fun armTabletCaption(invoke: Invoke, input: JSONObject) {
    val wait = TabletCaptionWait(
      UUID.fromString(input.getString("receiptId")).toString(),
      UUID.fromString(input.getString("activationId")).toString(),
      customerSignatureBinding(),
      SystemClock.elapsedRealtime() + TABLET_CAPTION_WAIT_MS,
    )
    customerHandoff.policy.requireCustomerHome(wait.binding)
    synchronized(liveCaptionLock) {
      check(!liveCaptionMicrophone.active()) { "LIVE_CAPTION_TABLET_BUSY" }
      liveCaptionGeneration++
      tabletCaptionWait = wait
    }
    updateTabletCaptionScreen()
    invoke.resolve(JSObject.fromJSONObject(liveCaptionMicrophone.status()))
  }

  private fun pollTabletCaption(invoke: Invoke, input: JSONObject) {
    val wait = tabletCaptionWait?.takeIf { it.activationId == input.getString("activationId") }
      ?: throw HubException("LIVE_CAPTION_TABLET_NOT_READY")
    val generation = synchronized(liveCaptionLock) { liveCaptionGeneration }
    runNetworkCommand(invoke, "LIVE_CAPTION_CONNECTION") {
      check(tabletCaptionVisible(wait)) { "LIVE_CAPTION_TABLET_NOT_READY" }
      if (!liveCaptionMicrophone.active()) {
        if (SystemClock.elapsedRealtime() >= wait.expiresAt) {
          synchronized(liveCaptionLock) { if (tabletCaptionWait == wait) stopLiveCaption() }
          runCatching { postLiveCaption(wait.binding, JSONObject().put("action", "tablet-leave").put("activationId", wait.activationId)) }
          throw HubException("LIVE_CAPTION_TABLET_WAIT_EXPIRED")
        }
        val permitted = getPermissionState(CONSULTATION_MICROPHONE_PERMISSION_ALIAS) == PermissionState.GRANTED
        val result = postLiveCaption(wait.binding, JSONObject().put("action", "tablet-wait")
          .put("receiptId", wait.receiptId).put("activationId", wait.activationId).put("microphoneReady", permitted))
        val offer = result.optJSONObject("offer")
        if (permitted && offer != null) {
          startLiveCaption(wait.binding, offer.getString("id"), generation, wait)
        }
      }
      invoke.resolve(JSObject.fromJSONObject(liveCaptionMicrophone.status()))
    }
  }

  private fun leaveTabletCaption(invoke: Invoke, input: JSONObject) {
    val wait = synchronized(liveCaptionLock) {
      val current = tabletCaptionWait?.takeIf { it.activationId == input.getString("activationId") }
      if (current != null) {
        check(input.optBoolean("abort") || !liveCaptionMicrophone.active()) { "LIVE_CAPTION_TABLET_BUSY" }
        stopLiveCaption()
      }
      current
    }
    if (wait == null || liveCaptionMicrophone.active()) {
      invoke.resolve(JSObject.fromJSONObject(liveCaptionMicrophone.status()))
      return
    }
    runNetworkCommand(invoke, "LIVE_CAPTION_CONNECTION") {
      postLiveCaption(wait.binding, JSONObject().put("action", "tablet-leave").put("activationId", wait.activationId))
      invoke.resolve(JSObject.fromJSONObject(liveCaptionMicrophone.status()))
    }
  }

  private fun claimLiveCaption(invoke: Invoke, id: String) {
    check(runCatching { UUID.fromString(id).toString() }.getOrNull() == id) { "LIVE_CAPTION_INVALID" }
    check(ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) { "VOICE_FOREGROUND_REQUIRED" }
    val binding = customerSignatureBinding()
    val generation = synchronized(liveCaptionLock) { liveCaptionGeneration }
    runNetworkCommand(invoke, "LIVE_CAPTION_CONNECTION") {
      startLiveCaption(binding, id, generation)
      invoke.resolve(JSObject.fromJSONObject(liveCaptionMicrophone.status()))
    }
  }

  private fun startLiveCaption(binding: CustomerSignatureHandoffPolicy.Binding, id: String, generation: Long, tablet: TabletCaptionWait? = null) {
    check(runCatching { UUID.fromString(id).toString() }.getOrNull() == id) { "LIVE_CAPTION_INVALID" }
    val allowed = {
      if (tablet == null) runCatching { customerHandoff.policy.requireStaffEntry(); true }.getOrDefault(false)
      else tabletCaptionVisible(tablet) && getPermissionState(CONSULTATION_MICROPHONE_PERMISSION_ALIAS) == PermissionState.GRANTED
    }
    synchronized(liveCaptionLock) {
      check(liveCaptionGeneration == generation && allowed()) { "LIVE_CAPTION_FORBIDDEN" }
    }
    check(!liveCaptionMicrophone.active() && voiceStore.status().optJSONObject("recording")?.optString("state") != "recording") {
      "LIVE_CAPTION_DEVICE_BUSY"
    }
    val claim = if (tablet == null) JSONObject().put("action", "claim").put("id", id)
      else JSONObject().put("action", "tablet-claim").put("id", id).put("activationId", tablet.activationId)
    val accepted = postLiveCaption(binding, claim)
    check(accepted.optString("phase") == "recording" && accepted.optString("id") == id) { "LIVE_CAPTION_DEVICE_BUSY" }
    try {
      val confirmed = postLiveCaption(binding, JSONObject().put("action", "heartbeat").put("id", id))
      check(confirmed.optString("phase") == "recording") { "LIVE_CAPTION_DEVICE_BUSY" }
      synchronized(liveCaptionLock) {
        check(liveCaptionGeneration == generation && allowed()) { "LIVE_CAPTION_FORBIDDEN" }
        liveCaptionMicrophone.start(id, allowed) { request ->
          if (tablet != null && request.optString("action") == "release") {
            synchronized(liveCaptionLock) {
              if (liveCaptionGeneration == generation && tabletCaptionVisible(tablet)) {
                tablet.expiresAt = SystemClock.elapsedRealtime() + TABLET_CAPTION_WAIT_MS
              }
            }
          }
          postLiveCaption(binding, request)
        }
      }
    } catch (error: Exception) {
      runCatching { postLiveCaption(binding, JSONObject().put("action", "release").put("id", id)) }
      throw error
    }
  }

  private fun postLiveCaption(binding: CustomerSignatureHandoffPolicy.Binding, request: JSONObject): JSONObject {
    check(customerSignatureBinding() == binding) { "LIVE_CAPTION_FORBIDDEN" }
    val profile = currentProfile()
    val body = JSONObject().put("contractVersion", 1).put("realmId", profile.realmId).put("storeId", profile.storeId)
      .put("deviceId", profile.deviceId).put("request", request)
    val response = signedPost(currentOffer(), "/audio/v1/live-capture", body)
    check(customerSignatureBinding() == binding && response.optBoolean("ok")) { "LIVE_CAPTION_FORBIDDEN" }
    return response
  }

  private fun updateTabletCaptionScreen() {
    activity.runOnUiThread {
      val hold = tabletCaptionWait != null
      if (hold != tabletCaptionScreenHeld) {
        val flag = android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
        if (hold) activity.window.addFlags(flag) else activity.window.clearFlags(flag)
        tabletCaptionScreenHeld = hold
      }
    }
  }

  private fun stopLiveCaption() = synchronized(liveCaptionLock) {
    liveCaptionGeneration++
    tabletCaptionWait = null
    liveCaptionPermission.set(false)
    liveCaptionMicrophone.stop()
    updateTabletCaptionScreen()
  }

  @Command
  fun voiceStatus(invoke: Invoke) {
    try {
      val identity = runCatching { voiceIdentity() }.getOrNull()
      if (identity == null) {
        invoke.resolve(JSObject.fromJSONObject(unauthenticatedVoiceStatus()))
      } else {
        invoke.resolve(JSObject.fromJSONObject(voiceStore.status()))
      }
    } catch (error: Exception) {
      reject(invoke, "VOICE_STATUS_FAILED", error)
    }
  }

  @Command
  fun voiceStart(invoke: Invoke) {
    try {
      val identity = voiceIdentity()
      voiceInput(invoke).getJSONObject("scope")
      if (!ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
        throw HubException("VOICE_FOREGROUND_REQUIRED")
      }
      if (getPermissionState(CONSULTATION_MICROPHONE_PERMISSION_ALIAS) != PermissionState.GRANTED) {
        val fence = synchronized(authStateLock) {
          if (pendingVoiceStartFence != null) throw HubException("VOICE_PERMISSION_REQUEST_ACTIVE")
          captureVoiceSessionFence(identity).also { pendingVoiceStartFence = it }
        }
        try {
          requestPermissionForAlias(CONSULTATION_MICROPHONE_PERMISSION_ALIAS, invoke, "voiceMicrophonePermissionResult")
        } catch (error: Exception) {
          synchronized(authStateLock) {
            if (pendingVoiceStartFence == fence) pendingVoiceStartFence = null
          }
          throw error
        }
        return
      }
      startVoiceCapture(invoke, identity)
    } catch (error: Exception) {
      reject(invoke, "VOICE_START_FAILED", error)
    }
  }

  @PermissionCallback
  fun voiceMicrophonePermissionResult(invoke: Invoke) {
    try {
      val fence = synchronized(authStateLock) {
        val value = pendingVoiceStartFence
        pendingVoiceStartFence = null
        value
      } ?: throw HubException("VOICE_PERMISSION_REQUEST_INVALID")
      if (getPermissionState(CONSULTATION_MICROPHONE_PERMISSION_ALIAS) != PermissionState.GRANTED) {
        throw HubException("MICROPHONE_PERMISSION_REQUIRED")
      }
      val identity = voiceIdentity()
      requireVoiceSessionFence(fence)
      startVoiceCapture(invoke, identity)
    } catch (error: Exception) {
      reject(invoke, "VOICE_START_FAILED", error)
    }
  }

  @Command
  fun voiceStop(invoke: Invoke) {
    try {
      voiceIdentity()
      val recordingId = voiceInput(invoke).getString("recordingId")
      ConsultationRecordingForegroundService.stop(activity, recordingId) { result ->
        result.fold(
          onSuccess = { recording ->
            invoke.resolve(JSObject.fromJSONObject(JSONObject().put("recording", recording)))
          },
          onFailure = { error -> reject(invoke, "VOICE_STOP_FAILED", error.asException()) },
        )
      }
    } catch (error: Exception) {
      reject(invoke, "VOICE_STOP_FAILED", error)
    }
  }

  @Command
  fun voiceFlush(invoke: Invoke) {
    try {
      voiceIdentity()
      val recordingId = voiceInput(invoke).getString("recordingId")
      invoke.resolve(JSObject.fromJSONObject(voiceStore.flush(recordingId)))
    } catch (error: Exception) {
      reject(invoke, "VOICE_FLUSH_FAILED", error)
    }
  }

  @Command
  fun voiceList(invoke: Invoke) {
    try {
      val identity = voiceIdentity()
      invoke.resolve(JSObject.fromJSONObject(voiceStore.list(voiceInput(invoke), identity)))
    } catch (error: Exception) {
      reject(invoke, "VOICE_LIST_FAILED", error)
    }
  }

  @Command
  fun voiceSync(invoke: Invoke) {
    try {
      val requested = voiceInput(invoke)
      runNetworkCommand(invoke, "VOICE_SYNC_FAILED", continueSavedSync = true) {
        val identity = voiceIdentity()
        val requestedIds = requested.optJSONArray("segmentIds")?.let { array ->
          (0 until array.length()).map { array.getString(it) }.toSet()
        }
        val synced = JSONArray()
        val reviewRequired = JSONArray()
        val segmentSync = ConsultationRecordingSyncQueue.run(
          items = voiceStore.pendingSegments(identity)
            .filter { (_, segment) -> requestedIds == null || segment.getString("segmentId") in requestedIds },
          attempt = { (recording, segment) -> syncVoiceSegment(identity, recording, segment) },
          errorCode = { error -> classifyNativeError(error, "VOICE_SYNC_FAILED") },
          retainForReview = { (_, segment) ->
            voiceStore.markAuthorizationReviewRequired(segment.getString("segmentId"))
          },
        )
        segmentSync.completed.forEach(synced::put)
        segmentSync.reviewRequired.forEach(reviewRequired::put)
        var actionCount = 0
        voiceStore.pendingRemoteActions(identity)
          .filter { action -> requestedIds == null || action.optString("segmentId") in requestedIds }
          .forEach { action ->
            val grantId = activeRequestGrant().getString("authGrantId")
            val response = signedPost(
              currentOffer(),
              action.getString("path"),
              voiceSignedBody(identity, grantId, action.getJSONObject("input")),
            )
            voiceStore.completeRemoteAction(action.getString("operationId"), response)?.let(synced::put)
            actionCount += 1
          }
        val refreshed = JSONArray()
        val statusIds = voiceStore.statusPullSegmentIds(identity)
        if (statusIds.length() > 0) {
          val grantId = activeRequestGrant().getString("authGrantId")
          val statusResponse = signedPost(
            currentOffer(),
            "/audio/v1/status",
            voiceSignedBody(identity, grantId, JSONObject().put("segmentIds", statusIds)),
          )
          voiceStore.mergeServerStatus(statusResponse).forEach(refreshed::put)
        }
        val automaticDeletedCount = syncAutomaticVoiceDeletions(identity)
        invoke.resolve(JSObject.fromJSONObject(JSONObject()
          .put("segments", synced)
          .put("syncedCount", synced.length())
          .put("syncedActionCount", actionCount)
          .put("refreshedSegments", refreshed)
          .put("automaticDeletedCount", automaticDeletedCount)
          .put("reviewRequired", reviewRequired)
          .put("reviewRequiredCount", reviewRequired.length())))
      }
    } catch (error: Exception) {
      reject(invoke, "VOICE_SYNC_FAILED", error)
    }
  }

  @Command
  fun androidUpdateRuntimeInfo(invoke: Invoke) {
    try {
      // No renderer arguments, store constructor, pairing or network request.
      val info = currentPackageInfo()
      require(info.packageName == activity.packageName)
      val signers = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val signing = requireNotNull(info.signingInfo)
        AndroidUpdateRuntimeInfo.currentSignerDigests(signing.hasMultipleSigners(),
          signing.apkContentsSigners?.map { it.toByteArray() } ?: emptyList(),
          signing.signingCertificateHistory?.map { it.toByteArray() })
      } else {
        @Suppress("DEPRECATION")
        val contents = info.signatures?.map { it.toByteArray() } ?: emptyList()
        AndroidUpdateRuntimeInfo.currentSignerDigests(true, contents, null)
      }
      invoke.resolve(JSObject.fromJSONObject(AndroidUpdateRuntimeInfo.report(info.packageName, BuildConfig.APPLICATION_ID,
        info.versionName, packageInfoVersionCode(info), signers, PairedHubProtocol.CONTRACT_VERSION,
        PairedSyncQueueStore.runtimeDocumentVersion(), localOfflineAuthRuntimeVersion())))
    } catch (error: Exception) {
      reject(invoke, "ANDROID_RUNTIME_INFO_UNAVAILABLE", error)
    }
  }

  @Command
  fun appBuildInfo(invoke: Invoke) {
    try {
      @Suppress("DEPRECATION")
      val info = activity.packageManager.getPackageInfo(activity.packageName, 0)
      @Suppress("DEPRECATION")
      val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else info.versionCode.toLong()
      invoke.resolve(JSObject.fromJSONObject(JSONObject().put("platform", "android").put("version", info.versionName).put("versionCode", code)))
    } catch (error: Exception) {
      reject(invoke, "APP_VERSION_UNAVAILABLE", error)
    }
  }

  @Command
  fun voicePlay(invoke: Invoke) {
    try {
      val identity = voiceIdentity()
      voiceStore // Initialize inside the voice command so app startup and authentication remain independent.
      val segmentId = voiceInput(invoke).getString("segmentId")
      ConsultationRecordingPlayback.play(activity, segmentId, identity) { result ->
        result.fold(
          onSuccess = { invoke.resolve(JSObject.fromJSONObject(it)) },
          onFailure = { reject(invoke, "VOICE_PLAYBACK_FAILED", it.asException()) },
        )
      }
    } catch (error: Exception) {
      reject(invoke, "VOICE_PLAYBACK_FAILED", error)
    }
  }

  @Command
  fun voiceStopPlayback(invoke: Invoke) {
    try {
      voiceIdentity()
      voiceInput(invoke)
      invoke.resolve(JSObject.fromJSONObject(ConsultationRecordingPlayback.stop()))
    } catch (error: Exception) {
      reject(invoke, "VOICE_PLAYBACK_FAILED", error)
    }
  }

  @Command
  fun voiceUpdate(invoke: Invoke) {
    try {
      val identity = voiceIdentity()
      val segment = voiceStore.update(voiceInput(invoke), identity)
      invoke.resolve(JSObject.fromJSONObject(JSONObject().put("segment", segment)))
    } catch (error: Exception) {
      reject(invoke, "VOICE_UPDATE_FAILED", error)
    }
  }

  @Command
  fun voicePolicy(invoke: Invoke) {
    try {
      val identity = voiceIdentity()
      val input = voiceInput(invoke)
      val update = if (input.optString("action") == "get" || !input.has("policy")) null else input.optJSONObject("policy")
        ?: throw HubException("VOICE_RETENTION_POLICY_INVALID")
      invoke.resolve(JSObject.fromJSONObject(voiceStore.policy(update, identity)))
    } catch (error: Exception) {
      reject(invoke, "VOICE_POLICY_FAILED", error)
    }
  }

  @Command
  fun voiceDeletePreview(invoke: Invoke) {
    try {
      val result = synchronized(authStateLock) {
        val identity = voiceIdentity()
        voiceStore.createLocalDeletePreview(voiceInput(invoke), identity)
      }
      invoke.resolve(JSObject.fromJSONObject(result))
    } catch (error: Exception) {
      reject(invoke, "VOICE_DELETE_FAILED", error)
    }
  }

  @Command
  fun voiceDeleteApply(invoke: Invoke) {
    try {
      val result = synchronized(authStateLock) {
        val identity = voiceIdentity()
        voiceStore.completeLocalDeleteApply(voiceInput(invoke), identity)
      }
      invoke.resolve(JSObject.fromJSONObject(result))
    } catch (error: Exception) {
      reject(invoke, "VOICE_DELETE_FAILED", error)
    }
  }

  @Command
  fun voiceBind(invoke: Invoke) {
    try {
      val identity = voiceIdentity()
      invoke.resolve(JSObject.fromJSONObject(voiceStore.bind(voiceInput(invoke), identity)))
    } catch (error: Exception) {
      reject(invoke, "VOICE_BIND_FAILED", error)
    }
  }

  @Command
  fun hubUnpair(invoke: Invoke) {
    try {
      customerHandoff.policy.requireStaffEntry()
      val args = invoke.getArgs()
      val staffId = args.getString("staffId", "") ?: ""
      val pin = args.getString("pin", "") ?: ""
      val reason = args.getString("reason", "") ?: ""
      runNetworkCommand(invoke, "UNPAIR_FAILED") {
        if (!prefs.edit().putBoolean("unpairConfirmationPending", true).commit()) {
          throw HubException("DEVICE_SECURITY_FAILED")
        }
        runCatching { generalQueue?.pauseForAuthBoundary("UNPAIR_CONFIRMATION_PENDING") }
        AppointmentWidgetProvider.clear(activity)
        stopVoiceCapture("unpair_pending")
        val offer = currentOffer()
        val body = PairedHubProtocol.buildUnpairBody(
          currentProfile(),
          staffId,
          pin,
          reason,
        )
        val revoked = try {
          signedPost(offer, "/device/v1/unpair", body)
          true
        } catch (error: Exception) {
          if ((error as? HubException)?.codeName == "DEVICE_REVOKED") {
            true
          } else {
            when (runCatching { queryDeviceRevocationStatus() }.getOrNull()) {
              true -> true
              false -> {
                if (!prefs.edit().remove("unpairConfirmationPending").commit()) {
                  throw HubException("DEVICE_SECURITY_FAILED")
                }
                runCatching { generalQueue?.authenticationRestored() }
                throw error
              }
              null -> throw HubException("UNPAIR_CONFIRMATION_PENDING")
            }
          }
        }
        if (revoked) {
          if (!prefs.edit().remove("unpairConfirmationPending").commit()) {
            throw HubException("DEVICE_SECURITY_FAILED")
          }
          retryNetworkCleanupIfPending(force = true)
          invoke.resolve(buildStatusResult())
        }
      }
    } catch (error: Exception) {
      reject(invoke, "UNPAIR_FAILED", error)
    }
  }

  @Suppress("MissingPermission")
  private fun startNearbyPairing(invoke: Invoke, reconnect: Boolean) {
    activity.runOnUiThread {
      nearbyPairingSession?.cancel("BLUETOOTH_SCAN_CANCELLED")
      val manager = activity.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
      val adapter = manager?.adapter
      if (adapter == null) {
        invoke.reject("BLUETOOTH_ADAPTER_NOT_FOUND", "BLUETOOTH_ADAPTER_NOT_FOUND")
        return@runOnUiThread
      }
      if (!adapter.isEnabled) {
        invoke.reject("BLUETOOTH_OFF", "BLUETOOTH_OFF")
        return@runOnUiThread
      }
      val scanner = adapter.bluetoothLeScanner
      if (scanner == null) {
        invoke.reject("BLUETOOTH_SCANNER_UNAVAILABLE", "BLUETOOTH_SCANNER_UNAVAILABLE")
        return@runOnUiThread
      }
      NearbyPairingSession(invoke, reconnect, scanner).also { session ->
        nearbyPairingSession = session
        session.start()
      }
    }
  }

  @Suppress("MissingPermission", "DEPRECATION")
  private inner class NearbyPairingSession(
    private val invoke: Invoke,
    private val reconnect: Boolean,
    private val scanner: android.bluetooth.le.BluetoothLeScanner,
  ) {
    private val handler = Handler(Looper.getMainLooper())
    private val finished = AtomicBoolean(false)
    private val foundAdvertisement = AtomicBoolean(false)
    @Volatile private var gatt: BluetoothGatt? = null
    @Volatile private var payloadCharacteristic: BluetoothGattCharacteristic? = null
    private var authenticationRetryStarted = false
    private val bondPolicy = NearbyBondPolicy(
      timeoutMs = BLE_BOND_TIMEOUT_MS,
      startGraceMs = BLE_BOND_START_GRACE_MS,
    )

    private val scanTimeout = Runnable { fail("BLUETOOTH_PC_NOT_FOUND") }
    private val gattTimeout = Runnable { fail("BLUETOOTH_GATT_CONNECT_FAILED") }
    private val bondRetry = object : Runnable {
      override fun run() {
        if (finished.get()) return
        val connection = gatt ?: run { fail("BLUETOOTH_GATT_CONNECT_FAILED"); return }
        val characteristic = payloadCharacteristic ?: run { fail("BLUETOOTH_GATT_PAYLOAD_FAILED"); return }
        val policyState = when (connection.device.bondState) {
          BluetoothDevice.BOND_BONDED -> NearbyBondPolicy.STATE_BONDED
          BluetoothDevice.BOND_BONDING -> NearbyBondPolicy.STATE_BONDING
          else -> NearbyBondPolicy.STATE_NONE
        }
        when (bondPolicy.nextAction(policyState, SystemClock.elapsedRealtime())) {
          NearbyBondPolicy.Action.REQUEST_BOND -> {
            when (bondPolicy.recordCreateBondResult(
              started = connection.device.createBond(),
              nowMs = SystemClock.elapsedRealtime(),
            )) {
              NearbyBondPolicy.Action.FAIL_START -> fail("BLUETOOTH_BOND_START_FAILED")
              else -> handler.postDelayed(this, BLE_BOND_POLL_INTERVAL_MS)
            }
          }
          NearbyBondPolicy.Action.WAIT -> handler.postDelayed(this, BLE_BOND_POLL_INTERVAL_MS)
          NearbyBondPolicy.Action.RETRY_READ -> {
            handler.removeCallbacks(gattTimeout)
            handler.postDelayed(gattTimeout, BLE_GATT_OPERATION_TIMEOUT_MS)
            if (!connection.readCharacteristic(characteristic)) fail("BLUETOOTH_GATT_PAYLOAD_FAILED")
          }
          NearbyBondPolicy.Action.FAIL_START -> fail("BLUETOOTH_BOND_START_FAILED")
          NearbyBondPolicy.Action.FAIL_CANCELLED -> fail("BLUETOOTH_BOND_CANCELLED")
          NearbyBondPolicy.Action.FAIL_TIMEOUT -> fail("BLUETOOTH_BOND_TIMEOUT")
        }
      }
    }

    private val scanCallback = object : ScanCallback() {
      override fun onScanResult(callbackType: Int, result: ScanResult) {
        if (!foundAdvertisement.compareAndSet(false, true) || finished.get()) return
        stopScanning()
        handler.postDelayed(gattTimeout, BLE_GATT_OPERATION_TIMEOUT_MS)
        gatt = result.device.connectGatt(activity, false, gattCallback, BluetoothDevice.TRANSPORT_LE)
        if (gatt == null) fail("BLUETOOTH_GATT_CONNECT_FAILED")
      }

      override fun onBatchScanResults(results: MutableList<ScanResult>) {
        results.firstOrNull()?.let { onScanResult(ScanSettings.CALLBACK_TYPE_ALL_MATCHES, it) }
      }

      override fun onScanFailed(errorCode: Int) {
        fail("BLUETOOTH_SCAN_FAILED")
      }
    }

    private val gattCallback = object : BluetoothGattCallback() {
      override fun onConnectionStateChange(connection: BluetoothGatt, status: Int, newState: Int) {
        if (status != BluetoothGatt.GATT_SUCCESS || newState != BluetoothProfile.STATE_CONNECTED) {
          if (newState == BluetoothProfile.STATE_DISCONNECTED) fail("BLUETOOTH_GATT_CONNECT_FAILED")
          return
        }
        if (!connection.discoverServices()) fail("BLUETOOTH_GATT_SERVICE_FAILED")
      }

      override fun onServicesDiscovered(connection: BluetoothGatt, status: Int) {
        if (status != BluetoothGatt.GATT_SUCCESS) { fail("BLUETOOTH_GATT_SERVICE_FAILED"); return }
        val characteristic = connection.getService(BLE_PROVISIONING_SERVICE_UUID)?.getCharacteristic(BLE_PROVISIONING_PAYLOAD_UUID)
        payloadCharacteristic = characteristic
        if (characteristic == null || !connection.readCharacteristic(characteristic)) fail("BLUETOOTH_GATT_PAYLOAD_FAILED")
      }

      @Deprecated("API 33 compatibility")
      override fun onCharacteristicRead(connection: BluetoothGatt, characteristic: BluetoothGattCharacteristic, status: Int) {
        handlePayload(status, characteristic.value)
      }

      override fun onCharacteristicRead(connection: BluetoothGatt, characteristic: BluetoothGattCharacteristic, value: ByteArray, status: Int) {
        handlePayload(status, value)
      }
    }

    private fun handlePayload(status: Int, value: ByteArray?) {
      if (status == BluetoothGatt.GATT_INSUFFICIENT_AUTHENTICATION || status == BluetoothGatt.GATT_INSUFFICIENT_ENCRYPTION) {
        val terminalCode = NearbyBondPolicy.authenticationFailureCode(authenticationRetryStarted)
        if (terminalCode != null) {
          fail(terminalCode)
          return
        }
        authenticationRetryStarted = true
        handler.removeCallbacks(gattTimeout)
        handler.post(bondRetry)
        return
      }
      if (status != BluetoothGatt.GATT_SUCCESS || value == null) { fail("BLUETOOTH_GATT_PAYLOAD_FAILED"); return }
      val scanned = try { PairedHubProtocol.parseScannedPairingBootstrap(String(value, Charsets.UTF_8)) }
      catch (_: Exception) { fail("BLUETOOTH_GATT_PAYLOAD_INVALID"); return }
      if (!finishTransport()) return
      startScannedPairing(invoke, scanned, reconnect)
    }

    fun start() {
      val filter = ScanFilter.Builder()
        .setServiceUuid(ParcelUuid(BLE_PROVISIONING_SERVICE_UUID))
        .build()
      val settings = ScanSettings.Builder()
        .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
        .setCallbackType(ScanSettings.CALLBACK_TYPE_ALL_MATCHES)
        .build()
      handler.postDelayed(scanTimeout, BLE_SCAN_TIMEOUT_MS)
      try {
        scanner.startScan(listOf(filter), settings, scanCallback)
      } catch (_: SecurityException) {
        fail("PAIRING_PERMISSION_SECURITY")
      } catch (_: Exception) {
        fail("BLUETOOTH_SCAN_FAILED")
      }
    }

    fun cancel(code: String) {
      fail(code)
    }

    private fun stopScanning() {
      handler.removeCallbacks(scanTimeout)
      runCatching { scanner.stopScan(scanCallback) }
    }

    private fun finishTransport(): Boolean {
      if (!finished.compareAndSet(false, true)) return false
      cleanup()
      return true
    }

    private fun fail(code: String) {
      if (!finished.compareAndSet(false, true)) return
      cleanup()
      invoke.reject(code, code)
    }

    private fun cleanup() {
      handler.removeCallbacks(scanTimeout)
      handler.removeCallbacks(gattTimeout)
      handler.removeCallbacks(bondRetry)
      stopScanning()
      runCatching { gatt?.close() }
      gatt = null
      payloadCharacteristic = null
      if (nearbyPairingSession === this) nearbyPairingSession = null
    }
  }

  private fun discoverNearbyPairingBootstrap(
    token: String,
    spkiPrefix: ByteArray,
    reconnect: Boolean,
  ): PairedHubProtocol.PairingBootstrap {
    require(token.matches(Regex("^[0-9a-f]{16}$"))) { "BLUETOOTH_BOOTSTRAP_INVALID" }
    require(spkiPrefix.size == 8) { "BLUETOOTH_BOOTSTRAP_INVALID" }
    val wifiNetwork = currentWifiNetwork()
    val connectivityManager = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val localLink = connectivityManager.getLinkProperties(wifiNetwork)
      ?.linkAddresses?.firstOrNull { it.address is Inet4Address && !it.address.isLoopbackAddress && !it.address.isLinkLocalAddress }
      ?: throw HubException("WIFI_REQUIRED")
    val localHost = localLink.address.hostAddress ?: throw HubException("WIFI_REQUIRED")
    val preferredHost = if (reconnect) {
      prefs.getString("endpoint", null)?.let { runCatching { URI(it).host }.getOrNull() }
    } else {
      null
    }
    val udpCandidates = discoverHubViaUdp(wifiNetwork, preferredHost)
      .filter { candidate ->
        val digest = runCatching {
          Base64.getUrlDecoder().decode(candidate.spkiSha256.removePrefix("sha256:"))
        }.getOrNull()
        digest?.size == 32 && digest.copyOfRange(0, 8).contentEquals(spkiPrefix)
      }
      .mapNotNull { it.endpoint.host }
    val candidates = PairedHubProtocol.localDiscoveryCandidates(localHost, preferredHost, localLink.prefixLength, udpCandidates)
    if (candidates.isEmpty()) throw HubException("HUB_UNREACHABLE")

    val socketFactory = NearbyBootstrapTlsPin.sslContext(spkiPrefix).socketFactory
    val executor = Executors.newFixedThreadPool(minOf(DISCOVERY_PARALLELISM, candidates.size)) { task ->
      Thread(task, "bc-nearby-bootstrap-discovery").apply { isDaemon = true }
    }
    val completion = ExecutorCompletionService<PairedHubProtocol.PairingBootstrap?>(executor)
    return try {
      candidates.forEach { host ->
        completion.submit {
          probeNearbyPairingBootstrap(wifiNetwork, host, token, spkiPrefix, socketFactory)
        }
      }
      val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(DISCOVERY_BUDGET_MS)
      var discovered: PairedHubProtocol.PairingBootstrap? = null
      for (index in candidates.indices) {
        val remaining = deadline - System.nanoTime()
        if (remaining <= 0) throw HubException("HUB_UNREACHABLE")
        val future = completion.poll(remaining, TimeUnit.NANOSECONDS)
          ?: throw HubException("HUB_UNREACHABLE")
        val found = runCatching { future.get() }.getOrNull()
        if (found != null) {
          discovered = found
          break
        }
      }
      discovered ?: throw HubException("HUB_UNREACHABLE")
    } finally {
      executor.shutdownNow()
    }
  }

  private fun probeNearbyPairingBootstrap(
    wifiNetwork: Network,
    host: String,
    token: String,
    spkiPrefix: ByteArray,
    socketFactory: SSLSocketFactory,
  ): PairedHubProtocol.PairingBootstrap? {
    val endpoint = URI("https://$host:$HUB_PORT")
    val target = endpoint.resolve("/pair/v2/nearby?token=$token")
    val connection = openWifiBoundConnection(target, wifiNetwork)
    return try {
      connection.sslSocketFactory = socketFactory
      connection.instanceFollowRedirects = false
      connection.requestMethod = "GET"
      connection.connectTimeout = DISCOVERY_CONNECT_TIMEOUT_MS
      connection.readTimeout = DISCOVERY_READ_TIMEOUT_MS
      connection.useCaches = false
      connection.setRequestProperty("Accept", "application/json")
      if (connection.responseCode != 200) return null
      if (!PairedHubProtocol.isJsonContentType(connection.contentType ?: "")) return null
      val bytes = readBounded(connection.inputStream)
      val leafCertificate = connection.serverCertificates.firstOrNull() as? X509Certificate ?: return null
      val body = JSONObject(String(bytes, Charsets.UTF_8))
      if (!body.optBoolean("syntheticDataOnly", false)) return null
      if (body.optBoolean("realCustomerDataAllowed", true)) return null
      if (body.optString("hubEndpoint") != endpoint.toString()) return null
      val bootstrap = PairedHubProtocol.parsePairingBootstrap(body.optString("pairingBootstrap"))
      if (body.optString("expiresAt") != bootstrap.expiresAt) return null
      val offer = bootstrap.offer
      if (offer.endpoint != endpoint || offer.endpoint.port != HUB_PORT) return null
      if (PairedHubProtocol.spkiSha256(leafCertificate) != offer.spkiSha256) return null
      val digest = Base64.getUrlDecoder().decode(
        PairedHubProtocol.normalizeSpkiSha256Fingerprint(offer.spkiSha256).removePrefix("sha256:")
      )
      if (digest.size != 32 || !digest.copyOfRange(0, 8).contentEquals(spkiPrefix)) return null
      bootstrap
    } catch (_: Exception) {
      null
    } finally {
      connection.disconnect()
    }
  }

  private fun runNetworkCommand(
    invoke: Invoke,
    fallbackCode: String,
    continueSavedSync: Boolean = false,
    allowStoreNetworkSwitch: Boolean = false,
    action: () -> Unit,
  ) {
    // Start while the user's foreground save is being dispatched, not after
    // Wi-Fi waits in the IO queue. Android may decline; the durable JS outbox
    // remains authoritative and retries on foreground recovery in that case.
    val continuation = if (!assignedOnly && continueSavedSync) PairedSyncForegroundService.begin(activity) else null
    val accepted = dispatchNetworkAction(
      allowStoreNetworkSwitch = allowStoreNetworkSwitch,
      action = action,
    ) { error ->
      if (error != null) reject(invoke, fallbackCode, error)
      PairedSyncForegroundService.finish(activity, continuation)
    }
    if (!accepted) {
      PairedSyncForegroundService.finish(activity, continuation)
      invoke.reject(fallbackCode, fallbackCode)
    }
  }

  private fun dispatchNetworkAction(
    allowStoreNetworkSwitch: Boolean,
    action: () -> Unit,
    completion: (Exception?) -> Unit,
  ): Boolean {
    return try {
      networkExecutor.execute {
        val commandContext = NetworkCommandContext(
          allowStoreNetworkSwitch = allowStoreNetworkSwitch,
        )
        networkCommandContext.set(commandContext)
        var failure: Exception? = null
        try {
          // Legacy suggestion cleanup is advisory while a verified ordinary LAN
          // is usable. A new store-network request performs a fail-closed check.
          migrateLegacyStoreNetworkSuggestionBestEffort()
          action()
        } catch (error: Exception) {
          failure = error
        } finally {
          releaseStoreNetworkLease(commandContext)
          networkCommandContext.remove()
          runCatching { completion(failure) }
        }
      }
      true
    } catch (_: Exception) {
      false
    }
  }

  private fun dispatchQueuedSync(
    trigger: PairedSyncQueueCoordinator.Trigger,
    completion: (PairedSyncQueueCoordinator.DrainResult) -> Unit,
  ): Boolean {
    if (assignedOnly) return false
    var result = PairedSyncQueueCoordinator.DrainResult.AWAITING_NETWORK
    return dispatchNetworkAction(
      allowStoreNetworkSwitch = trigger.allowStoreNetworkSwitch,
      action = {
        val profile = currentProfile()
        if (trigger.source == PairedSyncQueueCoordinator.TriggerSource.WIDGET) {
          val expected = currentBenefitBinding()
          val request = JSONObject().put("storeId", profile.storeId).put("cursor", 0).put("operations", JSONArray()).put("widget", true)
          val response = performAppointmentExchange(JSONObject().put("action", "exchange").put("expected", expected).put("request", request))
          synchronized(authStateLock) {
            BenefitNativeProtocol.requireBinding(expected, currentBenefitBinding())
            AppointmentWidgetProvider.publishPcSummary(activity, response.getJSONObject("data").getJSONObject("widget"))
          }
          result = PairedSyncQueueCoordinator.DrainResult.COMPLETED
        } else {
        result = syncQueueCoordinator.drainOnce(object : PairedSyncQueueCoordinator.Transport {
          override val currentScope = PairedSyncQueueStore.QueueScope(
            realmId = profile.realmId,
            deviceId = profile.deviceId,
            storeId = profile.storeId,
          )

          override fun push(batch: PairedSyncQueueStore.PendingBatch): PairedSyncQueueCoordinator.PushResult {
            return try {
              val grant = activeRequestGrant()
              val actorId = requestActorId()
              val sendFence = captureAuthBoundNetworkFence(
                profile = profile,
                actorId = actorId,
                authGrantId = grant.getString("authGrantId"),
              )
              val body = PairedHubProtocol.buildSyncPushBody(
                profile,
                actorId,
                grant.getString("authGrantId"),
                batch.lastPulledServerSeq,
                batch.operations,
              )
              PairedSyncQueueCoordinator.PushResult.Success(
                signedPost(currentOffer(), "/sync/v1/push", body, sendFence),
              ) { commit ->
                synchronized(authStateLock) {
                  try {
                    requireAuthBoundNetworkFence(sendFence)
                    require(currentProfile().spkiSha256 == profile.spkiSha256) { "AUTH_SESSION_SUPERSEDED" }
                  } catch (error: Exception) {
                    throw QueueSessionChangedException(error)
                  }
                  commit()
                }
              }
            } catch (error: Exception) {
              val code = classifyNativeError(error, "SYNC_PUSH_FAILED")
              if (code == "DEVICE_REVOKED") markConfirmedDeviceRevoked()
              val queuedCode = PairedHubProtocol.queuedWorkHttpError(code, (error as? HubException)?.httpStatus) ?: code
              PairedSyncQueueCoordinator.PushResult.Failure(queuedCode)
            }
          }
        })
        if (result !in setOf(PairedSyncQueueCoordinator.DrainResult.AWAITING_AUTH, PairedSyncQueueCoordinator.DrainResult.AWAITING_NETWORK)) {
          val benefitResult = syncQueueCoordinator.drainBenefit(currentQueueScope()) { pending ->
            val expected = currentBenefitBinding()
            require(PairedHubProtocol.canonicalJson(BenefitSyncQueueStore.scope(expected)) == PairedHubProtocol.canonicalJson(pending.scope)) { "BENEFIT_QUEUE_SCOPE_MISMATCH" }
            performBenefitExchange(JSONObject().put("action", pending.action).put("request", pending.request).put("expected", expected))
          }
          if (benefitResult != PairedSyncQueueCoordinator.DrainResult.IDLE) result = benefitResult
        }
        if (result !in setOf(PairedSyncQueueCoordinator.DrainResult.AWAITING_AUTH, PairedSyncQueueCoordinator.DrainResult.AWAITING_NETWORK)) {
          val appointmentResult = syncQueueCoordinator.drainAppointment(currentQueueScope()) { pending ->
            val expected = currentBenefitBinding()
            require(PairedHubProtocol.canonicalJson(AppointmentSyncQueueStore.scope(expected)) == PairedHubProtocol.canonicalJson(pending.scope)) { "APPOINTMENT_QUEUE_SCOPE_MISMATCH" }
            performAppointmentExchange(JSONObject().put("action", "exchange").put("request", pending.request).put("expected", expected))
          }
          if (appointmentResult != PairedSyncQueueCoordinator.DrainResult.IDLE) result = appointmentResult
        }
        }
      },
    ) { error ->
      if (error != null) {
        val code = classifyNativeError(error, "SYNC_PUSH_FAILED")
        result = when (PairedSyncQueuePolicy.failureDisposition(code)) {
          PairedSyncQueuePolicy.FailureDisposition.RETRY_NETWORK -> {
            PairedSyncQueueCoordinator.DrainResult.AWAITING_NETWORK
          }
          PairedSyncQueuePolicy.FailureDisposition.WAIT_FOR_AUTH -> {
            runCatching { generalQueue?.pauseForAuthBoundary(code) }
            PairedSyncQueueCoordinator.DrainResult.AWAITING_AUTH
          }
          PairedSyncQueuePolicy.FailureDisposition.REQUIRE_REVIEW -> {
            PairedSyncQueueCoordinator.DrainResult.REVIEW_REQUIRED
          }
        }
      }
      completion(result)
    }
  }

  private fun currentQueueScope(): PairedSyncQueueStore.QueueScope {
    val profile = currentProfile()
    return PairedSyncQueueStore.QueueScope(profile.realmId, profile.deviceId, profile.storeId)
  }

  private fun captureAuthBoundNetworkFence(
    profile: PairedHubProtocol.DeviceProfile,
    actorId: String,
    authGrantId: String,
    expectedGeneration: Long? = null,
  ): AuthBoundNetworkRequestPolicy.Fence = synchronized(authStateLock) {
    val currentGeneration = prefs.getLong("authGeneration", 0)
    if (expectedGeneration != null && !AuthBoundNetworkRequestPolicy.mayCaptureAfterGrantResolution(
        initialGeneration = expectedGeneration,
        currentGeneration = currentGeneration,
      )) {
      throw HubException("AUTH_SESSION_SUPERSEDED")
    }
    val fence = AuthBoundNetworkRequestPolicy.Fence(
      generation = currentGeneration,
      realmId = profile.realmId,
      deviceId = profile.deviceId,
      storeId = profile.storeId,
      actorId = actorId,
      authGrantId = authGrantId,
    )
    requireAuthBoundNetworkFence(fence)
    fence
  }

  private fun requireAuthBoundNetworkFence(fence: AuthBoundNetworkRequestPolicy.Fence) {
    val entryAllowed = runCatching {
      ensureAuthenticationEntryAllowed()
      true
    }.getOrDefault(false)
    val profile = runCatching { currentProfile() }.getOrNull()
    val remote = currentStaffPrivateSession()?.takeIf { it.grant.optString("authGrantId") == fence.authGrantId }
    val grant = remote?.grant ?: runCatching { decryptGrant() }.getOrNull()
    val currentGrantId = grant?.optString("authGrantId")?.takeIf { it.isNotBlank() }
    val grantExpired = grant == null || PairedHubProtocol.isGrantExpired(grant.optString("expiresAt"))
    if (profile == null || !AuthBoundNetworkRequestPolicy.isCurrent(
        fence = fence,
        currentGeneration = prefs.getLong("authGeneration", 0),
        currentRealmId = profile.realmId,
        currentDeviceId = profile.deviceId,
        currentStoreId = profile.storeId,
        currentActorId = if (remote != null) localAuthorization?.staffId else prefs.getString("actorId", null)?.takeIf { it.isNotBlank() },
        currentAuthGrantId = currentGrantId,
        currentGrantExpired = grantExpired,
        authenticationEntryAllowed = entryAllowed,
      )) {
      throw HubException("AUTH_SESSION_SUPERSEDED")
    }
  }

  private fun openAuthBoundRequestBodyStream(
    connection: HttpsURLConnection,
    fence: AuthBoundNetworkRequestPolicy.Fence,
  ): java.io.OutputStream {
    synchronized(authStateLock) {
      requireAuthBoundNetworkFence(fence)
      pendingAuthBoundConnections.add(connection)
    }
    return try {
      // TLS/network selection may block, so it must never hold authStateLock.
      val output = connection.outputStream
      synchronized(authStateLock) {
        requireAuthBoundNetworkFence(fence)
        pendingAuthBoundConnections.remove(connection)
      }
      // Once the connected stream is promoted, this is an in-flight request.
      // Later logout/switch prevents future sends but does not reinterpret an
      // already-started request as belonging to the replacement session.
      output
    } catch (error: Exception) {
      synchronized(authStateLock) { pendingAuthBoundConnections.remove(connection) }
      runCatching { connection.disconnect() }
      throw error
    }
  }

  private fun resumeSyncQueueIfSessionActive() {
    if (assignedOnly) return
    if (localAuthorization != null || hasActiveGrant()) {
      runCatching { generalQueue?.authenticationRestored() }
    }
  }

  private fun validateQueuedSyncScope(
    operations: JSONArray,
    expected: PairedSyncQueueStore.QueueScope,
  ) {
    for (index in 0 until operations.length()) {
      val operation = operations.optJSONObject(index) ?: throw HubException("INVALID_ENVELOPE")
      val payload = operation.optJSONObject("payload") ?: throw HubException("INVALID_ENVELOPE")
      val storeId = payload.optString("storeId", PairedHubProtocol.DEFAULT_STORE_ID)
      if (operation.optString("realmId") != expected.realmId ||
        operation.optString("deviceId") != expected.deviceId ||
        storeId != expected.storeId
      ) {
        throw HubException("SYNC_QUEUE_SCOPE_MISMATCH")
      }
    }
  }

  private fun reject(invoke: Invoke, code: String, error: Exception) {
    val nativeCode = classifyNativeError(error, code)
    if (nativeCode == "DEVICE_REVOKED") markConfirmedDeviceRevoked()
    val workError = PairedHubProtocol.workPublicErrorEnvelope(nativeCode)
    if (workError != null) invoke.resolve(JSObject.fromJSONObject(workError))
    else invoke.reject(nativeCode, nativeCode)
  }

  private fun markConfirmedDeviceRevoked() {
    stopVoiceCapture("device_revoked")
    runCatching { generalQueue?.pauseForAuthBoundary("DEVICE_REVOKED") }
    synchronized(authStateLock) {
      localAuthorization = null
      runCatching { offlineAuthStore.invalidateAllCredentials() }
      runCatching { clearAuthenticationState(preserveLastActor = true) }
      prefs.edit()
        .putLong("authGeneration", LocalAuthSessionPolicy.nextGeneration(prefs.getLong("authGeneration", 0)))
        .putBoolean("mobileSocialObservationAllowed", false)
        .putBoolean("localAuthorizationRevoked", true)
        .commit()
    }
  }

  private fun classifyNativeError(error: Exception, fallbackCode: String): String {
    (error as? HubException)?.codeName?.let { return it }
    (error as? LocalOfflineAuthException)?.codeName?.let { return it }
    error.message?.takeIf { it.matches(Regex("^(HQ_|CUSTOMER_SIGNATURE_|INVALID_CUSTOMER_SIGNATURE_)[A-Z0-9_]{1,100}$")) }?.let { return it }
    (error as? QueueStoreException)?.codeName?.let { return it }
    (error as? VoiceStorageException)?.codeName?.let { return it }
    allowlistedVoiceError(error.message)?.let { return it }
    allowlistedEmergencyError(error.message)?.let { return it }
    PairedHubProtocol.workPublicErrorCandidate(error.message ?: "")?.let { return it }
    PairedHubProtocol.allowlistedErrorCode(error.message ?: "")
      ?.takeUnless { assignedOnly && it == "DEVICE_REVOKED" }?.let { return it }

    val causes = generateSequence(error as Throwable) { it.cause }.take(8).toList()
    if (causes.any { it is SSLHandshakeException }) return "FINGERPRINT_MISMATCH"
    if (causes.any {
        it is SecurityException
          || (it is SocketException && (
            it.message?.contains("EPERM", ignoreCase = true) == true
              || it.message?.contains("Operation not permitted", ignoreCase = true) == true
          ))
      }) {
      return "LOCAL_NETWORK_PERMISSION_REQUIRED"
    }
    if (causes.any { it is GeneralSecurityException }) return "DEVICE_SECURITY_FAILED"
    if (causes.any {
        it is ConnectException
          || it is NoRouteToHostException
          || it is SocketTimeoutException
          || it is UnknownHostException
          || it is IOException
      }) {
      return "HUB_UNREACHABLE"
    }
    return fallbackCode
  }

  private fun allowlistedVoiceError(raw: String?): String? {
    val code = raw?.trim() ?: return null
    return code.takeIf {
      it in setOf(
        "AUTH_REQUIRED", "INVALID_AUDIO_REQUEST", "MICROPHONE_PERMISSION_REQUIRED", "LIVE_CAPTION_TABLET_BUSY", "LIVE_CAPTION_TABLET_NOT_READY",
        "VOICE_AUDIO_FORMAT_UNAVAILABLE", "VOICE_BIND_FAILED", "VOICE_CAPTURE_FAILED",
        "VOICE_AUDIO_DELETED",
        "VOICE_CAPTURE_INVALID", "VOICE_CAPTURE_READ_FAILED", "VOICE_CAPTURE_START_FAILED",
        "VOICE_CURSOR_INVALID", "VOICE_DELETE_FAILED", "VOICE_DELETE_NOT_ALLOWED",
        "VOICE_DELETE_NOT_ELIGIBLE", "VOICE_DELETE_REASON_REQUIRED", "VOICE_DELETE_TARGETS_REQUIRED",
        "VOICE_DELETE_CONFIRMATION_REQUIRED", "VOICE_DELETE_PREVIEW_EXPIRED",
        "VOICE_DELETE_PREVIEW_INVALID", "VOICE_DELETE_PREVIEW_NOT_FOUND", "VOICE_DELETE_RECEIPT_INVALID",
        "VOICE_FLUSH_FAILED", "VOICE_FOREGROUND_REQUIRED", "VOICE_FOREGROUND_START_FAILED",
        "VOICE_INCOMPLETE_TAIL_RECOVERED", "VOICE_INPUT_SILENCED", "VOICE_LIST_FAILED",
        "VOICE_MICROPHONE_LOST", "VOICE_PERMISSION_REQUEST_ACTIVE", "VOICE_PERMISSION_REQUEST_INVALID",
        "VOICE_PLAYBACK_ACTIVE", "VOICE_PLAYBACK_FAILED", "VOICE_PLAYBACK_UNAVAILABLE",
        "VOICE_POLICY_FAILED", "VOICE_PROCESS_INTERRUPTED", "VOICE_RECORD_INVALID",
        "VOICE_RECORDING_ACTIVE", "VOICE_RECORDING_MISMATCH", "VOICE_RECORDING_NOT_ACTIVE",
        "VOICE_RECORDING_NOT_FOUND", "VOICE_RETENTION_POLICY_INVALID", "VOICE_SAMPLE_RATE_CHANGED",
        "VOICE_SAMPLE_RATE_UNSUPPORTED", "VOICE_SCOPE_ALREADY_BOUND", "VOICE_SCOPE_INVALID",
        "VOICE_SCOPE_NOT_BOUND", "VOICE_SCOPE_NOT_FOUND", "VOICE_SEGMENT_NOT_FOUND",
        "VOICE_SEGMENT_PROTECTED", "VOICE_SEGMENT_STATE_INVALID", "VOICE_START_FAILED",
        "VOICE_STATUS_FAILED", "VOICE_STOP_FAILED", "VOICE_STORAGE_AUTH_FAILED",
        "VOICE_STORAGE_FAILED", "VOICE_STORAGE_INVALID", "VOICE_STORAGE_UNAVAILABLE",
        "VOICE_STORAGE_VERSION_UNSUPPORTED",
        "VOICE_SUMMARY_INVALID", "VOICE_SYNC_FAILED", "VOICE_TEXT_INVALID",
        "VOICE_UPDATE_ACTION_INVALID", "VOICE_UPDATE_FAILED", "AUDIO_CHUNK_TOO_LARGE",
        "AUDIO_HASH_MISMATCH", "AUDIO_IDENTITY_MISMATCH", "AUDIO_INCOMPLETE",
        "AUDIO_SCOPE_MISMATCH", "AUDIO_SEGMENT_TOO_LARGE", "AUDIO_UPLOAD_CONFLICT",
        "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED", "ENGINE_REQUIRED", "REVISION_CONFLICT",
      )
    }
  }

  private fun allowlistedEmergencyError(raw: String?): String? {
    val code = raw?.trim() ?: return null
    return code.takeIf {
      it in setOf(
        "EMERGENCY_ACTION_INVALID", "EMERGENCY_APPROVAL_REQUIRED", "EMERGENCY_FILE_CANCELLED",
        "EMERGENCY_FILE_INVALID", "EMERGENCY_FILE_TOO_LARGE", "EMERGENCY_FILE_UNAVAILABLE",
        "EMERGENCY_PROOF_INVALID", "EMERGENCY_PROVISIONING_UNAVAILABLE",
        "EMERGENCY_PROOF_REVIEW_REQUIRED",
        "EMERGENCY_REQUEST_CONSUMED", "EMERGENCY_REQUEST_EXPIRED",
        "EMERGENCY_REQUEST_PENDING", "EMERGENCY_REQUEST_MISSING",
        "EMERGENCY_PIN_MISMATCH", "REASON_REQUIRED",
      )
    }
  }

  private fun runEmergencyLocal(invoke: Invoke, block: () -> JSONObject) {
    localAuthExecutor.execute {
      try {
        val generation = captureEmergencyGeneration()
        emergencyGeneration.set(generation)
        val result = block()
        requireEmergencyGeneration(generation)
        invoke.resolve(JSObject.fromJSONObject(result))
      } catch (error: Exception) {
        reject(invoke, "EMERGENCY_FAILED", error)
      } finally {
        emergencyGeneration.remove()
      }
    }
  }

  private fun prepareEmergencyApprover(invoke: Invoke, input: JSONObject) {
    val staffId = input.optString("staffId").trim()
    val pin = input.optString("pin")
    require(staffId.isNotBlank()) { "STAFF_ID_REQUIRED" }
    require(pin.matches(Regex("^\\d{6}$"))) { "PIN_INVALID" }
    val generation = captureEmergencyGeneration()
    runNetworkCommand(invoke, "EMERGENCY_FAILED") {
      val profile = currentProfile()
      val loginBody = JSONObject()
        .put("realmId", profile.realmId)
        .put("deviceId", profile.deviceId)
        .put("staffId", staffId)
        .put("pin", pin)
        .put("syntheticDataOnly", true)
      val login = signedPost(currentOffer(), "/auth/v1/login", loginBody)
      val publicResult = PairedHubProtocol.buildAuthPublicResult(login, profile)
      require(publicResult.optString("actorId") == staffId && publicResult.optString("role") == "director") {
        "EMERGENCY_PROVISIONING_UNAVAILABLE"
      }
      val offline = login.getJSONObject("offlineAuthorization")
      // Do not change the active React/native actor. This is a preparation-only
      // credential write followed by the exact ordinary local verifier readback.
      val reread = synchronized(authStateLock) {
        requireEmergencyGeneration(generation)
        offlineAuthStore.storeAuthorization(offline, pin, profile)
        offlineAuthStore.authenticate(
          staffId,
          pin,
          profile,
          System.currentTimeMillis(),
          SystemClock.elapsedRealtime(),
        )
      }
      require(reread.staffId == staffId && reread.role == "director") { "EMERGENCY_PROVISIONING_UNAVAILABLE" }
      val requestGrant = PairedHubProtocol.requestGrant(login, profile)
      val kitBody = JSONObject()
        .put("contractVersion", 1)
        .put("syntheticDataOnly", true)
        .put("realmId", profile.realmId)
        .put("deviceId", profile.deviceId)
        .put("requestActorId", staffId)
        .put("requestAuthGrantId", requestGrant.authGrantId)
        .put("storeId", profile.storeId)
      val kit = try {
        signedPost(currentOffer(), "/device/v1/emergency-kit", kitBody)
      } catch (error: Exception) {
        val code = classifyNativeError(error, "EMERGENCY_FAILED")
        if (code in setOf("EMERGENCY_PROVISIONING_UNAVAILABLE", "EMERGENCY_PROOF_REVIEW_REQUIRED")) {
          synchronized(authStateLock) {
            requireEmergencyGeneration(generation)
            offlineAuthStore.invalidateApproverVerifier()
          }
        }
        throw error
      }
      val delegationSigned = kit.optJSONObject("delegation")
        ?: throw HubException("EMERGENCY_PROVISIONING_UNAVAILABLE")
      val delegation = EmergencyLocalProtocol.verifyDelegation(delegationSigned, profile)
      require(delegation.approverStaff.getString("id") == staffId) { "EMERGENCY_PROVISIONING_UNAVAILABLE" }
      require(delegation.approverDevice.getString("id") == profile.deviceId) { "EMERGENCY_PROVISIONING_UNAVAILABLE" }
      val expectedDeviceKey = EmergencyLocalProtocol.publicKeyFromPem(
        delegation.approverDevice.getString("publicKeySpki"),
      )
      require(MessageDigest.isEqual(expectedDeviceKey.encoded, ensureSigningKeyPair().public.encoded)) {
        "EMERGENCY_PROVISIONING_UNAVAILABLE"
      }
      synchronized(authStateLock) {
        requireEmergencyGeneration(generation)
        offlineAuthStore.storeApproverVerifier(
          delegationSigned,
          staffId,
          delegation.approverStaff.getLong("authVersion"),
          pin,
        )
      }
      invoke.resolve(JSObject.fromJSONObject(buildEmergencyStatus()))
    }
  }

  private fun createEmergencyRequest(input: JSONObject): JSONObject {
    val profile = currentProfile()
    val staffId = input.optString("staffId").trim()
    require(staffId.isNotBlank()) { "STAFF_ID_REQUIRED" }
    val directory = offlineAuthStore.localDirectory(profile, prefs.getString("lastHubVerifiedAt", null))
    val staff = EmergencyLocalProtocol.findById(directory.getJSONArray("staffMembers"), staffId)
      ?: throw HubException("EMERGENCY_PROVISIONING_UNAVAILABLE")
    require(staff.optString("employmentState", "active") == "active") { "EMERGENCY_PROVISIONING_UNAVAILABLE" }
    require(staff.getString("role") in setOf("therapist", "director")) { "ROLE_NOT_ALLOWED" }

    val state = sanitizedEmergencyState()
    state.optJSONObject("pendingRequest")?.let { existing ->
      val existingStaffId = existing.getJSONObject("signedRequest").getJSONObject("payload").optString("staffId")
      if (existingStaffId == staffId) return buildEmergencyStatus(state)
      throw HubException("EMERGENCY_REQUEST_PENDING")
    }
    val resumeSecret = randomBase64Url(32)
    val payload = EmergencyLocalProtocol.buildRequestPayload(
      profile = profile,
      staffId = staffId,
      requestNonce = randomBase64Url(32),
      offlineAuthorizationId = "offline_author_${randomBase64Url(32)}",
      resumeSecret = resumeSecret,
      requestedAt = Instant.now(),
    )
    val signed = EmergencyLocalProtocol.sign(payload, ::signEmergency)
    state.put("pendingRequest", JSONObject()
      .put("signedRequest", signed)
      .put("resumeSecret", resumeSecret)
      .put("bootCount", currentBootCount())
      .put("createdElapsedRealtimeMillis", SystemClock.elapsedRealtime())
      .put("createdAt", payload.getString("requestedAt")))
    state.remove("incomingProof")

    val approver = validApprover(state, profile)
    if (approver != null && approver.approverDevice.getString("id") == profile.deviceId) {
      EmergencyLocalProtocol.verifyRequest(signed, approver, Instant.now(), true)
      state.put("importedRequest", signed)
    }
    saveEmergencyStateFenced(state)
    return buildEmergencyStatus(state)
  }

  private fun importEmergencyRequest(document: JSONObject): JSONObject {
    val profile = currentProfile()
    val state = sanitizedEmergencyState()
    val delegation = validApprover(state, profile)
      ?: throw HubException("EMERGENCY_PROVISIONING_UNAVAILABLE")
    val verified = EmergencyLocalProtocol.verifyRequest(document, delegation, Instant.now(), true)
    require(delegation.approverDevice.getString("id") == profile.deviceId) { "EMERGENCY_PROVISIONING_UNAVAILABLE" }
    state.put("importedRequest", verified.signed)
    saveEmergencyStateFenced(state)
    return buildEmergencyStatus(state)
  }

  private fun approveEmergencyRequest(input: JSONObject): JSONObject {
    val pin = input.optString("pin")
    val reason = input.optString("reason").trim()
    require(pin.matches(Regex("^\\d{6}$"))) { "PIN_INVALID" }
    require(reason.isNotBlank()) { "REASON_REQUIRED" }
    val profile = currentProfile()
    sanitizedEmergencyState()
    val approverRecord = synchronized(authStateLock) {
      requireEmergencyGeneration()
      offlineAuthStore.verifyApproverPin(
        pin,
        System.currentTimeMillis(),
        SystemClock.elapsedRealtime(),
      )
    }
    val state = synchronized(authStateLock) { offlineAuthStore.emergencyState() }
    val delegation = EmergencyLocalProtocol.verifyDelegation(approverRecord.getJSONObject("delegation"), profile)
    require(delegation.approverDevice.getString("id") == profile.deviceId) { "EMERGENCY_PROVISIONING_UNAVAILABLE" }
    val requestSigned = state.optJSONObject("importedRequest")
      ?: throw HubException("EMERGENCY_REQUEST_MISSING")
    val request = EmergencyLocalProtocol.verifyRequest(requestSigned, delegation, Instant.now(), true)
    requireObservedStaffCurrent(state, delegation.approverStaff)
    requireObservedStaffCurrent(state, request.staff)
    val proofs = state.optJSONObject("outgoingProofs") ?: JSONObject().also { state.put("outgoingProofs", it) }
    val existing = proofs.optJSONObject(request.requestHash)
    val proof = if (existing != null) {
      EmergencyLocalProtocol.verifyProof(existing, profile, Instant.now(), true, expectedTargetDeviceId = null).proof
    } else {
      val grantPayload = EmergencyLocalProtocol.buildGrantPayload(request, delegation, reason, Instant.now())
      val grant = EmergencyLocalProtocol.sign(grantPayload, ::signEmergency)
      EmergencyLocalProtocol.buildProof(delegation.signed, request.signed, grant).also {
        EmergencyLocalProtocol.verifyProof(it, profile, Instant.now(), true, expectedTargetDeviceId = null)
        proofs.put(request.requestHash, it)
      }
    }
    state.put("selectedOutgoingHash", request.requestHash)
    val pending = state.optJSONObject("pendingRequest")
    if (pending != null && pendingMatchesProof(pending, proof)) {
      state.put("incomingProof", proof)
    }
    saveEmergencyStateFenced(state)
    return buildEmergencyStatus(state)
  }

  private fun importEmergencyApproval(document: JSONObject): JSONObject {
    val profile = currentProfile()
    val state = sanitizedEmergencyState()
    val proof = EmergencyLocalProtocol.verifyProof(document, profile, Instant.now(), true)
    requireDelegationNotOlder(state, proof.delegation)
    requireObservedStaffCurrent(state, proof.request.staff)
    val pending = state.optJSONObject("pendingRequest") ?: throw HubException("EMERGENCY_REQUEST_MISSING")
    require(pendingMatchesProof(pending, proof.proof)) { "EMERGENCY_PROOF_INVALID" }
    state.put("incomingProof", proof.proof)
    rememberDelegationObservation(state, proof.delegation)
    saveEmergencyStateFenced(state)
    return buildEmergencyStatus(state)
  }

  private fun applyEmergencyApproval(input: JSONObject): JSONObject {
    val pin = input.optString("pin")
    val confirmPin = input.optString("confirmPin")
    require(pin.matches(Regex("^\\d{6}$"))) { "PIN_INVALID" }
    require(pin == confirmPin) { "EMERGENCY_PIN_MISMATCH" }
    val profile = currentProfile()
    val state = sanitizedEmergencyState()
    val proofDocument = state.optJSONObject("incomingProof") ?: throw HubException("EMERGENCY_APPROVAL_REQUIRED")
    val proof = EmergencyLocalProtocol.verifyProof(proofDocument, profile, Instant.now(), true)
    requireDelegationNotOlder(state, proof.delegation)
    requireObservedStaffCurrent(state, proof.request.staff)
    val pending = state.optJSONObject("pendingRequest") ?: throw HubException("EMERGENCY_REQUEST_MISSING")
    require(pendingMatchesProof(pending, proof.proof)) { "EMERGENCY_PROOF_INVALID" }
    val secret = pending.getString("resumeSecret")
    require(EmergencyLocalProtocol.resumeSecretCommitment(secret) == proof.grant.getString("resumeSecretCommitment")) {
      "EMERGENCY_PROOF_INVALID"
    }
    val requestHash = proof.request.requestHash
    if (state.optJSONObject("consumedRequests")?.has(requestHash) == true) {
      throw HubException("EMERGENCY_REQUEST_CONSUMED")
    }
    val rawAuthorization = JSONObject()
      .put("id", proof.grant.getString("offlineAuthorizationId"))
      .put("resumeSecret", secret)
      .put("staffId", proof.grant.getString("staffId"))
      .put("displayName", proof.request.staff.getString("displayName"))
      .put("role", proof.grant.getString("role"))
      .put("storeId", profile.storeId)
      .put("realmId", profile.realmId)
      .put("deviceId", profile.deviceId)
      .put("issuedAt", proof.grant.getString("approvedAt"))
      .put("authVersion", proof.grant.getLong("authVersion"))
    val (saved, reread) = synchronized(authStateLock) {
      requireEmergencyGeneration()
      requireEmergencyObservationCurrent(state)
      val stored = offlineAuthStore.applyEmergencyAuthorization(
        rawAuthorization,
        pin,
        proof.proof,
        requestHash,
        profile,
      )
      stored to offlineAuthStore.authenticate(
        stored.staffId,
        pin,
        profile,
        System.currentTimeMillis(),
        SystemClock.elapsedRealtime(),
      )
    }
    require(reread.id == saved.id && reread.staffId == saved.staffId) { "DEVICE_SECURITY_FAILED" }
    val updated = offlineAuthStore.emergencyState()
    updated.put("lastPreparedStaffId", saved.staffId)
    updated.put("lastPreparedStaffName", saved.displayName)
    saveEmergencyStateFenced(updated)
    // Deliberately leave localAuthorization/current actor unchanged. The caller
    // re-reads the local directory and performs the ordinary local PIN login.
    return buildEmergencyStatus(updated)
  }

  private fun buildEmergencyStatus(initial: JSONObject? = null): JSONObject {
    val state = initial ?: sanitizedEmergencyState()
    val profile = currentProfile()
    val delegation = validApprover(state, profile)
    val pending = state.optJSONObject("pendingRequest")
    val pendingPayload = pending?.optJSONObject("signedRequest")?.optJSONObject("payload")
    val imported = state.optJSONObject("importedRequest")?.let { signed ->
      delegation?.let {
        runCatching {
          val verified = EmergencyLocalProtocol.verifyRequest(signed, it, Instant.now(), true)
          requireObservedStaffCurrent(state, verified.staff)
          verified
        }.getOrNull()
      }
    }
    val incoming = state.optJSONObject("incomingProof")?.let { proof ->
      runCatching {
        EmergencyLocalProtocol.verifyProof(proof, profile, Instant.now(), true, expectedTargetDeviceId = null)
      }.getOrNull()
    }
    val incomingApplicable = incoming != null && pending != null && pendingMatchesProof(pending, incoming.proof) &&
      runCatching { requireObservedStaffCurrent(state, incoming.request.staff) }.isSuccess
    val selectedHash = state.optString("selectedOutgoingHash")
    val outgoing = state.optJSONObject("outgoingProofs")?.optJSONObject(selectedHash)?.let { proof ->
      runCatching { EmergencyLocalProtocol.verifyProof(proof, profile, Instant.now(), true) }.getOrNull()
    }
    val localStaffId = pendingPayload?.optString("staffId")?.takeIf(String::isNotBlank)
      ?: state.optString("lastPreparedStaffId").takeIf(String::isNotBlank)
    return JSONObject()
      .put("approverReady", delegation != null)
      .put("approverStaffId", delegation?.approverStaff?.optString("id") ?: JSONObject.NULL)
      .put("approverName", delegation?.approverStaff?.optString("displayName") ?: JSONObject.NULL)
      .put("requestPending", pending != null)
      .put("requestStaffId", pendingPayload?.optString("staffId") ?: JSONObject.NULL)
      .put("requestExpiresAt", pendingPayload?.optString("requestedAt")?.let {
        Instant.parse(it).plusSeconds(EmergencyLocalProtocol.REQUEST_TTL_SECONDS).toString()
      } ?: JSONObject.NULL)
      .put("importedRequest", imported?.let {
        JSONObject()
          .put("staffId", it.staff.getString("id"))
          .put("staffName", it.staff.getString("displayName"))
          .put("deviceName", it.targetDevice.getString("displayName"))
      } ?: JSONObject.NULL)
      .put("approvalReady", incomingApplicable)
      .put("approvalShareReady", outgoing != null)
      .put("approvalStaffName", incoming?.request?.staff?.optString("displayName")
        ?: outgoing?.request?.staff?.optString("displayName")
        ?: state.optString("lastPreparedStaffName").takeIf(String::isNotBlank)
        ?: JSONObject.NULL)
      .put("localCredentialAvailable", localStaffId?.let(offlineAuthStore::hasCredential) ?: false)
  }

  private fun sanitizedEmergencyState(): JSONObject = synchronized(authStateLock) {
    val state = offlineAuthStore.emergencyState()
    var changed = false
    val now = Instant.now()
    val pending = state.optJSONObject("pendingRequest")
    if (pending != null) {
      val requestedAt = pending.optJSONObject("signedRequest")?.optJSONObject("payload")?.optString("requestedAt")
      val validTime = runCatching {
        val instant = Instant.parse(requestedAt)
        !now.isBefore(instant) && Duration.between(instant, now).seconds <= EmergencyLocalProtocol.REQUEST_TTL_SECONDS
      }.getOrDefault(false)
      val createdElapsed = pending.optLong("createdElapsedRealtimeMillis", Long.MAX_VALUE)
      val elapsedAge = SystemClock.elapsedRealtime() - createdElapsed
      val bootChanged = pending.optInt("bootCount", Int.MIN_VALUE) != currentBootCount() ||
        createdElapsed == Long.MAX_VALUE || SystemClock.elapsedRealtime() < createdElapsed
      val monotonicExpired = elapsedAge < 0 || elapsedAge > EmergencyLocalProtocol.REQUEST_TTL_SECONDS * 1_000L
      if (!validTime || bootChanged || monotonicExpired) {
        state.remove("pendingRequest")
        state.remove("incomingProof")
        changed = true
      }
    }
    val imported = state.optJSONObject("importedRequest")
    if (imported != null) {
      val requestedAt = imported.optJSONObject("payload")?.optString("requestedAt")
      val fresh = runCatching {
        val instant = Instant.parse(requestedAt)
        val age = Duration.between(instant, now)
        !age.isNegative && age <= Duration.ofSeconds(EmergencyLocalProtocol.REQUEST_TTL_SECONDS)
      }.getOrDefault(false)
      if (!fresh) {
        state.remove("importedRequest")
        changed = true
      }
    }
    if (changed) {
      if (hasCompleteIdentityProfile() && !prefs.getBoolean("unpairConfirmationPending", false)) {
        offlineAuthStore.saveEmergencyState(state)
      }
      return offlineAuthStore.emergencyState()
    }
    state
  }

  private fun validApprover(
    state: JSONObject,
    profile: PairedHubProtocol.DeviceProfile,
  ): EmergencyLocalProtocol.VerifiedDelegation? {
    val record = state.optJSONObject("approver") ?: return null
    val delegation = runCatching {
      EmergencyLocalProtocol.verifyDelegation(record.getJSONObject("delegation"), profile)
    }.getOrNull() ?: return null
    if (record.optString("staffId") != delegation.approverStaff.optString("id") ||
      record.optLong("authVersion", -1) != delegation.approverStaff.optLong("authVersion", -2) ||
      delegation.approverDevice.optString("id") != profile.deviceId ||
      !state.optBoolean("delegationActive", true) ||
      state.optString("latestDelegationId", delegation.payload.optString("delegationId")) !=
        delegation.payload.optString("delegationId") ||
      state.optLong("latestDelegationEpoch", delegation.payload.optLong("delegationEpoch")) !=
        delegation.payload.optLong("delegationEpoch") ||
      state.optLong("latestSnapshotRevision", delegation.payload.optLong("snapshotRevision")) !=
        delegation.payload.optLong("snapshotRevision")
    ) return null
    return delegation
  }

  private fun requireDelegationNotOlder(
    state: JSONObject,
    delegation: EmergencyLocalProtocol.VerifiedDelegation,
  ) {
    EmergencyLocalProtocol.requireDelegationNotOlder(state, delegation.payload)
  }

  private fun requireObservedStaffCurrent(state: JSONObject, delegatedStaff: JSONObject) {
    val observed = state.optJSONObject("observedStaff")
      ?.optJSONObject(delegatedStaff.getString("id"))
    EmergencyLocalProtocol.requireObservedStaffCurrent(observed, delegatedStaff, currentProfile().storeId)
  }

  private fun rememberDelegationObservation(
    state: JSONObject,
    delegation: EmergencyLocalProtocol.VerifiedDelegation,
  ) {
    EmergencyLocalProtocol.rememberNewerDelegation(state, delegation.payload)
  }

  private fun pendingMatchesProof(pending: JSONObject, proof: JSONObject): Boolean {
    val pendingSigned = pending.optJSONObject("signedRequest") ?: return false
    val proofRequest = proof.optJSONObject("request") ?: return false
    return MessageDigest.isEqual(
      PairedHubProtocol.canonicalJson(pendingSigned).toByteArray(Charsets.UTF_8),
      PairedHubProtocol.canonicalJson(proofRequest).toByteArray(Charsets.UTF_8),
    )
  }

  private fun requestForSharing(): JSONObject {
    val pending = sanitizedEmergencyState().optJSONObject("pendingRequest")
      ?: throw HubException("EMERGENCY_REQUEST_MISSING")
    return pending.getJSONObject("signedRequest")
  }

  private fun approvalForSharing(): JSONObject {
    val state = sanitizedEmergencyState()
    val hash = state.optString("selectedOutgoingHash")
    return state.optJSONObject("outgoingProofs")?.optJSONObject(hash)
      ?: throw HubException("EMERGENCY_APPROVAL_REQUIRED")
  }

  private fun shareEmergencyFile(invoke: Invoke, document: JSONObject, fileName: String) {
    val generation = captureEmergencyGeneration()
    val bytes = document.toString().toByteArray(Charsets.UTF_8)
    require(bytes.size <= EmergencyLocalProtocol.MAX_FILE_BYTES) { "EMERGENCY_FILE_TOO_LARGE" }
    val directory = File(activity.cacheDir, "emergency-sharing")
    if (!directory.exists() && !directory.mkdirs()) throw HubException("EMERGENCY_FILE_UNAVAILABLE")
    val file = File(directory, fileName)
    try {
      FileOutputStream(file).use { it.write(bytes) }
    } catch (_: IOException) {
      throw HubException("EMERGENCY_FILE_UNAVAILABLE")
    }
    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
    val share = Intent(Intent.ACTION_SEND)
      .setType("application/json")
      .putExtra(Intent.EXTRA_STREAM, uri)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    requireEmergencyGeneration(generation)
    activity.startActivity(Intent.createChooser(share, "비상 승인 파일 공유"))
    invoke.resolve(JSObject.fromJSONObject(buildEmergencyStatus()))
  }

  private fun readEmergencyFile(input: InputStream): ByteArray {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    while (true) {
      val read = input.read(buffer)
      if (read == -1) break
      output.write(buffer, 0, read)
      if (output.size() > EmergencyLocalProtocol.MAX_FILE_BYTES) throw HubException("EMERGENCY_FILE_TOO_LARGE")
    }
    return output.toByteArray()
  }

  private fun signEmergency(bytes: ByteArray): String {
    val keyStore = KeyStore.getInstance("AndroidKeyStore")
    keyStore.load(null)
    val privateKey = keyStore.getKey(SIGNING_ALIAS, null) as? java.security.PrivateKey
      ?: throw HubException("DEVICE_SECURITY_FAILED")
    val signature = Signature.getInstance("SHA256withECDSA")
    signature.initSign(privateKey)
    signature.update(bytes)
    return PairedHubProtocol.base64Url(signature.sign())
  }

  private fun randomBase64Url(bytes: Int): String = PairedHubProtocol.base64Url(
    ByteArray(bytes).also(SecureRandom()::nextBytes),
  )

  private fun currentBootCount(): Int = Settings.Global.getInt(activity.contentResolver, Settings.Global.BOOT_COUNT, -1)

  private fun captureEmergencyGeneration(): Long = synchronized(authStateLock) {
    ensureAuthenticationEntryAllowed()
    prefs.getLong("authGeneration", 0)
  }

  private fun requireEmergencyGeneration(expected: Long? = emergencyGeneration.get()) = synchronized(authStateLock) {
    ensureAuthenticationEntryAllowed()
    if (expected == null || prefs.getLong("authGeneration", 0) != expected) {
      throw HubException("AUTH_SESSION_SUPERSEDED")
    }
  }

  private fun saveEmergencyStateFenced(state: JSONObject) = synchronized(authStateLock) {
    requireEmergencyGeneration()
    requireEmergencyObservationCurrent(state)
    offlineAuthStore.saveEmergencyState(state)
  }

  private fun requireEmergencyObservationCurrent(state: JSONObject) {
    val current = offlineAuthStore.emergencyState()
    if (state.optLong("observationRevision", 0) != current.optLong("observationRevision", 0) ||
      state.optLong("stateRevision", 0) != current.optLong("stateRevision", 0)
    ) {
      throw HubException("EMERGENCY_PROOF_REVIEW_REQUIRED")
    }
  }

  private fun scanPairingQr(invoke: Invoke) {
    val options = GmsBarcodeScannerOptions.Builder()
      .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
      .build()
    val scanner = GmsBarcodeScanning.getClient(activity, options)
    scanner.startScan()
      .addOnSuccessListener { barcode ->
        val payload = barcode.rawValue ?: ""
        try {
          beginScannedPairing(
            invoke,
            PairedHubProtocol.parseScannedPairingBootstrap(payload),
            reconnect = false,
          )
        } catch (error: Exception) {
          reject(invoke, "PAIR_FAILED", error)
        }
      }
      .addOnCanceledListener {
        invoke.reject("QR_SCAN_CANCELLED", "QR_SCAN_CANCELLED")
      }
      .addOnFailureListener {
        invoke.reject("QR_SCANNER_UNAVAILABLE", "QR_SCANNER_UNAVAILABLE")
      }
  }

  private fun discoverLanApprovalCandidates(): JSObject {
    val wifiNetwork = currentLanWifiNetworkOrNull() ?: throw HubException("WIFI_REQUIRED")
    val verified = discoverHubViaUdp(wifiNetwork, preferredHost = null).mapNotNull { advertised ->
      if (!allowsFieldVisitPairing(advertised.realmId)) return@mapNotNull null
      val probeProfile = PairedHubProtocol.DeviceProfile(
        endpoint = advertised.endpoint.toString(),
        realmId = advertised.realmId,
        certDerBase64 = "",
        spkiSha256 = advertised.spkiSha256,
        deviceId = "LAN-DISCOVERY",
        storeId = PairedHubProtocol.DEFAULT_STORE_ID,
      )
      val discovered = probeHubCandidate(
        wifiNetwork,
        advertised.endpoint.host,
        probeProfile,
        sslContextForSpkiPin(advertised.spkiSha256).socketFactory,
      ) ?: return@mapNotNull null
      LanApprovalCandidate(
        id = "candidate_${UUID.randomUUID()}",
        label = advertised.endpoint.host,
        network = wifiNetwork,
        endpoint = discovered.endpoint,
        realmId = advertised.realmId,
        spkiSha256 = advertised.spkiSha256,
        certDerBase64 = discovered.certDerBase64,
        authorityInstanceId = discovered.authorityInstanceId,
      )
    }
    synchronized(lanApprovalLock) {
      lanApprovalCandidates.clear()
      verified.forEach { candidate -> lanApprovalCandidates[candidate.id] = candidate }
    }
    val candidates = JSONArray()
    verified.forEach { candidate ->
      candidates.put(JSONObject()
        .put("id", candidate.id)
        .put("label", candidate.label)
        .put("endpoint", candidate.endpoint.toString())
        .put("realmId", candidate.realmId)
        .put("hubSpkiSha256", candidate.spkiSha256))
    }
    return JSObject()
      .put("state", "discovered")
      .put("candidates", candidates)
      .put("syntheticDataOnly", true)
      .put("realCustomerDataAllowed", false) as JSObject
  }

  private fun beginLanApproval(payload: JSONObject): JSObject {
    synchronized(lanApprovalLock) {
      lanApprovalAttempt?.let { existing ->
        if (!isLanAttemptExpired(existing)) throw HubException("LAN_APPROVAL_IN_PROGRESS")
        lanApprovalAttempt = null
      }
    }
    val candidateId = payload.optString("candidateId")
    val candidate = synchronized(lanApprovalLock) { lanApprovalCandidates[candidateId] }
      ?: throw HubException("LAN_APPROVAL_CANDIDATE_NOT_FOUND")
    val hasStoredIdentity = prefs.contains("deviceId")
    val recovery = hasCompleteIdentityProfile()
    if (hasStoredIdentity && !recovery) throw HubException("RECOVERY_PROFILE_INVALID")
    val current = if (recovery) currentProfile() else null
    if (recovery) {
      PairedIdentityPolicy.recoveryProfileError(hasSigningKey())?.let { throw HubException(it) }
      require(current!!.realmId == candidate.realmId) { "REALM_MISMATCH" }
    }
    val expectedAuthority = prefs.getString("authorityInstanceId", null)?.takeIf(String::isNotBlank)
    val identityChanges = recovery && (
      current!!.spkiSha256 != candidate.spkiSha256 ||
        (expectedAuthority != null && expectedAuthority != candidate.authorityInstanceId)
      )
    if (identityChanges && !payload.optBoolean("confirmIdentityRecovery", false)) {
      throw HubException("DEVICE_RECOVERY_CONFIRMATION_REQUIRED")
    }
    val keyPair = if (recovery) existingSigningKeyPairForRecovery() else ensureSigningKeyPair()
    val deviceId = current?.deviceId ?: "dev_${UUID.randomUUID()}"
    val keyFingerprint = "sha256:${PairedHubProtocol.sha256Base64Url(keyPair.public.encoded)}"
    val offer = candidate.offer()
    val info = LanApprovalProtocol.parseServerInfo(
      getJsonWithPeerCertificate(offer, LanApprovalProtocol.INFO_PATH, candidate.network),
      candidate.endpoint.toString(),
      candidate.realmId,
      candidate.spkiSha256,
    )
    if (recovery) require(info.base.getString("storeId") == current!!.storeId) { "STORE_NOT_ALLOWED" }
    val mode = if (recovery) "recover" else "new"
    val context = LanApprovalProtocol.clientContext(
      info,
      deviceId,
      keyFingerprint,
      mode,
      current?.spkiSha256 ?: "",
    )
    val clientNonce = LanApprovalProtocol.randomNonce()
    val clientCommit = LanApprovalProtocol.clientCommit(context, clientNonce)
    val generation = prefs.getLong("authGeneration", 0)
    val profileFence = current?.let { "${it.realmId}|${it.storeId}|${it.deviceId}|${it.spkiSha256}" }
    val pending = LanApprovalAttempt(
      candidate = candidate,
      info = info,
      context = context,
      deviceId = deviceId,
      keyPair = keyPair,
      recovery = recovery,
      identityRecovery = identityChanges,
      generation = generation,
      approvalEpoch = lanApprovalEpoch.get(),
      profileFence = profileFence,
      clientNonce = clientNonce,
      clientCommit = clientCommit,
      transcriptHash = "",
      sas = "",
      pairingBootstrap = null,
      profileCommitted = AtomicBoolean(false),
    )
    val hello = postLanApproval(
      pending,
      LanApprovalProtocol.HELLO_PATH,
      "hello",
      JSONObject()
        .put("context", context)
        .put("clientCommit", clientCommit)
        .put("publicKeyPem", publicKeyPem(keyPair)),
    )
    val serverNonce = LanApprovalProtocol.verifyServerReveal(info, hello)
    val transcriptHash = LanApprovalProtocol.transcriptHash(context, clientCommit, clientNonce, serverNonce)
    val comparison = postLanApproval(
      pending,
      LanApprovalProtocol.REVEAL_PATH,
      "reveal",
      JSONObject().put("clientNonce", clientNonce),
    )
    LanApprovalProtocol.validateComparisonResponse(
      comparison,
      info.base.getString("sessionId"),
      transcriptHash,
      info.expiresAt,
    )
    val attempt = pending.copy(
      transcriptHash = transcriptHash,
      sas = LanApprovalProtocol.sas(transcriptHash),
    )
    if (attempt.approvalEpoch != lanApprovalEpoch.get() || !LanApprovalAttemptPolicy.isCurrent(
        generation,
        prefs.getLong("authGeneration", 0),
        profileFence,
        if (hasCompleteIdentityProfile()) currentProfile().let {
          "${it.realmId}|${it.storeId}|${it.deviceId}|${it.spkiSha256}"
        } else null,
      )) {
      cancelLanAttemptBestEffort(attempt)
      throw HubException("LAN_APPROVAL_ATTEMPT_SUPERSEDED")
    }
    synchronized(lanApprovalLock) { lanApprovalAttempt = attempt }
    return lanComparisonResult(attempt)
  }

  private fun confirmLanApproval(payload: JSONObject): JSObject {
    val attempt = requireLanAttempt(payload.optString("sessionId"))
    if (!payload.optBoolean("matches", false)) {
      cancelLanAttemptBestEffort(attempt)
      synchronized(lanApprovalLock) { if (lanApprovalAttempt === attempt) lanApprovalAttempt = null }
      throw HubException("LAN_APPROVAL_COMPARISON_REJECTED")
    }
    val response = try {
      postLanApproval(
        attempt,
        LanApprovalProtocol.CONFIRM_PATH,
        "confirm",
        JSONObject().put("transcriptHash", attempt.transcriptHash).put("matches", true),
      )
    } catch (error: HubException) {
      return terminalLanResultOrThrow(attempt, error)
    }
    return lanWaitingOrReadyResult(attempt, response)
  }

  private fun pollLanApproval(payload: JSONObject): JSObject {
    val attempt = requireLanAttempt(payload.optString("sessionId"))
    val response = try {
      postLanApproval(attempt, LanApprovalProtocol.STATUS_PATH, "status")
    } catch (error: HubException) {
      return terminalLanResultOrThrow(attempt, error)
    }
    return lanWaitingOrReadyResult(attempt, response)
  }

  private fun cancelLanApprovalImmediately(invoke: Invoke, payload: JSONObject) {
    try {
      val sessionId = payload.optString("sessionId")
      val attempt = synchronized(authStateLock) {
        synchronized(lanApprovalLock) {
          val current = lanApprovalAttempt ?: throw HubException("LAN_APPROVAL_SESSION_NOT_FOUND")
          if (current.sessionId != sessionId) throw HubException("LAN_APPROVAL_SESSION_MISMATCH")
          if (current.profileCommitted.get()) throw HubException("LAN_APPROVAL_ALREADY_COMPLETED")
          lanApprovalEpoch.incrementAndGet()
          lanApprovalAttempt = null
          lanApprovalCandidates.clear()
          current
        }
      }
      invoke.resolve(JSObject().put("state", "cancelled").put("sessionId", attempt.sessionId))
      runCatching {
        networkExecutor.execute { cancelLanAttemptBestEffort(attempt) }
      }
    } catch (error: Exception) {
      reject(invoke, "LAN_APPROVAL_FAILED", error)
    }
  }

  private fun completeLanApproval(payload: JSONObject): JSObject {
    val attempt = requireLanAttempt(payload.optString("sessionId"))
    val bootstrapValue = attempt.pairingBootstrap ?: run {
      val response = postLanApproval(attempt, LanApprovalProtocol.STATUS_PATH, "status")
      val state = LanApprovalProtocol.validateStatusResponse(response, attempt.sessionId)
      if (state != "approved") throw HubException("LAN_APPROVAL_NOT_READY")
      response.optString("pairingBootstrap").takeIf(String::isNotBlank)
        ?: throw HubException("LAN_APPROVAL_INVALID_RESPONSE")
    }
    val scanned = PairedHubProtocol.parseScannedPairingBootstrap(bootstrapValue)
    require(scanned.storeNetwork == null) { "LAN_APPROVAL_BOOTSTRAP_MISMATCH" }
    val pairing = scanned.pairing
    require(pairing.offer.endpoint == attempt.candidate.endpoint &&
      pairing.offer.realmId == attempt.candidate.realmId &&
      pairing.offer.spkiSha256 == attempt.candidate.spkiSha256) {
      "LAN_APPROVAL_BOOTSTRAP_MISMATCH"
    }
    val status = if (attempt.recovery) {
      completeReconnectResult(
        pairing,
        attempt.candidate.network,
        confirmIdentityRecovery = attempt.identityRecovery,
        approvalAttempt = attempt,
      )
    } else {
      completePairingResult(
        pairing.offer.raw,
        pairing.offer,
        pairing.pairingCode,
        pairing.hubSpkiSha256,
        pairing.offer.pairingVersion,
        attempt.candidate.network,
        proposedDeviceId = attempt.deviceId,
        approvalAttempt = attempt,
      )
      try {
        cacheLanApprovedDirectory(pairing.offer, attempt.candidate.network, attempt)
      } catch (error: Exception) {
        if (!attempt.profileCommitted.get()) throw error
        synchronized(authStateLock) {
          val profile = currentProfile()
          require(profile.deviceId == attempt.deviceId &&
            profile.realmId == attempt.candidate.realmId &&
            profile.spkiSha256 == attempt.candidate.spkiSha256) {
            "LAN_APPROVAL_ATTEMPT_SUPERSEDED"
          }
          if (!prefs.edit().putBoolean("lanDirectoryVerificationPending", true).commit()) {
            throw HubException("DEVICE_SECURITY_FAILED")
          }
        }
        return completedLanApprovalResult(
          attempt,
          buildStatusResult(networkConnected = false)
            .put("directoryVerificationPending", true) as JSObject,
        )
      }
      buildStatusResult(networkConnected = true)
    }
    return completedLanApprovalResult(attempt, status)
  }

  private fun completedLanApprovalResult(attempt: LanApprovalAttempt, status: JSObject): JSObject {
    synchronized(lanApprovalLock) {
      if (lanApprovalAttempt === attempt) lanApprovalAttempt = null
      lanApprovalCandidates.clear()
    }
    resumeSyncQueueIfSessionActive()
    return JSObject()
      .put("state", "completed")
      .put("sessionId", attempt.sessionId)
      .put("status", status) as JSObject
  }

  private fun cacheLanApprovedDirectory(
    offer: PairedHubProtocol.PairingOffer,
    network: Network,
    attempt: LanApprovalAttempt,
  ) {
    requireLanCompletionFence(attempt, allowCommittedProfile = true)
    val profile = currentProfile()
    require(profile.deviceId == attempt.deviceId) { "DEVICE_SESSION_MISMATCH" }
    val directory = signedPostExact(
      offer,
      "/staff/v1/directory",
      PairedHubProtocol.buildStaffDirectoryBody(profile),
      trust = HubTrust.SpkiPin,
      wifiNetwork = network,
    )
    requireLanCompletionFence(attempt, allowCommittedProfile = true)
    require(directory.optString("realmId") == profile.realmId &&
      directory.optString("deviceId") == profile.deviceId) { "DEVICE_SESSION_MISMATCH" }
    synchronized(authStateLock) {
      requireLanCompletionFence(attempt, allowCommittedProfile = true)
      offlineAuthStore.cacheDirectory(directory)
      if (!prefs.edit()
          .putString("lastHubVerifiedAt", Instant.now().toString())
          .remove("lanDirectoryVerificationPending")
          .commit()
      ) {
        throw HubException("DEVICE_SECURITY_FAILED")
      }
    }
  }

  private fun lanWaitingOrReadyResult(attempt: LanApprovalAttempt, response: JSONObject): JSObject {
    val state = LanApprovalProtocol.validateStatusResponse(response, attempt.sessionId)
    if (state in setOf("cancelled", "rejected", "expired")) {
      synchronized(lanApprovalLock) { if (lanApprovalAttempt === attempt) lanApprovalAttempt = null }
      throw HubException(if (state == "expired") "LAN_APPROVAL_EXPIRED" else "LAN_APPROVAL_CANCELLED")
    }
    if (state == "approved") {
      val bootstrap = response.optString("pairingBootstrap").takeIf(String::isNotBlank)
      val updated = attempt.copy(pairingBootstrap = bootstrap ?: attempt.pairingBootstrap)
      synchronized(lanApprovalLock) {
        if (lanApprovalAttempt !== attempt) throw HubException("LAN_APPROVAL_ATTEMPT_SUPERSEDED")
        lanApprovalAttempt = updated
      }
      return JSObject()
        .put("state", "ready_to_complete")
        .put("sessionId", attempt.sessionId)
        .put("expiresAt", attempt.info.expiresAt) as JSObject
    }
    return JSObject()
      .put("state", if (state == "comparison") "waiting_for_pc" else state)
      .put("sessionId", attempt.sessionId)
      .put("expiresAt", attempt.info.expiresAt) as JSObject
  }

  private fun terminalLanResultOrThrow(attempt: LanApprovalAttempt, error: HubException): JSObject {
    val state = when (error.codeName) {
      "LAN_APPROVAL_CANCELLED" -> "cancelled"
      "LAN_APPROVAL_REJECTED" -> "rejected"
      "LAN_APPROVAL_EXPIRED" -> "expired"
      else -> throw error
    }
    synchronized(lanApprovalLock) { if (lanApprovalAttempt === attempt) lanApprovalAttempt = null }
    return JSObject().put("state", state).put("sessionId", attempt.sessionId) as JSObject
  }

  private fun lanComparisonResult(attempt: LanApprovalAttempt): JSObject = JSObject()
    .put("state", "comparison")
    .put("sessionId", attempt.sessionId)
    .put("sas", attempt.sas)
    .put("expiresAt", attempt.info.expiresAt)
    .put("recovery", attempt.recovery)
    .put("syntheticDataOnly", true)
    .put("realCustomerDataAllowed", false) as JSObject

  private fun requireLanAttempt(sessionId: String): LanApprovalAttempt {
    val attempt = synchronized(lanApprovalLock) { lanApprovalAttempt }
      ?: throw HubException("LAN_APPROVAL_SESSION_NOT_FOUND")
    if (attempt.sessionId != sessionId) throw HubException("LAN_APPROVAL_SESSION_MISMATCH")
    if (isLanAttemptExpired(attempt)) {
      synchronized(lanApprovalLock) { if (lanApprovalAttempt === attempt) lanApprovalAttempt = null }
      throw HubException("LAN_APPROVAL_EXPIRED")
    }
    val currentFence = if (hasCompleteIdentityProfile()) currentProfile().let {
      "${it.realmId}|${it.storeId}|${it.deviceId}|${it.spkiSha256}"
    } else null
    if (attempt.approvalEpoch != lanApprovalEpoch.get() || !LanApprovalAttemptPolicy.isCurrent(
        attempt.generation,
        prefs.getLong("authGeneration", 0),
        attempt.profileFence,
        currentFence,
      )) {
      cancelLanAttemptBestEffort(attempt)
      synchronized(lanApprovalLock) { if (lanApprovalAttempt === attempt) lanApprovalAttempt = null }
      throw HubException("LAN_APPROVAL_ATTEMPT_SUPERSEDED")
    }
    return attempt
  }

  private fun requireLanCompletionFence(
    attempt: LanApprovalAttempt,
    allowCommittedProfile: Boolean = false,
  ) {
    synchronized(authStateLock) {
      val isCurrentAttempt = synchronized(lanApprovalLock) {
        lanApprovalAttempt === attempt && attempt.approvalEpoch == lanApprovalEpoch.get()
      }
      val currentFence = if (hasCompleteIdentityProfile()) currentProfile().let {
        "${it.realmId}|${it.storeId}|${it.deviceId}|${it.spkiSha256}"
      } else null
      val committedNewProfile = allowCommittedProfile && !attempt.recovery &&
        hasCompleteIdentityProfile() && currentProfile().let {
          it.deviceId == attempt.deviceId &&
            it.realmId == attempt.candidate.realmId &&
            it.spkiSha256 == attempt.candidate.spkiSha256
        }
      if (!LanApprovalAttemptPolicy.isCompletionCurrent(
          attempt.approvalEpoch,
          lanApprovalEpoch.get(),
          isCurrentAttempt,
          attempt.generation,
          prefs.getLong("authGeneration", 0),
          currentFence == attempt.profileFence || committedNewProfile,
        )) {
        throw HubException("LAN_APPROVAL_ATTEMPT_SUPERSEDED")
      }
    }
  }

  private fun isLanAttemptExpired(attempt: LanApprovalAttempt): Boolean =
    runCatching { !Instant.parse(attempt.info.expiresAt).isAfter(Instant.now()) }.getOrDefault(true)

  private fun cancelLanAttemptBestEffort(attempt: LanApprovalAttempt) {
    runCatching { postLanApproval(attempt, LanApprovalProtocol.CANCEL_PATH, "cancel") }
  }

  private fun invalidateLanApprovalAttemptLocally() {
    synchronized(lanApprovalLock) {
      lanApprovalEpoch.incrementAndGet()
      lanApprovalAttempt = null
      lanApprovalCandidates.clear()
    }
  }

  private fun postLanApproval(
    attempt: LanApprovalAttempt,
    path: String,
    action: String,
    fields: JSONObject = JSONObject(),
  ): JSONObject {
    val payload = LanApprovalProtocol.requestPayload(action, attempt.sessionId, attempt.deviceId, fields)
    val signature = signBase64Url(PairedHubProtocol.canonicalJson(payload), attempt.keyPair.private)
    return postJsonWithPeerCertificate(
      attempt.candidate.offer(),
      path,
      LanApprovalProtocol.signedEnvelope(payload, signature),
      signed = null,
      trust = HubTrust.SpkiPin,
      wifiNetwork = attempt.candidate.network,
    ).body
  }

  private fun getJsonWithPeerCertificate(
    offer: PairedHubProtocol.PairingOffer,
    path: String,
    wifiNetwork: Network,
  ): JSONObject {
    val target = offer.endpoint.resolve(path)
    require(target.scheme == "https") { "HTTPS_REQUIRED" }
    val connection = openWifiBoundConnection(target, wifiNetwork)
    return try {
      connection.sslSocketFactory = sslContextForSpkiPin(offer.spkiSha256).socketFactory
      connection.instanceFollowRedirects = false
      connection.requestMethod = "GET"
      connection.connectTimeout = 5_000
      connection.readTimeout = 8_000
      connection.useCaches = false
      connection.setRequestProperty("Accept", "application/json")
      val status = connection.responseCode
      require(status !in 300..399) { "REDIRECT_REJECTED" }
      require(PairedHubProtocol.isJsonContentType(connection.contentType ?: "")) { "NON_JSON_RESPONSE" }
      if (status !in 200..299) {
        val errorBytes = readBounded(connection.errorStream)
        val code = if (errorBytes.isEmpty()) "HTTP_$status" else {
          JSONObject(String(errorBytes, Charsets.UTF_8)).optString("errorCode", "HTTP_$status")
        }
        throw HubException(PairedHubProtocol.allowlistedErrorCode(code) ?: code.takeIf { it.startsWith("LAN_APPROVAL_") } ?: "HTTP_$status")
      }
      val certificate = connection.serverCertificates.firstOrNull() as? X509Certificate
        ?: throw HubException("FINGERPRINT_MISMATCH")
      require(PairedHubProtocol.spkiSha256(certificate) == offer.spkiSha256) { "FINGERPRINT_MISMATCH" }
      JSONObject(String(readBounded(connection.inputStream), Charsets.UTF_8))
    } finally {
      connection.disconnect()
    }
  }

  private fun completePairing(
    invoke: Invoke,
    rawOffer: String,
    offer: PairedHubProtocol.PairingOffer,
    pairingCode: String,
    displayedFingerprint: String,
    pairingVersion: Int = 1,
    wifiNetwork: Network? = null,
  ) {
    val status = completePairingResult(
      rawOffer,
      offer,
      pairingCode,
      displayedFingerprint,
      pairingVersion,
      wifiNetwork,
    )
    invoke.resolve(status)
    resumeSyncQueueIfSessionActive()
  }

  private fun completePairingResult(
    rawOffer: String,
    offer: PairedHubProtocol.PairingOffer,
    pairingCode: String,
    displayedFingerprint: String,
    pairingVersion: Int = 1,
    wifiNetwork: Network? = null,
    proposedDeviceId: String? = null,
    approvalAttempt: LanApprovalAttempt? = null,
  ): JSObject {
    require(allowsFieldVisitPairing(offer.realmId)) { "REALM_MISMATCH" }
    approvalAttempt?.let { requireLanCompletionFence(it) }
    require(pairingCode.matches(Regex("^\\d{8}$"))) { "INVALID_PAIRING_CODE" }
    require(PairedHubProtocol.normalizeFingerprint(displayedFingerprint) == offer.spkiSha256) { "FINGERPRINT_MISMATCH" }

    val keyPair = ensureSigningKeyPair()
    val postResult = if (pairingVersion == 2) {
      val body = PairedHubProtocol.buildPairRegisterBodyV2(
        offer,
        pairingCode,
        publicKeyPem(keyPair),
        PairedDevicePresentation.label(Build.MANUFACTURER,Build.MODEL),
        proposedDeviceId,
      )
      try {
        postJsonWithPeerCertificate(
          offer,
          "/pair/v2/register",
          body,
          signed = null,
          trust = HubTrust.SpkiPin,
          wifiNetwork = wifiNetwork,
        )
      } catch (error: SSLHandshakeException) {
        throw HubException("FINGERPRINT_MISMATCH")
      }
    } else {
      val certificate = offer.certificate()
      require(PairedHubProtocol.spkiSha256(certificate) == offer.spkiSha256) { "FINGERPRINT_MISMATCH" }
      val body = PairedHubProtocol.buildPairRegisterBody(
        rawOffer,
        offer,
        pairingCode,
        publicKeyPem(keyPair),
        displayedFingerprint,
        PairedDevicePresentation.label(Build.MANUFACTURER,Build.MODEL),
      )
      postJsonWithPeerCertificate(
        offer,
        "/pair/v1/register",
        body,
        signed = null,
        trust = HubTrust.StoredCertificate,
        wifiNetwork = wifiNetwork,
      )
    }
    val response = postResult.body
    approvalAttempt?.let { requireLanCompletionFence(it) }
    val deviceId = response.optString("deviceId")
    require(deviceId.isNotBlank()) { "PAIR_REGISTER_FAILED" }
    require(response.optString("realmId") == offer.realmId) { "REALM_MISMATCH" }
    val certDerBase64 = if (pairingVersion == 2) {
      postResult.leafCertDerBase64 ?: throw HubException("FINGERPRINT_MISMATCH")
    } else {
      offer.certDerBase64 ?: throw HubException("FINGERPRINT_MISMATCH")
    }

    val saved = synchronized(authStateLock) {
      approvalAttempt?.let { requireLanCompletionFence(it) }
      localAuthorization = null
      offlineAuthStore.clearAll()
      approvalAttempt?.let { requireLanCompletionFence(it) }
      val committed = prefs.edit()
        .putInt("profileVersion", 2)
        .putString("endpoint", offer.endpoint.toString())
        .putString("realmId", offer.realmId)
        .putString("certDerBase64", certDerBase64)
        .putString("spkiSha256", offer.spkiSha256)
        .putString("deviceId", deviceId)
        .putString("storeId", response.optString("storeId", PairedHubProtocol.DEFAULT_STORE_ID).ifBlank { PairedHubProtocol.DEFAULT_STORE_ID })
        .putString("authorityInstanceId", response.optString("authorityInstanceId").takeIf(String::isNotBlank))
        .putString("authorityRecoveryState", "none")
        .remove("recoveryRegistrationId")
        .remove("actorId")
        .remove("lastActorId")
        .remove("actorRole")
        .remove("attributionAuthGrantId")
        .remove("grantExpiresAt")
        .remove("grantIv")
        .remove("encryptedGrant")
        .remove("lastHubVerifiedAt")
        .remove("localAuthorizationRevoked")
        .remove("logoutPending")
        .remove("unpairConfirmationPending")
        .apply {
          if (approvalAttempt != null) putBoolean("lanDirectoryVerificationPending", true)
        }
        .commit()
      if (committed) approvalAttempt?.profileCommitted?.set(true)
      committed
    }
    if (!saved) throw HubException("DEVICE_SECURITY_FAILED")
    val verifiedProfile = currentProfile()
    if (verifiedProfile.deviceId != deviceId || verifiedProfile.realmId != offer.realmId || !hasSigningKey()) {
      throw HubException("PROFILE_INCOMPLETE")
    }

    lastVerifiedAuthorityInstanceId = response.optString("authorityInstanceId").takeIf(String::isNotBlank)
    return buildStatusResult(networkConnected = true)
  }

  private fun completeReconnect(
    invoke: Invoke,
    bootstrap: PairedHubProtocol.PairingBootstrap,
    wifiNetwork: Network? = null,
    confirmIdentityRecovery: Boolean = false,
  ) {
    val status = completeReconnectResult(bootstrap, wifiNetwork, confirmIdentityRecovery)
    invoke.resolve(status)
    resumeSyncQueueIfSessionActive()
  }

  private fun completeReconnectResult(
    bootstrap: PairedHubProtocol.PairingBootstrap,
    wifiNetwork: Network? = null,
    confirmIdentityRecovery: Boolean = false,
    approvalAttempt: LanApprovalAttempt? = null,
  ): JSObject {
    approvalAttempt?.let { requireLanCompletionFence(it) }
    val current = currentProfile()
    val offer = bootstrap.offer
    require(offer.realmId == current.realmId) { "REALM_MISMATCH" }
    require(
      PairedHubProtocol.normalizeFingerprint(bootstrap.hubSpkiSha256) == offer.spkiSha256
    ) { "FINGERPRINT_MISMATCH" }

    val selectedNetwork = wifiNetwork ?: currentWifiNetwork()
    lastVerifiedAuthorityInstanceId = null
    val candidateProfile = current.copy(
      endpoint = offer.endpoint.toString(),
      certDerBase64 = offer.certDerBase64 ?: current.certDerBase64,
      spkiSha256 = offer.spkiSha256,
    )
    val discovered = probeHubCandidate(
      selectedNetwork,
      offer.endpoint.host,
      candidateProfile,
      sslContextForSpkiPin(offer.spkiSha256).socketFactory,
    ) ?: throw HubException("HUB_UNREACHABLE")
    approvalAttempt?.let { requireLanCompletionFence(it) }
    require(discovered.endpoint == offer.endpoint) { "QR_PAYLOAD_INVALID" }

    if (offer.spkiSha256 != current.spkiSha256 && !confirmIdentityRecovery) {
      throw HubException("DEVICE_RECOVERY_CONFIRMATION_REQUIRED")
    }
    if (!confirmIdentityRecovery) {
      val expectedAuthority = prefs.getString("authorityInstanceId", null)
      if (!expectedAuthority.isNullOrBlank() && discovered.authorityInstanceId != expectedAuthority) {
        throw HubException("DEVICE_RECOVERY_CONFIRMATION_REQUIRED")
      }
    }

    var authorityInstanceId = prefs.getString("authorityInstanceId", null)
    var recoveryRegistrationId = prefs.getString("recoveryRegistrationId", null)
    if (confirmIdentityRecovery) {
      if (prefs.getBoolean("unpairConfirmationPending", false)) throw HubException("UNPAIR_CONFIRMATION_PENDING")
      // Recovery only proves possession of the key that is already on this device.
      // A replacement key would create a new identity and must never be generated here.
      PairedIdentityPolicy.recoveryProfileError(hasSigningKey())?.let { throw HubException(it) }
      val keyPair = existingSigningKeyPairForRecovery()
      val publicKey = publicKeyPem(keyPair)
      val fingerprint = "sha256:${Base64.getUrlEncoder().withoutPadding().encodeToString(
        MessageDigest.getInstance("SHA-256").digest(keyPair.public.encoded)
      )}"
      val nonce = UUID.randomUUID().toString()
      val proof = PairedHubProtocol.buildDeviceRecoveryProof(offer, current, fingerprint, nonce)
      val body = PairedHubProtocol.buildDeviceRecoveryBody(
        offer = offer,
        pairingCode = bootstrap.pairingCode,
        profile = current,
        publicKeyPem = publicKey,
        publicKeyFingerprint = fingerprint,
        nonce = nonce,
        proofSignature = signBase64Url(PairedHubProtocol.canonicalJson(proof), keyPair.private),
        name = PairedDevicePresentation.label(Build.MANUFACTURER,Build.MODEL),
      )
      val recovered = postJsonWithPeerCertificate(
        offer,
        "/pair/v2/recover",
        body,
        signed = null,
        trust = HubTrust.SpkiPin,
        wifiNetwork = wifiNetwork,
      ).body
      approvalAttempt?.let { requireLanCompletionFence(it) }
      require(recovered.optString("deviceId") == current.deviceId &&
        recovered.optString("realmId") == current.realmId &&
        recovered.optString("storeId") == current.storeId) { "DEVICE_RECOVERY_IDENTITY_CONFLICT" }
      val recoveredAuthorityInstanceId = recovered.optString("authorityInstanceId").takeIf(String::isNotBlank)
        ?: throw HubException("INVALID_REQUEST")
      require(recoveredAuthorityInstanceId == discovered.authorityInstanceId) {
        "DEVICE_RECOVERY_IDENTITY_CONFLICT"
      }
      val recoveredRegistrationId = recovered.optString("recoveryRegistrationId").takeIf(String::isNotBlank)
        ?: throw HubException("DEVICE_RECOVERY_IDENTITY_CONFLICT")
      authorityInstanceId = recoveredAuthorityInstanceId
      recoveryRegistrationId = recoveredRegistrationId
      synchronized(authStateLock) {
        approvalAttempt?.let { requireLanCompletionFence(it) }
        offlineAuthStore.beginAuthorityRecovery(
          recoveredAuthorityInstanceId,
          recoveredRegistrationId,
          current.spkiSha256,
          offer.spkiSha256,
        )
        if (!assignedOnly) runCatching {
          syncQueueCoordinator.beginAuthorityRecovery(
            currentQueueScope(),
            recoveredAuthorityInstanceId,
            recoveredRegistrationId,
          )
        }.getOrElse { throw HubException("SYNC_QUEUE_STORAGE_FAILED") }
      }
    }

    val verifiedDirectory = signedPostExact(
      offer,
      "/staff/v1/directory",
      PairedHubProtocol.buildStaffDirectoryBody(current),
      trust = HubTrust.SpkiPin,
      wifiNetwork = selectedNetwork,
    )
    approvalAttempt?.let { requireLanCompletionFence(it) }
    val verifiedAuthority = verifiedDirectory.optString("authorityInstanceId").takeIf(String::isNotBlank)
      ?: throw HubException("DEVICE_RECOVERY_IDENTITY_CONFLICT")
    if (authorityInstanceId.isNullOrBlank()) authorityInstanceId = verifiedAuthority
    val verifiedRecovery = PairedDirectoryIdentityPolicy.recoveryRegistrationId(verifiedDirectory)
    require(verifiedDirectory.optString("realmId") == current.realmId &&
      verifiedDirectory.optString("deviceId") == current.deviceId &&
      verifiedAuthority == authorityInstanceId && verifiedRecovery == recoveryRegistrationId) {
      "DEVICE_RECOVERY_IDENTITY_CONFLICT"
    }
    synchronized(authStateLock) {
      approvalAttempt?.let { requireLanCompletionFence(it) }
      offlineAuthStore.cacheDirectory(verifiedDirectory)
    }

    val saved = synchronized(authStateLock) {
      approvalAttempt?.let { requireLanCompletionFence(it) }
      val committed = prefs.edit()
        .putString("endpoint", discovered.endpoint.toString())
        .putString("certDerBase64", discovered.certDerBase64)
        .putString("spkiSha256", offer.spkiSha256)
        .putString("authorityInstanceId", authorityInstanceId)
        .putString("recoveryRegistrationId", recoveryRegistrationId)
        .putString("authorityRecoveryState", if (recoveryRegistrationId != null) "review_required" else "none")
        .putLong("authGeneration", LocalAuthSessionPolicy.nextGeneration(prefs.getLong("authGeneration", 0)))
        .putBoolean("mobileSocialObservationAllowed", false)
        .remove("actorId")
        .remove("actorRole")
        .remove("attributionAuthGrantId")
        .remove("grantExpiresAt")
        .remove("grantIv")
        .remove("encryptedGrant")
        .putString("lastHubVerifiedAt", Instant.now().toString())
        .remove("lanDirectoryVerificationPending")
        .commit()
      if (committed) approvalAttempt?.profileCommitted?.set(true)
      committed
    }
    if (!saved) throw HubException("DEVICE_SECURITY_FAILED")

    lastVerifiedAuthorityInstanceId = authorityInstanceId
    return buildStatusResult(networkConnected = true)
  }

  private fun reconnectStoredHub(invoke: Invoke) {
    if (prefs.getBoolean("networkCleanupPending", false)) {
      retryNetworkCleanupIfPending()
      invoke.resolve(buildStatusResult())
      return
    }
    if (prefs.getBoolean("unpairConfirmationPending", false)) {
      val revoked = runCatching { queryDeviceRevocationStatus() }.getOrNull()
        ?: throw HubException("UNPAIR_CONFIRMATION_PENDING")
      if (revoked) {
        if (!prefs.edit().remove("unpairConfirmationPending").commit()) {
          throw HubException("DEVICE_SECURITY_FAILED")
        }
        retryNetworkCleanupIfPending(force = true)
        invoke.resolve(buildStatusResult())
        return
      }
      if (!prefs.edit().remove("unpairConfirmationPending").commit()) {
        throw HubException("DEVICE_SECURITY_FAILED")
      }
    }
    if (shouldUseStaffPrivate() && hasCurrentStaffPrivateProof()) {
      if (reserveAutomaticStaffPrivateCheck()) refreshStaffPrivateConnection()
      val status = buildStatusResult()
      if (status.optBoolean("staffPrivateConnected") || !isWifiEnabled()) {
        invoke.resolve(status)
        return
      }
    }
    val current = currentProfile()
    lastVerifiedAuthorityInstanceId = null
    val discovered = rediscoverHub(current, persistProfile = false) ?: throw HubException("HUB_UNREACHABLE")
    val expectedAuthority = prefs.getString("authorityInstanceId", null)?.takeIf(String::isNotBlank)
    val expectedRecovery = prefs.getString("recoveryRegistrationId", null)?.takeIf(String::isNotBlank)
    val verifiedDirectory = signedPostExact(
      discovered,
      "/staff/v1/directory",
      PairedHubProtocol.buildStaffDirectoryBody(current),
      trust = HubTrust.StoredCertificate,
      wifiNetwork = lastPinnedNetwork,
    )
    val verifiedAuthority = verifiedDirectory.optString("authorityInstanceId").takeIf(String::isNotBlank)
      ?: throw HubException("DEVICE_RECOVERY_CONFIRMATION_REQUIRED")
    val verifiedRecovery = PairedDirectoryIdentityPolicy.recoveryRegistrationId(verifiedDirectory)
    require(verifiedDirectory.optString("realmId") == current.realmId &&
      verifiedDirectory.optString("deviceId") == current.deviceId &&
      (expectedAuthority == null || verifiedAuthority == expectedAuthority) &&
      verifiedRecovery == expectedRecovery) {
      "DEVICE_RECOVERY_CONFIRMATION_REQUIRED"
    }
    synchronized(authStateLock) {
      offlineAuthStore.cacheDirectory(verifiedDirectory)
    }
    val saved = prefs.edit()
      .putString("endpoint", discovered.endpoint.toString())
      .putString("certDerBase64", discovered.certDerBase64)
      .putString("spkiSha256", current.spkiSha256)
      .putString("authorityInstanceId", verifiedAuthority)
      .putString("lastHubVerifiedAt", Instant.now().toString())
      .remove("lanDirectoryVerificationPending")
      .commit()
    if (!saved) throw HubException("DEVICE_SECURITY_FAILED")
    lastVerifiedAuthorityInstanceId = verifiedAuthority
    invoke.resolve(buildStatusResult(networkConnected = true))
    resumeSyncQueueIfSessionActive()
  }

  private fun queryDeviceRevocationStatus(): Boolean {
    val profile = currentProfile()
    val body = JSONObject()
      .put("realmId", profile.realmId)
      .put("deviceId", profile.deviceId)
      .put("syntheticDataOnly", true)
    val response = try {
      postJson(currentOffer(), "/device/v1/revocation-status", body, null)
    } catch (error: Exception) {
      if (!canRediscoverAfter(error)) throw error
      val rediscovered = rediscoverHub(profile) ?: throw error
      postJson(rediscovered, "/device/v1/revocation-status", body, null)
    }
    require(response.optString("deviceId") == profile.deviceId) { "DEVICE_SESSION_MISMATCH" }
    return response.optBoolean("revoked", false) || response.optString("status") == "revoked"
  }

  private fun currentProfile(): PairedHubProtocol.DeviceProfile {
    return PairedHubProtocol.DeviceProfile(
      endpoint = requirePref("endpoint"),
      realmId = requirePref("realmId"),
      certDerBase64 = requirePref("certDerBase64"),
      spkiSha256 = requirePref("spkiSha256"),
      deviceId = requirePref("deviceId"),
      storeId = prefs.getString("storeId", PairedHubProtocol.DEFAULT_STORE_ID) ?: PairedHubProtocol.DEFAULT_STORE_ID,
    )
  }

  private fun currentOffer(): PairedHubProtocol.PairingOffer {
    val profile = currentProfile()
    return PairedHubProtocol.PairingOffer(
      raw = "",
      pairingVersion = 1,
      version = PairedHubProtocol.CONTRACT_VERSION,
      endpoint = URI(profile.endpoint),
      realmId = profile.realmId,
      certDerBase64 = profile.certDerBase64,
      spkiSha256 = profile.spkiSha256,
      codeId = "",
      expiresAt = "",
      syntheticDataOnly = true,
    )
  }

  private fun requirePref(key: String): String {
    return prefs.getString(key, null) ?: throw IllegalStateException("UNPAIRED")
  }

  private fun voiceInput(invoke: Invoke): JSONObject {
    return invoke.getArgs().optJSONObject("input") ?: throw HubException("INVALID_AUDIO_REQUEST")
  }

  private fun voiceIdentity(): ConsultationRecordingStore.Identity {
    ensureAuthenticationEntryAllowed()
    shopPresence.requireVisible()
    val authorization = localAuthorization
    val online = hasActiveGrant()
    if (authorization == null && !online) throw HubException("AUTH_REQUIRED")
    val actorId = authorization?.staffId ?: requirePref("actorId")
    val role = authorization?.role ?: requirePref("actorRole")
    val authorizationId = authorization?.id ?: requirePref("attributionAuthGrantId")
    return ConsultationRecordingStore.Identity(
      realmId = requirePref("realmId"),
      storeId = prefs.getString("storeId", PairedHubProtocol.DEFAULT_STORE_ID)
        ?: PairedHubProtocol.DEFAULT_STORE_ID,
      deviceId = requirePref("deviceId"),
      actorId = actorId,
      offlineAuthorizationId = authorizationId,
      actorRole = role,
    )
  }

  private data class VoiceSessionFence(
    val generation: Long,
    val actorId: String,
    val authorizationId: String,
  )

  private fun captureVoiceSessionFence(identity: ConsultationRecordingStore.Identity): VoiceSessionFence {
    return VoiceSessionFence(
      prefs.getLong("authGeneration", 0L),
      identity.actorId,
      identity.offlineAuthorizationId,
    )
  }

  private fun requireVoiceSessionFence(fence: VoiceSessionFence) {
    val current = voiceIdentity()
    if (prefs.getLong("authGeneration", 0L) != fence.generation ||
      current.actorId != fence.actorId || current.offlineAuthorizationId != fence.authorizationId
    ) throw HubException("AUTH_SESSION_SUPERSEDED")
  }

  private fun startVoiceCapture(invoke: Invoke, identity: ConsultationRecordingStore.Identity) {
    if (liveCaptionMicrophone.active()) throw HubException("LIVE_CAPTION_DEVICE_BUSY")
    val scope = voiceInput(invoke).getJSONObject("scope")
    val recording = voiceStore.startRecording(identity, scope)
    val recordingId = recording.getString("recordingId")
    ConsultationRecordingForegroundService.start(activity, recordingId) { result ->
      result.fold(
        onSuccess = { active ->
          invoke.resolve(JSObject.fromJSONObject(JSONObject().put("recording", active)))
        },
        onFailure = { error ->
          runCatching { voiceStore.markCaptureFailure(recordingId, classifyNativeError(error.asException(), "VOICE_START_FAILED")) }
          reject(invoke, "VOICE_START_FAILED", error.asException())
        },
      )
    }
  }

  private fun stopVoiceForActorSwitch(nextActorId: String) {
    val currentActorId = localAuthorization?.staffId
      ?: prefs.getString("actorId", null)
      ?: prefs.getString("lastActorId", null)
    if (ConsultationRecordingPolicy.shouldStopForActorSwitch(
        ConsultationRecordingForegroundService.isRecording(),
        currentActorId,
        nextActorId,
      )) {
      stopVoiceCapture("actor_switched")
    }
  }

  private fun stopVoiceCapture(reason: String) {
    pendingVoiceStartFence = null
    ConsultationRecordingPlayback.stop()
    ConsultationRecordingForegroundService.stop(activity, reason)
  }

  private fun unauthenticatedVoiceStatus(): JSONObject = JSONObject()
    .put("recording", JSONObject.NULL)
    .put("elapsed", 0)
    .put("inputSilenced", false)
    .put("storedCount", 0)
    .put("pendingCount", 0)
    .put("engine", JSONObject().put("state", "engine_required"))

  private fun voiceSignedBody(
    identity: ConsultationRecordingStore.Identity,
    requestGrantId: String,
    input: JSONObject,
  ): JSONObject = JSONObject()
    .put("contractVersion", 1)
    .put("realmId", identity.realmId)
    .put("deviceId", identity.deviceId)
    .put("storeId", identity.storeId)
    .put("requestActorId", identity.actorId)
    .put("requestAuthGrantId", requestGrantId)
    .put("syntheticDataOnly", true)
    .put("input", input)

  private fun syncVoiceSegment(
    identity: ConsultationRecordingStore.Identity,
    recording: JSONObject,
    segment: JSONObject,
    requireCurrent: () -> Unit = {},
  ): JSONObject {
    requireCurrent()
    val generation = prefs.getLong("authGeneration", 0L)
    val requestGrantId = activeRequestGrant().getString("authGrantId")
    requireCurrent()
    val sendFence = captureAuthBoundNetworkFence(
      profile = currentProfile(),
      actorId = identity.actorId,
      authGrantId = requestGrantId,
      expectedGeneration = generation,
    )
    val segmentId = segment.getString("segmentId")
    voiceStore.markUploadPending(segmentId)
    val beginInput = JSONObject()
      .put("recording", recording)
      .put("segment", segment)
      .put("chunkSize", ConsultationRecordingPolicy.MAX_CHUNK_BYTES)
    val begin = signedPost(
      currentOffer(),
      "/audio/v1/begin",
      voiceSignedBody(identity, requestGrantId, beginInput),
      sendFence,
    )
    val uploadId = begin.getString("uploadId").also { require(it.isNotBlank()) { "INVALID_AUDIO_REQUEST" } }
    val chunkSize = begin.optInt("chunkSize", ConsultationRecordingPolicy.MAX_CHUNK_BYTES)
    ConsultationRecordingPolicy.validateChunkSize(chunkSize)
    var chunkIndex = begin.optInt("nextChunkIndex", 0)
    require(chunkIndex >= 0) { "INVALID_AUDIO_REQUEST" }
    val total = segment.getLong("byteLength")
    var offset = ConsultationRecordingPolicy.resumeOffset(total, chunkSize, chunkIndex)
    while (offset < total) {
      requireCurrent()
      val bytes = voiceStore.readChunk(segmentId, offset, minOf(chunkSize.toLong(), total - offset).toInt())
      val chunkInput = JSONObject()
        .put("segmentId", segmentId)
        .put("uploadId", uploadId)
        .put("chunkIndex", chunkIndex)
        .put("offset", offset)
        .put("byteLength", bytes.size)
        .put("chunkHash", ConsultationRecordingCrypto.sha256(bytes))
        .put("dataBase64", Base64.getEncoder().encodeToString(bytes))
      val acknowledgement = signedPost(
        currentOffer(),
        "/audio/v1/chunk",
        voiceSignedBody(identity, requestGrantId, chunkInput),
        sendFence,
      )
      require(acknowledgement.getString("uploadId") == uploadId &&
        acknowledgement.getInt("nextChunkIndex") == chunkIndex + 1) { "AUDIO_UPLOAD_CONFLICT" }
      offset += bytes.size
      chunkIndex += 1
    }
    val commitInput = JSONObject()
      .put("segmentId", segmentId)
      .put("uploadId", uploadId)
      .put("contentHash", segment.getString("contentHash"))
      .put("byteLength", total)
      .put("endSample", segment.getLong("endSample"))
    requireCurrent()
    val receipt = signedPost(
      currentOffer(),
      "/audio/v1/commit",
      voiceSignedBody(identity, requestGrantId, commitInput),
      sendFence,
    )
    requireAuthBoundNetworkFence(sendFence)
    return voiceStore.markReceived(segmentId, receipt)
  }

  private fun requestSavedVoiceTransfer() {
    // No new login, network prompt, or store-hotspot switch for background audio.
    // Capture/stop/logout may all seal a segment; only the still-current session sends.
    val fence = runCatching {
      if (!hasActiveGrant()) return
      captureVoiceSessionFence(voiceIdentity())
    }.getOrNull() ?: return
    if (!voiceTransferGate.begin()) return
    val continuation = PairedSyncForegroundService.begin(activity)
    val accepted = dispatchNetworkAction(allowStoreNetworkSwitch = false, action = {
      requireVoiceSessionFence(fence)
      activeRequestGrant()
      if (!voiceTransferGate.permitsWork()) return@dispatchNetworkAction
      val identity = voiceIdentity()
      // One segment per signal: chart saves and authentication share this executor.
      val item = voiceStore.pendingSegments(identity).firstOrNull() ?: return@dispatchNetworkAction
      try {
        syncVoiceSegment(identity, item.first, item.second) {
          requireVoiceSessionFence(fence)
          if (!voiceTransferGate.permitsWork()) throw HubException("VOICE_TRANSFER_DEFERRED")
        }
      } catch (error: Exception) {
        if (classifyNativeError(error, "VOICE_SYNC_FAILED") == "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED") {
          voiceStore.markAuthorizationReviewRequired(item.second.getString("segmentId"))
        }
        throw error
      }
    }, completion = { failure ->
      // A timeout/lost network is not a receipt. Keep encrypted segments for retry.
      if (failure != null && classifyNativeError(failure, "VOICE_SYNC_FAILED") == "DEVICE_REVOKED") {
        runCatching { markConfirmedDeviceRevoked() }
      }
      voiceTransferGate.finish()
      PairedSyncForegroundService.finish(activity, continuation)
    })
    if (!accepted) {
      voiceTransferGate.finish()
      PairedSyncForegroundService.finish(activity, continuation)
    }
  }

  private fun syncAutomaticVoiceDeletions(identity: ConsultationRecordingStore.Identity): Int {
    val fence = captureVoiceSessionFence(identity)
    return synchronized(authStateLock) {
      requireVoiceSessionFence(fence)
      val preview = voiceStore.createLocalAutomaticDeletePreview(identity) ?: return@synchronized 0
      val response = voiceStore.completeLocalDeleteApply(
        JSONObject().put("previewId", preview.getString("previewId")).put("confirmed", true),
        identity,
      )
      response.getJSONArray("segmentIds").length()
    }
  }

  private fun Throwable.asException(): Exception = this as? Exception ?: Exception(this)


  private fun prepareStoreDeviceLeaseRelease(reason: String): PreparedSignedHubPost? = synchronized(authStateLock) {
    val profile = runCatching { currentProfile() }.getOrNull() ?: return@synchronized null
    val grant = runCatching { decryptGrant() }.getOrNull() ?: return@synchronized null
    val authGrantId = grant.optString("authGrantId").takeIf { it.isNotBlank() } ?: return@synchronized null
    if (PairedHubProtocol.isGrantExpired(grant.optString("expiresAt"))) return@synchronized null
    val actorId = localAuthorization?.staffId ?: prefs.getString("actorId", null) ?: return@synchronized null
    val body = JSONObject()
      .put("contractVersion", 1)
      .put("realmId", profile.realmId)
      .put("storeId", profile.storeId)
      .put("deviceId", profile.deviceId)
      .put("requestActorId", actorId)
      .put("requestAuthGrantId", authGrantId)
      .put("syntheticDataOnly", true)
      .put("realCustomerDataAllowed", false)
      .put("reason", reason)
    val nonce = UUID.randomUUID().toString()
    val timestamp = Instant.now().toString()
    val bodyHash = PairedHubProtocol.bodySha256(body)
    val canonicalRequest = PairedHubProtocol.canonicalSignedRequest(profile.deviceId, profile.realmId, nonce, timestamp, "POST", StoreWorkEntitlementProtocol.LEASE_RELEASE_PATH, bodyHash)
    val signed = PairedHubProtocol.buildSignedRequest(profile, StoreWorkEntitlementProtocol.LEASE_RELEASE_PATH, body, nonce, timestamp, signBase64Url(canonicalRequest))
    PreparedSignedHubPost(currentOffer(), StoreWorkEntitlementProtocol.LEASE_RELEASE_PATH, PairedHubProtocol.signedEnvelope(signed, body), signed)
  }

  private fun scheduleStoreDeviceLeaseRelease(reason: String) {
    if (BuildConfig.BC_LOCAL_ONLY) return
    val prepared = prepareStoreDeviceLeaseRelease(reason) ?: return
    dispatchNetworkAction(allowStoreNetworkSwitch = false, action = {
      postJson(prepared.offer, prepared.path, prepared.envelope, prepared.signed)
    }) { _ -> }
  }
  private fun requestActorId(): String {
    ensureAuthenticationEntryAllowed()
    return localAuthorization?.staffId ?: requirePref("actorId")
  }

  private fun beginAuthenticationAttempt(): Long {
    shopPresence.endEmergency("authentication_changed")
    val (next, pendingConnections) = synchronized(authStateLock) {
      ensureAuthenticationEntryAllowed(allowExpiredCentral = true)
      val current = prefs.getLong("authGeneration", 0)
      val nextGeneration = LocalAuthSessionPolicy.nextGeneration(current)
      if (!prefs.edit().putLong("authGeneration", nextGeneration).putBoolean("mobileSocialObservationAllowed", false).commit()) {
        throw HubException("DEVICE_SECURITY_FAILED")
      }
      mobileSocialGeneration = null
      invalidateLanApprovalAttemptLocally()
      pendingVoiceStartFence = null
      val connections = pendingAuthBoundConnections.toList()
      pendingAuthBoundConnections.clear()
      nextGeneration to connections
    }
    // Do not let a store-network TLS connect delay the newly requested local
    // PIN attempt. The generation was already durably invalidated above.
    pendingConnections.forEach { connection -> runCatching { connection.disconnect() } }
    return next
  }

  private fun requireAuthenticationAttemptCurrent(expectedGeneration: Long, readOnly: Boolean = false) {
    ensureAuthenticationEntryAllowed(readOnly = readOnly)
    if (prefs.getLong("authGeneration", 0) != expectedGeneration) {
      throw HubException("AUTH_SESSION_SUPERSEDED")
    }
  }

  private fun expireCurrentCentralSession(): Boolean = synchronized(authStateLock) {
    if (!prefs.getBoolean("centralSessionActive", false) && localAuthorization?.centralSessionExpiresAt == null) return@synchronized false
    val retired = hasRetiredPcSession()
    if (!retired) {
      val current = runCatching { currentCentralAuthorization() }.getOrNull()
      val activeId = localAuthorization?.id ?: prefs.getString("attributionAuthGrantId", null)
      if (current != null && current.id == activeId) return@synchronized false
    }
    // Retire only the previously adopted login, using the normal offline logout
    // queue. Pairing, in-progress customer forms, drafts and PIN records survive.
    if (retired) {
      offlineAuthStore.endCentralSession()
      AppointmentWidgetProvider.clear(activity)
      mobileSocialGeneration = null
    } else offlineAuthStore.clearCentralSession()
    localAuthorization = null
    clearAuthenticationState(preserveLastActor = true)
    if (!prefs.edit().putLong("authGeneration", LocalAuthSessionPolicy.nextGeneration(prefs.getLong("authGeneration", 0)))
        .putBoolean("mobileSocialObservationAllowed", false).commit()) {
      throw HubException("DEVICE_SECURITY_FAILED")
    }
    runCatching { generalQueue?.pauseForAuthBoundary("HQ_EMAIL_SESSION_EXPIRED") }
    true
  }

  private fun ensureAuthenticationEntryAllowed(allowExpiredCentral: Boolean = false, readOnly: Boolean = false) {
    customerHandoff.policy.requireStaffEntry()
    if (!hasCompleteIdentityProfile()) throw HubException("PROFILE_INCOMPLETE")
    if (prefs.getBoolean("logoutPending", false)) throw HubException("LOGOUT_PENDING")
    if (prefs.getBoolean("unpairConfirmationPending", false)) throw HubException("UNPAIR_CONFIRMATION_PENDING")
    if (!PairedSessionCleanupPolicy.authenticationEntryAllowed(
        prefs.getBoolean("networkCleanupPending", false),
      )) throw HubException("STORE_WIFI_SUGGESTION_CLEANUP_FAILED")
    if (prefs.getBoolean("localAuthorizationRevoked", false)) throw HubException("DEVICE_REVOKED")
    if (!readOnly && expireCurrentCentralSession() && !allowExpiredCentral) throw HubException("HQ_EMAIL_SESSION_EXPIRED")
  }

  private fun requireCachedPackageInstallAuthorization() {
    ensureAuthenticationEntryAllowed()
    if (!LocalAuthSessionPolicy.isCachedPackageInstallAllowed(
        activeAuthorizationPresent = localAuthorization != null,
        activeGrantPresent = hasActiveGrant(),
        identityProfileComplete = hasCompleteIdentityProfile(),
        logoutPending = prefs.getBoolean("logoutPending", false),
        unpairConfirmationPending = prefs.getBoolean("unpairConfirmationPending", false),
        deviceRevoked = prefs.getBoolean("localAuthorizationRevoked", false),
      )) throw HubException("AUTH_REQUIRED")
  }

  private fun buildLocalAuthPublicResult(authorization: LocalOfflineAuthorization): JSONObject {
    return JSONObject()
      .put("authenticated", false)
      .put("localAuthenticated", true)
      .put("deviceId", authorization.deviceId)
      .put("realmId", authorization.realmId)
      .put("storeId", authorization.storeId)
      .put("actorId", authorization.staffId)
      .put("role", authorization.role)
      .put("displayName", authorization.displayName)
      .put("localActorId", authorization.staffId)
      .put("localActorRole", authorization.role)
      .put("attributionAuthGrantId", authorization.id)
      .put("localAuthorizationId", authorization.id)
      .put("benefitSessionGeneration", prefs.getLong("authGeneration", 0))
      .put("benefitCurrentAuthorityVerified", offlineAuthStore.currentBenefitAuthorityVerified(authorization, currentProfile()))
      .put("authorizationSource", "paired-native-local-pin")
      .put("authMode", "local")
      .put("localCredentialAvailable", authorization.centralSessionExpiresAt == null)
      .put("lastHubVerifiedAt", prefs.getString("lastHubVerifiedAt", null))
      .put("expiresAt", authorization.centralSessionExpiresAt?.let { Instant.ofEpochMilli(it).toString() } ?: JSONObject.NULL)
      .put("centralSessionExpiresAt", authorization.centralSessionExpiresAt?.let { Instant.ofEpochMilli(it).toString() } ?: JSONObject.NULL)
      .put("syntheticDataOnly", true)
      .put("realCustomerDataAllowed", false)
  }

  private fun isOfflineDirectoryFallbackAllowed(error: Exception): Boolean {
    val causes = generateSequence(error as Throwable) { it.cause }.take(8).toList()
    if (causes.any { it is SSLHandshakeException || it is SSLPeerUnverifiedException }) return false
    return causes.any {
      it is ConnectException || it is NoRouteToHostException || it is UnknownHostException ||
        it is SocketTimeoutException || it is IOException
    }
  }

  private fun signHubRequest(profile: PairedHubProtocol.DeviceProfile, path: String, body: JSONObject): Pair<JSONObject, JSONObject> {
    val nonce = UUID.randomUUID().toString()
    val timestamp = Instant.now().toString()
    val bodyHash = PairedHubProtocol.bodySha256(body)
    val canonicalRequest = PairedHubProtocol.canonicalSignedRequest(
      profile.deviceId,
      profile.realmId,
      nonce,
      timestamp,
      "POST",
      path,
      bodyHash,
    )
    val request = PairedHubProtocol.buildSignedRequest(
      profile,
      path,
      body,
      nonce,
      timestamp,
      signBase64Url(canonicalRequest),
    )
    return PairedHubProtocol.signedEnvelope(request, body) to request
  }

  private fun signedPost(
    offer: PairedHubProtocol.PairingOffer,
    path: String,
    body: JSONObject,
    sendFence: AuthBoundNetworkRequestPolicy.Fence? = null,
    centralAssertCurrent: (() -> Unit)? = null,
  ): JSONObject {
    val profile = currentProfile()
    val privateSession = staffPrivateSession
    if (privateSession != null && body.optString("requestAuthGrantId") == privateSession.grant.optString("authGrantId")) {
      if (path !in StaffPrivateConnectionPolicy.workPaths) throw HubException("STAFF_PRIVATE_UNAVAILABLE")
      return postStaffPrivate(privateSession, path, body, sendFence)
    }
    val (envelope, request) = signHubRequest(profile, path, body)
    if (path == CentralLoginRequestPolicy.PATH) {
      return try {
        CentralLoginRequestPolicy.send(offer,
          attempt = { selected -> postJson(selected, path, envelope, request, sendFence, centralAssertCurrent) },
          canRediscover = ::canRediscoverAfter, rediscover = { rediscoverHub(profile) }, assertCurrent = { centralAssertCurrent?.invoke() })
      } catch (_: CentralLoginRequestPolicy.ResponseUnconfirmed) {
        // Status is already a separate signed read in the UI. Do not spend a
        // second 20-second budget here or accept a status as a login proof.
        throw HubException(if (body.optString("action") == "social") "HQ_CENTRAL_SOCIAL_TRANSPORT_FAILED" else "HQ_AUTH_RESPONSE_UNCONFIRMED")
      }
    }
    return try {
      postJson(offer, path, envelope, request, sendFence)
    } catch (error: Exception) {
      if (path == StoreTrialProtocol.PATH || path == StorePlanGrantProtocol.PATH || path == StoreWorkEntitlementProtocol.PATH || !canRediscoverAfter(error)) throw error
      val rediscovered = rediscoverHub(profile) ?: throw error
      val action = body.optJSONObject("request")?.optString("action")
      if (path == CustomerSignatureHandoffPolicy.PATH && action in setOf("status", "submit-intake", "customer-home", "customer-next")) {
        val current = currentProfile()
        check(current.deviceId == profile.deviceId && current.realmId == profile.realmId
          && current.storeId == profile.storeId && current.spkiSha256 == profile.spkiSha256) {
          "CUSTOMER_SIGNATURE_HANDOFF_BINDING_CHANGED"
        }
        // The previous POST may have committed even when its response was lost.
        // Keep the survey request ID and regenerate only the one-use TLS envelope.
        val (retryEnvelope, retryRequest) = signHubRequest(current, path, body)
        postJson(rediscovered, path, retryEnvelope, retryRequest, sendFence)
      } else {
        postJson(rediscovered, path, envelope, request, sendFence)
      }
    }
  }

  /**
   * Sends one signed identity probe to the exact candidate. Recovery and
   * reconnect must not fall back to another discovery result or persist a
   * candidate before its device and authority boundary is verified.
   */
  private fun signedPostExact(
    offer: PairedHubProtocol.PairingOffer,
    path: String,
    body: JSONObject,
    trust: HubTrust,
    wifiNetwork: Network? = null,
  ): JSONObject {
    val profile = currentProfile()
    val nonce = UUID.randomUUID().toString()
    val timestamp = Instant.now().toString()
    val bodyHash = PairedHubProtocol.bodySha256(body)
    val canonicalRequest = PairedHubProtocol.canonicalSignedRequest(
      profile.deviceId,
      profile.realmId,
      nonce,
      timestamp,
      "POST",
      path,
      bodyHash,
    )
    val request = PairedHubProtocol.buildSignedRequest(
      profile,
      path,
      body,
      nonce,
      timestamp,
      signBase64Url(canonicalRequest),
    )
    return postJsonWithPeerCertificate(
      offer,
      path,
      PairedHubProtocol.signedEnvelope(request, body),
      request,
      trust,
      wifiNetwork = wifiNetwork,
    ).body
  }

  private fun currentAndroidTrialRuntime(): JSONObject {
      val info = currentPackageInfo()
      require(info.packageName == activity.packageName)
      val signers = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val signing = requireNotNull(info.signingInfo)
        AndroidUpdateRuntimeInfo.currentSignerDigests(signing.hasMultipleSigners(),
          signing.apkContentsSigners?.map { it.toByteArray() } ?: emptyList(),
          signing.signingCertificateHistory?.map { it.toByteArray() })
      } else {
        @Suppress("DEPRECATION")
        val contents = info.signatures?.map { it.toByteArray() } ?: emptyList()
        AndroidUpdateRuntimeInfo.currentSignerDigests(true, contents, null)
      }
      return AndroidUpdateRuntimeInfo.report(info.packageName, BuildConfig.APPLICATION_ID,
        info.versionName, packageInfoVersionCode(info), signers, PairedHubProtocol.CONTRACT_VERSION,
        PairedSyncQueueStore.runtimeDocumentVersion(), localOfflineAuthRuntimeVersion())
  }

  private fun runAndroidTrialUpdate(invoke: Invoke, selected: JSONObject, stage: String) {
    val args = invoke.getArgs()
    val observation = selected.getJSONObject("observation")
    val expectedOffer = if (stage == "check") null else selected.getString("offerId")
    runNetworkCommand(invoke, "ANDROID_UPDATE_FAILED") {
      val initialGeneration = synchronized(authStateLock) { ensureAuthenticationEntryAllowed(); prefs.getLong("authGeneration", 0) }
      val profile = currentProfile()
      val grant = activeRequestGrant()
      val actorId = requestActorId()
      val fence = captureAuthBoundNetworkFence(profile = profile, actorId = actorId, authGrantId = grant.getString("authGrantId"), expectedGeneration = initialGeneration)
      fun recheck(): JSONObject {
        val body = PairedHubProtocol.buildAndroidPackageStatusBody(profile, actorId, grant.getString("authGrantId"))
        if (expectedOffer != null) body.put("offerId", expectedOffer).put("packageId", args.getString("packageId")).put("versionCode", args.getLong("versionCode"))
        val result = signedPost(currentOffer(), if (expectedOffer == null) PairedHubProtocol.ANDROID_TRIAL_PACKAGE_STATUS_PATH else PairedHubProtocol.ANDROID_TRIAL_PACKAGE_RECHECK_PATH, body, fence)
        synchronized(authStateLock) { requireAuthBoundNetworkFence(fence) }
        if (!result.getBoolean("available")) {
          if (stage != "check") throw HubException("ANDROID_UPDATE_TRIAL_SELECTION_CHANGED")
          return result
        }
        PairedHubProtocol.validateAndroidTrialStatus(result, observation, currentAndroidTrialRuntime(), profile, expectedOffer)
        validateAndroidPackageMetadata(result.getJSONObject("metadata"))
        return result
      }
      var status = recheck()
      if (!status.getBoolean("available") || stage == "check") {
        invoke.resolve(JSObject.fromJSONObject(status.put("currentVersionCode", currentVersionCode()).put("requiresUnknownAppConsent", requiresUnknownAppConsent())))
        return@runNetworkCommand
      }
      val metadata = status.getJSONObject("metadata")
      val offerId = status.getString("offerId")
      require(args.getString("packageId") == metadata.getString("packageId") && args.getLong("versionCode") == metadata.getLong("versionCode")) { "ANDROID_UPDATE_TRIAL_SELECTION_CHANGED" }
      val cachedOffer = File(updateCacheDir(true), "offer-id.txt")
      if (stage == "download") {
        val file = downloadAndroidPackage(metadata, offerId, fence)
        verifyCachedAndroidPackage(metadata, file)
        verifyTrialArchiveCurrentSigner(metadata, file)
        status = recheck()
        require(status.getJSONObject("metadata").toString() == metadata.toString()) { "ANDROID_UPDATE_TRIAL_SELECTION_CHANGED" }
        synchronized(authStateLock) { requireAuthBoundNetworkFence(fence) }
        cachedOffer.writeText(offerId, Charsets.UTF_8)
        invoke.resolve(JSObject.fromJSONObject(status.put("status", "downloaded").put("requiresUnknownAppConsent", requiresUnknownAppConsent())))
        return@runNetworkCommand
      }
      require(stage == "install" && cachedOffer.isFile && cachedOffer.readText(Charsets.UTF_8) == offerId) { "ANDROID_UPDATE_TRIAL_SELECTION_CHANGED" }
      val cached = fetchCachedAndroidPackageManifest(true)
      require(cached.toString() == metadata.toString()) { "ANDROID_UPDATE_TRIAL_SELECTION_CHANGED" }
      val file = cachedAndroidPackageFile(cached, true)
      verifyCachedAndroidPackage(cached, file)
      verifyTrialArchiveCurrentSigner(cached, file)
      val database = selected.getJSONObject("databaseObservation")
      AndroidTrialInstallJournal.validateDatabase(database, observation)
      val installedBefore = observeInstalledTrialApk(observation)
      // Every install entry needs the live selected target and central evidence;
      // an earlier download and a local cached grant never authorize this path.
      status = recheck()
      require(status.getJSONObject("metadata").toString() == metadata.toString()) { "ANDROID_UPDATE_TRIAL_SELECTION_CHANGED" }
      synchronized(authStateLock) {
        requireAuthBoundNetworkFence(fence)
        requireCachedPackageInstallAuthorization()
        // Reading status validates the persisted queue. Saved pending entries
        // remain in place across this update; only a transfer still writing is
        // deferred so its receipt can settle before Android replaces the app.
        require(syncQueueCoordinator.status(currentQueueScope()).getJSONObject("counts").getInt("transferring") == 0) { "ANDROID_UPDATE_TRANSFER_IN_PROGRESS" }
      }
      if (requiresUnknownAppConsent()) {
        invoke.resolve(JSObject.fromJSONObject(status.put("status", "consent_required").put("requiresUnknownAppConsent", true)))
        return@runNetworkCommand
      }
      val uri = FileProvider.getUriForFile(activity, "${BuildConfig.APPLICATION_ID}.fileprovider", file)
      val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      val attempt = synchronized(authStateLock) {
        requireAuthBoundNetworkFence(fence)
        requireCachedPackageInstallAuthorization()
        require(syncQueueCoordinator.status(currentQueueScope()).getJSONObject("counts").getInt("transferring") == 0) { "ANDROID_UPDATE_TRANSFER_IN_PROGRESS" }
        val nativeStorage = observeAndroidTrialNativeStorage()
        val prepared = androidTrialInstallJournal.prepare(status, observation, database, profile, nativeStorage, installedBefore.getString("sha256"))
        requireAuthBoundNetworkFence(fence)
        requireCachedPackageInstallAuthorization()
        require(syncQueueCoordinator.status(currentQueueScope()).getJSONObject("counts").getInt("transferring") == 0) { "ANDROID_UPDATE_TRANSFER_IN_PROGRESS" }
        activity.startActivity(intent)
        prepared
      }
      invoke.resolve(JSObject.fromJSONObject(status.put("status", "install_prompt_opened").put("dataPreserved", true).put("attemptId", attempt.getString("attemptId"))))
    }
  }

  private fun observeAndroidTrialNativeStorage(): JSONObject = try {
    JSONObject().put("syncQueueDocument", syncQueueCoordinator.observeStoredFormat())
      .put("localOfflineAuth", offlineAuthStore.observeStoredFormat())
  } catch (_: Exception) { throw HubException("ANDROID_INSTALL_STORAGE_CHANGED") }

  private fun observeInstalledTrialApk(observation: JSONObject): JSONObject {
    val before = currentAndroidTrialRuntime()
    val observed = observation.getJSONObject("native")
    for (key in listOf("package", "nativeFormats")) require(AndroidTrialInstallJournal.same(before.getJSONObject(key), observed.getJSONObject(key))) { "ANDROID_RUNTIME_CONTEXT_CHANGED" }
    require(before.getJSONArray("currentSignerSha256").toString() == observed.getJSONArray("currentSignerSha256").toString()) { "ANDROID_RUNTIME_CONTEXT_CHANGED" }
    val info = currentPackageInfo()
    val application = requireNotNull(info.applicationInfo)
    val source = File(requireNotNull(application.sourceDir))
    require(source.isFile) { "ANDROID_INSTALL_OBSERVATION_UNAVAILABLE" }
    val sha256 = sha256Hex(source).lowercase(java.util.Locale.ROOT)
    val after = currentPackageInfo()
    require(after.applicationInfo?.sourceDir == application.sourceDir && AndroidTrialInstallJournal.same(before, currentAndroidTrialRuntime())) { "ANDROID_RUNTIME_CONTEXT_CHANGED" }
    return JSONObject().put("sha256", sha256).put("splitApksPresent", !application.splitSourceDirs.isNullOrEmpty())
  }

  private fun verifyTrialArchiveCurrentSigner(metadata: JSONObject, file: File) {
    val info = packageArchiveInfo(file)
    val signers = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val signing = requireNotNull(info.signingInfo)
      AndroidUpdateRuntimeInfo.currentSignerDigests(signing.hasMultipleSigners(),
        signing.apkContentsSigners?.map { it.toByteArray() } ?: emptyList(),
        signing.signingCertificateHistory?.map { it.toByteArray() })
    } else {
      @Suppress("DEPRECATION")
      val contents = info.signatures?.map { it.toByteArray() } ?: emptyList()
      AndroidUpdateRuntimeInfo.currentSignerDigests(true, contents, null)
    }
    require(signers == listOf(metadata.getString("signerSha256"))) { "ANDROID_UPDATE_CURRENT_SIGNER_MISMATCH" }
  }

  private fun fetchAndroidPackageStatus(): JSONObject {
    val generation = synchronized(authStateLock) {
      ensureAuthenticationEntryAllowed()
      prefs.getLong("authGeneration", 0)
    }
    val profile = currentProfile()
    val actorId = requestActorId()
    val grant = activeRequestGrant()
    val fence = captureAuthBoundNetworkFence(profile, actorId, grant.getString("authGrantId"), generation)
    val result = signedPost(
      currentOffer(),
      PairedHubProtocol.ANDROID_PACKAGE_STATUS_PATH,
      PairedHubProtocol.buildAndroidPackageStatusBody(
        profile,
        actorId,
        grant.getString("authGrantId"),
      ),
      fence,
    )
    synchronized(authStateLock) { requireAuthBoundNetworkFence(fence) }
    return result
  }

  private fun androidPackageMetadataFromStatus(status: JSONObject): JSONObject {
    val metadata = status.optJSONObject("metadata") ?: JSONObject()
      .put("packageId", status.optString("packageId"))
      .put("versionName", status.optString("versionName"))
      .put("versionCode", status.optLong("versionCode", 0))
      .put("bytes", status.optLong("bytes", 0))
      .put("sha256", status.optString("sha256"))
      .put("signerSha256", status.optString("signerSha256"))
      .put("abi", status.optJSONArray("abi") ?: JSONArray())
      .put("fileName", status.optString("fileName"))
      .put("syntheticDataOnly", status.optBoolean("syntheticDataOnly", false))
      .put("realCustomerDataAllowed", status.optBoolean("realCustomerDataAllowed", true))
    validateAndroidPackageMetadata(metadata)
    return JSONObject(metadata.toString())
  }

  private fun verifyAndroidPackageMetadata(metadata: JSONObject, current: PackageInfo = currentPackageInfo()): Boolean {
    validateAndroidPackageMetadata(metadata)
    if (metadata.getLong("versionCode") <= packageInfoVersionCode(current)) return false
    val abi = metadata.getJSONArray("abi")
    require((0 until abi.length()).any { abi.getString(it) in Build.SUPPORTED_ABIS }) { "ANDROID_UPDATE_PACKAGE_MISMATCH" }
    require(normalizeHex(metadata.getString("signerSha256")) in signingDigests(current)) { "ANDROID_UPDATE_SIGNER_MISMATCH" }
    return true
  }

  private fun validateAndroidPackageMetadata(metadata: JSONObject) {
    require(metadata.keys().asSequence().all { key ->
      key in setOf(
        "packageId",
        "versionName",
        "versionCode",
        "bytes",
        "sha256",
        "signerSha256",
        "abi",
        "fileName",
        "syntheticDataOnly",
        "realCustomerDataAllowed",
      )
    }) { "ANDROID_UPDATE_PACKAGE_MISMATCH" }
    require(metadata.getString("packageId") == BuildConfig.APPLICATION_ID) {
      "ANDROID_UPDATE_PACKAGE_MISMATCH"
    }
    require(metadata.optString("fileName") == "app.apk") {
      "ANDROID_UPDATE_PACKAGE_MISMATCH"
    }
    require(metadata.optBoolean("syntheticDataOnly", false)) {
      "SYNTHETIC_ONLY_REQUIRED"
    }
    require(!metadata.optBoolean("realCustomerDataAllowed", true)) {
      "REAL_CUSTOMER_DATA_DENIED"
    }
    require(metadata.optLong("versionCode", 0) > 0) { "ANDROID_UPDATE_VERSION_INVALID" }
    require(metadata.optLong("bytes", 0) in 1L..150_000_000L) {
      "ANDROID_UPDATE_PACKAGE_MISMATCH"
    }
    require(metadata.optString("versionName").isNotBlank()) {
      "ANDROID_UPDATE_VERSION_INVALID"
    }
    require(normalizeHex(metadata.optString("sha256")).matches(Regex("^[0-9A-F]{64}$"))) {
      "ANDROID_UPDATE_HASH_MISMATCH"
    }
    require(normalizeHex(metadata.optString("signerSha256")).matches(Regex("^[0-9A-F]{64}$"))) {
      "ANDROID_UPDATE_SIGNER_MISMATCH"
    }
    val abi = metadata.optJSONArray("abi") ?: JSONArray()
    require((0 until abi.length()).any { index -> abi.optString(index) == "arm64-v8a" }) {
      "ANDROID_UPDATE_PACKAGE_MISMATCH"
    }
  }

  private fun downloadAndroidPackage(metadata: JSONObject, trialOfferId: String? = null, fence: AuthBoundNetworkRequestPolicy.Fence? = null): File {
    validateAndroidPackageMetadata(metadata)
    require(metadata.getLong("versionCode") > currentVersionCode()) {
      "ANDROID_UPDATE_VERSION_INVALID"
    }
    val profile = currentProfile()
    val grant = activeRequestGrant()
    val packageId = metadata.getString("packageId")
    val versionCode = metadata.getLong("versionCode")
    val expectedBytes = metadata.getLong("bytes")
    val directory = updateCacheDir(trialOfferId != null)
    val target = cachedAndroidPackageFile(metadata, trialOfferId != null)
    val temp = File(directory, "app.apk.tmp")
    val manifestTemp = File(directory, "manifest.json.tmp")
    if (temp.exists() && !temp.delete()) throw HubException("ANDROID_UPDATE_FAILED")
    var offset = 0L
    var index = 0L
    FileOutputStream(temp).use { output ->
      while (offset < expectedBytes) {
        val response = signedPost(
          currentOffer(),
          if (trialOfferId == null) PairedHubProtocol.ANDROID_PACKAGE_CHUNK_PATH else PairedHubProtocol.ANDROID_TRIAL_PACKAGE_CHUNK_PATH,
          PairedHubProtocol.buildAndroidPackageChunkBody(
            profile,
            requestActorId(),
            grant.getString("authGrantId"),
            packageId,
            versionCode,
            index,
          ).also { if (trialOfferId != null) it.put("offerId", trialOfferId) },
          fence,
        )
        if (trialOfferId != null) require(response.getString("offerId") == trialOfferId
          && response.getString("packageId") == packageId && response.getLong("versionCode") == versionCode) { "ANDROID_UPDATE_TRIAL_SELECTION_CHANGED" }
        if (trialOfferId == null) require(response.optString("packageId") == packageId
          && normalizeHex(response.optString("totalSha256")) == normalizeHex(metadata.getString("sha256"))) { "ANDROID_UPDATE_PACKAGE_MISMATCH" }
        require(response.optLong("index", index) == index) {
          "ANDROID_UPDATE_CHUNK_INVALID"
        }
        require(response.optLong("offset", offset) == offset) {
          "ANDROID_UPDATE_CHUNK_INVALID"
        }
        val encoded = response.optString("bytesBase64")
          .ifBlank { response.optString("chunkBase64") }
          .ifBlank { response.optString("dataBase64") }
          .ifBlank { response.optString("base64") }
        val bytes = decodePackageChunk(encoded)
        require(bytes.isNotEmpty() && bytes.size <= PairedHubProtocol.ANDROID_PACKAGE_CHUNK_BYTES) {
          "ANDROID_UPDATE_CHUNK_INVALID"
        }
        output.write(bytes)
        offset += bytes.size.toLong()
        index += 1
        require(offset <= expectedBytes) { "ANDROID_UPDATE_CHUNK_INVALID" }
      }
    }
    verifyFileSha256(metadata, temp)
    if (target.exists() && !target.delete()) throw HubException("ANDROID_UPDATE_FAILED")
    if (!temp.renameTo(target)) throw HubException("ANDROID_UPDATE_FAILED")
    manifestTemp.writeText(metadata.toString(), Charsets.UTF_8)
    val manifestFile = File(directory, "manifest.json")
    if (manifestFile.exists() && !manifestFile.delete()) throw HubException("ANDROID_UPDATE_FAILED")
    if (!manifestTemp.renameTo(manifestFile)) throw HubException("ANDROID_UPDATE_FAILED")
    return target
  }

  private fun fetchCachedAndroidPackageManifest(trial: Boolean = false): JSONObject {
    val manifest = File(updateCacheDir(trial), "manifest.json")
    if (!manifest.isFile) throw HubException("ANDROID_UPDATE_UNAVAILABLE")
    return try {
      JSONObject(manifest.readText(Charsets.UTF_8)).also(::validateAndroidPackageMetadata)
    } catch (error: HubException) {
      throw error
    } catch (_: Exception) {
      throw HubException("ANDROID_UPDATE_PACKAGE_MISMATCH")
    }
  }

  private fun cachedAndroidPackageFile(metadata: JSONObject, trial: Boolean = false): File {
    validateAndroidPackageMetadata(metadata)
    return File(updateCacheDir(trial), "app.apk")
  }

  private fun verifyCachedAndroidPackage(metadata: JSONObject, file: File): JSONObject {
    validateAndroidPackageMetadata(metadata)
    require(file.isFile) { "ANDROID_UPDATE_UNAVAILABLE" }
    require(file.length() == metadata.getLong("bytes")) { "ANDROID_UPDATE_PACKAGE_MISMATCH" }
    val sha256 = verifyFileSha256(metadata, file)
    val packageInfo = packageArchiveInfo(file)
    require(packageInfo.packageName == BuildConfig.APPLICATION_ID) {
      "ANDROID_UPDATE_PACKAGE_MISMATCH"
    }
    require(packageInfoVersionCode(packageInfo) == metadata.getLong("versionCode")) {
      "ANDROID_UPDATE_VERSION_INVALID"
    }
    require(packageInfoVersionCode(packageInfo) > currentVersionCode()) {
      "ANDROID_UPDATE_VERSION_INVALID"
    }
    val candidateSigners = signingDigests(packageInfo)
    val currentSigners = signingDigests(currentPackageInfo())
    val manifestSigner = normalizeHex(metadata.getString("signerSha256"))
    require(candidateSigners.contains(manifestSigner)) {
      "ANDROID_UPDATE_SIGNER_MISMATCH"
    }
    require(candidateSigners.any { signer -> currentSigners.contains(signer) }) {
      "ANDROID_UPDATE_SIGNER_MISMATCH"
    }
    return JSONObject()
      .put("sha256", sha256)
      .put("signerSha256", manifestSigner)
      .put("packageId", packageInfo.packageName)
      .put("versionCode", packageInfoVersionCode(packageInfo))
      .put("syntheticDataOnly", true)
      .put("realCustomerDataAllowed", false)
  }

  private fun verifyFileSha256(metadata: JSONObject, file: File): String {
    val actual = sha256Hex(file)
    require(actual == normalizeHex(metadata.getString("sha256"))) {
      "ANDROID_UPDATE_HASH_MISMATCH"
    }
    return actual
  }

  private fun updateCacheDir(trial: Boolean = false): File {
    val directory = File(activity.cacheDir, if (trial) "android-trial-updates" else "android-updates")
    if (!directory.exists() && !directory.mkdirs()) throw HubException("ANDROID_UPDATE_FAILED")
    return directory
  }

  private fun decodePackageChunk(encoded: String): ByteArray {
    if (encoded.isBlank()) throw HubException("ANDROID_UPDATE_CHUNK_INVALID")
    return try {
      Base64.getDecoder().decode(encoded)
    } catch (_: Exception) {
      try {
        Base64.getUrlDecoder().decode(encoded)
      } catch (_: Exception) {
        throw HubException("ANDROID_UPDATE_CHUNK_INVALID")
      }
    }
  }

  private fun sha256Hex(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val buffer = ByteArray(64 * 1024)
      while (true) {
        val read = input.read(buffer)
        if (read == -1) break
        digest.update(buffer, 0, read)
      }
    }
    return digest.digest().toHexString().uppercase(Locale.ROOT)
  }

  private fun certificateSha256Hex(encodedCertificate: ByteArray): String {
    return MessageDigest.getInstance("SHA-256")
      .digest(encodedCertificate)
      .toHexString()
      .uppercase(Locale.ROOT)
  }

  private fun normalizeHex(value: String): String {
    return value.trim().replace(":", "").uppercase(Locale.ROOT)
  }

  private fun currentVersionCode(): Long {
    return packageInfoVersionCode(currentPackageInfo())
  }

  private fun currentPackageInfo(): PackageInfo {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      activity.packageManager.getPackageInfo(
        BuildConfig.APPLICATION_ID,
        PackageManager.GET_SIGNING_CERTIFICATES,
      )
    } else {
      @Suppress("DEPRECATION")
      activity.packageManager.getPackageInfo(
        BuildConfig.APPLICATION_ID,
        PackageManager.GET_SIGNATURES,
      )
    }
  }

  private fun packageArchiveInfo(file: File): PackageInfo {
    @Suppress("DEPRECATION")
    val info = activity.packageManager.getPackageArchiveInfo(
      file.absolutePath,
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        PackageManager.GET_SIGNING_CERTIFICATES
      } else {
        PackageManager.GET_SIGNATURES
      },
    ) ?: throw HubException("ANDROID_UPDATE_PACKAGE_MISMATCH")
    return info
  }

  private fun packageInfoVersionCode(info: PackageInfo): Long {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      info.longVersionCode
    } else {
      @Suppress("DEPRECATION")
      info.versionCode.toLong()
    }
  }

  private fun signingDigests(info: PackageInfo): Set<String> {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      val signingInfo = info.signingInfo ?: throw HubException("ANDROID_UPDATE_SIGNER_MISMATCH")
      val signatures = if (signingInfo.hasMultipleSigners()) {
        signingInfo.apkContentsSigners
      } else {
        signingInfo.signingCertificateHistory
      }
      signatures.map { signature -> certificateSha256Hex(signature.toByteArray()) }.toSet()
    } else {
      @Suppress("DEPRECATION")
      info.signatures?.map { signature -> certificateSha256Hex(signature.toByteArray()) }?.toSet()
        ?: emptySet()
    }.also { digests ->
      require(digests.isNotEmpty()) { "ANDROID_UPDATE_SIGNER_MISMATCH" }
    }
  }

  private fun requiresUnknownAppConsent(): Boolean {
    return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
      !activity.packageManager.canRequestPackageInstalls()
  }

  private fun postJson(
    offer: PairedHubProtocol.PairingOffer,
    path: String,
    body: JSONObject,
    signed: JSONObject?,
    sendFence: AuthBoundNetworkRequestPolicy.Fence? = null,
    centralAssertCurrent: (() -> Unit)? = null,
  ): JSONObject {
    return postJsonWithPeerCertificate(
      offer,
      path,
      body,
      signed,
      HubTrust.StoredCertificate,
      sendFence = sendFence,
      centralAssertCurrent = centralAssertCurrent,
    ).body
  }

  private fun postJsonWithPeerCertificate(
    offer: PairedHubProtocol.PairingOffer,
    path: String,
    body: JSONObject,
    signed: JSONObject?,
    trust: HubTrust,
    wifiNetwork: Network? = null,
    sendFence: AuthBoundNetworkRequestPolicy.Fence? = null,
    centralAssertCurrent: (() -> Unit)? = null,
    fieldOwner: StaffFieldGate.Attempt? = null,
  ): HubPostResult {
    if (BuildConfig.BC_LOCAL_ONLY && !allowsFieldVisitPairing(offer.realmId)) throw HubException("REALM_MISMATCH")
    val centralLogin = path == CentralLoginRequestPolicy.PATH
    if (BuildConfig.BC_LOCAL_ONLY && (centralLogin || path == StaffPrivateConnectionPolicy.RELAY_SETTINGS))
      throw HubException("PLATFORM_NOT_SUPPORTED")
    var centralBodyMayHaveBeenSent = false
    var centralConnection: HttpsURLConnection? = null
    try {
    val target = offer.endpoint.resolve(path)
    require(target.scheme == "https") { "HTTPS_REQUIRED" }
    val selectedNetwork = wifiNetwork ?: currentWifiNetwork()
    val presenceEpoch = shopPresence.networkEpoch()
    val connection = openWifiBoundConnection(target, selectedNetwork)
    if (fieldOwner != null) {
      fieldOwner.abort = { Thread { runCatching { connection.disconnect() } }.start() }
      centralConnection = connection
      centralAssertCurrent!!.invoke()
    }
    if (centralLogin) centralConnection = connection
    connection.sslSocketFactory = when (trust) {
      HubTrust.StoredCertificate -> sslContextFor(offer.certificate()).socketFactory
      HubTrust.SpkiPin -> sslContextForSpkiPin(offer.spkiSha256).socketFactory
    }
    connection.instanceFollowRedirects = false
    connection.requestMethod = "POST"
    connection.connectTimeout = 5000
    connection.readTimeout = if (centralLogin) CentralLoginRequestPolicy.READ_TIMEOUT_MILLIS
      else if (path == StoreTrialProtocol.PATH || path == StorePlanGrantProtocol.PATH || path == StoreWorkEntitlementProtocol.PATH) 30_000 else 8000
    connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
    connection.setRequestProperty("Accept", "application/json")
    signed?.let { connection.setRequestProperty("X-Body-Conditioner-Signed", "v1") }
    connection.doOutput = true
    val canonicalBody = PairedHubProtocol.canonicalJson(body)
    if (BenefitNativeProtocol.isPath(path)) {
      require(canonicalBody.toByteArray(Charsets.UTF_8).size <= BenefitNativeProtocol.REQUEST_MAX_BYTES + 4096) { "BENEFIT_REQUEST_TOO_LARGE" }
      require(sendFence != null) { "AUTH_REQUIRED" }
    }
    if (centralLogin) {
      val bytes = canonicalBody.toByteArray(Charsets.UTF_8)
      connection.setFixedLengthStreamingMode(bytes.size)
      connection.connectTimeout = CentralLoginRequestPolicy.CONNECT_TIMEOUT_MILLIS
      connection.connect()
      centralAssertCurrent?.invoke()
      // getOutputStream can transmit headers. From this point, even an error
      // before a complete response is delivery-ambiguous and cannot be replayed.
      centralBodyMayHaveBeenSent = true
      val output = if (sendFence == null) connection.outputStream else openAuthBoundRequestBodyStream(connection, sendFence)
      output.use { it.write(bytes) }
    } else if (fieldOwner != null) {
      val bytes = canonicalBody.toByteArray(Charsets.UTF_8)
      connection.setFixedLengthStreamingMode(bytes.size)
      connection.connect()
      centralAssertCurrent!!.invoke()
      connection.outputStream.use { centralAssertCurrent(); it.write(bytes) }
    } else if (sendFence == null) {
      OutputStreamWriter(connection.outputStream, Charsets.UTF_8).use { it.write(canonicalBody) }
    } else {
      val output = openAuthBoundRequestBodyStream(connection, sendFence)
      OutputStreamWriter(output, Charsets.UTF_8).use { it.write(canonicalBody) }
    }
    val status = connection.responseCode
    require(status !in 300..399) { "REDIRECT_REJECTED" }
    if (fieldOwner != null) {
      val leaf = connection.serverCertificates.firstOrNull() as? X509Certificate ?: throw HubException("FINGERPRINT_MISMATCH")
      require(PairedHubProtocol.spkiSha256(leaf) == offer.spkiSha256) { "FINGERPRINT_MISMATCH" }
      if (status == 404) throw HubException("FIELD_HUB_UPDATE_REQUIRED",404)
    }
    val contentType = connection.contentType ?: ""
    require(PairedHubProtocol.isJsonContentType(contentType)) { "NON_JSON_RESPONSE" }
    if (status !in 200..299) {
      val errorBytes = readBounded(connection.errorStream)
      val errorCode = if (errorBytes.isNotEmpty()) {
        JSONObject(String(errorBytes, Charsets.UTF_8)).optString("errorCode")
      } else {
        ""
      }
      val centralCode = errorCode.takeIf { path == "/auth/v1/central-login" && it.matches(Regex("^HQ_[A-Z0-9_]{1,100}$")) }
      val signatureCode = errorCode.takeIf { path == CustomerSignatureHandoffPolicy.PATH
        && (it.matches(Regex("^(CUSTOMER_SIGNATURE_|INVALID_CUSTOMER_SIGNATURE_|CUSTOMER_PORTAL_|CUSTOMER_INTAKE_)[A-Z0-9_]{1,100}$"))
          || it in setOf("CUSTOMER_TERMINAL_LEDGER_CODE", "CUSTOMER_TERMINAL_LEDGER_INVALID", "CUSTOMER_TERMINAL_LEDGER_EXPIRED",
            "CUSTOMER_TERMINAL_LEDGER_PASSWORD_INVALID", "CUSTOMER_TERMINAL_LEDGER_PASSWORD_TRY_LATER",
            "CUSTOMER_TERMINAL_LEDGER_PASSWORD_UNAVAILABLE", "CUSTOMER_TERMINAL_LEDGER_PASSWORD_BUSY",
            "CUSTOMER_TERMINAL_FORBIDDEN", "CUSTOMER_TERMINAL_PC_ACCOUNT_REQUIRED", "CUSTOMER_TERMINAL_DEVICE_BUSY")) }
      throw HubException(signatureCode ?: centralCode ?: PairedHubProtocol.workPublicErrorCandidate(errorCode)
        ?: PairedHubProtocol.allowlistedErrorCode(errorCode, path, status) ?: "HTTP_$status", httpStatus = status)
    }
    val bytes = if (path == "/appointments/v1/exchange") BenefitNativeProtocol.readResponse(connection.inputStream, 8 * 1024 * 1024)
      else if (BenefitNativeProtocol.isPath(path)) BenefitNativeProtocol.readResponse(connection.inputStream, BenefitNativeProtocol.RESPONSE_MAX_BYTES)
      else readBounded(connection.inputStream)
    val leafCertificate = connection.serverCertificates.firstOrNull() as? X509Certificate
      ?: throw HubException("FINGERPRINT_MISMATCH")
    require(PairedHubProtocol.spkiSha256(leafCertificate) == offer.spkiSha256) { "FINGERPRINT_MISMATCH" }
    if (fieldOwner != null) return HubPostResult(JSONObject(String(bytes, Charsets.UTF_8)),
      Base64.getEncoder().encodeToString(leafCertificate.encoded))
    lastPinnedNetwork = selectedNetwork
    // An unregistered offer is not presence proof. Only the current enrolled
    // PC key, reached on this exact OS Wi-Fi connection, may grant visibility.
    if (signed != null && hasCompleteIdentityProfile()) {
      val registered = currentProfile()
      if (registered.realmId == offer.realmId && registered.spkiSha256 == offer.spkiSha256) {
        shopPresence.observePinned(registered, selectedNetwork, presenceEpoch)
      }
    }
    return HubPostResult(
      body = JSONObject(String(bytes, Charsets.UTF_8)),
      leafCertDerBase64 = Base64.getEncoder().encodeToString(leafCertificate.encoded),
    )
    } catch (error: Exception) {
      if (centralLogin && canRediscoverAfter(error)) throw CentralLoginRequestPolicy.DeliveryFailure(centralBodyMayHaveBeenSent, error)
      throw error
    } finally {
      fieldOwner?.abort = null
      centralConnection?.disconnect()
    }
  }

  private fun canRediscoverAfter(error: Exception): Boolean {
    return generateSequence(error as Throwable) { it.cause }
      .take(8)
      .any {
        it is ConnectException
          || it is NoRouteToHostException
          || it is UnknownHostException
          || it is SocketTimeoutException
          || it is IOException
          || it is SSLHandshakeException
          || it is SSLPeerUnverifiedException
      }
  }

  private fun rediscoverHub(
    profile: PairedHubProtocol.DeviceProfile,
    persistProfile: Boolean = true,
  ): PairedHubProtocol.PairingOffer? {
    currentLanWifiNetworkOrNull()?.let { lanNetwork ->
      rediscoverHubOnNetwork(profile, lanNetwork, persistProfile)?.let { return it }
    }
    val storedNetwork = decryptStoredNetworkOrNull() ?: return null
    val hotspotNetwork = connectStoreNetwork(storedNetwork)
    return rediscoverHubOnNetwork(profile, hotspotNetwork, persistProfile)
  }

  private fun rediscoverHubOnNetwork(
    profile: PairedHubProtocol.DeviceProfile,
    wifiNetwork: Network,
    persistProfile: Boolean = true,
  ): PairedHubProtocol.PairingOffer? {
    val connectivityManager = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val localLink = connectivityManager.getLinkProperties(wifiNetwork)
      ?.linkAddresses?.firstOrNull { it.address is Inet4Address && !it.address.isLoopbackAddress && !it.address.isLinkLocalAddress }
      ?: return null
    val localHost = localLink.address.hostAddress ?: return null
    val preferredHost = runCatching { URI(profile.endpoint).host }.getOrNull()
    val udpCandidates = discoverHubViaUdp(wifiNetwork, preferredHost)
      .filter { candidate ->
        candidate.realmId == profile.realmId && candidate.spkiSha256 == profile.spkiSha256
      }
      .mapNotNull { it.endpoint.host }
    val candidates = PairedHubProtocol.localDiscoveryCandidates(localHost, preferredHost, localLink.prefixLength, udpCandidates)
    if (candidates.isEmpty()) return null

    val socketFactory = sslContextForSpkiPin(profile.spkiSha256).socketFactory
    val executor = Executors.newFixedThreadPool(minOf(DISCOVERY_PARALLELISM, candidates.size)) { task ->
      Thread(task, "bc-paired-hub-discovery").apply { isDaemon = true }
    }
    val completion = ExecutorCompletionService<DiscoveredHub?>(executor)
    return try {
      candidates.forEach { host ->
        completion.submit {
          probeHubCandidate(wifiNetwork, host, profile, socketFactory)
        }
      }
      val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(DISCOVERY_BUDGET_MS)
      repeat(candidates.size) {
        val remaining = deadline - System.nanoTime()
        if (remaining <= 0) return@repeat
        val future = completion.poll(remaining, TimeUnit.NANOSECONDS) ?: return@repeat
        val found = runCatching { future.get() }.getOrNull() ?: return@repeat
        if (persistProfile) {
          val saved = prefs.edit()
            .putString("endpoint", found.endpoint.toString())
            .putString("certDerBase64", found.certDerBase64)
            .commit()
          if (!saved) throw HubException("DEVICE_SECURITY_FAILED")
        }
        return PairedHubProtocol.PairingOffer(
          raw = "",
          pairingVersion = 1,
          version = PairedHubProtocol.CONTRACT_VERSION,
          endpoint = found.endpoint,
          realmId = profile.realmId,
          certDerBase64 = found.certDerBase64,
          spkiSha256 = profile.spkiSha256,
          codeId = "",
          expiresAt = "",
          syntheticDataOnly = true,
        )
      }
      null
    } finally {
      executor.shutdownNow()
    }
  }

  private fun rediscoverPairingOnNetwork(
    bootstrap: PairedHubProtocol.PairingBootstrap,
    wifiNetwork: Network,
  ): PairedHubProtocol.PairingBootstrap? {
    val offer = bootstrap.offer
    val temporaryProfile = PairedHubProtocol.DeviceProfile(
      endpoint = offer.endpoint.toString(),
      realmId = offer.realmId,
      certDerBase64 = offer.certDerBase64 ?: "",
      spkiSha256 = offer.spkiSha256,
      deviceId = "PAIRING-PENDING",
      storeId = PairedHubProtocol.DEFAULT_STORE_ID,
    )
    val discovered = rediscoverHubOnNetwork(temporaryProfile, wifiNetwork, persistProfile = false) ?: return null
    return bootstrap.copy(
      offer = offer.copy(
        endpoint = discovered.endpoint,
        certDerBase64 = discovered.certDerBase64,
      ),
    )
  }

  private fun probeHubCandidate(
    wifiNetwork: Network,
    host: String,
    profile: PairedHubProtocol.DeviceProfile,
    socketFactory: SSLSocketFactory,
  ): DiscoveredHub? {
    val endpoint = URI("https://$host:$HUB_PORT")
    val connection = openWifiBoundConnection(endpoint.resolve("/health"), wifiNetwork)
    return try {
      connection.sslSocketFactory = socketFactory
      connection.instanceFollowRedirects = false
      connection.requestMethod = "GET"
      connection.connectTimeout = DISCOVERY_CONNECT_TIMEOUT_MS
      connection.readTimeout = DISCOVERY_READ_TIMEOUT_MS
      connection.useCaches = false
      connection.setRequestProperty("Accept", "application/json")
      if (connection.responseCode != 200) return null
      if (!PairedHubProtocol.isJsonContentType(connection.contentType ?: "")) return null
      val bytes = readBounded(connection.inputStream)
      val leafCertificate = connection.serverCertificates.firstOrNull() as? X509Certificate ?: return null
      if (PairedHubProtocol.spkiSha256(leafCertificate) != profile.spkiSha256) return null
      val health = JSONObject(String(bytes, Charsets.UTF_8))
      if (health.optString("status") != "demo_only") return null
      if (health.optString("realmId") != profile.realmId) return null
      if (health.optString("endpoint") != endpoint.toString()) return null
      if (PairedHubProtocol.normalizeFingerprint(health.optString("spkiSha256")) != profile.spkiSha256) return null
      if (!health.optBoolean("syntheticDataOnly", false)) return null
      if (health.optBoolean("realCustomerDataAllowed", true)) return null
      lastPinnedNetwork = wifiNetwork
      DiscoveredHub(
        endpoint = endpoint,
        certDerBase64 = Base64.getEncoder().encodeToString(leafCertificate.encoded),
        authorityInstanceId = health.optString("authorityInstanceId"),
      )
    } catch (_: Exception) {
      null
    } finally {
      connection.disconnect()
    }
  }

  private fun openWifiBoundConnection(target: URI): HttpsURLConnection {
    return openWifiBoundConnection(target, currentWifiNetwork())
  }

  private fun connectStoreNetwork(storeNetwork: PairedHubProtocol.StoreNetwork): Network {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      throw HubException("STORE_WIFI_UNSUPPORTED")
    }
    val wifiManager = activity.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    if (!isWifiEnabled(wifiManager)) throw HubException("WIFI_DISABLED")
    if (activity.checkSelfPermission(Manifest.permission.CHANGE_NETWORK_STATE) != PackageManager.PERMISSION_GRANTED) {
      throw HubException("STORE_WIFI_MANIFEST_PERMISSION_MISSING")
    }
    val runtimePermission = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      Manifest.permission.NEARBY_WIFI_DEVICES
    } else {
      Manifest.permission.ACCESS_FINE_LOCATION
    }
    if (activity.checkSelfPermission(runtimePermission) != PackageManager.PERMISSION_GRANTED) {
      throw HubException("STORE_WIFI_RUNTIME_PERMISSION_MISSING")
    }
    val connectivityManager = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    storeNetworkLease
      ?.takeIf { it.storeNetwork.ssid == storeNetwork.ssid && isReadyWifiNetwork(it.network) }
      ?.let { lease ->
        retainStoreNetworkLease(lease)
        return lease.network
      }

    requireStoreNetworkSuggestionPolicyReady()

    findReadyStoreWifiNetwork(connectivityManager, storeNetwork.ssid)?.let { readyNetwork ->
      return readyNetwork
    }

    val explicitStoreNetworkFallbackAllowed = networkCommandContext.get()?.allowStoreNetworkSwitch == true
    val concurrentLocalOnlySupported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
      runCatching { wifiManager.isStaConcurrencyForLocalOnlyConnectionsSupported }.getOrDefault(false)
    when (StoreNetworkConnectionPolicy.decide(
      wifiEnabled = true,
      pinnedLanAvailable = false,
      connectedStoreNetworkAvailable = false,
      storedStoreNetworkAvailable = true,
      concurrentLocalOnlySupported = concurrentLocalOnlySupported,
      explicitStoreNetworkFallbackAllowed = explicitStoreNetworkFallbackAllowed,
    )) {
      StoreNetworkConnectionPolicy.Decision.USE_CONCURRENT_STORE_NETWORK,
      StoreNetworkConnectionPolicy.Decision.USE_MANUAL_TEMPORARY_STORE_NETWORK -> Unit
      StoreNetworkConnectionPolicy.Decision.INTERNET_PRESERVATION_REQUIRED -> {
        throw HubException("INTERNET_PRESERVATION_REQUIRED")
      }
      StoreNetworkConnectionPolicy.Decision.WIFI_DISABLED -> throw HubException("WIFI_DISABLED")
      else -> throw HubException("WIFI_REQUIRED")
    }

    val specifier = WifiNetworkSpecifier.Builder()
      .setSsid(storeNetwork.ssid)
      .setWpa2Passphrase(storeNetwork.passphrase)
      .build()
    val request = NetworkRequest.Builder()
      .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
      .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
      .setNetworkSpecifier(specifier)
      .build()
    val latch = CountDownLatch(1)
    var resolvedNetwork: Network? = null
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        resolvedNetwork = network
        latch.countDown()
      }

      override fun onUnavailable() {
        latch.countDown()
      }

      override fun onLost(network: Network) {
        synchronized(this@PairedHubPlugin) {
          if (storeNetworkLease?.callback === this) {
            storeNetworkLease = null
          }
        }
      }
    }
    try {
      connectivityManager.requestNetwork(request, callback, STORE_WIFI_CONNECT_TIMEOUT_MS.toInt())
    } catch (_: SecurityException) {
      throw HubException("STORE_WIFI_PLATFORM_RESTRICTED")
    } catch (_: Exception) {
      throw HubException("STORE_WIFI_REQUEST_FAILED")
    }
    if (!latch.await(STORE_WIFI_CONNECT_TIMEOUT_MS + 5_000L, TimeUnit.MILLISECONDS)) {
      runCatching { connectivityManager.unregisterNetworkCallback(callback) }
      throw HubException("STORE_WIFI_TIMEOUT")
    }
    val network = resolvedNetwork ?: run {
      runCatching { connectivityManager.unregisterNetworkCallback(callback) }
      throw HubException("STORE_WIFI_REJECTED")
    }
    if (!waitForReadyWifiNetwork(network, WIFI_READY_WAIT_MS)) {
      runCatching { connectivityManager.unregisterNetworkCallback(callback) }
      throw HubException("STORE_WIFI_TIMEOUT")
    }
    val installedLease = StoreNetworkLease(storeNetwork, network, callback)
    val previous = synchronized(this) {
      val previousLease = storeNetworkLease
      storeNetworkLease = installedLease
      previousLease
    }
    previous?.let { runCatching { connectivityManager.unregisterNetworkCallback(it.callback) } }
    retainStoreNetworkLease(installedLease)
    return network
  }

  private fun migrateLegacyStoreNetworkSuggestionBestEffort(): Boolean {
    val migrationPending = prefs.getBoolean("storeNetworkSuggestionCleanupPending", false)
    val cleanupNeeded = StoreNetworkConnectionPolicy.needsSuggestionCleanup(
      storedVersion = prefs.getInt("storeNetworkConnectionPolicyVersion", 0),
      legacyAutoJoinRecorded = prefs.getBoolean("storeNetworkAutoJoin", false),
      storedNetworkMetadataPresent = prefs.contains("storeNetworkIv") || prefs.contains("encryptedStoreNetwork"),
      cleanupPending = migrationPending,
    )
    if (!cleanupNeeded) {
      val saved = prefs.edit()
        .putInt("storeNetworkConnectionPolicyVersion", StoreNetworkConnectionPolicy.VERSION)
        .putBoolean("storeNetworkAutoJoin", false)
        .commit()
      if (!saved) throw HubException("DEVICE_SECURITY_FAILED")
      return true
    }
    if (!prefs.edit().putBoolean("storeNetworkSuggestionCleanupPending", true).commit()) {
      throw HubException("DEVICE_SECURITY_FAILED")
    }
    val cleared = try {
      clearAllStoreNetworkSuggestions("STORE_WIFI_POLICY_CLEANUP_PENDING")
      true
    } catch (_: Exception) {
      false
    }
    if (!cleared) return false
    val saved = prefs.edit()
      .putInt("storeNetworkConnectionPolicyVersion", StoreNetworkConnectionPolicy.VERSION)
      .putBoolean("storeNetworkAutoJoin", false)
      .remove("storeNetworkSuggestionCleanupPending")
      .commit()
    if (!saved) throw HubException("DEVICE_SECURITY_FAILED")
    return true
  }

  private fun requireStoreNetworkSuggestionPolicyReady() {
    val cleanupComplete = migrateLegacyStoreNetworkSuggestionBestEffort()
    if (!cleanupComplete || !PairedSessionCleanupPolicy.networkPathAllowed(
        policySuggestionCleanupPending = prefs.getBoolean("storeNetworkSuggestionCleanupPending", false),
        requestsNewStoreNetwork = true,
      )) {
      throw HubException("STORE_WIFI_POLICY_CLEANUP_PENDING")
    }
  }

  private fun clearAllStoreNetworkSuggestions(
    failureCode: String,
    wifiManager: WifiManager? = null,
  ) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    if (activity.checkSelfPermission(Manifest.permission.CHANGE_WIFI_STATE) != PackageManager.PERMISSION_GRANTED) {
      throw HubException(failureCode)
    }
    val manager = wifiManager
      ?: activity.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    val cleanup = PairedSessionCleanupPolicy.attemptSuggestionCleanup(
      inventoryReadSupported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R,
      successStatus = WifiManager.STATUS_NETWORK_SUGGESTIONS_SUCCESS,
      removeAll = { manager.removeNetworkSuggestions(emptyList<WifiNetworkSuggestion>()) },
      readAppOwnedSuggestionCount = {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) throw UnsupportedOperationException()
        manager.networkSuggestions.size
      },
    )
    if (!cleanup.complete) {
      throw HubException(failureCode)
    }
  }

  private fun findReadyStoreWifiNetwork(
    connectivityManager: ConnectivityManager,
    expectedSsid: String,
  ): Network? {
    return connectivityManager.allNetworks.firstOrNull { network ->
      val capabilities = connectivityManager.getNetworkCapabilities(network) ?: return@firstOrNull false
      val wifiInfo = capabilities.transportInfo as? WifiInfo ?: return@firstOrNull false
      val actualSsid = wifiInfo.ssid?.removeSurrounding("\"")
      capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
        && actualSsid == expectedSsid
        && isReadyWifiNetwork(network)
    }
  }

  private fun ByteArray.toHexString(): String = joinToString(separator = "") { byte ->
    "%02x".format(byte.toInt() and 0xff)
  }

  private fun isReadyWifiNetwork(network: Network): Boolean {
    val connectivityManager = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val caps = connectivityManager.getNetworkCapabilities(network) ?: return false
    return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
      && (!BuildConfig.BC_LOCAL_ONLY || !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN))
      && connectivityManager.getLinkProperties(network)
        ?.linkAddresses
        ?.any { link ->
          val address = link.address
          address is Inet4Address && !address.isLoopbackAddress && !address.isLinkLocalAddress
        } == true
  }

  private fun waitForReadyWifiNetwork(network: Network, timeoutMs: Long): Boolean {
    val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
    do {
      if (isReadyWifiNetwork(network)) return true
      if (System.nanoTime() >= deadline) return false
      Thread.sleep(200)
    } while (true)
  }

  private fun currentWifiNetwork(): Network {
    if (!isWifiEnabled()) throw HubException("WIFI_DISABLED")
    currentLanWifiNetworkOrNull()?.let { return it }
    storeNetworkLease?.takeIf { isReadyWifiNetwork(it.network) }?.let { lease ->
      retainStoreNetworkLease(lease)
      return lease.network
    }
    decryptStoredNetworkOrNull()?.let { stored ->
      return connectStoreNetwork(stored)
    }
    throw HubException("WIFI_REQUIRED")
  }

  private fun currentLanWifiNetworkOrNull(): Network? {
    if (!isWifiEnabled()) throw HubException("WIFI_DISABLED")
    // Reuse the exact connection already verified for this profile. Its SSID
    // or omission from a later allNetworks snapshot cannot require a new Wi-Fi
    // request. Temporary leases keep their existing retain/release path.
    return StoreNetworkConnectionPolicy.selectVerifiedLan(
      verifiedNetwork = lastPinnedNetwork,
      currentProfileAuthorityVerified = hasCompleteIdentityProfile() && hasVerifiedCurrentProfileAuthority(),
      temporaryStoreNetwork = storeNetworkLease?.network,
      isReady = ::isReadyWifiNetwork,
    ) {
      val connectivityManager = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
      val storeLeaseNetwork = storeNetworkLease?.network
      val storedSsid = runCatching { decryptStoredNetworkOrNull()?.ssid }.getOrNull()
      val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(LAN_READY_WAIT_MS)
      var ready: Network?
      do {
        ready = connectivityManager.allNetworks.firstOrNull { network ->
          if (network == storeLeaseNetwork || !isReadyWifiNetwork(network)) return@firstOrNull false
          val capabilities = connectivityManager.getNetworkCapabilities(network) ?: return@firstOrNull false
          val actualSsid = (capabilities.transportInfo as? WifiInfo)?.ssid?.removeSurrounding("\"")
          storedSsid.isNullOrBlank() || actualSsid.isNullOrBlank() || actualSsid != storedSsid
        }
        if (ready != null || System.nanoTime() >= deadline) break
        Thread.sleep(250)
      } while (true)
      ready
    }
  }

  private fun isWifiEnabled(wifiManager: WifiManager? = null): Boolean {
    val manager = wifiManager
      ?: activity.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    return runCatching { manager.isWifiEnabled }.getOrDefault(false)
  }

  private fun retainStoreNetworkLease(lease: StoreNetworkLease) {
    val context = networkCommandContext.get() ?: throw HubException("INTERNET_PRESERVATION_REQUIRED")
    if (context.retainedLease === lease) return
    synchronized(this) {
      lease.references += 1
      context.retainedLease = lease
    }
  }

  private fun releaseStoreNetworkLease(context: NetworkCommandContext) {
    val lease = context.retainedLease ?: return
    val shouldRelease = synchronized(this) {
      context.retainedLease = null
      lease.references = (lease.references - 1).coerceAtLeast(0)
      if (lease.references == 0) {
        if (storeNetworkLease === lease) storeNetworkLease = null
        if (lastPinnedNetwork == lease.network) lastPinnedNetwork = null
      }
      lease.references == 0
    }
    if (shouldRelease) {
      val connectivityManager = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
      runCatching { connectivityManager.unregisterNetworkCallback(lease.callback) }
    }
  }

  private fun discoverHubViaUdp(
    wifiNetwork: Network,
    preferredHost: String?,
  ): List<NearbyEndpoint> {
    val connectivityManager = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val linkProperties = connectivityManager.getLinkProperties(wifiNetwork) ?: return emptyList()
    val localLink = linkProperties.linkAddresses.firstOrNull { link ->
      val address = link.address
      address is Inet4Address && !address.isLoopbackAddress && !address.isLinkLocalAddress
    } ?: return emptyList()
    val localAddress = localLink.address as Inet4Address
    val destinations = linkedSetOf<InetAddress>()
    if (BuildConfig.BC_LOCAL_ONLY && (!isReadyWifiNetwork(wifiNetwork) || !LocalLanPolicy.permitsHost(localAddress.hostAddress))) return emptyList()
    preferredHost?.takeIf { !BuildConfig.BC_LOCAL_ONLY || LocalLanPolicy.permitsHost(it) }?.let { host ->
      runCatching { InetAddress.getByName(host) }
        .getOrNull()
        ?.takeIf { it is Inet4Address }
        ?.let(destinations::add)
    }
    directedBroadcastAddress(localAddress, localLink.prefixLength)
      ?.takeIf { !BuildConfig.BC_LOCAL_ONLY || LocalLanPolicy.permitsHost(it.hostAddress) }?.let(destinations::add)
    runCatching { InetAddress.getByName("255.255.255.255") }.getOrNull()?.let(destinations::add)
    if (destinations.isEmpty()) return emptyList()

    val nonceBytes = ByteArray(16).also(SecureRandom()::nextBytes)
    val nonce = nonceBytes.toHexString()
    val request = JSONObject()
      .put("marker", HUB_DISCOVERY_MARKER)
      .put("nonce", nonce)
      .toString()
      .toByteArray(Charsets.UTF_8)
    val discovered = linkedMapOf<String, NearbyEndpoint>()
    val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(HUB_DISCOVERY_WAIT_MS)

    DatagramSocket(null).use { socket ->
      socket.reuseAddress = true
      socket.bind(InetSocketAddress(0))
      wifiNetwork.bindSocket(socket)
      socket.broadcast = true
      while (System.nanoTime() < deadline && discovered.isEmpty()) {
        destinations.forEach { address ->
          runCatching {
            socket.send(DatagramPacket(request, request.size, address, HUB_DISCOVERY_PORT))
          }
        }
        val remainingMs = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
        if (remainingMs <= 0) break
        socket.soTimeout = minOf(750L, remainingMs).toInt().coerceAtLeast(1)
        while (true) {
          val packetBytes = ByteArray(HUB_DISCOVERY_PACKET_BYTES)
          val packet = DatagramPacket(packetBytes, packetBytes.size)
          try {
            socket.receive(packet)
          } catch (_: SocketTimeoutException) {
            break
          }
          val candidate = parseUdpDiscoveryResponse(packet, nonce) ?: continue
          discovered[candidate.endpoint.toString()] = candidate
        }
      }
    }
    return discovered.values.toList()
  }

  private fun parseUdpDiscoveryResponse(packet: DatagramPacket, nonce: String): NearbyEndpoint? {
    return runCatching {
      if (packet.length <= 0 || packet.length > HUB_DISCOVERY_PACKET_BYTES) return null
      val body = JSONObject(String(packet.data, packet.offset, packet.length, Charsets.UTF_8))
      if (body.optString("marker") != HUB_DISCOVERY_MARKER) return null
      if (body.optString("nonce") != nonce) return null
      if (!body.optBoolean("syntheticDataOnly", false)) return null
      if (body.optBoolean("realCustomerDataAllowed", true)) return null
      val endpoint = URI(body.optString("endpoint"))
      if (endpoint.scheme != "https" || endpoint.port != HUB_PORT) return null
      if (endpoint.host != packet.address.hostAddress) return null
      val realmId = body.optString("realmId")
      if (!realmId.startsWith("demo-")) return null
      val spkiSha256 = PairedHubProtocol.normalizeSpkiSha256Fingerprint(body.optString("spkiSha256"))
      NearbyEndpoint(endpoint, realmId, spkiSha256)
    }.getOrNull()
  }

  private fun directedBroadcastAddress(address: Inet4Address, prefixLength: Int): InetAddress? {
    if (prefixLength !in 1..30) return null
    val bytes = address.address.copyOf()
    for (bitIndex in prefixLength until 32) {
      val byteIndex = bitIndex / 8
      val bitInByte = 7 - (bitIndex % 8)
      bytes[byteIndex] = (bytes[byteIndex].toInt() or (1 shl bitInByte)).toByte()
    }
    return InetAddress.getByAddress(bytes)
  }

  private fun openWifiBoundConnection(target: URI, wifiNetwork: Network): HttpsURLConnection {
    if (BuildConfig.BC_LOCAL_ONLY) {
      if (!LocalLanPolicy.permitsTarget(target, HUB_PORT)) throw HubException("PRIVATE_IPV4_REQUIRED")
      if (!isReadyWifiNetwork(wifiNetwork)) throw HubException("WIFI_REQUIRED")
      return wifiNetwork.openConnection(target.toURL(), Proxy.NO_PROXY) as? HttpsURLConnection
        ?: throw HubException("HTTPS_REQUIRED")
    }
    return wifiNetwork.openConnection(target.toURL()) as? HttpsURLConnection
      ?: throw HubException("HTTPS_REQUIRED")
  }

  private fun readBounded(inputStream: InputStream?): ByteArray {
    if (inputStream == null) return ByteArray(0)
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    inputStream.use { input ->
      while (true) {
        val read = input.read(buffer)
        if (read == -1) break
        output.write(buffer, 0, read)
        if (output.size() > MAX_RESPONSE_BYTES) {
          throw HubException("RESPONSE_TOO_LARGE")
        }
      }
    }
    return output.toByteArray()
  }

  private fun sslContextFor(certificate: X509Certificate): SSLContext {
    val keyStore = KeyStore.getInstance(KeyStore.getDefaultType())
    keyStore.load(null)
    keyStore.setCertificateEntry("hub", certificate)
    val trustManagerFactory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
    trustManagerFactory.init(keyStore)
    return SSLContext.getInstance("TLS").apply {
      init(null, trustManagerFactory.trustManagers, null)
    }
  }

  private fun sslContextForSpkiPin(spkiSha256: String): SSLContext {
    val expectedSpkiSha256 = PairedHubProtocol.normalizeSpkiSha256Fingerprint(spkiSha256)
    val trustManager = object : X509TrustManager {
      override fun checkClientTrusted(chain: Array<X509Certificate>?, authType: String?) {
        throw java.security.cert.CertificateException("FINGERPRINT_MISMATCH")
      }

      override fun checkServerTrusted(chain: Array<X509Certificate>?, authType: String?) {
        val leaf = chain?.firstOrNull()
          ?: throw java.security.cert.CertificateException("FINGERPRINT_MISMATCH")
        leaf.checkValidity()
        if (PairedHubProtocol.spkiSha256(leaf) != expectedSpkiSha256) {
          throw java.security.cert.CertificateException("FINGERPRINT_MISMATCH")
        }
      }

      override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }
    return SSLContext.getInstance("TLS").apply {
      init(null, arrayOf<TrustManager>(trustManager), null)
    }
  }

  private fun hasSigningKey(): Boolean {
    return try {
      val keyStore = KeyStore.getInstance("AndroidKeyStore")
      keyStore.load(null)
      keyStore.containsAlias(SIGNING_ALIAS) && keyStore.getCertificate(SIGNING_ALIAS) != null
    } catch (_: Exception) {
      false
    }
  }

  private fun hasCompleteIdentityProfile(): Boolean {
    return PairedIdentityPolicy.isComplete(
      endpointPresent = !prefs.getString("endpoint", null).isNullOrBlank(),
      realmIdPresent = !prefs.getString("realmId", null).isNullOrBlank(),
      certificatePresent = !prefs.getString("certDerBase64", null).isNullOrBlank(),
      spkiPinPresent = !prefs.getString("spkiSha256", null).isNullOrBlank(),
      deviceIdPresent = !prefs.getString("deviceId", null).isNullOrBlank(),
      signingKeyPresent = hasSigningKey(),
    )
  }

  private fun hasVerifiedCurrentProfileAuthority(): Boolean {
    val stored = prefs.getString("authorityInstanceId", null)?.takeIf(String::isNotBlank)
    return stored != null && lastVerifiedAuthorityInstanceId == stored
  }

  private fun buildStatusResult(networkConnected: Boolean? = null): JSObject {
    expireCurrentCentralSession()
    val hasProfileMaterial = listOf("endpoint", "realmId", "deviceId", "spkiSha256")
      .any { key -> prefs.contains(key) }
    val unpairConfirmationPending = prefs.getBoolean("unpairConfirmationPending", false)
    val directoryVerificationPending = prefs.getBoolean("lanDirectoryVerificationPending", false)
    val networkCleanupPending = prefs.getBoolean("networkCleanupPending", false)
    val paired = hasCompleteIdentityProfile() && !networkCleanupPending
    val pinnedNetwork = lastPinnedNetwork
    val pinnedNetworkConnected = pinnedNetwork?.takeIf(::isReadyWifiNetwork) != null
    val retainedStoreNetwork = networkCommandContext.get()?.retainedLease?.network
    val connectionPersistsAfterCommand = pinnedNetwork != null && pinnedNetwork != retainedStoreNetwork
    val pinnedAuthorityVerified = hasVerifiedCurrentProfileAuthority()
    val privateConnection = staffPrivateStatus().optBoolean("connected")
    val wifiConnected = paired && !directoryVerificationPending && pinnedAuthorityVerified && (networkConnected
      ?.let { verified -> verified && connectionPersistsAfterCommand }
      ?: pinnedNetworkConnected)
    val connected = privateConnection || wifiConnected
    val storedActorId = if (privateConnection) localAuthorization?.staffId else prefs.getString("actorId", null)?.takeIf { it.isNotBlank() }
    val actorRole = if (privateConnection) localAuthorization?.role else prefs.getString("actorRole", null)?.takeIf { it in setOf("therapist", "director", "hq") }
    val logoutPending = prefs.getBoolean("logoutPending", false)
    val customerHandoffActive = customerHandoff.active()
    val authenticated = !customerHandoffActive && !logoutPending && !unpairConfirmationPending && paired && storedActorId != null && actorRole != null && (privateConnection || hasActiveGrant())
    val activeLocalAuthorization = localAuthorization
    val localAuthenticated = !customerHandoffActive && LocalAuthSessionPolicy.isLocalSessionActive(
      activeAuthorizationPresent = activeLocalAuthorization != null,
      identityProfileComplete = paired && !networkCleanupPending,
      logoutPending = logoutPending,
      unpairConfirmationPending = unpairConfirmationPending,
      deviceRevoked = prefs.getBoolean("localAuthorizationRevoked", false),
    )
    val reauthRequired = paired && !authenticated && !localAuthenticated && !unpairConfirmationPending
    val authMode = when {
      authenticated -> "online"
      localAuthenticated -> "local"
      else -> "none"
    }
    val lastActorId = prefs.getString("lastActorId", storedActorId)
    val localCredentialAvailable = try {
      offlineAuthStore.hasCredential(lastActorId)
    } catch (_: Exception) {
      false
    }
    val recoveryState = runCatching { offlineAuthStore.authorityRecoveryState() }.getOrNull()
    val profileState = when {
      networkCleanupPending -> "network_cleanup_pending"
      unpairConfirmationPending -> "unpair_confirmation_pending"
      paired && connected -> "paired_connected"
      paired -> "paired_disconnected"
      hasProfileMaterial -> "profile_incomplete"
      else -> "unpaired"
    }
    val storeNetworkConfigured = prefs.contains("storeNetworkIv") && prefs.contains("encryptedStoreNetwork")
    val suggestionCleanupPending = prefs.getBoolean("storeNetworkSuggestionCleanupPending", false)
    val cleanupKind = PairedSessionCleanupPolicy.cleanupKind(
      networkCleanupPending = networkCleanupPending,
      policySuggestionCleanupPending = suggestionCleanupPending,
    )
    val connectionPolicyState = StoreNetworkConnectionPolicy.status(
      wifiEnabled = isWifiEnabled(),
      pinnedNetworkConnected = wifiConnected,
      cleanupPending = suggestionCleanupPending,
    ).wireValue
    return JSObject()
      .put("platform", "android")
      .put("customerHandoffActive", customerHandoffActive)
      .put("staffFieldHome", staffFieldHome(customerHandoffActive) {
        customerHandoff.policy.requireCustomerHome(customerSignatureBinding())
      })
      .put("paired", paired)
      .put("authenticated", authenticated)
      .put("reauthRequired", reauthRequired)
      .put("deviceId", prefs.getString("deviceId", null))
      .put("realmId", prefs.getString("realmId", null))
      .put("storeId", prefs.getString("storeId", PairedHubProtocol.DEFAULT_STORE_ID))
      .put("actorId", if (authenticated) storedActorId else null)
      .put("lastActorId", if (customerHandoffActive) null else lastActorId)
      .put("actorRole", if (authenticated) actorRole else null)
      .put("attributionAuthGrantId", if (authenticated) prefs.getString("attributionAuthGrantId", null) else null)
      .put("localAuthenticated", localAuthenticated)
      .put("localActorId", if (localAuthenticated) activeLocalAuthorization?.staffId else null)
      .put("localActorRole", if (localAuthenticated) activeLocalAuthorization?.role else null)
      .put("localAuthorizationId", if (localAuthenticated) activeLocalAuthorization?.id else null)
      .put("centralSessionExpiresAt", if (customerHandoffActive) null else activeLocalAuthorization?.centralSessionExpiresAt?.let { Instant.ofEpochMilli(it).toString() })
      .put("benefitSessionGeneration", prefs.getLong("authGeneration", 0))
      .put("benefitCurrentAuthorityVerified", localAuthenticated && activeLocalAuthorization != null && runCatching {
        offlineAuthStore.currentBenefitAuthorityVerified(activeLocalAuthorization, currentProfile())
      }.getOrDefault(false))
      .put("authMode", authMode)
      .put("lastHubVerifiedAt", prefs.getString("lastHubVerifiedAt", null))
      .put("localCredentialAvailable", !customerHandoffActive && localCredentialAvailable)
      .put("authorityInstanceId", prefs.getString("authorityInstanceId", recoveryState?.optString("authorityInstanceId")))
      .put("authorityRecoveryState", prefs.getString("authorityRecoveryState", if (recoveryState == null) "none" else "review_required"))
      .put("recoveryRegistrationId", prefs.getString("recoveryRegistrationId", recoveryState?.optString("recoveryRegistrationId")))
      .put("recoveryReviewRequired", recoveryState != null)
      .put("legacyCredentialCount", runCatching { offlineAuthStore.legacyCredentialCount() }.getOrDefault(0))
      .put("pairingState", if (paired) "paired" else profileState)
      .put("profileState", profileState)
      .put("connectionState", if (connected) "connected" else "disconnected")
      .put("networkConnected", connected)
      .put("staffPrivateConnected", privateConnection)
      .put("connectionPolicyState", connectionPolicyState)
      .put("storeNetworkConfigured", storeNetworkConfigured)
      .put("profileErrorCode", when (profileState) {
        "profile_incomplete" -> "PROFILE_INCOMPLETE"
        "unpair_confirmation_pending" -> "UNPAIR_CONFIRMATION_PENDING"
        "network_cleanup_pending" -> "STORE_WIFI_SUGGESTION_CLEANUP_FAILED"
        else -> null
      })
      .put("logoutPending", logoutPending)
      .put("unpairConfirmationPending", unpairConfirmationPending)
      .put("networkCleanupPending", networkCleanupPending)
      .put("directoryVerificationPending", directoryVerificationPending)
      .put("policySuggestionCleanupPending", suggestionCleanupPending)
      .put("cleanupKind", cleanupKind?.wireValue)
      .put("storeNetworkAutoJoin", prefs.getBoolean("storeNetworkAutoJoin", false))
      .put("syntheticDataOnly", true)
      .put("realCustomerDataAllowed", false)
  }

  private fun ensureSigningKeyPair(alias: String = SIGNING_ALIAS): KeyPair {
    val keyStore = KeyStore.getInstance("AndroidKeyStore")
    keyStore.load(null)
    if (keyStore.containsAlias(alias)) {
      val privateKey = keyStore.getKey(alias, null) as java.security.PrivateKey
      val publicKey = keyStore.getCertificate(alias).publicKey
      return KeyPair(publicKey, privateKey)
    }
    val generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
    val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
      .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
      .setDigests(KeyProperties.DIGEST_SHA256)
      .setUserAuthenticationRequired(false)
      .build()
    generator.initialize(spec)
    return generator.generateKeyPair()
  }

  private fun existingSigningKeyPairForRecovery(): KeyPair {
    return try {
      val keyStore = KeyStore.getInstance("AndroidKeyStore")
      keyStore.load(null)
      if (!keyStore.containsAlias(SIGNING_ALIAS)) throw HubException("RECOVERY_PROFILE_INVALID")
      val privateKey = keyStore.getKey(SIGNING_ALIAS, null) as? java.security.PrivateKey
        ?: throw HubException("RECOVERY_PROFILE_INVALID")
      val publicKey = keyStore.getCertificate(SIGNING_ALIAS)?.publicKey
        ?: throw HubException("RECOVERY_PROFILE_INVALID")
      KeyPair(publicKey, privateKey)
    } catch (error: HubException) {
      throw error
    } catch (_: Exception) {
      throw HubException("RECOVERY_PROFILE_INVALID")
    }
  }

  private fun signBase64Url(canonicalRequest: String): String {
    val keyStore = KeyStore.getInstance("AndroidKeyStore")
    keyStore.load(null)
    val privateKey = keyStore.getKey(SIGNING_ALIAS, null) as java.security.PrivateKey
    return signBase64Url(canonicalRequest, privateKey)
  }

  private fun signBase64Url(canonicalRequest: String, privateKey: java.security.PrivateKey): String {
    val signature = Signature.getInstance("SHA256withECDSA")
    signature.initSign(privateKey)
    signature.update(canonicalRequest.toByteArray(Charsets.UTF_8))
    return PairedHubProtocol.base64Url(signature.sign())
  }

  private fun encryptAndStoreGrant(grant: JSONObject) {
    val key = ensureGrantKey()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key)
    val ciphertext = cipher.doFinal(grant.toString().toByteArray(Charsets.UTF_8))
    val saved = prefs.edit()
      .putString("grantIv", PairedHubProtocol.base64Url(cipher.iv))
      .putString("encryptedGrant", PairedHubProtocol.base64Url(ciphertext))
      .commit()
    if (!saved) throw HubException("DEVICE_SECURITY_FAILED")
  }

  private fun clearAuthenticationState(preserveLastActor: Boolean) {
    shopPresence.endEmergency("authentication_cleared")
    val currentActorId = prefs.getString("actorId", null)?.takeIf { it.isNotBlank() }
    val editor = prefs.edit()
    if (preserveLastActor && currentActorId != null) {
      editor.putString("lastActorId", currentActorId)
    }
    val saved = editor
      .remove("actorId")
      .remove("actorRole")
      .remove("attributionAuthGrantId")
      .remove("centralSessionActive")
      .remove("pcCurrentSessionRevision")
      .remove("grantExpiresAt")
      .remove("grantIv")
      .remove("encryptedGrant")
      .commit()
    if (!saved) throw HubException("DEVICE_SECURITY_FAILED")
    val keyStore = KeyStore.getInstance("AndroidKeyStore")
    keyStore.load(null)
    if (keyStore.containsAlias(GRANT_ALIAS)) keyStore.deleteEntry(GRANT_ALIAS)
  }

  private fun encryptAndStoreNetwork(storeNetwork: PairedHubProtocol.StoreNetwork) {
    val key = ensureStoreNetworkKey()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key)
    val plaintext = JSONObject()
      .put("ssid", storeNetwork.ssid)
      .put("passphrase", storeNetwork.passphrase)
      .toString()
      .toByteArray(Charsets.UTF_8)
    val ciphertext = cipher.doFinal(plaintext)
    val saved = prefs.edit()
      .putString("storeNetworkIv", PairedHubProtocol.base64Url(cipher.iv))
      .putString("encryptedStoreNetwork", PairedHubProtocol.base64Url(ciphertext))
      .putInt("storeNetworkConnectionPolicyVersion", StoreNetworkConnectionPolicy.VERSION)
      .putBoolean("storeNetworkAutoJoin", false)
      .remove("storeNetworkSuggestionCleanupPending")
      .commit()
    if (!saved) throw HubException("DEVICE_SECURITY_FAILED")
  }

  private fun decryptStoredNetworkOrNull(): PairedHubProtocol.StoreNetwork? {
    if (!prefs.contains("storeNetworkIv") || !prefs.contains("encryptedStoreNetwork")) return null
    return try {
      val iv = PairedHubProtocol.base64UrlDecode(requirePref("storeNetworkIv"))
      val encrypted = PairedHubProtocol.base64UrlDecode(requirePref("encryptedStoreNetwork"))
      val keyStore = KeyStore.getInstance("AndroidKeyStore")
      keyStore.load(null)
      val key = keyStore.getKey(STORE_NETWORK_ALIAS, null) as SecretKey
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
      val json = JSONObject(String(cipher.doFinal(encrypted), Charsets.UTF_8))
      val ssid = json.getString("ssid")
      val passphrase = json.getString("passphrase")
      require(ssid.isNotBlank() && ssid.toByteArray(Charsets.UTF_8).size <= 32)
      require(passphrase.length in 8..63 && passphrase.all { it.code in 0x20..0x7e })
      PairedHubProtocol.StoreNetwork(ssid, passphrase)
    } catch (_: Exception) {
      throw HubException("DEVICE_SECURITY_FAILED")
    }
  }

  private fun decryptGrant(): JSONObject {
    if (BuildConfig.BC_LOCAL_ONLY) {
      val author = localAuthorization
      if (!LocalLanPolicy.matchesPinSession(author?.staffId, author?.id,
          prefs.getString("actorId", null), prefs.getString("attributionAuthGrantId", null),
          author?.centralSessionExpiresAt != null || prefs.getBoolean("centralSessionActive", false),
          prefs.getBoolean("localAuthorizationRevoked", false))) throw HubException("AUTH_REQUIRED")
    }
    val iv = PairedHubProtocol.base64UrlDecode(requirePref("grantIv"))
    val encrypted = PairedHubProtocol.base64UrlDecode(requirePref("encryptedGrant"))
    val keyStore = KeyStore.getInstance("AndroidKeyStore")
    keyStore.load(null)
    val key = keyStore.getKey(GRANT_ALIAS, null) as SecretKey
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
    return JSONObject(String(cipher.doFinal(encrypted), Charsets.UTF_8))
  }

  private fun activeRequestGrant(): JSONObject {
    ensureAuthenticationEntryAllowed()
    if (shouldUseStaffPrivate()) return obtainStaffPrivateSession().grant
    if (prefs.getBoolean("centralSessionActive", false) && localAuthorization == null) throw HubException("HQ_AUTH_LOGIN_REQUIRED")
    flushPendingCentralLogouts()
    val cached = runCatching { decryptGrant() }.getOrNull()
    if (cached != null && !PairedHubProtocol.isGrantExpired(cached.optString("expiresAt"))
      && !offlineAuthStore.hasPendingAccountAuthorizations(currentProfile())) {
      return cached
    }
    val (authorization, generation) = synchronized(authStateLock) {
      ensureAuthenticationEntryAllowed()
      val activeAuthorization = localAuthorization ?: throw HubException("AUTH_GRANT_EXPIRED")
      activeAuthorization to prefs.getLong("authGeneration", 0)
    }
    val profile = currentProfile()
    val requestGrant = try {
      val response = signedPost(
        currentOffer(),
        PairedHubProtocol.LOCAL_RESUME_PATH,
        offlineAuthStore.decorateLocalResumeBody(
          PairedHubProtocol.buildLocalResumeBody(profile, authorization),
        ),
      )
      PairedHubProtocol.validateLocalResumeResponse(response, profile, authorization).also {
        synchronized(authStateLock) { offlineAuthStore.recordEmergencyAdoptions(response); offlineAuthStore.recordAccountAdoptions(response) }
      }
    } catch (error: Exception) {
      val code = classifyNativeError(error, "LOCAL_RESUME_FAILED")
      if (code in setOf(
          "INVALID_OFFLINE_AUTHORIZATION", "ROLE_NOT_ALLOWED", "SESSION_EXPIRED",
          "EMERGENCY_PROOF_REVIEW_REQUIRED", "EMERGENCY_PROOF_INVALID",
        )) {
        synchronized(authStateLock) {
          if (LocalAuthSessionPolicy.isCurrent(
              generation,
              prefs.getLong("authGeneration", 0),
              authorization.id,
              localAuthorization?.id,
            )) {
            if (authorization.centralSessionExpiresAt != null) offlineAuthStore.clearCentralSession()
            else offlineAuthStore.removeAuthorization(authorization.staffId)
            localAuthorization = null
            clearAuthenticationState(preserveLastActor = true)
          }
        }
      }
      throw error
    }
    return synchronized(authStateLock) {
      requireAuthenticationAttemptCurrent(generation)
      if (!LocalAuthSessionPolicy.isCurrent(
          generation,
          prefs.getLong("authGeneration", 0),
          authorization.id,
          localAuthorization?.id,
        )) throw HubException("AUTH_SESSION_SUPERSEDED")
      val grant = JSONObject()
        .put("authGrantId", requestGrant.authGrantId)
        .put("expiresAt", requestGrant.expiresAt)
        .put("authenticatedAt", Instant.now().toString())
      encryptAndStoreGrant(grant)
      val verifiedAt = Instant.now().toString()
      val saved = prefs.edit()
        .putString("actorId", authorization.staffId)
        .putString("actorRole", authorization.role)
        .putString("attributionAuthGrantId", authorization.id)
        .putString("grantExpiresAt", requestGrant.expiresAt)
        .putString("lastHubVerifiedAt", verifiedAt)
        .commit()
      if (!saved) throw HubException("DEVICE_SECURITY_FAILED")
      grant
    }
  }

  private fun hasActiveGrant(): Boolean {
    if (prefs.getBoolean("centralSessionActive", false) && localAuthorization == null) return false
    return try {
      !PairedHubProtocol.isGrantExpired(decryptGrant().optString("expiresAt"))
    } catch (_: Exception) {
      false
    }
  }

  private fun ensureGrantKey(): SecretKey {
    val keyStore = KeyStore.getInstance("AndroidKeyStore")
    keyStore.load(null)
    if (keyStore.containsAlias(GRANT_ALIAS)) {
      return keyStore.getKey(GRANT_ALIAS, null) as SecretKey
    }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(
      KeyGenParameterSpec.Builder(GRANT_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setRandomizedEncryptionRequired(true)
        .build()
    )
    return generator.generateKey()
  }

  private fun ensureStoreNetworkKey(): SecretKey {
    val keyStore = KeyStore.getInstance("AndroidKeyStore")
    keyStore.load(null)
    if (keyStore.containsAlias(STORE_NETWORK_ALIAS)) {
      return keyStore.getKey(STORE_NETWORK_ALIAS, null) as SecretKey
    }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(
      KeyGenParameterSpec.Builder(
        STORE_NETWORK_ALIAS,
        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setRandomizedEncryptionRequired(true)
        .build()
    )
    return generator.generateKey()
  }

  private fun clearProfile() {
    customerHandoff.policy.requireStaffEntry()
    invalidateLanApprovalAttemptLocally()
    stopVoiceCapture("unpaired")
    runCatching { generalQueue?.pauseForAuthBoundary("UNPAIRED") }
    val suggestionMayExist = prefs.getBoolean("storeNetworkAutoJoin", false)
      || prefs.contains("storeNetworkIv")
      || prefs.contains("encryptedStoreNetwork")
      || prefs.getBoolean("storeNetworkSuggestionCleanupPending", false)
      || prefs.getBoolean("networkCleanupPending", false)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && suggestionMayExist) {
      if (!prefs.edit().putBoolean("networkCleanupPending", true).commit()) {
        throw HubException("DEVICE_SECURITY_FAILED")
      }
      clearAllStoreNetworkSuggestions("STORE_WIFI_SUGGESTION_CLEANUP_FAILED")
    }
    storeNetworkLease?.let { lease ->
      val connectivityManager = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
      runCatching { connectivityManager.unregisterNetworkCallback(lease.callback) }
    }
    storeNetworkLease = null
    lastPinnedNetwork = null
    lastVerifiedAuthorityInstanceId = null
    localAuthorization = null
    val saved = prefs.edit().clear().commit()
    if (!saved) throw HubException("DEVICE_SECURITY_FAILED")
    val keyStore = KeyStore.getInstance("AndroidKeyStore")
    keyStore.load(null)
    keyStore.deleteEntry(SIGNING_ALIAS)
    keyStore.deleteEntry(GRANT_ALIAS)
    keyStore.deleteEntry(STORE_NETWORK_ALIAS)
    offlineAuthStore.clearAll()
  }

  private fun retryNetworkCleanupIfPending(force: Boolean = false) {
    if (!force && !prefs.getBoolean("networkCleanupPending", false)) return
    try {
      clearProfile()
    } catch (error: Exception) {
      if ((error as? HubException)?.codeName != "STORE_WIFI_SUGGESTION_CLEANUP_FAILED") {
        throw error
      }
      // The encrypted network material and cleanup tombstone remain for the next retry.
    }
  }

  private fun requireNetworkCleanupComplete() {
    retryNetworkCleanupIfPending()
    if (prefs.getBoolean("networkCleanupPending", false)) {
      throw HubException("STORE_WIFI_SUGGESTION_CLEANUP_FAILED")
    }
  }

  private data class PendingStoreNetworkPairing(
    val bootstrap: PairedHubProtocol.ScannedPairingBootstrap,
    val reconnect: Boolean,
    val confirmIdentityRecovery: Boolean = false,
  )

  private data class StoreNetworkLease(
    val storeNetwork: PairedHubProtocol.StoreNetwork,
    val network: Network,
    val callback: ConnectivityManager.NetworkCallback,
    var references: Int = 0,
  )

  private data class NetworkCommandContext(
    val allowStoreNetworkSwitch: Boolean,
    var retainedLease: StoreNetworkLease? = null,
  )

  private class HubException(val codeName: String, val httpStatus: Int? = null) : Exception(codeName)

  private enum class HubTrust {
    StoredCertificate,
    SpkiPin,
  }

  private data class HubPostResult(
    val body: JSONObject,
    val leafCertDerBase64: String?,
  )

  private data class DiscoveredHub(
    val endpoint: URI,
    val certDerBase64: String,
    val authorityInstanceId: String,
  )

  private data class NearbyEndpoint(
    val endpoint: URI,
    val realmId: String,
    val spkiSha256: String,
  )

  private data class LanApprovalCandidate(
    val id: String,
    val label: String,
    val network: Network,
    val endpoint: URI,
    val realmId: String,
    val spkiSha256: String,
    val certDerBase64: String,
    val authorityInstanceId: String,
  ) {
    fun offer(): PairedHubProtocol.PairingOffer = PairedHubProtocol.PairingOffer(
      raw = "",
      pairingVersion = 2,
      version = PairedHubProtocol.CONTRACT_VERSION,
      endpoint = endpoint,
      realmId = realmId,
      certDerBase64 = certDerBase64,
      spkiSha256 = spkiSha256,
      codeId = "",
      expiresAt = "",
      syntheticDataOnly = true,
    )
  }

  private data class LanApprovalAttempt(
    val candidate: LanApprovalCandidate,
    val info: LanApprovalProtocol.ServerInfo,
    val context: JSONObject,
    val deviceId: String,
    val keyPair: KeyPair,
    val recovery: Boolean,
    val identityRecovery: Boolean,
    val generation: Long,
    val approvalEpoch: Long,
    val profileFence: String?,
    val clientNonce: String,
    val clientCommit: String,
    val transcriptHash: String,
    val sas: String,
    val pairingBootstrap: String?,
    val profileCommitted: AtomicBoolean,
  ) {
    val sessionId: String get() = info.base.getString("sessionId")
  }
}

private fun publicKeyPem(keyPair: KeyPair): String {
  val body = Base64.getMimeEncoder(64, "\n".toByteArray())
    .encodeToString(keyPair.public.encoded)
  return "-----BEGIN PUBLIC KEY-----\n$body\n-----END PUBLIC KEY-----"
}
