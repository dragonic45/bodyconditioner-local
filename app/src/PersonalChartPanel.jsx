import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, CaretRight, FloppyDisk, Plus } from '@phosphor-icons/react';
import { chartViews, symptomPalettes } from './data.js';
import { chartDay, validChartDay, validateChartBlocks } from './domain/chartDocuments.js';
import { DocumentNoteEditor } from './charting/DocumentNoteEditor.jsx';
import { DocumentDrawingWorkspace } from './charting/DocumentDrawingWorkspace.jsx';
import { Drawing } from './charting/TimelineDrawing.jsx';
import { blank, changeRecord, changePendingDrawingText, newRecord, stepRecord } from './charting/notebookModel.js';
import { defaultMacros, expandMacro, INK, macroContext } from './charting/textTools.js';
import './charting/chartDocument.css';
import './personalChartPanel.css';

const macros = defaultMacros();
const markedViews = drawings => chartViews.filter(view => drawings[view.id]?.length);
const hasContent = content => content.blocks.some(block => block.text.trim()) || markedViews(content.drawings).length > 0;
const label = title => title.trim() || '제목 없음';

function validChart(chart, id) {
  return chart?.id === id && Number.isSafeInteger(chart.revision) && chart.revision > 0 &&
    typeof chart.title === 'string' && validChartDay(chart.date) && validateChartBlocks(chart.blocks) &&
    typeof chart.pendingDrawingText === 'string' && chart.annotationsByView != null &&
    Object.entries(chart.annotationsByView).every(([key, rows]) => Array.isArray(rows) && chartViews.some(v => v.id === key));
}

function documentFor(chart) {
  const { id, title, date, revision, pendingDrawingText } = chart;
  const content = { blocks: chart.blocks, drawings: chart.annotationsByView };
  const { state } = newRecord({ records: [] }, { recordId: id, actor: {}, origin: 'mobile', date, content });
  return { id, title, date, revision, model: changePendingDrawingText(state, id, pendingDrawingText) };
}

// Native JSON may reorder keys. A revision by itself is not a receipt for these edits.
function sameValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}
function acknowledged(chart, request) {
  return validChart(chart, request.id) && chart.revision === request.expectedRevision + 1 &&
    ['date','title','blocks','annotationsByView','pendingDrawingText'].every(key => sameValue(chart[key], request[key]));
}

function PictureEditor({ draft, change, memo, undo }) {
  const [viewId, select] = useState(() => markedViews(draft.content.drawings)[0]?.id ?? 'front');
  const [tool, setTool] = useState('pan'), [zoom, setZoom] = useState(1);
  const [symptomId, choose] = useState('tension'), [severity, setSeverity] = useState(2);
  const view = chartViews.find(row => row.id === viewId);
  const palette = symptomPalettes[view.domain];
  const symptom = palette.find(row => row.id === symptomId) ?? palette[0];
  const input = useRef(null);
  return <>
    <div className="personal-tools">
      <select aria-label="그림 부위" value={viewId} onChange={event => { select(event.target.value); setZoom(1); }}>
        {chartViews.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
      </select>
      <select aria-label="증상" value={symptom.id} onChange={event => choose(event.target.value)}>
        {palette.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
      </select>
      <select aria-label="강도" value={severity} onChange={event => setSeverity(Number(event.target.value))}>
        {[1,2,3,4,5].map(n => <option key={n} value={n}>강도 {n}</option>)}
      </select>
      <button type="button" disabled={!draft.undo.length} onClick={() => undo('undo')}>되돌리기</button>
      <button type="button" disabled={!draft.redo.length} onClick={() => undo('redo')}>다시 실행</button>
      <input ref={input} aria-label="그림 메모" placeholder="그림에 놓을 메모" value={draft.pendingDrawingText}
        onChange={event => memo(event.target.value)} />
    </div>
    <div className="personal-canvas"><DocumentDrawingWorkspace views={chartViews.filter(row => row.domain === view.domain)}
      view={view} onSelectView={select} content={draft.content} change={change} tool={tool} setTool={setTool}
      symptom={symptom} severity={severity} textDraft={draft.pendingDrawingText} onTextEdit={() => input.current?.focus()}
      onTextPlaced={() => memo('')} zoom={zoom} setZoom={setZoom}/></div>
  </>;
}

function ChartReview({ doc, draft, onPick, busy }) {
  const [checked, check] = useState(false);
  const views = markedViews(draft.content.drawings);
  return <article className="personal-review">
    <h2>{label(doc.title)}</h2>
    <time dateTime={doc.date}>{doc.date}</time>
    <div className="personal-copy">{draft.content.blocks.map(block =>
      <p key={block.id} style={{ fontSize:block.size, color:INK[block.color], fontWeight:block.bold ? 700 : 400 }}>{block.text}</p>)}</div>
    {views.map(view => <section key={view.id}>
      <h3>{view.label} · 표시 {draft.content.drawings[view.id].length}개</h3>
      <div className="personal-canvas" role="img" aria-label={view.label + ' 표시 확인용 그림'}>
        <Drawing view={view} content={draft.content} tool="pan" zoom={1}/>
      </div>
      {draft.content.drawings[view.id].filter(mark => mark.tool === 'text').map(mark =>
        <p className="personal-pending" key={mark.id}>그림 메모 · {mark.text}</p>)}
    </section>)}
    {draft.pendingDrawingText && <p className="personal-pending">그림에 놓지 않은 메모 · 이 기기에만 보관<br/>{draft.pendingDrawingText}</p>}
    <p>제목과 그림에 놓지 않은 메모는 PC에 보내지 않습니다. 선택한 뒤 매장과 보낼 내용을 다시 확인합니다.</p>
    {hasContent(draft.content) ? <>
      <label className="personal-confirm"><input type="checkbox" checked={checked} disabled={busy}
        onChange={e => check(e.target.checked)}/>이 차트의 내용을 확인했습니다</label>
      <button type="button" className="personal-primary" disabled={!checked || busy || !onPick}
        onClick={onPick}>이 차트 선택</button>
    </> : <p role="status">PC에 추가할 글이나 그림이 없습니다.</p>}
  </article>;
}

export default function PersonalChartPanel({ api, readOnly = false, onExit, onPick, onDirtyChange, deviceOnly = false, exitLabel = '닫기' }) {
  const noticeId = useId();
  const [rows, setRows] = useState([]), [doc, setDoc] = useState(null);
  const [busy, setBusy] = useState('list'), [error, warn] = useState('');
  const [dirty, markDirty] = useState(false), [confirmBack, askBack] = useState(false);
  const [drawing, showDrawing] = useState(false), [templates, showTemplates] = useState(false);
  const [uncertain, setUncertain] = useState(null);
  const flight = useRef(null), editor = useRef(null), pane = useRef(null), heading = useRef(null);
  const dirtyListener = useRef(onDirtyChange);
  dirtyListener.current = onDirtyChange;
  useLayoutEffect(() => { dirtyListener.current?.(dirty); }, [dirty]);

  async function run(kind, work, failure) {
    if (flight.current) return;
    const token = {};
    flight.current = token;
    const current = () => flight.current === token;
    setBusy(kind); warn('');
    try { await work(current); }
    catch { if (current()) warn(failure); }
    finally { if (current()) { flight.current = null; setBusy(''); } }
  }
  function list() {
    return run('list', async current => {
      // Skip an abandoned mount before dispatching storage work.
      await Promise.resolve();
      if (!current()) return;
      const next = await api.list();
      if (!Array.isArray(next)) throw new Error();
      if (current()) setRows(next);
    }, '목록을 불러오지 못했습니다. 다시 확인해 주세요.');
  }
  function reset() {
    setRows([]); setDoc(null); markDirty(false); askBack(false);
    showDrawing(false); showTemplates(false); setUncertain(null);
    void list();
  }
  // The parent supplies a session-bound API and owns device locking.
  useLayoutEffect(() => {
    reset();
    return () => { flight.current = null; };
  }, [api, readOnly]);
  useLayoutEffect(() => {
    pane.current.scrollTop = 0;
    heading.current.focus({ preventScroll:true });
  }, [doc?.id]);
  useLayoutEffect(() => {
    if (error || confirmBack) pane.current.scrollTop = 0;
  }, [error, confirmBack]);
  function open(row) {
    void run('read', async current => {
      const chart = await api.read(row.id);
      if (!current()) return;
      if (!validChart(chart, row.id) || chart.revision !== row.revision) throw new Error();
      setDoc(documentFor(chart));
    }, '이 차트를 열 수 없습니다. 목록을 다시 확인해 주세요.');
  }
  function create() {
    if (readOnly || flight.current) return;
    const { blocks, drawings } = blank();
    warn('');
    setDoc(documentFor({ id:crypto.randomUUID(), title:'', date:chartDay(), revision:0,
      blocks, annotationsByView:drawings, pendingDrawingText:'' }));
  }
  const draft = doc?.model.records[0].draft;
  function edit(patch) {
    if (readOnly || flight.current) return;
    setDoc(prev => ({ ...prev, ...patch }));
    markDirty(true); askBack(false); warn('');
  }
  function transform(operation, arg) {
    if (readOnly || flight.current) return;
    setDoc(prev => ({ ...prev, model:operation(prev.model, prev.id, arg) }));
    markDirty(true); askBack(false); warn('');
  }
  const change = fn => transform(changeRecord, fn);
  const undo = direction => transform(stepRecord, direction);
  const context = () => macroContext({ visitDate:doc.date });
  function saved(revision) {
    setDoc(prev => ({ ...prev, revision }));
    markDirty(false); setUncertain(null); askBack(false);
  }
  async function reconcile(request, current) {
    const index = await api.list();
    if (!current()) return;
    if (!Array.isArray(index)) throw new Error();
    const row = index.find(item => item.id === request.id);
    if ((row?.revision ?? 0) === request.expectedRevision) {
      setUncertain(null);
      warn('보관하지 못했습니다. 작성 내용은 그대로입니다. 다시 저장해 주세요.');
      return;
    }
    if (row && row.revision === request.expectedRevision + 1) {
      const result = await api.read(request.id);
      if (!current()) return;
      if (acknowledged(result, request)) {
        // The user may have continued editing after a lost response.
        if (sameValue(request, payload())) saved(result.revision);
        else { setDoc(prev => ({ ...prev, revision:result.revision })); setUncertain(null); }
        return;
      }
    }
    warn('보관된 차트가 달라 덮어쓰지 않았습니다. 작성 내용을 따로 남긴 뒤 목록에서 확인하세요.');
  }
  function payload() {
    return { id:doc.id, expectedRevision:doc.revision, title:doc.title, date:doc.date,
      blocks:draft.content.blocks, annotationsByView:draft.content.drawings, pendingDrawingText:draft.pendingDrawingText };
  }
  function save() {
    if (readOnly || flight.current || !dirty) return;
    if (!uncertain && Array.from(doc.title).length > 80) { warn('제목을 80자 이내로 줄여 주세요.'); return; }
    if (!uncertain && !validChartDay(doc.date)) { warn('기록 날짜를 확인해 주세요.'); return; }
    if (!uncertain && !validateChartBlocks(draft.content.blocks)) { warn('글의 길이나 문단 수를 확인해 주세요. 작성 내용은 그대로입니다.'); return; }
    if (!uncertain && draft.pendingDrawingText.length > 20000) { warn('그림에 놓을 메모가 너무 깁니다. 내용을 줄여 주세요.'); return; }
    const request = uncertain ?? payload();
    void run('save', async current => {
      if (!uncertain) {
        let reply;
        try { reply = await api.save(structuredClone(request)); } catch { /* Check the same id before any retry. */ }
        if (!current()) return;
        if (acknowledged(reply, request)) { saved(reply.revision); return; }
        setUncertain(request);
      }
      await reconcile(request, current);
    }, '보관 결과를 확인하지 못했습니다. 작성 내용을 유지하고 있습니다. 보관 결과를 다시 확인하세요.');
  }
  const picking = readOnly && doc && typeof onPick === 'function' ? () => run('pick', async () => {
    const { id, revision, title, date } = doc;
    await onPick({ id, revision, title, date });
  }, '선택하지 못했습니다. 다시 확인해 주세요.') : null;
  return <main className="personal-charts" ref={pane} aria-label="이 기기의 내 차트">
    <div className="personal-inner">
      <header className="personal-bar">
        <button type="button" disabled={Boolean(busy)} onClick={() => {
          if (flight.current) return;
          if (!doc) { onExit?.(); return; }
          if (dirty) askBack(true); else reset();
        }}><ArrowLeft size={19} aria-hidden="true"/>{doc ? '목록' : exitLabel}</button>
        <h1 ref={heading} tabIndex={-1}>{doc ? readOnly ? '내용 확인' : doc.revision ? '차트 수정' : '새 차트' : '이 기기의 내 차트'}</h1>
        {!readOnly && (doc ? <button type="button" className="personal-primary" aria-describedby={noticeId} disabled={!dirty || !!busy} onClick={save}>
          <FloppyDisk size={18} aria-hidden="true"/>{busy === 'save' ? '보관 중' : uncertain ? '결과 확인' : '저장'}</button>
          : <button type="button" className="personal-primary" aria-describedby={noticeId} disabled={!!busy} onClick={create}><Plus size={18} aria-hidden="true"/>새 차트</button>)}
        {!readOnly && doc && <p className="personal-save-status" id={noticeId} role="status">
          {busy === 'save' ? '보관 중…' : uncertain ? '보관 결과 확인 필요'
            : dirty ? '앱이 잠기면 미저장 내용이 사라질 수 있어요.' : doc.revision ? '이 기기에 보관됨' : '이 기기에만 보관'}
        </p>}
      </header>
      <div className="personal-notice">
        {(!doc || readOnly) && <p role="status">{busy === 'list' ? '목록 불러오는 중…' : busy === 'read' ? '차트 여는 중…'
          : busy === 'pick' ? '선택 확인 중…' : doc?.revision ? '이 기기에 보관됨' : '이 기기에만 보관'}</p>}
        {!doc && !readOnly && <p className="personal-lock-note" id={noticeId}>앱 전환·10분 미사용 시 잠깁니다. 먼저 저장하세요.</p>}
        {error && <p role="alert">{error}</p>}
        {confirmBack && <div className="personal-leave" role="group" aria-label="저장하지 않은 변경">
          <p>목록으로 돌아가면 저장하지 않은 내용이 사라집니다.</p>
          <button type="button" disabled={!!busy} onClick={()=>askBack(false)}>계속 작성</button>
          <button type="button" disabled={!!busy} onClick={reset}>변경 버리고 목록으로</button>
        </div>}
      </div>
      {!doc ? <>
        <p className="personal-guide">{readOnly ? 'PC에 추가할 차트 한 건을 열어 내용을 확인하세요. 자동으로 전송되지 않습니다.'
          : deviceOnly ? '이 기기의 선택한 고객에게만 보관합니다.' : '매장 합류 후 직접 고른 차트만 PC에 새 기록으로 추가할 수 있습니다.'}</p>
        {error && <button type="button" disabled={!!busy} onClick={list}>목록 다시 확인</button>}
        {!busy && !error && !rows.length && <p className="personal-empty">아직 이 기기에 보관한 차트가 없습니다.</p>}
        <ul className="personal-list">{rows.map(row => <li key={row.id}>
          <button type="button" disabled={!!busy} onClick={() => open(row)}>
            <span><time dateTime={row.date}>{row.date}</time><strong>{label(row.title)}</strong></span>
            <CaretRight size={20} aria-hidden="true"/>
          </button>
        </li>)}</ul>
      </> : readOnly ? <ChartReview doc={doc} draft={draft} onPick={picking} busy={!!busy}/> :
        <section className="personal-edit" inert={busy ? true : undefined}>
          <div className="personal-fields">
            <label>제목 <span>(선택 · 80자 이내)</span><input value={doc.title} autoComplete="off" aria-invalid={Array.from(doc.title).length > 80}
              placeholder="제목 없이 저장할 수 있어요" onChange={event => edit({title:event.target.value})}/></label>
            <label>기록 날짜<input type="date" value={doc.date} onChange={event => edit({date:event.target.value})}/></label>
          </div>
          <div className="personal-tabs" role="group" aria-label="차트 작성 방식">
            <button type="button" aria-pressed={!drawing} onClick={()=>showDrawing(false)}>글 차트</button>
            <button type="button" aria-pressed={drawing} onClick={()=>showDrawing(true)}>그림 차트</button>
          </div>
          {drawing ? <PictureEditor draft={draft} change={change} memo={value=>transform(changePendingDrawingText,value)} undo={undo}/> : <>
            {templates && <div className="personal-tools">{macros.map(row => <button type="button" key={row.id} onClick={()=>{
              editor.current.insert(expandMacro(row.text, context())); showTemplates(false);
            }}>{row.alias}</button>)}</div>}
            <DocumentNoteEditor mobile ref={editor} blocks={draft.content.blocks}
              onChange={blocks => change(content => ({ ...content, blocks }))} macros={macros} context={context}
              onMacros={() => showTemplates(value => !value)} onDate={() => editor.current.insert(chartDay())}
              onSave={save} saving={!!busy} onUndo={undo} canUndo={!!draft.undo.length} canRedo={!!draft.redo.length}/>
          </>}
        </section>}
    </div>
  </main>;
}
