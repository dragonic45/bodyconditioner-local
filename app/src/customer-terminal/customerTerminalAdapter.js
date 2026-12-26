import {createCustomerPortalClient} from '../native/customerPortalClient.js';

export function createCustomerTerminalAdapter({client,getController,sleep,attempts}) {
 const portal=createCustomerPortalClient({client:{portalRequest:input=>client.terminalRequest(input),portalStatus:id=>client.terminalStatus(id)},...(sleep?{sleep}:{}),...(attempts?{attempts}:{})});
 const homeRequests=new Map(),cancelRequests=new Map(),acceptedSubmissions=new Map();let lastSubmission=null,endRequest=null,pendingSurveyId=null;
 const receive=data=>getController().receiveTerminal(data);
 async function cancel(id){if(!cancelRequests.has(id))cancelRequests.set(id,{id,requestId:crypto.randomUUID()});const result=await client.terminalCancel(cancelRequests.get(id));if(result.closed!==true||result.id!==id)throw Error('현재 작성 화면의 종료 결과를 다시 확인해 주세요.');receive(result);return result;}
 async function home(result){if(!homeRequests.has(result.id))homeRequests.set(result.id,{id:result.id,requestId:crypto.randomUUID()});
  try{receive(await client.customerHome(homeRequests.get(result.id)));}
  catch(error){const status=await client.status().catch(()=>null);if(status?.customerHandoffActive!==true||status.customerOnly!==true||status.customerHome!==true||status.handoff!==null)throw error;receive(status);}
  return result;}
 async function submit(method,fields){const key=`${fields.id}:${fields.requestId}`,original=JSON.stringify(fields),prior=acceptedSubmissions.get(key);if(prior&&prior.original!==original)throw Error('같은 요청의 제출 내용을 다시 확인해 주세요.');
  const result=prior?.result??await client[method](fields);acceptedSubmissions.set(key,{original,result});
  const saved=await home(result);acceptedSubmissions.delete(key);homeRequests.delete(result.id);return saved;}
 return Object.freeze({
  async searchCustomers(fields){return (await portal.run('search',fields)).customers;},
  async selectCustomer({customerId}){return (await portal.run('select',{customerId})).ledger;},
  async readLedger(fields={}){const result=await portal.run('overview',fields);return result.ledger;},
  async startSurvey(fields){lastSubmission=null;const current=getController();if(current.handoff?.state==='prepared'&&current.handoff.document?.kind==='self_intake')return current.handoff;
   if(current.handoff?.state==='prepared')await cancel(current.handoff.id);
   const result=await client.customerNext(fields);receive(result);return result.handoff;},
  async prepareSignature({rowId,revision,requestId}){const current=getController(),existing=current.handoff;
   if(existing?.state==='prepared'&&existing.document?.kind==='ledger_ack'&&`charge:${existing.document.ledger?.chargeId}`===rowId&&existing.document.customerStatement?.revision===revision)return existing;
   if(existing?.state==='prepared')await cancel(existing.id);
   // The broker keeps its unresolved request ID, including an unknown prepare
   // result; another document is never created merely because a reply was lost.
   const result=await portal.run('prepare',{rowId,revision});receive({customerHandoffActive:true,customerOnly:true,customerHome:false,handoff:result});return result;},
  async submitSignature(fields){return submit('submit',fields);},
  async submitSurvey(fields){
   pendingSurveyId=fields.id;
   try{
    const result=await submit('submitIntake',fields);
    if(pendingSurveyId===fields.id)pendingSurveyId=null;
    lastSubmission=result;
    return result;
   }catch(error){
    if(error.code==='CUSTOMER_INTAKE_INVALID'&&pendingSurveyId===fields.id)pendingSurveyId=null;
    throw error;
   }
  },
  ownsSurveySubmission(id){return typeof id==='string'&&pendingSurveyId===id;},
  async readSubmission(){return lastSubmission;},
  async readSignature({documentId}){return portal.run('signature-read',{id:documentId});},
  async cancelDraft({id}){return cancel(id);},
  async endCustomer(){const current=getController();if(current.handoff?.state==='prepared')await cancel(current.handoff.id);endRequest??={requestId:crypto.randomUUID()};const result=await client.terminalEnd(endRequest);if(result.closed!==true)throw Error('고객 대기 결과를 다시 확인해 주세요.');endRequest=null;receive(result);return result;}
 });
}
