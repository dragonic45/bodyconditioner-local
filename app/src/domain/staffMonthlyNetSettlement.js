import { canonicalizeJson } from "./deviceSync.js";
import { businessMonth } from "./businessOperations.js";
import { calculateStaffMonthlyNetTarget, normalizeStaffMonthlyNetTargetInput, validateStaffMonthlyNetTargetResult, staffMonthlyEmploymentAt } from "./staffMonthlyNetTarget.js";
import { calculateStaffWithholding, normalizeStaffWithholdingFacts } from "./staffWithholding.js";
import { normalizeSettlementTerms, normalizeSettlementRules, calculateSettlement, applySettlementWithholding, settlementId } from "./staffSettlement.js";
import { replaceStaffSettlementInsuranceItems } from "./staffSettlementInsurance.js";

export const STAFF_MONTHLY_NET_SETTLEMENT_SCHEMA = "BC-STAFF-MONTHLY-NET-SETTLEMENT-1";
export const monthlyNetSame = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
export const monthlyNetFail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const copy = value => structuredClone(value);
const has = (value, key) => Object.hasOwn(value, key);
const kinds = ["income_tax", "local_income_tax", "social_insurance", "other"];
const scopes = ["regular", "whole_month"];
const absent = value => value === undefined || value === null || value === "";
const fail = message => monthlyNetFail("MONTHLY_NET_SETTLEMENT_INVALID", message);
function amount(value, missing = false) {
  if (missing && absent(value)) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000_000) fail("월급 구성·공제 금액을 확인해주세요. 미입력은 0원이 아닙니다.");
  return value;
}
function sum(values) { return amount(Number(values.reduce((n, v) => n + BigInt(amount(v)), 0n))); }
function exact(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Reflect.ownKeys(value).length === keys.length && keys.every(key => has(value, key));
}
function choices(value, allowed) {
  if (absent(value)) return null;
  if (!Array.isArray(value) || value.length > 50) fail("현재 항목별 구분을 같은 순서로 확인해주세요.");
  return Array.from(value, item => {
    if (absent(item)) return null;
    if (!allowed.includes(item)) fail("항목별 구분을 확인해주세요.");
    return item;
  });
}
export function normalizeStaffMonthlyNetSettlementRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("현재 직원·월급 입력을 확인해주세요.");
  const allowed = ["staffId", "month", "expectedRevision", "expectedDraftRevision", "terms", "expectedProfile", "taxDate",
    "nonTaxableWon", "excludedNonTaxableWon", "allowanceScopes", "deductionKinds", "insuranceDeduction", "otherDeductionWon", "paymentSituation"];
  if (Object.keys(input).some(key => !allowed.includes(key))) fail("월급 역산에는 명시된 기준과 금액 사실만 전달해주세요.");
  const expectedProfile = input.expectedProfile == null ? null : copy(input.expectedProfile);
  if (input.insuranceDeduction?.paymentRemuneration) fail("실제 기지급 보수·보험액은 현재 원기록에서 연결합니다. 서비스 내부 연결값을 직접 전달하지 않습니다.");
  if (expectedProfile && (!exact(expectedProfile, ["profileId", "profileRevision", "sourceHash"])
    || expectedProfile.profileId !== null && typeof expectedProfile.profileId !== "string"
    || expectedProfile.profileRevision !== null && (!Number.isSafeInteger(expectedProfile.profileRevision) || expectedProfile.profileRevision < 1)
    || !/^[a-f0-9]{64}$/.test(expectedProfile.sourceHash))) fail("화면에 표시한 직원 기준의 원본 버전을 확인해주세요.");
  for (const key of ["expectedRevision", "expectedDraftRevision"])
    if (!Number.isSafeInteger(input[key]) || input[key] < 0) fail("현재 정산표·초안 버전을 확인해주세요.");
  const taxDate = absent(input.taxDate) ? null : input.taxDate;
  normalizeStaffWithholdingFacts({ incomeType: "resident_personal_service", paidOn: taxDate });
  return { staffId: settlementId(input.staffId), month: businessMonth(input.month), expectedRevision: input.expectedRevision,
    expectedDraftRevision: input.expectedDraftRevision, terms: copy(input.terms), expectedProfile, taxDate,
    nonTaxableWon: amount(input.nonTaxableWon, true), excludedNonTaxableWon: amount(input.excludedNonTaxableWon, true),
    allowanceScopes: choices(input.allowanceScopes, ["regular", "performance"]), deductionKinds: choices(input.deductionKinds, kinds),
    ...(has(input, "insuranceDeduction") && input.insuranceDeduction !== undefined
      ? { insuranceDeduction: normalizeStaffMonthlyNetTargetInput({ insuranceDeduction: input.insuranceDeduction }).insuranceDeduction } : {}),
    ...(has(input, "otherDeductionWon") && input.otherDeductionWon !== undefined ? { otherDeductionWon: amount(input.otherDeductionWon, true) } : {}),
    ...(has(input, "paymentSituation") && input.paymentSituation !== undefined ? { paymentSituation: copy(input.paymentSituation) } : {}) };
}

export function staffMonthlyNetTaxFacts(payrollBasis, taxDate) {
  const facts = payrollBasis?.withholding ?? {}, incomeType = facts.incomeType ?? null;
  const result = normalizeStaffWithholdingFacts({ ...facts, incomeType, taxableAmountWon: 0,
    ...(incomeType === "resident_personal_service" ? { paidOn: taxDate } : { withheldOn: taxDate }) });
  delete result.taxableAmountWon;
  return result;
}

// Zero is only the additive identity when measuring preserved earnings. It is
// never returned as an unknown current fixed pay or prepared as a saved sheet.
export function staffMonthlyNetEarnings(rawTerms, rules, basis, scope, allowanceScopes) {
  const currentFixedPayWon = amount(rawTerms?.fixedPay, true);
  const terms = normalizeSettlementTerms({ ...rawTerms, fixedPay: currentFixedPayWon ?? 0,
    monthlyNetTarget: null, withholding: null, insurance: null, paymentComposition: null, bonusSettlement: null });
  const normalRules = normalizeSettlementRules(rules);
  const missing = [];
  if (scope === "regular") terms.allowances.forEach((_, index) => {
    if (!allowanceScopes?.[index]) missing.push(`allowanceScopes.${index}`);
  });
  if (allowanceScopes && scope === "regular" && allowanceScopes.length !== terms.allowances.length)
    fail("수당 목록이 바뀌었습니다. 현재 목록의 구분을 다시 확인해주세요.");
  let calculation = null;
  try { calculation = calculateSettlement({ ...terms, fixedPay: 0, deductions: [] }, normalRules, basis); }
  catch (error) {
    if (error?.code !== "SETTLEMENT_BASIS_MISSING") throw error;
    missing.push("earnings.sourceAmounts");
  }
  const classified = scopes.includes(scope) && !missing.some(v => v.startsWith("allowanceScopes."));
  const includedAllowanceWon = classified ? sum(terms.allowances.filter((_, i) => scope === "whole_month" || allowanceScopes[i] === "regular").map(v => v.amount)) : null;
  const excludedAllowanceWon = includedAllowanceWon === null ? null : sum(terms.allowances.map(v => v.amount)) - includedAllowanceWon;
  return { terms, rules: normalRules, calculation, missing, summary: { currentFixedPayWon, allowances: copy(terms.allowances),
    salesIncentiveWon: calculation?.salesIncentive ?? null, careIncentiveWon: calculation?.careIncentive ?? null,
    incentiveWon: calculation?.incentive ?? null, includedAllowanceWon, excludedAllowanceWon,
    includedIncentiveWon: !scopes.includes(scope) || !calculation ? null : scope === "whole_month" ? calculation.incentive : 0,
    excludedIncentiveWon: !scopes.includes(scope) || !calculation ? null : scope === "regular" ? calculation.incentive : 0 } };
}

export function deriveStaffMonthlyNetSettlement(request, summary, terms) {
  const missing = [], reviewReasons = [];
  const excludedGross = summary.excludedAllowanceWon === null || summary.excludedIncentiveWon === null
    ? null : sum([summary.excludedAllowanceWon, summary.excludedIncentiveWon]);
  const excludedNonTaxableWon = excludedGross === 0 ? 0 : request.excludedNonTaxableWon;
  if (excludedGross !== null && excludedGross > 0 && excludedNonTaxableWon === null) missing.push("excludedNonTaxableWon");
  if (excludedNonTaxableWon !== null && excludedGross !== null && excludedNonTaxableWon > excludedGross)
    reviewReasons.push("excluded_non_taxable_exceeds_excluded_earnings");
  const dynamic = summary.insurance.dynamicInput ?? null;
  const calculation = calculateStaffMonthlyNetTarget({ netTargetWon: summary.netTargetWon, nonTaxableWon: request.nonTaxableWon,
    insuranceDeduction: dynamic ?? (summary.insurance.state === "ready" ? { mode: "confirmed_planned_amount", amountWon: summary.insurance.amountWon }
      : request.insuranceDeduction ?? { mode: "unknown" }), otherDeductionWon: summary.otherDeductionWon, taxFacts: summary.taxFacts });
  missing.push(...calculation.missing);
  reviewReasons.push(...calculation.reviewReasons, ...calculation.unconfirmedRules);
  if (calculation.status !== "ready" || missing.length || reviewReasons.length || excludedGross === null
    || summary.includedAllowanceWon === null || summary.includedIncentiveWon === null)
    return { status: reviewReasons.length && calculation.status !== "pending" ? "review_required" : "pending", missing, reviewReasons, calculation, comparison: null, terms: null };
  const proposedFixedPayWon = calculation.solution.grossWon - summary.includedAllowanceWon - summary.includedIncentiveWon;
  if (proposedFixedPayWon < 0) return { status: "review_required", missing: [], reviewReasons: ["negative_fixed_pay_required"], calculation, comparison: null, terms: null };
  const wholeGross = sum([calculation.solution.grossWon, excludedGross]);
  const wholeNonTaxable = sum([request.nonTaxableWon, excludedNonTaxableWon]);
  const facts = { ...summary.taxFacts, taxableAmountWon: wholeGross - wholeNonTaxable };
  const tax = calculateStaffWithholding(facts);
  if (tax.status !== "ready") return { status: "pending", missing: tax.missing.map(v => `wholeTax.${v}`), reviewReasons: [], calculation, comparison: null, terms: null };
  const wholeEmployment = dynamic ? staffMonthlyEmploymentAt(dynamic, facts.taxableAmountWon) : null;
  const wholeInsuranceWon = dynamic ? sum([dynamic.knownAmountWon, wholeEmployment.amountWon]) : summary.insurance.amountWon;
  const adoptedTerms = dynamic ? { ...terms, deductions: replaceStaffSettlementInsuranceItems(terms.deductions,
    { expectedDeductions: terms.deductions, items: [{ insurance: "employment", coverageMonth: summary.month,
      amountWon: sum([wholeEmployment.amountWon, wholeEmployment.priorEmploymentWon]) }] }) } : terms;
  const wholeNet = wholeGross - tax.totalTaxWon - wholeInsuranceWon - summary.otherDeductionWon;
  if (wholeNet < 0) return { status: "review_required", missing: [], reviewReasons: ["negative_whole_net_required"], calculation, comparison: null, terms: null };
  const adopted = applySettlementWithholding({ ...adoptedTerms, fixedPay: proposedFixedPayWon },
    { facts, basisGrossWon: wholeGross, deductionKinds: adoptedTerms.deductions.map(v => v.kind) });
  return { status: "ready", missing: [], reviewReasons: [], calculation, terms: adopted,
    ...(dynamic ? { insurance: { ...summary.insurance, amountWon: wholeInsuranceWon,
      wholeEmployment, targetEmployment: calculation.employment } } : {}),
    comparison: { currentFixedPayWon: summary.currentFixedPayWon, proposedFixedPayWon,
      fixedPayDifferenceWon: summary.currentFixedPayWon === null ? null : proposedFixedPayWon - summary.currentFixedPayWon,
      targetScopeNetWon: calculation.solution.netWon, wholeMonthNetWon: wholeNet, wholeMonthGrossWon: wholeGross,
      wholeMonthTaxableWon: facts.taxableAmountWon, nationalTaxWon: tax.nationalTaxWon, localIncomeTaxWon: tax.localIncomeTaxWon,
      insuranceWon: wholeInsuranceWon, otherDeductionWon: summary.otherDeductionWon, payment: null,
      ...(dynamic ? { targetEmploymentWon: sum([calculation.employment.amountWon, wholeEmployment.priorEmploymentWon]),
        wholeEmploymentWon: sum([wholeEmployment.amountWon, wholeEmployment.priorEmploymentWon]), currentEmploymentWon: wholeEmployment.amountWon,
        employment: { targetPaymentFacts: copy(calculation.employment.paymentFacts), wholePaymentFacts: copy(wholeEmployment.paymentFacts),
          priorRegularTaxableWon: wholeEmployment.priorRegularTaxableWon, priorEmploymentWon: wholeEmployment.priorEmploymentWon } } : {}) } };
}

export function buildStaffMonthlyNetSettlementReceipt(target, request, sourceSummary, calculation, snapshot, sourceHashes) {
  const { staffId, month, expectedRevision, expectedDraftRevision, terms, ...facts } = request;
  // The reopening facts refer to the final current row order after replacing
  // explicitly classified manual tax rows, not to removed historical tax rows.
  facts.deductionKinds = snapshot.terms.deductions.map(v => v.kind);
  const receipt = { schema: STAFF_MONTHLY_NET_SETTLEMENT_SCHEMA, ...target, request: facts, sourceSummary: copy(sourceSummary),
    calculation: copy(calculation), components: { allowances: copy(snapshot.terms.allowances),
      salesIncentive: snapshot.calculation.salesIncentive, careIncentive: snapshot.calculation.careIncentive },
    deductions: copy(snapshot.terms.deductions), ...sourceHashes, meaning: "planned_fixed_pay_from_explicit_net_scope_not_paid" };
  return validateStaffMonthlyNetSettlementReceipt(receipt, snapshot.terms, snapshot.calculation, target);
}

export function validateStaffMonthlyNetSettlementReceipt(receipt, terms, calculation = null, target = null) {
  if (!exact(receipt, ["schema", "storeId", "staffId", "month", "request", "sourceSummary", "calculation", "components", "deductions", "earningsSourceHash", "paymentSourceHash", "meaning"])
    || receipt.schema !== STAFF_MONTHLY_NET_SETTLEMENT_SCHEMA || receipt.meaning !== "planned_fixed_pay_from_explicit_net_scope_not_paid"
    || terms.bonusSettlement || target && ["storeId", "staffId", "month"].some(k => target[k] !== receipt[k])
    || !/^[a-f0-9]{64}$/.test(receipt.earningsSourceHash) || !/^[a-f0-9]{64}$/.test(receipt.paymentSourceHash)
    || !validateStaffMonthlyNetTargetResult(receipt.calculation)) fail("월급 실수령 근거의 대상·원 계산을 확인해주세요.");
  settlementId(receipt.storeId); settlementId(receipt.staffId); businessMonth(receipt.month);
  const s = receipt.sourceSummary, r = receipt.request, core = receipt.calculation;
  if (core.status !== "ready" || s.storeId !== receipt.storeId || s.staffId !== receipt.staffId || s.month !== receipt.month
    || !scopes.includes(s.netTargetScope) || s.netTargetWon !== core.input.netTargetWon
    || !monthlyNetSame(s.taxFacts, core.input.taxFacts) || r.nonTaxableWon !== core.input.nonTaxableWon
    || !monthlyNetSame(r.expectedProfile, s.profile) || !monthlyNetSame(receipt.components.allowances, terms.allowances)
    || !monthlyNetSame(receipt.deductions, terms.deductions)) fail("당시 목표·수당·공제 구성과 원 계산이 다릅니다.");
  const fakeBasis = { salesMissing: 0, careMissing: 0, salesAmount: 0, careCount: 0, careSnapshotAmount: 0 };
  const e = staffMonthlyNetEarnings({ ...terms, fixedPay: s.currentFixedPayWon }, { mode: "none" }, fakeBasis, s.netTargetScope, r.allowanceScopes);
  const sales = amount(receipt.components.salesIncentive), care = amount(receipt.components.careIncentive), incentive = sum([sales, care]);
  Object.assign(e.summary, { salesIncentiveWon: sales, careIncentiveWon: care, incentiveWon: incentive,
    includedIncentiveWon: s.netTargetScope === "whole_month" ? incentive : 0, excludedIncentiveWon: s.netTargetScope === "regular" ? incentive : 0 });
  if (e.missing.length || Object.keys(e.summary).some(key => !monthlyNetSame(e.summary[key], s[key]))) fail("당시 목표 범위와 유지한 수당 구성이 다릅니다.");
  const insurance = sum(terms.deductions.filter(v => v.kind === "social_insurance").map(v => v.amount));
  const other = sum(terms.deductions.filter(v => v.kind === "other").map(v => v.amount));
  if (terms.deductions.some(v => !["social_insurance", "other"].includes(v.kind))
    || s.insurance.state !== "ready" || s.insurance.amountWon !== insurance || s.otherDeductionWon !== other
    || (!s.insurance.dynamicInput && core.input.insuranceDeduction.amountWon !== insurance) || core.input.otherDeductionWon !== other) fail("확정된 예정 공제와 목표 계산의 금액이 다릅니다.");
  if (s.insurance.dynamicInput && (!monthlyNetSame(s.insurance.dynamicInput, core.input.insuranceDeduction)
    || r.insuranceDeduction?.mode !== "dynamic_payment_remuneration" || r.insuranceDeduction.remunerationScope !== "same_taxable_regular_payment"
    || s.insurance.dynamicInput.irregularRelation !== r.insuranceDeduction.irregularRelation)) fail("동적 고용보험의 같은 지급범위 선언과 당시 계산이 다릅니다.");
  const derived = deriveStaffMonthlyNetSettlement(r, s, { ...terms, monthlyNetTarget: null, insurance: null, paymentComposition: null, withholding: null });
  if (derived.status !== "ready" || !monthlyNetSame(derived.calculation, core) || terms.fixedPay !== derived.comparison.proposedFixedPayWon
    || !monthlyNetSame(terms.withholding, derived.terms.withholding)) fail("월급 실수령 목표의 기본급·전체 세금 재현이 맞지 않습니다.");
  if (s.insurance.dynamicInput) {
    const itemSum = terms.deductions.flatMap(v => v.insuranceItems ?? []).filter(v => v.insurance === "employment" && v.coverageMonth === receipt.month).reduce((n, v) => n + v.amountWon, 0);
    const entry = terms.insurance?.entries.find(v => v.coverageMonth === receipt.month && v.items.some(i => i.insurance === "employment"));
    if (!monthlyNetSame(s.insurance.wholeEmployment, derived.insurance.wholeEmployment)
      || !monthlyNetSame(s.insurance.targetEmployment, core.employment) || itemSum !== derived.comparison.wholeEmploymentWon
      || !entry || entry.result.insurances.employment.employeeAmountWon !== derived.comparison.currentEmploymentWon
      || !monthlyNetSame(entry.paymentFacts, derived.comparison.employment.wholePaymentFacts)) fail("정기 목표와 표 전체·이번 지급 고용보험의 당시 근거가 맞지 않습니다.");
  }
  if (calculation && (calculation.salesIncentive !== sales || calculation.careIncentive !== care
    || calculation.gross !== derived.comparison.wholeMonthGrossWon || calculation.payable !== derived.comparison.wholeMonthNetWon))
    fail("성과 자료 또는 정산 합계가 바뀌었습니다. 월급을 다시 계산해주세요.");
  return receipt;
}
