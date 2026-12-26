import { useEffect, useRef, useState } from 'react';
import { canonicalizeJson } from './domain/deviceSync.js';
import { headquartersCashSummaryView } from './domain/headquartersCashSummaryView.js';
import { CASH_METHODS } from './domain/cashLedger.js';
import { formatWon } from './money.js';
import { shopDateKey } from './shopDate.js';
import './cashSummary.css';

const money = value => value == null ? '미수신' : value < 0 ? `−${formatWon(-value)}` : formatWon(value);
const period = month => {
  const [year, part] = month.split('-').map(Number), last = new Date(Date.UTC(year, part, 0)).toISOString().slice(0, 10), today = shopDateKey(new Date());
  return { from: `${month}-01`, to: month === today.slice(0, 7) ? today : last };
};
export function HeadquartersCashSummaries({ api, actor, month, businessBinding, dailyCloses = [], disabled = false }) {
  const defaults = period(month), [range, setRange] = useState(defaults), [result, setResult] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const current = useRef(), running = useRef(false), mounted = useRef(false);
  const scope = canonicalizeJson([actor?.id, actor?.storeId, actor?.authGrantId, businessBinding, month]);
  current.current = { scope, disabled, api };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { setRange(period(month)); setResult(null); setError(''); }, [scope]);
  const load = async () => {
    if (running.current || disabled || !businessBinding) return;
    running.current = true; setBusy(true); setResult(null); setError(''); const started = scope;
    const valid = () => mounted.current && current.current.scope === started && !current.current.disabled;
    try {
      const value = await api.load({ ...range });
      if (canonicalizeJson(value.businessBinding) !== canonicalizeJson(businessBinding)) throw new Error('본사 연결이 바뀌었습니다. 다시 확인해주세요.');
      if (valid()) setResult({ ...value, viewScope: started });
    } catch (failure) { if (valid()) setError(failure.message || '수납 합계를 확인하지 못했습니다.'); }
    finally { running.current = false; if (mounted.current) setBusy(false); }
  };
  const visibleResult = result?.viewScope === scope && !disabled ? result : null;
  let rows = [], viewError = '';
  if (visibleResult) try { rows = headquartersCashSummaryView(visibleResult, dailyCloses); } catch { viewError = '받은 판매·수납 자료를 확인하지 못했습니다. 원래 마감 자료를 다시 확인해주세요.'; }
  return <section className="settings-card cash-summary" aria-label="매장별 판매·수납 합계" aria-busy={busy}>
    <header className="business-heading"><h2>매장별 판매·수납 합계</h2></header>
    <p>내부 판매는 이 PC가 받은 판매 마감, 수납·환급은 매장 장부에서 따로 전달한 합계입니다. 수신한 날짜만 합산하며 미수신 날짜를 0원으로 계산하지 않습니다.</p>
    <div className="cash-summary-actions"><label>시작일<input type="date" value={range.from} disabled={busy || disabled} onChange={event => { setRange({ ...range, from: event.target.value }); setResult(null); }} /></label><label>종료일<input type="date" value={range.to} disabled={busy || disabled} onChange={event => { setRange({ ...range, to: event.target.value }); setResult(null); }} /></label>
      <button type="button" disabled={busy || disabled || !businessBinding || !range.from || !range.to || range.from > range.to} onClick={load}>{busy ? '수납 합계 조회 중…' : '수납 합계 조회'}</button></div>
    <small>한 번에 최대 31일을 조회합니다. 판매 마감의 최신 자료는 기존 ‘마감 받기’에서 확인합니다.</small>
    {!businessBinding && <p role="status">본사 연결을 확인한 뒤 조회할 수 있습니다.</p>}
    {busy && <p role="status">현재 본사에 허용된 매장의 합계를 확인하고 있습니다…</p>}
    {(error || viewError) && <p role="alert">{error || viewError}</p>}
    {visibleResult && !viewError && <>
      <div className="cash-summary-table"><table className="data-table"><caption>{visibleResult.from} ~ {visibleResult.to} · 각 항목의 수신분 합계</caption><thead><tr><th>매장</th><th>내부 판매액</th><th>실제 수납액</th><th>환급액</th><th>순수납</th><th>수납 수신 상태</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}>
        <th>{row.name}</th><td>{money(row.saleAmount)}<small>판매 마감 {row.saleDays}/{row.expectedDays}일</small></td><td>{row.state === 'unavailable' ? '확인 불가' : money(row.total?.receipt)}</td><td>{row.state === 'unavailable' ? '확인 불가' : money(row.total?.refund)}</td><td>{row.state === 'unavailable' ? '확인 불가' : money(row.total?.net)}</td>
        <td>{row.state === 'unavailable' ? '조회 실패' : row.receivedDays === 0 ? '미수신' : `${row.receivedDays}/${row.expectedDays}일 수신`}{row.message && <small>{row.message}</small>}</td>
      </tr>)}</tbody></table></div>
      {!rows.length && <p>현재 본사 계정에 연결된 매장이 없습니다.</p>}
      {rows.filter(row => row.days.length).map(row => <details key={row.id}><summary>{row.name} · 날짜·결제수단별 상세</summary><div className="cash-summary-table"><table className="data-table"><thead><tr><th>날짜</th><th>수단</th><th>수납</th><th>환급</th><th>순수납</th><th>수신</th></tr></thead><tbody>{row.days.flatMap(day => Object.entries(CASH_METHODS).map(([key, label]) => <tr key={`${day.businessDate}:${key}`}><th>{day.businessDate}</th><td>{label}</td><td>{formatWon(day.summary.methods[key].receipt)}</td><td>{formatWon(day.summary.methods[key].refund)}</td><td>{money(day.summary.methods[key].receipt - day.summary.methods[key].refund)}</td><td>버전 {day.revision}<small>{new Date(day.receivedAt).toLocaleString('ko-KR')}</small></td></tr>))}</tbody></table></div></details>)}
      <small>조회 {new Date(visibleResult.checkedAt).toLocaleString('ko-KR')} · 장부 정정 후에는 매장에서 해당 날짜 합계를 다시 전달해야 반영됩니다.</small>
    </>}
    <p>판매일과 수납·환급 기록일은 다를 수 있습니다. 판매액과 순수납의 차이를 미수금으로 보지 않으며, 순수납은 수수료 차감 후 은행 입금액이 아닙니다.</p>
  </section>;
}
