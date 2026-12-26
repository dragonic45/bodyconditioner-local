import { validateStoreTrialView, storeTrialError as fail } from "./storeTrial.js";
import { validateStorePlanView } from "./storePlanGrant.js";
import { validateStoreSubscriptionView } from "./storeSubscription.js";

export const STORE_DEVICE_USAGE_STATUS_PATH = "/store-device-usage/v1/status";

const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v)
  && Object.keys(v).sort().join() === [...keys].sort().join();
const stamp = v => typeof v === "string" && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString() === v;
const nullableStamp = v => v === null || stamp(v);
const nullablePositive = v => v === null || Number.isSafeInteger(v) && v > 0;
const nullableCount = v => v === null || Number.isSafeInteger(v) && v >= 0;
const errorCode = v => typeof v === "string" && v.length > 0 && v.length <= 200;

export function validateStoreDeviceUsageStatusRequest(v) {
  if (!exact(v, ["contractVersion", "realmId", "storeId", "deviceId", "requestActorId", "requestAuthGrantId", "syntheticDataOnly", "realCustomerDataAllowed"])
    || v.contractVersion !== 1 || !v.syntheticDataOnly || v.realCustomerDataAllowed !== false
    || ![v.realmId, v.storeId, v.deviceId, v.requestActorId, v.requestAuthGrantId].every(value => typeof value === "string" && value.length > 0 && value.length <= 128)) {
    fail("HQ_STORE_TRIAL_INVALID_RESPONSE");
  }
  return v;
}

export function validateStoreDeviceUsageView(view) {
  if (!exact(view, ["policy", "usage"])) fail("HQ_STORE_TRIAL_INVALID_RESPONSE");
  const { policy, usage } = view;
  if (!exact(policy, ["status", "checkedAt", "evidenceState", "periodKind", "periodId", "periodState", "periodStartsAt", "periodEndsAt", "graceUntil", "planId", "settingsRevision", "capturedAt", "proofIssuedAt", "limit", "errorCode"])
    || !["configured", "not_configured", "not_recorded", "not_applicable", "legacy_proof", "unavailable", "scope_unknown"].includes(policy.status)
    || !["current", "last_confirmed", "recheck_due", "clock_uncertain", "unavailable"].includes(policy.evidenceState)
    || !stamp(policy.checkedAt) || !nullableStamp(policy.capturedAt) || !nullableStamp(policy.proofIssuedAt) || !nullablePositive(policy.settingsRevision)
    || (policy.periodKind !== null && !["free", "trial", "paid", "legacy"].includes(policy.periodKind))
    || (policy.periodId !== null && (typeof policy.periodId !== "string" || !policy.periodId))
    || (policy.periodState !== null && !["paid", "grace"].includes(policy.periodState)) || !nullableStamp(policy.graceUntil)
    || !nullableStamp(policy.periodStartsAt) || !nullableStamp(policy.periodEndsAt)
    || (policy.planId !== null && !["free", "trial", "trial30", "light", "middle1", "middle2", "middle3", "hard"].includes(policy.planId))
    || (policy.periodState !== null && policy.periodKind !== "paid") || (policy.graceUntil !== null && policy.periodState !== "grace")
    || (policy.periodState !== null && (policy.periodStartsAt === null || policy.periodEndsAt === null || Date.parse(policy.periodEndsAt) <= Date.parse(policy.periodStartsAt)))
    || ((policy.periodStartsAt !== null || policy.periodEndsAt !== null) && policy.periodKind !== "paid")
    || (policy.errorCode !== null && typeof policy.errorCode !== "string")) fail("HQ_STORE_TRIAL_INVALID_RESPONSE");
  if (policy.limit !== null && (!exact(policy.limit, ["planId", "pc", "smart"])
    || !["free", "trial30", "light", "middle1", "middle2", "middle3", "hard"].includes(policy.limit.planId) || !nullableCount(policy.limit.pc) || !nullableCount(policy.limit.smart))) fail("HQ_STORE_TRIAL_INVALID_RESPONSE");
  if (!exact(usage, ["status", "checkedAt", "counts", "errorCode"]) || !["current", "unavailable"].includes(usage.status)
    || !stamp(usage.checkedAt) || (usage.errorCode !== null && typeof usage.errorCode !== "string")) fail("HQ_STORE_TRIAL_INVALID_RESPONSE");
  if (usage.counts !== null && (!exact(usage.counts, ["pc", "smart"]) || !nullableCount(usage.counts.pc) || !nullableCount(usage.counts.smart))) fail("HQ_STORE_TRIAL_INVALID_RESPONSE");
  if (usage.status === "unavailable" && usage.counts !== null || usage.status === "current" && usage.counts === null) fail("HQ_STORE_TRIAL_INVALID_RESPONSE");
  return view;
}

export function unavailableStoreSubscriptionStatus(code = "HQ_STORE_SUBSCRIPTION_UNAVAILABLE", checkedAt = new Date().toISOString()) {
  return validateStoreUsageSubscriptionStatus({ freshness: "unavailable", status: null, registration: null, checkedAt, errorCode: errorCode(code) ? code : "HQ_STORE_SUBSCRIPTION_UNAVAILABLE" });
}

export function validateStoreUsageSubscriptionStatus(view) {
  if (!view) return null;
  if (view.freshness === "current") return validateStoreSubscriptionView(view);
  if (!exact(view, ["freshness", "status", "registration", "checkedAt", "errorCode"])
    || view.freshness !== "unavailable" || view.status !== null || view.registration !== null
    || !stamp(view.checkedAt) || !errorCode(view.errorCode)) fail("HQ_STORE_TRIAL_INVALID_RESPONSE");
  return view;
}

// Presentation combines native-verified records. It grants no work rights,
// invents no paid period and never advances a trial using the device clock.
export function validateStoreUsageView(view) {
  const hasSubscriptionStatus = Object.hasOwn(view ?? {}, "subscriptionStatus");
  if (!view || Object.keys(view).sort().join() !== ["deviceUsage", "freshness", "plan", "status", ...(hasSubscriptionStatus ? ["subscriptionStatus"] : [])].sort().join()) fail("HQ_STORE_TRIAL_INVALID_RESPONSE");
  validateStoreTrialView({ freshness: view.freshness, status: view.status });
  validateStorePlanView(view.plan);
  validateStoreDeviceUsageView(view.deviceUsage);
  if (hasSubscriptionStatus) validateStoreUsageSubscriptionStatus(view.subscriptionStatus);
  const proof = view.plan.proof?.payload, status = view.status;
  if (proof && status && (proof.organizationId !== status.organizationId || proof.storeId !== status.storeId)) fail("HQ_STORE_TRIAL_SCOPE_CHANGED");
  const subscription = view.subscriptionStatus?.status;
  if (subscription && status && (subscription.organizationId !== status.organizationId || subscription.storeId !== status.storeId)) fail("HQ_STORE_TRIAL_SCOPE_CHANGED");
  return view;
}


export function storeDeviceUsageDisplayState(view) {
  validateStoreUsageView(view);
  const usage = storeUsageState(view);
  const currentPeriodKind = ["paid", "paid_grace"].includes(usage.phase) ? "paid" : usage.phase === "free" ? "free" : view.status?.phase === "active" ? "trial" : null;
  const policy = view.deviceUsage.policy;
  if (!currentPeriodKind) return { currentPeriodKind, matchesCurrentPeriod: false, reason: "not_applicable" };
  if (policy.periodKind !== currentPeriodKind) return { currentPeriodKind, matchesCurrentPeriod: false, reason: policy.periodKind === null ? "policy_unavailable" : "period_mismatch" };
  if (["unavailable", "scope_unknown"].includes(policy.status)) return { currentPeriodKind, matchesCurrentPeriod: false, reason: policy.status };
  return { currentPeriodKind, matchesCurrentPeriod: true, reason: "current" };
}

export function storeUsageState(view) {
  validateStoreUsageView(view);
  const { status, plan, deviceUsage } = view;
  if (!status) return { phase: "unavailable", freshness: "unavailable" };
  const policy = deviceUsage?.policy;
  if (policy?.periodKind === "paid" && ["configured", "not_configured", "not_recorded", "legacy_proof"].includes(policy.status)) {
    return { phase: policy.periodState === "grace" ? "paid_grace" : "paid", freshness: policy.evidenceState === "current" ? view.freshness : "last_confirmed",
      planId: policy.planId ?? policy.limit?.planId ?? null, graceUntil: policy.graceUntil ?? null };
  }
  const grant = plan.proof?.payload.grant;
  const free = ["not_started", "ended"].includes(status.phase) && grant
    && Date.parse(grant.grantedAt) <= Date.parse(status.checkedAt);
  return { phase: free ? "free" : status.phase,
    freshness: free && plan.freshness !== "current" ? "last_confirmed" : view.freshness };
}

export function storeSubscriptionStatusDisplayState(view) {
  validateStoreUsageView(view);
  const subscriptionView = view.subscriptionStatus ?? null;
  if (!subscriptionView) return null;
  if (subscriptionView.freshness !== "current") {
    return { state: "unavailable", checkedAt: subscriptionView.checkedAt, errorCode: subscriptionView.errorCode };
  }
  const status = subscriptionView.status;
  const subscription = status.subscription;
  if (!subscription) return { state: "none", checkedAt: status.checkedAt };
  const current = subscription.current, nextCharge = subscription.nextCharge;
  if (["provider_canceled", "provider_partially_canceled"].includes(nextCharge?.status)) {
    return { state: nextCharge.status, checkedAt: status.checkedAt, renewalState: subscription.state };
  }
  const nextPending = nextCharge && ["verification_pending", "pending_unknown"].includes(nextCharge.status);
  if (current?.state === "pending_confirmation" || nextPending) {
    return { state: subscription.state === "canceled" ? "canceled_pending_confirmation" : "pending_confirmation", checkedAt: status.checkedAt,
      nextChargeAt: nextCharge?.scheduledAt ?? null, currentEndsAt: current?.endsAt ?? null };
  }
  if (subscription.state === "canceled") {
    if (current && ["paid", "grace"].includes(current.state)) {
      return { state: "canceled_current_period", checkedAt: status.checkedAt, currentEndsAt: current.endsAt, graceUntil: current.graceUntil };
    }
    if (nextCharge?.status === "canceled") return { state: "trial_first_charge_canceled", checkedAt: status.checkedAt };
    return { state: "canceled", checkedAt: status.checkedAt };
  }
  if (nextCharge?.status === "pending") return { state: "next_charge_scheduled", checkedAt: status.checkedAt, nextChargeAt: nextCharge.scheduledAt };
  if (nextCharge?.status === "failed") return { state: "charge_failed_confirmed", checkedAt: status.checkedAt };
  return { state: "active", checkedAt: status.checkedAt };
}
