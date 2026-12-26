import { useEffect, useRef, useState } from 'react';
import { storageErrorMessage } from './activeStorage.js';
import './activeStorage.css';

const names = { chart: '차트', intake: '문진', care: '관리 기록', 'care-complete': '관리 완료', 'chart-draft': '글 차트 초안', 'voice-summary': '확정 음성 요약',
  'edit-draft': '편집 초안', appointment: '예약', 'appointment-settings': '예약 설정', bundle: '결합상품', 'bundle-purchase': '결합상품 등록',
  'bundle-exchange': '잔여 구성 변경', 'benefit-use': '이용혜택 사용', 'benefit-register': '이용혜택 등록', 'benefit-adjust': '혜택 조정',
  'benefit-reverse': '혜택 취소·복원', 'benefit-correct': '혜택 정정', 'shared-note': '공유메모', 'return-cycle': '관리 주기',
  'episode-complete': '주기 완료', 'return-checkin': '재방문', 'sale-proposal': '판매 제안', 'sale-record': '내부 판매',
  'sale-reverse': '판매 취소·복원', 'sale-correct': '판매 정정', program: '고객 프로그램', 'program-delete': '프로그램 사용 중지' };
const labels = { name: '이름', text: '글', date: '날짜', time: '시간', startTime: '시작', endTime: '종료', memo: '메모', note: '메모',
  reasonNote: '메모', reason: '사유', amount: '금액', price: '가격', quantity: '횟수', content: '내용', title: '제목', action: '작업',
  phone: '연락처', initialValue: '시작 잔여', priceDifference: '차액', agreedPrice: '약정 금액' };
const omit = /(^id$|Id$|Ids$|revision|fingerprint|baseRecord|device|actor|staff|auth|token|secret|password|pin|expected|color|bold|size)/i;
export function storageEditText(edit) {
  const lines = [], walk = (value, key = '', depth = 0) => {
    if (depth > 10 || lines.length >= 150 || omit.test(key)) return;
    if (Array.isArray(value)) { value.forEach(item => walk(item, key, depth + 1)); return; }
    if (value && typeof value === 'object') { Object.entries(value).forEach(([child, item]) => walk(item, child, depth + 1)); return; }
    if (typeof value === 'string' && value.trim()) lines.push(`${labels[key] ? `${labels[key]}: ` : ''}${value.slice(0, 20000)}`);
    else if (typeof value === 'number' && labels[key]) lines.push(`${labels[key]}: ${value.toLocaleString('ko-KR')}`);
  };
  // Customer identifiers are not prose. The customer name is shown separately.
  (edit.payload?.args ?? []).filter(value => value && typeof value === 'object').forEach(value => walk(value));
  const countMarks = value => value && typeof value === 'object' ? Object.entries(value).reduce((n, [key, item]) =>
    n + (key === 'annotationsByView' ? Object.values(item ?? {}).reduce((sum, marks) => sum + (Array.isArray(marks) ? marks.length : 0), 0) : countMarks(item)), 0) : 0;
  const marks = countMarks(edit.payload);
  if (marks) lines.push(`그림 표시 ${marks}개 포함 · 원문은 함께 보관됩니다.`);
  return lines.join('\n') || '이 작업은 그림 또는 구성 정보입니다. 원문을 보관하거나 연결 복구 후 다시 반영할 수 있습니다.';
}

export function StorageEditReview({ api, customers = [], compact = false }) {
  const [data, setData] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [choice, setChoice] = useState(null);
  const current = useRef(api); current.current = api;
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  async function run(work) {
    if (busy) return; setBusy(true); setError('');
    const owner = current.current;
    try { await work(owner); const next = await owner.inspect(); if (live.current) setData(next); }
    catch (e) { if (live.current) setError(storageErrorMessage(e)); }
    finally { if (live.current) setBusy(false); }
  }
  const itemView = (item, retained) => {
    const { edit } = item, args = edit.payload?.args ?? [];
    const customerId = args[0]?.customerId ?? (typeof args[0] === 'string' ? args[0] : null);
    const customer = customers.find(c => c.id === customerId)?.name ?? args[0]?.name ?? '';
    return <article key={edit.id} className="storage-edit-item"><header><strong>{names[edit.kind] ?? '작성 기록'}{customer ? ` · ${customer}` : ''}</strong>
      <time>{new Date(edit.createdAt).toLocaleString('ko-KR')}</time></header>
      <details><summary>{item.customerDataRequestCleanup?.state === 'applied' ? '정리 후 남은 내용 보기' : '작성 원문 보기'}</summary><pre>{storageEditText(edit)}</pre></details>
      <p>{item.customerDataRequestCleanup ? '고객정보 정리 대상 · 이전 원문으로 다시 반영하지 않습니다. 고객 요청의 처리 현황을 확인해주세요.' : retained ? 'DAS에 원문만 보관됨 · 업무 기록에 반영하지 않음' : '반영 확인 전 · 기존 기록은 덮어쓰지 않음'}</p>
      {!retained && !item.customerDataRequestCleanup && <>{choice !== edit.id ? <button type="button" className="secondary-button" disabled={busy} onClick={() => setChoice(edit.id)}>자동 반영 대신 원문 보관</button> : <div>
        <p>이 작성분을 업무 기록에 반영하지 않고 DAS에 따로 남깁니다. 필요한 내용은 원문을 확인한 뒤 해당 업무 화면에 다시 작성해주세요.</p>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => run(async api => { await api.retain(item); setChoice(null); })}>확인 · 원문만 보관</button>
        <button type="button" disabled={busy} onClick={() => setChoice(null)}>돌아가기</button>
      </div>}</>}
    </article>;
  };
  return <details className={`storage-edit-review ${compact ? 'is-compact' : ''}`} onToggle={e => { if (e.currentTarget.open && !data && !busy) void run(async () => {}); }}>
    <summary>DAS 임시 작성분·보관 원문 확인</summary>
    <p>현재 직원의 작성분만 표시합니다. 원래 DAS에 연결한 뒤 확인할 수 있습니다.</p>
    <button type="button" className="secondary-button" disabled={busy} onClick={() => run(api => api.replay())}>연결 확인하고 미반영분 다시 반영</button>
    {busy && <p role="status">기록 확인 중</p>}{error && <p role="alert">{error}</p>}
    {data && <><h3>반영 대기 {data.items.length}건</h3>{data.items.map(item => itemView(item, false))}
      <h3>따로 보관한 원문 {data.retained.length}건</h3>{data.retained.map(item => itemView(item, true))}</>}
  </details>;
}
