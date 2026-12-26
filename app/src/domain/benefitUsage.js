import { ClinicDataError, DATA_ERROR_CODES } from "./returnCyclesBenefits.js";

// A reversal restores the original service period, not the month in which an
// employee corrected it. Keep that attribution through reversal-of-reversal.
export function calculateBenefitUsage(entries, accountId, occurredAt) {
  const history = entries.filter(entry => entry.accountId === accountId);
  const byId = new Map(history.map(entry => [entry.id, entry]));
  const months = new Map();
  function monthOf(entry, seen = new Set()) {
    if (months.has(entry.id)) return months.get(entry.id);
    if (seen.has(entry.id)) throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "혜택 취소 원본의 연결을 확인해야 합니다.");
    seen.add(entry.id);
    let month;
    if (["cancel", "restore"].includes(entry.action) && entry.usageDelta !== 0) {
      const original = byId.get(entry.originalEntryId);
      if (!original) throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "이용한도를 계산할 혜택 원본이 없습니다.");
      month = monthOf(original, seen);
    } else month = String(entry.occurredAt).slice(0, 7);
    months.set(entry.id, month);
    return month;
  }
  const target = String(occurredAt).slice(0, 7);
  return history.reduce((usage, entry) => {
    const delta = entry.usageDelta == null ? 0 : Number(entry.usageDelta);
    if (!Number.isFinite(delta)) throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "혜택 이용량을 확인해야 합니다.");
    usage.period += delta;
    if (monthOf(entry) === target) usage.monthly += delta;
    if (![usage.period, usage.monthly].every(value => Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER)) {
      throw new ClinicDataError(DATA_ERROR_CODES.INVALID_INPUT, "이용한도 계산 범위를 초과했습니다.");
    }
    return usage;
  }, { monthly: 0, period: 0 });
}
