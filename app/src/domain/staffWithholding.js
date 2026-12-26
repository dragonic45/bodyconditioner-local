import { WAGE_TAX_ROWS, WAGE_TAX_AT_TEN_MILLION, WAGE_TAX_SOURCE_DOCUMENTS } from "./staffWithholdingTable.js";

export const STAFF_WITHHOLDING_SCHEMA = "BC-STAFF-WITHHOLDING-1";
export const STAFF_WITHHOLDING_VERIFIED_ON = "2026-10-02";
const MAX_WON = 1_000_000_000_000;
const UNIT = 10000n;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const absent = value => value === undefined || value === null || value === "";
const wageRules = Object.freeze([
  Object.freeze({ id: "kr-monthly-wage-2024-03", effectiveFrom: "2024-03-01", effectiveUntil: "2026-03-01",
    childOne: 12500, childTwo: 29160, childAdditional: 25000, source: WAGE_TAX_SOURCE_DOCUMENTS[0] }),
  Object.freeze({ id: "kr-monthly-wage-2026-03", effectiveFrom: "2026-03-01", effectiveUntil: null,
    childOne: 20830, childTwo: 45830, childAdditional: 33330, source: WAGE_TAX_SOURCE_DOCUMENTS[1] }),
]);
export { wageRules as STAFF_MONTHLY_WAGE_RULES };

function integer(value, label, min, max) {
  if (absent(value)) return null;
  if (!Number.isSafeInteger(value) || value < min || value > max)
    fail("WITHHOLDING_INPUT_INVALID", `${label}을 올바른 정수로 입력해주세요. 빈칸은 0이 아닙니다.`);
  return value;
}
function date(value) {
  if (absent(value)) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    fail("WITHHOLDING_DATE_INVALID", "원천징수 기준일을 확인해주세요.");
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value)
    fail("WITHHOLDING_DATE_INVALID", "실제 달력에 있는 원천징수 기준일을 입력해주세요.");
  return value;
}

// Project only tax facts. Names, identifiers, contracts and AI explanations never
// become calculator inputs or the evidence returned by this pure function.
export function normalizeStaffWithholdingFacts(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail("WITHHOLDING_INPUT_INVALID", "세금 계산에 필요한 사실을 확인해주세요.");
  const incomeType = absent(input.incomeType) ? null : input.incomeType;
  if (incomeType !== null && !["resident_monthly_salary", "resident_personal_service"].includes(incomeType))
    fail("WITHHOLDING_TYPE_UNSUPPORTED", "일반 월 급여 또는 거주자의 원천징수 대상 인적용역 사업소득인지 확인해주세요. 다른 유형을 대신 계산하지 않습니다.");
  const facts = { incomeType, taxableAmountWon: integer(input.taxableAmountWon, "과세 대상 금액", 0, MAX_WON) };
  if (incomeType === "resident_monthly_salary") {
    facts.withheldOn = date(input.withheldOn);
    facts.familyCount = integer(input.familyCount, "본인을 포함한 공제대상 가족 수", 1, Number.MAX_SAFE_INTEGER);
    facts.childCount = integer(input.childCount, "공제대상 가족 중 8세 이상 20세 이하 자녀 수", 0, Number.MAX_SAFE_INTEGER);
    facts.withholdingPercent = integer(input.withholdingPercent, "원천징수 비율", 80, 120);
    if (facts.familyCount !== null && facts.childCount !== null && facts.childCount >= facts.familyCount)
      fail("WITHHOLDING_FAMILY_INVALID", "자녀 수는 본인을 포함한 공제대상 가족 수보다 작아야 합니다.");
    if (facts.withholdingPercent !== null && ![80, 100, 120].includes(facts.withholdingPercent))
      fail("WITHHOLDING_RATIO_INVALID", "원천징수 비율은 80%, 100%, 120% 중 적용되는 값을 선택해주세요.");
  } else if (incomeType === "resident_personal_service") facts.paidOn = date(input.paidOn);
  return facts;
}

function familyTax(cells, count) {
  if (count <= 11) return BigInt(cells[count - 1]);
  return BigInt(cells[10]) - BigInt(cells[9] - cells[10]) * BigInt(count - 11);
}
function salaryTable(amount, denominator, count) {
  const at = won => BigInt(won) * denominator;
  if (amount < at(WAGE_TAX_ROWS[0][0])) return { numerator: 0n, band: [0, WAGE_TAX_ROWS[0][0]] };
  if (amount < at(10000000)) {
    let lo = 0, hi = WAGE_TAX_ROWS.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1, row = WAGE_TAX_ROWS[mid];
      if (amount < at(row[0])) hi = mid - 1;
      else if (amount >= at(row[1])) lo = mid + 1;
      else return { numerator: familyTax(row.slice(2), count) * UNIT * denominator, band: row.slice(0, 2) };
    }
    fail("WITHHOLDING_TABLE_GAP", "해당 급여 구간의 공식 세액을 확인하지 못했습니다. 0원으로 처리하지 않습니다.");
  }
  const base = familyTax(WAGE_TAX_AT_TEN_MILLION, count) * UNIT * denominator;
  if (amount === at(10000000)) return { numerator: base, band: [10000000, 10000000] };
  const bands = [
    [14000000, 10000000, 25000, 3430],
    [28000000, 14000000, 1397000, 3724],
    [30000000, 28000000, 6610600, 3920],
    [45000000, 30000000, 7394600, 4000],
    [87000000, 45000000, 13394600, 4200],
    [MAX_WON, 87000000, 31034600, 4500],
  ];
  const [upper, lower, fixed, rate] = bands.find(row => amount <= at(row[0]));
  return { numerator: base + BigInt(fixed) * UNIT * denominator + (amount - at(lower)) * BigInt(rate), band: [lower, upper] };
}

function prepareWageTaxBasis(facts, amount, denominator) {
  if (facts.incomeType !== "resident_monthly_salary") fail("WITHHOLDING_TYPE_REQUIRED", "월 급여 계산에 해당하는 소득 구분이 필요합니다.");
  const missing = Object.entries(facts).filter(([, value]) => value === null).map(([field]) => field);
  if (missing.length) return { status: "pending", facts, missing, rule: null, nationalTaxFraction: null };
  const rule = wageRules.find(row => facts.withheldOn >= row.effectiveFrom && (!row.effectiveUntil || facts.withheldOn < row.effectiveUntil));
  if (!rule) return { status: "pending", facts, missing: ["applicableRule"], rule: null, nationalTaxFraction: null };
  const table = salaryTable(amount, denominator, facts.familyCount);
  const children = BigInt(facts.childCount);
  const childCredit = children === 0n ? 0n : children === 1n ? BigInt(rule.childOne)
    : BigInt(rule.childTwo) + (children - 2n) * BigInt(rule.childAdditional);
  const afterChild = table.numerator - childCredit * UNIT * denominator;
  const numerator = (afterChild > 0n ? afterChild : 0n) * BigInt(facts.withholdingPercent);
  return { status: "ready", facts, missing: [],
    rule: { id: rule.id, effectiveFrom: rule.effectiveFrom, effectiveUntil: rule.effectiveUntil, source: rule.source },
    tableBandWon: table.band,
    childCreditWon: childCredit.toString(),
    nationalTaxFraction: { numerator: numerator.toString(), denominator: Number(UNIT * 100n * denominator) } };
}

// Keep the rational amount intact until statutory rounding is applied. Rounding
// a high-salary formula before the 80/100/120% choice can change the final tax.
export function prepareMonthlyWageTaxBasis(input) {
  const facts = normalizeStaffWithholdingFacts(input);
  return prepareWageTaxBasis(facts, facts.taxableAmountWon === null ? null : BigInt(facts.taxableAmountWon), 1n);
}

// Only the independently confirmed 1..12-month bonus average uses this entry
// point. Ordinary salary facts and their public result shape remain unchanged.
export function prepareFractionalMonthlyWageTaxBasis(input, taxableAmountFraction) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail("WITHHOLDING_INPUT_INVALID", "세금 계산에 필요한 사실을 확인해주세요.");
  const facts = normalizeStaffWithholdingFacts({ ...input, taxableAmountWon: null });
  delete facts.taxableAmountWon;
  let amount = null, denominator = 1n;
  if (!absent(taxableAmountFraction)) {
    const fraction = taxableAmountFraction;
    if (!fraction || typeof fraction !== "object" || Array.isArray(fraction)
      || typeof fraction.numerator !== "string" || !/^(0|[1-9]\d{0,13})$/.test(fraction.numerator)
      || !Number.isSafeInteger(fraction.denominator) || fraction.denominator < 1 || fraction.denominator > 12)
      fail("WITHHOLDING_FRACTION_INVALID", "평균 과세 급여의 분자와 1~12의 분모를 확인해주세요.");
    amount = BigInt(fraction.numerator);
    denominator = BigInt(fraction.denominator);
    if (amount > BigInt(MAX_WON) * denominator)
      fail("WITHHOLDING_INPUT_INVALID", "평균 과세 급여가 계산 가능한 금액 범위를 벗어났습니다.");
  }
  facts.taxableAmountFraction = amount === null ? null : { numerator: amount.toString(), denominator: Number(denominator) };
  return prepareWageTaxBasis(facts, amount, denominator);
}

const legalSources = Object.freeze({
  nationalRounding: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=276079&efYd=20260102",
  salaryRatio: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=290841&efYd=20261001",
  nationalMinimum: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=280405&efYd=20260701",
  businessRate: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=280405&efYd=20260701",
  businessMinimumException: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=290841&efYd=20261001",
  localRate: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=282559&efYd=20260701",
  localRounding: "https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq=276363&efYd=20260102",
});
export { legalSources as STAFF_WITHHOLDING_LEGAL_SOURCES };
export const STAFF_PERSONAL_SERVICE_RULE = Object.freeze({
  id: "kr-resident-personal-service-2024-07", effectiveFrom: "2024-07-01", effectiveUntil: null,
  verifiedOn: STAFF_WITHHOLDING_VERIFIED_ON, sources: legalSources, localRounding: "truncate_below_ten_won_per_person",
});

function pending(facts, missing) {
  return { schema: STAFF_WITHHOLDING_SCHEMA, status: "pending", facts, missing, rule: null,
    nationalTaxWon: null, localIncomeTaxWon: null, totalTaxWon: null };
}
export function finalizeStaffWithholdingTaxes(fraction, waiveBelowThousand) {
  if (!fraction || typeof fraction !== "object" || Array.isArray(fraction)
    || typeof fraction.numerator !== "string" || !/^(0|[1-9]\d*)$/.test(fraction.numerator)
    || !Number.isSafeInteger(fraction.denominator) || fraction.denominator <= 0 || typeof waiveBelowThousand !== "boolean")
    fail("WITHHOLDING_FRACTION_INVALID", "최종 끝수 처리에는 확인된 비음수 세액 분수가 필요합니다.");
  const tenWon = 10n;
  const truncated = BigInt(fraction.numerator) / (BigInt(fraction.denominator) * tenWon) * tenWon;
  const waived = waiveBelowThousand && truncated < 1000n;
  const nationalTax = waived ? 0n : truncated;
  // Local Accounting Act art. 55 permits truncation. This product uses that
  // method per individual; a combined remittance can have a different remainder.
  const localTax = nationalTax / 100n * tenWon;
  if (nationalTax + localTax > BigInt(Number.MAX_SAFE_INTEGER))
    fail("WITHHOLDING_INPUT_INVALID", "최종 세액이 계산 가능한 금액 범위를 벗어났습니다.");
  return { nationalTaxWon: Number(nationalTax), localIncomeTaxWon: Number(localTax),
    totalTaxWon: Number(nationalTax + localTax), nationalBeforeMinimumWon: Number(truncated), minimumWaived: waived && truncated > 0n };
}

// An individual ordinary withholding calculation, not a classification of the
// worker, insurance calculation, year-end settlement, tax filing or payment.
export function calculateStaffWithholding(input = {}) {
  const facts = normalizeStaffWithholdingFacts(input);
  const missing = Object.entries(facts).filter(([, value]) => value === null).map(([field]) => field);
  if (missing.length) return pending(facts, missing);
  if (facts.incomeType === "resident_monthly_salary") {
    const prepared = prepareMonthlyWageTaxBasis(facts);
    if (prepared.status !== "ready") return pending(facts, prepared.missing);
    return { schema: STAFF_WITHHOLDING_SCHEMA, status: "ready", facts, missing: [],
      rule: { ...prepared.rule, verifiedOn: STAFF_WITHHOLDING_VERIFIED_ON, sources: legalSources,
        localRounding: "truncate_below_ten_won_per_person" },
      calculation: { tableBandWon: prepared.tableBandWon, childCreditWon: prepared.childCreditWon,
        nationalTaxFraction: prepared.nationalTaxFraction },
      ...finalizeStaffWithholdingTaxes(prepared.nationalTaxFraction, true) };
  }
  // This released rule is verified for payments from the July 2024 amendment.
  // Earlier payments need their own historical rule; do not assume a current
  // exemption or silently reuse this exception for other business income.
  if (facts.paidOn < STAFF_PERSONAL_SERVICE_RULE.effectiveFrom) return pending(facts, ["applicableRule"]);
  const fraction = { numerator: (BigInt(facts.taxableAmountWon) * 3n).toString(), denominator: 100 };
  return { schema: STAFF_WITHHOLDING_SCHEMA, status: "ready", facts, missing: [],
    rule: { ...STAFF_PERSONAL_SERVICE_RULE },
    calculation: { nationalRate: { numerator: 3, denominator: 100 }, nationalTaxFraction: fraction },
    ...finalizeStaffWithholdingTaxes(fraction, false) };
}
