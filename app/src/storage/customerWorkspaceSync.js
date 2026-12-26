import { isMasterStoreActor } from "../domain/masterStoreAccess.js";
import {
  DEFAULT_STORE_ID,
  STORE_NAMES,
  makeCustomerPhoneMetaId,
  makeSyncOutboxId,
  normalizePhone,
  buildInitialClinicData,
} from "../domain/clinic.js";
import {
  DEVICE_SYNC_CONTRACT_VERSION,
  DEVICE_SYNC_ERROR_CODES,
  DeviceSyncValidationError,
  assertValidSyncEnvelope,
  canonicalizeJson,
  computeOperationFingerprint,
  computePayloadHash,
  createSyncOperation,
} from "../domain/deviceSync.js";
import { isPairedLocalActor } from "../domain/offlineAuthorization.js";
import { shopPrivacy } from "../shopPrivacy.js";
import { readCustomerUseControls, customerUseControlRows } from "./customerDataUseControlDb.js";
import { customerUseWorkspaceChanged, projectCustomerUseWorkspace, restoreCustomerUseWorkspace, customerUseSafeStatusRows } from "../domain/customerDataUseControl.js";
import { customerDataRequestEditComparisonProjection, loadCustomerDataRequestWriteGuards } from "./customerDataRequestWriteGuard.js";
import { matchesCustomerDataRequestReplayFingerprint } from "../domain/customerDataRequestFingerprint.js";
import {
  CUSTOMER_WORKSPACE_VERSION,
  isSyncEligibleCustomer,
  validateCustomerWorkspacePayload,
} from "../domain/customerWorkspaceSync.js";
import {
  compareCustomerWorkspaceThreeWay,
  mergeCustomerWorkspaceThreeWay,
  withoutCustomerWorkspaceAckProjection,
} from "../domain/customerWorkspaceMerge.js";
import {
  DEVICE_SYNC_STATE_ID,
  getImmutableSyncEnvelope,
  listSyncConflicts,
  listSyncOperations,
  loadDeviceSyncState,
  saveImmutableSyncOperation,
  updateDeviceSyncState,
} from "./deviceSyncDb.js";
import {
  abortTransaction,
  getAll,
  requestToPromise,
  transactionDone,
} from "./clinicDb.js";

export const CUSTOMER_WORKSPACE_SCHEMA_VERSION = CUSTOMER_WORKSPACE_VERSION;
export const CUSTOMER_WORKSPACE_META_PREFIX = "customer-workspace:";
import { absentRecoveryWorkspace, recoveryReviewReference } from "../domain/authorityRecovery.js";
export const CUSTOMER_WORKSPACE_CONFLICT_PREFIX = "pull-conflict:customerWorkspaces:";

const WORKSPACE_CHILD_STORES = Object.freeze([
  STORE_NAMES.visits,
  STORE_NAMES.intakes,
  STORE_NAMES.careRecords,
  STORE_NAMES.chartSessions,
  STORE_NAMES.careEpisodes,
  STORE_NAMES.careEpisodeEvents,
  STORE_NAMES.returnCheckIns,
  STORE_NAMES.sharedNotes,
  STORE_NAMES.sharedNoteEvents,
]);

const WORKSPACE_RECORD_STORES = Object.freeze([
  STORE_NAMES.customers,
  ...WORKSPACE_CHILD_STORES,
]);

const WORKSPACE_TRANSACTION_STORES = Object.freeze([
  ...WORKSPACE_RECORD_STORES,
  STORE_NAMES.syncOutbox,
  STORE_NAMES.syncMeta,
]);

const INITIAL_EXAMPLE_FINANCIAL_STORES = Object.freeze([
  STORE_NAMES.benefitAccounts, STORE_NAMES.benefitLedgerEntries, STORE_NAMES.benefitTransactions,
  STORE_NAMES.bundlePurchases, STORE_NAMES.cashLedgerEntries, STORE_NAMES.customerSettlementEntries,
  STORE_NAMES.salesLedgerEntries, STORE_NAMES.salesProposals, STORE_NAMES.localAppointmentEvents,
  STORE_NAMES.appointmentTransactions,
].filter(Boolean));

async function isRetainedPristineInitialExample(transaction, customer, change, meta, financialStores) {
  if (financialStores.length !== INITIAL_EXAMPLE_FINANCIAL_STORES.length) return false;
  if (customer?.source !== "seed" || customer.synthetic === true || customer.deletedAt || meta?.syncedServerSeq) return false;
  const seed = await requestToPromise(transaction.objectStore(STORE_NAMES.syncMeta).get("seed"));
  if (!seed?.completedAt || !seed.deviceId) return false;
  if ((await requestToPromise(transaction.objectStore(STORE_NAMES.syncMeta).getAll()))
    .some(row => String(row.id).startsWith("local-edit-draft:v1:"))) return false;
  const expected = buildInitialClinicData({ now: seed.completedAt, deviceId: seed.deviceId }).customers.find(row => row.id === customer.id);
  if (!expected || canonicalizeJson(expected) !== canonicalizeJson(customer)) return false;
  const reviews = await requestToPromise(transaction.objectStore(STORE_NAMES.syncConflicts).getAll());
  // The already retained original is the backup, not a new untracked copy.
  if (!reviews.some(row => row.status === "open" && row.realmId === change.realmId && row.recordId === customer.id
    && row.type === "remote_customer_not_enrolled_locally" && row.originalLocalPayload?.customer
    && canonicalizeJson(row.originalLocalPayload.customer) === canonicalizeJson(customer))) return false;
  for (const storeName of [STORE_NAMES.syncOutbox, STORE_NAMES.syncOperations, ...financialStores]) {
    if ((await requestToPromise(transaction.objectStore(storeName).getAll())).length) return false;
  }
  for (const storeName of WORKSPACE_CHILD_STORES) {
    if ((await requestToPromise(transaction.objectStore(storeName).getAll())).some(row => row.customerId === customer.id)) return false;
  }
  return true;
}

// First pairing used to create local examples before receiving the PC snapshot.
// Replay only hash-verified cached PC changes; originals stay in existing reviews.
export async function reconcilePristineInitialExamples(db, { realmId, deviceId, now = new Date() } = {}) {
  const expected = await loadDeviceSyncState(db);
  if (!realmId || !deviceId || expected?.realmId !== realmId || expected?.deviceId !== deviceId || !expected.hubConfigured) return { applied: 0 };
  const candidates = new Map();
  for (const row of await getAll(db, STORE_NAMES.syncConflicts)) {
    if (row.realmId !== realmId || row.status !== "open" || row.type !== "remote_customer_not_enrolled_locally") continue;
    const seq = Number(row.latestHubServerSeq ?? row.currentServerSeq);
    if (!candidates.has(row.recordId) || candidates.get(row.recordId).seq < seq) candidates.set(row.recordId, { row, seq });
  }
  let applied = 0;
  for (const {row, seq} of candidates.values()) {
    const change = { contractVersion: 1, realmId, storeName: STORE_NAMES.customerWorkspaces, recordId: row.recordId,
      operationId: row.latestHubOperationId ?? row.operationId, recordRevision: row.latestHubRecordRevision ?? row.currentRecordRevision,
      serverSeq: seq, operation: "upsert", tombstone: false, payload: row.latestHubPayload ?? row.proposedPayload,
      payloadHash: row.latestHubPayloadHash ?? row.payloadHash, committedAtHub: row.detectedAtHub };
    if (!Number.isSafeInteger(seq) || seq < 1 || !change.operationId || !Number.isSafeInteger(Number(change.recordRevision))
      || Number(change.recordRevision) < 1) continue;
    try {
      validateWorkspacePayload(change.payload, change.recordId);
      if (await computePayloadHash(change) !== change.payloadHash) continue;
    } catch (error) {
      if (error instanceof DeviceSyncValidationError) continue;
      throw error;
    }
    const result = await applyPulledCustomerWorkspaceChange(db, change, { now, expectedSyncProfile: expected, retainPristineInitialExample: true });
    if (result.applied) applied++;
  }
  return { applied };
}

const SYNCABLE_OUTBOX_STATUS = new Set(["pending"]);
const DIRTY_OUTBOX_STATUS = new Set(["pending", "staged"]);
const WORKSPACE_SOURCE_STATUS = new Set(["pending", "blocked_safety"]);
const RESOLUTION_CHOICES = new Set(["keepLocal", "keepHub"]);
const AUTHOR_REVIEW_ERROR_CODE = "AUTHOR_AUTHORIZATION_REVIEW_REQUIRED";
const MANAGER_ROLES = new Set(["director", "hq"]);
const EDITABLE_WORKSPACE_COLLECTIONS = Object.freeze({
  careRecord: STORE_NAMES.careRecords,
  chartSession: STORE_NAMES.chartSessions,
});
const EDIT_RECORD_METADATA_FIELDS = new Set(["editFence", "createdAt", "updatedAt", "revision", "deviceId"]);

function isoTime(now = new Date()) {
  return typeof now === "string" ? now : now.toISOString();
}

export function makeCustomerWorkspaceMetaId(customerId) {
  return `${CUSTOMER_WORKSPACE_META_PREFIX}${String(customerId ?? "").trim()}`;
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function sameWorkspaceContent(left, right) {
  left = unwrapCustomerDataRequestRedactedProjection(left);
  right = unwrapCustomerDataRequestRedactedProjection(right);
  if (!left || !right) return false;
  try {
    const comparison = compareCustomerWorkspaceThreeWay({
      basePayload: null,
      localPayload: withoutCustomerWorkspaceAckProjection(left),
      hubPayload: withoutCustomerWorkspaceAckProjection(right),
    });
    return comparison.items.every((item) => item.status === "same" || item.status === "unchanged");
  } catch {
    return false;
  }
}

function unwrapCustomerDataRequestRedactedProjection(value) {
  if (value?.redactedByCustomerDataRequest === true && value.redactedProjection) {
    return unwrapCustomerDataRequestRedactedProjection(value.redactedProjection);
  }
  return value;
}

function authorReviewReference(operation) {
  return {
    operationId: operation.operationId,
    payloadHash: operation.payloadHash,
    actorId: operation.actorId,
    authGrantId: operation.authGrantId,
    createdAtClient: operation.createdAtClient,
  };
}

function authorReviewOperationMatches(operation, reference, { realmId, deviceId, recordId } = {}) {
  return operation
    && operation.status === "rejected"
    && operation.lastErrorCode === AUTHOR_REVIEW_ERROR_CODE
    && !operation.resolvedAt
    && operation.storeName === STORE_NAMES.customerWorkspaces
    && operation.realmId === realmId
    && String(operation.deviceId) === String(deviceId)
    && String(operation.recordId) === String(recordId)
    && operation.operationId === reference.operationId
    && operation.payloadHash === reference.payloadHash
    && operation.actorId === reference.actorId
    && operation.authGrantId === reference.authGrantId
    && operation.createdAtClient === reference.createdAtClient
    && (!reference.recoveryRegistrationId || (operation.reviewBoundary?.recoveryRegistrationId === reference.recoveryRegistrationId
      && operation.reviewBoundary?.authorityInstanceId === reference.authorityInstanceId));
}

function jsonSafe(value) {
  if (Array.isArray(value)) return value.map((item) => jsonSafe(item));
  if (!value || typeof value !== "object") return value;
  const normalized = {};
  for (const [key, child] of Object.entries(value)) {
    if (child !== undefined) normalized[key] = jsonSafe(child);
  }
  return normalized;
}

function withoutEditRecordMetadata(value) {
  if (Array.isArray(value)) return value.map(withoutEditRecordMetadata);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !EDIT_RECORD_METADATA_FIELDS.has(key))
    .map(([key, nested]) => [key, withoutEditRecordMetadata(nested)]));
}

function editResourcesChangedFromHub(customerId, selectedPayload, hubPayload, cleanupGuards = []) {
  const resources = [];
  for (const [recordKind, collectionName] of Object.entries(EDITABLE_WORKSPACE_COLLECTIONS)) {
    const selected = new Map((selectedPayload?.[collectionName] ?? []).map((record) => [String(record.id), record]));
    const hub = new Map((hubPayload?.[collectionName] ?? []).map((record) => [String(record.id), record]));
    for (const recordId of new Set([...selected.keys(), ...hub.keys()])) {
      const selectedRecord = selected.get(recordId);
      const hubRecord = hub.get(recordId);
      if (canonicalizeJson(withoutEditRecordMetadata(selectedRecord ?? null))
        === canonicalizeJson(withoutEditRecordMetadata(hubRecord ?? null))) continue;
      const scope = { customerId, storeId: hubPayload?.storeId, storeName: collectionName };
      const selectedCleanup = customerDataRequestEditComparisonProjection(selectedRecord, cleanupGuards, scope);
      const hubCleanup = customerDataRequestEditComparisonProjection(hubRecord, cleanupGuards, scope);
      if (selectedCleanup && hubCleanup && canonicalizeJson(selectedCleanup) === canonicalizeJson(hubCleanup)) continue;
      // A never-before-seen record has no lease generation at the hub and is
      // already protected by the operation's head CAS. Existing records need
      // an explicit, freshly verified edit lease before a resolution write.
      if (!hubRecord) continue;
      if (!selectedRecord) {
        throw new DeviceSyncValidationError(
          "EDIT_FENCE_STALE",
          "기존 관리·차팅 기록 삭제는 편집 권한을 다시 확인한 뒤 별도 저장해야 합니다.",
          { customerId, recordKind, recordId },
        );
      }
      resources.push({ customerId: String(customerId), recordKind, recordId });
    }
  }
  return resources;
}

function applyAuthorizedEditFences(payload, resources, authorization, { expectedHead, realmId, deviceId, staffId }) {
  if (resources.length === 0) return validateWorkspacePayload(payload, payload.customerId);
  if (!authorization || typeof authorization !== "object") {
    throw new DeviceSyncValidationError("EDIT_FENCE_STALE", "관리·차팅 편집 권한을 다시 확인해야 합니다.");
  }
  if (
    Number(authorization.head?.recordRevision) !== Number(expectedHead.recordRevision)
    || Number(authorization.head?.serverSeq) !== Number(expectedHead.serverSeq)
  ) {
    throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_REVISION, "편집 권한을 확인하는 동안 PC 기록이 변경되었습니다.");
  }
  const expected = new Map(resources.map((resource) => [
    `${resource.recordKind}:${resource.recordId}`,
    resource,
  ]));
  const provided = new Map();
  for (const entry of authorization.authorizations ?? []) {
    const key = `${entry?.recordKind}:${entry?.recordId}`;
    const resource = expected.get(key);
    const fence = entry?.editFence;
    if (
      !resource
      || provided.has(key)
      || String(entry.customerId) !== resource.customerId
      || !String(fence?.leaseId ?? "").trim()
      || !Number.isInteger(Number(fence?.generation))
      || Number(fence.generation) < 1
      || fence.resourceKey !== `${resource.customerId}:${resource.recordKind}:${resource.recordId}`
      || String(fence.deviceId) !== String(deviceId)
      || String(fence.staffId) !== String(staffId)
    ) {
      throw new DeviceSyncValidationError("EDIT_FENCE_STALE", "확인된 관리·차팅 편집 권한 정보가 현재 기록과 일치하지 않습니다.");
    }
    provided.set(key, clone(fence));
  }
  if (provided.size !== expected.size) {
    throw new DeviceSyncValidationError("EDIT_FENCE_STALE", "모든 관리·차팅 기록의 편집 권한을 다시 확인해야 합니다.");
  }
  const next = clone(payload);
  for (const [recordKind, collectionName] of Object.entries(EDITABLE_WORKSPACE_COLLECTIONS)) {
    next[collectionName] = next[collectionName].map((record) => {
      const fence = provided.get(`${recordKind}:${String(record.id)}`);
      return fence ? { ...record, editFence: fence } : record;
    });
  }
  return validateWorkspacePayload(next, next.customerId);
}

function sortRecords(records = []) {
  return [...records].sort((a, b) => (
    String(a.updatedAt ?? a.occurredAt ?? "").localeCompare(String(b.updatedAt ?? b.occurredAt ?? ""))
    || String(a.id).localeCompare(String(b.id))
  ));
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
      "합성 고객 작업공간 동기화는 인증된 직원과 유효한 권한 grant가 필요합니다.",
      {
        actorId: actor?.id ?? null,
        authorizationSource: actor?.authorizationSource ?? null,
      },
    );
  }
  return actor;
}

function syncAuthForActor(actor) {
  assertSyntheticSyncActor(actor);
  if (actor.authorizationSource === "prototype-pin") {
    return {
      actorId: actor.id,
      authGrantId: `prototype-pin:${actor.id}:${actor.storeId ?? DEFAULT_STORE_ID}`,
    };
  }
  return {
    actorId: actor.id,
    authGrantId: String(actor.authGrantId),
  };
}

function isSyntheticCustomer(customer, customerId = customer?.id) {
  return (
    customer
    && !customer.deletedAt
    && isSyncEligibleCustomer(customer)
    && String(customer.id) === String(customerId)
  );
}

function validateWorkspacePayload(payload, recordId = payload?.id) {
  const result = validateCustomerWorkspacePayload(payload);
  if (!result.valid || String(result.value?.id ?? "") !== String(recordId ?? result.value?.id ?? "")) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD,
      result.errors[0]?.message ?? "합성 고객 작업공간 payload가 올바르지 않습니다.",
      { recordId: recordId || null, errors: result.errors },
    );
  }
  return result.value;
}

async function recordsByCustomer(transaction, storeName, customerId) {
  const store = transaction.objectStore(storeName);
  const records = await requestToPromise(store.index("customerId").getAll(customerId));
  return sortRecords(records.filter((record) => String(record.customerId) === String(customerId)));
}

async function buildWorkspacePayloadInTransaction(transaction, customerId, { now = new Date(), includeIneligible = false } = {}) {
  const customer = await requestToPromise(
    transaction.objectStore(STORE_NAMES.customers).get(String(customerId)),
  );
  const eligible = isSyntheticCustomer(customer, customerId);
  if (!customer || (!eligible && !includeIneligible)) return null;

  const payload = {
    id: customer.id,
    customerId: customer.id,
    schemaVersion: CUSTOMER_WORKSPACE_SCHEMA_VERSION,
    synthetic: customer.synthetic === true,
    storeId: customer.storeId ?? DEFAULT_STORE_ID,
    updatedAt: customer.updatedAt ?? isoTime(now),
    customer: {
      ...jsonSafe(clone(customer)),
      ...(eligible ? { synthetic: true, syncScope: STORE_NAMES.customerWorkspaces } : {}),
    },
  };
  payload.customer = withoutCustomerWorkspaceAckProjection({ customer: payload.customer }).customer;
  for (const storeName of WORKSPACE_CHILD_STORES) {
    payload[storeName] = (await recordsByCustomer(transaction, storeName, customer.id))
      .map((record) => ({
        ...jsonSafe(clone(record)),
        customerId: customer.id,
        storeId: record.storeId ?? customer.storeId ?? DEFAULT_STORE_ID,
      }));
  }
  const localRevision = [customer, ...WORKSPACE_CHILD_STORES.flatMap((storeName) => payload[storeName])]
    .map((record) => Number(record?.revision) || 0);
  payload.metadata = {
    localRevision: Math.max(1, ...localRevision),
  };
  payload.updatedAt = [customer, ...WORKSPACE_CHILD_STORES.flatMap((storeName) => payload[storeName])]
    .map((record) => record?.updatedAt ?? record?.occurredAt ?? null)
    .filter(Boolean)
    .sort()
    .at(-1) ?? payload.updatedAt;
  return eligible ? validateWorkspacePayload(payload, customer.id) : payload;
}

function sourceOutboxBelongsToCustomer(record, customerId) {
  if (!record || record.storeName === STORE_NAMES.customerWorkspaces) return false;
  if (!WORKSPACE_RECORD_STORES.includes(record.storeName)) return false;
  if (record.storeName === STORE_NAMES.customers) return String(record.recordId) === String(customerId);
  return String(record.payload?.customerId ?? "") === String(customerId);
}

function outboxIsWorkspaceSource(record) {
  return record?.outboxVersion === 7
    && WORKSPACE_SOURCE_STATUS.has(record.status)
    && WORKSPACE_RECORD_STORES.includes(record.storeName);
}

async function markSourceOutboxCovered(transaction, payload, workspaceOutboxId, { now = new Date() } = {}) {
  const customerId = payload.customerId;
  const includedIds = new Map([
    [STORE_NAMES.customers, new Set([String(customerId)])],
    ...WORKSPACE_CHILD_STORES.map((storeName) => [storeName, new Set(payload[storeName].map((record) => String(record.id)))]),
  ]);
  const outboxStore = transaction.objectStore(STORE_NAMES.syncOutbox);
  const records = await requestToPromise(outboxStore.getAll());
  const timestamp = isoTime(now);
  for (const record of records) {
    if (!outboxIsWorkspaceSource(record) || !sourceOutboxBelongsToCustomer(record, customerId)) continue;
    if (!includedIds.get(record.storeName)?.has(String(record.recordId))) continue;
    outboxStore.put({
      ...record,
      status: "covered_by_workspace",
      coveredByStoreName: STORE_NAMES.customerWorkspaces,
      coveredByOutboxId: workspaceOutboxId,
      automaticTransmissionAllowed: false,
      transmissionBlockedReason: null,
      updatedAt: timestamp,
    });
  }
}

export async function queueDirtyCustomerWorkspace(db, customerId, {
  actor,
  deviceId,
  now = new Date(),
} = {}) {
  const timestamp = isoTime(now);
  const { actorId, authGrantId } = syncAuthForActor(actor);
  const transaction = db.transaction(WORKSPACE_TRANSACTION_STORES, "readwrite");
  try {
    const payload = await buildWorkspacePayloadInTransaction(transaction, String(customerId), { now });
    if (!payload) {
      await transactionDone(transaction);
      return { queued: false, reason: "not_synthetic_customer" };
    }
    const metaStore = transaction.objectStore(STORE_NAMES.syncMeta);
    const meta = await requestToPromise(metaStore.get(makeCustomerWorkspaceMetaId(payload.customerId)));
    const outboxId = makeSyncOutboxId(STORE_NAMES.customerWorkspaces, payload.customerId);
    const outboxStore = transaction.objectStore(STORE_NAMES.syncOutbox);
    const existingOutbox = await requestToPromise(outboxStore.get(outboxId));
    if (
      existingOutbox?.status === "pending"
      && existingOutbox.resolutionOfConflictId
      && !existingOutbox.operationId
    ) {
      await transactionDone(transaction);
      return {
        queued: true,
        outboxId,
        payload: clone(existingOutbox.payload),
        preservedResolution: true,
      };
    }
    if (meta?.authorityRecoveryPending) {
      await transactionDone(transaction);
      return { queued: false, reason: "authority_recovery_review_required" };
    }
    const operation = payload.customer?.deletedAt ? "delete" : "update";
    outboxStore.put({
      id: outboxId,
      outboxVersion: 7,
      syncMode: "v7-customer-workspace",
      storeId: payload.storeId,
      storeName: STORE_NAMES.customerWorkspaces,
      recordId: payload.customerId,
      operation,
      revision: payload.metadata.localRevision,
      baseRevision: Number(meta?.hubRecordRevision ?? meta?.syncedRecordRevision ?? 0) || 0,
      actorId,
      deviceId,
      actorAuthenticated: true,
      authorizationSource: actor.authorizationSource,
      authGrantId,
      automaticTransmissionAllowed: true,
      transmissionBlockedReason: null,
      createdAt: meta?.lastQueuedAt ?? timestamp,
      updatedAt: timestamp,
      status: "pending",
      payload,
    });
    metaStore.put({
      ...(meta ?? {}),
      id: makeCustomerWorkspaceMetaId(payload.customerId),
      customerId: payload.customerId,
      storeId: payload.storeId,
      lastQueuedAt: timestamp,
      localWorkspaceRevision: payload.metadata.localRevision,
      updatedAt: timestamp,
      deviceId,
    });
    await markSourceOutboxCovered(transaction, payload, outboxId, { now });
    await transactionDone(transaction);
    return { queued: true, outboxId, payload };
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}

export async function queueDirtyCustomerWorkspaces(db, {
  actor,
  deviceId,
  now = new Date(),
  customerIds = null,
  onlyCustomerIds = null,
  limit = 50,
} = {}) {
  assertSyntheticSyncActor(actor);
  const explicitIds = Array.isArray(customerIds) ? customerIds.map(String).filter(Boolean) : [];
  const outbox = await getAll(db, STORE_NAMES.syncOutbox);
  const customers = await getAll(db, STORE_NAMES.customers);
  const eligibleIds = new Set(customers.filter((customer) => isSyntheticCustomer(customer)).map((customer) => String(customer.id)));
  const ids = new Set(explicitIds);
  for (const record of outbox.filter(outboxIsWorkspaceSource)) {
    const customerId = record.storeName === STORE_NAMES.customers
      ? String(record.recordId ?? "")
      : String(record.payload?.customerId ?? "");
    if (customerId) ids.add(customerId);
  }
  const results = [];
  // Filter before applying the batch cap: older ordinary customer source rows
  // must not starve an eligible trial/enrolled customer behind the first 50.
  const scope = Array.isArray(onlyCustomerIds) ? new Set(onlyCustomerIds.map(String)) : null;
  for (const customerId of [...ids].filter((id) => eligibleIds.has(id) && (!scope || scope.has(id))).slice(0, Math.max(0, Math.min(50, Number(limit) || 50)))) {
    results.push(await queueDirtyCustomerWorkspace(db, customerId, { actor, deviceId, now }));
  }
  return results;
}

function isSyncableCustomerWorkspaceOutbox(record, deviceId) {
  return (
    record?.outboxVersion === 7
    && record.automaticTransmissionAllowed === true
    && record.storeName === STORE_NAMES.customerWorkspaces
    && record.payload?.synthetic === true
    && SYNCABLE_OUTBOX_STATUS.has(record.status)
    && !record.operationId
    && String(record.deviceId ?? deviceId) === String(deviceId)
  );
}

async function updateOutboxRecord(db, outboxId, patch = {}, { now = new Date() } = {}) {
  const transaction = db.transaction(STORE_NAMES.syncOutbox, "readwrite");
  const store = transaction.objectStore(STORE_NAMES.syncOutbox);
  const current = await requestToPromise(store.get(String(outboxId)));
  if (!current) {
    await transactionDone(transaction);
    return null;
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

export async function stageSyntheticCustomerWorkspaceOutbox(db, {
  actor,
  deviceId,
  state,
  now = new Date(),
  onlyCustomerIds = null,
  limit = 50,
} = {}) {
  assertSyntheticSyncActor(actor);
  const outbox = await getAll(db, STORE_NAMES.syncOutbox);
  const scope = Array.isArray(onlyCustomerIds) ? new Set(onlyCustomerIds.map(String)) : null;
  const eligible = outbox
    .filter((record) => isSyncableCustomerWorkspaceOutbox(record, deviceId))
    .filter((record) => !scope || scope.has(String(record.recordId)))
    .sort((a, b) => (
      String(a.updatedAt ?? a.createdAt).localeCompare(String(b.updatedAt ?? b.createdAt))
      || String(a.id).localeCompare(String(b.id))
    ))
    .slice(0, Math.max(0, Math.min(50, Number(limit) || 50)));
  const staged = [];
  const useControls = await readCustomerUseControls(db);
  let deviceSeq = Math.max(0, Number(state?.lastDeviceSeq) || 0);
  for (const record of eligible) {
    let payload = validateWorkspacePayload({
      ...record.payload,
      id: record.recordId,
      customerId: record.recordId,
      synthetic: true,
      storeId: record.storeId ?? record.payload?.storeId ?? actor.storeId ?? DEFAULT_STORE_ID,
    }, record.recordId);
    if (useControls.some(control => control.customerId === record.recordId)) {
      const tx = db.transaction(STORE_NAMES.syncMeta, "readonly");
      const meta = await requestToPromise(tx.objectStore(STORE_NAMES.syncMeta).get(makeCustomerWorkspaceMetaId(record.recordId)));
      // Preserve an unsent edit of the selected body, without signing a partial
      // replacement and falsely acknowledging that original edit.
      if (customerUseWorkspaceChanged(meta?.commonBasePayload, payload, useControls)) continue;
      payload = validateWorkspacePayload(projectCustomerUseWorkspace(payload, useControls), record.recordId);
    }
    deviceSeq += 1;
    const envelope = await createSyncOperation({
      realmId: state.realmId,
      deviceId: record.deviceId ?? deviceId,
      deviceSeq,
      actorId: record.actorId,
      authGrantId: record.authGrantId,
      storeName: STORE_NAMES.customerWorkspaces,
      recordId: record.recordId,
      operation: record.operation === "delete" ? "delete" : "upsert",
      baseRevision: Number(record.baseRevision ?? payload.hubRecordRevision ?? payload.syncedRecordRevision ?? 0) || 0,
      clientRevision: Math.max(1, Number(record.revision) || Number(payload.metadata?.localRevision) || 1),
      payload,
    }, { now: record.updatedAt ?? record.createdAt ?? now });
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
    }, { now });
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

export async function acknowledgeCustomerWorkspaceOperation(db, operation, ack, { now = new Date() } = {}) {
  if (operation?.storeName !== STORE_NAMES.customerWorkspaces) return null;
  const timestamp = isoTime(now);
  const transaction = db.transaction([
    STORE_NAMES.syncMeta,
    ...WORKSPACE_RECORD_STORES,
    STORE_NAMES.syncConflicts,
    STORE_NAMES.syncOperations,
    STORE_NAMES.syncOutbox,
    STORE_NAMES.syncState,
  ], "readwrite");
  try {
    let acceptedPayload = validateWorkspacePayload(operation.payload, operation.recordId);
    const currentSyncState = await requestToPromise(
      transaction.objectStore(STORE_NAMES.syncState).get(DEVICE_SYNC_STATE_ID),
    );
    if (
      currentSyncState?.hubConfigured !== true
      || currentSyncState.realmId !== operation.realmId
      || (
        currentSyncState.deviceId
        && String(currentSyncState.deviceId) !== String(operation.deviceId)
      )
    ) {
      throw new DeviceSyncValidationError(
        "AUTH_SUPERSEDED",
        "다른 PC 또는 기기 프로필에서 도착한 고객 ACK는 현재 상태에 적용하지 않았습니다.",
      );
    }
    const metaStore = transaction.objectStore(STORE_NAMES.syncMeta);
    const existing = await requestToPromise(metaStore.get(makeCustomerWorkspaceMetaId(operation.recordId)));
    if (existing?.commonBaseRealmId && existing.commonBaseRealmId !== operation.realmId) {
      throw new DeviceSyncValidationError(
        "AUTH_SUPERSEDED",
        "다른 PC 등록에서 확인한 고객 기준본은 현재 PC 확인으로 바꿀 수 없습니다.",
      );
    }
    if (acceptedPayload.metadata?.customerUseProjection) {
      const controls = customerUseControlRows(await requestToPromise(metaStore.getAll()), operation.realmId);
      // The signed envelope stays body-free and immutable. The comparison base
      // retains only the selected originals already verified in our old base,
      // never a newer unsent local edit that arrived while this ACK was pending.
      acceptedPayload = validateWorkspacePayload(restoreCustomerUseWorkspace(
        acceptedPayload, existing?.commonBasePayload, controls,
      ), operation.recordId);
    }
    const existingBaseSeq = Number(existing?.commonBaseServerSeq ?? existing?.syncedServerSeq) || 0;
    const ackServerSeq = Number(ack.serverSeq) || 0;
    if (
      ackServerSeq === existingBaseSeq
      && existing?.commonBasePayloadHash
      && existing.commonBasePayloadHash !== operation.payloadHash
    ) {
      throw new DeviceSyncValidationError(
        DEVICE_SYNC_ERROR_CODES.INVALID_ACK,
        "같은 PC sequence의 고객 작업공간 ACK가 기존 기준본과 일치하지 않습니다.",
      );
    }
    const ackAdvancesBase = ackServerSeq >= existingBaseSeq;
    if (ackAdvancesBase) {
      metaStore.put({
        ...(existing ?? {}),
        id: makeCustomerWorkspaceMetaId(operation.recordId),
        customerId: operation.recordId,
        storeId: operation.payload?.storeId ?? existing?.storeId ?? DEFAULT_STORE_ID,
        hubRecordRevision: ack.recordRevision,
        syncedRecordRevision: ack.recordRevision,
        syncedServerSeq: ack.serverSeq,
        lastHubOperationId: operation.operationId,
        lastPayloadHash: operation.payloadHash,
        commonBasePayload: clone(acceptedPayload),
        commonBaseRealmId: operation.realmId,
        commonBaseRecordRevision: ack.recordRevision,
        commonBaseServerSeq: ack.serverSeq,
        commonBasePayloadHash: operation.payloadHash,
        commonBaseSource: "push_ack",
        authorityRecoveryPending: false,
        commonBaseRecordedAt: timestamp,
        lastSyncedAt: timestamp,
        updatedAt: timestamp,
      });
    }
    const customerStore = transaction.objectStore(STORE_NAMES.customers);
    const customer = await requestToPromise(customerStore.get(operation.recordId));
    if (customer && !customer.deletedAt && ackServerSeq >= (Number(customer.workspaceSyncedServerSeq) || 0)) {
      customerStore.put({
        ...customer,
        workspaceHubRecordRevision: ack.recordRevision,
        workspaceSyncedRecordRevision: ack.recordRevision,
        workspaceSyncedServerSeq: ack.serverSeq,
        workspaceLastSyncedAt: timestamp,
      });
    }
    const resolutionConflictId = acceptedPayload.metadata?.resolutionOfConflictId;
    if (resolutionConflictId) {
      const conflictStore = transaction.objectStore(STORE_NAMES.syncConflicts);
      const conflict = await requestToPromise(conflictStore.get(String(resolutionConflictId)));
      if (conflict && ["resolved_pending_ack", "open"].includes(conflict.status)) {
        conflictStore.put({
          ...conflict,
          status: "resolved",
          resolutionState: "acknowledged",
          resolutionOperationId: operation.operationId,
          selectedPayload: clone(acceptedPayload),
          acknowledgedAtLocal: timestamp,
          updatedAtLocal: timestamp,
        });
      }
      const linkedConflicts = await requestToPromise(conflictStore.getAll());
      for (const linked of linkedConflicts) {
        if (linked.supersededByConflictId !== String(resolutionConflictId)) continue;
        conflictStore.put({
          ...linked,
          status: "resolved",
          resolutionState: "acknowledged",
          resolutionOperationId: operation.operationId,
          acknowledgedAtLocal: timestamp,
          updatedAtLocal: timestamp,
        });
      }
    }
    const reviewGroups = [
      { references: acceptedPayload.metadata?.authorReviewOf, decision: acceptedPayload.metadata?.authorReviewDecision },
      { references: acceptedPayload.metadata?.authorityRecoveryOf, decision: acceptedPayload.metadata?.authorityRecoveryDecision, recovery: true },
    ];
    const rawReferences = reviewGroups.map((group) => group.references);
    if (rawReferences.some((references) => references !== undefined && (!Array.isArray(references) || references.length < 1))) {
      throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "원작성 검토 참조 형식이 올바르지 않습니다.");
    }
    const authorReviewOf = rawReferences
      .flatMap((references) => Array.isArray(references) ? references : []);
    for (const { references, decision, recovery } of reviewGroups) {
      if (!references) continue;
      if (decision?.version !== 1 || decision.confirmed !== true || decision.reviewerActorId !== operation.actorId
        || !String(decision.reason ?? "").trim() || !Number.isFinite(Date.parse(decision.reviewedAt))
        || (recovery && (decision.previousAuthorityUnverified !== true
          || decision.recoveryRegistrationId !== currentSyncState.recoveryRegistrationId
          || decision.authorityInstanceId !== currentSyncState.authorityInstanceId
          || references.some((reference) => reference.recoveryRegistrationId !== decision.recoveryRegistrationId
            || reference.authorityInstanceId !== decision.authorityInstanceId
            || reference.authorizationKind !== (String(reference.authGrantId).startsWith("offline_author_") ? "offline" : "online"))))) {
        throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "현재 PC의 검토 승인과 원작성 참조가 일치하지 않습니다.");
      }
    }
    if (authorReviewOf.length > 0) {
      const operationStore = transaction.objectStore(STORE_NAMES.syncOperations);
      const outboxStore = transaction.objectStore(STORE_NAMES.syncOutbox);
      for (const reference of authorReviewOf) {
        const reviewed = await requestToPromise(operationStore.get(String(reference?.operationId ?? "")));
        const alreadyResolvedByThisOperation = reviewed?.resolvedAt
          && reviewed.supersededByOperationId === operation.operationId;
        if (!alreadyResolvedByThisOperation && !authorReviewOperationMatches(reviewed, reference, {
          realmId: operation.realmId,
          deviceId: operation.deviceId,
          recordId: operation.recordId,
        })) {
          throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_ACK, "검토 완료 ACK가 보존된 원작성 작업과 일치하지 않습니다.");
        }
        if (!alreadyResolvedByThisOperation) {
          operationStore.put({
            ...reviewed,
            status: "resolved",
            retryable: false,
            nextAttemptAt: null,
            resolvedAt: timestamp,
            resolvedByAuthorReview: true,
            supersededByOperationId: operation.operationId,
            reviewServerSeq: ack.serverSeq,
            reviewRecordRevision: ack.recordRevision,
            updatedAtLocal: timestamp,
          });
          if (reviewed.sourceOutboxId) {
            const source = await requestToPromise(outboxStore.get(reviewed.sourceOutboxId));
            if (source?.operationId === reviewed.operationId
              && source?.payloadHash === reviewed.payloadHash) outboxStore.put({
              ...source,
              status: "resolved_by_author_review",
              automaticTransmissionAllowed: false,
              resolvedAt: timestamp,
              supersededByOperationId: operation.operationId,
              updatedAt: timestamp,
            });
          }
        }
      }
    }
    const currentPayload = await buildWorkspacePayloadInTransaction(transaction, operation.recordId, { now, includeIneligible: true });
    if (currentPayload && sameWorkspaceContent(currentPayload, acceptedPayload)) {
      const conflictStore = transaction.objectStore(STORE_NAMES.syncConflicts);
      for (const stale of await requestToPromise(conflictStore.getAll())) {
        if (stale.status !== "open" || stale.realmId !== operation.realmId
          || stale.storeName !== STORE_NAMES.customerWorkspaces
          || String(stale.recordId) !== String(operation.recordId)
          || (stale.authorReviewOperationIds ?? []).length > 0
          || (Number(stale.currentServerSeq) || 0) > ackServerSeq) continue;
        const staleHubPayload = hubPayloadForConflict(stale);
        if (!staleHubPayload || !sameWorkspaceContent(staleHubPayload, acceptedPayload)) continue;
        conflictStore.put({
          ...stale,
          status: "resolved",
          resolutionState: "acknowledged",
          resolutionChoice: "verified_ack_reconciled",
          resolutionReason: "동일 PC의 정확한 ACK로 같은 기록임을 확인",
          resolutionOperationId: operation.operationId,
          resolutionCompletionEvidence: "exact_same_realm_device_ack",
          acknowledgedAtLocal: timestamp,
          resolvedAtLocal: timestamp,
          updatedAtLocal: timestamp,
        });
      }
    }
    await transactionDone(transaction);
    return true;
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}

// A former clock-skew rejection can become authorized before a manager's
// recovery review reaches the PC. The PC then accepts the original and rejects
// the now-unnecessary review. Do not manufacture an ACK for that review: close
// only its redundant local work, using a fresh, exact ACK of the original.
export async function reconcileRedundantCustomerWorkspaceReviews(db, appliedOperations, {
  expectedSyncProfile,
  now = new Date(),
} = {}) {
  const originals = new Map(appliedOperations.filter(o => o?.storeName === STORE_NAMES.customerWorkspaces
    && o.status === "acked" && !o.resolvedAt && Number.isSafeInteger(o.serverSeq) && o.serverSeq > 0)
    .map(o => [o.operationId, o]));
  if (!originals.size || !expectedSyncProfile?.recoveryRegistrationId) return [];
  const candidates = [];
  for (const review of await getAll(db, STORE_NAMES.syncOperations)) {
    const refs = review.payload?.metadata?.authorityRecoveryOf;
    const decision = review.payload?.metadata?.authorityRecoveryDecision;
    if (review.storeName !== STORE_NAMES.customerWorkspaces || review.status !== "rejected"
      || review.lastErrorCode !== "INVALID_OFFLINE_AUTHORIZATION" || review.resolvedAt
      || refs?.length !== 1 || review.payload?.metadata?.authorReviewOf !== undefined
      || !review.payload?.metadata?.resolutionOfConflictId
      || decision?.version !== 1 || decision.confirmed !== true || decision.previousAuthorityUnverified !== true
      || decision.reviewerActorId !== review.actorId || !String(decision.reason ?? "").trim()
      || !Number.isFinite(Date.parse(String(decision.reviewedAt ?? "")))
      || decision.authorityInstanceId !== expectedSyncProfile.authorityInstanceId
      || decision.recoveryRegistrationId !== expectedSyncProfile.recoveryRegistrationId) continue;
    const ref = refs[0];
    const original = originals.get(ref.operationId);
    if (!original || original.realmId !== review.realmId || original.deviceId !== review.deviceId
      || original.recordId !== review.recordId || original.storeName !== review.storeName
      || ["payloadHash", "actorId", "authGrantId", "createdAtClient"].some(k => original[k] !== ref[k])
      || ref.authorityInstanceId !== decision.authorityInstanceId
      || ref.recoveryRegistrationId !== decision.recoveryRegistrationId
      || ref.authorizationKind !== (String(original.authGrantId).startsWith("offline_author_") ? "offline" : "online")
      || !sameWorkspaceContent(review.payload, original.payload)) continue;
    // Crypto is deliberately outside the IDB transaction. Recheck the exact
    // validated bytes inside the atomic transaction before changing any state.
    const reviewEnvelope = getImmutableSyncEnvelope(review);
    const originalEnvelope = getImmutableSyncEnvelope(original);
    await assertValidSyncEnvelope(reviewEnvelope);
    await assertValidSyncEnvelope(originalEnvelope);
    if (await computeOperationFingerprint(reviewEnvelope) !== review.immutableFingerprint
      || await computeOperationFingerprint(originalEnvelope) !== original.immutableFingerprint) continue;
    candidates.push({ review, original, reviewBytes: canonicalizeJson(reviewEnvelope), originalBytes: canonicalizeJson(originalEnvelope) });
  }
  if (!candidates.length) return [];
  const tx = db.transaction([...WORKSPACE_TRANSACTION_STORES, STORE_NAMES.syncOperations, STORE_NAMES.syncConflicts, STORE_NAMES.syncState], "readwrite");
  const completed = transactionDone(tx);
  completed.catch(() => undefined);
  try {
    const state = await requestToPromise(tx.objectStore(STORE_NAMES.syncState).get(DEVICE_SYNC_STATE_ID));
    if (state?.hubConfigured !== true || ["realmId", "deviceId", "transport", "authorityInstanceId", "recoveryRegistrationId", "profileChangedAt"]
      .some(k => (state?.[k] ?? null) !== (expectedSyncProfile[k] ?? null))) {
      throw new DeviceSyncValidationError("AUTH_SUPERSEDED", "기록 확인 중 PC 등록이 변경되었습니다.");
    }
    const operations = tx.objectStore(STORE_NAMES.syncOperations);
    const conflicts = tx.objectStore(STORE_NAMES.syncConflicts);
    const outbox = tx.objectStore(STORE_NAMES.syncOutbox);
    const timestamp = isoTime(now);
    const resolved = [];
    for (const candidate of candidates) {
      const review = await requestToPromise(operations.get(candidate.review.operationId));
      const original = await requestToPromise(operations.get(candidate.original.operationId));
      if (!review || !original || review.status !== "rejected" || review.resolvedAt
        || review.lastErrorCode !== "INVALID_OFFLINE_AUTHORIZATION"
        || original.status !== "acked" || original.resolvedAt
        || review.realmId !== state.realmId || review.deviceId !== state.deviceId
        || original.serverSeq !== candidate.original.serverSeq || original.recordRevision !== candidate.original.recordRevision
        || canonicalizeJson(getImmutableSyncEnvelope(review)) !== candidate.reviewBytes
        || canonicalizeJson(getImmutableSyncEnvelope(original)) !== candidate.originalBytes) continue;
      const meta = await requestToPromise(tx.objectStore(STORE_NAMES.syncMeta).get(makeCustomerWorkspaceMetaId(review.recordId)));
      if (meta?.authorityRecoveryPending || meta?.commonBaseSource !== "push_ack"
        || meta.commonBaseRealmId !== state.realmId || meta.lastHubOperationId !== original.operationId
        || meta.commonBasePayloadHash !== original.payloadHash || meta.commonBaseServerSeq !== original.serverSeq
        || meta.commonBaseRecordRevision !== original.recordRevision
        || !sameWorkspaceContent(meta.commonBasePayload, review.payload)) continue;
      const currentPayload = await buildWorkspacePayloadInTransaction(tx, review.recordId, { now, includeIneligible: true });
      if (!currentPayload || !sameWorkspaceContent(currentPayload, review.payload)) continue;
      const conflictId = review.payload.metadata.resolutionOfConflictId;
      const conflict = await requestToPromise(conflicts.get(conflictId));
      if (!conflict || conflict.realmId !== state.realmId || conflict.storeName !== review.storeName
        || conflict.recordId !== review.recordId || conflict.status !== "resolved_pending_ack"
        || conflict.resolutionState !== "pending_ack"
        || (conflict.resolutionOperationId && conflict.resolutionOperationId !== review.operationId)
        || conflict.authorReviewOperationIds?.length !== 1
        || conflict.authorReviewOperationIds[0] !== original.operationId
        || canonicalizeJson(conflict.selectedPayload ?? null) !== canonicalizeJson(review.payload)) continue;
      operations.put({ ...review, status: "resolved", retryable: false, nextAttemptAt: null,
        resolvedAt: timestamp, supersededByOperationId: original.operationId,
        resolutionCompletionEvidence: "same_content_original_ack", confirmationServerSeq: original.serverSeq,
        confirmationRecordRevision: original.recordRevision, updatedAtLocal: timestamp });
      if (review.sourceOutboxId) {
        const source = await requestToPromise(outbox.get(review.sourceOutboxId));
        if (source?.operationId === review.operationId && source.payloadHash === review.payloadHash) outbox.put({ ...source,
          status: "resolved_by_verified_original", automaticTransmissionAllowed: false,
          resolvedAt: timestamp, supersededByOperationId: original.operationId, updatedAt: timestamp });
      }
      conflicts.put({ ...conflict, status: "resolved", resolutionState: "superseded_by_verified_original",
        resolutionCompletionEvidence: "same_content_original_ack", confirmationOperationId: original.operationId,
        confirmationServerSeq: original.serverSeq, resolvedAtLocal: timestamp, updatedAtLocal: timestamp });
      resolved.push(review.operationId);
    }
    await completed;
    return resolved;
  } catch (error) {
    await abortTransaction(tx);
    throw error;
  }
}

async function hasDirtyLocalWorkspaceInTransaction(transaction, customerId) {
  const [outbox, operations] = await Promise.all([
    requestToPromise(transaction.objectStore(STORE_NAMES.syncOutbox).getAll()),
    requestToPromise(transaction.objectStore(STORE_NAMES.syncOperations).getAll()),
  ]);
  return outbox.some((record) => (
    (
      record.storeName === STORE_NAMES.customerWorkspaces
      && String(record.recordId) === String(customerId)
      && DIRTY_OUTBOX_STATUS.has(record.status)
    )
    || (
      outboxIsWorkspaceSource(record)
      && sourceOutboxBelongsToCustomer(record, customerId)
    )
  )) || operations.some((record) => (
    record.storeName === STORE_NAMES.customerWorkspaces
    && String(record.recordId) === String(customerId)
    && ["pending", "failed"].includes(record.status)
  ));
}

async function putPullConflictInTransaction(transaction, change, currentPayload, {
  now = new Date(),
  type = "remote_changed_while_local_pending",
  basePayload = null,
  baseRevision = null,
  comparison = null,
  localOutboxEvidence = [],
} = {}) {
  const timestamp = isoTime(now);
  const conflictId = `${CUSTOMER_WORKSPACE_CONFLICT_PREFIX}${encodeURIComponent(change.recordId)}:${change.serverSeq}`;
  const store = transaction.objectStore(STORE_NAMES.syncConflicts);
  const previous = await requestToPromise(store.get(conflictId));
  if (
    previous
    && ["resolved_pending_ack", "resolved"].includes(previous.status)
    && previous.operationId === change.operationId
    && previous.payloadHash === change.payloadHash
  ) {
    return previous;
  }
  const record = {
    id: conflictId,
    operationId: change.operationId,
    type: previous?.type === "remote_customer_not_enrolled_locally" ? previous.type : type,
    source: "pull",
    severity: "normal",
    status: "open",
    realmId: change.realmId,
    storeName: STORE_NAMES.customerWorkspaces,
    recordId: change.recordId,
    baseRevision: Number(baseRevision ?? previous?.baseRevision ?? 0) || null,
    basePayload: clone(basePayload),
    currentRecordRevision: change.recordRevision,
    currentServerSeq: change.serverSeq,
    proposedPayload: clone(change.payload),
    currentPayload: clone(currentPayload),
    localOutboxEvidence: clone(localOutboxEvidence),
    ...(type === "remote_customer_not_enrolled_locally" || previous?.originalLocalPayload
      ? { originalLocalPayload: clone(previous?.originalLocalPayload ?? currentPayload) } : {}),
    currentPayloadCanonical: currentPayload ? canonicalizeJson(currentPayload) : null,
    comparisonSignature: comparison?.comparisonSignature ?? null,
    conflictKeys: clone(comparison?.conflictKeys ?? []),
    resolutionState: "open",
    payloadHash: change.payloadHash,
    detectedAtHub: change.committedAtHub ?? null,
    receivedAtLocal: timestamp,
    updatedAtLocal: timestamp,
  };
  store.put(record);
  return record;
}

async function writeWorkspacePayloadInTransaction(transaction, change, {
  now = new Date(),
  commonBasePayload = change.payload,
  commonBaseSource = "pull",
} = {}) {
  const payload = validateWorkspacePayload(change.payload, change.recordId);
  const timestamp = isoTime(now);
  const customerId = payload.customerId;
  const incomingByStore = new Map();
  for (const storeName of WORKSPACE_CHILD_STORES) {
    incomingByStore.set(storeName, new Map(payload[storeName].map((record) => [String(record.id), record])));
  }
  const customerStore = transaction.objectStore(STORE_NAMES.customers);
  const customer = {
    ...payload.customer,
    id: customerId,
    synthetic: true,
    syncScope: STORE_NAMES.customerWorkspaces,
    storeId: payload.storeId ?? payload.customer.storeId ?? DEFAULT_STORE_ID,
    workspaceHubRecordRevision: change.recordRevision,
    workspaceSyncedRecordRevision: change.recordRevision,
    workspaceSyncedServerSeq: change.serverSeq,
    workspaceLastSyncedAt: change.committedAtHub ?? timestamp,
  };
  customerStore.put(customer);

  for (const storeName of WORKSPACE_CHILD_STORES) {
    const store = transaction.objectStore(storeName);
    const currentRecords = await recordsByCustomer(transaction, storeName, customerId);
    const incoming = incomingByStore.get(storeName);
    for (const record of incoming.values()) {
      store.put({
        ...record,
        customerId,
        storeId: record.storeId ?? payload.storeId ?? DEFAULT_STORE_ID,
      });
    }
    for (const current of currentRecords) {
      if (incoming.has(String(current.id)) || current.deletedAt) continue;
      store.put({
        ...current,
        deletedAt: current.deletedAt ?? change.committedAtHub ?? timestamp,
        updatedAt: change.committedAtHub ?? timestamp,
        revision: (Number(current.revision) || 0) + 1,
      });
    }
  }

  const metaStore = transaction.objectStore(STORE_NAMES.syncMeta);
  const existingMeta = await requestToPromise(metaStore.get(makeCustomerWorkspaceMetaId(customerId)));
  metaStore.put({
    ...(existingMeta ?? {}),
    id: makeCustomerWorkspaceMetaId(customerId),
    customerId,
    storeId: payload.storeId ?? DEFAULT_STORE_ID,
    hubRecordRevision: change.recordRevision,
    syncedRecordRevision: change.recordRevision,
    syncedServerSeq: change.serverSeq,
    lastHubOperationId: change.operationId,
    lastPayloadHash: change.payloadHash,
    commonBasePayload: clone(validateWorkspacePayload(commonBasePayload, customerId)),
    commonBaseRealmId: change.realmId,
    commonBaseRecordRevision: change.recordRevision,
    commonBaseServerSeq: change.serverSeq,
    commonBasePayloadHash: change.payloadHash,
    commonBaseSource,
    authorityRecoveryPending: false,
    customerUseRefreshRequired: false,
    commonBaseRecordedAt: timestamp,
    lastPulledAt: timestamp,
    updatedAt: timestamp,
  });
  const phoneNormalized = normalizePhone(payload.customer.phoneNormalized ?? payload.customer.phone);
  if (phoneNormalized) {
    metaStore.put({
      id: makeCustomerPhoneMetaId(phoneNormalized),
      customerId,
      phoneNormalized,
      updatedAt: timestamp,
      deviceId: change.deviceId ?? null,
    });
  }
}

function commonBaseForConflict(meta, change) {
  if (
    !meta?.commonBasePayload
    || meta.commonBaseRealmId !== change.realmId
    || String(meta.customerId ?? "") !== String(change.recordId ?? "")
    || String(meta.storeId ?? DEFAULT_STORE_ID) !== String(change.payload?.storeId ?? DEFAULT_STORE_ID)
  ) return null;
  try {
    return validateWorkspacePayload(unwrapCustomerDataRequestRedactedProjection(meta.commonBasePayload), change.recordId);
  } catch {
    return null;
  }
}

function trustedLegacyWorkspaceOperation(meta, operation, { realmId, deviceId = null } = {}) {
  if (
    meta?.commonBaseRealmId
    || !meta?.lastHubOperationId
    || !operation
    || operation.operationId !== meta.lastHubOperationId
    || operation.status !== "acked"
    || operation.storeName !== STORE_NAMES.customerWorkspaces
    || String(operation.recordId) !== String(meta.customerId)
    || operation.realmId !== realmId
    || (deviceId && String(operation.deviceId) !== String(deviceId))
    || operation.payloadHash !== meta.lastPayloadHash
    || Number(operation.serverSeq) !== Number(meta.syncedServerSeq)
  ) return null;
  try {
    return {
      ...operation,
      payload: validateWorkspacePayload(operation.payload, operation.recordId),
    };
  } catch {
    return null;
  }
}

async function unresolvedWorkspaceOperationsInTransaction(transaction, customerId) {
  const operations = await requestToPromise(transaction.objectStore(STORE_NAMES.syncOperations).getAll());
  return operations.filter((operation) => (
    operation.storeName === STORE_NAMES.customerWorkspaces
    && String(operation.recordId) === String(customerId)
    && !operation.resolvedAt
    && ["pending", "failed"].includes(operation.status)
  ));
}

async function workspaceOutboxEvidenceInTransaction(transaction, customerId) {
  const records = await requestToPromise(transaction.objectStore(STORE_NAMES.syncOutbox).getAll());
  return records.filter((record) => (
    (
      record.storeName === STORE_NAMES.customerWorkspaces
      && String(record.recordId) === String(customerId)
    )
    || (outboxIsWorkspaceSource(record) && sourceOutboxBelongsToCustomer(record, customerId))
  )).map(clone);
}

async function supersedeWorkspaceOperationsInTransaction(transaction, customerId, conflictId, {
  now = new Date(),
  replacementOperationId = null,
  linkedResolutionState = "pending_ack",
} = {}) {
  const timestamp = isoTime(now);
  const store = transaction.objectStore(STORE_NAMES.syncOperations);
  const conflictStore = transaction.objectStore(STORE_NAMES.syncConflicts);
  const operations = await requestToPromise(store.getAll());
  for (const operation of operations) {
    if (
      operation.storeName !== STORE_NAMES.customerWorkspaces
      || String(operation.recordId) !== String(customerId)
      || operation.resolvedAt
      || !["pending", "failed", "conflict"].includes(operation.status)
    ) continue;
    store.put({
      ...operation,
      status: "resolved",
      retryable: false,
      nextAttemptAt: null,
      resolvedAt: timestamp,
      resolvedByConflictId: conflictId,
      ...(replacementOperationId ? { supersededByOperationId: replacementOperationId } : {}),
      updatedAtLocal: timestamp,
    });
    if (operation.conflictId && operation.conflictId !== conflictId) {
      const linkedConflict = await requestToPromise(conflictStore.get(operation.conflictId));
      if (linkedConflict?.status === "open") {
        const linkedAcknowledged = linkedResolutionState === "acknowledged";
        conflictStore.put({
          ...linkedConflict,
          status: linkedAcknowledged ? "resolved" : "resolved_pending_ack",
          resolutionState: linkedResolutionState,
          supersededByConflictId: conflictId,
          ...(linkedAcknowledged ? {
            acknowledgedAtLocal: timestamp,
            resolutionCompletionEvidence: "verified_pull",
          } : {}),
          updatedAtLocal: timestamp,
        });
      }
    }
  }
}

async function discardWorkspaceOutboxInTransaction(transaction, customerId, conflictId, { now = new Date() } = {}) {
  const timestamp = isoTime(now);
  const store = transaction.objectStore(STORE_NAMES.syncOutbox);
  const records = await requestToPromise(store.getAll());
  for (const record of records) {
    if (
      !(
        record.storeName === STORE_NAMES.customerWorkspaces
        && String(record.recordId) === String(customerId)
      )
      && !(outboxIsWorkspaceSource(record) && sourceOutboxBelongsToCustomer(record, customerId))
    ) continue;
    if (!["pending", "staged", "blocked_safety"].includes(record.status)) continue;
    store.put({
      ...record,
      status: "resolved_by_conflict",
      automaticTransmissionAllowed: false,
      transmissionBlockedReason: null,
      resolvedByConflictId: conflictId,
      resolvedAt: timestamp,
      updatedAt: timestamp,
    });
  }
}

async function putResolutionOutboxInTransaction(transaction, conflict, selectedPayload, {
  actor,
  deviceId,
  reason,
  resolutionChoice,
  authorReviewOperations = [],
  now = new Date(),
} = {}) {
  const timestamp = isoTime(now);
  const { actorId, authGrantId } = syncAuthForActor(actor);
  const recoveryOperations = authorReviewOperations.filter((operation) => operation.reviewBoundary?.type === "previous_pc_authority_unverified");
  const ordinaryReviews = authorReviewOperations.filter((operation) => !recoveryOperations.includes(operation));
  const recovery = recoveryOperations[0]?.reviewBoundary;
  if (recovery && recoveryOperations.some((operation) => operation.reviewBoundary.recoveryRegistrationId !== recovery.recoveryRegistrationId
    || operation.reviewBoundary.authorityInstanceId !== recovery.authorityInstanceId)) {
    throw new DeviceSyncValidationError("AUTH_SUPERSEDED", "다른 PC 복구에서 온 검토 항목을 한 번에 처리할 수 없습니다.");
  }
  const selectedMetadata = clone(selectedPayload.metadata) ?? {};
  for (const field of ["authorReviewOf", "authorReviewDecision", "authorityRecoveryOf", "authorityRecoveryDecision"]) delete selectedMetadata[field];
  const payload = validateWorkspacePayload({
    ...clone(selectedPayload),
    metadata: {
      ...selectedMetadata,
      localRevision: Math.max(
        Number(selectedPayload.metadata?.localRevision) || 1,
        hubRecordRevisionForConflict(conflict) + 1,
      ),
      resolutionOfConflictId: conflict.id,
      ...(ordinaryReviews.length > 0 ? {
        authorReviewOf: ordinaryReviews.map(authorReviewReference),
        authorReviewDecision: {
          version: 1,
          reviewerActorId: actorId,
          reviewedAt: timestamp,
          reason,
          confirmed: true,
        },
      } : {}),
      ...(recovery ? {
        authorityRecoveryOf: recoveryOperations.map(recoveryReviewReference),
        authorityRecoveryDecision: { version: 1, confirmed: true, previousAuthorityUnverified: true,
          recoveryRegistrationId: recovery.recoveryRegistrationId, authorityInstanceId: recovery.authorityInstanceId,
          reviewerActorId: actorId, reason, reviewedAt: timestamp },
      } : {}),
    },
  }, conflict.recordId);
  const outboxId = makeSyncOutboxId(STORE_NAMES.customerWorkspaces, conflict.recordId);
  transaction.objectStore(STORE_NAMES.syncOutbox).put({
    id: outboxId,
    outboxVersion: 7,
    syncMode: "v7-customer-workspace-resolution",
    storeId: payload.storeId ?? actor.storeId ?? DEFAULT_STORE_ID,
    storeName: STORE_NAMES.customerWorkspaces,
    recordId: conflict.recordId,
    operation: "update",
    revision: payload.metadata.localRevision,
    baseRevision: hubRecordRevisionForConflict(conflict),
    actorId,
    deviceId,
    actorAuthenticated: true,
    authorizationSource: actor.authorizationSource,
    authGrantId,
    automaticTransmissionAllowed: true,
    transmissionBlockedReason: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    status: "pending",
    resolutionOfConflictId: conflict.id,
    ...(authorReviewOperations.length > 0 ? {
      authorReviewOperationIds: authorReviewOperations.map((operation) => operation.operationId),
    } : {}),
    resolutionReason: reason,
    resolutionChoice,
    payload,
  });
  await markSourceOutboxCovered(transaction, payload, outboxId, { now });
  await supersedeWorkspaceOperationsInTransaction(transaction, conflict.recordId, conflict.id, { now });
  return { outboxId, payload };
}

export async function applyPulledCustomerWorkspaceChange(db, change, {
  now = new Date(),
  expectedSyncProfile = null,
  actor = null,
  deviceId = null,
  retainPristineInitialExample = false,
} = {}) {
  if (change?.storeName !== STORE_NAMES.customerWorkspaces) return { applied: false, skipped: true };
  if (!Number.isSafeInteger(Number(change.serverSeq)) || Number(change.serverSeq) < 1) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD,
      "고객 작업공간 pull change에 serverSeq가 필요합니다.",
    );
  }
  let payload = validateWorkspacePayload(change.customerUseProjection ?? change.payload, change.recordId);
  // Recheck local metadata, customer enrollment, pending edits, and projection
  // in the same transaction. A local save/enrollment cannot slip between a
  // preliminary readonly check and the remote overwrite.
  const exampleFinancialStores = retainPristineInitialExample ? INITIAL_EXAMPLE_FINANCIAL_STORES.filter(name => db.objectStoreNames.contains(name)) : [];
  const transaction = db.transaction([
    ...WORKSPACE_TRANSACTION_STORES,
    STORE_NAMES.customerDataRequests,
    STORE_NAMES.syncOperations,
    STORE_NAMES.syncConflicts,
    ...exampleFinancialStores,
    ...(expectedSyncProfile ? [STORE_NAMES.syncState] : []),
  ], "readwrite");
  try {
    let currentSyncState = null;
    if (expectedSyncProfile) {
      currentSyncState = await requestToPromise(
        transaction.objectStore(STORE_NAMES.syncState).get(expectedSyncProfile.id),
      );
      const sameProfile = currentSyncState?.hubConfigured === true
        && currentSyncState.realmId === expectedSyncProfile.realmId
        && String(currentSyncState.deviceId) === String(expectedSyncProfile.deviceId)
        && currentSyncState.transport === expectedSyncProfile.transport
        && (currentSyncState.recoveryRegistrationId ?? null) === (expectedSyncProfile.recoveryRegistrationId ?? null)
        && (currentSyncState.profileChangedAt ?? null) === (expectedSyncProfile.profileChangedAt ?? null);
      if (!sameProfile) {
        throw new DeviceSyncValidationError("AUTH_SUPERSEDED", "동기화 중 등록 기기 프로필이 변경되었습니다.");
      }
    }
    const meta = await requestToPromise(transaction.objectStore(STORE_NAMES.syncMeta).get(makeCustomerWorkspaceMetaId(change.recordId)));
    const permanentlyDeletedCustomer = await requestToPromise(transaction.objectStore(STORE_NAMES.customers).get(change.recordId));
    if (permanentlyDeletedCustomer?.deletedAt && permanentlyDeletedCustomer.dataRequestRedacted === true
      && permanentlyDeletedCustomer.dataRequestRedaction?.storeName === STORE_NAMES.customers && permanentlyDeletedCustomer.dataRequestRedaction.field === null) {
      await transactionDone(transaction);
      return { applied: false, skipped: true, reason: 'customer_deleted_locally', customerId: change.recordId };
    }
    if (change.customerUseProjection) {
      const useControls = customerUseControlRows(await requestToPromise(transaction.objectStore(STORE_NAMES.syncMeta).getAll()), change.realmId);
      const original = await buildWorkspacePayloadInTransaction(transaction, change.recordId, { now, includeIneligible: true });
      payload = validateWorkspacePayload(restoreCustomerUseWorkspace(payload, original, useControls), change.recordId);
    }
    const legacyOperation = meta?.lastHubOperationId
      ? await requestToPromise(transaction.objectStore(STORE_NAMES.syncOperations).get(meta.lastHubOperationId))
      : null;
    const trustedLegacy = trustedLegacyWorkspaceOperation(meta, legacyOperation, {
      realmId: change.realmId,
      deviceId: expectedSyncProfile?.deviceId ?? null,
    });
    const observedMetaRealm = meta?.commonBaseRealmId
      ?? trustedLegacy?.realmId
      ?? null;
    const hasUnverifiedLegacyProvenance = Boolean(
      meta
      && (Number(meta.syncedServerSeq) || 0) > 0
      && !observedMetaRealm
    );
    if (observedMetaRealm && observedMetaRealm !== change.realmId) {
      throw new DeviceSyncValidationError(
        "AUTH_SUPERSEDED",
        "다른 PC 등록에서 확인한 고객 기준본이 남아 있어 현재 PC 변경을 적용하지 않았습니다.",
      );
    }
    if (
      observedMetaRealm === change.realmId
      && !meta.customerUseRefreshRequired && (Number(meta.syncedServerSeq) || 0) >= Number(change.serverSeq)
    ) {
      const exactAck = meta?.commonBaseSource === "push_ack"
        && legacyOperation?.status === "acked"
        && legacyOperation.realmId === change.realmId
        && String(legacyOperation.deviceId) === String(expectedSyncProfile?.deviceId)
        && legacyOperation.operationId === meta.lastHubOperationId
        && legacyOperation.payloadHash === meta.commonBasePayloadHash
        && Number(legacyOperation.serverSeq) === Number(meta.commonBaseServerSeq ?? meta.syncedServerSeq);
      if (exactAck && meta.commonBasePayload && sameWorkspaceContent(meta.commonBasePayload, payload)) {
        const currentPayload = await buildWorkspacePayloadInTransaction(transaction, change.recordId, { now, includeIneligible: true });
        if (currentPayload && sameWorkspaceContent(currentPayload, payload)) {
          const conflictStore = transaction.objectStore(STORE_NAMES.syncConflicts);
          for (const conflict of await requestToPromise(conflictStore.getAll())) {
            if (conflict.status !== "open" || conflict.realmId !== change.realmId
              || conflict.storeName !== STORE_NAMES.customerWorkspaces
              || String(conflict.recordId) !== String(change.recordId)
              || (conflict.authorReviewOperationIds ?? []).length > 0) continue;
            const conflictHubPayload = hubPayloadForConflict(conflict);
            if (!conflictHubPayload || !sameWorkspaceContent(conflictHubPayload, payload)) continue;
            conflictStore.put({
              ...conflict,
              status: "resolved",
              resolutionState: "acknowledged",
              resolutionChoice: "verified_ack_reconciled",
              resolutionReason: "동일 PC의 정확한 ACK와 pull로 같은 기록임을 확인",
              resolutionCompletionEvidence: "exact_same_realm_device_ack_and_pull",
              acknowledgedAtLocal: isoTime(now),
              resolvedAtLocal: isoTime(now),
              updatedAtLocal: isoTime(now),
            });
          }
        }
      }
      await transactionDone(transaction);
      return { applied: false, skipped: true };
    }
    const localCustomer = await requestToPromise(transaction.objectStore(STORE_NAMES.customers).get(change.recordId));
    const pristineInitialExample = retainPristineInitialExample && expectedSyncProfile
      && await isRetainedPristineInitialExample(transaction, localCustomer, change, meta, exampleFinancialStores);
    if (retainPristineInitialExample && !pristineInitialExample) {
      await transactionDone(transaction);
      return { applied: false, skipped: true, reason: "initial_example_has_local_work" };
    }
    const notEnrolled = localCustomer && !isSyntheticCustomer(localCustomer, change.recordId) && !pristineInitialExample;
    const dirty = !pristineInitialExample && await hasDirtyLocalWorkspaceInTransaction(transaction, change.recordId);
    if (meta?.authorityRecoveryPending || meta?.customerDataRequestCleanupPending || hasUnverifiedLegacyProvenance || notEnrolled || (dirty && meta?.lastPayloadHash !== change.payloadHash)) {
      const currentPayload = await buildWorkspacePayloadInTransaction(transaction, change.recordId, { now, includeIneligible: true });
      const effectiveMeta = trustedLegacy ? {
        ...meta,
        commonBasePayload: trustedLegacy.payload,
        commonBaseRealmId: trustedLegacy.realmId,
      } : meta;
      const basePayload = notEnrolled || hasUnverifiedLegacyProvenance
        ? null
        : commonBaseForConflict(effectiveMeta, { ...change, payload });
      const comparison = notEnrolled ? null : compareCustomerWorkspaceThreeWay({
        basePayload,
        localPayload: currentPayload,
        hubPayload: payload,
      });
      const localOutboxEvidence = await workspaceOutboxEvidenceInTransaction(transaction, change.recordId);
      // Source operation identity/hash remain the PC's wire provenance; only
      // this local comparison payload contains our retained selected originals.
      const conflict = await putPullConflictInTransaction(transaction, { ...change, payload }, currentPayload, {
        now,
        type: notEnrolled ? "remote_customer_not_enrolled_locally" : "remote_changed_while_local_pending",
        basePayload,
        baseRevision: hasUnverifiedLegacyProvenance
          ? null
          : meta?.commonBaseRecordRevision ?? meta?.syncedRecordRevision ?? null,
        comparison,
        localOutboxEvidence,
      });
      if (["resolved_pending_ack", "resolved"].includes(conflict.status)) {
        await transactionDone(transaction);
        return {
          applied: conflict.status === "resolved",
          skipped: true,
          conflicted: conflict.status !== "resolved",
          conflictId: conflict.id,
          resolutionPendingAck: conflict.status === "resolved_pending_ack",
        };
      }
      const unresolvedOperations = await unresolvedWorkspaceOperationsInTransaction(transaction, change.recordId);
      let autoMergeNeedsEditAuthorization = true;
      if (!notEnrolled && comparison?.autoMergeable === true && comparison.mergedPayload) {
        try {
          const cleanupGuards = change.realmId ? await loadCustomerDataRequestWriteGuards(transaction, {
            customerId: change.recordId, storeId: payload.storeId, comparisonRealmId: change.realmId,
          }) : [];
          autoMergeNeedsEditAuthorization = editResourcesChangedFromHub(
            change.recordId,
            comparison.mergedPayload,
            payload,
            cleanupGuards,
          ).length > 0;
        } catch {
          autoMergeNeedsEditAuthorization = true;
        }
      }
      const canAutoMerge = !notEnrolled
        && !meta?.authorityRecoveryPending
        && !hasUnverifiedLegacyProvenance
        && comparison?.autoMergeable === true
        && comparison.mergedPayload
        && !autoMergeNeedsEditAuthorization
        && unresolvedOperations.length === 0
        && actor
        && deviceId;
      if (canAutoMerge) {
        assertSyntheticSyncActor(actor);
        const selectedPayload = validateWorkspacePayload(comparison.mergedPayload, change.recordId);
        assertWorkspaceResolutionDoesNotRegress(selectedPayload, currentPayload);
        assertWorkspaceResolutionDoesNotRegress(selectedPayload, payload);
        const queued = await putResolutionOutboxInTransaction(transaction, conflict, selectedPayload, {
          actor,
          deviceId,
          reason: "서로 다른 항목의 검증된 3-way 자동 병합",
          resolutionChoice: "auto",
          now,
        });
        await writeWorkspacePayloadInTransaction(transaction, {
          ...change,
          payload: queued.payload,
        }, {
          now,
          commonBasePayload: payload,
          commonBaseSource: "pull_before_resolution",
        });
        transaction.objectStore(STORE_NAMES.syncConflicts).put({
          ...conflict,
          status: "resolved_pending_ack",
          resolutionState: "pending_ack",
          resolutionChoice: "auto",
          resolutionReason: "서로 다른 항목의 검증된 3-way 자동 병합",
          resolutionOperationId: null,
          selectedPayload: clone(queued.payload),
          resolvedByStaffId: actor.id,
          resolvedAtLocal: isoTime(now),
          updatedAtLocal: isoTime(now),
        });
        await transactionDone(transaction);
        return {
          applied: true,
          skipped: false,
          conflicted: false,
          autoMerged: true,
          conflictId: conflict.id,
          resolutionPendingAck: true,
          record: queued.payload,
        };
      }
      await transactionDone(transaction);
      return { applied: false, skipped: false, conflicted: true, conflictId: conflict.id };
    }
    await writeWorkspacePayloadInTransaction(transaction, {
      ...change,
      payload,
    }, { now });
    if (pristineInitialExample) {
      const store = transaction.objectStore(STORE_NAMES.syncConflicts);
      for (const row of await requestToPromise(store.getAll())) {
        if (row.realmId === change.realmId && row.recordId === change.recordId && row.status === "open"
          && row.type === "remote_customer_not_enrolled_locally") {
          store.put({ ...row, status: "resolved", resolutionState: "acknowledged", resolutionChoice: "keepHub",
            resolutionReason: "미작성 기본 예제의 원본을 보관하고 검증한 PC 기록을 받음", resolvedAtLocal: isoTime(now),
            updatedAtLocal: isoTime(now), resolutionCompletionEvidence: "retained_pristine_initial_example" });
        }
      }
    }
    await transactionDone(transaction);
    return { applied: true, skipped: false, record: payload };
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}

function verifiedWorkspaceHead(meta, operationById, { realmId, deviceId, useControls = [] } = {}) {
  if (!meta?.commonBasePayload || meta.commonBaseRealmId !== realmId) return null;
  const serverSeq = Number(meta.commonBaseServerSeq ?? meta.syncedServerSeq) || 0;
  const recordRevision = Number(meta.commonBaseRecordRevision ?? meta.syncedRecordRevision) || 0;
  if (serverSeq < 1 || recordRevision < 1) return null;
  let payload;
  try {
    payload = validateWorkspacePayload(unwrapCustomerDataRequestRedactedProjection(meta.commonBasePayload), meta.customerId);
  } catch {
    return null;
  }
  const operation = operationById.get(meta.lastHubOperationId);
  const exactAck = meta.commonBaseSource === "push_ack"
    && operation?.status === "acked"
    && operation.realmId === realmId
    && String(operation.deviceId) === String(deviceId)
    && operation.storeName === STORE_NAMES.customerWorkspaces
    && String(operation.recordId) === String(meta.customerId)
    && operation.payloadHash === meta.commonBasePayloadHash
    && Number(operation.serverSeq) === serverSeq
    && Number(operation.recordRevision) === recordRevision
    && sameWorkspaceContent(operation.payload, operation.payload?.metadata?.customerUseProjection
      ? projectCustomerUseWorkspace(payload, useControls) : payload);
  return {
    customerId: String(meta.customerId),
    payload,
    serverSeq,
    recordRevision,
    payloadHash: meta.commonBasePayloadHash ?? meta.lastPayloadHash ?? null,
    operationId: meta.lastHubOperationId ?? null,
    exactAck,
  };
}

async function reconcileCustomerWorkspaceConflicts(db, { now = new Date() } = {}) {
  // Login must be able to read the existing workspace before a native PIN or
  // store-presence check. Defer maintenance writes, never bypass the write guard.
  if (shopPrivacy.getSnapshot().protected) return;
  const transaction = db.transaction([
    ...WORKSPACE_RECORD_STORES,
    STORE_NAMES.syncMeta,
    STORE_NAMES.syncConflicts,
    STORE_NAMES.syncOperations,
    STORE_NAMES.syncState,
  ], "readwrite");
  try {
    const [state, operations, conflicts, metas] = await Promise.all([
      requestToPromise(transaction.objectStore(STORE_NAMES.syncState).get(DEVICE_SYNC_STATE_ID)),
      requestToPromise(transaction.objectStore(STORE_NAMES.syncOperations).getAll()),
      requestToPromise(transaction.objectStore(STORE_NAMES.syncConflicts).getAll()),
      requestToPromise(transaction.objectStore(STORE_NAMES.syncMeta).getAll()),
    ]);
    if (state?.hubConfigured !== true || !state.realmId || !state.deviceId) {
      await transactionDone(transaction);
      return;
    }
    const realmId = state.realmId;
    const deviceId = String(state.deviceId);
    const operationById = new Map(operations.map((operation) => [operation.operationId, operation]));
    const authorReviewsByRecord = new Map();
    for (const operation of operations) {
      if (
        operation.status !== "rejected"
        || operation.lastErrorCode !== AUTHOR_REVIEW_ERROR_CODE
        || operation.resolvedAt
        || operation.realmId !== realmId
        || String(operation.deviceId) !== deviceId
        || operation.storeName !== STORE_NAMES.customerWorkspaces
      ) continue;
      const key = String(operation.recordId);
      const values = authorReviewsByRecord.get(key) ?? [];
      values.push(operation);
      authorReviewsByRecord.set(key, values);
    }
    const heads = new Map();
    for (const meta of metas) {
      if (!String(meta.id ?? "").startsWith(CUSTOMER_WORKSPACE_META_PREFIX)) continue;
      const head = verifiedWorkspaceHead(meta, operationById, { realmId, deviceId,
        useControls: customerUseControlRows(metas, realmId) });
      if (head) heads.set(head.customerId, head);
    }
    for (const conflict of conflicts) {
      if (conflict.realmId !== realmId || conflict.storeName !== STORE_NAMES.customerWorkspaces) continue;
      const key = String(conflict.recordId);
      const candidates = [];
      const head = heads.get(key);
      if (head) candidates.push(head);
      const rawHubPayload = conflict.source === "pull" ? conflict.proposedPayload : conflict.currentPayload;
      const rawSeq = Number(conflict.currentServerSeq) || 0;
      const rawRevision = Number(conflict.currentRecordRevision) || 0;
      if (rawHubPayload && rawSeq > 0 && rawRevision > 0) {
        try {
          candidates.push({
            customerId: key,
            payload: validateWorkspacePayload(rawHubPayload, key),
            serverSeq: rawSeq,
            recordRevision: rawRevision,
            payloadHash: conflict.source === "pull" ? conflict.payloadHash : null,
            operationId: conflict.source === "pull" ? conflict.operationId : null,
            exactAck: false,
          });
        } catch {
          // An invalid stored counterpart is never used to hydrate another conflict.
        }
      }
      const latest = candidates.sort((a, b) => b.serverSeq - a.serverSeq)[0];
      if (latest && (!head || latest.serverSeq > head.serverSeq)) heads.set(key, latest);
    }
    const conflictStore = transaction.objectStore(STORE_NAMES.syncConflicts);
    const openByRecord = new Map();
    const conflictsByRecord = new Map();
    for (const conflict of conflicts) {
      if (conflict.realmId !== realmId || conflict.storeName !== STORE_NAMES.customerWorkspaces) continue;
      const key = String(conflict.recordId);
      const values = conflictsByRecord.get(key) ?? [];
      values.push(conflict);
      conflictsByRecord.set(key, values);
    }
    for (const conflict of conflicts) {
      if (conflict.status !== "open" || conflict.realmId !== realmId
        || conflict.storeName !== STORE_NAMES.customerWorkspaces) continue;
      const key = String(conflict.recordId);
      const localPayload = await buildWorkspacePayloadInTransaction(transaction, key, { now, includeIneligible: true });
      const head = heads.get(key);
      const authorReviews = authorReviewsByRecord.get(key) ?? [];
      const updated = {
        ...conflict,
        ...(localPayload ? { latestLocalPayload: clone(localPayload) } : {}),
        ...(head ? {
          latestHubPayload: clone(head.payload),
          latestHubRecordRevision: head.recordRevision,
          latestHubServerSeq: head.serverSeq,
          latestHubPayloadHash: head.payloadHash,
          latestHubOperationId: head.operationId,
        } : {}),
        authorReviewOperationIds: authorReviews.map((operation) => operation.operationId),
        authorityRecoveryReview: authorReviews.some((operation) => operation.reviewBoundary?.type === "previous_pc_authority_unverified"),
        updatedAtLocal: isoTime(now),
      };
      const conflictHubPayload = head?.payload ?? hubPayloadForConflict(updated);
      const exactAckReconciled = authorReviews.length === 0
        && head?.exactAck === true
        && head.serverSeq >= (Number(conflict.currentServerSeq) || 0)
        && localPayload
        && conflictHubPayload
        && sameWorkspaceContent(localPayload, head.payload)
        && sameWorkspaceContent(conflictHubPayload, head.payload);
      if (exactAckReconciled) {
        Object.assign(updated, {
          status: "resolved",
          resolutionState: "acknowledged",
          resolutionChoice: "verified_ack_reconciled",
          resolutionReason: "동일 PC의 정확한 ACK로 같은 기록임을 확인",
          resolutionCompletionEvidence: "exact_same_realm_device_ack",
          acknowledgedAtLocal: isoTime(now),
          resolvedAtLocal: isoTime(now),
        });
      }
      conflictStore.put(updated);
      const values = openByRecord.get(key) ?? [];
      values.push(updated);
      openByRecord.set(key, values);
    }
    for (const [recordId, authorReviews] of authorReviewsByRecord.entries()) {
      if ((openByRecord.get(recordId) ?? []).some((conflict) => conflict.status === "open")) continue;
      const reviewedIds = new Set(authorReviews.map((operation) => operation.operationId));
      if ((conflictsByRecord.get(recordId) ?? []).some((conflict) => (
        conflict.status === "resolved_pending_ack"
        && conflict.resolutionState === "pending_ack"
        && (conflict.authorReviewOperationIds ?? []).some((operationId) => reviewedIds.has(String(operationId)))
      ))) continue;
      const localPayload = await buildWorkspacePayloadInTransaction(transaction, recordId, { now, includeIneligible: true });
      const recoveryReview = authorReviews.find((operation) => operation.reviewBoundary?.recoveryRegistrationId === state.recoveryRegistrationId
        && operation.reviewBoundary?.authorityInstanceId === state.authorityInstanceId
        && operation.reviewBoundary?.currentHeadKnown === true);
      const boundary = recoveryReview?.reviewBoundary;
      const recoveryHead = boundary && localPayload ? {
        payload: boundary.currentHeadAbsent ? absentRecoveryWorkspace(localPayload) : boundary.currentPayload,
        recordRevision: boundary.currentRecordRevision, serverSeq: boundary.currentServerSeq,
        operationId: null, payloadHash: null, absent: boundary.currentHeadAbsent,
      } : null;
      const latestHead = heads.get(recordId);
      const head = latestHead && (!recoveryHead || latestHead.serverSeq >= recoveryHead.serverSeq) ? latestHead : recoveryHead;
      if (!head || !localPayload) continue;
      const id = `${CUSTOMER_WORKSPACE_CONFLICT_PREFIX}${encodeURIComponent(recordId)}:author-review:${authorReviews[0].operationId}`;
      let comparison;
      try {
        comparison = compareCustomerWorkspaceThreeWay({
          basePayload: null,
          localPayload,
          hubPayload: head.payload,
        });
      } catch {
        continue;
      }
      conflictStore.put({
        id,
        operationId: head.operationId,
        type: "author_authorization_review_required",
        source: "author_review",
        severity: "high",
        status: "open",
        realmId,
        storeName: STORE_NAMES.customerWorkspaces,
        recordId,
        baseRevision: null,
        basePayload: null,
        currentRecordRevision: head.recordRevision,
        currentServerSeq: head.serverSeq,
        proposedPayload: clone(head.payload),
        currentPayload: clone(localPayload),
        latestLocalPayload: clone(localPayload),
        latestHubPayload: clone(head.payload),
        latestHubRecordRevision: head.recordRevision,
        latestHubServerSeq: head.serverSeq,
        latestHubPayloadHash: head.payloadHash,
        latestHubOperationId: head.operationId,
        authorReviewOperationIds: authorReviews.map((operation) => operation.operationId),
        authorityRecoveryReview: Boolean(boundary),
        currentHeadAbsent: head.absent === true,
        recoveryRegistrationId: boundary?.recoveryRegistrationId ?? null,
        comparisonSignature: comparison.comparisonSignature,
        conflictKeys: clone(comparison.conflictKeys),
        resolutionState: "open",
        receivedAtLocal: isoTime(now),
        updatedAtLocal: isoTime(now),
      });
    }
    await transactionDone(transaction);
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}

export async function loadCustomerWorkspaceSyncStatus(db, { customerId = null, limit = 100 } = {}) {
  await reconcileCustomerWorkspaceConflicts(db);
  const [outbox, allOperations, conflicts, syncMeta, syncState] = await Promise.all([
    getAll(db, STORE_NAMES.syncOutbox),
    listSyncOperations(db, {
      storeName: STORE_NAMES.customerWorkspaces,
      recordId: customerId,
      limit,
    }),
    listSyncConflicts(db, { status: null, limit }),
    getAll(db, STORE_NAMES.syncMeta),
    loadDeviceSyncState(db),
  ]);
  const currentRealmId = syncState?.hubConfigured === true ? syncState.realmId : null;
  const currentDeviceId = syncState?.hubConfigured === true && syncState.deviceId
    ? String(syncState.deviceId)
    : null;
  const statusIsDeviceScoped = Boolean(currentDeviceId);
  const operations = allOperations.filter((operation) => (
    currentRealmId
    && operation.realmId === currentRealmId
    && !(operation.previousAuthorityRegistrationId && ["acked", "resolved"].includes(operation.status))
    && (!statusIsDeviceScoped || String(operation.deviceId) === currentDeviceId)
  ));
  const operationById = new Map(allOperations.map((operation) => [operation.operationId, operation]));
  const currentAckOperationIds = new Set(operations
    .filter((operation) => operation.status === "acked")
    .map((operation) => operation.operationId));
  const workspaceOutbox = outbox
    .filter((record) => record.storeName === STORE_NAMES.customerWorkspaces)
    .filter((record) => !statusIsDeviceScoped || String(record.deviceId) === currentDeviceId)
    .filter((record) => record.status !== "synced" || currentAckOperationIds.has(record.operationId))
    .filter((record) => !customerId || String(record.recordId) === String(customerId));
  const sourceDirtyOutbox = outbox
    .filter((record) => outboxIsWorkspaceSource(record))
    .filter((record) => !statusIsDeviceScoped || String(record.deviceId) === currentDeviceId)
    .filter((record) => {
      if (!customerId) return true;
      return sourceOutboxBelongsToCustomer(record, customerId);
    });
  const workspaceMetaByCustomerId = new Map(syncMeta
    .filter((record) => String(record.id ?? "").startsWith(CUSTOMER_WORKSPACE_META_PREFIX))
    .map((record) => [String(record.customerId ?? ""), record]));
  const enrichedConflicts = conflicts
    .filter((record) => record.storeName === STORE_NAMES.customerWorkspaces)
    .filter((record) => currentRealmId && record.realmId === currentRealmId)
    .filter((record) => !customerId || String(record.recordId) === String(customerId))
    .map((record) => {
      const meta = workspaceMetaByCustomerId.get(String(record.recordId));
      const basePayload = record.basePayload ?? (
        meta?.commonBaseRealmId === record.realmId ? meta.commonBasePayload ?? null : null
      );
      const localPayload = localPayloadForConflict(record);
      const hubPayload = hubPayloadForConflict(record);
      if (!localPayload || !hubPayload) return { ...record, basePayload };
      try {
        const comparison = compareCustomerWorkspaceThreeWay({ basePayload, localPayload, hubPayload });
        return {
          ...record,
          basePayload: clone(basePayload),
          comparisonSignature: comparison.comparisonSignature,
          conflictKeys: clone(comparison.conflictKeys),
          comparisonItems: clone(comparison.items),
          resolutionState: record.resolutionState ?? (record.status === "resolved" ? "acknowledged" : "open"),
        };
      } catch {
        return { ...record, basePayload };
      }
    });
  const openConflicts = enrichedConflicts.filter((record) => record.status === "open");
  const workspaceResolutions = enrichedConflicts;
  const baselineRecordSummaries = (payload) => {
    const visits = new Map((payload?.visits ?? []).map((visit) => [String(visit.id), visit]));
    return WORKSPACE_CHILD_STORES
      .flatMap((storeName) => (payload?.[storeName] ?? []).map((record) => {
        if (record?.id === undefined || record?.id === null) return null;
        const visitId = storeName === STORE_NAMES.visits
          ? String(record.id)
          : record.visitId === undefined || record.visitId === null
            ? null
            : String(record.visitId);
        const visit = visitId ? visits.get(visitId) : null;
        return {
          storeName,
          recordId: String(record.id),
          visitId,
          date: visit?.visitedAt
            ?? visit?.date
            ?? visit?.createdAt
            ?? record.updatedAt
            ?? record.createdAt
            ?? null,
        };
      }).filter(Boolean));
  };
  const baselines = syncMeta
    .filter((record) => String(record.id ?? "").startsWith(CUSTOMER_WORKSPACE_META_PREFIX))
    .filter((record) => !customerId || String(record.customerId) === String(customerId))
    .flatMap((record) => {
      const legacy = currentRealmId ? trustedLegacyWorkspaceOperation(
        record,
        operationById.get(record.lastHubOperationId),
        { realmId: currentRealmId, deviceId: statusIsDeviceScoped ? currentDeviceId : null },
      ) : null;
      const payload = record.commonBaseRealmId === currentRealmId
        ? record.commonBasePayload
        : legacy?.payload;
      if (!payload) return [];
      return [{
        customerId: record.customerId,
        realmId: currentRealmId,
        recordRevision: Number(record.commonBaseRecordRevision ?? legacy?.recordRevision) || 0,
        serverSeq: Number(record.commonBaseServerSeq ?? legacy?.serverSeq) || 0,
        payloadHash: record.commonBasePayloadHash ?? legacy?.payloadHash ?? null,
        source: record.commonBaseSource ?? (legacy ? "legacy_operation_ack" : null),
        recordedAt: record.commonBaseRecordedAt ?? legacy?.acknowledgedAt ?? null,
        operationId: record.lastHubOperationId ?? null,
        acknowledgedAt: record.commonBaseSource === "push_ack" || legacy
          ? record.lastSyncedAt ?? legacy?.acknowledgedAt ?? null
          : null,
        records: baselineRecordSummaries(payload),
      }];
    });
  const latestOperationByRecordId = new Map();
  for (const operation of operations) {
    const key = String(operation.recordId ?? "");
    const current = latestOperationByRecordId.get(key);
    if (
      !current
      || String(current.createdAtClient ?? "").localeCompare(String(operation.createdAtClient ?? "")) < 0
      || (
        String(current.createdAtClient ?? "") === String(operation.createdAtClient ?? "")
        && String(current.operationId ?? "").localeCompare(String(operation.operationId ?? "")) < 0
      )
    ) {
      latestOperationByRecordId.set(key, operation);
    }
  }
  const activeOperations = operations.filter((operation) => {
    if (!["pending", "failed", "conflict", "rejected"].includes(operation.status)) return false;
    const latest = latestOperationByRecordId.get(String(operation.recordId ?? ""));
    return !latest || latest.operationId === operation.operationId;
  });
  const authorReviews = operations
    .filter((operation) => operation.status === "rejected")
    .filter((operation) => operation.lastErrorCode === AUTHOR_REVIEW_ERROR_CODE)
    .filter((operation) => !operation.resolvedAt)
    .map((operation) => ({
      operationId: operation.operationId,
      payloadHash: operation.payloadHash,
      recordId: operation.recordId,
      actorId: operation.actorId,
      authGrantId: operation.authGrantId,
      createdAtClient: operation.createdAtClient,
      payload: clone(operation.payload),
      reviewable: openConflicts.some((conflict) => (
        String(conflict.recordId) === String(operation.recordId)
        && (conflict.authorReviewOperationIds ?? []).includes(operation.operationId)
        && Boolean(hubPayloadForConflict(conflict))
      )),
    }));
  return {
    customerId,
    pendingCount: workspaceOutbox.filter((record) => record.status === "pending").length
      + sourceDirtyOutbox.filter((record) => record.status === "pending").length,
    stagedCount: workspaceOutbox.filter((record) => record.status === "staged").length,
    syncedCount: workspaceOutbox.filter((record) => record.status === "synced").length,
    conflictCount: openConflicts.length,
    outbox: customerUseSafeStatusRows(workspaceOutbox, customerUseControlRows(syncMeta)),
    sourceDirtyOutbox: customerUseSafeStatusRows(sourceDirtyOutbox, customerUseControlRows(syncMeta)),
    operations: customerUseSafeStatusRows(activeOperations, customerUseControlRows(syncMeta)),
    operationHistory: customerUseSafeStatusRows(operations, customerUseControlRows(syncMeta)),
    authorReviews: customerUseSafeStatusRows(authorReviews, customerUseControlRows(syncMeta)),
    conflicts: customerUseSafeStatusRows(openConflicts, customerUseControlRows(syncMeta)),
    baselines,
    pendingResolutions: customerUseSafeStatusRows(workspaceResolutions.filter((record) => record.resolutionState === "pending_ack"), customerUseControlRows(syncMeta)),
    acknowledgedResolutions: customerUseSafeStatusRows(workspaceResolutions.filter((record) => record.resolutionState === "acknowledged"), customerUseControlRows(syncMeta)),
  };
}

function localPayloadForConflict(conflict, currentPayload = null) {
  if (conflict.source === "pull" || conflict.source === "author_review") {
    return currentPayload ?? conflict.latestLocalPayload ?? conflict.currentPayload;
  }
  return currentPayload ?? conflict.latestLocalPayload ?? conflict.proposedPayload;
}

function hubPayloadForConflict(conflict) {
  if (conflict.latestHubPayload) return conflict.latestHubPayload;
  if (conflict.source === "pull") return conflict.proposedPayload;
  return conflict.currentPayload;
}

function hubRecordRevisionForConflict(conflict) {
  return Number(conflict.latestHubRecordRevision ?? conflict.currentRecordRevision) || 0;
}

function hubServerSeqForConflict(conflict) {
  return Number(conflict.latestHubServerSeq ?? conflict.currentServerSeq) || 0;
}

function hubPayloadHashForConflict(conflict) {
  if (conflict.latestHubPayload) return conflict.latestHubPayloadHash ?? null;
  if (conflict.source === "pull") return conflict.payloadHash ?? null;
  return conflict.currentPayloadHash ?? null;
}

function hubOperationIdForConflict(conflict) {
  if (conflict.latestHubPayload) return conflict.latestHubOperationId ?? null;
  if (conflict.source === "pull") return conflict.operationId ?? null;
  return conflict.currentOperationId ?? null;
}

function assertWorkspaceResolutionDoesNotRegress(payload, currentPayload) {
  if (!currentPayload) return;
  const result = validateCustomerWorkspacePayload(payload, { currentPayload });
  if (!result.valid) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD,
      result.errors[0]?.message ?? "충돌 해결 payload가 기존 완료 기록을 되돌리거나 누락합니다.",
      { errors: result.errors },
    );
  }
}

function enrollmentIndependentSnapshot(payload) {
  if (!payload) return null;
  const value = clone(payload);
  delete value.synthetic;
  delete value.updatedAt;
  if (value.metadata) delete value.metadata.localRevision;
  if (value.customer) {
    for (const field of ["synthetic", "syncScope", "syncEnrollment", "revision", "updatedAt"]) delete value.customer[field];
  }
  return canonicalizeJson(value);
}

function sameResolutionProfile(current, expected, conflict, deviceId, actor) {
  return current?.hubConfigured === true
    && current.realmId === expected?.realmId
    && (current.recoveryRegistrationId ?? null) === (expected?.recoveryRegistrationId ?? null)
    && (current.authorityInstanceId ?? null) === (expected?.authorityInstanceId ?? null)
    && current.realmId === conflict?.realmId
    && String(current.deviceId) === String(expected?.deviceId)
    && (
      actor?.authorizationSource === "prototype-pin"
      || String(current.deviceId) === String(deviceId)
    )
    && current.transport === expected?.transport
    && (current.profileChangedAt ?? null) === (expected?.profileChangedAt ?? null);
}

function evaluateWorkspaceConflictResolution(conflict, currentPayload, meta, {
  hasItemChoices,
  choicesByKey,
  expectedComparisonSignature,
  normalizedChoice,
}) {
  if (conflict.type === "remote_customer_not_enrolled_locally" && !currentPayload) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD,
      "이 기기의 기존 고객은 아직 테스트 고객 연결을 확인하지 않았습니다. 기존 고객 연결에서 확인한 뒤 다시 선택해 주세요.",
      { conflictId: conflict.id },
    );
  }
  const currentCanonical = currentPayload ? canonicalizeJson(currentPayload) : null;
  const detectedLocalPayload = localPayloadForConflict(conflict);
  const detectedLocalCanonical = conflict.currentPayloadCanonical
    ?? (detectedLocalPayload ? canonicalizeJson(detectedLocalPayload) : null);
  const enrollmentOnlyChange = conflict.type === "remote_customer_not_enrolled_locally"
    && enrollmentIndependentSnapshot(conflict.currentPayload) === enrollmentIndependentSnapshot(currentPayload);
  const ackProjectionOnlyChange = detectedLocalPayload && currentPayload
    && sameWorkspaceContent(detectedLocalPayload, currentPayload);
  if (detectedLocalCanonical !== currentCanonical
    && !matchesCustomerDataRequestReplayFingerprint(detectedLocalCanonical, currentCanonical)
    && !enrollmentOnlyChange && !ackProjectionOnlyChange) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_REVISION,
      "충돌을 확인한 뒤 로컬 기록이 다시 변경되었습니다. 목록을 새로고침한 뒤 다시 선택해야 합니다.",
      { conflictId: conflict.id },
    );
  }
  const hubPayload = validateWorkspacePayload(hubPayloadForConflict(conflict), conflict.recordId);
  const basePayload = conflict.basePayload ?? commonBaseForConflict(meta, {
    realmId: conflict.realmId,
    recordId: conflict.recordId,
    payload: hubPayload,
  });
  const comparison = compareCustomerWorkspaceThreeWay({
    basePayload,
    localPayload: currentPayload,
    hubPayload,
  });
  if (hasItemChoices && !matchesCustomerDataRequestReplayFingerprint(expectedComparisonSignature, comparison.comparisonSignature)) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_REVISION,
      "비교한 뒤 기록이 변경되었습니다. 최신 비교를 다시 확인해야 합니다.",
      { conflictId: conflict.id },
    );
  }
  const normalizedChoices = hasItemChoices
    ? Object.fromEntries(Object.entries(choicesByKey).map(([key, value]) => [key, String(value)]))
    : Object.fromEntries(comparison.conflictKeys.map((key) => [key, normalizedChoice]));
  let selectedPayload;
  try {
    selectedPayload = mergeCustomerWorkspaceThreeWay({
      basePayload,
      localPayload: currentPayload,
      hubPayload,
    }, { choicesByKey: normalizedChoices }).payload;
  } catch (error) {
    throw new DeviceSyncValidationError(
      error?.code ?? DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD,
      error?.message ?? "항목별 충돌 해결 결과가 올바르지 않습니다.",
      { conflictId: conflict.id, conflictKeys: error?.conflictKeys ?? comparison.conflictKeys },
    );
  }
  assertWorkspaceResolutionDoesNotRegress(selectedPayload, currentPayload);
  assertWorkspaceResolutionDoesNotRegress(selectedPayload, hubPayload);
  return { basePayload, comparison, normalizedChoices, selectedPayload, hubPayload };
}

export async function resolveCustomerWorkspaceConflict(db, {
  conflictId,
  choice,
  choicesByKey = null,
  expectedComparisonSignature = null,
  authorReviewConfirmed = false,
  reason,
} = {}, {
  actor,
  deviceId,
  authorizeEditResources = null,
  assertCurrentSession = null,
  now = new Date(),
} = {}) {
  assertSyntheticSyncActor(actor);
  const expectedSyncProfile = await loadDeviceSyncState(db);
  const normalizedChoice = String(choice ?? "");
  const reasonText = String(reason ?? "").trim();
  const hasItemChoices = choicesByKey !== null
    && typeof choicesByKey === "object"
    && !Array.isArray(choicesByKey);
  if ((!RESOLUTION_CHOICES.has(normalizedChoice) && !hasItemChoices) || !reasonText) {
    throw new DeviceSyncValidationError(
      DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD,
      "충돌 해결에는 항목별 keepLocal/keepHub 선택과 사유가 필요합니다.",
    );
  }
  const preflight = db.transaction([
    ...WORKSPACE_RECORD_STORES,
    STORE_NAMES.syncMeta,
    STORE_NAMES.syncConflicts,
    STORE_NAMES.syncOperations,
    STORE_NAMES.syncState,
  ], "readonly");
  let editAuthorization = null;
  let editAuthorizationRequest = null;
  let authorReviewReferences = [];
  try {
    const conflict = await requestToPromise(preflight.objectStore(STORE_NAMES.syncConflicts).get(String(conflictId)));
    if (!conflict || conflict.status !== "open" || conflict.storeName !== STORE_NAMES.customerWorkspaces) {
      throw new DeviceSyncValidationError(
        DEVICE_SYNC_ERROR_CODES.OPERATION_NOT_FOUND,
        "열린 고객 작업공간 충돌을 찾을 수 없습니다.",
      );
    }
    const profile = await requestToPromise(preflight.objectStore(STORE_NAMES.syncState).get(expectedSyncProfile.id));
    if (!sameResolutionProfile(profile, expectedSyncProfile, conflict, deviceId, actor)) {
      throw new DeviceSyncValidationError("AUTH_SUPERSEDED", "충돌을 확인하는 중 등록 기기 프로필이 변경되었습니다.");
    }
    const requestedReviewIds = [...new Set((conflict.authorReviewOperationIds ?? []).map(String))];
    if (requestedReviewIds.length > 0) {
      if (authorReviewConfirmed !== true) {
        throw new DeviceSyncValidationError(DEVICE_SYNC_ERROR_CODES.INVALID_PAYLOAD, "원작성 권한 검토 동의를 확인해야 합니다.");
      }
      if (!MANAGER_ROLES.has(actor?.role)) {
        throw new DeviceSyncValidationError("ROLE_NOT_ALLOWED", "원작성 권한 검토는 현재 로그인한 원장 또는 본사 관리자만 할 수 있습니다.");
      }
      const operationStore = preflight.objectStore(STORE_NAMES.syncOperations);
      const reviewOperations = [];
      for (const operationId of requestedReviewIds) {
        const operation = await requestToPromise(operationStore.get(operationId));
        const reference = operation ? authorReviewReference(operation) : { operationId };
        if (!authorReviewOperationMatches(operation, reference, {
          realmId: conflict.realmId,
          deviceId: expectedSyncProfile.deviceId,
          recordId: conflict.recordId,
        })) {
          throw new DeviceSyncValidationError("AUTH_SUPERSEDED", "검토 대상 원작성 작업이 현재 기기의 보존 원본과 일치하지 않습니다.");
        }
        reviewOperations.push(operation);
      }
      authorReviewReferences = reviewOperations.map(authorReviewReference);
    }
    const currentPayload = await buildWorkspacePayloadInTransaction(preflight, conflict.recordId, { now });
    const meta = await requestToPromise(
      preflight.objectStore(STORE_NAMES.syncMeta).get(makeCustomerWorkspaceMetaId(conflict.recordId)),
    );
    const evaluation = evaluateWorkspaceConflictResolution(conflict, currentPayload, meta, {
      hasItemChoices,
      choicesByKey,
      expectedComparisonSignature,
      normalizedChoice,
    });
    const matchesHubExactly = canonicalizeJson(evaluation.selectedPayload) === canonicalizeJson(evaluation.hubPayload);
    const resources = matchesHubExactly || actor.authorizationSource === "prototype-pin"
      ? []
      : editResourcesChangedFromHub(conflict.recordId, evaluation.selectedPayload, evaluation.hubPayload);
    await transactionDone(preflight);
    if (resources.length > 0) {
      const expectedHead = {
        recordRevision: hubRecordRevisionForConflict(conflict),
        serverSeq: hubServerSeqForConflict(conflict),
      };
      editAuthorizationRequest = {
        resources: clone(resources),
        expectedHead,
        realmId: conflict.realmId,
        deviceId: String(deviceId),
        staffId: String(actor.id),
      };
    }
  } catch (error) {
    await abortTransaction(preflight);
    throw error;
  }
  if (editAuthorizationRequest) {
    if (typeof authorizeEditResources !== "function") {
      throw new DeviceSyncValidationError("EDIT_FENCE_STALE", "관리·차팅 편집 권한을 다시 확인한 뒤 충돌을 해결해 주세요.");
    }
    const authorization = await authorizeEditResources(editAuthorizationRequest);
    editAuthorization = {
      resources: editAuthorizationRequest.resources,
      expectedHead: editAuthorizationRequest.expectedHead,
      authorization,
    };
  }
  const timestamp = isoTime(now);
  const transaction = db.transaction([
    ...WORKSPACE_TRANSACTION_STORES,
    STORE_NAMES.syncConflicts,
    STORE_NAMES.syncOperations,
    STORE_NAMES.syncState,
  ], "readwrite");
  try {
    const conflictStore = transaction.objectStore(STORE_NAMES.syncConflicts);
    const conflict = await requestToPromise(conflictStore.get(String(conflictId)));
    const currentSyncState = await requestToPromise(
      transaction.objectStore(STORE_NAMES.syncState).get(expectedSyncProfile.id),
    );
    if (!sameResolutionProfile(currentSyncState, expectedSyncProfile, conflict, deviceId, actor)) {
      throw new DeviceSyncValidationError("AUTH_SUPERSEDED", "충돌을 확인하는 중 등록 기기 프로필이 변경되었습니다.");
    }
    if (
      !conflict
      || conflict.status !== "open"
      || conflict.storeName !== STORE_NAMES.customerWorkspaces
    ) {
      throw new DeviceSyncValidationError(
        DEVICE_SYNC_ERROR_CODES.OPERATION_NOT_FOUND,
        "열린 고객 작업공간 충돌을 찾을 수 없습니다.",
      );
    }
    const currentPayload = await buildWorkspacePayloadInTransaction(transaction, conflict.recordId, { now });
    const meta = await requestToPromise(
      transaction.objectStore(STORE_NAMES.syncMeta).get(makeCustomerWorkspaceMetaId(conflict.recordId)),
    );
    const evaluation = evaluateWorkspaceConflictResolution(conflict, currentPayload, meta, {
      hasItemChoices,
      choicesByKey,
      expectedComparisonSignature,
      normalizedChoice,
    });
    const { comparison, normalizedChoices, hubPayload } = evaluation;
    const operationStore = transaction.objectStore(STORE_NAMES.syncOperations);
    const authorReviewOperations = [];
    for (const reference of authorReviewReferences) {
      const reviewOperation = await requestToPromise(operationStore.get(reference.operationId));
      if (!authorReviewOperationMatches(reviewOperation, reference, {
        realmId: conflict.realmId,
        deviceId: expectedSyncProfile.deviceId,
        recordId: conflict.recordId,
      })) {
        throw new DeviceSyncValidationError("AUTH_SUPERSEDED", "검토 대상 원작성 작업이 선택 중 변경되었습니다.");
      }
      authorReviewOperations.push(reviewOperation);
    }
    let selectedPayload = evaluation.selectedPayload;
    if (editAuthorization) {
      selectedPayload = applyAuthorizedEditFences(
        selectedPayload,
        editAuthorization.resources,
        editAuthorization.authorization,
        {
          expectedHead: editAuthorization.expectedHead,
          realmId: conflict.realmId,
          deviceId,
          staffId: actor.id,
        },
      );
    }
    const matchesHubExactly = canonicalizeJson(selectedPayload) === canonicalizeJson(hubPayload);
    let resolutionPayload = selectedPayload;
    let resolutionState;
    if (typeof assertCurrentSession === "function") assertCurrentSession();
    if (matchesHubExactly && authorReviewOperations.length === 0) {
      await discardWorkspaceOutboxInTransaction(transaction, conflict.recordId, conflict.id, { now });
      await supersedeWorkspaceOperationsInTransaction(transaction, conflict.recordId, conflict.id, {
        now,
        linkedResolutionState: "acknowledged",
      });
      await writeWorkspacePayloadInTransaction(transaction, {
        contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
        realmId: conflict.realmId,
        storeName: STORE_NAMES.customerWorkspaces,
        recordId: conflict.recordId,
        recordRevision: hubRecordRevisionForConflict(conflict) || 1,
        serverSeq: hubServerSeqForConflict(conflict),
        deviceId,
        operationId: hubOperationIdForConflict(conflict),
        payload: hubPayload,
        payloadHash: hubPayloadHashForConflict(conflict),
        committedAtHub: conflict.detectedAtHub ?? timestamp,
      }, { now, commonBasePayload: hubPayload, commonBaseSource: "resolved_to_verified_hub" });
      resolutionPayload = hubPayload;
      resolutionState = "acknowledged";
    } else {
      const queued = await putResolutionOutboxInTransaction(transaction, conflict, selectedPayload, {
        deviceId,
        actor,
        reason: reasonText,
        resolutionChoice: hasItemChoices ? "item_choices" : normalizedChoice,
        authorReviewOperations,
        now,
      });
      await writeWorkspacePayloadInTransaction(transaction, {
        contractVersion: DEVICE_SYNC_CONTRACT_VERSION,
        realmId: conflict.realmId,
        storeName: STORE_NAMES.customerWorkspaces,
        recordId: conflict.recordId,
        recordRevision: hubRecordRevisionForConflict(conflict) || 1,
        serverSeq: hubServerSeqForConflict(conflict),
        deviceId,
        operationId: hubOperationIdForConflict(conflict),
        payload: queued.payload,
        payloadHash: hubPayloadHashForConflict(conflict),
        committedAtHub: conflict.detectedAtHub ?? timestamp,
      }, { now, commonBasePayload: hubPayload, commonBaseSource: "hub_before_resolution" });
      resolutionPayload = queued.payload;
      resolutionState = "pending_ack";
    }
    conflictStore.put({
      ...conflict,
      status: resolutionState === "acknowledged" ? "resolved" : "resolved_pending_ack",
      resolutionState,
      resolutionChoice: hasItemChoices ? "item_choices" : normalizedChoice,
      resolutionChoicesByKey: clone(normalizedChoices),
      comparisonSignature: comparison.comparisonSignature,
      conflictKeys: clone(comparison.conflictKeys),
      resolutionReason: reasonText,
      resolvedByStaffId: actor.id,
      ...(authorReviewOperations.length > 0 ? {
        authorReviewOperationIds: authorReviewOperations.map((operation) => operation.operationId),
      } : {}),
      resolvedAtLocal: timestamp,
      selectedPayload: clone(resolutionPayload),
      ...(resolutionState === "acknowledged"
        ? { acknowledgedAtLocal: timestamp, resolutionCompletionEvidence: "verified_pull" }
        : {}),
      updatedAtLocal: timestamp,
    });
    await transactionDone(transaction);
    return {
      conflictId: conflict.id,
      choice: hasItemChoices ? "item_choices" : normalizedChoice,
      choicesByKey: clone(normalizedChoices),
      expectedComparisonSignature: comparison.comparisonSignature,
      resolutionState,
      payload: resolutionPayload,
    };
  } catch (error) {
    await abortTransaction(transaction);
    throw error;
  }
}

export const customerWorkspaceSyncStores = Object.freeze({
  workspaceStoreName: STORE_NAMES.customerWorkspaces,
  childStores: WORKSPACE_CHILD_STORES,
});
