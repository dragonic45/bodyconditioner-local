import { LOCAL_DEMO_ENDPOINT, LOCAL_DEMO_REALM } from "../domain/appChannel.js";
import { isMasterStoreActor } from "../domain/masterStoreAccess.js";
import { collectCustomerDeviceResults, acknowledgeCustomerDeviceResults } from "./customerDataRequestDeviceResultsDb.js";
import { applyCustomerUseControls, pendingCustomerUseAcks, acknowledgeCustomerUseControls, customerUseControlRows, readCustomerUseControls } from "./customerDataUseControlDb.js";
import { customerUseEnvelopeAllowed, customerUseSafeStatusRows } from "../domain/customerDataUseControl.js";
import {
  DEFAULT_STORE_ID,
  STORE_NAMES,
} from "../domain/clinic.js";
import {
  CLOUD_SYNTHETIC_HTTPS_TRANSPORT,
  DEVICE_SYNC_CLOUD_SAFETY_BOUNDARY,
  DEVICE_SYNC_CONTRACT_VERSION,
  DEVICE_SYNC_DEMO_REALM_PREFIX,
  DEVICE_SYNC_ERROR_CODES,
  DEVICE_SYNC_SAFETY_BOUNDARY,
  PAIRED_SYNTHETIC_TLS_TRANSPORT,
  DeviceSyncValidationError,
  canonicalizeJson,
  createSyncOperation,
} from "../domain/deviceSync.js";
import { isPairedLocalActor } from "../domain/offlineAuthorization.js";
import { validateCustomerWorkspacePayload } from "../domain/customerWorkspaceSync.js";
import { validateAuthorityReviewBoundary } from "../domain/authorityRecovery.js";
import { CUSTOMER_DATA_REQUEST_REDACTED_ACK, customerDataRequestIds, validateCustomerDataRequestSyncBundle } from "../domain/customerDataRequestSyncProtocol.js";
import { applyCustomerDataRequestLocalReceipt } from "./customerDataRequestLocalCleanupDb.js";
import {
  configureCloudSyntheticHubState,
  configurePairedSyntheticHubState,
  configureSyntheticLocalHubState,
  DEVICE_SYNC_STATE_ID,
  getImmutableSyncEnvelope,
  listSyncConflicts,
  listSyncOperations,
  loadDeviceSyncState,
  loadDeviceSyncSummary,
  markSyncOperationAcknowledged,
  markSyncOperationConflict,
  markSyncOperationFailed,
  markSyncOperationRejected,
  recoverNativeSerializationRejections,
  saveImmutableSyncOperation,
  updateDeviceSyncState,
} from "./deviceSyncDb.js";
import {
  getAll,
  requestToPromise,
  transactionDone,
} from "./clinicDb.js";
import {
  acknowledgeCustomerWorkspaceOperation,
  applyPulledCustomerWorkspaceChange,
  queueDirtyCustomerWorkspaces,
  reconcileRedundantCustomerWorkspaceReviews,
  stageSyntheticCustomerWorkspaceOutbox,
} from "./customerWorkspaceSync.js";

const SYNCABLE_OUTBOX_STATUS = new Set(["pending"]);
const RETRYABLE_OPERATION_STATUS = new Set(["pending", "failed"]);
const AUTHOR_REVIEW_ERROR_CODE = "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED";
const DEFAULT_PULL_LIMIT = 200;
const MAX_PUSH_REQUEST_BYTES = 1024 * 1024;
const PUSH_REQUEST_BYTE_MARGIN = 64 * 1024;
const RETRY_DEVICE_SYNC_IN_FLIGHT = new WeakMap();
const SYNC_STAGE_ERROR_FALLBACKS = Object.freeze({
  prepare: "SYNC_PREPARE_FAILED",
  resultCollection: "SYNC_RESULT_COLLECTION_FAILED",
  enqueue: "SYNC_QUEUE_ENQUEUE_FAILED",
  retry: "SYNC_QUEUE_RETRY_FAILED",
  pull: "HUB_PULL_FAILED",
  receiptAck: "SYNC_QUEUE_ACK_FAILED",
  requestProgress: "SYNC_REQUEST_PROGRESS_FAILED",
});
const KNOWN_SYNC_ERROR_CODES = new Set([
  ...Object.values(DEVICE_SYNC_ERROR_CODES),
  ...Object.values(SYNC_STAGE_ERROR_FALLBACKS),
  "SYNC_QUEUE_SCOPE_MISMATCH",
  "SYNC_QUEUE_RESULT_INVALID",
  "SYNC_ENQUEUE_RESULT_INVALID",
  "SYNC_QUEUE_STORAGE_AUTH_FAILED",
  "SYNC_QUEUE_STORAGE_FAILED",
  "SYNC_QUEUE_STORAGE_INVALID",
  "SYNC_QUEUE_CAPACITY_REACHED",
  "SYNC_QUEUE_STATUS_FAILED",
  "SYNC_QUEUE_RESULTS_FAILED",
  "SYNC_QUEUE_ACKNOWLEDGE_FAILED",
  "SYNC_QUEUE_FAILED",
  "SYNC_FAILED",
  "SYNC_PUSH_FAILED",
  "SYNC_PULL_FAILED",
  "HUB_PUSH_FAILED",
  "REQUEST_NOT_YET_VALID",
  "HUB_UNREACHABLE",
  "HUB_UNAVAILABLE",
  "RECONNECT_FAILED",
  "LOCAL_NETWORK_BLOCKED",
  "HUB_NETWORK_UNAVAILABLE",
  "STORE_NETWORK_UNAVAILABLE",
  "LOCAL_NETWORK_PERMISSION_REQUIRED",
  "STORE_WIFI_PERMISSION_REQUIRED",
  "STORE_WIFI_PERMISSION_DENIED",
  "STORE_WIFI_PERMISSION_PERMANENTLY_DENIED",
  "STORE_WIFI_RUNTIME_PERMISSION_MISSING",
  "STORE_WIFI_PLATFORM_RESTRICTED",
  "WIFI_DISABLED",
  "WIFI_REQUIRED",
  "INTERNET_PRESERVATION_REQUIRED",
  "STORE_WIFI_REJECTED",
  "STORE_WIFI_TIMEOUT",
  "STORE_WIFI_POLICY_CLEANUP_PENDING",
  "STORE_WIFI_SUGGESTION_CLEANUP_FAILED",
  "TRANSPORT_REQUIRED",
  "LOCAL_RESUME_FAILED",
  "LOCAL_AUTH_REQUIRED",
  "NATIVE_PLUGIN_ERROR",
  "PAIRED_HUB_ERROR",
  "NATIVE_UNAVAILABLE",
  "INVALID_RECEIPTS",
  "AUTH_REQUIRED",
  "ONLINE_AUTH_REQUIRED",
  "AUTH_GRANT_EXPIRED",
  "INVALID_AUTH_GRANT",
  "AUTH_SESSION_SUPERSEDED",
  "AUTH_SUPERSEDED",
  "SYNC_SESSION_REQUIRED",
  "LOGOUT_PENDING",
  "UNPAIR_CONFIRMATION_PENDING",
  "DEVICE_REVOKED",
  "LOCAL_CREDENTIAL_REVOKED",
  "LOCAL_AUTH_REVOKED",
  "LOCAL_AUTHORIZATION_REVOKED",
  "INVALID_OFFLINE_AUTHORIZATION",
  "ROLE_NOT_ALLOWED",
  "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED",
  "CUSTOMER_DATA_REQUEST_LOCAL_REVIEW_REQUIRED",
  "CUSTOMER_DATA_REQUEST_SYNC_INVALID",
  "PROFILE_INCOMPLETE",
  "DEVICE_SECURITY_FAILED",
  "FINGERPRINT_MISMATCH",
  "SIGNATURE_INVALID",
  "REALM_MISMATCH",
]);
const HARD_SYNC_BOUNDARY_ERROR_CODES = new Set([
  "AUTH_REQUIRED",
  "ONLINE_AUTH_REQUIRED",
  "AUTH_GRANT_EXPIRED",
  "INVALID_AUTH_GRANT",
  "AUTH_SESSION_SUPERSEDED",
  "AUTH_SUPERSEDED",
  "SYNC_SESSION_REQUIRED",
  "LOCAL_RESUME_FAILED",
  "LOCAL_AUTH_REQUIRED",
  "LOGOUT_PENDING",
  "UNPAIR_CONFIRMATION_PENDING",
  "DEVICE_REVOKED",
  "LOCAL_CREDENTIAL_REVOKED",
  "LOCAL_AUTH_REVOKED",
  "LOCAL_AUTHORIZATION_REVOKED",
  "INVALID_OFFLINE_AUTHORIZATION",
  "ROLE_NOT_ALLOWED",
  "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED",
  "PROFILE_INCOMPLETE",
  "DEVICE_SECURITY_FAILED",
  "FINGERPRINT_MISMATCH",
  "SIGNATURE_INVALID",
  "REALM_MISMATCH",
  DEVICE_SYNC_ERROR_CODES.INVALID_REALM,
]);

function safeSyncStageErrorCode(error, fallbackCode) {
  const candidate = String(error?.code ?? "").trim();
  return KNOWN_SYNC_ERROR_CODES.has(candidate) ? candidate : fallbackCode;
}

function isHardSyncBoundaryError(errorOrCode) {
  const code = typeof errorOrCode === "string"
    ? errorOrCode
    : String(errorOrCode?.code ?? "").trim();
  return HARD_SYNC_BOUNDARY_ERROR_CODES.has(code);
}

function currentQueueAuthBoundaryError(queueStatus) {
  return queueStatus?.operations
    ?.filter((operation) => operation?.state === "awaiting_auth")
    .map((operation) => String(operation.lastErrorCode ?? "").trim())
    .find((code) => isHardSyncBoundaryError(code)) ?? null;
}

function syncStageResult(status = "skipped", {
  errorCode = null,
  attemptedCount = 0,
  succeededCount = 0,
  preservedCount = 0,
} = {}) {
  return {
    status,
    errorCode,
    attemptedCount: Math.max(0, Number(attemptedCount) || 0),
    succeededCount: Math.max(0, Number(succeededCount) || 0),
    preservedCount: Math.max(0, Number(preservedCount) || 0),
  };
}

function collectSyncStageErrors(stageResults) {
  return ["prepare", "resultCollection", "receiptAck", "enqueue", "retry", "pull", "requestProgress"]
    .flatMap((stage) => stageResults[stage]?.errorCode
      ? [{ stage, errorCode: stageResults[stage].errorCode }]
      : []);
}

function isoTime(now = new Date()) {
  return typeof now === "string" ? now : now.toISOString();
}

function jsonByteLength(value) {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

function pushRequestEnvelope(state, deviceId, operations, syncRequestId = null) {
  return {
    contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
    realmId: state.realmId,
    deviceId,
    lastPulledServerSeq: Number(state.lastPulledServerSeq) || 0,
    operations: operations.map(getImmutableSyncEnvelope),
    ...(syncRequestId ? { syncRequestId } : {}),
  };
}

function authorReviewReferences(operation) {
  if (operation?.storeName !== STORE_NAMES.customerWorkspaces) return [];
  return [operation.payload?.metadata?.authorReviewOf, operation.payload?.metadata?.authorityRecoveryOf]
    .flatMap((references) => Array.isArray(references) ? references : []);
}

function matchesReviewReference(operation, reference, resolution) {
  return operation
    && operation.storeName === STORE_NAMES.customerWorkspaces
    && operation.realmId === resolution.realmId
    && String(operation.deviceId) === String(resolution.deviceId)
    && String(operation.recordId) === String(resolution.recordId)
    && operation.operationId === reference?.operationId
    && operation.payloadHash === reference?.payloadHash
    && operation.actorId === reference?.actorId
    && operation.authGrantId === reference?.authGrantId
    && operation.createdAtClient === reference?.createdAtClient;
}

function matchesAuthorReviewEvidence(operation, reference, resolution) {
  return matchesReviewReference(operation, reference, resolution)
    && operation.status === "rejected"
    && operation.lastErrorCode === AUTHOR_REVIEW_ERROR_CODE
    && !operation.resolvedAt;
}

// A completed review from the previous PC is historical evidence, not a new
// review by the current employee. Send only the byte-equivalent archived
// envelopes for the new PC to revalidate; never reopen/re-author the evidence
// or treat the previous PC's approval as current authorization.
function matchesArchivedReviewEvidence(operation, reference, resolution, state, archive, archivedById) {
  const target = archive?.targetProfile;
  if (!state.recoveryRegistrationId || !state.authorityInstanceId
    || archive?.id !== `authority-recovery:${state.recoveryRegistrationId}`
    || !["realmId", "deviceId", "authorityInstanceId", "recoveryRegistrationId"].every(key => target?.[key] === state[key])
    || resolution.previousAuthorityRegistrationId !== state.recoveryRegistrationId
    || operation?.previousAuthorityRegistrationId !== state.recoveryRegistrationId
    || !matchesReviewReference(operation, reference, resolution)) return false;
  return [resolution, operation].every(record => {
    const archived = archivedById.get(record.operationId);
    return archived && canonicalizeJson(getImmutableSyncEnvelope(archived)) === canonicalizeJson(getImmutableSyncEnvelope(record));
  });
}

function matchesAuthorityReviewScope(operation, reference) {
  return !reference?.recoveryRegistrationId || (
    operation.reviewBoundary?.recoveryRegistrationId === reference.recoveryRegistrationId
    && operation.reviewBoundary?.authorityInstanceId === reference.authorityInstanceId
  );
}

function selectBoundedPushOperations(state, deviceId, operations, {
  maxRequestBytes = MAX_PUSH_REQUEST_BYTES,
  marginBytes = PUSH_REQUEST_BYTE_MARGIN,
} = {}) {
  const byteBudget = Math.max(0, Number(maxRequestBytes) - Math.max(0, Number(marginBytes) || 0));
  const selected = [];
  const oversized = [];
  let requestBytes = jsonByteLength(pushRequestEnvelope(state, deviceId, selected));

  const operationById = new Map(operations.map((operation) => [operation.operationId, operation]));
  const neighbors = new Map(operations.map(operation => [operation.operationId, new Set()]));
  for (const operation of operations) {
    for (const reference of authorReviewReferences(operation)) {
      if (!operationById.has(reference.operationId)) throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "검토 원본이 전송 묶음에 없습니다.");
      neighbors.get(operation.operationId).add(reference.operationId);
      neighbors.get(reference.operationId).add(operation.operationId);
    }
  }
  const grouped = new Set();
  let oversizedCount = 0;
  for (const operation of operations) {
    if (grouped.has(operation.operationId)) continue;
    const component = new Set();
    const pending = [operation.operationId];
    while (pending.length) {
      const id = pending.pop();
      if (component.has(id)) continue;
      component.add(id);
      pending.push(...neighbors.get(id));
    }
    component.forEach(id => grouped.add(id));
    // Nested and shared references form one group; neither a byte cut nor a
    // batch-count cut may detach an old original from its review chain.
    const group = operations.filter(item => component.has(item.operationId));
    const singleOperationBytes = jsonByteLength(pushRequestEnvelope(state, deviceId, group));
    if (singleOperationBytes > byteBudget || group.length > 100) {
      for (const item of group.filter(item => group.length === 1 || authorReviewReferences(item).length > 0)) {
        oversized.push({ operation: item, requestBytes: singleOperationBytes, byteBudget });
      }
      oversizedCount += group.length;
      continue;
    }
    const candidateBytes = jsonByteLength(pushRequestEnvelope(state, deviceId, [...selected, ...group]));
    if (candidateBytes > byteBudget || selected.length + group.length > 100) break;
    selected.push(...group);
    requestBytes = candidateBytes;
  }

  return {
    selected,
    oversized,
    requestBytes,
    byteBudget,
    deferredCount: operations.length - selected.length - oversizedCount,
  };
}

async function listRetryableOperationsForDevice(db, {
  deviceId,
  state,
  onlyCustomerIds = null,
  limit = 100,
} = {}) {
  const transaction = db.transaction([STORE_NAMES.syncOperations, STORE_NAMES.syncState, STORE_NAMES.syncMeta], "readonly");
  const done = transactionDone(transaction);
  const [records, currentState, useRows] = await Promise.all([
    requestToPromise(transaction.objectStore(STORE_NAMES.syncOperations).getAll()),
    requestToPromise(transaction.objectStore(STORE_NAMES.syncState).get(DEVICE_SYNC_STATE_ID)),
    requestToPromise(transaction.objectStore(STORE_NAMES.syncMeta).getAll()),
  ]);
  const needsHistoricalEvidence = state.recoveryRegistrationId && records.some(record => RETRYABLE_OPERATION_STATUS.has(record.status)
    && record.retryable !== false
    && authorReviewReferences(record).length > 0);
  const archive = needsHistoricalEvidence && state.recoveryArchiveId
    ? await requestToPromise(transaction.objectStore(STORE_NAMES.syncMeta).get(state.recoveryArchiveId)) : null;
  await done;
  if (!sameSyncProfile(currentState, state, deviceId)) {
    throw new DeviceSyncValidationError("AUTH_SUPERSEDED", "동기화 중 등록 기기 프로필이 변경되었습니다.");
  }
  const archivedById = new Map((archive?.operations ?? []).map(operation => [operation.operationId, operation]));
  const scope = Array.isArray(onlyCustomerIds) ? new Set(onlyCustomerIds.map(String)) : null;
  const retryable = records
    .filter(operation => customerUseEnvelopeAllowed(operation, customerUseControlRows(useRows, state.realmId)))
    .filter((operation) => RETRYABLE_OPERATION_STATUS.has(operation.status))
    .filter((operation) => operation.retryable !== false)
    .filter((operation) => String(operation.deviceId) === String(deviceId))
    .filter((operation) => !scope || (operation.storeName === STORE_NAMES.customerWorkspaces && scope.has(String(operation.recordId))))
    .sort((a, b) => (
      String(a.createdAtClient).localeCompare(String(b.createdAtClient))
      || String(a.operationId).localeCompare(String(b.operationId))
    ))
    .slice(0, Math.max(0, Math.min(500, Number(limit) || 100)));
  const byId = new Map(records.map((operation) => [operation.operationId, operation]));
  const expanded = [];
  const included = new Set();
  const visiting = new Set();
  function expand(operation) {
    if (visiting.has(operation.operationId) || visiting.size >= 100) {
      throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "검토 원본 연결이 순환하거나 너무 깊습니다.");
    }
    if (included.has(operation.operationId)) return;
    visiting.add(operation.operationId);
    const references = authorReviewReferences(operation);
    if (references.length > 20) {
      throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "원작성 권한 검토 작업 수가 허용 범위를 넘었습니다.");
    }
    for (const reference of references) {
      const evidence = byId.get(reference?.operationId);
      const currentReview = matchesAuthorReviewEvidence(evidence, reference, operation) && matchesAuthorityReviewScope(evidence, reference);
      if (!currentReview && !matchesArchivedReviewEvidence(evidence, reference, operation, state, archive, archivedById)) {
        throw new DeviceSyncValidationError("AUTH_SUPERSEDED", "원작성 권한 검토 작업이 보존된 불변 원본과 일치하지 않습니다.");
      }
      expand(evidence);
    }
    visiting.delete(operation.operationId);
    expanded.push(operation);
    included.add(operation.operationId);
  }
  for (const operation of retryable) expand(operation);
  return expanded;
}

function assertSyntheticSyncActor(actor) {
  const prototypeActor = (
    actor?.authenticated === true
    && actor.authorizationSource === "prototype-pin"
    && actor.id
  );
  const pairedActor = (
    actor?.authenticated === true
    && actor.authorizationSource === "paired-native-pin"
    && actor.id
    && String(actor.authGrantId ?? "").trim()
  ) || isMasterStoreActor(actor);
  const pairedLocalActor = isPairedLocalActor(actor);
  const cloudActor = (
    actor?.authenticated === true
    && actor.authorizationSource === "cloud-device-pin"
    && actor.id
    && String(actor.authGrantId ?? "").trim()
  );
  if (!prototypeActor && !pairedActor && !pairedLocalActor && !cloudActor) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.AUTH_REQUIRED,
      "합성 동기화는 인증된 직원과 유효한 권한 grant가 필요합니다.",
      {
        actorId: actor?.id ?? null,
        authorizationSource: actor?.authorizationSource ?? null,
      },
    );
  }
  return actor;
}

function assertPrototypePinActor(actor) {
  if (actor?.authenticated !== true || actor.authorizationSource !== "prototype-pin" || !actor.id) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.AUTH_REQUIRED,
      "합성 localhost 동기화는 prototype PIN으로 인증된 직원만 설정할 수 있습니다.",
      {
        actorId: actor?.id ?? null,
        authorizationSource: actor?.authorizationSource ?? null,
      },
    );
  }
  return actor;
}

function assertSafeSyntheticHubState(state = {}) {
  if (state.transport === CLOUD_SYNTHETIC_HTTPS_TRANSPORT) {
    if (
      !String(state.realmId ?? "").startsWith(DEVICE_SYNC_DEMO_REALM_PREFIX)
      || state.endpoint !== null
      || state.managedTransportRequired !== true
      || state.syntheticDataOnly !== true
      || state.realCustomerDataAllowed !== false
    ) {
      throw new DeviceSyncValidationError(
        DEVICE_SYNC_ERROR_CODES.INVALID_REALM,
        DEVICE_SYNC_CLOUD_SAFETY_BOUNDARY.notice,
        {
          realmId: state.realmId ?? null,
          transport: state.transport ?? null,
        },
      );
    }
    return state;
  }
  if (state.transport === PAIRED_SYNTHETIC_TLS_TRANSPORT) {
    if (
      !String(state.realmId ?? "").startsWith(DEVICE_SYNC_DEMO_REALM_PREFIX)
      || state.endpoint !== null
      || state.nativeTransportRequired !== true
    ) {
      throw new DeviceSyncValidationError(
        DEVICE_SYNC_ERROR_CODES.INVALID_REALM,
        DEVICE_SYNC_SAFETY_BOUNDARY.notice,
        {
          realmId: state.realmId ?? null,
          transport: state.transport ?? null,
        },
      );
    }
    return {
      ...state,
      syntheticDataOnly: true,
      realCustomerDataAllowed: false,
    };
  }
  let parsed;
  try {
    parsed = new URL(state.endpoint);
  } catch {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_REALM,
      "저장된 localhost 허브 endpoint가 올바르지 않습니다.",
    );
  }
  const hasPathOrCredentials = (
    parsed.username
    || parsed.password
    || (parsed.pathname && parsed.pathname !== "/")
    || parsed.search
    || parsed.hash
  );
  if (
    !String(state.realmId ?? "").startsWith(DEVICE_SYNC_DEMO_REALM_PREFIX)
    || parsed.protocol !== "http:"
    || parsed.hostname !== "127.0.0.1"
    || hasPathOrCredentials
  ) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_REALM,
      DEVICE_SYNC_SAFETY_BOUNDARY.notice,
      {
        realmId: state.realmId ?? null,
        endpoint: state.endpoint ?? null,
      },
    );
  }
  return {
    ...state,
    endpoint: parsed.origin,
  };
}

function normalizeOperationType(operation) {
  return operation === "delete" ? "delete" : "upsert";
}

function isSyncableSyntheticProgramOutbox(record) {
  return (
    record?.outboxVersion === 7
    && record.automaticTransmissionAllowed === true
    && record.storeName === STORE_NAMES.programs
    && record.payload?.synthetic === true
    && SYNCABLE_OUTBOX_STATUS.has(record.status)
    && !record.operationId
  );
}

function isBlockedModernOutbox(record) {
  return (
    record?.outboxVersion === 7
    && record.status === "pending"
    && (
      ![STORE_NAMES.programs, STORE_NAMES.customerWorkspaces].includes(record.storeName)
      || record.payload?.synthetic !== true
      || record.automaticTransmissionAllowed !== true
    )
  );
}

async function updateOutboxRecord(db, outboxId, patch = {}, { now = new Date(), expectedRecord = null } = {}) {
  const transaction = db.transaction(STORE_NAMES.syncOutbox, "readwrite");
  const store = transaction.objectStore(STORE_NAMES.syncOutbox);
  const current = await requestToPromise(store.get(String(outboxId)));
  if (!current) {
    await transactionDone(transaction);
    return null;
  }
  if (expectedRecord && JSON.stringify(current) !== JSON.stringify(expectedRecord)) {
    await transactionDone(transaction);
    return current;
  }
  const updated = {
    ...current,
    ...patch,
    updatedAt: isoTime(now),
  };
  store.put(updated);
  await transactionDone(transaction);
  return updated;
}

async function markNonSyncableOutbox(db, records, { now = new Date(), limit = 500 } = {}) {
  const candidates = records
    .filter(isBlockedModernOutbox)
    .slice(0, Math.max(0, Math.min(500, Number(limit) || 500)));
  const updated = [];
  for (const record of candidates) {
    const reason = record.storeName === STORE_NAMES.programs && record.payload?.synthetic === true
      ? "auth_required"
      : "not_synthetic_sync_scope";
    updated.push(await updateOutboxRecord(db, record.id, {
      status: reason === "auth_required" ? "blocked_auth" : "blocked_safety",
      transmissionBlockedReason: reason,
      automaticTransmissionAllowed: false,
    }, { now, expectedRecord: record }));
  }
  return updated.filter(Boolean);
}

async function stageSyntheticProgramOutbox(db, {
  actor,
  deviceId,
  state,
  now = new Date(),
  limit = 100,
} = {}) {
  assertSyntheticSyncActor(actor);
  const outbox = await getAll(db, STORE_NAMES.syncOutbox);
  await markNonSyncableOutbox(db, outbox, { now });
  const eligible = outbox
    .filter((record) => String(record.deviceId ?? deviceId) === String(deviceId))
    .filter(isSyncableSyntheticProgramOutbox)
    .sort((a, b) => (
      String(a.createdAt).localeCompare(String(b.createdAt))
      || String(a.id).localeCompare(String(b.id))
    ))
    .slice(0, Math.max(0, Math.min(100, Number(limit) || 100)));

  const staged = [];
  let deviceSeq = Math.max(0, Number(state?.lastDeviceSeq) || 0);
  for (const record of eligible) {
    // Existing immutable originals may request comparison, but a fresh save
    // cannot relabel a previous PC program as current-manager work implicitly.
    if (record.payload?.authorityRecoveryPending && !record.resolutionOfConflictId) continue;
    deviceSeq += 1;
    const payload = {
      ...record.payload,
      id: record.recordId,
      storeId: record.storeId ?? record.payload?.storeId ?? actor.storeId ?? DEFAULT_STORE_ID,
      synthetic: true,
    };
    const operation = normalizeOperationType(record.operation);
    const envelope = await createSyncOperation({
      realmId: state.realmId,
      deviceId: record.deviceId ?? deviceId,
      deviceSeq,
      actorId: record.actorId,
      authGrantId: record.authGrantId,
      storeName: STORE_NAMES.programs,
      recordId: record.recordId,
      operation,
      baseRevision: Number(payload.hubRecordRevision ?? payload.syncedRecordRevision ?? record.baseRevision ?? 0) || 0,
      clientRevision: Math.max(1, Number(record.revision) || 1),
      payload,
    }, { now: record.createdAt ?? now });
    const saved = await saveImmutableSyncOperation(db, envelope, {
      now,
      sourceOutboxId: record.id,
    });
    await updateOutboxRecord(db, record.id, {
      status: "staged",
      operationId: saved.operation.operationId,
      payloadHash: saved.operation.payloadHash,
      stagedAt: isoTime(now),
      deviceSeq,
    }, { now, expectedRecord: record });
    staged.push(saved.operation);
  }
  if (staged.length > 0) {
    await updateDeviceSyncState(db, {
      lastDeviceSeq: deviceSeq,
      lastWriteAt: isoTime(now),
      hubState: state?.hubState ?? "offline",
    }, { now });
  }
  return staged;
}

async function pushViaHttp(state, deviceId, operations, { fetchImpl = globalThis.fetch } = {}) {
  const safeState = assertSafeSyntheticHubState(state);
  if (typeof fetchImpl !== "function") {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_REALM,
      "fetch를 사용할 수 없어 localhost 허브에 연결할 수 없습니다.",
    );
  }
  const response = await fetchImpl(`${safeState.endpoint}/sync/v1/push`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
      realmId: safeState.realmId,
      deviceId,
      lastPulledServerSeq: Number(safeState.lastPulledServerSeq) || 0,
      operations: operations.map(getImmutableSyncEnvelope),
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new DeviceSyncValidationError(
      body.errorCode ?? "HUB_PUSH_FAILED",
      body.message ?? "localhost 허브 push에 실패했습니다.",
    );
  }
  return body;
}

async function pullViaHttp(state, {
  afterServerSeq,
  limit,
  highWatermarkServerSeq = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  const safeState = assertSafeSyntheticHubState(state);
  if (typeof fetchImpl !== "function") {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_REALM,
      "fetch를 사용할 수 없어 localhost 허브에 연결할 수 없습니다.",
    );
  }
  const url = new URL(`${safeState.endpoint}/sync/v1/pull`);
  url.searchParams.set("realmId", safeState.realmId);
  url.searchParams.set("afterServerSeq", String(afterServerSeq));
  url.searchParams.set("limit", String(limit));
  if (highWatermarkServerSeq !== null) {
    url.searchParams.set("highWatermarkServerSeq", String(highWatermarkServerSeq));
  }
  const response = await fetchImpl(url);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new DeviceSyncValidationError(
      body.errorCode ?? "HUB_PULL_FAILED",
      body.message ?? "localhost 허브 pull에 실패했습니다.",
    );
  }
  return body;
}

async function pushToHub(state, deviceId, operations, transport = null, { syncRequestId = null } = {}) {
  const safeState = assertSafeSyntheticHubState(state);
  const request = pushRequestEnvelope(safeState, deviceId, operations, syncRequestId);
  if (transport?.push) {
    return transport.push(request);
  }
  if (safeState.transport === CLOUD_SYNTHETIC_HTTPS_TRANSPORT) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.TRANSPORT_REQUIRED,
      "관리형 클라우드 전송 모듈이 필요합니다.",
    );
  }
  return pushViaHttp(safeState, deviceId, operations, transport ?? {});
}

async function pullFromHub(state, pullInput, transport = null) {
  const safeState = assertSafeSyntheticHubState(state);
  if (transport?.pull) {
    return transport.pull({
      requestedRealmId: safeState.realmId,
      ...pullInput,
    });
  }
  if (safeState.transport === CLOUD_SYNTHETIC_HTTPS_TRANSPORT) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.TRANSPORT_REQUIRED,
      "관리형 클라우드 전송 모듈이 필요합니다.",
    );
  }
  return pullViaHttp(safeState, pullInput, transport ?? {});
}

function validatePushAcknowledgements(state, operations, pushResult) {
  if (
    pushResult?.contractVersion !== DEVICE_SYNC_CONTRACT_VERSION
    || pushResult?.realmId !== state.realmId
    || !Array.isArray(pushResult?.acknowledgements)
  ) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
      "push ACK 응답의 Realm 또는 계약 형식이 올바르지 않습니다.",
    );
  }
  const operationById = new Map(operations.map((operation) => [operation.operationId, operation]));
  const seen = new Set();
  for (const ack of pushResult.acknowledgements) {
    const operation = operationById.get(ack?.operationId);
    const status = ack?.status;
    const ackContractVersion = ack?.contractVersion ?? pushResult.contractVersion;
    const ackRealmId = ack?.realmId ?? pushResult.realmId;
    if (
      !operation
      || seen.has(ack.operationId)
      || ackContractVersion !== DEVICE_SYNC_CONTRACT_VERSION
      || ackRealmId !== state.realmId
      || !["applied", "duplicate", "conflict", "rejected", CUSTOMER_DATA_REQUEST_REDACTED_ACK].includes(status)
      || ack.payloadHash !== operation.payloadHash
    ) {
      throw new DeviceSyncValidationError(
        DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
        "push ACK가 제출한 불변 operation과 일치하지 않습니다.",
      );
    }
    if (ack.redactedByCustomerDataRequest === true || status === CUSTOMER_DATA_REQUEST_REDACTED_ACK) {
      customerDataRequestIds(ack);
      if (status !== CUSTOMER_DATA_REQUEST_REDACTED_ACK || ack.redactedByCustomerDataRequest !== true
        || operation.storeName !== STORE_NAMES.customerWorkspaces || ack.storeName !== operation.storeName
        || ack.recordId !== operation.recordId || ack.storeId !== (operation.payload?.storeId ?? operation.storeId)) {
        throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "정리된 고객자료의 처리 근거가 제출 자료와 다릅니다.");
      }
      seen.add(ack.operationId);
      continue;
    }
    if (
      (status === "applied" || status === "duplicate")
      && (
        !Number.isSafeInteger(ack.serverSeq)
        || ack.serverSeq < 1
        || !Number.isSafeInteger(ack.recordRevision)
        || ack.recordRevision < 1
      )
    ) {
      throw new DeviceSyncValidationError(
        DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
        "성공 ACK에는 1 이상의 serverSeq와 recordRevision이 필요합니다.",
      );
    }
    if (
      status === "conflict"
      && (
        !String(ack.conflictId ?? "").trim()
        || !String(ack.conflictType ?? "").trim()
      )
    ) {
      throw new DeviceSyncValidationError(
        DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
        "충돌 ACK에는 conflictId와 conflictType이 필요합니다.",
      );
    }
    if (status === "conflict" && operation.storeName === STORE_NAMES.customerWorkspaces) {
      const hasHead = ack.currentRecordRevision !== null && ack.currentRecordRevision !== undefined;
      const payloadResult = hasHead ? validateCustomerWorkspacePayload(ack.currentPayload) : null;
      if (
        (hasHead && (
          !Number.isSafeInteger(ack.currentRecordRevision) || ack.currentRecordRevision < 1
          || !Number.isSafeInteger(ack.currentServerSeq) || ack.currentServerSeq < 1
          || !payloadResult?.valid
          || String(ack.currentPayload?.id ?? "") !== String(operation.recordId)
          || String(ack.currentPayload?.storeId ?? "") !== String(operation.payload?.storeId ?? "")
        ))
        || (!hasHead && (ack.currentPayload !== null || ack.currentServerSeq !== null))
      ) {
        throw new DeviceSyncValidationError(
          DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
          "고객 작업공간 충돌 ACK의 현재 PC 원본이 올바르지 않습니다.",
        );
      }
    }
    if (status === "conflict" && ack.conflictType === "previous_pc_program_review_required") {
      const absent = ack.currentPayload === null && ack.currentRecordRevision === 0 && ack.currentServerSeq === 0;
      const validHead = ack.currentPayload?.id === operation.recordId && ack.currentPayload?.synthetic === true
        && ack.currentPayload?.storeId === operation.payload?.storeId
        && Number.isSafeInteger(ack.currentRecordRevision) && ack.currentRecordRevision > 0
        && Number.isSafeInteger(ack.currentServerSeq) && ack.currentServerSeq > 0;
      if (operation.storeName !== STORE_NAMES.programs || !state.recoveryRegistrationId
        || operation.previousAuthorityRegistrationId !== state.recoveryRegistrationId
        || ack.authorityInstanceId !== state.authorityInstanceId || ack.recoveryRegistrationId !== state.recoveryRegistrationId
        || (!absent && !validHead)) {
        throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "현재 PC에서 확인한 프로그램 비교 결과가 아닙니다.");
      }
    }
    if (status === "rejected" && !String(ack.errorCode ?? "").trim()) {
      throw new DeviceSyncValidationError(
        DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
        "거부 ACK에는 errorCode가 필요합니다.",
      );
    }
    seen.add(ack.operationId);
  }
  if (seen.size !== operationById.size) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
      "제출한 모든 operation의 push ACK가 필요합니다.",
    );
  }
  return pushResult.acknowledgements;
}

async function markOutboxSyncedForOperation(db, operation, ack, { now = new Date() } = {}) {
  if (!operation?.sourceOutboxId) return null;
  const transaction = db.transaction(STORE_NAMES.syncOutbox, "readwrite");
  const store = transaction.objectStore(STORE_NAMES.syncOutbox);
  const current = await requestToPromise(store.get(String(operation.sourceOutboxId)));
  if (!current || current.operationId !== operation.operationId || current.payloadHash !== operation.payloadHash) {
    await transactionDone(transaction);
    return current ?? null;
  }
  const updated = {
    ...current,
    status: "synced",
    acknowledgedAt: isoTime(now),
    ackStatus: ack.status,
    serverSeq: ack.serverSeq,
    recordRevision: ack.recordRevision,
    updatedAt: isoTime(now),
  };
  store.put(updated);
  await transactionDone(transaction);
  return updated;
}

async function markOutboxRejectedForOperation(db, operation, {
  errorCode,
  message = "",
  now = new Date(),
} = {}) {
  if (!operation?.sourceOutboxId) return null;
  const transaction = db.transaction(STORE_NAMES.syncOutbox, "readwrite");
  const store = transaction.objectStore(STORE_NAMES.syncOutbox);
  const current = await requestToPromise(store.get(String(operation.sourceOutboxId)));
  if (!current || current.operationId !== operation.operationId || current.payloadHash !== operation.payloadHash) {
    await transactionDone(transaction);
    return current ?? null;
  }
  const updated = {
    ...current,
    status: "rejected",
    automaticTransmissionAllowed: false,
    transmissionBlockedReason: errorCode ?? "REQUEST_TOO_LARGE",
    lastErrorCode: errorCode ?? "REQUEST_TOO_LARGE",
    lastErrorMessage: message,
    updatedAt: isoTime(now),
  };
  store.put(updated);
  await transactionDone(transaction);
  return updated;
}

async function rejectOversizedPushOperations(db, oversized = [], { now = new Date() } = {}) {
  const rejected = [];
  for (const item of oversized) {
    const operation = item.operation;
    const message = `동기화 요청이 1 MiB 한도를 넘습니다. operation 단독 ${item.requestBytes} bytes, 안전 한도 ${item.byteBudget} bytes.`;
    const record = await markSyncOperationRejected(db, {
      operationId: operation.operationId,
      errorCode: "REQUEST_TOO_LARGE",
      message,
    }, { now });
    await markOutboxRejectedForOperation(db, operation, {
      errorCode: "REQUEST_TOO_LARGE",
      message,
      now,
    });
    rejected.push(record);
  }
  return rejected;
}

async function cleanupEvidenceMap(response, state, actor) {
  const values = response.customerDataRequests ?? [];
  if (!Array.isArray(values)) throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "고객정보 정리 근거 목록이 올바르지 않습니다.");
  const byId = new Map();
  for (const value of values) {
    const checked = await validateCustomerDataRequestSyncBundle(value, { realmId: state.realmId, storeId: actor?.storeId });
    if (byId.has(checked.request.requestId)) throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "고객정보 정리 근거가 중복되었습니다.");
    byId.set(checked.request.requestId, checked);
  }
  return byId;
}

async function applyCleanupEvidence(db, item, evidence, { state, actor, deviceId, now, customerId, assertCurrentSession }) {
  if (!item.customerDataRequestIds && !item.redactedByCustomerDataRequest) return;
  for (const id of customerDataRequestIds(item)) {
    const bundle = evidence.get(id);
    if (!bundle || bundle.customerId !== customerId || bundle.storeId !== actor?.storeId) {
      throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "현재 고객의 정리 근거가 누락되었거나 범위가 다릅니다.");
    }
    await assertCurrentSyncProfile(db, state, deviceId);
    const result = await applyCustomerDataRequestLocalReceipt(db, bundle, {
      actor, deviceId, realmId: state.realmId, expectedSyncProfile: state, now, source: "authenticated-sync", assertCurrent: assertCurrentSession,
    });
    if (result.requiresRecheck || result.indexedDbState !== "applied") {
      throw new DeviceSyncValidationError("CUSTOMER_DATA_REQUEST_LOCAL_REVIEW_REQUIRED", "정리 요청 후 달라진 앱 기록이 있어 확인이 필요합니다. 현재 기록은 보존했습니다.");
    }
  }
}

async function applyPushAcknowledgements(db, operations, acknowledgements = [], { now = new Date(), actor = null, response = {}, assertCurrentSession } = {}) {
  const state = await loadDeviceSyncState(db);
  const evidence = await cleanupEvidenceMap(response, state, actor);
  const byId = new Map(operations.map((operation) => [operation.operationId, operation]));
  const applied = [];
  const conflicted = [];
  const rejected = [];
  for (const ack of acknowledgements) {
    const operation = byId.get(ack?.operationId);
    if (!operation) continue;
    await applyCleanupEvidence(db, ack, evidence, { state, actor, deviceId: state.deviceId, now, customerId: operation.recordId, assertCurrentSession });
    if (ack.status === CUSTOMER_DATA_REQUEST_REDACTED_ACK) continue;
    if (ack.status === "applied" || ack.status === "duplicate") {
      const updated = await markSyncOperationAcknowledged(db, ack, { now });
      if (updated.resolvedAt) continue;
      await markOutboxSyncedForOperation(db, operation, ack, { now });
      await acknowledgeCustomerWorkspaceOperation(db, operation, ack, { now });
      applied.push(updated);
    } else if (ack.status === "conflict") {
      conflicted.push(await markSyncOperationConflict(db, {
        operationId: ack.operationId,
        conflictId: ack.conflictId,
        type: ack.conflictType ?? "same_base_revision",
        currentRecordRevision: ack.currentRecordRevision,
        currentServerSeq: ack.currentServerSeq,
        currentPayload: ack.currentPayload ?? null,
        currentPayloadHash: ack.currentPayloadHash ?? null,
        currentOperationId: ack.currentOperationId ?? null,
        detectedAtHub: ack.detectedAtHub ?? null,
      }, { now }));
    } else if (ack.status === "rejected") {
      rejected.push(await markSyncOperationRejected(db, {
        operationId: ack.operationId,
        errorCode: ack.errorCode ?? "SYNC_REJECTED",
        message: ack.message ?? "",
        reviewBoundary: validateAuthorityReviewBoundary(ack.reviewBoundary, state, operation),
      }, { now }));
    }
  }
  const supersededReviews = new Set(await reconcileRedundantCustomerWorkspaceReviews(db, applied, {
    expectedSyncProfile: state, now,
  }));
  return { applied, conflicted, rejected: rejected.filter(o => !supersededReviews.has(o.operationId)) };
}

async function consumeDurableQueueResults(db, state, deviceId, queue, { now = new Date(), actor = null, assertCurrentSession } = {}) {
  const journal = await queue.results();
  if (!journal || !Array.isArray(journal.results)) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
      "기기 결과 journal 형식이 올바르지 않습니다.",
    );
  }
  const knownOperations = await getAll(db, STORE_NAMES.syncOperations);
  const byId = new Map(knownOperations.map((operation) => [operation.operationId, operation]));
  const completedReceiptIds = [];
  let acknowledgedReceiptIds = [];
  const totals = { applied: [], conflicted: [], rejected: [] };
  let firstError = null;
  let receiptAckError = null;

  for (const receipt of journal.results) {
    try {
      if (state.recoveryRegistrationId && (receipt.authority?.authorityInstanceId !== state.authorityInstanceId
        || receipt.authority?.recoveryRegistrationId !== state.recoveryRegistrationId)) {
        throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "이전 PC의 저장 확인은 현재 PC의 저장 완료로 사용할 수 없습니다.");
      }
      const operations = receipt.operationIds.map((operationId) => byId.get(operationId));
      if (operations.some((operation) => !operation)
        || operations.some((operation) => operation.realmId !== state.realmId
          || String(operation.deviceId) !== String(deviceId)
          || receipt.scope?.realmId !== operation.realmId
          || String(receipt.scope?.deviceId) !== String(operation.deviceId)
          || String(receipt.scope?.storeId) !== String(operation.payload?.storeId ?? operation.storeId))) {
        throw new DeviceSyncValidationError(
          DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
          "기기 결과 receipt가 현재 Realm의 저장된 operation과 일치하지 않습니다.",
          { receiptId: receipt.receiptId },
        );
      }
      const acknowledgements = validatePushAcknowledgements(state, operations, receipt.response);
      const applied = await applyPushAcknowledgements(db, operations, acknowledgements, { now, actor, response: receipt.response, assertCurrentSession });
      totals.applied.push(...applied.applied);
      totals.conflicted.push(...applied.conflicted);
      totals.rejected.push(...applied.rejected);
      completedReceiptIds.push(receipt.receiptId);
    } catch (error) {
      firstError ??= error;
    }
  }

  if (completedReceiptIds.length > 0) {
    try {
      const result = await queue.acknowledge({ receiptIds: completedReceiptIds });
      if (!Array.isArray(result?.acknowledgedReceiptIds) || !Array.isArray(result?.missingReceiptIds)) {
        throw new DeviceSyncValidationError(
          DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
          "기기 receipt 확인 결과의 계약 형식이 올바르지 않습니다.",
        );
      }
      const acknowledged = new Set(result.acknowledgedReceiptIds.map(String));
      acknowledgedReceiptIds = completedReceiptIds.filter((receiptId) => acknowledged.has(String(receiptId)));
      if (result.missingReceiptIds.length > 0
        || acknowledgedReceiptIds.length !== completedReceiptIds.length) {
        throw new DeviceSyncValidationError(
          DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
          "IndexedDB 반영을 끝낸 기기 receipt 확인 결과가 일치하지 않습니다.",
        );
      }
    } catch (error) {
      // The native journal remains authoritative until acknowledge succeeds.
      // Local ACK projection is idempotent, so replaying this receipt is safe.
      acknowledgedReceiptIds = [];
      receiptAckError = error;
    }
  }
  return {
    ...totals,
    resultCount: journal.results.length,
    completedReceiptIds,
    acknowledgedReceiptIds,
    error: firstError,
    receiptAckError,
  };
}

function validateDurableQueueEnqueue(operations, result) {
  const requested = new Set(operations.map((operation) => operation.operationId));
  const accepted = [...result.acceptedOperationIds, ...result.duplicateOperationIds];
  if (new Set(accepted).size !== accepted.length
    || accepted.length !== requested.size
    || accepted.some((operationId) => !requested.has(operationId))
    || operations.some((operation) => result.queueStatus?.scope?.realmId !== operation.realmId
      || String(result.queueStatus?.scope?.deviceId) !== String(operation.deviceId)
      || String(result.queueStatus?.scope?.storeId) !== String(operation.payload?.storeId))) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
      "기기 durable replica 접수 결과가 요청한 operation과 일치하지 않습니다.",
    );
  }
  return result;
}

function normalizePulledProgram(change) {
  const payload = {
    ...(change.payload ?? {}),
    id: change.recordId,
    synthetic: true,
    storeId: change.payload?.storeId ?? DEFAULT_STORE_ID,
  };
  if (change.tombstone) {
    payload.deletedAt = payload.deletedAt ?? change.committedAtHub ?? isoTime();
  } else {
    payload.deletedAt = payload.deletedAt ?? null;
  }
  return {
    ...payload,
    hubRecordRevision: change.recordRevision,
    syncedRecordRevision: change.recordRevision,
    syncedServerSeq: change.serverSeq,
    lastSyncedAt: change.committedAtHub ?? isoTime(),
  };
}

async function applyPulledChange(db, change, {
  now = new Date(),
  expectedSyncProfile = null,
  actor = null,
  deviceId = null,
} = {}) {
  if (change?.storeName === STORE_NAMES.customerWorkspaces) {
    return applyPulledCustomerWorkspaceChange(db, change, {
      now,
      expectedSyncProfile,
      actor,
      deviceId,
    });
  }
  if (
    change?.storeName !== STORE_NAMES.programs
    || change.payload?.synthetic !== true
    || !Number.isSafeInteger(Number(change.serverSeq))
  ) {
    return { applied: false, skipped: true };
  }
  const transaction = db.transaction([
    STORE_NAMES.programs, STORE_NAMES.syncOutbox, STORE_NAMES.syncOperations, STORE_NAMES.syncConflicts,
    STORE_NAMES.syncState,
  ], "readwrite");
  if (expectedSyncProfile) {
    const currentSyncState = await requestToPromise(
      transaction.objectStore(STORE_NAMES.syncState).get(expectedSyncProfile.id),
    );
    if (!sameSyncProfile(currentSyncState, expectedSyncProfile, expectedSyncProfile.deviceId)) {
      await transactionDone(transaction);
      throw new DeviceSyncValidationError("AUTH_SUPERSEDED", "동기화 중 등록 기기 프로필이 변경되었습니다.");
    }
  }
  const store = transaction.objectStore(STORE_NAMES.programs);
  const current = await requestToPromise(store.get(String(change.recordId)));
  const currentServerSeq = Number(current?.syncedServerSeq) || 0;
  if (currentServerSeq >= Number(change.serverSeq)) {
    await transactionDone(transaction);
    return { applied: false, skipped: true };
  }
  const incoming = normalizePulledProgram(change);
  const [outbox, operations] = await Promise.all([
    requestToPromise(transaction.objectStore(STORE_NAMES.syncOutbox).getAll()),
    requestToPromise(transaction.objectStore(STORE_NAMES.syncOperations).getAll()),
  ]);
  const isThisProgram = (row) => row.storeName === STORE_NAMES.programs && String(row.recordId) === String(change.recordId);
  const ownUnchangedEcho = operations.some((row) => isThisProgram(row)
    && row.operationId === change.operationId && row.payloadHash === change.payloadHash
    && !row.resolvedAt && canonicalizeJson(current) === canonicalizeJson(row.payload));
  const localPending = outbox.some((row) => isThisProgram(row)
    && ["pending", "staged", "blocked_auth", "blocked_safety", "rejected"].includes(row.status))
    || operations.some((row) => isThisProgram(row)
      && ["pending", "failed", "conflict", "rejected"].includes(row.status) && !row.resolvedAt);
  if (current && (current.authorityRecoveryPending || (localPending && !ownUnchangedEcho))) {
    const conflicts = transaction.objectStore(STORE_NAMES.syncConflicts);
    const existing = (await requestToPromise(conflicts.getAll())).find((entry) =>
      entry.status === "open" && isThisProgram(entry) && entry.realmId === change.realmId
      && entry.currentServerSeq === change.serverSeq && entry.currentRecordRevision === change.recordRevision);
    if (existing) {
      // Push conflict ACKs may intentionally omit the remote payload. Fill the
      // same head's comparison snapshot from this authenticated pull before
      // deduplicating, otherwise the manager would have no PC side to review.
      if (existing.source !== "pull") {
        conflicts.put({ ...existing, currentPayload: incoming, updatedAtLocal: isoTime(now) });
      }
      await transactionDone(transaction);
      return { applied: false, skipped: true };
    }
    const id = `pull-conflict:programs:${change.recordId}:${change.serverSeq}`;
    if (!await requestToPromise(conflicts.get(id))) {
      conflicts.put({
        id, source: "pull", type: "remote_changed_while_local_pending", status: "open",
        realmId: change.realmId, storeName: STORE_NAMES.programs, recordId: change.recordId,
        operationId: change.operationId, payloadHash: change.payloadHash,
        currentPayload: current, proposedPayload: incoming,
        currentRecordRevision: change.recordRevision, currentServerSeq: change.serverSeq,
        createdAt: isoTime(now), updatedAt: isoTime(now),
      });
    }
    await transactionDone(transaction);
    return { applied: false, conflicted: true };
  }
  const merged = {
    ...(current ?? {}),
    ...incoming,
    authorityRecoveryPending: false,
    updatedAt: incoming.updatedAt ?? change.committedAtHub ?? isoTime(now),
    revision: Math.max(Number(current?.revision) || 0, Number(incoming.revision) || 0, Number(change.recordRevision) || 1),
    deviceId: current?.deviceId ?? change.deviceId ?? null,
  };
  store.put(merged);
  await transactionDone(transaction);
  return { applied: true, skipped: false, record: merged };
}

const MAX_PENDING_SYNC_REQUESTS = 8;
const SYNC_REQUEST_ID_PATTERN = /^[A-Za-z0-9._~-]{1,160}$/;
const SYNC_REQUEST_PHASES = new Set(["offered", "received", "zero_acknowledged"]);

function normalizeSyncRequestOffer(value) {
  const requestId = String(value?.requestId ?? "");
  const requestedAt = String(value?.requestedAt ?? "").trim();
  if (!SYNC_REQUEST_ID_PATTERN.test(requestId) || !requestedAt || Number.isNaN(Date.parse(requestedAt))) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
      "PC 동기화 요청 응답이 올바르지 않습니다.",
    );
  }
  return { requestId, requestedAt };
}

function sameSyncProfile(left, right, deviceId) {
  return left?.hubConfigured === true
    && left.realmId === right?.realmId
    && String(left.deviceId) === String(deviceId)
    && left.transport === right?.transport
    && (left.authorityInstanceId ?? null) === (right?.authorityInstanceId ?? null)
    && (left.recoveryRegistrationId ?? null) === (right?.recoveryRegistrationId ?? null)
    && (left.profileChangedAt ?? null) === (right?.profileChangedAt ?? null);
}

async function assertCurrentSyncProfile(db, expectedState, deviceId) {
  const current = await loadDeviceSyncState(db);
  if (!sameSyncProfile(current, expectedState, deviceId)) {
    throw new DeviceSyncValidationError(
      "AUTH_SUPERSEDED",
      "동기화 중 등록 기기 프로필이 변경되었습니다.",
    );
  }
  return current;
}

async function updateSyncStateForProfile(db, expectedState, deviceId, patch, { now = new Date() } = {}) {
  const transaction = db.transaction(STORE_NAMES.syncState, "readwrite");
  const store = transaction.objectStore(STORE_NAMES.syncState);
  const current = await requestToPromise(store.get(expectedState.id));
  if (!sameSyncProfile(current, expectedState, deviceId)) {
    await transactionDone(transaction);
    throw new DeviceSyncValidationError("AUTH_SUPERSEDED", "동기화 중 등록 기기 프로필이 변경되었습니다.");
  }
  const lastCompletedCycleAt = Object.prototype.hasOwnProperty.call(patch, "lastCompletedCycleAt")
    ? patch.lastCompletedCycleAt ?? null
    : current.lastCompletedCycleAt;
  const updated = {
    ...current,
    ...patch,
    id: expectedState.id,
    lastCompletedCycleAt,
    lastSuccessfulSyncAt: lastCompletedCycleAt,
    updatedAt: isoTime(now),
  };
  store.put(updated);
  await transactionDone(transaction);
  return updated;
}

function scopedPendingSyncRequests(state, deviceId) {
  if (!Array.isArray(state?.pendingSyncRequests)) return [];
  return state.pendingSyncRequests.map((entry) => {
    const offer = normalizeSyncRequestOffer(entry);
    const phase = String(entry?.phase ?? "offered");
    if (
      entry?.realmId !== state.realmId
      || String(entry?.deviceId) !== String(deviceId)
      || !SYNC_REQUEST_PHASES.has(phase)
    ) {
      throw new DeviceSyncValidationError(
        DEVICE_SYNC_ERROR_CODES.INVALID_REALM,
        "저장된 PC 동기화 요청의 기기 범위가 현재 등록과 일치하지 않습니다.",
      );
    }
    return { ...entry, ...offer, phase };
  });
}

async function storeSyncRequestOffers(db, state, deviceId, offers, { now = new Date() } = {}) {
  if (!offers.length) return scopedPendingSyncRequests(state, deviceId);
  const currentState = await assertCurrentSyncProfile(db, state, deviceId);
  const pending = scopedPendingSyncRequests(currentState, deviceId);
  const byId = new Map(pending.map((entry) => [entry.requestId, entry]));
  for (const rawOffer of offers) {
    const offer = normalizeSyncRequestOffer(rawOffer);
    if (!byId.has(offer.requestId)) {
      if (byId.size >= MAX_PENDING_SYNC_REQUESTS) {
        throw new DeviceSyncValidationError(
          DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
          "보존 중인 PC 동기화 요청 한도를 넘었습니다.",
        );
      }
      byId.set(offer.requestId, {
        ...offer,
        realmId: currentState.realmId,
        deviceId: String(deviceId),
        phase: "offered",
        observedAt: isoTime(now),
        appliedThroughServerSeq: Number(currentState.lastPulledServerSeq) || 0,
      });
    }
  }
  const updated = [...byId.values()].sort((left, right) => (
    String(left.observedAt).localeCompare(String(right.observedAt))
    || left.requestId.localeCompare(right.requestId)
  ));
  await updateSyncStateForProfile(db, state, deviceId, { pendingSyncRequests: updated }, { now });
  return updated;
}

async function updateStoredSyncRequest(db, deviceId, requestId, patch, { now = new Date(), expectedState = null } = {}) {
  const state = expectedState
    ? await assertCurrentSyncProfile(db, expectedState, deviceId)
    : await loadDeviceSyncState(db);
  const pending = scopedPendingSyncRequests(state, deviceId);
  const index = pending.findIndex((entry) => entry.requestId === requestId);
  if (index < 0) return null;
  pending[index] = { ...pending[index], ...patch };
  await updateSyncStateForProfile(db, expectedState ?? state, deviceId, { pendingSyncRequests: pending }, { now });
  return pending[index];
}

async function removeStoredSyncRequest(db, deviceId, requestId, { now = new Date(), expectedState = null } = {}) {
  const state = expectedState
    ? await assertCurrentSyncProfile(db, expectedState, deviceId)
    : await loadDeviceSyncState(db);
  const pending = scopedPendingSyncRequests(state, deviceId);
  await updateSyncStateForProfile(db, expectedState ?? state, deviceId, {
    pendingSyncRequests: pending.filter((entry) => entry.requestId !== requestId),
  }, { now });
}

function validateSyncRequestAcknowledgement(value, { requestId, deviceId }) {
  const validCount = (field) => Number.isSafeInteger(value?.[field]) && value[field] >= 0;
  if (
    !value
    || value.requestId !== requestId
    || String(value.deviceId) !== String(deviceId)
    || !["received", "needs_attention", "pc_acknowledged"].includes(value.state)
    || typeof value.completionAccepted !== "boolean"
    || !validCount("acknowledgedCount")
    || !validCount("rejectedCount")
    || !validCount("receivedCount")
    || !validCount("pendingCount")
    || !validCount("failedCount")
    || (value.completionAccepted !== (value.state === "pc_acknowledged"))
  ) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
      "PC 동기화 요청 확인 응답이 올바르지 않습니다.",
    );
  }
  return value;
}

function buildSyncRequestProgress(request, phase, {
  summary,
  receivedCount = 0,
  appliedThroughServerSeq = 0,
  applyStatus = "failed",
} = {}) {
  return {
    requestId: request.requestId,
    phase,
    pendingCount: Math.max(0, Number(summary?.pendingCount) || 0),
    failedCount: Math.max(0, Number(summary?.failedCount) || 0),
    receivedCount: Math.max(0, Number(receivedCount) || 0),
    appliedThroughServerSeq: Math.max(0, Number(appliedThroughServerSeq) || 0),
    applyStatus: applyStatus === "success" ? "success" : "failed",
  };
}

function mergePullResults(left, right) {
  if (!right) return left;
  return {
    pulledCount: left.pulledCount + right.pulledCount,
    appliedCount: left.appliedCount + right.appliedCount,
    conflictCount: left.conflictCount + right.conflictCount,
    lastPulledServerSeq: Math.max(left.lastPulledServerSeq, right.lastPulledServerSeq),
    highWatermarkServerSeq: Math.max(
      Number(left.highWatermarkServerSeq) || 0,
      Number(right.highWatermarkServerSeq) || 0,
    ),
    syncRequests: [...left.syncRequests, ...right.syncRequests]
      .filter((entry, index, all) => all.findIndex(({ requestId }) => requestId === entry.requestId) === index),
    syncRequestAcknowledgement: right.syncRequestAcknowledgement ?? left.syncRequestAcknowledgement ?? null,
  };
}

function validatePullPage(page, state, { afterServerSeq, highWatermarkServerSeq }) {
  const highWatermark = page?.highWatermarkServerSeq;
  const next = page?.nextAfterServerSeq;
  const changes = page?.changes;
  const validInteger = (value) => Number.isSafeInteger(value) && value >= 0;
  if (
    page?.contractVersion !== DEVICE_SYNC_CONTRACT_VERSION
    || page?.realmId !== state.realmId
    || !Array.isArray(changes)
    || typeof page.hasMore !== "boolean"
    || !validInteger(highWatermark)
    || !validInteger(next)
    || highWatermark < afterServerSeq
    || next < afterServerSeq
    || next > highWatermark
    || (highWatermarkServerSeq !== null && highWatermark !== highWatermarkServerSeq)
  ) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
      "pull 응답의 Realm 또는 cursor 계약이 올바르지 않습니다.",
    );
  }
  let prior = afterServerSeq;
  for (const change of changes) {
    if (
      change?.realmId !== state.realmId
      || !Number.isSafeInteger(change.serverSeq)
      || change.serverSeq <= prior
      || change.serverSeq > highWatermark
    ) {
      throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "pull 변경 순서가 올바르지 않습니다.");
    }
    prior = change.serverSeq;
  }
  if (
    next !== (changes.at(-1)?.serverSeq ?? afterServerSeq)
    || (page.hasMore && (changes.length === 0 || next >= highWatermark))
  ) {
    throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "pull cursor가 변경 목록과 일치하지 않습니다.");
  }
  return page;
}

async function pullAndApply(db, state, transport = null, {
  now = new Date(),
  limit = DEFAULT_PULL_LIMIT,
  allowStoreNetworkSwitch = false,
  syncRequestProgress = null,
  actor = null,
  assertCurrentSession,
} = {}) {
  let afterServerSeq = Number(state.lastPulledServerSeq) || 0;
  let highWatermarkServerSeq = null;
  let appliedCount = 0;
  let conflictCount = 0;
  let pulledCount = 0;
  const syncRequests = [];
  let syncRequestAcknowledgement = null;
  let progressPending = syncRequestProgress;
  let hubResponseReceived = false;
  let customerDeviceResultBinding = null, customerDeviceNativeReportsPending = false;
  let hasMore = true;
  const useContext = { realmId: state.realmId, deviceId: state.deviceId, storeId: actor.storeId,
    expectedSyncProfile: state, assertCurrent: assertCurrentSession };
  const applyUseResponse = async page => {
    if (page.customerUseControls === undefined) return;
    if (Array.isArray(page.customerUseControls) && page.customerUseControls.length === 0 && Array.isArray(page.customerUseWorkspaces) && page.customerUseWorkspaces.length === 0) return;
    await assertCurrentSyncProfile(db, state, state.deviceId); assertCurrentSession?.();
    await applyCustomerUseControls(db, page.customerUseControls, useContext);
    if (!Array.isArray(page.customerUseWorkspaces)) throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "활용 상태의 PC 확인본이 없습니다.");
    for (const change of page.customerUseWorkspaces) {
      if (change.realmId !== state.realmId || change.storeName !== STORE_NAMES.customerWorkspaces || change.customerUseProjection?.storeId !== actor.storeId
        || change.payload !== null) throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "활용 상태의 PC 확인 범위가 다릅니다.");
      await applyPulledChange(db, change, { now, expectedSyncProfile: state, actor, deviceId: state.deviceId });
    }
  };
  const reportCommittedResults = async () => {
    if (!customerDeviceResultBinding || !transport?.pull) return;
    await assertCurrentSyncProfile(db, state, state.deviceId); assertCurrentSession?.();
    const reportContext = { realmId: state.realmId, deviceId: state.deviceId, storeId: actor.storeId,
      expectedSyncProfile: state, assertCurrent: assertCurrentSession };
    const reports = await collectCustomerDeviceResults(db, reportContext, { bindingHash: customerDeviceResultBinding });
    const useAcks = await pendingCustomerUseAcks(db, useContext, customerDeviceResultBinding);
    if (!reports.length && !customerDeviceNativeReportsPending && !useAcks.length) return;
    // A fixed, already seen watermark cannot skip an unconsumed customer change.
    const confirmed = await pullFromHub(state, { afterServerSeq, highWatermarkServerSeq: afterServerSeq, limit: 1,
      allowStoreNetworkSwitch, customerDeviceResults: reports, customerUseControlAcks: useAcks }, transport);
    validatePullPage(confirmed, state, { afterServerSeq, highWatermarkServerSeq: afterServerSeq });
    if (confirmed.changes?.length || confirmed.hasMore) throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "기기 결과 확인 회차가 바뀌었습니다.");
    await assertCurrentSyncProfile(db, state, state.deviceId); assertCurrentSession?.();
    await acknowledgeCustomerDeviceResults(db, reports, confirmed.customerDeviceResultAcknowledgements ?? [], reportContext);
    await acknowledgeCustomerUseControls(db, useAcks, confirmed.customerUseControlAcknowledgements ?? [], useContext);
    await applyUseResponse(confirmed);
  };
  try {
    while (hasMore) {
      const page = await pullFromHub(state, {
      afterServerSeq,
      limit,
      highWatermarkServerSeq,
      allowStoreNetworkSwitch,
      ...(progressPending ? { syncRequestProgress: progressPending } : {}),
      }, transport);
      hubResponseReceived = true;
      validatePullPage(page, state, { afterServerSeq, highWatermarkServerSeq });
      customerDeviceResultBinding = page.customerDeviceResultBinding ?? customerDeviceResultBinding;
      customerDeviceNativeReportsPending = page.customerDeviceNativeReportsPending === true;
      await applyUseResponse(page);
      const cleanupEvidence = await cleanupEvidenceMap(page, state, actor);
      if (highWatermarkServerSeq === null) {
      highWatermarkServerSeq = Number(page.highWatermarkServerSeq) || afterServerSeq;
      }
      if (page.syncRequests != null && !Array.isArray(page.syncRequests)) {
      throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "PC 동기화 요청 목록이 올바르지 않습니다.");
      }
      for (const rawOffer of page.syncRequests ?? []) {
      const offer = normalizeSyncRequestOffer(rawOffer);
      if (!syncRequests.some(({ requestId }) => requestId === offer.requestId)) syncRequests.push(offer);
      }
      if (page.syncRequestAcknowledgement != null) {
      if (!progressPending) {
        throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "요청하지 않은 PC 동기화 확인 응답입니다.");
      }
      syncRequestAcknowledgement = validateSyncRequestAcknowledgement(page.syncRequestAcknowledgement, {
        requestId: progressPending.requestId,
        deviceId: state.deviceId,
      });
      }
      if (progressPending && !syncRequestAcknowledgement) {
      throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "PC 동기화 요청 확인 응답이 누락되었습니다.");
      }
      progressPending = null;
      // These are the same body-free PC manifests, re-offered for a known
      // device whose result is missing even when its data cursor is current.
      if (page.customerDeviceResultRequests != null && !Array.isArray(page.customerDeviceResultRequests)) {
        throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "기기별 처리 요청 목록이 올바르지 않습니다.");
      }
      for (const offered of page.customerDeviceResultRequests ?? []) {
        const bundle = await validateCustomerDataRequestSyncBundle(offered, { realmId: state.realmId, storeId: actor.storeId });
        await assertCurrentSyncProfile(db, state, state.deviceId);
        await applyCustomerDataRequestLocalReceipt(db, bundle, { actor, deviceId: state.deviceId, realmId: state.realmId,
          expectedSyncProfile: state, now, source: "authenticated-sync", assertCurrent: assertCurrentSession });
      }
      for (const change of page.changes ?? []) {
        await assertCurrentSyncProfile(db, state, state.deviceId);
        if (change.customerUseProjectionDeferred) {
          if (change.payload !== null || !page.customerUseControls?.some(control => control.customerId === change.recordId))
            throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "활용 중단 확인 근거가 없습니다.");
          pulledCount += 1; continue;
        }
        if (change.redactedByCustomerDataRequest && (change.storeName !== STORE_NAMES.customerWorkspaces
          || change.storeId !== actor?.storeId || !change.operationId || !change.payloadHash)) {
          throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "정리된 고객자료의 동기화 범위가 다릅니다.");
        }
        await applyCleanupEvidence(db, change, cleanupEvidence, { state, actor, deviceId: state.deviceId, now, customerId: change.recordId, assertCurrentSession });
        pulledCount += 1;
        if (change.redactedByCustomerDataRequest) continue;
        const result = await applyPulledChange(db, change, {
          now,
          expectedSyncProfile: state,
          actor,
          deviceId: state.deviceId,
        });
      if (result.applied) appliedCount += 1;
      if (result.conflicted) conflictCount += 1;
      }
      afterServerSeq = Number(page.nextAfterServerSeq) || afterServerSeq;
      hasMore = Boolean(page.hasMore);
      if (!hasMore || afterServerSeq >= highWatermarkServerSeq) hasMore = false;
    }
    await reportCommittedResults();
    await updateSyncStateForProfile(db, state, state.deviceId, {
      lastPulledServerSeq: Math.max(Number(state.lastPulledServerSeq) || 0, afterServerSeq),
    lastPullAt: isoTime(now),
    hubState: "online",
    }, { now });
    return {
    pulledCount,
    appliedCount,
    conflictCount,
    lastPulledServerSeq: afterServerSeq,
    highWatermarkServerSeq: highWatermarkServerSeq ?? afterServerSeq,
    syncRequests,
    syncRequestAcknowledgement,
    };
  } catch (error) {
    // A committed partial cleanup is still evidence. Failure to deliver its
    // report leaves the durable local report unacknowledged for the next sync.
    if (error?.code === "CUSTOMER_DATA_REQUEST_LOCAL_REVIEW_REQUIRED") {
      try { await reportCommittedResults(); } catch { /* Preserve the original sync failure; no result ACK is invented. */ }
    }
    if (hubResponseReceived && error && typeof error === "object") {
      Object.defineProperty(error, "hubResponseReceived", { value: true, enumerable: false });
    }
    throw error;
  }
}

export async function configureSyntheticLocalHub(db, input = {}, {
  actor,
  now = new Date(),
} = {}) {
  assertPrototypePinActor(actor);
  return configureSyntheticLocalHubState(db, {
    realmId: input.realmId ?? LOCAL_DEMO_REALM,
    deviceId: input.deviceId,
    endpoint: input.endpoint ?? LOCAL_DEMO_ENDPOINT,
    hubState: input.hubState ?? "offline",
    lastCompletedCycleAt: input.lastCompletedCycleAt ?? input.lastSuccessfulSyncAt ?? null,
  }, { now });
}

export async function configurePairedSyntheticHub(db, input = {}, {
  now = new Date(),
} = {}) {
  return configurePairedSyntheticHubState(db, {
    realmId: input.realmId,
    deviceId: input.deviceId,
    authorityInstanceId: input.authorityInstanceId,
    recoveryRegistrationId: input.recoveryRegistrationId,
    hubState: input.hubState ?? "offline",
    lastCompletedCycleAt: input.lastCompletedCycleAt ?? input.lastSuccessfulSyncAt ?? null,
  }, { now });
}

export async function configureCloudSyntheticHub(db, input = {}, {
  now = new Date(),
} = {}) {
  return configureCloudSyntheticHubState(db, {
    realmId: input.realmId,
    deviceId: input.deviceId,
    hubState: input.hubState ?? "offline",
    lastCompletedCycleAt: input.lastCompletedCycleAt ?? input.lastSuccessfulSyncAt ?? null,
  }, { now });
}

export async function loadDeviceOperationsCenter(db, {
  deviceId = null,
  now = new Date(),
  localStorageState = "ready",
} = {}) {
  const [syncState, summary, operations, conflicts, useControls] = await Promise.all([
    loadDeviceSyncState(db),
    loadDeviceSyncSummary(db, { localStorageState, capturedAt: isoTime(now) }),
    listSyncOperations(db, { limit: 100 }),
    listSyncConflicts(db, { limit: 100 }),
    readCustomerUseControls(db),
  ]);
  return {
    currentDeviceId: deviceId,
    syncState,
    summary,
    operations: customerUseSafeStatusRows(operations, useControls),
    conflicts: customerUseSafeStatusRows(conflicts, useControls),
  };
}

async function retryDeviceSyncCycle(db, input = {}, {
  actor,
  deviceId,
  now = new Date(),
  transport = null,
  syncControl = null,
  assertCurrentSession,
} = {}) {
  assertSyntheticSyncActor(actor);
  const customerId = input.scope === "customer" ? String(input.customerId ?? "").trim() : null;
  if (input.scope === "customer" && !customerId) {
    throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "먼저 연동할 고객이 지정되지 않았습니다.");
  }
  const onlyCustomerIds = customerId ? [customerId] : null;
  let state = await loadDeviceSyncState(db);
  if (state.hubConfigured !== true) {
    return {
      configured: false,
      stagedCount: 0,
      pushedCount: 0,
      acknowledgedCount: 0,
      conflictCount: 0,
      rejectedCount: 0,
      pulledCount: 0,
      appliedPullCount: 0,
      summary: await loadDeviceSyncSummary(db, { capturedAt: isoTime(now) }),
    };
  }
  state = assertSafeSyntheticHubState(state);
  await recoverNativeSerializationRejections(db, {
    realmId: state.realmId, deviceId, transport: state.transport, now,
  });
  await updateDeviceSyncState(db, {
    lastAttemptAt: isoTime(now),
  }, { now });
  state = await loadDeviceSyncState(db);
  const customerWorkspaceSyncEnabled = state.transport !== CLOUD_SYNTHETIC_HTTPS_TRANSPORT;
  let staged = [];
  let stagedWorkspaces = [];
  let operations = [];
  let batch = {
    selected: [], oversized: [], requestBytes: 0, byteBudget: 0, deferredCount: 0,
  };
  let pushOperations = [];
  let prepareError = null;
  try {
    if (customerWorkspaceSyncEnabled) {
      await queueDirtyCustomerWorkspaces(db, {
        actor,
        deviceId,
        now,
        onlyCustomerIds,
        limit: input.workspaceQueueLimit ?? 50,
      });
    }
    staged = onlyCustomerIds ? [] : await stageSyntheticProgramOutbox(db, {
      actor,
      deviceId,
      state,
      now,
      limit: input.stageLimit ?? 100,
    });
    state = await loadDeviceSyncState(db);
    stagedWorkspaces = customerWorkspaceSyncEnabled
      ? await stageSyntheticCustomerWorkspaceOutbox(db, {
        actor,
        deviceId,
        state,
        now,
        onlyCustomerIds,
        limit: input.workspaceStageLimit ?? 50,
      })
      : [];
    state = await loadDeviceSyncState(db);
    operations = await listRetryableOperationsForDevice(db, {
      deviceId,
      state,
      onlyCustomerIds,
      limit: input.pushLimit ?? 100,
    });
    batch = selectBoundedPushOperations(state, deviceId, operations, {
      maxRequestBytes: input.maxPushRequestBytes ?? MAX_PUSH_REQUEST_BYTES,
      marginBytes: input.pushRequestByteMargin ?? PUSH_REQUEST_BYTE_MARGIN,
    });
    pushOperations = batch.selected;
  } catch (error) {
    prepareError = error;
    if (!transport?.queue) throw error;
  }

  if (transport?.queue) {
    const stageResults = {
      prepare: prepareError
        ? syncStageResult("failed", {
          errorCode: safeSyncStageErrorCode(prepareError, SYNC_STAGE_ERROR_FALLBACKS.prepare),
          preservedCount: 1,
        })
        : syncStageResult("success", { succeededCount: staged.length + stagedWorkspaces.length }),
      resultCollection: syncStageResult(),
      enqueue: syncStageResult(),
      retry: syncStageResult(),
      pull: syncStageResult(),
      receiptAck: syncStageResult(),
      requestProgress: syncStageResult(),
    };
    let journal = {
      applied: [], conflicted: [], rejected: [], resultCount: 0,
      completedReceiptIds: [], acknowledgedReceiptIds: [], error: null, receiptAckError: null,
    };
    let blockingErrorCode = isHardSyncBoundaryError(stageResults.prepare.errorCode)
      ? stageResults.prepare.errorCode
      : null;
    try {
      journal = await consumeDurableQueueResults(db, state, deviceId, transport.queue, { now, actor, assertCurrentSession });
      const resultCollectionErrorCode = journal.error
        ? safeSyncStageErrorCode(journal.error, SYNC_STAGE_ERROR_FALLBACKS.resultCollection)
        : null;
      stageResults.resultCollection = syncStageResult(
        resultCollectionErrorCode ? "failed" : "success",
        {
          errorCode: resultCollectionErrorCode,
          attemptedCount: journal.resultCount,
          succeededCount: journal.completedReceiptIds.length,
          preservedCount: Math.max(0, journal.resultCount - journal.completedReceiptIds.length),
        },
      );
      if (journal.completedReceiptIds.length > 0) {
        const receiptAckErrorCode = journal.receiptAckError
          ? safeSyncStageErrorCode(journal.receiptAckError, SYNC_STAGE_ERROR_FALLBACKS.receiptAck)
          : null;
        stageResults.receiptAck = syncStageResult(
          receiptAckErrorCode ? "failed" : "success",
          {
            errorCode: receiptAckErrorCode,
            attemptedCount: journal.completedReceiptIds.length,
            succeededCount: journal.acknowledgedReceiptIds.length,
            preservedCount: journal.completedReceiptIds.length - journal.acknowledgedReceiptIds.length,
          },
        );
        if (isHardSyncBoundaryError(receiptAckErrorCode)) blockingErrorCode = receiptAckErrorCode;
      }
      if (isHardSyncBoundaryError(resultCollectionErrorCode)) blockingErrorCode = resultCollectionErrorCode;
    } catch (error) {
      const errorCode = safeSyncStageErrorCode(error, SYNC_STAGE_ERROR_FALLBACKS.resultCollection);
      journal.error = error;
      stageResults.resultCollection = syncStageResult("failed", { errorCode });
      if (isHardSyncBoundaryError(errorCode)) blockingErrorCode = errorCode;
    }

    let oversizedRejected = [];
    let enqueueResult = null;
    let enqueueFailedCount = 0;
    if (!blockingErrorCode && !prepareError) {
      const remainingOperations = await listRetryableOperationsForDevice(db, {
        deviceId,
        state,
        onlyCustomerIds,
        limit: input.pushLimit ?? 100,
      });
      batch = selectBoundedPushOperations(state, deviceId, remainingOperations, {
        maxRequestBytes: input.maxPushRequestBytes ?? MAX_PUSH_REQUEST_BYTES,
        marginBytes: input.pushRequestByteMargin ?? PUSH_REQUEST_BYTE_MARGIN,
      });
      pushOperations = batch.selected;
      oversizedRejected = await rejectOversizedPushOperations(db, batch.oversized, { now });
      if (pushOperations.length > 0) {
        try {
          enqueueResult = validateDurableQueueEnqueue(pushOperations, await transport.queue.enqueue({
            operations: pushOperations.map(getImmutableSyncEnvelope),
            lastPulledServerSeq: Number(state.lastPulledServerSeq) || 0,
          }));
          stageResults.enqueue = syncStageResult("success", {
            attemptedCount: pushOperations.length,
            succeededCount: pushOperations.length,
          });
        } catch (error) {
          const errorCode = safeSyncStageErrorCode(error, SYNC_STAGE_ERROR_FALLBACKS.enqueue);
          for (const operation of pushOperations) {
            const failed = await markSyncOperationFailed(db, {
              operationId: operation.operationId,
              errorCode,
              retryable: true,
              nextAttemptAt: null,
            }, { now });
            if (failed?.status === "failed") enqueueFailedCount += 1;
          }
          stageResults.enqueue = syncStageResult("failed", {
            errorCode,
            attemptedCount: pushOperations.length,
            preservedCount: pushOperations.length,
          });
          if (isHardSyncBoundaryError(errorCode)) blockingErrorCode = errorCode;
        }
      }
    }

    const allowStoreNetworkSwitch = input.allowStoreNetworkSwitch === true
      || syncControl?.allowStoreNetworkSwitchRequested === true;
    if (syncControl) syncControl.networkPolicyCaptured = true;
    let queueRetry = null;
    if (!blockingErrorCode) {
      try {
        queueRetry = await transport.queue.retry({ allowStoreNetworkSwitch });
        if (!queueRetry?.queueStatus) {
          throw new DeviceSyncValidationError(
            DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
            "기기 durable queue 재시도 결과가 올바르지 않습니다.",
          );
        }
        stageResults.retry = syncStageResult("success", { attemptedCount: 1, succeededCount: 1 });
      } catch (error) {
        const errorCode = safeSyncStageErrorCode(error, SYNC_STAGE_ERROR_FALLBACKS.retry);
        stageResults.retry = syncStageResult("failed", { errorCode, attemptedCount: 1 });
        if (isHardSyncBoundaryError(errorCode)) blockingErrorCode = errorCode;
      }
    }

    const queueStatus = queueRetry?.queueStatus ?? enqueueResult?.queueStatus ?? null;
    const rawQueueErrorCode = queueStatus?.operations
      ?.map((operation) => String(operation.lastErrorCode ?? "").trim())
      .find(Boolean) ?? null;
    const queueAuthBoundary = currentQueueAuthBoundaryError(queueStatus);
    if (queueAuthBoundary) blockingErrorCode = queueAuthBoundary;
    if (rawQueueErrorCode && stageResults.retry.status === "success") {
      stageResults.retry = syncStageResult("failed", {
        errorCode: safeSyncStageErrorCode({ code: rawQueueErrorCode }, SYNC_STAGE_ERROR_FALLBACKS.retry),
        attemptedCount: 1,
      });
    }
    let pullResult = {
      pulledCount: 0,
      appliedCount: 0,
      conflictCount: 0,
      lastPulledServerSeq: Number(state.lastPulledServerSeq) || 0,
      highWatermarkServerSeq: Number(state.lastPulledServerSeq) || 0,
      syncRequests: [],
      syncRequestAcknowledgement: null,
    };
    let hubReachable = null;
    let hubReachabilityVerified = false;
    const requestState = await loadDeviceSyncState(db);
    const activeSyncRequest = scopedPendingSyncRequests(requestState, deviceId)[0] ?? null;
    const prePullSummary = await loadDeviceSyncSummary(db, { capturedAt: isoTime(now) });
    const queueDrainedBeforePull = pushOperations.length === 0
      && Number.isSafeInteger(queueStatus?.pendingCount)
      && queueStatus.pendingCount === 0
      && Number.isSafeInteger(queueStatus?.resultCount)
      && queueStatus.resultCount === 0
      && !rawQueueErrorCode;
    const prePullHasErrors = collectSyncStageErrors(stageResults).length > 0;
    const initialRequestProgress = activeSyncRequest
      ? buildSyncRequestProgress(
        activeSyncRequest,
        activeSyncRequest.phase === "zero_acknowledged" ? "completed" : "received",
        {
          summary: prePullSummary,
          appliedThroughServerSeq: activeSyncRequest.appliedThroughServerSeq
            ?? requestState.lastPulledServerSeq,
          applyStatus: activeSyncRequest.phase === "zero_acknowledged"
            && queueDrainedBeforePull
            && !prePullHasErrors
            && prePullSummary.pendingCount === 0
            && prePullSummary.failedCount === 0
            && prePullSummary.conflictCount === 0
            ? "success"
            : "failed",
        },
      )
      : null;
    // A user refresh must probe the current LAN even when the cached status was
    // disconnected. Native owns auth and keeps the ordinary Wi-Fi unchanged.
    const shouldPull = !blockingErrorCode && (
      input.pairedNetworkConnected === true
      || allowStoreNetworkSwitch
      || input.reason === "manual_refresh" || input.reason === "store_login"
    );
    if (shouldPull) {
      hubReachabilityVerified = true;
      try {
        pullResult = await pullAndApply(db, await loadDeviceSyncState(db), transport, {
          now,
          limit: input.pullLimit ?? DEFAULT_PULL_LIMIT,
          allowStoreNetworkSwitch,
          syncRequestProgress: initialRequestProgress,
          actor,
          assertCurrentSession,
        });
        hubReachable = true;
        stageResults.pull = syncStageResult("success", {
          attemptedCount: 1,
          succeededCount: pullResult.pulledCount,
        });
      } catch (error) {
        const errorCode = safeSyncStageErrorCode(error, SYNC_STAGE_ERROR_FALLBACKS.pull);
        hubReachable = error?.hubResponseReceived === true ? true : false;
        stageResults.pull = syncStageResult("failed", { errorCode, attemptedCount: 1 });
        if (initialRequestProgress) {
          stageResults.requestProgress = syncStageResult("failed", {
            errorCode: safeSyncStageErrorCode(error, SYNC_STAGE_ERROR_FALLBACKS.requestProgress),
            attemptedCount: 1,
            preservedCount: 1,
          });
        }
        if (isHardSyncBoundaryError(errorCode)) blockingErrorCode = errorCode;
      }
    }

    let pcSyncRequestId = null;
    if (hubReachable === true) {
      try {
        await storeSyncRequestOffers(db, requestState, deviceId, pullResult.syncRequests, { now });
        pcSyncRequestId = pullResult.syncRequests[0]?.requestId ?? null;
        if (activeSyncRequest) {
          let requestAttemptCount = 1;
          let acknowledgement = validateSyncRequestAcknowledgement(
            pullResult.syncRequestAcknowledgement,
            { requestId: activeSyncRequest.requestId, deviceId },
          );
          const alreadyAcknowledged = acknowledgement.completionAccepted
            && acknowledgement.state === "pc_acknowledged";
          if (alreadyAcknowledged) {
            await removeStoredSyncRequest(db, deviceId, activeSyncRequest.requestId, { now, expectedState: requestState });
          } else {
            await updateStoredSyncRequest(db, deviceId, activeSyncRequest.requestId, {
              phase: "received",
              receivedAt: acknowledgement.receivedAt ?? isoTime(now),
              appliedThroughServerSeq: pullResult.lastPulledServerSeq,
            }, { now, expectedState: requestState });
            const afterPullSummary = await loadDeviceSyncSummary(db, { capturedAt: isoTime(now) });
            const completionReady = collectSyncStageErrors(stageResults).length === 0
              && queueDrainedBeforePull
              && afterPullSummary.pendingCount === 0
              && afterPullSummary.failedCount === 0
              && afterPullSummary.conflictCount === 0
              && journal.conflicted.length === 0
              && journal.rejected.length === 0
              && oversizedRejected.length === 0
              && pullResult.conflictCount === 0;
            let zeroPushAcknowledged = false;
            if (completionReady) {
              const zeroPushState = await assertCurrentSyncProfile(db, requestState, deviceId);
              const zeroPush = await pushToHub(
                zeroPushState,
                deviceId,
                [],
                transport,
                { syncRequestId: activeSyncRequest.requestId },
              );
              await assertCurrentSyncProfile(db, requestState, deviceId);
              validatePushAcknowledgements(zeroPushState, [], zeroPush);
              acknowledgement = validateSyncRequestAcknowledgement(zeroPush.syncRequestAcknowledgement, {
                requestId: activeSyncRequest.requestId,
                deviceId,
              });
              if (acknowledgement.state !== "received" || acknowledgement.completionAccepted) {
                throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "PC 동기화 요청 왕복 확인이 올바르지 않습니다.");
              }
              zeroPushAcknowledged = true;
              requestAttemptCount += 1;
              await updateStoredSyncRequest(db, deviceId, activeSyncRequest.requestId, {
                phase: "zero_acknowledged",
                zeroPushAcknowledgedAt: acknowledgement.acceptedAt ?? isoTime(now),
                appliedThroughServerSeq: pullResult.lastPulledServerSeq,
              }, { now, expectedState: requestState });
            }
            const completionProgress = buildSyncRequestProgress(activeSyncRequest, "completed", {
              summary: afterPullSummary,
              receivedCount: pullResult.pulledCount,
              appliedThroughServerSeq: pullResult.lastPulledServerSeq,
              applyStatus: completionReady && zeroPushAcknowledged ? "success" : "failed",
            });
            const completionPull = await pullAndApply(
              db,
              await assertCurrentSyncProfile(db, requestState, deviceId),
              transport,
              {
              now,
               limit: input.pullLimit ?? DEFAULT_PULL_LIMIT,
               allowStoreNetworkSwitch,
               syncRequestProgress: completionProgress,
               actor,
               assertCurrentSession,
              },
            );
            requestAttemptCount += 1;
            pullResult = mergePullResults(pullResult, completionPull);
            await storeSyncRequestOffers(db, requestState, deviceId, completionPull.syncRequests, { now });
            acknowledgement = validateSyncRequestAcknowledgement(completionPull.syncRequestAcknowledgement, {
              requestId: activeSyncRequest.requestId,
              deviceId,
            });
            if (acknowledgement.completionAccepted && acknowledgement.state === "pc_acknowledged") {
              await removeStoredSyncRequest(db, deviceId, activeSyncRequest.requestId, { now, expectedState: requestState });
            } else {
              await updateStoredSyncRequest(db, deviceId, activeSyncRequest.requestId, {
                phase: zeroPushAcknowledged ? "zero_acknowledged" : "received",
                appliedThroughServerSeq: pullResult.lastPulledServerSeq,
                lastReportedState: acknowledgement.state,
              }, { now, expectedState: requestState });
            }
          }
          stageResults.requestProgress = syncStageResult("success", {
            attemptedCount: requestAttemptCount,
            succeededCount: requestAttemptCount,
            preservedCount: acknowledgement.state === "pc_acknowledged" ? 0 : 1,
          });
          stageResults.pull = syncStageResult("success", {
            attemptedCount: acknowledgement.state === "pc_acknowledged" && initialRequestProgress.phase === "completed"
              ? 1
              : 2,
            succeededCount: pullResult.pulledCount,
          });
        }
      } catch (error) {
        const errorCode = safeSyncStageErrorCode(error, SYNC_STAGE_ERROR_FALLBACKS.requestProgress);
        stageResults.requestProgress = syncStageResult("failed", {
          errorCode,
          attemptedCount: Math.max(1, stageResults.requestProgress.attemptedCount),
          preservedCount: activeSyncRequest ? 1 : pullResult.syncRequests.length,
        });
        if (isHardSyncBoundaryError(errorCode)) blockingErrorCode = errorCode;
      }
    }
    const errors = collectSyncStageErrors(stageResults);
    const errorCode = errors[0]?.errorCode ?? null;
    const errorStage = errors[0]?.stage ?? null;
    const madeProgress = hubReachable === true
      || stageResults.enqueue.succeededCount > 0
      || stageResults.receiptAck.succeededCount > 0
      || stageResults.requestProgress.succeededCount > 0
      || journal.completedReceiptIds.length > 0;
    const completionSummary = await loadDeviceSyncSummary(db, { capturedAt: isoTime(now) });
    const finalCycleState = await loadDeviceSyncState(db);
    const cycleProfileCurrent = sameSyncProfile(finalCycleState, requestState, deviceId);
    if (!cycleProfileCurrent) blockingErrorCode = "AUTH_SUPERSEDED";
    const pendingSyncRequestCount = cycleProfileCurrent
      ? scopedPendingSyncRequests(finalCycleState, deviceId).length
      : 0;
    const queueDrained = pushOperations.length === 0
      && Number.isSafeInteger(queueStatus?.pendingCount)
      && queueStatus.pendingCount === 0
      && Number.isSafeInteger(queueStatus?.resultCount)
      && queueStatus.resultCount === 0
      && !rawQueueErrorCode;
    const fullySuccessful = errors.length === 0
      && hubReachabilityVerified
      && hubReachable === true
      && queueDrained
      && completionSummary.pendingCount === 0
      && completionSummary.failedCount === 0
      && completionSummary.conflictCount === 0
      && journal.conflicted.length === 0
      && journal.rejected.length === 0
      && oversizedRejected.length === 0
      && pullResult.conflictCount === 0
      && pendingSyncRequestCount === 0;
    const cycleStatus = blockingErrorCode
      ? "blocked"
      : fullySuccessful
        ? "success"
        : errors.length > 0 && !madeProgress ? "failed" : "partial_success";
    if (cycleProfileCurrent) {
      await updateSyncStateForProfile(db, requestState, deviceId, {
        ...(journal.completedReceiptIds.length > 0 ? { lastAckAt: isoTime(now) } : {}),
        ...(hubReachabilityVerified ? { hubState: hubReachable ? "online" : "offline" } : {}),
        ...(fullySuccessful && !onlyCustomerIds ? {
          lastCompletedCycleAt: isoTime(now),
          lastSuccessfulSyncAt: isoTime(now),
        } : {}),
        lastErrorCode: errorCode,
      }, { now });
    }
    const summary = await loadDeviceSyncSummary(db, { capturedAt: isoTime(now) });
    const queueFailedCount = Math.max(
      Number(queueStatus?.failedCount) || 0,
      queueStatus?.operations?.filter((operation) => String(operation.lastErrorCode ?? "").trim()).length ?? 0,
    );
    return {
      configured: true,
      stagedCount: staged.length + stagedWorkspaces.length,
      queuedCount: enqueueResult ? pushOperations.length : 0,
      pushedCount: journal.applied.length + journal.conflicted.length + journal.rejected.length,
      acknowledgedCount: journal.applied.length,
      conflictCount: journal.conflicted.length + pullResult.conflictCount,
      rejectedCount: journal.rejected.length + oversizedRejected.length,
      pulledCount: pullResult.pulledCount,
      appliedPullCount: pullResult.appliedCount,
      failedCount: Math.max(summary.failedCount, enqueueFailedCount, queueFailedCount),
      durableReplica: enqueueResult?.durableReplica === true || pushOperations.length === 0,
      pcAcknowledged: journal.completedReceiptIds.length > 0,
      ...(cycleProfileCurrent && pcSyncRequestId ? { pcSyncRequestId } : {}),
      hubReachable,
      hubReachabilityVerified,
      queueStatus,
      retryScheduled: queueStatus?.retryScheduled === true,
      cycleStatus,
      stageResults,
      errors,
      errorStage,
      ...(errorCode ? { errorCode } : {}),
      lastPulledServerSeq: pullResult.lastPulledServerSeq,
      summary,
    };
  }

  const oversizedRejected = await rejectOversizedPushOperations(db, batch.oversized, { now });
  let acknowledged = { applied: [], conflicted: [], rejected: [] };
  let pushError = null;
  let failedCount = 0;
  try {
    const pushResult = await pushToHub(state, deviceId, pushOperations, transport);
    const acknowledgements = validatePushAcknowledgements(state, pushOperations, pushResult);
    acknowledged = await applyPushAcknowledgements(db, pushOperations, acknowledgements, { now, actor, response: pushResult, assertCurrentSession });
    await updateDeviceSyncState(db, {
      lastAckAt: isoTime(now),
      hubState: "online",
    }, { now });
    state = await loadDeviceSyncState(db);
  } catch (error) {
    const failed = [];
    for (const operation of pushOperations) {
      failed.push(await markSyncOperationFailed(db, {
        operationId: operation.operationId,
        errorCode: error?.code ?? "HUB_UNREACHABLE",
        retryable: true,
        nextAttemptAt: null,
      }, { now }));
    }
    pushError = error?.code ?? "HUB_UNREACHABLE";
    failedCount = failed.filter((operation) => operation?.status === "failed").length;
    await updateDeviceSyncState(db, { hubState: "offline", lastErrorCode: pushError }, { now });
    // A rejected local mutation must not hide valid incoming PC/Fold changes.
    // Pull still uses the normal authenticated transport; pending local records
    // remain protected by per-store conflict handling, never deleted or re-attributed.
  }

  let pullResult;
  try {
    pullResult = await pullAndApply(db, await loadDeviceSyncState(db), transport, {
      now,
      limit: input.pullLimit ?? DEFAULT_PULL_LIMIT,
      actor,
      assertCurrentSession,
    });
  } catch (error) {
    await updateDeviceSyncState(db, {
      hubState: "offline",
      lastErrorCode: error?.code ?? "HUB_PULL_FAILED",
    }, { now });
    return {
      configured: true,
      stagedCount: staged.length + stagedWorkspaces.length,
      pushedCount: pushError ? 0 : pushOperations.length,
      acknowledgedCount: acknowledged.applied.length,
      conflictCount: acknowledged.conflicted.length,
      rejectedCount: acknowledged.rejected.length + oversizedRejected.length,
      pulledCount: 0,
      appliedPullCount: 0,
      failedCount,
      errorCode: pushError ?? error?.code ?? "HUB_PULL_FAILED",
      summary: await loadDeviceSyncSummary(db, { capturedAt: isoTime(now) }),
    };
  }
  await updateDeviceSyncState(db, {
    ...(!pushError && !onlyCustomerIds ? { lastCompletedCycleAt: isoTime(now), lastSuccessfulSyncAt: isoTime(now) } : {}),
    lastErrorCode: pushError,
    hubState: "online",
  }, { now });
  const summary = await loadDeviceSyncSummary(db, { capturedAt: isoTime(now) });
  return {
    configured: true,
    stagedCount: staged.length + stagedWorkspaces.length,
    pushedCount: pushError ? 0 : pushOperations.length,
    acknowledgedCount: acknowledged.applied.length,
    conflictCount: acknowledged.conflicted.length + (pullResult.conflictCount ?? 0),
    rejectedCount: acknowledged.rejected.length + oversizedRejected.length,
    pulledCount: pullResult.pulledCount,
    appliedPullCount: pullResult.appliedCount,
    hubReachable: true,
    failedCount,
    ...(pushError ? { errorCode: pushError } : {}),
    lastPulledServerSeq: pullResult.lastPulledServerSeq,
    summary,
  };
}

export async function retryDeviceSync(db, input = {}, options = {}) {
  options.assertCurrentSession?.();
  const current = RETRY_DEVICE_SYNC_IN_FLIGHT.get(db);
  if (current) {
    // A save may have committed after the in-flight cycle captured its snapshot.
    // Neither a customer save nor a full refresh behind a scoped cycle can reuse
    // that old promise as evidence that its own requested records were sent.
    if (input.reason === "store_login" || input.scope === "customer" || current.customerScoped) {
      return current.promise.catch(() => null).then(() => retryDeviceSync(db, input, options));
    }
    if (input.allowStoreNetworkSwitch === true) {
      current.allowStoreNetworkSwitchRequested = true;
      if (current.networkPolicyCaptured) {
        return current.promise.catch(() => null).then(() => retryDeviceSync(db, input, options));
      }
    }
    return current.promise;
  }
  const syncControl = {
    customerScoped: input.scope === "customer",
    allowStoreNetworkSwitchRequested: input.allowStoreNetworkSwitch === true,
    networkPolicyCaptured: false,
    promise: null,
  };
  const run = retryDeviceSyncCycle(db, input, { ...options, syncControl })
    .finally(() => {
      if (RETRY_DEVICE_SYNC_IN_FLIGHT.get(db) === syncControl) {
        RETRY_DEVICE_SYNC_IN_FLIGHT.delete(db);
      }
    });
  syncControl.promise = run;
  RETRY_DEVICE_SYNC_IN_FLIGHT.set(db, syncControl);
  return run;
}
