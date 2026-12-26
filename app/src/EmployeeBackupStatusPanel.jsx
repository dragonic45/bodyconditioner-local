import { useEffect, useRef, useState } from "react";
import "./employeeBackupStatus.css";

const kinds = { notice: "안내 읽음 기록", activity: "로그인·업무 이력", account: "계정 변경·복구 이력", daily: "일별 마감 개인 연결", monthly: "월별 보고 개인 연결", readAudit: "실적 조회 기록의 직원 연결" };
const labels = { applied: "적용 확인", target_absent: "대상 없음 확인", pending: "아직 확인 못 함", unverified: "아직 확인 못 함", failed: "실패·확인 필요" };
const stamp = value => value ? new Date(value).toLocaleString("ko-KR") : "미확인";
const reason = copy => copy.state === "applied" ? "이번 중앙 정리 범위의 반영과 이전 파일 처리를 확인했습니다."
  : copy.state === "target_absent" ? "확인한 사본에 이번 대상 원문이 없고 정확한 재등장 방지 기록을 확인했습니다."
  : copy.state === "failed" ? "파일 처리가 끝나지 않았습니다. 중앙 정리 결과는 보존됩니다."
  : "파일·처리 근거 또는 이번 범위의 반영을 아직 확인하지 못했습니다.";
export function EmployeeBackupStatusPanel({ row, api, initialJobId = "", onJobChange, onClose }) {
  const apiRef = useRef(api); apiRef.current = api;
  const selectionRef = useRef(onJobChange); selectionRef.current = onJobChange;
  const title = useRef(null), generation = useRef(0), timer = useRef(null), latestObservations = useRef({});
  const [jobs, setJobs] = useState(null), [selected, setSelected] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [current, setCurrent] = useState(null), [previous, setPrevious] = useState({});
  useEffect(() => {
    const token = ++generation.current; latestObservations.current = {}; setJobs(null); setSelected(""); setCurrent(null); setPrevious({}); setError("");
    title.current?.focus();
    apiRef.current.load(row.id).then(values => { if (token === generation.current) { const id = values.some(job => job.id === initialJobId) ? initialJobId : values[0]?.id ?? ""; setJobs(values); setSelected(id); selectionRef.current?.(id); } })
      .catch(() => { if (token === generation.current) setError("이 접수의 중앙 작업을 불러오지 못했습니다. 현재 관리자 권한과 본사 연결을 확인해주세요."); });
    return () => { generation.current++; clearTimeout(timer.current); };
  }, [row.id, row.revision, row.staffId]);
  const chosen = jobs?.find(job => job.id === selected), last = previous[selected] ?? null;
  const switchJob = value => { generation.current++; clearTimeout(timer.current); setSelected(value); selectionRef.current?.(value); setCurrent(null); setError(""); setBusy(false); };
  const check = (refresh = true) => {
    if (!chosen) return;
    clearTimeout(timer.current); const token = ++generation.current, jobId = chosen.id, observationId = refresh ? latestObservations.current[jobId] ?? null : null;
    setBusy(true); setError(""); setCurrent(null);
    const poll = async () => {
      try {
        const status = await apiRef.current.read({ caseId: row.id, jobId, observationId });
        if (token !== generation.current) return;
        latestObservations.current[jobId] = status.observationId;
        setCurrent(status);
        if (status.state === "checked") setPrevious(values => ({ ...values, [jobId]: status }));
        if (["processing", "checking"].includes(status.state)) { timer.current = setTimeout(poll, 2000); return; }
        setBusy(false);
      } catch { if (token === generation.current) { setBusy(false); setError("현재 상태 조회에 실패했습니다. 이전 확인 결과를 이번 조회 성공으로 표시하지 않습니다."); } }
    };
    void poll();
  };
  const observed = current?.state === "checked" ? current : last, showingPrevious = !!observed && observed !== current;
  const counts = { applied: 0, target_absent: 0, unverified: 0, failed: 0 };
  for (const copy of observed?.copies ?? []) counts[copy.state === "pending" ? "unverified" : copy.state]++;
  return <section className="employee-backup-status" aria-labelledby="employee-backup-status-title">
    <header className="employee-backup-status-heading"><div><h3 id="employee-backup-status-title" ref={title} tabIndex={-1}>서버 복구 사본 현황</h3><p>{row.subjectName} · 선택한 접수의 중앙 정리 작업</p></div>
      <button onClick={onClose}>접수 상세로 돌아가기</button></header>
    <p>매장에서 명시 실행한 중앙 정리의 같은 대상·기간·자료 종류만 서버 관리 사본에 자동 반영합니다.</p>
    {error && <p role="alert">{error}</p>}
    {!jobs && !error && <p role="status">중앙 작업을 불러오는 중입니다.</p>}
    {jobs?.length === 0 && <p>이 접수에 저장된 중앙 정리 작업이 없습니다. PC 정리나 미리보기는 서버 사본 정리의 실행 근거가 아닙니다.</p>}
    {!!jobs?.length && <><div className="employee-backup-status-controls"><label>중앙 작업 선택<select value={selected} onChange={e => switchJob(e.target.value)}>
      {jobs.map(job => <option value={job.id} key={job.id}>{kinds[job.source]} · {job.fromMonth ?? "기간 미확인"}{job.toMonth && ` ~ ${job.toMonth}`} · {stamp(job.executedAt)}</option>)}</select></label>
      <button disabled={!chosen || busy} onClick={() => check()}>현재 상태 확인</button></div>
      <article className="employee-backup-central"><h4>중앙 자료 정리</h4><p>{current ? current.central.confirmed ? "중앙 처리 결과 확인" : "중앙 처리 여부 미확인" : chosen?.executedAt ? "매장에 보관된 중앙 처리 결과 · 현재 조회 전" : "처리 여부 미확인"}</p>
        <p>자료 종류: {kinds[chosen?.source]} · 기간: {chosen?.fromMonth ?? "미확인"} ~ {chosen?.toMonth ?? "미확인"}</p>
        <p>실행 시각: {stamp(current?.central.at ?? chosen?.executedAt)} · 중앙 처리 단위: {current?.central.removed ?? chosen?.removed ?? "미확인"}</p>
        <p>서버 사본 확인은 아래에서 별도로 표시하며 접수 결과를 자동 종결하지 않습니다.</p></article>
      <div aria-live="polite"><p>{busy ? current?.state === "processing" ? "서버 사본 자동 처리 중 · 확인이 끝나기 전에는 완료로 표시하지 않습니다." : "현재 파일과 최신 처리 근거를 확인 중입니다." : current?.state === "unverified" ? "현재 상태를 확인하지 못했습니다. 중앙 정리와 서버 사본 완료를 구분합니다." : current?.state === "not_confirmed" ? "이 중앙 작업의 실제 처리 결과가 아직 확인되지 않았습니다." : current?.state === "checked" ? "이번 조회 결과 · 아래 마지막 검증 시각 기준" : "현재 상태를 조회해주세요."}</p></div>
      {observed && <><p className="employee-backup-observation">{showingPrevious ? "이전 확인 결과" : "이번 확인 결과"} · 마지막 검증 {stamp(observed.checkedAt)}</p>
        <p>현재 선택한 중앙 작업 기준 · {observed.coverage.listingVerified ? `확인한 사본 ${observed.copies.length}개` : "목록 미확인 · 전체 수량 미확인"}. 여러 중앙 작업의 사본 수는 합산하지 않습니다.</p>
        <dl className="employee-backup-counts">{Object.entries(counts).map(([state, count]) => <div key={state}><dt>{labels[state]}</dt><dd>{count}개</dd></div>)}</dl>
        {observed.copies.length === 0 && observed.coverage.listingVerified && <p>관리 목록을 실제 확인했으며 이 조회에서 확인한 사본은 0개입니다.</p>}
        {observed.copies.map(copy => <article className={`employee-backup-copy state-${copy.state}`} key={copy.id}><header><h4>관리 사본 {copy.id.slice(0, 8).toUpperCase()}</h4><strong>{labels[copy.state]}</strong></header>
          <p>생성 시각: {stamp(copy.createdAt)}</p><p>{reason(copy)}</p>
          {!copy.historyVerified && <p>최초 등록 이전의 정리 근거가 미확인입니다. 이번 범위 확인과 과거 전체 확인을 구분합니다.</p>}
          <details><summary>이 사본의 확인 범위</summary><p>{kinds[chosen?.source]} · {chosen?.fromMonth ?? "기간 미확인"} ~ {chosen?.toMonth ?? "기간 미확인"}</p><p>이번 대상 원문·재등장 방지 기록: {copy.targetVerifiedAbsent ? "확인" : "미확인"} · 정확 범위 반영: {copy.scopeCovered ? "확인" : "미확인"}</p></details></article>)}
        {!!(observed.coverage.unknownEntries || observed.coverage.intermediateFiles || observed.coverage.unfinishedRequests) && <p>미확인 관리 항목 {observed.coverage.unknownEntries}개 · 중간 파일 {observed.coverage.intermediateFiles}개 · 미완료 작업 {observed.coverage.unfinishedRequests}개가 남아 있습니다.</p>}
        <p>{observed.complete ? "확인한 관리 범위의 반영을 완료했습니다." : "확인하지 못한 항목이나 미완료 범위가 있어 전체 완료로 표시하지 않습니다."}</p></>}
    </>}
    <p className="employee-backup-status-note">이 현황은 서버가 관리하는 사본과 표시한 검증 시각의 범위입니다. 외부 복제본 회수나 디스크 물리 소거를 뜻하지 않습니다. 이 화면에서 새 정리·재시도 실행·본사 승인을 하지 않습니다.</p>
  </section>;
}
