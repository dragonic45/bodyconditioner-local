const SERVICE_WORKER_URL = "/sw.js";
const MAX_PRIMED_RESOURCES = 80;

function isLocalDevelopmentHost(hostname) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

function isPackagedTauriRuntime() {
  return Boolean(globalThis.__TAURI_INTERNALS__ || globalThis.__TAURI__);
}

function collectLoadedStaticResources() {
  if (typeof performance === "undefined" || !performance.getEntriesByType) {
    return [];
  }

  const origin = window.location.origin;
  const seen = new Set();

  for (const entry of performance.getEntriesByType("resource")) {
    try {
      const url = new URL(entry.name, origin);
      if (url.origin === origin) {
        seen.add(url.toString());
      }
    } catch {
      // Ignore malformed resource timing entries from browser extensions.
    }

    if (seen.size >= MAX_PRIMED_RESOURCES) {
      break;
    }
  }

  return [...seen];
}

function primeRuntimeCache(registration) {
  const worker =
    registration.active || registration.waiting || registration.installing;

  if (!worker) {
    return;
  }

  worker.postMessage({
    type: "PRIME_RUNTIME_CACHE",
    urls: collectLoadedStaticResources(),
  });
}

/**
 * Register the production service worker.
 *
 * Returns `null` when service workers are unavailable, the Vite build is in
 * development mode, or the page is running from an insecure non-local origin.
 */
export async function registerServiceWorker({
  onReady,
  onUpdate,
  onError,
  serviceWorkerUrl = SERVICE_WORKER_URL,
} = {}) {
  if (import.meta.env?.DEV || typeof window === "undefined") {
    return null;
  }

  // Windows and Android packages already ship their complete offline assets.
  // Registering the browser/PWA worker here can retain a stale hashed shell
  // across installer upgrades and leave the native WebView completely blank.
  if (isPackagedTauriRuntime()) {
    return null;
  }

  if (!("serviceWorker" in navigator)) {
    return null;
  }

  if (!window.isSecureContext && !isLocalDevelopmentHost(window.location.hostname)) {
    return null;
  }

  try {
    const registration = await navigator.serviceWorker.register(serviceWorkerUrl, {
      scope: "/",
      updateViaCache: "none",
    });

    navigator.serviceWorker.addEventListener("controllerchange", () => {
      primeRuntimeCache(registration);
    }, { once: true });

    const readyRegistration = await navigator.serviceWorker.ready;
    primeRuntimeCache(readyRegistration);
    onReady?.(readyRegistration);

    registration.addEventListener("updatefound", () => {
      const installingWorker = registration.installing;
      if (!installingWorker) {
        return;
      }

      installingWorker.addEventListener("statechange", () => {
        if (
          installingWorker.state === "installed" &&
          navigator.serviceWorker.controller
        ) {
          onUpdate?.(registration);
        }
      });
    });

    return registration;
  } catch (error) {
    onError?.(error);
    return null;
  }
}

export async function clearOfflineAppCache() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return false;
  }

  const registration = await navigator.serviceWorker.getRegistration("/");
  const worker = registration?.active || registration?.waiting;
  if (!worker) {
    return false;
  }

  worker.postMessage({ type: "CLEAR_OFFLINE_CACHE" });
  return true;
}
