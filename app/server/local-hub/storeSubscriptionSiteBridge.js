import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { validateStoreTrialRequest, validateStoreTrialView } from "../../src/domain/storeTrial.js";
import { validateStorePlanView } from "../../src/domain/storePlanGrant.js";
import { validateStoreSubscriptionRequest, validateStoreSubscriptionView } from "../../src/domain/storeSubscription.js";
import { isStorePaymentMethodRegistration } from "../../src/domain/storeBillingProvider.js";
import { unavailableStoreSubscriptionStatus, validateStoreDeviceUsageView, validateStoreUsageView } from "../../src/domain/storeUsage.js";

export const STORE_SUBSCRIPTION_SITE_ORIGIN = "https://bodyconditioner.kr";
export const STORE_SUBSCRIPTION_SITE_URL = `${STORE_SUBSCRIPTION_SITE_ORIGIN}/charting/subscription`;
export const STORE_SUBSCRIPTION_SITE_REDEEM_PATH = "/desktop/v1/store-subscription-site/redeem";
export const STORE_SUBSCRIPTION_SITE_EXCHANGE_PATH = "/desktop/v1/store-subscription-site/exchange";
export const STORE_SUBSCRIPTION_SITE_TOKEN_HEADER = "x-bc-subscription-site-token";
const MAX_TTL_MS = 30 * 60_000;
const MAX_BODY_BYTES = 16_384;
const SCOPES = Object.freeze(["usage", "subscription", "registration"]);
const SUBSCRIPTION_ACTIONS = new Set(["status", "cancelRenewal", "resumeRenewal", "previewRefund", "confirmRefund", "reconcileRefund", "preparePaymentMethodRegistration", "preparePaidSubscriptionApplicationCondition", "preparePaidSubscriptionApplication", "confirmPaidSubscriptionApplication"]);
const USAGE_SUBSCRIPTION_ACTIONS = new Map([
  ["cancelSubscriptionRenewal", "cancelRenewal"], ["resumeSubscriptionRenewal", "resumeRenewal"],
  ["confirmSubscriptionRefund", "confirmRefund"], ["reconcileSubscriptionRefund", "reconcileRefund"],
]);
const BINDING_FIELDS = ["realmId", "storeId", "deviceId", "actorId", "authorizationId", "generation"];
const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join() === [...fields].sort().join();
const token = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const localToken = value => typeof value === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(value);
const uuid = value => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const sameToken = (a, b) => token(a) && token(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const fail = (suffix, statusCode = 400) => { const code = `HQ_STORE_SUBSCRIPTION_SITE_${suffix}`; throw Object.assign(new Error(code), { code, statusCode }); };
const scopeKey = scope => JSON.stringify(BINDING_FIELDS.map(field => scope[field]));
const codeOf = error => typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{1,119}$/.test(error.code) ? error.code : "HQ_STORE_SUBSCRIPTION_SITE_UNAVAILABLE";

function validateRegistration(registration) {
  if (!isStorePaymentMethodRegistration(registration)) fail("INVALID");
}

function validateRequest(scope, request) {
  if (scope === "subscription") {
    if (!SUBSCRIPTION_ACTIONS.has(request?.action)) fail("SCOPE_FORBIDDEN", 403);
    validateStoreSubscriptionRequest(request);
  } else if (scope === "usage") {
    const action = USAGE_SUBSCRIPTION_ACTIONS.get(request?.action);
    if (action) {
      validateStoreSubscriptionRequest({ ...request, action });
    } else validateStoreTrialRequest(request);
  } else if (scope === "registration") {
    if (request?.action === "start") {
      const recoverOnly = Object.hasOwn(request, "recoverOnly");
      if (!exact(request, ["action", "registration", ...(recoverOnly ? ["recoverOnly"] : [])]) || recoverOnly && request.recoverOnly !== true) fail("INVALID");
      validateRegistration(request.registration);
    } else if (request?.action !== "confirm" || !exact(request, ["action", "sessionId", "requestId"]) || !localToken(request.sessionId) || !uuid(request.requestId)) fail("INVALID");
  } else fail("SCOPE_FORBIDDEN", 403);
}

function unavailableUsage(code, checkedAt) {
  return { policy: { status: "unavailable", checkedAt, evidenceState: "unavailable", periodKind: null, periodId: null, periodState: null, periodStartsAt: null, periodEndsAt: null, graceUntil: null, planId: null, settingsRevision: null, capturedAt: null, proofIssuedAt: null, limit: null, errorCode: code },
    usage: { status: "unavailable", checkedAt, counts: null, errorCode: code } };
}

// Native owns issuance. HTTP only redeems that one handoff and calls this small
// subscription allowlist; it never accepts a desktop capability or auth grant.
export function createStoreSubscriptionSiteBridge({ getPort, getScope, exchange, now = Date.now, ttlMs = MAX_TTL_MS } = {}) {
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
  const currentScope = () => {
    const value = getScope();
    if (!value || !BINDING_FIELDS.slice(0, -1).every(field => typeof value[field] === "string" && value[field].length > 0)
      || !Number.isSafeInteger(value.generation) || value.generation < 0) fail("AUTH_REQUIRED", 401);
    return Object.fromEntries(BINDING_FIELDS.map(field => [field, value[field]]));
  };
  const assertCurrent = active => {
    if (active !== session) fail("SESSION_ENDED", 401);
    if (!Number.isFinite(at()) || at() >= active.expiresAtMs || at() < active.createdAtMs) { reset(); fail("EXPIRED", 410); }
    try {
      const current = currentScope();
      if (scopeKey(current) !== active.scopeKey) fail("SCOPE_CHANGED", 409);
      return current;
    } catch (error) { reset(); throw error; }
  };
  const start = request => {
    if (!exact(request, ["action"]) || request.action !== "start") fail("INVALID");
    const scope = currentScope(), port = getPort(), createdAtMs = at();
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isFinite(createdAtMs)) fail("UNAVAILABLE", 503);
    reset();
    const active = { handoff: randomBytes(32).toString("base64url"), scope, scopeKey: scopeKey(scope), createdAtMs,
      expiresAtMs: createdAtMs + ttlMs, sessionToken: null, recoveryNonce: null, calls: new Map() };
    session = active;
    expiryTimer = setTimeout(() => { if (session === active) reset(); }, ttlMs);
    expiryTimer.unref?.();
    return { state: "opened", url: `${STORE_SUBSCRIPTION_SITE_URL}#handoff=${active.handoff}&bridgePort=${port}`, expiresAt: new Date(active.expiresAtMs).toISOString() };
  };
  const redeem = (handoff, request) => {
    if (!exact(request, ["recoveryNonce"]) || !token(request.recoveryNonce)) fail("INVALID");
    const active = session;
    if (!active || !sameToken(handoff, active.handoff)) fail("TOKEN_INVALID", 401);
    assertCurrent(active);
    if (active.recoveryNonce && !sameToken(active.recoveryNonce, request.recoveryNonce)) fail("HANDOFF_USED", 409);
    if (!active.recoveryNonce) { active.recoveryNonce = request.recoveryNonce; active.sessionToken = randomBytes(32).toString("base64url"); }
    return { sessionToken: active.sessionToken, expiresAt: new Date(active.expiresAtMs).toISOString(),
      actor: { id: active.scope.actorId, storeId: active.scope.storeId, role: "director", authenticated: true }, scopes: [...SCOPES] };
  };
  const run = async (active, scope, request) => {
    const call = async (action, input) => {
      const expected = assertCurrent(active);
      const value = await exchange(action, input, expected);
      assertCurrent(active);
      return value;
    };
    if (scope === "subscription") return validateStoreSubscriptionView(await call("store-subscription-exchange", request));
    if (scope === "registration") {
      const result = await call("store-payment-method-registration", request);
      if (request.action === "confirm") return validateStoreSubscriptionView(result);
      if (!exact(result, ["state", "sessionId", "expiresAt", "url", "registration"]) || !["opened", "completed"].includes(result.state)
        || !localToken(result.sessionId) || !stamp(result.expiresAt)) fail("INVALID_RESPONSE", 502);
      validateRegistration(result.registration);
      if (canonicalizeJson(result.registration) !== canonicalizeJson(request.registration)) fail("INVALID_RESPONSE", 502);
      const url = new URL(result.url);
      if (url.origin !== `http://127.0.0.1:${getPort()}` || url.pathname !== "/desktop/v1/store-payment-method-registration" || url.hash
        || [...url.searchParams.keys()].sort().join() !== "nonce,sessionId" || url.searchParams.get("sessionId") !== result.sessionId || !localToken(url.searchParams.get("nonce"))) fail("INVALID_RESPONSE", 502);
      return result;
    }
    // Match the existing StoreUsageView composition. Only plan status needs a
    // new read identifier; payment IDs and explicit trial confirmation pass intact.
    const subscriptionAction = USAGE_SUBSCRIPTION_ACTIONS.get(request.action);
    let subscriptionStatus;
    if (subscriptionAction) subscriptionStatus = validateStoreSubscriptionView(await call("store-subscription-exchange", { ...request, action: subscriptionAction }));
    const plan = validateStorePlanView(await call("store-plan-exchange", { action: "status", requestId: randomUUID() }));
    const trial = validateStoreTrialView(await call("store-trial-exchange", subscriptionAction ? { action: "status" } : request));
    let deviceUsage;
    try { deviceUsage = validateStoreDeviceUsageView(await call("store-device-usage-status")); }
    catch (error) { assertCurrent(active); deviceUsage = unavailableUsage(codeOf(error), new Date(at()).toISOString()); }
    if (!subscriptionStatus) {
      try { subscriptionStatus = validateStoreSubscriptionView(await call("store-subscription-exchange", { action: "status" })); }
      catch (error) { assertCurrent(active); subscriptionStatus = unavailableStoreSubscriptionStatus(codeOf(error), new Date(at()).toISOString()); }
    }
    return validateStoreUsageView({ ...trial, plan, deviceUsage, subscriptionStatus });
  };
  const invoke = async (sessionToken, body) => {
    if (!exact(body, ["callId", "scope", "request"]) || !uuid(body.callId)) fail("INVALID");
    const active = session;
    if (!active || !sameToken(sessionToken, active.sessionToken)) fail("TOKEN_INVALID", 401);
    assertCurrent(active);
    validateRequest(body.scope, body.request);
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
    if (!entry.result) entry.result = run(active, body.scope, body.request).then(result => structuredClone(result)).catch(error => { entry.result = null; throw error; });
    const result = await entry.result;
    assertCurrent(active);
    return result;
  };
  const handleHttp = async (request, response) => {
    if (![STORE_SUBSCRIPTION_SITE_REDEEM_PATH, STORE_SUBSCRIPTION_SITE_EXCHANGE_PATH].includes(request.url)) return false;
    let cors = {};
    const send = (status, body) => {
      const content = body === undefined ? "" : JSON.stringify(body);
      response.writeHead(status, { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Content-Length": Buffer.byteLength(content) });
      response.end(content);
    };
    try {
      if (!["127.0.0.1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress)
        || request.headers.host !== `127.0.0.1:${getPort()}` || request.headers.origin !== STORE_SUBSCRIPTION_SITE_ORIGIN) fail("ORIGIN_FORBIDDEN", 403);
      for (const field of ["host", "origin", "content-type", STORE_SUBSCRIPTION_SITE_TOKEN_HEADER]) {
        if ((request.rawHeaders ?? []).filter((value, index) => index % 2 === 0 && value.toLowerCase() === field).length > 1) fail("INVALID");
      }
      cors = { "Access-Control-Allow-Origin": STORE_SUBSCRIPTION_SITE_ORIGIN, Vary: "Origin" };
      if (request.headers.authorization || request.headers.cookie || request.headers["x-bc-desktop-token"]) fail("INVALID");
      if (request.method === "OPTIONS") {
        const headers = String(request.headers["access-control-request-headers"] ?? "").toLowerCase().split(",").map(value => value.trim()).sort();
        if (request.headers["access-control-request-method"] !== "POST" || headers.join() !== `content-type,${STORE_SUBSCRIPTION_SITE_TOKEN_HEADER}`
          || request.headers[STORE_SUBSCRIPTION_SITE_TOKEN_HEADER] || request.headers["transfer-encoding"] || Number(request.headers["content-length"] ?? 0) !== 0) fail("INVALID");
        cors["Access-Control-Allow-Methods"] = "POST";
        cors["Access-Control-Allow-Headers"] = `Content-Type, ${STORE_SUBSCRIPTION_SITE_TOKEN_HEADER}`;
        send(204); return true;
      }
      if (request.method !== "POST") fail("METHOD_NOT_ALLOWED", 405);
      if (request.headers["content-type"] !== "application/json" || !token(request.headers[STORE_SUBSCRIPTION_SITE_TOKEN_HEADER])) fail("INVALID");
      const pieces = []; let size = 0;
      for await (const piece of request) { size += Buffer.byteLength(piece); if (size > MAX_BODY_BYTES) fail("TOO_LARGE", 413); pieces.push(piece); }
      let body;
      try { body = JSON.parse(Buffer.concat(pieces).toString("utf8")); } catch { fail("INVALID"); }
      const data = request.url === STORE_SUBSCRIPTION_SITE_REDEEM_PATH ? redeem(request.headers[STORE_SUBSCRIPTION_SITE_TOKEN_HEADER], body)
        : await invoke(request.headers[STORE_SUBSCRIPTION_SITE_TOKEN_HEADER], body);
      send(200, { ok: true, contractVersion: 1, data });
    } catch (error) {
      send(Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode <= 599 ? error.statusCode : 400,
        { ok: false, contractVersion: 1, error: { code: codeOf(error), message: "현재 PC의 관리자 연결과 요청 결과를 다시 확인해주세요." } });
    }
    return true;
  };
  return Object.freeze({ start, handleHttp, reset });
}
