import { useEffect, useRef, useState } from 'react';
import { buildTossLiveComparison, tossLiveComparisonRange } from './domain/tossLiveComparison.js';
import { shopDateKey } from './shopDate.js';
import { formatWon } from './money.js';
import './tossReceiptComparison.css';
import './tossLiveComparison.css';
import { TossLiveHistoryPanel } from './TossLiveHistoryPanel.jsx';

const methods = { CARD: '카드', CASH: '현금', ACCOUNT_TRANSFER: '계좌이체', PREPAID_VALUE: '선불', BARCODE: '바코드', EXTERNAL: '외부 수단', UNDEFINED: '수단 확인 필요' };
const time = value => value && /(?:Z|[+-]\d\d:\d\d)$/.test(value)
  ? new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) : '시각 확인 필요';

export function TossLiveComparison({ api, actor, customers = [], visits = [], cashEntries = [], active = true, onBusyChange, onLedgerChanged, onOpenSettlement }) {
  const [view, setView] = useState(api.history ? 'history' : 'period');
  const [working, setWorking] = useState(false);
  const changeBusy = value => { setWorking(value); onBusyChange?.(value); };
  return <div>
    {api.history && <div className="toss-comparison-pages" aria-label="토스 내역 보기 방식">
      <button disabled={working} aria-pressed={view === 'history'} onClick={() => setView('history')}>누적 내역·이어받기</button>
      <button disabled={working} aria-pressed={view === 'period'} onClick={() => setView('period')}>선택 기간 다시 조회</button>
    </div>}
    {view === 'history' && api.history ? <TossLiveHistoryPanel api={api.history} actor={actor} customers={customers} visits={visits} cashEntries={cashEntries} active={active} onBusyChange={changeBusy} onLedgerChanged={onLedgerChanged} onOpenSettlement={onOpenSettlement} />
      : <TossLivePeriodComparison api={api} actor={actor} active={active} onBusyChange={changeBusy} />}
  </div>;
}

function TossLivePeriodComparison({ api, actor, active = true, onBusyChange }) {
  const actorScope = JSON.stringify([actor.id, actor.storeId, actor.authGrantId]);
  const [identityRevision, setIdentityRevision] = useState(0);
  const scope = JSON.stringify([actorScope, identityRevision]);
  const [day, setDay] = useState(() => shopDateKey(new Date()));
  const [start, setStart] = useState('00:00'), [end, setEnd] = useState('24:00');
  const [report, setReport] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [page, setPage] = useState(0), current = useRef(), pending = useRef(null), mounted = useRef(false);
  current.current = { scope, api, active, onBusyChange };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; current.current.onBusyChange?.(false); }; }, []);
  useEffect(() => {
    const changed = () => {
      pending.current = null; setReport(null); setBusy(false); setPage(0);
      setError('본사 연결이 바뀌었습니다. 연결을 마친 뒤 PC 보관본을 다시 열어주세요.');
      current.current.onBusyChange?.(false); setIdentityRevision(value => value + 1);
    };
    window.addEventListener('bc-business-identity-changed', changed);
    return () => window.removeEventListener('bc-business-identity-changed', changed);
  }, []);
  async function load(refresh = false) {
    if (!current.current.active || pending.current?.scope === scope) return;
    const token = { scope }; pending.current = token; setBusy(true); setError(''); current.current.onBusyChange?.(true);
    const valid = () => mounted.current && current.current.active && current.current.scope === scope && pending.current === token;
    try {
      const result = refresh ? await current.current.api.sync({ refresh: true, ...tossLiveComparisonRange(day, start, end) }) : await current.current.api.load();
      if (!valid()) return;
      const data = buildTossLiveComparison({ comparison: result.comparison, storeId: actor.storeId });
      setReport({ scope, data }); setPage(0);
    } catch (failure) {
      if (valid()) {
        const code = failure.code ?? failure.message ?? '';
        setError(code === 'TOSS_COMPARISON_LIMIT_EXCEEDED' ? '조회 내역이 한 번에 받을 수 있는 한도를 넘었습니다. 시작·종료 시각을 좁혀 다시 조회해주세요.'
          : code === 'TOSS_COMPARISON_TIMEOUT' ? '조회 응답 시간이 초과됐습니다. 시간대를 좁혀 다시 조회해주세요.'
          : /^(HQ_|TOSS_)/.test(code) ? '실제 토스 조회를 완료하지 못했습니다. 연결 상태와 조회 날짜·시각을 확인한 뒤 다시 시도해주세요.'
          : failure.message || '토스 내역을 확인하지 못했습니다.');
      }
    } finally {
      if (pending.current === token) pending.current = null;
      if (mounted.current && current.current.scope === scope) { setBusy(false); current.current.onBusyChange?.(false); }
    }
  }
  useEffect(() => { setReport(null); setError(''); setPage(0); setDay(shopDateKey(new Date())); setStart('00:00'); setEnd('24:00'); }, [actorScope]);
  // Identity changes hide the old report immediately. Do not auto-read while
  // the account transition is still running; an explicit later read gets the
  // native authority for the newly selected connection.
  useEffect(() => { if (active) void load(); }, [actorScope, active]);
  const data = active && report?.scope === scope ? report.data : null;
  const pages = Math.max(1, Math.ceil((data?.payments.length ?? 0) / 30)), currentPage = Math.min(page, pages - 1);
  return <section className="toss-comparison toss-live-comparison" aria-label="토스 실제 내역 대조" aria-busy={busy}>
    <div className="toss-comparison-tools"><h2>토스 실제 내역 대조 <small>읽기 전용</small></h2>
      <label>결제 내역 변경일<input type="date" disabled={!active || busy} value={day} onInput={event => setDay(event.currentTarget.value)} onChange={event => setDay(event.target.value)} /></label>
      <label>시작 시각<input type="time" step="60" disabled={!active || busy} value={start} onInput={event => setStart(event.currentTarget.value)} onChange={event => setStart(event.target.value)} /></label>
      <label>종료 시각<input type="text" className="toss-live-end-time" placeholder="24:00" aria-description="시:분 형식. 다음 날 0시는 24:00으로 입력하세요." disabled={!active || busy} value={end} maxLength={5} onChange={event => setEnd(event.target.value)} /></label>
      <button type="button" disabled={!active || busy || !day} onClick={() => load(true)}>토스 실제 내역 조회</button>
      <button type="button" disabled={!active || busy} onClick={() => load()}>PC 보관본 다시 열기</button></div>
    <p>토스에서 결제 내역이 마지막으로 바뀐 기간을 조회합니다. 어제 승인한 거래를 오늘 취소하면 오늘 조회에 포함될 수 있으며, 같은 주문의 다른 결제도 함께 표시됩니다. 당일 매출 합계와는 다릅니다. 이전 기간을 다시 조회하면 누적 내역에도 반영됩니다.</p>
    <details className="toss-comparison-note"><summary>부분 취소·수납 대조 안내</summary><p>표시 금액은 토스가 반환한 결제 금액이며 취소 금액이나 순수납액으로 계산하지 않습니다. 부분 취소액은 POS 원내역에서 확인하세요. 확인한 수납·환급 합계는 ‘일일 수납 대조’에서 별도로 비교할 수 있습니다. 토스 조회 내역과 장부는 별도로 보관하며, 조회만으로 본사 합계가 바뀌지 않습니다.</p></details>
    <div className="toss-comparison-feedback">{busy && <p role="status">토스 내역을 확인하고 있습니다…</p>}
      {error && <p role="alert">{error} {data ? '아래는 마지막으로 확인한 보관본입니다.' : '확인하지 못한 내역을 0건으로 처리하지 않습니다.'}</p>}</div>
    {data && <><p className="toss-comparison-note">{data.lastSyncedAt ? `마지막 수신 ${time(data.lastSyncedAt)}` : '아직 실제 내역을 조회하지 않았습니다.'}
      {data.merchantId && ` · 토스 매장 ${data.merchantId}`}{data.from && ` · 조회 범위 ${time(data.from)} ~ ${time(data.to)} (종료 시각 미포함)`}</p>
      {!data.configured && <p>{data.lastSyncedAt ? '현재 연결은 꺼져 있습니다. 이전 보관본을 표시합니다.' : '이 매장의 실제 토스 연결이 아직 준비되지 않았습니다.'}</p>}
      {data.lastSyncedAt && <><dl className="toss-comparison-totals"><div><dt>수신 목록</dt><dd>{data.totals.count}건</dd></div><div><dt>승인 상태</dt><dd>{data.totals.approved}건</dd></div><div><dt>취소 상태</dt><dd>{data.totals.cancelled}건</dd></div><div><dt>토스 취소액·순수납</dt><dd>미확인</dd></div></dl>
        <div className="toss-comparison-table" role="region" aria-label="실제 토스 내역 표 스크롤" tabIndex={0}><table><caption>실제 매장 조회 보관본 · 장부와 별도 보관</caption><thead><tr><th>결제 번호</th><th>상태</th><th>토스 표시 결제금액</th><th>결제수단</th><th>승인 시각</th><th>취소 시각</th></tr></thead><tbody>
          {data.payments.slice(currentPage * 30, (currentPage + 1) * 30).map(payment => <tr key={payment.id}><td>{payment.id}<small>주문 {payment.orderId}</small></td>
            <td>{payment.state === 'CANCELLED' ? '취소 있음 · 취소액 미확인' : '승인'}</td><td>{formatWon(payment.amount)}</td><td>{methods[payment.sourceType]}</td><td>{time(payment.approvedAt)}</td><td>{payment.cancelledAt ? time(payment.cancelledAt) : '—'}</td></tr>)}</tbody></table></div>
        {!data.payments.length && <p>이 조회 범위에서 받은 내역이 없습니다. 매장 전체 거래가 없다는 뜻은 아닙니다.</p>}
        {pages > 1 && <div className="toss-comparison-pages"><button disabled={busy || currentPage === 0} onClick={() => setPage(currentPage - 1)}>이전</button><span>{currentPage + 1} / {pages}</span><button disabled={busy || currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>다음</button></div>}</>}
    </>}
  </section>;
}
