import { benefitBindingFromStatus } from "./benefitNativeClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { validateStoreTrialRequest } from "../domain/storeTrial.js";
import { validateStoreSubscriptionRequest } from "../domain/storeSubscription.js";
import { unavailableStoreSubscriptionStatus, validateStoreDeviceUsageView, validateStoreUsageView } from "../domain/storeUsage.js";
import { createStorePlanNativeExchange } from "./storePlanGrantNativeClient.js";
import { createStoreTrialNativeExchange } from "./storeTrialNativeClient.js";
import { invokePairedStoreDeviceUsageStatus } from "./pairedHubClient.js";

// The shared PC/phone UI only reads the permanent grant here. First free
// issuance belongs to the central registration/link transaction, never a click
// on this screen. Explicit trial start remains its original separate command.
const unavailableDeviceUsage = (code = "HQ_STORE_DEVICE_USAGE_UNAVAILABLE") => {
  const checkedAt = new Date().toISOString();
  return { policy: { status: "unavailable", checkedAt, evidenceState: "unavailable", periodKind: null, periodId: null, periodState: null, periodStartsAt: null, periodEndsAt: null, graceUntil: null, planId: null, settingsRevision: null, capturedAt: null, proofIssuedAt: null, limit: null, errorCode: code },
    usage: { status: "unavailable", checkedAt, counts: null, errorCode: code } };
};

export function createStoreDeviceUsageNativeExchange(getStatus, invoke = invokePairedStoreDeviceUsageStatus) {
  return async () => {
    const expected = benefitBindingFromStatus(getStatus());
    const response = await invoke({ expected });
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    if (response?.ok !== true || response.contractVersion !== 1 || response.realmId !== expected.realmId || response.storeId !== expected.storeId
      || response.syntheticDataOnly !== true || response.realCustomerDataAllowed !== false) throw Object.assign(new Error("HQ_STORE_DEVICE_USAGE_INVALID_RESPONSE"), { code: "HQ_STORE_DEVICE_USAGE_INVALID_RESPONSE" });
    return validateStoreDeviceUsageView(response.data);
  };
}

export function createStoreUsageNativeExchange(getStatus, {
  planExchange = createStorePlanNativeExchange(getStatus), trialExchange = createStoreTrialNativeExchange(getStatus),
  deviceUsageExchange = createStoreDeviceUsageNativeExchange(getStatus),
  subscriptionExchange = null,
  requestId = () => crypto.randomUUID(),
} = {}) {
  return async request => {
    const renewalAction = request?.action === "cancelSubscriptionRenewal" ? "cancelRenewal" : request?.action === "resumeSubscriptionRenewal" ? "resumeRenewal" : null;
    const refundAction = request?.action === "confirmSubscriptionRefund" ? "confirmRefund" : request?.action === "reconcileSubscriptionRefund" ? "reconcileRefund" : null;
    const subscriptionRequest = renewalAction ? { action: renewalAction, requestId: request.requestId, subscriptionId: request.subscriptionId, confirmed: request.confirmed }
      : refundAction ? { ...request, action: refundAction } : null;
    if (subscriptionRequest) validateStoreSubscriptionRequest(subscriptionRequest);
    else validateStoreTrialRequest(request);
    const expected = benefitBindingFromStatus(getStatus());
    const current = () => requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    let subscriptionStatus;
    if (subscriptionRequest) {
      if (!subscriptionExchange) throw Object.assign(new Error("HQ_STORE_SUBSCRIPTION_UNAVAILABLE"), { code: "HQ_STORE_SUBSCRIPTION_UNAVAILABLE" });
      subscriptionStatus = await subscriptionExchange(subscriptionRequest);
      current();
    }
    const plan = await planExchange({ action: "status", requestId: requestId() }); current();
    // Read the period last, so a new explicit start is reflected in this view.
    // Neither a lost start response nor a failed read is automatically retried.
    const trial = await trialExchange(subscriptionRequest ? { action: "status" } : request); current();
    let deviceUsage;
    try { deviceUsage = validateStoreDeviceUsageView(await deviceUsageExchange({ action: "status" })); }
    catch (error) { deviceUsage = unavailableDeviceUsage(error?.code ?? error?.message ?? "HQ_STORE_DEVICE_USAGE_UNAVAILABLE"); }
    current();
    if (subscriptionExchange && !subscriptionStatus) {
      try { subscriptionStatus = await subscriptionExchange({ action: "status" }); }
      catch (error) {
        if (error?.code === "BENEFIT_SESSION_CHANGED") throw error;
        current();
        subscriptionStatus = unavailableStoreSubscriptionStatus(error?.code ?? error?.message ?? "HQ_STORE_SUBSCRIPTION_UNAVAILABLE");
      }
      current();
    }
    return validateStoreUsageView({ ...trial, plan, deviceUsage, ...(subscriptionStatus ? { subscriptionStatus } : {}) });
  };
}
