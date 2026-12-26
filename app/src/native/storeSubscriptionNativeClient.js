import { benefitBindingFromStatus } from "./benefitNativeClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { validateStoreSubscriptionRequest, validateStoreSubscriptionView, storeSubscriptionError as fail } from "../domain/storeSubscription.js";
import { invokePairedStorePaymentMethodRegistration, invokePairedStoreSubscriptionExchange } from "./pairedHubClient.js";
import { isStorePaymentMethodRegistration } from "../domain/storeBillingProvider.js";

export function createStoreSubscriptionNativeExchange(getStatus, invoke = invokePairedStoreSubscriptionExchange) {
  return async request => {
    validateStoreSubscriptionRequest(request);
    const expected = benefitBindingFromStatus(getStatus());
    const response = await invoke({ expected, request });
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    if (response?.ok !== true || response.contractVersion !== 1 || response.realmId !== expected.realmId || response.storeId !== expected.storeId
      || response.syntheticDataOnly !== true || response.realCustomerDataAllowed !== false) fail("HQ_STORE_SUBSCRIPTION_INVALID_RESPONSE");
    return validateStoreSubscriptionView(response.data);
  };
}


function validateRegistration(registration) {
  if (!isStorePaymentMethodRegistration(registration)) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID");
  return registration;
}
function validateRegistrationOpenResponse(value, expected) {
  if (value?.ok !== true || value.contractVersion !== 1 || value.realmId !== expected.realmId || value.storeId !== expected.storeId
    || value.syntheticDataOnly !== true || value.realCustomerDataAllowed !== false || !value.data) fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_INVALID_RESPONSE");
  return value.data;
}

export function createStorePaymentMethodRegistrationAdapter(getStatus, invoke = invokePairedStorePaymentMethodRegistration) {
  return async ({ registration, recoverOnly = false }) => {
    const validRegistration = validateRegistration(registration);
    const expected = benefitBindingFromStatus(getStatus());
    const opened = validateRegistrationOpenResponse(await invoke({ expected, request: { action: "start", registration: validRegistration, ...(recoverOnly ? { recoverOnly: true } : {}) } }), expected);
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    if (opened.state !== "completed") fail("HQ_STORE_PAYMENT_METHOD_REGISTRATION_PENDING");
    const confirmed = validateRegistrationOpenResponse(await invoke({ expected, request: { action: "confirm", sessionId: opened.sessionId, requestId: validRegistration.requestId } }), expected);
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    return validateStoreSubscriptionView(confirmed.subscription ?? confirmed);
  };
}
