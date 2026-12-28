import { DeviceAccountEntry } from '../DeviceAccountEntry.jsx';
import { ReleaseDot } from '../LocalRelease.jsx';
import { useCallback,useEffect,useRef,useState } from 'react';
import { CustomerSignatureCustomerScreen } from '../CustomerSignatureCustomerScreen.jsx';
import { ChartUtilityDialog } from '../ChartUtilityDialog.jsx';
import { CustomerTerminalStaffLedger } from './CustomerTerminalStaffLedger.jsx';
import { useCustomerTabletCaption } from './useCustomerTabletCaption.js';
import { customerTerminalLedgerView } from '../domain/customerTerminalLedger.js';
import { terminalCustomerSearch } from '../domain/customerTerminalSearch.js';
import { LOCAL_DISTRIBUTION } from '../domain/appEdition.js';
import { MagnifyingGlass,ArrowLeft,ArrowRight,ClipboardText,GearSix,Notebook } from '@phosphor-icons/react';
import './customerTerminalWorkspace.css';

function CustomerChoices({disabled, startSurvey, openLedger}) {
  return <div className="terminal-home-choices">
    <button type="button" className="primary-button" disabled={disabled} onClick={startSurvey}>
      <ClipboardText aria-hidden="true" weight="duotone" />
      <strong>새 설문 시작</strong>
      <span aria-hidden="true">상담 전에 작성해 주세요</span>
    </button>
    <button type="button" disabled={disabled} onClick={openLedger}>
      <Notebook aria-hidden="true" weight="duotone" />
      <strong>내 장부·서명 열기</strong>
      <span aria-hidden="true">이용 내역을 확인하고 서명하세요</span>
    </button>
  </div>;
}

function SettingsTrigger({onClick}) {
  return <button type="button" className="terminal-settings-trigger" aria-label="설정" aria-haspopup="dialog"
    onClick={onClick}><GearSix size={28} aria-hidden="true"/><ReleaseDot /></button>;
}

function CustomerHome({busy, caption, captionBusy, waiting, saved, startSurvey, openLedger}) {
  return <main className="terminal-home">
    <h1 aria-live="polite">{caption.capturing ? '상담 진행 중' : captionBusy ? '잠시만 기다려 주세요.'
      : waiting ? '상담 대기' : '무엇을 하시겠어요?'}</h1>
    {!caption.capturing && <>
      <CustomerChoices disabled={busy || captionBusy} startSurvey={startSurvey} openLedger={openLedger}/>
      {!captionBusy && <p>{saved ? '접수 완료 · 이전 고객의 답변과 장부는 닫혔습니다.' : '설문을 제출하면 매장 직원이 확인합니다.'}</p>}
    </>}
  </main>;
}

function StaffSettings({onLogin, onLedger, onClose, prepareDevice}) {
  return <ChartUtilityDialog title="설정" onClose={onClose}>
    <div className="terminal-login-options">
      {onLogin && <button type="button" className="primary-button" onClick={onLogin} aria-label="직원 로그인">
        직원 로그인<small>직원 차팅 · 본인 PIN 확인</small><ReleaseDot />
      </button>}
      {LOCAL_DISTRIBUTION && onLogin && <DeviceAccountEntry prepare={prepareDevice} label="기기 전용 로그인 · 회원가입"/>}
      {onLedger && <button type="button" onClick={onLedger} aria-label="직원 장부 작성">
        직원 장부 작성<small>매장 PC의 장부 비밀번호 또는 승인 번호 필요</small>
      </button>}
      <button type="button" onClick={onClose}>고객 화면으로 돌아가기</button>
    </div>
  </ChartUtilityDialog>;
}

const amount=(value,unit='원')=>value===null||value===undefined?'확인 필요':`${value.toLocaleString('ko-KR')}${unit}`;
// A registered tablet can reach the staff PIN screen before PC sign-in.
// No customer API, staff ledger or device configuration is available here.
export function WaitingTabletHome({busy, error, onRetry, onStaffField}) {
  const [settingsOpen,setSettingsOpen]=useState(false);
  const [pending,setPending]=useState('');
  const [failed,setFailed]=useState('');
  const running=useRef(false);
  const blocked=busy || !!pending;
  const canLogin=!blocked && typeof onStaffField==='function';
  useEffect(()=>{if(!canLogin)setSettingsOpen(false);},[canLogin]);

  async function enter(action) {
    const login=action==='login';
    const callback=login ? onStaffField : onRetry;
    if(blocked || running.current || document.hidden || typeof callback!=='function'
      || (login && !settingsOpen))return;
    running.current=true;
    setSettingsOpen(false);
    setFailed('');
    setPending(action);
    try { await callback(); }
    catch { setFailed(action); }
    finally { running.current=false; setPending(''); }
  }

  const message=pending==='login' ? '직원 로그인 준비 중…'
    : blocked ? '매장 PC 연결 중…'
    : failed==='login' ? '직원 로그인을 다시 시도해 주세요'
    : error || failed==='retry' ? '매장 PC에 연결할 수 없습니다'
    : '매장 PC 연결 대기 중';
  return <section className="customer-terminal-workspace terminal-local-home terminal-waiting" aria-label="고객 설문·장부·서명">
    <header className="terminal-header">
      <div className="terminal-brand">
        <img src="/assets/brand/bodyconditioner-silver.jpg" alt="Body Conditioner"/>
        <strong>바디컨디셔너</strong>
      </div>
      <div className="terminal-header-context">
        {canLogin && <SettingsTrigger onClick={()=>setSettingsOpen(true)}/>}
      </div>
    </header>
    <main className="terminal-home">
      <h1 aria-live="polite">{message}</h1>
      <p>매장 PC에서 원장으로 로그인하고 태블릿이 매장 Wi-Fi에 연결됐는지 확인해 주세요.</p>
      {typeof onRetry==='function' && <button type="button" className="primary-button terminal-retry"
        disabled={blocked} onClick={()=>void enter('retry')}>다시 연결</button>}
      <CustomerChoices disabled/>
    </main>
    {canLogin && settingsOpen && <StaffSettings onClose={()=>setSettingsOpen(false)} onLogin={()=>void enter('login')}/>}
  </section>;
}

// Customer-only ledger selection stays separate from employee charts/settings.
export function CustomerTerminalWorkspace({api,storeName='바디컨디셔너',scopeKey,restoredHandoff=null,staffLedgerClient=null,tabletCaptionClient=null,deviceSettings=null,onStaffField}) {
  const resume=restoredHandoff?.state==='prepared'&&['self_intake','ledger_ack'].includes(restoredHandoff.document?.kind)?restoredHandoff:null;
  const [page,setPage]=useState(()=>resume?(resume.document.kind==='self_intake'?'survey':'signature'):'home'),[ledger,setLedger]=useState(null),[handoff,setHandoff]=useState(resume);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[saved,setSaved]=useState(null);
  const [previous,setPrevious]=useState(null),[filter,setFilter]=useState('all');
  const [closing,setClosing]=useState(false),[submissionPending,setSubmissionPending]=useState(false);
  const [query,setQuery]=useState(''),[customers,setCustomers]=useState([]),[unsignedOnly,setUnsignedOnly]=useState(true),[searched,setSearched]=useState(false);
  const [settingsOpen,setSettingsOpen]=useState(false);
  const [staffLedgerOpen,setStaffLedgerOpen]=useState(false);
  const [captionReceipt,setCaptionReceipt]=useState(null);
  const caption=useCustomerTabletCaption(page==='home'&&!resume&&!staffLedgerOpen?captionReceipt:null,tabletCaptionClient);
  const captionBusy=caption.status.capturing||caption.status.closing;
  async function leaveCaption(){
    await caption.leave();
    setCaptionReceipt(null);
  }
  const closeStaffLedger=useCallback(message=>{setStaffLedgerOpen(false);setNotice(message);},[]);
  const version=useRef(0),flight=useRef(null),mounted=useRef(false),apiRef=useRef(api);apiRef.current=api;
  const pendingPrepare=useRef(null),pendingSurvey=useRef(null),resumeRef=useRef(resume);resumeRef.current=resume;
  useEffect(()=>{const restored=resumeRef.current;mounted.current=true;version.current++;flight.current=null;setPage(restored?(restored.document.kind==='self_intake'?'survey':'signature'):'home');setLedger(null);setHandoff(restored);setPrevious(null);setSaved(null);setBusy(false);setFilter('all');setError('');setNotice('');pendingPrepare.current=null;pendingSurvey.current=null;
    setClosing(false);setSubmissionPending(false);setSettingsOpen(false);setStaffLedgerOpen(false);setCaptionReceipt(null);
    setQuery('');setCustomers([]);setUnsignedOnly(true);setSearched(false);
    return()=>{mounted.current=false;version.current++;};},[api,scopeKey]);
  async function run(work,failureNotice){if(flight.current)return;const generation=version.current,owned=apiRef.current,request={};flight.current=request;setBusy(true);setError('');
    const current=()=>mounted.current&&version.current===generation&&apiRef.current===owned;
    try{await work(owned,current);}catch(failure){if(current())setError(failure?.code==='CUSTOMER_SIGNATURE_HANDOFF_REQUIRED'?'열려 있는 설문·서명을 먼저 마치거나 닫아 주세요. (문제번호: CUSTOMER_SIGNATURE_HANDOFF_REQUIRED)':failureNotice||failure?.message||'매장 PC 연결을 확인한 뒤 다시 시도해 주세요.');}
    finally{if(flight.current===request){flight.current=null;if(current())setBusy(false);}}}
  // Status polling must not replace the answers/ink of the same open document.
  // A prepared native handoff received while idle is a document, never a home.
  useEffect(()=>{
    if(!resume||resume.id===handoff?.id||busy||['survey','signature'].includes(page))return;
    version.current++;setHandoff(resume);setPage(resume.document.kind==='self_intake'?'survey':'signature');setLedger(null);setPrevious(null);setError('');setNotice('');
  },[resume?.id,handoff?.id,page,busy]);
  const staffLedgerAvailable=!!staffLedgerClient?.terminalLedgerWork&&page==='home'&&!resume;
  useEffect(()=>{if(!staffLedgerAvailable)setStaffLedgerOpen(false);},[staffLedgerAvailable]);
  const finish=(receipt,survey=false)=>{setCaptionReceipt(survey?receipt.id:null);setSaved(receipt);setPage('home');setLedger(null);setHandoff(null);setPrevious(null);setFilter('all');setClosing(false);setSubmissionPending(false);pendingPrepare.current=null;pendingSurvey.current=null;
    setQuery('');setCustomers([]);setSearched(false);setUnsignedOnly(true);
    setNotice('매장 PC에 저장했습니다. 다음 고객은 설문 또는 장부·서명을 선택해 주세요.');};
  function openLedger(){void run(async(owned,current)=>{await leaveCaption();const value=await owned.readLedger();if(!current())return;
    if(!value){setLedger(null);setPage('customers');setNotice('');return;}setLedger(customerTerminalLedgerView(value,{customerId:value.overview.customer.id,storeId:value.overview.storeId}));setPage('ledger');setHandoff(null);setPrevious(null);setNotice('');});}
  function searchCustomers(event){event?.preventDefault();void run(async(owned,current)=>{const fields=terminalCustomerSearch({query,unsignedOnly});const value=await owned.searchCustomers(fields);if(!current())return;if(!Array.isArray(value))throw Error('고객 검색 결과를 다시 확인해 주세요.');setCustomers(value);setSearched(true);setNotice('');});}
  function selectCustomer(customer){void run(async(owned,current)=>{const value=await owned.selectCustomer({customerId:customer.id});if(!current())return;
    if(!value||value.overview?.customer?.id!==customer.id)throw Error('선택한 고객의 장부를 다시 확인해 주세요.');
    setLedger(customerTerminalLedgerView(value,{customerId:customer.id,storeId:value.overview.storeId}));setCustomers([]);setQuery('');setSearched(false);setPage('ledger');setPrevious(null);setHandoff(null);setNotice('');});}
  function changeCustomer(){void run(async(owned,current)=>{await owned.endCustomer();if(!current())return;setLedger(null);setHandoff(null);setPrevious(null);setCustomers([]);setQuery('');setSearched(false);setPage('customers');setNotice('');});}
  function loadEarlier(){if(!ledger||ledger.nextOffset===null)return;void run(async(owned,current)=>{
    const value=await owned.readLedger({offset:ledger.nextOffset,revision:ledger.revision});if(!current())return;if(!value)throw Error('현재 고객 장부를 다시 열어 주세요.');
    const next=customerTerminalLedgerView(value,{customerId:ledger.customer.id,storeId:ledger.storeId});
    if(next.revision!==ledger.revision||next.historyTotal!==ledger.historyTotal||next.nextOffset!==null&&next.nextOffset<=ledger.nextOffset||!next.history.length)throw Error('장부 내용이 바뀌었습니다. 장부를 다시 열어 주세요.');
    const combined=[...ledger.history,...next.history];if(new Set(combined.map(row=>row.id)).size!==combined.length||combined.length>ledger.historyTotal)throw Error('이전 내역의 순서를 다시 확인해 주세요.');
    setLedger({...ledger,history:combined,nextOffset:next.nextOffset});});}
  useEffect(()=>{
    if(page!=='ledger'||!ledger||busy)return;let stopped=false,running=false;
    const check=async()=>{if(stopped||running||document.hidden)return;running=true;try{
      const value=await api.readLedger();if(stopped)return;
      if(!value||value.overview.customer.id!==ledger.customer.id||value.overview.storeId!==ledger.storeId||value.overview.revision!==ledger.revision){version.current++;setLedger(null);setPrevious(null);setHandoff(null);setPage('home');setNotice('고객 또는 장부가 바뀌었습니다. 장부를 다시 열어 주세요.');}
    }catch(failure){if(!stopped&&['CUSTOMER_TERMINAL_CHANGED','CUSTOMER_TERMINAL_NOT_ASSIGNED','CUSTOMER_TERMINAL_FORBIDDEN'].includes(failure.code)){version.current++;setLedger(null);setPrevious(null);setPage('home');setNotice('이전 고객의 장부를 닫았습니다.');}}
    finally{running=false;}};
    const timer=setInterval(check,4000);return()=>{stopped=true;clearInterval(timer);};
  },[api,page,ledger,busy]);
  function startSurvey(){void run(async(owned,current)=>{await leaveCaption();pendingSurvey.current??={requestId:crypto.randomUUID()};const value=await owned.startSurvey(pendingSurvey.current);if(!current())return;setHandoff(value);setLedger(null);setPage('survey');setNotice('');},'설문을 열지 못했습니다. 직원에게 매장 PC와 Wi-Fi 연결을 확인해 달라고 한 뒤 ‘새 설문 시작’을 다시 눌러 주세요.');}
  function openSign(row){void run(async(owned,current)=>{if(!ledger||row.state!=='active')return;
    const key=`${ledger.revision}:${row.id}`;if(pendingPrepare.current?.key!==key)pendingPrepare.current={key,request:{rowId:row.id,revision:ledger.revision,requestId:crypto.randomUUID()}};
    const value=await owned.prepareSignature(pendingPrepare.current.request);if(!current())return;
    if(value.document?.customer?.id!==ledger.customer.id||value.document?.kind!=='ledger_ack'||value.document?.ledger?.chargeId!==row.chargeId)throw new Error('선택한 날짜의 서명 문서를 다시 확인해 주세요.');
    setHandoff(value);setPage('signature');});}
  const signatureApi={submit:async fields=>{setSubmissionPending(true);const generation=version.current,owned=apiRef.current,result=await owned.submitSignature(fields);
    if(mounted.current&&version.current===generation&&apiRef.current===owned&&result?.id===fields.id&&result.requestId===fields.requestId&&result.status==='signed'&&result.receipt?.retainedOn==='store_pc')finish(result.receipt);return result;},
    submitIntake:async fields=>{setSubmissionPending(true);const generation=version.current,owned=apiRef.current;
      try{return await owned.submitSurvey(fields);}catch(error){if(error.code==='CUSTOMER_INTAKE_INVALID'&&generation===version.current&&apiRef.current===owned)setSubmissionPending(false);throw error;}}};
  async function submittedSurvey(){const generation=version.current,owned=apiRef.current,value=await owned.readSubmission();if(value?.receipt?.retainedOn!=='store_pc')throw new Error('접수 결과를 다시 확인해 주세요.');if(mounted.current&&generation===version.current&&apiRef.current===owned)finish(value.receipt,true);}
  function returnHome(){void run(async(owned,current)=>{await owned.endCustomer();if(!current())return;setPage('home');setLedger(null);setPrevious(null);setHandoff(null);setQuery('');setCustomers([]);setSearched(false);setSaved(null);setNotice('이전 고객의 화면을 닫았습니다.');});}
  const enterStaff=onStaffField && !busy && !captionBusy && !resume && page==='home' ? () => void run(async(_,current)=>{
    if (resumeRef.current || submissionPending || closing) return;
    if (pendingSurvey.current || pendingPrepare.current) throw Error('설문·서명 요청을 확인한 후 다시 열어 주세요.');
    await leaveCaption();
    if (current() && !resumeRef.current) onStaffField();
  }) : null;
  // The local gear replaces the legacy settings dialog. The parent still owns
  // staff entry availability and the PIN check, including when the PC is offline.
  const settings=LOCAL_DISTRIBUTION ? null : typeof deviceSettings==='function'?deviceSettings(enterStaff):deviceSettings;
  const localHome=LOCAL_DISTRIBUTION && page==='home' && !resume && !handoff && !staffLedgerOpen;
  const canOpenSettings=localHome && !busy && !captionBusy && !closing && !submissionPending
    && !!(onStaffField || (deviceSettings && staffLedgerAvailable));
  useEffect(()=>{ if(!canOpenSettings)setSettingsOpen(false); },[canOpenSettings]);
  const entries=useRef(null);
  entries.current={onStaffField,staffLedgerClient,allowed:localHome&&!captionBusy&&!closing&&!submissionPending};
  async function prepareDevice() {
    if(!canOpenSettings || !settingsOpen || flight.current || document.hidden)return false;
    if(pendingSurvey.current || pendingPrepare.current){
      setSettingsOpen(false);setError('설문·서명 요청을 확인한 후 다시 열어 주세요.');return false;
    }
    const generation=version.current;
    try {
      if(captionReceipt)await leaveCaption();
      return mounted.current && generation===version.current && !flight.current &&
        !resumeRef.current && entries.current.allowed && !document.hidden;
    } catch {
      setSettingsOpen(false);setError('상담 대기 상태를 확인하고 다시 시도해 주세요.');return false;
    }
  }
  function openStaff(kind) {
    if(!canOpenSettings || !settingsOpen || document.hidden)return;
    setSettingsOpen(false);
    if(pendingSurvey.current || pendingPrepare.current) {
      setError('설문·서명 요청을 확인한 후 다시 열어 주세요.');
      return;
    }
    void run(async(_,current)=>{
      await leaveCaption();
      if(!current() || document.hidden || resumeRef.current || !entries.current.allowed)return;
      if(kind==='ledger') {
        if(staffLedgerAvailable && entries.current.staffLedgerClient===staffLedgerClient) {
          setSaved(null);setNotice('');setStaffLedgerOpen(true);
        }
        return;
      }
      await entries.current.onStaffField?.();
    }, '직원 확인을 시작하지 못했습니다. 다시 시도해 주세요.');
  }
  if(staffLedgerOpen&&staffLedgerAvailable)return <section className="customer-terminal-workspace" aria-label="직원 장부 작성">
    <CustomerTerminalStaffLedger client={staffLedgerClient} onClose={closeStaffLedger}/>
  </section>;
  return <section className={localHome?'customer-terminal-workspace terminal-local-home':'customer-terminal-workspace'} aria-label="고객 설문·장부·서명">
    <header className="terminal-header"><div className="terminal-brand"><img src="/assets/brand/bodyconditioner-silver.jpg" alt="Body Conditioner"/><strong>{storeName}</strong></div><div className="terminal-header-context">{localHome ? canOpenSettings && <SettingsTrigger onClick={()=>setSettingsOpen(true)}/>
        : <span>{page==='home'?'고객 확인 화면':page==='survey'?'상담 설문':'장부·서명'}</span>}{['customers','ledger'].includes(page)&&<button type="button" disabled={busy} onClick={returnHome}>처음으로</button>}</div></header>
    {error&&<p className="terminal-error" role="alert">{error}</p>}{busy&&<p role="status">매장 PC에서 확인 중…</p>}{notice&&!captionBusy&&<p className="terminal-notice" role="status">{notice}</p>}
    {localHome && <CustomerHome busy={busy} caption={caption.status} captionBusy={captionBusy}
      waiting={tabletCaptionClient&&captionReceipt} saved={saved} startSurvey={startSurvey} openLedger={openLedger}/>}
    {canOpenSettings && settingsOpen && <StaffSettings prepareDevice={prepareDevice} onClose={()=>setSettingsOpen(false)}
      onLogin={onStaffField && (()=>openStaff('login'))}
      onLedger={staffLedgerAvailable && (()=>openStaff('ledger'))}/>}
    {!LOCAL_DISTRIBUTION&&page==='home'&&<main className="terminal-home">{!caption.status.capturing&&<p className="terminal-eyebrow">상담 설문·이용 확인</p>}
      <h1 aria-live="polite">{caption.status.capturing?'상담 진행 중':captionBusy?'잠시만 기다려 주세요.':
        tabletCaptionClient&&captionReceipt?'상담 대기':'무엇을 확인할까요?'}</h1>
      {!caption.status.capturing&&<>
        <div><button className="primary-button" type="button" disabled={busy||captionBusy} onClick={startSurvey}>새 설문 시작</button><button type="button" disabled={busy||captionBusy} onClick={openLedger}>내 장부·서명 열기</button></div>
        {!captionBusy&&<><p>설문을 제출하면 매장 직원이 확인합니다.</p>
          {saved&&<small>접수 완료 · 이전 고객의 답변과 장부는 닫혔습니다.</small>}</>}
        {!busy&&!captionBusy&&!resume&&(enterStaff?<section className="terminal-staff-actions" aria-label="직원 메뉴">
          <button type="button" className="terminal-staff-field-entry" onClick={enterStaff}>
            <ClipboardText size={20} aria-hidden="true"/>직원 차팅</button>
          {settings}
        </section>:settings)}
        {staffLedgerAvailable&&<button className="terminal-staff-ledger-entry" type="button" disabled={busy||captionBusy} onClick={()=>void run(async(owned,current)=>{await leaveCaption();if(current()){setSaved(null);setNotice('');setStaffLedgerOpen(true);}})}>직원 장부 작성</button>}
      </>}</main>}
    {page==='customers'&&<main className="terminal-customers"><header><p className="terminal-eyebrow">장부·서명</p><h1>확인할 고객을 찾아 주세요</h1><p>고객을 선택하면 날짜별 이용 내역에서 바로 서명할 수 있습니다.</p></header>
      <form className="terminal-customer-search" onSubmit={searchCustomers}><label htmlFor="terminal-customer-query">이름 또는 연락처</label><div><MagnifyingGlass size={24} aria-hidden="true"/><input id="terminal-customer-query" value={query} onChange={event=>{setQuery(event.target.value);setCustomers([]);setSearched(false);}} maxLength={80} placeholder="이름 두 글자 · 연락처 네 자리 이상" autoComplete="off" disabled={busy}/><button className="primary-button" type="submit" disabled={busy}>검색</button></div>
        <label className="terminal-search-filter"><input type="checkbox" checked={unsignedOnly} disabled={busy} onChange={event=>{setUnsignedOnly(event.target.checked);setCustomers([]);setSearched(false);}}/>서명이 필요한 고객만</label></form>
      <div className="terminal-customer-results" aria-label="장부 고객 검색 결과">{customers.map(customer=><button key={customer.id} type="button" disabled={busy} onClick={()=>selectCustomer(customer)}><span><strong>{customer.name}</strong><small>{customer.phoneLabel}</small></span><span className="terminal-unsigned-count">{customer.unsignedCount>0?`미서명 ${customer.unsignedCount}건`:'이용 내역 확인'}</span><ArrowRight size={22} aria-hidden="true"/></button>)}</div>
      {searched&&!customers.length&&<p className="terminal-empty-result">{unsignedOnly?'검색한 이름·번호에 서명이 필요한 고객이 없습니다. 전체 내역은 위 선택을 해제하고 검색해 주세요.':'일치하는 고객이 없습니다. 이름이나 연락처를 다시 확인해 주세요.'}</p>}
      <p className="terminal-hint">한 번에 최대 20명을 표시합니다. 더 정확한 이름이나 연락처로 찾을 수 있습니다.</p>
    </main>}
    {page==='ledger'&&(!ledger?<div className="terminal-empty"><h1>고객 장부를 다시 열어 주세요</h1><button type="button" disabled={busy} onClick={openLedger}>고객 찾기</button></div>:<main className="terminal-ledger"><button className="terminal-customer-back" type="button" disabled={busy} onClick={changeCustomer}><ArrowLeft size={20} aria-hidden="true"/>다른 고객 찾기</button><header><div><p className="terminal-eyebrow">고객 이용 내역</p><h1>{ledger.customer.name} 고객님</h1></div><span>이용 {ledger.visitCount}회</span></header>
      <div className="terminal-money" aria-label="충전과 잔금 요약"><article><span>충전금</span><strong>{amount(ledger.creditSummary.paidTopups)}</strong></article><article><span>추가 마일리지</span><strong>{amount(ledger.creditSummary.bonusAmount)}</strong>{ledger.creditSummary.bonusPoints!==0&&<small>별도 포인트 {amount(ledger.creditSummary.bonusPoints,'점')}</small>}</article><article><span>현재 잔금</span><strong>{amount(ledger.remainingBalance)}</strong></article><article><span>미수금</span><strong>{amount(ledger.outstanding)}</strong></article></div>
      <div className="terminal-list-heading"><h2>날짜별 관리·서명</h2><label>표시<select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">전체 내역</option><option value="unsigned">서명 전</option></select></label></div>
      <p className="terminal-scroll-hint">표를 좌우로 밀어 잔금과 서명을 확인하세요.</p>
      <div className="terminal-table-scroll" role="region" aria-label="날짜별 관리·서명 표" tabIndex={0}><table><caption className="terminal-sr-only">관리 날짜·프로그램·비용·차감 후 잔금·서명</caption><thead><tr><th scope="col">방문일</th><th scope="col">관리 프로그램</th><th scope="col">관리금</th><th scope="col">차감 후 잔금</th><th scope="col">서명</th></tr></thead><tbody>{ledger.history.filter(row=>filter!=='unsigned'||row.signature?.state!=='signed').map(row=><tr key={row.id}><td>{row.date}<small>{row.sequence?`${row.sequence}회차`: '취소 내역'}</small></td><td>{row.label}</td><td>{amount(row.managementAmount)}</td><td>{amount(row.remainingAfter)}</td><td>{row.signature?.state==='signed'?<button type="button" disabled={busy} onClick={()=>void run(async(owned,current)=>{const value=await owned.readSignature({documentId:row.signature.documentId});if(current())setPrevious(value);})}>서명 완료 · 보기</button>:<button type="button" className="primary-button" disabled={busy||row.state!=='active'||!row.chargeId} onClick={()=>openSign(row)}>서명하기</button>}</td></tr>)}</tbody></table></div>
      {!ledger.history.length&&<p>저장된 관리 내역이 없습니다.</p>}{ledger.nextOffset!==null&&<button type="button" disabled={busy} onClick={loadEarlier}>이전 내역 더 보기 · {ledger.history.length}/{ledger.historyTotal}건</button>}<p className="terminal-hint">서명은 선택한 날짜의 내역을 확인하며, 추가 차감이나 결제를 하지 않습니다.</p>
      <details><summary>충전·마일리지 내역</summary>{ledger.credits.map(item=><p key={item.id}>{item.date||'날짜 확인 필요'} · 충전 {amount(item.paid,item.unit==='point'?'점':'원')} · 추가 {amount(item.bonus,item.unit==='point'?'점':'원')}</p>)}</details>
      <button type="button" disabled={busy} onClick={()=>void run(async(owned,current)=>{await owned.endCustomer();if(current()){setPage('home');setLedger(null);setPrevious(null);setHandoff(null);setSaved(null);setFilter('all');setNotice('이전 고객의 화면을 닫았습니다.');}})}>다음 고객 대기로</button></main>)}
    {['survey','signature'].includes(page)&&handoff&&<><div className="terminal-draft-actions"><button type="button" disabled={busy||submissionPending} onClick={()=>setClosing(true)}>{page==='survey'?'설문 닫기':'장부 목록으로'}</button>{submissionPending&&<small>같은 요청의 PC 저장 결과를 먼저 확인해 주세요.</small>}</div><CustomerSignatureCustomerScreen key={handoff.id} handoff={handoff} api={signatureApi} onRefresh={submittedSurvey} compactLedger={page==='signature'}/></>}
    {closing&&<ChartUtilityDialog title="작성 중인 화면을 닫을까요?" onClose={()=>setClosing(false)}><p>아직 보내지 않은 답변·서명은 비워집니다. 저장된 장부와 기존 기록은 유지합니다.</p><button type="button" onClick={()=>setClosing(false)}>계속 작성</button><button type="button" disabled={busy||submissionPending} onClick={()=>void run(async(owned,current)=>{await owned.cancelDraft({id:handoff.id,kind:handoff.document.kind});if(current()){setClosing(false);setHandoff(null);pendingPrepare.current=null;pendingSurvey.current=null;setQuery('');setCustomers([]);setSearched(false);setUnsignedOnly(true);setPage(page==='signature'?(ledger?'ledger':'customers'):'home');}})}>내용 비우고 닫기</button></ChartUtilityDialog>}
    {previous&&<ChartUtilityDialog title="저장된 확인 서명" onClose={()=>setPrevious(null)}><p>{previous.document?.ledger?.date} · {previous.document?.ledger?.label}</p><p>관리금 {amount(previous.document?.ledger?.managementAmount)} · 잔금 {amount(previous.document?.ledger?.remainingBalance)}</p>{previous.submission?.signaturePng&&<img className="terminal-saved-signature" src={previous.submission.signaturePng} alt="선택한 날짜의 저장된 서명"/>}</ChartUtilityDialog>}
  </section>;
}
