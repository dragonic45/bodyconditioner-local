import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  CalendarBlank,
  Check,
  CheckCircle,
  ClockCounterClockwise,
  FloppyDisk,
  Info,
  Microphone,
  NotePencil,
  Plus,
  PushPin,
  Sparkle,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { VoiceDock } from "./VoiceDock.jsx";
import { AppointmentVisitNotice } from "./appointments/IntakeAppointmentPicker.jsx";
import {
  EPISODE_COMPLETE_REASONS,
  RETURN_BODY_AREAS,
  RETURN_GOALS,
  RETURN_OVERRIDE_REASONS,
  RETURN_PRECAUTION_STATES,
  RETURN_PRECAUTION_TAGS,
  buildCandidateCareDraft,
  buildMinimalReturnIntakeForm,
  buildReturnCommitInput,
  buildReturnCustomerContext,
  episodePresentation,
  formatReturnElapsedLabel,
  formatReturnElapsedSummary,
  formatReturnDate,
  getReturnRecommendation,
  isReturnVisitDirty,
  makeReturnVisitState,
  makeUiIntentId,
  normalizeProgramCandidates,
  returnOptionLabel,
  returnVisitReducer,
  sharedNoteCategoryLabel,
  validateReturnVisitDraft,
} from "./returnCycleUi.js";

const noop = () => {};

function ChipGroup({ options, selected, onToggle, label, disabled = false, single = false }) {
  const values = Array.isArray(selected) ? selected : [];
  return (
    <div className="return-chip-grid" role={single ? "radiogroup" : "group"} aria-label={label}>
      {options.map((option) => {
        const active = single ? selected === option.id : values.includes(option.id);
        return (
          <button
            key={option.id}
            type="button"
            className={active ? "selected" : ""}
            aria-pressed={active}
            onClick={() => onToggle(option.id)}
            disabled={disabled}
          >
            {active && <Check size={16} weight="bold" />}
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function ReturnError({ children }) {
  return children ? <p className="return-field-error" role="alert">{children}</p> : null;
}

function ContextHeader({ customer, context }) {
  const phoneDigits = String(customer?.phoneNormalized ?? customer?.phone ?? "").replace(/\D/g, "");
  const phoneTail = phoneDigits.slice(-4) || "번호 미입력";
  const episode = context.previousEpisode;
  const presentation = episodePresentation({
    episode,
    events: context.previousEvents,
    visits: context.customerVisits,
  });
  return (
    <section className="return-context-card" aria-label={`${customer.name} 고객 재방문 요약`}>
      <div className="return-customer-identity">
        <span className="return-avatar">{String(customer.name || "고객").slice(0, 1)}</span>
        <div>
          <span>재방문 고객 · 휴대번호 끝 {phoneTail}</span>
          <h1 tabIndex={-1}>{customer.name}</h1>
          <p>{context.lastVisit ? `마지막 방문 ${formatReturnDate(context.lastVisit.date)} · ${formatReturnElapsedLabel(context.elapsedDays)}` : "저장된 방문일이 없습니다"}</p>
        </div>
      </div>
      <div className="return-context-metrics">
        <article className={`return-cycle-state ${presentation.tone}`}>
          <span>직전 관리주기</span>
          <strong>{presentation.statusLabel}</strong>
          <small>{episode ? `${formatReturnDate(episode.startedAt)} 시작 · ${presentation.visitCount}회 방문` : "첫 관리주기를 시작합니다"}</small>
        </article>
        <article>
          <span>직전 목표·부위</span>
          <strong>{episode ? [...(episode.goals ?? []), ...(episode.bodyAreas ?? [])].map((value) => (
            returnOptionLabel([...RETURN_GOALS, ...RETURN_BODY_AREAS], value)
          )).join(" · ") || "기록 없음" : "관리주기 없음"}</strong>
          <small>{episode?.completedAt ? `완료 ${formatReturnDate(episode.completedAt)}` : episode?.reopenedAt ? `재개 ${formatReturnDate(episode.reopenedAt)}` : "현재 상태를 자동 변경하지 않습니다"}</small>
        </article>
      </div>
      <div className="return-pinned-notes">
        <div><PushPin size={17} weight="fill" /><strong>고정된 주의·공유메모</strong></div>
        {context.pinnedNotes.length ? (
          <ul>{context.pinnedNotes.slice(0, 4).map((note) => <li key={note.id}><span>{sharedNoteCategoryLabel(note.category)}</span>{note.text}</li>)}</ul>
        ) : <p>고정된 공유메모가 없습니다.</p>}
      </div>
    </section>
  );
}

function RecommendationCard({ recommendation, selectedAction, previousEpisode, onSelect, disabled }) {
  const recommendationLabel = recommendation.recommendation === "resume"
    ? "이전 관리주기 재개 추천"
    : recommendation.recommendation === "new"
      ? "새 관리주기 시작 추천"
      : "관리사 판단 필요";
  const thresholdDays = typeof recommendation.thresholdDays === "number" && Number.isFinite(recommendation.thresholdDays)
    ? recommendation.thresholdDays
    : 90;
  const elapsedSummary = formatReturnElapsedSummary(recommendation.elapsedDays, thresholdDays);
  return (
    <section className={`return-recommendation-card ${recommendation.recommendation}`}>
      <header>
        <span><Sparkle size={18} weight="fill" /> 관리주기 추천</span>
        <strong>{recommendationLabel}</strong>
        <small>적용 기준 {thresholdDays}일 · {elapsedSummary}</small>
      </header>
      <ul>{recommendation.reasons.map((reason) => <li key={reason.code}><Info size={16} />{reason.message}</li>)}</ul>
      <p>추천은 자동 선택이나 자동 완료가 아닙니다. 관리사가 아래 두 동작 중 하나를 직접 선택합니다.</p>
      <div className="return-cycle-actions" role="group" aria-label="관리주기 선택">
        {previousEpisode && (
          <button type="button" className={selectedAction === "resume" ? "selected" : ""} aria-pressed={selectedAction === "resume"} onClick={() => onSelect("resume")} disabled={disabled}>
            <ClockCounterClockwise size={21} />
            <span><strong>{previousEpisode.status === "complete" ? "완료 주기 재개" : "이전 주기 재개"}</strong><small>기존 시작·완료 이력을 그대로 유지</small></span>
            {selectedAction === "resume" && <CheckCircle size={21} weight="fill" />}
          </button>
        )}
        <button type="button" className={selectedAction === "new" ? "selected" : ""} aria-pressed={selectedAction === "new"} onClick={() => onSelect("new")} disabled={disabled}>
          <Plus size={21} />
          <span><strong>{previousEpisode ? "새 관리주기 시작" : "첫 관리주기 시작"}</strong><small>새 최초평가·차팅을 별도로 시작</small></span>
          {selectedAction === "new" && <CheckCircle size={21} weight="fill" />}
        </button>
      </div>
    </section>
  );
}

function CycleConfirmation({ type, context, onCancel, onConfirm }) {
  if (!type) return null;
  const resume = type === "resume-completed";
  const episode = resume ? context.previousEpisode : context.activeEpisode;
  return (
    <div className="return-modal-backdrop" role="presentation" onMouseDown={onCancel}>
      <section className="return-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="return-cycle-confirm-title" onMouseDown={(event) => event.stopPropagation()}>
        <button type="button" className="return-modal-close" onClick={onCancel} aria-label="확인창 닫기"><X size={20} /></button>
        <span className="return-modal-icon"><WarningCircle size={28} weight="fill" /></span>
        <h2 id="return-cycle-confirm-title">{resume ? "완료된 관리주기를 재개할까요?" : "진행 중 주기를 완료하고 새로 시작할까요?"}</h2>
        <p>{resume ? "과거 완료일과 완료 이벤트는 수정하지 않고 ‘완료 후 재개’ 이벤트를 추가합니다." : "현재 주기를 몰래 닫지 않습니다. 확인하면 완료 이벤트와 새 주기 시작을 한 번의 저장으로 처리합니다."}</p>
        <dl>
          <div><dt>시작일</dt><dd>{formatReturnDate(episode?.startedAt)}</dd></div>
          <div><dt>{resume ? "완료일" : "현재 상태"}</dt><dd>{resume ? formatReturnDate(episode?.completedAt) : "진행 중"}</dd></div>
          <div><dt>당시 목표·부위</dt><dd>{[...(episode?.goals ?? []), ...(episode?.bodyAreas ?? [])].map((value) => returnOptionLabel([...RETURN_GOALS, ...RETURN_BODY_AREAS], value)).join(" · ") || "기록 없음"}</dd></div>
          <div><dt>연결 방문</dt><dd>{context.customerVisits.filter((visit) => visit.episodeId === episode?.id).length}회</dd></div>
        </dl>
        <div className="return-modal-actions">
          <button type="button" className="secondary-button" onClick={onCancel}>취소</button>
          <button type="button" className="primary-button" onClick={onConfirm}>{resume ? "완료 이력을 유지하고 재개" : "현재 주기 완료 후 새 주기 시작"}</button>
        </div>
      </section>
    </div>
  );
}

export function ReturnVisitFlow({
  customer,
  visits = [],
  careEpisodes = [],
  careEpisodeEvents = [],
  sharedNotes = [],
  episodesByCustomerId = null,
  episodeEventsByEpisodeId = null,
  sharedNotesByCustomerId = null,
  programs = [],
  getPreviousProgramCandidates = null,
  recommendReturnCycle = null,
  onCreateReturnVisit = null,
  appointmentSelection = null,
  onChooseAppointment = null,
  commitReturnVisitCycle = null,
  upsertCareRecord = null,
  actor = null,
  longAbsenceDays = 90,
  pendingSync = 0,
  storageReady = true,
  storageError = null,
  voice,
  voiceScope = null,
  onCompleted = noop,
  onCancel = noop,
  onDirtyChange = null,
}) {
  const [state, dispatch] = useReducer(returnVisitReducer, undefined, makeReturnVisitState);
  const [errors, setErrors] = useState({});
  const [candidateState, setCandidateState] = useState({ kind: typeof getPreviousProgramCandidates === "function" ? "loading" : "unavailable", items: [], message: "" });
  const [candidateRetry, setCandidateRetry] = useState(0);
  const [showDirectPrograms, setShowDirectPrograms] = useState(false);
  const [confirmation, setConfirmation] = useState(null);
  const [visitCreated, setVisitCreated] = useState(false);
  const [cycleCommitted, setCycleCommitted] = useState(false);
  const intentRef = useRef(null);
  const createdBundleRef = useRef(null);
  const cycleResultRef = useRef(null);
  const saveSnapshotRef = useRef(null);
  const topErrorRef = useRef(null);
  const dirtyCallbackRef = useRef(onDirtyChange);
  const dirty = isReturnVisitDirty(state);
  const draft = state.draft;

  const context = useMemo(() => buildReturnCustomerContext({
    customer,
    visits,
    careEpisodes,
    careEpisodeEvents,
    sharedNotes,
    episodesByCustomerId,
    episodeEventsByEpisodeId,
    sharedNotesByCustomerId,
  }), [customer, visits, careEpisodes, careEpisodeEvents, sharedNotes, episodesByCustomerId, episodeEventsByEpisodeId, sharedNotesByCustomerId]);

  const recommendationState = useMemo(() => {
    try {
      return { value: getReturnRecommendation(context, draft, recommendReturnCycle, longAbsenceDays), error: null };
    } catch (error) {
      return {
        value: { recommendation: "review", reasons: [{ code: "RECOMMENDATION_ERROR", message: "추천 근거를 계산하지 못해 관리사 판단이 필요합니다." }], thresholdDays: Number(longAbsenceDays) || 90, elapsedDays: context.elapsedDays },
        error: error?.message ?? "관리주기 추천을 계산하지 못했습니다.",
      };
    }
  }, [context, draft.priorityCare.bodyAreaIds, draft.priorityCare.goalIds, recommendReturnCycle, longAbsenceDays]);
  const recommendation = saveSnapshotRef.current?.recommendation ?? recommendationState.value;

  useEffect(() => {
    let cancelled = false;
    if (typeof getPreviousProgramCandidates !== "function") {
      setCandidateState({ kind: "unavailable", items: [], message: "지난 프로그램 조회 연결을 준비하고 있습니다." });
      return undefined;
    }
    setCandidateState((current) => ({ ...current, kind: "loading", message: "" }));
    Promise.resolve()
      .then(() => getPreviousProgramCandidates(customer.id, null))
      .then((items) => {
        if (!cancelled) setCandidateState({ kind: "ready", items: normalizeProgramCandidates(items), message: "" });
      })
      .catch((error) => {
        if (!cancelled) setCandidateState({ kind: "error", items: [], message: error?.message ?? "지난 프로그램을 불러오지 못했습니다." });
      });
    return () => { cancelled = true; };
  }, [customer.id, getPreviousProgramCandidates, candidateRetry]);

  useEffect(() => { dirtyCallbackRef.current = onDirtyChange; }, [onDirtyChange]);
  useEffect(() => { dirtyCallbackRef.current?.(dirty); }, [dirty]);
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

  const directCandidates = useMemo(() => normalizeProgramCandidates(programs
    .filter((program) => program.active !== false && !program.deletedAt)
    .map((program) => ({
      candidateId: `direct-${program.id}`,
      programId: program.id,
      nameSnapshot: program.name,
      categorySnapshot: program.category,
      durationSnapshot: program.duration,
      listPriceSnapshot: program.price,
    }))), [programs]);
  const allCandidates = useMemo(() => {
    const seen = new Set();
    return [...candidateState.items, ...directCandidates].filter((candidate) => {
      if (seen.has(candidate.candidateId)) return false;
      seen.add(candidate.candidateId);
      return true;
    });
  }, [candidateState.items, directCandidates]);

  const clearError = (...keys) => setErrors((current) => {
    const next = { ...current };
    keys.forEach((key) => delete next[key]);
    return next;
  });
  const change = (action, ...errorKeys) => {
    if (cycleCommitted || visitCreated) return;
    intentRef.current = null;
    saveSnapshotRef.current = null;
    dispatch(action);
    clearError(...errorKeys);
  };

  const selectCycleAction = (action) => {
    if (cycleCommitted || visitCreated) return;
    if (action === "resume" && context.previousEpisode?.status === "complete") {
      setConfirmation("resume-completed");
      return;
    }
    if (action === "new" && context.activeEpisode) {
      setConfirmation("new-active");
      return;
    }
    change({ type: "select-action", value: action }, "selectedAction", "completedResumeConfirmed", "completeActiveEpisode", "overrideReasonCode");
  };

  const confirmCycleAction = () => {
    const action = confirmation === "resume-completed" ? "resume" : "new";
    dispatch({ type: "select-action", value: action });
    dispatch({ type: "set-field", field: action === "resume" ? "completedResumeConfirmed" : "completeActiveEpisode", value: true });
    clearError("selectedAction", "completedResumeConfirmed", "completeActiveEpisode", "overrideReasonCode");
    setConfirmation(null);
  };

  const cancel = () => {
    if (state.saveState.kind === "saving") return;
    if (dirty && typeof window.confirm === "function" && !window.confirm("저장하지 않은 재방문 체크인이 있습니다. 버리고 직원 화면으로 돌아갈까요?")) return;
    onCancel?.();
  };

  const connectionReady = storageReady !== false
    && !storageError
    && typeof onCreateReturnVisit === "function"
    && typeof commitReturnVisitCycle === "function"
    && Boolean(actor?.id && actor?.role);

  const save = async () => {
    if (state.saveState.kind === "saving") return;
    const validation = validateReturnVisitDraft(
      saveSnapshotRef.current?.draft ?? draft,
      saveSnapshotRef.current?.recommendation ?? recommendation,
      saveSnapshotRef.current?.context ?? context,
    );
    if (!validation.valid) {
      setErrors(validation.errors);
      window.setTimeout(() => document.querySelector(`[data-return-field="${validation.firstField}"]`)?.focus(), 0);
      return;
    }
    if (!connectionReady) {
      const message = storageError?.message
        ?? (storageReady === false ? "기기 저장소를 준비하고 있습니다." : "재방문 저장 연결 또는 직원 정보가 아직 준비되지 않았습니다.");
      dispatch({ type: "save-failure", message });
      window.setTimeout(() => topErrorRef.current?.focus(), 0);
      return;
    }
    if (draft.selectedProgramCandidateIds.length && typeof upsertCareRecord !== "function") {
      dispatch({ type: "save-failure", message: "선택한 지난 프로그램을 빠른 기록 초안에 저장할 연결이 없습니다." });
      window.setTimeout(() => topErrorRef.current?.focus(), 0);
      return;
    }

    dispatch({ type: "save-start" });
    try {
      if (!saveSnapshotRef.current) {
        saveSnapshotRef.current = {
          draft: JSON.parse(JSON.stringify(draft)),
          recommendation: JSON.parse(JSON.stringify(recommendation)),
          context,
          candidates: JSON.parse(JSON.stringify(allCandidates)),
        };
      }
      const snapshot = saveSnapshotRef.current;
      if (!intentRef.current) intentRef.current = makeUiIntentId("return-visit");
      let bundle = createdBundleRef.current;
      if (!bundle) {
        const intakeForm = buildMinimalReturnIntakeForm(customer, snapshot.draft);
        bundle = await onCreateReturnVisit(intakeForm, { customerId: customer.id, kind: "return-check-in", draft: snapshot.draft });
        if (!bundle?.visit?.id || !bundle?.customer?.id) throw new Error("생성된 재방문과 고객 정보를 확인하지 못했습니다.");
        if (String(bundle.customer.id) !== String(customer.id)) throw new Error("재방문이 선택 고객과 다른 고객에게 연결되었습니다.");
        createdBundleRef.current = bundle;
        setVisitCreated(true);
      }

      let cycleResult = cycleResultRef.current;
      if (!cycleResult) {
        const input = buildReturnCommitInput({ customerId: customer.id, visitId: bundle.visit.id, draft: snapshot.draft, recommendation: snapshot.recommendation, context: snapshot.context, intentId: intentRef.current });
        cycleResult = await commitReturnVisitCycle(input, actor);
        if (!cycleResult?.checkIn || !cycleResult?.episode) throw new Error("저장된 재방문 체크인과 관리주기를 확인하지 못했습니다.");
        cycleResultRef.current = cycleResult;
        setCycleCommitted(true);
      }

      let careRecord = null;
      if (snapshot.draft.selectedProgramCandidateIds.length) {
        const careDraft = buildCandidateCareDraft(snapshot.candidates, snapshot.draft.selectedProgramCandidateIds, actor);
        careRecord = await upsertCareRecord(customer.id, bundle.visit.id, careDraft);
        if (!careRecord) throw new Error("선택한 프로그램의 빠른 기록 초안을 확인하지 못했습니다.");
      }
      dispatch({ type: "save-success", savedAt: cycleResult.checkIn.updatedAt });
      onCompleted?.({ ...bundle, cycle: cycleResult, careRecord, selectedProgramCandidateIds: [...snapshot.draft.selectedProgramCandidateIds] });
    } catch (error) {
      dispatch({ type: "save-failure", message: error?.message ?? "재방문 체크인을 저장하지 못했습니다.", code: error?.code });
      window.setTimeout(() => topErrorRef.current?.focus(), 0);
    }
  };

  return (
    <main className="intake-page return-visit-page">
      <section className="intake-shell return-visit-shell">
        <header className="return-visit-header">
          <div>
            <button type="button" className="return-back-button" onClick={cancel} disabled={state.saveState.kind === "saving"}><ArrowLeft size={19} /> 고객 선택으로</button>
            <span className="wordmark">BODY CONDITIONER</span>
            <small>관리사 재방문 체크인</small>
          </div>
          {voice && <VoiceDock voice={voice} scope={voiceScope} compact />}
        </header>

        <div className="return-visit-body">
          <ContextHeader customer={customer} context={context} />
          <AppointmentVisitNotice selection={appointmentSelection} onChange={onChooseAppointment} disabled={visitCreated || state.saveState.kind === "saving"} />

          {!connectionReady && (
            <div className="return-connection-state" role="status">
              <WarningCircle size={20} />
              <div><strong>{storageError ? "기기 저장소를 확인해주세요." : storageReady === false ? "기기 저장소를 준비하고 있습니다." : "재방문 저장 연결을 준비하고 있습니다."}</strong><span>작성은 가능하며 연결이 준비되기 전에는 저장되지 않습니다.</span></div>
            </div>
          )}

          {state.saveState.kind === "error" && (
            <div className="return-save-error" role="alert" tabIndex="-1" ref={topErrorRef}>
              <WarningCircle size={22} />
              <div><strong>저장하지 못했습니다. 작성한 선택은 그대로 유지됩니다.</strong><span>{state.saveState.message}</span>{cycleCommitted && <small>관리주기와 체크인은 이미 이 기기에 저장되어 프로그램 초안 저장만 다시 시도합니다.</small>}</div>
            </div>
          )}
          {recommendationState.error && <div className="return-save-error compact" role="alert"><Info size={19} /><span>{recommendationState.error}</span></div>}

          <section className="return-form-section" data-return-field="priorityCare" tabIndex="-1">
            <header><span>1</span><div><h2>오늘 우선관리</h2><p>고객과 대화하며 부위와 목표를 하나 이상 선택합니다.</p></div></header>
            <fieldset disabled={cycleCommitted || visitCreated}>
              <legend>우선 부위 <small>복수 선택</small></legend>
              <ChipGroup options={RETURN_BODY_AREAS} selected={draft.priorityCare.bodyAreaIds} onToggle={(value) => change({ type: "toggle-area", value }, "priorityCare", "priorityOther")} label="오늘 우선관리 부위" />
            </fieldset>
            <fieldset disabled={cycleCommitted || visitCreated}>
              <legend>관리 목표 <small>한 부위에 복수 목표 가능</small></legend>
              <ChipGroup options={RETURN_GOALS} selected={draft.priorityCare.goalIds} onToggle={(value) => change({ type: "toggle-goal", value }, "priorityCare", "priorityOther")} label="오늘 관리 목표" />
            </fieldset>
            {(draft.priorityCare.bodyAreaIds.includes("other") || draft.priorityCare.goalIds.includes("other")) && (
              <label className="return-short-note" data-return-field="priorityOther"><span>기타 우선관리 *</span><input value={draft.priorityCare.otherNote} onChange={(event) => change({ type: "set-priority-note", value: event.target.value }, "priorityOther")} placeholder="예: 오른쪽 턱과 목 연결 부위" disabled={cycleCommitted || visitCreated} /></label>
            )}
            <ReturnError>{errors.priorityCare || errors.priorityOther}</ReturnError>
          </section>

          <section className="return-form-section" data-return-field="precautions" tabIndex="-1">
            <header><span>2</span><div><h2>새로운 주의사항</h2><p>이전 고정메모는 참고만 하며 오늘 답으로 자동 복사하지 않습니다. 묻지 않은 알레르기·관리 선호는 미응답으로 남깁니다.</p></div></header>
            <fieldset disabled={cycleCommitted || visitCreated}>
              <legend>오늘 새로 확인된 내용 *</legend>
              <ChipGroup options={RETURN_PRECAUTION_STATES} selected={draft.precautions.state} single onToggle={(value) => change({ type: "set-precaution-state", value }, "precautions", "precautionDetail")} label="새로운 주의사항 상태" />
            </fieldset>
            {["present", "review"].includes(draft.precautions.state) && (
              <div className="return-precaution-detail" data-return-field="precautionDetail" tabIndex="-1">
                <ChipGroup options={RETURN_PRECAUTION_TAGS} selected={draft.precautions.tags} onToggle={(value) => change({ type: "toggle-precaution-tag", value }, "precautionDetail")} label="새로운 주의사항 태그" disabled={cycleCommitted || visitCreated} />
                <label className="return-short-note"><span>짧은 보충 메모 <small>선택 입력</small></span><textarea value={draft.precautions.note} onChange={(event) => change({ type: "set-precaution-note", value: event.target.value }, "precautionDetail")} placeholder="음성 또는 PC에서 나중에 보완할 수 있습니다." disabled={cycleCommitted || visitCreated} /></label>
              </div>
            )}
            <ReturnError>{errors.precautions || errors.precautionDetail}</ReturnError>
          </section>

          <section className="return-form-section return-program-section">
            <header><span>3</span><div><h2>지난 관리 후보</h2><p>지난 방문의 실제 프로그램은 모두 선택 안 됨으로 시작합니다.</p></div></header>
            {candidateState.kind === "loading" && <p className="return-inline-state" role="status"><span className="return-loading-dot" /> 지난 프로그램을 불러오는 중입니다.</p>}
            {candidateState.kind === "unavailable" && <p className="return-inline-state"><Info size={18} /> {candidateState.message}</p>}
            {candidateState.kind === "error" && <div className="return-candidate-error" role="alert"><WarningCircle size={19} /><span><strong>지난 프로그램을 불러오지 못했습니다.</strong>{candidateState.message}</span><button type="button" onClick={() => setCandidateRetry((current) => current + 1)}>다시 시도</button></div>}
            {candidateState.kind === "ready" && candidateState.items.length === 0 && <p className="return-inline-state">지난 방문에서 불러올 프로그램이 없습니다.</p>}
            {candidateState.items.length > 0 && (
              <div className="return-program-candidates" role="group" aria-label="지난 관리 프로그램 후보">
                {candidateState.items.map((candidate) => {
                  const selected = draft.selectedProgramCandidateIds.includes(candidate.candidateId);
                  return <button key={candidate.candidateId} type="button" aria-pressed={selected} className={selected ? "selected" : ""} onClick={() => change({ type: "toggle-candidate", value: candidate.candidateId })} disabled={cycleCommitted || visitCreated}><span><strong>{candidate.nameSnapshot}</strong><small>{candidate.durationSnapshot ? `${candidate.durationSnapshot}분` : "시간 미입력"} · {formatReturnDate(context.customerVisits.find((visit) => visit.id === candidate.sourceVisitId)?.date)}</small></span><span>{selected ? "현재 초안에 담음" : "선택 안 됨"}</span>{selected && <CheckCircle size={20} weight="fill" />}</button>;
                })}
              </div>
            )}
            <button type="button" className="return-direct-program-toggle" aria-expanded={showDirectPrograms} onClick={() => setShowDirectPrograms((current) => !current)}><Plus size={18} /> 프로그램 직접 선택</button>
            {showDirectPrograms && (
              directCandidates.length ? <div className="return-program-candidates direct" role="group" aria-label="프로그램 직접 선택">{directCandidates.map((candidate) => {
                const selected = draft.selectedProgramCandidateIds.includes(candidate.candidateId);
                return <button key={candidate.candidateId} type="button" aria-pressed={selected} className={selected ? "selected" : ""} onClick={() => change({ type: "toggle-candidate", value: candidate.candidateId })} disabled={cycleCommitted || visitCreated}><span><strong>{candidate.nameSnapshot}</strong><small>{candidate.durationSnapshot ? `${candidate.durationSnapshot}분` : "시간 미입력"}</small></span><span>{selected ? "현재 초안에 담음" : "선택 안 됨"}</span>{selected && <CheckCircle size={20} weight="fill" />}</button>;
              })}</div> : <p className="return-inline-state">직접 선택할 활성 프로그램이 없습니다.</p>
            )}
            <p className="return-program-notice"><Info size={16} /> 선택한 항목만 새 방문의 빠른 기록 초안에 저장되며 관리 완료로 처리되지 않습니다.</p>
          </section>

          <section className="return-form-section" data-return-field="selectedAction" tabIndex="-1">
            <header><span>4</span><div><h2>관리주기 선택</h2><p>추천 근거를 확인한 뒤 관리사가 최종 선택합니다.</p></div></header>
            <RecommendationCard recommendation={recommendation} selectedAction={draft.selectedAction} previousEpisode={context.previousEpisode} onSelect={selectCycleAction} disabled={cycleCommitted || visitCreated} />
            <ReturnError>{errors.selectedAction || errors.ownership || errors.completedResumeConfirmed || errors.completeActiveEpisode}</ReturnError>

            {draft.selectedAction && recommendation.recommendation !== "review" && recommendation.recommendation !== draft.selectedAction && (
              <fieldset className="return-override-reason" data-return-field="overrideReasonCode" disabled={cycleCommitted || visitCreated}>
                <legend>추천과 다른 선택 사유 *</legend>
                <ChipGroup options={RETURN_OVERRIDE_REASONS} selected={draft.overrideReasonCode} single onToggle={(value) => change({ type: "set-field", field: "overrideReasonCode", value }, "overrideReasonCode", "overrideReasonNote")} label="추천과 다른 선택 사유" />
                {draft.overrideReasonCode === "other" && <label className="return-short-note" data-return-field="overrideReasonNote"><span>기타 사유 *</span><input value={draft.overrideReasonNote} onChange={(event) => change({ type: "set-field", field: "overrideReasonNote", value: event.target.value }, "overrideReasonNote")} /></label>}
                <ReturnError>{errors.overrideReasonCode || errors.overrideReasonNote}</ReturnError>
              </fieldset>
            )}

            {draft.selectedAction === "resume" && context.previousEpisode?.status === "complete" && (
              <div className="return-explicit-confirm confirmed"><CheckCircle size={20} weight="fill" /><span><strong>완료 이력을 유지하고 재개</strong>완료일을 덮어쓰지 않고 재개 이벤트를 추가합니다.</span></div>
            )}
            {draft.selectedAction === "new" && context.activeEpisode && (
              <div className="return-active-completion">
                <div className="return-explicit-confirm confirmed"><CheckCircle size={20} weight="fill" /><span><strong>진행 중 주기를 완료하고 새 주기 시작</strong>두 상태 변경을 한 번의 주기 저장으로 처리합니다.</span></div>
                <fieldset disabled={cycleCommitted || visitCreated}>
                  <legend>현재 주기 완료 사유</legend>
                  <ChipGroup options={EPISODE_COMPLETE_REASONS} selected={draft.completeReasonCode} single onToggle={(value) => change({ type: "set-field", field: "completeReasonCode", value }, "completeReasonNote")} label="현재 주기 완료 사유" />
                  {draft.completeReasonCode === "other" && <label className="return-short-note" data-return-field="completeReasonNote"><span>기타 완료 사유 *</span><input value={draft.completeReasonNote} onChange={(event) => change({ type: "set-field", field: "completeReasonNote", value: event.target.value }, "completeReasonNote")} /></label>}
                  <ReturnError>{errors.completeReasonNote}</ReturnError>
                </fieldset>
              </div>
            )}
          </section>
        </div>

        <footer className="return-save-footer">
          <div aria-live="polite">
            {state.saveState.kind === "saving" && <span><span className="return-loading-dot" /> 이 기기에 저장 중입니다.</span>}
            {state.saveState.kind !== "saving" && dirty && <span className="return-dirty-state"><NotePencil size={17} /> 작성 중 · 아직 저장되지 않음</span>}
            {state.saveState.kind === "success" && !dirty && <span className="return-success-state"><CheckCircle size={18} weight="fill" /><strong>이 기기에 저장됨</strong>{Number(pendingSync) > 0 && ` · PC 동기화 ${pendingSync}건 대기`}</span>}
          </div>
          <div>
            <button type="button" className="secondary-button" onClick={cancel} disabled={state.saveState.kind === "saving"}>취소</button>
            <button type="button" className="primary-button" onClick={save} disabled={state.saveState.kind === "saving" || storageReady === false}>
              {state.saveState.kind === "saving" ? <><span className="return-loading-dot light" /> 저장 중</> : <><FloppyDisk size={18} /> 저장하고 빠른 기록으로 <ArrowRight size={18} /></>}
            </button>
          </div>
        </footer>
      </section>
      <CycleConfirmation type={confirmation} context={context} onCancel={() => setConfirmation(null)} onConfirm={confirmCycleAction} />
    </main>
  );
}
