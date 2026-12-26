import { assertStoreBusinessVerificationForWrite } from "../domain/storeWorkEntitlement.js";

export const BUSINESS_VERIFICATION_WRITE_KINDS = Object.freeze([
  "program", "program-delete", "sale-proposal", "sale-record", "sale-reverse", "sale-correct",
  "cash-ledger", "customer-settlement", "appointment", "bundle", "bundle-purchase", "bundle-exchange",
  "benefit-register", "benefit-adjust", "benefit-use", "benefit-reverse", "benefit-correct",
  "staff-payment-record", "staff-settlement", "staff-pay-statement-file",
]);
export const isBusinessVerificationWrite = kind => BUSINESS_VERIFICATION_WRITE_KINDS.includes(kind);

// Context and its proof come from the existing native/session boundary. Merely
// saving a setting, a staff login or a local draft does not enter this guard.
export function assertBusinessVerificationWriteAllowed(context = {}, operation = "business-write", actor = context.actor) {
  context.assertCurrent?.();
  if (typeof context.assertBusinessWorkEntitlement === "function") return context.assertBusinessWorkEntitlement(operation, actor);
  if (context.businessWorkEntitlementProof) return assertStoreBusinessVerificationForWrite(context.businessWorkEntitlementProof, {
    organizationId: context.businessWorkEntitlementOrganizationId ?? null, storeId: context.businessWorkEntitlementStoreId ?? null,
    localStoreId: actor?.storeId ?? null, realmId: context.realmId ?? null,
  });
  if (context.businessWorkEntitlementLocalOperation === true) return null;
  if (context.requireBusinessWorkEntitlement === true)
    throw Object.assign(new Error("매장 이용권 확인이 필요합니다."), { code: "HQ_STORE_WORK_ENTITLEMENT_REQUIRED" });
  return null;
}
