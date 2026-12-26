import { canonicalizeJson } from "./deviceSync.js";
import { normalizeStaffSocialInsuranceFacts } from "./staffSocialInsurance.js";
import { STAFF_INSURANCE_CODES } from "./staffInsuranceDeductions.js";
import { settlementCleanupKey } from "./employeeRetention.js";
import { normalizeStaffPayrollBasis, validateStaffPayrollBasis, staffPayrollFixedPayDefaultWon } from "./staffPayrollBasis.js";

export const STAFF_INSURANCE_PROFILE_SCHEMA = "BC-STAFF-INSURANCE-PROFILE-1";
export const STAFF_INSURANCE_CALCULATION_SCHEMA = "BC-STAFF-INSURANCE-PREPARATION-1";
export const staffInsuranceProfileFail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const fail = staffInsuranceProfileFail;
export const staffInsuranceProfileEqual = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const same = staffInsuranceProfileEqual;
const clone = value => structuredClone(value);
const monthlyTypes = new Set(["assessed_employee_amount", "payment_remuneration", "exception"]);
const reusable = (code, type) => type === "ordinary_month" || code === "employment" && type === "monthly_average_notice";
const maxWon = 1_000_000_000_000;

export function staffInsuranceProfileMonth(value) {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value))
    fail("INSURANCE_PROFILE_INPUT_INVALID", "보험 기준의 적용 월을 확인해주세요.");
  return value;
}
function id(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 256 || /[\u0000-\u001f]/.test(value))
    fail("INSURANCE_PROFILE_INPUT_INVALID", "대상 직원과 저장 요청을 확인해주세요.");
  return value;
}
export const staffInsuranceProfileId = (storeId, intentId) => `staff-insurance-profile:${JSON.stringify([storeId, intentId])}`;
const end = period => period.throughMonth ?? "9999-12";
const includes = (period, month) => typeof month === "string" && period.fromMonth <= month && month <= end(period);
export const staffInsuranceProfileWithin = (row, month) => row.effectivePeriods.some(period => includes(period, month));
export const staffInsuranceProfileIntersects = (row, fromMonth, throughMonth) => row.effectivePeriods.some(period => period.fromMonth <= throughMonth && end(period) >= fromMonth);

function periods(values) {
  if (!Array.isArray(values) || !values.length) fail("INSURANCE_PROFILE_RECORD_INVALID", "보험 기준의 남은 적용 기간을 확인할 수 없습니다.");
  const result = Array.from(values, value => {
    if (!value || Object.keys(value).length !== 2 || !Object.hasOwn(value, "fromMonth") || !Object.hasOwn(value, "throughMonth"))
      fail("INSURANCE_PROFILE_RECORD_INVALID", "보험 기준의 적용 기간이 맞지 않습니다.");
    const fromMonth = staffInsuranceProfileMonth(value.fromMonth), throughMonth = value.throughMonth === null ? null : staffInsuranceProfileMonth(value.throughMonth);
    if (throughMonth !== null && fromMonth > throughMonth) fail("INSURANCE_PROFILE_INPUT_INVALID", "적용 시작 월은 종료 월보다 뒤일 수 없습니다.");
    return { fromMonth, throughMonth };
  });
  if (result.some((value, index) => index && end(result[index - 1]) >= value.fromMonth))
    fail("INSURANCE_PROFILE_RECORD_INVALID", "보험 기준의 적용 기간이 겹치거나 순서가 맞지 않습니다.");
  return result;
}

// A reusable decided base has a validity interval, not an assessment month.
// Individual assessments and payment remuneration keep their own exact month.
function profileFacts(value, effectivePeriods, stored = false) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some(key => !["applicationType", ...STAFF_INSURANCE_CODES].includes(key)))
    fail("INSURANCE_PROFILE_INPUT_INVALID", "보험별 가입과 확인된 기준만 저장해주세요.");
  const month = effectivePeriods[0].fromMonth;
  const normalized = normalizeStaffSocialInsuranceFacts({ ...value, coverageMonth: month });
  delete normalized.coverageMonth;
  for (const code of STAFF_INSURANCE_CODES) {
    const basis = normalized[code].basis;
    const rawInsurance = value[code];
    if (rawInsurance && (Object.keys(rawInsurance).some(key => !["enrollment", "basis"].includes(key))
      || rawInsurance.basis && Object.keys(rawInsurance.basis).some(key => !Object.hasOwn(basis, key))))
      fail("INSURANCE_PROFILE_INPUT_INVALID", "이름·정산 급여·자유서술을 보험 기준 사실에 섞어 저장하지 않습니다.");
    if (reusable(code, basis.type)) {
      if (!stored && basis.month && !effectivePeriods.some(period => includes(period, basis.month)))
        fail("INSURANCE_PROFILE_INPUT_INVALID", "결정 기준액의 적용 월이 저장할 기간과 다릅니다.");
      delete basis.month;
    } else if (monthlyTypes.has(basis.type)) {
      const hasMonthlyFacts = Object.entries(basis).some(([key, value]) => !["type", "month"].includes(key)
        && value !== null && !(key === "irregularScope" && value === "unknown"));
      if (hasMonthlyFacts && !basis.month || basis.month && !effectivePeriods.some(period => includes(period, basis.month)))
        fail("INSURANCE_PROFILE_INPUT_INVALID", "월별 금액·고지·지급일·범위는 정확한 적용 월 안에서만 저장합니다.");
      if (basis.type === "payment_remuneration" && basis.paidOn && basis.month !== basis.paidOn.slice(0, 7))
        fail("INSURANCE_PROFILE_INPUT_INVALID", "지급보수의 월과 이번 지급일이 서로 다릅니다.");
    }
  }
  if (stored && !same(value, normalized)) fail("INSURANCE_PROFILE_RECORD_INVALID", "저장된 보험 사실의 형식이 맞지 않습니다.");
  return normalized;
}
function defaultFixedPay(value) {
  if (value === undefined || value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > maxWon)
    fail("INSURANCE_PROFILE_AMOUNT_INVALID", "확인한 계약 고정급 기본값을 원화 정수로 입력해주세요. 빈칸은 0원이 아닙니다.");
  return value;
}
export function normalizeStaffInsuranceProfileInput(input) {
  if (!input || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)
    fail("INSURANCE_PROFILE_STALE", "최신 직원별 보험 기준을 읽고 저장해주세요.");
  const effectivePeriods = periods([input.effective]);
  return { intentId: id(input.intentId), staffId: id(input.staffId), expectedRevision: input.expectedRevision,
    effectivePeriods, facts: profileFacts(input.facts, effectivePeriods), defaultFixedPayWon: defaultFixedPay(input.defaultFixedPayWon),
    ...(input.payrollBasis !== undefined ? { payrollBasis: normalizeStaffPayrollBasis(input.payrollBasis) } : {}) };
}
export function validateStaffInsuranceProfile(row) {
  if (!row || row.schema !== STAFF_INSURANCE_PROFILE_SCHEMA || row.kind !== "staff-insurance-profile"
    || row.id !== staffInsuranceProfileId(id(row.storeId), id(row.intentId)) || !id(row.staffId)
    || !Number.isSafeInteger(row.revision) || row.revision < 1 || !/^[a-f0-9]{64}$/.test(row.requestHash ?? "")
    || (row.revision === 1) !== (row.previousId === null)
    || row.previousId !== null && (typeof row.previousId !== "string" || !row.previousId.startsWith("staff-insurance-profile:"))
    || !id(row.recordedBy) || typeof row.recordedAt !== "string" || !Number.isFinite(Date.parse(row.recordedAt)))
    fail("INSURANCE_PROFILE_RECORD_INVALID", "저장된 직원 보험 기준의 대상·수정 이력을 확인할 수 없습니다.");
  const effectivePeriods = periods(row.effectivePeriods);
  profileFacts(row.facts, effectivePeriods, true);
  if (Object.hasOwn(row, "payrollBasis")) validateStaffPayrollBasis(row.payrollBasis);
  if (defaultFixedPay(row.defaultFixedPayWon) !== row.defaultFixedPayWon
    || row.cleanupOperationId !== null && typeof row.cleanupOperationId !== "string")
    fail("INSURANCE_PROFILE_RECORD_INVALID", "저장된 보험 기준의 금액·정리 연결이 맞지 않습니다.");
  return row;
}

export function staffInsuranceProfileHistory(operations, storeId, staffId) {
  const history = operations.filter(row => row.kind === "staff-insurance-profile" && row.storeId === storeId && row.staffId === staffId)
    .sort((a, b) => a.revision - b.revision);
  const seen = new Map(), revisions = new Set();
  const receipts = operations.filter(row => row.kind === "employee-settlement-cleanup" && row.storeId === storeId && row.staffId === staffId);
  for (const row of history) {
    validateStaffInsuranceProfile(row);
    if (revisions.has(row.revision) || seen.has(row.id)) fail("INSURANCE_PROFILE_RECORD_INVALID", "보험 기준 수정본이 중복됩니다.");
    if (row.previousId && !seen.has(row.previousId)
      && !receipts.some(receipt => receipt.insuranceProfiles?.some(item => item.id === row.previousId && !item.remainingPeriods.length)))
      fail("INSURANCE_PROFILE_RECORD_INVALID", "보험 기준의 이전본 또는 확인한 정리 근거가 없습니다.");
    if (row.cleanupOperationId) {
      const receipt = receipts.find(item => item.operationId === row.cleanupOperationId);
      const change = receipt?.insuranceProfiles?.find(item => item.id === row.id && item.revision === row.revision);
      if (!change || !same(change.remainingPeriods, row.effectivePeriods))
        fail("INSURANCE_PROFILE_RECORD_INVALID", "보험 기준의 남은 월과 정리 결과가 맞지 않습니다.");
    }
    if (receipts.some(receipt => receipt.insuranceProfiles?.some(item => item.id === row.id)) && !row.cleanupOperationId
      || operations.some(marker => marker.id === settlementCleanupKey(storeId, staffId, marker.month)
        && staffInsuranceProfileWithin(row, marker.month)))
      fail("INSURANCE_PROFILE_RECORD_INVALID", "정리한 보험 기준의 이전 원문이 다시 나타났습니다.");
    seen.set(row.id, row); revisions.add(row.revision);
  }
  return history;
}

export function assertStaffInsuranceProfileNotCleaned(operations, storeId, staffId, effectivePeriods) {
  if (operations.some(row => row.id === settlementCleanupKey(storeId, staffId, row.month)
    && effectivePeriods.some(period => includes(period, row.month))))
    fail("INSURANCE_PROFILE_CLEANED", "정리한 직원·월의 기준입니다. 이전 원문·저장 요청으로 다시 만들거나 계산하지 않습니다.");
}

export function staffInsuranceFactsForMonth(row, coverageMonth) {
  const input = row ? clone(row.facts) : { applicationType: null };
  for (const code of STAFF_INSURANCE_CODES) {
    const insurance = input[code], basis = insurance?.basis;
    if (!basis) continue;
    if (reusable(code, basis.type)) basis.month = coverageMonth;
    else if (monthlyTypes.has(basis.type) && basis.month !== coverageMonth) {
      // Remember the selected method, but never carry over monthly amounts,
      // assessment kind, payment dates or completeness of remuneration scope.
      insurance.basis = { type: basis.type };
    }
  }
  return normalizeStaffSocialInsuranceFacts({ ...input, coverageMonth });
}

function adjacentMonth(month, direction) {
  let [year, number] = month.split("-").map(Number); number += direction;
  if (!number) { year--; number = 12; } else if (number === 13) { year++; number = 1; }
  return `${String(year).padStart(4, "0")}-${String(number).padStart(2, "0")}`;
}
export function staffInsuranceProfileMonths(row, fromMonth, throughMonth) {
  const result = [];
  for (const period of row.effectivePeriods) {
    let month = period.fromMonth > fromMonth ? period.fromMonth : fromMonth;
    const last = end(period) < throughMonth ? end(period) : throughMonth;
    while (month <= last) { result.push(month); if (month === last) break; month = adjacentMonth(month, 1); }
  }
  return result;
}
// Only the reviewed interval's links are removed. Shared decided bases remain
// necessary for surviving months; exact-month assessed/payment facts are cleared.
export function retainStaffInsuranceProfile(row, fromMonth, throughMonth, operationId) {
  validateStaffInsuranceProfile(row); staffInsuranceProfileMonth(fromMonth); staffInsuranceProfileMonth(throughMonth);
  const remaining = [];
  for (const period of row.effectivePeriods) {
    if (end(period) < fromMonth || period.fromMonth > throughMonth) remaining.push(clone(period));
    else {
      if (period.fromMonth < fromMonth) remaining.push({ fromMonth: period.fromMonth, throughMonth: adjacentMonth(fromMonth, -1) });
      if (end(period) > throughMonth) remaining.push({ fromMonth: adjacentMonth(throughMonth, 1), throughMonth: period.throughMonth });
    }
  }
  if (!remaining.length) return null;
  const retained = { ...clone(row), effectivePeriods: remaining, cleanupOperationId: operationId };
  for (const code of STAFF_INSURANCE_CODES) {
    const basis = retained.facts[code].basis;
    if (monthlyTypes.has(basis.type) && basis.month >= fromMonth && basis.month <= throughMonth)
      retained.facts[code].basis = { type: "unknown" };
  }
  return validateStaffInsuranceProfile(retained);
}

export function collectStaffInsuranceProfile(operations, staff, actor, staffId, coverageMonth) {
  id(staffId); staffInsuranceProfileMonth(coverageMonth);
  const subject = staff.find(row => row.id === staffId && row.storeId === actor.storeId && !row.deletedAt);
  if (!subject) fail("INSURANCE_PROFILE_STAFF_MISSING", "현재 매장의 직원 연결을 확인해주세요.");
  assertStaffInsuranceProfileNotCleaned(operations, actor.storeId, staffId, [{ fromMonth: coverageMonth, throughMonth: coverageMonth }]);
  const history = staffInsuranceProfileHistory(operations, actor.storeId, staffId);
  const records = history.filter(row => staffInsuranceProfileWithin(row, coverageMonth));
  const current = records.at(-1) ?? null;
  const body = { schema: STAFF_INSURANCE_PROFILE_SCHEMA, storeId: actor.storeId, staffId, coverageMonth,
    revision: history.at(-1)?.revision ?? 0, status: current ? "available" : "not_configured",
    profileId: current?.id ?? null, profileRevision: current?.revision ?? null,
    effectivePeriods: current ? clone(current.effectivePeriods) : [], facts: staffInsuranceFactsForMonth(current, coverageMonth),
    defaultFixedPayWon: current?.defaultFixedPayWon ?? null, defaultMeaning: "contract_fixed_pay_default_not_insurance_basis",
    payrollBasis: current?.payrollBasis ? clone(current.payrollBasis) : null,
    settlementFixedPayDefaultWon: staffPayrollFixedPayDefaultWon(current?.payrollBasis, current?.defaultFixedPayWon ?? null),
    records: records.map(row => ({ id: row.id, revision: row.revision, previousId: row.previousId,
      effectivePeriods: clone(row.effectivePeriods), facts: staffInsuranceFactsForMonth(row, coverageMonth),
      ...(row.payrollBasis ? { payrollBasis: clone(row.payrollBasis) } : {}),
      defaultFixedPayWon: row.defaultFixedPayWon, recordedAt: row.recordedAt, cleanupOperationId: row.cleanupOperationId })) };
  const evidence = { history, subject, cleanup: operations.filter(row => row.storeId === actor.storeId && row.staffId === staffId
    && ["employee-settlement-cleaned", "employee-settlement-cleanup"].includes(row.kind)) };
  return { body, evidence };
}
