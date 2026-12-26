import { STORE_RELEASE_POLICY } from './storeReleasePolicy.js';

// Shared policy vocabulary, NOT authentication. Callers must supply live,
// server-verified role/scope/safety, never renderer-supplied authority claims.
// Internal operation is an operator-selected exemption, not a paid product,
// staff role or external-service grant. There are no editable paid/trial grants.
export const STORE_ENTITLEMENT_SCHEMA = "BC-STORE-ENTITLEMENT-1";
export const STORE_POLICY_ENTITLEMENT_SCHEMA = "BC-STORE-ENTITLEMENT-2";
export const FEATURE_ELIGIBILITY_SCHEMA = "BC-FEATURE-ELIGIBILITY-1";

const id = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/.test(value);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const managerRoles = Object.freeze(["hq", "director"]);
const featureRoles = Object.freeze({
  "cash-receipts": managerRoles,
  "central-status": managerRoles,
  "release-registration": Object.freeze(["hq"]),
  "support": managerRoles,
  "daily-close": managerRoles,
  "shared-catalog": managerRoles,
  "performance-report": managerRoles,
  "store-proposals": managerRoles,
  "market-research": managerRoles,
  "operating-documents": managerRoles,
});
const fields = "mode,organizationId,planId,revision,schema,storeId";

export function developmentStoreEntitlement(organizationId, storeId) {
  if (!id(organizationId) || !id(storeId)) throw new TypeError("HQ_FEATURE_CONFIGURATION_INVALID");
  return { schema: STORE_ENTITLEMENT_SCHEMA, organizationId, storeId, revision: 1, mode: "development", planId: null };
}

export function validDevelopmentEntitlement(value, organizationId, storeId, { allowLegacy = false } = {}) {
  return record(value) && id(organizationId) && id(storeId) && Object.keys(value).sort().join() === fields
    && value.schema === STORE_ENTITLEMENT_SCHEMA && value.organizationId === organizationId && value.storeId === storeId
    && Number.isSafeInteger(value.revision) && value.revision >= (allowLegacy ? 0 : 1)
    && value.mode === "development" && value.planId === null;
}

// A projected policy revision is positive even when its unchanged underlying
// development metadata is a legacy revision zero. It is not stored over that
// metadata, and a v2 grant found there is never accepted as its own policy basis.
export function validPolicyStoreEntitlement(value, organizationId, storeId) {
  return record(value) && id(organizationId) && id(storeId)
    && Object.keys(value).sort().join() === "basisRevision,mode,organizationId,planId,revision,schema,storeId"
    && value.schema === STORE_POLICY_ENTITLEMENT_SCHEMA && value.organizationId === organizationId && value.storeId === storeId
    && Number.isSafeInteger(value.revision) && value.revision > 0 && Number.isSafeInteger(value.basisRevision) && value.basisRevision >= 0
    && ["development", "internal_operation"].includes(value.mode) && value.planId === null;
}

// Only truly absent legacy metadata gets a read-only revision-zero projection.
// Explicit null, malformed/future paid data or another store's metadata are not
// silently converted to unrestricted development use. No migration/write here.
export function projectStoreEntitlement(store, policy = null) {
  if (!record(store) || !id(store.organizationId) || !id(store.id)) return null;
  const base = !Object.hasOwn(store, "entitlement") ? { ...developmentStoreEntitlement(store.organizationId, store.id), revision: 0 }
    : validDevelopmentEntitlement(store.entitlement, store.organizationId, store.id) ? { ...store.entitlement } : null;
  if (!base || policy === null) return base;
  if (!record(policy) || Object.keys(policy).sort().join() !== "internalOperation,organizationId,revision,storeId"
    || policy.organizationId !== store.organizationId || policy.storeId !== store.id || typeof policy.internalOperation !== "boolean"
    || !Number.isSafeInteger(policy.revision) || policy.revision < 1) return null;
  return { ...base, schema: STORE_POLICY_ENTITLEMENT_SCHEMA, revision: policy.revision, basisRevision: base.revision,
    mode: policy.internalOperation ? "internal_operation" : "development" };
}

export function evaluateStoreFeatureEligibility({ feature, role, inStoreScope, safetyAllowed, entitlement, organizationId, storeId } = {}) {
  const denied = reason => ({ schema: FEATURE_ELIGIBILITY_SCHEMA, allowed: false, reason, entitlementRevision: null });
  if (!Object.hasOwn(featureRoles, feature)) return denied("unknown_feature");
  if (!featureRoles[feature].includes(role)) return denied("role_denied");
  if (inStoreScope !== true) return denied("store_denied");
  if (safetyAllowed !== true) return denied("safety_denied");
  const policy = validPolicyStoreEntitlement(entitlement, organizationId, storeId);
  if (!policy && !validDevelopmentEntitlement(entitlement, organizationId, storeId, { allowLegacy: true })) return denied("entitlement_unavailable");
  // Development includes implemented features but can never override the
  // preceding independent gates or a narrower operation-level approval check.
  return { schema: FEATURE_ELIGIBILITY_SCHEMA, allowed: true, reason: entitlement.mode,
    entitlementRevision: policy ? `${entitlement.schema}:${entitlement.revision}:${entitlement.basisRevision}:${entitlement.mode}` : entitlement.revision };
}

export function storeEntitlementPresentation(entitlement, organizationId, storeId) {
  const policy = validPolicyStoreEntitlement(entitlement, organizationId, storeId);
  if (!policy && !validDevelopmentEntitlement(entitlement, organizationId, storeId, { allowLegacy: true })) return {
    state: "unavailable", title: "매장 이용 상태 확인 필요",
    detail: "이용 상태를 확인할 수 없습니다. 이를 미납이나 체험 종료로 처리하지 않습니다.",
  };
  if (!STORE_RELEASE_POLICY.featureTiersEnabled) return { state: 'role_access', title: '구독 등급 미적용',
    detail: '매장관리자는 자기 매장의 모든 기능을 사용합니다. 기존 이용·결제 이력과 직원별 권한은 유지합니다.' };
  if (entitlement.mode === "internal_operation") return { state: "internal_operation", title: "내부 운영 매장",
    detail: "구독료 청구와 체험 만료 제한에서 제외됩니다. 직원의 역할·매장 권한과 자료 보호는 그대로 적용됩니다." };
  return { state: "development", title: "개발용 · 구독 제한 미적용",
    detail: (policy ? entitlement.basisRevision : entitlement.revision) === 0 ? "기존 매장입니다. 유료 상품이나 체험기간을 자동으로 시작하지 않습니다."
      : "매장 이용 기준만 준비된 상태입니다. 유료 상품 가입이나 체험 시작은 아닙니다." };
}
