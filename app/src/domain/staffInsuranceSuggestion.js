import { canonicalizeJson } from "./deviceSync.js";
import { STAFF_INSURANCE_CODES } from "./staffInsuranceDeductions.js";
import { validateStaffSettlementInsuranceItems } from "./staffSettlementInsurance.js";

export const STAFF_INSURANCE_SUGGESTION_SCHEMA = "BC-STAFF-INSURANCE-SUGGESTION-1";
export const STAFF_PAYMENT_COMPOSITION_SCHEMA = "BC-STAFF-PAYMENT-COMPOSITION-1";
export const staffInsuranceSuggestionFail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const fail = staffInsuranceSuggestionFail;
export const insuranceSuggestionEqual = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
export const PAYMENT_AMOUNT_KEYS = ["grossWon", "taxableAmountWon", "paidAmountWon", "nationalTaxWon", "localIncomeTaxWon"];
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v) && Reflect.ownKeys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const id = v => typeof v === "string" && !!v.trim() && v.length <= 1024 && !/[\u0000-\u001f]/.test(v);
const month = v => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) && !v.startsWith("0000");
const day = v => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && v >= "1900-01-01"
  && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
export function insuranceSuggestionWon(v) {
  if (!Number.isSafeInteger(v) || v < 0 || v > 1_000_000_000_000) fail("INSURANCE_SUGGESTION_AMOUNT_INVALID", "보험·지급 금액은 확인된 0 이상의 정수로 입력해주세요.");
  return v;
}
const sum = values => insuranceSuggestionWon(Number(values.reduce((n, v) => n + BigInt(insuranceSuggestionWon(v)), 0n)));
export function projectInsuranceSuggestionPayments(data) {
  const originals = new Map(data.evidence.flatMap(v => v.history).map(v => [v.id, v]));
  return data.body.records.map(p => {
    const v = originals.get(p.id), breakdown = v.facts.deductionBreakdown;
    return { id: v.id, paymentId: v.paymentId, revision: v.revision, paidOn: v.facts.paidOn, settlementMonth: v.month,
      reference: structuredClone(p.reference), amounts: Object.fromEntries(PAYMENT_AMOUNT_KEYS.map(k => [k, v.facts[k]])),
      breakdownState: breakdown ? "complete" : "unknown", insuranceItems: structuredClone(breakdown?.insuranceItems ?? []),
      otherDeductionWon: breakdown?.otherDeductionWon ?? null, status: v.status };
  });
}
export function insuranceSuggestionAmounts(v) {
  if (!exact(v, PAYMENT_AMOUNT_KEYS)) fail("INSURANCE_SUGGESTION_AMOUNT_INVALID", "전체·기지급·이번 지급의 다섯 금액을 확인해주세요.");
  PAYMENT_AMOUNT_KEYS.forEach(k => insuranceSuggestionWon(v[k]));
  if (v.taxableAmountWon > v.grossWon || sum([v.paidAmountWon, v.nationalTaxWon, v.localIncomeTaxWon]) > v.grossWon)
    fail("INSURANCE_SUGGESTION_AMOUNT_INVALID", "지급 구성·과세액·순액·두 세금의 포함 관계가 맞지 않습니다.");
  return v;
}
export const insuranceSuggestionItemKey = v => `${v.insurance}:${v.coverageMonth}`;
export function normalizeInsurancePaymentSituation(input) {
  if (!input || !["first_payment", "all_prior_records_included", "unknown"].includes(input.state) || !day(input.paidOn)
    || !Array.isArray(input.recordIds) || input.recordIds.length > 10000)
    fail("INSURANCE_SUGGESTION_SITUATION_REQUIRED", "보험 적용 월과 실제 이번 지급일·앞선 지급 범위를 확인해주세요.");
  const ids = Array.from(input.recordIds, value => { if (!id(value)) fail("INSURANCE_SUGGESTION_INPUT_INVALID", "앞선 최신 지급 기록을 선택해주세요."); return value; });
  if (new Set(ids).size !== ids.length || input.state !== "all_prior_records_included" && ids.length)
    fail("INSURANCE_SUGGESTION_INPUT_INVALID", "앞선 지급 기록 선택이 중복되거나 지급 상황과 다릅니다.");
  return { state: input.state, paidOn: input.paidOn, recordIds: ids.sort() };
}

// These are minimal historical calculation references, not copies of the raw
// payment, its reason/recorder, or the original statement. Current authority is
// supplied separately by the storage service and compared in the write tx.
export function validateInsuranceSuggestionRecord(row) {
  if (!exact(row, ["id", "paymentId", "revision", "paidOn", "settlementMonth", "reference", "amounts", "breakdownState", "insuranceItems", "otherDeductionWon", "status"])
    || !id(row.id) || !id(row.paymentId) || !Number.isSafeInteger(row.revision) || row.revision < 1 || !day(row.paidOn) || !month(row.settlementMonth)
    || !exact(row.reference, ["settlementId", "settlementRevision", "incomeType"]) || !id(row.reference.settlementId)
    || !Number.isSafeInteger(row.reference.settlementRevision) || row.reference.settlementRevision < 1
    || ![null, "resident_monthly_salary", "resident_personal_service", "resident_regular_bonus", "resident_salary_with_bonus"].includes(row.reference.incomeType)
    || !["recorded", "voided"].includes(row.status) || !["complete", "unknown"].includes(row.breakdownState))
    fail("INSURANCE_SUGGESTION_SOURCE_INVALID", "실제 지급 원자료의 최신 식별자·참조·내역을 확인해주세요.");
  insuranceSuggestionAmounts(row.amounts);
  validateStaffSettlementInsuranceItems(row.insuranceItems);
  if (row.breakdownState === "unknown") {
    if (row.insuranceItems.length || row.otherDeductionWon !== null) fail("INSURANCE_SUGGESTION_SOURCE_INVALID", "내역 미확인을 0원으로 바꾸지 않습니다.");
  } else if (sum([sum(row.insuranceItems.map(v => v.amountWon)), row.otherDeductionWon])
    !== row.amounts.grossWon - row.amounts.paidAmountWon - row.amounts.nationalTaxWon - row.amounts.localIncomeTaxWon)
    fail("INSURANCE_SUGGESTION_SOURCE_INVALID", "실제 지급의 보험·기타 공제 합계가 맞지 않습니다.");
  return row;
}

export function validateInsuranceSuggestionFacts(facts) {
  if (!exact(facts, ["schema", "scope", "paymentSituation", "sourceHash", "records", "cleanedMonths", "overrides"])
    || facts.schema !== STAFF_INSURANCE_SUGGESTION_SCHEMA
    || !exact(facts.scope, ["storeId", "staffId", "month", "coverageMonth", "paymentScope"])
    || !id(facts.scope.storeId) || !id(facts.scope.staffId) || !month(facts.scope.month) || !month(facts.scope.coverageMonth)
    || !["ordinary", "bonus"].includes(facts.scope.paymentScope) || !/^[a-f0-9]{64}$/.test(facts.sourceHash)
    || !Array.isArray(facts.records) || !Array.isArray(facts.cleanedMonths) || !Array.isArray(facts.overrides))
    fail("INSURANCE_SUGGESTION_RECEIPT_INVALID", "보험 제안의 직원·월·출처와 지급 상황 근거가 맞지 않습니다.");
  if (!insuranceSuggestionEqual(normalizeInsurancePaymentSituation(facts.paymentSituation), facts.paymentSituation))
    fail("INSURANCE_SUGGESTION_RECEIPT_INVALID", "지급 상황의 원래 범위를 유지해주세요.");
  const seen = new Set(), payments = new Set();
  Array.from(facts.records, row => {
    validateInsuranceSuggestionRecord(row);
    if (seen.has(row.id) || payments.has(row.paymentId)) fail("INSURANCE_SUGGESTION_SOURCE_INVALID", "동일 실제 지급 건을 두 번 포함하지 않습니다.");
    seen.add(row.id); payments.add(row.paymentId);
  });
  const keys = new Set();
  Array.from(facts.overrides, row => {
    if (!exact(row, ["insurance", "amountWon"]) || !STAFF_INSURANCE_CODES.includes(row.insurance) || keys.has(row.insurance))
      fail("INSURANCE_SUGGESTION_INPUT_INVALID", "수정할 보험별 예정액을 한 번씩 전달해주세요.");
    insuranceSuggestionWon(row.amountWon); keys.add(row.insurance);
  });
  if (new Set(facts.cleanedMonths).size !== facts.cleanedMonths.length || Array.from(facts.cleanedMonths).some(v => !month(v)))
    fail("INSURANCE_SUGGESTION_SOURCE_INVALID", "정리한 정산 월의 상태가 맞지 않습니다.");
  return facts;
}

export function deriveStaffInsuranceSuggestion(facts, result) {
  validateInsuranceSuggestionFacts(facts);
  const { scope, paymentSituation: situation } = facts, paidOn = situation.paidOn;
  const active = facts.records.filter(v => v.status === "recorded"), selected = new Set(situation.recordIds);
  const prior = active.filter(v => v.paidOn < paidOn || v.paidOn === paidOn && selected.has(v.id));
  const selectedRows = prior.filter(v => selected.has(v.id));
  const missing = [];
  if (situation.state === "unknown") missing.push("prior_payment_scope_unknown");
  if (situation.state === "all_prior_records_included"
    && (prior.length !== selectedRows.length || selectedRows.length !== selected.size)) missing.push("prior_latest_records_selection_required");
  if (situation.state === "all_prior_records_included" && !selectedRows.length) missing.push("prior_payment_records_required");
  const relevant = active.filter(v => v.paidOn <= paidOn && (v.settlementMonth === scope.month || v.paidOn.slice(0, 7) === scope.coverageMonth
    || v.insuranceItems.some(i => i.coverageMonth === scope.coverageMonth)));
  if (situation.state === "first_payment" && relevant.length) fail("INSURANCE_SUGGESTION_FIRST_PAYMENT_CONFLICT", "첫 지급 사실과 이미 저장한 앞선 실제 지급 기록이 다릅니다. 기록을 확인해주세요.");
  // Insurance coverage can cross settlement months. With only a tombstone we
  // cannot prove that a deleted payment did not deduct this coverage month.
  // An explicit first-payment fact is separate; surviving conflicting records
  // are still rejected above and no absence is used to invent that fact.
  if (facts.cleanedMonths.length && situation.state === "all_prior_records_included") missing.push("cleaned_payment_scope_unconfirmed");
  const included = situation.state === "all_prior_records_included" ? prior : [];
  const unknown = included.some(v => v.breakdownState !== "complete");
  if (unknown) missing.push("prior_payment_breakdown_unknown");
  const confirmed = !missing.length;
  const sheet = included.filter(v => v.settlementMonth === scope.month), overridden = new Map(facts.overrides.map(v => [v.insurance, v.amountWon]));
  const items = STAFF_INSURANCE_CODES.map(insurance => {
    const calculated = result.insurances[insurance], reasons = [...missing];
    const target = ["ready", "not_applicable"].includes(calculated.status) ? calculated.employeeAmountWon : null;
    const known = sum(included.filter(v => v.breakdownState === "complete").flatMap(v => v.insuranceItems)
      .filter(v => v.coverageMonth === scope.coverageMonth && v.insurance === insurance).map(v => v.amountWon));
    let suggested = null, negative = false;
    if (target === null) reasons.push("insurance_calculation_pending");
    else if (confirmed) {
      if (insurance === "employment" && !["declared_not_applicable", "statutory_employer_liability"].includes(calculated.method)) {
        const basis = result.facts.employment.basis;
        if (basis.type !== "payment_remuneration") reasons.push("employment_notice_not_payment_deduction_formula");
        else if (basis.paidOn !== paidOn) reasons.push("employment_payment_date_mismatch");
        else if (situation.state !== "first_payment" && basis.irregularRemunerationWon !== 0)
          reasons.push("employment_irregular_prior_offset_unconfirmed");
        else suggested = target; // Current remuneration formula, never monthly T-D.
      } else { suggested = target - known; negative = suggested < 0; if (negative) reasons.push("prior_deduction_exceeds_target"); }
    }
    const manual = overridden.has(insurance), selectedCurrent = manual && target !== null && confirmed && !negative
      ? overridden.get(insurance) : !reasons.length ? suggested : null;
    if (manual && selectedCurrent === null) reasons.push("selected_amount_requires_confirmed_facts");
    return { insurance, coverageMonth: scope.coverageMonth, calculatedMonthlyWon: target, targetWon: target,
      knownPriorWon: situation.state === "unknown" ? null : known, confirmedPriorWon: confirmed ? known : null,
      suggestedCurrentWon: negative ? null : suggested, selectedCurrentWon: selectedCurrent,
      state: negative ? "difference_negative" : selectedCurrent === null ? "pending" : "ready", reasons, method: calculated.method };
  });
  const adopted = items.filter(v => v.state === "ready").map(v => ({ insurance: v.insurance, coverageMonth: scope.coverageMonth,
    amountWon: insuranceSuggestionWon(v.selectedCurrentWon + (scope.paymentScope === "ordinary" ? sum(sheet.flatMap(v => v.insuranceItems)
      .filter(i => i.insurance === v.insurance && i.coverageMonth === scope.coverageMonth).map(i => i.amountWon)) : 0)) }));
  return { items, adopted, included, sheet, missing, records: facts.records.map(v => ({ ...structuredClone(v),
    inclusion: v.status === "voided" ? "voided" : v.paidOn > paidOn ? "after_paid_through" : included.some(p => p.id === v.id) ? "included" : "not_in_prior_scope",
    includedInSheet: sheet.some(p => p.id === v.id) })) };
}

export function staffInsuranceComparison(snapshot, previous = [], taxableAmountWon = null) {
  const c = snapshot.calculation, terms = snapshot.terms;
  if (terms.bonusSettlement) {
    const a = terms.bonusSettlement.totals;
    return { whole: { grossWon: c.gross, taxableAmountWon: a.taxableAmountWon, paidAmountWon: c.payable, nationalTaxWon: a.alreadyNationalTaxWon + a.currentNationalTaxWon, localIncomeTaxWon: a.alreadyLocalIncomeTaxWon + a.currentLocalIncomeTaxWon },
      previous: { grossWon: a.alreadyPaidGrossWon, taxableAmountWon: a.taxableAmountWon - a.currentTaxableWon, paidAmountWon: a.alreadyPaidAmountWon, nationalTaxWon: a.alreadyNationalTaxWon, localIncomeTaxWon: a.alreadyLocalIncomeTaxWon },
      current: { grossWon: a.currentGrossWon, taxableAmountWon: a.currentTaxableWon, paidAmountWon: a.currentPayableWon, nationalTaxWon: a.currentNationalTaxWon, localIncomeTaxWon: a.currentLocalIncomeTaxWon } };
  }
  const tax = kind => terms.withholding ? snapshot.withholding[kind === "income_tax" ? "nationalTaxWon" : "localIncomeTaxWon"]
    : terms.deductions.some(v => v.kind === kind) ? sum(terms.deductions.filter(v => v.kind === kind).map(v => v.amount)) : null;
  const whole = { grossWon: c.gross, taxableAmountWon: terms.withholding?.facts.taxableAmountWon ?? taxableAmountWon,
    paidAmountWon: c.payable, nationalTaxWon: tax("income_tax"), localIncomeTaxWon: tax("local_income_tax") };
  const before = Object.fromEntries(PAYMENT_AMOUNT_KEYS.map(k => [k, sum(previous.map(v => v.amounts[k]))]));
  const current = Object.fromEntries(PAYMENT_AMOUNT_KEYS.map(k => [k, whole[k] === null ? null : whole[k] - before[k]]));
  for (const group of [whole, before, current]) {
    PAYMENT_AMOUNT_KEYS.forEach(k => { if (group[k] !== null) insuranceSuggestionWon(group[k]); });
    if (PAYMENT_AMOUNT_KEYS.every(k => group[k] !== null)) insuranceSuggestionAmounts(group);
  }
  return { whole, previous: before, current };
}

export function buildStaffPaymentComposition(snapshot, facts, view, sourceTaxableWon) {
  const comparison = staffInsuranceComparison(snapshot, view.sheet, sourceTaxableWon);
  if (PAYMENT_AMOUNT_KEYS.some(k => comparison.whole[k] === null)) return null;
  const receipt = { schema: STAFF_PAYMENT_COMPOSITION_SCHEMA, storeId: facts.scope.storeId, staffId: facts.scope.staffId,
    month: facts.scope.month, paidOn: facts.paymentSituation.paidOn, mode: "all_recorded_prior_full", sourceHash: facts.sourceHash,
    included: structuredClone(view.sheet), components: { fixedPay: snapshot.terms.fixedPay, allowances: structuredClone(snapshot.terms.allowances),
      salesIncentive: snapshot.calculation.salesIncentive, careIncentive: snapshot.calculation.careIncentive }, ...comparison };
  validateStaffPaymentComposition(receipt, snapshot.terms, snapshot.calculation); return receipt;
}

export function validateStaffPaymentComposition(receipt, terms, calculation = null, target = null) {
  if (!exact(receipt, ["schema", "storeId", "staffId", "month", "paidOn", "mode", "sourceHash", "included", "components", "whole", "previous", "current"])
    || receipt.schema !== STAFF_PAYMENT_COMPOSITION_SCHEMA || receipt.mode !== "all_recorded_prior_full" || terms.bonusSettlement
    || !id(receipt.storeId) || !id(receipt.staffId) || !month(receipt.month) || !day(receipt.paidOn) || !/^[a-f0-9]{64}$/.test(receipt.sourceHash)
    || !Array.isArray(receipt.included) || !exact(receipt.components, ["fixedPay", "allowances", "salesIncentive", "careIncentive"])
    || target && ["storeId", "staffId", "month"].some(k => target[k] !== receipt[k]))
    fail("INSURANCE_PAYMENT_COMPOSITION_INVALID", "일반 정산표 전체·기지급·이번 지급의 구성 근거가 맞지 않습니다.");
  const seen = new Set();
  Array.from(receipt.included, row => {
    validateInsuranceSuggestionRecord(row);
    if (row.status !== "recorded" || row.settlementMonth !== receipt.month || row.paidOn > receipt.paidOn || seen.has(row.paymentId))
      fail("INSURANCE_PAYMENT_COMPOSITION_INVALID", "같은 정산 월의 앞선 실제 지급 건 전부를 정확히 포함해주세요.");
    seen.add(row.paymentId);
  });
  [receipt.whole, receipt.previous, receipt.current].forEach(insuranceSuggestionAmounts);
  if (PAYMENT_AMOUNT_KEYS.some(k => sum(receipt.included.map(v => v.amounts[k])) !== receipt.previous[k]
    || receipt.whole[k] !== receipt.previous[k] + receipt.current[k]))
    fail("INSURANCE_PAYMENT_COMPOSITION_INVALID", "전체 = 앞선 실제 지급 + 이번 지급의 다섯 금액이 맞지 않습니다.");
  if (receipt.components.fixedPay !== terms.fixedPay || !insuranceSuggestionEqual(receipt.components.allowances, terms.allowances))
    fail("INSURANCE_PAYMENT_COMPOSITION_STALE", "고정급·수당 구성이 바뀌었습니다. 같은 합계라도 다시 준비해주세요.");
  if (calculation && (receipt.components.salesIncentive !== calculation.salesIncentive || receipt.components.careIncentive !== calculation.careIncentive
    || receipt.whole.grossWon !== calculation.gross || receipt.whole.paidAmountWon !== calculation.payable))
    fail("INSURANCE_PAYMENT_COMPOSITION_STALE", "기존 지급을 포함한 전체 정산 금액이 달라졌습니다. 다시 준비해주세요.");
  const tax = terms.withholding ? null : kind => terms.deductions.filter(v => v.kind === kind).reduce((n, v) => n + v.amount, 0);
  if (terms.withholding ? terms.withholding.facts.taxableAmountWon !== receipt.whole.taxableAmountWon
    : ["income_tax", "local_income_tax"].some(kind => !terms.deductions.some(v => v.kind === kind)
      || tax(kind) !== receipt.whole[kind === "income_tax" ? "nationalTaxWon" : "localIncomeTaxWon"]))
    fail("INSURANCE_PAYMENT_COMPOSITION_INVALID", "표 전체 과세·세금 사실과 기존 지급 포함 관계를 다시 확인해주세요.");
  return receipt;
}

export function staffInsuranceComparisonTotals(terms, previous = []) {
  const complete = terms.deductions.every(v => v.kind && (v.kind !== "social_insurance" || Array.isArray(v.insuranceItems)));
  const previousComplete = previous.every(v => v.breakdownState === "complete");
  const whole = complete ? sum(terms.deductions.filter(v => v.kind === "social_insurance").map(v => v.amount)) : null;
  const before = previousComplete ? sum(previous.flatMap(v => v.insuranceItems).map(v => v.amountWon)) : null;
  const current = whole === null || before === null ? null : whole - before;
  if (current !== null) insuranceSuggestionWon(current);
  return { wholeWon: whole, previousWon: before, currentWon: current };
}
