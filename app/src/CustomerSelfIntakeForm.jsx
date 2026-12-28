import { BirthdayPicker } from './BirthdayPicker.jsx';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft,ArrowRight,CheckCircle,ClipboardText,Drop,PersonSimple } from '@phosphor-icons/react';
import { blankCustomerSelfIntake, validateCustomerSelfIntake,validateCustomerSelfIntakeProfile } from './domain/customerSelfIntake.js';
import { createSelfIntakePresentation, selfIntakeConsent, selfIntakeCopy, selfIntakeError,selfIntakeRatingScale,selfIntakeRatingTargets } from './domain/customerSelfIntakePresentation.js';
import { validateCustomerSelfIntakeRatings } from './domain/customerSelfIntakeSubmission.js';
import { customerSelfIntakePages } from './domain/customerSelfIntakePages.js';
import './customerPortal.css';

// Answers and validation are shared; PC/native transport belongs to the caller.
export function CustomerSelfIntakeForm({ storeName, notice, onSubmit, language='ko', onLanguageChange, purpose='store', locked=false, initialEntryMode='customer',
  onDirtyChange, initialProfile, deviceOnly=false, consentOverride, presentationFactory=createSelfIntakePresentation, availableCategories, onChooseDestination, bodyImages={front:'/assets/chart-front.png',back:'/assets/chart-back.png'} }) {
  const [form,setForm]=useState(()=>({...blankCustomerSelfIntake(),profile:{...blankCustomerSelfIntake().profile,...Object.fromEntries(['name','birth','phone','job'].map(key=>[key,typeof initialProfile?.[key]==='string'?initialProfile[key]:'']))}})),[pageId,setPageId]=useState('identity'),[showProfile,setShowProfile]=useState(false);
  const [ratings,setRatings]=useState({});
  const [busy,setBusy]=useState(false),[error,setError]=useState(null),[view,setView]=useState('front'),[dirty,setDirty]=useState(false);
  const [authorship,setAuthorship]=useState({mode:initialEntryMode});
  const branches=useRef({skin:{},body:{}}),flight=useRef(false),heading=useRef(null),errorBox=useRef(null),lastPage=useRef('identity');
  const baseCopy=selfIntakeCopy(language,purpose);
  const words=deviceOnly?{...baseCopy,busy:'이 기기에 저장 중…',submit:'이 기기에 설문 저장'}:baseCopy;
  const consent=consentOverride||selfIntakeConsent(language,purpose),requireIdentity=purpose==='relay';
  const pages=customerSelfIntakePages(form,language),pageIndex=Math.max(0,pages.findIndex(row=>row.id===pageId)),page=pages[pageIndex];
  const destinationText={ko:'희망 지역 선택하기',en:'Choose a preferred area',ja:'希望エリアを選ぶ'}[language];
  const pageLabel=onChooseDestination&&page.kind==='review'?destinationText:page.label;
  const scale=selfIntakeRatingScale(language),progress=form.category?`${pageIndex+1} / ${pages.length}`:'1 / —';
  const disabled=busy||locked;
  useEffect(()=>{onDirtyChange?.(dirty);},[dirty,onDirtyChange]);
  useEffect(()=>{if(lastPage.current!==pageId){lastPage.current=pageId;heading.current?.focus();}},[pageId]);
  useEffect(()=>{if(error)errorBox.current?.focus();},[error]);
  const patch=values=>{if(!disabled){setForm(current=>({...current,...values}));setDirty(true);setError(null);}};
  function chooseCategory(category) {
    if(disabled||availableCategories?.[category]===false)return;
    if(form.category)branches.current[form.category]={answers:form.answers,ratings};
    const branch=branches.current[category];
    patch({category,answers:branch?.answers??{}});setRatings(branch?.ratings??{});
  }
  function answer(question,value) {
    let next=value;
    if(question.multiple){
      const previous=form.answers[question.id]??[];
      next=previous.includes(value)?previous.filter(item=>item!==value):['none','unknown','discuss'].includes(value)?[value]
        :[...previous.filter(item=>!['none','unknown','discuss'].includes(item)),value];
    }
    const answers={...form.answers,[question.id]:next},allowed=new Set(selfIntakeRatingTargets({...form,answers}).map(row=>row.id));
    patch({answers});setRatings(current=>Object.fromEntries(Object.entries(current).filter(([key])=>allowed.has(key))));
  }
  async function submit(event) {
    event.preventDefault();if(flight.current)return;
    if(page.kind!=='review'){if(!disabled&&form.category)advance();return;}
    try {
      const input={...form,bodyMarks:form.category==='body'?form.bodyMarks:[]};
      validateCustomerSelfIntake(input,{requireIdentity,draftOnly:!!onChooseDestination});
      validateCustomerSelfIntakeRatings(ratings,input,{draftOnly:!!onChooseDestination});
      flight.current=true;setBusy(true);setError(null);
      if(onChooseDestination)await onChooseDestination(input,{mode:authorship.mode},ratings);
      else await onSubmit(input,presentationFactory(input.category,language,purpose,undefined,2),{mode:authorship.mode},ratings);
    } catch(failure) {setError(failure);}
    finally {flight.current=false;setBusy(false);}
  }
  function advance() {
    try{if(page.kind==='identity'&&requireIdentity)validateCustomerSelfIntakeProfile(form.profile,{required:true});setError(null);if(pages[pageIndex+1])setPageId(pages[pageIndex+1].id);}
    catch(failure){setError(failure);}
  }
  return <main className="customer-self-intake is-paged-survey" lang={language} data-survey-page={page.id}>
    <header><p>{storeName}</p><h1><ClipboardText size={28} weight="duotone" aria-hidden="true"/>{words.title}</h1>{notice&&<p>{notice}</p>}
      {onLanguageChange&&<label className="customer-survey-language">언어 / Language / 言語
        <select aria-label="언어 / Language / 言語" value={language} disabled={disabled} onChange={event=>onLanguageChange(event.target.value)}>
          <option value="ko">한국어</option><option value="en">English</option><option value="ja">日本語</option>
        </select>
      </label>}
    </header>
    <div className="customer-self-page-progress" role="status" aria-label={words.order}><span className="customer-self-page-number">{progress}</span><span>{pageLabel}</span></div>
    <form onSubmit={submit} noValidate>
      {page.kind==='identity'&&<section key={page.id} className="customer-self-page"><h2 ref={heading} tabIndex={-1}>{words.identityTitle}</h2><p>{words.identityHelp}</p>
        <div className="customer-self-profile">{[['name','text'],['birth','date'],['phone','tel']].map(([key,type])=>key==='birth'?<div key={key} className="birthday-field"><span>{words.fields[key]} <span>{requireIdentity?words.required:words.optional}</span></span><BirthdayPicker value={form.profile.birth} language={language} label={words.fields.birth} required={requireIdentity} disabled={disabled} onChange={birth=>patch({profile:{...form.profile,birth}})}/></div>:<label key={key}>{words.fields[key]} <span>{requireIdentity?words.required:words.optional}</span>
          <input type={type} aria-label={words.fields[key]} required={requireIdentity} value={form.profile[key]} autoComplete="off" maxLength={100} disabled={disabled} onChange={event=>patch({profile:{...form.profile,[key]:event.target.value}})}/>
        </label>)}</div>
        <details><summary>{consent.title}</summary><p>{consent.notice}</p><p>{consent.retention}</p>{consent.refusal&&<p>{consent.refusal}</p>}</details>
        <h2>{words.choose}</h2>
        <div className="customer-self-category">{['skin','body'].map(category=><button type="button" key={category} aria-pressed={form.category===category} aria-disabled={availableCategories?.[category]===false||undefined} data-unavailable={availableCategories?.[category]===false||undefined} onClick={()=>chooseCategory(category)} disabled={disabled||availableCategories?.[category]===false}>
          <span className="customer-self-category-icon" aria-hidden="true">{category==='skin'?<Drop size={30} weight="duotone"/>:<PersonSimple size={30} weight="duotone"/>}</span><span className="customer-self-category-copy"><strong>{words[category]}</strong><span>{words[`${category}Help`]}</span>{availableCategories?.[category]===false&&<small>{language==='ko'?'이 매장 미운영':language==='ja'?'この店舗では受付なし':'Not offered by this store'}</small>}</span><CheckCircle className="customer-self-category-check" size={23} weight="fill" aria-hidden="true"/>
        </button>)}</div><p>{words.skip}</p>
      </section>}
      {page.kind==='question'&&<section key={page.id} className="customer-self-page customer-self-question" aria-label={page.label}>
        <h2 ref={heading} tabIndex={-1}>{page.label}</h2>
        {[page.question].map(question=><fieldset key={question.id} disabled={disabled} aria-label={question.label}>
          <legend className="customer-self-answer-mode">{question.multiple?words.multiple:words.single}</legend>
          <div className="customer-self-options">{question.options.map(option=><label key={option.value}>
            <input type={question.multiple?'checkbox':'radio'} name={question.id} value={option.value}
              checked={question.multiple?(form.answers[question.id]??[]).includes(option.value):form.answers[question.id]===option.value}
              onChange={()=>answer(question,option.value)}/><span>{option.label}</span>
          </label>)}</div>
        </fieldset>)}
      </section>}
      {page.kind==='rating'&&<section key={page.id} className="customer-self-page" aria-label={page.label}>
        <h2 ref={heading} tabIndex={-1}>{page.label}</h2>
        {[page.target].map(target=><div className="customer-self-rating" key={target.id} role="group" aria-label={`${target.label} · ${scale.title}`}>
            <div className="customer-self-rating-heading"><strong>{target.label}</strong><span>{Number.isInteger(ratings[target.id])?`${ratings[target.id]} / 10`:words.optional}</span></div>
            <p>{scale.title}</p><div className="customer-self-rating-values" role="radiogroup" aria-label={`${target.label} NRS`}>
              {Array.from({length:11},(_,value)=><label key={value}><input type="radio" disabled={disabled} name={`rating:${target.id}`} aria-label={`${target.label} NRS ${value}`} checked={ratings[target.id]===value} onChange={()=>{setRatings(current=>({...current,[target.id]:value}));setDirty(true);setError(null);}}/><span>{value}</span></label>)}
            </div><div className="customer-self-rating-anchors"><span>{scale.zero}</span><span>{scale.ten}</span></div>
            <button type="button" className="customer-self-rating-skip" disabled={disabled||!Object.hasOwn(ratings,target.id)} onClick={()=>{setRatings(current=>{const next={...current};delete next[target.id];return next;});setDirty(true);}}>{scale.skip}</button>
        </div>)}<p className="customer-self-rating-help">{scale.help}</p>
      </section>}
      {page.kind==='products'&&<section key={page.id} className="customer-self-page"><h2 ref={heading} tabIndex={-1}>{words.products}</h2><label>{words.products} <span>{words.optional}</span><textarea value={form.productNotes} maxLength={2000} disabled={disabled} onChange={event=>patch({productNotes:event.target.value})} placeholder={words.productsHint}/></label></section>}
      {page.kind==='body-map'&&<section key={page.id} className="customer-self-page customer-self-body">
          <h2 ref={heading} tabIndex={-1}>{words.markTitle} <small>{words.optional}</small></h2>
          <div className="customer-account-row-actions">{['front','back'].map(side=><button type="button" key={side} disabled={disabled} aria-pressed={view===side} onClick={()=>setView(side)}>{words[side]}</button>)}
            <button type="button" disabled={disabled||!form.bodyMarks.length} onClick={()=>patch({bodyMarks:form.bodyMarks.slice(0,-1)})}>{words.undo}</button>
          </div>
          <div className="customer-self-body-map" role="group" aria-label={words.map} onPointerDown={event=>{
            if(disabled||event.target.closest('button')||form.bodyMarks.length>=100)return;
            const rect=event.currentTarget.getBoundingClientRect();
            patch({bodyMarks:[...form.bodyMarks,{view,x:Math.min(1,Math.max(0,(event.clientX-rect.left)/rect.width)),y:Math.min(1,Math.max(0,(event.clientY-rect.top)/rect.height))}]});
          }}>
            <img src={bodyImages[view]} alt={words[`${view}Alt`]} draggable="false"/>
            {form.bodyMarks.filter(mark=>mark.view===view).map((mark,index)=><span key={index} className="customer-self-body-mark" style={{left:`${mark.x*100}%`,top:`${mark.y*100}%`}} aria-label={`${words.mark} ${index+1}`}/>)}
          </div><p>{words.markCount.replace('{count}',form.bodyMarks.length)}</p>
      </section>}
      {page.kind==='notes'&&<section key={page.id} className="customer-self-page"><h2 ref={heading} tabIndex={-1}>{words.notes}</h2><label>{words.notes} <span>{words.optional}</span><textarea value={form.notes} maxLength={4000} disabled={disabled} onChange={event=>patch({notes:event.target.value})}/></label></section>}
      {page.kind==='review'&&<section key={page.id} className="customer-self-page" aria-label={words.profileSection}>
        <h2 ref={heading} tabIndex={-1}>{onChooseDestination?{ko:'답변을 확인하고 희망 지역을 선택하세요',en:'Review your answers and choose an area',ja:'回答を確認して希望エリアを選んでください'}[language]:words.review}</h2><p>{words.profileHelp}</p>
        <button type="button" aria-expanded={showProfile} disabled={disabled} onClick={()=>setShowProfile(value=>!value)}>{showProfile?words.profileHide:words.profileShow}</button>
        {showProfile&&<div className="customer-self-profile">{[['name','text'],['birth','date'],['phone','tel'],['job','text']].map(([key,type])=>key==='birth'?<div key={key} className="birthday-field"><span>{words.fields[key]} <span>{requireIdentity?words.required:words.optional}</span></span><BirthdayPicker value={form.profile.birth} language={language} label={words.fields.birth} required={requireIdentity} disabled={disabled} onChange={birth=>patch({profile:{...form.profile,birth}})}/></div>:<label key={key}>{words.fields[key]} <span>{requireIdentity&&key!=='job'?words.required:words.optional}</span>
          <input type={type} required={requireIdentity&&key!=='job'} value={form.profile[key]} autoComplete="off" maxLength={key==='job'?200:100} disabled={disabled} onChange={event=>patch({profile:{...form.profile,[key]:event.target.value}})}/>
        </label>)}</div>}
        {!onChooseDestination&&<fieldset disabled={disabled}><legend>{consent.title}</legend><p>{consent.notice}</p>
          <label><input type="checkbox" checked={form.consent.care} onChange={event=>patch({consent:{...form.consent,care:event.target.checked}})}/>{consent.care}</label>
          <label><input type="checkbox" checked={form.consent.health} onChange={event=>patch({consent:{...form.consent,health:event.target.checked}})}/>{consent.health}</label><p>{consent.healthHelp}</p>
          <details><summary>{consent.retentionTitle}</summary><p>{consent.retention}</p></details>
          {consent.refusal&&<p>{consent.refusal}</p>}
          <label>{consent.signer}<select aria-label={consent.signer} value={form.consent.signerRole} onChange={event=>patch({consent:{...form.consent,signerRole:event.target.value}})}>
            <option value="self">{consent.self}</option><option value="guardian">{consent.guardian}</option>
          </select></label>
          {form.consent.signerRole==='guardian'&&<label>{consent.guardianName}<input value={form.consent.guardianName} maxLength={100} autoComplete="off" onChange={event=>patch({consent:{...form.consent,guardianName:event.target.value}})}/></label>}
        </fieldset>}
        <label className="customer-self-entry">{words.entryTitle}<select aria-label={words.entryTitle} disabled={disabled} value={authorship.mode} onChange={event=>{setAuthorship({mode:event.target.value});setDirty(true);}}><option value="customer">{words.entrySelf}</option><option value="staff_assisted">{words.entryStaff}</option></select></label>
      </section>}
      {error&&<p role="alert" tabIndex={-1} ref={errorBox} className="customer-portal-error">{deviceOnly && error?.code==='DEVICE_SAVE'?'저장하지 못했습니다. 답변을 유지했습니다. 기기 저장 공간과 계정을 확인하세요.':selfIntakeError(error,language)}</p>}
      <footer className="customer-self-actions">
        <span className="customer-self-bottom-progress" aria-hidden="true"><span>{pageLabel}</span><strong>{progress}</strong></span>
        {pageIndex>0&&<button type="button" disabled={disabled} onClick={()=>{setError(null);setPageId(pages[pageIndex-1].id);}}><ArrowLeft size={19} aria-hidden="true"/>{words.previous}</button>}
        {page.kind!=='review'?<button key="next-page" type="button" className="primary-button" disabled={!form.category||disabled} onClick={advance}>{words.next}<ArrowRight size={19} aria-hidden="true"/></button>
          :<button key="submit-survey" type="submit" className="primary-button" disabled={busy}><CheckCircle size={20} aria-hidden="true"/>{onChooseDestination?destinationText:busy?(purpose==='preview'?words.preview.busy:purpose==='relay'?{ko:'접수 확인 중…',en:'Checking receipt…',ja:'受付確認中…'}[language]:words.busy):locked?words.retry:purpose==='preview'?words.preview.submit:words.submit}</button>}
      </footer>
    </form>
  </main>;
}
