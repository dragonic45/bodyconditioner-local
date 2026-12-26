import { useEffect, useRef, useState } from "react";
import { RetentionPolicyDetails } from "./EmployeeRetentionPanel.jsx";
import { DAILY_CLOSE_CLEANUP_LABEL } from "./domain/employeeDailyCloseCleanup.js";

const blankForm = () => ({ fromMonth: "", toMonth: "", anchorDate: "", anchorEvidence: "", noExceptions: false });
const blankChecks = () => ({ confirmed: false, copiesUnderstood: false });
const otherCopies = "중앙 서버·다른 PC/연결의 사본·월별 보고·내려받은 파일·백업·저장장치 잔여 흔적";
const validCount = value => Number.isSafeInteger(value) && value >= 0;
const count = (value, unit = "개") => validCount(value) ? `${value}${unit}` : "확인 불가 · 수량 미확인";
const date = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString("ko-KR") : "시각 확인 필요";

export function DailyLocalCleanupPlan({ prepared }) {
  const { plan, nativePreview } = prepared;
  return <div>
    <RetentionPolicyDetails policy={prepared.policy} />
    <p>보관 종료일 {plan.deadline} · 전체 대상 {count(plan.total, "영업일")} 중 이번 {count(plan.items.length, "영업일")}. 한 영업일의 모든 확정·정정 버전을 함께 확인합니다.</p>
    <p>100영업일을 넘으면 이번 결과 확인 후 남은 날짜를 새로 미리 확인해야 합니다. 자동으로 이어서 정리하거나 접수를 완료하지 않습니다.</p>
    {!plan.items.length && <p role="status">정리 대상 영업일이 없습니다. 실제 정리는 실행하지 않습니다.</p>}
    <div className="business-table"><table className="data-table">
      <thead><tr><th>영업일</th><th>최신 확정 버전</th><th>앱의 전체 버전 수</th><th>마지막 확정·정정 시각</th></tr></thead>
      <tbody>{plan.items.map(item => <tr key={item.businessDate}>
        <td>{item.businessDate}</td><td>{item.revision}차</td><td>{count(item.versions)}</td><td>{date(item.at)}</td>
      </tr>)}</tbody>
    </table></div>
    <p>이 PC의 전송 보관본 {count(nativePreview?.copies)} · 이전·현재 승인 {count(nativePreview?.approvals)} · 출처 등 확인하지 못한 보관본 {count(nativePreview?.unverified)}</p>
    {(!nativePreview || ![nativePreview.copies, nativePreview.approvals, nativePreview.unverified].every(validCount) || nativePreview.unverified !== 0)
      && <p role="alert">확인하지 못한 보관본은 정리 완료로 계산하지 않습니다. 수량 확인 불가는 0개가 아닙니다.</p>}
    <p>대상 직원의 이름·식별번호·개인 실적 연결을 이 PC의 마감 사본에서 정리하고, 내부 비교용 원문도 되돌릴 수 없는 비교값으로 바꿉니다. 매장·프로그램·예약 합계와 다른 직원 기록은 보존하며 ‘{DAILY_CLOSE_CLEANUP_LABEL}’로 표시합니다.</p>
    <p>전송 보관본과 앱 저장본을 차례로 처리한 뒤 양쪽을 확인합니다. 미전송 마감을 자동으로 승인·전송하지 않으며 고객·판매·예약 원본은 바꾸지 않습니다.</p>
  </div>;
}

export function DailyLocalBoundaryStatus({ pcStatus }) {
  const locations = [
    { label: "PC 전송 보관소", state: pcStatus?.native, amount: pcStatus?.native?.copies, unit: "사본" },
    { label: "앱 저장소", state: pcStatus?.app, amount: pcStatus?.app?.versions, unit: "버전" },
  ];
  return <section aria-label="저장 위치별 처리 상태">
    <strong>저장 위치별 처리 상태</strong>
    {locations.map(location => {
      const state = location.state, verified = state?.applied === true && state.verification?.absent === true;
      return <div key={location.label} role={verified ? "status" : "alert"}>
        <p>{location.label}: {verified ? "정리·현재 확인됨" : state?.applied === true ? "정리 결과 보관됨 · 현재 확인 필요" : "처리 미확인"}
          {" · 처리 "}{location.unit} {count(location.amount)}</p>
        {state?.verification && <p>이 위치의 남은 대상 {count(state.verification.remaining)} · {date(state.verification.checkedAt)}</p>}
      </div>;
    })}
    <p>한 위치의 처리만 확인돼도 양쪽 모두 완료로 보지 않습니다. 현재 결과 조회는 자료를 정리하지 않습니다.</p>
  </section>;
}

export function DailyLocalCleanupOutcome({ entry, busy, onCheck, onRetry }) {
  const result = entry.state === "confirmed" ? entry.result : null, verification = entry.verification;
  return <article className="employee-data-notice">
    <strong>{result ? "이 PC의 일별 마감 정리 결과" : entry.state === "rejected" ? "미실행 · 영업일과 기준을 다시 확인해주세요" : "이 PC의 일별 마감 처리·확인 미완료"}</strong>
    {result ? <>
      <p>{date(result.at)} · {result.fromMonth} ~ {result.toMonth} · {count(result.removed, "영업일")}의 개인 연결 정리 · 실행 당시 남은 대상 {count(result.remainingAtExecution, "영업일")}</p>
      <p>본사 기준 {result.policyRevision}차 · 보관 종료일 {result.deadline} · {DAILY_CLOSE_CLEANUP_LABEL}. 매장 합계와 다른 직원 기록은 보존했습니다.</p>
      {!verification && <p role="alert">실행 결과는 보관했으며, 현재 자료의 재조회 결과는 아직 확인하지 못했습니다.</p>}
      {verification && <div role={verification.absent === true ? "status" : "alert"}>
        <p>{verification.absent === true
          ? "재조회 확인: 이번 대상의 개인 연결은 확인한 이 PC의 일별 마감 사본에 없습니다."
          : "정리 실행 결과는 확인됐으나 현재 자료의 재검증에 경고가 있습니다. 새 정리를 실행하지 말고 현재 결과를 확인해주세요."}</p>
        {verification.reappeared > 0 && <p>원문 또는 개인 연결 재등장 {verification.reappeared}개.</p>}
        {verification.markersMissing > 0 && <p>재생성 방지 정보 확인 불가 {verification.markersMissing}개.</p>}
        <p>같은 기간에 남은 대상 {count(verification.remaining, "영업일")} · {date(verification.checkedAt)}</p>
      </div>}
    </> : entry.state === "rejected"
      ? <p>이 요청은 실행되지 않은 것으로 확인됐습니다. 검토한 대상과 기준을 다시 확인한 뒤 새 미리보기를 준비해주세요.</p>
      : <p>PC 보관본이나 앱 저장본의 처리 또는 확인이 아직 끝나지 않았습니다. 정확한 요청은 PC에 보관하며 재열기만으로 자동 실행하지 않습니다. 먼저 처리 여부를 조회하세요. ‘같은 요청 이어서 진행’을 선택하면 현재 결과를 확인한 뒤 아직 끝나지 않은 단계만 이어갑니다.</p>}
    {entry.state !== "rejected" && <DailyLocalBoundaryStatus pcStatus={entry.pcStatus} />}
    <p>이 결과는 이 PC의 일별 마감 사본에 한정됩니다. 별도 확인 범위: {otherCopies}. 고객·판매·예약 원본은 그대로 유지합니다. 최소 처리 증거는 남으며 완전한 익명화나 전체 자료 삭제 완료가 아닙니다. 접수 결과는 자동 완료하지 않습니다.</p>
    <div className="business-actions">
      <button type="button" disabled={busy} onClick={onCheck}>처리 여부·현재 결과 확인</button>
      {entry.state === "pending" && !entry.result && <button type="button" disabled={busy} onClick={onRetry}>같은 요청 이어서 진행</button>}
    </div>
  </article>;
}

export function EmployeeDailyLocalCleanupPanel({ row, api, onDirtyChange, onBusyChange, onPendingChange }) {
  const apiRef = useRef(api); apiRef.current = api;
  const generation = useRef(0), active = useRef(false), operationRef = useRef(null);
  const [entries, setEntries] = useState([]), [loaded, setLoaded] = useState(false);
  const [prepared, setPrepared] = useState(null), [form, setForm] = useState(blankForm);
  const [checks, setChecks] = useState(blankChecks), [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");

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
  }, [row.id, row.revision]);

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
    <h4>이 PC의 일별 마감 실제 정리</h4>
    <p>검토한 직원·기간의 모든 확정·정정 버전과 이전·현재 전송 승인 보관본을 함께 확인합니다. 중앙 서버의 정리와 이 PC의 처리는 별개이며, 일별 마감 보관 기준을 먼저 확인합니다.</p>
    <p>매장 합계·다른 직원 기록과 고객·판매·예약 원본은 유지합니다. 별도 확인 범위: {otherCopies}. 완전한 익명화가 아닙니다.</p>
    {error && <div role="alert"><p>{error}</p><button type="button" disabled={busy} onClick={() => work(async () => {})}>이 PC 요청 다시 확인</button></div>}
    {!loaded && !error && <p role="status">이 PC에 보관한 요청을 확인하고 있습니다.</p>}
    {entries.map(entry => <DailyLocalCleanupOutcome key={entry.id} entry={entry} busy={busy}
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
        <legend>{row.subjectName} · 마감 영업월 범위와 기준일 확인</legend>
        <label>시작 월<input type="month" required value={form.fromMonth} onChange={e => set({ fromMonth: e.target.value })} /></label>
        <label>마지막 월<input type="month" required value={form.toMonth} onChange={e => set({ toMonth: e.target.value })} /></label>
        <label>본사 기준에 따라 확인한 기준일<input type="date" required value={form.anchorDate} onChange={e => set({ anchorDate: e.target.value })} /></label>
        <label>기준일 확인 근거 · 매장에만 보관<textarea required maxLength={2000} value={form.anchorEvidence} onChange={e => set({ anchorEvidence: e.target.value })} /></label>
        <label><input type="checkbox" checked={form.noExceptions} onChange={e => set({ noExceptions: e.target.checked })} /> 별도 보존할 예외가 없음을 확인했습니다.</label>
        <button type="submit" disabled={!form.noExceptions}>이 PC의 일별 마감 정리 대상 확인</button>
      </fieldset></form>
      {prepared && <div>
        <DailyLocalCleanupPlan prepared={prepared} />
        <fieldset className="employee-cleanup-confirm" disabled={busy}>
          <legend>실제 정리 전 최종 확인</legend>
          <label><input type="checkbox" checked={checks.confirmed} onChange={e => setChecks(old => ({ ...old, confirmed: e.target.checked }))} /> 이 직원의 위 마감 사본을 실제 정리합니다. 프로그램에서 되돌릴 수 없습니다.</label>
          <label><input type="checkbox" checked={checks.copiesUnderstood} onChange={e => setChecks(old => ({ ...old, copiesUnderstood: e.target.checked }))} /> 중앙·다른 PC·외부 사본 확인은 남고 고객·판매·예약 원본은 유지됨을 이해했습니다.</label>
          <div className="business-actions">
            <button type="button" disabled={!prepared.plan.items.length || !checks.confirmed || !checks.copiesUnderstood} onClick={() => work(async token => {
              await apiRef.current.execute({ prepared, operationId: operationRef.current, ...checks });
              if (token === generation.current) { setPrepared(null); setDirty(false); setChecks(blankChecks()); }
            })}>위 PC 일별 마감 사본 실제 정리</button>
            <button type="button" className="secondary-button" onClick={() => { setPrepared(null); setChecks(blankChecks()); operationRef.current = null; }}>범위 다시 선택</button>
          </div>
        </fieldset>
      </div>}
    </>}
  </section>;
}
