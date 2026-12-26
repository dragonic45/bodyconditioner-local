import { useEffect, useRef, useState } from 'react';
import { CASH_METHODS } from './domain/cashLedger.js';
import { cashSummaryTotals } from './domain/cashSummary.js';
import { formatWon } from './money.js';
import { shopDateKey } from './shopDate.js';
import './cashSummary.css';

export const signedCashWon = value => value < 0 ? `−${formatWon(-value)}` : formatWon(value);
export function CashSummaryTransfer({ api, actor, active = true, onBusyChange }) {
  const [date, setDate] = useState(() => shopDateKey(new Date())), [prepared, setPrepared] = useState(null);
  const [busy, setBusy] = useState(false), [confirmed, setConfirmed] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const scope = JSON.stringify([actor?.id, actor?.storeId, actor?.authGrantId]);
  const current = useRef(), running = useRef(false), mounted = useRef(false);
  current.current = { scope, active, api };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setPrepared(null); setConfirmed(false); setError(''); setNotice(''); }, [scope, active]);
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  const work = async sending => {
    if (running.current || !active || sending && (!prepared || !prepared.pending && !confirmed)) return;
    running.current = true; setBusy(true); setError(''); setNotice(''); const started = scope;
    const valid = () => mounted.current && current.current.scope === started && current.current.active;
    try {
      if (sending) {
        const result = await api.send(prepared);
        if (valid()) { setPrepared(null); setConfirmed(false); setNotice(`${result.businessDate} 합계를 본사에서 받았습니다. 수신 버전 ${result.revision} · 같은 금액을 더하는 방식이 아닙니다.`); }
      } else {
        const result = await api.preview(date);
        if (valid()) { setPrepared(result); setConfirmed(false); }
      }
    } catch (failure) {
      if (valid()) {
        setError(failure.code === 'CASH_SUMMARY_SOURCE_MISMATCH'
          ? '본사 수납 합계는 기존 매장 PC에서 전달하고 있습니다. 이 PC의 장부로 기존 합계를 바꾸지 않았습니다. 이 PC 장부는 그대로 사용할 수 있습니다.'
          : failure.code === 'CASH_SUMMARY_STALE' ? '다른 전송으로 본사 합계가 바뀌었습니다. 합계를 다시 확인해주세요.' : failure.message || '연결 결과를 확인하지 못했습니다. 다시 확인해주세요.');
        // Reopen the durable outbox on the next preview; never invent a retry operation.
        setPrepared(null); setConfirmed(false);
      }
    } finally { running.current = false; if (mounted.current) setBusy(false); }
  };
  const summary = prepared?.request.summary, total = summary ? cashSummaryTotals(summary) : null;
  const previous = prepared?.previous ? cashSummaryTotals(prepared.previous.summary) : null;
  return <section className="cash-summary" aria-label="본사 수납 합계 전달" aria-busy={busy}>
    <h2>본사에 수납·환급 합계 전달</h2>
    <p>이 PC 장부의 선택일 전체 합계만 전달합니다. 고객별 기록·메모는 매장에 남습니다. 내부 판매 마감과 별도이며 카드 승인·환급은 실행하지 않습니다.</p>
    <div className="cash-summary-actions"><label>전달 날짜<input type="date" max={shopDateKey(new Date())} value={date} disabled={busy || !active} onChange={event => { setDate(event.target.value); setPrepared(null); setConfirmed(false); setNotice(''); setError(''); }} /></label>
      <button type="button" disabled={busy || !active || !date} onClick={() => work(false)}>{busy ? '연결 확인 중…' : '전달할 합계 확인'}</button></div>
    {busy && <p role="status">본사 연결과 처리 결과를 확인하고 있습니다…</p>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {prepared && active && <>
      <div className="cash-summary-table"><table className="data-table"><caption>{summary.businessDate} · 수납·환급 기록 날짜 기준</caption><thead><tr><th>수단</th><th>수납</th><th>환급</th><th>순수납</th></tr></thead>
        <tbody>{Object.entries(CASH_METHODS).map(([key, label]) => <tr key={key}><th>{label}</th><td>{formatWon(summary.methods[key].receipt)}<small>{summary.methods[key].receiptCount}건</small></td><td>{formatWon(summary.methods[key].refund)}<small>{summary.methods[key].refundCount}건</small></td><td>{signedCashWon(summary.methods[key].receipt - summary.methods[key].refund)}</td></tr>)}</tbody>
        <tfoot><tr><th>합계</th><td>{formatWon(total.receipt)}</td><td>{formatWon(total.refund)}</td><td>{signedCashWon(total.net)}</td></tr></tfoot></table></div>
      <p>{previous ? `${prepared.pending ? '이전 전송 준비 당시' : '본사 직전'} 수신분: 수납 ${formatWon(previous.receipt)} · 환급 ${formatWon(previous.refund)} · 버전 ${prepared.previous.revision}`
        : prepared.pending ? '전송 준비 당시에는 이 날짜의 본사 합계가 없었습니다. 현재 수신 여부는 재확인이 필요합니다.' : '이 날짜는 아직 본사에 수납 합계가 없습니다.'}</p>
      {prepared.localChanged && <p role="status">이전 전송 이후 장부가 바뀌었습니다. 먼저 위의 이전 요청 결과를 확인한 뒤 최신 합계를 다시 전달해주세요.</p>}
      {prepared.unchanged ? <p role="status">본사에 받은 합계와 같습니다. 다시 전달할 필요가 없습니다.</p> : <>
        {!prepared.pending && <label className="cash-summary-confirm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />이 날짜의 매장 전체 합계를 확인했습니다. 본사에 기존 합계가 있으면 위 내용으로 갱신합니다.</label>}
        {prepared.pending && <p role="status">처리 결과를 확인하지 못한 요청이 남아 있습니다. 같은 요청으로 결과를 확인하며 중복 합산하지 않습니다.</p>}
        <button type="button" className="primary-button" disabled={busy || !prepared.pending && !confirmed} onClick={() => work(true)}>{prepared.pending ? '이전 전송 결과 확인' : '본사에 합계 전달'}</button>
      </>}
    </>}
    <small>이전에 보낸 날짜의 기록을 정정한 경우 해당 날짜를 다시 확인해 전달해주세요. 순수납은 수납 − 환급이며, 결제 수수료를 뺀 입금액과는 다릅니다.</small>
  </section>;
}
