package kr.co.bodyconditioner.charting.demo

import android.os.Bundle
import android.content.Intent
import android.content.res.Configuration
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.activity.OnBackPressedCallback
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.doOnAttach

class MainActivity : TauriActivity() {
  internal val staffFieldGate = StaffFieldGate()
  internal val memberWorkspace = MemberWorkspaceGate {
    StaffFieldClock(System.currentTimeMillis(),android.os.SystemClock.elapsedRealtime(),
      android.provider.Settings.Global.getInt(contentResolver,android.provider.Settings.Global.BOOT_COUNT,-1))
  }
  @Volatile internal var fieldForeground = false
    private set
  private val frameResumer = WebViewFrameResumer()
  private val privacyScreen by lazy { ShopPrivacyScreenBridge(this) }
  private val customerHandoff by lazy { CustomerSignatureHandoffStore.get(this) }
  private val customerBack = object : OnBackPressedCallback(false) {
    override fun handleOnBackPressed() { /* The authenticated store PC ends customer handoff. */ }
  }
  private val customerHandoffListener: () -> Unit = { runOnUiThread { customerBack.isEnabled = customerHandoff.active() } }

  override fun onCreate(savedInstanceState: Bundle?) {
    if (BuildConfig.BC_LOCAL_ONLY) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    customerBack.isEnabled = customerHandoff.active()
    onBackPressedDispatcher.addCallback(this, customerBack)
    customerHandoff.listen(customerHandoffListener)
    if (!customerHandoff.active()) AppointmentWidgetProvider.acceptNavigation(intent)
    installWebViewSafeArea(findViewById(android.R.id.content))
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    if (!customerHandoff.active()) AppointmentWidgetProvider.acceptNavigation(intent)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // Wry calls onWebViewCreate before setContentView. Installing the cover
    // earlier would let setContentView remove it; attach before the first draw.
    webView.doOnAttach { privacyScreen.attach(webView) }
    frameResumer.attach(object : ResumeFrameTarget {
      override fun isDrawable() = webView.isAttachedToWindow && webView.isShown &&
        webView.hasWindowFocus() && webView.width > 0 && webView.height > 0

      override fun postFrame(frame: Runnable) = webView.postOnAnimation(frame)
      override fun removeFrame(frame: Runnable) { webView.removeCallbacks(frame) }

      override fun refreshBoundsAndDraw() {
        ViewCompat.requestApplyInsets(findViewById(android.R.id.content))
        webView.requestLayout()
        webView.invalidate()
      }

      override fun awaitVisualState(requestId: Long, complete: (Long) -> Unit) {
        webView.postVisualStateCallback(requestId, object : WebView.VisualStateCallback() {
          override fun onComplete(completedId: Long) = complete(completedId)
        })
      }

      override fun drawReadyFrame() = webView.postInvalidateOnAnimation()
    })
    webView.doOnAttach { frameResumer.requestFrame() }
  }

  override fun onResume() {
    super.onResume()
    fieldForeground = true
    privacyScreen.resume()
    frameResumer.resume()
  }

  override fun onPause() {
    fieldForeground = false
    privacyScreen.pause()
    if (memberWorkspace.closeIfAuthenticated() || staffFieldGate.occupied()) {
      staffFieldGate.close()
      privacyScreen.staffFieldClosed()
    }
    frameResumer.pause()
    super.onPause()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    frameResumer.focusChanged(hasFocus)
    if (hasFocus && fieldForeground) privacyScreen.focusRegained()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    frameResumer.requestFrame()
  }

  override fun onDestroy() {
    fieldForeground = false
    staffFieldGate.close()
    memberWorkspace.dispose()
    customerHandoff.unlisten(customerHandoffListener)
    privacyScreen.dispose()
    frameResumer.dispose()
    super.onDestroy()
  }

  internal fun customerSignatureUiReady() = privacyScreen.customerReady()

  internal fun privacyUiReady(revision: Long, state: org.json.JSONObject) = privacyScreen.ready(revision, state)
}

/** The content parent owns safe bounds once, without recreating the Tauri WebView.
 * Padding the parent changes the actual web viewport; padding WebView itself
 * does not provide the same reliable boundary for fixed-position HTML controls.
 */
internal fun installWebViewSafeArea(content: View) {
  val original = SafeAreaEdges(content.paddingLeft, content.paddingTop, content.paddingRight, content.paddingBottom)
  val handledTypes = WindowInsetsCompat.Type.systemBars() or
    WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
  ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
    val gestures = insets.getInsets(WindowInsetsCompat.Type.systemGestures())
    val layout = WindowSafeAreaPolicy.resolve(
      original = original,
      systemBars = insets.getInsets(WindowInsetsCompat.Type.systemBars()).asSafeAreaEdges(),
      displayCutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout()).asSafeAreaEdges(),
      ime = insets.getInsets(WindowInsetsCompat.Type.ime()).asSafeAreaEdges(),
      systemGestures = gestures.asSafeAreaEdges(),
    )
    val padding = layout.padding
    if (view.paddingLeft != padding.left || view.paddingTop != padding.top ||
      view.paddingRight != padding.right || view.paddingBottom != padding.bottom) {
      view.setPadding(padding.left, padding.top, padding.right, padding.bottom)
    }

    // Zero only the handled dimensions, rather than CONSUMED: WebView must still
    // receive hide/resize updates, and must not subtract native padding again.
    val remainingGestures = layout.remainingSystemGestures
    WindowInsetsCompat.Builder(insets)
      .setInsets(handledTypes, Insets.NONE)
      .setInsets(WindowInsetsCompat.Type.systemGestures(), Insets.of(
        remainingGestures.left, remainingGestures.top, remainingGestures.right, remainingGestures.bottom,
      ))
      .build()
  }
  content.doOnAttach { ViewCompat.requestApplyInsets(it) }
}

private fun Insets.asSafeAreaEdges() = SafeAreaEdges(left, top, right, bottom)
