import { useEffect, useRef, useState } from 'react';
import { validateTossLiveHistory } from './domain/tossLiveHistory.js';
import { formatWon } from './money.js';
import { customerIdentityLabel, matchesCustomerIdentity } from './domain/customerIdentityLabel.js';
import { isCustomerListArchived } from './domain/customerListArchive.js';
import { activeCashEntries } from './domain/cashLedger.js';
import { buildTossReceiptWorklist, TOSS_WORK_FILTERS } from './domain/tossReceiptWorklist.js';

const methods = { CARD: '카드', CASH: '현금', ACCOUNT_TRANSFER: '계좌이체', PREPAID_VALUE: '선불', BARCODE: '바코드', EXTERNAL: '외부 수단', UNDEFINED: '수단 확인 필요' };
const time = value => value && /(?:Z|[+-]\d\d:\d\d)$/.test(value)
  ? new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) : '시각 확인 필요';
function failureMessage(error) {
  if (/STALE_PAGE|TOSS_HISTORY_STALE/.test(error.code ?? '')) return '조회 중 새 내역이 반영됐습니다. 누적 목록을 처음부터 다시 열어주세요.';
  if (/CONFIGURATION_REQUIRED/.test(error.code ?? '')) return '이 매장의 토스 연결이 아직 준비되지 않았습니다.';
  if (/LIMIT_EXCEEDED|TIMEOUT/.test(error.code ?? '')) return '이번 구간의 조회를 마치지 못했습니다. 완료한 위치는 유지하며 다음 이어받기에서 다시 확인합니다.';
  return /^(HQ_|TOSS_)/.test(error.code ?? '') ? '누적 조회를 완료하지 못했습니다. 연결을 확인한 뒤 다시 열어주세요.'
    : error.message || '누적 조회를 완료하지 못했습니다.';
}

export function TossLiveHistoryPanel({ api, actor, customers = [], visits = [], cashEntries = [], active = true, onBusyChange, onLedgerChanged, onOpenSettlement }) {
  const actorScope = JSON.stringify([actor.id, actor.storeId, actor.authGrantId]);
  const [identityRevision, setIdentityRevision] = useState(0), [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [automatic, setAutomatic] = useState(false);
  const [links, setLinks] = useState([]), [review, setReview] = useState(null), [notice, setNotice] = useState('');
  const [workFilter, setWorkFilter] = useState('all'), [workQuery, setWorkQuery] = useState('');
  const scope = `${actorScope}:${identityRevision}`, current = useRef(), pending = useRef(null), mounted = useRef(false);
  current.current = { api, active, scope, onBusyChange, onLedgerChanged, review };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; current.current.onBusyChange?.(false); }; }, []);
  useEffect(() => {
    const changed = () => {
      pending.current = null; setReport(null); setLinks([]); setReview(null); setNotice(''); setBusy(false); setAutomatic(false); setIdentityRevision(value => value + 1);
      current.current.onBusyChange?.(false); setError('본사 연결이 바뀌었습니다. 새 연결에서 누적 목록을 다시 열어주세요.');
    };
    window.addEventListener('bc-business-identity-changed', changed);
    return () => window.removeEventListener('bc-business-identity-changed', changed);
  }, []);
  async function load(kind = 'local', page = {}) {
    if (!current.current.active || pending.current || current.current.review) return;
    const token = { scope }; pending.current = token; setBusy(true); setError(''); current.current.onBusyChange?.(true);
    const valid = () => mounted.current && current.current.active && current.current.scope === scope && pending.current === token;
    try {
      const result = kind === 'local' ? await current.current.api.load(page)
        : await current.current.api.sync(kind === 'sync' ? { sync: true } : page);
      if (!valid()) return;
      const data = result.history;
      if (data) { const { connectionAvailable, ...raw } = data; validateTossLiveHistory(raw); }
      setReport({ scope, data }); setLinks(result.links ?? []);
    } catch (failure) { if (valid()) { setError(failureMessage(failure)); setAutomatic(false); } }
    finally {
      if (pending.current === token) pending.current = null;
      if (mounted.current && current.current.scope === scope) { setBusy(false); current.current.onBusyChange?.(false); }
    }
  }
  useEffect(() => { setReport(null); setLinks([]); setReview(null); setNotice(''); setError(''); setAutomatic(false); }, [actorScope]);
  useEffect(() => { setWorkFilter('all'); setWorkQuery(''); }, [scope]);
  useEffect(() => { if (active) void load(); }, [actorScope, active]);
  const data = active && report?.scope === scope ? report.data : null;
  const worklist = buildTossReceiptWorklist(data?.payments ?? [], links, { filter: workFilter, query: workQuery });
  // Never poll from login or another screen. Each completion schedules at most one next read.
  useEffect(() => {
    if (!active || !automatic || busy || review || !data?.configured || data.connectionAvailable === false) return;
    const timer = setTimeout(() => void load('sync'), data.syncPending ? 5000 : 60000);
    return () => clearTimeout(timer);
  }, [active, automatic, busy, review, scope, data]);
  const locked = !active || busy || !!review;
  const canRecord = payment => payment.state === 'APPROVED' && !payment.cancelledAt && payment.amount > 0
    && ['CARD', 'CASH', 'ACCOUNT_TRANSFER'].includes(payment.sourceType) && /(?:Z|[+-]\d\d:\d\d)$/.test(payment.approvedAt ?? '');
  const linkFor = payment => links.find(link => link.paymentId === payment.id && link.merchantId === payment.merchantId);
  function openReview(payment) {
    if (locked || error || !api.post || !data?.configured || data.connectionAvailable === false) return;
    const link = linkFor(payment);
    setAutomatic(false); setNotice(''); setError('');
    setReview({ payment, offset: data.offset, limit: data.limit, customerId: link?.customerId ?? '', visitId: link?.visitId ?? '',
      existingReceiptId: link?.existingReceiptId ?? '', query: '', confirmed: false, attempted: !!link });
    current.current.onBusyChange?.(true);
  }
  function closeReview() { if (!pending.current) { setReview(null); current.current.onBusyChange?.(false); } }
  async function record() {
    if (!active || pending.current || !review?.customerId || !review.confirmed) return;
    const token = { scope }; pending.current = token; setBusy(true); setError('');
    const input = { paymentId: review.payment.id, expectedPayment: review.payment, customerId: review.customerId,
      visitId: review.visitId || null, existingReceiptId: review.existingReceiptId || null,
      confirmed: true, offset: review.offset, limit: review.limit };
    setReview(value => ({ ...value, attempted: true }));
    const valid = () => mounted.current && current.current.active && current.current.scope === scope && pending.current === token;
    try {
      const result = await current.current.api.post(input);
      if (!valid()) return;
      setLinks(result.links ?? []); setReview(null); current.current.onLedgerChanged?.(result.entries);
      setNotice(result.notice || (result.added ? '고객의 수납 장부에 기록했습니다. 본사에는 합계 전달에서 보낼 수 있습니다.' : '이미 저장한 수납을 확인했습니다. 중복으로 기록하지 않았습니다.'));
    } catch (failure) {
      if (valid()) setError(failure.message || '저장 결과를 확인하지 못했습니다. 같은 고객·내역으로 결과를 다시 확인해주세요.');
    } finally {
      if (pending.current === token) pending.current = null;
      if (mounted.current && current.current.scope === scope) setBusy(false);
    }
  }
  const selectableCustomers = customers.filter(customer => customer.storeId === actor.storeId && !customer.deletedAt && !isCustomerListArchived(customer));
  const customerOptions = selectableCustomers.filter(customer => customer.id === review?.customerId || matchesCustomerIdentity(customer, review?.query));
  const visitOptions = visits.filter(visit => visit.storeId === actor.storeId && visit.customerId === review?.customerId && !visit.deletedAt);
  const approvedDate = review && new Date(Date.parse(review.payment.approvedAt) + 9 * 3600000).toISOString().slice(0, 10);
  const receiptOptions = review ? activeCashEntries(cashEntries).filter(entry => entry.storeId === actor.storeId && entry.customerId === review.customerId
    && entry.kind === 'receipt' && !entry.deletedAt && !entry.dataRequestRedacted && !entry.customerDataRequestRedacted
    && (entry.visitId ?? '') === review.visitId && entry.date === approvedDate && entry.amount === review.payment.amount
    && entry.method === ({ CARD: 'card', CASH: 'cash', ACCOUNT_TRANSFER: 'transfer' })[review.payment.sourceType]
    && !links.some(link => link.entryId === entry.id) && !activeCashEntries(cashEntries).some(row => row.kind === 'refund' && row.referenceId === entry.id)) : [];
  useEffect(() => { current.current.onBusyChange?.(busy || !!review); }, [busy, review, scope]);
  return <section className="toss-comparison toss-live-comparison" aria-label="토스 누적 내역" aria-busy={busy}>
    <div className="toss-comparison-tools"><h2>토스 누적 내역 <small>읽기 전용</small></h2>
      <button disabled={locked} onClick={() => load('remote')}>누적 목록 열기</button>
      <button disabled={locked} onClick={() => load('sync')}>새 내역 이어받기</button>
      <button disabled={locked} onClick={() => load('local')}>PC 보관 목록</button>
      <label><input type="checkbox" checked={automatic} disabled={locked || !data?.configured || data.connectionAvailable === false}
        onChange={event => setAutomatic(event.target.checked)} />이 화면에서 자동 확인</label>
    </div>
    <p>결제별로 받은 상태를 계속 보관합니다. 최초 이어받기는 시작한 날부터이며, 이전 날짜는 ‘선택 기간 다시 조회’로 가져오세요. 새로 받은 내역이 0건이어도 기존 목록은 유지됩니다.</p>
    <details className="toss-comparison-note"><summary>조회 기준·취소 금액 안내</summary>
      <p>조회 기간은 토스 결제 내역의 최종 변경 시각 기준입니다. 과거 승인이 나중에 취소되면 다시 받아 같은 결제 상태를 갱신합니다. 취소액·순수납은 추정하지 않습니다. 수납 장부와 판매액은 별도이며 이 목록만으로 합계를 바꾸지 않습니다.</p>
      <p>자동 확인은 이 화면이 열려 있을 때만 약 1분 간격으로 실행됩니다. 밀린 구간은 차례로 이어받으며 오류가 나면 자동 확인을 멈추고 마지막 보관본을 유지합니다. POS 반영 지연이 의심되면 해당 변경 기간을 다시 조회하세요.</p>
    </details>
    <div className="toss-comparison-feedback">{busy && <p role="status">{review ? '선택한 수납의 저장 결과를 확인하고 있습니다…' : '확인한 자료는 유지하며 토스 내역을 읽고 있습니다…'}</p>}
      {error && <p role="alert">{error} {review ? '고객과 원래 내역을 유지합니다.' : data ? '아래는 이전에 확인한 보관본입니다.' : '조회 실패를 거래 0건으로 표시하지 않습니다.'}</p>}
      {notice && <p role="status">{notice}</p>}</div>
    {review && <section className="toss-live-receipt-review" aria-label="토스 승인 수납 확인">
      <h3>승인 내역을 수납으로 기록</h3>
      <p>{review.payment.id} · {time(review.payment.approvedAt)} · {methods[review.payment.sourceType]} · <strong>{formatWon(review.payment.amount)}</strong></p>
      <label>고객 검색<input aria-label="수납 고객 검색" value={review.query} placeholder="이름·전화번호"
        disabled={busy || review.attempted} onChange={event => setReview(value => ({ ...value, query: event.target.value }))} /></label>
      <label>수납 고객<select aria-label="수납 고객" value={review.customerId} disabled={busy || review.attempted}
        onChange={event => setReview(value => ({ ...value, customerId: event.target.value, visitId: '', existingReceiptId: '', confirmed: false }))}>
        <option value="">고객 선택</option>{customerOptions.map(customer => <option key={customer.id} value={customer.id}>{customerIdentityLabel(customer)}</option>)}
        {review.customerId && !selectableCustomers.some(customer => customer.id === review.customerId) && <option value={review.customerId}>기존 연결 고객 · 상태 확인 필요</option>}
      </select></label>
      <label>연결 방문<select aria-label="수납 연결 방문" value={review.visitId} disabled={busy || review.attempted || !review.customerId}
        onChange={event => setReview(value => ({ ...value, visitId: event.target.value, existingReceiptId: '', confirmed: false }))}>
        <option value="">방문 연결 없이 기록</option>{visitOptions.map(visit => <option key={visit.id} value={visit.id}>
          {visit.date || '날짜 확인 필요'} · 방문번호 {visit.id}{visit.appointmentLink ? ' · 예약 연결됨' : ''}</option>)}
        {review.visitId && !visitOptions.some(visit => visit.id === review.visitId) && <option value={review.visitId}>기존 연결 방문 · 상태 확인 필요</option>}
      </select></label>
      <label>수납 처리<select aria-label="기존 수납 연결" value={review.existingReceiptId} disabled={busy || review.attempted || !review.customerId}
        onChange={event => setReview(value => ({ ...value, existingReceiptId: event.target.value, confirmed: false }))}>
        <option value="">새 수납 1건 기록</option>{receiptOptions.map(entry => <option key={entry.id} value={entry.id}>
          기존 수납 연결 · {entry.date} · {formatWon(entry.amount)} · {entry.id}</option>)}
        {review.existingReceiptId && !receiptOptions.some(entry => entry.id === review.existingReceiptId) && <option value={review.existingReceiptId}>확인한 기존 수납 · {review.existingReceiptId}</option>}
      </select></label>
      <p>이름과 전화번호를 확인해 고객을 선택해 주세요. 같은 연락처를 쓰는 가족은 고객 이력을 확인한 뒤 연결해 주세요.</p>
      <label><input type="checkbox" checked={review.confirmed} disabled={busy || !review.customerId}
        onChange={event => setReview(value => ({ ...value, confirmed: event.target.checked }))} />토스 POS에서 고객·실제 받은 금액·취소 여부와 기존 수납 기록을 대조했습니다.</label>
      <p>카드 결제는 실행하지 않습니다. 금액을 바꾸거나 환급·충전권을 자동 생성하지 않습니다. 저장 확인을 시작한 고객·방문·기존 수납과 내역은 고정합니다.</p>
      <div className="toss-comparison-pages"><button disabled={!active || busy || !review.customerId || !review.confirmed} onClick={record}>{review.attempted ? '같은 기록 결과 확인' : '확인한 수납 기록'}</button>
        <button disabled={busy} onClick={closeReview}>{review.attempted ? '닫기 · 확인 요청 보존' : '취소'}</button></div>
    </section>}
    {!data && !busy && !error && <p>이 PC에 보관한 누적 목록이 없습니다. ‘누적 목록 열기’로 서버 보관본을 열거나 ‘새 내역 이어받기’를 시작하세요.</p>}
    {data && <>
      {!data.configured || data.connectionAvailable === false ? <p>현재 토스 연결을 확인할 수 없습니다. 이전 보관본이 있으면 그대로 표시합니다.</p> : null}
      <p className="toss-comparison-note">{data.lastSyncedAt ? `마지막 수신 ${time(data.lastSyncedAt)}` : '아직 누적 내역을 수신하지 않았습니다.'}
        {data.coveredThrough ? ` · 이어받기 완료 구간 ${time(data.coverageFrom)} ~ ${time(data.coveredThrough)}` : ' · 자동 이어받기를 시작하기 전입니다.'}</p>
      {data.syncPending && <p role="status">아직 확인하지 않은 다음 구간이 있습니다. ‘새 내역 이어받기’로 계속하거나 자동 확인을 켜 두세요.</p>}
      <p><strong>보관한 결제 {data.totalCount}건</strong> · 현재 페이지 {data.payments.length}건 · 취소액·순수납 미확인</p>
      <nav className="toss-work-filters" aria-label="현재 페이지 처리 상태">
        {Object.entries(TOSS_WORK_FILTERS).map(([key, label]) => <button type="button" key={key} disabled={locked} aria-pressed={workFilter === key}
          onClick={() => setWorkFilter(key)}>{label} {worklist.counts[key]}건</button>)}
      </nav>
      <label className="toss-work-search">현재 페이지 검색<input type="search" value={workQuery} disabled={locked} placeholder="결제·주문·고객·방문 번호" onChange={event => setWorkQuery(event.target.value)} /></label>
      <p className="toss-comparison-note">위 분류·검색은 지금 연 페이지에만 적용됩니다. 다른 페이지와 미조회 기간은 포함하지 않습니다. 확인 필요 항목은 장부를 자동 수정하지 않습니다.</p>
      <div className="toss-comparison-table" role="region" aria-label="토스 누적 내역 표 스크롤" tabIndex={0}><table>
        <caption>수신한 결제의 최신 상태 · 일일 매출 합계 아님</caption>
        <thead><tr><th>결제 번호</th><th>상태</th><th>토스 표시 금액</th><th>수단</th><th>승인 시각</th><th>취소 시각</th>{api.post && <th>수납 장부·다음 처리</th>}</tr></thead>
        <tbody>{worklist.rows.map(({ payment, link, state, reason }) => <tr key={payment.id}><td>{payment.id}<small>주문 {payment.orderId}</small></td>
          <td>{payment.state === 'CANCELLED' ? '취소 있음 · 취소액 미확인' : '승인'}</td><td>{formatWon(payment.amount)}</td>
          <td>{methods[payment.sourceType]}</td><td>{time(payment.approvedAt)}</td><td>{payment.cancelledAt ? time(payment.cancelledAt) : '—'}</td>
          {api.post && <td>{linkFor(payment)?.state === 'posted' ? <span>기록됨{payment.state === 'CANCELLED' ? ' · 환급 대조 필요' : linkFor(payment).reviewRequired ? ' · 승인 변경 대조 필요' : ''}</span>
            : linkFor(payment)?.state === 'changed' ? <span>기존 장부 정정·정리 확인</span>
              : canRecord(payment) ? <button disabled={locked || !!error || !data.configured || data.connectionAvailable === false}
                aria-label={`${payment.id} 수납 확인`} onClick={() => openReview(payment)}>{linkFor(payment) ? '저장 결과 확인' : '고객 선택·수납 확인'}</button>
                : <span>직접 대조 필요</span>}
            <small>{reason}</small>
            {link && <small>{customerIdentityLabel(selectableCustomers.find(row => row.id === link.customerId) ?? { name: '기존 연결 고객' })}{link.visitId ? ' · 방문 연결됨' : ' · 방문 연결 없음'}</small>}
            {onOpenSettlement && link && ['posted', 'review'].includes(state) && selectableCustomers.some(row => row.id === link.customerId) && <button type="button" disabled={locked}
              onClick={() => onOpenSettlement(link.customerId, link.visitId)}>연결 고객 정산 열기</button>}
          </td>}</tr>)}</tbody>
      </table></div>
      {!data.payments.length && <p>{data.lastSyncedAt ? '지금까지 조회하여 보관한 결제가 없습니다. 아직 조회하지 않은 기간의 거래 유무는 알 수 없습니다.' : '아직 확인한 거래가 없습니다.'}</p>}
      {!!data.payments.length && !worklist.rows.length && <p>현재 페이지에 이 조건과 일치하는 내역이 없습니다. 전체 매장에 처리할 내역이 없다는 뜻은 아닙니다.</p>}
      {(data.offset > 0 || data.nextOffset !== null) && <div className="toss-comparison-pages">
        <button disabled={locked || data.offset === 0} onClick={() => load('remote', { offset: Math.max(0, data.offset - data.limit), limit: data.limit, expectedVersion: data.version })}>이전 페이지</button>
        <span>{Math.floor(data.offset / data.limit) + 1} / {Math.max(1, Math.ceil(data.totalCount / data.limit))}</span>
        <button disabled={locked || data.nextOffset === null} onClick={() => load('remote', { offset: data.nextOffset, limit: data.limit, expectedVersion: data.version })}>다음 페이지</button>
      </div>}
    </>}
  </section>;
}
