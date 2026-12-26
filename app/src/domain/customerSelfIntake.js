import { shopDateKey } from '../shopDate.js';

const question = (id,label,multiple,options) => ({id,label,multiple,options:options.map(([value,label])=>({value,label}))});
export const CUSTOMER_SELF_INTAKE_VERSION = 1;
export const SKIN_INTAKE_QUESTIONS = Object.freeze([
  question('cleansers','세안할 때 무엇을 사용하시나요?',true,[['water','물만'],['foam','클렌징 폼'],['gel','젤·밀크 클렌저'],['oil','클렌징 오일·밤'],['cleansing-water','클렌징 워터'],['soap','비누'],['other','기타'],['unknown','잘 모르겠어요']]),
  question('cleansing-frequency','평소 세안은 얼마나 하시나요?',false,[['once','하루 한 번'],['twice','하루 두 번'],['more','하루 세 번 이상'],['varies','일정하지 않아요']]),
  question('tightness','세안 후 피부가 당기나요?',false,[['none','거의 없어요'],['sometimes','가끔 당겨요'],['often','자주 당겨요'],['unknown','잘 모르겠어요']]),
  question('products','세안 후 어떤 제품을 사용하시나요?',true,[['toner','토너·스킨'],['serum','에센스·세럼'],['lotion','로션'],['cream','크림'],['oil','페이스 오일'],['sunscreen','자외선 차단제'],['none','사용하지 않아요'],['other','기타']]),
  question('skin-concerns','지금 신경 쓰이는 부분을 골라 주세요.',true,[['dry','건조함·당김'],['oily','유분'],['texture','피부결'],['red','붉어짐'],['breakout','뾰루지'],['pigment','칙칙함·색소'],['other','기타']]),
  question('habits','평소 습관 중 해당하는 것이 있나요?',true,[['makeup','메이크업'],['sunscreen','자외선 차단제 사용'],['exfoliate','각질 관리'],['mask','팩 사용'],['hot-water','뜨거운 물 세안'],['none','특별히 없어요']]),
]);
export const BODY_INTAKE_QUESTIONS = Object.freeze([
  question('concerns','어느 부위가 불편하신가요?',true,[['face','얼굴'],['tmj','턱관절'],['neck','목·어깨'],['back','등·허리'],['pelvis','골반·다리'],['other','기타']]),
  question('goals','이번 관리에서 무엇을 원하시나요?',true,[['comfort','불편 완화'],['balance','체형 균형'],['relax','긴장 완화·휴식'],['movement','움직임 개선'],['other','기타']]),
  question('pressure','선호하는 압의 정도는 어떤가요?',false,[['light','부드럽게'],['medium','보통'],['firm','강하게'],['discuss','상담 후 정할게요']]),
  question('preferredCare','선호하는 관리를 골라 주세요.',true,[['manual','수기 관리'],['stretch','스트레칭'],['warm','온열'],['discuss','상담 후 정할게요']]),
]);
export const selfIntakeQuestions = category => category === 'skin' ? SKIN_INTAKE_QUESTIONS : category === 'body' ? BODY_INTAKE_QUESTIONS : [];
export function blankCustomerSelfIntake() {
  return {version:1,category:null,answers:{},notes:'',productNotes:'',bodyMarks:[],profile:{name:'',birth:'',phone:'',job:''},consent:{care:false,health:false,signerRole:'self',guardianName:''}};
}
const fail = (message,reason='text') => {throw Object.assign(new Error(message),{code:'CUSTOMER_INTAKE_INVALID',reason});};
const string = (value,max) => {if(typeof value!=='string'||value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))fail('입력한 문장을 다시 확인해 주세요.');return value.trim();};
export function validateCustomerSelfIntakeProfile(input,{today=shopDateKey(),required=false}={}) {
  if(!input||Object.keys(input).sort().join()!=='birth,job,name,phone')fail('작성 항목을 다시 확인해 주세요.','fields');
  const profile=Object.fromEntries(Object.entries(input).map(([key,value])=>[key,string(value,key==='job'?200:100)]));
  if(required&&['name','birth','phone'].some(key=>!profile[key]))fail('온라인 사전 설문에는 이름·생년월일·전화번호를 모두 입력해 주세요.','identityRequired');
  if(profile.birth){const date=new Date(`${profile.birth}T00:00:00Z`);if(!/^\d{4}-\d{2}-\d{2}$/.test(profile.birth)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==profile.birth||profile.birth>today)fail('생년월일을 확인해 주세요.',required?'birthRequired':'birth');}
  if(profile.phone&&(!/^[0-9+()\- ]{7,30}$/.test(profile.phone)||required&&!/^[0-9]{7,15}$/.test(profile.phone.replace(/\D/g,''))))fail('전화번호를 확인해 주세요.',required?'phoneRequired':'phone');
  return profile;
}
export function validateCustomerSelfIntake(input, {today = shopDateKey(),requireIdentity=false,draftOnly=false} = {}) {
  if(!input||Object.keys(input).sort().join()!=='answers,bodyMarks,category,consent,notes,productNotes,profile,version'||input.version!==1||!['skin','body'].includes(input.category))fail('피부관리 또는 체형관리를 선택해 주세요.','category');
  if(!input.answers||Array.isArray(input.answers)||!input.profile||Object.keys(input.profile).sort().join()!=='birth,job,name,phone')fail('작성 항목을 다시 확인해 주세요.','fields');
  const questions=selfIntakeQuestions(input.category),allowed=new Map(questions.map(row=>[row.id,row]));
  const answers={};
  for(const [id,value] of Object.entries(input.answers)){
    const q=allowed.get(id);if(!q)fail('현재 관리 종류의 질문만 작성해 주세요.','categoryAnswers');
    const values=q.multiple?value:[value];
    if(!Array.isArray(values)||new Set(values).size!==values.length||values.some(item=>!q.options.some(option=>option.value===item)))fail('선택한 답변을 다시 확인해 주세요.','answers');
    if(q.multiple&&values.length>1&&values.some(value=>['none','unknown','discuss'].includes(value)))fail('없음·잘 모르겠어요·상담 후 선택은 다른 답변과 함께 고르지 않아도 됩니다.','exclusive');
    answers[id]=q.multiple?[...values]:value;
  }
  if(!Array.isArray(input.bodyMarks)||input.bodyMarks.length>100||input.category!=='body'&&input.bodyMarks.length)fail('불편 부위 표시를 확인해 주세요.','marks');
  const bodyMarks=input.bodyMarks.map(mark=>{
    if(!mark||Object.keys(mark).sort().join()!=='view,x,y'||!['front','back'].includes(mark.view)||!Number.isFinite(mark.x)||!Number.isFinite(mark.y)||mark.x<0||mark.x>1||mark.y<0||mark.y>1)fail('몸 그림 표시를 다시 확인해 주세요.','marks');
    return {view:mark.view,x:mark.x,y:mark.y};
  });
  const profile=validateCustomerSelfIntakeProfile(input.profile,{today,required:requireIdentity});
  const consent=input.consent;
  if(!consent||Object.keys(consent).sort().join()!=='care,guardianName,health,signerRole'||typeof consent.care!=='boolean'||!draftOnly&&consent.care!==true||typeof consent.health!=='boolean'||!['self','guardian'].includes(consent.signerRole))fail('상담 내용의 매장 보관 동의를 확인해 주세요.','care');
  if(!draftOnly&&!consent.health&&(bodyMarks.length||string(input.notes,4000)||input.category==='body'&&Object.keys(answers).length||input.category==='skin'&&answers['skin-concerns']?.length))fail('불편 부위·피부 고민·메모의 별도 보관 동의를 확인하거나 해당 답변을 지워 주세요. 관리 습관만 남길 수 있습니다.','health');
  let underFourteen=false;
  if(profile.birth){const age=Number(today.slice(0,4))-Number(profile.birth.slice(0,4))-(today.slice(5)<profile.birth.slice(5)?1:0);underFourteen=age<14;}
  const guardianName=string(consent.guardianName,100);
  if((underFourteen||consent.signerRole==='guardian')&&(consent.signerRole!=='guardian'||!guardianName))fail('만 14세 미만 고객은 법정대리인과 함께 작성해 주세요.','guardian');
  return {version:1,category:input.category,answers,notes:string(input.notes,4000),productNotes:string(input.productNotes,2000),bodyMarks,profile,
    consent:{care:consent.care,health:consent.health,signerRole:consent.signerRole,guardianName},questionSnapshot:questions};
}
