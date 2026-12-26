import { useEffect, useRef, useState } from 'react';
import { buildTossReceiptComparison } from './domain/tossReceiptComparison.js';
import { CASH_METHODS } from './domain/cashLedger.js';
import { formatWon } from './money.js';
import './tossReceiptComparison.css';

const labels = { AMOUNT_MATCHED: '승인 금액 일치', UNLINKED: '장부 연결 없음', MANUAL_CANDIDATE: '수동 기록 후보',
  LEDGER_CHANGED: '장부 정정·차이 확인', REFUND_REVIEW: '환급 기록 확인', CANCELLATION_UNCONFIRMED: '취소액 확인 대기', SOURCE_REVIEW: '원내역 확인 필요' };
const reasons = { CHANGED_PAYMENT: '승인 내용이 바뀌어 이전 확인값을 표시합니다.', UNKNOWN_TIMEZONE: '거래 시각의 시간대가 확인되지 않았습니다.',
  UNSUPPORTED_METHOD: '수납 수단 확인이 필요합니다.', ZERO_AMOUNT: '0원 결제 확인이 필요합니다.', MISSING_APPROVAL: '승인 정보 확인이 필요합니다.',
  INVALID_TIME_ORDER: '거래 시각의 순서가 맞지 않습니다.', MISSING_CANCELLATION: '취소 시각이 확인되지 않았습니다.', STATE_CONFLICT: '승인·취소 상태가 맞지 않습니다.' };
const won = value => value == null ? '—' : value < 0 ? `−${formatWon(-value)}` : formatWon(value);
const time = value => value && /(?:Z|[+-]\d\d:\d\d)$/.test(value)
  ? new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) : '시각 확인 필요';

// Receives a read capability only. No sync/import/apply/save API is passed in.
export function TossReceiptComparison({ read, actor, active = true, onBusyChange }) {
  const scope = JSON.stringify([actor.id, actor.storeId, actor.authGrantId]);
  const [report, setReport] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [filter, setFilter] = useState('all'), [page, setPage] = useState(0);
  const latest = useRef(), pending = useRef(null), mounted = useRef(false);
  latest.current = { scope, active, read, onBusyChange };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; latest.current.onBusyChange?.(false); }; }, []);
  async function load() {
    if (!latest.current.active || pending.current?.scope === scope) return;
    const token = { scope }; pending.current = token; setBusy(true); setError(''); latest.current.onBusyChange?.(true);
    const valid = () => mounted.current && latest.current.active && latest.current.scope === scope && pending.current === token;
    try {
      const source = await latest.current.read();
      if (!valid()) return;
      const data = buildTossReceiptComparison({ ...source, storeId: actor.storeId });
      setReport({ scope, data }); setPage(0);
    } catch (failure) {
      if (valid()) setError(/^(HQ_|TOSS_)/.test(failure.message ?? '')
        ? '대조 자료를 읽지 못했습니다. 기존 자료는 유지합니다.' : failure.message || '대조 자료를 읽지 못했습니다.');
    } finally {
      if (pending.current === token) pending.current = null;
      if (mounted.current && latest.current.scope === scope) { setBusy(false); latest.current.onBusyChange?.(false); }
    }
  }
  useEffect(() => { setReport(null); setError(''); setPage(0); if (active) void load(); }, [scope, active]);
  const data = active && report?.scope === scope ? report.data : null;
  const rows = data?.rows.filter(row => filter === 'all' || row.status !== 'AMOUNT_MATCHED') ?? [];
  const pages = Math.max(1, Math.ceil(rows.length / 30)), currentPage = Math.min(page, pages - 1);
  return <section className="toss-comparison" aria-label="토스 내역 대조" aria-busy={busy}>
    <div className="toss-comparison-tools"><h2>토스 내역 대조 <small>읽기 전용</small></h2>
      <button type="button" disabled={!active || busy} onClick={load}>PC 보관 자료 다시 대조</button>
      <label>표시<select disabled={!active || busy} value={filter} onChange={event => { setFilter(event.target.value); setPage(0); }}><option value="all">전체 내역</option><option value="review">확인할 내역만</option></select></label></div>
    <p>PC 보관본과 기존 장부를 비교합니다. 장부를 수정하지 않으며, 토스 취소액은 확인 대기 상태입니다.</p>
    <details className="toss-comparison-note"><summary>대조 기준·취소 안내</summary><p>이 화면은 수신 목록에 있는 거래만 비교합니다. 전체 매장의 일별 정산·판매액·카드사 입금액과 구분하며, 본사 합계를 변경하지 않습니다. 취소액과 부분 취소 방식은 토스 확인 전까지 계산하지 않습니다.</p></details>
    <div className="toss-comparison-feedback">{busy && <p role="status">PC 보관 자료를 읽어 대조하고 있습니다…</p>}
      {error && <p role="alert">{error} {data ? '아래는 마지막으로 확인한 자료입니다. 최신 대조 완료로 처리하지 않습니다.' : '확인하지 못한 금액을 0원으로 표시하지 않습니다.'}</p>}</div>
    {data && <>
      <p className="toss-comparison-note">토스 수신 기준: {data.lastSyncedAt ? time(data.lastSyncedAt) : '아직 수신하지 않음'} · PC 보관본 {data.version}
        {data.merchantId && ` · 토스 매장 ${data.merchantId}`}</p>
      {!data.configured && <p>{data.rows.length ? '현재 토스 연결은 꺼져 있습니다. 이전에 수신해 보관한 자료를 대조합니다.' : '이 PC에 보관된 연결 내역이 없습니다. 실제 매장 연결은 별도 확인 후 진행합니다.'}</p>}
      <dl className="toss-comparison-totals"><div><dt>수신 목록</dt><dd>{data.totals.count}건</dd></div><div><dt>승인 금액 일치</dt><dd>{data.totals.amountMatched}건</dd></div><div><dt>확인할 내역</dt><dd>{data.totals.review}건</dd></div>
        <div><dt>연결된 장부 수납</dt><dd>{won(data.totals.linkedReceipt)}</dd></div><div><dt>연결된 장부 환급</dt><dd>{won(data.totals.linkedRefund)}</dd></div></dl>
      <p className="toss-comparison-note">토스 표시 승인액 합계 {won(data.totals.sourceAmount)}{data.totals.sourceExcluded > 0 && ` · 원내역 확인 ${data.totals.sourceExcluded}건 제외`}
        {' · '}연결되지 않은 장부 수납 {data.totals.unlinkedReceipts}건. 같은 금액의 수동 기록도 자동 연결하지 않습니다.</p>
      <div className="toss-comparison-table" tabIndex={0} role="region" aria-label="대조 표 가로·세로 스크롤"><table><caption>수신 목록과 기존 장부 비교 · 금액은 원</caption><thead><tr><th>결제·승인 시각</th><th>토스 표시 승인액</th><th>장부 수납</th><th>승인액 차이</th><th>장부 환급</th><th>확인 상태</th></tr></thead><tbody>
        {rows.slice(currentPage * 30, (currentPage + 1) * 30).map(row => <tr key={row.key}>
          <td>{row.paymentId}<small>{time(row.approvedAt)} · {CASH_METHODS[row.method] ?? '수단 확인'}</small></td><td>{won(row.amount)}<small>{row.state === 'CANCELLED' ? '취소 있음 · 취소액 미확인' : '승인 내역'}</small></td>
          <td>{won(row.cashReceipt)}</td><td>{won(row.approvalDifference)}</td><td>{won(row.cashRefund)}{row.refundMethods.length > 0 && <small>{row.refundMethods.map(method => CASH_METHODS[method]).join(' · ')}</small>}</td>
          <td><strong>{labels[row.status]}</strong>{row.candidates > 0 && <small>같은 날짜·금액·수단 {row.candidates}건 · 확인 전 연결하지 않음</small>}
            {row.reviewReason && <small>{reasons[row.reviewReason] ?? '내용 확인 전 합계에서 제외합니다.'}</small>}
            {row.state === 'CANCELLED' && <small>취소 시각 {time(row.cancelledAt)} · 장부 환급액으로 토스 취소액을 추정하지 않음</small>}</td>
        </tr>)}</tbody></table></div>
      {!rows.length && <p>{data.rows.length ? '이 목록에는 따로 확인할 내역이 없습니다.' : '대조할 수신 내역이 없습니다. 실제 거래가 0건이라는 뜻은 아닙니다.'}</p>}
      {pages > 1 && <div className="toss-comparison-pages"><button disabled={busy || currentPage === 0} onClick={() => setPage(currentPage - 1)}>이전</button><span>{currentPage + 1} / {pages}</span><button disabled={busy || currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>다음</button></div>}
    </>}
  </section>;
}
