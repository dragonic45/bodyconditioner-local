import { canonicalizeJson } from "./deviceSync.js";
import { STAFF_EMPLOYMENT_RULES_R3 } from "./staffSocialInsuranceRules.js";
import {
  calculateStaffWithholding,
  finalizeStaffWithholdingTaxes,
  normalizeStaffWithholdingFacts,
  prepareMonthlyWageTaxBasis,
} from "./staffWithholding.js";

export const STAFF_MONTHLY_NET_TARGET_SCHEMA = "BC-STAFF-MONTHLY-NET-TARGET-1";
const MAX_TAXABLE_WON = 1_000_000_000_000;
const TEN_MILLION = 10_000_000;
const absent = value => value === undefined || value === null || value === "";
const fail = message => { throw Object.assign(new Error(message), { code: "MONTHLY_NET_TARGET_INPUT_INVALID" }); };

function object(value, allowed, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    || Object.getOwnPropertySymbols(value).length || Object.keys(value).some(key => !allowed.includes(key)))
    fail(`${label}에는 확인된 계산 사실만 입력해주세요.`);
  return value;
}
function won(value, label) {
  if (absent(value)) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_TAXABLE_WON)
    fail(`${label}은 계산 범위 안의 0원 이상 정수로 입력해주세요. 빈칸은 0원이 아닙니다.`);
  return value === 0 ? 0 : value;
}
function insurance(value) {
  if (absent(value)) return { mode: "unknown" };
  object(value, ["mode", "amountWon", "knownAmountWon", "remunerationScope", "irregularRelation", "paymentRemuneration"], "보험 예정 공제");
  const mode = absent(value.mode) ? "unknown" : value.mode;
  if (mode === "confirmed_planned_amount") {
    object(value, ["mode", "amountWon"], "확인된 보험 예정 공제");
    return { mode, amountWon: won(value.amountWon, "보험 예정 공제액") };
  }
  if (mode === "dynamic_payment_remuneration") {
    object(value, ["mode", "knownAmountWon", "remunerationScope", "irregularRelation", "paymentRemuneration"], "지급 보수에 따라 달라지는 보험 예정 공제");
    const result = { mode, knownAmountWon: won(value.knownAmountWon, "확인된 보험 예정 공제 소계") };
    for (const [key, allowed] of [["remunerationScope", ["same_taxable_regular_payment", "unknown"]],
      ["irregularRelation", ["outside_current_payroll", "unknown"]]]) if (Object.hasOwn(value, key)) {
      if (!absent(value[key]) && !allowed.includes(value[key])) fail("같은 정기 지급·부정기 보수의 실제 범위를 확인해주세요.");
      result[key] = absent(value[key]) ? "unknown" : value[key];
    }
    if (Object.hasOwn(value, "paymentRemuneration")) {
      const p = object(value.paymentRemuneration, ["coverageMonth", "paidOn", "previousRegularPaidOn", "irregularScope",
        "irregularRemunerationWon", "priorRegularTaxableWon", "priorEmploymentWon"], "지급 보수 연결");
      for (const key of ["paidOn", "previousRegularPaidOn"]) if (!absent(p[key]))
        normalizeStaffWithholdingFacts({ incomeType: "resident_personal_service", paidOn: p[key] });
      if (!absent(p.coverageMonth) && (typeof p.coverageMonth !== "string" || !/^2026-(0[1-9]|1[0-2])$/.test(p.coverageMonth))) fail("확인된 고용보험 규칙의 적용 월을 확인해주세요.");
      if (!absent(p.irregularScope) && !["complete_since_previous_regular_payment", "unknown"].includes(p.irregularScope)) fail("부정기 보수 범위를 확인해주세요.");
      if (p.paidOn && p.previousRegularPaidOn && p.previousRegularPaidOn >= p.paidOn) fail("직전 정기 지급일은 이번 지급일보다 앞이어야 합니다.");
      result.paymentRemuneration = { coverageMonth: absent(p.coverageMonth) ? null : p.coverageMonth, paidOn: absent(p.paidOn) ? null : p.paidOn,
        previousRegularPaidOn: absent(p.previousRegularPaidOn) ? null : p.previousRegularPaidOn, irregularScope: absent(p.irregularScope) ? "unknown" : p.irregularScope,
        ...Object.fromEntries(["irregularRemunerationWon", "priorRegularTaxableWon", "priorEmploymentWon"].map(k => [k, won(p[k], "지급 보수·실제 기공제액")])) };
    }
    return result;
  }
  if (mode === "unknown") {
    object(value, ["mode"], "미확인 보험 예정 공제");
    return { mode };
  }
  fail("보험 예정 공제액의 확인 상태를 선택해주세요.");
}

// These are a caller's explicit calculation facts, not a worker classification,
// an insurance assessment, or an instruction to change any settlement item.
export function normalizeStaffMonthlyNetTargetInput(input = {}) {
  object(input, ["netTargetWon", "nonTaxableWon", "insuranceDeduction", "otherDeductionWon", "taxFacts"], "실수령 역산");
  const rawTax = absent(input.taxFacts) ? {} : input.taxFacts;
  object(rawTax, ["incomeType", "withheldOn", "paidOn", "familyCount", "childCount", "withholdingPercent"], "세금 사실");
  const taxFacts = normalizeStaffWithholdingFacts({ ...rawTax, taxableAmountWon: 0 });
  delete taxFacts.taxableAmountWon;
  object(rawTax, Object.keys(taxFacts), "선택한 소득 구분의 세금 사실");
  return {
    netTargetWon: won(input.netTargetWon, "목표 실수령액"),
    nonTaxableWon: won(input.nonTaxableWon, "비과세액"),
    insuranceDeduction: insurance(input.insuranceDeduction),
    otherDeductionWon: won(input.otherDeductionWon, "기타 공제액"),
    taxFacts,
  };
}

const gcd = (a, b) => {
  a = a < 0n ? -a : a; b = b < 0n ? -b : b;
  while (b) [a, b] = [b, a % b];
  return a || 1n;
};
const q = (n, d = 1n) => {
  if (d < 0n) { n = -n; d = -d; }
  const divisor = gcd(n, d);
  return { n: n / divisor, d: d / divisor };
};
const add = (a, b) => q(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a, b) => q(a.n * b.d - b.n * a.d, a.d * b.d);
const mul = (a, b) => q(a.n * b.n, a.d * b.d);
const div = (a, b) => q(a.n * b.d, a.d * b.n);
const compare = (a, b) => a.n * b.d < b.n * a.d ? -1 : a.n * b.d > b.n * a.d ? 1 : 0;
const floor = a => a.n >= 0n ? a.n / a.d : -((-a.n + a.d - 1n) / a.d);
const rationalTax = basis => q(BigInt(basis.nationalTaxFraction.numerator), BigInt(basis.nationalTaxFraction.denominator));
function unconfirmedRule(reason) {
  throw Object.assign(new Error("기존 정방향 산식의 해당 구간을 확인해야 합니다."), { code: "MONTHLY_NET_TARGET_RULE_UNCONFIRMED", reason });
}

function solve(input, evidence, initialTax) {
  const monthly = input.taxFacts.incomeType === "resident_monthly_salary";
  const target = BigInt(input.netTargetWon), nonTaxable = BigInt(input.nonTaxableWon);
  const dynamic = input.insuranceDeduction.mode === "dynamic_payment_remuneration";
  const p = input.insuranceDeduction.paymentRemuneration;
  const fixedInsuranceWon = dynamic ? input.insuranceDeduction.knownAmountWon : input.insuranceDeduction.amountWon;
  const deductions = BigInt(fixedInsuranceWon) + BigInt(input.otherDeductionWon);
  const remunerationOffset = dynamic ? BigInt(p.irregularRemunerationWon) - BigInt(p.priorRegularTaxableWon) : 0n;
  const minimum = dynamic ? p.priorRegularTaxableWon : 0;
  const maximum = dynamic ? Math.min(MAX_TAXABLE_WON, Number(BigInt(MAX_TAXABLE_WON) - remunerationOffset)) : MAX_TAXABLE_WON;
  const employmentAt = taxable => dynamic ? (BigInt(taxable) + remunerationOffset) * 9n / 10000n * 10n : 0n;
  const basisCache = new Map();
  const serviceRawCache = new Map([[0, initialTax.calculation]]);
  const taxAt = taxableAmountWon => {
    evidence.forwardTaxCalls++;
    const result = calculateStaffWithholding({ ...input.taxFacts, taxableAmountWon });
    if (result.status !== "ready") unconfirmedRule("forward_tax_rule_unavailable");
    return result;
  };
  const basisAt = taxableAmountWon => {
    if (!basisCache.has(taxableAmountWon)) {
      evidence.wageBasisCalls++;
      const result = prepareMonthlyWageTaxBasis({ ...input.taxFacts, taxableAmountWon });
      if (result.status !== "ready") unconfirmedRule("monthly_tax_basis_unavailable");
      basisCache.set(taxableAmountWon, result);
    }
    return basisCache.get(taxableAmountWon);
  };
  const rawAt = taxableAmountWon => {
    if (monthly) return rationalTax(basisAt(taxableAmountWon));
    if (!serviceRawCache.has(taxableAmountWon)) serviceRawCache.set(taxableAmountWon, taxAt(taxableAmountWon).calculation);
    return rationalTax(serviceRawCache.get(taxableAmountWon));
  };
  const netAt = (taxableAmountWon, tax) => BigInt(taxableAmountWon) + nonTaxable - BigInt(tax.totalTaxWon) - deductions - employmentAt(taxableAmountWon);
  const check = taxableAmountWon => {
    evidence.candidatesChecked++;
    return netAt(taxableAmountWon, taxAt(taxableAmountWon)) === target ? taxableAmountWon : null;
  };
  const constant = (lo, hi, nationalTaxFraction) => {
    evidence.taxFinalizationCalls++;
    const tax = finalizeStaffWithholdingTaxes(nationalTaxFraction, monthly);
    if (dynamic) {
      const slope = q(991n, 1000n), intercept = sub(q(nonTaxable - deductions - BigInt(tax.totalTaxWon)), mul(q(9n, 1000n), q(remunerationOffset)));
      let first = floor(div(sub(q(target - 10n), intercept), slope)) + 1n;
      let last = floor(div(sub(q(target), intercept), slope));
      if (first < BigInt(lo)) first = BigInt(lo);
      if (last > BigInt(hi)) last = BigInt(hi);
      for (let candidate = first; candidate <= last; candidate++) {
        const found = check(Number(candidate)); if (found !== null) return found;
      }
      return null;
    }
    const candidate = target + deductions + BigInt(tax.totalTaxWon) - nonTaxable;
    return candidate >= BigInt(lo) && candidate <= BigInt(hi) ? check(Number(candidate)) : null;
  };
  const affine = (lo, hi) => {
    if (lo === hi) return check(lo);
    const left = rawAt(lo), right = rawAt(hi);
    const slope = div(sub(right, left), q(BigInt(hi - lo)));
    const intercept = sub(left, mul(slope, q(BigInt(lo))));
    const netSlope = sub(q(dynamic ? 991n : 1n, dynamic ? 1000n : 1n), mul(q(11n, 10n), slope));
    if (compare(slope, q(0n)) < 0 || compare(netSlope, q(0n)) <= 0)
      unconfirmedRule("unsupported_within_band_tax_slope");
    const middle = Math.floor((lo + hi) / 2);
    if (compare(rawAt(middle), add(mul(slope, q(BigInt(middle))), intercept)) !== 0)
      unconfirmedRule("non_affine_tax_band");

    // The existing forward function is affine within each high wage band after
    // the child-credit clamp, and throughout the personal-service branch.
    // Outside the wage minimum waiver, T = 1.1*R - e, 0 <= e < 20:
    // national truncation loses <10; local truncation loses at most 9 won.
    // Therefore an exact target can occur only in goal-20 < affineNet <= goal.
    // Check every integer there; net need not be globally monotone.
    const netIntercept = sub(sub(q(nonTaxable - deductions), mul(q(11n, 10n), intercept)), mul(q(dynamic ? 9n : 0n, 1000n), q(remunerationOffset)));
    // Dynamic EI truncation loses <10 in addition to the forward tax's <20.
    // Enumerate every integer in this bounded window; no global net monotonicity.
    let first = floor(div(sub(q(target - (dynamic ? 30n : 20n)), netIntercept), netSlope)) + 1n;
    let last = floor(div(sub(q(target), netIntercept), netSlope));
    if (first < BigInt(lo)) first = BigInt(lo);
    if (last > BigInt(hi)) last = BigInt(hi);
    for (let candidate = first; candidate <= last; candidate++) {
      const found = check(Number(candidate));
      if (found !== null) return found;
    }
    return null;
  };
  const wageHighBand = (lo, hi) => {
    if (compare(rawAt(lo), q(1000n)) < 0) {
      let firstTaxed = hi + 1;
      if (compare(rawAt(hi), q(1000n)) >= 0) {
        // Only the unrounded tax inside this one known affine band is searched.
        // No assumption is made about net pay or adjacent table rows.
        let left = lo, right = hi;
        while (left < right) {
          const middle = Math.floor((left + right) / 2);
          if (compare(rawAt(middle), q(1000n)) >= 0) right = middle;
          else left = middle + 1;
        }
        firstTaxed = left;
      }
      const found = constant(lo, firstTaxed - 1, basisAt(lo).nationalTaxFraction);
      if (found !== null) return found;
      lo = firstTaxed;
    }
    return lo <= hi ? affine(lo, hi) : null;
  };

  let found = null;
  if (!monthly) {
    evidence.intervalsVisited++;
    found = affine(minimum, maximum);
  } else {
    // Reuse the forward calculator's own table boundaries. Below 10m the
    // upper bound is exclusive; exactly 10m is a singleton; above it inclusive.
    for (let lo = minimum; lo <= maximum;) {
      const basis = basisAt(lo), [bandLo, bandHi] = basis.tableBandWon;
      const hi = Math.min(maximum, lo < TEN_MILLION ? bandHi - 1 : lo === TEN_MILLION ? lo : bandHi);
      if (!Number.isSafeInteger(hi) || hi < lo || hi > MAX_TAXABLE_WON || bandLo > lo)
        unconfirmedRule("tax_band_boundary_unavailable");
      evidence.intervalsVisited++;
      found = lo <= TEN_MILLION ? constant(lo, hi, basis.nationalTaxFraction) : wageHighBand(lo, hi);
      if (found !== null) break;
      lo = hi + 1;
    }
  }
  if (found === null) return null;
  // Independently finish with the existing full forward receipt, including the
  // selected date/rule, exact fraction, ratio, minimum waiver and both taxes.
  const tax = taxAt(found);
  if (netAt(found, tax) !== target) unconfirmedRule("final_forward_net_mismatch");
  evidence.minimalExact = true;
  const insuranceWon = Number(BigInt(fixedInsuranceWon) + employmentAt(found));
  return {
    tax,
    ...(dynamic ? { employment: staffMonthlyEmploymentAt(input.insuranceDeduction, found) } : {}),
    solution: {
      grossWon: Number(BigInt(found) + nonTaxable), taxableAmountWon: found, nonTaxableWon: input.nonTaxableWon,
      nationalTaxWon: tax.nationalTaxWon, localIncomeTaxWon: tax.localIncomeTaxWon, totalTaxWon: tax.totalTaxWon,
      insuranceDeductionWon: insuranceWon, otherDeductionWon: input.otherDeductionWon,
      fixedDeductionTotalWon: Number(deductions + employmentAt(found)), netWon: input.netTargetWon, differenceWon: 0,
    },
  };
}

// This is the same taxable regular-pay scope supplied by the caller/service,
// never a health/pension base or a deduction/payment completion statement.
export function staffMonthlyEmploymentAt(insuranceInput, taxableWon) {
  const insurance = insuranceInput.mode === "dynamic_payment_remuneration" ? insuranceInput : fail("동적 지급 보수 연결을 확인해주세요.");
  const p = insurance.paymentRemuneration, regular = taxableWon - p.priorRegularTaxableWon;
  if (!Number.isSafeInteger(regular) || regular < 0 || regular + p.irregularRemunerationWon > MAX_TAXABLE_WON) fail("이번 정기 보수의 원자료 포함 범위를 확인해주세요.");
  const amountWon = Number((BigInt(regular) + BigInt(p.irregularRemunerationWon)) * 9n / 10000n * 10n);
  return { rule: structuredClone(STAFF_EMPLOYMENT_RULES_R3), amountWon, priorRegularTaxableWon: p.priorRegularTaxableWon,
    priorEmploymentWon: p.priorEmploymentWon, meaning: "planned_employee_estimate_not_actual_deduction",
    paymentFacts: { regularRemunerationWon: regular, irregularRemunerationWon: p.irregularRemunerationWon,
      irregularScope: p.irregularScope, paidOn: p.paidOn, previousRegularPaidOn: p.previousRegularPaidOn } };
}

export function calculateStaffMonthlyNetTarget(rawInput = {}) {
  const input = normalizeStaffMonthlyNetTargetInput(rawInput);
  const evidence = { method: "piecewise_exact_integer_search", intervalsVisited: 0, candidatesChecked: 0,
    wageBasisCalls: 0, taxFinalizationCalls: 0, forwardTaxCalls: 0, minimalExact: false,
    roundingErrorBoundWon: 20, minimumTaxableWon: 0, maximumTaxableWon: MAX_TAXABLE_WON };
  const insuranceKnown = input.insuranceDeduction.mode === "confirmed_planned_amount"
    ? input.insuranceDeduction.amountWon : input.insuranceDeduction.mode === "dynamic_payment_remuneration"
      ? input.insuranceDeduction.knownAmountWon : null;
  const insuranceTotal = input.insuranceDeduction.mode === "confirmed_planned_amount" ? insuranceKnown : null;
  const knownAmounts = [insuranceKnown, input.otherDeductionWon].filter(value => value !== null);
  const result = {
    schema: STAFF_MONTHLY_NET_TARGET_SCHEMA, status: "pending", input,
    meaning: "explicit_net_amount_with_fixed_planned_deductions", application: "not_applied",
    actualDeduction: "unconfirmed", actualPayment: "unconfirmed",
    deductions: { insuranceWon: insuranceTotal, insuranceKnownSubtotalWon: insuranceKnown, otherWon: input.otherDeductionWon,
      totalWon: insuranceTotal !== null && input.otherDeductionWon !== null ? insuranceTotal + input.otherDeductionWon : null,
      knownSubtotalWon: knownAmounts.length ? knownAmounts.reduce((sum, value) => sum + value, 0) : null },
    missing: [], unconfirmedRules: [], reviewReasons: [], solution: null, tax: null, searchEvidence: evidence,
  };
  for (const field of ["netTargetWon", "nonTaxableWon", "otherDeductionWon"])
    if (input[field] === null) result.missing.push(field);
  if (input.insuranceDeduction.mode === "unknown") result.missing.push("insuranceDeduction.mode");
  else if (input.insuranceDeduction.mode === "confirmed_planned_amount" && insuranceTotal === null)
    result.missing.push("insuranceDeduction.amountWon");
  else if (input.insuranceDeduction.mode === "dynamic_payment_remuneration")
    if (!input.insuranceDeduction.paymentRemuneration || input.insuranceDeduction.remunerationScope !== "same_taxable_regular_payment")
      result.unconfirmedRules.push("insuranceDeduction.dynamic_payment_remuneration");
    else {
      const p = input.insuranceDeduction.paymentRemuneration;
      for (const key of ["coverageMonth", "paidOn", "irregularRemunerationWon", "priorRegularTaxableWon", "priorEmploymentWon"])
        if (p[key] === null) result.missing.push(`insuranceDeduction.paymentRemuneration.${key}`);
      if (p.irregularRemunerationWon > 0 && p.previousRegularPaidOn === null) result.missing.push("insuranceDeduction.paymentRemuneration.previousRegularPaidOn");
      if (p.paidOn && (p.paidOn.slice(0, 7) !== p.coverageMonth || p.paidOn !== input.taxFacts.withheldOn)) result.missing.push("insuranceDeduction.paymentRemuneration.matching_payment_scope_date");
      if (p.irregularScope !== "complete_since_previous_regular_payment") result.missing.push("insuranceDeduction.paymentRemuneration.irregularScope");
      if (p.irregularRemunerationWon > 0 && input.insuranceDeduction.irregularRelation !== "outside_current_payroll") result.missing.push("insuranceDeduction.irregularRelation");
      if (insuranceKnown === null) result.missing.push("insuranceDeduction.knownAmountWon");
      if (input.taxFacts.incomeType !== "resident_monthly_salary") result.missing.push("insuranceDeduction.same_monthly_salary_income_required");
      evidence.roundingErrorBoundWon = 30;
      evidence.minimumTaxableWon = p.priorRegularTaxableWon;
      evidence.maximumTaxableWon = p.irregularRemunerationWon === null || p.priorRegularTaxableWon === null ? MAX_TAXABLE_WON
        : Math.min(MAX_TAXABLE_WON, MAX_TAXABLE_WON - p.irregularRemunerationWon + p.priorRegularTaxableWon);
      result.meaning = "explicit_net_amount_with_same_taxable_payment_employment_estimate";
    }
  evidence.forwardTaxCalls++;
  const initialTax = calculateStaffWithholding({ ...input.taxFacts, taxableAmountWon: 0 });
  if (initialTax.status !== "ready") result.missing.push(...initialTax.missing.map(field => `taxFacts.${field}`));
  if (result.missing.length || result.unconfirmedRules.length) return result;
  try {
    const solved = solve(input, evidence, initialTax);
    if (solved) return { ...result, status: "ready", ...solved,
      ...(input.insuranceDeduction.mode === "dynamic_payment_remuneration" ? { deductions: { ...result.deductions,
        insuranceWon: solved.solution.insuranceDeductionWon, totalWon: solved.solution.fixedDeductionTotalWon } } : {}) };
    return { ...result, status: "review_required", reviewReasons: ["no_exact_target_within_input_limits"] };
  } catch (error) {
    if (error?.code !== "MONTHLY_NET_TARGET_RULE_UNCONFIRMED") throw error;
    return { ...result, status: "review_required", reviewReasons: [error.reason] };
  }
}

// Recompute the complete minimum solution and forward evidence. A matching net
// total or a caller's minimalExact flag alone is not proof. This does not verify
// the origin, currentness or legal classification of the caller's input facts.
export function validateStaffMonthlyNetTargetResult(result) {
  try {
    return result?.schema === STAFF_MONTHLY_NET_TARGET_SCHEMA
      && canonicalizeJson(result) === canonicalizeJson(calculateStaffMonthlyNetTarget(result.input));
  } catch { return false; }
}
