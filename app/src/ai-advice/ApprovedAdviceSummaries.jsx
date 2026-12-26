import { useEffect, useRef, useState } from 'react';
import { createAdviceSummaryClient } from './adviceSummaryClient.js';
import { createLocalAdviceStore } from './localAdviceStore.js';
import './adviceNotebook.css';

const names = { program_copy: '프로그램 문구', sales_basic: '매출 설명', sales_comparison: '매출 기간 비교', saju_analysis: '사주 종합 해설' };
export function ApprovedAdviceSummaries({ api, connection, storeId, actor }) {
  const [open, setOpen] = useState(false), [rows, setRows] = useState([]), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const scope = JSON.stringify([connection.organizationId, connection.account.id, connection.account.authorizationVersion, storeId, actor.id, actor.authGrantId]);
  const current = useRef(), mounted = useRef(false), cache = useRef(null), client = useRef(null), running = useRef(false);
  current.current = scope;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    setRows([]); setMessage(''); setOpen(false); setBusy(false); running.current = false;
    const assertCurrent = () => { if (!mounted.current || current.current !== scope) throw new Error('본사 계정이나 선택 매장이 바뀌었습니다.'); };
    let store;
    try { store = createLocalAdviceStore({ actor, edition: 'headquarters', assertCurrent }); cache.current = store;
      client.current = createAdviceSummaryClient({ api, connection, storeId }); }
    catch { setMessage('본사 계정과 로컬 보관함을 확인한 뒤 다시 열어 주세요.'); cache.current = null; client.current = null; }
    return () => { store?.close(); };
  }, [scope]);
  const refresh = async () => {
    if (running.current || !cache.current || !client.current) return; const captured = scope, boundCache = cache.current, boundClient = client.current;
    const valid = () => mounted.current && current.current === captured;
    running.current = true; setBusy(true); setMessage('');
    try {
      const saved = await boundCache.listSummaries();
      if (!valid()) return;
      setRows(saved.filter(row => row.organizationId === connection.organizationId && row.storeId === storeId));
      const view = await boundClient.list();
      if (!valid()) return;
      setRows(view.summaries);
      for (const row of view.summaries) { if (!valid()) return; await boundCache.saveReceivedSummary(row); }
      if (valid()) setMessage(view.truncated ? '서버의 최근 50개 요약을 확인했습니다. 이전에 수신한 요약은 이 PC에도 보관돼 있습니다.' : '관리자가 확인한 요약만 이 본사 PC에도 보관했습니다.');
    } catch (error) { if (valid()) {
      if (/FORBIDDEN|AUTHORIZATION|AUTHENTICATION|REVOKED|SESSION|INACTIVE/u.test(error.code ?? '')) {
        setRows([]); setMessage('현재 본사 계정의 열람 권한을 확인하지 못해 저장된 요약도 표시하지 않습니다. 다시 연결해 주세요.');
      } else setMessage('서버 조회 또는 로컬 보관을 끝내지 못했습니다. 아래는 마지막으로 확인한 요약입니다. 연결을 확인한 뒤 다시 조회해 주세요.');
    } }
    finally { if (valid()) { running.current = false; setBusy(false); } }
  };
  return <details className="advice-notebook" open={open} onToggle={event => {
    const next = event.currentTarget.open; if (next !== open) { setOpen(next); if (next) void refresh(); }
  }}><summary>매장이 확인해 전달한 AI 요약</summary><p>매장 전체 대화·질문·AI 답변 원문은 표시하지 않습니다. 매장관리자가 전달한 요약과 활용 결과만 확인합니다.</p>
    <button disabled={busy} onClick={refresh}>확인한 요약 새로고침</button>
    {busy && <p role="status">매장 요약 조회 중…</p>}{message && <p role="status">{message}</p>}
    <ul className="advice-notebook-records">{rows.map(row => <li key={row.id}><strong>{names[row.task]}</strong> · {new Date(row.confirmedAt).toLocaleString('ko-KR')}
      <p style={{ whiteSpace: 'pre-wrap' }}>{row.summary}</p>{row.outcome && <p style={{ whiteSpace: 'pre-wrap' }}>활용 결과: {row.outcome}</p>}<small>확인 계정 {row.confirmedBy} · 요약 버전 {row.revision}</small></li>)}</ul>
    {!busy && !rows.length && <p>전달받은 요약이 없습니다.</p>}
  </details>;
}
