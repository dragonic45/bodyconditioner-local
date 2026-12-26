import { canonicalizeJson } from "./deviceSync.js";
import { validateStaffSocialInsuranceResult } from "./staffSocialInsurance.js";
import { validateStaffSettlementInsuranceItems, assertStaffSettlementInsuranceDeductions } from "./staffSettlementInsurance.js";
import { deriveStaffInsuranceSuggestion, insuranceSuggestionEqual } from "./staffInsuranceSuggestion.js";

export const STAFF_INSURANCE_SETTLEMENT_SCHEMA = "BC-STAFF-INSURANCE-SETTLEMENT-1";
export const staffInsuranceSettlementFail = (code, message) => { throw Object.assign(new Error(message), { code }); };
export const staffInsuranceSettlementEqual = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const fail = message => staffInsuranceSettlementFail("INSURANCE_SETTLEMENT_RECEIPT_INVALID", message);
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v)
  && Reflect.ownKeys(v).length === keys.length && keys.every(key => Object.hasOwn(v, key));
const id = v => typeof v === "string" && !!v.trim() && v.length <= 512 && !/[\u0000-\u001f]/.test(v);
const month = v => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) && !v.startsWith("0000");
const key = item => `${item.insurance}:${item.coverageMonth}`;
export const staffInsuranceSettlementScope = terms => terms.bonusSettlement ? "bonus_current_payment"
  : terms.paymentComposition ? "whole_settlement_with_recorded_prior" : "whole_settlement_current_payment";

// Arithmetic replay currently recognizes the immutable 2026 rule versions
// (including long-term-care r2). New annual rules must use new IDs and retain
// this replay, never overwrite old rules. No current profile is read here.
export function validateStaffInsuranceSettlementReceipt(receipt, terms, target = null) {
  if (!exact(receipt, ["schema", "storeId", "staffId", "month", "paymentScope", "adoptionMeaning", "entries", ...(Object.hasOwn(receipt ?? {}, "paymentSituation") ? ["paymentSituation"] : [])])
    || receipt.schema !== STAFF_INSURANCE_SETTLEMENT_SCHEMA || !id(receipt.storeId) || !id(receipt.staffId) || !month(receipt.month)
    || receipt.paymentScope !== staffInsuranceSettlementScope(terms) || receipt.adoptionMeaning !== "explicit_planned_amount_not_monthly_balance_or_actual_deduction"
    || !Array.isArray(receipt.entries) || !receipt.entries.length || receipt.entries.length > 50
    || target && (receipt.storeId !== target.storeId || receipt.staffId !== target.staffId || receipt.month !== target.month))
    fail("보험 계산 근거의 대상·정산 월과 이번 지급 범위를 확인해주세요.");
  assertStaffSettlementInsuranceDeductions(terms.deductions);
  const seen = new Set();
  for (const [index, entry] of receipt.entries.entries()) {
    if (!exact(entry, ["coverageMonth", "source", "paymentFacts", "result", "items", ...(Object.hasOwn(entry ?? {}, "suggestion") ? ["suggestion"] : [])]) || !month(entry.coverageMonth)
      || !exact(entry.source, ["profileId", "profileRevision", "historyRevision", "sourceHash"])
      || !Number.isSafeInteger(entry.source.historyRevision) || entry.source.historyRevision < 0
      || !Number.isSafeInteger(entry.source.profileRevision) || entry.source.profileRevision < 0
      || entry.source.profileRevision > entry.source.historyRevision
      || (entry.source.profileId === null ? entry.source.profileRevision !== 0 : !id(entry.source.profileId) || entry.source.profileRevision < 1)
      || typeof entry.source.sourceHash !== "string" || !/^[a-f0-9]{64}$/.test(entry.source.sourceHash)
      || !validateStaffSocialInsuranceResult(entry.result) || entry.result.facts.coverageMonth !== entry.coverageMonth)
      fail("당시 보험 기준 버전·정규화 사실·공식 규칙·계산 결과가 맞지 않습니다.");
    if (entry.paymentFacts !== null) {
      const basis = entry.result.facts.employment.basis, { type, month: basisMonth, ...paymentFacts } = basis;
      if (!exact(entry.paymentFacts, ["regularRemunerationWon", "irregularRemunerationWon", "irregularScope", "paidOn", "previousRegularPaidOn"])
        || type !== "payment_remuneration" || basisMonth !== entry.coverageMonth || !staffInsuranceSettlementEqual(paymentFacts, entry.paymentFacts))
        fail("이번 지급보수 사실과 고용보험 계산 기준이 다릅니다.");
    }
    const items = validateStaffSettlementInsuranceItems(entry.items);
    if (entry.suggestion) {
      const f = entry.suggestion, view = deriveStaffInsuranceSuggestion(f, entry.result);
      if (f.scope.storeId !== receipt.storeId || f.scope.staffId !== receipt.staffId || f.scope.month !== receipt.month
        || f.scope.coverageMonth !== entry.coverageMonth || f.scope.paymentScope !== (terms.bonusSettlement ? "bonus" : "ordinary")
        || !insuranceSuggestionEqual(view.adopted.filter(v => items.some(i => key(i) === key(v))), items)
        || index === receipt.entries.length - 1 && receipt.paymentSituation && !insuranceSuggestionEqual(receipt.paymentSituation, f.paymentSituation))
        fail("이번 보험 예정액과 실제 지급 범위의 근거가 다릅니다.");
      if (index === receipt.entries.length - 1 && terms.paymentComposition && (!insuranceSuggestionEqual(view.sheet, terms.paymentComposition.included)
        || f.sourceHash !== terms.paymentComposition.sourceHash)) fail("앞선 지급을 포함한 정산표와 보험의 출처가 다릅니다.");
    }
    if (!items.length) fail("선택한 예정 보험 공제가 없습니다. 미선택을 0원으로 저장하지 않습니다.");
    for (const item of items) {
      const result = entry.result.insurances[item.insurance], itemKey = key(item);
      if (item.coverageMonth !== entry.coverageMonth || seen.has(itemKey) || !["ready", "not_applicable"].includes(result.status))
        fail("확인된 보험 계산의 정확한 적용 월·선택 항목을 확인해주세요.");
      seen.add(itemKey);
      const matching = terms.deductions.flatMap(row => row.insuranceItems ?? []).filter(row => key(row) === itemKey);
      if (!matching.length || matching.reduce((sum, row) => sum + BigInt(row.amountWon), 0n) !== BigInt(item.amountWon))
        fail("보험 근거에 채택한 예정액과 정산 공제 내역이 다릅니다. 다시 준비해주세요.");
    }
  }
  return receipt;
}

export function buildStaffInsuranceSettlementReceipt(target, terms, calculation, items, previous = null) {
  const adopted = validateStaffSettlementInsuranceItems(items), selected = new Set(adopted.map(key));
  if (!adopted.length) staffInsuranceSettlementFail("INSURANCE_SETTLEMENT_SELECTION_REQUIRED", "가져올 보험별 예정액을 명시적으로 선택해주세요.");
  const entries = previous ? previous.entries.flatMap(entry => {
    const remaining = entry.items.filter(item => !selected.has(key(item)));
    return remaining.length ? [{ ...structuredClone(entry), items: remaining }] : [];
  }) : [];
  entries.push({ coverageMonth: calculation.coverageMonth,
    source: { profileId: calculation.profileId, profileRevision: calculation.profileRevision,
      historyRevision: calculation.revision, sourceHash: calculation.sourceHash },
    paymentFacts: structuredClone(calculation.paymentFacts), result: structuredClone(calculation.result), items: adopted,
    ...(calculation.suggestion ? { suggestion: structuredClone(calculation.suggestion) } : {}) });
  const receipt = { schema: STAFF_INSURANCE_SETTLEMENT_SCHEMA, ...target,
    paymentScope: staffInsuranceSettlementScope(terms), adoptionMeaning: "explicit_planned_amount_not_monthly_balance_or_actual_deduction", entries,
    ...(calculation.suggestion ? { paymentSituation: structuredClone(calculation.suggestion.paymentSituation) } : {}) };
  return validateStaffInsuranceSettlementReceipt(receipt, terms, target);
}
