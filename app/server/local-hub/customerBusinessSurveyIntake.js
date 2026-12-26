import {validateBusinessSurveySubmission} from '../../src/domain/businessSurveySubmission.js';
import {validateCustomerSelfIntake} from '../../src/domain/customerSelfIntake.js';
const fail=()=>{throw Object.assign(new Error('웹 설문의 출처·지정 PC·동의 원문을 확인해 주세요.'),{code:'CUSTOMER_INTAKE_INVALID'});};
const id=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(value);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function businessSurveyPcIntake(value){
  if(!value||Object.keys(value).sort().join()!=='binding,businessId,formId,receivedAt,recordId,schema,sourceCipherHash,submission,webExpiresAt'||value.schema!=='business-pc-transfer-v1'
    ||![value.businessId,value.formId,value.recordId,value.sourceCipherHash].every(id)||!value.binding||Object.keys(value.binding).sort().join()!=='bindingId,keyId,receiverId'||!Object.values(value.binding).every(id)
    ||!Number.isFinite(Date.parse(value.receivedAt))||!Number.isFinite(Date.parse(value.webExpiresAt))||Date.parse(value.webExpiresAt)<=Date.parse(value.receivedAt))fail();
  const original=value.submission,policy=original?.presentation?.policy;
  if(policy?.version!==2||!same(policy.pcTransfer,value.binding)||original.presentation.consentVersion!=='business-web-pc-v2')fail();
  if(Date.parse(value.webExpiresAt)-Date.parse(value.receivedAt)!==policy.retentionDays*86400000)fail();
  try{validateBusinessSurveySubmission(original,policy);}catch{fail();}
  const form=validateCustomerSelfIntake(original.form,{requireIdentity:true});
  return {form:{...form,version:3,presentation:structuredClone(original.presentation),authorship:{...original.authorship},ratings:{...original.ratings},questionSnapshot:structuredClone(original.presentation.questions)},
    webSource:{businessId:value.businessId,formId:value.formId,recordId:value.recordId,cipherHash:value.sourceCipherHash,receivedAt:value.receivedAt,webExpiresAt:value.webExpiresAt,bindingId:value.binding.bindingId}};
}
