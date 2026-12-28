import {createContext, lazy, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {DeviceMobile, LockKey} from '@phosphor-icons/react';
import {createDeviceAccount, deviceAccounts, unlockDevice} from './deviceVault.js';
import './deviceAccount.css';

const Workspace=lazy(()=>import('./DeviceWorkspace.jsx'));
const messages={
  INVALID_ID:'ID는 한글·영문·숫자로 시작하는 2~32자로 입력하세요. 점, 밑줄, 붙임표도 쓸 수 있습니다.',
  INVALID_PIN:'ID와 PIN을 확인해 주세요.', PIN_LOCKED:'PIN 입력이 잠겼습니다. 잠시 뒤 다시 시도해 주세요.',
  ID_TAKEN:'이 기기에서 사용 중인 ID입니다. 다른 ID를 쓰거나 로그인하세요.',
  ACCOUNT_CHANGED:'계정 상태가 달라졌습니다. 다시 열어 주세요.',
};

// Keep the private editor mounted if the paired PC sends a new customer
// request, becomes available or updates its staff roster in the background.
const Host=createContext(null);
export function DeviceAccountHost({children}){
  const [session,start]=useState(null);
  return <Host.Provider value={{active:!!session,start}}>
    {children}
    {session && createPortal(<DeviceDialog pc={session.pc} onClose={()=>start(null)}/>,document.body)}
  </Host.Provider>;
}

export function DeviceAccountEntry({disabled=false,onChange,prepare,label='이 기기에서만 사용',pc=false}) {
  const host=useContext(Host);
  const [standalone,setOpen]=useState(false),[preparing,setPreparing]=useState(false);
  const change=useRef(onChange), alive=useRef(false), gate=useRef(false);
  const open=host?host.active:standalone;
  change.current=onChange;
  useLayoutEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  useEffect(()=>{
    if (!open) return;
    change.current?.(true);
    return ()=>change.current?.(false);
  },[open]);
  async function enter(){
    if(gate.current||disabled||open||document.hidden)return;
    gate.current=true;setPreparing(true);
    try {
      if(prepare && !await prepare())return;
      if(!alive.current||document.hidden)return;
      if(host)host.start({pc});else setOpen(true);
    } finally {gate.current=false;if(alive.current)setPreparing(false);}
  }
  return <>
    <button type="button" className="device-entry" disabled={disabled||preparing} onClick={enter}>
      <DeviceMobile size={20} aria-hidden="true"/>{preparing?'준비 중…':label}
    </button>
    {!host && standalone && createPortal(<DeviceDialog pc={pc} onClose={()=>setOpen(false)}/>,document.body)}
  </>;
}

function DeviceDialog({onClose,pc}) {
  const dialog=useRef(null), current=useRef(null), generation=useRef(0);
  const [vault,setVault]=useState(null), [notice,tell]=useState('');
  const [aliases,setAliases]=useState(null), [creating,setCreating]=useState(false);
  const [id,setId]=useState(''), [pin,setPin]=useState(''), [repeat,setRepeat]=useState('');
  const [busy,setBusy]=useState(false), running=useRef(false);
  const clear=()=>{setPin('');setRepeat('');tell('');};
  function switchPage(value){if(running.current)return;clear();setId('');setCreating(value);}
  function end(note='') {
    generation.current++;
    current.current?.close();current.current=null;
    running.current=false;setBusy(false);setVault(null);clear();setId('');setCreating(false);tell(note);
  }
  useEffect(()=>{
    const host=dialog.current;
    let alive=true;
    host.showModal();
    deviceAccounts().then(rows=>{if(alive){setAliases(rows);setCreating(!rows.length);}})
      .catch(()=>{if(alive)tell('저장소를 열지 못했습니다. 기기 저장 공간과 앱 권한을 확인해 주세요.');});
    let timeout;
    const hide=()=>end('화면을 잠갔습니다. 이 기기의 ID와 PIN으로 다시 시작하세요.');
    const touch=()=>{clearTimeout(timeout);timeout=setTimeout(hide,600000);};
    const hidden=()=>{if(document.hidden)hide();};
    const events=['pointerdown','input','keydown','scroll'];
    for(const e of events)host.addEventListener(e,touch,true);
    window.addEventListener('pagehide',hide);
    document.addEventListener('visibilitychange',hidden);
    touch();
    return ()=>{
      alive=false; generation.current++;
      clearTimeout(timeout);
      current.current?.close();
      for(const e of events)host.removeEventListener(e,touch,true);
      document.removeEventListener('visibilitychange',hidden);
      window.removeEventListener('pagehide',hide);
      host.close();
    };
  },[]);
  async function enter(e){
    e.preventDefault();
    if(running.current || document.hidden || !id.trim() || pin.length!==6) return;
    if(creating && pin!==repeat){tell('두 PIN이 다릅니다.');return;}
    const ticket=++generation.current;
    const active=()=>generation.current===ticket && !document.hidden;
    running.current=true;setBusy(true);clear();
    try {
      if(creating){
        const alias=await createDeviceAccount(id,pin);
        if(!active())return;
        setAliases(prev=>[...new Set([...(prev||[]),alias])]); setId(alias);
        setCreating(false);tell('기기 전용 계정을 만들었습니다. 방금 정한 PIN으로 시작하세요.');
      } else {
        const session=await unlockDevice(id,pin);
        if(!active()){session.close();return;}
        current.current=session;setVault(session);
      }
    } catch(error) {
      if(active()){
        tell(messages[error.code]||'기기 저장소에 접근할 수 없습니다. 기존 기록은 지우지 말고 저장 공간을 확인하세요.');
        if(error.code==='ID_TAKEN')setAliases(await deviceAccounts().catch(()=>[]));
      }
    } finally {if(active()){running.current=false;setBusy(false);}}
  }
  return <dialog ref={dialog} className="dv-shell" aria-label="기기 전용 계정" onCancel={event=>{
    event.preventDefault();
    if(!current.current&&!running.current)onClose();
  }} onKeyDown={event=>event.stopPropagation()}>
    {vault ? <Suspense fallback={<p role="status">이 기기의 자료를 여는 중…</p>}>
      <Workspace vault={vault} end={end}/>
    </Suspense> : <div className="dv-landing">
      <div className="dv-card">
        <div className="dv-row"><strong className="dv-badge">이 기기에만 저장</strong>
          <button type="button" disabled={busy} onClick={onClose}>돌아가기</button></div>
        <h1>{creating?'기기 전용 회원가입':'기기 전용 로그인'}</h1>
        <p>이 계정의 고객·차트·설문·장부는 이 기기에만 보관합니다. 매장 PC나 다른 기기에 전송하지 않습니다.</p>
        {creating && <p className="dv-warning">PIN을 잊거나 앱 데이터를 지우면 기록을 복구할 수 없습니다. 기기를 바꿔도 자동으로 옮겨지지 않습니다.</p>}
        {aliases===null && !notice && <p role="status">계정 확인 중…</p>}
        {aliases!==null && <form onSubmit={enter} autoComplete="off">
          {creating ? <label>새 ID<input autoFocus maxLength={32} autoCapitalize="none" spellCheck={false} value={id} required disabled={busy}
            placeholder="한글·영문·숫자 2~32자" onChange={e=>setId(e.target.value)}/></label>
            : <label>기기 ID<select required disabled={busy} value={id} onChange={e=>{setId(e.target.value);clear();}}>
                <option value="">본인을 선택하세요</option>{aliases.map(a=><option key={a}>{a}</option>)}
              </select></label>}
          <label>PIN 6자리<input type="password" required inputMode="numeric" autoComplete="off" maxLength={6} disabled={busy} value={pin}
            onChange={e=>setPin(e.target.value.replace(/\D/g,'').slice(0,6))}/></label>
          {creating && <label>PIN 다시 입력<input type="password" required inputMode="numeric" autoComplete="new-password" disabled={busy} maxLength={6}
            value={repeat} onChange={e=>setRepeat(e.target.value.replace(/\D/g,'').slice(0,6))}/></label>}
          <button className="dv-primary" type="submit" disabled={busy||!id.trim()||pin.length!==6||(creating&&repeat.length!==6)}>
            <LockKey size={18} aria-hidden="true"/>{busy?'확인 중…':creating?'계정 만들기':'업무 시작'}</button>
        </form>}
        {notice && <p role="status" className="dv-warning">{notice}</p>}
        {aliases!==null && (!creating||aliases.length>0) && <button type="button" disabled={busy} onClick={()=>switchPage(!creating)}>
          {creating?'기존 기기 계정으로 로그인':'기기 전용 회원가입'}</button>}
        <small>매장 연동 직원 ID는 {pc?'원장이 로그인 후 설정 → 직원·권한에서 만듭니다.':'매장 PC에서 원장이 만듭니다.'}</small>
      </div>
    </div>}
  </dialog>;
}
