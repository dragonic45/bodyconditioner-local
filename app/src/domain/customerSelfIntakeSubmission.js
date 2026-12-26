import { validateCustomerSelfIntake } from './customerSelfIntake.js';
import { validateSelfIntakePresentation,selfIntakeRatingTargets } from './customerSelfIntakePresentation.js';

const fail=message=>{throw Object.assign(new Error(message),{code:'CUSTOMER_INTAKE_INVALID',reason:'presentation'});};
export function validateCustomerSelfIntakeRatings(ratings,form,{draftOnly=false}={}) {
  const allowed=new Set(selfIntakeRatingTargets(form).map(row=>row.id));
  if(!ratings||Array.isArray(ratings)||typeof ratings!=='object'||Object.entries(ratings).some(([key,value])=>!allowed.has(key)||!Number.isInteger(value)||value<0||value>10))throw Object.assign(new Error('선택한 항목의 0~10 강도를 확인해 주세요.'),{code:'CUSTOMER_INTAKE_INVALID',reason:'ratings'});
  if(!draftOnly&&Object.keys(ratings).length&&!form.consent.health)throw Object.assign(new Error('정도를 기록하려면 민감정보 별도 동의를 확인해 주세요.'),{code:'CUSTOMER_INTAKE_INVALID',reason:'health'});
  return {...ratings};
}
export function customerSelfIntakeSubmission(form,presentation,authorship={mode:'customer',consentConfirmed:false},ratings) {
  validateCustomerSelfIntake(form);
  const rated=presentation.questionVersion===2;
  const value={...structuredClone(form),version:rated?3:2,presentation:structuredClone(presentation),authorship:rated?{mode:authorship.mode}:{...authorship},...(rated?{ratings:ratings??{}}:{})};
  validateCustomerSelfIntakeSubmission(value,{purpose:presentation.purpose});
  return value;
}
export function validateCustomerSelfIntakeSubmission(input,{purpose='store',...options}={}) {
  if(input?.version===1)return validateCustomerSelfIntake(input,{...options,requireIdentity:purpose==='relay',draftOnly:false});
  const rated=input?.version===3;
  if(![2,3].includes(input?.version)||Object.keys(input).sort().join()!==`answers,authorship,bodyMarks,category,consent,notes,presentation,productNotes,profile,${rated?'ratings,':''}version`)fail('설문 자료의 형식을 다시 확인해 주세요.');
  const {presentation,authorship,ratings,...base}=input;
  const form=validateCustomerSelfIntake({...base,version:1},{...options,requireIdentity:purpose==='relay',draftOnly:false});
  if(!['store','relay'].includes(purpose))fail('설문 보관 경로를 확인해 주세요.');
  if(purpose==='relay'&&form.consent.signerRole==='guardian')fail('법정대리인 확인이 필요한 설문은 매장 직원에게 작성·동의 확인을 요청해 주세요.');
  const wording=validateSelfIntakePresentation(presentation,{category:form.category,purpose});
  if(wording.questionVersion!==(rated?2:1)||!(purpose==='store'?['store-local-v2']:['relay-seven-days-v2','relay-seven-days-v3','relay-seven-days-v4']).includes(wording.consentVersion)||!authorship||Object.keys(authorship).sort().join()!==(rated?'mode':'consentConfirmed,mode')
    ||!['customer','staff_assisted'].includes(authorship.mode)||!rated&&(typeof authorship.consentConfirmed!=='boolean'
    ||authorship.mode==='staff_assisted'&&authorship.consentConfirmed!==true))fail('직원이 대신 입력하는 경우 고객의 동의 선택을 확인해 주세요.');
  return {...form,version:rated?3:2,questionSnapshot:wording.questions,presentation:wording,authorship:{...authorship},...(rated?{ratings:validateCustomerSelfIntakeRatings(ratings,form)}:{})};
}
