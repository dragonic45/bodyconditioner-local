import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppointmentData } from './appointments/useAppointmentData.js';
import { buildDailyWork } from './domain/pcDailyWork.js';
import { minuteLabel } from './domain/localAppointments.js';
import { shopDateKey } from './shopDate.js';
import './pcDailyWork.css';

export function PcDailyWorkPage({ actor, active, appointmentApi, cashLedgerApi = null, customers, visits,
  careRecords, chartSessions, salesLedgerEntries, onNavigate, onAppointment, onCalendar, initialDate = null, onDateChange = null }) {
  const scope = JSON.stringify([actor?.storeId, actor?.id, actor?.authGrantId]);
  const model = useAppointmentData(appointmentApi, scope, active);
  const [date, setDate] = useState(() => initialDate || shopDateKey()), [showCancelled, setShowCancelled] = useState(false);
  useEffect(() => { onDateChange?.(date); }, [date, onDateChange]);
  const [cash, setCash] = useState({ rows: null, settlementCharges: null, loading: false, error: '' });
  const ref = useRef(), flight = useRef(null), generation = useRef(0);
  ref.current = { active, scope, cashLedgerApi };
  const readCash = () => {
    if (!ref.current.active || !ref.current.cashLedgerApi) return;
    if (flight.current) return flight.current;
    const token = ++generation.current, started = ref.current.scope, api = ref.current.cashLedgerApi;
    setCash(old => ({ ...old, loading: true, error: '' }));
    const valid = () => token === generation.current && started === ref.current.scope && ref.current.active;
    flight.current = (async () => {
      try { const next = await api.load(); if (valid()) setCash({ rows: next.entries, settlementCharges: next.settlementCharges ?? null, loading: false, error: '' }); }
      catch { if (valid()) setCash({ rows: null, settlementCharges: null, loading: false, error: '수납 상태를 확인하지 못했습니다. 수납 없음으로 처리하지 않습니다.' }); }
      finally { if (token === generation.current) flight.current = null; }
    })();
    return flight.current;
  };
  useEffect(() => {
    setCash({ rows: null, settlementCharges: null, loading: false, error: '' }); void readCash();
    return () => { ++generation.current; flight.current = null; };
  }, [scope, active, !!cashLedgerApi]);
  const rows = useMemo(() => active ? buildDailyWork({ storeId: actor?.storeId, date, customers,
    appointments: model.error ? [] : model.data?.records ?? [], visits, careRecords, chartSessions, sales: salesLedgerEntries,
    cashEntries: cashLedgerApi ? cash.rows : null, settlementCharges: cashLedgerApi ? cash.settlementCharges : null, showCancelled }) : [],
  [active, actor?.storeId, date, customers, model.data, model.error, visits, careRecords, chartSessions, salesLedgerEntries, cashLedgerApi, cash.rows, cash.settlementCharges, showCancelled]);
  const refresh = () => { void model.refresh(); void readCash(); };
  return <section className="workspace-page pc-daily-work" aria-label="오늘의 업무">
    <header><h1>오늘의 업무</h1><label>업무 날짜<input type="date" required value={date} onChange={e => e.target.value && setDate(e.target.value)} /></label>
      <button type="button" onClick={() => setDate(shopDateKey())}>오늘</button>
      <button type="button" disabled={!active || model.loading || cash.loading} onClick={refresh}>목록 새로고침</button>
      <button type="button" disabled={!active} onClick={() => onCalendar(date)}>예약 달력 열기</button></header>
    <div className="pc-work-options"><p>예약과 방문의 저장된 기록을 연결해 봅니다. 기록이 있다는 표시가 관리 완료나 수납 완료를 뜻하지는 않습니다.</p>
      <label><input type="checkbox" checked={showCancelled} onChange={e => setShowCancelled(e.target.checked)} />취소 예약 포함</label></div>
    {!active && <p role="status">현재 로그인과 자료 준비를 확인하고 있습니다.</p>}
    {active && model.loading && <p role="status">예약 목록을 확인하고 있습니다. 방문 기록은 먼저 볼 수 있습니다.</p>}
    {active && model.error && <p role="alert">예약을 확인하지 못했습니다. 아래 방문 기록과 별개로 예약 목록을 다시 확인해주세요.</p>}
    {active && cash.error && <p role="alert">{cash.error}</p>}
    <div className="pc-work-table" tabIndex={0} aria-label="일일 업무 목록"><table className="data-table">
      <thead><tr><th>시간·고객</th><th>예약·방문</th><th>차팅·판매 기록</th>{cashLedgerApi && <th>수납 기록</th>}<th>업무 열기</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.key} data-work-id={row.key}>
        <td className="pc-work-person" data-label="시간·고객"><strong>{row.time === null ? '방문 기록' : minuteLabel(row.time)}</strong><span>{row.customer.name}</span></td>
        <td data-label="예약·방문">{row.appointment ? row.appointment.status === 'cancelled' ? '취소 예약' : '예약 있음' : '예약 연결 없음'}<span>{row.visit ? row.visit.round || '방문 연결됨' : row.removedVisit ? '연결 방문 정리됨' : '방문 연결 전'}</span></td>
        <td data-label="차팅·판매 기록">{row.chart}<span>{row.sale}</span></td>
        {cashLedgerApi && <td data-label="수납 기록">{cash.loading ? '확인 중' : cash.error ? '확인 실패' : row.cash ?? '확인 전'}{!cash.loading && !cash.error && row.settlement && <span className="pc-work-settlement">{row.settlement}</span>}</td>}
        <td className="pc-work-action-cell" data-label="업무 열기"><div className="pc-work-actions">
          <button type="button" disabled={!active} onClick={() => onNavigate(row.customer, 'customers', row.visit?.id, { workDate: date })}>고객</button>
          {row.visit ? <><button type="button" disabled={!active} onClick={() => onNavigate(row.customer, 'chart', row.visit.id)}>차팅</button>
            <button type="button" disabled={!active} onClick={() => onNavigate(row.customer, 'records', row.visit.id)}>방문 이력</button></>
            : row.appointment?.status === 'booked' && !row.removedVisit && <button type="button" disabled={!active || model.loading || !!model.error} onClick={() => onAppointment(row.appointment, 'records')}>방문 기록 연결</button>}
          <button type="button" disabled={!active} onClick={() => onNavigate(row.customer, 'benefits', row.visit?.id)}>판매·혜택</button>
          {cashLedgerApi && <button type="button" disabled={!active} onClick={() => onNavigate(row.customer, 'receipts', row.visit?.id)}>수납·대조</button>}
        </div></td>
      </tr>)}</tbody>
    </table>{active && !model.loading && !model.error && !rows.length && <p>선택한 날짜의 예약·방문 기록이 없습니다.</p>}</div>
  </section>;
}
