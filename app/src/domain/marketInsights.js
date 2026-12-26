export const MARKET_INSIGHT_CONTRACT = Object.freeze({
  contractId: "bc.market-insight.v1",
  schemaVersion: "1.0.0",
  documentType: "market_insight_import",
  origin: "bc_market_research",
  visibility: "director_owner",
  importMode: "explicit_file_or_approved_local_folder",
});

export const MARKET_INSIGHT_ERROR_CODES = Object.freeze({
  INVALID_JSON: "INVALID_JSON",
  UNSUPPORTED_SCHEMA: "UNSUPPORTED_SCHEMA",
  SCHEMA_VALIDATION_FAILED: "SCHEMA_VALIDATION_FAILED",
  DATA_BOUNDARY_VIOLATION: "DATA_BOUNDARY_VIOLATION",
  INVALID_LOCAL_PATH: "INVALID_LOCAL_PATH",
  INVALID_EVIDENCE_URL: "INVALID_EVIDENCE_URL",
  COUNT_MISMATCH: "COUNT_MISMATCH",
  DUPLICATE_PACKAGE: "DUPLICATE_PACKAGE",
  STALE_PACKAGE: "STALE_PACKAGE",
  PACKAGE_CONFLICT: "PACKAGE_CONFLICT",
  STALE_REVISION: "STALE_REVISION",
  FORBIDDEN: "FORBIDDEN",
  NOT_FOUND: "NOT_FOUND",
  INVALID_INPUT: "INVALID_INPUT",
  IDEMPOTENCY_CONFLICT: "IDEMPOTENCY_CONFLICT",
});

export class MarketInsightError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "MarketInsightError";
    this.code = code;
    this.details = details;
  }
}

export const MARKET_INSIGHT_AUTH_BOUNDARY = Object.freeze({
  authenticated: false,
  enforcement: "unverified-role-claim",
  warning: "현재 역할 값은 prototype 선택기의 주장일 뿐 실제 직원 인증이 아닙니다.",
});

export const MARKET_INSIGHT_CODEX_REFERENCE = Object.freeze({
  displayName: "BC · 범서읍 시장조사·마케팅",
  taskId: "01a03424-1fe8-7e50-b9f9-f31003a707c8",
  commandName: "codex app",
  canLaunch: false,
  launchImplemented: false,
});

export const MARKET_INSIGHT_RUN_TYPES = Object.freeze([
  "initial_baseline",
  "weekly_delta",
  "monthly_full",
]);

export const MARKET_INSIGHT_ALERT_CATEGORIES = Object.freeze([
  "new_competitor",
  "price_promotion_change",
  "new_program",
  "review_risk",
  "search_visibility_change",
  "scheduled_check_overdue",
]);

export const MARKET_INSIGHT_IMPORTANCE = Object.freeze(["low", "medium", "high", "critical"]);
export const MARKET_INSIGHT_CHANGE_BASES = Object.freeze([
  "first_baseline",
  "previous_snapshot",
  "source_published_update",
  "schedule_state",
]);
export const MARKET_INSIGHT_FACT_TYPES = Object.freeze([
  "public_fact",
  "derived_observation",
  "hypothesis",
]);
export const MARKET_INSIGHT_CONFIDENCE = Object.freeze(["high", "medium", "low"]);
export const MARKET_INSIGHT_DECISION_STATES = Object.freeze(["unreviewed", "acknowledged", "deferred"]);
export const MARKET_INSIGHT_RINGS = Object.freeze(["beomseo", "radius_10km", "ulju_ulsan_comparison"]);
export const MARKET_INSIGHT_SOURCE_TYPES = Object.freeze([
  "public_statistics",
  "public_business_status",
  "map_listing",
  "official_site",
  "owned_blog",
  "review_blog",
  "search_result_set",
]);

export const MARKET_INSIGHT_RUNTIME_ID = "market-insight-runtime";
export const MARKET_INSIGHT_MAX_IMPORT_CHARS = 1_000_000;
export const MARKET_INSIGHT_OVERDUE_GRACE_MS = 24 * 60 * 60 * 1000;

const ROOT_FIELDS = Object.freeze([
  "contractId",
  "schemaVersion",
  "documentType",
  "origin",
  "visibility",
  "importMode",
  "packageId",
  "runType",
  "status",
  "report",
  "checkedScope",
  "alerts",
  "dataBoundary",
]);
const STATUS_FIELDS = Object.freeze([
  "lastSuccessfulCheckAt",
  "nextScheduledCheckAt",
  "isOverdue",
  "importantChangeCount",
  "reportGeneratedAt",
  "noImportantChanges",
  "summary",
]);
const REPORT_FIELDS = Object.freeze([
  "id",
  "title",
  "periodStart",
  "periodEnd",
  "markdownPath",
  "sourceIndexPath",
]);
const SCOPE_FIELDS = Object.freeze(["ring", "label", "checked", "areas"]);
const ALERT_REQUIRED_FIELDS = Object.freeze([
  "id",
  "fingerprint",
  "category",
  "title",
  "summary",
  "importance",
  "changeBasis",
  "factType",
  "confidence",
  "evidenceLinks",
  "checkedAt",
  "area",
  "recommendedAction",
  "decisionState",
  "relatedBusinessIds",
]);
const ALERT_FIELDS = Object.freeze([...ALERT_REQUIRED_FIELDS, "deferredUntil"]);
const EVIDENCE_FIELDS = Object.freeze(["label", "url", "checkedAt", "sourceType"]);
const AREA_FIELDS = Object.freeze(["ring", "label"]);
const DATA_BOUNDARY_FIELDS = Object.freeze([
  "containsCustomerData",
  "containsSalesLedgerData",
  "containsPrivateSourceData",
  "externalTransmissionAllowed",
]);

const SAFE_ID_PATTERN = /^[a-z0-9][a-z0-9._:-]+$/;
const MARKDOWN_PATH_PATTERN = /^docs\/research\/beomseo-market\/[A-Za-z0-9._-]+\.md$/;
const JSON_PATH_PATTERN = /^docs\/research\/beomseo-market\/[A-Za-z0-9._-]+\.json$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

function own(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isoNow(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(date.getTime())) {
    throw new MarketInsightError(MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT, "현재 시각이 올바르지 않습니다.");
  }
  return date.toISOString();
}

function compactIssues(issues) {
  return {
    issues: issues.slice(0, 10).map(({ path, message }) => ({ path, message })),
    totalIssues: issues.length,
    hiddenIssueCount: Math.max(0, issues.length - 10),
  };
}

function validationError(code, message, issues) {
  return new MarketInsightError(code, message, compactIssues(issues));
}

function pushIssue(list, path, message) {
  list.push({ path, message });
}

function validateObjectShape(value, path, required, allowed, issues) {
  if (!isPlainObject(value)) {
    pushIssue(issues, path, "객체여야 합니다.");
    return false;
  }
  required.forEach((field) => {
    if (!own(value, field)) pushIssue(issues, `${path}.${field}`, "필수 필드입니다.");
  });
  Object.keys(value).forEach((field) => {
    if (!allowed.includes(field)) pushIssue(issues, `${path}.${field}`, "허용되지 않은 필드입니다.");
  });
  return true;
}

function validateString(value, path, issues, {
  min = 0,
  max = Infinity,
  pattern = null,
} = {}) {
  if (typeof value !== "string") {
    pushIssue(issues, path, "문자열이어야 합니다.");
    return false;
  }
  if (value.length < min || value.length > max) {
    pushIssue(issues, path, `${min}~${Number.isFinite(max) ? max : "허용"}자 범위여야 합니다.`);
    return false;
  }
  if (pattern && !pattern.test(value)) {
    pushIssue(issues, path, "허용된 형식과 일치하지 않습니다.");
    return false;
  }
  return true;
}

function validateEnum(value, path, allowed, issues) {
  if (!allowed.includes(value)) {
    pushIssue(issues, path, "지원하지 않는 값입니다.");
    return false;
  }
  return true;
}

function validateBoolean(value, path, issues) {
  if (typeof value !== "boolean") {
    pushIssue(issues, path, "참/거짓 값이어야 합니다.");
    return false;
  }
  return true;
}

function validateInteger(value, path, issues, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isInteger(value) || value < min || value > max) {
    pushIssue(issues, path, `${min}~${max} 범위의 정수여야 합니다.`);
    return false;
  }
  return true;
}

function isValidDate(value) {
  if (typeof value !== "string") return false;
  const match = value.match(DATE_PATTERN);
  if (!match) return false;
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isValidDateTime(value) {
  if (typeof value !== "string" || value.length > 64) return false;
  const match = value.match(DATE_TIME_PATTERN);
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , zone] = match;
  if (!isValidDate(`${yearText}-${monthText}-${dayText}`)) return false;
  if (Number(hourText) > 23 || Number(minuteText) > 59 || Number(secondText) > 59) return false;
  if (zone !== "Z") {
    const [offsetHour, offsetMinute] = zone.slice(1).split(":").map(Number);
    if (offsetHour > 14 || offsetMinute > 59 || (offsetHour === 14 && offsetMinute !== 0)) return false;
  }
  return Number.isFinite(Date.parse(value));
}

function validateDate(value, path, issues) {
  if (!isValidDate(value)) pushIssue(issues, path, "YYYY-MM-DD 형식의 유효한 날짜여야 합니다.");
}

function validateDateTime(value, path, issues) {
  if (!isValidDateTime(value)) pushIssue(issues, path, "시간대가 포함된 유효한 ISO 날짜·시각이어야 합니다.");
}

function validateUniqueStrings(value, path, issues, {
  minItems = 0,
  maxItems,
  minLength = 1,
  maxLength,
  pattern = null,
} = {}) {
  if (!Array.isArray(value)) {
    pushIssue(issues, path, "배열이어야 합니다.");
    return;
  }
  if (value.length < minItems || value.length > maxItems) {
    pushIssue(issues, path, `${minItems}~${maxItems}개 항목이어야 합니다.`);
  }
  const seen = new Set();
  value.forEach((item, index) => {
    validateString(item, `${path}[${index}]`, issues, { min: minLength, max: maxLength, pattern });
    if (typeof item === "string") {
      if (seen.has(item)) pushIssue(issues, `${path}[${index}]`, "중복 항목을 사용할 수 없습니다.");
      seen.add(item);
    }
  });
}

function isPrivateIpv4(hostname) {
  const parts = hostname.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false;
  const [a, b] = parts.map(Number);
  return a === 0
    || a === 10
    || a === 127
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168);
}

export function isAllowedMarketEvidenceUrl(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 4096) return false;
  if (!/^https?:\/\//.test(value)) return false;
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    if (!["http:", "https:"].includes(url.protocol)) return false;
    if (!hostname || url.username || url.password) return false;
    if (
      hostname === "localhost"
      || hostname.endsWith(".localhost")
      || hostname.endsWith(".local")
      || hostname.endsWith(".internal")
      || hostname.endsWith(".lan")
      || isPrivateIpv4(hostname)
    ) return false;
    const ipv6 = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
    if (["::", "::1", "0:0:0:0:0:0:0:1"].includes(ipv6)) return false;
    if (/^(?:fc|fd|fe8|fe9|fea|feb)/i.test(ipv6)) return false;
    if (/^::ffff:/i.test(ipv6)) return false;
    return true;
  } catch {
    return false;
  }
}

export function isAllowedMarketLocalPath(value, kind) {
  if (typeof value !== "string") return false;
  return kind === "markdown" ? MARKDOWN_PATH_PATTERN.test(value) : JSON_PATH_PATTERN.test(value);
}

function validateStatus(value, schemaIssues) {
  if (!validateObjectShape(value, "$.status", STATUS_FIELDS, STATUS_FIELDS, schemaIssues)) return;
  validateDateTime(value.lastSuccessfulCheckAt, "$.status.lastSuccessfulCheckAt", schemaIssues);
  validateDateTime(value.nextScheduledCheckAt, "$.status.nextScheduledCheckAt", schemaIssues);
  validateBoolean(value.isOverdue, "$.status.isOverdue", schemaIssues);
  validateInteger(value.importantChangeCount, "$.status.importantChangeCount", schemaIssues, { min: 0, max: 100 });
  validateDateTime(value.reportGeneratedAt, "$.status.reportGeneratedAt", schemaIssues);
  validateBoolean(value.noImportantChanges, "$.status.noImportantChanges", schemaIssues);
  validateString(value.summary, "$.status.summary", schemaIssues, { min: 1, max: 300 });
}

function validateReport(value, schemaIssues, pathIssues) {
  if (!validateObjectShape(value, "$.report", REPORT_FIELDS, REPORT_FIELDS, schemaIssues)) return;
  validateString(value.id, "$.report.id", schemaIssues, { min: 8, max: 120, pattern: SAFE_ID_PATTERN });
  validateString(value.title, "$.report.title", schemaIssues, { min: 1, max: 200 });
  validateDate(value.periodStart, "$.report.periodStart", schemaIssues);
  validateDate(value.periodEnd, "$.report.periodEnd", schemaIssues);
  if (isValidDate(value.periodStart) && isValidDate(value.periodEnd) && value.periodStart > value.periodEnd) {
    pushIssue(schemaIssues, "$.report.periodEnd", "보고 종료일은 시작일보다 빠를 수 없습니다.");
  }
  if (!isAllowedMarketLocalPath(value.markdownPath, "markdown")) {
    pushIssue(pathIssues, "$.report.markdownPath", "허용된 시장조사 폴더의 Markdown 상대경로여야 합니다.");
  }
  if (!isAllowedMarketLocalPath(value.sourceIndexPath, "json")) {
    pushIssue(pathIssues, "$.report.sourceIndexPath", "허용된 시장조사 폴더의 JSON 상대경로여야 합니다.");
  }
}

function validateScopes(value, schemaIssues) {
  if (!Array.isArray(value)) {
    pushIssue(schemaIssues, "$.checkedScope", "배열이어야 합니다.");
    return;
  }
  if (value.length < 1 || value.length > 3) pushIssue(schemaIssues, "$.checkedScope", "1~3개 권역이어야 합니다.");
  value.forEach((scope, index) => {
    const path = `$.checkedScope[${index}]`;
    if (!validateObjectShape(scope, path, SCOPE_FIELDS, SCOPE_FIELDS, schemaIssues)) return;
    validateEnum(scope.ring, `${path}.ring`, MARKET_INSIGHT_RINGS, schemaIssues);
    validateString(scope.label, `${path}.label`, schemaIssues, { min: 1, max: 80 });
    validateBoolean(scope.checked, `${path}.checked`, schemaIssues);
    validateUniqueStrings(scope.areas, `${path}.areas`, schemaIssues, {
      minItems: 1,
      maxItems: 30,
      minLength: 1,
      maxLength: 80,
    });
  });
}

function validateEvidence(value, path, schemaIssues, urlIssues) {
  if (!validateObjectShape(value, path, EVIDENCE_FIELDS, EVIDENCE_FIELDS, schemaIssues)) return;
  validateString(value.label, `${path}.label`, schemaIssues, { min: 1, max: 160 });
  if (!isAllowedMarketEvidenceUrl(value.url)) {
    pushIssue(urlIssues, `${path}.url`, "공개 HTTP(S) URL만 사용할 수 있습니다.");
  }
  validateDateTime(value.checkedAt, `${path}.checkedAt`, schemaIssues);
  validateEnum(value.sourceType, `${path}.sourceType`, MARKET_INSIGHT_SOURCE_TYPES, schemaIssues);
}

function validateAlert(value, index, schemaIssues, urlIssues) {
  const path = `$.alerts[${index}]`;
  if (!validateObjectShape(value, path, ALERT_REQUIRED_FIELDS, ALERT_FIELDS, schemaIssues)) return;
  validateString(value.id, `${path}.id`, schemaIssues, { min: 8, max: 120, pattern: SAFE_ID_PATTERN });
  validateString(value.fingerprint, `${path}.fingerprint`, schemaIssues, { min: 8, max: 160, pattern: SAFE_ID_PATTERN });
  validateEnum(value.category, `${path}.category`, MARKET_INSIGHT_ALERT_CATEGORIES, schemaIssues);
  validateString(value.title, `${path}.title`, schemaIssues, { min: 1, max: 120 });
  validateString(value.summary, `${path}.summary`, schemaIssues, { min: 1, max: 300 });
  validateEnum(value.importance, `${path}.importance`, MARKET_INSIGHT_IMPORTANCE, schemaIssues);
  validateEnum(value.changeBasis, `${path}.changeBasis`, MARKET_INSIGHT_CHANGE_BASES, schemaIssues);
  validateEnum(value.factType, `${path}.factType`, MARKET_INSIGHT_FACT_TYPES, schemaIssues);
  validateEnum(value.confidence, `${path}.confidence`, MARKET_INSIGHT_CONFIDENCE, schemaIssues);
  if (!Array.isArray(value.evidenceLinks)) {
    pushIssue(schemaIssues, `${path}.evidenceLinks`, "배열이어야 합니다.");
  } else {
    if (value.evidenceLinks.length < 1 || value.evidenceLinks.length > 10) {
      pushIssue(schemaIssues, `${path}.evidenceLinks`, "1~10개 근거 링크가 필요합니다.");
    }
    value.evidenceLinks.forEach((evidence, evidenceIndex) => (
      validateEvidence(evidence, `${path}.evidenceLinks[${evidenceIndex}]`, schemaIssues, urlIssues)
    ));
  }
  validateDateTime(value.checkedAt, `${path}.checkedAt`, schemaIssues);
  if (validateObjectShape(value.area, `${path}.area`, AREA_FIELDS, AREA_FIELDS, schemaIssues)) {
    validateEnum(value.area.ring, `${path}.area.ring`, MARKET_INSIGHT_RINGS, schemaIssues);
    validateString(value.area.label, `${path}.area.label`, schemaIssues, { min: 1, max: 80 });
  }
  validateString(value.recommendedAction, `${path}.recommendedAction`, schemaIssues, { min: 1, max: 500 });
  validateEnum(value.decisionState, `${path}.decisionState`, MARKET_INSIGHT_DECISION_STATES, schemaIssues);
  if (own(value, "deferredUntil") && value.deferredUntil !== null) {
    validateDateTime(value.deferredUntil, `${path}.deferredUntil`, schemaIssues);
  }
  if (value.decisionState === "deferred" && (!own(value, "deferredUntil") || value.deferredUntil === null)) {
    pushIssue(schemaIssues, `${path}.deferredUntil`, "보류 알림에는 보류 종료 시각이 필요합니다.");
  }
  validateUniqueStrings(value.relatedBusinessIds, `${path}.relatedBusinessIds`, schemaIssues, {
    minItems: 0,
    maxItems: 30,
    minLength: 3,
    maxLength: 120,
    pattern: SAFE_ID_PATTERN,
  });
}

function validateAlerts(value, schemaIssues, urlIssues) {
  if (!Array.isArray(value)) {
    pushIssue(schemaIssues, "$.alerts", "배열이어야 합니다.");
    return;
  }
  if (value.length > 100) pushIssue(schemaIssues, "$.alerts", "알림은 최대 100개까지 허용됩니다.");
  const ids = new Set();
  const fingerprints = new Set();
  value.forEach((alert, index) => {
    validateAlert(alert, index, schemaIssues, urlIssues);
    if (isPlainObject(alert) && typeof alert.id === "string") {
      if (ids.has(alert.id)) pushIssue(schemaIssues, `$.alerts[${index}].id`, "패키지 안에서 알림 ID가 중복됩니다.");
      ids.add(alert.id);
    }
    if (isPlainObject(alert) && typeof alert.fingerprint === "string") {
      if (fingerprints.has(alert.fingerprint)) {
        pushIssue(schemaIssues, `$.alerts[${index}].fingerprint`, "패키지 안에서 알림 fingerprint가 중복됩니다.");
      }
      fingerprints.add(alert.fingerprint);
    }
  });
}

function validateBoundary(value, schemaIssues, boundaryIssues) {
  if (!validateObjectShape(value, "$.dataBoundary", DATA_BOUNDARY_FIELDS, DATA_BOUNDARY_FIELDS, schemaIssues)) return;
  DATA_BOUNDARY_FIELDS.forEach((field) => {
    if (typeof value[field] !== "boolean") {
      pushIssue(schemaIssues, `$.dataBoundary.${field}`, "참/거짓 값이어야 합니다.");
    } else if (value[field] !== false) {
      pushIssue(boundaryIssues, `$.dataBoundary.${field}`, "공개 시장조사 데이터 경계를 위반합니다.");
    }
  });
}

function normalizeEvidence(evidence) {
  return {
    label: evidence.label,
    url: evidence.url,
    checkedAt: evidence.checkedAt,
    sourceType: evidence.sourceType,
  };
}

function normalizeAlert(alert) {
  return {
    id: alert.id,
    fingerprint: alert.fingerprint,
    category: alert.category,
    title: alert.title,
    summary: alert.summary,
    importance: alert.importance,
    changeBasis: alert.changeBasis,
    factType: alert.factType,
    confidence: alert.confidence,
    evidenceLinks: alert.evidenceLinks.map(normalizeEvidence),
    checkedAt: alert.checkedAt,
    area: { ring: alert.area.ring, label: alert.area.label },
    recommendedAction: alert.recommendedAction,
    decisionState: alert.decisionState,
    deferredUntil: alert.deferredUntil ?? null,
    relatedBusinessIds: [...alert.relatedBusinessIds],
  };
}

function normalizeAlertPublicContent(alert) {
  const {
    id: _sourceAlertId,
    decisionState: _decisionState,
    deferredUntil: _deferredUntil,
    ...publicContent
  } = normalizeAlert(alert);
  return publicContent;
}

function normalizePackage(value) {
  return {
    contractId: value.contractId,
    schemaVersion: value.schemaVersion,
    documentType: value.documentType,
    origin: value.origin,
    visibility: value.visibility,
    importMode: value.importMode,
    packageId: value.packageId,
    runType: value.runType,
    status: {
      lastSuccessfulCheckAt: value.status.lastSuccessfulCheckAt,
      nextScheduledCheckAt: value.status.nextScheduledCheckAt,
      isOverdue: value.status.isOverdue,
      importantChangeCount: value.status.importantChangeCount,
      reportGeneratedAt: value.status.reportGeneratedAt,
      noImportantChanges: value.status.noImportantChanges,
      summary: value.status.summary,
    },
    report: {
      id: value.report.id,
      title: value.report.title,
      periodStart: value.report.periodStart,
      periodEnd: value.report.periodEnd,
      markdownPath: value.report.markdownPath,
      sourceIndexPath: value.report.sourceIndexPath,
    },
    checkedScope: value.checkedScope.map((scope) => ({
      ring: scope.ring,
      label: scope.label,
      checked: scope.checked,
      areas: [...scope.areas],
    })),
    alerts: value.alerts.map(normalizeAlert),
    dataBoundary: {
      containsCustomerData: false,
      containsSalesLedgerData: false,
      containsPrivateSourceData: false,
      externalTransmissionAllowed: false,
    },
  };
}

export function calculateMarketInsightSchedule(status, now = new Date()) {
  const evaluatedAt = isoNow(now);
  if (!status || !isValidDateTime(status.nextScheduledCheckAt) || !isValidDateTime(status.lastSuccessfulCheckAt)) {
    return {
      state: "unknown",
      isOverdue: false,
      evaluatedAt,
      overdueAt: null,
      overdueByMinutes: 0,
    };
  }
  const nowMs = Date.parse(evaluatedAt);
  const nextMs = Date.parse(status.nextScheduledCheckAt);
  const successMs = Date.parse(status.lastSuccessfulCheckAt);
  const overdueAtMs = nextMs + MARKET_INSIGHT_OVERDUE_GRACE_MS;
  const hasSuccessAfterSchedule = successMs >= nextMs;
  const isOverdue = !hasSuccessAfterSchedule && nowMs >= overdueAtMs;
  const isWaiting = !hasSuccessAfterSchedule && nowMs >= nextMs && nowMs < overdueAtMs;
  return {
    state: isOverdue ? "overdue" : isWaiting ? "waiting" : "normal",
    isOverdue,
    evaluatedAt,
    overdueAt: new Date(overdueAtMs).toISOString(),
    overdueByMinutes: isOverdue ? Math.floor((nowMs - overdueAtMs) / 60000) : 0,
  };
}

export function validateMarketInsightJson(rawText, { now = new Date() } = {}) {
  if (typeof rawText !== "string") {
    throw new MarketInsightError(
      MARKET_INSIGHT_ERROR_CODES.INVALID_JSON,
      "JSON 형식이 올바르지 않습니다.",
      { issues: [{ path: "$", message: "문자열 파일 내용이 필요합니다." }], totalIssues: 1, hiddenIssueCount: 0 },
    );
  }
  if (rawText.length === 0 || rawText.length > MARKET_INSIGHT_MAX_IMPORT_CHARS) {
    throw new MarketInsightError(
      MARKET_INSIGHT_ERROR_CODES.INVALID_JSON,
      "JSON 파일 크기가 허용 범위를 벗어났습니다.",
      { issues: [{ path: "$", message: `1~${MARKET_INSIGHT_MAX_IMPORT_CHARS}자 파일만 허용됩니다.` }], totalIssues: 1, hiddenIssueCount: 0 },
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    const position = String(error?.message ?? "").match(/position\s+(\d+)/i)?.[1];
    throw new MarketInsightError(
      MARKET_INSIGHT_ERROR_CODES.INVALID_JSON,
      "JSON 형식이 올바르지 않습니다.",
      {
        issues: [{ path: "$", message: position ? `JSON 구문 위치 ${position} 부근을 확인하세요.` : "JSON 구문을 확인하세요." }],
        totalIssues: 1,
        hiddenIssueCount: 0,
      },
    );
  }
  if (!isPlainObject(parsed)) {
    throw validationError(
      MARKET_INSIGHT_ERROR_CODES.SCHEMA_VALIDATION_FAILED,
      "시장 인사이트 루트는 객체여야 합니다.",
      [{ path: "$", message: "객체여야 합니다." }],
    );
  }

  const unsupported = [];
  Object.entries(MARKET_INSIGHT_CONTRACT).forEach(([field, expected]) => {
    if (own(parsed, field) && parsed[field] !== expected) {
      pushIssue(unsupported, `$.${field}`, `지원 값 ${expected}와 일치해야 합니다.`);
    }
  });
  if (unsupported.length > 0) {
    throw validationError(
      MARKET_INSIGHT_ERROR_CODES.UNSUPPORTED_SCHEMA,
      "지원하지 않는 시장 인사이트 계약 또는 버전입니다.",
      unsupported,
    );
  }

  const schemaIssues = [];
  const boundaryIssues = [];
  const pathIssues = [];
  const urlIssues = [];
  const countIssues = [];
  if (validateObjectShape(parsed, "$", ROOT_FIELDS, ROOT_FIELDS, schemaIssues)) {
    Object.entries(MARKET_INSIGHT_CONTRACT).forEach(([field, expected]) => {
      if (parsed[field] !== expected && !own(parsed, field)) {
        pushIssue(schemaIssues, `$.${field}`, `필수 계약 값 ${expected}이(가) 필요합니다.`);
      }
    });
    validateString(parsed.packageId, "$.packageId", schemaIssues, { min: 8, max: 120, pattern: SAFE_ID_PATTERN });
    validateEnum(parsed.runType, "$.runType", MARKET_INSIGHT_RUN_TYPES, schemaIssues);
    validateStatus(parsed.status, schemaIssues);
    validateReport(parsed.report, schemaIssues, pathIssues);
    validateScopes(parsed.checkedScope, schemaIssues);
    validateAlerts(parsed.alerts, schemaIssues, urlIssues);
    validateBoundary(parsed.dataBoundary, schemaIssues, boundaryIssues);
  }

  if (schemaIssues.length > 0) {
    throw validationError(
      MARKET_INSIGHT_ERROR_CODES.SCHEMA_VALIDATION_FAILED,
      "시장 인사이트 필수값 또는 형식이 올바르지 않습니다.",
      schemaIssues,
    );
  }
  if (boundaryIssues.length > 0) {
    throw validationError(
      MARKET_INSIGHT_ERROR_CODES.DATA_BOUNDARY_VIOLATION,
      "고객·매출·비공개 자료가 없는 공개조사 파일만 가져올 수 있습니다.",
      boundaryIssues,
    );
  }
  if (pathIssues.length > 0) {
    throw validationError(
      MARKET_INSIGHT_ERROR_CODES.INVALID_LOCAL_PATH,
      "허용되지 않은 시장조사 로컬 상대경로입니다.",
      pathIssues,
    );
  }
  if (urlIssues.length > 0) {
    throw validationError(
      MARKET_INSIGHT_ERROR_CODES.INVALID_EVIDENCE_URL,
      "근거 링크는 공개 HTTP(S) URL이어야 합니다.",
      urlIssues,
    );
  }

  const importantCount = parsed.alerts.filter((alert) => ["high", "critical"].includes(alert.importance)).length;
  if (parsed.status.importantChangeCount !== importantCount) {
    pushIssue(
      countIssues,
      "$.status.importantChangeCount",
      `선언 건수와 high·critical 계산 건수(${importantCount})가 일치하지 않습니다.`,
    );
  }
  if (parsed.status.noImportantChanges === true && parsed.status.importantChangeCount !== 0) {
    pushIssue(countIssues, "$.status.importantChangeCount", "중요 변화 없음일 때 중요 변화 수는 0이어야 합니다.");
  }
  if (parsed.status.noImportantChanges === true && parsed.alerts.length !== 0) {
    pushIssue(countIssues, "$.alerts", "중요 변화 없음일 때 알림 배열은 비어 있어야 합니다.");
  }
  if (countIssues.length > 0) {
    throw validationError(
      MARKET_INSIGHT_ERROR_CODES.COUNT_MISMATCH,
      "시장 인사이트 내부 건수가 일치하지 않습니다.",
      countIssues,
    );
  }

  const normalizedPackage = normalizePackage(parsed);
  const schedule = calculateMarketInsightSchedule(normalizedPackage.status, now);
  const warnings = [];
  if (normalizedPackage.status.isOverdue !== schedule.isOverdue) {
    warnings.push({
      code: "OVERDUE_STATUS_MISMATCH",
      path: "$.status.isOverdue",
      message: "보고서 상태와 앱의 24시간 지연 계산이 다릅니다.",
      importedValue: normalizedPackage.status.isOverdue,
      calculatedValue: schedule.isOverdue,
    });
  }
  return {
    package: normalizedPackage,
    calculatedImportantChangeCount: importantCount,
    schedule,
    warnings,
  };
}

export function classifyMarketInsightPackage(candidate, activePackage = null) {
  if (!activePackage) return { disposition: "activate", reasons: ["NO_ACTIVE_PACKAGE"] };
  const candidateGenerated = Date.parse(candidate.status.reportGeneratedAt);
  const activeGenerated = Date.parse(activePackage.status.reportGeneratedAt);
  const candidatePeriodEnd = candidate.report.periodEnd;
  const activePeriodEnd = activePackage.report.periodEnd;
  if (candidateGenerated === activeGenerated) {
    return {
      disposition: "conflict",
      reasons: [
        "SAME_REPORT_GENERATED_AT_DIFFERENT_PACKAGE",
        ...(candidatePeriodEnd < activePeriodEnd ? ["OLDER_PERIOD_END"] : []),
        ...(candidatePeriodEnd > activePeriodEnd ? ["NEWER_PERIOD_END"] : []),
      ],
    };
  }
  if (candidateGenerated < activeGenerated || candidatePeriodEnd < activePeriodEnd) {
    return {
      disposition: "stale",
      reasons: [
        ...(candidateGenerated < activeGenerated ? ["OLDER_REPORT_GENERATED_AT"] : []),
        ...(candidatePeriodEnd < activePeriodEnd ? ["OLDER_PERIOD_END"] : []),
      ],
    };
  }
  return { disposition: "activate", reasons: ["NEWER_PACKAGE"] };
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

export function fingerprintMarketInsightContent(value) {
  const source = JSON.stringify(stableValue(value));
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= BigInt(source.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * prime);
  }
  return `fnv1a64:${hash.toString(16).padStart(16, "0")}`;
}

export function normalizeMarketInsightActor(actor) {
  const id = String(actor?.id ?? "").trim();
  const role = String(actor?.role ?? "").trim();
  if (!id || id.length > 120 || !["director", "hq"].includes(role)) {
    throw new MarketInsightError(
      MARKET_INSIGHT_ERROR_CODES.FORBIDDEN,
      "시장 인사이트는 원장·실장 또는 본사 관리자 권한이 필요합니다.",
      { allowedRoles: ["director", "hq"] },
    );
  }
  return {
    id,
    role,
    authenticated: false,
    authorizationSource: MARKET_INSIGHT_AUTH_BOUNDARY.enforcement,
  };
}

export function normalizeMarketIntentId(value) {
  const intentId = String(value ?? "").trim();
  if (!intentId || intentId.length > 160 || /[\u0000-\u001f\u007f]/.test(intentId)) {
    throw new MarketInsightError(
      MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT,
      "안전한 저장 의도 ID가 필요합니다.",
      { field: "intentId" },
    );
  }
  return intentId;
}

export function sanitizeMarketImportFileName(value) {
  const baseName = String(value ?? "").split(/[\\/]/).pop().trim().slice(0, 120);
  if (!baseName || /[\u0000-\u001f\u007f]/.test(baseName)) return "선택한 시장조사 파일";
  return baseName;
}

export function makeMarketInsightPackageRecord(packageData, {
  actor,
  fileName,
  disposition,
  warnings = [],
  now = new Date(),
  deviceId = null,
} = {}) {
  const normalizedActor = normalizeMarketInsightActor(actor);
  const iso = isoNow(now);
  return {
    id: packageData.packageId,
    packageId: packageData.packageId,
    contractId: packageData.contractId,
    schemaVersion: packageData.schemaVersion,
    documentType: packageData.documentType,
    origin: packageData.origin,
    visibility: packageData.visibility,
    importMode: packageData.importMode,
    runType: packageData.runType,
    status: { ...packageData.status },
    report: { ...packageData.report },
    checkedScope: packageData.checkedScope.map((scope) => ({ ...scope, areas: [...scope.areas] })),
    alertFingerprints: packageData.alerts.map((alert) => alert.fingerprint),
    alertIds: packageData.alerts.map((alert) => alert.id),
    dataBoundary: { ...packageData.dataBoundary },
    disposition,
    validationWarnings: warnings.map((warning) => ({ ...warning })),
    importedFileName: sanitizeMarketImportFileName(fileName),
    importedAt: iso,
    importedBy: normalizedActor.id,
    importedByRole: normalizedActor.role,
    actorAuthenticated: false,
    authorizationSource: normalizedActor.authorizationSource,
    contentDigest: fingerprintMarketInsightContent(packageData),
    createdAt: iso,
    updatedAt: iso,
    revision: 1,
    deletedAt: null,
    deviceId,
  };
}

export function makeMarketInsightAlertRecord(alert, packageId, {
  existing = null,
  now = new Date(),
  deviceId = null,
} = {}) {
  const iso = isoNow(now);
  const publicContent = normalizeAlertPublicContent(alert);
  return {
    id: `market-alert:${alert.fingerprint}`,
    ...publicContent,
    sourceAlertId: alert.id,
    firstPackageId: existing?.firstPackageId ?? packageId,
    latestPackageId: packageId,
    contentDigest: fingerprintMarketInsightContent(publicContent),
    createdAt: existing?.createdAt ?? iso,
    updatedAt: iso,
    revision: (Number(existing?.revision) || 0) + 1,
    deletedAt: null,
    deviceId,
  };
}

export function makeMarketInsightAlertVersion(alert, packageId, {
  contentChanged,
  now = new Date(),
  deviceId = null,
} = {}) {
  const iso = isoNow(now);
  const publicContent = normalizeAlertPublicContent(alert);
  return {
    id: `market-alert-version:${packageId}:${alert.fingerprint}`,
    packageId,
    fingerprint: alert.fingerprint,
    sourceAlertId: alert.id,
    content: publicContent,
    contentDigest: fingerprintMarketInsightContent(publicContent),
    contentChanged: contentChanged === true,
    immutable: true,
    occurredAt: iso,
    createdAt: iso,
    updatedAt: iso,
    revision: 1,
    deletedAt: null,
    deviceId,
  };
}

export function makeMarketInsightAlertState(alert, {
  actor,
  existing = null,
  intentId,
  decisionState = alert?.decisionState,
  deferredUntil = alert?.deferredUntil ?? null,
  now = new Date(),
  deviceId = null,
  source = "import_initial",
} = {}) {
  const normalizedActor = normalizeMarketInsightActor(actor);
  const normalizedIntentId = normalizeMarketIntentId(intentId);
  const iso = isoNow(now);
  if (!MARKET_INSIGHT_DECISION_STATES.includes(decisionState)) {
    throw new MarketInsightError(MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT, "지원하지 않는 알림 판단 상태입니다.");
  }
  if (decisionState === "deferred") {
    const requireFuture = source !== "import_initial";
    if (!isValidDateTime(deferredUntil) || (requireFuture && Date.parse(deferredUntil) <= Date.parse(iso))) {
      throw new MarketInsightError(
        MARKET_INSIGHT_ERROR_CODES.INVALID_INPUT,
        requireFuture
          ? "보류 종료 시각은 현재보다 미래여야 합니다."
          : "보류 종료 시각이 올바르지 않습니다.",
        { field: "deferredUntil" },
      );
    }
  } else {
    deferredUntil = null;
  }
  return {
    id: `market-alert-state:${alert.fingerprint}`,
    fingerprint: alert.fingerprint,
    decisionState,
    deferredUntil,
    source,
    lastIntentId: normalizedIntentId,
    lastActorId: normalizedActor.id,
    lastActorRole: normalizedActor.role,
    actorAuthenticated: false,
    authorizationSource: normalizedActor.authorizationSource,
    createdAt: existing?.createdAt ?? iso,
    updatedAt: iso,
    revision: (Number(existing?.revision) || 0) + 1,
    deletedAt: null,
    deviceId,
  };
}

export function makeMarketInsightReportLink(packageData, {
  existing = null,
  now = new Date(),
  deviceId = null,
} = {}) {
  const iso = isoNow(now);
  const sameExpectedFile = existing?.expectedMarkdownPath === packageData.report.markdownPath;
  return {
    id: `market-report-link:${packageData.packageId}`,
    reportId: packageData.report.id,
    latestPackageId: packageData.packageId,
    expectedMarkdownPath: packageData.report.markdownPath,
    expectedSourceIndexPath: packageData.report.sourceIndexPath,
    connectionStatus: sameExpectedFile ? existing.connectionStatus : "unlinked",
    connectionKind: sameExpectedFile ? existing.connectionKind : null,
    linkedFileName: sameExpectedFile ? existing.linkedFileName : null,
    linkedAt: sameExpectedFile ? existing.linkedAt : null,
    lastLinkErrorCode: sameExpectedFile ? existing.lastLinkErrorCode : null,
    createdAt: existing?.createdAt ?? iso,
    updatedAt: iso,
    revision: (Number(existing?.revision) || 0) + 1,
    deletedAt: null,
    deviceId,
  };
}

export function makeMarketInsightAudit({
  intentId,
  action,
  result,
  actor = null,
  packageId = null,
  fingerprint = null,
  reportId = null,
  fileName = null,
  errorCode = null,
  issuePaths = [],
  warnings = [],
  summary = {},
  requestDigest = null,
  previousDecisionState = null,
  nextDecisionState = null,
  previousDeferredUntil = null,
  nextDeferredUntil = null,
  previousRevision = null,
  nextRevision = null,
  classificationReasons = [],
} = {}, { now = new Date(), deviceId = null } = {}) {
  const normalizedIntentId = normalizeMarketIntentId(intentId);
  const normalizedActor = actor ? normalizeMarketInsightActor(actor) : null;
  const iso = isoNow(now);
  return {
    id: `market-audit:${normalizedIntentId}`,
    intentId: normalizedIntentId,
    action: String(action ?? "").slice(0, 80),
    result: String(result ?? "").slice(0, 40),
    packageId: packageId ? String(packageId).slice(0, 120) : null,
    fingerprint: fingerprint ? String(fingerprint).slice(0, 160) : null,
    reportId: reportId ? String(reportId).slice(0, 120) : null,
    fileName: fileName ? sanitizeMarketImportFileName(fileName) : null,
    errorCode: errorCode ? String(errorCode).slice(0, 80) : null,
    requestDigest: requestDigest ? String(requestDigest).slice(0, 96) : null,
    issuePaths: [...new Set(issuePaths.map((path) => String(path).slice(0, 200)))].slice(0, 10),
    warnings: warnings.slice(0, 10).map((warning) => ({
      code: String(warning.code ?? "").slice(0, 80),
      path: String(warning.path ?? "").slice(0, 200),
    })),
    summary: {
      newAlertCount: Number(summary.newAlertCount) || 0,
      updatedAlertCount: Number(summary.updatedAlertCount) || 0,
      duplicateAlertCount: Number(summary.duplicateAlertCount) || 0,
      preservedDecisionCount: Number(summary.preservedDecisionCount) || 0,
    },
    previousDecisionState: MARKET_INSIGHT_DECISION_STATES.includes(previousDecisionState)
      ? previousDecisionState
      : null,
    nextDecisionState: MARKET_INSIGHT_DECISION_STATES.includes(nextDecisionState)
      ? nextDecisionState
      : null,
    previousDeferredUntil: isValidDateTime(previousDeferredUntil) ? previousDeferredUntil : null,
    nextDeferredUntil: isValidDateTime(nextDeferredUntil) ? nextDeferredUntil : null,
    previousRevision: Number.isInteger(Number(previousRevision)) ? Number(previousRevision) : null,
    nextRevision: Number.isInteger(Number(nextRevision)) ? Number(nextRevision) : null,
    classificationReasons: [...new Set(classificationReasons.map((reason) => String(reason).slice(0, 80)))].slice(0, 10),
    actorId: normalizedActor?.id ?? null,
    actorRole: normalizedActor?.role ?? null,
    actorAuthenticated: false,
    authorizationSource: MARKET_INSIGHT_AUTH_BOUNDARY.enforcement,
    immutable: true,
    occurredAt: iso,
    createdAt: iso,
    updatedAt: iso,
    revision: 1,
    deletedAt: null,
    deviceId,
  };
}

export function makeMarketInsightRuntime(current = null, patch = {}, {
  now = new Date(),
  deviceId = null,
} = {}) {
  const iso = isoNow(now);
  return {
    id: MARKET_INSIGHT_RUNTIME_ID,
    activePackageId: null,
    activeReportId: null,
    activeReportLinkId: null,
    lastSuccessfulCheckAt: null,
    nextScheduledCheckAt: null,
    reportGeneratedAt: null,
    lastSuccessfulImportAt: null,
    lastImportAttemptAt: null,
    lastImportOutcome: null,
    lastImportFailure: null,
    importantChangeCount: 0,
    noImportantChanges: null,
    importedIsOverdue: null,
    localIsOverdue: false,
    scheduleState: "unknown",
    overdueAt: null,
    overdueByMinutes: 0,
    lastScheduleEvaluatedAt: null,
    validationWarnings: [],
    ...current,
    ...patch,
    createdAt: current?.createdAt ?? iso,
    updatedAt: iso,
    revision: (Number(current?.revision) || 0) + 1,
    deletedAt: null,
    deviceId,
  };
}

export function getMarketInsightCodexReference(actor) {
  normalizeMarketInsightActor(actor);
  return {
    ...MARKET_INSIGHT_CODEX_REFERENCE,
    authorizationBoundary: MARKET_INSIGHT_AUTH_BOUNDARY,
  };
}
