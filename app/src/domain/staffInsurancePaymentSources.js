import { canonicalizeJson } from "./deviceSync.js";
import { buildStaffPaymentReference, validateStaffPaymentHistory } from "./staffPaymentRecords.js";
import { settlementCleanupKey } from "./employeeRetention.js";
import { STAFF_INSURANCE_CODES } from "./staffInsuranceDeductions.js";

export const STAFF_INSURANCE_PAYMENT_SOURCES_SCHEMA = "BC-STAFF-INSURANCE-PAYMENT-SOURCES-1";
export const STAFF_INSURANCE_PAYMENT_LOOKUP_MEANING = "insurance_coverage_month_not_settlement_or_payment_month";
export const staffInsurancePaymentFail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const fail = staffInsurancePaymentFail;
const id = value => typeof value === "string" && !!value.trim() && value.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(value);
const month = value => typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && !value.startsWith("0000");
const date = value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && value >= "1900-01-01"
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const compareId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
export const staffInsurancePaymentEqual = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);

export function validateStaffInsurancePaymentQuery(input) {
  if (!input || !id(input.staffId) || !month(input.coverageMonth) || !date(input.paidThrough))
    fail("INSURANCE_PAYMENT_INPUT_INVALID", "현재 직원·보험 적용 월과 실제 지급 기록의 기준일을 확인해주세요.");
  return { staffId: input.staffId, coverageMonth: input.coverageMonth, paidThrough: input.paidThrough };
}

function project(row, query) {
  const complete = Object.hasOwn(row.facts, "deductionBreakdown");
  return { id: row.id, paymentId: row.paymentId, revision: row.revision, previousId: row.previousId, status: row.status,
    settlementMonth: row.month, paidOn: row.facts.paidOn,
    reference: { settlementId: row.reference.settlementId, settlementRevision: row.reference.settlementRevision,
      incomeType: row.reference.incomeType },
    breakdownState: complete ? "complete" : "unknown",
    insuranceItems: complete ? row.facts.deductionBreakdown.insuranceItems
      .filter(item => item.coverageMonth === query.coverageMonth).map(item => ({ ...item })) : [],
    inclusion: row.status === "voided" ? "voided" : row.facts.paidOn > query.paidThrough ? "after_paid_through"
      : complete ? "included" : "unknown_breakdown" };
}

function subtotals(records, coverageMonth) {
  const included = records.filter(row => row.inclusion === "included");
  return STAFF_INSURANCE_CODES.map(insurance => {
    const recordAmounts = included.map(row => {
      const item = row.insuranceItems.find(item => item.insurance === insurance);
      return { recordId: row.id, paymentId: row.paymentId, amountWon: item?.amountWon ?? 0,
        state: item ? "recorded_amount" : "no_item_in_this_payment" };
    });
    const sum = recordAmounts.reduce((value, item) => value + BigInt(item.amountWon), 0n);
    if (sum > 1_000_000_000_000n) fail("INSURANCE_PAYMENT_AMOUNT_INVALID", "확인된 보험 공제 소계가 기록 한도를 넘습니다.");
    return { insurance, coverageMonth, recordAmounts, confirmedSubtotalWon: included.length ? Number(sum) : null };
  });
}

// Synchronous source interpretation for an already authorized caller. This does
// not authenticate the target, certify complete monthly records, or authorize a
// later deduction. Whole histories/originals are runtime comparison evidence;
// only `body` is returned to the caller of the storage service.
export function collectStaffInsurancePaymentSources(rows, staff, actor, input) {
  const query = validateStaffInsurancePaymentQuery(input);
  if (!staff.some(row => row.id === query.staffId && row.storeId === actor.storeId))
    fail("INSURANCE_PAYMENT_STAFF_MISSING", "현재 매장의 직원 연결을 확인할 수 없습니다.");
  const byId = new Map(rows.map(row => [row.id, row])), byMonth = new Map();
  for (const row of rows.filter(row => row.kind === "staff-payment-record" && row.storeId === actor.storeId && row.staffId === query.staffId)) {
    if (!month(row.month)) fail("INSURANCE_PAYMENT_SOURCE_INVALID", "실제 지급 이력의 정산 월을 확인할 수 없습니다.");
    if (!byMonth.has(row.month)) byMonth.set(row.month, []);
    byMonth.get(row.month).push(row);
  }
  const monthsToRead = new Set(byMonth.keys());
  for (const row of rows.filter(row => row.kind === "employee-settlement-cleaned" && row.storeId === actor.storeId && row.staffId === query.staffId)) {
    if (!month(row.month) || row.id !== settlementCleanupKey(actor.storeId, query.staffId, row.month))
      fail("INSURANCE_PAYMENT_SOURCE_INVALID", "직원·정산 월의 정리 표식을 확인할 수 없습니다.");
    monthsToRead.add(row.month);
  }
  const months = [], records = [], evidence = [], unconfirmed = [{ reason: "whole_month_scope_unconfirmed" }];
  for (const settlementMonth of [...monthsToRead].sort()) {
    const history = (byMonth.get(settlementMonth) ?? []).sort((a, b) => a.expectedVersion - b.expectedVersion);
    const marker = byId.get(settlementCleanupKey(actor.storeId, query.staffId, settlementMonth));
    const originalIds = [...new Set(history.map(row => row.reference?.settlementId).filter(id))].sort();
    const originals = originalIds.map(settlementId => ({ settlementId, row: byId.get(settlementId) ?? null }));
    if (marker) {
      if (marker.kind !== "employee-settlement-cleaned" || marker.storeId !== actor.storeId || marker.staffId !== query.staffId || marker.month !== settlementMonth)
        fail("INSURANCE_PAYMENT_SOURCE_INVALID", "정리 표식의 매장·직원·정산 월이 다릅니다.");
      months.push({ settlementMonth, state: "cleaned", historyCount: null, recordCount: null });
      unconfirmed.push({ reason: "cleaned_settlement_month", settlementMonth });
      // Restored rows under a tombstone remain excluded, even when their former
      // original is gone. They still participate in the current-source digest.
      evidence.push({ settlementMonth, marker, history, originals }); continue;
    }
    const latest = validateStaffPaymentHistory(history);
    for (const row of history) {
      const sheet = byId.get(row.reference.settlementId);
      if (!sheet || !staffInsurancePaymentEqual(buildStaffPaymentReference(sheet), row.reference))
        fail("INSURANCE_PAYMENT_REFERENCE_CHANGED", "실제 지급 기록이 참조한 확정 정산표의 원문을 확인할 수 없습니다.");
    }
    const values = [...latest.values()].sort(compareId).map(row => project(row, query));
    months.push({ settlementMonth, state: "available", historyCount: history.length, recordCount: values.length });
    records.push(...values); evidence.push({ settlementMonth, history, originals });
  }
  if (!records.length) unconfirmed.push({ reason: "no_available_payment_records" });
  for (const row of records.filter(row => row.inclusion === "unknown_breakdown"))
    unconfirmed.push({ reason: "payment_breakdown_unknown", recordId: row.id, settlementMonth: row.settlementMonth });
  return { body: { schema: STAFF_INSURANCE_PAYMENT_SOURCES_SCHEMA, status: "candidate", storeId: actor.storeId, staffId: query.staffId,
    selection: { coverageMonth: query.coverageMonth, paidThrough: query.paidThrough, meaning: STAFF_INSURANCE_PAYMENT_LOOKUP_MEANING },
    months, records, insurances: subtotals(records, query.coverageMonth), coverageCompleteness: "unconfirmed",
    subtotalMeaning: "known_actual_payment_records_only", payrollOffset: "not_performed", unconfirmed }, evidence };
}
