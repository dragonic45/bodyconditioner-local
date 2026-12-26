import { isStoreManagerActor } from "./masterStoreAccess.js";
import { isCustomerHeadquartersRequestRevision, CUSTOMER_HEADQUARTERS_REQUEST_NOTE_FIELD } from "./customerHeadquartersRequestDraft.js";
import { canonicalizeJson, sha256Base64Url } from "./deviceSync.js";
import { CUSTOMER_GENERAL_INFORMATION_KIND, isCustomerGeneralInformationScope, isCustomerGeneralInformationField,
  customerGeneralInformationFields, customerGeneralInformationTargetField, customerGeneralInformationValue } from "./customerDataRequestGeneralInformation.js";

export const CUSTOMER_DATA_REQUEST_KIND = "health_record_delete";
export const CUSTOMER_DATA_REQUEST_STATES = Object.freeze(["received", "pending"]);
export const CUSTOMER_DATA_REQUEST_SCHEMA = "customer-data-request-v1";

export const CUSTOMER_DATA_REQUEST_ERROR_CODES = Object.freeze({
  AUTH_REQUIRED: "CUSTOMER_DATA_REQUEST_AUTH_REQUIRED",
  INVALID_INPUT: "CUSTOMER_DATA_REQUEST_INVALID_INPUT",
  NOT_FOUND: "CUSTOMER_DATA_REQUEST_NOT_FOUND",
  SCOPE_EMPTY: "CUSTOMER_DATA_REQUEST_SCOPE_EMPTY",
  TARGET_STALE: "CUSTOMER_DATA_REQUEST_TARGET_STALE",
  REQUEST_REUSED: "CUSTOMER_DATA_REQUEST_REUSED",
});

export class CustomerDataRequestError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "CustomerDataRequestError";
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = {}) {
  throw new CustomerDataRequestError(code, message, details);
}

export function requireCustomerDataRequestDirector(actor = null) {
  if (actor?.authenticated !== true || !isStoreManagerActor(actor) || !safeId(actor.id) || !safeId(actor.storeId)) {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.AUTH_REQUIRED, "현재 매장관리자로 고객정보 요청을 접수해주세요.");
  }
  return {
    actorId: String(actor.id),
    role: actor.role,
    storeId: String(actor.storeId),
    authGrantId: safeOptional(actor.authGrantId),
    authorizationSource: safeOptional(actor.authorizationSource),
  };
}

export function normalizeCustomerDataRequestScope(scope = {}) {
  const kind = String(scope.kind ?? "").trim();
  if (kind === 'all_customer') {
    if (Object.keys(scope).some(key => key !== 'kind')) fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, '고객 삭제 범위를 다시 확인해주세요.');
    return { kind };
  }
  if (isCustomerGeneralInformationScope(scope)) {
    const keys = kind === "all_general" ? ["kind"] : ["kind", "fields"];
    if (Object.keys(scope).some(key => !keys.includes(key))) fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, "일반정보 요청에 다른 처리 범위를 함께 넣을 수 없습니다.");
    if (kind === "all_general") return { kind };
    if (!Array.isArray(scope.fields) || scope.fields.some(field => !isCustomerGeneralInformationField(field))) fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, "정리할 일반정보 항목을 다시 선택해주세요.");
    const fields = [...new Set(scope.fields)].sort();
    if (!fields.length) fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.SCOPE_EMPTY, "정리할 일반정보 항목을 선택해주세요.");
    return { kind, fields };
  }
  const memoTargets = normalizeMemoTargetRefs(scope.memoTargets ?? []);
  if (kind === "all_health") return { kind, memoTargets };
  if (kind !== "selected") {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, "고객정보 요청 범위를 다시 선택해주세요.", { field: "scope.kind" });
  }
  const visitIds = uniqueSafeIds(scope.visitIds ?? [], "visitIds");
  const chartSessionIds = uniqueSafeIds(scope.chartSessionIds ?? [], "chartSessionIds");
  if (visitIds.length === 0 && chartSessionIds.length === 0 && memoTargets.length === 0) {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.SCOPE_EMPTY, "요청할 방문·독립 차트 또는 메모 항목을 선택해주세요.");
  }
  return { kind, visitIds, chartSessionIds, memoTargets };
}

export const customerDataRequestKindForScope = scope => isCustomerGeneralInformationScope(scope) ? CUSTOMER_GENERAL_INFORMATION_KIND : CUSTOMER_DATA_REQUEST_KIND;

function validateGeneralTargets(scope, targets, customerId) {
  if (!isCustomerGeneralInformationScope(scope)) return;
  const selected = customerGeneralInformationFields(scope);
  if (targets.some(target => target.kind !== "generalField" || target.customerId !== customerId
    || (target.storeName === "customers" && target.recordId !== customerId)
    || !selected.includes(customerGeneralInformationTargetField(target.storeName, target.field)))) {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, "선택한 일반정보와 요청 대상이 다릅니다.");
  }
}

export async function buildCustomerDataRequestPreview({ customer, scope, targets, actor, deviceId, now = new Date() }) {
  const actorIdentity = requireCustomerDataRequestDirector(actor);
  const storeId = String(customer?.storeId ?? "");
  const customerId = String(customer?.id ?? "");
  if (!safeId(customerId) || storeId !== actorIdentity.storeId) {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.NOT_FOUND, "현재 매장의 고객을 다시 선택해주세요.", { customerId });
  }
  const normalizedScope = normalizeCustomerDataRequestScope(scope);
  const stableTargets = normalizeTargets(targets);
  validateGeneralTargets(normalizedScope, stableTargets, customerId);
  const kind = customerDataRequestKindForScope(normalizedScope);
  if (stableTargets.length === 0) {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.SCOPE_EMPTY, "요청할 고객정보가 없습니다.");
  }
  const targetHash = await stableHash({ version: 1, storeId, customerId, scope: normalizedScope, targets: stableTargets });
  const counts = stableTargets.reduce((acc, target) => {
    acc[target.storeName] = (acc[target.storeName] ?? 0) + 1;
    return acc;
  }, {});
  return {
    schema: CUSTOMER_DATA_REQUEST_SCHEMA,
    kind,
    storeId,
    customerId,
    scope: normalizedScope,
    targets: stableTargets,
    targetHash,
    counts,
    previewedAt: isoStamp(now),
    submitToken: await stableHash({ version: 1, kind, storeId, customerId, targetHash }),
    requestedBy: actorIdentity,
    deviceId: safeOptional(deviceId),
  };
}

export async function createCustomerDataRequestRow({ requestId, preview, actor, deviceId, now = new Date() }) {
  const id = safeRequired(requestId, "requestId");
  const actorIdentity = requireCustomerDataRequestDirector(actor);
  const checked = await validateCustomerDataRequestPreview(preview, { actor, deviceId });
  const createdAt = isoStamp(now);
  const requestHash = await stableHash({
    version: 1,
    requestId: id,
    schema: checked.schema,
    kind: checked.kind,
    storeId: checked.storeId,
    customerId: checked.customerId,
    scope: checked.scope,
    targetHash: checked.targetHash,
    targets: checked.targets,
    actorId: actorIdentity.actorId,
    deviceId: safeOptional(deviceId),
  });
  return {
    id,
    requestId: id,
    schema: checked.schema,
    kind: checked.kind,
    state: "received",
    storeId: checked.storeId,
    customerId: checked.customerId,
    scope: checked.scope,
    targets: checked.targets,
    targetHash: checked.targetHash,
    counts: checked.counts,
    requestHash,
    requestedBy: actorIdentity,
    deviceId: safeOptional(deviceId),
    createdAt,
    updatedAt: createdAt,
    completedAt: null,
    result: { state: "pending", note: "요청 접수만 완료되었습니다. 실제 자료 정리는 후속 처리에서 확인합니다." },
  };
}

export async function validateCustomerDataRequestPreview(preview = {}, { actor, deviceId = null } = {}) {
  const actorIdentity = requireCustomerDataRequestDirector(actor);
  if (preview?.schema !== CUSTOMER_DATA_REQUEST_SCHEMA || ![CUSTOMER_DATA_REQUEST_KIND, CUSTOMER_GENERAL_INFORMATION_KIND].includes(preview.kind)) {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, "고객정보 요청 확인 자료가 올바르지 않습니다.");
  }
  const storeId = safeRequired(preview.storeId, "storeId");
  const customerId = safeRequired(preview.customerId, "customerId");
  if (storeId !== actorIdentity.storeId) {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.AUTH_REQUIRED, "현재 매장의 요청 확인 자료가 아닙니다.");
  }
  if (preview.requestedBy?.actorId && preview.requestedBy.actorId !== actorIdentity.actorId) {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.AUTH_REQUIRED, "요청을 확인한 관리자와 현재 관리자가 다릅니다.");
  }
  const previewDeviceId = safeOptional(preview.deviceId);
  const currentDeviceId = safeOptional(deviceId);
  if (previewDeviceId && currentDeviceId && previewDeviceId !== currentDeviceId) {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.AUTH_REQUIRED, "요청을 확인한 기기와 현재 기기가 다릅니다.");
  }
  const scope = normalizeCustomerDataRequestScope(preview.scope);
  const targets = normalizeTargets(preview.targets);
  const kind = customerDataRequestKindForScope(scope);
  if (preview.kind !== kind) fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, "요청 종류와 선택 범위가 다릅니다.");
  validateGeneralTargets(scope, targets, customerId);
  const targetHash = await stableHash({ version: 1, storeId, customerId, scope, targets });
  if (preview.targetHash !== targetHash) {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.TARGET_STALE, "요청 대상 확인 정보가 현재 자료와 다릅니다.");
  }
  const counts = targets.reduce((acc, target) => {
    acc[target.storeName] = (acc[target.storeName] ?? 0) + 1;
    return acc;
  }, {});
  const submitToken = await stableHash({ version: 1, kind, storeId, customerId, targetHash });
  if (preview.submitToken && preview.submitToken !== submitToken) {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.TARGET_STALE, "요청 대상 확인 토큰이 현재 자료와 다릅니다.");
  }
  return { schema: CUSTOMER_DATA_REQUEST_SCHEMA, kind, storeId, customerId, scope, targets, targetHash, counts, submitToken };
}

export function summarizeCustomerDataRequestRow(row = {}) {
  return {
    requestId: row.requestId,
    kind: row.kind,
    state: row.state,
    storeId: row.storeId,
    customerId: row.customerId,
    scope: row.scope,
    counts: row.counts ?? {},
    targetHash: row.targetHash,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt ?? null,
    result: row.result ?? { state: "pending" },
  };
}


export function customerDataRequestRecordHashPayload(storeName, record, { customerStoreId = null } = {}) {
  const normalized = normalizeCustomerDataRequestHashRecord(storeName, record, { customerStoreId });
  if (storeName === 'customers' && normalized) {
    // Local acknowledgement cursors do not change the customer original.
    for (const key of ['syncScope', 'workspaceHubRecordRevision', 'workspaceSyncedRecordRevision', 'workspaceSyncedServerSeq', 'workspaceLastSyncedAt']) delete normalized[key];
  }
  return { storeName, record: normalized };
}

export function customerDataRequestMemoHashPayload(storeName, record, field, { customerStoreId = null, relatedEvents = [] } = {}) {
  const normalized = normalizeCustomerDataRequestHashRecord(storeName, record, { customerStoreId });
  return {
    storeName,
    recordId: normalized.id,
    field,
    value: customerDataRequestMemoValue(storeName, normalized, field),
    revision: storeName === "syncMeta" && isCustomerHeadquartersRequestRevision(normalized) ? normalized.draft.revision : normalized.revision ?? 0,
    relatedEvents: relatedEvents.map((event) => normalizeCustomerDataRequestHashRecord("sharedNoteEvents", event, { customerStoreId }))
      .sort((a, b) => String(a.id ?? "").localeCompare(String(b.id ?? ""))),
  };
}

export function customerDataRequestMemoValue(storeName, record, field) {
  if (storeName === "syncMeta" && field === CUSTOMER_HEADQUARTERS_REQUEST_NOTE_FIELD && isCustomerHeadquartersRequestRevision(record)) return record.draft.note;
  if (customerGeneralInformationTargetField(storeName, field)) return customerGeneralInformationValue(storeName, record, field);
  return storeName === "bundlePurchases" && field === "exchange.reason" ? record?.exchange?.reason : record?.[field];
}

export function normalizeCustomerDataRequestHashRecord(storeName, record, { customerStoreId = null } = {}) {
  const normalized = jsonSafe(record);
  if (normalized && typeof normalized === "object" && storeName !== "customers" && customerStoreId && !normalized.storeId) {
    normalized.storeId = customerStoreId;
  }
  return normalized;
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

export async function stableHash(value) {
  return `sha256:${await sha256Base64Url(canonicalizeJson(value))}`;
}

function normalizeTargets(targets = []) {
  if (!Array.isArray(targets)) {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, "요청 대상 목록이 올바르지 않습니다.");
  }
  const normalized = targets.map(normalizeTarget).sort(compareTarget);
  const seen = new Set();
  for (const target of normalized) {
    const key = `${target.storeName}:${target.recordId}:${target.field ?? ""}`;
    if (seen.has(key)) fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, "요청 대상이 중복되었습니다.", { key });
    seen.add(key);
  }
  return normalized;
}

function normalizeTarget(target = {}) {
  const storeName = safeRequired(target.storeName, "target.storeName");
  const recordId = safeRequired(target.recordId, "target.recordId");
  const kind = safeRequired(target.kind, "target.kind");
  const hash = safeRequired(target.hash, "target.hash");
  return {
    storeName,
    kind,
    recordId,
    customerId: safeRequired(target.customerId, "target.customerId"),
    visitId: safeOptional(target.visitId),
    visitDate: safeOptional(target.visitDate),
    chartScope: safeOptional(target.chartScope),
    field: safeOptional(target.field),
    label: safeOptional(target.label),
    hidden: target.hidden === true,
    revision: Number.isFinite(Number(target.revision)) ? Number(target.revision) : 0,
    hash,
  };
}

function compareTarget(a, b) {
  return `${a.storeName}\u0000${a.kind}\u0000${a.recordId}\u0000${a.field ?? ""}`.localeCompare(`${b.storeName}\u0000${b.kind}\u0000${b.recordId}\u0000${b.field ?? ""}`);
}

function normalizeMemoTargetRefs(values) {
  if (!Array.isArray(values)) fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, "memoTargets 값이 올바르지 않습니다.");
  const normalized = values.map((target, index) => ({
    storeName: safeRequired(target?.storeName, `memoTargets.${index}.storeName`),
    recordId: safeRequired(target?.recordId, `memoTargets.${index}.recordId`),
    field: safeRequired(target?.field, `memoTargets.${index}.field`),
    hash: safeOptional(target?.hash ?? target?.expectedHash),
  })).sort((a, b) => `${a.storeName}\u0000${a.recordId}\u0000${a.field}`.localeCompare(`${b.storeName}\u0000${b.recordId}\u0000${b.field}`));
  const seen = new Set();
  for (const target of normalized) {
    const key = `${target.storeName}:${target.recordId}:${target.field}`;
    if (seen.has(key)) fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, "메모 대상이 중복되었습니다.", { key });
    seen.add(key);
  }
  return normalized;
}

function uniqueSafeIds(values, field) {
  if (!Array.isArray(values)) fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, `${field} 값이 올바르지 않습니다.`);
  return [...new Set(values.map((value) => safeRequired(value, field)))].sort();
}

function safeRequired(value, field) {
  const normalized = safeOptional(value);
  if (!normalized) fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, `${field} 값이 필요합니다.`, { field });
  return normalized;
}

function safeOptional(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text || /[\u0000-\u001f\u007f]/u.test(text)) return null;
  return text;
}

function safeId(value) {
  return Boolean(safeOptional(value));
}

function isoStamp(now = new Date()) {
  if (typeof now === "string") return new Date(now).toISOString();
  return now.toISOString();
}
