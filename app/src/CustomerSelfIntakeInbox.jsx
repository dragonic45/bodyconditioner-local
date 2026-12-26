import { useEffect, useRef,useState } from 'react';
import { ChartUtilityDialog } from './ChartUtilityDialog.jsx';
import { CustomerQuickSwitch } from './CustomerQuickSwitch.jsx';
import { availableCustomerChoices, matchesCustomerIdentity, customerIdentityLabel } from './domain/customerIdentityLabel.js';
import './customerPortal.css';
import {useCustomerSurveyViewer} from './CustomerSelfIntakeViewer.jsx';
import {CustomerSelfIntakeDocument,CustomerSelfIntakeReportPreview} from './CustomerSelfIntakeReport.jsx';
import {customerSelfIntakeReport} from './domain/customerSelfIntakeReport.js';
import { SurveyIntakeList } from './SurveyIntakeList.jsx';
import { ArrowsClockwise, FileText, NotePencil, Printer } from '@phosphor-icons/react';
import { useSurveyIntakeFeed } from './useSurveyIntakeFeed.js';
import { surveyWrittenAt, surveyWrittenLabel } from './domain/surveyIntakeDates.js';
import { normalizePhone } from './domain/clinic.js';

export function CustomerSelfIntakeInbox({ api, customers, visits=[], active, onClose,canManageRelay=false,storeId,storeName='',customerId='',onOpenChart,onConsultationReady,onStartSurvey,onOpenViewer=null,viewerScope='',viewerError='',separateViewer=true,initialDate='' }) {
  const [recordState, setRecordState] = useState(null), [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [reportChoice,setReportChoice]=useState(null);
  const [relay,setRelay]=useState(null),[relayMessage,setRelayMessage]=useState(''),[relayName,setRelayName]=useState('');
  const [query,setQuery]=useState(''),[filterCustomerId,setFilterCustomerId]=useState(customerId);
  const [category, setCategory] = useState(''), [linkStatus, setLinkStatus] = useState('all');
  const includesStatus = item => filterCustomerId ? item.customerId === filterCustomerId
    : linkStatus === 'all' || Boolean(item.customerId) === (linkStatus === 'linked');
  const { items, loading, error: listError, refresh } = useSurveyIntakeFeed(api, { active, scope: viewerScope || storeId, auto: true });
  const context=useRef(null),task=useRef(null),decisionFocus=useRef(null),linkRequest=useRef(null);
  if(!context.current||context.current.api!==api||context.current.active!==active||context.current.storeId!==storeId||context.current.customerId!==filterCustomerId||context.current.scope!==viewerScope)
    context.current={api,active,storeId,customerId:filterCustomerId,scope:viewerScope};
  const selectedRecord = recordState?.context === context.current ? recordState.value : null;
  const record = selectedRecord && includesStatus(selectedRecord)
    && (!category || selectedRecord.form?.category === category) ? selectedRecord : null;
  const begin=()=>{const value={context:context.current};task.current=value;setBusy(true);setError('');return value;};
  const current=value=>task.current===value&&context.current===value.context&&value.context.active;
  const done=value=>{if(current(value))setBusy(false);};
  const setRecord=value=>setRecordState(value?{context:context.current,value}:null);
  const viewer=useCustomerSurveyViewer({api,active:active&&separateViewer&&!onOpenViewer,scopeKey:viewerScope||JSON.stringify([storeId,customerId]),storeId,storeName,customers});
  const openViewer=value=>(onOpenViewer??viewer.open)({intakeId:value.id,customerId:value.customerId??null});
  useEffect(()=>{setRecordState(null);setReportChoice(null);setSelected('');setBusy(false);resetDecision();},[filterCustomerId,api,active,storeId,viewerScope]);
  useEffect(()=>()=>{task.current=null;},[]);
  const focusDecision=Boolean(record&&!record.customerId||onConsultationReady);
  useEffect(()=>{if(focusDecision){decisionFocus.current?.focus({preventScroll:true});decisionFocus.current?.scrollIntoView({block:'nearest'});}},[focusDecision,record?.id,record?.customerId]);
  const [decision,setDecision]=useState(''),[confirmedName,setConfirmedName]=useState('');
  const [identityConfirmed,setIdentityConfirmed]=useState(false);
  const [registration,setRegistration]=useState(null);const registrationRequest=useRef(null);
  const pendingRegistration=['created_pending_link','confirm_pending_link'].includes(registration?.status);
  const choices=availableCustomerChoices(customers,{storeId:record?.receipt?.storeId??storeId,includeArchived:false});
  const selectedCustomer=choices.find(row=>row.id===selected);
  const linkedCustomer=choices.find(row=>row.id===record?.customerId),filterCustomer=choices.find(row=>row.id===filterCustomerId);
  const directory=new Map(choices.map(customer=>[customer.id,customer]));
  const visibleItems=items.map(item=>({...item,linkedCustomer:onConsultationReady&&directory.get(item.customerId)}))
    .filter(item=>includesStatus(item)&&(!category||item.category===category)
      &&(matchesCustomerIdentity(item,query)||item.linkedCustomer&&matchesCustomerIdentity(item.linkedCustomer,query)));
  const submittedProfile=record?.form?.profile;
  const submittedName=submittedProfile?.name?.trim();
  const differentIdentity=Boolean(selectedCustomer&&submittedProfile&&[
    [submittedName,selectedCustomer.name?.trim()],
    [normalizePhone(submittedProfile.phone),normalizePhone(selectedCustomer.phone)],
    [normalizePhone(submittedProfile.birth),normalizePhone(selectedCustomer.birth)],
  ].some(([submitted,customer])=>submitted&&customer&&submitted!==customer));
  const startConsultation=onConsultationReady&&api.startIntakeConsultation;
  const openExistingChart=linkedCustomer&&(startConsultation||onOpenChart);
  const customerVisits=linkedCustomer?visits.filter(visit=>visit.customerId===linkedCustomer.id&&visit.storeId===storeId&&!visit.deletedAt):[];
  const hasSurveyVisit=customerVisits.some(visit=>visit.selfIntakeSource?.id===record.id);
  const offerPreviousChart=startConsultation&&onOpenChart&&customerVisits.length>0&&!hasSurveyVisit;
  function resetDecision(){setDecision('');setConfirmedName('');setRegistration(null);registrationRequest.current=null;linkRequest.current=null;}
  function choose(value){setDecision(value);setError('');setSelected('');setIdentityConfirmed(false);linkRequest.current=null;}
  useEffect(()=>{let alive=true;if(active&&api.surveyRelayStatus)api.surveyRelayStatus().then(value=>{if(alive)setRelay(value);}).catch(()=>{});return()=>{alive=false;};},[active,api]);
  async function connectRelay(){
    const owner=begin();try{const value=await api.surveyRelaySetup(relayName.trim()?{storeName:relayName.trim()}:{});if(!current(owner))return;setRelay(value);setRelayMessage('연결 정보를 사이트 운영자에게 등록한 뒤 수신을 확인해 주세요. 고객 원문이나 비밀키는 포함되지 않습니다.');}catch(error){if(current(owner))setError(error.message);}finally{done(owner);}
  }
  async function receiveRelay(){
    const owner=begin();try{const result=await api.surveyRelayPoll();if(!current(owner))return;setRelayMessage(result.state==='connected'?`사이트 연결을 확인했습니다. 설문 ${result.received}건의 매장 PC 보관을 확인했습니다. 확인 필요 ${result.reviewRequired??0}건.`:'아직 매장 연결이 준비되지 않았습니다.');await refresh();}catch(error){if(current(owner))setError(error.message);}finally{done(owner);}
  }
  async function read(id) {
    const item=visibleItems.find(value=>value.id===id);if(!active||!item)return;
    if(separateViewer&&item.customerId&&!startConsultation)openViewer(item);
    setReportChoice(null);setRecordState(null);resetDecision();
    const owner=begin();
    try { const value=await api.readIntake(id);if(!current(owner))return;
      if(value?.id!==id||filterCustomerId&&value.customerId!==filterCustomerId)throw Error('이 설문의 고객 연결이 바뀌었습니다. 목록을 다시 확인해 주세요.');
      setRecord(value);setSelected(value.customerId??'');
    }catch(failure){if(current(owner))setError(failure.message);}finally{done(owner);}
  }
  async function link() {
    if(!active||!record||record.customerId||!selectedCustomer||busy||decision!=='existing'||pendingRegistration||differentIdentity&&!identityConfirmed)return;
    if(linkRequest.current?.customerId!==selected)linkRequest.current={id:record.id,customerId:selected,requestId:crypto.randomUUID()};
    const owner=begin();
    try{await api.linkIntake(linkRequest.current);if(!current(owner))return;setRecord({...record,customerId:selected});if(linkStatus==='review')setLinkStatus('linked');await refresh();}
    catch(failure){if(current(owner))setError(failure.message);}finally{done(owner);}
  }
  async function registerNew(confirmDuplicate=false){
    if(!active||!record||record.customerId||busy||decision!=='new'||!canManageRelay||!api.registerIntake)return;
    const name=submittedName?'':(pendingRegistration?registration.customer?.name:confirmedName.trim());
    if(!registrationRequest.current)registrationRequest.current={id:record.id,...(name?{confirmedName:name}:{}),...(confirmDuplicate?{reviewRequestId:registration.requestId,requestId:crypto.randomUUID()}:{})};
    const owner=begin();try{const result=await api.registerIntake(registrationRequest.current);if(!current(owner))return;setRegistration(result);
      if(result.status!=='created_pending_link')registrationRequest.current=null;
      if(result.linked===true||result.status==='linked'){setRecord({...record,customerId:result.customer?.id??result.customerId});if(linkStatus==='review')setLinkStatus('linked');await refresh();}
    }catch(error){if(current(owner))setError(error.message);}finally{done(owner);}
  }
  async function openConsultation(){
    if(!record||!linkedCustomer||!active||busy||!openExistingChart)return;
    if(!startConsultation){onOpenChart(linkedCustomer);return;}
    const owner=begin();
    try{
      const result=await startConsultation({id:record.id,customerId:linkedCustomer.id});
      if(!current(owner))return;
      if(result?.customer?.id!==linkedCustomer.id||result.visit?.customerId!==linkedCustomer.id||!result.visit.id)throw Error('이 고객의 상담 방문을 다시 확인해 주세요.');
      onConsultationReady(result);
    }catch(failure){if(current(owner))setError(failure.message);}finally{done(owner);}
  }
  return <><ChartUtilityDialog title="상담 설문" onClose={()=>{if(!separateViewer&&reportChoice?.context===context.current&&reportChoice.id===record?.id)setReportChoice(null);else onClose();}}>
    <div className="customer-survey-inbox-heading"><div><strong>{filterCustomerId?`${filterCustomer?.name??'선택 고객'}의 설문`:'전체 설문'}</strong><p>{filterCustomerId?'이 고객에 연결된 설문을 확인할 수 있습니다.':'접수된 설문을 확인한 뒤 기존 고객에 연결하거나 새 고객으로 등록하세요.'}</p></div><div>{onStartSurvey&&<button type="button" disabled={busy||!active} onClick={onStartSurvey}>현재 고객 설문 작성</button>}{filterCustomerId?<button type="button" disabled={busy||!active} onClick={()=>{setFilterCustomerId('');setLinkStatus('all');setQuery('');}}>전체 설문 · 미연결 포함</button>:customerId&&<button type="button" disabled={busy||!active} onClick={()=>{setFilterCustomerId(customerId);setQuery('');}}>선택 고객 설문</button>}</div></div>
    <div className="chart-utility-actions customer-survey-refresh"><button type="button" className="secondary-button" disabled={loading || !active} onClick={() => void refresh()}><ArrowsClockwise size={18} aria-hidden="true" /> 새로고침</button>{loading && <span role="status">설문 목록 확인 중</span>}</div>
    {api.surveyRelayStatus&&<details><summary>방문 전 웹 설문 연결 · 암호문 7일 임시 보관</summary>
      <p>고객은 설치·로그인 없이 작성합니다. 이 PC가 실행되고 직원이 확인된 동안 설문을 받아 보관하며, 수신 전 PC를 오래 끄면 7일 뒤 임시 접수가 만료될 수 있습니다.</p>
      <p>복호화키는 이 매장의 로컬 자료에만 있습니다. PC 고장·자료 유실에 대비한 기존 매장 자료 복구 절차가 필요하며 사이트에서는 원문을 복구할 수 없습니다.</p>
      {canManageRelay&&<><label className="customer-survey-relay-name">고객에게 표시할 매장 이름<input value={relayName} maxLength={100} placeholder="비워 두면 현재 매장 설정의 이름을 사용합니다" onChange={event=>setRelayName(event.target.value)} disabled={busy||!active||!!relay?.setup}/></label><button type="button" disabled={busy||!active} onClick={()=>void connectRelay()}>매장 설문 연결 준비</button></>}
      {relay?.setup&&<><p><a href={`https://bodyconditioner.kr/admin/customer-surveys?setup=${encodeURIComponent(JSON.stringify(relay.setup))}`} target="_blank" rel="noreferrer">사이트에서 이 매장 연결 승인</a> · <a href={relay.url} target="_blank" rel="noreferrer">이 매장의 고객 설문 화면</a></p><details><summary>수동 등록용 공개 연결 정보</summary><textarea readOnly aria-label="공개 연결 정보" value={JSON.stringify(relay.setup,null,2)} rows={7}/></details><button type="button" disabled={busy||!active} onClick={()=>void receiveRelay()}>사이트 연결·새 설문 수신 확인</button></>}
      {relayMessage&&<p role="status">{relayMessage}</p>}
    </details>}
    {(error||listError||separateViewer&&(viewer.error||viewerError)) && <p role="alert">{error||listError||viewer.error||viewerError}</p>}
    <label className="customer-intake-search">접수 내역 찾기<input type="search" value={query} disabled={!active} placeholder="이름·전화번호·생년월일" onChange={event=>setQuery(event.target.value)}/></label>
    {active && <SurveyIntakeList items={visibleItems} active={active} category={category} onCategoryChange={setCategory} initialDate={initialDate} groupByCustomer={!filterCustomerId}
      linkStatus={linkStatus} onLinkStatusChange={filterCustomerId ? undefined : setLinkStatus} statusDisabled={busy}
      emptyText={loading && !items.length ? '설문 목록을 확인하고 있습니다.'
      : !items.length ? '아직 고객이 제출한 설문이 없습니다.'
        : (!filterCustomerId && linkStatus !== 'all') || category ? '선택한 조건에 맞는 설문이 없습니다.'
        : filterCustomerId && !query.trim() ? '이 고객에게 연결된 설문이 없습니다. 전체 설문에서 미연결 접수를 확인할 수 있습니다.' : '검색 결과가 없습니다.'}
      renderRow={(item, writtenLabel) => <button type="button" key={item.id} aria-current={record?.id===item.id?'true':undefined} disabled={busy || !active} onClick={() => void read(item.id)}><strong>{item.linkedCustomer?.name??item.name}</strong> · {item.category === 'skin' ? '피부관리' : '체형관리'}
      {item.linkedCustomer&&item.linkedCustomer.name!==item.name&&<span className="customer-intake-identity">설문 입력 · {item.name}</span>}
      <span className="customer-intake-identity">{[item.birth,item.phone].filter(Boolean).join(' · ')||'추가 인적사항 없음'}</span>
      <small>{writtenLabel} · {{ko:'한국어',en:'English',ja:'日本語'}[item.language??'ko']} · {item.entryMode==='staff_assisted'?'직원 대신 입력':'고객 입력'} · {item.customerId ? '차팅 연결됨' : '검수 대기'}</small></button>} />}
    {active&&record?.form && <article className="customer-survey-record">
      <section className="customer-intake-decision" aria-labelledby="customer-intake-decision-title" ref={decisionFocus} tabIndex={-1}>
        <div><h3 id="customer-intake-decision-title">{record.customerId?'고객 연결 완료':'이 설문의 고객 확인'}</h3>
          <p>{surveyWrittenLabel(surveyWrittenAt(record.document?.webSource?.receivedAt,record.receipt?.savedAt))} · {record.form.category==='skin'?'피부관리':'체형관리'}</p></div>
        <dl className="customer-intake-identities"><div><dt>설문 이름</dt><dd>{submittedName||'미입력'}</dd></div><div><dt>연락처</dt><dd>{submittedProfile?.phone||'미입력'}</dd></div><div><dt>생년월일</dt><dd>{submittedProfile?.birth||'미입력'}</dd></div></dl>
        {record.customerId ? <>
          <p role="status">연결한 고객: {linkedCustomer?.name ?? registration?.customer?.name ?? '고객 목록에서 확인 필요'}</p>
          {openExistingChart&&<div className="customer-intake-options">
            <button type="button" className="primary-button" disabled={busy} onClick={()=>void openConsultation()}><NotePencil size={18} aria-hidden="true" /> {offerPreviousChart?'새 상담 방문 만들고 차팅 열기':startConsultation?'이번 상담 차팅 열기':'이 고객 차팅 열기'}</button>
            {offerPreviousChart&&<button type="button" className="secondary-button" disabled={busy} onClick={()=>onOpenChart(linkedCustomer)}>기존 고객 차팅 보기</button>}
          </div>}
        </> : <>
          <div className="customer-intake-options" role="group" aria-label="고객 확인 방법">
            <button type="button" className="secondary-button" aria-pressed={decision==='existing'} disabled={busy||pendingRegistration} onClick={()=>choose('existing')}>기존 고객 확인</button>
            {canManageRelay&&api.registerIntake&&<button type="button" className="secondary-button" aria-pressed={decision==='new'} disabled={busy} onClick={()=>choose('new')}>새 고객 등록</button>}
          </div>
          {decision==='existing'&&<div className="customer-intake-link">
            <CustomerQuickSwitch customers={choices} customer={selectedCustomer} storeId={storeId} includeArchived={false} disabled={busy} onSelect={row=>{setSelected(row.id);setIdentityConfirmed(false);}}/>
            {selectedCustomer&&<p>연결할 고객 · {customerIdentityLabel(selectedCustomer)}{selectedCustomer.birth?` · ${selectedCustomer.birth}`:''}</p>}
            {differentIdentity&&<><p>설문에 적힌 정보와 선택한 고객 정보가 다릅니다.</p><label className="customer-intake-confirm"><input type="checkbox" checked={identityConfirmed} disabled={busy} onChange={event=>setIdentityConfirmed(event.target.checked)} />같은 고객임을 확인했습니다</label></>}
            <button type="button" className="primary-button" disabled={!selectedCustomer||busy||differentIdentity&&!identityConfirmed} onClick={()=>void link()}>선택한 고객에 연결</button>
          </div>}
          {decision==='new'&&<div className="customer-intake-link" aria-label="설문으로 새 고객 등록">
            {!submittedName&&!pendingRegistration&&<label>확인한 고객 이름<input maxLength={120} autoComplete="off" disabled={busy} value={confirmedName}
              onChange={event=>{setConfirmedName(event.target.value);setError('');setRegistration(null);registrationRequest.current=null;}} /></label>}
            {registration?.status==='identity_required'&&<p role="status">고객에게 이름을 확인한 뒤 입력해 주세요. 지금은 접수함에 보관했습니다.</p>}
            {registration?.status==='created_pending_link'&&<p role="status">{registration.message}</p>}
            {registration?.status==='confirm_pending_link'&&<p role="status">이미 등록한 {registration.customer.name} 고객에게 이 설문을 연결할지 확인해 주세요.</p>}
            {registration?.status==='inactive'&&<p role="status">이 설문으로 등록했던 고객은 보관 또는 삭제 상태입니다. 고객 목록에서 확인해 주세요.</p>}
            {registration?.status==='phone_candidates'?<div><p>같은 연락처를 쓰는 고객이 있습니다. 이름과 생년월일을 확인해 주세요.</p>
              <ul>{registration.candidates.map(row=><li key={row.id}>{row.name} · {row.phone}{row.birth?` · ${row.birth}`:''}</li>)}</ul>
              <button type="button" className="primary-button" disabled={busy} onClick={()=>void registerNew(true)}>다른 분임을 확인 · 별도 새 고객 등록</button></div>
              :<button type="button" className="primary-button" disabled={busy||registration?.status==='inactive'} onClick={()=>void registerNew()}>{pendingRegistration?'등록한 고객에 설문 연결':'새 고객 등록하고 설문 연결'}</button>}
          </div>}
        </>}
      </section>
      <div className="customer-survey-record-actions chart-utility-actions">{separateViewer?<button type="button" className="secondary-button" disabled={busy} onClick={()=>openViewer(record)}><FileText size={18} aria-hidden="true" /> 설문 조회 창 · 인쇄·CSV</button>:<button type="button" className="secondary-button" disabled={busy} onClick={()=>setReportChoice({context:context.current,id:record.id})}><Printer size={18} aria-hidden="true" /> 인쇄 서식·CSV</button>}</div>
      {!separateViewer&&<CustomerSelfIntakeDocument value={customerSelfIntakeReport(record,{storeName})}/>}
    </article>}
    {!separateViewer&&active&&record?.form&&reportChoice?.context===context.current&&reportChoice.id===record.id&&<CustomerSelfIntakeReportPreview key={record.id} record={record} api={api} active={active} storeId={storeId} storeName={storeName} onClose={()=>setReportChoice(null)}/>}
  </ChartUtilityDialog>{separateViewer&&viewer.content}</>;
}
