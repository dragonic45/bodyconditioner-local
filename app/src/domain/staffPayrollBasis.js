import { canonicalizeJson } from "./deviceSync.js";
import { normalizeStaffWithholdingFacts } from "./staffWithholding.js";

const fail = message => { throw Object.assign(new Error(message), { code: "PAYROLL_BASIS_INPUT_INVALID" }); };
const absent = value => value === undefined || value === null || value === "";
const maxWon = 1_000_000_000_000;
function fields(value, allowed) {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key)))
    fail("고용·급여 기준에는 확인한 관계·기간·시간·약정액·세금 사실만 입력해주세요.");
  return value;
}
function choice(value, allowed, fallback = "unknown") {
  if (absent(value) || value === "unknown") return fallback;
  if (!allowed.includes(value)) fail("고용·급여 기준의 구분을 확인해주세요.");
  return value;
}
function date(value) {
  if (absent(value)) return null;
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) fail("계약 시작·끝일을 실제 날짜로 입력해주세요.");
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) fail("계약 날짜가 달력에 없습니다.");
  return value;
}
function amount(value) {
  if (absent(value)) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > maxWon) fail("약정액은 확인한 원화 정수로 입력해주세요. 빈칸은 0원이 아닙니다.");
  return value;
}

// These are independently supplied facts, not a legal classification or consent
// checklist. Profile effective months remain separate from contract dates.
export function normalizeStaffPayrollBasis(input) {
  const value = fields(input, ["relationship", "contractPeriod", "workingTime", "amountAgreement", "withholding"]);
  if (!Object.keys(value).length) fail("기준을 수정할 때 미확인 항목도 명시해주세요. 빈 객체로 이전 기준을 지우지 않습니다.");
  const period = fields(value.contractPeriod, ["type", "from", "through"]);
  const contractPeriod = { type: choice(period.type, ["indefinite", "fixed"]), from: date(period.from), through: date(period.through) };
  if (contractPeriod.from && contractPeriod.through && contractPeriod.from > contractPeriod.through)
    fail("계약 시작일은 끝일보다 뒤일 수 없습니다.");
  if (contractPeriod.type === "indefinite" && contractPeriod.through !== null) fail("기간의 정함이 없는 계약에 종료일을 함께 넣을 수 없습니다.");
  const time = fields(value.workingTime, ["type", "weeklyHours"]);
  const weeklyHours = absent(time.weeklyHours) ? null : time.weeklyHours;
  if (weeklyHours !== null && (!Number.isFinite(weeklyHours) || weeklyHours < 0 || weeklyHours > 168))
    fail("주 근무시간은 확인한 0~168시간의 숫자로 입력해주세요.");
  const agreed = fields(value.amountAgreement, ["type", "amountWon", "netTargetScope"]);
  const amountAgreement = { type: choice(agreed.type, ["gross", "net"]), amountWon: amount(agreed.amountWon) };
  // Keep a historical agreement's exact shape. Absence means unconfirmed; it
  // must not silently select a scope or change an earlier receipt/request hash.
  if (Object.hasOwn(agreed, "netTargetScope")) {
    if (amountAgreement.type !== "net") fail("실수령 목표 범위는 실수령 금액 약정에서만 저장해주세요.");
    amountAgreement.netTargetScope = choice(agreed.netTargetScope, ["regular", "whole_month"]);
  }
  const withholding = fields(value.withholding, ["incomeType", "familyCount", "childCount", "withholdingPercent"]);
  const incomeType = choice(withholding.incomeType, ["resident_monthly_salary", "resident_personal_service"], null);
  const tax = normalizeStaffWithholdingFacts({ ...withholding, incomeType: "resident_monthly_salary" });
  if (incomeType !== "resident_monthly_salary" && [tax.familyCount, tax.childCount, tax.withholdingPercent].some(value => value !== null))
    fail("가족·자녀·원천징수 비율은 월급 소득으로 확인한 기준에서만 저장해주세요.");
  return { relationship: choice(value.relationship, ["employee", "independent_contractor"]), contractPeriod,
    workingTime: { type: choice(time.type, ["regular", "part_time"]), weeklyHours },
    amountAgreement,
    withholding: { incomeType, familyCount: tax.familyCount, childCount: tax.childCount, withholdingPercent: tax.withholdingPercent } };
}

export function validateStaffPayrollBasis(value) {
  if (canonicalizeJson(value) !== canonicalizeJson(normalizeStaffPayrollBasis(value)))
    fail("저장된 고용·급여 기준의 형식이 맞지 않습니다.");
  return value;
}

// A take-home agreement is never a gross fixed-pay default. Legacy records keep
// their original default; the derived value does not rewrite any saved sheet.
export function staffPayrollFixedPayDefaultWon(basis, legacyDefault) {
  if (basis === undefined || basis === null) return legacyDefault;
  validateStaffPayrollBasis(basis);
  return basis.amountAgreement.type === "gross" ? basis.amountAgreement.amountWon : null;
}

// For initial display only, from the profile already loaded for this exact month.
// This candidate does not authorize a write or establish legal worker status.
export function staffPayrollRelationshipCandidate(profile) {
  if (!profile?.payrollBasis) return null;
  const basis = validateStaffPayrollBasis(profile.payrollBasis);
  if (typeof profile.coverageMonth !== "string" || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(profile.coverageMonth))
    fail("관계 후보의 적용 월을 확인해주세요.");
  return basis.relationship === "unknown" ? null : { relationship: basis.relationship, effectiveMonth: profile.coverageMonth };
}
