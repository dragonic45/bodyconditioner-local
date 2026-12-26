import { BirthdayPicker } from './BirthdayPicker.jsx';
import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle, UserPlus, WarningCircle, X } from "@phosphor-icons/react";
import { CustomerQuickSwitch } from './CustomerQuickSwitch.jsx';
import { matchesCustomerIdentity } from './domain/customerIdentityLabel.js';
import { surveyWrittenAt, surveyWrittenLabel } from './domain/surveyIntakeDates.js';
import { useSurveyIntakeFeed } from './useSurveyIntakeFeed.js';
import "./CustomerBasicRegistration.css";

const emptyDraft = { name: "", birth: "", phone: "" };

function createRequestId() {
  return globalThis.crypto?.randomUUID?.() ?? `basic-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalizeDigits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

function normalizeBirth(value) {
  const digits = normalizeDigits(value);
  if (digits.length !== 8) return digits;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
}

function validateDraft(draft) {
  const name = String(draft.name ?? "").trim();
  const birthDigits = normalizeDigits(draft.birth);
  const phoneDigits = normalizeDigits(draft.phone);
  if (!name) return "이름을 입력해주세요.";
  if (draft.birth) {
    if (birthDigits.length !== 8) return "생년월일을 끝까지 선택하거나 선택을 지워주세요.";
    const year = Number(birthDigits.slice(0, 4));
    const month = Number(birthDigits.slice(4, 6));
    const day = Number(birthDigits.slice(6, 8));
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "생년월일 날짜를 확인해주세요.";
  }
  if (draft.phone && (!/^[\d -]+$/.test(draft.phone) || phoneDigits.length < 10 || phoneDigits.length > 11)) return "연락처는 숫자 10~11자리로 입력해주세요.";
  return "";
}

function errorMessage(error) {
  if (error?.code === "AUTH" || error?.code === "LOCAL_AUTH_REQUIRED") return "현재 직원 로그인과 매장을 다시 확인해주세요. 입력 내용은 그대로 유지됩니다.";
  if (error?.code === "CUSTOMER_BASIC_REVIEW_INVALID") return "같은 번호의 기존 고객을 다시 확인한 뒤 신규 등록을 눌러주세요.";
  if (error?.code === "CUSTOMER_BASIC_REQUEST_CHANGED") return "저장 요청 내용이 바뀌었습니다. 입력을 확인하고 다시 눌러주세요.";
  if (error?.code === "CUSTOMER_BASIC_INPUT") return "이름·생년월일·연락처를 확인해주세요.";
  return error?.message ?? "저장하지 못했습니다. 입력은 그대로 유지됩니다.";
}

function formatCustomerLine(customer) {
  return `${customer.birth || "생년월일 미입력"} · ${customer.phone || "연락처 미입력"}`;
}

export function CustomerBasicRegistration({
  storeId,
  registrationScope,
  customers = [],
  archivedCustomers = [],
  saveCustomerBasic,
  onRegistered,
  onSelectCustomer,
  onDirtyChange,
  disabled = false,
  triggerHidden = false,
  onOpenReady = null,
  returnFocusRef = null,
  surveyApi = null,
  onLinkedExisting = null,
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);
  const [requestId, setRequestId] = useState(createRequestId);
  const [separateRequestId, setSeparateRequestId] = useState(createRequestId);
  const [review, setReview] = useState(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [finding, setFinding] = useState(false), [surveyQuery, setSurveyQuery] = useState('');
  const [surveyChoice, setSurveyChoice] = useState(null), [existingChoice, setExistingChoice] = useState(null);
  const [pendingLink, setPendingLink] = useState(null);
  const openerRef = useRef(null);
  const closeRef = useRef(null);
  const firstInputRef = useRef(null);
  const scope = useMemo(() => ({ registrationScope, surveyApi, storeId, disabled }), [registrationScope, surveyApi, storeId, disabled]);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const mounted = useRef(true);
  const savingRef = useRef(false);
  const allCustomers = useMemo(() => [...customers, ...archivedCustomers], [customers, archivedCustomers]);
  const showSurveySearch = Boolean(surveyApi?.listIntakes && surveyApi?.readIntake && surveyApi?.linkIntake);
  const feed = useSurveyIntakeFeed(surveyApi, { active: open && finding && showSurveySearch && !disabled, scope: registrationScope });
  const shownSurveys = feed.items.filter(item => !item.customerId && matchesCustomerIdentity(item, surveyQuery));
  const draftHasContent = Boolean(draft.name || draft.birth || draft.phone || review || surveyChoice || pendingLink);
  const dirty = open && (
    draftHasContent
    || saving
  );

  useEffect(() => {
    if (!open) return undefined;
    const timer = window.setTimeout(() => firstInputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  useEffect(() => {
    if (!open) return;
    setOpen(false);
    setSaving(false);
    savingRef.current = false;
    setError("");
    setStatus("");
    setReview(null);
    setDraft(emptyDraft);
    resetSurvey();
    setRequestId(createRequestId());
    setSeparateRequestId(createRequestId());
  }, [scope]);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const returnFocus = () => window.setTimeout(() => (returnFocusRef?.current ?? openerRef.current)?.focus(), 0);

  function resetSurvey() {
    setFinding(false); setSurveyQuery(''); setSurveyChoice(null); setExistingChoice(null); setPendingLink(null);
  }

  const resetDraft = () => {
    setDraft(emptyDraft);
    setReview(null);
    setRequestId(createRequestId());
    setSeparateRequestId(createRequestId());
    resetSurvey();
  };

  const discardAndClose = () => {
    setOpen(false);
    setError("");
    setStatus("");
    resetDraft();
    returnFocus();
  };

  const keepWriting = () => window.setTimeout(() => firstInputRef.current?.focus(), 0);

  const close = ({ force = false } = {}) => {
    if (savingRef.current) return false;
    if (!force && draftHasContent && typeof window.confirm === "function"
      && !window.confirm(pendingLink ? '기본정보는 보관됩니다. 나중에 전체 설문에서 고객을 연결할 수 있습니다. 닫을까요?'
        : "입력 중인 기본정보가 저장되지 않았습니다. 계속 작성하려면 취소를 눌러주세요. 입력을 버리고 닫을까요?")) {
      keepWriting();
      return false;
    }
    discardAndClose();
    return true;
  };

  const openDialog = () => {
    if (disabled) return;
    setOpen(true);
    setError("");
    setStatus("");
  };
  const openCurrent = useRef(openDialog);
  openCurrent.current = openDialog;
  useEffect(() => {
    onOpenReady?.(() => openCurrent.current());
    return () => onOpenReady?.(null);
  }, [onOpenReady]);

  const patchDraft = (field, value) => {
    setDraft((current) => ({ ...current, [field]: value }));
    setError("");
    setStatus("");
    setReview(null);
    setRequestId(createRequestId());
    setSeparateRequestId(createRequestId());
  };

  const includeSurveyField = (field, value) => patchDraft(field, field === 'birth' ? normalizeBirth(value) : normalizeDigits(value));
  const assertUnlinkedSurvey = async (id, owner) => {
    if (!owner.surveyApi || owner.disabled) throw new Error('현재 매장 설문에 다시 연결해 주세요.');
    const result = await owner.surveyApi.readIntake(id);
    if (!mounted.current || scopeRef.current !== owner) return false;
    if (result?.id !== id || result.receipt?.storeId && result.receipt.storeId !== owner.storeId || result.customerId) {
      throw new Error('이 설문의 고객 연결 상태가 바뀌었습니다. 목록에서 다시 확인해 주세요.');
    }
    return true;
  };
  const finish = async (customer, owner, previous = null, existing = false) => {
    if (!mounted.current || scopeRef.current !== owner) return;
    if (surveyChoice || previous) {
      const link = previous ?? { customer, existing, id: surveyChoice.id, requestId: createRequestId() };
      setPendingLink(link);
      try {
        if (!owner.surveyApi || owner.disabled) throw new Error('매장 설문 연결을 다시 확인해 주세요.');
        await owner.surveyApi.linkIntake({ id: link.id, customerId: customer.id, requestId: link.requestId });
      } catch {
        if (scopeRef.current === owner) setError(link.existing ? '설문 연결을 확인하지 못했습니다. 다시 시도하거나 전체 설문에서 연결 상태를 확인해 주세요.'
          : '고객 기본정보는 보관됐습니다. 설문 연결을 다시 눌러 완료해 주세요.');
        return;
      }
    }
    if (!mounted.current || scopeRef.current !== owner) return;
    discardAndClose();
    if (existing) onLinkedExisting?.(customer);
    else onRegistered?.(customer);
  };

  const submit = async (event) => {
    event.preventDefault();
    if (savingRef.current || !saveCustomerBasic || disabled) return;
    const validation = pendingLink ? '' : validateDraft(draft);
    if (validation) { setError(validation); return; }
    const scope = scopeRef.current;
    savingRef.current = true;
    setSaving(true); setError(""); setStatus("저장 중입니다.");
    const input = {
      requestId,
      storeId,
      name: draft.name.trim(),
      birth: normalizeBirth(draft.birth),
      phone: normalizeDigits(draft.phone),
    };
    try {
      if (pendingLink) { await finish(pendingLink.customer, scope, pendingLink, pendingLink.existing); return; }
      if (surveyChoice && !await assertUnlinkedSurvey(surveyChoice.id, scope)) return;
      const result = await saveCustomerBasic(input);
      if (scopeRef.current !== scope) return;
      if (result?.status === "phone_candidates") {
        setReview(result);
        setSeparateRequestId(createRequestId());
        setStatus("같은 연락처를 쓰는 고객이 있습니다. 이름과 생년월일을 확인해주세요.");
        return;
      }
      if (result?.status === "created" && result.customer) {
        await finish(result.customer, scope);
        return;
      }
      setError("저장 결과를 확인하지 못했습니다. 다시 눌러주세요.");
    } catch (caught) {
      if (scopeRef.current === scope) setError(errorMessage(caught));
    } finally {
      if (scopeRef.current === scope) setSaving(false);
      if (scopeRef.current === scope) savingRef.current = false;
    }
  };

  const createSeparate = async () => {
    if (savingRef.current || !review) return;
    const scope = scopeRef.current;
    savingRef.current = true;
    setSaving(true); setError(""); setStatus("다른 고객으로 새로 등록 중입니다.");
    try {
      if (surveyChoice && !await assertUnlinkedSurvey(surveyChoice.id, scope)) return;
      const result = await saveCustomerBasic({
        requestId: separateRequestId,
        storeId,
        name: draft.name.trim(),
        birth: normalizeBirth(draft.birth),
        phone: normalizeDigits(draft.phone),
        sharedPhoneReviewId: review.requestId,
      });
      if (scopeRef.current !== scope) return;
      if (result?.status === "phone_candidates") {
        setReview(result);
        setSeparateRequestId(createRequestId());
        setStatus("후보 목록이 바뀌었습니다. 다시 확인해주세요.");
        return;
      }
      if (result?.status === "created" && result.customer) {
        await finish(result.customer, scope);
        return;
      }
      setError("저장 결과를 확인하지 못했습니다. 다시 눌러주세요.");
    } catch (caught) {
      if (scopeRef.current === scope) {
        if (caught?.code === "CUSTOMER_BASIC_REVIEW_INVALID") {
          setReview(null);
          setRequestId(createRequestId());
          setSeparateRequestId(createRequestId());
          setStatus("");
        }
        setError(errorMessage(caught));
      }
    } finally {
      if (scopeRef.current === scope) setSaving(false);
      if (scopeRef.current === scope) savingRef.current = false;
    }
  };

  const selectExisting = async (candidate) => {
    if (savingRef.current || pendingLink) return;
    if (draftHasContent && typeof window.confirm === "function"
      && !window.confirm("기존 고객을 선택하면 입력 중인 신규 등록 내용은 닫습니다. 기존 고객을 선택할까요?")) {
      keepWriting();
      return;
    }
    const existing = allCustomers.find((customer) => customer.id === candidate.id) ?? candidate;
    if (surveyChoice) {
      const owner = scopeRef.current;
      if (!customers.some(customer => customer.id === existing.id && customer.storeId === storeId && !customer.deletedAt && !customer.archivedAt)) {
        setError('현재 매장의 활성 고객을 선택해 주세요.'); return;
      }
      savingRef.current = true; setSaving(true); setError('');
      try {
        if (await assertUnlinkedSurvey(surveyChoice.id, owner)) await finish(existing, owner, null, true);
      } catch (caught) { if (scopeRef.current === owner) setError(errorMessage(caught)); }
      finally { if (scopeRef.current === owner) { savingRef.current = false; setSaving(false); } }
      return;
    }
    if (onSelectCustomer?.(existing) === false) {
      keepWriting();
      return;
    }
    close({ force: true });
  };

  const canSave = Boolean(storeId && saveCustomerBasic) && !disabled;

  return (
    <>
      <button
        ref={openerRef}
        className="primary-button compact"
        type="button"
        onClick={openDialog}
        hidden={triggerHidden}
        style={triggerHidden ? { display: 'none' } : undefined}
        disabled={!canSave}
      >
        <UserPlus size={18} /> 기본정보 등록
      </button>
      {open && (
        <div
          className="modal-backdrop customer-basic-backdrop"
          role="presentation"
          onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            close();
          }}
        >
          <section className="editor-modal customer-basic-modal" role="dialog" aria-modal="true" aria-labelledby="customer-basic-title">
            <button ref={closeRef} className="icon-button modal-close" type="button" aria-label="기본정보 등록창 닫기" disabled={saving} onClick={close}><X size={19} /></button>
            <div className="modal-heading">
              <span className="eyebrow">CUSTOMERS</span>
              <h2 id="customer-basic-title">고객 기본정보 등록</h2>
              <p>이름으로 등록할 수 있습니다. 생년월일과 연락처는 나중에 확인해도 됩니다.</p>
            </div>
            <form onSubmit={submit}>
              {showSurveySearch && !pendingLink && <section className="customer-basic-survey">
                <button type="button" className="secondary-button" aria-expanded={finding} disabled={saving} onClick={() => setFinding(value => !value)}>설문 찾기</button>
                {finding && <>
                  <label>미연결 설문 검색 <input type="search" value={surveyQuery} placeholder="이름 또는 연락처" disabled={saving} onChange={event => setSurveyQuery(event.target.value)} /></label>
                  {feed.error && <p role="alert">{feed.error}</p>}
                  <ul>{shownSurveys.slice(0, 30).map(item => <li key={item.id}>
                    <button type="button" className="secondary-button" disabled={saving} aria-pressed={surveyChoice?.id === item.id} onClick={() => {
                      setSurveyChoice(item); setExistingChoice(null); setFinding(false); setError('');
                      if (!draft.name.trim() && item.name) patchDraft('name', item.name);
                    }}><strong>{item.name || '이름 미입력'}</strong><span>{surveyWrittenLabel(surveyWrittenAt(item.writtenAt,item.submittedAt))} · {formatCustomerLine(item)}</span></button>
                  </li>)}</ul>
                  {!shownSurveys.length && !feed.error && <p role="status">{feed.loading ? '설문을 확인하고 있습니다.' : '조건에 맞는 미연결 설문이 없습니다.'}</p>}
                  {shownSurveys.length > 30 && <p>이름이나 연락처를 검색하면 원하는 설문을 더 쉽게 찾을 수 있습니다.</p>}
                </>}
                {surveyChoice && <div className="customer-basic-survey-choice">
                  <strong>{surveyChoice.name || '이름 미입력'} · {surveyWrittenLabel(surveyWrittenAt(surveyChoice.writtenAt,surveyChoice.submittedAt))}</strong>
                  {surveyChoice.birth && <button type="button" className="secondary-button" disabled={saving} onClick={() => includeSurveyField('birth', surveyChoice.birth)}>설문 생년월일 사용</button>}
                  {surveyChoice.phone && <button type="button" className="secondary-button" disabled={saving} onClick={() => includeSurveyField('phone', surveyChoice.phone)}>설문 연락처 사용</button>}
                  <button type="button" className="quiet-button" disabled={saving} onClick={() => { setSurveyChoice(null); setExistingChoice(null); }}>설문 선택 해제</button>
                  <CustomerQuickSwitch customers={customers} customer={existingChoice} storeId={storeId} includeArchived={false} disabled={saving} onSelect={setExistingChoice} />
                  {existingChoice && <button type="button" className="secondary-button" disabled={saving} onClick={() => void selectExisting(existingChoice)}>이 기존 고객에 설문 연결</button>}
                </div>}
              </section>}
              <fieldset className="customer-basic-fields" disabled={saving || Boolean(pendingLink)}>
                <label className="field customer-basic-name">이름
                  <input ref={firstInputRef} value={draft.name} maxLength={50} autoComplete="off" onChange={(event) => patchDraft("name", event.target.value)} />
                </label>
                <div className="field birthday-field"><span>생년월일 <small>(선택)</small></span><BirthdayPicker value={draft.birth} onChange={birth=>patchDraft("birth",birth)} disabled={saving}/></div>
                <label className="field">연락처 <small>(선택)</small>
                  <input aria-label="연락처" value={draft.phone} maxLength={13} inputMode="numeric" autoComplete="off" placeholder="01012345678" onChange={(event) => patchDraft("phone", event.target.value)} />
                </label>
              </fieldset>
              <p className="customer-basic-note">같은 가족 연락처를 사용할 수 있습니다. 기존 기록을 이어갈 때는 아래 후보에서 이름과 생년월일을 확인하고 기존 고객을 선택해주세요.</p>
              {!pendingLink && review?.candidates?.length > 0 && (
                <section className="customer-basic-candidates" aria-labelledby="customer-basic-candidate-title">
                  <div className="customer-basic-candidate-heading">
                    <WarningCircle size={20} />
                    <div>
                      <h3 id="customer-basic-candidate-title">같은 연락처의 기존 고객</h3>
                      <p>전화번호만으로 자동 선택하거나 합치지 않습니다.</p>
                    </div>
                  </div>
                  <div className="customer-basic-candidate-list">
                    {review.candidates.map((candidate) => (
                      <article key={candidate.id}>
                        <div><strong>{candidate.name || "이름 미입력"}</strong><small>{formatCustomerLine(candidate)}{candidate.archived ? " · 보관됨" : ""}</small></div>
                        <button type="button" className="secondary-button compact" disabled={saving} onClick={() => selectExisting(candidate)}>기존 고객 선택</button>
                      </article>
                    ))}
                  </div>
                  <button type="button" className="primary-button customer-basic-separate" disabled={saving} onClick={createSeparate}>
                    다른 사람으로 신규 등록
                  </button>
                </section>
              )}
              {error && <p className="form-error" role="alert">{error}</p>}
              {status && !error && <p className="customer-basic-status" role="status"><CheckCircle size={17} />{status}</p>}
              <div className="modal-actions customer-basic-actions">
                <button type="button" className="secondary-button" disabled={saving} onClick={close}>취소</button>
                <button type="submit" className="primary-button" disabled={saving}>{saving ? "저장 중" : pendingLink ? '설문 연결 다시 시도' : surveyChoice ? '신규 등록하고 설문 연결' : "기본정보 등록"}</button>
              </div>
            </form>
          </section>
        </div>
      )}
    </>
  );
}
