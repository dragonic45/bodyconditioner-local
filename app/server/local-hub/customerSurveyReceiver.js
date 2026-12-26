import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync,randomBytes,randomUUID } from 'node:crypto';
import { decryptCustomerSurvey,surveyDigest } from '../../src/domain/customerSurveyEncryption.js';
import { validateWebServiceFeedback, webFeedbackId } from '../../src/domain/webServiceFeedback.js';

export const CUSTOMER_SURVEY_ORIGIN='https://bodyconditioner.kr';
export function createCustomerSurveyReceiver({databasePath,realmId,storeId,intake,fetchImpl=fetch,now=()=>new Date()}={}){
  const db=new DatabaseSync(databasePath,{timeout:5000});let closed=false,flight=null;
  db.exec(`CREATE TABLE IF NOT EXISTS customer_survey_receiver_keys(realm_id TEXT NOT NULL,store_id TEXT NOT NULL,config_json TEXT NOT NULL,PRIMARY KEY(realm_id,store_id));`);
  const load=()=>{const row=db.prepare('SELECT config_json FROM customer_survey_receiver_keys WHERE realm_id=? AND store_id=?').get(realmId,storeId);return row?JSON.parse(row.config_json):null;};
  const check=context=>{
    if(closed||context.storeId!==storeId||!['pc','windows'].includes(context.platform)||!['director','therapist'].includes(context.role))throw new Error('현재 매장 PC의 직원 확인이 필요합니다.');
    context.assertCurrent?.();
  };
  const publicStatus=config=>config?{state:'configured',url:`${CUSTOMER_SURVEY_ORIGIN}/customer-survey/${config.receiverId}/`,temporaryDays:7,
    setup:{version:1,receiverId:config.receiverId,keyId:config.keyId,publicKey:config.publicKey,readTokenHash:config.readTokenHash,label:config.label}}
    :{state:'not_configured'};
  const remote=async(config,path,init={},family='customer-surveys')=>{
    const url = family === 'service-feedback'
      ? `${CUSTOMER_SURVEY_ORIGIN}/api/service-feedback/pc/${encodeURIComponent(config.receiverId)}${path}`
      : `${CUSTOMER_SURVEY_ORIGIN}/api/customer-surveys/${config.receiverId}/${path}`;
    const response=await fetchImpl(url,{...init,redirect:'error',signal:AbortSignal.timeout(12000),headers:{'Authorization':`Bearer ${config.readToken}`,'x-bc-web-pc-transfer':'business-web-pc-v1',...init.headers}});
    if(!response.ok)throw new Error(response.status===404?'사이트 운영자에게 매장 연결 등록을 마쳐 주세요.':'사이트의 설문 접수 상태를 확인하지 못했습니다.');
    const length=Number(response.headers.get('content-length'));if(length>2000000)throw new Error('설문 수신 크기를 확인해 주세요.');
    const text=await response.text();if(text.length>2000000)throw new Error('설문 수신 크기를 확인해 주세요.');return JSON.parse(text);
  };
  return {
    async handle(action,input,context){
      check(context);
      if (action === 'survey-feedback-list' || action === 'survey-feedback-read') {
        const reading = action === 'survey-feedback-read';
        if (!input || Object.keys(input).some(key => key !== (reading ? 'id' : 'cursor'))
          || (reading ? !webFeedbackId(input.id) : input.cursor != null && !webFeedbackId(input.cursor))) {
          throw new Error('웹 후기 조회 요청을 다시 확인해 주세요.');
        }
        const config = load();
        if (!config) return reading ? { record: null } : { state: 'not_configured', items: [], nextCursor: null };
        const path = reading ? `/${input.id}` : input.cursor ? `?cursor=${input.cursor}` : '';
        const data = await remote(config, path, {}, 'service-feedback');
        check(context);
        const validTime = row => Number.isFinite(Date.parse(row?.receivedAt)) && Date.parse(row?.expiresAt) > +new Date(now());
        if (reading) {
          const envelope = await decryptCustomerSurvey(data.ciphertext, config.privateKey, config);
          const record = validateWebServiceFeedback(envelope.form);
          check(context);
          if (envelope.id !== input.id || envelope.requestId !== input.id || record.id !== input.id || !validTime(record)) {
            throw new Error('웹 후기의 접수 정보와 열람 기간을 확인해 주세요.');
          }
          return { record };
        }
        if (!Array.isArray(data.items) || data.items.length > 20
          || data.items.some(row => !webFeedbackId(row?.id) || !validTime(row))
          || (data.nextCursor != null && data.nextCursor !== data.items.at(-1)?.id)) {
          throw new Error('사이트에서 받은 후기 목록을 확인해 주세요.');
        }
        return { state: 'connected', items: data.items.map(({ id, receivedAt, expiresAt }) => ({ id, receivedAt, expiresAt })),
          nextCursor: data.nextCursor ?? null };
      }
      if(!input||Object.keys(input).some(key=>action==='survey-relay-setup'?key!=='storeName':true))throw new Error('설문 연결 요청을 확인해 주세요.');
      if(action==='survey-relay-status')return publicStatus(load());
      if(action==='survey-relay-setup'){
        if(context.role!=='director'||typeof input.storeName!=='string'||!input.storeName.trim()||input.storeName.length>100)throw Object.assign(new Error('고객에게 표시할 매장 이름을 입력한 뒤 연결을 준비해 주세요.'),{code:'CUSTOMER_INTAKE_INVALID',statusCode:400});
        let config=load();if(!config){
          const pair=generateKeyPairSync('rsa',{modulusLength:3072}),readToken=randomBytes(32).toString('base64url');
          config={receiverId:randomUUID(),keyId:randomUUID(),publicKey:pair.publicKey.export({format:'jwk'}),privateKey:pair.privateKey.export({format:'jwk'}),readToken,readTokenHash:await surveyDigest(readToken),label:input.storeName,createdAt:new Date(now()).toISOString()};
          check(context);db.prepare('INSERT OR IGNORE INTO customer_survey_receiver_keys VALUES(?,?,?)').run(realmId,storeId,JSON.stringify(config));config=load();
        }
        return publicStatus(config);
      }
      if(action!=='survey-relay-poll')throw new Error('지원하지 않는 설문 연결 요청입니다.');
      const config=load();if(!config)return {state:'not_configured',received:0};
      // Bind each run to its authenticated caller. A later session starts its own run.
      if(flight)return {state:'receiving',received:0};
      flight=(async()=>{
        const pending=await remote(config,'pending');check(context);let received=0,reviewRequired=0;
        if(!Array.isArray(pending.items)||pending.items.length>10)throw new Error('사이트의 설문 목록 형식을 확인해 주세요.');
        for(const row of pending.items){
          check(context);if(typeof row.ciphertext!=='string'||row.ciphertext.length>180000||await surveyDigest(row.ciphertext)!==row.cipher_hash)throw new Error('설문 암호문의 지문을 확인하지 못했습니다.');
          let value,saved;
          try{
            value=await decryptCustomerSurvey(row.ciphertext,config.privateKey,config);if(value.id!==row.id)throw new Error('설문 접수 건이 일치하지 않습니다.');
            if(row.sourceType==='business-web-v1'){
              const source=value.form;
              if(source?.schema!=='business-pc-transfer-v1'||source.binding?.receiverId!==config.receiverId||source.binding?.keyId!==config.keyId
                ||source.businessId!==row.businessId||source.formId!==row.sourceFormId||source.recordId!==row.sourceRecordId||source.sourceCipherHash!==row.sourceCipherHash||source.receivedAt!==row.receivedAt||source.webExpiresAt!==row.webExpiresAt)throw new Error('웹 설문의 출처와 지정 PC가 다릅니다.');
            }else if(row.sourceType!==undefined||value.form?.schema==='business-pc-transfer-v1')throw new Error('지원하지 않는 설문 전달 경로입니다.');
          }
          catch{check(context);await remote(config,'problem',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:row.id,cipherHash:row.cipher_hash})});reviewRequired++;continue;}
          check(context);
          try{saved=intake.handle(row.sourceType==='business-web-v1'?'import-business-web-intake':'import-relay-intake',{id:value.id,requestId:`relay:${value.requestId}`,storeName:config.label,form:value.form},context);}
          catch(error){if(error.code!=='CUSTOMER_INTAKE_INVALID')throw error;check(context);await remote(config,'problem',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:row.id,cipherHash:row.cipher_hash})});reviewRequired++;continue;}
          check(context);if(saved.receipt?.retainedOn!=='store_pc')throw new Error('PC의 최종 보관을 확인하지 못했습니다.');
          await remote(config,'ack',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:value.id,cipherHash:row.cipher_hash})});
          check(context);received++;
        }
        if(pending.businessState==='unavailable')throw new Error('기존 설문 수신 뒤 웹 보관 설문의 전달 상태를 확인하지 못했습니다. 같은 요청으로 다시 확인해 주세요.');
        return {state:'connected',received,reviewRequired};
      })();
      try{return await flight;}finally{flight=null;}
    },
    close(){closed=true;db.close();},
  };
}
