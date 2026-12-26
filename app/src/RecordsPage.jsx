import { customerUseRestrictedIds } from "./domain/customerDataUseControl.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { AppointmentVisitNotice } from "./appointments/IntakeAppointmentPicker.jsx";
import {
  ArrowRight,
  CalendarBlank,
  CaretDown,
  ChartLine,
  Check,
  CheckCircle,
  ClipboardText,
  FloppyDisk,
  ListChecks,
  NotePencil,
  Plus,
  UserCircle,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import {
  ASSESSMENT_OPTIONS,
  RESPONSE_OPTIONS,
  RESPONSE_TAG_OPTIONS,
  assessmentLabel,
  buildAssessmentCandidates,
  buildCareRecordContentPayload,
  buildCustomerTimeline,
  buildStaffLookup,
  careDraftSignature,
  careRecordRemoteSignature,
  careRecordRemoteVersion,
  decideCareDraftHydration,
  getCareRecordStaffPresentation,
  isCareDraftDirty,
  isIncomingCareRecordOlder,
  makeCareDraft,
  setResponseLevel,
  shouldReplaceCareDraftAfterSave,
  togglePerformedProgram,
  toggleRecommendedProgram,
  toggleResponseTag,
  validateCareCompletion,
} from "./careRecordUi.js";
import { CareEpisodePanel, SharedNotesPanel } from "./ReturnRecordsPanels.jsx";
import {
  RETURN_BODY_AREAS,
  RETURN_GOALS,
  decorateTimelineWithReturnCycles,
  episodePresentation,
  getCustomerEpisodes,
  getCustomerSharedNotes,
  getEpisodeEvents,
  returnOptionLabel,
} from "./returnCycleUi.js";
import "./returnCycles.css";
import { useRecordEditing } from "./useRecordEditing.js";
import { isSyncEligibleCustomer } from "./domain/customerWorkspaceSync.js";
import { RecordEditBar } from "./RecordEditBar.jsx";

const noop = () => {};

const concernLabels = {
  face: "얼굴 균형",
  tmj: "악관절",
  neck: "목·어깨",
  back: "등·허리",
  pelvis: "골반·하체",
  skin: "피부 고민",
  other: "기타·복합 고민",
};

function normalizeId(value) {
  return String(value ?? "").trim();
}

function formatVisitDate(value) {
  const match = String(value ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : value || "날짜 미입력";
}

function formatSavedAt(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("ko-KR", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function durationLabel(value) {
  return Number.isFinite(Number(value)) ? `${Number(value)}분` : "시간 미입력";
}

function getIntakeSummary(entry) {
  if (entry.returnCheckIn) {
    const checkIn = entry.returnCheckIn;
    const priorities = [
      ...(checkIn.priorityCare?.bodyAreaIds ?? []).map((value) => returnOptionLabel(RETURN_BODY_AREAS, value)),
      ...(checkIn.priorityCare?.goalIds ?? []).map((value) => returnOptionLabel(RETURN_GOALS, value)),
    ].filter(Boolean);
    const precautionLabels = { none: "새 주의 없음", present: "새 주의 있음", review: "주의 확인 필요" };
    const precaution = [precautionLabels[checkIn.precautions?.state] ?? "주의 미확인", ...(checkIn.precautions?.tags ?? [])].join(" · ");
    return [
      priorities.length ? `오늘 우선: ${priorities.join(" · ")}` : "",
      precaution ? `새로운 주의: ${precaution}` : "",
      checkIn.priorityCare?.otherNote || checkIn.precautions?.note || "",
    ].filter(Boolean).join(" / ");
  }
  const form = entry.intake?.form ?? {};
  const concerns = (form.concerns ?? entry.visit.concerns ?? [])
    .map((item) => concernLabels[item] ?? item)
    .filter(Boolean);
  const goals = (form.goals ?? entry.visit.goals ?? []).filter(Boolean);
  const memo = form.specialNote ?? entry.visit.memo ?? "";
  return [
    concerns.length ? `고민: ${concerns.join(" · ")}` : "",
    goals.length ? `목표: ${goals.join(" · ")}` : "",
    memo ? `상담 특이사항: ${memo}` : "",
  ].filter(Boolean).join(" / ");
}

function getProgramSummary(record) {
  if (!record?.performedCareItems?.length) return "관리 프로그램 미입력";
  return record.performedCareItems.map((item) => item.nameSnapshot || "이름 미입력").join(" · ");
}

function statusMeta(state) {
  if (state === "complete") return { label: "완료", className: "complete" };
  if (state === "draft") return { label: "초안", className: "draft" };
  return { label: "관리 기록 없음", className: "empty" };
}

function HistoryBadges({ entry }) {
  const status = statusMeta(entry.state);
  const isLongAbsence = entry.returnCheckIn?.recommendation?.reasons?.some((reason) => reason.code === "LONG_ABSENCE");
  const reopenedHere = entry.episodeEvents?.some((event) => event.type === "reopen" && event.visitId === entry.visit.id);
  return (
    <div className="history-badge-row">
      <span className={`history-state-badge ${status.className}`}>{status.label}</span>
      {entry.episode && <span className={`history-cycle-badge ${entry.episode.status === "complete" ? "complete" : reopenedHere ? "reopened" : "active"}`}>{entry.episode.status === "complete" ? "완료 주기" : reopenedHere ? "완료 후 재개" : "진행 주기"}</span>}
      {isLongAbsence && <span className="history-cycle-badge long-absence">장기 미방문 · {entry.returnCheckIn.recommendation.elapsedDays}일</span>}
      {entry.careRecord?.assessmentType && entry.careRecord.assessmentType !== "none" && (
        <span className="history-assessment-badge">{assessmentLabel(entry.careRecord.assessmentType)}</span>
      )}
    </div>
  );
}

function CompactVisitRow({ entry, selected, onOpen, disabled, index, variant, staffLookup }) {
  const record = entry.careRecord;
  const status = statusMeta(entry.state);
  const hasChart = entry.chartSession?.customerId === entry.visit.customerId
    && entry.chartSession?.visitId === entry.visit.id;
  const specialNote = String(record?.specialNote ?? "").trim();
  const staff = getCareRecordStaffPresentation({ careRecord: record, visit: entry.visit, staffLookup });
  const content = (
    <button
      className={`history-compact-row history-compact-row--${variant}${selected ? " selected" : ""}`}
      type="button"
      aria-pressed={selected}
      aria-label={`${formatVisitDate(entry.visit.date)} ${entry.roundLabel}, ${getProgramSummary(record)}, 담당 ${staff.responsibleLabel}, ${status.label}, ${hasChart ? "차팅 있음" : "차팅 없음"}, 회차 특이사항 ${specialNote || "미입력"}`}
      onClick={() => onOpen(entry)}
      onKeyDown={(event) => {
        if (disabled || !["Enter", " "].includes(event.key)) return;
        event.preventDefault();
        onOpen(entry);
      }}
      disabled={disabled}
    >
      <span className="history-compact-date">
        <strong>{formatVisitDate(entry.visit.date)}</strong>
        <small>{entry.roundLabel}</small>
      </span>
      <span className="history-compact-care">
        <strong>{getProgramSummary(record)}</strong>
        <small>담당 {staff.responsibleLabel}</small>
      </span>
      <span className="history-compact-badges">
        <HistoryBadges entry={entry} />
        <span className={`history-compact-chart${hasChart ? " connected" : ""}`}><ChartLine size={14} /> {hasChart ? "차팅 있음" : "차팅 없음"}</span>
      </span>
      <span className={`history-compact-note${specialNote ? "" : " empty"}`}>
        <em>회차 특이사항</em><span>{specialNote || "입력 없음"}</span>
      </span>
      <ArrowRight className="history-compact-arrow" size={17} aria-hidden="true" />
    </button>
  );

  if (variant === "combined") {
    return <li className="history-timeline-item"><span className="history-timeline-dot" aria-hidden="true">{index + 1}</span>{content}</li>;
  }
  return <article className="history-compact-item">{content}</article>;
}

function AssessmentSnapshot({ entry, onOpenChart }) {
  if (!entry) return null;
  const record = entry.careRecord;
  return (
    <article className="history-assessment-card">
      <span>{assessmentLabel(record.assessmentType)} · {formatVisitDate(entry.visit.date)} · {entry.roundLabel}</span>
      <h3>{getProgramSummary(record)}</h3>
      <p>{record.beforeAfterNote || record.responseNote || "평가 메모 입력 없음"}</p>
      <button type="button" onClick={() => onOpenChart?.(entry.visit.id)} disabled={typeof onOpenChart !== "function"}>
        <ChartLine size={17} /> 같은 방문 차팅 보기
      </button>
    </article>
  );
}

function AssessmentComparison({ candidates, onClose, onOpenChart }) {
  const initialEntries = candidates.filter((entry) => entry.careRecord.assessmentType === "initial");
  const midEntries = candidates.filter((entry) => entry.careRecord.assessmentType === "mid");
  const finalEntries = candidates.filter((entry) => entry.careRecord.assessmentType === "final");
  const [initialId, setInitialId] = useState(initialEntries[0]?.visit.id ?? "");
  const [midId, setMidId] = useState("");
  const [finalId, setFinalId] = useState(finalEntries[0]?.visit.id ?? "");
  const selectedInitial = initialEntries.find((entry) => entry.visit.id === initialId) ?? initialEntries[0];
  const selectedMid = midEntries.find((entry) => entry.visit.id === midId) ?? null;
  const selectedFinal = finalEntries.find((entry) => entry.visit.id === finalId) ?? finalEntries[0];

  return (
    <section className="history-comparison" aria-label="최초·최종 평가 비교">
      <header>
        <div><span>ASSESSMENT COMPARISON</span><h2>실제 평가 기록 비교</h2><p>완료 기록과 같은 방문에 저장된 차팅만 연결합니다.</p></div>
        <button type="button" onClick={onClose} aria-label="평가 비교 닫기"><X size={20} /></button>
      </header>
      <div className="history-comparison-selects">
        <label><span>최초 평가</span><select value={selectedInitial?.visit.id ?? ""} onChange={(event) => setInitialId(event.target.value)}>{initialEntries.map((entry) => <option value={entry.visit.id} key={entry.visit.id}>{formatVisitDate(entry.visit.date)} · {entry.roundLabel}</option>)}</select></label>
        {midEntries.length > 0 && <label><span>중간 평가 (선택)</span><select value={midId} onChange={(event) => setMidId(event.target.value)}><option value="">선택 안 함</option>{midEntries.map((entry) => <option value={entry.visit.id} key={entry.visit.id}>{formatVisitDate(entry.visit.date)} · {entry.roundLabel}</option>)}</select></label>}
        <label><span>최종 평가</span><select value={selectedFinal?.visit.id ?? ""} onChange={(event) => setFinalId(event.target.value)}>{finalEntries.map((entry) => <option value={entry.visit.id} key={entry.visit.id}>{formatVisitDate(entry.visit.date)} · {entry.roundLabel}</option>)}</select></label>
      </div>
      <div className={`history-comparison-grid${selectedMid ? " with-mid" : ""}`}>
        <AssessmentSnapshot entry={selectedInitial} onOpenChart={onOpenChart} />
        <ArrowRight className="history-comparison-arrow" size={24} aria-hidden="true" />
        {selectedMid && <><AssessmentSnapshot entry={selectedMid} onOpenChart={onOpenChart} /><ArrowRight className="history-comparison-arrow" size={24} aria-hidden="true" /></>}
        <AssessmentSnapshot entry={selectedFinal} onOpenChart={onOpenChart} />
      </div>
    </section>
  );
}

function HistoryEmptyState({ customerSelected, onStartIntake }) {
  return (
    <section className="history-empty-state">
      <span><CalendarBlank size={34} /></span>
      <h2>{customerSelected ? "아직 방문 기록이 없습니다" : "고객을 먼저 선택해주세요"}</h2>
      <p>{customerSelected ? "관리사 문진을 저장하면 이곳에 방문 이력이 생성됩니다." : "고객을 선택한 뒤 실제 방문과 관리 기록을 확인할 수 있습니다."}</p>
      <button className="primary-button" type="button" onClick={onStartIntake} disabled={typeof onStartIntake !== "function"}>
        <Plus size={18} /> {customerSelected ? "새 방문 문진 시작" : "고객 문진으로 이동"}
      </button>
    </section>
  );
}

export function RecordsPage({
  customer = null,
  visits = [],
  intakes = [],
  chartSessions = [],
  chartSessionByVisitId = null,
  careRecords = [],
  careRecordByVisitId = null,
  careEpisodes = [],
  careEpisodeEvents = [],
  returnCheckIns = [],
  sharedNotes = [],
  sharedNoteEvents = [],
  careEpisodeById = null,
  episodesByCustomerId = null,
  episodeEventsByEpisodeId = null,
  returnCheckInByVisitId = null,
  sharedNotesByCustomerId = null,
  sharedNoteEventsByNoteId = null,
  programs = [],
  staffMembers = [],
  supportingAuthors = [],
  actor = null,
  upsertCareRecord = null,
  completeCareRecord = null,
  completeCareEpisode = null,
  mutateSharedNote = null,
  returnActor = null,
  historyLayout = "split",
  setHistoryLayout = noop,
  notify = noop,
  onStartIntake = null,
  onOpenChart = null,
  initialVisitId = null,
  onSelectedVisitChange = null,
  onDirtyChange = null,
  storageReady = undefined,
  storageError = null,
  pendingSync = 0,
  editSessions = null,
  customerUseControls = [],
}) {
  const customerId = normalizeId(customer?.id);
  const split = historyLayout !== "combined";
  const baseTimeline = useMemo(() => buildCustomerTimeline({
    customerId,
    visits,
    intakes,
    chartSessions,
    chartSessionByVisitId,
    careRecords,
    careRecordByVisitId,
  }), [customerId, visits, intakes, chartSessions, chartSessionByVisitId, careRecords, careRecordByVisitId]);
  const timeline = useMemo(() => decorateTimelineWithReturnCycles(baseTimeline, {
    customerId,
    careEpisodes,
    careEpisodeEvents,
    returnCheckIns,
    careEpisodeById,
    returnCheckInByVisitId,
  }), [baseTimeline, customerId, careEpisodes, careEpisodeEvents, returnCheckIns, careEpisodeById, returnCheckInByVisitId]);
  const assessmentCandidates = useMemo(() => buildAssessmentCandidates(timeline), [timeline]);
  const canCompare = assessmentCandidates.some((entry) => entry.careRecord.assessmentType === "initial")
    && assessmentCandidates.some((entry) => entry.careRecord.assessmentType === "final");
  const activePrograms = useMemo(() => programs.filter((program) => program.active !== false && !program.deletedAt), [programs]);
  const authorStoreId = customer?.storeId ?? actor?.storeId;
  const staffLookup = useMemo(() => buildStaffLookup(staffMembers, supportingAuthors, authorStoreId), [staffMembers, supportingAuthors, authorStoreId]);
  const recordsActor = returnActor ?? actor;

  const [selectedVisitId, setSelectedVisitId] = useState(null);
  const [selectedEntrySnapshot, setSelectedEntrySnapshot] = useState(null);
  const [draft, setDraft] = useState(() => makeCareDraft());
  const [baselineRecord, setBaselineRecord] = useState(null);
  const [validationErrors, setValidationErrors] = useState({});
  const [saveState, setSaveState] = useState({ kind: "idle" });
  const [lastSaveIntent, setLastSaveIntent] = useState("draft");
  const [pendingRemoteCareRefresh, setPendingRemoteCareRefresh] = useState(false);
  const [notesOpen, setNotesOpen] = useState(() => typeof window === "undefined" || window.innerWidth >= 1000);
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const [expandedOverview, setExpandedOverview] = useState(null);
  const [episodePanelDirty, setEpisodePanelDirty] = useState(false);
  const [sharedNotesDirty, setSharedNotesDirty] = useState(false);
  const savingRef = useRef(false);
  const draftRef = useRef(draft);
  const draftDirtyRef = useRef(false);
  const baselineRemoteSignatureRef = useRef(careRecordRemoteSignature(null));
  const baselineRemoteVersionRef = useRef(careRecordRemoteVersion(null));
  const editorRef = useRef(null);
  const programSectionRef = useRef(null);
  const responseSectionRef = useRef(null);
  const responseNoteRef = useRef(null);
  const dirtyCallbackRef = useRef(onDirtyChange);
  const selectedVisitCallbackRef = useRef(onSelectedVisitChange);
  const previousCustomerIdRef = useRef(customerId);

  const selectedLiveEntry = timeline.find((entry) => entry.visit.id === selectedVisitId) ?? null;
  const selectedLiveEntryIsOlder = Boolean(selectedLiveEntry)
    && isIncomingCareRecordOlder(
      careRecordRemoteVersion(selectedLiveEntry.careRecord ?? null),
      baselineRemoteVersionRef.current,
    );
  const restrictedSelection = customerUseRestrictedIds(customerUseControls, customerId, "visits").has(selectedVisitId)
    || customerUseRestrictedIds(customerUseControls, customerId, "careRecords").has(baselineRecord?.id);
  const selectedEntry = restrictedSelection ? null : selectedLiveEntryIsOlder ? selectedEntrySnapshot : (selectedLiveEntry ?? selectedEntrySnapshot);
  const selectedIntakeSummary = selectedEntry ? getIntakeSummary(selectedEntry) : "";
  const careDraftDirty = Boolean(selectedEntry) && isCareDraftDirty(draft, baselineRecord);
  draftRef.current = draft;
  draftDirtyRef.current = careDraftDirty;
  const dirty = careDraftDirty || episodePanelDirty || sharedNotesDirty;
  const completedRecord = baselineRecord?.status === "complete" || draft.status === "complete";
  const saveFunctionsConnected = typeof upsertCareRecord === "function" && typeof completeCareRecord === "function";
  const storagePreparing = storageReady === false && !storageError;
  const storageConnected = saveFunctionsConnected && storageReady !== false && !storageError;
  const editing = useRecordEditing({ api: editSessions,
    customerSyncEligible: isSyncEligibleCustomer(customer),
    resource: { customerId, recordKind: "careRecord", recordId: selectedVisitId ? `CARE-${selectedVisitId}` : null },
    draft, baseRecord: baselineRecord, dirty: careDraftDirty,
    onLoadRecord: (record) => {
      setBaselineRecord(record); baselineRemoteSignatureRef.current = careRecordRemoteSignature(record);
      baselineRemoteVersionRef.current = careRecordRemoteVersion(record);
      const next = makeCareDraft(record); draftRef.current = next; setDraft(next);
      setPendingRemoteCareRefresh(false); setValidationErrors({});
    },
    onRestoreDraft: (saved) => {
      setBaselineRecord(saved.baseRecord); baselineRemoteSignatureRef.current = careRecordRemoteSignature(saved.baseRecord);
      baselineRemoteVersionRef.current = careRecordRemoteVersion(saved.baseRecord);
      draftRef.current = saved.draft; setDraft(saved.draft); setValidationErrors({});
    },
  });

  useEffect(() => {
    dirtyCallbackRef.current = onDirtyChange;
  }, [onDirtyChange]);

  useEffect(() => {
    selectedVisitCallbackRef.current = onSelectedVisitChange;
  }, [onSelectedVisitChange]);

  useEffect(() => {
    dirtyCallbackRef.current?.(dirty);
  }, [dirty]);

  useEffect(() => () => dirtyCallbackRef.current?.(false), []);

  useEffect(() => {
    if (!dirty) return undefined;
    const guard = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);

  useEffect(() => {
    if (previousCustomerIdRef.current === customerId) return;
    previousCustomerIdRef.current = customerId;
    setSelectedVisitId(null);
    setSelectedEntrySnapshot(null);
    setDraft(makeCareDraft());
    setBaselineRecord(null);
    baselineRemoteSignatureRef.current = careRecordRemoteSignature(null);
    baselineRemoteVersionRef.current = careRecordRemoteVersion(null);
    setValidationErrors({});
    setSaveState({ kind: "idle" });
    setPendingRemoteCareRefresh(false);
    setComparisonOpen(false);
    setExpandedOverview(null);
    setEpisodePanelDirty(false);
    setSharedNotesDirty(false);
  }, [customerId]);

  const confirmDiscard = () => {
    if (!dirty) return true;
    if (typeof window.confirm !== "function") return true;
    return window.confirm("저장하지 않은 변경사항이 있습니다. 저장하지 않고 나가시겠습니까?");
  };

  const openEntry = (entry) => {
    if (savingRef.current || entry.visit.id === selectedVisitId) return;
    if (!confirmDiscard()) return;
    setSelectedVisitId(entry.visit.id);
    selectedVisitCallbackRef.current?.(entry.visit.id);
    setSelectedEntrySnapshot(entry);
    setBaselineRecord(entry.careRecord ?? null);
    baselineRemoteSignatureRef.current = careRecordRemoteSignature(entry.careRecord ?? null);
    baselineRemoteVersionRef.current = careRecordRemoteVersion(entry.careRecord ?? null);
    setDraft(makeCareDraft(entry.careRecord));
    setValidationErrors({});
    setSaveState({ kind: "idle" });
    setNotesOpen(typeof window === "undefined" || window.innerWidth >= 1000);
    window.setTimeout(() => {
      if (window.innerWidth <= 1120) editorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 0);
  };

  const closeEditor = () => {
    if (savingRef.current || !confirmDiscard()) return;
    setSelectedVisitId(null);
    selectedVisitCallbackRef.current?.(null);
    setSelectedEntrySnapshot(null);
    setDraft(makeCareDraft());
    setBaselineRecord(null);
    baselineRemoteSignatureRef.current = careRecordRemoteSignature(null);
    baselineRemoteVersionRef.current = careRecordRemoteVersion(null);
    setValidationErrors({});
    setSaveState({ kind: "idle" });
    setPendingRemoteCareRefresh(false);
  };

  useEffect(() => {
    if (!initialVisitId || selectedVisitId || savingRef.current) return;
    const entry = timeline.find((item) => item.visit.id === initialVisitId);
    if (!entry) return;
    setSelectedVisitId(entry.visit.id);
    selectedVisitCallbackRef.current?.(entry.visit.id);
    setSelectedEntrySnapshot(entry);
    setBaselineRecord(entry.careRecord ?? null);
    baselineRemoteSignatureRef.current = careRecordRemoteSignature(entry.careRecord ?? null);
    baselineRemoteVersionRef.current = careRecordRemoteVersion(entry.careRecord ?? null);
    setDraft(makeCareDraft(entry.careRecord));
    setValidationErrors({});
    setSaveState({ kind: "idle" });
    setNotesOpen(typeof window === "undefined" || window.innerWidth >= 1000);
  }, [initialVisitId, selectedVisitId, timeline]);

  useEffect(() => {
    if (!selectedVisitId) return;
    if (!selectedLiveEntry) {
      if (selectedEntrySnapshot) setPendingRemoteCareRefresh(true);
      return;
    }
    const incomingSignature = careRecordRemoteSignature(selectedLiveEntry.careRecord ?? null);
    const incomingVersion = careRecordRemoteVersion(selectedLiveEntry.careRecord ?? null);
    if (isIncomingCareRecordOlder(incomingVersion, baselineRemoteVersionRef.current)) return;
    setSelectedEntrySnapshot(selectedLiveEntry);
    const decision = decideCareDraftHydration({
      incomingSignature,
      baselineSignature: baselineRemoteSignatureRef.current,
      dirty: draftDirtyRef.current,
      saving: savingRef.current,
    });
    if (decision === "ignore") return;
    if (decision === "defer") {
      setPendingRemoteCareRefresh(true);
      return;
    }
    setBaselineRecord(selectedLiveEntry.careRecord ?? null);
    baselineRemoteSignatureRef.current = incomingSignature;
    baselineRemoteVersionRef.current = incomingVersion;
    setDraft(makeCareDraft(selectedLiveEntry.careRecord));
    setValidationErrors({});
    setPendingRemoteCareRefresh(false);
    if (saveState.kind !== "saving") setSaveState({ kind: "idle" });
  }, [careDraftDirty, saveState.kind, selectedEntrySnapshot, selectedLiveEntry, selectedVisitId]);

  const clearErrors = (...keys) => {
    setValidationErrors((current) => {
      const next = { ...current };
      keys.forEach((key) => delete next[key]);
      return next;
    });
  };

  const mutateDraft = (updater, ...errorKeys) => {
    if (!editing.editable || savingRef.current) return;
    setDraft((current) => {
      const next = updater(current);
      draftRef.current = next;
      return next;
    });
    clearErrors(...errorKeys);
    if (saveState.kind !== "saving") setSaveState({ kind: "idle" });
  };

  const focusFirstError = (field) => {
    if (field === "responseNote") setNotesOpen(true);
    window.setTimeout(() => {
      if (field === "performedCareItems") programSectionRef.current?.focus();
      if (field === "response") responseSectionRef.current?.focus();
      if (field === "responseNote") responseNoteRef.current?.focus();
    }, 0);
  };

  const persistRecord = async (intent) => {
    if (!selectedEntry || savingRef.current) return false;
    if (editing.enabled && editing.mode === "view") return false;
    const finalStatus = completedRecord || intent === "complete" ? "complete" : "draft";
    const operation = completedRecord ? "edit-complete" : intent;
    const saveFunction = operation === "complete" ? completeCareRecord : upsertCareRecord;
    if (!storageConnected || typeof saveFunction !== "function") {
      setSaveState({ kind: "error", detail: storageError?.message ?? "기록 저장 기능이 아직 연결되지 않았습니다." });
      return;
    }
    if (finalStatus === "complete") {
      const validation = validateCareCompletion(draftRef.current);
      if (!validation.valid) {
        setValidationErrors(validation.errors);
        focusFirstError(validation.firstField);
        return;
      }
    }

    savingRef.current = true;
    const draftToSave = draftRef.current;
    const draftToSaveSignature = careDraftSignature(draftToSave);
    const visitIdToSave = selectedEntry.visit.id;
    setLastSaveIntent(operation);
    setSaveState({ kind: "saving" });
    try {
      const fence = await editing.prepareSave();
      if (editing.enabled && !fence) {
        const result = await editing.saveSeparate();
        setSaveState({ kind: "local-draft" });
        notify("별도 초안을 이 기기에 보관했습니다. PC 기록은 변경하지 않았습니다.");
        return result;
      }
      const saved = await saveFunction(customerId, visitIdToSave, {
        ...buildCareRecordContentPayload(draftToSave, finalStatus),
        expectedRevision: Number(baselineRecord?.revision ?? 0),
        ...(fence && !fence.localOperation ? { editFence: fence } : {}),
      });
      if (!saved) throw new Error("저장 결과를 확인하지 못했습니다.");
      setBaselineRecord(saved);
      baselineRemoteSignatureRef.current = careRecordRemoteSignature(saved);
      baselineRemoteVersionRef.current = careRecordRemoteVersion(saved);
      if (shouldReplaceCareDraftAfterSave({
        savedDraftSignature: draftToSaveSignature,
        currentDraftSignature: careDraftSignature(draftRef.current),
      })) {
        const next = makeCareDraft(saved);
        draftRef.current = next;
        setDraft(next);
        setPendingRemoteCareRefresh(false);
      }
      setValidationErrors({});
      setSaveState({ kind: "success", status: finalStatus, savedAt: saved.updatedAt });
      notify(finalStatus === "complete" ? "관리 기록을 이 기기에 저장했습니다." : "관리 기록 초안을 이 기기에 저장했습니다.");
      // Retain the separate draft until the PC acknowledges the saved version.
      if (editing.enabled && fence?.localOperation) {
        await editing.saved(draftToSave);
      } else if (editing.enabled) {
        try {
          const latest = await editSessions.synchronize({ customerId, recordKind: "careRecord", recordId: `CARE-${visitIdToSave}` });
          if (latest.ack.ready) await editing.saved(draftToSave);
          else notify("기기 저장 완료 · PC 반영 대기. 별도 초안도 유지합니다.");
        } catch { notify("기기 저장 완료 · PC 연결 후 반영합니다. 별도 초안은 유지합니다."); }
      }
      return saved;
    } catch (error) {
      setSaveState({
        kind: "error",
        detail: error instanceof Error && error.message ? error.message : "알 수 없는 저장 오류가 발생했습니다.",
      });
      return false;
    } finally {
      savingRef.current = false;
    }
  };

  const retrySave = () => persistRecord(lastSaveIntent === "complete" ? "complete" : lastSaveIntent === "edit-complete" ? "edit-complete" : "draft");

  const changeLayout = async (layout) => {
    try {
      await setHistoryLayout(layout);
    } catch (error) {
      notify(error?.message ?? "고객 이력 보기 설정을 저장하지 못했습니다.");
    }
  };

  const selectedCareProgramIds = new Set(draft.performedCareItems.map((item) => item.programId));
  const careProgramChoices = [
    ...activePrograms,
    ...draft.performedCareItems
      .filter((item) => !activePrograms.some((program) => normalizeId(program.id) === item.programId))
      .map((item) => ({ id: item.programId, name: item.nameSnapshot || "과거 프로그램", duration: item.durationSnapshot, category: "과거 기록", active: false })),
  ];
  const careProgramsByCategory = careProgramChoices.reduce((groups, program) => {
    const category = program.category || "기타";
    if (!groups[category]) groups[category] = [];
    groups[category].push(program);
    return groups;
  }, {});
  const recommendationChoices = [
    ...activePrograms,
    ...draft.recommendedProgramIds
      .filter((id) => !activePrograms.some((program) => normalizeId(program.id) === id))
      .map((id) => ({ id, name: "현재 프로그램 목록에서 제거됨", category: "과거 기록", active: false })),
  ];
  const selectedStaff = selectedEntry
    ? getCareRecordStaffPresentation({ careRecord: selectedEntry.careRecord, visit: selectedEntry.visit, staffLookup })
    : null;
  const customerEpisodes = useMemo(() => getCustomerEpisodes(customerId, careEpisodes, episodesByCustomerId), [customerId, careEpisodes, episodesByCustomerId]);
  const overviewEpisode = customerEpisodes.find((episode) => episode.status === "active") ?? customerEpisodes[0] ?? null;
  const overviewEpisodeEvents = useMemo(() => overviewEpisode ? getEpisodeEvents(overviewEpisode.id, careEpisodeEvents, episodeEventsByEpisodeId) : [], [overviewEpisode, careEpisodeEvents, episodeEventsByEpisodeId]);
  const overviewEpisodeSummary = useMemo(() => episodePresentation({ episode: overviewEpisode, events: overviewEpisodeEvents, visits, returnCheckIns }), [overviewEpisode, overviewEpisodeEvents, visits, returnCheckIns]);
  const customerSharedNotes = useMemo(() => getCustomerSharedNotes(customerId, sharedNotes, sharedNotesByCustomerId), [customerId, sharedNotes, sharedNotesByCustomerId]);
  const activeSharedNotes = customerSharedNotes.filter((note) => note.status === "active");
  const pinnedSharedNotes = customerSharedNotes.filter((note) => note.status === "active" && note.pinned);

  if (!customer) {
    return (
      <div className="workspace-page records-page-v3">
        <header className="page-header compact-page-header semantic-only"><div className="page-heading-copy"><span className="eyebrow">CARE HISTORY</span><h1>고객 이력</h1><p>실제 방문별 관리 내용과 고객 반응을 기록합니다.</p></div></header>
        <HistoryEmptyState customerSelected={false} onStartIntake={onStartIntake} />
      </div>
    );
  }

  return (
    <div className={`workspace-page records-page-v3${selectedEntry ? " has-selected-history" : ""}`}>
      {restrictedSelection && <p role="status">선택 기록의 활용이 중단되었습니다. 보관한 작성 중 원문은 유지되며 일반 상담에서는 표시하지 않습니다. 다른 방문 또는 새 관리는 계속할 수 있습니다.</p>}
      {saveState.kind === "saving" && <div className="history-saving-lock" role="status"><span className="history-loading-dot" /><strong>관리 기록을 이 기기에 저장하는 중입니다.</strong></div>}
      <header className="page-header compact-page-header history-page-header">
        <div className="page-heading-copy"><span className="eyebrow">CARE HISTORY</span><h1>고객 이력</h1><p>{customer.name} 고객의 실제 방문과 관리 기록입니다.</p></div>
        <div className="page-actions history-page-actions">
          <span className="page-context-chip"><UserCircle size={17} /> {customer.name}</span>
          <div className="history-layout-switch" aria-label="고객 이력 보기 방식">
            <button type="button" aria-pressed={split} className={split ? "active" : ""} onClick={() => changeLayout("split")}>관리 전·후 분리</button>
            <button type="button" aria-pressed={!split} className={!split ? "active" : ""} onClick={() => changeLayout("combined")}>통합 기록</button>
          </div>
          <button className="secondary-button compact" type="button" onClick={() => setComparisonOpen((current) => !current)} disabled={!canCompare} title={!canCompare ? "같은 방문의 차팅이 연결된 완료 상태의 최초·최종 평가가 모두 필요합니다." : undefined}>
            <ListChecks size={18} /> 최초·최종 비교
          </button>
          <button className="primary-button compact" type="button" onClick={onStartIntake} disabled={typeof onStartIntake !== "function" || saveState.kind === "saving"}>
            <Plus size={18} /> 새 방문 문진
          </button>
        </div>
      </header>

      <div className={`return-records-overview${expandedOverview ? " expanded" : ""}`}>
        <div className="return-overview-triggers" aria-label="고객 부가 이력">
          <button
            className={`return-overview-trigger episode${expandedOverview === "episodes" ? " active" : ""}`}
            type="button"
            aria-expanded={expandedOverview === "episodes"}
            aria-controls="records-care-episodes"
            onClick={() => setExpandedOverview((current) => current === "episodes" ? null : "episodes")}
          >
            <ListChecks size={20} aria-hidden="true" />
            <span><strong>관리주기</strong><small>{overviewEpisodeSummary.statusLabel} · {overviewEpisodeSummary.visitCount}회 방문{customerEpisodes.length > 1 ? ` · 총 ${customerEpisodes.length}주기` : ""}</small></span>
            <CaretDown size={18} className={expandedOverview === "episodes" ? "open" : ""} aria-hidden="true" />
          </button>
          <button
            className={`return-overview-trigger notes${expandedOverview === "notes" ? " active" : ""}`}
            type="button"
            aria-expanded={expandedOverview === "notes"}
            aria-controls="records-shared-notes"
            onClick={() => setExpandedOverview((current) => current === "notes" ? null : "notes")}
          >
            <NotePencil size={20} aria-hidden="true" />
            <span><strong>전 직원 공유메모</strong><small>활성 {activeSharedNotes.length} · 고정 {pinnedSharedNotes.length}</small></span>
            <CaretDown size={18} className={expandedOverview === "notes" ? "open" : ""} aria-hidden="true" />
          </button>
        </div>
        <div className="return-overview-panel" id="records-care-episodes" hidden={expandedOverview !== "episodes"}>
          <CareEpisodePanel
            key={`episodes-${customerId}`}
            customer={customer}
            visits={visits}
            careEpisodes={careEpisodes}
            careEpisodeEvents={careEpisodeEvents}
            returnCheckIns={returnCheckIns}
            episodesByCustomerId={episodesByCustomerId}
            episodeEventsByEpisodeId={episodeEventsByEpisodeId}
            completeCareEpisode={completeCareEpisode}
            actor={recordsActor}
            storageReady={storageReady}
            storageError={storageError}
            pendingSync={pendingSync}
            onDirtyChange={setEpisodePanelDirty}
            notify={notify}
          />
        </div>
        <div className="return-overview-panel" id="records-shared-notes" hidden={expandedOverview !== "notes"}>
          <SharedNotesPanel
            key={`notes-${customerId}`}
            customer={customer}
            visits={visits}
            sharedNotes={sharedNotes}
            sharedNoteEvents={sharedNoteEvents}
            sharedNotesByCustomerId={sharedNotesByCustomerId}
            sharedNoteEventsByNoteId={sharedNoteEventsByNoteId}
            mutateSharedNote={mutateSharedNote}
            actor={recordsActor}
            selectedVisitId={selectedVisitId}
            storageReady={storageReady}
            storageError={storageError}
            pendingSync={pendingSync}
            onDirtyChange={setSharedNotesDirty}
            notify={notify}
          />
        </div>
      </div>

      {!storageConnected && !storageError && (
        <div className="history-connection-note" role="status">
          <WarningCircle size={19} />
          <div><strong>{storagePreparing ? "기기 저장소를 준비하고 있습니다." : "기록 저장 연결을 준비하고 있습니다."}</strong><span>{storagePreparing ? "준비가 끝나면 실제 방문 이력과 저장 기능을 사용할 수 있습니다." : "현재 이력은 확인할 수 있지만 초안 저장과 완료 저장은 연결 후 사용할 수 있습니다."}</span></div>
        </div>
      )}

      {comparisonOpen && canCompare && <AssessmentComparison candidates={assessmentCandidates} onClose={() => setComparisonOpen(false)} onOpenChart={onOpenChart} />}

      {storageError ? (
        <section className="history-load-error" role="alert">
          <WarningCircle size={30} />
          <h2>기록을 불러오지 못했습니다</h2>
          <p>{storageError?.message ?? "기기 저장소를 열지 못했습니다. 입력 장치와 브라우저 저장소 상태를 확인해주세요."}</p>
          <button className="secondary-button" type="button" onClick={() => window.location.reload()}>다시 불러오기</button>
        </section>
      ) : storagePreparing ? (
        <section className="history-loading-state" role="status"><span className="history-loading-dot" /><strong>방문 기록을 불러오는 중입니다.</strong></section>
      ) : timeline.length === 0 ? (
        <HistoryEmptyState customerSelected onStartIntake={onStartIntake} />
      ) : (
        <div className={`history-workspace${selectedEntry ? " has-editor" : ""}`}>
          <section className="history-list-panel" aria-label={`${customer.name} 고객 방문 이력`}>
            <div className="history-list-heading">
              <div><strong>{timeline.length}회의 실제 방문</strong><span>최신 방문부터 표시합니다.</span></div>
              {dirty && <span className="history-dirty-badge">저장되지 않은 변경사항</span>}
              {!dirty && pendingRemoteCareRefresh && <span className="history-dirty-badge">PC 변경 반영 대기</span>}
            </div>
            {split ? (
              <div className="history-split-list" role="list">
                {timeline.map((entry, index) => <CompactVisitRow key={entry.visit.id} entry={entry} index={index} variant="split" selected={selectedVisitId === entry.visit.id} onOpen={openEntry} disabled={saveState.kind === "saving"} staffLookup={staffLookup} />)}
              </div>
            ) : (
              <ol className="history-combined-list">
                {timeline.map((entry, index) => <CompactVisitRow key={entry.visit.id} entry={entry} index={index} variant="combined" selected={selectedVisitId === entry.visit.id} onOpen={openEntry} disabled={saveState.kind === "saving"} staffLookup={staffLookup} />)}
              </ol>
            )}
          </section>

          {selectedEntry && (
            <aside className="history-editor" ref={editorRef} aria-label={`${formatVisitDate(selectedEntry.visit.date)} 관리 기록 편집`}>
              <header className="history-editor-header">
                <div>
                  <span>{formatVisitDate(selectedEntry.visit.date)} · {selectedEntry.roundLabel}</span>
                  <h2>{completedRecord ? "완료 기록 보완" : selectedEntry.careRecord ? "관리 기록 초안" : "빠른 기록 시작"}</h2>
                  <p>책임 담당 {selectedStaff?.responsibleLabel ?? "미지정"}{selectedStaff?.lastEditedLabel && <small> · 최근 보완: {selectedStaff.lastEditedLabel}</small>}</p>
                </div>
                <button type="button" onClick={closeEditor} disabled={saveState.kind === "saving"} aria-label="편집 닫기"><X size={21} /></button>
              </header>

              <div className="history-editor-body">
                <AppointmentVisitNotice selection={selectedEntry.visit.appointmentLink} />
                <RecordEditBar editing={{ ...editing, busy: editing.busy || saveState.kind === "saving" }} onHandoff={() => careDraftDirty ? persistRecord(completedRecord ? "edit-complete" : "draft") : Promise.resolve({ unchanged: true })} />
                {selectedEntry.intake?.form?.consultationSnapshot?.questions?.length > 0 && <details className="record-read-details"><summary>방문 당시 상담 답변 보기</summary><dl>{selectedEntry.intake.form.consultationSnapshot.questions.map((question) => <div key={question.id}><dt>{question.label}</dt><dd>{question.answerLabels?.join(" · ") || (Array.isArray(question.answer) ? question.answer.join(" · ") : String(question.answer ?? "")) || "미입력"}</dd></div>)}</dl></details>}
                {!editing.editable && <details className="record-read-details"><summary>전후 메모 보기</summary><dl>{[["관리 전", draft.beforeNote], ["고객 반응", draft.responseNote], ["다음 방문", draft.nextVisitNote], ["전후·과정", draft.beforeAfterNote]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "입력 없음"}</dd></div>)}</dl></details>}
                <fieldset className="record-edit-fields" disabled={!editing.editable || saveState.kind === "saving"}>
                {pinnedSharedNotes.length > 0 && (
                  <section className="history-shared-note-strip" aria-label="고정된 전 직원 공유메모">
                    <header><strong>고정 공유메모</strong><span>전 직원 확인 · 고객에게 표시하지 않음</span></header>
                    <div>{pinnedSharedNotes.slice(0, 4).map((note) => <article className={note.category} key={note.id}><span>{note.category === "precaution" ? "주의·금기" : note.category === "care-response" ? "관리 반응" : note.category === "rapport-preference" ? "응대 선호" : "프로그램 맥락"}</span><p>{note.text}</p></article>)}</div>
                  </section>
                )}
                <section className="history-special-note-section" aria-labelledby="history-special-note-title">
                  <div>
                    <NotePencil size={19} aria-hidden="true" />
                    <span><strong id="history-special-note-title">회차 특이사항</strong><small>이 방문 기록에만 저장 · 목록에서 바로 확인</small></span>
                  </div>
                  <textarea
                    aria-labelledby="history-special-note-title"
                    value={draft.specialNote ?? ""}
                    onChange={(event) => mutateDraft((current) => ({ ...current, specialNote: event.target.value }))}
                    placeholder="프로그램 진행, 고객 반응, 라포 형성 등 이번 회차에서 함께 확인할 사항"
                    rows="2"
                  />
                </section>
                {selectedIntakeSummary && (
                  <section className="history-consultation-summary" aria-label="방문 상담 요약">
                    <ClipboardText size={18} aria-hidden="true" />
                    <div><strong>상담 요약</strong><p>{selectedIntakeSummary}</p></div>
                  </section>
                )}
                <section className="history-editor-section" ref={programSectionRef} tabIndex="-1" aria-labelledby="history-care-program-title">
                  <div className="history-section-heading"><span>1</span><div><h3 id="history-care-program-title">진행한 프로그램</h3><p>한 개 이상 선택 · 선택 시 현재 이름과 시간을 기록에 보존합니다.</p></div></div>
                  {careProgramChoices.length === 0 ? <p className="history-section-empty">선택 가능한 프로그램이 없습니다. 프로그램 설정에서 먼저 등록해주세요.</p> : Object.entries(careProgramsByCategory).map(([category, categoryPrograms]) => (
                    <div className="history-program-group" key={category}>
                      <strong>{category}</strong>
                      <div className="history-program-grid">
                        {categoryPrograms.map((program) => {
                          const id = normalizeId(program.id);
                          const selected = selectedCareProgramIds.has(id);
                          return (
                            <button key={id} type="button" className={selected ? "selected" : ""} aria-pressed={selected} onClick={() => mutateDraft((current) => togglePerformedProgram(current, program), "performedCareItems")}>
                              <span>{program.name}</span><small>{durationLabel(program.duration)}</small>{selected && <Check size={17} weight="bold" />}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                  {validationErrors.performedCareItems && <p className="history-field-error" role="alert">{validationErrors.performedCareItems}</p>}
                </section>

                <section className="history-editor-section" ref={responseSectionRef} tabIndex="-1" aria-labelledby="history-response-title">
                  <div className="history-section-heading"><span>2</span><div><h3 id="history-response-title">관리 직후 고객 반응</h3><p>효과 판정이 아닌 고객이 표현한 주관적 반응입니다.</p></div></div>
                  <div className="history-response-grid">
                    {RESPONSE_OPTIONS.map((option) => <button key={option.value} type="button" aria-pressed={draft.responseLevel === option.value} className={draft.responseLevel === option.value ? "selected" : ""} onClick={() => mutateDraft((current) => setResponseLevel(current, option.value), "response")}><strong>{option.value}</strong><span>{option.label}</span>{draft.responseLevel === option.value && <Check size={16} weight="bold" />}</button>)}
                  </div>
                  <button className={`history-not-checked${draft.responseTags.includes("not_checked") ? " selected" : ""}`} type="button" aria-pressed={draft.responseTags.includes("not_checked")} onClick={() => mutateDraft((current) => toggleResponseTag(current, "not_checked"), "response")}>
                    <CheckCircle size={19} weight={draft.responseTags.includes("not_checked") ? "fill" : "regular"} /> 반응 확인 못함
                  </button>
                  <div className="history-tag-area">
                    <strong>반응 태그 <small>선택 입력 · 복수 선택</small></strong>
                    <div className="history-tag-grid">
                      {RESPONSE_TAG_OPTIONS.map((option) => <button key={option.id} type="button" className={draft.responseTags.includes(option.id) ? "selected" : ""} aria-pressed={draft.responseTags.includes(option.id)} onClick={() => mutateDraft((current) => toggleResponseTag(current, option.id), "response", "responseNote")}>{option.label}</button>)}
                    </div>
                  </div>
                  {validationErrors.response && <p className="history-field-error" role="alert">{validationErrors.response}</p>}
                </section>

                <section className="history-editor-section history-optional-section" aria-labelledby="history-optional-title">
                  <div className="history-section-heading"><span>3</span><div><h3 id="history-optional-title">추천 프로그램·평가 구분</h3><p>필요한 경우만 선택하며 이 화면에서는 가격을 표시하지 않습니다.</p></div></div>
                  <div className="history-subsection">
                    <strong>추천 프로그램 <small>복수 선택</small></strong>
                    {recommendationChoices.length ? <div className="history-recommendation-grid">{recommendationChoices.map((program) => {
                      const id = normalizeId(program.id);
                      const selected = draft.recommendedProgramIds.includes(id);
                      return <button key={id} type="button" className={selected ? "selected" : ""} aria-pressed={selected} onClick={() => mutateDraft((current) => toggleRecommendedProgram(current, id))}>{program.name}{selected && <Check size={15} weight="bold" />}</button>;
                    })}</div> : <p className="history-section-empty">추천할 수 있는 활성 프로그램이 없습니다.</p>}
                  </div>
                  <div className="history-subsection">
                    <strong>평가 구분 <small>하나만 선택</small></strong>
                    {selectedEntry.roundLabel === "첫 방문" && <p className="history-assessment-hint">첫 방문은 최초 평가를 권장하지만 자동으로 지정하지 않습니다.</p>}
                    <div className="history-assessment-options">
                      {ASSESSMENT_OPTIONS.map((option) => <button key={option.id} type="button" className={draft.assessmentType === option.id ? "selected" : ""} aria-pressed={draft.assessmentType === option.id} onClick={() => mutateDraft((current) => ({ ...current, assessmentType: option.id }))}>{option.label}{draft.assessmentType === option.id && <Check size={15} weight="bold" />}</button>)}
                    </div>
                    <div className={`history-editor-chart-status${selectedEntry.chartSession ? " connected" : ""}`}>
                      <ChartLine size={19} />
                      <span>{selectedEntry.chartSession ? "같은 방문의 실제 차팅이 연결되어 있습니다." : draft.assessmentType === "none" ? "차팅 없음" : "평가 차팅 없음"}</span>
                      {selectedEntry.chartSession && <button type="button" onClick={() => onOpenChart?.(selectedEntry.visit.id)} disabled={typeof onOpenChart !== "function"}>차팅 보기</button>}
                    </div>
                  </div>
                </section>

                <section className="history-notes-section" aria-labelledby="history-notes-title">
                  <button className="history-notes-toggle" type="button" aria-expanded={notesOpen} onClick={() => setNotesOpen((current) => !current)}>
                    <span><NotePencil size={19} /><strong id="history-notes-title">메모 추가</strong><small>PC에서 보완 가능</small></span><CaretDown size={19} className={notesOpen ? "open" : ""} />
                  </button>
                  {notesOpen && (
                    <div className={`history-notes-grid ${split ? "split" : "combined"}`}>
                      <label><span>관리 전 확인</span><textarea value={draft.beforeNote} onChange={(event) => mutateDraft((current) => ({ ...current, beforeNote: event.target.value }))} placeholder="관리 전 고객 상태와 요청사항" /></label>
                      <label><span>관리 후 고객 표현</span><textarea ref={responseNoteRef} value={draft.responseNote} onChange={(event) => mutateDraft((current) => ({ ...current, responseNote: event.target.value }), "response", "responseNote")} placeholder="선택형 반응을 보완하는 고객 표현" />{validationErrors.responseNote && <small className="history-field-error" role="alert">{validationErrors.responseNote}</small>}</label>
                      <label><span>다음 방문 확인</span><textarea value={draft.nextVisitNote} onChange={(event) => mutateDraft((current) => ({ ...current, nextVisitNote: event.target.value }))} placeholder="다음 방문에서 확인할 사항" /></label>
                      <label><span>전후·과정 메모</span><textarea value={draft.beforeAfterNote} onChange={(event) => mutateDraft((current) => ({ ...current, beforeAfterNote: event.target.value }))} placeholder="여러 회차 변화와 프로그램 제안 전제" /></label>
                    </div>
                  )}
                </section>
                </fieldset>
              </div>

              <footer className="history-save-footer">
                <div className="history-save-state" aria-live="polite">
                  {restrictedSelection && <p role="status">선택 기록의 활용이 중단되었습니다. 보관한 작성 중 원문은 유지되며 일반 상담에서는 표시하지 않습니다. 다른 방문 또는 새 관리는 계속할 수 있습니다.</p>}
      {saveState.kind === "saving" && <span role="status">저장 중…</span>}
                  {saveState.kind === "local-draft" && <span role="status">별도 초안 기기 보관 완료 · PC 반영 전</span>}
                  {saveState.kind !== "saving" && dirty && <span className="dirty">저장되지 않은 변경사항</span>}
                  {saveState.kind !== "saving" && !dirty && pendingRemoteCareRefresh && <span className="connection" role="status">PC 변경을 확인했습니다. 편집 상태가 안정되면 반영합니다.</span>}
                  {saveState.kind === "success" && !dirty && <span className="success" role="status"><CheckCircle size={17} weight="fill" /><strong>{saveState.status === "complete" ? "관리 기록을 완료했습니다" : "이 기기에 초안을 저장했습니다"}</strong><small>이 기기에 저장됨 · {formatSavedAt(saveState.savedAt)}{Number(pendingSync) > 0 ? ` · PC 동기화 ${pendingSync}건 대기` : ""}</small></span>}
                  {saveState.kind === "error" && <span className="error" role="alert"><WarningCircle size={17} /><strong>저장하지 못했습니다. 입력 내용은 유지됩니다.</strong><small>{saveState.detail}</small><button type="button" onClick={retrySave}>다시 시도</button></span>}
                  {!storageConnected && saveState.kind !== "error" && <span className="connection">{storageError ? "기기 저장소 오류를 확인해주세요." : "기기 저장소 연결을 준비하고 있습니다."}</span>}
                </div>
                <div className="history-save-actions">
                  <button className="secondary-button" type="button" onClick={closeEditor} disabled={saveState.kind === "saving"}>이력으로 돌아가기</button>
                  {!completedRecord && <button className="secondary-button" type="button" onClick={() => persistRecord("draft")} disabled={!editing.editable || saveState.kind === "saving" || !storageConnected || typeof upsertCareRecord !== "function"}><FloppyDisk size={18} /> 초안 저장</button>}
                  <button className="primary-button" type="button" onClick={() => persistRecord(completedRecord ? "edit-complete" : "complete")} disabled={!editing.editable || saveState.kind === "saving" || !storageConnected || (completedRecord ? typeof upsertCareRecord !== "function" : typeof completeCareRecord !== "function")}>
                    {restrictedSelection && <p role="status">선택 기록의 활용이 중단되었습니다. 보관한 작성 중 원문은 유지되며 일반 상담에서는 표시하지 않습니다. 다른 방문 또는 새 관리는 계속할 수 있습니다.</p>}
      {saveState.kind === "saving" ? "저장 중…" : completedRecord ? "수정 저장" : "기록 완료"}
                  </button>
                </div>
              </footer>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
