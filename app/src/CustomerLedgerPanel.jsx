import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { MoneyField } from './MoneyField.jsx';
import { formatWon, parseWonInput } from './money.js';
import { shopDateKey } from './shopDate.js';
import { customerContactLabel, customerIdentityLabel, matchesCustomerIdentity } from './domain/customerIdentityLabel.js';
import { isCustomerListArchived } from './domain/customerListArchive.js';
import { planLedgerFunding, ledgerAcknowledgmentSnapshot } from './domain/customerLedger.js';
import { isStoreManagerActor } from './domain/masterStoreAccess.js';
import { customerLedgerPrintReport } from './domain/ledgerPrint.js';
import { LedgerPrintButton } from './LedgerPrint.jsx';
import { CustomerVisitGroupLedgerHint } from './CustomerVisitGroups.jsx';
import './customerLedger.css';

const money=value=>Number.isSafeInteger(value)&&value>=0?formatWon(value):'확인 필요';
const blank=()=>({date:shopDateKey(),label:'',amount:'',cashAmount:'',method:'card',accountId:'',openingBalance:false,usePrepaid:true,visitId:'',reason:''});
const parsed=value=>value===''?null:parseWonInput(value);

function LedgerEntryTile({ label, value, disabled, onClick }) {
  const amountId = useId();
  return <div className="customer-ledger-entry-cell">
    <button type="button" className="customer-ledger-entry-tile" aria-label={`${label} 입력`} aria-describedby={amountId}
      aria-haspopup="dialog" disabled={disabled} onClick={onClick}>
      <span>{label}</span>
      <span className="customer-ledger-entry-action" aria-hidden="true">+ 입력</span>
      <strong id={amountId}>{value}</strong>
    </button>
  </div>;
}

export function CustomerLedgerPanel({api,ledgerApi,actor,customers=[],visits=[],programs=[],storeName='',initialCustomerId='',initialVisitId='',active=true,onCustomerChange,onDirtyChange,onBusyChange,onPendingChange,onManage,onDetailed,onSign,visitGroups=null,tablet=false,terminalCapture=false}){
  const scope=JSON.stringify([actor?.storeId,actor?.id,actor?.authGrantId,isStoreManagerActor(actor)]);
  return <LedgerCustomer key={scope} {...{api,ledgerApi,actor,customers,visits,programs,storeName,initialCustomerId,initialVisitId,active,onCustomerChange,onDirtyChange,onBusyChange,onPendingChange,onManage,onDetailed,onSign,visitGroups,tablet,terminalCapture}} />;
}
function LedgerCustomer({api,ledgerApi,actor,customers,visits,programs,storeName,initialCustomerId,initialVisitId,active,onCustomerChange,onDirtyChange,onBusyChange,onPendingChange,onManage,onDetailed,onSign,visitGroups,tablet,terminalCapture}){
  const [id,setId]=useState(initialCustomerId),[query,setQuery]=useState(''),[locked,setLocked]=useState(false);
  const people=customers.filter(row=>row.storeId===actor.storeId&&!row.deletedAt&&!isCustomerListArchived(row));
  const customer=people.find(row=>row.id===id);
  const matches=people.filter(row=>matchesCustomerIdentity(row,query));
  const selectCustomer=row=>{if(!locked){setId(row.id);setQuery('');}};
  const changeBusy=useCallback(value=>{setLocked(value);onBusyChange?.(value);},[onBusyChange]);
  useEffect(()=>{onCustomerChange?.(customer?.id??null);},[customer?.id,onCustomerChange]);
  return <section className="customer-ledger" aria-label="고객 장부" hidden={!active}>
    {!tablet&&<><div className="customer-ledger-picker"><label>고객 찾기<input type="search" value={query} onChange={event=>setQuery(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'&&matches.length===1){event.preventDefault();selectCustomer(matches[0]);}}} disabled={locked} placeholder="이름·전화번호" /></label>
      <label>고객<select aria-label="장부 고객" value={customer?.id??''} onChange={event=>setId(event.target.value)} disabled={locked}><option value="">고객 선택</option>{people.filter(row=>row.id===id||matchesCustomerIdentity(row,query)).map(row=><option key={row.id} value={row.id}>{customerIdentityLabel(row)}</option>)}</select></label></div>
    {query.trim()&&<section className="customer-ledger-search" aria-label="장부 고객 검색 결과"><p role="status">{matches.length?`검색 결과 ${matches.length}명 · 이름과 전화번호를 확인해 선택하세요.`:'일치하는 고객이 없습니다. 이름이나 전화번호를 다시 확인하세요.'}</p><div>{matches.slice(0,12).map(row=><button type="button" key={row.id} disabled={locked} onClick={()=>selectCustomer(row)}>{customerIdentityLabel(row)}</button>)}</div>{matches.length>12&&<small>전화번호를 더 입력하면 결과를 좁힐 수 있습니다.</small>}</section>}</>}
    {customer?<LedgerWorkspace key={JSON.stringify([id,customer.revision??0])} {...{api,ledgerApi,actor,customer,visits,programs,storeName,active,onDirtyChange,onPendingChange,onManage,onDetailed,onSign,visitGroups,tablet,terminalCapture}}
      initialVisitId={id===initialCustomerId?initialVisitId:''} onBusyChange={changeBusy} />:<p>고객을 선택하면 충전금·잔금·관리금·미수금을 한곳에서 확인합니다.</p>}
  </section>;
}
function LedgerWorkspace({api,ledgerApi,actor,customer,visits,programs,storeName,initialVisitId,active,onDirtyChange,onBusyChange,onPendingChange,onManage,onDetailed,onSign,visitGroups,tablet,terminalCapture}){
  const [workspace,setWorkspace]=useState(null),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [operation,setOperation]=useState(null),[target,setTarget]=useState(null),[draft,setDraft]=useState(blank),[edited,setEdited]=useState(false);
  const [resumeOperation,setResumeOperation]=useState('management');
  const [debtConfirmed,setDebtConfirmed]=useState(false);
  const [signatureHistory,setSignatureHistory]=useState([]),[signatureError,setSignatureError]=useState('');
  const [remoteRevision,setRemoteRevision]=useState(0),readRevision=useRef(0);
  const dialog=useRef(null),mounted=useRef(false),pending=useRef(null),flight=useRef(false),current=useRef(null),sequence=useRef(0);
  const identity=JSON.stringify([actor.storeId,actor.id,actor.authGrantId,customer.id,customer.revision??0]);current.current={identity,active};
  const valid=started=>mounted.current&&current.current.active&&current.current.identity===started;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;sequence.current++;};},[]);
  useEffect(()=>{if(operation&&active)dialog.current?.showModal();else dialog.current?.close();},[operation,active]);
  useEffect(()=>{const dirty=edited||busy||!!pending.current;onDirtyChange?.(dirty);onBusyChange?.(active&&(dirty||loading));return()=>{onDirtyChange?.(false);onBusyChange?.(false);};},[active,edited,busy,loading,onDirtyChange,onBusyChange]);
  useEffect(()=>{onPendingChange?.(busy||!!pending.current);return()=>onPendingChange?.(false);},[busy,error,onPendingChange]);
  useEffect(()=>{
    if(tablet)return;
    const receive=event=>{if(event.detail?.storeId===actor.storeId&&event.detail?.customerId===customer.id)setRemoteRevision(value=>value+1);};
    window.addEventListener('bc-staff-ledger-saved',receive);
    return()=>window.removeEventListener('bc-staff-ledger-saved',receive);
  },[tablet,actor.storeId,customer.id]);
  const sameCustomer=result=>result?.customer?.id===customer.id&&result.customer.storeId===actor.storeId
    &&Array.isArray(result.charges)&&Array.isArray(result.prepaidAccounts);
  const load=async()=>{
    if(flight.current||pending.current||!active)return;
    const started=identity,token=++sequence.current;setLoading(true);setError('');
    try{const result=await api.load(customer.id);if(valid(started)&&sequence.current===token){
      if(!sameCustomer(result))throw new Error('현재 고객의 장부·잔금을 확인하지 못했습니다.');
      setWorkspace(result);
      setSignatureError('');
      if(api.signatures?.list)try{const history=await api.signatures.list({customerId:customer.id});if(valid(started)&&sequence.current===token)setSignatureHistory(history.documents??[]);}catch{if(valid(started)){setSignatureHistory([]);setSignatureError('서명 이력을 확인하지 못했습니다. 새로고침으로 다시 확인해 주세요.');}}
    }}catch(failure){if(valid(started)&&sequence.current===token)setError(failure.message||'장부를 읽지 못했습니다.');}
    finally{if(mounted.current&&current.current.identity===started&&sequence.current===token)setLoading(false);}
  };
  useEffect(()=>{if(active)void load();else setLoading(false);return()=>{sequence.current++;};},[identity,active]);
  useEffect(()=>{
    if(active&&!operation&&!edited&&!loading&&!busy&&!pending.current&&remoteRevision!==readRevision.current){
      readRevision.current=remoteRevision;void load();
    }
  },[remoteRevision,active,operation,edited,loading,busy]);
  const accounts=workspace?.prepaidAccounts??[],account=accounts.find(row=>row.id===draft.accountId);
  const totalBalance=accounts.every(row=>Number.isSafeInteger(row.currentValue)&&row.currentValue>=0)?accounts.reduce((sum,row)=>sum+row.currentValue,0):null;
  const selectedCharge=workspace?.charges.find(row=>row.id===target?.id);
  const selectedTopup=workspace?.ledgerTopups?.find(row=>row.id===target?.id);
  let amount=null,cashAmount=0,plan=null,previewError='';
  try{
    amount=operation==='apply-prepaid'?selectedCharge?.outstanding:parsed(draft.amount);
    cashAmount=draft.cashAmount===''?0:parseWonInput(draft.cashAmount);
    if(workspace&&['management','apply-prepaid'].includes(operation)&&amount!==null){
      const input={amount,date:draft.date,cashAmount,usePrepaid:draft.usePrepaid};
      plan=operation==='management'&&amount===0?{...planLedgerFunding(input),balanceAfter:totalBalance}:planLedgerFunding({...input,accounts,entries:workspace.prepaidEntries});
    }
  }catch(failure){previewError=failure.message;}
  const zeroManagement=operation==='management'&&amount===0;
  const locked=!active||busy||loading||!!pending.current;
  const change=patch=>{if(!locked){setDraft(value=>({...value,...patch}));setEdited(true);setDebtConfirmed(false);setError('');setNotice('');}};
  const open=(kind,row=null)=>{
    if(locked||edited)return;
    const next=blank();
    if(kind==='management')next.visitId=initialVisitId||'';
    if(kind==='topup')next.accountId=accounts.find(row=>row.status==='active'&&(!row.validUntil||row.validUntil>=next.date))?.id??'';
    if(kind==='refund-topup'){next.amount=String(Math.max(0,Math.min(row.refundableAmount,accounts.find(account=>account.id===row.accountId)?.currentValue??0)));next.method=row.method;}
    if(kind==='void-charge'){next.amount=String(row.amount);next.reason='입력 실수';}
    setDraft(next);setTarget(row);setOperation(kind);setResumeOperation(kind);setEdited(false);setDebtConfirmed(false);setError('');setNotice('');
  };
  const close=()=>{if(busy||pending.current)return;setOperation(null);};
  const discard=()=>{if(busy||pending.current||edited&&!window.confirm('작성 중인 장부 입력을 취소할까요? 저장된 장부는 유지됩니다.'))return;setDraft(blank());setTarget(null);setEdited(false);setDebtConfirmed(false);setOperation(null);setError('');setNotice('작성 중인 입력을 취소했습니다. 저장된 장부는 그대로입니다.');};
  const save=async event=>{
    event.preventDefault();if(flight.current||!active||!workspace)return;
    const started=identity;setError('');setNotice('');
    try{
      if(!pending.current){
        if(previewError)throw new Error(previewError);
        const common={requestId:crypto.randomUUID(),storeId:actor.storeId,customerId:customer.id,customerRevision:workspace.customer.revision??0,expectedRevision:workspace.revision,confirmed:true,operation};
        if(operation==='void-charge'){
          if(!selectedCharge||selectedCharge.status==='void'||selectedCharge.cashApplied!==0||selectedCharge.benefitApplied!==0)throw new Error('수납·충전금 사용이 연결된 기록은 연결 내역에서 함께 정정해 주세요.');
          const {operation:_,...settlement}=common;
          pending.current={...settlement,kind:'reverse',originalEntryId:selectedCharge.id,reason:draft.reason.trim()};
        }
        else if(operation==='topup')pending.current={...common,date:draft.date,amount:parseWonInput(draft.amount),accountId:draft.accountId||null,expectedAccountRevision:account?.revision??null,method:draft.method,openingBalance:draft.openingBalance};
        else if(operation==='refund-topup'){const original=accounts.find(row=>row.id===selectedTopup?.accountId);pending.current={...common,date:draft.date,amount:parseWonInput(draft.amount),receiptId:selectedTopup?.id,expectedAccountRevision:original?.revision,method:draft.method,reason:draft.reason.trim()};}
        else{
          if(!plan)throw new Error('관리금과 사용 금액을 확인해 주세요.');
          if(operation==='management'&&plan.outstanding>0&&!debtConfirmed)throw new Error('나중에 받을 미수금이 맞는지 확인하거나, 별도로 받은 돈을 입력해 주세요.');
          pending.current={...common,date:draft.date,sources:plan.sources,cashAmount,method:draft.method,
            ...(operation==='management'?{amount,label:draft.label.trim(),visitId:draft.visitId||null}:{chargeId:selectedCharge?.id})};
        }
        Object.freeze(pending.current);
      }
      flight.current=true;setBusy(true);
      const result=await (pending.current.kind?api.save(pending.current):ledgerApi.save(pending.current));
      if(!valid(started))return;
      if(!sameCustomer(result))throw new Error('현재 고객의 저장 결과를 확인하지 못했습니다. 같은 저장의 결과를 다시 확인해 주세요.');
      setWorkspace(result);pending.current=null;setEdited(false);setDraft(blank());setOperation(null);setTarget(null);
      setNotice(tablet?'매장 PC 장부에 저장했습니다.':operation==='void-charge'?'잘못 입력한 관리금을 취소했습니다. 원기록과 정정 이력은 보관됩니다.':'장부에 저장했습니다. 충전금 사용과 잔금·미수금이 함께 반영됐습니다.');
    }catch(failure){if(valid(started)){
      if(failure.ledgerRejected||failure.settlementRejected||/^CUSTOMER_(?:LEDGER|SETTLEMENT)_(?!UNCONFIRMED)/.test(failure.code??''))pending.current=null;
      setError(failure.message||'저장 결과를 확인하지 못했습니다. 같은 요청의 결과를 다시 확인해 주세요.');
    }}finally{flight.current=false;if(mounted.current&&current.current.identity===started)setBusy(false);}
  };
  const sign=(row,history=false)=>{try{const snapshot=ledgerAcknowledgmentSnapshot(workspace,row.id);onSign?.(customer,row.visitId??null,snapshot,history?'history':'prepare');}catch(failure){setError(failure.message);}};
  const name={topup:'충전금 입력',management:'관리금 입력','apply-prepaid':'미수금 받기','refund-topup':'충전금 반환','void-charge':'관리금 정정'}[operation];
  const rows=(workspace?.charges??[]).filter(row=>row.status!=='void').sort((a,b)=>b.date.localeCompare(a.date)||b.id.localeCompare(a.id));
  const eligibleVisits=(tablet?workspace?.ledgerVisits??[]:visits).filter(row=>row.customerId===customer.id&&row.storeId===actor.storeId&&!row.deletedAt);
  const topups=workspace?.ledgerTopups??[];
  const topupTotal=topups.length?money(topups.reduce((sum,row)=>sum+row.amount,0)):accounts.length?'이전 기록':money(0);
  const topupHistory = !terminalCapture && <details className="customer-ledger-history">
    <summary>충전·반환 내역</summary>
    <div className="customer-ledger-table"><table className="data-table">
      <thead><tr><th>충전 날짜</th><th>충전금</th><th>현재 반환 가능</th><th>처리</th></tr></thead>
      <tbody>{topups.map(row=>{
        const available=Math.min(row.refundableAmount,accounts.find(account=>account.id===row.accountId)?.currentValue??0);
        return <tr key={row.id}><td>{row.date}</td><td>{money(row.amount)}</td><td>{money(available)}</td>
          <td><button type="button" disabled={locked||edited||!available} onClick={()=>open('refund-topup',row)}>충전금 반환</button></td></tr>;
      })}{!topups.length&&<tr><td colSpan={4}>이전 충전금·횟수권은 세부 관리에서 확인할 수 있습니다.</td></tr>}</tbody>
    </table></div>
  </details>;
  return <div className="customer-ledger-workspace">
    <header className={tablet ? 'customer-ledger-heading' : 'customer-ledger-heading customer-ledger-heading--pc'}>
      {tablet ? <h2>{customerIdentityLabel(customer)}</h2> : <h2 className="customer-ledger-customer" aria-label={customerIdentityLabel(customer)}>
        <span>{customer.name || '이름 미입력'}</span><span className="customer-ledger-contact">{customerContactLabel(customer)}</span>
      </h2>}
      <button type="button" disabled={busy||!!pending.current||!active} onClick={load}>{loading?'확인 중…':'새로고침'}</button>
    </header>
    {error&&!operation&&<p role="alert" className="form-error">{error}</p>}{notice&&<p role="status" className="success-note">{notice}</p>}
    {workspace&&<><div className="customer-ledger-totals" aria-label="고객 장부 요약">
      {tablet ? <div title="기록한 선결제 금액"><span>충전금</span><strong>{topupTotal}</strong><small>기록한 선결제 금액</small></div>
        : <LedgerEntryTile label="충전금" value={topupTotal} disabled={locked||edited} onClick={()=>open('topup')} />}
      <div title="충전 후 남은 금액"><span>잔금</span><strong>{money(totalBalance)}</strong><small>충전 후 남은 금액</small></div>
      {tablet ? <div title="기록한 관리금 합계"><span>관리금</span><strong>{money(workspace.totals.charged)}</strong><small>기록한 관리금 합계</small></div>
        : <LedgerEntryTile label="관리금" value={money(workspace.totals.charged)} disabled={locked||edited} onClick={()=>open('management')} />}
      <div title="나중에 받을 금액" className={workspace.totals.outstanding>0?'has-outstanding':''}><span>미수금</span><strong>{money(workspace.totals.outstanding)}</strong><small>나중에 받을 금액</small></div>
    </div>
    <div className="customer-ledger-actions">{tablet&&<>
      <button type="button" className="primary-button" disabled={locked||edited} onClick={()=>open('management')}>관리금 입력</button>
      <button type="button" disabled={locked||edited} onClick={()=>open('topup')}>충전금 입력</button></>}
      {!tablet&&<LedgerPrintButton available={actor.authenticated===true&&isStoreManagerActor(actor)&&!locked&&!error&&!operation&&!edited}
        scope={JSON.stringify([identity,storeName,customer.name])} revision={workspace}
        build={()=>customerLedgerPrintReport({storeName,customer,workspace,rows,accounts,topups,topupTotal,totalBalance})}/>}
      {onManage&&<button type="button" disabled={locked||edited} onClick={()=>onManage(customer)}>충전·횟수권·포인트 관리</button>}{edited&&!operation&&<><button type="button" onClick={()=>setOperation(resumeOperation)}>작성 중인 금액 이어쓰기</button><button type="button" disabled={busy||!!pending.current} onClick={discard}>작성 취소</button></>}</div>
    {!tablet&&topupHistory}
    <div className="customer-ledger-table"><table className="data-table"><caption>날짜별 관리 내역</caption><thead><tr><th>관리 날짜</th><th>관리 내용</th><th>관리금</th><th>충전금·이용권 사용</th><th>별도 수납</th><th>미수금</th><th>확인</th></tr></thead><tbody>
      {rows.map(row=>{const signed=signatureHistory.some(doc=>doc.ledgerChargeId===row.id&&doc.state==='signed');return <tr key={row.id}><td>{row.date}</td><td>{row.label}</td><td>{money(row.amount)}</td><td>{money(row.benefitApplied)}</td><td>{money(row.cashApplied)}</td><td>{money(row.outstanding)}</td><td><div className="customer-ledger-row-actions">
        {row.outstanding>0&&<button type="button" disabled={locked||edited} onClick={()=>open('apply-prepaid',row)}>미수금 받기</button>}{api.save&&<button type="button" disabled={locked||edited||row.outstanding===null} onClick={()=>open('void-charge',row)}>관리금 정정</button>}{onSign&&<button type="button" disabled={locked||edited||row.outstanding===null} onClick={()=>sign(row,signed)}>{signed?'서명 내역':'확인 서명'}</button>}
      </div></td></tr>;})}
      {!rows.length&&<tr><td colSpan={7}>관리금을 입력하면 날짜별 내역이 여기에 모입니다.</td></tr>}
    </tbody></table></div>
    {workspace.charges.some(row=>row.status==='void')&&<details><summary>정정한 관리금 {workspace.charges.filter(row=>row.status==='void').length}건</summary>{workspace.charges.filter(row=>row.status==='void').map(row=><p key={row.id}>{row.date} · {row.label} · {money(row.amount)} · 정정됨</p>)}</details>}
    {signatureError&&<p role="status">{signatureError}</p>}
    {tablet&&topupHistory}
    {onDetailed&&<details><summary>기존 연결·정정 내역</summary><p>이전 수납·이용권 연결과 정정 이력을 확인합니다.</p><button type="button" disabled={locked||edited} onClick={()=>onDetailed(customer)}>기존 내역 열기</button></details>}
    </>}
    <dialog ref={dialog} className="customer-ledger-dialog" aria-label={name||'장부 입력'} onCancel={event=>{event.preventDefault();close();}}>
      <form onSubmit={save}><header><h2>{name}</h2><button type="button" disabled={busy||!!pending.current} onClick={close}>닫기</button></header>
        <p>{customer.name}{selectedCharge?` · ${selectedCharge.date} · ${selectedCharge.label}`:''}</p>
        {active && operation && <CustomerVisitGroupLedgerHint groups={visitGroups} customerId={customer.id} date={selectedCharge?.date || draft.date} />}
        {operation==='void-charge'?<><p>관리금 {money(selectedCharge?.amount)} · 미수금 {money(selectedCharge?.outstanding)}</p>{selectedCharge?.cashApplied===0&&selectedCharge?.benefitApplied===0?<><p>잘못 입력한 관리금과 미수금을 취소합니다. 원기록·정정 이력과 기존 서명은 보관하며, 카드 결제를 취소하는 작업은 아닙니다.</p><label>정정 사유<input value={draft.reason} maxLength={120} required disabled={locked} onChange={event=>change({reason:event.target.value})} /></label></>:<><p>받은 돈이나 충전금 사용이 연결돼 있습니다. 연결 내역을 확인해 함께 정정해 주세요. 수납·차감 원문은 유지합니다.</p>{onDetailed&&<button type="button" onClick={()=>{close();onDetailed(customer);}}>연결 내역에서 정정</button>}</>}</>:<>
        <div className="customer-ledger-fields"><label>날짜<input type="date" value={draft.date} disabled={locked} onChange={event=>change({date:event.target.value})} required /></label>
        {operation==='management'&&<label className="ledger-description">관리 내용<input list="ledger-program-names" value={draft.label} onChange={event=>change({label:event.target.value})} disabled={locked} maxLength={120} placeholder="예: 얼굴 관리" required /><datalist id="ledger-program-names">{programs.filter(row=>!row.deletedAt).map(row=><option key={row.id} value={row.name} />)}</datalist></label>}
        {operation==='apply-prepaid'?<div><span>남은 미수금</span><strong>{money(selectedCharge?.outstanding)}</strong></div>:<div className="customer-ledger-amount"><label>{operation==='topup'?'충전금':operation==='refund-topup'?'반환할 금액':'관리금'}<MoneyField draft={draft.amount} onDraftChange={value=>change({amount:value})} disabled={locked} min={operation==='management'?0:1} required aria-label={operation==='topup'?'충전금':operation==='refund-topup'?'반환할 금액':'관리금'} /></label>
          {operation==='management'&&<button type="button" className="quiet-button" disabled={locked} onClick={()=>change({amount:'0'})}>0원 입력</button>}</div>}</div>
        {operation==='topup'&&<><label>충전할 곳<select value={draft.accountId} onChange={event=>change({accountId:event.target.value})} disabled={locked}><option value="">새 충전금</option>{accounts.map(row=><option key={row.id} value={row.id} disabled={row.status!=='active'||!!row.validUntil&&row.validUntil<draft.date}>{row.name} · 잔금 {money(row.currentValue)}</option>)}</select></label>{!terminalCapture&&<details><summary>이전 잔금 옮기기</summary><label><input type="checkbox" checked={draft.openingBalance} onChange={event=>change({openingBalance:event.target.checked})} disabled={locked} />이미 가진 잔금만 옮기기 · 받은 돈은 추가하지 않음</label></details>}</>}
        {['management','apply-prepaid'].includes(operation)&&<><label className="customer-ledger-check"><input type="checkbox" checked={draft.usePrepaid} onChange={event=>change({usePrepaid:event.target.checked})} disabled={locked} />충전 잔금 먼저 사용</label><label>별도로 받은 돈 <span>선택</span><MoneyField draft={draft.cashAmount} onDraftChange={value=>change({cashAmount:value})} disabled={locked} aria-label="별도로 받은 돈" /></label></>}
        <label>받은 돈·반환 수단<select value={draft.method} onChange={event=>change({method:event.target.value})} disabled={locked}><option value="card">카드</option><option value="cash">현금</option><option value="transfer">계좌이체</option></select></label>
        {operation==='refund-topup'&&<label>반환 사유<input value={draft.reason} maxLength={120} onChange={event=>change({reason:event.target.value})} disabled={locked} required /></label>}
        {operation==='management'&&<details><summary>방문 연결 <span>선택</span></summary><select aria-label="방문 연결" value={draft.visitId} onChange={event=>change({visitId:event.target.value})} disabled={locked}><option value="">날짜·내용으로만 기록</option>{eligibleVisits.map(row=><option key={row.id} value={row.id}>{row.date}</option>)}</select></details>}
        {plan&&<dl className="customer-ledger-preview" aria-label="저장 후 금액 미리보기"><div><dt>사용할 충전금</dt><dd>{money(plan.prepaidUsed)}</dd></div><div><dt>저장 후 잔금</dt><dd>{money(plan.balanceAfter)}</dd></div><div><dt>미수금</dt><dd>{money(plan.outstanding)}</dd></div></dl>}
        {plan?.unavailable.length>0&&<details><summary>사용할 수 없는 충전금 {plan.unavailable.length}건</summary>{plan.unavailable.map(row=><p key={row.accountId}>{row.name} · {row.reason}</p>)}</details>}
        {zeroManagement&&plan&&<p className="customer-ledger-help">관리 내용만 기록합니다. 별도 수납, 충전금 차감, 미수금은 모두 0원입니다.</p>}
        {operation==='management'&&!zeroManagement&&plan?.totalBalance===0&&<p className="customer-ledger-help">충전 잔금이 없어도 관리금을 기록할 수 있습니다. 받은 돈을 입력하거나, 나중에 받을 금액만 미수금으로 확인해 주세요.</p>}
        {['management','apply-prepaid'].includes(operation)&&plan?.outstanding>0&&<button type="button" disabled={locked} onClick={()=>change({cashAmount:String(cashAmount+plan.outstanding)})}>나머지 전액 받은 것으로 입력</button>}
        {operation==='management'&&plan?.outstanding>0&&<label className="customer-ledger-check"><input type="checkbox" checked={debtConfirmed} disabled={locked} onChange={event=>setDebtConfirmed(event.target.checked)} />{money(plan.outstanding)}을 미수금으로 기록 · 나중에 받을 돈</label>}
        </>}
        {previewError&&<p className="form-error" role="alert">{previewError}</p>}{error&&operation&&<p className="form-error" role="alert">{error}</p>}
        <footer><button type="button" disabled={locked} onClick={discard}>작성 취소</button><button type="submit" className="primary-button" disabled={busy||loading||!active||!pending.current&&(!!previewError||operation==='management'&&(!draft.label.trim()||plan?.outstanding>0&&!debtConfirmed)||operation==='void-charge'&&(!draft.reason.trim()||selectedCharge?.cashApplied!==0||selectedCharge?.benefitApplied!==0)||amount===null)}>{busy?'저장 중…':pending.current?'같은 저장 결과 확인':operation==='void-charge'?'잘못 입력한 관리금 취소':'장부에 저장'}</button></footer>
      </form>
    </dialog>
  </div>;
}
