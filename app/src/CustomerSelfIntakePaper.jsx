import front from '../public/assets/chart-front.png';
import back from '../public/assets/chart-back.png';
import logo from '../public/assets/site-renewal-20261121/bodyconditioner-blue.webp';
import './customerSelfIntakePaper.css';

const date=value=>Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}):'확인 필요';
function Header({value,caption,continued}) {
  return <><div className="intake-paper-brand"><img src={logo} alt="바디컨디셔너"/><div><strong>바디컨디셔너</strong><span>{value.storeName||'상담 기록'}</span></div><span>{value.sourceLabel||'고객 작성 기록'}<span className="intake-paper-print-language"> · {({ko:'한국어',en:'English',ja:'日本語'})[value.language]??value.language}</span></span></div><div className="intake-paper-title"><h1>{value.title}</h1><p>{caption}</p></div>{continued&&<dl className="intake-paper-identification"><div><dt>이름</dt><dd>{value.profile.find(row=>row.label==='이름')?.answer||'미입력'}</dd></div><div><dt>보관 시각</dt><dd>{date(value.submittedAt)}</dd></div></dl>}</>;
}
function Sheet({value,caption,continued,children}) {
  return <section className="intake-paper-sheet"><table className="intake-paper-table" role="presentation"><thead><tr><td><Header value={value} caption={caption} continued={continued}/></td></tr></thead><tbody>{children}</tbody></table><div className="intake-paper-screen-footer">바디컨디셔너 · {caption}<span>{continued?'추가 내용·동의':'기본 설문'}</span></div></section>;
}
function Row({children,flow=false}) {return <tr className={flow?'intake-paper-row can-flow':'intake-paper-row'}><td>{children}</td></tr>;}
function Question({row,index}) {
  const choices=row.options??[];
  return <section className="intake-paper-question"><header><h2>{String(index+1).padStart(2,'0')}　{row.label}</h2><span>{row.multiple===true?'여러 개 선택':row.multiple===false?'한 개 선택':''}</span></header>{choices.length>0?<div className="intake-paper-choices">{choices.map((option,n)=><span className={option.selected?'is-selected':''} key={n}><span aria-hidden="true">{option.selected?'☑':'□'}</span>{option.label}</span>)}</div>:<p>{row.answer}</p>}{choices.length>0&&!choices.some(option=>option.selected)&&!row.unlistedAnswer&&<p className="intake-paper-unanswered">{row.answer}</p>}{choices.length>0&&row.unlistedAnswer&&<p>{row.unlistedAnswer}</p>}</section>;
}
function Rating({row}) {return <div className="intake-paper-rating"><strong>{row.label}</strong><div aria-label={`${row.label} ${row.answer}`}>{Array.from({length:11},(_,n)=><span key={n} className={row.value===n?'is-selected':''}>{n}</span>)}</div><span className="intake-paper-rating-text">{row.answer}</span></div>;}
function Note({title,text}) {return <section className="intake-paper-note"><h2>{title}</h2><p>{text||'미작성'}</p></section>;}
function Consent({value}) {
  const c=value.consent;
  if(!c)return <section className="intake-paper-consent"><h2>작성 당시 동의 기록</h2><p>이 설문에 보관된 동의 문구가 없습니다. 기존 기록을 확인해 주세요.</p></section>;
  return <section className="intake-paper-consent"><h2>{c.title||'개인정보·상담 내용 보관 동의'}</h2><p>{c.notice}</p>{[[c.careAgreed,c.care],[c.healthAgreed,c.health]].map(([agreed,label],index)=><p className="intake-paper-agreement" key={index}><span aria-hidden="true">{agreed?'☑':'□'}</span><strong>{agreed?'동의':'미동의'}</strong><span>{label}</span></p>)}{c.healthHelp&&<p>{c.healthHelp}</p>}<p>{c.retention}</p>{c.refusal&&<p>{c.refusal}</p>}<p className="intake-paper-signer">동의 선택자 · {c.signerRole}{c.guardianName?` · ${c.guardianName}`:''}</p><p className="intake-paper-authorship">{value.authorship} · {({ko:'한국어',en:'English',ja:'日本語'})[value.language]??value.language} · 보관 시각 {date(value.submittedAt)}</p></section>;
}
export function CustomerSelfIntakePaper({value}) {
  const body=value.category==='body',ratings=value.ratings??[];
  const ratingRows=ratings.length? <><Row><section className="intake-paper-section-heading"><h2>작성 당시 느끼는 정도 (NRS)</h2><p>0은 없음, 10은 매우 심함입니다. 미응답은 0으로 기록하지 않습니다.</p></section></Row>{ratings.map((row,index)=><Row key={`rating-${index}`}><Rating row={row}/></Row>)}</>:null;
  return <article className="self-intake-document intake-paper-document" lang={value.language} aria-label={value.title}>
    <Sheet value={value} caption={body?'불편 부위·관리 선호·현재 느끼는 정도':'세안·제품·평소 관리 습관'}>
      <Row><section className="intake-paper-profile"><h2>기본정보</h2><dl>{value.profile.map(row=><div key={row.label}><dt>{row.label}</dt><dd>{row.answer}</dd></div>)}</dl><div className="intake-paper-profile-stamp"><span>보관 시각　{date(value.submittedAt)}</span><span>{value.authorship}</span></div></section></Row>
      {value.questions.map((row,index)=><Row key={`question-${index}`} flow><Question row={row} index={index}/></Row>)}
      {body&&ratingRows}
    </Sheet>
    <Sheet value={value} caption={body?'부위 그림·추가 내용·동의':'현재 느끼는 정도·추가 내용·동의'} continued>
      {!body&&ratingRows}
      {body&&<Row><section className="intake-paper-body"><h2>고객이 표시한 불편 부위</h2><div>{[['front',front,'앞면'],['back',back,'뒷면']].map(([side,src,label])=><figure key={side}><div><img src={src} alt={`${label} 몸 그림`}/>{value.bodyMarks.filter(mark=>mark.view===side).map((mark,index)=><span className="intake-paper-body-mark" key={index} style={{left:`${mark.x*100}%`,top:`${mark.y*100}%`}} aria-label={`${label} 표시 ${index+1}`}/>)}</div><figcaption>{label}</figcaption></figure>)}</div>{!value.bodyMarks.length&&<p>고객이 표시한 부위가 없습니다.</p>}</section></Row>}
      {(!body||value.productNotes)&&<Row flow><Note title="사용하는 제품·관리 습관 메모" text={value.productNotes}/></Row>}
      <Row flow><Note title="추가로 상담하고 싶은 내용" text={value.notes}/></Row>
      <Row flow><Consent value={value}/></Row>
    </Sheet>
  </article>;
}
