import {useRef,useState} from 'react';
import {CustomerSignaturePad} from './CustomerSignaturePad.jsx';
import {chartDay} from './domain/chartDocuments.js';
import {ledgerTypes,ledgerLine,totals} from './deviceLedger.js';
import './customerPortal.css';

const won=amount=>amount.toLocaleString('ko-KR')+'원';
const blank=()=>({id:crypto.randomUUID(),type:'care',date:chartDay(),label:'',amount:'',credit:'',cash:'',confirmDue:false});
export default function DeviceLedger({person,save,close,busy,dirty,onHandoff,end}){
  const [draft,set]=useState(null),[error,warn]=useState(''),[signing,sign]=useState(null);
  const [ink,mark]=useState(false),pad=useRef(null);
  const {remaining,due}=totals(person.ledger);
  const edit=patch=>{warn('');set(d=>({...d,confirmDue:false,...patch}));};
  const field=(key,title)=><label>{title}<input inputMode="numeric" pattern="[0-9]*" value={draft[key]}
    maxLength={10} placeholder="0" onChange={e=>edit({[key]:e.target.value.replace(/\D/g,'').slice(0,10)})}/></label>;
  const change=next=>{set(next);warn('');dirty(!!next);};
  const gap=Number(draft?.amount)-Number(draft?.credit)-Number(draft?.cash);
  async function submit(e){
    e.preventDefault();
    try{
      const next=ledgerLine(person.ledger,draft);
      if(await save({...person,ledger:[...person.ledger,next]}))change(null);
    }catch(e){warn(e.message);}
  }
  if(signing)return <article className="dv-card">
    <h2>이용 내역 확인</h2><p>{person.name} · {signing.date}</p>
    <strong>{signing.label} · 관리금 {won(signing.amount)}</strong>
    <p>수납 {won(signing.received)} · 충전금 차감 {won(-signing.creditDelta)} · 미수금 {won(signing.dueDelta)}</p>
    <p>이 내용과 서명을 이 기기에만 저장합니다. 확인 후 직접 서명하세요.</p>
    <CustomerSignaturePad ref={pad} onChange={mark} disabled={busy}/>
    <div className="dv-row"><button disabled={busy} onClick={()=>end('서명을 저장하지 않고 잠갔습니다.')}>서명 취소</button>
      <button className="dv-primary" disabled={busy||!ink} onClick={async()=>{
        const signature=pad.current?.getSignaturePng();
        if(!signature||signing.signature)return;
        const ledger=person.ledger.map(row=>row.id===signing.id?{...row,signature,signedAt:new Date().toISOString()}:row);
        if(await save({...person,ledger}))end('서명을 이 기기에 저장했습니다. 직원에게 기기를 돌려주세요.');
      }}>서명 저장</button></div>
  </article>;
  return <article className="dv-card">
    <div className="dv-row"><h2>장부</h2><button disabled={busy} onClick={close}>고객으로</button></div>
    <p>충전 잔액 <b>{won(remaining)}</b> · 미수금 <b>{won(due)}</b></p>
    {draft?<form onSubmit={submit}><fieldset disabled={busy}>
      <label>구분<select value={draft.type} onChange={e=>edit({...blank(),type:e.target.value,date:draft.date})}>
      {Object.entries(ledgerTypes).map(([key,title])=><option key={key} value={key}>{title}</option>)}</select></label>
      <label>날짜<input required type="date" value={draft.date} onChange={e=>edit({date:e.target.value})}/></label>
      <label>내용<input value={draft.label} required maxLength={120} onChange={e=>edit({label:e.target.value})}/></label>
      {field('amount','금액')}
      {draft.type==='care'&&<>
        <button type="button" onClick={()=>edit({amount:'0',credit:'',cash:''})}>0원 입력</button>
        {field('cash','별도로 받은 돈')}{field('credit','충전금 차감')}
        {gap>0&&<label className="dv-consent"><input type="checkbox" checked={draft.confirmDue}
          onChange={e=>edit({confirmDue:e.target.checked})}/>미수금 {won(gap)} 기록</label>}
      </>}
      {error&&<p role="alert">{error}</p>}
      <div className="dv-row"><button type="button" onClick={()=>change(null)}>입력 취소</button>
        <button className="dv-primary">장부 저장</button></div>
    </fieldset></form>:<button className="dv-primary" disabled={busy} onClick={()=>change(blank())}>새 내역 입력</button>}
    <p>금액만 기록합니다. 결제나 계좌 이체는 실행되지 않습니다.</p>
    {!person.ledger.length&&<p>아직 작성한 내역이 없습니다.</p>}
    {person.ledger.slice().reverse().map(row=><section className="dv-item" key={row.id}>
      <small>{row.date} · {ledgerTypes[row.type]}</small>
      <div className="dv-row"><strong>{row.label}</strong><b>{won(row.amount)}</b></div>
      <small>수납 {won(row.received)} · 충전금 변동 {won(row.creditDelta)} · 미수금 변동 {won(row.dueDelta)}</small>
      {row.signature?<details><summary>서명 완료 · 보기</summary><img src={row.signature} alt="이용 내역 확인 서명"/></details>
        :row.type==='care'&&!draft&&<button type="button" disabled={busy} onClick={()=>{onHandoff();sign(row);}}>서명 받기</button>}
    </section>)}
  </article>;
}
