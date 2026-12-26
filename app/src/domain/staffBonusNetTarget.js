import { canonicalizeJson } from "./deviceSync.js";
import { calculateStaffBonusFromPayments, replayStaffBonusCalculation } from "./staffBonusCalculation.js";
import { calculateStaffBonusWithholding } from "./staffBonusWithholding.js";
import { calculateStaffSocialInsurance, validateStaffSocialInsuranceResult } from "./staffSocialInsurance.js";
import { STAFF_INSURANCE_CODES } from "./staffInsuranceDeductions.js";
import { WAGE_TAX_ROWS } from "./staffWithholdingTable.js";

export const STAFF_BONUS_NET_TARGET_SCHEMA = "BC-STAFF-BONUS-NET-TARGET-1";
export const staffBonusNetTargetEqual = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
export const staffBonusNetTargetFail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const fail = message => staffBonusNetTargetFail("BONUS_NET_TARGET_INPUT_INVALID", message);
const MAX = 1_000_000_000_000;
const absent = value => value === undefined || value === null || value === "";
const copy = value => structuredClone(value);
function object(value, required, optional = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || required.some(key => !Object.hasOwn(value, key))
    || Reflect.ownKeys(value).some(key => ![...required, ...optional].includes(key))) fail("상여 목표와 확인한 공제 사실만 입력해주세요.");
  return value;
}
function won(value) {
  if (absent(value)) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX) fail("금액은 원 단위 정수로 입력해주세요. 미확인은 0원이 아닙니다.");
  return value;
}
function id(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value)) fail("역산할 상여 지급 ID를 확인해주세요.");
  return value;
}

// These are declared amounts of THIS payment, not calculated monthly premiums
// promoted to deductions. Unknown entries are retained individually.
export function normalizeStaffBonusNetTargetInput(input) {
  object(input, ["calculationInput", "target", "insurance", "otherDeductions"]);
  object(input.target, ["paymentId", "netTargetWon"]);
  object(input.insurance, ["coverageMonth", "deductions"], ["paymentFacts"]);
  if (!/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(input.insurance.coverageMonth ?? "") || !Array.isArray(input.insurance.deductions))
    fail("보험 적용 월과 이번 지급의 보험별 공제 사실을 확인해주세요.");
  const seen = new Set();
  const deductions = input.insurance.deductions.map(row => {
    object(row, ["insurance", "mode"], ["withoutTargetWon", "withTargetWon", "remunerationField"]);
    if (!STAFF_INSURANCE_CODES.includes(row.insurance) || seen.has(row.insurance)) fail("같은 보험을 빠짐없이 한 번씩 연결해주세요.");
    seen.add(row.insurance);
    if (["unchanged", "unknown"].includes(row.mode)) {
      object(row, ["insurance", "mode"]); return { insurance: row.insurance, mode: row.mode };
    }
    if (row.mode === "fixed") {
      object(row, ["insurance", "mode", "withoutTargetWon", "withTargetWon"]);
      return { insurance: row.insurance, mode: row.mode, withoutTargetWon: won(row.withoutTargetWon), withTargetWon: won(row.withTargetWon) };
    }
    if (row.mode === "same_payment_remuneration" && row.insurance === "employment") {
      object(row, ["insurance", "mode", "remunerationField"]);
      if (!["regularRemunerationWon", "irregularRemunerationWon"].includes(row.remunerationField)) fail("같은 이번 지급에서 상여가 포함되는 고용보험 보수 항목을 확인해주세요.");
      return { insurance: row.insurance, mode: row.mode, remunerationField: row.remunerationField };
    }
    fail("보험별로 동일 공제·명시 금액·같은 지급의 보수·미확인을 구분해주세요.");
  });
  object(input.otherDeductions, ["withoutTargetWon", "withTargetWon"]);
  return { calculationInput: copy(input.calculationInput),
    target: { paymentId: id(input.target.paymentId), netTargetWon: won(input.target.netTargetWon) },
    insurance: { coverageMonth: input.insurance.coverageMonth, deductions,
      ...(input.insurance.paymentFacts !== undefined ? { paymentFacts: copy(input.insurance.paymentFacts) } : {}) },
    otherDeductions: { withoutTargetWon: won(input.otherDeductions.withoutTargetWon), withTargetWon: won(input.otherDeductions.withTargetWon) } };
}

const gcd = (a, b) => { a = a < 0n ? -a : a; while (b) [a, b] = [b, a % b]; return a || 1n; };
const q = (n, d = 1n) => { if (d < 0n) { n = -n; d = -d; } const g = gcd(n, d); return { n: n / g, d: d / g }; };
const add = (a, b) => q(a.n * b.d + b.n * a.d, a.d * b.d);
const neg = a => q(-a.n, a.d);
const sub = (a, b) => add(a, neg(b));
const mul = (a, b) => q(a.n * b.n, a.d * b.d);
const div = (a, b) => q(a.n * b.d, a.d * b.n);
const floor = a => a.n >= 0n ? a.n / a.d : -((-a.n + a.d - 1n) / a.d);
const compare = (a, b) => a.n * b.d < b.n * a.d ? -1 : a.n * b.d > b.n * a.d ? 1 : 0;
const rawTax = tax => { const f = tax.calculation.nationalDifferenceFraction; return q(BigInt(f.numerator), BigInt(f.denominator)); };

// Only interval endpoints are described here. All family cells, child credits,
// rates, ratios, T*N-C and final rounding still come from the existing core.
// Low-table intervals are [lower, upper); >10m bands include their upper bound;
// exactly 10m is a separate point, including its discontinuity to 10m+1/N.
function intervals(basis, maximum) {
  const n = basis.periodMonthCount, k = basis.regularTaxableTotalWon + basis.bonusTaxableWon;
  const points = new Set([1, maximum + 1]);
  const point = x => { if (Number.isSafeInteger(x) && x > 1 && x <= maximum) points.add(x); };
  for (const row of WAGE_TAX_ROWS) { point(n * row[0] - k); point(n * row[1] - k); }
  point(n * 10_000_000 - k); point(n * 10_000_000 - k + 1);
  for (const upper of [14_000_000, 28_000_000, 30_000_000, 45_000_000, 87_000_000]) point(n * upper - k + 1);
  const sorted = [...points].sort((a, b) => a - b);
  return sorted.slice(0, -1).map((lo, i) => ({ lo, hi: sorted[i + 1] - 1,
    constant: k + lo <= n * 10_000_000 }));
}

function insuranceState(request, insuranceFacts, targetItem, historicalResult = null) {
  const calculation = historicalResult ?? calculateStaffSocialInsurance(insuranceFacts), missing = [], reviewReasons = [], rows = [];
  if (calculation.facts.coverageMonth !== request.insurance.coverageMonth) fail("보험 원기준과 선택한 적용 월이 다릅니다.");
  let fixedDelta = 0n, dynamic = null;
  for (const code of STAFF_INSURANCE_CODES) {
    const declaration = request.insurance.deductions.find(row => row.insurance === code), calculated = calculation.insurances[code];
    const issues = [];
    if (!declaration || declaration.mode === "unknown") issues.push(`insurance.${code}.deduction_scope`);
    if (calculated.status === "pending") {
      issues.push(...(calculated.missing ?? []).map(key => `insurance.${code}.${key}`));
      issues.push(...(calculated.unconfirmedRules ?? []).map(key => `insurance.${code}.rule.${key}`));
      if (!issues.length) issues.push(`insurance.${code}.calculation`);
    }
    if (declaration?.mode === "fixed") {
      for (const key of ["withoutTargetWon", "withTargetWon"]) if (declaration[key] === null) issues.push(`insurance.${code}.${key}`);
      if (declaration.withoutTargetWon !== null && declaration.withTargetWon !== null) {
        if (calculated.status === "not_applicable" && (declaration.withoutTargetWon || declaration.withTargetWon))
          issues.push(`insurance.${code}.not_applicable_amount_conflict`);
        fixedDelta += BigInt(declaration.withTargetWon) - BigInt(declaration.withoutTargetWon);
      }
    }
    if (declaration?.mode === "same_payment_remuneration") {
      const b = calculation.facts.employment.basis;
      if (b.type !== "payment_remuneration") issues.push("insurance.employment.payment_remuneration_basis");
      else {
        if (b.paidOn !== targetItem.paidOn) issues.push("insurance.employment.matching_target_payment_date");
        if (b[declaration.remunerationField] === null) issues.push(`insurance.employment.${declaration.remunerationField}`);
      }
      dynamic = declaration;
    }
    missing.push(...issues);
    rows.push({ insurance: code, declaration: declaration ?? null, calculation: calculated, missing: issues });
  }
  return { calculation, rows, missing, reviewReasons, fixedDelta, dynamic };
}

function calculate(sources, input, insuranceFacts, historical = null, historicalInsurance = null) {
  const request = normalizeStaffBonusNetTargetInput(input), targetId = request.target.paymentId;
  const rawItems = request.calculationInput?.sameMonthBonuses?.items;
  if (!Array.isArray(rawItems) || rawItems.filter(row => row.paymentId === targetId).length !== 1) fail("같은 달 목록에서 역산할 상여 한 건을 정확히 지정해주세요.");
  if (rawItems.find(row => row.paymentId === targetId).processing?.state !== "unprocessed")
    fail("역산 대상은 이번에 새로 지급할 미처리 상여여야 합니다. 앞선 상여는 참고 원자료로 유지합니다.");
  if (!historical && sources.records.some(row => row.status === "recorded" && row.paymentId === targetId))
    staffBonusNetTargetFail("BONUS_NET_TARGET_ALREADY_PAID", "이미 지급 기록이 있는 건을 새 상여로 역산하지 않습니다.");
  // Replay reuses only the saved forward facts and allocation references. It
  // neither reconstructs invented payment rows nor accepts an external evaluator.
  const calculateForward = facts => historical
    ? replayStaffBonusCalculation({ ...historical, inputs: facts })
    : calculateStaffBonusFromPayments(sources, facts);
  // A zero-valued item remains in the same list: IDs, dates, N, S, C and the
  // same-month set never change during the counterfactual calculation.
  const zeroInput = copy(request.calculationInput);
  zeroInput.sameMonthBonuses.items.find(row => row.paymentId === targetId).taxableWon = 0;
  const baseline = calculateForward(zeroInput), targetItem = baseline.inputs.sameMonthBonuses.items.find(row => row.paymentId === targetId);
  const insurance = insuranceState(request, insuranceFacts, targetItem, historicalInsurance);
  const missing = [...baseline.missing, ...insurance.missing], reviewReasons = [...baseline.reviewReasons];
  if (request.target.netTargetWon === null) missing.push("target.netTargetWon");
  for (const key of ["withoutTargetWon", "withTargetWon"]) if (request.otherDeductions[key] === null) missing.push(`otherDeductions.${key}`);
  const evidence = { method: "piecewise_exact_integer_search", intervalsVisited: 0, candidatesChecked: 0,
    minimalExact: false, roundingErrorBoundWon: 20, inputMaximumWon: MAX };
  const base = { schema: STAFF_BONUS_NET_TARGET_SCHEMA, storeId: sources.storeId, staffId: sources.staffId,
    target: copy(request.target), request, baseline, insurance: { baseline: insurance.calculation, items: insurance.rows },
    resultMeaning: "target_bonus_incremental_take_home_compared_with_same_bonus_at_zero",
    employerTotalCostWon: null, employerCostMeaning: "not_calculated", application: "not_applied" };
  const unresolved = (status, moreMissing = [], moreReasons = [], detail = {}) => ({ ...base, status, solution: null, calculationInput: null, calculation: null,
    missing: [...new Set([...missing, ...moreMissing])], reviewReasons: [...new Set([...reviewReasons, ...moreReasons])], searchEvidence: evidence, ...detail });
  if (missing.length || reviewReasons.length || baseline.status !== "ready")
    return unresolved(reviewReasons.length || baseline.status === "review_required" ? "review_required" : "pending");

  const employment = insurance.calculation.insurances.employment;
  const dynamicEstimate = insurance.dynamic && employment.rule.id === "kr-employment-employee-2026-r3"
    && employment.rule.paymentEstimate && employment.method === "payment_remuneration_employee_calculation"
    && employment.calculation;
  const remuneration = dynamicEstimate ? employment.calculation.remunerationWon : 0;
  const employmentAt = x => dynamicEstimate ? BigInt(remuneration + x) * 9n / 10000n * 10n : 0n;
  const baselineEmployment = dynamicEstimate ? BigInt(employment.employeeAmountWon) : 0n;
  const employmentRate = dynamicEstimate ? q(9n, 1000n) : q(0n);
  const rawBaselineEmployment = mul(q(BigInt(remuneration)), employmentRate);
  if (dynamicEstimate) evidence.roundingErrorBoundWon = 30;
  const goal = request.target.netTargetWon;
  const otherDelta = BigInt(request.otherDeductions.withTargetWon) - BigInt(request.otherDeductions.withoutTargetWon);
  const fixedDelta = insurance.fixedDelta + otherDelta;
  const forward = x => {
    const calculationInput = copy(baseline.inputs);
    calculationInput.sameMonthBonuses.items.find(row => row.paymentId === targetId).taxableWon = x;
    const calculation = calculateForward(calculationInput);
    const deltaNational = calculation.nationalTaxWon - baseline.nationalTaxWon;
    const deltaLocal = calculation.localIncomeTaxWon - baseline.localIncomeTaxWon;
    const insuranceDelta = x === 0 ? 0n : insurance.fixedDelta + employmentAt(x) - baselineEmployment, other = x === 0 ? 0n : otherDelta;
    const net = BigInt(x) - BigInt(deltaNational + deltaLocal) - insuranceDelta - other;
    if (calculation.status !== "ready" || net !== BigInt(goal))
      staffBonusNetTargetFail("BONUS_NET_TARGET_FORWARD_MISMATCH", "최종 세전 상여를 기존 계산에 넣은 실수령 차액이 목표와 다릅니다.");
    let withTarget;
    if (dynamicEstimate) {
      const facts = copy(insurance.calculation.facts);
      facts.employment.basis[insurance.dynamic.remunerationField] += x;
      withTarget = calculateStaffSocialInsurance(facts);
      const result = withTarget.insurances.employment;
      if (result.status !== "ready" || BigInt(result.employeeAmountWon) !== employmentAt(x)
        || !staffBonusNetTargetEqual(result.rule, employment.rule))
        staffBonusNetTargetFail("BONUS_NET_TARGET_FORWARD_MISMATCH", "최종 상여 보수와 고용보험 예정액을 같은 규칙으로 다시 확인해주세요.");
    }
    return { ...base, status: "ready", solution: { bonusGrossWon: x,
      additionalNationalTaxWon: deltaNational, additionalLocalIncomeTaxWon: deltaLocal,
      additionalInsuranceWon: Number(insuranceDelta), additionalOtherDeductionWon: Number(other), additionalNetWon: Number(net), differenceWon: 0 },
      calculationInput, calculation, ...(withTarget ? { insurance: { ...base.insurance, withTarget } } : {}),
      missing: [], reviewReasons: [], searchEvidence: { ...evidence, minimalExact: true } };
  };
  if (goal === 0) return forward(0);

  // Historical r1 exact-ten-won results did not determine intervening won
  // candidates. Retain that limitation during replay; only the r3 planned
  // model supplies a defined forward estimate for every integer candidate.
  if (insurance.dynamic && !dynamicEstimate)
    return unresolved("pending", ["insurance.employment.candidate_rounding_rule"]);

  const otherBonus = baseline.basis.bonusTaxableWon, n = baseline.basis.periodMonthCount, s = baseline.basis.regularTaxableTotalWon;
  const maximum = Math.min(MAX - otherBonus, MAX * n - s - otherBonus, dynamicEstimate ? MAX - remuneration : MAX);
  if (maximum < 1) return unresolved("review_required", [], ["insurance_payment_remuneration_input_limit"]);
  evidence.inputMaximumWon = maximum;
  const cache = new Map([[0, baseline.tax]]);
  const taxAt = x => {
    if (!cache.has(x)) cache.set(x, calculateStaffBonusWithholding({ ...baseline.tax.facts, bonusTaxableWon: otherBonus + x }));
    return cache.get(x);
  };
  const check = (x, lo, hi) => {
    if (x < BigInt(lo) || x > BigInt(hi)) return null;
    evidence.candidatesChecked++;
    const tax = taxAt(Number(x));
    if (tax.status !== "ready") return unresolved(tax.status, tax.missing ?? [], tax.reviewReasons ?? []);
    return x - BigInt(tax.totalTaxWon - baseline.totalTaxWon) - fixedDelta
      - (employmentAt(Number(x)) - baselineEmployment) === BigInt(goal) ? forward(Number(x)) : null;
  };
  const searchAffine = (lo, hi, netSlope, netIntercept, errorBound) => {
    if (netSlope.n <= 0n) return unresolved("review_required", [], ["tax_band_net_bound_unavailable"]);
    const lower = floor(div(sub(q(BigInt(goal - errorBound)), netIntercept), netSlope)) + 1n;
    const upper = floor(div(sub(q(BigInt(goal)), netIntercept), netSlope));
    for (let x = lower > BigInt(lo) ? lower : BigInt(lo); x <= upper && x <= BigInt(hi); x++) {
      const found = check(x, lo, hi); if (found) return found;
    }
    return null;
  };
  const constant = (lo, hi, tax) => dynamicEstimate ? searchAffine(lo, hi, sub(q(1n), employmentRate),
    sub(q(BigInt(baseline.totalTaxWon - tax.totalTaxWon) + baselineEmployment - fixedDelta), rawBaselineEmployment), 10)
    : check(BigInt(goal) + BigInt(tax.totalTaxWon - baseline.totalTaxWon) + fixedDelta, lo, hi);
  for (let { lo, hi, constant: flat } of intervals(baseline.basis, maximum)) {
    evidence.intervalsVisited++;
    let first = taxAt(lo);
    if (first.status !== "ready") return unresolved(first.status, first.missing ?? [], first.reviewReasons ?? []);
    if (flat || lo === hi) { const found = constant(lo, hi, first); if (found) return found; continue; }
    const last = taxAt(hi);
    if (last.status !== "ready") return unresolved(last.status, last.missing ?? [], last.reviewReasons ?? []);
    // The child-credit clamp and small-tax exemption can straddle a high band.
    // Split at R>=1000 before deriving its affine part; R is nondecreasing
    // within each existing high-salary band, even when net pay is not.
    if (compare(rawTax(first), q(1000n)) < 0) {
      if (compare(rawTax(last), q(1000n)) < 0) { const found = constant(lo, hi, first); if (found) return found; continue; }
      let left = lo, right = hi;
      while (left < right) { const mid = Math.floor((left + right) / 2); if (compare(rawTax(taxAt(mid)), q(1000n)) >= 0) right = mid; else left = mid + 1; }
      const found = constant(lo, left - 1, first); if (found) return found;
      lo = left; first = taxAt(lo);
    }
    if (lo === hi) { const found = constant(lo, hi, first); if (found) return found; continue; }
    const slope = div(sub(rawTax(last), rawTax(first)), q(BigInt(hi - lo)));
    const intercept = sub(rawTax(first), mul(slope, q(BigInt(lo))));
    const mid = Math.floor((lo + hi) / 2);
    if (slope.n < 0n || compare(rawTax(taxAt(mid)), add(mul(slope, q(BigInt(mid))), intercept)))
      return unresolved("review_required", [], ["tax_band_shape_changed"]);
    const netSlope = sub(sub(q(1n), mul(q(11n, 10n), slope)), employmentRate);
    const netIntercept = sub(sub(q(BigInt(baseline.totalTaxWon) + baselineEmployment - fixedDelta),
      mul(q(11n, 10n), intercept)), rawBaselineEmployment);
    // Tax contributes 0<=e<20 and the planned insurance truncation contributes
    // 0<=e<10. Search every integer in the resulting proven window (ascending
    // across tax intervals), even where a 10-won jump makes net locally fall.
    const found = searchAffine(lo, hi, netSlope, netIntercept, dynamicEstimate ? 30 : 20);
    if (found) return found;
  }
  return unresolved("review_required", [], ["no_exact_target_within_input_limits"]);
}

export function calculateStaffBonusNetTarget(sources, input, insuranceFacts) {
  return calculate(sources, input, insuranceFacts);
}

// Historical arithmetic is independent of today's profile and source rows.
// A hash alone is not a receipt: replay the saved zero-reference calculation
// before running the same exact search with its immutable rule/facts.
export function replayStaffBonusNetTarget({ request, baseline, insuranceResult }) {
  const verified = replayStaffBonusCalculation(baseline);
  if (!staffBonusNetTargetEqual(verified, baseline))
    staffBonusNetTargetFail("BONUS_NET_TARGET_RECEIPT_INVALID", "당시 상여 기준 계산과 저장한 사실이 다릅니다.");
  if (!validateStaffSocialInsuranceResult(insuranceResult))
    staffBonusNetTargetFail("BONUS_NET_TARGET_RECEIPT_INVALID", "당시 보험 규칙·입력과 계산 결과가 맞지 않습니다.");
  return calculate({ storeId: baseline.storeId, staffId: baseline.staffId, sourceHash: baseline.sourceHash }, request,
    insuranceResult.facts, baseline, copy(insuranceResult));
}
