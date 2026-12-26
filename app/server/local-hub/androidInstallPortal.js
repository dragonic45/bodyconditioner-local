import { Buffer } from "node:buffer";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import qrcode from "qrcode-generator";
import { isPrivateDiscoveryIpv4 } from "./nearbyDiscoveryServer.js";

export const ANDROID_INSTALL_PORTAL_PORT = 43_185;
export const ANDROID_INSTALL_PORTAL_SESSION_MS = 10 * 60 * 1_000;

export const ANDROID_INSTALL_PORTAL_ERROR_CODES = Object.freeze({
  INVALID_HOST: "ANDROID_INSTALL_PORTAL_INVALID_HOST",
  INVALID_REQUEST: "ANDROID_INSTALL_PORTAL_INVALID_REQUEST",
  START_FAILED: "ANDROID_INSTALL_PORTAL_START_FAILED",
  UNAVAILABLE: "ANDROID_INSTALL_PORTAL_UNAVAILABLE",
});

class AndroidInstallPortalError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = "AndroidInstallPortalError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function htmlEscape(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;");
}

function safeTargets(hosts) {
  const values = (Array.isArray(hosts) ? hosts : [hosts]).map((value) => {
    const source = typeof value === "string" ? { host: value } : value;
    const host = String(source?.host ?? "").trim();
    const networkKind = String(source?.networkKind ?? "regular-lan").trim();
    const label = String(source?.label ?? (networkKind === "hotspot" ? "매장 전용 핫스폿" : "일반 매장 네트워크")).trim();
    return { host, networkKind, label };
  }).filter((target) => target.host);
  if (values.length < 1 || values.length > 3
      || new Set(values.map((target) => target.host)).size !== values.length
      || values.some((target) => target.host === "0.0.0.0" || !isPrivateDiscoveryIpv4(target.host)
        || !["regular-lan", "hotspot"].includes(target.networkKind) || !target.label || target.label.length > 40)
      || values.filter((target) => target.networkKind === "regular-lan").length > 2
      || values.filter((target) => target.networkKind === "hotspot").length > 1) {
    throw new AndroidInstallPortalError(
      ANDROID_INSTALL_PORTAL_ERROR_CODES.INVALID_HOST,
      "휴대폰 설치 페이지는 일반 LAN 최대 두 개와 핫스폿 한 개의 정확한 로컬 IPv4에서만 열 수 있습니다.",
    );
  }
  return values;
}

function qrDataUrl(payload) {
  const qr = qrcode(0, "L");
  qr.addData(payload, "Byte");
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 3, margin: 12, scalable: true })
    .replace("<svg ", "<svg shape-rendering=\"crispEdges\" ");
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

function noStoreHeaders(contentType) {
  return {
    "Content-Type": contentType,
    "Cache-Control": "no-store, max-age=0",
    "Pragma": "no-cache",
    "Expires": "0",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  };
}

function writeBody(response, method, statusCode, contentType, body, extraHeaders = {}) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body), "utf8");
  response.writeHead(statusCode, {
    ...noStoreHeaders(contentType),
    ...extraHeaders,
    "Content-Length": bytes.length,
  });
  response.end(method === "HEAD" ? undefined : bytes);
}

function notFound(response, method) {
  writeBody(response, method, 404, "text/plain; charset=utf-8", "not found");
}

function renderInstallPage({ manifest, token }) {
  const apkPath = `/install/${token}/app.apk`;
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>바디컨디셔너 앱 설치</title>
  <style>
    :root { color-scheme: light; font-family: "Noto Sans KR", "Malgun Gothic", system-ui, sans-serif; color: #09213d; background: #f2f7fc; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 18px; }
    main { width: min(560px, 100%); padding: 26px; border: 1px solid #cbdced; border-radius: 16px; background: white; box-shadow: 0 18px 48px rgba(9, 33, 61, .12); }
    .eyebrow { margin-bottom: 8px; color: #075ad7; font-size: 12px; font-weight: 800; letter-spacing: .12em; text-transform: uppercase; }
    h1 { margin: 0 0 10px; font-size: clamp(25px, 7vw, 34px); line-height: 1.2; }
    p, li { color: #4f657d; line-height: 1.65; }
    .version { margin: 20px 0; padding: 14px 16px; border: 1px solid #d5e4f2; border-radius: 12px; background: #f8fbfe; }
    .version strong { display: block; color: #123d6b; font-size: 19px; }
    a { display: flex; min-height: 54px; align-items: center; justify-content: center; padding: 12px 18px; border-radius: 12px; background: #075bd8; color: white; font-size: 17px; font-weight: 800; text-decoration: none; }
    ol { padding-left: 22px; }
    .notice { margin-top: 18px; padding: 13px 15px; border: 1px solid #f0cf89; border-radius: 10px; background: #fff8e8; color: #624b13; font-size: 13px; }
    small { display: block; margin-top: 12px; color: #71869c; line-height: 1.55; overflow-wrap: anywhere; }
  </style>
</head>
<body>
  <main>
    <div class="eyebrow">Body Conditioner</div>
    <h1>앱 설치 파일 받기</h1>
    <p>이 휴대폰에서 아래 버튼을 누른 뒤 Android의 설치 확인을 진행하세요. USB 케이블과 개발자 옵션은 필요하지 않습니다.</p>
    <div class="version"><strong>바디컨디셔너 ${htmlEscape(manifest.versionName)}</strong><span>Galaxy Fold · arm64 설치 파일</span></div>
    <a href="${apkPath}" download>설치 파일 다운로드</a>
    <ol>
      <li>다운로드가 끝나면 알림의 APK 파일을 엽니다.</li>
      <li>처음 한 번만 브라우저의 ‘알 수 없는 앱 설치’를 허용합니다.</li>
      <li>Android 설치 화면에서 ‘설치’를 누릅니다.</li>
    </ol>
    <p class="notice"><strong>10분 동안만 열리는 합성 데이터 데모 설치 페이지입니다.</strong><br>이 페이지는 고객정보·직원 PIN·차팅 데이터를 전송하거나 표시하지 않습니다.</p>
    <small>버전 코드 ${manifest.versionCode} · SHA-256 ${htmlEscape(manifest.sha256)}</small>
  </main>
</body>
</html>`;
}

function downloadFileName(versionName) {
  const version = String(versionName ?? "")
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .slice(0, 40) || "current";
  return `bodyconditioner-${version}-arm64.apk`;
}

function parseRange(header, totalBytes) {
  if (!header) return null;
  const match = String(header).match(/^bytes=(\d+)-(\d*)$/);
  if (!match) return false;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : totalBytes - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end >= totalBytes) return false;
  return { start, end };
}

function tokenMatches(provided, expected) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(provided) || typeof expected !== "string") return false;
  const left = Buffer.from(provided, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createAndroidInstallPortal({
  hosts,
  androidPackageService,
  port = ANDROID_INSTALL_PORTAL_PORT,
  sessionMs = ANDROID_INSTALL_PORTAL_SESSION_MS,
  now = () => new Date(),
  createToken = () => randomBytes(32).toString("base64url"),
} = {}) {
  const normalizedTargets = safeTargets(hosts);
  if (!androidPackageService?.artifact || !Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new AndroidInstallPortalError(
      ANDROID_INSTALL_PORTAL_ERROR_CODES.INVALID_REQUEST,
      "휴대폰 설치 페이지 설정이 올바르지 않습니다.",
    );
  }
  if (!Number.isFinite(sessionMs) || sessionMs < 30_000 || sessionMs > 30 * 60 * 1_000) {
    throw new AndroidInstallPortalError(
      ANDROID_INSTALL_PORTAL_ERROR_CODES.INVALID_REQUEST,
      "휴대폰 설치 페이지 유효시간이 올바르지 않습니다.",
    );
  }

  let boundServers = [];
  let bindPromise = null;
  let currentSession = null;
  let expiryTimer = null;
  let closed = false;
  let forceClosing = false;
  const networkSockets = new Set();

  function nowMs() {
    const value = typeof now === "function" ? now() : now;
    const millis = value instanceof Date ? value.getTime() : Date.parse(value);
    return Number.isFinite(millis) ? millis : Date.now();
  }

  function clearSession() {
    currentSession = null;
    if (expiryTimer) clearTimeout(expiryTimer);
    expiryTimer = null;
  }

  function activeSession() {
    if (currentSession && currentSession.expiresAtMs <= nowMs()) clearSession();
    return currentSession;
  }

  function requestHandler(request, response) {
    try {
      if (request.method !== "GET" && request.method !== "HEAD") {
        notFound(response, request.method);
        return;
      }
      if (Buffer.byteLength(request.url ?? "", "utf8") > 512) {
        notFound(response, request.method);
        return;
      }
      const url = new URL(request.url ?? "/", "http://local.invalid");
      const match = url.pathname.match(/^\/install\/([A-Za-z0-9_-]{43})(\/app\.apk)?$/);
      const session = activeSession();
      if (!match || !session || !tokenMatches(match[1], session.token)) {
        notFound(response, request.method);
        return;
      }
      if (!match[2]) {
        if (request.method === "GET") {
          const target = session.targets.find((item) => item.host === request.socket.localAddress);
          if (target) {
            target.pageRequests = Math.min(1_000_000, target.pageRequests + 1);
            target.lastPageRequestAt = new Date(nowMs()).toISOString();
          }
        }
        writeBody(response, request.method, 200, "text/html; charset=utf-8", session.html);
        return;
      }
      const range = parseRange(request.headers.range, session.apkBytes.length);
      if (range === false) {
        writeBody(response, request.method, 416, "text/plain; charset=utf-8", "range not satisfiable", {
          "Content-Range": `bytes */${session.apkBytes.length}`,
        });
        return;
      }
      const start = range?.start ?? 0;
      const end = range?.end ?? session.apkBytes.length - 1;
      const body = session.apkBytes.subarray(start, end + 1);
      if (request.method === "GET") session.downloadRequests += 1;
      writeBody(response, request.method, range ? 206 : 200, "application/vnd.android.package-archive", body, {
        "Accept-Ranges": "bytes",
        "Content-Disposition": `attachment; filename="${downloadFileName(session.manifest.versionName)}"`,
        ...(range ? { "Content-Range": `bytes ${start}-${end}/${session.apkBytes.length}` } : {}),
      });
    } catch {
      notFound(response, request.method);
    }
  }

  async function ensureBound() {
    if (closed) throw new AndroidInstallPortalError(ANDROID_INSTALL_PORTAL_ERROR_CODES.UNAVAILABLE, "휴대폰 설치 페이지가 종료되었습니다.", 503);
    if (boundServers.length) return boundServers;
    if (bindPromise) return bindPromise;
    bindPromise = (async () => {
      const started = [];
      try {
        for (const target of normalizedTargets) {
          const { host } = target;
          const server = createServer(requestHandler);
          server.on("connection", (socket) => {
            networkSockets.add(socket);
            socket.once("close", () => networkSockets.delete(socket));
            if (forceClosing) socket.destroy();
          });
          await new Promise((resolve, reject) => {
            server.once("error", reject);
            server.listen(port, host, () => {
              server.off("error", reject);
              resolve();
            });
          });
          const address = server.address();
          started.push({ server, ...target, port: address.port });
        }
        boundServers = started;
        return boundServers;
      } catch {
        await Promise.allSettled(started.map(({ server }) => new Promise((resolve) => server.close(resolve))));
        throw new AndroidInstallPortalError(
          ANDROID_INSTALL_PORTAL_ERROR_CODES.START_FAILED,
          "로컬 설치 페이지를 열지 못했습니다. PC 방화벽과 매장 네트워크를 확인해주세요.",
          503,
        );
      } finally {
        bindPromise = null;
      }
    })();
    return bindPromise;
  }

  function publicSession(session) {
    if (!session) return {
      ok: true,
      active: false,
      networkReadiness: {
        pcServicesReady: boundServers.length === normalizedTargets.length,
        phoneReachability: "unverified",
        externalRemoteAccess: false,
      },
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
    };
    return {
      ok: true,
      active: true,
      expiresAt: new Date(session.expiresAtMs).toISOString(),
      packageId: session.manifest.packageId,
      versionName: session.manifest.versionName,
      versionCode: session.manifest.versionCode,
      downloadRequests: session.downloadRequests,
      bytes: session.manifest.bytes,
      sha256: session.manifest.sha256,
      targets: session.targets.map((target) => ({ ...target })),
      networkReadiness: {
        pcServicesReady: true,
        phoneReachability: "unverified",
        externalRemoteAccess: false,
      },
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
    };
  }

  async function openSession() {
    const [bindings, artifact] = await Promise.all([ensureBound(), Promise.resolve().then(() => androidPackageService.artifact())]);
    if (closed) {
      throw new AndroidInstallPortalError(ANDROID_INSTALL_PORTAL_ERROR_CODES.UNAVAILABLE, "휴대폰 설치 페이지가 종료되었습니다.", 503);
    }
    clearSession();
    const token = String(createToken());
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new AndroidInstallPortalError(ANDROID_INSTALL_PORTAL_ERROR_CODES.INVALID_REQUEST, "설치 링크를 만들지 못했습니다.");
    }
    const expiresAtMs = nowMs() + sessionMs;
    const kindIndexes = { "regular-lan": 0, hotspot: 0 };
    const targets = bindings.map(({ host, port: boundPort, networkKind, label }) => {
      kindIndexes[networkKind] += 1;
      const url = `http://${host}:${boundPort}/install/${token}`;
      return {
        id: networkKind === "hotspot" ? "hotspot" : `regular-lan-${kindIndexes[networkKind]}`,
        label,
        networkKind,
        host,
        url,
        qrImageDataUrl: qrDataUrl(url),
        pageRequests: 0,
        lastPageRequestAt: null,
      };
    });
    currentSession = {
      token,
      expiresAtMs,
      manifest: artifact.manifest,
      apkBytes: artifact.apkBytes,
      targets,
      html: renderInstallPage({ manifest: artifact.manifest, token }),
      downloadRequests: 0,
    };
    expiryTimer = setTimeout(clearSession, sessionMs);
    expiryTimer.unref?.();
    return publicSession(currentSession);
  }

  function status() {
    return publicSession(activeSession());
  }

  function closeSession() {
    clearSession();
    return status();
  }

  async function close({ force = false } = {}) {
    closed = true;
    if (force) {
      forceClosing = true;
      for (const socket of networkSockets) socket.destroy();
    }
    clearSession();
    if (bindPromise) await bindPromise.catch(() => {});
    const closing = boundServers;
    boundServers = [];
    await Promise.all(closing.map(({ server }) => new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    })));
  }

  return Object.freeze({ openSession, status, closeSession, close });
}

export { AndroidInstallPortalError };
