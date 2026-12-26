import { getStaffWorkRole } from '../../src/domain/masterStoreAccess.js';
import { storePlanFeatureAccess } from '../../src/domain/storePlans.js';
import { STORE_RELEASE_POLICY, STORE_ROLE_FEATURE_POLICY } from '../../src/domain/storeReleasePolicy.js';
import { validateStoreWorkEntitlementProof, storeWorkEntitlementEvidenceState, storeMasterOverrideMatches } from '../../src/domain/storeWorkEntitlement.js';

const methods = Object.freeze({ 'saju.trial.status': 'status', 'saju.trial.generate': 'generate', 'saju.trial.get': 'get' });
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/u.test(value);
const scopeId = value => typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} _.:-]{0,159}$/u.test(value);
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };

export function assertSajuTrialStoreEntitlement({ view, actor, at = Date.now(), scope = {} } = {}) {
  if (!STORE_RELEASE_POLICY.featureTiersEnabled && view?.freshness === 'local_operation'
    && view.evidenceState === 'local_operation' && view.proof === null && view.featurePolicy === STORE_ROLE_FEATURE_POLICY) {
    if (actor?.authenticated !== true || getStaffWorkRole(actor) !== 'director' || !scopeId(actor.storeId)
      || scope.localStoreId && scope.localStoreId !== actor.storeId) fail('SAJU_TRIAL_FORBIDDEN', '현재 매장 PC의 관리자로 확인해 주세요.');
    return null;
  }
  if (!view?.proof || view.evidenceState !== 'current')
    fail('SAJU_AI_ENTITLEMENT_REQUIRED', 'AI 사주 해설은 현재 매장 이용권을 확인한 뒤 사용할 수 있습니다.');
  const proof = validateStoreWorkEntitlementProof(view.proof), p = proof.payload, decision = p.decision;
  if (p.source.localStoreId !== actor?.storeId || scope.realmId && p.source.realmId !== scope.realmId
    || scope.organizationId && p.organizationId !== scope.organizationId || scope.storeId && p.storeId !== scope.storeId
    || storeWorkEntitlementEvidenceState(proof, Number(at)) !== 'current')
    fail('SAJU_AI_ENTITLEMENT_REQUIRED', '현재 매장의 AI 이용권을 다시 확인해 주세요.');
  const master = storeMasterOverrideMatches(proof, actor, { at: Number(at) });
  if (p.masterOverride && !master) fail('SAJU_AI_ENTITLEMENT_REQUIRED', '현재 마스터 로그인과 매장 이용권을 다시 확인해 주세요.');
  if (decision.businessVerification?.restricted === true || !master && (decision.allowed !== true
    || !['development', 'internal_operation', 'trial'].includes(decision.mode)
      && !(['paid', 'free'].includes(decision.mode) && storePlanFeatureAccess(decision.planId, 'saju-ai') === true)))
    fail('SAJU_AI_PLAN_REQUIRED', 'AI 사주 해설은 미들2 이상에서 사용할 수 있습니다.');
  return proof;
}

// This route never receives a prompt, birth input, API key or a central job.
// The provider owns the fixed synthetic cases and durable local replay receipts.
export function createSajuTrialNative({ loadProvider = async () => {
  const { createSajuTrialLocalProvider } = await import("./offlineOnly.js");
  return createSajuTrialLocalProvider({});
} } = {}) {
  let provider;
  return async (request, { headquarters = false, recoveryTrial = false, assertCurrent, getEntitlement, now = () => Date.now() }) => {
    const method = methods[request?.action];
    const keys = method === 'generate' ? 'action,caseId,requestId,storeId' : method === 'get' ? 'action,requestId,storeId' : 'action,storeId';
    if (!method || !request || Object.keys(request).sort().join() !== keys || !scopeId(request.storeId)
      || method !== 'status' && !validId(request.requestId) || method === 'generate' && !validId(request.caseId))
      fail('SAJU_TRIAL_REQUEST_INVALID', '가상 사주 시험 요청을 확인해 주세요.');
    const current = () => {
      const actor = assertCurrent();
      if (headquarters || recoveryTrial || actor?.authenticated !== true || getStaffWorkRole(actor) !== 'director'
        || !scopeId(actor.id) || actor.storeId !== request.storeId)
        fail('SAJU_TRIAL_FORBIDDEN', '현재 매장 PC의 관리자로 확인해 주세요.');
      return { actorId: actor.id, storeId: actor.storeId };
    };
    const scope = current();
    let entitlement = null, entitlementError = null;
    if (method !== 'get') {
      try {
        entitlement = await getEntitlement?.({ method });
        assertSajuTrialStoreEntitlement({ ...entitlement, actor: assertCurrent(), at: Number(now()) });
      } catch (error) {
        if (method === 'generate') throw error;
        entitlementError = error.code ?? 'SAJU_AI_ENTITLEMENT_REQUIRED';
      }
    }
    provider ??= Promise.resolve().then(loadProvider).catch(error => { provider = null; throw error; });
    const local = await provider;
    const checked = current();
    if (checked.actorId !== scope.actorId || checked.storeId !== scope.storeId)
      fail('SAJU_TRIAL_FORBIDDEN', '현재 매장 PC의 관리자로 확인해 주세요.');
    if (method === 'generate') assertSajuTrialStoreEntitlement({ ...entitlement, actor: assertCurrent(), at: Number(now()) });
    const result = method === 'status' ? await local.status(scope)
      : method === 'get' ? await local.get({ requestId: request.requestId }, scope)
        : await local.generate({ caseId: request.caseId, requestId: request.requestId }, scope);
    const after = current();
    if (after.actorId !== scope.actorId || after.storeId !== scope.storeId)
      fail('SAJU_TRIAL_FORBIDDEN', '계정이 바뀌었습니다. 현재 계정에서 다시 확인해 주세요.');
    return method === 'status' && entitlementError ? { ...result, enabled: false, aiPlanRequired: true,
      minimumPlanId: 'middle2', entitlementError } : result;
  };
}
