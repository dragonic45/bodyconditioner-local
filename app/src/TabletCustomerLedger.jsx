import { useEffect, useRef, useState } from 'react';
import { CustomerLedgerPanel } from './CustomerLedgerPanel.jsx';
import { STAFF_LEDGER_PORTAL } from './domain/customerLedger.js';
import './ledgerWorkspaceRedesign.css';

export function TabletCustomerLedger({ api, actor, initialCustomer = null, active, connected, programs, onDirtyChange, onPendingChange, terminalCapture = false }) {
  const [customer, setCustomer] = useState(() => initialCustomer ? {
    id: initialCustomer.id, storeId: initialCustomer.storeId, name: initialCustomer.name,
    revision: initialCustomer.revision ?? 0, birth: initialCustomer.birth ?? '',
  } : null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(null);
  const [error, setError] = useState('');
  const [searching, setSearching] = useState(false);
  const [locked, setLocked] = useState(false);
  const field = useRef(null), searchVersion = useRef(0), activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    if (!active) { setResults(null); setError(''); setSearching(false); }
    return () => { searchVersion.current++; };
  }, [active]);

  const search = async event => {
    event.preventDefault();
    if (!active || !query.trim()) return;
    const version = ++searchVersion.current;
    setSearching(true); setResults(null); setError('');
    try {
      const result = await api.run(STAFF_LEDGER_PORTAL.search, { query: query.trim() });
      if (!activeRef.current || version !== searchVersion.current) return;
      if (!Array.isArray(result.customers) || result.customers.some(row => row.storeId !== actor.storeId || !row.id)) {
        throw new Error('현재 매장의 고객 검색 결과를 확인하지 못했습니다.');
      }
      setResults(result);
    } catch (failure) {
      if (activeRef.current && version === searchVersion.current) setError(failure.message || '매장 PC에서 고객을 찾지 못했습니다. 연결을 확인해 주세요.');
    } finally {
      if (activeRef.current && version === searchVersion.current) setSearching(false);
    }
  };

  const changeQuery = event => {
    searchVersion.current++;
    setQuery(event.target.value); setResults(null); setSearching(false); setError('');
  };
  const choose = row => { if (active && !searching && row.storeId === actor.storeId) setCustomer(row); };
  const otherCustomer = () => {
    if (locked) return;
    setCustomer(null); setResults(null); setQuery(''); setError('');
    requestAnimationFrame(() => field.current?.focus());
  };

  return <section className="workspace-page ledger-workspace-redesign" aria-labelledby="tablet-ledger-title" hidden={!active}>
    <header className="cash-ledger-topbar">
      <h1 id="tablet-ledger-title">장부</h1>
      {customer && <button type="button" className="secondary-button" disabled={locked} onClick={otherCustomer}>다른 고객 찾기</button>}
      <p className="ledger-workspace-connection" role="status">{connected
        ? '태블릿에서 입력한 내용은 매장 PC 장부에 저장됩니다.'
        : '매장 PC 연결을 확인해 주세요. PC의 저장 응답을 받아야 기록이 완료됩니다.'}</p>
    </header>
    {!customer && <>
      <form className="ledger-workspace-search" aria-label="장부 고객 찾기" onSubmit={search}>
        <label>고객 이름 또는 전화번호<input ref={field} type="search" maxLength={80}
          placeholder="이름 또는 전화번호" value={query} onChange={changeQuery} required /></label>
        <button type="submit" className="primary-button" disabled={searching || !query.trim()}>{searching ? '매장 PC에서 찾는 중…' : '고객 검색'}</button>
      </form>
      {error && <p role="alert" className="form-error">{error}</p>}
      {results && <section className="ledger-workspace-results" aria-label="장부 고객 검색 결과">
        <p role="status">{results.customers.length ? '장부를 작성할 고객을 선택해 주세요.' : '일치하는 고객이 없습니다.'}</p>
        {results.customers.map(row => <button type="button" key={row.id} onClick={() => choose(row)}>
          <strong>{row.name || '이름 미입력'}</strong>
          <small>{[row.phone || '연락처 미등록', row.birth].filter(Boolean).join(' · ')}</small>
        </button>)}
        {results.more && <p>이름이나 전화번호를 더 입력하면 결과를 좁힐 수 있습니다.</p>}
      </section>}
    </>}
    {customer && <CustomerLedgerPanel key={customer.id} tablet terminalCapture={terminalCapture} actor={actor} customers={[customer]} programs={programs} initialCustomerId={customer.id}
      active={active} onDirtyChange={onDirtyChange} onPendingChange={onPendingChange} onBusyChange={setLocked}
      api={{ load: async customerId => (await api.run(STAFF_LEDGER_PORTAL.read, { customerId })).workspace }}
      ledgerApi={{ save: async input => (await api.run(STAFF_LEDGER_PORTAL.save, { input })).workspace }} />}
  </section>;
}
