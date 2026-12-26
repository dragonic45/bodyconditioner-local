import { useEffect, useRef, useState } from 'react';
import { createAdviceArchiveFile, readAdviceArchiveFile } from './adviceArchiveFile.js';
import './adviceNotebook.css';

function download(value, part, setId) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = `바디컨디셔너-AI-로컬기록-${new Date().toISOString().slice(0, 10)}-${setId}-${String(part).padStart(3, '0')}.json`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function AdviceNotebook({ notebook, summaryClient, busy = false, active = true, memorySupported = false, showReferenceFields = true, edition = 'store', onOpenRecord }) {
  const [working, setWorking] = useState(false), [message, setMessage] = useState('');
  const [review, setReview] = useState(null), [summary, setSummary] = useState(''), [outcome, setOutcome] = useState('');
  const [archiveProgress, setArchiveProgress] = useState(null);
  const lock = useRef(false), file = useRef(null), current = useRef(); current.current = notebook;
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setReview(null); setMessage(''); setSummary(''); setOutcome(''); setArchiveProgress(null); }, [notebook.scope]);
  if (!notebook.enabled) return null;
  const task = async action => {
    if (lock.current || busy || !active) return;
    const bound = notebook; lock.current = true; setWorking(true); setMessage('');
    const valid = () => mounted.current && current.current.scope === bound.scope;
    try { await action(valid); }
    catch (error) { if (valid()) setMessage(error.message || 'AI 기록을 처리하지 못했습니다. 원문은 유지됩니다.'); }
    finally { lock.current = false; if (mounted.current) setWorking(false); }
  };
  const blocked = busy || working || !active || !notebook.ready;
  return <details className="advice-notebook"><summary>{showReferenceFields ? '매장별 참고 메모 · 이 PC의 AI 기록' : '이 PC의 AI 기록 · 본사 전달 요약'}</summary>
    <p>{edition === 'headquarters' ? '본사에서 작성한 지침·요청·답변은 이 본사 PC에 보관합니다.' : '전체 지침·요청·답변은 이 매장 PC에 보관합니다. 본사에는 아래에서 직접 확인한 요약만 전달합니다.'} 고객 이름·연락처·차트·문진·급여 원문은 입력하지 마세요.</p>
    {showReferenceFields && <>
    {!memorySupported && <p role="status">현재 연결된 서버에서는 참고 메모를 요청에 포함하지 않습니다. 로컬 기록은 이용할 수 있습니다.</p>}
    <label>확정한 매장 메모<textarea aria-label="확정한 매장 메모" maxLength={800} value={notebook.notes} disabled={blocked} onChange={e => notebook.setNotes(e.target.value)} placeholder="예: 짧고 담백한 안내를 선호합니다." /></label>
    <button disabled={blocked || !!notebook.referenceError} onClick={() => task(async valid => { await notebook.saveMemory(); if (valid()) setMessage('매장 메모를 확정했습니다. 다음 요청부터 자동으로 참고합니다.'); })}>매장 메모 확정</button>
    {notebook.unconfirmedNotes && <p role="status">수정한 매장 메모를 확정한 뒤 새 AI 요청을 보내 주세요.</p>}
    <label>이번 요청에 참고할 최근 요약<textarea aria-label="이번 요청에 참고할 최근 요약" maxLength={1200} value={notebook.recentSummary} disabled={blocked} onChange={e => notebook.setRecentSummary(e.target.value)} /></label>
    <small>같은 업무·프로그램에서 관리자가 선택한 최근 결과를 불러옵니다. 위 내용을 수정하면 이번 요청에만 반영하며, AI 결과가 매장 사실로 자동 등록되지는 않습니다.</small>
    </>}
    {(notebook.error || notebook.referenceError) && <p role="alert">{notebook.error || notebook.referenceError} <button disabled={busy || working} onClick={notebook.reload}>로컬 기록 다시 확인</button></p>}
    <div className="advice-notebook-actions"><button disabled={blocked} onClick={() => task(async valid => {
      const part = archiveProgress?.part ?? 1, result = await notebook.exportArchivePage(archiveProgress?.next ?? null);
      const packaged = await createAdviceArchiveFile(result.archive, part); if (!valid()) return; download(packaged, part, result.setId);
      setArchiveProgress(result.next ? { next: result.next, part: part + 1 } : null);
      setMessage(result.next ? `${part}번 파일을 저장해 주세요. 다음 보관 파일까지 모두 내려받아야 전체 기록이 보관됩니다.` : '마지막 보관 파일을 내려받았습니다. 파일 저장을 확인한 뒤 외장 저장장치나 비공개 보관 위치에 복사해 주세요. PC의 기록은 그대로 유지됩니다.');
    })}>{archiveProgress ? `다음 보관 파일 (${archiveProgress.part})` : 'AI 기록 내보내기'}</button>
      {archiveProgress && <button disabled={blocked} onClick={() => { setArchiveProgress(null); setMessage('내보내기를 처음부터 다시 준비합니다. 기존 기록과 내려받은 파일은 유지됩니다.'); }}>내보내기 처음부터</button>}
      <button disabled={blocked} onClick={() => file.current?.click()}>AI 기록 가져오기</button>
      <input ref={file} type="file" accept=".json,application/json" hidden onChange={e => { const selected = e.target.files?.[0]; e.target.value = ''; if (!selected) return;
        void task(async valid => { if (selected.size > 20 * 1024 * 1024) throw new Error('20MB 이하의 AI 기록 파일을 선택해 주세요.'); const archive = await readAdviceArchiveFile(JSON.parse(await selected.text())); if (!valid()) return; await notebook.importArchive(archive); if (valid()) setMessage('AI 기록을 복원했습니다. 같은 기록은 중복 추가하지 않았습니다. 여러 보관 파일이 있다면 나머지도 가져와 주세요.'); }); }} />
    </div>
    <p>200건 제한 없이 이 PC의 저장 공간 범위에서 보관하며 자동 삭제하지 않습니다. 목록은 50건씩 표시합니다. 장기 보관은 모든 번호의 파일을 안전한 별도 위치에 저장해 주세요. AI 기록 파일은 고객자료 백업과 별도이며 다른 매장·계정의 전체 대화는 가져오지 않습니다.</p>
    <ul className="advice-notebook-records">{notebook.records.map(row => <li key={row.requestId}>
      <span>{new Date(row.createdAt).toLocaleString('ko-KR')} · {({ completed: '완료', failed: '실패', unknown: '확인 필요', pending: '응답 대기' })[row.status] ?? '요청 보관'}</span>
      <details><summary>사용한 지침·질문·답변 보기</summary><h4>업무 지침 · {row.promptVersion}</h4><pre>{row.instructions}</pre><h4>사용한 자료와 질문</h4><pre>{JSON.stringify(row.input, null, 2)}</pre><h4>참고 메모</h4><pre>{JSON.stringify(row.reference, null, 2)}</pre><h4>AI 답변</h4><pre>{JSON.stringify(row.output, null, 2)}</pre>{row.selected && <><h4>선택 결과</h4><p>{row.selected.summary}</p></>}</details>
      {row.status === 'completed' && onOpenRecord && <button disabled={blocked} onClick={() => task(async valid => { if (valid()) await onOpenRecord(row); })}>이 결과 다시 열기</button>}
      {row.status === 'completed' && edition === 'store' && summaryClient && <button disabled={blocked} onClick={() => task(async valid => {
        const draft = await notebook.pendingSummary(row.requestId); if (!valid()) return;
        setReview(draft ?? { id: crypto.randomUUID(), requestId: row.requestId, revision: 0 }); setSummary(draft?.summary ?? row.selected?.summary ?? ''); setOutcome(draft?.outcome ?? ''); setMessage('');
      })}>본사 전달 요약 작성</button>}
    </li>)}</ul>
    {(notebook.paging?.next || notebook.paging?.previous.length > 0) && <nav className="advice-notebook-actions" aria-label="AI 기록 페이지">
      <button disabled={blocked || !notebook.paging.previous.length} onClick={() => task(() => notebook.previousPage())}>이전 페이지</button>
      <span>{notebook.paging.previous.length + 1}페이지 · {notebook.records.length}건</span>
      <button disabled={blocked || !notebook.paging.next} onClick={() => task(() => notebook.nextPage())}>오래된 기록 더 보기</button>
    </nav>}
    {notebook.ready && !notebook.records.length && <p>아직 이 업무의 로컬 AI 기록이 없습니다. 다음 요청부터 보관합니다.</p>}
    {review && <section className="advice-summary-review" aria-label="본사 전달 요약 확인"><h3>본사에 전달할 내용 확인</h3>
      <label>확인한 요약<textarea aria-label="본사 전달 요약" maxLength={1200} value={summary} disabled={blocked || review.revision > 0} onChange={e => setSummary(e.target.value)} /></label>
      <label>활용 결과<textarea aria-label="활용 결과" maxLength={800} value={outcome} disabled={blocked || review.revision > 0} onChange={e => setOutcome(e.target.value)} /></label>
      {review.revision > 0 && <p>전달을 시도한 요약입니다. 응답이 끊겼다면 같은 내용으로 다시 확인합니다. 전송 확인 전에는 내용을 바꾸지 않습니다.</p>}
      <p>이 두 항목과 업무 종류·요청 번호·확인자·확인 시각만 전달합니다. 전체 대화와 매장 메모는 전달하지 않습니다.</p>
      <button disabled={blocked || !summary.trim()} onClick={() => task(async valid => {
        const draft = review.revision > 0 ? review : await notebook.saveSummary({ id: review.id, requestId: review.requestId, summary, outcome, expectedRevision: 0 });
        if (!valid()) return; setReview(draft);
        const receipt = await summaryClient.publish({ id: draft.id, task: draft.task, requestId: draft.requestId, summary: draft.summary, outcome: draft.outcome }, 0);
        if (!valid()) return; await notebook.markPublished(draft.id, { revision: draft.revision, receipt }); if (!valid()) return;
        setReview(null); setMessage('확인한 요약만 본사에 전달했습니다. 전체 기록은 이 PC에 남아 있습니다.');
      })}>내용 확인 · 본사에 전달</button> <button disabled={blocked} onClick={() => setReview(null)}>닫기</button>
    </section>}
    {working && <p role="status">AI 기록 처리 중…</p>}{message && <p role="status">{message}</p>}
  </details>;
}
