import { useMemo, useState } from 'react';
import { DotsThree } from '@phosphor-icons/react';
import { formatWon } from './money.js';
import { formatBenefitRemaining } from './benefits.js';
import { useContextActions } from './ContextActionsMenu.jsx';

const won = value => Number.isSafeInteger(value) && value >= 0 ? formatWon(value) : '확인 필요';
const status = { unpaid: '외상', partial: '일부 충당', settled: '충당 완료', review_required: '확인 필요', void: '정정됨' };
export function LedgerBalanceStrip({ benefits, needsRefresh }) {
  return <div className="ledger-balance-strip" aria-label="현재 남은 잔액·횟수·포인트">
    <strong>현재 잔여</strong>{!Array.isArray(benefits) ? <span>확인 필요</span> : !benefits.length ? <span>등록된 이용권·포인트 없음</span>
      : benefits.map(account => <span key={account.id} title={[account.availability, account.validUntil && `기한 ${account.validUntil}`].filter(Boolean).join(' · ')}>
        {account.name} <b>{typeof account.currentValue === 'number' && Number.isFinite(account.currentValue)
          && ({ balance: 'amount', pass: 'session', membership: 'session', mileage: 'point' })[account.type] === account.unit
          ? formatBenefitRemaining(account, account.currentValue) : '확인 필요'}</b></span>)}
    {needsRefresh && <span role="status">최신 잔여 확인 필요</span>}
  </div>;
}
export function visitLedgerRows(workspace, visitId = '') {
  const rows = [];
  for (const visit of workspace.visits ?? []) {
    if (visitId && visit.id !== visitId) continue;
    const charges = (workspace.charges ?? []).filter(row => row.visitId === visit.id);
    for (const charge of charges.length ? charges : [null]) rows.push({ id: charge?.id ?? `visit:${visit.id}`, visit, charge, date: charge?.date || visit.date });
  }
  if (!visitId) for (const charge of workspace.charges ?? []) if (!charge.visitId) rows.push({ id: charge.id, visit: null, charge, date: charge.date });
  return rows.sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.id.localeCompare(b.id));
}
function usedLabel(workspace, visitId) {
  const entries = (workspace.availableBenefits ?? []).filter(row => row.visitId === visitId && (row.state === 'active' || !row.state && row.available));
  if (!entries.length) return '—';
  return entries.map(row => row.benefitType === 'balance' ? won(row.quantity) : `${row.quantity}회`).join(' · ');
}

/** Read-only projection. Every action returns to the existing append-only writer. */
export function VisitLedgerTable({ workspace, visitId, locked, onEntry, onReceipt, onNavigate, customer }) {
  const [from, setFrom] = useState(''), [to, setTo] = useState(''), [ascending, setAscending] = useState(false);
  const menu = useContextActions();
  const all = useMemo(() => visitLedgerRows(workspace, visitId), [workspace, visitId]);
  const invalidPeriod = !!from && !!to && from > to;
  const rows = invalidPeriod ? [] : all.filter(row => (!from || row.date >= from) && (!to || row.date <= to));
  if (ascending) rows.reverse();
  const actions = row => [
    { label: row.charge && row.charge.status !== 'void' ? '관리비 확인·정정' : '관리금액 적기', disabled: locked,
      run: () => onEntry(row.charge && row.charge.status !== 'void' ? 'reverse' : 'charge', row) },
    { label: '받은 돈 기록', disabled: locked || !onReceipt, run: () => onReceipt(row) },
    { label: '기존 수납 연결', disabled: locked || !row.charge || !['partial', 'unpaid'].includes(row.charge.status), run: () => onEntry('cash', row) },
    { label: '사용한 이용권 연결', disabled: locked || !row.charge || !['partial', 'unpaid'].includes(row.charge.status), run: () => onEntry('benefit', row) },
    ...(onNavigate ? [{ label: '방문·차트 열기', disabled: locked, run: () => onNavigate(customer, 'records', row.visit?.id ?? null) }] : []),
  ];
  return <section className="visit-ledger-list" aria-label="방문 날짜별 장부">
    <div className="visit-ledger-list-heading"><h3>방문별 장부</h3><span>{rows.length}건</span>
      <label>시작일<input type="date" aria-label="방문 장부 시작일" value={from} onChange={event => setFrom(event.target.value)} /></label>
      <label>종료일<input type="date" aria-label="방문 장부 종료일" value={to} onChange={event => setTo(event.target.value)} /></label>
      <button type="button" aria-label="방문 장부 날짜 정렬" onClick={() => setAscending(value => !value)}>{ascending ? '오래된 날짜순' : '최근 날짜순'}</button>
    </div>
    {invalidPeriod && <p role="alert">시작일이 종료일보다 늦습니다.</p>}
    <div className="customer-settlement-table" role="region" aria-label="확정 청구와 외상 목록" tabIndex={0}><table>
      <caption>방문 날짜별 관리금액·이용권 차감·수납 연결</caption>
      <thead><tr><th>관리 날짜</th><th>관리 내용</th><th>관리금액</th><th title="이 방문에 이미 사용한 이용권 원장입니다. 관리금액 입력만으로 다시 차감하지 않습니다.">이용권 차감</th><th>수납 연결</th><th>이용권 연결</th><th>외상</th><th>상태·작업</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.id} data-visit-id={row.visit?.id} data-charge-id={row.charge?.id}
        onContextMenu={event => menu.open(event, `${row.date} 장부`, actions(row))} onKeyDown={event => menu.keyboard(event, `${row.date} 장부`, actions(row))}>
        <th scope="row" title={row.visit?.date && row.visit.date !== row.date ? `연결된 방문일 ${row.visit.date}` : undefined}>{row.date}</th><td>{row.charge?.label || '관리내용 미입력'}</td><td>{row.charge ? won(row.charge.amount) : '미입력'}</td>
        <td>{row.visit ? usedLabel(workspace, row.visit.id) : '—'}</td><td>{row.charge ? won(row.charge.cashApplied) : '—'}</td><td>{row.charge ? won(row.charge.benefitApplied) : '—'}</td><td>{row.charge ? won(row.charge.outstanding) : '미확정'}</td>
        <td><span>{row.charge ? status[row.charge.status] || '확인 필요' : '관리비 미입력'}</span><div className="visit-ledger-row-actions">
          {!row.charge && <button type="button" disabled={locked} onClick={() => onEntry('charge', row)}>금액 적기</button>}
          <button type="button" disabled={locked} aria-label={`${row.date} 장부 더 보기`} onClick={event => menu.open(event, `${row.date} 장부`, actions(row))}><DotsThree size={20} weight="bold" /></button>
        </div></td>
      </tr>)}</tbody>
    </table>{!rows.length && !invalidPeriod && <p>이 기간의 방문·관리금액 기록이 없습니다.</p>}</div>{menu.element}
  </section>;
}
