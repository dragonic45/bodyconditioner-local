// Owner decision, 2026-11-24. Product policy is not identity/role authority.
// No date or tax-status trigger may resume billing. Historical records remain.
export const STORE_RELEASE_POLICY = Object.freeze({
  id: "light-free-20261014", freePlanId: "light",
  subscriptionsEnabled: false, newTrialsEnabled: false, featureTiersEnabled: false,
});
export const STORE_ROLE_FEATURE_POLICY = 'store-role-access-20261124';
export const STORE_COMMERCIALIZATION_PAUSED_MESSAGE = "구독 등급 구분 없이 매장 기능을 제공합니다. 카드 등록과 유료 구독 신청은 받지 않습니다.";
export const STORE_COMMERCIALIZATION_PAUSED_CODE = "HQ_STORE_COMMERCIALIZATION_PAUSED";
const paused = () => { throw Object.assign(new Error(STORE_COMMERCIALIZATION_PAUSED_MESSAGE), { code: STORE_COMMERCIALIZATION_PAUSED_CODE }); };
const newSubscriptionActions = new Set([
  "preparePaymentMethodRegistration", "confirmPaymentMethodRegistration",
  "preparePaidSubscriptionApplicationCondition", "preparePaidSubscriptionApplication",
  "confirmPaidSubscriptionApplication", "resumeRenewal",
]);
export function assertStoreReleaseSubscriptionAction(action) {
  if (!STORE_RELEASE_POLICY.subscriptionsEnabled && newSubscriptionActions.has(action)) paused();
}
export function assertStoreReleaseTrialAction(action) {
  if (!STORE_RELEASE_POLICY.newTrialsEnabled && action === "start") paused();
}
// Both server compositions use this guard before a charge/retry can write an
// intent or call a provider. Read-only observation and cancellation stay usable.
export function applyStoreReleaseChargePolicy(service) {
  if (STORE_RELEASE_POLICY.subscriptionsEnabled) return service;
  const blocked = async () => paused();
  return Object.freeze({ ...service, runDueOrder: blocked, runScheduledDueOrder: blocked,
    recoverSentCharge: blocked, runRecoveryBatch: blocked });
}
