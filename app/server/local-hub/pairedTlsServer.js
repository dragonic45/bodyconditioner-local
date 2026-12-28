import { Buffer } from "node:buffer";
import { chartLiveRelay } from './chartLiveRelay.js';
import { CHART_LIVE_PATH } from '../../src/domain/chartLive.js';
import { createHash, X509Certificate } from "node:crypto";
import { createServer } from "node:https";
import { isIP } from "node:net";
import { createAuthenticatedSyncAdapter } from "./authenticatedSyncAdapter.js";
import { createAndroidPackageService } from "./androidPackageService.js";
import { DEVICE_SYNC_CONTRACT_VERSION } from "../../src/domain/deviceSyncVersion.js";
import { CUSTOMER_WORKSPACE_VERSION } from "../../src/domain/customerWorkspaceVersion.js";
import { AUDIO_ERROR_CODES, AudioStoreError } from "./audioStore.js";
import { LanApprovalError } from "./lanApprovalSession.js";
import { BENEFIT_SYNC_PATHS, BENEFIT_SYNC_REQUEST_MAX_BYTES } from "../../src/domain/benefitSyncProtocol.js";
import { APPOINTMENT_SYNC_PATH, APPOINTMENT_REQUEST_MAX_BYTES } from "../../src/domain/appointmentSyncProtocol.js";
import { CLOSE_REQUEST_PATH, CLOSE_REQUEST_MAX_BYTES } from "../../src/domain/closeRequestProtocol.js";
import { CUSTOMER_SIGNATURE_PATH, CUSTOMER_SIGNATURE_REQUEST_MAX_BYTES, CustomerSignatureError } from "../../src/domain/customerSignatures.js";
import { customerSignatureEnvelope, requireCustomerSignaturePhone } from "./customerSignatureRuntime.js";
import { STORE_TRIAL_PATH, validateStoreTrialRequest } from "../../src/domain/storeTrial.js";
import { STORE_PLAN_PATH, validateStorePlanRequest } from "../../src/domain/storePlanGrant.js";
import { STORE_DEVICE_USAGE_STATUS_PATH, validateStoreDeviceUsageStatusRequest } from "../../src/domain/storeUsage.js";
import {
  STORE_DEVICE_LEASE_RELEASE_PATH,
  STORE_DEVICE_LEASE_RENEW_PATH,
  STORE_WORK_ENTITLEMENT_PATH,
  validateStoreDeviceLeaseReleaseRequest,
  validateStoreDeviceLeaseRenewRequest,
  validateStoreWorkEntitlementRequest,
} from "../../src/domain/storeWorkEntitlement.js";
import {
  MOBILE_WORKROOM_ERROR_CODES,
  assertValidMobileWorkroomOperation,
} from "../../src/domain/mobileWorkroom.js";
import {
  SYNTHETIC_SECURITY_ERROR_CODES,
  SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
  SyntheticSecurityError,
  computePublicKeyFingerprint,
} from "./syntheticSecurityStore.js";

import { STAFF_RELAY_ACCESS_PATH } from './staffHttpsRelay.js';

export const PAIRED_TLS_MAX_REQUEST_BYTES = 1024 * 1024;
export const STAFF_PRIVATE_PORT = 43204;
const STAFF_PRIVATE_RESUME = "/auth/v1/staff-private-resume";
const STAFF_PRIVATE_STATUS = "/staff-private/v1/status";
const STAFF_PRIVATE_PATHS = new Set([
  STAFF_PRIVATE_RESUME, STAFF_PRIVATE_STATUS, "/sync/v1/push", "/sync/v1/pull", "/edit/v1/session",
  CHART_LIVE_PATH, APPOINTMENT_SYNC_PATH, BENEFIT_SYNC_PATHS.snapshot, BENEFIT_SYNC_PATHS.pull, BENEFIT_SYNC_PATHS.push,
]);
export const PAIRED_TLS_MAX_RESPONSE_BYTES = 1024 * 1024;
export const EMERGENCY_FILE_MAX_BYTES = 256 * 1024;
export const PAIRING_BOOTSTRAP_PREFIX = "bc-pair-v1.";
export const PAIRING_BOOTSTRAP_TYPE = "body-conditioner.synthetic-paired-tls-bootstrap";
export const COMPACT_PAIRING_BOOTSTRAP_PREFIX = "bc-pair-v2.";
export const COMPACT_PAIRING_BOOTSTRAP_VERSION = 2;
export const PAIRED_TLS_ERROR_CODES = Object.freeze({
  INVALID_HOST: "INVALID_HOST",
  INVALID_REQUEST: "INVALID_REQUEST",
  REQUEST_TOO_LARGE: "REQUEST_TOO_LARGE",
  RESPONSE_TOO_LARGE: "RESPONSE_TOO_LARGE",
  INVALID_JSON: "INVALID_JSON",
  NOT_FOUND: "NOT_FOUND",
  SYNTHETIC_ONLY: "SYNTHETIC_ONLY",
});
export const PAIRED_TLS_SAFETY_BOUNDARY = Object.freeze({
  ...SYNTHETIC_SECURITY_SAFETY_BOUNDARY,
  mode: "paired_synthetic_tls_hub",
  lanEnabled: true,
  tlsEnabled: true,
  syntheticDataOnly: true,
  realCustomerDataAllowed: false,
  productionReady: false,
  warning: "쌍으로 묶인 시험용 TLS 허브입니다. demo Realm과 합성 프로그램 데이터만 허용합니다.",
});

class PairedTlsRequestError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = "PairedTlsRequestError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function editSessionRequestFromVerifiedBody(body) {
  if (!Object.hasOwn(body, "request")) return body;
  // Installed Android signs an outer identity/grant envelope and a nested
  // resource request. Unwrap only after signature + grant verification; never
  // let request fields supply or override the authenticated holder identity.
  const envelopeKeys = new Set(["contractVersion", "realmId", "deviceId", "storeId",
    "requestAuthGrantId", "requestActorId", "request", "syntheticDataOnly", "realCustomerDataAllowed"]);
  const requestKeys = new Set(["action", "customerId", "recordKind", "recordId",
    "leaseId", "generation", "acknowledgedOperationId"]);
  const request = body.request;
  if (body.contractVersion !== 1 || body.syntheticDataOnly !== true || body.realCustomerDataAllowed !== false
    || !request || typeof request !== "object" || Array.isArray(request)
    || Object.keys(body).some(key => !envelopeKeys.has(key))
    || Object.keys(request).some(key => !requestKeys.has(key))) {
    throw new PairedTlsRequestError(PAIRED_TLS_ERROR_CODES.INVALID_REQUEST, "편집 요청 형식이 올바르지 않습니다.");
  }
  return request;
}

function sha256Base64url(value) {
  return `sha256:${createHash("sha256").update(value).digest("base64url")}`;
}

function compactSha256Digest(value) {
  return String(value ?? "").replace(/^sha256:/, "");
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex").toUpperCase().match(/.{1,2}/g).join(":");
}

function assertAllowedHost(host) {
  const value = String(host ?? "").trim();
  if (isIP(value) !== 4) {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_HOST,
      "TLS 허브 host는 정확한 IPv4 주소여야 합니다.",
    );
  }
  const octets = value.split(".").map((part) => Number(part));
  const allowed = value === "127.0.0.1"
    || octets[0] === 10
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168);
  if (!allowed || value === "0.0.0.0") {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_HOST,
      "TLS 허브는 127.0.0.1 또는 RFC1918 사설 IPv4에만 bind할 수 있습니다.",
    );
  }
  return value;
}

function normalizeRealmId(realmId) {
  const value = String(realmId ?? "").trim();
  if (!value.startsWith("demo-")) {
    throw new SyntheticSecurityError(
      SYNTHETIC_SECURITY_ERROR_CODES.REALM_MISMATCH,
      PAIRED_TLS_SAFETY_BOUNDARY.warning,
    );
  }
  return value;
}

function parseCertificate(certPem) {
  const certificate = new X509Certificate(certPem);
  const der = certificate.raw;
  const publicKeyDer = certificate.publicKey.export({ type: "spki", format: "der" });
  return {
    certificate,
    der,
    certDerBase64: der.toString("base64"),
    certificateSha256: `sha256:${sha256Hex(der)}`,
    spkiSha256: sha256Base64url(publicKeyDer),
  };
}

function base64urlJson(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function expiryEpochSeconds(expiresAt) {
  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs)) return NaN;
  return Math.floor(expiresAtMs / 1_000);
}

function clockIso(clock) {
  const value = typeof clock === "function" ? clock() : clock;
  const timestamp = value instanceof Date ? value.getTime() : Date.parse(String(value));
  if (!Number.isFinite(timestamp)) throw new TypeError("paired TLS clock must return a valid date");
  return new Date(timestamp).toISOString();
}

export function createPairingBootstrapPayload({
  offer,
  pairingCode,
  hubSpkiSha256,
  expiresAt,
} = {}) {
  const rawOffer = String(offer ?? "").trim();
  const code = String(pairingCode ?? "").trim();
  const spki = String(hubSpkiSha256 ?? "").trim();
  const expiry = String(expiresAt ?? "").trim();

  if (!rawOffer || !/^\d{8}$/.test(code) || !spki || Number.isNaN(Date.parse(expiry))) {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
      "QR 페어링 payload를 만들 수 없습니다.",
    );
  }

  return `${PAIRING_BOOTSTRAP_PREFIX}${base64urlJson({
    version: 1,
    type: PAIRING_BOOTSTRAP_TYPE,
    offer: rawOffer,
    pairingCode: code,
    hubSpkiSha256: spki,
    expiresAt: expiry,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  })}`;
}

export function createCompactPairingBootstrapPayload({
  endpoint,
  realmId,
  hubSpkiSha256,
  codeId,
  pairingCode,
  expiresAt,
} = {}) {
  const normalizedEndpoint = String(endpoint ?? "").trim();
  const normalizedRealmId = normalizeRealmId(realmId);
  const spkiDigest = compactSha256Digest(hubSpkiSha256).trim();
  const normalizedCodeId = String(codeId ?? "").trim();
  const code = String(pairingCode ?? "").trim();
  const expiry = expiryEpochSeconds(expiresAt);

  if (
    !normalizedEndpoint
    || !spkiDigest
    || !normalizedCodeId
    || !/^\d{8}$/.test(code)
    || !Number.isFinite(expiry)
  ) {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
      "compact QR 페어링 payload를 만들 수 없습니다.",
    );
  }

  return `${COMPACT_PAIRING_BOOTSTRAP_PREFIX}${base64urlJson({
    v: COMPACT_PAIRING_BOOTSTRAP_VERSION,
    e: normalizedEndpoint,
    r: normalizedRealmId,
    s: spkiDigest,
    i: normalizedCodeId,
    c: code,
    x: expiry,
    d: 1,
  })}`;
}

function parseOffer(offer) {
  try {
    const decoded = JSON.parse(Buffer.from(String(offer ?? ""), "base64url").toString("utf8"));
    if (!decoded || decoded.version !== 1) {
      throw new Error("unsupported offer");
    }
    return decoded;
  } catch {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
      "페어링 offer 형식이 올바르지 않습니다.",
    );
  }
}

function getTextField(body, ...fields) {
  for (const field of fields) {
    const value = body?.[field];
    if (value !== undefined && value !== null) {
      return String(value).trim();
    }
  }
  return "";
}

function requireAnyTextField(body, ...fields) {
  const value = getTextField(body, ...fields);
  if (!value) {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
      `${fields[0]}가 필요합니다.`,
    );
  }
  return value;
}

function assertCompactPairingRegistrationFields(body) {
  const allowed = new Set([
    "version",
    "endpoint",
    "realmId",
    "hubSpkiSha256",
    "codeId",
    "pairingCode",
    "expiresAt",
    "syntheticDataOnly",
    "realCustomerDataAllowed",
    "publicKeyPem",
    "platform",
    "name",
    "deviceId",
  ]);
  for (const field of Object.keys(body ?? {})) {
    if (!allowed.has(field)) {
      throw new PairedTlsRequestError(
        PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
        "compact 페어링 payload에 허용되지 않는 필드가 있습니다.",
      );
    }
  }
}

function readCompactPairingRegistration(body) {
  assertCompactPairingRegistrationFields(body);
  if (
    body?.version !== COMPACT_PAIRING_BOOTSTRAP_VERSION
    || body?.syntheticDataOnly !== true
    || body?.realCustomerDataAllowed !== false
  ) {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
      "compact 페어링 payload가 올바르지 않습니다.",
    );
  }
  return {
    endpoint: requireTextField(body, "endpoint"),
    realmId: requireTextField(body, "realmId"),
    spkiSha256: requireTextField(body, "hubSpkiSha256"),
    codeId: requireTextField(body, "codeId"),
    pairingCode: requireTextField(body, "pairingCode"),
    expiresAt: requireTextField(body, "expiresAt"),
  };
}

function readRecoveryRegistration(body) {
  const allowed = new Set([
    "version", "endpoint", "realmId", "hubSpkiSha256", "codeId", "pairingCode",
    "expiresAt", "syntheticDataOnly", "realCustomerDataAllowed", "publicKeyPem",
    "platform", "name", "deviceId", "proof", "proofSignature",
  ]);
  for (const field of Object.keys(body ?? {})) {
    if (!allowed.has(field)) throw new PairedTlsRequestError(PAIRED_TLS_ERROR_CODES.INVALID_REQUEST, "복구 등록 payload에 허용되지 않는 필드가 있습니다.");
  }
  if (body?.version !== 1 || body?.syntheticDataOnly !== true || body?.realCustomerDataAllowed !== false) {
    throw new PairedTlsRequestError(PAIRED_TLS_ERROR_CODES.INVALID_REQUEST, "복구 등록 payload가 올바르지 않습니다.");
  }
  return {
    endpoint: requireTextField(body, "endpoint"),
    realmId: requireTextField(body, "realmId"),
    spkiSha256: requireTextField(body, "hubSpkiSha256"),
    codeId: requireTextField(body, "codeId"),
    pairingCode: requireTextField(body, "pairingCode"),
    expiresAt: requireTextField(body, "expiresAt"),
    deviceId: requireTextField(body, "deviceId"),
  };
}

function publicError(error) {
  const errorCode = error?.code ?? error?.errorCode ?? PAIRED_TLS_ERROR_CODES.INVALID_REQUEST;
  const canExposeMessage = error instanceof PairedTlsRequestError
    || error instanceof SyntheticSecurityError
    || Object.values(SYNTHETIC_SECURITY_ERROR_CODES).includes(errorCode)
    || Object.values(PAIRED_TLS_ERROR_CODES).includes(errorCode)
    || error instanceof AudioStoreError
    || error instanceof LanApprovalError
    || error instanceof CustomerSignatureError
    || Object.values(AUDIO_ERROR_CODES).includes(errorCode);
  return {
    ok: false,
    errorCode,
    message: canExposeMessage && error?.message ? error.message : "요청을 처리하지 못했습니다.",
  };
}

function statusForError(error) {
  const errorCode = error?.code ?? error?.errorCode;
  if (error?.statusCode) return error.statusCode;
  if (errorCode === PAIRED_TLS_ERROR_CODES.REQUEST_TOO_LARGE) return 413;
  if (errorCode === PAIRED_TLS_ERROR_CODES.RESPONSE_TOO_LARGE) return 413;
  if (errorCode === AUDIO_ERROR_CODES.AUDIO_CHUNK_TOO_LARGE || errorCode === AUDIO_ERROR_CODES.AUDIO_SEGMENT_TOO_LARGE) return 413;
  if (errorCode === PAIRED_TLS_ERROR_CODES.NOT_FOUND) return 404;
  if (
    errorCode === SYNTHETIC_SECURITY_ERROR_CODES.INVALID_PIN
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.PIN_LOCKED
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.INVALID_SESSION
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.SESSION_EXPIRED
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.SIGNATURE_INVALID
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.NONCE_REPLAY
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_REVOKED
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_NOT_FOUND
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.REQUEST_EXPIRED
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.AUTH_GRANT_EXPIRED
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.EMERGENCY_PROOF_INVALID
  ) {
    return 401;
  }
  if (errorCode === SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED) return 403;
  if (errorCode === AUDIO_ERROR_CODES.AUDIO_NOT_FOUND) return 404;
  if (errorCode === AUDIO_ERROR_CODES.AUDIO_UPLOAD_CONFLICT
    || errorCode === AUDIO_ERROR_CODES.AUDIO_IDENTITY_MISMATCH
    || errorCode === AUDIO_ERROR_CODES.AUDIO_INCOMPLETE
    || errorCode === AUDIO_ERROR_CODES.DELETE_NOT_ALLOWED
    || errorCode === AUDIO_ERROR_CODES.REVISION_CONFLICT
    || errorCode === AUDIO_ERROR_CODES.AUDIO_SCOPE_MISMATCH
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.AUTHOR_AUTHORIZATION_REVIEW_REQUIRED) return 409;
  if (errorCode === SYNTHETIC_SECURITY_ERROR_CODES.EMERGENCY_PROOF_REVIEW_REQUIRED) return 409;
  if (errorCode === SYNTHETIC_SECURITY_ERROR_CODES.REQUEST_NOT_YET_VALID) return 409;
  if (errorCode === SYNTHETIC_SECURITY_ERROR_CODES.EMERGENCY_PROVISIONING_UNAVAILABLE) return 503;
  if (errorCode === SYNTHETIC_SECURITY_ERROR_CODES.REALM_MISMATCH) return 409;
  return 400;
}

function writeJson(response, statusCode, body) {
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Body-Conditioner-Safety-Mode": PAIRED_TLS_SAFETY_BOUNDARY.mode,
    ...(statusCode === 413 ? { Connection: "close" } : {}),
  });
  response.end(payload);
}

function jsonByteLength(body) {
  return Buffer.byteLength(JSON.stringify(body), "utf8");
}

function boundedPullResult(result) {
  if (result?.ok === false || !Array.isArray(result?.changes)) return result;
  if (jsonByteLength(result) <= PAIRED_TLS_MAX_RESPONSE_BYTES) return result;

  for (let count = result.changes.length - 1; count >= 1; count -= 1) {
    const changes = result.changes.slice(0, count);
    const candidate = {
      ...result,
      changes,
      nextAfterServerSeq: Number(changes.at(-1)?.serverSeq ?? result.nextAfterServerSeq ?? 0) || 0,
      hasMore: true,
    };
    if (jsonByteLength(candidate) <= PAIRED_TLS_MAX_RESPONSE_BYTES) return candidate;
  }

  throw new PairedTlsRequestError(
    PAIRED_TLS_ERROR_CODES.RESPONSE_TOO_LARGE,
    "동기화 응답이 1 MiB를 넘었습니다. 더 작은 페이지로 다시 동기화해야 합니다.",
    413,
  );
}

async function readJsonBody(request, maximumBytes = PAIRED_TLS_MAX_REQUEST_BYTES) {
  const contentType = String(request.headers["content-type"] ?? "");
  if (!/^application\/json(?:\s*;\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+=(?:"[^"]*"|[!#$%&'*+\-.^_`|~0-9A-Za-z]+))*\s*$/i.test(contentType)) {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
      "JSON 요청만 허용됩니다.",
    );
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maximumBytes) {
      // Discard the rest without destroying the socket before the 413 can be
      // delivered. The response closes this oversized request's connection.
      request.resume();
      throw new PairedTlsRequestError(
        PAIRED_TLS_ERROR_CODES.REQUEST_TOO_LARGE,
        "요청 본문이 허용된 크기를 넘었습니다.",
        413,
      );
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_JSON,
      "올바른 JSON 요청이 아닙니다.",
    );
  }
}

function signedEnvelope(wrapper, path) {
  if (!wrapper || typeof wrapper !== "object" || Array.isArray(wrapper)) {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
      "signed wrapper가 필요합니다.",
    );
  }
  const request = wrapper.request;
  const body = wrapper.body;
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
      "signed request가 필요합니다.",
    );
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
      "signed body가 필요합니다.",
    );
  }
  return {
    ...request,
    method: "POST",
    path,
    body,
  };
}

function assertOk(result) {
  if (!result?.ok) {
    throw new PairedTlsRequestError(
      result?.errorCode ?? PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
      "합성 TLS 허브 요청이 거부되었습니다.",
      statusForError(result),
    );
  }
  return result;
}

function requireTextField(body, field) {
  const value = String(body?.[field] ?? "").trim();
  if (!value) {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
      `${field}가 필요합니다.`,
    );
  }
  return value;
}

function assertSyntheticSystem({ hub, securityStore }) {
  if (!hub?.push || !hub?.pull || hub.boundary?.syntheticDataOnly !== true) {
    throw new TypeError("합성 데이터 local hub 인스턴스가 필요합니다.");
  }
  if (
    typeof securityStore?.pairDeviceByOffer !== "function"
    || typeof securityStore?.recoverDeviceByOffer !== "function"
    || typeof securityStore?.verifySignedRequest !== "function"
    || typeof securityStore?.issueSyncGrantPair !== "function"
    || typeof securityStore?.issueOfflineAuthorEntitlement !== "function"
    || typeof securityStore?.resumeOfflineAuthorization !== "function"
  ) {
    throw new TypeError("합성 보안 저장소가 필요합니다.");
  }
  if (hub.realmId !== securityStore.realmId) {
    throw new SyntheticSecurityError(
      SYNTHETIC_SECURITY_ERROR_CODES.REALM_MISMATCH,
      "허브 Realm과 보안 Realm이 일치하지 않습니다.",
    );
  }
  normalizeRealmId(hub.realmId);
}

function pairingOfferFromIssuedCode({
  endpoint,
  realmId,
  cert,
  issued,
}) {
  const normalizedRealmId = normalizeRealmId(realmId);
  const certInfo = parseCertificate(cert);
  if (
    !issued?.ok
    || !String(issued.codeId ?? "").trim()
    || !/^\d{8}$/.test(String(issued.pairingCode ?? ""))
    || !Number.isFinite(Date.parse(String(issued.expiresAt ?? "")))
  ) {
    throw new TypeError("인증된 관리자가 발급한 pairing code가 필요합니다.");
  }
  const offerPayload = {
    version: 1,
    type: "body-conditioner.synthetic-paired-tls-offer",
    endpoint,
    realmId: normalizedRealmId,
    certDerBase64: certInfo.certDerBase64,
    certificateSha256: certInfo.certificateSha256,
    spkiSha256: certInfo.spkiSha256,
    codeId: issued.codeId,
    expiresAt: issued.expiresAt,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  };
  const encodedOffer = base64urlJson(offerPayload);
  const v1PairingBootstrap = createPairingBootstrapPayload({
    offer: encodedOffer,
    pairingCode: issued.pairingCode,
    hubSpkiSha256: certInfo.spkiSha256,
    expiresAt: issued.expiresAt,
  });
  const v2PairingBootstrap = createCompactPairingBootstrapPayload({
    endpoint,
    realmId: normalizedRealmId,
    hubSpkiSha256: certInfo.spkiSha256,
    codeId: issued.codeId,
    pairingCode: issued.pairingCode,
    expiresAt: issued.expiresAt,
  });
  return {
    ok: true,
    pairingCode: issued.pairingCode,
    codeId: issued.codeId,
    expiresAt: issued.expiresAt,
    offer: encodedOffer,
    pairingBootstrap: v2PairingBootstrap,
    pairingBootstrapV1: v1PairingBootstrap,
    pairingBootstrapV2: v2PairingBootstrap,
    offerPayload,
    certificate: {
      certificateSha256: certInfo.certificateSha256,
      spkiSha256: certInfo.spkiSha256,
    },
    safetyBoundary: PAIRED_TLS_SAFETY_BOUNDARY,
  };
}

export function createPairingOffer({
  endpoint,
  realmId,
  cert,
  securityStore,
  managerStaffId,
  managerPin,
} = {}) {
  const normalizedRealmId = normalizeRealmId(realmId ?? securityStore?.realmId);
  if (!securityStore?.createPairingReauthSession || !securityStore?.issuePairingCode) {
    throw new TypeError("pairing offer에는 securityStore가 필요합니다.");
  }
  return Promise.resolve(securityStore.createPairingReauthSession({
    staffId: managerStaffId,
    pin: managerPin,
  })).then((reauth) => {
    assertOk(reauth);
    const issued = assertOk(securityStore.issuePairingCode({
      sessionId: reauth.session.sessionId,
      token: reauth.session.token,
    }));
    return pairingOfferFromIssuedCode({
      endpoint,
      realmId: normalizedRealmId,
      cert,
      issued,
    });
  });
}

export async function startPairedSyntheticTlsServer({
  hub,
  securityStore,
  mobileWorkroomHub = null,
  host = "127.0.0.1",
  port = 0,
  key,
  cert,
  androidPackageDir,
  androidPackageService = createAndroidPackageService({ packageDir: androidPackageDir }),
  androidTrialPackageService = null,
  audioService = null,
  liveCaptionService = null,
  benefitService = null,
  appointmentService = null,
  closeRequestService = null,
  customerSignatureService = null,
  mobileCentralLoginExchange = null,
  storeTrialExchange = null,
  storePlanExchange = null,
  storeWorkEntitlementExchange = null,
  lanApprovalSession = null,
  staffRelaySettings = null,
  staffPrivateOnly = false,
  staffFieldEnabled = false,
  localAssigned = false,
  localFieldGroup = null,
  now = () => new Date(),
} = {}) {
  assertSyntheticSystem({ hub, securityStore });
  if (benefitService && benefitService.realmId !== hub.realmId) throw new TypeError("Benefit service Realm mismatch");
  if (customerSignatureService && customerSignatureService.realmId !== hub.realmId) throw new TypeError("Customer signature service Realm mismatch");
  const bindHost = assertAllowedHost(host);
  if (staffPrivateOnly && bindHost !== "127.0.0.1") throw new TypeError("Private staff ingress requires IPv4 loopback");
  const bindPort = Number(port);
  if (!Number.isInteger(bindPort) || bindPort < 0 || bindPort > 65_535) {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
      "port는 0부터 65535 사이의 정수여야 합니다.",
    );
  }
  if (!key || !cert) {
    throw new PairedTlsRequestError(
      PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
      "TLS key와 cert가 필요합니다.",
    );
  }

  const certInfo = parseCertificate(cert);
  securityStore.configureEmergencySigningIdentity?.({
    privateKeyPem: key,
    publicKeyPem: certInfo.certificate.publicKey.export({ type: "spki", format: "pem" }),
    hubSpkiSha256: certInfo.spkiSha256,
  });
  // The installed LAN listener, never the request, owns this policy.
  // Desktop writes use their own in-process adapter.
  if (localAssigned && (localAssigned !== true || staffFieldEnabled !== true || staffPrivateOnly)) {
    throw new TypeError("Invalid local staff transport");
  }
  const adapter = createAuthenticatedSyncAdapter({ hub, securityStore, assignedOnly: localAssigned });
  const fieldPath = localAssigned ? "/staff/v2/field" : "/staff/v1/field";
  if (localFieldGroup && (!localAssigned || localFieldGroup.closed)) throw new TypeError("Invalid field group");
  const staffField = localFieldGroup?.field ?? (staffFieldEnabled === true && !staffPrivateOnly
    ? (await import('./staffFieldAccess.js')).createStaffFieldAccess({
      hub, securityStore, now, localAssigned,
      isIdle(device) {
        try {
          return (!customerSignatureService || customerSignatureService.staffFieldIdle(device))
            && (!liveCaptionService || liveCaptionService.staffFieldIdle(device));
        } catch { return false; }
      },
    }) : null);
  // One field session across all shop NICs and the optional outbound connector.
  // The loopback listener does not have a route to the general LAN handler.
  if (localFieldGroup && !localFieldGroup.field) {
    localFieldGroup.field = staffField;
    if (localFieldGroup.configPath) {
      try {
        const { startLocalFieldRelay } = await import('./localFieldRelay.js');
        localFieldGroup.connector = await startLocalFieldRelay({
          configPath: localFieldGroup.configPath, tls: {key,cert},
          handle(signed) {
            if (localFieldGroup.closed || signed.path !== fieldPath || signed.method !== 'POST') {
              throw Object.assign(new Error('FIELD_ACCESS_DENIED'), {code:'FIELD_ACCESS_DENIED'});
            }
            assertOk(securityStore.verifySignedRequest(signed));
            return staffField.handle(signed.body, signed.deviceId, {remote:true});
          },
        });
      } catch {
        // Missing or broken outside transport must not block LAN work.
        console.warn('LOCAL_FIELD_RELAY_UNAVAILABLE');
      }
    }
  }
  let installedMobileWorkroomHub = mobileWorkroomHub;
  let endpoint = null;
  let nearbyPairingBootstrap = null;

  function staffProjection(staffId) {
    return securityStore.listStaffDirectory({ includeInactive: true })
      .find((staff) => staff.id === staffId || staff.staffId === staffId) ?? null;
  }

  function verifyAuthenticatedSession(wrapper, path) {
    const signed = signedEnvelope(wrapper, path);
    assertOk(securityStore.verifySignedRequest(signed));
    const body = signed.body;
    if (body.realmId !== hub.realmId || body.deviceId !== signed.deviceId) {
      throw new PairedTlsRequestError(
        SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH,
        "요청 장치와 signed request 장치가 일치하지 않습니다.",
        401,
      );
    }
    const grant = verifyCurrentAuthenticatedGrant(body);
    return { signed, body, grant };
  }

  function verifyCurrentAuthenticatedGrant(body) {
    // Current staff/store/device state is checked without verifying the signed
    // envelope again: its one-use nonce was already consumed on entry.
    return assertOk(securityStore.verifyAuthGrant({
      authGrantId: body.requestAuthGrantId,
      deviceId: body.deviceId,
      staffId: body.requestActorId,
      storeId: body.storeId,
    }));
  }

  function requireMobileWorkroomHub() {
    if (!installedMobileWorkroomHub?.push || !installedMobileWorkroomHub?.pull) {
      throw new PairedTlsRequestError(
        "WORKROOM_HUB_UNAVAILABLE",
        "PC 업무 허브가 아직 준비되지 않았습니다.",
        503,
      );
    }
    return installedMobileWorkroomHub;
  }

  function verifiedMobileWorkroomAuthor(operation) {
    const authorizationId = requireTextField(operation?.author, "authorizationId");
    const staffId = requireTextField(operation?.author, "staffId");
    const storeId = requireTextField(operation?.author, "storeId");
    const role = requireTextField(operation?.author, "role");
    const authMode = operation?.author?.authMode === "local" ? "local" : "online";
    const verified = authMode === "local"
      ? assertOk(securityStore.verifyOfflineAuthorEntitlement({
        offlineAuthorizationId: authorizationId,
        deviceId: operation.deviceId,
        staffId,
        storeId,
        createdAtClient: operation.authoredAt,
      }))
      : assertOk(securityStore.verifyAttributionGrant({
        authGrantId: authorizationId,
        deviceId: operation.deviceId,
        staffId,
        storeId,
        createdAtClient: operation.authoredAt,
      }));
    if (verified.role !== role || verified.deviceId !== operation.deviceId || verified.storeId !== storeId) {
      throw new PairedTlsRequestError(
        SYNTHETIC_SECURITY_ERROR_CODES.AUTHOR_AUTHORIZATION_REVIEW_REQUIRED,
        "모바일 업무 원작성자 귀속을 확인할 수 없습니다.",
        409,
      );
    }
    const staff = staffProjection(staffId);
    return {
      authenticated: true,
      staffId,
      displayName: staff?.displayName ?? staffId,
      role,
      storeId,
      employmentState: "active",
      trusted: true,
      deviceId: operation.deviceId,
      authorizationId,
      authorizationMode: authMode === "local" ? "offline" : "online",
      verifiedAt: clockIso(now),
    };
  }

  function handleAudioRequest(wrapper, path, method) {
    if (!audioService || audioService.realmId !== hub.realmId || typeof audioService[method] !== "function") {
      throw new PairedTlsRequestError("AUDIO_SERVICE_UNAVAILABLE", "PC 음성 저장소를 사용할 수 없습니다.", 503);
    }
    const { body, grant } = verifyAuthenticatedSession(wrapper, path);
    if (body.contractVersion !== 1 || body.syntheticDataOnly !== true) {
      throw new PairedTlsRequestError(AUDIO_ERROR_CODES.INVALID_AUDIO_REQUEST, "지원하지 않는 audio 계약입니다.");
    }
    return audioService[method](body.input ?? {}, { ...grant, source: "paired-device" }, body.deviceId);
  }

  function activeNearbyPairingBootstrap(token) {
    const normalizedToken = String(token ?? "").trim().toLowerCase();
    const active = nearbyPairingBootstrap;
    if (
      !active
      || !/^[0-9a-f]{16}$/.test(normalizedToken)
      || normalizedToken !== active.token
      || Date.parse(active.expiresAt) <= now().getTime()
    ) {
      return null;
    }
    return active;
  }

  function lanPairingAuthorization(codeId, {
    deviceId,
    publicKeyFingerprint,
    mode,
    previousHubSpkiSha256 = "",
  }) {
    const stored = securityStore.getLanPairingCodeBinding?.(codeId);
    if (!stored) return null;
    const actual = {
      codeId,
      runtimeId: lanApprovalSession?.runtimeId,
      deviceId,
      publicKeyFingerprint,
      mode,
      previousHubSpkiSha256,
      endpoint,
      hubSpkiSha256: certInfo.spkiSha256,
    };
    if (!lanApprovalSession) {
      return { ...actual, sessionId: stored.sessionId };
    }
    lanApprovalSession.authorizeRegistration(actual);
    return { ...actual, sessionId: stored.sessionId };
  }

  const networkSockets = new Set();
  const server = createServer({
    key,
    cert,
    minVersion: "TLSv1.2",
    requestCert: false,
    ...(staffPrivateOnly ? { requestTimeout: 15_000, headersTimeout: 5_000, keepAliveTimeout: 1000, maxHeaderSize: 8192 } : {}),
  }, async (request, response) => {
    try {
      const url = new URL(request.url, endpoint ?? `https://${bindHost}`);
      let privateWrapper = null;
      if (staffPrivateOnly) {
        response.setHeader("Connection", "close");
        if (request.method !== "POST" || !STAFF_PRIVATE_PATHS.has(request.url) || request.headers.origin) {
          writeJson(response, 404, { ok: false, errorCode: "NOT_FOUND" });
          return;
        }
        if (request.headers["x-body-conditioner-signed"] !== "v1") {
          writeJson(response, 401, { ok: false, errorCode: "STAFF_PRIVATE_SIGN_IN_REQUIRED" });
          return;
        }
        const resume = url.pathname === STAFF_PRIVATE_RESUME;
        const bodyLimit = resume ? 128 * 1024 : url.pathname === STAFF_PRIVATE_STATUS ? 4096
          : url.pathname === APPOINTMENT_SYNC_PATH ? APPOINTMENT_REQUEST_MAX_BYTES + 4096
            : url.pathname.startsWith("/benefit/") ? BENEFIT_SYNC_REQUEST_MAX_BYTES + 4096 : PAIRED_TLS_MAX_REQUEST_BYTES;
        privateWrapper = await readJsonBody(request, bodyLimit);
        const signed = signedEnvelope(privateWrapper, url.pathname);
        const body = signed.body;
        if (body.realmId !== hub.realmId || body.deviceId !== signed.deviceId || typeof body.storeId !== "string"
          || !body.storeId || body.storeId.length > 160) {
          writeJson(response, 401, { ok: false, errorCode: "STAFF_PRIVATE_SIGN_IN_REQUIRED" });
          return;
        }
        if (resume) {
          assertOk(securityStore.verifySignedRequest(signed));
          if (body.contractVersion !== 1 || body.syntheticDataOnly !== true
            || Object.keys(body).sort().join() !== "accountProof,contractVersion,deviceId,offlineAuthorizationId,realmId,resumeSecret,staffId,storeId,syntheticDataOnly") {
            writeJson(response, 400, { ok: false, errorCode: "STAFF_PRIVATE_SIGN_IN_REQUIRED" });
            return;
          }
          const resumed = securityStore.resumeStaffPrivateAuthorization(body);
          writeJson(response, resumed.ok ? 200 : 403, resumed);
          return;
        }
        const grant = securityStore.verifyStaffPrivateGrant({ authGrantId: body.requestAuthGrantId,
          deviceId: signed.deviceId, staffId: body.requestActorId, storeId: body.storeId });
        if (!grant.ok) {
          writeJson(response, grant.errorCode === "STAFF_PRIVATE_NOT_APPROVED" ? 403 : 401,
            { ok: false, errorCode: grant.errorCode === "STAFF_PRIVATE_NOT_APPROVED"
              ? grant.errorCode : "STAFF_PRIVATE_SIGN_IN_REQUIRED" });
          return;
        }
        if (url.pathname === STAFF_PRIVATE_STATUS) {
          verifyAuthenticatedSession(privateWrapper, STAFF_PRIVATE_STATUS);
          writeJson(response, 200, { ok: true });
          return;
        }
      }
      if (request.url === STAFF_RELAY_ACCESS_PATH && request.method === 'POST' && !request.headers.origin) {
        const { body, grant } = verifyAuthenticatedSession(await readJsonBody(request, 4096), STAFF_RELAY_ACCESS_PATH);
        if (!staffRelaySettings || !['director', 'therapist'].includes(grant.role)
          || !securityStore.hasStaffPrivateAccess({ deviceId: body.deviceId, staffId: body.requestActorId, storeId: body.storeId })) {
          writeJson(response, 403, { ok: false, errorCode: 'STAFF_PRIVATE_NOT_APPROVED' });
          return;
        }
        response.setHeader('Cache-Control', 'no-store');
        writeJson(response, 200, { ok: true, relay: staffRelaySettings() });
        return;
      }
      if (request.method === "GET" && url.pathname === "/health") {
        writeJson(response, 200, {
          status: "demo_only",
          realmId: hub.realmId,
          endpoint,
          certificateSha256: certInfo.certificateSha256,
          spkiSha256: certInfo.spkiSha256,
          authorityInstanceId: securityStore.getDiagnostics().authorityInstanceId,
          syntheticDataOnly: true,
          realCustomerDataAllowed: false,
          safetyBoundary: PAIRED_TLS_SAFETY_BOUNDARY,
        });
        return;
      }

      if (request.method === "GET" && url.pathname === "/pair/v2/nearby") {
        const token = String(url.searchParams.get("token") ?? "").trim().toLowerCase();
        const active = activeNearbyPairingBootstrap(token);
        if (!active) {
          throw new PairedTlsRequestError(
            PAIRED_TLS_ERROR_CODES.NOT_FOUND,
            "유효한 Bluetooth 근거리 연결 준비를 찾지 못했습니다.",
            404,
          );
        }
        writeJson(response, 200, {
          pairingBootstrap: active.pairingBootstrap,
          expiresAt: active.expiresAt,
          hubEndpoint: endpoint,
          syntheticDataOnly: true,
          realCustomerDataAllowed: false,
        });
        return;
      }

      if (request.method === "GET" && url.pathname === "/pair/v3/lan/info") {
        if (!lanApprovalSession) throw new LanApprovalError("LAN_APPROVAL_NOT_OPEN", "LAN 승인 창이 열려 있지 않습니다.", 404);
        writeJson(response, 200, lanApprovalSession.info(endpoint));
        return;
      }

      if (request.method !== "POST") {
        throw new PairedTlsRequestError(
          PAIRED_TLS_ERROR_CODES.NOT_FOUND,
          "지원하지 않는 synthetic TLS 경로입니다.",
          404,
        );
      }

      const lanActionByPath = {
        "/pair/v3/lan/hello": "hello",
        "/pair/v3/lan/reveal": "reveal",
        "/pair/v3/lan/confirm": "confirm",
        "/pair/v3/lan/status": "status",
        "/pair/v3/lan/cancel": "cancelFromDevice",
      };
      if (lanActionByPath[url.pathname]) {
        if (!lanApprovalSession) throw new LanApprovalError("LAN_APPROVAL_NOT_OPEN", "LAN 승인 창이 열려 있지 않습니다.", 404);
        const wrapper = await readJsonBody(request);
        writeJson(response, 200, lanApprovalSession[lanActionByPath[url.pathname]](wrapper, endpoint));
        return;
      }

      if (url.pathname === "/pair/v1/register") {
        const body = await readJsonBody(request);
        const offer = requireTextField(body, "offer");
        const codeId = requireTextField(body, "codeId");
        const pairingCode = requireTextField(body, "pairingCode");
        const displayedHubFingerprint = requireTextField(body, "displayedHubFingerprint");
        const publicKeyPem = requireTextField(body, "publicKeyPem");
        const offerPayload = parseOffer(offer);
        if (
          offerPayload.realmId !== hub.realmId
          || offerPayload.endpoint !== endpoint
          || offerPayload.spkiSha256 !== certInfo.spkiSha256
          || offerPayload.spkiSha256 !== displayedHubFingerprint
          || offerPayload.codeId !== codeId
          || offerPayload.certDerBase64 !== certInfo.certDerBase64
          || Date.parse(offerPayload.expiresAt) <= now().getTime()
        ) {
          throw new PairedTlsRequestError(
            PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
            "페어링 offer가 현재 TLS 허브와 일치하지 않습니다.",
          );
        }
        const deviceFingerprint = computePublicKeyFingerprint(publicKeyPem);
        const paired = assertOk(securityStore.pairDeviceByOffer({
          codeId,
          code: pairingCode,
          publicKeyPem,
          displayedFingerprint: deviceFingerprint,
          platform: body.platform,
          name: body.name,
        }));
        writeJson(response, 200, {
          ok: true,
          deviceId: paired.deviceId,
          realmId: paired.realmId,
          storeId: securityStore.getDeviceSecurityState(paired.deviceId)?.storeId,
          authorityInstanceId: securityStore.getDiagnostics().authorityInstanceId,
          deviceFingerprint: paired.fingerprint,
          syntheticDataOnly: true,
        });
        return;
      }

      if (url.pathname === "/pair/v2/register") {
        const body = await readJsonBody(request);
        const compact = readCompactPairingRegistration(body);
        const publicKeyPem = requireTextField(body, "publicKeyPem");
        const compactExpiryMs = Date.parse(compact.expiresAt);
        if (
          compact.realmId !== hub.realmId
          || compact.endpoint !== endpoint
          || compact.spkiSha256 !== certInfo.spkiSha256
          || !Number.isFinite(compactExpiryMs)
          || compactExpiryMs <= now().getTime()
        ) {
          throw new PairedTlsRequestError(
            PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
            "compact 페어링 payload가 현재 TLS 허브와 일치하지 않습니다.",
          );
        }
        const deviceFingerprint = computePublicKeyFingerprint(publicKeyPem);
        const proposedDeviceId = getTextField(body, "deviceId") || null;
        const lanApproval = lanPairingAuthorization(compact.codeId, {
          deviceId: proposedDeviceId,
          publicKeyFingerprint: deviceFingerprint,
          mode: "new",
          previousHubSpkiSha256: "",
        });
        const paired = assertOk(securityStore.pairDeviceByOffer({
          codeId: compact.codeId,
          code: compact.pairingCode,
          publicKeyPem,
          displayedFingerprint: deviceFingerprint,
          platform: body.platform,
          name: body.name,
          deviceId: proposedDeviceId,
          lanApproval,
        }));
        writeJson(response, 200, {
          ok: true,
          deviceId: paired.deviceId,
          realmId: paired.realmId,
          storeId: securityStore.getDeviceSecurityState(paired.deviceId)?.storeId,
          authorityInstanceId: securityStore.getDiagnostics().authorityInstanceId,
          deviceFingerprint: paired.fingerprint,
          syntheticDataOnly: true,
        });
        return;
      }

      if (url.pathname === "/pair/v2/recover") {
        const body = await readJsonBody(request);
        const recovery = readRecoveryRegistration(body);
        if (
          recovery.realmId !== hub.realmId
          || recovery.endpoint !== endpoint
          || recovery.spkiSha256 !== certInfo.spkiSha256
          || recovery.expiresAt !== body?.proof?.payload?.expiresAt
          || body?.proof?.payload?.hubSpkiSha256 !== certInfo.spkiSha256
          || Date.parse(recovery.expiresAt) <= now().getTime()
        ) {
          throw new PairedTlsRequestError(PAIRED_TLS_ERROR_CODES.INVALID_REQUEST, "복구 등록이 현재 TLS 허브와 일치하지 않습니다.");
        }
        const recoveryPublicKeyPem = requireTextField(body, "publicKeyPem");
        const recoveryFingerprint = computePublicKeyFingerprint(recoveryPublicKeyPem);
        const lanApproval = lanPairingAuthorization(recovery.codeId, {
          deviceId: recovery.deviceId,
          publicKeyFingerprint: recoveryFingerprint,
          mode: "recover",
          previousHubSpkiSha256: body?.proof?.payload?.previousHubSpkiSha256,
        });
        const recovered = assertOk(securityStore.recoverDeviceByOffer({
          codeId: recovery.codeId,
          code: recovery.pairingCode,
          deviceId: recovery.deviceId,
          publicKeyPem: recoveryPublicKeyPem,
          platform: body.platform,
          name: body.name,
          proof: body.proof,
          proofSignature: body.proofSignature,
          lanApproval,
        }));
        writeJson(response, 200, {
          ok: true,
          deviceId: recovered.deviceId,
          realmId: recovered.realmId,
          storeId: recovered.storeId,
          authorityInstanceId: recovered.authorityInstanceId,
          recoveryRegistrationId: recovered.recoveryRegistration?.recoveryRegistrationId ?? null,
          recovered: recovered.recovered,
          syntheticDataOnly: true,
          realCustomerDataAllowed: false,
        });
        return;
      }

      if (url.pathname === CUSTOMER_SIGNATURE_PATH) {
        if (!customerSignatureService) throw new PairedTlsRequestError("CUSTOMER_SIGNATURE_UNAVAILABLE", "매장 PC의 서명 기능을 확인해주세요.", 503);
        const signed = signedEnvelope(await readJsonBody(request, CUSTOMER_SIGNATURE_REQUEST_MAX_BYTES + 4096), CUSTOMER_SIGNATURE_PATH);
        assertOk(securityStore.verifySignedRequest(signed));
        const body = signed.body;
        const standby = localAssigned === true && body.request?.action === "customer-standby";
        // A signed, already paired LAN device may request only the empty terminal.
        // It cannot assert an actor or ask to inherit the desktop session.
        const lobby = localAssigned === true && body.request?.action === "customer-lobby";
        const staffRequest=standby || ['portal-request','portal-status'].includes(body.request?.action);
        if (Object.keys(body).filter(key=>key!=='devicePresentation').sort().join() !== (staffRequest?"contractVersion,deviceId,realmId,request,requestActorId,requestAuthGrantId,storeId":"contractVersion,deviceId,realmId,request,storeId") || body.contractVersion !== 1
          || body.realmId !== hub.realmId || body.storeId !== customerSignatureService.storeId || body.deviceId !== signed.deviceId
          || !body.request || typeof body.request !== "object" || Array.isArray(body.request)
          || (!standby && !lobby && !["status", "submit", "submit-intake", "phone-end", "portal-request", "portal-status", "customer-home", "customer-next", "terminal-request", "terminal-status", "terminal-cancel", "terminal-end", "terminal-ledger-work"].includes(body.request.action))) {
          throw new PairedTlsRequestError("CUSTOMER_SIGNATURE_INVALID", "현재 휴대기기에 배정된 서명 요청을 확인해주세요.");
        }
        const scope = { realmId: hub.realmId, storeId: customerSignatureService.storeId, deviceId: signed.deviceId };
        const captured = JSON.stringify(requireCustomerSignaturePhone(securityStore, scope));
        const grant=staffRequest?verifyCurrentAuthenticatedGrant(body):null;
        if (standby && grant?.role !== "director") throw new PairedTlsRequestError("CUSTOMER_PORTAL_FORBIDDEN", "매장 원장으로 로그인해 주세요.", 403);
        if(staffRequest&&!['director','therapist'].includes(grant.role))throw new PairedTlsRequestError('CUSTOMER_PORTAL_FORBIDDEN','현재 매장 직원으로 확인해 주세요.',403);
        const assertCurrent = () => {
          if (JSON.stringify(requireCustomerSignaturePhone(securityStore, scope)) !== captured) {
            throw new PairedTlsRequestError("CUSTOMER_SIGNATURE_DEVICE_CHANGED", "휴대기기의 연결 상태가 바뀌었습니다.", 409);
          }
          if(staffRequest)verifyCurrentAuthenticatedGrant(body);
        };
        const payload = { ...body.request }; delete payload.action;
        if(Object.hasOwn(body,'devicePresentation')){
          if(!customerSignatureService.observeDevicePresentation)throw new PairedTlsRequestError('CUSTOMER_SIGNATURE_INVALID','현재 기기의 표시 정보를 확인해 주세요.');
          customerSignatureService.observeDevicePresentation(body.devicePresentation,{...scope,assertCurrent});
        }
        const data = await customerSignatureService.handle(body.request.action, payload, { ...scope, actorId: grant?.staffId??null, role: grant?.role??null,
          authGrantId:staffRequest?body.requestAuthGrantId:null,platform: "android", assertCurrent, ...(standby ? { localStandby: true } : lobby ? { localLobby: true } : {}),
          ...(localAssigned ? { localTerminal: true } : {}) });
        if (localAssigned && (standby || lobby || ['customer-next','customer-home','terminal-request','terminal-ledger-work'].includes(body.request.action))) {
          staffField?.endDevice(signed.deviceId);
        }
        assertCurrent();
        writeJson(response, 200, customerSignatureEnvelope(customerSignatureService, signed.deviceId, data));
        return;
      }

      if (url.pathname === "/auth/v1/central-login") {
        const wrapper = await readJsonBody(request);
        const signed = signedEnvelope(wrapper, "/auth/v1/central-login");
        assertOk(securityStore.verifySignedRequest(signed));
        const body = signed.body;
        if (body.realmId !== hub.realmId || body.deviceId !== signed.deviceId || body.syntheticDataOnly !== true) {
          throw new PairedTlsRequestError(SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH,
            "로그인 요청과 연결된 휴대폰이 일치하지 않습니다.", 401);
        }
        const binding = securityStore.getDeviceAuthorizationBinding(signed.deviceId);
        if (binding?.status !== "active" || binding.platform !== "android" || typeof mobileCentralLoginExchange !== "function") {
          throw new PairedTlsRequestError("HQ_CENTRAL_SOCIAL_UNAVAILABLE", "현재 매장 PC의 연결을 확인해주세요.", 409);
        }
        const captured = JSON.stringify(binding);
        const assertCurrent = () => {
          if (JSON.stringify(securityStore.getDeviceAuthorizationBinding(signed.deviceId)) !== captured) {
            throw new PairedTlsRequestError(SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH,
              "연결된 휴대폰의 상태가 바뀌었습니다.", 401);
          }
        };
        const result = await mobileCentralLoginExchange(body, signed.deviceId, assertCurrent);
        assertCurrent();
        writeJson(response, 200, { ok: true, ...result, syntheticDataOnly: true });
        return;
      }

      if (staffField && request.url === fieldPath && !request.headers.origin) {
        const signed = signedEnvelope(await readJsonBody(request, 384 * 1024), fieldPath);
        assertOk(securityStore.verifySignedRequest(signed));
        const {body,deviceId} = signed;
        if (localAssigned && body.action === 'open' && body.provisionRelay === true) {
          // Only this explicit version of the LAN request receives a route.
          const {provisionRelay: _request, ...login} = body;
          const connector = localFieldGroup?.connector;
          const result = await staffField.handle(login,deviceId,{provision:!!connector});
          writeJson(response, 200, { ...result, relay: connector?.phoneSettings() ?? null });
        } else {
          writeJson(response, 200, await staffField.handle(body,deviceId));
        }
        return;
      }

      if (url.pathname === "/auth/v1/login") {
        const wrapper = await readJsonBody(request);
        const signed = signedEnvelope(wrapper, "/auth/v1/login");
        assertOk(securityStore.verifySignedRequest(signed));
        const body = signed.body;
        if (body.realmId !== hub.realmId || body.deviceId !== signed.deviceId) {
          throw new PairedTlsRequestError(
            SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH,
            "로그인 장치와 signed request 장치가 일치하지 않습니다.",
            401,
          );
        }
        const login = assertOk(await securityStore.authenticateStaff({
          staffId: body.staffId,
          pin: body.pin,
          deviceId: body.deviceId,
        }));
        const grantPair = assertOk(securityStore.issueSyncGrantPair({
          sessionId: login.session.sessionId,
          token: login.session.token,
          deviceId: body.deviceId,
          storeId: body.storeId,
          requestExpiresInMs: body.requestExpiresInMs ?? body.expiresInMs,
          attributionExpiresInMs: body.attributionExpiresInMs,
        }));
        const offlineAuthorization = assertOk(securityStore.issueOfflineAuthorEntitlement({
          sessionId: login.session.sessionId,
          token: login.session.token,
          deviceId: body.deviceId,
          storeId: body.storeId,
        }));
        writeJson(response, 200, {
          ok: true,
          requestGrant: grantPair.requestGrant,
          attributionGrant: grantPair.attributionGrant,
          offlineAuthorization: offlineAuthorization.offlineAuthorization,
          syntheticDataOnly: true,
        });
        return;
      }

      if (url.pathname === "/auth/v1/local-resume") {
        const wrapper = await readJsonBody(request);
        const signed = signedEnvelope(wrapper, "/auth/v1/local-resume");
        assertOk(securityStore.verifySignedRequest(signed));
        const body = signed.body;
        if (body.contractVersion !== 1 || body.syntheticDataOnly !== true) {
          throw new PairedTlsRequestError(
            SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
            "지원하지 않는 로컬 복귀 계약입니다.",
          );
        }
        if (body.realmId !== hub.realmId || body.deviceId !== signed.deviceId) {
          throw new PairedTlsRequestError(
            SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH,
            "로컬 복귀 요청과 signed request 장치가 일치하지 않습니다.",
            401,
          );
        }
        const adoptionInputs = [];
        if (body.emergencyProof) {
          adoptionInputs.push({
            emergencyProof: body.emergencyProof,
            offlineAuthorizationId: body.offlineAuthorizationId,
            resumeSecret: body.resumeSecret,
            requiredCurrent: true,
          });
        }
        if (body.emergencyAuthorizations !== undefined && !Array.isArray(body.emergencyAuthorizations)) {
          throw new PairedTlsRequestError(PAIRED_TLS_ERROR_CODES.INVALID_REQUEST, "emergencyAuthorizations는 배열이어야 합니다.");
        }
        for (const item of body.emergencyAuthorizations ?? []) {
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            throw new PairedTlsRequestError(PAIRED_TLS_ERROR_CODES.INVALID_REQUEST, "비상 작성자 archive 항목이 올바르지 않습니다.");
          }
          adoptionInputs.push({ ...item, requiredCurrent: false });
        }
        for (const item of adoptionInputs) {
          if (Buffer.byteLength(JSON.stringify(item.emergencyProof ?? null), "utf8") > EMERGENCY_FILE_MAX_BYTES) {
            throw new PairedTlsRequestError(PAIRED_TLS_ERROR_CODES.REQUEST_TOO_LARGE, "비상 승인 proof는 256 KiB를 넘을 수 없습니다.", 413);
          }
          requireTextField(item, "offlineAuthorizationId");
          requireTextField(item, "resumeSecret");
        }
        const emergencyAdoptions = adoptionInputs.length === 0 ? [] : assertOk(
          securityStore.adoptEmergencyAuthorizations({
            items: adoptionInputs,
            deviceId: body.deviceId,
            storeId: requireTextField(body, "storeId"),
          }),
        ).results;
        if (body.accountAuthorizations !== undefined && !Array.isArray(body.accountAuthorizations)) {
          throw new PairedTlsRequestError(PAIRED_TLS_ERROR_CODES.INVALID_REQUEST, 'accountAuthorizations는 배열이어야 합니다.');
        }
        const accountAdoptions = body.accountAuthorizations?.length ? assertOk(securityStore.adoptMobileAccountAuthorizations({
          items: body.accountAuthorizations, deviceId: body.deviceId, storeId: requireTextField(body, 'storeId'),
          activeAuthorizationId: body.offlineAuthorizationId,
        })).results : [];
        const resumed = assertOk(securityStore.resumeOfflineAuthorization({
          offlineAuthorizationId: requireTextField(body, "offlineAuthorizationId"),
          resumeSecret: requireTextField(body, "resumeSecret"),
          deviceId: body.deviceId,
          staffId: requireTextField(body, "staffId"),
          storeId: requireTextField(body, "storeId"),
        }));
        writeJson(response, 200, {
          ok: true,
          requestGrant: resumed.requestGrant,
          actor: resumed.actor,
          ...(resumed.centralSessionExpiresAt ? { centralSessionExpiresAt: resumed.centralSessionExpiresAt } : {}),
          emergencyAdoptions,
          ...(body.accountAuthorizations !== undefined ? { accountAdoptions } : {}),
          syntheticDataOnly: true,
        });
        return;
      }

      if (url.pathname === "/device/v1/emergency-kit") {
        const { body, grant } = verifyAuthenticatedSession(
          await readJsonBody(request),
          "/device/v1/emergency-kit",
        );
        if (body.contractVersion !== 1 || body.syntheticDataOnly !== true) {
          throw new PairedTlsRequestError(PAIRED_TLS_ERROR_CODES.INVALID_REQUEST, "지원하지 않는 비상 승인 kit 계약입니다.");
        }
        const kit = assertOk(securityStore.getEmergencyKit({
          deviceId: body.deviceId,
          staffId: grant.staffId,
          storeId: grant.storeId,
        }));
        writeJson(response, 200, { ok: true, delegation: kit.delegation, syntheticDataOnly: true });
        return;
      }

      if (url.pathname === "/staff/v1/directory") {
        const wrapper = await readJsonBody(request);
        const signed = signedEnvelope(wrapper, "/staff/v1/directory");
        assertOk(securityStore.verifySignedRequest(signed));
        const body = signed.body;
        if (body.realmId !== hub.realmId || body.deviceId !== signed.deviceId) {
          throw new PairedTlsRequestError(
            SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH,
            "직원명단 조회 장치와 signed request 장치가 일치하지 않습니다.",
            401,
          );
        }
        const directoryStoreId = requireTextField(body, "storeId");
        const directoryDevice = securityStore.getDeviceSecurityState(signed.deviceId);
        if (!directoryDevice || directoryDevice.storeId !== directoryStoreId) {
          throw new PairedTlsRequestError(
            SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH,
            "직원명단 조회 매장이 등록 기기 소속과 일치하지 않습니다.",
            401,
          );
        }
        writeJson(response, 200, {
          ok: true,
          realmId: hub.realmId,
          deviceId: signed.deviceId,
          authorityInstanceId: securityStore.getDiagnostics().authorityInstanceId,
          recoveryRegistrationId: directoryDevice.recoveryRegistration?.recoveryRegistrationId ?? null,
          emergencyDelegationState: securityStore.getEmergencyDelegationState?.(directoryStoreId) ?? {
            active: false, delegationId: null, delegationEpoch: 0, snapshotRevision: 0,
          },
          staffMembers: securityStore.listStaffDirectory({ includeInactive: false })
            .filter((staff) => staff.storeId === directoryStoreId)
            .map((staff) => ({
            id: staff.id,
            displayName: staff.displayName,
            role: staff.role,
            storeId: staff.storeId,
            employmentState: staff.employmentState,
            authVersion: staff.authVersion,
            })),
          syntheticDataOnly: true,
        });
        return;
      }

      if (localAssigned && (url.pathname === CHART_LIVE_PATH || url.pathname === "/edit/v1/session")) {
        throw new PairedTlsRequestError("FIELD_ACCESS_DENIED", "직원 차팅에서 담당 차트를 열어 주세요.", 403);
      }
      if (url.pathname === CHART_LIVE_PATH) {
        const {body, grant} = verifyAuthenticatedSession(privateWrapper ?? await readJsonBody(request), CHART_LIVE_PATH);
        if (body.request && Object.hasOwn(body.request, 'scope')) {
          const { exchangeAssignedCharts } = await import('./assignedChartExport.js');
          writeJson(response, 200, await exchangeAssignedCharts({
            hub, securityStore, body, grant, staffPrivateOnly, now,
            allowAssignedImport: staffPrivateOnly === true && staffFieldEnabled === true,
          }));
          return;
        }
        const staff = staffProjection(grant.staffId);
        const verify = () => securityStore.verifyAuthGrant({authGrantId:body.requestAuthGrantId,
          deviceId:body.deviceId, staffId:grant.staffId, storeId:grant.storeId}).ok === true;
        writeJson(response, 200, chartLiveRelay(hub).exchange(body.request, {storeId:grant.storeId,
          deviceId:body.deviceId, staffId:grant.staffId, displayName:staff?.displayName ?? grant.staffId,
          role:grant.role, origin:'mobile'}, verify));
        return;
      }
      if (url.pathname === "/edit/v1/session") {
        const { body, grant } = verifyAuthenticatedSession(
          privateWrapper ?? await readJsonBody(request),
          "/edit/v1/session",
        );
        const staff = staffProjection(grant.staffId);
        const editRequest = editSessionRequestFromVerifiedBody(body);
        if (staffPrivateOnly) {
          const head = hub.getRecordHead("customerWorkspaces", editRequest.customerId);
          if (!head || head.tombstone || head.payload?.storeId !== grant.storeId) {
            throw new PairedTlsRequestError("STAFF_PRIVATE_NOT_APPROVED", "Private staff access unavailable", 403);
          }
        }
        writeJson(response, 200, {
          ok: true,
          ...hub.editSession(editRequest, {
            deviceId: body.deviceId,
            staffId: grant.staffId,
            displayName: staff?.displayName ?? grant.staffId,
            role: grant.role,
          }),
        });
        return;
      }

      if (["/app/v1/android-trial-package/status", "/app/v1/android-trial-package/chunk", "/app/v1/android-trial-package/recheck"].includes(url.pathname)) {
        const { body } = verifyAuthenticatedSession(await readJsonBody(request), url.pathname);
        if (!androidTrialPackageService) throw new PairedTlsRequestError("ANDROID_TRIAL_UNAVAILABLE", "시험 업데이트를 제공하지 않습니다.", 503);
        const method = url.pathname.split("/").at(-1);
        const common = ["contractVersion", "realmId", "deviceId", "storeId", "requestActorId", "requestAuthGrantId", "syntheticDataOnly", "realCustomerDataAllowed"];
        const selectors = method === "status" ? [] : ["offerId", "packageId", "versionCode", ...(method === "chunk" ? ["index", ...(Object.hasOwn(body, "limit") ? ["limit"] : [])] : [])];
        if (Object.keys(body).sort().join() !== [...common, ...selectors].sort().join() || body.contractVersion !== 1
          || body.syntheticDataOnly !== true || body.realCustomerDataAllowed !== false)
          throw new PairedTlsRequestError("ANDROID_TRIAL_INVALID_REQUEST", "시험 업데이트 요청을 확인해주세요.", 400);
        const input = Object.fromEntries(selectors.map(key => [key, body[key]]));
        const result = await androidTrialPackageService[method](body, input);
        verifyCurrentAuthenticatedGrant(body);
        writeJson(response, 200, result); return;
      }

      if (url.pathname === "/app/v1/android-package/status") {
        const { body } = verifyAuthenticatedSession(await readJsonBody(request), "/app/v1/android-package/status");
        const result = await androidPackageService.status();
        verifyCurrentAuthenticatedGrant(body);
        writeJson(response, 200, { ...result, syncFormats: {
          deviceSync: DEVICE_SYNC_CONTRACT_VERSION,
          customerWorkspace: CUSTOMER_WORKSPACE_VERSION,
        } });
        return;
      }

      if (url.pathname === "/app/v1/android-package/chunk") {
        const { body } = verifyAuthenticatedSession(
          await readJsonBody(request),
          "/app/v1/android-package/chunk",
        );
        const result = await androidPackageService.chunk({ packageId: body.packageId, index: body.index,
          ...(Object.hasOwn(body, "versionCode") ? { versionCode: body.versionCode } : {}) });
        verifyCurrentAuthenticatedGrant(body);
        writeJson(response, 200, result);
        return;
      }


      if (url.pathname === STORE_DEVICE_USAGE_STATUS_PATH) {
        const { body } = verifyAuthenticatedSession(await readJsonBody(request, 8192), url.pathname);
        validateStoreDeviceUsageStatusRequest(body);
        if (body.realmId !== hub.realmId) throw new PairedTlsRequestError("HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED", "현재 매장과 이용권의 매장 정보가 맞지 않습니다.", 403);
        if (typeof securityStore.readStoreDeviceUsageStatus !== "function") throw new PairedTlsRequestError("HQ_STORE_DEVICE_USAGE_UNAVAILABLE", "기기 사용 현황 조회를 준비 중입니다.", 503);
        assertOk(securityStore.verifyAuthGrant({ authGrantId: body.requestAuthGrantId, deviceId: body.deviceId,
          staffId: body.requestActorId, storeId: body.storeId, requiredRoles: ["director"] }));
        const data = securityStore.readStoreDeviceUsageStatus({ authGrantId: body.requestAuthGrantId, requesterDeviceId: body.deviceId, localStoreId: body.storeId });
        writeJson(response, 200, { ok: true, contractVersion: 1, realmId: hub.realmId, storeId: body.storeId,
          syntheticDataOnly: true, realCustomerDataAllowed: false, data });
        return;
      }

      if (url.pathname === STORE_DEVICE_LEASE_RENEW_PATH || url.pathname === STORE_DEVICE_LEASE_RELEASE_PATH) {
        const release = url.pathname === STORE_DEVICE_LEASE_RELEASE_PATH;
        const { body } = verifyAuthenticatedSession(await readJsonBody(request, 8192), url.pathname);
        (release ? validateStoreDeviceLeaseReleaseRequest : validateStoreDeviceLeaseRenewRequest)(body);
        if (body.realmId !== hub.realmId) throw new PairedTlsRequestError("HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED", "현재 매장과 이용권의 매장 정보가 맞지 않습니다.", 403);
        if (release && typeof securityStore.releaseStoreDeviceLease !== "function") throw new PairedTlsRequestError("HQ_STORE_DEVICE_LIMIT_REQUIRED", "기기 자리 반납을 준비 중입니다.", 503);
        if (!release && (typeof securityStore.renewStoreDeviceLease !== "function" || typeof securityStore.readCurrentStoreWorkEntitlementProofForRequester !== "function")) {
          throw new PairedTlsRequestError("HQ_STORE_DEVICE_LIMIT_REQUIRED", "기기 자리 갱신을 준비 중입니다.", 503);
        }
        const currentProof = release ? null : securityStore.readCurrentStoreWorkEntitlementProofForRequester({
          authGrantId: body.requestAuthGrantId, requesterDeviceId: body.deviceId, localStoreId: body.storeId,
        });
        if (!release && !currentProof) throw new PairedTlsRequestError("HQ_STORE_DEVICE_LIMIT_REQUIRED", "기기 자리 갱신에 필요한 매장 이용권을 확인할 수 없습니다.", 403);
        const result = release
          ? securityStore.releaseStoreDeviceLease({ authGrantId: body.requestAuthGrantId, deviceId: body.deviceId, localStoreId: body.storeId, reason: body.reason })
          : securityStore.renewStoreDeviceLease({ proof: currentProof, authGrantId: body.requestAuthGrantId, deviceId: body.deviceId, localStoreId: body.storeId, confirmed: false });
        writeJson(response, 200, { ok: true, contractVersion: 1, realmId: hub.realmId, storeId: body.storeId,
          syntheticDataOnly: true, realCustomerDataAllowed: false, data: result });
        return;
      }
      if (url.pathname === STORE_TRIAL_PATH || url.pathname === STORE_PLAN_PATH || url.pathname === STORE_WORK_ENTITLEMENT_PATH) {
        const plan = url.pathname === STORE_PLAN_PATH, work = url.pathname === STORE_WORK_ENTITLEMENT_PATH, exchange = work ? storeWorkEntitlementExchange : plan ? storePlanExchange : storeTrialExchange;
        if (!exchange) throw new PairedTlsRequestError("HQ_DIRECTORY_NOT_CONFIGURED", "매장 이용 연결을 준비 중입니다.", 503);
        const { body } = verifyAuthenticatedSession(await readJsonBody(request, 8192), url.pathname);
        if (Object.keys(body).sort().join() !== "contractVersion,deviceId,realCustomerDataAllowed,realmId,request,requestActorId,requestAuthGrantId,storeId,syntheticDataOnly"
          || body.contractVersion !== 1 || body.syntheticDataOnly !== true || body.realCustomerDataAllowed !== false) throw new PairedTlsRequestError("HQ_STORE_TRIAL_INVALID", "요청을 확인해주세요.");
        (work ? validateStoreWorkEntitlementRequest : plan ? validateStorePlanRequest : validateStoreTrialRequest)(body.request);
        const assertCurrent = () => ({ ...assertOk(securityStore.verifyAuthGrant({ authGrantId: body.requestAuthGrantId, deviceId: body.deviceId,
          staffId: body.requestActorId, storeId: body.storeId, requiredRoles: (plan && body.request.action === "status") || work ? ["director", "therapist"] : ["director"] })), authGrantId: body.requestAuthGrantId });
        const result = await exchange(body.request, body.deviceId, assertCurrent); assertCurrent();
        writeJson(response, 200, result); return;
      }
      if (url.pathname === CLOSE_REQUEST_PATH) {
        if (!closeRequestService) throw new PairedTlsRequestError("CLOSE_REQUEST_SERVICE_UNAVAILABLE", "마감 확인 요청 연결을 준비 중입니다.", 503);
        const wrapper = await readJsonBody(request, CLOSE_REQUEST_MAX_BYTES + 4096);
        writeJson(response, 200, await closeRequestService.handle(signedEnvelope(wrapper, url.pathname)));
        return;
      }
      if (url.pathname === APPOINTMENT_SYNC_PATH) {
        if (!appointmentService) throw new PairedTlsRequestError("APPOINTMENT_SERVICE_UNAVAILABLE", "예약 연결 서비스를 준비 중입니다.", 503);
        const wrapper = privateWrapper ?? await readJsonBody(request, APPOINTMENT_REQUEST_MAX_BYTES + 4096);
        writeJson(response, 200, await appointmentService.handle(signedEnvelope(wrapper, url.pathname)));
        return;
      }
      const benefitAction = Object.keys(BENEFIT_SYNC_PATHS).find(action => BENEFIT_SYNC_PATHS[action] === url.pathname);
      if (benefitAction) {
        if (!benefitService) throw new PairedTlsRequestError("BENEFIT_SERVICE_UNAVAILABLE", "혜택 연결 서비스를 준비 중입니다.", 503);
        const wrapper = privateWrapper ?? await readJsonBody(request, BENEFIT_SYNC_REQUEST_MAX_BYTES + 4096);
        const result = benefitService.handle(benefitAction, signedEnvelope(wrapper, url.pathname));
        writeJson(response, 200, result);
        return;
      }

      if (url.pathname === '/audio/v1/live-capture') {
        if (!liveCaptionService) throw new PairedTlsRequestError('LIVE_CAPTION_MODEL_REQUIRED', '매장 PC의 로컬 자막 기능을 확인해 주세요.', 503);
        const signed = signedEnvelope(await readJsonBody(request, 64 * 1024), url.pathname);
        assertOk(securityStore.verifySignedRequest(signed));
        const body = signed.body;
        if (Object.keys(body).sort().join() !== 'contractVersion,deviceId,realmId,request,storeId' || body.contractVersion !== 1
          || body.realmId !== hub.realmId || body.storeId !== customerSignatureService?.storeId || body.deviceId !== signed.deviceId) {
          throw new PairedTlsRequestError('LIVE_CAPTION_FORBIDDEN', '등록한 매장 기기로 확인해 주세요.', 403);
        }
        requireCustomerSignaturePhone(securityStore, { realmId: hub.realmId, storeId: body.storeId, deviceId: signed.deviceId });
        const capture = await liveCaptionService.capture(body.request, { storeId: body.storeId, deviceId: signed.deviceId });
        writeJson(response, 200, { ok: true, ...capture });
        return;
      }

      const audioRoutes = {
        "/audio/v1/begin": "begin",
        "/audio/v1/chunk": "chunk",
        "/audio/v1/commit": "commit",
        "/audio/v1/status": "status",
        "/audio/v1/list": "list",
        "/audio/v1/update": "update",
        "/audio/v1/bind": "bind",
        "/audio/v1/policy": "policy",
        "/audio/v1/delete-preview": "deletePreview",
        "/audio/v1/delete-apply": "deleteApply",
        "/audio/v1/read-chunk": "readChunk",
      };
      if (audioRoutes[url.pathname]) {
        const result = await handleAudioRequest(await readJsonBody(request), url.pathname, audioRoutes[url.pathname]);
        writeJson(response, 200, { ok: true, ...result, syntheticDataOnly: true });
        return;
      }

      if (url.pathname === "/workroom/v1/push") {
        const { body } = verifyAuthenticatedSession(
          await readJsonBody(request),
          "/workroom/v1/push",
        );
        if (body.contractVersion !== 1 || !Array.isArray(body.operations) || body.operations.length > 100) {
          throw new PairedTlsRequestError(PAIRED_TLS_ERROR_CODES.INVALID_REQUEST, "업무 push 형식이 올바르지 않습니다.");
        }
        const validatedOperations = [];
        for (const candidate of body.operations) {
          const operation = await assertValidMobileWorkroomOperation(candidate);
          validatedOperations.push(operation);
        }
        if (validatedOperations.length > 0) {
          throw new PairedTlsRequestError(
            MOBILE_WORKROOM_ERROR_CODES.FEATURE_RETIRED,
            "별도 업무 add-on은 종료되어 새 자료를 받지 않습니다.",
            410,
          );
        }
        const workroomHub = requireMobileWorkroomHub();
        const verified = validatedOperations.map((operation) => {
          if (operation?.realmId !== hub.realmId || operation?.deviceId !== body.deviceId
            || operation?.author?.storeId !== body.storeId) {
            throw new PairedTlsRequestError(
              SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH,
              "업무 봉투의 영역·기기·매장이 signed request와 일치하지 않습니다.",
              401,
            );
          }
          return { operation, actor: verifiedMobileWorkroomAuthor(operation) };
        });
        const acknowledgements = [];
        for (const item of verified) {
          const result = await workroomHub.push({
            operations: [item.operation],
            authenticatedActor: item.actor,
            deviceId: body.deviceId,
          });
          acknowledgements.push(...result.acknowledgements);
        }
        writeJson(response, 200, { acknowledgements });
        return;
      }

      if (url.pathname === "/workroom/v1/pull") {
        const { body } = verifyAuthenticatedSession(
          await readJsonBody(request),
          "/workroom/v1/pull",
        );
        if (body.contractVersion !== 1) {
          throw new PairedTlsRequestError(PAIRED_TLS_ERROR_CODES.INVALID_REQUEST, "업무 pull 형식이 올바르지 않습니다.");
        }
        throw new PairedTlsRequestError(
          MOBILE_WORKROOM_ERROR_CODES.FEATURE_RETIRED,
          "별도 업무 add-on은 종료되어 저장된 자료를 더 이상 동기화하지 않습니다.",
          410,
        );
      }

      if (url.pathname === "/sync/v1/push") {
        const result = await adapter.pushSigned(signedEnvelope(privateWrapper ?? await readJsonBody(request), "/sync/v1/push"), { staffPrivate: staffPrivateOnly });
        writeJson(response, result.ok ? 200 : statusForError(result), result);
        return;
      }

      if (url.pathname === "/sync/v1/pull") {
        const result = adapter.pullSigned(signedEnvelope(privateWrapper ?? await readJsonBody(request), "/sync/v1/pull"), { staffPrivate: staffPrivateOnly });
        const boundedResult = result.ok ? boundedPullResult(result) : result;
        writeJson(response, boundedResult.ok ? 200 : statusForError(boundedResult), boundedResult);
        return;
      }

      if (url.pathname === "/device/v1/revocation-status") {
        const body = await readJsonBody(request);
        const requestRealmId = requireTextField(body, "realmId");
        const deviceId = requireTextField(body, "deviceId");
        if (requestRealmId !== hub.realmId) {
          throw new PairedTlsRequestError(
            SYNTHETIC_SECURITY_ERROR_CODES.REALM_MISMATCH,
            "장치 상태 조회 Realm이 현재 허브와 일치하지 않습니다.",
            401,
          );
        }
        const device = securityStore.getDeviceSecurityState(deviceId);
        if (!device) {
          throw new PairedTlsRequestError(
            SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_NOT_FOUND,
            "등록된 장치를 찾을 수 없습니다.",
            404,
          );
        }
        writeJson(response, 200, {
          ok: true,
          deviceId: device.deviceId,
          status: device.status,
          revoked: device.revoked,
          revokedAt: device.revokedAt,
          syntheticDataOnly: true,
        });
        return;
      }

      if (url.pathname === "/device/v1/unpair") {
        const wrapper = await readJsonBody(request);
        const signed = signedEnvelope(wrapper, "/device/v1/unpair");
        assertOk(securityStore.verifySignedRequest(signed));
        const body = signed.body;
        if (body.realmId !== hub.realmId || body.deviceId !== signed.deviceId) {
          throw new PairedTlsRequestError(
            SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH,
            "해제 장치와 signed request 장치가 일치하지 않습니다.",
            401,
          );
        }
        const admin = assertOk(await securityStore.createDeviceAdminReauthSession({
          staffId: body.staffId,
          pin: body.pin,
        }));
        const revoked = assertOk(securityStore.revokeDevice({
          sessionId: admin.session.sessionId,
          token: admin.session.token,
          deviceId: body.deviceId,
          reason: body.reason ?? "paired tls unpair",
        }));
        writeJson(response, 200, {
          ok: true,
          deviceId: revoked.deviceId,
          revokedAt: revoked.revokedAt,
          syntheticDataOnly: true,
        });
        return;
      }

      throw new PairedTlsRequestError(
        PAIRED_TLS_ERROR_CODES.NOT_FOUND,
        "지원하지 않는 synthetic TLS 경로입니다.",
        404,
      );
    } catch (error) {
      const status = statusForError(error);
      const fault = publicError(error);
      writeJson(response, status, staffPrivateOnly
        ? { ok: false, errorCode: status === 401 ? "STAFF_PRIVATE_SIGN_IN_REQUIRED"
          : /^[A-Z][A-Z0-9_]{1,100}$/.test(fault.errorCode) ? fault.errorCode : "STAFF_PRIVATE_UNAVAILABLE" }
        : fault);
    }
  });
  if (staffPrivateOnly) {
    server.maxConnections = 32;
    server.setTimeout(15_000, (socket) => socket.destroy());
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.on("connection", (socket) => {
      networkSockets.add(socket);
      socket.once("close", () => networkSockets.delete(socket));
    });
    server.listen(bindPort, bindHost, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  endpoint = `https://${bindHost}:${address.port}`;
  return {
    server,
    host: bindHost,
    port: address.port,
    url: endpoint,
    endpoint,
    realmId: hub.realmId,
    certificate: {
      certificateSha256: certInfo.certificateSha256,
      spkiSha256: certInfo.spkiSha256,
      certDerBase64: certInfo.certDerBase64,
    },
    installMobileWorkroomHub(nextHub) {
      if (!nextHub?.push || !nextHub?.pull) throw new TypeError("mobile workroom hub must expose push and pull");
      installedMobileWorkroomHub = nextHub;
      return true;
    },
    safetyBoundary: PAIRED_TLS_SAFETY_BOUNDARY,
    createPairingOffer: (options) => createPairingOffer({
      endpoint,
      realmId: hub.realmId,
      cert,
      securityStore,
      ...options,
    }),
    createPairingOfferFromIssuedCode: (issued) => pairingOfferFromIssuedCode({
      endpoint,
      realmId: hub.realmId,
      cert,
      issued,
    }),
    registerNearbyPairingBootstrap: ({ token, pairingBootstrap, expiresAt }) => {
      const normalizedToken = String(token ?? "").trim().toLowerCase();
      const normalizedBootstrap = String(pairingBootstrap ?? "").trim();
      const normalizedExpiry = String(expiresAt ?? "").trim();
      if (
        !/^[0-9a-f]{16}$/.test(normalizedToken)
        || !normalizedBootstrap.startsWith(COMPACT_PAIRING_BOOTSTRAP_PREFIX)
        || !Number.isFinite(Date.parse(normalizedExpiry))
        || Date.parse(normalizedExpiry) <= now().getTime()
      ) {
        throw new PairedTlsRequestError(
          PAIRED_TLS_ERROR_CODES.INVALID_REQUEST,
          "Bluetooth 근거리 연결정보가 올바르지 않습니다.",
        );
      }
      nearbyPairingBootstrap = {
        token: normalizedToken,
        pairingBootstrap: normalizedBootstrap,
        expiresAt: normalizedExpiry,
      };
      return {
        token: normalizedToken,
        expiresAt: normalizedExpiry,
        syntheticDataOnly: true,
        realCustomerDataAllowed: false,
      };
    },
    isNearbyPairingTokenActive: (token) => Boolean(activeNearbyPairingBootstrap(token)),
    close: ({ force = false } = {}) => new Promise((resolve, reject) => {
      if (!localFieldGroup) staffField?.close();
      server.close((error) => (error ? reject(error) : resolve()));
      if (force) {
        server.closeAllConnections();
        for (const socket of networkSockets) socket.destroy();
      }
    }),
  };
}

export { assertAllowedHost as assertPairedTlsHost };
