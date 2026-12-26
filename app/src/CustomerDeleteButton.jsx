import { useEffect, useRef, useState } from 'react';
import { checkedCustomerDataRequestPreviewView, checkedCustomerDataRequestView, customerDataRequestExecutionInput, customerDeletionDeviceStatusLabel } from './domain/customerDataRequestPresentation.js';
import './customerDelete.css';

const scope = Object.freeze({ kind: 'all_customer' });
const pcCopyLabel = result => ({ complete: '정리됨', no_copy: '사본 없음 확인' }[result?.pcSyncCopyCleanup?.state] ?? '확인 필요');
export function CustomerDeleteButton({ customer, api, active, requestScope, onDirtyChange }) {
  const [open, setOpen] = useState(false);
  if (!api?.preview || !(api?.executeLocal || api?.execute) || !customer || customer.deletedAt) return null;
  return <>
    <button className="secondary-button danger" type="button" disabled={!active} onClick={() => setOpen(true)}>고객 삭제…</button>
    {open && <CustomerDeleteDialog key={`${requestScope}:${customer.id}`} {...{ customer, api, active, requestScope, onDirtyChange }} onClose={() => setOpen(false)} />}
  </>;
}

export function CustomerDeleteDialog({ customer, api, active, requestScope, onDirtyChange, onClose }) {
  const dialog = useRef(null), current = useRef(null), mounted = useRef(true), flight = useRef(false), request = useRef(null);
  const [preview, setPreview] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [result, setResult] = useState(null);
  const identity = JSON.stringify([customer.id, customer.storeId, requestScope]);
  current.current = { identity, active };
  const valid = token => mounted.current && current.current.active && current.current.identity === token;
  useEffect(() => {
    mounted.current = true; dialog.current?.showModal();
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => { onDirtyChange?.(busy || !!request.current && !result); return () => onDirtyChange?.(false); }, [busy, result, onDirtyChange]);
  const prepare = async () => {
    if (flight.current || request.current || !active) return;
    const token = identity; flight.current = true; setBusy(true); setError('');
    try {
      const next = await api.preview({ customerId: customer.id, scope });
      if (valid(token)) setPreview(checkedCustomerDataRequestPreviewView(next, { customerId: customer.id, storeId: customer.storeId, kind: 'health_record_delete' }, scope));
    } catch (failure) { if (valid(token)) setError(failure.message || '삭제할 원문을 확인하지 못했습니다.'); }
    finally { flight.current = false; if (valid(token)) setBusy(false); }
  };
  useEffect(() => { void prepare(); }, []);
  const execute = async () => {
    if (flight.current || !preview || !active) return;
    const token = identity; flight.current = true; setBusy(true); setError('');
    try {
      request.current ??= { id: crypto.randomUUID(), preview };
      const pending = request.current;
      const expected = { customerId: customer.id, storeId: customer.storeId, kind: 'health_record_delete', requestId: pending.id, targetHash: pending.preview.targetHash };
      if (!pending.admitted) {
        const admitted = await api.submit({ requestId: pending.id, preview: pending.preview });
        if (!valid(token)) return;
        if (admitted?.status !== 'received') throw new Error('삭제 접수 결과를 확인하지 못했습니다.');
        checkedCustomerDataRequestView(admitted.request, expected); pending.admitted = true;
      }
      let response;
      if (api.executeLocal) response = await api.executeLocal({ customerId: customer.id, requestId: pending.id, confirmedTargetHash: pending.preview.targetHash });
      else {
        const checked = checkedCustomerDataRequestView(await api.reviewExecution({ customerId: customer.id, requestId: pending.id }), expected, { requireTargets: true });
        if (!valid(token)) return;
        response = await api.execute(customerDataRequestExecutionInput(checked, expected));
      }
      if (valid(token)) setResult(checkedCustomerDataRequestView(response, expected));
    } catch (failure) { if (valid(token)) setError(failure.message || '삭제 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해주세요.'); }
    finally { flight.current = false; if (valid(token)) setBusy(false); }
  };
  const canClose = !busy;
  return <dialog ref={dialog} className="customer-delete-dialog" aria-labelledby="customer-delete-title" onCancel={event => { event.preventDefault(); if (canClose) onClose(); }}>
    <header><h2 id="customer-delete-title">고객 삭제</h2><button type="button" disabled={!canClose} onClick={onClose}>닫기</button></header>
    <p><strong>{customer.name || '이름 없는 고객'}</strong> · {customer.phone || '연락처 없음'}</p>
    <p>고객 기본정보·문진·글·그림 차트 원문을 지웁니다. 보관함에서 복구하는 기능과 다르며 삭제한 원문은 앱에서 되살릴 수 없습니다.</p>
    <p>수납·환급·이용권 등 금액 원장과 연결 번호는 남습니다. 앱 원문과 같은 PC의 동기화 사본을 정리하며, 다른 기기와 외부 보관 사본은 별도로 확인합니다.</p>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">{request.current ? '고객 삭제 결과를 확인하고 있습니다…' : '삭제할 원문을 확인하고 있습니다…'}</p>}
    {preview && !result && <><dl className="customer-delete-counts">{Object.entries(preview.counts).map(([name, count]) => <div key={name}><dt>{{ customers: '고객', visits: '방문', intakes: '문진', chartSessions: '글·그림 차트', careRecords: '관리 기록', sharedNotes: '공유 메모', careEpisodes: '회차 메모', returnCheckIns: '재방문 문진' }[name] || '연결 기록'}</dt><dd>{count}건</dd></div>)}</dl>
      <button type="button" className="danger" disabled={busy || !active} onClick={execute}>{request.current ? '같은 삭제 요청으로 결과 확인' : '이 고객의 원문 삭제'}</button></>}
    {!preview && !busy && <button type="button" disabled={!active} onClick={prepare}>삭제 대상 다시 확인</button>}
    {result && <p role="status">{result.result?.indexedDbState === 'applied' ? '이 PC 앱의 원문을 삭제했습니다.' : '일부 앱 원문의 처리 확인이 남아 있습니다.'} 동기화 사본: {pcCopyLabel(result.result)}. 금액 원장은 유지했습니다. 고객 목록의 ‘고객 삭제 처리내역’에서 연결 기기·보관 사본의 결과를 이어서 확인할 수 있습니다.</p>}
  </dialog>;
}

export function CustomerDeletionHistory({ api, active, requestScope }) {
  const [rows, setRows] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const flight = useRef(false), current = useRef({}); current.current = { active, requestScope };
  useEffect(() => { setRows(null); setError(''); }, [requestScope]);
  const run = async work => {
    if (flight.current || !active) return;
    const token = requestScope; flight.current = true; setBusy(true); setError('');
    try {
      await work(); const next = await api.deletions();
      if (current.current.active && token === current.current.requestScope) setRows(next);
    } catch (failure) { if (current.current.active && token === current.current.requestScope) setError(failure.message || '삭제 처리내역을 확인하지 못했습니다.'); }
    finally { flight.current = false; if (token === current.current.requestScope) setBusy(false); }
  };
  if (!api?.deletions || !active) return null;
  return <details className="customer-deletion-history" onToggle={event => { if (event.currentTarget.open && rows === null) void run(async () => {}); }}>
    <summary>고객 삭제 처리내역</summary>{error && <p role="alert">{error}</p>}
    <button type="button" disabled={!active || busy} onClick={() => void run(async () => {})}>내역 새로고침</button>
    {busy && <p role="status">처리 결과를 확인하고 있습니다…</p>}
    {rows && <table className="data-table"><thead><tr><th>접수일시</th><th>삭제 원문</th><th>이 PC 앱 원문</th><th>이 PC 동기화 사본</th><th>다른 기기·보관본</th><th>확인</th></tr></thead><tbody>{rows.map(row => <tr key={row.requestId}>
      <td>{new Date(row.createdAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}</td><td>{Object.values(row.counts ?? {}).reduce((sum, count) => sum + count, 0)}건</td><td>{row.result?.indexedDbState === 'applied' ? '삭제됨' : '확인 필요'}</td>
      <td>{pcCopyLabel(row.result)}</td><td>{customerDeletionDeviceStatusLabel(row)}</td>
      <td><button type="button" disabled={!active || busy || !(api.refreshResults || api.localStatus || api.status) || row.state === 'received'} onClick={() => void run(() => (api.refreshResults || api.localStatus || api.status)({ customerId: row.customerId, requestId: row.requestId }))}>최신 결과 확인</button>{api.cleanupPcCopies && row.result?.indexedDbState === 'applied' && !['complete', 'no_copy'].includes(row.result?.pcSyncCopyCleanup?.state) && <button type="button" className="danger" disabled={!active || busy} onClick={() => void run(() => api.cleanupPcCopies({ customerId: row.customerId, requestId: row.requestId, confirmedTargetHash: row.targetHash }))}>이 PC 동기화 사본 정리</button>}</td>
    </tr>)}</tbody></table>}{rows?.length === 0 && <p>고객 삭제 처리내역이 없습니다.</p>}
  </details>;
}
