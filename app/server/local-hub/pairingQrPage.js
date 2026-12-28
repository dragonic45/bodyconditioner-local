import { spawn } from "node:child_process";
import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import qrcode from "qrcode-generator";

const LOOPBACK_HOST = "127.0.0.1";
export const DESKTOP_PAIRING_QR_PORT = 43_182;
export const DESKTOP_PAIRING_QR_PATH = "/desktop-pairing.svg";
export const DESKTOP_PAIRING_BOOTSTRAP_PATH = "/desktop-pairing.json";
export const DESKTOP_NEARBY_BOOTSTRAP_PATH = "/desktop-nearby.json";
export const DESKTOP_PAIRING_STATUS_PATH = "/desktop-pairing-status.json";
export const STORE_NETWORK_PAIRING_PREFIX = "bc-edge-v1.";
const DESKTOP_PAIRING_QR_MARKER = "synthetic-v1";
const QR_CELL_SIZE = 1;
const QR_QUIET_ZONE_MODULES = 4;
const DEFAULT_REFRESH_WINDOW_MS = 60_000;

function htmlEscape(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;");
}

function noStoreHeaders(contentType) {
  return {
    "Content-Type": contentType,
    "Cache-Control": "no-store, max-age=0",
    "Pragma": "no-cache",
    "Expires": "0",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  };
}

function createQrSvg(payload) {
  const qr = qrcode(0, "L");
  qr.addData(payload, "Byte");
  qr.make();
  return qr.createSvgTag({
    cellSize: QR_CELL_SIZE,
    margin: QR_CELL_SIZE * QR_QUIET_ZONE_MODULES,
    scalable: true,
  }).replace("<svg ", "<svg shape-rendering=\"crispEdges\" ");
}

export function createStoreNetworkPairingBootstrap(pairingBootstrap, storeWifi = null) {
  const pairing = String(pairingBootstrap ?? "").trim();
  if (!storeWifi) return pairing;
  const ssid = String(storeWifi.ssid ?? "").trim();
  const passphrase = String(storeWifi.passphrase ?? "");
  if (!ssid || Buffer.byteLength(ssid, "utf8") > 32) {
    throw new TypeError("매장 전용망 이름은 UTF-8 32 bytes 이하여야 합니다.");
  }
  if (passphrase.length < 8 || passphrase.length > 63 || !/^[\x20-\x7e]+$/.test(passphrase)) {
    throw new TypeError("매장 전용망 보안값은 ASCII 8~63자여야 합니다.");
  }
  if (!pairing.startsWith("bc-pair-v2.")) {
    throw new TypeError("매장 전용망 연결 QR은 compact v2 bootstrap이 필요합니다.");
  }
  return `${STORE_NETWORK_PAIRING_PREFIX}${Buffer.from(ssid, "utf8").toString("base64url")}.${Buffer.from(passphrase, "utf8").toString("base64url")}.${pairing.slice("bc-pair-v2.".length)}`;
}

function isExpired(expiresAt, now = Date.now()) {
  const expiresAtMs = Date.parse(expiresAt);
  return Number.isFinite(expiresAtMs) && expiresAtMs <= now;
}

function msUntilExpiry(expiresAt, now = Date.now()) {
  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs)) return 0;
  return expiresAtMs - now;
}

function writeResponse(response, statusCode, contentType, body, extraHeaders = {}) {
  response.writeHead(statusCode, {
    ...noStoreHeaders(contentType),
    ...extraHeaders,
    "Content-Length": Buffer.byteLength(body),
  });
  response.end(body);
}

function notFound(response) {
  writeResponse(response, 404, "text/plain; charset=utf-8", "not found");
}

function pairingFailureStatus(errorCode) {
  if (errorCode === "AUTH_REQUIRED") return 401;
  if (errorCode === "ROLE_NOT_ALLOWED") return 403;
  return 503;
}

function pairingFailureResponse(response, url, error) {
  const errorCode = String(error?.code ?? error?.errorCode ?? "PAIRING_QR_UNAVAILABLE");
  const statusCode = pairingFailureStatus(errorCode);
  if (url.pathname === DESKTOP_PAIRING_QR_PATH) {
    writeResponse(response, statusCode, "text/plain; charset=utf-8", "pairing qr unavailable", {
      "X-Body-Conditioner-Pairing-QR": DESKTOP_PAIRING_QR_MARKER,
      "X-Body-Conditioner-Pairing-Error-Code": errorCode,
    });
    return;
  }
  if (url.pathname === DESKTOP_PAIRING_BOOTSTRAP_PATH || url.pathname === DESKTOP_NEARBY_BOOTSTRAP_PATH) {
    const markerHeader = url.pathname === DESKTOP_PAIRING_BOOTSTRAP_PATH
      ? "X-Body-Conditioner-Pairing-Bootstrap"
      : "X-Body-Conditioner-Nearby-Bootstrap";
    writeResponse(response, statusCode, "application/json; charset=utf-8", JSON.stringify({ errorCode }), {
      [markerHeader]: DESKTOP_PAIRING_QR_MARKER,
      "X-Body-Conditioner-Pairing-Error-Code": errorCode,
    });
    return;
  }
  writeResponse(response, statusCode, "text/plain; charset=utf-8", "pairing qr unavailable");
}

function renderPage({ expiresAt, hubEndpoint, qrPath, localAssigned }) {
  const expired = isExpired(expiresAt);
  const statusText = expired ? "만료됨" : "대기 중";
  const body = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta http-equiv="refresh" content="5">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>바디컨디셔너 Fold 연결 QR</title>
  <style>
    :root { color-scheme: light; font-family: "Noto Sans KR", "Malgun Gothic", system-ui, sans-serif; color: #09213d; background: #f4f8fc; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; box-sizing: border-box; }
    main { width: min(720px, 100%); background: #fff; border: 1px solid #cbdced; border-radius: 8px; box-shadow: 0 18px 48px rgba(9, 33, 61, 0.12); padding: 28px; box-sizing: border-box; }
    .eyebrow { font-size: 12px; font-weight: 800; letter-spacing: 0.12em; color: #115ad8; text-transform: uppercase; margin-bottom: 8px; }
    h1 { font-size: 28px; line-height: 1.25; margin: 0 0 10px; }
    p { margin: 0; color: #51657d; line-height: 1.65; }
    .grid { display: grid; grid-template-columns: minmax(260px, 360px) 1fr; gap: 24px; align-items: center; margin-top: 24px; }
    .qr { display: grid; place-items: center; min-height: 320px; border: 1px solid #d7e4f1; border-radius: 8px; background: #fafdff; padding: 18px; }
    .qr img { width: min(100%, 320px); height: auto; display: block; }
    .expired { font-weight: 800; color: #b42318; }
    dl { display: grid; gap: 12px; margin: 0; }
    dt { font-size: 12px; color: #6a7e96; }
    dd { margin: 4px 0 0; font-weight: 800; overflow-wrap: anywhere; }
    .notice { margin-top: 20px; padding: 14px 16px; border: 1px solid #f4cf85; background: #fff8e8; border-radius: 8px; color: #664d03; }
    @media (max-width: 720px) {
      body { padding: 12px; }
      main { padding: 18px; }
      h1 { font-size: 22px; }
      .grid { grid-template-columns: 1fr; }
      .qr { min-height: 260px; }
    }
  </style>
</head>
<body>
  <main>
    <div class="eyebrow">Body Conditioner Pairing</div>
    <h1>Fold 앱에서 이 QR을 스캔하세요</h1>
    <p>Fold 앱에서 <strong>PC 연결 QR 스캔</strong>을 누르고 이 화면을 맞춘 뒤, Android 연결 창에서 <strong>연결</strong>을 한 번 누르세요.</p>
    <section class="grid" aria-label="페어링 QR">
      <div class="qr">${expired ? "<span class=\"expired\">QR이 만료되었습니다. 허브를 다시 실행하세요.</span>" : `<img src="${qrPath}" alt="Fold 앱 연결 QR">`}</div>
      <dl>
        <div>
          <dt>상태</dt>
          <dd>${statusText}${expired ? "" : " · 자동 갱신"}</dd>
        </div>
        <div>
          <dt>허브 주소</dt>
          <dd>${htmlEscape(hubEndpoint)}</dd>
        </div>
        <div>
          <dt>만료 시각</dt>
          <dd>${htmlEscape(expiresAt)}</dd>
        </div>
      </dl>
    </section>
    <p class="notice">${localAssigned
      ? "등록할 매장 기기에서만 스캔하세요. 직원 차팅은 기기 화면 잠금과 직원 본인의 PIN이 필요합니다."
      : "이 화면은 합성 데이터 데모 전용입니다. 실고객 이름, 전화번호, 상담, 사진, 차팅 기록을 입력하지 마세요."}</p>
  </main>
</body>
</html>`;
  return body;
}

function normalizePairingSnapshot({ pairingBootstrap, expiresAt, hubEndpoint, networkKind = "regular-lan", endpointLabel }, fallbackEndpoint) {
  const payload = String(pairingBootstrap ?? "").trim();
  const expiry = String(expiresAt ?? "").trim();
  const endpoint = String(hubEndpoint ?? fallbackEndpoint ?? "").trim();
  if (!payload || !expiry || !endpoint) {
    throw new TypeError("QR 페이지에는 pairingBootstrap, expiresAt, hubEndpoint가 필요합니다.");
  }
  const normalizedNetworkKind = String(networkKind ?? "regular-lan").trim();
  if (!["regular-lan", "hotspot"].includes(normalizedNetworkKind)) {
    throw new TypeError("QR 연결 대상 네트워크 종류가 올바르지 않습니다.");
  }
  return {
    pairingBootstrap: payload,
    expiresAt: expiry,
    hubEndpoint: endpoint,
    networkKind: normalizedNetworkKind,
    endpointLabel: String(endpointLabel ?? (normalizedNetworkKind === "hotspot" ? "매장 전용 핫스폿" : "일반 매장 네트워크")).trim(),
    // The desktop QR always represents the current regular pairing endpoint.
    // Store-network credentials belong only to the explicit BLE/GATT fallback.
    svg: createQrSvg(payload),
    qrPath: `/pairing-${randomBytes(8).toString("hex")}.svg`,
  };
}

function nearbySpkiPrefix(pairingBootstrap) {
  const prefix = "bc-pair-v2.";
  if (!String(pairingBootstrap).startsWith(prefix)) {
    throw new TypeError("Bluetooth 근거리 연결은 compact v2 bootstrap이 필요합니다.");
  }
  let digest;
  try {
    const compact = JSON.parse(Buffer.from(String(pairingBootstrap).slice(prefix.length), "base64url").toString("utf8"));
    digest = Buffer.from(String(compact?.s ?? ""), "base64url");
  } catch {
    throw new TypeError("Bluetooth 근거리 연결의 인증서 식별자를 읽을 수 없습니다.");
  }
  if (digest.length !== 32) {
    throw new TypeError("Bluetooth 근거리 연결의 인증서 식별자가 올바르지 않습니다.");
  }
  return digest.subarray(0, 8).toString("hex");
}

export async function startPairingQrPage({
  localAssigned = false,
  pairingBootstrap,
  expiresAt,
  hubEndpoint,
  networkKind,
  endpointLabel,
  port = 0,
  createPairingSnapshot = null,
  authorizePairingAccess = null,
  registerNearbyBootstrap = null,
  storeWifi = null,
  refreshWindowMs = DEFAULT_REFRESH_WINDOW_MS,
} = {}) {
  const canRefresh = typeof createPairingSnapshot === "function";
  const authorizeAccess = typeof authorizePairingAccess === "function"
    ? authorizePairingAccess
    : () => true;
  let current = pairingBootstrap || expiresAt || hubEndpoint
    ? normalizePairingSnapshot({ pairingBootstrap, expiresAt, hubEndpoint, networkKind, endpointLabel }, null)
    : null;
  if (!current && !canRefresh) {
    throw new TypeError("QR 페이지에는 초기 snapshot 또는 createPairingSnapshot이 필요합니다.");
  }
  let refreshPromise = null;
  const servedSnapshots = new Map(current ? [[current.qrPath, current]] : []);

  async function refreshSnapshot({ force = false } = {}) {
    if (!canRefresh) return current;
    if (current && !force && msUntilExpiry(current.expiresAt) > refreshWindowMs) return current;
    if (refreshPromise) return refreshPromise;
    refreshPromise = Promise.resolve()
      .then(() => createPairingSnapshot())
      .then((next) => {
        current = normalizePairingSnapshot(next, current?.hubEndpoint);
        servedSnapshots.set(current.qrPath, current);
        for (const [path, snapshot] of servedSnapshots) {
          if (path !== current.qrPath && isExpired(snapshot.expiresAt)) {
            servedSnapshots.delete(path);
          }
        }
        return current;
      })
      .finally(() => {
        refreshPromise = null;
      });
    return refreshPromise;
  }

  const server = createServer((request, response) => {
    void (async () => {
    const url = new URL(request.url ?? "/", `http://${LOOPBACK_HOST}`);
    if (request.method !== "GET") {
      notFound(response);
      return;
    }
    if (url.pathname === "/" || url.pathname === "/pair") {
      await authorizeAccess();
      const snapshot = await refreshSnapshot();
      writeResponse(response, 200, "text/html; charset=utf-8", renderPage({
        expiresAt: snapshot.expiresAt,
        hubEndpoint: snapshot.hubEndpoint,
        qrPath: snapshot.qrPath, localAssigned,
      }), { "Refresh": "5" });
      return;
    }
    if (url.pathname === DESKTOP_PAIRING_STATUS_PATH) {
      writeResponse(response, 200, "application/json; charset=utf-8", JSON.stringify({
        ready: true,
        pairingOfferActive: Boolean(current && !isExpired(current.expiresAt)),
        syntheticDataOnly: true,
        realCustomerDataAllowed: false,
      }), {
        "X-Body-Conditioner-Pairing-Service": DESKTOP_PAIRING_QR_MARKER,
      });
      return;
    }
    if (servedSnapshots.has(url.pathname)) {
      await authorizeAccess();
      const snapshot = servedSnapshots.get(url.pathname);
      if (isExpired(snapshot.expiresAt)) {
        writeResponse(response, 410, "text/plain; charset=utf-8", "expired");
        return;
      }
      writeResponse(response, 200, "image/svg+xml; charset=utf-8", snapshot.svg);
      return;
    }
    if (url.pathname === DESKTOP_PAIRING_QR_PATH) {
      await authorizeAccess();
      const snapshot = await refreshSnapshot({ force: url.searchParams.get("refresh") === "1" });
      const desktopHeaders = {
        "X-Body-Conditioner-Pairing-QR": DESKTOP_PAIRING_QR_MARKER,
        "X-Body-Conditioner-Pairing-Expires-At": snapshot.expiresAt,
        "X-Body-Conditioner-Hub-Endpoint": snapshot.hubEndpoint,
        "X-Body-Conditioner-Network-Kind": snapshot.networkKind,
        "X-Body-Conditioner-Store-Network": "not-included",
      };
      if (isExpired(snapshot.expiresAt)) {
        writeResponse(response, 410, "text/plain; charset=utf-8", "expired", desktopHeaders);
        return;
      }
      writeResponse(response, 200, "image/svg+xml; charset=utf-8", snapshot.svg, desktopHeaders);
      return;
    }
    if (url.pathname === DESKTOP_PAIRING_BOOTSTRAP_PATH) {
      await authorizeAccess();
      const snapshot = await refreshSnapshot({ force: url.searchParams.get("refresh") === "1" });
      const desktopHeaders = {
        "X-Body-Conditioner-Pairing-Bootstrap": DESKTOP_PAIRING_QR_MARKER,
      };
      if (isExpired(snapshot.expiresAt)) {
        writeResponse(response, 410, "application/json; charset=utf-8", JSON.stringify({ errorCode: "PAIRING_CODE_EXPIRED" }), desktopHeaders);
        return;
      }
      writeResponse(response, 200, "application/json; charset=utf-8", JSON.stringify({
        pairingBootstrap: snapshot.pairingBootstrap,
        expiresAt: snapshot.expiresAt,
        hubEndpoint: snapshot.hubEndpoint,
        networkKind: snapshot.networkKind,
        endpointLabel: snapshot.endpointLabel,
        syntheticDataOnly: true,
        realCustomerDataAllowed: false,
      }), desktopHeaders);
      return;
    }
    if (url.pathname === DESKTOP_NEARBY_BOOTSTRAP_PATH) {
      await authorizeAccess();
      if (typeof registerNearbyBootstrap !== "function") {
        writeResponse(response, 503, "application/json; charset=utf-8", JSON.stringify({ errorCode: "NEARBY_UNAVAILABLE" }), {
          "X-Body-Conditioner-Nearby-Bootstrap": DESKTOP_PAIRING_QR_MARKER,
        });
        return;
      }
      const snapshot = await refreshSnapshot({ force: url.searchParams.get("refresh") === "1" });
      const token = randomBytes(8).toString("hex");
      const spkiPrefix = nearbySpkiPrefix(snapshot.pairingBootstrap);
      const registered = await registerNearbyBootstrap({
        token,
        pairingBootstrap: snapshot.pairingBootstrap,
        expiresAt: snapshot.expiresAt,
      });
      writeResponse(response, 200, "application/json; charset=utf-8", JSON.stringify({
        token: registered.token,
        spkiPrefix,
        expiresAt: registered.expiresAt,
        syntheticDataOnly: true,
        realCustomerDataAllowed: false,
      }), {
        "X-Body-Conditioner-Nearby-Bootstrap": DESKTOP_PAIRING_QR_MARKER,
      });
      return;
    }
    notFound(response);
    })().catch((error) => {
      pairingFailureResponse(response, new URL(request.url ?? "/", `http://${LOOPBACK_HOST}`), error);
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, LOOPBACK_HOST, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const url = `http://${LOOPBACK_HOST}:${address.port}/pair`;
  return {
    url,
    host: LOOPBACK_HOST,
    port: address.port,
    expiresAt: current?.expiresAt ?? null,
    refresh: () => refreshSnapshot({ force: true }),
    close: () => new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
    }),
  };
}

export function openPairingQrPage(url) {
  const value = String(url ?? "").trim();
  if (!value || process.platform !== "win32") return false;
  const child = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", value], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  return true;
}
