import { businessMonth } from "./businessOperations.js";
import { canonicalizeJson } from "./deviceSync.js";
import { documentHashValid } from "./headquartersDocuments.js";
import { validateStaffPaymentReference, validateStaffPaymentFacts } from "./staffPaymentRecords.js";
import { WAGE_TAX_SOURCE_DOCUMENTS } from "./staffWithholdingTable.js";

export const STAFF_BONUS_PAYMENT_SOURCES_SCHEMA = "BC-STAFF-BONUS-PAYMENT-SOURCES-1";
export const STAFF_BONUS_PAYMENT_SELECTION_SCHEMA = "BC-STAFF-BONUS-PAYMENT-SELECTION-1";
export const STAFF_BONUS_PAYMENT_LOOKUP_MEANING = "settlement_month_lookup_not_bonus_period";
export const staffBonusPaymentFail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const fail = staffBonusPaymentFail;
const amountKeys = ["grossWon", "paidAmountWon", "taxableAmountWon", "nationalTaxWon", "localIncomeTaxWon"];
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const id = value => typeof value === "string" && !!value.trim() && value.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(value);
const date = value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && value >= "1900-01-01"
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
export const staffBonusPaymentEqual = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const eligibility = (row, paidThrough) => row.status === "voided" ? "voided" : row.facts.paidOn > paidThrough ? "after_paid_through"
  : row.reference.incomeType === "resident_personal_service" ? "unsupported_income_type" : "eligible";

export function validateStaffBonusPaymentQuery(input) {
  if (!input || !id(input.staffId) || !date(input.paidThrough))
    fail("BONUS_PAYMENT_INPUT_INVALID", "현재 매장의 직원과 실제 지급 기록을 찾을 날짜를 확인해주세요.");
  businessMonth(input.fromMonth); businessMonth(input.toMonth);
  if (input.fromMonth > input.toMonth)
    fail("BONUS_PAYMENT_INPUT_INVALID", "자료를 찾을 정산 월의 시작과 끝을 확인해주세요.");
  return { staffId: input.staffId, fromMonth: input.fromMonth, toMonth: input.toMonth, paidThrough: input.paidThrough };
}

export function staffBonusPaymentMonths(fromMonth, toMonth) {
  const [y, m] = fromMonth.split("-").map(Number), [lastY, lastM] = toMonth.split("-").map(Number), result = [];
  for (let n = y * 12 + m - 1; n <= lastY * 12 + lastM - 1; n++)
    result.push(`${String(Math.floor(n / 12)).padStart(4, "0")}-${String(n % 12 + 1).padStart(2, "0")}`);
  return result;
}

// Only the current immutable-payment revision is projected. A bonus original
// adds its limited period/tax basis; reasons, managers and the complete
// settlement snapshot remain outside this calculation-source projection.
export function validateStaffBonusPaymentBasis(basis) {
  if (!exact(basis, ["appliedPeriod", "taxFacts", "wageRule", "currentBonusTaxableWon"])
    || basis.appliedPeriod !== null && (!exact(basis.appliedPeriod, ["from", "through", "meaning"])
      || !date(basis.appliedPeriod.from) || !date(basis.appliedPeriod.through) || basis.appliedPeriod.from > basis.appliedPeriod.through
      || !["whole_calendar_months", "inclusive_midnight_to_end_of_day"].includes(basis.appliedPeriod.meaning))
    || !exact(basis.taxFacts, ["withheldOn", "familyCount", "childCount", "withholdingPercent"])
    || !date(basis.taxFacts.withheldOn) || !Number.isSafeInteger(basis.taxFacts.familyCount) || basis.taxFacts.familyCount < 1
    || !Number.isSafeInteger(basis.taxFacts.childCount) || basis.taxFacts.childCount < 0 || basis.taxFacts.childCount >= basis.taxFacts.familyCount
    || ![80, 100, 120].includes(basis.taxFacts.withholdingPercent)
    || !exact(basis.wageRule, ["id", "effectiveFrom", "effectiveUntil", "source"])
    || !id(basis.wageRule.id) || !date(basis.wageRule.effectiveFrom)
    || basis.wageRule.effectiveUntil !== null && !date(basis.wageRule.effectiveUntil)
    || !WAGE_TAX_SOURCE_DOCUMENTS.some(source => staffBonusPaymentEqual(source, basis.wageRule.source))
    || !Number.isSafeInteger(basis.currentBonusTaxableWon) || basis.currentBonusTaxableWon < 0 || basis.currentBonusTaxableWon > 1_000_000_000_000)
    fail("BONUS_PAYMENT_SOURCE_INVALID", "원 확정표의 상여 기간·세금 기준을 확인해주세요.");
  return basis;
}

export function projectStaffBonusPayment(row, paidThrough, original = null) {
  // The collector has already verified the immutable original through
  // buildStaffPaymentReference. Keep only facts needed to compare this period
  // and tax basis, never its complete snapshot or free-text payment history.
  const bonus = original?.snapshot?.terms?.bonusSettlement;
  let bonusBasis;
  if (bonus) {
    const periods = bonus.calculation.periods.items;
    bonusBasis = validateStaffBonusPaymentBasis({
      appliedPeriod: periods.length && periods.every(item => staffBonusPaymentEqual(item.appliedPeriod, periods[0].appliedPeriod))
        ? structuredClone(periods[0].appliedPeriod) : null,
      taxFacts: structuredClone(bonus.calculation.inputs.taxFacts), wageRule: structuredClone(bonus.calculation.tax.rule.wageRule),
      currentBonusTaxableWon: bonus.calculation.inputs.sameMonthBonuses.items
        .filter(item => item.processing.state === "unprocessed").reduce((sum, item) => sum + item.taxableWon, 0),
    });
  }
  return { id: row.id, paymentId: row.paymentId, revision: row.revision, previousId: row.previousId,
    status: row.status, storeId: row.storeId, staffId: row.staffId, month: row.month,
    reference: structuredClone(row.reference), facts: { ...Object.fromEntries(["paidOn", ...amountKeys].map(key => [key, row.facts[key]])),
      ...(Object.hasOwn(row.facts, "deductionBreakdown") ? { deductionBreakdown: structuredClone(row.facts.deductionBreakdown) } : {}) },
    recordedAt: row.recordedAt, eligibility: eligibility(row, paidThrough), ...(bonusBasis ? { bonusBasis } : {}) };
}

function validateSources(sources) {
  if (!exact(sources, ["schema", "status", "storeId", "staffId", "staffName", "selection", "sourceHash", "months", "records"])
    || sources.schema !== STAFF_BONUS_PAYMENT_SOURCES_SCHEMA || sources.status !== "candidate"
    || !id(sources.storeId) || !id(sources.staffId) || typeof sources.staffName !== "string" || !sources.staffName.trim()
    || !documentHashValid(sources.sourceHash) || !Array.isArray(sources.months) || !Array.isArray(sources.records)
    || !exact(sources.selection, ["fromMonth", "toMonth", "paidThrough", "meaning"])
    || sources.selection.meaning !== STAFF_BONUS_PAYMENT_LOOKUP_MEANING)
    fail("BONUS_PAYMENT_SOURCE_INVALID", "확인한 실제 지급 후보와 자료 조회 범위를 다시 읽어주세요.");
  const query = validateStaffBonusPaymentQuery({ ...sources.selection, staffId: sources.staffId });
  const wanted = staffBonusPaymentMonths(query.fromMonth, query.toMonth), monthMap = new Map();
  if (sources.months.length !== wanted.length) fail("BONUS_PAYMENT_SOURCE_INVALID", "조회 월의 미확인 상태가 빠져 있습니다.");
  sources.months.forEach((month, index) => {
    if (!exact(month, ["month", "state", "historyCount", "recordCount", "eligibleCount"]) || month.month !== wanted[index]
      || !["available", "missing", "cleaned"].includes(month.state)
      || (month.state === "available" ? ![month.historyCount, month.recordCount, month.eligibleCount].every(Number.isSafeInteger)
        || month.recordCount < 1 || month.historyCount < month.recordCount || month.eligibleCount < 0 || month.eligibleCount > month.recordCount
        : [month.historyCount, month.recordCount, month.eligibleCount].some(value => value !== null)))
      fail("BONUS_PAYMENT_SOURCE_INVALID", "자료가 없는 월과 정리한 월을 확인된 0원으로 사용하지 않습니다.");
    monthMap.set(month.month, month);
  });
  const ids = new Set(), payments = new Set();
  for (const row of sources.records) {
    if (!exact(row, ["id", "paymentId", "revision", "previousId", "status", "storeId", "staffId", "month", "reference", "facts", "recordedAt", "eligibility",
      ...(Object.hasOwn(row ?? {}, "bonusBasis") ? ["bonusBasis"] : [])])
      || !id(row.id) || !id(row.paymentId) || ids.has(row.id) || payments.has(row.paymentId)
      || !Number.isSafeInteger(row.revision) || row.revision < 1 || (row.revision === 1 ? row.previousId !== null : !id(row.previousId))
      || !["recorded", "voided"].includes(row.status) || row.storeId !== sources.storeId || row.staffId !== sources.staffId
      || monthMap.get(row.month)?.state !== "available" || !exact(row.facts, ["paidOn", ...amountKeys,
        ...(Object.hasOwn(row.facts ?? {}, "deductionBreakdown") ? ["deductionBreakdown"] : [])]))
      fail("BONUS_PAYMENT_SOURCE_INVALID", "현재 직원·매장의 지급 건별 최신 후보만 선택할 수 있습니다.");
    validateStaffPaymentReference(row.reference);
    if (Object.hasOwn(row, "bonusBasis")) validateStaffBonusPaymentBasis(row.bonusBasis);
    if (row.reference.storeId !== row.storeId || row.reference.staffId !== row.staffId || row.reference.month !== row.month)
      fail("BONUS_PAYMENT_SOURCE_INVALID", "지급 후보의 확정표 참조와 대상이 다릅니다.");
    validateStaffPaymentFacts({ ...row.facts, reason: "" }, { now: row.recordedAt });
    const expected = eligibility(row, query.paidThrough);
    if (row.eligibility !== expected) fail("BONUS_PAYMENT_SOURCE_INVALID", "취소·지급일 범위 밖의 기록을 후보로 바꾸지 않습니다.");
    ids.add(row.id); payments.add(row.paymentId);
  }
  for (const month of sources.months) {
    const records = sources.records.filter(row => row.month === month.month);
    if (month.state === "available" && (month.recordCount !== records.length || month.eligibleCount !== records.filter(row => row.eligibility === "eligible").length)
      || month.state !== "available" && records.length)
      fail("BONUS_PAYMENT_SOURCE_INVALID", "월별 현재 기록과 제외 상태가 맞지 않습니다.");
  }
}

export function sumSelectedStaffBonusPayments(sources, { recordIds } = {}) {
  validateSources(sources);
  if (!Array.isArray(recordIds) || !recordIds.every(id) || new Set(recordIds).size !== recordIds.length)
    fail("BONUS_PAYMENT_SELECTION_INVALID", "명시 선택한 지급 기록을 중복 없이 확인해주세요.");
  const orderedIds = [...recordIds].sort(), byId = new Map(sources.records.map(row => [row.id, row])), chosen = orderedIds.map(id => byId.get(id));
  if (chosen.some(row => !row || row.status !== "recorded" || row.eligibility !== "eligible"))
    fail("BONUS_PAYMENT_SELECTION_INVALID", "다른 직원·옛 차수·취소·지급일 범위 밖·확인된 사업소득 기록은 합산하지 않습니다.");
  const total = key => {
    if (!chosen.length) return null;
    const sum = chosen.reduce((value, row) => value + BigInt(row.facts[key]), 0n);
    if (sum > 1_000_000_000_000n) fail("BONUS_PAYMENT_AMOUNT_INVALID", "선택한 실제 지급 금액의 합계가 계산 한도를 넘습니다.");
    return Number(sum);
  };
  return { schema: STAFF_BONUS_PAYMENT_SELECTION_SCHEMA, status: chosen.length ? "candidate" : "pending",
    storeId: sources.storeId, staffId: sources.staffId, selection: { ...sources.selection }, sourceHash: sources.sourceHash,
    recordIds: orderedIds, incomeTypes: [...new Set(chosen.map(row => row.reference.incomeType))],
    taxableRecordedWon: total("taxableAmountWon"), withheldNationalRecordedWon: total("nationalTaxWon"),
    periodMonthCount: null, regularWageAllocation: "unconfirmed", periodCompleteness: "unconfirmed" };
}
