import { useEffect, useRef, useState } from 'react';
import { CustomerAccountOverview } from './CustomerAccountOverview.jsx';
import { CustomerSignatureDocument } from './CustomerSignatureDocument.jsx';
import { ChartUtilityDialog } from './ChartUtilityDialog.jsx';
import { CustomerQuickSwitch } from './CustomerQuickSwitch.jsx';
import { availableCustomerChoices, customerIdentityLabel } from './domain/customerIdentityLabel.js';
import './customerPortal.css';

export function MobileCustomerPortal({ api, customers, customerId, active, onPrepared, renderWallet, storeId }) {
  const [selected, setSelected] = useState(customerId ?? ''), [overview, setOverview] = useState(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [document, setDocument] = useState(null);
  const choices=availableCustomerChoices(customers,{storeId,includeArchived:false});
  const customer=choices.find(row=>row.id===selected),available=!!(active&&customer);
  const context=useRef(null),sequence=useRef(0),inFlight=useRef(false);
  context.current={selected,available,api,storeId};
  const current=(request,captured)=>sequence.current===request&&context.current.available&&context.current.selected===captured.selected&&context.current.api===captured.api&&context.current.storeId===captured.storeId;
  async function run(operation,payload,onResult){
    if(!available||inFlight.current)return;
    const captured=context.current,request=++sequence.current;
    inFlight.current=true;setBusy(true);setError('');
    try{const response=await api.run(operation,payload);if(current(request,captured))await onResult(response);}
    catch(failure){if(current(request,captured))setError(failure.message);}
    finally{if(sequence.current===request){inFlight.current=false;setBusy(false);}}
  }
  const load = async (more = false) => {
    if(more&&!overview)return;
    await run('overview',{customerId:selected,...(more?{offset:overview.nextOffset,revision:overview.revision}:{})},response=>setOverview(previous=>more?{...response.overview,history:[...previous.history,...response.overview.history]}:response.overview));
  };
  useEffect(() => {
    sequence.current++;inFlight.current=false;setBusy(false);setError('');setOverview(null);setDocument(null);
    if(available)void load();
    return()=>{sequence.current++;inFlight.current=false;};
  }, [selected, available, api, storeId]);
  const prepare = async row => {
    if(!overview)return;
    await run('prepare',{customerId:selected,rowId:row.id,revision:overview.revision},()=>onPrepared?.());
  };
  const read = async row => {
    await run('signature-read',{id:row.signature.documentId,customerId:selected},result=>setDocument(result));
  };
  return <section className="workspace-page customer-mobile-ledger">
    <header><h1>고객 장부·확인 서명</h1></header>
    <div className="customer-portal-toolbar"><CustomerQuickSwitch customers={choices} customer={customer} storeId={storeId} includeArchived={false} disabled={busy||!active} onSelect={row=>setSelected(row.id)}/><button type="button" disabled={!available || busy} onClick={() => void load()}>내역 새로 확인</button></div>
    {available&&<p className="customer-portal-selected">{customerIdentityLabel(customer)}</p>}
    <p className="customer-account-notice">매장 PC의 전체 이용내역입니다. 고객 확인·서명은 이 휴대기기에서 시작할 수 있습니다.</p>
    {error && <p role="alert">{error}</p>}{busy && <p role="status">매장 PC에서 확인 중…</p>}
    {available&&overview && <CustomerAccountOverview overview={overview} onSign={prepare} onReadSignature={read} onLoadMore={() => void load(true)} busy={busy || !active} />}
    {available&&renderWallet && <details><summary>충전·횟수권·포인트 관리</summary>{renderWallet(customer)}</details>}
    {available&&document && <ChartUtilityDialog title="기존 확인 서명" onClose={() => setDocument(null)}><CustomerSignatureDocument document={document.document} choices={document.submission?.choices ?? {}} readOnly />{document.submission?.signaturePng&&<figure><img className="customer-portal-signature-image" src={document.submission.signaturePng} alt="고객의 기존 확인 서명"/><figcaption>고객 확인 서명</figcaption></figure>}</ChartUtilityDialog>}
  </section>;
}
