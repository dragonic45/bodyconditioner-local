import { useEffect,useRef,useState } from 'react';
import { CustomerSelfIntakeForm } from './CustomerSelfIntakeForm.jsx';
import { customerSelfIntakeSubmission } from './domain/customerSelfIntakeSubmission.js';
import { selfIntakeCopy } from './domain/customerSelfIntakePresentation.js';
import { CustomerQuickSwitch } from './CustomerQuickSwitch.jsx';
import { customerIdentityLabel } from './domain/customerIdentityLabel.js';

// Wallet/ledger selectors are independent of the chart's selected customer.
export function pcSelfIntakeCustomerContext(page,customer) {
  if(!['customers','chart','records'].includes(page)||!customer||customer.deletedAt)return null;
  return Object.fromEntries(['id','name','birth','phone','job'].map(key=>[key,customer[key]]));
}

export function CustomerSelfIntakePc({api,storeName,active,onClose,onSaved,customer,onCloseRequestReady,onDirtyChange,customers,storeId,onCustomerSelect}) {
  const [language,setLanguage]=useState('ko'),[saved,setSaved]=useState(false),[dirty,setDirty]=useState(false),[locked,setLocked]=useState(false),[busy,setBusy]=useState(false);
  const id=useRef(crypto.randomUUID()),pending=useRef(null),words=selfIntakeCopy(language);
  useEffect(()=>{onCloseRequestReady?.(close);return()=>onCloseRequestReady?.(null);},[onCloseRequestReady,onClose,busy,saved,dirty]);
  useEffect(()=>{onDirtyChange?.(!saved&&(dirty||busy||!!pending.current));},[onDirtyChange,dirty,busy,saved]);
  useEffect(()=>()=>onDirtyChange?.(false),[onDirtyChange]);
  async function submit(form,presentation,authorship,ratings) {
    if(!active)throw new Error('현재 매장의 직원 계정을 다시 확인해 주세요.');
    if(!pending.current)pending.current={id:id.current,requestId:crypto.randomUUID(),form:customerSelfIntakeSubmission(form,presentation,authorship,ratings),...(customer?.id?{customerId:customer.id}:{})};
    setLocked(true);setBusy(true);
    try {
      const result=await api.submitPcIntake(pending.current);
      if(result.id!==id.current||result.requestId!==pending.current.requestId||result.status!=='answered'||result.receipt?.retainedOn!=='store_pc')throw new Error('PC의 보관 결과를 다시 확인해 주세요.');
      pending.current=null;setSaved(true);setDirty(false);onSaved?.();
    } catch(error) {if(error.code==='CUSTOMER_INTAKE_INVALID'){pending.current=null;setLocked(false);}throw error;}
    finally {setBusy(false);}
  }
  function close(){
    if(busy)return false;
    if(!saved&&(pending.current||dirty)&&!window.confirm(pending.current?'보관 결과를 아직 확인하지 못했습니다. 닫기 전에 같은 요청의 결과를 확인하는 것을 권장합니다. 그래도 닫을까요?':'아직 제출하지 않은 설문 내용이 사라집니다. 닫을까요?'))return false;
    onClose();return true;
  }
  return <section className="customer-self-pc" aria-label="PC에서 상담 설문 작성" tabIndex={0}>
    <header className="customer-self-pc-heading"><div><h2>{customer?.name?`${customer.name} 고객 설문`:'상담 설문 작성'}</h2><p>{customer?.id?'선택한 고객의 기본정보를 불러왔습니다. 수정한 내용은 이번 설문에만 기록합니다.':'새 상담 내용을 작성합니다. 보관 후 고객과 연결할 수 있습니다.'}</p></div><button type="button" onClick={close} disabled={busy}>설문 닫기</button></header>
    {!saved&&onCustomerSelect&&<div className="customer-survey-customer-context"><CustomerQuickSwitch customers={customers??[]} customer={customer} storeId={storeId} includeArchived={false} disabled={!active||dirty||busy||locked} onSelect={onCustomerSelect}/>{customer&&<><span>{customerIdentityLabel(customer)}</span><button type="button" disabled={!active||dirty||busy||locked} onClick={()=>onCustomerSelect(null)}>새 고객 설문</button></>}<small>{dirty||locked?'작성 중에는 고객을 바꿀 수 없습니다.':'작성 전 고객을 확인해 주세요.'}</small></div>}
    {!active&&<p role="alert">고객 또는 직원 계정이 바뀌었습니다. 작성하던 고객을 다시 선택한 뒤 이어서 제출해 주세요.</p>}
    {saved?<section className="customer-self-intake" lang={language}><h1>{words.saved}</h1><p>{words.savedHelp}</p><button type="button" onClick={onClose}>설문 보관함에서 확인</button></section>
      :<CustomerSelfIntakeForm storeName={storeName} initialProfile={customer} onSubmit={submit} language={language} onLanguageChange={setLanguage} initialEntryMode="staff_assisted" locked={locked||!active} onDirtyChange={setDirty}/>}
  </section>;
}
