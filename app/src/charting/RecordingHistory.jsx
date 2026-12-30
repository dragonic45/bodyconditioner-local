import {useEffect,useMemo,useRef,useState} from 'react';
import {ClockCounterClockwise, Scissors, ArrowLeft} from '@phosphor-icons/react';
import {openPcApi} from '../pcApiVault.js';
import {PcApiReview} from './PcApiReview.jsx';
import './recordingHistory.css';

function clock(ms){
  const seconds=Math.floor(ms/1000);
  const p=n=>String(n).padStart(2,'0');
  const fraction=ms%1000?'.'+String(ms%1000).padStart(3,'0').replace(/0+$/,''):'';
  return [p(Math.floor(seconds/3600)),p(Math.floor(seconds/60)%60),p(seconds%60)].join(':')+fraction;
}
function millis(value){
  const parts=/^(?:(\d{1,3}):)?([0-5]?\d):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(value.trim());
  return parts?((Number(parts[1]||0)*60+Number(parts[2]))*60+Number(parts[3]))*1000+Number((parts[4]||'').padEnd(3,'0')):NaN;
}
const when=value=>new Date(value).toLocaleString('ko-KR',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const waiting=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const errors={budget:'월 사용 한도에 도달했습니다.',auth:'키와 모델 권한을 확인해 주세요.',quota:'API 이용 한도를 확인해 주세요.',
  empty:'확인할 수 있는 발언이 없습니다.',storage:'보관 상태를 확인해 주세요.',cancelled:'작업을 중단했습니다.',advice:'자막을 받았지만 요약을 완료하지 못했습니다.'};
const titles={live:'실시간 자막',file:'다시 만든 자막·요약',note:'수정본'};
const label=v=>titles[v.kind]+' · '+when(v.at)+(v.state==='done'?'':v.state==='running'?' · 처리 중':' · 일부만 보관');

export function RecordingHistory({client,actor,customerId,visitId,visits=[],apiReady,onUse,blocked,onClose,onDirty,visible}){
  const [which,setWhich]=useState(visitId||visits[0]?.id||'');
  const [items,setItems]=useState(null);
  const [chosen,setChosen]=useState('');
  const [version,setVersion]=useState('');
  const [revision,setRevision]=useState(0);
  const [error,setError]=useState('');
  const [unkept,setUnkept]=useState(false);
  const [discard,setDiscard]=useState(false);
  const [processing,setProcessing]=useState(false);
  const scope=useMemo(()=>({customerId,visitId:which,recordingId:chosen}),[customerId,which,chosen]);
  const reload=()=>setRevision(n=>n+1);
  const record=items?.find(item=>item.recordingId===chosen);
  const dirty=unkept||processing;
  useEffect(()=>{onDirty(dirty);return ()=>onDirty(false);},[dirty,onDirty]);
  useEffect(()=>{
    if(!which)return;
    let live=true;
    client.desk({action:'history-list',customerId,visitId:which}).then(result=>{
      if(!live)return;
      setItems(result.items);setError('');
    }).catch(()=>{if(live)setError('보관함을 열지 못했습니다. 이 방문과 원장 로그인을 확인해 주세요.');});
    return ()=>{live=false;};
  },[client,which,customerId,revision]);
  function back(force=false){
    if(processing)return;
    if(unkept && !force){setDiscard(true);return;}
    setUnkept(false);setDiscard(false);
    if(version){setVersion('');reload();}
    else if(chosen){setChosen('');reload();}
    else onClose();
  }
  const options=visits.filter(v=>v?.id && !v.deletedAt && v.visitedAt);
  return <section className="rh" aria-label="이전 녹음" onKeyDown={e=>{
      if(e.key==='s' && (e.ctrlKey||e.metaKey)){e.preventDefault();e.stopPropagation();}
    }}>
    <header><strong>이전 녹음</strong><button type="button" disabled={processing} onClick={()=>back()}>
      <ArrowLeft aria-hidden="true" size={16}/>{version?'녹음 보기':chosen?'목록':'상담 녹음으로'}</button></header>
    {!chosen && options.length>0 && <label>방문 선택<select aria-label="방문 선택" value={which} onChange={event=>{
      setItems(null);setError('');setWhich(event.target.value);
    }}>{!options.some(v=>v.id===which) && <option value={which}>현재 방문</option>}
      {options.map(v=><option key={v.id} value={v.id}>{when(v.visitedAt)}{v.id===visitId?' · 현재 방문':''}</option>)}
    </select></label>}
    {error && <p role="alert">{error} <button type="button" onClick={reload}>다시 확인</button></p>}
    {!which?<p>먼저 저장된 방문을 선택하세요.</p>:!items&&!error?<p role="status">보관함 확인 중…</p>:!chosen && <>
      {items?.length===0 && <p>이 방문에 보관한 녹음이 없습니다. 다른 방문 날짜도 확인해 보세요.</p>}
      {items?.map(r=><button className="rh-item" key={r.recordingId} disabled={!r.available} type="button" onClick={()=>setChosen(r.recordingId)}>
        <strong>{when(r.at)} · {clock(r.durationMs)}</strong>
        <span>{r.state==='interrupted'?'중단된 녹음 · ':''}{!r.available?'원음 일부 없음':r.versions.length?'보관본 '+r.versions.length+'개':'원음만 보관'} · 열기</span></button>)}
      <button type="button" onClick={reload}>목록 새로고침</button>
    </>}
    {record && <>
      <p className="rh-date">{when(record.at)} 녹음 · {clock(record.durationMs)}</p>
      {which!==visitId && <p>다른 방문의 녹음입니다. 차트에 옮길 때는 해당 방문에서 여세요.</p>}
      {discard && <div className="rh-warn" role="alert">저장하지 않은 수정 내용을 닫을까요?
        <button type="button" onClick={()=>setDiscard(false)}>계속 수정</button>
        <button type="button" onClick={()=>back(true)}>저장하지 않고 닫기</button></div>}
      {version ? <PcApiReview key={version} client={client} id={version} stopped
        archive={{scope,read:true,saved:reload}} onEdited={setUnkept}
        onUse={which===visitId && onUse ? (text,id)=>onUse(text,{customerId,visitId:which},id) : null}
        blocked={blocked} onDismiss={()=>back()}/> : <>
        {!!record.versions.length && <div className="rh-versions"><strong>자막과 수정본</strong>
          {record.versions.map(v=><button type="button" key={v.id} onClick={()=>setVersion(v.id)}
            disabled={processing || v.state==='running'}>{label(v)}</button>)}</div>}
        {!record.versions.length && <p>저장된 자막이 없습니다. 아래에서 원음을 고르면 자막과 요약을 새로 만들 수 있습니다.</p>}
        <RangeEditor key={chosen} {...{actor,client,scope,record,apiReady,blocked,visible,processing,setProcessing,reload}}/>
      </>}
    </>}
  </section>;
}

function RangeEditor({actor,client,scope,record,apiReady,blocked,visible,processing,setProcessing,reload}){
  const [from,setFrom]=useState('00:00:00');
  const [to,setTo]=useState(clock(record.durationMs));
  const [trim,setTrim]=useState(true);
  const [plan,setPlan]=useState(null);
  const [chosen,setChosen]=useState([]);
  const [consent,setConsent]=useState(false);
  const [message,setMessage]=useState('');
  const [issue,setIssue]=useState('');
  const [progress,setProgress]=useState(0);
  const attempt=useRef(null), password=useRef(null);
  const total=plan?chosen.reduce((sum,i)=>sum+(plan.ranges[i][1]-plan.ranges[i][0]),0):0;
  function clearConsent(){
    setConsent(false);
    if(password.current)password.current.value='';
  }
  function reset(){
    clearConsent();setPlan(null);setChosen([]);setIssue('');setMessage('');
  }
  function stop(){
    const attemptNow=attempt.current;
    if(!attemptNow)return;
    attemptNow.controller.abort();
    if(attemptNow.id)void client.desk({action:'history-cancel',...scope,id:attemptNow.id}).catch(()=>{});
  }
  useEffect(()=>()=>{stop();attempt.current=null;},[client,scope]);
  useEffect(()=>{if(!visible){clearConsent();stop();}},[visible]);
  async function work(upload){
    if(attempt.current||blocked||!visible)return;
    if(upload && consent && !password.current?.value){setIssue('보관 비밀번호를 입력하세요.');return;}
    const a=millis(from),b=millis(to);
    if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<0||b>record.durationMs||a>=b){
      setIssue('시작과 끝을 녹음 길이 안에서 시:분:초로 입력해 주세요.');return;
    }
    if(upload && (!apiReady||!consent||!plan||!chosen.length||!password.current?.value))return;
    const current=attempt.current={controller:new AbortController(),id:upload?plan.id:''};
    setProcessing(true);setIssue('');setProgress(0);
    setMessage(upload?'선택한 구간 처리 중…':'이 PC에서 구간 확인 중…');
    const pass=password.current?.value;
    clearConsent();
    try{
      if(upload){
        await openPcApi(actor,pass,client,{action:'history-start',...scope,id:plan.id,selected:chosen},true,current.controller.signal);
      }else{
        setPlan(null);setChosen([]);
        current.id=(await client.desk({action:'history-scan',...scope,from:a,to:b,trim})).id;
      }
      if(current.controller.signal.aborted)await client.desk({action:'history-cancel',...scope,id:current.id});
      while(current===attempt.current){
        const state=await client.desk({action:'history-status',...scope,id:current.id});
        if(attempt.current!==current)return;
        if(state.state==='running'){
          setProgress(Math.min(99,Math.floor(100*state.processed/state.total)));
          await waiting(450);continue;
        }
        if(state.state==='ready'){
          setPlan(state);setChosen([]);
          setMessage(state.ranges.length?'':'소리가 충분히 큰 구간이 없습니다. 공백 제외를 끄고 필요한 시간만 직접 고를 수 있습니다.');
        }else{
          reset();
          if(state.state==='done')setMessage('처리가 끝났습니다. 위에서 새 자막과 요약을 열어 보세요.');
          else setIssue((errors[state.issue]||'작업을 마치지 못했습니다.')+(upload?' 보관된 결과를 먼저 확인하세요. 자동 재전송하지 않습니다.':''));
          reload();
        }
        return;
      }
    }catch(e){
      if(attempt.current!==current)return;
      setMessage('');
      if(upload){
        if(e?.message==='locked')setIssue('보관 비밀번호를 확인해 주세요. 전송하지 않았습니다.');
        else{stop();setPlan(null);setChosen([]);setIssue('처리 여부를 확인하지 못했습니다. 중단을 요청했습니다. 새로 보내기 전에 월 한도와 보관함 목록을 확인해 주세요.');reload();}
      }else setIssue('구간을 확인하지 못했습니다. 방문과 원음 보관 상태를 확인하세요.');
    }finally{
      if(attempt.current===current){attempt.current=null;setProcessing(false);}
    }
  }
  const unavailable=blocked||processing;
  return <div className="rh-editor">
    <strong><Scissors size={18} aria-hidden="true"/>원음에서 구간 고르기</strong>
    <p>원음은 그대로 둡니다. 시작과 끝을 시:분:초로 입력하세요.</p>
    <div className="rh-grid">
      <label>시작<input type="text" disabled={unavailable} value={from} onChange={e=>{reset();setFrom(e.target.value);}}/></label>
      <label>끝<input type="text" disabled={unavailable} value={to} onChange={e=>{reset();setTo(e.target.value);}}/></label>
    </div>
    <label><input type="checkbox" checked={trim} disabled={unavailable} onChange={e=>{reset();setTrim(e.target.checked);}}/> 10초 이상 작은 소리 구간 빼기</label>
    <small>말소리 앞뒤는 0.5초씩 남깁니다. 음악이 남거나 작은 목소리가 빠질 수 있어요.</small>
    <button type="button" onClick={()=>work(false)} disabled={unavailable}><ClockCounterClockwise size={17} aria-hidden="true"/> PC에서 구간 확인</button>
    {plan?.ranges.length>0 && <>
      <div className="rh-summary"><strong>선택 {clock(total)}</strong><span>원본 {clock(record.durationMs)}</span></div>
      <strong>보낼 구간 {chosen.length} / {plan.ranges.length}</strong>
      <div className="rh-actions">
        <button type="button" disabled={unavailable} onClick={()=>{clearConsent();setChosen(plan.ranges.map((_,i)=>i));}}>모두 선택</button>
        <button type="button" disabled={unavailable} onClick={()=>{clearConsent();setChosen([]);}}>선택 해제</button>
      </div>
      <div className="rh-list">{plan.ranges.map(([s,e],i)=><label key={s}>
        <input type="checkbox" checked={chosen.includes(i)} disabled={unavailable} onChange={ev=>{
          clearConsent();
          setChosen(ev.target.checked?[...chosen,i].sort((x,y)=>x-y):chosen.filter(n=>n!==i));
        }}/> {clock(s)} – {clock(e)}</label>)}</div>
      {apiReady?<div className="rh-send">
        <p>선택한 원음과 해당 자막을 OpenAI에 보내며 월 한도에서 비용이 발생합니다. 자막과 요약은 이 PC에 보관합니다.</p>
        {total>0 && <small>음성 처리 예상 약 {(total/60000*0.0045).toFixed(4)}달러 · 요약 비용과 구간별 초 단위 올림 별도</small>}
        <label><input type="checkbox" checked={consent} disabled={unavailable||!chosen.length} onChange={e=>{clearConsent();setConsent(e.target.checked);}}/> 선택 구간의 외부 전송 동의와 비용을 확인했습니다.</label>
        {consent && <label>보관 비밀번호<input type="password" ref={password} autoComplete="new-password" disabled={unavailable}/></label>}
        <button type="button" className="dc-primary" disabled={!consent||!chosen.length||unavailable} onClick={()=>work(true)}>선택 구간으로 자막·요약 만들기</button>
      </div>:<p role="status">자막을 만들려면 원장 계정에서 설정 → API 키를 준비하세요.</p>}
    </>}
    {message && <p role="status">{message}</p>}
    {processing && <><progress aria-label="처리 진행률" value={progress} max="100"/><button type="button" onClick={stop}>작업 중단</button></>}
    {issue && <p role="alert">{issue}</p>}
  </div>;
}
