import { canonicalizeJson } from "./deviceSync.js";
import { STAFF_SOCIAL_INSURANCE_RULES as RULES, STAFF_EMPLOYMENT_RULES_R1, STAFF_EMPLOYMENT_RULES_R3 } from "./staffSocialInsuranceRules.js";

export const STAFF_SOCIAL_INSURANCE_SCHEMA = "BC-STAFF-SOCIAL-INSURANCE-1";
const MAX_WON = 1_000_000_000_000;
const INSURANCES = ["pension", "health", "longTermCare", "employment", "industrialAccident"];
const ASSESSMENT_KINDS = ["ordinary_month", "leave", "acquisition_or_loss", "support_or_reduction", "additional_adjustment", "other_assessed"];
const absent = value => value === undefined || value === null || value === "";
const fail = message => { throw Object.assign(new Error(message), { code: "SOCIAL_INSURANCE_INPUT_INVALID" }); };
const copy = value => JSON.parse(JSON.stringify(value));
const fraction = (numerator, denominator = 1n) => ({ numerator: numerator.toString(), denominator: denominator.toString() });

function object(value, label) {
  if (absent(value)) return {};
  if (typeof value !== "object" || Array.isArray(value)) fail(`${label}에 필요한 사실을 확인해주세요.`);
  return value;
}
function choice(value, choices, label, fallback = null) {
  if (absent(value)) return fallback;
  if (!choices.includes(value)) fail(`${label}의 구분을 확인해주세요.`);
  return value;
}
function won(value, label) {
  if (absent(value)) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_WON) fail(`${label}은 확인한 원화 정수로 입력해주세요. 빈칸은 0이 아닙니다.`);
  return value;
}
function month(value, label) {
  if (absent(value)) return null;
  if (typeof value !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) fail(`${label}을 연도와 월로 확인해주세요.`);
  return value;
}
function day(value, label) {
  if (absent(value)) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(`${label}을 실제 날짜로 확인해주세요.`);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) fail(`${label}을 실제 날짜로 확인해주세요.`);
  return value;
}

function normalizeInsurance(value, name) {
  const input = object(value, name), raw = object(input.basis, `${name} 기준`);
  const enrollment = choice(input.enrollment, ["enrolled", "not_applicable", "unknown"], `${name} 가입`, "unknown");
  const allowed = name === "employment"
    ? ["payment_remuneration", "monthly_average_notice", "assessed_employee_amount", "exception", "unknown"]
    : ["ordinary_month", "assessed_employee_amount", "exception", "unknown"];
  const type = choice(raw.type, allowed, `${name} 기준 종류`, "unknown");
  const basis = { type };
  if (type !== "unknown") basis.month = month(raw.month, `${name} 기준 적용 월`);
  if (type === "assessed_employee_amount") {
    basis.assessmentKind = choice(raw.assessmentKind, ASSESSMENT_KINDS, `${name} 고지 종류`);
    basis.employeeAmountWon = won(raw.employeeAmountWon, `${name} 고지 직원 개인 부담액`);
    if (enrollment === "not_applicable" && basis.employeeAmountWon > 0) fail("가입 대상 아님과 양수의 직원 고지액이 서로 다릅니다.");
  } else if (type === "exception") {
    basis.exceptionKind = choice(raw.exceptionKind, ASSESSMENT_KINDS.filter(kind => kind !== "ordinary_month"), `${name} 예외 종류`);
  } else if (type === "ordinary_month" && name === "pension") {
    // Both are actual decided pension bases, never the current salary or taxable
    // settlement total. Retain whether the caller already has the standard base.
    basis.amountType = choice(raw.amountType, ["decided_monthly_income", "decided_standard_monthly_income"], "연금 결정 기준액 종류");
    basis.amountWon = won(raw.amountWon, "연금 결정 소득월액 또는 기준소득월액");
  } else if (type === "ordinary_month" && name === "health") {
    basis.remunerationMonthlyWon = won(raw.remunerationMonthlyWon, "건강보험 결정 보수월액");
  } else if (type === "payment_remuneration") {
    basis.regularRemunerationWon = won(raw.regularRemunerationWon, "이번 정기 지급 보수");
    basis.irregularRemunerationWon = won(raw.irregularRemunerationWon, "직전 정기 지급 이후 부정기 보수");
    basis.irregularScope = choice(raw.irregularScope, ["complete_since_previous_regular_payment", "unknown"], "부정기 보수 범위", "unknown");
    basis.paidOn = day(raw.paidOn, "이번 정기 지급일");
    basis.previousRegularPaidOn = day(raw.previousRegularPaidOn, "직전 정기 지급일");
    if (basis.paidOn && basis.previousRegularPaidOn && basis.previousRegularPaidOn >= basis.paidOn)
      fail("직전 정기 지급일은 이번 정기 지급일보다 앞이어야 합니다.");
  } else if (type === "monthly_average_notice") {
    basis.monthlyAverageRemunerationWon = won(raw.monthlyAverageRemunerationWon, "공단 결정 월평균보수");
  }
  return { enrollment, basis };
}

// These are calculation inputs, not authorization, verified insurer documents,
// or new approval checkboxes. Personal information and caller-supplied rules are
// not projected. No missing amount or eligibility is inferred from a salary.
export function normalizeStaffSocialInsuranceFacts(value = {}) {
  const input = object(value, "사회보험 계산");
  const facts = {
    coverageMonth: month(input.coverageMonth, "보험료 적용 월"),
    applicationType: choice(input.applicationType, ["general_employee_workplace"], "사업장 일반 근로자 적용 사실"),
  };
  for (const name of INSURANCES) facts[name] = normalizeInsurance(input[name], name);
  return facts;
}

function rule(name, selected = RULES[name]) {
  return { ...copy(selected), verifiedOn: RULES.verifiedOn,
    effectiveFromMonth: RULES.effectiveFromMonth, effectiveThroughMonth: RULES.effectiveThroughMonth };
}
function outcome(name, status, method, employeeAmountWon = null, extra = {}) {
  return { status, method, employeeAmountWon, missing: [], unconfirmedRules: [], calculation: null, rule: rule(name), ...extra };
}
function pending(name, method, missing, extra = {}) { return outcome(name, "pending", method, null, { missing, ...extra }); }
function required(basis, fields) { return fields.filter(field => basis[field] === null); }
function scopeMissing(facts) {
  const missing = [];
  if (!facts.coverageMonth) missing.push("coverageMonth");
  if (!facts.applicationType) missing.push("applicationType");
  return missing;
}

function preflight(name, facts) {
  const { enrollment, basis } = facts[name], missing = scopeMissing(facts);
  if (missing.length) return pending(name, "unconfirmed", missing);
  if (facts.coverageMonth < RULES.effectiveFromMonth || facts.coverageMonth > RULES.effectiveThroughMonth)
    return pending(name, "unconfirmed", [], { unconfirmedRules: ["coverage_month_outside_confirmed_2026_rules"] });
  if (name === "industrialAccident") {
    if (basis.type === "assessed_employee_amount" && basis.employeeAmountWon > 0)
      fail("일반 근로자의 산재보험 직원 부담 0과 고지 직원액이 서로 다릅니다.");
    return outcome(name, "ready", "statutory_employer_liability", 0, { enrollmentDeterminedByCalculation: false });
  }
  if (enrollment === "not_applicable") return outcome(name, "not_applicable", "declared_not_applicable", 0);
  // A known individual assessment can be used without inventing eligibility or
  // its formula. It is never half of an establishment's aggregate assessment.
  if (basis.type === "assessed_employee_amount") {
    const absentFields = required(basis, ["month", "assessmentKind", "employeeAmountWon"]);
    if (basis.month && basis.month !== facts.coverageMonth) absentFields.push("matching_assessment_month");
    return absentFields.length ? pending(name, "assessed_employee_amount", absentFields)
      : outcome(name, "ready", "assessed_employee_amount", basis.employeeAmountWon,
        { evidenceKind: "declared_individual_employee_assessment", formulaApplied: false });
  }
  if (enrollment === "unknown") return pending(name, "unconfirmed", ["enrollment"]);
  if (basis.type === "unknown") return pending(name, "unconfirmed", ["basis"]);
  if (basis.type === "exception") return pending(name, "assessment_required_for_exception", ["individual_employee_assessment"],
    { exceptionKind: basis.exceptionKind });
  if (!basis.month || basis.month !== facts.coverageMonth) return pending(name, "unconfirmed", [basis.month ? "matching_basis_month" : "basis.month"]);
  return null;
}

function pension(facts) {
  const basis = facts.pension.basis, missing = required(basis, ["amountType", "amountWon"]);
  if (missing.length) return pending("pension", "ordinary_month_calculation", missing);
  const limits = RULES.pension.limits.find(item => facts.coverageMonth >= item.fromMonth && facts.coverageMonth <= item.throughMonth);
  const truncated = BigInt(basis.amountWon) / 1000n * 1000n;
  const bounded = truncated < BigInt(limits.minimumWon) ? BigInt(limits.minimumWon)
    : truncated > BigInt(limits.maximumWon) ? BigInt(limits.maximumWon) : truncated;
  const numerator = bounded * 19n;
  return outcome("pension", "ready", "ordinary_month_calculation", Number(numerator / 4000n * 10n), {
    calculation: { decidedAmountType: basis.amountType, truncatedStandardIncomeWon: Number(truncated),
      appliedStandardIncomeWon: Number(bounded), limits: copy(limits), employeeBeforeTruncationFraction: fraction(numerator, 400n) },
  });
}
function health(facts) {
  const basis = facts.health.basis;
  if (basis.remunerationMonthlyWon === null) return pending("health", "ordinary_month_calculation", ["remunerationMonthlyWon"]);
  const raw = BigInt(basis.remunerationMonthlyWon) * 719n;
  const lower = BigInt(RULES.health.totalPremiumLimits.minimumWon) * 10000n;
  const upper = BigInt(RULES.health.totalPremiumLimits.maximumWon) * 10000n;
  const bounded = raw < lower ? lower : raw > upper ? upper : raw;
  return outcome("health", "ready", "ordinary_month_calculation", Number(bounded / 200000n * 10n), {
    calculation: { totalPremiumBeforeLimitsFraction: fraction(raw, 10000n), boundedTotalPremiumFraction: fraction(bounded, 10000n),
      employeeBeforeTruncationFraction: fraction(bounded, 20000n) },
  });
}
function longTermCare(healthResult) {
  const calculation = { healthPremiumRatio: copy(RULES.longTermCare.healthPremiumRatio),
    boundedTotalHealthPremiumFraction: null, ratioOnBoundedTotalFraction: null, ratioOnRoundedEmployeeHealthFraction: null,
    basisEmployeeHealthPremiumWon: null,
    expressionsMeaning: "employee_amount_uses_rounded_health_then_truncates_below_10_won" };
  if (healthResult.method !== "ordinary_month_calculation" || healthResult.status !== "ready")
    return pending("longTermCare", "ordinary_month_calculation", ["ordinary_health_premium_basis"], { calculation });
  const base = healthResult.calculation.boundedTotalPremiumFraction;
  const numerator = BigInt(RULES.longTermCare.healthPremiumRatio.numerator);
  const denominator = BigInt(RULES.longTermCare.healthPremiumRatio.denominator);
  const unit = BigInt(RULES.longTermCare.employeeTruncationWon);
  const employeeNumerator = BigInt(healthResult.employeeAmountWon) * numerator;
  calculation.boundedTotalHealthPremiumFraction = copy(base);
  calculation.ratioOnBoundedTotalFraction = fraction(BigInt(base.numerator) * numerator, BigInt(base.denominator) * denominator);
  calculation.ratioOnRoundedEmployeeHealthFraction = fraction(employeeNumerator, denominator);
  calculation.basisEmployeeHealthPremiumWon = healthResult.employeeAmountWon;
  // The official employee example starts from the already rounded employee
  // health premium. Applying the ratio to unrounded remuneration differs at
  // boundaries; an assessed/adjusted health amount is not this ordinary basis.
  return outcome("longTermCare", "ready", "ordinary_month_calculation",
    Number(employeeNumerator / (denominator * unit) * unit), { calculation });
}
function employment(facts, employmentRule) {
  const basis = facts.employment.basis, isPayment = basis.type === "payment_remuneration";
  const method = isPayment ? "payment_remuneration_employee_calculation" : "monthly_average_notice_employee_calculation";
  const missing = required(basis, isPayment ? ["regularRemunerationWon", "irregularRemunerationWon", "paidOn"] : ["monthlyAverageRemunerationWon"]);
  if (isPayment) {
    if (basis.irregularScope !== "complete_since_previous_regular_payment") missing.push("irregular_remuneration_scope");
    if (basis.irregularRemunerationWon > 0 && !basis.previousRegularPaidOn) missing.push("previousRegularPaidOn");
    if (basis.paidOn && basis.paidOn.slice(0, 7) !== facts.coverageMonth) missing.push("matching_regular_payment_month");
  }
  if (missing.length) return pending("employment", method, missing);
  const remuneration = isPayment ? basis.regularRemunerationWon + basis.irregularRemunerationWon : basis.monthlyAverageRemunerationWon;
  won(remuneration, "확인된 고용보험 보수 합계");
  const numerator = BigInt(remuneration) * 9n, exactTenWon = numerator % 10000n === 0n;
  if (isPayment && employmentRule.paymentEstimate) {
    const unit = BigInt(employmentRule.paymentEstimate.employeeTruncationWon);
    return outcome("employment", "ready", method, Number(numerator / (1000n * unit) * unit), {
      evidenceKind: "declared_payment_remuneration_planned_employee_estimate",
      calculation: { remunerationWon: remuneration, employeeAmountFraction: fraction(numerator, 1000n),
        rounding: "truncate_below_10_won_planned_payment_estimate", monthlyNoticeIsActualPayrollDeduction: false,
        plannedEstimateIsActualDeduction: false },
    });
  }
  if (!isPayment && employmentRule.monthlyEstimate) {
    const unit = BigInt(employmentRule.monthlyEstimate.employeeTruncationWon);
    return outcome("employment", "ready", method, Number(numerator / (1000n * unit) * unit), {
      evidenceKind: "official_individual_monthly_simulation_estimate",
      calculation: { remunerationWon: remuneration, employeeAmountFraction: fraction(numerator, 1000n),
        rounding: "truncate_below_10_won_official_monthly_simulation", monthlyNoticeIsActualPayrollDeduction: false },
    });
  }
  return outcome("employment", exactTenWon ? "ready" : "pending", method, exactTenWon ? Number(numerator / 1000n) : null, {
    unconfirmedRules: exactTenWon ? [] : copy(employmentRule.unconfirmedSteps),
    calculation: { remunerationWon: remuneration, employeeAmountFraction: fraction(numerator, 1000n),
      rounding: exactTenWon ? "not_needed_exact_multiple_of_10_won" : "unconfirmed", monthlyNoticeIsActualPayrollDeduction: false },
  });
}

function calculate(input, historicalEmploymentRule = null) {
  const facts = normalizeStaffSocialInsuranceFacts(input), insurances = {};
  const employmentRule = historicalEmploymentRule ?? (facts.employment.basis.type === "monthly_average_notice"
    ? RULES.employment : facts.employment.basis.type === "payment_remuneration" ? STAFF_EMPLOYMENT_RULES_R3 : STAFF_EMPLOYMENT_RULES_R1);
  for (const name of INSURANCES) {
    insurances[name] = preflight(name, facts);
    if (insurances[name]) continue;
    if (name === "pension") insurances[name] = pension(facts);
    else if (name === "health") insurances[name] = health(facts);
    else if (name === "longTermCare") insurances[name] = longTermCare(insurances.health);
    else if (name === "employment") insurances[name] = employment(facts, employmentRule);
  }
  insurances.employment.rule = rule("employment", employmentRule);
  const ready = Object.values(insurances).every(item => item.status !== "pending");
  const known = Object.values(insurances).reduce((sum, item) => sum + BigInt(item.employeeAmountWon ?? 0), 0n);
  if (known > BigInt(MAX_WON)) fail("확인된 직원 부담액 합계가 계산 한도를 넘습니다.");
  return { schema: STAFF_SOCIAL_INSURANCE_SCHEMA, status: ready ? "ready" : "pending",
    resultMeaning: "calculated_or_assessed_employee_liability_only", facts, insurances,
    employeeTotalWon: ready ? Number(known) : null, knownEmployeeAmountWon: Number(known),
    missing: INSURANCES.flatMap(name => insurances[name].missing.map(field => `${name}.${field}`)),
    unconfirmedRules: INSURANCES.flatMap(name => insurances[name].unconfirmedRules.map(step => `${name}.${step}`)),
    actualDeduction: "unconfirmed", actualPayment: "unconfirmed", filing: "not_performed" };
}

// New calculations always use the current rule for their explicit method.
// A caller cannot select historical rates/rounding through input facts.
export function calculateStaffSocialInsurance(input = {}) { return calculate(input); }

// JSON replay verifies arithmetic and the projected rule/facts only. It cannot
// authenticate the facts, an insurer's assessment, or a historical stored record.
export function validateStaffSocialInsuranceResult(result) {
  try {
    const employmentRule = result?.insurances?.employment?.rule?.id === STAFF_EMPLOYMENT_RULES_R1.id
      ? STAFF_EMPLOYMENT_RULES_R1 : result?.insurances?.employment?.rule?.id === RULES.employment.id
        && result?.facts?.employment?.basis?.type === "monthly_average_notice" ? RULES.employment
        : result?.insurances?.employment?.rule?.id === STAFF_EMPLOYMENT_RULES_R3.id
          && result?.facts?.employment?.basis?.type === "payment_remuneration" ? STAFF_EMPLOYMENT_RULES_R3 : null;
    return result?.schema === STAFF_SOCIAL_INSURANCE_SCHEMA
      && employmentRule !== null && canonicalizeJson(result) === canonicalizeJson(calculate(result.facts, employmentRule));
  } catch { return false; }
}
