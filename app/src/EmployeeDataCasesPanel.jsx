import { isStoreManagerActor, isHeadquartersActor } from "./domain/masterStoreAccess.js";
import { useEffect, useRef, useState } from "react";
import { DATA_CASE_KINDS, DATA_CASE_GROUPS, DATA_CASE_OUTCOMES, dataCaseOutcomes, projectDataCaseResult } from "./domain/employeeDataCases.js";
import "./employeeDataCases.css";
import { EmployeeDataAccessPanel } from "./EmployeeDataAccessPanel.jsx";
import { EmployeeManagedAccessFilesPanel } from "./EmployeeManagedAccessFilesPanel.jsx";
import { EmployeeBackupStatusPanel } from "./EmployeeBackupStatusPanel.jsx";
import { EmployeeRetentionPanel, EmployeeSettlementCleanupPanel, EmployeeCleanupReceipt } from "./EmployeeRetentionPanel.jsx";
import { EmployeeNoticeCleanupPanel } from "./EmployeeNoticeCleanupPanel.jsx";
import { EmployeeMonthlyReportCleanupPanel } from "./EmployeeMonthlyReportCleanupPanel.jsx";
import {EmployeeDailyLocalCleanupPanel} from "./EmployeeDailyLocalCleanupPanel.jsx";
import { RETENTION_GROUPS } from "./domain/employeeRetention.js";
import { canPrepareEmployeeDataAccess } from "./domain/employeeDataAccess.js";

const states = { received: "접수", reviewed: "검토 완료 · 실제 처리 확인 전", held: "검토 보류", concluded: "매장 결과 기록 완료" };
const stamp = value => new Date(value).toLocaleString("ko-KR");
const newId = () => crypto.randomUUID();
export function DataCaseIntake({ staff, busy, onSave, onCancel, onDirty }) {
  const [form, setForm] = useState({ id: newId(), operationId: newId(), action: "create", expectedRevision: 0, staffId: "", requestKind: "access", groups: [], detail: "", subjectChecked: false });
  const set = patch => { setForm(old => ({ ...old, ...patch })); onDirty(true); };
  return <form className="employee-data-form" onSubmit={e => { e.preventDefault(); onSave(form.requestKind === "retention" ? form : { ...form, identityCheckMode: "store" }); }}><fieldset disabled={busy}><legend>새 요청·정리 대상 접수</legend>
    <label>대상 관리사<select required value={form.staffId} onChange={e => set({ staffId: e.target.value, subjectChecked: false })}><option value="">관리사 선택</option>{staff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
    <label>요청 종류<select value={form.requestKind} onChange={e => set({ requestKind: e.target.value, subjectChecked: false })}>{Object.entries(DATA_CASE_KINDS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
    <div className="employee-data-checks">{Object.entries(DATA_CASE_GROUPS).map(([id, label]) => <label key={id}><input type="checkbox" checked={form.groups.includes(id)} onChange={e => set({ groups: e.target.checked ? [...form.groups, id] : form.groups.filter(v => v !== id) })} />{label}</label>)}</div>
    <label>요청 내용{form.requestKind === "access" ? " (선택)" : ""} · 매장 PC에만 보관<textarea required={form.requestKind !== "access"} maxLength={2000} value={form.detail} onChange={e => set({ detail: e.target.value })} /></label>
    <small>고객 차트·신분증·계약서·PIN·비밀번호를 적거나 첨부하지 마세요. 보관기간 종료 검토는 대상 접수이며 자동 삭제가 아닙니다.</small>
    {form.requestKind !== "retention" && <small>매장관리자가 기존 직원정보와 대조하고, 애매할 때만 신분증 원본을 확인합니다. 본인 확인 결과나 신분증 사본을 프로그램에 기록하지 않습니다.</small>}
    {form.requestKind === "retention" && <label><input type="checkbox" checked={form.subjectChecked} onChange={e => set({ subjectChecked: e.target.checked })} /> 정리 대상 직원이 맞는지 확인했습니다.</label>}
    <div className="business-actions"><button type="submit" disabled={!form.staffId || !form.groups.length || form.requestKind === "retention" && !form.subjectChecked}>매장에 접수 저장</button><button type="button" className="secondary-button" onClick={onCancel}>작성 취소</button></div>
  </fieldset></form>;
}
export function DataCaseReview({ row, busy, onSave, onDirty }) {
  const [form, setForm] = useState({ scope: "", preservation: "", policyReference: "", decision: "hold", confirmed: false });
  const set = patch => { setForm(old => ({ ...old, ...patch })); onDirty(true); };
  return <form className="employee-data-form" onSubmit={e => { e.preventDefault(); onSave({ ...form, id: row.id, operationId: newId(), action: "review", expectedRevision: row.revision }); }}><fieldset disabled={busy}><legend>매장관리자 검토</legend>
    <label>확인한 자료 범위·위치<textarea required maxLength={2000} value={form.scope} onChange={e => set({ scope: e.target.value })} /></label>
    <label>계속 보존해야 하는 자료·사유 확인<textarea required maxLength={2000} value={form.preservation} onChange={e => set({ preservation: e.target.value })} /></label>
    {["erasure", "retention"].includes(row.requestKind) && <label>확인한 보관 기준·시작일·기간 근거<textarea maxLength={2000} value={form.policyReference} onChange={e => set({ policyReference: e.target.value })} /><small>기준이 아직 정해지지 않았다면 보류합니다. 퇴사했거나 화면에서 이름을 숨겼다는 이유만으로 삭제하지 않습니다.</small></label>}
    <label>검토 결정<select value={form.decision} onChange={e => set({ decision: e.target.value })}><option value="hold">보류 · 추가 확인 필요</option><option value="proceed">검토 완료 · 매장에서 처리 진행</option></select></label>
    <label><input type="checkbox" checked={form.confirmed} onChange={e => set({ confirmed: e.target.checked })} /> 대상과 보존 필요성을 직접 확인했습니다.</label>
    <button type="submit" disabled={!form.confirmed}>검토 결과 저장</button>
    <small>본사 승인은 필요하지 않습니다. 이 버튼은 검토 기록만 저장하며 원본을 변경·삭제하지 않습니다.</small>
  </fieldset></form>;
}
export function DataCaseConclusion({ row, busy, onSave, onDirty }) {
  const [form, setForm] = useState({ outcome: "", detail: "", evidence: "", performedConfirmed: false, notifiedConfirmed: false });
  const set = patch => { setForm(old => ({ ...old, ...patch })); onDirty(true); };
  const options = dataCaseOutcomes(row.requestKind, row.state);
  return <form className="employee-data-form" onSubmit={e => { e.preventDefault(); onSave({ ...form, id: row.id, operationId: newId(), action: "conclude", expectedRevision: row.revision }); }}><fieldset disabled={busy}><legend>실제 처리 후 결과 직접 기록</legend>
    <p>해당 직원관리·정산 화면 또는 별도 관리 절차에서 처리한 뒤 기록합니다. 이 기록 자체가 조회 자료 제공·원본 정정·삭제를 실행하거나 검증하는 기능은 아닙니다.</p>
    <label>처리 결과<select required value={form.outcome} onChange={e => set({ outcome: e.target.value })}><option value="">결과 선택</option>{options.map(id => <option key={id} value={id}>{DATA_CASE_OUTCOMES[id]}</option>)}</select></label>
    <label>실제 처리 내용·요청자 안내<textarea required maxLength={2000} value={form.detail} onChange={e => set({ detail: e.target.value })} /></label>
    <label>처리 위치·근거·관련 사본 확인<textarea required maxLength={2000} value={form.evidence} onChange={e => set({ evidence: e.target.value })} /></label>
    <label><input type="checkbox" checked={form.performedConfirmed} onChange={e => set({ performedConfirmed: e.target.checked })} /> 기록한 처리 결과를 직접 확인했습니다.</label>
    <label><input type="checkbox" checked={form.notifiedConfirmed} onChange={e => set({ notifiedConfirmed: e.target.checked })} /> 요청자에게 결과를 안내했습니다. 자체 정리 검토는 담당자에게 안내했습니다.</label>
    <button type="submit" disabled={!form.performedConfirmed || !form.notifiedConfirmed}>매장 처리 결과 확정</button>
  </fieldset></form>;
}
export function DataCaseResultNotice({ report }) {
  return <div className="employee-data-notice"><dl><dt>요청 종류</dt><dd>{DATA_CASE_KINDS[report.requestKind]}</dd><dt>상태</dt><dd>매장 결과 기록 완료</dd><dt>결과 분류</dt><dd>{DATA_CASE_OUTCOMES[report.outcome]}</dd><dt>접수 시각</dt><dd>{stamp(report.openedAt)}</dd><dt>결과 기록 시각</dt><dd>{stamp(report.concludedAt)}</dd></dl><small>알림을 구분하는 무작위 접수번호가 함께 전송됩니다. 직원 이름·직원번호·요청 상세·급여액·정산표·처리 근거는 보내지 않습니다. 본사 수신은 삭제·정정 실행의 검증이나 승인이 아닙니다.</small></div>;
}
export function EmployeeDataCasesPanel({ api, actor, headquarters = false, onDirtyChange }) {
  const apiRef = useRef(api); apiRef.current = api;
  const generation = useRef(0), active = useRef(false);
  const backupOpenButton = useRef(null);
  const backupSelections = useRef({});
  const [data, setData] = useState(null), [reporting, setReporting] = useState(null), [results, setResults] = useState([]);
  const [storeId, setStoreId] = useState(""), [cursor, setCursor] = useState(null), [selected, setSelected] = useState(""), [create, setCreate] = useState(false);
  const [formMode, setFormMode] = useState("");
  const [backupOpen, setBackupOpen] = useState(false);
  const [policyDirty, setPolicyDirty] = useState(false);
  const [policyGroup, setPolicyGroup] = useState("settlement");
  const [dailyClosePending, setDailyClosePending] = useState(null);
  const [monthlyPending, setMonthlyPending] = useState(null);
  const [businessReadPending, setBusinessReadPending] = useState(null);
  const [dirty, setDirty] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const [preview, setPreview] = useState(null), [confirmed, setConfirmed] = useState(false);
  const allowed = actor?.authenticated && (headquarters ? isHeadquartersActor(actor) : isStoreManagerActor(actor));
  useEffect(() => { onDirtyChange?.(dirty || policyDirty || create || busy || !!preview); return () => onDirtyChange?.(false); }, [dirty, policyDirty, create, busy, !!preview, onDirtyChange]);
  async function reload(token) {
    const local = headquarters ? null : await apiRef.current.load();
    const central = await apiRef.current.reporting().catch(() => ({ available: false, stores: [], requests: [] }));
    if (token !== generation.current) return;
    setData(local); setReporting(central);
  }
  useEffect(() => {
    const token = ++generation.current;
    backupSelections.current = {};
    setData(null); setReporting(null); setResults([]); setSelected(""); setCreate(false); setFormMode(""); setBackupOpen(false); setDirty(false); setPreview(null); setConfirmed(false); setError("");
    if (allowed) reload(token).catch(e => { if (token === generation.current) setError(e.message); });
    const identity = () => { const next = ++generation.current; backupSelections.current = {}; setReporting(null); setResults([]); setPreview(null); setConfirmed(false); setBackupOpen(false); setStoreId(""); setCursor(null); if (allowed) reload(next).catch(() => {}); };
    window.addEventListener("bc-business-identity-changed", identity);
    return () => { generation.current++; window.removeEventListener("bc-business-identity-changed", identity); };
  }, [actor?.id, actor?.storeId, actor?.role, actor?.authenticated, headquarters]);
  async function work(action, done, saved = false) {
    if (active.current) return;
    active.current = true; setBusy(true); setError(""); setMessage(""); const token = generation.current;
    try { const result = await action(); if (token !== generation.current) return;
      if (saved) { setCreate(false); setDirty(false); setFormMode(""); setSelected(result.id); }
      await reload(token); if (token === generation.current) { setMessage(done); setPreview(null); setConfirmed(false); }
      return result;
    } catch (e) { if (token === generation.current) setError(e.message); } finally { active.current = false; setBusy(false); }
  }
  const save = input => work(() => apiRef.current.change(input), "매장에 기록했습니다. 본사 승인 없이 처리하며 원본 자료는 이 기록만으로 변경되지 않습니다.", true);
  const readPage = append => work(async () => {
    const token = generation.current;
    const result = await apiRef.current.read({ binding: reporting.binding, storeId, afterId: append ? cursor : null });
    if (token !== generation.current) return;
    setResults(old => append ? [...old, ...result.items] : result.items); setCursor(result.nextAfterId);
  }, "본사에 도착한 결과 알림입니다.");
  const notifyHeadquarters = () => work(async () => {
    const token = generation.current, binding = reporting.binding;
    const pending = await apiRef.current.queue({ binding, id: row.id, expectedRevision: row.revision, report: preview, confirmed: true });
    if (token !== generation.current) return;
    setPreview(null); setConfirmed(false);
    await reload(token);
    if (token !== generation.current) return;
    return apiRef.current.send({ binding, id: pending.id });
  }, "본사에서 결과 알림을 받았습니다.");
  const row = data?.cases.find(item => item.id === selected);
  const queued = reporting?.requests?.find(item => item.request.report.caseId === row?.id);
  useEffect(() => {
    let live = true, read = 0;
    const refresh = () => { const token = ++read; setDailyClosePending(null);
      const cleanup=apiRef.current.dailyCloseCleanup??apiRef.current.dailyLocalCleanup;
      if (!row || !cleanup || !row.groups.includes("performance") || !["erasure", "retention"].includes(row.requestKind)) { setDailyClosePending(false); return; }
      cleanup.pending(row.id).then(pending => { if (live && token === read) setDailyClosePending(pending); })
        .catch(e => { if (live && token === read) { setDailyClosePending(true); setError(e.message); } });
    };
    refresh(); window.addEventListener("bc-business-identity-changed", refresh);
    return () => { live = false; read++; window.removeEventListener("bc-business-identity-changed", refresh); };
  }, [row?.id, row?.revision, !!api.dailyCloseCleanup,!!api.dailyLocalCleanup]);
  const dailyGuard = !!row && !!(api.dailyCloseCleanup||api.dailyLocalCleanup) && row.groups.includes("performance") && ["erasure", "retention"].includes(row.requestKind) && dailyClosePending !== false;
  useEffect(() => {
    let live = true, read = 0;
    const refresh = () => { const token = ++read; setMonthlyPending(null);
      const cleanup = apiRef.current.monthlyReportCleanup ?? apiRef.current.monthlyCopiesCleanup;
      if (!row || !cleanup || !row.groups.includes("performance") || !["erasure", "retention"].includes(row.requestKind)) { setMonthlyPending(false); return; }
      cleanup.pending(row.id).then(pending => { if (live && token === read) setMonthlyPending(pending); })
        .catch(e => { if (live && token === read) { setMonthlyPending(true); setError(e.message); } });
    };
    refresh(); window.addEventListener("bc-business-identity-changed", refresh);
    return () => { live = false; read++; window.removeEventListener("bc-business-identity-changed", refresh); };
  }, [row?.id, row?.revision, !!api.monthlyReportCleanup, !!api.monthlyCopiesCleanup]);
  const monthlyGuard = !!row && !!(api.monthlyReportCleanup || api.monthlyCopiesCleanup) && row.groups.includes("performance") && ["erasure", "retention"].includes(row.requestKind) && monthlyPending !== false;
  useEffect(() => {
    let live = true, read = 0;
    const refresh = () => { const token = ++read; setBusinessReadPending(null);
      const cleanup = apiRef.current.businessReadCleanup;
      if (!row || !cleanup || !row.groups.includes("receipts") || !["erasure", "retention"].includes(row.requestKind)) { setBusinessReadPending(false); return; }
      cleanup.pending(row.id).then(pending => { if (live && token === read) setBusinessReadPending(pending); })
        .catch(e => { if (live && token === read) { setBusinessReadPending(true); setError(e.message); } });
    };
    refresh(); window.addEventListener("bc-business-identity-changed", refresh);
    return () => { live = false; read++; window.removeEventListener("bc-business-identity-changed", refresh); };
  }, [row?.id, row?.revision, !!api.businessReadCleanup]);
  const businessReadGuard = !!row && !!api.businessReadCleanup && row.groups.includes("receipts") && ["erasure", "retention"].includes(row.requestKind) && businessReadPending !== false;
  if (!allowed) return <p role="status">직원자료 요청은 매장관리자가 PC에서 처리합니다. 본사에서는 결과 알림만 확인합니다.</p>;
  return <section className="settings-card employee-data-cases"><header className="business-heading"><div><h2>{headquarters ? "매장의 직원자료 처리 결과" : "직원자료 요청·정리 검토"}</h2><small>{headquarters ? "매장이 직접 처리한 결과 알림 · 본사 승인 단계 없음" : "상세 내용은 이 매장 PC에만 보관 · 실제 처리와 결과 기록을 구분"}</small></div>
    {!headquarters && !backupOpen && <button disabled={busy || dirty || policyDirty || create || !!preview || !data} onClick={() => { setCreate(true); setSelected(""); }}>새 요청·정리 대상</button>}</header>
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    {api.retention && !backupOpen && <><label>보관 기준의 자료 종류<select value={policyGroup} disabled={dirty || busy || create || policyDirty} onChange={e => setPolicyGroup(e.target.value)}>{Object.entries(RETENTION_GROUPS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label><EmployeeRetentionPanel key={policyGroup} group={policyGroup} api={api.retention} headquarters={headquarters} disabled={dirty || busy || create} onDirtyChange={setPolicyDirty} /></>}
    {!headquarters && !backupOpen && <p>보관기간이 지나도 자동 삭제하지 않습니다. 검토한 정산자료·일별 마감 개인 연결·안내 읽음 기록·중앙 로그인/업무 이력·실적 조회 기록의 직원 연결·계정 변경/종료된 복구 이력은 종류별 본사 기준을 확인한 뒤 실제 정리할 수 있습니다. 다른 직원자료·내려받은 파일·외부 백업의 처리는 별도로 남습니다.</p>}
    {headquarters ? <>
      {!reporting?.available ? <p>본사 계정과 매장 연결을 확인해주세요.</p> : <>
        <div className="business-actions"><label>결과를 볼 매장<select value={storeId} disabled={busy} onChange={e => { setStoreId(e.target.value); setResults([]); setCursor(null); }}><option value="">매장 선택</option>{reporting.stores.map(s => <option value={s.id} key={s.id}>{s.name}</option>)}</select></label>
          <button disabled={busy || !storeId} onClick={() => readPage(false)}>결과 조회</button>
        </div>
        {results.map(item => <article key={item.report.caseId}><DataCaseResultNotice report={item.report} /><small>본사 수신 {stamp(item.receivedAt)}</small></article>)}
        {cursor && <button disabled={busy} onClick={() => readPage(true)}>다음 결과</button>}
      </>}
    </> : <>
      {!data && !error && <p>매장 요청을 불러오는 중입니다.</p>}
      {create && data && <DataCaseIntake staff={data.staff} busy={busy} onSave={save} onDirty={setDirty} onCancel={() => { setCreate(false); setDirty(false); }} />}
      {data && !create && !backupOpen && <div className="business-table"><table className="data-table"><thead><tr><th>직원·접수</th><th>요청·상태</th><th>확인</th></tr></thead><tbody>{data.cases.map(item => <tr key={item.id}><td>{item.subjectName}<small>{stamp(item.openedAt)}</small></td><td>{DATA_CASE_KINDS[item.requestKind]}<small>{states[item.state]}</small></td><td><button disabled={busy || dirty || !!preview} onClick={() => { setSelected(item.id); setFormMode(""); }}>요청 보기</button></td></tr>)}</tbody></table>{!data.cases.length && <p>접수한 요청이 없습니다.</p>}</div>}
      {row && !create && backupOpen && api.backupStatus && <EmployeeBackupStatusPanel key={`backup:${row.id}:${row.revision}`} row={row} api={api.backupStatus} initialJobId={backupSelections.current[row.id]} onJobChange={id => { backupSelections.current[row.id] = id; }} onClose={() => { setBackupOpen(false); requestAnimationFrame(() => backupOpenButton.current?.focus()); }} />}
      {row && !create && !backupOpen && <article className="employee-data-detail"><h3>{row.subjectName} · {DATA_CASE_KINDS[row.requestKind]}</h3><p className="employee-data-original">{row.detail}</p><small>{row.groups.map(id => DATA_CASE_GROUPS[id]).join(" · ")}</small>
        {api.backupStatus && ["erasure", "retention"].includes(row.requestKind) && <div className="business-actions employee-backup-entry"><div><strong>서버 복구 사본 현황</strong><small>이 접수의 중앙 정리 결과와 서버 사본 반영을 따로 확인합니다.</small></div><button ref={backupOpenButton} disabled={busy || dirty || policyDirty || !!preview} onClick={() => { setFormMode(""); setBackupOpen(true); }}>현황 열기</button></div>}
        {row.requestKind === "access" && api.accessFiles && <div className="business-actions"><button disabled={busy || dirty || policyDirty} onClick={() => setFormMode(formMode === "access-files" ? "" : "access-files")}>관리 파일 조회·폐기</button>
          {formMode === "access-files" && <button disabled={busy} className="secondary-button" onClick={() => { setFormMode(""); setDirty(false); }}>관리 파일 닫기</button>}</div>}
        {formMode === "access-files" && api.accessFiles && <EmployeeManagedAccessFilesPanel key={`access-files:${row.id}`} row={row} api={api.accessFiles} onDirtyChange={setDirty} onBusyChange={setBusy} />}
        {row.groups.includes("performance") && ["erasure", "retention"].includes(row.requestKind) && api.dailyCloseCleanup && <button disabled={busy || dirty || policyDirty} onClick={() => { setPolicyGroup("daily_close"); setFormMode(formMode === "daily-close-cleanup" ? "" : "daily-close-cleanup"); }}>일별 마감 개인 연결 정리·결과</button>}
        {formMode === "daily-close-cleanup" && api.dailyCloseCleanup && <EmployeeNoticeCleanupPanel key={`daily-close:${row.id}:${row.revision}`} kind="dailyClose" row={row} api={api.dailyCloseCleanup} onDirtyChange={setDirty} onBusyChange={setBusy} onPendingChange={setDailyClosePending} />}
        {row.groups.includes("performance")&&["erasure","retention"].includes(row.requestKind)&&api.dailyLocalCleanup&&<button disabled={busy||dirty||policyDirty} onClick={()=>{setPolicyGroup("daily_close");setFormMode(formMode==="daily-local-cleanup"?"":"daily-local-cleanup");}}>이 PC의 일별 마감 정리·결과</button>}
        {formMode==="daily-local-cleanup"&&api.dailyLocalCleanup&&<EmployeeDailyLocalCleanupPanel key={`daily-local:${row.id}:${row.revision}`} row={row} api={api.dailyLocalCleanup} onDirtyChange={setDirty} onBusyChange={setBusy} onPendingChange={()=>apiRef.current.dailyLocalCleanup.pending(row.id).then(setDailyClosePending).catch(()=>setDailyClosePending(true))}/>}
        {dailyGuard && <p role="status">일별 마감 정리 요청의 처리 여부를 확인하기 전에는 검토 내용을 바꾸거나 접수 결과를 완료할 수 없습니다. ‘일별 마감 개인 연결 정리·결과’에서 조회해주세요.</p>}
        {row.groups.includes("performance") && ["erasure", "retention"].includes(row.requestKind) && api.monthlyReportCleanup && <button disabled={busy || dirty || policyDirty} onClick={() => { setPolicyGroup("monthly_report"); setFormMode(formMode === "monthly-cleanup" ? "" : "monthly-cleanup"); }}>월별 보고 개인 연결 정리·결과</button>}
        {formMode === "monthly-cleanup" && api.monthlyReportCleanup && <EmployeeMonthlyReportCleanupPanel key={`monthly:${row.id}:${row.revision}`} row={row} api={api.monthlyReportCleanup} onDirtyChange={setDirty} onBusyChange={setBusy} onPendingChange={() => apiRef.current.monthlyReportCleanup.pending(row.id).then(setMonthlyPending).catch(() => setMonthlyPending(true))} />}
        {row.groups.includes("performance") && ["erasure", "retention"].includes(row.requestKind) && api.monthlyCopiesCleanup && <button disabled={busy || dirty || policyDirty} onClick={() => { setPolicyGroup("monthly_report"); setFormMode(formMode === "monthly-copies" ? "" : "monthly-copies"); }}>이 PC의 실적 사본 정리·결과</button>}
        {formMode === "monthly-copies" && api.monthlyCopiesCleanup && <EmployeeMonthlyReportCleanupPanel key={`monthly-copies:${row.id}:${row.revision}`} localCopies row={row} api={api.monthlyCopiesCleanup} onDirtyChange={setDirty} onBusyChange={setBusy} onPendingChange={() => apiRef.current.monthlyCopiesCleanup.pending(row.id).then(setMonthlyPending).catch(() => setMonthlyPending(true))} />}
        {monthlyGuard && <p role="status">월별 보고 또는 PC 사본 요청의 결과를 확인하기 전에는 검토 내용·접수 결과를 바꾸지 않습니다. 해당 정리·결과 화면에서 조회해주세요.</p>}
        {row.groups.includes("receipts") && ["erasure", "retention"].includes(row.requestKind) && api.noticeCleanup && <button disabled={busy || dirty || policyDirty} onClick={() => { setPolicyGroup("notice_receipts"); setFormMode(formMode === "notice-cleanup" ? "" : "notice-cleanup"); }}>안내 읽음 기록 정리·결과</button>}
        {formMode === "notice-cleanup" && api.noticeCleanup && <EmployeeNoticeCleanupPanel key={`notice:${row.id}:${row.revision}`} row={row} api={api.noticeCleanup} onDirtyChange={setDirty} onBusyChange={setBusy} />}
        {row.groups.includes("receipts") && ["erasure", "retention"].includes(row.requestKind) && api.activityCleanup && <button disabled={busy || dirty || policyDirty} onClick={() => { setPolicyGroup("activity_history"); setFormMode(formMode === "activity-cleanup" ? "" : "activity-cleanup"); }}>로그인·업무 이력 정리·결과</button>}
        {formMode === "activity-cleanup" && api.activityCleanup && <EmployeeNoticeCleanupPanel key={`activity:${row.id}:${row.revision}`} kind="activity" row={row} api={api.activityCleanup} onDirtyChange={setDirty} onBusyChange={setBusy} />}
        {row.groups.includes("receipts") && ["erasure", "retention"].includes(row.requestKind) && api.businessReadCleanup && <button disabled={busy || dirty || policyDirty} onClick={() => { setPolicyGroup("business_read_history"); setFormMode(formMode === "business-read-cleanup" ? "" : "business-read-cleanup"); }}>실적 조회 기록의 직원 연결 정리·결과</button>}
        {formMode === "business-read-cleanup" && api.businessReadCleanup && <EmployeeNoticeCleanupPanel key={`business-read:${row.id}:${row.revision}`} kind="businessRead" row={row} api={api.businessReadCleanup} onDirtyChange={setDirty} onBusyChange={setBusy} onPendingChange={setBusinessReadPending} />}
        {businessReadGuard && <p role="status">실적 조회 기록 정리 요청의 처리 여부를 확인하기 전에는 검토 내용·접수 결과를 바꾸지 않습니다. ‘실적 조회 기록의 직원 연결 정리·결과’에서 조회해주세요.</p>}
        {row.groups.includes("account") && ["erasure", "retention"].includes(row.requestKind) && api.accountCleanup && <button disabled={busy || dirty || policyDirty} onClick={() => { setPolicyGroup("account_history"); setFormMode(formMode === "account-cleanup" ? "" : "account-cleanup"); }}>계정 변경·복구 이력 정리·결과</button>}
        {formMode === "account-cleanup" && api.accountCleanup && <EmployeeNoticeCleanupPanel key={`account:${row.id}:${row.revision}`} kind="account" row={row} api={api.accountCleanup} onDirtyChange={setDirty} onBusyChange={setBusy} />}
        {row.groups.includes("account") && ["erasure", "retention"].includes(row.requestKind) && api.accountCopies && <button disabled={busy || dirty || policyDirty} onClick={() => { setPolicyGroup("account_history"); setFormMode(formMode === "account-copies" ? "" : "account-copies"); }}>이 PC의 계정 변경 사본 정리·결과</button>}
        {formMode === "account-copies" && api.accountCopies && <EmployeeNoticeCleanupPanel key={`account-copies:${row.id}:${row.revision}`} kind="accountCopies" row={row} api={api.accountCopies} onDirtyChange={setDirty} onBusyChange={setBusy} />}
        {row.state !== "concluded" && <><div className="business-actions"><button disabled={busy || dirty || dailyGuard || monthlyGuard || businessReadGuard} onClick={() => setFormMode("review")}>검토 기록</button>
          {canPrepareEmployeeDataAccess(row) && api.prepareAccess && <button disabled={busy || dirty} onClick={() => setFormMode("access")}>열람 자료 모으기</button>}
          {["erasure", "retention"].includes(row.requestKind) && row.state === "reviewed" && row.groups.includes("settlement") && api.cleanup && <button disabled={busy || dirty || policyDirty} onClick={() => { setPolicyGroup("settlement"); setFormMode("cleanup"); }}>정산자료 실제 정리</button>}
          {["reviewed", "held"].includes(row.state) && <button disabled={busy || dirty || dailyGuard || monthlyGuard || businessReadGuard} onClick={() => setFormMode("result")}>처리 결과 기록</button>}{formMode && formMode !== "access-files" && <button disabled={busy} className="secondary-button" onClick={() => { setFormMode(""); setDirty(false); reload(generation.current).catch(e => setError(e.message)); }}>{formMode === "access" ? "열람본 닫기" : ["cleanup", "notice-cleanup", "activity-cleanup", "business-read-cleanup", "account-cleanup", "daily-close-cleanup", "daily-local-cleanup", "monthly-cleanup", "monthly-copies"].includes(formMode) ? "정리 화면 닫기" : "미저장 입력 취소"}</button>}</div>
          {formMode === "access" && canPrepareEmployeeDataAccess(row) && <EmployeeDataAccessPanel key={`access:${row.id}:${row.revision}`} row={row} api={api} onDirtyChange={setDirty} onBusyChange={setBusy} />}
          {formMode === "cleanup" && row.state === "reviewed" && api.cleanup && <EmployeeSettlementCleanupPanel key={`cleanup:${row.id}:${row.revision}`} row={row} api={api.cleanup} onDirtyChange={setDirty} onBusyChange={setBusy} />}
          {formMode === "review" && <DataCaseReview key={`review:${row.id}:${row.revision}`} row={row} busy={busy || dailyGuard || monthlyGuard || businessReadGuard} onSave={save} onDirty={setDirty} />}
          {formMode === "result" && ["reviewed", "held"].includes(row.state) && <DataCaseConclusion key={`result:${row.id}:${row.revision}`} row={row} busy={busy || dailyGuard || monthlyGuard || businessReadGuard} onSave={save} onDirty={setDirty} />}</>}
        <details><summary>접수·검토·결과 이력 {row.events.length}건</summary>{row.events.map(event => <div key={event.sequence}><strong>{stamp(event.at)} · {{ received: "접수", reviewed: "검토", concluded: "결과 기록" }[event.action]}</strong><p className="employee-data-original">{event.review ? `${event.review.scope}\n${event.review.preservation}\n${event.review.policyReference}` : event.result ? `${DATA_CASE_OUTCOMES[event.result.outcome]}\n${event.result.detail}\n${event.result.evidence}` : "매장관리자 접수"}</p></div>)}</details>
        {!!data.exports?.some(item => item.caseId === row.id) && <details><summary>열람본 파일 준비 기록 · 실제 전달 확인과 별개</summary>{data.exports.filter(item => item.caseId === row.id).map(item => <p key={item.id}>{stamp(item.at)} · {item.selection.fromMonth} ~ {item.selection.toMonth} · {item.selection.groups.map(group => DATA_CASE_GROUPS[group]).join(" / ")} · 파일 준비만 기록</p>)}</details>}
        {!!data.cleanups?.some(item => item.caseId === row.id) && api.cleanup && <details><summary>정산자료 실제 정리·남은 사본 확인</summary>{data.cleanups.filter(item => item.caseId === row.id).map(item => <EmployeeCleanupReceipt key={item.id} receipt={item} verify={api.cleanup.verify} disabled={busy} />)}</details>}
        {row.state === "concluded" && <><p>{DATA_CASE_OUTCOMES[row.result.outcome]} · 매장관리자가 실제 처리 결과를 직접 기록했습니다.</p>
          {!reporting?.available ? <p>본사 연결 전입니다. 매장 결과는 보관되며 연결 후 알릴 수 있습니다.</p> : queued ? <div><p>{queued.state === "acknowledged" ? "본사 결과 수신 확인" : "본사 전달 대기 · 매장 결과 보존"}</p>{queued.state !== "acknowledged" && <button disabled={busy} onClick={() => work(() => apiRef.current.send({ binding: reporting.binding, id: queued.id }), "본사에서 결과 알림을 받았습니다.")}>전달 다시 확인</button>}</div>
          : <button disabled={busy || !!preview} onClick={() => { setPreview(projectDataCaseResult(row)); setConfirmed(false); }}>본사 알림 미리보기</button>}
          {preview && <div className="employee-data-preview"><h4>본사에 보낼 내용</h4><DataCaseResultNotice report={preview} /><label><input type="checkbox" disabled={busy} checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> 위 결과 분류와 시각만 공유합니다.</label><div className="business-actions"><button disabled={busy || !confirmed} onClick={notifyHeadquarters}>본사에 결과 알림</button><button className="secondary-button" disabled={busy} onClick={() => { setPreview(null); setConfirmed(false); }}>미리보기 닫기</button></div></div>}
        </>}
      </article>}
    </>}
  </section>;
}
