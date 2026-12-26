import { storeEntitlementPresentation } from "./domain/storeFeatureEligibility.js";

export function StoreEntitlementStatus({ store }) {
  const view = storeEntitlementPresentation(store.entitlement, store.organizationId, store.id);
  return <section className="hq-store-entitlement" aria-label="매장 이용 상태">
    <strong>{view.title}</strong>
    <p>{view.detail}</p>
    <small>직원의 역할·담당 매장·고객정보 보호 기준은 구독과 별도로 적용됩니다.</small>
  </section>;
}
