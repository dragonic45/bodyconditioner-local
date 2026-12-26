import { storePlanFeatureAccess } from "./storePlans.js";
import { validateStoreWorkEntitlementProof, validateStoreWorkEntitlementView, storeMasterOverrideMatches } from "./storeWorkEntitlement.js";

export const STORE_HARD_FEATURES = Object.freeze([
  "goals",
  "regional-price-comparison",
  "regional-demand-comparison",
  "public-market-operating-advice",
]);

const FULL_ACCESS_MODES = new Set(["development", "internal_operation", "trial"]);
const PAID_MODE = "paid";
const FEATURE_NAMES = Object.freeze({
  goals: "목표 관리",
  "regional-price-comparison": "지역 가격 비교",
  "regional-demand-comparison": "지역 수요 비교",
  "public-market-operating-advice": "공개 시장자료 기반 운영 제안",
});
const RESEARCH_KIND_FEATURES = Object.freeze({
  local: ["regional-price-comparison"],
  trend: ["regional-demand-comparison"],
  shopping: ["regional-demand-comparison"],
});

export class StoreBusinessHardEntitlementError extends Error {
  constructor(code, message = code, details = {}) {
    super(message);
    this.name = "StoreBusinessHardEntitlementError";
    this.code = code;
    this.details = details;
  }
}

function fail(code, message = code, details = {}) {
  throw new StoreBusinessHardEntitlementError(code, message, details);
}

function featuresList(features) {
  const list = [...new Set((Array.isArray(features) ? features : [features]).filter(Boolean))];
  if (!list.length || list.some(featureId => !STORE_HARD_FEATURES.includes(featureId))) {
    fail("HQ_STORE_HARD_INVALID_REQUEST", "하드 기능 확인 범위를 확인해주세요.", { features: list });
  }
  return list;
}

function proofScopeMatches(payload, scope, actor) {
  const expected = scope ?? {};
  const localStoreId = expected.localStoreId ?? actor?.storeId ?? null;
  if (expected.organizationId !== undefined && expected.organizationId !== null && payload.organizationId !== expected.organizationId) return false;
  if (expected.storeId !== undefined && expected.storeId !== null && payload.storeId !== expected.storeId) return false;
  if (expected.localStoreId !== undefined && expected.localStoreId !== null && payload.source.localStoreId !== expected.localStoreId) return false;
  if (expected.realmId !== undefined && expected.realmId !== null && payload.source.realmId !== expected.realmId) return false;
  if (localStoreId && payload.source.localStoreId !== localStoreId && payload.storeId !== localStoreId) return false;
  return true;
}

function featureAllowed(decision, featureId) {
  if (FULL_ACCESS_MODES.has(decision.mode)) return true;
  if (decision.mode === PAID_MODE || decision.mode === 'free') return storePlanFeatureAccess(decision.planId, featureId) === true;
  return false;
}

function normalizeActor(actor) {
  if (!actor || actor.authenticated !== true || !["director", "hq"].includes(actor.role)) {
    fail("HQ_STORE_HARD_FORBIDDEN", "매장 운영 권한으로 확인해주세요.");
  }
  return actor;
}

export function resolveStoreBusinessHardEntitlement({
  actor,
  entitlementView = null,
  proof = null,
  localOperation = false,
  scope = {},
  features = STORE_HARD_FEATURES,
} = {}) {
  const normalizedActor = normalizeActor(actor);
  const requested = featuresList(features);
  const view = entitlementView ? validateStoreWorkEntitlementView(entitlementView) : null;
  const effectiveLocalOperation = localOperation === true || view?.freshness === "local_operation";
  if (effectiveLocalOperation) {
    return Object.freeze({
      ok: true,
      source: "local_operation",
      mode: "local_operation",
      planId: null,
      freshness: "local_operation",
      evidenceState: "local_operation",
      requestedFeatures: Object.freeze(requested),
      features: Object.freeze(Object.fromEntries(STORE_HARD_FEATURES.map(featureId => [featureId, true]))),
      actor: normalizedActor,
    });
  }
  const candidate = proof ?? view?.proof ?? null;
  if (!candidate) fail("HQ_STORE_HARD_ENTITLEMENT_REQUIRED", "현재 매장 이용권을 확인할 수 없습니다.");
  const validated = validateStoreWorkEntitlementProof(candidate), payload = validated.payload, decision = payload.decision;
  const master = storeMasterOverrideMatches(validated, normalizedActor);
  if ((payload.masterOverride || normalizedActor.masterStoreContext) && !master) fail("HQ_STORE_HARD_SCOPE_MISMATCH", "현재 마스터 로그인과 이용권이 맞지 않습니다.");
  if (!proofScopeMatches(payload, scope, normalizedActor)) fail("HQ_STORE_HARD_SCOPE_MISMATCH", "현재 매장 이용권 범위가 다릅니다.");
  if (!master && decision.allowed !== true) fail("HQ_STORE_HARD_ENTITLEMENT_DENIED", "현재 매장 이용권으로 하드 기능을 사용할 수 없습니다.", { mode: decision.mode, planId: decision.planId });
  const featureStates = Object.fromEntries(STORE_HARD_FEATURES.map(featureId => [featureId, master || featureAllowed(decision, featureId)]));
  const missing = requested.filter(featureId => featureStates[featureId] !== true);
  if (missing.length) fail("HQ_STORE_HARD_FEATURE_REQUIRED", "목표·주변 시장 기능은 하드에서 사용할 수 있습니다.", {
    mode: decision.mode,
    planId: decision.planId,
    missing,
  });
  return Object.freeze({
    ok: true,
    source: "store_work_entitlement",
    mode: decision.mode,
    planId: decision.planId,
    freshness: view?.freshness ?? null,
    evidenceState: view?.evidenceState ?? null,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
    requestedFeatures: Object.freeze(requested),
    features: Object.freeze(featureStates),
    actor: normalizedActor,
  });
}

export function buildStoreBusinessHardEntitlementView(args = {}) {
  try {
    return Object.freeze({ available: true, authorization: resolveStoreBusinessHardEntitlement(args), errorCode: null, message: null });
  } catch (error) {
    return Object.freeze({
      available: false,
      authorization: null,
      errorCode: error.code ?? "HQ_STORE_HARD_ENTITLEMENT_UNAVAILABLE",
      message: error.message || "현재 매장의 하드 이용권을 확인하지 못했습니다.",
    });
  }
}

export function assertStoreBusinessHardDecision({ actor, decision, features }) {
  const normalizedActor = normalizeActor(actor);
  const requested = featuresList(features);
  if (!decision || decision.allowed !== true) fail("HQ_STORE_HARD_ENTITLEMENT_DENIED", "현재 매장 이용권으로 하드 기능을 사용할 수 없습니다.", {
    mode: decision?.mode ?? null,
    planId: decision?.planId ?? null,
  });
  const featureStates = Object.fromEntries(STORE_HARD_FEATURES.map(featureId => [featureId, featureAllowed(decision, featureId)]));
  const missing = requested.filter(featureId => featureStates[featureId] !== true);
  if (missing.length) fail("HQ_STORE_HARD_FEATURE_REQUIRED", "목표·주변 시장 기능은 하드에서 사용할 수 있습니다.", {
    mode: decision.mode,
    planId: decision.planId,
    missing,
  });
  return Object.freeze({
    ok: true,
    source: "store_work_entitlement_decision",
    mode: decision.mode,
    planId: decision.planId,
    requestedFeatures: Object.freeze(requested),
    features: Object.freeze(featureStates),
    actor: normalizedActor,
  });
}

export function assertStoreBusinessHardEntitlement(context, features) {
  if (context?.requireStoreHardEntitlement !== true) {
    return Object.freeze({
      ok: true,
      source: "not_required",
      mode: "not_required",
      planId: null,
      requestedFeatures: Object.freeze(featuresList(features)),
      features: Object.freeze(Object.fromEntries(STORE_HARD_FEATURES.map(featureId => [featureId, true]))),
      actor: context?.actor ?? null,
    });
  }
  return resolveStoreBusinessHardEntitlement({
    actor: context.actor,
    entitlementView: context.storeHardEntitlementView ?? null,
    proof: context.storeHardEntitlementProof ?? null,
    localOperation: context.storeHardEntitlementLocalOperation === true,
    scope: context.storeHardEntitlementScope ?? { localStoreId: context.actor?.storeId ?? null, realmId: context.realmId ?? null },
    features,
  });
}

export function storeHardFeaturesForBusinessDraftKind(kind) {
  if (kind === "plan") return ["goals"];
  if (kind === "price") return ["regional-price-comparison"];
  return [];
}

export function storeHardFeaturesForResearchPlan(plan) {
  return Object.freeze([...new Set([
    "public-market-operating-advice",
    ...(RESEARCH_KIND_FEATURES[plan?.kind] ?? []),
  ])]);
}

export function storeHardFeaturesForBusinessRequest(request, plan = null) {
  const inner = request?.action === "directory.business" ? request.request : request;
  if (inner?.action !== "consulting.fetch") return [];
  return storeHardFeaturesForResearchPlan(plan ?? inner);
}

export function hardFeatureLabel(featureId) {
  return FEATURE_NAMES[featureId] ?? featureId;
}
