import { DatabaseSync } from 'node:sqlite';
import { createHash,randomUUID } from 'node:crypto';
import { canonicalizeJson } from '../../src/domain/deviceSync.js';
import { signatureFail } from '../../src/domain/customerSignatures.js';
import { SKIN_INTAKE_QUESTIONS,BODY_INTAKE_QUESTIONS } from '../../src/domain/customerSelfIntake.js';
import { validateCustomerSelfIntakeSubmission } from '../../src/domain/customerSelfIntakeSubmission.js';
import { businessSurveyPcIntake } from './customerBusinessSurveyIntake.js';

const fail=(code,message)=>signatureFail(`CUSTOMER_INTAKE_${code}`,message);
const hash=value=>createHash('sha256').update(canonicalizeJson(value)).digest('hex');
const id=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=512;
const decode=value=>value?JSON.parse(value):null;

/** Customer-authored originals stay in this store-PC database. Linking never
 * rewrites a staff chart or guesses an existing customer from a name. */
export function createCustomerSelfIntakeService({databasePath,realmId,storeId,readCustomer=()=>null,beforeTabletHandoff,now=()=>new Date()}={}){
  const db=new DatabaseSync(databasePath,{timeout:5000});let closed=false;
  db.exec(`CREATE TABLE IF NOT EXISTS customer_terminal_devices(
    realm_id TEXT NOT NULL,store_id TEXT NOT NULL,device_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,pc_device_id TEXT NOT NULL,store_name TEXT NOT NULL,
    PRIMARY KEY(realm_id,store_id,device_id));
    CREATE TABLE IF NOT EXISTS customer_self_intake_documents(
    id TEXT PRIMARY KEY,realm_id TEXT NOT NULL,store_id TEXT NOT NULL,target_device_id TEXT NOT NULL,
    document_json TEXT NOT NULL,created_at TEXT NOT NULL,actor_id TEXT NOT NULL,pc_device_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS customer_self_intake_submissions(
    document_id TEXT PRIMARY KEY,request_id TEXT NOT NULL,response_json TEXT NOT NULL,receipt_json TEXT NOT NULL,submitted_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS customer_self_intake_links(
    document_id TEXT PRIMARY KEY,customer_id TEXT NOT NULL,linked_at TEXT NOT NULL,actor_id TEXT NOT NULL,pc_device_id TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS customer_self_intake_document_no_update BEFORE UPDATE ON customer_self_intake_documents
      BEGIN SELECT RAISE(ABORT,'CUSTOMER_INTAKE_IMMUTABLE'); END;
    CREATE TRIGGER IF NOT EXISTS customer_self_intake_submission_no_update BEFORE UPDATE ON customer_self_intake_submissions
      BEGIN SELECT RAISE(ABORT,'CUSTOMER_INTAKE_IMMUTABLE'); END;
    CREATE TRIGGER IF NOT EXISTS customer_self_intake_link_no_update BEFORE UPDATE ON customer_self_intake_links
      BEGIN SELECT RAISE(ABORT,'CUSTOMER_INTAKE_IMMUTABLE'); END;`);
  const stamp=()=>new Date(now()).toISOString();
  const check=(context,pc)=>{
    if(closed||context?.storeId!==storeId||context.realmId&&context.realmId!==realmId||!id(context?.deviceId))fail('FORBIDDEN','현재 매장의 고객 작성 화면을 확인해 주세요.');
    if(pc&&(!['pc','windows'].includes(context.platform)||!['director','therapist'].includes(context.role)||!id(context.actorId)))fail('PC_REQUIRED','직원 확인은 매장 PC에서 처리합니다.');
    if(!pc&&context.platform!=='android')fail('PHONE_REQUIRED','연결된 휴대기기에서 작성해 주세요.');
    context.assertCurrent?.();
  };
  const row=id=>db.prepare(`SELECT d.*,h.document_id AS handoff_id,h.ended_at,s.response_json,s.receipt_json,s.submitted_at,l.customer_id
    FROM customer_self_intake_documents d LEFT JOIN customer_signature_handoffs h ON h.document_id=d.id
    LEFT JOIN customer_self_intake_submissions s ON s.document_id=d.id LEFT JOIN customer_self_intake_links l ON l.document_id=d.id
    WHERE d.realm_id=? AND d.store_id=? AND d.id=?`).get(realmId,storeId,id);
  const requireRow=(documentId,context,phone=false)=>{const value=row(documentId);if(!value||phone&&(!value.handoff_id||value.target_device_id!==context.deviceId))fail('NOT_FOUND','이 기기에 준비한 작성 화면을 확인해 주세요.');return value;};
  function once(action,input,context,work){
    const fingerprint=hash({action,input,...(action==='submit-pc-intake'?{actorId:context.actorId}:{})}),prior=db.prepare('SELECT * FROM customer_signature_requests WHERE realm_id=? AND store_id=? AND request_id=?').get(realmId,storeId,input.requestId);
    if(prior){if(prior.action!==action||prior.device_id!==context.deviceId||prior.fingerprint!==fingerprint)fail('REQUEST_REUSED','이미 저장한 요청의 내용이 달라졌습니다.');return decode(prior.response_json);}
    db.exec('BEGIN IMMEDIATE');
    const pc = !['submit-intake','phone-end','customer-home','customer-next','customer-standby','customer-lobby'].includes(action);
    try{check(context,pc);const result=work();check(context,pc);
      db.prepare('INSERT INTO customer_signature_requests VALUES(?,?,?,?,?,?,?)').run(realmId,storeId,input.requestId,action,context.deviceId,fingerprint,canonicalizeJson(result));db.exec('COMMIT');return result;
    }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
  }
  const documentFor=(documentId,storeName,createdAt,source='assigned-device')=>({id:documentId,schema:'customer-self-intake-v1',kind:'self_intake',source,
    title:'고객 상담 설문',storeName,createdAt,registrationPolicy:'new-customer-name-phone-v1',acceptedFormVersions:[1,2,3],skinQuestions:SKIN_INTAKE_QUESTIONS,bodyQuestions:BODY_INTAKE_QUESTIONS,
    notice:'기본정보로 상담을 구분합니다. 작성 내용은 이 매장 PC에 보관합니다.',retention:{months:36,basisDate:null,scheduledDeletionDate:null,automaticDeletion:false}});
  const storeAnswer=(input,form)=>{
    const at=stamp(),receipt={id:input.id,requestId:input.requestId,status:'answered',savedAt:at,storeId,retainedOn:'store_pc',language:form.presentation?.language??'ko',responseHash:hash(form)};
    db.prepare('INSERT INTO customer_self_intake_submissions VALUES(?,?,?,?,?)').run(input.id,input.requestId,canonicalizeJson(form),canonicalizeJson(receipt),at);
    return {id:input.id,requestId:input.requestId,status:'answered',receipt};
  };
  return {
    // This creates a waiting screen, never a survey, submission, or recording receipt.
    // Only the runtime can pass the validated PC owner, outside the signed client input.
    prepareStandby(input,context,owner){
      check(context,false);
      const lobby = context.localLobby === true && context.localStandby !== true
        && context.role == null && context.actorId == null && context.authGrantId == null;
      const director = context.localStandby === true && context.localLobby !== true && context.role === 'director'
        && id(context.actorId) && id(context.authGrantId) && owner?.actorId === context.actorId;
      if((!lobby && !director) || !id(owner?.pcDeviceId) || !id(owner.actorId)
        || !id(owner.sessionRevision) || typeof owner.storeName!=='string' || owner.storeName.length>200) {
        fail('FORBIDDEN','현재 매장 원장을 확인해 주세요.');
      }
      if(!input || Object.keys(input).join()!=='requestId' || typeof input.requestId!=='string'
        || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.requestId)) {
        fail('INVALID','고객 대기 요청을 확인해 주세요.');
      }
      const verified = {requestId:input.requestId,actorId:owner.actorId,pcDeviceId:owner.pcDeviceId,revision:owner.sessionRevision};
      return once(lobby ? 'customer-lobby' : 'customer-standby',verified,context,()=>{
        if(db.prepare('SELECT 1 FROM customer_signature_handoffs WHERE realm_id=? AND store_id=? AND target_device_id=? AND ended_at IS NULL').get(realmId,storeId,context.deviceId)) {
          fail('DEVICE_BUSY','진행 중인 고객 화면을 먼저 마쳐 주세요.');
        }
        beforeTabletHandoff?.({storeId,deviceId:context.deviceId});
        db.prepare(`INSERT INTO customer_terminal_devices VALUES(?,?,?,?,?,?)
          ON CONFLICT(realm_id,store_id,device_id) DO UPDATE SET actor_id=excluded.actor_id,
          pc_device_id=excluded.pc_device_id,store_name=excluded.store_name`)
          .run(realmId,storeId,context.deviceId,owner.actorId,owner.pcDeviceId,owner.storeName);
        return {requestId:input.requestId,customerHome:true,customerOnly:true,handoff:null,state:'standby'};
      });
    },
    owns:documentId=>!!row(documentId),
    readTabletRecordingReceipt({deviceId,receiptId}){
      if(closed||!id(deviceId)||!id(receiptId))return null;
      // Only the latest submitted survey returned to customer home by this device.
      // An open survey or signature supersedes the waiting screen.
      const match=db.prepare(`SELECT l.customer_id AS customerId,d.actor_id AS actorId
        FROM customer_self_intake_documents d
        JOIN customer_self_intake_submissions s ON s.document_id=d.id
        JOIN customer_signature_handoffs h ON h.document_id=d.id
        LEFT JOIN customer_self_intake_links l ON l.document_id=d.id
        WHERE d.realm_id=? AND d.store_id=? AND d.target_device_id=? AND d.id=?
        AND h.ended_on_device=d.target_device_id AND h.ended_by=?
        AND NOT EXISTS(SELECT 1 FROM customer_self_intake_documents n WHERE n.realm_id=d.realm_id
          AND n.store_id=d.store_id AND n.target_device_id=d.target_device_id AND n.rowid>d.rowid)
        AND NOT EXISTS(SELECT 1 FROM customer_signature_handoffs n WHERE n.realm_id=d.realm_id
          AND n.store_id=d.store_id AND n.target_device_id=d.target_device_id AND n.ended_at IS NULL)`)
        .get(realmId,storeId,deviceId,receiptId,`customer-terminal:${deviceId}`);
      return match??null;
    },
    active(context){
      const active=db.prepare('SELECT document_id FROM customer_signature_handoffs WHERE realm_id=? AND store_id=? AND target_device_id=? AND ended_at IS NULL').get(realmId,storeId,context.deviceId);
      return active&&row(active.document_id)?active.document_id:null;
    },
    handle(action,input,context){
      const pc=!['status','submit-intake','phone-end','customer-home','customer-next'].includes(action);check(context,pc);
      // Customer terminals may finish their assigned, receipted document and
      // start a blank anonymous survey. They never gain staff/customer queries.
      if(action==='customer-home'){
        if(Object.keys(input).sort().join()!=='id,requestId'||!id(input.id)||!id(input.requestId))fail('INVALID','고객 대기 화면 요청을 확인해 주세요.');
        return once(action,input,context,()=>{
          const value=db.prepare(`SELECT d.*,s.receipt_json FROM customer_self_intake_documents d
            JOIN customer_self_intake_submissions s ON s.document_id=d.id WHERE d.id=? AND d.realm_id=? AND d.store_id=?
            UNION ALL SELECT d.id,d.realm_id,d.store_id,d.target_device_id,d.document_json,d.created_at,d.actor_id,d.pc_device_id,s.receipt_json
            FROM customer_signature_documents d JOIN customer_signature_submissions s ON s.document_id=d.id
            WHERE d.id=? AND d.realm_id=? AND d.store_id=?`).get(input.id,realmId,storeId,input.id,realmId,storeId);
          const receipt=decode(value?.receipt_json);
          if(!value||value.target_device_id!==context.deviceId||receipt?.retainedOn!=='store_pc'||receipt.storeId!==storeId)fail('NOT_RECEIVED','매장 PC에 제출한 내용을 먼저 확인해 주세요.');
          const handoff=db.prepare('SELECT * FROM customer_signature_handoffs WHERE document_id=? AND realm_id=? AND store_id=? AND target_device_id=?').get(input.id,realmId,storeId,context.deviceId);
          if(!handoff)fail('NOT_FOUND','이 기기에 준비한 고객 화면을 확인해 주세요.');
          const document=decode(value.document_json);
          db.prepare(`INSERT INTO customer_terminal_devices VALUES(?,?,?,?,?,?)
            ON CONFLICT(realm_id,store_id,device_id) DO UPDATE SET actor_id=excluded.actor_id,pc_device_id=excluded.pc_device_id,store_name=excluded.store_name`)
            .run(realmId,storeId,context.deviceId,value.actor_id,value.pc_device_id,document.storeName??'');
          db.prepare('UPDATE customer_signature_handoffs SET ended_at=COALESCE(ended_at,?),ended_by=COALESCE(ended_by,?),ended_on_device=COALESCE(ended_on_device,?) WHERE document_id=?')
            .run(stamp(),`customer-terminal:${context.deviceId}`,context.deviceId,input.id);
          return {id:input.id,requestId:input.requestId,state:'ended',handoff:null,customerHome:true};
        });
      }
      if(action==='customer-next'){
        if(Object.keys(input).join()!=='requestId'||!id(input.requestId))fail('INVALID','새 설문 요청을 확인해 주세요.');
        return once(action,input,context,()=>{
          const terminal=db.prepare('SELECT * FROM customer_terminal_devices WHERE realm_id=? AND store_id=? AND device_id=?').get(realmId,storeId,context.deviceId);
          if(!terminal)fail('FORBIDDEN','직원이 이 기기의 고객 전용 화면을 먼저 준비해 주세요.');
          context.requirePcOwner?.(terminal);
          if(db.prepare('SELECT 1 FROM customer_signature_handoffs WHERE realm_id=? AND store_id=? AND target_device_id=? AND ended_at IS NULL').get(realmId,storeId,context.deviceId))fail('DEVICE_BUSY','준비된 고객 화면을 먼저 확인해 주세요.');
          beforeTabletHandoff?.({storeId,deviceId:context.deviceId});
          context.requirePcOwner?.(terminal);
          const documentId=randomUUID(),createdAt=stamp(),document=documentFor(documentId,terminal.store_name,createdAt);
          db.prepare('INSERT INTO customer_self_intake_documents VALUES(?,?,?,?,?,?,?,?)').run(documentId,realmId,storeId,context.deviceId,canonicalizeJson(document),createdAt,terminal.actor_id,terminal.pc_device_id);
          db.prepare('INSERT INTO customer_signature_handoffs VALUES(?,?,?,?,NULL,NULL,NULL)').run(documentId,realmId,storeId,context.deviceId);
          return {requestId:input.requestId,handoff:{id:documentId,state:'prepared',document}};
        });
      }
      if(action==='prepare-intake'){
        if(Object.keys(input).sort().join()!=='requestId,storeName,targetDeviceId'||!id(input.requestId)||!id(input.targetDeviceId)||typeof input.storeName!=='string'||input.storeName.length>200)fail('INVALID','고객 작성 요청을 확인해 주세요.');
        return once(action,input,context,()=>{
          if(db.prepare('SELECT 1 FROM customer_signature_handoffs WHERE realm_id=? AND store_id=? AND target_device_id=? AND ended_at IS NULL').get(realmId,storeId,input.targetDeviceId))fail('DEVICE_BUSY','이 기기의 앞선 고객 화면을 먼저 종료해 주세요.');
          beforeTabletHandoff?.({storeId,deviceId:input.targetDeviceId});
          const documentId=randomUUID(),createdAt=stamp(),document=documentFor(documentId,input.storeName,createdAt);
          db.prepare('INSERT INTO customer_self_intake_documents VALUES(?,?,?,?,?,?,?,?)').run(documentId,realmId,storeId,input.targetDeviceId,canonicalizeJson(document),createdAt,context.actorId,context.deviceId);
          db.prepare('INSERT INTO customer_signature_handoffs VALUES(?,?,?,?,NULL,NULL,NULL)').run(documentId,realmId,storeId,input.targetDeviceId);
          return {id:documentId,state:'prepared',document};
        });
      }
      if(action==='status'){
        const value=requireRow(input.id,context,true);
        return {handoff:value.ended_at?null:{id:value.id,state:value.response_json?'answered':'prepared',document:value.response_json?null:decode(value.document_json),...(value.receipt_json?{receipt:decode(value.receipt_json)}:{})}};
      }
      if(action==='submit-pc-intake'||action==='import-relay-intake'||action==='import-business-web-intake'){
        const business=action==='import-business-web-intake';
        if(Object.keys(input).sort().join()!==`${Object.hasOwn(input,'customerId')?'customerId,':''}form,id,requestId,storeName`||!id(input.id)||!id(input.requestId)||typeof input.storeName!=='string'||input.storeName.length>200||!business&&![2,3].includes(input.form?.version)||Object.hasOwn(input,'customerId')&&(action!=='submit-pc-intake'||!id(input.customerId)))fail('INVALID','PC 설문 작성 내용을 확인해 주세요.');
        let form,webSource;try{if(business){({form,webSource}=businessSurveyPcIntake(input.form));}else form=validateCustomerSelfIntakeSubmission(input.form,{purpose:action==='import-relay-intake'?'relay':'store'});}catch(error){fail('INVALID',error.message);}
        return once(action,input,context,()=>{
          if(input.customerId){const customer=readCustomer({customerId:input.customerId,storeId});if(customer?.id!==input.customerId||customer.storeId!==storeId||customer.deletedAt)fail('CUSTOMER_CHANGED','선택한 고객을 PC에서 다시 확인해 주세요.');}
          if(row(input.id))fail('ALREADY_SUBMITTED','이미 보관한 설문입니다. 같은 요청으로 확인해 주세요.');
          const external=action!=='submit-pc-intake',at=stamp(),document=documentFor(input.id,input.storeName,at,external?'public-web':'pc-direct');
          if(webSource)document.webSource=webSource;
          db.prepare('INSERT INTO customer_self_intake_documents VALUES(?,?,?,?,?,?,?,?)').run(input.id,realmId,storeId,context.deviceId,canonicalizeJson(document),at,external?'web-inbox':context.actorId,context.deviceId);
          const saved=storeAnswer(input,form);
          if(input.customerId){db.prepare('INSERT INTO customer_self_intake_links VALUES(?,?,?,?,?)').run(input.id,input.customerId,at,context.actorId,context.deviceId);saved.customerId=input.customerId;}
          return saved;
        });
      }
      if(action==='submit-intake'){
        if(Object.keys(input).sort().join()!=='form,id,requestId'||!id(input.id)||!id(input.requestId))fail('INVALID','고객 작성 내용을 확인해 주세요.');
        requireRow(input.id,context,true);
        let form;
        try{form=validateCustomerSelfIntakeSubmission(input.form);}catch(error){fail('INVALID',error.message);}
        return once(action,input,context,()=>{
          const current=requireRow(input.id,context,true);
          if(current.ended_at)fail('ENDED','직원이 작성 화면을 종료했습니다. 제출 상태를 확인해 주세요.');
          if(current.response_json)fail('ALREADY_SUBMITTED','이미 제출한 고객 작성 내역을 확인해 주세요.');
          return storeAnswer(input,form);
        });
      }
      if(action==='list-intakes'){
        if(Object.keys(input).some(key=>key!=='customerId')||input.customerId!==undefined&&!id(input.customerId))fail('INVALID','고객 작성 목록을 확인해 주세요.');
        const values=db.prepare(`SELECT d.id,d.created_at,d.actor_id,d.document_json,s.submitted_at,s.response_json,l.customer_id FROM customer_self_intake_documents d
          JOIN customer_self_intake_submissions s ON s.document_id=d.id LEFT JOIN customer_self_intake_links l ON l.document_id=d.id WHERE d.realm_id=? AND d.store_id=? ORDER BY s.submitted_at DESC`).all(realmId,storeId);
        return {items:values.filter(value=>(!input.customerId||value.customer_id===input.customerId)&&(context.role==='director'||value.actor_id===context.actorId)).map(value=>{
          const form=decode(value.response_json),document=decode(value.document_json),writtenAt=document?.webSource?.receivedAt;
          return {id:value.id,createdAt:value.created_at,submittedAt:value.submitted_at,category:form.category,name:form.profile.name||'인적사항 나중에 입력',birth:form.profile.birth,phone:form.profile.phone,language:form.presentation?.language??'ko',entryMode:form.authorship?.mode??'customer',customerId:value.customer_id??null,
            ...(typeof writtenAt==='string'&&Number.isFinite(Date.parse(writtenAt))?{writtenAt}:{}),
            ...(document?.registrationPolicy==='new-customer-name-phone-v1'?{registrationEligible:true}:{})};
        })};
      }
      if(action==='read-intake'){
        if(Object.keys(input).join()!=='id')fail('INVALID','작성 원문을 확인해 주세요.');
        const value=requireRow(input.id,context);if(context.role!=='director'&&value.actor_id!==context.actorId)fail('FORBIDDEN','이 상담을 준비한 직원으로 확인해 주세요.');
        return {id:value.id,document:decode(value.document_json),form:decode(value.response_json),receipt:decode(value.receipt_json),customerId:value.customer_id??null};
      }
      if(action==='link-intake'){
        if(Object.keys(input).sort().join()!=='customerId,id,requestId'||!id(input.id)||!id(input.customerId)||!id(input.requestId))fail('INVALID','연결할 고객을 선택해 주세요.');
        const value=requireRow(input.id,context);if(!value.response_json||context.role!=='director'&&value.actor_id!==context.actorId)fail('FORBIDDEN','제출된 상담 원문을 확인해 주세요.');
        return once(action,input,context,()=>{
          const current=requireRow(input.id,context);if(current.customer_id&&current.customer_id!==input.customerId)fail('ALREADY_LINKED','이 원문은 이미 다른 고객과 연결돼 있습니다.');
          if(!current.customer_id)db.prepare('INSERT INTO customer_self_intake_links VALUES(?,?,?,?,?)').run(input.id,input.customerId,stamp(),context.actorId,context.deviceId);
          return {id:input.id,customerId:input.customerId,linked:true};
        });
      }
      if(action==='purge-intakes'){
        if(context.role!=='director'||Object.keys(input).sort().join()!=='confirmedTargetHash,customerId,requestId'||!id(input.customerId)||!id(input.requestId)||!/^[a-f0-9]{64}$/i.test(input.confirmedTargetHash))fail('FORBIDDEN','확인한 고객 전체 삭제 요청으로 정리해 주세요.');
        return once(action,input,context,()=>{
          const linked=db.prepare(`SELECT d.id FROM customer_self_intake_documents d JOIN customer_self_intake_links l ON l.document_id=d.id WHERE d.realm_id=? AND d.store_id=? AND l.customer_id=?`).all(realmId,storeId,input.customerId);
          let removedCount=0;
          for(const value of linked){removedCount+=Number(db.prepare('DELETE FROM customer_self_intake_submissions WHERE document_id=?').run(value.id).changes);
            db.prepare('UPDATE customer_signature_handoffs SET ended_at=COALESCE(ended_at,?),ended_by=COALESCE(ended_by,?),ended_on_device=COALESCE(ended_on_device,?) WHERE document_id=?').run(stamp(),context.actorId,context.deviceId,value.id);}
          // Questionnaire wording and ID-only linkage remain; customer answers,
          // contact details, body marks and consent original are erased.
          return {customerId:input.customerId,removedCount,requestId:input.requestId,confirmedTargetHash:input.confirmedTargetHash};
        });
      }
      if(action==='end'||action==='phone-end'){
        if(Object.keys(input).sort().join()!=='id,requestId'||!id(input.id)||!id(input.requestId))fail('INVALID','고객 화면 종료 요청을 확인해 주세요.');
        return once(action,input,context,()=>{requireRow(input.id,context,action==='phone-end');db.prepare('UPDATE customer_signature_handoffs SET ended_at=?,ended_by=?,ended_on_device=? WHERE document_id=? AND ended_at IS NULL').run(stamp(),context.actorId??`device-confirmed:${context.deviceId}`,context.deviceId,input.id);return {id:input.id,state:'ended',requestId:input.requestId,...(action==='phone-end'?{handoff:null}:{})};});
      }
      fail('INVALID','지원하는 고객 작성 작업을 선택해 주세요.');
    },
    close(){closed=true;db.close();},
  };
}
