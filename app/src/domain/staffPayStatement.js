import { canonicalizeJson } from "./deviceSync.js";
import { calculateSettlement } from "./staffSettlement.js";
import { buildStaffPaymentReference, buildStaffPaymentInsuranceReference, validateStaffPaymentRecord } from "./staffPaymentRecords.js";
import { STAFF_INSURANCE_DEDUCTION_LABELS } from "./staffInsuranceDeductions.js";

export const STAFF_PAY_STATEMENT_SCHEMA = "BC-STAFF-PAY-STATEMENT-PREPARATION-1";
export const staffPayStatementFail = (code, message) => { throw Object.assign(new Error(message), { code }); };
export const staffPayStatementEqual = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const fail = (message, code = "PAY_STATEMENT_FACTS_INVALID") => staffPayStatementFail(code, message);
const MAX_WON = 1_000_000_000_000;
const missing = value => value === undefined || value === null || value === "";
const money = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_WON;
const text = value => typeof value === "string" && !!value.trim() && value.length <= 160 && !/[\u0000-\u001f\u007f]/.test(value);
const object = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Reflect.ownKeys(value).every(key => typeof key === "string" && keys.includes(key));
const sum = values => {
  const total = values.reduce((a, b) => a + BigInt(b), 0n);
  if (total > BigInt(MAX_WON)) fail("항목 합계가 지급 기록의 금액 한도를 넘습니다.", "PAY_STATEMENT_AMOUNT_INVALID");
  return Number(total);
};
function named(value, keys, path, absent) {
  if (missing(value)) { absent.push(path); return null; }
  if (!object(value, keys)) fail("발급사업장과 대상 직원의 표시 정보만 입력해주세요.");
  if (missing(value.name)) { absent.push(`${path}.name`); return null; }
  if (!text(value.name) || keys.some(key => key !== "name" && Object.hasOwn(value, key) && !text(value[key])))
    fail("발급사업장과 대상 직원의 표시 정보를 확인해주세요.");
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, v.trim()]));
}
function calculation(value, amount, path, absent) {
  if (missing(value)) { absent.push(path); return null; }
  if (!value || !["fixed", "quantity", "specified"].includes(value.method)) fail("지급 항목의 실제 계산방법을 확인해주세요.");
  const keys = value.method === "fixed" ? ["method"] : value.method === "specified" ? ["method", "description"]
    : ["method", "unit", "numerator", "denominator", "unitAmountWon", "rounding"];
  if (!object(value, keys)) fail("계산방법에 관계없는 원자료나 내부 식별자를 넣지 않습니다.");
  const absentKeys = keys.filter(key => missing(value[key]));
  if (absentKeys.length) { absent.push(...absentKeys.map(key => `${path}.${key}`)); return null; }
  if (value.method === "fixed") return { method: "fixed" };
  if (value.method === "specified") {
    if (!text(value.description)) fail("실제 지급 항목의 계산 설명을 확인해주세요.");
    return { method: value.method, description: value.description.trim() };
  }
  if (!["days", "hours", "items"].includes(value.unit) || !Number.isSafeInteger(value.numerator) || value.numerator < 0
    || value.numerator > 1_000_000 || !Number.isSafeInteger(value.denominator) || value.denominator < 1 || value.denominator > 1_000_000
    || !money(value.unitAmountWon) || !["exact_won", "floor_won"].includes(value.rounding))
    fail("실제 일수·시간·수량과 단가·끝수 방법을 확인해주세요.");
  const n = BigInt(value.numerator) * BigInt(value.unitAmountWon), d = BigInt(value.denominator);
  if (amount !== null && (value.rounding === "exact_won" && n % d !== 0n || n / d !== BigInt(amount)))
    fail("명시한 계산방법과 실제 지급 항목 금액이 다릅니다.", "PAY_STATEMENT_AMOUNT_INVALID");
  return structuredClone(value);
}
function lines(value, path, absent, withCalculation = false) {
  if (missing(value)) { absent.push(path); return null; }
  if (!Array.isArray(value) || value.length > 50) fail("명세서 항목은 각 50개 이내로 입력해주세요.");
  return Array.from(value, (row, i) => {
    if (!object(row, withCalculation ? ["label", "amountWon", "calculation"] : ["label", "amountWon"]) || !text(row.label))
      fail("항목 이름과 명시한 실제 금액을 입력해주세요.");
    let amountWon = row.amountWon;
    if (missing(amountWon)) { absent.push(`${path}.${i}.amountWon`); amountWon = null; }
    else if (!money(amountWon)) fail("명세서 금액은 확인된 0 이상의 정수여야 합니다.", "PAY_STATEMENT_AMOUNT_INVALID");
    return { label: row.label.trim(), amountWon,
      ...(withCalculation ? { calculation: calculation(row.calculation, amountWon, `${path}.${i}.calculation`, absent) } : {}) };
  });
}

function componentCandidates(snapshot) {
  const t = snapshot.terms, c = snapshot.calculation, rules = snapshot.rules, basis = snapshot.basis;
  const monthlyGoal = t.monthlyNetTarget?.sourceSummary;
  const fixedCalculation = monthlyGoal ? { method: "specified",
    description: `${monthlyGoal.netTargetScope === "regular" ? "정기 월급" : "성과수당 포함 전체 월급"} 실수령 목표 ${monthlyGoal.netTargetWon}원에 맞춰 세금·공제를 반영하고 포함 수당을 뺀 세전 기본급` } : { method: "fixed" };
  const components = [{ key: "fixedPay", label: "고정급·고정보수", amountWon: c.fixedPay, calculation: fixedCalculation },
    { key: "salesIncentive", label: "판매 수당", amountWon: c.salesIncentive, calculation: { method: "specified",
      description: `저장된 판매 기준 합계 ${basis.salesAmount}원 × ${rules.salesRateBps}/10000, 원 미만 버림` } },
    { key: "careIncentive", label: "관리 수당", amountWon: c.careIncentive, calculation: rules.careMethod === "per_item"
      ? { method: "quantity", unit: "items", numerator: basis.careCount, denominator: 1, unitAmountWon: rules.careUnitWon, rounding: "exact_won" }
      : { method: "specified", description: `저장된 관리 기준 합계 ${basis.careSnapshotAmount}원 × ${rules.careRateBps}/10000, 원 미만 버림` } },
    ...t.allowances.map((row, i) => ({ key: `allowance:${i}`, label: row.label, amountWon: row.amount, calculation: null }))];
  const receipt = t.bonusSettlement;
  if (receipt) return receipt.composition.components.flatMap(component => {
    const original = components.find(row => row.key === component.componentId);
    return component.parts.filter(part => part.kind !== "paid_included").map(part => ({ label: original.label, amountWon: part.grossWon,
      calculation: part.grossWon === original.amountWon ? original.calculation : null, plannedNature: part.kind }));
  });
  // The ordinary prior-inclusion receipt has five current totals, not a current
  // allocation per component. No fixed-pay subtraction or proportional split.
  return components.filter(row => row.amountWon > 0 || row.key === "fixedPay").map(({ key: _key, ...row }) => row);
}

export function buildStaffPayStatement({ payment, sheet }, rawFacts = {}) {
  validateStaffPaymentRecord(payment);
  if (payment.status !== "recorded") fail("취소한 지급 기록은 유효한 명세서 원자료로 채택하지 않습니다.", "PAY_STATEMENT_PAYMENT_VOIDED");
  const reference = buildStaffPaymentReference(sheet), snapshot = sheet.snapshot;
  if (!staffPayStatementEqual(reference, payment.reference))
    fail("선택한 지급 기록의 원확정표가 달라졌습니다.", "PAY_STATEMENT_REFERENCE_CHANGED");
  if (!staffPayStatementEqual(calculateSettlement(snapshot.terms, snapshot.rules, snapshot.basis), snapshot.calculation))
    fail("원확정표의 항목과 저장된 계산 결과가 맞지 않습니다.", "PAY_STATEMENT_REFERENCE_CHANGED");
  if (!object(rawFacts, ["issuer", "recipient", "relationship", "earningsItems", "otherDeductionItems"])) fail("명세서 표시 사실만 입력해주세요.");
  const missingFacts = [], issuer = named(rawFacts.issuer, ["name", "registrationNumber"], "issuer", missingFacts),
    recipient = named(rawFacts.recipient, ["name", "employeeNumber"], "recipient", missingFacts);
  let relationship = rawFacts.relationship;
  if (missing(relationship) || relationship === "unknown") { relationship = "unknown"; missingFacts.push("relationship"); }
  else if (!["employee", "independent_contractor"].includes(relationship)) fail("실제 관계에 맞는 자료 성격을 확인해주세요.");
  // This fact describes the document's subject; incomeType is never used to
  // infer a labor relationship or to introduce an approval/consent procedure.
  const earningsItems = lines(rawFacts.earningsItems, "earningsItems", missingFacts, true);
  if (earningsItems && earningsItems.every(row => row.amountWon !== null) && sum(earningsItems.map(row => row.amountWon)) !== payment.facts.grossWon)
    fail("지급 항목 합계가 실제 기록된 지급 총액과 다릅니다.", "PAY_STATEMENT_AMOUNT_INVALID");
  const breakdown = payment.facts.deductionBreakdown ?? null;
  let otherDeductionItems = null;
  if (!breakdown) missingFacts.push("actualDeductionBreakdown");
  else {
    // Only a complete recorded zero says there are no other deductions. An
    // omitted legacy breakdown is not repaired from the five-money remainder.
    otherDeductionItems = !Object.hasOwn(rawFacts, "otherDeductionItems") && breakdown.otherDeductionWon === 0
      ? [] : lines(rawFacts.otherDeductionItems, "otherDeductionItems", missingFacts);
    if (otherDeductionItems && otherDeductionItems.every(row => row.amountWon !== null)
      && sum(otherDeductionItems.map(row => row.amountWon)) !== breakdown.otherDeductionWon)
      fail("기타 공제 항목 합계가 기록된 실제 기타 공제액과 다릅니다.", "PAY_STATEMENT_AMOUNT_INVALID");
  }
  const actual = { paidOn: payment.facts.paidOn,
    amounts: Object.fromEntries(["grossWon", "taxableAmountWon", "paidAmountWon", "nationalTaxWon", "localIncomeTaxWon"].map(key => [key, payment.facts[key]])),
    deductionBreakdown: breakdown ? structuredClone(breakdown) : null };
  const plannedInsurance = buildStaffPaymentInsuranceReference(sheet);
  const candidates = { status: "planned_not_actual", earningsScope: snapshot.terms.paymentComposition ? "whole_settlement" : "current_payment",
    currentEarningsAllocation: snapshot.terms.paymentComposition ? "unconfirmed" : "planned_candidate",
    earningsItems: componentCandidates(snapshot), deductionBreakdown: plannedInsurance.deductionBreakdown,
    deductionMeaning: "planned_current_deductions_not_actual", recipientName: reference.staffName };
  const deductionItems = breakdown && otherDeductionItems ? [
    { kind: "income_tax", label: "소득세", amountWon: actual.amounts.nationalTaxWon },
    { kind: "local_income_tax", label: "개인지방소득세", amountWon: actual.amounts.localIncomeTaxWon },
    ...breakdown.insuranceItems.map(row => ({ kind: "social_insurance", label: STAFF_INSURANCE_DEDUCTION_LABELS[row.insurance], ...row })),
    ...otherDeductionItems.map(row => ({ kind: "other", ...row })),
  ] : null;
  const deductionTotalWon = actual.amounts.grossWon - actual.amounts.paidAmountWon;
  if (deductionItems?.every(row => row.amountWon !== null) && sum(deductionItems.map(row => row.amountWon)) !== deductionTotalWon)
    fail("공제 항목과 실제 총액·순액의 차이가 맞지 않습니다.", "PAY_STATEMENT_AMOUNT_INVALID");
  return { schema: STAFF_PAY_STATEMENT_SCHEMA, status: missingFacts.length ? "pending" : "ready", missingFacts,
    meaning: "data_preparation_not_issuance_delivery_or_legal_certification", actual, candidates,
    // Only explicit display fields. IDs, hashes, recorder, reasons, family and
    // customer/visit bases remain in the internal source boundary, not output.
    display: { issuer, recipient, relationship, paidOn: actual.paidOn, amounts: { ...actual.amounts, deductionTotalWon },
      earningsItems, deductionItems } };
}
