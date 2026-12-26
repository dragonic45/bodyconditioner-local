import { STORE_NAMES, isSyntheticSyncCustomerId } from "../domain/clinic.js";
import { requestToPromise, transactionDone, abortTransaction } from "./clinicDb.js";
import { loadCustomerWorkspaceSyncStatus, makeCustomerWorkspaceMetaId } from "./customerWorkspaceSync.js";
import { normalizeWorkWindowLabel } from '../desktopWorkWindow.js';
import { readEditReceipt, writeEditReceipt } from './storageEditReceipt.js';
import { redactValueForCustomerDataRequestCleanup } from './customerDataRequestWriteGuard.js';
import { customerUseControlRows } from './customerDataUseControlDb.js';
import { customerUseRestrictedIds } from '../domain/customerDataUseControl.js';

export function makeEditDraftKey(context) {
  const { realmId, deviceId, staffId, customerId, recordKind, recordId } = context ?? {};
  if (!String(realmId ?? "").startsWith("demo-") || !deviceId || !staffId
    || (!isSyntheticSyncCustomerId(customerId) && !/^BC-[0-9]{6}-[A-Za-z0-9-]{1,80}$/.test(customerId))
    || !["careRecord", "chartSession"].includes(recordKind) || !recordId) {
    throw new Error("초안을 보관할 직원·기기·기록 정보를 확인하지 못했습니다.");
  }
  const label = normalizeWorkWindowLabel(context.windowId ?? 'main');
  const parts = [realmId, deviceId, staffId, customerId, recordKind, recordId];
  if (label !== 'main') parts.push(label);
  return `local-edit-draft:v1:${JSON.stringify(parts)}`;
}

export async function loadLocalEditDraft(db, context) {
  const transaction = db.transaction([STORE_NAMES.syncMeta], "readonly");
  const controls = customerUseControlRows(await requestToPromise(transaction.objectStore(STORE_NAMES.syncMeta).getAll()), context.realmId);
  if (customerUseRestrictedIds(controls, context.customerId, context.recordKind === 'careRecord' ? 'careRecords' : 'chartSessions').has(context.recordId)) return null;
  return requestToPromise(transaction.objectStore(STORE_NAMES.syncMeta).get(makeEditDraftKey(context)));
}

export async function saveLocalEditDraft(db, context, { draft, baseRecord = null }) {
  const id = makeEditDraftKey(context);
  const transaction = db.transaction([STORE_NAMES.syncMeta], "readwrite");
  try {
    const acknowledged = await readEditReceipt(transaction, context.storageReceipt);
    if (acknowledged) { await transactionDone(transaction); return acknowledged.result; }
    const storeName = context.recordKind === "careRecord" ? STORE_NAMES.careRecords : STORE_NAMES.chartSessions;
    const projectedDraft = await redactValueForCustomerDataRequestCleanup(transaction, draft, {
      customerId: context.customerId,
      storeId: context.storeId,
      storeName,
      recordId: context.recordId,
      baseRevision: draft?.baseRevision ?? draft?.expectedRevision ?? baseRecord?.revision ?? null,
      now: context.stagedAt ?? new Date(),
      actorId: context.staffId ?? null,
      deviceId: context.deviceId ?? null,
    });
    const projectedBase = await redactValueForCustomerDataRequestCleanup(transaction, baseRecord, {
      customerId: context.customerId,
      storeId: context.storeId,
      storeName,
      recordId: context.recordId,
      baseRevision: baseRecord?.revision ?? draft?.baseRevision ?? draft?.expectedRevision ?? null,
      now: context.stagedAt ?? new Date(),
      actorId: context.staffId ?? null,
      deviceId: context.deviceId ?? null,
    });
    const snapshot = structuredClone({ draft: projectedDraft.value, baseRecord: projectedBase.value });
    const store = transaction.objectStore(STORE_NAMES.syncMeta);
    const previous = await requestToPromise(store.get(id));
    if (context.storageReceipt && (!context.stagedAt || previous?.updatedAt > context.stagedAt)) {
      throw Object.assign(new Error('더 최근 초안이 있습니다. 임시 원본을 확인해주세요.'), { code: 'STORAGE_EDIT_NEWER_DRAFT' });
    }
    const { storageReceipt, stagedAt, ...identity } = context;
    const record = { id, ...identity, ...snapshot, localOnly: true,
      draftRevision: (Number(previous?.draftRevision) || 0) + 1, updatedAt: stagedAt ?? new Date().toISOString() };
    store.put(record);
    writeEditReceipt(transaction, storageReceipt, {
      ...record,
      ...((projectedDraft.changed || projectedBase.changed) ? {
        customerDataRequestRedacted: true,
        redactedTargets: [...projectedDraft.redactedTargets, ...projectedBase.redactedTargets],
      } : {}),
    });
    await transactionDone(transaction);
    return record;
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}

export async function removeLocalEditDraft(db, context, expectedDraft) {
  const transaction = db.transaction([STORE_NAMES.syncMeta], "readwrite");
  try {
    const store = transaction.objectStore(STORE_NAMES.syncMeta);
    const id = makeEditDraftKey(context);
    const record = await requestToPromise(store.get(id));
    // A late save completion must never delete a more recently typed draft.
    const matches = record && JSON.stringify(record.draft) === JSON.stringify(expectedDraft);
    if (matches) store.delete(id);
    await transactionDone(transaction);
    return Boolean(matches);
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}

export async function getWorkspaceHandoffReadiness(db, customerId, { verifiedHead = null } = {}) {
  const status = await loadCustomerWorkspaceSyncStatus(db, { customerId, limit: 10000 });
  const transaction = db.transaction([STORE_NAMES.syncMeta], "readonly");
  const meta = await requestToPromise(transaction.objectStore(STORE_NAMES.syncMeta).get(makeCustomerWorkspaceMetaId(customerId)));
  const blocked = status.pendingCount > 0 || status.stagedCount > 0 || status.conflictCount > 0
    || status.operations.some((operation) => ["pending", "failed", "conflict", "rejected"].includes(operation.status));
  // v0.2.22 persisted the acknowledged revision/sequence/hash, but not operationId.
  // Recover that identifier only from an authenticated current head with the exact
  // same three values. Never rewind cursors or replace any record to upgrade metadata.
  const legacyHeadMatches = !meta?.lastHubOperationId && verifiedHead
    && Number(meta?.syncedServerSeq) > 0 && Number(meta.syncedServerSeq) === Number(verifiedHead.serverSeq)
    && Number(meta.syncedRecordRevision) === Number(verifiedHead.recordRevision)
    && Boolean(meta.lastPayloadHash) && meta.lastPayloadHash === verifiedHead.payloadHash;
  const operationId = meta?.lastHubOperationId ?? (legacyHeadMatches ? verifiedHead.operationId : null);
  return {
    ready: !blocked && Boolean(operationId) && Number(meta?.syncedServerSeq) > 0,
    acknowledgedOperationId: !blocked ? operationId ?? null : null,
    recordRevision: Number(meta?.syncedRecordRevision) || 0,
    serverSeq: Number(meta?.syncedServerSeq) || 0,
    payloadHash: meta?.lastPayloadHash ?? null,
  };
}
