import { useEffect, useRef, useState } from 'react';
import { createProgramCopyInput, programCopySnapshot, validateProgramCopyOutput, PROGRAM_COPY_INSTRUCTIONS, PROGRAM_COPY_INSTRUCTION_VERSION } from './programCopyContract.js';
import { useAdviceNotebook } from '../ai-advice/useAdviceNotebook.js';
import { AdviceNotebook } from '../ai-advice/AdviceNotebook.jsx';
import { isProgramCopyCreditResult } from '../domain/aiCreditView.js';

const messages = {
  ADVICE_OUTPUT_INVALID: '제안의 형식이나 표현을 확인하지 못했습니다. 기존 문구는 유지됩니다.',
  ADVICE_EVIDENCE_MISMATCH: '선택한 프로그램과 제안의 근거가 맞지 않습니다.',
  ADVICE_SNAPSHOT_MISMATCH: '다른 입력에 대한 응답입니다. 현재 문구에는 반영하지 않습니다.',
  ADVICE_INPUT_INVALID: '선택한 프로그램 이름과 설명을 확인해주세요.',
  ADVICE_REFERENCE_INVALID: '참고 메모와 최근 요약의 길이·내용을 확인해주세요. 새 요청은 보내지 않았습니다.',
  ADVICE_REFERENCE_PRIVACY_REQUIRED: '참고 메모와 최근 요약에서 고객 이름·연락처 등 개인정보를 지워주세요. 새 요청은 보내지 않았습니다.',
  ADVICE_PROGRAM_PRIVACY_REQUIRED: '전송할 내용에서 이메일·전화번호·주민등록번호 등 개인정보를 지운 뒤 다시 요청해주세요. API 전송과 크레딧 사용은 하지 않았습니다.',
  ADVICE_BUDGET_EXCEEDED: '이번 입력의 예상 비용이 1회 한도를 넘습니다. 소개·구성을 줄인 뒤 다시 요청해주세요. 기존 결과는 조회할 수 있습니다.',
  ADVICE_TRIAL_CASE_REQUIRED: '이번 가상 시험에 준비된 프로그램을 선택해주세요.',
  HQ_PROGRAM_COPY_SYNTHETIC_REQUIRED: '이번 가상 시험에 준비된 프로그램과 간결한 문체를 선택해주세요.',
  HQ_PROGRAM_COPY_BUDGET_EXCEEDED: '문구 제안의 호출·비용 한도에 도달했습니다. 기존 결과는 다시 볼 수 있습니다.',
  HQ_PROGRAM_COPY_DISABLED: '새 문구 요청이 현재 열려 있지 않습니다. 이전 결과는 조회할 수 있습니다.',
  HQ_PROGRAM_COPY_PENDING: '같은 입력으로 처리 중인 요청이 있습니다. 이용내역을 새로 확인해주세요.',
  HQ_PROGRAM_COPY_ONLINE_REQUIRED: '문구 제안과 이용내역 조회에는 인터넷 연결이 필요합니다.',
  AI_CREDIT_ONLINE_REQUIRED: '문구 제안과 이용내역 조회에는 인터넷 연결이 필요합니다.',
  AI_CREDIT_COPY_RETURNED: '문구 제안을 완료하지 못해 예약한 1크레딧을 반환했습니다. 기존 문구는 유지됩니다.',
  AI_CREDIT_FORBIDDEN: '현재 상품 또는 직원 권한으로 문구 제안을 사용할 수 없습니다.',
  AI_CREDIT_INSUFFICIENT: '사용 가능한 크레딧이 부족합니다. 기존 제작·저장은 계속 사용할 수 있습니다.',
  AI_CREDIT_ALREADY_STARTED: '앞선 요청의 결과를 먼저 확인해주세요. 새 요청을 중복으로 보내지 않았습니다.',
  AI_CREDIT_PRICE_CHANGED: '사용 기준이 바뀌었습니다. 이용내역을 다시 확인해주세요.',
  AI_CREDIT_TRIAL_NOT_ENABLED: '이 매장에는 문구 시험이 열려 있지 않습니다. 기존 제작·저장은 계속 사용할 수 있습니다.',
  AI_CREDIT_REQUEST_INVALID: '현재 이용 범위와 전송할 프로그램 내용을 확인해주세요. 크레딧은 사용하지 않았습니다.',
  PROGRAM_COPY_SOURCE_CHANGED: '연결한 프로그램의 원본이 바뀌었거나 사용할 수 없습니다. 최신 정보를 적용한 뒤 다시 확인해주세요.',
};

// No credentials, provider calls, or credit policy in the editor. The host
// supplies a bounded client after establishing its own account/budget scope.
export function ProgramCopyPanel({ api, open, active, item, actor, edition = 'store', summaryClient, currentTitle = '', contextKey, sourceError = '', onCheckSource, onClose, onApply }) {
  const [tone, setTone] = useState('plain'), [result, setResult] = useState(null), [selected, setSelected] = useState(null);
  const [headline, setHeadline] = useState(false), [body, setBody] = useState(true);
  const [busy, setBusy] = useState(false), [pending, setPending] = useState(null), [error, setError] = useState('');
  const [history, setHistory] = useState(null), [historyBusy, setHistoryBusy] = useState(false), [historyError, setHistoryError] = useState('');
  const [historyMatch, setHistoryMatch] = useState(null);
  const historyVersion = useRef(0);
  const proposals = useRef(null);
  const current = useRef(), running = useRef(false), controller = useRef(null), mounted = useRef(false), dialog = useRef(null);
  const notebook = useAdviceNotebook({ actor, edition, active, open, task: 'program_copy', subjectKey: String(item?.source?.id ?? item?.id ?? item?.name ?? 'no-program-selected').slice(0, 200) });
  const [archiveRetry, setArchiveRetry] = useState(null);
  const reference = history?.adviceMemorySupported && notebook.reference && (notebook.reference.notes || notebook.reference.recentSummary) ? notebook.reference : undefined;
  let input = null, invalid = '';
  try { if (item) input = createProgramCopyInput(item, tone, reference); } catch (failure) { invalid = messages[failure.code] || '입력 내용을 확인해주세요.'; }
  const identity = JSON.stringify([contextKey, input]);
  current.current = { identity, active, api, input, open };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; controller.current?.abort(); }; }, []);
  const refreshHistory = async () => {
    if (!api?.list || !current.current.active || !current.current.open || current.current.api !== api) return;
    const version = ++historyVersion.current, boundApi = api;
    setHistoryBusy(true); setHistoryError('');
    const valid = () => mounted.current && version === historyVersion.current && current.current.active && current.current.open && current.current.api === boundApi;
    try {
      const value = await boundApi.list();
      if (!valid()) return;
      setHistory(value);
    } catch { if (valid()) setHistoryError('이용내역을 확인하지 못했습니다. 다시 확인한 뒤 요청해주세요.'); }
    finally { if (mounted.current && version === historyVersion.current) setHistoryBusy(false); }
  };
  useEffect(() => {
    controller.current?.abort(); running.current = false;
    setBusy(false); setError(''); setHistory(null); setResult(null); setPending(null);
  }, [api]);
  useEffect(() => {
    if (open && active) refreshHistory();
    return () => { historyVersion.current++; };
  }, [open, active, api]);
  // Input/tone changes only rematch the already authenticated history. They do
  // not enqueue another network read behind an in-progress PC request.
  useEffect(() => {
    if (!history || !open || !active) return;
    let cancelled = false;
    (async () => {
      const snapshotId = input ? await programCopySnapshot(input) : null;
      if (cancelled || current.current.api !== api || current.current.identity !== identity) return;
      const unresolved = history.requests.find(row => row.actorId === api.accountId && (api.billingKind === 'store' || row.snapshotId === snapshotId) && ['pending', 'unknown'].includes(row.status));
      if (unresolved) setPending(previous => previous ?? { identity: unresolved.snapshotId === snapshotId ? identity : null,
        requestId: unresolved.requestId, snapshotId: unresolved.snapshotId, input: unresolved.snapshotId === snapshotId ? input : null });
      setHistoryMatch({ history, identity, api });
    })();
    return () => { cancelled = true; };
  }, [history, identity, api, open, active]);
  useEffect(() => {
    // Keep the editor untouched. Old results cannot be applied after lock,
    // grant/account switch, selected item change, or an intervening edit.
    if (!active) controller.current?.abort();
  }, [active, contextKey]);
  useEffect(() => {
    if (!open || !active) return;
    const previous = document.activeElement, panel = dialog.current;
    panel?.querySelector('button')?.focus();
    const keydown = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
      if (event.key !== 'Tab') return;
      const elements = [...panel.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]')].filter(node => node.getClientRects().length);
      const first = elements[0], last = elements.at(-1);
      if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) { event.preventDefault(); first?.focus(); }
    };
    panel?.addEventListener('keydown', keydown);
    return () => { panel?.removeEventListener('keydown', keydown); if (previous?.isConnected) previous.focus(); };
  }, [open, active]);
  const present = result?.identity === identity && active ? result : null;
  const candidate = present?.value.candidates.find(row => row.id === selected);
  useEffect(() => { if (open && present) proposals.current?.scrollIntoView({ block: 'start', behavior: 'instant' }); }, [open, present]);
  const policy = history?.programCopyPolicy;
  const catalogMode = policy?.inputMode === 'program_catalog';
  const sourceBlocked = sourceError || (catalogMode && api?.billingKind === 'store' && !item?.source ? '직접 입력한 항목입니다. 등록된 프로그램·결합상품을 연결하면 AI 문구를 요청할 수 있습니다.' : '');
  const budgetBlocked = catalogMode && (policy.remainingCalls < 1 || policy.remainingMicrousd < 1);
  const historyMatching = !!history && (historyMatch?.history !== history || historyMatch?.identity !== identity || historyMatch?.api !== api);
  const run = async (recover = false, fromHistory = null) => {
    const recovering = fromHistory ?? pending;
    if (running.current || !active || (!input && !recover) || !api || (recover && !recovering)) return;
    const operation = {};
    running.current = operation; setBusy(true); setError('');
    const captured = identity, boundApi = api;
    let requestInput = recover ? recovering.input : input;
    controller.current = new AbortController();
    const valid = () => mounted.current && current.current.active && current.current.identity === captured && current.current.api === boundApi;
    let request;
    try {
      if (!recover) {
        if (sourceBlocked || budgetBlocked || historyMatching || !notebook.ready || notebook.referenceError || notebook.unconfirmedNotes || archiveRetry) return;
        await onCheckSource?.();
        if (!valid()) return;
      }
      if (recover && !requestInput) requestInput = (await notebook.get(recovering.requestId))?.input ?? null;
      const snapshotId = recover ? recovering.snapshotId : await programCopySnapshot(requestInput);
      if (!valid()) return;
      request = recover ? recovering : { identity: captured, requestId: crypto.randomUUID(), snapshotId, input: requestInput };
      if (!recover) {
        try { await notebook.begin({ requestId: request.requestId,
          promptVersion: history?.adviceMemorySupported ? PROGRAM_COPY_INSTRUCTION_VERSION : 'server-instructions-unavailable',
          instructions: history?.adviceMemorySupported ? PROGRAM_COPY_INSTRUCTIONS : '이전 서버 연결에서 사용한 업무 지침 원문은 확인되지 않았습니다. 이 PC가 보낸 자료와 받은 결과를 보관합니다.',
          input: requestInput, reference: reference ?? { schema: 'BC-ADVICE-REFERENCE-1', notes: '', recentSummary: '' } }); }
        catch (failure) { failure.requestAccepted = false; throw failure; }
        if (!valid()) return;
      }
      setPending(request);
      const response = recover
        ? await boundApi.read({ requestId: request.requestId, signal: controller.current.signal })
        : await boundApi.generate({ requestId: request.requestId, snapshotId, input: requestInput, signal: controller.current.signal });
      if (!valid()) return;
      if (response?.requestId !== request.requestId || response?.snapshotId !== snapshotId) throw Object.assign(new Error(), { code: 'ADVICE_SNAPSHOT_MISMATCH' });
      if (response.status === 'pending' || response.status === 'unknown') { setError('처리 결과를 아직 확인하지 못했습니다. 새 요청 대신 결과 확인을 눌러주세요.'); return; }
      if (response.status === 'failed') {
        setPending(null);
        try { if (await notebook.get(request.requestId)) await notebook.finish(request.requestId, { status: 'failed', output: null, code: response.code || 'ADVICE_OUTPUT_INVALID' }); }
        catch { setArchiveRetry({ requestId: request.requestId, value: { status: 'failed', output: null, code: response.code || 'ADVICE_OUTPUT_INVALID' } }); }
        throw Object.assign(new Error(), { code: response.code || 'ADVICE_OUTPUT_INVALID' });
      }
      if (response.status !== 'completed') throw Object.assign(new Error(), { code: 'ADVICE_OUTPUT_INVALID' });
      setPending(null);
      if (!requestInput) { setResult(null); setError('앞선 요청이 완료됐습니다. 같은 프로그램·문체·설명을 선택하면 이용내역에서 결과를 열 수 있습니다.'); return; }
      const value = (boundApi.validateOutput ?? validateProgramCopyOutput)(response.output, requestInput, snapshotId);
      setResult({ identity: request.identity, requestId: request.requestId, value, source: response.source }); setSelected(value.candidates[0].id);
      try { if (await notebook.get(request.requestId)) await notebook.finish(request.requestId, { status: 'completed', output: value }); }
      catch { if (valid()) setArchiveRetry({ requestId: request.requestId, value: { status: 'completed', output: value } }); }
    } catch (failure) {
      if (valid()) {
        if (failure.requestAccepted === false) setPending(null);
        setError(messages[failure.code] || (failure.requestAccepted === false ? `요청 전 로컬 기록을 보관하지 못했습니다. API는 호출하지 않았습니다. ${failure.message}` : request ? '응답을 끝까지 확인하지 못했습니다. 결과 확인으로 같은 요청을 조회해주세요.' : '요청을 준비하지 못했습니다. 입력을 확인해주세요.'));
      }
    } finally {
      if (running.current === operation) {
        running.current = false;
        if (mounted.current) { setBusy(false); if (valid() && current.current.open) refreshHistory(); }
      }
    }
  };
  if (!open) return null;
  return <div className="program-copy-shade"><section ref={dialog} className="program-copy-panel" role="dialog" aria-modal="true" aria-label="프로그램 문구 제안">
    <header><div><h2>프로그램 문구 제안</h2><span className="program-copy-target">선택 항목: {item?.name || '프로그램을 선택해주세요'}</span></div><button onClick={onClose}>닫기</button></header>
    <p>{api?.notice}</p>
    <p>아래 프로그램 이름·분류·소개·구성과 이번 요청의 참고 메모를 AI에 전송합니다. 가격·시간의 별도 항목과 사진·고객 기록은 첨부하지 않습니다. 직접 쓴 내용도 전달되므로 고객 이름·연락처 등 개인정보는 넣지 마세요.</p>
    <p className="program-copy-source">{item?.source ? item.source.kind === 'bundle' ? '등록된 결합상품에 연결된 항목입니다.' : '등록된 프로그램에 연결된 항목입니다.' : api?.billingKind === 'store' ? '직접 입력한 제작물 항목입니다.' : '본사에서 직접 작성한 공통 프로그램 내용입니다.'}</p>
    {catalogMode && <p className="program-copy-cost" role="status">AI 요청 1회 최대 예상 비용 ${(policy.maxRequestMicrousd / 1e6).toFixed(6)} · 남은 요청 {policy.remainingCalls}회 · 남은 API 예산 ${(policy.remainingMicrousd / 1e6).toFixed(6)}{api?.billingKind === 'store' ? ' · 성공 시 1크레딧' : ''}. 새 요청을 보낼 때 API 비용이 발생하며 이전 결과 조회에는 추가 호출 비용이 없습니다.</p>}
    {(history?.trialNotice || history?.notice) && <p role="status">{[history.trialNotice, history.notice].filter(Boolean).join(' ')}</p>}
    {sourceBlocked && <p role="status">{sourceBlocked}</p>}
    {budgetBlocked && <p role="status">현재 호출·비용 한도를 모두 사용했습니다. 이전 결과는 조회할 수 있습니다.</p>}
    <details open><summary>제안에 사용할 내용</summary><dl>
      <dt>프로그램</dt><dd>{input?.program.name || '항목을 먼저 선택해주세요.'}</dd>
      <dt>분류</dt><dd>{input?.program.category || '미입력'}</dd>
      <dt>소개</dt><dd>{input?.program.description || '미입력'}</dd>
      <dt>구성</dt><dd>{input?.program.composition || '미입력'}</dd>
    </dl></details>
    <AdviceNotebook notebook={notebook} summaryClient={summaryClient} edition={edition} active={active} busy={busy || !!pending} memorySupported={history?.adviceMemorySupported === true}
      onOpenRecord={async row => {
        const captured = identity;
        if (JSON.stringify(row.input?.program) !== JSON.stringify(input?.program) || row.input?.tone !== input?.tone) { setError('이 기록과 같은 프로그램·설명·문체를 선택한 뒤 다시 열어주세요.'); return; }
        const snapshotId = await programCopySnapshot(row.input);
        if (current.current.identity !== captured || !current.current.active) return;
        if (!isProgramCopyCreditResult({ source: 'recorded', snapshotId, programCopy: row.output }, snapshotId)) { setError('로컬 결과의 형식을 확인하지 못했습니다. 원문은 보존했습니다.'); return; }
        setResult({ identity: captured, requestId: row.requestId, value: row.output, source: 'recorded' }); setSelected(row.output.candidates[0].id);
      }} />
    {archiveRetry && <p role="alert">AI 처리 결과는 확인됐지만 이 PC 기록 저장을 완료하지 못했습니다. 새 API 호출 없이 기록 저장만 다시 시도합니다.
      <button disabled={busy || !active} onClick={async () => { try { await notebook.finish(archiveRetry.requestId, archiveRetry.value); setArchiveRetry(null); } catch (failure) { setError(failure.message); } }}>기록 저장 다시 시도</button></p>}
    <div className="program-copy-actions"><label>문체<select aria-label="AI 문체" value={tone} disabled={busy || !!pending} onChange={event => setTone(event.target.value)}><option value="plain">간결한 안내</option><option value="warm">부드러운 안내</option></select></label>
      <button onClick={() => run(false)} disabled={busy || !input || !active || !!pending || !!sourceBlocked || budgetBlocked || !notebook.ready || !!notebook.referenceError || notebook.unconfirmedNotes || !!archiveRetry || api?.list && (historyBusy || historyMatching || !history?.enabled || !!historyError)}>문구 제안 받기</button>
      {pending && <button onClick={() => run(true)} disabled={busy || !active}>처리 결과 다시 확인</button>}
    </div>
    {pending && pending.identity !== identity && <p role="status">입력이 바뀌었습니다. 앞선 요청의 처리 결과부터 확인하며, 그 결과는 현재 문구에 반영하지 않습니다.</p>}
    {busy && <p role="status">선택한 자료로 문구를 준비하고 있습니다…</p>}
    {(error || invalid) && <p role="alert">{error || invalid}</p>}
    {api?.list && <details className="program-copy-history"><summary>{api.billingKind === 'store' ? '문구 이용내역·크레딧' : '본사 문구 이용내역·비용'}</summary>
      <p>{api.billingKind === 'store' ? '후보 수에 관계없이 성공한 제안 1회에 1크레딧을 사용합니다. 실패가 확인되면 반환하며, 결과 미확인은 중복 요청 없이 먼저 확인합니다.' : '매장 크레딧 차감 없음 · 금액은 토큰 사용량으로 계산한 API 비용 추정치입니다. 사용량이 확인되지 않은 요청은 0원으로 처리하지 않습니다.'}</p>
      <button disabled={busy || historyBusy || !active} onClick={refreshHistory}>이용내역 다시 확인</button>
      {historyBusy && <p role="status">이용내역 확인 중…</p>}
      {historyError && <p role="alert">{historyError}</p>}
      {history && <>{api.billingKind === 'store'
        ? <p data-testid="copy-credit-totals">매장 사용 가능 {history.balance.available}크레딧 · 문구 사용 {history.totals.consumed} · 문구 반환 {history.totals.returned} · 결과 미확인 {history.totals.unresolvedCount}건</p>
        : <p>요청 {history.totals.requestCount}건 · 확인된 사용량의 예상 비용 ${(history.totals.knownCostMicrousd / 1e6).toFixed(6)} · 결과 미확인 {history.totals.unresolvedCount}건 · 비용 미확인 {history.totals.unknownCostCount}건</p>}
        {history.truncated && <p>최근 요청과 처리 중 요청 중 최대 50건을 표시합니다.</p>}
        <ul>{history.requests.map(row => <li key={row.requestId}>
          <strong>{row.programName}</strong> · {row.actorId === api.accountId ? '내 요청' : `${api.billingKind === 'store' ? '매장' : '본사'} 계정 ${row.actorId}`} · {{ pending: '처리 중', unknown: '결과 미확인', completed: '완료', failed: api.billingKind === 'store' ? '실패·크레딧 반환' : '실패' }[row.status]}
          <small>{row.createdAt ? new Date(row.createdAt).toLocaleString('ko-KR') : '서버 접수 확인 중'} · {api.billingKind === 'store' ? `${row.credits}크레딧` : row.costMicrousd === null ? '비용 미확인' : `예상 $${(row.costMicrousd / 1e6).toFixed(6)}`} · {row.source === 'recorded' ? '기록 재생·추가 비용 없음' : row.source === 'openai' ? 'API 사용' : '결과 확인 전'}</small>
          {row.actorId === api.accountId && <button disabled={busy || !active || !input} onClick={async () => {
            const captured = identity;
            try {
              const saved = await notebook.get(row.requestId);
              const savedInput = saved?.input;
              const originalInput = savedInput && JSON.stringify(savedInput.program) === JSON.stringify(input.program) && savedInput.tone === input.tone ? savedInput : input;
              const snapshotId = await programCopySnapshot(originalInput);
              if (current.current.identity !== captured || !current.current.active || !current.current.open) return;
              if (snapshotId !== row.snapshotId) { setError('이 요청과 현재 프로그램·문체·설명이 다릅니다. 같은 입력을 선택한 뒤 결과를 열어주세요.'); return; }
              await run(true, { identity: captured, requestId: row.requestId, snapshotId, input: originalInput });
            } catch {
              if (mounted.current && current.current.identity === captured && current.current.active && current.current.open)
                setError('이 PC의 원 요청 기록을 읽지 못했습니다. 로컬 기록을 다시 확인해주세요. 새 API 요청은 보내지 않았습니다.');
            }
          }}>결과 열기</button>}
        </li>)}</ul></>}
    </details>}
    {result && !present && <p role="status">선택 항목이나 입력이 바뀌어 이전 제안은 반영하지 않습니다.</p>}
    {present && <div ref={proposals} className="program-copy-proposals"><h3>후보 선택 → 적용 내용 확인</h3><p>제안은 자동으로 반영되지 않습니다. 실제 제공하는 관리 내용과 맞는지 확인해주세요.</p>
      <div role="radiogroup" aria-label="문구 후보">{present.value.candidates.map(row => <label className="program-copy-candidate" key={row.id}>
        <input type="radio" name="copy-candidate" checked={selected === row.id} onChange={() => setSelected(row.id)} />
        <span><strong>{row.headline}</strong><span>{row.body}</span><small>참고: {row.evidenceIds.map(id => ({ name: '프로그램명', category: '분류', description: '설명', composition: '구성' })[id]).join(' · ')}</small></span>
      </label>)}</div>
      {!!present.value.checks.length && <ul>{present.value.checks.map((check, index) => <li key={index}>{check}</li>)}</ul>}
      {candidate && <section className="program-copy-comparison" aria-label="문구 적용 전후 비교">
        <h3>적용 전후 비교</h3>
        {headline && <div className="program-copy-compare-row"><strong>제작물 큰 제목</strong><div><small>현재</small><p>{currentTitle || '제목 없음'}</p></div><div><small>반영 후</small><p>{candidate.headline}</p></div></div>}
        {body && <div className="program-copy-compare-row"><strong>{item?.name} · 설명</strong><div><small>현재</small><p>{item?.description || '설명 없음'}</p></div><div><small>반영 후</small><p>{candidate.body}</p></div></div>}
        {!headline && !body && <p>아래에서 적용할 위치를 한 가지 이상 선택해주세요.</p>}
      </section>}
      <div className="program-copy-apply">
      <div className="program-copy-actions"><label><input type="checkbox" checked={headline} onChange={event => setHeadline(event.target.checked)} />포스터 제목</label><label><input type="checkbox" checked={body} onChange={event => setBody(event.target.checked)} />선택 항목 설명</label>
        <button disabled={!candidate || (!headline && !body) || busy || !active || !!sourceError} onClick={async () => {
          const captured = identity; setBusy(true); setError('');
          try {
            await onCheckSource?.();
            if (current.current.identity !== captured || !current.current.active || !current.current.open) return;
            if (present.requestId && await notebook.get(present.requestId)) {
              await notebook.select(present.requestId, { headline: candidate.headline, body: candidate.body, summary: `${candidate.headline}\n${candidate.body}` });
              if (current.current.identity !== captured || !current.current.active || !current.current.open) return;
            }
            if (onApply({ contextKey, ...(headline ? { title: candidate.headline } : {}), ...(body ? { description: candidate.body } : {}) }) !== false) {
              setResult(null); onClose();
            }
          } catch (failure) { if (current.current.identity === captured) setError(messages[failure.code] || '연결한 프로그램을 확인하지 못했습니다. 문구는 유지됩니다.'); }
          finally { if (mounted.current) setBusy(false); }
        }}>선택한 문구 반영</button>
      </div><small>제목을 선택하면 제작물 전체의 큰 제목이 바뀝니다. 가격·시간과 원래 프로그램은 유지됩니다. 적용 후 상단 ‘되돌리기’로 취소할 수 있습니다.</small>
      </div>
    </div>}
  </section></div>;
}
