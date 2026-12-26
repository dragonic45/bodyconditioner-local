import { benefitBindingFromStatus } from "./benefitNativeClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { invokePairedStoreSubscriptionSite } from "./pairedHubClient.js";

export async function openStoreSubscriptionSite(getStatus, invoke = invokePairedStoreSubscriptionSite) {
  const expected = benefitBindingFromStatus(getStatus());
  const response = await invoke({ expected, request: { action: "start" } });
  requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
  if (response?.ok !== true || response.contractVersion !== 1 || response.realmId !== expected.realmId || response.storeId !== expected.storeId
    || response.syntheticDataOnly !== true || response.realCustomerDataAllowed !== false || response.data?.state !== "opened") {
    throw Object.assign(new Error("HQ_STORE_SUBSCRIPTION_SITE_INVALID_RESPONSE"), { code: "HQ_STORE_SUBSCRIPTION_SITE_INVALID_RESPONSE" });
  }
  // Native validates and opens the fixed official URL. Never return the handoff
  // token to the React state, console, or persistent application storage.
  return { state: "opened", expiresAt: response.data.expiresAt };
}
