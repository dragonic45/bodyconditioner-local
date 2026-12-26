import { useEffect, useRef, useState } from 'react';
import { CASH_METHODS } from './domain/cashLedger.js';
import { MoneyField } from './MoneyField.jsx';
import { parseWonInput } from './money.js';
import { shopDateKey } from './shopDate.js';

// Uses the existing cash journal. Recording money never also allocates it or charges a card.
export function VisitReceiptForm({ api, actor, customerId, visitId, active, onSaved, onStateChange }) {
  const [amount, setAmount] = useState(''), [date, setDate] = useState(shopDateKey), [method, setMethod] = useState('card');
  const [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false), [error, setError] = useState('');
  const pending = useRef(null), flight = useRef(false), mounted = useRef(false), current = useRef();
  const scope = JSON.stringify([actor.id, actor.storeId, actor.authGrantId, customerId, visitId]);
  current.current = { scope, active, onSaved, onStateChange };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const dirty = !!amount || confirmed || busy || uncertain;
  useEffect(() => { onStateChange?.(dirty); return () => onStateChange?.(false); }, [dirty, onStateChange]);
  useEffect(() => { if (active && pending.current && !flight.current) setUncertain(true); }, [active]);
  const save = async event => {
    event.preventDefault();
    if (!active || flight.current || !confirmed) return;
    const started = scope;
    const valid = () => mounted.current && current.current.active && current.current.scope === started;
    setError('');
    try {
      if (!pending.current) pending.current = Object.freeze({ requestId: crypto.randomUUID(), storeId: actor.storeId, customerId,
        ...(visitId ? { visitId } : {}), kind: 'receipt', date, method, amount: parseWonInput(amount), memo: '방문 정산에서 확인한 수납' });
      flight.current = true; setBusy(true);
      const saved = await api.save(pending.current);
      if (!valid()) { if (mounted.current && current.current.scope === started) setUncertain(true); return; }
      pending.current = null; setUncertain(false); setAmount(''); setConfirmed(false);
      current.current.onSaved?.(saved);
    } catch (failure) {
      if (mounted.current && current.current.scope === started) {
        if (/^(CASH_(INPUT|CUSTOMER|VISIT|REFERENCE|REFUND|HAS_REFUND)|DATE|invalid_won|unsafe_won)/.test(failure.code ?? '')) pending.current = null;
        setUncertain(!!pending.current);
        setError(pending.current ? '수납 저장 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해주세요.' : failure.message || '수납 입력을 확인해주세요.');
      }
    } finally { flight.current = false; if (mounted.current && current.current.scope === started) setBusy(false); }
  };
  return <form aria-label="방문 실제 수납 기록" onSubmit={save}>
    <fieldset disabled={!active || busy || uncertain}><legend>받은 돈 기록</legend>
      <label>수납 날짜<input type="date" required value={date} onChange={e => setDate(e.target.value)} /></label>
      <label>수납 수단<select value={method} onChange={e => setMethod(e.target.value)}>{Object.entries(CASH_METHODS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>실제 받은 금액<MoneyField draft={amount} onDraftChange={setAmount} required min={1} /></label>
      <label className="visit-receipt-confirm"><input type="checkbox" required checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />실제로 받은 돈이며 이미 적은 수납이 아닌지 확인했습니다.</label>
    </fieldset>
    <p>토스에서 이미 가져온 돈은 아래 ‘수납 충당’에서 선택하세요. 여기서 새로 적으면 별도 수납으로 기록됩니다.</p>
    {error && <p role="alert">{error}</p>}
    <button type="submit" disabled={!active || busy || !confirmed}>{busy ? '수납 저장 중…' : uncertain ? '같은 수납 결과 확인' : '받은 돈 저장'}</button>
    <button type="button" disabled={busy || uncertain} onClick={() => { setAmount(''); setConfirmed(false); setError(''); }}>수납 입력 비우기</button>
  </form>;
}
