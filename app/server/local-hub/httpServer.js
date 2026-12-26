import { createServer } from "node:http";
import {
  LOCAL_HUB_DEFAULT_HOST,
  LOCAL_HUB_SAFETY_BOUNDARY,
  LocalHubRequestError,
} from "./sqliteHub.js";

const MAX_REQUEST_BYTES = 1024 * 1024;
const ALLOWED_EXACT_CORS_ORIGINS = new Set([
  "http://tauri.localhost",
]);

function allowedCorsOrigin(origin) {
  if (!origin) return null;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:") return null;
    if (parsed.hostname === LOCAL_HUB_DEFAULT_HOST) return parsed.origin;
    return ALLOWED_EXACT_CORS_ORIGINS.has(parsed.origin) ? parsed.origin : null;
  } catch {
    return null;
  }
}

function applyCors(request, response) {
  const origin = allowedCorsOrigin(request.headers.origin);
  if (!origin) return;
  response.setHeader("Access-Control-Allow-Origin", origin);
  response.setHeader("Vary", "Origin");
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  response.setHeader("Access-Control-Max-Age", "600");
}

function writeJson(response, statusCode, body) {
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Body-Conditioner-Safety-Mode": LOCAL_HUB_SAFETY_BOUNDARY.mode,
  });
  response.end(payload);
}

async function readJsonBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) {
      throw new LocalHubRequestError("REQUEST_TOO_LARGE", "요청 본문은 1 MiB를 넘을 수 없습니다.");
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new LocalHubRequestError("INVALID_JSON", "올바른 JSON 요청이 아닙니다.");
  }
}

function requestErrorStatus(error) {
  if (error?.code === "REQUEST_TOO_LARGE") return 413;
  if (error?.code === "REALM_MISMATCH") return 409;
  return 400;
}

export async function startLocalHubHttpServer({ hub, port = 0 } = {}) {
  if (!hub?.push || !hub?.pull || hub.boundary?.syntheticDataOnly !== true) {
    throw new TypeError("합성 데이터 local hub 인스턴스가 필요합니다.");
  }

  const server = createServer(async (request, response) => {
    try {
      applyCors(request, response);
      if (request.method === "OPTIONS") {
        response.writeHead(204, {
          "Cache-Control": "no-store",
          "X-Body-Conditioner-Safety-Mode": LOCAL_HUB_SAFETY_BOUNDARY.mode,
        });
        response.end();
        return;
      }
      const url = new URL(request.url, `http://${LOCAL_HUB_DEFAULT_HOST}`);
      if (request.method === "GET" && url.pathname === "/health") {
        writeJson(response, 200, {
          status: "demo_only",
          realmId: hub.realmId,
          safetyBoundary: LOCAL_HUB_SAFETY_BOUNDARY,
        });
        return;
      }
      if (request.method === "POST" && url.pathname === "/sync/v1/push") {
        writeJson(response, 200, await hub.push(await readJsonBody(request)));
        return;
      }
      if (request.method === "GET" && url.pathname === "/sync/v1/pull") {
        writeJson(response, 200, hub.pull({
          requestedRealmId: url.searchParams.get("realmId") ?? hub.realmId,
          afterServerSeq: url.searchParams.get("afterServerSeq") ?? 0,
          limit: url.searchParams.get("limit") ?? undefined,
          highWatermarkServerSeq: url.searchParams.has("highWatermarkServerSeq")
            ? url.searchParams.get("highWatermarkServerSeq")
            : null,
        }));
        return;
      }
      writeJson(response, 404, { errorCode: "NOT_FOUND", message: "지원하지 않는 localhost 경로입니다." });
    } catch (error) {
      writeJson(response, requestErrorStatus(error), {
        errorCode: error?.code ?? "LOCAL_HUB_ERROR",
        message: error?.message ?? "localhost 허브 요청을 처리하지 못했습니다.",
      });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, LOCAL_HUB_DEFAULT_HOST, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  return {
    server,
    host: LOCAL_HUB_DEFAULT_HOST,
    port: address.port,
    url: `http://${LOCAL_HUB_DEFAULT_HOST}:${address.port}`,
    safetyBoundary: LOCAL_HUB_SAFETY_BOUNDARY,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}
