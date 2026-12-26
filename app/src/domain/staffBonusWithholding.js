import {
  normalizeStaffWithholdingFacts,
  prepareFractionalMonthlyWageTaxBasis,
  finalizeStaffWithholdingTaxes,
  STAFF_WITHHOLDING_LEGAL_SOURCES,
} from "./staffWithholding.js";

export const STAFF_BONUS_WITHHOLDING_SCHEMA = "BC-STAFF-BONUS-WITHHOLDING-1";
const MAX_WON = 1_000_000_000_000;
const absent = value => value === undefined || value === null || value === "";
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const resultMeaning = "additional_after_credited_regular_national_tax";
const sources = Object.freeze({
  ...STAFF_WITHHOLDING_LEGAL_SOURCES,
  bonusFormula: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=280405&efYd=20260701",
  bonusCalculation: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=286379&efYd=20260701",
  periodMonths: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=290841&efYd=20261001",
  officialExample: "https://www.nts.go.kr/nts/cm/cntnts/cntntsView.do?cntntsId=7862&mi=6426",
});
export const STAFF_BONUS_WITHHOLDING_RULES = Object.freeze({
  periodAverage: Object.freeze({ id: "kr-resident-regular-bonus-period-average", verifiedOn: "2026-10-02",
    sources, localRounding: "truncate_below_ten_won_per_person" }),
  samePeriodAdditional: Object.freeze({ id: "kr-resident-regular-bonus-same-period-additional-2026", verifiedOn: "2026-10-03",
    interpretation: "same_month_same_period_new_bonus_after_actual_prior_national_withholding",
    sources, localRounding: "truncate_below_ten_won_per_person" }),
});

function integer(value, label, min, max) {
  if (absent(value)) return null;
  if (!Number.isSafeInteger(value) || value < min || value > max)
    fail("BONUS_WITHHOLDING_INPUT_INVALID", `${label}을 올바른 정수로 입력해주세요. 빈칸은 0이 아닙니다.`);
  return value;
}

// The caller establishes which bonus, regular wages, months and actual prior
// national withholding correspond. No dates, identities or confirmation flags
// substitute for those facts, and C is never estimated from the monthly table.
export function normalizeStaffBonusWithholdingFacts(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail("BONUS_WITHHOLDING_INPUT_INVALID", "상여 계산에 필요한 사실을 확인해주세요.");
  const incomeType = absent(input.incomeType) ? null : input.incomeType;
  const calculationMethod = absent(input.calculationMethod) ? null : input.calculationMethod;
  if (incomeType !== null && incomeType !== "resident_regular_bonus")
    fail("BONUS_WITHHOLDING_TYPE_UNSUPPORTED", "거주자의 일반 근로소득 상여에 해당하는지 확인해주세요.");
  if (calculationMethod !== null && calculationMethod !== "period_average")
    fail("BONUS_WITHHOLDING_METHOD_UNSUPPORTED", "확인된 지급대상기간의 평균 급여를 사용하는 기본 산식만 계산할 수 있습니다.");
  const wage = normalizeStaffWithholdingFacts({
    incomeType: "resident_monthly_salary",
    withheldOn: input.withheldOn,
    familyCount: input.familyCount,
    childCount: input.childCount,
    withholdingPercent: input.withholdingPercent,
  });
  return {
    incomeType,
    calculationMethod,
    bonusTaxableWon: integer(input.bonusTaxableWon, "과세 상여 합계", 0, MAX_WON),
    regularTaxableTotalWon: integer(input.regularTaxableTotalWon, "기간의 일반 과세 급여 합계", 0, MAX_WON),
    periodMonthCount: integer(input.periodMonthCount, "확인된 지급대상기간 월수", 1, 12),
    creditedNationalTaxWon: integer(input.creditedNationalTaxWon, "해당 일반 급여의 실제 기원천징수 국세", 0, MAX_WON),
    ...(Object.hasOwn(input, "creditedBonusNationalTaxWon") ? {
      creditedBonusNationalTaxWon: integer(input.creditedBonusNationalTaxWon, "앞선 상여의 실제 기원천징수 국세", 0, MAX_WON),
    } : {}),
    withheldOn: wage.withheldOn,
    familyCount: wage.familyCount,
    childCount: wage.childCount,
    withholdingPercent: wage.withholdingPercent,
  };
}

function unresolved(facts, missing) {
  return { schema: STAFF_BONUS_WITHHOLDING_SCHEMA, status: "pending", resultMeaning,
    facts, missing, rule: null, calculation: null,
    nationalTaxWon: null, localIncomeTaxWon: null, totalTaxWon: null };
}

// Optional prior-bonus credit is established by the guarded same-period source
// service. This pure arithmetic never authorizes deduction, refund or filing.
export function calculateStaffBonusWithholding(input = {}) {
  const facts = normalizeStaffBonusWithholdingFacts(input);
  const missing = Object.entries(facts).filter(([, value]) => value === null).map(([field]) => field);
  if (missing.length) return unresolved(facts, missing);
  const averageMonthlyTaxableFraction = {
    numerator: (BigInt(facts.bonusTaxableWon) + BigInt(facts.regularTaxableTotalWon)).toString(),
    denominator: facts.periodMonthCount,
  };
  const prepared = prepareFractionalMonthlyWageTaxBasis({
    incomeType: "resident_monthly_salary", withheldOn: facts.withheldOn,
    familyCount: facts.familyCount, childCount: facts.childCount, withholdingPercent: facts.withholdingPercent,
  }, averageMonthlyTaxableFraction);
  if (prepared.status !== "ready") return unresolved(facts, prepared.missing);
  const denominator = prepared.nationalTaxFraction.denominator;
  const periodNumerator = BigInt(prepared.nationalTaxFraction.numerator) * BigInt(facts.periodMonthCount);
  // The optional repeated-payment branch keeps regular-wage C separate from
  // actual prior BONUS national withholding. Final rounding/exemption belongs
  // to this difference; prior local tax is never an aggregate local-tax credit.
  const differenceNumerator = periodNumerator
    - (BigInt(facts.creditedNationalTaxWon) + BigInt(facts.creditedBonusNationalTaxWon ?? 0)) * BigInt(denominator);
  const nationalDifferenceFraction = { numerator: differenceNumerator.toString(), denominator };
  const evidence = {
    schema: STAFF_BONUS_WITHHOLDING_SCHEMA, resultMeaning, facts, missing: [],
    rule: { ...(Object.hasOwn(facts, "creditedBonusNationalTaxWon")
      ? STAFF_BONUS_WITHHOLDING_RULES.samePeriodAdditional : STAFF_BONUS_WITHHOLDING_RULES.periodAverage),
      wageRule: prepared.rule },
    calculation: {
      averageMonthlyTaxableFraction,
      tableBandWon: prepared.tableBandWon,
      childCreditWon: prepared.childCreditWon,
      monthlyNationalTaxFraction: prepared.nationalTaxFraction,
      periodNationalTaxFraction: { numerator: periodNumerator.toString(), denominator },
      creditedNationalTaxWon: facts.creditedNationalTaxWon,
      ...(Object.hasOwn(facts, "creditedBonusNationalTaxWon") ? { creditedBonusNationalTaxWon: facts.creditedBonusNationalTaxWon } : {}),
      nationalDifferenceFraction,
    },
  };
  if (differenceNumerator < 0n) return {
    ...evidence, status: "review_required", reviewReasons: ["negative_national_difference"],
    nationalTaxWon: null, localIncomeTaxWon: null, totalTaxWon: null,
  };
  return { ...evidence, status: "ready", ...finalizeStaffWithholdingTaxes(nationalDifferenceFraction, true) };
}

// Pure arithmetic for already established same-month bonus month counts. This
// helper cannot establish that dates match, the list is complete, or S/C match N.
export function calculateSameMonthBonusPeriodMonths(periodMonthCounts) {
  if (!Array.isArray(periodMonthCounts))
    fail("BONUS_WITHHOLDING_INPUT_INVALID", "같은 달 상여의 확인된 기간 월수 목록이 필요합니다.");
  const counts = Array.from(periodMonthCounts, value => integer(value, "상여별 지급대상기간 월수", 1, 12));
  const missing = counts.flatMap((value, index) => value === null ? [`periodMonthCounts[${index}]`] : []);
  if (!counts.length) missing.push("periodMonthCounts");
  if (missing.length) return { status: "pending", periodMonthCounts: counts, missing,
    averageMonthFraction: null, periodMonthCount: null };
  const numerator = counts.reduce((sum, value) => sum + BigInt(value), 0n);
  const denominator = BigInt(counts.length);
  return { status: "ready", periodMonthCounts: counts, missing: [],
    averageMonthFraction: { numerator: numerator.toString(), denominator: counts.length },
    periodMonthCount: Number((numerator + denominator - 1n) / denominator) };
}
