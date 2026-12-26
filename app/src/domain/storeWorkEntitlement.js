import { canonicalizeJson } from "./deviceSync.js";
import { directoryId } from "./headquartersDirectory.js";
import { storePlanIncludesFeature } from "./storePlans.js";
import { isMasterStoreActor } from "./masterStoreAccess.js";
import { STORE_RELEASE_POLICY, STORE_ROLE_FEATURE_POLICY } from './storeReleasePolicy.js';

export const STORE_WORK_ENTITLEMENT_SCHEMA = "BC-STORE-WORK-ENTITLEMENT-1";
export const STORE_WORK_ENTITLEMENT_PROOF_SCHEMA = "BC-STORE-WORK-ENTITLEMENT-PROOF-1";
export const STORE_WORK_ENTITLEMENT_PATH = "/store-work-entitlement/v1/exchange";
export const STORE_DEVICE_LEASE_RENEW_PATH = "/store-device-lease/v1/renew";
export const STORE_DEVICE_LEASE_RELEASE_PATH = "/store-device-lease/v1/release";
export const STORE_WORK_ENTITLEMENT_SIGNING_DOMAIN = "BC-STORE-WORK-ENTITLEMENT-SIGNATURE-1";
export const STORE_WORK_OPERATIONS = Object.freeze([
  "customer-basic-create", "intake-create", "chart-create", "care-record-create",
  "appointment-create", "benefit-account-register", "benefit-adjustment-post", "bundle-purchase-register", "program-bundle-save", "staff-payment-record", "staff-pay-statement-file", "staff-settlement-confirm",
]);

const OPERATIONS = new Set(STORE_WORK_OPERATIONS);
const ROLE_ALLOWED = Object.freeze({
  "customer-basic-create": ["director", "therapist"],
  "intake-create": ["director", "therapist"],
  "chart-create": ["director", "therapist"],
  "care-record-create": ["director", "therapist"],
  "appointment-create": ["director", "therapist"],
  "benefit-account-register": ["director", "therapist"],
  "benefit-adjustment-post": ["director", "therapist"],
  "bundle-purchase-register": ["director", "therapist"],
  "program-bundle-save": ["director"],
  "staff-payment-record": ["director"],
  "staff-pay-statement-file": ["director"],
  "staff-settlement-confirm": ["director"],
});
const FREE_ALLOWED = new Set(["customer-basic-create", "intake-create", "chart-create", "care-record-create"]);
// A freshly returned signed proof can lead the PC clock slightly. This grace
// applies only to issuance; the original expiration and every scope stay exact.
const WORK_PROOF_ISSUANCE_CLOCK_SKEW_MS = 5000;

export const STORE_WORK_ENTITLEMENT_ERROR_MESSAGES = Object.freeze({
  HQ_STORE_WORK_ENTITLEMENT_REQUIRED: "매장 이용권 확인이 필요합니다.",
  HQ_STORE_BUSINESS_VERIFICATION_REQUIRED: "사업자등록증을 제출하고 본사 확인을 마친 뒤 사용할 수 있습니다. 고객 기본정보·문진·차팅·관리기록은 계속 사용할 수 있습니다.",
  HQ_STORE_WORK_ENTITLEMENT_DENIED: "현재 매장 이용권으로는 이 새 업무를 저장할 수 없습니다.",
  HQ_STORE_WORK_ENTITLEMENT_FORBIDDEN: "현재 직원 권한으로 매장 이용권을 확인할 수 없습니다. 다시 로그인하거나 매장관리자에게 문의해주세요.",
  HQ_SOURCE_AUTHORITY_CHANGED: "매장 연결 기준이 바뀌어 이용권을 다시 확인해야 합니다.",
  HQ_STORE_WORK_ENTITLEMENT_REVOKED: "본사에서 이 매장의 업무 이용권이 회수되었습니다.",
  HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED: "현재 매장과 이용권의 매장 정보가 맞지 않습니다.",
  HQ_STORE_WORK_ENTITLEMENT_SIGNATURE_INVALID: "매장 이용권 서명을 신뢰할 수 없습니다. 본사 연결을 다시 확인해주세요.",
  HQ_STORE_WORK_ENTITLEMENT_STALE: "더 최신 매장 이용권 상태가 있어 이전 상태로 저장할 수 없습니다.",
  HQ_STORE_WORK_ENTITLEMENT_TRUST_REQUIRED: "매장 이용권을 신뢰할 수 있는 연결로 확인해야 합니다.",
  HQ_STORE_WORK_ENTITLEMENT_PROOF_EXPIRED: "매장 이용권 확인 시간이 지나 다시 확인해야 합니다.",
  HQ_STORE_WORK_ENTITLEMENT_CLOCK_UNCERTAIN: "PC와 서버의 시각 차이가 커 이용 상태를 확인할 수 없습니다. PC의 날짜·시간 동기화를 확인해주세요. 입력 내용은 유지됩니다.",
  HQ_STORE_WORK_ENTITLEMENT_ISSUER_REQUIRED: "본사 이용권 발급 준비가 완료되지 않았습니다.",
  HQ_STORE_WORK_ENTITLEMENT_ISSUER_INVALID: "본사 이용권 발급 정보를 신뢰할 수 없습니다.",
  HQ_STORE_WORK_ENTITLEMENT_INVALID: "매장 이용권 요청 형식이 올바르지 않습니다.",
  HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE: "매장 이용권 응답을 확인할 수 없습니다.",
  HQ_STORE_DEVICE_LIMIT_EXCEEDED: "현재 설정된 동시사용 자리 수를 초과했습니다. 다른 기기에서 로그아웃하거나 잠시 뒤 다시 시도해주세요.",
  HQ_STORE_DEVICE_LIMIT_REQUIRED: "현재 기기의 동시사용 자리를 확인해야 새 업무를 저장할 수 있습니다.",
});

export const STORE_WORK_ENTITLEMENT_FREE_MOBILE_MESSAGE = "무료 이용 중 휴대폰 새 고객·차팅은 라이트부터 가능합니다. 기존 기록 조회·반출과 이미 작성된 미전송 기록은 유지됩니다.";

export const storeWorkEntitlementError = (code, message = null) => {
  throw Object.assign(new Error(message ?? STORE_WORK_ENTITLEMENT_ERROR_MESSAGES[code] ?? "매장 이용권을 확인할 수 없습니다."), { code });
};
const fail = storeWorkEntitlementError;
const exact = (v, fields) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...fields].sort().join();
const stamp = v => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const positive = v => Number.isSafeInteger(v) && v > 0;
const uuid = v => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(v);
const opaque = v => typeof v === "string" && v.length > 0 && v.length <= 256 && !/[\u0000-\u001f\u007f]/.test(v);
const arrayExactOps = v => Array.isArray(v) && v.length <= STORE_WORK_OPERATIONS.length && new Set(v).size === v.length && v.every(op => OPERATIONS.has(op));

export function validateStoreWorkEntitlementRequest(v) {
  const hasFreeLight = Object.hasOwn(v ?? {}, "supportsFreeLight");
  const hasMaster = Object.hasOwn(v ?? {}, "supportsMasterOverride");
  const hasRoleAccess = Object.hasOwn(v ?? {}, 'supportsRoleFeatureAccess');
  if (!exact(v, ["action", "requestId", ...(hasFreeLight ? ["supportsFreeLight"] : []), ...(hasMaster ? ["supportsMasterOverride"] : []), ...(hasRoleAccess ? ['supportsRoleFeatureAccess'] : [])])
    || v.action !== "issue" || !uuid(v.requestId) || hasFreeLight && v.supportsFreeLight !== true
    || hasMaster && v.supportsMasterOverride !== true || hasRoleAccess && v.supportsRoleFeatureAccess !== true) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID");
  return v;
}

function validateDecision(v) {
  const hasPaid = Object.hasOwn(v ?? {}, "paid"), paid = hasPaid ? v.paid : null;
  const hasVerification = Object.hasOwn(v ?? {}, "businessVerification");
  const sponsored = v?.mode === "sponsored";
  const fields = ["allowed", "reason", "mode", "planId", "trialPhase", "grantId", "grantRevision", "trialEndsAt", "operationRevision", "allowedOperations"];
  if (!exact(v, [...fields, ...(hasPaid ? ["paid"] : []), ...(hasVerification ? ["businessVerification"] : []), ...(sponsored ? ["sponsor"] : [])])
    || typeof v.allowed !== "boolean"
    || !["development", "internal_operation", "free", "trial", "paid", "sponsored", "confirmation_pending", "unavailable"].includes(v.mode)
    || !["allowed", "entitlement_unavailable", "revoked", "feature_denied", "confirmation_pending"].includes(v.reason)
    || (v.planId !== null && !["free", "trial", "light", "middle1", "middle2", "middle3", "hard"].includes(v.planId))
    || (v.trialPhase !== null && !["active", "ended", "not_started", "internal_operation", "clock_uncertain"].includes(v.trialPhase))
    || (v.grantId !== null && !uuid(v.grantId))
    || (v.grantRevision !== null && !positive(v.grantRevision))
    || (v.trialEndsAt !== null && !stamp(v.trialEndsAt))
    || (paid !== null && (!exact(paid, ["state", "startsAt", "endsAt", "graceUntil"]) || !["paid", "grace"].includes(paid.state)
      || !stamp(paid.startsAt) || !stamp(paid.endsAt) || paid.graceUntil !== null && !stamp(paid.graceUntil)))
    || (v.operationRevision !== null && !positive(v.operationRevision))
    || !arrayExactOps(v.allowedOperations)) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  if (v.allowed !== (v.reason === "allowed")) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  if (v.allowed && v.allowedOperations.length === 0) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  for (const op of v.allowedOperations) if (!storeWorkDecisionAllowedForMode(op, v.mode, v.planId)) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  if (sponsored) {
    const s = v.sponsor;
    if (!v.allowed || v.planId !== "light" || v.paid !== null || v.trialEndsAt !== null
      || !exact(s, ["revision", "startsAt", "endsAt"]) || !positive(s.revision) || !stamp(s.startsAt)
      || (s.endsAt !== null && (!stamp(s.endsAt) || Date.parse(s.endsAt) <= Date.parse(s.startsAt)
        || Date.parse(s.endsAt) - Date.parse(s.startsAt) > 366 * 86_400_000))
      || v.allowedOperations.length !== allowedStoreWorkOperationsForMode(v.mode, v.planId).length)
      fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  }
  if (hasVerification) {
    const b = v.businessVerification;
    if (!exact(b, ["policyId", "state", "revision", "restricted"]) || b.policyId !== "business-registration-v1"
      || !["unsubmitted", "submitted", "needs-changes", "approved"].includes(b.state) || !positive(b.revision)
      || b.restricted !== (b.state !== "approved") || b.restricted && (v.mode !== "free" || v.planId !== "free")) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  }
  return v;
}

function validateDevicePolicyBasis(v) {
  const hasPeriodId = Object.hasOwn(v ?? {}, "periodId"), periodId = hasPeriodId ? v.periodId : null;
  if (!exact(v, hasPeriodId ? ["state", "periodKind", "periodId", "settingsRevision", "capturedAt", "limit"] : ["state", "periodKind", "settingsRevision", "capturedAt", "limit"])
    || !["not_applicable", "not_configured", "not_recorded", "configured"].includes(v.state)
    || (v.periodKind !== null && !["free", "trial", "paid"].includes(v.periodKind))
    || (periodId !== null && !opaque(periodId))
    || (v.settingsRevision !== null && !positive(v.settingsRevision))
    || (v.capturedAt !== null && !stamp(v.capturedAt))) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  if (v.limit !== null && (!exact(v.limit, ["planId", "pc", "smart"])
    || !["free", "trial30", "light", "middle1", "middle2", "middle3", "hard"].includes(v.limit.planId)
    || ![v.limit.pc, v.limit.smart].every(value => value === null || Number.isSafeInteger(value) && value >= 0))) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  if (v.state === "not_applicable") {
    if (v.periodKind !== null || periodId !== null || v.settingsRevision !== null || v.capturedAt !== null || v.limit !== null) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  } else if (v.state === "configured") {
    if (v.periodKind === null || v.settingsRevision === null || v.capturedAt === null || v.limit === null) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  } else if (v.limit !== null) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  return v;
}

export function validateStoreWorkEntitlementProof(v) {
  if (!exact(v, ["payload", "signature", "certificatePem"]) || typeof v.certificatePem !== "string" || v.certificatePem.length > 16384
    || typeof v.signature !== "string" || !/^[A-Za-z0-9+/]{80,1400}={0,2}$/.test(v.signature)) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  const p = v.payload;
  const payloadFields = ["schema", "audienceId", "organizationId", "storeId", "destinationId", "source", "linkRevision", "sequence", "issuedBy", "request", "decision", "issuedAt", "expiresAt"];
  const hasDevicePolicy = Object.hasOwn(p ?? {}, "devicePolicy");
  const hasMasterOverride = Object.hasOwn(p ?? {}, "masterOverride");
  const masterAuthor = Object.hasOwn(p?.issuedBy ?? {}, "masterSessionId");
  if (!exact(p, [...payloadFields, ...(hasDevicePolicy ? ["devicePolicy"] : []), ...(hasMasterOverride ? ["masterOverride"] : [])])
    || p.schema !== STORE_WORK_ENTITLEMENT_PROOF_SCHEMA || !directoryId(p.audienceId) || !directoryId(p.organizationId) || !directoryId(p.storeId)
    || !/^[a-f0-9]{64}$/.test(p.destinationId) || !positive(p.linkRevision) || !positive(p.sequence)
    || !stamp(p.issuedAt) || !stamp(p.expiresAt) || Date.parse(p.expiresAt) <= Date.parse(p.issuedAt)
    || Date.parse(p.expiresAt) - Date.parse(p.issuedAt) > 15 * 60_000
    || !exact(p.source, ["realmId", "authorityInstanceId", "localStoreId", "deviceId", "grantEpoch", "keyFingerprint"])
    || ![p.source.realmId, p.source.authorityInstanceId, p.source.localStoreId, p.source.deviceId].every(opaque)
    || !positive(p.source.grantEpoch) || !/^sha256:[A-Za-z0-9_-]{43}$/.test(p.source.keyFingerprint)
    || !exact(p.issuedBy, ["staffId", "accountId", "role", "authorizationVersion", ...(masterAuthor ? ["masterSessionId"] : [])])
    || !opaque(p.issuedBy.staffId) || !directoryId(p.issuedBy.accountId)
    || (masterAuthor ? p.issuedBy.role !== "hq" || p.issuedBy.staffId !== p.issuedBy.accountId || typeof p.issuedBy.masterSessionId !== "string" || !/^[a-f0-9]{64}$/.test(p.issuedBy.masterSessionId) : !["director", "therapist"].includes(p.issuedBy.role))
    || !positive(p.issuedBy.authorizationVersion)) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  validateStoreWorkEntitlementRequest(p.request);
  validateDecision(p.decision);
  if (p.decision.mode === "sponsored") {
    const s = p.decision.sponsor;
    if (masterAuthor || hasMasterOverride || !hasDevicePolicy || p.request.supportsFreeLight !== true
      || Date.parse(p.issuedAt) < Date.parse(s.startsAt)
      || (s.endsAt !== null && Date.parse(p.expiresAt) > Date.parse(s.endsAt))) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  }
  if (hasDevicePolicy) validateDevicePolicyBasis(p.devicePolicy);
  if (hasMasterOverride) {
    const m = p.masterOverride;
    if (!exact(m, ["schema", "masterSessionId", "accountId", "authorizationVersion", "pcId", "pcAuthorizationVersion", "pinVersion", "designationRevision", "expiresAt"])
      || m.schema !== "BC-HQ-MASTER-ENTITLEMENT-1" || p.request.supportsMasterOverride !== true || !masterAuthor
      || m.masterSessionId !== p.issuedBy.masterSessionId || m.accountId !== p.issuedBy.accountId
      || m.authorizationVersion !== p.issuedBy.authorizationVersion || !directoryId(m.pcId)
      || ![m.pcAuthorizationVersion, m.pinVersion, m.designationRevision].every(positive)
      || !stamp(m.expiresAt) || Date.parse(m.expiresAt) <= Date.parse(p.issuedAt)
      || Date.parse(m.expiresAt) > Date.parse(p.expiresAt)) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  }
  return v;
}

// This checks a native current-session projection; callers must still verify the
// grant and the proof signature at their existing trusted boundary.
export function storeMasterOverrideMatches(proof, actor, { at = Date.now() } = {}) {
  if (!isMasterStoreActor(actor)) return false;
  let p; try { p = validateStoreWorkEntitlementProof(proof).payload; } catch { return false; }
  const m = p.masterOverride, a = actor.masterStoreContext;
  return !!m && Number.isSafeInteger(at) && at >= Date.parse(p.issuedAt)
    && at < Date.parse(m.expiresAt) && at < Date.parse(a.expiresAt)
    && p.organizationId === a.organizationId && p.storeId === a.centralStoreId
    && p.source.realmId === a.realmId && p.source.localStoreId === a.localStoreId && p.source.deviceId === a.deviceId
    && m.accountId === actor.id && m.accountId === a.accountId && m.masterSessionId === a.centralSessionId
    && m.authorizationVersion === a.authorizationVersion && m.pcId === a.pcId
    && m.pcAuthorizationVersion === a.pcAuthorizationVersion && m.pinVersion === a.pinVersion
    && m.designationRevision === a.designationRevision;
}

export function validateStoreWorkEntitlementView(v) {
  const localOperation = v?.freshness === "local_operation" && v?.evidenceState === "local_operation" && v?.proof === null;
  const hasPolicy = Object.hasOwn(v ?? {}, 'featurePolicy');
  if (!exact(v, ["freshness", "evidenceState", "proof", ...(hasPolicy ? ['featurePolicy'] : [])])
    || hasPolicy && (!localOperation || v.featurePolicy !== STORE_ROLE_FEATURE_POLICY)
    || !(localOperation || ["current", "last_confirmed", "unavailable"].includes(v.freshness))
    || !(localOperation || ["current", "recheck_due", "clock_uncertain", "unavailable"].includes(v.evidenceState))
    || (!localOperation && (v.freshness === "unavailable") !== (v.proof === null))
    || (!localOperation && (v.evidenceState === "unavailable") !== (v.proof === null))) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
  if (v.proof !== null) validateStoreWorkEntitlementProof(v.proof);
  return v;
}

export function storeWorkEntitlementEvidenceState(proof, at) {
  validateStoreWorkEntitlementProof(proof);
  const time = Number(at);
  if (!Number.isSafeInteger(time) || time < Date.parse(proof.payload.issuedAt) - WORK_PROOF_ISSUANCE_CLOCK_SKEW_MS) return "clock_uncertain";
  return time >= Date.parse(proof.payload.expiresAt) ? "recheck_due" : "current";
}

export function retainStoreWorkEntitlementProof(previous, next) {
  validateStoreWorkEntitlementProof(next);
  if (previous) {
    validateStoreWorkEntitlementProof(previous);
    const a = previous.payload, b = next.payload;
    if (a.organizationId !== b.organizationId || a.storeId !== b.storeId || a.destinationId !== b.destinationId
      || b.sequence < a.sequence || Date.parse(b.issuedAt) < Date.parse(a.issuedAt)
      || b.sequence === a.sequence && canonicalizeJson(previous) !== canonicalizeJson(next)) fail("HQ_STORE_WORK_ENTITLEMENT_STALE");
    if (a.decision.businessVerification && (!b.decision.businessVerification
      || b.decision.businessVerification.policyId !== a.decision.businessVerification.policyId
      || b.decision.businessVerification.revision < a.decision.businessVerification.revision)) fail("HQ_STORE_WORK_ENTITLEMENT_STALE");
    if (a.decision.sponsor && b.decision.sponsor && b.decision.sponsor.revision < a.decision.sponsor.revision)
      fail("HQ_STORE_WORK_ENTITLEMENT_STALE");
    if (a.devicePolicy && a.devicePolicy.state !== "not_applicable") {
      if (!b.devicePolicy) fail("HQ_STORE_WORK_ENTITLEMENT_STALE");
      const samePeriod = a.devicePolicy.periodKind === b.devicePolicy.periodKind
        && (a.devicePolicy.periodKind === "paid" ? (a.devicePolicy.periodId ?? null) === (b.devicePolicy.periodId ?? null)
          : a.devicePolicy.capturedAt === b.devicePolicy.capturedAt);
      if (samePeriod && a.devicePolicy.state === "configured" && b.devicePolicy.state !== "configured") fail("HQ_STORE_WORK_ENTITLEMENT_STALE");
    }
  }
  return next;
}

export function validateStoreDeviceLeaseRenewRequest(v) {
  if (!exact(v, ["contractVersion", "realmId", "storeId", "deviceId", "requestActorId", "requestAuthGrantId", "syntheticDataOnly", "realCustomerDataAllowed", "proof", "freshness"])
    || v.contractVersion !== 1 || !v.syntheticDataOnly || v.realCustomerDataAllowed !== false
    || ![v.realmId, v.storeId, v.deviceId, v.requestActorId, v.requestAuthGrantId].every(opaque)
    || !["current", "last_confirmed"].includes(v.freshness)) fail("HQ_STORE_DEVICE_LIMIT_REQUIRED");
  validateStoreWorkEntitlementProof(v.proof);
  return v;
}

export function validateStoreDeviceLeaseReleaseRequest(v) {
  if (!exact(v, ["contractVersion", "realmId", "storeId", "deviceId", "requestActorId", "requestAuthGrantId", "syntheticDataOnly", "realCustomerDataAllowed", "reason"])
    || v.contractVersion !== 1 || !v.syntheticDataOnly || v.realCustomerDataAllowed !== false
    || ![v.realmId, v.storeId, v.deviceId, v.requestActorId, v.requestAuthGrantId].every(opaque)
    || !["explicit_logout", "idle_lock", "session_expired", "release"].includes(v.reason)) fail("HQ_STORE_DEVICE_LIMIT_REQUIRED");
  return v;
}

export function storeWorkOperationRoleAllowed(operation, role) {
  return ROLE_ALLOWED[operation]?.includes(role) === true;
}

export function allowedStoreWorkOperationsForMode(mode, planId = null) {
  if (["development", "internal_operation", "trial"].includes(mode)) return [...STORE_WORK_OPERATIONS];
  if (mode === "free") return STORE_WORK_OPERATIONS.filter(op => planId === "light"
    ? storePlanIncludesFeature("light", op) === true : FREE_ALLOWED.has(op));
  if (mode === "paid" || mode === "sponsored" && planId === "light") return STORE_WORK_OPERATIONS.filter(op => storePlanIncludesFeature(planId, op) === true);
  return [];
}

export function storeWorkDecisionAllowedForMode(operation, mode, planId = null) {
  return allowedStoreWorkOperationsForMode(mode, planId).includes(operation);
}

export function assertStoreWorkEntitlementForOperation(proof, { organizationId = null, storeId = null, localStoreId = null, realmId = null, role, actor = null, operation, deviceKind = null, origin = null, at = Date.now() } = {}) {
  const p = validateStoreWorkEntitlementProof(proof).payload;
  if (p.decision.mode === "sponsored" && (!Number.isSafeInteger(at) || at < Date.parse(p.issuedAt) || at >= Date.parse(p.expiresAt)))
    fail("HQ_STORE_WORK_ENTITLEMENT_PROOF_EXPIRED");
  const master = storeMasterOverrideMatches(proof, actor);
  if ((p.masterOverride || actor?.masterStoreContext) && !master) fail("HQ_STORE_WORK_ENTITLEMENT_DENIED");
  const mobile = [deviceKind, origin].some(value => /android|mobile|phone/i.test(String(value ?? "")));
  if (STORE_RELEASE_POLICY.featureTiersEnabled && !master && p.decision.mode === "free" && p.decision.planId !== "light" && mobile && FREE_ALLOWED.has(operation)) fail("HQ_STORE_WORK_ENTITLEMENT_DENIED", STORE_WORK_ENTITLEMENT_FREE_MOBILE_MESSAGE);
  if ((organizationId !== null && p.organizationId !== organizationId) || (storeId !== null && p.storeId !== storeId)
    || (localStoreId !== null && p.source.localStoreId !== localStoreId) || (realmId !== null && p.source.realmId !== realmId)
    || !master && (!p.decision.allowed || STORE_RELEASE_POLICY.featureTiersEnabled && !p.decision.allowedOperations.includes(operation)) || !storeWorkOperationRoleAllowed(operation, role)) fail("HQ_STORE_WORK_ENTITLEMENT_DENIED");
  return proof;
}

// Additional registration policy only. An older/unmarked proof keeps every
// existing plan/role rule; this must never invent a product limit for it.
export function assertStoreBusinessVerificationForWrite(proof, { organizationId = null, storeId = null, localStoreId = null, realmId = null } = {}) {
  const p = validateStoreWorkEntitlementProof(proof).payload;
  if (organizationId !== null && p.organizationId !== organizationId || storeId !== null && p.storeId !== storeId
    || localStoreId !== null && p.source.localStoreId !== localStoreId || realmId !== null && p.source.realmId !== realmId)
    fail("HQ_STORE_WORK_ENTITLEMENT_SCOPE_CHANGED");
  if (p.decision.businessVerification?.restricted === true)
    fail("HQ_STORE_BUSINESS_VERIFICATION_REQUIRED", "사업자등록증을 제출하고 본사 확인을 마친 뒤 사용할 수 있습니다. 고객 기본정보·문진·차팅·관리기록은 계속 사용할 수 있습니다.");
  return proof;
}
