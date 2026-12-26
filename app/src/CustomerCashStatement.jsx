import { useEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { prepareCustomerCashStatement } from './domain/customerCashView.js';
import { formatWon } from './money.js';
import './customerCashStatement.css';

const won = value => value < 0 ? `-${formatWon(-value)}` : formatWon(value);
export function CustomerCashDocument({ value }) {
  return <article className="customer-cash-document">
    <h1>{value.title}</h1><p>{value.storeName} · {value.customerName} 고객님</p><p>조회 기간: {value.from} ~ {value.to}</p>
    <table><caption>매장 장부에 기록된 수납·환급</caption><thead><tr><th>날짜</th><th>구분</th><th>수단</th><th>금액</th><th>상태</th></tr></thead>
      <tbody>{value.rows.map((r, index) => <tr key={index}><td>{r.date}</td><td>{r.kind}</td><td>{r.method}</td><td>{formatWon(r.amount)}</td><td>{r.cancelled ? '기록 취소 · 합계 제외' : '유효 기록'}</td></tr>)}</tbody></table>
    {!value.rows.length && <p>선택한 기간에 수납·환급 기록이 없습니다.</p>}
    <dl><dt>수납 합계</dt><dd>{formatWon(value.receipt)}</dd><dt>환급 합계</dt><dd>{formatWon(value.refund)}</dd><dt>수납 − 환급</dt><dd>{won(value.net)}</dd></dl>
    <p className="customer-cash-footnote">매장에서 작성한 장부의 확인용 내역입니다. 카드 전표·현금영수증·세금계산서가 아니며, 청구액·미수금·이용권 잔액을 뜻하지 않습니다. 취소된 기록은 합계에서 제외했습니다. 인쇄 후 기록이 정정될 수 있습니다.</p>
  </article>;
}

export function CustomerCashStatement({ api, actor, customer, storeName, from, to, active, onClose, onLoaded }) {
  const dialog = useRef(null), busyRef = useRef(false), mounted = useRef(false), generation = useRef(0), current = useRef();
  const [value, setValue] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [printReady, setPrintReady] = useState(false);
  const scope = JSON.stringify([actor?.storeId, actor?.id, actor?.authGrantId, customer?.id, from, to]);
  current.current = { active, scope, api, actor, customer, storeName, from, to, onLoaded };
  const load = async (printing = false) => {
    if (busyRef.current || !current.current.active) return;
    const started = current.current.scope, token = ++generation.current;
    const valid = () => mounted.current && current.current.active && current.current.scope === started && token === generation.current;
    busyRef.current = true; setBusy(true); setError(''); setNotice(''); setPrintReady(false);
    try {
      const result = await current.current.api.loadCustomer({ customerId: current.current.customer.id });
      if (!valid()) return;
      const live = current.current;
      const next = prepareCustomerCashStatement({ storeId: live.actor.storeId, storeName: live.storeName, customer: result.customer, from: live.from, to: live.to, entries: result.entries });
      live.onLoaded?.(result.entries, result.customer.id);
      if (!printing || JSON.stringify(next) !== JSON.stringify(value)) {
        setValue(next);
        if (printing) setNotice('기록 또는 고객 정보가 바뀌어 내역서를 갱신했습니다. 내용을 확인하고 다시 인쇄해주세요.');
        return;
      }
      // Print only the current authorized allowlisted document, never the
      // surrounding customer list or the original ledger objects.
      flushSync(() => setPrintReady(true));
      window.print();
      if (valid()) setNotice('인쇄 창을 열었습니다. PDF 저장은 인쇄 대상에서 선택해주세요. 저장·전달 완료로 기록하지는 않습니다.');
    } catch { if (valid()) { setValue(null); setPrintReady(false); setError('현재 관리자 권한 또는 수납 기록을 확인하지 못했습니다. 다시 확인한 뒤 내역서를 준비해주세요.'); } }
    finally {
      if (valid()) { busyRef.current = false; setBusy(false); }
    }
  };
  useEffect(() => {
    mounted.current = true; busyRef.current = false; setBusy(false);
    const opener = document.activeElement; dialog.current?.showModal(); void load();
    return () => { mounted.current = false; ++generation.current; busyRef.current = false; if (opener?.isConnected) opener.focus(); };
  }, []);
  useEffect(() => {
    // Some desktop hosts return from print() before the print UI closes.
    // Keep the authorized document until the browser confirms it has finished.
    const finished = () => setPrintReady(false);
    window.addEventListener('afterprint', finished);
    return () => window.removeEventListener('afterprint', finished);
  }, []);
  useEffect(() => { if (!active) { ++generation.current; setValue(null); setPrintReady(false); } }, [active]);
  return <>
    <dialog ref={dialog} className="customer-cash-dialog" aria-labelledby="customer-cash-title" onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
      <header><h2 id="customer-cash-title">고객용 수납·환급 내역서</h2><button type="button" disabled={busy} onClick={onClose}>닫기</button></header>
      <p>선택 고객의 이름·수납·환급·취소 상태만 포함합니다. 내부 메모와 직원 정보는 포함하지 않습니다.</p>
      {busy && <p role="status">현재 권한과 최신 장부를 확인하고 있습니다…</p>}{error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
      {active && value && <CustomerCashDocument value={value} />}
      <footer><button type="button" disabled={busy || !active} onClick={() => load()}>내용 다시 확인</button><button type="button" disabled={busy || !active || !value} onClick={() => load(true)}>인쇄·PDF 저장</button></footer>
    </dialog>
    {createPortal(<div className="customer-cash-print-root">{printReady && active && value && <CustomerCashDocument value={value} />}</div>, document.body)}
  </>;
}
