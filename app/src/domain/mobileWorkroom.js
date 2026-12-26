import {
  canonicalizeJson,
  createOperationId,
  sha256Base64Url,
} from "./deviceSync.js";
import {
  isOfflineAuthorAuthorizationId,
  isPairedLocalAuthorizationSource,
} from "./offlineAuthorization.js";

export const MOBILE_WORKROOM_CONTRACT_VERSION = 1;
export const MOBILE_WORKROOM_DB_NAME = "body-conditioner-mobile-workroom-v1";
export const MOBILE_WORKROOM_DB_VERSION = 2;
export const MOBILE_WORKROOM_KINDS = Object.freeze([
  "reservation",
  "payment_record",
  "refund_request",
  "material_record",
  "policy_quote",
]);
// Retired add-on kinds remain readable for immutable archives, not active work.
export const ACTIVE_MOBILE_WORKROOM_KINDS = Object.freeze([]);
export const MOBILE_WORKROOM_STORES = Object.freeze({
  reservation: "mobileReservationRequests",
  payment_record: "mobilePaymentRecords",
  refund_request: "mobileRefundRequests",
  material_record: "mobileMaterialRecords",
  policy_quote: "mobilePolicyQuotes",
});

export const MOBILE_WORKROOM_ERROR_CODES = Object.freeze({
  AUTH_REQUIRED: "WORKROOM_AUTH_REQUIRED",
  STORE_MISMATCH: "WORKROOM_STORE_MISMATCH",
  DRAFT_ACTOR_MISMATCH: "WORKROOM_DRAFT_ACTOR_MISMATCH",
  INVALID_INPUT: "WORKROOM_INVALID_INPUT",
  UNKNOWN_FIELD: "WORKROOM_UNKNOWN_FIELD",
  PAYMENT_PROJECTION_REQUIRED: "WORKROOM_PAYMENT_PROJECTION_REQUIRED",
  OPERATION_IMMUTABLE_MISMATCH: "WORKROOM_OPERATION_IMMUTABLE_MISMATCH",
  STALE_REVISION: "WORKROOM_STALE_REVISION",
  CONFLICT: "WORKROOM_CONFLICT",
  TRANSPORT_UNAVAILABLE: "WORKROOM_TRANSPORT_UNAVAILABLE",
  PC_RESULT_UNKNOWN: "WORKROOM_PC_RESULT_UNKNOWN",
  DRAFT_INCOMPLETE: "WORKROOM_DRAFT_INCOMPLETE",
  FEATURE_RETIRED: "WORKROOM_FEATURE_RETIRED",
});

const ROLES = new Set(["therapist", "director", "hq"]);
const RESERVATION_COMMANDS = new Set(["create", "update", "cancel", "restore"]);
const RESERVATION_FIELDS = new Set([
  "command", "reservationId", "expectedVersion", "customerId", "programId", "staffId",
  "startLocal", "memo", "channel", "reason", "refundDisposition", "requestNaver",
]);
const REFUND_FIELDS = new Set(["paymentId", "amountKRW", "reason", "requestedAt"]);
const PAYMENT_FIELDS = new Set([
  "providerIdentity", "sourceEvidence", "amountKRW", "paidAt", "customerId", "visitId", "linkedAt",
]);
const MATERIAL_FIELDS = new Set([
  "entryId", "visitId", "programId", "materialId", "state", "actualCostKRW", "quantity",
  "costBasis", "sourceEvidence", "programExpectedCostKRW", "recordedAt",
]);
const QUOTE_FIELDS = new Set([
  "requestId", "programId", "policyId", "customerType", "onDate", "expectedCatalogRevision",
  "expectedPolicyRevision", "reference", "customerId", "visitId",
]);
const OPERATION_FIELDS = new Set([
  "contractVersion", "realmId", "operationId", "deviceId", "storeName", "entityId",
  "operation", "baseRevision", "clientRevision", "author", "authoredAt", "payload", "payloadHash",
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const HASH_PATTERN = /^sha256:[A-Za-z0-9_-]{43}$/u;
const LOCAL_DRAFT_FORM_KEYS = Object.freeze({
  payment_record: Object.freeze(["visitId", "amountKRW", "providerId", "providerStoreId", "providerTransactionId", "receiptReference", "paidAt"]),
  refund_request: Object.freeze(["paymentId", "amountKRW", "reason"]),
  material_record: Object.freeze(["entryId", "visitId", "programId", "materialId", "state", "quantity", "unit", "knownCostKRW", "reference"]),
  policy_quote: Object.freeze(["requestId", "visitId", "programId", "policyId", "customerType", "onDate", "expectedCatalogRevision", "expectedPolicyRevision", "reference"]),
});

export class MobileWorkroomError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "MobileWorkroomError";
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details) {
  throw new MobileWorkroomError(code, message, details);
}

function plainObject(value, label, allowed = null) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, `${label} 형식이 올바르지 않습니다.`);
  }
  if (allowed) {
    for (const key of Object.keys(value)) {
      if (!allowed.has(key)) fail(MOBILE_WORKROOM_ERROR_CODES.UNKNOWN_FIELD, `${label}에 허용되지 않은 ${key} 항목이 있습니다.`);
    }
  }
  return value;
}

function text(value, label, max = 200) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized || normalized.length > max || /[\u0000-\u001f\u007f]/u.test(normalized)) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, `${label}을(를) 확인해 주세요.`);
  }
  return normalized;
}

function optionalText(value, label, max = 200) {
  return value == null || value === "" ? null : text(value, label, max);
}

function isoTime(value, label) {
  const input = value instanceof Date ? value.toISOString() : String(value ?? "");
  if (!Number.isFinite(Date.parse(input))) fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, `${label}에 유효한 시각이 필요합니다.`);
  return new Date(Date.parse(input)).toISOString();
}

export function normalizeMobileWorkroomActor(actor, expectedStoreId = actor?.storeId) {
  const staffId = text(actor?.id ?? actor?.staffId, "직원 식별자", 150);
  const role = text(actor?.role, "직원 역할", 40);
  const storeId = text(actor?.storeId, "직원 매장", 150);
  if (actor?.authenticated !== true || !ROLES.has(role)) {
    fail(MOBILE_WORKROOM_ERROR_CODES.AUTH_REQUIRED, "현재 직원 인증이 필요합니다.");
  }
  if (storeId !== text(expectedStoreId, "업무 매장", 150)) {
    fail(MOBILE_WORKROOM_ERROR_CODES.STORE_MISMATCH, "다른 매장의 업무는 처리할 수 없습니다.");
  }
  const authorizationId = optionalText(
    actor.authGrantId ?? actor.localAuthorizationId ?? actor.attributionAuthGrantId,
    "직원 권한 식별자",
    220,
  );
  const locallyAuthorized = actor.authMode === "local"
    || (actor.authMode == null
      && isPairedLocalAuthorizationSource(actor.authorizationSource)
      && isOfflineAuthorAuthorizationId(authorizationId));
  return {
    staffId,
    role,
    storeId,
    authorizationId,
    authMode: locallyAuthorized ? "local" : "online",
  };
}

function localDraftString(value, label, max = 2000) {
  if (typeof value !== "string" || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, `${label} 임시 저장 값을 확인해 주세요.`);
  }
  return value;
}

export function isIncompleteMobileWorkroomDraft(kind, values) {
  return Object.hasOwn(LOCAL_DRAFT_FORM_KEYS, kind)
    && values?.draftFormVersion === 1
    && values?.draftForm != null;
}

export function normalizeMobileWorkroomDraftValues(kind, values) {
  if (!isIncompleteMobileWorkroomDraft(kind, values)) return normalizeMobileWorkroomValues(kind, values);
  const source = plainObject(values, "로컬 업무 임시 저장", new Set(["customerId", "draftFormVersion", "draftForm"]));
  const allowedKeys = LOCAL_DRAFT_FORM_KEYS[kind];
  const form = plainObject(source.draftForm, "로컬 업무 입력", new Set(allowedKeys));
  if (Object.keys(form).length !== allowedKeys.length || allowedKeys.some((key) => !Object.hasOwn(form, key))) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "로컬 업무 임시 저장 항목이 빠졌습니다.");
  }
  return {
    customerId: text(source.customerId, "고객 식별자", 180),
    draftFormVersion: 1,
    draftForm: Object.fromEntries(allowedKeys.map((key) => [key, localDraftString(form[key], key)])),
  };
}

export function isRecoverableMisclassifiedLocalWorkroomOperation(operation) {
  return operation?.status === "failed"
    && operation?.lastErrorCode === "INVALID_AUTH_GRANT"
    && operation?.author?.authMode === "online"
    && isOfflineAuthorAuthorizationId(operation?.author?.authorizationId);
}

function normalizeReservation(values) {
  const source = plainObject(values, "예약 업무", RESERVATION_FIELDS);
  const command = text(source.command, "예약 작업", 20);
  if (!RESERVATION_COMMANDS.has(command)) fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "예약 작업 종류를 확인해 주세요.");
  const common = {
    command,
    reservationId: optionalText(source.reservationId, "예약 식별자", 180),
    expectedVersion: source.expectedVersion == null ? null : source.expectedVersion,
    customerId: optionalText(source.customerId, "고객 식별자", 180),
    programId: optionalText(source.programId, "프로그램 식별자", 180),
    staffId: optionalText(source.staffId, "담당 직원 식별자", 180),
    startLocal: optionalText(source.startLocal, "예약 시작 시각", 40),
    memo: optionalText(source.memo, "예약 메모", 2000),
    channel: optionalText(source.channel, "예약 경로", 40),
    reason: optionalText(source.reason, "처리 사유", 500),
    refundDisposition: optionalText(source.refundDisposition, "환불 확인 상태", 40),
    requestNaver: source.requestNaver === true,
  };
  if (common.expectedVersion !== null && (!Number.isSafeInteger(common.expectedVersion) || common.expectedVersion < 0)) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "예약 버전을 확인해 주세요.");
  }
  if (["update", "cancel", "restore"].includes(command) && (!common.reservationId || common.expectedVersion === null)) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "기존 예약 작업에는 예약 식별자와 현재 버전이 필요합니다.");
  }
  if (["create", "update"].includes(command)
    && (!common.customerId || !common.programId || !common.staffId || !common.startLocal)) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "예약 생성·변경에는 고객·프로그램·담당자·시각이 필요합니다.");
  }
  if (["cancel", "restore"].includes(command) && !common.reason) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "취소·복원 사유가 필요합니다.");
  }
  return common;
}

function normalizeRefund(values) {
  const source = plainObject(values, "환불 요청", REFUND_FIELDS);
  if (!Number.isSafeInteger(source.amountKRW) || source.amountKRW < 1) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "환불 요청 금액은 1원 이상의 안전한 정수여야 합니다.");
  }
  return {
    paymentId: text(source.paymentId, "원결제 식별자", 220),
    amountKRW: source.amountKRW,
    reason: text(source.reason, "환불 사유", 500),
    requestedAt: isoTime(source.requestedAt, "환불 요청 시각"),
  };
}

function optionalObject(value, label, allowed) {
  if (value == null) return null;
  return plainObject(value, label, allowed);
}

function nonnegativeInteger(value, label, { optional = false } = {}) {
  if (optional && value == null) return null;
  if (!Number.isSafeInteger(value) || value < 0) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, `${label}은(는) 0 이상의 안전한 정수여야 합니다.`);
  }
  return value;
}

function normalizeEvidence(value, label) {
  const source = plainObject(value, label, new Set(["kind", "reference", "observedAt"]));
  return {
    kind: text(source.kind, `${label} 종류`, 80),
    reference: text(source.reference, `${label} 참조`, 300),
    observedAt: isoTime(source.observedAt, `${label} 확인 시각`),
  };
}

function normalizePayment(values) {
  const source = plainObject(values, "결제 기록", PAYMENT_FIELDS);
  const provider = plainObject(
    source.providerIdentity,
    "결제 제공사 식별자",
    new Set(["providerId", "providerStoreId", "providerTransactionId"]),
  );
  if (!Number.isSafeInteger(source.amountKRW) || source.amountKRW < 1) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "결제 금액은 1원 이상의 안전한 정수여야 합니다.");
  }
  const customerId = optionalText(source.customerId, "고객 식별자", 180);
  const visitId = optionalText(source.visitId, "방문 식별자", 180);
  if (!customerId && !visitId) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "결제 기록은 확인한 고객 또는 방문을 참조해야 합니다.");
  }
  return {
    providerIdentity: {
      providerId: text(provider.providerId, "결제 제공사", 100),
      providerStoreId: text(provider.providerStoreId, "제공사 매장", 150),
      providerTransactionId: text(provider.providerTransactionId, "제공사 거래 식별자", 220),
    },
    sourceEvidence: normalizeEvidence(source.sourceEvidence, "결제 근거"),
    amountKRW: source.amountKRW,
    paidAt: isoTime(source.paidAt, "결제 시각"),
    customerId,
    visitId,
    linkedAt: isoTime(source.linkedAt, "연결 확인 시각"),
  };
}

function normalizeMaterial(values) {
  const source = plainObject(values, "재료 기록", MATERIAL_FIELDS);
  const state = text(source.state, "재료 상태", 40);
  if (!["not_used", "used_known", "used_unknown", "unrecorded"].includes(state)) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "재료 사용 상태를 확인해 주세요.");
  }
  const quantitySource = optionalObject(source.quantity, "재료 수량", new Set(["value", "unit"]));
  const quantity = quantitySource ? {
    value: Number(quantitySource.value),
    unit: text(quantitySource.unit, "재료 수량 단위", 40),
  } : null;
  if (quantity && (!Number.isFinite(quantity.value) || quantity.value <= 0)) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "재료 수량은 0보다 커야 합니다.");
  }
  let actualCostKRW = source.actualCostKRW ?? null;
  let costBasis = optionalText(source.costBasis, "재료 원가 기준", 80);
  let evidence = source.sourceEvidence == null ? null : normalizeEvidence(source.sourceEvidence, "재료 근거");
  if (state === "not_used") {
    if (actualCostKRW !== 0 || quantity || costBasis || evidence) fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "사용 안 함은 원가 0원 외 상세를 넣을 수 없습니다.");
  } else if (state === "used_known") {
    actualCostKRW = nonnegativeInteger(actualCostKRW, "실제 재료 원가");
    if (!quantity || !costBasis || !evidence) fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "원가 확인 기록에는 수량·기준·근거가 필요합니다.");
  } else if (state === "used_unknown") {
    if (actualCostKRW != null || costBasis || !evidence) fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "비용 미확인은 금액 없이 사용 근거가 필요합니다.");
  } else if (actualCostKRW != null || quantity || costBasis || evidence) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "미기록 상태에는 사용 상세를 넣을 수 없습니다.");
  }
  return {
    entryId: text(source.entryId, "재료 기록 식별자", 180),
    visitId: text(source.visitId, "방문 식별자", 180),
    programId: optionalText(source.programId, "프로그램 식별자", 180),
    materialId: optionalText(source.materialId, "재료 식별자", 180),
    state,
    actualCostKRW,
    quantity,
    costBasis,
    sourceEvidence: evidence,
    programExpectedCostKRW: nonnegativeInteger(source.programExpectedCostKRW, "프로그램 예상 원가", { optional: true }),
    recordedAt: isoTime(source.recordedAt, "재료 기록 시각"),
  };
}

function normalizeQuote(values) {
  const source = plainObject(values, "상담 견적", QUOTE_FIELDS);
  if (!["new", "returning"].includes(source.customerType)) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "고객 유형은 신규 또는 재방문이어야 합니다.");
  }
  const onDate = text(source.onDate, "견적 적용일", 10);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(onDate) || !Number.isFinite(Date.parse(`${onDate}T00:00:00Z`))) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "견적 적용일을 확인해 주세요.");
  }
  return {
    requestId: text(source.requestId, "견적 요청 식별자", 180),
    programId: text(source.programId, "프로그램 식별자", 180),
    policyId: optionalText(source.policyId, "정책 식별자", 180),
    customerType: source.customerType,
    onDate,
    expectedCatalogRevision: nonnegativeInteger(source.expectedCatalogRevision, "카탈로그 버전"),
    expectedPolicyRevision: nonnegativeInteger(source.expectedPolicyRevision, "정책 버전"),
    reference: text(source.reference, "상담 참조", 300),
    customerId: text(source.customerId, "고객 식별자", 180),
    visitId: optionalText(source.visitId, "방문 식별자", 180),
  };
}

export function normalizeMobileWorkroomValues(kind, values) {
  if (!MOBILE_WORKROOM_KINDS.includes(kind)) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "지원하지 않는 모바일 업무 종류입니다.");
  }
  if (kind === "reservation") return normalizeReservation(values);
  if (kind === "payment_record") return normalizePayment(values);
  if (kind === "refund_request") return normalizeRefund(values);
  if (kind === "material_record") return normalizeMaterial(values);
  return normalizeQuote(values);
}

function operationHashInput(operation) {
  const input = {};
  for (const field of OPERATION_FIELDS) {
    if (field !== "payloadHash") input[field] = operation[field] ?? null;
  }
  return input;
}

export async function computeMobileWorkroomOperationHash(operation, cryptoImpl = globalThis.crypto) {
  return `sha256:${await sha256Base64Url(canonicalizeJson(operationHashInput(operation)), cryptoImpl)}`;
}

export async function createMobileWorkroomOperation(input, {
  cryptoImpl = globalThis.crypto,
  now = new Date(),
  operationId = null,
} = {}) {
  const kind = String(input?.kind ?? "");
  const author = normalizeMobileWorkroomActor(input?.actor, input?.storeId ?? input?.actor?.storeId);
  const id = operationId ?? createOperationId(cryptoImpl);
  const baseRevision = input?.baseRevision ?? 0;
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "기준 버전을 확인해 주세요.");
  }
  const operation = {
    contractVersion: MOBILE_WORKROOM_CONTRACT_VERSION,
    realmId: text(input?.realmId, "연결 영역", 180),
    operationId: id,
    deviceId: text(input?.deviceId, "기기 식별자", 180),
    storeName: MOBILE_WORKROOM_STORES[kind],
    entityId: optionalText(input?.entityId, "업무 식별자", 220) ?? `${kind}:${id}`,
    operation: text(input?.operation ?? "submit", "업무 작업", 40),
    baseRevision,
    clientRevision: input?.clientRevision ?? baseRevision + 1,
    author,
    authoredAt: isoTime(now, "작성 시각"),
    payload: { kind, values: normalizeMobileWorkroomValues(kind, input?.values) },
    payloadHash: "",
  };
  operation.payloadHash = await computeMobileWorkroomOperationHash(operation, cryptoImpl);
  return assertValidMobileWorkroomOperation(operation, { cryptoImpl });
}

export async function assertValidMobileWorkroomOperation(operation, { cryptoImpl = globalThis.crypto } = {}) {
  const source = plainObject(operation, "모바일 업무 봉투", OPERATION_FIELDS);
  if (source.contractVersion !== MOBILE_WORKROOM_CONTRACT_VERSION || !UUID_PATTERN.test(String(source.operationId ?? ""))) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "모바일 업무 봉투 버전 또는 작업 식별자가 올바르지 않습니다.");
  }
  const kind = source.payload?.kind;
  if (source.storeName !== MOBILE_WORKROOM_STORES[kind]) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "업무 종류와 저장소가 일치하지 않습니다.");
  }
  text(source.realmId, "연결 영역", 180);
  text(source.deviceId, "기기 식별자", 180);
  text(source.entityId, "업무 식별자", 220);
  text(source.operation, "업무 작업", 40);
  if (!Number.isSafeInteger(source.baseRevision) || source.baseRevision < 0
    || !Number.isSafeInteger(source.clientRevision) || source.clientRevision !== source.baseRevision + 1) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "업무 버전이 연속되지 않습니다.");
  }
  const author = normalizeMobileWorkroomActor({
    authenticated: true,
    id: source.author?.staffId,
    role: source.author?.role,
    storeId: source.author?.storeId,
    authGrantId: source.author?.authorizationId,
    authMode: source.author?.authMode,
  }, source.author?.storeId);
  const payload = {
    kind,
    values: normalizeMobileWorkroomValues(kind, source.payload?.values),
  };
  isoTime(source.authoredAt, "작성 시각");
  if (!HASH_PATTERN.test(String(source.payloadHash ?? ""))) {
    fail(MOBILE_WORKROOM_ERROR_CODES.INVALID_INPUT, "업무 payloadHash 형식이 올바르지 않습니다.");
  }
  const value = structuredClone({ ...source, author, payload });
  const expected = await computeMobileWorkroomOperationHash(value, cryptoImpl);
  if (expected !== source.payloadHash) {
    fail(MOBILE_WORKROOM_ERROR_CODES.OPERATION_IMMUTABLE_MISMATCH, "모바일 업무 봉투가 작성 후 변경되었습니다.");
  }
  return value;
}

export function projectMobileWorkroomItem(operation, { state = "pending_pc_confirmation", now = operation.authoredAt } = {}) {
  return {
    entityId: operation.entityId,
    kind: operation.payload.kind,
    storeId: operation.author.storeId,
    actorId: operation.author.staffId,
    state,
    localRevision: operation.clientRevision,
    baseRevision: operation.baseRevision,
    operationId: operation.operationId,
    payload: structuredClone(operation.payload.values),
    confirmation: null,
    updatedAt: isoTime(now, "업무 갱신 시각"),
  };
}
