import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { validProgramCopyPolicy } from "../domain/programCopyPolicy.js";
import "./aiCreditWorkspace.css";
import { useAdviceNotebook } from '../ai-advice/useAdviceNotebook.js';
import { AdviceNotebook } from '../ai-advice/AdviceNotebook.jsx';
import { createAdviceSummaryClient } from '../ai-advice/adviceSummaryClient.js';
import { ADVICE_REFERENCE_INSTRUCTIONS } from '../ai-advice/adviceMemoryContract.js';

const number = value => value.toLocaleString("ko-KR");
const names = { basic: "기본 매출 설명", comparison: "기간 비교 설명" };
const featureNames = { ...names, program_copy: "프로그램 문구" };
const states = { reserved: "사용량 예약", processing: "설명 처리 중", unknown: "결과 확인 필요",
  succeeded: "완료", failed: "실패 · 크레딧 반환", cancelled: "취소 · 크레딧 반환" };
const events = { granted: "지급", reserved: "사용량 예약", processing: "처리 시작", unknown: "결과 확인 대기",
  consumed: "사용 확정", released: "실패 반환", cancelled: "취소 반환" };
const errorText = code => ({
  ADVICE_REFERENCE_INVALID: '참고 메모와 최근 요약의 길이·내용을 확인해 주세요. 새 요청은 보내지 않았습니다.',
  ADVICE_REFERENCE_PRIVACY_REQUIRED: '참고 메모와 최근 요약에서 고객 이름·연락처 등 개인정보를 지워 주세요. 새 요청은 보내지 않았습니다.',
  AI_CREDIT_INSUFFICIENT: "사용 가능한 크레딧이 부족합니다. 기존 차팅·저장 업무는 계속 사용할 수 있습니다.",
  AI_CREDIT_FORBIDDEN: "현재 상품 또는 직원 권한으로 이 설명을 사용할 수 없습니다.",
  AI_CREDIT_PRICE_CHANGED: "사용 기준이 바뀌었습니다. 상태를 다시 확인한 뒤 진행해 주세요.",
  AI_CREDIT_IDEMPOTENCY_CONFLICT: "같은 요청에 다른 조건이 전달됐습니다. 원 요청의 결과부터 확인해 주세요.",
  AI_CREDIT_STORAGE_INVALID: "사용 기록을 확인하지 못했습니다. 잔액을 초기화하지 않고 보존했습니다.",
  AI_CREDIT_ONLINE_REQUIRED: "AI는 인터넷 연결 중에만 사용할 수 있습니다. 연결을 확인한 뒤 다시 눌러 주세요.",
  AI_CREDIT_TRIAL_NOT_ENABLED: "이 매장은 AI 시험 대상으로 등록되지 않았습니다. 기존 차팅 업무는 계속 사용할 수 있습니다.",
  AI_CREDIT_SCOPE_CHANGED: "시험 구성이 바뀌어 이전 요청을 다시 보내지 않았습니다. 기존 요청 번호를 보존했으니 담당자가 이전 이용내역을 확인해 주세요.",
})[code] ?? "응답을 확인하지 못했습니다. 새 요청을 보내기 전에 상태를 다시 확인해 주세요.";

function validView(value) {
  return value?.schema === "BC-AI-CREDIT-VIEW-1" && (value.syntheticOnly === true
      || value.syntheticOnly === false && validProgramCopyPolicy(value.programCopyPolicy))
    && typeof value.storeId === "string" && typeof value.actorId === "string"
    && ["included", "purchased", "promotion", "available", "reserved", "consumed", "expired"]
      .every(key => Number.isSafeInteger(value.balance?.[key]) && value.balance[key] >= 0)
    && ["basic", "comparison"].every(key => typeof value.features?.[key]?.allowed === "boolean"
      && Number.isSafeInteger(value.features[key].credits) && value.features[key].credits > 0)
    && Array.isArray(value.requests) && Array.isArray(value.events);
}

// Transport is supplied by the host; the PC directory adapter uses central auth.
export default function AiCreditWorkspace({ client, actor, directoryApi, connection, contextKey = "synthetic-manager", refreshKey = 0, scenario = "success" }) {
  const [view, setView] = useState(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [feature, setFeature] = useState("basic"), [result, setResult] = useState(null), [tab, setTab] = useState("requests");
  const generation = useRef(0), running = useRef(false), uncertain = useRef(null), pendingInput = useRef(null);
  const [uncertainId, setUncertainId] = useState(null);
  const [localWarning, setLocalWarning] = useState(''), [resultId, setResultId] = useState(null);
  const notebook = useAdviceNotebook({ actor, edition: 'store', task: feature === 'comparison' ? 'sales_comparison' : 'sales_basic', subjectKey: 'sales' });
  const summaries = useMemo(() => directoryApi && connection ? createAdviceSummaryClient({ api: directoryApi, connection, storeId: connection.account.storeId }) : null, [directoryApi, connection]);
  const forgetPending = useCallback(requestId => {
    client.forgetPendingRequest?.(requestId);
    uncertain.current = null; pendingInput.current = null; setUncertainId(null);
  }, [client]);
  const accept = useCallback(value => {
    if (!validView(value)) throw Object.assign(new Error("AI_CREDIT_RESPONSE_INVALID"), { code: "AI_CREDIT_RESPONSE_INVALID" });
    const job = value.requests.find(item => item.id === uncertain.current);
    if (job && ["succeeded", "failed", "cancelled"].includes(job.state)) forgetPending(job.id);
    setView(value); return value;
  }, [forgetPending]);
  useEffect(() => {
    const current = ++generation.current;
    running.current = true; setBusy(true); setView(null); setResult(null); setResultId(null); setLocalWarning(''); setError("");
    uncertain.current = null; pendingInput.current = null; setUncertainId(null);
    Promise.resolve().then(() => {
      const pending = client.getPendingRequest?.();
      if (pending) { pendingInput.current = pending; uncertain.current = pending.requestId; setUncertainId(pending.requestId); }
      return client.status();
    }).then(value => {
      if (current === generation.current) accept(value);
    }).catch(err => { if (current === generation.current) setError(errorText(err.code)); })
      .finally(() => { if (current === generation.current) { running.current = false; setBusy(false); } });
    return () => { generation.current += 1; };
  }, [client, contextKey, refreshKey, accept]);
  useEffect(() => {
    if (!view || !notebook.ready || !notebook.enabled) return;
    let cancelled = false;
    const jobs = notebook.records.filter(row => ['pending', 'unknown'].includes(row.status))
      .map(row => view.requests.find(job => job.id === row.requestId && job.feature !== 'program_copy'
        && job.actorId === view.actorId && ['succeeded', 'failed', 'cancelled'].includes(job.state))).filter(Boolean);
    (async () => {
      for (const job of jobs) {
        if (cancelled) return;
        try { await notebook.finish(job.id, { status: job.state === 'succeeded' ? 'completed' : 'failed', output: job.result ?? null }); }
        catch { if (!cancelled) { setResultId(job.id); setLocalWarning('서버 결과의 로컬 저장을 완료하지 못했습니다. 결과 확인으로 API 호출 없이 저장을 다시 시도할 수 있습니다.'); } }
      }
    })();
    return () => { cancelled = true; };
  }, [view, notebook.ready, notebook.scope, notebook.records]);
  const perform = async (work, { requestId = null } = {}) => {
    if (running.current) return;
    const current = generation.current; running.current = true; setBusy(true); setError(""); setResult(null); setResultId(null); setLocalWarning('');
    if (requestId) { uncertain.current = requestId; setUncertainId(requestId); }
    try {
      const value = await work();
      if (current !== generation.current) return;
      const job = value.requests.find(item => item.id === (requestId ?? uncertain.current));
      accept(value);
      if (job && ["succeeded", "failed", "cancelled"].includes(job.state)) {
        forgetPending(job.id);
        if (job.state === "succeeded") { setResult(job.result); setResultId(job.id); }
        if (job.feature !== 'program_copy') {
          try { if (await notebook.get(job.id)) await notebook.finish(job.id, { status: job.state === 'succeeded' ? 'completed' : 'failed', output: job.result ?? null }); }
          catch { if (current === generation.current) setLocalWarning('서버 처리 결과는 확인했지만 로컬 기록 저장이 끝나지 않았습니다. ‘원 요청 결과 확인’으로 다시 조회하면 API 재호출 없이 저장을 재시도합니다.'); }
        }
      }
    } catch (err) {
      if (current === generation.current) {
        if (requestId && err.requestAccepted === false) forgetPending(requestId);
        setError(err.code?.startsWith('LOCAL_ADVICE_') ? '로컬 AI 기록을 저장하지 못해 새 API 요청을 보내지 않았습니다. 보관함 상태를 확인해 주세요.' : errorText(err.code));
      }
    }
    finally { if (current === generation.current) { running.current = false; setBusy(false); } }
  };
  const unresolved = view?.requests.filter(job => job.actorId === view.actorId && ["reserved", "processing", "unknown"].includes(job.state)) ?? [];
  const catalogMode = view?.syntheticOnly === false;
  const chosen = view?.features[feature];
  const blocked = busy || view?.canExecute === false || !chosen?.allowed || unresolved.length > 0 || uncertainId !== null
    || (view?.balance.available ?? 0) < (chosen?.credits ?? 1) || !notebook.ready || !!notebook.referenceError || notebook.unconfirmedNotes;
  const run = () => {
    if (blocked || running.current) return;
    const requestId = crypto.randomUUID();
    const reference = view.adviceMemorySupported && notebook.reference && (notebook.reference.notes || notebook.reference.recentSummary) ? notebook.reference : undefined;
    const input = { requestId, feature, scenario, priceVersion: view.tariffVersion, ...(reference ? { adviceReference: reference } : {}) };
    pendingInput.current = input;
    void perform(async () => {
      try { await notebook.begin({ requestId, promptVersion: view.advicePromptVersion ?? 'server-instructions-unavailable',
        instructions: view.adviceInstructions ? `${view.adviceInstructions}${reference ? `\n${ADVICE_REFERENCE_INSTRUCTIONS}` : ''}` : view.executionMode === 'openai'
          ? '이전 서버 연결에서 사용한 업무 지침 원문은 확인되지 않았습니다. 이 PC가 보낸 자료와 받은 결과를 보관합니다.'
          : '가상 매출 집계에 대한 고정 응답 시험입니다. 외부 AI를 호출하지 않습니다.',
        input: { feature, snapshot: view.snapshot }, reference: reference ?? { notes: '', recentSummary: '' } }); }
      catch (error) { error.requestAccepted = false; throw error; }
      return client.execute(input);
    }, { requestId });
  };
  const refresh = () => void perform(() => client.status());
  const recover = id => void perform(() => client.reconcile(id), { requestId: id });
  const retryOriginal = () => {
    const input = pendingInput.current;
    if (input?.feature === 'program_copy') recover(input.requestId);
    else if (input) void perform(async () => {
      // Rebuild only from the immutable local record, never the currently edited memo.
      const record = await notebook.get(input.requestId);
      // Releases before local advice memory never sent a reference. A new
      // reference-bearing pending request may only recover from server/local data.
      if (!record) return input.adviceReferencePresent === true ? client.reconcile(input.requestId) : client.execute(input);
      if (record.input?.feature !== input.feature) throw Object.assign(new Error('AI_CREDIT_IDEMPOTENCY_CONFLICT'), { code: 'AI_CREDIT_IDEMPOTENCY_CONFLICT' });
      const reference = record.reference;
      return client.execute({ ...input, ...(reference?.notes || reference?.recentSummary ? { adviceReference: reference } : {}) });
    }, { requestId: input.requestId });
  };
  return <section className="ai-credit-workspace" aria-label="AI 이용 내역">
    <header className="ai-credit-toolbar">
      <h1>AI 이용 내역</h1>
      <button type="button" onClick={refresh} disabled={busy}>상태 다시 확인</button>
      <span className="ai-credit-badge">{catalogMode ? "등록 프로그램 · 실제 결제 없음" : view?.syntheticOnly === true ? "가상 자료 · 실제 결제 없음" : "실제 결제 없음"}</span>
    </header>
    <p className="ai-credit-intro">{catalogMode
      ? "등록 프로그램의 문구 제안 이용내역과 크레딧을 확인합니다. 정상 결과에만 크레딧을 사용하고, 확인된 실패는 반환합니다."
      : view?.executionMode === "openai"
      ? "가상 매출자료로 OpenAI에 설명을 요청합니다. 정상 결과에만 크레딧을 사용하고, 확인된 실패는 반환합니다."
      : "포함량과 추가 구매분을 구분해 사용합니다. 이 화면은 가상 설명으로 지급·차감·복구를 확인합니다."}</p>
    {busy && <div className="ai-credit-progress" role="status"><progress aria-label="요청 처리 중" /> 요청을 처리하고 있습니다. 잠시 기다려 주세요.</div>}
    {error && <p className="ai-credit-error" role="alert">{error}</p>}
    {view?.trialNotice && <p role="status">{view.trialNotice}</p>}
    {!view && !busy && <p>잔액을 확인하지 못했습니다. 확인하지 못한 값을 0으로 표시하지 않습니다.</p>}
    {view && <>
      <dl className="ai-credit-balances">
        {[["available", "사용 가능"], ["included", "이번 기간 포함분"], ["purchased", "추가 구매분"],
          ["reserved", "결과 확인 중"], ["consumed", "사용 완료"]].map(([key, label]) =>
          <div key={key}><dt>{label}</dt><dd data-testid={`balance-${key}`}>{number(view.balance[key])}<small> 크레딧</small></dd></div>)}
      </dl>
      {view.balance.expired > 0 && <p>이용기간이 끝난 미사용분 {number(view.balance.expired)}크레딧은 이력에 보존되어 있습니다. 구매분의 환불 권리는 별도로 확인합니다.</p>}
      <div className="ai-credit-body">
        <section className="ai-credit-request" aria-label={catalogMode ? "프로그램 문구" : "매출 설명"}>
          <h2>{catalogMode ? "프로그램 문구 이용 안내" : "선택 기간의 매출 설명"}</h2>
          {catalogMode ? <p>새 문구 제안은 ‘프로그램 → 포스터·메뉴판 만들기’에서 등록된 프로그램·결합상품을 선택해 요청해주세요. 이 화면에서는 사용 내역과 처리 결과를 확인합니다.</p> : <>
          {view.snapshot ? <>
            <p>{view.snapshot.startDate} ~ {view.snapshot.endDate} · 가상 매장</p>
            <p className="ai-credit-sales">내부 판매액 <strong>{number(view.snapshot.amount)}원</strong> · 판매 <strong>{number(view.snapshot.count)}건</strong></p>
          </> : <p>현재 상품에서 매출 AI 자료를 열지 않습니다. 구매분과 사용 이력은 보존됩니다.</p>}
          <div className="ai-credit-actions">
            <label>설명 범위 <select aria-label="설명 범위" value={feature} onChange={e => { setFeature(e.target.value); setResult(null); setResultId(null); setLocalWarning(''); }} disabled={busy}>
              {Object.entries(names).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select></label>
            <button type="button" className="ai-credit-primary" disabled={blocked} onClick={run}>{view.executionMode === "openai" ? "AI 설명 요청" : "가상 설명 요청"} · {chosen.credits}크레딧</button>
          </div>
          {!chosen.allowed && <p role="status">현재 상품에서는 이 설명을 사용할 수 없습니다. 추가 크레딧 구매로 상품 권한이 바뀌지는 않습니다.</p>}
          <AdviceNotebook notebook={notebook} summaryClient={summaries} busy={busy || !!uncertainId} memorySupported={view.adviceMemorySupported === true}
            onOpenRecord={row => { if (!row.output || typeof row.output.summary !== 'string' || row.input?.feature !== feature) { setLocalWarning('현재 업무의 매출 설명 형식과 맞지 않아 열지 않았습니다.'); return; } setResult(row.output); setResultId(row.requestId); }} />
          {chosen.allowed && view.balance.available < chosen.credits && <p role="status">사용 가능한 크레딧이 부족합니다. 기존 업무에는 영향이 없습니다.</p>}
          </>}
          {unresolved.length > 0 && <p>결과를 확인 중인 요청이 있습니다. 아래에서 원 요청을 확인하면 중복 사용을 피할 수 있습니다.</p>}
          {!busy && uncertainId && !view.requests.some(job => job.id === uncertainId) && <p>
            전송 결과가 아직 확인되지 않았습니다. 같은 요청 번호로 확인해 중복 차감을 막습니다.{" "}
            <button type="button" onClick={pendingInput.current ? retryOriginal : () => recover(uncertainId)} disabled={busy}>
              {pendingInput.current ? "같은 요청으로 다시 확인" : "원 요청 결과 확인"}
            </button>
          </p>}
          {result?.programCopy && <p role="status">프로그램 문구 요청은 완료됐습니다. ‘프로그램 → 포스터·메뉴판 만들기’에서 같은 입력을 선택하고 문구 이용내역의 결과를 열어주세요.</p>}
          {localWarning && <p role="alert">{localWarning} {resultId && <button disabled={busy} onClick={() => { setLocalWarning(''); recover(resultId); }}>원 요청 결과 확인</button>}</p>}
          {result && !result.programCopy && <article className="ai-credit-result" aria-live="polite"><h3>{result.source === "openai" ? "AI 설명 결과" : "가상 설명 결과"}</h3>
            {result.summary.split("\n").map((line, index) => <p key={index}>{line}</p>)}
            <small>{result.source === "openai" ? "가상 집계로 받은 실제 AI 설명입니다. 근거와 함께 확인해 주세요."
              : "고정된 가상 응답입니다. OpenAI를 호출하지 않았습니다."}</small>
            {notebook.enabled && resultId && <button disabled={busy} onClick={async () => {
              try { await notebook.select(resultId, { summary: result.summary.slice(0, 1200) }); setLocalWarning('다음 매출 조언의 참고 요약으로 선택했습니다. 매장 사실 메모는 바꾸지 않았습니다.'); }
              catch (failure) { setLocalWarning(failure.message); }
            }}>이 설명을 다음 조언에 참고</button>}
          </article>}
        </section>
        <section className="ai-credit-history" aria-label="크레딧 기록">
          <div className="ai-credit-tabs" role="group" aria-label="내역 선택">
            <button type="button" aria-pressed={tab === "requests"} onClick={() => setTab("requests")}>{catalogMode ? "AI 요청" : "설명 요청"}</button>
            <button type="button" aria-pressed={tab === "events"} onClick={() => setTab("events")}>지급·사용 이력</button>
          </div>
          <div className="ai-credit-table-scroll" tabIndex={0} aria-label="내역 표">
            {tab === "requests" ? <table><caption>{catalogMode ? "AI 요청 내역" : "설명 요청 내역"}</caption><thead><tr><th>시각</th><th>{catalogMode ? "요청 내용" : "설명"}</th><th>크레딧</th><th>상태</th><th>확인</th></tr></thead>
              <tbody>{[...view.requests].reverse().map(job => <tr key={job.id}>
                <td>{new Date(job.createdAt).toLocaleTimeString("ko-KR", { hour12: false })}</td><td>{featureNames[job.feature]}</td><td>{job.credits}</td><td>{catalogMode && job.state === "processing" ? "문구 처리 중" : states[job.state]}</td>
                <td>{job.actorId !== view.actorId ? "—" : job.state === "reserved"
                  ? <button type="button" onClick={() => void perform(() => client.cancel(job.id), { requestId: job.id })} disabled={busy}>시작 전 요청 취소</button>
                  : ["processing", "unknown"].includes(job.state)
                  ? <button type="button" onClick={() => recover(job.id)} disabled={busy}>원 요청 결과 확인</button>
                  : job.result ? <button type="button" onClick={() => { setResult(job.result); setResultId(job.actorId === view.actorId && job.feature === feature ? job.id : null); }} disabled={busy}>결과 다시 보기</button> : "—"}</td>
              </tr>)}</tbody></table>
              : <table><caption>지급·사용 이력</caption><thead><tr><th>순서</th><th>시각</th><th>처리</th><th>크레딧</th></tr></thead>
                <tbody>{[...view.events].reverse().map(item => <tr key={item.sequence}><td>{item.sequence}</td>
                  <td>{new Date(item.at).toLocaleTimeString("ko-KR", { hour12: false })}</td><td>{events[item.type]}</td><td>{item.credits || "—"}</td></tr>)}</tbody></table>}
            {!(tab === "requests" ? view.requests : view.events).length && <p className="ai-credit-empty">아직 내역이 없습니다.</p>}
          </div>
        </section>
      </div>
      <details className="ai-credit-notes"><summary>포함량과 구매분의 처리 기준</summary>
        <p>{catalogMode ? "내부 사용 크레딧은 서버에서 안내한 기간과 한도 안에서 사용합니다. 포함분을 먼저 사용하며, 추가 구매분은 따로 보존합니다."
          : "포함분을 먼저 사용합니다. 가상 포함분은 시험 기간이 끝나면 새 요청에 사용되지 않으며, 추가 구매분은 따로 보존합니다."}</p>
        <p>실패가 확인되면 예약한 크레딧이 반환됩니다. 결과 미확인은 반환 완료로 표시하지 않고 원 요청을 확인합니다.</p>
        <p>구매분은 발급일부터 5년이며 구독 해지 후에도 보존합니다. 미사용 구매분은 실제 결제액에 비례해 환불하며 별도 처리 수수료는 없습니다. 현재 실제 결제나 환불을 실행하지 않습니다.</p>
      </details>
    </>}
  </section>;
}
