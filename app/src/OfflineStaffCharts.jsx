import { useEffect, useRef, useState } from 'react';
import { chartViews, symptomPalettes } from './data.js';
import { chartDay } from './domain/chartDocuments.js';
import { DocumentNoteEditor } from './charting/DocumentNoteEditor.jsx';
import { DocumentDrawingWorkspace } from './charting/DocumentDrawingWorkspace.jsx';
import { changePendingDrawingText, changeRecord, checkpoint, dirty, finishSave, hasLocalDraft, newRecord,
  receiveRecords, restoreCheckpoint, stepRecord, toSaveDraft } from './charting/notebookModel.js';
import { defaultMacros, expandMacro, macroContext } from './charting/textTools.js';
import { useExitDraftPreparation } from './useExitDraftPreparation.js';
import './charting/chartDocument.css';
import './offlineStaffCharts.css';

const macros = defaultMacros();
function OfflineDrawing({ record, change, memo }) {
  const [viewId, select] = useState('front'), [tool, setTool] = useState('pan'), [zoom, setZoom] = useState(1);
  const [symptomId, choose] = useState('tension'), [severity, setSeverity] = useState(2);
  const view = chartViews.find(row => row.id === viewId);
  const palette = symptomPalettes[view.domain];
  return <>
    <div className="oc-tools">
      <select aria-label="그림 부위" value={view.id} onChange={event => select(event.target.value)}>
        {chartViews.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
      </select>
      <select aria-label="증상" value={symptomId} onChange={event => choose(event.target.value)}>
        {palette.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
      </select>
      <select aria-label="강도" value={severity} onChange={event => setSeverity(Number(event.target.value))}>
        {[1,2,3,4,5].map(n => <option key={n} value={n}>강도 {n}</option>)}
      </select>
      <input aria-label="그림 메모" placeholder="그림에 놓을 메모" value={record.draft.pendingDrawingText ?? ''} onChange={event => memo(event.target.value)} />
    </div>
    <div className="oc-drawing"><DocumentDrawingWorkspace views={chartViews.filter(row => row.domain === view.domain)}
      view={view} onSelectView={select} content={record.draft.content} change={change} tool={tool} setTool={setTool}
      symptom={palette.find(row => row.id === symptomId) ?? palette[0]} severity={severity}
      textDraft={record.draft.pendingDrawingText ?? ''} onTextPlaced={() => memo('')} zoom={zoom} setZoom={setZoom} /></div>
  </>;
}

function OfflineEditor({ actor, api, scope, onBack, onDirty, onPrepareExitChange }) {
  const [model, setModel] = useState(() => restoreCheckpoint(receiveRecords({ records: [] }, scope.charts, scope.id), scope.drafts));
  const [id, setId] = useState(() => model.records.find(hasLocalDraft)?.id);
  const [drawing, setDrawing] = useState(false), [templates, setTemplates] = useState(false);
  const [message, report] = useState(''), [saving, setSaving] = useState(false), [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const latest = useRef(model), write = useRef(Promise.resolve()), committing = useRef(false), editor = useRef(null);
  const active = model.records.find(row => row.id === id);
  const busy = saving || pending;
  useExitDraftPreparation(onPrepareExitChange, async () => {
    const task = write.current;
    await task;
    return task === write.current && !committing.current;
  });
  function persist(next, recordId, notice = '') {
    latest.current = next; setModel(next);
    const row = next.records.find(item => item.id === recordId);
    const snapshot = checkpoint({ records: [row] }).records[0] ?? null;
    setFailed(false); setPending(true); onDirty(true); report('기기에 보관 중…');
    // Start the checkpoint in this input event, before any lock or logout.
    let task;
    try { task = Promise.resolve(api.checkpoint(actor, scope.id, snapshot, toSaveDraft(row))); }
    catch (error) { task = Promise.reject(error); }
    write.current = task;
    task.then(() => {
      if (task !== write.current) return;
      setPending(false); onDirty(committing.current);
      report(notice || (snapshot ? '내 초안으로 기기에 보관됨' : '변경 내용 없음'));
    }, () => {
      if (task === write.current) {
        setFailed(true); report('기기에 보관하지 못했습니다. 이 화면을 유지하고 보관을 다시 시도해 주세요.');
      }
    });
    return task;
  }
  function start() {
    if (busy || !scope.assigned) return;
    const result = newRecord(latest.current, { actor, origin: 'mobile', visitId: scope.visitId });
    latest.current = result.state; setModel(result.state); setId(result.id); report(''); setDrawing(false);
  }
  async function save() {
    if (committing.current || !active || active.legacy || !dirty(active)) return;
    committing.current = true; setSaving(true); onDirty(true);
    try {
      await write.current;
      const row = latest.current.records.find(item => item.id === id);
      const saved = await api.save(actor, scope.id, toSaveDraft(row));
      const next = finishSave(latest.current, id, row.draft.content, saved);
      await persist(next, id, '기기 저장 완료 · PC 전송은 연결 후 확인해 주세요.');
    } catch (error) {
      report(error?.code === 'STALE_REVISION' ? '다른 수정이 있어 덮어쓰지 않았습니다. PC 연결 후 두 원문을 확인하세요.'
        : '저장 상태를 확인하지 못했습니다. 보관한 초안은 유지됩니다. PC 연결 후 저장 내역을 확인하세요.');
    } finally {
      committing.current = false; setSaving(false);
      write.current.then(() => onDirty(false), () => onDirty(true));
    }
  }
  const change = transform => { if (!committing.current) void persist(changeRecord(latest.current, id, transform), id); };
  const context = () => macroContext({ visitDate: active.date, customer: scope.name, author: actor.displayName });
  return <>
    <div className="oc-tools">
      <button disabled={busy} onClick={onBack}>← 담당 목록</button>
      <strong>{scope.name}</strong>
      {scope.assigned && <button disabled={busy} onClick={start}>새 차트</button>}
      <button className="dc-primary" disabled={busy || !active || !dirty(active)} onClick={save}>차트 저장</button>
    </div>
    <p role="status">{message || '초안은 이 기기에만 남습니다. PC로 보낼 때는 차트 저장을 눌러 주세요.'}</p>
    {failed && !saving && <button onClick={() => persist(latest.current, id)}>보관 다시 시도</button>}
    <div className="oc-tools">{model.records.map(row => <button key={row.id} aria-pressed={row.id === id}
      disabled={busy} onClick={() => { setId(row.id); setDrawing(false); report(''); }}>
      {row.date} · {hasLocalDraft(row) ? '내 초안' : row.saved ? '저장본' : '새 차트'}
    </button>)}</div>
    {!active ? <p>{model.records.length ? '기록을 선택하거나 새 차트를 시작하세요.' : '기기에 저장된 담당 차트가 없습니다. 새 차트로 시작하세요.'}</p>
      : active.legacy ? <section><p>이전 상세 차트 · 읽기 전용</p>{active.draft.content.blocks.map(block => <p key={block.id}>{block.text}</p>)}</section>
      : <section key={id} inert={saving ? true : undefined}>
        <div className="oc-tools"><button aria-pressed={!drawing} onClick={() => setDrawing(false)}>글 차트</button>
          <button aria-pressed={drawing} onClick={() => setDrawing(true)}>그림 차트</button>
          {drawing && ['undo', 'redo'].map(direction => <button key={direction} disabled={!active.draft[direction].length}
            onClick={() => persist(stepRecord(latest.current, id, direction), id)}>{direction === 'undo' ? '되돌리기' : '다시 실행'}</button>)}
        </div>
        {drawing ? <OfflineDrawing record={active} change={change} memo={value => persist(changePendingDrawingText(latest.current, id, value), id)} />
          : <div className="dn-editor-frame">
            {templates && <div className="oc-tools">{macros.map(row => <button key={row.id} onClick={() => {
              editor.current.insert(expandMacro(row.text, context())); setTemplates(false);
            }}>{row.alias}</button>)}</div>}
            <DocumentNoteEditor mobile ref={editor} blocks={active.draft.content.blocks} onChange={blocks => change(content => ({ ...content, blocks }))}
              macros={macros} context={context} onMacros={() => setTemplates(value => !value)}
              onDate={() => editor.current.insert(chartDay())} onSave={save} saving={saving}
              onUndo={direction => persist(stepRecord(latest.current, id, direction), id)}
              canUndo={!!active.draft.undo.length} canRedo={!!active.draft.redo.length} />
          </div>}
      </section>}
  </>;
}

export default function OfflineStaffCharts({ actor, api, initialId, onSelect, onDirty, onPrepareExitChange, onLogout, onReconnect }) {
  const [id, select] = useState(initialId), [result, setResult] = useState(null), [error, setError] = useState(false);
  const [retry, refresh] = useState(0), [checking, setChecking] = useState(false);
  const [writing, setWriting] = useState(false), [connectionNote, setConnectionNote] = useState('');
  function dirtyChanged(value) { setWriting(value); onDirty(value); }
  useEffect(() => {
    let stopped = false;
    const check = async () => {
      if (!api) return;
      try {
        const data = await api.read(actor, id);
        if (stopped) return;
        setResult(data); setError(false);
        if (id) onSelect(id, data.visitId);
      } catch {
        if (!stopped) { setError(true); setResult(null); }
      }
    };
    setResult(null); void check();
    const timer = setInterval(check, 15000);
    return () => { stopped = true; clearInterval(timer); };
  }, [api, actor, id, retry, onSelect]);
  useEffect(() => () => onDirty(false), [onDirty]);
  const go = next => { setResult(null); setError(false); select(next); if (!next) onSelect(null, null); };
  return <main className="chart-document offline-staff-charts">
    <div className="oc-tools"><h1>내 담당 차트</h1>
      <button disabled={checking || writing && !error && !!api} onClick={async () => {
        setChecking(true); setConnectionNote('');
        try { await onReconnect(); } catch { /* keep the scoped workspace while offline */ }
        finally { setChecking(false); setConnectionNote('PC 연결을 기다리고 있습니다. 기록은 이 기기에 남아 있습니다.'); }
      }}>{checking ? '연결 확인 중…' : 'PC 연결 확인'}</button>
      <button disabled={writing && !error && !!api} onClick={onLogout}>로그아웃</button>
    </div>
    {connectionNote && <p role="status">{connectionNote}</p>}
    {!api || error ? <section><p role="alert">현재 직원의 담당 범위를 확인할 수 없습니다. PC에 연결해 직원과 담당 정보를 확인해 주세요.</p>
      <button onClick={() => { go(null); refresh(value => value + 1); }}>목록 다시 확인</button></section>
      : !result ? <p role="status">기기에 보관된 담당 기록 확인 중…</p>
      : id ? <OfflineEditor key={id} actor={actor} api={api} scope={result} onBack={() => go(null)}
        onDirty={dirtyChanged} onPrepareExitChange={onPrepareExitChange} />
      : <section><p>PC 미연결 · 이 기기에 남은 내 담당 기록과 내 초안만 표시합니다.</p>
        {!result.length && <p role="status">열 수 있는 담당 기록이 없습니다. 매장 PC에 연결해 최신 담당 정보를 받아 주세요.</p>}
        {result.map(row => <button className="oc-customer" key={row.id} onClick={() => go(row.id)}>
          <strong>{row.name}</strong><span>{row.reason}{row.draftCount ? ' · 초안 ' + row.draftCount + '건' : ''} ›</span>
        </button>)}</section>}
  </main>;
}
