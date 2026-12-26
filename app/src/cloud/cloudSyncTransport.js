const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const DEVICE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/u;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;

export const CLOUD_SYNC_ERROR_CODES = Object.freeze({
  CLOUD_CONFIG_INVALID: "CLOUD_CONFIG_INVALID",
  CLOUD_UNREACHABLE: "CLOUD_UNREACHABLE",
  CLOUD_TIMEOUT: "CLOUD_TIMEOUT",
  CLOUD_RESPONSE_INVALID: "CLOUD_RESPONSE_INVALID",
  CLOUD_RESPONSE_TOO_LARGE: "CLOUD_RESPONSE_TOO_LARGE",
  CLOUD_SERVER_ERROR: "CLOUD_SERVER_ERROR",
  DEVICE_AUTH_REQUIRED: "DEVICE_AUTH_REQUIRED",
  DEVICE_REVOKED: "DEVICE_REVOKED",
  ACTIVATION_INVALID: "ACTIVATION_INVALID",
  DEVICE_CODE_INVALID: "DEVICE_CODE_INVALID",
  DEVICE_CODE_EXPIRED: "DEVICE_CODE_EXPIRED",
  DEVICE_CODE_LOCKED: "DEVICE_CODE_LOCKED",
  RATE_LIMITED: "RATE_LIMITED",
  VERSION_BLOCKED: "VERSION_BLOCKED",
});

const SAFE_REMOTE_ERROR_CODES = new Set(Object.values(CLOUD_SYNC_ERROR_CODES));

const PUBLIC_MESSAGES = Object.freeze({
  [CLOUD_SYNC_ERROR_CODES.CLOUD_CONFIG_INVALID]: "연결 서비스 설정이 올바르지 않습니다. 설치 관리자에게 문의해 주세요.",
  [CLOUD_SYNC_ERROR_CODES.CLOUD_UNREACHABLE]: "인터넷 연결을 확인하지 못했습니다. 입력은 이 기기에 저장되며 연결되면 자동으로 다시 전송합니다.",
  [CLOUD_SYNC_ERROR_CODES.CLOUD_TIMEOUT]: "연결 확인이 늦어지고 있습니다. 입력은 이 기기에 저장되며 잠시 후 자동으로 다시 시도합니다.",
  [CLOUD_SYNC_ERROR_CODES.CLOUD_RESPONSE_INVALID]: "연결 서비스 응답을 확인하지 못했습니다. 잠시 후 자동으로 다시 시도합니다.",
  [CLOUD_SYNC_ERROR_CODES.CLOUD_RESPONSE_TOO_LARGE]: "연결 서비스 응답이 허용 범위를 넘었습니다. 설치 관리자에게 문의해 주세요.",
  [CLOUD_SYNC_ERROR_CODES.CLOUD_SERVER_ERROR]: "연결 서비스가 일시적으로 응답하지 않습니다. 입력은 이 기기에 안전하게 저장됩니다.",
  [CLOUD_SYNC_ERROR_CODES.DEVICE_AUTH_REQUIRED]: "이 기기를 다시 등록해야 합니다. 관리자에게 문의해 주세요.",
  [CLOUD_SYNC_ERROR_CODES.DEVICE_REVOKED]: "이 기기의 사용이 중지되었습니다. 관리자에게 문의해 주세요.",
  [CLOUD_SYNC_ERROR_CODES.ACTIVATION_INVALID]: "매장 활성화 코드를 확인해 주세요.",
  [CLOUD_SYNC_ERROR_CODES.DEVICE_CODE_INVALID]: "기기 추가 코드를 확인해 주세요.",
  [CLOUD_SYNC_ERROR_CODES.DEVICE_CODE_EXPIRED]: "기기 추가 코드의 시간이 지났습니다. PC에서 새 코드를 만들어 주세요.",
  [CLOUD_SYNC_ERROR_CODES.DEVICE_CODE_LOCKED]: "기기 추가 코드 입력 횟수를 초과했습니다. PC에서 새 코드를 만들어 주세요.",
  [CLOUD_SYNC_ERROR_CODES.RATE_LIMITED]: "요청이 잠시 제한되었습니다. 잠시 후 다시 시도해 주세요.",
  [CLOUD_SYNC_ERROR_CODES.VERSION_BLOCKED]: "안전한 연결을 위해 앱 업데이트가 필요합니다.",
});

export class CloudSyncTransportError extends Error {
  constructor(code, options = {}) {
    const normalizedCode = SAFE_REMOTE_ERROR_CODES.has(code)
      ? code
      : CLOUD_SYNC_ERROR_CODES.CLOUD_SERVER_ERROR;
    super(PUBLIC_MESSAGES[normalizedCode]);
    this.name = "CloudSyncTransportError";
    this.code = normalizedCode;
    this.retryable = options.retryable ?? ![
      CLOUD_SYNC_ERROR_CODES.CLOUD_CONFIG_INVALID,
      CLOUD_SYNC_ERROR_CODES.DEVICE_AUTH_REQUIRED,
      CLOUD_SYNC_ERROR_CODES.DEVICE_REVOKED,
      CLOUD_SYNC_ERROR_CODES.ACTIVATION_INVALID,
      CLOUD_SYNC_ERROR_CODES.DEVICE_CODE_INVALID,
      CLOUD_SYNC_ERROR_CODES.DEVICE_CODE_EXPIRED,
      CLOUD_SYNC_ERROR_CODES.DEVICE_CODE_LOCKED,
      CLOUD_SYNC_ERROR_CODES.VERSION_BLOCKED,
    ].includes(normalizedCode);
    this.requestId = normalizeRequestId(options.requestId);
    this.retryAfterSeconds = normalizeRetryAfter(options.retryAfterSeconds);
    this.status = Number.isInteger(options.status) ? options.status : null;
  }
}

function normalizeRequestId(value) {
  const normalized = String(value ?? "").trim();
  return REQUEST_ID_PATTERN.test(normalized) ? normalized : null;
}

function normalizeRetryAfter(value) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0
    ? Math.min(3_600, Math.floor(seconds))
    : null;
}

function isPrivateIpv4(hostname) {
  const parts = hostname.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [first, second] = parts;
  return (
    first === 0
    || first === 10
    || first === 127
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168)
    || first >= 224
  );
}

function isPrivateHostname(hostname) {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/gu, "");
  return (
    normalized === "localhost"
    || normalized === "::1"
    || normalized.startsWith("fe80:")
    || normalized.startsWith("fc")
    || normalized.startsWith("fd")
    || normalized.endsWith(".localhost")
    || normalized.endsWith(".local")
    || normalized.endsWith(".internal")
    || isPrivateIpv4(normalized)
  );
}

export function normalizeManagedCloudEndpoint(endpoint) {
  let parsed;
  try {
    parsed = new URL(String(endpoint ?? "").trim());
  } catch {
    throw new CloudSyncTransportError(CLOUD_SYNC_ERROR_CODES.CLOUD_CONFIG_INVALID, { retryable: false });
  }
  const invalid = (
    parsed.protocol !== "https:"
    || !parsed.hostname
    || isPrivateHostname(parsed.hostname)
    || parsed.username
    || parsed.password
    || parsed.search
    || parsed.hash
    || (parsed.port && parsed.port !== "443")
    || parsed.pathname === "/"
    || parsed.pathname.includes("//")
    || parsed.pathname.split("/").includes("..")
  );
  if (invalid) {
    throw new CloudSyncTransportError(CLOUD_SYNC_ERROR_CODES.CLOUD_CONFIG_INVALID, { retryable: false });
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/u, "")}`;
}

function randomRequestId(cryptoImpl = globalThis.crypto) {
  if (typeof cryptoImpl?.randomUUID === "function") return cryptoImpl.randomUUID();
  return `request-${Date.now().toString(36)}`;
}

function assertJsonObject(value, code = CLOUD_SYNC_ERROR_CODES.CLOUD_RESPONSE_INVALID) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CloudSyncTransportError(code);
  }
  return value;
}

function responseRequestId(response, body) {
  return normalizeRequestId(
    response?.headers?.get?.("x-request-id")
      ?? response?.headers?.get?.("x-bc-request-id")
      ?? body?.requestId,
  );
}

function mapHttpError(response, body) {
  const requestId = responseRequestId(response, body);
  const retryAfterSeconds = response?.headers?.get?.("retry-after");
  const remoteCode = String(body?.errorCode ?? "").trim();
  let code = SAFE_REMOTE_ERROR_CODES.has(remoteCode)
    ? remoteCode
    : CLOUD_SYNC_ERROR_CODES.CLOUD_SERVER_ERROR;
  if (response.status === 401) code = CLOUD_SYNC_ERROR_CODES.DEVICE_AUTH_REQUIRED;
  if (response.status === 403 && remoteCode === "DEVICE_REVOKED") code = CLOUD_SYNC_ERROR_CODES.DEVICE_REVOKED;
  if (response.status === 429) code = CLOUD_SYNC_ERROR_CODES.RATE_LIMITED;
  return new CloudSyncTransportError(code, {
    requestId,
    retryAfterSeconds,
    status: response.status,
  });
}

async function readBoundedJson(response) {
  const declaredLength = Number(response?.headers?.get?.("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    throw new CloudSyncTransportError(CLOUD_SYNC_ERROR_CODES.CLOUD_RESPONSE_TOO_LARGE, {
      requestId: responseRequestId(response),
      status: response?.status,
    });
  }
  const contentType = String(response?.headers?.get?.("content-type") ?? "").toLowerCase();
  if (!contentType.includes("application/json")) {
    throw new CloudSyncTransportError(CLOUD_SYNC_ERROR_CODES.CLOUD_RESPONSE_INVALID, {
      requestId: responseRequestId(response),
      status: response?.status,
    });
  }
  const text = await response.text();
  if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) {
    throw new CloudSyncTransportError(CLOUD_SYNC_ERROR_CODES.CLOUD_RESPONSE_TOO_LARGE, {
      requestId: responseRequestId(response),
      status: response?.status,
    });
  }
  try {
    return assertJsonObject(JSON.parse(text));
  } catch (error) {
    if (error instanceof CloudSyncTransportError) throw error;
    throw new CloudSyncTransportError(CLOUD_SYNC_ERROR_CODES.CLOUD_RESPONSE_INVALID, {
      requestId: responseRequestId(response),
      status: response?.status,
    });
  }
}

async function resolveDeviceToken(getDeviceToken) {
  if (typeof getDeviceToken !== "function") {
    throw new CloudSyncTransportError(CLOUD_SYNC_ERROR_CODES.DEVICE_AUTH_REQUIRED, { retryable: false });
  }
  const token = String(await getDeviceToken() ?? "").trim();
  if (!DEVICE_TOKEN_PATTERN.test(token)) {
    throw new CloudSyncTransportError(CLOUD_SYNC_ERROR_CODES.DEVICE_AUTH_REQUIRED, { retryable: false });
  }
  return token;
}

export function createCloudSyncTransport({
  endpoint,
  getDeviceToken = null,
  fetchImpl = globalThis.fetch,
  clientVersion = "unknown",
  timeoutMs = DEFAULT_TIMEOUT_MS,
  publishableKey = null,
  cryptoImpl = globalThis.crypto,
} = {}) {
  const managedEndpoint = normalizeManagedCloudEndpoint(endpoint);
  if (typeof fetchImpl !== "function") {
    throw new CloudSyncTransportError(CLOUD_SYNC_ERROR_CODES.CLOUD_CONFIG_INVALID, { retryable: false });
  }
  const boundedTimeoutMs = Math.max(2_000, Math.min(60_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
  const normalizedClientVersion = String(clientVersion ?? "unknown").trim().slice(0, 64) || "unknown";
  const normalizedPublishableKey = String(publishableKey ?? "").trim();

  async function request(action, payload = {}, { authenticated = true } = {}) {
    const requestId = randomRequestId(cryptoImpl);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), boundedTimeoutMs);
    try {
      const headers = {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-BC-Client-Version": normalizedClientVersion,
        "X-BC-Request-Id": requestId,
      };
      if (normalizedPublishableKey) headers.apikey = normalizedPublishableKey;
      if (authenticated) {
        headers.Authorization = `Device ${await resolveDeviceToken(getDeviceToken)}`;
      }
      const response = await fetchImpl(managedEndpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({ action, ...assertJsonObject(payload, CLOUD_SYNC_ERROR_CODES.CLOUD_CONFIG_INVALID) }),
        signal: controller.signal,
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
      });
      const body = await readBoundedJson(response);
      if (!response.ok || body.ok === false) throw mapHttpError(response, body);
      return body;
    } catch (error) {
      if (error instanceof CloudSyncTransportError) throw error;
      if (controller.signal.aborted || error?.name === "AbortError") {
        throw new CloudSyncTransportError(CLOUD_SYNC_ERROR_CODES.CLOUD_TIMEOUT, { requestId });
      }
      throw new CloudSyncTransportError(CLOUD_SYNC_ERROR_CODES.CLOUD_UNREACHABLE, { requestId });
    } finally {
      clearTimeout(timeout);
    }
  }

  return Object.freeze({
    endpoint: managedEndpoint,
    health: () => request("health", {}, { authenticated: false }),
    activateStore: (input) => request("activate_store", input, { authenticated: false }),
    enrollDevice: (input) => request("enroll_device", input, { authenticated: false }),
    createDeviceInvite: (input = {}) => request("create_device_invite", input),
    status: () => request("device_status"),
    push: (input) => request("sync_push", input),
    pull: (input) => request("sync_pull", input),
  });
}

