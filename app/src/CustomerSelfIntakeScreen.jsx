import { useRef, useState } from 'react';
import { CustomerSelfIntakeForm } from './CustomerSelfIntakeForm.jsx';
import { customerSelfIntakeSubmission } from './domain/customerSelfIntakeSubmission.js';
import { selfIntakeCopy } from './domain/customerSelfIntakePresentation.js';

// Preserve the registered-device handoff and the existing PC receipt contract.
export function CustomerSelfIntakeScreen({document,api,onRefresh}) {
  const [saved,setSaved]=useState(false),[locked,setLocked]=useState(false);
  const [language,setLanguage]=useState('ko');
  const pending=useRef(null);
  async function submit(form,presentation,authorship,ratings) {
    if(saved)return;
    try {
      if(!pending.current){
        if(!document.acceptedFormVersions?.includes(3))throw new Error(selfIntakeCopy(language).languageUnsupported);
        pending.current={id:document.id,requestId:crypto.randomUUID(),form:customerSelfIntakeSubmission(form,presentation,authorship,ratings)};
      }
      setLocked(true);
      const result=await api.submitIntake(pending.current);
      if(result?.status!=='answered'||result.id!==document.id||result.requestId!==pending.current.requestId||result.receipt?.retainedOn!=='store_pc') {
        throw new Error('Survey receipt did not match the submission.');
      }
      setSaved(true);pending.current=null;await onRefresh?.();
    } catch(failure) {
      if(failure?.code==='CUSTOMER_INTAKE_INVALID'){pending.current=null;setLocked(false);}
      if(!pending.current)throw failure;
      throw new Error(selfIntakeCopy(language).receiptPending,{cause:failure});
    }
  }
  const words=selfIntakeCopy(language);
  if(saved)return <section className="customer-self-intake" lang={language}><h1>{words.saved}</h1><p>{words.savedHelp}</p></section>;
  return <CustomerSelfIntakeForm storeName={document.storeName} onSubmit={submit} locked={locked} language={language} onLanguageChange={setLanguage}/>;
}
