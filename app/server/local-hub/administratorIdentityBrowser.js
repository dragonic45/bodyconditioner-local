import { randomBytes } from "node:crypto";
import { directoryId } from "../../src/domain/headquartersDirectory.js";

export const ADMINISTRATOR_IDENTITY_BROWSER_PATH = "/desktop/v1/administrator-identity/verify";
const fail = code => { throw Object.assign(new Error(code), { code, statusCode: 409 }); };
const opaque = (value, max = 256) => typeof value === "string" && value.length > 0 && value.length <= max
  && !/[\u0000-\u001f\u007f]/u.test(value);
const loopbacks = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function checkedPending(pending) {
  const fields = ["identityVerificationId", "storeId", "channelKey", "customData", "expiresAt"];
  if (!pending || typeof pending !== "object" || Array.isArray(pending)
    || Object.keys(pending).sort().join() !== fields.sort().join()
    || !/^[A-Za-z0-9]{1,40}$/u.test(pending.identityVerificationId ?? "")
    || !opaque(pending.storeId) || !opaque(pending.channelKey) || !opaque(pending.customData, 4096)
    || typeof pending.expiresAt !== "string" || !Number.isFinite(Date.parse(pending.expiresAt)))
    fail("HQ_ADMIN_IDENTITY_BROWSER_INVALID");
  return structuredClone(pending);
}

function identityPage(pending, nonce) {
  const input = JSON.stringify({ storeId: pending.storeId, channelKey: pending.channelKey,
    identityVerificationId: pending.identityVerificationId, customData: pending.customData })
    .replace(/[<>&\u2028\u2029]/gu, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>관리자 휴대전화 본인확인</title>
<style nonce="${nonce}">*{box-sizing:border-box}body{margin:0;background:#f4f7fc;color:#173453;font-family:system-ui,sans-serif;line-height:1.7;word-break:keep-all}main{max-width:38rem;margin:8vh auto;padding:2rem;background:white;border:1px solid #dce6f3;border-radius:1rem}h1{font-size:1.5rem;line-height:1.4}p{overflow-wrap:anywhere}.eyebrow{color:#526880;font-size:.9rem}button{min-height:44px;border:0;border-radius:.6rem;padding:.8rem 1.2rem;background:#175ed9;color:white;font:inherit;font-weight:700;cursor:pointer}button:disabled{opacity:.65;cursor:wait}button:focus-visible{outline:3px solid #102f58;outline-offset:4px}.status{margin-top:1.4rem;padding:1rem;background:#edf4ff;border-radius:.6rem}@media(max-width:600px){main{margin:1rem;padding:1.25rem}button{width:100%}}</style></head><body><main>
<p class="eyebrow">바디컨디셔너 · 관리자 계정</p><h1>휴대전화로 본인을 확인합니다</h1>
<p>본인 명의의 휴대전화로 확인해주세요. 인증을 마친 뒤 차팅 프로그램에서 계정 연결·복구를 이어갑니다.</p>
<button id="start" type="button">휴대전화 본인확인 시작</button>
<p id="status" class="status" role="status" aria-live="polite">인증을 마친 뒤 프로그램의 ‘본인확인 결과 확인’을 눌러주세요. 이 창만으로 PIN이나 계정이 바뀌지는 않습니다.</p>
</main><script src="https://cdn.portone.io/v2/browser-sdk.js"></script><script nonce="${nonce}">
document.getElementById('start').addEventListener('click',async()=>{const button=document.getElementById('start'),status=document.getElementById('status');if(button.disabled)return;if(Date.now()>=${Date.parse(pending.expiresAt)}){button.disabled=true;status.textContent='본인확인 시간이 지났습니다. 프로그램으로 돌아가 같은 요청의 상태를 확인해주세요.';return;}button.disabled=true;let waiting=true;const waitTimer=setTimeout(()=>{if(waiting)status.textContent='인증 결과를 기다리고 있습니다. 인증창이 보이지 않으면 차팅 프로그램으로 돌아가 같은 요청의 결과를 확인해주세요.';},20000);try{const result=await PortOne.requestIdentityVerification(${input});status.textContent=result?.code?'본인확인이 완료되지 않았습니다. 프로그램으로 돌아가 같은 요청의 결과를 확인해주세요.':'프로그램으로 돌아가 본인확인 결과 확인을 눌러주세요. 서버가 확인한 뒤 다음 단계를 진행합니다.';}catch{status.textContent='본인확인 창을 열지 못했습니다. 프로그램으로 돌아가 같은 요청의 결과를 확인해주세요.';}finally{waiting=false;clearTimeout(waitTimer);button.disabled=false;}});
</script></body></html>`;
}

// The native bridge supplies a server-checked pending request. This page starts
// the provider UI only; neither its return value nor this token grants recovery.
export function createAdministratorIdentityBrowser({ getPort, getGeneration = () => 0, now = Date.now } = {}) {
  if (typeof getPort !== "function" || typeof getGeneration !== "function" || typeof now !== "function")
    fail("HQ_ADMIN_IDENTITY_BROWSER_CONFIG_INVALID");
  let session = null;
  const clock = () => {
    const value = Number(now());
    if (!Number.isFinite(value)) fail("HQ_ADMIN_IDENTITY_BROWSER_CONFIG_INVALID");
    return value;
  };
  const port = () => {
    const value = getPort();
    if (!Number.isInteger(value) || value < 1 || value > 65535) fail("HQ_ADMIN_IDENTITY_BROWSER_CONFIG_INVALID");
    return value;
  };
  return Object.freeze({
    open({ requestId, requestHash, pending } = {}) {
      if (!directoryId(requestId) || !/^[a-f0-9]{64}$/u.test(requestHash ?? "")) fail("HQ_ADMIN_IDENTITY_BROWSER_INVALID");
      const checked = checkedPending(pending), observedAt = clock(), expiresAt = Math.min(Date.parse(checked.expiresAt), observedAt + 10 * 60000);
      if (expiresAt <= observedAt) fail("HQ_ADMIN_IDENTITY_BROWSER_EXPIRED");
      session = { requestId, requestHash, pending: checked, token: randomBytes(32).toString("base64url"),
        generation: getGeneration(), port: port(), expiresAt, issuedAt: observedAt };
      return { nativeOpenUrl: `http://127.0.0.1:${session.port}${ADMINISTRATOR_IDENTITY_BROWSER_PATH}?token=${session.token}` };
    },
    invalidate() { session = null; },
    async handleHttp(request, response) {
      let url;
      try { url = new URL(request.url, `http://127.0.0.1:${port()}`); }
      catch { return false; }
      if (url.pathname !== ADMINISTRATOR_IDENTITY_BROWSER_PATH) return false;
      const observedAt = clock(), expected = session;
      if (!expected || request.method !== "GET" || request.headers?.host !== `127.0.0.1:${expected.port}`
        || url.origin !== `http://127.0.0.1:${expected.port}` || url.hash || request.headers?.origin
        || !loopbacks.has(request.socket?.remoteAddress)
        || request.headers?.["sec-fetch-site"] && !["none", "same-origin"].includes(request.headers["sec-fetch-site"])
        || [...url.searchParams.keys()].join() !== "token" || expected.token !== url.searchParams.get("token")
        || expected.port !== port() || expected.expiresAt <= observedAt || observedAt < expected.issuedAt
        || expected.generation !== getGeneration()) fail("HQ_ADMIN_IDENTITY_BROWSER_EXPIRED");
      // One browser navigation consumes only this local page token. Reopening
      // from the app uses the same provider request, not a fresh paid request.
      session = null;
      const nonce = randomBytes(20).toString("base64"), body = identityPage({ ...expected.pending, expiresAt: new Date(expected.expiresAt).toISOString() }, nonce);
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Content-Length": Buffer.byteLength(body),
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}' https://cdn.portone.io; style-src 'nonce-${nonce}'; connect-src https://api.portone.io https://checkout-service.prod.iamport.co; frame-src https://*.portone.io https://*.kcp.co.kr https://*.danal.co.kr https://*.inicis.com; img-src data: https://cdn.portone.io; base-uri 'none'; object-src 'none'; frame-ancestors 'none'` });
      response.end(body); return true;
    },
  });
}
