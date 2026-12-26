import {
  PAIRED_LOCAL_AUTHORIZATION_SOURCE_ALIASES,
  isPairedLocalActor,
  isPairedLocalAuthorizationSource,
} from "./offlineAuthorization.js";
import { MASTER_PIN_AUTHORIZATION_SOURCE, isMasterStoreActor, isMasterHeadquartersActor, masterActorMetadata } from "./masterStoreAccess.js";

export const DATA_ERROR_CODES = Object.freeze({
  INSUFFICIENT_BENEFIT: "INSUFFICIENT_BENEFIT",
  NEGATIVE_APPROVAL_REQUIRED: "NEGATIVE_APPROVAL_REQUIRED",
  MIXED_DEDUCTION_DISABLED: "MIXED_DEDUCTION_DISABLED",
  BENEFIT_EXPIRED: "BENEFIT_EXPIRED",
  LIMIT_EXCEEDED: "LIMIT_EXCEEDED",
  STALE_REVISION: "STALE_REVISION",
  FORBIDDEN: "FORBIDDEN",
  CUSTOMER_OWNERSHIP_MISMATCH: "CUSTOMER_OWNERSHIP_MISMATCH",
  NOT_FOUND: "NOT_FOUND",
  INVALID_INPUT: "INVALID_INPUT",
  ACTIVE_EPISODE_EXISTS: "ACTIVE_EPISODE_EXISTS",
  INVALID_EPISODE_TRANSITION: "INVALID_EPISODE_TRANSITION",
  PROGRAM_NOT_INCLUDED: "PROGRAM_NOT_INCLUDED",
  BENEFIT_INACTIVE: "BENEFIT_INACTIVE",
  ALREADY_REVERSED: "ALREADY_REVERSED",
  IDEMPOTENCY_CONFLICT: "IDEMPOTENCY_CONFLICT",
});

const DEFAULT_STORE_ID = "STORE-DEFAULT";

export class ClinicDataError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ClinicDataError";
    this.code = code;
    this.details = details;
  }
}

export const PROTOTYPE_AUTH_BOUNDARY = Object.freeze({
  authenticated: false,
  enforcement: "unverified-role-claim",
  warning: "현재 역할 값은 prototype 선택기에서 전달되는 주장일 뿐 실제 직원 인증이 아닙니다.",
});

export const STAFF_ROLES = Object.freeze(["therapist", "director", "hq"]);
export const MANAGER_ROLES = Object.freeze(["director", "hq"]);
export const VERIFIED_STAFF_AUTHORIZATION_SOURCES = Object.freeze([
  "prototype-pin",
  "paired-native-pin",
  MASTER_PIN_AUTHORIZATION_SOURCE,
  ...PAIRED_LOCAL_AUTHORIZATION_SOURCE_ALIASES,
  "cloud-device-pin",
]);
export const CARE_EPISODE_STATUSES = Object.freeze(["active", "complete"]);
export const CARE_EPISODE_EVENT_TYPES = Object.freeze(["start", "complete", "reopen"]);
export const CARE_EPISODE_RECOMMENDATIONS = Object.freeze(["resume", "new", "review"]);
export const RETURN_PRECAUTION_STATES = Object.freeze(["none", "present", "review"]);
export const BENEFIT_TYPES = Object.freeze(["balance", "pass", "membership", "mileage"]);
export const BENEFIT_ACTIONS = Object.freeze([
  "register",
  "grant",
  "adjust",
  "consume",
  "cancel",
  "restore",
  "correct",
]);
export const SHARED_NOTE_CATEGORIES = Object.freeze([
  "precaution",
  "care-response",
  "rapport-preference",
  "program-context",
]);
export const SHARED_NOTE_ACTIONS = Object.freeze([
  "create",
  "edit",
  "pin",
  "unpin",
  "archive",
  "restore",
]);

export const DEFAULT_RETURN_CYCLE_SETTINGS = Object.freeze({
  longAbsenceDays: 90,
});

export const DEFAULT_BENEFIT_SETTINGS = Object.freeze({
  mixedDeductionEnabled: true,
});

function isoNow(now = new Date()) {
  return typeof now === "string" ? now : now.toISOString();
}

function normalizeRequiredId(value, label) {
  const normalized = String(value ?? "").trim();
  if (!normalized) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, `${label}이(가) 필요합니다.`, { field: label });
  }
  return normalized;
}

function normalizeOptionalId(value) {
  const normalized = String(value ?? "").trim();
  return normalized || null;
}

function normalizeStringList(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => String(item ?? "").trim()).filter(Boolean))];
}

function normalizeNonNegativeNumber(value, field, { integer = false, nullable = false } = {}) {
  if (nullable && (value === null || value === undefined || value === "")) return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || (integer && !Number.isInteger(number))) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, `${field} 값이 올바르지 않습니다.`, {
      field,
      value,
    });
  }
  return number;
}

function withMutableMeta(record, existing, { now = new Date(), deviceId } = {}) {
  const iso = isoNow(now);
  return {
    ...record,
    storeId: existing?.storeId ?? record.storeId ?? DEFAULT_STORE_ID,
    createdAt: existing?.createdAt ?? iso,
    updatedAt: iso,
    revision: (Number(existing?.revision) || 0) + 1,
    deletedAt: null,
    deviceId: deviceId ?? existing?.deviceId ?? null,
  };
}

function withImmutableMeta(record, { now = new Date(), deviceId } = {}) {
  const iso = isoNow(now);
  return {
    ...record,
    storeId: record.storeId ?? DEFAULT_STORE_ID,
    occurredAt: record.occurredAt ?? iso,
    createdAt: iso,
    updatedAt: iso,
    revision: 1,
    deletedAt: null,
    deviceId: deviceId ?? null,
    immutable: true,
  };
}

export function normalizeActor(actor, { managerOnly = false } = {}) {
  const actorId = normalizeRequiredId(actor?.id, "actor.id");
  const role = String(actor?.role ?? "").trim();
  if (!STAFF_ROLES.includes(role) || (managerOnly && !MANAGER_ROLES.includes(role))) {
    throw new ClinicDataError(
      DATA_ERROR_CODES.FORBIDDEN,
      managerOnly ? "이 작업은 원장·실장 권한이 필요합니다." : "허용되지 않은 직원 역할입니다.",
      { role, allowedRoles: managerOnly ? MANAGER_ROLES : STAFF_ROLES },
    );
  }
  const authorizationSource = String(actor?.authorizationSource ?? "");
  const pinAuthenticated = (
    actor?.authenticated === true
    && VERIFIED_STAFF_AUTHORIZATION_SOURCES.includes(authorizationSource)
    && (!isPairedLocalAuthorizationSource(authorizationSource) || isPairedLocalActor(actor))
    && (authorizationSource !== MASTER_PIN_AUTHORIZATION_SOURCE || isMasterStoreActor(actor) || isMasterHeadquartersActor(actor))
  );
  return {
    id: actorId,
    role,
    storeId: String(actor?.storeId ?? DEFAULT_STORE_ID).trim() || DEFAULT_STORE_ID,
    authenticated: pinAuthenticated,
    authorizationSource: pinAuthenticated ? authorizationSource : PROTOTYPE_AUTH_BOUNDARY.enforcement,
    // Benefit storage normalizes once, then the ledger/delta factories normalize
    // again. Keep the verified local author ID so that pass two is not a logout.
    ...(pinAuthenticated && isPairedLocalAuthorizationSource(authorizationSource) ? { authGrantId: actor.authGrantId } : {}),
    ...(pinAuthenticated ? masterActorMetadata(actor) : {}),
  };
}

export function makeIntentId(value) {
  return normalizeRequiredId(value, "intentId");
}

export function makeCareEpisodeId(intentId) {
  return `EPISODE-${makeIntentId(intentId)}`;
}

export function makeCareEpisodeEventId(intentId, type, episodeId) {
  return `EPISODE-EVENT-${makeIntentId(intentId)}-${normalizeRequiredId(type, "eventType")}-${normalizeRequiredId(episodeId, "episodeId")}`;
}

export function makeReturnCheckInId(visitId) {
  return `RETURN-${normalizeRequiredId(visitId, "visitId")}`;
}

export function makeBenefitAccountId(intentId) {
  return `BENEFIT-${makeIntentId(intentId)}`;
}

export function makeBenefitLedgerEntryId(intentId, accountId, suffix = "entry") {
  return `BENEFIT-ENTRY-${makeIntentId(intentId)}-${normalizeRequiredId(accountId, "accountId")}-${suffix}`;
}

export function makeSharedNoteId(intentId) {
  return `NOTE-${makeIntentId(intentId)}`;
}

export function makeSharedNoteEventId(intentId) {
  return `NOTE-EVENT-${makeIntentId(intentId)}`;
}

function normalizeDateKey(value) {
  if (!value) return null;
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return null;
  return `${yearText}-${monthText}-${dayText}`;
}

export function calendarDayDifference(fromDate, toDate) {
  const from = normalizeDateKey(fromDate);
  const to = normalizeDateKey(toDate);
  if (!from || !to) return null;
  const [fromYear, fromMonth, fromDay] = from.split("-").map(Number);
  const [toYear, toMonth, toDay] = to.split("-").map(Number);
  return Math.floor((Date.UTC(toYear, toMonth - 1, toDay) - Date.UTC(fromYear, fromMonth - 1, fromDay)) / 86400000);
}

function sameStringSet(left, right) {
  const a = normalizeStringList(left).sort();
  const b = normalizeStringList(right).sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function recommendCareEpisode({
  checkInDate,
  lastVisitDate,
  thresholdDays = DEFAULT_RETURN_CYCLE_SETTINGS.longAbsenceDays,
  episodeStatus,
  previousGoals = [],
  previousBodyAreas = [],
  currentGoals = [],
  currentBodyAreas = [],
  hasPreviousEpisode = true,
} = {}) {
  if (!Number.isInteger(Number(thresholdDays)) || Number(thresholdDays) <= 0) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "장기 미방문 기준은 양의 정수여야 합니다.", {
      field: "longAbsenceDays",
      value: thresholdDays,
    });
  }
  const threshold = Number(thresholdDays);
  const elapsedDays = calendarDayDifference(lastVisitDate, checkInDate);
  const reasons = [];

  if (!hasPreviousEpisode) {
    reasons.push({ code: "NO_PREVIOUS_EPISODE", message: "기존 관리주기가 없어 새 주기를 시작합니다." });
    return { recommendation: "new", reasons, thresholdDays: threshold, elapsedDays };
  }
  if (episodeStatus === "complete") {
    reasons.push({ code: "EPISODE_COMPLETED", message: "직전 관리주기가 완료되었습니다." });
    return { recommendation: "new", reasons, thresholdDays: threshold, elapsedDays };
  }
  if (episodeStatus !== "active") {
    reasons.push({ code: "MISSING_EPISODE_STATUS", message: "직전 관리주기 상태를 확인할 수 없습니다." });
    return { recommendation: "review", reasons, thresholdDays: threshold, elapsedDays };
  }

  const hasGoalContext = normalizeStringList(previousGoals).length > 0 && normalizeStringList(currentGoals).length > 0;
  const hasAreaContext = normalizeStringList(previousBodyAreas).length > 0 && normalizeStringList(currentBodyAreas).length > 0;
  if (hasGoalContext && !sameStringSet(previousGoals, currentGoals)) {
    reasons.push({ code: "GOAL_CHANGED", message: "오늘의 핵심 목표가 직전 주기와 다릅니다." });
  }
  if (hasAreaContext && !sameStringSet(previousBodyAreas, currentBodyAreas)) {
    reasons.push({ code: "BODY_AREA_CHANGED", message: "오늘의 핵심 부위가 직전 주기와 다릅니다." });
  }
  if (reasons.length > 0) return { recommendation: "new", reasons, thresholdDays: threshold, elapsedDays };

  if (elapsedDays !== null && elapsedDays < 0) {
    reasons.push({ code: "CONFLICTING_VISIT_DATE", message: "마지막 방문일이 현재 체크인 날짜보다 늦습니다." });
    return { recommendation: "review", reasons, thresholdDays: threshold, elapsedDays };
  }
  if (elapsedDays !== null && elapsedDays >= threshold) {
    reasons.push({ code: "LONG_ABSENCE", message: `${elapsedDays}일 경과하여 ${threshold}일 기준에 도달했습니다.` });
    return { recommendation: "new", reasons, thresholdDays: threshold, elapsedDays };
  }
  if (elapsedDays === null || (!hasGoalContext && !hasAreaContext)) {
    if (elapsedDays === null) reasons.push({ code: "MISSING_LAST_VISIT_DATE", message: "마지막 방문일을 확인할 수 없습니다." });
    if (!hasGoalContext && !hasAreaContext) reasons.push({ code: "MISSING_GOAL_CONTEXT", message: "직전·현재 목표 또는 부위 정보가 부족합니다." });
    return { recommendation: "review", reasons, thresholdDays: threshold, elapsedDays };
  }

  reasons.push({ code: "SAME_ACTIVE_CONTEXT", message: "같은 관리 맥락이며 장기 미방문 기준에 도달하지 않았습니다." });
  return { recommendation: "resume", reasons, thresholdDays: threshold, elapsedDays };
}

export function makeCareEpisode({
  customerId,
  goals = [],
  bodyAreas = [],
  intentId,
  actor,
  visitId = null,
} = {}, options = {}) {
  const normalizedActor = normalizeActor(actor);
  const iso = isoNow(options.now);
  return withMutableMeta({
    id: makeCareEpisodeId(intentId),
    storeId: normalizedActor.storeId,
    customerId: normalizeRequiredId(customerId, "customerId"),
    activeCustomerId: normalizeRequiredId(customerId, "customerId"),
    status: "active",
    goals: normalizeStringList(goals),
    bodyAreas: normalizeStringList(bodyAreas),
    startedAt: iso,
    completedAt: null,
    reopenedAt: null,
    initialVisitId: normalizeOptionalId(visitId),
    initialAssessmentRecommended: true,
    lastIntentId: makeIntentId(intentId),
    lastActorId: normalizedActor.id,
    lastActorRole: normalizedActor.role,
    actorAuthenticated: normalizedActor.authenticated,
  }, null, options);
}

export function transitionCareEpisode(episode, type, {
  intentId,
  actor,
  visitId = null,
  reasonCode = null,
  reasonNote = "",
} = {}, options = {}) {
  if (!CARE_EPISODE_EVENT_TYPES.includes(type) || type === "start") {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_EPISODE_TRANSITION, "지원하지 않는 관리주기 상태 전이입니다.", { type });
  }
  if (type === "complete" && episode.status !== "active") {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_EPISODE_TRANSITION, "진행 중 관리주기만 완료할 수 있습니다.");
  }
  if (type === "reopen" && episode.status !== "complete") {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_EPISODE_TRANSITION, "완료된 관리주기만 재개할 수 있습니다.");
  }
  const normalizedActor = normalizeActor(actor);
  const iso = isoNow(options.now);
  const next = {
    ...episode,
    status: type === "complete" ? "complete" : "active",
    completedAt: type === "complete" ? iso : episode.completedAt,
    reopenedAt: type === "reopen" ? iso : episode.reopenedAt,
    lastIntentId: makeIntentId(intentId),
    lastActorId: normalizedActor.id,
    lastActorRole: normalizedActor.role,
    actorAuthenticated: normalizedActor.authenticated,
  };
  if (type === "complete") delete next.activeCustomerId;
  if (type === "reopen") next.activeCustomerId = episode.customerId;

  const updatedEpisode = withMutableMeta(next, episode, options);
  const event = makeCareEpisodeEvent({
    episode: updatedEpisode,
    type,
    intentId,
    actor: normalizedActor,
    visitId,
    reasonCode,
    reasonNote,
  }, options);
  return { episode: updatedEpisode, event };
}

export function makeCareEpisodeEvent({
  episode,
  type,
  intentId,
  actor,
  visitId = null,
  reasonCode = null,
  reasonNote = "",
} = {}, options = {}) {
  if (!CARE_EPISODE_EVENT_TYPES.includes(type)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "지원하지 않는 관리주기 이벤트입니다.", { type });
  }
  const normalizedActor = normalizeActor(actor);
  return withImmutableMeta({
    id: makeCareEpisodeEventId(intentId, type, episode.id),
    storeId: episode.storeId ?? normalizedActor.storeId,
    intentId: makeIntentId(intentId),
    customerId: episode.customerId,
    episodeId: episode.id,
    visitId: normalizeOptionalId(visitId),
    type,
    actorId: normalizedActor.id,
    actorRole: normalizedActor.role,
    actorAuthenticated: normalizedActor.authenticated,
    authorizationSource: normalizedActor.authorizationSource,
    reasonCode: normalizeOptionalId(reasonCode),
    reasonNote: String(reasonNote ?? "").trim(),
  }, options);
}

export function makeReturnCheckIn({
  customerId,
  visitId,
  episodeId,
  priorityCare = {},
  precautions = {},
  recommendation,
  selectedAction,
  overrideReasonCode = null,
  overrideReasonNote = "",
  intentId,
  actor,
} = {}, { existingRecord = null, ...options } = {}) {
  const bodyAreaIds = normalizeStringList(priorityCare.bodyAreaIds);
  const goalIds = normalizeStringList(priorityCare.goalIds);
  const otherNote = String(priorityCare.otherNote ?? "").trim();
  if (bodyAreaIds.length === 0 && goalIds.length === 0) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "오늘 우선관리 부위 또는 목표를 하나 이상 선택해야 합니다.", {
      field: "priorityCare",
    });
  }
  if ((bodyAreaIds.includes("other") || goalIds.includes("other")) && !otherNote) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "기타 우선관리 내용을 입력해야 합니다.", {
      field: "priorityCare.otherNote",
    });
  }
  const precautionState = String(precautions.state ?? "").trim();
  const precautionTags = normalizeStringList(precautions.tags);
  if (!RETURN_PRECAUTION_STATES.includes(precautionState)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "새로운 주의사항 상태를 선택해야 합니다.", {
      field: "precautions.state",
    });
  }
  if (precautionState === "none" && precautionTags.length > 0) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "주의사항 없음과 주의 태그를 함께 저장할 수 없습니다.", {
      field: "precautions.tags",
    });
  }
  if (!CARE_EPISODE_RECOMMENDATIONS.includes(recommendation?.recommendation)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "관리주기 추천 결과가 필요합니다.", { field: "recommendation" });
  }
  if (!["resume", "new"].includes(selectedAction)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "관리주기 재개 또는 새 주기 시작을 선택해야 합니다.", {
      field: "selectedAction",
    });
  }
  const normalizedOverrideCode = normalizeOptionalId(overrideReasonCode);
  if (recommendation.recommendation !== "review" && recommendation.recommendation !== selectedAction && !normalizedOverrideCode) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "추천과 다른 선택에는 사유가 필요합니다.", {
      field: "overrideReasonCode",
    });
  }
  if (normalizedOverrideCode === "other" && !String(overrideReasonNote ?? "").trim()) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "기타 선택 사유의 메모가 필요합니다.", {
      field: "overrideReasonNote",
    });
  }
  const normalizedActor = normalizeActor(actor);
  return withMutableMeta({
    id: makeReturnCheckInId(visitId),
    storeId: normalizedActor.storeId,
    customerId: normalizeRequiredId(customerId, "customerId"),
    visitId: normalizeRequiredId(visitId, "visitId"),
    episodeId: normalizeRequiredId(episodeId, "episodeId"),
    priorityCare: { bodyAreaIds, goalIds, otherNote },
    precautions: {
      state: precautionState,
      tags: precautionTags,
      note: String(precautions.note ?? "").trim(),
    },
    recommendation: {
      recommendation: recommendation.recommendation,
      reasons: Array.isArray(recommendation.reasons) ? recommendation.reasons.map((reason) => ({ ...reason })) : [],
      thresholdDays: recommendation.thresholdDays,
      elapsedDays: recommendation.elapsedDays,
    },
    selectedAction,
    overrideReasonCode: normalizedOverrideCode,
    overrideReasonNote: String(overrideReasonNote ?? "").trim(),
    intentId: makeIntentId(intentId),
    actorId: normalizedActor.id,
    actorRole: normalizedActor.role,
    actorAuthenticated: normalizedActor.authenticated,
    authorizationSource: normalizedActor.authorizationSource,
  }, existingRecord, options);
}

const BENEFIT_UNITS = Object.freeze({
  balance: "amount",
  pass: "session",
  membership: "session",
  mileage: "point",
});

export function makeBenefitAccount({
  customerId,
  type,
  name,
  initialValue = 0,
  programIds = [],
  validFrom = null,
  validUntil = null,
  monthlyLimit = null,
  periodLimit = null,
  extraCareRule = null,
  intentId,
  actor,
} = {}, options = {}) {
  if (!BENEFIT_TYPES.includes(type)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "지원하지 않는 내부 혜택 유형입니다.", { type });
  }
  const normalizedActor = normalizeActor(actor);
  const value = normalizeNonNegativeNumber(initialValue, "initialValue");
  const normalizedMonthlyLimit = normalizeNonNegativeNumber(monthlyLimit, "monthlyLimit", { integer: true, nullable: true });
  const normalizedPeriodLimit = normalizeNonNegativeNumber(periodLimit, "periodLimit", { integer: true, nullable: true });
  const normalizedValidFrom = normalizeDateKey(validFrom);
  const normalizedValidUntil = normalizeDateKey(validUntil);
  if ((validFrom && !normalizedValidFrom) || (validUntil && !normalizedValidUntil)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "혜택 유효기간 날짜가 올바르지 않습니다.", {
      validFrom,
      validUntil,
    });
  }
  if (normalizedValidFrom && normalizedValidUntil && normalizedValidFrom > normalizedValidUntil) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "혜택 시작일은 종료일보다 늦을 수 없습니다.", {
      validFrom: normalizedValidFrom,
      validUntil: normalizedValidUntil,
    });
  }
  return withMutableMeta({
    id: makeBenefitAccountId(intentId),
    storeId: normalizedActor.storeId,
    customerId: normalizeRequiredId(customerId, "customerId"),
    type,
    unit: BENEFIT_UNITS[type],
    name: String(name ?? "").trim() || type,
    status: "active",
    currentValue: value,
    initialValue: value,
    programIds: normalizeStringList(programIds),
    validFrom: normalizedValidFrom,
    validUntil: normalizedValidUntil,
    monthlyLimit: normalizedMonthlyLimit,
    periodLimit: normalizedPeriodLimit,
    extraCareRule: extraCareRule ? { ...extraCareRule } : null,
    lastIntentId: makeIntentId(intentId),
    lastActorId: normalizedActor.id,
    lastActorRole: normalizedActor.role,
    actorAuthenticated: normalizedActor.authenticated,
  }, null, options);
}

export function applyBenefitDelta(account, delta, {
  intentId,
  actor,
  expectedRevision,
} = {}, options = {}) {
  if (account.bundlePurchaseId && (!normalizeActor(actor).authenticated || !actor?.storeId || account.storeId !== actor.storeId)) {
    throw new ClinicDataError(DATA_ERROR_CODES.FORBIDDEN, "결합상품 혜택은 구매한 매장의 로그인 직원만 처리할 수 있습니다.");
  }
  if (expectedRevision !== undefined && Number(expectedRevision) !== Number(account.revision)) {
    throw new ClinicDataError(DATA_ERROR_CODES.STALE_REVISION, "혜택 잔여량이 다른 기기에서 변경되었습니다.", {
      accountId: account.id,
      expectedRevision,
      actualRevision: account.revision,
      currentValue: account.currentValue,
    });
  }
  const normalizedDelta = Number(delta);
  if (!Number.isFinite(normalizedDelta) || normalizedDelta === 0) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "혜택 변동량은 0이 아닌 숫자여야 합니다.", { delta });
  }
  const normalizedActor = normalizeActor(actor);
  const before = Number(account.currentValue) || 0;
  const after = before + normalizedDelta;
  return {
    account: withMutableMeta({
      ...account,
      currentValue: after,
      lastIntentId: makeIntentId(intentId),
      lastActorId: normalizedActor.id,
      lastActorRole: normalizedActor.role,
      actorAuthenticated: normalizedActor.authenticated,
    }, account, options),
    before,
    after,
  };
}

export function validateBenefitConsumption(account, {
  quantity,
  occurredAt,
  programId = null,
  monthlyUsed = 0,
  periodUsed = 0,
  usageWarning = false,
} = {}) {
  const normalizedQuantity = normalizeNonNegativeNumber(quantity, "quantity");
  if (normalizedQuantity <= 0) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "차감량은 0보다 커야 합니다.", { quantity });
  }
  if (account.status !== "active") {
    throw new ClinicDataError(DATA_ERROR_CODES.BENEFIT_INACTIVE, "사용 중인 혜택이 아닙니다.", { accountId: account.id });
  }
  const date = normalizeDateKey(occurredAt);
  if (!date || (account.validFrom && date < account.validFrom) || (account.validUntil && date > account.validUntil)) {
    throw new ClinicDataError(DATA_ERROR_CODES.BENEFIT_EXPIRED, "혜택 사용 가능 기간이 아닙니다.", {
      accountId: account.id,
      occurredAt: date,
      validFrom: account.validFrom,
      validUntil: account.validUntil,
    });
  }
  const normalizedProgramId = normalizeOptionalId(programId);
  if (["pass", "membership"].includes(account.type) && account.programIds.length > 0 && !account.programIds.includes(normalizedProgramId)) {
    throw new ClinicDataError(DATA_ERROR_CODES.PROGRAM_NOT_INCLUDED, "이 프로그램에 사용할 수 없는 혜택입니다.", {
      accountId: account.id,
      programId: normalizedProgramId,
    });
  }
  if (!usageWarning && account.type === "membership" && account.monthlyLimit !== null && Number(monthlyUsed) + normalizedQuantity > account.monthlyLimit) {
    throw new ClinicDataError(DATA_ERROR_CODES.LIMIT_EXCEEDED, "월 이용 한도를 초과합니다.", {
      accountId: account.id,
      limitType: "monthly",
      limit: account.monthlyLimit,
      used: monthlyUsed,
      requested: normalizedQuantity,
    });
  }
  if (!usageWarning && account.type === "membership" && account.periodLimit !== null && Number(periodUsed) + normalizedQuantity > account.periodLimit) {
    throw new ClinicDataError(DATA_ERROR_CODES.LIMIT_EXCEEDED, "기간 이용 한도를 초과합니다.", {
      accountId: account.id,
      limitType: "period",
      limit: account.periodLimit,
      used: periodUsed,
      requested: normalizedQuantity,
    });
  }
  return normalizedQuantity;
}

export function validateNegativeApproval(afterValue, { allowNegative = false, approval = null } = {}) {
  if (afterValue >= 0) return null;
  if (!allowNegative) {
    throw new ClinicDataError(DATA_ERROR_CODES.INSUFFICIENT_BENEFIT, "혜택 잔여량이 부족합니다.", { afterValue });
  }
  if (!approval) {
    throw new ClinicDataError(DATA_ERROR_CODES.NEGATIVE_APPROVAL_REQUIRED, "음수 예외에는 원장·실장 승인이 필요합니다.", {
      afterValue,
    });
  }
  const approver = normalizeActor(approval.approver, { managerOnly: true });
  const reason = String(approval.reason ?? "").trim();
  if (!reason) {
    throw new ClinicDataError(DATA_ERROR_CODES.NEGATIVE_APPROVAL_REQUIRED, "음수 승인 사유가 필요합니다.", {
      afterValue,
    });
  }
  return {
    approverId: approver.id,
    approverRole: approver.role,
    approverAuthenticated: approver.authenticated,
    authorizationSource: approver.authorizationSource,
    reason,
  };
}

export function makeBenefitLedgerEntry({
  id,
  intentId,
  groupId,
  customerId,
  account,
  action,
  delta,
  usageDelta = 0,
  balanceBefore,
  balanceAfter,
  actor,
  reasonCode = null,
  reasonNote = "",
  visitId = null,
  programId = null,
  programNameSnapshot = null,
  categorySnapshot,
  originalEntryId = null,
  approval = null,
  requestFingerprint = null,
  occurredAt = null,
  ledgerChargeId,
} = {}, options = {}) {
  if (!BENEFIT_ACTIONS.includes(action)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "지원하지 않는 혜택 원장 동작입니다.", { action });
  }
  const normalizedActor = normalizeActor(actor);
  return withImmutableMeta({
    id: normalizeRequiredId(id, "ledgerEntryId"),
    intentId: makeIntentId(intentId),
    groupId: normalizeRequiredId(groupId, "groupId"),
    customerId: normalizeRequiredId(customerId, "customerId"),
    accountId: account.id,
    storeId: account.storeId ?? DEFAULT_STORE_ID,
    ...(account.bundlePurchaseId ? { storeId: account.storeId, bundlePurchaseId: account.bundlePurchaseId } : {}),
    benefitType: account.type,
    unit: account.unit,
    action,
    delta: Number(delta),
    usageDelta: Number(usageDelta) || 0,
    balanceBefore: Number(balanceBefore),
    balanceAfter: Number(balanceAfter),
    actorId: normalizedActor.id,
    actorRole: normalizedActor.role,
    actorAuthenticated: normalizedActor.authenticated,
    authorizationSource: normalizedActor.authorizationSource,
    reasonCode: normalizeOptionalId(reasonCode),
    reasonNote: String(reasonNote ?? "").trim(),
    visitId: normalizeOptionalId(visitId),
    programId: normalizeOptionalId(programId),
    programNameSnapshot: String(programNameSnapshot ?? "").trim() || null,
    ...(categorySnapshot !== undefined ? { categorySnapshot: String(categorySnapshot ?? "").trim() || "미분류" } : {}),
    originalEntryId: normalizeOptionalId(originalEntryId),
    approval: approval ? { ...approval } : null,
    requestFingerprint,
    occurredAt: occurredAt ? isoNow(occurredAt) : undefined,
    ...(ledgerChargeId === undefined ? {} : { ledgerChargeId }),
  }, options);
}

export function makeSharedNote({
  customerId,
  category,
  text,
  pinned = false,
  sourceVisitId = null,
  intentId,
  actor,
} = {}, options = {}) {
  if (!SHARED_NOTE_CATEGORIES.includes(category)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "공유메모 분류가 올바르지 않습니다.", { category });
  }
  const normalizedText = String(text ?? "").trim();
  if (!normalizedText) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "공유메모 본문이 필요합니다.", { field: "text" });
  }
  const normalizedActor = normalizeActor(actor);
  return withMutableMeta({
    id: makeSharedNoteId(intentId),
    customerId: normalizeRequiredId(customerId, "customerId"),
    category,
    text: normalizedText,
    pinned: pinned === true,
    status: "active",
    sourceVisitId: normalizeOptionalId(sourceVisitId),
    version: 1,
    lastIntentId: makeIntentId(intentId),
    authorId: normalizedActor.id,
    lastActorId: normalizedActor.id,
    lastActorRole: normalizedActor.role,
    actorAuthenticated: normalizedActor.authenticated,
  }, null, options);
}

export function changeSharedNote(note, action, {
  category = note.category,
  text = note.text,
  pinned = note.pinned,
  sourceVisitId = note.sourceVisitId,
  intentId,
  actor,
} = {}, options = {}) {
  if (!SHARED_NOTE_ACTIONS.includes(action) || action === "create") {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "지원하지 않는 공유메모 동작입니다.", { action });
  }
  if (action === "archive" && note.status !== "active") {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "활성 공유메모만 보관할 수 있습니다.", { action, status: note.status });
  }
  if (action === "restore" && note.status !== "archived") {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "보관된 공유메모만 복원할 수 있습니다.", { action, status: note.status });
  }
  if (!SHARED_NOTE_CATEGORIES.includes(category)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "공유메모 분류가 올바르지 않습니다.", { category });
  }
  const normalizedText = String(text ?? "").trim();
  if (!normalizedText) throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "공유메모 본문이 필요합니다.");
  const normalizedActor = normalizeActor(actor);
  const next = {
    ...note,
    category,
    text: normalizedText,
    pinned: action === "pin" ? true : action === "unpin" ? false : pinned === true,
    status: action === "archive" ? "archived" : action === "restore" ? "active" : note.status,
    sourceVisitId: normalizeOptionalId(sourceVisitId),
    version: (Number(note.version) || 0) + 1,
    lastIntentId: makeIntentId(intentId),
    lastActorId: normalizedActor.id,
    lastActorRole: normalizedActor.role,
    actorAuthenticated: normalizedActor.authenticated,
  };
  return withMutableMeta(next, note, options);
}

export function makeSharedNoteEvent(note, action, { intentId, actor } = {}, options = {}) {
  if (!SHARED_NOTE_ACTIONS.includes(action)) {
    throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "지원하지 않는 공유메모 이벤트입니다.", { action });
  }
  const normalizedActor = normalizeActor(actor);
  return withImmutableMeta({
    id: makeSharedNoteEventId(intentId),
    intentId: makeIntentId(intentId),
    customerId: note.customerId,
    noteId: note.id,
    action,
    version: note.version,
    categorySnapshot: note.category,
    textSnapshot: note.text,
    pinnedSnapshot: note.pinned,
    statusSnapshot: note.status,
    sourceVisitId: note.sourceVisitId,
    actorId: normalizedActor.id,
    actorRole: normalizedActor.role,
    actorAuthenticated: normalizedActor.authenticated,
    authorizationSource: normalizedActor.authorizationSource,
  }, options);
}

export function buildReturnCycleIndexes({
  careEpisodes = [],
  careEpisodeEvents = [],
  returnCheckIns = [],
  benefitAccounts = [],
  benefitLedgerEntries = [],
  sharedNotes = [],
  sharedNoteEvents = [],
} = {}) {
  const careEpisodeById = new Map();
  const episodesByCustomerId = new Map();
  const activeEpisodeByCustomerId = new Map();
  const episodeEventsByEpisodeId = new Map();
  const returnCheckInByVisitId = new Map();
  const benefitAccountsByCustomerId = new Map();
  const benefitLedgerByAccountId = new Map();
  const sharedNotesByCustomerId = new Map();
  const sharedNoteEventsByNoteId = new Map();

  careEpisodes.forEach((episode) => {
    if (episode.deletedAt) return;
    careEpisodeById.set(episode.id, episode);
    const episodes = episodesByCustomerId.get(episode.customerId) ?? [];
    episodes.push(episode);
    episodesByCustomerId.set(episode.customerId, episodes);
    if (episode.status === "active") activeEpisodeByCustomerId.set(episode.customerId, episode);
  });
  careEpisodeEvents.forEach((event) => {
    if (event.deletedAt) return;
    const events = episodeEventsByEpisodeId.get(event.episodeId) ?? [];
    events.push(event);
    episodeEventsByEpisodeId.set(event.episodeId, events);
  });
  returnCheckIns.forEach((checkIn) => {
    if (!checkIn.deletedAt && checkIn.visitId) returnCheckInByVisitId.set(checkIn.visitId, checkIn);
  });
  benefitAccounts.forEach((account) => {
    if (account.deletedAt) return;
    const accounts = benefitAccountsByCustomerId.get(account.customerId) ?? [];
    accounts.push(account);
    benefitAccountsByCustomerId.set(account.customerId, accounts);
  });
  benefitLedgerEntries.forEach((entry) => {
    if (entry.deletedAt) return;
    const entries = benefitLedgerByAccountId.get(entry.accountId) ?? [];
    entries.push(entry);
    benefitLedgerByAccountId.set(entry.accountId, entries);
  });
  sharedNotes.forEach((note) => {
    if (note.deletedAt) return;
    const notes = sharedNotesByCustomerId.get(note.customerId) ?? [];
    notes.push(note);
    sharedNotesByCustomerId.set(note.customerId, notes);
  });
  sharedNoteEvents.forEach((event) => {
    if (event.deletedAt) return;
    const events = sharedNoteEventsByNoteId.get(event.noteId) ?? [];
    events.push(event);
    sharedNoteEventsByNoteId.set(event.noteId, events);
  });

  return {
    careEpisodeById,
    episodesByCustomerId,
    activeEpisodeByCustomerId,
    episodeEventsByEpisodeId,
    returnCheckInByVisitId,
    benefitAccountsByCustomerId,
    benefitLedgerByAccountId,
    sharedNotesByCustomerId,
    sharedNoteEventsByNoteId,
  };
}

export function buildPreviousProgramCandidates(visits = [], careRecords = [], customerId, currentVisitId = null) {
  const normalizedCustomerId = normalizeRequiredId(customerId, "customerId");
  const recordsByVisitId = new Map(
    careRecords
      .filter((record) => record.customerId === normalizedCustomerId && !record.deletedAt)
      .map((record) => [record.visitId, record]),
  );
  const previousVisit = visits
    .filter((visit) => visit.customerId === normalizedCustomerId && visit.id !== currentVisitId && !visit.deletedAt)
    .sort((a, b) => {
      const dateOrder = String(b.date ?? "").localeCompare(String(a.date ?? ""));
      if (dateOrder !== 0) return dateOrder;
      return String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? ""));
    })
    .find((visit) => (recordsByVisitId.get(visit.id)?.performedCareItems ?? []).length > 0);
  if (!previousVisit) return [];
  return recordsByVisitId.get(previousVisit.id).performedCareItems.map((item, index) => ({
    candidateId: `PREVIOUS-${previousVisit.id}-${item.programId}-${index}`,
    sourceVisitId: previousVisit.id,
    programId: item.programId,
    nameSnapshot: item.nameSnapshot,
    categorySnapshot: item.categorySnapshot ?? "",
    durationSnapshot: item.durationSnapshot,
    listPriceSnapshot: item.listPriceSnapshot ?? null,
    selected: false,
  }));
}

export function buildCustomerBenefitStatement(customerId, accounts = [], entries = [], programs = []) {
  const normalizedCustomerId = normalizeRequiredId(customerId, "customerId");
  const programNameById = new Map(programs
    .filter((program) => !program.deletedAt)
    .map((program) => [String(program.id), program.name]));
  const reversedEntryIds = new Set(entries
    .filter((entry) => (
      entry.customerId === normalizedCustomerId
      && entry.originalEntryId
      && ["cancel", "restore"].includes(entry.action)
      && !entry.deletedAt
    ))
    .map((entry) => entry.originalEntryId));
  return {
    customerId: normalizedCustomerId,
    notice: "매장 내부 이용기록이며 결제 영수증이 아닙니다.",
    benefits: accounts
      .filter((account) => account.customerId === normalizedCustomerId && !account.deletedAt)
      .map((account) => ({
        id: account.id,
        type: account.type,
        name: account.name,
        unit: account.unit,
        currentValue: account.currentValue,
        validFrom: account.validFrom,
        validUntil: account.validUntil,
      })),
    deductions: entries
      .filter((entry) => (
        entry.customerId === normalizedCustomerId
        && entry.delta < 0
        && ["consume", "correct"].includes(entry.action)
        && !reversedEntryIds.has(entry.id)
        && !entry.deletedAt
      ))
      .map((entry) => ({
        id: entry.id,
        date: String(entry.occurredAt ?? entry.createdAt ?? "").slice(0, 10),
        accountId: entry.accountId,
        benefitType: entry.benefitType,
        unit: entry.unit,
        quantity: Math.abs(entry.delta),
        programId: entry.programId,
        programName: entry.programNameSnapshot
          ?? programNameById.get(String(entry.programId))
          ?? entry.programId,
      })),
  };
}
