import { Buffer } from "node:buffer";
import { isDeepStrictEqual } from 'node:util';
import { publicDesktopSubscriptionActive } from '../../src/domain/publicDesktopSubscription.js';
import { readRuntimeInstallationFormats } from "./runtimeInstallationFormats.js";
import { chartLiveRelay } from './chartLiveRelay.js';
import { DEFAULT_CENTRAL_SESSION_HOURS, pcSessionHoursValid } from '../../src/domain/centralSessionPolicy.js';
import { getStaffWorkRole } from "../../src/domain/masterStoreAccess.js";
import { createSajuTrialNative } from './sajuTrialNative.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign as signRequest,
  timingSafeEqual,
} from "node:crypto";
import {
  DEVICE_SYNC_CONTRACT_VERSION,
  DEVICE_SYNC_ERROR_CODES,
} from "../../src/domain/deviceSync.js";
import {
  SYNTHETIC_SECURITY_ERROR_CODES,
  canonicalSignedRequest,
  computeBodySha256,
  computePublicKeyFingerprint,
} from "./syntheticSecurityStore.js";
import { createAuthenticatedSyncAdapter } from "./authenticatedSyncAdapter.js";
import { createAndroidPackageService } from "./androidPackageService.js";
import { createAndroidTrialPackageHost } from "./androidTrialPackageHost.js";
import { BENEFIT_SYNC_VERSION, BENEFIT_SYNC_PATHS, BENEFIT_SYNC_REQUEST_MAX_BYTES, BENEFIT_SYNC_RESPONSE_MAX_BYTES } from "../../src/domain/benefitSyncProtocol.js";
import { validateBenefitNativeInput, requireBenefitBinding } from "../../src/domain/benefitNativeProtocol.js";
import { APPOINTMENT_SYNC_PATH, validAppointmentRequest } from "../../src/domain/appointmentSyncProtocol.js";
import { CLOSE_REQUEST_PATH, validCloseRequestExchange } from "../../src/domain/closeRequestProtocol.js";
import { CUSTOMER_DATA_REQUEST_EXCHANGE_PATH, validCustomerDataRequestExchange } from "../../src/domain/customerDataRequestProtocol.js";
import { createHeadquartersConnectionSetup } from "./offlineOnly.js";
import { createHeadquartersPreparedConnectionSetup } from "./offlineOnly.js";
import { createAdministratorCredentialCustody } from "./administratorCredentialCustody.js";
import { createAdministratorIdentityAccess } from "./administratorIdentityAccess.js";
import { createCentralLoginLane } from "./centralLoginLane.js";
import { createPcLocalWorkCredentials, createRememberedPcLocalWorkLogin } from "./pcLocalWorkCredentials.js";
import { createPcEmailSessionStore } from "./pcEmailSessionStore.js";
import { createPcSessionRelease } from "./pcSessionRelease.js";
import { createPcAutomaticLogin } from "./pcAutomaticLogin.js";
import { isNoticeReceptionRequest } from "../../src/domain/noticeRequestScheduling.js";
import { runProtectedLoginRequest } from "./expiredCentralLogin.js";
import { readScheduledNoticeOfflineScope } from "./scheduledNoticeOfflineScope.js";
import { createAdministratorIdentityBridge } from "./administratorIdentityBridge.js";
import { createAdministratorIdentityBrowser } from "./administratorIdentityBrowser.js";
import { loadHeadquartersConnection } from "./offlineOnly.js";
import { createDailyCloseCustody } from "./offlineOnly.js";
import { createCloseRedeliveryInbox } from "./offlineOnly.js";
import { createCloseRedeliveryWorker } from "./offlineOnly.js";
import { createDirectoryGateway } from "./offlineOnly.js";
import { createReleaseVerificationJobs } from "../../scripts/lib/releaseVerificationJobs.mjs";
import { isReleaseVerificationNativeAction } from "../headquarters/releaseVerificationNative.js";
import { createReleaseTransferJobs } from "../../scripts/lib/releaseTransferJobs.mjs";
import { isReleaseTransferNativeAction } from "../headquarters/releaseTransferNative.js";
import { createPcEnrollmentEntry } from "./offlineOnly.js";
import { preparePcEnrollmentStateDirectory } from "../headquarters/pcEnrollmentStorage.js";
import { createPcEnrollmentIssuerEntry, createProtectedPcEnrollmentIssuerLoader, defaultPcEnrollmentIssuerConfigPath } from "./offlineOnly.js";
import { createDirectoryAuthorityFollower } from "./offlineOnly.js";
import { exchangeEmployeeDocuments } from "./offlineOnly.js";
import { exchangeStoreTrial } from "./offlineOnly.js";
import { exchangeStoreSubscription } from "./offlineOnly.js";
import { createStorePaymentMethodRegistrationBridge } from "./storePaymentMethodRegistrationBridge.js";
import { createStoreSubscriptionSiteBridge } from "./storeSubscriptionSiteBridge.js";
import { createStoreSupportSiteBridge } from "./storeSupportSiteBridge.js";
import { exchangeStorePlanGrant } from "./offlineOnly.js";
import { exchangeStoreWorkEntitlement } from "../headquarters/storeWorkEntitlementNative.js";
import { STORE_RELEASE_POLICY } from '../../src/domain/storeReleasePolicy.js';
import { storeWorkEntitlementEvidenceState } from "../../src/domain/storeWorkEntitlement.js";
import { assertStoreBusinessHardEntitlement, storeHardFeaturesForBusinessRequest } from "../../src/domain/storeBusinessHardEntitlement.js";
import { readCustomerPaperPolicy } from "./offlineOnly.js";
import { createFirstRunRecovery } from "./firstRunRecovery.js";
import { createStoreSelfRegistrationBridge } from "./storeSelfRegistrationBridge.js";
import { createPcSignInCustody } from "./pcSignInJournal.js";
import { createCentralSocialLoginStorage } from "./centralSocialLoginStorage.js";
import { createCentralEmailEntryBridge } from "./centralEmailEntryBridge.js";
import { createCentralSocialLoginBridge } from "./centralSocialLoginBridge.js";
import { createMobileCentralLoginBridge } from "./mobileCentralLoginBridge.js";
import { customerSignatureDevices, customerSignatureEnvelope, requireCustomerSignaturePhone } from "./customerSignatureRuntime.js";
import { createCentralSocialEntryBridge } from "./centralSocialEntryBridge.js";
import { createCentralAccountClosureBridge } from "./centralAccountClosureBridge.js";
import { createManagedEmployeeAccessFiles } from "./managedEmployeeAccessFiles.js";
import { createManagedStaffPayStatementFiles } from "./managedStaffPayStatementFiles.js";
import {
  DESKTOP_APP_SESSION_PATH,
  createDesktopAppSessions,
  handleDesktopAppSessionHttp,
} from "./desktopAppSessions.js";
import {
  DESKTOP_STORE_SERVICE_PATH,
  DesktopAuthorityServiceError,
  createDesktopAuthorityServices,
  handleDesktopAuthorityServiceHttp,
  pushStoreServiceUiSession,
} from "./desktopAuthorityServices.js";

export const DESKTOP_BRIDGE_HOST = "127.0.0.1";
import { LOCAL_RUNTIME } from "../../src/domain/localRuntime.js";
import { DESKTOP_CHANNEL, publicDesktopBridgeAllows } from "./desktopChannel.js";
export const DESKTOP_BRIDGE_PORT = DESKTOP_CHANNEL.storePort;
export const DESKTOP_BRIDGE_PATH = "/desktop/v1/rpc";
export const DESKTOP_BENEFIT_BRIDGE_PATH = "/desktop/v1/benefits/rpc";
export const DESKTOP_BRIDGE_TOKEN_ENV = "BC_DESKTOP_BRIDGE_TOKEN";
export const DESKTOP_BRIDGE_MAX_REQUEST_BYTES = 1024 * 1024;
export const DESKTOP_BRIDGE_MAX_RESPONSE_BYTES = 1024 * 1024;
export const DESKTOP_BRIDGE_COMMANDS = Object.freeze([
  "status",
  "first-owner-status",
  "create-first-owner",
  "first-run-recovery",
  "store-self-registration",
  "central-email-entry",
  "social-login",
  "social-entry",
  "account-closure",
  "device-sync-status",
  "device-sync-request",
  "lan-approval-start",
  "lan-approval-status",
  "lan-approval-approve",
  "lan-approval-reject",
  "lan-approval-cancel",
  "staff-private-access",
  "staff-directory",
  "authenticate",
  "authenticate-account",
  "email-login",
  "administrator-identity",
  "logout",
  "sync-push",
  "sync-pull",
  ...Object.keys(BENEFIT_SYNC_PATHS).map(action => `benefit-${action}`),
  "appointment-exchange",
  "close-request-exchange",
  "customer-data-request-exchange",
  "customer-signature-exchange",
  "customer-data-request-edit-plan",
  "customer-data-request-native-result",
  "store-trial-exchange",
  "store-subscription-exchange",
  "store-payment-method-registration",
  "store-subscription-site",
  "store-support-site",
  "store-plan-exchange",
  "store-work-entitlement-exchange",
  "store-work-entitlement-status",
  "store-device-usage-status",
  "business-exchange",
  "update-install-prepare",
  "update-startup-observe",
  "archive",
  "manage-staff",
  "emergency-manage",
  "edit-session",
  "chart-live-exchange",
  "live-caption",
  "booking-inbox",
  "android-package-status",
  "android-package-chunk",
  "android-install-portal-status",
  "android-install-portal-open",
  "android-install-portal-close",
  "audio-status",
  "audio-list",
  "audio-update",
  "audio-bind",
  "audio-policy",
  "audio-delete-preview",
  "audio-delete-apply",
  "audio-read-chunk",
  "voice-status",
  "voice-sync",
  "voice-list",
  "voice-update",
  "voice-bind",
  "voice-policy",
  "voice-delete-preview",
  "voice-delete-apply",
  "voice-read-chunk",
  "app-session-issue",
  "app-session-bind-process",
  "app-session-status",
  "app-session-revoke",
  "suite-activity",
  "authority-service-issue",
  "authority-service-bind-process",
  "authority-service-status",
]);

const COMMAND_SET = new Set(DESKTOP_BRIDGE_COMMANDS);

// The LAN package has no issuer, account adoption, subscription, or remote
// command path. New bridge commands require an explicit review for this build.
// The usual device, actor, role and record checks still run after this gate.
const LAN_COMMANDS = new Set([
  "status", "first-owner-status", "create-first-owner", "first-run-recovery",
  "staff-directory", "authenticate", "logout", "manage-staff", "emergency-manage",
  "device-sync-status", "device-sync-request", "lan-approval-start", "lan-approval-status",
  "lan-approval-approve", "lan-approval-reject", "lan-approval-cancel",
  "sync-push", "sync-pull", ...Object.keys(BENEFIT_SYNC_PATHS).map(action => `benefit-${action}`),
  "appointment-exchange", "close-request-exchange", "customer-data-request-exchange",
  "customer-signature-exchange", "customer-data-request-edit-plan", "customer-data-request-native-result",
  "edit-session", "chart-live-exchange", "live-caption", "archive", "update-startup-observe",
  "android-package-status", "android-package-chunk", "android-install-portal-status",
  "android-install-portal-open", "android-install-portal-close",
  "app-session-status", "suite-activity",
  "voice-status", "voice-sync", "voice-list", "voice-update", "voice-bind", "voice-policy",
  "voice-delete-preview", "voice-delete-apply", "voice-read-chunk",
  "audio-status", "audio-list", "audio-update", "audio-bind", "audio-policy",
  "audio-delete-preview", "audio-delete-apply", "audio-read-chunk",
]);
const LAN_STAFF_ACTIONS = new Set(["create", "update", "reset-pin", "recovery-approve", "recovery-complete", "recovery-cancel"]);
const LAN_SIGNATURE_ACTIONS = new Set(["devices", "prepare", "list", "read", "end", "portal-poll", "portal-complete",
  "terminal-ledger-approve", "terminal-ledger-password", "prepare-intake", "submit-pc-intake",
  "list-intakes", "read-intake", "link-intake", "purge-intakes", "survey-feedback-list", "survey-feedback-read"]);
function allowsLanRoleCheck(request) {
  return STORE_RELEASE_POLICY.featureTiersEnabled === false && request?.action === "issue"
    && request.supportsRoleFeatureAccess === true && !request.supportsMasterOverride;
}
function allowsLanCommand(action, input) {
  // This operation verifies the employee's current LAN grant. Commercial
  // requests without explicit role-only support are never forwarded.
  if (action === "store-work-entitlement-exchange") return allowsLanRoleCheck(input?.request);
  if (!LAN_COMMANDS.has(action)) return false;
  if (action === "manage-staff") return LAN_STAFF_ACTIONS.has(input?.action)
    && input?.input?.role !== "hq" && input?.patch?.role !== "hq";
  if (action === "customer-signature-exchange") return LAN_SIGNATURE_ACTIONS.has(input?.request?.action);
  return true;
}
const MANAGER_ROLES = new Set(["director", "hq"]);

function publicVoicePolicy(policy) {
  return { version: 1, mode: policy.mode, days: policy.days ?? null };
}

function publicVoiceEngine(engine) {
  return { state: engine?.state ?? "engine_required" };
}

function publicVoiceRecording(recording) {
  return {
    recordingId: recording.recordingId,
    realmId: recording.realmId,
    storeId: recording.storeId,
    deviceId: recording.deviceId,
    actorId: recording.actorId,
    offlineAuthorizationId: recording.offlineAuthorizationId,
    scope: recording.scope,
    startedAt: recording.startedAt,
    stoppedAt: recording.stoppedAt,
    state: recording.state,
    retentionPolicy: publicVoicePolicy(recording.retentionPolicy),
  };
}

function publicVoiceSegment(segment) {
  const fields = [
    "segmentId", "recordingId", "sequence", "startSample", "endSample", "sampleRate", "channels", "codec",
    "startedAt", "endedAt", "byteLength", "contentHash", "state", "receiptId", "pcAcknowledgedAt", "protected",
    "revision", "processingState", "rawTranscript", "summaryDraft", "confirmedSummaryId", "confirmedAt", "confirmedActorId",
    "appliedRecordId", "appliedAt", "appliedReceiptId", "errorCode", "audioDeletedAt",
  ];
  return Object.fromEntries(fields.map((field) => [field, segment[field] ?? null]));
}

function publicVoiceList(result) {
  return {
    recordings: result.recordings.map(publicVoiceRecording),
    segments: result.segments.map(publicVoiceSegment),
    nextCursor: result.nextCursor == null ? null : String(result.nextCursor),
    policy: publicVoicePolicy(result.policy),
    engine: publicVoiceEngine(result.engine),
  };
}

function publicVoiceResult(action, result) {
  if (action === "voice-status") {
    return {
      recording: null,
      elapsed: 0,
      inputSilenced: false,
      storedCount: result.storedCount,
      pendingCount: result.pendingCount,
      engine: publicVoiceEngine(result.engine),
    };
  }
  if (action === "voice-list") return publicVoiceList(result);
  if (action === "voice-sync") return { syncedCount: result.deletion?.deletedCount ?? 0, ...publicVoiceList(result) };
  if (action === "voice-update") return { segment: publicVoiceSegment(result.segment) };
  if (action === "voice-bind") {
    return {
      intakeDraftId: result.intakeDraftId,
      scope: result.scope,
      recordings: result.recordings.map(publicVoiceRecording),
    };
  }
  if (action === "voice-policy") return { policy: publicVoicePolicy(result.policy) };
  if (action === "voice-delete-preview") {
    return { ...result, segments: result.segments?.map(publicVoiceSegment) ?? [] };
  }
  return result;
}

class DesktopBridgeRequestError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = "DesktopBridgeRequestError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function desktopEditSessionRequest(input) {
  // Windows sends { request }; older bridge callers send the DTO directly.
  // Identity always comes from the authenticated bridge session below.
  if (!Object.hasOwn(input, "request")) return input;
  const request = input.request;
  const fields = new Set([
    "action", "customerId", "recordKind", "recordId", "leaseId",
    "generation", "acknowledgedOperationId",
  ]);
  if (Object.keys(input).length !== 1 || !request || typeof request !== "object"
    || Array.isArray(request) || Object.keys(request).some((key) => !fields.has(key))) {
    throw new DesktopBridgeRequestError(
      "DESKTOP_BRIDGE_INVALID_REQUEST", "차트 편집 요청 형식이 올바르지 않습니다.",
    );
  }
  return request;
}

function jsonResponse(response, statusCode, body) {
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(statusCode === 413 ? { Connection: "close" } : {}),
  });
  response.end(payload);
}

function jsonByteLength(body) {
  return Buffer.byteLength(JSON.stringify(body), "utf8");
}

const WEBSITE_ADMIN_PUBLIC_ERRORS = new Set([
  "HQ_WEBSITE_ADMIN_CONFIGURATION_REQUIRED", "HQ_WEBSITE_ADMIN_FORBIDDEN", "HQ_WEBSITE_ADMIN_INPUT_INVALID",
  "HQ_WEBSITE_ADMIN_RESPONSE_INVALID", "HQ_WEBSITE_ADMIN_SITE_LOGIN_REQUIRED", "HQ_WEBSITE_ADMIN_CONFLICT",
  "HQ_WEBSITE_ADMIN_IN_PROGRESS", "HQ_WEBSITE_ADMIN_UNCONFIRMED",
]);
function publicFailure(error) {
  const errorCode = error?.code ?? error?.errorCode ?? "DESKTOP_BRIDGE_ERROR";
  return {
    ok: false,
    errorCode,
    message: WEBSITE_ADMIN_PUBLIC_ERRORS.has(errorCode) ? errorCode : error?.message ?? "PC 브리지 요청을 처리하지 못했습니다.",
  };
}

function successEnvelope(action, result) {
  return {
    contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
    action: action ?? null,
    ok: true,
    result,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  };
}

function failureEnvelope(action, error) {
  return {
    contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
    action: action ?? null,
    ...publicFailure(error),
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
  };
}

function statusForError(error) {
  const errorCode = error?.code ?? error?.errorCode;
  if (error?.statusCode) return error.statusCode;
  if (errorCode === "DESKTOP_BRIDGE_AUTH_FAILED") return 401;
  if (errorCode === DEVICE_SYNC_ERROR_CODES.AUTH_REQUIRED) return 401;
  if (errorCode === "AUTH_CANCELLED") return 409;
  if (errorCode === SYNTHETIC_SECURITY_ERROR_CODES.FIRST_OWNER_ALREADY_CONFIGURED) return 409;
  if (errorCode === "DESKTOP_BRIDGE_FORBIDDEN") return 403;
  if (errorCode === "REQUEST_TOO_LARGE") return 413;
  if (errorCode === "DESKTOP_BRIDGE_RESPONSE_TOO_LARGE") return 413;
  if (errorCode === SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED) return 403;
  if (errorCode === SYNTHETIC_SECURITY_ERROR_CODES.EMERGENCY_PROOF_REVIEW_REQUIRED) return 409;
  if (errorCode === SYNTHETIC_SECURITY_ERROR_CODES.EMERGENCY_PROVISIONING_UNAVAILABLE) return 503;
  if (errorCode === "AUDIO_NOT_FOUND") return 404;
  if (errorCode === "AUDIO_CHUNK_TOO_LARGE" || errorCode === "AUDIO_SEGMENT_TOO_LARGE") return 413;
  if (["AUDIO_IDENTITY_MISMATCH", "AUDIO_UPLOAD_CONFLICT", "AUDIO_INCOMPLETE", "AUDIO_SCOPE_MISMATCH",
    "REVISION_CONFLICT", "DELETE_NOT_ALLOWED", "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED"].includes(errorCode)) return 409;
  if (errorCode === "ENGINE_REQUIRED") return 503;
  if (
    errorCode === SYNTHETIC_SECURITY_ERROR_CODES.AUTH_GRANT_EXPIRED
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_REVOKED
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_NOT_FOUND
    || errorCode === SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH
  ) return 401;
  return 400;
}

function isLoopbackAddress(address) {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(String(address ?? ""));
}

function normalizeToken(token) {
  const value = String(token ?? "").trim();
  if (!/^[A-Za-z0-9_.~-]{43,128}$/.test(value)) {
    throw new DesktopBridgeRequestError(
      "DESKTOP_BRIDGE_TOKEN_INVALID",
      "PC 브리지 capability token 형식이 올바르지 않습니다.",
    );
  }
  return value;
}

function timingSafeTextEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

async function readJsonBody(request, maximumBytes = DESKTOP_BRIDGE_MAX_REQUEST_BYTES) {
  const contentType = String(request.headers["content-type"] ?? "");
  if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
    throw new DesktopBridgeRequestError("INVALID_REQUEST", "JSON 요청만 허용됩니다.");
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maximumBytes) {
      request.resume();
      throw new DesktopBridgeRequestError("REQUEST_TOO_LARGE", "PC 요청이 허용된 크기를 넘었습니다.", 413);
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new DesktopBridgeRequestError("INVALID_JSON", "올바른 JSON 요청이 아닙니다.");
  }
}

function assertRpcShape(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new DesktopBridgeRequestError("INVALID_REQUEST", "RPC body는 객체여야 합니다.");
  }
  const keys = Object.keys(body);
  if (keys.some((key) => ![
    "contractVersion",
    "action",
    "payload",
    "syntheticDataOnly",
    "realCustomerDataAllowed",
  ].includes(key))) {
    throw new DesktopBridgeRequestError("INVALID_REQUEST", "허용되지 않은 RPC 필드가 있습니다.");
  }
  if (
    body.contractVersion !== DEVICE_SYNC_CONTRACT_VERSION
    || body.syntheticDataOnly !== true
    || body.realCustomerDataAllowed !== false
  ) {
    throw new DesktopBridgeRequestError("INVALID_REQUEST", "PC 브리지 RPC 계약 경계가 올바르지 않습니다.");
  }
  const action = String(body.action ?? "").trim();
  if (!COMMAND_SET.has(action)) {
    throw new DesktopBridgeRequestError("UNKNOWN_COMMAND", "지원하지 않는 PC 브리지 명령입니다.");
  }
  const payload = body.payload ?? {};
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new DesktopBridgeRequestError("INVALID_REQUEST", "RPC payload는 객체여야 합니다.");
  }
  return { action, payload };
}

function boundedSuccessEnvelope(action, result) {
  if (action === "sync-pull" && result?.ok !== false && Array.isArray(result?.changes)) {
    let candidate = result;
    let envelope = successEnvelope(action, candidate);
    if (jsonByteLength(envelope) <= DESKTOP_BRIDGE_MAX_RESPONSE_BYTES) return envelope;

    for (let count = result.changes.length - 1; count >= 1; count -= 1) {
      const changes = result.changes.slice(0, count);
      const nextAfterServerSeq = Number(changes.at(-1)?.serverSeq ?? result.nextAfterServerSeq ?? 0) || 0;
      candidate = {
        ...result,
        changes,
        nextAfterServerSeq,
        hasMore: true,
      };
      envelope = successEnvelope(action, candidate);
      if (jsonByteLength(envelope) <= DESKTOP_BRIDGE_MAX_RESPONSE_BYTES) return envelope;
    }
  }

  const envelope = successEnvelope(action, result);
  const websiteDocument = action === "business-exchange" && result?.schema === "BC-WEBSITE-ADMINISTRATION-1" && result?.action === "document";
  const maximumBytes = websiteDocument ? 16 * 1024 * 1024 + 8192 : Object.hasOwn(BENEFIT_SYNC_PATHS, action?.replace(/^benefit-/, "")) && action.startsWith("benefit-")
    ? BENEFIT_SYNC_RESPONSE_MAX_BYTES + 4096 : ["appointment-exchange", "business-exchange", "update-install-prepare"].includes(action) ? 8 * 1024 * 1024 + 4096 : DESKTOP_BRIDGE_MAX_RESPONSE_BYTES;
  if (jsonByteLength(envelope) > maximumBytes) {
    throw new DesktopBridgeRequestError(
      "DESKTOP_BRIDGE_RESPONSE_TOO_LARGE",
      "PC 브리지 응답이 1 MiB를 넘었습니다. 더 작은 페이지로 다시 동기화해야 합니다.",
      413,
    );
  }
  return envelope;
}

function loadOrCreateDesktopIdentity(identityPath) {
  const resolvedPath = resolve(identityPath ?? ".bodyconditioner-desktop-device.json");
  if (existsSync(resolvedPath)) {
    const parsed = JSON.parse(readFileSync(resolvedPath, "utf8"));
    if (!parsed?.deviceId || !parsed?.privateKeyPem || !parsed?.publicKeyPem) {
      throw new DesktopBridgeRequestError("DESKTOP_IDENTITY_INVALID", "PC 브리지 장치 신원이 올바르지 않습니다.");
    }
    return { ...parsed, path: resolvedPath };
  }
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const identity = {
    version: 1,
    deviceId: `desktop_${randomUUID()}`,
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    createdAt: new Date().toISOString(),
  };
  mkdirSync(dirname(resolvedPath), { recursive: true });
  writeFileSync(resolvedPath, JSON.stringify(identity, null, 2), { mode: 0o600 });
  return { ...identity, path: resolvedPath };
}

function signSignedRequest({ identity, body, path, nonce, timestamp }) {
  const bodySha256 = computeBodySha256(body);
  const canonical = canonicalSignedRequest({
    deviceId: identity.deviceId,
    realmId: body.realmId,
    nonce,
    timestamp,
    method: "POST",
    path,
    bodySha256,
  });
  return {
    deviceId: identity.deviceId,
    requestRealmId: body.realmId,
    nonce,
    timestamp,
    method: "POST",
    path,
    body,
    bodySha256,
    signature: `p256-sha256:${signRequest("SHA256", Buffer.from(canonical, "utf8"), identity.privateKeyPem).toString("base64url")}`,
  };
}

function nowIso(now) {
  const value = typeof now === "function" ? now() : now;
  return typeof value === "string" ? value : value.toISOString();
}

export async function startDesktopBridgeServer({
  hub,
  securityStore,
  token = process.env[DESKTOP_BRIDGE_TOKEN_ENV] || randomBytes(32).toString("base64url"),
  identityPath,
  androidPackageDir,
  androidPackageService = createAndroidPackageService({ packageDir: androidPackageDir }),
  androidInstallPortal = null,
  networkTargets = [],
  audioService = null,
  liveCaptionService = null,
  audioStore = null,
  benefitService = null,
  appointmentService = null,
  closeRequestService = null,
  customerDataRequestService = null,
  customerSignatureService = null,
  archiveService = null,
  recoveryTrial = false,
  mobileWorkroomHub = null,
  lanApprovalSession = null,
  staffPrivateIngressAvailable = () => false,
  getDirectoryAccess = null,
  directoryCredentials = null,
  emailSessionProtection = undefined,
  socialLoginStorage = undefined,
  socialEntryExchange = undefined,
  socialEntryRequestStorage = undefined,
  accountClosureStorage = undefined,
  releaseVerificationConfigurationPath = null,
  releaseVerificationJobs = null,
  releaseTransferJobs = null,
  releaseTransferAllowedStorageOrigins = [],
  loadSajuTrialProvider,
  storeId = "STORE-DEFAULT",
  installationKind = "store",
  port = DESKTOP_BRIDGE_PORT,
  now = () => new Date(),
} = {}) {
  if (!hub?.push || !hub?.pull || !securityStore?.registerTrustedDesktopDevice) {
    throw new TypeError("PC 브리지에는 local hub와 synthetic securityStore가 필요합니다.");
  }
  if (!["store", "headquarters"].includes(installationKind)
    || (installationKind === "headquarters" && (hub.realmId !== DESKTOP_CHANNEL.headquartersRealm
      || securityStore.getFirstOwnerStatus()?.installationKind !== "headquarters"))) {
    throw new TypeError("Desktop installation security boundary mismatch");
  }
  const headquarters = installationKind === "headquarters";
  if (LOCAL_RUNTIME && (headquarters || directoryCredentials || getDirectoryAccess || DESKTOP_CHANNEL.channel !== "stable")) {
    throw new TypeError("Local charting accepts only a standalone store hub");
  }
  const firstRunRecovery = createFirstRunRecovery({ securityStore, archiveService, headquarters, recoveryTrial });
  const headquartersActions = new Set(["status", "first-owner-status", "create-first-owner", "staff-directory", "central-email-entry", "social-login",
    "authenticate", "authenticate-account", "email-login", "administrator-identity", "logout", "manage-staff", "business-exchange", "archive", "app-session-status", "suite-activity"]);
  if (benefitService && benefitService.realmId !== hub.realmId) throw new TypeError("Benefit service Realm mismatch");
  if (customerSignatureService && (customerSignatureService.realmId !== hub.realmId || customerSignatureService.storeId !== storeId)) {
    throw new TypeError("Customer signature service scope mismatch");
  }
  const capabilityToken = normalizeToken(token);
  const identity = loadOrCreateDesktopIdentity(identityPath);
  const sajuTrial = createSajuTrialNative({ loadProvider: loadSajuTrialProvider ?? (async () => {
    const { createSajuTrialLocalProvider } = await import("./offlineOnly.js");
    // Resolve the existing native profile first, including Windows app
    // virtualization. Never switch journals or accept a renderer-supplied path.
    return createSajuTrialLocalProvider({ root: resolve(realpathSync(dirname(identity.path)), 'saju-advice-pilot') });
  }) });
  const startupModels = { hub, securityStore, mobileWorkroomHub, benefitService, audioStore };
  const startupRealmId = hub.realmId, startupDeviceId = identity.deviceId;
  const startupStorage = Object.values(startupModels).map(model => ({ model, realmId: model?.realmId, databasePath: model?.databasePath }));
  function observeStartupHub(input) {
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 0)
      throw new DesktopBridgeRequestError("HQ_RELEASE_STARTUP_REQUEST_INVALID", "기동 확인 요청을 확인해주세요.");
    const changed = () => { throw new DesktopBridgeRequestError("HQ_RELEASE_STARTUP_HUB_CHANGED", "현재 PC의 허브 준비 상태를 다시 확인해주세요."); };
    const assertOwned = () => {
      if (hub.realmId !== startupRealmId || identity.deviceId !== startupDeviceId || !startupRealmId || !startupDeviceId) changed();
      for (const snapshot of startupStorage) {
        if (snapshot.model && (snapshot.realmId !== undefined && snapshot.model.realmId !== startupRealmId || snapshot.model.realmId !== snapshot.realmId
          || snapshot.model.databasePath !== snapshot.databasePath)) changed();
      }
    };
    assertOwned();
    const readers = Object.values(startupModels).map(model => model?.readSchemaVersion);
    const runtimeFormats = readRuntimeInstallationFormats(startupModels);
    assertOwned();
    if (Object.values(startupModels).some((model, index) => model?.readSchemaVersion !== readers[index])) changed();
    return { schema: "BC-WINDOWS-STARTUP-HUB-1", realmId: startupRealmId, deviceId: startupDeviceId, runtimeFormats };
  }
  const managedAccessFiles = createManagedEmployeeAccessFiles({ directory: dirname(identity.path), getStaff: staffProjection,
    now: () => new Date(now()).toISOString() });
  const managedPayStatementFiles = createManagedStaffPayStatementFiles({ directory: dirname(identity.path), getStaff: staffProjection,
    now: () => new Date(now()).toISOString() });
  let directoryAuthorityFollower = null;
  const loadedHeadquarters = LOCAL_RUNTIME ? { client: null, credentials: null, centralConfigured: false } : loadHeadquartersConnection({ filename: resolve(dirname(identityPath), "headquarters-uplink.json"),
    storeId, now: () => new Date(now()).getTime() });
  let headquartersClient = loadedHeadquarters.client;
  if (!directoryCredentials && !getDirectoryAccess) directoryCredentials = loadedHeadquarters.credentials;
  let centralConfigured = !!(directoryCredentials || getDirectoryAccess || loadedHeadquarters.centralConfigured);
  let connectionRestartRequired = false;
  let currentSession = null;
  let emailSigningIn = false;
  const emailSessions = !LOCAL_RUNTIME && securityStore.pcEmailSessionStorage ? createPcEmailSessionStore({ storage: securityStore.pcEmailSessionStorage,
    realmId: hub.realmId, deviceId: identity.deviceId, now: () => new Date(now()).getTime(), ...emailSessionProtection }) : null;
  const localWorkCredentials = !LOCAL_RUNTIME && securityStore.pcLocalWorkStorage ? createPcLocalWorkCredentials({ storage: securityStore.pcLocalWorkStorage,
    realmId: hub.realmId, deviceId: identity.deviceId, now: () => new Date(now()).getTime(), ...emailSessionProtection }) : null;
  let sessionGeneration = 0;
  let boundPort = port;
  let appSessions = null;
  let authorityServices = null;
  let paymentMethodRegistrationBridge = null;
  let subscriptionSiteBridge = null;
  let supportSiteBridge = null;
  const storePlanExchange = async (request, requesterDeviceId, assertCurrent) => {
    if (headquarters || recoveryTrial) throw new DesktopBridgeRequestError("HQ_STORE_PLAN_FORBIDDEN", "현재 매장 직원을 확인해주세요.", 403);
    const data = await exchangeStorePlanGrant({ request, requesterDeviceId, securityStore, identity, localStoreId: storeId,
      getConnection: () => directoryCredentials?.authorityConnection?.(), now, assertCurrent: () => {
        const grant = assertCurrent();
        if (!["director", "therapist"].includes(getStaffWorkRole(grant)) || grant.storeId !== storeId) throw new DesktopBridgeRequestError("HQ_STORE_PLAN_FORBIDDEN", "현재 매장 직원을 확인해주세요.", 403);
        if (connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "프로그램을 다시 열어주세요.");
        return grant;
      } });
    return { ok: true, contractVersion: 1, realmId: hub.realmId, storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, data };
  };
  const storeSubscriptionExchange = async (request, requesterDeviceId, assertCurrent) => {
    if (headquarters || recoveryTrial) throw new DesktopBridgeRequestError("HQ_STORE_SUBSCRIPTION_DIRECTOR_REQUIRED", "현재 매장관리자로 확인해주세요.", 403);
    const data = await exchangeStoreSubscription({ request, requesterDeviceId, securityStore, identity, localStoreId: storeId,
      getConnection: () => directoryCredentials?.authorityConnection?.(), now, assertCurrent: () => {
        const grant = assertCurrent();
        if (getStaffWorkRole(grant) !== "director" || grant.storeId !== storeId) throw new DesktopBridgeRequestError("HQ_STORE_SUBSCRIPTION_DIRECTOR_REQUIRED", "현재 매장관리자로 확인해주세요.", 403);
        if (connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "프로그램을 다시 열어주세요.");
        return grant;
      } });
    return { ok: true, contractVersion: 1, realmId: hub.realmId, storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, data };
  };
  const currentPaymentRegistrationScope = () => {
    const current = authorizedSession();
    if (!current) throw new DesktopBridgeRequestError("AUTH_REQUIRED", "PC 인증이 필요합니다.", 401);
    if (getStaffWorkRole(current.requestGrant) !== "director" || current.requestGrant.storeId !== storeId || headquarters || recoveryTrial) throw new DesktopBridgeRequestError("HQ_STORE_SUBSCRIPTION_DIRECTOR_REQUIRED", "매장관리자로 확인해주세요.", 403);
    if (connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "프로그램을 다시 시작해주세요.");
    return { realmId: hub.realmId, storeId: current.requestGrant.storeId, deviceId: identity.deviceId,
      actorId: current.requestGrant.staffId, authorizationId: current.attributionGrant.authGrantId, generation: sessionGeneration, requestGrant: current.requestGrant };
  };
  paymentMethodRegistrationBridge = createStorePaymentMethodRegistrationBridge({ host: DESKTOP_BRIDGE_HOST, getPort: () => boundPort, now: () => Number(now()),
    getScope: () => currentPaymentRegistrationScope(),
    confirmRegistration: request => storeSubscriptionExchange({ action: "confirmPaymentMethodRegistration", ...request }, identity.deviceId, () => currentPaymentRegistrationScope().requestGrant) });
  const storePaymentMethodRegistration = async input => {
    if (Object.keys(input).sort().join() !== "expected,request") throw new DesktopBridgeRequestError("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID", "카드 등록 요청을 확인해주세요.");
    const scope = currentPaymentRegistrationScope();
    requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: scope.storeId, deviceId: identity.deviceId,
      actorId: scope.actorId, authorizationId: scope.authorizationId, generation: scope.generation });
    const result = await paymentMethodRegistrationBridge.handleRpc(input.request);
    if (result?.ok === true && result.contractVersion === 1) return result;
    return { ok: true, contractVersion: 1, realmId: hub.realmId, storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, data: result };
  };
  const storeTrialExchange = async (request, requesterDeviceId, assertCurrent) => {
    if (headquarters || recoveryTrial) throw new DesktopBridgeRequestError("HQ_STORE_TRIAL_DIRECTOR_REQUIRED", "현재 매장관리자로 확인해주세요.", 403);
    const data = await exchangeStoreTrial({ request, requesterDeviceId, securityStore, identity, localStoreId: storeId,
      getConnection: () => directoryCredentials?.authorityConnection?.(), now, assertCurrent: () => {
        const grant = assertCurrent();
        if (getStaffWorkRole(grant) !== "director" || grant.storeId !== storeId) throw new DesktopBridgeRequestError("HQ_STORE_TRIAL_DIRECTOR_REQUIRED", "현재 매장관리자로 확인해주세요.", 403);
        if (connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "프로그램을 다시 열어주세요.");
        return grant;
      } });
    return { ok: true, contractVersion: 1, realmId: hub.realmId, storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, data };
  };
  const currentSubscriptionSiteScope = () => {
    if (appSessions && !appSessions.suiteStatus().authenticated) throw new DesktopBridgeRequestError("AUTH_REQUIRED", "PC 관리자 잠금을 먼저 풀어주세요.", 401);
    return currentPaymentRegistrationScope();
  };
  subscriptionSiteBridge = createStoreSubscriptionSiteBridge({ getPort: () => boundPort, getScope: currentSubscriptionSiteScope, now,
    exchange: async (action, request, expected) => {
      const result = await handleCommand(action, { expected, ...(request === undefined ? {} : { request }) });
      return result.data;
    } });
  // Local identity and central session are both captured. Browser requests never
  // supply an account, destination, central credential, or native capability.
  const currentSupportSiteScope = async () => {
    const local = currentSubscriptionSiteScope();
    const expected = Object.fromEntries(["realmId", "storeId", "deviceId", "actorId", "authorizationId", "generation"].map(key => [key, local[key]]));
    const access = await (directoryCredentials?.getAccess ?? getDirectoryAccess)?.(expected);
    const latest = currentSubscriptionSiteScope();
    requireBenefitBinding(expected, Object.fromEntries(Object.keys(expected).map(key => [key, latest[key]])));
    const account = access?.master ? access.masterAccount : access?.account;
    const targetStoreId = access?.master ? access.masterAccess?.actingStoreId : account?.storeId;
    if (!access || !account || !targetStoreId || !access.sessionToken
      || (access.master ? access.masterAccess?.effectiveRole !== "director" : account.role !== "director"))
      throw new DesktopBridgeRequestError("HQ_DIRECTORY_LOGIN_REQUIRED", "현재 매장의 본사 연결을 확인해주세요.", 401);
    return { ...expected, organizationId: access.organizationId, destinationId: access.destinationId,
      centralAccountId: account.id, centralStoreId: targetStoreId, centralAuthorizationVersion: account.authorizationVersion,
      centralSessionFingerprint: createHash("sha256").update(access.sessionToken).digest("hex") };
  };
  supportSiteBridge = createStoreSupportSiteBridge({ getPort: () => boundPort, getScope: currentSupportSiteScope, now,
    exchange: async (request, scope) => {
      const expected = Object.fromEntries(["realmId", "storeId", "deviceId", "actorId", "authorizationId", "generation"].map(key => [key, scope[key]]));
      const result = await handleCommand("business-exchange", { expected, request: { action: "directory.business", storeId: scope.storeId,
        expectedDirectory: { organizationId: scope.organizationId, accountId: scope.centralAccountId,
          authorizationVersion: scope.centralAuthorizationVersion, destinationId: scope.destinationId }, request } });
      const { scope: origin, ...data } = result;
      if (origin?.schema !== "BC-HQ-BUSINESS-SCOPE-1" || origin.organizationId !== scope.organizationId || origin.storeId !== scope.centralStoreId)
        throw new DesktopBridgeRequestError("HQ_BUSINESS_SCOPE_CHANGED", "매장의 본사 연결이 바뀌었습니다.", 401);
      return data;
    } });
  function storeWorkEntitlementProofArgs(grant, requesterDeviceId) {
    const local = { deviceId: identity.deviceId, requesterDeviceId, localStoreId: storeId, authGrantId: grant.authGrantId };
    const binding = securityStore.directoryAuthorityFollowState?.(local);
    return binding ? { ...local, ...binding } : null;
  }
  let publicDesktopApproval = null;
  let publicDesktopApprovalRequest = 0;

  function currentPublicDesktopSubscription() {
    const approval = publicDesktopApproval;
    if (!approval || approval.generation !== sessionGeneration) return false;
    const current = authorizedSession();
    if (!current || current.attributionGrant.authGrantId !== approval.authorizationId) return false;
    try {
      const scope = storeWorkEntitlementProofArgs(current.requestGrant, identity.deviceId);
      if (!scope || securityStore.readStoreWorkEntitlementDenial?.(scope)?.code) return false;
      const proof = securityStore.readStoreWorkEntitlementProof?.(scope);
      return isDeepStrictEqual(proof, approval.view.proof)
        && publicDesktopSubscriptionActive(approval.view, Number(now()));
    } catch { return false; }
  }

  function assertPublicDesktopAction(action, input) {
    if (LOCAL_RUNTIME && !allowsLanCommand(action, input)) {
      throw new DesktopBridgeRequestError("EDITION_ACTION_UNAVAILABLE", "로컬 차팅에서 지원하지 않는 작업입니다.", 403);
    }
    if (DESKTOP_CHANNEL.publicRelease && !publicDesktopBridgeAllows(action, input)
      && !(publicDesktopBridgeAllows(action, input, true) && currentPublicDesktopSubscription())) {
      throw new DesktopBridgeRequestError("EDITION_ACTION_UNAVAILABLE", "현재 매장에서 사용할 수 없는 기능입니다.", 403);
    }
  }
  let currentStoreDeviceLease = null;
  function releaseCurrentStoreDeviceLease(reason = "release") {
    const lease = currentStoreDeviceLease;
    currentStoreDeviceLease = null;
    if (!lease?.leaseId) return;
    try { securityStore.releaseStoreDeviceLease?.({ leaseId: lease.leaseId, authGrantId: lease.authGrantId, deviceId: lease.deviceId, localStoreId: storeId, reason }); } catch {}
  }
  function applyStoreDeviceLease(data, requesterDeviceId, grant, { required = true, sessionGenerationFence = null } = {}) {
    if (!data?.proof) return data;
    const canMutateCurrentLease = () => requesterDeviceId === identity.deviceId && (sessionGenerationFence === null || sessionGenerationFence === sessionGeneration);
    try {
      const proofArgs = storeWorkEntitlementProofArgs(grant, requesterDeviceId);
      const proof = proofArgs ? securityStore.readStoreWorkEntitlementProof?.(proofArgs) ?? data.proof : data.proof;
      const lease = securityStore.acquireStoreDeviceLease?.({ proof, authGrantId: grant.authGrantId, deviceId: requesterDeviceId, localStoreId: storeId,
        trustedDesktopDeviceId: identity.deviceId, confirmed: data.freshness === "current" });
      if (canMutateCurrentLease()) currentStoreDeviceLease = { ...lease, proof, proofArgs, authGrantId: grant.authGrantId, deviceId: requesterDeviceId };
      else if (requesterDeviceId === identity.deviceId && lease?.leaseId) {
        try { securityStore.releaseStoreDeviceLease?.({ leaseId: lease.leaseId, authGrantId: grant.authGrantId, deviceId: requesterDeviceId, localStoreId: storeId, reason: "stale_session" }); } catch {}
      }
      return data;
    } catch (error) {
      if (canMutateCurrentLease()) currentStoreDeviceLease = { ok: false, errorCode: error.code ?? error.message, proof: data.proof,
        proofArgs: storeWorkEntitlementProofArgs(grant, requesterDeviceId), authGrantId: grant.authGrantId, deviceId: requesterDeviceId };
      if (required) throw error;
      return data;
    }
  }
  function renewCurrentStoreDeviceLease(grant) {
    if (!STORE_RELEASE_POLICY.featureTiersEnabled && !grant.masterStoreContext) return;
    const lease = currentStoreDeviceLease;
    if (!lease?.proof || !lease.deviceId || lease.ok === false) return;
    try {
      const proof = lease.proofArgs ? securityStore.readStoreWorkEntitlementProof?.(lease.proofArgs) ?? lease.proof : lease.proof;
      const renewed = securityStore.renewStoreDeviceLease?.({ proof, authGrantId: grant.authGrantId, deviceId: lease.deviceId, localStoreId: storeId,
        trustedDesktopDeviceId: identity.deviceId, confirmed: false });
      currentStoreDeviceLease = { ...renewed, proof, proofArgs: lease.proofArgs, authGrantId: grant.authGrantId, deviceId: lease.deviceId };
    } catch (error) {
      currentStoreDeviceLease = { ...lease, ok: false, errorCode: error.code ?? error.message, authGrantId: grant.authGrantId };
    }
  }
  function acquireCurrentStoreDeviceLeaseFromStoredProof(grant, { sessionGenerationFence = null } = {}) {
    if (sessionGenerationFence !== null && sessionGenerationFence !== sessionGeneration) {
      throw new DesktopBridgeRequestError("AUTH_CANCELLED", "더 새로운 직원 세션 동작으로 로그인이 취소되었습니다.", 409);
    }
    if (!STORE_RELEASE_POLICY.featureTiersEnabled && !grant.masterStoreContext) return;
    let proofArgs = null, proof = null;
    try {
      proofArgs = storeWorkEntitlementProofArgs(grant, identity.deviceId);
      proof = proofArgs ? securityStore.readStoreWorkEntitlementProof?.(proofArgs) : null;
      if (!proof) return;
      const lease = securityStore.acquireStoreDeviceLease?.({ proof, authGrantId: grant.authGrantId, deviceId: identity.deviceId, localStoreId: storeId,
        trustedDesktopDeviceId: identity.deviceId, confirmed: false });
      if (sessionGenerationFence === null || sessionGenerationFence === sessionGeneration) currentStoreDeviceLease = { ...lease, proof, proofArgs, authGrantId: grant.authGrantId, deviceId: identity.deviceId };
      else if (lease?.leaseId) {
        try { securityStore.releaseStoreDeviceLease?.({ leaseId: lease.leaseId, authGrantId: grant.authGrantId, deviceId: identity.deviceId, localStoreId: storeId, reason: "stale_session" }); } catch {}
      }
    } catch (error) {
      if (sessionGenerationFence === null || sessionGenerationFence === sessionGeneration) currentStoreDeviceLease = { ok: false, errorCode: error.code ?? error.message,
        proof, proofArgs, authGrantId: grant.authGrantId, deviceId: identity.deviceId };
    }
  }
  const storeWorkEntitlementExchange = async (request, requesterDeviceId, assertCurrent, options = {}) => {
    if (headquarters || recoveryTrial) throw new DesktopBridgeRequestError("HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "현재 매장 직원을 확인해주세요.", 403);
    if (LOCAL_RUNTIME && !allowsLanRoleCheck(request)) {
      throw new DesktopBridgeRequestError("EDITION_ACTION_UNAVAILABLE", "이 PC의 직원 권한만 확인할 수 있습니다.", 403);
    }
    const publicProbe = DESKTOP_CHANNEL.publicRelease && requesterDeviceId === identity.deviceId
      && request?.supportsRoleFeatureAccess !== true;
    const generation = sessionGeneration;
    const approvalRequest = publicProbe ? ++publicDesktopApprovalRequest : 0;
    // Ordinary PC activity renews the request grant during the same login.
    const authorizationId = publicProbe ? authorizedSession()?.attributionGrant.authGrantId : null;
    const canPublishApproval = () => authorizationId && generation === sessionGeneration
      && approvalRequest === publicDesktopApprovalRequest
      && authorizedSession()?.attributionGrant.authGrantId === authorizationId;
    let data;
    try {
      data = await exchangeStoreWorkEntitlement({ request, requesterDeviceId, securityStore, identity, localStoreId: storeId, runCentral: options.runCentral,
      preferCurrentProof: options.preferCurrentProof === true, localWorkOnly: LOCAL_RUNTIME || options.localWorkOnly === true,
      getConnection: () => directoryCredentials?.authorityConnection?.(), now, assertCurrent: () => {
        const grant = assertCurrent();
        if (!["director", "therapist"].includes(getStaffWorkRole(grant)) || grant.storeId !== storeId) throw new DesktopBridgeRequestError("HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "현재 매장 직원을 확인해주세요.", 403);
        if (connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "프로그램을 다시 열어주세요.");
        return grant;
      } });
      const grant = assertCurrent();
      if (canPublishApproval()) {
        publicDesktopApproval = publicDesktopSubscriptionActive(data, Number(now()))
          ? { generation, authorizationId, view: data } : null;
      }
      // The issuer has checked the PC registration. This read-only probe does
      // not re-enable the separately paused legacy device-capacity policy.
      if (!publicProbe) applyStoreDeviceLease(data, requesterDeviceId, grant,
        { required: options.required !== false, sessionGenerationFence: options.sessionGenerationFence ?? null });
    } catch (error) {
      if (canPublishApproval()) publicDesktopApproval = null;
      throw error;
    }
    return { ok: true, contractVersion: 1, realmId: hub.realmId, storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, data };
  };
  // A private desktop check, independent of store subscription proofs, device
  // leases and Android's existing status result. No renderer-supplied target.
  const directOfficeEnabled = !LOCAL_RUNTIME && process.platform === "win32" && process.env.BC_STORE_DIRECT_OFFICE === "1"
    && DESKTOP_CHANNEL.channel === "stable" && !headquarters && !recoveryTrial;
  let bookingInbox = null;
  async function directOfficeExchange(input, signal) {
    const request = input.directOffice;
    if (Object.keys(input).sort().join() !== "directOffice,expected" || !request
      || Object.keys(request).sort().join() !== "action,requestId" || !["status", "verify"].includes(request.action)
      || typeof request.requestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.requestId)) {
      throw new DesktopBridgeRequestError("HQ_STORE_WORK_ENTITLEMENT_INVALID", "직영 매장 확인 요청을 확인해주세요.");
    }
    const forbidden = () => { throw new DesktopBridgeRequestError("HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "현재 매장 원장과 등록 PC를 확인해주세요.", 403); };
    function capture() {
      if (!directOfficeEnabled || connectionRestartRequired || signal?.aborted
        || securityStore.getFirstOwnerStatus()?.installationKind !== "store") forbidden();
      const current = authorizedSession(), grant = current?.requestGrant;
      if (!grant || current.master || grant.masterStoreContext || grant.masterIdentity
        || grant.role !== "director" || grant.storeId !== storeId || !grant.authGrantId) forbidden();
      const binding = masterSessionBinding(current);
      requireBenefitBinding(input.expected, binding);
      const args = storeWorkEntitlementProofArgs(grant, identity.deviceId);
      const connection = directoryCredentials?.authorityConnection?.();
      if (!args || !connection?.client || args.organizationId !== connection.organizationId
        || args.destinationId !== connection.destinationId || args.destinationId !== connection.client.destinationId
        || !connection.storeIds.includes(args.centralStoreId)) forbidden();
      const { source, author, linkRevision } = securityStore.storeWorkEntitlementAuthority(args);
      const mapping = securityStore.pcCurrentAccountMapping(args);
      if (author.masterSessionId || author.role !== "director" || author.staffId !== grant.staffId
        || source.realmId !== hub.realmId || source.localStoreId !== storeId || source.deviceId !== identity.deviceId
        || source.keyFingerprint !== computePublicKeyFingerprint(identity.publicKeyPem)
        || mapping.organizationId !== args.organizationId || mapping.centralStoreId !== args.centralStoreId
        || mapping.localStoreId !== storeId || mapping.localStaffId !== grant.staffId || mapping.role !== "director"
        || mapping.centralAccountId !== author.accountId || mapping.centralAuthorizationVersion !== author.authorizationVersion
        || securityStore.readStoreWorkEntitlementDenial(args)?.code === "HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN") forbidden();
      if (current.emailLogin) {
        const access = directoryCredentials.getAccess(binding), account = access?.account;
        if (!account || access.master || account.role !== "director" || account.id !== author.accountId
          || account.authorizationVersion !== author.authorizationVersion || account.organizationId !== args.organizationId
          || account.storeId !== args.centralStoreId || access.destinationId !== args.destinationId) forbidden();
      }
      return { mapping, source, linkRevision, destinationId: args.destinationId, grantId: grant.authGrantId };
    }
    const initial = capture(), snapshot = JSON.stringify(initial);
    const assertCurrent = () => { if (JSON.stringify(capture()) !== snapshot) forbidden(); };
    const { requestDirectStoreOffice } = await import("./directStoreOffice.js");
    assertCurrent();
    const data = await requestDirectStoreOffice({ request, assertCurrent,
      identity: { deviceId: identity.deviceId, publicKeyPem: identity.publicKeyPem, privateKeyPem: identity.privateKeyPem },
      organizationId: initial.mapping.organizationId, storeId: initial.mapping.centralStoreId,
      accountId: initial.mapping.centralAccountId, authorizationVersion: initial.mapping.centralAuthorizationVersion });
    assertCurrent();
    return { ok: true, contractVersion: 1, realmId: hub.realmId, storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, data };
  }
  const storeWorkEntitlementStatus = (requesterDeviceId, assertCurrent) => {
    if (headquarters || recoveryTrial) throw new DesktopBridgeRequestError("HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "현재 매장 직원을 확인해주세요.", 403);
    const grant = assertCurrent();
    if (!["director", "therapist"].includes(getStaffWorkRole(grant)) || grant.storeId !== storeId) throw new DesktopBridgeRequestError("HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN", "현재 매장 직원을 확인해주세요.", 403);
    if (connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "프로그램을 다시 열어주세요.");
    const local = { deviceId: identity.deviceId, requesterDeviceId, localStoreId: storeId, authGrantId: grant.authGrantId };
    const unavailable = () => ({ freshness: "unavailable", evidenceState: "unavailable", proof: null });
    let data;
    // This read-only wire route is also used by old installed Android apps.
    // New clients request the role-access format explicitly through exchange.
    const binding = securityStore.directoryAuthorityFollowState(local);
    if (!binding) {
      try { securityStore.storeWorkEntitlementLocalOperation?.(local); data = { freshness: "local_operation", evidenceState: "local_operation", proof: null }; }
      catch { data = unavailable(); }
    } else {
      const args = { ...local, ...binding };
      const denial = securityStore.readStoreWorkEntitlementDenial?.(args);
      if (denial?.code) throw new DesktopBridgeRequestError(denial.code, "현재 매장 이용권을 다시 확인해주세요.", 403);
      const proof = securityStore.readStoreWorkEntitlementProof?.(args) ?? null;
      data = proof ? { freshness: storeWorkEntitlementEvidenceState(proof, Number(now())) === "current" ? "current" : "last_confirmed", evidenceState: storeWorkEntitlementEvidenceState(proof, Number(now())), proof }
        : unavailable();
    }
    assertCurrent();
    return { ok: true, contractVersion: 1, realmId: hub.realmId, storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, data };
  };
  const authorityInput = (input, context) => {
    context.assertCurrent();
    return { ...input, authGrantId: authorizedSession()?.requestGrant.authGrantId, deviceId: identity.deviceId, localStoreId: context.binding.storeId };
  };
  let pcEnrollmentEntry = null, pcEnrollmentIssuer = null;
  const managedReleaseVerificationJobs = headquarters
    ? releaseVerificationJobs ?? createReleaseVerificationJobs({ configurationPath: releaseVerificationConfigurationPath }) : null;
  const managedReleaseTransferJobs = releaseTransferJobs ?? createReleaseTransferJobs({ directory: resolve(dirname(identityPath), "release-transfer"),
    verificationConfigurationPath: headquarters ? releaseVerificationConfigurationPath : null, allowedStorageOrigins: releaseTransferAllowedStorageOrigins });
  const getPcEnrollmentEntry = () => {
    if (!pcEnrollmentEntry) pcEnrollmentEntry = (async () => {
      const directory = dirname(identityPath), stateDirectory = await preparePcEnrollmentStateDirectory(directory);
      return createPcEnrollmentEntry({ directory, stateDirectory, now: () => new Date(now()).getTime(), connectionSetup: headquartersSetup });
    })().catch(error => { pcEnrollmentEntry = null; throw error; });
    return pcEnrollmentEntry;
  };
  const directoryGateway = createDirectoryGateway({ getAccess: getDirectoryAccess, credentials: directoryCredentials,
    releaseVerificationJobs: managedReleaseVerificationJobs,
    releaseTransferJobs: managedReleaseTransferJobs,
    getAuthorityStatus: () => directoryAuthorityFollower?.status() ?? null,
    staffEnrollment: headquarters ? null : async (mode, input, request, remote, context) => {
      const method = { status: "staffEnrollmentStatus", approve: "approveStaffEnrollment", complete: "completeStaffEnrollment", cancel: "cancelStaffEnrollment" }[mode];
      const result = await securityStore[method](authorityInput(input, context), request, remote);
      if (result.completed) directoryAuthorityFollower?.wake();
      return result;
    },
    localAuthority: headquarters ? null : {
      binding: (input, context) => securityStore.directoryAuthorityFollowState(authorityInput(input, context)),
      preview: (input, context) => securityStore.previewDirectoryAuthority(authorityInput(input, context)),
      apply: (input, context) => {
        const beforeGeneration = sessionGeneration;
        const result = securityStore.applyDirectoryAuthority(authorityInput(input, context));
        // Complete this commit's own grant revocation synchronously, before a
        // status poll can observe it. This response-only marker is not stored
        // in the durable receipt and cannot authorize any subsequent request.
        const ended = result.loginRequired === true && !authorizedSession();
        directoryAuthorityFollower?.wake();
        return ended && sessionGeneration === beforeGeneration + 1 ? { ...result,
          localSessionAfterApply: { beforeGeneration, afterGeneration: sessionGeneration } } : result;
      },
      receipt: (input, context) => securityStore.directoryAuthorityReceipt(authorityInput(input, context)),
    },
    preparePcRegistration: async (input, context) => {
      const local = { securityStore, authGrantId: authorizedSession()?.requestGrant.authGrantId, deviceId: identity.deviceId,
        storeId: context.binding.storeId, privateKey: identity.privateKeyPem, assertCurrent: context.assertCurrent, setupContext: context };
      if (input?.bundle || input?.jobId || input?.resume === true) {
        const enrollmentEntry = await getPcEnrollmentEntry();
        context.assertCurrent();
        return input.resume === true ? enrollmentEntry.resume({ resume: true }, local) : input.jobId ? enrollmentEntry.poll({ jobId: input.jobId }, local)
          : enrollmentEntry.begin({ bundle: input.bundle, displayName: input.displayName }, local);
      }
      if (!directoryCredentials) throw new DesktopBridgeRequestError("HQ_PC_CONFIGURATION_REQUIRED", "본사 연결을 먼저 확인해주세요.", 503);
      return directoryCredentials.preparePcRegistration(input, local);
    },
    issuePcEnrollment: (input, remote) => {
      if (!pcEnrollmentIssuer) throw new DesktopBridgeRequestError("HQ_PC_CONFIGURATION_REQUIRED", "PC 인증서 발급 설정을 확인해주세요.", 503);
      return pcEnrollmentIssuer.issue(input, remote);
    },
    prepareDirectorySource: directoryCredentials ? (input, context) => directoryCredentials.prepareDirectorySource(input, {
      securityStore, authGrantId: authorizedSession()?.requestGrant.authGrantId, deviceId: identity.deviceId,
      storeId: context.binding.storeId, privateKey: identity.privateKeyPem, assertCurrent: context.assertCurrent,
    }) : null });
  let dailyCloseCustody = null;
  const androidTrialPackageService = createAndroidTrialPackageHost({ directory: resolve(dirname(identityPath), "android-trial-offers"),
    realmId: hub.realmId, storeId, securityStore, jobs: managedReleaseTransferJobs,
    authorize(command, context, consume) {
      return directoryGateway.androidHost({ action: "directory.releaseTransfer.androidInstallEvidence", storeId,
        expectedDirectory: command.expectedDirectory, jobId: command.jobId ?? "0".repeat(64) }, context ?? androidTrialManagerContext(), consume);
    } });
  let dailyCloseCustodyCode = null;
  let closeRedeliveryWorker = null;
  const registered = securityStore.registerTrustedDesktopDevice({
    deviceId: identity.deviceId,
    publicKeyPem: identity.publicKeyPem,
    name: "BodyConditioner desktop bridge",
    storeId,
  });
  if (!registered.ok) {
    throw new DesktopBridgeRequestError(registered.errorCode, "PC 브리지 장치 등록을 확인하지 못했습니다.", 401);
  }
  const adapter = createAuthenticatedSyncAdapter({ hub, securityStore });
  const headquartersSetup = createHeadquartersConnectionSetup({ directory: dirname(identityPath), now: () => new Date(now()).getTime(),
    getAdoptedConnection: ({ localStoreId }) => headquarters ? null : securityStore.directoryAuthorityFollowState({ deviceId: identity.deviceId, localStoreId }),
    onInstalled: async (client, { central }) => {
    subscriptionSiteBridge?.reset(); supportSiteBridge?.reset();
    if (central) {
      // One explicit restart picks one receiver/queue mode for this process.
      // Do not mix an old human session or legacy sender with the new receiver.
      connectionRestartRequired = true; centralConfigured = true;
      directoryCredentials?.invalidate();
      headquartersClient = { status: () => ({ configured: true, code: "HQ_CONNECTION_RESTART_REQUIRED" }), exchange: async () => { throw Object.assign(new Error(), { code: "HQ_CONNECTION_RESTART_REQUIRED" }); } };
      const custody = dailyCloseCustody, follower = directoryAuthorityFollower, receiver = closeRedeliveryWorker;
      dailyCloseCustody = null; directoryAuthorityFollower = null; closeRedeliveryWorker = null; dailyCloseCustodyCode = "HQ_CONNECTION_RESTART_REQUIRED";
      await Promise.allSettled([(async () => { try { await receiver?.close(); } finally { await custody?.close(); } })(), follower?.close()]);
    } else { headquartersClient = client; dailyCloseCustody?.wake(); }
  } });
  const preparedHeadquartersSetup = createHeadquartersPreparedConnectionSetup({ directory: dirname(identityPath), headquarters,
    connectionSetup: headquartersSetup, getCredentials: () => directoryCredentials,
    isRestartRequired: () => connectionRestartRequired, now: () => new Date(now()).getTime() });
  const selfRegistration = createStoreSelfRegistrationBridge({ directory: dirname(identityPath), identity, securityStore, storeId,
    connectionSetup: headquartersSetup, getPort: () => boundPort, now: () => new Date(now()).getTime(),
    getGeneration: () => sessionGeneration, isRestartRequired: () => connectionRestartRequired,
    assertAvailable: () => {
      if (headquarters || recoveryTrial) throw new DesktopBridgeRequestError("HQ_SELF_REGISTRATION_UNAVAILABLE", "새 매장 PC에서 진행해주세요.", 403);
    },
    assertEmpty: () => {
      const state = hub.getDiagnostics();
      if (state.operationCount !== 0 || state.changeCount !== 0 || state.conflictCount !== 0) {
        throw new DesktopBridgeRequestError("HQ_SELF_REGISTRATION_NOT_EMPTY", "기존 매장 자료는 새 가입으로 바꾸지 않습니다.");
      }
    } });
  const administratorCustody = createAdministratorCredentialCustody({ directory: dirname(identityPath) });
  // The native store-development channel already fences this Windows-only
  // option. Public, recovery, headquarters and mobile keep their own storage.
  const pcSignIn = directOfficeEnabled ? createPcSignInCustody({
    directory: dirname(identityPath), realmId: hub.realmId, identity, storeId,
  }) : null;
  const registeredStorage = purpose => pcSignIn ? createCentralSocialLoginStorage({
    directory: dirname(identityPath), realmId: hub.realmId, deviceId: identity.deviceId, custody: pcSignIn, purpose,
  }) : undefined;
  const emailEntry = createCentralEmailEntryBridge({ directory: dirname(identityPath), identity, securityStore, storeId,
    requestStorage: pcSignIn ?? undefined,
    connectionSetup: headquartersSetup, now: () => new Date(now()).getTime(), getGeneration: () => sessionGeneration,
    isRestartRequired: () => connectionRestartRequired,
    assertAvailable: () => { if (recoveryTrial) throw new DesktopBridgeRequestError("HQ_CENTRAL_EMAIL_UNAVAILABLE", "복원 확인을 마친 뒤 진행해주세요."); },
    assertNewStore: () => {
      if (headquarters) throw new DesktopBridgeRequestError("HQ_CENTRAL_EMAIL_NEW_PC_REQUIRED", "본사 계정은 기존 본사 관리자의 초대로 추가합니다.");
      selfRegistration.assertNoPending();
      const state = hub.getDiagnostics();
      if (state.operationCount !== 0 || state.changeCount !== 0 || state.conflictCount !== 0)
        throw new DesktopBridgeRequestError("HQ_SELF_REGISTRATION_NOT_EMPTY", "기존 매장 자료는 새 가입으로 바꾸지 않습니다.");
    } });
  const socialEntry = createCentralSocialEntryBridge({ directory: dirname(identityPath), identity, securityStore, storeId,
    ...(socialEntryExchange ? { exchange: socialEntryExchange } : {}),
    requestStorage: socialEntryRequestStorage ?? pcSignIn ?? undefined,
    connectionSetup: headquartersSetup, now: () => new Date(now()).getTime(), getGeneration: () => sessionGeneration,
    isRestartRequired: () => connectionRestartRequired,
    assertAvailable: () => {
      if (headquarters || recoveryTrial) throw new DesktopBridgeRequestError("HQ_CENTRAL_SOCIAL_ENTRY_UNAVAILABLE", "새 매장 PC에서 진행해주세요.", 403);
    },
    assertNewStore: () => {
      selfRegistration.assertNoPending(); emailEntry.assertNoPending();
      const state = hub.getDiagnostics();
      if (state.operationCount !== 0 || state.changeCount !== 0 || state.conflictCount !== 0)
        throw new DesktopBridgeRequestError("HQ_SELF_REGISTRATION_NOT_EMPTY", "기존 매장 자료는 새 가입으로 바꾸지 않습니다.");
    } });
  const administratorBrowser = createAdministratorIdentityBrowser({ getPort: () => boundPort, getGeneration: () => sessionGeneration,
    now: () => new Date(now()).getTime() });
  const administratorConnection = () => {
    if (recoveryTrial || connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_ADMIN_IDENTITY_UNAVAILABLE", "등록된 PC의 연결 준비를 확인해주세요.");
    const value = directoryCredentials?.authorityConnection?.();
    if (!value) throw new DesktopBridgeRequestError("HQ_ADMIN_IDENTITY_CONFIGURATION_REQUIRED", "본사 연결을 준비한 뒤 다시 확인해주세요.");
    return value;
  };
  const administratorContext = ({ watchCredentials = true } = {}) => {
    const session = authorizedSession(), generation = sessionGeneration;
    const source = JSON.stringify(securityStore.getDeviceAuthorizationBinding(identity.deviceId));
    let credentialGeneration = directoryCredentials?.getIdentityGeneration?.(), changingCredentials = false;
    const assertCurrent = () => {
      // Normal suite activity renews the request grant and replaces the session
      // object. Verify that fresh grant, while retaining the original login and
      // attribution boundary across the asynchronous central request.
      const current = authorizedSession();
      const sameLogin = !!current === !!session && current?.loginSession === session?.loginSession
        && current?.master === session?.master
        && current?.attributionGrant?.authGrantId === session?.attributionGrant?.authGrantId
        && current?.requestGrant?.staffId === session?.requestGrant?.staffId
        && current?.requestGrant?.role === session?.requestGrant?.role
        && current?.requestGrant?.storeId === session?.requestGrant?.storeId;
      if (generation !== sessionGeneration || !sameLogin || recoveryTrial || connectionRestartRequired
        || JSON.stringify(securityStore.getDeviceAuthorizationBinding(identity.deviceId)) !== source
        || watchCredentials && !changingCredentials && credentialGeneration !== directoryCredentials?.getIdentityGeneration?.()) {
        administratorBrowser.invalidate();
        throw new DesktopBridgeRequestError("AUTH_CANCELLED", "로그인 상태가 바뀌었습니다. 같은 복구 요청의 상태를 다시 확인해주세요.", 409);
      }
    };
    return { actor: session ? sessionActor(session.requestGrant) : null,
      binding: session ? masterSessionBinding(session) : null, assertCurrent,
      async changeCredentials(run) {
        assertCurrent(); changingCredentials = true;
        try { return await run(); }
        finally { credentialGeneration = directoryCredentials?.getIdentityGeneration?.(); changingCredentials = false; assertCurrent(); }
      } };
  };
  const administratorAccess = createAdministratorIdentityAccess({ securityStore, deviceId: identity.deviceId, localStoreId: storeId,
    headquarters, credentials: directoryCredentials, preparedHeadquarters: preparedHeadquartersSetup, selfRegistration,
    custody: administratorCustody, getConnection: administratorConnection, runDirectory: directoryGateway, now: () => new Date(now()).getTime() });
  const administratorIdentity = createAdministratorIdentityBridge({ journal: securityStore.administratorIdentityJournal,
    custody: administratorCustody, browser: administratorBrowser, getConnection: administratorConnection,
    getContext: administratorContext, ...administratorAccess, now: () => new Date(now()).getTime() });
  const centralLoginLane = createCentralLoginLane();
  // Social observations are independent from unrelated central work, but stay
  // ordered with this PC's own social commands and final session handoff.
  const socialLoginLane = createCentralLoginLane();
  const socialLogin = createCentralSocialLoginBridge({ directory: dirname(identityPath), realmId: hub.realmId,
    deviceId: identity.deviceId, now: () => new Date(now()).getTime(), getGeneration: () => sessionGeneration,
    cancellation: securityStore.pcEmailSessionStorage?.socialLoginCancellation,
    storage: socialLoginStorage ?? registeredStorage('social-login'),
    getScope() {
      if (recoveryTrial || connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CENTRAL_SOCIAL_UNAVAILABLE", "현재 PC의 본사 연결을 확인해주세요.");
      const connection = directoryCredentials?.authorityConnection?.();
      const followed = headquarters ? null : securityStore.directoryAuthorityFollowState?.({ deviceId: identity.deviceId, localStoreId: storeId });
      const centralStoreId = headquarters ? null : followed?.centralStoreId
        ?? (connection?.storeIds?.length === 1 ? connection.storeIds[0] : null);
      const device = securityStore.getDeviceAuthorizationBinding(identity.deviceId);
      if (!connection || !headquarters && !centralStoreId || !device || device.status !== 'active') {
        throw new DesktopBridgeRequestError("HQ_CENTRAL_SOCIAL_UNAVAILABLE", "현재 PC의 매장 연결을 확인해주세요.");
      }
      // The immutable PC source fences the operation even before its missing
      // staff mapping is repaired by a fresh central authentication response.
      return { connection, centralStoreId,
        binding: { device, source: { realmId: device.realmId, authorityInstanceId: device.authorityInstanceId,
          localStoreId: device.storeId, deviceId: identity.deviceId, grantEpoch: device.grantEpoch,
          keyFingerprint: device.publicKeyFingerprint } } };
    } });
  // One notice exchange at a time, independent from foreground central work.
  // Session/epoch checks below are shared; scheduling grants no extra access.
  const noticeReceptionLane = createCentralLoginLane();
  let centralLoginEpoch = 0;
  const pcRelease = !headquarters && emailSessions && directoryCredentials?.authorityConnection
    && directoryCredentials.getIdentityGeneration && directoryCredentials.forgetForExit
    ? createPcSessionRelease({ realmId: hub.realmId, deviceId: identity.deviceId, storeId, securityStore,
      protection: emailSessionProtection, now: () => new Date(now()).getTime(),
      getConnection: () => !connectionRestartRequired && !recoveryTrial ? directoryCredentials.authorityConnection() : null,
      getEpoch: () => JSON.stringify([sessionGeneration, centralLoginEpoch, directoryCredentials.getIdentityGeneration()]),
    }) : null;
  const runAdministratorIdentity = (input, signal = null) => {
    // Check the local login while queued; the identity handler captures and
    // checks the current central credential again when its turn actually starts.
    const context = administratorContext({ watchCredentials: false });
    const captured = structuredClone(input), epoch = centralLoginEpoch;
    const assertCurrent = () => {
      context.assertCurrent();
      if (epoch !== centralLoginEpoch) throw new DesktopBridgeRequestError("AUTH_CANCELLED", "본사 로그인 상태가 바뀌었습니다. 다시 확인해주세요.", 409);
    };
    const sameLocalLogin = captured.action === "protected-login"
      && Object.keys(captured).every(key => ["action", "staffId", "resumeExpiredOnly"].includes(key))
      && (captured.resumeExpiredOnly === undefined || captured.resumeExpiredOnly === true)
      && (captured.staffId === undefined || captured.staffId === context.actor?.id);
    const key = sameLocalLogin ? JSON.stringify([sessionGeneration, epoch, context.binding,
      captured.resumeExpiredOnly ? "resume-expired" : "protected-login"]) : null;
    return centralLoginLane(() => runProtectedLoginRequest({ input: captured, actor: context.actor, binding: context.binding,
      credentials: directoryCredentials, assertCurrent, login: request => administratorIdentity.handle(request) }),
    { assertCurrent, login: true, key, signal });
  };
  pcEnrollmentIssuer = createPcEnrollmentIssuerEntry({ now: () => new Date(now()).getTime(),
    loadIssuer: createProtectedPcEnrollmentIssuerLoader({ configPath: process.env.BC_HQ_PC_ENROLLMENT_ISSUER_CONFIG
      || defaultPcEnrollmentIssuerConfigPath(resolve(dirname(identityPath), "headquarters-uplink.json")) }) });

  function staffProjection(staffId) {
    return securityStore.listStaffDirectory({ includeInactive: true })
      .find((staff) => staff.id === staffId || staff.staffId === staffId)
      ?? securityStore.listMasterAuthorDirectory?.().find(staff => staff.id === staffId) ?? null;
  }

  const masterSessionBinding = session => ({ realmId: hub.realmId, deviceId: identity.deviceId,
    storeId: session.requestGrant.storeId, actorId: session.requestGrant.staffId,
    authorizationId: session.attributionGrant.authGrantId, generation: sessionGeneration });
  let retainedCentralGrant = null;
  const retainedGrantValid = saved => !!saved && !connectionRestartRequired && !recoveryTrial
    && securityStore.verifyRetainedSessionGrant?.({ authGrantId: saved.requestGrant.authGrantId,
      deviceId: identity.deviceId, staffId: saved.requestGrant.staffId, storeId: saved.requestGrant.storeId })?.ok === true;
  const forgetCentralSession = () => { retainedCentralGrant = null; directoryCredentials?.invalidate(); };
  const accountClosure = createCentralAccountClosureBridge({ directory: dirname(identityPath), realmId: hub.realmId, deviceId: identity.deviceId,
    storage: accountClosureStorage ?? registeredStorage('account-closure'), now: () => new Date(now()).getTime(),
    getConnection: () => directoryCredentials?.authorityConnection?.(),
    getContext: () => {
      const session = authorizedSession();
      if (headquarters || recoveryTrial || connectionRestartRequired || !session || session.master) throw new DesktopBridgeRequestError('HQ_ACCOUNT_CLOSURE_FORBIDDEN', '매장 자기 계정으로 온라인 로그인한 뒤 확인해주세요.', 403);
      const binding = masterSessionBinding(session), access = directoryCredentials?.getAccess(binding);
      if (!access || access.master || !['director', 'therapist'].includes(access.account?.role) || !access.account?.storeId) throw new DesktopBridgeRequestError('HQ_ACCOUNT_CLOSURE_FORBIDDEN', '현재 매장 계정의 중앙 로그인이 필요합니다.', 403);
      const epoch = centralLoginEpoch, generation = sessionGeneration;
      return { organizationId: access.organizationId, destinationId: access.destinationId, accountId: access.account.id,
        staffId: session.requestGrant.staffId, sessionToken: access.sessionToken, client: access.client, binding,
        assertCurrent: () => {
          if (sessionGeneration !== generation || epoch !== centralLoginEpoch || authorizedSession() !== session || directoryCredentials.getAccess(binding) !== access)
            throw new DesktopBridgeRequestError('HQ_ACCOUNT_CLOSURE_CHANGED', '로그인 계정이 바뀌었습니다. 다시 확인해주세요.', 409);
        } };
    },
    stopSession: async context => {
      context.assertCurrent(); securityStore.endMobileCentralStaffSessions?.(context.staffId);
      endEmailSession(currentSession, false); emailSessions?.clear();
      administratorIdentity.invalidate(); retainedCentralGrant = null; directoryCredentials?.forgetForExit();
      paymentMethodRegistrationBridge?.reset(); subscriptionSiteBridge?.reset(); supportSiteBridge?.reset();
      lanApprovalSession?.invalidateForManagerChange(); releaseCurrentStoreDeviceLease('account-closure');
      centralLoginEpoch++; sessionGeneration++; currentSession = null; appSessions.invalidateAll();
      await socialLogin.invalidate();
    } });
  const mobileCentralLogin = createMobileCentralLoginBridge({ realmId: hub.realmId,
    sourceDeviceId: identity.deviceId, localStoreId: storeId, securityStore,
    now: () => new Date(now()).getTime(), assertStaffAllowed: staffId => accountClosure.assertStaffAllowed(staffId),
    getConnection: () => headquarters || recoveryTrial || connectionRestartRequired ? null : directoryCredentials?.authorityConnection?.() });
  // The customer ledger checks the active PC director, without issuing the tablet an account.
  const releasePcCurrentSessionReader = securityStore.setPcCurrentSessionReader?.(pcCurrentMobileSession);
  const releaseMobileAccountDestinationReader = !LOCAL_RUNTIME ? securityStore.setMobileAccountDestinationReader?.(() =>
    directoryCredentials?.authorityConnection?.()?.client?.mobileAccountDestination ?? null) : null;

  function pcCurrentMobileSession() {
    const session = authorizedSession();
    if (headquarters || recoveryTrial || connectionRestartRequired || !session || session.master || !session.loginSession
      || !['director', 'therapist'].includes(session.requestGrant.role) || session.requestGrant.storeId !== storeId) return null;
    let accountMapping = null;
    try { if (!LOCAL_RUNTIME) accountMapping = securityStore.pcCurrentAccountMapping?.({ authGrantId: session.requestGrant.authGrantId,
      deviceId: identity.deviceId, localStoreId: storeId }) ?? null; }
    catch (error) { if (error?.code !== 'HQ_EMAIL_STAFF_LINK_REQUIRED' && error?.code !== 'HQ_SOURCE_DEVICE_CHANGED') throw error; }
    const configured = directoryCredentials?.authorityConnection?.()?.client?.mobileAccountDestination;
    const mobileAccountDestination = configured && accountMapping?.organizationId === configured.organizationId ? configured : null;
    return { sourceDeviceId: identity.deviceId, staffId: session.requestGrant.staffId, role: session.requestGrant.role, storeId,
      accountMapping, mobileAccountDestination,
      displayName: staffProjection(session.requestGrant.staffId)?.displayName ?? session.requestGrant.staffId,
      expiresAt: Date.parse(session.requestGrant.expiresAt),
      sessionRevision: createHash('sha256').update(JSON.stringify([identity.deviceId, session.loginSession.sessionId,
        sessionGeneration, session.requestGrant.staffId, session.requestGrant.role, storeId])).digest('hex') };
  }
  const retainCentralSession = () => {
    if (!currentSession) return;
    const saved = { requestGrant: currentSession.requestGrant, binding: masterSessionBinding(currentSession) };
    if (!currentSession.master && retainedGrantValid(saved) && directoryCredentials?.suspend?.(saved.binding)) retainedCentralGrant = saved;
    else forgetCentralSession();
  };
  const setCentralSessionHours = value => {
    if (!pcSessionHoursValid(value)) throw new DesktopBridgeRequestError("HQ_AUTH_REQUEST_INVALID", "PC 로그인 유지시간은 8~24시간으로 설정해주세요.");
    directoryCredentials?.setSessionHours?.(value);
  };
  const endMasterSession = reason => {
    if (currentSession?.master) securityStore.revokeMasterAuthGrant?.(currentSession.requestGrant.authGrantId, reason);
  };
  const endEmailSession = (session = currentSession, revokeCentral = true) => {
    if (!session?.emailLogin && !session?.localWork) return;
    securityStore.endCentralEmailSession({ authGrantId: session.requestGrant.authGrantId,
      sessionId: session.loginSession.sessionId, deviceId: identity.deviceId });
    if (revokeCentral && session.emailLogin) forgetCentralSession();
  };
  function automaticLoginContext(mode, staffId) {
    if (recoveryTrial || connectionRestartRequired) return null;
    const staff = staffProjection(staffId), state = securityStore.getStaffSecurityState(staffId);
    const device = securityStore.getDeviceAuthorizationBinding(identity.deviceId);
    if (!staff || staff.storeId !== storeId || state?.employmentState !== "active"
      || !(headquarters ? state.role === "hq" : ["director", "therapist"].includes(state.role))
      || device?.status !== "active" || device.storeId !== storeId || !["pc", "windows"].includes(device.platform)) return null;
    const subject = { staffId, role: state.role, authVersion: state.authVersion, localStoreId: storeId,
      deviceGrantEpoch: device.grantEpoch, authorityInstanceId: device.authorityInstanceId, fingerprint: device.publicKeyFingerprint };
    if (mode === "local-work") {
      const credentialFingerprint = !headquarters && localWorkCredentials?.fingerprint(staffId);
      return credentialFingerprint ? { subject, credentialFingerprint } : null;
    }
    const saved = securityStore.pcEmailSessionStorage?.read(), connection = directoryCredentials?.authorityConnection();
    return saved && connection ? { subject, credentialFingerprint: createHash("sha256").update(saved).digest("hex"),
      destinationId: connection.destinationId, organizationId: connection.organizationId } : null;
  }
  const rememberedWorkLogin = !headquarters && localWorkCredentials && securityStore.pcRememberedWorkLoginStorage
    ? createRememberedPcLocalWorkLogin({
      storage: securityStore.pcRememberedWorkLoginStorage, realmId: hub.realmId, storeId, deviceId: identity.deviceId,
      getContext: staffId => automaticLoginContext("local-work", staffId),
      ...emailSessionProtection,
    }) : null;
  const automaticLogin = !LOCAL_RUNTIME && securityStore.pcAutomaticLoginStorage ? createPcAutomaticLogin({
    storage: securityStore.pcAutomaticLoginStorage, realmId: hub.realmId, storeId, deviceId: identity.deviceId, headquarters,
    now: () => new Date(now()).getTime(), ...emailSessionProtection,
    getContext: automaticLoginContext,
    onResumeFailure(result) {
      if (currentSession?.attributionGrant?.authGrantId !== result.attributionAuthGrantId) return;
      endEmailSession(); currentSession = null; sessionGeneration += 1; appSessions?.invalidateAll();
    },
    getCurrent() {
      const current = authorizedSession();
      if (!current?.loginSession || !current.emailLogin && !current.localWork) return null;
      return { staffId: current.requestGrant.staffId, mode: current.localWork ? "local-work" : "central",
        attributionGrantId: current.attributionGrant.authGrantId, generation: sessionGeneration,
        proof: { ...current.loginSession, requestGrantId: current.requestGrant.authGrantId },
        expiresAt: Date.parse(current.requestGrant.expiresAt), sessionHours: current.pcSessionHours };
    },
    verifyProof: proof => securityStore.verifySession({ sessionId: proof.sessionId, token: proof.token,
      deviceId: identity.deviceId, requiredPurpose: "staff", touch: false }),
    revokeProof: proof => securityStore.endCentralEmailSession({ authGrantId: proof.requestGrantId,
      sessionId: proof.sessionId, deviceId: identity.deviceId }),
  }) : null;
  const masterSessionFields = session => session?.master ? {
    authorizationSource: "paired-native-master-pin", actorDisplayName: session.requestGrant.displayName,
    masterStoreContext: session.requestGrant.masterStoreContext ?? null, masterIdentity: session.requestGrant.masterIdentity ?? null,
  } : { authorizationSource: null, actorDisplayName: null, masterStoreContext: null, masterIdentity: null };
  const sessionActor = grant => ({ id: grant.staffId, role: grant.role, storeId: grant.storeId, authenticated: true,
    ...(grant.authorizationSource === "paired-native-master-pin" ? { authorizationSource: grant.authorizationSource,
      authGrantId: grant.authGrantId, masterStoreContext: grant.masterStoreContext, masterIdentity: grant.masterIdentity } : {}) });

  function authorizedSession() {
    if (!currentSession?.requestGrant) return null;
    const verified = securityStore.verifyAuthGrant({
      authGrantId: currentSession.requestGrant.authGrantId,
      deviceId: identity.deviceId,
      staffId: currentSession.requestGrant.staffId,
      storeId: currentSession.requestGrant.storeId,
    });
    const masterAccess = currentSession.master ? directoryCredentials?.getAccess(masterSessionBinding(currentSession)) : null;
    const emailAccess = currentSession.emailLogin ? directoryCredentials?.getAccess(masterSessionBinding(currentSession)) : null;
    const masterIdentity = currentSession.requestGrant.masterStoreContext ?? currentSession.requestGrant.masterIdentity;
    if (!verified.ok || (headquarters && currentSession.requestGrant.role !== "hq")
      || currentSession.emailLogin && !["email_password", "social_oidc"].includes(emailAccess?.loginProvenance)
      || currentSession.master && (masterAccess?.master !== true
        || masterAccess.masterAccess?.centralSessionId !== masterIdentity?.centralSessionId
        || masterAccess.masterAccount?.id !== currentSession.requestGrant.staffId
        || masterAccess.masterAccount?.authorizationVersion !== masterIdentity?.authorizationVersion)) {
      endMasterSession("auth-invalid");
      endEmailSession();
      if (verified.errorCode === "AUTH_GRANT_EXPIRED" && !currentSession.master) retainCentralSession();
      else forgetCentralSession();
      paymentMethodRegistrationBridge?.reset();
      subscriptionSiteBridge?.reset(); supportSiteBridge?.reset();
      releaseCurrentStoreDeviceLease("auth-invalid");
      sessionGeneration += 1;
      currentSession = null;
      appSessions?.invalidateAll();
      return null;
    }
    return currentSession;
  }

  function appSessionParentProjection() {
    const session = authorizedSession();
    if (!session) return null;
    const staff = staffProjection(session.requestGrant.staffId);
    return {
      authenticated: true,
      generation: sessionGeneration,
      expiresAt: session.requestGrant.expiresAt,
      actor: {
        staffId: session.requestGrant.staffId,
        displayName: staff?.displayName ?? session.requestGrant.staffId,
        role: session.requestGrant.role,
        storeId: session.requestGrant.storeId,
        employmentState: staff?.employmentState ?? "active",
        ...masterSessionFields(session),
      },
    };
  }

  function touchAppSessionParent() {
    const session = authorizedSession();
    if (!session || (!session.master && !session.loginSession)) return null;
    const refreshed = session.master ? securityStore.renewMasterAuthGrant(session.requestGrant.authGrantId, session.requestExpiresInMs) : securityStore.issueAuthGrant({
      sessionId: session.loginSession.sessionId,
      token: session.loginSession.token,
      deviceId: identity.deviceId,
      storeId: session.requestGrant.storeId,
      expiresInMs: session.requestExpiresInMs,
      kind: "request",
    });
    if (!refreshed.ok) {
      endMasterSession("session-expired");
      directoryCredentials?.invalidate();
      paymentMethodRegistrationBridge?.reset();
      subscriptionSiteBridge?.reset(); supportSiteBridge?.reset();
      releaseCurrentStoreDeviceLease("session-expired");
      sessionGeneration += 1;
      currentSession = null;
      appSessions?.invalidateAll();
      return null;
    }
    currentSession = { ...session, requestGrant: refreshed.authGrant };
    renewCurrentStoreDeviceLease(refreshed.authGrant);
    return appSessionParentProjection();
  }

  function lockAppSessionParent() {
    emailSessions?.clear();
    endEmailSession();
    endMasterSession("lock");
    retainCentralSession();
    paymentMethodRegistrationBridge?.reset();
    subscriptionSiteBridge?.reset(); supportSiteBridge?.reset();
    releaseCurrentStoreDeviceLease("lock");
    sessionGeneration += 1;
    currentSession = null;
    appSessions?.invalidateAll();
    automaticLogin?.clearForLock();
  }

  appSessions = createDesktopAppSessions({
    now,
    getParentSession: appSessionParentProjection,
    touchParentSession: touchAppSessionParent,
    lockParentSession: lockAppSessionParent,
    brokerOrigin: () => `http://${DESKTOP_BRIDGE_HOST}:${boundPort}`,
  });
  authorityServices = createDesktopAuthorityServices({
    now,
    brokerOrigin: () => `http://${DESKTOP_BRIDGE_HOST}:${boundPort}`,
    getStoreBinding: () => ({ realmId: hub.realmId, storeId }),
    appendProjection: async (value) => {
      if (typeof mobileWorkroomHub?.appendProjection !== "function") {
        throw new DesktopAuthorityServiceError("STORE_SERVICE_PROJECTION_UNAVAILABLE", "STORE_SERVICE_PROJECTION_UNAVAILABLE", 503);
      }
      return mobileWorkroomHub.appendProjection(value);
    },
    validateHumanSession: ({ appId, pid, appSessionToken }) => appSessions.introspect({
      appId,
      pid,
      sessionToken: appSessionToken,
    }),
    installUiSession: (value) => pushStoreServiceUiSession(value),
  });

  function requireInstallPortal() {
    if (!androidInstallPortal) {
      throw new DesktopBridgeRequestError(
        "ANDROID_INSTALL_PORTAL_UNAVAILABLE",
        "휴대폰 설치 페이지를 사용할 수 없습니다.",
        503,
      );
    }
  }

  function statusBody() {
    const session = authorizedSession();
    return {
      ...pcRelease?.status(),
      ok: true,
      platform: "windows",
      paired: true,
      managedHelper: true,
      appEdition: installationKind,
      desktopSuiteAvailable: true,
      profileState: "paired_connected",
      connectionState: "connected",
      networkConnected: true,
      networkReadiness: networkReadinessBody(),
      authenticated: Boolean(session),
      realmId: hub.realmId,
      deviceId: identity.deviceId,
      actorId: session?.requestGrant.staffId ?? null,
      lastActorId: session?.requestGrant.staffId ?? null,
      actorRole: session?.requestGrant.role ?? null,
      role: session?.requestGrant.role ?? null,
      ...masterSessionFields(session),
      // Before PIN sign-in, the desktop roster and status must refer to the
      // same configured workspace. Never infer the store from a selected row.
      storeId: session?.requestGrant.storeId ?? (directOfficeEnabled ? storeId : "STORE-DEFAULT"),
      attributionAuthGrantId: session?.attributionGrant.authGrantId ?? null,
      benefitSessionGeneration: sessionGeneration,
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
    };
  }

  function networkReadinessBody() {
    const targets = Array.isArray(networkTargets) ? networkTargets : [];
    return {
      pcServicesReady: true,
      phoneReachability: "unverified",
      externalRemoteAccess: false,
      regularLanListenerCount: targets.filter((target) => target?.networkKind === "regular-lan").length,
      hotspotListenerCount: targets.filter((target) => target?.networkKind === "hotspot").length,
    };
  }

  function signedBodyForPath(path, body) {
    return signSignedRequest({
      identity,
      body,
      path,
      nonce: randomBytes(18).toString("base64url"),
      timestamp: nowIso(now),
    });
  }

  function currentManagerPairingGrant() {
    const session = authorizedSession();
    if (!session) {
      throw new DesktopBridgeRequestError(
        DEVICE_SYNC_ERROR_CODES.AUTH_REQUIRED,
        "새 기기 연결에는 현재 PC 직원 인증이 필요합니다.",
        401,
      );
    }
    const verified = securityStore.verifyAuthGrant({
      authGrantId: session.requestGrant.authGrantId,
      deviceId: identity.deviceId,
      staffId: session.requestGrant.staffId,
      storeId: session.requestGrant.storeId,
      requiredRoles: ["director", "hq"],
    });
    if (!verified.ok) {
      throw new DesktopBridgeRequestError(
        verified.errorCode,
        verified.errorCode === SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED
          ? "새 기기 연결은 재직 중인 실장·원장 또는 본사 관리자만 열 수 있습니다."
          : "현재 PC 관리자 인증을 다시 확인해야 합니다.",
        verified.errorCode === SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED ? 403 : 401,
      );
    }
    return session;
  }

  function assertCurrentManagerPairingAccess() {
    currentManagerPairingGrant();
    return true;
  }

  function currentManagerLanBinding() {
    const session = currentManagerPairingGrant();
    const verified = securityStore.verifyAuthGrant({
      authGrantId: session.requestGrant.authGrantId,
      deviceId: identity.deviceId,
      staffId: session.requestGrant.staffId,
      storeId: session.requestGrant.storeId,
      requiredRoles: ["director", "hq"],
    });
    const staffSecurity = session.master ? { authVersion: (session.requestGrant.masterStoreContext ?? session.requestGrant.masterIdentity).authorizationVersion }
      : securityStore.getStaffSecurityState(session.requestGrant.staffId);
    return {
      sessionGeneration,
      authGrantId: session.requestGrant.authGrantId,
      deviceId: identity.deviceId,
      staffId: session.requestGrant.staffId,
      storeId: session.requestGrant.storeId,
      role: session.requestGrant.role,
      staffAuthVersion: staffSecurity.authVersion,
      deviceGrantEpoch: verified.grantEpoch,
    };
  }

  function resolveLanApprovalManagerBinding(binding) {
    const session = authorizedSession();
    if (!binding || !session?.requestGrant || binding.sessionGeneration !== sessionGeneration
      || binding.deviceId !== identity.deviceId
      || binding.staffId !== session.requestGrant.staffId
      || binding.storeId !== session.requestGrant.storeId
      || binding.role !== session.requestGrant.role) return null;
    const verified = securityStore.verifyAuthGrant({
      authGrantId: session.requestGrant.authGrantId,
      deviceId: binding.deviceId,
      staffId: binding.staffId,
      storeId: binding.storeId,
      requiredRoles: ["director", "hq"],
    });
    const staffSecurity = session.master ? { authVersion: (session.requestGrant.masterStoreContext ?? session.requestGrant.masterIdentity).authorizationVersion }
      : securityStore.getStaffSecurityState(session.requestGrant.staffId);
    if (!verified.ok || !staffSecurity
      || binding.staffAuthVersion !== staffSecurity.authVersion
      || binding.deviceGrantEpoch !== verified.grantEpoch) return null;
    return {
      sessionGeneration,
      authGrantId: session.requestGrant.authGrantId,
      deviceId: identity.deviceId,
      staffId: session.requestGrant.staffId,
      storeId: session.requestGrant.storeId,
      role: session.requestGrant.role,
      staffAuthVersion: staffSecurity.authVersion,
      deviceGrantEpoch: verified.grantEpoch,
    };
  }

  function validateLanApprovalManagerBinding(binding) {
    return resolveLanApprovalManagerBinding(binding) !== null;
  }

  function issuePairingCodeForCurrentManager() {
    const session = currentManagerPairingGrant();
    if (typeof securityStore.issuePairingCodeForAuthGrant !== "function") {
      throw new DesktopBridgeRequestError(
        "PAIRING_AUTHORIZATION_UNAVAILABLE",
        "현재 PC 관리자 인증으로 새 기기 연결을 준비할 수 없습니다.",
        503,
      );
    }
    const issued = securityStore.issuePairingCodeForAuthGrant({
      authGrantId: session.requestGrant.authGrantId,
      deviceId: identity.deviceId,
      staffId: session.requestGrant.staffId,
      storeId: session.requestGrant.storeId,
    });
    if (!issued.ok) {
      throw new DesktopBridgeRequestError(
        issued.errorCode,
        issued.errorCode === SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED
          ? "새 기기 연결은 재직 중인 실장·원장 또는 본사 관리자만 열 수 있습니다."
          : "현재 PC 관리자 인증을 다시 확인해야 합니다.",
        issued.errorCode === SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED ? 403 : 401,
      );
    }
    return issued;
  }

  function currentManagerDeviceSyncGrant() {
    const session = authorizedSession();
    if (!session) {
      throw new DesktopBridgeRequestError(DEVICE_SYNC_ERROR_CODES.AUTH_REQUIRED, "등록 기기 동기화 요청에는 PC 관리자 로그인이 필요합니다.", 401);
    }
    const verified = securityStore.verifyAuthGrant({
      authGrantId: session.requestGrant.authGrantId,
      deviceId: identity.deviceId,
      staffId: session.requestGrant.staffId,
      storeId: session.requestGrant.storeId,
      requiredRoles: ["director", "hq"],
    });
    if (!verified.ok) {
      throw new DesktopBridgeRequestError(
        verified.errorCode,
        verified.errorCode === SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED
          ? "등록 기기 동기화 요청은 실장·원장 또는 본사 관리자만 사용할 수 있습니다."
          : "현재 PC 관리자 인증을 다시 확인해야 합니다.",
        verified.errorCode === SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED ? 403 : 401,
      );
    }
    return session;
  }

  function androidTrialManagerContext(expected) {
    const session = currentManagerDeviceSyncGrant();
    const binding = expected ?? { realmId: hub.realmId, storeId: session.requestGrant.storeId, deviceId: identity.deviceId,
      actorId: session.requestGrant.staffId, authorizationId: session.attributionGrant.authGrantId, generation: sessionGeneration };
    const assertCurrent = () => {
      const current = currentManagerDeviceSyncGrant();
      requireBenefitBinding(binding, { realmId: hub.realmId, storeId: current.requestGrant.storeId, deviceId: identity.deviceId,
        actorId: current.requestGrant.staffId, authorizationId: current.attributionGrant.authGrantId, generation: sessionGeneration });
      if (headquarters || recoveryTrial || current.requestGrant.storeId !== storeId || connectionRestartRequired)
        throw new DesktopBridgeRequestError("HQ_FORBIDDEN", "현재 매장 PC 관리자 인증으로 확인해주세요.", 403);
      return sessionActor(current.requestGrant);
    };
    return { actor: assertCurrent(), headquarters: false, binding, assertCurrent };
  }

  async function handleCommand(action, input, signal = null, automaticFence = null) {
    assertPublicDesktopAction(action, input);
    if (recoveryTrial && (!new Set(["status", "first-owner-status", "staff-directory", "authenticate", "logout", "archive", "app-session-status", "suite-activity"]).has(action)
      || (action === "archive" && !["recovery.status", "recovery.complete"].includes(input?.request?.action)))) {
      throw new DesktopBridgeRequestError("ARCHIVE_TRIAL_ONLY", "복구 자료의 관리자 확인을 먼저 완료해주세요.", 403);
    }
    if (headquarters && !headquartersActions.has(action)) {
      throw new DesktopBridgeRequestError("EDITION_ACTION_UNAVAILABLE", "본사판에서는 매장 기기·고객 원본을 관리하지 않습니다.", 403);
    }
    if (action === "email-login" && ["auto-login-status", "auto-login-set", "auto-login-clear", "auto-login-resume"].includes(input?.action)) {
      if (!automaticLogin || recoveryTrial || connectionRestartRequired) throw new DesktopBridgeRequestError("PC_AUTOMATIC_LOGIN_UNAVAILABLE", "이 PC의 로그인을 먼저 확인해주세요.", 403);
      const fields = Object.keys(input).sort().join();
      if (input.action === "auto-login-set") {
        if (fields !== "action,enabled,expectedGrantId" || typeof input.enabled !== "boolean") throw new DesktopBridgeRequestError("INVALID_REQUEST", "자동 로그인 설정을 확인해주세요.");
        const current = authorizedSession();
        if (!current?.loginSession || current.attributionGrant.authGrantId !== input.expectedGrantId) throw new DesktopBridgeRequestError("PC_AUTOMATIC_LOGIN_AUTH_REQUIRED", "현재 직원으로 다시 확인해주세요.", 403);
        return input.enabled ? automaticLogin.remember(input.expectedGrantId) : automaticLogin.disable();
      }
      if (fields !== "action") throw new DesktopBridgeRequestError("INVALID_REQUEST", "로그인 요청을 확인해주세요.");
      if (input.action === "auto-login-clear") return automaticLogin.disable({ revoke: true });
      if (input.action === "auto-login-status") {
        const status = await automaticLogin.status();
        return { ...status, current: status.current ? { ...status.current,
          displayName: staffProjection(status.current.staffId)?.displayName ?? "", storeId } : null };
      }
      if (emailSigningIn) throw new DesktopBridgeRequestError("HQ_AUTH_BUSY", "다른 로그인을 확인하고 있습니다.", 409);
      return automaticLogin.resume(async (saved, fence) => {
        if (saved.mode === "central") return handleCommand("email-login", { action: "resume" }, signal, fence);
        emailSigningIn = true;
        try {
          const generation = sessionGeneration;
          await accountClosure.assertStaffAllowed(saved.staffId);
          fence();
          if (generation !== sessionGeneration || JSON.stringify(automaticLoginContext(saved.mode, saved.staffId)) !== JSON.stringify(saved.context))
            throw new DesktopBridgeRequestError("PC_AUTOMATIC_LOGIN_CHANGED", "직원과 기기 상태를 다시 확인해주세요.", 403);
          const remaining = saved.expiresAt - new Date(now()).getTime();
          const grants = securityStore.issueSyncGrantPair({ sessionId: saved.proof.sessionId, token: saved.proof.token,
            deviceId: identity.deviceId, storeId, requestExpiresInMs: remaining, attributionExpiresInMs: remaining });
          if (!grants.ok) throw new DesktopBridgeRequestError(grants.errorCode, "다시 로그인해주세요.", 403);
          if (currentSession?.loginSession?.sessionId !== saved.proof.sessionId) endEmailSession(currentSession, false);
          endMasterSession("automatic-local-work"); directoryCredentials?.forgetForExit(); retainedCentralGrant = null;
          administratorIdentity.invalidate(); paymentMethodRegistrationBridge?.reset();
          subscriptionSiteBridge?.reset(); supportSiteBridge?.reset(); lanApprovalSession?.invalidateForManagerChange();
          releaseCurrentStoreDeviceLease("automatic-local-work"); sessionGeneration += 1; appSessions.invalidateAll();
          currentSession = { ...grants, localWork: true, loginSession: { sessionId: saved.proof.sessionId, token: saved.proof.token },
            pcSessionHours: saved.sessionHours, requestExpiresInMs: remaining };
          acquireCurrentStoreDeviceLeaseFromStoredProof(grants.requestGrant, { sessionGenerationFence: sessionGeneration });
          return { ok: true, realmId: hub.realmId, deviceId: identity.deviceId, actorId: saved.staffId, role: saved.context.subject.role,
            storeId, displayName: staffProjection(saved.staffId).displayName, attributionAuthGrantId: grants.attributionGrant.authGrantId,
            expiresAt: grants.requestGrant.expiresAt, benefitSessionGeneration: sessionGeneration, localWork: true };
        } finally { emailSigningIn = false; }
      });
    }
    if (!automaticFence && (action === "authenticate" || action === "authenticate-account"
      || action === "email-login" && ["login", "resume", "local-work-unlock", "local-work-setup"].includes(input?.action)
      || action === "social-login" && ["begin", "cancel"].includes(input?.action))) await automaticLogin?.disable({ revoke: false });
    if (action === "authority-service-issue") return authorityServices.issue(input);
    if (action === 'account-closure') {
      if (headquarters || recoveryTrial || connectionRestartRequired) throw new DesktopBridgeRequestError('HQ_ACCOUNT_CLOSURE_FORBIDDEN', '매장 계정에서만 확인할 수 있습니다.', 403);
      return accountClosure.handle(input);
    }
    if (action === "authority-service-bind-process") return authorityServices.bindProcess(input);
    if (action === "authority-service-status") return authorityServices.status(input);
    if (action === "app-session-issue") return appSessions.issue(input);
    if (action === "app-session-bind-process") return appSessions.bindProcess(input);
    if (action === "app-session-status") {
      const status = appSessions.suiteStatus(input);
      return DESKTOP_CHANNEL.publicRelease
        ? { ...status, publicSubscriptionActive: status.authenticated === true && currentPublicDesktopSubscription() }
        : status;
    }
    if (action === "app-session-revoke") return appSessions.revokeLaunch(input);
    if (action === "suite-activity") {
      if (input.centralSessionHours !== undefined && ["director", "hq"].includes(authorizedSession()?.requestGrant.role)) setCentralSessionHours(input.centralSessionHours);
      // The duration is fixed at PIN login. Renderer activity/settings must not extend it.
      return appSessions.suiteActivity({ idleLockMinutes: (authorizedSession()?.pcSessionHours ?? DEFAULT_CENTRAL_SESSION_HOURS) * 60 });
    }
    if (action === "status") return statusBody();
    if (action === "update-startup-observe") return observeStartupHub(input);
    if (action === "staff-private-access") {
      if (headquarters || recoveryTrial || DESKTOP_CHANNEL.validation || DESKTOP_CHANNEL.publicRelease) {
        throw new DesktopBridgeRequestError("STAFF_PRIVATE_UNAVAILABLE", "매장 PC에서만 외부 접속을 관리할 수 있습니다.", 403);
      }
      const manager = currentManagerPairingGrant().requestGrant;
      const expected = input.action === "list" ? "action" : "action,approvalId";
      if (manager.role !== "director" || !["list", "allow", "revoke"].includes(input.action)
        || Object.keys(input).sort().join() !== expected
        || expected !== "action" && !/^[a-f0-9]{64}$/.test(input.approvalId ?? "")) {
        throw new DesktopBridgeRequestError("STAFF_PRIVATE_NOT_APPROVED", "매장관리자와 연결된 기기를 확인해주세요.", 403);
      }
      const available = staffPrivateIngressAvailable();
      if (!available && input.action === "allow") {
        throw new DesktopBridgeRequestError("STAFF_PRIVATE_UNAVAILABLE", "PC의 비공개 접속을 준비하지 못했습니다.", 503);
      }
      return { available, entries: securityStore.manageStaffPrivateAccess({ action: input.action,
        approvalId: input.approvalId, managerStaffId: manager.staffId, storeId: manager.storeId }) };
    }
    if (action.startsWith("lan-approval-")) {
      if (!lanApprovalSession) {
        throw new DesktopBridgeRequestError("LAN_APPROVAL_UNAVAILABLE", "LAN 승인을 사용할 수 없습니다.", 503);
      }
      const expectedFields = {
        "lan-approval-start": ["endpoint"],
        "lan-approval-status": [],
        "lan-approval-approve": ["sessionId", "transcriptHash", "matches"],
        "lan-approval-reject": ["sessionId", "transcriptHash"],
        "lan-approval-cancel": ["sessionId"],
      }[action];
      if (Object.keys(input).some((field) => !expectedFields.includes(field))) {
        throw new DesktopBridgeRequestError("LAN_APPROVAL_INVALID_REQUEST", "LAN 승인 명령 필드가 올바르지 않습니다.");
      }
      if (action === "lan-approval-start") {
        return lanApprovalSession.start({
          managerBinding: currentManagerLanBinding(),
          endpoint: input.endpoint,
        });
      }
      const managerBinding = currentManagerLanBinding();
      if (action === "lan-approval-status") return lanApprovalSession.pcStatus(managerBinding);
      if (action === "lan-approval-approve") return lanApprovalSession.pcApprove(managerBinding, input);
      if (action === "lan-approval-reject") return lanApprovalSession.pcReject(managerBinding, input);
      if (action === "lan-approval-cancel") return lanApprovalSession.pcCancel(managerBinding, input);
    }
    if (action === "first-owner-status") {
      if (typeof securityStore.getFirstOwnerStatus !== "function") {
        throw new DesktopBridgeRequestError("FIRST_OWNER_BOOTSTRAP_UNAVAILABLE", "최초 책임자 설정을 사용할 수 없습니다.", 503);
      }
      return {
        ...securityStore.getFirstOwnerStatus(),
        ...await firstRunRecovery.status(),
        selfRegistration: LOCAL_RUNTIME || headquarters || recoveryTrial ? { enabled: false, pending: false } : selfRegistration.availability(),
        emailEntry: LOCAL_RUNTIME || recoveryTrial ? { enabled: false, pending: false } : { ...emailEntry.availability(), signupAllowed: !headquarters },
        socialEntry: LOCAL_RUNTIME || headquarters || recoveryTrial ? { enabled: false, pending: false } : socialEntry.availability(),
        networkReadiness: networkReadinessBody(),
      };
    }
    if (action === "create-first-owner") {
      if (!LOCAL_RUNTIME) {
        socialEntry.assertNoPending();
        emailEntry.assertNoPending();
        selfRegistration.assertNoPending();
      }
      if (typeof securityStore.createFirstOwner !== "function") {
        throw new DesktopBridgeRequestError("FIRST_OWNER_BOOTSTRAP_UNAVAILABLE", "최초 책임자 설정을 사용할 수 없습니다.", 503);
      }
      return firstRunRecovery.createOwner(() => securityStore.createFirstOwner({
        displayName: input.displayName,
        pin: input.pin,
        ...(LOCAL_RUNTIME ? { localStoreName: input.storeName ?? null } : {}),
      }));
    }
    if (action === "first-run-recovery") {
      if (!LOCAL_RUNTIME) { socialEntry.assertNoPending(); selfRegistration.assertNoPending(); emailEntry.assertNoPending(); }
      return firstRunRecovery.handle(input);
    }
    if (action === "store-self-registration") { socialEntry.assertNoPending(); emailEntry.assertNoPending(); return firstRunRecovery.createOwner(() => selfRegistration.handle(input)); }
    if (action === "central-email-entry") { socialEntry.assertNoPending(); return firstRunRecovery.createOwner(() => emailEntry.handle(input)); }
    if (action === "social-entry") return directOfficeEnabled
      ? socialEntry.handleSetup(input, firstRunRecovery)
      : firstRunRecovery.createOwner(() => socialEntry.handle(input));
    if (action === "device-sync-status") {
      if (typeof securityStore.listRemoteSyncRequestDevices !== "function") {
        throw new DesktopBridgeRequestError("DEVICE_SYNC_REQUEST_UNAVAILABLE", "등록 기기 동기화 요청을 사용할 수 없습니다.", 503);
      }
      const manager = currentManagerDeviceSyncGrant();
      return {
        ok: true,
        devices: securityStore.listRemoteSyncRequestDevices({
          actorStaffId: manager.requestGrant.staffId,
          storeId: manager.requestGrant.storeId,
          deviceId: input.deviceId,
        }),
        syntheticDataOnly: true,
        realCustomerDataAllowed: false,
      };
    }
    if (action === "device-sync-request") {
      if (typeof securityStore.createRemoteSyncRequest !== "function") {
        throw new DesktopBridgeRequestError("DEVICE_SYNC_REQUEST_UNAVAILABLE", "등록 기기 동기화 요청을 사용할 수 없습니다.", 503);
      }
      const manager = currentManagerDeviceSyncGrant();
      return securityStore.createRemoteSyncRequest({
        actorStaffId: manager.requestGrant.staffId,
        storeId: manager.requestGrant.storeId,
        deviceId: input.deviceId,
        idempotencyKey: input.idempotencyKey,
      });
    }
    if (action === "staff-directory") {
      const session = authorizedSession();
      const managerView = !!session && MANAGER_ROLES.has(session.requestGrant.role);
      return {
        ok: true,
        realmId: hub.realmId,
        deviceId: identity.deviceId,
        staffMembers: securityStore.listStaffDirectory({ includeInactive: managerView, ...(directOfficeEnabled ? { pcLogin: true } : {}) })
          // Managers still need the original directory to repair a legacy assignment.
          .filter(staff => !directOfficeEnabled || managerView || staff.storeId === storeId)
          .filter(staff => LOCAL_RUNTIME ? staff.role !== "hq" && staff.storeId === storeId : !headquarters || staff.role === "hq"),
        supportingAuthors: securityStore.listMasterAuthorDirectory?.() ?? [],
        syntheticDataOnly: true,
      };
    }
    if (action === "manage-staff" && ["recovery-approve", "recovery-complete", "recovery-cancel"].includes(input.action)) {
      if (headquarters || Object.keys(input).sort().join() !== "action,input") {
        throw new DesktopBridgeRequestError("PIN_RECOVERY_PC_REQUIRED", "매장 PC에서 직원 PIN을 복구해 주세요.", 403);
      }
      // This branch intentionally works on the lock screen. A fresh manager
      // PIN or the narrowly scoped approval is required, never a claimed role.
      // It does not log the manager in or replace any existing work session.
      const method = { "recovery-approve": "approveStaffPinRecovery", "recovery-complete": "completeStaffPinRecovery", "recovery-cancel": "cancelStaffPinRecovery" }[input.action];
      if (typeof securityStore[method] !== "function") throw new DesktopBridgeRequestError("PIN_RECOVERY_UNAVAILABLE", "직원 PIN 복구를 사용할 수 없습니다.", 503);
      return securityStore[method](identity.deviceId, input.input);
    }
    if (action === "manage-staff" && ["director-recovery-status", "director-recovery-request", "director-recovery-cancel", "director-recovery-complete",
      "director-recovery-email-preview", "director-recovery-email-send", "director-recovery-email-verify"].includes(input.action)) {
      if (headquarters || recoveryTrial || Object.keys(input).sort().join() !== "action,input" || !securityStore.recoverDirectorPin) {
        throw new DesktopBridgeRequestError("HQ_PIN_RECOVERY_UNAVAILABLE", "등록된 원본 매장 PC에서 복구해 주세요.", 403);
      }
      // The locked screen cannot nominate a receiver/store/device or approve
      // itself. Private connection + committed central identity mapping only.
      const connection = () => {
        if (connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "새 본사 연결을 적용하려면 프로그램을 전체 종료하고 다시 열어주세요.");
        return directoryCredentials?.authorityConnection?.() ?? null;
      };
      connection();
      return securityStore.recoverDirectorPin(input.action.slice("director-recovery-".length),
        { deviceId: identity.deviceId, localStoreId: storeId }, input.input, connection);
    }
    if (action === "administrator-identity") return runAdministratorIdentity(input, signal);
    if (action === "social-login" && !["finish", "resume-entry"].includes(input?.action)) {
      const entry = socialEntry.availability();
      if (entry.entryResumeAvailable === true) {
        if (input?.action === 'providers' && Object.keys(input).join() === 'action') return {
          available: true, entry: true, entryResumeAvailable: true,
          providers: [{ provider: entry.provider, enabled: true }],
        };
        if (input?.action === 'status' && Object.keys(input).join() === 'action') return socialEntry.handle(input);
        // An explicit new identity attempt or cancellation ends the old entry.
        // A restored registration must not silently revive a previous account.
        if (input?.action === 'cancel' || input?.action === 'begin') {
          await socialEntry.handle({ action: 'cancel' });
          if (input.action === 'cancel') return { available: true, state: 'cancelled' };
        }
      }
      if (input?.action === 'cancel') {
        if (Object.keys(input).join() !== 'action') throw new DesktopBridgeRequestError('HQ_CENTRAL_SOCIAL_REQUEST_INVALID', '취소 요청을 확인해주세요.');
        return socialLogin.localCancel();
      }
      const generation = sessionGeneration;
      const cancellation = socialLogin.getCancellationGeneration();
      const assertCurrent = () => { if (generation !== sessionGeneration || cancellation !== socialLogin.getCancellationGeneration())
        throw new DesktopBridgeRequestError("AUTH_CANCELLED", "다른 계정 작업이 먼저 처리되었습니다.", 409); };
      // Observations do not replace central credentials or send business writes.
      // A slow receipt/authority job must not hide an already completed login.
      // The broker retains its own single-flight and scope/cancellation checks.
      if (input?.action === 'providers' || input?.action === 'status') {
        if (signal?.aborted) throw new DesktopBridgeRequestError("AUTH_CANCELLED", "요청 대기가 취소되었습니다.", 409);
        assertCurrent();
        const result = await socialLoginLane(() => socialLogin.handle(input), { assertCurrent, signal });
        assertCurrent();
        return result;
      }
      return centralLoginLane(() => socialLoginLane(() => socialLogin.handle(input), { assertCurrent, signal }), { assertCurrent, signal });
    }
    if (action === "email-login" && ["local-work-status", "local-work-setup", "local-work-unlock", "local-work-forget"].includes(input?.action)) {
      const failLocal = code => { throw new DesktopBridgeRequestError(code, "이 PC의 업무 로그인을 확인해주세요.", 403); };
      if (headquarters || recoveryTrial || connectionRestartRequired || !localWorkCredentials) failLocal("PC_LOCAL_WORK_UNAVAILABLE");
      const subjectFor = staffId => {
        const staff = staffProjection(staffId), state = securityStore.getStaffSecurityState(staffId);
        const device = securityStore.getDeviceAuthorizationBinding(identity.deviceId);
        if (staff?.storeId !== storeId || state?.employmentState !== "active" || !["director", "therapist"].includes(state.role)
          || device?.status !== "active" || device.storeId !== storeId || !["pc", "windows"].includes(device.platform)) return null;
        return { staffId, role: state.role, authVersion: state.authVersion, localStoreId: storeId,
          deviceGrantEpoch: device.grantEpoch, authorityInstanceId: device.authorityInstanceId, fingerprint: device.publicKeyFingerprint };
      };
      const fields = Object.keys(input).sort().join();
      if (input.action === "local-work-status") {
        if (fields !== "action") failLocal("PC_LOCAL_WORK_UNAVAILABLE");
        const current = authorizedSession();
        const rememberedStaffId = rememberedWorkLogin ? await rememberedWorkLogin.staffId().catch(() => null) : null;
        return { available: true, canSetUp: current?.emailLogin === true && !!subjectFor(current.requestGrant.staffId),
          ...(rememberedWorkLogin ? { canRememberWorkPassword: true, rememberedStaffId } : {}),
          accounts: localWorkCredentials.staffIds().filter(id => subjectFor(id)).map(id => ({ id, displayName: staffProjection(id).displayName })) };
      }
      if (input.action === "local-work-forget") {
        if (fields !== "action" || !rememberedWorkLogin) failLocal("PC_LOCAL_WORK_UNAVAILABLE");
        rememberedWorkLogin.clear();
        return { ok: true };
      }
      const setup = input.action === "local-work-setup";
      const hasPreference = !setup && Object.hasOwn(input, "rememberOnPc");
      const useRememberedPassword = !setup && Object.hasOwn(input, "useRememberedPassword");
      const hasPasswordPreference = !setup && Object.hasOwn(input, "rememberWorkPassword");
      const unlockFields = ["action", "centralSessionHours", "staffId", useRememberedPassword ? "useRememberedPassword" : "password"];
      if (hasPreference) unlockFields.push("rememberOnPc");
      if (hasPasswordPreference) unlockFields.push("rememberWorkPassword");
      if (fields !== (setup ? "action,expectedGrantId,password,staffId" : unlockFields.sort().join())
        || hasPreference && typeof input.rememberOnPc !== "boolean"
        || hasPasswordPreference && (!rememberedWorkLogin || typeof input.rememberWorkPassword !== "boolean")
        || useRememberedPassword && (!rememberedWorkLogin || input.useRememberedPassword !== true || hasPasswordPreference))
        failLocal("PC_LOCAL_WORK_UNAVAILABLE");
      if (emailSigningIn) failLocal("HQ_AUTH_BUSY");
      const current = setup ? authorizedSession() : null;
      if (setup && (!current?.emailLogin || current.requestGrant.staffId !== input.staffId
        || current.attributionGrant.authGrantId !== input.expectedGrantId)) failLocal("PC_LOCAL_WORK_SETUP_LOGIN_REQUIRED");
      const subject = subjectFor(setup ? current.requestGrant.staffId : input.staffId);
      if (!subject) failLocal("PC_LOCAL_WORK_CREDENTIAL_CHANGED");
      const generation = sessionGeneration, scope = JSON.stringify(subject);
      const assertCurrent = () => {
        if (generation !== sessionGeneration || connectionRestartRequired || JSON.stringify(subjectFor(subject.staffId)) !== scope
          || setup && authorizedSession() !== current) failLocal("PC_LOCAL_WORK_CREDENTIAL_CHANGED");
      };
      emailSigningIn = true;
      try {
        await accountClosure.assertStaffAllowed(subject.staffId);
        assertCurrent();
        if (setup) {
          const request = { action: "issue", requestId: randomUUID(), supportsFreeLight: true };
          const grant = () => { assertCurrent(); return current.requestGrant; };
          try {
            await storeWorkEntitlementExchange(request, identity.deviceId, grant, { localWorkOnly: true, required: false });
          } catch (error) {
            if (error?.code !== "HQ_STORE_WORK_ENTITLEMENT_REQUIRED") throw error;
            await storeWorkEntitlementExchange(request, identity.deviceId, grant, { required: false });
          }
          await localWorkCredentials.configure(subject, input.password, assertCurrent);
          return { ok: true };
        }
        const loginStartedAt = Date.now(), hours = input.centralSessionHours;
        const remembered = useRememberedPassword ? await rememberedWorkLogin.forUnlock(subject.staffId) : null;
        const assertUnlockCurrent = () => { assertCurrent(); remembered?.assertCurrent(); };
        await localWorkCredentials.verify(subject, remembered?.password ?? input.password, assertUnlockCurrent);
        await socialLogin.invalidate();
        assertUnlockCurrent();
        const session = securityStore.authenticatePcLocalWork({ ...subject, deviceId: identity.deviceId, hours });
        const grants = securityStore.issueSyncGrantPair({ sessionId: session.sessionId, token: session.token, deviceId: identity.deviceId,
          storeId, requestExpiresInMs: hours * 3_600_000, attributionExpiresInMs: hours * 3_600_000 });
        if (!grants.ok) failLocal(grants.errorCode);
        endEmailSession(currentSession, false);
        endMasterSession("local-work");
        directoryCredentials?.forgetForExit();
        retainedCentralGrant = null;
        administratorIdentity.invalidate();
        paymentMethodRegistrationBridge?.reset();
        subscriptionSiteBridge?.reset(); supportSiteBridge?.reset();
        lanApprovalSession?.invalidateForManagerChange();
        releaseCurrentStoreDeviceLease("local-work");
        sessionGeneration += 1;
        appSessions.invalidateAll();
        const established = { ...grants, localWork: true, loginSession: { sessionId: session.sessionId, token: session.token },
          pcSessionHours: hours, requestExpiresInMs: hours * 3_600_000 };
        currentSession = established;
        acquireCurrentStoreDeviceLeaseFromStoredProof(grants.requestGrant, { sessionGenerationFence: sessionGeneration });
        // Commit the opt-in before reporting success to the window that can now close.
        let automaticLoginPreference = "off";
        if (input.rememberOnPc === true) {
          automaticLoginPreference = "not-saved";
          try {
            if (automaticLogin && (await automaticLogin.remember(grants.attributionGrant.authGrantId)).enabled) {
              automaticLoginPreference = "saved";
            }
          } catch { /* The verified sign-in remains usable when the preference cannot be saved. */ }
          if (authorizedSession() !== established) failLocal("PC_LOCAL_WORK_CREDENTIAL_CHANGED");
        }
        let rememberedPasswordPreference = "off";
        if (hasPasswordPreference) {
          try {
            if (input.rememberWorkPassword) {
              await rememberedWorkLogin.save(subject.staffId, input.password, () => {
                if (connectionRestartRequired || authorizedSession() !== established) failLocal("PC_LOCAL_WORK_CREDENTIAL_CHANGED");
              });
              rememberedPasswordPreference = "saved";
            } else rememberedWorkLogin.clear();
          } catch { rememberedPasswordPreference = "not-saved"; }
          if (authorizedSession() !== established) failLocal("PC_LOCAL_WORK_CREDENTIAL_CHANGED");
        }
        return { ok: true, realmId: hub.realmId, deviceId: identity.deviceId, actorId: subject.staffId, role: subject.role, storeId,
          displayName: staffProjection(subject.staffId).displayName, attributionAuthGrantId: grants.attributionGrant.authGrantId,
          expiresAt: grants.requestGrant.expiresAt, benefitSessionGeneration: sessionGeneration, localWork: true, loginResponseAt: loginStartedAt,
          ...(hasPreference ? { automaticLoginPreference } : {}),
          ...(hasPasswordPreference ? { rememberedPasswordPreference } : {}) };
      } finally { emailSigningIn = false; input.password = ""; }
    }
    if (action === "email-login" || action === "social-login") {
      const social = action === "social-login";
      const entryResume = social && input?.action === 'resume-entry';
      if (input?.action === "status" && Object.keys(input).join() === "action") return {
        available: !!directoryCredentials?.loginEmail && !recoveryTrial && !connectionRestartRequired, ...emailSessions?.status() };
      const resume = !social && input?.action === "resume";
      if (!emailSessions || !directoryCredentials?.loginEmail || recoveryTrial || connectionRestartRequired
        || social && (!directoryCredentials?.loginSocial || !['finish', 'resume-entry'].includes(input?.action)
          || !(entryResume ? Object.keys(input ?? {}).join() === 'action'
            : ["action", "accountId,action"].includes(Object.keys(input ?? {}).sort().join())))
        || !social && (Object.keys(input ?? {}).sort().join() !== (resume ? "action" : "action,centralSessionHours,email,password")
          || !resume && input.action !== "login")) throw new DesktopBridgeRequestError("HQ_EMAIL_LOGIN_UNAVAILABLE", "현재 PC의 중앙 연결을 먼저 확인해주세요.", 403);
      if (emailSigningIn) throw new DesktopBridgeRequestError("HQ_AUTH_BUSY", "로그인을 확인하고 있습니다. 잠시 기다려주세요.", 409);
      emailSigningIn = true;
      const generation = ++sessionGeneration;
      const socialCancellation = socialLogin.getCancellationGeneration();
      let saved, established = null, loginHours = input.centralSessionHours, loginResponseAt, replacement;
      try {
      const deviceBoundary = JSON.stringify(securityStore.getDeviceAuthorizationBinding(identity.deviceId));
      const followed = headquarters ? null : securityStore.directoryAuthorityFollowState?.({ deviceId: identity.deviceId, localStoreId: storeId });
      const connection = directoryCredentials.authorityConnection();
      const assertCurrent = () => {
        automaticFence?.();
        if (generation !== sessionGeneration || connectionRestartRequired || social && socialCancellation !== socialLogin.getCancellationGeneration()
          || JSON.stringify(securityStore.getDeviceAuthorizationBinding(identity.deviceId)) !== deviceBoundary
          || directoryCredentials.authorityConnection()?.destinationId !== connection?.destinationId) {
          throw new DesktopBridgeRequestError("AUTH_CANCELLED", "다른 로그인 또는 연결 변경이 먼저 처리되었습니다.", 409);
        }
      };
        // Fence local access synchronously. Never revoke an old PC credential
        // on the strength of a submitted name, an OAuth poll or a resume.
        if (pcRelease && currentSession?.emailLogin) {
          endEmailSession(currentSession, false);
          directoryCredentials.forgetForExit();
        } else endEmailSession();
        administratorIdentity.invalidate(); endMasterSession("email-login");
        currentSession = null; appSessions.invalidateAll(); retainedCentralGrant = null;
        paymentMethodRegistrationBridge?.reset(); subscriptionSiteBridge?.reset(); supportSiteBridge?.reset();
        lanApprovalSession?.invalidateForManagerChange(); releaseCurrentStoreDeviceLease("account-change");
        const centralStoreId = headquarters ? null : followed?.centralStoreId
          ?? (connection?.storeIds?.length === 1 ? connection.storeIds[0] : null);
        if (!connection || !headquarters && !centralStoreId) throw new DesktopBridgeRequestError("HQ_EMAIL_STAFF_LINK_REQUIRED", "이 PC의 매장 연결을 확인해주세요.", 403);
        if (resume) {
          saved = await emailSessions.load(assertCurrent);
          if (!saved || saved.destinationId !== connection.destinationId || saved.organizationId !== connection.organizationId
            || securityStore.getStaffSecurityState(saved.staffId)?.authVersion !== saved.localAuthVersion) {
            emailSessions.clear(); throw new DesktopBridgeRequestError("HQ_EMAIL_SESSION_CHANGED", "이메일과 비밀번호로 다시 로그인해주세요.", 403);
          }
        } else {
          pcRelease?.capture();
          emailSessions.clear();
          if (!social) setCentralSessionHours(input.centralSessionHours);
        }
        if (!social) await socialLogin.invalidate();
        const loginContext = {
          local: { headquarters, centralStoreId }, assertCurrent,
          loginProvenance: saved?.loginProvenance,
          async establish({ account, expiresAt, staffInstallation }) {
            assertCurrent();
            if (saved && (account.id !== saved.accountId || account.authorizationVersion !== saved.authorizationVersion || expiresAt !== saved.expiresAt)) {
              throw new DesktopBridgeRequestError("HQ_EMAIL_SESSION_CHANGED", "계정 권한이 변경됐습니다. 다시 로그인해주세요.", 403);
            }
            if (social && staffInstallation) securityStore.completeSocialStaffInstallation({ account, installation: staffInstallation,
              destinationId: connection.destinationId, deviceId: identity.deviceId, localStoreId: storeId, assertCurrent });
            if (!headquarters && typeof securityStore.centralLoginMappingContext === 'function') {
              const mapping = { destinationId: connection.destinationId, deviceId: identity.deviceId, localStoreId: storeId };
              try { securityStore.centralLoginMappingContext(mapping, account); }
              catch (error) {
                if (error.code !== 'HQ_EMAIL_STAFF_LINK_REQUIRED') throw error;
                let snapshot;
                try {
                  snapshot = await connection.client.pullAuthority({ schema: 'BC-HQ-AUTHORITY-PULL-1',
                    organizationId: connection.organizationId, storeId: account.storeId, deviceId: identity.deviceId });
                } catch { throw error; }
                assertCurrent();
                securityStore.recoverCentralLoginMapping({ ...mapping, account, snapshot, assertCurrent });
              }
            }
            const login = securityStore.authenticateCentralEmail({ account, expiresAt, destinationId: connection.destinationId,
              deviceId: identity.deviceId, localStoreId: storeId });
            if (saved && login.session.staffId !== saved.staffId) throw new DesktopBridgeRequestError("HQ_EMAIL_STAFF_LINK_REQUIRED", "직원 연결을 확인해주세요.", 403);
            const remaining = expiresAt - new Date(now()).getTime();
            const grants = securityStore.issueSyncGrantPair({ sessionId: login.session.sessionId, token: login.session.token,
              deviceId: identity.deviceId, storeId, requestExpiresInMs: remaining, attributionExpiresInMs: remaining });
            if (!grants.ok) throw new DesktopBridgeRequestError(grants.errorCode, "현재 PC 로그인 권한을 확인해주세요.", 403);
            try { await accountClosure.assertStaffAllowed(login.session.staffId); assertCurrent(); }
            catch (error) { securityStore.endCentralEmailSession({ authGrantId: grants.requestGrant.authGrantId, sessionId: login.session.sessionId, deviceId: identity.deviceId }); throw error; }
            established = { requestGrant: grants.requestGrant, attributionGrant: grants.attributionGrant, emailLogin: true,
              pcSessionHours: resume ? Math.max(8, Math.min(24, Math.ceil(remaining / 3_600_000))) : loginHours,
              loginSession: { sessionId: login.session.sessionId, token: login.session.token }, requestExpiresInMs: remaining };
            const staff = staffProjection(grants.requestGrant.staffId);
            return { binding: masterSessionBinding(established), result: { ok: true, realmId: hub.realmId, deviceId: identity.deviceId,
              actorId: staff.id, displayName: staff.displayName, actorRole: staff.role, role: staff.role, storeId,
              attributionAuthGrantId: grants.attributionGrant.authGrantId, expiresAt: grants.requestGrant.expiresAt,
              benefitSessionGeneration: sessionGeneration, syntheticDataOnly: true } };
          },
          async remember(value) {
            assertCurrent();
            const staffId = established.requestGrant.staffId, staff = staffProjection(staffId);
            const row = { ...value, staffId, displayName: staff.displayName,
              localAuthVersion: securityStore.getStaffSecurityState(staffId).authVersion };
            replacement = pcRelease?.stamp(row) ?? row;
            await emailSessions.save(replacement, assertCurrent);
          },
        };
        const completeSocialSession = (exchange, { sessionHours, assertCurrent: assertSocialCurrent }) => {
            loginHours = sessionHours; setCentralSessionHours(sessionHours);
            return directoryCredentials.loginSocial(async () => {
              const response = await exchange();
              loginResponseAt = Date.now();
              return response;
            }, { ...loginContext,
              assertCurrent() { loginContext.assertCurrent(); assertSocialCurrent(); } });
        };
        const result = await centralLoginLane(() => social ? socialLoginLane(() => entryResume
          ? socialEntry.resumeLogin(completeSocialSession)
          : socialLogin.handle(input, { completeSession: completeSocialSession }), { assertCurrent, login: true, signal }) : directoryCredentials.loginEmail(resume ? { sessionToken: saved.sessionToken }
          : { email: input.email, password: input.password }, loginContext), { assertCurrent, login: true, signal });
        assertCurrent();
        // A social entry also has to finish its own durable receipt before a
        // previous PC login may be returned. A resume never disposes a token.
        const release = !resume && established && replacement && pcRelease
          ? await pcRelease.confirm(pcRelease.take(), { replacement }) : {};
        assertCurrent(); currentSession = established;
        return { ...result, ...release, ...(loginResponseAt === undefined ? {} : { loginResponseAt }) };
      } catch (error) {
        if (established) endEmailSession(established, false);
        if (generation === sessionGeneration) { endEmailSession(); directoryCredentials.invalidate(); currentSession = null; appSessions.invalidateAll(); emailSessions.clear(); }
        throw error;
      } finally { emailSigningIn = false; if (typeof input.password === "string") input.password = ""; }
    }
    if (action === "authenticate-account") {
      await socialLogin.invalidate();
      endEmailSession();
      emailSessions?.clear();
      administratorIdentity.invalidate();
      if (Object.keys(input).filter(key => key !== "centralSessionHours").sort().join() !== "loginName,pin" || !directoryCredentials?.loginAccount || recoveryTrial || connectionRestartRequired) {
        throw new DesktopBridgeRequestError("HQ_MASTER_UNAVAILABLE", "본사 연결을 확인한 등록 PC에서 로그인해주세요.", 403);
      }
      setCentralSessionHours(input.centralSessionHours ?? DEFAULT_CENTRAL_SESSION_HOURS);
      endMasterSession("account-change");
      forgetCentralSession(); paymentMethodRegistrationBridge?.reset(); subscriptionSiteBridge?.reset(); supportSiteBridge?.reset();
      lanApprovalSession?.invalidateForManagerChange(); releaseCurrentStoreDeviceLease("account-change");
      const authenticateGeneration = ++sessionGeneration;
      currentSession = null; appSessions.invalidateAll();
      const followed = headquarters ? null : securityStore.directoryAuthorityFollowState?.({ deviceId: identity.deviceId, localStoreId: storeId });
      if (!headquarters && !followed) throw new DesktopBridgeRequestError("HQ_MASTER_STORE_PC_REQUIRED", "중앙에 등록된 매장 PC를 확인해주세요.", 403);
      const deviceBoundary = JSON.stringify(securityStore.getDeviceAuthorizationBinding(identity.deviceId));
      const assertCurrent = () => {
        if (authenticateGeneration !== sessionGeneration || connectionRestartRequired
          || JSON.stringify(securityStore.getDeviceAuthorizationBinding(identity.deviceId)) !== deviceBoundary
          || !headquarters && JSON.stringify(securityStore.directoryAuthorityFollowState({ deviceId: identity.deviceId, localStoreId: storeId })) !== JSON.stringify(followed)) {
          throw new DesktopBridgeRequestError("AUTH_CANCELLED", "더 새로운 로그인 또는 PC 등록 변경이 먼저 처리되었습니다.", 409);
        }
      };
      // Master login uses the same lane as automatic authority/close reads.
      // Recheck the captured PC and login generation after waiting; never send
      // a superseded login or replay an already-started request.
      const result = await centralLoginLane(() => directoryCredentials.loginAccount({ loginName: input.loginName, pin: input.pin }, {
        local: { realmId: hub.realmId, deviceId: identity.deviceId, storeId, headquarters, centralStoreId: headquarters ? null : followed.centralStoreId },
        assertCurrent,
        establish({ principal, expiresAt }) {
          assertCurrent();
          const pcSessionHours = input.centralSessionHours ?? DEFAULT_CENTRAL_SESSION_HOURS;
          const requestExpiresInMs = pcSessionHours * 3_600_000;
          const grants = securityStore.issueMasterAuthGrantPair({ principal, expiresAt, deviceId: identity.deviceId, requestExpiresInMs });
          currentSession = { ...grants, master: true, pcSessionHours, requestExpiresInMs };
          return { binding: masterSessionBinding(currentSession), result: { ok: true, realmId: hub.realmId, deviceId: identity.deviceId,
            actorId: principal.id, actorRole: "hq", role: "hq", displayName: principal.displayName, storeId,
            attributionAuthGrantId: grants.attributionGrant.authGrantId, expiresAt: grants.requestGrant.expiresAt,
            benefitSessionGeneration: sessionGeneration, ...masterSessionFields(currentSession), syntheticDataOnly: true } };
        },
      }), { assertCurrent, login: true, signal });
      assertCurrent(); return result;
    }
    if (action === "authenticate") {
      await accountClosure.assertStaffAllowed(input.staffId);
      await socialLogin.invalidate();
      endEmailSession();
      emailSessions?.clear();
      administratorIdentity.invalidate();
      setCentralSessionHours(input.centralSessionHours ?? DEFAULT_CENTRAL_SESSION_HOURS);
      retainCentralSession();
      if (retainedCentralGrant?.requestGrant.staffId !== input.staffId || !retainedGrantValid(retainedCentralGrant)) forgetCentralSession();
      endMasterSession("staff-change");
      currentSession = null;
      paymentMethodRegistrationBridge?.reset();
      subscriptionSiteBridge?.reset(); supportSiteBridge?.reset();
      lanApprovalSession?.invalidateForManagerChange();
      const authenticateGeneration = sessionGeneration + 1;
      sessionGeneration = authenticateGeneration;
      appSessions.invalidateAll();
      if (LOCAL_RUNTIME && staffProjection(input.staffId)?.role === "hq") {
        throw new DesktopBridgeRequestError("ROLE_NOT_ALLOWED", "이 PC의 매장 직원으로 로그인해 주세요.", 403);
      }
      if (headquarters && staffProjection(input.staffId)?.role !== "hq") {
        throw new DesktopBridgeRequestError("ROLE_NOT_ALLOWED", "이 본사 PC에 등록된 본사 계정으로 로그인하세요.", 403);
      }
      const staff = staffProjection(input.staffId);
      if ((input.storeId != null && input.storeId !== storeId) || (staff && staff.storeId !== storeId)) {
        throw new DesktopBridgeRequestError("STAFF_STORE_MISMATCH", "직원의 소속 매장과 현재 PC의 매장이 다릅니다. 관리자에게 매장 연결 확인을 요청하세요. PIN과 기존 기록은 유지됩니다.", 403);
      }
      const login = await securityStore.authenticateStaff({
        staffId: input.staffId,
        pin: input.pin,
        deviceId: identity.deviceId,
        desktopSessionHours: input.centralSessionHours ?? DEFAULT_CENTRAL_SESSION_HOURS,
      });
      if (authenticateGeneration !== sessionGeneration) {
        throw new DesktopBridgeRequestError("AUTH_CANCELLED", "더 새로운 직원 세션 동작으로 로그인이 취소되었습니다.", 409);
      }
      if (!login.ok) return { ok: false, errorCode: login.errorCode };
      const grantPair = securityStore.issueSyncGrantPair({
        sessionId: login.session.sessionId,
        token: login.session.token,
        deviceId: identity.deviceId,
        storeId,
        requestExpiresInMs: input.requestExpiresInMs ?? input.expiresInMs ?? (input.centralSessionHours ?? DEFAULT_CENTRAL_SESSION_HOURS) * 3_600_000,
        attributionExpiresInMs: input.attributionExpiresInMs ?? (input.centralSessionHours ?? DEFAULT_CENTRAL_SESSION_HOURS) * 3_600_000,
      });
      if (authenticateGeneration !== sessionGeneration) {
        throw new DesktopBridgeRequestError("AUTH_CANCELLED", "더 새로운 직원 세션 동작으로 로그인이 취소되었습니다.", 409);
      }
      if (!grantPair.ok) return { ok: false, errorCode: grantPair.errorCode };
      currentSession = {
        requestGrant: grantPair.requestGrant,
        attributionGrant: grantPair.attributionGrant,
        loginSession: {
          sessionId: login.session.sessionId,
          token: login.session.token,
        },
        pcSessionHours: input.centralSessionHours ?? DEFAULT_CENTRAL_SESSION_HOURS,
        requestExpiresInMs: input.requestExpiresInMs ?? input.expiresInMs ?? (input.centralSessionHours ?? DEFAULT_CENTRAL_SESSION_HOURS) * 3_600_000,
      };
      const centralResumed = retainedGrantValid(retainedCentralGrant)
        && directoryCredentials?.resume?.(retainedCentralGrant.binding, masterSessionBinding(currentSession)) === true;
      if (!centralResumed) directoryCredentials?.invalidate();
      retainedCentralGrant = null;
      if (!LOCAL_RUNTIME && !headquarters && !recoveryTrial) {
        acquireCurrentStoreDeviceLeaseFromStoredProof(grantPair.requestGrant, { sessionGenerationFence: authenticateGeneration });
        // A newly self-registered owner already has a protected central
        // credential. Do not make local PIN success wait on the central network.
        // The existing credential helper discards results after logout/change.
        const binding = { realmId: hub.realmId, storeId: grantPair.requestGrant.storeId, deviceId: identity.deviceId,
          actorId: grantPair.requestGrant.staffId, authorizationId: grantPair.attributionGrant.authGrantId, generation: authenticateGeneration };
        if (!centralResumed && !securityStore.administratorIdentityJournal.pointerFor(grantPair.requestGrant.staffId)) void selfRegistration.loginForOwner({ staffId: grantPair.requestGrant.staffId, credentials: directoryCredentials,
          context: { binding, assertCurrent: () => {
            const current = authorizedSession();
            if (sessionGeneration !== authenticateGeneration || current?.requestGrant.authGrantId !== grantPair.requestGrant.authGrantId) {
              throw new DesktopBridgeRequestError("HQ_DIRECTORY_SESSION_CHANGED", "현재 관리자 로그인을 다시 확인해주세요.");
            }
          } } }).catch(() => {});
      }
      if (!LOCAL_RUNTIME && !centralResumed && !recoveryTrial && ["director", "hq"].includes(grantPair.requestGrant.role)
        && securityStore.administratorIdentityJournal.pointerFor(grantPair.requestGrant.staffId)) {
        // A recovered credential replaces only this account's protected pointer.
        // Reuse it on the next local PIN login without delaying offline work.
        void runAdministratorIdentity({ action: "protected-login", staffId: grantPair.requestGrant.staffId }).catch(() => {});
      }
      return {
        ok: true,
        realmId: hub.realmId,
        deviceId: identity.deviceId,
        actorId: grantPair.requestGrant.staffId,
        actorRole: grantPair.requestGrant.role,
        role: grantPair.requestGrant.role,
        storeId: grantPair.requestGrant.storeId,
        attributionAuthGrantId: grantPair.attributionGrant.authGrantId,
        expiresAt: grantPair.requestGrant.expiresAt,
        syntheticDataOnly: true,
      };
    }
    if (action === "logout") {
      const automaticInvalidation = automaticLogin?.disable({ revoke: true });
      const explicit = pcRelease && [undefined, "logout", "explicit_logout"].includes(input.reason) && !emailSigningIn
        && (!currentSession || currentSession.emailLogin) && !retainedCentralGrant;
      const active = explicit && currentSession ? directoryCredentials.getAccess(masterSessionBinding(currentSession)) : null;
      const encrypted = explicit && (!currentSession || active) ? pcRelease.capture() : null;
      pcRelease?.take();
      if (encrypted && active) {
        endEmailSession(currentSession, false);
        directoryCredentials.forgetForExit();
      } else endEmailSession();
      emailSessions?.clear();
      // Fence the browser operation immediately, but never let a custody write
      // failure keep an existing local account signed in.
      const socialInvalidation = socialLogin.invalidate();
      administratorIdentity.invalidate();
      if (input.reason === "idle_lock") {
        let automaticFailure;
        try { await automaticInvalidation; } catch (error) { automaticFailure = error; }
        lockAppSessionParent(); await socialInvalidation;
        if (automaticFailure) throw automaticFailure;
        return statusBody();
      }
      endMasterSession("logout");
      forgetCentralSession();
      paymentMethodRegistrationBridge?.reset();
      subscriptionSiteBridge?.reset(); supportSiteBridge?.reset();
      lanApprovalSession?.invalidateForManagerChange();
      releaseCurrentStoreDeviceLease("logout");
      sessionGeneration += 1;
      currentSession = null;
      appSessions.invalidateAll();
      rememberedWorkLogin?.clear();
      const receipt = encrypted ? pcRelease.confirm(encrypted, { active }) : {};
      const [, , release] = await Promise.all([socialInvalidation, automaticInvalidation, receipt]);
      return { ...statusBody(), ...release };
    }
    if (action === "android-install-portal-status") {
      requireInstallPortal();
      return androidInstallPortal.status();
    }
    if (action === "android-install-portal-open") {
      requireInstallPortal();
      return androidInstallPortal.openSession();
    }
    if (action === "android-install-portal-close") {
      requireInstallPortal();
      return androidInstallPortal.closeSession();
    }

    const session = authorizedSession();
    if (!session) {
      throw new DesktopBridgeRequestError(DEVICE_SYNC_ERROR_CODES.AUTH_REQUIRED, "PC 직원 인증이 필요합니다.", 401);
    }
    if (action === "customer-signature-exchange") {
      if (!customerSignatureService || Object.keys(input).sort().join() !== "expected,request"
        || !input.request || Array.isArray(input.request)
        || !["devices", "prepare", "list", "read", "end", "portal-poll", "portal-complete", "terminal-ledger-approve", "terminal-ledger-password", "prepare-intake", "submit-pc-intake", "list-intakes", "read-intake", "link-intake", "purge-intakes", "survey-relay-setup", "survey-relay-status", "survey-relay-poll", "survey-feedback-list", "survey-feedback-read"].includes(input.request.action)) {
        throw new DesktopBridgeRequestError("CUSTOMER_SIGNATURE_INVALID", "서명 문서 요청을 확인해주세요.");
      }
      const request = input.request, requestAction = request.action;
      const source = securityStore.administratorIdentityLocalContext({ deviceId: identity.deviceId, localStoreId: storeId }).source;
      let targetBinding = null;
      const assertCurrent = () => {
        assertPublicDesktopAction(action, input);
        const current = authorizedSession();
        requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId, deviceId: identity.deviceId,
          actorId: current?.requestGrant.staffId, authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
        if (!current || headquarters || current.master || current.requestGrant.storeId !== storeId
          || !["director", "therapist"].includes(current.requestGrant.role)) {
          throw new DesktopBridgeRequestError("CUSTOMER_SIGNATURE_PC_REQUIRED", "현재 매장 직원으로 확인해주세요.", 403);
        }
        if (connectionRestartRequired || JSON.stringify(securityStore.administratorIdentityLocalContext({
          deviceId: identity.deviceId, localStoreId: storeId }).source) !== JSON.stringify(source)) {
          throw new DesktopBridgeRequestError("CUSTOMER_SIGNATURE_SOURCE_CHANGED", "매장 PC의 연결이 바뀌었습니다. 다시 확인해주세요.", 409);
        }
        if (["prepare","prepare-intake"].includes(requestAction)) {
          const binding = requireCustomerSignaturePhone(securityStore, { realmId: hub.realmId, storeId, deviceId: request.targetDeviceId });
          if (targetBinding && JSON.stringify(binding) !== targetBinding) {
            throw new DesktopBridgeRequestError("CUSTOMER_SIGNATURE_DEVICE_CHANGED", "서명을 받을 휴대기기의 연결이 바뀌었습니다.", 409);
          }
          targetBinding ??= JSON.stringify(binding);
        }
        return current.requestGrant;
      };
      const grant = assertCurrent();
      let data;
      if (requestAction === "devices") {
        if (Object.keys(request).join() !== "action") throw new DesktopBridgeRequestError("CUSTOMER_SIGNATURE_INVALID", "휴대기기 조회 요청을 확인해주세요.");
        const devices=customerSignatureDevices(securityStore,{realmId:hub.realmId,storeId});
        data={devices:customerSignatureService.presentDevices?.(devices)??devices};
      } else {
        const payload = { ...request }; delete payload.action;
        data = await customerSignatureService.handle(requestAction, payload, { deviceId: identity.deviceId, actorId: grant.staffId,
          role: grant.role, platform: "pc", storeId, authGrantId: grant.authGrantId, assertCurrent });
      }
      assertCurrent();
      return customerSignatureEnvelope(customerSignatureService, identity.deviceId, data);
    }
    if (action === "booking-inbox") {
      if (!directOfficeEnabled || session.master || session.requestGrant.role !== "director" ||
          !input.expected || !input.request || Object.keys(input).sort().join() !== "expected,request")
        throw new DesktopBridgeRequestError("BOOKING_ROLE", "매장 개발판에서 원장으로 로그인해 주세요.", 403);
      const context = androidTrialManagerContext(input.expected);
      const { createBookingSyncService } = await import("./bookingSyncService.js");
      context.assertCurrent();
      bookingInbox ??= createBookingSyncService({identityPath});
      const response = await bookingInbox.handle(input.request, context, signal);
      context.assertCurrent();
      return response;
    }
    if (action === 'live-caption') {
      const grant = session.requestGrant;
      const generation = sessionGeneration;
      const assertCurrent = () => {
        const current = authorizedSession();
        if (!current || headquarters || current.master || generation !== sessionGeneration
          || current.requestGrant.staffId !== grant.staffId || current.requestGrant.storeId !== grant.storeId
          || grant.storeId !== storeId || !['director', 'therapist'].includes(current.requestGrant.role)) {
          throw new DesktopBridgeRequestError('LIVE_CAPTION_FORBIDDEN', '현재 매장 직원으로 확인해 주세요.', 403);
        }
      };
      assertCurrent();
      if (!liveCaptionService) throw new DesktopBridgeRequestError('LIVE_CAPTION_MODEL_REQUIRED', '로컬 자막 모델을 준비해 주세요.', 503);
      if (Object.keys(input).sort().join() !== 'lane,request' || !input.request || !['desk', 'capture'].includes(input.lane)) {
        throw new DesktopBridgeRequestError('LIVE_CAPTION_INVALID', '녹음 요청을 확인해 주세요.', 400);
      }
      const context = { storeId: grant.storeId, actorId: grant.staffId, deviceId: identity.deviceId, role: grant.role,
        generation, authorizationId: session.attributionGrant.authGrantId, assertCurrent };
      const request = input.request;
      if (input.lane === 'capture') return liveCaptionService.capture(request, context);
      if (request.action === 'devices') {
        if (Object.keys(request).length !== 1) throw new DesktopBridgeRequestError('LIVE_CAPTION_INVALID', '기기 조회 요청을 확인해 주세요.', 400);
        const devices = customerSignatureDevices(securityStore, { realmId: hub.realmId, storeId });
        const available = customerSignatureService?.presentDevices?.(devices) ?? devices;
        return { devices: [{ id: identity.deviceId, kind: 'pc', label: '이 PC' }, ...available.map(device => ({
          id: device.deviceId, kind: device.customerOnly || device.deviceKind === 'tablet' ? 'tablet' : 'phone',
          label: device.displayName,
        }))] };
      }
      if (['open', 'open-tablet', 'tablet-status'].includes(request.action)) {
        if (request.action !== 'open' || request.targetDeviceId !== identity.deviceId) {
          requireCustomerSignaturePhone(securityStore, { realmId: hub.realmId, storeId, deviceId: request.targetDeviceId });
        }
        const workspace = hub.getRecordHead('customerWorkspaces', request.customerId)?.payload;
        if (workspace?.storeId !== storeId || workspace.customer?.deletedAt
          || !workspace.visits?.some(visit => visit.id === request.visitId && !visit.deletedAt)) {
          throw new DesktopBridgeRequestError('LIVE_CAPTION_VISIT_REQUIRED', '현재 고객의 방문을 먼저 저장해 주세요.', 409);
        }
      }
      return liveCaptionService.desk(request, context);
    }
    if (action === 'chart-live-exchange') {
      const grant = session.requestGrant, staff = staffProjection(grant.staffId);
      requireBenefitBinding(input.expected, {realmId:hub.realmId, storeId:grant.storeId, deviceId:identity.deviceId,
        actorId:grant.staffId, authorizationId:session.attributionGrant.authGrantId, generation:sessionGeneration});
      return chartLiveRelay(hub).exchange(input.request, {storeId:grant.storeId, deviceId:identity.deviceId,
        staffId:grant.staffId, displayName:staff?.displayName ?? grant.staffId, role:grant.role, origin:'pc'},
        () => authorizedSession()?.requestGrant.authGrantId === grant.authGrantId);
    }
    if (action === "archive") {
      if (!archiveService || Object.keys(input).sort().join() !== "expected,request" || !input.request) throw new DesktopBridgeRequestError("ARCHIVE_UNAVAILABLE", "자료 보관 서비스를 확인해주세요.");
      const assertSession = () => {
        const current = authorizedSession();
        requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId, deviceId: identity.deviceId,
          actorId: current?.requestGrant.staffId, authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
        if (!MANAGER_ROLES.has(current.requestGrant.role)) throw new DesktopBridgeRequestError("ARCHIVE_FORBIDDEN", "운영 관리 계정으로 확인해주세요.", 403);
      };
      assertSession(); const result = await archiveService.handle(input.request, input.expected); assertSession(); return result;
    }
    if (action === "store-work-entitlement-status") {
      if (Object.hasOwn(input, "directOffice")) return directOfficeExchange(input, signal);
      if (Object.keys(input).sort().join() !== "expected") throw new DesktopBridgeRequestError("HQ_STORE_WORK_ENTITLEMENT_INVALID", "매장 이용권 조회 요청을 확인해주세요.");
      return storeWorkEntitlementStatus(identity.deviceId, () => {
        const current = authorizedSession();
        requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId, deviceId: identity.deviceId,
          actorId: current?.requestGrant.staffId, authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
        if (!current) throw new DesktopBridgeRequestError("AUTH_REQUIRED", "직원 인증이 필요합니다.", 401);
        return current.requestGrant;
      });
    }
    if (action === "store-device-usage-status") {
      if (Object.keys(input).sort().join() !== "expected") throw new DesktopBridgeRequestError("HQ_STORE_TRIAL_INVALID", "매장 이용 요청을 확인해주세요.");
      const current = authorizedSession();
      requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId, deviceId: identity.deviceId,
        actorId: current?.requestGrant.staffId, authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
      if (!current) throw new DesktopBridgeRequestError("AUTH_REQUIRED", "직원 인증이 필요합니다.", 401);
      if (getStaffWorkRole(current.requestGrant) !== "director" || current.requestGrant.storeId !== storeId) throw new DesktopBridgeRequestError("HQ_STORE_TRIAL_DIRECTOR_REQUIRED", "현재 매장관리자로 확인해주세요.", 403);
      const data = securityStore.readStoreDeviceUsageStatus?.({ authGrantId: current.requestGrant.authGrantId, requesterDeviceId: identity.deviceId,
        localStoreId: storeId, trustedDesktopDeviceId: identity.deviceId }) ?? null;
      requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId, deviceId: identity.deviceId,
        actorId: current?.requestGrant.staffId, authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
      return { ok: true, contractVersion: 1, realmId: hub.realmId, storeId, syntheticDataOnly: true, realCustomerDataAllowed: false,
        data: data ?? { policy: { status: "unavailable", checkedAt: new Date(now()).toISOString(), evidenceState: "unavailable", periodKind: null, periodId: null, periodState: null, periodStartsAt: null, periodEndsAt: null, graceUntil: null, planId: null, settingsRevision: null, capturedAt: null, proofIssuedAt: null, limit: null, errorCode: "HQ_STORE_DEVICE_USAGE_UNAVAILABLE" },
          usage: { status: "unavailable", checkedAt: new Date(now()).toISOString(), counts: null, errorCode: "HQ_STORE_DEVICE_USAGE_UNAVAILABLE" } } };
    }
    if (action === "store-payment-method-registration") {
      return storePaymentMethodRegistration(input);
    }
    if (action === "store-support-site") {
      if (Object.keys(input).sort().join() !== "expected,request") throw new DesktopBridgeRequestError("HQ_STORE_SUPPORT_SITE_INVALID", "사이트 연결 요청을 확인해주세요.");
      const scope = currentSubscriptionSiteScope();
      requireBenefitBinding(input.expected, { realmId: scope.realmId, storeId: scope.storeId, deviceId: scope.deviceId,
        actorId: scope.actorId, authorizationId: scope.authorizationId, generation: scope.generation });
      const data = await supportSiteBridge.start(input.request);
      // Recheck the renderer's binding after asynchronous central-session capture.
      const latest = currentSubscriptionSiteScope();
      try { requireBenefitBinding(input.expected, { realmId: latest.realmId, storeId: latest.storeId, deviceId: latest.deviceId,
        actorId: latest.actorId, authorizationId: latest.authorizationId, generation: latest.generation }); }
      catch (error) { supportSiteBridge.reset(); throw error; }
      return { ok: true, contractVersion: 1, realmId: hub.realmId, storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, data };
    }
    if (action === "store-subscription-site") {
      if (Object.keys(input).sort().join() !== "expected,request") throw new DesktopBridgeRequestError("HQ_STORE_SUBSCRIPTION_SITE_INVALID", "사이트 연결 요청을 확인해주세요.");
      const scope = currentPaymentRegistrationScope();
      requireBenefitBinding(input.expected, { realmId: scope.realmId, storeId: scope.storeId, deviceId: scope.deviceId,
        actorId: scope.actorId, authorizationId: scope.authorizationId, generation: scope.generation });
      const data = subscriptionSiteBridge.start(input.request);
      return { ok: true, contractVersion: 1, realmId: hub.realmId, storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, data };
    }
    if (action === "store-trial-exchange" || action === "store-subscription-exchange" || action === "store-plan-exchange" || action === "store-work-entitlement-exchange") {
      const reuse = action === "store-work-entitlement-exchange" && input.preferCurrentProof === true;
      if (Object.keys(input).sort().join() !== (reuse ? "expected,preferCurrentProof,request" : "expected,request")) throw new DesktopBridgeRequestError("HQ_STORE_TRIAL_INVALID", "매장 이용 요청을 확인해주세요.");
      const assertSession = () => {
        const current = authorizedSession();
        requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId, deviceId: identity.deviceId,
          actorId: current?.requestGrant.staffId, authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
        if (!current) throw new DesktopBridgeRequestError("AUTH_REQUIRED", "직원 인증이 필요합니다.", 401);
        return current.requestGrant;
      };
      return (action === "store-plan-exchange" ? storePlanExchange : action === "store-work-entitlement-exchange" ? storeWorkEntitlementExchange : action === "store-subscription-exchange" ? storeSubscriptionExchange : storeTrialExchange)(input.request, identity.deviceId, assertSession,
        { preferCurrentProof: reuse, localWorkOnly: currentSession?.localWork === true,
          runCentral: task => centralLoginLane(task, { assertCurrent: assertSession, signal }) });
    }
    if (action === "update-install-prepare") {
      if (Object.keys(input).sort().join() !== "expected,expectedDirectory,jobId,operationId,storeId")
        throw new DesktopBridgeRequestError("HQ_RELEASE_TRANSFER_REQUEST_INVALID", "설치 준비 요청을 확인해주세요.");
      const assertSession = () => {
        const current = authorizedSession();
        requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId, deviceId: identity.deviceId,
          actorId: current?.requestGrant.staffId, authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
        if (!current || headquarters || recoveryTrial || current.requestGrant.storeId !== storeId || input.storeId !== storeId
          || !["director", "hq"].includes(getStaffWorkRole(current.requestGrant)))
          throw new DesktopBridgeRequestError("HQ_FORBIDDEN", "현재 매장 운영 권한으로 확인해주세요.", 403);
        if (connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "작성 내용을 저장한 뒤 프로그램을 다시 열어주세요.");
        return sessionActor(current.requestGrant);
      };
      const { expected, ...fields } = input;
      return directoryGateway.prepareInstallation({ action: "directory.releaseTransfer.prepareInstallation", ...fields },
        { actor: assertSession(), headquarters, binding: expected, assertCurrent: assertSession, readRuntimeFormats() {
          assertSession();
          const formats = readRuntimeInstallationFormats({ hub, securityStore, mobileWorkroomHub, benefitService, audioStore });
          assertSession(); return formats;
        } });
    }
    if (action === "business-exchange") {
      const noticeScheduling = Object.hasOwn(input, "scheduling");
      if (Object.keys(input).sort().join() !== (noticeScheduling ? "expected,request,scheduling" : "expected,request")
        || noticeScheduling && (input.scheduling !== "notices" || !isNoticeReceptionRequest(input.request)))
        throw new DesktopBridgeRequestError("HQ_REQUEST_INVALID", "본사 요청을 확인해주세요.");
      if (input.request?.action?.startsWith("directory.androidTrial.")) {
        return androidTrialPackageService.manage(input.request, androidTrialManagerContext(input.expected));
      }
      if (input.request?.action === "documents.offlineScope") {
        return readScheduledNoticeOfflineScope({ request: input.request, securityStore, identity, localStoreId: storeId,
          getConnection: () => directoryCredentials?.authorityConnection?.(), assertCurrent: () => {
            const current = authorizedSession();
            requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId, deviceId: identity.deviceId,
              actorId: current?.requestGrant.staffId, authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
            if (!current || headquarters || recoveryTrial || current.requestGrant.storeId !== storeId) throw new DesktopBridgeRequestError("HQ_FORBIDDEN", "현재 매장관리자로 확인해주세요.", 403);
            if (connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "작성 내용을 저장한 뒤 프로그램을 다시 열어주세요.");
            return current.requestGrant;
          } });
      }
      if (input.request?.action === "customer.paper.policy") {
        return readCustomerPaperPolicy({ request: input.request, securityStore, identity, localStoreId: storeId,
          getConnection: () => directoryCredentials?.authorityConnection?.(), assertCurrent: () => {
            const current = authorizedSession();
            requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId, deviceId: identity.deviceId,
              actorId: current?.requestGrant.staffId, authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
            if (!current || headquarters || recoveryTrial || !["director", "therapist"].includes(getStaffWorkRole(current.requestGrant))
              || current.requestGrant.storeId !== storeId) throw new DesktopBridgeRequestError("HQ_PAPER_POLICY_FORBIDDEN", "현재 매장 직원으로 확인해주세요.", 403);
            if (connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "작성 내용을 저장한 뒤 프로그램을 다시 열어주세요.");
            return current.requestGrant;
          } });
      }
      if (input.request?.action === "employee.documents") {
        return exchangeEmployeeDocuments({ request: input.request, securityStore, identity, localStoreId: storeId,
          getConnection: () => directoryCredentials?.authorityConnection?.(), now, assertCurrent: () => {
            const current = authorizedSession();
            requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId, deviceId: identity.deviceId,
              actorId: current?.requestGrant.staffId, authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
            if (!current || headquarters || current.requestGrant.storeId !== storeId) throw new DesktopBridgeRequestError("HQ_FORBIDDEN", "현재 매장 직원으로 확인해주세요.", 403);
            if (connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "작성 내용을 저장한 뒤 프로그램을 전체 종료하고 다시 열어주세요.");
            return current.requestGrant;
          } });
      }
      const assertSession = () => {
        const current = authorizedSession();
        requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId, deviceId: identity.deviceId,
          actorId: current?.requestGrant.staffId, authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
        if (!["director", "hq"].includes(getStaffWorkRole(current.requestGrant)) || (input.request.storeId !== current.requestGrant.storeId && getStaffWorkRole(current.requestGrant) !== "hq")) throw new DesktopBridgeRequestError("HQ_FORBIDDEN", "매장 운영 권한으로 확인해주세요.", 403);
        return sessionActor(current.requestGrant);
      };
      const assertStoreHardBusinessRequest = request => {
        const features = storeHardFeaturesForBusinessRequest(request);
        if (!features.length || headquarters) return;
        const current = authorizedSession();
        const local = { deviceId: identity.deviceId, requesterDeviceId: identity.deviceId, localStoreId: storeId, authGrantId: current.requestGrant.authGrantId };
        const roleAccess = !STORE_RELEASE_POLICY.featureTiersEnabled && !current.requestGrant.masterStoreContext;
        const followState = roleAccess ? null : securityStore.directoryAuthorityFollowState(local);
        if (!followState) {
          securityStore.storeWorkEntitlementLocalOperation?.(local);
          assertStoreBusinessHardEntitlement({
            requireStoreHardEntitlement: true,
            actor: sessionActor(current.requestGrant),
            storeHardEntitlementLocalOperation: true,
          }, features);
          return;
        }
        const denial = securityStore.readStoreWorkEntitlementDenial?.({ ...local, ...followState });
        if (denial?.code) throw Object.assign(new Error(denial.code), { code: denial.code });
        const proof = securityStore.readCurrentStoreWorkEntitlementProofForRequester(local);
        assertStoreBusinessHardEntitlement({
          requireStoreHardEntitlement: true,
          actor: sessionActor(current.requestGrant),
          storeHardEntitlementProof: proof,
          storeHardEntitlementScope: { organizationId: followState.organizationId, storeId: followState.centralStoreId, localStoreId: storeId, realmId: hub.realmId },
        }, features);
      };
      const actor = assertSession();
      if (input.request.action?.startsWith('saju.trial.')) {
        return sajuTrial(input.request, { headquarters, recoveryTrial, now, getEntitlement: async ({ method }) => {
          const current = authorizedSession();
          assertSession();
          const request = { action: 'issue', requestId: randomUUID(), supportsFreeLight: true,
            ...(!current.requestGrant.masterStoreContext ? { supportsRoleFeatureAccess: true } : {}),
            ...(current.requestGrant.masterStoreContext ? { supportsMasterOverride: true } : {}) };
          const view = await exchangeStoreWorkEntitlement({ request, securityStore, identity, localStoreId: storeId,
            requesterDeviceId: identity.deviceId, getConnection: () => directoryCredentials?.authorityConnection?.(), now,
            preferCurrentProof: method === 'status', assertCurrent: () => { assertSession(); return authorizedSession().requestGrant; } });
          assertSession();
          if (method === 'generate' && view.freshness !== 'current')
            throw new DesktopBridgeRequestError('SAJU_AI_ENTITLEMENT_REQUIRED', 'AI 해설은 온라인에서 현재 매장 이용권을 확인한 뒤 사용할 수 있습니다.');
          return { view, scope: { realmId: hub.realmId } };
        }, assertCurrent: () => {
          const current = assertSession();
          if (connectionRestartRequired) throw new DesktopBridgeRequestError('HQ_CONNECTION_RESTART_REQUIRED', '프로그램을 다시 열어주세요.');
          return current;
        } });
      }
      if (input.request.action === "employee.access.files") {
        return managedAccessFiles.handle(input.request, { headquarters, assertCurrent: () => ({ ...assertSession(), storeId: authorizedSession()?.requestGrant.storeId }) });
      }
      if (input.request.action === "staff.payStatement.files") {
        return managedPayStatementFiles.handle(input.request, { headquarters, assertCurrent: () => ({ ...assertSession(), storeId: authorizedSession()?.requestGrant.storeId }) });
      }
      if (input.request.action === "directory.connection.status" && (connectionRestartRequired || loadedHeadquarters.code && !directoryCredentials && !getDirectoryAccess)) {
        const fields = Object.keys(input.request).sort().join();
        if (fields !== "action,storeId" && !(fields === "action,includeStores,storeId" && input.request.includeStores === true))
          throw new DesktopBridgeRequestError("HQ_REQUEST_INVALID", "본사 요청을 확인해주세요.");
        return { configured: connectionRestartRequired, authenticated: false, code: connectionRestartRequired ? "HQ_CONNECTION_RESTART_REQUIRED" : loadedHeadquarters.code };
      }
      if (connectionRestartRequired && input.request.action !== "status" && !input.request.action?.startsWith("connection.")) {
        throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "작성 내용을 저장한 뒤 프로그램을 전체 종료하고 다시 열어주세요.");
      }
      if (isReleaseVerificationNativeAction(input.request.action)
        || isReleaseTransferNativeAction(input.request.action)
        || ["directory.connection.status", "directory.aiCredits.open", "directory.request", "directory.login", "directory.logout", "directory.password", "directory.master", "directory.recovery.email", "directory.pc.prepare", "directory.pc.enrollment.issue", "directory.link.capture", "directory.link.approve", "directory.authority.preview", "directory.authority.apply", "directory.staff.pin", "directory.social.signupRequests", "directory.store.verification", "directory.websiteAdministration", "directory.business"].includes(input.request.action)) {
        if (["directory.login", "directory.logout"].includes(input.request.action)) { centralLoginEpoch++; administratorIdentity.invalidate(); }
        const epoch = centralLoginEpoch, generation = sessionGeneration;
        const assertOperation = () => {
          assertSession();
          if (epoch !== centralLoginEpoch) throw new DesktopBridgeRequestError("HQ_DIRECTORY_SESSION_CHANGED", "본사 로그인 상태가 바뀌었습니다. 다시 확인해주세요.");
        };
        assertStoreHardBusinessRequest(input.request);
        const run = () => directoryGateway(input.request, { actor, headquarters, binding: input.expected, assertCurrent: () => {
          assertOperation(); if (connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "프로그램을 다시 열어주세요.");
        }, assertPcRegistrationComplete: result => {
          // Installing this approved connection intentionally requests a restart.
          // Keep the current PIN/grant checks, but acknowledge its saved result.
          // A pending or otherwise unrelated reply cannot cross that transition.
          assertOperation();
          if (connectionRestartRequired && !(result?.state === "approved" && result.configured === true && result.restartRequired === true))
            throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "프로그램을 다시 열어주세요.");
        } });
        // Logout still revokes access immediately. Sent work is never replayed;
        // a queued request must pass its original local grant check again.
        if (input.request.action === "directory.logout") return run();
        const assertResult = result => {
          // The synchronous authority transaction can revoke this actor's old
          // grant. Preserve only its matching durable receipt, while rejecting
          // an intervening local or central logout/login as before.
          if (input.request.action === "directory.authority.apply" && result?.applied === true
            && result.operationId === input.request.operationId && result.previewHash === input.request.expectedPreviewHash) {
            const ended = result.loginRequired === true && result.localSessionAfterApply?.beforeGeneration === generation
              && result.localSessionAfterApply?.afterGeneration === generation + 1;
            if (epoch !== centralLoginEpoch || sessionGeneration !== generation + (ended ? 1 : 0))
              throw new DesktopBridgeRequestError("HQ_DIRECTORY_SESSION_CHANGED", "로그인 상태가 바뀌었습니다. 다시 확인해주세요.");
          } else assertOperation();
        };
        return (noticeScheduling ? noticeReceptionLane : centralLoginLane)(run,
          { assertCurrent: assertOperation, assertResult, login: input.request.action === "directory.login", signal });
      }
      if (input.request.action?.startsWith("connection.prepared.")) return preparedHeadquartersSetup.handle(input.request, { actor, binding: input.expected, assertCurrent: assertSession });
      if (input.request.action?.startsWith("connection.")) return headquartersSetup.handle(input.request, { actor, binding: input.expected, assertCurrent: assertSession });
      if (input.request.action === "status") {
        const availability = dailyCloseCustody?.availability?.();
        return { ...headquartersClient.status(), directoryBusiness: centralConfigured, restartRequired: connectionRestartRequired,
          dailyCloseCustody: !!dailyCloseCustody, dailyCloseCustodyCode,
          ...(availability ? { dailyCloseTarget: availability.target, dailyCloseStoreName: availability.storeName ?? null, dailyCloseTargetCode: availability.code } : {}) };
      }
      if (input.request.action?.startsWith("close.custody.")) {
        if (!dailyCloseCustody) throw new DesktopBridgeRequestError("HQ_CUSTODY_UNAVAILABLE", "PC 마감 전달 대기함을 확인해주세요.");
        if (input.request.action?.startsWith("close.custody.cleanup.")) {
          const method=input.request.action.slice("close.custody.cleanup.".length);
          if (!["preview","execute","status"].includes(method)) throw new DesktopBridgeRequestError("HQ_REQUEST_INVALID", "마감 정리 요청을 확인해주세요.");
          return dailyCloseCustody.cleanup[method](input.request,{actor,binding:input.expected,assertCurrent:assertSession});
        }
        if(input.request.action?.startsWith("close.custody.retained.")) {
          if(!dailyCloseCustody.retained)throw new DesktopBridgeRequestError("HQ_RETAINED_CENTRAL_REQUIRED","정리본 전달은 현재 본사 연결을 확인한 뒤 승인해주세요.");
          const method=input.request.action.slice("close.custody.retained.".length),context={actor,binding:input.expected,assertCurrent:assertSession};
          if(method==="enqueue")return dailyCloseCustody.retained.enqueue(input.request,context);
          if(method==="review.preview")return dailyCloseCustody.retained.previewReview(input.request,context);
          if(method==="review.apply")return dailyCloseCustody.retained.applyReview(input.request,context);
          throw new DesktopBridgeRequestError("HQ_REQUEST_INVALID","정리본 전달 요청을 확인해주세요.");
        }
        if (input.request.action === "close.custody.enqueue") return dailyCloseCustody.enqueue(input.request, { actor, binding: input.expected, assertCurrent: assertSession });
        if (input.request.action === "close.custody.status") return dailyCloseCustody.status(input.request);
        if (input.request.action === "close.custody.review.preview" && dailyCloseCustody.previewReview) return dailyCloseCustody.previewReview(input.request, { actor, binding: input.expected, assertCurrent: assertSession });
        if (input.request.action === "close.custody.review.apply" && dailyCloseCustody.applyReview) return dailyCloseCustody.applyReview(input.request, { actor, binding: input.expected, assertCurrent: assertSession });
        throw new DesktopBridgeRequestError("HQ_REQUEST_INVALID", "마감 전달 요청을 확인해주세요.");
      }
      assertStoreHardBusinessRequest(input.request);
      const result = await headquartersClient.exchange(input.request, actor); assertSession();
      if (connectionRestartRequired) throw new DesktopBridgeRequestError("HQ_CONNECTION_RESTART_REQUIRED", "새 연결을 확인하려면 프로그램을 다시 열어주세요.");
      return result;
    }
    if (action === "close-request-exchange") {
      if (!closeRequestService) throw new DesktopBridgeRequestError("CLOSE_REQUEST_SERVICE_UNAVAILABLE", "마감 확인 요청 연결을 준비 중입니다.", 503);
      if (Object.keys(input).sort().join() !== "expected,request" || !validCloseRequestExchange(input.request)) throw new DesktopBridgeRequestError("INVALID_CLOSE_REQUEST", "확인 요청을 확인해주세요.");
      const assertSession = () => {
        const current = authorizedSession();
        requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId,
          deviceId: identity.deviceId, actorId: current?.requestGrant.staffId,
          authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
      };
      assertSession();
      const body = { contractVersion: 1, realmId: hub.realmId, deviceId: identity.deviceId,
        requestActorId: session.requestGrant.staffId, requestAuthGrantId: session.requestGrant.authGrantId,
        storeId: session.requestGrant.storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, request: input.request };
      const result = await closeRequestService.handle(signedBodyForPath(CLOSE_REQUEST_PATH, body));
      assertSession(); return result;
    }
    if (action === "customer-data-request-exchange" || action === "customer-data-request-edit-plan" || action === "customer-data-request-native-result") {
      if (!customerDataRequestService) throw new DesktopBridgeRequestError("CUSTOMER_DATA_REQUEST_SERVICE_UNAVAILABLE", "고객정보 요청 처리 연결을 준비 중입니다.", 503);
      const editPlan = action === "customer-data-request-edit-plan";
      const nativeResult = action === "customer-data-request-native-result";
      if (Object.keys(input).sort().join() !== (nativeResult ? "expected,inventory,request" : editPlan ? (input.localContext ? "edit,expected,localContext,request" : "edit,expected,request") : "expected,request")
        || (input.localContext && Object.keys(input.localContext).some(key => !["priorCleanup", "originalDigest", "workspaceId"].includes(key)))
        || !validCustomerDataRequestExchange(input.request) || ((editPlan || nativeResult) && input.request.action !== "status")) {
        throw new DesktopBridgeRequestError("INVALID_CUSTOMER_DATA_REQUEST", "고객정보 요청 처리 정보를 확인해주세요.");
      }
      const assertSession = () => {
        const current = authorizedSession();
        requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId,
          deviceId: identity.deviceId, actorId: current?.requestGrant.staffId,
          authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
      };
      assertSession();
      const body = { contractVersion: 1, realmId: hub.realmId, deviceId: identity.deviceId,
        requestActorId: session.requestGrant.staffId, requestAuthGrantId: session.requestGrant.authGrantId,
        storeId: session.requestGrant.storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, request: input.request };
      const signed = signedBodyForPath(CUSTOMER_DATA_REQUEST_EXCHANGE_PATH, body);
      const result = nativeResult ? await customerDataRequestService.recordNativeResult(signed, input.inventory) : editPlan
        ? await customerDataRequestService.planManagedEdit(signed, input.edit, input.localContext)
        : await customerDataRequestService.handle(signed);
      assertSession(); return result;
    }
    if (action === "appointment-exchange") {
      if (!appointmentService) throw new DesktopBridgeRequestError("APPOINTMENT_SERVICE_UNAVAILABLE", "예약 연결 서비스를 준비 중입니다.", 503);
      if (Object.keys(input).sort().join() !== "expected,request" || !validAppointmentRequest(input.request)) throw new DesktopBridgeRequestError("INVALID_APPOINTMENT_REQUEST", "예약 요청을 확인해주세요.");
      const assertSession = () => {
        assertPublicDesktopAction(action, input);
        const current = authorizedSession();
        requireBenefitBinding(input.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId,
          deviceId: identity.deviceId, actorId: current?.requestGrant.staffId,
          authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
      };
      assertSession();
      const body = { contractVersion: 1, realmId: hub.realmId, deviceId: identity.deviceId,
        requestActorId: session.requestGrant.staffId, requestAuthGrantId: session.requestGrant.authGrantId,
        storeId: session.requestGrant.storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, request: input.request };
      const result = await appointmentService.handle(signedBodyForPath(APPOINTMENT_SYNC_PATH, body));
      assertSession(); return result;
    }
    if (action.startsWith("benefit-") && Object.hasOwn(BENEFIT_SYNC_PATHS, action.slice(8))) {
      if (!benefitService) throw new DesktopBridgeRequestError("BENEFIT_SERVICE_UNAVAILABLE", "혜택 연결 서비스를 준비 중입니다.", 503);
      const benefitAction = action.slice(8), path = BENEFIT_SYNC_PATHS[benefitAction];
      if (Object.keys(input).sort().join() !== "expected,request") throw new DesktopBridgeRequestError("INVALID_BENEFIT_REQUEST", "INVALID_BENEFIT_REQUEST");
      const validated = validateBenefitNativeInput({ action: benefitAction, ...input });
      const assertSession = () => {
        assertPublicDesktopAction(action, input);
        const current = authorizedSession();
        requireBenefitBinding(validated.expected, { realmId: hub.realmId, storeId: current?.requestGrant.storeId,
          deviceId: identity.deviceId, actorId: current?.requestGrant.staffId,
          authorizationId: current?.attributionGrant.authGrantId, generation: sessionGeneration });
      };
      assertSession();
      const body = { contractVersion: BENEFIT_SYNC_VERSION, realmId: hub.realmId, deviceId: identity.deviceId,
        requestActorId: session.requestGrant.staffId, requestAuthGrantId: session.requestGrant.authGrantId,
        storeId: session.requestGrant.storeId, syntheticDataOnly: true, realCustomerDataAllowed: false, request: validated.request };
      const result = await benefitService.handle(benefitAction, signedBodyForPath(path, body));
      assertSession();
      return result;
    }
    if (action === "sync-push") {
      const body = {
        contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
        realmId: hub.realmId,
        deviceId: identity.deviceId,
        requestActorId: session.requestGrant.staffId,
        requestAuthGrantId: session.requestGrant.authGrantId,
        storeId: session.requestGrant.storeId,
        lastPulledServerSeq: Number(input.lastPulledServerSeq) || 0,
        operations: Array.isArray(input.operations) ? input.operations : [],
      };
      return adapter.pushSigned(signedBodyForPath("/sync/v1/push", body));
    }
    if (action === "sync-pull") {
      const cursor = input.cursor && typeof input.cursor === "object" && !Array.isArray(input.cursor)
        ? input.cursor
        : {};
      const body = {
        contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
        realmId: hub.realmId,
        deviceId: identity.deviceId,
        requestActorId: session.requestGrant.staffId,
        requestAuthGrantId: session.requestGrant.authGrantId,
        storeId: session.requestGrant.storeId,
        afterServerSeq: Number(input.afterServerSeq ?? cursor.afterServerSeq) || 0,
        limit: input.limit ?? cursor.limit,
        highWatermarkServerSeq: input.highWatermarkServerSeq ?? cursor.highWatermarkServerSeq ?? null,
        ...(input.customerDeviceResults !== undefined ? { customerDeviceResults: input.customerDeviceResults } : {}),
        ...(input.customerUseControlAcks !== undefined ? { customerUseControlAcks: input.customerUseControlAcks } : {}),
      };
      if (body.customerDeviceResults?.some(report => report.source !== "indexeddb")) throw new DesktopBridgeRequestError("CUSTOMER_DEVICE_RESULT_INVALID", "앱 저장 결과만 전달할 수 있습니다.");
      return adapter.pullSigned(signedBodyForPath("/sync/v1/pull", body));
    }
    const audioActions = {
      "audio-status": "status",
      "audio-list": "list",
      "audio-update": "update",
      "audio-bind": "bind",
      "audio-policy": "policy",
      "audio-delete-preview": "deletePreview",
      "audio-delete-apply": "deleteApply",
      "audio-read-chunk": "readChunk",
      "voice-status": "status",
      "voice-sync": "sync",
      "voice-list": "list",
      "voice-update": "update",
      "voice-bind": "bind",
      "voice-policy": "policy",
      "voice-delete-preview": "deletePreview",
      "voice-delete-apply": "deleteApply",
      "voice-read-chunk": "readChunk",
    };
    if (audioActions[action]) {
      if (!audioService || audioService.realmId !== hub.realmId) {
        throw new DesktopBridgeRequestError("AUDIO_SERVICE_UNAVAILABLE", "PC 음성 저장소를 사용할 수 없습니다.", 503);
      }
      const audioInput = audioActions[action] === "deletePreview" && Array.isArray(input.segments) && !Array.isArray(input.targets)
        ? {
          ...input,
          mode: input.mode ?? "manual",
          targets: input.segments.map((segment) => ({
            segmentId: segment?.segmentId,
            expectedRevision: segment?.expectedRevision ?? segment?.revision,
          })),
        }
        : input;
      const result = audioService[audioActions[action]](audioInput, {
        ok: true,
        deviceId: identity.deviceId,
        staffId: session.requestGrant.staffId,
        role: session.requestGrant.role,
        storeId: session.requestGrant.storeId,
        source: "desktop",
      }, identity.deviceId);
      return action.startsWith("voice-") ? publicVoiceResult(action, result) : result;
    }
    if (action === "manage-staff") {
      if (headquarters && (input.action?.startsWith("bootstrap-")
        || (input.staffId && staffProjection(input.staffId)?.role !== "hq")
        || (input.input?.role && input.input.role !== "hq")
        || (input.patch?.role && input.patch.role !== "hq")
        || (input.action === "create" && input.input?.role !== "hq")
        || (input.input?.storeId && input.input.storeId !== storeId)
        || (input.patch?.storeId && input.patch.storeId !== storeId))) {
        throw new DesktopBridgeRequestError("ROLE_NOT_ALLOWED", "본사 계정만 관리할 수 있습니다. 매장 직원은 해당 매장 PC에서 관리하세요.", 403);
      }
      const grant = securityStore.verifyAuthGrant({
        authGrantId: session.requestGrant.authGrantId,
        deviceId: identity.deviceId,
        staffId: session.requestGrant.staffId,
        storeId: session.requestGrant.storeId,
        requiredRoles: ["director", "hq"],
      });
      if (!grant.ok) return { ok: false, errorCode: grant.errorCode };
      if (input.action === "bootstrap-hq-status") {
        return securityStore.getHeadquartersBootstrapStatus({ actorStaffId: grant.staffId });
      }
      if (input.action === "bootstrap-hq") {
        const bootstrapGeneration = sessionGeneration;
        return securityStore.bootstrapHeadquartersStaff({
          actorStaffId: grant.staffId,
          deviceId: identity.deviceId,
          input: input.input,
          authorize: () => {
            if (bootstrapGeneration !== sessionGeneration || currentSession !== session) return false;
            return securityStore.verifyAuthGrant({ authGrantId: session.requestGrant.authGrantId,
              deviceId: identity.deviceId, staffId: grant.staffId, storeId: session.requestGrant.storeId,
              requiredRoles: ["director"] }).ok === true;
          },
        });
      }
      // This editor manages this PC's staff, not the central shop directory.
      // Never interpret a typed shop name as a new authorization scope.
      if ([input.input?.storeId, input.patch?.storeId].some(value => value != null && value !== storeId)) {
        throw new DesktopBridgeRequestError("STAFF_STORE_MISMATCH", "직원은 현재 PC의 매장에 등록됩니다. 다른 매장 연결은 이 직원 편집 화면에서 변경할 수 없습니다.", 403);
      }
      return securityStore.manageStaffMember({
        actorStaffId: grant.staffId,
        masterAuthGrant: session.master ? { authGrantId: session.requestGrant.authGrantId, deviceId: identity.deviceId, storeId: session.requestGrant.storeId } : null,
        action: input.action,
        staffId: input.staffId,
        input: input.action === "create" ? { ...input.input, storeId } : input.input,
        patch: input.patch,
      });
    }
    if (action === "emergency-manage") {
      const grant = securityStore.verifyAuthGrant({
        authGrantId: session.requestGrant.authGrantId,
        deviceId: identity.deviceId,
        staffId: session.requestGrant.staffId,
        storeId: session.requestGrant.storeId,
        requiredRoles: ["director", "hq"],
      });
      if (!grant.ok) return { ok: false, errorCode: grant.errorCode };
      if (typeof securityStore.manageEmergencyDesignation !== "function") {
        throw new DesktopBridgeRequestError("EMERGENCY_PROVISIONING_UNAVAILABLE", "비상 승인 관리를 사용할 수 없습니다.", 503);
      }
      const emergencyGeneration = sessionGeneration;
      const assertEmergencyCurrent = () => {
        const current = authorizedSession();
        if (emergencyGeneration !== sessionGeneration || current !== session) throw new DesktopBridgeRequestError("AUTH_CANCELLED", "현재 PC 관리자 세션이 변경되었습니다.", 409);
      };
      return securityStore.manageEmergencyDesignation({
        actorStaffId: grant.staffId,
        actorDeviceId: identity.deviceId,
        masterAuthGrant: session.master ? { authGrantId: grant.authGrantId, storeId: grant.storeId } : null,
        reauthenticateMaster: session.master ? pin => directoryCredentials.reauthenticateMaster(pin, {
          actor: sessionActor(grant), binding: masterSessionBinding(session), assertCurrent: assertEmergencyCurrent,
        }) : null,
        input,
        authorize: () => emergencyGeneration === sessionGeneration && currentSession === session
          && securityStore.verifyAuthGrant({ authGrantId: session.requestGrant.authGrantId,
            deviceId: identity.deviceId, staffId: grant.staffId, storeId: session.requestGrant.storeId,
            requiredRoles: ["director", "hq"] }).ok === true,
      });
    }
    if (action === "edit-session") {
      const staff = staffProjection(session.requestGrant.staffId);
      return {
        ok: true,
        ...(hub.editSession(desktopEditSessionRequest(input), {
          deviceId: identity.deviceId,
          staffId: session.requestGrant.staffId,
          displayName: staff?.displayName ?? session.requestGrant.staffId,
          role: session.requestGrant.role,
        })),
      };
    }
    if (action === "android-package-status") {
      return androidPackageService.status();
    }
    if (action === "android-package-chunk") {
      return androidPackageService.chunk(input);
    }
    throw new DesktopBridgeRequestError("UNKNOWN_COMMAND", "지원하지 않는 PC 브리지 명령입니다.");
  }

  const server = createServer(async (request, response) => {
    let action = null;
    try {
      if (!isLoopbackAddress(request.socket.remoteAddress)) {
        throw new DesktopBridgeRequestError("DESKTOP_BRIDGE_FORBIDDEN", "loopback 요청만 허용됩니다.", 403);
      }
      if (LOCAL_RUNTIME && request.url !== DESKTOP_BRIDGE_PATH && request.url !== DESKTOP_BENEFIT_BRIDGE_PATH) {
        throw new DesktopBridgeRequestError("EDITION_ACTION_UNAVAILABLE", "로컬 차팅에서 지원하지 않는 경로입니다.", 403);
      }
      if (request.url === DESKTOP_APP_SESSION_PATH) {
        const appSessionResponse = await handleDesktopAppSessionHttp(request, {
          sessions: appSessions,
          expectedHost: `${DESKTOP_BRIDGE_HOST}:${boundPort}`,
        });
        jsonResponse(response, appSessionResponse.statusCode, appSessionResponse.body);
        return;
      }
      if (request.url === DESKTOP_STORE_SERVICE_PATH) {
        const storeServiceResponse = await handleDesktopAuthorityServiceHttp(request, {
          services: authorityServices,
          expectedHost: `${DESKTOP_BRIDGE_HOST}:${boundPort}`,
        });
        jsonResponse(response, storeServiceResponse.statusCode, storeServiceResponse.body);
        return;
      }
      if (!LOCAL_RUNTIME && await subscriptionSiteBridge?.handleHttp(request, response)) return;
      if (!LOCAL_RUNTIME && await supportSiteBridge?.handleHttp(request, response)) return;
      if (!LOCAL_RUNTIME && await selfRegistration.handleHttp(request, response)) return;
      if (!LOCAL_RUNTIME && await administratorIdentity.handleHttp(request, response)) return;
      if (!LOCAL_RUNTIME && await paymentMethodRegistrationBridge?.handleHttp(request, response)) return;
      if (request.headers.origin) {
        throw new DesktopBridgeRequestError("DESKTOP_BRIDGE_FORBIDDEN", "브라우저 Origin 요청은 허용하지 않습니다.", 403);
      }
      const pathname = new URL(request.url, `http://${DESKTOP_BRIDGE_HOST}`).pathname;
      if (request.method !== "POST" || ![DESKTOP_BRIDGE_PATH, DESKTOP_BENEFIT_BRIDGE_PATH].includes(pathname)) {
        throw new DesktopBridgeRequestError("NOT_FOUND", "지원하지 않는 PC 브리지 경로입니다.", 404);
      }
      if (!timingSafeTextEqual(request.headers["x-bc-desktop-token"], capabilityToken)) {
        throw new DesktopBridgeRequestError("DESKTOP_BRIDGE_AUTH_FAILED", "PC 브리지 capability token이 필요합니다.", 401);
      }
      const benefitRoute = pathname === DESKTOP_BENEFIT_BRIDGE_PATH;
      const rpc = assertRpcShape(await readJsonBody(request, benefitRoute ? BENEFIT_SYNC_REQUEST_MAX_BYTES + 4096 : DESKTOP_BRIDGE_MAX_REQUEST_BYTES));
      if (benefitRoute !== rpc.action.startsWith("benefit-")) throw new DesktopBridgeRequestError("INVALID_REQUEST", "명령과 PC 요청 경로가 일치하지 않습니다.");
      action = rpc.action;
      const channel = new AbortController(), disconnected = () => channel.abort();
      response.once("close", disconnected);
      let result;
      try { result = await handleCommand(rpc.action, rpc.payload, channel.signal); }
      finally { response.off("close", disconnected); }
      if (result?.ok === false) {
        jsonResponse(response, statusForError(result), failureEnvelope(action, result));
      } else {
        jsonResponse(response, 200, boundedSuccessEnvelope(action, result));
      }
    } catch (error) {
      jsonResponse(response, statusForError(error), failureEnvelope(action, error));
    }
  });
  server.requestTimeout = 5_000;
  server.headersTimeout = 5_000;
  server.keepAliveTimeout = 1_000;

  await new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(port, DESKTOP_BRIDGE_HOST, () => {
      server.off("error", reject);
      resolvePromise();
    });
  });
  const address = server.address();
  boundPort = address.port;
  if (!LOCAL_RUNTIME && !headquarters && !recoveryTrial) {
    // Machine-bound authority/receipt work never adopts a person's login.
    // Keep its own ordering, without holding up auth.resume or social finish.
    // Each worker rechecks its current PC/source after the network response;
    // account login still checks the current local authority before issuing grants.
    const backgroundCentralLane = createCentralLoginLane();
    const runBackgroundCentral = task => backgroundCentralLane(task, { assertCurrent() {}, background: true });
    directoryAuthorityFollower = createDirectoryAuthorityFollower({ securityStore, deviceId: identity.deviceId, localStoreId: storeId,
      getConnection: () => directoryCredentials?.authorityConnection?.() ?? null, now: () => new Date(now()).getTime(), runCentral: runBackgroundCentral });
    directoryAuthorityFollower.start();
    const closeConnection = () => {
      if (connectionRestartRequired) return null;
      const connection = directoryCredentials?.authorityConnection?.();
      if (!connection) return null;
      return { ...connection, binding: securityStore.directoryCloseRedeliveryBinding({ deviceId: identity.deviceId, localStoreId: storeId }) };
    };
    try {
      dailyCloseCustody = createDailyCloseCustody({ filename: `${identityPath}.headquarters-outbox.sqlite`,
        identity, realmId: hub.realmId, storeId, getClient: () => headquartersClient, now,
        cleanupQuote: async (selection,context,{policy,operationId}) => {
          // Ask the CURRENT authenticated central guard. Renderer plans and
          // saved old targets are not evidence of today's staff/PC authority.
          const request={action:`employeeData.dailyCloseCleanup.${policy?"preview":"status"}`,storeId:selection.centralStoreId,
            localStoreId:storeId,staffId:selection.target.staffId,...(policy?{fromMonth:selection.fromMonth,toMonth:selection.toMonth,anchorDate:selection.anchorDate}:{operationId})};
          const result=await directoryGateway({action:"directory.business",storeId,expectedDirectory:selection.binding,request},context);
          context.assertCurrent();
          if(result.scope.organizationId!==selection.organizationId || result.scope.storeId!==selection.centralStoreId || result.scope.sourceStoreId!==storeId)
            throw new DesktopBridgeRequestError("HQ_BUSINESS_SCOPE_CHANGED","현재 매장의 본사 연결을 다시 확인해주세요.");
          return policy?{target:result.plan.target,policy:result.policy,deadline:result.plan.deadline}:{target:result.target};
        },
        central: centralConfigured ? {
          getConnection: closeConnection,
          approve: (input, context) => securityStore.approveDirectoryClose(authorityInput(input, context)),
        } : null });
      dailyCloseCustody.start();
    } catch {
      // Optional aggregate delivery must not prevent charting or local login.
      dailyCloseCustodyCode = "HQ_CUSTODY_UNAVAILABLE";
    }
    if (centralConfigured && dailyCloseCustody) {
      const custody = dailyCloseCustody;
      let inbox;
      try {
        inbox = createCloseRedeliveryInbox({ filename: `${identityPath}.close-redelivery-inbox.sqlite`, identity,
          realmId: hub.realmId, storeId, central: { getConnection: closeConnection }, custody, now, runCentral: runBackgroundCentral });
        closeRedeliveryWorker = createCloseRedeliveryWorker({ inbox, getConnection: closeConnection,
          nextCandidate: options => custody.nextRedeliveryCandidate(options), now });
        closeRedeliveryWorker.start();
      } catch {
        // A protected inbox failure must not prevent charting/local login.
        // No renderer status/enqueue call attempts to repair or start it.
        await inbox?.close().catch(() => {});
      }
    }
  }
  return {
    server,
    host: DESKTOP_BRIDGE_HOST,
    port: address.port,
    url: `http://${DESKTOP_BRIDGE_HOST}:${address.port}${DESKTOP_BRIDGE_PATH}`,
    realmId: hub.realmId,
    deviceId: identity.deviceId,
    tokenSource: process.env[DESKTOP_BRIDGE_TOKEN_ENV] ? "env" : "generated",
    assertCurrentManagerPairingAccess,
    issuePairingCodeForCurrentManager,
    validateLanApprovalManagerBinding,
    resolveLanApprovalManagerBinding,
    resolveWorkroomAuthority: (appId) => appSessions.resolveAuthority(appId),
    resolveStoreServiceAuthority: (appId) => authorityServices.resolveServiceAuthority(appId),
    authorityServices,
    androidTrialPackageService,
    ...(!LOCAL_RUNTIME ? {
      mobileCentralLoginExchange: (body, deviceId, assertCurrent) => mobileCentralLogin.handle(body, deviceId, assertCurrent),
      storeTrialExchange,
      storeSubscriptionExchange,
      storePaymentMethodRegistration,
      storePlanExchange,
    } : {}),
    storeWorkEntitlementExchange,
    close: async () => {
      bookingInbox?.close();
      releasePcCurrentSessionReader?.();
      releaseMobileAccountDestinationReader?.();
      mobileCentralLogin.close();
      await androidTrialPackageService.close();
      administratorIdentity.invalidate();
      if (currentSession?.emailLogin || currentSession?.localWork) {
        if (!await automaticLogin?.keepsCurrentSession()) endEmailSession(currentSession, false);
        directoryCredentials?.forgetForExit();
      }
      else directoryCredentials?.invalidate();
      paymentMethodRegistrationBridge?.reset();
      subscriptionSiteBridge?.reset(); supportSiteBridge?.reset();
      managedReleaseVerificationJobs?.close();
      await managedReleaseTransferJobs?.close();
      releaseCurrentStoreDeviceLease("bridge-close");
      await Promise.allSettled([closeRedeliveryWorker?.close(), directoryAuthorityFollower?.close()]);
      await dailyCloseCustody?.close();
      await managedAccessFiles.close();
      await managedPayStatementFiles.close();
      return new Promise((resolvePromise, reject) => {
        archiveService?.close();
        server.close((error) => (error ? reject(error) : resolvePromise()));
        server.closeIdleConnections?.();
        server.closeAllConnections?.();
      });
    },
  };
}
