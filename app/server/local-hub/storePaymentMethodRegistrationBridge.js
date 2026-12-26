import { randomBytes, randomUUID } from "node:crypto";
import { URL } from "node:url";
import { isStorePaymentMethodRegistration } from "../../src/domain/storeBillingProvider.js";

export const STORE_PAYMENT_METHOD_REGISTRATION_PATH = "/desktop/v1/store-payment-method-registration";
export const STORE_PAYMENT_METHOD_REGISTRATION_CALLBACK_PATH = `${STORE_PAYMENT_METHOD_REGISTRATION_PATH}/callback`;
const STORE_PAYMENT_METHOD_REGISTRATION_RESULT_PATH = `${STORE_PAYMENT_METHOD_REGISTRATION_PATH}/result`;

const fail = (code, message = code, statusCode = 400) => { throw Object.assign(new Error(message), { code, statusCode }); };
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const uuid = value => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
const opaque = (value, max = 300) => typeof value === "string" && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const safeToken = value => typeof value === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(value);
const nowIso = now => new Date(now()).toISOString();
const scopeKey = scope => JSON.stringify([scope.realmId, scope.storeId, scope.deviceId, scope.actorId, scope.authorizationId, scope.generation]);
const registrationKey = registration => JSON.stringify([registration.provider, registration.requestId, registration.customerKey, registration.storeId, registration.channelKey, registration.liveMode]);
const publicRegistration = registration => structuredClone(registration);
function validateRegistration(registration) {
  if (!isStorePaymentMethodRegistration(registration)) {
    fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID", "카드 등록 요청 정보를 다시 확인해주세요.");
  }
  return publicRegistration(registration);
}

function validateStartRequest(request) {
  const recoverOnly = Object.hasOwn(request ?? {}, "recoverOnly");
  if (!exact(request, ["action", "registration", ...(recoverOnly ? ["recoverOnly"] : [])]) || request.action !== "start" || recoverOnly && request.recoverOnly !== true) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID", "카드 등록 시작 요청을 다시 확인해주세요.");
  return { registration: validateRegistration(request.registration), recoverOnly: recoverOnly === true };
}

function validateConfirmRequest(request) {
  if (!exact(request, ["action", "sessionId", "requestId"]) || request.action !== "confirm" || !safeToken(request.sessionId) || !uuid(request.requestId)) {
    fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID", "카드 등록 확인 요청을 다시 확인해주세요.");
  }
  return { sessionId: request.sessionId, requestId: request.requestId };
}

function htmlEscape(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}

function scriptValue(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, char => ({ "<": "\\u003c", ">": "\\u003e", "&": "\\u0026", "\u2028": "\\u2028", "\u2029": "\\u2029" }[char]));
}
function page({ session }) {
  if (session.registration.provider === "portone-billing") return portOnePage(session);
  const clientKey = session.registration.clientKey ?? null;
  const callbackUrl = `${session.baseUrl}${STORE_PAYMENT_METHOD_REGISTRATION_CALLBACK_PATH}?sessionId=${encodeURIComponent(session.sessionId)}&nonce=${encodeURIComponent(session.nonce)}`;
  const setupMessage = !clientKey ? "카드 등록 공개키 설정이 아직 없어 실제 카드 등록창을 열 수 없습니다. 운영 설정을 완료한 뒤 다시 시도해주세요." : null;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1"><title>카드 등록</title><style>body{font-family:system-ui,sans-serif;margin:2rem;line-height:1.5}main{max-width:36rem;margin:auto}.note{color:#475569}button{font:inherit;padding:.7rem 1rem;border-radius:.7rem;border:1px solid #1f2937;background:#1f2937;color:white}</style></head><body><main><h1>카드 등록</h1><p>매장관리자 권한과 이 PC 세션으로 발급된 일회성 등록 요청입니다.</p>${setupMessage ? `<p role="alert">${htmlEscape(setupMessage)}</p>` : `<p class="note">Toss 카드 등록창으로 이동합니다. 등록이 끝나면 이 PC로 결과만 돌아오며 카드번호와 인증키는 업무 화면에 표시되지 않습니다.</p><button id="start" type="button">카드 등록창 열기</button><script src="https://js.tosspayments.com/v2/standard"></script><script>document.getElementById('start').addEventListener('click',async()=>{try{const toss=TossPayments(${scriptValue(clientKey)});const payment=toss.payment({customerKey:${scriptValue(session.registration.customerKey)}});await payment.requestBillingAuth({method:'CARD',windowTarget:'self',successUrl:${scriptValue(callbackUrl)},failUrl:${scriptValue(callbackUrl)}});}catch(e){document.body.insertAdjacentHTML('beforeend','<p role="alert">카드 등록창을 열 수 없습니다.</p>');}});</script>`}</main></body></html>`;
}
function portOnePage(session) {
  const r = session.registration, nonce = session.nonce;
  const callbackUrl = `${session.baseUrl}${STORE_PAYMENT_METHOD_REGISTRATION_CALLBACK_PATH}?sessionId=${encodeURIComponent(session.sessionId)}&nonce=${encodeURIComponent(nonce)}`;
  const request = { storeId: r.storeId, channelKey: r.channelKey, billingKeyMethod: "CARD", issueId: r.requestId,
    // Browser SDK Customer.customerId differs from REST Customer.id.
    issueName: "바디컨디셔너 구독 카드 등록", customer: { customerId: r.customerKey } };
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>구독 카드 등록</title>
<style nonce="${nonce}">body{font-family:system-ui,sans-serif;background:#f4f7fc;color:#183253;margin:0;padding:24px;line-height:1.65}main{max-width:560px;margin:6vh auto;background:white;padding:28px;border:1px solid #d9e4f4;border-radius:16px}button{font:inherit;min-height:44px;background:#175bd6;border:0;color:white;border-radius:8px;padding:12px 20px}button:disabled{opacity:.6}button:focus-visible{outline:3px solid #83b6ff;outline-offset:3px}.note{color:#52657c}</style></head>
<body><main><h1>구독 카드 등록</h1><p>PortOne의 카드 등록창에서 자동결제에 사용할 카드를 등록합니다.</p><p class="note">카드번호와 인증 정보는 결제대행사 창에서 입력합니다. 카드 등록 후 프로그램으로 돌아가 상품·금액·첫 결제일을 확인합니다.</p>${r.liveMode ? "" : '<p role="note"><strong>시험 채널</strong> — 운영 결제 등록이 아닙니다.</p>'}<button id="start" type="button">카드 등록창 열기</button><p id="status" role="status" aria-live="polite">카드 등록을 시작할 수 있습니다.</p></main>
<script src="https://cdn.portone.io/v2/browser-sdk.js"></script><script nonce="${nonce}">document.getElementById('start').addEventListener('click',async()=>{const button=document.getElementById('start'),status=document.getElementById('status');if(button.disabled)return;button.disabled=true;try{if(Date.now()>=${session.expiresAtMs})throw new Error();const result=await PortOne.requestIssueBillingKey(${scriptValue(request)});if(!result||result.code||!result.billingKey){status.textContent='카드 등록이 완료되지 않았습니다. 다시 시도하거나 프로그램으로 돌아가세요.';return;}const response=await fetch(${scriptValue(callbackUrl)},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({billingKey:result.billingKey}),credentials:'omit',redirect:'error'});if(!response.ok)throw new Error();const receipt=await response.json();if(!receipt.location)throw new Error();location.replace(receipt.location);}catch{status.textContent='카드 등록 결과를 확인하지 못했습니다. 프로그램에서 같은 등록 요청의 상태를 확인해 주세요.';}finally{button.disabled=false;}});</script></body></html>`;
}
async function readPortOneReceipt(request) {
  if (request.headers["content-type"] !== "application/json") fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID");
  let timer;
  const reading = (async () => { let length = 0; const chunks = []; for await (const chunk of request) { length += Buffer.byteLength(chunk); if (length > 2048) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID"); chunks.push(Buffer.from(chunk)); }
    try { const v = JSON.parse(Buffer.concat(chunks).toString("utf8")); if (!exact(v, ["billingKey"]) || !opaque(v.billingKey, 200)) throw new Error(); return v; } catch { fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID"); } })();
  try { return await Promise.race([reading, new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID"), { code: "HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID" })), 5000); })]); }
  finally { clearTimeout(timer); }
}

export function createStorePaymentMethodRegistrationBridge({ host = "127.0.0.1", getPort, now = Date.now, ttlMs = 10 * 60_000, getScope, confirmRegistration } = {}) {
  if (typeof getPort !== "function" || typeof getScope !== "function" || typeof confirmRegistration !== "function") fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_UNAVAILABLE");
  const sessions = new Map();
  const byRegistration = new Map();
  const currentBaseUrl = () => `http://${host}:${getPort()}`;
  const currentUrl = session => `${currentBaseUrl()}${STORE_PAYMENT_METHOD_REGISTRATION_PATH}?sessionId=${encodeURIComponent(session.sessionId)}&nonce=${encodeURIComponent(session.nonce)}`;
  const purge = () => {
    const at = now();
    let changed = false;
    for (const [id, session] of sessions) if (session.expiresAtMs <= at) { sessions.delete(id); byRegistration.delete(session.registrationBinding); changed = true; }
  };
  const requireScope = () => {
    const scope = getScope();
    if (!scope || !scope.realmId || !scope.storeId || !scope.deviceId || !scope.actorId || !scope.authorizationId || !Number.isSafeInteger(scope.generation)) {
      fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_AUTH_REQUIRED", "카드 등록을 계속하려면 현재 매장관리자 로그인이 필요합니다.", 401);
    }
    return scope;
  };
  const assertSessionScope = session => {
    const current = requireScope();
    if (scopeKey(current) !== session.scopeKey) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_SCOPE_CHANGED", "카드 등록 요청의 관리자·매장 범위가 바뀌었습니다.", 409);
    return current;
  };
  const publicState = session => ({ state: session.receipt ? "completed" : "opened", sessionId: session.sessionId, expiresAt: new Date(session.expiresAtMs).toISOString(), url: currentUrl(session), registration: publicRegistration(session.registration) });
  const start = request => {
    purge();
    const { registration, recoverOnly } = validateStartRequest(request), scope = requireScope();
    const binding = `${scopeKey(scope)}:${registrationKey(registration)}`;
    const existing = byRegistration.get(binding);
    if (existing) {
      const session = sessions.get(existing);
      if (session) {
        if (recoverOnly && !session.receipt) fail("HQ_STORE_PAYMENT_METHOD_REAUTHENTICATION_REQUIRED", "카드 등록 결과를 다시 확인할 수 없습니다.", 409);
        return publicState(session);
      }
    }
    if (recoverOnly) fail("HQ_STORE_PAYMENT_METHOD_REAUTHENTICATION_REQUIRED", "카드 등록 결과를 다시 확인할 수 없습니다.", 409);
    const sessionId = randomUUID().replaceAll("-", "") + randomBytes(8).toString("base64url");
    const nonce = randomBytes(24).toString("base64url");
    const baseUrl = currentBaseUrl();
    const session = { sessionId, nonce, baseUrl, scopeKey: scopeKey(scope), registrationBinding: binding, registration, receipt: null,
      createdAt: nowIso(now), expiresAtMs: now() + ttlMs, url: `${baseUrl}${STORE_PAYMENT_METHOD_REGISTRATION_PATH}?sessionId=${encodeURIComponent(sessionId)}&nonce=${encodeURIComponent(nonce)}` };
    sessions.set(sessionId, session); byRegistration.set(binding, sessionId);
    return publicState(session);
  };
  const confirm = async request => {
    purge();
    const { sessionId, requestId } = validateConfirmRequest(request), session = sessions.get(sessionId);
    if (!session || session.registration.requestId !== requestId) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_NOT_FOUND", "카드 등록 결과를 찾을 수 없습니다.", 404);
    assertSessionScope(session);
    if (!session.receipt) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_PENDING", "카드 등록 완료 결과를 기다리고 있습니다.", 409);
    const result = await confirmRegistration({ requestId, customerKey: session.receipt.customerKey,
      ...(session.registration.provider === "portone-billing" ? { provider: "portone-billing", billingKey: session.receipt.billingKey } : { authKey: session.receipt.authKey }), confirmed: true });
    sessions.delete(session.sessionId); byRegistration.delete(session.registrationBinding);
    session.receipt = null;
    return result;
  };
  const handleRpc = async request => request?.action === "start" ? start(request) : request?.action === "confirm" ? confirm(request) : fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID");
  const resultUrl = (session, result) => `${STORE_PAYMENT_METHOD_REGISTRATION_RESULT_PATH}?sessionId=${encodeURIComponent(session.sessionId)}&nonce=${encodeURIComponent(session.nonce)}&result=${encodeURIComponent(result)}`;
  const redirectResult = (response, session, result) => {
    response.writeHead(303, { "Location": resultUrl(session, result), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Content-Length": 0 });
    response.end();
    return true;
  };
  const resultPage = result => {
    const title = result === "completed" ? "카드 등록 결과가 PC에 보관되었습니다" : result === "conflict" ? "이미 다른 카드 등록 결과를 보관했습니다" : "카드 등록이 완료되지 않았습니다";
    const detail = result === "completed" ? "차팅 프로그램으로 돌아가 신청 창에서 계속 진행해주세요." : result === "conflict" ? "먼저 돌아온 카드 등록 결과를 보존했습니다. 차팅 프로그램으로 돌아가 상태를 확인해주세요." : "차팅 프로그램으로 돌아가 카드 등록 상태를 다시 확인해주세요.";
    return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${htmlEscape(title)}</title><body><h1>${htmlEscape(title)}</h1><p>${htmlEscape(detail)}</p></body></html>`;
  };
  const handleHttp = async (request, response) => {
    purge();
    const target = new URL(request.url, `http://${host}`);
    if (request.headers.host !== `${host}:${getPort()}`) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID", "카드 등록 반환 주소를 확인해주세요.", 403);
    if (request.method === "POST" && target.pathname === STORE_PAYMENT_METHOD_REGISTRATION_CALLBACK_PATH) {
      const session = sessions.get(target.searchParams.get("sessionId"));
      if (!session || target.searchParams.get("nonce") !== session.nonce || session.registration.provider !== "portone-billing") fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_NOT_FOUND", "카드 등록 세션을 찾을 수 없습니다.", 404);
      if (request.headers.origin !== currentBaseUrl()) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID", "카드 등록 반환 주소를 확인해주세요.", 403);
      assertSessionScope(session);
      const receipt = await readPortOneReceipt(request);
      purge(); assertSessionScope(session);
      if (sessions.get(session.sessionId) !== session) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_NOT_FOUND", "카드 등록 시간이 지났습니다.", 404);
      const conflict = session.receipt && session.receipt.billingKey !== receipt.billingKey;
      if (!session.receipt) session.receipt = { billingKey: receipt.billingKey, customerKey: session.registration.customerKey, receivedAt: nowIso(now) };
      const body = JSON.stringify({ location: resultUrl(session, conflict ? "conflict" : "completed") });
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Content-Length": Buffer.byteLength(body) }); response.end(body); return true;
    }
    if (request.method !== "GET") return false;
    if (target.pathname === STORE_PAYMENT_METHOD_REGISTRATION_PATH) {
      const session = sessions.get(target.searchParams.get("sessionId"));
      if (!session || target.searchParams.get("nonce") !== session.nonce) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_NOT_FOUND", "카드 등록 세션을 찾을 수 없습니다.", 404);
      assertSessionScope(session);
      session.baseUrl = currentBaseUrl();
      const body = page({ session });
      if (session.registration.provider === "portone-billing") {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Content-Length": Buffer.byteLength(body),
          "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${session.nonce}' https://cdn.portone.io; style-src 'nonce-${session.nonce}'; connect-src 'self' https://api.portone.io https://checkout-service.prod.iamport.co; frame-src https://checkout-service.prod.iamport.co https://*.portone.io https://*.kcp.co.kr; img-src data: https://cdn.portone.io; base-uri 'none'; object-src 'none'; frame-ancestors 'none'` }); response.end(body); return true;
      }
      const clientKey = session.registration.clientKey;
      const sdkGateway = !clientKey ? "" : clientKey.startsWith("test_ck") ? " https://apigw-sandbox.tosspayments.com" : " https://apigw.tosspayments.com";
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Permissions-Policy": "payment=()", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": `default-src 'self' https://js.tosspayments.com; script-src 'self' 'unsafe-inline' https://js.tosspayments.com; connect-src 'self' https://api.tosspayments.com${sdkGateway}; frame-ancestors 'none'`, "Content-Length": Buffer.byteLength(body) });
      response.end(body); return true;
    }
    if (target.pathname === STORE_PAYMENT_METHOD_REGISTRATION_CALLBACK_PATH) {
      const session = sessions.get(target.searchParams.get("sessionId"));
      if (!session || target.searchParams.get("nonce") !== session.nonce) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_NOT_FOUND", "카드 등록 세션을 찾을 수 없습니다.", 404);
      assertSessionScope(session);
      if (session.registration.provider === "portone-billing") fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID", "카드 등록 결과는 원래 창에서 확인해주세요.", 405);
      const customerKey = target.searchParams.get("customerKey"), authKey = target.searchParams.get("authKey"), code = target.searchParams.get("code");
      if (session.receipt) {
        if (customerKey === session.receipt.customerKey && authKey === session.receipt.authKey || code) return redirectResult(response, session, "completed");
        return redirectResult(response, session, "conflict");
      }
      if (code || !uuid(customerKey) || !opaque(authKey, 300) || customerKey !== session.registration.customerKey) return redirectResult(response, session, "cancelled");
      session.receipt = { customerKey, authKey, receivedAt: nowIso(now) };
      return redirectResult(response, session, "completed");
    }
    if (target.pathname === STORE_PAYMENT_METHOD_REGISTRATION_RESULT_PATH) {
      const session = sessions.get(target.searchParams.get("sessionId"));
      if (!session || target.searchParams.get("nonce") !== session.nonce) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_NOT_FOUND", "카드 등록 세션을 찾을 수 없습니다.", 404);
      assertSessionScope(session);
      const result = ["completed", "cancelled", "conflict"].includes(target.searchParams.get("result")) ? target.searchParams.get("result") : "cancelled";
      const body = resultPage(result);
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Content-Length": Buffer.byteLength(body) });
      response.end(body); return true;
    }
    return false;
  };
  const reset = () => { for (const session of sessions.values()) session.receipt = null; sessions.clear(); byRegistration.clear(); };
  return Object.freeze({ handleRpc, handleHttp, reset, _sessionCount: () => sessions.size });
}
