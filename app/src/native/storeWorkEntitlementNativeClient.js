import { canonicalizeJson } from "../domain/deviceSync.js";
import { benefitBindingFromStatus } from "./benefitNativeClient.js";
import { requireBenefitBinding } from "../domain/benefitNativeProtocol.js";
import { validateStoreWorkEntitlementRequest, validateStoreWorkEntitlementView, STORE_WORK_ENTITLEMENT_ERROR_MESSAGES, storeWorkEntitlementError as fail } from "../domain/storeWorkEntitlement.js";
import { invokePairedStoreWorkEntitlementExchange, invokePairedStoreWorkEntitlementStatus } from "./pairedHubClient.js";
import { STORE_RELEASE_POLICY } from '../domain/storeReleasePolicy.js';

async function invokeEntitlement(invoke, input) {
  try { return await invoke(input); }
  catch (error) {
    if (Object.hasOwn(STORE_WORK_ENTITLEMENT_ERROR_MESSAGES, error?.code)) fail(error.code);
    throw error;
  }
}

export function createStoreWorkEntitlementNativeExchange(getStatus, invoke = invokePairedStoreWorkEntitlementExchange, { preferCurrentProof = false, supportsRoleFeatureAccess = true } = {}) {
  return async request => {
    const status = getStatus();
    const input = structuredClone(validateStoreWorkEntitlementRequest(request));
    // Both packaged clients validate the signed free Light contract. This
    // advertises format support; the central proof still decides the scope.
    if (status.platform === "windows" || status.platform === "android") input.supportsFreeLight = true;
    if (status.platform === "windows" && status.authorizationSource === "paired-native-master-pin" && status.masterStoreContext) input.supportsMasterOverride = true;
    if (supportsRoleFeatureAccess && !input.supportsMasterOverride && ['windows', 'android'].includes(status.platform)) input.supportsRoleFeatureAccess = true;
    const expected = benefitBindingFromStatus(status);
    const response = await invokeEntitlement(invoke, { expected, request: input,
      ...(preferCurrentProof && status.platform === "windows" ? { preferCurrentProof: true } : {}) });
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    if (response?.ok !== true || response.contractVersion !== 1 || response.realmId !== expected.realmId || response.storeId !== expected.storeId
      || response.syntheticDataOnly !== true || response.realCustomerDataAllowed !== false) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
    const view = validateStoreWorkEntitlementView(response.data);
    if (view.freshness === "current" && canonicalizeJson(view.proof.payload.request) !== canonicalizeJson(input)) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
    return view;
  };
}

export function createStoreWorkEntitlementStatusNativeExchange(getStatus, invoke = input => input.request
  ? invokePairedStoreWorkEntitlementExchange(input) : invokePairedStoreWorkEntitlementStatus(input)) {
  return async () => {
    const status = getStatus();
    if (!STORE_RELEASE_POLICY.featureTiersEnabled && ['windows', 'android'].includes(status.platform) && !status.masterStoreContext) {
      return createStoreWorkEntitlementNativeExchange(getStatus, invoke)({ action: 'issue', requestId: crypto.randomUUID() });
    }
    const expected = benefitBindingFromStatus(status);
    const response = await invokeEntitlement(invoke, { expected });
    requireBenefitBinding(expected, benefitBindingFromStatus(getStatus()));
    if (response?.ok !== true || response.contractVersion !== 1 || response.realmId !== expected.realmId || response.storeId !== expected.storeId
      || response.syntheticDataOnly !== true || response.realCustomerDataAllowed !== false) fail("HQ_STORE_WORK_ENTITLEMENT_INVALID_RESPONSE");
    return validateStoreWorkEntitlementView(response.data);
  };
}
