import { PAPER_POLICY_VIEW_SCHEMA, validatePaperPolicyView } from "./customerPaperPolicy.js";
import { effectiveCustomerPaperPolicy } from "./headquartersOperatingSettings.js";

export const CUSTOMER_PAPER_WORDING_VERSION = "2026-10-07.1";
export const defaultPaperPolicyView = () => ({ schema: PAPER_POLICY_VIEW_SCHEMA, freshness: "default", status: null, code: "HQ_DIRECTORY_NOT_CONFIGURED" });
const emptyOperator = storeId => ({ storeId, businessName: "", representative: "", contactName: "", contact: "" });
export const emptyPaperFields = () => ({ types: [], name: "", content: "", area: "", day: "", operator: emptyOperator("") });
export function paperFieldsForStore(fields, storeId) {
  return fields.operator?.storeId === storeId ? fields : { ...fields, operator: emptyOperator(storeId) };
}
export function paperOperatorForStore(fields, storeId) {
  const operator = paperFieldsForStore(fields, storeId).operator;
  return Object.fromEntries(["businessName", "representative", "contactName", "contact"].map(key => [key, String(operator[key] ?? "")]));
}
export const paperOperatorComplete = operator => ["businessName", "representative", "contactName", "contact"].every(key => !!operator[key]?.trim());
export const paperMode = view => validatePaperPolicyView(view).status?.policy?.mode ?? "blank";
export function prepareCustomerPaper({ view, customer, storeId, storeName }) {
  const mode = paperMode(view);
  if (!storeId || view.status && view.status.source.localStoreId !== storeId
    || mode === "customer_basic" && (!customer?.id || customer.deletedAt || customer.storeId && customer.storeId !== storeId))
    throw new Error("출력할 매장과 고객을 다시 확인해주세요.");
  // Snapshot only approved existing fields. Never retain a customer object,
  // health/guardian data, a live selection, or a consent/print receipt here.
  return { storeId, storeName: String(storeName ?? ""), mode, wordingVersion: CUSTOMER_PAPER_WORDING_VERSION,
    customer: mode === "customer_basic" ? Object.fromEntries(["id", "name", "birth", "phone"].map(key => [key, String(customer[key] ?? "")])) : null,
    policy: { revision: view.status?.revision ?? null, checkedAt: view.status?.checkedAt ?? null, freshness: view.freshness,
      original: structuredClone(view.status?.policy ?? null), effective: effectiveCustomerPaperPolicy(view.status?.policy) } };
}

export function paperPreparationBasis(policy) {
  if (!policy || policy.freshness === "default") return "기본 기준 · 본사 설정 미확인";
  const source = policy.freshness === "last_confirmed" ? "본사 마지막 확인" : "본사 확인";
  const revision = policy.revision ? `설정 기준 ${policy.revision}` : "저장 설정 없음 · 기본 기준";
  const checked = policy.checkedAt && Number.isFinite(Date.parse(policy.checkedAt))
    ? new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(policy.checkedAt))
    : null;
  return `${source} · ${revision}${checked ? ` · ${checked} (한국시간)` : ""}`;
}
export function paperFieldsDirty(fields) {
  return fields.types.length > 0 || [fields.name, fields.content, fields.area, fields.day,
    ...["businessName", "representative", "contactName", "contact"].map(key => fields.operator?.[key] ?? "")].some(value => value !== "");
}
