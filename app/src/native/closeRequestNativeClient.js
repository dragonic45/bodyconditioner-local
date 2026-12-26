import { benefitBindingFromStatus } from "./benefitNativeClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { validCloseRequestExchange } from "../domain/closeRequestProtocol.js";
import { invokePairedCloseRequestExchange } from "./pairedHubClient.js";

export function createCloseRequestNativeExchange(getStatus) {
  return async request => {
    const expected = benefitBindingFromStatus(getStatus());
    if (!expected || !validCloseRequestExchange(request) || request.storeId !== expected.storeId) throw new Error("INVALID_CLOSE_REQUEST");
    const response = await invokePairedCloseRequestExchange({ expected, request });
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    if (response?.ok !== true || response.contractVersion !== 1 || response.realmId !== expected.realmId
      || response.storeId !== expected.storeId || response.syntheticDataOnly !== true || response.realCustomerDataAllowed !== false
      || response.data?.storeId !== expected.storeId) throw new Error("INVALID_CLOSE_REQUEST_RESPONSE");
    return response.data;
  };
}
