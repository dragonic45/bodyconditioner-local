package kr.co.bodyconditioner.charting.demo

import android.content.Context
import android.net.Network
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import java.io.Closeable
import java.net.Inet4Address
import java.util.concurrent.Executor
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

// Per-read socket timeouts alone do not bound a slow sequence of TLS reads.
// Only deadline-bound, side-effect-free approval probes use a separate thread.
internal fun <T> approvalProbe(deadline: Long?, probe: () -> T?): T? {
  if (deadline == null) return probe()
  if (System.nanoTime() >= deadline) return null
  val task = FutureTask<T?> { probe() }
  Thread(task, "bc-approval-health").apply { isDaemon = true; start() }
  return try {
    task.get(deadline - System.nanoTime(), TimeUnit.NANOSECONDS)
      ?.takeIf { System.nanoTime() < deadline }
  } catch (_: java.util.concurrent.TimeoutException) {
    null
  } catch (error: java.util.concurrent.ExecutionException) {
    throw error.cause ?: error
  } finally {
    task.cancel(true)
  }
}

/** Optional Wi-Fi hints only. No service record is a pairing offer or an identity. */
internal interface LocalApprovalNsd : Closeable {
  fun hosts(): List<String>

  companion object {
    fun start(context: Context, network: Network, deadline: Long): LocalApprovalNsd? {
      if (Build.VERSION.SDK_INT < 34 || System.nanoTime() >= deadline) return null
      return try {
        val manager = context.getSystemService(NsdManager::class.java) ?: return null
        ApprovalBrowser(manager, network, context.mainExecutor, deadline).start()
      } catch (_: RuntimeException) {
        // Permission denial and unavailable NSD must not disable UDP discovery.
        null
      }
    }
  }
}

private const val TYPE = "_bc-pair._udp."
private const val MAX_HINTS = 3
private val instance = Regex("bc-[0-9a-f]{16}")

// Keep API 34 callback types out of the plugin and the pre-34 code path.
@android.annotation.TargetApi(34)
private class ApprovalBrowser(
  private val manager: NsdManager,
  private val network: Network,
  private val executor: Executor,
  private val deadline: Long,
) : LocalApprovalNsd, NsdManager.DiscoveryListener {
  private var closed = false
  private val services = mutableMapOf<String, Service>()
  private val seen = mutableSetOf<String>()

  private fun live() = !closed && System.nanoTime() < deadline

  private fun matches(info: NsdServiceInfo): Boolean {
    val type = info.serviceType?.removePrefix(".")?.removeSuffix(".")?.removeSuffix(".local")
    return type == "_bc-pair._udp" && info.network == network && instance.matches(info.serviceName.orEmpty())
  }

  @Synchronized fun start(): LocalApprovalNsd? {
    try {
      manager.discoverServices(TYPE, NsdManager.PROTOCOL_DNS_SD, network, executor, this)
    } catch (_: RuntimeException) {
      close()
      return null
    }
    return this
  }

  @Synchronized override fun hosts(): List<String> =
    if (!live()) emptyList() else services.values.flatMap { it.addresses }.distinct().take(MAX_HINTS)

  @Synchronized override fun onServiceFound(info: NsdServiceInfo) {
    if (!live() || !matches(info)) return
    val name = info.serviceName
    if (name in services || (name !in seen && seen.size >= MAX_HINTS)) return
    seen.add(name)
    val callback = Service(name)
    services[name] = callback
    try {
      manager.registerServiceInfoCallback(info, executor, callback)
    } catch (_: RuntimeException) {
      remove(name, callback, true)
    }
  }

  @Synchronized override fun onServiceLost(info: NsdServiceInfo) {
    if (matches(info)) services[info.serviceName]?.let { remove(info.serviceName, it, true) }
  }

  @Synchronized private fun remove(name: String, service: Service, unregister: Boolean) {
    if (services[name] !== service) return
    services.remove(name)
    if (unregister) runCatching { manager.unregisterServiceInfoCallback(service) }
  }

  private inner class Service(val name: String) : NsdManager.ServiceInfoCallback {
    var addresses: List<String> = emptyList()
    override fun onServiceUpdated(info: NsdServiceInfo) {
      synchronized(this@ApprovalBrowser) {
        if (!live() || services[name] !== this) return
        addresses = if (matches(info) && info.serviceName == name && info.port == 43183) {
          info.hostAddresses.asSequence().filterIsInstance<Inet4Address>()
            .mapNotNull { it.hostAddress }.filter(LocalLanPolicy::permitsHost).distinct().take(MAX_HINTS).toList()
        } else emptyList()
      }
    }
    override fun onServiceLost() = remove(name, this, true)
    override fun onServiceInfoCallbackRegistrationFailed(errorCode: Int) = remove(name, this, false)
    override fun onServiceInfoCallbackUnregistered() = remove(name, this, false)
  }

  override fun onDiscoveryStarted(serviceType: String) = Unit
  override fun onDiscoveryStopped(serviceType: String) = finish(false)
  override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) = finish(false)
  override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) = finish(false)
  override fun close() = finish(true)

  @Synchronized private fun finish(stop: Boolean) {
    if (closed) return
    closed = true
    services.values.toList().forEach { remove(it.name, it, true) }
    if (stop) runCatching { manager.stopServiceDiscovery(this) }
  }
}
