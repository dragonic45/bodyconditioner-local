import { canonicalizeJson } from "../domain/deviceSync.js";
import { benefitBindingFromStatus } from "./benefitNativeClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { validateStorePlanRequest, validateStorePlanView, storePlanError as fail } from "../domain/storePlanGrant.js";
import { invokePairedStorePlanExchange } from "./pairedHubClient.js";

// The renderer supplies no issuer, trust pin, entitlement or destination.
// Native verified evidence is returned separately from staff/work permission.
export function createStorePlanNativeExchange(getStatus, invoke = invokePairedStorePlanExchange) {
  return async request => {
    validateStorePlanRequest(request);
    const expected = benefitBindingFromStatus(getStatus());
    const response = await invoke({ expected, request });
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    if (response?.ok !== true || response.contractVersion !== 1 || response.realmId !== expected.realmId || response.storeId !== expected.storeId
      || response.syntheticDataOnly !== true || response.realCustomerDataAllowed !== false) fail("HQ_STORE_PLAN_INVALID_RESPONSE");
    const view = validateStorePlanView(response.data);
    if (view.freshness === "current" && canonicalizeJson(view.proof.payload.request) !== canonicalizeJson(request)
      || request.action === "issue" && (view.freshness !== "current" || !view.proof?.payload.grant)) fail("HQ_STORE_PLAN_INVALID_RESPONSE");
    return view;
  };
}
