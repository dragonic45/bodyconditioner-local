import { randomBytes, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describeLocalRecoveryConfiguration, inspectLocalRecoveryConfiguration } from "./localRecoveryConfiguration.mjs";

const ASSETS = resolve(dirname(fileURLToPath(import.meta.url)), "../recovery-helper-ui");
const STATIC = Object.freeze({ "/": ["index.html", "text/html; charset=utf-8"], "/app.js": ["app.js", "text/javascript; charset=utf-8"], "/style.css": ["style.css", "text/css; charset=utf-8"] });
const APP_NAME = "bodyconditioner-charting-local.exe";
const MAX_REQUEST = 128;
const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

// The client never supplies a path or argument. Opening another installed
// edition, an arbitrary executable, shortcut, URL or shell is not an action.
async function managedApp(runtimeRoot, appPath) {
  if (typeof appPath !== "string" || !isAbsolute(appPath) || !isAbsolute(runtimeRoot)) return false;
  const root = resolve(runtimeRoot), app = resolve(appPath);
  if (basename(root) !== "paired-hub" || basename(app).toLowerCase() !== APP_NAME || !samePath(dirname(root), dirname(app))) return false;
  try {
    for (const [path, directory] of [[dirname(root), true], [root, true], [app, false]]) {
      const info = await lstat(path);
      if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile()) || !samePath(await realpath(path), path)) return false;
    }
    return true;
  } catch { return false; }
}

async function launchInstalledApp(appPath) {
  if (process.platform !== "win32") throw new Error("APP_OPEN_UNAVAILABLE");
  const env = { ...process.env }; delete env.NODE_OPTIONS; delete env.NODE_PATH;
  await new Promise((complete, reject) => {
    // unref alone releases Node's wait, but Windows still ends a non-detached
    // child when this helper exits. The user's app must outlive the helper.
    const child = spawn(appPath, [], { cwd: dirname(appPath), env, shell: false, windowsHide: false, stdio: "ignore", detached: true });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); complete(); });
  });
}

function safeHeaders(response) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
}
function json(response, status, body) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }); response.end(JSON.stringify(body));
}
async function emptyBody(request) {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") return false;
  let bytes = 0, text = "";
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > MAX_REQUEST) return false;
    text += chunk.toString("utf8");
  }
  try {
    const body = JSON.parse(text);
    return body !== null && !Array.isArray(body) && typeof body === "object" && Object.keys(body).length === 0;
  } catch { return false; }
}

export async function createLocalRecoveryHelper({ runtimeRoot, appPath, openApp = launchInstalledApp } = {}) {
  if (typeof runtimeRoot !== "string" || !isAbsolute(runtimeRoot)) throw new Error("RECOVERY_LOCATION_REQUIRED");
  const root = resolve(runtimeRoot);
  const token = randomBytes(32).toString("base64url");
  const expectedAuth = Buffer.from(`Bearer ${token}`);
  const controller = new AbortController();
  let origin, busy = false, closing = false, openedAt = 0;
  // This short-lived local listener owns no business data or app process.
  // Its inactivity expiry never ends a charting session or changes records.
  let idleTimer;
  const touch = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => { void close(); }, 30 * 60 * 1000); idleTimer.unref(); };
  const server = createServer(async (request, response) => {
    safeHeaders(response);
    try {
      const host = origin?.slice("http://".length);
      if (request.headers.host !== host || (request.headers.origin && request.headers.origin !== origin)) return json(response, 403, { ok: false, code: "REQUEST_DENIED" });
      if (closing) return json(response, 410, { ok: false, code: "HELPER_CLOSED" });
      if (request.method === "GET" && Object.hasOwn(STATIC, request.url)) {
        const [name, type] = STATIC[request.url];
        const bytes = await readFile(join(ASSETS, name));
        response.writeHead(200, { "Content-Type": type }); response.end(bytes); return;
      }
      const auth = Buffer.from(typeof request.headers.authorization === "string" ? request.headers.authorization : "");
      if (auth.length !== expectedAuth.length || !timingSafeEqual(auth, expectedAuth)) return json(response, 401, { ok: false, code: "HELPER_SESSION_REQUIRED" });
      if (request.method === "GET" && request.url === "/api/status") {
        touch(); return json(response, 200, { ok: true, scope: "installation_helper", canOpenApp: await managedApp(root, appPath) });
      }
      if (request.method !== "POST" || !["/api/check", "/api/open-app", "/api/close"].includes(request.url)) return json(response, 404, { ok: false, code: "ACTION_NOT_AVAILABLE" });
      if (request.headers.origin !== origin) return json(response, 403, { ok: false, code: "REQUEST_DENIED" });
      if (!await emptyBody(request)) return json(response, 400, { ok: false, code: "EMPTY_REQUEST_REQUIRED" });
      if (busy) return json(response, 409, { ok: false, code: "ACTION_IN_PROGRESS" });
      busy = true; touch();
      try {
        if (request.url === "/api/check") {
          const report = await inspectLocalRecoveryConfiguration(root, { signal: controller.signal });
          json(response, 200, { ok: true, report, display: describeLocalRecoveryConfiguration(report) });
        } else if (request.url === "/api/open-app") {
          if (!await managedApp(root, appPath)) return json(response, 409, { ok: false, code: "APP_LOCATION_UNCONFIRMED" });
          if (Date.now() - openedAt < 2000) return json(response, 409, { ok: false, code: "APP_OPEN_ALREADY_REQUESTED" });
          await openApp(resolve(appPath)); openedAt = Date.now();
          json(response, 200, { ok: true, result: "launch_requested", message: "프로그램 열기를 요청했습니다. 이미 실행 중이면 기존 창으로 이어집니다. 열린 화면을 직접 확인해 주세요." });
        } else {
          json(response, 200, { ok: true, result: "helper_closed" });
          setImmediate(() => { void close(); });
        }
      } catch {
        json(response, 503, { ok: false, code: request.url === "/api/open-app" ? "APP_OPEN_UNCONFIRMED" : "CHECK_UNAVAILABLE" });
      } finally { busy = false; }
    } catch { json(response, 503, { ok: false, code: "CHECK_UNAVAILABLE" }); }
  });
  server.requestTimeout = 10000; server.headersTimeout = 10000; server.keepAliveTimeout = 1000;
  let closePromise;
  function close() {
    if (closePromise) return closePromise;
    closing = true; controller.abort(); clearTimeout(idleTimer);
    closePromise = new Promise(resolveClose => {
      server.close(() => resolveClose()); server.closeAllConnections();
    });
    return closePromise;
  }
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.removeListener("error", reject); resolveListen(); });
  });
  origin = `http://127.0.0.1:${server.address().port}`; touch();
  return { url: `${origin}/#${token}`, origin, close, closed: new Promise(resolveClosed => server.once("close", resolveClosed)) };
}
