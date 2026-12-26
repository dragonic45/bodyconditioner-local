import { shopDateKey } from "./shopDate.js";
import { benefitRemaining, isBenefitUsageEntry } from "./domain/benefitUsagePolicy.js";

export const BENEFIT_TYPE_META = Object.freeze({
  balance: Object.freeze({ label: "내부 이용잔액", shortLabel: "이용잔액", unit: "amount" }),
  pass: Object.freeze({ label: "횟수·프로그램 이용권", shortLabel: "이용권", unit: "session" }),
  membership: Object.freeze({ label: "기간정액제", shortLabel: "정액제", unit: "session" }),
  mileage: Object.freeze({ label: "마일리지", shortLabel: "마일리지", unit: "point" }),
});

export const BENEFIT_ACTION_LABELS = Object.freeze({
  register: "등록",
  grant: "지급",
  adjust: "조정",
  consume: "차감",
  cancel: "취소",
  restore: "복원",
  correct: "정정",
});

export const BENEFIT_REASON_OPTIONS = Object.freeze([
  Object.freeze({ value: "customer-request", label: "고객 요청" }),
  Object.freeze({ value: "care-cancelled", label: "관리 취소·변경" }),
  Object.freeze({ value: "wrong-amount", label: "수량·금액 오입력" }),
  Object.freeze({ value: "service-discretion", label: "서비스 운영 조정" }),
  Object.freeze({ value: "other", label: "기타" }),
]);

export const EXTRA_CARE_RULE_OPTIONS = Object.freeze([
  Object.freeze({ value: "none", label: "별도 규칙 없음" }),
  Object.freeze({ value: "percentage_discount", label: "정률 할인" }),
  Object.freeze({ value: "fixed_deduction", label: "정액 차감" }),
  Object.freeze({ value: "balance_deduction", label: "내부 잔액 차감" }),
]);

const MANAGER_ROLES = new Set(["director", "owner", "hq"]);
const ENTRY_ACTIONS_WITH_REVERSAL = new Set(["register", "grant", "adjust", "consume"]);
const ENTRY_ACTIONS_WITH_CORRECTION = new Set(["grant", "adjust", "consume"]);

function asNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function dateKey(value = new Date()) {
  if (!value) return "";
  if (typeof value === "string") return value.slice(0, 10);
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  return "";
}

function monthKey(value = new Date()) {
  return dateKey(value).slice(0, 7);
}

export function isBenefitManager(role) {
  return MANAGER_ROLES.has(String(role ?? "").trim());
}

export function createBenefitIntentId(prefix = "benefit") {
  const safePrefix = String(prefix || "benefit").replace(/[^a-zA-Z0-9_-]/g, "-");
  const random = globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${safePrefix}-${random}`;
}

export function getBenefitTypeMeta(type) {
  return BENEFIT_TYPE_META[type] ?? { label: "내부 혜택", shortLabel: "혜택", unit: "amount" };
}

export function formatBenefitValue(accountOrType, value, { signed = false } = {}) {
  if (value === null) return "확인 필요";
  const type = typeof accountOrType === "string" ? accountOrType : accountOrType?.type;
  const unit = typeof accountOrType === "object" && accountOrType?.unit
    ? accountOrType.unit
    : getBenefitTypeMeta(type).unit;
  const number = asNumber(value);
  const sign = signed && number > 0 ? "+" : "";
  const formatted = Math.abs(number) >= 1000
    ? number.toLocaleString("ko-KR", { maximumFractionDigits: 2 })
    : String(Number(number.toFixed(2)));
  if (unit === "session") return `${sign}${formatted}회`;
  if (unit === "point") return `${sign}${formatted}P`;
  return `${sign}${formatted}원`;
}

export function formatBenefitRemaining(account, value) {
  const { remaining, excess } = benefitRemaining(value);
  return `${formatBenefitValue(account, remaining)}${excess > 0 ? ` · 초과 사용 ${formatBenefitValue(account, excess)}` : ""}`;
}

export function formatBenefitDate(value, fallback = "기한 없음") {
  // Display timestamps on the same shop day as charts/reservations. Date-only
  // validity fields keep their calendar day; neither originals nor usage rules change.
  const normalized = value ? shopDateKey(value) : "";
  if (!normalized) return fallback;
  const [year, month, day] = normalized.split("-");
  return `${year}.${month}.${day}`;
}

export function formatBenefitPeriod(account) {
  if (!account?.validFrom && !account?.validUntil) return "기한 없음";
  return `${formatBenefitDate(account.validFrom, "시작일 없음")} – ${formatBenefitDate(account.validUntil, "종료일 없음")}`;
}

export function getProgramLabel(programs = [], programId, fallback = "프로그램 미지정") {
  const program = programs.find((item) => String(item?.id) === String(programId));
  return program?.name || fallback;
}

export function filterCustomerBenefitAccounts(accounts = [], customerId) {
  const normalizedCustomerId = String(customerId ?? "");
  if (!normalizedCustomerId) return [];
  return accounts
    .filter((account) => String(account?.customerId) === normalizedCustomerId && !account?.deletedAt)
    .sort((a, b) => {
      const typeOrder = Object.keys(BENEFIT_TYPE_META).indexOf(a.type) - Object.keys(BENEFIT_TYPE_META).indexOf(b.type);
      if (typeOrder !== 0) return typeOrder;
      return String(b.updatedAt ?? b.createdAt ?? "").localeCompare(String(a.updatedAt ?? a.createdAt ?? ""));
    });
}

export function filterCustomerBenefitLedger(entries = [], customerId) {
  const normalizedCustomerId = String(customerId ?? "");
  if (!normalizedCustomerId) return [];
  return entries
    .filter((entry) => String(entry?.customerId) === normalizedCustomerId && !entry?.deletedAt)
    .sort((a, b) => {
      const occurredOrder = String(b.occurredAt ?? b.createdAt ?? "").localeCompare(String(a.occurredAt ?? a.createdAt ?? ""));
      return occurredOrder || String(b.id).localeCompare(String(a.id));
    });
}

export function filterBenefitCustomers(customers = [], query = "") {
  const normalizedQuery = String(query ?? "").trim().toLocaleLowerCase("ko-KR");
  const queryDigits = normalizedQuery.replace(/\D/g, "");
  return customers
    .filter((customer) => customer && !customer.deletedAt)
    .filter((customer) => {
      if (!normalizedQuery) return true;
      const name = String(customer.name ?? "").toLocaleLowerCase("ko-KR");
      const phone = String(customer.phone ?? customer.phoneNormalized ?? "");
      const phoneDigits = phone.replace(/\D/g, "");
      return (
        name.includes(normalizedQuery)
        || phone.toLocaleLowerCase("ko-KR").includes(normalizedQuery)
        || (queryDigits && phoneDigits.includes(queryDigits))
      );
    })
    .sort((a, b) => (
      String(b.updatedAt ?? b.lastVisit ?? "").localeCompare(String(a.updatedAt ?? a.lastVisit ?? ""))
      || String(a.name ?? "").localeCompare(String(b.name ?? ""), "ko")
      || String(a.id ?? "").localeCompare(String(b.id ?? ""))
    ));
}

export function buildMileageUiContract({ accounts = [], customerId = "" } = {}) {
  const scopedAccounts = customerId ? filterCustomerBenefitAccounts(accounts, customerId) : accounts;
  const mileageAccounts = scopedAccounts.filter((account) => account?.type === "mileage" && account.status !== "inactive");
  const primaryAccount = mileageAccounts[0] ?? null;
  return {
    hasMileageAccount: Boolean(primaryAccount),
    accountId: primaryAccount?.id ? String(primaryAccount.id) : "",
    accountName: primaryAccount?.name ?? "마일리지",
    currentValue: primaryAccount ? asNumber(primaryAccount.currentValue) : 0,
    unit: "point",
    unitLabel: "P",
    adjustmentActionLabel: "마일리지 지급·조정",
    registrationActionLabel: "마일리지 계정 등록",
    internalSaleMileageLabel: "내부판매 마일리지 차감액",
    internalSaleMileageUnitLabel: "원",
    connectsInternalSaleMileage: false,
  };
}

export function calculateMembershipUsage(account, ledgerEntries = [], occurredAt = new Date()) {
  const currentMonth = monthKey(occurredAt);
  return ledgerEntries
    .filter((entry) => entry?.accountId === account?.id && !entry?.deletedAt)
    .reduce((usage, entry) => {
      const delta = asNumber(entry.usageDelta);
      usage.period += delta;
      if (monthKey(entry.occurredAt ?? entry.createdAt) === currentMonth) usage.monthly += delta;
      return usage;
    }, { monthly: 0, period: 0 });
}

export function describeExtraCareRule(rule, accounts = []) {
  const type = rule?.type ?? "none";
  const value = asNumber(rule?.value);
  if (type === "percentage_discount") return `추가 관리 ${value}% 할인`;
  if (type === "fixed_deduction") return `추가 관리 ${value.toLocaleString("ko-KR")}원 정액 차감`;
  if (type === "balance_deduction") {
    const source = accounts.find((account) => account.id === rule?.sourceAccountId);
    const amount = value > 0 ? ` · ${value.toLocaleString("ko-KR")}원` : "";
    return `내부 잔액 차감${source?.name ? ` · ${source.name}` : ""}${amount}`;
  }
  return "별도 추가관리 규칙 없음";
}

export function calculateExtraCareGuidance(rule, programPrice, accounts = []) {
  const price = Number(programPrice);
  const basePrice = Number.isFinite(price) && price >= 0 ? price : null;
  const type = rule?.type ?? "none";
  const value = asNumber(rule?.value);
  if (type === "percentage_discount") {
    const result = basePrice === null ? null : Math.max(0, Math.round(basePrice * (100 - value) / 100));
    return {
      type,
      label: describeExtraCareRule(rule, accounts),
      result,
      calculation: result === null
        ? `기준 금액 확인 후 ${value}% 할인 적용`
        : `${basePrice.toLocaleString("ko-KR")}원 × ${100 - value}% = ${result.toLocaleString("ko-KR")}원`,
    };
  }
  if (type === "fixed_deduction") {
    const result = basePrice === null ? null : Math.max(0, basePrice - value);
    return {
      type,
      label: describeExtraCareRule(rule, accounts),
      result,
      calculation: result === null
        ? `기준 금액 확인 후 ${value.toLocaleString("ko-KR")}원 차감`
        : `${basePrice.toLocaleString("ko-KR")}원 - ${value.toLocaleString("ko-KR")}원 = ${result.toLocaleString("ko-KR")}원`,
    };
  }
  if (type === "balance_deduction") {
    const source = accounts.find((account) => account.id === rule?.sourceAccountId);
    return {
      type,
      label: describeExtraCareRule(rule, accounts),
      result: value,
      calculation: `${source?.name ?? "지정 내부 잔액"}에서 ${value.toLocaleString("ko-KR")}원 차감`,
    };
  }
  return { type: "none", label: "별도 추가관리 규칙 없음", result: null, calculation: "일반 관리 기준 적용" };
}

export function getBenefitAvailability(account, {
  occurredAt = new Date(),
  programId = null,
  ledgerEntries = [],
} = {}) {
  const today = dateKey(occurredAt);
  const usage = calculateMembershipUsage(account, ledgerEntries, occurredAt);
  if (account?.syncWritable === false) return { available: false, code: "BENEFIT_REVIEW_REQUIRED", label: "양쪽 원본 확인 필요", usage };
  if (account?.status !== "active") {
    return { available: false, code: "BENEFIT_INACTIVE", label: "사용 중지", usage };
  }
  if (account?.validFrom && today < account.validFrom) {
    return { available: false, code: "BENEFIT_EXPIRED", label: `${formatBenefitDate(account.validFrom)}부터 사용`, usage };
  }
  if (account?.validUntil && today > account.validUntil) {
    return { available: false, code: "BENEFIT_EXPIRED", label: `${formatBenefitDate(account.validUntil)} 만료`, usage };
  }
  if (
    ["pass", "membership"].includes(account?.type)
    && Array.isArray(account?.programIds)
    && account.programIds.length > 0
    && programId
    && !account.programIds.map(String).includes(String(programId))
  ) {
    return { available: false, code: "PROGRAM_NOT_INCLUDED", label: "비포함 프로그램", usage };
  }
  if (account?.type === "membership" && account.monthlyLimit !== null && account.monthlyLimit !== undefined) {
    if (usage.monthly >= asNumber(account.monthlyLimit)) {
      return { available: false, code: "LIMIT_EXCEEDED", label: `월 한도 ${account.monthlyLimit}회 도달`, usage };
    }
  }
  if (account?.type === "membership" && account.periodLimit !== null && account.periodLimit !== undefined) {
    if (usage.period >= asNumber(account.periodLimit)) {
      return { available: false, code: "LIMIT_EXCEEDED", label: `기간 한도 ${account.periodLimit}회 도달`, usage };
    }
  }
  if (asNumber(account?.currentValue) <= 0) {
    return { available: false, code: "INSUFFICIENT_BENEFIT", label: "소진", usage };
  }
  return { available: true, code: "AVAILABLE", label: "사용 가능", usage };
}

function normalizePreviewSource(source) {
  return {
    accountId: String(source?.accountId ?? ""),
    quantity: Number(source?.quantity),
    appliedValue: source?.appliedValue === "" || source?.appliedValue === null || source?.appliedValue === undefined
      ? null
      : Number(source.appliedValue),
  };
}

export function buildMixedDeductionPreview({
  accounts = [],
  ledgerEntries = [],
  sources = [],
  programId = null,
  expectedTotalValue = null,
  mixedDeductionEnabled = true,
  occurredAt = new Date(),
  negativeApproved = false,
  usageWarning = false,
} = {}) {
  const normalizedSources = sources.map(normalizePreviewSource).filter((source) => source.accountId);
  const duplicateIds = normalizedSources
    .map((source) => source.accountId)
    .filter((accountId, index, all) => all.indexOf(accountId) !== index);
  const rows = normalizedSources.map((source) => {
    const account = accounts.find((item) => String(item.id) === source.accountId);
    if (!account) {
      return { ...source, account: null, before: 0, after: 0, status: "error", code: "NOT_FOUND", message: "혜택 계정을 찾을 수 없습니다." };
    }
    const availability = getBenefitAvailability(account, { occurredAt, programId, ledgerEntries });
    const quantityValid = Number.isFinite(source.quantity) && source.quantity > 0;
    const before = asNumber(account.currentValue);
    const after = quantityValid ? before - source.quantity : before;
    let code = availability.code;
    let message = availability.label;
    let status = availability.available ? "ready" : "error";

    if (!quantityValid) {
      code = "INVALID_INPUT";
      message = "0보다 큰 차감량이 필요합니다.";
      status = "error";
    } else if ((availability.available || availability.code === "INSUFFICIENT_BENEFIT") && account.type === "membership") {
      const { usage } = availability;
      if (account.monthlyLimit !== null && account.monthlyLimit !== undefined && usage.monthly + source.quantity > asNumber(account.monthlyLimit)) {
        code = "LIMIT_EXCEEDED";
        message = `월 한도 ${account.monthlyLimit}회 중 ${usage.monthly}회 이용`;
        status = "error";
      } else if (account.periodLimit !== null && account.periodLimit !== undefined && usage.period + source.quantity > asNumber(account.periodLimit)) {
        code = "LIMIT_EXCEEDED";
        message = `기간 한도 ${account.periodLimit}회 중 ${usage.period}회 이용`;
        status = "error";
      }
    }

    if (usageWarning && quantityValid && ["INSUFFICIENT_BENEFIT", "LIMIT_EXCEEDED"].includes(code)) {
      status = "warning";
      message = code === "LIMIT_EXCEEDED" ? `${message} · 사용 기록은 저장됩니다` : "잔여량 부족 · 사용 기록은 저장됩니다";
    }
    if ((status !== "error" || code === "INSUFFICIENT_BENEFIT") && after < 0 && usageWarning) {
      code = "INSUFFICIENT_BENEFIT"; status = "warning";
      message = `초과 사용 ${formatBenefitValue(account, -after)} · 사용 기록은 저장됩니다`;
    } else if ((status !== "error" || code === "INSUFFICIENT_BENEFIT") && after < 0) {
      code = negativeApproved ? "NEGATIVE_APPROVED" : "NEGATIVE_APPROVAL_REQUIRED";
      message = negativeApproved ? "원장·실장 음수 승인 적용" : "잔여량 부족 · 원장 승인 필요";
      status = negativeApproved ? "approved" : "approval-required";
    }
    return { ...source, account, before, after, availability, status, code, message };
  });

  const totalAppliedValue = rows.reduce((sum, row) => sum + (Number.isFinite(row.appliedValue) ? row.appliedValue : 0), 0);
  const normalizedExpectedTotal = expectedTotalValue === "" || expectedTotalValue === null || expectedTotalValue === undefined
    ? null
    : Number(expectedTotalValue);
  const needsValuation = rows.length > 1;
  const valuesComplete = !needsValuation || (
    Number.isFinite(normalizedExpectedTotal)
    && normalizedExpectedTotal >= 0
    && rows.every((row) => Number.isFinite(row.appliedValue) && row.appliedValue >= 0)
  );
  const totalsMatch = !needsValuation || (
    valuesComplete && Math.abs(totalAppliedValue - normalizedExpectedTotal) <= 0.000001
  );
  const errors = [];
  if (rows.length === 0) errors.push({ code: "NO_SOURCES", message: "차감할 혜택 출처를 선택하세요." });
  if (!programId) errors.push({ code: "NO_PROGRAM", message: "연결할 관리 프로그램을 선택하세요." });
  if (duplicateIds.length > 0) errors.push({ code: "DUPLICATE_SOURCE", message: "같은 혜택 출처를 두 번 선택할 수 없습니다." });
  if (!mixedDeductionEnabled && rows.length > 1) errors.push({ code: "MIXED_DEDUCTION_DISABLED", message: "현재 운영 설정에서는 출처 하나만 차감할 수 있습니다." });
  rows.filter((row) => row.status === "error").forEach((row) => errors.push({ code: row.code, accountId: row.accountId, message: row.message }));
  if (!valuesComplete) errors.push({ code: "VALUATION_REQUIRED", message: "복합차감의 총 이용분과 출처별 환산액을 모두 입력하세요." });
  else if (!totalsMatch) errors.push({ code: "TOTAL_MISMATCH", message: `출처 합계 ${totalAppliedValue.toLocaleString("ko-KR")}원과 총 이용분이 일치하지 않습니다.` });

  const requiresApproval = rows.some((row) => row.status === "approval-required");
  return {
    rows,
    sourceCount: rows.length,
    totalAppliedValue,
    expectedTotalValue: normalizedExpectedTotal,
    valuesComplete,
    totalsMatch,
    requiresApproval,
    errors,
    canSubmit: errors.length === 0 && !requiresApproval,
  };
}

export function getLedgerEntryActions(entry, allEntries = []) {
  if (!entry || entry.deletedAt || (entry.originalEntryId && !isBenefitUsageEntry(entry))) return { canReverse: false, canCorrect: false, reverseAction: null };
  const alreadyLinked = allEntries.some((candidate) => candidate?.originalEntryId === entry.id && !candidate?.deletedAt);
  if (alreadyLinked) return { canReverse: false, canCorrect: false, reverseAction: null };
  return {
    canReverse: ENTRY_ACTIONS_WITH_REVERSAL.has(entry.action) || isBenefitUsageEntry(entry),
    canCorrect: ENTRY_ACTIONS_WITH_CORRECTION.has(entry.action) || isBenefitUsageEntry(entry),
    reverseAction: entry.action === "consume" ? "restore" : "cancel",
  };
}

export function buildSafeCustomerBenefitStatement({
  customerId,
  statement = null,
  accounts = [],
  entries = [],
  programs = [],
} = {}) {
  const normalizedCustomerId = String(customerId ?? "");
  const programNameById = new Map(programs
    .filter((program) => !program?.deletedAt)
    .map((program) => [String(program.id), String(program.name ?? program.id)]));
  const sourceBenefits = Array.isArray(statement?.benefits)
    ? statement.benefits
    : filterCustomerBenefitAccounts(accounts, normalizedCustomerId);
  const reversedEntryIds = new Set(filterCustomerBenefitLedger(entries, normalizedCustomerId)
    .filter((entry) => entry.originalEntryId && ["cancel", "restore"].includes(entry.action))
    .map((entry) => entry.originalEntryId));
  const sourceDeductions = Array.isArray(statement?.deductions)
    ? statement.deductions
    : filterCustomerBenefitLedger(entries, normalizedCustomerId)
      .filter((entry) => entry.delta < 0 && ["consume", "correct"].includes(entry.action) && !reversedEntryIds.has(entry.id));

  return {
    customerId: normalizedCustomerId,
    notice: "매장 내부 이용기록이며 결제 영수증이 아닙니다.",
    benefits: sourceBenefits
      .filter((item) => !item?.customerId || String(item.customerId) === normalizedCustomerId)
      .map((item) => ({
        id: String(item.id),
        type: item.type,
        name: String(item.name ?? getBenefitTypeMeta(item.type).label),
        unit: item.unit ?? getBenefitTypeMeta(item.type).unit,
        currentValue: item.currentValue === null ? null : asNumber(item.currentValue),
        validFrom: item.validFrom ?? null,
        validUntil: item.validUntil ?? null,
      })),
    deductions: sourceDeductions.map((item) => ({
      id: String(item.id),
      date: dateKey(item.date ?? item.occurredAt ?? item.createdAt),
      accountId: String(item.accountId ?? ""),
      benefitType: item.benefitType,
      unit: item.unit ?? getBenefitTypeMeta(item.benefitType).unit,
      quantity: Math.abs(asNumber(item.quantity ?? item.delta)),
      programId: item.programId ? String(item.programId) : null,
      programName: String(item.programName ?? item.programNameSnapshot ?? programNameById.get(String(item.programId)) ?? "관리 프로그램"),
    })),
  };
}

export function getBenefitErrorMessage(error) {
  const code = error?.code;
  const messages = {
    INSUFFICIENT_BENEFIT: "잔여 혜택이 부족합니다. 출처 또는 차감량을 다시 확인하세요.",
    NEGATIVE_APPROVAL_REQUIRED: "음수 예외에는 원장·실장 승인과 사유가 필요합니다.",
    MIXED_DEDUCTION_DISABLED: "현재 운영 설정에서는 복합차감을 사용할 수 없습니다.",
    BENEFIT_EXPIRED: "사용 가능 기간이 아닌 혜택이 포함되어 있습니다.",
    LIMIT_EXCEEDED: "기간정액제의 월 또는 전체 이용 한도를 초과합니다.",
    STALE_REVISION: "다른 기기에서 잔여량이 변경되었습니다. 최신 값을 불러온 뒤 다시 검토하세요.",
    FORBIDDEN: "이 작업을 수행할 권한이 없습니다.",
    CUSTOMER_OWNERSHIP_MISMATCH: "고객과 혜택·방문 정보가 일치하지 않아 저장하지 않았습니다.",
    PROGRAM_NOT_INCLUDED: "선택한 프로그램에 사용할 수 없는 혜택입니다.",
    BENEFIT_INACTIVE: "현재 사용 중인 혜택이 아닙니다.",
    ALREADY_REVERSED: "이미 취소·복원·정정된 내역입니다.",
    IDEMPOTENCY_CONFLICT: "같은 저장 요청의 내용이 달라 다시 검토해야 합니다.",
  };
  return messages[code] ?? error?.message ?? "저장하지 못했습니다. 입력값은 유지되며 다시 시도할 수 있습니다.";
}
