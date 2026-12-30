import {useEffect, useRef, useState} from 'react';
import {liveCaptionClient} from './native/liveCaptionClient.js';
import {openPcApi} from './pcApiVault.js';
import {PcApiReview, price} from './charting/PcApiReview.jsx';

const links={
  keys:'https://platform.openai.com/api-keys',
  billing:'https://platform.openai.com/settings/organization/billing/overview',
  usage:'https://platform.openai.com/usage',
  guide:'https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform',
};
function Official({topic,children}) {
  const [fallback,setFallback]=useState(false);
  return <><button type="button" onClick={async()=>{
    try {
      const {invoke}=await import('@tauri-apps/api/core');
      await invoke('desktop_api_help',{topic});
    }catch{setFallback(true);}
  }}>{children} ↗</button>{fallback && <p>브라우저에서 이 주소를 여세요. <code>{links[topic]}</code></p>}</>;
}

export function PcKeyHelp(){
  return <details className="pc-api-guide">
    <summary>처음 사용하시나요? 화면으로 보는 API 키 발급 방법</summary>
    <ol>
      <li><strong>OpenAI 개발자 플랫폼에 로그인하세요.</strong> 사용할 프로젝트를 선택합니다. ChatGPT 구독과 API 이용료는 별도로 관리됩니다.
        <div className="pc-api-actions"><Official topic="keys">API 키 페이지 열기</Official><Official topic="billing">결제 설정 확인</Official></div>
      </li>
      <li><strong>오른쪽 위의 Create new secret key를 누르세요.</strong>
        <img alt="API Keys 화면 오른쪽 위의 Create new secret key 버튼" src="/help/pc-api/create.png" />
        차팅 전용 이름을 정하고 키를 만드세요. 프로젝트에 실시간 받아쓰기와 Responses 쓰기 권한이 필요합니다. 읽기 전용 키는 작동하지 않습니다.
        OpenAI의 프로젝트 예산 알림만으로는 사용이 중단되지 않습니다. 이 PC의 사용 한도도 지정하세요.</li>
      <li><strong>생성 직후 Copy를 눌러 이 화면의 API 키 칸에 붙여 넣으세요.</strong>
        <img loading="lazy" alt="OpenAI 공식 예시의 Save your key 화면과 Copy 버튼" src="/help/pc-api/copy.png" />
        위 그림은 예시입니다. 새 키 전체는 생성할 때만 보입니다. 이메일이나 채팅으로 보내지 마세요. 잃어버리면 기존 키를 폐기하고 새로 발급하세요.</li>
      <li><strong>보관 비밀번호를 정해 암호화 저장을 누르세요.</strong> 비밀번호를 잊으면 기존 키를 열거나 교체할 수 없습니다. 월 한도를 설정하고 가상 상담으로 먼저 확인하세요.</li>
      <li>실제 사용은 차팅에서 저장한 방문을 열고 마이크 버튼을 누르세요. 이번 녹음에서 사용할 기능과 동의 여부를 확인한 뒤 시작합니다.</li>
    </ol>
    <small>화면 출처 · OpenAI Help Center, Managing projects in the API platform. 계정 권한에 따라 화면이 다를 수 있습니다.</small>
    <div className="pc-api-actions"><Official topic="guide">OpenAI 원문 보기</Official><Official topic="usage">실제 사용량 확인</Official></div>
  </details>;
}

export function PcApiControls({actor, revision, client=liveCaptionClient}){
  const [budget,setBudget]=useState(null), [amount,setAmount]=useState('');
  const [error,setError]=useState(''), [notice,setNotice]=useState('');
  const [allowed,setAllowed]=useState(false), [demo,setDemo]=useState(''), [running,setRunning]=useState(false);
  const [busy,setBusy]=useState(false);
  const secret=useRef(null), pending=useRef(null);
  useEffect(()=>{
    let live=true;
    client.desk({action:'api-status'}).then(state=>{
      if(!live || !Number.isFinite(state?.ceiling))return;
      setBudget(state);setAmount(String(state.ceiling/1e6));
    }).catch(()=>{if(live)setError('PC 연결을 확인하고 API 키 탭을 다시 여세요.');});
    const clear=()=>{if(document.hidden && secret.current)secret.current.value='';};
    document.addEventListener('visibilitychange',clear);
    return ()=>{live=false;pending.current?.abort();document.removeEventListener('visibilitychange',clear);};
  },[client,actor.id,actor.storeId]);
  async function change(){
    if(busy || !budget)return;
    if(!/^\d{1,6}(?:\.\d{1,2})?$/.test(amount)||Number(amount)>100000){
      setError('월 한도를 0~100000달러 사이, 소수 둘째 자리까지 입력하세요.');return;
    }
    setBusy(true);setNotice('');setError('');
    try{
      const state=await client.desk({action:'api-budget',cents:Math.round(Number(amount)*100),revision:budget.rev});
      setBudget(state);setNotice('월 한도를 저장했습니다. 이전 사용액은 유지됩니다.');
    }catch{setError('한도를 저장하지 못했습니다. 다른 창에서 변경했다면 탭을 다시 여세요.');}
    finally{setBusy(false);}
  }
  async function start(){
    if(!allowed || pending.current || !secret.current?.value || running || busy)return;
    const run=new AbortController();
    pending.current=run;setBusy(true);setError('');setNotice('');
    const password=secret.current.value;
    secret.current.value='';
    try{
      const result=await openPcApi(actor,password,client,{action:'api-demo'},true,run.signal);
      if(!run.signal.aborted){setRunning(true);setDemo(result.id);setAllowed(false);}
    }catch(e){setError(e.message==='locked'?'보관 비밀번호를 확인하세요.':'검수 시작을 확인하지 못했습니다. PC 연결과 월 한도를 확인하세요.');}
    finally{pending.current=null;setBusy(false);}
  }
  const available=budget && budget.ceiling>budget.used && budget.demo<budget.demoLimit;
  return <div className="pc-api-controls">
    <h3>월 사용 한도</h3>
    {budget && <>
      <div className="pc-api-money"><strong>{budget.month} · {price(budget.used)} 사용</strong>
        <span>잔여 {price(Math.max(0,budget.ceiling-budget.used))}</span>
        <meter aria-label="이번 달 누적 사용액" value={budget.used} min="0" max={budget.ceiling||1} />
      </div>
      <div className="pc-api-actions">
        <label>한도 (미국 달러) <input type="number" min="0" max="100000" step="0.01" value={amount} onChange={event=>setAmount(event.target.value)}/></label>
        <button disabled={busy} type="button" onClick={change}>월 한도 저장</button>
      </div>
      <p>매월 1일 한국 시간에 사용액을 새로 계산합니다. 0달러면 API만 중지합니다. 키를 바꿔도 이 PC의 같은 업무 공간에서는 한도를 공유합니다.</p>
      <p>실시간 음성은 분당 약 $0.017이며 차팅 보조 비용이 별도로 더해집니다. 전송 전 예약액과 응답 미확인분을 포함한 추정치입니다. 다른 기기의 사용량, 세금과 OpenAI 청구액은 반영되지 않습니다.</p>
    </>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {revision && budget && <>
      <h3>가상 상담으로 연결 확인</h3>
      <p>마이크와 실제 고객 자료를 쓰지 않습니다. 내장된 한국어 음성 약 11초를 OpenAI에 보내 자막과 질문, 관리 방향을 확인합니다. 가상 검수 전체 상한 $2 중 {price(budget.demo)} 사용.</p>
      {!running && <>
        <label><input type="checkbox" disabled={!available} checked={allowed} onChange={e=>setAllowed(e.target.checked)} /> 가상 음성·자막 전송과 API 이용료를 확인했습니다.</label>
        <label>검수용 보관 비밀번호<input type="password" ref={secret} autoComplete="new-password" disabled={!allowed || !available || busy}/></label>
        <button className="pc-api-go" disabled={!available || !allowed || busy} type="button" onClick={start}>가상 상담 검수 시작</button>
        {!available && <p>저장된 월 한도와 남은 검수 금액을 확인하세요.</p>}
      </>}
      {demo && <PcApiReview key={demo} id={demo} demo client={client} onDone={result=>{setRunning(false);setBudget(result.usage);}}/>}
    </>}
  </div>;
}
