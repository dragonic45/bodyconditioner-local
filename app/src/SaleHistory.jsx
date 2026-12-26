import { useMemo } from 'react';
import { buildSaleHistory } from './saleHistory.js';
import { formatWon } from './money.js';
import './saleHistory.css';

const money = (value) => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? '미기록' : formatWon(Number(value), '0원');
const program = (entry) => entry.nameSnapshot ?? entry.programNameSnapshot ?? entry.programId ?? '이름 미기록';
const fields = [
  ['정가', (row) => money(row.listPrice ?? row.listPriceSnapshot)],
  ['내부 판매액', (row) => money(row.internalSaleAmount)],
  ['할인', (row) => money(row.discountAmount)],
  ['마일리지 사용액(원)', (row) => money(row.mileageAmount)],
  ['서비스', (row) => money(row.serviceAmount)],
];
function timestamp(entry) {
  const date = entry.createdAt ?? entry.occurredAt;
  if (!date || !Number.isFinite(Date.parse(date))) return '기록 시각 미기록';
  return new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' }).format(new Date(date));
}

export function SaleHistory({ entries, entryId, actorLabel }) {
  const history = useMemo(() => buildSaleHistory(entries, entryId), [entries, entryId]);
  if (!history) return null;
  return <details className="sale-history">
    <summary>원본·변경 이력 <small>{history.events.length}건</small></summary>
    <div className="sale-history-scroll" tabIndex={0} role="region" aria-label="내부 판매 원본과 변경 이력">
      <p className="sale-history-caption">최초 판매일 {history.businessDate || '미기록'} · 원본은 수정하지 않습니다.</p>
      {history.incomplete && <p role="alert">연결된 원본 일부를 확인하지 못했습니다. 현재 남아 있는 기록만 표시합니다.</p>}
      <ol>{history.events.map(({ entry, previous, label }) => <li key={entry.id}>
        <header><strong>{label}</strong>{history.currentIds.includes(String(entry.id)) && <b>{label === '취소' ? '현재 취소됨 · 합계 제외' : '현재 반영값'}</b>}</header>
        <p className="sale-history-meta"><time dateTime={entry.createdAt ?? entry.occurredAt}>{timestamp(entry)}</time><span>작성 {entry.actorNameSnapshot ?? actorLabel?.(entry.actorId) ?? '작성자 미기록'}</span></p>
        <p className="sale-history-program">{previous && program(previous) !== program(entry) ? `${program(previous)} → ${program(entry)}` : program(entry)}</p>
        <dl>{fields.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{previous && value(previous) !== value(entry) ? <><span className="sale-history-before">{value(previous)}</span><span aria-label="변경 후"> → </span><strong>{value(entry)}</strong></> : value(entry)}</dd></div>)}</dl>
        {label === '취소' && <p>위 금액의 기록을 취소했습니다. 실제 결제 환불은 아닙니다.</p>}
        <p className="sale-history-reason">사유: {entry.reasonNote || entry.correctionReason || entry.note || '별도 사유 없음'}</p>
        <small className="sale-history-id">기록 {entry.id}{previous ? ` · 원본 ${previous.id}` : ''}</small>
      </li>)}</ol>
    </div>
  </details>;
}
