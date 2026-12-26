// A view policy beside (never inside) the immutable signed sales original.
// This is not a retention/deletion policy or a claim of anonymisation.
import { shopDateKey } from "../shopDate.js";
export const STAFF_COMPARISON_SCHEMA = "BC-HQ-STAFF-COMPARISON-1";
export function validateStaffComparison(policy, { organizationId, storeId, sourceStoreId, hash, staff }) {
  const fields = ["schema", "organizationId", "storeId", "sourceStoreId", "sourceHash", "checkedAt", "eligibleStaffIds"];
  if (!policy || Object.keys(policy).sort().join() !== fields.sort().join()
    || policy.schema !== STAFF_COMPARISON_SCHEMA || policy.organizationId !== organizationId || policy.storeId !== storeId
    || policy.sourceStoreId !== sourceStoreId || policy.sourceHash !== hash || !/^[a-f0-9]{64}$/.test(hash ?? "")
    || typeof policy.checkedAt !== "string" || !Number.isFinite(Date.parse(policy.checkedAt))
    || !Array.isArray(policy.eligibleStaffIds) || policy.eligibleStaffIds.length > staff.length
    || new Set(policy.eligibleStaffIds).size !== policy.eligibleStaffIds.length
    || policy.eligibleStaffIds.some(id => !staff.some(person => person.staffId === id))) {
    throw Object.assign(new Error("관리사 비교 기준의 소속·원문을 확인해주세요."), { code: "HQ_STAFF_COMPARISON_INVALID" });
  }
  return policy;
}

const identity = (row, id) => JSON.stringify([row.businessBinding?.organizationId, row.sourceStoreId, row.origin?.sourceStoreId, id]);

// Called after origin validation. A late reply for the same unchanged
// original must not restore a name excluded by a newer employment check.
export function newerStaffComparison(previous, incoming) {
  if (previous && incoming && previous.sourceHash === incoming.sourceHash
    && previous.organizationId === incoming.organizationId && previous.storeId === incoming.storeId
    && previous.sourceStoreId === incoming.sourceStoreId && Date.parse(previous.checkedAt) > Date.parse(incoming.checkedAt)) return previous;
  return incoming ?? null;
}

// A newer exclusion must also hide an older cached month's name. Unknown
// policies are not evidence of employment; one full refresh resolves them.
export function currentStaffComparison(rows, getStaff) {
  const decisions = new Map();
  for (const row of rows) {
    if (!row.businessBinding) continue;
    const staff = getStaff(row), eligible = new Set(comparisonStaffFor(row, staff).map(person => person.staffId));
    const at = row.staffComparison ? Date.parse(row.staffComparison.checkedAt) : null;
    for (const person of staff) {
      const key = identity(row, person.staffId), old = decisions.get(key);
      const next = { at, allowed: eligible.has(person.staffId) };
      if (!old || at === null || (old.at !== null && (at > old.at || at === old.at && !next.allowed))) decisions.set(key, next);
    }
  }
  return decisions;
}

export function comparisonStaffFor(row, staff, decisions) {
  // Existing local-only/legacy work keeps its original behaviour. Phase2
  // central comparisons require an explicit current server projection.
  if (!row.businessBinding) return staff;
  if (!row.staffComparison) return [];
  const policy = validateStaffComparison(row.staffComparison, { organizationId: row.businessBinding.organizationId,
    storeId: row.sourceStoreId, sourceStoreId: row.origin?.sourceStoreId, hash: row.hash, staff });
  const eligible = new Set(policy.eligibleStaffIds);
  return staff.filter(person => decisions ? decisions.get(identity(row, person.staffId))?.allowed : eligible.has(person.staffId));
}

const monthOf = value => {
  if (value === null || value === undefined || value === "") return null;
  const key = shopDateKey(value);
  if (!/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(key)) return null;
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) === key ? key.slice(0, 7) : null;
};
const shiftComparisonMonth = (month, offset) => {
  const [year, part] = month.split("-").map(Number);
  return new Date(Date.UTC(year, part - 1 + offset, 1)).toISOString().slice(0, 7);
};

// The PC clock can expire cached months, but can never advance a server check.
// Neither receivedAt nor connection.checkedAt is an employment-policy check.
export function staffComparisonWindow(reference, { currentDate = reference, source = "local" } = {}) {
  const referenceMonth = monthOf(reference), currentMonth = monthOf(currentDate);
  if (!referenceMonth || !currentMonth) return { state: "unverified", source, checkedAt: null, startMonth: null, endMonth: null };
  const checkedStart = shiftComparisonMonth(referenceMonth, -23), expiryStart = shiftComparisonMonth(currentMonth, -23);
  const startMonth = checkedStart > expiryStart ? checkedStart : expiryStart;
  return { state: startMonth > referenceMonth ? "expired" : "available", source,
    checkedAt: source === "server" ? reference : null, referenceDate: shopDateKey(reference),
    startMonth, endMonth: referenceMonth, expiryLimited: startMonth !== checkedStart };
}

export function withinStaffComparisonWindow(window, dateOrMonth) {
  const month = typeof dateOrMonth === "string" ? dateOrMonth.slice(0, 7) : null;
  return window?.state === "available" && /^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? "")
    && month >= window.startMonth && month <= window.endMonth;
}

export function localComparisonStaff(staffMembers = []) {
  return staffMembers.filter(person => !person.deletedAt && ["active", "leave"].includes(person.employmentState ?? person.status)
    && String(person.id ?? person.staffId ?? "").trim() && String(person.name ?? person.displayName ?? "").trim());
}

export function headquartersStaffComparisonWindow(rows, getStaff, currentDate = new Date()) {
  let checkedAt = null;
  for (const row of rows) {
    if (!row.businessBinding || !row.staffComparison) continue;
    const staff = getStaff(row);
    const policy = validateStaffComparison(row.staffComparison, { organizationId: row.businessBinding.organizationId,
      storeId: row.sourceStoreId, sourceStoreId: row.origin?.sourceStoreId, hash: row.hash, staff });
    if (!checkedAt || Date.parse(policy.checkedAt) > Date.parse(checkedAt)) checkedAt = policy.checkedAt;
  }
  return staffComparisonWindow(checkedAt, { currentDate, source: "server" });
}

// Employment is decided independently of performance dates.
// A legacy original alone cannot supply a current, server-confirmed name.
export function comparisonStaffInWindow(row, staff, decisions, window, dateOrMonth) {
  if (!row.businessBinding || !withinStaffComparisonWindow(window, dateOrMonth)) return [];
  return comparisonStaffFor(row, staff, decisions);
}

export function staffComparisonWindowNotice(window) {
  if (window?.state !== "available") return window?.state === "expired"
    ? "개인 비교의 마지막 서버 확인이 오래되어 허용 기간이 만료되었습니다. 본사 자료를 다시 확인해주세요. 매장 합계와 원본은 유지됩니다."
    : window?.source === "server" ? "개인 비교 기준이 미확인입니다. 본사 자료를 다시 확인해주세요. 매장 합계와 원본은 유지됩니다."
      : "개인 비교의 현재 날짜·직원 상태를 확인해주세요. 매장 합계와 원본은 유지됩니다.";
  const basis = window.source === "server" ? `마지막 서버 확인일 ${window.referenceDate} 기준` : "현재 월 포함 최근 24개월";
  return `재직·휴직자의 개인 비교: ${window.startMonth} ~ ${window.endMonth} (${basis}). 퇴사자·미확인 직원·기간 밖 실적은 개인 비교에서 제외하며, 매장 합계와 원본은 유지됩니다.${window.expiryLimited ? " 오래된 저장 자료의 허용 시작월은 현재 월에 맞춰 제한했습니다." : ""}`;
}
