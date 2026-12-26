package kr.co.bodyconditioner.charting.demo

import android.net.Network
import java.io.Closeable
import java.io.DataInputStream
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ServerSocket
import java.net.Socket
import java.net.URI
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject

internal data class StaffHttpsRelayRoute(val url: String, val route: String, val key: String) {
  override fun toString(): String = "StaffHttpsRelayRoute(redacted)"

  companion object {
    private val routePattern = Regex("[a-f0-9]{32}")
    private val keyPattern = Regex("[a-f0-9]{64}")
    private val dnsLabel = Regex("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")

    fun parse(input: JSONObject): StaffHttpsRelayRoute? {
      if (input.length() != 3) return null
      val url = input.opt("url") as? String ?: return null
      val route = input.opt("route") as? String ?: return null
      val key = input.opt("key") as? String ?: return null
      return StaffHttpsRelayRoute(url, route, key).takeIf(::valid)
    }

    internal fun valid(value: StaffHttpsRelayRoute): Boolean {
      if (value.url.length > 280 || !routePattern.matches(value.route) || !keyPattern.matches(value.key)) return false
      val uri = runCatching { URI(value.url) }.getOrNull() ?: return false
      val host = uri.host ?: return false
      // The caller supplies the exact origin from the authorized registration.
      return uri.scheme == "wss" && uri.rawAuthority == host && uri.rawPath == "/charting-relay/v1" &&
        uri.rawQuery == null && uri.rawFragment == null && host.length <= 253 &&
        '.' in host && host.last() in 'a'..'z' && host.split('.').all(dnsLabel::matches)
    }
  }
}

internal class StaffHttpsRelayTunnel private constructor(
  private val route: StaffHttpsRelayRoute,
  private val client: OkHttpClient,
  private val listener: ServerSocket,
) : Closeable {
  val port: Int = listener.localPort

  private val closed = AtomicBoolean()
  private val handles = Any()
  private val received = ArrayBlockingQueue<ByteString>(MAX_BUFFERED_FRAMES)
  private val ready = CountDownLatch(1)
  @Volatile private var relayReady = false
  @Volatile private var relayEnded = false
  @Volatile private var local: Socket? = null
  private var remote: WebSocket? = null
  private val upload = Thread(::acceptAndSend, "staff-relay-upload").apply { isDaemon = true }
  private val download = Thread(::writeToLocal, "staff-relay-download").apply { isDaemon = true }

  private val callbacks = object : WebSocketListener() {
    override fun onOpen(webSocket: WebSocket, response: Response) {
      if (closed.get() || !webSocket.send(
          """{"v":1,"role":"phone","route":"${route.route}","key":"${route.key}"}""",
        )) close()
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
      if (text != "ready" || relayReady) { close(); return }
      relayReady = true
      ready.countDown()
    }

    override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
      if (!relayReady || relayEnded || bytes.size !in 1..MAX_FRAME_BYTES) { close(); return }
      if (closed.get()) return
      val queued = try {
        received.offer(bytes, TIMEOUT_MS, TimeUnit.MILLISECONDS)
      } catch (_: InterruptedException) {
        false
      }
      if (!queued) close()
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
      if (!relayReady) { close(); return }
      // The PC closes the inner HTTP connection after the reply. Drain the
      // already-received TLS bytes before ending the local stream.
      relayEnded = true
      webSocket.close(1000, null)
    }

    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
      if (!relayEnded) close()
    }
  }

  private fun acceptAndSend() {
    var draining = false
    try {
      val socket = listener.accept()
      synchronized(handles) {
        if (closed.get()) { socket.close(); return }
        local = socket
      }
      listener.close()
      socket.soTimeout = TIMEOUT_MS.toInt()
      val input = DataInputStream(socket.getInputStream())
      // Only open the relay for an inner TLS client handshake. Keep these
      // bytes verbatim and forward them with the rest of the stream.
      val first = ByteArray(6)
      input.readFully(first)
      val size = (first[3].toInt() and 255) * 256 + (first[4].toInt() and 255)
      if (first[0].toInt() != 22 || first[1].toInt() != 3 ||
        first[2].toInt() !in 1..3 || size !in 1..16_384 || first[5].toInt() != 1) return

      val request = Request.Builder().url(route.url).build()
      val webSocket = synchronized(handles) {
        if (closed.get()) return
        client.newWebSocket(request, callbacks).also { remote = it }
      }
      if (!ready.await(TIMEOUT_MS, TimeUnit.MILLISECONDS) || !relayReady || closed.get()) return
      download.start()
      draining = true
      socket.soTimeout = IDLE_TIMEOUT_MS
      if (!send(webSocket, first.toByteString())) return
      val data = ByteArray(MAX_FRAME_BYTES)
      while (!closed.get() && !relayEnded) {
        val count = input.read(data)
        if (count < 0 || !send(webSocket, data.toByteString(0, count))) break
      }
    } catch (_: Exception) {
      // The inner connection observes EOF or failure. Relay details stay private.
    } finally {
      if (!draining || !relayEnded) close()
    }
  }

  private fun send(webSocket: WebSocket, bytes: ByteString): Boolean {
    val timeoutNanos = TimeUnit.MILLISECONDS.toNanos(TIMEOUT_MS)
    val start = System.nanoTime()
    while (!closed.get() && !relayEnded && webSocket.queueSize() > MAX_BUFFERED_BYTES - bytes.size) {
      if (System.nanoTime() - start >= timeoutNanos) return false
      Thread.sleep(10)
    }
    return !closed.get() && !relayEnded && webSocket.send(bytes)
  }

  private fun writeToLocal() {
    try {
      val output = local?.getOutputStream() ?: return
      while (!closed.get()) {
        val bytes = received.poll(100, TimeUnit.MILLISECONDS)
        if (bytes != null) bytes.write(output)
        else if (relayEnded && received.isEmpty()) break
      }
    } catch (_: Exception) {
      // Closing the local connection also ends the relay.
    } finally {
      close()
    }
  }

  override fun close() {
    if (!closed.compareAndSet(false, true)) return
    ready.countDown()
    runCatching { listener.close() }
    synchronized(handles) {
      runCatching { local?.close() }
      remote?.cancel()
    }
    received.clear()
    if (Thread.currentThread() != upload) upload.interrupt()
    if (Thread.currentThread() != download) download.interrupt()
    client.dispatcher.cancelAll()
    client.connectionPool.evictAll()
    client.dispatcher.executorService.shutdown()
  }

  companion object {
    private const val MAX_FRAME_BYTES = 64 * 1024
    private const val MAX_BUFFERED_FRAMES = 8
    private const val MAX_BUFFERED_BYTES = MAX_FRAME_BYTES.toLong() * MAX_BUFFERED_FRAMES
    private const val TIMEOUT_MS = 8_000L
    private const val IDLE_TIMEOUT_MS = 30_000

    fun open(route: StaffHttpsRelayRoute, network: Network): StaffHttpsRelayTunnel {
      if (!StaffHttpsRelayRoute.valid(route)) throw IOException("STAFF_HTTPS_RELAY_UNAVAILABLE")
      val listener = ServerSocket()
      try {
        listener.bind(InetSocketAddress(InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1)), 0), 1)
        listener.soTimeout = TIMEOUT_MS.toInt()
        val client = OkHttpClient.Builder()
          .socketFactory(network.socketFactory)
          .dns(object : Dns {
            override fun lookup(hostname: String): List<InetAddress> = network.getAllByName(hostname).toList()
          })
          .proxy(Proxy.NO_PROXY)
          .followRedirects(false)
          .followSslRedirects(false)
          .retryOnConnectionFailure(false)
          .connectTimeout(TIMEOUT_MS, TimeUnit.MILLISECONDS)
          .readTimeout(TIMEOUT_MS, TimeUnit.MILLISECONDS)
          .writeTimeout(TIMEOUT_MS, TimeUnit.MILLISECONDS)
          .pingInterval(TIMEOUT_MS, TimeUnit.MILLISECONDS)
          .build()
        return StaffHttpsRelayTunnel(route, client, listener).also { it.upload.start() }
      } catch (_: Exception) {
        runCatching { listener.close() }
        throw IOException("STAFF_HTTPS_RELAY_UNAVAILABLE")
      }
    }
  }
}
