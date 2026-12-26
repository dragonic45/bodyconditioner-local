import { useEffect, useRef, useState } from "react";
import { RETENTION_GROUPS } from "./domain/employeeRetention.js";

const time = value => new Date(value).toLocaleString("ko-KR");
export function RetentionPolicyDetails({ policy }) {
  if (!policy) return <p>본사가 보관 기준을 아직 게시하지 않았습니다. 정리 기능에 임의의 기간을 적용하지 않습니다.</p>;
  return <dl className="employee-data-original"><dt>{RETENTION_GROUPS[policy.group]} 공통 기준 · {policy.revision}차</dt><dd>{policy.terms.status === "active" ? "적용 중" : "정리 중지"} · {policy.terms.months}개월 · {time(policy.publishedAt)}</dd>
    <dt>기간을 세기 시작하는 날</dt><dd>{policy.terms.startRule}</dd><dt>기간의 근거</dt><dd>{policy.terms.basis}</dd><dt>따로 보존할 예외</dt><dd>{policy.terms.exceptions}</dd></dl>;
}
export function EmployeeRetentionPanel({ api, headquarters, disabled = false, onDirtyChange, group = "settlement" }) {
  const apiRef = useRef(api); apiRef.current = api;
  const generation = useRef(0), active = useRef(false);
  const [data, setData] = useState(null), [form, setForm] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => { onDirtyChange?.(!!form || busy); return () => onDirtyChange?.(false); }, [!!form, busy, onDirtyChange]);
  async function load(token) { const result = await apiRef.current.load(group); if (token === generation.current) setData(result); }
  useEffect(() => {
    let mounted = true;
    const reset = () => { const token = ++generation.current; setData(null); setForm(null); setConfirmed(false); setError(""); load(token).catch(e => { if (mounted && token === generation.current) setError(e.message); }); };
    reset(); window.addEventListener("bc-business-identity-changed", reset);
    return () => { mounted = false; generation.current++; window.removeEventListener("bc-business-identity-changed", reset); };
  }, []);
  async function work(task) {
    if (active.current) return; active.current = true; setBusy(true); setError(""); setMessage(""); const token = generation.current;
    try { await task(); if (token !== generation.current) return; setForm(null); setConfirmed(false); await load(token); if (token === generation.current) setMessage("최신 본사 기준을 확인했습니다."); }
    catch (e) { if (token === generation.current) { setError(e.message); await load(token).catch(() => {}); } }
    finally { active.current = false; setBusy(false); }
  }
  const publish = request => work(() => apiRef.current.publish({ binding: data.binding, request }));
  const edit = () => { setForm({ ...(data.policy?.terms ?? { status: "active", months: "", startRule: "", basis: "", exceptions: "" }), operationId: crypto.randomUUID() }); setConfirmed(false); };
  const set = patch => { setForm(old => ({ ...old, ...patch, operationId: crypto.randomUUID() })); setConfirmed(false); };
  return <section className="employee-data-detail"><h3>본사 공통 보관 기준</h3><p>본사가 기준을 정하고, 매장은 대상과 예외를 확인해 실행합니다. 고객 차트·DAS 고객 백업은 포함하지 않습니다.</p>
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    {data?.available ? <><RetentionPolicyDetails policy={data.policy} />
      {data.pending ? <div><p>게시 요청의 수신 확인이 남았습니다. 같은 요청을 확인하며 기준을 중복 생성하지 않습니다.</p><button disabled={busy || disabled} onClick={() => publish(data.pending)}>게시 수신 다시 확인</button></div>
        : headquarters && data.canPublish && !form && <button disabled={busy || disabled} onClick={edit}>{data.policy ? "공통 기준 수정" : "공통 기준 작성"}</button>}
      {headquarters && !data.canPublish && <small>조직 전체를 관리하는 본사 계정만 공통 기준을 변경할 수 있습니다.</small>}
      {form && !data.pending && <form className="employee-data-form" onSubmit={e => { e.preventDefault(); const { operationId, ...terms } = form; publish({ action: "employeeRetention.publish", storeId: data.storeId, ...(group === "settlement" ? {} : { group }), operationId, expectedRevision: data.policy?.revision ?? 0, confirmed, terms: { ...terms, months: form.months === "" ? null : Number(form.months) } }); }}><fieldset disabled={busy || disabled}><legend>{RETENTION_GROUPS[group]} 보관 기준 · 모든 매장 공통</legend>
        <label>정리 실행 상태<select value={form.status} onChange={e => set({ status: e.target.value })}><option value="active">검토 후 실행 허용</option><option value="suspended">새 정리 실행 중지</option></select></label>
        <label>보관 기간 (개월)<input type="number" min="0" max="1200" step="1" required value={form.months} onChange={e => set({ months: e.target.value })} /></label>
        <label>기간을 세기 시작하는 날의 정의<textarea required maxLength={2000} value={form.startRule} onChange={e => set({ startRule: e.target.value })} /></label>
        <label>기간을 정한 근거<textarea required maxLength={2000} value={form.basis} onChange={e => set({ basis: e.target.value })} /></label>
        <label>별도 보존이 필요한 예외·확인 방법<textarea required maxLength={2000} value={form.exceptions} onChange={e => set({ exceptions: e.target.value })} /></label>
        <small>법정 기간을 자동으로 판단하지 않습니다. 검토한 실제 기준만 입력하고 직원 이름·계약서·급여액은 넣지 마세요. 게시만으로 자료가 삭제되지는 않습니다.</small>
        <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> 이 기준을 본사 공통 기준으로 게시할 내용을 검토했습니다.</label>
        <div className="business-actions"><button type="submit" disabled={!confirmed}>공통 기준 게시</button><button type="button" className="secondary-button" onClick={() => { setForm(null); setConfirmed(false); }}>작성 취소</button></div>
      </fieldset></form>}
    </> : !error && <p>{data ? "중앙 관리 연결 후 본사 공통 기준을 확인할 수 있습니다." : "공통 기준 확인 중…"}</p>}
    {!form && <button className="secondary-button" disabled={busy || disabled} onClick={() => work(() => Promise.resolve())}>기준 다시 확인</button>}
  </section>;
}
export function EmployeeCleanupReceipt({ receipt, verify, disabled = false }) {
  const [checked, setChecked] = useState(receipt.verification ? receipt : null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const generation = useRef(0);
  useEffect(() => { const clear = () => { generation.current++; setChecked(null); setError(""); }; window.addEventListener("bc-business-identity-changed", clear); return () => { generation.current++; window.removeEventListener("bc-business-identity-changed", clear); }; }, []);
  async function recheck() { if (busy) return; setBusy(true); setError(""); const token = generation.current;
    try { const result = await verify(receipt.operationId); if (token === generation.current) setChecked(result); }
    catch (e) { if (token === generation.current) setError(e.message); } finally { setBusy(false); } }
  return <article className="employee-data-notice"><strong>매장 PC 정산자료 정리 기록</strong><p>{time(receipt.at)} · 확정·정정본 {receipt.counts.confirmed}건 / 초안 {receipt.counts.drafts}건 / 실제 지급 기록·정정·취소 이력 {receipt.counts.paymentRecords ?? 0}건 · {receipt.months.join(", ")}</p>
    <p>본사 기준 {receipt.policy.revision}차 · 기준일 {receipt.anchorDate} · 보관 종료일 {receipt.deadline}</p>
    {checked && <p role={checked.verification === "no_matching_local_records" ? "status" : "alert"}>{checked.verification === "no_matching_local_records" ? "재조회 확인: 이 PC의 해당 직원·월 정산표·초안·실제 지급 기록이 남아 있지 않습니다." : "정리 후 자료가 다시 발견되었습니다. 복원·사본 상태를 확인해야 합니다."}</p>}
    <p>남은 확인: 내려받은 열람 파일·외부 백업·다른 자료 종류. 요청·정리 증거와 재생성 방지 표시는 남습니다. 전체 삭제 완료나 저장장치의 완전 소거를 뜻하지 않습니다.</p>
    {error && <p role="alert">{error}</p>}<button disabled={disabled || busy} className="secondary-button" onClick={recheck}>현재 정리 결과 재확인</button>
  </article>;
}
export function EmployeeSettlementCleanupPanel({ row, api, onDirtyChange, onBusyChange }) {
  const apiRef = useRef(api); apiRef.current = api;
  const generation = useRef(0), active = useRef(false);
  const [form, setForm] = useState({ fromMonth: "", toMonth: "", anchorDate: "", anchorEvidence: "", noException: false });
  const [prepared, setPrepared] = useState(null), [receipt, setReceipt] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [checks, setChecks] = useState({ confirmed: false, copiesUnderstood: false }), [operationId, setOperationId] = useState(null), [dirty, setDirty] = useState(false);
  useEffect(() => { onDirtyChange?.(dirty || !!prepared || busy); onBusyChange?.(busy); return () => { onDirtyChange?.(false); onBusyChange?.(false); }; }, [dirty, !!prepared, busy, onDirtyChange, onBusyChange]);
  useEffect(() => { const clear = () => { generation.current++; setPrepared(null); setReceipt(null); setChecks({ confirmed: false, copiesUnderstood: false }); setError("연결 계정이 바뀌었습니다. 대상을 다시 확인해주세요."); }; window.addEventListener("bc-business-identity-changed", clear); return () => { generation.current++; window.removeEventListener("bc-business-identity-changed", clear); }; }, []);
  const set = patch => { setForm(old => ({ ...old, ...patch })); setPrepared(null); setDirty(true); };
  async function work(execute) {
    if (active.current) return; active.current = true; setBusy(true); setError(""); const token = generation.current;
    try {
      if (execute) { const result = await apiRef.current.execute({ prepared, operationId, ...checks }); if (token !== generation.current) return; setReceipt(result); setPrepared(null); setDirty(false); }
      else { const result = await apiRef.current.prepare({ ...form, caseId: row.id, expectedRevision: row.revision }); if (token !== generation.current) return; setPrepared(result); setOperationId(crypto.randomUUID()); setChecks({ confirmed: false, copiesUnderstood: false }); }
    } catch (e) { if (token === generation.current) setError(e.message); } finally { active.current = false; setBusy(false); }
  }
  return <section className="employee-data-preview"><h4>보관기간을 확인한 매장 PC 정산자료 실제 정리</h4><p>확정본·이전 정정본·초안과 같은 직원·정산 월의 실제 지급 기록·정정·취소 이력을 함께 확인합니다. 실제 지급 기록은 참조한 정산 월로 고르며 지급일이 속한 월과 다를 수 있습니다. 고객 차트·판매·관리 원본, 본사 실적과 안내 기록은 지우지 않습니다. 기준일보다 뒤에 작성·정정된 자료는 다시 검토해야 합니다.</p>
    {error && <p role="alert">{error}</p>}
    {receipt ? <EmployeeCleanupReceipt receipt={receipt} verify={api.verify} /> : <><form className="employee-data-form" onSubmit={e => { e.preventDefault(); work(false); }}><fieldset disabled={busy || !!prepared}><legend>{row.subjectName} · 정리 대상 확인</legend>
      <label>시작 정산 월<input required type="month" value={form.fromMonth} onChange={e => set({ fromMonth: e.target.value })} /></label>
      <label>마지막 정산 월<input required type="month" value={form.toMonth} onChange={e => set({ toMonth: e.target.value })} /></label>
      <label>본사 기준에 따라 확인한 기준일<input required type="date" value={form.anchorDate} onChange={e => set({ anchorDate: e.target.value })} /></label>
      <label>이 기준일을 확인한 근거 · 매장에만 보관<textarea required maxLength={2000} value={form.anchorEvidence} onChange={e => set({ anchorEvidence: e.target.value })} /></label>
      <label><input type="checkbox" checked={form.noException} onChange={e => set({ noException: e.target.checked })} /> 선택한 기간의 자료에 별도 보존할 예외가 없음을 확인했습니다.</label>
      <button type="submit" disabled={!form.noException}>기준·정리 대상 미리 확인</button>
    </fieldset></form>
    {prepared && <div><RetentionPolicyDetails policy={prepared.policy} /><p>보관 종료일 {prepared.deadline} · {prepared.records.length}건을 정리합니다.</p>
      <div className="business-table"><table className="data-table"><thead><tr><th>정산 월</th><th>종류·버전</th><th>기록 시각</th></tr></thead><tbody>{prepared.records.map(record => <tr key={record.id}><td>{record.month}</td><td>{{ "staff-settlement": "확정·정정본", "staff-settlement-draft": "초안", "staff-payment-record": "실제 지급 기록·정정·취소 이력" }[record.kind] ?? "확인 필요"} {record.revision}차</td><td>{time(record.at)}</td></tr>)}</tbody></table></div>
      <fieldset disabled={busy}><label><input type="checkbox" checked={checks.confirmed} onChange={e => setChecks(old => ({ ...old, confirmed: e.target.checked }))} /> 이 직원·기간의 위 자료를 실제로 정리합니다. 프로그램에서 되돌릴 수 없습니다.</label>
        <label><input type="checkbox" checked={checks.copiesUnderstood} onChange={e => setChecks(old => ({ ...old, copiesUnderstood: e.target.checked }))} /> 내려받은 파일·외부 백업·다른 자료의 확인은 별도로 남는 것을 이해했습니다.</label>
        <div className="business-actions"><button disabled={!checks.confirmed || !checks.copiesUnderstood} onClick={() => work(true)}>위 정산자료 실제 정리</button><button className="secondary-button" onClick={() => { setPrepared(null); setChecks({ confirmed: false, copiesUnderstood: false }); }}>범위 다시 선택</button></div>
      </fieldset></div>}
    </>}
  </section>;
}
