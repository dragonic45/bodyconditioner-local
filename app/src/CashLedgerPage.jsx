import { LOCAL_DISTRIBUTION } from "./domain/appEdition.js";
import { WorkbookExportButton } from './WorkbookExportButton.jsx';
import { cashWorkbook } from './domain/businessWorkbookReports.js';
import { isStaffManager } from './staffRoute.js';
import { isStoreManagerActor } from './domain/masterStoreAccess.js';
import { cashLedgerPrintReport } from './domain/ledgerPrint.js';
import { LedgerPrintButton } from './LedgerPrint.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CASH_METHODS, CASH_KINDS, activeCashEntries, refundableCashAmount, summarizeCashLedger } from './domain/cashLedger.js';
import { isCustomerListArchived } from './domain/customerListArchive.js';
import { MoneyField } from './MoneyField.jsx';
import { formatWon, parseWonInput } from './money.js';
import { shopDateKey } from './shopDate.js';
import { buildCustomerCashComparison } from './domain/customerCashView.js';
import { CustomerCashStatement } from './CustomerCashStatement.jsx';
import { TossReceiptInbox } from './TossReceiptInbox.jsx';
import { TossReceiptComparison } from './TossReceiptComparison.jsx';
import { TossLiveComparison } from './TossLiveComparison.jsx';
import { DailyCashComparison } from './DailyCashComparison.jsx';
import { CashSummaryTransfer } from './CashSummaryTransfer.jsx';
import { CustomerSettlementPanel } from './CustomerSettlementPanel.jsx';
import { CustomerLedgerPanel } from './CustomerLedgerPanel.jsx';
import { StoreVisitLedger } from './StoreVisitLedger.jsx';
import { TerminalLedgerApproval } from './customer-terminal/TerminalLedgerApproval.jsx';
import './cashLedger.css';
import './pcVisualSystem.css';
import './ledgerWorkspaceRedesign.css';

const blank = (customerId, visitId) => ({ kind: 'receipt', customerId: customerId ?? '', visitId: visitId ?? '',
  date: shopDateKey(new Date()), method: 'card', amount: '', referenceId: '', memo: '' });
const signedWon = value => value < 0 ? `-${formatWon(-value)}` : formatWon(value);
export function CashLedgerPage({ api, actor, customers, visits = [], salesLedgerEntries = [], storeName = '', programs = [], signatureApi = null, renderWallet = null, walletRequest = null, onOpenSignatures = null, initialCustomerId = null, initialVisitId = null, active = true, onDirtyChange, onNavigate, onCustomerChange = null, visitGroups = null }) {
  const scope = JSON.stringify([actor?.storeId, actor?.id, actor?.authGrantId, isStoreManagerActor(actor)]);
  const [draft, setDraft] = useState(() => blank(initialCustomerId, initialVisitId));
  const [rows, setRows] = useState([]), [storeCharges, setStoreCharges] = useState(null), [loadedScope, setLoadedScope] = useState(null), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const loaded = loadedScope === scope;
  const [loading, setLoading] = useState(false), [busy, setBusy] = useState(false), [edited, setEdited] = useState(false);
  const [from, setFrom] = useState(() => !initialCustomerId && !initialVisitId && api?.settlement?.load ? `${shopDateKey().slice(0, 8)}01` : shopDateKey()), [to, setTo] = useState(() => shopDateKey(new Date()));
  const [filter, setFilter] = useState(initialCustomerId ?? '');
  const customerWorkspaceAvailable = !!(api?.settlement?.load && api?.settlement?.save);
  const [view, setView] = useState(api?.ledger ? 'settlement' : customerWorkspaceAvailable ? initialCustomerId || initialVisitId ? 'settlement' : 'visits' : 'ledger'), [statementOpen, setStatementOpen] = useState(false);
  const [tossBusy, setTossBusy] = useState(false);
  const [settlementDirty, setSettlementDirty] = useState(false), [walletDirty, setWalletDirty] = useState(false);
  const [detailedDirty, setDetailedDirty] = useState(false), [detailedBusy, setDetailedBusy] = useState(false);
  const [walletTarget, setWalletTarget] = useState(null);
  const walletToken = useRef(null);
  useEffect(() => {
    if (!walletRequest || walletToken.current === walletRequest.token) return;
    walletToken.current = walletRequest.token;
    const target = { customerId: walletRequest.customerId, visitId: walletRequest.visitId };
    if (walletRequest.view === 'settlement') { setSettlementTarget(target); setView('settlement'); }
    else { setWalletTarget(target); setView('wallet'); }
  }, [walletRequest]);
  const [settlementTarget, setSettlementTarget] = useState(null);
  const previousSelection = useRef(JSON.stringify([initialCustomerId, initialVisitId]));
  useEffect(() => {
    const selected = JSON.stringify([initialCustomerId, initialVisitId]);
    if (previousSelection.current === selected) return;
    previousSelection.current = selected;
    setSettlementTarget({ customerId: initialCustomerId, visitId: initialVisitId });
    if (view === 'wallet') setWalletTarget({ customerId: initialCustomerId, visitId: initialVisitId });
  }, [initialCustomerId, initialVisitId, view]);
  const [settlementCustomerId, setSettlementCustomerId] = useState(null);
  const customerChangeRef = useRef(onCustomerChange);
  customerChangeRef.current = onCustomerChange;
  const selectWorkspaceCustomer = useCallback(customerId => {
    if (!active || view !== 'settlement' || !api?.ledger) return;
    setSettlementCustomerId(customerId);
    customerChangeRef.current?.(customerId);
  }, [active, view, !!api?.ledger]);
  const selectDetailedCustomer = useCallback(customerId => {
    if (!active || view !== (api?.ledger ? 'settlement-detail' : 'settlement')) return;
    setSettlementCustomerId(customerId);
    customerChangeRef.current?.(customerId);
  }, [active, view, !!api?.ledger]);
  const current = useRef(), mounted = useRef(false), busyRef = useRef(false), pending = useRef(null), sequence = useRef(0);
  current.current = { scope, active, api };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const valid = started => mounted.current && current.current.active && current.current.scope === started;
  const load = async () => {
    if (!active || !api || busyRef.current || tossBusy) return;
    const started = scope, token = ++sequence.current; setLoading(true); setLoadedScope(null); setError('');
    try { const result = await api.load(); if (valid(started) && token === sequence.current) { setRows(result.entries); setStoreCharges(Array.isArray(result.settlementCharges) ? result.settlementCharges : null); setLoadedScope(started); } }
    catch (failure) { if (valid(started) && token === sequence.current) setError(failure.message || '장부를 읽지 못했습니다. 다시 확인해주세요.'); }
    finally { if (mounted.current && current.current.scope === started && token === sequence.current) setLoading(false); }
  };
  useEffect(() => {
    setRows([]); setStoreCharges(null); setLoadedScope(null); pending.current = null; setDraft(blank(initialCustomerId, initialVisitId)); setEdited(false);
    return () => { sequence.current += 1; };
  }, [scope]);
  // The customer workspace already reads its own scoped cash and benefit snapshot.
  // Do not load the whole store ledger before showing that customer.
  const customerView = ['settlement', 'settlement-detail', 'wallet'].includes(view);
  const needsStoreLedger = !customerView;
  useEffect(() => {
    if (active && needsStoreLedger) void load();
    else setLoading(false);
    return () => { sequence.current += 1; };
  }, [scope, active, needsStoreLedger]);
  useEffect(() => { onDirtyChange?.(edited || busy || tossBusy || settlementDirty || walletDirty || detailedDirty || detailedBusy); return () => onDirtyChange?.(false); }, [edited, busy, tossBusy, settlementDirty, walletDirty, detailedDirty, detailedBusy, onDirtyChange]);
  useEffect(() => { setStatementOpen(false); }, [settlementCustomerId, view]);
  const localCustomers = customers.filter(row => row.storeId === actor.storeId && !row.deletedAt && !isCustomerListArchived(row));
  const selectWalletContext = ({ customerId, visitId }) => {
    if (!active || view !== 'wallet' || !localCustomers.some(row => row.id === customerId)) return false;
    const visit = visits.find(row => row.id === visitId && row.customerId === customerId && row.storeId === actor.storeId && !row.deletedAt);
    const target = { customerId, visitId: visit?.id ?? null };
    if (customerChangeRef.current?.(customerId, target) === false) return false;
    setWalletTarget(target);
    return true;
  };
  const customerName = id => customers.find(row => row.id === id && row.storeId === actor.storeId)?.name ?? '정리된 고객';
  const available = activeCashEntries(rows), voided = new Set(rows.filter(row => row.kind === 'void').map(row => row.referenceId));
  const referenceOptions = available.filter(row => row.kind === 'receipt' && row.customerId === draft.customerId && refundableCashAmount(rows, row.id) > 0);
  const selectedVisits = visits.filter(row => row.customerId === draft.customerId && row.storeId === actor.storeId && !row.deletedAt);
  let totals = null, periodTotal = null, totalError = '';
  try {
    if (from && to && from > to) throw new Error('조회 시작일이 종료일보다 늦습니다. 기간을 확인해주세요.');
    totals = summarizeCashLedger(rows, { from, to, customerId: filter });
    periodTotal = Object.values(totals).reduce((sum, item) => ({ receipt: sum.receipt + item.receipt, refund: sum.refund + item.refund, net: sum.net + item.net }), { receipt: 0, refund: 0, net: 0 });
    if (!Object.values(periodTotal).every(Number.isSafeInteger)) throw new Error('합계가 계산 범위를 넘었습니다. 조회 기간을 줄여주세요.');
  } catch (failure) { totalError = failure.message; periodTotal = null; }
  const shown = loaded && !error ? rows.filter(row => (!from || row.date >= from) && (!to || row.date <= to) && (!filter || row.customerId === filter)) : [];
  const selectedCustomer = localCustomers.find(c => c.id === filter);
  const statementCustomer = customerView ? localCustomers.find(c => c.id === (view === 'wallet' ? walletTarget?.customerId : settlementCustomerId)) : selectedCustomer;
  let comparison = [], comparisonError = '';
  if (active && loaded && !error && selectedCustomer && view === 'comparison') {
    try { comparison = buildCustomerCashComparison({ storeId: actor.storeId, customer: selectedCustomer, from, to, visits, sales: salesLedgerEntries, entries: rows }); }
    catch (failure) { comparisonError = failure.message; }
  }
  const locked = !active || !loaded || busy || loading || !!pending.current;
  const canPrintStoreLedger = actor?.authenticated === true && isStoreManagerActor(actor) && !locked && !tossBusy && !edited
    && !error && !totalError && (!filter || !!selectedCustomer);
  const change = patch => { if (locked) return; setDraft(value => ({ ...value, ...patch })); setEdited(true); setNotice(''); };
  const save = async () => {
    if (busyRef.current || loading || !active || !api || !loaded) return;
    const started = scope; setError(''); setNotice('');
    try {
      if (!pending.current) {
        const common = { requestId: crypto.randomUUID(), storeId: actor.storeId, kind: draft.kind, customerId: draft.customerId, date: draft.date, memo: draft.memo.trim() };
        pending.current = draft.kind === 'void' ? { ...common, referenceId: draft.referenceId } : {
          ...common, amount: parseWonInput(draft.amount), method: draft.method,
          ...(draft.visitId ? { visitId: draft.visitId } : {}), ...(draft.kind === 'refund' ? { referenceId: draft.referenceId } : {}),
        };
      }
      busyRef.current = true; setBusy(true);
      const saved = await api.save(pending.current);
      if (!valid(started)) return;
      setRows(value => [saved, ...value.filter(row => row.id !== saved.id)]);
      pending.current = null; setDraft(blank(saved.customerId, saved.visitId)); setEdited(false);
      setNotice('장부에 저장했습니다. 기존 판매·혜택 내역은 그대로입니다.');
    } catch (failure) {
      if (valid(started)) {
        // Known validation failures have no committed event. Unknown outcomes keep the same immutable request.
        if (/^(CASH_(INPUT|CUSTOMER|VISIT|REFERENCE|REFUND|HAS_REFUND|TOPUP_LINKED)|DATE|invalid_won|unsafe_won)/.test(failure.code ?? '')) pending.current = null;
        setError(failure.message || '저장 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인해주세요.');
      }
    } finally { busyRef.current = false; if (mounted.current && current.current.scope === started) setBusy(false); }
  };
  const cancelRecord = row => {
    if (locked || edited && !window.confirm('작성 중인 입력을 닫고 기록 취소 사유를 작성할까요?')) return;
    setDraft({ ...blank(row.customerId), kind: 'void', referenceId: row.id }); setEdited(true); setNotice('');
  };
  const chooseView = next => {
    if (busyRef.current || pending.current || tossBusy || settlementDirty || walletDirty || detailedDirty || detailedBusy) return;
    // Keep the ledger form mounted only in its own tab, and retain its draft
    // state when looking at the read-only comparison.
    setView(next);
    if (next === 'visits' && view !== 'settlement') void load();
  };
  const detailViewLabel = { comparison: '판매·수납 대조', 'daily-comparison': '일일 수납 대조', 'toss-comparison': '토스 내역 대조', 'toss-live-comparison': '토스 실제 내역 대조', toss: '토스 수납 도착함', summary: '본사 합계 전달' }[view];
  return <section className="workspace-page cash-ledger pc-work-surface ledger-workspace-redesign" aria-label="장부">
    <header className="cash-ledger-topbar">
      <div className="cash-ledger-topline">
        <h1>장부</h1>
        <div className="cash-ledger-views" aria-label="장부 보기">
          <button type="button" aria-pressed={view === 'ledger'} disabled={busy || tossBusy || !!pending.current} onClick={() => chooseView('ledger')}>수납·환급 기록</button>
          {customerWorkspaceAvailable && <>
            <button type="button" aria-pressed={view === 'visits'} disabled={!active || busy || tossBusy || !!pending.current} onClick={() => chooseView('visits')}>방문별 장부</button>
            <button type="button" aria-pressed={view === 'settlement'} disabled={!active || busy || tossBusy || !!pending.current} onClick={() => chooseView('settlement')}>고객별 장부</button>
          </>}
          <button type="button" className="cash-ledger-statement" disabled={!active || (!customerView && (!loaded || !!error)) || loading || busy || tossBusy || !!pending.current || !statementCustomer || from > to || !from || !to || !api?.loadCustomer}
            onClick={() => setStatementOpen(true)}>고객용 내역서</button>
        </div>
        <details className="cash-ledger-advanced" data-active={detailViewLabel ? 'true' : undefined}>
          <summary title={detailViewLabel}>장부 도구</summary>
          <div className="cash-ledger-views" aria-label="상세 장부 보기">
            <button type="button" aria-pressed={view === 'comparison'} disabled={busy || tossBusy || !!pending.current} onClick={() => chooseView('comparison')}>판매·수납 대조</button>
            {api?.load && <button type="button" aria-pressed={view === 'daily-comparison'} disabled={!active || busy || tossBusy || !!pending.current} onClick={() => chooseView('daily-comparison')}>일일 수납 대조</button>}
            {!LOCAL_DISTRIBUTION && api?.toss?.load && <button type="button" aria-pressed={view === 'toss-comparison'} disabled={!active || busy || tossBusy || !!pending.current} onClick={() => chooseView('toss-comparison')}>토스 내역 대조</button>}
            {!LOCAL_DISTRIBUTION && api?.tossLive?.load && <button type="button" aria-pressed={view === 'toss-live-comparison'} disabled={!active || busy || tossBusy || !!pending.current} onClick={() => chooseView('toss-live-comparison')}>토스 실제 내역 대조</button>}
            {!LOCAL_DISTRIBUTION && api?.toss && <button type="button" aria-pressed={view === 'toss'} disabled={busy || tossBusy || !!pending.current} onClick={() => chooseView('toss')}>토스 수납 도착함</button>}
            {!LOCAL_DISTRIBUTION && api?.summary && <button type="button" aria-pressed={view === 'summary'} disabled={busy || tossBusy || !!pending.current} onClick={() => chooseView('summary')}>본사 합계 전달</button>}
          </div>
        </details>
      </div>
      <div className="cash-ledger-actions">
        {!customerView && !['daily-comparison', 'toss-live-comparison'].includes(view) && <button type="button" disabled={loading || busy || tossBusy || !active} onClick={load}>장부 새로고침</button>}
        {view === 'ledger' && <LedgerPrintButton available={canPrintStoreLedger && !!periodTotal && rows.every(row => row.storeId === actor.storeId)}
          scope={JSON.stringify([scope, from, to, filter, storeName, selectedCustomer?.name])} revision={rows}
          build={() => cashLedgerPrintReport({ storeName, from, to, customerName: selectedCustomer?.name, rows: shown, nameForCustomer: customerName, voided, totals: periodTotal })} />}
        {view === 'ledger' && <WorkbookExportButton allowed={isStaffManager(actor?.role)} disabled={locked || !!error || !!totalError || from > to} scopeKey={JSON.stringify([scope,from,to,filter,active])} label="수납·환급 Excel 내려받기" build={() => cashWorkbook({rows:shown,customers,role:actor.role,storeId:actor.storeId,from,to,customerId:filter,voided})} />}
        <TerminalLedgerApproval key={scope} api={signatureApi} available={active && actor?.authenticated === true && actor.role === 'director'}
          disabled={busy || tossBusy || !!pending.current} />
      </div>
    </header>
    {!customerView && view !== 'visits' && <p className="cash-ledger-note">실제로 받은 돈과 돌려준 돈을 적습니다.</p>}
    {(loading || busy) && <p role="status">{busy ? '장부에 저장하고 있습니다…' : '장부를 확인하고 있습니다…'}</p>}
    {(error || totalError) && <p role="alert">{error || totalError}</p>}{notice && <p role="status">{notice}</p>}
    {!customerView && !['toss', 'toss-comparison', 'toss-live-comparison', 'daily-comparison', 'summary'].includes(view) && <div className="cash-ledger-filters"><label>시작<input type="date" value={from} onChange={event => { setFrom(event.target.value); setStatementOpen(false); }} /></label><label>종료<input type="date" value={to} onChange={event => { setTo(event.target.value); setStatementOpen(false); }} /></label>
      <label>조회 고객<select aria-label="조회 고객" value={filter} onChange={event => { setFilter(event.target.value); setStatementOpen(false); }}><option value="">매장 전체</option>{localCustomers.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      {view === 'visits' && <div className="ledger-period-buttons"><button type="button" onClick={() => { setFrom(shopDateKey()); setTo(shopDateKey()); }}>오늘</button><button type="button" onClick={() => { setFrom(`${shopDateKey().slice(0, 8)}01`); setTo(shopDateKey()); }}>이번 달</button><button type="button" onClick={() => { setFrom(''); setTo(''); }}>전체 기간</button></div>}</div>}
    {view === 'visits' && loaded && !error && <StoreVisitLedger customers={localCustomers} visits={visits} charges={storeCharges} actor={actor} from={from} to={to} customerId={filter} storeName={storeName} canPrint={canPrintStoreLedger} locked={!active || busy || tossBusy || !!pending.current}
      onOpen={target => { setSettlementTarget(target); chooseView('settlement'); }} />}

    {!LOCAL_DISTRIBUTION && view === 'toss' && api?.toss && <TossReceiptInbox key={scope} api={api.toss} actor={actor} customers={customers} visits={visits} active={active} onBusyChange={setTossBusy} onLedgerChanged={entries => {
      sequence.current += 1; setLoading(false); setRows(entries); setLoadedScope(scope); setError('');
    }} />}
    {api?.load && <div hidden={view !== 'daily-comparison'}><DailyCashComparison key={scope} read={api.load} actor={actor} active={active && view === 'daily-comparison'} onBusyChange={setTossBusy} /></div>}
    {!LOCAL_DISTRIBUTION && view === 'toss-comparison' && api?.toss?.load && <TossReceiptComparison key={scope} read={api.toss.load} actor={actor} active={active} onBusyChange={setTossBusy} />}
    {!LOCAL_DISTRIBUTION && view === 'toss-live-comparison' && api?.tossLive?.load && <TossLiveComparison key={scope} api={api.tossLive} actor={actor} customers={localCustomers} visits={visits} cashEntries={rows} active={active} onBusyChange={setTossBusy}
      onOpenSettlement={api?.settlement ? (customerId, visitId) => { if (!active || busy || tossBusy || settlementDirty || edited || pending.current) return; setSettlementTarget({ customerId, visitId }); setView('settlement'); } : undefined} onLedgerChanged={entries => {
      sequence.current += 1; setLoading(false); setRows(entries); setLoadedScope(scope); setError('');
    }} />}
    {api?.ledger && api?.settlement && <div hidden={view !== 'settlement'}><CustomerLedgerPanel key={JSON.stringify([scope, settlementTarget])}
      api={{ ...api.settlement, signatures: signatureApi }} ledgerApi={api.ledger} actor={actor} customers={customers} visits={visits} programs={programs} storeName={storeName}
      visitGroups={visitGroups}
      initialCustomerId={settlementTarget?.customerId || initialCustomerId || filter} initialVisitId={settlementTarget ? settlementTarget.visitId : initialVisitId}
      active={active && view === 'settlement'} onBusyChange={setTossBusy} onDirtyChange={setSettlementDirty} onCustomerChange={selectWorkspaceCustomer}
      onManage={renderWallet ? customer => { setWalletTarget({ customerId: customer.id }); setView('wallet'); } : null}
      onDetailed={customer => { setSettlementTarget({ customerId: customer.id }); setView('settlement-detail'); }} onSign={onOpenSignatures} /></div>}
    {view === 'wallet' && renderWallet && <section aria-label="충전·횟수권·포인트 세부 관리">
      <button type="button" disabled={walletDirty} onClick={() => { setSettlementTarget({ customerId: walletTarget?.customerId, visitId: walletTarget?.visitId }); chooseView('settlement'); }}>고객 장부로 돌아가기</button>
      {renderWallet(localCustomers.find(row => row.id === walletTarget?.customerId), walletTarget?.visitId, setWalletDirty, selectWalletContext)}
    </section>}
    {api?.settlement && <div hidden={api?.ledger ? view !== 'settlement-detail' : view !== 'settlement'}>
      {api?.ledger && <button type="button" disabled={settlementDirty || tossBusy} onClick={() => chooseView('settlement')}>고객 장부로 돌아가기</button>}<CustomerSettlementPanel key={JSON.stringify([scope, settlementTarget])} api={api.settlement} cashApi={api} actor={actor} customers={customers}
      initialCustomerId={settlementTarget?.customerId || initialCustomerId || filter} initialVisitId={settlementTarget ? settlementTarget.visitId : initialVisitId} initialEntry={settlementTarget?.entry} onNavigate={onNavigate} onCustomerChange={selectDetailedCustomer}
      onCashSaved={saved => { sequence.current += 1; setLoading(false); setRows(old => [saved, ...old.filter(row => row.id !== saved.id)]); setError(''); }}
      active={active && (api?.ledger ? view === 'settlement-detail' : view === 'settlement')} onBusyChange={api?.ledger ? setDetailedBusy : setTossBusy} onDirtyChange={api?.ledger ? setDetailedDirty : setSettlementDirty} /></div>}
    {!LOCAL_DISTRIBUTION && view === 'summary' && api?.summary && <CashSummaryTransfer key={scope} api={api.summary} actor={actor} active={active} onBusyChange={setTossBusy} />}
    {view === 'comparison' && <section className="cash-comparison" aria-label="고객별 판매·수납 대조">
      <p>선택 고객의 내부 판매와 실제 수납·환급을 방문별로 대조합니다. <strong>차이는 미수금이나 남은 이용권이 아닙니다.</strong> 판매는 원판매일, 수납·환급은 각 기록 날짜를 기준으로 합니다. 취소·정정은 원기록의 연결 관계를 반영합니다.</p>
      {!selectedCustomer && <p>위의 조회 고객에서 한 명을 선택해주세요. 매장 전체 판매 집계는 기존 관리기록 통계에서 확인합니다.</p>}
      {comparisonError && <p role="alert">{comparisonError}</p>}
      {active && loaded && !error && !comparisonError && selectedCustomer && <div className="cash-ledger-table"><table className="data-table"><caption>{selectedCustomer.name} · 판매·수납 대조</caption><thead><tr><th>방문</th><th>내부 판매</th><th>수납</th><th>환급</th><th>수납 − 환급</th><th>판매 − 순수납</th><th>확인</th></tr></thead><tbody>{comparison.map(row => <tr key={row.key}>
        <th>{row.label}<small>판매 {row.saleCount}건 · 수납/환급 {row.cashCount}건</small></th><td>{signedWon(row.sale)}</td><td>{formatWon(row.receipt)}</td><td>{formatWon(row.refund)}</td><td>{signedWon(row.net)}</td><td>{signedWon(row.difference)}</td>
        <td>{onNavigate && <button type="button" disabled={!active || busy || !!pending.current} onClick={() => onNavigate(selectedCustomer, 'benefits', row.visitId)}>판매·혜택</button>}</td>
      </tr>)}</tbody></table>{!comparison.length && <p>선택한 기간의 유효한 판매·수납 기록이 없습니다.</p>}</div>}
    </section>}
    {view === 'ledger' && <div className="cash-ledger-layout"><form onSubmit={event => { event.preventDefault(); void save(); }} aria-label="수납·환급 기록">
      <h2>{CASH_KINDS[draft.kind]} 기록</h2><fieldset disabled={locked}>
        <label>구분<select aria-label="장부 기록 구분" value={draft.kind} onChange={event => change({ kind: event.target.value, referenceId: '' })}>
          <option value="receipt">수납</option><option value="refund">환급</option>{draft.kind === 'void' && <option value="void">기록 취소</option>}</select></label>
        <label>고객<select required aria-label="수납 고객" value={draft.customerId} disabled={draft.kind === 'void'} onChange={event => change({ customerId: event.target.value, visitId: '', referenceId: '' })}>
          <option value="">고객 선택</option>{localCustomers.map(row => <option key={row.id} value={row.id}>{row.name} · {row.phone ?? ''}</option>)}</select></label>
        <label>기록 날짜<input required type="date" value={draft.date} onChange={event => change({ date: event.target.value })} /></label>
        {draft.kind !== 'void' && <><label>방문 연결<select aria-label="방문 연결" value={draft.visitId} onChange={event => change({ visitId: event.target.value })}><option value="">방문 연결 없음</option>{selectedVisits.map(row => <option key={row.id} value={row.id}>{row.date} · {row.id}</option>)}</select></label>
          {draft.kind === 'refund' && <label>환급할 원수납<select required value={draft.referenceId} onChange={event => change({ referenceId: event.target.value })}><option value="">원수납 선택</option>{referenceOptions.map(row => <option key={row.id} value={row.id}>{row.date} · {CASH_METHODS[row.method]} · 남은 {formatWon(refundableCashAmount(rows, row.id))} · {row.id.slice(-8)}</option>)}</select></label>}
          <label>수단<select value={draft.method} onChange={event => change({ method: event.target.value })}>{Object.entries(CASH_METHODS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <label>금액<MoneyField aria-label="수납 금액" draft={draft.amount} onDraftChange={value => change({ amount: value })} min={1} required /></label></>}
        {draft.kind === 'void' && <p>원기록 {draft.referenceId.slice(-8)}은 이력에 남고 합계에서 제외됩니다. 실제 환급은 실행되지 않습니다.</p>}
        <label>{draft.kind === 'void' ? '취소 사유' : '메모'}<input maxLength={500} required={draft.kind === 'void'} value={draft.memo} onChange={event => change({ memo: event.target.value })} /></label>
      </fieldset>
      <button type="submit" className="primary-button" disabled={busy || loading || !active || !loaded}>{busy ? '저장 중…' : pending.current ? '같은 요청으로 저장 결과 확인' : '장부에 저장'}</button>
      {!pending.current && <button type="button" disabled={busy} onClick={() => { setDraft(blank(initialCustomerId, initialVisitId)); setEdited(false); setError(''); }}>입력 비우기</button>}
    </form><div className="cash-ledger-records">
      {loaded && !error && !totalError && periodTotal && <section className="cash-ledger-summary" aria-label="선택 기간 수납 요약"><h2>선택 기간 합계</h2><p>{from || '처음'} ~ {to || '현재'} · {selectedCustomer?.name ?? '매장 전체'}</p>
        <dl><div><dt>받은 돈</dt><dd>{formatWon(periodTotal.receipt)}</dd></div><div><dt>돌려준 돈</dt><dd>{formatWon(periodTotal.refund)}</dd></div><div><dt>차액</dt><dd>{signedWon(periodTotal.net)}</dd></div></dl><small>취소한 기록은 제외합니다. 차액은 받은 돈에서 돌려준 돈을 뺀 금액입니다.</small>
      </section>}
      {loaded && !error && !totalError && totals && <details className="cash-ledger-methods"><summary>수단별 상세 합계</summary><div className="cash-ledger-table"><table className="data-table"><caption>기간별 수납·환급 합계 · 취소 기록 제외</caption><thead><tr><th>수단</th><th>수납</th><th>환급</th><th>차액</th></tr></thead><tbody>{Object.entries(totals).map(([method, total]) => <tr key={method}><th>{CASH_METHODS[method]}</th><td>{formatWon(total.receipt)}</td><td>{formatWon(total.refund)}</td><td>{signedWon(total.net)}</td></tr>)}</tbody></table></div></details>}
      <div className="cash-ledger-table"><table className="data-table"><caption>수납·환급 및 정정 이력</caption><thead><tr><th>날짜·고객</th><th>구분·수단</th><th>금액</th><th>메모·작성자</th><th>기록 정정</th></tr></thead><tbody>{shown.map(row => <tr key={row.id} data-cash-id={row.id}>
        <td>{row.date}<small>{customerName(row.customerId)}</small></td><td>{CASH_KINDS[row.kind]}{row.method ? ` · ${CASH_METHODS[row.method]}` : ''}{voided.has(row.id) && <strong> · 취소됨</strong>}<small>번호 {row.id.slice(-8)}{row.referenceId ? ` · 원기록 ${row.referenceId.slice(-8)}` : ''}</small></td>
        <td>{row.kind === 'void' ? '합계 제외' : formatWon(row.amount)}</td><td>{row.memo || '—'}<small>{row.actorId}</small></td><td>{row.kind !== 'void' && !voided.has(row.id) && <button type="button" disabled={locked} onClick={() => cancelRecord(row)}>기록 취소</button>}</td>
      </tr>)}</tbody></table>{loaded && !error && !shown.length && <p>이 기간의 기록이 없습니다.</p>}{!loaded && !loading && <p>전체 장부 조회를 완료해야 합계와 이력을 확인할 수 있습니다. 장부 새로고침으로 다시 확인해 주세요.</p>}</div>
      {onNavigate && draft.customerId && <button type="button" disabled={busy || !!pending.current} onClick={() => onNavigate({ id: draft.customerId }, 'benefits', draft.visitId || null)}>이 고객 판매·혜택 열기</button>}
    </div></div>}
    {statementOpen && active && statementCustomer && <CustomerCashStatement key={JSON.stringify([scope, statementCustomer.id, from, to])} api={api} actor={actor} customer={statementCustomer} storeName={storeName} from={from} to={to} active={active} onClose={() => setStatementOpen(false)} onLoaded={(entries, id) => setRows(old => [...old.filter(row => row.customerId !== id), ...entries])} />}
  </section>;
}
