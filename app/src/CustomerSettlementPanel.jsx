import { WorkbookExportButton } from './WorkbookExportButton.jsx';
import { settlementWorkbook } from './domain/businessWorkbookReports.js';
import { useEffect, useRef, useState } from 'react';
import { MoneyField } from './MoneyField.jsx';
import { formatWon, parseWonInput } from './money.js';
import { shopDateKey } from './shopDate.js';
import { CASH_METHODS } from './domain/cashLedger.js';
import { customerIdentityLabel, matchesCustomerIdentity } from './domain/customerIdentityLabel.js';
import { isCustomerListArchived } from './domain/customerListArchive.js';
import { getStaffWorkRole } from './domain/masterStoreAccess.js';
import { VisitReceiptForm } from './VisitReceiptForm.jsx';
import { visitSettlementView } from './domain/visitSettlementView.js';
import { CustomerSettlementBalances } from './CustomerSettlementBalances.jsx';
import { LedgerBalanceStrip, VisitLedgerTable } from './VisitLedgerTable.jsx';
import './customerSettlement.css';

const money = value => Number.isSafeInteger(value) && value >= 0 ? formatWon(value) : '확인 필요';
const statusLabels = { unpaid: '외상', partial: '일부 충당', settled: '충당 완료', review_required: '확인 필요', void: '정정됨' };
const kinds = { charge: '관리비 입력', cash: '받은 돈 연결', benefit: '사용한 이용권 연결', reverse: '기록 정정' };
const benefitUsage = row => ['amount', 'KRW'].includes(row.unit) ? money(row.quantity) : ['session', 'count'].includes(row.unit) ? `${row.quantity}회` : '사용량 확인 필요';
const recordNumber = id => {
  const value = String(id ?? ''), uuid = value.match(/[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}/gi)?.at(-1);
  return `기록 번호 ${uuid ? uuid.slice(-8) : value.replace(/[^a-z\d]/gi, '').slice(-8) || '확인 필요'}`;
};
const blank = () => ({ kind: 'charge', basis: '', date: shopDateKey(), amount: '', label: '', chargeId: '', sourceId: '', originalEntryId: '', reason: '' });
const hasDraftInput = value => Object.entries(value).some(([key, entry]) => !['kind', 'date'].includes(key) && !!entry);
const scopeFor = actor => JSON.stringify([actor?.storeId, actor?.id, actor?.authGrantId, actor?.authenticated, actor?.role, actor?.authorizationVersion, actor?.realm, actor?.deviceId,
  actor?.masterStoreContext?.authorizationVersion, actor?.masterStoreContext?.centralSessionId, actor?.masterStoreContext?.designationRevision, actor?.masterStoreContext?.pinVersion]);
function assertWorkspace(next, customer, storeId) {
  if (next?.customer?.id !== customer.id || next?.customer?.storeId !== storeId || !Number.isSafeInteger(next.revision) || next.revision < 0
    || !['charges', 'availableCash', 'availableBenefits', 'entries', 'visits', 'sales'].every(key => Array.isArray(next[key])) || !next.totals)
    throw new Error('선택한 고객의 청구·충당 자료를 확인하지 못했습니다. 0원으로 처리하지 않습니다.');
}

export function CustomerSettlementPanel({ api, actor, customers = [], initialCustomerId = '', initialVisitId = '', initialEntry = null, cashApi, onCashSaved, onNavigate, onCustomerChange, active = true, onBusyChange, onDirtyChange }) {
  const scope = scopeFor(actor);
  // A new account never renders another account's loaded customer or pending request.
  return <SettlementCustomerPicker key={scope} {...{ api, actor, customers, initialCustomerId, initialVisitId, initialEntry, cashApi, onCashSaved, onNavigate, onCustomerChange, active, onBusyChange, onDirtyChange }} />;
}

function SettlementCustomerPicker({ api, actor, customers, initialCustomerId, initialVisitId, initialEntry, cashApi, onCashSaved, onNavigate, onCustomerChange, active, onBusyChange, onDirtyChange }) {
  const [customerId, setCustomerId] = useState(initialCustomerId || ''), [query, setQuery] = useState(''), [locked, setLocked] = useState(false);
  const people = customers.filter(row => row.storeId === actor?.storeId && !row.deletedAt && !isCustomerListArchived(row));
  const selected = people.find(row => row.id === customerId);
  useEffect(() => { onCustomerChange?.(selected?.id ?? null); }, [selected?.id, onCustomerChange]);
  const busy = value => { setLocked(value); onBusyChange?.(value); };
  if (getStaffWorkRole(actor) !== 'director' || !api?.load || !api?.save) return null;
  return <section className="customer-settlement" aria-label="고객별 청구·외상" hidden={!active}>
    <h2>고객별 장부</h2>
    <div className="customer-settlement-picker">
      <label>고객 검색<input aria-label="정산 고객 검색" value={query} disabled={locked} onChange={event => setQuery(event.target.value)} placeholder="이름·전화번호" /></label>
      <label>고객 선택<select aria-label="정산 고객" value={selected?.id ?? ''} disabled={locked} onChange={event => setCustomerId(event.target.value)}><option value="">고객 선택</option>{people.filter(row => row.id === customerId || matchesCustomerIdentity(row, query)).map(row => <option key={row.id} value={row.id}>{customerIdentityLabel(row)}</option>)}</select></label>
    </div>
    {selected ? <SettlementWorkspace key={JSON.stringify([customerId, selected.revision ?? 0])} {...{ api, actor, customer: selected, cashApi, onCashSaved, onNavigate, active, onDirtyChange }} initialVisitId={customerId === initialCustomerId ? initialVisitId : ''} initialEntry={customerId === initialCustomerId ? initialEntry : null} onBusyChange={busy} /> : <p>고객을 선택하면 방문 날짜별로 관리금액·차감·수납 내역을 확인하고 적을 수 있습니다.</p>}
  </section>;
}

function SettlementWorkspace({ api, actor, customer, initialVisitId, initialEntry, cashApi, onCashSaved, onNavigate, active, onBusyChange, onDirtyChange }) {
  const [workspace, setWorkspace] = useState(null), [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState(() => Object.fromEntries(Object.keys(kinds).map(kind => [kind, { ...blank(), kind }])));
  const [draftEdits, setDraftEdits] = useState({});
  const [draftKind, setDraftKind] = useState('charge');
  const draft = drafts[draftKind];
  const setDraft = next => {
    if (typeof next !== 'function') setDraftKind(next.kind);
    setDrafts(previous => {
      const value = typeof next === 'function' ? next(previous[draftKind]) : next;
      return { ...previous, [value.kind]: value };
    });
  };
  const [loading, setLoading] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [uncertain, setUncertain] = useState(false), [stale, setStale] = useState(false);
  const [visitId, setVisitId] = useState(initialVisitId || ''), [receiptOpen, setReceiptOpen] = useState(false), [receiptDirty, setReceiptDirty] = useState(false);
  const [receiptVisitId, setReceiptVisitId] = useState(initialVisitId || '');
  const [draftOpen, setDraftOpen] = useState(false);
  const formRef = useRef(null), autoEntryStarted = useRef(false);
  const entryDialog = useRef(null), receiptDialog = useRef(null);
  useEffect(() => { if (draftOpen && active) entryDialog.current?.showModal(); else entryDialog.current?.close(); }, [draftOpen, active, !!workspace]);
  useEffect(() => { if (receiptOpen && active) receiptDialog.current?.showModal(); else receiptDialog.current?.close(); }, [receiptOpen, active, !!workspace]);
  const mounted = useRef(false), current = useRef(), flight = useRef(false), pending = useRef(null), generation = useRef(0);
  const scope = scopeFor(actor), identity = `${scope}:${customer.id}:${customer.revision ?? 0}`;
  current.current = { identity, active, api };
  const valid = (started, token) => mounted.current && current.current.active && current.current.identity === started && generation.current === token;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; ++generation.current; }; }, []);
  const load = async () => {
    if (flight.current || pending.current || !active) return;
    const started = identity, token = ++generation.current, operation = {}; flight.current = operation; setLoading(true); setError(''); setNotice('');
    try {
      const next = await api.load(customer.id);
      if (valid(started, token)) {
        assertWorkspace(next, customer, actor.storeId);
        setWorkspace(next); setStale(false);
      }
    } catch (failure) { if (valid(started, token)) { setWorkspace(null); setError(failure.message || '청구·외상 자료를 확인하지 못했습니다. 0원으로 처리하지 않습니다.'); } }
    finally { if (flight.current === operation) flight.current = false; if (valid(started, token)) setLoading(false); }
  };
  useEffect(() => {
    if (pending.current) { setUncertain(true); setBusy(false); setLoading(false); }
    void load();
    return () => { ++generation.current; flight.current = false; };
  }, [identity, active]);
  const edited = Object.values(drafts).some(value => draftEdits[value.kind] && hasDraftInput(value));
  useEffect(() => { onBusyChange?.(busy || loading || uncertain || edited || receiptDirty); return () => onBusyChange?.(false); }, [busy, loading, uncertain, edited, receiptDirty]);
  useEffect(() => { onDirtyChange?.(edited || busy || uncertain || receiptDirty); return () => onDirtyChange?.(false); }, [edited, busy, uncertain, receiptDirty, onDirtyChange]);
  const locked = !active || busy || loading || uncertain || stale || receiptDirty || !workspace;
  const change = patch => { if (!locked) { setDraft(value => ({ ...value, ...patch })); setDraftEdits(value => ({ ...value, [draft.kind]: true })); setNotice(''); } };
  const save = async () => {
    if (flight.current || !active || !workspace || stale || receiptDirty) return;
    const started = identity, token = generation.current, operation = {}; setError(''); setNotice('');
    try {
      if (!pending.current) {
        const common = { requestId: crypto.randomUUID(), storeId: actor.storeId, customerId: customer.id, customerRevision: workspace.customer.revision ?? 0, expectedRevision: workspace.revision, confirmed: true, kind: draft.kind };
        if (draft.kind === 'charge') {
          const separator = draft.basis.indexOf(':'), kind = draft.basis.slice(0, separator), id = separator < 0 ? '' : draft.basis.slice(separator + 1);
          if (draft.basis && (!id || !['visit', 'sale'].includes(kind))) throw new Error('연결할 방문·판매를 다시 선택해주세요.');
          pending.current = Object.freeze({ ...common, visitId: kind === 'visit' ? id : null, saleEntryId: kind === 'sale' ? id : null, date: draft.date, amount: parseWonInput(draft.amount), label: draft.label.trim() });
        } else if (draft.kind === 'reverse') pending.current = Object.freeze({ ...common, originalEntryId: draft.originalEntryId, reason: draft.reason.trim() });
        else pending.current = Object.freeze({ ...common, chargeId: draft.chargeId, [draft.kind === 'cash' ? 'cashEntryId' : 'benefitEntryId']: draft.sourceId, amount: parseWonInput(draft.amount) });
      }
      flight.current = operation; setBusy(true);
      const next = await api.save(pending.current);
      if (!valid(started, token)) return;
      assertWorkspace(next, customer, actor.storeId);
      setWorkspace(next); pending.current = null; setUncertain(false);
      // Clear only the submitted form; other kinds keep their own unsaved
      // amounts and source choices in this customer workspace.
      setDraft({ ...blank(), kind: draft.kind });
      setDraftEdits(value => ({ ...value, [draft.kind]: false }));
      setDraftKind(Object.values(drafts).find(value => value.kind !== draft.kind && draftEdits[value.kind] && hasDraftInput(value))?.kind ?? draft.kind);
      setDraftOpen(false); setNotice(next.idempotent ? '저장된 기록을 확인했습니다. 중복 기록하지 않았습니다.' : '장부에 저장했습니다.');
    } catch (failure) {
      if (valid(started, token)) {
        if (/^CUSTOMER_SETTLEMENT_(AUTH|INPUT|CUSTOMER|STALE|BASIS|SOURCE|EXCESS|DUPLICATE|REVERSED)$/.test(failure.code ?? '')) { pending.current = null; setStale(true); }
        setUncertain(!!pending.current);
        setError(pending.current ? '저장 결과를 확인하지 못했습니다. 새로 기록하지 말고 같은 요청으로 결과를 확인해주세요.' : failure.message || '입력을 확인해주세요.');
      }
    } finally { if (flight.current === operation) flight.current = false; if (valid(started, token)) setBusy(false); }
  };
  const view = workspace ? visitSettlementView(workspace, visitId) : null;
  const selectedVisit = workspace?.visits.find(row => row.id === visitId);
  const missingVisit = !!visitId && !selectedVisit;
  const charges = view?.charges ?? [], openCharges = charges.filter(row => ['unpaid', 'partial'].includes(row.status) && Number.isSafeInteger(row.outstanding) && row.outstanding > 0);
  const entries = view?.entries ?? [], reversed = new Set(entries.filter(row => row.kind === 'reverse').map(row => row.command.originalEntryId));
  const entryLabel = row => {
    const charge = charges.find(item => item.id === (row.kind === 'charge' ? row.id : row.command.chargeId));
    return `${charge ? `${charge.date} · ${charge.label} · ` : ''}${kinds[row.kind] ?? '기록'} · ${money(row.command.amount)} · ${recordNumber(row.id)}`;
  };
  const selectedCharge = openCharges.find(row => row.id === draft.chargeId);
  const startStep = (kind, row = null) => {
    if (locked || edited || missingVisit) return;
    setReceiptOpen(false);
    setDraftOpen(true);
    const visit = row ? row.visit : selectedVisit;
    setDraft({ ...blank(), kind, ...(kind === 'charge' && visit ? { basis: `visit:${visit.id}`, date: visit.date } : {}),
      ...(['cash', 'benefit'].includes(kind) && (row?.charge || openCharges.length === 1) ? { chargeId: row?.charge?.id ?? openCharges[0].id } : {}),
      ...(kind === 'reverse' && row?.charge ? { originalEntryId: row.charge.id } : {}) });
    setDraftEdits(value => ({ ...value, [kind]: false }));
    setNotice('');
  };
  const receiptSaved = saved => {
    onCashSaved?.(saved);
    // Clear the cash draft before offering allocation. Never automatically apply a payment.
    setReceiptDirty(false); setReceiptOpen(false); void load();
    setDraftOpen(true);
    setDraft({ ...blank(), kind: 'cash', sourceId: saved.id, chargeId: openCharges.length === 1 ? openCharges[0].id : '' });
    setDraftEdits(value => ({ ...value, cash: true }));
  };
  useEffect(() => {
    if (initialEntry !== 'charge' || autoEntryStarted.current || locked || edited || missingVisit) return;
    autoEntryStarted.current = true; startStep('charge');
  }, [initialEntry, active, loading, workspace, locked, edited, missingVisit]);
  const customerCaption = customerIdentityLabel(customer);
  return <div>
    <div className="customer-settlement-heading"><strong>{customerIdentityLabel(customer)}</strong><button type="button" disabled={busy || loading || uncertain || receiptDirty} onClick={load}>새로고침</button></div>
    {!draftOpen && (busy || loading) && <p role="status">{busy ? '같은 요청의 저장 결과를 확인하고 있습니다…' : '고객별 청구·충당을 확인하고 있습니다…'}</p>}
    {!draftOpen && error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {workspace && <>
      <div className="visit-ledger-actions">
        <button type="button" className="primary-button" disabled={locked || edited || missingVisit} onClick={() => startStep('charge')}>관리비 입력</button>
        {cashApi?.save && <button type="button" disabled={locked || edited || missingVisit} onClick={() => { setReceiptVisitId(visitId); setReceiptOpen(true); }}>받은 돈 기록</button>}
        <button type="button" disabled={locked || edited || !openCharges.length} onClick={() => startStep('cash')}>받은 돈 연결</button>
        <button type="button" disabled={locked || edited || !openCharges.length} onClick={() => startStep('benefit')}>사용한 이용권 연결</button>
        {edited && <button type="button" disabled={busy || loading} onClick={() => setDraftOpen(true)}>작성 중인 금액 이어쓰기</button>}
        <WorkbookExportButton allowed={getStaffWorkRole(actor) === 'director'} disabled={locked} scopeKey={identity} label="고객 이용·정산 Excel 내려받기" build={() => settlementWorkbook({workspace,view,customer,role:getStaffWorkRole(actor),visitId})} />
      </div>
      <LedgerBalanceStrip benefits={workspace.summary?.benefits} needsRefresh={loading || stale || uncertain} />
      <VisitLedgerTable workspace={workspace} visitId={visitId} customer={customer} locked={locked || edited || missingVisit} onEntry={startStep}
        onReceipt={cashApi?.save ? row => { setReceiptVisitId(row.visit?.id ?? ''); setReceiptOpen(true); } : null} onNavigate={onNavigate} />
      <details className="customer-ledger-details"><summary>잔액 조건·수납 합계·방문 선택</summary>
        <h3>{visitId ? '선택 방문 정산' : '고객 전체 정산'}</h3>
        <div className="visit-settlement-toolbar">
          <label>정산할 방문<select aria-label="정산할 방문" disabled={locked || edited} value={visitId} onChange={event => { setVisitId(event.target.value); setReceiptOpen(false); }}>
            <option value="">고객 전체 · 방문 없는 판매 포함</option>{workspace.visits.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
            {missingVisit && <option value={visitId}>이 방문의 현재 상태 확인 필요</option>}
          </select></label>
          {onNavigate && <><button type="button" disabled={locked || edited || missingVisit} onClick={() => onNavigate(customer, 'records', visitId || null)}>방문·차트 열기</button>
            <button type="button" disabled={locked || edited || missingVisit} onClick={() => onNavigate(customer, 'benefits', visitId || null)}>판매·이용권 사용</button></>}
        </div>
        <p className="visit-settlement-state">{visitId ? '선택 방문' : '고객 전체'} · {view.state === 'unconfirmed' ? '청구 미확정 · 외상으로 확정하지 않았습니다.' : view.state === 'review_required' ? '환급·원기록 변경 확인 필요' : view.state === 'settled' ? '청구 충당 완료' : '남은 외상 있음'}</p>
        <dl className="customer-settlement-totals">{Object.entries({ charged: '확정한 관리비', cashApplied: '연결한 받은 돈', benefitApplied: '연결한 이용권 사용', outstanding: '남은 미수' }).map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{money(view.totals[key])}</dd></div>)}</dl>
        <section aria-label="고객 전체 이용·수납 요약"><p>전체 실제 수납 {money(workspace.summary?.receipt)} · 전체 환급 {money(workspace.summary?.refund)}</p>
        <CustomerSettlementBalances benefits={workspace.summary?.benefits} needsRefresh={loading || stale || uncertain}
          onManage={onNavigate ? () => onNavigate(customer, 'benefits', visitId || null) : undefined} navigationDisabled={locked || edited || missingVisit} /></section>
      </details>
      {missingVisit && <p role="alert">선택했던 방문이 현재 목록에 없습니다. 다른 방문으로 자동 연결하지 않습니다.</p>}
      <dialog ref={receiptDialog} className="ledger-entry-dialog" aria-label="받은 돈 기록" onCancel={event => { event.preventDefault(); if (!receiptDirty) setReceiptOpen(false); }}>
        <header><div><h3>받은 돈 기록</h3><p className="ledger-entry-context">{customerCaption}</p></div><button type="button" disabled={receiptDirty} onClick={() => setReceiptOpen(false)}>닫기</button></header>
        {receiptOpen && <VisitReceiptForm key={receiptVisitId} api={cashApi} actor={actor} customerId={customer.id} visitId={receiptVisitId}
          active={active && !busy && !loading && !uncertain && !stale && !edited && !missingVisit} onStateChange={setReceiptDirty} onSaved={receiptSaved} />}
      </dialog>
      <dialog ref={entryDialog} className="ledger-entry-dialog" aria-label="관리비·수납 연결·정정 입력" onCancel={event => { event.preventDefault(); if (!busy && !uncertain) setDraftOpen(false); }}>
      <header><div><h3>{kinds[draft.kind]}</h3><p className="ledger-entry-context">{customerCaption}{draft.kind === 'charge' && draft.date ? ` · ${draft.date}` : ''}</p></div><button type="button" disabled={busy || uncertain} onClick={() => setDraftOpen(false)}>닫기</button></header>
      {error && <p role="alert">{error}</p>}{(busy || loading) && <p role="status">저장 결과를 확인하고 있습니다…</p>}
      {stale && <button type="button" disabled={busy || loading || uncertain} onClick={load}>현재 장부 다시 읽기</button>}
      <form ref={formRef} aria-label="고객별 청구·충당 기록" onSubmit={event => { event.preventDefault(); void save(); }}>
        <fieldset disabled={locked || missingVisit}><legend>장부 기록</legend>
          <label>기록 종류<select aria-label="기록 종류" value={draft.kind} onChange={event => { setDraftKind(event.target.value); setError(''); setNotice(''); }}>{Object.entries(kinds).map(([value, label]) => <option key={value} value={value}>{label}{draftEdits[value] && hasDraftInput(drafts[value]) ? ' · 작성 중' : ''}</option>)}</select></label>
          {draft.kind === 'charge' ? <>
            <label className="ledger-entry-date">관리 날짜<input type="date" required value={draft.date} onChange={event => change({ date: event.target.value })} /></label><label className="ledger-entry-description">관리 내용<input required maxLength={120} placeholder="예: 얼굴 관리" value={draft.label} onChange={event => change({ label: event.target.value })} /></label>
            <details className="ledger-optional-link"><summary>방문·판매 연결 (선택)</summary><label>연결할 기록<select value={draft.basis} onChange={event => change({ basis: event.target.value })}><option value="">연결 없이 직접 기록</option>{(workspace.visits ?? []).filter(row => !visitId || row.id === visitId).map(row => <option key={`visit:${row.id}`} value={`visit:${row.id}`}>방문 · {row.label}</option>)}{(workspace.sales ?? []).filter(row => !visitId || row.visitId === visitId).map(row => <option key={`sale:${row.id}`} value={`sale:${row.id}`}>판매 · {row.date} · {row.label}</option>)}</select></label><p>기존 기록이 없어도 관리 날짜·내용·금액만으로 저장할 수 있습니다.</p></details>
            <p className="ledger-entry-hint">할인을 반영한 최종 관리비를 적어 주세요. 받은 돈과 이용권 차감은 저장 후 연결합니다.</p></>
          : draft.kind === 'reverse' ? <><label>정정할 원기록<select required value={draft.originalEntryId} onChange={event => change({ originalEntryId: event.target.value })}><option value="">원기록 선택</option>{entries.filter(row => row.kind !== 'reverse' && !reversed.has(row.id)).map(row => <option key={row.id} value={row.id}>{entryLabel(row)}</option>)}</select></label><label>정정 사유<input required maxLength={120} value={draft.reason} onChange={event => change({ reason: event.target.value })} /></label><p>{visitId ? '선택 방문에 연결된 청구·충당만 정정합니다. ' : '고객 전체의 청구·충당을 정정합니다. '}원기록은 이력에 남습니다. 실제 카드 환급이나 혜택 원장 취소는 실행하지 않습니다.</p></>
          : <><label>충당할 청구<select required value={draft.chargeId} onChange={event => change({ chargeId: event.target.value, sourceId: '' })}><option value="">청구 선택</option>{openCharges.map(row => <option key={row.id} value={row.id}>{row.date} · {row.label} · 외상 {money(row.outstanding)} · {recordNumber(row.id)}</option>)}</select></label>
            {draft.kind === 'cash' ? <label>기존 실제 수납<select required value={draft.sourceId} onChange={event => change({ sourceId: event.target.value })}><option value="">수납 선택</option>{(workspace.availableCash ?? []).filter(row => !row.reviewRequired && Number.isSafeInteger(row.available) && row.available > 0).map(row => <option key={row.id} value={row.id}>{row.date} · {CASH_METHODS[row.method] ?? row.method} · 미충당 {money(row.available)} · {recordNumber(row.id)}</option>)}</select></label>
            : <label>기존 혜택 사용 기록<select required value={draft.sourceId} onChange={event => change({ sourceId: event.target.value })}><option value="">사용 기록 선택</option>{(workspace.availableBenefits ?? []).filter(row => row.available && selectedCharge?.visitId && row.visitId === selectedCharge.visitId).map(row => <option key={row.id} value={row.id}>{row.programName} · {row.benefitType === 'balance' ? '금액충전권' : '횟수권'} · 사용 {benefitUsage(row)} · {row.availableAmount === null ? '원화 금액 직접 확인' : `원화 미충당 ${money(row.availableAmount)}`} · {recordNumber(row.id)}</option>)}</select></label>}
            <p>선택 고객의 기록만 연결합니다. {draft.kind === 'benefit' ? '이미 사용한 혜택의 원화 충당액을 직접 확인합니다. 혜택을 다시 차감하거나 새로 지급하지 않습니다.' : '한 수납은 같은 고객의 여러 청구에 나누어 충당할 수 있습니다.'}{selectedCharge && ` 남은 외상 ${money(selectedCharge.outstanding)}.`}</p></>}
          {draft.kind !== 'reverse' && <div className={draft.kind === 'charge' ? 'ledger-entry-amount' : undefined}><label>{draft.kind === 'charge' ? '관리비' : '이번에 연결할 금액'}<MoneyField aria-label={draft.kind === 'charge' ? '관리비' : '이번에 연결할 금액'} draft={draft.amount} onDraftChange={amount => change({ amount })} required min={draft.kind === 'charge' ? 0 : 1} /></label>
            {draft.kind === 'charge' && <button type="button" className="quiet-button" onClick={() => change({amount:'0'})}>0원 입력</button>}</div>}
        </fieldset>
        <div className="ledger-entry-actions" role="group" aria-label="장부 입력 작업">
          <button type="button" disabled={busy || loading || uncertain} onClick={() => { setDraft({ ...blank(), kind: draft.kind }); setDraftEdits(value => ({ ...value, [draft.kind]: false })); setError(''); setNotice(''); }}>정산 입력 비우기</button>
          <button type="submit" className="primary-button" disabled={!active || busy || loading || stale || receiptDirty || missingVisit || !workspace}>{busy ? '저장 중…' : uncertain ? '같은 요청으로 결과 확인' : '저장'}</button>
        </div>
      </form>
      </dialog>
      <details><summary>{visitId ? '선택 방문' : '고객 전체'} 청구·충당 정정 이력 {entries.length}건</summary><ul>{entries.map(row => <li key={row.id}>{row.kind === 'reverse' ? `정정 · ${row.command.reason} · ${recordNumber(row.id)}` : entryLabel(row)}{reversed.has(row.id) ? ' · 정정됨' : ''}</li>)}</ul></details>
    </>}
  </div>;
}
