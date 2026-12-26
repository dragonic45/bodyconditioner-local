/* Body Conditioner offline app shell.
 *
 * This worker deliberately caches only same-origin app-shell and static files.
 * Customer data, API calls, authentication, and device synchronization remain
 * the responsibility of the application data layer.
 */

const CACHE_PREFIX = "body-conditioner-";
const SHELL_CACHE = `${CACHE_PREFIX}shell-v1`;
const STATIC_CACHE = `${CACHE_PREFIX}static-v1`;
const APP_SHELL_URL = "/?mode=staff";
const APP_SHELL_KEY = new URL(APP_SHELL_URL, self.location.origin).toString();

const STATIC_DESTINATIONS = new Set([
  "font",
  "image",
  "manifest",
  "script",
  "style",
  "worker",
]);

const STATIC_FILE_PATTERN =
  /\.(?:avif|css|gif|ico|jpe?g|js|mjs|png|svg|webmanifest|webp|woff2?|ttf)(?:$|\?)/i;

const DYNAMIC_PATH_PATTERNS = [
  /^\/api(?:\/|$)/i,
  /^\/sync(?:\/|$)/i,
  /^\/auth(?:\/|$)/i,
  /^\/graphql(?:\/|$)/i,
  /^\/rpc(?:\/|$)/i,
];

function isSameOrigin(url) {
  return url.origin === self.location.origin;
}

function isDynamicPath(pathname) {
  return DYNAMIC_PATH_PATTERNS.some((pattern) => pattern.test(pathname));
}

function isExplicitlyPrivate(request) {
  const authorization = request.headers?.get?.("authorization");
  const cacheControl = request.headers?.get?.("cache-control") || "";

  return Boolean(authorization) || /(?:^|,)\s*(?:no-store|private)\b/i.test(cacheControl);
}

function isSafeStaticRequest(request, url) {
  if (request.method !== "GET" || !isSameOrigin(url) || isDynamicPath(url.pathname)) {
    return false;
  }

  if (isExplicitlyPrivate(request)) {
    return false;
  }

  return (
    STATIC_DESTINATIONS.has(request.destination || "") ||
    STATIC_FILE_PATTERN.test(`${url.pathname}${url.search}`)
  );
}

function isCacheableResponse(response) {
  const cacheControl = response?.headers?.get?.("cache-control") || "";

  return Boolean(
    response &&
      response.ok &&
      response.status === 200 &&
      response.type !== "opaque" &&
      !/(?:^|,)\s*(?:no-store|private)\b/i.test(cacheControl),
  );
}

async function putIfCacheable(cacheName, request, response) {
  if (!isCacheableResponse(response)) {
    return;
  }

  try {
    const cache = await caches.open(cacheName);
    await cache.put(request, response.clone());
  } catch {
    // A full or unavailable cache must never break a successful network load.
  }
}

async function cacheAppShellFromNetwork() {
  try {
    const request = new Request(APP_SHELL_KEY, {
      cache: "no-store",
      credentials: "same-origin",
    });
    const response = await fetch(request);

    if (isCacheableResponse(response)) {
      const cache = await caches.open(SHELL_CACHE);
      await cache.put(APP_SHELL_KEY, response.clone());
    }
  } catch {
    // Installation and cache priming must not make an online app unusable.
  }
}

async function handleNavigation(request) {
  let response;

  try {
    response = await fetch(request);
  } catch (networkError) {
    const cache = await caches.open(SHELL_CACHE);
    const fallback =
      (await cache.match(APP_SHELL_KEY)) ||
      (await caches.match(APP_SHELL_KEY));

    if (fallback) {
      return fallback;
    }

    throw networkError;
  }

  if (isCacheableResponse(response)) {
    try {
      const cache = await caches.open(SHELL_CACHE);
      await cache.put(APP_SHELL_KEY, response.clone());
    } catch {
      // Keep the online navigation usable even when storage is unavailable.
    }
  }

  return response;
}

async function handleStatic(request) {
  const cached = await caches.match(request);
  if (cached) {
    return cached;
  }

  const response = await fetch(request);
  await putIfCacheable(STATIC_CACHE, request, response);
  return response;
}

async function cacheRuntimeResources(urls) {
  const candidates = Array.isArray(urls) ? urls.slice(0, 80) : [];
  const cache = await caches.open(STATIC_CACHE);

  await Promise.allSettled(
    candidates.map(async (candidate) => {
      let url;
      try {
        url = new URL(candidate, self.location.origin);
      } catch {
        return;
      }

      const request = new Request(url.toString(), {
        credentials: "same-origin",
      });

      if (!isSafeStaticRequest(request, url)) {
        return;
      }

      const response = await fetch(request);
      if (isCacheableResponse(response)) {
        await cache.put(request, response.clone());
      }
    }),
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    Promise.all([cacheAppShellFromNetwork(), self.skipWaiting()]),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames
          .filter(
            (cacheName) =>
              cacheName.startsWith(CACHE_PREFIX) &&
              cacheName !== SHELL_CACHE &&
              cacheName !== STATIC_CACHE,
          )
          .map((cacheName) => caches.delete(cacheName)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  let url;

  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (
    request.method !== "GET" ||
    !isSameOrigin(url) ||
    isDynamicPath(url.pathname) ||
    isExplicitlyPrivate(request)
  ) {
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }

  if (isSafeStaticRequest(request, url)) {
    event.respondWith(handleStatic(request));
  }
});

self.addEventListener("message", (event) => {
  const message = event.data || {};

  if (message.type === "SKIP_WAITING") {
    event.waitUntil(self.skipWaiting());
    return;
  }

  if (message.type === "PRIME_RUNTIME_CACHE") {
    event.waitUntil(
      Promise.all([
        cacheAppShellFromNetwork(),
        cacheRuntimeResources(message.urls),
      ]),
    );
    return;
  }

  if (message.type === "CLEAR_OFFLINE_CACHE") {
    event.waitUntil(
      Promise.all([caches.delete(SHELL_CACHE), caches.delete(STATIC_CACHE)]),
    );
  }
});
