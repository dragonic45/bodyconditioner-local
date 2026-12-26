import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle,
  Drop,
  Heart,
  Info,
  MagnifyingGlass,
  Microphone,
  NotePencil,
  PersonSimple,
  Smiley,
  Sparkle,
  UserCircle,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import {
  hasRequiredCustomerConfirmation,
  isFirstVisitDirty,
  makeFirstVisitForm,
  mergeRecentCustomer,
  shouldExpandSecondaryProfile,
} from "./intakeState.js";
import { findReturnCustomers } from "./returnCustomerSearch.js";
import { ReturnVisitFlow } from "./ReturnVisitFlow.jsx";
import { VoiceDock } from "./VoiceDock.jsx";
import { AppointmentVisitNotice, IntakeAppointmentPicker } from "./appointments/IntakeAppointmentPicker.jsx";
import { getActiveConsultationQuestions, getConsultationAnswer, getConsultationAnswerLabels, getMissingConsultationQuestions, isOptionalCustomerProfileQuestion, questionsForNewConsultation, snapshotConsultation } from "./domain/consultationQuestions.js";
import "./intakeSafety.css";
import "./returnCycles.css";
import "./settingsEditing.css";

const copy = {
  ko: {
    language: "한국어",
    steps: ["고객 확인", "고민·목표", "관리 선호", "상담 확인"],
    titles: ["고객 정보를 빠르게 확인합니다", "대화하며 고민과 목표를 선택합니다", "관리 선호와 주의사항을 확인합니다", "상담 내용을 확인합니다"],
    helpers: ["숫자 항목은 태블릿 숫자패드로 입력됩니다.", "복수 선택과 기타 메모를 함께 사용할 수 있습니다.", "타이핑 없이 탭 중심으로 기록합니다.", "STT 처리가 끝나지 않아도 다음 단계로 이동할 수 있습니다."],
    next: "다음",
    back: "이전",
    finish: "저장하고 빠른 기록으로",
    unanswered: "미응답",
  },
  en: {
    language: "English",
    steps: ["Customer", "Concerns", "Preferences", "Review"],
    titles: ["Confirm customer details", "Select concerns and goals", "Confirm care preferences", "Review consultation"],
    helpers: ["Numeric fields open a tablet number pad.", "Select multiple items and add notes when needed.", "Designed for fast tap-first recording.", "You can continue while voice notes are processed."],
    next: "Next",
    back: "Back",
    finish: "Save and open quick record",
    unanswered: "Not answered",
  },
  ja: {
    language: "日本語",
    steps: ["お客様確認", "お悩み・目標", "施術のお好み", "確認"],
    titles: ["お客様情報を確認します", "お悩みと目標を選択します", "施術のお好みを確認します", "カウンセリング内容を確認します"],
    helpers: ["数字項目はタブレットの数字キーで入力します。", "複数選択とメモを併用できます。", "タップ中心で素早く記録します。", "音声処理中でも次へ進めます。"],
    next: "次へ",
    back: "戻る",
    finish: "保存してクイック記録へ",
    unanswered: "未回答",
  },
};

const concernIcons = { face: Smiley, tmj: UserCircle, neck: PersonSimple, back: Heart, pelvis: Sparkle, skin: Drop, other: NotePencil };

const getInitialForm = () => {
  const emptyForm = makeFirstVisitForm();
  const demo = new URLSearchParams(window.location.search).get("demo") === "1";
  if (!demo) return emptyForm;
  return {
    ...emptyForm,
    name: "김서윤",
    birth: "19980412",
    phone: "01048217730",
    gender: "여성",
    job: "사무·컴퓨터",
    referral: "지인 소개",
    concerns: ["neck", "tmj"],
    goals: ["통증·불편 완화", "체형 균형"],
    preferredCare: ["수기 관리", "스트레칭·교정"],
    dislikedCare: ["강한 압"],
  };
};

const localized = (option, language) => option?.[language === "ko" ? "label" : language] ?? option?.label ?? "";

function ToggleChips({ values, selected, onToggle, className = "" }) {
  return (
    <div className={`assisted-chip-grid ${className}`}>
      {values.map((value) => {
        const active = Array.isArray(selected) ? selected.includes(value) : selected === value;
        return <button key={value} type="button" className={active ? "selected" : ""} onClick={() => onToggle(value)} aria-pressed={active}>{active && <Check size={15} weight="bold" />}{value}</button>;
      })}
    </div>
  );
}

function SectionMemo({ value, onChange, voice }) {
  const [open, setOpen] = useState(Boolean(value));
  return (
    <div className={`section-memo ${open ? "open" : ""}`}>
      <button type="button" onClick={() => setOpen((current) => !current)}><NotePencil size={18} /> 기타·메모 {value && <span>작성됨</span>}</button>
      {open && (
        <div>
          <textarea value={value} onChange={(event) => onChange(event.target.value)} placeholder="필요한 경우 상담 후 PC에서 보완할 수 있습니다." />
          <button className="voice-note-shortcut" type="button" disabled={!voice.canRecord || voice.busy || voice.recording} onClick={voice.start}><Microphone size={17} /> {voice.recording ? "상담 녹음 중" : voice.canRecord ? "음성으로 남기기" : "녹음은 스마트폰 앱에서"}</button>
        </div>
      )}
    </div>
  );
}

export function IntakeApp({
  customers = [],
  initialCustomer = null,
  initialAppointmentId = null,
  loadAppointments = null,
  onOpenExistingVisit = null,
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
  commitReturnVisitCycle = null,
  upsertCareRecord = null,
  returnActor = null,
  longAbsenceDays = 90,
  pendingSync = 0,
  onReturnVisitSaved = null,
  onDirtyChange = null,
  voice,
  onSaveIntake,
  onExitToStaff,
  storageReady = true,
  storageError = null,
  consultationQuestions = undefined,
}) {
  const [language, setLanguage] = useState("ko");
  const [voiceIntakeDraftId] = useState(() => crypto.randomUUID());
  const voiceScope = { kind: "intake_draft", intakeDraftId: voiceIntakeDraftId };
  const scopedVoice = { ...voice, start: () => voice.start(voiceScope) };
  const [step, setStep] = useState(0);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const initialFormRef = useRef(null);
  if (!initialFormRef.current) initialFormRef.current = getInitialForm();
  const [form, setForm] = useState(() => initialFormRef.current);
  // Keep the questionnaire used to start this consultation stable during later settings edits.
  const [questionConfig] = useState(() => questionsForNewConsultation(consultationQuestions));
  const [savedBaseline, setSavedBaseline] = useState(() => ({ form: initialFormRef.current, language: "ko" }));
  const [secondaryProfileOpen, setSecondaryProfileOpen] = useState(() => shouldExpandSecondaryProfile(initialFormRef.current));
  const [returnCustomer, setReturnCustomer] = useState(null);
  const [intakeCustomer, setIntakeCustomer] = useState(null);
  const [pickerCustomer, setPickerCustomer] = useState(initialCustomer);
  const [pickerOrigin, setPickerOrigin] = useState("entry");
  const [appointmentSelection, setAppointmentSelection] = useState(null);
  const intakeRequestId = useRef(crypto.randomUUID());
  const firstHeading = useRef(null);
  const returnPanel = useRef(null), returnDirty = useRef(false);
  const focusQuestionnaire = () => window.setTimeout(() => (returnPanel.current?.querySelector("h1") ?? firstHeading.current)?.focus(), 0);
  const [customerQuery, setCustomerQuery] = useState("");
  const dirtyCallbackRef = useRef(onDirtyChange);
  const t = copy[language];
  const dirty = useMemo(() => (
    !returnCustomer && (isFirstVisitDirty({ form, language }, savedBaseline) || JSON.stringify(form.customAnswers ?? {}) !== JSON.stringify(savedBaseline.form.customAnswers ?? {}))
  ), [form, language, returnCustomer, savedBaseline]);
  const customerConfirmed = useMemo(() => hasRequiredCustomerConfirmation(form), [form]);
  const secondaryProfileHasValues = useMemo(() => shouldExpandSecondaryProfile(form), [form]);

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

  const setValue = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const setSectionNote = (key, value) => setForm((current) => ({ ...current, sectionNotes: { ...current.sectionNotes, [key]: value } }));

  const activeConcerns = useMemo(() => {
    const item = questionConfig.find((question) => question.field === "concerns");
    return item ? getConsultationAnswerLabels(form, item, language) : [];
  }, [form, language, questionConfig]);
  const setQuestionAnswer = (question, value) => setForm((current) => question.field
    ? { ...current, [question.field]: value }
    : { ...current, customAnswers: { ...current.customAnswers, [question.id]: value } });
  const renderQuestion = (question) => {
    const answer = getConsultationAnswer(form, question);
    const available = question.options.filter((option) => !option.archived);
    const choose = (value) => {
      if (question.kind === "multi") {
        const values = Array.isArray(answer) ? answer : [];
        setQuestionAnswer(question, values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value]);
      } else setQuestionAnswer(question, answer === value ? (question.kind === "scale" ? null : "") : value);
    };
    return <fieldset className="assisted-fieldset configured-intake-question" key={question.id}>
      <legend>{question.label}{question.required && " *"}{question.kind === "multi" && <small>복수 선택</small>}</legend>
      {isOptionalCustomerProfileQuestion(question) && <small>선택 응답 · 답하지 않아도 상담을 계속할 수 있습니다.{intakeCustomer?.[question.field] ? ` 이전 기록(참고): ${intakeCustomer[question.field]}. 이번 답은 직접 선택해 주세요.` : ""}</small>}
      {question.kind === "text" ? <textarea value={answer ?? ""} onChange={(event) => setQuestionAnswer(question, event.target.value)} placeholder="필요한 내용을 남겨주세요. 상담 후 PC에서 보완할 수 있습니다." />
        : question.kind === "scale" ? <div className="pressure-scale">{available.map((option) => <button key={option.id} type="button" className={answer === option.value ? "selected" : ""} onClick={() => choose(option.value)} aria-pressed={answer === option.value}><span>{option.value}</span><small>{localized(option, language)}</small></button>)}</div>
        : question.field === "concerns" ? <div className="concern-grid therapist-concern-grid">{available.map((option) => { const Icon = concernIcons[option.value] ?? NotePencil; const selected = Array.isArray(answer) && answer.includes(option.value); return <button key={option.id} type="button" className={`concern-card ${selected ? "selected" : ""}`} onClick={() => choose(option.value)} aria-pressed={selected}><span className="concern-icon"><Icon size={35} weight="light" /></span><span>{localized(option, language)}</span>{selected && <CheckCircle className="selection-check" size={22} weight="fill" />}</button>; })}</div>
        : <div className="assisted-chip-grid">{available.map((option) => { const selected = Array.isArray(answer) ? answer.includes(option.value) : answer === option.value; return <button key={option.id} type="button" className={selected ? "selected" : ""} onClick={() => choose(option.value)} aria-pressed={selected}>{selected && <Check size={15} weight="bold" />}{localized(option, language)}</button>; })}</div>}
      {question.field === "allergy" && answer && answer !== "없음" && <div className="inline-alert"><WarningCircle size={20} weight="fill" /><span>종류와 반응은 기타 메모 또는 음성 기록으로 남겨주세요.</span></div>}
    </fieldset>;
  };
  const pendingVoice = voice.jobs.some((job) => job.scope?.intakeDraftId === voiceIntakeDraftId && !job.appliedRecordId);
  const recentCustomers = customers.slice(0, 2);
  const searchedCustomers = useMemo(() => findReturnCustomers(customers, customerQuery), [customers, customerQuery]);
  const hasCustomerQuery = Boolean(customerQuery.trim());
  const selectRecentCustomer = (customer) => {
    setPickerOrigin("customer"); setPickerCustomer(customer);
  };
  const chooseAppointment = () => { setPickerOrigin("change"); setPickerCustomer(returnCustomer ?? intakeCustomer); };
  const intakeContext = context => {
    const selectedCustomer = returnCustomer ?? intakeCustomer;
    return { ...context, customerId: selectedCustomer?.id ?? null,
      customerBasis: selectedCustomer ? { id: selectedCustomer.id, revision: selectedCustomer.revision } : null,
      appointmentSelection, intakeRequestId: intakeRequestId.current, voiceIntakeDraftId };
  };
  const appointmentPicker = pickerCustomer && <IntakeAppointmentPicker customer={pickerCustomer} storeId={returnActor?.storeId}
    initialAppointmentId={pickerOrigin === "entry" ? initialAppointmentId : null}
    load={loadAppointments} visits={visits} onCancel={() => {
      setPickerCustomer(null);
      if (pickerOrigin === "entry") onExitToStaff?.();
      else focusQuestionnaire();
    }} onOpenVisit={(customerId, visitId) => {
      if ((dirty || returnDirty.current) && typeof window.confirm === "function" && !window.confirm("저장하지 않은 문진 내용이 있습니다. 저장하지 않고 기존 방문 기록을 열까요?")) return;
      onOpenExistingVisit?.(customerId, visitId);
    }} onContinue={selection => {
      setAppointmentSelection(selection);
      if (pickerOrigin !== "change") {
        setIntakeCustomer(pickerCustomer);
        if (visits.some(visit => visit.customerId === pickerCustomer.id && !visit.deletedAt)) setReturnCustomer(pickerCustomer);
        else setForm(current => mergeRecentCustomer(current, pickerCustomer));
      }
      setPickerCustomer(null);
      focusQuestionnaire();
    }} />;
  const confirmDiscardFirstVisit = () => (
    !dirty
    || typeof window.confirm !== "function"
    || window.confirm("저장하지 않은 첫 방문 문진이 있습니다. 저장하지 않고 직원 화면으로 돌아갈까요?")
  );
  const exitToStaff = () => {
    if (saving || !confirmDiscardFirstVisit()) return;
    onExitToStaff?.();
  };

  if (returnCustomer) {
    return (
      <><div ref={returnPanel} style={{ display: pickerCustomer ? "none" : "contents" }}>
      <ReturnVisitFlow
        key={returnCustomer.id}
        customer={returnCustomer}
        visits={visits}
        careEpisodes={careEpisodes}
        careEpisodeEvents={careEpisodeEvents}
        sharedNotes={sharedNotes}
        episodesByCustomerId={episodesByCustomerId}
        episodeEventsByEpisodeId={episodeEventsByEpisodeId}
        sharedNotesByCustomerId={sharedNotesByCustomerId}
        programs={programs}
        getPreviousProgramCandidates={getPreviousProgramCandidates}
        recommendReturnCycle={recommendReturnCycle}
        onCreateReturnVisit={(form, context) => onCreateReturnVisit(form, intakeContext(context))}
        appointmentSelection={appointmentSelection}
        onChooseAppointment={chooseAppointment}
        onOpenExistingVisit={onOpenExistingVisit}
        commitReturnVisitCycle={commitReturnVisitCycle}
        upsertCareRecord={upsertCareRecord}
        actor={returnActor}
        longAbsenceDays={longAbsenceDays}
        pendingSync={pendingSync}
        storageReady={storageReady}
        storageError={storageError}
        voice={scopedVoice}
        voiceScope={voiceScope}
        onDirtyChange={value => { returnDirty.current = value; onDirtyChange?.(value); }}
        onCancel={() => { setReturnCustomer(null); setIntakeCustomer(null); setAppointmentSelection(null); intakeRequestId.current = crypto.randomUUID(); }}
        onCompleted={(result) => {
          if (typeof onReturnVisitSaved === "function") onReturnVisitSaved(result);
          else onExitToStaff?.();
        }}
      />
      </div>{appointmentPicker}</>
    );
  }

  const goNext = () => {
    setError("");
    if (step === 0 && !customerConfirmed) {
      setError("이름·생년월일 8자리·연락처·성별을 확인해주세요.");
      return;
    }
    const missing = getMissingConsultationQuestions(form, questionConfig, step);
    if (missing.length) {
      setError(`${missing.map((item) => item.label).join(" · ")} 항목을 확인해주세요.`);
      return;
    }
    setStep((current) => Math.min(current + 1, 3));
  };

  const finish = async () => {
    setError("");
    if (!customerConfirmed) { setStep(0); setError("이름·생년월일 8자리·연락처·성별을 확인해주세요."); return; }
    const missing = getMissingConsultationQuestions(form, questionConfig);
    if (missing.length) { setError(`${missing.map((item) => item.label).join(" · ")} 필수 항목을 확인해주세요.`); return; }
    if (!storageReady) {
      setError("저장소가 준비되는 중입니다. 잠시 후 다시 저장해주세요.");
      return;
    }
    setSaving(true);
    const savedSnapshot = { form, language };
    try {
      if (onSaveIntake) {
        const result = await onSaveIntake({ ...form, language, consultationSnapshot: snapshotConsultation(form, questionConfig, language) }, intakeContext());
        if (result === false) throw new Error("상담 내용을 저장하지 못했습니다.");
      }
      else onExitToStaff?.();
      setSavedBaseline(savedSnapshot);
      dirtyCallbackRef.current?.(false);
    } catch (saveError) {
      const message = saveError?.message ?? "문진 저장 중 오류가 발생했습니다.";
      setError(saveError?.code === "CUSTOMER_DATA_REQUEST_CLEANUP_STALE_WRITE"
        ? message : `${message} 작성 내용은 유지되어 다시 저장할 수 있습니다.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <><div style={{ display: pickerCustomer ? "none" : "contents" }}>
    <main className="intake-page assisted-intake-page">
      <section className="intake-shell assisted-intake-shell">
        <header className="intake-header assisted-intake-header">
          <div className="intake-brand-row">
            <div><span className="wordmark">BODY CONDITIONER</span><small className="staff-operated-badge"><UserCircle size={15} weight="fill" /> 관리사 상담 모드</small></div>
            <div className="language-buttons" aria-label="언어 선택">
              {[{ id: "ko", label: "한국어" }, { id: "en", label: "English" }, { id: "ja", label: "日本語" }].map((item) => <button key={item.id} type="button" className={language === item.id ? "active" : ""} onClick={() => setLanguage(item.id)}>{item.label}</button>)}
            </div>
          </div>
          <VoiceDock voice={scopedVoice} scope={voiceScope} compact />
          <ol className="intake-progress" aria-label="상담 진행 단계">
            {t.steps.map((label, index) => (
              <li key={label} className={index === step ? "active" : index < step ? "complete" : ""}>
                <button type="button" onClick={() => setStep(index)} aria-current={index === step ? "step" : undefined}><span>{index < step ? <Check size={14} weight="bold" /> : index + 1}</span><small>{label}</small></button>
              </li>
            ))}
          </ol>
        </header>

        <div className="intake-body assisted-intake-body">
          <div className="intake-title assisted-title">
            <div><span className="step-count">STEP {step + 1} / 4</span><h1 ref={firstHeading} tabIndex={-1}>{t.titles[step]}</h1><p>{t.helpers[step]}</p></div>
            {step === 3 && <button className="customer-preview-button" type="button" onClick={() => setPreview(true)}><UserCircle size={18} /> 고객 설명 보기</button>}
          </div>
          <AppointmentVisitNotice selection={appointmentSelection} onChange={chooseAppointment} disabled={saving} />

          {step === 0 && (
            <div className="assisted-section-stack">
              <section className="assisted-card first-visit-required-card">
                <div className="assisted-card-heading">
                  <div><span>필수 고객 확인</span><small>신규 첫 방문 저장에 필요한 최소 정보입니다.</small></div>
                  <strong className={customerConfirmed ? "ready" : ""}>{customerConfirmed ? "확인 완료" : "확인 필요"}</strong>
                </div>
                <div className="numeric-form-grid">
                  <label className="field full"><span>이름 *</span><input value={form.name} onChange={(event) => setValue("name", event.target.value)} placeholder="신규 고객 이름" autoComplete="name" /></label>
                  <label className="field"><span>생년월일 8자리 *</span><input value={form.birth} onChange={(event) => setValue("birth", event.target.value.replace(/\D/g, "").slice(0, 8))} inputMode="numeric" pattern="[0-9]*" placeholder="19980412" /></label>
                  <label className="field"><span>연락처 *</span><input value={form.phone} onChange={(event) => setValue("phone", event.target.value.replace(/\D/g, "").slice(0, 11))} inputMode="numeric" pattern="[0-9]*" placeholder="01012345678" autoComplete="off" /></label>
                </div>
                <fieldset className="assisted-fieldset"><legend>성별 *</legend><ToggleChips values={["여성", "남성", "기타·응답 안 함"]} selected={form.gender} onToggle={(value) => setValue("gender", value)} /></fieldset>
              </section>
              <section className="assisted-card quick-customer-card">
                <div className="assisted-card-heading"><div><span>재방문 빠른 선택</span><small>최근 고객은 한 번 눌러 불러옵니다.</small></div></div>
                <div className="recent-customer-row">
                  {recentCustomers.map((customer) => <button key={customer.id} type="button" onClick={() => selectRecentCustomer(customer)}><strong>{customer.name}</strong><small>{customer.birth || "생년월일 미입력"} · {customer.phone}{customer.visit ? ` · ${customer.visit}` : ""}</small></button>)}
                  {!recentCustomers.length && <p className="recent-customer-empty">저장된 최근 고객이 없습니다.</p>}
                </div>
                <div className="return-customer-search" role="search" aria-label="전체 고객 재방문 검색">
                  <label htmlFor="return-customer-query">전체 고객에서 찾기 <small>이름 또는 휴대번호 숫자</small></label>
                  <div className="return-customer-search-field">
                    <MagnifyingGlass size={20} aria-hidden="true" />
                    <input
                      id="return-customer-query"
                      type="search"
                      value={customerQuery}
                      onChange={(event) => setCustomerQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setCustomerQuery("");
                      }}
                      placeholder="예: 김서윤 또는 48217730"
                      autoComplete="off"
                      enterKeyHint="search"
                      aria-controls="return-customer-results"
                      aria-expanded={hasCustomerQuery}
                    />
                    {hasCustomerQuery && <button type="button" onClick={() => setCustomerQuery("")} aria-label="고객 검색어 지우기"><X size={19} /></button>}
                  </div>
                  {hasCustomerQuery && (
                    <div className="return-customer-search-results-wrap">
                      <p className="return-customer-search-status" role="status">{searchedCustomers.length ? `${searchedCustomers.length}명의 저장 고객을 찾았습니다.` : "일치하는 저장 고객이 없습니다."}</p>
                      <div id="return-customer-results" className="return-customer-search-results" aria-label="재방문 고객 검색 결과">
                        {searchedCustomers.map((customer) => (
                          <button key={customer.id} type="button" onClick={() => selectRecentCustomer(customer)}>
                            <span><strong>{customer.name || "이름 미입력"}</strong><small>{customer.birth || "생년월일 미입력"} · {customer.phone || customer.phoneNormalized || "연락처 미입력"}{customer.visit ? ` · ${customer.visit}` : ""}</small></span>
                            <span>재방문 선택 <ArrowRight size={17} /></span>
                          </button>
                        ))}
                      </div>
                      {!searchedCustomers.length && <p className="return-customer-search-empty">신규 고객이라면 아래 기본정보를 입력해 문진을 계속하세요.</p>}
                    </div>
                  )}
                </div>
              </section>
              <details
                className="assisted-card assisted-disclosure-card"
                open={secondaryProfileOpen}
                onToggle={(event) => setSecondaryProfileOpen(event.currentTarget.open)}
              >
                <summary>
                  <span>추가 상담·보조 프로필</span>
                  <small>{secondaryProfileHasValues ? "작성된 보조정보가 있습니다." : "필요할 때만 펼쳐 선택합니다."}</small>
                </summary>
                <div className="secondary-profile-stack">
                  {getActiveConsultationQuestions(questionConfig, 0).map(renderQuestion)}
                  <SectionMemo value={form.sectionNotes.basic} onChange={(value) => setSectionNote("basic", value)} voice={scopedVoice} />
                </div>
              </details>
            </div>
          )}

          {step === 1 && (
            <div className="assisted-section-stack">
              {getActiveConsultationQuestions(questionConfig, 1).map((question) => <section className="assisted-card" key={question.id}>{renderQuestion(question)}</section>)}
              <section className="assisted-card">
                <SectionMemo value={form.sectionNotes.concern} onChange={(value) => setSectionNote("concern", value)} voice={scopedVoice} />
              </section>
            </div>
          )}

          {step === 2 && (
            <div className="assisted-section-stack">
              {getActiveConsultationQuestions(questionConfig, 2).map((question) => <section className={`assisted-card ${question.kind === "scale" ? "pressure-card" : ""}`} key={question.id}>{renderQuestion(question)}</section>)}
              <section className="assisted-card"><SectionMemo value={form.sectionNotes.preference} onChange={(value) => setSectionNote("preference", value)} voice={scopedVoice} /></section>
            </div>
          )}

          {step === 3 && (
            <div className="assisted-review-grid">
              {[0, 1, 2].map((reviewStep) => <section className="review-summary-card" key={reviewStep}><div><span>{t.steps[reviewStep]}</span><button type="button" onClick={() => setStep(reviewStep)}>수정</button></div>{reviewStep === 0 && <><h2>{form.name}</h2><p>{form.birth} · {form.gender} · {form.phone}</p></>}{getActiveConsultationQuestions(questionConfig, reviewStep).map((question) => <div className="configured-review-answer" key={question.id}><strong>{question.label}</strong><p>{getConsultationAnswerLabels(form, question, language).join(" · ") || t.unanswered}</p></div>)}</section>)}
              {getActiveConsultationQuestions(questionConfig, 3).map((question) => <section className="special-note-card" key={question.id}>{renderQuestion(question)}</section>)}
              {pendingVoice && <div className="async-note"><Info size={21} weight="fill" /><p><strong>음성 기록이 백그라운드에서 처리 중입니다.</strong><span>문진 저장과 빠른 기록 이동은 지연되지 않습니다. 보정 결과는 처리함에서 나중에 반영할 수 있습니다.</span></p></div>}
            </div>
          )}

          {storageError && <p className="form-error" role="alert">로컬 저장소를 열 수 없습니다. 브라우저 저장 권한을 확인해주세요.</p>}
          {error && <p className="form-error" role="alert">{error}</p>}
        </div>

        <footer className="intake-footer assisted-intake-footer">
          {step === 0
            ? <button className="secondary-button" type="button" onClick={exitToStaff} disabled={saving}><ArrowLeft size={19} /> 직원 화면</button>
            : <button className="secondary-button" type="button" onClick={() => setStep((current) => Math.max(current - 1, 0))}><ArrowLeft size={19} /> {t.back}</button>}
          <span className={`consultation-continuity ${dirty ? "dirty" : ""}`}>
            {dirty ? <NotePencil size={16} /> : <Microphone size={16} weight={voice.recording ? "fill" : "regular"} />}
            {saving ? "저장 중입니다" : dirty ? "작성 중 · 저장 전에는 이탈 확인" : voice.recording ? "녹음과 상담이 계속 유지됩니다" : "필요할 때 음성 기록을 시작할 수 있습니다"}
          </span>
          {step < 3 ? <button className="primary-button" type="button" onClick={goNext}>{t.next} <ArrowRight size={20} /></button> : <button className="primary-button" type="button" disabled={saving || !storageReady} onClick={finish}>{saving ? "저장 중" : t.finish} <ArrowRight size={20} /></button>}
        </footer>
      </section>

      {preview && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setPreview(false)}>
          <section className="customer-explanation-modal" role="dialog" aria-modal="true" aria-labelledby="customer-preview-title" onMouseDown={(event) => event.stopPropagation()}>
            <button className="icon-button modal-close" type="button" onClick={() => setPreview(false)} aria-label="닫기"><X size={21} /></button>
            <span className="wordmark">BODY CONDITIONER</span><small>고객 설명 모드</small>
            <h2 id="customer-preview-title">{form.name} 고객님의 오늘 상담 방향</h2>
            <div className="customer-explanation-grid">{getActiveConsultationQuestions(questionConfig).filter((question) => ["concerns", "goals", "pressure", "preferredCare"].includes(question.field)).map((question) => <article key={question.id}><span>{question.label}</span><strong>{getConsultationAnswerLabels(form, question, language).join(" · ") || t.unanswered}</strong></article>)}</div>
            <div className="customer-preview-note"><Sparkle size={21} /><p>세부 상태를 빠른 기록과 차팅으로 확인한 뒤 가장 적합한 관리 방향을 함께 설명드리겠습니다.</p></div>
            <button className="primary-button" type="button" onClick={() => setPreview(false)}>상담 화면으로 돌아가기</button>
          </section>
        </div>
      )}
    </main></div>{appointmentPicker}</>
  );
}
