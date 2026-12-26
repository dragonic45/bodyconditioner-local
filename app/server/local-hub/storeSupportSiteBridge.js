import { randomBytes, timingSafeEqual } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { validateSupportRequest, validateSupportResponse } from "../../src/domain/headquartersSupport.js";

export const STORE_SUPPORT_SITE_ORIGIN = "https://bodyconditioner.kr";
export const STORE_SUPPORT_SITE_URL = `${STORE_SUPPORT_SITE_ORIGIN}/charting/support/send`;
export const STORE_SUPPORT_SITE_REDEEM_PATH = "/desktop/v1/store-support-site/redeem";
export const STORE_SUPPORT_SITE_EXCHANGE_PATH = "/desktop/v1/store-support-site/exchange";
export const STORE_SUPPORT_SITE_TOKEN_HEADER = "x-bc-support-site-token";
const MAX_TTL_MS = 30 * 60_000;
const MAX_BODY_BYTES = 65_536;
const SCOPES = Object.freeze(["support.submit"]);
const BINDING_FIELDS = ["realmId", "storeId", "deviceId", "actorId", "authorizationId", "generation",
  "organizationId", "destinationId", "centralAccountId", "centralStoreId", "centralAuthorizationVersion", "centralSessionFingerprint"];
const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join() === [...fields].sort().join();
const token = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const uuid = value => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const sameToken = (a, b) => token(a) && token(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const fail = (suffix, statusCode = 400) => { const code = `HQ_STORE_SUPPORT_SITE_${suffix}`; throw Object.assign(new Error(code), { code, statusCode }); };
const scopeKey = scope => JSON.stringify(BINDING_FIELDS.map(field => scope[field]));
const codeOf = error => typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{1,119}$/.test(error.code) ? error.code : "HQ_STORE_SUPPORT_SITE_UNAVAILABLE";

function validateRequest(scope, request, storeId) {
  if (scope !== "support.submit" || request?.action !== "support.submit" || request.storeId !== storeId) fail("SCOPE_FORBIDDEN", 403);
  validateSupportRequest(request);
  // The website sends the reviewed text only. Images and diagnostic collection
  // stay in the existing app composer; this bridge cannot read local records.
  if (request.attachments.length !== 0 || request.diagnostics !== null) fail("SCOPE_FORBIDDEN", 403);
}

// A separate native-issued handoff never shares the subscription capability.
export function createStoreSupportSiteBridge({ getPort, getScope, exchange, now = Date.now, ttlMs = MAX_TTL_MS } = {}) {
  if (![getPort, getScope, exchange, now].every(value => typeof value === "function") || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > MAX_TTL_MS) fail("INVALID");
  let session = null;
  let expiryTimer = null;
  const at = () => Number(now());
  const reset = () => {
    if (expiryTimer) clearTimeout(expiryTimer);
    expiryTimer = null;
    session?.calls.clear();
    session = null;
  };
  const currentScope = async () => {
    const value = await getScope();
    if (!value || !BINDING_FIELDS.filter(field => !["generation", "centralAuthorizationVersion"].includes(field)).every(field => typeof value[field] === "string" && value[field].length > 0)
      || !Number.isSafeInteger(value.generation) || value.generation < 0 || !Number.isSafeInteger(value.centralAuthorizationVersion) || value.centralAuthorizationVersion < 1) fail("AUTH_REQUIRED", 401);
    return Object.fromEntries(BINDING_FIELDS.map(field => [field, value[field]]));
  };
  const assertCurrent = async active => {
    if (active !== session) fail("SESSION_ENDED", 401);
    if (!Number.isFinite(at()) || at() >= active.expiresAtMs || at() < active.createdAtMs) { reset(); fail("EXPIRED", 410); }
    try {
      const current = await currentScope();
      if (active !== session) fail("SESSION_ENDED", 401);
      if (!Number.isFinite(at()) || at() >= active.expiresAtMs || at() < active.createdAtMs) fail("EXPIRED", 410);
      if (scopeKey(current) !== active.scopeKey) fail("SCOPE_CHANGED", 401);
      return current;
    } catch (error) { if (session === active) reset(); throw error; }
  };
  const start = async request => {
    if (!exact(request, ["action"]) || request.action !== "start") fail("INVALID");
    const scope = await currentScope(), port = getPort(), createdAtMs = at();
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isFinite(createdAtMs)) fail("UNAVAILABLE", 503);
    reset();
    const active = { handoff: randomBytes(32).toString("base64url"), scope, scopeKey: scopeKey(scope), createdAtMs,
      expiresAtMs: createdAtMs + ttlMs, sessionToken: null, recoveryNonce: null, calls: new Map() };
    session = active;
    expiryTimer = setTimeout(() => { if (session === active) reset(); }, ttlMs);
    expiryTimer.unref?.();
    return { state: "opened", url: `${STORE_SUPPORT_SITE_URL}#handoff=${active.handoff}&bridgePort=${port}`, expiresAt: new Date(active.expiresAtMs).toISOString() };
  };
  const redeem = async (handoff, request) => {
    if (!exact(request, ["recoveryNonce"]) || !token(request.recoveryNonce)) fail("INVALID");
    const active = session;
    if (!active || !sameToken(handoff, active.handoff)) fail("TOKEN_INVALID", 401);
    await assertCurrent(active);
    if (active.recoveryNonce && !sameToken(active.recoveryNonce, request.recoveryNonce)) fail("HANDOFF_USED", 409);
    if (!active.recoveryNonce) { active.recoveryNonce = request.recoveryNonce; active.sessionToken = randomBytes(32).toString("base64url"); }
    return { sessionToken: active.sessionToken, expiresAt: new Date(active.expiresAtMs).toISOString(),
      actor: { id: active.scope.actorId, storeId: active.scope.centralStoreId, role: "director", authenticated: true }, scopes: [...SCOPES] };
  };
  const run = async (active, request) => {
    const binding = await assertCurrent(active);
    const result = await exchange(structuredClone(request), binding);
    await assertCurrent(active);
    validateSupportResponse(request, result);
    if (result.receipt.actor.accountId !== binding.centralAccountId || result.receipt.actor.localStaffId !== binding.actorId) fail("INVALID_RESPONSE", 502);
    return result;
  };
  const invoke = async (sessionToken, body) => {
    if (!exact(body, ["callId", "scope", "request"]) || !uuid(body.callId)) fail("INVALID");
    const active = session;
    if (!active || !sameToken(sessionToken, active.sessionToken)) fail("TOKEN_INVALID", 401);
    await assertCurrent(active);
    validateRequest(body.scope, body.request, active.scope.centralStoreId);
    if (body.callId !== body.request.operationId) fail("INVALID");
    const key = canonicalizeJson({ scope: body.scope, request: body.request });
    let entry = active.calls.get(body.callId);
    if (entry && entry.key !== key) fail("CALL_REUSED", 409);
    if (!entry) {
      if (active.calls.size >= 256) fail("LIMIT_REACHED", 429);
      entry = { key, result: null };
      active.calls.set(body.callId, entry);
    }
    // Preserve the call/body binding even when a central response is uncertain.
    // An explicit retry may resume that body; the identifier cannot be repurposed.
    if (!entry.result) entry.result = run(active, structuredClone(body.request)).then(result => structuredClone(result)).catch(error => { entry.result = null; throw error; });
    const result = await entry.result;
    await assertCurrent(active);
    return result;
  };
  const handleHttp = async (request, response) => {
    if (![STORE_SUPPORT_SITE_REDEEM_PATH, STORE_SUPPORT_SITE_EXCHANGE_PATH].includes(request.url)) return false;
    let cors = {};
    const send = (status, body) => {
      const content = body === undefined ? "" : JSON.stringify(body);
      response.writeHead(status, { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Content-Length": Buffer.byteLength(content) });
      response.end(content);
    };
    try {
      if (!["127.0.0.1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress)
        || request.headers.host !== `127.0.0.1:${getPort()}` || request.headers.origin !== STORE_SUPPORT_SITE_ORIGIN) fail("ORIGIN_FORBIDDEN", 403);
      for (const field of ["host", "origin", "content-type", STORE_SUPPORT_SITE_TOKEN_HEADER]) {
        if ((request.rawHeaders ?? []).filter((value, index) => index % 2 === 0 && value.toLowerCase() === field).length > 1) fail("INVALID");
      }
      cors = { "Access-Control-Allow-Origin": STORE_SUPPORT_SITE_ORIGIN, Vary: "Origin" };
      if (request.headers.authorization || request.headers.cookie || request.headers["x-bc-desktop-token"]) fail("INVALID");
      if (request.method === "OPTIONS") {
        const headers = String(request.headers["access-control-request-headers"] ?? "").toLowerCase().split(",").map(value => value.trim()).sort();
        if (request.headers["access-control-request-method"] !== "POST" || headers.join() !== `content-type,${STORE_SUPPORT_SITE_TOKEN_HEADER}`
          || request.headers[STORE_SUPPORT_SITE_TOKEN_HEADER] || request.headers["transfer-encoding"] || Number(request.headers["content-length"] ?? 0) !== 0) fail("INVALID");
        cors["Access-Control-Allow-Methods"] = "POST";
        cors["Access-Control-Allow-Headers"] = `Content-Type, ${STORE_SUPPORT_SITE_TOKEN_HEADER}`;
        send(204); return true;
      }
      if (request.method !== "POST") fail("METHOD_NOT_ALLOWED", 405);
      if (request.headers["content-type"] !== "application/json" || !token(request.headers[STORE_SUPPORT_SITE_TOKEN_HEADER])) fail("INVALID");
      const pieces = []; let size = 0;
      for await (const piece of request) { size += Buffer.byteLength(piece); if (size > MAX_BODY_BYTES) fail("TOO_LARGE", 413); pieces.push(piece); }
      let body;
      try { body = JSON.parse(Buffer.concat(pieces).toString("utf8")); } catch { fail("INVALID"); }
      const data = request.url === STORE_SUPPORT_SITE_REDEEM_PATH ? await redeem(request.headers[STORE_SUPPORT_SITE_TOKEN_HEADER], body)
        : await invoke(request.headers[STORE_SUPPORT_SITE_TOKEN_HEADER], body);
      send(200, { ok: true, contractVersion: 1, data });
    } catch (error) {
      send(Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode <= 599 ? error.statusCode : 400,
        { ok: false, contractVersion: 1, error: { code: codeOf(error), message: "현재 PC의 관리자 연결과 요청 결과를 다시 확인해주세요." } });
    }
    return true;
  };
  return Object.freeze({ start, handleHttp, reset });
}
