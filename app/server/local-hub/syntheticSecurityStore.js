import { DESKTOP_CHANNEL } from "./desktopChannel.js";
import { directoryId } from '../../src/domain/headquartersDirectory.js';
import { mkdirSync } from "node:fs";
import { Buffer } from "node:buffer";
import { dirname, resolve } from "node:path";
import {
  argon2,
  createHash,
  createHmac,
  createPublicKey,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
  verify as verifySignature,
} from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { createStaffPinRecovery } from "./staffPinRecovery.js";
import { createLocalDirectorPinRecovery } from "./directorPinRecovery.js";
import { createAdministratorIdentityJournal } from "./administratorIdentityJournal.js";
import { createLocalDirectoryAuthority } from "./directoryAuthority.js";
import { authorityHash, validateAuthoritySnapshot } from "../headquarters/directoryAuthorityProjection.js";
import { validateMobileAccountAuthorization, verifyMobileAccountAuthorEvidence, verifyMobileAccountAuthorTime } from './mobileAccountAuthorization.js';
import { createStaffEnrollment } from "./staffEnrollment.js";
import { createMasterActorGrants, isMasterGrantId } from "./masterActorGrants.js";
import { pcSessionHoursValid, MAX_CENTRAL_SESSION_HOURS } from "../../src/domain/centralSessionPolicy.js";
import { storeWorkEntitlementEvidenceState, validateStoreWorkEntitlementProof, storeMasterOverrideMatches } from "../../src/domain/storeWorkEntitlement.js";
import {
  EMERGENCY_ERROR_CODES,
  EMERGENCY_SCOPE,
  EMERGENCY_TYPES,
  emergencyCanonicalJson,
  emergencySha256Hex,
  signEmergencyPayload,
  verifyEmergencySignedObject,
} from "./emergencyAuthorization.js";

const argon2Async = promisify(argon2);

export const SYNTHETIC_SECURITY_SCHEMA_VERSION = 7;
export const DEFAULT_STAFF_PIN_ARGON2_POLICY = Object.freeze({
  algorithm: "argon2id",
  memory: 65_536,
  passes: 3,
  parallelism: 1,
  tagLength: 32,
  saltLength: 16,
});
export const DEFAULT_SECURITY_SESSION_POLICY = Object.freeze({
  maxPinFailures: 5,
  pinLockMs: 30_000,
  idleSessionMs: 10 * 60_000,
  maxSessionMs: 8 * 60 * 60_000,
  pairingReauthMs: 5 * 60_000,
  pairingCodeMs: 5 * 60_000,
  deviceAdminReauthMs: 5 * 60_000,
  signedRequestWindowMs: 120_000,
});
export const SYNTHETIC_SECURITY_SAFETY_BOUNDARY = Object.freeze({
  mode: "synthetic_security_only",
  syntheticDataOnly: true,
  realCustomerDataAllowed: false,
  lanEnabled: false,
  tlsEnabled: false,
  productionReady: false,
  warning: "합성 인증·페어링 검증 코어입니다. 실고객·LAN 운영·운영키 저장은 금지됩니다.",
});
export const SYNTHETIC_SECURITY_ERROR_CODES = Object.freeze({
  INVALID_PIN: "INVALID_PIN",
  PIN_LOCKED: "PIN_LOCKED",
  INVALID_SESSION: "INVALID_SESSION",
  SESSION_EXPIRED: "SESSION_EXPIRED",
  ROLE_NOT_ALLOWED: "ROLE_NOT_ALLOWED",
  INVALID_PAIRING_CODE: "INVALID_PAIRING_CODE",
  PAIRING_CODE_EXPIRED: "PAIRING_CODE_EXPIRED",
  PAIRING_CODE_USED: "PAIRING_CODE_USED",
  PAIRING_CODE_LOCKED: "PAIRING_CODE_LOCKED",
  FINGERPRINT_MISMATCH: "FINGERPRINT_MISMATCH",
  DEVICE_REVOKED: "DEVICE_REVOKED",
  DEVICE_NOT_FOUND: "DEVICE_NOT_FOUND",
  DEVICE_SESSION_MISMATCH: "DEVICE_SESSION_MISMATCH",
  NONCE_REPLAY: "NONCE_REPLAY",
  REQUEST_EXPIRED: "REQUEST_EXPIRED",
  REQUEST_NOT_YET_VALID: "REQUEST_NOT_YET_VALID",
  REALM_MISMATCH: "REALM_MISMATCH",
  SIGNATURE_INVALID: "SIGNATURE_INVALID",
  PAIRING_CODE_CANCELLED: "PAIRING_CODE_CANCELLED",
  LAN_PAIRING_BINDING_INVALID: "LAN_PAIRING_BINDING_INVALID",
  INVALID_AUTH_GRANT: "INVALID_AUTH_GRANT",
  AUTH_GRANT_EXPIRED: "AUTH_GRANT_EXPIRED",
  INVALID_OFFLINE_AUTHORIZATION: "INVALID_OFFLINE_AUTHORIZATION",
  AUTHOR_AUTHORIZATION_REVIEW_REQUIRED: "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED",
  AUTHORITY_RECOVERY_REVIEW_REQUIRED: "AUTHORITY_RECOVERY_REVIEW_REQUIRED",
  DEVICE_RECOVERY_CONFIRMATION_REQUIRED: "DEVICE_RECOVERY_CONFIRMATION_REQUIRED",
  DEVICE_RECOVERY_IDENTITY_CONFLICT: "DEVICE_RECOVERY_IDENTITY_CONFLICT",
  INVALID_REQUEST: "INVALID_REQUEST",
  HQ_ALREADY_CONFIGURED: "HQ_ALREADY_CONFIGURED",
  HQ_BOOTSTRAP_CONFIRMATION_REQUIRED: "HQ_BOOTSTRAP_CONFIRMATION_REQUIRED",
  FIRST_OWNER_ALREADY_CONFIGURED: "FIRST_OWNER_ALREADY_CONFIGURED",
  LAST_ACTIVE_HQ: "LAST_ACTIVE_HQ",
  EMERGENCY_PROOF_INVALID: EMERGENCY_ERROR_CODES.INVALID,
  EMERGENCY_PROOF_REVIEW_REQUIRED: EMERGENCY_ERROR_CODES.REVIEW_REQUIRED,
  EMERGENCY_PROVISIONING_UNAVAILABLE: EMERGENCY_ERROR_CODES.UNAVAILABLE,
});

const STAFF_ROLES = Object.freeze(["therapist", "director", "hq"]);
const STAFF_EMPLOYMENT_STATES = Object.freeze(["active", "leave", "departed"]);
const AUTH_GRANT_KINDS = Object.freeze(["request", "attribution"]);
const MANAGER_ROLES = new Set(["director", "hq"]);

export class SyntheticSecurityError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "SyntheticSecurityError";
    this.code = code;
    this.details = details;
  }
}

function normalizeDatabasePath(databasePath) {
  if (databasePath === ":memory:") return databasePath;
  const absolutePath = resolve(databasePath);
  mkdirSync(dirname(absolutePath), { recursive: true });
  return absolutePath;
}

function toNowMs(now) {
  const value = typeof now === "function" ? now() : now;
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

function toIso(ms) {
  return new Date(ms).toISOString();
}

function parseStrictUtcIsoInstantMs(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(
    String(value ?? ""),
  );
  if (!match) return NaN;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fractionText = ""] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const millisecond = Number(fractionText.padEnd(3, "0"));
  if (month < 1 || month > 12 || day < 1 || day > 31
    || hour > 23 || minute > 59 || second > 59) return NaN;
  const instant = new Date(0);
  instant.setUTCFullYear(year, month - 1, day);
  instant.setUTCHours(hour, minute, second, millisecond);
  if (instant.getUTCFullYear() !== year || instant.getUTCMonth() !== month - 1
    || instant.getUTCDate() !== day || instant.getUTCHours() !== hour
    || instant.getUTCMinutes() !== minute || instant.getUTCSeconds() !== second
    || instant.getUTCMilliseconds() !== millisecond) return NaN;
  return instant.getTime();
}

function base64url(buffer) {
  return Buffer.from(buffer).toString("base64url");
}

function fromBase64url(value) {
  return Buffer.from(String(value), "base64url");
}

function sha256Buffer(value) {
  return createHash("sha256").update(value).digest();
}

function sha256Base64url(value) {
  return `sha256:${base64url(sha256Buffer(value))}`;
}

function normalizeSecurityPepper(securityPepper) {
  const pepper = Buffer.isBuffer(securityPepper) || ArrayBuffer.isView(securityPepper)
    ? Buffer.from(securityPepper)
    : Buffer.from(securityPepper ?? "", "utf8");
  if (pepper.length < 32) {
    throw new SyntheticSecurityError(
      SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
      "securityPepper는 최소 32 bytes 이상이어야 합니다.",
    );
  }
  return pepper;
}

function hmacSha256Base64url(securityPepper, ...parts) {
  const hmac = createHmac("sha256", securityPepper);
  for (const part of parts) {
    const text = String(part);
    hmac.update(Buffer.byteLength(text, "utf8").toString(10));
    hmac.update(":");
    hmac.update(text);
    hmac.update("|");
  }
  return `hmac-sha256:${base64url(hmac.digest())}`;
}

function pepperedPinInput({ securityPepper, realmId, staffId, pin }) {
  return Buffer.from(hmacSha256Base64url(
    securityPepper,
    "bc-pin-v1",
    realmId,
    staffId,
    pin,
  ), "utf8");
}

function hashToken({ securityPepper, realmId, token }) {
  return hmacSha256Base64url(securityPepper, "bc-token-v1", realmId, token);
}

function hashPairingCode({ securityPepper, realmId, code }) {
  return hmacSha256Base64url(securityPepper, "bc-pairing-v1", realmId, code);
}

function hashAuthGrant({ securityPepper, realmId, authGrantId }) {
  return hmacSha256Base64url(securityPepper, "bc-auth-grant-v1", realmId, authGrantId);
}

function hashOfflineAuthorizationId({ securityPepper, realmId, offlineAuthorizationId }) {
  return hmacSha256Base64url(
    securityPepper,
    "bc-offline-author-id-v1",
    realmId,
    offlineAuthorizationId,
  );
}

function hashOfflineResumeSecret({ securityPepper, realmId, resumeSecret }) {
  return hmacSha256Base64url(
    securityPepper,
    "bc-offline-resume-secret-v1",
    realmId,
    resumeSecret,
  );
}

function constantTimeEqual(a, b) {
  const left = Buffer.isBuffer(a) ? a : Buffer.from(String(a));
  const right = Buffer.isBuffer(b) ? b : Buffer.from(String(b));
  if (left.length !== right.length) {
    timingSafeEqual(left, left);
    return false;
  }
  return timingSafeEqual(left, right);
}

function assertSixDigitPin(pin) {
  if (!/^\d{6}$/.test(String(pin))) {
    throw new SyntheticSecurityError(
      SYNTHETIC_SECURITY_ERROR_CODES.INVALID_PIN,
      "직원 PIN은 6자리 숫자여야 합니다.",
    );
  }
}

function normalizeRole(role) {
  const normalized = String(role ?? "therapist").trim().toLowerCase();
  if (!STAFF_ROLES.includes(normalized)) {
    throw new SyntheticSecurityError(
      SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
      "지원하지 않는 직원 역할입니다.",
    );
  }
  return normalized;
}

function normalizeEmploymentState(employmentState) {
  const normalized = String(employmentState ?? "active").trim().toLowerCase();
  if (!STAFF_EMPLOYMENT_STATES.includes(normalized)) {
    throw new SyntheticSecurityError(
      SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
      "지원하지 않는 직원 재직 상태입니다.",
    );
  }
  return normalized;
}

function normalizePlatform(platform) {
  const normalized = String(platform ?? "").trim().toLowerCase();
  if (!["android", "windows", "pc", "foldable", "demo"].includes(normalized)) {
    throw new SyntheticSecurityError(
      SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
      "지원하지 않는 장치 플랫폼입니다.",
    );
  }
  return normalized;
}

function normalizeAuthGrantKind(kind = "request") {
  const normalized = String(kind ?? "request").trim().toLowerCase();
  if (!AUTH_GRANT_KINDS.includes(normalized)) {
    throw new SyntheticSecurityError(
      SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
      "지원하지 않는 권한 임대 종류입니다.",
    );
  }
  return normalized;
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
        "서명 본문에는 유한한 JSON 값만 사용할 수 있습니다.",
      );
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  return `{${Object.keys(value).sort().map((key) => {
    const item = value[key];
    if (item === undefined || typeof item === "function" || typeof item === "symbol") {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
        "서명 본문에는 JSON으로 표현 가능한 값만 사용할 수 있습니다.",
      );
    }
    return `${JSON.stringify(key)}:${canonicalJson(item)}`;
  }).join(",")}}`;
}

export function computeBodySha256(body = "") {
  if (Buffer.isBuffer(body)) return sha256Base64url(body);
  if (typeof body === "string") return sha256Base64url(Buffer.from(body, "utf8"));
  return sha256Base64url(Buffer.from(canonicalJson(body), "utf8"));
}

export function computePublicKeyFingerprint(publicKeyPem) {
  const key = createPublicKey(publicKeyPem);
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new SyntheticSecurityError(
      SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
      "장치 공개키는 ECDSA P-256 공개키여야 합니다.",
    );
  }
  const der = key.export({ type: "spki", format: "der" });
  return sha256Base64url(der);
}

export function canonicalSignedRequest({
  deviceId,
  realmId,
  nonce,
  timestamp,
  method,
  path,
  bodySha256,
}) {
  return [
    `deviceId:${String(deviceId)}`,
    `realmId:${String(realmId)}`,
    `nonce:${String(nonce)}`,
    `timestamp:${String(timestamp)}`,
    `method:${String(method).toUpperCase()}`,
    `path:${String(path)}`,
    `bodySha256:${String(bodySha256)}`,
  ].join("\n");
}

async function derivePinHash(message, salt, policy) {
  return argon2Async(policy.algorithm, {
    message,
    nonce: salt,
    parallelism: policy.parallelism,
    tagLength: policy.tagLength,
    memory: policy.memory,
    passes: policy.passes,
  });
}

function initializeSchema(db, realmId) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;

    CREATE TABLE IF NOT EXISTS security_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_credentials (
      staff_id TEXT PRIMARY KEY,
      display_name TEXT,
      store_id TEXT NOT NULL DEFAULT 'STORE-DEFAULT',
      role TEXT NOT NULL,
      pin_salt TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      pin_policy_json TEXT NOT NULL,
      staff_auth_version INTEGER NOT NULL DEFAULT 1,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until_ms INTEGER,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      session_id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL,
      staff_id TEXT NOT NULL,
      role TEXT NOT NULL,
      purpose TEXT NOT NULL,
      issued_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      idle_expires_at_ms INTEGER NOT NULL,
      last_seen_at_ms INTEGER NOT NULL,
      consumed_at_ms INTEGER,
      device_id TEXT,
      device_grant_epoch INTEGER,
      staff_auth_version INTEGER,
      FOREIGN KEY (staff_id) REFERENCES staff_credentials(staff_id)
    );

    CREATE TABLE IF NOT EXISTS pairing_codes (
      code_id TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL,
      issued_by_actor TEXT NOT NULL,
      issued_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      used_at_ms INTEGER,
      used_by_device TEXT,
      cancelled_at_ms INTEGER,
      cancelled_by_actor TEXT,
      cancel_reason TEXT,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until_ms INTEGER,
      lan_runtime_id TEXT,
      lan_session_id TEXT,
      lan_device_id TEXT,
      lan_public_key_fingerprint TEXT,
      lan_mode TEXT,
      lan_endpoint TEXT,
      lan_hub_spki_sha256 TEXT,
      lan_previous_hub_spki_sha256 TEXT,
      lan_transcript_hash TEXT
    );

    CREATE TABLE IF NOT EXISTS devices (
      device_id TEXT PRIMARY KEY,
      realm_id TEXT NOT NULL,
      public_key_pem TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      platform TEXT NOT NULL,
      name TEXT NOT NULL,
      store_id TEXT NOT NULL DEFAULT 'STORE-DEFAULT',
      status TEXT NOT NULL,
      grant_epoch INTEGER NOT NULL DEFAULT 1,
      created_at_ms INTEGER NOT NULL,
      revoked_at_ms INTEGER,
      revoked_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS device_recovery_registrations (
      device_id TEXT PRIMARY KEY,
      recovery_registration_id TEXT NOT NULL UNIQUE,
      authority_instance_id TEXT NOT NULL,
      previous_hub_spki_sha256 TEXT NOT NULL,
      recovered_at_ms INTEGER NOT NULL,
      recovered_by_staff_id TEXT NOT NULL,
      FOREIGN KEY (device_id) REFERENCES devices(device_id),
      FOREIGN KEY (recovered_by_staff_id) REFERENCES staff_credentials(staff_id)
    );

    CREATE TABLE IF NOT EXISTS auth_grants (
      grant_hash TEXT PRIMARY KEY,
      realm_id TEXT NOT NULL,
      grant_kind TEXT NOT NULL DEFAULT 'request',
      device_id TEXT NOT NULL,
      staff_id TEXT NOT NULL,
      role TEXT NOT NULL,
      store_id TEXT NOT NULL,
      grant_epoch INTEGER NOT NULL,
      staff_auth_version INTEGER,
      issued_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      revoked_at_ms INTEGER,
      FOREIGN KEY (device_id) REFERENCES devices(device_id),
      FOREIGN KEY (staff_id) REFERENCES staff_credentials(staff_id)
    );

    CREATE TABLE IF NOT EXISTS store_device_leases (
      lease_id TEXT PRIMARY KEY,
      scope_key TEXT NOT NULL,
      local_store_id TEXT NOT NULL,
      organization_id TEXT,
      central_store_id TEXT,
      destination_id TEXT,
      period_kind TEXT,
      device_id TEXT NOT NULL,
      device_kind TEXT NOT NULL,
      staff_id TEXT NOT NULL,
      auth_grant_id TEXT NOT NULL,
      proof_sequence INTEGER,
      policy_json TEXT NOT NULL,
      acquired_at_ms INTEGER NOT NULL,
      renewed_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      released_at_ms INTEGER,
      release_reason TEXT,
      UNIQUE(scope_key, device_kind, device_id)
    );

    CREATE TABLE IF NOT EXISTS store_device_lease_denials (
      denial_key TEXT PRIMARY KEY,
      scope_key TEXT NOT NULL,
      local_store_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      device_kind TEXT NOT NULL,
      code TEXT NOT NULL,
      recorded_at_ms INTEGER NOT NULL,
      policy_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS offline_author_entitlements (
      entitlement_hash TEXT PRIMARY KEY,
      resume_secret_hash TEXT NOT NULL,
      realm_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      staff_id TEXT NOT NULL,
      role TEXT NOT NULL,
      store_id TEXT NOT NULL,
      staff_auth_version INTEGER NOT NULL,
      device_grant_epoch INTEGER NOT NULL,
      issued_at_ms INTEGER NOT NULL,
      registered_at_ms INTEGER,
      authorization_source TEXT NOT NULL DEFAULT 'online-pin',
      proof_hash TEXT,
      revoked_at_ms INTEGER,
      FOREIGN KEY (device_id) REFERENCES devices(device_id),
      FOREIGN KEY (staff_id) REFERENCES staff_credentials(staff_id)
    );

    CREATE TABLE IF NOT EXISTS request_nonces (
      device_id TEXT NOT NULL,
      nonce TEXT NOT NULL,
      seen_at_ms INTEGER NOT NULL,
      PRIMARY KEY (device_id, nonce),
      FOREIGN KEY (device_id) REFERENCES devices(device_id)
    );

    CREATE TABLE IF NOT EXISTS remote_sync_requests (
      request_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL,
      realm_id TEXT NOT NULL,
      store_id TEXT NOT NULL,
      target_device_id TEXT NOT NULL,
      requested_by_staff_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('queued', 'received', 'needs_attention', 'pc_acknowledged', 'cancelled')),
      accepted_at_ms INTEGER NOT NULL,
      received_at_ms INTEGER,
      last_offered_high_watermark INTEGER NOT NULL DEFAULT 0,
      last_push_at_ms INTEGER,
      last_push_offered_high_watermark INTEGER NOT NULL DEFAULT 0,
      zero_outbox_at_ms INTEGER,
      zero_outbox_offered_high_watermark INTEGER NOT NULL DEFAULT 0,
      acknowledged_count INTEGER NOT NULL DEFAULT 0,
      rejected_count INTEGER NOT NULL DEFAULT 0,
      received_count INTEGER NOT NULL DEFAULT 0,
      pending_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      applied_through_server_seq INTEGER NOT NULL DEFAULT 0,
      pc_acknowledged_at_ms INTEGER,
      cancelled_at_ms INTEGER,
      UNIQUE (realm_id, target_device_id, idempotency_key),
      FOREIGN KEY (target_device_id) REFERENCES devices(device_id),
      FOREIGN KEY (requested_by_staff_id) REFERENCES staff_credentials(staff_id)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS one_open_remote_sync_request_per_device
      ON remote_sync_requests(realm_id, target_device_id)
      WHERE state IN ('queued', 'received', 'needs_attention');

    CREATE TABLE IF NOT EXISTS remote_sync_request_idempotency (
      realm_id TEXT NOT NULL,
      target_device_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      request_id TEXT NOT NULL,
      recorded_at_ms INTEGER NOT NULL,
      PRIMARY KEY (realm_id, target_device_id, idempotency_key),
      FOREIGN KEY (request_id) REFERENCES remote_sync_requests(request_id)
    );

    CREATE TABLE IF NOT EXISTS emergency_delegations (
      delegation_id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL,
      delegation_epoch INTEGER NOT NULL,
      snapshot_revision INTEGER NOT NULL,
      signed_json TEXT NOT NULL,
      approver_staff_id TEXT NOT NULL,
      approver_device_id TEXT NOT NULL,
      issued_at_ms INTEGER NOT NULL,
      active INTEGER NOT NULL,
      revoked_at_ms INTEGER,
      revoked_by_staff_id TEXT,
      revoke_reason TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS one_active_emergency_delegation_per_store
      ON emergency_delegations(store_id) WHERE active = 1;

    CREATE TABLE IF NOT EXISTS emergency_authorization_archives (
      entitlement_hash TEXT PRIMARY KEY,
      proof_hash TEXT NOT NULL UNIQUE,
      request_hash TEXT NOT NULL UNIQUE,
      request_nonce TEXT NOT NULL,
      target_device_id TEXT NOT NULL,
      delegation_id TEXT NOT NULL,
      delegation_epoch INTEGER NOT NULL,
      approved_at_ms INTEGER NOT NULL,
      registered_at_ms INTEGER NOT NULL,
      proof_json TEXT NOT NULL,
      UNIQUE(target_device_id, request_nonce)
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor TEXT,
      device TEXT,
      action TEXT NOT NULL,
      result TEXT NOT NULL,
      time TEXT NOT NULL,
      reason TEXT
    );
  `);

  const staffColumns = db.prepare("PRAGMA table_info(staff_credentials)").all()
    .map((column) => column.name);
  if (!staffColumns.includes("display_name")) {
    db.exec("ALTER TABLE staff_credentials ADD COLUMN display_name TEXT");
  }
  if (!staffColumns.includes("store_id")) {
    db.exec("ALTER TABLE staff_credentials ADD COLUMN store_id TEXT NOT NULL DEFAULT 'STORE-DEFAULT'");
  }
  if (!staffColumns.includes("employment_state")) {
    db.exec("ALTER TABLE staff_credentials ADD COLUMN employment_state TEXT NOT NULL DEFAULT 'active'");
  }
  if (!staffColumns.includes("staff_auth_version")) {
    db.exec("ALTER TABLE staff_credentials ADD COLUMN staff_auth_version INTEGER NOT NULL DEFAULT 1");
  }

  const sessionColumns = db.prepare("PRAGMA table_info(sessions)").all()
    .map((column) => column.name);
  if (!sessionColumns.includes("device_id")) {
    db.exec("ALTER TABLE sessions ADD COLUMN device_id TEXT");
  }
  if (!sessionColumns.includes("device_grant_epoch")) {
    db.exec("ALTER TABLE sessions ADD COLUMN device_grant_epoch INTEGER");
  }
  if (!sessionColumns.includes("staff_auth_version")) {
    db.exec("ALTER TABLE sessions ADD COLUMN staff_auth_version INTEGER");
  }

  const pairingColumns = db.prepare("PRAGMA table_info(pairing_codes)").all()
    .map((column) => column.name);
  if (!pairingColumns.includes("cancelled_at_ms")) {
    db.exec("ALTER TABLE pairing_codes ADD COLUMN cancelled_at_ms INTEGER");
  }
  if (!pairingColumns.includes("cancelled_by_actor")) {
    db.exec("ALTER TABLE pairing_codes ADD COLUMN cancelled_by_actor TEXT");
  }
  if (!pairingColumns.includes("cancel_reason")) {
    db.exec("ALTER TABLE pairing_codes ADD COLUMN cancel_reason TEXT");
  }
  if (!pairingColumns.includes("failed_attempts")) {
    db.exec("ALTER TABLE pairing_codes ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0");
  }
  if (!pairingColumns.includes("locked_until_ms")) {
    db.exec("ALTER TABLE pairing_codes ADD COLUMN locked_until_ms INTEGER");
  }
  for (const column of [
    "lan_runtime_id", "lan_session_id", "lan_device_id", "lan_public_key_fingerprint",
    "lan_mode", "lan_endpoint", "lan_hub_spki_sha256", "lan_previous_hub_spki_sha256",
    "lan_transcript_hash",
  ]) {
    if (!pairingColumns.includes(column)) db.exec(`ALTER TABLE pairing_codes ADD COLUMN ${column} TEXT`);
  }

  const deviceColumns = db.prepare("PRAGMA table_info(devices)").all()
    .map((column) => column.name);
  if (!deviceColumns.includes("grant_epoch")) {
    db.exec("ALTER TABLE devices ADD COLUMN grant_epoch INTEGER NOT NULL DEFAULT 1");
  }
  if (!deviceColumns.includes("store_id")) {
    db.exec("ALTER TABLE devices ADD COLUMN store_id TEXT NOT NULL DEFAULT 'STORE-DEFAULT'");
  }

  const offlineColumns = db.prepare("PRAGMA table_info(offline_author_entitlements)").all()
    .map((column) => column.name);
  if (!offlineColumns.includes("registered_at_ms")) db.exec("ALTER TABLE offline_author_entitlements ADD COLUMN registered_at_ms INTEGER");
  if (!offlineColumns.includes("authorization_source")) db.exec("ALTER TABLE offline_author_entitlements ADD COLUMN authorization_source TEXT NOT NULL DEFAULT 'online-pin'");
  if (!offlineColumns.includes("proof_hash")) db.exec("ALTER TABLE offline_author_entitlements ADD COLUMN proof_hash TEXT");
  if (!offlineColumns.includes("central_session_id")) db.exec("ALTER TABLE offline_author_entitlements ADD COLUMN central_session_id TEXT");
  // Central mobile sessions are separate from the PC's saved email login.
  // Persist only local binding evidence, never a central token or password.
  db.exec(`CREATE TABLE IF NOT EXISTS mobile_central_sessions (
    session_id TEXT PRIMARY KEY, device_id TEXT NOT NULL, context_json TEXT NOT NULL,
    expires_at_ms INTEGER NOT NULL, ended_at_ms INTEGER
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS mobile_account_approvals (
    approval_id TEXT PRIMARY KEY, device_id TEXT NOT NULL, value_json TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS mobile_account_authorizations (
    entitlement_hash TEXT PRIMARY KEY, approval_id TEXT NOT NULL, receipt_hash TEXT NOT NULL,
    issued_at_ms INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL, value_json TEXT NOT NULL
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS staff_private_approvals (
    approval_id TEXT PRIMARY KEY, revision TEXT NOT NULL, approved_at_ms INTEGER NOT NULL,
    approved_by_staff_id TEXT NOT NULL
  )`);

  const authGrantColumns = db.prepare("PRAGMA table_info(auth_grants)").all()
    .map((column) => column.name);
  if (!authGrantColumns.includes("grant_kind")) {
    db.exec("ALTER TABLE auth_grants ADD COLUMN grant_kind TEXT NOT NULL DEFAULT 'request'");
  }
  if (!authGrantColumns.includes("staff_auth_version")) {
    db.exec("ALTER TABLE auth_grants ADD COLUMN staff_auth_version INTEGER");
  }
  if (!authGrantColumns.includes("central_session_id")) db.exec("ALTER TABLE auth_grants ADD COLUMN central_session_id TEXT");
  if (!authGrantColumns.includes("staff_private_approval_id")) db.exec("ALTER TABLE auth_grants ADD COLUMN staff_private_approval_id TEXT");
  if (!authGrantColumns.includes("staff_private_revision")) db.exec("ALTER TABLE auth_grants ADD COLUMN staff_private_revision TEXT");
  if (!authGrantColumns.includes("staff_private_entitlement_hash")) db.exec("ALTER TABLE auth_grants ADD COLUMN staff_private_entitlement_hash TEXT");

  const remoteSyncRequestColumns = db.prepare("PRAGMA table_info(remote_sync_requests)").all()
    .map((column) => column.name);
  if (!remoteSyncRequestColumns.includes("last_push_offered_high_watermark")) {
    db.exec("ALTER TABLE remote_sync_requests ADD COLUMN last_push_offered_high_watermark INTEGER NOT NULL DEFAULT 0");
  }
  if (!remoteSyncRequestColumns.includes("zero_outbox_at_ms")) {
    db.exec("ALTER TABLE remote_sync_requests ADD COLUMN zero_outbox_at_ms INTEGER");
  }
  if (!remoteSyncRequestColumns.includes("zero_outbox_offered_high_watermark")) {
    db.exec("ALTER TABLE remote_sync_requests ADD COLUMN zero_outbox_offered_high_watermark INTEGER NOT NULL DEFAULT 0");
  }
  db.exec(`
    INSERT OR IGNORE INTO remote_sync_request_idempotency (
      realm_id, target_device_id, idempotency_key, request_id, recorded_at_ms
    )
    SELECT realm_id, target_device_id, idempotency_key, request_id, accepted_at_ms
    FROM remote_sync_requests
  `);

  const getMeta = db.prepare("SELECT value FROM security_meta WHERE key = ?");
  const existingRealm = getMeta.get("realm_id")?.value ?? null;
  if (existingRealm && existingRealm !== realmId) {
    throw new SyntheticSecurityError(
      SYNTHETIC_SECURITY_ERROR_CODES.REALM_MISMATCH,
      "합성 보안 저장소 Realm이 일치하지 않습니다.",
    );
  }
  const setMeta = db.prepare(`
    INSERT INTO security_meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  setMeta.run("schema_version", String(SYNTHETIC_SECURITY_SCHEMA_VERSION));
  setMeta.run("realm_id", realmId);
  if (!getMeta.get("authority_instance_id")?.value) {
    setMeta.run("authority_instance_id", `authority_${randomUUID()}`);
  }
  setMeta.run("syntheticDataOnly", "true");
  setMeta.run("realCustomerDataAllowed", "false");
  setMeta.run("lanEnabled", "false");
  setMeta.run("productionReady", "false");
}

export function createSyntheticSecurityStore({
  databasePath = ":memory:",
  realmId = "demo-localhost",
  now = () => new Date(),
  pinPolicy = {},
  sessionPolicy = {},
  securityPepper,
  installationKind = "store",
} = {}) {
  if (!["store", "headquarters"].includes(installationKind)
    || (installationKind === "headquarters" && realmId !== DESKTOP_CHANNEL.headquartersRealm)) {
    throw new TypeError("Invalid installation security boundary");
  }
  if (!String(realmId).startsWith("demo-")) {
    throw new SyntheticSecurityError(
      SYNTHETIC_SECURITY_ERROR_CODES.REALM_MISMATCH,
      SYNTHETIC_SECURITY_SAFETY_BOUNDARY.warning,
    );
  }
  const resolvedPath = normalizeDatabasePath(databasePath);
  const effectiveSecurityPepper = normalizeSecurityPepper(securityPepper);
  const effectivePinPolicy = Object.freeze({
    ...DEFAULT_STAFF_PIN_ARGON2_POLICY,
    ...pinPolicy,
  });
  const effectiveSessionPolicy = Object.freeze({
    ...DEFAULT_SECURITY_SESSION_POLICY,
    ...sessionPolicy,
  });
  const db = new DatabaseSync(resolvedPath, { timeout: 5_000 });
  let emergencySigningIdentity = null;
  try {
    initializeSchema(db, realmId);
    const recordedKind = db.prepare("SELECT value FROM security_meta WHERE key = ?").get("installation_kind")?.value;
    const staffCount = Number(db.prepare("SELECT COUNT(*) AS count FROM staff_credentials").get().count);
    if ((recordedKind && recordedKind !== installationKind)
      || (!recordedKind && installationKind === "headquarters" && staffCount !== 0)) {
      throw new TypeError("Existing staff database cannot change installation kind");
    }
    db.prepare("INSERT OR IGNORE INTO security_meta (key, value) VALUES (?, ?)").run("installation_kind", installationKind);
    if (installationKind === 'store') retirePcHandoffs();
  } catch (error) {
    db.close();
    throw error;
  }

  const statements = {
    upsertStaff: db.prepare(`
      INSERT INTO staff_credentials (
        staff_id, display_name, store_id, role, employment_state, pin_salt, pin_hash, pin_policy_json,
        failed_attempts, locked_until_ms, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)
      ON CONFLICT(staff_id) DO UPDATE SET
        display_name = excluded.display_name,
        store_id = excluded.store_id,
        role = excluded.role,
        employment_state = excluded.employment_state,
        pin_salt = excluded.pin_salt,
        pin_hash = excluded.pin_hash,
        pin_policy_json = excluded.pin_policy_json,
        staff_auth_version = staff_credentials.staff_auth_version + 1,
        failed_attempts = 0,
        locked_until_ms = NULL,
        updated_at = excluded.updated_at
    `),
    getStaff: db.prepare("SELECT * FROM staff_credentials WHERE staff_id = ?"),
    headquartersCount: db.prepare("SELECT COUNT(*) AS count FROM staff_credentials WHERE role = 'hq'"),
    activeHeadquartersExcept: db.prepare("SELECT COUNT(*) AS count FROM staff_credentials WHERE role = 'hq' AND employment_state = 'active' AND staff_id <> ?"),
    insertHeadquarters: db.prepare(`INSERT INTO staff_credentials
      (staff_id, display_name, store_id, role, employment_state, pin_salt, pin_hash, pin_policy_json, failed_attempts, locked_until_ms, updated_at)
      VALUES (?, ?, ?, 'hq', 'active', ?, ?, ?, 0, NULL, ?)`),
    listStaff: db.prepare(`
      SELECT staff_id, display_name, store_id, role, employment_state, staff_auth_version, updated_at,
        CASE WHEN json_valid(pin_policy_json) THEN
          CASE WHEN json_extract(pin_policy_json, '$.algorithm') = 'argon2id'
            AND json_extract(pin_policy_json, '$.kind') IS NOT 'central_identity_only' THEN 1 ELSE 0 END
        ELSE 0 END AS can_use_pc_pin
      FROM staff_credentials
      ORDER BY
        CASE employment_state WHEN 'active' THEN 0 WHEN 'leave' THEN 1 ELSE 2 END,
        display_name COLLATE NOCASE,
        staff_id COLLATE NOCASE
    `),
    activeManagerCountExcept: db.prepare(`
      SELECT COUNT(*) AS count
      FROM staff_credentials
      WHERE employment_state = 'active'
        AND role IN ('director', 'hq')
        AND staff_id <> ?
    `),
    updateStaffMetadata: db.prepare(`
      UPDATE staff_credentials
      SET display_name = ?, store_id = ?, role = ?, employment_state = ?,
          staff_auth_version = CASE
            WHEN store_id <> ? OR role <> ? OR employment_state <> ?
            THEN staff_auth_version + 1
            ELSE staff_auth_version
          END,
          updated_at = ?
      WHERE staff_id = ?
    `),
    updateFailures: db.prepare(`
      UPDATE staff_credentials
      SET failed_attempts = ?, locked_until_ms = ?
      WHERE staff_id = ?
    `),
    resetFailures: db.prepare(`
      UPDATE staff_credentials
      SET failed_attempts = 0, locked_until_ms = NULL
      WHERE staff_id = ?
    `),
    insertSession: db.prepare(`
      INSERT INTO sessions (
        session_id, token_hash, staff_id, role, purpose,
        issued_at_ms, expires_at_ms, idle_expires_at_ms, last_seen_at_ms, consumed_at_ms,
        device_id, device_grant_epoch, staff_auth_version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
    `),
    getSession: db.prepare("SELECT * FROM sessions WHERE session_id = ?"),
    touchSession: db.prepare(`
      UPDATE sessions
      SET last_seen_at_ms = ?, idle_expires_at_ms = ?
      WHERE session_id = ?
    `),
    consumeSession: db.prepare("UPDATE sessions SET consumed_at_ms = ? WHERE session_id = ?"),
    insertPairingCode: db.prepare(`
      INSERT INTO pairing_codes (
        code_id, code_hash, issued_by_actor, issued_at_ms, expires_at_ms, used_at_ms, used_by_device
      ) VALUES (?, ?, ?, ?, ?, NULL, NULL)
    `),
    insertLanPairingCode: db.prepare(`
      INSERT INTO pairing_codes (
        code_id, code_hash, issued_by_actor, issued_at_ms, expires_at_ms, used_at_ms, used_by_device,
        lan_runtime_id, lan_session_id, lan_device_id, lan_public_key_fingerprint, lan_mode,
        lan_endpoint, lan_hub_spki_sha256, lan_previous_hub_spki_sha256, lan_transcript_hash
      ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    listPairingCodesByAge: db.prepare(`
      SELECT *
      FROM pairing_codes
      ORDER BY issued_at_ms ASC
    `),
    getPairingCode: db.prepare("SELECT * FROM pairing_codes WHERE code_id = ?"),
    cancelPairingCode: db.prepare(`
      UPDATE pairing_codes
      SET cancelled_at_ms = ?, cancelled_by_actor = ?, cancel_reason = ?
      WHERE code_id = ? AND used_at_ms IS NULL AND cancelled_at_ms IS NULL
    `),
    markPairingCodeUsed: db.prepare(`
      UPDATE pairing_codes
      SET used_at_ms = ?, used_by_device = ?
      WHERE code_id = ? AND used_at_ms IS NULL AND cancelled_at_ms IS NULL
    `),
    updatePairingFailures: db.prepare(`
      UPDATE pairing_codes
      SET failed_attempts = ?, locked_until_ms = ?
      WHERE code_id = ?
    `),
    resetPairingFailures: db.prepare(`
      UPDATE pairing_codes
      SET failed_attempts = 0, locked_until_ms = NULL
      WHERE code_id = ?
    `),
    insertDevice: db.prepare(`
      INSERT INTO devices (
        device_id, realm_id, public_key_pem, fingerprint, platform, name, store_id,
        status, grant_epoch, created_at_ms, revoked_at_ms, revoked_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, NULL, NULL)
    `),
    getDevice: db.prepare("SELECT * FROM devices WHERE device_id = ?"),
    insertRecoveryRegistration: db.prepare(`
      INSERT INTO device_recovery_registrations (
        device_id, recovery_registration_id, authority_instance_id,
        previous_hub_spki_sha256, recovered_at_ms, recovered_by_staff_id
      ) VALUES (?, ?, ?, ?, ?, ?)
    `),
    getRecoveryRegistration: db.prepare(`
      SELECT * FROM device_recovery_registrations WHERE device_id = ?
    `),
    getSecurityMeta: db.prepare("SELECT value FROM security_meta WHERE key = ?"),
    listActiveDevicesForStore: db.prepare(`
      SELECT device_id, public_key_pem, platform, name, grant_epoch, store_id
      FROM devices WHERE status = 'active' AND store_id = ?
      ORDER BY name COLLATE NOCASE, device_id COLLATE NOCASE
    `),
    revokeDevice: db.prepare(`
      UPDATE devices
      SET status = 'revoked', grant_epoch = grant_epoch + 1, revoked_at_ms = ?, revoked_reason = ?
      WHERE device_id = ?
    `),
    listActiveSyncDevicesForStore: db.prepare(`
      SELECT device_id, platform, name, store_id, status, created_at_ms
      FROM devices
      WHERE realm_id = ? AND store_id = ? AND status = 'active' AND platform IN ('android', 'foldable')
      ORDER BY name COLLATE NOCASE, device_id COLLATE NOCASE
    `),
    listCustomerRequestKnownDevices: db.prepare("SELECT device_id, name FROM devices WHERE realm_id=? AND store_id=? ORDER BY created_at_ms, device_id"),
    getRemoteSyncRequest: db.prepare("SELECT * FROM remote_sync_requests WHERE request_id = ?"),
    getRemoteSyncRequestByIdempotency: db.prepare(`
      SELECT request.* FROM remote_sync_request_idempotency AS alias
      JOIN remote_sync_requests AS request ON request.request_id = alias.request_id
      WHERE alias.realm_id = ? AND alias.target_device_id = ? AND alias.idempotency_key = ?
    `),
    getOpenRemoteSyncRequest: db.prepare(`
      SELECT * FROM remote_sync_requests
      WHERE realm_id = ? AND target_device_id = ? AND state IN ('queued', 'received', 'needs_attention')
      ORDER BY accepted_at_ms DESC LIMIT 1
    `),
    getLatestRemoteSyncRequest: db.prepare(`
      SELECT * FROM remote_sync_requests
      WHERE realm_id = ? AND target_device_id = ?
      ORDER BY accepted_at_ms DESC LIMIT 1
    `),
    insertRemoteSyncRequest: db.prepare(`
      INSERT INTO remote_sync_requests (
        request_id, idempotency_key, realm_id, store_id, target_device_id,
        requested_by_staff_id, state, accepted_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)
    `),
    insertRemoteSyncRequestIdempotency: db.prepare(`
      INSERT INTO remote_sync_request_idempotency (
        realm_id, target_device_id, idempotency_key, request_id, recorded_at_ms
      ) VALUES (?, ?, ?, ?, ?)
    `),
    offerRemoteSyncRequest: db.prepare(`
      UPDATE remote_sync_requests
      SET last_offered_high_watermark = MAX(last_offered_high_watermark, ?)
      WHERE request_id = ? AND target_device_id = ? AND store_id = ?
        AND state IN ('queued', 'received', 'needs_attention')
    `),
    recordRemoteSyncPush: db.prepare(`
      UPDATE remote_sync_requests
      SET received_at_ms = COALESCE(received_at_ms, ?), last_push_at_ms = ?,
          last_push_offered_high_watermark = last_offered_high_watermark,
          zero_outbox_at_ms = CASE WHEN ? = 1 THEN ? ELSE zero_outbox_at_ms END,
          zero_outbox_offered_high_watermark = CASE
            WHEN ? = 1 THEN last_offered_high_watermark ELSE zero_outbox_offered_high_watermark END,
          acknowledged_count = ?, rejected_count = ?,
          state = CASE WHEN ? > 0 THEN 'needs_attention' ELSE 'received' END
      WHERE request_id = ? AND target_device_id = ? AND store_id = ?
        AND state IN ('queued', 'received', 'needs_attention')
    `),
    recordRemoteSyncProgress: db.prepare(`
      UPDATE remote_sync_requests
      SET received_at_ms = COALESCE(received_at_ms, ?), received_count = ?,
          pending_count = ?, failed_count = ?, applied_through_server_seq = ?,
          state = CASE WHEN ? > 0 OR ? > 0 OR ? <> 'success' THEN 'needs_attention' ELSE 'received' END
      WHERE request_id = ? AND target_device_id = ? AND store_id = ?
        AND state IN ('queued', 'received', 'needs_attention')
    `),
    completeRemoteSyncRequest: db.prepare(`
      UPDATE remote_sync_requests
      SET state = 'pc_acknowledged', pc_acknowledged_at_ms = ?
      WHERE request_id = ? AND target_device_id = ? AND store_id = ?
        AND state IN ('received', 'needs_attention')
    `),
    markRemoteSyncRequestNeedsAttention: db.prepare(`
      UPDATE remote_sync_requests
      SET state = 'needs_attention'
      WHERE request_id = ? AND target_device_id = ? AND store_id = ?
        AND state IN ('queued', 'received', 'needs_attention')
    `),
    cancelRemoteSyncRequestsForDevice: db.prepare(`
      UPDATE remote_sync_requests SET state = 'cancelled', cancelled_at_ms = ?
      WHERE target_device_id = ? AND state IN ('queued', 'received', 'needs_attention')
    `),
    insertAuthGrant: db.prepare(`
      INSERT INTO auth_grants (
        grant_hash, realm_id, grant_kind, device_id, staff_id, role, store_id,
        grant_epoch, staff_auth_version, issued_at_ms, expires_at_ms, revoked_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `),
    getAuthGrant: db.prepare("SELECT rowid AS rowid, * FROM auth_grants WHERE grant_hash = ?"),
    expireStoreDeviceLeases: db.prepare(`
      UPDATE store_device_leases
      SET released_at_ms = ?, release_reason = 'expired'
      WHERE released_at_ms IS NULL AND expires_at_ms <= ?
    `),
    activeStoreDeviceLeaseForDevice: db.prepare(`
      SELECT * FROM store_device_leases
      WHERE scope_key = ? AND device_kind = ? AND device_id = ? AND released_at_ms IS NULL AND expires_at_ms > ?
    `),
    activeStoreDeviceLeaseCount: db.prepare(`
      SELECT COUNT(*) AS count
      FROM store_device_leases
      WHERE scope_key = ? AND device_kind = ? AND released_at_ms IS NULL AND expires_at_ms > ?
    `),
    insertStoreDeviceLease: db.prepare(`
      INSERT INTO store_device_leases (
        lease_id, scope_key, local_store_id, organization_id, central_store_id, destination_id, period_kind,
        device_id, device_kind, staff_id, auth_grant_id, proof_sequence, policy_json,
        acquired_at_ms, renewed_at_ms, expires_at_ms, released_at_ms, release_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
      ON CONFLICT(scope_key, device_kind, device_id) DO UPDATE SET
        lease_id = excluded.lease_id, staff_id = excluded.staff_id, auth_grant_id = excluded.auth_grant_id,
        proof_sequence = excluded.proof_sequence, policy_json = excluded.policy_json,
        acquired_at_ms = excluded.acquired_at_ms, renewed_at_ms = excluded.renewed_at_ms,
        expires_at_ms = excluded.expires_at_ms, released_at_ms = NULL, release_reason = NULL
      WHERE store_device_leases.released_at_ms IS NOT NULL
    `),
    renewStoreDeviceLease: db.prepare(`
      UPDATE store_device_leases
      SET staff_id = ?, auth_grant_id = ?, proof_sequence = ?, policy_json = ?, renewed_at_ms = ?, expires_at_ms = ?, released_at_ms = NULL, release_reason = NULL
      WHERE lease_id = ? AND scope_key = ? AND device_kind = ? AND device_id = ?
    `),
    releaseStoreDeviceLease: db.prepare(`
      UPDATE store_device_leases
      SET released_at_ms = ?, release_reason = ?
      WHERE lease_id = ? AND device_id = ? AND local_store_id = ? AND auth_grant_id = ? AND released_at_ms IS NULL
    `),
    releaseStoreDeviceLeasesForAuthGrant: db.prepare(`
      UPDATE store_device_leases
      SET released_at_ms = ?, release_reason = ?
      WHERE device_id = ? AND local_store_id = ? AND auth_grant_id = ? AND released_at_ms IS NULL
    `),
    getStoreDeviceLeaseDenial: db.prepare(`
      SELECT * FROM store_device_lease_denials WHERE denial_key = ?
    `),
    saveStoreDeviceLeaseDenial: db.prepare(`
      INSERT INTO store_device_lease_denials (denial_key, scope_key, local_store_id, device_id, device_kind, code, recorded_at_ms, policy_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(denial_key) DO UPDATE SET
        code = excluded.code,
        recorded_at_ms = excluded.recorded_at_ms,
        policy_json = excluded.policy_json
    `),
    clearStoreDeviceLeaseDenial: db.prepare(`
      DELETE FROM store_device_lease_denials WHERE denial_key = ?
    `),
    insertOfflineAuthorEntitlement: db.prepare(`
      INSERT INTO offline_author_entitlements (
        entitlement_hash, resume_secret_hash, realm_id, device_id, staff_id,
        role, store_id, staff_auth_version, device_grant_epoch, issued_at_ms,
        registered_at_ms, authorization_source, proof_hash, revoked_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    `),
    getOfflineAuthorEntitlement: db.prepare(`
      SELECT * FROM offline_author_entitlements WHERE entitlement_hash = ?
    `),
    getActiveEmergencyDelegation: db.prepare(`
      SELECT * FROM emergency_delegations WHERE store_id = ? AND active = 1
    `),
    getEmergencyDelegationById: db.prepare(`
      SELECT * FROM emergency_delegations WHERE delegation_id = ?
    `),
    getLatestEmergencyDelegation: db.prepare(`
      SELECT * FROM emergency_delegations WHERE store_id = ?
      ORDER BY delegation_epoch DESC LIMIT 1
    `),
    nextEmergencyEpoch: db.prepare(`
      SELECT COALESCE(MAX(delegation_epoch), 0) + 1 AS value
      FROM emergency_delegations WHERE store_id = ?
    `),
    nextEmergencySnapshotRevision: db.prepare(`
      SELECT COALESCE(MAX(snapshot_revision), 0) + 1 AS value FROM emergency_delegations
    `),
    deactivateEmergencyDelegation: db.prepare(`
      UPDATE emergency_delegations SET active = 0, revoked_at_ms = ?, revoked_by_staff_id = ?, revoke_reason = ?
      WHERE store_id = ? AND active = 1
    `),
    insertEmergencyDelegation: db.prepare(`
      INSERT INTO emergency_delegations (
        delegation_id, store_id, delegation_epoch, snapshot_revision, signed_json,
        approver_staff_id, approver_device_id, issued_at_ms, active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
    `),
    getEmergencyArchive: db.prepare(`
      SELECT * FROM emergency_authorization_archives WHERE entitlement_hash = ?
    `),
    getEmergencyArchiveByProofHash: db.prepare(`
      SELECT * FROM emergency_authorization_archives WHERE proof_hash = ?
    `),
    getEmergencyArchiveByRequestHash: db.prepare(`
      SELECT * FROM emergency_authorization_archives WHERE request_hash = ?
    `),
    getEmergencyArchiveByNonce: db.prepare(`
      SELECT * FROM emergency_authorization_archives WHERE target_device_id = ? AND request_nonce = ?
    `),
    insertEmergencyArchive: db.prepare(`
      INSERT INTO emergency_authorization_archives (
        entitlement_hash, proof_hash, request_hash, request_nonce, target_device_id,
        delegation_id, delegation_epoch, approved_at_ms, registered_at_ms, proof_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    insertNonce: db.prepare(`
      INSERT OR IGNORE INTO request_nonces (device_id, nonce, seen_at_ms)
      VALUES (?, ?, ?)
    `),
    pruneOldNonces: db.prepare(`
      DELETE FROM request_nonces
      WHERE rowid IN (
        SELECT rowid
        FROM request_nonces
        WHERE seen_at_ms < ?
        ORDER BY seen_at_ms ASC
        LIMIT 100
      )
    `),
    insertAudit: db.prepare(`
      INSERT INTO audit_events (actor, device, action, result, time, reason)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    listAudit: db.prepare(`
      SELECT actor, device, action, result, time, reason
      FROM audit_events
      ORDER BY audit_id ASC
    `),
    staffCount: db.prepare("SELECT COUNT(*) AS count FROM staff_credentials"),
    insertFirstOwner: db.prepare(`INSERT INTO staff_credentials
      (staff_id, display_name, store_id, role, employment_state, pin_salt, pin_hash, pin_policy_json, failed_attempts, locked_until_ms, updated_at)
      SELECT ?, ?, 'STORE-DEFAULT', ?, 'active', ?, ?, ?, 0, NULL, ?
      WHERE NOT EXISTS (SELECT 1 FROM staff_credentials)`),
    deviceCount: db.prepare("SELECT COUNT(*) AS count FROM devices"),
    activeDeviceCount: db.prepare("SELECT COUNT(*) AS count FROM devices WHERE status = 'active'"),
    authGrantCount: db.prepare("SELECT COUNT(*) AS count FROM auth_grants"),
    offlineAuthorEntitlementCount: db.prepare("SELECT COUNT(*) AS count FROM offline_author_entitlements"),
    emergencyArchiveCount: db.prepare("SELECT COUNT(*) AS count FROM emergency_authorization_archives"),
  };

  function currentMs() {
    return toNowMs(now);
  }

  function emergencyFailure(code, message) {
    throw new SyntheticSecurityError(code, message);
  }

  function requireEmergencyIdentity() {
    if (!emergencySigningIdentity) {
      emergencyFailure(EMERGENCY_ERROR_CODES.UNAVAILABLE, "PC 비상 승인 서명 준비가 완료되지 않았습니다.");
    }
    return emergencySigningIdentity;
  }

  function configureEmergencySigningIdentity({ privateKeyPem, publicKeyPem, hubSpkiSha256 } = {}) {
    const normalizedSpki = String(hubSpkiSha256 ?? "").trim();
    if (!privateKeyPem || !publicKeyPem || !normalizedSpki) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "비상 승인용 PC 인증서 신원이 필요합니다.");
    }
    const probe = { type: EMERGENCY_TYPES.delegation, probe: true };
    const signed = signEmergencyPayload(probe, privateKeyPem);
    if (!verifyEmergencySignedObject(signed, publicKeyPem, EMERGENCY_TYPES.delegation)) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "PC 인증서 공개키와 개인키가 일치하지 않습니다.");
    }
    if (emergencySigningIdentity && emergencySigningIdentity.hubSpkiSha256 !== normalizedSpki) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH, "실행 중인 PC 인증서 신원이 변경되었습니다.");
    }
    emergencySigningIdentity = { privateKeyPem, publicKeyPem, hubSpkiSha256: normalizedSpki };
    return { ok: true, hubSpkiSha256: normalizedSpki };
  }

  function audit({ actor = null, device = null, action, result, reason = null }) {
    statements.insertAudit.run(
      actor,
      device,
      action,
      result,
      toIso(currentMs()),
      reason,
    );
  }

  function normalizeStaffId(staffId) {
    const normalizedStaffId = String(staffId ?? "").trim();
    if (!normalizedStaffId) {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
        "staffId가 필요합니다.",
      );
    }
    return normalizedStaffId;
  }

  function normalizeStoreId(storeId) {
    return String(storeId ?? "STORE-DEFAULT").trim() || "STORE-DEFAULT";
  }

  function normalizeDisplayName(displayName, staffId) {
    const value = String(displayName ?? "").trim();
    return value || String(staffId);
  }

  function publicStaff(row, { includeInactive = true, convertedPcAccounts = null } = {}) {
    if (!row || (!includeInactive && row.employment_state !== "active")) return null;
    return {
      id: row.staff_id,
      staffId: row.staff_id,
      displayName: normalizeDisplayName(row.display_name, row.staff_id),
      role: row.role,
      storeId: normalizeStoreId(row.store_id),
      employmentState: row.employment_state,
      authVersion: Number(row.staff_auth_version),
      ...(convertedPcAccounts ? { pcPinAvailable: row.can_use_pc_pin === 1 && row.employment_state === 'active'
        && !convertedPcAccounts.has(`converted:${row.staff_id}`) } : {}),
    };
  }

  function listStaffDirectory({ includeInactive = false, pcLogin = false } = {}) {
    // Match the PC sign-in rule even when a converted account still has an
    // older PIN policy. Only marker keys are needed for the whole roster.
    const convertedPcAccounts = pcLogin
      ? new Set(db.prepare("SELECT key FROM pc_email_login_state WHERE key GLOB 'converted:*' AND value <> ''").all().map(row => row.key))
      : null;
    return statements.listStaff.all()
      .map((row) => publicStaff(row, { includeInactive, convertedPcAccounts }))
      .filter(Boolean);
  }

  function activeManagerCountExcept(staffId) {
    return Number(statements.activeManagerCountExcept.get(String(staffId)).count);
  }

  function wouldRemoveLastActiveManager(existing, nextRole, nextEmploymentState) {
    if (!existing) return false;
    if (existing.employment_state !== "active" || !MANAGER_ROLES.has(existing.role)) return false;
    if (nextEmploymentState === "active" && MANAGER_ROLES.has(nextRole)) return false;
    return activeManagerCountExcept(existing.staff_id) === 0;
  }

  function assertHeadquartersContinuity(existing, nextRole, nextEmploymentState) {
    if (existing?.role === "hq" && existing.employment_state === "active"
      && (nextRole !== "hq" || nextEmploymentState !== "active")
      && Number(statements.activeHeadquartersExcept.get(existing.staff_id).count) === 0) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.LAST_ACTIVE_HQ, "마지막 재직 본사는 휴직·퇴사 처리하거나 다른 역할로 변경할 수 없습니다. 먼저 다른 본사를 설정해 주세요.");
    }
  }

  function headquartersBootstrapActor(actorStaffId) {
    const actor = statements.getStaff.get(String(actorStaffId ?? ""));
    if (!actor || actor.employment_state !== "active" || !MANAGER_ROLES.has(actor.role)) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED, "PC 관리자 인증이 필요합니다.");
    }
    return actor;
  }

  function getHeadquartersBootstrapStatus({ actorStaffId } = {}) {
    const actor = headquartersBootstrapActor(actorStaffId);
    // An inactive HQ is still an existing HQ; this is first setup, not an
    // unrestricted recovery/escalation path after somebody archives an account.
    const configured = Number(statements.headquartersCount.get().count) > 0;
    return { ok: true, configured, available: !configured && actor.role === "director" };
  }

  async function bootstrapHeadquartersStaff({ actorStaffId, deviceId, input = {}, authorize } = {}) {
    const checkBoundary = () => {
      if (typeof authorize !== "function" || authorize() !== true) throw new SyntheticSecurityError("AUTH_CANCELLED", "현재 PC 관리자 인증을 다시 확인해야 합니다.");
      const actor = headquartersBootstrapActor(actorStaffId);
      if (Number(statements.headquartersCount.get().count) > 0) throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.HQ_ALREADY_CONFIGURED, "본사 계정이 이미 설정되어 있습니다.");
      if (actor.role !== "director") throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED, "최초 본사 설정은 PC 원장 인증이 필요합니다.");
      return actor;
    };
    const actor = checkBoundary();
    if (input.confirmed !== true) throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.HQ_BOOTSTRAP_CONFIRMATION_REQUIRED, "별도 본사 생성 확인이 필요합니다.");
    const displayName = String(input.displayName ?? "").trim();
    if (!displayName || displayName.length > 80) throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "본사 이름은 1~80자여야 합니다.");
    assertSixDigitPin(input.pin);
    const checked = await checkPin(actor.staff_id, input.managerPin, "headquarters_setup_reauth");
    if (!checked.ok) return checked;
    const staffId = `STAFF-HQ-${randomUUID()}`;
    const salt = randomBytes(effectivePinPolicy.saltLength);
    const hash = await derivePinHash(pepperedPinInput({ securityPepper: effectiveSecurityPepper, realmId, staffId, pin: input.pin }), salt, effectivePinPolicy);
    // No awaits within the transaction: competing requests/connections must
    // recheck zero-HQ, current credentials and authorization before one insert.
    db.exec("BEGIN IMMEDIATE");
    try {
      const currentActor = checkBoundary();
      if (currentActor.pin_hash !== actor.pin_hash || currentActor.pin_salt !== actor.pin_salt || currentActor.store_id !== actor.store_id) {
        throw new SyntheticSecurityError("AUTH_CANCELLED", "관리자 정보가 변경되었습니다. 다시 인증해 주세요.");
      }
      statements.insertHeadquarters.run(staffId, displayName, normalizeStoreId(currentActor.store_id), base64url(salt), base64url(hash), JSON.stringify(effectivePinPolicy), toIso(currentMs()));
      audit({ actor: currentActor.staff_id, device: deviceId, action: "headquarters_bootstrap", result: "ok", reason: `created:${staffId};existing_director_preserved` });
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    return { ok: true, staff: publicStaff(statements.getStaff.get(staffId)), safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY };
  }

  function assertStaffManagerCanChange({ actorStaffId, masterAuthGrant = null, targetStaffId, targetRole, action }) {
    const master = masterAuthGrant && verifyAuthGrant({ ...masterAuthGrant, staffId: actorStaffId, requiredRoles: ["director", "hq"] });
    if (masterAuthGrant && (!master?.ok || master.authorizationSource !== "paired-native-master-pin")) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED, "현재 본사 마스터 인증을 다시 확인해주세요.");
    }
    const actor = master ? { staff_id: master.staffId, role: master.masterStoreContext ? "director" : "hq", employment_state: "active" }
      : statements.getStaff.get(String(actorStaffId ?? ""));
    if (!actor || actor.employment_state !== "active" || !MANAGER_ROLES.has(actor.role)) {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED,
        "직원 관리는 실장·원장 또는 본사 관리자만 수행할 수 있습니다.",
      );
    }
    const normalizedTargetRole = normalizeRole(targetRole);
    if (actor.role === "director" && normalizedTargetRole !== "therapist") {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED,
        "실장·원장은 일반 관리사 계정만 관리할 수 있습니다.",
      );
    }
    if (actor.role === "director" && action !== "create") {
      const existing = statements.getStaff.get(String(targetStaffId ?? ""));
      if (existing && existing.role !== "therapist") {
        throw new SyntheticSecurityError(
          SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED,
          "실장·원장은 일반 관리사 계정만 관리할 수 있습니다.",
        );
      }
    }
    return master ? master : publicStaff(actor);
  }

  function getFirstOwnerStatus() {
    const configured = Number(statements.staffCount.get().count) !== 0;
    const storeName = configured && installationKind === "store"
      ? statements.getSecurityMeta.get("local_store_label")?.value : null;
    return {
      ...(storeName ? { storeName } : {}),
      ok: true,
      available: !configured,
      configured,
      requiredRole: installationKind === "headquarters" ? "hq" : "director",
      installationKind,
      reason: configured ? "staff_exists" : "empty_staff_directory",
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
    };
  }

  async function createFirstOwner({ displayName, pin, localStoreName, localOwnerId } = {}) {
    // A label for this PC, never the store ID or a source of authorization.
    if (localStoreName !== undefined && (installationKind !== "store" || typeof localStoreName !== "string"
      || !localStoreName.trim() || localStoreName.length > 80 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(localStoreName))) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "매장 이름을 확인해 주세요.");
    }
    const normalizedDisplayName = String(displayName ?? "").trim();
    if (!normalizedDisplayName || normalizedDisplayName.length > 80) {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
        "최초 책임자 이름은 1~80자여야 합니다.",
      );
    }
    assertSixDigitPin(pin);
    if (Number(statements.staffCount.get().count) !== 0) {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.FIRST_OWNER_ALREADY_CONFIGURED,
        "직원 계정이 이미 있어 최초 책임자를 만들 수 없습니다.",
      );
    }

    const firstRole = installationKind === "headquarters" ? "hq" : "director";
    if (localOwnerId !== undefined && (installationKind !== "store" || !localStoreName ||
        typeof localOwnerId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/.test(localOwnerId))) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "원장 ID를 확인하세요.");
    }
    const staffId = localOwnerId ?? `STAFF-${firstRole.toUpperCase()}-${randomUUID()}`;
    const salt = randomBytes(effectivePinPolicy.saltLength);
    const hash = await derivePinHash(
      pepperedPinInput({
        securityPepper: effectiveSecurityPepper,
        realmId,
        staffId,
        pin,
      }),
      salt,
      effectivePinPolicy,
    );

    // Hashing is intentionally outside the lock. The zero-row boundary is
    // checked again while SQLite serializes competing creators.
    db.exec("BEGIN IMMEDIATE");
    try {
      if (Number(statements.staffCount.get().count) !== 0) {
        throw new SyntheticSecurityError(
          SYNTHETIC_SECURITY_ERROR_CODES.FIRST_OWNER_ALREADY_CONFIGURED,
          "직원 계정이 이미 있어 최초 책임자를 만들 수 없습니다.",
        );
      }
      const inserted = statements.insertFirstOwner.run(
        staffId,
        normalizedDisplayName,
        firstRole,
        base64url(salt),
        base64url(hash),
        JSON.stringify(effectivePinPolicy),
        toIso(currentMs()),
      );
      if (Number(inserted.changes) !== 1) {
        throw new SyntheticSecurityError(
          SYNTHETIC_SECURITY_ERROR_CODES.FIRST_OWNER_ALREADY_CONFIGURED,
          "직원 계정이 이미 있어 최초 책임자를 만들 수 없습니다.",
        );
      }
      if (localStoreName !== undefined) {
        // Part of the owner's transaction. A lost reply or a competing setup
        // cannot create a new workspace or rename an existing one.
        db.prepare("INSERT INTO security_meta (key, value) VALUES (?, ?)").run("local_store_label", localStoreName.trim());
      }
      audit({
        actor: staffId,
        action: "first_owner_bootstrap",
        result: "ok",
        reason: `initial ${firstRole} created`,
      });
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }

    return {
      ok: true,
      created: true,
      staff: publicStaff(statements.getStaff.get(staffId)),
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  // Native self-registration only. The caller supplies a freshly verified
  // server result after installing the matching PC connection, never renderer
  // account/authority data. Receipt, first PIN and central mapping commit once.
  function storeSelfRegistrationReceipt({ requestId, requestHash } = {}) {
    const row = db.prepare("SELECT request_hash, value_json FROM store_self_registration_receipts WHERE request_id = ?").get(requestId);
    if (!row) return null;
    if (row.request_hash !== requestHash) throw new SyntheticSecurityError("HQ_SELF_REGISTRATION_LOCAL_CHANGED", "가입 요청을 다시 확인해주세요.");
    const saved = JSON.parse(row.value_json), staff = statements.getStaff.get(saved.accountId);
    if (!staff || staff.store_id !== saved.localStoreId) throw new SyntheticSecurityError("HQ_SELF_REGISTRATION_LOCAL_CHANGED", "가입 요청을 다시 확인해주세요.");
    return { ...saved, staff: publicStaff(staff) };
  }

  async function completeNewStoreRegistration({ requestId, requestHash, result, authority, source, destinationId, pin, assertCurrent } = {}, socialOnly = false, existingAccount = false) {
    const deny = () => { throw new SyntheticSecurityError("HQ_SELF_REGISTRATION_LOCAL_CHANGED", "확인된 새 매장과 PC 연결을 다시 확인해주세요."); };
    const snapshot = structuredClone(validateAuthoritySnapshot(authority)), account = result?.account;
    const check = () => {
      if (typeof assertCurrent !== "function" || assertCurrent() === false || installationKind !== "store"
        || !(socialOnly ? /^SOCIALENTRY-[a-f0-9]{48}$/ : /^(?:SELF|EMAIL)-[a-f0-9]{48}$/).test(requestId ?? "")
        || !/^[a-f0-9]{64}$/.test(requestHash ?? "") || !/^[a-f0-9]{64}$/.test(destinationId ?? "")) deny();
      const device = getDeviceAuthorizationBinding(source?.deviceId), person = snapshot.staff[0];
      if (!device || device.status !== "active" || device.platform !== "pc" || device.realmId !== realmId || device.storeId !== source.localStoreId
        || device.authorityInstanceId !== source.authorityInstanceId || device.grantEpoch !== source.grantEpoch
        || computePublicKeyFingerprint(source.publicKeyPem) !== device.publicKeyFingerprint
        || source.realmId !== realmId || (existingAccount ? !socialOnly || result?.existingAccount !== true || result.accountRegistered !== false
          || account?.organizationId !== result.organizationId || snapshot.staff[0]?.accountRevision !== account.revision
          : result?.accountRegistered !== true) || !account || !(existingAccount ? ["director", "therapist"].includes(account.role) : account.role === "director") || account.identityState !== "ready"
        || account.employmentState !== "active" || account.storeId !== result.store?.id || result.store.state !== "active"
        || snapshot.organizationId !== result.organizationId || snapshot.storeId !== account.storeId || snapshot.storeState !== "active"
        || snapshot.source.realmId !== realmId || snapshot.source.localStoreId !== source.localStoreId || snapshot.source.deviceId !== device.deviceId
        || snapshot.source.authorityInstanceId !== device.authorityInstanceId || snapshot.source.grantEpoch !== device.grantEpoch
        || snapshot.source.keyFingerprint !== device.publicKeyFingerprint || snapshot.staff.length !== 1 || person.staffId !== account.id
        || person.accountId !== account.id || person.role !== account.role || person.identityState !== "ready" || person.employmentState !== "active"
        || person.scopeAllowed !== true || person.displayName !== account.displayName || person.authorizationVersion !== account.authorizationVersion) deny();
      const existing = storeSelfRegistrationReceipt({ requestId, requestHash });
      if (existing) {
        if (existing.accountId !== account.id || existing.localStoreId !== source.localStoreId || existing.destinationId !== destinationId
          || existing.sourceHash !== authorityHash(source)) deny();
        return existing;
      }
      if (Number(statements.staffCount.get().count) !== 0 || db.prepare("SELECT 1 FROM directory_authority_state LIMIT 1").get()) {
        throw new SyntheticSecurityError("HQ_SELF_REGISTRATION_NOT_EMPTY", "기존 매장 자료와 계정은 새 가입으로 바꾸지 않습니다.");
      }
      return null;
    };
    const before = check(); if (before) return before;
    if (!socialOnly) assertSixDigitPin(pin);
    const salt = socialOnly ? null : randomBytes(effectivePinPolicy.saltLength);
    const pinHash = socialOnly ? null : await derivePinHash(pepperedPinInput({ securityPepper: effectiveSecurityPepper, realmId, staffId: account.id, pin }), salt, effectivePinPolicy);
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = check();
      if (existing) { db.exec("COMMIT"); return existing; }
      const at = toIso(currentMs());
      db.prepare(`INSERT INTO staff_credentials
        (staff_id, display_name, store_id, role, employment_state, pin_salt, pin_hash, pin_policy_json, failed_attempts, locked_until_ms, updated_at)
        VALUES (?, ?, ?, ?, 'active', ?, ?, ?, 0, NULL, ?)`).run(account.id, account.displayName, source.localStoreId, account.role,
        socialOnly ? '' : base64url(salt), socialOnly ? '' : base64url(pinHash),
        JSON.stringify(socialOnly ? { kind: 'central_identity_only', version: 1 } : effectivePinPolicy), at);
      const receipt = { requestId, requestHash, accountId: account.id, localStoreId: source.localStoreId, centralStoreId: account.storeId,
        destinationId, sourceHash: authorityHash(source), completedAt: at };
      const state = { organizationId: snapshot.organizationId, storeId: snapshot.storeId, destinationId,
        linkRevision: snapshot.linkRevision, storeRevision: snapshot.storeRevision,
        staff: snapshot.staff.map(person => ({ ...person, centralHash: authorityHash(person), linked: true })),
        lastReceipt: { applied: true, operationId: requestId, appliedAt: at, linkedCount: 1, changedCount: 1, loginRequired: true },
        source: snapshot.source, automatic: true, snapshotHash: authorityHash(snapshot), lastAutomatic: null };
      db.prepare("INSERT INTO directory_authority_state VALUES (?, ?)").run(source.localStoreId, JSON.stringify(state));
      db.prepare("INSERT INTO store_self_registration_receipts VALUES (?, ?, ?)").run(requestId, requestHash, JSON.stringify(receipt));
      audit({ actor: account.id, device: source.deviceId, action: existingAccount ? "existing_store_pc_registration_completed" : "store_self_registration_completed", result: "ok", reason: `request:${requestId}` });
      db.exec("COMMIT"); return { ...receipt, staff: publicStaff(statements.getStaff.get(account.id)) };
    } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
  }
  const completeStoreSelfRegistration = input => completeNewStoreRegistration(input, false);
  const completeSocialStoreSelfRegistration = input => completeNewStoreRegistration(input, true);
  const completeExistingStorePcRegistration = input => completeNewStoreRegistration(input, true, true);

  async function createOrUpdateStaff({
    staffId,
    displayName = null,
    storeId = "STORE-DEFAULT",
    role = "therapist",
    employmentState = "active",
    pin,
    beforeWrite = null,
  }) {
    assertSixDigitPin(pin);
    const normalizedStaffId = normalizeStaffId(staffId);
    const normalizedRole = normalizeRole(role);
    const normalizedEmploymentState = normalizeEmploymentState(employmentState);
    const normalizedStoreId = normalizeStoreId(storeId);
    const normalizedDisplayName = normalizeDisplayName(displayName, normalizedStaffId);
    const salt = randomBytes(effectivePinPolicy.saltLength);
    const hash = await derivePinHash(
      pepperedPinInput({
        securityPepper: effectiveSecurityPepper,
        realmId,
        staffId: normalizedStaffId,
        pin,
      }),
      salt,
      effectivePinPolicy,
    );
    beforeWrite?.();
    directoryAuthority.assertMetadataAllowed(normalizedStaffId, { displayName: normalizedDisplayName, storeId: normalizedStoreId, role: normalizedRole, employmentState: normalizedEmploymentState });
    statements.upsertStaff.run(
      normalizedStaffId,
      normalizedDisplayName,
      normalizedStoreId,
      normalizedRole,
      normalizedEmploymentState,
      base64url(salt),
      base64url(hash),
      JSON.stringify(effectivePinPolicy),
      toIso(currentMs()),
    );
    audit({
      actor: normalizedStaffId,
      action: "staff_pin_set",
      result: "ok",
      reason: "synthetic credential initialized",
    });
    const updatedStaff = statements.getStaff.get(normalizedStaffId);
    return {
      staffId: normalizedStaffId,
      displayName: normalizedDisplayName,
      role: normalizedRole,
      storeId: normalizedStoreId,
      employmentState: normalizedEmploymentState,
      authVersion: Number(updatedStaff.staff_auth_version),
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  async function manageStaffMember({
    actorStaffId,
    masterAuthGrant = null,
    action,
    staffId,
    input = {},
    patch = {},
  } = {}) {
    const normalizedAction = String(action ?? "").trim();
    if (!["create", "update", "reset-pin"].includes(normalizedAction)) {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
        "지원하지 않는 직원 관리 동작입니다.",
      );
    }
    const fields = normalizedAction === "update" ? patch : input;
    const normalizedStaffId = normalizeStaffId(staffId ?? fields.staffId ?? fields.id);
    const existing = statements.getStaff.get(normalizedStaffId);
    if (normalizedAction === "create" && existing) {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
        "이미 존재하는 직원 ID입니다.",
      );
    }
    if (normalizedAction !== "create" && !existing) {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
        "직원 계정을 찾을 수 없습니다.",
      );
    }
    const nextRole = normalizeRole(fields.role ?? existing?.role ?? "therapist");
    const nextEmploymentState = normalizeEmploymentState(fields.employmentState ?? existing?.employment_state ?? "active");
    const normalizedStoreId = normalizeStoreId(fields.storeId ?? existing?.store_id);
    const normalizedDisplayName = normalizeDisplayName(fields.displayName ?? fields.name ?? existing?.display_name, normalizedStaffId);
    directoryAuthority.assertMetadataAllowed(normalizedStaffId, {
      displayName: normalizedDisplayName, storeId: normalizedStoreId, role: nextRole, employmentState: nextEmploymentState,
    });
    const actor = assertStaffManagerCanChange({
      actorStaffId,
      masterAuthGrant,
      targetStaffId: normalizedStaffId,
      targetRole: nextRole,
      action: normalizedAction,
    });
    if (masterAuthGrant && actor.storeId !== normalizedStoreId) throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED, "로그인한 매장 직원만 관리할 수 있습니다.");
    assertHeadquartersContinuity(existing, nextRole, nextEmploymentState);
    if (wouldRemoveLastActiveManager(existing, nextRole, nextEmploymentState)) {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED,
        "마지막 재직 실장·원장/본사 계정은 비활성화하거나 일반 역할로 낮출 수 없습니다.",
      );
    }
    const nextPin = fields.pin ?? input.pin;
    const pinRequired = normalizedAction === "create" || normalizedAction === "reset-pin";
    if (pinRequired || nextPin !== undefined) {
      await createOrUpdateStaff({
        staffId: normalizedStaffId,
        displayName: normalizedDisplayName,
        storeId: normalizedStoreId,
        role: nextRole,
        employmentState: nextEmploymentState,
        pin: nextPin,
        beforeWrite: () => {
          const latest = statements.getStaff.get(normalizedStaffId);
          assertStaffManagerCanChange({ actorStaffId, masterAuthGrant, targetStaffId: normalizedStaffId, targetRole: nextRole, action: normalizedAction });
          assertHeadquartersContinuity(latest, nextRole, nextEmploymentState);
          if (wouldRemoveLastActiveManager(latest, nextRole, nextEmploymentState)) throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED, "마지막 관리자를 변경할 수 없습니다.");
          if (normalizedAction === "create" && latest) throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "이미 존재하는 직원 ID입니다.");
        },
      });
    } else {
      statements.updateStaffMetadata.run(
        normalizedDisplayName,
        normalizedStoreId,
        nextRole,
        nextEmploymentState,
        normalizedStoreId,
        nextRole,
        nextEmploymentState,
        toIso(currentMs()),
        normalizedStaffId,
      );
      audit({
        actor: actor.staffId,
        action: "staff_metadata_update",
        result: "ok",
        reason: `target:${normalizedStaffId}`,
      });
    }
    const updated = statements.getStaff.get(normalizedStaffId);
    if (masterAuthGrant) audit({ actor: actor.staffId, device: masterAuthGrant.deviceId, action: "master_staff_manage", result: "ok",
      reason: `action:${normalizedAction};target:${normalizedStaffId};original_role:hq` });
    return {
      ok: true,
      staff: publicStaff(updated),
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  async function checkPin(staffId, pin, action) {
    assertSixDigitPin(pin);
    const staff = statements.getStaff.get(String(staffId));
    if (!staff) {
      audit({ actor: String(staffId ?? ""), action, result: "rejected", reason: "staff not found" });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_PIN };
    }
    if (staff.employment_state !== "active") {
      audit({ actor: staff.staff_id, action, result: "rejected", reason: "staff inactive" });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_PIN };
    }
    const lockedUntil = staff.locked_until_ms === null ? null : Number(staff.locked_until_ms);
    const nowMs = currentMs();
    if (lockedUntil !== null && lockedUntil > nowMs) {
      audit({ actor: staff.staff_id, action, result: "rejected", reason: "pin locked" });
      return {
        ok: false,
        errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PIN_LOCKED,
        lockedUntil: toIso(lockedUntil),
      };
    }

    const policy = JSON.parse(staff.pin_policy_json);
    if (policy.kind === 'central_identity_only') {
      return { ok: false, errorCode: 'HQ_EMAIL_LOGIN_REQUIRED' };
    }
    const candidate = await derivePinHash(
      pepperedPinInput({
        securityPepper: effectiveSecurityPepper,
        realmId,
        staffId: staff.staff_id,
        pin,
      }),
      fromBase64url(staff.pin_salt),
      policy,
    );
    // Hashing yields: reject credentials changed meanwhile, and use current
    // counters so concurrent failures cannot reset the lockout window.
    const latest = statements.getStaff.get(staff.staff_id);
    if (!latest || latest.employment_state !== "active"
      || Number(latest.staff_auth_version) !== Number(staff.staff_auth_version)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_PIN };
    }
    if (latest.locked_until_ms !== null && Number(latest.locked_until_ms) > currentMs()) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PIN_LOCKED, lockedUntil: toIso(Number(latest.locked_until_ms)) };
    }
    const valid = constantTimeEqual(candidate, fromBase64url(staff.pin_hash));
    if (!valid) {
      const failedAttempts = Number(latest.failed_attempts) + 1;
      const nextLockedUntil = failedAttempts >= effectiveSessionPolicy.maxPinFailures
        ? currentMs() + effectiveSessionPolicy.pinLockMs
        : null;
      statements.updateFailures.run(failedAttempts, nextLockedUntil, staff.staff_id);
      audit({
        actor: staff.staff_id,
        action,
        result: "rejected",
        reason: nextLockedUntil ? "pin locked after failures" : "invalid pin",
      });
      return {
        ok: false,
        errorCode: nextLockedUntil
          ? SYNTHETIC_SECURITY_ERROR_CODES.PIN_LOCKED
          : SYNTHETIC_SECURITY_ERROR_CODES.INVALID_PIN,
        failedAttempts,
        lockedUntil: nextLockedUntil ? toIso(nextLockedUntil) : null,
      };
    }

    statements.resetFailures.run(staff.staff_id);
    audit({ actor: staff.staff_id, action, result: "ok", reason: "pin verified" });
    return {
      ok: true,
      staffId: staff.staff_id,
      role: staff.role,
      staffAuthVersion: Number(staff.staff_auth_version),
    };
  }

  function activeDeviceOrError(deviceId) {
    const normalizedDeviceId = String(deviceId ?? "").trim();
    if (!normalizedDeviceId) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_NOT_FOUND };
    }
    const device = statements.getDevice.get(normalizedDeviceId);
    if (!device) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_NOT_FOUND };
    if (device.realm_id !== realmId) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.REALM_MISMATCH };
    if (device.status !== "active") return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_REVOKED };
    return { ok: true, device };
  }

  function createSession({
    staffId,
    role,
    purpose,
    idleMs,
    maxMs,
    deviceId = null,
    deviceGrantEpoch = null,
    staffAuthVersion = null,
    absoluteExpiresAtMs = null,
  }) {
    const nowMs = currentMs();
    const token = base64url(randomBytes(32));
    const sessionId = `sess_${randomUUID()}`;
    const expiresAtMs = Math.min(nowMs + maxMs, absoluteExpiresAtMs ?? Infinity);
    const idleExpiresAtMs = Math.min(nowMs + idleMs, expiresAtMs);
    statements.insertSession.run(
      sessionId,
      hashToken({ securityPepper: effectiveSecurityPepper, realmId, token }),
      staffId,
      role,
      purpose,
      nowMs,
      expiresAtMs,
      idleExpiresAtMs,
      nowMs,
      deviceId,
      deviceGrantEpoch,
      staffAuthVersion,
    );
    return {
      sessionId,
      token,
      staffId,
      role,
      purpose,
      deviceId,
      issuedAt: toIso(nowMs),
      expiresAt: toIso(expiresAtMs),
      idleExpiresAt: toIso(idleExpiresAtMs),
    };
  }

  async function authenticateStaff({ staffId, pin, deviceId = null, desktopSessionHours = null }) {
    const loginDevice = deviceId && statements.getDevice.get(deviceId);
    if (["pc", "windows"].includes(loginDevice?.platform) && emailStorageRow(`converted:${staffId}`)) {
      return { ok: false, errorCode: "HQ_EMAIL_LOGIN_REQUIRED" };
    }
    const checked = await checkPin(staffId, pin, "staff_login");
    if (!checked.ok) return checked;
    let deviceBinding = { deviceId: null, grantEpoch: null };
    let desktopSessionMs = null;
    if (deviceId !== null && deviceId !== undefined) {
      const activeDevice = activeDeviceOrError(deviceId);
      if (!activeDevice.ok) return activeDevice;
      if (desktopSessionHours !== null) {
        if (!pcSessionHoursValid(desktopSessionHours) || !["pc", "windows"].includes(activeDevice.device.platform)) {
          return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_SESSION };
        }
        desktopSessionMs = desktopSessionHours * 3_600_000;
      }
      deviceBinding = {
        deviceId: activeDevice.device.device_id,
        grantEpoch: Number(activeDevice.device.grant_epoch),
      };
    }
    if (desktopSessionHours !== null && desktopSessionMs === null) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_SESSION };
    return {
      ok: true,
      session: createSession({
        staffId: checked.staffId,
        role: checked.role,
        purpose: desktopSessionMs === null ? "staff" : "desktop_staff",
        idleMs: desktopSessionMs ?? effectiveSessionPolicy.idleSessionMs,
        maxMs: desktopSessionMs ?? effectiveSessionPolicy.maxSessionMs,
        deviceId: deviceBinding.deviceId,
        deviceGrantEpoch: deviceBinding.grantEpoch,
        staffAuthVersion: checked.staffAuthVersion,
      }),
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  // Only the native central-password broker calls this with its verified
  // server response. No public command accepts a principal or a local author.
  function completeSocialStaffInstallation({ account, installation, destinationId, deviceId, localStoreId, assertCurrent }) {
    const deny = () => { throw new SyntheticSecurityError('HQ_EMAIL_STAFF_LINK_REQUIRED', '승인한 직원과 이 PC의 연결을 다시 확인해주세요.'); };
    if (installationKind !== 'store' || typeof assertCurrent !== 'function') deny();
    const snapshot = structuredClone(validateAuthoritySnapshot(installation?.snapshot));
    const reservation = installation?.reservation;
    const check = () => {
      assertCurrent();
      const device = getDeviceAuthorizationBinding(deviceId);
      const followed = directoryAuthority.followState({ deviceId, localStoreId });
      const row = db.prepare('SELECT value_json FROM directory_authority_state WHERE local_store_id = ?').get(localStoreId);
      const state = row && JSON.parse(row.value_json);
      const target = snapshot.staff.find(person => person.staffId === reservation?.staffId);
      if (installation?.schema !== 'BC-CENTRAL-SOCIAL-STAFF-INSTALLATION-1' || !directoryId(installation.requestId)
        || installation.accountId !== account?.id || !account || account.role !== 'therapist'
        || account.employmentState !== 'active' || account.identityState !== 'ready'
        || !followed || !state?.automatic || !device || device.status !== 'active' || device.platform !== 'pc'
        || device.storeId !== localStoreId || followed.destinationId !== destinationId
        || followed.organizationId !== account.organizationId || followed.centralStoreId !== account.storeId
        || !reservation || reservation.id !== account.id || reservation.accountId !== account.id
        || reservation.organizationId !== account.organizationId || reservation.storeId !== account.storeId
        || reservation.deviceId !== deviceId || reservation.revision !== 1
        || snapshot.organizationId !== account.organizationId || snapshot.storeId !== account.storeId || snapshot.storeState !== 'active'
        || authorityHash(snapshot.source) !== authorityHash(state.source) || snapshot.source.deviceId !== deviceId
        || snapshot.linkRevision < state.linkRevision || snapshot.storeRevision < state.storeRevision
        || !target || target.accountId !== account.id || target.role !== 'therapist' || !target.scopeAllowed
        || target.identityState !== 'ready' || target.employmentState !== 'active'
        || target.displayName !== account.displayName || target.authorizationVersion !== account.authorizationVersion
        || target.accountRevision !== account.revision) deny();
      const previous = state.staff.find(person => person.staffId === target.staffId || person.accountId === account.id);
      const staff = statements.getStaff.get(target.staffId);
      if (staff || previous) {
        if (!staff || !previous || previous.staffId !== target.staffId || previous.accountId !== account.id
          || !previous.linked || staff.role !== 'therapist' || staff.store_id !== localStoreId
          || staff.employment_state !== 'active' || previous.authorizationVersion !== account.authorizationVersion) deny();
        return { existing: true, staff, state, target };
      }
      return { existing: false, state, target };
    };
    db.exec('BEGIN IMMEDIATE');
    try {
      const checked = check();
      if (checked.existing) { db.exec('COMMIT'); return { installed: true, staff: publicStaff(checked.staff) }; }
      const at = toIso(currentMs()), { state, target } = checked;
      // No PIN is generated or copied. Only a freshly verified central social
      // session can open this new account; existing local authors are untouched.
      db.prepare(`INSERT INTO staff_credentials (staff_id, display_name, store_id, role, employment_state,
        pin_salt, pin_hash, pin_policy_json, staff_auth_version, failed_attempts, locked_until_ms, updated_at)
        VALUES (?, ?, ?, 'therapist', 'active', '', '', ?, 1, 0, NULL, ?)`)
        .run(target.staffId, target.displayName, localStoreId, JSON.stringify({ kind: 'central_identity_only', version: 1 }), at);
      const next = { ...state, linkRevision: snapshot.linkRevision, storeRevision: snapshot.storeRevision,
        staff: [...state.staff, { ...target, centralHash: authorityHash(target), linked: true }], snapshotHash: null };
      db.prepare('UPDATE directory_authority_state SET value_json = ? WHERE local_store_id = ?').run(JSON.stringify(next), localStoreId);
      audit({ actor: account.id, device: deviceId, action: 'social_staff_installed', result: 'ok', reason: `request:${installation.requestId}` });
      db.exec('COMMIT'); return { installed: true, staff: publicStaff(statements.getStaff.get(target.staffId)) };
    } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  }

  function authenticateCentralEmail({ account, destinationId, deviceId, localStoreId, expiresAt }) {
    const at = currentMs(), device = activeDeviceOrError(deviceId);
    if (!device.ok || device.device.store_id !== localStoreId || !["pc", "windows"].includes(device.device.platform)
      || !Number.isSafeInteger(expiresAt) || expiresAt <= at || expiresAt > at + 86_400_000) {
      throw new SyntheticSecurityError("HQ_EMAIL_STAFF_LINK_REQUIRED", "이 계정과 현재 PC의 연결을 확인해주세요.");
    }
    let staffId;
    if (installationKind === "headquarters") {
      const matches = listStaffDirectory({ includeInactive: true }).filter(staff => {
        const binding = administratorIdentityJournal.bindingFor(staff.id);
        if (!binding || account?.storeId !== null || account?.role !== "hq" || account.employmentState !== "active" || account.identityState !== "ready"
          || binding.account.id !== account.id || binding.organizationId !== account.organizationId || binding.destinationId !== destinationId
          || staff.role !== "hq" || staff.storeId !== localStoreId || staff.employmentState !== "active") return false;
        const local = administratorIdentityLocalContext({ deviceId, localStoreId, staffId: staff.id });
        return authorityHash(local.source) === authorityHash(binding.local.source);
      });
      if (matches.length === 1) staffId = matches[0].id;
    } else staffId = directoryAuthority.emailLoginContext({ deviceId, localStoreId, destinationId }, account).staffId;
    const staff = staffId && statements.getStaff.get(staffId);
    if (!staff || staff.role !== account.role) throw new SyntheticSecurityError("HQ_EMAIL_STAFF_LINK_REQUIRED", "이메일 계정을 이 PC의 기존 직원과 먼저 연결해주세요.");
    const maxMs = expiresAt - at;
    const session = createSession({ staffId, role: staff.role, purpose: "desktop_staff", idleMs: maxMs, maxMs, deviceId,
      deviceGrantEpoch: Number(device.device.grant_epoch), staffAuthVersion: Number(staff.staff_auth_version), absoluteExpiresAtMs: expiresAt });
    audit({ actor: staffId, device: deviceId, action: "staff_email_login", result: "ok", reason: "verified central account and existing local author" });
    return { ok: true, session };
  }

  function endCentralEmailSession({ authGrantId, sessionId, deviceId }) {
    const at = currentMs();
    db.prepare("UPDATE auth_grants SET revoked_at_ms = ? WHERE grant_hash = ? AND realm_id = ? AND device_id = ? AND grant_kind = 'request' AND revoked_at_ms IS NULL")
      .run(at, hashAuthGrant({ securityPepper: effectiveSecurityPepper, realmId, authGrantId }), realmId, deviceId);
    db.prepare("UPDATE sessions SET consumed_at_ms = ? WHERE session_id = ? AND device_id = ? AND purpose = 'desktop_staff' AND consumed_at_ms IS NULL")
      .run(at, sessionId, deviceId);
    // Attribution remains valid for work created before logout; it cannot
    // authorize a new request. Existing records keep their original author.
  }

  function authenticatePcLocalWork({ staffId, authVersion, role, deviceId, localStoreId, deviceGrantEpoch, hours }) {
    const device = activeDeviceOrError(deviceId), staff = statements.getStaff.get(staffId);
    if (installationKind !== "store" || !device.ok || !["pc", "windows"].includes(device.device.platform)
      || device.device.store_id !== localStoreId || Number(device.device.grant_epoch) !== deviceGrantEpoch
      || !staff || staff.store_id !== localStoreId || staff.employment_state !== "active"
      || !["director", "therapist"].includes(role) || staff.role !== role
      || Number(staff.staff_auth_version) !== authVersion || !pcSessionHoursValid(hours)) {
      throw new SyntheticSecurityError("PC_LOCAL_WORK_CREDENTIAL_CHANGED", "이 PC의 현재 직원과 권한을 다시 확인해주세요.");
    }
    const sessionMs = hours * 3_600_000;
    const session = createSession({ staffId, role, purpose: "desktop_staff", idleMs: sessionMs, maxMs: sessionMs,
      deviceId, deviceGrantEpoch, staffAuthVersion: authVersion });
    audit({ actor: staffId, device: deviceId, action: "staff_local_work_login", result: "ok" });
    return session;
  }

  function mobileCentralContext({ account, destinationId, sourceDeviceId, deviceId, localStoreId }) {
    const mobile = activeDeviceOrError(deviceId), source = getDeviceAuthorizationBinding(sourceDeviceId);
    if (installationKind !== "store" || !mobile.ok || mobile.device.platform !== "android"
      || normalizeStoreId(mobile.device.store_id) !== localStoreId || source?.status !== "active"
      || !["pc", "windows"].includes(source.platform) || source.storeId !== localStoreId
      || !["director", "therapist"].includes(account?.role)) {
      throw new SyntheticSecurityError("HQ_EMAIL_STAFF_LINK_REQUIRED", "이 계정과 매장 PC의 연결을 먼저 확인해주세요.");
    }
    const linked = directoryAuthority.emailLoginContext({ deviceId: sourceDeviceId, localStoreId, destinationId }, account);
    const staff = statements.getStaff.get(linked.staffId);
    if (!staff || staff.employment_state !== "active" || staff.role !== account.role || normalizeStoreId(staff.store_id) !== localStoreId) {
      throw new SyntheticSecurityError("HQ_EMAIL_STAFF_LINK_REQUIRED", "이 계정과 매장 PC의 연결을 먼저 확인해주세요.");
    }
    return { staff, source, mobile: mobile.device };
  }

  let pcCurrentSessionReader = null;
  let mobileAccountDestinationReader = null;
  function setMobileAccountDestinationReader(reader) {
    if (typeof reader !== 'function') throw new TypeError('HQ_MOBILE_ACCOUNT_CONFIGURATION_REQUIRED');
    mobileAccountDestinationReader = reader;
    return () => { if (mobileAccountDestinationReader === reader) mobileAccountDestinationReader = null; };
  }
  function setPcCurrentSessionReader(reader) {
    pcCurrentSessionReader = reader;
    return () => { if (pcCurrentSessionReader === reader) pcCurrentSessionReader = null; };
  }

  // Read-only authority for an already approved customer terminal. No staff
  // session/grant is issued to the tablet; ledger jobs still run on this PC.
  function customerTerminalPcContext({sourceDeviceId,deviceId,localStoreId}) {
    const current=pcCurrentSessionReader?.(),mobile=getDeviceAuthorizationBinding(deviceId),source=getDeviceAuthorizationBinding(sourceDeviceId);
    const staff=current&&statements.getStaff.get(current.staffId);
    if(installationKind!=='store'||!current||current.sourceDeviceId!==sourceDeviceId||current.storeId!==localStoreId
      ||current.role!=='director'||!staff||staff.role!=='director'||staff.employment_state!=='active'||normalizeStoreId(staff.store_id)!==localStoreId
      ||mobile?.status!=='active'||mobile.platform!=='android'||mobile.storeId!==localStoreId
      ||source?.status!=='active'||!['pc','windows'].includes(source.platform)||source.storeId!==localStoreId
      ||!Number.isSafeInteger(current.expiresAt)||current.expiresAt<=currentMs()
      ||typeof current.sessionRevision!=='string'||!current.sessionRevision)return null;
    return {actorId:staff.staff_id,pcDeviceId:sourceDeviceId,sessionRevision:current.sessionRevision};
  }

  // A mobile caller cannot supply a PC identity, actor, or store label for a new terminal.
  function customerLobbyPcContext({ deviceId, localStoreId }) {
    const sourceDeviceId = pcCurrentSessionReader?.()?.sourceDeviceId;
    if (!sourceDeviceId) return null;
    const owner = customerTerminalPcContext({sourceDeviceId, deviceId, localStoreId});
    return owner ? { ...owner, storeName: getFirstOwnerStatus().storeName ?? "" } : null;
  }

  function customerStandbyPcContext({ deviceId, localStoreId, actorId }) {
    const sourceDeviceId = pcCurrentSessionReader?.()?.sourceDeviceId;
    if (!sourceDeviceId || !actorId) return null;
    const owner = customerTerminalPcContext({ sourceDeviceId, deviceId, localStoreId });
    if (!owner || owner.actorId !== actorId) return null;
    return { ...owner, storeName: getFirstOwnerStatus().storeName ?? "" };
  }

  // Registration is independent of login. An optional existing PC author
  // mapping can only be returned after this same person signs in on the phone.
  function approveSignedInMobileAccount({ deviceId, sessionId }) {
    const row = mobileCentralSession(sessionId);
    if (installationKind !== 'store' || !mobileCentralSessionValid(row, deviceId)) return null;
    const evidence = JSON.parse(row.context_json), account = evidence.account;
    const current = pcCurrentSessionReader?.(), mapping = current?.accountMapping;
    const device = getDeviceAuthorizationBinding(deviceId);
    if (!account || !mapping || !current.mobileAccountDestination
      || device?.status !== 'active' || device.platform !== 'android' || device.customerOnly === true
      || device.storeId !== current.storeId || !Number.isSafeInteger(current.expiresAt) || current.expiresAt <= currentMs()
      || current.sourceDeviceId !== evidence.sourceDeviceId || current.staffId !== evidence.staffId
      || current.storeId !== evidence.localStoreId || current.role !== account.role
      || mapping.localStaffId !== evidence.staffId || mapping.localStoreId !== evidence.localStoreId
      || mapping.role !== account.role || mapping.centralAccountId !== account.id
      || mapping.organizationId !== account.organizationId || mapping.centralStoreId !== account.storeId
      || mapping.centralAuthorizationVersion !== account.authorizationVersion
      || mapping.localStaffAuthVersion !== Number(statements.getStaff.get(evidence.staffId)?.staff_auth_version)) return null;
    const source = getDeviceAuthorizationBinding(current.sourceDeviceId);
    const metadata = { schema: 'BC-MOBILE-ACCOUNT-APPROVAL-1', realmId, deviceId,
      deviceKeyHash: Buffer.from(device.publicKeyFingerprint.slice('sha256:'.length), 'base64url').toString('hex'),
      deviceGrantEpoch: device.grantEpoch, sourceDeviceId: current.sourceDeviceId, source,
      mapping: current.accountMapping, destination: current.mobileAccountDestination };
    const approvalId = authorityHash(metadata);
    const existing = db.prepare('SELECT value_json FROM mobile_account_approvals WHERE approval_id = ?').get(approvalId);
    if (existing) return JSON.parse(existing.value_json);
    const result = { ...metadata, approvalId, approvedAt: toIso(currentMs()) };
    db.prepare('INSERT INTO mobile_account_approvals(approval_id,device_id,value_json) VALUES(?,?,?)')
      .run(approvalId, deviceId, JSON.stringify(result));
    return result;
  }

  function mobileAccountAuthorContext(approvalId, deviceId, storeId) {
    const fail = () => { throw Object.assign(new Error('HQ_MOBILE_ACCOUNT_APPROVAL_CHANGED'), { code: 'HQ_MOBILE_ACCOUNT_APPROVAL_CHANGED' }); };
    const row = db.prepare('SELECT value_json FROM mobile_account_approvals WHERE approval_id = ?').get(approvalId);
    if (!row) fail();
    const approval = JSON.parse(row.value_json), mobile = getDeviceAuthorizationBinding(deviceId), m = approval.mapping;
    if (approval.approvalId !== approvalId || approval.deviceId !== deviceId || approval.realmId !== realmId
      || !mobile || mobile.status !== 'active' || mobile.platform !== 'android' || mobile.storeId !== normalizeStoreId(storeId)
      || m?.localStoreId !== mobile.storeId) fail();
    const source = getDeviceAuthorizationBinding(approval.sourceDeviceId);
    const followed = directoryAuthority.followState({ deviceId: approval.sourceDeviceId, localStoreId: m.localStoreId });
    if (!followed) fail();
    const mapping = directoryAuthority.validatePcApprovedAccountMapping({ deviceId: approval.sourceDeviceId,
      localStoreId: m.localStoreId, destinationId: followed.destinationId }, m);
    const destination = mobileAccountDestinationReader?.();
    if (!destination) fail();
    const staff = statements.getStaff.get(m.localStaffId);
    return { approval, current: { realmId, deviceId, deviceKeyHash: Buffer.from(mobile.publicKeyFingerprint.slice(7), 'base64url').toString('hex'),
      deviceGrantEpoch: mobile.grantEpoch, sourceDeviceId: approval.sourceDeviceId, source, mapping, destination,
      displayName: normalizeDisplayName(staff?.display_name, m.localStaffId) } };
  }
  function readMobileAccountAuthorEvidence(entitlement) {
    const archived = db.prepare('SELECT * FROM mobile_account_authorizations WHERE entitlement_hash = ?').get(entitlement.entitlement_hash);
    if (!archived) throw Object.assign(new Error('HQ_MOBILE_ACCOUNT_AUTHORIZATION_INVALID'), { code: 'HQ_MOBILE_ACCOUNT_AUTHORIZATION_INVALID' });
    const context = mobileAccountAuthorContext(archived.approval_id, entitlement.device_id, entitlement.store_id);
    const result = verifyMobileAccountAuthorEvidence({ accountProof: JSON.parse(archived.value_json), ...context, now: currentMs });
    if (result.receiptHash !== archived.receipt_hash || result.receiptHash !== entitlement.proof_hash
      || result.proofIssuedAt !== Number(archived.issued_at_ms) || result.authorExpiresAt !== Number(archived.expires_at_ms)
      || result.offlineAuthorization.staffId !== entitlement.staff_id || result.offlineAuthorization.role !== entitlement.role
      || result.offlineAuthorization.authVersion !== Number(entitlement.staff_auth_version)) {
      throw Object.assign(new Error('HQ_MOBILE_ACCOUNT_AUTHORIZATION_INVALID'), { code: 'HQ_MOBILE_ACCOUNT_AUTHORIZATION_INVALID' });
    }
    return result;
  }

  function privateStaffContext(approvalId, deviceId, storeId) {
    if (installationKind !== "store" || !/^[a-f0-9]{64}$/.test(approvalId ?? "")) return null;
    try {
      const { approval, current } = mobileAccountAuthorContext(approvalId, deviceId, storeId);
      const staff = statements.getStaff.get(current.mapping.localStaffId);
      const device = statements.getDevice.get(deviceId);
      if (!staff || staff.store_id !== storeId || staff.employment_state !== "active"
        || !["director", "therapist"].includes(staff.role)
        || approval.deviceGrantEpoch !== current.deviceGrantEpoch || approval.deviceKeyHash !== current.deviceKeyHash
        || authorityHash(approval.source) !== authorityHash(current.source)
        || authorityHash(approval.mapping) !== authorityHash(current.mapping)
        || authorityHash(approval.destination) !== authorityHash(current.destination)) return null;
      const approvalRow = db.prepare("SELECT revision, approved_at_ms FROM staff_private_approvals WHERE approval_id = ?").get(approvalId);
      return { staff, device, approvalRow };
    } catch { return null; }
  }

  function manageStaffPrivateAccess({ action, approvalId, managerStaffId, storeId }) {
    if (installationKind !== "store" || !["list", "allow", "revoke"].includes(action)) {
      throw Object.assign(new Error("Staff private access unavailable"), { code: "STAFF_PRIVATE_UNAVAILABLE", statusCode: 403 });
    }
    if (action !== "list") {
      const row = db.prepare("SELECT device_id FROM mobile_account_approvals WHERE approval_id = ?").get(approvalId);
      const context = row && privateStaffContext(approvalId, row.device_id, storeId);
      if (!context) throw Object.assign(new Error("Staff private approval unavailable"), { code: "STAFF_PRIVATE_NOT_APPROVED", statusCode: 403 });
      const updated = action === "allow"
        ? db.prepare(`INSERT INTO staff_private_approvals (approval_id, revision, approved_at_ms, approved_by_staff_id)
            VALUES (?,?,?,?) ON CONFLICT (approval_id) DO NOTHING`).run(approvalId, randomUUID(), currentMs(), managerStaffId)
        : db.prepare("DELETE FROM staff_private_approvals WHERE approval_id = ?").run(approvalId);
      if (updated.changes) audit({ actor: managerStaffId, device: row.device_id, action: `staff_private_${action}`, result: "ok" });
    }
    const approvals = db.prepare(`SELECT a.approval_id, a.device_id FROM mobile_account_approvals a
      JOIN devices d ON d.device_id = a.device_id WHERE d.store_id = ? AND d.status = 'active'`).all(storeId);
    return approvals.flatMap(row => {
      const context = privateStaffContext(row.approval_id, row.device_id, storeId);
      if (!context) return [];
      const { device, staff, approvalRow } = context;
      return [{ approvalId: row.approval_id, deviceName: device.name, deviceCode: row.device_id.slice(-6).toUpperCase(),
        staffName: normalizeDisplayName(staff.display_name, staff.staff_id), approved: Boolean(approvalRow) }];
    });
  }

  function resumeStaffPrivateAuthorization(input) {
    const { deviceId, staffId, storeId, offlineAuthorizationId, resumeSecret, accountProof } = input;
    const approvalId = accountProof?.approvalId;
    const context = privateStaffContext(approvalId, deviceId, storeId);
    const denied = { ok: false, errorCode: "STAFF_PRIVATE_NOT_APPROVED" };
    if (!context?.approvalRow || context.staff.staff_id !== staffId) return denied;
    const { revision } = context.approvalRow;
    db.exec("BEGIN IMMEDIATE");
    try {
      adoptMobileAccountAuthorization({ authorization: { offlineAuthorizationId, resumeSecret, accountProof },
        deviceId, storeId, withinTransaction: true });
      const found = lookupOfflineAuthorEntitlement(offlineAuthorizationId);
      if (!found.ok || found.entitlement.authorization_source !== "mobile-account-proof") throw new Error("Proof required");
      const result = resumeOfflineAuthorization({ offlineAuthorizationId, resumeSecret, deviceId, staffId, storeId });
      if (!result.ok) throw new Error("Resume refused");
      const grantHash = hashAuthGrant({ securityPepper: effectiveSecurityPepper, realmId, authGrantId: result.requestGrant.authGrantId });
      db.prepare(`UPDATE auth_grants SET staff_private_approval_id = ?, staff_private_revision = ?, staff_private_entitlement_hash = ?
        WHERE grant_hash = ?`).run(approvalId, revision, found.entitlement.entitlement_hash, grantHash);
      db.exec("COMMIT");
      return result;
    } catch {
      db.exec("ROLLBACK");
      return denied;
    }
  }

  function verifyStaffPrivateGrant(input) {
    const { grant } = lookupAuthGrant(input.authGrantId);
    return grant?.staff_private_approval_id && grant.staff_private_revision && grant.staff_private_entitlement_hash
      ? verifyAuthGrant({ ...input, requiredRoles: ["director", "therapist"] })
      : { ok: false, errorCode: "STAFF_PRIVATE_SIGN_IN_REQUIRED" };
  }
  // Internal only, after verifying the signed private request. Never forward
  // the mobile token, consultation content or contact details to the ledger.
  function verifyFieldCreditGrant({authGrantId,deviceId,staffId,storeId}) {
    const checked = verifyStaffPrivateGrant({authGrantId,deviceId,staffId,storeId});
    if (!checked.ok) return checked;
    const {grant} = lookupAuthGrant(authGrantId);
    const {current} = mobileAccountAuthorContext(grant.staff_private_approval_id, deviceId, storeId);
    const m = current.mapping;
    return {...checked,organizationId:m.organizationId,centralStoreId:m.centralStoreId,
      accountId:m.centralAccountId,authorizationVersion:m.centralAuthorizationVersion,
      sourceDeviceId:current.source.deviceId,sourceEpoch:current.source.grantEpoch};
  }
  function hasStaffPrivateAccess({ deviceId, staffId, storeId }) {
    const rows = db.prepare(`SELECT a.approval_id FROM mobile_account_approvals a
      JOIN staff_private_approvals p ON p.approval_id = a.approval_id WHERE a.device_id = ?`).all(deviceId);
    return rows.some(row => {
      const context = privateStaffContext(row.approval_id, deviceId, storeId);
      return context?.approvalRow && context.staff.staff_id === staffId;
    });
  }
  function adoptMobileAccountAuthorization({ authorization, deviceId, storeId, withinTransaction = false }) {
    const context = mobileAccountAuthorContext(authorization?.accountProof?.approvalId, deviceId, storeId);
    const id = authorization?.offlineAuthorizationId;
    const entitlementHash = hashOfflineAuthorizationId({ securityPepper: effectiveSecurityPepper, realmId, offlineAuthorizationId: id });
    const existing = statements.getOfflineAuthorEntitlement.get(entitlementHash);
    const archived = db.prepare('SELECT * FROM mobile_account_authorizations WHERE entitlement_hash = ?').get(entitlementHash);
    const knownAuthor = existing || archived ? { id, receiptHash: archived?.receipt_hash,
      issuedAt: Number(archived?.issued_at_ms), expiresAt: Number(archived?.expires_at_ms), staffId: existing?.staff_id,
      role: existing?.role, authVersion: Number(existing?.staff_auth_version), deviceId: existing?.device_id, storeId: existing?.store_id,
      secretMatches: existing?.revoked_at_ms === null && existing.authorization_source === 'mobile-account-proof'
        && constantTimeEqual(existing.resume_secret_hash, hashOfflineResumeSecret({ securityPepper: effectiveSecurityPepper, realmId, resumeSecret: authorization.resumeSecret })) } : null;
    const checked = validateMobileAccountAuthorization({ authorization, ...context, now: currentMs, knownAuthor });
    if (knownAuthor) return { ok: true, status: 'already-adopted', offlineAuthorizationId: id, registeredAt: toIso(Number(existing.registered_at_ms)) };
    const at = currentMs(), a = checked.offlineAuthorization;
    if (!withinTransaction) db.exec('BEGIN IMMEDIATE');
    try {
      statements.insertOfflineAuthorEntitlement.run(entitlementHash,
        hashOfflineResumeSecret({ securityPepper: effectiveSecurityPepper, realmId, resumeSecret: a.resumeSecret }), realmId,
        deviceId, a.staffId, a.role, a.storeId, a.authVersion, context.current.deviceGrantEpoch,
        checked.proofIssuedAt, at, 'mobile-account-proof', checked.receiptHash);
      db.prepare('INSERT INTO mobile_account_authorizations VALUES(?,?,?,?,?,?)').run(entitlementHash, checked.approvalId,
        checked.receiptHash, checked.proofIssuedAt, checked.authorExpiresAt, JSON.stringify(checked.accountProof));
      if (!withinTransaction) db.exec('COMMIT');
    } catch (error) { if (!withinTransaction) { try { db.exec('ROLLBACK'); } catch {} } throw error; }
    return { ok: true, status: 'adopted', offlineAuthorizationId: id, registeredAt: toIso(at) };
  }
  function adoptMobileAccountAuthorizations({ items, deviceId, storeId, activeAuthorizationId }) {
    if (!Array.isArray(items) || items.length > 100 || new Set(items.map(item => item?.offlineAuthorizationId)).size !== items.length) {
      throw Object.assign(new Error('HQ_MOBILE_ACCOUNT_AUTHORIZATION_INVALID'), { code: 'HQ_MOBILE_ACCOUNT_AUTHORIZATION_INVALID' });
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const results = items.map(authorization => {
        try { return adoptMobileAccountAuthorization({ authorization, deviceId, storeId, withinTransaction: true }); }
        catch (error) {
          if (authorization?.offlineAuthorizationId !== activeAuthorizationId && /^HQ_(?:MOBILE_ACCOUNT|EMAIL_STAFF_LINK|SOURCE_DEVICE|AUTHORITY_PC|DESTINATION)/.test(error?.code ?? ''))
            return { ok: true, status: 'review_required', offlineAuthorizationId: String(authorization?.offlineAuthorizationId ?? ''), code: error.code };
          throw error;
        }
      });
      db.exec('COMMIT'); return { ok: true, results };
    } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  }

  function authenticateCentralMobile({ account, destinationId, sourceDeviceId, deviceId, localStoreId, expiresAt }) {
    const at = currentMs();
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= at || expiresAt > at + 86_400_000) {
      throw new SyntheticSecurityError("HQ_AUTH_FORBIDDEN", "중앙 로그인 유효시간을 확인해주세요.");
    }
    const checked = mobileCentralContext({ account, destinationId, sourceDeviceId, deviceId, localStoreId });
    const session = createSession({ staffId: checked.staff.staff_id, role: checked.staff.role, purpose: "staff",
      idleMs: expiresAt - at, maxMs: expiresAt - at, deviceId,
      deviceGrantEpoch: Number(checked.mobile.grant_epoch), staffAuthVersion: Number(checked.staff.staff_auth_version), absoluteExpiresAtMs: expiresAt });
    const evidence = { account: { id: account.id, organizationId: account.organizationId, storeId: account.storeId,
      role: account.role, employmentState: account.employmentState, identityState: account.identityState,
      authorizationVersion: account.authorizationVersion }, destinationId, sourceDeviceId, localStoreId,
      staffId: checked.staff.staff_id, source: checked.source };
    db.prepare("INSERT INTO mobile_central_sessions(session_id,device_id,context_json,expires_at_ms) VALUES(?,?,?,?)")
      .run(session.sessionId, deviceId, JSON.stringify(evidence), expiresAt);
    audit({ actor: checked.staff.staff_id, device: deviceId, action: "mobile_central_login", result: "ok", reason: "existing PC author and independent mobile central session" });
    return { ok: true, session };
  }

  function mobileCentralSession(sessionId) {
    return sessionId ? db.prepare("SELECT * FROM mobile_central_sessions WHERE session_id = ?").get(sessionId) : null;
  }

  function mobileCentralSessionValid(row, deviceId, { createdAt = null } = {}) {
    if (!row || row.device_id !== deviceId || !Number.isSafeInteger(Number(row.expires_at_ms))) return false;
    const at = createdAt ?? currentMs();
    if (at >= Number(row.expires_at_ms) || row.ended_at_ms !== null && at >= Number(row.ended_at_ms)) return false;
    // Historical attribution retains the original author, even when the live
    // PC connection has since changed. It cannot resume a current session.
    if (createdAt !== null) return true;
    try {
      const context = JSON.parse(row.context_json);
      if (context.kind === 'pc-current') return false;
      const checked = mobileCentralContext({ ...context, deviceId });
      return checked.staff.staff_id === context.staffId && authorityHash(checked.source) === authorityHash(context.source);
    } catch { return false; }
  }

  // Close only inherited sessions at upgrade. Keep original attributions and
  // their cutoff so signed work authored earlier can still be reconciled.
  function retirePcHandoffs() {
    const inherited = db.prepare(`SELECT session_id, device_id FROM mobile_central_sessions
      WHERE ended_at_ms IS NULL AND CASE WHEN json_valid(context_json)
      THEN json_extract(context_json, '$.kind') END = 'pc-current'`).all();
    if (!inherited.length) return;
    db.exec('BEGIN IMMEDIATE');
    try {
      const at = currentMs();
      const end = db.prepare(`UPDATE mobile_central_sessions SET ended_at_ms = ?
        WHERE session_id = ? AND device_id = ? AND ended_at_ms IS NULL`);
      const consume = db.prepare(`UPDATE sessions SET consumed_at_ms = ?
        WHERE session_id = ? AND device_id = ? AND consumed_at_ms IS NULL`);
      const revoke = db.prepare(`UPDATE auth_grants SET revoked_at_ms = ?
        WHERE central_session_id = ? AND device_id = ? AND grant_kind = 'request' AND revoked_at_ms IS NULL`);
      for (const row of inherited) {
        if (!end.run(at, row.session_id, row.device_id).changes) continue;
        consume.run(at, row.session_id, row.device_id);
        revoke.run(at, row.session_id, row.device_id);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function endMobileCentralSession({ deviceId, sessionId = null }) {
    const at = currentMs();
    // Only this device's central provenance is ended. PIN sessions, other
    // devices and original author evidence remain untouched.
    db.prepare(`UPDATE mobile_central_sessions SET ended_at_ms = ?
      WHERE device_id = ? AND ended_at_ms IS NULL AND (? IS NULL OR session_id = ?)`)
      .run(at, deviceId, sessionId, sessionId);
    db.prepare(`UPDATE sessions SET consumed_at_ms = ? WHERE session_id IN
      (SELECT session_id FROM mobile_central_sessions WHERE device_id = ? AND ended_at_ms IS NOT NULL)
      AND consumed_at_ms IS NULL`).run(at, deviceId);
    db.prepare(`UPDATE auth_grants SET revoked_at_ms = ? WHERE device_id = ? AND grant_kind = 'request'
      AND central_session_id IN (SELECT session_id FROM mobile_central_sessions WHERE device_id = ? AND ended_at_ms IS NOT NULL)
      AND revoked_at_ms IS NULL`).run(at, deviceId, deviceId);
  }

  function endMobileCentralStaffSessions(staffId) {
    for (const row of db.prepare(`SELECT m.session_id, m.device_id FROM mobile_central_sessions m
      JOIN sessions s ON s.session_id = m.session_id WHERE s.staff_id = ? AND m.ended_at_ms IS NULL`).all(staffId)) {
      endMobileCentralSession({ deviceId: row.device_id, sessionId: row.session_id });
    }
  }

  function endMobileCentralOfflineSession({ deviceId, offlineAuthorizationId }) {
    const found = lookupOfflineAuthorEntitlement(offlineAuthorizationId);
    if (!found.ok || found.entitlement.device_id !== deviceId || found.entitlement.authorization_source !== "central-account") {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    const central = mobileCentralSession(found.entitlement.central_session_id);
    if (!central || central.device_id !== deviceId) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    endMobileCentralSession({ deviceId, sessionId: central.session_id });
    return { ok: true };
  }

  async function createPairingReauthSession({ staffId, pin }) {
    const checked = await checkPin(staffId, pin, "pairing_reauth");
    if (!checked.ok) return checked;
    if (!MANAGER_ROLES.has(checked.role)) {
      audit({
        actor: checked.staffId,
        action: "pairing_reauth",
        result: "rejected",
        reason: "role not allowed",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED };
    }
    return {
      ok: true,
      session: createSession({
        staffId: checked.staffId,
        role: checked.role,
        purpose: "pairing",
        idleMs: effectiveSessionPolicy.pairingReauthMs,
        maxMs: effectiveSessionPolicy.pairingReauthMs,
        staffAuthVersion: checked.staffAuthVersion,
      }),
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  async function createDeviceAdminReauthSession({ staffId, pin }) {
    const checked = await checkPin(staffId, pin, "device_admin_reauth");
    if (!checked.ok) return checked;
    if (!MANAGER_ROLES.has(checked.role)) {
      audit({
        actor: checked.staffId,
        action: "device_admin_reauth",
        result: "rejected",
        reason: "role not allowed",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED };
    }
    return {
      ok: true,
      session: createSession({
        staffId: checked.staffId,
        role: checked.role,
        purpose: "device_admin",
        idleMs: effectiveSessionPolicy.deviceAdminReauthMs,
        maxMs: effectiveSessionPolicy.deviceAdminReauthMs,
        staffAuthVersion: checked.staffAuthVersion,
      }),
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  function verifySession({
    sessionId,
    token,
    requiredPurpose = null,
    requireManager = false,
    consume = false,
    touch = true,
    deviceId = null,
  }) {
    const session = statements.getSession.get(String(sessionId));
    const nowMs = currentMs();
    if (!session) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_SESSION };
    }
    if (!constantTimeEqual(
      hashToken({ securityPepper: effectiveSecurityPepper, realmId, token }),
      session.token_hash,
    )) {
      audit({
        actor: session.staff_id,
        action: "session_verify",
        result: "rejected",
        reason: "token mismatch",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_SESSION };
    }
    if (
      session.consumed_at_ms !== null
      || Number(session.expires_at_ms) <= nowMs
      || Number(session.idle_expires_at_ms) <= nowMs
    ) {
      audit({
        actor: session.staff_id,
        action: "session_verify",
        result: "rejected",
        reason: "session expired or consumed",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.SESSION_EXPIRED };
    }
    if (requiredPurpose && session.purpose !== requiredPurpose && !(requiredPurpose === "staff" && session.purpose === "desktop_staff")) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_SESSION };
    }
    if (requireManager && !MANAGER_ROLES.has(session.role)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED };
    }
    if (session.device_id !== null) {
      if (deviceId !== null && String(deviceId) !== session.device_id) {
        return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH };
      }
      const activeDevice = activeDeviceOrError(session.device_id);
      if (!activeDevice.ok) return activeDevice;
      if (Number(activeDevice.device.grant_epoch) !== Number(session.device_grant_epoch)) {
        return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_REVOKED };
      }
    }
    if (consume) {
      statements.consumeSession.run(nowMs, session.session_id);
    } else if (touch) {
      const idleMsByPurpose = {
        pairing: effectiveSessionPolicy.pairingReauthMs,
        device_admin: effectiveSessionPolicy.deviceAdminReauthMs,
      };
      const idleMs = session.purpose === "desktop_staff" ? Number(session.expires_at_ms) - nowMs
        : idleMsByPurpose[session.purpose] ?? effectiveSessionPolicy.idleSessionMs;
      statements.touchSession.run(
        nowMs,
        Math.min(Number(session.expires_at_ms), nowMs + idleMs),
        session.session_id,
      );
    }
    return {
      ok: true,
      staffId: session.staff_id,
      role: session.role,
      purpose: session.purpose,
      deviceId: session.device_id,
      deviceGrantEpoch: session.device_grant_epoch === null ? null : Number(session.device_grant_epoch),
      staffAuthVersion: session.staff_auth_version === null ? null : Number(session.staff_auth_version),
      expiresAtMs: Number(session.expires_at_ms),
    };
  }

  function createPairingCodeForStaff(staffId, lanBinding = null) {
    const nowMs = currentMs();
    const pairingCode = String(randomInt(0, 100_000_000)).padStart(8, "0");
    const codeId = `pair_${randomUUID()}`;
    const requestedExpiryMs = lanBinding ? Date.parse(String(lanBinding.expiresAt ?? "")) : NaN;
    const expiresAtMs = lanBinding
      ? Math.min(requestedExpiryMs, nowMs + effectiveSessionPolicy.pairingCodeMs)
      : nowMs + effectiveSessionPolicy.pairingCodeMs;
    const codeHash = hashPairingCode({
      securityPepper: effectiveSecurityPepper,
      realmId,
      code: pairingCode,
    });
    if (lanBinding) {
      if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs
        || !/^lan_runtime_[0-9a-f-]{36}$/.test(String(lanBinding.runtimeId ?? ""))
        || !/^lan_[0-9a-f-]{36}$/.test(String(lanBinding.sessionId ?? ""))
        || !/^dev_[A-Za-z0-9_-]{8,128}$/.test(String(lanBinding.deviceId ?? ""))
        || !/^sha256:[A-Za-z0-9_-]{43}$/.test(String(lanBinding.publicKeyFingerprint ?? ""))
        || !["new", "recover"].includes(lanBinding.mode)
        || !/^https:\/\/(?:127\.0\.0\.1|10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(String(lanBinding.endpoint ?? ""))
        || !/^sha256:[A-Za-z0-9_-]{43}$/.test(String(lanBinding.hubSpkiSha256 ?? ""))
        || !/^[a-f0-9]{64}$/.test(String(lanBinding.transcriptHash ?? ""))
        || (lanBinding.mode === "new" && lanBinding.previousHubSpkiSha256 !== "")
        || (lanBinding.mode === "recover" && !/^sha256:[A-Za-z0-9_-]{43}$/.test(String(lanBinding.previousHubSpkiSha256 ?? "")))) {
        throw new SyntheticSecurityError(
          SYNTHETIC_SECURITY_ERROR_CODES.LAN_PAIRING_BINDING_INVALID,
          "LAN 승인용 pairing binding이 올바르지 않습니다.",
        );
      }
      statements.insertLanPairingCode.run(
        codeId, codeHash, staffId, nowMs, expiresAtMs,
        lanBinding.runtimeId, lanBinding.sessionId, lanBinding.deviceId,
        lanBinding.publicKeyFingerprint, lanBinding.mode, lanBinding.endpoint,
        lanBinding.hubSpkiSha256, lanBinding.previousHubSpkiSha256, lanBinding.transcriptHash,
      );
    } else {
      statements.insertPairingCode.run(codeId, codeHash, staffId, nowMs, expiresAtMs);
    }
    audit({
      actor: staffId,
      action: "pairing_code_issued",
      result: "ok",
      reason: "one-time synthetic pairing code",
    });
    return {
      ok: true,
      codeId,
      pairingCode,
      expiresAt: toIso(expiresAtMs),
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  function issuePairingCode({ sessionId, token }) {
    const verified = verifySession({
      sessionId,
      token,
      requiredPurpose: "pairing",
      requireManager: true,
      consume: true,
    });
    if (!verified.ok) return verified;
    return createPairingCodeForStaff(verified.staffId);
  }

  function issuePairingCodeForAuthGrant({ authGrantId, deviceId, staffId, storeId }) {
    const verified = verifyAuthGrant({
      authGrantId,
      deviceId,
      staffId,
      storeId,
      requiredRoles: [...MANAGER_ROLES],
    });
    if (!verified.ok) return verified;
    return createPairingCodeForStaff(verified.staffId);
  }

  function issueLanPairingCodeForAuthGrant({ authGrantId, deviceId, staffId, storeId, binding }) {
    const verified = verifyAuthGrant({
      authGrantId,
      deviceId,
      staffId,
      storeId,
      requiredRoles: [...MANAGER_ROLES],
    });
    if (!verified.ok) return verified;
    return createPairingCodeForStaff(verified.staffId, binding);
  }

  function invalidateLanPairingCode({ codeId, sessionId, runtimeId, reason = "cancelled" } = {}) {
    const row = statements.getPairingCode.get(String(codeId ?? ""));
    if (!row || !row.lan_session_id || row.lan_session_id !== String(sessionId ?? "")
      || row.lan_runtime_id !== String(runtimeId ?? "")) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.LAN_PAIRING_BINDING_INVALID };
    }
    if (row.used_at_ms !== null || row.cancelled_at_ms !== null) return { ok: true, codeId: row.code_id };
    statements.cancelPairingCode.run(
      currentMs(),
      row.issued_by_actor,
      String(reason ?? "cancelled").slice(0, 200),
      row.code_id,
    );
    return { ok: true, codeId: row.code_id };
  }

  function getLanPairingCodeBinding(codeId) {
    const row = statements.getPairingCode.get(String(codeId ?? ""));
    if (!row?.lan_session_id) return null;
    return {
      runtimeId: row.lan_runtime_id,
      sessionId: row.lan_session_id,
      deviceId: row.lan_device_id,
      publicKeyFingerprint: row.lan_public_key_fingerprint,
      mode: row.lan_mode,
      endpoint: row.lan_endpoint,
      hubSpkiSha256: row.lan_hub_spki_sha256,
    };
  }

  function validateLanPairingBinding(row, lanApproval, { deviceId, fingerprint, mode }) {
    if (!row?.lan_session_id) return { ok: true, lanBound: false };
    const valid = lanApproval && row.lan_runtime_id === String(lanApproval.runtimeId ?? "")
      && row.lan_session_id === String(lanApproval.sessionId ?? "")
      && row.lan_device_id === String(deviceId ?? "")
      && row.lan_public_key_fingerprint === String(fingerprint ?? "")
      && row.lan_mode === String(mode ?? "")
      && row.lan_endpoint === String(lanApproval.endpoint ?? "")
      && row.lan_hub_spki_sha256 === String(lanApproval.hubSpkiSha256 ?? "")
      && row.lan_previous_hub_spki_sha256 === String(lanApproval.previousHubSpkiSha256 ?? "")
      && Number(row.expires_at_ms) > currentMs();
    return valid
      ? { ok: true, lanBound: true }
      : { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.LAN_PAIRING_BINDING_INVALID };
  }

  function cancelPairingCode({ sessionId, token, codeId, reason = "cancelled" }) {
    const row = statements.getPairingCode.get(String(codeId ?? ""));
    const nowMs = currentMs();
    if (!row) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_PAIRING_CODE };
    if (row.used_at_ms !== null) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_USED };
    if (row.cancelled_at_ms !== null) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_CANCELLED };
    if (Number(row.expires_at_ms) <= nowMs) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_EXPIRED };
    }
    const verified = verifySession({
      sessionId,
      token,
      requiredPurpose: "pairing",
      requireManager: true,
      consume: true,
    });
    if (!verified.ok) return verified;
    const update = statements.cancelPairingCode.run(
      nowMs,
      verified.staffId,
      String(reason ?? "cancelled").slice(0, 200),
      row.code_id,
    );
    if (Number(update.changes) !== 1) {
      const current = statements.getPairingCode.get(row.code_id);
      return {
        ok: false,
        errorCode: current?.cancelled_at_ms !== null
          ? SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_CANCELLED
          : SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_USED,
      };
    }
    audit({
      actor: verified.staffId,
      action: "pairing_code_cancelled",
      result: "ok",
      reason: "synthetic pairing code cancelled",
    });
    return { ok: true, codeId: row.code_id, cancelledAt: toIso(nowMs) };
  }

  function recordPairingOfferFailure(row, nowMs) {
    const failedAttempts = Number(row.failed_attempts ?? 0) + 1;
    const lockedUntilMs = failedAttempts >= effectiveSessionPolicy.maxPinFailures
      ? nowMs + effectiveSessionPolicy.pinLockMs
      : null;
    statements.updatePairingFailures.run(failedAttempts, lockedUntilMs, row.code_id);
    audit({
      actor: row.issued_by_actor,
      action: "device_pair_by_offer",
      result: "rejected",
      reason: lockedUntilMs ? "pairing offer locked after failures" : "pairing code mismatch",
    });
    return {
      ok: false,
      errorCode: lockedUntilMs
        ? SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_LOCKED
        : SYNTHETIC_SECURITY_ERROR_CODES.INVALID_PAIRING_CODE,
      failedAttempts,
      lockedUntil: lockedUntilMs ? toIso(lockedUntilMs) : null,
    };
  }

  function insertPairedDeviceFromOffer({
    row,
    publicKeyPem,
    fingerprint,
    platform,
    name,
    nowMs,
    action,
    deviceId: requestedDeviceId = null,
  }) {
    const deviceId = requestedDeviceId === null ? `dev_${randomUUID()}` : String(requestedDeviceId).trim();
    if (!/^dev_[A-Za-z0-9_-]{8,128}$/.test(deviceId) || statements.getDevice.get(deviceId)) {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_RECOVERY_IDENTITY_CONFLICT,
        "등록하려는 장치 ID를 사용할 수 없습니다.",
      );
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      const update = statements.markPairingCodeUsed.run(nowMs, deviceId, row.code_id);
      if (Number(update.changes) !== 1) {
        const current = statements.getPairingCode.get(row.code_id);
        if (current?.cancelled_at_ms !== null) {
          throw new SyntheticSecurityError(
            SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_CANCELLED,
            "취소된 페어링 코드입니다.",
          );
        }
        throw new SyntheticSecurityError(
          SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_USED,
          "이미 사용된 페어링 코드입니다.",
        );
      }
      statements.insertDevice.run(
        deviceId,
        realmId,
        publicKeyPem,
        fingerprint,
        normalizePlatform(platform),
        String(name ?? "").trim() || "이름 없는 장치",
        normalizeStoreId(statements.getStaff.get(row.issued_by_actor)?.store_id),
        nowMs,
      );
      statements.resetPairingFailures.run(row.code_id);
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Transaction may already be closed by SQLite after a constraint failure.
      }
      if (error instanceof SyntheticSecurityError) throw error;
      throw error;
    }
    audit({
      actor: row.issued_by_actor,
      device: deviceId,
      action,
      result: "ok",
      reason: "synthetic device paired",
    });
    return {
      ok: true,
      deviceId,
      realmId,
      fingerprint,
      status: "active",
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  function pairDeviceByOffer({
    codeId, code, publicKeyPem, displayedFingerprint, platform, name, deviceId = null, lanApproval = null,
  }) {
    const nowMs = currentMs();
    const row = statements.getPairingCode.get(String(codeId ?? ""));
    if (!row || !/^\d{8}$/.test(String(code))) {
      audit({ action: "device_pair_by_offer", result: "rejected", reason: "pairing offer invalid" });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_PAIRING_CODE };
    }
    const lockedUntil = row.locked_until_ms === null ? null : Number(row.locked_until_ms);
    if (lockedUntil !== null && lockedUntil > nowMs) {
      audit({
        actor: row.issued_by_actor,
        action: "device_pair_by_offer",
        result: "rejected",
        reason: "pairing offer locked",
      });
      return {
        ok: false,
        errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_LOCKED,
        lockedUntil: toIso(lockedUntil),
      };
    }
    const fingerprint = computePublicKeyFingerprint(publicKeyPem);
    if (fingerprint !== String(displayedFingerprint)) {
      audit({
        actor: row.issued_by_actor,
        action: "device_pair_by_offer",
        result: "rejected",
        reason: "fingerprint mismatch",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.FINGERPRINT_MISMATCH };
    }
    const lanBinding = validateLanPairingBinding(row, lanApproval, {
      deviceId,
      fingerprint,
      mode: "new",
    });
    if (!lanBinding.ok) return lanBinding;
    const candidateHash = hashPairingCode({
      securityPepper: effectiveSecurityPepper,
      realmId,
      code,
    });
    if (!constantTimeEqual(row.code_hash, candidateHash)) {
      return recordPairingOfferFailure(row, nowMs);
    }
    if (row.cancelled_at_ms !== null) {
      audit({
        actor: row.issued_by_actor,
        action: "device_pair_by_offer",
        result: "rejected",
        reason: "pairing code cancelled",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_CANCELLED };
    }
    if (row.used_at_ms !== null) {
      audit({
        actor: row.issued_by_actor,
        action: "device_pair_by_offer",
        result: "rejected",
        reason: "pairing code already used",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_USED };
    }
    if (Number(row.expires_at_ms) <= nowMs) {
      audit({
        actor: row.issued_by_actor,
        action: "device_pair_by_offer",
        result: "rejected",
        reason: "pairing code expired",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_EXPIRED };
    }
    return insertPairedDeviceFromOffer({
      row,
      publicKeyPem,
      fingerprint,
      platform,
      name,
      nowMs,
      action: "device_pair_by_offer",
      deviceId: lanBinding.lanBound ? deviceId : null,
    });
  }

  function pairDevice({ code, publicKeyPem, displayedFingerprint, platform, name }) {
    if (!/^\d{8}$/.test(String(code))) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_PAIRING_CODE };
    }
    const nowMs = currentMs();
    const fingerprint = computePublicKeyFingerprint(publicKeyPem);
    if (fingerprint !== String(displayedFingerprint)) {
      audit({
        actor: null,
        action: "device_pair",
        result: "rejected",
        reason: "fingerprint mismatch",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.FINGERPRINT_MISMATCH };
    }
    const candidateHash = hashPairingCode({
      securityPepper: effectiveSecurityPepper,
      realmId,
      code,
    });
    const matched = statements.listPairingCodesByAge.all().find((row) => (
      constantTimeEqual(row.code_hash, candidateHash)
    ));
    if (!matched) {
      audit({ action: "device_pair", result: "rejected", reason: "pairing code not found" });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_PAIRING_CODE };
    }
    if (matched.lan_session_id) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.LAN_PAIRING_BINDING_INVALID };
    }
    if (matched.used_at_ms !== null) {
      audit({
        actor: matched.issued_by_actor,
        action: "device_pair",
        result: "rejected",
        reason: "pairing code already used",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_USED };
    }
    if (matched.cancelled_at_ms !== null) {
      audit({
        actor: matched.issued_by_actor,
        action: "device_pair",
        result: "rejected",
        reason: "pairing code cancelled",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_CANCELLED };
    }
    if (Number(matched.expires_at_ms) <= nowMs) {
      audit({
        actor: matched.issued_by_actor,
        action: "device_pair",
        result: "rejected",
        reason: "pairing code expired",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_EXPIRED };
    }
    return insertPairedDeviceFromOffer({
      row: matched,
      publicKeyPem,
      fingerprint,
      platform,
      name,
      nowMs,
      action: "device_pair",
    });
  }

  function authorityInstanceId() {
    return String(statements.getSecurityMeta.get("authority_instance_id")?.value ?? "");
  }

  function publicRecoveryRegistration(row) {
    if (!row) return null;
    return {
      recoveryRegistrationId: row.recovery_registration_id,
      authorityInstanceId: row.authority_instance_id,
      recoveredAt: toIso(Number(row.recovered_at_ms)),
      previousHubSpkiSha256: row.previous_hub_spki_sha256,
    };
  }

  function getDeviceRecoveryState(deviceId) {
    return publicRecoveryRegistration(statements.getRecoveryRegistration.get(String(deviceId ?? "").trim()));
  }

  function isRecoveryRegisteredDevice(deviceId) {
    const device = statements.getDevice.get(String(deviceId ?? "").trim());
    return Boolean(device && device.realm_id === realmId && device.status === "active"
      && statements.getRecoveryRegistration.get(device.device_id));
  }

  function recoverDeviceByOffer({
    codeId,
    code,
    deviceId,
    publicKeyPem,
    platform,
    name,
    proof,
    proofSignature,
    lanApproval = null,
  } = {}) {
    const nowMs = currentMs();
    const row = statements.getPairingCode.get(String(codeId ?? ""));
    const normalizedDeviceId = String(deviceId ?? "").trim();
    const payload = proof?.payload;
    const signature = String(proofSignature ?? proof?.signature ?? "").replace(/^p256-sha256:/, "");
    const proofExpiresAtMs = parseStrictUtcIsoInstantMs(payload?.expiresAt);
    if (!row || !/^\d{8}$/.test(String(code))
      || !/^dev_[A-Za-z0-9_-]{8,128}$/.test(normalizedDeviceId)
      || !payload || typeof payload !== "object" || Array.isArray(payload)
      || Object.keys(payload).sort().join(",") !== [
        "codeId", "deviceId", "expiresAt", "hubSpkiSha256", "nonce",
        "previousHubSpkiSha256", "publicKeyFingerprint", "realmId", "storeId", "type", "version",
      ].sort().join(",")
      || payload.version !== 1
      || payload.type !== "body-conditioner.device-recovery-registration"
      || payload.codeId !== String(codeId)
      || payload.deviceId !== normalizedDeviceId
      || payload.realmId !== realmId
      || !Number.isFinite(proofExpiresAtMs)
      || proofExpiresAtMs !== Number(row.expires_at_ms)
      || !/^sha256:[A-Za-z0-9_-]{43}$/.test(String(payload.hubSpkiSha256 ?? ""))
      || !/^sha256:[A-Za-z0-9_-]{43}$/.test(String(payload.previousHubSpkiSha256 ?? ""))
      || !/^[A-Za-z0-9._~-]{8,160}$/.test(String(payload.nonce ?? ""))
      || !signature) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST };
    }
    const issuer = statements.getStaff.get(row.issued_by_actor);
    const storeId = normalizeStoreId(issuer?.store_id);
    const fingerprint = computePublicKeyFingerprint(publicKeyPem);
    if (payload.storeId !== storeId || payload.publicKeyFingerprint !== fingerprint) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_RECOVERY_IDENTITY_CONFLICT };
    }
    const lanBinding = validateLanPairingBinding(row, lanApproval, {
      deviceId: normalizedDeviceId,
      fingerprint,
      mode: "recover",
    });
    if (!lanBinding.ok) return lanBinding;
    let validProof = false;
    try {
      validProof = verifySignature(
        "SHA256",
        Buffer.from(canonicalJson(payload), "utf8"),
        createPublicKey(publicKeyPem),
        Buffer.from(signature, "base64url"),
      );
    } catch {
      validProof = false;
    }
    if (!validProof) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.SIGNATURE_INVALID };
    const lockedUntil = row.locked_until_ms === null ? null : Number(row.locked_until_ms);
    if (lockedUntil !== null && lockedUntil > nowMs) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_LOCKED, lockedUntil: toIso(lockedUntil) };
    }
    const candidateHash = hashPairingCode({ securityPepper: effectiveSecurityPepper, realmId, code });
    if (!constantTimeEqual(row.code_hash, candidateHash)) return recordPairingOfferFailure(row, nowMs);
    if (row.cancelled_at_ms !== null) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_CANCELLED };

    const existing = statements.getDevice.get(normalizedDeviceId);
    if (existing && (existing.realm_id !== realmId || existing.fingerprint !== fingerprint
      || normalizeStoreId(existing.store_id) !== storeId || existing.status !== "active")) {
      return { ok: false, errorCode: existing.status === "revoked"
        ? SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_REVOKED
        : SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_RECOVERY_IDENTITY_CONFLICT };
    }

    let recovery = statements.getRecoveryRegistration.get(normalizedDeviceId);
    if (row.used_at_ms !== null) {
      if (row.used_by_device === normalizedDeviceId && existing && recovery
        && recovery.authority_instance_id === authorityInstanceId()) {
        return {
          ok: true,
          deviceId: normalizedDeviceId,
          realmId,
          storeId,
          fingerprint,
          status: "active",
          recovered: true,
          idempotentReplay: true,
          authorityInstanceId: authorityInstanceId(),
          recoveryRegistration: publicRecoveryRegistration(recovery),
          safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
        };
      }
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_USED };
    }
    if (Number(row.expires_at_ms) <= nowMs) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_EXPIRED };
    // A server commit may succeed before the Android response/profile commit does.
    // A fresh manager offer may resume only the exact active identity and the exact
    // recovery boundary already committed by this authority. It consumes the new
    // one-time offer but never creates a second registration.
    const resumableRecovery = Boolean(existing && recovery
      && existing.realm_id === realmId
      && existing.fingerprint === fingerprint
      && normalizeStoreId(existing.store_id) === storeId
      && existing.status === "active"
      && recovery.authority_instance_id === authorityInstanceId());
    if (resumableRecovery) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const used = statements.markPairingCodeUsed.run(nowMs, normalizedDeviceId, row.code_id);
        if (Number(used.changes) !== 1) {
          throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_USED, "이미 사용된 페어링 코드입니다.");
        }
        statements.resetPairingFailures.run(row.code_id);
        db.exec("COMMIT");
      } catch (error) {
        try { db.exec("ROLLBACK"); } catch {}
        throw error;
      }
      audit({
        actor: row.issued_by_actor,
        device: normalizedDeviceId,
        action: "device_recovery_resume",
        result: "ok",
        reason: "manager reauthorized exact committed recovery identity",
      });
      return {
        ok: true,
        deviceId: normalizedDeviceId,
        realmId,
        storeId,
        fingerprint,
        status: "active",
        recovered: true,
        idempotentResume: true,
        authorityInstanceId: authorityInstanceId(),
        recoveryRegistration: publicRecoveryRegistration(recovery),
        safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
      };
    }
    // Other known identities remain outside recovery: a different key, store,
    // revoked device, or an ordinary existing registration must not be adopted.
    if (existing || recovery) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_RECOVERY_IDENTITY_CONFLICT };
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      const used = statements.markPairingCodeUsed.run(nowMs, normalizedDeviceId, row.code_id);
      if (Number(used.changes) !== 1) {
        throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.PAIRING_CODE_USED, "이미 사용된 페어링 코드입니다.");
      }
      statements.insertDevice.run(
        normalizedDeviceId,
        realmId,
        publicKeyPem,
        fingerprint,
        normalizePlatform(platform),
        String(name ?? "").trim() || "복구된 Android 장치",
        storeId,
        nowMs,
      );
      const recoveryRegistrationId = `recovery_${randomUUID()}`;
      statements.insertRecoveryRegistration.run(
        normalizedDeviceId,
        recoveryRegistrationId,
        authorityInstanceId(),
        payload.previousHubSpkiSha256,
        nowMs,
        row.issued_by_actor,
      );
      recovery = statements.getRecoveryRegistration.get(normalizedDeviceId);
      statements.resetPairingFailures.run(row.code_id);
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
    audit({
      actor: row.issued_by_actor,
      device: normalizedDeviceId,
      action: "device_recovery_register",
      result: "ok",
      reason: "manager authorized key-possession recovery",
    });
    return {
      ok: true,
      deviceId: normalizedDeviceId,
      realmId,
      storeId,
      fingerprint,
      status: "active",
      recovered: true,
      authorityInstanceId: authorityInstanceId(),
      recoveryRegistration: publicRecoveryRegistration(recovery),
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  function registerTrustedDesktopDevice({
    deviceId = `pc_${randomUUID()}`,
    publicKeyPem,
    name = "BodyConditioner PC Hub",
    storeId = "STORE-DEFAULT",
  } = {}) {
    const normalizedDeviceId = String(deviceId ?? "").trim();
    const normalizedName = String(name ?? "").trim() || "BodyConditioner PC Hub";
    if (!normalizedDeviceId || !publicKeyPem) {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
        "PC 장치 ID와 공개키가 필요합니다.",
      );
    }
    const fingerprint = computePublicKeyFingerprint(publicKeyPem);
    const normalizedStoreId = normalizeStoreId(storeId);
    const existing = statements.getDevice.get(normalizedDeviceId);
    if (existing) {
      if (existing.realm_id !== realmId || existing.fingerprint !== fingerprint || existing.store_id !== normalizedStoreId) {
        throw new SyntheticSecurityError(
          SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH,
          "PC 장치 신원이 보안 저장소와 일치하지 않습니다.",
        );
      }
      if (existing.status !== "active") {
        return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_REVOKED };
      }
      return {
        ok: true,
        deviceId: existing.device_id,
        realmId,
        fingerprint: existing.fingerprint,
        status: existing.status,
        safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
      };
    }
    statements.insertDevice.run(
      normalizedDeviceId,
      realmId,
      publicKeyPem,
      fingerprint,
      normalizePlatform("pc"),
      normalizedName,
      normalizedStoreId,
      currentMs(),
    );
    audit({
      actor: null,
      device: normalizedDeviceId,
      action: "desktop_device_register",
      result: "ok",
      reason: "trusted local desktop bridge identity",
    });
    return {
      ok: true,
      deviceId: normalizedDeviceId,
      realmId,
      fingerprint,
      status: "active",
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  function revokeDevice({ sessionId, token, deviceId, reason = "revoked" }) {
    const row = statements.getDevice.get(String(deviceId));
    if (!row) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_NOT_FOUND };
    const verified = verifySession({
      sessionId,
      token,
      requiredPurpose: "device_admin",
      requireManager: true,
      consume: true,
    });
    if (!verified.ok) return verified;
    const nowMs = currentMs();
    statements.revokeDevice.run(nowMs, String(reason), row.device_id);
    statements.cancelRemoteSyncRequestsForDevice.run(nowMs, row.device_id);
    audit({
      actor: verified.staffId,
      device: row.device_id,
      action: "device_revoke",
      result: "ok",
      reason: "device revoked",
    });
    return { ok: true, deviceId: row.device_id, revokedAt: toIso(nowMs) };
  }

  function getDeviceSecurityState(deviceId) {
    const row = statements.getDevice.get(String(deviceId ?? "").trim());
    if (!row || row.realm_id !== realmId) return null;
    return {
      deviceId: row.device_id,
      storeId: normalizeStoreId(row.store_id),
      status: row.status,
      revoked: row.status === "revoked",
      revokedAt: row.revoked_at_ms === null ? null : toIso(Number(row.revoked_at_ms)),
      authorityInstanceId: authorityInstanceId(),
      recoveryRegistration: getDeviceRecoveryState(row.device_id),
    };
  }

  // Internal authorization binding, not a public roster/status DTO. A snapshot
  // published before revoke/re-enrolment/key or authority recovery is not a
  // current device attestation, even if its customer/account bytes are equal.
  function getDeviceAuthorizationBinding(deviceId) {
    const row = statements.getDevice.get(String(deviceId ?? "").trim());
    if (!row || row.realm_id !== realmId) return null;
    return { deviceId: row.device_id, realmId, storeId: normalizeStoreId(row.store_id), platform: row.platform,
      status: row.status, grantEpoch: Number(row.grant_epoch), publicKeyFingerprint: row.fingerprint,
      authorityInstanceId: authorityInstanceId() };
  }

  // Only an authenticated field login on the shop LAN records an enrolment.
  // A staff PIN reset, role change, device reset or replacement invalidates it.
  // No ticket, PIN, chart or relay credential is part of this local record.
  function localFieldEnrollment(device, member, { enroll = false } = {}) {
    if (installationKind !== 'store' || !device?.deviceId || !member?.id) return false;
    const live = getDeviceAuthorizationBinding(device.deviceId);
    const staff = statements.getStaff.get(member.id);
    if (!live || live.status !== 'active' || !['android','foldable'].includes(live.platform)
        || !live.publicKeyFingerprint || live.grantEpoch !== device.grantEpoch
        || live.authorityInstanceId !== device.authorityInstanceId || live.storeId !== device.storeId
        || staff?.employment_state !== 'active' || normalizeStoreId(staff.store_id) !== live.storeId
        || staff.role !== member.role || staff.staff_auth_version !== member.authVersion) return false;
    const key = 'local-field-v1:' + JSON.stringify([live.realmId,live.storeId,live.deviceId,member.id]);
    const value = JSON.stringify([live.authorityInstanceId,live.grantEpoch,live.publicKeyFingerprint,member.role,member.authVersion]);
    if (statements.getSecurityMeta.get(key)?.value === value) return true;
    if (!enroll) return false;
    db.prepare('INSERT INTO security_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,value);
    return statements.getSecurityMeta.get(key)?.value === value;
  }

  // Before accepting the first assigned-only LAN connection, remember which
  // registrations could already have an ordinary workspace copy. New devices
  // must not learn unrelated customer IDs through restriction/erasure receipts.
  // Keep this snapshot across restarts. Never infer prior custody from a client.
  function legacyWorkspaceRecipients() {
    const key = "local-assigned-prior-devices-v1";
    const get = db.prepare("SELECT value FROM security_meta WHERE key=?");
    const identity = d => JSON.stringify([d.realmId, d.storeId, d.deviceId, d.publicKeyFingerprint]);
    if (!get.get(key)) {
      const existing = db.prepare("SELECT device_id FROM devices WHERE realm_id=? AND platform IN ('android','foldable') AND status='active'")
        .all(realmId).map(row => identity(getDeviceAuthorizationBinding(row.device_id)));
      db.prepare("INSERT OR IGNORE INTO security_meta (key, value) VALUES (?, ?)").run(key, JSON.stringify(existing));
    }
    const previous = JSON.parse(get.get(key).value);
    if (!Array.isArray(previous) || !previous.every(value => typeof value === 'string')) {
      throw new Error("LOCAL_DEVICE_SCOPE_UNAVAILABLE");
    }
    const retained = new Set(previous);
    return binding => !!binding && retained.has(identity(binding));
  }

  // Internal request roster: revoked registrations remain evidence that a copy
  // may exist. This is deliberately broader than the active sync-target UI.
  function listCustomerRequestKnownDevices(storeId) {
    return statements.listCustomerRequestKnownDevices.all(realmId, normalizeStoreId(storeId))
      .map(row => ({ name: row.name, binding: getDeviceAuthorizationBinding(row.device_id) }));
  }

  function storeLeaseDeviceKind(device, trustedDesktopDeviceId = null) {
    if (trustedDesktopDeviceId && device?.device_id === trustedDesktopDeviceId && ["pc", "windows"].includes(device?.platform)) return "pc";
    if (device?.device_id) return "smart";
    return null;
  }

  function storeDeviceLeaseScope(localStoreId, proof) {
    const p = validateStoreWorkEntitlementProof(proof).payload, policy = p.devicePolicy ?? null;
    if (p.source.realmId !== realmId || p.source.localStoreId !== localStoreId) {
      throw new SyntheticSecurityError("HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED", "현재 매장과 이용권의 매장 정보가 맞지 않습니다.");
    }
    return { p, policy, scopeKey: JSON.stringify([localStoreId, p.organizationId, p.storeId, p.destinationId,
      policy?.periodKind ?? "legacy", policy?.periodId ?? null, policy?.capturedAt ?? null, policy?.settingsRevision ?? null]) };
  }

  function storeDeviceLeaseDenialKey(scopeKey, kind, deviceId) {
    return JSON.stringify([scopeKey, kind, deviceId]);
  }

  function storeDeviceLimit(policy, deviceKind) {
    if (!policy) return { enforced: false, state: "legacy_proof", limit: null };
    if (policy.state !== "configured") return { enforced: false, state: policy.state, limit: null };
    const value = policy.limit?.[deviceKind] ?? null;
    if (value === null) return { enforced: false, state: "unset", limit: null };
    return { enforced: true, state: "configured", limit: value };
  }

  function storeDeviceLeaseGrantOrder(authGrantId, deviceId) {
    if (isMasterGrantId(authGrantId)) {
      const grant = masterActors.verifyRequest({ authGrantId, deviceId });
      return grant.ok ? { issuedAtMs: Date.parse(grant.issuedAt), rowid: 0 } : null;
    }
    const found = lookupAuthGrant(authGrantId);
    if (!found.ok) return null;
    return { issuedAtMs: Number(found.grant.issued_at_ms), rowid: Number(found.grant.rowid ?? 0) };
  }

  function canStoreDeviceLeaseGrantOwn(active, authGrantId) {
    if (!active) return true;
    if (String(active.auth_grant_id) === String(authGrantId)) return true;
    const activeOrder = storeDeviceLeaseGrantOrder(active.auth_grant_id, active.device_id);
    const nextOrder = storeDeviceLeaseGrantOrder(authGrantId, active.device_id);
    if (!nextOrder) return false;
    if (!activeOrder) return true;
    if (nextOrder.issuedAtMs !== activeOrder.issuedAtMs) return nextOrder.issuedAtMs > activeOrder.issuedAtMs;
    return nextOrder.rowid > activeOrder.rowid;
  }

  function publicStoreDeviceLease(active, normalizedDeviceId, kind, normalizedStoreId, basis) {
    return { ok: true, leaseId: active.lease_id, deviceId: normalizedDeviceId, deviceKind: kind, localStoreId: normalizedStoreId,
      state: basis.enforced ? "occupied" : basis.state, limit: basis.limit, expiresAt: toIso(Number(active.expires_at_ms)) };
  }

  function acquireStoreDeviceLease({ proof, authGrantId, deviceId, localStoreId = "STORE-DEFAULT", ttlMs = 60_000, trustedDesktopDeviceId = null, confirmed = false }) {
    const normalizedDeviceId = String(deviceId ?? "").trim(), normalizedStoreId = normalizeStoreId(localStoreId);
    const device = statements.getDevice.get(normalizedDeviceId), kind = storeLeaseDeviceKind(device, trustedDesktopDeviceId);
    if (!device || device.realm_id !== realmId || device.status !== "active" || device.store_id !== normalizedStoreId || !kind) {
      throw new SyntheticSecurityError("HQ_STORE_DEVICE_LIMIT_REQUIRED", "현재 기기의 동시사용 자리를 확인할 수 없습니다.");
    }
    const verified = verifyAuthGrant({ authGrantId, deviceId: normalizedDeviceId, storeId: normalizedStoreId, requiredRoles: ["director", "therapist"] });
    if (!verified.ok) throw new SyntheticSecurityError("HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "현재 직원 권한으로 매장 이용권을 확인할 수 없습니다.");
    const scoped = storeDeviceLeaseScope(normalizedStoreId, proof), { p, policy } = scoped;
    const masterOverride = storeMasterOverrideMatches(proof, verified, { at: currentMs() });
    if (p.masterOverride && !masterOverride) throw new SyntheticSecurityError("HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "현재 마스터 로그인에 발급된 이용권을 확인해주세요.");
    const scopeKey = masterOverride ? JSON.stringify([scoped.scopeKey, "master", p.masterOverride.masterSessionId]) : scoped.scopeKey;
    const basis = masterOverride ? { enforced: false, state: "master_session", limit: null } : storeDeviceLimit(policy, kind);
    const nowMs = currentMs(), leaseTtl = Number.isSafeInteger(ttlMs) && ttlMs >= 10_000 && ttlMs <= 5 * 60_000 ? ttlMs : 60_000;
    const denialKey = storeDeviceLeaseDenialKey(scopeKey, kind, normalizedDeviceId);
    db.exec("BEGIN IMMEDIATE");
    try {
      statements.expireStoreDeviceLeases.run(nowMs, nowMs);
      const active = statements.activeStoreDeviceLeaseForDevice.get(scopeKey, kind, normalizedDeviceId, nowMs);
      if (basis.enforced && (basis.limit === 0 || !active && basis.limit <= Number(statements.activeStoreDeviceLeaseCount.get(scopeKey, kind, nowMs).count))) {
        const policyJson = JSON.stringify({ state: basis.state, policy: policy ?? null, deviceKind: kind, limit: basis.limit });
        statements.saveStoreDeviceLeaseDenial.run(denialKey, scopeKey, normalizedStoreId, normalizedDeviceId, kind, "HQ_STORE_DEVICE_LIMIT_EXCEEDED", nowMs, policyJson);
        db.exec("COMMIT");
        throw new SyntheticSecurityError("HQ_STORE_DEVICE_LIMIT_EXCEEDED", "현재 설정된 동시사용 자리 수를 초과했습니다.");
      }
      if (active && !canStoreDeviceLeaseGrantOwn(active, authGrantId)) {
        db.exec("COMMIT");
        return publicStoreDeviceLease(active, normalizedDeviceId, kind, normalizedStoreId, basis);
      }
      const leaseId = active?.lease_id ?? `store_device_lease_${randomUUID()}`;
      const policyJson = JSON.stringify({ state: basis.state, policy: policy ?? null, deviceKind: kind, limit: basis.limit });
      if (active) statements.renewStoreDeviceLease.run(verified.staffId, authGrantId, p.sequence, policyJson, nowMs, nowMs + leaseTtl, leaseId, scopeKey, kind, normalizedDeviceId);
      else {
        // The unique device row survives expiry/logout. Reacquire that retired
        // row with a fresh lease id; late releases cannot end the new lease.
        // The transaction's count check above still applies to every new seat.
        const inserted = statements.insertStoreDeviceLease.run(leaseId, scopeKey, normalizedStoreId, p.organizationId, p.storeId, p.destinationId,
          policy?.periodKind ?? null, normalizedDeviceId, kind, verified.staffId, authGrantId, p.sequence, policyJson, nowMs, nowMs, nowMs + leaseTtl);
        if (inserted.changes !== 1) throw new SyntheticSecurityError("HQ_STORE_DEVICE_LIMIT_REQUIRED", "현재 기기의 동시사용 자리를 다시 확인해주세요.");
      }
      statements.clearStoreDeviceLeaseDenial.run(denialKey);
      db.exec("COMMIT");
      return { ok: true, leaseId, deviceId: normalizedDeviceId, deviceKind: kind, localStoreId: normalizedStoreId,
        state: basis.enforced ? "occupied" : basis.state, limit: basis.limit, expiresAt: toIso(nowMs + leaseTtl) };
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  function renewStoreDeviceLease(input) {
    return acquireStoreDeviceLease(input);
  }

  function devicePolicyView(policy, proof, checkedAt) {
    if (!proof) return { status: "unavailable", checkedAt, evidenceState: "unavailable", periodKind: null, periodId: null, periodState: null, periodStartsAt: null, periodEndsAt: null, graceUntil: null, planId: null, settingsRevision: null, capturedAt: null, proofIssuedAt: null, limit: null, errorCode: "HQ_STORE_DEVICE_USAGE_UNAVAILABLE" };
    const payload = validateStoreWorkEntitlementProof(proof).payload, proofIssuedAt = payload.issuedAt;
    if (!policy) return { status: "legacy_proof", checkedAt, evidenceState: storeWorkEntitlementEvidenceState(proof, Date.parse(checkedAt)),
      periodKind: "legacy", periodId: null, periodState: null, periodStartsAt: null, periodEndsAt: null, graceUntil: null, planId: null, settingsRevision: null, capturedAt: null, proofIssuedAt, limit: null, errorCode: null };
    const periodState = policy.periodKind === "paid" ? payload.decision?.paid?.state ?? "paid" : null;
    const periodStartsAt = policy.periodKind === "paid" ? payload.decision?.paid?.startsAt ?? null : null;
    const periodEndsAt = policy.periodKind === "paid" ? payload.decision?.paid?.endsAt ?? null : null;
    const graceUntil = periodState === "grace" ? payload.decision?.paid?.graceUntil ?? null : null;
    const planId = policy.limit?.planId ?? (policy.periodKind === "paid" ? payload.decision?.planId ?? null : policy.periodKind === "free" ? "free" : policy.periodKind === "trial" ? "trial30" : null);
    return { status: policy.state, checkedAt, evidenceState: storeWorkEntitlementEvidenceState(proof, Date.parse(checkedAt)),
      periodKind: policy.periodKind ?? null, periodId: policy.periodId ?? null, periodState, periodStartsAt, periodEndsAt, graceUntil, planId, settingsRevision: policy.settingsRevision ?? null, capturedAt: policy.capturedAt ?? null, proofIssuedAt, limit: policy.limit ?? null, errorCode: null };
  }

  function readStoreDeviceUsageStatus({ authGrantId, requesterDeviceId, localStoreId = "STORE-DEFAULT", trustedDesktopDeviceId = null }) {
    const normalizedDeviceId = String(requesterDeviceId ?? "").trim(), normalizedStoreId = normalizeStoreId(localStoreId);
    const verified = verifyAuthGrant({ authGrantId, deviceId: normalizedDeviceId, storeId: normalizedStoreId, requiredRoles: ["director"] });
    if (!verified.ok) throw new SyntheticSecurityError("HQ_STORE_TRIAL_DIRECTOR_REQUIRED", "현재 매장관리자로 확인해주세요.");
    const device = statements.getDevice.get(normalizedDeviceId);
    if (!device || device.realm_id !== realmId || device.status !== "active" || device.store_id !== normalizedStoreId) {
      throw new SyntheticSecurityError("HQ_STORE_DEVICE_LIMIT_REQUIRED", "현재 기기의 동시사용 자리를 확인할 수 없습니다.");
    }
    const checkedAt = toIso(currentMs());
    let proof = null;
    try { proof = directoryAuthority.readCurrentStoreWorkEntitlementProofForRequester({ authGrantId, requesterDeviceId: normalizedDeviceId, localStoreId: normalizedStoreId }); }
    catch (error) {
      return { policy: { status: "unavailable", checkedAt, evidenceState: "unavailable", periodKind: null, periodId: null, periodState: null, periodStartsAt: null, periodEndsAt: null, graceUntil: null, planId: null, settingsRevision: null, capturedAt: null, proofIssuedAt: null, limit: null,
        errorCode: error?.code ?? error?.message ?? "HQ_STORE_DEVICE_USAGE_UNAVAILABLE" },
        usage: { status: "unavailable", checkedAt, counts: null, errorCode: "HQ_STORE_DEVICE_USAGE_SCOPE_UNKNOWN" } };
    }
    if (!proof) return { policy: { status: "unavailable", checkedAt, evidenceState: "unavailable", periodKind: null, periodId: null, periodState: null, periodStartsAt: null, periodEndsAt: null, graceUntil: null, planId: null, settingsRevision: null, capturedAt: null, proofIssuedAt: null, limit: null,
      errorCode: "HQ_STORE_DEVICE_USAGE_UNAVAILABLE" }, usage: { status: "unavailable", checkedAt, counts: null, errorCode: "HQ_STORE_DEVICE_USAGE_SCOPE_UNKNOWN" } };
    try {
      const { policy, scopeKey } = storeDeviceLeaseScope(normalizedStoreId, proof);
      const nowMs = Date.parse(checkedAt);
      return { policy: devicePolicyView(policy, proof, checkedAt), usage: { status: "current", checkedAt, counts: {
        pc: Number(statements.activeStoreDeviceLeaseCount.get(scopeKey, "pc", nowMs).count),
        smart: Number(statements.activeStoreDeviceLeaseCount.get(scopeKey, "smart", nowMs).count),
      }, errorCode: null } };
    } catch (error) {
      return { policy: { status: "scope_unknown", checkedAt, evidenceState: "unavailable", periodKind: null, periodId: null, periodState: null, periodStartsAt: null, periodEndsAt: null, graceUntil: null, planId: null, settingsRevision: null, capturedAt: null, proofIssuedAt: null, limit: null,
        errorCode: error?.code ?? error?.message ?? "HQ_STORE_DEVICE_USAGE_SCOPE_UNKNOWN" },
        usage: { status: "unavailable", checkedAt, counts: null, errorCode: "HQ_STORE_DEVICE_USAGE_SCOPE_UNKNOWN" } };
    }
  }

  function releaseStoreDeviceLease({ leaseId = null, authGrantId, deviceId, localStoreId = "STORE-DEFAULT", reason = "release" }) {
    const normalizedDeviceId = String(deviceId ?? "").trim(), normalizedStoreId = normalizeStoreId(localStoreId);
    const nowMs = currentMs(), normalizedReason = String(reason ?? "release").slice(0, 64);
    if (leaseId) statements.releaseStoreDeviceLease.run(nowMs, normalizedReason, String(leaseId), normalizedDeviceId, normalizedStoreId, String(authGrantId ?? ""));
    else statements.releaseStoreDeviceLeasesForAuthGrant.run(nowMs, normalizedReason, normalizedDeviceId, normalizedStoreId, String(authGrantId ?? ""));
    return { ok: true, releasedAt: toIso(nowMs) };
  }

  function publicRemoteSyncRequest(row) {
    if (!row) return null;
    return {
      requestId: row.request_id,
      deviceId: row.target_device_id,
      state: row.state,
      acceptedAt: toIso(Number(row.accepted_at_ms)),
      receivedAt: row.received_at_ms === null ? null : toIso(Number(row.received_at_ms)),
      pcAcknowledgedAt: row.pc_acknowledged_at_ms === null ? null : toIso(Number(row.pc_acknowledged_at_ms)),
      acknowledgedCount: Number(row.acknowledged_count),
      rejectedCount: Number(row.rejected_count),
      receivedCount: Number(row.received_count),
      pendingCount: Number(row.pending_count),
      failedCount: Number(row.failed_count),
    };
  }

  function assertRemoteSyncManager(actorStaffId, storeId) {
    const normalizedStoreId = normalizeStoreId(storeId);
    const actor = statements.getStaff.get(String(actorStaffId ?? "").trim());
    if (!actor || actor.employment_state !== "active" || !MANAGER_ROLES.has(actor.role)
        || normalizeStoreId(actor.store_id) !== normalizedStoreId) {
      throw new SyntheticSecurityError(
        SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED,
        "등록 기기 동기화 요청은 같은 매장의 실장·원장 또는 본사 관리자만 보낼 수 있습니다.",
      );
    }
    return actor;
  }

  function activeRemoteSyncDevice(deviceId, storeId) {
    const row = statements.getDevice.get(String(deviceId ?? "").trim());
    if (!row) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_NOT_FOUND, "등록 기기를 찾을 수 없습니다.");
    }
    if (row.realm_id !== realmId || row.status !== "active"
        || normalizeStoreId(row.store_id) !== normalizeStoreId(storeId)
        || !["android", "foldable"].includes(row.platform)) {
      throw new SyntheticSecurityError(
        row.status === "revoked" ? SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_REVOKED : SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH,
        "같은 매장의 활성 Android/Fold 기기만 동기화를 요청할 수 있습니다.",
      );
    }
    return row;
  }

  function listRemoteSyncRequestDevices({ actorStaffId, storeId = "STORE-DEFAULT", deviceId = null } = {}) {
    const normalizedStoreId = normalizeStoreId(storeId);
    assertRemoteSyncManager(actorStaffId, normalizedStoreId);
    const requestedDeviceId = String(deviceId ?? "").trim();
    return statements.listActiveSyncDevicesForStore.all(realmId, normalizedStoreId)
      .filter((device) => !requestedDeviceId || device.device_id === requestedDeviceId)
      .map((device) => ({
        deviceId: device.device_id,
        displayName: device.name,
        platform: device.platform,
        registrationState: device.status,
        request: publicRemoteSyncRequest(statements.getLatestRemoteSyncRequest.get(realmId, device.device_id)),
      }));
  }

  function createRemoteSyncRequest({ actorStaffId, storeId = "STORE-DEFAULT", deviceId, idempotencyKey } = {}) {
    const normalizedStoreId = normalizeStoreId(storeId);
    const normalizedDeviceId = String(deviceId ?? "").trim();
    const normalizedIdempotencyKey = String(idempotencyKey ?? "").trim();
    if (!/^[A-Za-z0-9._~-]{8,128}$/.test(normalizedIdempotencyKey)) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "동기화 요청 idempotencyKey 형식이 올바르지 않습니다.");
    }
    assertRemoteSyncManager(actorStaffId, normalizedStoreId);
    activeRemoteSyncDevice(normalizedDeviceId, normalizedStoreId);

    db.exec("BEGIN IMMEDIATE");
    try {
      const actor = assertRemoteSyncManager(actorStaffId, normalizedStoreId);
      activeRemoteSyncDevice(normalizedDeviceId, normalizedStoreId);
      const repeated = statements.getRemoteSyncRequestByIdempotency.get(realmId, normalizedDeviceId, normalizedIdempotencyKey);
      if (repeated) {
        db.exec("COMMIT");
        return { ok: true, accepted: true, created: false, request: publicRemoteSyncRequest(repeated) };
      }
      const outstanding = statements.getOpenRemoteSyncRequest.get(realmId, normalizedDeviceId);
      if (outstanding) {
        statements.insertRemoteSyncRequestIdempotency.run(
          realmId,
          normalizedDeviceId,
          normalizedIdempotencyKey,
          outstanding.request_id,
          currentMs(),
        );
        db.exec("COMMIT");
        return { ok: true, accepted: true, created: false, request: publicRemoteSyncRequest(outstanding) };
      }
      const requestId = `SYNCREQ-${randomUUID()}`;
      const acceptedAtMs = currentMs();
      statements.insertRemoteSyncRequest.run(
        requestId,
        normalizedIdempotencyKey,
        realmId,
        normalizedStoreId,
        normalizedDeviceId,
        actor.staff_id,
        acceptedAtMs,
      );
      statements.insertRemoteSyncRequestIdempotency.run(
        realmId,
        normalizedDeviceId,
        normalizedIdempotencyKey,
        requestId,
        acceptedAtMs,
      );
      audit({
        actor: actor.staff_id,
        device: normalizedDeviceId,
        action: "device_sync_request",
        result: "ok",
        reason: `request:${requestId}`,
      });
      db.exec("COMMIT");
      return {
        ok: true,
        accepted: true,
        created: true,
        request: publicRemoteSyncRequest(statements.getRemoteSyncRequest.get(requestId)),
      };
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  function getPendingRemoteSyncRequests({ deviceId, storeId = "STORE-DEFAULT" } = {}) {
    const normalizedDeviceId = String(deviceId ?? "").trim();
    const device = statements.getDevice.get(normalizedDeviceId);
    if (!device) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_NOT_FOUND, "등록 기기를 찾을 수 없습니다.");
    }
    if (device.realm_id !== realmId || device.status !== "active"
        || normalizeStoreId(device.store_id) !== normalizeStoreId(storeId)) {
      throw new SyntheticSecurityError(
        device.status === "revoked" ? SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_REVOKED : SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH,
        "동기화 요청 조회 기기 경계가 올바르지 않습니다.",
      );
    }
    if (!["android", "foldable"].includes(device.platform)) return [];
    const request = statements.getOpenRemoteSyncRequest.get(realmId, device.device_id);
    return request ? [{ requestId: request.request_id, requestedAt: toIso(Number(request.accepted_at_ms)) }] : [];
  }

  function verifyRemoteSyncRequest({ requestId, deviceId, storeId = "STORE-DEFAULT" } = {}) {
    const device = activeRemoteSyncDevice(deviceId, storeId);
    const row = statements.getRemoteSyncRequest.get(String(requestId ?? "").trim());
    if (!row || row.realm_id !== realmId || row.target_device_id !== device.device_id
        || row.store_id !== normalizeStoreId(storeId) || row.state === "cancelled") {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "대상 기기의 동기화 요청을 찾을 수 없습니다.");
    }
    return publicRemoteSyncRequest(row);
  }

  function recordRemoteSyncRequestOffer({ requestId, deviceId, storeId = "STORE-DEFAULT", highWatermarkServerSeq = 0 } = {}) {
    activeRemoteSyncDevice(deviceId, storeId);
    const watermark = Math.max(0, Number(highWatermarkServerSeq) || 0);
    const changed = statements.offerRemoteSyncRequest.run(watermark, String(requestId ?? ""), String(deviceId ?? ""), normalizeStoreId(storeId));
    if (Number(changed.changes) !== 1) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "대상 기기의 동기화 요청을 찾을 수 없습니다.");
    }
  }

  function recordRemoteSyncRequestPush({
    requestId,
    deviceId,
    storeId = "STORE-DEFAULT",
    acknowledgements = [],
    zeroOutbox = false,
  } = {}) {
    activeRemoteSyncDevice(deviceId, storeId);
    if (!Array.isArray(acknowledgements)) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "동기화 ACK 배열이 올바르지 않습니다.");
    }
    const acknowledgedCount = acknowledgements.filter((ack) => ["applied", "duplicate"].includes(ack?.status)).length;
    const rejectedCount = acknowledgements.length - acknowledgedCount;
    const nowMs = currentMs();
    const changed = statements.recordRemoteSyncPush.run(
      nowMs,
      nowMs,
      zeroOutbox === true ? 1 : 0,
      nowMs,
      zeroOutbox === true ? 1 : 0,
      acknowledgedCount,
      rejectedCount,
      rejectedCount,
      String(requestId ?? ""),
      String(deviceId ?? ""),
      normalizeStoreId(storeId),
    );
    if (Number(changed.changes) !== 1) {
      const existing = statements.getRemoteSyncRequest.get(String(requestId ?? ""));
      if (existing?.state === "pc_acknowledged" && existing.target_device_id === String(deviceId ?? "")) {
        return publicRemoteSyncRequest(existing);
      }
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "대상 기기의 동기화 요청을 찾을 수 없습니다.");
    }
    return publicRemoteSyncRequest(statements.getRemoteSyncRequest.get(String(requestId)));
  }

  function reportRemoteSyncRequestProgress({ deviceId, storeId = "STORE-DEFAULT", progress } = {}) {
    activeRemoteSyncDevice(deviceId, storeId);
    if (!progress || typeof progress !== "object" || Array.isArray(progress)) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "동기화 요청 진행 정보가 올바르지 않습니다.");
    }
    const requestId = String(progress.requestId ?? "").trim();
    const phase = String(progress.phase ?? "").trim();
    const applyStatus = String(progress.applyStatus ?? "").trim();
    const counts = [progress.pendingCount, progress.failedCount, progress.receivedCount]
      .map((value) => Number(value));
    const appliedThroughServerSeq = Number(progress.appliedThroughServerSeq);
    if (!requestId || !["received", "completed"].includes(phase)
        || !["success", "failed"].includes(applyStatus)
        || counts.some((value) => !Number.isSafeInteger(value) || value < 0 || value > 1_000_000)
        || !Number.isSafeInteger(appliedThroughServerSeq) || appliedThroughServerSeq < 0) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "동기화 요청 진행 정보의 필드가 올바르지 않습니다.");
    }
    const existing = statements.getRemoteSyncRequest.get(requestId);
    if (!existing || existing.target_device_id !== String(deviceId ?? "")
        || existing.store_id !== normalizeStoreId(storeId) || existing.realm_id !== realmId) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "대상 기기의 동기화 요청을 찾을 수 없습니다.");
    }
    if (existing.state === "pc_acknowledged" || existing.state === "cancelled") {
      return { request: publicRemoteSyncRequest(existing), completionAccepted: existing.state === "pc_acknowledged" };
    }
    const [pendingCount, failedCount, receivedCount] = counts;
    const nowMs = currentMs();
    statements.recordRemoteSyncProgress.run(
      nowMs,
      receivedCount,
      pendingCount,
      failedCount,
      appliedThroughServerSeq,
      pendingCount,
      failedCount,
      applyStatus,
      requestId,
      String(deviceId),
      normalizeStoreId(storeId),
    );
    let updated = statements.getRemoteSyncRequest.get(requestId);
    const completionReady = phase === "completed"
      && updated.last_push_at_ms !== null
      && Number(updated.last_push_offered_high_watermark) >= Number(updated.last_offered_high_watermark)
      && updated.zero_outbox_at_ms !== null
      && Number(updated.zero_outbox_offered_high_watermark) >= Number(updated.last_offered_high_watermark)
      && Number(updated.rejected_count) === 0
      && pendingCount === 0
      && failedCount === 0
      && applyStatus === "success"
      && appliedThroughServerSeq >= Number(updated.last_offered_high_watermark);
    if (completionReady) {
      statements.completeRemoteSyncRequest.run(nowMs, requestId, String(deviceId), normalizeStoreId(storeId));
      audit({
        actor: null,
        device: String(deviceId),
        action: "device_sync_request_complete",
        result: "ok",
        reason: `request:${requestId}`,
      });
      updated = statements.getRemoteSyncRequest.get(requestId);
    } else if (phase === "completed") {
      statements.markRemoteSyncRequestNeedsAttention.run(
        requestId,
        String(deviceId),
        normalizeStoreId(storeId),
      );
      updated = statements.getRemoteSyncRequest.get(requestId);
    }
    return { request: publicRemoteSyncRequest(updated), completionAccepted: completionReady };
  }

  function activeStaffForGrant(grant) {
    const staff = statements.getStaff.get(String(grant?.staff_id ?? ""));
    if (!staff || staff.employment_state !== "active") {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT };
    }
    return { ok: true, staff };
  }

  function existingStaffForGrant(grant) {
    const staff = statements.getStaff.get(String(grant?.staff_id ?? ""));
    if (!staff) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT };
    }
    return { ok: true, staff };
  }

  function lookupAuthGrant(authGrantId) {
    const normalizedGrantId = String(authGrantId ?? "").trim();
    if (!normalizedGrantId) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT };
    }
    const grant = statements.getAuthGrant.get(hashAuthGrant({
      securityPepper: effectiveSecurityPepper,
      realmId,
      authGrantId: normalizedGrantId,
    }));
    if (!grant || grant.realm_id !== realmId || grant.revoked_at_ms !== null) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT };
    }
    return { ok: true, grant };
  }

  function validateGrantCommon({
    grant,
    expectedKind,
    deviceId,
    staffId = null,
    storeId = null,
    requiredRoles = null,
    requireActiveStaff = true,
  }) {
    if (grant.grant_kind !== expectedKind) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT };
    }
    if (String(deviceId ?? "") !== grant.device_id) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH };
    }
    if (staffId !== null && String(staffId) !== grant.staff_id) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT };
    }
    if (storeId !== null && String(storeId) !== grant.store_id) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT };
    }
    if (Array.isArray(requiredRoles) && requiredRoles.length > 0 && !requiredRoles.includes(grant.role)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED };
    }
    const staffResult = requireActiveStaff
      ? activeStaffForGrant(grant)
      : existingStaffForGrant(grant);
    if (!staffResult.ok) return staffResult;
    if (
      expectedKind === "request"
      && (
        grant.staff_auth_version === null
        || Number(staffResult.staff.staff_auth_version) !== Number(grant.staff_auth_version)
        || staffResult.staff.role !== grant.role
        || normalizeStoreId(staffResult.staff.store_id) !== grant.store_id
      )
    ) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT };
    }
    const activeDevice = activeDeviceOrError(grant.device_id);
    if (!activeDevice.ok) return activeDevice;
    if (Number(activeDevice.device.grant_epoch) !== Number(grant.grant_epoch)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_REVOKED };
    }
    return { ok: true, activeDevice, staff: staffResult.staff };
  }

  function publicGrant(grant) {
    return {
      ok: true,
      realmId,
      kind: grant.grant_kind,
      deviceId: grant.device_id,
      staffId: grant.staff_id,
      role: grant.role,
      storeId: grant.store_id,
      grantEpoch: Number(grant.grant_epoch),
      issuedAt: toIso(Number(grant.issued_at_ms)),
      expiresAt: toIso(Number(grant.expires_at_ms)),
    };
  }

  function issueAuthGrant({
    sessionId,
    token,
    deviceId,
    storeId = "STORE-DEFAULT",
    expiresInMs = null,
    kind = "request",
  }) {
    const grantKind = normalizeAuthGrantKind(kind);
    const verified = verifySession({
      sessionId,
      token,
      requiredPurpose: "staff",
      deviceId,
    });
    if (!verified.ok) return verified;
    const activeStaff = activeStaffForGrant({ staff_id: verified.staffId });
    if (!activeStaff.ok) return activeStaff;
    if (!verified.deviceId || verified.deviceId !== String(deviceId)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH };
    }
    const activeDevice = activeDeviceOrError(deviceId);
    if (!activeDevice.ok) return activeDevice;
    const nowMs = currentMs();
    const central = mobileCentralSession(sessionId);
    if (central && !mobileCentralSessionValid(central, deviceId)) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.SESSION_EXPIRED };
    const defaultDurationMs = grantKind === "attribution"
      ? effectiveSessionPolicy.maxSessionMs
      : effectiveSessionPolicy.idleSessionMs;
    const requestedMs = Number.isFinite(Number(expiresInMs)) && Number(expiresInMs) > 0
      ? Number(expiresInMs)
      : defaultDurationMs;
    const expiresAtMs = Math.min(
      verified.expiresAtMs,
      nowMs + Math.min(requestedMs, verified.purpose === "desktop_staff" ? MAX_CENTRAL_SESSION_HOURS * 3_600_000 : effectiveSessionPolicy.maxSessionMs),
    );
    const authGrantId = `grant_${base64url(randomBytes(32))}`;
    const grantHash = hashAuthGrant({
      securityPepper: effectiveSecurityPepper,
      realmId,
      authGrantId,
    });
    const normalizedStoreId = String(storeId ?? "STORE-DEFAULT").trim() || "STORE-DEFAULT";
    if (
      grantKind === "request"
      && (
        verified.staffAuthVersion === null
        || Number(activeStaff.staff.staff_auth_version) !== Number(verified.staffAuthVersion)
        || activeStaff.staff.role !== verified.role
        || normalizeStoreId(activeStaff.staff.store_id) !== normalizedStoreId
      )
    ) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT };
    }
    statements.insertAuthGrant.run(
      grantHash,
      realmId,
      grantKind,
      activeDevice.device.device_id,
      verified.staffId,
      verified.role,
      normalizedStoreId,
      Number(activeDevice.device.grant_epoch),
      grantKind === "request" ? Number(activeStaff.staff.staff_auth_version) : null,
      nowMs,
      expiresAtMs,
    );
    if (central) db.prepare("UPDATE auth_grants SET central_session_id = ? WHERE grant_hash = ?").run(sessionId, grantHash);
    audit({
      actor: verified.staffId,
      device: activeDevice.device.device_id,
      action: "auth_grant_issued",
      result: "ok",
      reason: `synthetic ${grantKind} auth grant`,
    });
    return {
      ok: true,
      authGrant: {
        authGrantId,
        realmId,
        kind: grantKind,
        deviceId: activeDevice.device.device_id,
        staffId: verified.staffId,
        role: verified.role,
        storeId: normalizedStoreId,
        grantEpoch: Number(activeDevice.device.grant_epoch),
        issuedAt: toIso(nowMs),
        expiresAt: toIso(expiresAtMs),
      },
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  function issueSyncGrantPair({
    sessionId,
    token,
    deviceId,
    storeId = "STORE-DEFAULT",
    requestExpiresInMs = null,
    attributionExpiresInMs = null,
  }) {
    const requestGrant = issueAuthGrant({
      sessionId,
      token,
      deviceId,
      storeId,
      expiresInMs: requestExpiresInMs ?? effectiveSessionPolicy.idleSessionMs,
      kind: "request",
    });
    if (!requestGrant.ok) return requestGrant;
    const attributionGrant = issueAuthGrant({
      sessionId,
      token,
      deviceId,
      storeId,
      expiresInMs: attributionExpiresInMs ?? effectiveSessionPolicy.maxSessionMs,
      kind: "attribution",
    });
    if (!attributionGrant.ok) return attributionGrant;
    return {
      ok: true,
      requestGrant: requestGrant.authGrant,
      attributionGrant: attributionGrant.authGrant,
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  function lookupOfflineAuthorEntitlement(offlineAuthorizationId) {
    const normalizedId = String(offlineAuthorizationId ?? "").trim();
    if (!/^offline_author_[A-Za-z0-9_-]{43,}$/.test(normalizedId)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    const entitlement = statements.getOfflineAuthorEntitlement.get(hashOfflineAuthorizationId({
      securityPepper: effectiveSecurityPepper,
      realmId,
      offlineAuthorizationId: normalizedId,
    }));
    if (!entitlement || entitlement.realm_id !== realmId || entitlement.revoked_at_ms !== null) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    return { ok: true, entitlement };
  }

  function validateOfflineAuthorEntitlementCommon({
    entitlement,
    deviceId,
    staffId = null,
    storeId = null,
  }) {
    if (String(deviceId ?? "") !== entitlement.device_id) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    if (staffId !== null && String(staffId) !== entitlement.staff_id) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    if (storeId !== null && normalizeStoreId(storeId) !== entitlement.store_id) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    const staff = statements.getStaff.get(entitlement.staff_id);
    if (
      !staff
      || staff.employment_state !== "active"
      || Number(staff.staff_auth_version) !== Number(entitlement.staff_auth_version)
      || staff.role !== entitlement.role
      || normalizeStoreId(staff.store_id) !== entitlement.store_id
    ) {
      return {
        ok: false,
        errorCode: SYNTHETIC_SECURITY_ERROR_CODES.AUTHOR_AUTHORIZATION_REVIEW_REQUIRED,
      };
    }
    const activeDevice = activeDeviceOrError(entitlement.device_id);
    if (!activeDevice.ok || Number(activeDevice.device.grant_epoch) !== Number(entitlement.device_grant_epoch)) {
      return {
        ok: false,
        errorCode: SYNTHETIC_SECURITY_ERROR_CODES.AUTHOR_AUTHORIZATION_REVIEW_REQUIRED,
      };
    }
    return { ok: true, staff, device: activeDevice.device };
  }

  function publicOfflineAuthorEntitlement(entitlement) {
    return {
      ok: true,
      kind: "offline-author",
      realmId,
      deviceId: entitlement.device_id,
      staffId: entitlement.staff_id,
      role: entitlement.role,
      storeId: entitlement.store_id,
      authVersion: Number(entitlement.staff_auth_version),
      deviceGrantEpoch: Number(entitlement.device_grant_epoch),
      issuedAt: toIso(Number(entitlement.issued_at_ms)),
    };
  }

  function issueOfflineAuthorEntitlement({
    sessionId,
    token,
    deviceId,
    storeId = "STORE-DEFAULT",
  }) {
    const verified = verifySession({
      sessionId,
      token,
      requiredPurpose: "staff",
      deviceId,
    });
    if (!verified.ok) return verified;
    if (!verified.deviceId || verified.deviceId !== String(deviceId)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH };
    }
    const activeDevice = activeDeviceOrError(deviceId);
    if (!activeDevice.ok) return activeDevice;
    const staff = statements.getStaff.get(verified.staffId);
    const normalizedStoreId = normalizeStoreId(storeId);
    if (
      !staff
      || staff.employment_state !== "active"
      || staff.role !== verified.role
      || verified.staffAuthVersion === null
      || Number(staff.staff_auth_version) !== Number(verified.staffAuthVersion)
      || normalizeStoreId(staff.store_id) !== normalizedStoreId
    ) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    const nowMs = currentMs();
    const offlineAuthorizationId = `offline_author_${base64url(randomBytes(32))}`;
    const resumeSecret = base64url(randomBytes(32));
    const central = mobileCentralSession(sessionId);
    if (central && !mobileCentralSessionValid(central, deviceId)) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.SESSION_EXPIRED };
    statements.insertOfflineAuthorEntitlement.run(
      hashOfflineAuthorizationId({
        securityPepper: effectiveSecurityPepper,
        realmId,
        offlineAuthorizationId,
      }),
      hashOfflineResumeSecret({
        securityPepper: effectiveSecurityPepper,
        realmId,
        resumeSecret,
      }),
      realmId,
      activeDevice.device.device_id,
      staff.staff_id,
      staff.role,
      normalizedStoreId,
      Number(staff.staff_auth_version),
      Number(activeDevice.device.grant_epoch),
      nowMs,
      nowMs,
      central ? "central-account" : "online-pin",
      null,
    );
    if (central) db.prepare("UPDATE offline_author_entitlements SET central_session_id = ? WHERE entitlement_hash = ?")
      .run(sessionId, hashOfflineAuthorizationId({ securityPepper: effectiveSecurityPepper, realmId, offlineAuthorizationId }));
    audit({
      actor: staff.staff_id,
      device: activeDevice.device.device_id,
      action: "offline_author_entitlement_issued",
      result: "ok",
      reason: central ? "bounded central mobile resume capability" : "hash-only local resume capability issued after PIN authentication",
    });
    return {
      ok: true,
      offlineAuthorization: {
        id: offlineAuthorizationId,
        resumeSecret,
        staffId: staff.staff_id,
        displayName: normalizeDisplayName(staff.display_name, staff.staff_id),
        role: staff.role,
        storeId: normalizedStoreId,
        realmId,
        deviceId: activeDevice.device.device_id,
        issuedAt: toIso(nowMs),
        authVersion: Number(staff.staff_auth_version),
        ...(central ? { centralSessionExpiresAt: toIso(Number(central.expires_at_ms)) } : {}),
      },
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  function resumeOfflineAuthorization({
    offlineAuthorizationId,
    resumeSecret,
    deviceId,
    staffId,
    storeId = "STORE-DEFAULT",
  }) {
    const found = lookupOfflineAuthorEntitlement(offlineAuthorizationId);
    if (!found.ok) return found;
    const normalizedSecret = String(resumeSecret ?? "").trim();
    if (normalizedSecret.length < 43 || !constantTimeEqual(
      found.entitlement.resume_secret_hash,
      hashOfflineResumeSecret({
        securityPepper: effectiveSecurityPepper,
        realmId,
        resumeSecret: normalizedSecret,
      }),
    )) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    const common = validateOfflineAuthorEntitlementCommon({
      entitlement: found.entitlement,
      deviceId,
      staffId,
      storeId,
    });
    if (!common.ok) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    const nowMs = currentMs();
    let accountEvidence = null;
    if (found.entitlement.authorization_source === 'mobile-account-proof') {
      try { accountEvidence = readMobileAccountAuthorEvidence(found.entitlement); }
      catch { return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION }; }
      if (nowMs >= accountEvidence.authorExpiresAt) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.SESSION_EXPIRED };
    }
    const central = found.entitlement.authorization_source === "central-account"
      ? mobileCentralSession(found.entitlement.central_session_id) : null;
    if (found.entitlement.authorization_source === "central-account" && !mobileCentralSessionValid(central, deviceId)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.SESSION_EXPIRED };
    }
    const expiresAtMs = Math.min(nowMs + effectiveSessionPolicy.idleSessionMs, central ? Number(central.expires_at_ms) : Infinity,
      accountEvidence?.authorExpiresAt ?? Infinity);
    const authGrantId = `grant_${base64url(randomBytes(32))}`;
    statements.insertAuthGrant.run(
      hashAuthGrant({ securityPepper: effectiveSecurityPepper, realmId, authGrantId }),
      realmId,
      "request",
      common.device.device_id,
      common.staff.staff_id,
      common.staff.role,
      found.entitlement.store_id,
      Number(common.device.grant_epoch),
      Number(common.staff.staff_auth_version),
      nowMs,
      expiresAtMs,
    );
    if (central) db.prepare("UPDATE auth_grants SET central_session_id = ? WHERE grant_hash = ?")
      .run(central.session_id, hashAuthGrant({ securityPepper: effectiveSecurityPepper, realmId, authGrantId }));
    audit({
      actor: common.staff.staff_id,
      device: common.device.device_id,
      action: "offline_author_local_resume",
      result: "ok",
      reason: "short request grant issued from valid local resume capability",
    });
    return {
      ok: true,
      requestGrant: {
        authGrantId,
        realmId,
        kind: "request",
        deviceId: common.device.device_id,
        staffId: common.staff.staff_id,
        role: common.staff.role,
        storeId: found.entitlement.store_id,
        grantEpoch: Number(common.device.grant_epoch),
        issuedAt: toIso(nowMs),
        expiresAt: toIso(expiresAtMs),
      },
      actor: {
        id: common.staff.staff_id,
        displayName: normalizeDisplayName(common.staff.display_name, common.staff.staff_id),
        role: common.staff.role,
        storeId: found.entitlement.store_id,
        authenticated: true,
        authorizationSource: "paired-native-pin",
      },
      ...(central ? { centralSessionExpiresAt: toIso(Number(central.expires_at_ms)) }
        : accountEvidence ? { centralSessionExpiresAt: toIso(accountEvidence.authorExpiresAt) } : {}),
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  function verifyOfflineAuthorEntitlement({
    offlineAuthorizationId,
    deviceId,
    staffId = null,
    storeId = null,
    createdAtClient,
  }) {
    const found = lookupOfflineAuthorEntitlement(offlineAuthorizationId);
    if (!found.ok) return found;
    const createdAtMs = Date.parse(String(createdAtClient ?? ""));
    if (!Number.isFinite(createdAtMs)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    if (createdAtMs < Number(found.entitlement.issued_at_ms)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    if (found.entitlement.authorization_source === 'mobile-account-proof') {
      try { verifyMobileAccountAuthorTime(readMobileAccountAuthorEvidence(found.entitlement), createdAtMs); }
      catch { return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION }; }
    }
    if (found.entitlement.authorization_source === "central-account"
      && !mobileCentralSessionValid(mobileCentralSession(found.entitlement.central_session_id), deviceId, { createdAt: createdAtMs })) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    const common = validateOfflineAuthorEntitlementCommon({
      entitlement: found.entitlement,
      deviceId,
      staffId,
      storeId,
    });
    if (!common.ok) return common;
    // Keep the original envelope pending until the PC clock reaches its
    // timestamp. A valid author's slightly faster device clock is not an
    // old-authority failure, and must never become a permanent review ACK.
    if (createdAtMs > currentMs()) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.REQUEST_NOT_YET_VALID };
    }
    return publicOfflineAuthorEntitlement(found.entitlement);
  }

  function verifyAuthGrant({
    authGrantId,
    deviceId,
    staffId = null,
    storeId = null,
    requiredRoles = null,
  }) {
    if (isMasterGrantId(authGrantId)) return masterActors.verifyRequest({ authGrantId, deviceId, staffId, storeId, requiredRoles });
    const found = lookupAuthGrant(authGrantId);
    if (!found.ok) return found;
    const grant = found.grant;
    const nowMs = currentMs();
    if (grant.staff_private_approval_id) {
      const current = privateStaffContext(grant.staff_private_approval_id, grant.device_id, grant.store_id);
      if (!current?.approvalRow || current.approvalRow.revision !== grant.staff_private_revision
        || current.staff.staff_id !== grant.staff_id) return { ok: false, errorCode: "STAFF_PRIVATE_NOT_APPROVED" };
      try {
        const entitlement = statements.getOfflineAuthorEntitlement.get(grant.staff_private_entitlement_hash);
        if (!entitlement || entitlement.revoked_at_ms !== null || entitlement.authorization_source !== "mobile-account-proof"
          || nowMs >= readMobileAccountAuthorEvidence(entitlement).authorExpiresAt) {
          return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.AUTH_GRANT_EXPIRED };
        }
      } catch { return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.AUTH_GRANT_EXPIRED }; }
    }
    if (grant.central_session_id && !mobileCentralSessionValid(mobileCentralSession(grant.central_session_id), deviceId)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.AUTH_GRANT_EXPIRED };
    }
    if (Number(grant.expires_at_ms) <= nowMs) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.AUTH_GRANT_EXPIRED };
    }
    const common = validateGrantCommon({
      grant,
      expectedKind: "request",
      deviceId,
      staffId,
      storeId,
      requiredRoles,
    });
    if (!common.ok) return common;
    return publicGrant(grant);
  }

  // Native screen-unlock eligibility only; this does NOT authorize a request.
  // A fresh successful PIN is still required. Ignore only the old idle expiry,
  // retaining revocation, staff/PIN version, role, store and device epoch checks.
  function verifyRetainedSessionGrant({ authGrantId, deviceId, staffId, storeId }) {
    const found = lookupAuthGrant(authGrantId);
    if (!found.ok) return found;
    const common = validateGrantCommon({ grant: found.grant, expectedKind: "request", deviceId, staffId, storeId });
    return common.ok ? publicGrant(found.grant) : common;
  }

  function verifyAttributionGrant({
    authGrantId,
    deviceId,
    staffId = null,
    storeId = null,
    createdAtClient,
    requiredRoles = null,
  }) {
    if (isMasterGrantId(authGrantId)) return masterActors.verifyAttribution({ authGrantId, deviceId, staffId, storeId, createdAtClient, requiredRoles });
    const found = lookupAuthGrant(authGrantId);
    if (!found.ok) return found;
    const grant = found.grant;
    const createdAtMs = Date.parse(String(createdAtClient ?? ""));
    const nowMs = currentMs();
    if (!Number.isFinite(createdAtMs)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT };
    }
    if (grant.central_session_id && !mobileCentralSessionValid(mobileCentralSession(grant.central_session_id), deviceId, { createdAt: createdAtMs })) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.AUTH_GRANT_EXPIRED };
    }
    if (createdAtMs < Number(grant.issued_at_ms) || createdAtMs >= Number(grant.expires_at_ms)) {
      return { ok: false, errorCode: createdAtMs > nowMs
        ? SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT
        : SYNTHETIC_SECURITY_ERROR_CODES.AUTH_GRANT_EXPIRED };
    }
    const common = validateGrantCommon({
      grant,
      expectedKind: "attribution",
      deviceId,
      staffId,
      storeId,
      requiredRoles,
      requireActiveStaff: false,
    });
    if (!common.ok) return common;
    if (createdAtMs > nowMs) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.REQUEST_NOT_YET_VALID };
    }
    return publicGrant(grant);
  }

  function verifySignedRequest({
    deviceId,
    requestRealmId = realmId,
    nonce,
    timestamp,
    method,
    path,
    body = "",
    bodySha256 = null,
    signature,
  }) {
    const device = statements.getDevice.get(String(deviceId));
    if (!device) return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_NOT_FOUND };
    if (device.realm_id !== requestRealmId || requestRealmId !== realmId) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.REALM_MISMATCH };
    }
    if (device.status === "revoked") {
      audit({
        device: device.device_id,
        action: "signed_request",
        result: "rejected",
        reason: "device revoked",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_REVOKED };
    }
    const nowMs = currentMs();
    const timestampMs = typeof timestamp === "number" ? timestamp : Date.parse(String(timestamp));
    if (!Number.isFinite(timestampMs) || Math.abs(nowMs - timestampMs) > effectiveSessionPolicy.signedRequestWindowMs) {
      audit({
        device: device.device_id,
        action: "signed_request",
        result: "rejected",
        reason: "timestamp outside window",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.REQUEST_EXPIRED };
    }
    const normalizedNonce = String(nonce ?? "").trim();
    if (!normalizedNonce) {
      audit({
        device: device.device_id,
        action: "signed_request",
        result: "rejected",
        reason: "nonce replay",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.NONCE_REPLAY };
    }
    const computedBodySha256 = computeBodySha256(body);
    const finalBodySha256 = bodySha256 ?? computedBodySha256;
    if (bodySha256 !== null && bodySha256 !== computedBodySha256) {
      audit({
        device: device.device_id,
        action: "signed_request",
        result: "rejected",
        reason: "body hash mismatch",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.SIGNATURE_INVALID };
    }
    const canonical = canonicalSignedRequest({
      deviceId: device.device_id,
      realmId: requestRealmId,
      nonce: normalizedNonce,
      timestamp,
      method,
      path,
      bodySha256: finalBodySha256,
    });
    let valid = false;
    try {
      const signatureText = String(signature ?? "");
      const signatureBytes = signatureText.startsWith("p256-sha256:")
        ? fromBase64url(signatureText.slice("p256-sha256:".length))
        : fromBase64url(signatureText);
      valid = verifySignature(
        "SHA256",
        Buffer.from(canonical, "utf8"),
        device.public_key_pem,
        signatureBytes,
      );
    } catch {
      valid = false;
    }
    if (!valid) {
      audit({
        device: device.device_id,
        action: "signed_request",
        result: "rejected",
        reason: "signature invalid",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.SIGNATURE_INVALID };
    }
    const nonceInsert = statements.insertNonce.run(device.device_id, normalizedNonce, nowMs);
    if (Number(nonceInsert.changes) !== 1) {
      audit({
        device: device.device_id,
        action: "signed_request",
        result: "rejected",
        reason: "nonce replay",
      });
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.NONCE_REPLAY };
    }
    statements.pruneOldNonces.run(nowMs - (effectiveSessionPolicy.signedRequestWindowMs * 2));
    audit({
      device: device.device_id,
      action: "signed_request",
      result: "ok",
      reason: "signature verified",
    });
    return {
      ok: true,
      deviceId: device.device_id,
      bodySha256: finalBodySha256,
    };
  }

  function parseDelegationRow(row) {
    if (!row) return null;
    try { return JSON.parse(row.signed_json); } catch { return null; }
  }

  function emergencyStaffSnapshot(storeId) {
    return statements.listStaff.all()
      .filter((row) => row.employment_state === "active"
        && normalizeStoreId(row.store_id) === storeId
        && ["therapist", "director"].includes(row.role))
      .map((row) => ({
        id: row.staff_id,
        displayName: normalizeDisplayName(row.display_name, row.staff_id),
        role: row.role,
        authVersion: Number(row.staff_auth_version),
      }));
  }

  function emergencyDeviceSnapshot(storeId) {
    return statements.listActiveDevicesForStore.all(storeId)
      .filter((row) => ["android", "foldable"].includes(row.platform))
      .map((row) => ({
        id: row.device_id,
        displayName: row.name,
        publicKeySpki: row.public_key_pem,
        grantEpoch: Number(row.grant_epoch),
      }));
  }

  function emergencyStatusForStore(storeId) {
    const row = statements.getActiveEmergencyDelegation.get(storeId);
    const delegation = parseDelegationRow(row);
    return {
      active: emergencyDelegationCurrentlyValid(row),
      delegation,
      staffMembers: emergencyStaffSnapshot(storeId),
      devices: emergencyDeviceSnapshot(storeId),
    };
  }

  function emergencyDelegationCurrentlyValid(row) {
    const delegation = parseDelegationRow(row);
    const payload = delegation?.payload;
    const staff = statements.getStaff.get(String(payload?.approverStaff?.id ?? ""));
    const device = statements.getDevice.get(String(payload?.approverDevice?.id ?? ""));
    return Boolean(row && delegation && emergencySigningIdentity
      && payload.hubSpkiSha256 === emergencySigningIdentity.hubSpkiSha256
      && verifyEmergencySignedObject(delegation, emergencySigningIdentity.publicKeyPem, EMERGENCY_TYPES.delegation)
      && staff?.role === "director" && staff?.employment_state === "active"
      && Number(staff?.staff_auth_version) === Number(payload.approverStaff.authVersion)
      && normalizeStoreId(staff?.store_id) === normalizeStoreId(row.store_id)
      && device?.status === "active" && Number(device?.grant_epoch) === Number(payload.approverDevice.grantEpoch)
      && normalizeStoreId(device?.store_id) === normalizeStoreId(row.store_id));
  }

  function getEmergencyDelegationState(storeId = "STORE-DEFAULT") {
    const normalizedStoreId = normalizeStoreId(storeId);
    const active = statements.getActiveEmergencyDelegation.get(normalizedStoreId);
    const latest = active ?? statements.getLatestEmergencyDelegation.get(normalizedStoreId);
    return {
      active: emergencyDelegationCurrentlyValid(active),
      delegationId: latest?.delegation_id ?? null,
      delegationEpoch: Number(latest?.delegation_epoch ?? 0),
      snapshotRevision: Number(latest?.snapshot_revision ?? 0),
    };
  }

  async function manageEmergencyDesignation({ actorStaffId, actorDeviceId, input = {}, authorize = null, masterAuthGrant = null, reauthenticateMaster = null } = {}) {
    const action = String(input.action ?? "").trim();
    if (!["status", "designate", "revoke"].includes(action)) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "지원하지 않는 비상 승인 관리 동작입니다.");
    }
    const currentActor = () => {
      if (masterAuthGrant) {
        const master = verifyAuthGrant({ ...masterAuthGrant, staffId: actorStaffId, deviceId: actorDeviceId, requiredRoles: ["director"] });
        if (!master.ok || master.authorizationSource !== "paired-native-master-pin" || !master.masterStoreContext
          || typeof reauthenticateMaster !== "function") throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED, "현재 매장의 본사 마스터 인증을 다시 확인해주세요.");
        return { staff_id: master.staffId, store_id: master.storeId, role: "hq", employment_state: "active",
          staff_auth_version: master.masterStoreContext.authorizationVersion };
      }
      const actor = statements.getStaff.get(String(actorStaffId ?? ""));
      if (!actor || actor.employment_state !== "active" || !MANAGER_ROLES.has(actor.role)) {
        throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED, "현재 PC 관리자 인증이 필요합니다.");
      }
      return actor;
    };
    const actor = currentActor();
    if (typeof authorize === "function" && authorize() !== true) {
      throw new SyntheticSecurityError("AUTH_CANCELLED", "현재 PC 관리자 세션이 변경되었습니다.");
    }
    const storeId = normalizeStoreId(actor.store_id);
    if (action === "status") return { ok: true, ...emergencyStatusForStore(storeId) };
    const reason = String(input.reason ?? "").trim();
    if (!reason || reason.length > 500) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "비상 승인 변경 사유를 입력해야 합니다.");
    }
    const pinCheck = masterAuthGrant ? await reauthenticateMaster(input.pin) : await checkPin(actor.staff_id, input.pin, `emergency_${action}_reauth`);
    if (!pinCheck.ok) return pinCheck;
    const latestActor = currentActor();
    if (!latestActor || latestActor.employment_state !== "active" || !MANAGER_ROLES.has(latestActor.role)) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED, "현재 PC 관리자 권한이 변경되었습니다.");
    }
    if (Number(latestActor.staff_auth_version) !== Number(pinCheck.staffAuthVersion)
      || normalizeStoreId(latestActor.store_id) !== storeId
      || (typeof authorize === "function" && authorize() !== true)) {
      throw new SyntheticSecurityError("AUTH_CANCELLED", "PIN 확인 중 PC 관리자 세션 또는 자격이 변경되었습니다.");
    }
    if (action === "revoke") {
      const nowMs = currentMs();
      statements.deactivateEmergencyDelegation.run(nowMs, actor.staff_id, reason, storeId);
      audit({ actor: actor.staff_id, device: actorDeviceId, action: "emergency_delegation_revoke", result: "ok", reason: masterAuthGrant ? `${reason};original_role:hq;capacity:hq_master` : reason });
      return { ok: true, ...emergencyStatusForStore(storeId) };
    }

    const identity = requireEmergencyIdentity();
    const approverStaffId = normalizeStaffId(input.approverStaffId);
    const approverDeviceId = String(input.approverDeviceId ?? "").trim();
    const approver = statements.getStaff.get(approverStaffId);
    const approverDevice = statements.getDevice.get(approverDeviceId);
    if (!approver || approver.employment_state !== "active" || approver.role !== "director"
      || normalizeStoreId(approver.store_id) !== storeId) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED, "같은 매장의 재직 중인 실장·원장 한 명만 지정할 수 있습니다.");
    }
    if (!approverDevice || approverDevice.status !== "active"
      || normalizeStoreId(approverDevice.store_id) !== storeId
      || !["android", "foldable"].includes(approverDevice.platform)) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_NOT_FOUND, "같은 매장에 등록된 활성 Android 기기를 지정해야 합니다.");
    }
    const staffMembers = emergencyStaffSnapshot(storeId);
    const devices = emergencyDeviceSnapshot(storeId);
    const nowMs = currentMs();
    const delegationEpoch = Number(statements.nextEmergencyEpoch.get(storeId).value);
    const snapshotRevision = Number(statements.nextEmergencySnapshotRevision.get().value);
    const payload = {
      type: EMERGENCY_TYPES.delegation,
      version: 1,
      delegationId: `emergency_delegation_${randomUUID()}`,
      delegationEpoch,
      snapshotRevision,
      issuedAt: toIso(nowMs),
      realmId,
      storeId,
      hubSpkiSha256: identity.hubSpkiSha256,
      scope: [...EMERGENCY_SCOPE],
      approverStaff: staffMembers.find((staff) => staff.id === approverStaffId),
      approverDevice: devices.find((device) => device.id === approverDeviceId),
      staffMembers,
      devices,
    };
    if (!payload.approverStaff || !payload.approverDevice) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "비상 승인 snapshot을 만들 수 없습니다.");
    }
    const delegation = signEmergencyPayload(payload, identity.privateKeyPem);
    db.exec("BEGIN IMMEDIATE");
    try {
      statements.deactivateEmergencyDelegation.run(nowMs, actor.staff_id, "replaced", storeId);
      statements.insertEmergencyDelegation.run(payload.delegationId, storeId, delegationEpoch, snapshotRevision,
        JSON.stringify(delegation), approverStaffId, approverDeviceId, nowMs);
      db.exec("COMMIT");
    } catch (error) { try { db.exec("ROLLBACK"); } catch {} throw error; }
    audit({ actor: actor.staff_id, device: actorDeviceId, action: "emergency_delegation_designate", result: "ok", reason: masterAuthGrant ? `${reason};original_role:hq;capacity:hq_master` : reason });
    return { ok: true, ...emergencyStatusForStore(storeId) };
  }

  function getEmergencyKit({ deviceId, staffId, storeId = "STORE-DEFAULT" } = {}) {
    const normalizedStoreId = normalizeStoreId(storeId);
    const row = statements.getActiveEmergencyDelegation.get(normalizedStoreId);
    const delegation = parseDelegationRow(row);
    if (!row || !delegation) emergencyFailure(EMERGENCY_ERROR_CODES.UNAVAILABLE, "이 매장의 비상 승인자가 준비되지 않았습니다.");
    const payload = delegation.payload;
    const staff = statements.getStaff.get(String(staffId ?? ""));
    const device = statements.getDevice.get(String(deviceId ?? ""));
    if (!emergencyDelegationCurrentlyValid(row)
      || payload.approverStaff?.id !== staff?.staff_id || staff?.role !== "director"
      || staff?.employment_state !== "active" || Number(staff?.staff_auth_version) !== Number(payload.approverStaff.authVersion)
      || payload.approverDevice?.id !== device?.device_id || device?.status !== "active"
      || Number(device?.grant_epoch) !== Number(payload.approverDevice.grantEpoch)) {
      emergencyFailure(EMERGENCY_ERROR_CODES.REVIEW_REQUIRED, "지정된 승인자 또는 기기 상태가 변경되었습니다.");
    }
    return { ok: true, delegation };
  }

  function assertEmergencyProofShape(proof) {
    const exactKeys = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
      && Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
    if (!proof || typeof proof !== "object" || Array.isArray(proof)
      || proof.type !== EMERGENCY_TYPES.proof || proof.version !== 1
      || !exactKeys(proof, ["type", "version", "delegation", "request", "grant"])
      || !proof.delegation || !proof.request || !proof.grant
      || Buffer.byteLength(JSON.stringify(proof), "utf8") > 256 * 1024) {
      emergencyFailure(EMERGENCY_ERROR_CODES.INVALID, "비상 승인 proof 형식이 올바르지 않습니다.");
    }
    return proof;
  }

  function adoptEmergencyAuthorization({ emergencyProof, offlineAuthorizationId, resumeSecret, deviceId, staffId, storeId, withinTransaction = false } = {}) {
    const proof = assertEmergencyProofShape(emergencyProof);
    const identity = requireEmergencyIdentity();
    const delegation = proof.delegation;
    const request = proof.request;
    const grant = proof.grant;
    if (!verifyEmergencySignedObject(delegation, identity.publicKeyPem, EMERGENCY_TYPES.delegation)) {
      emergencyFailure(EMERGENCY_ERROR_CODES.INVALID, "PC delegation 서명이 올바르지 않습니다.");
    }
    const dp = delegation.payload;
    const rp = request.payload;
    const gp = grant.payload;
    const exactKeys = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
      && Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
    const staffKeys = ["id", "displayName", "role", "authVersion"];
    const deviceKeys = ["id", "displayName", "publicKeySpki", "grantEpoch"];
    if (!exactKeys(dp, ["type", "version", "delegationId", "delegationEpoch", "snapshotRevision", "issuedAt", "realmId", "storeId",
      "hubSpkiSha256", "scope", "approverStaff", "approverDevice", "staffMembers", "devices"])
      || !exactKeys(rp, ["type", "version", "realmId", "storeId", "hubSpkiSha256", "targetDeviceId", "staffId", "requestNonce",
        "offlineAuthorizationId", "resumeSecretCommitment", "requestedAt"])
      || !exactKeys(gp, ["type", "version", "delegationId", "delegationEpoch", "requestHash", "staffProofHash", "targetDeviceId",
        "targetDeviceGrantEpoch", "staffId", "role", "authVersion", "offlineAuthorizationId", "resumeSecretCommitment", "approvedAt", "reason"])
      || !Array.isArray(dp.scope) || emergencyCanonicalJson(dp.scope) !== emergencyCanonicalJson(EMERGENCY_SCOPE)
      || !Array.isArray(dp.staffMembers) || !Array.isArray(dp.devices)
      || !dp.staffMembers.every((item) => exactKeys(item, staffKeys) && ["therapist", "director"].includes(item.role))
      || !dp.devices.every((item) => exactKeys(item, deviceKeys))
      || new Set(dp.staffMembers.map((item) => item.id)).size !== dp.staffMembers.length
      || new Set(dp.devices.map((item) => item.id)).size !== dp.devices.length
      || !exactKeys(dp.approverStaff, staffKeys) || !exactKeys(dp.approverDevice, deviceKeys)
      || dp.version !== 1 || rp?.version !== 1 || gp?.version !== 1
      || dp.realmId !== realmId || dp.hubSpkiSha256 !== identity.hubSpkiSha256
      || dp.storeId !== normalizeStoreId(storeId) || rp.realmId !== realmId || rp.storeId !== dp.storeId
      || rp.hubSpkiSha256 !== dp.hubSpkiSha256) {
      emergencyFailure(EMERGENCY_ERROR_CODES.INVALID, "비상 승인 proof의 매장 또는 PC 신원이 일치하지 않습니다.");
    }
    const targetDevice = dp.devices?.find((item) => item.id === rp.targetDeviceId);
    const approverDevice = dp.approverDevice;
    const staffProof = dp.staffMembers?.find((item) => item.id === rp.staffId);
    if (!targetDevice || !approverDevice || !staffProof
      || !verifyEmergencySignedObject(request, targetDevice.publicKeySpki, EMERGENCY_TYPES.request)
      || !verifyEmergencySignedObject(grant, approverDevice.publicKeySpki, EMERGENCY_TYPES.grant)) {
      emergencyFailure(EMERGENCY_ERROR_CODES.INVALID, "기기 요청 또는 승인 서명이 올바르지 않습니다.");
    }
    const requestHash = emergencySha256Hex(request);
    const staffProofHash = emergencySha256Hex(staffProof);
    const normalizedAuthorizationId = String(offlineAuthorizationId ?? "").trim();
    const normalizedSecret = String(resumeSecret ?? "").trim();
    const secretBytes = Buffer.from(normalizedSecret, "base64url");
    const authorizationSuffix = normalizedAuthorizationId.slice("offline_author_".length);
    if (!/^offline_author_[A-Za-z0-9_-]{43}$/.test(normalizedAuthorizationId)
      || Buffer.from(authorizationSuffix, "base64url").length !== 32
      || !/^[A-Za-z0-9_-]{43}$/.test(String(rp.requestNonce ?? ""))
      || Buffer.from(String(rp.requestNonce), "base64url").length !== 32
      || secretBytes.length !== 32 || emergencySha256Hex(normalizedSecret, { decodeBase64url: true }) !== rp.resumeSecretCommitment
      || gp.delegationId !== dp.delegationId || Number(gp.delegationEpoch) !== Number(dp.delegationEpoch)
      || gp.requestHash !== requestHash || gp.staffProofHash !== staffProofHash
      || gp.targetDeviceId !== rp.targetDeviceId || Number(gp.targetDeviceGrantEpoch) !== Number(targetDevice.grantEpoch)
      || gp.staffId !== rp.staffId || gp.role !== staffProof.role || Number(gp.authVersion) !== Number(staffProof.authVersion)
      || gp.offlineAuthorizationId !== rp.offlineAuthorizationId || gp.offlineAuthorizationId !== normalizedAuthorizationId
      || gp.resumeSecretCommitment !== rp.resumeSecretCommitment
      || !/^[0-9a-f]{64}$/.test(String(gp.requestHash ?? ""))
      || !/^[0-9a-f]{64}$/.test(String(gp.staffProofHash ?? ""))
      || !/^[0-9a-f]{64}$/.test(String(rp.resumeSecretCommitment ?? ""))
      || String(gp.reason ?? "").trim().length === 0 || String(gp.reason).length > 500
      || rp.targetDeviceId !== String(deviceId) || rp.staffId !== String(staffId)) {
      emergencyFailure(EMERGENCY_ERROR_CODES.INVALID, "비상 승인 proof 내용이 요청 또는 대상과 일치하지 않습니다.");
    }
    const entitlementHash = hashOfflineAuthorizationId({ securityPepper: effectiveSecurityPepper, realmId, offlineAuthorizationId: normalizedAuthorizationId });
    const proofHash = emergencySha256Hex(proof);
    const existing = statements.getEmergencyArchive.get(entitlementHash);
    if (existing) {
      const existingEntitlement = statements.getOfflineAuthorEntitlement.get(entitlementHash);
      const suppliedSecretHash = hashOfflineResumeSecret({ securityPepper: effectiveSecurityPepper, realmId, resumeSecret: normalizedSecret });
      if (existing.proof_hash !== proofHash || !existingEntitlement
        || !constantTimeEqual(existingEntitlement.resume_secret_hash, suppliedSecretHash)) {
        emergencyFailure(EMERGENCY_ERROR_CODES.INVALID, "같은 작성자 ID가 다른 proof 또는 secret에 재사용되었습니다.");
      }
      return { ok: true, status: "already-adopted", offlineAuthorizationId: normalizedAuthorizationId,
        issuedAt: toIso(Number(existing.approved_at_ms)), registeredAt: toIso(Number(existing.registered_at_ms)) };
    }
    if (statements.getOfflineAuthorEntitlement.get(entitlementHash)) {
      emergencyFailure(EMERGENCY_ERROR_CODES.INVALID, "기존 작성자 ID를 비상 proof에 재사용할 수 없습니다.");
    }
    const activeRow = statements.getActiveEmergencyDelegation.get(dp.storeId);
    const activeDelegation = parseDelegationRow(activeRow);
    if (!activeRow || activeRow.delegation_id !== dp.delegationId
      || Number(activeRow.delegation_epoch) !== Number(dp.delegationEpoch)
      || emergencyCanonicalJson(activeDelegation) !== emergencyCanonicalJson(delegation)) {
      emergencyFailure(EMERGENCY_ERROR_CODES.REVIEW_REQUIRED, "비상 위임이 회수되었거나 교체되어 검토가 필요합니다.");
    }
    const issuedAtMs = Date.parse(String(dp.issuedAt ?? ""));
    const requestedAtMs = Date.parse(String(rp.requestedAt ?? ""));
    const approvedAtMs = Date.parse(String(gp.approvedAt ?? ""));
    if (!Number.isFinite(issuedAtMs) || !Number.isFinite(requestedAtMs) || !Number.isFinite(approvedAtMs)
      || requestedAtMs < issuedAtMs || approvedAtMs < requestedAtMs || approvedAtMs - requestedAtMs > 10 * 60_000) {
      emergencyFailure(EMERGENCY_ERROR_CODES.INVALID, "비상 승인 시각 순서가 올바르지 않습니다.");
    }
    if (approvedAtMs < issuedAtMs || approvedAtMs > currentMs()) {
      emergencyFailure(EMERGENCY_ERROR_CODES.REVIEW_REQUIRED, "PC 시각 기준으로 비상 승인 시각 검토가 필요합니다.");
    }
    const currentStaff = statements.getStaff.get(staffProof.id);
    const currentApproverStaff = statements.getStaff.get(dp.approverStaff?.id);
    const currentTarget = statements.getDevice.get(targetDevice.id);
    const currentApprover = statements.getDevice.get(approverDevice.id);
    if (!currentStaff || currentStaff.employment_state !== "active"
      || !["therapist", "director"].includes(currentStaff.role)
      || currentStaff.role !== staffProof.role || Number(currentStaff.staff_auth_version) !== Number(staffProof.authVersion)
      || normalizeStoreId(currentStaff.store_id) !== dp.storeId
      || !currentApproverStaff || currentApproverStaff.employment_state !== "active" || currentApproverStaff.role !== "director"
      || Number(currentApproverStaff.staff_auth_version) !== Number(dp.approverStaff?.authVersion)
      || normalizeStoreId(currentApproverStaff.store_id) !== dp.storeId
      || !currentTarget || currentTarget.status !== "active" || Number(currentTarget.grant_epoch) !== Number(targetDevice.grantEpoch)
      || normalizeStoreId(currentTarget?.store_id) !== dp.storeId
      || !currentApprover || currentApprover.status !== "active" || Number(currentApprover.grant_epoch) !== Number(approverDevice.grantEpoch)
      || normalizeStoreId(currentApprover?.store_id) !== dp.storeId) {
      emergencyFailure(EMERGENCY_ERROR_CODES.REVIEW_REQUIRED, "현재 직원 또는 기기 보안 상태가 snapshot과 달라 검토가 필요합니다.");
    }
    if (statements.getEmergencyArchiveByProofHash.get(proofHash)
      || statements.getEmergencyArchiveByRequestHash.get(requestHash)
      || statements.getEmergencyArchiveByNonce.get(targetDevice.id, rp.requestNonce)) {
      emergencyFailure(EMERGENCY_ERROR_CODES.INVALID, "비상 요청 nonce 또는 proof가 다른 작성자 자격에 재사용되었습니다.");
    }
    const registeredAtMs = currentMs();
    if (!withinTransaction) db.exec("BEGIN IMMEDIATE");
    try {
      statements.insertOfflineAuthorEntitlement.run(entitlementHash,
        hashOfflineResumeSecret({ securityPepper: effectiveSecurityPepper, realmId, resumeSecret: normalizedSecret }), realmId,
        targetDevice.id, staffProof.id, staffProof.role, dp.storeId, Number(staffProof.authVersion), Number(targetDevice.grantEpoch),
        approvedAtMs, registeredAtMs, "emergency-proof", proofHash);
      statements.insertEmergencyArchive.run(entitlementHash, proofHash, requestHash, rp.requestNonce, targetDevice.id,
        dp.delegationId, Number(dp.delegationEpoch), approvedAtMs, registeredAtMs, JSON.stringify(proof));
      if (!withinTransaction) db.exec("COMMIT");
    } catch (error) { if (!withinTransaction) { try { db.exec("ROLLBACK"); } catch {} } throw error; }
    audit({ actor: staffProof.id, device: targetDevice.id, action: "emergency_authorization_adopt", result: "ok",
      reason: `delegation:${dp.delegationId};approvedAt:${gp.approvedAt}` });
    return { ok: true, status: "adopted", offlineAuthorizationId: normalizedAuthorizationId,
      issuedAt: toIso(approvedAtMs), registeredAt: toIso(registeredAtMs) };
  }

  function adoptEmergencyAuthorizations({ items, deviceId, storeId } = {}) {
    if (!Array.isArray(items) || items.length > 100) {
      throw new SyntheticSecurityError(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, "비상 작성자 archive는 최대 100개 배열이어야 합니다.");
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      const results = items.map((item) => {
        try {
          return adoptEmergencyAuthorization({
            emergencyProof: item?.emergencyProof,
            offlineAuthorizationId: item?.offlineAuthorizationId,
            resumeSecret: item?.resumeSecret,
            deviceId,
            staffId: item?.emergencyProof?.request?.payload?.staffId,
            storeId,
            withinTransaction: true,
          });
        } catch (error) {
          if (error?.code === EMERGENCY_ERROR_CODES.REVIEW_REQUIRED && item?.requiredCurrent !== true) {
            return {
              ok: true,
              offlineAuthorizationId: String(item?.offlineAuthorizationId ?? ""),
              status: "review_required",
              code: EMERGENCY_ERROR_CODES.REVIEW_REQUIRED,
            };
          }
          throw error;
        }
      });
      db.exec("COMMIT");
      return { ok: true, results };
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  function listAuditEvents() {
    return statements.listAudit.all();
  }

  function administratorIdentityLocalContext({ deviceId, localStoreId = "STORE-DEFAULT", staffId = null } = {}) {
    const device = getDeviceAuthorizationBinding(deviceId);
    if (!device || device.realmId !== realmId || device.storeId !== localStoreId || device.status !== "active"
      || !["pc", "windows"].includes(device.platform)) throw new SyntheticSecurityError("HQ_ADMIN_IDENTITY_PC_REQUIRED", "이 계정이 등록된 PC를 확인해주세요.");
    const staff = staffId === null ? null : statements.getStaff.get(String(staffId));
    const requiredRole = installationKind === "headquarters" ? "hq" : "director";
    if (staffId !== null && (!staff || staff.role !== requiredRole || staff.store_id !== localStoreId || staff.employment_state !== "active")) {
      throw new SyntheticSecurityError("HQ_ADMIN_IDENTITY_TARGET_CHANGED", "기존 관리자 계정과 이 PC의 연결을 다시 확인해주세요.");
    }
    const firstOwners = staff && installationKind === "headquarters" ? db.prepare(`SELECT actor, action, result, time, reason FROM audit_events
      WHERE action = 'first_owner_bootstrap' AND result = 'ok' ORDER BY audit_id LIMIT 2`).all() : [];
    const first = firstOwners.length === 1 && firstOwners[0].actor === staff.staff_id && firstOwners[0].reason === "initial hq created" ? firstOwners[0] : null;
    return { schema: "BC-ADMINISTRATOR-LOCAL-TARGET-1", installationKind,
      source: { realmId, localStoreId, deviceId: device.deviceId, authorityInstanceId: device.authorityInstanceId,
        grantEpoch: device.grantEpoch, keyFingerprint: device.publicKeyFingerprint },
      staff: staff ? { id: staff.staff_id, displayName: staff.display_name, role: staff.role, authVersion: Number(staff.staff_auth_version) } : null,
      firstOwner: first ? { staffId: first.actor, role: "hq", createdAt: first.time,
        receiptHash: createHash("sha256").update(JSON.stringify(first)).digest("hex") } : null };
  }

  function getStaffSecurityState(staffId) {
    const staff = statements.getStaff.get(String(staffId));
    if (!staff) return null;
    return {
      staffId: staff.staff_id,
      role: staff.role,
      employmentState: staff.employment_state,
      authVersion: Number(staff.staff_auth_version),
      failedAttempts: Number(staff.failed_attempts),
      lockedUntil: staff.locked_until_ms === null ? null : toIso(Number(staff.locked_until_ms)),
    };
  }

  function getDiagnostics() {
    return {
      realmId,
      authorityInstanceId: authorityInstanceId(),
      databasePath: resolvedPath,
      staffCount: Number(statements.staffCount.get().count),
      deviceCount: Number(statements.deviceCount.get().count),
      activeDeviceCount: Number(statements.activeDeviceCount.get().count),
      authGrantCount: Number(statements.authGrantCount.get().count),
      offlineAuthorEntitlementCount: Number(statements.offlineAuthorEntitlementCount.get().count),
      emergencyArchiveCount: Number(statements.emergencyArchiveCount.get().count),
      pinPolicy: effectivePinPolicy,
      sessionPolicy: effectiveSessionPolicy,
      safetyMetadata: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    };
  }

  const masterActors = createMasterActorGrants({ db, realmId, now: currentMs,
    hashGrant: authGrantId => hashAuthGrant({ securityPepper: effectiveSecurityPepper, realmId, authGrantId }),
    getDeviceBinding: getDeviceAuthorizationBinding, audit });
  const directoryAuthority = createLocalDirectoryAuthority({ db, realmId, installationKind, now: currentMs,
    getDeviceBinding: getDeviceAuthorizationBinding, verifyGrant: verifyAuthGrant, audit });
  db.exec(`CREATE TABLE IF NOT EXISTS store_self_registration_receipts (
    request_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL, value_json TEXT NOT NULL
  )`);
  const localPinTools = {
    checkPin, publicStaff, audit,
    hashSecret: (...parts) => hmacSha256Base64url(effectiveSecurityPepper, realmId, ...parts),
    hashPin: async (staffId, pin) => {
      const salt = randomBytes(effectivePinPolicy.saltLength);
      const hash = await derivePinHash(pepperedPinInput({ securityPepper: effectiveSecurityPepper, realmId, staffId, pin }), salt, effectivePinPolicy);
      return { salt: base64url(salt), hash: base64url(hash), policy: JSON.stringify(effectivePinPolicy) };
    },
  };
  const staffEnrollment = createStaffEnrollment({ db, authority: directoryAuthority, now: currentMs, ...localPinTools });
  const directorPinRecovery = createLocalDirectorPinRecovery({ db, authority: directoryAuthority, now: currentMs, ...localPinTools });
  const administratorIdentityJournal = createAdministratorIdentityJournal({ db, localContext: administratorIdentityLocalContext, now: currentMs, ...localPinTools });
  const pinRecovery = createStaffPinRecovery({
    db, realmId, installationKind, now: currentMs,
    readStaff: id => statements.getStaff.get(id), readDevice: id => statements.getDevice.get(id),
    ...localPinTools,
  });
  db.exec(`CREATE TABLE IF NOT EXISTS pc_email_login_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const emailStorageRow = key => db.prepare("SELECT value FROM pc_email_login_state WHERE key = ?").get(key)?.value ?? null;
  const pcLocalWorkStorage = {
    staffIds: () => db.prepare("SELECT substr(key, 12) AS staffId FROM pc_email_login_state WHERE key LIKE 'local-work:%'").all().map(row => row.staffId),
    read: staffId => emailStorageRow(`local-work:${staffId}`),
    write: (staffId, value) => db.prepare("INSERT INTO pc_email_login_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(`local-work:${staffId}`, value),
  };
  const protectedPcLoginStorage = (key, storageError, cancelledError) => ({
    read() {
      const raw = emailStorageRow(`${key}-generation`), revision = raw === null ? 0 : Number(raw);
      if (raw !== null && !/^(0|[1-9][0-9]*)$/.test(raw) || !Number.isSafeInteger(revision) || revision < 0)
        throw Object.assign(new Error(storageError), { code: storageError });
      return { revision, ciphertext: emailStorageRow(key) };
    },
    replace(expectedRevision, ciphertext) {
      if (typeof ciphertext !== "string" || !ciphertext || ciphertext.length > 65536)
        throw Object.assign(new Error(storageError), { code: storageError });
      this.update(expectedRevision, ciphertext);
    },
    clear() { this.update(null, null); },
    update(expectedRevision, ciphertext) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const { revision } = this.read();
        if (expectedRevision !== null && expectedRevision !== revision)
          throw Object.assign(new Error(cancelledError), { code: cancelledError });
        if (!Number.isSafeInteger(revision + 1)) throw Object.assign(new Error(storageError), { code: storageError });
        const put = db.prepare("INSERT INTO pc_email_login_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
        put.run(`${key}-generation`, String(revision + 1));
        if (ciphertext === null) db.prepare("DELETE FROM pc_email_login_state WHERE key = ?").run(key);
        else put.run(key, ciphertext);
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
  });
  const pcAutomaticLoginStorage = protectedPcLoginStorage("automatic-login", "PC_AUTOMATIC_LOGIN_STORAGE_FAILED", "PC_AUTOMATIC_LOGIN_CANCELLED");
  const pcRememberedWorkLoginStorage = protectedPcLoginStorage("remembered-work-login", "PC_LOCAL_WORK_CREDENTIAL_CHANGED", "PC_LOCAL_WORK_CREDENTIAL_CHANGED");
  const pcEmailSessionStorage = {
    read: () => emailStorageRow("current"),
    socialLoginCancellation: {
      read() {
        const value = emailStorageRow("social-cancellation-generation"), generation = value === null ? 0 : Number(value);
        if (value !== null && !/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(generation) || generation < 0) {
          throw Object.assign(new Error("HQ_CENTRAL_SOCIAL_LOCAL_STORAGE_UNAVAILABLE"), { code: "HQ_CENTRAL_SOCIAL_LOCAL_STORAGE_UNAVAILABLE" });
        }
        return generation;
      },
      advance() {
        db.exec("BEGIN IMMEDIATE");
        try {
          const generation = this.read() + 1;
          if (!Number.isSafeInteger(generation)) throw Object.assign(new Error("HQ_CENTRAL_SOCIAL_LOCAL_STORAGE_UNAVAILABLE"), { code: "HQ_CENTRAL_SOCIAL_LOCAL_STORAGE_UNAVAILABLE" });
          db.prepare("INSERT INTO pc_email_login_state(key,value) VALUES ('social-cancellation-generation',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(generation));
          db.exec("COMMIT"); return generation;
        } catch (error) { db.exec("ROLLBACK"); throw error; }
      },
    },
    readStatus() {
      let accounts = [], current = null;
      try { accounts = JSON.parse(emailStorageRow("accounts") ?? "[]"); current = JSON.parse(emailStorageRow("metadata") ?? "null"); } catch {}
      return { accounts: Array.isArray(accounts) ? accounts.slice(0, 16) : [],
        current: current?.expiresAt > currentMs() && emailStorageRow("current") ? current : null };
    },
    clear() { db.prepare("DELETE FROM pc_email_login_state WHERE key IN ('current','metadata')").run(); },
    write(ciphertext, metadata, identity) {
      if (typeof ciphertext !== "string" || !ciphertext || ciphertext.length > 65536) throw new Error("HQ_EMAIL_SESSION_INVALID");
      if (!identity?.staffId || !identity.accountId || !statements.getStaff.get(identity.staffId)) throw new Error("HQ_EMAIL_SESSION_INVALID");
      const accounts = pcEmailSessionStorage.readStatus().accounts.filter(a => typeof a.email === 'string' && a.email !== metadata.email);
      if (typeof metadata.email === 'string') accounts.unshift({ email: metadata.email, displayName: metadata.displayName });
      db.exec("BEGIN IMMEDIATE");
      try {
        const put = db.prepare("INSERT INTO pc_email_login_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
        put.run("current", ciphertext); put.run("metadata", JSON.stringify(metadata)); put.run("accounts", JSON.stringify(accounts.slice(0, 16)));
        put.run(`converted:${identity.staffId}`, JSON.stringify({ accountId: identity.accountId, at: currentMs() }));
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
  };

  return {
    readSchemaVersion() {
      const version = db.prepare("SELECT value FROM security_meta WHERE key='schema_version'").get()?.value;
      if (version !== String(SYNTHETIC_SECURITY_SCHEMA_VERSION)) throw Object.assign(new Error("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE"), { code: "HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE" });
      return Number(version);
    },
    boundary: SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
    realmId,
    databasePath: resolvedPath,
    configureEmergencySigningIdentity,
    manageEmergencyDesignation,
    getEmergencyKit,
    getEmergencyDelegationState,
    adoptEmergencyAuthorization,
    adoptEmergencyAuthorizations,
    adoptMobileAccountAuthorizations,
    setMobileAccountDestinationReader,
    getFirstOwnerStatus,
    createFirstOwner,
    completeStoreSelfRegistration,
    completeSocialStoreSelfRegistration,
    completeExistingStorePcRegistration,
    storeSelfRegistrationReceipt,
    createOrUpdateStaff,
    manageStaffMember,
    previewDirectoryAuthority: directoryAuthority.preview,
    applyDirectoryAuthority: directoryAuthority.apply,
    directoryAuthorityReceipt: directoryAuthority.receipt,
    directoryAuthorityFollowState: directoryAuthority.followState,
    directoryAuthorityHasState: directoryAuthority.hasState,
    centralLoginMappingContext: directoryAuthority.emailLoginContext,
    fieldMembership: directoryAuthority.fieldMembership,
    pcCurrentAccountMapping: directoryAuthority.pcCurrentAccountMapping,
    recoverCentralLoginMapping: directoryAuthority.recoverCentralLoginMapping,
    directoryCloseRedeliveryBinding: directoryAuthority.closeRedeliveryBinding,
    storeWorkEntitlementLocalOperation: directoryAuthority.storeWorkEntitlementLocalOperation,
    approveDirectoryClose: directoryAuthority.approveClose,
    employeeDocumentAuthority: directoryAuthority.employeeDocumentAuthority,
    storeTrialAuthority: directoryAuthority.storeTrialAuthority,
    readStoreTrialStatus: directoryAuthority.readStoreTrialStatus,
    saveStoreTrialStatus: directoryAuthority.saveStoreTrialStatus,
    storePlanAuthority: directoryAuthority.storePlanAuthority,
    readStorePlanProof: directoryAuthority.readStorePlanProof,
    saveStorePlanProof: directoryAuthority.saveStorePlanProof,
    storeWorkEntitlementAuthority: directoryAuthority.storeWorkEntitlementAuthority,
    readStoreWorkEntitlementProof: directoryAuthority.readStoreWorkEntitlementProof,
    readCurrentStoreWorkEntitlementProofForRequester: directoryAuthority.readCurrentStoreWorkEntitlementProofForRequester,
    readStoreWorkEntitlementDenial: directoryAuthority.readStoreWorkEntitlementDenial,
    saveStoreWorkEntitlementDenial: directoryAuthority.saveStoreWorkEntitlementDenial,
    saveStoreWorkEntitlementProof: directoryAuthority.saveStoreWorkEntitlementProof,
    customerPaperPolicyAuthority: directoryAuthority.customerPaperPolicyAuthority,
    readCustomerPaperPolicy: directoryAuthority.readCustomerPaperPolicy,
    saveCustomerPaperPolicy: directoryAuthority.saveCustomerPaperPolicy,
    applyAutomaticDirectoryAuthority: directoryAuthority.applyAutomatic,
    staffEnrollmentStatus: staffEnrollment.status,
    approveStaffEnrollment: staffEnrollment.approve,
    completeStaffEnrollment: staffEnrollment.complete,
    cancelStaffEnrollment: staffEnrollment.cancel,
    approveStaffPinRecovery: pinRecovery.approve,
    completeStaffPinRecovery: pinRecovery.complete,
    cancelStaffPinRecovery: pinRecovery.cancel,
    recoverDirectorPin: directorPinRecovery.dispatch,
    getHeadquartersBootstrapStatus,
    bootstrapHeadquartersStaff,
    listStaffDirectory,
    issueMasterAuthGrantPair: masterActors.issue,
    renewMasterAuthGrant: masterActors.renew,
    revokeMasterAuthGrant: masterActors.revoke,
    listMasterAuthorDirectory: masterActors.authorDirectory,
    authenticateStaff,
    authenticateCentralEmail,
    authenticatePcLocalWork,
    authenticateCentralMobile,
    approveSignedInMobileAccount,
    setPcCurrentSessionReader,
    endMobileCentralSession,
    endMobileCentralStaffSessions,
    endMobileCentralOfflineSession,
    completeSocialStaffInstallation,
    endCentralEmailSession,
    pcEmailSessionStorage,
    pcLocalWorkStorage,
    pcAutomaticLoginStorage,
    pcRememberedWorkLoginStorage,
    createPairingReauthSession,
    createDeviceAdminReauthSession,
    verifySession,
    issuePairingCode,
    issuePairingCodeForAuthGrant,
    issueLanPairingCodeForAuthGrant,
    cancelPairingCode,
    invalidateLanPairingCode,
    getLanPairingCodeBinding,
    pairDevice,
    pairDeviceByOffer,
    recoverDeviceByOffer,
    getDeviceRecoveryState,
    isRecoveryRegisteredDevice,
    registerTrustedDesktopDevice,
    revokeDevice,
    getDeviceSecurityState,
    getDeviceAuthorizationBinding,
    manageStaffPrivateAccess,
    resumeStaffPrivateAuthorization,
    verifyStaffPrivateGrant,
    verifyFieldCreditGrant,
    hasStaffPrivateAccess,
    customerTerminalPcContext,
    customerStandbyPcContext,
    customerLobbyPcContext,
    localFieldEnrollment,
    listCustomerRequestKnownDevices,
    legacyWorkspaceRecipients,
    acquireStoreDeviceLease,
    renewStoreDeviceLease,
    readStoreDeviceUsageStatus,
    releaseStoreDeviceLease,
    listRemoteSyncRequestDevices,
    createRemoteSyncRequest,
    getPendingRemoteSyncRequests,
    verifyRemoteSyncRequest,
    recordRemoteSyncRequestOffer,
    recordRemoteSyncRequestPush,
    reportRemoteSyncRequestProgress,
    issueAuthGrant,
    issueSyncGrantPair,
    issueOfflineAuthorEntitlement,
    resumeOfflineAuthorization,
    verifyAuthGrant,
    verifyRetainedSessionGrant,
    verifyAttributionGrant,
    verifyOfflineAuthorEntitlement,
    verifySignedRequest,
    getStaffSecurityState,
    administratorIdentityLocalContext,
    administratorIdentityJournal,
    administratorDirectorBinding: input => directoryAuthority.directorRecoveryContext(input, input.staffId),
    listAuditEvents,
    getDiagnostics,
    close: () => db.close(),
  };
}
