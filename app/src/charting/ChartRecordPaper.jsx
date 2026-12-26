import { useEffect, useMemo, useRef } from 'react';
import { chartViews } from '../data.js';
import { ChartDrawingCanvas } from '../ChartWorkspace.jsx';
import { buildChartRecordPaperModel } from './chartRecordPaperModel.js';
import { INK, fontSize } from './textTools.js';
import logo from '../../public/assets/site-renewal-20261121/bodyconditioner-blue.webp';
import './ChartRecordPaper.css';

const date = value => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false }) : value || '확인 필요';
function Header({ model, subtitle }) {
  return <header className="chart-paper-header"><div className="chart-paper-brand"><img src={logo} alt="바디컨디셔너"/><div><strong>바디컨디셔너</strong><span>{model.storeName || '관리 기록'}</span></div><span>{model.state === 'blank' ? '직접 작성용' : model.state === 'draft' ? '저장 전 초안' : '작성 기록'}{({pc:' · PC',mobile:' · 휴대폰',legacy:' · 기존 기록'})[model.origin] ?? ''}</span></div>
    <h1>{model.state === 'blank' ? '차팅 양식' : '관리 기록 · 차팅'}</h1>{(subtitle || model.visitAt) && <p className="chart-paper-subtitle">{subtitle}{model.visitAt && <>{subtitle ? ' · ' : ''}연결 방문 날짜 · {/^(\d{4})-(\d{2})-(\d{2})$/.test(model.visitAt) ? model.visitAt.replaceAll('-', '.') : new Date(model.visitAt).toLocaleDateString('ko-KR',{timeZone:'Asia/Seoul'})}</>}</p>}
    <dl className="chart-paper-identity">{[['고객 이름',model.customer.name],['생년월일',model.customer.birth],['연락처',model.customer.phone],['기록 날짜',model.date],['작성자',model.author],['기록 시각',model.at ? date(model.at) : '']].map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{value || (model.state === 'blank' ? '\u00a0' : '확인 필요')}</dd></div>)}</dl>
  </header>;
}
function Plate({ figure, blank = false }) {
  const view = figure.view;
  return <figure className={`chart-paper-figure${blank ? ' is-blank' : ''}`}><figcaption>{figure.label}</figcaption>{view ? <div className="chart-paper-plate"><img src={view.image} alt={`${figure.label} 원본 해부도`}/>{!blank && <ChartDrawingCanvas view={view} annotations={figure.annotations} tool="pan" hiddenSymptoms={[]} readOnly readOnlyLabel={`${figure.label} 출력용 원래 그림 표시`}/>}</div> : <p>기존 그림의 방향을 확인해 주세요. 아래 표시 내역은 그대로 보관합니다.</p>}</figure>;
}
function Flow({ model, subtitle, children }) {
  return <table className="chart-paper-flow"><thead><tr><td><Header model={model} subtitle={subtitle}/></td></tr></thead><tbody><tr><td>{children}</td></tr></tbody></table>;
}
export function ChartRecordPaper({ onReady, ...props }) {
  const model = useMemo(() => buildChartRecordPaperModel(props), [props.customer,props.record,props.visits,props.storeName,props.blank,props.programs]);
  const readyKey = JSON.stringify(model);
  const root = useRef(null), readyCallback = useRef(onReady); readyCallback.current = onReady;
  useEffect(() => {
    let alive = true; readyCallback.current?.(false);
    (async () => {
      try {
        await document.fonts.ready;
        await Promise.all([...root.current.querySelectorAll('img')].map(image => image.decode()));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (alive) { root.current.dataset.ready = 'true'; readyCallback.current?.(true); }
      } catch { if (alive) { root.current.dataset.ready = 'false'; readyCallback.current?.(false); } }
    })();
    return () => { alive = false; readyCallback.current?.(false); };
  }, [readyKey]);
  if (model.state === 'empty') return <article ref={root} className="chart-record-paper"><p>출력할 기록을 먼저 선택해 주세요.</p></article>;
  return <article ref={root} className={`chart-record-paper is-${model.state}`} aria-label={model.state === 'blank' ? '빈 차팅 양식' : '차팅 기록 인쇄 원문'}>
    {model.state === 'blank' ? <><Header model={model}/><div className="chart-paper-blank-figures">{chartViews.filter(view => ['front','back'].includes(view.id)).map(view => <Plate key={view.id} figure={{view,label:view.label}} blank/>)}</div>{['관리 내용','고객 반응 · 변화','다음 계획'].map(title => <section className="chart-paper-writing" key={title}><h2>{title}</h2><div/></section>)}</> : <>
      <section className="chart-paper-record"><Flow model={model} subtitle="글 기록 원문"><div className="chart-paper-copy">{model.blocks.map((block,index) => <p key={block.id ?? index} style={{fontSize:`${fontSize(block.size)*.75}pt`,fontWeight:block.bold?700:400,color:INK[block.color]??INK.ink}}>{block.text || '\u00a0'}</p>)}</div>
        {model.assessment && <section className="chart-paper-details"><h2>기록 구분</h2><p>{model.assessment}</p></section>}
        {!!model.detailRows.length && <section className="chart-paper-details"><h2>상세 입력 · 측정값</h2><dl>{model.detailRows.map((row,index) => <div key={index}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl></section>}
        {!!model.selectedPrograms.length && <section className="chart-paper-details"><h2>선택한 관리 프로그램</h2>{model.selectedPrograms.map((name,index) => <p key={index}>{name}</p>)}</section>}
        {!!model.customFields.length && <section className="chart-paper-details"><h2>추가 입력 항목</h2>{model.customFields.map((name,index) => <p key={index}>{name}</p>)}</section>}
        {model.extraMemo && <section className="chart-paper-details"><h2>상담 · 특이사항</h2><p>{model.extraMemo}</p></section>}
        {!!model.pendingDrawingText && <section className="chart-paper-details"><h2>그림에 놓기 전 메모 · 저장 전</h2><p>{model.pendingDrawingText}</p></section>}
        {model.updatedAt && <p className="chart-paper-updated">최근 수정 {date(model.updatedAt)}</p>}
      </Flow></section>
      {model.figures.map(figure => <section className="chart-paper-drawing-page" key={figure.id}><Flow model={model} subtitle={`${figure.label} · 글 기록과 연결된 그림`}><Plate figure={figure}/><section className="chart-paper-annotations"><h2>그림 표시 내역 · {figure.notes.length}개</h2><ol>{figure.notes.map(note => <li key={note.number}><p><strong>{note.tool}</strong>{note.symptom && ` · ${note.symptom}`}{note.severity !== '' && ` · 강도 ${note.severity}`}</p>{note.text && <p>{note.text}</p>}</li>)}</ol></section></Flow></section>)}
    </>}
  </article>;
}
