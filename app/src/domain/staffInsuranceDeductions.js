// Recorded payroll facts only. These codes do not certify eligibility, a legal
// premium calculation, actual insurer payment, or the lawfulness of a deduction.
export const STAFF_INSURANCE_CODES = Object.freeze(["pension", "health", "longTermCare", "employment", "industrialAccident"]);
export const STAFF_INSURANCE_DEDUCTION_LABELS = Object.freeze({
  pension: "국민연금", health: "건강보험", longTermCare: "장기요양보험", employment: "고용보험", industrialAccident: "산재보험",
});
const MAX_WON = 1_000_000_000_000;
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const money = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_WON;
const fail = message => { throw Object.assign(new Error(message), { code: "STAFF_PAYMENT_DEDUCTION_INVALID" }); };

// The optional field must be omitted when unknown. A null/empty object is not a
// complete zero allocation. An explicit empty items list with otherDeductionWon
// is complete only when it accounts for the exact non-tax deduction remainder.
export function validateStaffInsuranceDeductions(breakdown, facts) {
  if (!exact(breakdown, ["insuranceItems", "otherDeductionWon"]) || !Array.isArray(breakdown.insuranceItems)
    || !money(breakdown.otherDeductionWon)
    || !["grossWon", "paidAmountWon", "nationalTaxWon", "localIncomeTaxWon"].every(key => money(facts?.[key])))
    fail("실제 보험별 공제 내역과 기타 공제액을 빠짐없이 입력해주세요. 미확인은 0원이 아닙니다.");
  const seen = new Set(), items = [];
  let total = BigInt(breakdown.otherDeductionWon);
  for (const item of breakdown.insuranceItems) {
    if (!exact(item, ["insurance", "coverageMonth", "amountWon"]) || !STAFF_INSURANCE_CODES.includes(item.insurance)
      || typeof item.coverageMonth !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(item.coverageMonth) || item.coverageMonth.startsWith("0000")
      || !money(item.amountWon)) fail("보험 종류·적용 월과 실제 공제액을 확인해주세요.");
    const key = `${item.insurance}:${item.coverageMonth}`;
    if (seen.has(key)) fail("같은 보험 종류와 적용 월의 실제 공제 내역을 중복 기록하지 않습니다.");
    seen.add(key); total += BigInt(item.amountWon);
    if (total > BigInt(MAX_WON)) fail("보험과 기타 공제 합계가 기록 한도를 넘습니다.");
    items.push({ insurance: item.insurance, coverageMonth: item.coverageMonth, amountWon: item.amountWon });
  }
  const remainder = BigInt(facts.grossWon) - BigInt(facts.paidAmountWon) - BigInt(facts.nationalTaxWon) - BigInt(facts.localIncomeTaxWon);
  if (remainder < 0n || total !== remainder) fail("보험 합계와 기타 공제액이 실제 지급·세금 외의 공제 차액과 맞지 않습니다.");
  return { insuranceItems: items, otherDeductionWon: breakdown.otherDeductionWon };
}
