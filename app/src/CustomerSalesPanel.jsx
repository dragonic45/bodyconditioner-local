import { useEffect, useMemo, useState } from "react";
import { ChartLineUp, CurrencyKrw, LockKey, Plus, Receipt, X } from "@phosphor-icons/react";
import { getActiveSaleRecords, getRestorableSaleRecords } from "./domain/salesAnalytics.js";
import { MoneyField } from "./MoneyField.jsx";
import { formatWon, formatWonWithHint } from "./money.js";
import { getActiveLoginStaffMembers, getEmploymentLabel, getStaffRoleLabel, resolveCurrentStaff } from "./staffIdentityUi.js";
import { shopDateKey } from "./shopDate.js";
import { SaleHistory } from "./SaleHistory.jsx";

const NOOP = () => {};
const LINKED_ACTION_REASONS = Object.freeze({
  cancel: ["입력 오류", "고객 요청", "프로그램 변경", "기타"],
  correct: ["금액 오입력", "할인·마일리지 조정", "프로그램 변경", "기타"],
  restore: ["취소 오류", "고객 요청 변경", "기록 복구", "기타"],
});

function createSalesIntentId(prefix = "internal-sale") {
  const random = Math.random().toString(36).slice(2, 10).toUpperCase();
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

function formatMoney(value) {
  return formatWon(Number(value) || 0, "0원");
}

function SalesMoneyField({ label, value, onChange, required = false, hint = null }) {
  return (
    <MoneyField
      label={label}
      draft={value}
      min={0}
      required={required}
      className="benefit-field"
      note={hint}
      onDraftChange={(nextDraft) => onChange(nextDraft)}
    />
  );
}

function formatDate(value) {
  return String(value ?? "").slice(0, 10) || "날짜 없음";
}

function makeDraft({ customerId, actor, programs, visits }) {
  const program = programs.find((item) => item.active !== false) ?? programs[0] ?? null;
  const visit = visits[0] ?? null;
  const responsibleStaffId = visit?.responsibleStaffId ?? actor?.id ?? actor?.staffId ?? "";
  return {
    intentId: createSalesIntentId("internal-sale"),
    customerId,
    visitId: visit?.id ?? "",
    programId: program?.id ? String(program.id) : "",
    occurredAt: shopDateKey(),
    listPrice: program?.price ?? 0,
    internalSaleAmount: program?.price ?? 0,
    discountAmount: 0,
    mileageAmount: 0,
    serviceAmount: 0,
    responsibleStaffId,
    note: "",
  };
}

function visitLabel(visit, fallback = "방문") {
  return `${formatDate(visit?.date)} · ${visit?.round || fallback}`;
}

function staffLabel(staffId, staffMembers, actor, role = "therapist") {
  const id = String(staffId ?? "").trim();
  if (!id) return "책임관리사 미지정";
  const matched = staffMembers.some((staff) => String(staff?.id ?? staff?.staffId ?? "").trim() === id);
  const actorMatches = String(actor?.id ?? actor?.staffId ?? "").trim() === id;
  if (!matched && !actorMatches) return id;
  const staff = resolveCurrentStaff({ staffMembers, actor: actorMatches ? actor : { id, role }, role });
  const state = staff.employmentState && staff.employmentState !== "active" ? ` · ${getEmploymentLabel(staff.employmentState)}` : "";
  return `${staff.name} · ${getStaffRoleLabel(staff.role, { short: true })}${state}`;
}

export function CustomerSalesPanel({
  customer = null,
  visits = [],
  programs = [],
  actor = null,
  staffMembers = [],
  salesLedgerEntries = [],
  recordInternalSale = null,
  reverseInternalSale = null,
  correctInternalSale = null,
  notify = NOOP,
  onDirtyChange = NOOP,
}) {
  const customerId = String(customer?.id ?? "");
  const actorId = String(actor?.id ?? actor?.staffId ?? "").trim();
  const customerVisits = useMemo(() => visits
    .filter((visit) => !visit.deletedAt && String(visit.customerId) === customerId)
    .sort((a, b) => String(b.date ?? b.createdAt).localeCompare(String(a.date ?? a.createdAt))), [customerId, visits]);
  const customerLedgerEntries = useMemo(() => salesLedgerEntries
    .filter((entry) => String(entry.customerId) === customerId), [customerId, salesLedgerEntries]);
  const customerSales = useMemo(() => getActiveSaleRecords(customerLedgerEntries)
    .sort((a, b) => String(b.occurredAt ?? b.createdAt).localeCompare(String(a.occurredAt ?? a.createdAt))), [customerLedgerEntries]);
  const restorableSales = useMemo(() => getRestorableSaleRecords(customerLedgerEntries)
    .sort((a, b) => String(b.occurredAt ?? b.createdAt).localeCompare(String(a.occurredAt ?? a.createdAt))), [customerLedgerEntries]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => makeDraft({ customerId, actor, programs, visits: customerVisits }));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [linkedDraft, setLinkedDraft] = useState(null);
  const [linkedDirty, setLinkedDirty] = useState(false);
  const [linkedError, setLinkedError] = useState("");
  const visiblePrograms = programs.filter((program) => !program.deletedAt && program.active !== false);
  const activeStaffCandidates = useMemo(() => {
    const active = getActiveLoginStaffMembers(staffMembers);
    const actorId = String(actor?.id ?? actor?.staffId ?? "").trim();
    if (!actorId || active.some((staff) => staff.id === actorId)) return active;
    return [resolveCurrentStaff({ staffMembers, actor, role: actor?.role }), ...active];
  }, [actor, staffMembers]);
  const selectedVisit = customerVisits.find((visit) => String(visit.id) === String(draft.visitId)) ?? null;
  const linkedVisitResponsibleStaffId = selectedVisit?.responsibleStaffId ?? "";
  const responsibleStaffReadonly = Boolean(linkedVisitResponsibleStaffId);
  const connected = Boolean(customerId && actorId && typeof recordInternalSale === "function");
  const linkedActionConnected = Boolean(
    customerId
    && actorId
    && typeof reverseInternalSale === "function"
    && typeof correctInternalSale === "function",
  );
  const total = customerSales.reduce((sum, entry) => sum + (Number(entry.internalSaleAmount) || 0), 0);
  const visitById = useMemo(
    () => new Map(customerVisits.map((visit) => [String(visit.id), visit])),
    [customerVisits],
  );

  useEffect(() => {
    setOpen(false);
    setDirty(false);
    setError("");
    setLinkedDraft(null);
    setLinkedDirty(false);
    setLinkedError("");
    setDraft(makeDraft({ customerId, actor, programs, visits: customerVisits }));
  }, [actor?.id, customerId]);

  useEffect(() => {
    onDirtyChange((open && dirty) || (Boolean(linkedDraft) && linkedDirty));
  }, [dirty, linkedDirty, linkedDraft, open, onDirtyChange]);

  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  function openDrawer() {
    setDraft(makeDraft({ customerId, actor, programs, visits: customerVisits }));
    setError("");
    setDirty(false);
    setOpen(true);
  }

  function closeDrawer(force = false) {
    if (!force && dirty && !window.confirm("입력 중인 내부 판매 기록이 저장되지 않았습니다. 닫으시겠습니까?")) return;
    setOpen(false);
    setDirty(false);
    setError("");
  }

  function patch(field, value) {
    setDirty(true);
    setDraft((current) => {
      if (field !== "programId") return { ...current, [field]: value };
      const program = visiblePrograms.find((item) => String(item.id) === String(value));
      return {
        ...current,
        programId: value,
        listPrice: program?.price ?? current.listPrice,
        internalSaleAmount: program?.price ?? current.internalSaleAmount,
      };
    });
  }

  function patchVisit(value) {
    setDirty(true);
    setDraft((current) => {
      const visit = customerVisits.find((item) => String(item.id) === String(value));
      return {
        ...current,
        visitId: value,
        responsibleStaffId: visit?.responsibleStaffId ?? current.responsibleStaffId ?? actor?.id ?? actor?.staffId ?? "",
      };
    });
  }

  function validate() {
    if (!draft.programId) return "프로그램을 선택하세요.";
    if (!draft.occurredAt) return "기록일을 선택하세요.";
    for (const field of ["listPrice", "internalSaleAmount", "discountAmount", "mileageAmount", "serviceAmount"]) {
      if (draft[field] === "" || !Number.isFinite(Number(draft[field])) || Number(draft[field]) < 0) return "금액은 0 이상 숫자로 입력하세요.";
    }
    return "";
  }

  function entryProgramSnapshot(entry) {
    const program = visiblePrograms.find((item) => String(item.id) === String(entry.programId));
    return program ?? {
      id: entry.programId,
      name: entry.nameSnapshot ?? entry.programId,
      category: entry.categorySnapshot ?? "미분류",
      duration: entry.durationSnapshot ?? null,
      price: entry.listPrice ?? entry.listPriceSnapshot ?? 0,
    };
  }

  function entryVisitLabel(entry) {
    const visitId = String(entry?.visitId ?? "").trim();
    if (!visitId) return "연결 없음";
    const visit = visitById.get(visitId);
    return visit ? `연결 방문 ${visitLabel(visit)}` : `연결 방문 ${visitId}`;
  }

  async function submit(event) {
    event.preventDefault();
    const validation = validate();
    if (validation) {
      setError(validation);
      return;
    }
    const program = visiblePrograms.find((item) => String(item.id) === String(draft.programId));
    setSaving(true);
    setError("");
    try {
      await recordInternalSale({
        ...draft,
        occurredAt: `${draft.occurredAt}T00:00:00.000Z`,
        programSnapshot: program,
        listPrice: Number(draft.listPrice),
        internalSaleAmount: Number(draft.internalSaleAmount),
        discountAmount: Number(draft.discountAmount),
        mileageAmount: Number(draft.mileageAmount),
        serviceAmount: Number(draft.serviceAmount),
        responsibleStaffId: String(draft.responsibleStaffId ?? ""),
      }, actor);
      notify("고객 내부 판매 기록을 저장했습니다.");
      closeDrawer(true);
    } catch (caught) {
      setError(caught?.message ?? "내부 판매 기록을 저장하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  }

  function openLinkedAction(entry, action) {
    setLinkedDraft({
      entry,
      action,
      reasonCode: "",
      reasonNote: "",
      programId: String(entry.programId ?? ""),
      listPrice: Number(entry.listPrice ?? entry.listPriceSnapshot ?? 0),
      internalSaleAmount: Number(entry.internalSaleAmount) || 0,
      discountAmount: Number(entry.discountAmount) || 0,
      mileageAmount: Number(entry.mileageAmount) || 0,
      serviceAmount: Number(entry.serviceAmount) || 0,
    });
    setLinkedDirty(false);
    setLinkedError("");
  }

  function patchLinked(field, value) {
    setLinkedDirty(true);
    setLinkedDraft((current) => current ? { ...current, [field]: value } : current);
  }

  function patchLinkedProgram(programId) {
    const program = visiblePrograms.find((item) => String(item.id) === String(programId));
    setLinkedDirty(true);
    setLinkedDraft((current) => current ? {
      ...current,
      programId: String(programId),
      listPrice: program?.price ?? current.listPrice,
      internalSaleAmount: program?.price ?? current.internalSaleAmount,
    } : current);
  }

  function closeLinkedAction(force = false) {
    if (!force && linkedDirty && !window.confirm("입력 중인 취소·정정·복원 내용이 저장되지 않았습니다. 닫으시겠습니까?")) return;
    setLinkedDraft(null);
    setLinkedDirty(false);
    setLinkedError("");
  }

  async function postLinkedAction(event) {
    event.preventDefault();
    if (!linkedActionConnected || !linkedDraft) return;
    const { entry, action, reasonCode, reasonNote } = linkedDraft;
    const actionLabel = { cancel: "취소", correct: "정정", restore: "복원" }[action] ?? "처리";
    if (!reasonCode) {
      setLinkedError(`${actionLabel} 사유를 선택하세요.`);
      return;
    }
    if (reasonCode === "기타" && !reasonNote.trim()) {
      setLinkedError("기타 사유를 짧게 입력하세요.");
      return;
    }
    if (action === "correct") {
      if (!linkedDraft.programId) {
        setLinkedError("정정 후 프로그램을 선택하세요.");
        return;
      }
      for (const field of ["listPrice", "internalSaleAmount", "discountAmount", "mileageAmount", "serviceAmount"]) {
        if (linkedDraft[field] === "" || !Number.isFinite(Number(linkedDraft[field])) || Number(linkedDraft[field]) < 0) {
          setLinkedError("정정 후 금액은 모두 0 이상 숫자로 입력하세요.");
          return;
        }
      }
    }
    const combinedReason = reasonNote.trim() ? `${reasonCode} · ${reasonNote.trim()}` : reasonCode;
    const originalProgramSnapshot = {
      id: entry.programId,
      name: entry.nameSnapshot ?? entry.programNameSnapshot ?? entry.programId,
      category: entry.categorySnapshot ?? entry.programCategorySnapshot ?? "미분류",
      duration: entry.durationSnapshot ?? null,
      price: entry.listPrice ?? entry.listPriceSnapshot ?? 0,
    };
    const correctedProgram = String(linkedDraft.programId) === String(entry.programId)
      ? originalProgramSnapshot
      : (visiblePrograms.find((item) => String(item.id) === String(linkedDraft.programId)) ?? originalProgramSnapshot);
    setSaving(true);
    setLinkedError("");
    try {
      const mutation = action === "correct" ? correctInternalSale : reverseInternalSale;
      await mutation({
        customerId,
        visitId: entry.visitId ?? "",
        action,
        originalEntryId: entry.id,
        intentId: createSalesIntentId(`${action}-internal-sale`),
        programSnapshot: action === "correct" ? correctedProgram : entryProgramSnapshot(entry),
        listPrice: action === "correct" ? Number(linkedDraft.listPrice) : Number(entry.listPrice ?? entry.listPriceSnapshot ?? 0),
        internalSaleAmount: action === "correct" ? Number(linkedDraft.internalSaleAmount) : Number(entry.internalSaleAmount) || 0,
        discountAmount: action === "correct" ? Number(linkedDraft.discountAmount) : Number(entry.discountAmount) || 0,
        mileageAmount: action === "correct" ? Number(linkedDraft.mileageAmount) : Number(entry.mileageAmount) || 0,
        serviceAmount: action === "correct" ? Number(linkedDraft.serviceAmount) : Number(entry.serviceAmount) || 0,
        responsibleStaffId: entry.responsibleStaffId ?? entry.salesStaffId ?? entry.careStaffId ?? "",
        reasonCode: action,
        reasonNote: combinedReason,
      }, actor);
      notify(`내부 판매 ${actionLabel} 기록을 연결했습니다.`);
      closeLinkedAction(true);
    } catch (caught) {
      setLinkedError(caught?.message ?? "내부 판매 연결 기록을 저장하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="customer-sales-panel" aria-label={`${customer?.name ?? "고객"} 내부 판매 기록`}>
      <div className="customer-sales-heading">
        <div><span className="eyebrow">INTERNAL SALES</span><h2>내부 판매 기록</h2><p>실제 결제 처리와 분리된 직원용 수기 기록이며 다른 기기로 전송되지 않습니다.</p></div>
        <button className="secondary-button compact" type="button" onClick={openDrawer}><Plus size={17} /> 내부판매 입력</button>
      </div>
      <div className="customer-sales-summary">
        <article><span>기록 건수</span><strong>{customerSales.length}건</strong></article>
        <article><span>수기 입력 합계</span><strong>{formatMoney(total)}</strong></article>
        <article><span>최근 프로그램</span><strong>{customerSales[0]?.nameSnapshot ?? "아직 없음"}</strong></article>
      </div>
      {customerSales.length === 0 ? (
        <div className="customer-sales-empty"><ChartLineUp size={25} weight="duotone" /><span>아직 내부 판매 기록이 없습니다.</span></div>
      ) : (
        <div className="customer-sales-list">
          {customerSales.map((entry) => (
            <article key={entry.id}>
              <time dateTime={entry.occurredAt ?? entry.createdAt}>{formatDate(entry.occurredAt ?? entry.createdAt)}</time>
              <strong>{entry.nameSnapshot ?? entry.programId}</strong>
              <span>{formatMoney(entry.internalSaleAmount)} · {entryVisitLabel(entry)} · 책임 {staffLabel(entry.responsibleStaffId ?? entry.salesStaffId ?? entry.careStaffId, staffMembers, actor)} · 할인 {formatMoney(entry.discountAmount)} · 마일리지 사용액(원) {formatMoney(entry.mileageAmount)} · 서비스 {formatMoney(entry.serviceAmount)}</span>
              <div className="customer-sales-actions">
                <button type="button" disabled={saving || !linkedActionConnected} onClick={() => openLinkedAction(entry, "cancel")}>취소</button>
                <button type="button" disabled={saving || !linkedActionConnected} onClick={() => openLinkedAction(entry, "correct")}>정정</button>
              </div>
              <SaleHistory entries={customerLedgerEntries} entryId={entry.id} actorLabel={(id) => id ? staffLabel(id, staffMembers, actor) : "작성자 미기록"} />
            </article>
          ))}
        </div>
      )}
      {restorableSales.length > 0 && (
        <details className="customer-sales-cancelled">
          <summary>취소 기록 {restorableSales.length}건 · 필요 시 복원</summary>
          <div className="customer-sales-list cancelled">
            {restorableSales.map((entry) => (
              <article key={entry.id}>
                <time dateTime={entry.occurredAt ?? entry.createdAt}>{formatDate(entry.occurredAt ?? entry.createdAt)}</time>
                <strong>{entry.nameSnapshot ?? entry.programNameSnapshot ?? entry.programId}</strong>
                <span>{formatMoney(entry.internalSaleAmount)} · {entryVisitLabel(entry)} · {entry.reasonNote || "취소 사유 기록"}</span>
                <div className="customer-sales-actions">
                  <button type="button" disabled={saving || !linkedActionConnected} onClick={() => openLinkedAction(entry, "restore")}>복원</button>
                </div>
                <SaleHistory entries={customerLedgerEntries} entryId={entry.id} actorLabel={(id) => id ? staffLabel(id, staffMembers, actor) : "작성자 미기록"} />
              </article>
            ))}
          </div>
        </details>
      )}
      {!connected && <div className="benefit-storage-state warning"><LockKey size={18} /><span>직원 actor와 저장 함수 연결 전이라 내부판매 입력은 비활성 상태입니다.</span></div>}

      {open && (
        <div className="benefit-drawer-backdrop" role="presentation" onMouseDown={() => !saving && closeDrawer()}>
          <section className="benefit-drawer customer-sales-drawer" role="dialog" aria-modal="true" aria-labelledby="customer-sales-title" onMouseDown={(event) => event.stopPropagation()}>
            <header className="benefit-drawer-header">
              <div><span className="eyebrow">MANUAL INTERNAL SALE</span><h2 id="customer-sales-title">내부 판매 기록 입력</h2></div>
              <button className="benefit-icon-button" type="button" onClick={() => closeDrawer()} disabled={saving} aria-label="내부 판매 기록 닫기"><X size={22} /></button>
            </header>
            <div className="benefit-drawer-body">
            <form className="benefit-action-form" onSubmit={submit}>
              <section className="benefit-form-section">
                <div className="benefit-form-section-title"><span><Receipt size={18} /></span><div><h3>기록 항목</h3><p>고객 응대와 혜택 판단을 위한 내부 수기 금액입니다.</p></div></div>
                <div className="benefit-form-grid">
                  <label className="benefit-field"><span>프로그램<em>필수</em></span><select value={draft.programId} onChange={(event) => patch("programId", event.target.value)}>{visiblePrograms.map((program) => <option key={program.id} value={program.id}>{program.name}</option>)}</select></label>
                  <label className="benefit-field"><span>연결 방문</span><select value={draft.visitId} onChange={(event) => patchVisit(event.target.value)}><option value="">방문 연결 없음</option>{customerVisits.map((visit, index) => <option key={visit.id} value={visit.id}>{formatDate(visit.date)} · {customerVisits.length - index}회차</option>)}</select></label>
                  <label className="benefit-field"><span>기록일<em>필수</em></span><input type="date" value={draft.occurredAt} onChange={(event) => patch("occurredAt", event.target.value)} /></label>
                  {responsibleStaffReadonly ? (
                    <div className="benefit-field readonly-staff-field"><span>책임관리사</span><strong>{staffLabel(linkedVisitResponsibleStaffId, staffMembers, actor)}</strong><small>{visitLabel(selectedVisit)}에 저장된 책임관리사 기준</small></div>
                  ) : (
                    <label className="benefit-field"><span>책임관리사</span><select value={draft.responsibleStaffId} onChange={(event) => patch("responsibleStaffId", event.target.value)}><option value="">선택 필요</option>{activeStaffCandidates.map((staff) => <option key={staff.id} value={staff.id}>{staff.name} · {getStaffRoleLabel(staff.role, { short: true })}</option>)}</select></label>
                  )}
                  <SalesMoneyField label="정가 기준" value={draft.listPrice} onChange={(value) => patch("listPrice", value)} />
                  <SalesMoneyField label="내부 판매액" value={draft.internalSaleAmount} onChange={(value) => patch("internalSaleAmount", value)} />
                  <SalesMoneyField label="할인" value={draft.discountAmount} onChange={(value) => patch("discountAmount", value)} />
                  <SalesMoneyField label="마일리지 사용액(원)" value={draft.mileageAmount} hint="혜택 마일리지(P) 내역과 자동 연결하지 않는 내부판매 기준값입니다." onChange={(value) => patch("mileageAmount", value)} />
                  <SalesMoneyField label="서비스" value={draft.serviceAmount} onChange={(value) => patch("serviceAmount", value)} />
                  <label className="benefit-field full"><span>사유·메모</span><textarea value={draft.note} onChange={(event) => patch("note", event.target.value)} /></label>
                </div>
              </section>
              <div className="benefit-boundary-note"><CurrencyKrw size={18} /><span><strong>결제 처리가 아닙니다.</strong> 영수증, 카드 승인, 현금영수증 기능 없이 직원용 내부 기준값만 저장합니다.</span></div>
              {error && <div className="benefit-form-message error" role="alert"><span>{error}</span></div>}
              <div className="benefit-form-actions"><span>{dirty ? "미저장 입력 있음" : "입력 대기"}</span><button className="primary-button" type="submit" disabled={!connected || saving}>{saving ? "저장 중" : "내부 판매 저장"}</button></div>
            </form>
            </div>
          </section>
        </div>
      )}
      {linkedDraft && (
        <div className="customer-sales-action-backdrop" role="presentation" onMouseDown={() => !saving && closeLinkedAction()}>
          <section className="customer-sales-action-dialog" role="dialog" aria-modal="true" aria-labelledby="customer-sales-action-title" onMouseDown={(event) => event.stopPropagation()}>
            <header>
              <div><span className="eyebrow">LINKED SALES EVENT</span><h2 id="customer-sales-action-title">내부 판매 {({ cancel: "취소", correct: "정정", restore: "복원" })[linkedDraft.action]}</h2></div>
              <button type="button" onClick={() => closeLinkedAction()} disabled={saving} aria-label="내부 판매 연결 기록 닫기"><X size={21} /></button>
            </header>
            <form onSubmit={postLinkedAction}>
              <div className="customer-sales-action-source">
                <span>{formatDate(linkedDraft.entry.occurredAt ?? linkedDraft.entry.createdAt)}</span>
                <strong>{linkedDraft.entry.nameSnapshot ?? linkedDraft.entry.programNameSnapshot ?? linkedDraft.entry.programId}</strong>
                <b>{formatWonWithHint(Number(linkedDraft.entry.internalSaleAmount) || 0, "0원")}</b>
              </div>
              {linkedDraft.action === "correct" && (
                <section className="benefit-form-section">
                  <div className="benefit-form-section-title"><span>1</span><div><h3>정정 후 내용</h3><p>프로그램과 금액별 변경 전·후를 확인한 뒤 새 변경 내역으로 연결합니다.</p></div></div>
                  <div className="benefit-form-grid">
                    <label className="benefit-field full"><span>프로그램<em>필수</em></span><select value={linkedDraft.programId} onChange={(event) => patchLinkedProgram(event.target.value)}>{!visiblePrograms.some((program) => String(program.id) === String(linkedDraft.entry.programId)) && <option value={linkedDraft.entry.programId}>{linkedDraft.entry.nameSnapshot ?? linkedDraft.entry.programNameSnapshot ?? linkedDraft.entry.programId} · 현재 숨김</option>}{visiblePrograms.map((program) => <option key={program.id} value={program.id}>{program.name}</option>)}</select></label>
                    <SalesMoneyField label="정가 기준" value={linkedDraft.listPrice} onChange={(value) => patchLinked("listPrice", value)} />
                    <SalesMoneyField label="내부 판매액" value={linkedDraft.internalSaleAmount} required onChange={(value) => patchLinked("internalSaleAmount", value)} />
                    <SalesMoneyField label="할인" value={linkedDraft.discountAmount} onChange={(value) => patchLinked("discountAmount", value)} />
                    <SalesMoneyField label="마일리지 사용액(원)" value={linkedDraft.mileageAmount} onChange={(value) => patchLinked("mileageAmount", value)} />
                    <SalesMoneyField label="서비스" value={linkedDraft.serviceAmount} onChange={(value) => patchLinked("serviceAmount", value)} />
                  </div>
                  <div className="benefit-boundary-note">
                    <Receipt size={18} />
                    <span><strong>변경 전</strong> {linkedDraft.entry.nameSnapshot ?? linkedDraft.entry.programNameSnapshot ?? linkedDraft.entry.programId} · 정가 {formatMoney(linkedDraft.entry.listPrice ?? linkedDraft.entry.listPriceSnapshot)} · 판매 {formatMoney(linkedDraft.entry.internalSaleAmount)} · 할인 {formatMoney(linkedDraft.entry.discountAmount)} · 마일리지 {formatMoney(linkedDraft.entry.mileageAmount)} · 서비스 {formatMoney(linkedDraft.entry.serviceAmount)}<br /><strong>변경 후</strong> {String(linkedDraft.programId) === String(linkedDraft.entry.programId) ? (linkedDraft.entry.nameSnapshot ?? linkedDraft.entry.programNameSnapshot ?? linkedDraft.entry.programId) : (visiblePrograms.find((program) => String(program.id) === String(linkedDraft.programId))?.name ?? linkedDraft.programId)} · 정가 {formatMoney(linkedDraft.listPrice)} · 판매 {formatMoney(linkedDraft.internalSaleAmount)} · 할인 {formatMoney(linkedDraft.discountAmount)} · 마일리지 {formatMoney(linkedDraft.mileageAmount)} · 서비스 {formatMoney(linkedDraft.serviceAmount)}</span>
                  </div>
                </section>
              )}
              <fieldset className="customer-sales-reason-options">
                <legend>사유 선택</legend>
                {LINKED_ACTION_REASONS[linkedDraft.action].map((reason) => <button key={reason} type="button" className={linkedDraft.reasonCode === reason ? "selected" : ""} aria-pressed={linkedDraft.reasonCode === reason} onClick={() => patchLinked("reasonCode", reason)}>{reason}</button>)}
              </fieldset>
              <label className="benefit-field"><span>{linkedDraft.reasonCode === "기타" ? "기타 사유" : "추가 메모"}{linkedDraft.reasonCode === "기타" && <em>필수</em>}</span><textarea value={linkedDraft.reasonNote} onChange={(event) => patchLinked("reasonNote", event.target.value)} placeholder="필요한 내용만 짧게 기록" /></label>
              {linkedError && <div className="benefit-form-message error" role="alert"><span>{linkedError}</span></div>}
              <footer><span>{linkedDirty ? "미저장 입력 있음" : "사유 선택 대기"}</span><button className="primary-button" type="submit" disabled={saving}>{saving ? "저장 중" : `${({ cancel: "취소", correct: "정정", restore: "복원" })[linkedDraft.action]} 기록 저장`}</button></footer>
            </form>
          </section>
        </div>
      )}
    </section>
  );
}

export default CustomerSalesPanel;
