import { Buffer } from "node:buffer";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const DESKTOP_APP_SESSION_PATH = "/desktop/v1/app-session";
export const DESKTOP_APP_SESSION_MAX_REQUEST_BYTES = 16 * 1024;
export const DESKTOP_APP_SESSION_TICKET_TTL_MS = 15_000;

const RETIRED_APP_IDS = new Set(["marketing", "reservation"]);
const MANAGER_ROLES = new Set(["director", "hq"]);
const PUBLIC_ACTIONS = new Set([
  "redeem",
  "introspect",
  "activity",
  "lock",
  "close",
  "authority-register",
  "authority-unregister",
]);
const DEFAULT_IDLE_MS = 8 * 60 * 60_000;
const MAX_IDLE_MS = 24 * 60 * 60_000;
const MAX_ACTIVITY_IDS = 256;

export class DesktopAppSessionError extends Error {
  constructor(code, statusCode = 400) {
    super(code);
    this.name = "DesktopAppSessionError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function nowMs(clock) {
  const value = typeof clock === "function" ? clock() : clock;
  const timestamp = value instanceof Date ? value.getTime() : Date.parse(String(value));
  if (!Number.isFinite(timestamp)) throw new TypeError("desktop app session clock must return a valid date");
  return timestamp;
}

function iso(timestamp) {
  return new Date(timestamp).toISOString();
}

function hashSecret(value) {
  return createHash("sha256").update(String(value), "utf8").digest("base64url");
}

function randomSecret(random) {
  const bytes = Buffer.from(random(32));
  if (bytes.length !== 32) throw new DesktopAppSessionError("SECURE_RANDOM_FAILED", 503);
  return bytes.toString("hex");
}

function safeTextEqual(left, right) {
  const a = Buffer.from(String(left), "utf8");
  const b = Buffer.from(String(right), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function opaqueId(value, field) {
  const normalized = String(value ?? "").trim();
  if (!/^[A-Za-z0-9_.~-]{8,160}$/.test(normalized)) {
    throw new DesktopAppSessionError(`INVALID_${field.toUpperCase()}`);
  }
  return normalized;
}

function supportedAppId(value) {
  const appId = String(value ?? "").trim();
  if (RETIRED_APP_IDS.has(appId)) throw new DesktopAppSessionError("APP_SESSION_FEATURE_RETIRED", 410);
  throw new DesktopAppSessionError("APP_SESSION_UNSUPPORTED_APP");
}

function validPid(value) {
  const pid = Number(value);
  if (!Number.isSafeInteger(pid) || pid < 1) throw new DesktopAppSessionError("INVALID_PROCESS_ID");
  return pid;
}

function validSecret(value, field) {
  const secret = String(value ?? "").trim();
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(secret)) {
    throw new DesktopAppSessionError(`INVALID_${field.toUpperCase()}`, 401);
  }
  return secret;
}

function serviceOrigin(value) {
  let parsed;
  try { parsed = new URL(String(value ?? "")); } catch {
    throw new DesktopAppSessionError("AUTHORITY_SERVICE_ORIGIN_INVALID");
  }
  const port = Number(parsed.port);
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || parsed.pathname !== "/"
    || parsed.search || parsed.hash || parsed.username || parsed.password
    || !Number.isSafeInteger(port) || port < 1024 || port > 65_535) {
    throw new DesktopAppSessionError("AUTHORITY_SERVICE_ORIGIN_INVALID");
  }
  return parsed.origin;
}

function parentExpiryMs(parent) {
  const timestamp = Date.parse(String(parent?.expiresAt ?? ""));
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function permissionScopes(appId, role) {
  const scopes = [
    "marketing.transaction.read",
    "marketing.refund.manage",
    "marketing.material.fact.write",
  ];
  if (MANAGER_ROLES.has(role)) scopes.push("marketing.sales.aggregate.read", "marketing.policy.manage");
  return scopes;
}

function safeActor(parent) {
  const actor = parent?.actor ?? {};
  const role = String(actor.role ?? "").trim();
  const employmentState = String(actor.employmentState ?? "").trim();
  const projection = {
    staffId: String(actor.staffId ?? "").trim(),
    displayName: String(actor.displayName ?? actor.staffId ?? "").trim(),
    role,
    storeId: String(actor.storeId ?? "").trim(),
    employmentState,
  };
  if (!projection.staffId || !projection.displayName || !["therapist", "director", "hq"].includes(role)
    || !projection.storeId || employmentState !== "active") {
    throw new DesktopAppSessionError("AUTH_REQUIRED", 401);
  }
  return projection;
}

function clampIdleMs(value) {
  const minutes = Number(value);
  if (!Number.isFinite(minutes)) return DEFAULT_IDLE_MS;
  return Math.max(60_000, Math.min(MAX_IDLE_MS, Math.round(minutes * 60_000)));
}

function failureStatus(code) {
  if (["AUTH_REQUIRED", "SESSION_EXPIRED", "LAUNCH_TICKET_INVALID", "LAUNCH_TICKET_EXPIRED",
    "APP_SESSION_INVALID", "APP_SESSION_MISMATCH"].includes(code)) return 401;
  if (code === "APP_SESSION_FORBIDDEN") return 403;
  if (["LAUNCH_TICKET_UNBOUND", "APP_SESSION_LOCKED"].includes(code)) return 409;
  if (code === "REQUEST_TOO_LARGE") return 413;
  if (code === "REQUEST_TIMEOUT") return 408;
  return 400;
}

export function createDesktopAppSessions({
  now = () => new Date(),
  random = (size) => randomBytes(size),
  getParentSession,
  touchParentSession = null,
  lockParentSession = null,
  brokerOrigin = "http://127.0.0.1:43184",
  ticketTtlMs = DESKTOP_APP_SESSION_TICKET_TTL_MS,
} = {}) {
  if (typeof getParentSession !== "function") throw new TypeError("getParentSession is required");
  const tickets = new Map();
  const sessions = new Map();
  const authorityRegistrations = new Map();
  let observedGeneration = null;
  let idleWindowMs = DEFAULT_IDLE_MS;
  let lastActivityAtMs = null;
  let idleDeadlineMs = null;

  function currentTimestamp() {
    return nowMs(now);
  }

  function invalidateAll() {
    tickets.clear();
    sessions.clear();
    authorityRegistrations.clear();
    lastActivityAtMs = null;
    idleDeadlineMs = null;
  }

  function parentSnapshot({ touch = false } = {}) {
    let parent = null;
    try {
      parent = getParentSession();
      parent = parent?.authenticated ? { ...parent, actor: safeActor(parent), expiresAtMs: parentExpiryMs(parent) } : null;
    } catch {
      parent = null;
    }
    const current = currentTimestamp();
    for (const [ticketHash, ticket] of tickets) {
      if (ticket.expiresAtMs <= current) tickets.delete(ticketHash);
    }
    for (const [tokenHash, session] of sessions) {
      if (session.expiresAtMs <= current) {
        sessions.delete(tokenHash);
        if (authorityRegistrations.get(session.appId)?.tokenHash === tokenHash) {
          authorityRegistrations.delete(session.appId);
        }
      }
    }
    for (const [appId, registration] of authorityRegistrations) {
      if (registration.expiresAtMs <= current || !sessions.has(registration.tokenHash)) {
        authorityRegistrations.delete(appId);
      }
    }
    if (!parent || !Number.isSafeInteger(parent.generation) || parent.generation < 1) {
      invalidateAll();
      observedGeneration = parent?.generation ?? null;
      throw new DesktopAppSessionError("AUTH_REQUIRED", 401);
    }
    if (observedGeneration !== null && observedGeneration === parent.generation
      && idleDeadlineMs !== null && idleDeadlineMs <= current) {
      try {
        lockParentSession?.({ reason: "suite_idle_expired" });
      } finally {
        invalidateAll();
        observedGeneration = parent.generation;
      }
      throw new DesktopAppSessionError("SESSION_EXPIRED", 401);
    }
    if (parent.expiresAtMs <= current) {
      invalidateAll();
      observedGeneration = parent.generation;
      throw new DesktopAppSessionError("SESSION_EXPIRED", 401);
    }
    if (observedGeneration !== null && observedGeneration !== parent.generation) invalidateAll();
    observedGeneration = parent.generation;
    if (touch && typeof touchParentSession === "function") {
      let touched = null;
      try {
        touched = touchParentSession({ idleWindowMs });
        touched = touched?.authenticated
          ? { ...touched, actor: safeActor(touched), expiresAtMs: parentExpiryMs(touched) }
          : null;
      } catch {
        touched = null;
      }
      if (!touched || touched.generation !== parent.generation || touched.expiresAtMs <= current
        || touched.actor.staffId !== parent.actor.staffId || touched.actor.role !== parent.actor.role
        || touched.actor.storeId !== parent.actor.storeId) {
        invalidateAll();
        throw new DesktopAppSessionError("SESSION_EXPIRED", 401);
      }
      parent = touched;
    }
    return parent;
  }

  function ensureSession(sessionToken, { appId, pid, touch = false } = {}) {
    const token = validSecret(sessionToken, "app_session");
    const tokenHash = hashSecret(token);
    const session = sessions.get(tokenHash);
    if (!session) throw new DesktopAppSessionError("APP_SESSION_INVALID", 401);
    const parent = parentSnapshot({ touch });
    const current = currentTimestamp();
    if (session.generation !== parent.generation || session.expiresAtMs <= current
      || (idleDeadlineMs !== null && idleDeadlineMs <= current)) {
      sessions.delete(tokenHash);
      throw new DesktopAppSessionError("SESSION_EXPIRED", 401);
    }
    if (session.appId !== supportedAppId(appId) || session.pid !== validPid(pid)) {
      throw new DesktopAppSessionError("APP_SESSION_MISMATCH", 401);
    }
    if (session.actor.staffId !== parent.actor.staffId || session.actor.role !== parent.actor.role
      || session.actor.storeId !== parent.actor.storeId || parent.actor.employmentState !== "active") {
      sessions.delete(tokenHash);
      throw new DesktopAppSessionError("APP_SESSION_MISMATCH", 401);
    }
    session.expiresAtMs = Math.min(parent.expiresAtMs, idleDeadlineMs ?? parent.expiresAtMs);
    return { session, parent, tokenHash };
  }

  function publicSession(session) {
    const currentDeadline = Math.min(session.expiresAtMs, idleDeadlineMs ?? session.expiresAtMs);
    return {
      authenticated: true,
      state: "active",
      generation: session.generation,
      actor: { ...session.actor },
      permissionScopes: [...session.permissionScopes],
      idleDeadline: iso(currentDeadline),
      expiresAt: iso(session.expiresAtMs),
      appId: session.appId,
    };
  }

  function markActivity(parent, timestamp = currentTimestamp()) {
    lastActivityAtMs = timestamp;
    idleDeadlineMs = Math.min(parent.expiresAtMs, timestamp + idleWindowMs);
    for (const session of sessions.values()) {
      if (session.generation === parent.generation) {
        session.expiresAtMs = Math.min(parent.expiresAtMs, idleDeadlineMs);
      }
    }
  }

  function issue({ appId, launchId, processNonce }) {
    const normalizedAppId = supportedAppId(appId);
    const normalizedLaunchId = opaqueId(launchId, "launch_id");
    const normalizedNonce = validSecret(processNonce, "process_nonce");
    const parent = parentSnapshot();
    const current = currentTimestamp();
    const rawTicket = randomSecret(random);
    const ticketHash = hashSecret(rawTicket);
    tickets.set(ticketHash, {
      appId: normalizedAppId,
      launchId: normalizedLaunchId,
      processNonceHash: hashSecret(normalizedNonce),
      pid: null,
      generation: parent.generation,
      actor: { ...parent.actor },
      issuedAtMs: current,
      expiresAtMs: Math.min(parent.expiresAtMs, current + Math.min(
        DESKTOP_APP_SESSION_TICKET_TTL_MS,
        Math.max(1, Number(ticketTtlMs) || 1),
      )),
    });
    return {
      launchTicket: rawTicket,
      brokerOrigin: typeof brokerOrigin === "function" ? brokerOrigin() : brokerOrigin,
      expiresAt: iso(tickets.get(ticketHash).expiresAtMs),
    };
  }

  function bindProcess({ appId, launchId, processNonce, pid }) {
    const normalizedAppId = supportedAppId(appId);
    const normalizedLaunchId = opaqueId(launchId, "launch_id");
    const nonceHash = hashSecret(validSecret(processNonce, "process_nonce"));
    const normalizedPid = validPid(pid);
    const parent = parentSnapshot();
    const current = currentTimestamp();
    const ticket = [...tickets.values()].find((candidate) => candidate.appId === normalizedAppId
      && candidate.launchId === normalizedLaunchId
      && safeTextEqual(candidate.processNonceHash, nonceHash));
    if (!ticket || ticket.expiresAtMs <= current || ticket.generation !== parent.generation || ticket.pid !== null) {
      throw new DesktopAppSessionError("LAUNCH_TICKET_INVALID", 401);
    }
    ticket.pid = normalizedPid;
    return { bound: true, appId: normalizedAppId, launchId: normalizedLaunchId, pid: normalizedPid };
  }

  function revokeLaunch({ appId, launchId, processNonce }) {
    const normalizedAppId = supportedAppId(appId);
    const normalizedLaunchId = opaqueId(launchId, "launch_id");
    const nonceHash = hashSecret(validSecret(processNonce, "process_nonce"));
    let revoked = false;
    for (const [ticketHash, ticket] of tickets) {
      if (ticket.appId === normalizedAppId && ticket.launchId === normalizedLaunchId
        && safeTextEqual(ticket.processNonceHash, nonceHash)) {
        tickets.delete(ticketHash);
        revoked = true;
      }
    }
    for (const [tokenHash, session] of sessions) {
      if (session.appId === normalizedAppId && session.launchId === normalizedLaunchId
        && safeTextEqual(session.processNonceHash, nonceHash)) {
        sessions.delete(tokenHash);
        if (authorityRegistrations.get(normalizedAppId)?.tokenHash === tokenHash) {
          authorityRegistrations.delete(normalizedAppId);
        }
        revoked = true;
      }
    }
    return { revoked, appId: normalizedAppId, launchId: normalizedLaunchId };
  }

  function redeem({ appId, launchId, processNonce, launchTicket, pid }) {
    const normalizedAppId = supportedAppId(appId);
    const normalizedLaunchId = opaqueId(launchId, "launch_id");
    const normalizedNonce = validSecret(processNonce, "process_nonce");
    const normalizedTicket = validSecret(launchTicket, "launch_ticket");
    const normalizedPid = validPid(pid);
    const ticketHash = hashSecret(normalizedTicket);
    const ticket = tickets.get(ticketHash);
    if (!ticket) throw new DesktopAppSessionError("LAUNCH_TICKET_INVALID", 401);
    tickets.delete(ticketHash);
    const parent = parentSnapshot();
    const current = currentTimestamp();
    if (ticket.expiresAtMs <= current) throw new DesktopAppSessionError("LAUNCH_TICKET_EXPIRED", 401);
    if (ticket.pid === null) throw new DesktopAppSessionError("LAUNCH_TICKET_UNBOUND", 409);
    if (ticket.appId !== normalizedAppId || ticket.launchId !== normalizedLaunchId
      || !safeTextEqual(ticket.processNonceHash, hashSecret(normalizedNonce))
      || ticket.pid !== normalizedPid || ticket.generation !== parent.generation
      || ticket.actor.staffId !== parent.actor.staffId || ticket.actor.role !== parent.actor.role
      || ticket.actor.storeId !== parent.actor.storeId) {
      throw new DesktopAppSessionError("LAUNCH_TICKET_INVALID", 401);
    }
    if (idleDeadlineMs === null || idleDeadlineMs <= current) markActivity(parent, current);
    const rawSessionToken = randomSecret(random);
    for (const [existingHash, existingSession] of sessions) {
      if (existingSession.appId === normalizedAppId && existingSession.pid === normalizedPid) {
        sessions.delete(existingHash);
        if (authorityRegistrations.get(normalizedAppId)?.tokenHash === existingHash) {
          authorityRegistrations.delete(normalizedAppId);
        }
      }
    }
    const session = {
      appId: normalizedAppId,
      launchId: normalizedLaunchId,
      processNonceHash: ticket.processNonceHash,
      pid: normalizedPid,
      generation: parent.generation,
      actor: { ...parent.actor },
      permissionScopes: permissionScopes(normalizedAppId, parent.actor.role),
      expiresAtMs: Math.min(parent.expiresAtMs, idleDeadlineMs),
      activityIds: new Set(),
    };
    sessions.set(hashSecret(rawSessionToken), session);
    return { sessionToken: rawSessionToken, ...publicSession(session) };
  }

  function introspect({ appId, pid, sessionToken }) {
    return publicSession(ensureSession(sessionToken, { appId, pid }).session);
  }

  function activity({ appId, pid, sessionToken, activityId, occurredAt }) {
    const normalizedActivityId = opaqueId(activityId, "activity_id");
    const existing = ensureSession(sessionToken, { appId, pid });
    if (existing.session.activityIds.has(normalizedActivityId)) return publicSession(existing.session);
    const parent = parentSnapshot({ touch: true });
    const current = currentTimestamp();
    const occurredAtMs = Date.parse(String(occurredAt ?? ""));
    if (!Number.isFinite(occurredAtMs) || occurredAtMs > current + 30_000 || occurredAtMs < current - 5 * 60_000) {
      throw new DesktopAppSessionError("INVALID_ACTIVITY_TIME");
    }
    markActivity(parent, current);
    existing.session.activityIds.add(normalizedActivityId);
    if (existing.session.activityIds.size > MAX_ACTIVITY_IDS) {
      existing.session.activityIds.delete(existing.session.activityIds.values().next().value);
    }
    return publicSession(existing.session);
  }

  function registerAuthority({ appId, pid, sessionToken, origin, serviceInstanceId }) {
    const found = ensureSession(sessionToken, { appId, pid });
    const normalizedOrigin = serviceOrigin(origin);
    const normalizedInstanceId = opaqueId(serviceInstanceId, "service_instance_id");
    const serviceCredential = randomSecret(random);
    const expiresAtMs = Math.min(found.session.expiresAtMs, idleDeadlineMs ?? found.session.expiresAtMs);
    const registration = {
      appId: found.session.appId,
      pid: found.session.pid,
      tokenHash: found.tokenHash,
      serviceOrigin: normalizedOrigin,
      serviceInstanceId: normalizedInstanceId,
      serviceCredential,
      generation: found.session.generation,
      storeId: found.session.actor.storeId,
      actor: { ...found.session.actor },
      permissionScopes: [...found.session.permissionScopes],
      expiresAtMs,
    };
    authorityRegistrations.set(found.session.appId, registration);
    return {
      registered: true,
      appId: registration.appId,
      serviceInstanceId: registration.serviceInstanceId,
      storeId: registration.storeId,
      sessionGeneration: registration.generation,
      expiresAt: iso(registration.expiresAtMs),
      serviceCredential,
      registeredActor: {
        ...registration.actor,
        trusted: true,
        sessionGeneration: registration.generation,
        permissionScopes: [...registration.permissionScopes],
      },
    };
  }

  function unregisterAuthority({ appId, pid, sessionToken, serviceInstanceId }) {
    const found = ensureSession(sessionToken, { appId, pid });
    const normalizedInstanceId = opaqueId(serviceInstanceId, "service_instance_id");
    const registration = authorityRegistrations.get(found.session.appId);
    const matches = registration?.tokenHash === found.tokenHash
      && registration.serviceInstanceId === normalizedInstanceId;
    if (matches) authorityRegistrations.delete(found.session.appId);
    return { unregistered: matches, appId: found.session.appId, serviceInstanceId: normalizedInstanceId };
  }

  function resolveAuthority(appId) {
    const normalizedAppId = supportedAppId(appId);
    const registration = authorityRegistrations.get(normalizedAppId);
    if (!registration) throw new DesktopAppSessionError("AUTHORITY_SERVICE_UNAVAILABLE", 503);
    const parent = parentSnapshot();
    const session = sessions.get(registration.tokenHash);
    const current = currentTimestamp();
    if (!session || registration.expiresAtMs <= current || registration.generation !== parent.generation
      || session.generation !== parent.generation || session.appId !== normalizedAppId
      || session.actor.staffId !== parent.actor.staffId || session.actor.role !== parent.actor.role
      || session.actor.storeId !== parent.actor.storeId) {
      authorityRegistrations.delete(normalizedAppId);
      throw new DesktopAppSessionError("AUTHORITY_SERVICE_UNAVAILABLE", 503);
    }
    return {
      appId: normalizedAppId,
      serviceOrigin: registration.serviceOrigin,
      serviceInstanceId: registration.serviceInstanceId,
      serviceCredential: registration.serviceCredential,
      sessionGeneration: registration.generation,
      storeId: registration.storeId,
      expiresAt: iso(registration.expiresAtMs),
      pcProcessor: {
        ...registration.actor,
        trusted: true,
        sessionGeneration: registration.generation,
      },
    };
  }

  function endSession({ action, appId, pid, sessionToken }) {
    const found = ensureSession(sessionToken, { appId, pid });
    if (action === "lock") {
      try {
        lockParentSession?.({ reason: "addon_lock", appId: found.session.appId });
      } finally {
        invalidateAll();
      }
      return { authenticated: false, state: "locked", appId: found.session.appId, scope: "suite" };
    }
    sessions.delete(found.tokenHash);
    if (authorityRegistrations.get(found.session.appId)?.tokenHash === found.tokenHash) {
      authorityRegistrations.delete(found.session.appId);
    }
    return { authenticated: false, state: "closed", appId: found.session.appId, scope: "app" };
  }

  function suiteActivity({ idleLockMinutes } = {}) {
    idleWindowMs = clampIdleMs(idleLockMinutes);
    const parent = parentSnapshot({ touch: true });
    markActivity(parent);
    return suiteStatus();
  }

  function suiteStatus({ appId = null } = {}) {
    let parent = null;
    try {
      parent = parentSnapshot();
    } catch {
      return {
        authenticated: false,
        state: "locked",
        generation: observedGeneration,
        lastActivityAt: lastActivityAtMs === null ? null : iso(lastActivityAtMs),
        idleDeadline: null,
        activeApps: [],
        appId: appId === null ? null : supportedAppId(appId),
      };
    }
    const selectedAppId = appId === null ? null : supportedAppId(appId);
    const activeApps = [...new Set([...sessions.values()]
      .filter((session) => session.generation === parent.generation)
      .map((session) => session.appId))].sort();
    return {
      authenticated: true,
      state: "active",
      generation: parent.generation,
      actor: { ...parent.actor },
      lastActivityAt: lastActivityAtMs === null ? null : iso(lastActivityAtMs),
      idleDeadline: iso(Math.min(parent.expiresAtMs, idleDeadlineMs ?? parent.expiresAtMs)),
      activeApps,
      appId: selectedAppId,
      appState: selectedAppId === null ? null : (activeApps.includes(selectedAppId) ? "active" : "closed"),
    };
  }

  function handlePublic(action, input, sessionToken) {
    if (!PUBLIC_ACTIONS.has(action)) throw new DesktopAppSessionError("UNKNOWN_APP_SESSION_ACTION");
    if (action === "redeem") return redeem(input);
    if (action === "introspect") return introspect({ ...input, sessionToken });
    if (action === "activity") return activity({ ...input, sessionToken });
    if (action === "authority-register") return registerAuthority({ ...input, sessionToken });
    if (action === "authority-unregister") return unregisterAuthority({ ...input, sessionToken });
    return endSession({ action, ...input, sessionToken });
  }

  return Object.freeze({
    issue,
    bindProcess,
    revokeLaunch,
    introspect,
    activity,
    suiteActivity,
    suiteStatus,
    resolveAuthority,
    handlePublic,
    invalidateAll,
  });
}

function assertBodyShape(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || body.protocol !== 1) {
    throw new DesktopAppSessionError("INVALID_APP_SESSION_REQUEST");
  }
  const action = String(body.action ?? "").trim();
  if (!PUBLIC_ACTIONS.has(action)) throw new DesktopAppSessionError("UNKNOWN_APP_SESSION_ACTION");
  const allowed = new Set(action === "redeem"
    ? ["protocol", "action", "appId", "launchId", "processNonce", "launchTicket", "pid"]
    : action === "activity"
      ? ["protocol", "action", "appId", "pid", "activityId", "occurredAt"]
      : action === "authority-register"
        ? ["protocol", "action", "appId", "pid", "origin", "serviceInstanceId"]
        : action === "authority-unregister"
          ? ["protocol", "action", "appId", "pid", "serviceInstanceId"]
      : ["protocol", "action", "appId", "pid"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    throw new DesktopAppSessionError("INVALID_APP_SESSION_REQUEST");
  }
  return { action, input: body };
}

async function readPublicJson(request) {
  const contentType = String(request.headers["content-type"] ?? "");
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    throw new DesktopAppSessionError("INVALID_APP_SESSION_REQUEST");
  }
  const declaredLength = Number(request.headers["content-length"]);
  if (Number.isFinite(declaredLength) && declaredLength > DESKTOP_APP_SESSION_MAX_REQUEST_BYTES) {
    throw new DesktopAppSessionError("REQUEST_TOO_LARGE", 413);
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > DESKTOP_APP_SESSION_MAX_REQUEST_BYTES) {
      throw new DesktopAppSessionError("REQUEST_TOO_LARGE", 413);
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) throw new DesktopAppSessionError("INVALID_APP_SESSION_REQUEST");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new DesktopAppSessionError("INVALID_APP_SESSION_REQUEST");
  }
}

export async function handleDesktopAppSessionHttp(request, {
  sessions,
  expectedHost,
} = {}) {
  let action = null;
  try {
    if (request.method !== "POST" || request.url !== DESKTOP_APP_SESSION_PATH) {
      throw new DesktopAppSessionError("NOT_FOUND", 404);
    }
    if (String(request.headers.host ?? "").toLowerCase() !== String(expectedHost ?? "").toLowerCase()) {
      throw new DesktopAppSessionError("APP_SESSION_FORBIDDEN", 403);
    }
    if (Object.hasOwn(request.headers, "origin") || Object.hasOwn(request.headers, "x-bc-desktop-token")) {
      throw new DesktopAppSessionError("APP_SESSION_FORBIDDEN", 403);
    }
    const parsed = assertBodyShape(await readPublicJson(request));
    action = parsed.action;
    const result = sessions.handlePublic(action, parsed.input, request.headers["x-bc-app-session"]);
    return {
      statusCode: 200,
      body: { contractVersion: 1, action, ok: true, result },
    };
  } catch (error) {
    const code = error instanceof DesktopAppSessionError ? error.code : "APP_SESSION_REQUEST_FAILED";
    return {
      statusCode: error instanceof DesktopAppSessionError ? error.statusCode : failureStatus(code),
      body: { contractVersion: 1, action, ok: false, errorCode: code },
    };
  }
}
