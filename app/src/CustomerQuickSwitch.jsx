import { useEffect, useRef, useState } from 'react';
import { MagnifyingGlass, X } from '@phosphor-icons/react';
import { filterCustomerListRows } from './customerListUi.js';
import { availableCustomerChoices, customerContactLabel } from './domain/customerIdentityLabel.js';

export function CustomerQuickSwitch({ customers, customer, onSelect, compact = false, disabled = false, storeId, includeArchived = true }) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState('');
  const dialog = useRef(null), opener = useRef(null), searchInput = useRef(null);
  const [anchor, setAnchor] = useState(null);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  useEffect(() => { setOpen(false); }, [customer?.id]);
  useEffect(() => {
    if (!open) return;
    const position = () => {
      if (!compact || !matchMedia('(min-width: 840px)').matches) { setAnchor(null); return; }
      const bounds = opener.current.getBoundingClientRect();
      const width = Math.min(460, innerWidth - 16);
      setAnchor({ left: Math.max(8, Math.min(bounds.left, innerWidth - width - 8)), top: bounds.bottom + 4, width });
    };
    position();
    dialog.current.showModal();
    searchInput.current?.focus({ preventScroll:true });
    window.addEventListener('resize', position);
    return () => { window.removeEventListener('resize', position); opener.current?.focus({ preventScroll:true }); };
  }, [open, compact]);
  const results = query.trim() ? filterCustomerListRows(availableCustomerChoices(customers, {storeId, includeArchived}), query) : [];
  const select = row => { if (!disabled && results.some(item => item.id === row.id) && onSelect(row) !== false) setOpen(false); };
  return <div className={`customer-quick-switch${compact ? ' is-compact' : ''}`}>{!compact && <span>{customer?.name ?? '고객 미선택'}</span>}<button type="button" disabled={disabled} ref={opener} aria-label={compact ? `고객 검색·변경 · ${customer?.name ?? '고객 미선택'}` : undefined} title={compact ? `${customer?.name ?? '고객 미선택'} · 고객 검색·변경` : undefined} onClick={() => { setQuery(''); setOpen(true); }}><MagnifyingGlass size={17} />{compact ? <span>{customer?.name ?? '고객 선택'}</span> : '고객 검색·변경'}</button>
    {open && <dialog ref={dialog} className={`customer-switch-dialog${anchor ? ' is-anchored' : ''}`} style={anchor ?? undefined} aria-label="다른 고객 찾기" onCancel={event => { event.preventDefault(); setOpen(false); }}><header><h2>고객 찾기</h2><button type="button" aria-label="고객 찾기 닫기" onClick={() => setOpen(false)}><X /></button></header><label>이름 또는 연락처<input ref={searchInput} autoFocus type="search" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === 'ArrowDown' && results.length) { event.preventDefault(); dialog.current.querySelector('.customer-switch-results button')?.focus(); }
      else if (event.key === 'Enter' && results.length === 1) { event.preventDefault(); select(results[0]); }
    }} /><small>생년월일로도 찾을 수 있습니다.</small></label><div className="customer-switch-results">{results.map(row => <button type="button" key={row.id} onClick={() => select(row)}><strong>{row.name}</strong><span>{row.birth || row.birthDate || row.birthdate || '생년월일 미입력'} · {customerContactLabel(row)}</span></button>)}{!results.length && <p>{query.trim() ? '검색 결과가 없습니다.' : '고객을 검색하면 이 창에서 이어서 작업할 수 있습니다.'}</p>}</div></dialog>}
  </div>;
}
