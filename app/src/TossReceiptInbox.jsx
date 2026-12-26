import { useEffect, useRef, useState } from 'react';
import { activeCashEntries, CASH_METHODS } from './domain/cashLedger.js';
import { planTossCashEntries } from './domain/tossPlaceReceipts.js';
import { isCustomerListArchived } from './domain/customerListArchive.js';
import { formatWon } from './money.js';
import { shopDateKey } from './shopDate.js';
import './tossReceiptInbox.css';

const methods = { CARD: 'card', CASH: 'cash', ACCOUNT_TRANSFER: 'transfer' };
const reviews = { CHANGED_PAYMENT: '승인 내용 변경', UNKNOWN_TIMEZONE: '시간대 확인', UNSUPPORTED_METHOD: '수납 수단 확인',
  ZERO_AMOUNT: '0원 결제 확인', MISSING_APPROVAL: '승인 결과 확인', INVALID_TIME_ORDER: '승인 시각 확인',
  MISSING_CANCELLATION: '취소 시각 확인', STATE_CONFLICT: '결제 상태 확인' };
const dateOf = value => value ? shopDateKey(new Date(value)) : '';
const hourText = hour => `${String(hour).padStart(2, '0')}:00`;
const requestErrors = {
  TOSS_RECEIPTS_CONFIGURATION_REQUIRED: '이 PC에 연결된 토스 매장이 없습니다. 매장 연결 설정을 확인해주세요.',
  TOSS_RECEIPTS_BUSY: '같은 매장의 토스 조회가 진행 중입니다. 잠시 후 서버 내역을 확인해주세요.',
  TOSS_RECEIPTS_TIMEOUT: '토스 조회가 제한 시간 안에 끝나지 않았습니다. 기존 내역은 유지합니다. 시간대를 나누어 다시 확인해주세요.',
  TOSS_RECEIPTS_LIMIT_EXCEEDED: '한 번에 확인할 양을 넘었습니다. 시간대를 나누어 조회해주세요. 계속 같으면 담당자에게 보관 한도 확인을 요청해주세요.',
  TOSS_RECEIPTS_PROVIDER_INVALID: '토스 응답의 금액·상태를 확인하지 못했습니다. 기존 내역을 유지합니다.',
  HQ_SUPABASE_COMMIT_UNCONFIRMED: '서버 저장 결과가 아직 확인되지 않았습니다. 서버 내역 확인을 눌러 결과를 먼저 확인해주세요.',
};
function stateOf(row, entries) {
  if (row.reviewReason) return reviews[row.reviewReason] ?? '내용 확인 필요';
  if (!row.customerId) return '고객 연결 필요';
  try {
    const commands = planTossCashEntries(row, { storeId: row.storeId, merchantId: row.merchantId, actorId: row.actorId, existingEntries: entries });
    return commands.length ? row.payment.state === 'CANCELLED' ? '취소 반영 필요' : '수납 반영 필요' : '장부 반영 완료';
  } catch { return '기존 장부 확인 필요'; }
}

export function TossReceiptInbox({ api, actor, customers, visits = [], active = true, onBusyChange, onLedgerChanged }) {
  const scope = JSON.stringify([actor.id, actor.storeId, actor.authGrantId]);
  const [inbox, setInbox] = useState(null), [entries, setEntries] = useState([]), [selected, setSelected] = useState('');
  const [customerId, setCustomerId] = useState(''), [visitId, setVisitId] = useState(''), [existingReceiptId, setExistingReceiptId] = useState('');
  const [day, setDay] = useState(() => shopDateKey(new Date())), [page, setPage] = useState(0);
  const [hour, setHour] = useState('day');
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const pending = useRef(false), current = useRef(), mounted = useRef(false);
  current.current = { scope, active, api, onLedgerChanged, onBusyChange };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; current.current.onBusyChange?.(false); }; }, []);
  async function work(label, run, success = '') {
    if (pending.current || !current.current.active) return;
    pending.current = true; const started = scope; setBusy(label); setError(''); setNotice(''); current.current.onBusyChange?.(true);
    const valid = () => mounted.current && current.current.active && current.current.scope === started;
    try {
      const result = await run();
      if (!valid()) return;
      setInbox(result.inbox); setEntries(result.entries); current.current.onLedgerChanged?.(result.entries);
      setNotice(result.inbox.configured === false && success ? '이 PC에 연결된 토스 매장이 없습니다. 매장 연결 설정을 확인해주세요.' : success);
    } catch (failure) { if (valid()) setError(requestErrors[failure.code] ?? (/^(HQ_|TOSS_)/.test(failure.message ?? '')
      ? '연결 상태를 확인하지 못했습니다. 기존 내역은 유지하며, 잠시 후 서버 내역을 다시 확인해주세요.'
      : failure.message || '결과를 확인하지 못했습니다. 기존 목록을 유지합니다.')); }
    finally { pending.current = false; if (mounted.current && current.current.scope === started) { setBusy(''); current.current.onBusyChange?.(false); } }
  }
  useEffect(() => { if (active) void work('PC에 보관한 내역을 확인하고 있습니다…', () => current.current.api.load()); }, [scope, active]);
  const rows = inbox?.rows ?? [], row = rows.find(item => item.key === selected);
  const localCustomers = customers.filter(item => item.storeId === actor.storeId && !item.deletedAt && !isCustomerListArchived(item));
  const customerName = id => localCustomers.find(item => item.id === id)?.name ?? '정리된 고객';
  const localVisits = visits.filter(item => item.storeId === actor.storeId && item.customerId === customerId && !item.deletedAt);
  const candidates = row && !row.reviewReason ? activeCashEntries(entries).filter(item => item.kind === 'receipt' && item.customerId === customerId
    && item.amount === row.payment.amount && item.method === methods[row.payment.sourceType] && item.date === dateOf(row.payment.approvedAt)
    && item.id !== `cash:${actor.storeId}:${row.receiptRequestId}`
    && !rows.some(other => other.key !== row.key && (other.existingReceiptId ?? `cash:${other.storeId}:${other.receiptRequestId}`) === item.id)) : [];
  const locked = !!busy || !active, pages = Math.max(1, Math.ceil(rows.length / 30));
  function choose(item) {
    if (locked) return;
    setSelected(item.key); setCustomerId(item.customerId ?? ''); setVisitId(item.visitId ?? ''); setExistingReceiptId(item.existingReceiptId ?? ''); setError(''); setNotice('');
  }
  function sync(refresh) {
    if (refresh && !/^\d{4}-\d\d-\d\d$/.test(day)) return;
    const start = hour === 'day' ? 0 : Number(hour), duration = hour === 'day' ? 24 : 1;
    const from = new Date(new Date(`${day}T00:00:00+09:00`).getTime() + start * 3600000), to = new Date(from.getTime() + duration * 3600000);
    void work(refresh ? '토스에서 선택 기간의 변경 내역을 받고 있습니다…' : '서버에 보관한 내역을 확인하고 있습니다…',
      () => api.sync(refresh ? { refresh: true, from: from.toISOString(), to: to.toISOString() } : {}), '수신 목록을 확인했습니다. 고객·방문을 확인한 뒤 장부에 반영해주세요.');
  }
  function apply() {
    if (!row || !customerId) return;
    const input = { key: row.key, customerId, visitId: visitId || null, existingReceiptId: existingReceiptId || null, expectedPayment: row.payment };
    void work('장부 반영 결과를 확인하고 있습니다…', () => api.apply(input), '장부 반영을 확인했습니다. 같은 결제의 수납·환급을 다시 추가하지 않습니다.');
  }
  return <section className="toss-receipts" aria-label="토스 수납 도착함" aria-busy={!!busy}>
    <div className="toss-receipts-tools"><button disabled={locked} onClick={() => work('PC에 보관한 내역을 확인하고 있습니다…', () => api.load())}>PC 저장 내역</button>
      <button disabled={locked} onClick={() => sync(false)}>서버 내역 확인</button>
      <label>조회 날짜<input type="date" value={day} max={shopDateKey(new Date())} disabled={locked} onChange={event => setDay(event.target.value)} /></label>
      <label>시간대<select value={hour} disabled={locked} onChange={event => setHour(event.target.value)}><option value="day">하루 전체</option>{Array.from({ length: 24 }, (_, value) => <option key={value} value={String(value)}>{hourText(value)}–{hourText(value + 1)}</option>)}</select></label>
      <button disabled={locked || !day} onClick={() => sync(true)}>토스 새 내역 받기</button></div>
    <p className="toss-receipts-help">토스의 승인·취소 결과를 가져와 고객과 방문에 연결합니다. 이미 수동으로 적었다면 기존 수납을 선택하세요. 카드 결제·실제 환불이나 판매·혜택 차감은 실행하지 않습니다.</p>
    {inbox && <p className="toss-receipts-meta">보관 {rows.length}건 · 마지막 수신 {inbox.lastSyncedAt ? new Date(inbox.lastSyncedAt).toLocaleString('ko-KR') : '아직 없음'}{inbox.merchantId ? ` · 토스 매장 ${inbox.merchantId}` : ''}</p>}
    <div className="toss-receipts-feedback">{busy && <p role="status">{busy}</p>}{error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}</div>
    <div className="toss-receipts-layout"><div>
      <div className="toss-receipts-table"><table className="data-table"><caption>승인·취소 수신 목록</caption><thead><tr><th>승인일·번호</th><th>금액·수단</th><th>토스 상태</th><th>장부 연결</th><th>선택</th></tr></thead><tbody>{rows.slice(page * 30, (page + 1) * 30).map(item => <tr key={item.key} aria-selected={item.key === selected}>
        <td>{dateOf(item.payment.approvedAt) || '시각 확인'}<small>{item.payment.id}</small></td>
        <td>{formatWon(item.payment.amount)}<small>{CASH_METHODS[methods[item.payment.sourceType]] ?? item.payment.sourceType}</small></td>
        <td>{item.payment.state === 'CANCELLED' ? '취소됨' : item.payment.state === 'APPROVED' ? '승인됨' : '확인 필요'}</td>
        <td>{stateOf(item, entries)}<small>{item.customerId ? customerName(item.customerId) : '—'}</small></td>
        <td><button aria-pressed={item.key === selected} disabled={locked} onClick={() => choose(item)}>선택</button></td>
      </tr>)}</tbody></table>{inbox && !rows.length && <p>보관한 내역이 없습니다. 토스 연결 후 서버 내역을 확인하세요.</p>}</div>
      {pages > 1 && <div className="toss-receipts-pages"><button disabled={locked || !page} onClick={() => setPage(value => value - 1)}>이전</button><span>{page + 1} / {pages}</span><button disabled={locked || page + 1 >= pages} onClick={() => setPage(value => value + 1)}>다음</button></div>}
    </div><form onSubmit={event => { event.preventDefault(); apply(); }} aria-label="토스 수납 고객 연결">
      <h2>고객·방문 확인</h2>{!row ? <p>목록에서 반영할 결제를 선택해주세요.</p> : <>
        <p><strong>{formatWon(row.payment.amount)}</strong> · {row.payment.state === 'CANCELLED' ? '취소 결과 포함' : '승인 내역'}</p>
        {row.reviewReason && <p role="alert">{reviews[row.reviewReason] ?? '내용 확인 필요'}: 원내역 확인 전에는 장부에 반영하지 않습니다.</p>}
        <fieldset disabled={locked || !!row.customerId || !!row.reviewReason}>
          <label>연결 고객<select aria-label="토스 연결 고객" required value={customerId} onChange={event => { setCustomerId(event.target.value); setVisitId(''); setExistingReceiptId(''); }}><option value="">고객 선택</option>{localCustomers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label>기존 수동 수납<select aria-label="토스 기존 수납" value={existingReceiptId} onChange={event => { setExistingReceiptId(event.target.value); setVisitId(entries.find(item => item.id === event.target.value)?.visitId ?? ''); }}><option value="">새 수납으로 기록</option>{candidates.map(item => <option key={item.id} value={item.id}>{item.date} · {formatWon(item.amount)} · {item.id.slice(-8)}</option>)}</select></label>
          {candidates.length > 0 && !existingReceiptId && <p>같은 고객·날짜·금액·수단의 기록이 있습니다. 기존 수납인지 확인해 선택해주세요.</p>}
          <label>방문<select aria-label="토스 연결 방문" disabled={!!existingReceiptId} value={visitId} onChange={event => setVisitId(event.target.value)}><option value="">방문 연결 없음</option>{localVisits.map(item => <option key={item.id} value={item.id}>{item.date} · {item.id.slice(-8)}</option>)}</select></label>
        </fieldset>
        {row.customerId && <p>확인한 고객·방문 연결은 유지합니다. 취소 결과는 원수납에 환급 기록으로 연결합니다.</p>}
        <button className="primary-button" type="submit" disabled={locked || !customerId || !!row.reviewReason}>{busy ? '확인 중…' : '연결 확인·장부 반영'}</button>
      </>}
    </form></div>
  </section>;
}
