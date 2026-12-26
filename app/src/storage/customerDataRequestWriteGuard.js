import { customerGeneralInformationTargetField, hasCustomerGeneralInformationField } from "../domain/customerDataRequestGeneralInformation.js";
import { isCustomerHeadquartersRequestMemoTarget, isCustomerHeadquartersRequestRevision } from "../domain/customerHeadquartersRequestDraft.js";
import { customerDataRequestMemoHashPayload } from "../domain/customerDataRequestLedger.js";
import { customerDataRequestValueHash } from "../domain/customerDataRequestFingerprint.js";
import { STORE_NAMES } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { assertCustomerUseWriteAllowed } from "./customerDataUseControlDb.js";
import {
  CUSTOMER_DATA_REQUEST_CLEANUP_SCHEMA,
  redactCustomerDataRequestMemoValue,
  redactCustomerDataRequestRecord,
} from "../domain/customerDataRequestCleanup.js";

export const CUSTOMER_DATA_REQUEST_WRITE_GUARD_ERROR_CODES = Object.freeze({
  STALE_WRITE: "CUSTOMER_DATA_REQUEST_CLEANUP_STALE_WRITE",
});

export class CustomerDataRequestWriteGuardError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "CustomerDataRequestWriteGuardError";
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = {}) {
  throw new CustomerDataRequestWriteGuardError(code, message, details);
}

export async function loadCustomerDataRequestWriteGuards(tx, { customerId = null, storeId = null, comparisonRealmId = null } = {}) {
  const store = tx.objectStore(STORE_NAMES.syncMeta);
  const rows = await requestToPromise(store.getAll());
  const targets = [];
  for (const row of rows) {
    if (!row || !["customer-data-request-local-cleanup", "customer-data-request-sales-cleanup"].includes(row.kind) || row.deletedAt) continue;
    const summary = row.summary ?? {};
    if (customerId && String(row.customerId ?? summary.customerId ?? "") !== String(customerId)) continue;
    if (storeId && String(row.storeId ?? summary.storeId ?? "") !== String(storeId)) continue;
    const receipt = summary.pcHubReceipt;
    if (comparisonRealmId && (!receipt || row.kind !== "customer-data-request-local-cleanup" || row.realmId !== comparisonRealmId
      || row.schema !== "customer-data-request-local-cleanup-v1" || summary.schema !== row.schema
      || !["applied", "partial"].includes(row.state) || row.state !== summary.state
      || row.requestId !== summary.requestId || row.requestId !== receipt?.requestId
      || row.requestHash !== summary.requestHash || !cleanupHash(row.requestHash)
      || row.targetHash !== summary.targetHash || row.targetHash !== receipt.targetHash || !cleanupHash(row.targetHash)
      || row.customerId !== summary.customerId || row.customerId !== receipt.customerId
      || row.storeId !== summary.storeId || row.storeId !== receipt.storeId
      || !["processed", "partial"].includes(receipt.status)
      || !Array.isArray(receipt.processedTargets) || !Array.isArray(receipt.pendingTargets)
      || !Number.isSafeInteger(receipt.serverSeq) || receipt.serverSeq < 1)) continue;
    const request = comparisonRealmId ? await requestToPromise(tx.objectStore(STORE_NAMES.customerDataRequests).get(row.requestId)) : null;
    if (comparisonRealmId && (!request || request.deletedAt || request.requestId !== row.requestId
      || request.customerId !== customerId || request.storeId !== storeId
      || request.targetHash !== row.targetHash || request.requestHash !== row.requestHash || !Array.isArray(request.targets))) continue;
    for (const target of summary.processedRequestTargets ?? summary.processedTargets ?? []) {
      if (comparisonRealmId && (!Number.isSafeInteger(target.revision) || target.revision < 0 || !cleanupHash(target.hash)
        || !request.targets.some(item => sameCleanupTarget(item, target) && item.revision === target.revision)
        || !receipt.processedTargets.some(item => sameCleanupTarget(item, target))
        || receipt.pendingTargets.some(item => sameCleanupTarget(item, target))
        || (summary.pendingTargets ?? []).some(item => sameCleanupTarget(item, target)))) continue;
      targets.push({
        schema: CUSTOMER_DATA_REQUEST_CLEANUP_SCHEMA,
        requestId: row.requestId ?? summary.requestId,
        targetHash: row.targetHash ?? summary.targetHash,
        storeId: row.storeId ?? summary.storeId ?? storeId ?? null,
        customerId: row.customerId ?? summary.customerId ?? customerId ?? null,
        processedAt: summary.processedAt ?? row.updatedAt ?? row.createdAt ?? null,
        storeName: String(target.storeName ?? ""),
        recordId: String(target.recordId ?? ""),
        field: target.field ?? null,
        kind: target.kind ?? target.storeName,
        hash: target.hash ?? null,
        revision: Number.isFinite(Number(target.revision)) ? Number(target.revision) : null,
      });
    }
  }
  return targets.filter((target) => target.storeName && target.recordId);
}

const cleanupHash = value => typeof value === "string" && /^sha256:[A-Za-z0-9_-]{43}$/.test(value);
const sameCleanupTarget = (left, right) => targetMatches(left, right) && left.hash === right.hash;

// Comparison only: callers obtain guards in the same transaction as the
// records. An exact cleanup shell may differ in when/who applied the receipt;
// a body field, newer revision or different proof must retain the edit fence.
export function customerDataRequestEditComparisonProjection(record, guards, { storeName, customerId, storeId } = {}) {
  if (![STORE_NAMES.careRecords, STORE_NAMES.chartSessions].includes(storeName) || !record
    || record.customerId !== customerId || record.storeId !== storeId || record.dataRequestRedacted !== true) return null;
  const marker = record.dataRequestRedaction;
  const target = guards.find(item => item.storeName === storeName && item.recordId === record.id && item.field == null
    && item.customerId === customerId && item.storeId === storeId && item.requestId === marker?.requestId
    && item.targetHash === marker.targetHash && item.hash === marker.originalHash
    && record.revision === item.revision + 1);
  if (!target) return null;
  const matchesMarker = (value, schema) => value?.schema === schema && value.requestId === target.requestId
    && value.targetHash === target.targetHash && value.originalHash === target.hash
    && value.storeName === storeName && value.recordId === record.id && value.field === null
    && typeof value.actorId === "string" && value.actorId.length > 0
    && typeof value.deviceId === "string" && value.deviceId.length > 0
    && typeof value.processedAt === "string" && Number.isFinite(Date.parse(value.processedAt));
  if (!matchesMarker(marker, CUSTOMER_DATA_REQUEST_CLEANUP_SCHEMA)) return null;
  try {
    const input = clone(record);
    if (Object.hasOwn(input, "dataRequestLocalCleanup")) {
      const local = input.dataRequestLocalCleanup;
      if (!matchesMarker(local, "customer-data-request-local-cleanup-v1")
        || Object.keys(local).some(key => !["schema", "requestId", "targetHash", "originalHash", "storeName", "recordId", "field", "processedAt", "actorId", "deviceId"].includes(key))) return null;
      delete input.dataRequestLocalCleanup;
    }
    const source = { ...input, revision: target.revision };
    const exact = redactCustomerDataRequestRecord(source, target, {
      requestId: target.requestId, targetHash: target.targetHash, originalHash: target.hash,
      processedAt: marker.processedAt, actorId: marker.actorId, deviceId: marker.deviceId,
    });
    // The ordinary merge retains the local row timestamp while it may choose
    // the PC's cleanup marker. The timestamp is already edit-comparison metadata.
    exact.updatedAt = input.updatedAt;
    if (canonicalizeJson(input) !== canonicalizeJson(exact)) return null;
    return redactCustomerDataRequestRecord(source, target, {
      requestId: target.requestId, targetHash: target.targetHash, originalHash: target.hash,
      processedAt: target.processedAt, actorId: null, deviceId: null,
    });
  } catch { return null; }
}

export async function assertCustomerDataRequestWriteAllowed(tx, { storeName, recordId, customerId = null, storeId = null, field = null, baseRevision = null } = {}) {
  await assertCustomerUseWriteAllowed(tx, { storeName, recordId, customerId, storeId, field });
  const guards = await loadCustomerDataRequestWriteGuards(tx, { customerId, storeId });
  assertCustomerNotPermanentlyDeleted(guards, { customerId, storeName, recordId });
  const matched = guards.filter((target) => targetMatches(target, { storeName, recordId, field }));
  if (!matched.length) return { allowed: true };
  const revision = Number(baseRevision);
  const blocking = matched.find((target) => !(Number.isFinite(revision) && target.revision !== null && revision > target.revision));
  if (!blocking) return { allowed: true };
  fail(
    CUSTOMER_DATA_REQUEST_WRITE_GUARD_ERROR_CODES.STALE_WRITE,
    "정리된 고객 자료의 이전 원문을 다시 저장할 수 없습니다. 현재 기록을 다시 열어 작성해주세요.",
    { storeName, recordId, field: field ?? null, requestId: blocking.requestId },
  );
}

export async function assertSalesMemoWriteAllowed(tx, storeName, record) {
  const existing = await requestToPromise(tx.objectStore(storeName).get(record.id));
  if (existing && (existing.customerId !== record.customerId || existing.storeId !== record.storeId)) {
    fail(CUSTOMER_DATA_REQUEST_WRITE_GUARD_ERROR_CODES.STALE_WRITE, "다른 고객이나 매장의 판매 기록 ID를 다시 사용할 수 없습니다.");
  }
  const fields = storeName === STORE_NAMES.salesProposals ? ["decisionReason"] : ["note", "reasonNote"];
  for (const field of fields) await assertCustomerDataRequestWriteAllowed(tx, { storeName, recordId: record.id,
    customerId: record.customerId, storeId: record.storeId, field });
}

export async function redactValueForCustomerDataRequestCleanup(tx, value, { customerId = null, storeId = null, storeName = null, recordId = null, baseRevision = null, now = new Date(), actorId = null, deviceId = null } = {}) {
  const guards = await loadCustomerDataRequestWriteGuards(tx, { customerId, storeId });
  assertCustomerNotPermanentlyDeleted(guards, { customerId, storeName, recordId });
  if (!guards.length) return { value, changed: false, redactedTargets: [] };
  return redactWithTargets(value, guards, { storeName, recordId, baseRevision, now: iso(now), actorId, deviceId });
}

function assertCustomerNotPermanentlyDeleted(guards, { customerId, storeName, recordId }) {
  const deleted = guards.find(target => target.storeName === STORE_NAMES.customers && !target.field
    && (customerId && target.customerId === customerId || storeName === STORE_NAMES.customers && target.recordId === recordId));
  if (deleted) fail(CUSTOMER_DATA_REQUEST_WRITE_GUARD_ERROR_CODES.STALE_WRITE,
    '삭제한 고객의 원문을 다시 저장할 수 없습니다. 다른 고객을 선택해주세요.', { customerId, requestId: deleted.requestId });
}

export function redactWithTargets(value, targets, { storeName = null, recordId = null, baseRevision = null, now = new Date(), actorId = null, deviceId = null } = {}) {
  const redactedTargets = [];
  const seen = new Set();
  const visit = (node, inheritedStoreName = storeName, inheritedRecordId = recordId, inheritedRevision = baseRevision) => {
    if (Array.isArray(node)) return node.map((item) => visit(item, inheritedStoreName, inheritedRecordId, inheritedRevision));
    if (!node || typeof node !== "object") return node;
    const effectiveStore = node.storeName ?? node.collectionName ?? node.kindStoreName ?? inheritedStoreName;
    const effectiveRecordId = String(node.recordKind && node.recordId ? node.recordId : (node.id ?? node.recordId ?? inheritedRecordId ?? ""));
    const effectiveRevision = firstFinite(node.revision, node.baseRevision, inheritedRevision);
    let current = clone(node);
    for (const target of targets) {
      if (hasSameCleanupMarker(current, target)) continue;
      if (target.field) {
        if (effectiveStore === target.storeName && effectiveRecordId === target.recordId && (customerGeneralInformationTargetField(target.storeName, target.field)
          ? hasCustomerGeneralInformationField(target.storeName, current, target.field)
            && customerDataRequestValueHash(customerDataRequestMemoHashPayload(target.storeName, node, target.field)) === target.hash
          : isCustomerHeadquartersRequestMemoTarget(target) ? isCustomerHeadquartersRequestRevision(current)
            && current.draft.note !== null : Object.prototype.hasOwnProperty.call(current, target.field)) && shouldRedactAtRevision(target, effectiveRevision)) {
          current = redactCustomerDataRequestMemoValue(current, target, cleanupContext(target, { now, actorId, deviceId }));
          mark(target);
        }
        if (target.storeName === STORE_NAMES.sharedNotes && target.field === "text" && effectiveStore === STORE_NAMES.sharedNoteEvents && String(current.noteId ?? "") === target.recordId) {
          current = redactSharedNoteEvent(current, target, { now, actorId, deviceId });
          mark({ ...target, storeName: STORE_NAMES.sharedNoteEvents, recordId: String(current.id ?? current.recordId ?? target.recordId), field: "textSnapshot" });
        }
      } else if (effectiveStore === target.storeName && effectiveRecordId === target.recordId && shouldRedactAtRevision(target, effectiveRevision)) {
        if (isNotebookRecordWrapper(current, effectiveStore)) {
          current = redactNotebookRecordWrapper(current, target, cleanupContext(target, { now, actorId, deviceId }));
          mark(target);
          continue;
        }
        if (isDraftLikeRecord(current, effectiveStore)) {
          current = redactDraftLikeRecord(current, target, cleanupContext(target, { now, actorId, deviceId }));
          mark(target);
          continue;
        }
        if (!isDomainRecordLike(current, effectiveStore)) continue;
        current = redactCustomerDataRequestRecord(current, target, cleanupContext(target, { now, actorId, deviceId }));
        mark(target);
      }
    }
    for (const [key, child] of Object.entries(current)) {
      if (key === "dataRequestRedaction" || key === "dataRequestRedactions") continue;
      current[key] = visit(child, inferChildStoreName(key, effectiveStore), effectiveRecordId, inheritedRevisionForChild(key, current, effectiveRevision));
    }
    return current;
  };
  const projected = visit(value, storeName, recordId, baseRevision);
  return { value: projected, changed: redactedTargets.length > 0, redactedTargets };

  function mark(target) {
    const key = `${target.storeName}:${target.recordId}:${target.field ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    redactedTargets.push({ storeName: target.storeName, recordId: target.recordId, field: target.field ?? null, hash: target.hash ?? null, requestId: target.requestId ?? null });
  }
}

function hasSameCleanupMarker(record, target) {
  const markers = [];
  if (record?.dataRequestRedaction) markers.push(record.dataRequestRedaction);
  if (Array.isArray(record?.dataRequestRedactions)) markers.push(...record.dataRequestRedactions);
  if (record?.redactedByCustomerDataRequest === true) markers.push(record);
  return markers.some((marker) => marker
    && marker.requestId === target.requestId
    && marker.targetHash === target.targetHash
    && marker.storeName === target.storeName
    && marker.recordId === target.recordId
    && String(marker.field ?? "") === String(target.field ?? ""));
}

function targetMatches(target, { storeName, recordId, field = null } = {}) {
  return String(target.storeName) === String(storeName) && String(target.recordId) === String(recordId) && String(target.field ?? "") === String(field ?? "");
}

function redactSharedNoteEvent(record, target, { now, actorId, deviceId }) {
  const next = clone(record);
  const processedAt = iso(now);
  if (Object.prototype.hasOwnProperty.call(next, "text")) next.text = null;
  next.textSnapshot = null;
  next.categorySnapshot = null;
  next.revision = nextRevision(next.revision);
  next.updatedAt = processedAt;
  next.dataRequestRedactions = [...(Array.isArray(next.dataRequestRedactions) ? next.dataRequestRedactions : []), {
    schema: CUSTOMER_DATA_REQUEST_CLEANUP_SCHEMA,
    requestId: target.requestId,
    targetHash: target.targetHash,
    originalHash: target.hash,
    storeName: STORE_NAMES.sharedNoteEvents,
    recordId: String(next.id ?? next.recordId ?? target.recordId),
    field: "textSnapshot",
    linkedRecordId: target.recordId,
    processedAt,
    actorId,
    deviceId,
  }];
  return next;
}

function isNotebookRecordWrapper(record, storeName) {
  return storeName === STORE_NAMES.chartSessions
    && record
    && typeof record === "object"
    && Object.prototype.hasOwnProperty.call(record, "draft")
    && Object.prototype.hasOwnProperty.call(record, "saved")
    && !Object.prototype.hasOwnProperty.call(record, "payload");
}

function isDraftLikeRecord(record, storeName) {
  if (!record || typeof record !== "object") return false;
  if (storeName === STORE_NAMES.chartSessions) {
    return Boolean(record.document?.blocks || record.blocks || record.content?.blocks);
  }
  return !isDomainRecordLike(record, storeName);
}

function isDomainRecordLike(record, storeName) {
  if (!record || typeof record !== "object") return false;
  if (storeName === STORE_NAMES.chartSessions) return Boolean(record.payload || record.customerId || record.storeId);
  return Boolean(record.customerId || record.storeId || record.revision !== undefined || record.id || record.recordId);
}

function redactNotebookRecordWrapper(record, target, context) {
  const next = clone(record);
  const savedRevision = firstFinite(next.saved?.revision);
  if (next.saved && shouldRedactAtRevision(target, savedRevision)) {
    next.saved = redactCustomerDataRequestRecord(next.saved, target, context);
  }
  const draftRevision = firstFinite(next.draft?.baseRevision, savedRevision);
  if (next.draft && shouldRedactAtRevision(target, draftRevision)) {
    next.draft = redactDraftContent(next.draft, target, context);
  }
  next.dataRequestRedacted = true;
  next.dataRequestRedaction = cleanupContext(target, { now: context.processedAt, actorId: context.actorId, deviceId: context.deviceId });
  return next;
}

function redactDraftLikeRecord(record, target, context) {
  const next = clone(record);
  if (target.storeName === STORE_NAMES.careRecords) {
    return redactCareDraftLikeRecord(next, target, context);
  }
  if (next.document?.blocks) {
    next.document = { ...next.document, blocks: redactedBlocks() };
  }
  if (next.blocks) next.blocks = redactedBlocks();
  if (next.content?.blocks) next.content = redactContent(next.content);
  if (next.annotationsByView) next.annotationsByView = {};
  if (next.drawings) next.drawings = {};
  next.customerDataRequestRedacted = true;
  next.dataRequestRedaction = cleanupContext(target, { now: context.processedAt, actorId: context.actorId, deviceId: context.deviceId });
  return next;
}

function redactCareDraftLikeRecord(record, target, context) {
  const next = clone(record);
  for (const key of CARE_DRAFT_TEXT_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(next, key)) next[key] = "";
  }
  for (const key of CARE_DRAFT_LIST_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(next, key)) next[key] = [];
  }
  if (Object.prototype.hasOwnProperty.call(next, "responseLevel")) next.responseLevel = null;
  if (Object.prototype.hasOwnProperty.call(next, "assessmentType")) next.assessmentType = "none";
  next.customerDataRequestRedacted = true;
  next.dataRequestRedaction = cleanupContext(target, { now: context.processedAt, actorId: context.actorId, deviceId: context.deviceId });
  return next;
}

function redactDraftContent(draft, target, context) {
  const next = clone(draft);
  if (Object.prototype.hasOwnProperty.call(next, "pendingDrawingText")) next.pendingDrawingText = "";
  if (next.content) next.content = redactContent(next.content);
  if (next.baseline) next.baseline = redactContent(next.baseline);
  next.undo = [];
  next.redo = [];
  next.customerDataRequestRedacted = true;
  next.dataRequestRedaction = cleanupContext(target, { now: context.processedAt, actorId: context.actorId, deviceId: context.deviceId });
  return next;
}

function redactContent(content) {
  return {
    ...clone(content),
    blocks: redactedBlocks(),
    drawings: {},
  };
}

function redactedBlocks() {
  return [{ id: "customer-data-request-redacted", text: "", size: 16, color: "ink", bold: false }];
}

const CARE_DRAFT_TEXT_FIELDS = Object.freeze([
  "specialNote",
  "beforeNote",
  "responseNote",
  "nextVisitNote",
  "beforeAfterNote",
]);

const CARE_DRAFT_LIST_FIELDS = Object.freeze([
  "performedCareItems",
  "responseTags",
  "recommendedProgramIds",
  "voiceSummaryRefs",
]);

function cleanupContext(target, { now, actorId, deviceId }) {
  return {
    requestId: target.requestId,
    targetHash: target.targetHash,
    originalHash: target.hash,
    processedAt: iso(now),
    actorId,
    deviceId,
  };
}

function inferChildStoreName(key, fallback = null) {
  const map = {
    customer: STORE_NAMES.customers,
    visit: STORE_NAMES.visits,
    visits: STORE_NAMES.visits,
    intake: STORE_NAMES.intakes,
    intakes: STORE_NAMES.intakes,
    careRecords: STORE_NAMES.careRecords,
    chartSessions: STORE_NAMES.chartSessions,
    returnCheckIns: STORE_NAMES.returnCheckIns,
    careEpisodes: STORE_NAMES.careEpisodes,
    sharedNotes: STORE_NAMES.sharedNotes,
    sharedNoteEvents: STORE_NAMES.sharedNoteEvents,
    records: fallback,
    draft: fallback,
    baseRecord: fallback,
    content: fallback,
    baseline: fallback,
    history: fallback,
    saved: fallback,
  };
  return map[key] ?? fallback;
}

function inheritedRevisionForChild(key, parent, revision) {
  if (key === "content" || key === "baseline") return firstFinite(parent?.baseRevision, revision);
  return revision;
}

function shouldRedactAtRevision(target, revision) {
  const targetRevision = Number(target.revision);
  if (!Number.isFinite(targetRevision)) return true;
  if (!Number.isFinite(Number(revision))) return true;
  return Number(revision) <= targetRevision;
}

function firstFinite(...values) {
  for (const value of values) {
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return null;
}

function nextRevision(value) {
  const revision = Number(value);
  return Number.isFinite(revision) ? revision + 1 : 1;
}

function iso(now = new Date()) {
  return typeof now === "string" ? now : now.toISOString();
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
