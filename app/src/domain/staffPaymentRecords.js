import { SETTLEMENT_SCHEMA, settlementDeductionLines } from "./staffSettlement.js";
import { businessMonth } from "./businessOperations.js";
import { canonicalizeJson } from "./deviceSync.js";
import { shopDateKey } from "../shopDate.js";
import { validateStaffInsuranceDeductions } from "./staffInsuranceDeductions.js";

export const STAFF_PAYMENT_SCHEMA = "BC-STAFF-PAYMENT-RECORD-1";
export const staffPaymentFail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const fail = staffPaymentFail;
const amountKeys = ["grossWon", "paidAmountWon", "taxableAmountWon", "nationalTaxWon", "localIncomeTaxWon"];
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const id = value => typeof value === "string" && !!value.trim() && value.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(value);
const money = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000_000;
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const date = value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && value >= "1900-01-01"
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const time = value => typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));
export const staffPaymentRecordId = (storeId, intentId) => `staff-payment-record:${[storeId, intentId].map(encodeURIComponent).join(":")}`;

export function validateStaffPaymentReference(reference) {
  if (!exact(reference, ["settlementId", "storeId", "staffId", "month", "settlementRevision", "staffName", "incomeType", "amounts"])
    || ![reference.settlementId, reference.storeId, reference.staffId].every(id)
    || !Number.isSafeInteger(reference.settlementRevision) || reference.settlementRevision < 1
    || typeof reference.staffName !== "string" || !reference.staffName.trim() || reference.staffName.length > 1000
    || (reference.incomeType !== null && !["resident_monthly_salary", "resident_personal_service", "resident_regular_bonus", "resident_salary_with_bonus"].includes(reference.incomeType))
    || !exact(reference.amounts, amountKeys) || !amountKeys.every(key => reference.amounts[key] === null || money(reference.amounts[key])))
    fail("STAFF_PAYMENT_REFERENCE_INVALID", "참고 확정 정산표의 직원·월·차수와 금액을 확인해주세요.");
  businessMonth(reference.month);
  const a = reference.amounts;
  if (!money(a.grossWon) || !money(a.paidAmountWon) || a.paidAmountWon > a.grossWon
    || a.taxableAmountWon !== null && a.taxableAmountWon > a.grossWon
    || a.nationalTaxWon !== null && a.localIncomeTaxWon !== null && a.paidAmountWon + a.nationalTaxWon + a.localIncomeTaxWon > a.grossWon)
    fail("STAFF_PAYMENT_REFERENCE_INVALID", "참고 정산표의 금액 관계가 맞지 않습니다. 원문을 확인해주세요.");
  return reference;
}

// Read only the confirmed snapshot. No tax calculation from the new payment
// facts, deduction-label guessing, or unknown-to-zero fallback is performed.
export function buildStaffPaymentReference(sheet) {
  const s = sheet?.snapshot, c = s?.calculation;
  if (sheet?.kind !== "staff-settlement" || sheet.status !== "confirmed_not_paid" || !id(sheet.id)
    || !id(sheet.confirmedBy) || !time(sheet.confirmedAt) || s?.schema !== SETTLEMENT_SCHEMA
    || s.storeId !== sheet.storeId || s.staff?.id !== sheet.staffId || s.month !== sheet.month
    || !c || !Array.isArray(s.terms?.deductions) || ![c.gross, c.payable, c.deductionTotal].every(money) || c.gross - c.deductionTotal !== c.payable)
    fail("STAFF_PAYMENT_REFERENCE_INVALID", "실제 지급 기록은 정확한 확정 정산표에서 이어 작성해주세요.");
  const deductions = settlementDeductionLines(s);
  if (!deductions.every(row => money(row.amount)) || deductions.reduce((sum, row) => sum + row.amount, 0) !== c.deductionTotal)
    fail("STAFF_PAYMENT_REFERENCE_INVALID", "확정 정산표의 공제 합계와 원문이 맞지 않습니다.");
  const tax = kind => { const lines = deductions.filter(row => row.kind === kind); return lines.length ? lines.reduce((sum, row) => sum + row.amount, 0) : null; };
  if (s.terms.bonusSettlement) {
    const receipt = s.terms.bonusSettlement, t = receipt.totals;
    // A monthly sheet can include money already actually paid. Only the exact
    // remaining current scope becomes the reference for a new payment fact.
    return validateStaffPaymentReference({ settlementId: sheet.id, storeId: sheet.storeId, staffId: sheet.staffId, month: sheet.month,
      settlementRevision: sheet.revision, staffName: s.staff.name, incomeType: receipt.incomeType,
      amounts: { grossWon: t.currentGrossWon, paidAmountWon: t.currentPayableWon, taxableAmountWon: t.currentTaxableWon,
        nationalTaxWon: t.currentNationalTaxWon, localIncomeTaxWon: t.currentLocalIncomeTaxWon } });
  }
  if (s.terms.paymentComposition) return validateStaffPaymentReference({ settlementId: sheet.id, storeId: sheet.storeId, staffId: sheet.staffId,
    month: sheet.month, settlementRevision: sheet.revision, staffName: s.staff.name, incomeType: s.withholding?.facts.incomeType ?? null,
    amounts: structuredClone(s.terms.paymentComposition.current) });
  return validateStaffPaymentReference({ settlementId: sheet.id, storeId: sheet.storeId, staffId: sheet.staffId, month: sheet.month,
    settlementRevision: sheet.revision, staffName: s.staff.name, incomeType: s.withholding?.facts.incomeType ?? null,
    amounts: { grossWon: c.gross, paidAmountWon: c.payable, taxableAmountWon: s.withholding?.facts.taxableAmountWon ?? null,
      nationalTaxWon: tax("income_tax"), localIncomeTaxWon: tax("local_income_tax") } });
}

// A separate, optional import aid. This is the statement's planned CURRENT
// allocation, never proof of an actual deduction and never part of the exact
// reference schema. Only the explicit UI import copies it into editable facts.
export function buildStaffPaymentInsuranceReference(sheet) {
  const reference = buildStaffPaymentReference(sheet), snapshot = sheet.snapshot, terms = snapshot.terms;
  const unknown = { state: "unknown", deductionBreakdown: null, meaning: "planned_current_deductions_not_actual" };
  if (terms.deductions.some(v => !v.kind || v.kind === "social_insurance" && !Array.isArray(v.insuranceItems))) return unknown;
  const previous = terms.paymentComposition?.included ?? [];
  if (previous.some(v => v.breakdownState !== "complete")) return unknown;
  const key = i => `${i.insurance}:${i.coverageMonth}`, items = new Map();
  for (const v of terms.deductions.flatMap(v => v.insuranceItems ?? [])) {
    const old = items.get(key(v)); items.set(key(v), { ...v, amountWon: (old?.amountWon ?? 0) + v.amountWon });
  }
  for (const v of previous.flatMap(v => v.insuranceItems)) {
    const whole = items.get(key(v));
    if (!whole || whole.amountWon < v.amountWon) return unknown;
    whole.amountWon -= v.amountWon;
  }
  const otherDeductionWon = terms.deductions.filter(v => v.kind === "other").reduce((n, v) => n + v.amount, 0)
    - previous.reduce((n, v) => n + v.otherDeductionWon, 0);
  if (otherDeductionWon < 0 || reference.amounts.nationalTaxWon === null || reference.amounts.localIncomeTaxWon === null) return unknown;
  const deductionBreakdown = { insuranceItems: [...items.values()], otherDeductionWon };
  // Full non-tax allocation must equal current gross-net-national-local; do not
  // infer an insurance split from the five-money remainder.
  validateStaffInsuranceDeductions(deductionBreakdown, reference.amounts);
  return { state: "complete", deductionBreakdown, meaning: "planned_current_deductions_not_actual" };
}

export function validateStaffPaymentFacts(facts, { now = new Date().toISOString(), requireReason = false } = {}) {
  const hasBreakdown = !!facts && Object.hasOwn(facts, "deductionBreakdown");
  if (!exact(facts, ["paidOn", ...amountKeys, "reason", ...(hasBreakdown ? ["deductionBreakdown"] : [])]) || !date(facts.paidOn) || !shopDateKey(now) || facts.paidOn > shopDateKey(now))
    fail("STAFF_PAYMENT_DATE_INVALID", "실제로 지급한 날짜를 입력해주세요. 미래 날짜는 기록하지 않습니다.");
  if (!amountKeys.every(key => money(facts[key])))
    fail("STAFF_PAYMENT_AMOUNT_INVALID", "확인한 지급·공제 금액을 0 이상의 정수로 입력해주세요. 빈칸은 0원이 아닙니다.");
  if (facts.taxableAmountWon > facts.grossWon || facts.paidAmountWon + facts.nationalTaxWon + facts.localIncomeTaxWon > facts.grossWon)
    fail("STAFF_PAYMENT_AMOUNT_INVALID", "과세 금액 또는 실제 지급액과 두 세금의 합계가 지급 구성 합계를 넘습니다.");
  if (typeof facts.reason !== "string" || facts.reason.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(facts.reason)
    || requireReason && !facts.reason.trim())
    fail("STAFF_PAYMENT_REASON_REQUIRED", "정정·취소 또는 참고 금액과 달라지는 실제 사실의 사유를 입력해주세요.");
  return { ...facts, reason: facts.reason.trim(), ...(hasBreakdown
    ? { deductionBreakdown: validateStaffInsuranceDeductions(facts.deductionBreakdown, facts) } : {}) };
}

export const staffPaymentNeedsReason = (reference, facts) => amountKeys.some(key => reference.amounts[key] !== null && reference.amounts[key] !== facts[key]);
export const staffPaymentPaidFactsMatch = (a, b) => ["paidOn", ...amountKeys].every(key => a[key] === b[key])
  && Object.hasOwn(a, "deductionBreakdown") === Object.hasOwn(b, "deductionBreakdown")
  && (!Object.hasOwn(a, "deductionBreakdown") || same(a.deductionBreakdown, b.deductionBreakdown));

export function validateStaffPaymentRecord(row) {
  if (!exact(row, ["schema", "id", "kind", "storeId", "staffId", "month", "intentId", "expectedVersion", "reference", "facts",
    "paymentId", "revision", "previousId", "status", "recordedBy", "recordedAt"])
    || row.schema !== STAFF_PAYMENT_SCHEMA || row.kind !== "staff-payment-record" || ![row.id, row.paymentId, row.intentId, row.recordedBy].every(id)
    || row.intentId.length > 160 || !Number.isSafeInteger(row.expectedVersion) || row.expectedVersion < 0 || !Number.isSafeInteger(row.revision) || row.revision < 1
    || !["recorded", "voided"].includes(row.status) || !time(row.recordedAt)
    || row.id !== staffPaymentRecordId(row.storeId, row.intentId)
    || (row.revision === 1 ? row.previousId !== null || row.paymentId !== row.id || row.status !== "recorded" : !id(row.previousId) || row.previousId === row.id))
    fail("STAFF_PAYMENT_RECORD_INVALID", "저장된 지급 기록의 원본·정정 연결을 확인할 수 없습니다.");
  validateStaffPaymentReference(row.reference);
  if (row.reference.storeId !== row.storeId || row.reference.staffId !== row.staffId || row.reference.month !== row.month)
    fail("STAFF_PAYMENT_RECORD_INVALID", "저장된 지급 기록의 매장·직원·월이 맞지 않습니다.");
  const facts = validateStaffPaymentFacts(row.facts, { now: row.recordedAt,
    requireReason: row.revision > 1 || row.status === "voided" || staffPaymentNeedsReason(row.reference, row.facts ?? {}) });
  if (!same(facts, row.facts)) fail("STAFF_PAYMENT_RECORD_INVALID", "저장된 지급 사실의 형식이 달라졌습니다.");
  return row;
}

export function validateStaffPaymentHistory(records) {
  const chains = new Map(), versions = new Set();
  for (const row of [...records].sort((a, b) => a.revision - b.revision)) {
    validateStaffPaymentRecord(row);
    const previous = chains.get(row.paymentId);
    if (versions.has(row.expectedVersion) || row.expectedVersion >= records.length
      || (previous ? row.revision !== previous.revision + 1 || row.previousId !== previous.id
        || row.storeId !== previous.storeId || row.staffId !== previous.staffId || row.month !== previous.month
        || !same(row.reference, previous.reference)
        || row.status === "voided" && !staffPaymentPaidFactsMatch(row.facts, previous.facts) : row.revision !== 1))
      fail("STAFF_PAYMENT_RECORD_INVALID", "지급 기록의 저장 순서 또는 정정 원본이 맞지 않습니다.");
    versions.add(row.expectedVersion); chains.set(row.paymentId, row);
  }
  return chains;
}
