import { normalizePhone } from './clinic.js';
import { validateCustomerSelfIntakeSubmission } from './customerSelfIntakeSubmission.js';

const fail=message=>{throw Object.assign(new Error(message),{code:'CUSTOMER_SURVEY_REGISTRATION_INVALID'});};
export async function selfIntakeRegistrationRequestId(kind,storeId,sourceId){
  if(!['customer','link'].includes(kind)||!storeId||!sourceId)fail('설문 등록 요청을 확인해 주세요.');
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['self-intake-registration-v1',kind,storeId,sourceId])))).slice(0,16);
  bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;const hex=[...bytes].map(value=>value.toString(16).padStart(2,'0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
// A received survey is not an identity credential. Create a fresh customer;
// never use a typed name/phone to read or merge an existing customer's records.
export function assessSelfIntakeRegistration(record,customers,{storeId,today,allowNameOnly=false,confirmedName=''}={}) {
  if(!record?.id||!storeId||record.receipt?.storeId!==storeId||record.receipt?.retainedOn!=='store_pc'
    ||!Number.isFinite(Date.parse(record.receipt.savedAt)))fail('매장 PC의 설문 접수 결과를 확인해 주세요.');
  if(record.customerId)return {state:'already_linked',customerId:record.customerId};
  const {questionSnapshot,...submission}=record.form??{};
  const purpose=submission.presentation?.purpose??'store';
  const form=validateCustomerSelfIntakeSubmission(submission,{purpose,...(today?{today}:{})});
  const submittedName=form.profile.name.trim();
  if(typeof confirmedName!=='string'||confirmedName&&(submittedName||!allowNameOnly||!confirmedName.trim()||confirmedName.length>120||/[\u0000-\u001f\u007f]/.test(confirmedName)))fail('설문에서 직접 확인한 이름을 사용해 주세요.');
  const name=submittedName||confirmedName.trim(),phone=normalizePhone(form.profile.phone);
  const validPhone=/^\d{10,11}$/.test(phone);
  if(!name||!validPhone&&!allowNameOnly)return {state:'identity_required',sourceIntakeId:record.id};
  const candidates=validPhone?customers.filter(row=>row.storeId===storeId&&!row.deletedAt&&normalizePhone(row.phoneNormalized||row.phone)===phone):[];
  if(candidates.length)return {state:'duplicate_review',sourceIntakeId:record.id,candidateIds:candidates.map(row=>row.id).sort()};
  const registrationPhone=validPhone ? (/^[\d -]+$/.test(form.profile.phone) ? form.profile.phone : phone) : '';
  return {state:'ready',sourceIntakeId:record.id,profile:{...form.profile,name,phone:registrationPhone,phoneNormalized:validPhone?phone:''},form};
}

export function receivedSelfIntakeReference(record,{id,storeId,customerId}) {
  const receipt=record?.receipt;
  if(!id||!storeId||!customerId||record?.id!==id||record.customerId!==customerId||receipt?.id!==id
    ||receipt.storeId!==storeId||receipt.retainedOn!=='store_pc'||!Number.isFinite(Date.parse(receipt.savedAt))
    ||!/^[a-f0-9]{64}$/.test(receipt.responseHash??''))fail('이 고객에게 연결된 설문 접수 결과를 다시 확인해 주세요.');
  return {id,responseHash:receipt.responseHash};
}

export function newCustomerAndSurveyChart(record,assessment,{storeId,customerId,chartId,now}={}) {
  if(assessment?.state!=='ready'||assessment.sourceIntakeId!==record.id||!customerId||!chartId
    ||!Number.isFinite(Date.parse(now))||record.receipt?.storeId!==storeId)fail('신규 등록 대상과 접수 원문을 확인해 주세요.');
  return {
    customer:{id:customerId,storeId,name:assessment.profile.name,birth:assessment.profile.birth,phone:assessment.profile.phone,
      phoneNormalized:assessment.profile.phoneNormalized,job:assessment.profile.job,source:'customer-self-intake',revision:1,createdAt:now,updatedAt:now},
    consultationChart:{id:chartId,storeId,customerId,kind:'customer-self-intake',sourceIntakeId:record.id,
      originalSubmittedAt:record.receipt.savedAt,createdAt:now,form:structuredClone(assessment.form),receipt:structuredClone(record.receipt)}
  };
}
