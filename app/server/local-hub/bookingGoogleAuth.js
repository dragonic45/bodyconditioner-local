import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

// Owner-PC only. Session authorization, the system browser and protected
// persistence are owned by the caller. No URLs or provider errors leave here.
const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const HOST = "127.0.0.1";
const SCOPES = new Map([
  ["gmail", "https://www.googleapis.com/auth/gmail.readonly"],
  ["calendar", "https://www.googleapis.com/auth/calendar.events.owned.readonly"],
  ["calendarExport", "https://www.googleapis.com/auth/calendar.app.created"]
]);
const failure = (code = "BOOKING_AUTH") => Object.assign(new Error(code), { code });
const opaque = value => typeof value === "string" && /^[!-~]{1,8192}$/.test(value);

function reply(res, status) {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    Connection: "close"
  });
  res.end(status === 200 ? "이 창을 닫고 매장 프로그램에서 연결 결과를 확인하세요." : "연결 요청을 확인할 수 없습니다.");
}

function authorizationCode({ clientId, openBrowser }, scope, signal) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return new Promise((resolve, reject) => {
    let host, redirectUri, consumed = false, closed = false;
    const server = createServer({ maxHeaderSize: 16384 }, (req, res) => {
      // Ignore unrelated local requests. Only the pending browser flow can
      // consume this listener, including when the user declines access.
      if (consumed || closed || req.socket.remoteAddress !== HOST || req.method !== "GET"
        || req.headers.host !== host || req.headersDistinct.host?.length !== 1
        || !req.url.startsWith("/?") || req.url.includes("#")
        || req.headers["transfer-encoding"] || Number(req.headers["content-length"] ?? 0) !== 0) {
        return reply(res, 400);
      }
      const query = new URLSearchParams(req.url.slice(2));
      if (query.getAll("state").length !== 1 || query.get("state") !== state) return reply(res, 400);
      consumed = true;
      const code = query.get("code");
      const valid = !query.has("error") && query.getAll("code").length === 1 && opaque(code)
        && (!query.has("scope") || (query.getAll("scope").length === 1 && query.get("scope") === scope))
        && (!query.has("iss") || (query.getAll("iss").length === 1 && query.get("iss") === "https://accounts.google.com"));
      res.once("close", () => finish(valid ? { code, redirect_uri: redirectUri, code_verifier: verifier } : null));
      reply(res, valid ? 200 : 400);
    });
    function finish(grant, error = failure()) {
      if (closed) return;
      closed = true;
      signal.removeEventListener("abort", abort);
      server.close();
      server.closeAllConnections();
      if (grant) resolve(grant);
      else reject(error);
    }
    const abort = () => finish(null, failure("BOOKING_TIMEOUT"));
    server.on("error", () => finish(null, failure("BOOKING_OFFLINE")));
    server.on("clientError", (_error, socket) => socket.destroy());
    signal.addEventListener("abort", abort, { once: true });
    server.listen({ host: HOST, port: 0, exclusive: true, signal }, async () => {
      if (closed || signal.aborted) return;
      try {
        host = HOST + ":" + server.address().port;
        redirectUri = "http://" + host + "/";
        const url = new URL(AUTH);
        url.search = new URLSearchParams({
          client_id: clientId, redirect_uri: redirectUri, response_type: "code",
          scope, state, code_challenge: challenge, code_challenge_method: "S256",
          access_type: "offline", prompt: "consent"
        });
        await openBrowser(url.href);
      } catch {
        finish(null, failure("BOOKING_CONFIGURATION"));
      }
    });
  });
}

async function tokenResponse(response, scope, initial) {
  if (response.redirected || (response.url && response.url !== TOKEN) || response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 408 || response.status === 504) throw failure("BOOKING_TIMEOUT");
    if (response.status === 429) throw failure("BOOKING_LIMIT");
    if (response.status >= 500) throw failure("BOOKING_OFFLINE");
    throw failure();
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > 32768) throw failure("BOOKING_LIMIT");
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  // Check the actual grant on every exchange, including token rotation.
  if (data?.scope !== scope || data.token_type !== "Bearer" || !opaque(data.access_token)
    || !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0
    || ((initial || Object.hasOwn(data, "refresh_token")) && !opaque(data.refresh_token))) throw failure();
  return {
    accessToken: data.access_token,
    expiresAt: new Date(Date.now() + data.expires_in * 1000).toISOString(),
    ...(data.refresh_token ? { refreshToken: data.refresh_token } : {})
  };
}

async function exchange(options, scope, initial, signal) {
  const grant = initial
    ? { grant_type: "authorization_code", ...await authorizationCode(options, scope, signal) }
    : { grant_type: "refresh_token", refresh_token: options.refreshToken };
  signal.throwIfAborted();
  let response;
  try {
    response = await fetch(TOKEN, {
      method: "POST", redirect: "error", credentials: "omit", cache: "no-store", signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ client_id: options.clientId, client_secret: options.clientSecret, ...grant })
    });
  } catch {
    throw failure("BOOKING_OFFLINE");
  }
  return tokenResponse(response, scope, initial);
}

async function run(options, initial) {
  const { source, clientId, clientSecret, signal, openBrowser, refreshToken } = options ?? {};
  const scope = SCOPES.get(source);
  if (!scope || typeof clientId !== "string" || clientId.length > 256
    || !/^[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(clientId)
    || typeof clientSecret !== "string" || !/^[a-z0-9_-]{1,256}$/i.test(clientSecret)
    || (initial ? typeof openBrowser !== "function" : !opaque(refreshToken))
    || (signal != null && !(signal instanceof AbortSignal))) throw failure("BOOKING_CONFIGURATION");
  if (signal?.aborted) throw failure("BOOKING_TIMEOUT");
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 120_000);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const stopped = new Promise((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(failure("BOOKING_TIMEOUT")), { once: true });
    });
    // Snapshot the credentials before handing control to the system browser.
    const request = exchange({ clientId, clientSecret, openBrowser, refreshToken }, scope, initial, controller.signal);
    return await Promise.race([request, stopped]);
  } catch (error) {
    if (controller.signal.aborted) throw failure("BOOKING_TIMEOUT");
    if (["BOOKING_AUTH", "BOOKING_CONFIGURATION", "BOOKING_OFFLINE", "BOOKING_TIMEOUT", "BOOKING_LIMIT"].includes(error?.code)) {
      throw failure(error.code);
    }
    throw failure();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export async function authorizeBookingGoogle(options) {
  return run(options, true);
}

export async function refreshBookingGoogle(options) {
  return run(options, false);
}
