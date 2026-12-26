import { useEffect, useRef, useState } from "react";
import { RetentionPolicyDetails } from "./EmployeeRetentionPanel.jsx";
import { DAILY_CLOSE_CLEANUP_LABEL } from "./domain/employeeDailyCloseCleanup.js";

const blankForm = () => ({ fromMonth: "", toMonth: "", anchorDate: "", anchorEvidence: "", noExceptions: false });
const blankChecks = () => ({ confirmed: false, copiesUnderstood: false });
const remainingCopies = "매장 PC의 일별 마감 원문·전송 보관본·다른 PC/연결의 사본·내려받은 파일·백업·저장장치 잔여 흔적";
const monthCount = value => Number.isSafeInteger(value) && value >= 0 ? `${value}개월` : "확인 불가 · 수량 미확인";
const date = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("ko-KR") : "시각 확인 필요";
const labelFor = localCopies => localCopies ? "이 PC의 실적 사본" : "월별 보고 개인 연결";

export function MonthlyReportCleanupPlan({ prepared, localCopies = false }) {
  const { plan } = prepared;
  return <div>
    <RetentionPolicyDetails policy={prepared.policy} />
    <p>보관 종료일 {plan.deadline} · 전체 대상 {monthCount(plan.total)} 중 이번 {monthCount(plan.items.length)}. 같은 달의 모든 이전 보고 ID를 함께 확인합니다.</p>
    <p>100개월을 넘으면 이번 결과 확인 후 남은 월을 새로 미리 확인해야 합니다. 자동으로 이어서 정리하거나 접수를 완료하지 않습니다.</p>
    {!plan.items.length && <p role="status">정리 대상 월이 없습니다. 실제 정리는 실행하지 않습니다.</p>}
    <div className="business-table"><table className="data-table">
      <thead><tr><th>대상 월</th><th>{localCopies ? "이 PC의 전체 보고 사본 수" : "전체 보고 원본 수"}</th><th>마지막 보고 시각</th></tr></thead>
      <tbody>{plan.items.map(item => <tr key={item.month}>
        <td>{item.month}</td><td>{item.reports}개</td><td>{date(item.at)}</td>
      </tr>)}</tbody>
    </table></div>
    <p>위 월의 보고들에서 대상 직원의 이름·식별번호·개인 실적 연결을 제거합니다. 매장·프로그램·예약 합계, 다른 직원과 프로그램 구성은 보존하며 ‘{DAILY_CLOSE_CLEANUP_LABEL}’로 표시합니다. 완전한 익명화는 아닙니다.</p>
    {localCopies && <p>아직 전송하지 않은 월별 보고 사본도 포함합니다. 중앙 서버의 처리 여부와 이 PC의 처리 결과는 별도로 확인합니다.</p>}
  </div>;
}

export function MonthlyReportCleanupOutcome({ entry, busy, onCheck, onRetry, localCopies = false }) {
  const result = entry.result, verification = entry.verification;
  const label = labelFor(localCopies);
  return <article className="employee-data-notice">
    <strong>{result ? `${label} 정리 결과` : entry.state === "rejected" ? "미실행 · 월과 기준을 다시 확인해주세요" : `${label} 정리 요청 결과 확인 필요`}</strong>
    {result ? <>
      <p>{date(result.at)} · {result.fromMonth} ~ {result.toMonth} · {monthCount(result.removed)}의 모든 보고 개인 연결 정리 · 실행 당시 남은 대상 {monthCount(result.remainingAtExecution)}</p>
      <p>본사 기준 {result.policyRevision}차 · 보관 종료일 {result.deadline} · {DAILY_CLOSE_CLEANUP_LABEL}. 매장 합계와 다른 직원 기록은 보존했습니다.</p>
      {!verification && <p role="alert">실행 결과는 보관했으며, 현재 자료의 재조회 결과는 아직 확인하지 못했습니다.</p>}
      {verification && <div role={verification.absent ? "status" : "alert"}>
        <p>{verification.absent
          ? `재조회 확인: 이번 대상의 개인 연결은 현재 ${localCopies ? "이 PC의 월별 보고 사본" : "중앙 월별 보고"}에 없습니다.`
          : "정리 실행 결과는 확인됐으나 현재 자료의 재검증에 경고가 있습니다. 다시 정리 실행하지 말고 별도 확인해주세요."}</p>
        {verification.reappeared > 0 && <p>원문 또는 개인 연결 재등장 {verification.reappeared}개. 복원·사본 상태를 확인해주세요.</p>}
        {verification.markersMissing > 0 && <p>재생성 방지 정보 확인 불가 {verification.markersMissing}개.</p>}
        <p>같은 기간에 남은 대상 {monthCount(verification.remaining)} · {date(verification.checkedAt)}</p>
      </div>}
    </> : entry.state === "rejected"
      ? <p>이 요청은 실행되지 않은 것으로 확인됐습니다. 검토한 대상과 기준을 다시 확인한 뒤 새 미리보기를 준비해주세요.</p>
      : <p>결과를 받지 못한 정확한 요청은 PC에 보관합니다. 재열기는 조회만 준비하며 자동 실행하지 않습니다. 처리 여부 확인은 조회만 합니다. 명시적으로 다시 진행할 때도 먼저 조회하고, 실제 미실행인 경우에만 같은 요청을 전송합니다.</p>}
    <p>{localCopies ? "이 결과는 이 PC의 월별 보고 사본만 확인합니다." : "중앙 정리 결과만으로 각 PC의 사본까지 처리됐다고 보지 않습니다."} 미정리·별도 확인 범위: {remainingCopies}. 대상 식별번호·월이 연결된 최소 처리 증거는 남습니다. 전체 삭제 완료나 완전한 익명화는 아니며 접수 결과는 자동 완료하지 않습니다.</p>
    <div className="business-actions">
      <button type="button" disabled={busy} onClick={onCheck}>처리 여부·현재 결과 확인</button>
      {entry.state === "pending" && !result && <button type="button" disabled={busy} onClick={onRetry}>미실행이면 같은 요청 다시 진행</button>}
    </div>
  </article>;
}

export function EmployeeMonthlyReportCleanupPanel({ row, api, onDirtyChange, onBusyChange, onPendingChange, localCopies = false }) {
  const apiRef = useRef(api); apiRef.current = api;
  const generation = useRef(0), active = useRef(false), operationRef = useRef(null);
  const [entries, setEntries] = useState([]), [loaded, setLoaded] = useState(false);
  const [prepared, setPrepared] = useState(null), [form, setForm] = useState(blankForm);
  const [checks, setChecks] = useState(blankChecks), [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const label = labelFor(localCopies);

  useEffect(() => {
    onDirtyChange?.(dirty || !!prepared || busy); onBusyChange?.(busy);
    return () => { onDirtyChange?.(false); onBusyChange?.(false); };
  }, [dirty, !!prepared, busy, onDirtyChange, onBusyChange]);

  async function load(token) {
    const result = await apiRef.current.load(row.id);
    if (token !== generation.current) return;
    setEntries(result); setLoaded(true); onPendingChange?.(result.some(entry => entry.state === "pending"));
    if (operationRef.current && result.some(entry => entry.request?.operationId === operationRef.current)) {
      setPrepared(null); setDirty(false); setChecks(blankChecks()); operationRef.current = null;
    }
  }
  useEffect(() => {
    const reset = () => {
      const token = ++generation.current;
      setEntries([]); setLoaded(false); setPrepared(null); setForm(blankForm()); setChecks(blankChecks());
      setDirty(false); setError(""); operationRef.current = null;
      load(token).catch(e => { if (token === generation.current) setError(e.message); });
    };
    reset(); window.addEventListener("bc-business-identity-changed", reset);
    return () => { generation.current++; window.removeEventListener("bc-business-identity-changed", reset); };
  }, [row.id, row.revision, localCopies]);

  async function work(task) {
    if (active.current) return;
    active.current = true; setBusy(true); setError(""); const token = generation.current;
    try { await task(token); }
    catch (e) { if (token === generation.current) setError(e.message); }
    finally {
      if (token === generation.current) await load(token).catch(e => { if (token === generation.current) setError(e.message); });
      active.current = false; setBusy(false);
    }
  }
  const set = patch => { setForm(old => ({ ...old, ...patch })); setPrepared(null); setDirty(true); operationRef.current = null; };
  const pending = entries.some(entry => entry.state === "pending");
  const canPrepare = loaded && row.state === "reviewed" && row.review?.decision === "proceed"
    && ["erasure", "retention"].includes(row.requestKind) && row.groups.includes("performance");

  return <section className="employee-data-preview">
    <h4>{localCopies ? "이 PC의 실적 사본" : "본사 서버의 월별 보고 개인 연결"} 실제 정리</h4>
    <p>{localCopies
      ? "선택한 월의 모든 월별 보고 사본에서 이 직원의 이름·식별번호·개인 실적 연결을 제거합니다. 중앙에 보내지 않은 보고도 포함하며, 매장 검토와 월별 보관 기준을 먼저 확인합니다."
      : "선택한 월의 모든 이전 보고 ID에서 이 직원의 이름·식별번호·개인 실적 연결을 제거합니다. 일별 마감과 구분된 월별 보관 기준을 먼저 확인합니다."}
      {" "}매장·프로그램·예약 합계, 다른 직원과 프로그램 구성은 보존하며 ‘{DAILY_CLOSE_CLEANUP_LABEL}’로 표시합니다.</p>
    <p>별도 확인 범위: {remainingCopies}. 완전한 익명화가 아닙니다.</p>
    {error && <div role="alert"><p>{error}</p><button type="button" disabled={busy} onClick={() => work(async () => {})}>이 PC 요청 다시 확인</button></div>}
    {!loaded && !error && <p role="status">이 PC에 보관한 요청을 확인하고 있습니다.</p>}
    {entries.map(entry => <MonthlyReportCleanupOutcome key={entry.id} entry={entry} busy={busy} localCopies={localCopies}
      onCheck={() => work(() => apiRef.current.confirm(entry.id, false))}
      onRetry={() => work(() => apiRef.current.confirm(entry.id, true))} />)}
    {canPrepare && !pending && <>
      <form className="employee-data-form" onSubmit={e => {
        e.preventDefault();
        work(async token => {
          const result = await apiRef.current.prepare({ ...form, caseId: row.id, expectedRevision: row.revision });
          if (token === generation.current) { setPrepared(result); operationRef.current = crypto.randomUUID(); setChecks(blankChecks()); }
        });
      }}><fieldset disabled={busy || !!prepared}>
        <legend>{row.subjectName} · 보고 월 범위와 기준일 확인</legend>
        <label>시작 월<input type="month" required value={form.fromMonth} onChange={e => set({ fromMonth: e.target.value })} /></label>
        <label>마지막 월<input type="month" required value={form.toMonth} onChange={e => set({ toMonth: e.target.value })} /></label>
        <label>본사 기준에 따라 확인한 기준일<input type="date" required value={form.anchorDate} onChange={e => set({ anchorDate: e.target.value })} /></label>
        <label>기준일 확인 근거 · 매장에만 보관<textarea required maxLength={2000} value={form.anchorEvidence} onChange={e => set({ anchorEvidence: e.target.value })} /></label>
        <label><input type="checkbox" checked={form.noExceptions} onChange={e => set({ noExceptions: e.target.checked })} /> 별도 보존할 예외가 없음을 확인했습니다.</label>
        <button type="submit" disabled={!form.noExceptions}>{label} 정리 대상 확인</button>
      </fieldset></form>
      {prepared && <div>
        <MonthlyReportCleanupPlan prepared={prepared} localCopies={localCopies} />
        <fieldset className="employee-cleanup-confirm" disabled={busy}>
          <legend>실제 정리 전 최종 확인</legend>
          <label><input type="checkbox" checked={checks.confirmed} onChange={e => setChecks(old => ({ ...old, confirmed: e.target.checked }))} /> 이 직원의 위 기록을 실제 정리합니다. 프로그램에서 되돌릴 수 없습니다.</label>
          <label><input type="checkbox" checked={checks.copiesUnderstood} onChange={e => setChecks(old => ({ ...old, copiesUnderstood: e.target.checked }))} /> 외부 사본·백업·다른 자료 확인은 남는 것을 이해했습니다.</label>
          <div className="business-actions">
            <button type="button" disabled={!prepared.plan.items.length || !checks.confirmed || !checks.copiesUnderstood} onClick={() => work(async token => {
              await apiRef.current.execute({ prepared, operationId: operationRef.current, ...checks });
              if (token === generation.current) { setPrepared(null); setDirty(false); setChecks(blankChecks()); }
            })}>위 {label} 실제 정리</button>
            <button type="button" className="secondary-button" onClick={() => { setPrepared(null); setChecks(blankChecks()); operationRef.current = null; }}>범위 다시 선택</button>
          </div>
        </fieldset>
      </div>}
    </>}
  </section>;
}
