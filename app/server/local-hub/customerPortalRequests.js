import { createHash } from 'node:crypto';
import { canonicalizeJson } from '../../src/domain/deviceSync.js';
import { signatureFail } from '../../src/domain/customerSignatures.js';
import { isStaffLedgerPortalOperation, STAFF_LEDGER_PORTAL } from '../../src/domain/customerLedger.js';

const fail = (code,message) => signatureFail(`CUSTOMER_PORTAL_${code}`,message);
const id = value => typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=512;
const object = value => value&&typeof value==='object'&&!Array.isArray(value);
const operations = new Set(['overview','prepare','intake-start','intake-list','intake-read','intake-link','signature-read','terminal-search', ...Object.values(STAFF_LEDGER_PORTAL)]);
const identity = context => JSON.stringify([context.storeId,context.deviceId,context.actorId,context.role,context.authGrantId]);
const fingerprint = value => createHash('sha256').update(canonicalizeJson(value)).digest('hex');

/** Short-lived local jobs. PC data stays in the existing clinic database;
 * the logged-in PC reads/prepares it automatically, with no operator click.
 * A lost preparation reply reuses the existing document request ID. */
export function createCustomerPortalRequests({storeId,now=()=>Date.now()}={}) {
  const jobs=new Map();let closed=false;
  const check=context=>{
    if(closed)fail('CLOSED','매장 PC 연결을 다시 확인해 주세요.');
    if(!context||context.storeId!==storeId||!id(context.deviceId)||!id(context.actorId)||!id(context.authGrantId)||!['director','therapist'].includes(context.role))fail('AUTH_REQUIRED','현재 매장 직원으로 확인해 주세요.');
    context.assertCurrent?.();
  };
  function clean(){for(const [key,row]of jobs){if(now()-row.createdAt>300000)jobs.delete(key);
    else if(row.state==='processing'&&now()-row.claimedAt>30000){row.state='queued';row.pcOwner=null;row.queuedAt=now();}}}
  function owned(requestId,context){
    check(context);const job=jobs.get(requestId);
    if(!job||job.owner!==identity(context))fail('REQUEST_NOT_FOUND','같은 매장·직원의 요청을 다시 확인해 주세요.');
    job.assertCurrent();return job;
  }
  return {
    start(input,context){
      check(context);clean();
      if(!object(input)||Object.keys(input).sort().join()!=='operation,payload,requestId'||!id(input.requestId)||!operations.has(input.operation)||!object(input.payload)||Buffer.byteLength(canonicalizeJson(input))>65536)fail('INVALID','고객 작업 요청을 확인해 주세요.');
      if(['overview','prepare','signature-read'].includes(input.operation)&&context.role!=='director')fail('FORBIDDEN','고객 장부는 매장관리자 계정에서 확인해 주세요.');
      if(input.operation==='terminal-search'&&(context.customerTerminal!==true||context.role!=='director'))fail('FORBIDDEN','등록된 고객용 기기에서 고객을 찾아 주세요.');
      const staffLedger = isStaffLedgerPortalOperation(input.operation);
      const terminalLedger = staffLedger && context.customerTerminal === true && context.customerTerminalLedger === true && id(context.customerTerminalPcDeviceId);
      if (staffLedger && (context.platform !== 'android' || context.customerTerminal === true && !terminalLedger || context.role !== 'director'))
        fail('FORBIDDEN', '직원용 기기에서 매장관리자로 로그인해 주세요.');
      const key=input.requestId,original=fingerprint(input),prior=jobs.get(key);
      if(prior){if(prior.owner!==identity(context))fail('AUTH_CHANGED','직원 계정이 바뀌어 이전 요청을 종료했습니다. 같은 버튼으로 다시 시작해 주세요.');if(prior.original!==original)fail('REQUEST_REUSED','이미 보낸 요청의 내용이 달라졌습니다.');prior.assertCurrent();return {requestId:key,state:prior.state,...(prior.result?{result:structuredClone(prior.result)}:{}),...(prior.error?{error:prior.error}:{})};}
      if([...jobs.values()].filter(row=>row.owner===identity(context)&&['queued','processing'].includes(row.state)).length>=3||jobs.size>=300)fail('BUSY','앞서 요청한 고객 작업을 먼저 확인해 주세요.');
      jobs.set(key,{requestId:key,operation:input.operation,payload:structuredClone(input.payload),owner:identity(context),original,source:{deviceId:context.deviceId,actorId:context.actorId,role:context.role,storeId,...(staffLedger?{platform:context.platform}:{}),...(terminalLedger?{customerTerminalLedger:true}:{}),...(context.customerTerminal===true?{customerTerminal:true,...(context.customerTerminalPcDeviceId?{pcDeviceId:context.customerTerminalPcDeviceId}:{})}:{})},assertCurrent:()=>{check(context);},state:'queued',createdAt:now(),queuedAt:now(),result:null,error:null,pcOwner:null});
      return {requestId:key,state:'queued'};
    },
    status(input,context){
      if(!object(input)||Object.keys(input).join()!=='requestId')fail('INVALID','조회 요청을 확인해 주세요.');
      clean();const job=owned(input.requestId,context);
      if(job.state==='queued'&&now()-job.queuedAt>20000){job.state='failed';job.error={code:'CUSTOMER_PORTAL_PC_UNAVAILABLE',message:'로그인된 매장 PC와 연결을 확인한 뒤 다시 시도해 주세요.'};}
      return {requestId:job.requestId,state:job.state,...(job.result?{result:structuredClone(job.result)}:{}),...(job.error?{error:job.error}:{})};
    },
    poll(context){
      check(context);if(!['pc','windows'].includes(context.platform))fail('PC_REQUIRED','이 요청은 매장 PC에서 확인합니다.');clean();
      const rows=[];
      for(const job of jobs.values()){
        if(job.state!=='queued')continue;
        if(job.source.pcDeviceId&&job.source.pcDeviceId!==context.deviceId)continue;
        try{job.assertCurrent();}catch{job.state='failed';job.error={code:'CUSTOMER_PORTAL_AUTH_CHANGED',message:'직원 계정이 바뀌어 요청을 종료했습니다.'};continue;}
        if(job.source.actorId!==context.actorId||job.source.role!==context.role){job.state='failed';job.error={code:'CUSTOMER_PORTAL_PC_ACCOUNT_CHANGED',message:'휴대폰과 매장 PC의 현재 직원 계정을 맞춰 주세요.'};continue;}
        job.state='processing';job.claimedAt=now();job.pcOwner=identity(context);rows.push({requestId:job.requestId,operation:job.operation,payload:structuredClone(job.payload),source:job.source});
        if(rows.length>=3)break;
      }
      return {requests:rows};
    },
    complete(input,context){
      check(context);const job=jobs.get(input?.requestId);
      if(!job||job.pcOwner!==identity(context)||!['processing','complete','failed'].includes(job.state))fail('PC_SCOPE_CHANGED','이 고객 작업을 처리한 PC 계정을 다시 확인해 주세요.');
      job.assertCurrent();
      if(input.error){
        if(Object.keys(input).sort().join()!=='error,requestId'||!object(input.error)||!id(input.error.code)||typeof input.error.message!=='string'||input.error.message.length>500)fail('INVALID','오류 결과를 확인해 주세요.');
        if(job.state==='processing'){job.state='failed';job.error={code:input.error.code,message:input.error.message};}
      }else{
        if(Object.keys(input).sort().join()!=='requestId,result'||!object(input.result)||Buffer.byteLength(canonicalizeJson(input.result))>900000)fail('INVALID','고객 화면의 결과를 확인해 주세요.');
        if(job.state==='complete'&&fingerprint(job.result)!==fingerprint(input.result))fail('REQUEST_REUSED','이미 처리한 고객 작업의 결과가 달라졌습니다.');
        if(job.state==='processing'){job.state='complete';job.result=structuredClone(input.result);}
      }
      return {requestId:job.requestId,state:job.state};
    },
    close(){closed=true;jobs.clear();},
  };
}
