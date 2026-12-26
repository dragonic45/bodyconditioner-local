import snapshot from "../data/customer-regions-20261012.json" with { type: "json" };
import { createCustomerRegionCatalog } from "./customerRegionCatalog.js";

export const CUSTOMER_REGION_FIELDS = Object.freeze(["residenceRegion", "workRegion"]);
let catalog;
export const customerRegionCatalog = () => catalog ??= createCustomerRegionCatalog(snapshot);

export function customerRegionChanges(input, now) {
  const fail = () => { throw Object.assign(new Error("변경할 고객 지역을 다시 선택해주세요."), { code: "CUSTOMER_REGION_INPUT" }); };
  if (!input || typeof input !== "object" || Array.isArray(input)
    || !Object.keys(input).length || Object.keys(input).some(field => !CUSTOMER_REGION_FIELDS.includes(field))) fail();
  const recordedAt = new Date(now).toISOString();
  return Object.fromEntries(Object.entries(input).map(([field, code]) => {
    if (code === null) return [field, null];
    if (typeof code !== "string") fail();
    return [field, { ...customerRegionCatalog().select(code), recordedAt }];
  }));
}
