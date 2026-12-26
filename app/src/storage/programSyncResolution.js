import { DEFAULT_STORE_ID, STORE_NAMES, makeSyncOutboxId } from "../domain/clinic.js";
import { DEVICE_SYNC_ERROR_CODES, DeviceSyncValidationError } from "../domain/deviceSync.js";
import { DEVICE_SYNC_STATE_ID } from "./deviceSyncDb.js";
import { assertProgramMutationActor } from "../domain/programPermissions.js";
import { buildProgramConflictReview, selectProgramConflictFields } from "../domain/programConflictReview.js";
import { enqueue, requestToPromise, transactionDone } from "./clinicDb.js";

const CHOICES = new Set(["keepLocal", "keepHub", "selectFields"]);
const SUPERSEDED_OPERATION_STATUSES = new Set(["pending", "failed", "conflict", "rejected"]);
const SUPERSEDED_OUTBOX_STATUSES = new Set(["pending", "staged", "failed", "conflict", "blocked_auth", "blocked_safety", "rejected"]);
const RESOLVED_ERROR_CODE = "PROGRAM_CONFLICT_RESOLVED";

function fail(code, message) {
  throw new DeviceSyncValidationError(code, message);
}

function storeIdOf(value) {
  return String(value?.storeId ?? DEFAULT_STORE_ID).trim();
}

function assertProgramSnapshot(payload, recordId, storeId) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)
    || String(payload.id ?? "") !== recordId || payload.synthetic !== true) {
    fail(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "합성 프로그램의 원본 ID와 충돌 내용을 확인할 수 없습니다.");
  }
  if (storeIdOf(payload) !== storeId) {
    fail(DEVICE_SYNC_ERROR_CODES.STORE_NOT_ALLOWED, "다른 매장의 프로그램 충돌은 처리할 수 없습니다.");
  }
  return payload;
}

function hubSnapshot(conflict) {
  return conflict.source === "pull" ? conflict.proposedPayload : conflict.currentPayload;
}

function localSnapshot(conflict) {
  return conflict.source === "pull" ? conflict.currentPayload : conflict.proposedPayload;
}

function sameConflictRecord(candidate, conflict) {
  return candidate.storeName === STORE_NAMES.programs
    && candidate.recordId === conflict.recordId
    && candidate.realmId === conflict.realmId;
}

/** Resolve a reviewed conflict locally, then send a new ordinary CAS mutation.
 * Existing operations and both conflict snapshots remain immutable evidence.
 */
export async function resolveProgramSyncConflict(db, {
  conflictId,
  choice,
  reason,
  expectedLocalRevision,
  comparisonSignature,
  fieldChoices,
} = {}, { actor, deviceId, now = new Date(), assertCurrentActor } = {}) {
  assertProgramMutationActor(actor);
  assertCurrentActor?.();
  const reasonText = String(reason ?? "").trim();
  const currentDeviceId = String(deviceId ?? "").trim();
  if (!String(conflictId ?? "").trim() || !CHOICES.has(choice) || !reasonText) {
    fail(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "프로그램 충돌 해결에는 선택과 사유가 필요합니다.");
  }
  if (!Number.isSafeInteger(expectedLocalRevision) || expectedLocalRevision < 1) {
    fail(DEVICE_SYNC_ERROR_CODES.INVALID_REVISION, "화면에서 확인한 로컬 프로그램 버전이 필요합니다.");
  }
  if (!currentDeviceId) fail(DEVICE_SYNC_ERROR_CODES.INVALID_DEVICE, "프로그램을 저장하는 기기 정보가 필요합니다.");
  if (choice === "selectFields" && !comparisonSignature) {
    fail(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "화면에서 확인한 양쪽 원본이 필요합니다.");
  }
  if (actor.authorizationSource !== "prototype-pin" && !String(actor.authGrantId ?? "").trim()) {
    fail(DEVICE_SYNC_ERROR_CODES.AUTH_REQUIRED, "직원 인증을 다시 확인한 뒤 프로그램 충돌을 처리해 주세요.");
  }

  const timestamp = typeof now === "string" ? now : now.toISOString();
  const storeId = storeIdOf(actor);
  const transaction = db.transaction([
    STORE_NAMES.programs, STORE_NAMES.syncOutbox, STORE_NAMES.syncConflicts, STORE_NAMES.syncOperations, STORE_NAMES.syncState,
  ], "readwrite");
  // Attach completion before any reads/writes so an IndexedDB abort is never
  // missed, and every changed store rolls back together on a failed write.
  const completed = transactionDone(transaction);
  completed.catch(() => undefined);
  try {
    const programStore = transaction.objectStore(STORE_NAMES.programs);
    const outboxStore = transaction.objectStore(STORE_NAMES.syncOutbox);
    const conflictStore = transaction.objectStore(STORE_NAMES.syncConflicts);
    const operationStore = transaction.objectStore(STORE_NAMES.syncOperations);
    const conflict = await requestToPromise(conflictStore.get(String(conflictId)));
    if (!conflict || conflict.status !== "open" || conflict.storeName !== STORE_NAMES.programs) {
      fail(DEVICE_SYNC_ERROR_CODES.OPERATION_NOT_FOUND, "열린 프로그램 충돌을 찾을 수 없습니다.");
    }
    if (conflict.source !== undefined && !["pull", "push"].includes(conflict.source)) {
      fail(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "프로그램 충돌의 원본 방향을 확인할 수 없습니다.");
    }
    if (conflict.storeId !== undefined && storeIdOf(conflict) !== storeId) {
      fail(DEVICE_SYNC_ERROR_CODES.STORE_NOT_ALLOWED, "다른 매장의 프로그램 충돌은 처리할 수 없습니다.");
    }
    const recordId = String(conflict.recordId ?? "");
    if (!String(conflict.realmId ?? "").startsWith("demo-")) {
      fail(DEVICE_SYNC_ERROR_CODES.INVALID_REALM, "프로그램 충돌의 합성 동기화 영역을 확인할 수 없습니다.");
    }
    const program = await requestToPromise(programStore.get(recordId));
    if (!program) fail(DEVICE_SYNC_ERROR_CODES.OPERATION_NOT_FOUND, "현재 로컬 프로그램을 찾을 수 없습니다.");
    if (program.revision !== expectedLocalRevision) {
      fail(DEVICE_SYNC_ERROR_CODES.INVALID_REVISION, "확인한 뒤 로컬 프로그램이 변경되었습니다. 최신 내용을 보고 다시 선택해 주세요.");
    }
    const localAtConflict = assertProgramSnapshot(localSnapshot(conflict), recordId, storeId);
    const recoveryAbsent = conflict.type === "previous_pc_program_review_required" && conflict.source === "push"
      && conflict.currentPayload === null && conflict.currentRecordRevision === 0 && conflict.currentServerSeq === 0;
    if (recoveryAbsent) {
      const syncState = await requestToPromise(transaction.objectStore(STORE_NAMES.syncState).get(DEVICE_SYNC_STATE_ID));
      const original = await requestToPromise(operationStore.get(conflict.operationId));
      if (!syncState?.recoveryRegistrationId || syncState.deviceId !== currentDeviceId || syncState.realmId !== conflict.realmId
        || original?.previousAuthorityRegistrationId !== syncState.recoveryRegistrationId || !program.authorityRecoveryPending) {
        fail("AUTH_SUPERSEDED", "현재 PC에서 확인한 프로그램 비교인지 다시 확인해주세요.");
      }
      if (choice !== "keepLocal") fail(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "현재 PC에 없는 프로그램입니다. 이 기기 내용을 확인해 등록해주세요.");
    }
    const hubAtConflict = recoveryAbsent ? null : assertProgramSnapshot(hubSnapshot(conflict), recordId, storeId);
    assertProgramSnapshot(program, recordId, storeId);
    const review = buildProgramConflictReview(conflict, program);
    if (comparisonSignature !== undefined && comparisonSignature !== review.signature) {
      fail(DEVICE_SYNC_ERROR_CODES.INVALID_REVISION, "비교한 내용이 변경되었습니다. 최신 항목을 보고 다시 선택해주세요.");
    }
    // New reviewed submissions are tied to the current PC/device registration.
    // Legacy whole-record callers retain their existing compatibility contract.
    if (comparisonSignature !== undefined) {
      const syncState = await requestToPromise(transaction.objectStore(STORE_NAMES.syncState).get(DEVICE_SYNC_STATE_ID));
      if (syncState?.realmId !== conflict.realmId || syncState.deviceId !== currentDeviceId) {
        fail("AUTH_SUPERSEDED", "연결된 PC가 바뀌었습니다. 현재 PC 내용을 다시 확인해주세요.");
      }
    }
    const baseRevision = conflict.currentRecordRevision;
    if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) {
      fail(DEVICE_SYNC_ERROR_CODES.INVALID_REVISION, "PC 허브의 기준 버전을 확인할 수 없습니다.");
    }
    const allConflicts = await requestToPromise(conflictStore.getAll());
    const relatedConflicts = allConflicts.filter((entry) => (
      entry.status === "open" && sameConflictRecord(entry, conflict)
      && storeIdOf(localSnapshot(entry)) === storeId
      && (hubSnapshot(entry) ? storeIdOf(hubSnapshot(entry)) === storeId
        : entry.id === conflict.id && recoveryAbsent)
    ));
    if (relatedConflicts.some((entry) => Number(entry.currentRecordRevision) > baseRevision
      || Number(entry.currentServerSeq) > Number(conflict.currentServerSeq))) {
      fail(DEVICE_SYNC_ERROR_CODES.INVALID_REVISION, "더 최신 PC 프로그램 충돌이 있습니다. 최신 충돌을 확인해 주세요.");
    }
    const operations = (await requestToPromise(operationStore.getAll())).filter((entry) => (
      sameConflictRecord(entry, conflict) && storeIdOf(entry.payload) === storeId
      && SUPERSEDED_OPERATION_STATUSES.has(entry.status) && !entry.resolvedAt
    ));
    const allOutbox = await requestToPromise(outboxStore.getAll());
    const nextOutboxId = makeSyncOutboxId(STORE_NAMES.programs, recordId);
    if (allOutbox.some((entry) => entry.id === nextOutboxId && storeIdOf(entry) !== storeId)) {
      fail(DEVICE_SYNC_ERROR_CODES.STORE_NOT_ALLOWED, "다른 매장의 대기 기록을 덮을 수 없습니다.");
    }
    const oldOutbox = allOutbox.filter((entry) => (
      entry.storeName === STORE_NAMES.programs && entry.recordId === recordId
      && storeIdOf(entry) === storeId && SUPERSEDED_OUTBOX_STATUSES.has(entry.status)
    ));
    const selected = choice === "selectFields" ? selectProgramConflictFields(review, program, hubAtConflict, fieldChoices)
      : choice === "keepLocal" ? program : hubAtConflict;
    if (comparisonSignature !== undefined && !selected.deletedAt) {
      if (typeof selected.name !== "string" || !selected.name.trim()) {
        fail(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "이름이 있는 프로그램 원본을 선택해주세요.");
      }
      for (const [field, label] of [["duration", "관리 시간"], ["price", "가격"], ["sessions", "횟수"]]) {
        if (field === "sessions" && selected[field] === undefined) continue; // Legacy optional field.
        if (!Number.isFinite(selected[field]) || selected[field] < 0) {
          fail(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, `${label}이 올바른 원본을 선택해주세요. 현재 값은 변경하지 않았습니다.`);
        }
      }
      if (selected.tags !== undefined && (!Array.isArray(selected.tags) || selected.tags.some(tag => typeof tag !== "string"))) {
        fail(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "태그 형식을 확인할 수 없습니다. 다른 원본을 선택해주세요.");
      }
    }
    const nextRevision = Math.max(
      expectedLocalRevision, baseRevision,
      Number.isSafeInteger(selected.revision) ? selected.revision : 0,
    ) + 1;
    if (!Number.isSafeInteger(nextRevision)) {
      fail(DEVICE_SYNC_ERROR_CODES.INVALID_REVISION, "프로그램 버전 범위를 확인할 수 없습니다.");
    }
    const resolved = {
      ...structuredClone(selected),
      // Same empty-tag default as an ordinary program save; old snapshots can
      // omit it, but catalog rendering expects an array. Originals stay intact.
      ...(comparisonSignature !== undefined && selected.tags === undefined ? { tags: [] } : {}),
      id: recordId,
      storeId,
      revision: nextRevision,
      hubRecordRevision: baseRevision,
      authorityRecoveryPending: false,
      syncedRecordRevision: baseRevision,
      updatedAt: timestamp,
      deviceId: currentDeviceId,
    };
    const resolution = {
      resolutionOfConflictId: conflict.id,
      resolutionChoice: choice,
      ...(choice === "selectFields" ? { resolutionFieldChoices: structuredClone(fieldChoices) } : {}),
      resolutionReason: reasonText,
      resolutionBaseRevision: baseRevision,
      resolutionLocalRevision: nextRevision,
      resolvedByStaffId: actor.id,
      resolvedByDeviceId: currentDeviceId,
      resolvedAtLocal: timestamp,
    };
    const audit = {
      localPayloadAtConflict: structuredClone(localAtConflict),
      hubPayloadAtConflict: structuredClone(hubAtConflict),
      localPayloadAtDecision: structuredClone(program),
      selectedPayload: structuredClone(resolved),
      supersededOutbox: structuredClone(oldOutbox),
      supersededOperationIds: operations.map((entry) => entry.operationId),
    };

    // A logout/role change while reading must abort the same atomic transaction.
    assertCurrentActor?.();
    await requestToPromise(programStore.put(resolved));
    for (const operation of operations) {
      await requestToPromise(operationStore.put({
        ...operation,
        status: "rejected",
        retryable: false,
        nextAttemptAt: null,
        lastErrorCode: RESOLVED_ERROR_CODE,
        resolvedAt: timestamp,
        updatedAtLocal: timestamp,
        ...resolution,
      }));
    }
    for (const record of oldOutbox) {
      if (record.id === nextOutboxId) continue;
      await requestToPromise(outboxStore.put({
        ...record,
        status: "rejected",
        automaticTransmissionAllowed: false,
        transmissionBlockedReason: RESOLVED_ERROR_CODE,
        resolvedAt: timestamp,
        updatedAt: timestamp,
        ...resolution,
      }));
    }
    await enqueue(transaction, {
      storeName: STORE_NAMES.programs,
      record: resolved,
      operation: resolved.deletedAt ? "delete" : "update",
      now: timestamp,
      deviceId: currentDeviceId,
      actor,
    });
    const queued = await requestToPromise(outboxStore.get(nextOutboxId));
    await requestToPromise(outboxStore.put({ ...queued, baseRevision, ...resolution }));
    for (const entry of relatedConflicts) {
      await requestToPromise(conflictStore.put({
        ...entry,
        status: "resolved",
        ...resolution,
        resolutionAudit: structuredClone(audit),
        updatedAtLocal: timestamp,
      }));
    }
    assertCurrentActor?.();
    await completed;
    return { conflictId: conflict.id, choice, program: resolved, payload: resolved, baseRevision, resolvedConflictIds: relatedConflicts.map((entry) => entry.id) };
  } catch (error) {
    try { transaction.abort(); } catch { /* It may already have aborted after a failed request. */ }
    await completed.catch(() => undefined);
    throw error;
  }
}
