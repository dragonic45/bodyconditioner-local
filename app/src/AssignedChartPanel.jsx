import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { chartViews, symptomPalettes } from './data.js';
import { chartDay } from './domain/chartDocuments.js';
import { DocumentNoteEditor } from './charting/DocumentNoteEditor.jsx';
import { DocumentDrawingWorkspace } from './charting/DocumentDrawingWorkspace.jsx';
import { changePendingDrawingText, changeRecord, checkpoint, dirty, same, hasLocalDraft, newRecord,
  receiveRecords, restoreCheckpoint, stepRecord, toSaveDraft } from './charting/notebookModel.js';
import { defaultMacros, expandMacro, macroContext } from './charting/textTools.js';

import './charting/chartDocument.css';
import './offlineStaffCharts.css';
import './assignedChartPanel.css';

const SelectedChartTransfer = lazy(() => import('./SelectedChartTransfer.jsx'));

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


export default function AssignedChartPanel({actor, api, online, onReconnect, onLogout, exitLabel, expiresAt, transfers, volatileOnly = false, autoPreview = false}) {
  const staffId = actor?.id || actor?.staffId;
  if (!staffId || !api) return <p role="status">직원 인증을 확인해 주세요.</p>;
  return <AssignedSession key={JSON.stringify([actor.realmId, actor.storeId, staffId])}
    {...{actor, api, online, onReconnect, onLogout, exitLabel, expiresAt, transfers, volatileOnly, autoPreview}} />;
}

function ExpiryNotice({ expiresAt, volatileOnly }) {
  const [soon, setSoon] = useState(() => expiresAt - Date.now() <= 60000);
  useEffect(() => {
    if (soon) return;
    const timer = setTimeout(() => setSoon(true), Math.max(0, expiresAt - Date.now() - 60000));
    return () => clearTimeout(timer);
  }, [expiresAt, soon]);
  return soon && <p role="alert"><strong>1분 안에 직원 화면이 잠깁니다.</strong><br />{volatileOnly ? '작성한 내용을 지금 PC에 저장하세요.' : '초안을 보관한 뒤 다시 연결해 주세요.'}</p>;
}

function AssignedSession({actor, api, online, onReconnect, onLogout, exitLabel, expiresAt, transfers, volatileOnly, autoPreview}) {
  const [rows, list] = useState([]), [scope, open] = useState(null);
  const [transfer, choose] = useState(null);
  const [waiting, wait] = useState(true), [notice, tell] = useState('');
  const [writing, lock] = useState(false);
  // Track every edited customer across the list. Only a confirmed PC receipt
  // removes the warning for the exact draft that was added.
  const unsaved = useRef(new Set());
  const [leaving, confirmLeave] = useState(false);
  function changed(recordId, hasDraft) {
    if (!volatileOnly) return;
    if (hasDraft) unsaved.current.add(recordId); else unsaved.current.delete(recordId);
  }
  function requestExit() {
    if (writing || waiting) return;
    if (volatileOnly && unsaved.current.size) confirmLeave(true);
    else void run('logout');
  }
  const flight = useRef(null), unsafe = useRef(false);
  function protect(value) { unsafe.current = value; lock(value); }
  async function run(action, id) {
    if (flight.current || unsafe.current) return;
    const ticket = {}; flight.current = ticket; wait(true); tell('');
    try {
      if (action === 'open') {
        const next = await api.open(id);
        if (flight.current !== ticket) return;
        if (!next || next.id !== id || next.assigned !== true || !Array.isArray(next.charts)
          || next.drafts?.version !== 1 || !Array.isArray(next.drafts.records)) throw new Error();
        open(next);
      } else if (action === 'logout' || action === 'connect') {
        const result = await (action === 'logout' ? onLogout() : onReconnect());
        if (result === false) throw new Error();
      } else {
        if (action === 'refresh') await api.refresh();
        if (flight.current !== ticket) return;
        const items = await api.list();
        if (flight.current !== ticket) return;
        if (!Array.isArray(items)) throw new Error();
        list(items); open(null);
        if (action === 'refresh') tell('담당 차트를 받았습니다.');
      }
    } catch {
      if (flight.current !== ticket) return;
      if (action === 'refresh' || action === 'list') list([]);
      tell(action === 'connect' ? 'PC 연결을 확인하지 못했습니다. 같은 직원 계정으로 다시 연결해 주세요.'
        : action === 'logout' ? '로그아웃을 확인하지 못했습니다. 다시 시도해 주세요.'
        : '담당 차트를 확인하지 못했습니다. 연결과 담당 여부를 확인하고 다시 시도해 주세요.');
    } finally {
      if (flight.current === ticket) { flight.current = null; wait(false); }
    }
  }
  useEffect(() => {
    void run('list');
    return () => { flight.current = null; };
  }, []);
  // Keep the editor mounted while reviewing. Its initial scope predates the
  // edits that were just checkpointed, and cannot reconstruct this undo stack.
  const reviewing = !!(transfer && transfers && online);
  return <>
    {reviewing && <Suspense fallback={<p role="status">반영할 차트를 준비합니다…</p>}>
    <SelectedChartTransfer volatileOnly={volatileOnly} transfers={transfers} api={api} draft={transfer.draft}
      rows={transfer.draft ? rows.filter(row => row.id === scope?.id) : rows}
      onBack={done => {
        choose(null);
        if (done) { changed(transfer.draft?.id, false); open(null); void run('refresh'); }
      }} />
    </Suspense>}
  <main hidden={reviewing} style={reviewing ? {display:'none'} : undefined} data-chart-text-scroll className={'offline-staff-charts assigned-charts' + (exitLabel ? ' sf-board' : '')} aria-label="외부 업무">
    <header className="oc-tools"><h1>{exitLabel ? '직원 차팅' : '외부 업무'}</h1>
      <strong className="ac-link">{volatileOnly ? 'PC 연결됨' : exitLabel ? online ? '매장 준비 완료' : '기기 보관함' : online ? 'PC 연결됨' : '오프라인'}</strong>
      {onReconnect && !online && <button disabled={writing || waiting} onClick={() => run('connect')}>{exitLabel ? '다시 준비' : 'PC 다시 연결'}</button>}
      {onLogout && <button disabled={writing || waiting} onClick={requestExit}>{exitLabel || '로그아웃'}</button>}
    </header>
    {leaving && <div className="sf-leave" role="alertdialog" aria-modal="true" aria-labelledby="leave-title">
      <section><h2 id="leave-title">PC에 저장하지 않은 초안이 있습니다</h2>
        <p>직원 화면을 닫으면 임시 초안 {unsaved.current.size}건이 사라집니다. PC 동시 보기에는 기록이 남지 않습니다.</p>
        <div className="oc-tools"><button type="button" autoFocus onClick={() => confirmLeave(false)}>계속 작성</button>
          <button type="button" onClick={() => { confirmLeave(false); void run('logout'); }}>저장하지 않고 나가기</button></div>
      </section>
    </div>}
    <div inert={leaving ? true : undefined}>
    {exitLabel && <div className="sf-session"><strong>{actor.displayName}</strong>
      <span>이용 기한 · {new Date(expiresAt).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})}</span></div>}
    {exitLabel && Number.isFinite(expiresAt) && <ExpiryNotice key={expiresAt} expiresAt={expiresAt} volatileOnly={volatileOnly} />}
    {notice && <p role="status">{notice}</p>}
    {scope ? <AssignedEditor key={scope.id} {...{actor, api, scope, online, waiting, protect, volatileOnly, autoPreview, changed}}
      onTransfer={online && transfers ? draft => choose({draft}) : null} onBack={() => run('list')} />
      : <>
        <div className="oc-tools"><h2>내 담당 차트</h2>
          {online && <button className="dc-primary" disabled={waiting} onClick={() => run('refresh')}>{exitLabel ? '담당 차트 갱신' : '담당 차트 받기'}</button>}
          <button disabled={waiting} onClick={() => run('list')}>목록 다시 보기</button>
          {online && transfers?.archive && <button disabled={waiting} onClick={() => choose({draft:null})}>개인 차트 가져오기</button>}
        </div>
        <p>{volatileOnly ? '수정한 글은 PC에서 함께 볼 수 있습니다. 직원 화면을 닫기 전에 원하는 초안을 PC에 저장하세요.' : exitLabel ? online && transfers ? '초안은 기기에 보관됩니다. PC에 추가할 초안을 열어 직접 선택하세요.' : '내 초안은 이 기기에만 저장됩니다.' : '이 기기에 보관한 내 초안은 PC에 자동 저장되지 않습니다.'}</p>
        {waiting ? <p role="status">담당 차트를 확인하고 있습니다.</p>
          : rows.length ? rows.map(row => <button className="oc-customer" key={row.id} onClick={() => run('open',row.id)}>
            <strong>{row.name}</strong><span>{row.draftCount ? '내 초안 ' + row.draftCount + '건' : '차트 열기'} ›</span>
          </button>) : !notice && <p>{exitLabel ? '준비된 담당 차트가 없습니다. 매장 PC에서 내 담당 고객을 확인하고 다시 준비해 주세요.' : online ? '보관된 차트가 없습니다. 담당 차트를 받아 주세요.' : '보관된 차트가 없습니다. PC에 연결한 뒤 담당 차트를 받아 주세요.'}</p>}
      </>}
    </div>
  </main>
  </>;
}

function AssignedEditor({actor, api, scope, online, waiting, protect, onBack, onTransfer, volatileOnly, autoPreview, changed}) {
  const [model, setModel] = useState(() => restoreCheckpoint(receiveRecords({records:[]},scope.charts,scope.id),scope.drafts));
  const [id, setId] = useState(() => model.records.find(hasLocalDraft)?.id);
  const [drawing, setDrawing] = useState(false), [templates, setTemplates] = useState(false);
  const [message, report] = useState(''), [failed, setFailed] = useState(false), [pending, setPending] = useState(false);
  const [sharing, setSharing] = useState(false), [shareText, describe] = useState('');
  const latest = useRef(model), editor = useRef(null), queued = useRef(null), running = useRef(false);
  const live = useRef(true), share = useRef(null), sending = useRef(false);
  const active = model.records.find(row => row.id === id);
  const busy = waiting || failed || pending, saving = waiting;
  const automatic = useRef(autoPreview), edited = useRef(null), due = useRef(null);
  const anotherDraft = !autoPreview && model.records.some(row => row.id !== id && hasLocalDraft(row));
  const previewable = active && !active.legacy && dirty(active) && !active.trashed && !anotherDraft
    && (active.saved ? !same(active.draft.content.blocks,active.draft.baseline.blocks)
      : active.draft.content.blocks.some(block => block.text.trim()));
  function stop(text = '') {
    clearTimeout(due.current); share.current = null; setSharing(false); describe(text);
  }
  useEffect(() => {
    live.current = true;
    const hide = () => { if (document.hidden && share.current) stop('화면을 벗어나 PC 갱신을 멈췄습니다.'); };
    document.addEventListener('visibilitychange',hide);
    return () => { clearTimeout(due.current); live.current = false; share.current = null; document.removeEventListener('visibilitychange',hide); };
  }, []);
  useEffect(() => {
    if (sharing && (!online || !previewable || waiting)) stop('PC 동시 보기를 멈췄습니다.');
  }, [online, sharing, !!previewable, waiting]);
  async function send(token) {
    if (!token || token !== share.current || sending.current || running.current || document.hidden) return;
    sending.current = true;
    const snapshot = latest.current;
    try {
      await api.preview(scope.id, autoPreview ? token.id : undefined);
      if (live.current && share.current === token && snapshot === latest.current)
        describe(autoPreview ? 'PC 동시 보기 중 · 글 미리보기 전달됨' : 'PC 동시 보기 중 · 5초마다 갱신');
    } catch {
      // A newer edit can replace the checkpoint before the response arrives.
      if (snapshot === latest.current && live.current && share.current === token) {
        automatic.current = false;
        stop('PC 동시 보기를 중단했습니다. 연결을 확인하고 다시 켜 주세요.');
      }
    } finally {
      sending.current = false;
      if (live.current && share.current === token && latest.current !== snapshot) schedule(token);
    }
  }
  useEffect(() => {
    if (!sharing || !online || waiting || !previewable) return;
    const timer = setInterval(() => void send(share.current),5000);
    return () => clearInterval(timer);
  }, [sharing, online, waiting, !!previewable, api]);

  function schedule(token) {
    clearTimeout(due.current);
    due.current = setTimeout(() => void send(token), 550);
  }
  useEffect(() => {
    if (!autoPreview || !automatic.current || edited.current !== id || !online || !previewable || busy || document.hidden) return;
    if (!share.current) {
      share.current = {id}; setSharing(true); describe('PC 동시 보기 준비 중…');
    }
    schedule(share.current);
    return () => clearTimeout(due.current);
  }, [autoPreview, id, online, !!previewable, busy, model]);

  // Keep at most the latest outstanding edit behind the in-flight write.
  async function persist(next, recordId, startShare = false) {
    if (waiting || !live.current) return;
    edited.current = recordId; latest.current = next; setModel(next);
    queued.current = next.records.find(row => row.id === recordId);
    setPending(true); protect(true); setFailed(false); report(volatileOnly ? '초안 작성 중…' : '이 기기에 보관 중… 완료될 때까지 화면을 열어 두세요.');
    if (running.current) return;
    running.current = true;
    while (queued.current && live.current) {
      const row = queued.current; queued.current = null;
      try {
        const snapshot = checkpoint({records:[row]}).records[0] ?? null;
        await api.checkpoint(scope.id,snapshot,toSaveDraft(row));
      } catch {
        if (!live.current) return;
        if (queued.current) continue;
        running.current = false; setPending(false); setFailed(true);
        stop(); report('보관하지 못했습니다. 이 화면을 유지하고 다시 시도해 주세요.'); return;
      }
    }
    if (!live.current) return;
    running.current = false; setPending(false); protect(false);
    const row = latest.current.records.find(r => r.id === recordId);
    changed(recordId, hasLocalDraft(row));
    report(hasLocalDraft(row) ? volatileOnly ? '임시 초안 · 아직 PC에 저장하지 않았습니다.' : '내 초안을 이 기기에 보관했습니다.' : '보관할 변경 내용이 없습니다.');
    if (startShare && share.current && next === latest.current && dirty(row)) void send(share.current);
  }
  function save() {
    if (active && hasLocalDraft(active) && !pending) void persist(latest.current,id);
  }
  function toggleShare() {
    if (sharing) { automatic.current = false; stop('PC 갱신을 껐습니다.'); return; }
    if (!online || busy || !previewable || share.current) return;
    automatic.current = autoPreview; share.current = {id}; setSharing(true); describe('PC 동시 보기 준비 중…');
    void persist(latest.current,id,true);
  }
  function start() {
    if (busy || running.current) return;
    stop();
    const result = newRecord(latest.current,{actor,origin:'mobile',visitId:scope.visitId});
    latest.current = result.state; setModel(result.state); setId(result.id); report(''); setDrawing(false);
  }
  const change = transform => { void persist(changeRecord(latest.current, id, transform), id); };
  const context = () => macroContext({ visitDate: active.date, customer: scope.name, author: actor.displayName });
  return <>
    <div className="oc-tools">
      <button disabled={busy} onClick={() => { stop(); onBack(); }}>← 담당 목록</button>
      <strong>{scope.name}</strong>
      {scope.assigned && <button disabled={busy} onClick={start}>새 차트</button>}
      {!volatileOnly && <button className="dc-primary" disabled={busy || !active || !hasLocalDraft(active)} onClick={save}>초안 보관</button>}
      {onTransfer && active && !active.legacy && hasLocalDraft(active) && <button className={volatileOnly ? 'dc-primary' : undefined} type="button" disabled={busy}
        onClick={() => { stop(); onTransfer({id:active.id,date:active.date,visitId:toSaveDraft(active).visitId}); }}>{volatileOnly ? 'PC에 저장' : 'PC에 새 기록으로 추가'}</button>}
    </div>
    <p role="status">{message || (volatileOnly ? '글과 그림은 PC에 저장할 때까지 임시 초안입니다.' : '글과 그림을 수정하면 이 기기에 초안으로 보관합니다.')}</p>
    <div className="oc-tools">
      <button aria-pressed={sharing} disabled={!sharing && (busy || !online || !previewable)} onClick={toggleShare}>
        PC 동시 보기 {sharing ? '끄기' : '켜기'}
      </button>
      <span role="status">{shareText || (!online ? '같은 직원 계정으로 PC에 연결해 주세요.' : anotherDraft ? '같은 고객의 다른 초안이 있어 공유를 보류합니다.' : autoPreview ? '수정한 글만 PC에서 함께 봅니다. 그림은 저장할 때 전송됩니다.' : '수정한 글만 공유합니다. 그림은 기기에 보관됩니다.')}</span>
    </div>
    <p className="ac-hint">{volatileOnly ? '앱을 나가면 임시 초안이 사라집니다. PC에 저장을 누르고 추가를 확인해 주세요.' : 'PC에 자동 저장되지 않습니다. 끄면 갱신이 멈추고 마지막 미리보기는 잠시 남을 수 있습니다.'}</p>
    {failed && !saving && <button onClick={() => persist(latest.current, id)}>보관 다시 시도</button>}
    <div className="oc-tools">{model.records.map(row => <button key={row.id} aria-pressed={row.id === id}
      disabled={busy} onClick={() => { stop(); setId(row.id); setDrawing(false); report(''); }}>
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

