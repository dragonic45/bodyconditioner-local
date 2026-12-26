import { getActiveSaleRecords, getSaleBusinessDate } from "./domain/salesAnalytics.js";
import { shopDateKey, shopMonthKey, shiftShopDateKey } from "./shopDate.js";
import { localComparisonStaff, staffComparisonWindow, withinStaffComparisonWindow } from "./domain/staffComparison.js";

const LOW_SAMPLE_THRESHOLD = 10;

const clean = (value) => String(value ?? "").trim();
const active = (record) => record && !record.deletedAt;
const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);

function dateKey(value = new Date()) {
  const text = clean(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  return shopDateKey(value);
}

function monthKey(value = new Date()) {
  return shopMonthKey(value);
}

function isWithinPeriod(date, period, now) {
  const normalized = dateKey(date);
  if (!normalized) return period === "all";
  if (period === "today") return normalized === dateKey(now);
  if (period === "month") return normalized.startsWith(monthKey(now));
  return true;
}

function newestRecordByVisit(careRecords = []) {
  const byVisit = new Map();
  careRecords.filter(active).forEach((record) => {
    if (!record.visitId) return;
    const current = byVisit.get(record.visitId);
    const isNewer = !current
      || number(record.revision) > number(current.revision)
      || clean(record.updatedAt).localeCompare(clean(current.updatedAt)) > 0;
    if (isNewer) byVisit.set(record.visitId, record);
  });
  return byVisit;
}

function makeProgramLookup(programs = []) {
  return new Map(programs.filter(active).map((program) => [clean(program.id), program]));
}

function buildReversalSet(entries = []) {
  return new Set(entries
    .filter((entry) => active(entry) && entry.originalEntryId && ["cancel", "correct", "restore"].includes(entry.action))
    .map((entry) => clean(entry.originalEntryId)));
}

function careRecordLines({ visits = [], careRecords = [], programs = [], customers = [], period = "month", category = "전체", now = new Date() } = {}) {
  const programById = makeProgramLookup(programs);
  const customerById = new Map(customers.filter(active).map((customer) => [clean(customer.id), customer]));
  const latestCareByVisit = newestRecordByVisit(careRecords);

  return visits
    .filter(active)
    .filter((visit) => isWithinPeriod(visit.date ?? visit.createdAt, period, now))
    .flatMap((visit) => {
      const careRecord = latestCareByVisit.get(visit.id);
      if (!careRecord || careRecord.status !== "complete") return [];
      return (careRecord.performedCareItems ?? []).map((item) => {
        const program = programById.get(clean(item.programId));
        const categorySnapshot = clean(item.categorySnapshot) || program?.category || "미분류";
        if (category !== "전체" && categorySnapshot !== category) return null;
        return {
          visit,
          careRecord,
          customer: customerById.get(clean(visit.customerId)) ?? null,
          program,
          programId: clean(item.programId),
          programName: item.nameSnapshot || program?.name || "프로그램 미지정",
          category: categorySnapshot,
          catalogValue: number(item.listPriceSnapshot ?? program?.price),
          duration: number(item.durationSnapshot ?? program?.duration),
          responsibleStaffId: clean(careRecord.responsibleStaffId ?? careRecord.therapistId) || "담당 미지정",
          therapistId: clean(careRecord.responsibleStaffId ?? careRecord.therapistId) || "담당 미지정",
          date: dateKey(visit.date ?? visit.createdAt ?? careRecord.updatedAt),
        };
      }).filter(Boolean);
    });
}

function activeDeductionEntries(entries = [], { period = "month", category = "전체", programs = [], now = new Date() } = {}) {
  const reversed = buildReversalSet(entries);
  return entries
    .filter(active)
    .filter((entry) => !reversed.has(clean(entry.id)))
    .filter((entry) => entry.delta < 0 && ["consume", "correct"].includes(entry.action))
    .filter((entry) => isWithinPeriod(entry.occurredAt ?? entry.createdAt, period, now))
    .filter((entry) => {
      if (category === "전체") return true;
      return benefitCategorySnapshot(entry) === category;
    });
}

function benefitCategorySnapshot(entry = {}) {
  if (Object.prototype.hasOwnProperty.call(entry, "categorySnapshot")) {
    return clean(entry.categorySnapshot) || "미분류";
  }
  if (Object.prototype.hasOwnProperty.call(entry, "programCategorySnapshot")) {
    return clean(entry.programCategorySnapshot) || "미분류";
  }
  return "분류 정보 없음";
}

function activeSalesEntries(entries = [], { period = "month", category = "전체", programs = [], now = new Date() } = {}) {
  const programById = makeProgramLookup(programs);
  return getActiveSaleRecords(entries)
    .filter((entry) => isWithinPeriod(getSaleBusinessDate(entry, entries), period, now))
    .filter((entry) => {
      if (category === "전체") return true;
      return (entry.categorySnapshot || entry.programCategorySnapshot || programById.get(clean(entry.programId))?.category) === category;
    });
}

function activeProposalEntries(entries = [], { period = "month", category = "전체", programs = [], now = new Date() } = {}) {
  const programById = makeProgramLookup(programs);
  return entries
    .filter(active)
    .filter((entry) => isWithinPeriod(entry.proposedAt ?? entry.createdAt, period, now))
    .filter((entry) => {
      if (category === "전체") return true;
      return (entry.programCategorySnapshot || programById.get(clean(entry.programId))?.category) === category;
    });
}

function sum(values) {
  return values.reduce((total, value) => total + number(value), 0);
}

function saleAmount(entry) {
  return number(
    entry.totals?.internalSaleAmountTotal
    ?? entry.internalSaleAmount
    ?? entry.netSalesAmount
    ?? entry.saleAmount,
  );
}

function bucketByKey(items, keyForItem) {
  const buckets = new Map();
  items.forEach((item) => {
    const key = keyForItem(item);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  });
  return buckets;
}

function makeProgramRowKey(programId, category) {
  return JSON.stringify([clean(programId) || "none", clean(category) || "미분류"]);
}

function lastSevenDays(now = new Date()) {
  const today = dateKey(now);
  return Array.from({ length: 7 }, (_, index) => shiftShopDateKey(today, index - 6));
}

function makeProgramRows(lines, deductions, salesEntries, proposals, programs = []) {
  const programById = makeProgramLookup(programs);
  const categoryForProgramRecord = (entry, ...snapshotFields) => {
    const snapshot = snapshotFields.map((field) => clean(entry?.[field])).find(Boolean);
    return snapshot || programById.get(clean(entry?.programId))?.category || "미분류";
  };
  const deductionByProgram = bucketByKey(deductions, (entry) => (
    makeProgramRowKey(entry.programId, benefitCategorySnapshot(entry))
  ));
  const salesByProgram = bucketByKey(salesEntries, (entry) => (
    makeProgramRowKey(entry.programId, categoryForProgramRecord(entry, "categorySnapshot", "programCategorySnapshot"))
  ));
  const proposalsByProgram = bucketByKey(proposals, (entry) => (
    makeProgramRowKey(entry.programId, categoryForProgramRecord(entry, "programCategorySnapshot", "categorySnapshot"))
  ));
  const buckets = bucketByKey(lines, (line) => makeProgramRowKey(line.programId, line.category));
  const keys = new Set([...buckets.keys(), ...deductionByProgram.keys(), ...salesByProgram.keys(), ...proposalsByProgram.keys()]);

  return [...keys].map((programRowKey) => {
    const [programId, category] = JSON.parse(programRowKey);
    const program = programById.get(programId);
    const lineItems = buckets.get(programRowKey) ?? [];
    const deductionItems = deductionByProgram.get(programRowKey) ?? [];
    const saleItems = salesByProgram.get(programRowKey) ?? [];
    const proposalItems = proposalsByProgram.get(programRowKey) ?? [];
    const customers = new Set(lineItems.map((line) => clean(line.customer?.id ?? line.visit.customerId)).filter(Boolean));
    saleItems.forEach((entry) => { if (entry.customerId) customers.add(clean(entry.customerId)); });
    const repeatCustomers = new Set();
    const visitsByCustomer = bucketByKey(lineItems, (line) => clean(line.customer?.id ?? line.visit.customerId));
    visitsByCustomer.forEach((customerLines, customerId) => {
      const uniqueVisits = new Set(customerLines.map((line) => line.visit.id));
      if (uniqueVisits.size >= 2) repeatCustomers.add(customerId);
    });
    return {
      programRowKey,
      programId,
      name: lineItems[0]?.programName || program?.name || deductionItems[0]?.programNameSnapshot || saleItems[0]?.programNameSnapshot || proposalItems[0]?.programNameSnapshot || "프로그램 미지정",
      category,
      careCount: lineItems.length,
      customerCount: customers.size,
      repeatCustomerCount: repeatCustomers.size,
      repeatRate: customers.size ? repeatCustomers.size / customers.size : null,
      catalogValue: sum(lineItems.map((line) => line.catalogValue)),
      internalSalesAmount: sum(saleItems.map(saleAmount)),
      proposalPresented: proposalItems.filter((entry) => entry.status !== "draft").length,
      proposalSelected: proposalItems.filter((entry) => entry.status === "selected").length,
      proposalConversionRate: proposalItems.filter((entry) => entry.status !== "draft").length
        ? proposalItems.filter((entry) => entry.status === "selected").length / proposalItems.filter((entry) => entry.status !== "draft").length
        : null,
      internalDeductedAmount: sum(deductionItems
        .filter((entry) => entry.unit === "amount")
        .map((entry) => Math.abs(number(entry.delta)))),
      sessionUsed: sum(deductionItems
        .filter((entry) => entry.unit === "session")
        .map((entry) => Math.abs(number(entry.delta)))),
      mileageUsed: sum(deductionItems
        .filter((entry) => entry.unit === "point")
        .map((entry) => Math.abs(number(entry.delta)))),
    };
  }).sort((a, b) => b.internalSalesAmount - a.internalSalesAmount || b.careCount - a.careCount || b.catalogValue - a.catalogValue);
}

function dominantProgram(lines = [], saleEntries = [], programs = []) {
  const programById = makeProgramLookup(programs);
  const scores = new Map();
  const add = (key, name, careCount = 0, salesAmount = 0) => {
    const normalizedKey = clean(key) || clean(name) || "none";
    const row = scores.get(normalizedKey) ?? {
      name: clean(name) || "프로그램 미지정",
      careCount: 0,
      salesAmount: 0,
    };
    row.careCount += careCount;
    row.salesAmount += salesAmount;
    scores.set(normalizedKey, row);
  };
  lines.forEach((line) => add(line.programId, line.programName, 1, 0));
  saleEntries.forEach((entry) => {
    const program = programById.get(clean(entry.programId));
    add(
      entry.programId,
      entry.nameSnapshot ?? entry.programNameSnapshot ?? program?.name,
      0,
      saleAmount(entry),
    );
  });
  return [...scores.values()]
    .sort((a, b) => b.careCount - a.careCount || b.salesAmount - a.salesAmount || a.name.localeCompare(b.name, "ko"))[0]
    ?? { name: "기록 없음", careCount: 0, salesAmount: 0 };
}

function makeStaffLookup(staffMembers = []) {
  return new Map(staffMembers
    .filter((staff) => staff && !staff.deletedAt)
    .map((staff) => [clean(staff.id ?? staff.staffId), staff]));
}

function makeStaffRows(lines, salesEntries = [], programs = [], staffMembers = [], window, originals = salesEntries) {
  const staffById = makeStaffLookup(localComparisonStaff(staffMembers));
  const originalById = new Map(originals.map(entry => [String(entry.id), entry]));
  const salesDate = entry => dateKey(getSaleBusinessDate(entry, originalById));
  const comparableId = (id, date) => staffById.has(id) && withinStaffComparisonWindow(window, date) ? id : null;
  const careByStaff = bucketByKey(lines, line => comparableId(line.responsibleStaffId || line.therapistId, line.date));
  const salesByStaff = bucketByKey(
    salesEntries,
    entry => comparableId(clean(entry.responsibleStaffId ?? entry.salesStaffId ?? entry.saleStaffId), salesDate(entry)),
  );
  const keys = new Set([...careByStaff.keys(), ...salesByStaff.keys()]);

  return [...keys].map((staffId) => {
    const staffLines = careByStaff.get(staffId) ?? [];
    const staffSales = salesByStaff.get(staffId) ?? [];
    const customerIds = new Set(staffLines
      .map((line) => clean(line.customer?.id ?? line.visit.customerId))
      .filter(Boolean));
    staffSales.forEach((entry) => {
      if (entry.customerId) customerIds.add(clean(entry.customerId));
    });
    const program = dominantProgram(staffLines, staffSales, programs);
    const catalogValue = sum(staffLines.map((line) => line.catalogValue));
    const internalSalesAmount = sum(staffSales.map(saleAmount));
    const latestDate = [
      ...staffLines.map((line) => line.date),
      ...staffSales.map(salesDate),
    ].filter(Boolean).sort().at(-1) ?? "";
    const staff = staffById.get(staffId) ?? null;
    return {
      staffId,
      comparisonExcluded: staffId === null,
      displayName: staffId === null ? "개인 비교 제외" : clean(staff?.name ?? staff?.displayName),
      role: clean(staff?.role) || null,
      employmentState: clean(staff?.employmentState ?? staff?.status) || null,
      careCount: staffLines.length,
      visitCount: new Set(staffLines.map((line) => clean(line.visit.id)).filter(Boolean)).size,
      customerCount: customerIds.size,
      catalogValue,
      internalSalesAmount,
      saleRecordCount: staffSales.length,
      averageCustomerValue: customerIds.size ? Math.round(catalogValue / customerIds.size) : 0,
      preferredProgramName: program.name,
      latestDate,
      totalContributionValue: catalogValue + internalSalesAmount,
    };
  }).sort((a, b) => (
    b.totalContributionValue - a.totalContributionValue
    || b.careCount - a.careCount
    || String(a.staffId).localeCompare(String(b.staffId), "ko")
  ));
}

function makeBenefitSummary(accounts = []) {
  const empty = {
    balance: { type: "balance", unit: "amount", currentValue: 0, accountCount: 0, activeAccountCount: 0 },
    pass: { type: "pass", unit: "session", currentValue: 0, accountCount: 0, activeAccountCount: 0 },
    membership: { type: "membership", unit: "session", currentValue: 0, accountCount: 0, activeAccountCount: 0 },
    mileage: { type: "mileage", unit: "point", currentValue: 0, accountCount: 0, activeAccountCount: 0 },
  };
  accounts.filter(active).forEach((account) => {
    const type = clean(account.type);
    if (!empty[type]) return;
    empty[type].currentValue += number(account.currentValue);
    empty[type].accountCount += 1;
    if ((clean(account.status) || "active") === "active") empty[type].activeAccountCount += 1;
  });
  return empty;
}

function makeCustomerRows(lines, deductions, salesEntries, proposals, customers = [], programs = [], periodVisits = [], benefitAccounts = []) {
  const deletedCustomerIds = new Set(customers
    .filter((customer) => customer?.deletedAt)
    .map((customer) => clean(customer.id))
    .filter(Boolean));
  const customerById = new Map(customers.filter(active).map((customer) => [clean(customer.id), customer]));
  const careByCustomer = bucketByKey(lines, (line) => clean(line.customer?.id ?? line.visit.customerId));
  const visitsByCustomer = bucketByKey(periodVisits, (visit) => clean(visit.customerId));
  const deductionsByCustomer = bucketByKey(deductions, (entry) => clean(entry.customerId));
  const salesByCustomer = bucketByKey(salesEntries, (entry) => clean(entry.customerId));
  const proposalsByCustomer = bucketByKey(proposals, (entry) => clean(entry.customerId));
  const benefitsByCustomer = bucketByKey(benefitAccounts.filter(active), (account) => clean(account.customerId));
  const keys = new Set([
    ...customerById.keys(),
    ...careByCustomer.keys(),
    ...visitsByCustomer.keys(),
    ...deductionsByCustomer.keys(),
    ...salesByCustomer.keys(),
    ...proposalsByCustomer.keys(),
    ...benefitsByCustomer.keys(),
  ]);
  keys.delete("");
  deletedCustomerIds.forEach((customerId) => keys.delete(customerId));

  return [...keys].map((customerId) => {
    const customer = customerById.get(customerId) ?? null;
    const customerLines = careByCustomer.get(customerId) ?? [];
    const customerVisits = visitsByCustomer.get(customerId) ?? [];
    const customerDeductions = deductionsByCustomer.get(customerId) ?? [];
    const customerSales = salesByCustomer.get(customerId) ?? [];
    const customerProposals = proposalsByCustomer.get(customerId) ?? [];
    const customerBenefits = benefitsByCustomer.get(customerId) ?? [];
    const program = dominantProgram(customerLines, customerSales, programs);
    const catalogValue = sum(customerLines.map((line) => line.catalogValue));
    const internalSalesAmount = sum(customerSales.map(saleAmount));
    const completedVisitIds = new Set(customerLines.map((line) => clean(line.visit.id)).filter(Boolean));
    const latestCareDate = customerLines.map((line) => line.date).filter(Boolean).sort().at(-1) ?? "";
    const latestCareLine = customerLines
      .filter((line) => line.date)
      .sort((a, b) => b.date.localeCompare(a.date) || clean(b.visit.id).localeCompare(clean(a.visit.id)))[0] ?? null;
    const latestVisitDate = customerVisits
      .map((visit) => dateKey(visit.date ?? visit.createdAt))
      .filter(Boolean)
      .sort()
      .at(-1) ?? "";
    const latestSaleDate = customerSales
      .map((entry) => dateKey(entry.occurredAt ?? entry.saleDate ?? entry.createdAt))
      .filter(Boolean)
      .sort()
      .at(-1) ?? "";
    const presentedProposals = customerProposals.filter((entry) => entry.status !== "draft").length;
    const selectedProposals = customerProposals.filter((entry) => entry.status === "selected").length;
    return {
      customerId,
      name: clean(customer?.name) || customerId,
      phone: clean(customer?.phone),
      careCount: customerLines.length,
      completedVisitCount: completedVisitIds.size,
      visitCount: new Set(customerVisits.map((visit) => clean(visit.id)).filter(Boolean)).size,
      staffIds: [...new Set(customerLines.map((line) => line.responsibleStaffId ?? line.therapistId).filter(Boolean))],
      preferredProgramName: program.name,
      preferredProgramCount: program.careCount,
      catalogValue,
      internalSalesAmount,
      saleRecordCount: customerSales.length,
      internalDeductedAmount: sum(customerDeductions
        .filter((entry) => entry.unit === "amount")
        .map((entry) => Math.abs(number(entry.delta)))),
      sessionUsed: sum(customerDeductions
        .filter((entry) => entry.unit === "session")
        .map((entry) => Math.abs(number(entry.delta)))),
      mileageUsed: sum(customerDeductions
        .filter((entry) => entry.unit === "point")
        .map((entry) => Math.abs(number(entry.delta)))),
      proposalPresented: presentedProposals,
      proposalSelected: selectedProposals,
      proposalConversionRate: presentedProposals ? selectedProposals / presentedProposals : null,
      latestCareDate,
      latestCareProgramName: latestCareLine?.programName ?? "기록 없음",
      latestVisitDate,
      latestActivityDate: [latestVisitDate, latestCareDate, latestSaleDate].filter(Boolean).sort().at(-1) ?? "",
      currentBenefits: makeBenefitSummary(customerBenefits),
      totalContributionValue: catalogValue + internalSalesAmount,
    };
  }).sort((a, b) => (
    Number(Boolean(b.latestActivityDate)) - Number(Boolean(a.latestActivityDate))
    || b.totalContributionValue - a.totalContributionValue
    || b.careCount - a.careCount
    || a.name.localeCompare(b.name, "ko")
  ));
}

function concernTokens(customer) {
  return clean(customer?.concern)
    .split(/[·,/]/)
    .map((token) => token.trim())
    .filter(Boolean);
}

function makeCustomerFocusRows(lines) {
  const rows = new Map();
  lines.forEach((line) => {
    concernTokens(line.customer).forEach((token) => {
      const row = rows.get(token) ?? {
        label: token,
        careCount: 0,
        customerIds: new Set(),
        catalogValue: 0,
      };
      row.careCount += 1;
      row.catalogValue += line.catalogValue;
      if (line.customer?.id) row.customerIds.add(line.customer.id);
      rows.set(token, row);
    });
  });
  return [...rows.values()]
    .map((row) => ({
      label: row.label,
      careCount: row.careCount,
      customerCount: row.customerIds.size,
      catalogValue: row.catalogValue,
    }))
    .sort((a, b) => b.careCount - a.careCount || b.catalogValue - a.catalogValue)
    .slice(0, 6);
}

function makeFlowRows(lines, deductions, now) {
  const days = lastSevenDays(now);
  const linesByDate = bucketByKey(lines, (line) => line.date);
  const deductionsByDate = bucketByKey(deductions, (entry) => dateKey(entry.occurredAt ?? entry.createdAt));
  return days.map((date) => {
    const dayLines = linesByDate.get(date) ?? [];
    const dayDeductions = deductionsByDate.get(date) ?? [];
    return {
      date,
      label: `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`,
      careCount: dayLines.length,
      catalogValue: sum(dayLines.map((line) => line.catalogValue)),
      internalDeductedAmount: sum(dayDeductions
        .filter((entry) => entry.unit === "amount")
        .map((entry) => Math.abs(number(entry.delta)))),
    };
  });
}

export function buildSalesAnalytics({
  customers = [],
  visits = [],
  careRecords = [],
  benefitAccounts = [],
  benefitLedgerEntries = [],
  salesProposals = [],
  salesLedgerEntries = [],
  staffMembers = [],
  programs = [],
  filters = {},
  now = new Date(),
} = {}) {
  const period = filters.period ?? "month";
  const category = filters.category ?? "전체";
  const lines = careRecordLines({ visits, careRecords, programs, customers, period, category, now });
  const deductions = activeDeductionEntries(benefitLedgerEntries, { period, category, programs, now });
  const manualSales = activeSalesEntries(salesLedgerEntries, { period, category, programs, now });
  const proposals = activeProposalEntries(salesProposals, { period, category, programs, now });
  const periodVisits = visits.filter(active).filter((visit) => isWithinPeriod(visit.date ?? visit.createdAt, period, now));
  const firstVisits = periodVisits.filter((visit) => clean(visit.round).includes("첫 방문")).length;
  const returnVisits = Math.max(0, periodVisits.length - firstVisits);
  const completedVisitIds = new Set(lines.map((line) => line.visit.id));
  const customerIds = new Set(lines.map((line) => clean(line.customer?.id ?? line.visit.customerId)).filter(Boolean));
  const catalogValue = sum(lines.map((line) => line.catalogValue));
  const internalDeductedAmount = sum(deductions
    .filter((entry) => entry.unit === "amount")
    .map((entry) => Math.abs(number(entry.delta))));
  const internalSalesAmount = sum(manualSales.map(saleAmount));
  const presentedProposals = proposals.filter((entry) => entry.status !== "draft").length;
  const selectedProposals = proposals.filter((entry) => entry.status === "selected").length;
  const programRows = makeProgramRows(lines, deductions, manualSales, proposals, programs);
  const topProgram = programRows[0] ?? null;
  const comparisonWindow = staffComparisonWindow(now);

  return {
    filters: { period, category },
    labels: {
      period: period === "today" ? "오늘" : period === "month" ? `${monthKey(now)} 월간` : "전체 기간",
      category,
    },
    counts: {
      visits: periodVisits.length,
      completedVisits: completedVisitIds.size,
      careItems: lines.length,
      saleRecords: manualSales.length,
      customers: customerIds.size,
      firstVisits,
      returnVisits,
      presentedProposals,
      selectedProposals,
    },
    metrics: {
      catalogValue,
      internalSalesAmount,
      internalDeductedAmount,
      averageCatalogValue: completedVisitIds.size ? Math.round(catalogValue / completedVisitIds.size) : 0,
      firstVisitRatio: periodVisits.length ? firstVisits / periodVisits.length : null,
      returnVisitRatio: periodVisits.length ? returnVisits / periodVisits.length : null,
      topProgramName: topProgram?.name ?? "데이터 없음",
      topProgramShare: lines.length ? (topProgram?.careCount ?? 0) / lines.length : null,
      topProgramRepeatRate: topProgram?.repeatRate ?? null,
      proposalConversionRate: presentedProposals ? selectedProposals / presentedProposals : null,
    },
    programRows,
    customerRows: makeCustomerRows(lines, deductions, manualSales, proposals, customers, programs, periodVisits, benefitAccounts),
    staffRows: makeStaffRows(lines, manualSales, programs, staffMembers, comparisonWindow, salesLedgerEntries),
    staffComparisonWindow: comparisonWindow,
    customerFocusRows: makeCustomerFocusRows(lines),
    flowRows: makeFlowRows(lines, deductions, now),
    deductionSummary: {
      amount: internalDeductedAmount,
      sessions: sum(deductions.filter((entry) => entry.unit === "session").map((entry) => Math.abs(number(entry.delta)))),
      mileage: sum(deductions.filter((entry) => entry.unit === "point").map((entry) => Math.abs(number(entry.delta)))),
    },
    lowSample: lines.length < LOW_SAMPLE_THRESHOLD,
    lowSampleThreshold: LOW_SAMPLE_THRESHOLD,
    basis: "관리 완료 기록의 카탈로그 기준가와 내부 혜택 차감 원장을 분리 집계합니다.",
  };
}

export const SALES_PERIOD_OPTIONS = Object.freeze([
  { value: "today", label: "오늘" },
  { value: "month", label: "이번 달" },
  { value: "all", label: "전체" },
]);
