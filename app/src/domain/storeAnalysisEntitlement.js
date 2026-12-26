import { buildSalesKpis, assertSalesManager } from "./salesAnalytics.js";
import { storePlanFeatureAccess } from "./storePlans.js";
import { storeMasterOverrideMatches, validateStoreWorkEntitlementProof, validateStoreWorkEntitlementView } from "./storeWorkEntitlement.js";
import { buildSalesAnalytics } from "../salesAnalytics.js";
import { buildSalesComparison, getSalesComparisonPeriods, prepareSalesComparisonData } from "../salesComparison.js";

export const STORE_ANALYSIS_LEVELS = Object.freeze({ BASIC: "basic", DETAILED: "detailed" });

export const BASIC_STORE_ANALYSIS_FEATURES = Object.freeze([
  "current-period-sales-total",
  "current-period-sales-count",
  "current-period-customer-count",
  "current-period-sales-average",
  "date-sales-amounts",
]);

export const DETAILED_STORE_ANALYSIS_FEATURES = Object.freeze([
  "year-over-year-analysis",
  "previous-period-analysis",
  "period-change-analysis",
  "period-trend-analysis",
  "store-new-returning-customer-analysis",
  "store-proposal-conversion-analysis",
  "store-reregistration-analysis",
  "program-analysis",
  "therapist-analysis",
  "customer-level-analysis",
  "focus-candidate-analysis",
]);

const FULL_ANALYSIS_MODES = new Set(["development", "internal_operation", "trial"]);
const PAID_MODE = "paid";
const VALID_LEVELS = new Set(Object.values(STORE_ANALYSIS_LEVELS));
const monthsInUnit = Object.freeze({ month: 1, quarter: 3, year: 12 });
const sum = rows => rows.reduce((total, row) => total + row.amount, 0);
const text = value => String(value ?? "").trim();
const dateTimeInput = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value;

export class StoreAnalysisEntitlementError extends Error {
  constructor(code, message = code, details = {}) {
    super(message);
    this.name = "StoreAnalysisEntitlementError";
    this.code = code;
    this.details = details;
  }
}

function fail(code, message = code, details = {}) {
  throw new StoreAnalysisEntitlementError(code, message, details);
}

function inPeriod(row, period) {
  return period && !period.empty && row.date >= period.startDate && row.date <= period.endDate;
}

function addDays(key, days) {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function daysInclusive(startDate, endDate) {
  const start = Date.parse(`${startDate}T00:00:00.000Z`);
  const end = Date.parse(`${endDate}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  return Math.floor((end - start) / 86_400_000) + 1;
}

function dailyBucket(period, index) {
  if (!period || period.empty) return null;
  const startDate = addDays(period.startDate, index);
  if (startDate > period.endDate || startDate > period.fullEndDate) return null;
  return { startDate, endDate: startDate };
}

function hasFeature(decision, featureId) {
  if (FULL_ANALYSIS_MODES.has(decision.mode)) return true;
  if (decision.mode === PAID_MODE || decision.mode === 'free') return storePlanFeatureAccess(decision.planId, featureId) === true;
  return false;
}

function featuresAllowed(decision, features) {
  return features.every(feature => hasFeature(decision, feature));
}

function proofScopeMatches(payload, scope, actor) {
  const expected = scope ?? {};
  const localStoreId = expected.localStoreId ?? actor?.storeId ?? null;
  if (expected.organizationId !== undefined && expected.organizationId !== null && payload.organizationId !== expected.organizationId) return false;
  if (expected.storeId !== undefined && expected.storeId !== null && payload.storeId !== expected.storeId) return false;
  if (expected.localStoreId !== undefined && expected.localStoreId !== null && payload.source.localStoreId !== expected.localStoreId) return false;
  if (expected.realmId !== undefined && expected.realmId !== null && payload.source.realmId !== expected.realmId) return false;
  if (localStoreId && payload.source.localStoreId !== localStoreId && payload.storeId !== localStoreId) return false;
  return true;
}

export function resolveStoreAnalysisEntitlement({ actor, entitlementView = null, proof = null, localOperation = false, scope = {}, level = STORE_ANALYSIS_LEVELS.BASIC } = {}) {
  if (!VALID_LEVELS.has(level)) fail("HQ_STORE_ANALYSIS_INVALID_REQUEST", "분석 범위를 확인해주세요.", { level });
  const normalizedActor = assertSalesManager(actor);
  if (normalizedActor.authenticated !== true) fail("HQ_STORE_ANALYSIS_FORBIDDEN", "현재 직원 인증으로 매출 분석 권한을 확인해주세요.");
  const view = entitlementView ? validateStoreWorkEntitlementView(entitlementView) : null;
  const effectiveLocalOperation = localOperation === true || view?.freshness === "local_operation";
  if (effectiveLocalOperation) {
    return Object.freeze({
      ok: true,
      requestedLevel: level,
      grantedLevel: STORE_ANALYSIS_LEVELS.DETAILED,
      source: "local_operation",
      mode: "local_operation",
      planId: null,
      freshness: "local_operation",
      evidenceState: "local_operation",
      features: Object.freeze({ basic: true, detailed: true }),
      actor: normalizedActor,
    });
  }
  const candidate = proof ?? view?.proof ?? null;
  if (!candidate) fail("HQ_STORE_ANALYSIS_ENTITLEMENT_REQUIRED", "현재 매장 이용권을 확인할 수 없습니다.");
  const validated = validateStoreWorkEntitlementProof(candidate), payload = validated.payload, decision = payload.decision;
  if (!proofScopeMatches(payload, scope, actor)) fail("HQ_STORE_ANALYSIS_SCOPE_MISMATCH", "현재 매장 이용권 범위가 다릅니다.");
  const master = storeMasterOverrideMatches(validated, actor);
  if ((payload.masterOverride || actor?.masterStoreContext) && !master || !master && decision.allowed !== true) fail("HQ_STORE_ANALYSIS_ENTITLEMENT_DENIED", "현재 매장 업무 권한으로 매출 분석을 사용할 수 없습니다.", { mode: decision.mode, planId: decision.planId });
  const basic = master || featuresAllowed(decision, BASIC_STORE_ANALYSIS_FEATURES);
  const detailed = master || featuresAllowed(decision, DETAILED_STORE_ANALYSIS_FEATURES);
  if (level === STORE_ANALYSIS_LEVELS.DETAILED && !detailed) fail("HQ_STORE_ANALYSIS_DETAILED_REQUIRED", "현재 매장관리자의 상세 분석 권한을 확인해주세요.", { mode: decision.mode, planId: decision.planId });
  if (!basic) fail("HQ_STORE_ANALYSIS_BASIC_REQUIRED", "현재 매장관리자의 집계 권한을 확인해주세요.", { mode: decision.mode, planId: decision.planId });
  return Object.freeze({
    ok: true,
    requestedLevel: level,
    grantedLevel: detailed ? STORE_ANALYSIS_LEVELS.DETAILED : STORE_ANALYSIS_LEVELS.BASIC,
    source: "store_work_entitlement",
    mode: decision.mode,
    planId: decision.planId,
    freshness: view?.freshness ?? null,
    evidenceState: view?.evidenceState ?? null,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
    features: Object.freeze({ basic, detailed }),
    actor: normalizedActor,
  });
}

function summarize(rows) {
  const amount = sum(rows);
  if (!Number.isSafeInteger(amount)) fail("HQ_STORE_ANALYSIS_INVALID_DATA", "집계 금액 범위를 확인해주세요.");
  const recordCount = new Set(rows.map(row => row.recordId)).size;
  return {
    amount,
    recordCount,
    customerCount: new Set(rows.map(row => row.customerId).filter(Boolean)).size,
    averageAmount: recordCount ? Math.round(amount / recordCount) : null,
  };
}

export function buildBasicStoreSalesAnalysis({ source, records = [], programs = [], staffMembers = [], stores = [], filters = {}, unit = "month", anchor, now = new Date() } = {}) {
  if (!Object.hasOwn(monthsInUnit, unit)) fail("HQ_STORE_ANALYSIS_INVALID_REQUEST", "집계 기간 단위를 확인해주세요.", { unit });
  if (filters.staffId !== undefined || filters.customerId !== undefined || filters.programId !== undefined) {
    fail("HQ_STORE_ANALYSIS_DETAILED_REQUIRED", "직원·고객·프로그램별 필터는 상세 분석에서 선택해주세요.");
  }
  const prepared = source ?? prepareSalesComparisonData({ records, programs, staffMembers, stores, now });
  const periods = getSalesComparisonPeriods({ unit, anchor, comparison: "none", now });
  const scoped = prepared.rows.filter(row => (
    inPeriod(row, periods.current)
    && (filters.storeId === undefined || row.storeId === filters.storeId)
    && (!filters.category || row.category === filters.category)
  ));
  const length = daysInclusive(periods.current.startDate, periods.current.endDate);
  const dateAmounts = Array.from({ length }, (_, index) => {
    const range = dailyBucket(periods.current, index);
    if (!range) return null;
    const rows = scoped.filter(row => row.date === range.startDate);
    return {
      key: range.startDate,
      label: range.startDate,
      range,
      amount: sum(rows),
      recordCount: new Set(rows.map(row => row.recordId)).size,
    };
  }).filter(Boolean);
  return Object.freeze({
    level: STORE_ANALYSIS_LEVELS.BASIC,
    unit,
    filters: { category: filters.category ?? null, storeId: filters.storeId ?? null },
    period: periods.current,
    summary: summarize(scoped),
    dateAmounts,
    issues: prepared.issues,
    excludedRecordCount: prepared.excludedRecordCount,
  });
}

export function buildStoreSalesAnalysisView({ actor, entitlementView = null, proof = null, localOperation = false, scope = {}, request = {}, data = {}, calculators = {} } = {}) {
  const level = request.level ?? STORE_ANALYSIS_LEVELS.BASIC;
  const authorization = resolveStoreAnalysisEntitlement({ actor, entitlementView, proof, localOperation, scope, level });
  const now = request.now ?? new Date();
  const unit = request.unit ?? "month";
  const filters = request.filters ?? {};
  const stores = data.stores ?? (scope?.localStoreId ? [{ id: scope.localStoreId, name: "현재 매장" }] : []);
  const source = (calculators.prepareSalesComparisonData ?? prepareSalesComparisonData)({
    records: data.salesLedgerEntries ?? [], programs: data.programs ?? [], staffMembers: data.staffMembers ?? [], stores, now,
  });
  const basic = (calculators.buildBasicStoreSalesAnalysis ?? buildBasicStoreSalesAnalysis)({
    source, records: data.salesLedgerEntries ?? [], programs: data.programs ?? [], staffMembers: data.staffMembers ?? [], stores,
    filters, unit, anchor: request.anchor, now,
  });
  let detailed = null;
  if (level === STORE_ANALYSIS_LEVELS.DETAILED) {
    const comparison = (calculators.buildSalesComparison ?? buildSalesComparison)({
      source, filters, unit, anchor: request.anchor, comparison: request.comparison ?? "year", group: request.group ?? "program", now,
    });
    const period = request.period ?? (unit === "month" ? "month" : "all");
    const category = filters.category ?? "전체";
    const analytics = (calculators.buildSalesAnalytics ?? buildSalesAnalytics)({
      customers: data.customers ?? [], visits: data.visits ?? [], careRecords: data.careRecords ?? [], benefitAccounts: data.benefitAccounts ?? [],
      benefitLedgerEntries: data.benefitLedgerEntries ?? [], salesProposals: data.salesProposals ?? [], salesLedgerEntries: data.salesLedgerEntries ?? [],
      staffMembers: data.staffMembers ?? [], programs: data.programs ?? [], filters: { period, category }, now,
    });
    const kpis = (calculators.buildSalesKpis ?? buildSalesKpis)({
      proposals: data.salesProposals ?? [], saleRecords: data.salesLedgerEntries ?? [], visits: data.visits ?? [],
      returnWindowDays: data.settings?.salesAnalytics?.reRegistrationWindowDays ?? 90,
      sampleThreshold: data.settings?.salesAnalytics?.minimumSampleSize ?? 10,
      category: category === "전체" ? null : category,
    });
    detailed = Object.freeze({ comparison, analytics, kpis });
  }
  return Object.freeze({
    contractVersion: 1,
    checkedAt: new Date(dateTimeInput(now)).toISOString(),
    authorization,
    basic,
    detailed,
  });
}
