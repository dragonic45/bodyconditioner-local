package kr.co.bodyconditioner.charting.demo

import android.app.Activity
import android.graphics.Color
import android.os.Build
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject

/** Opaque native cover until the web UI acknowledges a safe rendered state.
 * Never reloads/remounts the editor, so drafts and scroll positions survive. */
internal class ShopPrivacyScreenBridge(private val activity: Activity) {
  private val guard = ShopPresenceGuard.get(activity)
  private val customerHandoff = CustomerSignatureHandoffStore.get(activity)
  private var web: WebView? = null
  private var cover: LinearLayout? = null
  private var retry: Button? = null
  private var priorAccessibility: Int? = null
  private var resumed = false
  private var frame = 0L
  private var callbackId = 0L
  private var setupRevision: Long? = null
  private var awaitingPaint = false
  private var retryScheduled = false
  private var nextRetry = 0L
  private val offerRetry = Runnable {
    if (resumed && cover?.visibility == View.VISIBLE) {
      retry?.visibility = View.VISIBLE
      recheck()
    }
  }
  private var publishedHandoff: Boolean? = null
  private val listener: () -> Unit = { activity.runOnUiThread { publish() } }
  private val handoffListener: () -> Unit = { activity.runOnUiThread { protect(); publish() } }
  init { guard.listen(listener); customerHandoff.listen(handoffListener) }
  fun attach(view: WebView) {
    if (web === view) return
    resetRetry()
    val parent = activity.findViewById<ViewGroup>(android.R.id.content)
    cover?.let { parent.removeView(it) }
    priorAccessibility = null
    web = view
    cover = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(Color.WHITE)
      isClickable = true; isFocusable = true
      addView(TextView(activity).apply {
        text = "고객정보 보호 상태를 확인하고 있습니다."
        gravity = Gravity.CENTER
        setTextColor(Color.rgb(19, 49, 77))
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
      })
      retry = Button(activity).apply {
        text = "보호 상태 다시 확인"
        visibility = View.GONE
        setOnClickListener { requestRetry() }
      }.also { addView(it) }
    }.also { parent.addView(it, FrameLayout.LayoutParams(-1, -1)) }
    if (Build.VERSION.SDK_INT >= 33) activity.setRecentsScreenshotEnabled(false)
    protect(); publish()
  }
  private fun protect() {
    frame++
    setupRevision = null
    awaitingPaint = false
    activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    web?.let {
      if (priorAccessibility == null) priorAccessibility = it.importantForAccessibility
      it.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    }
    cover?.visibility = View.VISIBLE
    cover?.bringToFront()
    // Once per continuous cover. Repeated guard notifications do not restart the wait.
    if (resumed && !retryScheduled) retryScheduled = cover?.postDelayed(offerRetry, 5000L) == true
  }
  private fun resetRetry() {
    cover?.removeCallbacks(offerRetry)
    retry?.visibility = View.GONE
    retryScheduled = false
    nextRetry = 0L
  }
  private fun reveal() {
    frame++
    setupRevision = null
    awaitingPaint = false
    resetRetry()
    cover?.visibility = View.GONE
    priorAccessibility?.let { web?.importantForAccessibility = it }
    priorAccessibility = null
  }
  fun focusRegained() = requestRetry()
  private fun requestRetry() {
    if (!resumed || retry?.isShown != true || cover?.visibility != View.VISIBLE) return
    val now = SystemClock.uptimeMillis()
    if (now < nextRetry) return
    nextRetry = now + 1500L
    recheck()
  }
  private fun recheck() {
    val view = web ?: return
    if (!view.isAttachedToWindow) return
    view.requestLayout()
    view.postInvalidateOnAnimation()
    // No grant, data or persistent logging. Only the normal paint callbacks
    // below can remove the cover, including the separate handoff callback.
    val stage = if (awaitingPaint) "paint" else "ui"
    val active = customerHandoff.active()
    view.evaluateJavascript("window.dispatchEvent(new CustomEvent('bodyconditioner:shop-presence', {detail:{recheck:true,stage:'$stage',customerHandoff:$active}}));", null)
  }
  private fun publish() {
    if (!resumed) return
    val active = customerHandoff.active()
    if (publishedHandoff != active) {
      publishedHandoff = active
      web?.evaluateJavascript("window.dispatchEvent(new CustomEvent('bodyconditioner:customer-handoff', {detail:{active:$active}}));", null)
    }
    if (active) return
    val state = guard.status()
    if (state.optBoolean("protected", true)) protect()
    web?.evaluateJavascript("""
      (() => { const s = $state;
        if (s.protected) document.documentElement.dataset.shopProtected = 'true';
        window.dispatchEvent(new CustomEvent('bodyconditioner:shop-presence', {detail:s}));
      })();
    """.trimIndent(), null)
  }
  fun resume() { resumed = true; publishedHandoff = null; protect(); publish() }
  fun staffFieldClosed() {
    web?.evaluateJavascript("window.dispatchEvent(new CustomEvent('bodyconditioner:staff-field-closed'));", null)
  }
  fun pause() { resumed = false; resetRetry(); protect() }
  fun ready(revision: Long, state: JSONObject) = activity.runOnUiThread {
    if (customerHandoff.active()) return@runOnUiThread
    if (!resumed || revision != guard.status().optLong("revision") || revision != state.optLong("revision")) { publish(); return@runOnUiThread }
    val view = web ?: return@runOnUiThread
    // A repeated acknowledgement for the same unpaired setup screen must
    // not starve a slow compositor. Any other screen or protection invalidates it.
    val setup = state.opt("paired") == false && state.optBoolean("protected", true) && state.optString("mode") == "protected"
    if (!setup || setupRevision != revision) frame++
    setupRevision = if (setup) revision else null
    val epoch = frame
    val request = ++callbackId
    awaitingPaint = true
    view.postVisualStateCallback(request, object : WebView.VisualStateCallback() {
      override fun onComplete(requestId: Long) {
        if (requestId != request || web !== view || !resumed || customerHandoff.active() ||
          frame != epoch || guard.status().optLong("revision") != revision) return
        // The normal UI or the minimal protected calendar has now been painted.
        reveal()
        if (!BuildConfig.BC_LOCAL_ONLY && !state.optBoolean("protected", true) &&
          (activity as? MainActivity)?.staffFieldGate?.occupied() != true &&
          (activity as? MainActivity)?.memberWorkspace?.occupied() != true) activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
      }
    })
  }
  fun customerReady() = activity.runOnUiThread {
    if (!resumed || !customerHandoff.active()) return@runOnUiThread
    val view = web ?: return@runOnUiThread
    setupRevision = null
    val epoch = ++frame
    val request = ++callbackId
    awaitingPaint = true
    view.postVisualStateCallback(request, object : WebView.VisualStateCallback() {
      override fun onComplete(requestId: Long) {
        if (requestId != request || web !== view || !resumed || !customerHandoff.active() || frame != epoch) return
        reveal()
        activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      }
    })
  }
  fun dispose() {
    resumed = false
    frame++
    resetRetry()
    guard.unlisten(listener); customerHandoff.unlisten(handoffListener)
    web = null; cover = null; retry = null
  }
}
