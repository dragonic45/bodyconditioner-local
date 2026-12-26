import { businessMonth } from "./businessOperations.js";
import { businessOriginalMatches } from "./headquartersBusinessScope.js";
import { comparisonStaffInWindow, currentStaffComparison, headquartersStaffComparisonWindow, withinStaffComparisonWindow } from "./staffComparison.js";
import { monthlyReportData, monthlyReportCleanupRevision, RETAINED_MONTHLY_DATA_SCHEMA } from "./employeeMonthlyReportCleanup.js";

const identity = (storeId, id) => JSON.stringify([storeId, id]);
const shiftMonth = (month, offset) => {
  const [year, part] = month.split("-").map(Number);
  const index = year * 12 + part - 1 + offset;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String(index % 12 + 1).padStart(2, "0")}`;
};
const sum = (rows, field) => rows.reduce((total, row) => total + (row[field] ?? 0), 0);
const usableAmount = value => Number.isSafeInteger(value) && value >= 0;
function validReportData(row) {
  const report = monthlyReportData(row);
  return ["BC-HQ-AGGREGATE-1", RETAINED_MONTHLY_DATA_SCHEMA].includes(report?.schema) && businessOriginalMatches(row, report.storeId)
    && /^\d{4}-(0[1-9]|1[0-2])$/.test(report.month) && Number.isFinite(Date.parse(report.generatedAt)) ? report : null;
}

// A late upload of an old snapshot must not replace a newer source snapshot.
// Names are labels, not identities: two stores may have an identically named employee.
export function latestHeadquartersReports(reports) {
  const latest = new Map();
  for (const row of reports) {
    const report = validReportData(row);
    if (!report) continue;
    const key = identity(row.sourceStoreId, report.month), old = latest.get(key);
    if (!old || monthlyReportCleanupRevision(row) > monthlyReportCleanupRevision(old)
      || monthlyReportCleanupRevision(row) === monthlyReportCleanupRevision(old) && (Date.parse(report.generatedAt) > Date.parse(monthlyReportData(old).generatedAt)
      || (report.generatedAt === monthlyReportData(old).generatedAt && String(row.receivedAt).localeCompare(String(old.receivedAt)) > 0))) latest.set(key, row);
  }
  return [...latest.values()];
}

export function headquartersChoices(reports, storeId = "", todayMonth) {
  const latest = latestHeadquartersReports(reports);
  const decisions = currentStaffComparison(latest, row => monthlyReportData(row).staff);
  const window = headquartersStaffComparisonWindow(reports.filter(row => validReportData(row)), row => monthlyReportData(row).staff, todayMonth ? `${todayMonth}-01` : undefined);
  const stores = [...new Set(latest.map(row => row.sourceStoreId))].sort();
  const staff = new Map();
  for (const row of [...latest].sort((a, b) => monthlyReportData(a).generatedAt.localeCompare(monthlyReportData(b).generatedAt))) {
    if (storeId && row.sourceStoreId !== storeId) continue;
    for (const member of comparisonStaffInWindow(row, monthlyReportData(row).staff, decisions, window, monthlyReportData(row).month)) {
      const key = identity(row.sourceStoreId, member.staffId);
      staff.set(key, { key, storeId: row.sourceStoreId, staffId: member.staffId, name: member.name });
    }
  }
  return { stores, staff: [...staff.values()], staffComparisonWindow: window };
}

function periodMonths(anchor, unit, todayMonth) {
  const month = Number(anchor.slice(5));
  const count = unit === "year" ? 12 : unit === "quarter" ? 3 : 1;
  const start = shiftMonth(anchor, unit === "year" ? 1 - month : unit === "quarter" ? -(month - 1) % 3 : 0);
  return { all: Array.from({ length: count }, (_, index) => shiftMonth(start, index)), count,
    months: Array.from({ length: count }, (_, index) => shiftMonth(start, index)).filter(value => value <= todayMonth) };
}

export function buildHeadquartersAnalytics({ reports = [], anchor, unit = "month", comparison = "year", storeId = "", staffKey = "", todayMonth }) {
  businessMonth(anchor); businessMonth(todayMonth);
  if (!["month", "quarter", "year"].includes(unit) || !["year", "previous"].includes(comparison)) throw new Error("집계 기간을 확인해주세요.");
  const rows = latestHeadquartersReports(reports), choices = headquartersChoices(reports, storeId, todayMonth);
  const window = choices.staffComparisonWindow;
  const decisions = currentStaffComparison(rows, row => monthlyReportData(row).staff);
  const stores = storeId ? choices.stores.filter(id => id === storeId) : choices.stores;
  const member = staffKey ? choices.staff.find(item => item.key === staffKey) : null;
  if (staffKey && !member) throw new Error("관리사 선택을 다시 확인해주세요.");
  const scope = member ? [member.storeId] : stores;
  const index = new Map(rows.map(row => [identity(row.sourceStoreId, monthlyReportData(row).month), row]));
  const period = periodMonths(anchor, unit, todayMonth), offset = comparison === "year" ? -12 : -period.count;
  const previousMonths = period.months.map(month => shiftMonth(month, offset));
  const aggregate = months => {
    const found = months.flatMap(month => scope.map(id => index.get(identity(id, month))).filter(Boolean));
    let personalUnavailable = 0;
    const personalWindowUnavailable = member ? months.filter(month => !withinStaffComparisonWindow(window, month)).length * scope.length : 0;
    const values = found.flatMap(row => {
      const report = monthlyReportData(row); if (!member) return [report.total];
      if (!withinStaffComparisonWindow(window, report.month)) return [];
      if (!row.businessBinding || !row.staffComparison) { personalUnavailable++; return []; }
      const value = report.staff.find(item => item.staffId === member.staffId);
      if (value && !comparisonStaffInWindow(row, report.staff, decisions, window, report.month).some(item => item.staffId === member.staffId)) { personalUnavailable++; return []; }
      if (!value && row.retainedView) { personalUnavailable++; return []; }
      return [value ?? { records: 0, amount: null }];
    });
    const expected = months.length * scope.length, received = found.length;
    const recorded = values.filter(value => usableAmount(value.amount) && value.records > 0);
    const complete = expected > 0 && received === expected && personalUnavailable === 0 && personalWindowUnavailable === 0;
    return { expected, received, complete, personalUnavailable, personalWindowUnavailable, cleaned: found.filter(r => r.retainedView).length, records: personalWindowUnavailable || !values.length && personalUnavailable ? null : sum(values, "records"),
      amount: complete && recorded.length === values.length ? sum(recorded, "amount") : null,
      observedAmount: !personalWindowUnavailable && recorded.length ? sum(recorded, "amount") : null,
      booked: !member && complete ? found.reduce((n, row) => n + monthlyReportData(row).reservations.booked, 0) : null,
      latestAt: found.map(row => monthlyReportData(row).generatedAt).sort().at(-1) ?? null, rows: found };
  };
  const current = aggregate(period.months), previous = aggregate(previousMonths);
  const provisional = period.months.includes(todayMonth);
  const delta = !provisional && current.amount !== null && previous.amount !== null ? current.amount - previous.amount : null;
  const trendMonths = unit === "month" ? Array.from({ length: 12 }, (_, i) => shiftMonth(anchor, i - 11)).filter(month => month <= todayMonth) : period.months;
  const trend = trendMonths.map(month => ({ month, previousMonth: shiftMonth(month, offset), current: aggregate([month]), previous: aggregate([shiftMonth(month, offset)]) }));
  const groups = { store: new Map(), staff: new Map(), program: new Map() };
  const add = (map, key, name, sourceStoreId, amount, count) => {
    if (!usableAmount(amount)) return;
    const old = map.get(key) ?? { key, name, storeId: sourceStoreId, amount: 0, records: 0 };
    map.set(key, { ...old, name, amount: old.amount + amount, records: old.records + count });
  };
  for (const row of current.rows) {
    if (member && current.personalWindowUnavailable) continue;
    const report = monthlyReportData(row);
    const comparable = new Set(comparisonStaffInWindow(row, report.staff, decisions, window, report.month).map(person => person.staffId));
    const source = member ? comparable.has(member.staffId) && report.staff.find(item => item.staffId === member.staffId) : report.total;
    if (source) add(groups.store, row.sourceStoreId, row.sourceStoreId, row.sourceStoreId, source.amount, source.records);
    for (const person of report.staff) if (!member || person.staffId === member.staffId) {
      if (comparable.has(person.staffId)) add(groups.staff, identity(row.sourceStoreId, person.staffId), person.name, row.sourceStoreId, person.amount, person.records);
      else if (!member) add(groups.staff, identity(row.sourceStoreId, null), "개인 비교 제외", row.sourceStoreId, person.amount, person.records);
    }
    // The contract does not include staff x program cross-tabs. Never infer one.
    if (!member) for (const program of report.programs) add(groups.program, identity(row.sourceStoreId, program.programId), program.name, row.sourceStoreId, program.amount, program.quantity);
  }
  return { current, previous, delta, changeRate: delta !== null && previous.amount > 0 ? delta / previous.amount : null,
    provisional, months: period.months, previousMonths, trend, scope, member, staffComparisonWindow: window,
    groups: Object.fromEntries(Object.entries(groups).map(([key, values]) => [key, [...values.values()].sort((a, b) => b.amount - a.amount || a.key.localeCompare(b.key))])) };
}
