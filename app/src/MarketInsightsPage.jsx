import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowSquareOut,
  ArrowsClockwise,
  BellRinging,
  CalendarCheck,
  CaretRight,
  Check,
  CheckCircle,
  ClipboardText,
  Clock,
  CloudSlash,
  Code,
  Copy,
  FileArrowUp,
  FileText,
  FolderOpen,
  Funnel,
  Hourglass,
  Info,
  LinkSimple,
  LockKey,
  Monitor,
  ShieldCheck,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import {
  MARKET_FILTER_DEFAULTS,
  MARKET_INSIGHT_LABELS,
  buildImportResultSummary,
  buildMarketDeferralPresets,
  canConfirmMarketImport,
  createMarketIntentId,
  filterAndSortMarketAlerts,
  formatMarketDate,
  formatMarketDateTime,
  formatMarketPeriod,
  getAlertDecisionPresentation,
  getClipboardFallback,
  getImportChoiceOptions,
  getImportDispositionPresentation,
  getMarketCenterState,
  getMarketFilterOptions,
  getMarketInsightErrorPresentation,
  getReportConnectionPresentation,
  isMarketInsightManager,
  isMarketInsightsDraftDirty,
  readLocalTextFile,
  resolveCodexUiState,
  resolveMarketInsightActor,
  toSeoulDateTimeInput,
  validateMarketDeferral,
  validateSelectedImportFile,
  validateSelectedReportFile,
} from "./marketInsights.js";
import "./marketInsights.css";

const defaultNowProvider = () => new Date();
const defaultNotify = () => {};
const defaultDirtyChange = () => {};

const emptyImportFlow = Object.freeze({
  stage: "idle",
  fileName: "",
  rawText: null,
  preview: null,
  intentId: null,
  warnings: [],
  error: null,
  result: null,
});

function roleLabel(role) {
  return role === "hq" ? "본사 관리자" : role === "director" ? "실장·원장" : "일반 관리사";
}

function StatusCard({ label, value, hint, tone = "default", dateTime = null, icon: Icon }) {
  return (
    <article className={`market-status-card tone-${tone}`}>
      <span>{Icon && <Icon size={16} aria-hidden="true" />}{label}</span>
      <strong>{dateTime ? <time dateTime={dateTime} title={dateTime}>{value}</time> : value}</strong>
      {hint && <small>{hint}</small>}
    </article>
  );
}

function StateBanner({ tone = "info", icon: Icon = Info, title, children, actions = null }) {
  return (
    <section className={`market-state-banner tone-${tone}`} role={tone === "danger" ? "alert" : "status"}>
      <Icon size={21} weight="duotone" aria-hidden="true" />
      <div><strong>{title}</strong>{children && <p>{children}</p>}</div>
      {actions && <div className="market-banner-actions">{actions}</div>}
    </section>
  );
}

function AccessGate({ setup = false }) {
  return (
    <section className="market-access-gate" role="alert" aria-labelledby="market-access-title">
      <span className="market-access-icon"><LockKey size={32} weight="duotone" /></span>
      <span className="eyebrow">OWNER ACCESS</span>
      <h1 id="market-access-title">{setup ? "원장/실장 직원 식별 연결이 필요합니다" : "원장/실장 권한이 필요합니다"}</h1>
      <p>{setup
        ? "역할과 일치하는 직원 actor를 연결한 뒤 공개시장 조사 자료를 불러올 수 있습니다."
        : "시장 인사이트의 건수, 제목, 날짜, 파일 정보는 일반 관리사에게 표시되지 않습니다."}</p>
    </section>
  );
}

function FilterSelect({ label, value, onChange, children }) {
  return (
    <label className="market-filter-field">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>{children}</select>
    </label>
  );
}

function AlertRow({ alert, selected, now, onSelect }) {
  const decision = getAlertDecisionPresentation(alert, now);
  const category = MARKET_INSIGHT_LABELS.categories[alert.category] ?? alert.category;
  const importance = MARKET_INSIGHT_LABELS.importance[alert.importance] ?? alert.importance;
  return (
    <button
      type="button"
      className={`market-alert-row importance-${alert.importance} ${selected ? "selected" : ""}`}
      onClick={onSelect}
      aria-current={selected ? "true" : undefined}
      aria-label={`${importance} · ${alert.title} · ${decision.label}`}
    >
      <span className="market-alert-row-top">
        <span className={`market-importance-badge ${alert.importance}`}>{importance}</span>
        <span className="market-category-label">{category}</span>
        <span className={`market-decision-chip ${decision.key}`}>{decision.label}</span>
      </span>
      <strong>{alert.title}</strong>
      <p>{alert.summary}</p>
      <span className="market-alert-row-meta">
        <span>{alert.area?.label ?? MARKET_INSIGHT_LABELS.rings[alert.area?.ring] ?? "권역 없음"}</span>
        <time dateTime={alert.checkedAt} title={alert.checkedAt}>{formatMarketDateTime(alert.checkedAt)}</time>
        <CaretRight size={16} aria-hidden="true" />
      </span>
    </button>
  );
}

function ErrorSummary({ error, errorRef, titleId = "market-error-title" }) {
  if (!error) return null;
  return (
    <section className="market-error-summary" role="alert" tabIndex={-1} ref={errorRef} aria-labelledby={titleId}>
      <WarningCircle size={22} weight="fill" aria-hidden="true" />
      <div>
        <span className="market-error-code">{error.code}</span>
        <h3 id={titleId}>{error.title}</h3>
        <p>{error.message}</p>
        <small>{error.recovery}</small>
        {error.issues.length > 0 && (
          <ol>
            {error.issues.map((issue) => <li key={issue.id} id={issue.id}><code>{issue.path}</code><span>{issue.message}</span></li>)}
          </ol>
        )}
        {error.hiddenIssueCount > 0 && <p className="market-hidden-errors">그 밖의 오류 {error.hiddenIssueCount}건이 있습니다.</p>}
      </div>
    </section>
  );
}

function ComparisonColumn({ label, value, current = false }) {
  if (!value) {
    return <section className="market-preview-column empty"><span>{label}</span><strong>활성 보고서 없음</strong><p>이 파일이 첫 기준선이 됩니다.</p></section>;
  }
  return (
    <section className={`market-preview-column ${current ? "current" : "candidate"}`}>
      <span>{label}</span>
      <strong>{value.reportTitle}</strong>
      <dl>
        <div><dt>패키지</dt><dd title={value.packageId}>{value.packageId}</dd></div>
        <div><dt>실행 유형</dt><dd>{MARKET_INSIGHT_LABELS.runTypes[value.runType] ?? value.runType}</dd></div>
        <div><dt>보고서 기간</dt><dd>{formatMarketPeriod(value.periodStart, value.periodEnd)}</dd></div>
        <div><dt>생성</dt><dd>{formatMarketDateTime(value.reportGeneratedAt)}</dd></div>
        <div><dt>마지막 성공</dt><dd>{formatMarketDateTime(value.lastSuccessfulCheckAt)}</dd></div>
        <div><dt>다음 예정</dt><dd>{formatMarketDateTime(value.nextScheduledCheckAt)}</dd></div>
        <div><dt>알림</dt><dd>{Number(value.alertCount) || 0}건 · 긴급/중요 {Number(value.importantChangeCount) || 0}건</dd></div>
      </dl>
    </section>
  );
}

function ImportDialog({ flow, selection, onSelectionChange, onClose, onChooseAgain, onConfirm, saving, errorRef }) {
  if (flow.stage === "idle") return null;
  const isBusy = ["reading", "validating", "saving"].includes(flow.stage);
  const preview = flow.preview;
  const disposition = preview ? getImportDispositionPresentation(preview) : null;
  const choices = preview ? getImportChoiceOptions(preview) : [];
  const resultRows = flow.result ? buildImportResultSummary(flow.result) : [];
  const progressLabel = flow.stage === "reading"
    ? "파일 읽는 중"
    : flow.stage === "validating"
      ? "형식 검증 중"
      : flow.stage === "saving"
        ? "로컬 저장 중"
        : null;
  return (
    <div className="market-modal-backdrop" role="presentation">
      <section className="market-modal market-import-modal" role="dialog" aria-modal="true" aria-labelledby="market-import-title">
        <header>
          <div><span className="eyebrow">EXPLICIT LOCAL IMPORT</span><h2 id="market-import-title">시장조사 JSON 가져오기</h2><p>파일 선택과 미리보기만으로는 저장되지 않습니다.</p></div>
          <button className="market-icon-button" type="button" onClick={onClose} disabled={isBusy} aria-label="가져오기 창 닫기"><X size={20} /></button>
        </header>

        <div className="market-modal-body">
          {progressLabel && (
            <div className="market-progress-state" role="status" aria-live="polite">
              <Hourglass size={24} weight="duotone" /><strong>{progressLabel}</strong><span>{flow.fileName}</span>
            </div>
          )}

          {flow.error && <ErrorSummary error={flow.error} errorRef={errorRef} titleId="market-import-error-title" />}

          {preview && flow.stage === "preview" && (
            <>
              <section className={`market-disposition-card tone-${disposition.tone}`}>
                {disposition.disposition === "stale" ? <Archive size={23} /> : disposition.disposition === "duplicate" ? <Info size={23} /> : <ShieldCheck size={23} />}
                <div><strong>{disposition.label}</strong><p>{disposition.description}</p></div>
                <span>{preview.dataBoundaryVerified ? "데이터 경계 통과" : "경계 확인 필요"}</span>
              </section>
              <div className="market-preview-file"><FileText size={18} /><span>선택 파일</span><strong>{preview.fileName || flow.fileName}</strong></div>
              <div className="market-preview-comparison">
                <ComparisonColumn label="가져올 패키지" value={preview.candidate} />
                <ComparisonColumn label="현재 활성 패키지" value={preview.currentActive} current />
              </div>
              <section className="market-preview-scope">
                <div><span>확인 권역</span><strong>{preview.candidate?.checkedScope?.filter((scope) => scope.checked).map((scope) => scope.label).join(" · ") || "확인 권역 없음"}</strong></div>
                <div><span>앱 계산 일정</span><strong>{preview.calculatedSchedule?.isOverdue ? "정기점검 지연" : preview.calculatedSchedule?.state === "waiting" ? "점검 결과 대기" : "정상"}</strong></div>
                <div><span>긴급/중요 계산</span><strong>{Number(preview.calculatedImportantChangeCount) || 0}건</strong></div>
              </section>
              {(flow.warnings.length > 0 || preview.warnings?.length > 0) && (
                <section className="market-preview-warnings">
                  <strong><WarningCircle size={17} /> 검증 경고</strong>
                  <ul>
                    {flow.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                    {(preview.warnings ?? []).map((warning) => <li key={`${warning.code}-${warning.path}`}>{warning.message ?? warning.code}</li>)}
                  </ul>
                </section>
              )}
              {choices.length > 0 && (
                <fieldset className="market-import-choice">
                  <legend>이 보고서를 어떻게 처리할까요?</legend>
                  {choices.map((choice) => (
                    <label key={choice.value} className={selection === choice.value ? "selected" : ""}>
                      <input type="radio" name="market-import-selection" value={choice.value} checked={selection === choice.value} onChange={() => onSelectionChange(choice.value)} />
                      <span><strong>{choice.label}</strong><small>{choice.description}</small></span>
                    </label>
                  ))}
                </fieldset>
              )}
            </>
          )}

          {flow.result && flow.stage === "success" && (
            <section className="market-import-success" role="status">
              <CheckCircle size={34} weight="fill" />
              <h3>{flow.result.outcome === "archived" ? "과거 보고서를 보관했습니다" : "시장조사 보고서를 가져왔습니다"}</h3>
              <p>{flow.result.outcome === "archived" ? "현재 활성 점검 상태는 바뀌지 않았습니다." : "새 패키지를 활성화하고 알림센터를 갱신했습니다."}</p>
              <div>{resultRows.map((row) => <span key={row.key}><small>{row.label}</small><strong>{row.value}건</strong></span>)}</div>
            </section>
          )}
        </div>

        <footer>
          {flow.stage === "success" ? (
            <button className="primary-button compact" type="button" onClick={onClose}>확인</button>
          ) : (
            <>
              <button className="secondary-button compact" type="button" onClick={onChooseAgain} disabled={isBusy}><FolderOpen size={17} /> 다른 파일 선택</button>
              <span className="market-modal-spacer" />
              <button className="secondary-button compact" type="button" onClick={onClose} disabled={isBusy}>취소</button>
              {preview && flow.stage === "preview" && disposition.disposition !== "duplicate" && (
                <button className="primary-button compact" type="button" onClick={onConfirm} disabled={!canConfirmMarketImport(preview, selection) || saving}>
                  {saving ? "저장 중" : selection === "archive" ? "보관 확정" : "가져오기 확정"}
                </button>
              )}
            </>
          )}
        </footer>
      </section>
    </div>
  );
}

function ReportViewer({ report, text, historical = false, onClose }) {
  return (
    <div className="market-modal-backdrop">
      <section className="market-modal market-report-viewer" role="dialog" aria-modal="true" aria-labelledby="market-report-title">
        <header>
          <div>
            <span className="eyebrow">READ-ONLY MARKDOWN</span>
            <h2 id="market-report-title">{report?.title ?? "시장조사 보고서"}</h2>
            <p>{formatMarketPeriod(report?.periodStart, report?.periodEnd)} · 생성 {formatMarketDateTime(report?.generatedAt)}</p>
          </div>
          <button className="market-icon-button" type="button" onClick={onClose} aria-label="보고서 닫기"><X size={20} /></button>
        </header>
        {historical && <StateBanner tone="warning" icon={Archive} title="과거 보고서 · 현재 점검 상태에 반영되지 않음" />}
        <div className="market-report-content" tabIndex={0} aria-label="Markdown 보고서 원문 읽기 전용">
          <pre>{text}</pre>
        </div>
        <footer><button className="secondary-button compact" type="button" onClick={onClose}>알림 목록으로 돌아가기</button></footer>
      </section>
    </div>
  );
}

/**
 * 원장·실장 전용 시장 인사이트 화면.
 *
 * 연결 계약:
 * - role, actor
 * - useClinicStore의 loadMarketInsightCenter, previewMarketInsightImport,
 *   importMarketInsightPackage, setMarketInsightAlertDecision,
 *   updateMarketInsightReportLink, getMarketInsightEvidenceLink,
 *   getMarketInsightAlertHistory, refreshMarketInsightSchedule,
 *   getMarketInsightCodexReference
 * - codexConnection: { environment: "browser" | "pwa" | "installed",
 *   status, bridgeApproved, requestOpen }
 *
 * 모든 API prop은 선택적이다. 미연결 상태에서는 데이터나 로컬 프로세스를 추측하지 않는다.
 */
export function MarketInsightsPage({
  role = "therapist",
  actor = null,
  loadMarketInsightCenter = null,
  previewMarketInsightImport = null,
  importMarketInsightPackage = null,
  setMarketInsightAlertDecision = null,
  updateMarketInsightReportLink = null,
  getMarketInsightEvidenceLink = null,
  getMarketInsightAlertHistory = null,
  refreshMarketInsightSchedule = null,
  getMarketInsightCodexReference = null,
  codexConnection = null,
  platform = "browser",
  notify = defaultNotify,
  nowProvider = defaultNowProvider,
  onDirtyChange = defaultDirtyChange,
}) {
  const canAccess = isMarketInsightManager(role);
  const actorId = actor?.id;
  const actorRole = actor?.role;
  const actorStoreId = actor?.storeId;
  const actorAuthenticated = actor?.authenticated;
  const marketActor = useMemo(
    () => resolveMarketInsightActor(role, { id: actorId, role: actorRole, storeId: actorStoreId, authenticated: actorAuthenticated }),
    [actorId, actorRole, actorStoreId, actorAuthenticated, role],
  );
  const marketActorKey = useMemo(
    () => canAccess && marketActor ? JSON.stringify([marketActor.id, marketActor.role, marketActor.storeId, marketActor.authenticated === true]) : null,
    [canAccess, marketActor],
  );
  const [center, setCenter] = useState(null);
  const [codexReference, setCodexReference] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [accessDenied, setAccessDenied] = useState(false);
  const [online, setOnline] = useState(() => typeof navigator === "undefined" ? true : navigator.onLine !== false);
  const [filters, setFilters] = useState(MARKET_FILTER_DEFAULTS);
  const [selectedFingerprint, setSelectedFingerprint] = useState(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [decisionSaving, setDecisionSaving] = useState(false);
  const [deferralOpen, setDeferralOpen] = useState(false);
  const [deferralInput, setDeferralInput] = useState("");
  const [deferralError, setDeferralError] = useState("");
  const [history, setHistory] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [liveMessage, setLiveMessage] = useState("");
  const [importFlow, setImportFlow] = useState(emptyImportFlow);
  const [importSelection, setImportSelection] = useState("");
  const [reportText, setReportText] = useState("");
  const [reportFileName, setReportFileName] = useState("");
  const [reportBusy, setReportBusy] = useState(false);
  const [reportError, setReportError] = useState("");
  const [reportViewerOpen, setReportViewerOpen] = useState(false);
  const [evidenceFailure, setEvidenceFailure] = useState(null);
  const [clipboardFallback, setClipboardFallback] = useState(null);
  const [codexLocalStatus, setCodexLocalStatus] = useState(null);
  const importInputRef = useRef(null);
  const reportInputRef = useRef(null);
  const importErrorRef = useRef(null);
  const activePackageIdRef = useRef(null);
  const loadRequestRef = useRef({ key: null, sequence: 0 });
  const nowProviderRef = useRef(nowProvider);
  const dirtyCallbackRef = useRef(onDirtyChange);
  const dirtyRef = useRef(false);
  nowProviderRef.current = nowProvider;

  const announce = useCallback((message) => {
    setLiveMessage(message);
    notify(message);
  }, [notify]);

  const reloadCenter = useCallback(async ({ quiet = false } = {}) => {
    if (!canAccess || !marketActor || !marketActorKey || typeof loadMarketInsightCenter !== "function") return null;
    const requestKey = marketActorKey;
    const sequence = loadRequestRef.current.sequence + 1;
    loadRequestRef.current = { key: requestKey, sequence };
    const stillCurrent = () => loadRequestRef.current.key === requestKey && loadRequestRef.current.sequence === sequence;
    if (!quiet) setLoading(true);
    setLoadError(null);
    try {
      const [nextCenter, nextReference] = await Promise.all([
        loadMarketInsightCenter(marketActor, nowProviderRef.current()),
        typeof getMarketInsightCodexReference === "function"
          ? getMarketInsightCodexReference(marketActor)
          : Promise.resolve(null),
      ]);
      if (!stillCurrent()) return null;
      setCenter(nextCenter);
      setCodexReference(nextReference ?? nextCenter?.codexReference ?? null);
      setAccessDenied(false);
      return nextCenter;
    } catch (error) {
      if (!stillCurrent()) return null;
      if (error?.code === "FORBIDDEN") {
        setCenter(null);
        setCodexReference(null);
        setAccessDenied(true);
      } else {
        setLoadError(getMarketInsightErrorPresentation(error));
      }
      return null;
    } finally {
      if (stillCurrent() && !quiet) setLoading(false);
    }
  }, [canAccess, getMarketInsightCodexReference, loadMarketInsightCenter, marketActor, marketActorKey]);

  useEffect(() => {
    if (loadRequestRef.current.key === marketActorKey) return;
    loadRequestRef.current = { key: marketActorKey, sequence: loadRequestRef.current.sequence + 1 };
    setCenter(null);
    setCodexReference(null);
    setLoadError(null);
    setAccessDenied(false);
  }, [marketActorKey]);

  useEffect(() => {
    if (!canAccess || !marketActor) return;
    reloadCenter();
  }, [canAccess, marketActorKey, reloadCenter]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const updateOnline = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);
    return () => {
      window.removeEventListener("online", updateOnline);
      window.removeEventListener("offline", updateOnline);
    };
  }, []);

  const now = nowProvider();
  const centerState = getMarketCenterState(center, { online });
  const activeAlerts = center?.activeAlerts ?? [];
  const filterOptions = useMemo(
    () => getMarketFilterOptions(activeAlerts, center?.activePackage),
    [activeAlerts, center?.activePackage],
  );
  const visibleAlerts = useMemo(
    () => filterAndSortMarketAlerts(activeAlerts, filters, now),
    [activeAlerts, filters, now],
  );
  const selectedAlert = activeAlerts.find((alert) => alert.fingerprint === selectedFingerprint) ?? null;
  const activeFilters = Object.entries(filters).filter(([key, value]) => value !== MARKET_FILTER_DEFAULTS[key]).length;

  useEffect(() => {
    if (visibleAlerts.length === 0) {
      setSelectedFingerprint(null);
      setDetailOpen(false);
      return;
    }
    if (!visibleAlerts.some((alert) => alert.fingerprint === selectedFingerprint)) {
      setSelectedFingerprint(visibleAlerts[0].fingerprint);
    }
  }, [selectedFingerprint, visibleAlerts]);

  useEffect(() => {
    setHistory(null);
    setEvidenceFailure(null);
    setDeferralOpen(false);
    setDeferralError("");
  }, [selectedFingerprint]);

  useEffect(() => {
    const activePackageId = center?.activePackage?.packageId ?? null;
    if (activePackageIdRef.current && activePackageIdRef.current !== activePackageId) {
      setReportText("");
      setReportFileName("");
      setReportViewerOpen(false);
      setReportError("");
    }
    activePackageIdRef.current = activePackageId;
  }, [center?.activePackage?.packageId]);

  useEffect(() => {
    if (importFlow.error) importErrorRef.current?.focus();
  }, [importFlow.error]);

  const isDirty = isMarketInsightsDraftDirty({
    canAccess,
    importStage: importFlow.stage,
    deferralOpen,
    deferralInput,
    reportBusy,
    decisionSaving,
  });

  useEffect(() => {
    dirtyCallbackRef.current = onDirtyChange;
  }, [onDirtyChange]);

  useEffect(() => {
    dirtyRef.current = isDirty;
    dirtyCallbackRef.current?.(isDirty);
  }, [isDirty]);

  useEffect(() => {
    if (typeof window === "undefined" || !isDirty) return undefined;
    const protectUnsavedWork = (event) => {
      event.preventDefault();
      event.returnValue = "";
      return "";
    };
    window.addEventListener("beforeunload", protectUnsavedWork);
    return () => window.removeEventListener("beforeunload", protectUnsavedWork);
  }, [isDirty]);

  useEffect(() => () => {
    dirtyRef.current = false;
    dirtyCallbackRef.current?.(false);
  }, []);

  useEffect(() => {
    if (canAccess) return;
    setImportFlow(emptyImportFlow);
    setImportSelection("");
    setDeferralOpen(false);
    setDeferralInput("");
    setReportBusy(false);
  }, [canAccess]);

  if (!canAccess || accessDenied) return <AccessGate />;
  if (!marketActor) return <AccessGate setup />;

  const chooseImportFile = () => {
    if (!canUseMarketImport) {
      announce("새 시장조사 가져오기는 하드 확인 뒤 사용할 수 있습니다.");
      return;
    }
    importInputRef.current?.click();
  };
  const closeImport = () => {
    if (["reading", "validating", "saving"].includes(importFlow.stage)) return;
    setImportFlow(emptyImportFlow);
    setImportSelection("");
    if (importInputRef.current) importInputRef.current.value = "";
  };

  const handleImportFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!canUseMarketImport) {
      setImportFlow({
        ...emptyImportFlow,
        stage: "error",
        fileName: file.name,
        error: getMarketInsightErrorPresentation({ code: "HQ_STORE_HARD_FEATURE_REQUIRED", message: marketImportMessage }),
      });
      if (importInputRef.current) importInputRef.current.value = "";
      return;
    }
    setImportSelection("");
    const localCheck = validateSelectedImportFile(file);
    if (!localCheck.valid) {
      setImportFlow({
        ...emptyImportFlow,
        stage: "error",
        fileName: file.name,
        error: getMarketInsightErrorPresentation({ code: "FILE_READ_FAILED", message: localCheck.message }),
      });
      return;
    }
    if (typeof previewMarketInsightImport !== "function") {
      setImportFlow({
        ...emptyImportFlow,
        stage: "error",
        fileName: file.name,
        error: getMarketInsightErrorPresentation({ message: "시장 인사이트 미리보기 저장 연결이 준비되지 않았습니다." }),
      });
      return;
    }
    setImportFlow({ ...emptyImportFlow, stage: "reading", fileName: file.name, warnings: localCheck.warnings });
    try {
      const rawText = await readLocalTextFile(file);
      setImportFlow((current) => ({ ...current, stage: "validating", rawText }));
      await Promise.resolve();
      const preview = await previewMarketInsightImport(rawText, { fileName: file.name, now: nowProvider() }, marketActor);
      setImportFlow({
        stage: "preview",
        fileName: file.name,
        rawText,
        preview,
        intentId: createMarketIntentId("market-import"),
        warnings: localCheck.warnings,
        error: null,
        result: null,
      });
      announce("가져오기 미리보기를 준비했습니다. 아직 저장되지 않았습니다.");
    } catch (error) {
      setImportFlow({
        ...emptyImportFlow,
        stage: "error",
        fileName: file.name,
        error: getMarketInsightErrorPresentation(error),
      });
      announce("시장조사 JSON을 검증하지 못했습니다.");
    } finally {
      if (importInputRef.current) importInputRef.current.value = "";
    }
  };

  const confirmImport = async () => {
    if (
      !canConfirmMarketImport(importFlow.preview, importSelection)
      || !importFlow.rawText
      || typeof importMarketInsightPackage !== "function"
    ) return;
    setImportFlow((current) => ({ ...current, stage: "saving", error: null }));
    try {
      const result = await importMarketInsightPackage(importFlow.rawText, {
        fileName: importFlow.fileName,
        intentId: importFlow.intentId,
        selection: importSelection || null,
        now: nowProvider(),
      }, marketActor);
      setImportFlow((current) => ({ ...current, stage: "success", rawText: null, result }));
      await reloadCenter({ quiet: true });
      announce(result.outcome === "archived" ? "과거 보고서를 읽기용으로 보관했습니다." : "시장조사 보고서를 가져왔습니다.");
    } catch (error) {
      setImportFlow((current) => ({ ...current, stage: "preview", error: getMarketInsightErrorPresentation(error) }));
      announce("시장조사 보고서를 저장하지 못했습니다.");
    }
  };

  const copyText = async (value, successMessage) => {
    setClipboardFallback(null);
    try {
      if (!globalThis.navigator?.clipboard?.writeText) throw new Error("CLIPBOARD_UNAVAILABLE");
      await globalThis.navigator.clipboard.writeText(String(value ?? ""));
      announce(successMessage);
      return true;
    } catch {
      setClipboardFallback(getClipboardFallback(value));
      setLiveMessage("복사 권한을 사용할 수 없습니다. 직접 복사해 주세요.");
      return false;
    }
  };

  const selectAlert = (fingerprint) => {
    setSelectedFingerprint(fingerprint);
    setDetailOpen(true);
  };

  const saveDecision = async (decisionState, deferredUntil = null) => {
    if (!selectedAlert || typeof setMarketInsightAlertDecision !== "function") return;
    setDecisionSaving(true);
    setDeferralError("");
    try {
      await setMarketInsightAlertDecision({
        fingerprint: selectedAlert.fingerprint,
        decisionState,
        deferredUntil,
        expectedRevision: selectedAlert.decisionRevision,
        intentId: createMarketIntentId("market-decision"),
      }, marketActor);
      await reloadCenter({ quiet: true });
      setDeferralOpen(false);
      announce(decisionState === "acknowledged" ? "알림을 확인함으로 저장했습니다." : decisionState === "deferred" ? "재확인 보류 시각을 저장했습니다." : "알림을 미확인으로 되돌렸습니다.");
    } catch (error) {
      const view = getMarketInsightErrorPresentation(error);
      setDeferralError(`${view.title} · ${view.recovery}`);
      announce("알림 판단 상태를 저장하지 못했습니다.");
    } finally {
      setDecisionSaving(false);
    }
  };

  const saveDeferral = () => {
    const result = validateMarketDeferral(deferralInput, nowProvider());
    if (!result.valid) {
      setDeferralError(result.message);
      return;
    }
    saveDecision("deferred", result.iso);
  };

  const openEvidence = async (index) => {
    if (!selectedAlert || typeof getMarketInsightEvidenceLink !== "function") return;
    setEvidenceFailure(null);
    try {
      const evidence = await getMarketInsightEvidenceLink({
        fingerprint: selectedAlert.fingerprint,
        evidenceIndex: index,
      }, marketActor);
      if (!online) {
        setEvidenceFailure({ label: evidence.label, url: evidence.url, message: "오프라인이라 출처를 열지 못했습니다." });
        return;
      }
      const opened = window.open(evidence.url, "_blank", "noopener,noreferrer");
      if (!opened) {
        setEvidenceFailure({ label: evidence.label, url: evidence.url, message: "브라우저가 새 창을 차단해 출처를 열지 못했습니다." });
        return;
      }
      opened.opener = null;
      announce(`${evidence.label} 출처를 새 창에서 열었습니다.`);
    } catch (error) {
      const fallbackUrl = selectedAlert.evidenceLinks?.[index]?.url ?? "";
      setEvidenceFailure({ label: selectedAlert.evidenceLinks?.[index]?.label ?? "출처", url: fallbackUrl, message: getMarketInsightErrorPresentation(error).message });
    }
  };

  const loadHistory = async () => {
    if (!selectedAlert || typeof getMarketInsightAlertHistory !== "function") return;
    setHistoryLoading(true);
    try {
      const next = await getMarketInsightAlertHistory({ fingerprint: selectedAlert.fingerprint }, marketActor);
      setHistory(next);
    } catch (error) {
      announce(getMarketInsightErrorPresentation(error).message);
    } finally {
      setHistoryLoading(false);
    }
  };

  const refreshSchedule = async () => {
    if (typeof refreshMarketInsightSchedule !== "function") {
      await reloadCenter();
      return;
    }
    setLoading(true);
    try {
      await refreshMarketInsightSchedule(marketActor, nowProvider());
      await reloadCenter({ quiet: true });
      announce("현재 시각으로 정기점검 상태를 다시 계산했습니다.");
    } catch (error) {
      setLoadError(getMarketInsightErrorPresentation(error));
    } finally {
      setLoading(false);
    }
  };

  const handleReportFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reportLink = center?.activeReportLink;
    const expectedPath = reportLink?.expectedMarkdownPath ?? center?.activePackage?.report?.markdownPath;
    const check = validateSelectedReportFile(file, expectedPath);
    if (!check.valid) {
      setReportError(check.message);
      if (reportInputRef.current) reportInputRef.current.value = "";
      return;
    }
    if (!reportLink || typeof updateMarketInsightReportLink !== "function") {
      setReportError("보고서 연결 메타데이터 저장 기능이 준비되지 않았습니다.");
      if (reportInputRef.current) reportInputRef.current.value = "";
      return;
    }
    setReportBusy(true);
    setReportError("");
    try {
      const text = await readLocalTextFile(file);
      const result = await updateMarketInsightReportLink({
        packageId: center.activePackage.packageId,
        connectionStatus: "linked",
        connectionKind: "explicit_file",
        selectedFileName: file.name,
        expectedRevision: reportLink.revision,
        intentId: createMarketIntentId("market-report-link"),
      }, marketActor);
      setCenter((current) => current ? { ...current, activeReportLink: result.reportLink } : current);
      setReportText(text);
      setReportFileName(file.name);
      announce("보고서 파일을 이 브라우저 세션에 연결했습니다.");
    } catch (error) {
      setReportError(getMarketInsightErrorPresentation(error).message);
      announce("보고서 파일을 연결하지 못했습니다.");
    } finally {
      setReportBusy(false);
      if (reportInputRef.current) reportInputRef.current.value = "";
    }
  };

  const connection = codexConnection ?? {};
  const codexEnvironment = connection.environment ?? platform;
  const codexStatus = codexLocalStatus ?? connection.status ?? (codexEnvironment === "installed" ? "checking" : "manual");
  const codexUi = resolveCodexUiState({
    environment: codexEnvironment,
    status: codexStatus,
    bridgeApproved: connection.bridgeApproved === true,
    requestAvailable: typeof connection.requestOpen === "function",
  });

  const openCodex = async () => {
    if (!codexUi.canOpen || typeof connection.requestOpen !== "function") return;
    setCodexLocalStatus("opening");
    setLiveMessage("Codex 여는 중입니다.");
    try {
      const result = await connection.requestOpen();
      const nextStatus = ["requested", "not_installed", "permission_denied", "failed"].includes(result?.status)
        ? result.status
        : "requested";
      setCodexLocalStatus(nextStatus);
      announce(nextStatus === "requested" ? "Codex 열기 요청을 보냈습니다." : "Codex 연결 상태를 확인해 주세요.");
    } catch (error) {
      setCodexLocalStatus(error?.code === "NOT_INSTALLED" ? "not_installed" : error?.code === "PERMISSION_DENIED" ? "permission_denied" : "failed");
      announce("Codex 열기에 실패했습니다. 작업 ID 복사는 계속 사용할 수 있습니다.");
    }
  };

  const runtime = center?.runtime ?? {};
  const activePackage = center?.activePackage ?? null;
  const report = activePackage?.report ?? null;
  const reportConnection = getReportConnectionPresentation(center?.activeReportLink, Boolean(reportText));
  const deferralPresets = buildMarketDeferralPresets(now);
  const marketHard = center?.hardEntitlement ?? null;
  const canUseMarketImport = marketHard?.authorization?.features?.["public-market-operating-advice"] === true
    && marketHard?.authorization?.features?.["regional-demand-comparison"] === true
    && marketHard?.authorization?.features?.["regional-price-comparison"] === true;
  const marketImportMessage = marketHard?.message || "새 시장조사 가져오기와 공개 시장 분석은 하드에서 사용할 수 있습니다. 기존 보고서와 근거 이력은 계속 확인할 수 있습니다.";

  return (
    <div className="workspace-page market-insights-page">
      <div className="market-live-region" aria-live="polite" aria-atomic="true">{liveMessage}</div>
      <input ref={importInputRef} className="sr-only" type="file" accept=".json,application/json" onChange={handleImportFile} tabIndex={-1} />
      <input ref={reportInputRef} className="sr-only" type="file" accept=".md,text/markdown,text/plain" onChange={handleReportFile} tabIndex={-1} />

      <header className="market-page-header compact-page-header">
        <div className="page-heading-copy"><span className="eyebrow">MARKET INSIGHT CENTER</span><h1>시장 인사이트</h1><p>공개자료 시장조사 결과를 고객·매출 데이터와 분리해 로컬에서 검토합니다.</p></div>
        <div className="market-header-actions">
          <span className="market-owner-chip"><LockKey size={16} />{roleLabel(role)} 전용</span>
          <button className="secondary-button compact" type="button" onClick={refreshSchedule} disabled={loading || typeof loadMarketInsightCenter !== "function"}><ArrowsClockwise size={17} className={loading ? "is-spinning" : ""} /> 상태 새로고침</button>
          <button className="primary-button compact" type="button" onClick={chooseImportFile} disabled={typeof previewMarketInsightImport !== "function" || !canUseMarketImport}><FileArrowUp size={18} /> 시장조사 JSON 가져오기</button>
        </div>
      </header>

      {!online && <StateBanner tone="warning" icon={CloudSlash} title="오프라인 상태"><>가져온 알림과 판단 상태는 계속 사용할 수 있습니다. 외부 출처는 네트워크 복구 후 여세요.</></StateBanner>}
      {center && !canUseMarketImport && <StateBanner tone="info" icon={LockKey} title="새 시장 분석은 하드 확인이 필요합니다"><>{marketImportMessage}</></StateBanner>}
      {centerState.isOverdue && <StateBanner tone="danger" icon={WarningCircle} title="정기점검이 지연되었습니다" actions={<button type="button" onClick={() => document.getElementById("market-codex-card")?.scrollIntoView({ behavior: "smooth", block: "center" })}>Codex 안내 보기</button>}><>다음 예정 {formatMarketDateTime(runtime.nextScheduledCheckAt)} 이후 24시간이 지났습니다. Codex는 자동 실행되지 않습니다.</></StateBanner>}
      {centerState.isStale && <StateBanner tone="warning" icon={Clock} title="보고서가 오래되었습니다"><>마지막 성공 {formatMarketDateTime(runtime.lastSuccessfulCheckAt)} · 새 성공 패키지를 명시적으로 가져오기 전까지 지연 상태가 유지됩니다.</></StateBanner>}
      {runtime.lastImportFailure && (
        <StateBanner tone="danger" icon={WarningCircle} title="마지막 가져오기를 완료하지 못했습니다">
          <>{runtime.lastImportFailure.fileName} · {formatMarketDateTime(runtime.lastImportFailure.occurredAt)} · {runtime.lastImportFailure.errorCode}</>
        </StateBanner>
      )}
      {loadError && <ErrorSummary error={loadError} />}

      <section className="market-status-grid" aria-label="시장조사 점검 상태">
        <StatusCard icon={CheckCircle} label="마지막 성공 점검" value={formatMarketDateTime(runtime.lastSuccessfulCheckAt, "아직 성공한 점검 없음")} dateTime={runtime.lastSuccessfulCheckAt} hint="가져오기 시각과 별도" />
        <StatusCard icon={CalendarCheck} label="다음 예정" value={formatMarketDateTime(runtime.nextScheduledCheckAt, "일정 없음")} dateTime={runtime.nextScheduledCheckAt} hint="매주 월요일 09:00" />
        <StatusCard icon={centerState.isOverdue ? WarningCircle : Clock} label="점검 상태" value={centerState.schedule.label} hint={centerState.schedule.description} tone={centerState.schedule.tone} />
        <StatusCard icon={BellRinging} label="중요 변화" value={`${Number(runtime.importantChangeCount) || 0}건`} hint="긴급·중요만 집계" tone={Number(runtime.importantChangeCount) > 0 ? "attention" : "default"} />
        <StatusCard icon={ClipboardText} label="보고서 생성" value={formatMarketDateTime(runtime.reportGeneratedAt, "보고서 없음")} dateTime={runtime.reportGeneratedAt} hint="조사 성공 시각과 별도" />
        <StatusCard icon={FileArrowUp} label="마지막 가져오기" value={formatMarketDateTime(runtime.lastSuccessfulImportAt, "가져온 기록 없음")} dateTime={runtime.lastSuccessfulImportAt} hint="이 기기 로컬 저장" />
      </section>

      {!center && !loading && typeof loadMarketInsightCenter !== "function" && (
        <StateBanner tone="info" icon={Info} title="시장 인사이트 저장 연결 대기"><>DATA-03의 선택적 API props를 연결하면 이 위치에서 로컬 보고서를 검토할 수 있습니다.</></StateBanner>
      )}

      <section className="market-workbench" aria-label="시장 인사이트 알림 검토">
        <div className="market-alert-panel">
          <header className="market-section-heading">
            <div><span className="eyebrow">ALERTS</span><h2>알림 검토</h2><p>목록을 여는 것만으로 확인 처리되지 않습니다.</p></div>
            <span className="market-count-badge">{visibleAlerts.length} / {activeAlerts.length}건</span>
          </header>
          <div className="market-filters" aria-label="알림 필터">
            <Funnel size={18} aria-hidden="true" />
            <FilterSelect label="중요도" value={filters.importance} onChange={(importance) => setFilters((current) => ({ ...current, importance }))}>
              <option value="all">전체 중요도</option>
              {["critical", "high", "medium", "low"].filter((value) => filterOptions.importance.includes(value)).map((value) => <option key={value} value={value}>{MARKET_INSIGHT_LABELS.importance[value]}</option>)}
            </FilterSelect>
            <FilterSelect label="분류" value={filters.category} onChange={(category) => setFilters((current) => ({ ...current, category }))}>
              <option value="all">전체 분류</option>
              {Object.entries(MARKET_INSIGHT_LABELS.categories).filter(([value]) => filterOptions.category.includes(value)).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </FilterSelect>
            <FilterSelect label="판단 상태" value={filters.decision} onChange={(decision) => setFilters((current) => ({ ...current, decision }))}>
              <option value="all">전체 상태</option>
              <option value="unreviewed">미확인</option><option value="deferred_expired">보류 종료</option><option value="acknowledged">확인함</option><option value="deferred">보류</option>
            </FilterSelect>
            <FilterSelect label="권역" value={filters.ring} onChange={(ring) => setFilters((current) => ({ ...current, ring }))}>
              <option value="all">전체 권역</option>
              {filterOptions.rings.map((value) => <option key={value} value={value}>{MARKET_INSIGHT_LABELS.rings[value] ?? value}</option>)}
            </FilterSelect>
            {activeFilters > 0 && <button className="market-reset-filters" type="button" onClick={() => setFilters(MARKET_FILTER_DEFAULTS)}>필터 초기화 <span>{activeFilters}</span></button>}
          </div>

          <div className="market-alert-list" role="list" aria-label="시장 인사이트 알림 목록">
            {visibleAlerts.map((alert) => (
              <div role="listitem" key={alert.fingerprint}><AlertRow alert={alert} selected={alert.fingerprint === selectedFingerprint} now={now} onSelect={() => selectAlert(alert.fingerprint)} /></div>
            ))}
            {!loading && activePackage && activeAlerts.length === 0 && (
              <div className="market-empty-state"><CheckCircle size={30} weight="duotone" /><strong>이번 점검에서 중요 변화 없음</strong><p>{activePackage.status?.summary ?? "확인한 공개자료 범위에서 새 알림이 없습니다."}</p><small>{activePackage.checkedScope?.filter((scope) => scope.checked).map((scope) => scope.label).join(" · ")}</small></div>
            )}
            {!loading && !activePackage && (
              <div className="market-empty-state"><FileArrowUp size={30} weight="duotone" /><strong>아직 가져온 시장조사 보고서가 없습니다</strong><p>{canUseMarketImport ? "시장조사 세션이 만든 JSON을 선택하고 미리보기 후 명시적으로 가져오세요." : "기존 보고서는 없고, 새 시장조사 가져오기는 하드 확인 뒤 사용할 수 있습니다."}</p><button type="button" onClick={chooseImportFile} disabled={typeof previewMarketInsightImport !== "function" || !canUseMarketImport}>JSON 가져오기</button></div>
            )}
            {!loading && activeAlerts.length > 0 && visibleAlerts.length === 0 && (
              <div className="market-empty-state filter"><Funnel size={28} /><strong>선택한 조건에 맞는 알림이 없습니다</strong><button type="button" onClick={() => setFilters(MARKET_FILTER_DEFAULTS)}>필터 초기화</button></div>
            )}
            {loading && <div className="market-empty-state"><Hourglass size={28} /><strong>로컬 시장 인사이트를 불러오는 중</strong></div>}
          </div>
        </div>

        <div className={`market-detail-shell ${detailOpen ? "open" : ""}`}>
          <button className="market-detail-scrim" type="button" onClick={() => setDetailOpen(false)} aria-label="알림 상세 닫기" />
          <aside className="market-detail-panel" aria-labelledby="market-detail-title">
            {selectedAlert ? (
              <>
                <header>
                  <div className="market-detail-badges">
                    <span className={`market-importance-badge ${selectedAlert.importance}`}>{MARKET_INSIGHT_LABELS.importance[selectedAlert.importance]}</span>
                    <span>{MARKET_INSIGHT_LABELS.categories[selectedAlert.category] ?? selectedAlert.category}</span>
                    <span className={`market-decision-chip ${getAlertDecisionPresentation(selectedAlert, now).key}`}>{getAlertDecisionPresentation(selectedAlert, now).label}</span>
                  </div>
                  <button className="market-detail-close" type="button" onClick={() => setDetailOpen(false)} aria-label="알림 상세 닫기"><X size={19} /></button>
                  <h2 id="market-detail-title">{selectedAlert.title}</h2>
                  <p>{selectedAlert.summary}</p>
                </header>
                <div className="market-detail-body">
                  <dl className="market-fact-grid">
                    <div><dt>권역</dt><dd>{selectedAlert.area?.label ?? MARKET_INSIGHT_LABELS.rings[selectedAlert.area?.ring]}</dd></div>
                    <div><dt>공개근거 확인</dt><dd><time dateTime={selectedAlert.checkedAt} title={selectedAlert.checkedAt}>{formatMarketDateTime(selectedAlert.checkedAt)}</time></dd></div>
                    <div><dt>변화 기준</dt><dd>{MARKET_INSIGHT_LABELS.changeBases[selectedAlert.changeBasis] ?? selectedAlert.changeBasis}</dd></div>
                    <div><dt>사실 유형</dt><dd>{MARKET_INSIGHT_LABELS.factTypes[selectedAlert.factType] ?? selectedAlert.factType}</dd></div>
                    <div><dt>신뢰도</dt><dd>{MARKET_INSIGHT_LABELS.confidence[selectedAlert.confidence] ?? selectedAlert.confidence}</dd></div>
                    <div><dt>관련 공개 업체 ID</dt><dd>{selectedAlert.relatedBusinessIds?.join(" · ") || "연결 없음"}</dd></div>
                  </dl>
                  <section className="market-action-recommendation"><span>권장 대응</span><p>{selectedAlert.recommendedAction}</p><small>프로그램·가격·고객 기록에 자동 반영되지 않습니다.</small></section>
                  <section className="market-evidence-section">
                    <div className="market-subheading"><div><h3>공개 근거</h3><p>명시적으로 눌렀을 때만 새 창을 엽니다.</p></div><span>{selectedAlert.evidenceLinks?.length ?? 0}개</span></div>
                    <div className="market-evidence-list">
                      {(selectedAlert.evidenceLinks ?? []).map((evidence, index) => {
                        let domain = "공개 웹";
                        try { domain = new URL(evidence.url).hostname; } catch { /* DATA-03 validation remains authoritative. */ }
                        return (
                          <article key={`${evidence.url}-${index}`}>
                            <div><strong>{evidence.label}</strong><span>{MARKET_INSIGHT_LABELS.sourceTypes[evidence.sourceType] ?? evidence.sourceType} · {domain}</span><time dateTime={evidence.checkedAt}>{formatMarketDate(evidence.checkedAt)}</time></div>
                            <button type="button" onClick={() => openEvidence(index)} aria-label={`${evidence.label} 출처를 새 창에서 열기`}><ArrowSquareOut size={17} /> 출처 열기</button>
                          </article>
                        );
                      })}
                    </div>
                    {evidenceFailure && <div className="market-evidence-failure" role="alert"><WarningCircle size={18} /><span><strong>{evidenceFailure.message}</strong><small>{evidenceFailure.url}</small></span><button type="button" onClick={() => copyText(evidenceFailure.url, "출처 주소를 복사했습니다.")}><Copy size={16} /> 주소 복사</button></div>}
                  </section>
                  <section className="market-decision-section">
                    <div className="market-subheading"><div><h3>원장 판단</h3><p>상세를 연 것만으로 상태가 바뀌지 않습니다.</p></div></div>
                    <div className="market-decision-actions">
                      <button type="button" className={selectedAlert.decisionState === "acknowledged" ? "selected" : ""} onClick={() => saveDecision("acknowledged")} disabled={decisionSaving || selectedAlert.decisionRevision == null}><Check size={17} /> 확인함</button>
                      <button type="button" className={selectedAlert.decisionState === "deferred" ? "selected" : ""} onClick={() => { setDeferralOpen(true); setDeferralInput(toSeoulDateTimeInput(deferralPresets.nextMonday)); }} disabled={decisionSaving || selectedAlert.decisionRevision == null}><Clock size={17} /> 보류</button>
                      {selectedAlert.decisionState !== "unreviewed" && <button type="button" onClick={() => saveDecision("unreviewed")} disabled={decisionSaving}><ArrowsClockwise size={17} /> 미확인으로</button>}
                    </div>
                    {deferralOpen && (
                      <div className="market-deferral-editor">
                        <span>재확인 시각 · 매장 시간(Asia/Seoul)</span>
                        <div className="market-deferral-presets"><button type="button" onClick={() => setDeferralInput(toSeoulDateTimeInput(deferralPresets.nextMonday))}>다음 월요일</button><button type="button" onClick={() => setDeferralInput(toSeoulDateTimeInput(deferralPresets.sevenDays))}>7일 후</button></div>
                        <label><span>날짜 선택</span><input type="datetime-local" value={deferralInput} onChange={(event) => { setDeferralInput(event.target.value); setDeferralError(""); }} /></label>
                        {deferralError && <p role="alert">{deferralError}</p>}
                        <div><button type="button" onClick={() => setDeferralOpen(false)} disabled={decisionSaving}>취소</button><button type="button" className="primary" onClick={saveDeferral} disabled={decisionSaving}>{decisionSaving ? "저장 중" : "보류 저장"}</button></div>
                      </div>
                    )}
                    {!deferralOpen && deferralError && <p className="market-inline-error" role="alert">{deferralError}</p>}
                    {selectedAlert.decisionUpdatedAt && <small className="market-decision-audit">최근 판단 {formatMarketDateTime(selectedAlert.decisionUpdatedAt)} · {selectedAlert.decisionActorId || "담당자 미확인"}</small>}
                  </section>
                  <section className="market-history-section">
                    <button type="button" onClick={loadHistory} disabled={historyLoading || typeof getMarketInsightAlertHistory !== "function"}><ClipboardText size={17} /> {historyLoading ? "이력 불러오는 중" : "근거 갱신 이력"}</button>
                    {history && <div><strong>버전 {history.versions?.length ?? 0}개 · 판단 상태는 별도 보존</strong>{(history.versions ?? []).map((version) => <span key={version.id}><time dateTime={version.occurredAt}>{formatMarketDateTime(version.occurredAt)}</time>{version.contentChanged ? "근거·내용 갱신" : "동일 내용 확인"}</span>)}</div>}
                  </section>
                </div>
              </>
            ) : (
              <div className="market-detail-empty"><BellRinging size={31} weight="duotone" /><strong>검토할 알림을 선택하세요</strong><p>제목, 공개 근거, 권장 대응과 판단 상태를 확인할 수 있습니다.</p></div>
            )}
          </aside>
        </div>
      </section>

      <section className="market-operations-grid" aria-label="보고서와 Codex 연결">
        <article className="market-operation-card market-report-card">
          <header><span className="market-card-icon"><FileText size={22} weight="duotone" /></span><div><span className="eyebrow">REPORT</span><h2>보고서 보기</h2><p>JSON 경로를 URL로 요청하지 않고 선택한 Markdown만 현재 세션에서 읽습니다.</p></div><span className={`market-connection-chip ${reportConnection.key}`}>{reportConnection.label}</span></header>
          {report ? (
            <>
              <dl><div><dt>보고서</dt><dd>{report.title}</dd></div><div><dt>기간</dt><dd>{formatMarketPeriod(report.periodStart, report.periodEnd)}</dd></div><div><dt>기대 경로</dt><dd title={center?.activeReportLink?.expectedMarkdownPath ?? report.markdownPath}>{center?.activeReportLink?.expectedMarkdownPath ?? report.markdownPath}</dd></div>{reportFileName && <div><dt>현재 세션 파일</dt><dd>{reportFileName}</dd></div>}</dl>
              {reportConnection.key === "reselect" && <p className="market-operation-note"><Info size={17} /> 연결 메타데이터는 남아 있지만 브라우저 재시작 후에는 파일을 다시 선택해야 본문을 볼 수 있습니다.</p>}
              {reportError && <p className="market-inline-error" role="alert">{reportError}</p>}
              <div className="market-operation-actions">
                <button type="button" onClick={() => reportInputRef.current?.click()} disabled={reportBusy || typeof updateMarketInsightReportLink !== "function"}><LinkSimple size={17} /> {reportBusy ? "연결 중" : reportText ? "파일 다시 연결" : "보고서 파일 연결"}</button>
                <button type="button" onClick={() => copyText(center?.activeReportLink?.expectedMarkdownPath ?? report.markdownPath, "보고서 경로를 복사했습니다.")}><Copy size={17} /> 경로 복사</button>
                <button type="button" className="primary" onClick={() => setReportViewerOpen(true)} disabled={!reportText}><FileText size={17} /> 보고서 보기</button>
              </div>
            </>
          ) : <div className="market-operation-empty">유효한 JSON을 가져오면 보고서 연결 안내가 표시됩니다.</div>}
        </article>

        <article id="market-codex-card" className="market-operation-card market-codex-card">
          <header><span className="market-card-icon"><Code size={22} weight="duotone" /></span><div><span className="eyebrow">CODEX HANDOFF</span><h2>시장조사 작업 계속하기</h2><p>알림·보고서·고객·매출 내용을 명령이나 프롬프트에 자동으로 붙이지 않습니다.</p></div><span className={`market-connection-chip ${codexUi.tone}`}>{codexUi.label}</span></header>
          <div className="market-codex-guidance"><Monitor size={23} /><div><strong>{codexReference?.displayName ?? "시장조사 장기 작업"}</strong><p>{codexUi.description}</p>{codexEnvironment !== "installed" && <small>브라우저/PWA는 로컬 프로세스를 실행하지 않습니다. Codex 앱을 직접 열고 아래 ID로 작업을 찾으세요.</small>}{codexReference?.commandName && <code>{codexReference.commandName}</code>}</div></div>
          <label className="market-task-id"><span>고정 작업 ID</span><input readOnly value={codexReference?.taskId ?? "연결 후 확인"} onFocus={(event) => event.currentTarget.select()} aria-label="Codex 시장조사 작업 ID" /></label>
          <div className="market-operation-actions">
            <button type="button" onClick={() => copyText(codexReference?.taskId, "작업 ID를 복사했습니다.")} disabled={!codexReference?.taskId}><Copy size={17} /> 작업 ID 복사</button>
            {codexUi.showOpenButton && <button type="button" className="primary" onClick={openCodex} disabled={!codexUi.canOpen || codexLocalStatus === "opening"}><Code size={17} /> {codexLocalStatus === "opening" ? "Codex 여는 중" : "Codex 열기"}</button>}
            {["permission_denied", "failed"].includes(codexUi.key) && <button type="button" onClick={() => setCodexLocalStatus(null)}>다시 시도</button>}
          </div>
        </article>
      </section>

      {clipboardFallback && (
        <section className="market-copy-fallback" role="status"><Info size={18} /><div><strong>{clipboardFallback.message}</strong><input readOnly value={clipboardFallback.value} onFocus={(event) => event.currentTarget.select()} /></div><button type="button" onClick={() => setClipboardFallback(null)} aria-label="직접 복사 안내 닫기"><X size={17} /></button></section>
      )}

      <ImportDialog flow={importFlow} selection={importSelection} onSelectionChange={setImportSelection} onClose={closeImport} onChooseAgain={chooseImportFile} onConfirm={confirmImport} saving={importFlow.stage === "saving"} errorRef={importErrorRef} />
      {reportViewerOpen && <ReportViewer report={{ ...report, generatedAt: runtime.reportGeneratedAt }} text={reportText} historical={activePackage?.disposition === "archived"} onClose={() => setReportViewerOpen(false)} />}
    </div>
  );
}

export default MarketInsightsPage;
