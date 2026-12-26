import { isStoreManagerActor } from "./masterStoreAccess.js";
import { hasCustomerGeneralInformationField } from "./customerDataRequestGeneralInformation.js";
import { isCustomerHeadquartersRequestMemoTarget, isCustomerHeadquartersRequestRevision } from "./customerHeadquartersRequestDraft.js";
import { canonicalizeJson } from "./deviceSync.js";
import {
  CUSTOMER_DATA_REQUEST_ERROR_CODES,
  customerDataRequestKindForScope,
  CUSTOMER_DATA_REQUEST_SCHEMA,
  customerDataRequestMemoHashPayload,
  customerDataRequestRecordHashPayload,
  normalizeCustomerDataRequestScope,
  stableHash,
} from "./customerDataRequestLedger.js";
import { isCustomerGeneralInformationScope, customerGeneralInformationFields, customerGeneralInformationTargetField, clearCustomerGeneralInformationField } from "./customerDataRequestGeneralInformation.js";
import { validateCustomerWorkspacePayload } from "./customerWorkspaceSync.js";
import { customerDataRequestReplayFingerprint, customerDataRequestValueHash } from "./customerDataRequestFingerprint.js";
import { createCustomerManagedInputProof } from "./customerDataRequestManagedProof.js";

const STORE_NAMES = Object.freeze({
  customers: "customers",
  visits: "visits",
  intakes: "intakes",
  careRecords: "careRecords",
  chartSessions: "chartSessions",
  returnCheckIns: "returnCheckIns",
  careEpisodes: "careEpisodes",
  sharedNotes: "sharedNotes",
  sharedNoteEvents: "sharedNoteEvents",
  salesProposals: "salesProposals",
  salesLedgerEntries: "salesLedgerEntries",
  benefitLedgerEntries: "benefitLedgerEntries",
  bundlePurchases: "bundlePurchases",
  syncMeta: "syncMeta",
});

export const CUSTOMER_DATA_REQUEST_CLEANUP_SCHEMA = "customer-data-request-cleanup-v1";

export const CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES = Object.freeze({
  AUTH_REQUIRED: "CUSTOMER_DATA_REQUEST_CLEANUP_AUTH_REQUIRED",
  INVALID_REQUEST: "CUSTOMER_DATA_REQUEST_CLEANUP_INVALID_REQUEST",
  NOT_FOUND: "CUSTOMER_DATA_REQUEST_CLEANUP_NOT_FOUND",
  TARGET_STALE: CUSTOMER_DATA_REQUEST_ERROR_CODES.TARGET_STALE,
  REQUEST_REUSED: CUSTOMER_DATA_REQUEST_ERROR_CODES.REQUEST_REUSED,
  WORKSPACE_INVALID: "CUSTOMER_DATA_REQUEST_CLEANUP_WORKSPACE_INVALID",
  RAW_REINTRODUCED: "CUSTOMER_DATA_REQUEST_RAW_REINTRODUCED",
});

const WORKSPACE_COLLECTION_BY_STORE = Object.freeze({
  [STORE_NAMES.visits]: "visits",
  [STORE_NAMES.intakes]: "intakes",
  [STORE_NAMES.careRecords]: "careRecords",
  [STORE_NAMES.chartSessions]: "chartSessions",
  [STORE_NAMES.returnCheckIns]: "returnCheckIns",
  [STORE_NAMES.careEpisodes]: "careEpisodes",
  [STORE_NAMES.sharedNotes]: "sharedNotes",
  [STORE_NAMES.sharedNoteEvents]: "sharedNoteEvents",
});

const ROOT_MEMO_STORES = new Set([STORE_NAMES.customers]);
const DIRECT_TARGET_STORES = new Set([
  STORE_NAMES.visits,
  STORE_NAMES.intakes,
  STORE_NAMES.careRecords,
  STORE_NAMES.chartSessions,
  STORE_NAMES.returnCheckIns,
]);
const MEMO_FIELD_WHITELIST = Object.freeze({
  [STORE_NAMES.customers]: new Set(["concern"]),
  [STORE_NAMES.careEpisodes]: new Set(["goals", "bodyAreas"]),
  [STORE_NAMES.sharedNotes]: new Set(["text"]),
  [STORE_NAMES.salesProposals]: new Set(["decisionReason"]),
  [STORE_NAMES.salesLedgerEntries]: new Set(["note", "reasonNote"]),
  [STORE_NAMES.benefitLedgerEntries]: new Set(["note", "reasonNote"]),
  [STORE_NAMES.bundlePurchases]: new Set(["exchange.reason"]),
  [STORE_NAMES.syncMeta]: new Set(["draft.note"]),
});
export class CustomerDataRequestCleanupError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "CustomerDataRequestCleanupError";
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = {}) {
  throw new CustomerDataRequestCleanupError(code, message, details);
}

export function assertCustomerDataCleanupDirector(actor = null, storeId = null) {
  if (actor?.authenticated !== true || !isStoreManagerActor(actor) || !text(actor.id) || !text(actor.storeId)) {
    fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.AUTH_REQUIRED, "현재 매장관리자로 고객정보 요청을 처리해주세요.");
  }
  if (storeId && text(actor.storeId) !== text(storeId)) {
    fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.AUTH_REQUIRED, "현재 매장의 고객정보 요청이 아닙니다.");
  }
  return { actorId: text(actor.id), storeId: text(actor.storeId), role: actor.role };
}

export async function prepareCustomerDataRequestCleanup({ request, workspacePayload, actor, deviceId = null, now = new Date() } = {}) {
  const normalized = normalizeCleanupRequest(request);
  const actorIdentity = assertCustomerDataCleanupDirector(actor, normalized.storeId);
  const payload = clone(workspacePayload);
  if (!payload || text(payload.id) !== normalized.customerId || text(payload.storeId) !== normalized.storeId) {
    fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.NOT_FOUND, "현재 PC의 고객 작업공간과 요청 고객이 일치하지 않습니다.");
  }
  const expectedRequestHash = await customerDataRequestAdmissionHash(normalized, normalized.requestedBy, normalized.deviceId);
  if (expectedRequestHash !== normalized.requestHash) {
    fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "접수된 고객정보 요청 근거가 현재 관리자·PC와 일치하지 않습니다.", { expected: expectedRequestHash, current: normalized.requestHash });
  }
  const requestTargetHash = await stableHash({
    version: 1,
    storeId: normalized.storeId,
    customerId: normalized.customerId,
    scope: normalized.scope,
    targets: normalized.targets,
  });
  if (requestTargetHash !== normalized.targetHash) {
    fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.TARGET_STALE, "요청 대상 확인 정보가 원장과 일치하지 않습니다.", {
      expected: normalized.targetHash,
      current: requestTargetHash,
    });
  }

  const processedTargets = [];
  const pendingTargets = [];
  const mismatches = [];
  const cleanedPayload = clone(payload);
  const processedAt = isoStamp(now);
  for (const target of normalized.targets) {
    const current = findWorkspaceTarget(payload, target);
    if (!current.supported || !current.record) {
      pendingTargets.push(pendingTarget(target, current.reason ?? "not_in_workspace"));
      continue;
    }
    const currentHash = await hashWorkspaceTarget(payload, target, current.record);
    if (currentHash !== target.hash) {
      mismatches.push({ storeName: target.storeName, recordId: target.recordId, field: target.field ?? null, expected: target.hash, current: currentHash });
      continue;
    }
    applyCleanup(cleanedPayload, target, {
      requestId: normalized.requestId,
      targetHash: normalized.targetHash,
      originalHash: target.hash,
      processedAt,
      deviceId: safeOptional(deviceId),
      actorId: actorIdentity.actorId,
    });
    processedTargets.push(publicTarget(target));
  }
  if (mismatches.length) {
    fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.TARGET_STALE, "요청 대상 원문이 접수 뒤 변경되었습니다. 다시 확인해주세요.", { mismatches });
  }
  const voiceSummaryCleanupBasis = new Map(processedTargets
    .filter(target => target.storeName === STORE_NAMES.careRecords && !target.field)
    .map(target => [target.recordId, payload.careRecords.find(record => record.id === target.recordId)?.voiceSummaryRefs ?? []]));
  const validation = validateCustomerWorkspacePayload(cleanedPayload, { currentPayload: payload, voiceSummaryCleanupBasis });
  if (!validation.valid) {
    fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.WORKSPACE_INVALID, "정리 후 고객 작업공간 형식을 확인할 수 없습니다.", { errors: validation.errors });
  }
  const state = pendingTargets.length > 0 ? "partial" : "processed";
  return {
    schema: CUSTOMER_DATA_REQUEST_CLEANUP_SCHEMA,
    request: normalized,
    actor: actorIdentity,
    deviceId: safeOptional(deviceId),
    state,
    processedAt,
    originalWorkspaceHash: await stableHash({ storeName: "customerWorkspaces", record: payload }),
    cleanedPayload: validation.value,
    processedTargets,
    pendingTargets,
    summary: {
      state,
      requestId: normalized.requestId,
      storeId: normalized.storeId,
      customerId: normalized.customerId,
      targetHash: normalized.targetHash,
      processedCount: processedTargets.length,
      pendingCount: pendingTargets.length,
      processedTargets,
      pendingTargets,
      processedAt,
      managedInputProof: await createCustomerManagedInputProof({ request: normalized, workspacePayload: payload, processedTargets }),
    },
  };
}

export function redactCustomerDataRequestHistoryPayload({ request, workspacePayload, actorId = null, deviceId = null, now = new Date() } = {}) {
  const normalized = normalizeCleanupRequest(request);
  const payload = clone(workspacePayload);
  const processedAt = isoStamp(now);
  const redactedTargets = [];
  for (const target of normalized.targets) {
    const current = findWorkspaceTarget(workspacePayload, target);
    if (!current.supported || !current.record) continue;
    // An unconfirmed/new value in an old envelope is not the selected source.
    // Compare the untouched input so multiple selected fields keep one basis.
    if (isCustomerGeneralInformationScope(normalized.scope)
      && !hasCustomerGeneralInformationField(target.storeName, current.record, target.field)) continue;
    if (isCustomerGeneralInformationScope(normalized.scope) && customerDataRequestValueHash(
      customerDataRequestMemoHashPayload(target.storeName, current.record, target.field)) !== target.hash) continue;
    applyCleanup(payload, target, {
      requestId: normalized.requestId,
      targetHash: normalized.targetHash,
      originalHash: target.hash,
      processedAt,
      deviceId: safeOptional(deviceId),
      actorId: safeOptional(actorId),
    });
    redactedTargets.push(publicTarget(target));
  }
  return { payload, redactedTargets };
}

export async function hashCustomerDataRequestWorkspaceTarget(payload, target) {
  const normalizedTarget = normalizeTargetForLookup(target);
  const current = findWorkspaceTarget(payload, normalizedTarget);
  if (!current.supported || !current.record) return null;
  return hashWorkspaceTarget(payload, normalizedTarget, current.record);
}

export async function customerDataRequestAdmissionHash(request, actorIdentity, deviceId = null) {
  return stableHash({
    version: 1,
    requestId: request.requestId,
    schema: CUSTOMER_DATA_REQUEST_SCHEMA,
    kind: request.kind,
    storeId: request.storeId,
    customerId: request.customerId,
    scope: request.scope,
    targetHash: request.targetHash,
    targets: request.targets,
    actorId: actorIdentity.actorId ?? actorIdentity.id,
    deviceId: safeOptional(deviceId),
  });
}

export function cleanupRequestFingerprint(request) {
  const normalized = normalizeCleanupRequest(request);
  return canonicalizeJson({
    schema: CUSTOMER_DATA_REQUEST_CLEANUP_SCHEMA,
    requestId: normalized.requestId,
    kind: normalized.kind,
    storeId: normalized.storeId,
    customerId: normalized.customerId,
    scope: normalized.scope,
    targetHash: normalized.targetHash,
    requestHash: normalized.requestHash,
    requestedBy: normalized.requestedBy,
    deviceId: normalized.deviceId,
    targets: normalized.targets,
  });
}

export function normalizeCleanupRequest(request = {}) {
  const requestId = safeRequired(request.requestId ?? request.id, "requestId");
  const kind = safeRequired(request.kind, "kind");
  const storeId = safeRequired(request.storeId, "storeId");
  const customerId = safeRequired(request.customerId, "customerId");
  const scope = normalizeCustomerDataRequestScope(request.scope);
  if (kind !== customerDataRequestKindForScope(scope)) fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "요청 종류와 처리 범위가 다릅니다.", { kind });
  const targets = normalizeTargets(request.targets ?? []);
  if (!targets.length) fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "처리할 고객정보 요청 대상이 없습니다.");
  validateTargetsAgainstScope({ storeId, customerId, scope, targets });
  const targetHash = safeRequired(request.targetHash, "targetHash");
  const requestHash = safeRequired(request.requestHash, "requestHash");
  const requestedBy = normalizeRequestedBy(request.requestedBy);
  const deviceId = safeRequired(request.deviceId, "deviceId");
  return { requestId, kind, storeId, customerId, scope, targets, targetHash, requestHash, requestedBy, deviceId };
}

function findWorkspaceTarget(payload, target) {
  if (ROOT_MEMO_STORES.has(target.storeName)) {
    if (target.recordId !== payload.customer?.id) return { supported: false, reason: "not_in_workspace" };
    return { supported: true, record: payload.customer, collectionName: "customer" };
  }
  const collectionName = WORKSPACE_COLLECTION_BY_STORE[target.storeName];
  if (!collectionName) return { supported: false, reason: "not_in_workspace" };
  const record = (payload[collectionName] ?? []).find((item) => text(item?.id) === target.recordId) ?? null;
  return record ? { supported: true, record, collectionName } : { supported: false, reason: "not_in_workspace" };
}

async function hashWorkspaceTarget(payload, target, record) {
  if (target.field) {
    const relatedEvents = target.storeName === STORE_NAMES.sharedNotes
      ? (payload.sharedNoteEvents ?? []).filter((event) => text(event?.noteId) === target.recordId)
      : [];
    return stableHash(customerDataRequestMemoHashPayload(target.storeName, record, target.field, {
      customerStoreId: payload.storeId,
      relatedEvents,
    }));
  }
  return stableHash(customerDataRequestRecordHashPayload(target.storeName, record, { customerStoreId: payload.storeId }));
}

function applyCleanup(payload, target, context) {
  if (target.field) return scrubMemoField(payload, target, context);
  if (target.storeName === STORE_NAMES.customers) {
    payload.customer = redactedRecord(payload.customer, target, context);
    return;
  }
  const collectionName = WORKSPACE_COLLECTION_BY_STORE[target.storeName];
  const collection = payload[collectionName] ?? [];
  const index = collection.findIndex((item) => text(item?.id) === target.recordId);
  if (index < 0) return;
  if (target.storeName === STORE_NAMES.returnCheckIns && collection[index].intentId) {
    for (const event of payload.careEpisodeEvents ?? []) {
      if (event.intentId === collection[index].intentId) redactReplayIdentity(event);
    }
  }
  collection[index] = redactedRecord(collection[index], target, context);
}

function scrubMemoField(payload, target, context) {
  const meta = redactionMeta(target, context);
  const apply = (record) => {
    if (!clearCustomerGeneralInformationField(record, target.storeName, target.field)) record[target.field] = null;
    redactReplayIdentity(record);
    record.revision = nextRevision(record.revision);
    record.updatedAt = context.processedAt;
    record.dataRequestRedactions = [...(Array.isArray(record.dataRequestRedactions) ? record.dataRequestRedactions : []), meta];
  };
  if (ROOT_MEMO_STORES.has(target.storeName)) {
    apply(payload.customer);
    return;
  }
  const collectionName = WORKSPACE_COLLECTION_BY_STORE[target.storeName];
  if (!collectionName) return;
  const record = (payload[collectionName] ?? []).find((item) => text(item?.id) === target.recordId);
  if (!record) return;
  apply(record);
  if (target.storeName === STORE_NAMES.sharedNotes && target.field === "text") {
    for (const event of payload.sharedNoteEvents ?? []) {
      if (text(event?.noteId) !== target.recordId) continue;
      if (Object.prototype.hasOwnProperty.call(event, "text")) event.text = null;
      event.textSnapshot = null;
      event.categorySnapshot = null;
      redactReplayIdentity(event);
      event.revision = nextRevision(event.revision);
      event.updatedAt = context.processedAt;
      event.dataRequestRedactions = [...(Array.isArray(event.dataRequestRedactions) ? event.dataRequestRedactions : []), { ...meta, storeName: STORE_NAMES.sharedNoteEvents, recordId: text(event.id), linkedRecordId: target.recordId }];
    }
  }
  if (target.storeName === STORE_NAMES.careEpisodes) {
    for (const event of payload.careEpisodeEvents ?? []) {
      if (text(event?.episodeId) === target.recordId) redactReplayIdentity(event);
    }
  }
}

function redactedRecord(record, target, context) {
  if (target.storeName === STORE_NAMES.customers && !target.field) {
    const keep = {};
    for (const key of ['id', 'storeId', 'createdAt', 'synthetic', 'syncScope', 'workspaceSyncedServerSeq']) {
      if (Object.hasOwn(record, key)) keep[key] = clone(record[key]);
    }
    return { ...keep, revision: nextRevision(record.revision), updatedAt: context.processedAt,
      deletedAt: context.processedAt, dataRequestRedacted: true, dataRequestRedaction: redactionMeta(target, context) };
  }
  const keep = {};
  for (const key of [
    "id",
    "customerId",
    "storeId",
    "visitId",
    "date",
    "createdAt",
    "deletedAt",
    "status",
    "appointmentLink",
    "voiceSummaryRefs",
    "responsibleStaffId",
    "therapistId",
    "staffId",
    "roomId",
    "programId",
    "programIds",
    "bundleId",
    "appointmentId",
    "intentId",
    "episodeId",
    "selectedAction",
    "salesLedgerEntryId",
    "benefitLedgerEntryId",
  ]) {
    if (Object.prototype.hasOwnProperty.call(record, key)) keep[key] = clone(record[key]);
  }
  if (typeof record.requestFingerprint === "string") {
    keep.requestFingerprint = customerDataRequestReplayFingerprint(record.requestFingerprint);
  }
  const meta = redactionMeta(target, context);
  if (target.storeName === STORE_NAMES.careRecords) {
    const previous = record.dataRequestRedaction?.voiceSummaryRefs ?? [];
    const references = (keep.voiceSummaryRefs ?? []).map(ref => ({
      summaryId: ref.summaryId, segmentId: ref.segmentId, recordingId: ref.recordingId,
      contentHash: ref.contentHash, actorId: ref.actorId, confirmedAt: ref.confirmedAt,
      referenceHash: customerDataRequestReplayFingerprint(canonicalizeJson(ref)),
    }));
    if (previous.length || references.length) meta.voiceSummaryRefs = [...previous, ...references];
    keep.voiceSummaryRefs = [];
  }
  return {
    ...keep,
    revision: nextRevision(record.revision),
    updatedAt: context.processedAt,
    dataRequestRedacted: true,
    dataRequestRedaction: meta,
  };
}

function redactionMeta(target, context) {
  return {
    schema: CUSTOMER_DATA_REQUEST_CLEANUP_SCHEMA,
    requestId: context.requestId,
    targetHash: context.targetHash,
    originalHash: context.originalHash,
    storeName: target.storeName,
    recordId: target.recordId,
    field: target.field ?? null,
    processedAt: context.processedAt,
    actorId: context.actorId,
    deviceId: context.deviceId,
  };
}


export function redactCustomerDataRequestRecord(record, target, context) {
  return redactedRecord(record, target, context);
}

export function redactCustomerDataRequestMemoValue(record, target, context) {
  const next = clone(record);
  const meta = redactionMeta(target, context);
  if (target.storeName === STORE_NAMES.syncMeta) {
    if (!isCustomerHeadquartersRequestMemoTarget(target, { customerId: record.customerId, storeId: record.storeId })
      || !isCustomerHeadquartersRequestRevision(record)) fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "지원하지 않는 로컬 문의 메모입니다.");
    next.draft.note = null;
    next.fingerprint = customerDataRequestValueHash(next.draft);
    next.dataRequestRedactions = [...(next.dataRequestRedactions ?? []), meta];
    next.updatedAt = context.processedAt;
    return next;
  }
  if (!clearCustomerGeneralInformationField(next, target.storeName, target.field)) next[target.field] = null;
  redactReplayIdentity(next);
  next.revision = nextRevision(next.revision);
  next.updatedAt = context.processedAt;
  next.dataRequestRedactions = [...(Array.isArray(next.dataRequestRedactions) ? next.dataRequestRedactions : []), meta];
  return next;
}

function redactReplayIdentity(record) {
  if (typeof record?.requestFingerprint === "string") {
    record.requestFingerprint = customerDataRequestReplayFingerprint(record.requestFingerprint);
  }
}


function normalizeRequestedBy(value = {}) {
  return {
    actorId: safeRequired(value.actorId ?? value.id, "requestedBy.actorId"),
    role: safeOptional(value.role),
    storeId: safeRequired(value.storeId, "requestedBy.storeId"),
    authGrantId: safeOptional(value.authGrantId),
    authorizationSource: safeOptional(value.authorizationSource),
  };
}

function normalizeTargets(targets) {
  if (!Array.isArray(targets)) fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "요청 대상 목록이 올바르지 않습니다.");
  const normalized = targets.map(normalizeTarget).sort(compareTarget);
  const seen = new Set();
  for (const target of normalized) {
    const key = `${target.storeName}:${target.recordId}:${target.field ?? ""}`;
    if (seen.has(key)) fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "요청 대상이 중복되었습니다.", { key });
    seen.add(key);
  }
  return normalized;
}

function validateTargetsAgainstScope({ storeId, customerId, scope, targets }) {
  if (scope.kind === 'all_customer' && targets.filter(target => target.storeName === STORE_NAMES.customers && target.recordId === customerId && !target.field && target.kind === 'customer').length !== 1) {
    fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, '삭제할 고객 원문 한 건을 정확히 확인해주세요.');
  }
  const visitIds = new Set(scope.visitIds ?? []);
  const chartSessionIds = new Set(scope.chartSessionIds ?? []);
  const memoKeys = new Set((scope.memoTargets ?? []).map((target) => `${target.storeName}:${target.recordId}:${target.field}`));
  for (const target of targets) {
    if (target.customerId !== customerId) {
      fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "요청 대상 고객이 접수 고객과 다릅니다.", { target });
    }
    if (target.storeId && target.storeId !== storeId) {
      fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "요청 대상 매장이 접수 매장과 다릅니다.", { target });
    }
    if (scope.kind === 'all_customer') {
      const root = target.storeName === STORE_NAMES.customers && target.recordId === customerId && !target.field && target.kind === 'customer';
      const health = DIRECT_TARGET_STORES.has(target.storeName) && !target.field;
      const memo = [STORE_NAMES.careEpisodes, STORE_NAMES.sharedNotes].includes(target.storeName)
        && MEMO_FIELD_WHITELIST[target.storeName]?.has(target.field);
      if (!root && !health && !memo) fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, '고객 삭제에서 금액 원장이나 다른 자료를 지울 수 없습니다.', { target });
      continue;
    }
    if (target.storeName === STORE_NAMES.customers && !target.field) {
      fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, '고객 전체 삭제에서만 고객 원문을 지울 수 있습니다.');
    }
    if (isCustomerGeneralInformationScope(scope)) {
      const field = customerGeneralInformationTargetField(target.storeName, target.field);
      if (target.kind !== "generalField" || !field || !customerGeneralInformationFields(scope).includes(field)
        || (target.storeName === STORE_NAMES.customers && target.recordId !== customerId)) {
        fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "선택한 일반정보와 다른 자료는 정리할 수 없습니다.", { target });
      }
      continue;
    }
    if (target.field) {
      if (target.storeName === STORE_NAMES.syncMeta && !isCustomerHeadquartersRequestMemoTarget(target, { customerId, storeId }))
        fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "지원하지 않는 로컬 문의 판본입니다.", { target });
      if (!MEMO_FIELD_WHITELIST[target.storeName]?.has(target.field)) {
        fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "선택할 수 없는 고객정보 메모 항목입니다.", { target });
      }
      if (!memoKeys.has(`${target.storeName}:${target.recordId}:${target.field}`)) {
        fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "명시 선택하지 않은 메모 항목입니다.", { target });
      }
      continue;
    }
    if (!DIRECT_TARGET_STORES.has(target.storeName)) {
      fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "직접 정리 대상으로 지원하지 않는 저장소입니다.", { target });
    }
    if (scope.kind === "all_health") continue;
    if (target.storeName === STORE_NAMES.visits) {
      if (!visitIds.has(target.recordId)) fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "선택하지 않은 방문 대상입니다.", { target });
      continue;
    }
    if (target.storeName === STORE_NAMES.chartSessions && target.chartScope === "standalone") {
      if (!chartSessionIds.has(target.recordId)) fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "선택하지 않은 독립 차트입니다.", { target });
      continue;
    }
    if (!target.visitId || !visitIds.has(target.visitId)) {
      fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, "선택한 방문에 연결되지 않은 대상입니다.", { target });
    }
  }
}

function normalizeTargetForLookup(target = {}) {
  const normalized = {
    storeName: safeRequired(target.storeName, "target.storeName"),
    kind: safeOptional(target.kind) ?? safeRequired(target.storeName, "target.storeName"),
    recordId: safeRequired(target.recordId, "target.recordId"),
    customerId: safeOptional(target.customerId),
    visitId: safeOptional(target.visitId),
    visitDate: safeOptional(target.visitDate),
    chartScope: safeOptional(target.chartScope),
    field: safeOptional(target.field),
    label: safeOptional(target.label),
    revision: Number.isFinite(Number(target.revision)) ? Number(target.revision) : 0,
    hidden: target.hidden === true,
    hash: safeOptional(target.hash),
  };
  const storeId = safeOptional(target.storeId);
  if (storeId) normalized.storeId = storeId;
  return normalized;
}

function normalizeTarget(target = {}) {
  const normalized = {
    storeName: safeRequired(target.storeName, "target.storeName"),
    kind: safeRequired(target.kind, "target.kind"),
    recordId: safeRequired(target.recordId, "target.recordId"),
    customerId: safeRequired(target.customerId, "target.customerId"),
    visitId: safeOptional(target.visitId),
    visitDate: safeOptional(target.visitDate),
    chartScope: safeOptional(target.chartScope),
    field: safeOptional(target.field),
    label: safeOptional(target.label),
    revision: Number.isFinite(Number(target.revision)) ? Number(target.revision) : 0,
    hidden: target.hidden === true,
    hash: safeRequired(target.hash, "target.hash"),
  };
  const storeId = safeOptional(target.storeId);
  if (storeId) normalized.storeId = storeId;
  return normalized;
}

function publicTarget(target, reason = null) {
  return {
    storeName: target.storeName,
    kind: target.kind,
    recordId: target.recordId,
    field: target.field ?? null,
    hash: target.hash,
    ...(reason ? { reason } : {}),
  };
}

function pendingTarget(target, reason) {
  return publicTarget(target, reason);
}

function compareTarget(a, b) {
  return `${a.storeName}\u0000${a.kind}\u0000${a.recordId}\u0000${a.field ?? ""}`.localeCompare(`${b.storeName}\u0000${b.kind}\u0000${b.recordId}\u0000${b.field ?? ""}`);
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function text(value) {
  return String(value ?? "").trim();
}

function safeOptional(value) {
  if (value === null || value === undefined) return null;
  const valueText = String(value).trim();
  if (!valueText || /[\u0000-\u001f\u007f]/u.test(valueText)) return null;
  return valueText;
}

function safeRequired(value, field) {
  const normalized = safeOptional(value);
  if (!normalized) fail(CUSTOMER_DATA_REQUEST_CLEANUP_ERROR_CODES.INVALID_REQUEST, `${field} 값이 필요합니다.`, { field });
  return normalized;
}

function nextRevision(value) {
  const current = Number(value);
  return Number.isSafeInteger(current) && current >= 0 ? current + 1 : 1;
}

function isoStamp(now = new Date()) {
  return typeof now === "string" ? new Date(now).toISOString() : now.toISOString();
}
