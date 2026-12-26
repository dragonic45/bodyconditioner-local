import { makeEntityId, withMeta } from "./clinic.js";
import { isPairedLocalAuthorizationSource } from "./offlineAuthorization.js";

export const STAFF_ROLES = Object.freeze(["therapist", "director", "hq"]);
export const STAFF_EMPLOYMENT_STATES = Object.freeze(["active", "leave", "departed"]);

export const STAFF_ERROR_CODES = Object.freeze({
  PIN_INVALID: "PIN_INVALID",
  PIN_RATE_LIMITED: "PIN_RATE_LIMITED",
  STAFF_INACTIVE: "STAFF_INACTIVE",
  FORBIDDEN: "FORBIDDEN",
  NOT_FOUND: "NOT_FOUND",
  INVALID_INPUT: "INVALID_INPUT",
});

export const STAFF_AUTH_POLICY = Object.freeze({
  pinLength: 6,
  maxAttemptsBeforeLock: 5,
  lockMs: 30_000,
  authorizationSource: "prototype-pin",
});

export const DEMO_STAFF_PIN_USAGE = Object.freeze([
  { id: "STAFF-DEMO-THERAPIST", displayName: "데모 관리사", role: "therapist", pin: "111111" },
  { id: "STAFF-DEMO-DIRECTOR", displayName: "데모 실장", role: "director", pin: "222222" },
  { id: "STAFF-DEMO-HQ", displayName: "데모 본사", role: "hq", pin: "999999" },
]);

export class StaffIdentityError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "StaffIdentityError";
    this.code = code;
    this.details = details;
  }
}

function isoNow(now = new Date()) {
  return typeof now === "string" ? now : now.toISOString();
}

function requiredString(value, field) {
  const normalized = String(value ?? "").trim();
  if (!normalized) {
    throw new StaffIdentityError(STAFF_ERROR_CODES.INVALID_INPUT, `${field} 값이 필요합니다.`, { field });
  }
  return normalized;
}

function normalizeRole(role) {
  const normalized = requiredString(role, "role");
  if (!STAFF_ROLES.includes(normalized)) {
    throw new StaffIdentityError(STAFF_ERROR_CODES.INVALID_INPUT, "지원하지 않는 직원 역할입니다.", { role });
  }
  return normalized;
}

function normalizeEmploymentState(state = "active") {
  const normalized = String(state ?? "active").trim() || "active";
  if (!STAFF_EMPLOYMENT_STATES.includes(normalized)) {
    throw new StaffIdentityError(STAFF_ERROR_CODES.INVALID_INPUT, "지원하지 않는 직원 재직 상태입니다.", { state });
  }
  return normalized;
}

function assertPin(pin) {
  const normalized = String(pin ?? "").trim();
  if (!new RegExp(`^\\d{${STAFF_AUTH_POLICY.pinLength}}$`).test(normalized)) {
    throw new StaffIdentityError(STAFF_ERROR_CODES.INVALID_INPUT, "직원 PIN은 6자리 숫자여야 합니다.", {
      field: "pin",
    });
  }
  return normalized;
}

export function resolveStaffAuthPolicy(settings = {}) {
  const security = settings?.security ?? settings ?? {};
  const maxAttempts = Number(security.pinMaxAttempts ?? STAFF_AUTH_POLICY.maxAttemptsBeforeLock);
  const lockSeconds = Number(security.pinLockSeconds ?? STAFF_AUTH_POLICY.lockMs / 1000);
  return {
    ...STAFF_AUTH_POLICY,
    maxAttemptsBeforeLock: Number.isInteger(maxAttempts) && maxAttempts > 0
      ? maxAttempts
      : STAFF_AUTH_POLICY.maxAttemptsBeforeLock,
    lockMs: Number.isFinite(lockSeconds) && lockSeconds > 0
      ? Math.round(lockSeconds * 1000)
      : STAFF_AUTH_POLICY.lockMs,
  };
}

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomHex(byteLength = 16) {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto?.getRandomValues?.(bytes);
  if (bytes.some((byte) => byte !== 0)) return bytesToHex(bytes);
  return Array.from({ length: byteLength }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(text) {
  const encoded = new TextEncoder().encode(text);
  if (globalThis.crypto?.subtle?.digest) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", encoded);
    return bytesToHex(new Uint8Array(digest));
  }
  let hash = 0x811c9dc5;
  for (const byte of encoded) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(64, "0");
}

export async function makePinVerifier(pin, salt = randomHex()) {
  const normalizedPin = assertPin(pin);
  const normalizedSalt = requiredString(salt, "salt");
  return {
    salt: normalizedSalt,
    verifier: await sha256Hex(`${normalizedSalt}:${normalizedPin}`),
    algorithm: "sha256-salted-prototype",
  };
}

export async function verifyPin(pin, credential) {
  const normalizedPin = assertPin(pin);
  const candidate = await sha256Hex(`${credential?.salt ?? ""}:${normalizedPin}`);
  return Boolean(credential?.verifier) && candidate === credential.verifier;
}

export function makeStaffId(now = new Date()) {
  return makeEntityId("STAFF", typeof now === "string" ? new Date(now) : now);
}

export function projectStaffMember(member = {}) {
  return {
    id: member.id,
    displayName: member.displayName,
    role: member.role,
    employmentState: member.employmentState,
    storeId: member.storeId,
    defaultDeviceId: member.defaultDeviceId ?? null,
    createdAt: member.createdAt ?? null,
    updatedAt: member.updatedAt ?? null,
    revision: member.revision ?? 0,
    deletedAt: member.deletedAt ?? null,
  };
}

export function actorFromStaff(member = {}) {
  return {
    id: member.id,
    displayName: member.displayName,
    role: member.role,
    storeId: member.storeId,
    authenticated: true,
    authorizationSource: STAFF_AUTH_POLICY.authorizationSource,
  };
}

export function makeStaffMember(input = {}, {
  existingMember = null,
  now = new Date(),
  deviceId,
  storeId,
} = {}) {
  const role = normalizeRole(input.role ?? existingMember?.role ?? "therapist");
  const employmentState = normalizeEmploymentState(input.employmentState ?? existingMember?.employmentState ?? "active");
  const id = existingMember?.id ?? input.id ?? makeStaffId(now);
  return withMeta({
    ...existingMember,
    id,
    storeId: requiredString(input.storeId ?? existingMember?.storeId ?? storeId, "storeId"),
    displayName: requiredString(input.displayName ?? existingMember?.displayName, "displayName"),
    role,
    employmentState,
    defaultDeviceId: String(input.defaultDeviceId ?? existingMember?.defaultDeviceId ?? "").trim() || null,
    deletedAt: null,
  }, {
    now,
    deviceId,
    revision: (Number(existingMember?.revision) || 0) + 1,
  });
}

export async function makeStaffCredential(input = {}, {
  existingCredential = null,
  now = new Date(),
  deviceId,
} = {}) {
  const staffId = requiredString(input.staffId ?? existingCredential?.staffId, "staffId");
  const storeId = requiredString(input.storeId ?? existingCredential?.storeId, "storeId");
  const pin = assertPin(input.pin);
  const verifier = await makePinVerifier(pin, input.salt);
  return withMeta({
    ...existingCredential,
    id: staffId,
    staffId,
    storeId,
    ...verifier,
    failedAttempts: 0,
    lockedUntil: null,
    lastAuthenticatedAt: null,
    deviceId: deviceId ?? existingCredential?.deviceId ?? null,
  }, {
    now,
    deviceId,
    revision: (Number(existingCredential?.revision) || 0) + 1,
  });
}

export function assertManageStaff(actor = {}, target = {}, nextPatch = {}) {
  const role = String(actor?.role ?? "");
  if (isPairedLocalAuthorizationSource(actor?.authorizationSource)) {
    throw new StaffIdentityError(STAFF_ERROR_CODES.FORBIDDEN, "직원·역할·PIN 관리는 PC 중앙 로그인에서만 가능합니다.", {
      actorRole: role,
      authorizationSource: actor.authorizationSource,
    });
  }
  if (!["director", "hq"].includes(role)) {
    throw new StaffIdentityError(STAFF_ERROR_CODES.FORBIDDEN, "직원 관리는 실장·원장 또는 본사만 가능합니다.", {
      actorRole: role,
    });
  }
  if (role === "hq") return true;

  const targetRole = String(target?.role ?? nextPatch.role ?? "therapist");
  const nextRole = String(nextPatch.role ?? targetRole);
  if (targetRole !== "therapist" || nextRole !== "therapist") {
    throw new StaffIdentityError(STAFF_ERROR_CODES.FORBIDDEN, "실장·원장은 일반 관리사 계정만 관리할 수 있습니다.", {
      targetRole,
      nextRole,
    });
  }
  return true;
}

export function assertStaffCanAuthenticate(member = {}) {
  if (!member || member.deletedAt) {
    throw new StaffIdentityError(STAFF_ERROR_CODES.NOT_FOUND, "직원을 찾을 수 없습니다.");
  }
  if (member.employmentState !== "active") {
    throw new StaffIdentityError(STAFF_ERROR_CODES.STAFF_INACTIVE, "활성 직원만 로그인할 수 있습니다.", {
      staffId: member.id,
      employmentState: member.employmentState,
    });
  }
}

export function lockedUntilDate(credential = {}, now = new Date()) {
  const lockedUntil = credential.lockedUntil ? new Date(credential.lockedUntil) : null;
  if (!lockedUntil || Number.isNaN(lockedUntil.getTime())) return null;
  return lockedUntil.getTime() > new Date(now).getTime() ? lockedUntil.toISOString() : null;
}

export function applyPinFailure(credential = {}, { now = new Date(), deviceId, policy = STAFF_AUTH_POLICY } = {}) {
  const resolvedPolicy = resolveStaffAuthPolicy(policy);
  const attempts = (Number(credential.failedAttempts) || 0) + 1;
  const lockedUntil = attempts >= resolvedPolicy.maxAttemptsBeforeLock
    ? new Date(new Date(now).getTime() + resolvedPolicy.lockMs).toISOString()
    : null;
  return withMeta({
    ...credential,
    failedAttempts: attempts,
    lockedUntil,
  }, {
    now,
    deviceId,
    revision: (Number(credential.revision) || 0) + 1,
  });
}

export function resetPinFailure(credential = {}, { now = new Date(), deviceId } = {}) {
  return withMeta({
    ...credential,
    failedAttempts: 0,
    lockedUntil: null,
    lastAuthenticatedAt: isoNow(now),
  }, {
    now,
    deviceId,
    revision: (Number(credential.revision) || 0) + 1,
  });
}

export function pinFailureError(credential = {}, { policy = STAFF_AUTH_POLICY } = {}) {
  const resolvedPolicy = resolveStaffAuthPolicy(policy);
  if (credential.lockedUntil) {
    return new StaffIdentityError(STAFF_ERROR_CODES.PIN_RATE_LIMITED, "PIN 오류가 5회 누적되어 30초 동안 잠겼습니다.", {
      remainingAttempts: 0,
      lockedUntil: credential.lockedUntil,
    });
  }
  return new StaffIdentityError(STAFF_ERROR_CODES.PIN_INVALID, "PIN이 올바르지 않습니다.", {
    remainingAttempts: Math.max(0, resolvedPolicy.maxAttemptsBeforeLock - (Number(credential.failedAttempts) || 0)),
    lockedUntil: null,
  });
}
