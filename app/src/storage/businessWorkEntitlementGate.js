import { assertStoreWorkEntitlementForOperation, assertStoreBusinessVerificationForWrite } from "../domain/storeWorkEntitlement.js";
import { getStaffWorkRole } from "../domain/masterStoreAccess.js";

export function assertBusinessWorkEntitlement(context = {}, operation, actor = context.actor) {
  if (typeof context.assertBusinessWorkEntitlement === "function") {
    return context.assertBusinessWorkEntitlement(operation, actor);
  }
  if (context.businessWorkEntitlementProof) {
    if (!["customer-basic-create", "intake-create", "chart-create", "care-record-create"].includes(operation))
      assertStoreBusinessVerificationForWrite(context.businessWorkEntitlementProof, { localStoreId: actor?.storeId, realmId: context.realmId ?? null });
    return assertStoreWorkEntitlementForOperation(context.businessWorkEntitlementProof, {
      organizationId: context.businessWorkEntitlementOrganizationId ?? null,
      storeId: context.businessWorkEntitlementStoreId ?? null,
      localStoreId: actor?.storeId,
      realmId: context.realmId ?? null,
      role: getStaffWorkRole(actor),
      actor,
      operation,
      deviceKind: context.deviceKind,
      origin: context.origin,
    });
  }
  if (context.businessWorkEntitlementLocalOperation === true) return null;
  if (context.requireBusinessWorkEntitlement === true) {
    throw Object.assign(new Error("매장 이용권 확인이 필요합니다."), { code: "HQ_STORE_WORK_ENTITLEMENT_REQUIRED" });
  }
  return null;
}
