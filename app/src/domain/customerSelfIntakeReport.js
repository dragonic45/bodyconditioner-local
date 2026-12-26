const text=value=>typeof value==='string'?value:'';
export async function readCurrentSelfIntakeReport(api,record,{storeId,storeName}={}) {
  const current=await api.readIntake(record.id);
  if(current.id!==record.id||current.customerId!==record.customerId||current.receipt?.retainedOn!=='store_pc'||storeId&&current.receipt?.storeId!==storeId)throw Error('현재 고객과 설문 연결을 다시 확인해 주세요.');
  return customerSelfIntakeReport(current,{storeName});
}
// This is a display/export view of an already authorized record, never a new
// storage format. Only answer/profile/consent fields belong in the document.
export function customerSelfIntakeReport(record,{storeName=''}={}) {
  const form=record?.form;
  if(!form||!['skin','body'].includes(form.category)||!Array.isArray(form.questionSnapshot))throw Error('설문 원문을 다시 확인해 주세요.');
  const presentation=form.presentation,language=presentation?.language??'ko',profile=form.profile??{};
  const answers=form.questionSnapshot.map(question=>{
    const selected=[form.answers?.[question.id]].flat().filter(value=>value!==null&&value!==undefined&&value!==''),options=(question.options??[]).map(option=>({label:text(option.label),selected:selected.includes(option.value)}));
    return {label:text(question.label),multiple:question.multiple,answer:selected.map(value=>question.options?.find(option=>option.value===value)?.label??String(value)).join(', ')||'선택 없음',options,unlistedAnswer:selected.filter(value=>!question.options?.some(option=>option.value===value)).map(String).join(', ')};
  });
  const ratings=Object.entries(form.ratings??{}).filter(([,value])=>Number.isInteger(value)&&value>=0&&value<=10).map(([id,value])=>{
    const split=id.indexOf(':'),question=form.questionSnapshot.find(row=>row.id===(split<0?id:id.slice(0,split))),label=split<0?question?.label:question?.options?.find(option=>option.value===id.slice(split+1))?.label;
    return {label:text(label)||'작성 당시 느끼는 정도',value,answer:`${value} / 10`};
  });
  const consent=presentation?.consent;
  return {title:form.category==='skin'?'피부관리 상담 설문지':'체형관리 상담 설문지',category:form.category,storeName:text(storeName),language,sourceLabel:record.document?.webSource?'사이트 접수 설문':'프로그램 접수 설문',
    profile:[['이름',profile.name],['생년월일',profile.birth??profile.birthDate],['연락처',profile.phone],['직업',profile.job]].map(([label,value])=>({label,answer:text(value)||'미입력'})),
    submittedAt:text(record.receipt?.savedAt??record.submittedAt),authorship:form.authorship?.mode==='staff_assisted'?'고객 요청으로 직원이 입력':'고객 직접 입력',
    questions:answers,ratings,productNotes:text(form.productNotes),notes:text(form.notes),
    bodyMarks:(form.bodyMarks??[]).filter(mark=>['front','back'].includes(mark.view)&&Number.isFinite(mark.x)&&Number.isFinite(mark.y)&&mark.x>=0&&mark.x<=1&&mark.y>=0&&mark.y<=1).map(({view,x,y})=>({view,x,y})),
    consent:consent?{title:text(consent.title),notice:text(consent.notice),care:text(consent.care),health:text(consent.health),healthHelp:text(consent.healthHelp),retention:text(consent.retention),refusal:text(consent.refusal),careAgreed:form.consent?.care===true,healthAgreed:form.consent?.health===true,signerRole:form.consent?.signerRole==='guardian'?'법정대리인':'본인',guardianName:text(form.consent?.guardianName)}:null};
}

// The website has already authorized/decrypted this one record. Adapt only the
// reading view; never validate old wording against today's catalog or change storage.
export function businessSelfIntakeReport(detail) {
  const value=detail?.submission;
  if(value?.schema!=='business-web-survey-v1'||!Array.isArray(value.presentation?.questions)||value.form?.category!==value.presentation.category)throw Error('보관된 사이트 설문 원문을 다시 확인해 주세요.');
  const report=customerSelfIntakeReport({form:{...value.form,presentation:value.presentation,questionSnapshot:value.presentation.questions,authorship:value.authorship,ratings:value.ratings},submittedAt:detail.receivedAt},{storeName:detail.business?.name});
  return {...report,sourceLabel:'사이트 접수 설문'};
}

const csvCell=value=>{const raw=String(value??''),safe=/^[\s]*[=+\-@\t\r]/.test(raw)?"'"+raw:raw;return '"'+safe.replaceAll('"','""')+'"';};
export function customerSelfIntakeReportCsv(report) {
  const rows=[['구분','항목','내용'],['설문','서식',report.title],['설문','매장',report.storeName],['설문','보관 시각',report.submittedAt],['설문','언어',report.language],['설문','입력 방법',report.authorship],
    ...report.profile.map(r=>['고객',r.label,r.answer]),...report.questions.map(r=>['질문',r.label,r.answer]),...report.ratings.map(r=>['NRS',r.label,r.answer]),
    ['메모','사용 물품·습관',report.productNotes],['메모','추가 메모',report.notes],...report.bodyMarks.map((r,i)=>['몸 그림',`${i+1} · ${r.view==='front'?'앞면':'뒷면'}`,`가로 ${Math.round(r.x*10000)/100}% · 세로 ${Math.round(r.y*10000)/100}%`])];
  if(report.consent){const c=report.consent;rows.push(['동의','작성 당시 안내',c.notice],['동의',c.care,c.careAgreed?'동의':'미동의'],['동의',c.health,c.healthAgreed?'동의':'미동의'],...(c.healthHelp?[['동의','민감정보 입력 안내',c.healthHelp]]:[]),['동의','보관기간',c.retention],['동의','거부 안내',c.refusal],['동의','작성자',c.signerRole],['동의','법정대리인 이름',c.guardianName]);}
  return '\uFEFF'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
