import { useEffect, useRef, useState } from 'react';
import { useAdviceNotebook } from '../ai-advice/useAdviceNotebook.js';
import { AdviceNotebook } from '../ai-advice/AdviceNotebook.jsx';
import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { validateSajuAdviceInput, validateSajuAdviceOutput, sajuAdviceSnapshot } from './sajuAdviceContract.js';
import './sajuAiTrial.css';

const CASE_IDS = ['synthetic-natal', 'synthetic-period', 'synthetic-boundary'];
const EMPTY_REFERENCE = { schema:'BC-ADVICE-REFERENCE-1', notes:'', recentSummary:'' };
const subjectKey = 'synthetic-trial';
const usd = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? `$${value.toFixed(6)}` : '미확인';
const micros = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? usd(value / 1e6) : '미확인';
const requestCase = row => row?.input?.caseId;
const sameInput = (left, right) => JSON.stringify(validateSajuAdviceInput(left)) === JSON.stringify(validateSajuAdviceInput(right));
const localRequest = row => ({ requestId:row.requestId, caseId:requestCase(row), snapshotId:row.input?.snapshotId,
  input:row.input?.adviceInput, instructions:row.instructions, promptVersion:row.promptVersion });
const scopeOf = actor => JSON.stringify([actor?.id, actor?.storeId, actor?.role, actor?.authenticated, actor?.authGrantId,
  actor?.authorizationSource, actor?.masterStoreContext, actor?.masterIdentity]);

function TrialContent({ actor, api, summaryClient, dbName }) {
  const notebook = useAdviceNotebook({ actor, edition:'store', task:'saju_analysis', subjectKey, dbName });
  const [status, setStatus] = useState(null), [statusError, setStatusError] = useState(''), [statusBusy, setStatusBusy] = useState(false);
  const [caseId, setCaseId] = useState(CASE_IDS[0]), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [result, setResult] = useState(null), [archiveRetry, setArchiveRetry] = useState(null);
  const mounted = useRef(false), running = useRef(null), statusRunning = useRef(null), current = useRef();
  current.current = { scope:notebook.scope, api };
  const unresolved = notebook.records.filter(row => ['pending', 'unknown'].includes(row.status));
  const existing = notebook.records.find(row => requestCase(row) === caseId);
  const selected = status?.cases?.find(row => row.id === caseId);
  const available = status?.enabled === true && (!Number.isSafeInteger(status.remainingRequests) || status.remainingRequests > 0);
  const blocked = busy || statusBusy || !available || !selected || !notebook.ready || !!notebook.error || !!archiveRetry || unresolved.length > 0 || !!existing;
  const isCurrent = (scope, boundApi) => mounted.current && current.current.scope === scope && current.current.api === boundApi;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const refreshStatus = async () => {
    if (statusRunning.current || !api?.status) return;
    const operation = {}, scope = notebook.scope, boundApi = api; statusRunning.current = operation;
    setStatusBusy(true); setStatusError('');
    try {
      const value = await boundApi.status(); if (!isCurrent(scope, boundApi)) return;
      if (typeof value?.enabled !== 'boolean' || !Array.isArray(value.cases)
        || value.cases.some(item => !CASE_IDS.includes(item.id)) || new Set(value.cases.map(item => item.id)).size !== value.cases.length)
        throw new Error('SAJU_TRIAL_STATUS_INVALID');
      setStatus(value);
    } catch {
      if (isCurrent(scope, boundApi)) { setStatus(null); setStatusError('가상 시험 연결과 비용 기준을 확인하지 못했습니다. 연결을 다시 확인해 주세요. 새 AI 요청은 보내지 않았습니다.'); }
    } finally {
      if (statusRunning.current === operation) { statusRunning.current = null; if (isCurrent(scope, boundApi)) setStatusBusy(false); }
    }
  };
  useEffect(() => { void refreshStatus(); }, [api, notebook.scope]);

  const retain = async (boundNotebook, request, value, valid) => {
    try { await boundNotebook.finish(request.requestId, value); if (valid()) setArchiveRetry(null); }
    catch { if (valid()) setArchiveRetry({ request, value }); }
  };
  const run = async row => {
    if (running.current || archiveRetry || !notebook.ready || notebook.error || !api || (!row && blocked)) return;
    const operation = {}, scope = notebook.scope, boundApi = api, boundNotebook = notebook;
    const valid = () => isCurrent(scope, boundApi); running.current = operation; setBusy(true); setMessage(''); setResult(null);
    let request = row ? localRequest(row) : null, sent = !!row;
    try {
      if (!row) {
        const input = validateSajuAdviceInput(selected.input), snapshotId = await sajuAdviceSnapshot(input);
        if (!valid()) return;
        if (selected.snapshotId !== snapshotId || typeof selected.instructions !== 'string' || !selected.instructions.trim()
          || typeof selected.promptVersion !== 'string' || !selected.promptVersion.trim()) throw new Error('SAJU_TRIAL_PREPARE_INVALID');
        request = { requestId:crypto.randomUUID(), caseId:selected.id, snapshotId, input,
          instructions:selected.instructions, promptVersion:selected.promptVersion };
        await boundNotebook.begin({ requestId:request.requestId, promptVersion:request.promptVersion, instructions:request.instructions,
          input:{ caseId:request.caseId, snapshotId, adviceInput:input }, reference:EMPTY_REFERENCE });
        if (!valid()) return;
      }
      if (!CASE_IDS.includes(request.caseId)) throw new Error('SAJU_TRIAL_CASE_INVALID');
      sent = true;
      const response = row ? await boundApi.get({ requestId:request.requestId }) : await boundApi.generate({ caseId:request.caseId, requestId:request.requestId });
      if (!valid()) return;
      if (response?.requestId !== request.requestId || response?.caseId !== request.caseId
        || response.snapshotId !== request.snapshotId || !['completed', 'failed', 'unknown'].includes(response.state)) throw new Error('SAJU_TRIAL_RESPONSE_INVALID');
      if (response.state === 'unknown') {
        await retain(boundNotebook, request, { status:'unknown', output:null, code:'SAJU_TRIAL_RESULT_UNKNOWN' }, valid);
        if (valid()) setMessage('아직 처리 결과가 확인되지 않았습니다. 새로 생성하지 않고 같은 요청의 결과를 다시 확인해 주세요.');
        return;
      }
      if (response.state === 'failed') {
        await retain(boundNotebook, request, { status:'failed', output:null, code:'SAJU_TRIAL_FAILED' }, valid);
        if (valid()) setMessage('실패가 확인되어 기록했습니다. 자동으로 다시 생성하지 않습니다. 추가 시험은 비용과 실행 범위를 먼저 확인합니다.');
        return;
      }
      if (!sameInput(response.input, request.input) || response.instructions !== request.instructions || response.promptVersion !== request.promptVersion)
        throw new Error('SAJU_TRIAL_RESPONSE_INVALID');
      const advice = await validateSajuAdviceOutput(response.output, request.input); if (!valid()) return;
      const saved = { advice, usage:response.usage ?? null, estimatedMicrousd:response.estimatedMicrousd ?? null, model:status?.model ?? null };
      setResult({ request, ...saved });
      await retain(boundNotebook, request, { status:'completed', output:saved }, valid);
      if (valid()) setMessage('AI 해설을 확인했습니다. 본사에는 기록에서 직접 확인한 요약만 전달할 수 있습니다.');
    } catch (error) {
      if (valid()) {
        if (row && request && error?.code === 'SAJU_TRIAL_REQUEST_NOT_FOUND') {
          await retain(boundNotebook, request, { status:'failed', output:null, code:'SAJU_TRIAL_NOT_ACCEPTED' }, valid);
          if (valid()) setMessage('이 요청은 API 처리에 접수되지 않은 것으로 확인했습니다. 기록은 보존하며 새 요청을 자동으로 보내지 않았습니다.');
        } else if (sent && request) {
          await retain(boundNotebook, request, { status:'unknown', output:null, code:'SAJU_TRIAL_RESULT_UNKNOWN' }, valid);
          if (valid()) setMessage('응답을 끝까지 확인하지 못했습니다. 자동 재생성 없이 같은 요청의 결과부터 확인해 주세요.');
        } else setMessage('요청할 자료·지침을 이 PC에 먼저 보관하지 못했습니다. 새 AI 요청은 보내지 않았습니다. 로컬 기록과 시험 연결을 확인해 주세요.');
      }
    } finally {
      if (running.current === operation) {
        running.current = null;
        if (valid()) { setBusy(false); void refreshStatus(); }
      }
    }
  };
  const openRecord = async row => {
    const scope = notebook.scope, boundApi = api, request = localRequest(row);
    if (!CASE_IDS.includes(request.caseId)) throw new Error('이 가상 시험의 기록이 아닙니다. 원문은 유지됩니다.');
    const advice = await validateSajuAdviceOutput(row.output?.advice, request.input);
    if (!isCurrent(scope, boundApi)) return;
    setCaseId(request.caseId); setResult({ request, ...row.output, advice }); setMessage('이 PC에 보관된 결과를 열었습니다. 새 AI 호출 비용은 없습니다.');
  };

  return <section className="saju-ai-trial" aria-label="가상 사주 AI 시험" aria-busy={busy}>
    <header><div><h2>가상 사주 AI 시험</h2><p>미리 준비한 가상 원국·선택 기간·경계 사례만 사용합니다. 실제 고객정보나 매장 메모는 보내지 않습니다.</p></div>
      <button type="button" disabled={busy || statusBusy} onClick={refreshStatus}>시험 연결 다시 확인</button></header>
    {statusBusy && <p role="status">시험 연결과 예상 비용을 확인하고 있습니다.</p>}
    {statusError && <p className="saju-ai-trial-error" role="alert">{statusError}</p>}
    {status?.aiPlanRequired && <p role="status">AI 사주 해설은 미들2 이상에서 사용할 수 있습니다. 무료·미들1에서는 새 해설을 생성하지 않으며, 기존 보관 기록과 PC 안의 일반 사주 계산은 유지됩니다.</p>}
    {status && <p className="saju-ai-trial-budget">전체 {status.maxRequests ?? 3}건 시험의 최대 예상 비용 <strong>{usd(status.maxEstimatedUsd)}</strong>
      {Number.isSafeInteger(status.remainingRequests) && <> · 남은 신규 요청 {status.remainingRequests}회</>}
      {typeof status.spentReservedMicrousd === 'number' && <> · 사용·예약한 예산 {micros(status.spentReservedMicrousd)}</>}<br />
      이전 결과 확인과 이 PC 기록 열기에는 새 AI 생성 비용이 없습니다. 실제 구독결제는 실행하지 않습니다.</p>}
    <div className="saju-ai-trial-request"><label>가상 시험 사례<select aria-label="가상 사주 시험 사례" value={caseId} disabled={busy || !!archiveRetry} onChange={event => { setCaseId(event.target.value); setResult(null); setMessage(''); }}>
      {(status?.cases ?? CASE_IDS.map(id => ({ id, label:({ 'synthetic-natal':'가상 원국', 'synthetic-period':'가상 선택 기간', 'synthetic-boundary':'가상 경계 사례' })[id] }))).map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
    </select></label><div><p>{selected?.description}</p><p>선택 사례 1회 최대 예상 비용 <strong>{micros(selected?.estimatedMicrousd)}</strong>{status?.model ? ` · ${status.model}` : ''}</p></div>
      <button type="button" className="saju-ai-trial-generate" disabled={blocked} onClick={() => run(null)}>가상 자료로 AI 해설 생성</button></div>
    {selected && <details className="saju-ai-trial-input"><summary>사용할 가상 계산 자료와 지침 확인</summary><p>등록된 고객의 생일·이름·차트는 이 자료에 연결되지 않습니다.</p>
      <h3>업무 지침</h3><pre>{selected.instructions}</pre><h3>가상 계산 근거</h3><ul>{selected.input?.facts?.map(fact => <li key={fact.id}><strong>{fact.title}</strong><ul>{fact.evidence.map((line, index) => <li key={index}>{line}</li>)}</ul></li>)}</ul></details>}
    {status && !available && <p role="status">현재 신규 시험 호출은 열려 있지 않거나 준비한 시험 횟수를 사용했습니다. 기존 요청의 결과와 보관 기록은 확인할 수 있습니다.</p>}
    {existing && !unresolved.length && <p role="status">이 사례의 요청 기록이 이미 있습니다. 아래 기록에서 결과를 열거나 상태를 확인해 주세요. 새 요청을 중복으로 만들지 않습니다.</p>}
    {!notebook.ready && !notebook.error && <p role="status">이 PC의 기록 보관함을 확인하고 있습니다.</p>}
    {notebook.error && <p className="saju-ai-trial-error" role="alert">{notebook.error} <button type="button" disabled={busy} onClick={notebook.reload}>로컬 기록 다시 확인</button></p>}
    {busy && <p role="status">{unresolved.length ? '같은 요청의 결과를 확인하고 있습니다.' : '가상 자료의 AI 해설을 준비하고 있습니다.'} 다시 누르지 않아도 됩니다.</p>}
    {message && <p className="saju-ai-trial-message" role="status">{message}</p>}
    {unresolved.length > 0 && <section className="saju-ai-trial-pending" aria-label="결과 확인이 필요한 요청"><h3>결과 확인이 필요한 요청</h3><p>응답이 끊겨도 새 요청을 만들지 않습니다. 보관한 요청 번호로 결과만 확인합니다.</p>
      {unresolved.map(row => <div key={row.requestId}><span>{status?.cases?.find(item => item.id === requestCase(row))?.label ?? '가상 사주 요청'} · {new Date(row.createdAt).toLocaleString('ko-KR')}</span>
        <button type="button" disabled={busy || !!archiveRetry} onClick={() => run(row)}>이 요청의 결과 확인</button></div>)}</section>}
    {archiveRetry && <p className="saju-ai-trial-error" role="alert">AI 처리 상태는 확인했지만 이 PC의 기록 저장을 끝내지 못했습니다. 새 API 호출 없이 저장만 다시 시도합니다.
      <button type="button" disabled={busy} onClick={async () => {
        if (running.current) return; const operation = {}, scope = notebook.scope, boundApi = api; running.current = operation; setBusy(true);
        try { await notebook.finish(archiveRetry.request.requestId, archiveRetry.value); if (isCurrent(scope, boundApi)) { setArchiveRetry(null); setMessage('이 PC의 기록 저장을 완료했습니다. 새 API 호출은 없습니다.'); } }
        catch { if (isCurrent(scope, boundApi)) setMessage('이 PC의 기록 저장을 아직 완료하지 못했습니다. 저장 공간과 기록 보관함을 확인해 주세요.'); }
        finally { if (running.current === operation) { running.current = null; if (isCurrent(scope, boundApi)) setBusy(false); } }
      }}>기록 저장 다시 시도</button></p>}
    {result && <section className="saju-ai-trial-result" aria-label="가상 사주 AI 해설"><h3>AI 해설</h3><p>AI가 제안한 전통 해석입니다. 근거와 예시를 구분하고 실제 고객의 선호는 직접 확인합니다.</p>
      {result.request.input.scope === 'period' && <p><strong>해설 기준일: {result.request.input.selectedDate} (선택한 날짜)</strong></p>}
      <p>요청 전에 확보한 예산 상한 {micros(result.estimatedMicrousd)}{result.usage ? ` · 확인된 사용량: 입력 ${result.usage.inputTokens ?? '미확인'} / 출력 ${result.usage.outputTokens ?? '미확인'} 토큰` : ' · 사용량 미확인'}<br />실제 청구액은 OpenAI의 사용 내역을 기준으로 확인합니다.</p>
      {result.advice.sections.map((section, index) => <details key={`${result.request.requestId}:${index}`} open={index === 0}><summary>{section.title}</summary><div>
        <details><summary>계산 근거 보기</summary><ul>{[...new Set(section.evidenceIds.flatMap(id => result.request.input.facts.find(fact => fact.id === id)?.evidence ?? []))].map((line, lineIndex) => <li key={lineIndex}>{line}</li>)}</ul></details>
        <h4>해석</h4><p>{section.interpretation}</p><h4>예시 상황</h4><p>{section.possibleSituation}</p><h4>응대 방법</h4><p>{section.action}</p><h4>직접 확인할 질문</h4><p>{section.question}</p><p className="saju-ai-trial-caution"><strong>주의</strong> · {section.caution}</p>
      </div></details>)}</section>}
    <AdviceNotebook notebook={notebook} summaryClient={summaryClient} active busy={busy || !!archiveRetry || unresolved.length > 0}
      showReferenceFields={false} onOpenRecord={openRecord} />
  </section>;
}

export function SajuAiTrialPanel({ actor, api, summaryClient, active = true, dbName }) {
  if (!active) return null;
  if (!actor?.id || !actor?.storeId || actor.authenticated !== true || getStaffWorkRole(actor) !== 'director')
    return <p role="status">매장관리자로 로그인한 뒤 가상 사주 시험을 열어 주세요.</p>;
  return <TrialContent key={scopeOf(actor)} actor={actor} api={api} summaryClient={summaryClient} dbName={dbName} />;
}
