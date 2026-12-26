import { isStoreManagerActor } from "./domain/masterStoreAccess.js";
import { useEffect, useId, useRef, useState } from "react";
import { MoneyField } from "./MoneyField.jsx";
import { formatWon } from "./money.js";
import { shopDateKey } from "./shopDate.js";
import { STAFF_INSURANCE_DEDUCTION_LABELS, validateStaffInsuranceDeductions } from "./domain/staffInsuranceDeductions.js";
import { StaffPayStatementDialog } from "./StaffPayStatementDialog.jsx";

const amountLabels = {
  paidAmountWon: "실제 지급액", grossWon: "실제 급여 총액", taxableAmountWon: "그중 실제 과세급여",
  nationalTaxWon: "실제 공제한 소득세 · 국세", localIncomeTaxWon: "실제 공제한 지방소득세",
};
const amountNotes = {
  paidAmountWon: "직원에게 실제로 지급한 금액", grossWon: "세금·보험 등 공제 전 금액",
  taxableAmountWon: "실제 급여 중 과세 대상으로 확인한 금액", nationalTaxWon: "급여에서 실제로 공제한 국세",
  localIncomeTaxWon: "국세와 구분해 남기는 금액",
};
const emptyFacts = () => ({ paidOn: null, grossWon: null, taxableAmountWon: null, paidAmountWon: null,
  nationalTaxWon: null, localIncomeTaxWon: null, reason: "" });
const money = value => value == null ? "미확인" : formatWon(value);
const stamp = value => new Date(value).toLocaleString("ko-KR");

export function paymentRecordGroups(records = []) {
  const groups = new Map();
  for (const row of records) {
    if (!groups.has(row.paymentId)) groups.set(row.paymentId, []);
    groups.get(row.paymentId).push(row);
  }
  return [...groups.values()].map(rows => {
    const revisions = [...rows].sort((a, b) => a.revision - b.revision);
    return { current: revisions.at(-1), previous: revisions.slice(0, -1).reverse() };
  }).sort((a, b) => String(b.current.recordedAt).localeCompare(String(a.current.recordedAt)) || a.current.paymentId.localeCompare(b.current.paymentId));
}

export function importPaymentReferenceAmounts(facts, reference, insuranceReference) {
  const next = { ...facts };
  for (const field of Object.keys(amountLabels)) if (reference.amounts[field] != null) next[field] = reference.amounts[field];
  if (insuranceReference?.state === "complete" && insuranceReference.deductionBreakdown)
    next.deductionBreakdown = structuredClone(insuranceReference.deductionBreakdown);
  return next;
}

export function paymentInsuranceBreakdownError(facts) {
  if (!Object.hasOwn(facts, "deductionBreakdown")) return "";
  try { validateStaffInsuranceDeductions(facts.deductionBreakdown, facts); return ""; }
  catch (error) { return error.message; }
}

export function StaffPaymentInsuranceBreakdown({ breakdown }) {
  if (!breakdown) return <p className="settlement-note">보험별 실제 공제 내역 미확인 · 기록 없음은 공제 0원이 아닙니다.</p>;
  return <div className="settlement-payment-insurance-list">{breakdown.insuranceItems.map((item, index) => <p key={index}>{STAFF_INSURANCE_DEDUCTION_LABELS[item.insurance] ?? "보험 종류 미확인"} · {item.coverageMonth || "적용 월 미확인"} · {money(item.amountWon)}</p>)}
    <p>기타 실제 공제 {money(breakdown.otherDeductionWon)}</p></div>;
}

export function StaffPaymentInsuranceEditor({ facts, coverageMonth, busy, onChange }) {
  const [editing, setEditing] = useState(false), value = facts.deductionBreakdown;
  const error = paymentInsuranceBreakdownError(facts);
  const change = next => onChange({ ...facts, deductionBreakdown: next });
  return <section className="settlement-payment-insurance"><h4>보험별 실제 공제 내역</h4>
    <StaffPaymentInsuranceBreakdown breakdown={value} />
    <p className="settlement-note">정산 금액 가져오기는 확정표에 명시된 이번 지급의 보험 내역을 함께 가져옵니다. 실제 내용이 다르면 아래에서 수정합니다.</p>
    {error && <p role="alert" className="business-error">{error}</p>}
    <button type="button" className="secondary-button" disabled={busy} aria-expanded={editing} onClick={() => {
      if (!value) change({ insuranceItems: [{ insurance: "", coverageMonth, amountWon: null }], otherDeductionWon: null });
      setEditing(previous => !previous);
    }}>{editing ? "보험 내역 수정 접기" : value ? "보험별 실제 공제액 수정" : "실제 보험 내역 입력"}</button>
    {editing && value && <div className="settlement-payment-insurance-editor">
      {value.insuranceItems.map((item, index) => <div className="settlement-payment-insurance-fields" key={index}>
        <label>실제 보험 {index + 1}<select value={item.insurance} disabled={busy} onChange={event => change({ ...value, insuranceItems: value.insuranceItems.map((old, at) => at === index ? { ...old, insurance: event.target.value } : old) })}><option value="">보험 종류 선택</option>{Object.entries(STAFF_INSURANCE_DEDUCTION_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        <label>보험 적용 월 {index + 1}<input type="month" disabled={busy} value={item.coverageMonth ?? ""} onChange={event => change({ ...value, insuranceItems: value.insuranceItems.map((old, at) => at === index ? { ...old, coverageMonth: event.target.value || null } : old) })} /></label>
        <MoneyField label={`보험 실제 공제액 ${index + 1}`} disabled={busy} value={item.amountWon} onChange={amountWon => change({ ...value, insuranceItems: value.insuranceItems.map((old, at) => at === index ? { ...old, amountWon } : old) })} />
        <button type="button" className="secondary-button" disabled={busy} aria-label={`보험 실제 공제 내역 ${index + 1} 제거`} onClick={() => change({ ...value, insuranceItems: value.insuranceItems.filter((_, at) => at !== index) })}>내역 제거</button>
      </div>)}
      <button type="button" className="secondary-button" disabled={busy || value.insuranceItems.length >= 50} onClick={() => change({ ...value, insuranceItems: [...value.insuranceItems, { insurance: "", coverageMonth, amountWon: null }] })}>보험 내역 추가</button>
      <MoneyField label="기타 실제 공제액" value={value.otherDeductionWon} disabled={busy} onChange={otherDeductionWon => change({ ...value, otherDeductionWon })} note="보험 외의 실제 공제입니다. 없음을 확인한 경우에만 0원을 입력합니다." />
    </div>}
  </section>;
}

export function paymentReferenceDifferences(facts, reference) {
  return Object.keys(amountLabels).filter(field => reference.amounts[field] != null && facts[field] != null && facts[field] !== reference.amounts[field]);
}

export function isPaymentDraftTargetStale(draft, records) {
  return !!draft?.correctsId && !paymentRecordGroups(records).some(group =>
    (group.current.id === draft.correctsId && group.current.status === "recorded") || group.current.intentId === draft.intentId);
}

function RecordFacts({ row }) {
  return <><p>실제 지급일 <strong>{row.facts.paidOn || "미확인"}</strong> · 참조한 정산표 {row.reference.settlementRevision}차</p>
    <dl className="settlement-payment-amounts">{Object.entries(amountLabels).map(([field, label]) => <div key={field}><dt>{label}</dt><dd>{money(row.facts[field])}</dd></div>)}</dl>
    <details><summary>보험별 실제 공제 내역 보기</summary><StaffPaymentInsuranceBreakdown breakdown={row.facts.deductionBreakdown} /></details>
    {row.facts.reason && <p className="settlement-payment-reason">사유: {row.facts.reason}</p>}
    <small>{row.revision}차 기록 · {stamp(row.recordedAt)} · 매장관리자 기록</small></>;
}

export function StaffPaymentRecordList({ records, reference, busy = false, onAction, onStatement, statementTargetId, statementBlocked = false }) {
  const groups = paymentRecordGroups(records);
  if (!groups.length) return <p className="settlement-note">미기록 · 실제 지급·공제 사실 미확인. 기록이 없다는 이유로 지급액을 0원으로 보지 않습니다.</p>;
  return <section className="settlement-payment-list" aria-label="이 직원·월의 실제 지급 기록"><h3>이 직원·월의 실제 기록</h3>
    <p className="settlement-note">현재 기록 {groups.filter(group => group.current.status === "recorded").length}건 · 잘못 기록 취소 {groups.filter(group => group.current.status === "voided").length}건. 서로 다른 지급은 각각 남깁니다.</p>
    {groups.map(({ current, previous }, index) => <article className="settlement-payment-record" key={current.paymentId}>
      <header><h4>지급 기록 {index + 1} · {current.status === "voided" ? "잘못 기록 취소" : "기록됨"}</h4>
        {onAction && current.status === "recorded" && <div className="business-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => onAction("correct", current)}>이 기록 정정</button><button type="button" className="secondary-button" disabled={busy} onClick={() => onAction("void", current)}>잘못 기록 취소</button></div>}</header>
      {current.reference.settlementId !== reference.settlementId && <p className="settlement-payment-reference-note">이 기록은 {current.reference.settlementRevision}차 확정표를 참조했습니다. 현재 보고 있는 {reference.settlementRevision}차 확정표로 자동 변경하지 않습니다.</p>}
      {current.status === "voided" && <p>아래는 취소한 기록의 원래 금액입니다. 현재 지급액 합계에 포함하지 않습니다. 실제 송금을 취소한 뜻이 아닙니다.</p>}
      <RecordFacts row={current} />
      {onStatement && <div className="business-actions"><button type="button" className="primary-button" data-statement-record={current.id}
        disabled={busy || statementBlocked && statementTargetId !== current.id} onClick={() => onStatement(current)}>{statementTargetId === current.id ? "명세서 입력·파일 이어보기" : current.status === "recorded" ? "이 지급의 명세서 만들기" : "당시 명세서 파일 보기"}</button></div>}
      {previous.length > 0 && <details><summary>이전 기록 {previous.length}개 보기</summary>{previous.map(row => <section className="settlement-payment-history" key={row.id}><h4>{row.revision}차 · {row.status === "voided" ? "잘못 기록 취소" : "이전 기록"}</h4><RecordFacts row={row} /></section>)}</details>}
    </article>)}
  </section>;
}

export function StaffPaymentRecordForm({ draft, busy, blocked = false, onChange, onImport, onSave, onReset }) {
  const { facts, reference, mode } = draft;
  const differences = paymentReferenceDifferences(facts, reference);
  const reasonRequired = mode !== "new" || differences.length > 0;
  const complete = !!facts.paidOn && Object.keys(amountLabels).every(field => facts[field] != null) && (!reasonRequired || !!facts.reason.trim()) && !paymentInsuranceBreakdownError(facts);
  return <form className="settlement-payment-form" onSubmit={event => { event.preventDefault(); onSave(); }}>
    <fieldset disabled={busy || blocked}><legend>{mode === "new" ? "실제 지급 한 건 입력" : mode === "correct" ? "기존 기록 정정" : "잘못 기록 취소 사유"}</legend>
      <p className="settlement-note">{mode === "new" ? "분할·추가 지급은 각각 기록합니다. 아래 금액이 이번 한 건에 해당하는지 확인해주세요." : "원래 기록은 보존하고 새 이력을 남깁니다."}</p>
      {mode !== "void" && <section className="settlement-payment-reference" aria-label="확정 정산표 참고 금액"><header><h3>{reference.settlementRevision}차 확정 정산표 참조</h3><button type="button" className="secondary-button" onClick={onImport}>정산 금액 가져오기</button></header>
        <p>공제 전 {money(reference.amounts.grossWon)} · 지급예정 {money(reference.amounts.paidAmountWon)}</p>
        <p>과세급여 {money(reference.amounts.taxableAmountWon)} · 소득세 {money(reference.amounts.nationalTaxWon)} · 지방소득세 {money(reference.amounts.localIncomeTaxWon)}</p>
        <small>확인된 금액만 입력칸에 가져옵니다. 미확인 금액과 실제 지급일은 자동으로 채우지 않으며, 가져오기만으로 기록이 저장되지 않습니다.</small></section>}
      {mode === "void" ? <p>실제 지급일 {facts.paidOn} · 실제 지급액 {money(facts.paidAmountWon)}인 기록을 잘못 기록한 것으로 남깁니다. 실제 송금 취소나 자료 삭제는 하지 않습니다.</p> : <div className="settlement-fields">
        <label>실제 지급일<input type="date" min="1900-01-01" max={shopDateKey()} value={facts.paidOn ?? ""} required onChange={event => onChange({ ...facts, paidOn: event.target.value || null })} /><small>정산 월과 달라도 실제 지급한 날짜를 남깁니다. 미래 날짜는 기록하지 않습니다.</small></label>
        {Object.entries(amountLabels).map(([field, label]) => <MoneyField key={field} label={label} aria-label={label} value={facts[field]} required disabled={busy} note={amountNotes[field]} onChange={value => onChange({ ...facts, [field]: value })} />)}
      </div>}
      {mode !== "void" && <StaffPaymentInsuranceEditor facts={facts} coverageMonth={reference.month} busy={busy} onChange={onChange} />}
      {reasonRequired && <div className="settlement-payment-difference"><label>{mode === "new" ? "확정표와 다른 이유" : mode === "correct" ? "정정 이유" : "잘못 기록한 이유"}<textarea rows={2} maxLength={1000} required value={facts.reason} onChange={event => onChange({ ...facts, reason: event.target.value })} /></label>
        {differences.length > 0 && mode !== "void" && <p>확정표와 다른 항목: {differences.map(field => amountLabels[field]).join(" · ")}</p>}</div>}
    </fieldset>
    <footer className="settlement-payment-actions"><p>기록만 남기며 송금·세무신고·납부를 실행하지 않습니다. 모르는 금액은 0원으로 채우지 않습니다.</p>
      <button type="button" className="secondary-button" disabled={busy} onClick={onReset}>입력 비우고 기록 보기</button>
      <button type="submit" className="primary-button" disabled={busy || blocked || !complete}>{busy ? "처리 중…" : mode === "new" ? "실제 지급·공제 기록 남기기" : mode === "correct" ? "정정 기록 남기기" : "잘못 기록 취소 남기기"}</button></footer>
  </form>;
}

export function StaffPaymentRecordsDialog({ settlement, loaded, draft, loading, saving, fresh, targetStale, error, message, onClose, onRefresh, onStart, onChange, onImport, onSave, onReset, onStatement, statementTargetId, statementBlocked = false, statementReturnId }) {
  const dialog = useRef(null), heading = useRef(null), titleId = useId(), descriptionId = useId();
  useEffect(() => {
    const node = dialog.current; node.showModal();
    const returned = [...node.querySelectorAll("[data-statement-record]")].find(button => button.dataset.statementRecord === statementReturnId);
    (returned ?? heading.current)?.focus();
    return () => node.close();
  }, []);
  return <dialog ref={dialog} className="settlement-payment-dialog" aria-labelledby={titleId} aria-describedby={descriptionId} onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}>
    <header className="settlement-payment-heading"><div><p>{settlement.snapshot.staff.name} · {settlement.month} · {settlement.revision}차 확정표</p><h2 ref={heading} tabIndex={-1} id={titleId}>실제 지급·공제 기록</h2></div><button type="button" className="secondary-button" disabled={saving} onClick={onClose}>입력 유지하고 돌아가기</button></header>
    <p id={descriptionId}>이미 지급한 날짜와 금액을 남깁니다. 참조한 확정 차수를 함께 보관하며, 이후 정산표 정정으로 실제 기록을 자동 변경하지 않습니다.</p>
    {loading && <p role="status">최신 확정표와 실제 기록을 확인하는 중입니다.</p>}
    {error && <p role="alert" className="business-error">{error}</p>}{message && <p role="status">{message}</p>}
    {(!fresh || error) && !loading && <button type="button" className="secondary-button" disabled={saving} onClick={onRefresh}>입력 유지 · 최신 기록 확인</button>}
    {statementBlocked && <p className="settlement-note">명세서 입력을 유지하고 있습니다. 같은 지급의 명세서를 이어 쓰거나 명세서 창에서 입력을 비운 뒤 다른 기록을 선택해주세요.</p>}
    {loaded && <StaffPaymentRecordList records={loaded.records} reference={loaded.reference} busy={loading || saving || !fresh || !!draft?.changed} onAction={statementBlocked ? null : onStart} onStatement={onStatement} statementTargetId={statementTargetId} statementBlocked={statementBlocked} />}
    {targetStale && <p role="alert" className="business-error">이 기록에 새 이력이 생겼습니다. 입력을 비우고 최신 기록에서 정정·취소를 다시 선택해주세요.</p>}
    {draft ? <StaffPaymentRecordForm draft={draft} busy={loading || saving} blocked={!fresh || targetStale} onChange={onChange} onImport={onImport} onSave={onSave} onReset={onReset} />
      : loaded && <div className="business-actions"><button type="button" className="primary-button" disabled={loading || saving || !fresh || statementBlocked} onClick={() => onStart("new")}>{loaded.records.length ? "추가 지급 기록 입력" : "실제 지급 기록 입력"}</button></div>}
  </dialog>;
}

export function StaffPaymentRecordsPanel({ api, actor, settlement, onGuardChange, payStatements, displayDefaults }) {
  const apiRef = useRef(api); apiRef.current = api;
  const [loaded, setLoaded] = useState(null), [open, setOpen] = useState(false), [draft, setDraft] = useState(null);
  const [loading, setLoading] = useState(false), [saving, setSaving] = useState(false), [fresh, setFresh] = useState(false);
  const [error, setError] = useState(""), [message, setMessage] = useState("");
  const [statementTarget, setStatementTarget] = useState(null), [statementOpen, setStatementOpen] = useState(false), [statementGuard, setStatementGuard] = useState(false);
  const statementReturn = useRef(null);
  const generation = useRef(0), loadSequence = useRef(0), pendingSave = useRef(false), opener = useRef(null), restoreFocus = useRef(false), draftRef = useRef(draft);
  draftRef.current = draft;
  const canUse = actor?.authenticated && isStoreManagerActor(actor) && actor.storeId === settlement.storeId;
  const guard = open || saving || !!draft?.changed || statementGuard;
  async function refresh() {
    const token = generation.current, sequence = ++loadSequence.current;
    setLoading(true); setFresh(false); setError("");
    try {
      const next = await apiRef.current.load({ settlementId: settlement.id });
      if (token !== generation.current || sequence !== loadSequence.current) return null;
      if (next.reference.settlementId !== settlement.id || next.reference.storeId !== actor.storeId || next.reference.staffId !== settlement.staffId || next.reference.month !== settlement.month
        || next.records.some(row => row.storeId !== actor.storeId || row.staffId !== settlement.staffId || row.month !== settlement.month))
        throw new Error("선택한 직원·월의 실제 기록인지 확인하지 못했습니다. 최신 기록을 다시 확인해주세요.");
      setLoaded(next); setFresh(true); return next;
    } catch (e) { if (token === generation.current && sequence === loadSequence.current) setError(e.message); return null; }
    finally { if (token === generation.current && sequence === loadSequence.current) setLoading(false); }
  }
  useEffect(() => {
    if (canUse) refresh();
    const changed = () => { if (canUse && !pendingSave.current) refresh(); };
    const identityChanged = () => { generation.current++; loadSequence.current++; setOpen(false); setStatementOpen(false); setFresh(false); setLoading(false); setSaving(false); setLoaded(null); setError("로그인 연결이 바뀌었습니다. 입력은 유지했으며 저장 전에 최신 기록을 다시 확인합니다."); };
    window.addEventListener("bc-business-updated", changed); window.addEventListener("bc-business-identity-changed", identityChanged);
    return () => { generation.current++; loadSequence.current++; window.removeEventListener("bc-business-updated", changed); window.removeEventListener("bc-business-identity-changed", identityChanged); };
  }, []);
  useEffect(() => { onGuardChange?.(guard); return () => onGuardChange?.(false); }, [guard, onGuardChange]);
  useEffect(() => {
    if (open) restoreFocus.current = true;
    else if (!saving && !statementOpen && restoreFocus.current) { restoreFocus.current = false; opener.current?.focus({ preventScroll: true }); }
  }, [open, saving, statementOpen]);
  useEffect(() => {
    if (!guard) return;
    const leave = event => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", leave); return () => window.removeEventListener("beforeunload", leave);
  }, [guard]);
  function start(mode, row, reference = loaded?.reference, insuranceReference = loaded?.insuranceReference) {
    if (!reference) return;
    setDraft({ mode, intentId: crypto.randomUUID(), reference: structuredClone(row?.reference ?? reference),
      insuranceReference: row && row.reference.settlementId !== reference.settlementId ? null : structuredClone(insuranceReference ?? null),
      correctsId: row?.id, facts: row ? structuredClone({ ...row.facts, reason: "" }) : emptyFacts(), changed: mode !== "new" });
    setMessage(""); setError("");
  }
  async function openRecords() {
    setOpen(true); setMessage("");
    const next = await refresh();
    if (next && !draftRef.current && !next.records.length) start("new", null, next.reference, next.insuranceReference);
  }
  function edit(facts) { setDraft(previous => ({ ...previous, facts, changed: true })); setError(""); setMessage(""); }
  const targetStale = !!loaded && isPaymentDraftTargetStale(draft, loaded.records);
  async function save() {
    if (pendingSave.current || !draft || !fresh || loading || targetStale) return;
    pendingSave.current = true; setSaving(true); setError(""); setMessage(""); const token = generation.current;
    try {
      await apiRef.current.save({ intentId: draft.intentId, reference: draft.reference, expectedVersion: loaded.version,
        facts: draft.facts, ...(draft.correctsId ? { correctsId: draft.correctsId } : {}), action: draft.mode === "void" ? "void" : "record" });
      if (token !== generation.current) return;
      setDraft(null); setMessage(draft.mode === "void" ? "잘못 기록한 사실을 새 이력으로 남겼습니다. 실제 송금은 취소하지 않았습니다." : draft.mode === "correct" ? "정정 기록을 저장했습니다. 이전 기록은 이력에 보존했습니다." : "실제 지급·공제 기록을 저장했습니다. 송금·신고·납부는 실행하지 않았습니다.");
      await refresh();
    } catch (e) { if (token === generation.current) { setError(e.message); if (["STAFF_PAYMENT_STALE", "STAFF_PAYMENT_CLEANED"].includes(e.code)) setFresh(false); } }
    finally { pendingSave.current = false; if (token === generation.current) setSaving(false); }
  }
  if (!canUse) return null;
  const groups = paymentRecordGroups(loaded?.records), active = groups.filter(group => group.current.status === "recorded");
  const statementStale = !!statementTarget && !!loaded && !groups.some(group => group.current.id === statementTarget.id && group.current.status === statementTarget.status);
  const openStatement = record => {
    if (statementGuard && statementTarget?.id !== record.id || saving || draft?.changed) return;
    statementReturn.current = record.id; setStatementTarget(record); setStatementOpen(true); setOpen(false);
  };
  return <section className="settlement-payment-entry" aria-label="실제 지급·공제 기록">
    <header><div><h3>실제 지급·공제 기록</h3><p>{loaded ? groups.length ? `현재 기록 ${active.length}건 · 잘못 기록 취소 ${groups.length - active.length}건` : "미기록 · 실제 지급·공제 사실 미확인" : loading ? "실제 기록 확인 중" : "실제 기록 확인 필요"}</p></div>
      <button ref={opener} type="button" className="primary-button" aria-haspopup="dialog" aria-expanded={open} disabled={saving} onClick={openRecords}>실제 지급·공제 기록 열기</button></header>
    {active.map(({ current }) => <p key={current.id}>{current.facts.paidOn} · 실제 지급액 {money(current.facts.paidAmountWon)} · {current.reference.settlementRevision}차 확정표 참조{current.reference.settlementId !== settlement.id ? " · 현재 보고 있는 확정표와 다른 차수" : ""}</p>)}
    <p className="settlement-note">실제 지급 뒤 지급일과 금액을 남깁니다. 금액은 확정표에서 가져와 차이만 고칠 수 있습니다. 세금 신고·납부 완료를 뜻하지 않습니다.</p>
    {!open && error && <p role="alert" className="business-error">{error}</p>}
    {!open && draft?.changed && <div className="business-actions"><p>저장하지 않은 입력을 유지하고 있습니다. 다시 열어 이어 쓰거나 입력을 비울 수 있습니다.</p><button type="button" className="secondary-button" disabled={saving} onClick={() => { setDraft(null); setError(""); }}>저장하지 않은 입력 비우기</button></div>}
    {statementTarget && !statementOpen && <div className="business-actions"><p>{statementGuard ? "명세서의 미저장 입력을 유지하고 있습니다." : "이전에 본 명세서의 입력과 당시 관리 파일을 다시 확인할 수 있습니다."}</p><button type="button" className="secondary-button" disabled={saving || !!draft?.changed} onClick={() => { setOpen(false); setStatementOpen(true); }}>명세서 입력·파일 이어보기</button></div>}
    {open && <StaffPaymentRecordsDialog settlement={settlement} loaded={loaded} draft={draft} loading={loading} saving={saving} fresh={fresh} targetStale={targetStale} error={error} message={message}
      onStatement={payStatements ? openStatement : undefined} statementTargetId={statementTarget?.id} statementBlocked={statementGuard} statementReturnId={statementReturn.current}
      onClose={() => setOpen(false)} onRefresh={refresh} onStart={start} onChange={edit} onImport={() => edit(importPaymentReferenceAmounts(draft.facts, draft.reference, draft.insuranceReference))} onSave={save} onReset={() => { setDraft(null); setError(""); setMessage(""); }} />}
    {statementTarget && payStatements && <StaffPayStatementDialog key={statementTarget.id} api={payStatements} record={statementTarget} displayDefaults={displayDefaults} open={statementOpen} recordsFresh={fresh} targetStale={statementStale}
      onGuardChange={setStatementGuard} onClose={() => { setStatementOpen(false); setOpen(true); }} onDiscard={() => { setStatementOpen(false); setStatementTarget(null); setStatementGuard(false); setOpen(true); }} />}
  </section>;
}
