import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { X } from "@phosphor-icons/react";
import { CustomerSignatureDocument } from "./CustomerSignatureDocument.jsx";
import { shopDateKey } from "./shopDate.js";
import { signatureDeviceLabel,preferredSignatureDevice } from './domain/customerSignatureDevices.js';
import "./customerSignatures.css";
import "./customerSignatureWorkspace.css";

const newRequest = prefix => `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
const kindName = kind => kind === 'ledger_ack' ? '관리금·잔금 확인' : kind === "benefit_ack" ? "확정 이용 내역" : "개인정보 선택 확인";
const stateName = state => state === "signed" ? "서명 저장 완료" : state === "declined" ? "서명하지 않음 기록" : "고객 확인 대기";
const emptyOperator = () => ({ businessName: "", representative: "", contactName: "", contact: "" });
const emptyCare = () => ({ name: "", content: "", area: "", day: "" });
// These replies explicitly reject preparation before a document can be saved.
// Transport/storage failures and unrecognised replies must keep the original request.
const PREPARATION_REJECTION_CODES = new Set([
  "CUSTOMER_SIGNATURE_DEVICE_BUSY", "CUSTOMER_SIGNATURE_INVALID", "CUSTOMER_SIGNATURE_CUSTOMER_UNAVAILABLE",
  "CUSTOMER_SIGNATURE_GUARDIAN_REQUIRED", "CUSTOMER_SIGNATURE_BASIS_INVALID", "CUSTOMER_SIGNATURE_DOCUMENT_UNAVAILABLE",
  "CUSTOMER_SIGNATURE_TOO_LARGE", "CUSTOMER_SIGNATURE_PC_REQUIRED", "CUSTOMER_SIGNATURE_FORBIDDEN", "CUSTOMER_SIGNATURE_DEVICE_REQUIRED",
]);

function underFourteen(birth, today = shopDateKey()) {
  if (typeof birth !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(birth)) return false;
  const parsed = new Date(`${birth}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== birth) return false;
  const [year, month, day] = birth.split("-").map(Number), [thisYear, thisMonth, thisDay] = today.split("-").map(Number);
  const age = thisYear - year - ((thisMonth < month || (thisMonth === month && thisDay < day)) ? 1 : 0);
  return age < 14;
}

function displayDate(value, includeTime = false) {
  if (!value || !Number.isFinite(Date.parse(value))) return "확인 전";
  if (!includeTime) return shopDateKey(value).replaceAll("-", ".");
  return new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function usageLabel(entry, account) {
  const value = typeof entry.usageDelta === "number" && entry.usageDelta > 0 ? entry.usageDelta : typeof entry.delta === "number" ? Math.abs(entry.delta) : null;
  if (value === null || !Number.isFinite(value)) return "사용량 확인 필요";
  const type = entry.benefitType ?? account?.type;
  const unit = entry.unit ?? account?.unit ?? ({ balance: "amount", pass: "session", membership: "session", mileage: "point" })[type];
  const label = ({ amount: "원", KRW: "원", won: "원", session: "회", count: "회", point: "점" })[unit] ?? unit;
  return `${value.toLocaleString("ko-KR")}${label ? ` ${label}` : " (단위 확인 필요)"}`;
}

function candidateEntries(entries, customer, visitId) {
  const own = entries.filter(entry => entry && entry.customerId === customer.id && !entry.deletedAt && (!customer.storeId || !entry.storeId || entry.storeId === customer.storeId));
  const reversed = new Set(own.filter(entry => ["cancel", "restore"].includes(entry.action) && entry.originalEntryId).map(entry => entry.originalEntryId));
  return own.filter(entry => ["consume", "correct"].includes(entry.action) && (entry.delta < 0 || entry.usageDelta > 0) && !reversed.has(entry.id) && (!visitId || entry.visitId === visitId));
}

function explainError(error, fallback) {
  const messages = {
    CUSTOMER_SIGNATURE_DEVICE_BUSY: "이 기기에 다른 고객 확인 화면이 남아 있습니다. 해당 고객의 서명 이력에서 고객 화면을 종료한 뒤 다시 확인해 주세요.",
    CUSTOMER_SIGNATURE_BASIS_CHANGED: "고객 또는 이용 내역이 달라졌습니다. 최신 내역을 확인하고 문서를 다시 준비해 주세요.",
    CUSTOMER_SIGNATURE_CUSTOMER_UNAVAILABLE: "현재 매장의 고객 정보를 확인하지 못했습니다. 고객과 매장 연결을 확인해 주세요.",
    CUSTOMER_SIGNATURE_LOCAL_SOURCE_REQUIRED: "가져온 고객의 전자서명 연결은 아직 준비되지 않았습니다. 기존 고객자료와 종이 양식은 그대로 사용할 수 있습니다.",
    CUSTOMER_SIGNATURE_PC_REQUIRED: "문서 준비와 종료는 로그인한 매장 PC에서 진행해 주세요.",
    CUSTOMER_SIGNATURE_DEVICE_REQUIRED: "매장 PC에 연결된 휴대기기를 확인해 주세요.",
    CUSTOMER_SIGNATURE_GUARDIAN_REQUIRED: "만 14세 미만 고객은 법정대리인 확인으로 준비해 주세요.",
  };
  return messages[error?.code] ?? fallback;
}

function RetentionNotice({ retention }) {
  const due = retention?.scheduledDeletionDate;
  const elapsed = typeof due === "string" && due <= shopDateKey();
  return <div className={`signature-workspace-retention${elapsed ? " is-due" : ""}`}>
    <strong>서명 원본 보관</strong>
    <p>관련 마지막 관리·이용일과 이용권 종료일 중 늦은 날부터 36개월이며, 자동 삭제하지 않습니다.</p>
    <dl><div><dt>현재 확인한 기준일</dt><dd>{displayDate(retention?.basisDate)}</dd></div><div><dt>보관기간 도래일</dt><dd>{displayDate(due)}</dd></div></dl>
    {elapsed && <p><strong>보관기간이 도래했습니다.</strong> 매장관리자가 별도 보존 근거와 필요한 기간을 확인한 뒤 처리해 주세요.</p>}
  </div>;
}

export function CustomerSignatureWorkspace({ api, customer, entries = [], accounts = [], visitId = null, initialKind = "privacy_consent", ledgerSnapshot = null, initialTab = "prepare", storeName, onClose, onDirtyChange, active = true }) {
  const titleId = useId();
  const dialogRef = useRef(null), openerRef = useRef(null), mountedRef = useRef(false), activeRef = useRef(active), customerRef = useRef(customer.id);
  const visibilityGeneration = useRef(0), previousVisibility = useRef({ active, customerId: customer.id });
  const actionRef = useRef(null), devicesSequence = useRef(0), historySequence = useRef(0), readSequence = useRef(0);
  const prepareRequestRef = useRef(null), endRequestsRef = useRef(new Map()), confirmationWasOpen = useRef(false);
  const callbacks = useRef({ onClose, onDirtyChange }); callbacks.current = { onClose, onDirtyChange };
  if (previousVisibility.current.active !== active || previousVisibility.current.customerId !== customer.id) {
    visibilityGeneration.current++;
    previousVisibility.current = { active, customerId: customer.id };
  }
  activeRef.current = active; customerRef.current = customer.id;
  const [tab, setTab] = useState(initialTab === 'history' ? 'history' : 'prepare'), [kind, setKind] = useState(initialKind === 'ledger_ack' && ledgerSnapshot ? 'ledger_ack' : initialKind === "benefit_ack" ? "benefit_ack" : "privacy_consent");
  const [devices, setDevices] = useState([]), [devicesLoading, setDevicesLoading] = useState(false), [devicesError, setDevicesError] = useState("");
  const [history, setHistory] = useState([]), [historyLoading, setHistoryLoading] = useState(false), [historyError, setHistoryError] = useState("");
  const [deviceId, setDeviceId] = useState(""), [operator, setOperator] = useState(emptyOperator), [care, setCare] = useState(emptyCare);
  const [guardian, setGuardian] = useState(false), [selectedEntries, setSelectedEntries] = useState([]), [attachmentReason, setAttachmentReason] = useState("");
  const [draftDirty, setDraftDirty] = useState(false), [preparePending, setPreparePending] = useState(false), [endPending, setEndPending] = useState(new Set());
  const [busy, setBusy] = useState(null), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [detail, setDetail] = useState(null), [reading, setReading] = useState(false), [detailError, setDetailError] = useState("");
  const [endedIds, setEndedIds] = useState(new Set()), [closeConfirm, setCloseConfirm] = useState(false), [endConfirm, setEndConfirm] = useState(false);
  const guardianRequired = underFourteen(customer.birth);
  const candidates = useMemo(() => candidateEntries(entries, customer, visitId), [entries, customer, visitId]);
  const accountMap = useMemo(() => new Map(accounts.filter(account => account.customerId === customer.id && (!customer.storeId || !account.storeId || account.storeId === customer.storeId)).map(account => [account.id, account])), [accounts, customer]);
  const dirty = draftDirty || preparePending || endPending.size > 0;
  const frozen = Boolean(busy) || preparePending;
  const current = (scope, generation = visibilityGeneration.current) => mountedRef.current && activeRef.current && customerRef.current === scope && generation === visibilityGeneration.current;

  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  useEffect(() => { callbacks.current.onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => callbacks.current.onDirtyChange?.(false), []);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (active) {
      if (!openerRef.current) openerRef.current = document.activeElement;
      if (!dialog.open) dialog.showModal();
      dialog.querySelector("button")?.focus();
    } else if (dialog.open) dialog.close();
  }, [active]);
  useEffect(() => () => {
    dialogRef.current?.close();
    if (activeRef.current && openerRef.current?.isConnected) openerRef.current.focus();
  }, []);

  async function loadDevices() {
    const scope = customer.id, generation = visibilityGeneration.current, sequence = ++devicesSequence.current;
    if (!current(scope, generation)) return;
    setDevicesLoading(true); setDevicesError("");
    try {
      const result = await api.devices();
      if (!current(scope, generation) || sequence !== devicesSequence.current) return;
      if (!Array.isArray(result?.devices)) throw new Error("Invalid device reply");
      const available=result.devices.filter(device=>device?.deviceId&&device?.displayName);
      setDevices(available);setDeviceId(selected=>selected&&available.some(device=>device.deviceId===selected)?selected:preferredSignatureDevice(available));
    } catch (error) { if (current(scope, generation) && sequence === devicesSequence.current) setDevicesError(explainError(error, "연결된 기기를 확인하지 못했습니다. 매장 PC 연결을 확인하고 다시 눌러 주세요.")); }
    finally { if (mountedRef.current && sequence === devicesSequence.current) setDevicesLoading(false); }
  }
  async function loadHistory() {
    const scope = customer.id, generation = visibilityGeneration.current, sequence = ++historySequence.current;
    if (!current(scope, generation)) return;
    setHistoryLoading(true); setHistoryError("");
    try {
      const result = await api.list({ customerId: scope });
      if (!current(scope, generation) || sequence !== historySequence.current) return;
      if (!Array.isArray(result?.documents)) throw new Error("Invalid history reply");
      setHistory(result.documents);
    } catch (error) { if (current(scope, generation) && sequence === historySequence.current) setHistoryError(explainError(error, "서명 이력을 확인하지 못했습니다. 기존 이력은 지워지지 않았습니다. 다시 확인해 주세요.")); }
    finally { if (mountedRef.current && sequence === historySequence.current) setHistoryLoading(false); }
  }
  async function readDocument(id) {
    const scope = customer.id, generation = visibilityGeneration.current, sequence = ++readSequence.current;
    if (!current(scope, generation)) return;
    setReading(true); setDetailError("");
    try {
      const result = await api.read(id);
      if (!current(scope, generation) || sequence !== readSequence.current) return;
      if (result?.id !== id || result?.document?.customer?.id !== scope) throw new Error("Invalid document reply");
      setDetail(result); setTab("document");
    } catch (error) { if (current(scope, generation) && sequence === readSequence.current) setDetailError(explainError(error, "선택한 서명 원문을 확인하지 못했습니다. 매장 PC 연결을 확인하고 다시 눌러 주세요.")); }
    finally { if (mountedRef.current && sequence === readSequence.current) setReading(false); }
  }
  useEffect(() => { if (active) { loadDevices(); loadHistory(); } }, [active, customer.id]);

  function edit(setter, value) { if (!frozen) { setter(value); setDraftDirty(true); setError(""); } }
  function requestClose() {
    if (actionRef.current) return;
    if (dirty) setCloseConfirm(true); else callbacks.current.onClose?.();
  }
  function keepFocus(event) {
    if (event.key !== "Tab") return;
    const scope = closeConfirm ? dialogRef.current.querySelector(".signature-workspace-close-confirm") : endConfirm ? dialogRef.current.querySelector(".signature-workspace-end-confirm") : dialogRef.current;
    const controls = [...scope.querySelectorAll("button, input, textarea, select, a[href], [tabindex='0']")].filter(node => !node.matches(":disabled") && node.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }
  useEffect(() => {
    if (closeConfirm) dialogRef.current?.querySelector(".signature-workspace-close-confirm button")?.focus();
    else if (endConfirm) dialogRef.current?.querySelector(".signature-workspace-end-confirm button")?.focus();
    else if (confirmationWasOpen.current && activeRef.current) dialogRef.current?.querySelector(".signature-workspace-close")?.focus();
    confirmationWasOpen.current = closeConfirm || endConfirm;
  }, [closeConfirm, endConfirm]);

  async function prepare(event) {
    event.preventDefault();
    if (actionRef.current || !activeRef.current) return;
    const scope = customer.id, generation = visibilityGeneration.current;
    let payload = prepareRequestRef.current;
    if (!payload) {
      if (!deviceId || !devices.some(device => device.deviceId === deviceId)) { setError("문서를 보여 줄 연결된 휴대기기를 선택해 주세요."); return; }
      if (kind === "privacy_consent" && (Object.values(operator).some(value => !value.trim()) || !care.name.trim() || !care.content.trim())) { setError("운영 사업체·대표·개인정보 문의 담당·연락처와 안내할 관리명·내용을 모두 적어 주세요."); return; }
      if (kind === "benefit_ack" && (!selectedEntries.length || selectedEntries.some(id => !candidates.some(entry => entry.id === id)))) { setError("현재 확인된 이용 내역을 한 건 이상 선택해 주세요. 목록이 바뀌었다면 선택을 다시 확인해 주세요."); return; }
      payload = { requestId: newRequest("signature-prepare"), customerId: scope, targetDeviceId: deviceId, kind,
        ...(kind === "privacy_consent" ? { consentFields: { operator: Object.fromEntries(Object.entries(operator).map(([key, value]) => [key, value.trim()])), care: Object.fromEntries(Object.entries(care).map(([key, value]) => [key, value.trim()])), requiresGuardian: guardianRequired || guardian } } : kind === 'ledger_ack' ? { ledgerSnapshot } : { entryIds: [...selectedEntries] }),
        ...(attachmentReason.trim() ? { attachmentReason: attachmentReason.trim() } : {}) };
      prepareRequestRef.current = payload; setPreparePending(true);
    }
    actionRef.current = "prepare"; setBusy("prepare"); setError(""); setNotice("");
    try {
      const result = await api.prepare(payload);
      if (!current(scope, generation)) return;
      if (!result?.id || result.state !== "prepared" || result.document?.customer?.id !== scope || result.document?.kind !== payload.kind) throw new Error("Invalid preparation reply");
      prepareRequestRef.current = null; setPreparePending(false); setDraftDirty(false);
      setDetail({ ...result, submission: null, endedAt: null }); setTab("document");
      setNotice("문서를 준비했습니다. 휴대기기에서 직원이 고객 확인 화면을 열고 문서의 고객 이름을 확인한 뒤 고객에게 건네 주세요.");
      await loadHistory();
    } catch (error) {
      if (current(scope, generation)) {
        const rejected = error?.preparationNotSent === true || PREPARATION_REJECTION_CODES.has(error?.code);
        if (rejected) { prepareRequestRef.current = null; setPreparePending(false); }
        setError(explainError(error, rejected
          ? "문서를 준비하지 못했습니다. 입력 내용은 유지됩니다. 내용과 기기를 확인하고 다시 준비해 주세요."
          : "문서 준비 결과를 아직 확인하지 못했습니다. 입력 내용은 유지됩니다. 같은 요청으로 다시 확인해 주세요."));
      }
    }
    finally { actionRef.current = null; if (mountedRef.current && customerRef.current === scope) setBusy(null); }
  }

  async function endCustomerScreen() {
    if (actionRef.current || !activeRef.current || !detail) return;
    const scope = customer.id, generation = visibilityGeneration.current, id = detail.id;
    let payload = endRequestsRef.current.get(id);
    if (!payload) { payload = { id, requestId: newRequest("signature-end") }; endRequestsRef.current.set(id, payload); }
    setEndPending(previous => new Set([...previous, id])); setEndConfirm(false); setError(""); setNotice(""); setBusy("end"); actionRef.current = "end";
    try {
      const result = await api.end(payload);
      if (!current(scope, generation)) return;
      if (result?.id !== id || result.state !== "ended" || result.requestId !== payload.requestId) throw new Error("Invalid end reply");
      endRequestsRef.current.delete(id); setEndPending(previous => { const next = new Set(previous); next.delete(id); return next; }); setEndedIds(previous => new Set([...previous, id]));
      setNotice("고객 화면 종료를 확인했습니다. 저장된 문서와 서명 이력은 그대로 남습니다. 휴대기기가 PC와 연결되면 직원 화면으로 돌아갑니다.");
      await loadHistory(); await readDocument(id);
    } catch (error) { if (current(scope, generation)) setError(explainError(error, "고객 화면 종료 결과를 아직 확인하지 못했습니다. 종료를 다시 누르면 같은 요청으로 확인합니다.")); }
    finally { actionRef.current = null; if (mountedRef.current && customerRef.current === scope) setBusy(null); }
  }

  const detailEnded = Boolean(detail && (detail.endedAt || endedIds.has(detail.id)));
  const outstanding = history.filter(row => !row.endedAt && !endedIds.has(row.id));
  const detailDevice = history.find(row => row.id === detail?.id)?.targetDeviceId ?? (detail?.id && !detail.endedAt ? deviceId : "");
  return <dialog ref={dialogRef} className="customer-signature-workspace" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); if (closeConfirm) setCloseConfirm(false); else if (endConfirm) setEndConfirm(false); else requestClose(); }} onKeyDown={keepFocus}>
    <header className="signature-workspace-header"><div><p>{storeName || "매장 PC"} · {customer.name}</p><h2 id={titleId}>고객 서명 문서</h2></div><button type="button" className="signature-workspace-close" aria-label="고객 서명 문서 닫기" onClick={requestClose} disabled={Boolean(busy)}><X size={22} /></button></header>
    <nav className="signature-workspace-tabs" aria-label="고객 서명 작업">
      <button type="button" aria-pressed={tab === "prepare"} onClick={() => setTab("prepare")}>문서 준비</button>
      <button type="button" aria-pressed={tab === "document"} onClick={() => setTab("document")} disabled={!detail}>원문 확인</button>
      <button type="button" aria-pressed={tab === "history"} onClick={() => setTab("history")}>서명 이력{history.length ? ` (${history.length})` : ""}</button>
    </nav>
    <div className="signature-workspace-content">
      <p className="signature-workspace-privacy">문서 전체와 서명 원본은 이 매장 PC에 보관하며 본사로 보내지 않습니다.</p>
      {notice && <p className="signature-workspace-notice" role="status">{notice}</p>}
      {error && <p className="signature-workspace-error" role="alert">{error}</p>}
      {detailError && <p className="signature-workspace-error" role="alert">{detailError}</p>}
      {tab === "prepare" && <form className="signature-workspace-preparation" onSubmit={prepare} noValidate>
        <fieldset disabled={frozen}><legend>1. 문서와 기기 선택</legend>
          <label>문서 종류<select value={kind} onChange={event => edit(setKind, event.target.value)}><option value="privacy_consent">개인정보 선택 확인</option><option value="benefit_ack">확정 이용 내역 확인</option>{ledgerSnapshot && <option value="ledger_ack">관리금·잔금 확인</option>}</select></label>
          <label>고객에게 건넬 휴대기기<select value={deviceId} onChange={event => edit(setDeviceId, event.target.value)} disabled={devicesLoading}><option value="">연결된 기기를 선택하세요</option>{devices.map(device => <option key={device.deviceId} value={device.deviceId}>{signatureDeviceLabel(device)}</option>)}</select></label>
          <div className="signature-workspace-inline"><button type="button" onClick={loadDevices} disabled={devicesLoading}>{devicesLoading ? "기기 확인 중…" : "연결된 기기 다시 확인"}</button>{!devicesLoading && !devicesError && devices.length === 0 && <span>연결된 휴대기기가 없습니다. 매장의 기기 연결을 먼저 확인해 주세요.</span>}</div>
          {devicesError && <p className="signature-workspace-error" role="alert">{devicesError}</p>}
        </fieldset>
        {outstanding.length > 0 && <p className="signature-workspace-notice">이 고객의 미종료 화면이 {outstanding.length}건 있습니다. <button type="button" onClick={() => setTab("history")}>서명 이력에서 확인</button></p>}
        {kind === "privacy_consent" ? <fieldset disabled={frozen}><legend>2. 실제 안내 내용</legend>
          <div className="signature-workspace-grid">
            {[["businessName", "운영 사업체"], ["representative", "대표 성명"], ["contactName", "개인정보 문의 담당"], ["contact", "개인정보 문의 연락처"]].map(([key, label]) => <label key={key}>{label} <span className="signature-workspace-required">필수</span><input value={operator[key]} maxLength={200} autoComplete="off" onChange={event => edit(setOperator, previous => ({ ...previous, [key]: event.target.value }))} /></label>)}
          </div>
          <label>안내할 관리명 <span className="signature-workspace-required">필수</span><input value={care.name} maxLength={200} onChange={event => edit(setCare, previous => ({ ...previous, name: event.target.value }))} /></label>
          <label>안내할 관리 내용 <span className="signature-workspace-required">필수</span><textarea value={care.content} rows={4} maxLength={4000} onChange={event => edit(setCare, previous => ({ ...previous, content: event.target.value }))} /></label>
          <p className="signature-workspace-help">실제로 설명할 수기·운동 내용이나 사용 제품·기기 등을 적어 주세요. 이곳에는 고객의 상세 건강 상태를 적지 않습니다.</p>
          <div className="signature-workspace-grid"><label>관리 부위·운동 형태 <span>선택</span><input value={care.area} maxLength={500} onChange={event => edit(setCare, previous => ({ ...previous, area: event.target.value }))} /></label><label>적용 관리일·기간 <span>선택</span><input value={care.day} maxLength={200} onChange={event => edit(setCare, previous => ({ ...previous, day: event.target.value }))} /></label></div>
          <label className="signature-workspace-check"><input type="checkbox" checked={guardianRequired || guardian} disabled={guardianRequired} onChange={event => edit(setGuardian, event.target.checked)} /><span>만 14세 미만 고객의 법정대리인 확인</span></label>
          <p className="signature-workspace-help">{guardianRequired ? "등록된 생년월일이 만 14세 미만이므로 법정대리인이 성명·관계·연락처를 적고 서명합니다." : "고객의 생년월일을 확인하고 만 14세 미만이면 법정대리인 확인을 선택해 주세요."}</p>
          <p className="signature-workspace-notice">고객은 일반정보와 건강정보를 각각 동의하거나 거절할 수 있습니다. 새 서명만으로 기존 건강정보 활용을 중단하거나 재개하지 않습니다. 선택 결과를 확인하고 기존 고객자료 활용 절차에서 처리해 주세요.</p>
        </fieldset> : kind === 'ledger_ack' ? <section aria-label="서명할 장부 금액"><CustomerSignatureDocument document={{ kind: 'ledger_ack', title: '관리금·잔금 확인', customer: { name: customer.name }, ledger: ledgerSnapshot }} readOnly /></section> : <fieldset disabled={frozen}><legend>2. 확정된 이용 내역 선택</legend>
          <p>서명으로 이용권을 다시 차감하거나 결제하지 않습니다. 아래에서 이미 확정한 사용 내역을 고르면 매장 PC가 원문을 확인하여 금액·횟수와 사용 전후 잔액을 준비합니다.</p>
          {visitId && <p className="signature-workspace-help">현재 선택한 방문의 이용 내역을 표시합니다.</p>}
          {candidates.length ? <div className="signature-workspace-candidates">{candidates.map(entry => {
            const account = accountMap.get(entry.accountId);
            return <label key={entry.id} className="signature-workspace-candidate"><input type="checkbox" checked={selectedEntries.includes(entry.id)} onChange={event => edit(setSelectedEntries, previous => event.target.checked ? [...previous, entry.id] : previous.filter(id => id !== entry.id))} /><span><strong>{account?.name || entry.accountName || "이용권 이름 확인 필요"}</strong><span>{entry.programNameSnapshot || entry.programName || "프로그램 확인 필요"} · {displayDate(entry.occurredAt ?? entry.createdAt)}</span></span><strong>{usageLabel(entry, account)}</strong></label>;
          })}</div> : <p className="signature-workspace-empty">서명을 연결할 확정 이용 내역이 없습니다. 이용 내역을 먼저 확인해 주세요.</p>}
        </fieldset>}
        <fieldset disabled={frozen}><legend>3. 필요한 추가 설명</legend><label>서명 연결 사유 <span>선택</span><textarea value={attachmentReason} rows={2} maxLength={500} onChange={event => edit(setAttachmentReason, event.target.value)} /></label><p className="signature-workspace-help">이전 이용 내역을 나중에 확인받는 경우 등 필요한 설명만 남겨 주세요.</p></fieldset>
        {preparePending && !busy && <p className="signature-workspace-notice">준비 결과가 확인될 때까지 같은 내용과 같은 요청으로 다시 확인합니다. 이력에서도 준비된 문서를 확인할 수 있습니다.</p>}
        <div className="signature-workspace-actions"><button type="submit" className="signature-workspace-primary" disabled={Boolean(busy) || reading}>{busy === "prepare" ? "문서 준비 확인 중…" : preparePending ? "같은 문서 준비 요청 다시 확인" : "문서 준비하고 원문 확인"}</button></div>
      </form>}
      {tab === "history" && <section aria-label="고객 서명 이력"><div className="signature-workspace-section-heading"><h3>서명 이력</h3><button type="button" onClick={loadHistory} disabled={historyLoading || Boolean(busy)}>{historyLoading ? "이력 확인 중…" : "서명 이력 새로고침"}</button></div>
        {historyError && <p className="signature-workspace-error" role="alert">{historyError}</p>}
        {!historyLoading && !historyError && history.length === 0 && <p className="signature-workspace-empty">이 고객의 서명 문서가 아직 없습니다.</p>}
        <div className="signature-workspace-history">{history.map(row => <article key={row.id}>
          <div><strong>{kindName(row.kind)}</strong><span>{displayDate(row.createdAt, true)}</span><span>{devices.find(device => device.deviceId === row.targetDeviceId)?.displayName || "이전에 지정한 기기"}</span></div>
          <div><strong>{stateName(row.state)}</strong><span>{row.endedAt || endedIds.has(row.id) ? "고객 화면 종료됨" : "고객 화면 미종료"}</span><span>보관기간 도래일: {displayDate(row.retention?.scheduledDeletionDate)}</span>{row.attachmentReason && <p>{row.attachmentReason}</p>}</div>
          <button type="button" onClick={() => readDocument(row.id)} disabled={reading || Boolean(busy)}>{reading ? "원문 확인 중…" : "원문·서명 확인"}</button>
        </article>)}</div>
      </section>}
      {tab === "document" && detail && <section className="signature-workspace-detail" aria-label="선택한 서명 원문">
        <div className="signature-workspace-section-heading"><div><h3>{stateName(detail.state)}</h3><p>{detailEnded ? "고객 화면 종료됨" : "고객 화면은 PC에서 종료할 때까지 유지됩니다."}{detailDevice && ` · ${devices.find(device => device.deviceId === detailDevice)?.displayName || "지정한 기기"}`}</p></div>
          <div className="signature-workspace-actions"><button type="button" onClick={() => { loadHistory(); readDocument(detail.id); }} disabled={reading || Boolean(busy)}>{reading ? "저장 상태 확인 중…" : "서명 상태 새로고침"}</button><button type="button" className="signature-workspace-primary" disabled={detailEnded || Boolean(busy) || reading} onClick={() => endPending.has(detail.id) ? endCustomerScreen() : setEndConfirm(true)}>{busy === "end" ? "고객 화면 종료 확인 중…" : endPending.has(detail.id) ? "같은 고객 화면 종료 요청 다시 확인" : "PC에서 고객 화면 종료"}</button></div>
        </div>
        <RetentionNotice retention={detail.document.retention} />
        {detail.document.kind === "privacy_consent" && <p className="signature-workspace-notice">‘동의하지 않음’도 고객이 서명으로 확인한 유효한 선택입니다. 선택 결과를 확인하고 기존 고객자료 활용 절차에 반영해 주세요. 이 문서 저장만으로 활용 중단·재개가 자동 실행되지 않습니다.</p>}
        {detail.document.attachmentReason && <p className="signature-workspace-attachment"><strong>서명 연결 사유</strong> {detail.document.attachmentReason}</p>}
        {detail.submission && <section className="signature-workspace-saved-signature" aria-label="매장 PC에 저장된 서명"><h4>저장된 선택 확인</h4>
          <dl><div><dt>확인 시각</dt><dd>{displayDate(detail.submission.submittedAt ?? detail.submission.signedAt, true)}</dd></div><div><dt>서명자</dt><dd>{detail.submission.signer?.role === "guardian" ? "법정대리인 · " : "고객 · "}{detail.submission.signer?.name || "서명하지 않음"}</dd></div>{detail.submission.signer?.role === "guardian" && <><div><dt>고객과의 관계</dt><dd>{detail.submission.signer.relationship}</dd></div><div><dt>법정대리인 연락처</dt><dd>{detail.submission.signer.contact}</dd></div></>}</dl>
          {typeof detail.submission.signaturePng === "string" && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(detail.submission.signaturePng) ? <img src={detail.submission.signaturePng} alt="고객이 확인한 서명 원본" /> : <p>서명 그림 없이 의사 확인만 기록되었습니다.</p>}
        </section>}
        <CustomerSignatureDocument document={detail.document} choices={detail.submission?.choices ?? {}} readOnly />
      </section>}
    </div>
    {(closeConfirm || endConfirm) && <div className="signature-workspace-confirm-backdrop"><section className={closeConfirm ? "signature-workspace-close-confirm" : "signature-workspace-end-confirm"} role="alertdialog" aria-modal="true" aria-label={closeConfirm ? "작성 중인 서명 문서 닫기 확인" : "고객 화면 종료 확인"}>
      <h3>{closeConfirm ? "이 창을 닫으시겠습니까?" : "휴대기기의 고객 화면을 종료할까요?"}</h3>
      <p>{closeConfirm ? "아직 준비하지 않은 입력은 이 창을 닫으면 사라집니다. 준비 결과가 불확실한 요청은 다시 열어 서명 이력에서 확인해 주세요. 이 창을 닫아도 휴대기기의 고객 화면은 종료되지 않습니다." : "고객에게서 휴대기기를 돌려받은 뒤 종료해 주세요. 이 버튼은 고객 화면을 닫고 직원 화면으로 돌아가도록 확인하는 기능이며, 저장된 서명을 삭제하지 않습니다. 아직 보내지 않은 서명은 고객 화면 종료 시 사라질 수 있습니다."}</p>
      <div className="signature-workspace-actions"><button type="button" onClick={() => { setCloseConfirm(false); setEndConfirm(false); }}>계속 확인</button><button type="button" className="signature-workspace-primary" onClick={closeConfirm ? () => callbacks.current.onClose?.() : endCustomerScreen}>{closeConfirm ? "입력 창 닫기" : "고객 화면 종료 확인"}</button></div>
    </section></div>}
  </dialog>;
}
