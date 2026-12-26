import {validateCustomerSelfIntake} from './customerSelfIntake.js';
import {localizedSelfIntakeQuestions,selfIntakeCopy,selfIntakeRatingScale,selfIntakeConsent} from './customerSelfIntakePresentation.js';
import {validateCustomerSelfIntakeRatings} from './customerSelfIntakeSubmission.js';

const fail=message=>{throw Object.assign(new Error(message),{status:400});};
export function validateBusinessSurveyPolicy(policy){
  const pc=policy?.version===2,id=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(value);
  if(!policy||Object.keys(policy).sort().join()!==(pc?'id,pcTransfer,retentionDays,version':'id,retentionDays,version')||![1,2].includes(policy.version)||!id(policy.id)||!Number.isInteger(policy.retentionDays)||policy.retentionDays<1||policy.retentionDays>365
    ||pc&&(!policy.pcTransfer||Object.keys(policy.pcTransfer).sort().join()!=='bindingId,keyId,receiverId'||!Object.values(policy.pcTransfer).every(id)))fail('설문 보관 정책을 다시 확인해 주세요.');
  return {...policy};
}
export function businessSurveyPresentation(category,language,policy){
  if(!['skin','body'].includes(category)||!['ko','en','ja'].includes(language))fail('설문 종류와 언어를 확인해 주세요.');
  validateBusinessSurveyPolicy(policy);const words=selfIntakeCopy(language,'relay'),days=policy.retentionDays;
  const content={
    ko:{notice:`이 가게는 방문 상담과 고객 확인을 위해 이름·생년월일·전화번호, 선택한 관리 습관과 별도로 동의한 불편 부위·메모를 수집·이용합니다. 답변은 바디컨디셔너 사이트에 암호화해 ${days}일 보관하며, 이 가게에서 승인한 설문 담당자가 로그인해 조회합니다. 웹 조회를 위해 서버가 권한 확인 후 내용을 해독합니다. 매장 PC 전용 보관 방식과 다릅니다.`,care:'개인정보 수집·이용과 지정 가게의 웹 설문 보관·조회에 동의합니다.',health:'불편 부위·피부 고민·메모·NRS의 민감정보 웹 보관·조회에 별도로 동의합니다.',healthHelp:'위 민감정보를 적지 않고 관리 습관만 남기면 별도 민감정보 동의 없이 제출할 수 있습니다.',retention:`제출 시점부터 ${days}일 동안 조회할 수 있으며, 만료된 원문은 접수·조회 시와 정기 정리에서 삭제합니다. 삭제·동의 철회는 해당 가게에 요청해 주세요. 웹 보관을 끝내도 별도로 매장 PC에 보관한 자료가 자동으로 지워지는 것은 아닙니다.`,refusal:'동의를 거부할 수 있습니다. 필수 개인정보 동의가 없으면 온라인 접수는 어려우며, 매장에 직접 상담을 요청할 수 있습니다.'},
    en:{notice:`This store collects your required name, birth date and phone, chosen care habits and separately consented concerns and notes for consultation and identification. Answers are encrypted on the Body Conditioner site for ${days} days. Only approved survey staff of this store can sign in to read them. The server decrypts answers after checking access; this differs from PC-only storage.`,care:'I agree to collection and use of my details and web storage and access by the chosen store.',health:'I separately agree to web storage and access of sensitive concerns, notes and NRS ratings.',healthHelp:'You may submit care habits without this separate consent by leaving sensitive concerns and notes blank.',retention:`Answers are available for ${days} days from submission. Expired originals are deleted during requests and scheduled maintenance. Contact the store for deletion or withdrawal. Removing web storage does not automatically remove a separately kept PC copy.`,refusal:'You may refuse consent and contact the store directly. Required personal-data consent is needed for online submission.'},
    ja:{notice:`この店舗は相談とお客様の確認のため、必須の氏名・生年月日・電話番号、選択したケア習慣、別途同意された気になる部位とメモを収集・利用します。回答をサイトに暗号化して${days}日間保管し、この店舗で承認されたアンケート担当者がログインして閲覧します。サーバーは権限確認後に復号します。PCのみでの保管とは異なります。`,care:'個人情報の収集・利用と、指定店舗によるウェブでの保管・閲覧に同意します。',health:'気になる部位・肌の悩み・メモ・NRSの機微情報をウェブで保管・閲覧することに別途同意します。',healthHelp:'機微情報を記入せずケア習慣だけを残す場合、別途の機微情報同意なしで送信できます。',retention:`送信から${days}日間閲覧でき、期限切れの原文はリクエスト時と定期整理で削除します。削除・同意撤回は店舗へご連絡ください。別途PCに保管したコピーは自動的に削除されません。`,refusal:'同意を拒否して店舗へ直接相談できます。オンライン送信には必須の個人情報同意が必要です。'},
  }[language];
  if(policy.version===2){
    const pc=selfIntakeConsent(language,'store');
    const additions={
      ko:{notice:' 이 설문은 승인된 이 가게의 지정 PC에도 암호화해 자동 전달합니다. PC가 실제 저장한 뒤에만 PC 보관 완료로 표시합니다.',care:'개인정보 수집·이용, 지정 가게의 웹 보관·조회와 매장 PC 전달·보관에 동의합니다.',health:'불편 부위·피부 고민·메모·NRS의 웹 보관·조회 및 지정 매장 PC 전달·보관에 별도로 동의합니다.',retention:' PC 수신용 암호문은 최대7일 임시 보관하며 PC 저장 확인 후 정리합니다. 웹 원문이 유효한 동안에는 지정 PC가 다시 수신할 수 있습니다. 매장 PC 보관 안내: '},
      en:{notice:' This form is also encrypted for automatic delivery to this store’s approved PC. PC storage is confirmed only after the PC actually saves it.',care:'I agree to collection and use, web storage and access, and delivery and storage on the chosen store PC.',health:'I separately agree to web storage and access and delivery and storage of sensitive concerns, notes and NRS ratings on the chosen store PC.',retention:' PC-delivery ciphertext is held for up to7 days and cleared after confirmed PC storage. The designated PC may retry while the web original is valid. Store PC retention: '},
      ja:{notice:' この回答は承認された指定店舗のPCにも暗号化して自動送信します。PCが実際に保存した後にのみ保存完了と表示します。',care:'個人情報の収集・利用、指定店舗によるウェブ保管・閲覧およびPCへの送信・保管に同意します。',health:'機微な部位・肌の悩み・メモ・NRSをウェブで保管・閲覧し、指定店舗のPCへ送信・保管することに別途同意します。',retention:' PC受信用の暗号文は最長7日間一時保管し、保存確認後に削除します。ウェブ原文の有効期間中は指定PCが再受信できます。店舗PCの保管案内: '},
    }[language];
    content.notice+=additions.notice;content.care=additions.care;content.health=additions.health;content.retention+=additions.retention+pc.retention;
  }
  return {schemaVersion:1,questionVersion:2,consentVersion:policy.version===2?'business-web-pc-v2':'business-web-v1',language,category,purpose:'business-web',policy:structuredClone(policy),questions:localizedSelfIntakeQuestions(category,language),ratingScale:selfIntakeRatingScale(language),consent:{...content,title:words.consentTitle,retentionTitle:words.retentionTitle,signer:words.signer,self:words.self,guardian:words.guardian,guardianName:words.guardianName}};
}
export function businessSurveySubmission(form,presentation,authorship,ratings){
  const {questionSnapshot,...normalized}=validateCustomerSelfIntake(form,{requireIdentity:true});
  const value={schema:'business-web-survey-v1',version:1,form:normalized,presentation:structuredClone(presentation),authorship:{...authorship},ratings:{...ratings}};
  validateBusinessSurveySubmission(value,presentation.policy);return value;
}
export function validateBusinessSurveySubmission(value,policy){
  if(!value||Object.keys(value).sort().join()!=='authorship,form,presentation,ratings,schema,version'||value.schema!=='business-web-survey-v1'||value.version!==1)fail('웹 설문 형식을 확인해 주세요.');
  const form=validateCustomerSelfIntake(value.form,{requireIdentity:true});
  if(form.consent.signerRole!=='self')fail('법정대리인 확인이 필요한 경우 가게 직원과 작성해 주세요.');
  const expected=businessSurveyPresentation(form.category,value.presentation?.language,policy);
  if(JSON.stringify(value.presentation)!==JSON.stringify(expected))fail('설문·동의 문구 또는 보관 정책이 바뀌었습니다. 새로 확인해 주세요.');
  if(!value.authorship||Object.keys(value.authorship).join()!=='mode'||!['customer','staff_assisted'].includes(value.authorship.mode))fail('작성 방식을 확인해 주세요.');
  validateCustomerSelfIntakeRatings(value.ratings,form);
  return value;
}
