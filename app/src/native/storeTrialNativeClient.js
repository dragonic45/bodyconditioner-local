import { benefitBindingFromStatus } from "./benefitNativeClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { validateStoreTrialRequest, validateStoreTrialView, storeTrialError as fail } from "../domain/storeTrial.js";
import { invokePairedStoreTrialExchange } from "./pairedHubClient.js";

export function createStoreTrialNativeExchange(getStatus, invoke = invokePairedStoreTrialExchange) {
  return async request => {
    validateStoreTrialRequest(request);
    const expected = benefitBindingFromStatus(getStatus());
    const response = await invoke({ expected, request });
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    if (response?.ok !== true || response.contractVersion !== 1 || response.realmId !== expected.realmId || response.storeId !== expected.storeId
      || response.syntheticDataOnly !== true || response.realCustomerDataAllowed !== false) fail("HQ_STORE_TRIAL_INVALID_RESPONSE");
    const view = validateStoreTrialView(response.data);
    if (request.action === "start" && (view.freshness !== "current" || !view.status.trial && view.status.phase !== "internal_operation")) fail("HQ_STORE_TRIAL_INVALID_RESPONSE");
    return view;
  };
}
