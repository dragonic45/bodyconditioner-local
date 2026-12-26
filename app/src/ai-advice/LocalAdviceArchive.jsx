import { useEffect, useRef, useState } from 'react';
import { createLocalAdviceStore } from './localAdviceStore.js';
import { createAdviceArchiveFile } from './adviceArchiveFile.js';
import './adviceNotebook.css';

const tasks = { program_copy: '프로그램 문구', sales_basic: '기본 매출 설명', sales_comparison: '기간 비교 설명', saju_analysis: '사주 종합 해설' };
const states = { completed: '완료', failed: '실패', unknown: '확인 필요', pending: '응답 대기' };

// The same authorized, bounded archive reader works without a central session.
// This entry only reads/downloads; it cannot spend credits or publish summaries.
export function LocalAdviceArchive({ actor, edition }) {
  const scope = JSON.stringify([edition, actor?.id, actor?.storeId, actor?.role, actor?.authGrantId,
    actor?.authenticated, actor?.authorizationSource, actor?.masterStoreContext, actor?.masterIdentity]);
  const latest = useRef(scope); latest.current = scope;
  const storage = useRef(null), mounted = useRef(false), locked = useRef(false);
  const [page, setPage] = useState(null), [previous, setPrevious] = useState([]), [position, setPosition] = useState(null);
  const [progress, setProgress] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const current = () => {
    if (!mounted.current || latest.current !== scope) throw new Error('현재 계정의 잠금을 해제한 뒤 로컬 기록을 다시 열어 주세요.');
  };
  useEffect(() => {
    mounted.current = true;
    try { storage.current = createLocalAdviceStore({ actor, edition, assertCurrent: current }); }
    catch (failure) { setError(failure.message); }
    return () => { mounted.current = false; storage.current?.close(); storage.current = null; };
  }, [scope]);
  const work = async action => {
    if (locked.current || !storage.current) return;
    locked.current = true; setBusy(true); setError(''); setMessage('');
    try { current(); await action(storage.current); current(); }
    catch (failure) { if (mounted.current && latest.current === scope) setError(failure.message || '로컬 기록을 확인하지 못했습니다. 기존 기록은 유지됩니다.'); }
    finally { locked.current = false; if (mounted.current && latest.current === scope) setBusy(false); }
  };
  const read = (next, trail) => work(async store => {
    const value = await store.exportArchivePage(next); current();
    setPage(value); setPosition(next); setPrevious(trail);
  });
  const download = () => work(async store => {
    const part = progress?.part ?? 1, value = await store.exportArchivePage(progress?.next ?? null); current();
    const file = await createAdviceArchiveFile(value.archive, part); current();
    const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url;
    link.download = `바디컨디셔너-AI-로컬기록-${value.setId}-${String(part).padStart(3, '0')}.json`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setProgress(value.next ? { next: value.next, part: part + 1 } : null);
    setMessage(value.next ? `${part}번 보관 파일을 내려받았습니다. 다음 파일까지 모두 저장해 주세요.`
      : '마지막 보관 파일을 내려받았습니다. 저장한 파일을 안전한 별도 위치에 보관해 주세요. 이 PC의 원문은 유지됩니다.');
  });
  const archive = page?.archive;
  return <details className="advice-notebook" aria-label="이 PC의 AI 기록 보기·보관" onToggle={event => {
    if (event.currentTarget.open && !page) void read(null, []);
  }}>
    <summary>이 PC의 AI 기록 · 보기·보관</summary>
    <p>중앙 연결과 별도로 현재 계정·매장에 보관된 기록을 확인합니다. 다른 계정의 전체 대화는 표시하지 않습니다.</p>
    <div className="advice-notebook-actions">
      <button disabled={busy} onClick={() => { setProgress(null); void read(null, []); }}>로컬 기록 새로고침</button>
      <button disabled={busy || !page} onClick={download}>{progress ? `다음 보관 파일 (${progress.part})` : 'AI 기록 내보내기'}</button>
      {progress && <button disabled={busy} onClick={() => { setProgress(null); setMessage('내보내기를 처음부터 다시 준비합니다. 원문과 내려받은 파일은 유지됩니다.'); }}>내보내기 처음부터</button>}
    </div>
    <p>한 묶음씩 읽으며, 보관 파일은 모든 번호를 저장해야 전체 기록이 보관됩니다. 전체 지침·질문·답변은 중앙으로 전송하지 않습니다.</p>
    {busy && <p role="status">이 PC의 기록을 확인하고 있습니다.</p>}
    {error && <p role="alert">{error}</p>}
    <ul className="advice-notebook-records">{archive?.records.map(row => <li key={row.requestId}>
      <span>{tasks[row.task]} · {new Date(row.createdAt).toLocaleString('ko-KR')} · {states[row.status] ?? row.status}</span>
      <details><summary>사용한 지침·질문·답변 보기</summary>
        <h4>업무 지침 · {row.promptVersion}</h4><pre>{row.instructions}</pre>
        <h4>사용한 자료와 질문</h4><pre>{JSON.stringify(row.input, null, 2)}</pre>
        <h4>참고 메모</h4><pre>{JSON.stringify(row.reference, null, 2)}</pre>
        <h4>AI 답변</h4><pre>{JSON.stringify(row.output, null, 2)}</pre>
        {row.selected && <><h4>선택 결과</h4><p>{row.selected.summary}</p></>}
      </details>
    </li>)}</ul>
    {archive?.memories.map(row => <details key={row.task}><summary>{tasks[row.task]} · 확정 메모</summary><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.notes}</p></details>)}
    {archive?.summaries.map(row => <details key={row.id}><summary>{tasks[row.task]} · 확인한 요약</summary><p>{row.summary}</p><p>{row.outcome}</p></details>)}
    {page && !archive.records.length && !archive.memories.length && !archive.summaries.length && !page.next && !previous.length
      && <p>현재 계정으로 이 PC에 보관한 AI 기록이 없습니다.</p>}
    {(page?.next || previous.length > 0) && <nav className="advice-notebook-actions" aria-label="로컬 기록 묶음">
      <button disabled={busy || !previous.length} onClick={() => void read(previous.at(-1), previous.slice(0, -1))}>이전 묶음</button>
      <span>{previous.length + 1}묶음</span>
      <button disabled={busy || !page?.next} onClick={() => void read(page.next, [...previous, position])}>다음 묶음</button>
    </nav>}
    {message && <p role="status">{message}</p>}
  </details>;
}
