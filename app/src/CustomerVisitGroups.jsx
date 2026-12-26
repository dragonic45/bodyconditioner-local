import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChartUtilityDialog } from './ChartUtilityDialog.jsx';
import { availableCustomerChoices, customerIdentityLabel, matchesCustomerIdentity } from './domain/customerIdentityLabel.js';
import { CUSTOMER_VISIT_GROUP_NOTE_LIMIT } from './storage/customerVisitGroupDb.js';
import { shopDateKey } from './shopDate.js';
import './customerVisitGroups.css';

export function useCustomerVisitGroups({ api, active, customerId, scopeKey, customers, storeId }) {
  const [result, setResult] = useState(null);
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload(value => value + 1), []);
  const target = useMemo(() => ({ api, active, customerId, scopeKey }), [api, active, customerId, scopeKey]);
  useEffect(() => {
    if (!active || !api || !customerId) return;
    let current = true;
    Promise.resolve().then(() => api.list(customerId)).then(rows => {
      if (current) setResult({ target, reload, rows });
    }).catch(failure => {
      if (current) setResult({ target, reload, error: failure.message || '동반 방문을 다시 확인해 주세요.' });
    });
    return () => { current = false; };
  }, [target, reload, active, api, customerId]);
  useEffect(() => {
    if (!active || !api) return;
    window.addEventListener('focus', refresh);
    const unsubscribe = api.subscribe?.(refresh);
    return () => { window.removeEventListener('focus', refresh); unsubscribe?.(); };
  }, [active, api, refresh]);
  const members = useMemo(() => new Map(availableCustomerChoices(customers, { storeId, includeArchived: false })
    .filter(row => row.storeId === storeId).map(row => [row.id, row])), [customers, storeId]);
  const current = active && result?.target === target ? result : null;
  const rows = (current?.rows ?? []).filter(row => row.memberIds.every(id => members.has(id)));
  return { rows, members, refresh, loading: !!(active && api && customerId && current?.reload !== reload), error: current?.error };
}

export function CustomerVisitGroupLedgerHint({ groups, customerId, date }) {
  const rows = groups?.rows.filter(row => row.date === date && row.memberIds.includes(customerId)) ?? [];
  if (!rows.length) return null;
  return <aside className="customer-visit-group-hint" aria-label="이 날짜의 동반 방문">
    <strong>이 날짜의 동반 방문</strong>
    {rows.map(row => <p key={row.id}>{row.memberIds.filter(id => id !== customerId).map(id => groups.members.get(id)?.name).filter(Boolean).join(' · ')}
      {row.note && <span>{row.note}</span>}</p>)}
  </aside>;
}

export function CustomerVisitGroupControl({ customer, api, groups, disabled, onDirtyChange, onSelect }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(null);
  const [query, setQuery] = useState('');
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const flight = useRef(false), mounted = useRef(false);
  const current = useRef(null); current.current = { api, disabled };
  const { rows, members, refresh } = groups;
  const latest = rows[0];
  const names = row => row.memberIds.filter(id => id !== customer.id)
    .map(id => members.get(id)?.name || '이름 미입력').join(' · ');

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { onDirtyChange?.(open && (changed || busy)); }, [open, changed, busy, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  function begin(row) {
    setError(''); setNotice(''); setQuery(''); setChanged(false);
    setDraft(row ? { ...row, expectedRevision: row.revision } : {
      id: crypto.randomUUID(), expectedRevision: 0, date: shopDateKey(), memberIds: [customer.id], note: '',
    });
  }
  const update = patch => { setChanged(true); setDraft(previous => ({ ...previous, ...patch })); };
  function discard() {
    if (flight.current || (changed && !window.confirm('저장하지 않은 동반 방문 입력을 버릴까요?'))) return false;
    setDraft(null); setChanged(false); setError(''); return true;
  }
  function close() { if (discard()) setOpen(false); }

  async function write(command) {
    if (flight.current || current.current.disabled) return;
    const authority = current.current.api;
    flight.current = true; setBusy(true); setError(''); setNotice('');
    try {
      await authority.write({ ...command, customerId: customer.id });
      if (!mounted.current || current.current.api !== authority || current.current.disabled) return;
      setDraft(null); setChanged(false);
      setNotice(command.action === 'remove' ? '동반 방문 연결을 해제했습니다.' : '동반 방문을 저장했습니다.');
      refresh();
    } catch (failure) {
      if (mounted.current && current.current.api === authority && !current.current.disabled) {
        setError(failure.message || '동반 방문 저장 결과를 확인하지 못했습니다.');
        if (failure.code === 'VISIT_GROUP_STALE') refresh();
      }
    } finally { flight.current = false; if (mounted.current) setBusy(false); }
  }

  function save(event) {
    event.preventDefault();
    if (!draft || draft.memberIds.length < 2) return;
    const shown = draft.expectedRevision ? rows.find(row => row.id === draft.id) : null;
    if (draft.expectedRevision && shown?.revision !== draft.expectedRevision) {
      setError('목록에서 최신 동반 방문을 연 뒤 다시 수정해 주세요.');
      return;
    }
    const { id, date, memberIds, note, expectedRevision } = draft;
    void write({ action: 'save', id, date, memberIds, note, expectedRevision });
  }

  const choices = query.trim() && draft ? [...members.values()].filter(row => !draft.memberIds.includes(row.id)
    && matchesCustomerIdentity(row, query)).slice(0, 12) : [];

  return <>
    <button type="button" className="customer-visit-group-button" disabled={disabled}
      title={latest ? `${latest.date} · ${names(latest)}${latest.note ? ` · ${latest.note}` : ''}` : undefined}
      onClick={() => { setOpen(true); setNotice(''); refresh(); }}>
      동반 방문{rows.length > 0 && <> <span className="customer-visit-group-count">{rows.length}건</span></>}
      {latest?.note && <span className="customer-visit-group-note-label">주의사항</span>}
    </button>
    {open && <ChartUtilityDialog title="동반 방문" onClose={close}>
      <div className="customer-visit-group-workspace">
        <header><strong>{customer.name || '선택 고객'} 고객</strong>
          <p>함께 방문한 고객과 이번 방문의 공통 메모를 보관합니다. 장부와 차팅은 고객별로 기록합니다.</p></header>
        {(error || groups.error) && <p role="alert">{error || groups.error}</p>}
        {notice && <p role="status">{notice}</p>}
        {draft ? <form onSubmit={save}>
          <label>함께 방문한 날짜<input type="date" required disabled={disabled || busy} value={draft.date}
            onChange={event => update({ date: event.target.value })} /></label>
          <ul className="customer-visit-group-members" aria-label="선택한 고객">
            {draft.memberIds.map(id => <li key={id}>{members.get(id)?.name || '현재 사용할 수 없는 고객'}
              {id === customer.id ? <small>현재 고객</small> : <button type="button" disabled={disabled || busy}
                aria-label={`${members.get(id)?.name || '선택 고객'} 제외`}
                onClick={() => update({ memberIds: draft.memberIds.filter(member => member !== id) })}>제외</button>}
            </li>)}
          </ul>
          <label>동반 고객 찾기<input type="search" value={query} disabled={disabled || busy} placeholder="이름·전화번호·생년월일"
            onChange={event => setQuery(event.target.value)} /></label>
          {query.trim() && <div className="customer-visit-group-choices" aria-label="동반 고객 검색 결과">
            {choices.length ? choices.map(row => <button key={row.id} type="button" disabled={disabled || busy} onClick={() => {
              update({ memberIds: [...draft.memberIds, row.id] }); setQuery('');
            }}>{customerIdentityLabel(row)}</button>) : <p>추가할 고객이 없습니다.</p>}
          </div>}
          <label>공통 주의사항<textarea value={draft.note} rows={3} maxLength={CUSTOMER_VISIT_GROUP_NOTE_LIMIT} disabled={disabled || busy}
            placeholder="예: 두 분의 이용권과 수납을 각각 확인" onChange={event => update({ note: event.target.value })} /></label>
          <footer><button type="button" disabled={busy} onClick={discard}>목록으로</button>
            <button type="submit" className="primary-button" disabled={disabled || busy || draft.memberIds.length < 2}>동반 방문 저장</button></footer>
        </form> : <>
          <div className="customer-visit-group-actions">
            <button type="button" className="primary-button" disabled={disabled || busy} onClick={() => begin()}>동반 방문 추가</button>
            <button type="button" disabled={disabled || groups.loading || busy} onClick={refresh}>목록 새로 확인</button>
          </div>
          {!rows.length && !groups.error && <p role="status">{groups.loading ? '동반 방문을 확인하고 있습니다.' : '연결된 동반 방문이 없습니다.'}</p>}
          <ul className="customer-visit-group-list">
            {rows.map(row => <li key={row.id}>
              <strong><time dateTime={row.date}>{row.date}</time> · {names(row)}</strong>
              {row.note && <p>{row.note}</p>}
              <div className="customer-visit-group-actions">
                <button type="button" disabled={disabled || busy} onClick={() => begin(row)}>수정</button>
                <button type="button" disabled={disabled || busy} onClick={() => {
                  if (window.confirm('이 동반 방문의 고객 연결과 공통 주의사항을 지울까요?'))
                    void write({ action: 'remove', id: row.id, expectedRevision: row.revision });
                }}>연결 해제</button>
                {onSelect && row.memberIds.filter(id => id !== customer.id).map(id => <button type="button" key={id}
                  disabled={disabled || busy} onClick={() => { if (onSelect(members.get(id)) !== false) setOpen(false); }}>
                  {members.get(id)?.name || '동반 고객'} 고객 선택
                </button>)}
              </div>
            </li>)}
          </ul>
        </>}
      </div>
    </ChartUtilityDialog>}
  </>;
}
