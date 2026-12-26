import { useEffect, useId, useRef, useState } from "react";
import { ConnectionProgress } from "./ConnectionProgress.jsx";
import { MoneyField } from "./MoneyField.jsx";
import { STAFF_INSURANCE_DEDUCTION_LABELS } from "./domain/staffInsuranceDeductions.js";
import { accessFileSnapshot } from "./domain/employeeAccessFiles.js";
import { staffPayStatementFileName } from "./domain/staffPayStatementFiles.js";
import { managedAccessFileState } from "./EmployeeManagedAccessFilesPanel.jsx";
import { initialStatementFacts, importStatementCandidates, reviewStatementFacts, sameStatementSource,
  statementCalculationText, statementMoney as money, statementTitle } from "./staffPayStatementUi.js";
import "./staffPayStatement.css";

const formats = { hwpx: "한글 문서 (HWPX)", docx: "워드 문서 (DOCX)", xlsx: "엑셀 표 (XLSX)" };
const stamp = value => new Date(value).toLocaleString("ko-KR");
const isSaved = row => row?.state === "saved" && row.native?.state === "saved" && row.native.current?.status === "available" && row.native.current.verified;
const staleCodes = ["PAY_STATEMENT_STALE", "PAY_STATEMENT_PAYMENT_VOIDED", "PAY_STATEMENT_RECORD_REQUIRED", "PAY_STATEMENT_REFERENCE_CHANGED", "STAFF_PAYMENT_CLEANED"];
const sourceChangedNotice = "원자료 변경 알림이 있습니다. 입력을 유지하고 최신 원자료를 다시 확인해주세요.";

function CalculationEditor({ value, onChange, index }) {
  const c = value ?? {}, prefix = `지급 항목 ${index + 1}`;
  const integer = (label, key, min) => <label>{label}<input type="number" min={min} max={1000000} step="1" value={c[key] ?? ""} onChange={e => onChange({ ...c, [key]: e.target.value === "" ? null : Number(e.target.value) })} /></label>;
  return <div className="pay-statement-calculation"><label>{prefix} 계산방법<select aria-label={`${prefix} 계산방법`} value={c.method ?? ""} onChange={e => onChange(e.target.value === "quantity"
    ? { method: "quantity", unit: "days", numerator: null, denominator: 1, unitAmountWon: null, rounding: "exact_won" }
    : e.target.value === "specified" ? { method: "specified", description: "" } : e.target.value ? { method: "fixed" } : null)}>
    <option value="">계산방법 선택</option><option value="fixed">정액 지급</option><option value="quantity">일수·시간·수량 × 단가</option><option value="specified">계산 설명 직접 입력</option></select></label>
    {c.method === "specified" && <label>{prefix} 계산 설명<input value={c.description ?? ""} maxLength={160} onChange={e => onChange({ ...c, description: e.target.value })} /></label>}
    {c.method === "quantity" && <div className="pay-statement-fields"><label>{prefix} 단위<select aria-label={`${prefix} 단위`} value={c.unit} onChange={e => onChange({ ...c, unit: e.target.value })}><option value="days">일</option><option value="hours">시간</option><option value="items">건</option></select></label>
      {integer(`${prefix} 수량`, "numerator", 0)}{integer(`${prefix} 수량의 나눔값`, "denominator", 1)}
      <MoneyField label={`${prefix} 단가`} value={c.unitAmountWon} onChange={unitAmountWon => onChange({ ...c, unitAmountWon })} />
      <label>{prefix} 끝수 방법<select aria-label={`${prefix} 끝수 방법`} value={c.rounding} onChange={e => onChange({ ...c, rounding: e.target.value })}><option value="exact_won">원 단위로 정확히 일치</option><option value="floor_won">원 미만 버림</option></select></label></div>}
  </div>;
}

export function StaffPayStatementPreview({ facts, actual }) {
  const breakdown = actual?.deductionBreakdown;
  return <article className="pay-statement-paper" aria-label="명세서 내용 미리보기"><p className="pay-statement-eyebrow">저장 전 내용 확인</p><h3>{statementTitle(facts.relationship)}</h3>
    <dl className="pay-statement-names"><div><dt>발급 사업장</dt><dd>{facts.issuer?.name || "미확인"}</dd></div><div><dt>직원 표시</dt><dd>{facts.recipient?.name || "미확인"}</dd></div><div><dt>실제 지급일</dt><dd>{actual?.paidOn ?? "미확인"}</dd></div></dl>
    <h4>실제 지급 항목</h4><table><thead><tr><th>항목</th><th>금액</th><th>계산방법</th></tr></thead><tbody>
      {(facts.earningsItems ?? []).map((row, i) => <tr key={i}><th scope="row">{row.label || "항목명 미확인"}</th><td>{money(row.amountWon)}</td><td>{statementCalculationText(row.calculation)}</td></tr>)}
      {!facts.earningsItems?.length && <tr><td colSpan={3}>{facts.earningsItems ? "지급 항목 없음 확인" : "이번 지급 항목 미확인"}</td></tr>}</tbody></table>
    <h4>실제 공제</h4><table><thead><tr><th>항목</th><th>금액</th></tr></thead><tbody>
      <tr><th scope="row">소득세</th><td>{money(actual?.amounts.nationalTaxWon)}</td></tr><tr><th scope="row">개인지방소득세</th><td>{money(actual?.amounts.localIncomeTaxWon)}</td></tr>
      {breakdown?.insuranceItems.map((row, i) => <tr key={i}><th scope="row">{STAFF_INSURANCE_DEDUCTION_LABELS[row.insurance]}<small>{row.coverageMonth}</small></th><td>{money(row.amountWon)}</td></tr>)}
      {(facts.otherDeductionItems ?? []).map((row, i) => <tr key={`other-${i}`}><th scope="row">{row.label || "기타 공제명 미확인"}</th><td>{money(row.amountWon)}</td></tr>)}
      {!breakdown && <tr><td colSpan={2}>보험별 실제 공제 내역 미확인</td></tr>}
      {breakdown && !facts.otherDeductionItems?.length && <tr><th scope="row">기타 실제 공제{breakdown.otherDeductionWon > 0 ? " · 세부 항목 미확인" : ""}</th><td>{money(breakdown.otherDeductionWon)}</td></tr>}</tbody></table>
    <dl className="pay-statement-totals">{[["실제 급여 총액", actual?.amounts.grossWon], ["그중 실제 과세급여", actual?.amounts.taxableAmountWon], ["공제 합계", actual ? actual.amounts.grossWon - actual.amounts.paidAmountWon : null], ["실제 지급액", actual?.amounts.paidAmountWon]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl>
    <p className="settlement-note">파일 저장과 직원에게 실제로 전달하는 일은 별개입니다.</p></article>;
}

export function StaffPayStatementDialog({ api, record, open, displayDefaults = {}, onClose, onGuardChange, onDiscard, recordsFresh = true, targetStale = false }) {
  const apiRef = useRef(api); apiRef.current = api;
  const defaults = useRef(displayDefaults), dialog = useRef(null), heading = useRef(null), earningFocus = useRef(null), titleId = useId();
  const [facts, setFacts] = useState(() => initialStatementFacts(displayDefaults, record.month));
  const [base, setBase] = useState(null), [fresh, setFresh] = useState(false), [format, setFormat] = useState("hwpx");
  const [chosen, setChosen] = useState([]), [changed, setChanged] = useState(false), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [message, setMessage] = useState(""), [files, setFiles] = useState(null), [filesError, setFilesError] = useState("");
  const [selected, setSelected] = useState(null), [checked, setChecked] = useState(false), [pending, setPending] = useState(null), [saved, setSaved] = useState(null);
  const generation = useRef(0), active = useRef(false), pendingRef = useRef(null), factsRef = useRef(facts), disposal = useRef(null), recipientCandidateRead = useRef(false);
  factsRef.current = facts; pendingRef.current = pending;
  const selection = { staffId: record.staffId, settlementMonth: record.month, paymentId: record.paymentId };
  const validRecord = record.status === "recorded" && !targetStale, locked = busy || !!pending;
  const guard = open || busy || changed || !!pending || checked;
  useEffect(() => { onGuardChange?.(guard); return () => onGuardChange?.(false); }, [guard, onGuardChange]);
  useEffect(() => {
    if (open && !dialog.current.open) { dialog.current.showModal(); heading.current?.focus(); }
    else if (!open && dialog.current.open) dialog.current.close();
  }, [open]);
  useEffect(() => {
    if (earningFocus.current === null) return;
    dialog.current?.querySelector(`[data-statement-earning-index="${earningFocus.current}"]`)?.focus();
    earningFocus.current = null;
  }, [facts.earningsItems]);
  async function loadFiles(token = generation.current) {
    try { const value = await apiRef.current.load(selection); if (token === generation.current) { setFiles(value); setFilesError(""); } }
    catch (e) { if (token === generation.current) setFilesError(e.message); }
  }
  async function refresh() {
    if (active.current) return; active.current = true; setBusy(true); setError(""); setFresh(false); const token = generation.current;
    try {
      if (record.status === "recorded") {
        const next = await apiRef.current.prepare({ recordId: record.id });
        if (token !== generation.current) return;
        if (next.source.recordId !== record.id || next.source.staffId !== record.staffId || next.source.storeId !== record.storeId || next.source.paymentId !== record.paymentId)
          throw new Error("선택한 지급 원자료와 명세서 대상이 다릅니다.");
        setBase(next); setFresh(true); setChosen([]);
        setMessage(current => current === sourceChangedNotice ? "" : current);
        // A name absent at entry may be filled from the actual preparation's
        // recipient candidate. Later profile changes never replace user facts.
        if (!recipientCandidateRead.current) {
          recipientCandidateRead.current = true;
          setFacts(old => old.recipient.name ? old : { ...old, recipient: { name: next.candidates.recipientName ?? "" } });
        }
      }
      await loadFiles(token);
    } catch (e) { if (token === generation.current) setError(e.message); }
    finally { active.current = false; if (token === generation.current) setBusy(false); }
  }
  useEffect(() => {
    refresh();
    const changedSource = () => { setFresh(false); setMessage(sourceChangedNotice); };
    const identity = () => { generation.current++; setFresh(false); setBusy(false); setFiles(null); setSelected(null); setChecked(false); setError("로그인 연결이 바뀌었습니다. 입력은 유지하며 현재 권한으로 다시 확인해야 합니다."); };
    window.addEventListener("bc-business-updated", changedSource); window.addEventListener("bc-business-identity-changed", identity);
    return () => { generation.current++; window.removeEventListener("bc-business-updated", changedSource); window.removeEventListener("bc-business-identity-changed", identity); };
  }, []);
  function edit(next) { setFacts(next); setChanged(true); setError(""); setMessage(""); }
  function editLine(index, next) { edit({ ...facts, earningsItems: facts.earningsItems.map((row, at) => at === index ? next : row) }); }
  const review = reviewStatementFacts(facts, base?.actual), actual = base?.actual, candidates = base?.candidates.earningsItems ?? [];
  async function action(work, success) {
    if (active.current) return; active.current = true; setBusy(true); setError(""); setMessage(""); const token = generation.current;
    try { const result = await work(() => token === generation.current); if (token !== generation.current) return;
      if (success) setMessage(success); await loadFiles(token); return result;
    } catch (e) { if (token === generation.current) { setError(e.message); if (staleCodes.includes(e.code)) setFresh(false); await loadFiles(token); } }
    finally { active.current = false; if (token === generation.current) setBusy(false); }
  }
  function acceptSaved(row) {
    setSelected(row); setChecked(false); disposal.current = row.disposal?.id ?? row.native?.disposalId ?? crypto.randomUUID();
    if (!isSaved(row)) throw new Error("명세서 파일의 저장 완료를 확인하지 못했습니다.");
    setSaved(row); setPending(null); setChanged(false); setMessage("관리 폴더에 명세서 파일을 저장했습니다. 직원에게 실제로 전달하려면 매장관리자가 파일을 직접 전달해주세요.");
  }
  const save = () => action(async isCurrent => {
    if (!validRecord || !fresh || !recordsFresh || !review.ready || pending) return;
    const prepared = await apiRef.current.prepare({ recordId: record.id, facts: factsRef.current });
    if (!isCurrent()) return;
    if (!sameStatementSource(base.source, prepared.source)) { setFresh(false); throw new Error("지급·확정표·직원 원자료가 달라졌습니다. 입력을 유지하고 최신 원자료를 확인해주세요."); }
    if (prepared.status !== "ready") throw new Error("명세서의 미확인 항목을 보완해주세요.");
    const request = { operationId: crypto.randomUUID(), prepared, format }; setPending(request); pendingRef.current = request;
    const row = await apiRef.current.save(request); if (!isCurrent()) return;
    if (!isSaved(row)) { setSelected(row); throw new Error("파일 저장 완료를 확인하지 못했습니다. 같은 저장 요청을 다시 확인해주세요."); }
    acceptSaved(row);
  });
  const recover = () => action(async isCurrent => {
    const request = pendingRef.current; if (!request) return;
    let row;
    try { row = await apiRef.current.save({ operationId: request.operationId }); }
    catch (e) { if (e.code !== "PAY_STATEMENT_PREPARATION_REQUIRED") throw e; row = { state: "writing" }; }
    if (!isCurrent()) return;
    if (row.state === "writing") { row = await apiRef.current.resume({ operationId: request.operationId, prepared: request.prepared }); if (!isCurrent()) return; }
    if (row.state === "disposed") { setPending(null); setSelected(row); setMessage("이 저장 요청은 종료되었습니다. 남아 있는 입력을 확인한 뒤 새 파일을 만들 수 있습니다."); return; }
    if (!isSaved(row)) { setSelected(row); throw new Error("같은 저장 요청의 완료를 확인하지 못했습니다. 관리 파일 상태를 확인해주세요."); }
    acceptSaved(row);
  });
  const inspect = item => action(async isCurrent => {
    setChecked(false); setSelected(null); const row = await apiRef.current.confirm(item.operationId); if (!isCurrent()) return;
    setSelected(row); disposal.current = row.disposal?.id ?? row.native?.disposalId ?? crypto.randomUUID();
    if (pendingRef.current?.operationId === row.operationId && isSaved(row)) acceptSaved(row);
  }, "현재 관리 파일을 확인했습니다. 저장한 당시 기록의 파일이며 최신 지급 내용으로 다시 검증한 뜻은 아닙니다.");
  const current = selected?.native?.current, canUseFile = !!current?.verified && ["available", "partial"].includes(current.status);
  const canCancel = selected?.state === "writing" && (!selected.native || current?.status === "missing");
  const reveal = () => action(async isCurrent => { const row = await apiRef.current.reveal({ operationId: selected.operationId, expected: accessFileSnapshot(current) }); if (isCurrent()) setSelected(row); }, "파일 위치를 여는 요청을 보냈습니다. 확인한 파일을 한글·워드·엑셀에서 열거나 직접 전달할 수 있습니다.");
  const dispose = cancel => action(async isCurrent => {
    if (!checked) return;
    const input = { operationId: selected.operationId, disposalId: disposal.current, confirmed: true };
    const row = await (cancel ? apiRef.current.cancelAbsent(input) : apiRef.current.dispose({ ...input, expected: accessFileSnapshot(current) }));
    if (!isCurrent()) return; setSelected(row); setChecked(false);
    if (row.native?.state !== "disposed" || row.native.current?.status !== "missing" || !row.native.current.verified
      || row.native.disposalOutcome !== (cancel ? "cancelled_absent" : "disposed_file")) throw new Error("처리 결과와 현재 파일 부재를 함께 확인하지 못했습니다. 같은 파일의 현재 상태를 다시 확인해주세요.");
    if (pendingRef.current?.operationId === row.operationId) setPending(null);
    if (saved?.operationId === row.operationId) setSaved(null);
  }, cancel ? "관리 위치에 파일이 없음을 확인하고 저장 요청을 종료했습니다." : "확인한 관리 파일의 폐기와 현재 위치의 부재를 확인했습니다. 외부 복사본 회수를 뜻하지 않습니다.");
  return <dialog ref={dialog} className="pay-statement-dialog" aria-labelledby={titleId} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <header className="pay-statement-heading"><div><p>{record.reference.staffName} · 실제 지급 {record.facts.paidOn} · {record.revision}차 기록</p><h2 ref={heading} tabIndex={-1} id={titleId}>{record.status === "recorded" ? "실제 지급 명세서 만들기" : "당시 명세서 관리 파일"}</h2></div><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>입력 유지하고 돌아가기</button></header>
    <p className="settlement-note">이 지급 한 건의 명세서입니다. 원 지급 기록과 확정 정산표는 이 화면에서 바뀌지 않습니다.</p>
    {busy && <div className="pay-statement-progress"><ConnectionProgress label="명세서 작업을 처리하고 있습니다." slowMessage="파일 준비와 확인이 오래 걸리고 있습니다. 결과가 확인되면 이 화면에 표시합니다." /></div>}{error && <p role="alert" className="business-error">{error}</p>}{message && <p role="status">{message}</p>}
    {targetStale && <p role="alert" className="business-error">이 지급 기록이 정정되거나 취소되었습니다. 입력은 유지하지만 새 파일은 저장할 수 없습니다. 입력을 비운 뒤 최신 기록에서 다시 시작해주세요.</p>}
    {!fresh && validRecord && !busy && <button type="button" className="secondary-button" onClick={refresh}>입력 유지 · 최신 원자료 확인</button>}
    {actual && <div className="pay-statement-layout"><div className="pay-statement-editor">
      <fieldset disabled={locked || !validRecord}><legend>1. 표시 정보</legend><div className="pay-statement-fields">
        {[["issuer", "발급 사업장 표시", defaults.current.issuerName], ["recipient", "직원 표시", defaults.current.recipientName || base?.candidates.recipientName]].map(([key, label, existing]) => <label key={key}>{label}<input aria-label={label} value={facts[key]?.name ?? ""} maxLength={160} onChange={e => edit({ ...facts, [key]: { name: e.target.value } })} /><small>{existing ? "기존 표시에서 가져왔습니다. 수정은 이 명세서에만 반영합니다." : "기존 표시 정보가 없어 보완이 필요합니다."}</small></label>)}
        <label className="pay-statement-wide">관계와 문서 종류<select aria-label="관계와 문서 종류" value={facts.relationship} onChange={e => edit({ ...facts, relationship: e.target.value })}><option value="unknown">관계 확인 필요</option><option value="employee">근로자 · 급여명세서</option><option value="independent_contractor">독립 용역 제공자 · 보수 지급내역서</option></select><small>{defaults.current.relationshipCandidate?.effectiveMonth === record.month ? `${record.month} 직원 기준의 관계 후보를 가져왔습니다. 이번 지급의 실제 관계를 확인해주세요.` : "소득 구분으로 관계를 추정하지 않습니다."}</small></label>
      </div></fieldset>
      <fieldset disabled={locked || !validRecord}><legend>2. 실제 지급 항목</legend>
        <p>실제 급여 총액 <strong>{money(actual.amounts.grossWon)}</strong> · 실제 지급액 <strong>{money(actual.amounts.paidAmountWon)}</strong></p>
        <details className="pay-statement-candidates" open={!facts.earningsItems?.length}><summary>확정표의 지급 항목 후보 가져오기</summary><p>{base.candidates.earningsScope === "whole_settlement" ? "정산 전체의 항목 후보입니다. 이번 한 건의 실제 항목과 금액인지 확인하고 가져오세요." : "예정 항목 후보입니다. 이번 실제 지급 내용과 맞는 항목만 선택하세요."}</p>
          {candidates.map((row, i) => <label className="pay-statement-check" key={i}><input type="checkbox" checked={chosen.includes(i)} onChange={e => setChosen(old => e.target.checked ? [...old, i] : old.filter(at => at !== i))} /><span>{row.label} · {money(row.amountWon)}<small>{statementCalculationText(row.calculation)}</small></span></label>)}
          <button type="button" className="secondary-button" disabled={!chosen.length || chosen.length + (facts.earningsItems?.length ?? 0) > 50} onClick={() => { earningFocus.current = facts.earningsItems?.length ?? 0; edit(importStatementCandidates(facts, candidates, chosen)); setChosen([]); }}>선택한 실제 지급 항목 가져오기</button></details>
        {(facts.earningsItems ?? []).map((row, i) => <div className="pay-statement-line" key={i}><div className="pay-statement-fields"><label>지급 항목 {i + 1} 이름<input data-statement-earning-index={i} value={row.label} maxLength={160} onChange={e => editLine(i, { ...row, label: e.target.value })} /></label><MoneyField label={`지급 항목 ${i + 1} 금액`} value={row.amountWon} onChange={amountWon => editLine(i, { ...row, amountWon })} /></div>
          <CalculationEditor index={i} value={row.calculation} onChange={calculation => editLine(i, { ...row, calculation })} /><button type="button" className="secondary-button" aria-label={`지급 항목 ${i + 1} 제거`} onClick={() => edit({ ...facts, earningsItems: facts.earningsItems.filter((_, at) => at !== i) })}>이 항목 빼기</button></div>)}
        <div className="business-actions"><button type="button" className="secondary-button" disabled={facts.earningsItems?.length >= 50} onClick={() => { earningFocus.current = facts.earningsItems?.length ?? 0; edit({ ...facts, earningsItems: [...(facts.earningsItems ?? []), { label: "", amountWon: null, calculation: null }] }); }}>지급 항목 직접 추가</button>
          {actual.amounts.grossWon === 0 && !facts.earningsItems && <button type="button" className="secondary-button" onClick={() => edit({ ...facts, earningsItems: [] })}>지급 항목 없음 확인</button>}</div>
      </fieldset>
      {actual.deductionBreakdown?.otherDeductionWon > 0 && <fieldset disabled={locked || !validRecord}><legend>3. 기타 실제 공제 세부</legend><p>기록된 기타 공제 <strong>{money(actual.deductionBreakdown.otherDeductionWon)}</strong></p>
        {(facts.otherDeductionItems ?? []).map((row, i) => <div className="pay-statement-line" key={i}><div className="pay-statement-fields"><label>기타 공제 {i + 1} 이름<input value={row.label} maxLength={160} onChange={e => edit({ ...facts, otherDeductionItems: facts.otherDeductionItems.map((old, at) => at === i ? { ...old, label: e.target.value } : old) })} /></label>
          <MoneyField label={`기타 공제 ${i + 1} 금액`} value={row.amountWon} onChange={amountWon => edit({ ...facts, otherDeductionItems: facts.otherDeductionItems.map((old, at) => at === i ? { ...old, amountWon } : old) })} /></div><button type="button" className="secondary-button" aria-label={`기타 공제 ${i + 1} 제거`} onClick={() => edit({ ...facts, otherDeductionItems: facts.otherDeductionItems.filter((_, at) => at !== i) })}>이 공제 빼기</button></div>)}
        <button type="button" className="secondary-button" disabled={facts.otherDeductionItems?.length >= 50} onClick={() => edit({ ...facts, otherDeductionItems: [...(facts.otherDeductionItems ?? []), { label: "", amountWon: null }] })}>기타 공제 항목 추가</button></fieldset>}
      <p className={`pay-statement-review${review.ready && fresh && validRecord ? " ready" : ""}`} role="status">{!validRecord ? "이 입력은 정정 전 기록의 내용입니다. 최신 지급 기록에서 다시 시작해주세요." : review.message}</p>
    </div><StaffPayStatementPreview facts={facts} actual={actual} /></div>}
    {(validRecord || pending) && <section className="pay-statement-save" aria-label="명세서 파일 저장"><div><h3>파일 저장</h3><p>파일을 저장한 뒤 매장관리자가 직접 전달합니다.</p></div><label>파일 종류<select aria-label="파일 종류" disabled={locked} value={format} onChange={e => { setFormat(e.target.value); if (saved) setChanged(true); }}>{Object.entries(formats).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      {pending ? <button type="button" className="primary-button" disabled={busy} onClick={recover}>{busy ? "처리 중…" : "같은 저장 요청 확인"}</button> : <button type="button" className="primary-button" disabled={busy || !fresh || !recordsFresh || !review.ready || !!saved && !changed} onClick={save}>{busy ? "처리 중…" : "선택한 파일 저장"}</button>}
      {pending && !busy && <p className="pay-statement-wide">저장 결과가 아직 확인되지 않았습니다. 내용을 유지하며 같은 요청을 확인합니다. 새 저장 요청은 만들지 않습니다.</p>}
      {saved && <p className="pay-statement-wide" role="status">저장한 당시본 · 지급 {saved.descriptor.paymentRevision}차 기록 · {stamp(saved.descriptor.generatedAt)}. 이후 정정된 지급의 최신 파일로 보지 않습니다.</p>}
    </section>}
    <details className="pay-statement-files" open={!!selected || !!pending}><summary>저장한 명세서 파일 확인·폐기{files ? ` (${files.items.length})` : ""}</summary><p>기존 파일은 저장한 당시본입니다. 원지급 정정 뒤에도 자동으로 다시 만들거나 폐기하지 않습니다.</p>
      {files?.directory && <p className="pay-statement-path">관리 위치: {files.directory}</p>}{filesError && <p role="alert">{filesError}</p>}
      <button type="button" className="secondary-button" disabled={busy || checked} onClick={() => action(() => loadFiles())}>관리 파일 다시 조회</button>
      {!files ? <p>관리 파일 목록 미확인</p> : !files.items.length ? <p>이 지급 건에 저장한 명세서 파일이 없습니다.</p> : <ul>{files.items.map(item => <li key={item.operationId}><strong>{formats[item.descriptor.format]} · 지급 {item.descriptor.paymentRevision}차 당시본</strong><p>{stamp(item.descriptor.generatedAt)} · {managedAccessFileState(item)}</p><button type="button" className="secondary-button" disabled={busy || checked} onClick={() => inspect(item)}>현재 파일 확인</button></li>)}</ul>}
      {selected && <fieldset disabled={busy}><legend>확인한 관리 파일</legend><p>{managedAccessFileState(selected)}</p><p className="pay-statement-path">{selected.native?.path ?? staffPayStatementFileName(selected.descriptor)}</p>
        {isSaved(selected) && <button type="button" className="secondary-button" onClick={reveal}>파일 위치 열기</button>}
        {canUseFile && <><label className="pay-statement-check"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} /><span>위 당시본의 대상·위치를 확인했고 이 파일을 폐기하겠습니다.</span></label><button type="button" className="secondary-button" disabled={!checked} onClick={() => dispose(false)}>확인한 파일 폐기</button></>}
        {canCancel && <><label className="pay-statement-check"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} /><span>남은 파일이 없는지 확인하고 미완료 저장 요청을 종료하겠습니다.</span></label><button type="button" className="secondary-button" disabled={!checked} onClick={() => dispose(true)}>남은 파일 없는 저장 요청 종료</button></>}
      </fieldset>}</details>
    <footer className="pay-statement-footer"><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>입력 유지하고 돌아가기</button>{!pending && <button type="button" className="secondary-button" disabled={busy || checked} onClick={onDiscard}>명세서 입력 비우고 기록 보기</button>}</footer>
  </dialog>;
}
