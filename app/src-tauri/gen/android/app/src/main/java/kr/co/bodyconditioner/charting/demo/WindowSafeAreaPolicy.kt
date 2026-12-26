package kr.co.bodyconditioner.charting.demo

/** Pixel-valued native edges; no density conversion, CSS zoom or font scaling. */
internal data class SafeAreaEdges(
  val left: Int = 0,
  val top: Int = 0,
  val right: Int = 0,
  val bottom: Int = 0,
)

internal data class SafeAreaLayout(
  val padding: SafeAreaEdges,
  val remainingSystemGestures: SafeAreaEdges,
)

internal object WindowSafeAreaPolicy {
  fun resolve(
    original: SafeAreaEdges,
    systemBars: SafeAreaEdges,
    displayCutout: SafeAreaEdges,
    ime: SafeAreaEdges,
    systemGestures: SafeAreaEdges,
  ): SafeAreaLayout {
    // These regions overlap. In particular IME includes the navigation area:
    // summing IME + nav would remove the bottom area twice. Always start from
    // the captured original padding, never the previous inset-adjusted padding.
    val padding = SafeAreaEdges(
      original.left + maxOf(0, systemBars.left, displayCutout.left, ime.left),
      original.top + maxOf(0, systemBars.top, displayCutout.top, ime.top),
      original.right + maxOf(0, systemBars.right, displayCutout.right, ime.right),
      original.bottom + maxOf(0, systemBars.bottom, displayCutout.bottom, ime.bottom, systemGestures.bottom),
    )
    // Home's bottom swipe is kept outside controls. Left/right back gestures
    // remain OS-owned; do not shrink the accepted Fold width or exclude them.
    return SafeAreaLayout(padding, systemGestures.copy(bottom = 0))
  }
}
