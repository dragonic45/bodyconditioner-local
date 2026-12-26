import { isStoreManagerActor } from "./masterStoreAccess.js";
import { assertBusinessActor, businessMonth } from "./businessOperations.js";
import { getActiveSaleRecords, getSaleBusinessDate } from "./salesAnalytics.js";
import { shopDateKey } from "../shopDate.js";
import { calculateStaffWithholding, normalizeStaffWithholdingFacts } from "./staffWithholding.js";
import { canonicalizeJson } from "./deviceSync.js";
import { validateStaffBonusSettlementReceipt, staffBonusSettlementDeductionLines } from "./staffBonusSettlement.js";
import { normalizeStaffSettlementInsuranceRow, assertStaffSettlementInsuranceDeductions } from "./staffSettlementInsurance.js";
import { validateStaffInsuranceSettlementReceipt } from "./staffInsuranceSettlement.js";
import { validateStaffPaymentComposition } from "./staffInsuranceSuggestion.js";
import { validateStaffMonthlyNetSettlementReceipt } from "./staffMonthlyNetSettlement.js";

export const SETTLEMENT_SCHEMA = "BC-STAFF-SETTLEMENT-1";
const MAX_WON = 1_000_000_000_000;
export const settlementFail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const fail = settlementFail;
export function assertSettlementActor(context) {
  const actor = assertBusinessActor(context);
  if (!isStoreManagerActor(actor) || context.edition === "headquarters") fail("SETTLEMENT_MANAGER_REQUIRED", "정산표는 해당 매장 PC에서 매장관리자가 관리합니다.");
  return actor;
}
export function settlementId(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 160 || /[\u0000-\u001f]/.test(value)) fail("SETTLEMENT_INPUT_INVALID", "정산 대상과 요청을 다시 확인해주세요.");
  return value;
}
function won(value, label, max = MAX_WON) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) fail("SETTLEMENT_AMOUNT_INVALID", `${label}을 0 이상의 정수로 입력해주세요. 빈칸은 0원이 아닙니다.`);
  return value;
}
function text(value, label, max = 160) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) fail("SETTLEMENT_INPUT_INVALID", `${label}을 입력해주세요.`);
  return value.trim();
}
const total = values => won(values.reduce((sum, value) => sum + value, 0), "합계");
const deductionKinds = ["income_tax", "local_income_tax", "social_insurance", "other"];
function deductionKind(value) {
  if (!deductionKinds.includes(value)) fail("WITHHOLDING_DEDUCTION_KIND_REQUIRED", "기존 공제가 소득세·개인지방소득세·사회보험·기타 중 어디에 해당하는지 선택해주세요.");
  return value;
}
export function normalizeSettlementRules(input = {}) {
  if (!["none", "sales", "care", "both"].includes(input.mode)) fail("SETTLEMENT_RULE_REQUIRED", "인센티브 기준을 선택해주세요. 지급하지 않으면 ‘인센티브 없음’을 선택합니다.");
  const sales = ["sales", "both"].includes(input.mode), care = ["care", "both"].includes(input.mode);
  if (care && !["per_item", "snapshot_percent"].includes(input.careMethod)) fail("SETTLEMENT_RULE_REQUIRED", "실제 관리 수당의 계산 방식을 선택해주세요.");
  return { mode: input.mode, salesRateBps: sales ? won(input.salesRateBps, "판매 수당률", 10000) : 0,
    careMethod: care ? input.careMethod : "per_item",
    careRateBps: care && input.careMethod === "snapshot_percent" ? won(input.careRateBps, "관리 수당률", 10000) : 0,
    careUnitWon: care && input.careMethod === "per_item" ? won(input.careUnitWon, "관리 1항목당 수당") : 0,
    rounding: "floor_each_basis_won" };
}
export function normalizeSettlementTerms(input = {}) {
  const lines = (value, label, isDeduction = false) => {
    if (!Array.isArray(value) || value.length > 50) fail("SETTLEMENT_INPUT_INVALID", `${label} 항목은 50개 이내로 작성해주세요.`);
    const rows = Array.from(value, row => ({ label: text(row?.label, `${label} 이름`), amount: won(row.amount, label),
      ...(isDeduction && row.kind !== undefined ? { kind: deductionKind(row.kind) } : {}),
      ...normalizeStaffSettlementInsuranceRow(isDeduction ? row : { ...row, kind: null }) }));
    if (isDeduction) assertStaffSettlementInsuranceDeductions(rows);
    return rows;
  };
  if (typeof input.useStoreRules !== "boolean") fail("SETTLEMENT_RULE_REQUIRED", "매장 기본 기준을 사용할지 선택해주세요.");
  const terms = { fixedPay: won(input.fixedPay, "고정급·고정보수"), allowances: lines(input.allowances, "추가 수당"),
    deductions: lines(input.deductions, "공제", true), useStoreRules: input.useStoreRules,
    rules: input.useStoreRules ? null : normalizeSettlementRules(input.rules),
    correctionReason: String(input.correctionReason ?? "").trim().slice(0, 1000) };
  if (input.withholding != null) terms.withholding = {
    facts: normalizeStaffWithholdingFacts(input.withholding.facts),
    basisGrossWon: won(input.withholding.basisGrossWon, "세금 계산 당시 지급 구성 합계"),
  };
  if (input.bonusSettlement != null) {
    if (input.withholding != null) fail("BONUS_SETTLEMENT_TAX_OVERLAP", "같은 지급 범위에 월급 세금과 상여 계산을 함께 적용하지 않습니다.");
    terms.bonusSettlement = structuredClone(input.bonusSettlement);
  }
  if (input.paymentComposition != null) {
    terms.paymentComposition = structuredClone(input.paymentComposition);
    validateStaffPaymentComposition(terms.paymentComposition, terms);
  }
  if (input.insurance != null) {
    terms.insurance = structuredClone(input.insurance);
    validateStaffInsuranceSettlementReceipt(terms.insurance, terms);
  }
  if (input.monthlyNetTarget != null) {
    terms.monthlyNetTarget = structuredClone(input.monthlyNetTarget);
    validateStaffMonthlyNetSettlementReceipt(terms.monthlyNetTarget, terms);
  }
  return terms;
}

function withholdingForTerms(terms, gross) {
  if (!terms.withholding) return null;
  if (terms.deductions.some(row => !["social_insurance", "other"].includes(row.kind)))
    fail("WITHHOLDING_DEDUCTION_KIND_REQUIRED", "계산 창에서 기존 공제 구분을 확인해주세요. 수동 세금과 자동 세금을 중복 차감하지 않습니다.");
  if (terms.withholding.basisGrossWon !== gross)
    fail("WITHHOLDING_GROSS_CHANGED", "세금 계산 뒤 지급 구성 합계가 달라졌습니다. 계산 창에서 과세 대상 금액을 다시 확인해주세요.");
  const receipt = calculateStaffWithholding(terms.withholding.facts);
  if (receipt.status !== "ready") fail("WITHHOLDING_FACTS_REQUIRED", "세금 계산에 필요한 항목과 적용 기준을 확인한 뒤 결과를 가져와주세요.");
  if (receipt.facts.taxableAmountWon > gross)
    fail("WITHHOLDING_TAXABLE_EXCEEDS_GROSS", "과세 대상 금액이 지급 구성 합계보다 큽니다. 금액을 다시 확인해주세요.");
  return receipt;
}

// Only explicitly classified manual tax lines are replaced. No label guessing or
// changes to saved statements; repeated imports replace this draft's tax facts.
export function applySettlementWithholding(input, { facts, basisGrossWon, deductionKinds: kinds } = {}) {
  const terms = normalizeSettlementTerms({ ...input, withholding: null });
  if (!Array.isArray(kinds) || kinds.length !== terms.deductions.length)
    fail("WITHHOLDING_DEDUCTION_KIND_REQUIRED", "계산 창에서 기존 공제마다 구분을 선택해주세요.");
  terms.deductions = terms.deductions.map((row, index) => {
    const classified = { ...row, kind: deductionKind(kinds[index]) };
    return { ...classified, ...normalizeStaffSettlementInsuranceRow(classified) };
  })
    .filter(row => row.kind !== "income_tax" && row.kind !== "local_income_tax");
  terms.withholding = { facts: normalizeStaffWithholdingFacts(facts), basisGrossWon: won(basisGrossWon, "세금 계산 당시 지급 구성 합계") };
  withholdingForTerms(terms, terms.withholding.basisGrossWon);
  return terms;
}

// Store-PC-only evidence. No customer name, chart text or current catalog price
// fallback. The performed visit and original sale date are independent bases.
export function buildSettlementBasis({ storeId, staffId, month, sales = [], visits = [], careRecords = [] }) {
  businessMonth(month); settlementId(storeId); settlementId(staffId);
  const localSales = sales.filter(row => row.storeId === storeId);
  const saleRows = getActiveSaleRecords(localSales).filter(row =>
    (row.responsibleStaffId ?? row.salesStaffId) === staffId && getSaleBusinessDate(row, localSales).startsWith(month))
    .map(row => {
      const raw = row.totals?.internalSaleAmountTotal ?? row.internalSaleAmount;
      const amount = typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 && raw <= MAX_WON ? raw : null;
      return { id: row.id, revision: row.revision ?? 0, date: getSaleBusinessDate(row, localSales), amount };
    }).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const visitById = new Map(visits.filter(row => row.storeId === storeId && !row.deletedAt).map(row => [row.id, row]));
  const careRows = [];
  const latestCare = new Map();
  for (const row of careRecords.filter(item => item.storeId === storeId && item.visitId)) {
    const old = latestCare.get(row.visitId);
    if (!old || (row.revision ?? 0) > (old.revision ?? 0) || row.revision === old.revision && String(row.updatedAt ?? "") > String(old.updatedAt ?? "")) latestCare.set(row.visitId, row);
  }
  for (const row of latestCare.values()) {
    const visit = visitById.get(row.visitId), date = visit ? shopDateKey(visit.date ?? visit.createdAt) : "";
    if (row.deletedAt || row.status !== "complete" || !visit || visit.customerId !== row.customerId || !date.startsWith(month)
      || (row.responsibleStaffId ?? row.therapistId) !== staffId) continue;
    (row.performedCareItems ?? []).forEach((item, index) => {
      const raw = item.listPriceSnapshot;
      careRows.push({ id: row.id, revision: row.revision ?? 0, visitId: row.visitId, itemIndex: index, date,
        programId: item.programId ?? "", name: item.nameSnapshot || "이름 미기록",
        amount: typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 && raw <= MAX_WON ? raw : null });
    });
  }
  careRows.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id) || a.itemIndex - b.itemIndex);
  return { sales: saleRows, care: careRows, salesAmount: total(saleRows.map(row => row.amount ?? 0)),
    salesMissing: saleRows.filter(row => row.amount === null).length, careCount: careRows.length,
    careSnapshotAmount: total(careRows.map(row => row.amount ?? 0)), careMissing: careRows.filter(row => row.amount === null).length };
}

function calculateSettlementParts(terms, rawRules, basis) {
  assertStaffSettlementInsuranceDeductions(terms.deductions);
  if (terms.insurance) validateStaffInsuranceSettlementReceipt(terms.insurance, terms);
  const rules = normalizeSettlementRules(rawRules);
  const usesSales = ["sales", "both"].includes(rules.mode), usesCare = ["care", "both"].includes(rules.mode);
  if (usesSales && basis.salesMissing) fail("SETTLEMENT_BASIS_MISSING", "금액이 없는 판매 기록이 있습니다. 원본을 확인한 뒤 계산해주세요.");
  if (usesCare && rules.careMethod === "snapshot_percent" && basis.careMissing) fail("SETTLEMENT_BASIS_MISSING", "저장 당시 기준가가 없는 관리 항목이 있습니다. 현재 가격으로 대체하지 않습니다. 원본을 확인하거나 관리 항목당 수당을 선택해주세요.");
  const percent = (amount, bps) => Number(BigInt(won(amount, "기준 금액")) * BigInt(bps) / 10000n);
  const salesIncentive = usesSales ? percent(basis.salesAmount, rules.salesRateBps) : 0;
  const careIncentive = usesCare ? rules.careMethod === "per_item"
    ? won(basis.careCount * rules.careUnitWon, "관리 수당 합계") : percent(basis.careSnapshotAmount, rules.careRateBps) : 0;
  const incentive = total([salesIncentive, careIncentive]), allowanceTotal = total(terms.allowances.map(row => row.amount)),
    manualDeductionTotal = total(terms.deductions.map(row => row.amount)), gross = total([terms.fixedPay, incentive, allowanceTotal]);
  const withholding = withholdingForTerms(terms, gross);
  if (terms.bonusSettlement) {
    const base = { fixedPay: terms.fixedPay, salesIncentive, careIncentive, incentive, allowanceTotal, gross };
    const receipt = validateStaffBonusSettlementReceipt(terms.bonusSettlement, terms, base), t = receipt.totals;
    return { calculation: { ...base, deductionTotal: t.deductionTotal, payable: t.payable,
      manualDeductionTotal: total([t.currentManualDeductionWon, t.alreadyOtherDeductionWon]),
      withholdingTotal: total([t.alreadyNationalTaxWon, t.alreadyLocalIncomeTaxWon, t.currentNationalTaxWon, t.currentLocalIncomeTaxWon]),
      taxableAmountWon: t.taxableAmountWon, alreadyPaidGrossWon: t.alreadyPaidGrossWon, alreadyPaidAmountWon: t.alreadyPaidAmountWon,
      alreadyNationalTaxWon: t.alreadyNationalTaxWon, alreadyLocalIncomeTaxWon: t.alreadyLocalIncomeTaxWon,
      currentGrossWon: t.currentGrossWon, currentTaxableWon: t.currentTaxableWon,
      currentNationalTaxWon: t.currentNationalTaxWon, currentLocalIncomeTaxWon: t.currentLocalIncomeTaxWon, currentPayableWon: t.currentPayableWon }, withholding: null };
  }
  const deductionTotal = total([manualDeductionTotal, withholding?.totalTaxWon ?? 0]);
  if (deductionTotal > gross) fail("SETTLEMENT_NEGATIVE_PAY", "공제 합계가 지급 구성 합계보다 큽니다. 입력 금액을 확인해주세요.");
  const calculation = { fixedPay: terms.fixedPay, salesIncentive, careIncentive, incentive, allowanceTotal, gross, deductionTotal, payable: gross - deductionTotal,
    ...(withholding ? { manualDeductionTotal, withholdingTotal: withholding.totalTaxWon } : {}) };
  if (terms.paymentComposition) {
    const p = validateStaffPaymentComposition(terms.paymentComposition, terms, calculation);
    if (withholding && (p.whole.nationalTaxWon !== withholding.nationalTaxWon || p.whole.localIncomeTaxWon !== withholding.localIncomeTaxWon))
      fail("INSURANCE_PAYMENT_COMPOSITION_INVALID", "표 전체 세금과 기존 지급 포함 금액이 다릅니다.");
    Object.assign(calculation, { taxableAmountWon: p.whole.taxableAmountWon, alreadyPaidGrossWon: p.previous.grossWon,
      alreadyPaidAmountWon: p.previous.paidAmountWon, alreadyNationalTaxWon: p.previous.nationalTaxWon,
      alreadyLocalIncomeTaxWon: p.previous.localIncomeTaxWon, currentGrossWon: p.current.grossWon,
      currentTaxableWon: p.current.taxableAmountWon, currentNationalTaxWon: p.current.nationalTaxWon,
      currentLocalIncomeTaxWon: p.current.localIncomeTaxWon, currentPayableWon: p.current.paidAmountWon });
  }
  if (terms.monthlyNetTarget) validateStaffMonthlyNetSettlementReceipt(terms.monthlyNetTarget, terms, calculation);
  return { calculation, withholding };
}

export function calculateSettlement(terms, rawRules, basis) {
  return calculateSettlementParts(terms, rawRules, basis).calculation;
}

export function settlementDeductionLines(snapshot) {
  const rows = snapshot.terms.deductions.map(row => ({ ...row, ...normalizeStaffSettlementInsuranceRow(row) }));
  assertStaffSettlementInsuranceDeductions(rows);
  if (snapshot.terms.monthlyNetTarget) validateStaffMonthlyNetSettlementReceipt(snapshot.terms.monthlyNetTarget, snapshot.terms, snapshot.calculation,
    { storeId: snapshot.storeId, staffId: snapshot.staff?.id, month: snapshot.month });
  if (snapshot.terms.insurance) validateStaffInsuranceSettlementReceipt(snapshot.terms.insurance, snapshot.terms,
    { storeId: snapshot.storeId, staffId: snapshot.staff?.id, month: snapshot.month });
  if (snapshot.terms.paymentComposition) {
    if (!snapshot.terms.insurance?.entries?.some(v => v.suggestion))
      fail("INSURANCE_PAYMENT_COMPOSITION_INVALID", "현재 지급 구성에 연결한 보험·원지급 근거가 없습니다.");
    validateStaffPaymentComposition(snapshot.terms.paymentComposition, snapshot.terms, snapshot.calculation,
      { storeId: snapshot.storeId, staffId: snapshot.staff?.id, month: snapshot.month });
    if (canonicalizeJson(calculateSettlement(snapshot.terms, snapshot.rules, snapshot.basis)) !== canonicalizeJson(snapshot.calculation))
      fail("INSURANCE_PAYMENT_COMPOSITION_INVALID", "기지급·이번 지급의 확정 계산이 바뀌었습니다.");
  }
  if (snapshot.terms.bonusSettlement) {
    const receipt = snapshot.terms.bonusSettlement;
    if (snapshot.withholding || receipt.storeId !== snapshot.storeId || receipt.staffId !== snapshot.staff?.id || receipt.month !== snapshot.month)
      fail("BONUS_SETTLEMENT_SNAPSHOT_INVALID", "상여 정산의 대상·기간·계산 종류가 맞지 않습니다.");
    const expected = calculateSettlement(snapshot.terms, snapshot.rules, snapshot.basis);
    if (canonicalizeJson(expected) !== canonicalizeJson(snapshot.calculation))
      fail("BONUS_SETTLEMENT_SNAPSHOT_INVALID", "상여 정산의 월 전체·이번 지급 계산이 맞지 않습니다.");
    return [...rows, ...staffBonusSettlementDeductionLines(receipt)];
  }
  if (!snapshot.terms.withholding) {
    if (snapshot.withholding) fail("WITHHOLDING_SNAPSHOT_INVALID", "확정 정산표의 세금 계산 근거를 확인해주세요.");
    return rows;
  }
  const expected = withholdingForTerms(snapshot.terms, snapshot.calculation.gross), receipt = snapshot.withholding;
  if (!receipt || receipt.schema !== expected.schema || receipt.status !== "ready" || receipt.rule?.id !== expected.rule.id
    || Object.keys(expected.facts).some(key => receipt.facts?.[key] !== expected.facts[key])
    || ["nationalTaxWon", "localIncomeTaxWon", "totalTaxWon"].some(key => receipt[key] !== expected[key]))
    fail("WITHHOLDING_SNAPSHOT_INVALID", "확정 정산표의 세금과 계산 근거가 맞지 않습니다. 원문을 확인해주세요.");
  return [...rows, { label: "소득세 (자동 계산)", amount: receipt.nationalTaxWon, kind: "income_tax" },
    { label: "개인지방소득세 (자동 계산)", amount: receipt.localIncomeTaxWon, kind: "local_income_tax" }];
}

export function prepareSettlementSnapshot(input, sources, actor) {
  const month = businessMonth(input.month), staffId = settlementId(input.staffId);
  const staff = sources.staff.find(row => row.id === staffId && row.storeId === actor.storeId);
  if (!staff) fail("SETTLEMENT_STAFF_MISSING", "현재 매장의 관리사를 선택해주세요. 다른 직원의 실적을 대신 사용하지 않습니다.");
  const terms = normalizeSettlementTerms(input.terms);
  const rules = terms.useStoreRules ? sources.storeRules?.rules : terms.rules;
  if (!rules) fail("SETTLEMENT_RULE_REQUIRED", "매장 기본 기준을 먼저 저장하거나 이 관리사의 기준을 직접 선택해주세요.");
  const basis = buildSettlementBasis({ ...sources, storeId: actor.storeId, staffId, month });
  const { calculation, withholding } = calculateSettlementParts(terms, rules, basis);
  if (terms.paymentComposition && !terms.insurance?.entries?.some(v => v.suggestion))
    fail("INSURANCE_PAYMENT_COMPOSITION_INVALID", "지급 원기록과 보험 제안을 함께 다시 준비해주세요.");
  if (terms.insurance) validateStaffInsuranceSettlementReceipt(terms.insurance, terms, { storeId: actor.storeId, staffId, month });
  if (terms.paymentComposition) validateStaffPaymentComposition(terms.paymentComposition, terms, calculation, { storeId: actor.storeId, staffId, month });
  if (terms.bonusSettlement && (terms.bonusSettlement.storeId !== actor.storeId || terms.bonusSettlement.staffId !== staffId || terms.bonusSettlement.month !== month))
    fail("BONUS_SETTLEMENT_SCOPE_INVALID", "상여 계산과 정산표의 직원·매장·월이 다릅니다.");
  if (terms.monthlyNetTarget) validateStaffMonthlyNetSettlementReceipt(terms.monthlyNetTarget, terms, calculation, { storeId: actor.storeId, staffId, month });
  return { schema: SETTLEMENT_SCHEMA, storeId: actor.storeId, month, staff: { id: staffId, name: staff.displayName || staff.name || "이름 미등록" },
    terms, rules: normalizeSettlementRules(rules), ruleOrigin: terms.useStoreRules ? { id: sources.storeRules.id, revision: sources.storeRules.revision } : null,
    basis, calculation, ...(withholding ? { withholding } : {}) };
}
