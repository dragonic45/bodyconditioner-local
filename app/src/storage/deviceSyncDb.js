import { STORE_NAMES } from "../domain/clinic.js";
import {
  CLOUD_SYNTHETIC_HTTPS_TRANSPORT,
  DEVICE_SYNC_CLOUD_SAFETY_BOUNDARY,
  DEVICE_SYNC_ERROR_CODES,
  DEVICE_SYNC_SAFETY_BOUNDARY,
  PAIRED_SYNTHETIC_TLS_TRANSPORT,
  DeviceSyncValidationError,
  assertValidSyncEnvelope,
  buildDeviceSyncSummary,
  canonicalizeJson,
  computeOperationFingerprint,
} from "../domain/deviceSync.js";

export const DEVICE_SYNC_STATE_ID = "device-sync-state";
export const LEGACY_OUTBOX_MIGRATION_ID = "legacy-sync-outbox-v5";
export const LEGACY_OUTBOX_STATUS = "blocked_legacy";

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function abortTransaction(transaction) {
  const completion = transactionDone(transaction).catch(() => undefined);
  transaction.abort();
  await completion;
}

function isoTime(now = new Date()) {
  return typeof now === "string" ? now : now.toISOString();
}

function immutableEnvelopeFromRecord(record) {
  return {
    contractVersion: record.contractVersion,
    realmId: record.realmId,
    operationId: record.operationId,
    deviceId: record.deviceId,
    deviceSeq: record.deviceSeq,
    actorId: record.actorId,
    authGrantId: record.authGrantId,
    transactionId: record.transactionId,
    transactionIndex: record.transactionIndex,
    transactionSize: record.transactionSize,
    storeName: record.storeName,
    recordId: record.recordId,
    operation: record.operation,
    baseRevision: record.baseRevision,
    clientRevision: record.clientRevision,
    serverSeq: null,
    tombstone: record.tombstone,
    payload: record.payload,
    payloadHash: record.payloadHash,
    operationSignature: record.operationSignature,
    createdAtClient: record.createdAtClient,
  };
}

async function getAllRecords(db, storeName) {
  const transaction = db.transaction(storeName, "readonly");
  const records = await requestToPromise(transaction.objectStore(storeName).getAll());
  await transactionDone(transaction);
  return records;
}

export async function saveImmutableSyncOperation(db, envelope, {
  cryptoImpl = globalThis.crypto,
  now = new Date(),
  sourceOutboxId = null,
} = {}) {
  const validated = await assertValidSyncEnvelope(envelope, { cryptoImpl });
  const immutableFingerprint = await computeOperationFingerprint(validated, cryptoImpl);
  const transaction = db.transaction(STORE_NAMES.syncOperations, "readwrite");
  const store = transaction.objectStore(STORE_NAMES.syncOperations);
  const existing = await requestToPromise(store.get(validated.operationId));

  if (existing) {
    if (existing.payloadHash !== validated.payloadHash) {
      await abortTransaction(transaction);
      throw new DeviceSyncValidationError(
        DEVICE_SYNC_ERROR_CODES.OPERATION_ID_REUSED,
        "같은 operationId에 다른 payloadHash를 저장할 수 없습니다.",
        { operationId: validated.operationId },
      );
    }
    if (existing.immutableFingerprint !== immutableFingerprint) {
      await abortTransaction(transaction);
      throw new DeviceSyncValidationError(
        DEVICE_SYNC_ERROR_CODES.OPERATION_IMMUTABLE_MISMATCH,
        "이미 저장된 동기화 연산의 불변 필드를 바꿀 수 없습니다.",
        { operationId: validated.operationId },
      );
    }
    await transactionDone(transaction);
    return { operation: existing, duplicate: true };
  }

  const savedAt = isoTime(now);
  const record = {
    ...validated,
    sourceOutboxId,
    immutableFingerprint,
    status: "pending",
    attemptCount: 0,
    retryable: true,
    nextAttemptAt: null,
    lastAttemptAt: null,
    lastErrorCode: null,
    createdAtLocal: savedAt,
    updatedAtLocal: savedAt,
    acknowledgedAt: null,
    conflictId: null,
    safetyMode: DEVICE_SYNC_SAFETY_BOUNDARY.mode,
  };
  store.add ? store.add(record) : store.put(record);
  await transactionDone(transaction);
  return { operation: record, duplicate: false };
}

export async function getSyncOperation(db, operationId) {
  const transaction = db.transaction(STORE_NAMES.syncOperations, "readonly");
  const result = await requestToPromise(
    transaction.objectStore(STORE_NAMES.syncOperations).get(String(operationId)),
  );
  await transactionDone(transaction);
  return result ?? null;
}

export async function listSyncOperations(db, {
  status = null,
  storeName = null,
  recordId = null,
  limit = 500,
} = {}) {
  const records = await getAllRecords(db, STORE_NAMES.syncOperations);
  return records
    .filter((record) => !status || record.status === status)
    .filter((record) => !storeName || record.storeName === storeName)
    .filter((record) => !recordId || record.recordId === recordId)
    .sort((a, b) => (
      String(a.createdAtClient).localeCompare(String(b.createdAtClient))
      || String(a.operationId).localeCompare(String(b.operationId))
    ))
    .slice(0, Math.max(0, Math.min(500, Number(limit) || 500)));
}

async function loadOperationForUpdate(transaction, operationId) {
  const store = transaction.objectStore(STORE_NAMES.syncOperations);
  const record = await requestToPromise(store.get(String(operationId)));
  if (!record) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.OPERATION_NOT_FOUND,
      "동기화 연산을 찾을 수 없습니다.",
      { operationId },
    );
  }
  return { store, record };
}

export async function markSyncOperationAcknowledged(db, ack, { now = new Date() } = {}) {
  const transaction = db.transaction(STORE_NAMES.syncOperations, "readwrite");
  try {
    const { store, record } = await loadOperationForUpdate(transaction, ack?.operationId);
    if (record.resolvedAt) {
      await transactionDone(transaction);
      return record;
    }
    if (
      !["applied", "duplicate"].includes(ack?.status)
      || ack.payloadHash !== record.payloadHash
      || !Number.isSafeInteger(ack.serverSeq)
      || ack.serverSeq < 1
      || !Number.isSafeInteger(ack.recordRevision)
      || ack.recordRevision < 1
    ) {
      throw new DeviceSyncValidationError(
        DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
        "ACK가 저장된 연산과 일치하지 않습니다.",
        { operationId: ack?.operationId },
      );
    }
    const updated = {
      ...record,
      status: "acked",
      ackStatus: ack.status,
      serverSeq: ack.serverSeq,
      recordRevision: ack.recordRevision,
      acknowledgedAt: isoTime(now),
      updatedAtLocal: isoTime(now),
      lastErrorCode: null,
      retryable: false,
    };
    store.put(updated);
    await transactionDone(transaction);
    return updated;
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}

export async function markSyncOperationFailed(db, {
  operationId,
  errorCode,
  retryable = true,
  nextAttemptAt = null,
}, { now = new Date() } = {}) {
  const transaction = db.transaction(STORE_NAMES.syncOperations, "readwrite");
  try {
    const { store, record } = await loadOperationForUpdate(transaction, operationId);
    if (["acked", "conflict", "rejected"].includes(record.status)) {
      await transactionDone(transaction);
      return record;
    }
    const updated = {
      ...record,
      status: "failed",
      attemptCount: (Number(record.attemptCount) || 0) + 1,
      retryable: Boolean(retryable),
      nextAttemptAt: retryable ? nextAttemptAt : null,
      lastAttemptAt: isoTime(now),
      lastErrorCode: String(errorCode ?? "SYNC_FAILED"),
      updatedAtLocal: isoTime(now),
    };
    store.put(updated);
    await transactionDone(transaction);
    return updated;
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}

export async function markSyncOperationRejected(db, {
  operationId,
  errorCode,
  message = "",
  reviewBoundary = null,
}, { now = new Date() } = {}) {
  const transaction = db.transaction(STORE_NAMES.syncOperations, "readwrite");
  try {
    const { store, record } = await loadOperationForUpdate(transaction, operationId);
    if (record.resolvedAt) {
      await transactionDone(transaction);
      return record;
    }
    const updated = {
      ...record,
      status: "rejected",
      attemptCount: (Number(record.attemptCount) || 0) + 1,
      retryable: false,
      nextAttemptAt: null,
      lastAttemptAt: isoTime(now),
      lastErrorCode: String(errorCode ?? "SYNC_REJECTED"),
      lastErrorMessage: String(message ?? ""),
      ...(reviewBoundary ? { reviewBoundary } : {}),
      updatedAtLocal: isoTime(now),
    };
    store.put(updated);
    await transactionDone(transaction);
    return updated;
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}

// 0.2.31 and older native JSON bridges could round valid chart coordinates in
// transit. Re-open only a verifiably intact, same-device immutable envelope, and
// only once for this serialization repair. Never repair its payload or identity.
export async function recoverNativeSerializationRejections(db, {
  realmId, deviceId, transport, now = new Date(), cryptoImpl = globalThis.crypto,
} = {}) {
  if (transport !== PAIRED_SYNTHETIC_TLS_TRANSPORT || !realmId || !deviceId) return [];
  const candidates = (await getAllRecords(db, STORE_NAMES.syncOperations)).filter((record) => (
    record.realmId === realmId && record.deviceId === deviceId
    && record.status === "rejected" && record.lastErrorCode === "PAYLOAD_HASH_MISMATCH"
    && !record.resolvedAt && !record.serializationRepairVersion
  )).slice(0, 100);
  const recovered = [];
  for (const candidate of candidates) {
    const envelope = immutableEnvelopeFromRecord(candidate);
    let fingerprint;
    try {
      await assertValidSyncEnvelope(envelope, { cryptoImpl });
      fingerprint = await computeOperationFingerprint(envelope, cryptoImpl);
      if (fingerprint !== candidate.immutableFingerprint) continue;
    } catch {
      // A genuinely damaged local record needs review, not automatic retry.
      continue;
    }
    const transaction = db.transaction(STORE_NAMES.syncOperations, "readwrite");
    try {
      const store = transaction.objectStore(STORE_NAMES.syncOperations);
      const current = await requestToPromise(store.get(candidate.operationId));
      if (current && JSON.stringify(current) === JSON.stringify(candidate)) {
        store.put({ ...current, status: "failed", retryable: true, nextAttemptAt: null,
          serializationRepairVersion: 1, serializationRecoveredAt: isoTime(now),
          updatedAtLocal: isoTime(now) });
        recovered.push(current.operationId);
      }
      await transactionDone(transaction);
    } catch (error) {
      await abortTransaction(transaction);
      throw error;
    }
  }
  return recovered;
}

export async function markSyncOperationConflict(db, {
  operationId,
  conflictId = `conflict:${operationId}`,
  type = "same_base_revision",
  currentRecordRevision = null,
  currentServerSeq = null,
  currentPayload = null,
  currentPayloadHash = null,
  currentOperationId = null,
  detectedAtHub = null,
}, { now = new Date() } = {}) {
  const transaction = db.transaction(
    [STORE_NAMES.syncOperations, STORE_NAMES.syncConflicts],
    "readwrite",
  );
  try {
    const { store, record } = await loadOperationForUpdate(transaction, operationId);
    if (record.resolvedAt) {
      await transactionDone(transaction);
      return { operation: record, conflict: null };
    }
    const timestamp = isoTime(now);
    const conflict = {
      id: String(conflictId),
      operationId: record.operationId,
      type,
      source: "push",
      severity: record.tombstone ? "high" : "normal",
      status: "open",
      realmId: record.realmId,
      storeName: record.storeName,
      recordId: record.recordId,
      baseRevision: record.baseRevision,
      currentRecordRevision,
      currentServerSeq,
      proposedPayload: structuredClone(record.payload),
      currentPayload: structuredClone(currentPayload),
      currentPayloadHash,
      currentOperationId,
      payloadHash: record.payloadHash,
      detectedAtHub,
      receivedAtLocal: timestamp,
      updatedAtLocal: timestamp,
    };
    transaction.objectStore(STORE_NAMES.syncConflicts).put(conflict);
    const updated = {
      ...record,
      status: "conflict",
      conflictId: conflict.id,
      retryable: false,
      nextAttemptAt: null,
      lastErrorCode: type,
      updatedAtLocal: timestamp,
    };
    store.put(updated);
    await transactionDone(transaction);
    return { operation: updated, conflict };
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}

export async function listSyncConflicts(db, { status = "open", limit = 500 } = {}) {
  const conflicts = await getAllRecords(db, STORE_NAMES.syncConflicts);
  return conflicts
    .filter((conflict) => !status || conflict.status === status)
    .sort((a, b) => String(b.receivedAtLocal).localeCompare(String(a.receivedAtLocal)))
    .slice(0, Math.max(0, Math.min(500, Number(limit) || 500)));
}

function normalizeDeviceSyncState(state = {}) {
  const lastCompletedCycleAt = state.lastCompletedCycleAt ?? null;
  return {
    ...state,
    lastAttemptAt: state.lastAttemptAt ?? null,
    lastAckAt: state.lastAckAt ?? null,
    lastPullAt: state.lastPullAt ?? null,
    lastCompletedCycleAt,
    lastSuccessfulSyncAt: lastCompletedCycleAt,
  };
}

export async function loadDeviceSyncState(db) {
  const transaction = db.transaction(STORE_NAMES.syncState, "readonly");
  const state = await requestToPromise(
    transaction.objectStore(STORE_NAMES.syncState).get(DEVICE_SYNC_STATE_ID),
  );
  await transactionDone(transaction);
  return normalizeDeviceSyncState(state ?? {
    id: DEVICE_SYNC_STATE_ID,
    hubConfigured: false,
    hubState: "unconfigured",
    realmId: null,
    endpoint: null,
    lastAttemptAt: null,
    lastAckAt: null,
    lastPullAt: null,
    lastCompletedCycleAt: null,
    lastSuccessfulSyncAt: null,
    lastWriteAt: null,
    lastPulledServerSeq: 0,
  });
}

export async function configureSyntheticLocalHubState(db, {
  realmId,
  deviceId,
  endpoint,
  hubState = "offline",
  lastSuccessfulSyncAt = null,
  lastCompletedCycleAt = lastSuccessfulSyncAt,
}, { now = new Date() } = {}) {
  if (typeof deviceId !== "string" || !deviceId.trim()) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_DEVICE,
      "localhost 검증에 사용할 기기 ID가 필요합니다.",
    );
  }
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_REALM,
      "localhost 허브 endpoint가 올바르지 않습니다.",
    );
  }
  if (
    !String(realmId ?? "").startsWith("demo-")
    || parsed.protocol !== "http:"
    || parsed.hostname !== "127.0.0.1"
  ) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_REALM,
      DEVICE_SYNC_SAFETY_BOUNDARY.notice,
    );
  }
  const record = {
    id: DEVICE_SYNC_STATE_ID,
    hubConfigured: true,
    hubState,
    realmId,
    deviceId: deviceId.trim(),
    endpoint: parsed.origin,
    lastAttemptAt: null,
    lastAckAt: null,
    lastPullAt: null,
    lastCompletedCycleAt,
    lastSuccessfulSyncAt: lastCompletedCycleAt,
    lastWriteAt: null,
    lastPulledServerSeq: 0,
    automaticNetworkSyncEnabled: false,
    safetyMode: DEVICE_SYNC_SAFETY_BOUNDARY.mode,
    updatedAt: isoTime(now),
  };
  const transaction = db.transaction(STORE_NAMES.syncState, "readwrite");
  transaction.objectStore(STORE_NAMES.syncState).put(record);
  await transactionDone(transaction);
  return record;
}

export async function configurePairedSyntheticHubState(db, {
  realmId,
  deviceId,
  authorityInstanceId = null,
  recoveryRegistrationId = null,
  hubState = "offline",
  lastSuccessfulSyncAt = null,
  lastCompletedCycleAt = lastSuccessfulSyncAt,
}, { now = new Date() } = {}) {
  if (!String(realmId ?? "").startsWith("demo-") || !String(deviceId ?? "").trim()) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_REALM,
      DEVICE_SYNC_SAFETY_BOUNDARY.notice,
    );
  }
  const current = await loadDeviceSyncState(db);
  if (recoveryRegistrationId && recoveryRegistrationId !== current.recoveryRegistrationId) {
    return recoverPairedAuthorityState(db, { realmId, deviceId, authorityInstanceId, recoveryRegistrationId, hubState }, { now });
  }
  if (current.authorityInstanceId && authorityInstanceId && current.authorityInstanceId !== authorityInstanceId) {
    throw new DeviceSyncValidationError("DEVICE_RECOVERY_CONFIRMATION_REQUIRED", "PC 등록 복구를 먼저 확인해주세요. 기존 기록은 유지됩니다.");
  }
  const sameProfile = (
    current.hubConfigured === true
    && current.transport === PAIRED_SYNTHETIC_TLS_TRANSPORT
    && current.realmId === realmId
    && current.deviceId === deviceId
  );
  const record = {
    ...(sameProfile ? current : {}),
    id: DEVICE_SYNC_STATE_ID,
    hubConfigured: true,
    hubState,
    realmId,
    endpoint: null,
    transport: PAIRED_SYNTHETIC_TLS_TRANSPORT,
    nativeTransportRequired: true,
    deviceId,
    authorityInstanceId: authorityInstanceId ?? (sameProfile ? current.authorityInstanceId : null),
    recoveryRegistrationId: recoveryRegistrationId ?? (sameProfile ? current.recoveryRegistrationId : null),
    lastAttemptAt: sameProfile ? current.lastAttemptAt : null,
    lastAckAt: sameProfile ? current.lastAckAt : null,
    lastPullAt: sameProfile ? current.lastPullAt : null,
    lastCompletedCycleAt: sameProfile ? current.lastCompletedCycleAt : lastCompletedCycleAt,
    lastSuccessfulSyncAt: sameProfile ? current.lastSuccessfulSyncAt : lastCompletedCycleAt,
    lastWriteAt: sameProfile ? current.lastWriteAt : null,
    lastPulledServerSeq: sameProfile ? (Number(current.lastPulledServerSeq) || 0) : 0,
    lastDeviceSeq: sameProfile ? (Number(current.lastDeviceSeq) || 0) : 0,
    automaticNetworkSyncEnabled: false,
    safetyMode: DEVICE_SYNC_SAFETY_BOUNDARY.mode,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
    profileChangedAt: sameProfile ? current.profileChangedAt ?? null : isoTime(now),
    updatedAt: isoTime(now),
  };
  const transaction = db.transaction(STORE_NAMES.syncState, "readwrite");
  transaction.objectStore(STORE_NAMES.syncState).put(record);
  await transactionDone(transaction);
  return record;
}

// Invoked only after native has completed an explicitly approved registration.
// Archive old *synchronization evidence*, not the customer's working records.
// One transaction makes process death and duplicate status delivery retry-safe.
async function recoverPairedAuthorityState(db, profile, { now }) {
  if (!profile.authorityInstanceId || !profile.recoveryRegistrationId) {
    throw new DeviceSyncValidationError("RECOVERY_PROFILE_INVALID", "새 PC의 등록 확인이 완전하지 않습니다.");
  }
  const names = [STORE_NAMES.syncState, STORE_NAMES.syncMeta, STORE_NAMES.syncOperations,
    STORE_NAMES.syncConflicts, STORE_NAMES.syncOutbox, STORE_NAMES.customers, STORE_NAMES.programs];
  const transaction = db.transaction(names, "readwrite");
  const done = transactionDone(transaction);
  try {
    const rows = Object.fromEntries(await Promise.all(names.map(async (name) => [name,
      await requestToPromise(transaction.objectStore(name).getAll())])));
    const previous = rows.syncState.find((row) => row.id === DEVICE_SYNC_STATE_ID) ?? {};
    if (previous.recoveryRegistrationId === profile.recoveryRegistrationId) {
      if (previous.authorityInstanceId !== profile.authorityInstanceId || previous.realmId !== profile.realmId
        || previous.deviceId !== profile.deviceId) throw new Error("RECOVERY_PROFILE_INVALID");
      await done;
      return previous;
    }
    if (previous.hubConfigured && (previous.realmId !== profile.realmId || previous.deviceId !== profile.deviceId)) {
      throw new DeviceSyncValidationError("RECOVERY_PROFILE_INVALID", "기존 기기와 다른 등록으로 기록을 옮기지 않았습니다.");
    }
    const archiveId = `authority-recovery:${profile.recoveryRegistrationId}`;
    const metaStore = transaction.objectStore(STORE_NAMES.syncMeta);
    const matchingConflicts = rows.syncConflicts.filter((row) => row.realmId === profile.realmId);
    const workspaceMeta = rows.syncMeta.filter((row) => String(row.id).startsWith("customer-workspace:"));
    const operations = rows.syncOperations.filter((row) => row.realmId === profile.realmId && row.deviceId === profile.deviceId);
    const timestamp = isoTime(now);
    metaStore.add({ id: archiveId, version: 1, archivedAt: timestamp, targetProfile: profile,
      previousState: previous, workspaceMeta, conflicts: matchingConflicts, operations,
      outbox: rows.syncOutbox, customers: rows.customers, programs: rows.programs });
    // Historical comparisons must not be mistaken for the new PC's head. Their
    // full originals remain in the recovery archive, including resolved choices.
    for (const row of matchingConflicts) transaction.objectStore(STORE_NAMES.syncConflicts).delete(row.id);
    const latestWorkspace = new Map();
    for (const row of operations.filter((item) => [STORE_NAMES.customerWorkspaces, STORE_NAMES.programs].includes(item.storeName))) {
      const key = `${row.storeName}:${row.recordId}`;
      if ((Number(latestWorkspace.get(key)?.deviceSeq) || 0) < Number(row.deviceSeq)) latestWorkspace.set(key, row);
    }
    for (const row of operations) {
      const needsReview = !row.resolvedAt && !["acked", "resolved"].includes(row.status);
      const revalidateWorkspace = [STORE_NAMES.customerWorkspaces, STORE_NAMES.programs].includes(row.storeName)
        && (needsReview || latestWorkspace.get(`${row.storeName}:${row.recordId}`) === row);
      transaction.objectStore(STORE_NAMES.syncOperations).put({ ...row,
        previousAuthorityRegistrationId: profile.recoveryRegistrationId,
        ...(revalidateWorkspace ? { status: "failed", retryable: true, nextAttemptAt: null,
          resolvedAt: null, supersededByOperationId: null, authorityRevalidationRequired: true,
          lastErrorCode: "AUTHORITY_RECOVERY_REVIEW_REQUIRED" } : needsReview ? { status: "failed", retryable: false, nextAttemptAt: null,
          lastErrorCode: "AUTHORITY_RECOVERY_REVIEW_REQUIRED" } : {}) });
    }
    for (const customer of rows.customers) {
      const old = workspaceMeta.find((row) => row.customerId === customer.id);
      metaStore.put({ ...(old ?? {}), id: `customer-workspace:${customer.id}`, customerId: customer.id,
        storeId: customer.storeId, hubRecordRevision: 0, syncedRecordRevision: 0, syncedServerSeq: 0,
        lastHubOperationId: null, commonBasePayload: null, commonBaseRealmId: null,
        commonBaseRecordRevision: 0, commonBaseServerSeq: 0, commonBasePayloadHash: null,
        commonBaseSource: null, authorityRecoveryPending: true, recoveryRegistrationId: profile.recoveryRegistrationId });
      transaction.objectStore(STORE_NAMES.customers).put({ ...customer,
        workspaceHubRecordRevision: 0, workspaceSyncedRecordRevision: 0, workspaceSyncedServerSeq: 0,
        workspaceLastSyncedAt: null });
    }
    for (const program of rows.programs) transaction.objectStore(STORE_NAMES.programs).put({ ...program,
      hubRecordRevision: 0, syncedServerSeq: 0, syncedRecordRevision: 0, authorityRecoveryPending: true });
    const record = { ...previous, ...profile, id: DEVICE_SYNC_STATE_ID, hubConfigured: true,
      transport: PAIRED_SYNTHETIC_TLS_TRANSPORT, nativeTransportRequired: true, endpoint: null,
      lastAttemptAt: null, lastAckAt: null, lastPullAt: null, lastCompletedCycleAt: null,
      lastSuccessfulSyncAt: null, lastWriteAt: null, lastPulledServerSeq: 0,
      lastDeviceSeq: Math.max(Number(previous.lastDeviceSeq) || 0, ...operations.map((row) => Number(row.deviceSeq) || 0)),
      pendingSyncRequests: [], profileChangedAt: timestamp, updatedAt: timestamp,
      automaticNetworkSyncEnabled: false, syntheticDataOnly: true, realCustomerDataAllowed: false,
      safetyMode: DEVICE_SYNC_SAFETY_BOUNDARY.mode, recoveryArchiveId: archiveId };
    transaction.objectStore(STORE_NAMES.syncState).put(record);
    await done;
    return record;
  } catch (error) {
    try { transaction.abort(); } catch { /* already aborted */ }
    await done.catch(() => {});
    throw error;
  }
}

export async function configureCloudSyntheticHubState(db, {
  realmId,
  deviceId,
  hubState = "offline",
  lastSuccessfulSyncAt = null,
  lastCompletedCycleAt = lastSuccessfulSyncAt,
}, { now = new Date() } = {}) {
  if (!String(realmId ?? "").startsWith("demo-") || !String(deviceId ?? "").trim()) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_REALM,
      DEVICE_SYNC_CLOUD_SAFETY_BOUNDARY.notice,
    );
  }
  const current = await loadDeviceSyncState(db);
  const sameProfile = (
    current.hubConfigured === true
    && current.transport === CLOUD_SYNTHETIC_HTTPS_TRANSPORT
    && current.realmId === realmId
    && current.deviceId === deviceId
  );
  const record = {
    ...(sameProfile ? current : {}),
    id: DEVICE_SYNC_STATE_ID,
    hubConfigured: true,
    hubState,
    realmId,
    endpoint: null,
    transport: CLOUD_SYNTHETIC_HTTPS_TRANSPORT,
    managedTransportRequired: true,
    nativeTransportRequired: false,
    deviceId,
    lastAttemptAt: sameProfile ? current.lastAttemptAt : null,
    lastAckAt: sameProfile ? current.lastAckAt : null,
    lastPullAt: sameProfile ? current.lastPullAt : null,
    lastCompletedCycleAt: sameProfile ? current.lastCompletedCycleAt : lastCompletedCycleAt,
    lastSuccessfulSyncAt: sameProfile ? current.lastSuccessfulSyncAt : lastCompletedCycleAt,
    lastWriteAt: sameProfile ? current.lastWriteAt : null,
    lastPulledServerSeq: sameProfile ? (Number(current.lastPulledServerSeq) || 0) : 0,
    lastDeviceSeq: sameProfile ? (Number(current.lastDeviceSeq) || 0) : 0,
    automaticNetworkSyncEnabled: true,
    safetyMode: DEVICE_SYNC_CLOUD_SAFETY_BOUNDARY.mode,
    syntheticDataOnly: true,
    realCustomerDataAllowed: false,
    profileChangedAt: sameProfile ? current.profileChangedAt ?? null : isoTime(now),
    updatedAt: isoTime(now),
  };
  const transaction = db.transaction(STORE_NAMES.syncState, "readwrite");
  transaction.objectStore(STORE_NAMES.syncState).put(record);
  await transactionDone(transaction);
  return record;
}

export async function updateDeviceSyncState(db, patch = {}, { now = new Date() } = {}) {
  const current = await loadDeviceSyncState(db);
  const lastCompletedCycleAt = Object.prototype.hasOwnProperty.call(patch, "lastCompletedCycleAt")
    ? patch.lastCompletedCycleAt ?? null
    : current.lastCompletedCycleAt;
  const record = {
    ...current,
    ...patch,
    id: DEVICE_SYNC_STATE_ID,
    lastCompletedCycleAt,
    lastSuccessfulSyncAt: lastCompletedCycleAt,
    updatedAt: isoTime(now),
  };
  const transaction = db.transaction(STORE_NAMES.syncState, "readwrite");
  transaction.objectStore(STORE_NAMES.syncState).put(record);
  await transactionDone(transaction);
  return record;
}

function migrationItemId(recordId) {
  return `legacy-outbox-item:${encodeURIComponent(String(recordId))}`;
}

export async function resumeLegacyOutboxMigration(db, {
  batchSize = 100,
  now = new Date(),
} = {}) {
  const safeBatchSize = Math.max(1, Math.min(500, Number(batchSize) || 100));
  const timestamp = isoTime(now);
  const transaction = db.transaction(
    [STORE_NAMES.syncOutbox, STORE_NAMES.syncMigrationState],
    "readwrite",
  );
  const outboxStore = transaction.objectStore(STORE_NAMES.syncOutbox);
  const migrationStore = transaction.objectStore(STORE_NAMES.syncMigrationState);
  const legacyRecords = (await requestToPromise(outboxStore.getAll()))
    .filter((record) => record.outboxVersion !== 7)
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const previous = await requestToPromise(migrationStore.get(LEGACY_OUTBOX_MIGRATION_ID));
  const sourceLastId = legacyRecords.at(-1)?.id ?? null;
  const sourceChanged = previous
    && (
      previous.sourceCount !== legacyRecords.length
      || previous.sourceLastId !== sourceLastId
    );
  if (previous?.completed && !sourceChanged) {
    await transactionDone(transaction);
    return previous;
  }
  const generation = sourceChanged
    ? (Number(previous.generation) || 1) + 1
    : (Number(previous?.generation) || 1);
  const cursor = sourceChanged ? null : previous?.cursor ?? null;
  let startIndex = 0;
  if (cursor !== null) {
    const exactIndex = legacyRecords.findIndex((record) => String(record.id) === String(cursor));
    startIndex = exactIndex >= 0
      ? exactIndex + 1
      : legacyRecords.findIndex((record) => String(record.id).localeCompare(String(cursor)) > 0);
    if (startIndex < 0) startIndex = legacyRecords.length;
  }
  const batch = legacyRecords.slice(startIndex, startIndex + safeBatchSize);
  for (const legacy of batch) {
    migrationStore.put({
      id: migrationItemId(legacy.id),
      kind: "legacy_outbox_item",
      sourceStore: STORE_NAMES.syncOutbox,
      sourceRecordId: legacy.id,
      storeName: legacy.storeName ?? null,
      recordId: legacy.recordId ?? null,
      status: LEGACY_OUTBOX_STATUS,
      automaticTransmissionAllowed: false,
      generation,
      classifiedAt: timestamp,
      safetyNotice: "기존 v5 outbox는 baseRevision·operationId가 없어 자동 전송할 수 없습니다.",
    });
  }
  const classifiedCount = Math.min(legacyRecords.length, startIndex + batch.length);
  const completed = classifiedCount >= legacyRecords.length;
  const summary = {
    id: LEGACY_OUTBOX_MIGRATION_ID,
    kind: "legacy_outbox_summary",
    sourceVersion: 5,
    targetVersion: 6,
    sourceStore: STORE_NAMES.syncOutbox,
    status: legacyRecords.length > 0 ? LEGACY_OUTBOX_STATUS : "clear",
    automaticTransmissionAllowed: false,
    sourceCount: legacyRecords.length,
    sourceLastId,
    classifiedCount,
    cursor: batch.at(-1)?.id ?? (completed ? sourceLastId : cursor),
    completed,
    generation,
    createdAt: previous?.createdAt ?? timestamp,
    updatedAt: timestamp,
    safetyNotice: "원본 v1~v5 레코드와 syncOutbox는 삭제·재작성하지 않습니다.",
  };
  migrationStore.put(summary);
  await transactionDone(transaction);
  return summary;
}

export async function getLegacyOutboxMigrationSummary(db) {
  const transaction = db.transaction(STORE_NAMES.syncMigrationState, "readonly");
  const result = await requestToPromise(
    transaction.objectStore(STORE_NAMES.syncMigrationState).get(LEGACY_OUTBOX_MIGRATION_ID),
  );
  await transactionDone(transaction);
  return result ?? null;
}

export async function loadDeviceSyncSummary(db, {
  localStorageState = "ready",
  capturedAt = new Date().toISOString(),
} = {}) {
  const [operations, conflicts, legacyOutbox, state] = await Promise.all([
    getAllRecords(db, STORE_NAMES.syncOperations),
    getAllRecords(db, STORE_NAMES.syncConflicts),
    getAllRecords(db, STORE_NAMES.syncOutbox),
    loadDeviceSyncState(db),
  ]);
  const stagedOutboxIds = new Set(operations
    .filter((record) => !record.resolvedAt)
    .filter((record) => ["pending", "failed", "conflict", "rejected"].includes(record.status))
    .map((record) => record.sourceOutboxId)
    .filter(Boolean));
  const modernOutbox = legacyOutbox.filter((record) => record.outboxVersion === 7);
  const legacyBlockedOutbox = legacyOutbox.filter((record) => record.outboxVersion !== 7);
  const unStagedPendingOutbox = modernOutbox.filter((record) => (
    record.status === "pending"
    && record.automaticTransmissionAllowed === true
    && !record.operationId
    && !stagedOutboxIds.has(record.id)
  ));
  const blockedModernOutbox = modernOutbox.filter((record) => (
    record.status === "blocked_auth" || (record.status === "blocked_safety" && record.transmissionBlockedReason !== "not_synthetic_sync_scope")
  ));
  const pendingCount = operations.filter((record) => record.status === "pending").length;
  const failedCount = operations.filter((record) => (
    !record.resolvedAt && (record.status === "failed" || record.status === "rejected")
  )).length + blockedModernOutbox.length;
  const conflictCount = conflicts.filter((record) => record.status === "open").length;
  return buildDeviceSyncSummary({
    localStorageState,
    hubConfigured: state.hubConfigured === true,
    hubState: state.hubState ?? (state.hubConfigured ? "offline" : "unconfigured"),
    pendingCount: pendingCount + unStagedPendingOutbox.length,
    failedCount,
    conflictCount,
    legacyBlockedCount: legacyBlockedOutbox.length,
    lastSuccessfulSyncAt: state.lastSuccessfulSyncAt ?? null,
    lastWriteAt: state.lastWriteAt ?? null,
    capturedAt,
  });
}

export function serializeOperationForDiagnostic(record) {
  return canonicalizeJson(immutableEnvelopeFromRecord(record));
}

export function getImmutableSyncEnvelope(record) {
  return immutableEnvelopeFromRecord(record);
}
