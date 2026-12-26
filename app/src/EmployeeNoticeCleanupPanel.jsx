import { useEffect, useRef, useState } from "react";
import { RetentionPolicyDetails } from "./EmployeeRetentionPanel.jsx";
import { ACTIVITY_CATEGORIES, activityActionLabel } from "./domain/employeeActivityCleanup.js";
import { ACCOUNT_HISTORY_CATEGORIES, accountHistoryActionLabel } from "./domain/employeeAccountCleanup.js";
import { DAILY_CLOSE_CLEANUP_LABEL } from "./domain/employeeDailyCloseCleanup.js";

const date = s => new Date(s).toLocaleString("ko-KR");
const dailyCopies = "월별 보고서·매장 PC 마감 원문·PC의 전송 대기·보관 사본·다른 PC/연결의 사본·내려받은 파일·백업·저장장치 잔여 흔적";
export function DailyCloseCleanupPlan({ prepared }) {
  return <div><RetentionPolicyDetails policy={prepared.policy} />
    <p>보관 종료일 {prepared.plan.deadline} · 전체 대상 {prepared.plan.total}영업일 중 이번 {prepared.plan.items.length}영업일. 한 영업일의 모든 확정·정정 버전을 함께 정리합니다.</p>
    <p>100영업일을 넘으면 이번 결과 확인 후 남은 날짜를 새로 미리 확인해야 합니다. 자동으로 이어서 정리하거나 접수를 완료하지 않습니다.</p>
    {!prepared.plan.items.length && <p role="status">정리 대상 영업일이 없습니다. 실제 정리는 실행하지 않습니다.</p>}
    <div className="business-table"><table className="data-table"><thead><tr><th>영업일</th><th>최신 확정 버전</th><th>전체 버전 수</th><th>마지막 확정·정정시각</th></tr></thead>
      <tbody>{prepared.plan.items.map(item => <tr key={item.businessDate}><td>{item.businessDate}</td><td>{item.revision}차</td><td>{item.versions}개</td><td>{date(item.at)}</td></tr>)}</tbody></table></div>
    <p>대상 직원의 이름·식별번호·개인 실적 연결을 모든 버전에서 제거합니다. 매장·프로그램·예약 합계와 다른 직원 기록은 보존하며 본사에는 ‘{DAILY_CLOSE_CLEANUP_LABEL}’로 표시합니다. 완전한 익명화는 아닙니다.</p>
  </div>;
}
export function BusinessReadCleanupPlan({ prepared }) {
  return <div><RetentionPolicyDetails policy={prepared.policy} />
    <p>보관 종료일 {prepared.plan.deadline} · 대상 조회 기록 {prepared.plan.total}건 중 이번 {prepared.plan.items.length}건의 직원 연결을 정리합니다.</p>
    <p>선택한 월은 조회가 발생한 시기입니다. 조회된 실적의 일자·월과 다릅니다. 100건을 넘으면 이번 결과 확인 후 남은 대상을 새로 확인합니다.</p>
    {!prepared.plan.items.length && <p role="status">정리할 직원 연결이 없습니다. 실제 정리는 실행하지 않습니다.</p>}
    <div className="business-table"><table className="data-table"><thead><tr><th>조회 업무</th><th>조회 발생 시각</th><th>실적 직원 연결</th><th>확정·정정자 연결</th></tr></thead>
      <tbody>{prepared.plan.items.map(item => <tr key={item.keyHash}><td>{item.action === "closes.list" ? "일별 마감 조회" : "월별 보고 조회"}</td><td>{date(item.at)}</td><td>{item.staffLinks}개</td><td>{item.confirmerLinks}개</td></tr>)}</tbody></table></div>
    <p>조회 기록에서 해당 직원과의 연결만 제거합니다. 다른 직원, 조회한 본사 수행자, 조회 사실과 자료 버전은 보존합니다. 실적 원문·다른 업무 이력·이미 만든 열람 파일까지 함께 삭제하지 않습니다.</p>
  </div>;
}
export function NoticeCleanupOutcome({ entry, busy, onCheck, onRetry, kind = "notice" }) {
  const r = entry.result, v = entry.verification;
  if (kind === "businessRead") return <article className="employee-data-notice"><strong>{r ? "실적 조회 기록의 직원 연결 정리 결과" : entry.state === "rejected" ? "미실행 · 조회 시기와 기준을 다시 확인해주세요" : "실적 조회 기록 정리 요청 결과 확인 필요"}</strong>
    {r ? <><p>{date(r.at)} · 조회 발생 월 {r.fromMonth} ~ {r.toMonth} · {r.removed}건의 조회 기록에서 직원 연결 정리 · 실행 당시 남은 대상 {r.remainingAtExecution}건</p>
      <p>본사 기준 {r.policyRevision}차 · 보관 종료일 {r.deadline}. 조회 사건·본사 수행자·다른 직원 기록은 보존했습니다.</p>
      {v && <div role={v.absent ? "status" : "alert"}><p>{v.absent ? "재조회 확인: 이번에 정리한 직원 연결은 현재 중앙 조회 기록에 없습니다." : "실행 결과는 확인됐으나 현재 직원 연결 또는 처리 근거를 다시 확인해야 합니다."}</p>
        <p>직원 연결 재등장 {v.reappeared}건 · 처리 근거 확인 불가 {v.markersMissing}건 · 같은 기간에 남은 대상 {v.remaining === null ? "확인 불가" : `${v.remaining}건`} · {date(v.checkedAt)}</p></div>}
    </> : <p>응답이 끊긴 요청은 보관하며 먼저 처리 여부를 조회합니다. 확인되지 않은 결과를 완료로 처리하지 않고, 실제 미실행인 경우에만 같은 요청을 다시 진행합니다.</p>}
    <p>서버 관리 복구 사본의 반영 여부는 이 접수의 ‘서버 복구 사본 현황’에서 별도로 확인합니다. 미확인·실패 사본과 관리 TXT·외부 복제 파일·다른 자료의 확인은 남습니다. 대상 식별자와 최소 처리 근거는 보존하며 전체 삭제나 완전한 익명화를 뜻하지 않습니다.</p>
    <div className="business-actions"><button disabled={busy} onClick={onCheck}>처리 여부·현재 결과 확인</button>{entry.state === "pending" && <button disabled={busy} onClick={onRetry}>미실행이면 같은 요청 다시 진행</button>}</div>
  </article>;
  if (kind === "dailyClose") return <article className="employee-data-notice"><strong>{r ? "일별 마감 개인 연결 정리 결과" : entry.state === "rejected" ? "미실행 · 영업일과 기준을 다시 확인해주세요" : "일별 마감 정리 요청 결과 확인 필요"}</strong>
    {r ? <><p>{date(r.at)} · {r.fromMonth} ~ {r.toMonth} · {r.removed}영업일의 모든 확정·정정본 개인 연결 정리 · 실행 당시 남은 대상 {r.remainingAtExecution}영업일</p>
      <p>본사 기준 {r.policyRevision}차 · 보관 종료일 {r.deadline} · {DAILY_CLOSE_CLEANUP_LABEL}. 매장 합계와 다른 직원 기록은 보존했습니다.</p>
      {v && <div role={v.absent ? "status" : "alert"}><p>{v.absent ? "재조회 확인: 이번 대상의 개인 연결은 현재 중앙 일별 마감에 없습니다." : "정리 실행 결과는 확인됐으나 현재 자료의 재검증에 경고가 있습니다. 다시 정리 실행하지 말고 별도 확인해주세요."}</p>
        {v.reappeared > 0 && <p>원문 또는 개인 연결 재등장 {v.reappeared}개. 복원·사본 상태를 확인해주세요.</p>}
        {v.markersMissing > 0 && <p>재생성 방지 정보 확인 불가 {v.markersMissing}개.</p>}
        <p>같은 기간에 남은 대상 {v.remaining === null ? "확인 불가 · 수량 미확인" : `${v.remaining}영업일`} · {date(v.checkedAt)}</p></div>}
    </> : <p>결과를 받지 못한 정확한 요청은 PC에 보관합니다. 재열기는 조회만 준비하며 자동 실행하지 않습니다. 처리 여부 확인은 조회만 합니다. 명시적으로 다시 진행할 때도 먼저 조회하고, 실제 미실행인 경우에만 같은 요청을 전송합니다.</p>}
    <p>미정리 범위: {dailyCopies}. 대상 식별번호·영업일이 연결된 최소 처리 증거는 남습니다. 전체 삭제 완료나 완전한 익명화는 아닙니다. 접수 결과는 자동 완료하지 않습니다.</p>
    <div className="business-actions"><button disabled={busy} onClick={onCheck}>처리 여부·현재 결과 확인</button>{entry.state === "pending" && <button disabled={busy} onClick={onRetry}>미실행이면 같은 요청 다시 진행</button>}</div>
  </article>;
  const copies = kind === "accountCopies";
  return <article className="employee-data-notice"><strong>{r ? copies ? "이 PC의 계정 변경 사본 정리 결과" : kind === "account" ? "계정 변경·복구 이력 정리 결과" : kind === "activity" ? "중앙 로그인·업무 이력 정리 결과" : "본사 안내 읽음 기록 정리 결과" : entry.state === "rejected" ? "미실행 · 대상을 다시 확인해주세요" : "정리 요청 결과 확인 필요"}</strong>
    {r ? <><p>{date(r.at)} · {r.fromMonth} ~ {r.toMonth} · {r.removed}건 정리 · 실행 당시 남은 대상 {r.remainingAtExecution}건</p><p>본사 기준 {r.policyRevision}차 · 보관 종료일 {r.deadline}</p>
      {v && <p role={v.absent ? "status" : "alert"}>{v.absent ? "재조회 확인: 이번에 정리한 기록은 현재 업무 저장소에 없습니다." : "기록이 다시 나타났거나 재생성 방지 정보가 달라졌습니다. 별도 확인이 필요합니다."} {copies ? "이번 확인 범위에 남은 PC 사본" : "같은 기간에 남은 기록"} {v.remaining}건 · {date(v.checkedAt)}</p>}
    </> : <p>결과를 받지 못한 요청은 지우지 않습니다. 먼저 서버의 처리 여부를 확인하며, 실행되지 않은 요청만 같은 내용으로 다시 보낼 수 있습니다.</p>}
    <p>남은 범위: 내려받은 파일·서버 백업·저장장치 잔여 흔적·{copies ? "다른 PC·이전 서버 연결의 사본·PC 내부 PIN 복구 기록·현재 계정/보안정보" : kind === "account" ? "매장 PC의 요청/복구 사본·현재 계정과 로그인 보안정보" : kind === "activity" ? "계정 변경/복구 이력·현재 로그인 보안정보" : "접속/업무 이력"}·다른 직원자료. 대상 식별번호가 연결된 최소 처리 증거는 남습니다. 전체 삭제 완료는 아닙니다.</p>
    <div className="business-actions"><button disabled={busy} onClick={onCheck}>처리 여부·현재 결과 확인</button>{entry.state === "pending" && <button disabled={busy} onClick={onRetry}>미실행이면 같은 요청 다시 진행</button>}</div>
  </article>;
}
export function EmployeeNoticeCleanupPanel({ row, api, onDirtyChange, onBusyChange, onPendingChange, kind = "notice" }) {
  const daily = kind === "dailyClose", readAudit = kind === "businessRead", copies = kind === "accountCopies", activity = kind === "activity", account = kind === "account" || copies, history = activity || account || readAudit;
  const label = daily ? "일별 마감 개인 연결" : readAudit ? "실적 조회 기록의 직원 연결" : copies ? "PC 계정 변경 사본" : account ? "계정 변경·복구 이력" : activity ? "로그인·업무 이력" : "안내 읽음 기록";
  const apiRef = useRef(api); apiRef.current = api; const generation = useRef(0), active = useRef(false);
  const [entries, setEntries] = useState([]), [prepared, setPrepared] = useState(null), [id, setId] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState({ fromMonth: "", toMonth: "", anchorDate: "", anchorEvidence: "", noExceptions: false });
  const [checks, setChecks] = useState({ confirmed: false, copiesUnderstood: false }), [dirty, setDirty] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => { onDirtyChange?.(dirty || !!prepared || busy); onBusyChange?.(busy); return () => { onDirtyChange?.(false); onBusyChange?.(false); }; }, [dirty, !!prepared, busy, onDirtyChange, onBusyChange]);
  async function load(token) { const result = await apiRef.current.load(row.id); if (token === generation.current) {
    setEntries(result); setLoaded(true); onPendingChange?.(result.some(entry => entry.state === "pending"));
    if ((daily || readAudit) && result.some(entry => entry.request.operationId === id)) { setPrepared(null); setDirty(false); setChecks({ confirmed: false, copiesUnderstood: false }); }
  } }
  useEffect(() => {
    const reset = () => { const token = ++generation.current; setEntries([]); setLoaded(false); setPrepared(null); setChecks({ confirmed: false, copiesUnderstood: false }); setError(""); load(token).catch(e => { if (token === generation.current) setError(e.message); }); };
    reset(); window.addEventListener("bc-business-identity-changed", reset);
    return () => { generation.current++; window.removeEventListener("bc-business-identity-changed", reset); };
  }, [row.id]);
  async function work(task) {
    if (active.current) return; active.current = true; setBusy(true); setError(""); const token = generation.current;
    try { await task(token); }
    catch (e) { if (token === generation.current) setError(e.message); }
    finally { if (token === generation.current) await load(token).catch(e => setError(e.message)); active.current = false; setBusy(false); }
  }
  const set = patch => { setForm(old => ({ ...old, ...patch })); setPrepared(null); setDirty(true); };
  const pending = entries.some(e => e.state === "pending");
  const canPrepare = row.state === "reviewed" && (!(daily || readAudit) || loaded && row.review?.decision === "proceed") && ["erasure", "retention"].includes(row.requestKind) && row.groups.includes(daily ? "performance" : account ? "account" : "receipts");
  return <section className="employee-data-preview"><h4>{copies ? "이 PC의 계정 변경 사본" : `본사 서버의 ${label}`} 실제 정리</h4><p>{daily
    ? `선택한 영업일의 모든 확정·정정본에서 이 직원의 이름·식별번호·개인 실적 연결을 제거합니다. 매장·프로그램·예약 합계와 다른 직원 기록은 보존하고 ‘${DAILY_CLOSE_CLEANUP_LABEL}’로 표시합니다. ${dailyCopies}은 정리하지 않습니다. 완전한 익명화가 아닙니다.`
    : readAudit
    ? "해당 직원이 포함된 일별·월별 실적 조회 기록에서 그 직원의 연결만 정리합니다. 다른 직원·본사 수행자·조회 사실은 보존하며 현재 계정이나 실적 원문은 바꾸지 않습니다. 이 종류의 본사 보관 기준과 보존 예외를 먼저 확인해주세요."
    : copies
    ? "본사에서 이미 정리한 계정 변경 요청·결과 사본을 이 PC에서도 정리합니다. 현재 본사 연결에 속한 사본만 확인하며, 전송 중·결과 미확인·본사 정리 미확인 요청은 보존합니다. 현재 계정·PIN·비밀번호를 바꾸지 않습니다."
    : account
    ? "계정 생성·변경 기록과 그 결과 사본, 완료·취소·거절된 PIN/비밀번호 복구 요청 및 관련 이력을 묶어 정리합니다. 현재 계정·PIN·비밀번호는 그대로입니다. 진행 중인 요청은 정리하지 않으며, 복구 이력은 마지막 처리 시각으로 기간을 판단합니다."
    : activity
    ? "이 매장에서 이 직원이 수행한 중앙 로그인·업무 실행 이력만 정리합니다. 현재 로그인 세션·비밀번호·PIN·접속 차단 정보와 매출/마감 원문은 바꾸지 않습니다. 보안 조사 등 별도 보존 예외를 먼저 확인해주세요."
    : "이 직원이 안내문을 읽었다는 기록만 정리합니다. 안내문 원문과 다른 직원 기록은 보존합니다. 매장 PC에는 이 읽음 원문을 따로 저장하지 않습니다."}</p>
    {error && <p role="alert">{error}</p>}
    {(daily || readAudit) && !loaded && !error && <p>이 PC에 보관한 요청을 확인하고 있습니다.</p>}
    {entries.map(entry => <NoticeCleanupOutcome key={entry.id} kind={kind} entry={entry} busy={busy} onCheck={() => work(() => apiRef.current.confirm(entry.id, false))} onRetry={() => work(() => apiRef.current.confirm(entry.id, true))} />)}
    {canPrepare && !pending && <><form className="employee-data-form" onSubmit={e => { e.preventDefault(); work(async token => {
      const result = await apiRef.current.prepare({ ...form, caseId: row.id, expectedRevision: row.revision });
      if (token === generation.current) { setPrepared(result); setId(crypto.randomUUID()); setChecks({ confirmed: false, copiesUnderstood: false }); }
    }); }}><fieldset disabled={busy || !!prepared}><legend>{row.subjectName} · {daily ? "영업일 범위" : history ? "이력 발생 시기" : "읽음 시기"}와 기준일 확인</legend>
      <label>시작 월<input type="month" required value={form.fromMonth} onChange={e => set({ fromMonth: e.target.value })} /></label>
      <label>마지막 월<input type="month" required value={form.toMonth} onChange={e => set({ toMonth: e.target.value })} /></label>
      <label>본사 기준에 따라 확인한 기준일<input type="date" required value={form.anchorDate} onChange={e => set({ anchorDate: e.target.value })} /></label>
      <label>기준일 확인 근거 · 매장에만 보관<textarea required maxLength={2000} value={form.anchorEvidence} onChange={e => set({ anchorEvidence: e.target.value })} /></label>
      <label><input type="checkbox" checked={form.noExceptions} onChange={e => set({ noExceptions: e.target.checked })} /> 별도 보존할 예외가 없음을 확인했습니다.</label>
      <button disabled={!form.noExceptions}>{daily || history ? label : "안내 기록"} 정리 대상 확인</button>
    </fieldset></form>
    {prepared && <div>{daily ? <DailyCloseCleanupPlan prepared={prepared} /> : readAudit ? <BusinessReadCleanupPlan prepared={prepared} /> : <><RetentionPolicyDetails policy={prepared.policy} /><p>보관 종료일 {prepared.plan.deadline} · 전체 대상 {prepared.plan.total}건 중 이번 {prepared.plan.items.length}건. 100건을 넘으면 결과 확인 후 남은 기록을 이어서 정리합니다.</p>
      {account && <p>{copies ? "한 건은 이 PC에 저장된 요청 사본 한 묶음입니다. 당시 결과가 있으면 함께 정리하며, 아래에 포함 내용을 표시합니다." : "한 건은 요청 원문과 관련 이력·결과 사본을 합친 묶음입니다. 아래에 실제 저장 기록 수를 함께 표시합니다."}</p>}
      {copies && <p>본사 정리 또는 처리 결과를 확인하지 못해 유지하는 요청 {prepared.held}건. 다른 직원의 요청도 이 숫자에 포함될 수 있으며, 이 화면에서 자동 취소하지 않습니다.</p>}
      <div className="business-table"><table className="data-table"><thead><tr><th>{history ? "이력 종류·작업" : "안내문·버전"}</th><th>{history ? "발생 시각" : "읽음 시각"}</th>{account && <th>{copies ? "포함 내용" : "저장 기록"}</th>}</tr></thead><tbody>{prepared.plan.items.map(item => <tr key={history ? item.keyHash : item.receiptHash}><td>{account ? `${ACCOUNT_HISTORY_CATEGORIES[item.category]} · ${accountHistoryActionLabel(item.action)}` : activity ? `${ACTIVITY_CATEGORIES[item.category]} · ${activityActionLabel(item.action)}` : `${item.title} · ${item.revision}차`}</td><td>{date(history ? item.at : item.receivedAt)}</td>{account && <td>{copies ? item.records > 1 ? "요청·결과" : "요청" : `${item.records}개`}</td>}</tr>)}</tbody></table></div></>}
      <fieldset className="employee-cleanup-confirm" disabled={busy}><legend>실제 정리 전 최종 확인</legend><label><input type="checkbox" checked={checks.confirmed} onChange={e => setChecks(old => ({ ...old, confirmed: e.target.checked }))} /> {readAudit ? "위 조회 기록에서 해당 직원의 연결을 실제 정리합니다." : "이 직원의 위 기록을 실제 정리합니다."} 프로그램에서 되돌릴 수 없습니다.</label>
        <label><input type="checkbox" checked={checks.copiesUnderstood} onChange={e => setChecks(old => ({ ...old, copiesUnderstood: e.target.checked }))} /> 외부 사본·백업·다른 자료 확인은 남는 것을 이해했습니다.</label>
        <div className="business-actions"><button disabled={!prepared.plan.items.length || !checks.confirmed || !checks.copiesUnderstood} onClick={() => work(async token => {
          await apiRef.current.execute({ prepared, operationId: id, ...checks }); if (token === generation.current) { setPrepared(null); setDirty(false); }
        })}>위 {label} 실제 정리</button><button className="secondary-button" onClick={() => { setPrepared(null); setChecks({ confirmed: false, copiesUnderstood: false }); }}>범위 다시 선택</button></div>
      </fieldset></div>}
    </>}
  </section>;
}
