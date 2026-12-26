import { Buffer } from "node:buffer";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const DESKTOP_STORE_SERVICE_PATH = "/desktop/v2/store-service";
export const DESKTOP_STORE_SERVICE_CONTRACT_VERSION = 2;
export const DESKTOP_STORE_SERVICE_TICKET_TTL_MS = 15_000;
export const DESKTOP_STORE_SERVICE_MAX_REQUEST_BYTES = 32 * 1024;

const RETIRED_APP_IDS = new Set(["marketing", "reservation"]);
const DEFAULT_AUTHORITY_TIMEOUT_MS = 3_000;

export class DesktopAuthorityServiceError extends Error {
  constructor(code, message = code, statusCode = 400) {
    super(message);
    this.name = "DesktopAuthorityServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function fail(code, statusCode = 400) {
  throw new DesktopAuthorityServiceError(code, code, statusCode);
}

function nowMs(clock) {
  const value = typeof clock === "function" ? clock() : clock;
  const time = value instanceof Date ? value.getTime() : Date.parse(String(value));
  if (!Number.isFinite(time)) throw new TypeError("store service clock must return a valid date");
  return time;
}

function appId(value) {
  const normalized = String(value ?? "").trim();
  if (RETIRED_APP_IDS.has(normalized)) fail("STORE_SERVICE_FEATURE_RETIRED", 410);
  fail("STORE_SERVICE_UNSUPPORTED_APP");
}

function opaqueId(value, code = "STORE_SERVICE_REQUEST_INVALID") {
  const normalized = String(value ?? "").trim();
  if (!/^[A-Za-z0-9_.:~-]{8,200}$/u.test(normalized)) fail(code);
  return normalized;
}

function hexSecret(value, code = "STORE_SERVICE_REQUEST_INVALID") {
  const normalized = String(value ?? "").trim();
  if (!/^[a-f0-9]{64}$/u.test(normalized)) fail(code);
  return normalized;
}

function processId(value) {
  const normalized = Number(value);
  if (!Number.isSafeInteger(normalized) || normalized < 1) fail("STORE_SERVICE_PROCESS_INVALID");
  return normalized;
}

function scopeId(value, code = "STORE_BINDING_REQUIRED") {
  const normalized = String(value ?? "").trim();
  if (!/^[A-Za-z0-9_.:-]{1,160}$/u.test(normalized)) fail(code, 503);
  return normalized;
}

function exactLoopbackOrigin(value) {
  let url;
  try { url = new URL(value); } catch { fail("STORE_SERVICE_ORIGIN_INVALID"); }
  const port = Number(url.port);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/"
    || url.search || url.hash || url.username || url.password
    || !Number.isSafeInteger(port) || port < 1024 || port > 65_535) {
    fail("STORE_SERVICE_ORIGIN_INVALID");
  }
  return url.origin;
}

function equalSecret(left, right) {
  const a = Buffer.from(String(left ?? ""), "utf8");
  const b = Buffer.from(String(right ?? ""), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function secretHash(value) {
  return createHash("sha256").update(String(value), "utf8").digest("hex");
}

function permissionActor(value, expectedStoreId) {
  const actor = value?.actor;
  const projection = {
    staffId: String(actor?.staffId ?? "").trim(),
    displayName: String(actor?.displayName ?? "").trim(),
    role: String(actor?.role ?? "").trim(),
    storeId: String(actor?.storeId ?? "").trim(),
    employmentState: String(actor?.employmentState ?? "").trim(),
    trusted: true,
    sessionGeneration: Number(value?.generation),
    permissionScopes: Array.isArray(value?.permissionScopes) ? [...new Set(value.permissionScopes.map(String))] : null,
  };
  if (!projection.staffId || !projection.displayName || !["therapist", "director", "hq"].includes(projection.role)
    || projection.storeId !== expectedStoreId || projection.employmentState !== "active"
    || !Number.isSafeInteger(projection.sessionGeneration) || projection.sessionGeneration < 1
    || projection.permissionScopes === null) {
    fail("STORE_SERVICE_UI_SESSION_INVALID", 401);
  }
  return projection;
}

function registrationPublic(value) {
  if (!value) return null;
  return {
    contractVersion: 2,
    active: true,
    appId: value.appId,
    serviceInstanceId: value.serviceInstanceId,
    serviceGeneration: value.serviceGeneration,
    realmId: value.realmId,
    storeId: value.storeId,
    pid: value.pid,
    origin: value.serviceOrigin,
    expiresAt: "process-lease",
  };
}

function registrationResult(value) {
  return {
    contractVersion: 2,
    registered: true,
    appId: value.appId,
    serviceInstanceId: value.serviceInstanceId,
    serviceGeneration: value.serviceGeneration,
    realmId: value.realmId,
    storeId: value.storeId,
    serviceCredential: value.serviceCredential,
    expiresAt: "process-lease",
  };
}

function strictProjectionChange(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("STORE_SERVICE_PROJECTION_INVALID");
  const change = {
    changeId: opaqueId(value.changeId, "STORE_SERVICE_PROJECTION_INVALID"),
    kind: scopeId(value.kind, "STORE_SERVICE_PROJECTION_INVALID"),
    entityId: scopeId(value.entityId, "STORE_SERVICE_PROJECTION_INVALID"),
    revision: Number(value.revision),
    state: String(value.state ?? "").trim(),
    sourceOperationId: value.sourceOperationId == null
      ? null
      : opaqueId(value.sourceOperationId, "STORE_SERVICE_PROJECTION_INVALID"),
    occurredAt: String(value.occurredAt ?? "").trim(),
    entity: value.entity,
  };
  if (!Number.isSafeInteger(change.revision) || change.revision < 1
    || !["confirmed", "unknown", "cancelled", "restored"].includes(change.state)
    || !Number.isFinite(Date.parse(change.occurredAt))
    || !change.entity || typeof change.entity !== "object" || Array.isArray(change.entity)) {
    fail("STORE_SERVICE_PROJECTION_INVALID");
  }
  return { ...change, occurredAt: new Date(change.occurredAt).toISOString() };
}

export function createDesktopAuthorityServices({
  getStoreBinding,
  appendProjection,
  now = () => new Date(),
  randomSecret = () => randomBytes(32).toString("hex"),
  brokerOrigin = () => "http://127.0.0.1:43184",
  validateHumanSession = null,
  installUiSession = null,
} = {}) {
  if (typeof getStoreBinding !== "function") throw new TypeError("getStoreBinding is required");
  const launches = new Map();
  const registrations = new Map();
  const uiSessions = new Map();
  const generations = new Map();

  function binding() {
    const value = getStoreBinding();
    if (!value || typeof value !== "object") fail("STORE_BINDING_REQUIRED", 503);
    return {
      realmId: scopeId(value.realmId),
      storeId: scopeId(value.storeId),
    };
  }

  function reap() {
    const time = nowMs(now);
    for (const [launchId, launch] of launches) {
      if (launch.expiresAtMs <= time) launches.delete(launchId);
    }
  }

  function issue(input = {}) {
    reap();
    if (input.contractVersion !== 2) fail("STORE_SERVICE_CONTRACT_MISMATCH");
    const normalizedAppId = appId(input.appId);
    const serviceInstanceId = opaqueId(input.serviceInstanceId, "STORE_SERVICE_INSTANCE_INVALID");
    const launchNonce = hexSecret(input.launchNonce, "STORE_SERVICE_LAUNCH_INVALID");
    const currentBinding = binding();
    const launchId = `${normalizedAppId}-${randomBytes(16).toString("hex")}`;
    const launchTicket = hexSecret(randomSecret(), "STORE_SERVICE_RANDOM_FAILED");
    const expiresAtMs = nowMs(now) + DESKTOP_STORE_SERVICE_TICKET_TTL_MS;
    launches.set(launchId, {
      appId: normalizedAppId,
      serviceInstanceId,
      launchId,
      launchNonce,
      launchTicket,
      boundPid: null,
      ...currentBinding,
      expiresAtMs,
    });
    return {
      contractVersion: 2,
      launchId,
      launchTicket,
      brokerOrigin: String(brokerOrigin()),
      ...currentBinding,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  function boundLaunch(input = {}) {
    reap();
    if (input.contractVersion !== 2) fail("STORE_SERVICE_CONTRACT_MISMATCH");
    const normalizedAppId = appId(input.appId);
    const serviceInstanceId = opaqueId(input.serviceInstanceId, "STORE_SERVICE_INSTANCE_INVALID");
    const launchId = opaqueId(input.launchId, "STORE_SERVICE_LAUNCH_INVALID");
    const launchNonce = hexSecret(input.launchNonce, "STORE_SERVICE_LAUNCH_INVALID");
    const pid = processId(input.pid);
    const launch = launches.get(launchId);
    if (!launch || launch.appId !== normalizedAppId || launch.serviceInstanceId !== serviceInstanceId
      || !equalSecret(launch.launchNonce, launchNonce) || launch.boundPid != null) {
      fail("STORE_SERVICE_BIND_REJECTED", 401);
    }
    launch.boundPid = pid;
    return { contractVersion: 2, bound: true, appId: normalizedAppId, serviceInstanceId, pid };
  }

  function register(input = {}) {
    reap();
    if (input.contractVersion !== 2) fail("STORE_SERVICE_CONTRACT_MISMATCH");
    const normalizedAppId = appId(input.appId);
    const serviceInstanceId = opaqueId(input.serviceInstanceId, "STORE_SERVICE_INSTANCE_INVALID");
    const launchId = opaqueId(input.launchId, "STORE_SERVICE_LAUNCH_INVALID");
    const launchTicket = hexSecret(input.launchTicket, "STORE_SERVICE_LAUNCH_INVALID");
    const pid = processId(input.pid);
    const serviceOrigin = exactLoopbackOrigin(input.serviceOrigin);
    const launch = launches.get(launchId);
    const currentBinding = binding();
    if (!launch || launch.boundPid !== pid || launch.appId !== normalizedAppId
      || launch.serviceInstanceId !== serviceInstanceId || !equalSecret(launch.launchTicket, launchTicket)
      || launch.realmId !== currentBinding.realmId || launch.storeId !== currentBinding.storeId) {
      fail("STORE_SERVICE_REGISTER_REJECTED", 401);
    }
    launches.delete(launchId);
    const serviceGeneration = (generations.get(normalizedAppId) ?? 0) + 1;
    generations.set(normalizedAppId, serviceGeneration);
    const registration = {
      appId: normalizedAppId,
      serviceInstanceId,
      serviceGeneration,
      realmId: launch.realmId,
      storeId: launch.storeId,
      pid,
      serviceOrigin,
      serviceCredential: hexSecret(randomSecret(), "STORE_SERVICE_RANDOM_FAILED"),
    };
    registrations.set(normalizedAppId, registration);
    for (const [tokenHash, session] of uiSessions) {
      if (session.appId === normalizedAppId) uiSessions.delete(tokenHash);
    }
    return registrationResult(registration);
  }

  function requireRegistration(input, credential) {
    if (input.contractVersion !== 2) fail("STORE_SERVICE_CONTRACT_MISMATCH");
    const normalizedAppId = appId(input.appId);
    const registration = registrations.get(normalizedAppId);
    const currentBinding = binding();
    if (!registration || !equalSecret(registration.serviceCredential, credential)
      || registration.serviceInstanceId !== input.serviceInstanceId
      || registration.serviceGeneration !== input.serviceGeneration
      || registration.realmId !== input.realmId || registration.storeId !== input.storeId
      || registration.realmId !== currentBinding.realmId || registration.storeId !== currentBinding.storeId) {
      fail("STORE_SERVICE_UNAUTHORIZED", 401);
    }
    return registration;
  }

  function status(input = {}) {
    if (input.contractVersion !== 2) fail("STORE_SERVICE_CONTRACT_MISMATCH");
    const normalizedAppId = appId(input.appId);
    const registration = resolveServiceAuthority(normalizedAppId);
    if (!registration || registration.serviceInstanceId !== input.serviceInstanceId
      || registration.pid !== processId(input.pid)
      || registration.serviceOrigin !== exactLoopbackOrigin(input.origin)) {
      return { contractVersion: 2, active: false, appId: normalizedAppId };
    }
    return registrationPublic(registration);
  }

  function unregister(input = {}, credential) {
    const registration = requireRegistration(input, credential);
    registrations.delete(registration.appId);
    for (const [tokenHash, session] of uiSessions) {
      if (session.appId === registration.appId) uiSessions.delete(tokenHash);
    }
    return {
      contractVersion: 2,
      unregistered: true,
      appId: registration.appId,
      serviceInstanceId: registration.serviceInstanceId,
    };
  }

  async function attachUiSession(input = {}, appSessionToken) {
    if (input.contractVersion !== 2 || typeof validateHumanSession !== "function" || typeof installUiSession !== "function") {
      fail("STORE_SERVICE_UI_SESSION_UNAVAILABLE", 503);
    }
    const normalizedAppId = appId(input.appId);
    const registration = registrations.get(normalizedAppId);
    const serviceInstanceId = opaqueId(input.serviceInstanceId, "STORE_SERVICE_INSTANCE_INVALID");
    const uiLaunchId = opaqueId(input.uiLaunchId, "STORE_SERVICE_UI_SESSION_INVALID");
    const pid = processId(input.pid);
    const normalizedAppSessionToken = hexSecret(appSessionToken, "STORE_SERVICE_UI_SESSION_INVALID");
    if (!registration || registration.serviceInstanceId !== serviceInstanceId) {
      fail("STORE_SERVICE_NOT_READY", 503);
    }
    const human = await validateHumanSession({
      appId: normalizedAppId,
      pid,
      appSessionToken: normalizedAppSessionToken,
    });
    const actor = permissionActor(human, registration.storeId);
    const expiresAtMs = Math.min(Date.parse(String(human?.idleDeadline ?? "")), Date.parse(String(human?.expiresAt ?? "")));
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs(now)) fail("STORE_SERVICE_UI_SESSION_INVALID", 401);
    const desktopSessionToken = hexSecret(randomSecret(), "STORE_SERVICE_RANDOM_FAILED");
    const record = {
      appId: normalizedAppId,
      serviceInstanceId,
      serviceGeneration: registration.serviceGeneration,
      realmId: registration.realmId,
      storeId: registration.storeId,
      uiLaunchId,
      pid,
      desktopSessionHash: secretHash(desktopSessionToken),
      appSessionHash: secretHash(normalizedAppSessionToken),
      actor,
      expiresAtMs,
    };
    await installUiSession({
      registration: Object.freeze({ ...registration }),
      uiSession: {
        uiLaunchId,
        pid,
        desktopSessionToken,
        appSessionToken: normalizedAppSessionToken,
        expiresAt: new Date(expiresAtMs).toISOString(),
        actor,
      },
    });
    uiSessions.set(record.desktopSessionHash, record);
    return {
      contractVersion: 2,
      attached: true,
      origin: registration.serviceOrigin,
      desktopSessionToken,
      serviceInstanceId,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  async function introspectUiSession(input = {}, credential) {
    const registration = requireRegistration(input, credential);
    if (typeof validateHumanSession !== "function") fail("STORE_SERVICE_UI_SESSION_UNAVAILABLE", 503);
    const desktopSessionToken = hexSecret(input.desktopSessionToken, "STORE_SERVICE_UI_SESSION_INVALID");
    const appSessionToken = hexSecret(input.appSessionToken, "STORE_SERVICE_UI_SESSION_INVALID");
    if (!["before-body", "before-mutation"].includes(input.phase)) fail("STORE_SERVICE_UI_SESSION_INVALID");
    const record = uiSessions.get(secretHash(desktopSessionToken));
    if (!record || record.appSessionHash !== secretHash(appSessionToken)
      || record.appId !== registration.appId || record.serviceInstanceId !== registration.serviceInstanceId
      || record.serviceGeneration !== registration.serviceGeneration || record.realmId !== registration.realmId
      || record.storeId !== registration.storeId) {
      fail("STORE_SERVICE_UI_SESSION_INVALID", 401);
    }
    const human = await validateHumanSession({ appId: record.appId, pid: record.pid, appSessionToken });
    if (requireRegistration(input, credential) !== registration
      || uiSessions.get(record.desktopSessionHash) !== record) {
      fail("STORE_SERVICE_UI_SESSION_INVALID", 401);
    }
    const actor = permissionActor(human, registration.storeId);
    // The attach deadline is a snapshot. Only the live parent authority may extend it.
    const expiresAtMs = Math.min(Date.parse(String(human?.idleDeadline ?? "")), Date.parse(String(human?.expiresAt ?? "")));
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs(now)
      || actor.sessionGeneration !== record.actor.sessionGeneration || actor.staffId !== record.actor.staffId
      || actor.role !== record.actor.role) {
      uiSessions.delete(record.desktopSessionHash);
      fail("STORE_SERVICE_UI_SESSION_INVALID", 401);
    }
    record.expiresAtMs = expiresAtMs;
    record.actor = actor;
    return {
      contractVersion: 2,
      active: true,
      appId: registration.appId,
      serviceInstanceId: registration.serviceInstanceId,
      serviceGeneration: registration.serviceGeneration,
      realmId: registration.realmId,
      storeId: registration.storeId,
      expiresAt: new Date(expiresAtMs).toISOString(),
      actor,
    };
  }

  async function projectionAppend(input = {}, credential) {
    const registration = requireRegistration(input, credential);
    if (typeof appendProjection !== "function") fail("STORE_SERVICE_PROJECTION_UNAVAILABLE", 503);
    const change = strictProjectionChange(input.change);
    const result = await appendProjection({
      appId: registration.appId,
      realmId: registration.realmId,
      storeId: registration.storeId,
      serviceInstanceId: registration.serviceInstanceId,
      serviceGeneration: registration.serviceGeneration,
      change,
    });
    if (result?.accepted !== true || result.changeId !== change.changeId
      || !Number.isSafeInteger(result.serverSeq) || result.serverSeq < 1) {
      fail("STORE_SERVICE_PROJECTION_RESULT_INVALID", 503);
    }
    return { contractVersion: 2, accepted: true, changeId: result.changeId, serverSeq: result.serverSeq };
  }

  function resolveServiceAuthority(value) {
    const normalizedAppId = appId(value);
    const registration = registrations.get(normalizedAppId);
    if (!registration) return null;
    const currentBinding = binding();
    if (registration.realmId !== currentBinding.realmId || registration.storeId !== currentBinding.storeId) {
      registrations.delete(normalizedAppId);
      return null;
    }
    return Object.freeze({ ...registration });
  }

  function invalidateProcess({ appId: value, pid } = {}) {
    const normalizedAppId = appId(value);
    const registration = registrations.get(normalizedAppId);
    if (!registration || registration.pid !== processId(pid)) return false;
    registrations.delete(normalizedAppId);
    for (const [tokenHash, session] of uiSessions) {
      if (session.appId === normalizedAppId) uiSessions.delete(tokenHash);
    }
    return true;
  }

  return Object.freeze({
    issue,
    bindProcess: boundLaunch,
    register,
    status,
    unregister,
    attachUiSession,
    introspectUiSession,
    projectionAppend,
    resolveServiceAuthority,
    invalidateProcess,
  });
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > DESKTOP_STORE_SERVICE_MAX_REQUEST_BYTES) fail("STORE_SERVICE_REQUEST_TOO_LARGE", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    fail("STORE_SERVICE_REQUEST_INVALID");
  }
}

export async function handleDesktopAuthorityServiceHttp(request, {
  services,
  expectedHost = "127.0.0.1:43184",
  afterRegister = null,
} = {}) {
  try {
    if (request.method !== "POST" || request.url !== DESKTOP_STORE_SERVICE_PATH
      || request.headers.host !== expectedHost || request.headers.origin) {
      fail("STORE_SERVICE_BROKER_FORBIDDEN", 403);
    }
    if (!String(request.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
      fail("STORE_SERVICE_REQUEST_INVALID");
    }
    const body = await readBody(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("STORE_SERVICE_REQUEST_INVALID");
    let result;
    if (body.action === "service-register") {
      result = services.register(body);
      try {
        await afterRegister?.(services.resolveServiceAuthority(body.appId));
      } catch (error) {
        services.invalidateProcess({ appId: body.appId, pid: body.pid });
        throw error;
      }
    } else if (body.action === "authority-ui-attach") {
      result = await services.attachUiSession(body, request.headers["x-bc-app-session"]);
    } else if (body.action === "ui-session-introspect") {
      result = await services.introspectUiSession(body, request.headers["x-bc-store-service"]);
    } else if (body.action === "projection-append") {
      result = await services.projectionAppend(body, request.headers["x-bc-store-service"]);
    } else if (body.action === "service-unregister") {
      result = services.unregister(body, request.headers["x-bc-store-service"]);
    } else {
      fail("STORE_SERVICE_ACTION_UNSUPPORTED", 404);
    }
    return { statusCode: 200, body: { ok: true, result } };
  } catch (error) {
    return {
      statusCode: Number(error?.statusCode) || 400,
      body: { ok: false, errorCode: String(error?.code ?? "STORE_SERVICE_BROKER_FAILED") },
    };
  }
}

export async function pushStoreServiceReferenceProjection({
  registration,
  projection,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_AUTHORITY_TIMEOUT_MS,
} = {}) {
  if (RETIRED_APP_IDS.has(String(registration?.appId ?? "").trim())) fail("STORE_SERVICE_FEATURE_RETIRED", 410);
  if (!registration?.serviceCredential || typeof fetchImpl !== "function") fail("STORE_SERVICE_NOT_READY", 503);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(500, Math.min(5_000, Number(timeoutMs) || DEFAULT_AUTHORITY_TIMEOUT_MS)));
  timeout.unref?.();
  try {
    const response = await fetchImpl(`${registration.serviceOrigin}/api/workroom/v2/reference-projection`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", "x-bc-store-service": registration.serviceCredential },
      body: JSON.stringify({
        contractVersion: 2,
        appId: registration.appId,
        serviceInstanceId: registration.serviceInstanceId,
        serviceGeneration: registration.serviceGeneration,
        realmId: registration.realmId,
        storeId: registration.storeId,
        projection,
      }),
      signal: controller.signal,
    });
    if (response.status < 200 || response.status >= 300) fail("WORKROOM_REFERENCE_PROJECTION_UNAVAILABLE", 503);
    const result = await response.json();
    if (result?.contractVersion !== 2 || result.installed !== true
      || result.projectionType !== projection?.projectionType || result.revision !== projection?.revision) {
      fail("WORKROOM_REFERENCE_PROJECTION_INVALID", 503);
    }
    return result;
  } catch (error) {
    if (error instanceof DesktopAuthorityServiceError) throw error;
    fail("WORKROOM_REFERENCE_PROJECTION_UNAVAILABLE", 503);
  } finally {
    clearTimeout(timeout);
  }
}

export async function pushStoreServiceUiSession({
  registration,
  uiSession,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_AUTHORITY_TIMEOUT_MS,
} = {}) {
  if (!registration?.serviceCredential || typeof fetchImpl !== "function") fail("STORE_SERVICE_NOT_READY", 503);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(500, Math.min(5_000, Number(timeoutMs) || DEFAULT_AUTHORITY_TIMEOUT_MS)));
  timeout.unref?.();
  try {
    const response = await fetchImpl(`${registration.serviceOrigin}/api/workroom/v2/ui-session/install`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", "x-bc-store-service": registration.serviceCredential },
      body: JSON.stringify({
        contractVersion: 2,
        appId: registration.appId,
        serviceInstanceId: registration.serviceInstanceId,
        serviceGeneration: registration.serviceGeneration,
        realmId: registration.realmId,
        storeId: registration.storeId,
        uiSession,
      }),
      signal: controller.signal,
    });
    if (response.status < 200 || response.status >= 300) fail("STORE_SERVICE_UI_SESSION_UNAVAILABLE", 503);
    const result = await response.json();
    if (result?.contractVersion !== 2 || result.installed !== true
      || result.uiLaunchId !== uiSession?.uiLaunchId || result.expiresAt !== uiSession?.expiresAt) {
      fail("STORE_SERVICE_UI_SESSION_INVALID", 503);
    }
    return result;
  } catch (error) {
    if (error instanceof DesktopAuthorityServiceError) throw error;
    fail("STORE_SERVICE_UI_SESSION_UNAVAILABLE", 503);
  } finally {
    clearTimeout(timeout);
  }
}
