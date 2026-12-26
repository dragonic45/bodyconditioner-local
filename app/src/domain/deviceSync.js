import {
  CUSTOMER_WORKSPACE_STORE_NAME,
  validateCustomerWorkspacePayload,
} from "./customerWorkspaceSync.js";

import { DEVICE_SYNC_CONTRACT_VERSION } from "./deviceSyncVersion.js";
export { DEVICE_SYNC_CONTRACT_VERSION };
export const DEVICE_SYNC_DEMO_REALM_PREFIX = "demo-";
export const DEVICE_SYNC_ALLOWED_STORES = Object.freeze(["programs", CUSTOMER_WORKSPACE_STORE_NAME]);
export const DEVICE_SYNC_CLOUD_ALLOWED_STORES = Object.freeze(["programs"]);
export const DEVICE_SYNC_OPERATION_TYPES = Object.freeze(["upsert", "delete", "append"]);
export const DEVICE_SYNC_OPERATION_STATUSES = Object.freeze([
  "pending",
  "failed",
  "acked",
  "conflict",
  "rejected",
]);

export const DEVICE_SYNC_SAFETY_BOUNDARY = Object.freeze({
  mode: "synthetic_localhost_only",
  syntheticDataOnly: true,
  realCustomerDataAllowed: false,
  encryptedAtRest: false,
  automaticNetworkSyncEnabled: false,
  localhostOnly: true,
  minimumHubAllowlist: DEVICE_SYNC_ALLOWED_STORES,
  notice: "합성 데이터·localhost 기술 검증 전용입니다. 실고객 데이터와 LAN 운영에 사용할 수 없습니다.",
});

export const PAIRED_SYNTHETIC_TLS_TRANSPORT = "paired_synthetic_tls";
export const CLOUD_SYNTHETIC_HTTPS_TRANSPORT = "cloud_synthetic_https";

export const DEVICE_SYNC_CLOUD_SAFETY_BOUNDARY = Object.freeze({
  mode: "synthetic_cloud_only",
  syntheticDataOnly: true,
  realCustomerDataAllowed: false,
  encryptedAtRest: false,
  automaticNetworkSyncEnabled: true,
  httpsOnly: true,
  managedEndpointOnly: true,
  minimumHubAllowlist: DEVICE_SYNC_CLOUD_ALLOWED_STORES,
  notice: "합성 프로그램의 클라우드 연결 검증 전용입니다. 실고객 데이터는 전송할 수 없습니다.",
});

export const DEVICE_SYNC_ERROR_CODES = Object.freeze({
  INVALID_ENVELOPE: "INVALID_ENVELOPE",
  UNKNOWN_FIELD: "UNKNOWN_FIELD",
  INVALID_CONTRACT_VERSION: "INVALID_CONTRACT_VERSION",
  INVALID_REALM: "INVALID_REALM",
  INVALID_OPERATION_ID: "INVALID_OPERATION_ID",
  INVALID_DEVICE: "INVALID_DEVICE",
  INVALID_ACTOR_GRANT: "INVALID_ACTOR_GRANT",
  INVALID_TRANSACTION: "INVALID_TRANSACTION",
  STORE_NOT_ALLOWED: "STORE_NOT_ALLOWED",
  OPERATION_NOT_ALLOWED: "OPERATION_NOT_ALLOWED",
  INVALID_REVISION: "INVALID_REVISION",
  INVALID_TOMBSTONE: "INVALID_TOMBSTONE",
  INVALID_PAYLOAD: "INVALID_PAYLOAD",
  INVALID_PAYLOAD_HASH: "INVALID_PAYLOAD_HASH",
  PAYLOAD_HASH_MISMATCH: "PAYLOAD_HASH_MISMATCH",
  UNSIGNED_SYNTHETIC_ONLY: "UNSIGNED_SYNTHETIC_ONLY",
  OPERATION_ID_REUSED: "OPERATION_ID_REUSED",
  OPERATION_IMMUTABLE_MISMATCH: "OPERATION_IMMUTABLE_MISMATCH",
  OPERATION_NOT_FOUND: "OPERATION_NOT_FOUND",
  INVALID_ACK: "INVALID_ACK",
  AUTH_REQUIRED: "AUTH_REQUIRED",
  TRANSPORT_REQUIRED: "TRANSPORT_REQUIRED",
});

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PAYLOAD_HASH_PATTERN = /^sha256:[A-Za-z0-9_-]{43}$/;
const ENVELOPE_FIELDS = new Set([
  "contractVersion",
  "realmId",
  "operationId",
  "deviceId",
  "deviceSeq",
  "actorId",
  "authGrantId",
  "transactionId",
  "transactionIndex",
  "transactionSize",
  "storeName",
  "recordId",
  "operation",
  "baseRevision",
  "clientRevision",
  "serverSeq",
  "tombstone",
  "payload",
  "payloadHash",
  "operationSignature",
  "createdAtClient",
]);

const STORE_POLICIES = Object.freeze({
  programs: Object.freeze({
    operations: Object.freeze(["upsert", "delete"]),
    syntheticPayloadRequired: true,
  }),
  [CUSTOMER_WORKSPACE_STORE_NAME]: Object.freeze({
    operations: Object.freeze(["upsert"]),
    syntheticPayloadRequired: true,
    aggregateCustomerRequired: true,
  }),
});

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalizeValue(value, ancestors) {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("JSON 숫자는 유한해야 합니다.");
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (["undefined", "function", "symbol", "bigint"].includes(typeof value)) {
    throw new TypeError(`지원하지 않는 JSON 값입니다: ${typeof value}`);
  }
  if (ancestors.has(value)) throw new TypeError("순환 JSON 구조는 허용하지 않습니다.");

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const items = [];
      for (let index = 0; index < value.length; index += 1) {
        if (!Object.prototype.hasOwnProperty.call(value, index)) {
          throw new TypeError("희소 배열은 허용하지 않습니다.");
        }
        items.push(canonicalizeValue(value[index], ancestors));
      }
      return `[${items.join(",")}]`;
    }
    if (!isPlainObject(value)) throw new TypeError("일반 JSON 객체만 허용합니다.");
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new TypeError("Symbol 속성은 허용하지 않습니다.");
    }
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalizeValue(value[key], ancestors)}`);
    return `{${entries.join(",")}}`;
  } finally {
    ancestors.delete(value);
  }
}

export function canonicalizeJson(value) {
  return canonicalizeValue(value, new Set());
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return globalThis.btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

function requireWebCrypto(cryptoImpl = globalThis.crypto) {
  if (!cryptoImpl?.subtle || typeof cryptoImpl.getRandomValues !== "function") {
    throw new Error("WebCrypto를 사용할 수 없습니다.");
  }
  return cryptoImpl;
}

export async function sha256Base64Url(value, cryptoImpl = globalThis.crypto) {
  const cryptoApi = requireWebCrypto(cryptoImpl);
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await cryptoApi.subtle.digest("SHA-256", bytes);
  return bytesToBase64Url(new Uint8Array(digest));
}

export function buildPayloadHashInput(envelope = {}) {
  return {
    storeName: envelope.storeName,
    recordId: envelope.recordId,
    operation: envelope.operation,
    tombstone: envelope.tombstone,
    payload: envelope.payload,
  };
}

export async function computePayloadHash(envelope, cryptoImpl = globalThis.crypto) {
  const canonical = canonicalizeJson(buildPayloadHashInput(envelope));
  return `sha256:${await sha256Base64Url(canonical, cryptoImpl)}`;
}

export async function computeOperationFingerprint(envelope, cryptoImpl = globalThis.crypto) {
  const immutableEnvelope = {};
  for (const field of ENVELOPE_FIELDS) {
    if (field === "serverSeq") continue;
    immutableEnvelope[field] = envelope[field] ?? null;
  }
  return `sha256:${await sha256Base64Url(canonicalizeJson(immutableEnvelope), cryptoImpl)}`;
}

export function createOperationId(cryptoImpl = globalThis.crypto) {
  const cryptoApi = requireWebCrypto(cryptoImpl);
  if (typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function addIssue(issues, code, field, message) {
  issues.push({ code, field, message });
}

function validatePayload(envelope, issues) {
  const policy = STORE_POLICIES[envelope.storeName];
  try {
    canonicalizeJson(envelope.payload);
  } catch (error) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "payload", error.message);
    return;
  }
  if (!isPlainObject(envelope.payload)) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "payload", "payload는 JSON 객체여야 합니다.");
    return;
  }
  if (String(envelope.payload.id ?? "") !== String(envelope.recordId ?? "")) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "payload.id", "payload.id와 recordId가 일치해야 합니다.");
  }
  if (policy?.syntheticPayloadRequired && envelope.payload.synthetic !== true) {
    addIssue(
      issues,
      DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD,
      "payload.synthetic",
      DEVICE_SYNC_SAFETY_BOUNDARY.notice,
    );
  }
  if (policy?.aggregateCustomerRequired) {
    const result = validateCustomerWorkspacePayload(envelope.payload);
    for (const error of result.errors) {
      addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, error.field, error.message);
    }
  }
  if (envelope.operation === "upsert" && !String(envelope.payload.name ?? "").trim()) {
    if (envelope.storeName === "programs") {
      addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "payload.name", "합성 프로그램 이름이 필요합니다.");
    }
  }
}

export function validateSyncEnvelope(envelope, {
  allowAssignedServerSeq = false,
  allowedStores = DEVICE_SYNC_ALLOWED_STORES,
} = {}) {
  const issues = [];
  if (!isPlainObject(envelope)) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_ENVELOPE, null, "동기화 봉투는 객체여야 합니다.");
    return { valid: false, errors: issues, value: null };
  }

  for (const field of Object.keys(envelope)) {
    if (!ENVELOPE_FIELDS.has(field)) {
      addIssue(issues, DEVICE_SYNC_ERROR_CODES.UNKNOWN_FIELD, field, `알 수 없는 봉투 필드입니다: ${field}`);
    }
  }
  if (envelope.contractVersion !== DEVICE_SYNC_CONTRACT_VERSION) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_CONTRACT_VERSION, "contractVersion", "지원하지 않는 동기화 계약 버전입니다.");
  }
  if (typeof envelope.realmId !== "string" || !envelope.realmId.startsWith(DEVICE_SYNC_DEMO_REALM_PREFIX)) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_REALM, "realmId", DEVICE_SYNC_SAFETY_BOUNDARY.notice);
  }
  if (!UUID_V4_PATTERN.test(String(envelope.operationId ?? ""))) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_OPERATION_ID, "operationId", "operationId는 UUID v4여야 합니다.");
  }
  if (!String(envelope.deviceId ?? "").trim() || !Number.isSafeInteger(envelope.deviceSeq) || envelope.deviceSeq < 1) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_DEVICE, "deviceId", "deviceId와 1 이상의 deviceSeq가 필요합니다.");
  }
  if (!String(envelope.actorId ?? "").trim() || !String(envelope.authGrantId ?? "").trim()) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_ACTOR_GRANT, "authGrantId", "합성 행위자와 grant 식별자가 필요합니다.");
  }
  if (
    !UUID_V4_PATTERN.test(String(envelope.transactionId ?? ""))
    || !Number.isSafeInteger(envelope.transactionSize)
    || envelope.transactionSize < 1
    || !Number.isSafeInteger(envelope.transactionIndex)
    || envelope.transactionIndex < 0
    || envelope.transactionIndex >= envelope.transactionSize
  ) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_TRANSACTION, "transactionId", "올바른 transaction 묶음 정보가 필요합니다.");
  }
  if (!allowedStores.includes(envelope.storeName) || !STORE_POLICIES[envelope.storeName]) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.STORE_NOT_ALLOWED, "storeName", `허용되지 않은 저장소입니다: ${envelope.storeName}`);
  } else if (!STORE_POLICIES[envelope.storeName].operations.includes(envelope.operation)) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.OPERATION_NOT_ALLOWED, "operation", `해당 저장소에서 허용되지 않은 연산입니다: ${envelope.operation}`);
  }
  if (!String(envelope.recordId ?? "").trim()) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "recordId", "recordId가 필요합니다.");
  }
  if (!DEVICE_SYNC_OPERATION_TYPES.includes(envelope.operation)) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.OPERATION_NOT_ALLOWED, "operation", "지원하지 않는 연산입니다.");
  }
  if (
    !Number.isSafeInteger(envelope.baseRevision)
    || envelope.baseRevision < 0
    || !Number.isSafeInteger(envelope.clientRevision)
    || envelope.clientRevision < 1
  ) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_REVISION, "baseRevision", "revision은 안전한 0 이상의 정수여야 합니다.");
  }
  const serverSeqValid = allowAssignedServerSeq
    ? Number.isSafeInteger(envelope.serverSeq) && envelope.serverSeq > 0
    : envelope.serverSeq === null;
  if (!serverSeqValid) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_REVISION, "serverSeq", "push 전 serverSeq는 null이어야 합니다.");
  }
  if (typeof envelope.tombstone !== "boolean" || (envelope.operation === "delete") !== envelope.tombstone) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_TOMBSTONE, "tombstone", "delete와 tombstone 값이 일치해야 합니다.");
  }
  if (!PAYLOAD_HASH_PATTERN.test(String(envelope.payloadHash ?? ""))) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD_HASH, "payloadHash", "payloadHash 형식이 올바르지 않습니다.");
  }
  if (envelope.operationSignature !== null) {
    addIssue(
      issues,
      DEVICE_SYNC_ERROR_CODES.UNSIGNED_SYNTHETIC_ONLY,
      "operationSignature",
      "1차 localhost 슬라이스는 장치 서명을 검증하지 않으므로 null만 허용합니다.",
    );
  }
  if (!Number.isFinite(Date.parse(envelope.createdAtClient))) {
    addIssue(issues, DEVICE_SYNC_ERROR_CODES.INVALID_ENVELOPE, "createdAtClient", "유효한 ISO 시각이 필요합니다.");
  }
  validatePayload(envelope, issues);

  return {
    valid: issues.length === 0,
    errors: issues,
    value: issues.length === 0 ? structuredClone(envelope) : null,
  };
}

export class DeviceSyncValidationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "DeviceSyncValidationError";
    this.code = code;
    this.details = details;
  }
}

export async function assertValidSyncEnvelope(envelope, options = {}) {
  const result = validateSyncEnvelope(envelope, options);
  if (!result.valid) {
    const [first] = result.errors;
    throw new DeviceSyncValidationError(
      first?.code ?? DEVICE_SYNC_ERROR_CODES.INVALID_ENVELOPE,
      first?.message ?? "동기화 봉투가 올바르지 않습니다.",
      { errors: result.errors },
    );
  }
  const expectedHash = await computePayloadHash(result.value, options.cryptoImpl);
  if (expectedHash !== result.value.payloadHash) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.PAYLOAD_HASH_MISMATCH,
      "payloadHash가 canonical payload와 일치하지 않습니다.",
      { expectedHash, receivedHash: result.value.payloadHash },
    );
  }
  return result.value;
}

export async function createSyncOperation(input = {}, {
  cryptoImpl = globalThis.crypto,
  now = new Date(),
  operationId = null,
} = {}) {
  const id = operationId ?? createOperationId(cryptoImpl);
  const createdAtClient = typeof now === "string" ? now : now.toISOString();
  const operation = input.operation ?? "upsert";
  const envelope = {
    contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
    realmId: input.realmId ?? "demo-localhost",
    operationId: id,
    deviceId: input.deviceId ?? "demo-device",
    deviceSeq: input.deviceSeq ?? 1,
    actorId: input.actorId ?? "synthetic-operator",
    authGrantId: input.authGrantId ?? "synthetic-localhost",
    transactionId: input.transactionId ?? id,
    transactionIndex: input.transactionIndex ?? 0,
    transactionSize: input.transactionSize ?? 1,
    storeName: input.storeName ?? "programs",
    recordId: String(input.recordId ?? input.payload?.id ?? ""),
    operation,
    baseRevision: input.baseRevision ?? 0,
    clientRevision: input.clientRevision ?? 1,
    serverSeq: null,
    tombstone: operation === "delete",
    payload: structuredClone(input.payload ?? {}),
    payloadHash: "",
    operationSignature: null,
    createdAtClient,
  };
  envelope.payloadHash = await computePayloadHash(envelope, cryptoImpl);
  return assertValidSyncEnvelope(envelope, { cryptoImpl });
}

export function buildDeviceSyncSummary({
  localStorageState = "ready",
  hubConfigured = false,
  hubState = hubConfigured ? "offline" : "unconfigured",
  pendingCount = 0,
  failedCount = 0,
  conflictCount = 0,
  legacyBlockedCount = 0,
  lastSuccessfulSyncAt = null,
  lastWriteAt = null,
  capturedAt = new Date().toISOString(),
} = {}) {
  const normalized = {
    pendingCount: Math.max(0, Number(pendingCount) || 0),
    failedCount: Math.max(0, Number(failedCount) || 0),
    conflictCount: Math.max(0, Number(conflictCount) || 0),
    legacyBlockedCount: Math.max(0, Number(legacyBlockedCount) || 0),
  };
  let overallState = "preparing";
  if (localStorageState === "preparing") overallState = "preparing";
  else if (localStorageState === "error") overallState = "local_error";
  else if (normalized.conflictCount > 0) overallState = "conflict";
  else if (normalized.failedCount > 0) overallState = "failed";
  else if (normalized.legacyBlockedCount > 0) overallState = "legacy_blocked";
  else if (normalized.pendingCount > 0) overallState = "pending";
  else if (!hubConfigured) overallState = "unpaired";
  else if (hubState !== "online") overallState = "hub_offline";
  else if (lastSuccessfulSyncAt) overallState = "synced";
  else overallState = "pending";

  const synced = Boolean(
    hubConfigured
    && hubState === "online"
    && lastSuccessfulSyncAt
    && normalized.pendingCount === 0
    && normalized.failedCount === 0
    && normalized.conflictCount === 0
    && normalized.legacyBlockedCount === 0,
  );

  return {
    overallState,
    localStorageState,
    localSaveState: localStorageState === "ready" ? "available" : localStorageState,
    hubState,
    hubConfigured: Boolean(hubConfigured),
    lastSuccessfulSyncAt,
    lastWriteAt,
    ...normalized,
    legacyState: normalized.legacyBlockedCount > 0 ? "blocked_legacy" : "clear",
    synced,
    backupAttentionRequired: false,
    capturedAt,
    safetyBoundary: DEVICE_SYNC_SAFETY_BOUNDARY,
  };
}
