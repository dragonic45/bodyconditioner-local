import { businessMonth } from "./businessOperations.js";
import { businessDateValid } from "./dailyCloseContract.js";
import { canonicalizeJson } from "./deviceSync.js";
import { businessOriginalMatches } from "./headquartersBusinessScope.js";
import { comparisonStaffInWindow, currentStaffComparison, headquartersStaffComparisonWindow, withinStaffComparisonWindow } from "./staffComparison.js";
import { dailyCloseData, dailyCloseRevision, dailyCloseCleanupRevision, validateDailyCloseData } from "./employeeDailyCloseCleanup.js";

const keyOf = (storeId, value) => JSON.stringify([storeId, value]);
const sum = (rows, field) => rows.reduce((total, row) => total + (row[field] ?? 0), 0);
const shiftMonth = (month, offset) => {
  const [year, part] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, part - 1 + offset, 1));
  return date.toISOString().slice(0, 7);
};
const daysOf = month => {
  const [year, part] = month.split("-").map(Number);
  const length = new Date(Date.UTC(year, part, 0)).getUTCDate();
  return Array.from({ length }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
};

export function latestHeadquartersDailyCloses(rows = []) {
  const latest = new Map();
  for (const row of rows) {
    const data = validateDailyCloseData(row);
    if (!businessOriginalMatches(row, data.storeId) || row.businessDate !== data.businessDate) throw new Error("수신한 일별 마감의 매장·날짜가 다릅니다.");
    const key = keyOf(row.sourceStoreId, row.businessDate), old = latest.get(key);
    const cleanup = dailyCloseCleanupRevision(row), revision = dailyCloseRevision(row);
    if (old) {
      const oldCleanup = dailyCloseCleanupRevision(old), oldRevision = dailyCloseRevision(old);
      if (oldCleanup > cleanup || oldCleanup === cleanup && oldRevision > revision) continue;
      if (oldCleanup === cleanup && oldRevision === revision && canonicalizeJson(dailyCloseData(old)) !== canonicalizeJson(data)) throw new Error("같은 버전의 마감 원문이 다릅니다.");
    }
    if (!old || dailyCloseCleanupRevision(old) < cleanup || dailyCloseRevision(old) < revision) latest.set(key, row);
  }
  return [...latest.values()];
}

export function dailyHeadquartersChoices(rows = [], storeId = "", knownStoreIds = [], today) {
  const latest = latestHeadquartersDailyCloses(rows);
  const decisions = currentStaffComparison(latest, row => dailyCloseData(row).snapshot.staff);
  const window = headquartersStaffComparisonWindow(rows, row => dailyCloseData(row).snapshot.staff, today);
  const stores = [...new Set([...knownStoreIds, ...latest.map(row => row.sourceStoreId)])].sort();
  const staff = new Map();
  for (const row of [...latest].sort((a, b) => a.businessDate.localeCompare(b.businessDate))) {
    if (storeId && row.sourceStoreId !== storeId) continue;
    for (const member of comparisonStaffInWindow(row, dailyCloseData(row).snapshot.staff, decisions, window, row.businessDate)) {
      const key = keyOf(row.sourceStoreId, member.staffId);
      staff.set(key, { key, storeId: row.sourceStoreId, staffId: member.staffId, name: member.name });
    }
  }
  return { stores, staff: [...staff.values()], staffComparisonWindow: window };
}

// Only confirmed days feed these totals. Missing days (including a shop holiday
// that has not been explicitly closed at zero) never silently become zero.
export function buildHeadquartersDailyAnalytics({ rows = [], anchor, unit = "month", comparison = "year",
  storeId = "", staffKey = "", knownStoreIds = [], today }) {
  businessMonth(anchor);
  if (!businessDateValid(today) || !["month", "quarter", "year"].includes(unit)
    || !["year", "previous"].includes(comparison)) throw new Error("마감 비교 기간을 확인해주세요.");
  const latest = latestHeadquartersDailyCloses(rows), choices = dailyHeadquartersChoices(rows, storeId, knownStoreIds, today);
  const window = choices.staffComparisonWindow;
  const decisions = currentStaffComparison(latest, row => dailyCloseData(row).snapshot.staff);
  const member = staffKey ? choices.staff.find(row => row.key === staffKey) : null;
  if (staffKey && !member) throw new Error("관리사를 다시 선택해주세요.");
  const scope = member ? [member.storeId] : storeId ? choices.stores.filter(id => id === storeId) : choices.stores;
  const index = new Map(latest.map(row => [keyOf(row.sourceStoreId, row.businessDate), row]));
  const count = unit === "year" ? 12 : unit === "quarter" ? 3 : 1;
  const part = Number(anchor.slice(5)), start = shiftMonth(anchor, unit === "year" ? 1 - part : unit === "quarter" ? -((part - 1) % 3) : 0);
  const months = Array.from({ length: count }, (_, i) => shiftMonth(start, i)), offset = comparison === "year" ? -12 : -count;
  const previousMonths = months.map(month => shiftMonth(month, offset));
  const fullDates = months.flatMap(daysOf), dates = fullDates.filter(date => date <= today), previousDates = previousMonths.flatMap(daysOf);
  const aggregate = days => {
    const found = days.flatMap(date => scope.map(id => index.get(keyOf(id, date))).filter(Boolean));
    let personalUnavailable = 0;
    const personalWindowUnavailable = member ? days.filter(date => !withinStaffComparisonWindow(window, date)).length * scope.length : 0;
    const values = found.flatMap(row => {
      const snapshot = dailyCloseData(row).snapshot;
      if (!member) return [snapshot.total];
      if (!withinStaffComparisonWindow(window, row.businessDate)) return [];
      if (!row.businessBinding || !row.staffComparison) { personalUnavailable++; return []; }
      const person = snapshot.staff.find(person => person.staffId === member.staffId);
      if (person) {
        if (comparisonStaffInWindow(row, snapshot.staff, decisions, window, row.businessDate).some(item => item.staffId === member.staffId)) return [person];
        personalUnavailable++; return [];
      }
      // The retained schema does not contain the removed person's performance.
      // Their absence cannot prove zero, even if another date lists them.
      if (dailyCloseCleanupRevision(row) > 0) { personalUnavailable++; return []; }
      return [{ amount: 0, records: 0, discount: 0 }];
    });
    const expected = days.length * scope.length, received = found.length;
    const complete = expected > 0 && received === expected && personalUnavailable === 0 && personalWindowUnavailable === 0;
    return { expected, received, complete, personalUnavailable, personalWindowUnavailable, records: personalWindowUnavailable || !values.length && personalUnavailable ? null : sum(values, "records"),
      observedAmount: !personalWindowUnavailable && values.length ? sum(values, "amount") : null,
      amount: complete ? sum(values, "amount") : null,
      booked: member || !found.length ? null : sum(found.map(row => dailyCloseData(row).snapshot.reservations), "booked"), rows: found,
      cleanupApplied: found.some(row => dailyCloseCleanupRevision(row) > 0) };
  };
  const current = aggregate(dates), previous = aggregate(previousDates), provisional = fullDates.at(-1) >= today;
  const delta = !provisional && current.amount !== null && previous.amount !== null ? current.amount - previous.amount : null;
  const trend = unit === "month" ? dates.map(date => {
    const candidate = `${shiftMonth(date.slice(0, 7), offset)}-${date.slice(8)}`, previousDate = businessDateValid(candidate) ? candidate : null;
    return { month: date, previousMonth: previousDate, current: aggregate([date]), previous: aggregate(previousDate ? [previousDate] : []) };
  }) : months.filter(month => month <= today.slice(0, 7)).map(month => ({ month, previousMonth: shiftMonth(month, offset),
    current: aggregate(daysOf(month).filter(date => date <= today)), previous: aggregate(daysOf(shiftMonth(month, offset))) }));
  const groups = { store: new Map(), staff: new Map(), program: new Map() };
  const add = (map, key, name, id, amount, records) => {
    const old = map.get(key) ?? { key, name, storeId: id, amount: 0, records: 0 };
    map.set(key, { ...old, name, amount: old.amount + amount, records: old.records + records });
  };
  for (const row of current.rows.sort((a, b) => a.businessDate.localeCompare(b.businessDate))) {
    if (member && current.personalWindowUnavailable) continue;
    const snapshot = dailyCloseData(row).snapshot, id = row.sourceStoreId;
    const comparable = new Set(comparisonStaffInWindow(row, snapshot.staff, decisions, window, row.businessDate).map(person => person.staffId));
    const source = member ? comparable.has(member.staffId) && snapshot.staff.find(person => person.staffId === member.staffId) : snapshot.total;
    if (source) add(groups.store, id, id, id, source.amount, source.records);
    for (const person of snapshot.staff) if (!member || person.staffId === member.staffId) {
      if (comparable.has(person.staffId)) add(groups.staff, keyOf(id, person.staffId), person.name, id, person.amount, person.records);
      else if (!member) add(groups.staff, keyOf(id, null), "개인 비교 제외", id, person.amount, person.records);
    }
    // The approved aggregate does not contain a staff×program cross-tab.
    if (!member) for (const program of snapshot.programs) add(groups.program, keyOf(id, program.programId), program.name, id, program.amount, program.quantity);
  }
  return { months, previousMonths, current, previous, provisional, delta, changeRate: delta !== null && previous.amount > 0 ? delta / previous.amount : null,
    scope, member, trend, choices, staffComparisonWindow: window, groups: Object.fromEntries(Object.entries(groups).map(([name, map]) => [name, [...map.values()].sort((a, b) => b.amount - a.amount || a.key.localeCompare(b.key))])) };
}
