const MARKET_TIME_ZONE = "Asia/Seoul";
const MAX_LOCAL_FILE_BYTES = 2_000_000;

export const MARKET_INSIGHT_LABELS = Object.freeze({
  categories: Object.freeze({
    new_competitor: "새 경쟁업체",
    price_promotion_change: "가격/프로모션 변화",
    new_program: "신규 프로그램",
    review_risk: "후기 위험",
    search_visibility_change: "검색 노출 변화",
    scheduled_check_overdue: "정기점검 지연",
  }),
  importance: Object.freeze({
    critical: "긴급",
    high: "중요",
    medium: "보통",
    low: "낮음",
  }),
  factTypes: Object.freeze({
    public_fact: "공개 사실",
    derived_observation: "파생 관찰",
    hypothesis: "검증 가설",
  }),
  confidence: Object.freeze({
    high: "높음",
    medium: "보통",
    low: "낮음",
  }),
  decisions: Object.freeze({
    unreviewed: "미확인",
    acknowledged: "확인함",
    deferred: "보류",
    deferred_expired: "보류 종료 · 다시 확인 필요",
  }),
  runTypes: Object.freeze({
    initial_baseline: "초기 기준선",
    weekly_delta: "주간 변화 점검",
    monthly_full: "월간 전체 점검",
  }),
  changeBases: Object.freeze({
    first_baseline: "첫 기준선",
    previous_snapshot: "이전 점검 대비",
    source_published_update: "출처 게시 변경",
    schedule_state: "정기 일정 상태",
  }),
  sourceTypes: Object.freeze({
    public_statistics: "공공 통계",
    public_business_status: "공개 사업자 상태",
    map_listing: "지도 등록정보",
    official_site: "공식 사이트",
    owned_blog: "업체 운영 블로그",
    review_blog: "공개 후기 블로그",
    search_result_set: "검색 결과 묶음",
  }),
  rings: Object.freeze({
    beomseo: "범서읍",
    radius_10km: "반경 약 10km",
    ulju_ulsan_comparison: "울주·울산 비교권역",
  }),
});

export const MARKET_FILTER_DEFAULTS = Object.freeze({
  importance: "all",
  category: "all",
  decision: "all",
  ring: "all",
  report: "all",
});

const importanceRank = Object.freeze({ critical: 4, high: 3, medium: 2, low: 1 });

function asDate(value) {
  if (
    value == null
    || value === 0
    || value === false
    || (typeof value === "string" && value.trim() === "")
  ) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function seoulParts(value, withTime = true) {
  const date = asDate(value);
  if (!date) return null;
  const options = {
    timeZone: MARKET_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {}),
  };
  const parts = new Intl.DateTimeFormat("en-CA", options).formatToParts(date);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

export function isMarketInsightManager(role) {
  return role === "director" || role === "hq";
}

export function resolveMarketInsightActor(role, actor) {
  if (!isMarketInsightManager(role)) return null;
  const id = String(actor?.id ?? "").trim();
  if (!id || actor?.role !== role) return null;
  return { ...actor, id, role };
}

export function formatMarketDateTime(value, fallback = "기록 없음") {
  const parts = seoulParts(value, true);
  if (!parts) return fallback;
  return `${parts.year}. ${parts.month}. ${parts.day}. ${parts.hour}:${parts.minute}`;
}

export function formatMarketDate(value, fallback = "날짜 없음") {
  const parts = seoulParts(value, false);
  if (!parts) return fallback;
  return `${parts.year}. ${parts.month}. ${parts.day}.`;
}

export function formatMarketPeriod(start, end) {
  if (!start && !end) return "기간 없음";
  return `${formatMarketDate(start)} ~ ${formatMarketDate(end)}`;
}

export function getAlertDecisionPresentation(alert, now = new Date()) {
  const deferredUntil = asDate(alert?.deferredUntil);
  const evaluatedAt = asDate(now) ?? new Date();
  if (
    alert?.decisionState === "deferred"
    && deferredUntil
    && deferredUntil.getTime() <= evaluatedAt.getTime()
  ) {
    return {
      key: "deferred_expired",
      label: MARKET_INSIGHT_LABELS.decisions.deferred_expired,
      tone: "warning",
      expired: true,
    };
  }
  const key = ["acknowledged", "deferred"].includes(alert?.decisionState)
    ? alert.decisionState
    : "unreviewed";
  return {
    key,
    label: MARKET_INSIGHT_LABELS.decisions[key],
    tone: key === "acknowledged" ? "success" : key === "deferred" ? "muted" : "attention",
    expired: false,
  };
}

function alertSortGroup(alert, now) {
  const decision = getAlertDecisionPresentation(alert, now);
  if (alert?.category === "scheduled_check_overdue") return 0;
  if (decision.key === "unreviewed" && ["critical", "high"].includes(alert?.importance)) return 1;
  if (decision.key === "unreviewed") return 2;
  if (decision.key === "deferred_expired") return 3;
  if (decision.key === "acknowledged") return 4;
  return 5;
}

export function filterAndSortMarketAlerts(alerts = [], filters = MARKET_FILTER_DEFAULTS, now = new Date()) {
  const normalized = { ...MARKET_FILTER_DEFAULTS, ...(filters ?? {}) };
  return alerts
    .filter((alert) => !alert?.deletedAt)
    .filter((alert) => normalized.importance === "all" || alert.importance === normalized.importance)
    .filter((alert) => normalized.category === "all" || alert.category === normalized.category)
    .filter((alert) => {
      if (normalized.decision === "all") return true;
      return getAlertDecisionPresentation(alert, now).key === normalized.decision;
    })
    .filter((alert) => normalized.ring === "all" || alert.area?.ring === normalized.ring)
    .filter((alert) => normalized.report === "all" || alert.latestPackageId === normalized.report)
    .sort((left, right) => (
      alertSortGroup(left, now) - alertSortGroup(right, now)
      || (importanceRank[right.importance] ?? 0) - (importanceRank[left.importance] ?? 0)
      || String(right.checkedAt ?? "").localeCompare(String(left.checkedAt ?? ""))
      || String(left.title ?? "").localeCompare(String(right.title ?? ""), "ko")
    ));
}

export function getMarketFilterOptions(alerts = [], activePackage = null) {
  const unique = (values) => [...new Set(values.filter(Boolean))];
  return {
    importance: unique(alerts.map((alert) => alert.importance)),
    category: unique(alerts.map((alert) => alert.category)),
    decisions: unique(alerts.map((alert) => getAlertDecisionPresentation(alert).key)),
    rings: unique(alerts.map((alert) => alert.area?.ring)),
    reports: activePackage ? [{ value: activePackage.packageId, label: activePackage.report?.title ?? activePackage.packageId }] : [],
  };
}

export function getSchedulePresentation(runtime) {
  if (runtime?.localIsOverdue === true || runtime?.scheduleState === "overdue") {
    return {
      key: "overdue",
      label: "정기점검 지연",
      description: `예정 후 ${Math.max(0, Number(runtime?.overdueByMinutes) || 0).toLocaleString("ko-KR")}분 경과`,
      tone: "danger",
    };
  }
  if (runtime?.scheduleState === "waiting") {
    return {
      key: "waiting",
      label: "24시간 이내 대기",
      description: "점검 결과를 기다리는 중입니다.",
      tone: "warning",
    };
  }
  if (runtime?.scheduleState === "normal") {
    return { key: "normal", label: "정상", description: "주간 점검 일정 안에 있습니다.", tone: "success" };
  }
  return { key: "unknown", label: "판단 불가", description: "유효한 점검 일정을 먼저 가져오세요.", tone: "muted" };
}

export function getMarketCenterState(center, { online = true } = {}) {
  const runtime = center?.runtime ?? null;
  const activePackage = center?.activePackage ?? null;
  const schedule = getSchedulePresentation(runtime);
  return {
    hasPackage: Boolean(activePackage),
    isEmpty: !activePackage,
    noImportantChanges: Boolean(activePackage && runtime?.noImportantChanges === true),
    isOverdue: schedule.key === "overdue",
    isStale: Boolean(activePackage && schedule.key === "overdue"),
    isOffline: !online,
    schedule,
  };
}

function addSeoulCalendarDays(value, days, hour = 9, minute = 0) {
  const parts = seoulParts(value, false);
  if (!parts) return null;
  const base = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
  base.setUTCDate(base.getUTCDate() + days);
  return new Date(Date.UTC(
    base.getUTCFullYear(),
    base.getUTCMonth(),
    base.getUTCDate(),
    hour - 9,
    minute,
  )).toISOString();
}

export function buildMarketDeferralPresets(now = new Date()) {
  const parts = seoulParts(now, false);
  if (!parts) return { nextMonday: null, sevenDays: null };
  const calendarDay = new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
  const day = calendarDay.getUTCDay();
  const daysUntilNextMonday = ((8 - day) % 7) || 7;
  return {
    nextMonday: addSeoulCalendarDays(now, daysUntilNextMonday),
    sevenDays: addSeoulCalendarDays(now, 7),
  };
}

export function toSeoulDateTimeInput(value) {
  const parts = seoulParts(value, true);
  if (!parts) return "";
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function fromSeoulDateTimeInput(value) {
  const match = String(value ?? "").match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour) - 9, Number(minute)));
  if (!Number.isFinite(date.getTime())) return null;
  const roundTrip = toSeoulDateTimeInput(date);
  return roundTrip === value ? date.toISOString() : null;
}

export function validateMarketDeferral(value, now = new Date()) {
  const iso = fromSeoulDateTimeInput(value);
  if (!iso) return { valid: false, iso: null, message: "보류 종료 날짜와 시간을 선택하세요." };
  if (Date.parse(iso) <= (asDate(now)?.getTime() ?? Date.now())) {
    return { valid: false, iso, message: "보류 종료 시각은 현재보다 미래여야 합니다." };
  }
  return { valid: true, iso, message: "" };
}

export function createMarketIntentId(prefix = "market-ui") {
  const random = globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}:${random}`.slice(0, 160);
}

const errorCopy = Object.freeze({
  FILE_READ_FAILED: ["파일을 읽을 수 없습니다", "파일 권한과 잠금 상태를 확인한 뒤 다시 선택하세요."],
  INVALID_JSON: ["JSON 형식이 올바르지 않습니다", "파일의 JSON 문법을 확인한 뒤 다시 선택하세요."],
  UNSUPPORTED_SCHEMA: ["지원하지 않는 계약 또는 버전입니다", "지원 버전 1.0.0으로 다시 내보내세요."],
  SCHEMA_VALIDATION_FAILED: ["필수값 또는 형식이 올바르지 않습니다", "표시된 필드 경로를 수정한 뒤 다시 선택하세요."],
  DATA_BOUNDARY_VIOLATION: ["공개조사 데이터 경계를 확인하세요", "고객·매출·비공개 자료가 없는 파일만 가져올 수 있습니다."],
  INVALID_LOCAL_PATH: ["허용되지 않은 파일 경로 또는 이름입니다", "시장조사 폴더의 승인된 상대경로와 기대 파일명을 확인하세요."],
  INVALID_EVIDENCE_URL: ["허용되지 않은 근거 주소가 있습니다", "공개 HTTP(S) 출처만 사용할 수 있습니다."],
  COUNT_MISMATCH: ["알림 합계가 일치하지 않습니다", "선언 건수와 긴급·중요 알림 계산값을 맞추세요."],
  DUPLICATE_PACKAGE: ["이미 가져온 보고서입니다", "현재 알림은 복제되지 않았습니다."],
  STALE_PACKAGE: ["과거 보고서입니다", "현재 점검 상태를 바꾸지 않는 읽기용 보관을 선택하세요."],
  PACKAGE_CONFLICT: ["같은 시각의 보고서가 있습니다", "현재 보고서와 비교한 뒤 활성화 또는 보관을 선택하세요."],
  STALE_REVISION: ["다른 화면에서 상태가 변경되었습니다", "최신 상태를 불러온 뒤 입력을 다시 확인하세요."],
  FORBIDDEN: ["원장/실장 권한이 필요합니다", "권한을 확인한 뒤 다시 접근하세요."],
  NOT_FOUND: ["현재 항목을 찾을 수 없습니다", "최신 시장 인사이트를 다시 불러오세요."],
  INVALID_INPUT: ["입력값을 다시 확인하세요", "선택값과 날짜를 확인한 뒤 다시 시도하세요."],
  IDEMPOTENCY_CONFLICT: ["같은 저장 요청의 내용이 달라졌습니다", "화면을 새로 불러온 뒤 다시 저장하세요."],
});

export function getMarketInsightErrorPresentation(error) {
  const code = String(error?.code ?? "UNKNOWN");
  const [title, recovery] = errorCopy[code] ?? ["작업을 완료하지 못했습니다", "입력값은 유지됩니다. 연결 상태를 확인한 뒤 다시 시도하세요."];
  const sourceIssues = Array.isArray(error?.details?.issues) ? error.details.issues : [];
  const issues = sourceIssues.slice(0, 10).map((issue, index) => ({
    id: `market-error-${index + 1}`,
    path: String(issue?.path ?? "$"),
    message: String(issue?.message ?? "값을 확인하세요."),
  }));
  const totalIssues = Math.max(Number(error?.details?.totalIssues) || 0, sourceIssues.length);
  const hiddenIssueCount = Math.max(
    Number(error?.details?.hiddenIssueCount) || 0,
    totalIssues - issues.length,
  );
  return {
    code,
    title,
    message: String(error?.message ?? title),
    recovery,
    issues,
    hiddenIssueCount,
  };
}

export function getImportDispositionPresentation(preview) {
  const disposition = preview?.classification?.disposition ?? "unknown";
  const copy = {
    activate: ["새 보고서로 활성화", "현재 점검 상태와 알림을 이 패키지로 갱신합니다.", "success"],
    duplicate: ["이미 가져온 보고서", "같은 패키지 ID가 저장되어 있어 다시 가져오지 않습니다.", "muted"],
    stale: ["과거 보고서", "현재 상태는 유지하고 읽기용 이력으로만 보관할 수 있습니다.", "warning"],
    conflict: ["동일 시각 보고서 충돌", "현재 보고서와 비교한 뒤 활성화 또는 보관을 명시적으로 선택하세요.", "warning"],
  };
  const [label, description, tone] = copy[disposition] ?? ["판단 대기", "가져오기 분류를 확인할 수 없습니다.", "muted"];
  return { disposition, label, description, tone };
}

export function getImportChoiceOptions(preview) {
  const disposition = preview?.classification?.disposition;
  if (disposition === "stale") {
    return [{ value: "archive", label: "과거 보고서로 보관", description: "현재 점검 상태에 반영하지 않습니다." }];
  }
  if (disposition === "conflict") {
    return [
      { value: "activate", label: "새 보고서로 활성화", description: "현재 활성 보고서를 대체합니다." },
      { value: "archive", label: "읽기용으로 보관", description: "현재 활성 보고서를 유지합니다." },
    ];
  }
  return [];
}

export function canConfirmMarketImport(preview, selection) {
  const disposition = preview?.classification?.disposition;
  if (!preview || disposition === "duplicate" || disposition === "unknown") return false;
  if (disposition === "stale") return selection === "archive";
  if (disposition === "conflict") return ["activate", "archive"].includes(selection);
  return disposition === "activate";
}

export function buildImportResultSummary(result) {
  const summary = result?.summary ?? {};
  return [
    { key: "new", label: "새 알림", value: Number(summary.newAlertCount) || 0 },
    { key: "updated", label: "근거 갱신", value: Number(summary.updatedAlertCount) || 0 },
    { key: "duplicate", label: "중복", value: Number(summary.duplicateAlertCount) || 0 },
    { key: "preserved", label: "판단 상태 유지", value: Number(summary.preservedDecisionCount) || 0 },
    { key: "warnings", label: "경고", value: Array.isArray(result?.warnings) ? result.warnings.length : 0 },
  ];
}

export function validateSelectedImportFile(file) {
  if (!file || typeof file.text !== "function") {
    return { valid: false, message: "파일을 읽을 수 없습니다. 권한과 파일 잠금을 확인하세요.", warnings: [] };
  }
  if (Number(file.size) > MAX_LOCAL_FILE_BYTES) {
    return { valid: false, message: "파일이 너무 큽니다. 2MB 이하의 시장조사 JSON을 선택하세요.", warnings: [] };
  }
  const warnings = String(file.name ?? "").toLowerCase().endsWith(".json")
    ? []
    : ["확장자가 .json이 아니어도 실제 내용을 검증합니다."];
  return { valid: true, message: "", warnings };
}

export function validateSelectedReportFile(file, expectedPath) {
  if (!file || typeof file.text !== "function") {
    return { valid: false, message: "보고서 파일을 읽을 수 없습니다." };
  }
  if (Number(file.size) > MAX_LOCAL_FILE_BYTES) {
    return { valid: false, message: "보고서 파일은 2MB 이하여야 합니다." };
  }
  const expectedName = String(expectedPath ?? "").split("/").pop();
  if (!expectedName) return { valid: false, message: "JSON에 기대 보고서 경로가 없습니다." };
  if (String(file.name ?? "") !== expectedName) {
    return { valid: false, message: `기대 파일명 ${expectedName}과 일치하는 Markdown을 선택하세요.` };
  }
  if (!expectedName.toLowerCase().endsWith(".md")) {
    return { valid: false, message: "Markdown(.md) 보고서만 연결할 수 있습니다." };
  }
  return { valid: true, message: "", expectedName };
}

export async function readLocalTextFile(file) {
  const value = await file.text();
  return String(value ?? "").replace(/^\uFEFF/, "");
}

export function getReportConnectionPresentation(reportLink, hasSessionText = false) {
  if (hasSessionText) return { key: "ready", label: "보고서 열기 가능", tone: "success" };
  if (reportLink?.connectionStatus === "linked") {
    return { key: "reselect", label: "파일 다시 연결 필요", tone: "warning" };
  }
  if (reportLink?.connectionStatus === "missing") {
    return { key: "missing", label: "보고서 파일 없음", tone: "danger" };
  }
  if (reportLink?.connectionStatus === "read_error") {
    return { key: "read_error", label: "보고서 읽기 실패", tone: "danger" };
  }
  return { key: "unlinked", label: "보고서 미연결", tone: "muted" };
}

export function resolveCodexUiState({
  environment = "browser",
  status = "manual",
  bridgeApproved = false,
  requestAvailable = false,
} = {}) {
  if (environment !== "installed") {
    return {
      key: environment === "pwa" ? "pwa_manual" : "browser_manual",
      label: "수동으로 Codex 열기",
      description: "Codex 앱을 직접 연 뒤 복사한 작업 ID로 시장조사 작업을 찾으세요.",
      canOpen: false,
      showOpenButton: false,
      tone: "muted",
    };
  }
  const copy = {
    checking: ["Codex 연결 확인 중", "설치 상태를 확인하고 있습니다.", false, "muted"],
    available: ["Codex 사용 가능", "명시적으로 눌러야 Codex 열기를 요청합니다.", true, "success"],
    opening: ["Codex 여는 중", "중복 실행을 막고 있습니다.", false, "warning"],
    requested: ["Codex 열기 요청 완료", "조사 성공이나 알림 확인으로 처리하지 않았습니다.", false, "success"],
    not_installed: ["Codex가 설치되어 있지 않습니다", "설치 후 다시 확인하거나 작업 ID를 복사해 수동으로 여세요.", false, "danger"],
    permission_denied: ["Codex 실행 권한이 거부되었습니다", "권한을 확인한 뒤 다시 시도하거나 작업 ID를 복사하세요.", false, "danger"],
    failed: ["Codex 열기에 실패했습니다", "연결 상태를 확인한 뒤 다시 시도하거나 작업 ID를 복사하세요.", false, "danger"],
  };
  const [label, description, stateCanOpen, tone] = copy[status] ?? copy.failed;
  const canOpen = status === "available" && stateCanOpen && bridgeApproved === true && requestAvailable === true;
  return {
    key: status,
    label,
    description: status === "available" && !canOpen
      ? "승인된 설치형 연결이 준비되지 않았습니다. 작업 ID를 복사해 수동으로 여세요."
      : description,
    canOpen,
    showOpenButton: true,
    tone: canOpen ? tone : status === "available" ? "warning" : tone,
  };
}

export function getClipboardFallback(value) {
  return {
    value: String(value ?? ""),
    message: "복사 권한을 사용할 수 없습니다. 아래 값을 선택해 직접 복사해 주세요.",
  };
}

export function isMarketInsightsDraftDirty({
  canAccess = true,
  importStage = "idle",
  deferralOpen = false,
  deferralInput = "",
  reportBusy = false,
  decisionSaving = false,
} = {}) {
  if (!canAccess) return false;
  const importDirty = ["reading", "validating", "preview", "saving"].includes(importStage);
  const deferralDirty = deferralOpen === true && String(deferralInput ?? "").trim().length > 0;
  return importDirty || deferralDirty || reportBusy === true || decisionSaving === true;
}
