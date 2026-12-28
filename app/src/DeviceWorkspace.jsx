import {useEffect,useMemo,useRef,useState} from 'react';
import {AddressBook,ClipboardText,NotePencil,Receipt} from '@phosphor-icons/react';
import {deviceCharts} from './deviceVault.js';
import PersonalChartPanel from './PersonalChartPanel.jsx';
import DeviceLedger from './DeviceLedger.jsx';
import {CustomerSelfIntakeForm} from './CustomerSelfIntakeForm.jsx';
import {CustomerSelfIntakePaper} from './CustomerSelfIntakePaper.jsx';
import {customerSelfIntakeReport} from './domain/customerSelfIntakeReport.js';
import {selfIntakeConsent} from './domain/customerSelfIntakePresentation.js';

const newCustomer=()=>({id:crypto.randomUUID(),version:0,name:'',phone:'',memo:'',charts:[],surveys:[],ledger:[]});
const tabs=[['edit','고객 정보',AddressBook],['chart','차트',NotePencil],['survey','설문',ClipboardText],['ledger','장부',Receipt]];
const deviceConsent={
  ...selfIntakeConsent(),
  notice:'고객 확인과 상담을 위해 입력한 인적 사항과 관리 습관을 이 기기에만 보관합니다. 다른 기기와 공유하지 않습니다.',
  retention:'이 기기에서만 열람할 수 있습니다. 보관 기간과 삭제 요청은 작성 전에 담당 직원에게 확인해 주세요.',
};
function CustomerEditor({person,busy,save,cancel,dirty}){
  const [draft,set]=useState(()=>person||newCustomer());
  const change=field=>e=>{set(d=>({...d,[field]:e.target.value}));dirty(true);};
  return <form className="dv-card" onSubmit={e=>{e.preventDefault();void save({...draft,name:draft.name.trim(),phone:draft.phone.trim()});}}>
    <h2>{person?'고객 정보 수정':'새 고객 등록'}</h2>
    <label>고객 이름<input required maxLength={80} autoComplete="off" value={draft.name} onChange={change('name')}/></label>
    <label>연락처 (선택)<input type="tel" maxLength={32} autoComplete="off" value={draft.phone} onChange={change('phone')}/></label>
    <label>메모 (선택)<textarea maxLength={2000} rows={4} value={draft.memo} onChange={change('memo')}/></label>
    <div className="dv-row"><button type="button" disabled={busy} onClick={cancel}>취소</button>
      <button className="dv-primary" disabled={!draft.name.trim()||busy}>고객 저장</button></div>
  </form>;
}

function Survey({person,save,end}){
  const [request]=useState(()=>crypto.randomUUID());
  async function submit(data,presentation,authorship,ratings){
    const form={...data,presentation:{...presentation,consent:deviceConsent,consentVersion:'device-only-v1'},
      questionSnapshot:presentation.questions,authorship,ratings};
    const item={id:request,submittedAt:new Date().toISOString(),form};
    if(!await save({...person,surveys:[item,...person.surveys]})) throw Object.assign(Error(),{code:'DEVICE_SAVE'});
    end('설문을 이 기기에 저장했습니다. 직원에게 기기를 돌려주세요.');
  }
  return <div className="dv-survey">
    <div className="dv-row"><strong>기기 전용 설문</strong>
      <button type="button" onClick={()=>{if(window.confirm('작성한 설문을 저장하지 않고 닫을까요?'))end('설문을 저장하지 않고 닫았습니다.');}}>설문 닫기</button></div>
    <CustomerSelfIntakeForm deviceOnly storeName="이 기기에만 저장" notice="제출하면 직원 화면이 잠깁니다."
      onSubmit={submit} consentOverride={deviceConsent} initialProfile={{name:person.name}}/>
  </div>;
}

export default function DeviceWorkspace({vault,end}){
  const [page,setPage]=useState('list'),[people,setPeople]=useState([]),[person,select]=useState(null);
  const [query,search]=useState(''),[message,notify]=useState(''),[busy,wait]=useState(false);
  const [paper,showPaper]=useState(null),[handoff,protect]=useState(false);
  const alive=useRef(false),flight=useRef(false),dirty=useRef(false),epoch=useRef(0);
  const charts=useMemo(()=>person?.id?deviceCharts(vault,person.id):null,[vault,person?.id]);
  function leave(){return !flight.current && (!dirty.current||window.confirm('저장하지 않은 내용이 있습니다. 버리고 이동할까요?'));}
  function to(next){dirty.current=false;notify('');setPage(next);}
  function open(next){if(leave())to(next);}
  async function act(task){
    if(flight.current)return false;
    const current=++epoch.current;
    flight.current=true;wait(true);notify('');
    try {
      const update=await task();
      if(!alive.current||current!==epoch.current)return false;
      update();return true;
    }catch(e){
      if(alive.current&&current===epoch.current)notify(e.code==='CONFLICT'?'다른 화면에서 이 고객이 변경됐습니다. 입력은 덮어쓰지 않았습니다. 고객 목록에서 다시 여세요.':'기기에서 처리하지 못했습니다. 저장 공간을 확인하고 다시 시도하세요.');
      return false;
    }finally{
      if(current===epoch.current){flight.current=false;if(alive.current)wait(false);}
    }
  }
  function showList(){
    if(!leave())return;
    void act(async()=>{const rows=await vault.list();return ()=>{select(null);setPeople(rows);to('list');};});
  }
  useEffect(()=>{
    alive.current=true;showList();
    const before=e=>{if(dirty.current||flight.current){e.preventDefault();e.returnValue='';}};
    window.addEventListener('beforeunload',before);
    return ()=>{alive.current=false;epoch.current++;flight.current=false;window.removeEventListener('beforeunload',before);};
  },[vault]);
  function read(id){
    if(!leave())return;
    void act(async()=>{const record=await vault.get(id);return ()=>{select(record);to('detail');};});
  }
  function save(record){
    return act(async()=>{
      const saved=await vault.put(record);
      return ()=>{select(saved);dirty.current=false;if(page==='edit')to('detail');};
    });
  }
  const matching=people.filter(p=>(p.name+' '+p.phone).toLowerCase().includes(query.trim().toLowerCase()));
  const share=page==='fill'||handoff;
  return <div className={'dv-work'+(page==='chart'?' dv-full':'')}>
    {!share&&<div className="dv-top">
      <div><strong className="dv-badge">이 기기에만 저장</strong> <b>{vault.alias}</b></div>
      <button type="button" disabled={busy} onClick={()=>{if(leave())end('로그아웃했습니다.');}}>로그아웃</button>
    </div>}
    {message&&<p className="dv-warning" role="alert">{message}</p>}
    {page==='list'&&<section className="dv-card"><div className="dv-row"><h1>내 고객 <small>{people.length}명</small></h1>
      <button className="dv-primary" disabled={busy} onClick={()=>open('edit')}>새 고객 등록</button></div>
      <label>고객 찾기<input type="search" placeholder="이름 또는 연락처" value={query} onChange={e=>search(e.target.value)}/></label>
      {busy?<p role="status">고객 목록을 확인하고 있습니다.</p>:!matching.length&&<p>{message?'목록을 불러오지 못했습니다.':people.length?'일치하는 고객이 없습니다.':'새 고객을 등록하면 차트, 설문, 장부를 작성할 수 있습니다.'}</p>}
      {matching.map(p=><button className="dv-person" type="button" disabled={busy} key={p.id} onClick={()=>read(p.id)}><strong>{p.name}</strong><small>{p.phone||'연락처 미입력'}</small></button>)}
      <div className="dv-row"><small>앱을 벗어나거나 10분간 사용하지 않으면 잠깁니다. 이동 전에 저장하세요.</small>
        <button disabled={busy} onClick={showList}>목록 새로고침</button></div>
    </section>}
    {person&&!share&&page!=='edit'&&<div className="dv-row dv-person-head">
      <div><h2>{person.name}</h2><small>{person.phone}</small></div>
      <button type="button" disabled={busy} onClick={showList}>고객 목록</button>
    </div>}
    {page==='edit'&&<CustomerEditor person={person} save={save} busy={busy} dirty={b=>{dirty.current=b;}} cancel={()=>open(person?'detail':'list')}/>}
    {page==='detail'&&<section className="dv-card">
      {person.memo&&<p className="dv-memo">{person.memo}</p>}
      <div className="dv-tabs">{tabs.map(([key,label,Icon])=><button key={key} disabled={busy} onClick={()=>open(key)}>
        <Icon aria-hidden="true" size={28}/><strong>{label}</strong>
        <small>{({edit:'수정',chart:person.charts.length+'건',survey:person.surveys.length+'건',ledger:person.ledger.length+'건'})[key]}</small>
      </button>)}</div>
      <small>고객에게 기기를 건네려면 설문에서 ‘새 설문 시작’ 또는 장부에서 ‘서명 받기’를 선택하세요.</small>
    </section>}
    {page==='chart'&&<div className="dv-chart"><PersonalChartPanel deviceOnly api={charts} exitLabel="고객으로" onExit={()=>read(person.id)}
      onDirtyChange={v=>{dirty.current=v;}}/></div>}
    {page==='ledger'&&<DeviceLedger person={person} save={save} busy={busy} dirty={b=>{dirty.current=b;}}
      onHandoff={()=>protect(true)} end={end} close={()=>open('detail')}/>}
    {page==='survey'&&<section className="dv-card">
      <div className="dv-row"><h2>상담 설문</h2><button onClick={()=>open('detail')}>고객으로</button></div>
      <p>제출하거나 닫으면 이 기기의 계정이 잠깁니다.</p>
      <button className="dv-primary" onClick={()=>open('fill')}>새 설문 시작</button>
      {person.surveys.map(item=><button type="button" className="dv-person" key={item.id}
        onClick={()=>{showPaper(customerSelfIntakeReport(item,{storeName:'이 기기에만 저장'}));open('paper');}}>
        {item.form.category==='skin'?'피부관리':'체형관리'} · {new Date(item.submittedAt).toLocaleString('ko-KR')}</button>)}
    </section>}
    {page==='fill'&&<Survey person={person} save={save} end={end}/>}
    {page==='paper'&&<><button onClick={()=>open('survey')}>설문 목록</button><div className="dv-paper"><CustomerSelfIntakePaper value={paper}/></div></>}
  </div>;
}
