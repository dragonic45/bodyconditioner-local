import { getActiveSaleRecords, getSaleBusinessDate } from "./domain/salesAnalytics.js";
import { shopDateKey } from "./shopDate.js";
import { localComparisonStaff, staffComparisonWindow, withinStaffComparisonWindow } from "./domain/staffComparison.js";

const text = (value) => String(value ?? "").trim();
const pad = (value) => String(value).padStart(2, "0");
const sum = (rows) => rows.reduce((total, row) => total + row.amount, 0);
const monthsInUnit = { month: 1, quarter: 3, year: 12 };
const minDate = (left, right) => left < right ? left : right;

function dateKey(value) {
  if (value === null || value === undefined || value === "") return "";
  const key = shopDateKey(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return "";
  const [year, month, day] = key.split("-").map(Number);
  if (year < 1800 || year > 2200) return "";
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.toISOString().slice(0, 10) === key ? key : "";
}

function monthDate(year, month, day = 1) {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

function shiftMonth(key, months) {
  const [year, month, day] = key.split("-").map(Number);
  const first = monthDate(year, month + months);
  const [nextYear, nextMonth] = first.split("-").map(Number);
  const lastDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  return `${first.slice(0, 7)}-${pad(Math.min(day, lastDay))}`;
}

function periodBounds(anchor, unit) {
  const [year, month] = anchor.split("-").map(Number);
  const firstMonth = unit === "year" ? 1 : unit === "quarter" ? Math.floor((month - 1) / 3) * 3 + 1 : month;
  return {
    startDate: monthDate(year, firstMonth),
    fullEndDate: monthDate(year, firstMonth + monthsInUnit[unit], 0),
    label: unit === "year" ? `${year}년` : unit === "quarter" ? `${year}년 ${Math.floor((month - 1) / 3) + 1}분기` : `${year}년 ${month}월`,
  };
}

export function getSalesComparisonPeriods({ unit = "month", anchor, comparison = "year", now = new Date() } = {}) {
  const today = dateKey(now);
  const selected = dateKey(anchor ?? today);
  if (!today || !selected || !Object.hasOwn(monthsInUnit, unit) || !["year", "previous", "none"].includes(comparison)) {
    throw new RangeError("집계 기간을 확인해주세요.");
  }
  const bounds = periodBounds(selected, unit);
  const current = {
    ...bounds,
    endDate: minDate(bounds.fullEndDate, today),
    partial: today < bounds.fullEndDate,
    empty: today < bounds.startDate,
  };
  let previous = null;
  if (comparison !== "none") {
    const offset = comparison === "year" ? -12 : -monthsInUnit[unit];
    const prior = periodBounds(shiftMonth(bounds.startDate, offset), unit);
    previous = {
      ...prior,
      endDate: current.partial ? minDate(shiftMonth(current.endDate, offset), prior.fullEndDate) : prior.fullEndDate,
      partial: current.partial,
      empty: current.empty,
    };
  }
  return { unit, comparison, today, current, previous };
}

function rootRecord(record, byId) {
  let current = record;
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const parent = current.originalEntryId ?? current.originalRecordId;
    if (!parent || !byId.has(String(parent))) break;
    current = byId.get(String(parent));
  }
  return current;
}

function lineCategory(line, snapshot) {
  for (const [source, key] of [[line, "categorySnapshot"], [line, "programCategorySnapshot"], [snapshot, "categorySnapshot"], [snapshot, "category"]]) {
    if (Object.hasOwn(source, key)) return text(source[key]) || "미분류";
  }
  return "분류 정보 없음";
}

function amountValue(value) {
  if (!["number", "string"].includes(typeof value) || (typeof value === "string" && value.trim() === "")) return null;
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : null;
}

// Resolve the complete immutable chain BEFORE filtering dates, staff or stores.
// The result is a read-only projection; no original ledger object is modified.
export function prepareSalesComparisonData({ records = [], programs = [], staffMembers = [], stores = [], now = new Date() } = {}) {
  const byId = new Map(records.filter((row) => row?.id).map((row) => [String(row.id), row]));
  const programNames = new Map(programs.map((row) => [text(row.id), text(row.name)]));
  const eligibleStaff = localComparisonStaff(staffMembers);
  const staffNames = new Map(eligibleStaff.map((row) => [text(row.id ?? row.staffId), text(row.name ?? row.displayName)]));
  const window = staffComparisonWindow(now);
  const storeNames = new Map(stores.map((row) => [text(row.id), text(row.name)]));
  const rows = [];
  const issues = { invalidDateRecords: 0, invalidAmountRecords: 0, inconsistentTotalRecords: 0 };
  for (const record of getActiveSaleRecords(records)) {
    const root = rootRecord(record, byId);
    const date = dateKey(getSaleBusinessDate(record, byId));
    if (!date) { issues.invalidDateRecords += 1; continue; }
    const staffId = text(record.responsibleStaffId ?? root?.responsibleStaffId ?? record.salesStaffId ?? root?.salesStaffId ?? record.careStaffId ?? root?.careStaffId) || null;
    const storeId = text(record.storeId ?? root?.storeId) || null;
    const multiLine = Array.isArray(record.lines) && record.lines.length > 0;
    const lines = multiLine ? record.lines : [record];
    const projected = lines.map((line) => {
      if (!line || typeof line !== "object") return null;
      const snapshot = line.programSnapshot && typeof line.programSnapshot === "object" ? line.programSnapshot : {};
      const amount = amountValue(line.internalSaleAmount ?? line.saleAmount ?? (!multiLine ? record.totals?.internalSaleAmountTotal ?? record.netSalesAmount : undefined));
      if (amount === null) return null;
      const programId = text(line.programId ?? snapshot.programId ?? snapshot.id) || null;
      const name = text(line.nameSnapshot ?? line.programNameSnapshot ?? snapshot.nameSnapshot ?? snapshot.name)
        || programNames.get(programId) || "프로그램 미지정";
      const category = lineCategory(line, snapshot);
      return {
        recordId: String(record.id), date, amount, staffId, storeId,
        customerId: text(record.customerId ?? root?.customerId) || null,
        programId, programKey: JSON.stringify([programId, category, programId ? null : name]),
        name, category,
      };
    });
    if (projected.some((line) => !line) || !Number.isSafeInteger(sum(projected))) {
      issues.invalidAmountRecords += 1; continue;
    }
    if (multiLine && record.totals?.internalSaleAmountTotal !== undefined && amountValue(record.totals.internalSaleAmountTotal) !== sum(projected)) {
      issues.inconsistentTotalRecords += 1; continue;
    }
    rows.push(...projected);
  }
  // Stable ordering makes historical display labels deterministic, including corrections.
  rows.sort((left, right) => right.date.localeCompare(left.date) || left.recordId.localeCompare(right.recordId));
  const choices = (field, names, missingLabel, prefix, selectedRows = rows) => [...new Set(selectedRows.map((row) => row[field]))]
    .sort((a, b) => String(a).localeCompare(String(b)))
    .map((id, index) => ({ id, label: id === null ? missingLabel : names.get(id) || `이름 미등록 ${prefix} ${index + 1}` }))
    .sort((left, right) => left.label.localeCompare(right.label, "ko") || String(left.id).localeCompare(String(right.id)));
  return {
    rows, issues, excludedRecordCount: Object.values(issues).reduce((total, value) => total + value, 0),
    eligibleStaffIds: [...staffNames.keys()], staffComparisonWindow: window,
    staffChoices: choices("staffId", staffNames, "책임관리사 미지정", "직원", rows.filter(row => staffNames.has(row.staffId) && withinStaffComparisonWindow(window, row.date))),
    storeChoices: choices("storeId", storeNames, "매장 미지정", "매장"),
    categories: [...new Set(rows.map((row) => row.category))].sort((a, b) => a.localeCompare(b, "ko")),
  };
}

function inPeriod(row, period) {
  return period && !period.empty && row.date >= period.startDate && row.date <= period.endDate;
}

function summarize(rows) {
  const recordCount = new Set(rows.map((row) => row.recordId)).size;
  const amount = sum(rows);
  if (!Number.isSafeInteger(amount)) throw new RangeError("집계 금액의 범위를 확인해주세요.");
  return {
    amount, recordCount,
    customerCount: new Set(rows.map((row) => row.customerId).filter(Boolean)).size,
    averageAmount: recordCount ? Math.round(amount / recordCount) : null,
  };
}

function bucket(period, unit, index) {
  if (!period || period.empty) return null;
  const [year, month] = period.startDate.split("-").map(Number);
  const startDate = unit === "month" ? monthDate(year, month, index + 1) : monthDate(year, month + index);
  const endDate = unit === "month" ? startDate : minDate(monthDate(year, month + index + 1, 0), period.endDate);
  if (startDate > period.endDate || startDate > period.fullEndDate) return null;
  return { startDate, endDate };
}

function makeTrend(currentRows, previousRows, periods, unavailableFor = () => null) {
  const { unit, current, previous } = periods;
  const length = unit === "month"
    ? Math.max(Number(current.fullEndDate.slice(8)), Number(previous?.fullEndDate.slice(8) ?? 0))
    : monthsInUnit[unit];
  const points = Array.from({ length }, (_, index) => {
    const currentBucket = bucket(current, unit, index);
    const previousBucket = bucket(previous, unit, index);
    const bucketAmount = (rows, range) => range && !unavailableFor(range) ? sum(rows.filter((row) => row.date >= range.startDate && row.date <= range.endDate)) : null;
    return {
      key: String(index),
      label: unit === "month" ? `${index + 1}일` : `${Number(shiftMonth(current.startDate, index).slice(5, 7))}월`,
      currentRange: currentBucket, previousRange: previousBucket,
      currentAmount: bucketAmount(currentRows, currentBucket),
      previousAmount: bucketAmount(previousRows, previousBucket),
      currentUnavailable: currentBucket ? unavailableFor(currentBucket) : null,
      previousUnavailable: previousBucket ? unavailableFor(previousBucket) : null,
    };
  });
  while (points.length > 0 && !points.at(-1).currentRange && !points.at(-1).previousRange) points.pop();
  return points;
}

function distribution(rows, group, source, comparable) {
  const field = group === "staff" ? "staffId" : group === "store" ? "storeId" : "programKey";
  const labels = new Map((group === "staff" ? source.staffChoices : source.storeChoices).map((row) => [row.id, row.label]));
  const groups = new Map();
  for (const row of rows) {
    const excluded = group === "staff" && !comparable(row);
    const id = excluded ? null : row[field];
    const item = groups.get(id) ?? { id, comparisonExcluded: excluded, name: excluded ? "개인 비교 제외" : group === "program" ? row.name : labels.get(id), category: group === "program" ? row.category : "", amount: 0, recordIds: new Set() };
    item.amount += row.amount;
    item.recordIds.add(row.recordId);
    groups.set(id, item);
  }
  const total = sum(rows);
  return [...groups.values()]
    .map(({ recordIds, ...row }) => ({ ...row, recordCount: recordIds.size, share: total > 0 ? row.amount / total : null }))
    .sort((left, right) => right.amount - left.amount || String(left.name).localeCompare(String(right.name), "ko"));
}

export function buildSalesComparison({ source, records = [], programs = [], staffMembers = [], stores = [], filters = {}, unit = "month", anchor, comparison = "year", now = new Date(), group = "program" } = {}) {
  const prepared = source ?? prepareSalesComparisonData({ records, programs, staffMembers, stores, now });
  const periods = getSalesComparisonPeriods({ unit, anchor, comparison, now });
  const window = staffComparisonWindow(now), eligible = new Set(prepared.eligibleStaffIds);
  const personal = filters.staffId !== undefined;
  const comparable = row => eligible.has(row.staffId) && withinStaffComparisonWindow(window, row.date);
  const unavailableFor = period => !personal ? null : !eligible.has(filters.staffId) ? "staff_unverified"
    : !withinStaffComparisonWindow(window, period.startDate) || !withinStaffComparisonWindow(window, period.endDate) ? "outside_window" : null;
  const scoped = prepared.rows.filter((row) => (
    (filters.staffId === undefined || row.staffId === filters.staffId)
    && (filters.storeId === undefined || row.storeId === filters.storeId)
    && (!filters.category || row.category === filters.category) && (!personal || comparable(row))
  ));
  const currentRows = scoped.filter((row) => inPeriod(row, periods.current));
  const previousRows = scoped.filter((row) => inPeriod(row, periods.previous));
  const summary = (rows, period) => unavailableFor(period) ? { amount: null, recordCount: null, customerCount: null,
    averageAmount: null, comparisonUnavailable: unavailableFor(period) } : summarize(rows);
  const current = summary(currentRows, periods.current);
  const previous = periods.previous ? summary(previousRows, periods.previous) : null;
  const comparisonState = current.comparisonUnavailable || previous?.comparisonUnavailable ? "comparison_unavailable" : !previous ? "not_requested" : !previous.recordCount ? "no_comparison_records" : !current.recordCount ? "no_current_records" : previous.amount === 0 ? "zero_comparison_amount" : "available";
  const deltaAmount = previous?.recordCount && current.recordCount ? current.amount - previous.amount : null;
  return {
    periods, current, previous, comparisonState, deltaAmount,
    changeRate: comparisonState === "available" ? deltaAmount / previous.amount : null,
    trend: makeTrend(currentRows, previousRows, periods, unavailableFor),
    distribution: current.comparisonUnavailable ? [] : distribution(currentRows, ["staff", "store"].includes(group) ? group : "program", prepared, comparable),
    staffComparisonWindow: window,
    group, excludedRecordCount: prepared.excludedRecordCount,
  };
}

export function compactSalesShares(rows = [], limit = 5) {
  const positive = rows.filter((row) => row.amount > 0);
  if (positive.length <= limit + 1) return positive;
  const remainder = positive.slice(limit);
  return [...positive.slice(0, limit), {
    id: "other", name: `기타 ${remainder.length}개`, category: "",
    amount: sum(remainder), share: remainder.reduce((total, row) => total + row.share, 0),
    // A multi-line sale can span groups; summing record counts would double count.
    recordCount: null,
  }];
}
