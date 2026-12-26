export function resolveDeviceKind({
  userAgent = "",
  coarsePointer = false,
  maxTouchPoints = 0,
} = {}) {
  const normalizedUserAgent = String(userAgent);
  // Samsung Galaxy Z Fold model identifiers currently use the SM-F9xx family.
  // This label is for operations/QA only; responsive layout must follow the
  // available window width because fold, rotation and multi-window can change it.
  if (/android/i.test(normalizedUserAgent) && /\bSM-F9\d{2}[A-Z0-9]*\b/i.test(normalizedUserAgent)) {
    return "android_foldable";
  }
  if (/android/i.test(normalizedUserAgent)) return "android_tablet";
  if (coarsePointer || Number(maxTouchPoints) > 0) return "windows_tablet";
  return "desktop_client";
}

export function detectDeviceKind() {
  const browserNavigator = globalThis.navigator;
  return resolveDeviceKind({
    userAgent: browserNavigator?.userAgent ?? "",
    coarsePointer: globalThis.window?.matchMedia?.("(pointer: coarse)")?.matches ?? false,
    maxTouchPoints: browserNavigator?.maxTouchPoints ?? 0,
  });
}
