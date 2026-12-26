import { canonicalizeJson } from "./deviceSync.js";
import { STAFF_INSURANCE_CODES } from "./staffInsuranceDeductions.js";

const MAX_WON = 1_000_000_000_000;
const money = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_WON;
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const invalid = message => fail("SETTLEMENT_INSURANCE_ITEMS_INVALID", message);
const itemKey = item => `${item.insurance}:${item.coverageMonth}`;
function total(items) {
  const sum = items.reduce((value, item) => value + BigInt(item.amountWon), 0n);
  if (sum > BigInt(MAX_WON)) invalid("예정 보험 공제 합계가 금액 한도를 넘습니다.");
  return Number(sum);
}
export function validateStaffSettlementInsuranceItems(input) {
  if (!Array.isArray(input)) invalid("예정 보험 내역이 미확인입니다. 빈 객체나 미입력을 0원으로 사용하지 않습니다.");
  const seen = new Set(), items = [];
  for (const item of input) {
    if (!exact(item, ["insurance", "coverageMonth", "amountWon"]) || !STAFF_INSURANCE_CODES.includes(item.insurance)
      || typeof item.coverageMonth !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(item.coverageMonth)
      || item.coverageMonth.startsWith("0000") || !money(item.amountWon))
      invalid("예정 보험의 종류·적용 월과 확인된 정수 금액을 입력해주세요.");
    const key = itemKey(item);
    if (seen.has(key)) invalid("같은 보험 종류·적용 월의 예정 내역을 중복 넣지 않습니다.");
    seen.add(key); items.push({ insurance: item.insurance, coverageMonth: item.coverageMonth, amountWon: item.amountWon });
  }
  total(items); return items;
}

// A settlement line is a planned deduction, not an actual-payment breakdown.
// Omission remains unknown. Explicit [] is valid only for a zero-valued line.
export function normalizeStaffSettlementInsuranceRow(row) {
  if (!row || !Object.hasOwn(row, "insuranceItems")) return {};
  if (row.kind !== "social_insurance" || !money(row.amount))
    invalid("보험 내역은 사회보험 공제 행에만 보관합니다. 다른 공제 종류로 바꾸면서 내역을 버리지 않습니다.");
  const insuranceItems = validateStaffSettlementInsuranceItems(row.insuranceItems);
  if (total(insuranceItems) !== row.amount) invalid("보험별 예정 내역 합계가 해당 공제 행의 금액과 다릅니다.");
  return { insuranceItems };
}

export function assertStaffSettlementInsuranceDeductions(deductions) {
  // Different manual rows may describe separate parts of the same planned
  // insurance/month. Uniqueness applies inside each row, not across rows.
  for (const row of deductions) normalizeStaffSettlementInsuranceRow(row);
}

// Replace only explicitly supplied planned allocations. This never determines
// a monthly balance, paid/current scope, insurance eligibility, or actual facts.
export function replaceStaffSettlementInsuranceItems(currentDeductions, { expectedDeductions, items } = {}) {
  if (!Array.isArray(currentDeductions) || !Array.isArray(expectedDeductions) || currentDeductions.length > 50)
    fail("SETTLEMENT_INPUT_INVALID", "현재 공제 원행과 준비 당시 원행을 50개 이내로 확인해주세요.");
  let matches;
  try { matches = canonicalizeJson(currentDeductions) === canonicalizeJson(expectedDeductions); }
  catch { fail("SETTLEMENT_INPUT_INVALID", "공제 원행·순서와 부가 자료를 확인해주세요."); }
  if (!matches) fail("SETTLEMENT_INSURANCE_STALE", "공제 행의 이름·금액·구분·순서 또는 보험 내역이 바뀌었습니다. 다시 준비해주세요.");
  for (const row of currentDeductions) {
    if (!row || typeof row.label !== "string" || !row.label.trim() || row.label.trim().length > 160 || !money(row.amount)
      || row.kind !== undefined && !["income_tax", "local_income_tax", "social_insurance", "other"].includes(row.kind))
      fail("SETTLEMENT_INPUT_INVALID", "공제 원행의 이름·금액과 구분을 확인해주세요.");
  }
  assertStaffSettlementInsuranceDeductions(currentDeductions);
  const imports = validateStaffSettlementInsuranceItems(items), result = structuredClone(currentDeductions);
  if (!imports.length) {
    if (result.reduce((value, row) => value + BigInt(row.amount), 0n) > BigInt(MAX_WON))
      fail("SETTLEMENT_AMOUNT_INVALID", "공제 합계가 금액 한도를 넘습니다.");
    return result;
  }
  if (result.some(row => row.kind === undefined || row.kind === "social_insurance" && !Object.hasOwn(row, "insuranceItems")))
    fail("SETTLEMENT_INSURANCE_CLASSIFICATION_REQUIRED", "기존 공제의 종류와 사회보험별 적용 월 내역을 먼저 구분해주세요. 이름이나 합계로 겹침을 추측하지 않습니다.");
  const selected = new Map(imports.map(item => [itemKey(item), item])), inserted = new Set();
  const replaced = result.flatMap(row => {
    if (row.kind !== "social_insurance" || !row.insuranceItems.some(item => selected.has(itemKey(item)))) return [row];
    const remaining = row.insuranceItems.flatMap(item => {
      const key = itemKey(item);
      if (!selected.has(key)) return [item];
      if (inserted.has(key)) return [];
      inserted.add(key); return [selected.get(key)];
    });
    return remaining.length ? [{ ...row, amount: total(remaining), insuranceItems: remaining }] : [];
  });
  const newItems = imports.filter(item => !inserted.has(itemKey(item)));
  if (newItems.length) replaced.push({ label: "선택한 사회보험 예정 공제", kind: "social_insurance", amount: total(newItems), insuranceItems: newItems });
  if (replaced.length > 50) fail("SETTLEMENT_INPUT_INVALID", "선택 보험을 반영한 공제 행이 50개를 넘습니다.");
  const sum = replaced.reduce((value, row) => value + BigInt(row.amount), 0n);
  if (sum > BigInt(MAX_WON)) fail("SETTLEMENT_AMOUNT_INVALID", "공제 합계가 금액 한도를 넘습니다.");
  assertStaffSettlementInsuranceDeductions(replaced);
  return replaced;
}
