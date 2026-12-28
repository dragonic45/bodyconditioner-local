import {DatabaseSync} from 'node:sqlite';
import {canonicalizeJson} from '../../src/domain/deviceSync.js';
import {signatureFail} from '../../src/domain/customerSignatures.js';
import {validateCustomerAccountPage} from '../../src/domain/customerAccountOverview.js';
import {customerTerminalLedgerView} from '../../src/domain/customerTerminalLedger.js';
import {terminalCustomerSearch,terminalCustomerChoice} from '../../src/domain/customerTerminalSearch.js';

const fail=(code,message)=>signatureFail(`CUSTOMER_TERMINAL_${code}`,message);
const validId=v=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=256;
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,keys)=>object(v)&&Object.keys(v).sort().join()===keys.sort().join();

// Customer-only selection stays bound to this enrolled device and the current
// store PC. A separate approval is required for temporary ledger entry.
export function createCustomerTerminalSessions({databasePath,realmId,storeId,portal,readCustomer,readPcSession=()=>null,now=()=>new Date()}){
 if(typeof readCustomer!=='function')throw new TypeError('고객 장부의 현재 매장 범위 확인이 필요합니다.');
 const db=new DatabaseSync(databasePath,{timeout:5000}),requests=new Map(),selectedSessions=new Map();let closed=false;
 db.exec(`CREATE TABLE IF NOT EXISTS customer_terminal_ledger_sessions(
  realm_id TEXT NOT NULL,store_id TEXT NOT NULL,device_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL,customer_id TEXT NOT NULL,actor_id TEXT NOT NULL,pc_device_id TEXT NOT NULL,document_id TEXT NOT NULL,
  PRIMARY KEY(realm_id,store_id,device_id));
 CREATE TABLE IF NOT EXISTS customer_terminal_ledger_passwords(
  realm_id TEXT NOT NULL,store_id TEXT NOT NULL,device_id TEXT NOT NULL,record TEXT NOT NULL,
  PRIMARY KEY(realm_id,store_id,device_id));`);
 const isCustomerOnlyDevice=deviceId=>!!db.prepare('SELECT 1 FROM customer_terminal_devices WHERE realm_id=? AND store_id=? AND device_id=?').get(realmId,storeId,deviceId);
 const terminal=context=>{if(closed||context.storeId!==storeId||context.realmId&&context.realmId!==realmId||context.platform!=='android'||!validId(context.deviceId))fail('FORBIDDEN','현재 매장의 고객 전용 기기를 확인해 주세요.');context.assertCurrent?.();
  if(!isCustomerOnlyDevice(context.deviceId))fail('FORBIDDEN','직원이 고객 전용 기기를 먼저 준비해 주세요.');};
 const assignment=context=>{terminal(context);const row=db.prepare('SELECT * FROM customer_terminal_ledger_sessions WHERE realm_id=? AND store_id=? AND device_id=?').get(realmId,storeId,context.deviceId);if(row){const customer=readCustomer({customerId:row.customer_id,storeId});if(customer?.id!==row.customer_id||customer.storeId!==storeId||customer.deletedAt){clear(context.deviceId);return undefined;}}return row;};
 const clear=deviceId=>{selectedSessions.delete(deviceId);return db.prepare('DELETE FROM customer_terminal_ledger_sessions WHERE realm_id=? AND store_id=? AND device_id=?').run(realmId,storeId,deviceId);};
 function owner(context){terminal(context);const registered=db.prepare('SELECT * FROM customer_terminal_devices WHERE realm_id=? AND store_id=? AND device_id=?').get(realmId,storeId,context.deviceId);
  const current=readPcSession({sourceDeviceId:registered.pc_device_id,deviceId:context.deviceId,localStoreId:storeId});
  if(!current||!validId(current.actorId)||current.pcDeviceId!==registered.pc_device_id||typeof current.sessionRevision!=='string')fail('PC_ACCOUNT_REQUIRED','매장 PC의 관리자 업무 로그인을 확인해 주세요.');
  return current;
 }
 function requireIdleTerminal(deviceId){
  if(db.prepare('SELECT 1 FROM customer_signature_handoffs WHERE realm_id=? AND store_id=? AND target_device_id=? AND ended_at IS NULL').get(realmId,storeId,deviceId))
   fail('DEVICE_BUSY','작성 중인 설문이나 서명을 먼저 마쳐 주세요.');
 }
 function authorizeLedgerDevice(context){
  const current=owner(context);
  requireIdleTerminal(context.deviceId);
  return current;
 }
 function ownerScope(expected,context){const assertCurrent=()=>{terminal(context);if(canonicalizeJson(owner(context))!==canonicalizeJson(expected))fail('CHANGED','매장 PC 계정이 바뀌었습니다. 고객을 다시 찾아 주세요.');};assertCurrent();
  return {...context,actorId:expected.actorId,role:'director',authGrantId:`customer-terminal-search:${expected.sessionRevision}`,customerTerminal:true,customerTerminalPcDeviceId:expected.pcDeviceId,assertCurrent};
 }
 function selected(input,context){
  const currentOwner=owner(context),customer=readCustomer({customerId:input.payload.customerId,storeId});
  if(!customer||customer.id!==input.payload.customerId||customer.storeId!==storeId||customer.deletedAt||customer.archivedAt||customer.listArchive?.archived===true)fail('CHANGED','현재 매장의 고객을 다시 찾아 주세요.');
  requireIdleTerminal(context.deviceId);
  const previous=assignment(context);
  if(previous?.assignment_id===`terminal-select:${input.requestId}`){const expected=selectedSessions.get(context.deviceId);if(previous.customer_id!==customer.id||!expected||canonicalizeJson(expected)!==canonicalizeJson(currentOwner))fail('CHANGED','같은 고객 선택의 결과를 다시 확인해 주세요.');return previous;}
  db.prepare(`INSERT INTO customer_terminal_ledger_sessions VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(realm_id,store_id,device_id) DO UPDATE SET
   assignment_id=excluded.assignment_id,customer_id=excluded.customer_id,actor_id=excluded.actor_id,pc_device_id=excluded.pc_device_id,document_id=excluded.document_id`)
   .run(realmId,storeId,context.deviceId,`terminal-select:${input.requestId}`,customer.id,currentOwner.actorId,currentOwner.pcDeviceId,'');
  selectedSessions.set(context.deviceId,structuredClone(currentOwner));return assignment(context);
 }
 function projectSearch(result,context){
  terminal(context);if(!exact(result,['customers'])||!Array.isArray(result.customers)||result.customers.length>20)fail('RESPONSE','고객 검색 결과를 다시 확인해 주세요.');
  const seen=new Set();
  for(const choice of result.customers){if(!object(choice))fail('RESPONSE','고객 검색 결과를 다시 확인해 주세요.');const customer=readCustomer({customerId:choice.id,storeId});
   if(!exact(choice,['id','name','phoneLabel','unsignedCount'])||!validId(choice.id)||seen.has(choice.id)
    ||!customer||customer.id!==choice.id||customer.storeId!==storeId||customer.deletedAt||customer.archivedAt||customer.listArchive?.archived===true
    ||choice.name!==(customer.name||'이름 미입력')||choice.phoneLabel!==terminalCustomerChoice(customer,0).phoneLabel
    ||!Number.isSafeInteger(choice.unsignedCount)||choice.unsignedCount<0)fail('RESPONSE','현재 매장의 고객 검색 결과를 다시 확인해 주세요.');seen.add(choice.id);
  }
  return structuredClone(result);
 }
 function project(result,operation,row,context){
  if(operation==='overview'){
   if(!exact(result,['ledger']))fail('RESPONSE','고객 장부 응답을 다시 확인해 주세요.');if(result.ledger===null)return result;
   const data=result.ledger;if(!exact(data,['overview','credits','rowBalances'])||!Array.isArray(data.credits)||!Array.isArray(data.rowBalances))fail('RESPONSE','고객 장부 응답을 다시 확인해 주세요.');
   validateCustomerAccountPage(data.overview,row.customer_id,storeId);
   if(data.credits.some(item=>!exact(item,['id','customerId','storeId','date','unit','paid','bonus'])||item.customerId!==row.customer_id||item.storeId!==storeId)
    ||data.rowBalances.some(item=>!exact(item,['rowId','customerId','storeId','remainingBalance'])||item.customerId!==row.customer_id||item.storeId!==storeId))fail('RESPONSE','현재 고객의 금액 내역을 다시 확인해 주세요.');
   customerTerminalLedgerView(data,{customerId:row.customer_id,storeId});return structuredClone(result);
  }
  if(!object(result)||result.document?.customer?.id!==row.customer_id||result.document.storeId!==storeId||result.document.kind!=='ledger_ack'||!validId(result.id)||result.document.id!==result.id)fail('RESPONSE','현재 고객의 확인 문서를 다시 확인해 주세요.');
  const stored=db.prepare(`SELECT d.document_json,d.target_device_id,s.submission_json AS response_json FROM customer_signature_documents d LEFT JOIN customer_signature_submissions s ON s.document_id=d.id
   WHERE d.id=? AND d.realm_id=? AND d.store_id=? AND d.customer_id=?`).get(result.id,realmId,storeId,row.customer_id);
  if(!stored||canonicalizeJson(JSON.parse(stored.document_json))!==canonicalizeJson(result.document))fail('RESPONSE','PC에 보관한 확인 문서를 다시 확인해 주세요.');
  if(operation==='prepare'){
   if(result.state!=='prepared'||stored.target_device_id!==context.deviceId||stored.response_json)fail('RESPONSE','현재 기기에 준비한 확인 문서를 다시 확인해 주세요.');
   return {id:result.id,state:'prepared',document:JSON.parse(stored.document_json)};
  }
  const submitted=stored.response_json?JSON.parse(stored.response_json):null;
  if(result.state!=='signed'||typeof submitted?.signaturePng!=='string')fail('RESPONSE','저장된 확인 서명을 다시 확인해 주세요.');
  return {id:result.id,state:'signed',document:JSON.parse(stored.document_json),submission:submitted};
 }
 const identity=row=>row?canonicalizeJson([row.assignment_id,row.customer_id,row.actor_id,row.pc_device_id]):null;
 function scoped(row,context){const current=()=>{terminal(context);if(identity(assignment(context))!==identity(row))fail('CHANGED','고객 장부가 바뀌었습니다. 새로 확인해 주세요.');
   if(row.assignment_id.startsWith('terminal-select:')){const expected=selectedSessions.get(context.deviceId);if(!expected||canonicalizeJson(owner(context))!==canonicalizeJson(expected))fail('CHANGED','매장 PC 계정이 바뀌었습니다. 고객을 다시 찾아 주세요.');}};current();
  return {...context,actorId:row.actor_id,role:'director',authGrantId:`customer-terminal:${row.assignment_id}`,customerTerminal:true,customerTerminalPcDeviceId:row.pc_device_id,assertCurrent:current};}
 function once(action,input,context,work){terminal(context);const original=canonicalizeJson(input),prior=db.prepare('SELECT * FROM customer_signature_requests WHERE realm_id=? AND store_id=? AND request_id=?').get(realmId,storeId,input.requestId);
  if(prior){if(prior.action!==action||prior.device_id!==context.deviceId||prior.fingerprint!==original)fail('REQUEST_REUSED','같은 요청의 내용을 다시 확인해 주세요.');return JSON.parse(prior.response_json);}
  db.exec('BEGIN IMMEDIATE');try{const result=work();terminal(context);db.prepare('INSERT INTO customer_signature_requests VALUES(?,?,?,?,?,?,?)').run(realmId,storeId,input.requestId,action,context.deviceId,original,canonicalizeJson(result));db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}
 return {
  isCustomerOnlyDevice,
  staffFieldIdle(deviceId) {
   if (closed) return false;
   requireIdleTerminal(deviceId);
   const row=db.prepare('SELECT * FROM customer_terminal_ledger_sessions WHERE realm_id=? AND store_id=? AND device_id=?')
    .get(realmId,storeId,deviceId);
   if (!row) return true;
   // Only an unlinked search selection can outlive its in-memory PC login.
   // An assignment or a document handoff must be ended through its own workflow.
   const prefix='terminal-select:';
   if (row.document_id!=='' || !row.assignment_id.startsWith(prefix) ||
     !validId(row.assignment_id.slice(prefix.length))) return false;
   const registered=db.prepare('SELECT pc_device_id FROM customer_terminal_devices WHERE realm_id=? AND store_id=? AND device_id=?')
    .get(realmId,storeId,deviceId);
   if (!registered || registered.pc_device_id!==row.pc_device_id) return false;
   const expected=selectedSessions.get(deviceId);
   if (expected) {
    const current=readPcSession({sourceDeviceId:registered.pc_device_id,deviceId,localStoreId:storeId});
    if (current && canonicalizeJson(current)===canonicalizeJson(expected)) return false;
   }
   // Compare the original row and check for a newly opened handoff in the
   // same statement, even if another connection changed the device meanwhile.
   const removed=db.prepare(`DELETE FROM customer_terminal_ledger_sessions
    WHERE realm_id=? AND store_id=? AND device_id=? AND assignment_id=? AND customer_id=?
     AND actor_id=? AND pc_device_id=? AND document_id=''
     AND NOT EXISTS (SELECT 1 FROM customer_signature_handoffs
       WHERE realm_id=? AND store_id=? AND target_device_id=? AND ended_at IS NULL)`)
    .run(realmId,storeId,deviceId,row.assignment_id,row.customer_id,row.actor_id,row.pc_device_id,
      realmId,storeId,deviceId);
   if (removed.changes!==1) return false;
   selectedSessions.delete(deviceId);
   return true;
  },
  authorizeLedgerDevice,
  authorizeLedgerApproval(deviceId,context,{ idle = true }={}){
   if(!['pc','windows'].includes(context.platform)||context.role!=='director')fail('FORBIDDEN','매장 PC에서 관리자로 로그인해 주세요.');
   const deviceContext={...context,deviceId,platform:'android'};
   const current=idle?authorizeLedgerDevice(deviceContext):owner(deviceContext);
   if(current.pcDeviceId!==context.deviceId||current.actorId!==context.actorId)fail('FORBIDDEN','태블릿을 등록한 매장 PC에서 승인해 주세요.');
   return current;
  },
  ledgerPasswordStorage: {
   read(deviceId){return db.prepare('SELECT record FROM customer_terminal_ledger_passwords WHERE realm_id=? AND store_id=? AND device_id=?').get(realmId,storeId,deviceId)?.record??null;},
   write(deviceId,record){db.prepare(`INSERT INTO customer_terminal_ledger_passwords VALUES(?,?,?,?)
    ON CONFLICT(realm_id,store_id,device_id) DO UPDATE SET record=excluded.record`).run(realmId,storeId,deviceId,record);},
   remove(deviceId){db.prepare('DELETE FROM customer_terminal_ledger_passwords WHERE realm_id=? AND store_id=? AND device_id=?').run(realmId,storeId,deviceId);},
  },
  assign(prepared,input,context){
   if(!['pc','windows'].includes(context.platform)||context.role!=='director'||prepared?.document?.kind!=='ledger_ack')return;
   if(!isCustomerOnlyDevice(input.targetDeviceId))return;
   context.assertCurrent?.();const current=db.prepare('SELECT * FROM customer_terminal_ledger_sessions WHERE realm_id=? AND store_id=? AND device_id=?').get(realmId,storeId,input.targetDeviceId);
   if(current&&current.customer_id===input.customerId&&current.actor_id===context.actorId&&current.pc_device_id===context.deviceId){db.prepare('UPDATE customer_terminal_ledger_sessions SET document_id=? WHERE realm_id=? AND store_id=? AND device_id=?').run(prepared.id,realmId,storeId,input.targetDeviceId);return;}
   db.prepare(`INSERT INTO customer_terminal_ledger_sessions VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(realm_id,store_id,device_id) DO UPDATE SET
    assignment_id=excluded.assignment_id,customer_id=excluded.customer_id,actor_id=excluded.actor_id,pc_device_id=excluded.pc_device_id,document_id=excluded.document_id`)
    .run(realmId,storeId,input.targetDeviceId,input.requestId,input.customerId,context.actorId,context.deviceId,prepared.id);
  },
  clearForDocument(documentId){db.prepare('DELETE FROM customer_terminal_ledger_sessions WHERE realm_id=? AND store_id=? AND document_id=?').run(realmId,storeId,documentId);},
  hasAcceptedRequest(requestId){return !!db.prepare('SELECT 1 FROM customer_signature_requests WHERE realm_id=? AND store_id=? AND request_id=?').get(realmId,storeId,requestId);},
  clearForNewSurvey(deviceId){clear(deviceId);},
  async handle(action,input,context){
   terminal(context);
   if(action==='terminal-request'){
    for(const[key,value]of requests)if(+new Date(now())-value.at>300000)requests.delete(key);
    if(!exact(input,['requestId','operation','payload'])||!validId(input.requestId)||!['search','select','overview','prepare','signature-read'].includes(input.operation)||!object(input.payload))fail('INVALID','선택한 날짜와 장부 요청을 확인해 주세요.');
    if(input.operation==='search'){
     const search=terminalCustomerSearch(input.payload),expected=owner(context),searchContext=ownerScope(expected,context);
     const result=portal.start({...input,operation:'terminal-search',payload:search},searchContext);
     requests.set(input.requestId,{operation:'search',owner:expected,deviceId:context.deviceId,at:+new Date(now())});
     return result.state==='complete'?{...result,result:projectSearch(result.result,context)}:result;
    }
    if(input.operation==='select'){
     if(!exact(input.payload,['customerId'])||!validId(input.payload.customerId))fail('INVALID','장부를 확인할 고객을 선택해 주세요.');
     const previousSession=selectedSessions.get(context.deviceId);let row,result;
     db.exec('BEGIN IMMEDIATE');try{row=selected(input,context);result=portal.start({...input,operation:'overview',payload:{customerId:row.customer_id}},scoped(row,context));db.exec('COMMIT');}
     catch(error){db.exec('ROLLBACK');if(previousSession)selectedSessions.set(context.deviceId,previousSession);else selectedSessions.delete(context.deviceId);throw error;}
     requests.set(input.requestId,{operation:'overview',identity:identity(row),deviceId:context.deviceId,at:+new Date(now())});
     return result.state==='complete'?{...result,result:project(result.result,'overview',row,context)}:result;
    }
    const fields={overview:['offset','revision'],prepare:['rowId','revision'],'signature-read':['id']}[input.operation];
    if(Object.keys(input.payload).some(key=>!fields.includes(key)))fail('INVALID','배정된 고객의 장부만 확인할 수 있습니다.');
    const row=assignment(context);if(!row){if(input.operation==='overview')return {requestId:input.requestId,state:'complete',result:{ledger:null}};fail('NOT_ASSIGNED','직원이 고객님의 장부를 먼저 준비해 주세요.');}
    if(input.operation==='overview'&&(input.payload.offset!==undefined&&(!Number.isSafeInteger(input.payload.offset)||input.payload.offset<0)||input.payload.revision!==undefined&&!/^[a-f0-9]{64}$/.test(input.payload.revision)))fail('INVALID','이전 내역의 위치를 확인해 주세요.');
    if(input.operation==='prepare'&&(!validId(input.payload.rowId)||!/^[a-f0-9]{64}$/.test(input.payload.revision??''))||input.operation==='signature-read'&&!validId(input.payload.id))fail('INVALID','확인할 내역을 선택해 주세요.');
    const result=portal.start({...input,payload:{...input.payload,customerId:row.customer_id}},scoped(row,context));
    requests.set(input.requestId,{operation:input.operation,identity:identity(row),deviceId:context.deviceId,at:+new Date(now())});
    for(const[key,value]of requests)if(+new Date(now())-value.at>300000)requests.delete(key);return result.state==='complete'?{...result,result:project(result.result,input.operation,row,context)}:result;
   }
   if(action==='terminal-status'){
    if(!exact(input,['requestId'])||!validId(input.requestId))fail('INVALID','같은 요청의 결과를 확인해 주세요.');
    const request=requests.get(input.requestId);if(!request||request.deviceId!==context.deviceId)fail('CHANGED','현재 고객의 요청을 다시 확인해 주세요.');
    if(request.operation==='search'){const result=portal.status(input,ownerScope(request.owner,context));return result.state==='complete'?{...result,result:projectSearch(result.result,context)}:result;}
    const row=assignment(context);if(!row)fail('NOT_ASSIGNED','현재 고객 장부를 다시 확인해 주세요.');
    if(request.identity!==identity(row))fail('CHANGED','현재 고객의 요청을 다시 확인해 주세요.');
    const result=portal.status(input,scoped(row,context));return result.state==='complete'?{...result,result:project(result.result,request.operation,row,context)}:result;
   }
   if(action==='terminal-end'){
    if(!exact(input,['requestId'])||!validId(input.requestId))fail('INVALID','고객 대기 요청을 확인해 주세요.');
    return once(action,input,context,()=>{clear(context.deviceId);return {requestId:input.requestId,closed:true};});
   }
   if(action==='terminal-cancel'){
    if(!exact(input,['id','requestId'])||!validId(input.id)||!validId(input.requestId))fail('INVALID','작성 중인 화면을 확인해 주세요.');
    return once(action,input,context,()=>{const row=db.prepare(`SELECT h.*,s.document_id AS signed,i.document_id AS answered FROM customer_signature_handoffs h
     LEFT JOIN customer_signature_submissions s ON s.document_id=h.document_id LEFT JOIN customer_self_intake_submissions i ON i.document_id=h.document_id
     WHERE h.realm_id=? AND h.store_id=? AND h.target_device_id=? AND h.document_id=?`).get(realmId,storeId,context.deviceId,input.id);
    if(!row)fail('NOT_FOUND','이 기기에 준비한 화면을 확인해 주세요.');if(row.signed||row.answered)fail('RECEIVED','보낸 내용은 저장 결과를 먼저 확인해 주세요.');
    db.prepare('UPDATE customer_signature_handoffs SET ended_at=COALESCE(ended_at,?),ended_by=COALESCE(ended_by,?),ended_on_device=COALESCE(ended_on_device,?) WHERE document_id=?').run(new Date(now()).toISOString(),`customer-terminal:${context.deviceId}`,context.deviceId,input.id);return {id:input.id,requestId:input.requestId,closed:true};});
   }
   fail('INVALID','고객 전용 화면의 요청을 확인해 주세요.');
  },close(){closed=true;db.close();}
 };
}
