import { CUSTOMER_GENERAL_INFORMATION_KIND, customerGeneralInformationTargetField, hasCustomerGeneralInformationField } from "../domain/customerDataRequestGeneralInformation.js";
import { isCustomerHeadquartersRequestMemoTarget, isCustomerHeadquartersRequestRevision } from "../domain/customerHeadquartersRequestDraft.js";
import { DEFAULT_STORE_ID, STORE_NAMES } from "../domain/clinic.js";
import { CAPTION_REVIEW_SCOPE } from "../domain/liveCaption.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { customerDataRequestReplayFingerprint, customerDataRequestValueHash } from "../domain/customerDataRequestFingerprint.js";
import { summarizeCustomerDataRequestPcAreas } from "../domain/customerDataRequestAreaSummary.js";
import {
  CUSTOMER_DATA_REQUEST_CLEANUP_SCHEMA,
  normalizeCleanupRequest,
  redactCustomerDataRequestHistoryPayload,
  redactCustomerDataRequestMemoValue,
  redactCustomerDataRequestRecord,
} from "../domain/customerDataRequestCleanup.js";
import {
  customerDataRequestMemoHashPayload,
  requireCustomerDataRequestDirector,
  customerDataRequestRecordHashPayload,
  stableHash,
} from "../domain/customerDataRequestLedger.js";
import { redactWithTargets } from "./customerDataRequestWriteGuard.js";
import { DEVICE_SYNC_STATE_ID } from "./deviceSyncDb.js";
import { abortTransaction, requestToPromise, transactionDone } from "./clinicDb.js";
import { makeCustomerWorkspaceMetaId } from "./customerWorkspaceSync.js";
import { assertLocalCustomerDeletionSource } from './customerDataRequestDb.js';
import { assertStrictTransaction } from './durableTransactions.js';
import { writeEditReceipt } from './storageEditReceipt.js';
import { unlinkDeletedCustomerFromVisitGroups } from './customerVisitGroupDb.js';
import { prepareBookingErasure, eraseBookingPreviews } from './bookingPreviews.js';

export const CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_SCHEMA = "customer-data-request-local-cleanup-v1";
const LOCAL_SYNC_COPY_CLEANUP_VERSION = 5;

export class CustomerDataRequestLocalCleanupError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "CustomerDataRequestLocalCleanupError";
    this.code = code;
    this.details = details;
  }
}

export const CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES = Object.freeze({
  AUTH_CHANGED: "CUSTOMER_DATA_REQUEST_LOCAL_AUTH_CHANGED",
  INVALID_RECEIPT: "CUSTOMER_DATA_REQUEST_LOCAL_RECEIPT_INVALID",
  TARGET_STALE: "CUSTOMER_DATA_REQUEST_LOCAL_TARGET_STALE",
  REQUEST_NOT_FOUND: "CUSTOMER_DATA_REQUEST_LOCAL_REQUEST_NOT_FOUND",
  REQUEST_REUSED: "CUSTOMER_DATA_REQUEST_LOCAL_REQUEST_REUSED",
});

const WORKSPACE_COLLECTION_BY_STORE = Object.freeze({
  [STORE_NAMES.visits]: "visits",
  [STORE_NAMES.intakes]: "intakes",
  [STORE_NAMES.careRecords]: "careRecords",
  [STORE_NAMES.chartSessions]: "chartSessions",
  [STORE_NAMES.returnCheckIns]: "returnCheckIns",
  [STORE_NAMES.careEpisodes]: "careEpisodes",
  [STORE_NAMES.careEpisodeEvents]: "careEpisodeEvents",
  [STORE_NAMES.sharedNotes]: "sharedNotes",
  [STORE_NAMES.sharedNoteEvents]: "sharedNoteEvents",
});

const LOCAL_TARGET_STORES = Object.freeze([
  STORE_NAMES.customers,
  STORE_NAMES.visits,
  STORE_NAMES.intakes,
  STORE_NAMES.careRecords,
  STORE_NAMES.chartSessions,
  STORE_NAMES.returnCheckIns,
  STORE_NAMES.careEpisodes,
  STORE_NAMES.careEpisodeEvents,
  STORE_NAMES.sharedNotes,
  STORE_NAMES.sharedNoteEvents,
  STORE_NAMES.salesProposals,
  STORE_NAMES.salesLedgerEntries,
  STORE_NAMES.benefitLedgerEntries,
  STORE_NAMES.syncMeta,
]);

const TRANSACTION_STORES = Object.freeze([...new Set([
  ...LOCAL_TARGET_STORES,
  STORE_NAMES.customerDataRequests,
  STORE_NAMES.syncMeta,
  STORE_NAMES.syncOperations,
  STORE_NAMES.syncOutbox,
  STORE_NAMES.syncConflicts,
  STORE_NAMES.syncState,
])]);

const SYNC_PAYLOAD_FIELDS = Object.freeze([
  "payload",
  "commonBasePayload",
  "proposedPayload",
  "currentPayload",
  "selectedPayload",
  "basePayload",
  "originalLocalPayload",
  "latestLocalPayload",
  "latestHubPayload",
  "localPayload",
  "hubPayload",
]);

function fail(code, message, details = {}) {
  throw new CustomerDataRequestLocalCleanupError(code, message, details);
}

export async function applyCustomerDataRequestLocalReceipt(db, { request, receipt } = {}, context = {}) {
  const normalizedRequest = normalizeCleanupRequest(request);
  const normalizedReceipt = normalizeReceipt(receipt);
  assertReceiptMatchesRequest(normalizedRequest, normalizedReceipt);
  return applyPreparedCustomerCleanup(db, normalizedRequest, normalizedReceipt, context, false);
}

export async function applyLocalCustomerDeletion(db, request, context) {
  const normalizedRequest = normalizeCleanupRequest(request);
  requireCustomerDataRequestDirector(context.actor);
  if (normalizedRequest.scope.kind !== 'all_customer' || !['desktop_client', 'windows_tablet'].includes(context.deviceKind)
    || typeof context.assertCurrent !== 'function' || !context.localDeletionSourceSignature || !context.deviceId)
    fail(CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES.AUTH_CHANGED, '현재 매장 PC의 관리자로 고객 삭제를 확인해주세요.');
  const localPlan = { processedTargets: normalizedRequest.targets, pendingTargets: [] };
  return applyPreparedCustomerCleanup(db, normalizedRequest, localPlan, context, true);
}

async function applyPreparedCustomerCleanup(db, normalizedRequest, normalizedReceipt, context, localOnly) {
  const runtime = normalizeRuntimeContext(context, normalizedRequest.storeId);
  if (normalizedRequest.targets.some(target => target.storeName === STORE_NAMES.syncMeta)) {
    const identity = requireCustomerDataRequestDirector(context.actor);
    if (identity.storeId !== normalizedRequest.storeId || typeof context.assertCurrent !== "function")
      fail(CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES.AUTH_CHANGED, "현재 매장관리자로 로컬 문의 메모를 정리해주세요.");
  }
  runtime.assertCurrent?.();

  const readTx = db.transaction(LOCAL_TARGET_STORES, "readonly");
  const readDone = transactionDone(readTx);
  let prepared;
  let bookingErasure;
  try {
    const model = await readLocalModel(readTx, normalizedRequest.customerId, normalizedRequest.storeId);
    prepared = await prepareLocalTargets(normalizedRequest, normalizedReceipt, model, runtime);
    await readDone;
    if (normalizedRequest.scope.kind === "all_customer") {
      bookingErasure = await prepareBookingErasure(db,normalizedRequest.storeId,model.rowsByStore.get(STORE_NAMES.customers)[0]);
      runtime.assertCurrent?.();
    }
  } catch (error) {
    throw error;
  }

  const tx = db.transaction([...TRANSACTION_STORES, ...(localOnly ? [STORE_NAMES.bundlePurchases] : [])], "readwrite", localOnly ? { durability: 'strict' } : undefined);
  let completedSettled = false;
  const completed = transactionDone(tx).finally(() => { completedSettled = true; });
  try {
    runtime.assertCurrent?.();
    if (localOnly) assertStrictTransaction(tx);
    await assertExpectedSyncProfile(tx, runtime.expectedSyncProfile);
    const cleanupStore = tx.objectStore(STORE_NAMES.syncMeta);
    const cleanupMetaId = makeLocalCleanupMetaId(normalizedRequest.requestId);
    const existingCleanup = await requestToPromise(cleanupStore.get(cleanupMetaId));
    if (existingCleanup && !existingCleanup.deletedAt) {
      if (existingCleanup.targetHash !== normalizedRequest.targetHash || existingCleanup.requestHash !== normalizedRequest.requestHash) {
        fail(CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES.REQUEST_REUSED, "같은 고객정보 요청 처리 근거가 다른 대상으로 저장되어 있습니다.", { requestId: normalizedRequest.requestId });
      }
      if (existingCleanup.state === "applied" && (localOnly || existingCleanup.summary?.source !== 'pc-local-deletion' || existingCleanup.summary?.pcHubReceipt)) {
        if (localOnly) {
          const result = { ...clone(existingCleanup.summary), idempotent: true };
          writeEditReceipt(tx, context.storageReceipt, result);
          await completed; return result;
        }
        const upgraded = await maybeUpgradeAppliedLocalSyncCopies(tx, existingCleanup, normalizedRequest, normalizedReceipt, runtime);
        if (upgraded) {
          await completed;
          return { ...clone(upgraded.summary), idempotent: true, upgradedLocalCopies: true };
        }
        await completed;
        return { ...clone(existingCleanup.summary), idempotent: true };
      }
    }

    const requestStore = tx.objectStore(STORE_NAMES.customerDataRequests);
    const storedRequestRow = await requestToPromise(requestStore.get(normalizedRequest.requestId));
    const requestRow = storedRequestRow && !storedRequestRow.deletedAt
      ? storedRequestRow
      : localRequestRowForAuthenticatedSync(normalizedRequest, runtime);
    if (!requestRow) {
      fail(CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES.REQUEST_NOT_FOUND, "접수된 고객정보 요청을 찾을 수 없습니다.", { requestId: normalizedRequest.requestId });
    }
    if (localOnly) await assertLocalCustomerDeletionSource(tx, normalizedRequest, context, context.localDeletionSourceSignature);
    if (
      requestRow.requestHash !== normalizedRequest.requestHash
      || requestRow.targetHash !== normalizedRequest.targetHash
      || requestRow.customerId !== normalizedRequest.customerId
      || requestRow.storeId !== normalizedRequest.storeId
    ) {
      fail(CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES.REQUEST_REUSED, "접수된 고객정보 요청 근거와 처리 영수증이 일치하지 않습니다.", { requestId: normalizedRequest.requestId });
    }

    const previousProcessedTargets = ['partial', 'applied'].includes(existingCleanup?.state) ? (existingCleanup.summary?.processedTargets ?? []) : [];
    const previousProcessedKeys = new Set(previousProcessedTargets.map(targetKey));
    const processedTargets = previousProcessedTargets.map(clone);
    const pendingTargets = prepared.pendingTargets.filter(target => !previousProcessedKeys.has(targetKey(target))).map(clone);
    const readyWrites = [];
    const processedAt = runtime.now;
    for (const target of prepared.absentTargets) {
      if (previousProcessedKeys.has(targetKey(target))) continue;
      const current = await readLocalTargetInTransaction(tx, target, normalizedRequest);
      if (current.record || current.conflict) {
        pendingTargets.push(pendingTarget(target, "local_changed"));
        continue;
      }
      processedTargets.push(publicTarget(target));
    }
    for (const item of prepared.readyTargets) {
      if (previousProcessedKeys.has(targetKey(item.target))) continue;
      const current = await readLocalTargetInTransaction(tx, item.target, normalizedRequest);
      if (!current.record || canonicalizeJson(current.record) !== item.sourceCanonical) {
        pendingTargets.push(pendingTarget(item.target, "local_changed"));
        continue;
      }
      readyWrites.push(item);
      processedTargets.push(publicTarget(item.target));
    }
    runtime.assertCurrent?.();
    if (localOnly && pendingTargets.length) fail(CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES.TARGET_STALE,
      '삭제 대상 일부가 바뀌었습니다. 어느 원문도 지우지 않았습니다.');
    const mergedWrites = new Map();
    for (const item of readyWrites) {
      const key = `${item.target.storeName}:${item.target.recordId}`, prior = mergedWrites.get(key);
      const record = prior ? redactedLocalRecord(item.target, prior.redacted, normalizedRequest, runtime) : item.redacted;
      mergedWrites.set(key, { ...item, redacted: record, linkedRedactions: [...(prior?.linkedRedactions ?? []), ...item.linkedRedactions] });
    }
    for (const item of mergedWrites.values()) writeRedactedLocalTarget(tx, item, normalizedRequest, runtime, processedAt);
    if (bookingErasure && !pendingTargets.length)
      await eraseBookingPreviews(cleanupStore,normalizedRequest.storeId,bookingErasure,processedAt);
    if (normalizedRequest.scope.kind === 'all_customer' && !pendingTargets.length)
      await unlinkDeletedCustomerFromVisitGroups(cleanupStore, {
        storeId: normalizedRequest.storeId, customerId: normalizedRequest.customerId, processedAt, actorId: runtime.actorId,
      });
    // The phone index key itself contains the selected value. Remove only the
    // exact confirmed customer's index; a shared number owned by another
    // customer and unmatched historical indexes remain available for review.
    for (const item of readyWrites.filter(item => item.target.storeName === STORE_NAMES.customers && (item.target.field === "phone" || !item.target.field))) {
      const phone = String(item.record.phoneNormalized ?? item.record.phone ?? "").replace(/\D/g, "");
      const id = `customer-phone:${phone}`, index = await requestToPromise(cleanupStore.get(id));
      if (phone && index?.customerId === normalizedRequest.customerId && index.phoneNormalized === phone) cleanupStore.delete(id);
    }
    if (!storedRequestRow && runtime.source === "authenticated-sync") requestStore.put(requestRow);

    const syncResult = await redactSyncCopiesInTransaction(tx, normalizedRequest, {
      actorId: runtime.actorId,
      deviceId: runtime.deviceId,
      now: processedAt,
      receipt: normalizedReceipt,
      processedTargets,
    });
    runtime.assertCurrent?.();
    const state = pendingTargets.length ? "partial" : "applied";
    const summary = {
      schema: CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_SCHEMA,
      state,
      indexedDbState: state,
      syncCopiesState: syncResult.changedCount ? "redacted_projection" : "no_local_copies",
      localSyncCopyCleanupVersion: LOCAL_SYNC_COPY_CLEANUP_VERSION,
      requiresRecheck: pendingTargets.length > 0,
      requestId: normalizedRequest.requestId,
      storeId: normalizedRequest.storeId,
      customerId: normalizedRequest.customerId,
      targetHash: normalizedRequest.targetHash,
      requestHash: normalizedRequest.requestHash,
      processedAt,
      processedTargets,
      processedRequestTargets: processedTargets,
      pendingTargets,
      processedCount: processedTargets.length,
      pendingCount: pendingTargets.length,
      syncCopies: syncResult,
      source: localOnly ? 'pc-local-deletion' : 'pc-hub-receipt',
      ...(!localOnly ? { pcHubReceipt: requestRow.result?.pcHubReceipt ?? publicReceipt(normalizedReceipt) } : {}),
    };

    cleanupStore.put({
      id: cleanupMetaId,
      kind: "customer-data-request-local-cleanup",
      schema: CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_SCHEMA,
      requestId: normalizedRequest.requestId,
      storeId: normalizedRequest.storeId,
      customerId: normalizedRequest.customerId,
      targetHash: normalizedRequest.targetHash,
      requestHash: normalizedRequest.requestHash,
      state,
      summary,
      createdAt: processedAt,
      updatedAt: processedAt,
      realmId: runtime.realmId,
      deviceId: runtime.deviceId,
    });
    const localAreas = summarizeCustomerDataRequestPcAreas(normalizedRequest, summary,
      requestRow.result?.localBenefitCleanup, requestRow.result?.localSalesCleanup);
    tx.objectStore(STORE_NAMES.customerDataRequests).put({
      ...requestRow,
      state: requestRow.state === "received" ? "pending" : requestRow.state,
      updatedAt: processedAt,
      result: {
        ...(requestRow.result ?? {}),
        localStoreState: "pending",
        indexedDbState: localAreas.pendingCount ? "partial" : "applied",
        indexedDbAreaSummary: localAreas,
        connectedDeviceState: requestRow.result?.connectedDeviceState ?? "unverified",
        localCleanup: {
          schema: CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_SCHEMA,
          state,
          processedAt,
          processedCount: processedTargets.length,
          pendingCount: pendingTargets.length,
          requiresRecheck: pendingTargets.length > 0,
          ...(!localOnly ? { pcHubReceipt: publicReceipt(normalizedReceipt) } : {}),
        },
        ...(!localOnly ? { pcHubReceipt: requestRow.result?.pcHubReceipt ?? publicReceipt(normalizedReceipt) } : {}),
      },
    });
    if (localOnly) writeEditReceipt(tx, context.storageReceipt, { ...summary, idempotent: false });
    await completed;
    return { ...summary, idempotent: false };
  } catch (error) {
    if (!completedSettled) await abortTransaction(tx).catch(() => undefined);
    throw error;
  }
}

async function maybeUpgradeAppliedLocalSyncCopies(tx, existingCleanup, request, receipt, runtime) {
  const summary = existingCleanup.summary ?? {};
  if (summary.localSyncCopyCleanupVersion === LOCAL_SYNC_COPY_CLEANUP_VERSION) return null;
  const processedTargets = restoreProcessedTargets(summary.processedRequestTargets ?? summary.processedTargets ?? [], request.targets);
  const processedAt = runtime.now;
  const syncResult = await redactSyncCopiesInTransaction(tx, request, {
    actorId: runtime.actorId,
    deviceId: runtime.deviceId,
    now: processedAt,
    receipt,
    processedTargets,
    localCopiesOnly: true,
  });
  runtime.assertCurrent?.();
  const upgradedSummary = {
    ...clone(summary),
    schema: CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_SCHEMA,
    state: "applied",
    indexedDbState: "applied",
    syncCopiesState: syncResult.changedCount ? "redacted_projection" : (summary.syncCopiesState ?? "no_local_copies"),
    localSyncCopyCleanupVersion: LOCAL_SYNC_COPY_CLEANUP_VERSION,
    processedTargets,
    processedRequestTargets: processedTargets,
    syncCopies: syncResult.changedCount ? syncResult : summary.syncCopies,
    processedAt: summary.processedAt ?? processedAt,
  };
  tx.objectStore(STORE_NAMES.syncMeta).put({
    ...existingCleanup,
    summary: upgradedSummary,
    updatedAt: processedAt,
  });
  return { summary: upgradedSummary };
}

function restoreProcessedTargets(processedTargets, requestTargets) {
  const byKey = new Map(requestTargets.map((target) => [targetKey(target), target]));
  return processedTargets.map((target) => {
    const requestTarget = byKey.get(targetKey(target)) ?? {};
    return {
      ...clone(requestTarget),
      ...clone(target),
      kind: target.kind ?? requestTarget.kind ?? target.storeName,
      hash: target.hash ?? requestTarget.hash ?? null,
      revision: Number.isFinite(Number(target.revision)) ? Number(target.revision)
        : Number.isFinite(Number(requestTarget.revision)) ? Number(requestTarget.revision)
          : null,
    };
  });
}

export function makeLocalCleanupMetaId(requestId) {
  return `customer-data-request-local-cleanup:${String(requestId ?? "").trim()}`;
}

async function readLocalModel(tx, customerId, storeId) {
  const model = { storeId, customerId, rowsByStore: new Map() };
  for (const storeName of LOCAL_TARGET_STORES) {
    const rows = await requestToPromise(tx.objectStore(storeName).getAll());
    model.rowsByStore.set(storeName, rows.filter((row) => belongsToCustomer(row, storeName, customerId, storeId)));
  }
  return model;
}

async function prepareLocalTargets(request, receipt, model, runtime) {
  const readyTargets = [];
  const pendingTargets = [];
  const absentTargets = [];
  const processedKeys = new Set(receipt.processedTargets.map(targetKey));
  // A verified whole-customer deletion also covers older copies of that same
  // identity. Selected-record cleanup and same/newer revisions keep their fence.
  const supersededCopies = request.scope.kind === 'all_customer'
    && runtime.source === 'authenticated-sync'
    && runtime.realmId && runtime.expectedSyncProfile?.realmId === runtime.realmId
    && receipt.status === 'processed' && receipt.pendingTargets.length === 0
    && request.targets.some(target => target.storeName === STORE_NAMES.customers
      && target.recordId === request.customerId && !target.field && processedKeys.has(targetKey(target)));
  for (const target of request.targets) {
    // This metadata is owned only by this DB and was never sent as a customer
    // workspace body. Accept its exact explicit pending/not_in_workspace proof
    // for local processing; keep the PC receipt and remote result unchanged.
    const localMemo = isCustomerHeadquartersRequestMemoTarget(target, request);
    const localOnly = localMemo
      && receipt.pendingTargets.some(item => targetKey(item) === targetKey(target) && item.hash === target.hash && item.reason === "not_in_workspace");
    if (!processedKeys.has(targetKey(target)) && !localOnly) {
      if (localMemo) pendingTargets.push(pendingTarget(target, "local_receipt_unverified"));
      continue;
    }
    const record = localRecordForTarget(model, target);
    if (!record) {
      absentTargets.push(target);
      continue;
    }
    const relatedEvents = relatedEventsForTarget(model, target);
    const currentHash = await hashLocalTarget(target, record, model.storeId, relatedEvents);
    const superseded = supersededCopies && !record.dataRequestRedacted
      && Number.isSafeInteger(record.revision) && record.revision >= 0
      && Number.isSafeInteger(target.revision) && record.revision < target.revision;
    if (currentHash !== target.hash && !superseded) {
      pendingTargets.push({ ...pendingTarget(target, "local_changed"), currentHash });
      continue;
    }
    readyTargets.push({
      target,
      record,
      relatedEvents,
      redacted: redactedLocalRecord(target, superseded ? { ...record, revision: target.revision } : record, request, runtime),
      linkedRedactions: linkedRedactions(target, relatedEvents, request, runtime),
      sourceCanonical: canonicalizeJson(record),
    });
  }
  return { readyTargets, absentTargets, pendingTargets };
}

function readLocalTargetInTransaction(tx, target, request) {
  const storeName = target.storeName;
  const store = tx.objectStore(storeName);
  return requestToPromise(store.get(target.recordId)).then((record) => {
    if (record && storeName === STORE_NAMES.syncMeta && !belongsToCustomer(record, storeName, request.customerId, request.storeId))
      return { record: null, conflict: true };
    if (!record || !belongsToCustomer(record, storeName, request.customerId, request.storeId)) return { record: null };
    return { record };
  });
}

function writeRedactedLocalTarget(tx, item, request, runtime, processedAt) {
  const store = tx.objectStore(item.target.storeName);
  store.put({ ...item.redacted, dataRequestLocalCleanup: localTargetMeta(item.target, request, runtime, processedAt) });
  for (const linked of item.linkedRedactions) tx.objectStore(linked.storeName).put(linked.record);
}

function redactedLocalRecord(target, record, request, runtime) {
  const context = cleanupContext(target, request, runtime);
  if (target.field) return redactCustomerDataRequestMemoValue(record, target, context);
  return redactCustomerDataRequestRecord(record, target, context);
}

function linkedRedactions(target, events, request, runtime) {
  const context = cleanupContext(target, request, runtime);
  if (target.storeName === STORE_NAMES.sharedNotes && target.field === "text") {
    return events.map((event) => ({
      storeName: STORE_NAMES.sharedNoteEvents,
      record: {
        ...event,
        ...(Object.prototype.hasOwnProperty.call(event, "text") ? { text: null } : {}),
        textSnapshot: null,
        categorySnapshot: null,
        revision: nextRevision(event.revision),
        updatedAt: context.processedAt,
        requestFingerprint: typeof event.requestFingerprint === "string" ? customerDataRequestReplayFingerprint(event.requestFingerprint) : event.requestFingerprint,
        dataRequestRedactions: [...(Array.isArray(event.dataRequestRedactions) ? event.dataRequestRedactions : []), {
          schema: CUSTOMER_DATA_REQUEST_CLEANUP_SCHEMA,
          requestId: request.requestId,
          targetHash: request.targetHash,
          originalHash: target.hash,
          storeName: STORE_NAMES.sharedNoteEvents,
          recordId: String(event.id),
          field: "textSnapshot",
          linkedRecordId: target.recordId,
          processedAt: context.processedAt,
          actorId: context.actorId,
          deviceId: context.deviceId,
        }],
      },
    }));
  }

  return [];
}

async function redactSyncCopiesInTransaction(tx, request, context) {
  let changedCount = 0;
  const processedAt = isoStamp(context.now);
  const syncContext = { actorId: context.actorId ?? null, deviceId: context.deviceId ?? null, now: processedAt };
  const metaStore = tx.objectStore(STORE_NAMES.syncMeta);
  changedCount += await redactStoredReplayFingerprints(tx, request, context.processedTargets ?? request.targets);
  const workspaceMetaId = makeCustomerWorkspaceMetaId(request.customerId);
  const workspaceMeta = await requestToPromise(metaStore.get(workspaceMetaId));
  if (workspaceMeta?.commonBasePayload && !syncRowIsAfterReceipt(workspaceMeta, context.receipt)) {
    const projection = redactWorkspacePayload(request, workspaceMeta.commonBasePayload, syncContext);
    if (projection.changed) {
      changedCount += 1;
      metaStore.put({
        ...workspaceMeta,
        commonBasePayload: makeRedactedProjection({ request, receipt: context.receipt, kind: "syncMeta.commonBasePayload", original: workspaceMeta.commonBasePayload, projection: projection.payload, processedAt }),
        commonBaseSource: "customer_data_request_redacted_projection",
        commonBaseOriginalPayloadHash: workspaceMeta.commonBasePayloadHash ?? null,
        commonBasePayloadHash: `customer-data-request-redacted:${request.requestId}:${request.targetHash}`,
        customerDataRequestCleanupPending: true,
        customerDataRequestCleanupRequestId: request.requestId,
        updatedAt: processedAt,
      });
    }
  }
  changedCount += await redactLocalSyncMetaCopies(tx, request, context.processedTargets ?? request.targets, syncContext, processedAt);
  changedCount += await redactStorePayloads(tx, STORE_NAMES.syncOutbox, request, context, processedAt);
  changedCount += await redactStorePayloads(tx, STORE_NAMES.syncOperations, request, context, processedAt);
  changedCount += await redactStorePayloads(tx, STORE_NAMES.syncConflicts, request, context, processedAt);
  return { changedCount };
}

async function redactStoredReplayFingerprints(tx, request, targets) {
  let changed = 0;
  const noteIds = new Set(), episodeIds = new Set(), checkInIntents = new Set();
  const scrub = (storeName, record) => {
    if (typeof record?.requestFingerprint !== "string") return;
    const fingerprint = customerDataRequestReplayFingerprint(record.requestFingerprint);
    if (fingerprint === record.requestFingerprint) return;
    tx.objectStore(storeName).put({ ...record, requestFingerprint: fingerprint });
    changed += 1;
  };
  for (const target of targets) {
    const { record } = await readLocalTargetInTransaction(tx, target, request);
    if (record) scrub(target.storeName, record);
    if (target.storeName === STORE_NAMES.sharedNotes && target.field === "text") noteIds.add(target.recordId);
    if (target.storeName === STORE_NAMES.careEpisodes && (target.field === "goals" || target.field === "bodyAreas")) episodeIds.add(target.recordId);
    if (target.storeName === STORE_NAMES.returnCheckIns && record?.intentId) checkInIntents.add(String(record.intentId));
  }
  for (const [storeName, selected] of [
    [STORE_NAMES.sharedNoteEvents, event => noteIds.has(String(event.noteId ?? ""))],
    [STORE_NAMES.careEpisodeEvents, event => episodeIds.has(String(event.episodeId ?? "")) || checkInIntents.has(String(event.intentId ?? ""))],
  ]) {
    if (storeName === STORE_NAMES.sharedNoteEvents ? !noteIds.size : !episodeIds.size && !checkInIntents.size) continue;
    for (const event of await requestToPromise(tx.objectStore(storeName).getAll())) {
      if (belongsToCustomer(event, storeName, request.customerId, request.storeId) && selected(event)) scrub(storeName, event);
    }
  }
  return changed;
}

async function redactLocalSyncMetaCopies(tx, request, targets, context, processedAt) {
  const store = tx.objectStore(STORE_NAMES.syncMeta);
  const rows = await requestToPromise(store.getAll());
  let changed = 0;
  for (const row of rows) {
    const next = redactLocalSyncMetaRow(row, request, targets, context, processedAt);
    if (!next) continue;
    changed += 1;
    store.put(next);
  }
  return changed;
}

function redactLocalSyncMetaRow(row, request, targets, context, processedAt) {
  const id = String(row?.id ?? "");
  if (!id) return null;
  if (id.startsWith("chart-notebook:v1:") && row.value) {
    // Unapplied captions have no official chart ID in a whole-customer deletion request.
    if (request.scope.kind === 'all_customer' && Array.isArray(row.value.records) && row.value.records.length
      && id.startsWith(`chart-notebook:v1:[${JSON.stringify(CAPTION_REVIEW_SCOPE)},`)) {
      let parts = [];
      try { parts = JSON.parse(id.slice('chart-notebook:v1:'.length)); } catch {}
      const target = targets.find(item => item.storeName === STORE_NAMES.customers && item.recordId === request.customerId && !item.field);
      if (target && parts[2] === request.storeId && parts[5] === request.customerId) {
        return markLocalSyncMetaRedaction({ ...row, value: { version: 1, records: [] } }, request, [target], processedAt);
      }
    }
    const projected = redactWithTargets(row.value, targets, {
      storeName: STORE_NAMES.chartSessions,
      now: context.now,
      actorId: context.actorId,
      deviceId: context.deviceId,
    });
    if (!projected.changed) return null;
    return markLocalSyncMetaRedaction({ ...row, value: projected.value }, request, projected.redactedTargets, processedAt);
  }
  if (id.startsWith("local-edit-draft:v1:")) {
    const storeName = row.recordKind === "careRecord" ? STORE_NAMES.careRecords : row.recordKind === "chartSession" ? STORE_NAMES.chartSessions : null;
    if (!storeName || !row.recordId) return null;
    const draft = redactWithTargets(row.draft, targets, {
      storeName,
      recordId: row.recordId,
      baseRevision: row.draft?.baseRevision ?? row.draft?.expectedRevision ?? row.baseRecord?.revision ?? null,
      now: context.now,
      actorId: context.actorId,
      deviceId: context.deviceId,
    });
    const base = redactWithTargets(row.baseRecord, targets, {
      storeName,
      recordId: row.recordId,
      baseRevision: row.baseRecord?.revision ?? row.draft?.baseRevision ?? row.draft?.expectedRevision ?? null,
      now: context.now,
      actorId: context.actorId,
      deviceId: context.deviceId,
    });
    if (!draft.changed && !base.changed) return null;
    return markLocalSyncMetaRedaction({ ...row, draft: draft.value, baseRecord: base.value }, request, [...draft.redactedTargets, ...base.redactedTargets], processedAt);
  }
  if (id.startsWith("das-edit:") && row.result) {
    const inferred = inferStorageEditResultTarget(row.result, targets);
    const projected = redactWithTargets(row.result, targets, {
      storeName: inferred.storeName,
      recordId: inferred.recordId,
      baseRevision: inferred.baseRevision,
      now: context.now,
      actorId: context.actorId,
      deviceId: context.deviceId,
    });
    if (!projected.changed) return null;
    return markLocalSyncMetaRedaction({
      ...row,
      result: {
        ...projected.value,
        customerDataRequestRedacted: true,
        redactedTargets: projected.redactedTargets,
      },
    }, request, projected.redactedTargets, processedAt);
  }
  if ((request.kind === CUSTOMER_GENERAL_INFORMATION_KIND || request.scope.kind === 'all_customer')
    && (row.kind === "customer-basic-request" || id.startsWith("customer-basic-request:"))) {
    if (row.storeId !== request.storeId) return null;
    if (request.scope.kind === 'all_customer') {
      const customer = row.result?.customer;
      const target = targets.find(item => item.storeName === STORE_NAMES.customers && item.recordId === request.customerId && !item.field);
      if (!target || customer?.id !== request.customerId || (customer.storeId && customer.storeId !== request.storeId)
        || !Number.isSafeInteger(customer.revision) || customer.revision < 0 || customer.revision > target.revision) return null;
      if (customer.revision === target.revision && customerDataRequestValueHash(
        customerDataRequestRecordHashPayload(STORE_NAMES.customers, customer, { customerStoreId: request.storeId })) !== target.hash) return null;
    }
    const proofTargets = targets.map(target => ({ ...target, requestId: request.requestId, targetHash: request.targetHash }));
    const result = redactWithTargets(row.result, proofTargets, { now: context.now, actorId: context.actorId, deviceId: context.deviceId });
    if (!result.changed) return null;
    const next = { ...row, result: result.value };
    for (const field of ["original", "details"]) if (typeof row[field] === "string") {
      next[`${field}Hash`] = customerDataRequestReplayFingerprint(row[field]); delete next[field];
    }
    return markLocalSyncMetaRedaction(next, request, result.redactedTargets, processedAt);
  }
  if (row.kind === "intake-request" || id.startsWith("intake-request:")) {
    const result = row.result
      ? redactWithTargets(row.result, targets, { now: context.now, actorId: context.actorId, deviceId: context.deviceId })
      : { changed: false, value: row.result, redactedTargets: [] };
    if (request.kind === CUSTOMER_GENERAL_INFORMATION_KIND && !result.changed) return null;
    const shouldHashOriginal = typeof row.original === "string";
    if (!result.changed && !shouldHashOriginal) return null;
    const next = {
      ...row,
      result: result.value,
      originalHash: row.originalHash ?? (shouldHashOriginal ? customerDataRequestReplayFingerprint(row.original) : null),
    };
    if (shouldHashOriginal) delete next.original;
    return markLocalSyncMetaRedaction(next, request, result.redactedTargets, processedAt);
  }
  return null;
}

function markLocalSyncMetaRedaction(row, request, redactedTargets, processedAt) {
  return {
    ...row,
    customerDataRequestCleanupPending: true,
    customerDataRequestCleanupRequestId: request.requestId,
    customerDataRequestCleanupUpdatedAt: processedAt,
    customerDataRequestRedactedTargets: mergeRedactedTargets(row.customerDataRequestRedactedTargets, redactedTargets),
    updatedAt: row.updatedAt ?? processedAt,
  };
}

function mergeRedactedTargets(existing = [], next = []) {
  const out = [];
  const seen = new Set();
  for (const target of [...(Array.isArray(existing) ? existing : []), ...next]) {
    const key = targetKey(target);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clone(target));
  }
  return out;
}

function inferStorageEditResultTarget(value, targets) {
  const wrappedRecordId = value?.recordKind && value?.recordId ? value.recordId : null;
  const id = wrappedRecordId ?? value?.id ?? value?.recordId ?? value?.record?.id ?? null;
  const match = id ? targets.find((target) => target.recordId === id) : null;
  const wrappedStoreName = value?.recordKind === "careRecord" ? STORE_NAMES.careRecords : value?.recordKind === "chartSession" ? STORE_NAMES.chartSessions : null;
  return {
    storeName: wrappedStoreName ?? value?.storeName ?? value?.collectionName ?? match?.storeName ?? null,
    recordId: id ?? match?.recordId ?? null,
    baseRevision: value?.revision ?? value?.baseRevision ?? value?.draft?.baseRevision ?? value?.draft?.expectedRevision ?? value?.baseRecord?.revision ?? null,
  };
}

async function redactStorePayloads(tx, storeName, request, context, processedAt) {
  const store = tx.objectStore(storeName);
  const rows = await requestToPromise(store.getAll());
  let changed = 0;
  for (const row of rows) {
    if (syncRowIsAfterReceipt(row, context.receipt)) continue;
    const next = redactSyncRow(row, storeName, request, context, processedAt);
    if (!next) continue;
    changed += 1;
    store.put(next);
  }
  return changed;
}

function syncRowIsAfterReceipt(row, receipt) {
  const receiptRevision = Number(receipt?.recordRevision);
  if (!Number.isFinite(receiptRevision) || receiptRevision < 1) return false;
  const revisions = [row?.baseRevision, row?.commonBaseRecordRevision, row?.hubRecordRevision, row?.syncedRecordRevision]
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value));
  return revisions.some((value) => value >= receiptRevision);
}

function redactSyncRow(row, syncStoreName, request, context, processedAt) {
  let changed = false;
  const next = { ...row };
  for (const field of SYNC_PAYLOAD_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(row, field) || row[field] == null) continue;
    const projection = redactPayloadForSyncRow(row, field, request, context, processedAt);
    if (!projection.changed) continue;
    next[field] = makeRedactedProjection({ request, receipt: context.receipt, kind: `${syncStoreName}.${field}`, original: row[field], projection: projection.payload, processedAt });
    changed = true;
  }
  if (syncStoreName === STORE_NAMES.syncConflicts && Array.isArray(row.localOutboxEvidence)) {
    next.localOutboxEvidence = row.localOutboxEvidence.map(evidence => {
      if (syncRowIsAfterReceipt(evidence, context.receipt)) return evidence;
      const redacted = redactSyncRow(evidence, STORE_NAMES.syncOutbox, request, context, processedAt);
      if (redacted) changed = true;
      return redacted ?? evidence;
    });
  }
  if (row.storeName === STORE_NAMES.customerWorkspaces && row.recordId === request.customerId
    && (!row.storeId || row.storeId === request.storeId)) {
    for (const field of ['currentPayloadCanonical', 'comparisonSignature']) {
      if (typeof row[field] !== 'string') continue;
      const fingerprint = customerDataRequestReplayFingerprint(row[field]);
      if (fingerprint !== row[field]) { next[field] = fingerprint; changed = true; }
    }
  }
  if (!changed) return null;
  next.customerDataRequestCleanupPending = true;
  next.customerDataRequestCleanupRequestId = request.requestId;
  next.customerDataRequestCleanupUpdatedAt = processedAt;
  if (syncStoreName === STORE_NAMES.syncOutbox) {
    next.automaticTransmissionAllowed = false;
    next.transmissionBlockedReason = "customer_data_request_cleanup_pending";
    if (["pending", "staged"].includes(next.status)) next.status = "blocked_customer_data_request";
  }
  if (syncStoreName === STORE_NAMES.syncOperations) {
    next.retryable = false;
    next.nextAttemptAt = null;
    next.lastErrorCode = "CUSTOMER_DATA_REQUEST_CLEANUP_PENDING";
    if (["pending", "failed"].includes(next.status)) next.status = "blocked_customer_data_request";
  }
  return next;
}

function redactPayloadForSyncRow(row, field, request, context, processedAt) {
  const value = row[field];
  if ((row.storeId && row.storeId !== request.storeId) || (value?.storeId && value.storeId !== request.storeId)
    || (value?.customerId && value.customerId !== request.customerId)) return { changed: false, payload: value };
  if (isWorkspacePayload(value, request.customerId)) return redactWorkspacePayload(request, value, context);
  const storeName = row.storeName;
  const recordId = row.recordId;
  if (!storeName || !recordId) return { changed: false, payload: value };
  // Financial areas have separate cleanup authority/results. A workspace's
  // pending targets must not erase their common copies ahead of that processing.
  if ([STORE_NAMES.benefitAccounts, STORE_NAMES.benefitLedgerEntries, STORE_NAMES.bundlePurchases, STORE_NAMES.bundleEvents,
    STORE_NAMES.salesProposals, STORE_NAMES.salesLedgerEntries].includes(storeName)) {
    return { changed: false, payload: value };
  }
  const matchedTargets = request.targets.filter((target) => target.storeName === storeName && target.recordId === recordId);
  if (!matchedTargets.length) return { changed: false, payload: value };
  if (request.kind === CUSTOMER_GENERAL_INFORMATION_KIND) {
    const result = redactWithTargets(value, matchedTargets.map(target => ({ ...target, requestId: request.requestId, targetHash: request.targetHash })),
      { storeName, recordId, now: context.now, actorId: context.actorId, deviceId: context.deviceId });
    return { changed: result.changed, payload: result.value };
  }
  let next = clone(value);
  let changed = false;
  for (const target of matchedTargets) {
    if (target.field) {
      if (customerGeneralInformationTargetField(target.storeName, target.field)
        ? !hasCustomerGeneralInformationField(target.storeName, next, target.field) : !Object.prototype.hasOwnProperty.call(next ?? {}, target.field)) continue;
      next = redactCustomerDataRequestMemoValue(next, target, cleanupContext(target, request, context));
      changed = true;
    } else {
      next = redactCustomerDataRequestRecord(next, target, cleanupContext(target, request, context));
      changed = true;
    }
  }
  return { changed, payload: next };
}

function redactWorkspacePayload(request, payload, context) {
  const source = unwrapRedactedProjection(payload);
  if (request.kind === CUSTOMER_GENERAL_INFORMATION_KIND) {
    const targets = request.targets.map(target => ({ ...target, requestId: request.requestId, targetHash: request.targetHash }));
    const result = redactWithTargets(source, targets, { now: context.now, actorId: context.actorId, deviceId: context.deviceId });
    return { changed: result.changed, payload: result.value };
  }
  const { payload: projected, redactedTargets } = redactCustomerDataRequestHistoryPayload({
    request,
    workspacePayload: source,
    actorId: context.actorId ?? null,
    deviceId: context.deviceId ?? null,
    now: context.now ?? new Date(),
  });
  for (const target of request.targets) {
    if (target.field) continue;
    const collection = WORKSPACE_COLLECTION_BY_STORE[target.storeName];
    const record = target.storeName === STORE_NAMES.customers ? source.customer
      : source[collection]?.find(row => row.id === target.recordId);
    const erased = confirmedErasedCopy(record, target, request);
    if (!erased) continue;
    if (target.storeName === STORE_NAMES.customers) projected.customer = erased;
    else projected[collection] = projected[collection].map(row => row.id === target.recordId ? erased : row);
  }
  return { changed: redactedTargets.length > 0 && canonicalizeJson(projected) !== canonicalizeJson(source), payload: projected };
}

function confirmedErasedCopy(record, target, request) {
  const marker = record?.dataRequestRedaction;
  if (!record?.dataRequestRedacted || record.id !== target.recordId || !Number.isSafeInteger(record.revision)
    || record.revision < 1 || !Number.isSafeInteger(target.revision)
    || marker?.requestId !== request.requestId || marker.targetHash !== request.targetHash
    || marker.originalHash !== target.hash || marker.storeName !== target.storeName
    || marker.recordId !== target.recordId || marker.field !== null) return null;
  const candidate = clone(record);
  delete candidate.dataRequestLocalCleanup;
  const exact = redactCustomerDataRequestRecord({ ...candidate, revision: record.revision - 1 }, target, {
    requestId: request.requestId, targetHash: request.targetHash, originalHash: target.hash,
    processedAt: marker.processedAt, actorId: marker.actorId, deviceId: marker.deviceId,
  });
  exact.updatedAt = candidate.updatedAt;
  if (canonicalizeJson(candidate) !== canonicalizeJson(exact)) return null;
  // Older versions reprocessed this already-empty history on every retry.
  // Restore only the exact erased shell to the admitted deletion revision.
  return { ...clone(record), revision: target.revision + 1 };
}

function unwrapRedactedProjection(value) {
  if (value?.schema === CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_SCHEMA && value.redactedProjection) return unwrapRedactedProjection(value.redactedProjection);
  if (value?.redactedByCustomerDataRequest === true && value.redactedProjection) return unwrapRedactedProjection(value.redactedProjection);
  return value;
}

function makeRedactedProjection({ request, receipt, kind, original, projection, processedAt }) {
  return {
    schema: CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_SCHEMA,
    redactedByCustomerDataRequest: true,
    kind,
    requestId: request.requestId,
    storeId: request.storeId,
    customerId: request.customerId,
    targetHash: request.targetHash,
    processedAt,
    originalReference: {
      payloadHash: original?.payloadHash ?? null,
      operationId: original?.operationId ?? null,
      fingerprint: original?.immutableFingerprint ?? original?.operationFingerprint ?? null,
      canonicalHash: null,
    },
    pcHubReceipt: publicReceipt(receipt),
    redactedProjection: projection,
  };
}

function normalizeReceipt(receipt = {}) {
  const summary = receipt.summary ?? {};
  const requestId = requiredText(receipt.requestId ?? summary.requestId, "receipt.requestId");
  const storeId = requiredText(receipt.storeId ?? summary.storeId, "receipt.storeId");
  const customerId = requiredText(receipt.customerId ?? summary.customerId, "receipt.customerId");
  const targetHash = requiredText(receipt.targetHash ?? summary.targetHash, "receipt.targetHash");
  const processedTargets = normalizeReceiptTargets(summary.processedTargets ?? receipt.processedTargets ?? []);
  const pendingTargets = normalizeReceiptTargets(summary.pendingTargets ?? receipt.pendingTargets ?? []);
  return {
    requestId,
    storeId,
    customerId,
    targetHash,
    status: optionalText(receipt.status ?? summary.state) ?? "processed",
    processedTargets,
    pendingTargets,
    recordRevision: receipt.recordRevision ?? null,
    serverSeq: receipt.serverSeq ?? null,
    operationId: optionalText(receipt.operationId),
    payloadHash: optionalText(receipt.payloadHash),
    processedAtHub: optionalText(receipt.processedAtHub ?? summary.processedAt),
    summaryState: optionalText(summary.state),
  };
}

function normalizeReceiptTargets(targets) {
  if (!Array.isArray(targets)) return [];
  return targets.map((target) => ({
    storeName: requiredText(target.storeName, "receipt.target.storeName"),
    recordId: requiredText(target.recordId, "receipt.target.recordId"),
    field: optionalText(target.field),
    hash: optionalText(target.hash),
    reason: optionalText(target.reason),
  }));
}

function assertReceiptMatchesRequest(request, receipt) {
  if (receipt.requestId !== request.requestId || receipt.storeId !== request.storeId || receipt.customerId !== request.customerId || receipt.targetHash !== request.targetHash) {
    fail(CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES.INVALID_RECEIPT, "PC 처리 영수증이 현재 고객정보 요청과 일치하지 않습니다.", { requestId: request.requestId });
  }
  const requestKeys = new Set(request.targets.map(targetKey));
  for (const target of receipt.processedTargets) {
    if (!requestKeys.has(targetKey(target))) {
      fail(CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES.INVALID_RECEIPT, "PC 처리 영수증에 접수되지 않은 대상이 포함되어 있습니다.", { target });
    }
    if (isCustomerHeadquartersRequestMemoTarget(target, request)
      && !request.targets.some(item => targetKey(item) === targetKey(target) && item.hash === target.hash))
      fail(CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES.INVALID_RECEIPT, "로컬 문의 처리 대상의 지문이 다릅니다.", { target });
  }
}

function normalizeRuntimeContext(context, storeId) {
  const actor = context.actor ?? {};
  if (actor.authenticated === false || (actor.storeId && String(actor.storeId) !== String(storeId))) {
    fail(CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES.AUTH_CHANGED, "현재 매장의 고객정보 처리 결과만 적용할 수 있습니다.");
  }
  if (context.storeId && String(context.storeId) !== String(storeId)) {
    fail(CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES.AUTH_CHANGED, "현재 매장의 고객정보 처리 결과만 적용할 수 있습니다.");
  }
  return {
    actorId: optionalText(actor.id ?? context.actorId),
    storeId,
    realmId: optionalText(context.realmId),
    deviceId: optionalText(context.deviceId),
    expectedSyncProfile: context.expectedSyncProfile ?? null,
    source: optionalText(context.source),
    assertCurrent: typeof context.assertCurrent === "function" ? context.assertCurrent : null,
    now: isoStamp(context.now ?? new Date()),
  };
}

function localRequestRowForAuthenticatedSync(request, runtime) {
  if (runtime.source !== "authenticated-sync" || !runtime.expectedSyncProfile) return null;
  return {
    id: request.requestId,
    requestId: request.requestId,
    schema: request.schema ?? "customer-data-request-v1",
    kind: request.kind,
    state: "pending",
    storeId: request.storeId,
    customerId: request.customerId,
    scope: request.scope,
    targets: request.targets,
    targetHash: request.targetHash,
    requestHash: request.requestHash,
    requestedBy: request.requestedBy,
    deviceId: request.deviceId,
    counts: request.targets.reduce((acc, target) => { acc[target.storeName] = (acc[target.storeName] ?? 0) + 1; return acc; }, {}),
    createdAt: null,
    receivedAtDevice: runtime.now,
    updatedAt: runtime.now,
    completedAt: null,
    result: { state: "pending", note: "동기화로 받은 고객정보 처리 요청 근거입니다." },
  };
}

async function assertExpectedSyncProfile(tx, expected) {
  if (!expected) return;
  const current = await requestToPromise(tx.objectStore(STORE_NAMES.syncState).get(DEVICE_SYNC_STATE_ID));
  for (const field of ["realmId", "deviceId", "transport", "recoveryRegistrationId", "profileChangedAt"]) {
    const expectedValue = expected[field];
    if (expectedValue === undefined || expectedValue === null) continue;
    if (String(current?.[field] ?? "") !== String(expectedValue)) {
      fail(CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES.AUTH_CHANGED, "기기 동기화 상태가 바뀌어 고객정보 처리 결과를 적용하지 않았습니다.", { field });
    }
  }
}

function localRecordForTarget(model, target) {
  const rows = model.rowsByStore.get(target.storeName) ?? [];
  return rows.find((row) => String(row.id ?? "") === target.recordId) ?? null;
}

function relatedEventsForTarget(model, target) {
  if (target.storeName === STORE_NAMES.sharedNotes && target.field === "text") {
    return (model.rowsByStore.get(STORE_NAMES.sharedNoteEvents) ?? [])
      .filter((event) => String(event.noteId ?? "") === target.recordId)
      .sort((a, b) => String(a.id ?? "").localeCompare(String(b.id ?? "")));
  }

  return [];
}

async function hashLocalTarget(target, record, customerStoreId, relatedEvents = []) {
  if (target.field) {
    const hashRelatedEvents = target.storeName === STORE_NAMES.sharedNotes ? relatedEvents : [];
    return stableHash(customerDataRequestMemoHashPayload(target.storeName, record, target.field, { customerStoreId, relatedEvents: hashRelatedEvents }));
  }
  return stableHash(customerDataRequestRecordHashPayload(target.storeName, record, { customerStoreId }));
}

function belongsToCustomer(row, storeName, customerId, storeId) {
  if (!row) return false;
  if (storeName === STORE_NAMES.syncMeta) return isCustomerHeadquartersRequestRevision(row, { customerId, storeId })
    && row.customerId === customerId && row.storeId === storeId;
  const rowCustomerId = storeName === STORE_NAMES.customers ? row.id : (row.customerId ?? row.activeCustomerId);
  if (String(rowCustomerId ?? "") !== String(customerId)) return false;
  const rowStoreId = row.storeId ?? storeId ?? DEFAULT_STORE_ID;
  return String(rowStoreId) === String(storeId ?? DEFAULT_STORE_ID);
}

function cleanupContext(target, request, runtime) {
  return {
    requestId: request.requestId,
    targetHash: request.targetHash,
    originalHash: target.hash,
    processedAt: runtime.now,
    deviceId: runtime.deviceId,
    actorId: runtime.actorId,
  };
}

function localTargetMeta(target, request, runtime, processedAt) {
  return {
    schema: CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_SCHEMA,
    requestId: request.requestId,
    targetHash: request.targetHash,
    originalHash: target.hash,
    storeName: target.storeName,
    recordId: target.recordId,
    field: target.field ?? null,
    processedAt,
    actorId: runtime.actorId,
    deviceId: runtime.deviceId,
  };
}

function isWorkspacePayload(value, customerId) {
  return value && typeof value === "object" && String(value.customerId ?? value.id ?? "") === String(customerId) && value.customer && Array.isArray(value.visits);
}

function publicTarget(target, reason = null) {
  return {
    storeName: target.storeName,
    kind: target.kind ?? target.storeName,
    recordId: target.recordId,
    field: target.field ?? null,
    hash: target.hash ?? null,
    revision: Number.isFinite(Number(target.revision)) ? Number(target.revision) : null,
    ...(reason ? { reason } : {}),
  };
}

function pendingTarget(target, reason) {
  return publicTarget(target, reason);
}

function publicReceipt(receipt) {
  const proofTarget = target => ({
    storeName: target.storeName, recordId: target.recordId, field: target.field ?? null, hash: target.hash,
    ...(target.reason ? { reason: target.reason === "not_in_workspace" ? "not_in_workspace" : "pending" } : {}),
  });
  return {
    requestId: receipt.requestId,
    storeId: receipt.storeId,
    customerId: receipt.customerId,
    targetHash: receipt.targetHash,
    status: receipt.status,
    recordRevision: receipt.recordRevision,
    serverSeq: receipt.serverSeq,
    operationId: receipt.operationId,
    payloadHash: receipt.payloadHash,
    processedAtHub: receipt.processedAtHub,
    processedTargets: receipt.processedTargets.map(proofTarget),
    pendingTargets: receipt.pendingTargets.map(proofTarget),
  };
}

function targetKey(target) {
  return `${target.storeName}:${target.recordId}:${target.field ?? ""}`;
}

function requiredText(value, field) {
  const text = String(value ?? "").trim();
  if (!text || /[\u0000-\u001f\u007f]/u.test(text)) fail(CUSTOMER_DATA_REQUEST_LOCAL_CLEANUP_ERROR_CODES.INVALID_RECEIPT, `${field} 값이 필요합니다.`, { field });
  return text;
}

function optionalText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text || /[\u0000-\u001f\u007f]/u.test(text)) return null;
  return text;
}

function nextRevision(value) {
  const current = Number(value);
  return Number.isSafeInteger(current) && current >= 0 ? current + 1 : 1;
}

function isoStamp(now = new Date()) {
  return typeof now === "string" ? new Date(now).toISOString() : now.toISOString();
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}
