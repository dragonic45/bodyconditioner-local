import { useEffect, useMemo, useRef, useState } from "react";
import AiCreditWorkspace from "./AiCreditWorkspace.jsx";
import { createDirectoryAiCreditClient } from "./directoryAiCreditClient.js";
import { DIRECTORY_SCHEMA } from "../domain/headquartersDirectory.js";
import { businessConnectionErrorText } from "../domain/businessConnectionError.js";
import "./aiCreditWorkspace.css";
import { ApprovedAdviceSummaries } from '../ai-advice/ApprovedAdviceSummaries.jsx';
import { LocalAdviceArchive } from '../ai-advice/LocalAdviceArchive.jsx';

const plans = { free: "무료 기본형", light: "라이트", middle1: "미들1", middle2: "미들2", middle3: "미들3", hard: "하드" };
const states = { succeeded: "완료", failed: "실패·반환", cancelled: "취소·반환",
  reserved: "사용량 예약", processing: "처리 중", unknown: "결과 확인 필요" };
const fmt = n => n.toLocaleString("ko-KR");
const stamp = date => date ? new Date(date).toLocaleString("ko-KR", { hour12: false }) : "—";
const connectionError = error => businessConnectionErrorText(error)
  ?? (["AI_CREDIT_FORBIDDEN", "HQ_DIRECTORY_FORBIDDEN"].includes(error?.code)
    ? "현재 계정으로 이 이용 내역을 조회할 수 없습니다. 본사 연결과 계정 권한을 확인해 주세요."
    : "중앙 이용 내역의 응답을 확인하지 못했습니다. 기존 잔액과 기록은 유지됩니다. 잠시 뒤 ‘중앙 내역 새로고침’을 눌러 주세요.");

export function AiCreditDirectoryPanel({ api, actor, headquarters, onOpenPlans, onOpenConnection }) {
  const apiRef = useRef(api); apiRef.current = api;
  const [ready, setReady] = useState(null), [stores, setStores] = useState([]), [selected, setSelected] = useState("");
  const [accountId, setAccountId] = useState(""), [report, setReport] = useState(null), [accounts, setAccounts] = useState([]);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [refresh, setRefresh] = useState(0);
  const [reportRefresh, setReportRefresh] = useState(0);
  const refreshing = useRef(false);
  const generation = useRef(0);
  const contextKey = JSON.stringify([actor.id, actor.storeId, actor.authGrantId]);
  useEffect(() => {
    const ticket = ++generation.current;
    setReady(null); setReport(null); setStores([]); setSelected(""); setAccountId(""); setAccounts([]); setError(""); setBusy(true);
    (async () => {
      const loaded = !headquarters && apiRef.current.openAiCredits
        ? await apiRef.current.openAiCredits() : await apiRef.current.load();
      const conn = loaded.connection;
      if (ticket !== generation.current) return;
      if (!conn?.authenticated) { setReady({ connection: null }); return; }
      if (headquarters ? conn.account?.role !== "hq" || conn.access?.kind === "master_store"
        : conn.account?.role !== "director" || !conn.account.storeId)
        throw Object.assign(new Error("AI_CREDIT_FORBIDDEN"), { code: "AI_CREDIT_FORBIDDEN" });
      const list = [];
      if (headquarters) {
        let cursor = null, revision = null;
        let firstPage = conn.firstStorePage ?? null;
        do {
          const page = firstPage ?? await apiRef.current.read({ connection: conn, request: { schema: DIRECTORY_SCHEMA,
            organizationId: conn.organizationId, action: "directory.stores", afterId: cursor, directoryRevision: revision } });
          firstPage = null;
          if (ticket !== generation.current) return;
          list.push(...page.items); cursor = page.nextAfterId; revision = page.directoryRevision;
        } while (cursor);
      } else list.push({ id: conn.account.storeId, displayName: "현재 매장" });
      setStores(list); setSelected(list[0]?.id ?? ""); setReady({ connection: conn, initialStatus: loaded.initialStatus });
    })().catch(err => {
      if (ticket !== generation.current) return;
      if (["HQ_DIRECTORY_NOT_CONFIGURED", "HQ_DIRECTORY_LOGIN_REQUIRED"].includes(err?.code))
        setReady({ connection: null });
      setError(connectionError(err));
    })
      .finally(() => { if (ticket === generation.current) { refreshing.current = false; setBusy(false); } });
    return () => { generation.current++; };
  }, [contextKey, headquarters, refresh]);
  const client = useMemo(() => ready?.connection && selected ? createDirectoryAiCreditClient({
    api: { read: input => apiRef.current.read(input) }, connection: ready.connection, storeId: selected,
    initialStatus: headquarters ? null : ready.initialStatus,
  }) : null, [ready, selected, headquarters]);
  useEffect(() => {
    if (!headquarters || !client) return;
    let current = true; setBusy(true); setReport(null); setError("");
    client.report(accountId || null).then(value => { if (current) { setReport(value); setAccounts(value.accounts); } })
      .catch(err => { if (current) setError(connectionError(err)); })
      .finally(() => { if (current) { refreshing.current = false; setBusy(false); } });
    return () => { current = false; };
  }, [headquarters, client, accountId, reportRefresh]);
  const refreshCurrent = () => {
    if (busy || refreshing.current) return;
    refreshing.current = true; setBusy(true);
    // A report request already checks current authority on the server. Do not
    // repeat connection + store enumeration or discard the operator's filters.
    if (headquarters && client) setReportRefresh(n => n + 1);
    else setRefresh(n => n + 1);
  };
  const localRecords = <LocalAdviceArchive key={JSON.stringify([actor, headquarters])} actor={actor} edition={headquarters ? 'headquarters' : 'store'} />;
  if (!headquarters && client) return <><AiCreditWorkspace client={client} actor={actor} contextKey={contextKey} directoryApi={api} connection={ready.connection} />{localRecords}</>;
  return <><section className="ai-credit-workspace" aria-label={headquarters ? "요금·구독·AI 관리" : "AI 연결 확인"}>
    <header className="ai-credit-toolbar"><h1>{headquarters ? "요금·구독·AI 관리" : "AI 이용 내역"}</h1>
      <button disabled={busy} onClick={refreshCurrent}>중앙 내역 새로고침</button>
      {headquarters && onOpenPlans && <button onClick={onOpenPlans}>월요금·구독 설정 열기</button>}
    </header>
    <p className="ai-credit-intro">온라인에서 확인한 매장별 잔액과 계정별 이용 내역입니다. 실제 결제·자동 충전은 보류 중입니다.</p>
    {busy && <div className="ai-credit-progress" role="status"><progress /> 중앙 기록을 확인하고 있습니다.</div>}
    {error && <p role="alert" className="ai-credit-error">{error}</p>}
    {ready?.connection === null && <p>본사 연결 후 이용 내역을 확인할 수 있습니다. <button onClick={onOpenConnection}>본사 연결 열기</button></p>}
    {headquarters && ready?.connection && !stores.length && <p>현재 계정에 허용된 매장이 없습니다.</p>}
    {headquarters && stores.length > 0 && <div className="ai-credit-actions">
      <label>매장 <select aria-label="매장" value={selected} disabled={busy} onChange={e => { setReport(null); setAccounts([]); setSelected(e.target.value); setAccountId(""); }}>
        {stores.map(store => <option key={store.id} value={store.id}>{store.displayName}</option>)}</select></label>
      <label>사용 계정 <select aria-label="사용 계정" value={accountId} disabled={busy || !report} onChange={e => { setReport(null); setAccountId(e.target.value); }}>
        <option value="">매장 전체</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.displayName}</option>)}</select></label>
    </div>}
    {report && <>
      {report.adviceMemorySupported === true && <ApprovedAdviceSummaries key={selected} api={api} connection={ready.connection} storeId={selected} actor={actor} />}
      <p>기준: {stamp(report.checkedAt)} · <strong>{plans[report.plan.planId] ?? report.plan.planId}</strong>
        {report.plan.source === "synthetic" ? " (가상 시험)" : ""} · 이용 종료: {report.plan.endsAt ? stamp(report.plan.endsAt) : "기한 없음"}</p>
      <dl className="ai-credit-balances">
        {[[report.balance.available, "매장 사용 가능"], [report.balance.included, "매장 포함분"],
          [report.balance.purchased, "매장 구매분"], [report.usage.consumed, accountId ? "선택 계정 사용" : "매장 사용 완료"],
          [report.usage.returned, accountId ? "선택 계정 반환" : "매장 반환"]].map(([amount, label]) =>
          <div key={label}><dt>{label}</dt><dd data-testid={`hq-${label}`}>{fmt(amount)}<small> 크레딧</small></dd></div>)}
      </dl>
      <div className="ai-credit-hq-prices">
        <section><h2>등록된 월 구독료</h2>
          {report.subscriptionPrice ? <table><thead><tr><th>상품</th><th>부가세 포함 월요금</th></tr></thead><tbody>
            {report.subscriptionPrice.prices.map(item => <tr key={item.planId}><td>{plans[item.planId]}</td><td>{item.amount === null ? "미정" : `${fmt(item.amount)}원`}</td></tr>)}</tbody></table>
            : <p>서버에 확정된 월요금이 없습니다. 현재 라이트 무료 제공을 유지합니다.</p>}
        </section>
        <section><h2>크레딧 가격 · 내부 검토안</h2>
          <p>추가 {fmt(report.prices.purchased.credits)}크레딧 / {fmt(report.prices.purchased.amountKrw)}원 (부가세 포함)</p>
          <p>미들2 포함량 {report.prices.included.middle2} · 미들3 포함량 {report.prices.included.middle3}크레딧</p>
          <p>기본 설명 1 · 기간 비교 3 · 프로그램 문구 1크레딧. 판매 확정 가격이 아니며 구매·청구하지 않습니다.</p>
        </section>
      </div>
      {report.subscription && <p>구독 상태: {({ none: "유료 구독 없음", paid: "이용 중", grace: "결제 확인 유예",
        ended: "종료", pending_confirmation: "결제 확인 중" })[report.subscription.state] ?? report.subscription.state}
        {report.subscription.endsAt ? ` · 현재 기간 종료 ${stamp(report.subscription.endsAt)}` : ""}</p>}
      <div className="ai-credit-table-scroll" tabIndex={0} aria-label="본사 계정별 이용 표">
        <table><caption>계정별 크레딧 이용 내역 · 결과 확인 중 {fmt(report.usage.pending)}크레딧</caption>
          <thead><tr><th>요청 시각</th><th>사용 계정</th><th>기능</th><th>사용량</th><th>처리 상태</th></tr></thead>
          <tbody>{[...report.requests].reverse().map(job => <tr key={job.id}>
            <td>{stamp(job.createdAt)}</td><td>{report.accounts.find(a => a.id === job.actorId)?.displayName ?? job.actorId}</td>
            <td>{{ basic: "기본 매출 설명", comparison: "기간 비교 설명", program_copy: "프로그램 문구" }[job.feature]}</td><td>{job.credits}</td><td>{states[job.state]}</td>
          </tr>)}</tbody></table>{!report.requests.length && <p>아직 사용 내역이 없습니다.</p>}
      </div>
      <details className="ai-credit-notes"><summary>지급 내역과 승인된 이용 정책</summary>
        <p>구독 포함분은 해당 이용기간에 사용합니다. 구매분은 발급일부터 5년이며 해지 후에도 보존합니다.
          미사용 구매분은 실제 결제액에 비례해 환불하고 별도 처리 수수료를 빼지 않는 기준입니다.</p>
        <p>현재 실제 결제·환불은 실행하지 않습니다. 하위 상품으로 변경되어 AI가 제한돼도 구매 내역과 환불 확인 경로는 남깁니다.</p>
        <table><caption>매장 지급 내역</caption><thead><tr><th>종류</th><th>지급</th><th>미사용</th><th>유효기간</th></tr></thead>
          <tbody>{report.grants.map(g => <tr key={g.id}><td>{({ included: "구독 포함", purchased: "추가 구매", promotion: "프로모션" })[g.kind]}</td>
            <td>{g.quantity}</td><td>{g.available}</td><td>{g.expiresAt ? stamp(g.expiresAt) : "기존 지급 기준"}</td></tr>)}</tbody></table>
      </details>
    </>}
  </section>{localRecords}</>;
}
