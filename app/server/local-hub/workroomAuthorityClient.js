const AUTHORITY_PATH = "/api/workroom/v1/apply";
const STORE_SERVICE_AUTHORITY_PATH = "/api/workroom/v2/apply";
const MAX_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 5_000;
const RETIRED_APP_IDS = new Set(["marketing", "reservation"]);

export class WorkroomAuthorityTransportError extends Error {
  constructor(code, message, { retryable = true, statusCode = 503 } = {}) {
    super(message || code);
    this.name = "WorkroomAuthorityTransportError";
    this.code = code;
    this.retryable = retryable;
    this.statusCode = statusCode;
  }
}

function fail(code, message, options) {
  throw new WorkroomAuthorityTransportError(code, message, options);
}

function exactLoopbackOrigin(value) {
  let parsed;
  try { parsed = new URL(String(value ?? "")); } catch {
    fail("WORKROOM_AUTHORITY_ORIGIN_INVALID", "PC 업무 authority 주소가 올바르지 않습니다.");
  }
  const port = Number(parsed.port);
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || parsed.pathname !== "/"
    || parsed.search || parsed.hash || parsed.username || parsed.password
    || !Number.isSafeInteger(port) || port < 1024 || port > 65_535) {
    fail("WORKROOM_AUTHORITY_ORIGIN_INVALID", "PC 업무 authority는 정확한 loopback 주소만 사용할 수 있습니다.");
  }
  return parsed.origin;
}

async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) fail("WORKROOM_AUTHORITY_RESPONSE_INVALID", "PC 업무 authority 응답을 읽을 수 없습니다.");
  let size = 0;
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      fail("WORKROOM_AUTHORITY_RESPONSE_TOO_LARGE", "PC 업무 authority 응답이 허용 크기를 넘었습니다.");
    }
    chunks.push(value);
  }
  try {
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    if (error instanceof WorkroomAuthorityTransportError) throw error;
    fail("WORKROOM_AUTHORITY_RESPONSE_INVALID", "PC 업무 authority 응답 형식이 올바르지 않습니다.");
  }
}

function exactAppId(value) {
  const appId = String(value ?? "").trim();
  if (RETIRED_APP_IDS.has(appId)) {
    fail("WORKROOM_FEATURE_RETIRED", "별도 업무 add-on authority는 종료되었습니다.", { retryable: false, statusCode: 410 });
  }
  throw new TypeError("appId is not a supported workroom authority");
}

function normalizeMobileAuthor(value) {
  const result = {
    staffId: String(value?.staffId ?? "").trim(),
    displayName: String(value?.displayName ?? value?.staffId ?? "").trim(),
    role: String(value?.role ?? "").trim(),
    storeId: String(value?.storeId ?? "").trim(),
    employmentState: String(value?.employmentState ?? "").trim(),
    trusted: value?.trusted === true,
    deviceId: String(value?.deviceId ?? "").trim(),
    authorizationId: String(value?.authorizationId ?? "").trim(),
    authorizationMode: String(value?.authorizationMode ?? "").trim(),
    verifiedAt: String(value?.verifiedAt ?? "").trim(),
  };
  if (!result.staffId || !result.displayName || !["therapist", "director", "hq"].includes(result.role)
    || !result.storeId || result.employmentState !== "active" || !result.trusted || !result.deviceId
    || !result.authorizationId || !["online", "offline"].includes(result.authorizationMode)
    || !Number.isFinite(Date.parse(result.verifiedAt))) {
    fail("WORKROOM_MOBILE_AUTHOR_INVALID", "확인된 모바일 원작성자 정보가 필요합니다.", { retryable: false, statusCode: 422 });
  }
  return result;
}

function validateSuccess(envelope, operation) {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)
    || envelope.contractVersion !== 1 || envelope.ok !== true
    || envelope.operationId !== operation.operationId || envelope.payloadHash !== operation.payloadHash
    || !envelope.result || typeof envelope.result !== "object" || Array.isArray(envelope.result)
    || !["confirmed", "unknown"].includes(envelope.result.state)
    || !envelope.result.entity || typeof envelope.result.entity !== "object" || Array.isArray(envelope.result.entity)) {
    fail("WORKROOM_AUTHORITY_RESPONSE_INVALID", "PC 업무 authority 결과를 확인할 수 없습니다.");
  }
  return envelope.result;
}

function validateStoreServiceSuccess(envelope, operation) {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)
    || envelope.contractVersion !== 2 || envelope.ok !== true
    || envelope.operationId !== operation.operationId || envelope.payloadHash !== operation.payloadHash
    || !envelope.result || typeof envelope.result !== "object" || Array.isArray(envelope.result)
    || !["confirmed", "unknown"].includes(envelope.result.state)
    || !envelope.result.entity || typeof envelope.result.entity !== "object" || Array.isArray(envelope.result.entity)) {
    fail("WORKROOM_AUTHORITY_RESPONSE_INVALID", "PC 상주 업무 authority 결과를 확인할 수 없습니다.");
  }
  return envelope.result;
}

export function createRegisteredWorkroomAuthority({
  appId,
  resolveRegistration,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const normalizedAppId = exactAppId(appId);
  if (typeof resolveRegistration !== "function" || typeof fetchImpl !== "function") {
    throw new TypeError("resolveRegistration and fetchImpl are required");
  }
  const requestTimeout = Math.max(500, Math.min(15_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

  async function apply(operation, mobileAuthor) {
    let registration;
    try { registration = resolveRegistration(normalizedAppId); } catch (error) {
      fail(String(error?.code ?? "WORKROOM_AUTHORITY_UNAVAILABLE"), "PC 업무 authority가 등록되어 있지 않습니다.");
    }
    const origin = exactLoopbackOrigin(registration?.serviceOrigin);
    const trustedMobileAuthor = normalizeMobileAuthor(mobileAuthor);
    if (registration?.appId !== normalizedAppId || registration.storeId !== trustedMobileAuthor.storeId
      || !registration.serviceInstanceId || !registration.serviceCredential
      || !Number.isSafeInteger(registration.sessionGeneration) || registration.sessionGeneration < 1
      || !registration.pcProcessor || registration.pcProcessor.storeId !== registration.storeId) {
      fail("WORKROOM_AUTHORITY_REGISTRATION_INVALID", "PC 업무 authority 등록 상태가 올바르지 않습니다.");
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), requestTimeout);
    timeout.unref?.();
    try {
      const response = await fetchImpl(`${origin}${AUTHORITY_PATH}`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/json",
          "x-bc-workroom-authority": registration.serviceCredential,
        },
        body: JSON.stringify({
          contractVersion: 1,
          appId: normalizedAppId,
          serviceInstanceId: registration.serviceInstanceId,
          sessionGeneration: registration.sessionGeneration,
          storeId: registration.storeId,
          operation,
          mobileAuthor: trustedMobileAuthor,
          pcProcessor: registration.pcProcessor,
        }),
        signal: controller.signal,
      });
      const envelope = await boundedJson(response);
      if (response.status < 200 || response.status >= 300 || envelope?.ok !== true) {
        const retryable = envelope?.error?.retryable !== false;
        fail(String(envelope?.error?.code ?? "WORKROOM_AUTHORITY_REQUEST_FAILED"),
          String(envelope?.error?.message ?? "PC 업무 authority 요청에 실패했습니다."),
          { retryable, statusCode: response.status });
      }
      return validateSuccess(envelope, operation);
    } catch (error) {
      if (error instanceof WorkroomAuthorityTransportError) throw error;
      fail(error?.name === "AbortError" ? "WORKROOM_AUTHORITY_TIMEOUT" : "WORKROOM_AUTHORITY_UNAVAILABLE",
        "PC 업무 authority에 연결할 수 없습니다.");
    } finally {
      clearTimeout(timeout);
    }
  }

  return Object.freeze({ appId: normalizedAppId, apply });
}

export function createRegisteredStoreServiceAuthority({
  appId,
  resolveRegistration,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const normalizedAppId = exactAppId(appId);
  if (typeof resolveRegistration !== "function" || typeof fetchImpl !== "function") {
    throw new TypeError("resolveRegistration and fetchImpl are required");
  }
  const requestTimeout = Math.max(500, Math.min(15_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

  async function apply(operation, mobileAuthor) {
    let registration;
    try { registration = resolveRegistration(normalizedAppId); } catch (error) {
      fail(String(error?.code ?? "STORE_SERVICE_UNAVAILABLE"), "PC 상주 업무 authority가 등록되어 있지 않습니다.");
    }
    const origin = exactLoopbackOrigin(registration?.serviceOrigin);
    const trustedMobileAuthor = normalizeMobileAuthor(mobileAuthor);
    if (registration?.appId !== normalizedAppId || registration.storeId !== trustedMobileAuthor.storeId
      || !registration.realmId || !registration.serviceInstanceId || !registration.serviceCredential
      || !Number.isSafeInteger(registration.serviceGeneration) || registration.serviceGeneration < 1) {
      fail("STORE_SERVICE_REGISTRATION_INVALID", "PC 상주 업무 authority 등록 상태가 올바르지 않습니다.");
    }
    const serviceProcessor = {
      processorType: "store_authority_service",
      appId: normalizedAppId,
      serviceInstanceId: registration.serviceInstanceId,
      serviceGeneration: registration.serviceGeneration,
      realmId: registration.realmId,
      storeId: registration.storeId,
      trusted: true,
    };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), requestTimeout);
    timeout.unref?.();
    try {
      const response = await fetchImpl(`${origin}${STORE_SERVICE_AUTHORITY_PATH}`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "content-type": "application/json",
          "x-bc-store-service": registration.serviceCredential,
        },
        body: JSON.stringify({
          contractVersion: 2,
          appId: normalizedAppId,
          serviceInstanceId: registration.serviceInstanceId,
          serviceGeneration: registration.serviceGeneration,
          realmId: registration.realmId,
          storeId: registration.storeId,
          operation,
          mobileAuthor: trustedMobileAuthor,
          serviceProcessor,
        }),
        signal: controller.signal,
      });
      const envelope = await boundedJson(response);
      if (response.status < 200 || response.status >= 300 || envelope?.ok !== true) {
        const retryable = envelope?.error?.retryable !== false;
        fail(String(envelope?.error?.code ?? "STORE_SERVICE_REQUEST_FAILED"),
          String(envelope?.error?.message ?? "PC 상주 업무 authority 요청에 실패했습니다."),
          { retryable, statusCode: response.status });
      }
      return validateStoreServiceSuccess(envelope, operation);
    } catch (error) {
      if (error instanceof WorkroomAuthorityTransportError) throw error;
      fail(error?.name === "AbortError" ? "STORE_SERVICE_TIMEOUT" : "STORE_SERVICE_UNAVAILABLE",
        "PC 상주 업무 authority에 연결할 수 없습니다.");
    } finally {
      clearTimeout(timeout);
    }
  }

  return Object.freeze({ appId: normalizedAppId, contractVersion: 2, apply });
}

export const workroomAuthorityTransportContract = Object.freeze({
  contractVersion: 1,
  applyPath: AUTHORITY_PATH,
  host: "127.0.0.1",
  maxResponseBytes: MAX_RESPONSE_BYTES,
});

export const storeServiceAuthorityTransportContract = Object.freeze({
  contractVersion: 2,
  applyPath: STORE_SERVICE_AUTHORITY_PATH,
  credentialHeader: "x-bc-store-service",
  host: "127.0.0.1",
  maxResponseBytes: MAX_RESPONSE_BYTES,
});
