import {useEffect, useRef, useState} from 'react';
import './pcApiReview.css';

export const price = micros => '$'+(micros/1e6).toFixed(4);
const clock = ms => Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0');
const messages={
  auth:'키와 모델 권한을 OpenAI에서 확인해 주세요.',
  budget:'설정한 누적 한도에 도달했거나 다음 처리 비용이 남은 한도를 넘습니다.',
  quota:'OpenAI 요청 한도 또는 결제 상태를 확인해 주세요.',
  slow:'응답이 지연돼 자동 전송을 중단했습니다. 마지막 자막이 누락됐을 수 있습니다.',
  denied:'직원 세션이 변경돼 전송을 중단했습니다.',
  empty:'확인된 발언이 없습니다.',
  cancelled:'API 전송을 중단했습니다.',
  advice:'차팅 제안을 확인할 수 없습니다. 직접 작성해 주세요.',
  failed:'처리가 끊겼습니다. 받은 자막까지만 보관했습니다.',
  interrupted:'처리가 끝나기 전에 중단됐습니다. 보관된 부분을 확인하세요.',
  connection:'OpenAI 연결이 끊겼습니다. 인터넷, 키, 모델 사용 권한을 확인하세요.',
};

export function PcApiReview({client, id, demo=false, stopped, onUse, blocked, onDone, onDismiss, archive, onEdited}) {
  const [data,setData]=useState({rows:[],checkpoints:[]});
  // Keep edits local to this review and its chosen boundary. Restoring the
  // full range can never silently carry later text into a shorter draft.
  const [cutoff,setCutoff]=useState(0);
  const [drafts,setDrafts]=useState({});
  const draft=drafts[cutoff] ?? '';
  function setDraft(text){
    setDrafts(previous=>({...previous,[cutoff]:text}));
    setChecked(false);
  }
  const [checked,setChecked]=useState(false);
  const [saved,setSaved]=useState('');
  const noteAttempt=useRef(null);
  const restored=useRef(false);
  function change(value){
    onEdited?.(value);
    if(value)setSaved('');
  }
  const [inserted,setInserted]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const cursor=useRef(0), checkpoint=useRef(0), end=useRef(onDone), pending=useRef(false);
  const [retry,setRetry]=useState(0);
  end.current=onDone;
  const method=demo?'api-demo-':'api-';
  useEffect(()=>{
    let disposed=false,timer;
    async function read(){
      try{
        const result=await client.desk({...(archive?.read ? archive.scope : {}),action:archive?.read?'history-read':method+'read',id,since:cursor.current,
          ...(!demo ? {afterCheckpoint:checkpoint.current} : {})});
        if(disposed)return;
        cursor.current=Math.max(cursor.current,...result.rows.map(x=>x.id));
        const points=result.checkpoints ?? [];
        checkpoint.current=Math.max(checkpoint.current,...points.map(x=>x.through));
        const more=cursor.current<result.last || checkpoint.current<(result.lastCheckpoint??0);
        const done=result.closed && !more;
        setData(prev=>({...result,closed:done,
          checkpoints:points.length ? [...new Map([...prev.checkpoints,...points].map(x=>[x.through,x])).values()] : prev.checkpoints,
          rows:result.rows.length ? [...new Map([...prev.rows,...result.rows].map(x=>[x.id,x])).values()] : prev.rows}));
        if(done){
          if(archive?.read && !restored.current && result.draft){
            restored.current=true;
            setCutoff(result.cutoff||0);setDrafts({[result.cutoff||0]:result.draft});
          }
          end.current?.(result);return;
        }
        timer=setTimeout(read,more?20:380);
      }catch{if(!disposed)setError('결과를 읽지 못했습니다. 같은 요청을 다시 확인하세요.');}
    }
    void read();
    return ()=>{disposed=true;clearTimeout(timer);};
  },[id,client,method,retry,demo,archive?.read,archive?.scope]);
  async function saveCopy(){
    if(!draft.trim() || busy || pending.current || blocked || !data.closed || !stopped || !archive)return;
    pending.current=true;setBusy(true);setError('');
    const previous=noteAttempt.current;
    const req=previous && previous.text===draft && previous.cutoff===cutoff ? previous :
      {action:'history-save',...archive.scope,id:crypto.randomUUID(),source:id,cutoff,text:draft};
    noteAttempt.current=req;
    try{
      const reply=await client.desk(req);
      if(reply.id!==req.id)throw Error();
      change(false);setSaved('수정본을 이 방문에 따로 저장했습니다.');archive.saved?.();
    }catch{setError('저장 여부를 확인하지 못했습니다. 내용이 같으면 같은 요청으로 다시 저장할 수 있습니다.');}
    finally{pending.current=false;setBusy(false);}
  }
  async function stop(){
    try {await client.desk({action:method+'stop',id,since:cursor.current}); setRetry(n=>n+1);}
    catch {setError('중단 여부를 확인하지 못했습니다. 같은 요청을 다시 확인하세요.');}
  }
  async function put(){
    if(!draft.trim() || !checked || pending.current || blocked || !stopped || !data.closed)return;
    pending.current=true;setBusy(true);
    try{
      if(await onUse(draft.trim(),id)===false)throw Error();
      change(false);
      setInserted(true);
    }catch{setError('초안을 열지 못했습니다. 현재 방문과 저장 상태를 확인하세요.');}
    finally {setBusy(false);pending.current=false;}
  }
  const review=!demo && data.closed && stopped;
  const selectable=review && !inserted && data.rows.some(row=>row.text && !row.held);
  function chooseEnd(value){
    if(!selectable || busy || pending.current)return;
    setChecked(false);
    setSaved('');
    setCutoff(value);
  }
  const included=cutoff ? data.rows.filter(row=>row.id<=cutoff) : data.rows;
  // Citations may mention an early sentence even when the prompt included
  // later remarks. Always filter by the actual last input of the request.
  const point=cutoff ? data.checkpoints.findLast(p=>p.through<=cutoff) : data.checkpoints.at(-1);
  const tip=cutoff ? point?.tip : data.tip;
  const extra=cutoff ? included.filter(row=>row.id>(point?.through??0) && !row.held && row.text) : [];
  const groups=data.grouped ? data.checkpoints.filter(c=>!cutoff||c.through<=cutoff) : [];
  const lineFor=c=>'상담 요점\n'+c.summary+'\n\n관리 방향 제안\n'+c.direction;
  const tipText=data.grouped ? groups.map(c=>lineFor(c.tip)).join('\n\n') : tip ? lineFor(tip) : '';
  const excerpt=extra.length ? '추가 발언 원문 · 화자 확인 필요\n'+extra.map(row=>'#'+row.id+' '+row.text).join('\n') : '';
  const proposal=[tipText,excerpt].filter(Boolean).join('\n\n');
  return <section className="pc-api-review" aria-label={demo?'가상 상담 결과':'상담 자막과 차팅 보조'}>
    <header><strong>{archive?.read ? data.closed?'보관한 상담':'상담 불러오는 중' : data.closed ? (data.issue?'전송 종료':'처리 완료') : data.ending?'마지막 발언 확인 중':'OpenAI 실시간 자막'}</strong>
      <small>{clock(data.sentMs||0)} · {data.rows.length}개 {data.grouped?'구간':'발언'}</small>
      {!data.closed && !archive?.read && <button type="button" onClick={stop}>API 중단</button>}
    </header>
    {demo && data.closed && !data.issue && <p>{Number.isFinite(data.firstLiveMs)
      ? '음성 전송 중 첫 임시 자막 확인 · '+(data.firstLiveMs/1000).toFixed(1)+'초 지점'
      : '전송 중 임시 자막을 확인하지 못했습니다.'}</p>}
    {error && <p role="alert">{error} <button type="button" onClick={()=>{setError('');setRetry(n=>n+1);}}>다시 확인</button></p>}
    {data.archiveFailed && <p role="alert">자막을 보관하지 못했습니다. 검토를 닫기 전에 필요한 내용을 차트 초안에 남기세요.</p>}
    {data.archived && <small>이 방문의 이전 녹음에 자막을 보관했습니다.</small>}
    {(data.issue || data.adviceIssue) && <p role="alert">{messages[data.issue||data.adviceIssue] || '응답 형식을 확인할 수 없습니다.'} {!demo && !stopped && '원음 녹음은 별도로 계속됩니다.'}</p>}
    {selectable && <div className="pc-api-range">
      <strong>{data.grouped?'요약할 마지막 구간':'요약할 마지막 발언'}</strong>
      <p>{data.grouped?'원본 시각 기준으로 표시합니다. 더 짧게 자르려면 녹음 보기에서 시작과 끝을 지정하세요.':'마지막 발언에서 ‘여기까지’를 누르세요. 원음은 그대로 두고, 자막을 다시 전송하지 않습니다.'}</p>
      {cutoff>0 && <div className="pc-api-cut"><strong role="status">#{cutoff}까지 · 이후 {data.rows.length-included.length}개 제외</strong>
        <button type="button" disabled={busy} onClick={()=>chooseEnd(0)}>전체 복원</button></div>}
      {Object.values(drafts).some(Boolean) && <small>수정한 글은 선택 범위별로 검토를 닫을 때까지 유지됩니다.</small>}
    </div>}
    <div className="pc-api-captions" tabIndex="0" aria-label="자막 내역" key={cutoff}>
      {data.partial && <p className="pc-api-partial"><b>임시</b> {data.partial}</p>}
      {data.rows.length===0 && !data.partial && !data.closed && !archive?.read && <p>첫 발언을 기다리고 있습니다.</p>}
      {included.slice().reverse().map(row=><p key={row.id} className={row.id===cutoff?'pc-api-last':''}>
        <span className="pc-api-cut"><small>#{row.id} · {clock(row.startMs)}{data.grouped?' – '+clock(row.endMs):''}{row.held ? ' · 인식 확인 · 요약 제외' : ''}</small>
          {selectable && !row.held && row.text && <button type="button" aria-label={'#'+row.id+' 발언까지 요약'} aria-pressed={row.id===cutoff}
            disabled={busy || row.id===cutoff} onClick={()=>chooseEnd(row.id)}>{row.id===cutoff?'마지막 발언':'여기까지'}</button>}</span>
        {row.text}</p>)}
    </div>
    {data.requesting && <small>확정 자막에서 문진 질문과 관리 방향을 정리하고 있습니다.</small>}
    {data.grouped && groups.map(c=><div key={c.through} className="pc-api-suggestion">
      <small>구간 #{c.from} ~ #{c.through} · 근거 {c.tip.evidence.map(n=>'#'+n).join(', ')}</small>
      <h4>상담 요점</h4><p>{c.tip.summary}</p>
      <h4>관리 방향 제안</h4><p>{c.tip.direction}</p>
      <h4>추가 문진 질문</h4><p>{c.tip.question}</p>
    </div>)}
    {tip && !data.grouped && <div className="pc-api-suggestion">
      {point && <small>제안에 사용한 구간 · #{point.from} ~ #{point.through}</small>}
      <h4>추가 문진 질문</h4><p>{tip.question}</p>
      <h4>상담 요점</h4><p>{tip.summary}</p>
      <h4>관리 방향 제안</h4><p>{tip.direction}</p>
      <small>근거 {tip.evidence.map(n=>'#'+n).join(', ')} · 화자와 내용을 확인하세요. 질문은 답변으로 기록하지 않습니다.</small>
    </div>}
    {extra.length>0 && <div className="pc-api-excerpt">
      <strong>직접 확인할 발언 {extra.length}개</strong>
      <p>선택한 지점까지 제안에 포함되지 않은 부분은 원문으로 표시합니다.</p>
      {extra.map(row=><p key={row.id}>#{row.id} {row.text}</p>)}
    </div>}
    {!demo && data.closed && stopped && <>
      {!inserted && <>
        {proposal && !draft && (proposal.length<=4000
          ? <button type="button" disabled={busy} onClick={()=>{setDraft(proposal);change(true);}}>{extra.length?'선택한 범위를 수정란에 가져오기':'제안을 수정란에 가져오기'}</button>
          : <p>선택한 내용이 4,000자를 넘습니다. 필요한 문장만 아래에 옮겨 주세요.</p>)}
        <label>차팅 초안 수정<textarea disabled={busy} value={draft} rows={5} maxLength={4000} onChange={e=>{setDraft(e.target.value);change(true);}} /></label>
        {archive && (archive.read||data.archived) && <button type="button" disabled={!draft.trim()||busy||blocked||!!saved} onClick={saveCopy}>수정본 따로 저장</button>}
        {saved && <p role="status">{saved}</p>}
        {onUse && <><label><input type="checkbox" checked={checked} disabled={!draft.trim()} onChange={e=>setChecked(e.target.checked)} /> 발언과 제안을 직접 검토했습니다.</label>
        <button type="button" disabled={!checked || !draft.trim() || busy || blocked} onClick={put}>현재 방문의 미저장 초안으로 열기</button></>}
      </>}
      {inserted && <p role="status">기존 초안을 열었습니다. 저장은 차트에서 직접 진행하세요.</p>}
      <button type="button" disabled={busy} onClick={onDismiss}>{archive?.read?'보관함으로':'자막 검토 종료'}</button>
    </>}
  </section>;
}
