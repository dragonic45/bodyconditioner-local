import { Buffer } from "node:buffer";
import { customerDeviceBindingHash } from "./customerDataRequestDeviceResults.js";
import {
  DEVICE_SYNC_ALLOWED_STORES,
  DEVICE_SYNC_CONTRACT_VERSION,
  DEVICE_SYNC_ERROR_CODES,
  assertValidSyncEnvelope,
} from "../../src/domain/deviceSync.js";
import {
  SYNTHETIC_SECURITY_ERROR_CODES,
  SyntheticSecurityError,
} from "./syntheticSecurityStore.js";
import {
  LOCAL_HUB_ERROR_CODES,
  LOCAL_HUB_MAX_PUSH_BYTES,
  LOCAL_HUB_MAX_PUSH_OPERATIONS,
} from "./sqliteHub.js";

const DEFAULT_STORE_ID = "STORE-DEFAULT";
const SIGNED_PUSH_PATH = "/sync/v1/push";
const SIGNED_PULL_PATH = "/sync/v1/pull";
const STAFF_REQUEST_ROLES = Object.freeze(["therapist", "director", "hq"]);
const PROGRAM_AUTHOR_ROLES = Object.freeze(["director", "hq"]);
const MANAGER_ROLES = new Set(["director", "hq"]);

function publicFailure(errorCode, message = "인증된 합성 동기화 요청을 거부했습니다.") {
  return { ok: false, errorCode, message };
}

function normalizeStoreId(value) {
  return String(value ?? DEFAULT_STORE_ID).trim() || DEFAULT_STORE_ID;
}

function normalizeSignedBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return {
      ok: false,
      errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST,
      body: null,
    };
  }
  return { ok: true, body };
}

function verifySignedBody(securityStore, signedRequest, { path }) {
  const normalizedBody = normalizeSignedBody(signedRequest?.body);
  if (!normalizedBody.ok) {
    return {
      verified: publicFailure(normalizedBody.errorCode),
      body: normalizedBody.body,
    };
  }
  const body = normalizedBody.body;
  const method = String(signedRequest.method ?? "POST").toUpperCase();
  if (method !== "POST") {
    return {
      verified: publicFailure(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST),
      body,
    };
  }
  const verified = securityStore.verifySignedRequest({
    deviceId: signedRequest.deviceId ?? body.deviceId,
    requestRealmId: signedRequest.requestRealmId ?? body.realmId,
    nonce: signedRequest.nonce,
    timestamp: signedRequest.timestamp,
    method,
    path,
    body,
    bodySha256: signedRequest.bodySha256 ?? null,
    signature: signedRequest.signature,
  });
  if (!verified.ok) return { verified, body };
  if (verified.deviceId !== body.deviceId) {
    return {
      verified: publicFailure(SYNTHETIC_SECURITY_ERROR_CODES.DEVICE_SESSION_MISMATCH),
      body,
    };
  }
  return { verified, body };
}

function validatePushBody(body, realmId) {
  if (
    body.contractVersion !== DEVICE_SYNC_CONTRACT_VERSION
    || body.realmId !== realmId
    || !String(body.deviceId ?? "").trim()
    || !String(body.requestActorId ?? "").trim()
    || !String(body.requestAuthGrantId ?? "").trim()
    || !Array.isArray(body.operations)
  ) {
    return publicFailure(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST);
  }
  for (const operation of body.operations) {
    if (
      operation?.contractVersion !== DEVICE_SYNC_CONTRACT_VERSION
      || operation.realmId !== body.realmId
      || operation.deviceId !== body.deviceId
    ) {
      return publicFailure(DEVICE_SYNC_ERROR_CODES.INVALID_ACTOR_GRANT);
    }
    if (!DEVICE_SYNC_ALLOWED_STORES.includes(operation.storeName)) {
      return publicFailure(DEVICE_SYNC_ERROR_CODES.STORE_NOT_ALLOWED);
    }
    if (operation.payload?.synthetic !== true) {
      return publicFailure(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD);
    }
    if (normalizeStoreId(operation.payload?.storeId) !== normalizeStoreId(body.storeId)) {
      return publicFailure(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT);
    }
  }
  return { ok: true };
}

function validatePullBody(body, realmId) {
  if (
    body.contractVersion !== DEVICE_SYNC_CONTRACT_VERSION
    || body.realmId !== realmId
    || !String(body.deviceId ?? "").trim()
    || !String(body.requestActorId ?? "").trim()
    || !String(body.requestAuthGrantId ?? "").trim()
  ) {
    return publicFailure(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST);
  }
  return { ok: true };
}

function verifyRequestGrant(securityStore, body) {
  return securityStore.verifyAuthGrant({
    authGrantId: body.requestAuthGrantId,
    deviceId: body.deviceId,
    staffId: body.requestActorId,
    storeId: normalizeStoreId(body.storeId),
    requiredRoles: STAFF_REQUEST_ROLES,
  });
}

function verifyOperationAttributionGrant(securityStore, operation) {
  return securityStore.verifyAttributionGrant({
    authGrantId: operation.authGrantId,
    deviceId: operation.deviceId,
    staffId: operation.actorId,
    storeId: normalizeStoreId(operation.payload?.storeId),
    createdAtClient: operation.createdAtClient,
    // Verify the complete attribution boundary before considering role-only
    // rejection. A role mismatch must not hide another device/grant failure.
    requiredRoles: null,
  });
}

function isOfflineAuthorEntitlementId(authGrantId) {
  return String(authGrantId ?? "").startsWith("offline_author_");
}

function verifyOperationOfflineAuthorEntitlement(securityStore, operation) {
  return securityStore.verifyOfflineAuthorEntitlement({
    offlineAuthorizationId: operation.authGrantId,
    deviceId: operation.deviceId,
    staffId: operation.actorId,
    storeId: normalizeStoreId(operation.payload?.storeId),
    createdAtClient: operation.createdAtClient,
  });
}

function offlineAuthorReviewAcknowledgement(operation) {
  return {
    operationId: operation.operationId,
    payloadHash: operation.payloadHash,
    status: "rejected",
    serverSeq: null,
    recordRevision: null,
    errorCode: SYNTHETIC_SECURITY_ERROR_CODES.AUTHOR_AUTHORIZATION_REVIEW_REQUIRED,
    message: "원작성자의 오프라인 권한을 현재 상태로 확인할 수 없어 검토가 필요합니다.",
  };
}

function authorityRecoveryReviewAcknowledgement(operation, recovery, currentHead) {
  return {
    operationId: operation.operationId,
    payloadHash: operation.payloadHash,
    status: "rejected",
    serverSeq: null,
    recordRevision: null,
    errorCode: SYNTHETIC_SECURITY_ERROR_CODES.AUTHOR_AUTHORIZATION_REVIEW_REQUIRED,
    reviewBoundary: {
      type: "previous_pc_authority_unverified",
      authorityInstanceId: recovery.authorityInstanceId,
      recoveryRegistrationId: recovery.recoveryRegistrationId,
      currentHeadKnown: true,
      currentHeadAbsent: currentHead === null,
      currentRecordRevision: currentHead?.revision ?? 0,
      currentServerSeq: currentHead?.serverSeq ?? 0,
      currentTombstone: currentHead?.tombstone ?? false,
      currentPayload: currentHead?.payload ?? null,
    },
    message: "이전 PC에서 만든 작성 권한은 현재 PC가 검증할 수 없어 관리자 검토가 필요합니다.",
  };
}

function authorityRecoveryProgramConflictAcknowledgement(operation, recovery, currentHead) {
  return {
    operationId: operation.operationId,
    payloadHash: operation.payloadHash,
    status: "conflict",
    conflictId: `conflict:${operation.operationId}`,
    conflictType: "previous_pc_program_review_required",
    errorCode: SYNTHETIC_SECURITY_ERROR_CODES.AUTHORITY_RECOVERY_REVIEW_REQUIRED,
    serverSeq: null,
    recordRevision: null,
    currentRecordRevision: currentHead?.revision ?? 0,
    currentServerSeq: currentHead?.serverSeq ?? 0,
    currentPayload: currentHead?.payload ?? null,
    currentPayloadHash: currentHead?.payloadHash ?? null,
    currentOperationId: currentHead?.operationId ?? null,
    authorityInstanceId: recovery.authorityInstanceId,
    recoveryRegistrationId: recovery.recoveryRegistrationId,
    message: "이전 PC 프로그램은 현재 PC 정본과 비교한 뒤 관리자가 선택해야 합니다.",
  };
}

function rejectedOperationAcknowledgement(operation, errorCode, message) {
  return {
    operationId: operation.operationId,
    payloadHash: operation.payloadHash,
    status: "rejected",
    serverSeq: null,
    recordRevision: null,
    errorCode,
    message,
  };
}

async function verifyAuthorReviewResolution(securityStore, operation, bodyOperations, attributionGrant, requestGrant, body) {
  const references = operation?.payload?.metadata?.authorReviewOf;
  const decision = operation?.payload?.metadata?.authorReviewDecision;
  if (references === undefined && decision === undefined) return { ok: true, reviewed: false };
  if (!Array.isArray(references) || references.length < 1 || references.length > 20
    || !decision || typeof decision !== "object" || Array.isArray(decision)
    || decision.version !== 1
    || decision.confirmed !== true
    || decision.reviewerActorId !== operation.actorId
    || decision.reviewerActorId !== body.requestActorId
    || !String(decision.reason ?? "").trim()
    || String(decision.reason).length > 500
    || !Number.isFinite(Date.parse(String(decision.reviewedAt ?? "")))) {
    return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST };
  }
  if (!MANAGER_ROLES.has(attributionGrant.role) || !MANAGER_ROLES.has(requestGrant.role)) {
    return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED };
  }
  const byId = new Map(bodyOperations.map((candidate) => [candidate?.operationId, candidate]));
  const seen = new Set();
  for (const reference of references) {
    const referenceFields = reference && typeof reference === "object" && !Array.isArray(reference)
      ? Object.keys(reference).sort()
      : [];
    if (referenceFields.join(",") !== ["actorId", "authGrantId", "createdAtClient", "operationId", "payloadHash"].sort().join(",")
      || seen.has(reference.operationId)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST };
    }
    seen.add(reference.operationId);
    const original = byId.get(reference.operationId);
    if (!original || original === operation
      || original.realmId !== operation.realmId
      || String(original.deviceId) !== String(operation.deviceId)
      || original.storeName !== "customerWorkspaces"
      || String(original.recordId) !== String(operation.recordId)
      || original.operationId !== reference.operationId
      || original.payloadHash !== reference.payloadHash
      || original.actorId !== reference.actorId
      || original.authGrantId !== reference.authGrantId
      || original.createdAtClient !== reference.createdAtClient
      || !isOfflineAuthorEntitlementId(original.authGrantId)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    try {
      await assertValidSyncEnvelope(original);
    } catch {
      return { ok: false, errorCode: DEVICE_SYNC_ERROR_CODES.INVALID_ENVELOPE };
    }
    const originalAuthorization = verifyOperationOfflineAuthorEntitlement(securityStore, original);
    if (originalAuthorization.ok
      || originalAuthorization.errorCode !== SYNTHETIC_SECURITY_ERROR_CODES.AUTHOR_AUTHORIZATION_REVIEW_REQUIRED) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
  }
  return { ok: true, reviewed: true };
}

async function verifyAuthorityRecoveryResolution(securityStore, operation, bodyOperations, attributionGrant, requestGrant, body) {
  const references = operation?.payload?.metadata?.authorityRecoveryOf;
  const decision = operation?.payload?.metadata?.authorityRecoveryDecision;
  if (references === undefined && decision === undefined) return { ok: true, reviewed: false };
  const recovery = securityStore.getDeviceRecoveryState?.(operation.deviceId);
  if (!recovery || !Array.isArray(references) || references.length < 1 || references.length > 20
    || !decision || typeof decision !== "object" || Array.isArray(decision)
    || Object.keys(decision).sort().join(",") !== [
      "authorityInstanceId", "confirmed", "previousAuthorityUnverified", "reason", "recoveryRegistrationId",
      "reviewedAt", "reviewerActorId", "version",
    ].sort().join(",")
    || decision.version !== 1 || decision.confirmed !== true
    || decision.previousAuthorityUnverified !== true
    || decision.authorityInstanceId !== recovery.authorityInstanceId
    || decision.recoveryRegistrationId !== recovery.recoveryRegistrationId
    || decision.reviewerActorId !== operation.actorId
    || decision.reviewerActorId !== body.requestActorId
    || !String(decision.reason ?? "").trim() || String(decision.reason).length > 500
    || !Number.isFinite(Date.parse(String(decision.reviewedAt ?? "")))) {
    return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST };
  }
  if (!MANAGER_ROLES.has(attributionGrant.role) || !MANAGER_ROLES.has(requestGrant.role)) {
    return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED };
  }
  const byId = new Map(bodyOperations.map((candidate) => [candidate?.operationId, candidate]));
  const seen = new Set();
  for (const reference of references) {
    if (!reference || typeof reference !== "object" || Array.isArray(reference)
      || Object.keys(reference).sort().join(",") !== [
        "actorId", "authGrantId", "authorizationKind", "authorityInstanceId", "createdAtClient", "operationId",
        "payloadHash", "recoveryRegistrationId",
      ].sort().join(",")
      || reference.authorityInstanceId !== recovery.authorityInstanceId
      || reference.recoveryRegistrationId !== recovery.recoveryRegistrationId
      || !["offline", "online"].includes(reference.authorizationKind)
      || seen.has(reference.operationId)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST };
    }
    seen.add(reference.operationId);
    const original = byId.get(reference.operationId);
    if (!original || original === operation
      || original.realmId !== operation.realmId
      || String(original.deviceId) !== String(operation.deviceId)
      || original.storeName !== "customerWorkspaces"
      || String(original.recordId) !== String(operation.recordId)
      || original.operationId !== reference.operationId
      || original.payloadHash !== reference.payloadHash
      || original.actorId !== reference.actorId
      || original.authGrantId !== reference.authGrantId
      || original.createdAtClient !== reference.createdAtClient
      || (isOfflineAuthorEntitlementId(original.authGrantId) ? "offline" : "online") !== reference.authorizationKind) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
    try { await assertValidSyncEnvelope(original); } catch {
      return { ok: false, errorCode: DEVICE_SYNC_ERROR_CODES.INVALID_ENVELOPE };
    }
    const originalAuthorization = isOfflineAuthorEntitlementId(original.authGrantId)
      ? verifyOperationOfflineAuthorEntitlement(securityStore, original)
      : verifyOperationAttributionGrant(securityStore, original);
    if (originalAuthorization.ok || ![
      SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT,
      SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION,
      SYNTHETIC_SECURITY_ERROR_CODES.AUTHOR_AUTHORIZATION_REVIEW_REQUIRED,
    ].includes(originalAuthorization.errorCode)) {
      return { ok: false, errorCode: SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION };
    }
  }
  return { ok: true, reviewed: true };
}

export function createAuthenticatedSyncAdapter({ hub, securityStore, assignedOnly = false } = {}) {
  if (!hub || typeof hub.push !== "function" || typeof hub.pull !== "function") {
    throw new TypeError("createAuthenticatedSyncAdapter에는 push/pull을 제공하는 hub가 필요합니다.");
  }
  if (
    !securityStore
    || typeof securityStore.verifySignedRequest !== "function"
    || typeof securityStore.verifyAuthGrant !== "function"
    || typeof securityStore.verifyAttributionGrant !== "function"
    || typeof securityStore.verifyOfflineAuthorEntitlement !== "function"
    || typeof securityStore.getDeviceRecoveryState !== "function"
  ) {
    throw new TypeError("createAuthenticatedSyncAdapter에는 signed request와 auth grant를 검증하는 securityStore가 필요합니다.");
  }
  const realmId = hub.realmId ?? securityStore.realmId;
  if (realmId !== securityStore.realmId) {
    throw new SyntheticSecurityError(
      SYNTHETIC_SECURITY_ERROR_CODES.REALM_MISMATCH,
      "허브 Realm과 보안 Realm이 일치하지 않습니다.",
    );
  }

  const hasLegacyCopy = assignedOnly ? securityStore.legacyWorkspaceRecipients() : null;

  async function pushSigned(signedRequest = {}, { staffPrivate = false } = {}) {
    const { verified, body } = verifySignedBody(securityStore, signedRequest, { path: SIGNED_PUSH_PATH });
    if (!verified.ok) return publicFailure(verified.errorCode);
    const bodyValidation = validatePushBody(body, realmId);
    if (!bodyValidation.ok) return bodyValidation;
    const requestGrant = verifyRequestGrant(securityStore, body);
    if (!requestGrant.ok) return publicFailure(requestGrant.errorCode);
    // Reject the whole batch before recovery, conflict handling or writes.
    if (assignedOnly && body.operations.some(operation => operation.storeName !== "programs" ||
        operation.payload?.storeId !== requestGrant.storeId ||
        (hub.getRecordHead(operation.storeName, operation.recordId)?.payload?.storeId ?? requestGrant.storeId) !== requestGrant.storeId)) {
      return publicFailure(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED, "직원 차팅에서 내 초안만 반영할 수 있습니다.");
    }
    if (staffPrivate && body.operations.some(operation => {
      const head = hub.getRecordHead(operation.storeName, operation.recordId);
      return operation.payload.storeId !== requestGrant.storeId
        || (head ? head.payload?.storeId !== requestGrant.storeId : operation.baseRevision !== 0);
    })) return publicFailure(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT);
    if (body.syncRequestId !== undefined) {
      if (typeof securityStore.verifyRemoteSyncRequest !== "function") {
        return publicFailure(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST);
      }
      try {
        securityStore.verifyRemoteSyncRequest({
          requestId: body.syncRequestId,
          deviceId: body.deviceId,
          storeId: normalizeStoreId(body.storeId),
        });
      } catch (error) {
        return publicFailure(error?.code ?? SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, error?.message);
      }
    }
    const hubRequest = {
      contractVersion: body.contractVersion,
      realmId: body.realmId,
      deviceId: body.deviceId,
      lastPulledServerSeq: Number(body.lastPulledServerSeq) || 0,
      operations: body.operations,
    };
    // Filtering unauthorized catalog mutations must not bypass the original
    // batch limits merely because the allowed subset happens to be smaller.
    if (body.operations.length > LOCAL_HUB_MAX_PUSH_OPERATIONS
      || Buffer.byteLength(JSON.stringify(hubRequest), "utf8") > LOCAL_HUB_MAX_PUSH_BYTES) {
      return publicFailure(LOCAL_HUB_ERROR_CODES.BATCH_TOO_LARGE);
    }
    const allowedOperations = [];
    const verifiedOfflineOperationIds = new Set();
    const rejectedByIndex = [];
    for (const [index, operation] of body.operations.entries()) {
      const offlineAuthored = isOfflineAuthorEntitlementId(operation.authGrantId);
      const attributionGrant = offlineAuthored
        ? verifyOperationOfflineAuthorEntitlement(securityStore, operation)
        : verifyOperationAttributionGrant(securityStore, operation);
      if (!attributionGrant.ok) {
        const recovery = securityStore.getDeviceRecoveryState(body.deviceId);
        const recoveryReviewableError = [
          SYNTHETIC_SECURITY_ERROR_CODES.INVALID_AUTH_GRANT,
          SYNTHETIC_SECURITY_ERROR_CODES.INVALID_OFFLINE_AUTHORIZATION,
          SYNTHETIC_SECURITY_ERROR_CODES.AUTHOR_AUTHORIZATION_REVIEW_REQUIRED,
        ].includes(attributionGrant.errorCode);
        if (recovery && operation.storeName === "programs" && recoveryReviewableError) {
          try {
            await assertValidSyncEnvelope(operation);
          } catch {
            rejectedByIndex[index] = rejectedOperationAcknowledgement(
              operation,
              DEVICE_SYNC_ERROR_CODES.INVALID_ENVELOPE,
              "이전 PC 프로그램 원본 envelope를 확인할 수 없습니다.",
            );
            continue;
          }
          const currentHead = typeof hub.getRecordHead === "function"
            ? hub.getRecordHead(operation.storeName, operation.recordId)
            : null;
          rejectedByIndex[index] = authorityRecoveryProgramConflictAcknowledgement(operation, recovery, currentHead);
          continue;
        }
        if (recovery && operation.storeName === "customerWorkspaces" && recoveryReviewableError) {
          const currentHead = typeof hub.getRecordHead === "function"
            ? hub.getRecordHead(operation.storeName, operation.recordId)
            : null;
          rejectedByIndex[index] = authorityRecoveryReviewAcknowledgement(operation, recovery, currentHead);
          continue;
        }
        if (
          offlineAuthored
          && attributionGrant.errorCode
            === SYNTHETIC_SECURITY_ERROR_CODES.AUTHOR_AUTHORIZATION_REVIEW_REQUIRED
        ) {
          rejectedByIndex[index] = offlineAuthorReviewAcknowledgement(operation);
          continue;
        }
        return publicFailure(attributionGrant.errorCode);
      }
      const authorReview = await verifyAuthorReviewResolution(
        securityStore,
        operation,
        body.operations,
        attributionGrant,
        requestGrant,
        body,
      );
      if (!authorReview.ok) {
        rejectedByIndex[index] = rejectedOperationAcknowledgement(
          operation,
          authorReview.errorCode,
          authorReview.errorCode === SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED
            ? "원작성 권한 검토는 현재 로그인한 원장 또는 본사 관리자만 할 수 있습니다."
            : "원작성 권한 검토의 불변 작업 증거를 확인할 수 없습니다.",
        );
        continue;
      }
      const authorityRecoveryReview = await verifyAuthorityRecoveryResolution(
        securityStore,
        operation,
        body.operations,
        attributionGrant,
        requestGrant,
        body,
      );
      if (!authorityRecoveryReview.ok) {
        rejectedByIndex[index] = rejectedOperationAcknowledgement(
          operation,
          authorityRecoveryReview.errorCode,
          authorityRecoveryReview.errorCode === SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED
            ? "이전 PC 기록 검토는 현재 원장 또는 본사 관리자만 할 수 있습니다."
            : "이전 PC 기록의 불변 원본과 현재 관리자 확인을 검증할 수 없습니다.",
        );
        continue;
      }
      // Role belongs to the immutable author, not the current staff member
      // transporting another colleague's queue. Retain the denied payload on
      // its client through a rejected ACK, while letting unrelated care sync.
      if (operation.storeName === "programs" && !PROGRAM_AUTHOR_ROLES.includes(attributionGrant.role)) {
        rejectedByIndex[index] = {
          operationId: operation.operationId,
          payloadHash: operation.payloadHash,
          status: "rejected",
          serverSeq: null,
          recordRevision: null,
          errorCode: SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED,
          message: "관리 프로그램 변경은 본사·실장·원장 권한으로 작성한 기록만 반영할 수 있습니다.",
        };
      } else {
        allowedOperations.push(operation);
        if (offlineAuthored) verifiedOfflineOperationIds.add(operation.operationId);
      }
    }
    // No hub mutation occurs until every operation's attribution is verified.
    const result = await hub.push(
      { ...hubRequest, operations: allowedOperations },
      { verifiedOfflineOperationIds },
    );
    let allowedIndex = 0;
    const acknowledgements = body.operations.map((_, index) => rejectedByIndex[index] ?? result.acknowledgements[allowedIndex++])
      .map(ack => ack.currentPayload?.id && hub.customerDataUseControls(body.storeId, ack.currentPayload.id).length
        ? { ...ack, currentPayload: null, customerUseRestricted: true } : ack);
    let syncRequestAcknowledgement = null;
    if (body.syncRequestId !== undefined) {
      if (typeof securityStore.recordRemoteSyncRequestPush !== "function") {
        return publicFailure(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST);
      }
      try {
        const request = securityStore.recordRemoteSyncRequestPush({
          requestId: body.syncRequestId,
          deviceId: body.deviceId,
          storeId: normalizeStoreId(body.storeId),
          acknowledgements,
          zeroOutbox: body.operations.length === 0,
        });
        syncRequestAcknowledgement = { ...request, completionAccepted: false };
      } catch (error) {
        return publicFailure(error?.code ?? SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, error?.message);
      }
    }
    return {
      ok: true,
      ...result,
      acknowledgements,
      customerDeviceResultBinding: customerDeviceBindingHash(securityStore.getDeviceAuthorizationBinding(body.deviceId)),
      ...(syncRequestAcknowledgement ? { syncRequestAcknowledgement } : {}),
    };
  }

  function pullSigned(signedRequest = {}, { staffPrivate = false } = {}) {
    const { verified, body } = verifySignedBody(securityStore, signedRequest, { path: SIGNED_PULL_PATH });
    if (!verified.ok) return publicFailure(verified.errorCode);
    const bodyValidation = validatePullBody(body, realmId);
    if (!bodyValidation.ok) return bodyValidation;
    const requestGrant = verifyRequestGrant(securityStore, body);
    if (!requestGrant.ok) return publicFailure(requestGrant.errorCode);
    let customerDeviceResultAcknowledgements = [];
    let customerDeviceResultRejections = [];
    const customerBinding = securityStore.getDeviceAuthorizationBinding(body.deviceId);
    const receiveCustomerControls = !assignedOnly || hasLegacyCopy(customerBinding);
    if (!receiveCustomerControls && (body.customerDeviceResults?.length || body.customerUseControlAcks?.length)) {
      return publicFailure(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED);
    }
    let customerUseControlAcknowledgements = [], customerUseControlRejections = [];
    if (body.customerUseControlAcks !== undefined) {
      const before = JSON.stringify(customerBinding);
      try {
        customerUseControlAcknowledgements = hub.receiveCustomerUseAcknowledgements(body.customerUseControlAcks, {
          binding: customerBinding, roster: securityStore.listCustomerRequestKnownDevices(body.storeId),
          assertCurrent() {
            if (!verifyRequestGrant(securityStore, body).ok || JSON.stringify(securityStore.getDeviceAuthorizationBinding(body.deviceId)) !== before)
              throw Object.assign(new Error("현재 기기 권한이 바뀌었습니다."), { code: "CUSTOMER_USE_AUTH_REQUIRED" });
          },
        });
      } catch (error) {
        customerUseControlRejections = [{ code: error.code ?? "CUSTOMER_USE_ACK_INVALID" }];
      }
    }
    try {
      if (body.customerDeviceResults !== undefined) {
        const before = JSON.stringify(customerBinding);
        customerDeviceResultAcknowledgements = hub.receiveCustomerDeviceResults(body.customerDeviceResults, {
          binding: customerBinding,
          allowedSources: ["android", "foldable"].includes(customerBinding?.platform) ? ["indexeddb", "android-native"] : ["indexeddb"],
          roster: securityStore.listCustomerRequestKnownDevices(body.storeId),
          assertCurrent() {
            const grant = verifyRequestGrant(securityStore, body);
            if (!grant.ok || JSON.stringify(securityStore.getDeviceAuthorizationBinding(body.deviceId)) !== before) {
              throw Object.assign(new Error("현재 기기 권한이 바뀌었습니다."), { code: "CUSTOMER_DEVICE_RESULT_BINDING_MISMATCH" });
            }
          },
        });
      }
    } catch (error) {
      // Report failure never ACKs a cleanup result and never strands ordinary
      // sync. A fresh authenticated binding lets the device inspect/retry.
      customerDeviceResultRejections = Array.isArray(body.customerDeviceResults) ? body.customerDeviceResults.slice(0, 100)
        .map(report => ({ reportId: report?.reportId ?? null, code: error.code ?? "CUSTOMER_DEVICE_RESULT_INVALID" })) : [];
    }
    const pullResult = hub.pull({
      requestedRealmId: body.realmId,
      afterServerSeq: Number(body.afterServerSeq) || 0,
      limit: body.limit,
      highWatermarkServerSeq: body.highWatermarkServerSeq ?? null,
      ...(assignedOnly ? {programScope:{storeId:requestGrant.storeId, priorCopy:receiveCustomerControls}} : {}),
    });
    if (staffPrivate) {
      // A realm journal can contain old or foreign rows. Keep the scanned
      // cursor while projecting only records whose store is explicitly known.
      pullResult.changes = pullResult.changes.filter(change => change.payload?.storeId === requestGrant.storeId
        || change.redactedByCustomerDataRequest === true && change.storeId === requestGrant.storeId);
      if (pullResult.customerDataRequests) {
        pullResult.customerDataRequests = pullResult.customerDataRequests.filter(item => item.storeId === requestGrant.storeId);
      }
    }
    if (assignedOnly) {
      // Never silently re-filter an already paginated reply. That would make
      // the visible row sequence disagree with the client's acknowledgement.
      if (pullResult.changes.some(change => change.storeName !== "programs" ||
          change.payload?.storeId !== requestGrant.storeId)) {
        return publicFailure(SYNTHETIC_SECURITY_ERROR_CODES.ROLE_NOT_ALLOWED);
      }
      if (!receiveCustomerControls) pullResult.customerDataRequests = [];
    }
    const customerUseControls = receiveCustomerControls ? hub.customerDataUseControls(customerBinding.storeId) : [];
    const controlledCustomers = new Set(customerUseControls.map(control => control.customerId));
    // Preserve the author's operation identity/digest as provenance only. The
    // old signed body is neither rewritten nor returned through ordinary pull.
    pullResult.changes = pullResult.changes.map(change => change.storeName === "customerWorkspaces" && controlledCustomers.has(change.recordId)
      ? { ...change, payload: null, customerUseProjectionDeferred: true } : change);
    let syncRequestAcknowledgement = null;
    if (body.syncRequestProgress !== undefined) {
      if (typeof securityStore.reportRemoteSyncRequestProgress !== "function") {
        return publicFailure(SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST);
      }
      try {
        const progressResult = securityStore.reportRemoteSyncRequestProgress({
          deviceId: body.deviceId,
          storeId: normalizeStoreId(body.storeId),
          progress: body.syncRequestProgress,
        });
        syncRequestAcknowledgement = {
          ...progressResult.request,
          completionAccepted: progressResult.completionAccepted,
        };
      } catch (error) {
        return publicFailure(error?.code ?? SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, error?.message);
      }
    }
    let syncRequests = [];
    if (typeof securityStore.getPendingRemoteSyncRequests === "function") {
      try {
        syncRequests = securityStore.getPendingRemoteSyncRequests({
          deviceId: body.deviceId,
          storeId: normalizeStoreId(body.storeId),
        });
        for (const request of syncRequests) {
          securityStore.recordRemoteSyncRequestOffer({
            requestId: request.requestId,
            deviceId: body.deviceId,
            storeId: normalizeStoreId(body.storeId),
            highWatermarkServerSeq: pullResult.highWatermarkServerSeq,
          });
        }
      } catch (error) {
        return publicFailure(error?.code ?? SYNTHETIC_SECURITY_ERROR_CODES.INVALID_REQUEST, error?.message);
      }
    }
    return {
      ok: true,
      ...pullResult,
      customerDeviceResultBinding: customerDeviceBindingHash(customerBinding),
      customerDeviceResultAcknowledgements,
      customerDeviceResultRejections,
      customerDeviceResultRequests: receiveCustomerControls ? hub.customerDeviceResultRequests(customerBinding) : [],
      customerUseControls,
      customerUseWorkspaces: assignedOnly ? [] : hub.customerUseWorkspaces(customerBinding.storeId),
      customerUseControlAcknowledgements,
      customerUseControlRejections,
      syncRequests,
      ...(syncRequestAcknowledgement ? { syncRequestAcknowledgement } : {}),
    };
  }

  return Object.freeze({
    realmId,
    pushSigned,
    pullSigned,
  });
}
