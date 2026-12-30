import { customerUseRestrictedIds } from "../domain/customerDataUseControl.js";
import { lazy, memo, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ArrowLeft, CalendarBlank, CalendarPlus, CaretDown, CaretUp, CaretLeft, CaretRight, ClipboardText, ClockCounterClockwise, Desktop, DeviceMobile, DotsThree, Eye, File, FloppyDisk, ImageSquare, LockKey, MagnifyingGlass, NotePencil, Printer, SidebarSimple, TextAa, TextAlignLeft, Trash, UserCircle, Waveform, X } from '@phosphor-icons/react';
import { chartDomains, chartViews, symptomPalettes } from '../data.js';
import { ChartWorkspace } from '../ChartWorkspace.jsx';
import { chartDay } from '../domain/chartDocuments.js';
import { canManageChartRecord, isRestorableChart } from '../domain/chartRecordLifecycle.js';
import { describeCustomerSaveSync } from '../customerWorkspaceSyncUi.js';
import { DocumentNoteEditor } from './DocumentNoteEditor.jsx';
import { DocumentMacroPanel } from './DocumentMacroPanel.jsx';
import { DocumentDrawingWorkspace } from './DocumentDrawingWorkspace.jsx';
import { Drawing } from './TimelineDrawing.jsx';
import { DrawingComparison } from './DrawingComparison.jsx';
import { defaultMacros, expandMacro, fontSize, INK, macroContext, newRecordMacro, replaceRange, textOf } from './textTools.js';
import { CHART_HISTORY_PAGE_SIZE, blank, changePendingDrawingText, changeRecord, chartHistoryPage, checkpoint, dirty, findDates, findText, finishSave, groups, hasAcknowledgedDraft, hasLocalDraft, hasPendingDrawingText, newRecord, projectRecord, receiveRecords, restoreCheckpoint, stepRecord, toSaveDraft } from './notebookModel.js';
import './chartDocument.css';
import { useLiveChart, liveChartMessage } from './useLiveChart.js';
import { useMobileChartWriting } from './useMobileChartWriting.js';
import { useExitDraftPreparation } from '../useExitDraftPreparation.js';
import { WorkspaceMenuBar } from '../WorkspaceMenuBar.jsx';
import { useContextActions } from '../ContextActionsMenu.jsx';
import { savedChartReferences } from './savedChartReferences.js';
import './chartReference.css';
import { ChartPanelToggle } from './ChartPanelToggle.jsx';
import { LOCAL_DISTRIBUTION, STORE_DEVELOPMENT_DISTRIBUTION } from '../domain/appEdition.js';
import { useConsultationOptions } from '../domain/consultationOptions.js';
import { ChartSurveyHistory } from './ChartSurveyHistory.jsx';
import { ChartRecordPrintPreview } from './ChartRecordPrintPreview.jsx';
import { useChartSurveyReference } from './useChartSurveyReference.js';
import { LiveCaptionPanel, LiveCaptionRemoteControl } from './LiveCaptionPanel.jsx';
import { captionChartId, captionReviewRecord, readCaptionReview } from './liveCaptionReview.js';
import { CAPTION_REVIEW_SCOPE } from '../domain/liveCaption.js';
import { isManagementCaseRecordId, isManagementCaseSource, managementCaseCanOpen, managementCaseRecordId, prepareManagementCaseDraft } from './managementCaseDraft.js';
import { suggestedSurveyDrawing } from './chartSurveyReference.js';
import { surveyWrittenLabel } from '../domain/surveyIntakeDates.js';
import { shopDateKey } from '../shopDate.js';
import { PC_STT_PREVIEW } from '../domain/localRuntime.js';
import './pcChartReview.css';

const showDate = (date) => date.replaceAll('-', '.');
const EMPTY_RECORDS = Object.freeze([]);
const RECENT_HISTORY = Object.freeze({ date: null, limit: CHART_HISTORY_PAGE_SIZE });
const FIND_RESULT_LIMIT = 48;
const ManagementCasePanel = PC_STT_PREVIEW ? lazy(() => import('./PcConsultationAssist.jsx'))
  : STORE_DEVELOPMENT_DISTRIBUTION ? lazy(() => import('./ManagementCasePanel.jsx')) : null;
const openedManagementDrafts = new WeakMap();
const managementRestricted = (source, ids) => Boolean(source
  && (ids.has(managementCaseRecordId(source.recordingId)) || ids.has(captionChartId(source.recordingId))));

function ChartToolButton({ icon: Icon, label, title = label, children, ...button }) {
  return <button {...button} type="button" aria-label={label} title={title}>
    <Icon size={23} aria-hidden="true" />{children}
  </button>;
}

function PreviousChartText({ records, onChoose }) {
  const [sourceId, setSourceId] = useState(records[0]?.id ?? '');
  const source = records.find(record => record.id === sourceId);
  return <section className="dn-previous-text">
    {records.length ? <label>저장된 이전 기록 <select value={source?.id ?? ''} onChange={event => setSourceId(event.target.value)}>
      {!source && <option value="">기록 선택</option>}
      {records.map(record => <option key={record.id} value={record.id}>{showDate(record.date)} · {record.author}{record.at && ` · ${clock(record.at)}`}</option>)}
    </select></label> : <p>가져올 수 있는 저장 기록이 없습니다.</p>}
    {source && <><p>가져올 문단을 누르면 작성 중인 차트의 커서 위치에 들어갑니다.</p>
      <ul>{source.draft.content.blocks.filter(block => block.text.trim()).map(block => <li key={block.id}>
        <button type="button" onClick={() => onChoose(source, block)}>{block.text}</button>
      </li>)}</ul></>}
  </section>;
}
const chartClock = new Intl.DateTimeFormat('ko-KR', {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Seoul',
});
function clock(at) {
  const timestamp = Date.parse(at);
  return Number.isFinite(timestamp) ? chartClock.format(timestamp) : '시간 미상';
}
const overlaps = (record) => record.remoteDeleted || (record.saved && hasLocalDraft(record) && record.saved.revision !== record.draft.baseRevision);
function PcToolStrip({ className, label, hidden, onHost }) {
  const host = useRef(null);
  const [edges, setEdges] = useState({ overflow:false, left:false, right:false });
  useLayoutEffect(() => {
    const box = host.current;
    onHost(box);
    const update = () => {
      const next = { overflow:box.scrollWidth > box.clientWidth + 1, left:box.scrollLeft > 1, right:box.scrollLeft + box.clientWidth < box.scrollWidth - 1 };
      setEdges(previous => Object.keys(next).every(key => previous[key] === next[key]) ? previous : next);
    };
    const resize = new ResizeObserver(update);
    const observe = () => { resize.disconnect(); resize.observe(box); if (box.firstElementChild) resize.observe(box.firstElementChild); update(); };
    const changes = new MutationObserver(observe);
    changes.observe(box, { childList:true });
    observe(); box.addEventListener('scroll', update);
    return () => { box.removeEventListener('scroll', update); changes.disconnect(); resize.disconnect(); onHost(null); };
  }, [onHost]);
  return <div className="dn-pc-tool-strip" hidden={hidden} data-overflow={edges.overflow}>
    <div ref={host} className={className} />
    <button type="button" className="dn-tool-scroll" aria-label={`${label} 앞쪽 보기`} disabled={!edges.left} onMouseDown={event => event.preventDefault()} onClick={() => host.current.scrollBy({ left:-150 })}><CaretLeft size={16} /></button>
    <button type="button" className="dn-tool-scroll" aria-label={`${label} 더 보기`} disabled={!edges.right} onMouseDown={event => event.preventDefault()} onClick={() => host.current.scrollBy({ left:150 })}><CaretRight size={16} /></button>
  </div>;
}
function Modal({ title, onClose, children, footer = null, wide = false }) {
  const root = useRef(null), previous = useRef(document.activeElement);
  useEffect(() => { root.current.showModal(); return () => previous.current?.focus?.({ preventScroll: true }); }, []);
  return <dialog ref={root} className={`dc-dialog ${wide ? 'dn-wide-dialog' : ''}`} onCancel={(event) => { event.preventDefault(); onClose(); }} aria-labelledby="chart-document-dialog-title">
    <header><h2 id="chart-document-dialog-title">{title}</h2><button onClick={onClose} aria-label="닫기"><X size={22} /></button></header><div className="dc-dialog-content">{children}</div>{footer && <footer className="dc-dialog-actions">{footer}</footer>}
  </dialog>;
}
function Highlight({ text, term }) {
  if (!term?.trim()) return text;
  const query = term.trim().toLocaleLowerCase(), parts = []; let cursor = 0, at;
  while ((at = text.toLocaleLowerCase().indexOf(query, cursor)) >= 0) { parts.push(text.slice(cursor, at), <mark key={at}>{text.slice(at, at + query.length)}</mark>); cursor = at + query.length; }
  return [...parts, text.slice(cursor)];
}
function Read({ content, term = '', onEdit }) {
  function tapText(event) {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return;
    onEdit();
  }
  return <div className="dn-read" data-tap-to-edit={onEdit ? true : undefined} onClick={onEdit ? tapText : undefined}>{content.blocks.map((block) => <p key={block.id} data-block-id={block.id} style={{ color: INK[block.color] ?? INK.ink, fontSize: fontSize(block.size), fontWeight: block.bold ? 700 : 400 }}><Highlight text={block.text} term={term} /></p>)}</div>;
}
function SavedImages({ content, onOpen }) {
  const views = chartViews.filter((view) => content.drawings[view.id]?.length);
  return views.length ? <details className="dn-originals"><summary>그림 표시 {Object.values(content.drawings).flat().length}개 보기</summary>{views.map((view) => <section key={view.id}><strong>{view.label}</strong>{onOpen && <button type="button" onClick={() => onOpen(view.id)}>{view.label} 그림에서 이어 쓰기</button>}<div className="dc-saved-drawing"><Drawing view={view} content={content} tool="pan" zoom={1} /></div></section>)}</details> : null;
}

function RecordPreview({ record, onRead, onEdit }) {
  const { blocks, drawings } = record.draft.content;
  const first = blocks.findIndex(block => block.text.trim());
  const text = blocks[first]?.text.trim() ?? '';
  const preview = text.match(/^[^\r\n]{0,108}/u)?.[0] ?? '';
  const hasDrawing = Object.values(drawings).some(marks => marks.length > 0);
  const kind = record.legacy ? '기존 기록' : hasDrawing ? text ? '글·그림' : '그림' : '글';
  const more = preview.length < text.length || blocks.some((block, index) => index > first && block.text.trim());
  const description = preview ? preview + (more ? '…' : '') : hasDrawing ? '그림 표시가 있습니다.' : '작성한 글이 없습니다.';
  return <div className="dn-record-preview">
    <span className="dn-record-kind">{kind}</span>
    {onEdit ? <button type="button" className="dn-record-preview-text" onClick={onEdit}>{description}</button>
      : <p className="dn-record-preview-text">{description}</p>}
    <button type="button" className="dn-record-open" aria-expanded={false} onClick={onRead}>기록 열기</button>
  </div>;
}

const ChartRecordCard = memo(function ChartRecordCard({ record, actor, editing, located, mobile, loaded, saving, search, editorBody, canReference, reduced, expanded, nodes, actions }) {
  const tapToEdit = mobile && !editing && loaded && !saving && !!record.saved && !record.legacy && !record.remoteDeleted;
  const editLabel = record.legacy ? '상세 입력 열기' : editing ? '작성 위치' : mobile && record.saved ? '내용 수정' : '이어서 쓰기';
  return <section className={`dn-record ${editing ? 'is-editing' : ''} ${located ? 'is-located' : ''}`} ref={(node) => { if (node) nodes.current.set(record.id, node); else nodes.current.delete(record.id); }} tabIndex={-1} data-record-id={record.id} aria-label={`${record.date} ${record.origin === 'pc' ? 'PC' : record.origin === 'mobile' ? '휴대폰' : '기존'} 기록`} onContextMenu={event => actions.current.openRecordMenu(event, record)} onKeyDown={event => actions.current.openRecordMenu(event, record, true)}>
    <header className="dn-record-meta"><span>{clock(record.at)}</span><span>{record.author}</span>{dirty(record) && <small>작성 중</small>}{hasPendingDrawingText(record) && <small>그림 메모 배치 전</small>}{overlaps(record) && <button onClick={() => actions.current.openConflict(record.id)}>겹친 수정 확인</button>}<button type="button" className="dn-edit-button" disabled={!loaded} onClick={() => record.legacy ? actions.current.openClassic(record.saved) : actions.current.edit(record.id)}>{editLabel}</button></header>
    {editing ? editorBody : reduced && !expanded
      ? <RecordPreview record={record} onRead={() => actions.current.readRecord(record.id)} onEdit={tapToEdit ? () => actions.current.edit(record.id) : null} />
      : <Read content={record.draft.content} term={search} onEdit={tapToEdit ? () => actions.current.edit(record.id) : undefined} />}
    {reduced && expanded && !editing && <button type="button" className="dn-record-open" aria-expanded={true}
      onClick={() => actions.current.closeRecord(record.id)}>기록 접기</button>}
    {canReference && <button className="dn-pin-reference" type="button" disabled={!loaded} onClick={() => actions.current.openReference(record.id)}>저장본 참고</button>}
    {editing && <div className="dn-interwork"><button type="button" disabled={!loaded || saving || record.remoteDeleted} onClick={() => actions.current.showDrawing(record.id)}>같은 기록의 그림 열기</button><button type="button" disabled={saving || record.remoteDeleted} onMouseDown={event => event.preventDefault()} onClick={event => actions.current.selectedTextToDrawing(event)}>선택 글을 그림 메모로</button></div>}
    {record.remoteDeleted && <p className="dn-error">다른 기기에서 삭제한 차트입니다. 이 기기의 초안은 보관돼 있습니다. ‘겹친 수정 확인’에서 별도 기록으로 남길 수 있습니다.</p>}
    {record.saved && !record.saved.deletedAt && canManageChartRecord(record.saved, actor) && <details className="dn-record-menu"><summary aria-label="차트 작업"><DotsThree size={20} weight="bold" /></summary><button type="button" disabled={!loaded || saving || hasLocalDraft(record)} title={hasLocalDraft(record) ? '작성 중인 내용을 저장한 뒤 삭제할 수 있습니다.' : '이 기록의 글과 그림을 함께 휴지통으로 이동'} onClick={event => { event.currentTarget.closest('details').open = false; actions.current.trash(record.saved); }}><Trash size={16} />차트 삭제</button></details>}
    {(!reduced || editing || expanded) && <>
      <SavedImages content={record.draft.content} onOpen={!record.legacy && !record.remoteDeleted && loaded ? viewId => actions.current.showDrawing(record.id, viewId) : null} />
      {!!record.history.length && <details className="dn-originals"><summary>수정 전 원본 {record.history.length}개</summary>{record.history.map((original) => <section key={original.revision}><small>버전 {original.revision} · {showDate(chartDay(original.at))}</small><Read content={{ blocks: original.blocks }} /><SavedImages content={{ drawings: original.annotationsByView }} /></section>)}</details>}
    </>}
  </section>;
});

export function ChartDocumentWorkspace(props) {
  const [classic, setClassic] = useState(null), [classicDirty, setClassicDirty] = useState(false);
  const lastActor = useRef(props.actor);
  if (props.actor?.id) lastActor.current = props.actor;
  const scope = `${props.customer.id}:${lastActor.current?.id ?? ''}`;
  useEffect(() => { setClassic(null); setClassicDirty(false); }, [scope]);
  // App keeps its workspace inert beneath the staff lock. Keep this employee's
  // pending editor mounted; never borrow the next employee's draft identity.
  if (!lastActor.current?.id) return <p role="status">직원 로그인 후 차트를 열 수 있습니다.</p>;
  if (classic?.scope === scope && customerUseRestrictedIds(props.customerUseControls, props.customer.id, 'chartSessions').has(classic.record?.id ?? props.chartSession?.id)) return <section><p role="status">활용 중단한 기록입니다. 작성 중 원문은 기기에 보관하며 일반 상담에서는 표시하지 않습니다.</p><button type="button" onClick={() => setClassic(null)}>다른 기록으로 돌아가기</button></section>;
  if (classic?.scope === scope) return <div className="chart-document-classic">{props.customerPicker}<button className="quiet-button" disabled={classicDirty || props.voice?.recording} onClick={() => setClassic(null)}>← 연속 글 차트{props.voice?.recording ? ' · 녹음 종료 후 돌아가기' : classicDirty ? ' · 상세 입력 저장 후 돌아가기' : ''}</button><ChartWorkspace {...props} visitId={classic.record?.visitId ?? props.visitId} chartSession={classic.record ?? props.chartSession} onDirtyChange={(value) => { setClassicDirty(value); props.onDirtyChange?.(value); }} /></div>;
  return <Notebook key={scope} {...props} actor={lastActor.current} activeSession={props.actor?.authenticated === true} onClassic={(record) => setClassic({ record, scope })} />;
}

function Notebook({ customer, customerUseControls = EMPTY_RECORDS, actor, activeSession, origin = 'pc', visitId, focusVisit = null, chartSessions = EMPTY_RECORDS, visits = EMPTY_RECORDS, notebook, onSaveChartSession, onDirtyChange, onPrepareExitChange, onNavigationSaveChange, onClassic, voice, customerSyncRow, syncConnected = false, syncActivity, liveChartClient, pcCompact = false, customerPicker = null, surveyApi = null, surveyActive = true, surveyScope = '', onSurveyLocked, chartPrintActive = true, chartPrintScope = surveyScope, storeName = '', programs = [], referenceDock, referenceDockVisible, onReferenceDockOpen, onReferenceDockClose }) {
  const [captionDraftDirty, setCaptionDraftDirty] = useState(false);
  const [captionDock, setCaptionDock] = useState(null);
  const [sideOpen, setSideOpen] = useState(false);
  const [sideTab, setSideTab] = useState('history');
  const sideToggle = useRef(null);
  const sideId = useId();
  const workspaceSidebar = (LOCAL_DISTRIBUTION || STORE_DEVELOPMENT_DISTRIBUTION) && pcCompact && origin === 'pc' && !referenceDock;
  const captionSupported = voice?.supported && voice.platform === 'windows';
  const consultation = useConsultationOptions(actor, captionSupported && origin === 'pc');
  const managementAvailable = Boolean(ManagementCasePanel && workspaceSidebar && captionSupported);
  const managementTab = managementAvailable && consultation.assistance;
  const captionVisit = visits.find(visit => visit.id === visitId && !visit.deletedAt);
  const captionVisitDate = captionVisit?.visitedAt ?? captionVisit?.date;
  const [captionStorage, setCaptionStorage] = useState('saved');
  const [state, setState] = useState(() => receiveRecords({ records: [] }, chartSessions, customer.id, visits));
  const [restored, setLoaded] = useState(false), [loadAttempt, setLoadAttempt] = useState(0), [error, setError] = useState(''), [message, setMessage] = useState(''), [saving, setSaving] = useState(false);
  const [draftStorage, setDraftStorage] = useState('saved');
  const persistenceSequence = useRef(0);
  const loaded = restored && activeSession;
  const [activeId, setActiveId] = useState(null), [mode, setMode] = useState(() => pcCompact && window.matchMedia('(min-width:1100px)').matches ? 'both' : 'text'), [modal, setModal] = useState(null);
  const [actionTarget, setActionTarget] = useState(null);
  const recordMenu = useContextActions();
  useEffect(() => { recordMenu.close(); }, [activeSession, loaded, saving, actor.id, actor.role, actor.authorizationVersion]);
  const [trashPreviewId, setTrashPreviewId] = useState(null);
  const [wide, setWide] = useState(() => window.matchMedia('(min-width:1100px)').matches);
  const [macros, setMacros] = useState(defaultMacros), [toolbarHost, setToolbarHost] = useState(null);
  const startingMacro = newRecordMacro(macros, { useBuiltIn: origin === 'pc' });
  const [pcToolsOpen, setPcToolsOpen] = useState(false), [pcDrawingViewHost, setPcDrawingViewHost] = useState(null);
  const [quickDrawingToolsHost, setQuickDrawingToolsHost] = useState(null);
  const [quickTextToolsHost, setQuickTextToolsHost] = useState(null);
  const pcToolsButton = useRef(null), pcToolsPanel = useRef(null);
  const [currentDate, setCurrentDate] = useState(chartDay()), [query, setQuery] = useState(''), [search, setSearch] = useState(''), [hit, setHit] = useState(0);
  const [returnTo, setReturnTo] = useState(null), [spotlight, setSpotlight] = useState(null), [conflictId, setConflictId] = useState(null);
  const [historyPage, setHistoryPage] = useState(RECENT_HISTORY);
  const [readRecordIds, setReadRecordIds] = useState(EMPTY_RECORDS);
  const [historyNavigation, setHistoryNavigation] = useState(null);
  const [findLimit, setFindLimit] = useState(FIND_RESULT_LIMIT);
  const [visitFocusResult, setVisitFocusResult] = useState(null);
  const lastFocusVisit = useRef(null);
  const [domainOverride, setDomainOverride] = useState(null), [viewIds, setViewIds] = useState({ body: 'front', skin: 'face', tmj: 'tmj' });
  const [tool, setTool] = useState('pan'), [zoom, setZoom] = useState(1), [severity, setSeverity] = useState(2);
  const [pictureComparison, setPictureComparison] = useState(false);
  const [drawingRequested, setDrawingRequested] = useState(false);
  const [drawingMemosOpen, setDrawingMemosOpen] = useState(false);
  const [referenceOpen, setReferenceOpen] = useState(false), [referenceId, setReferenceId] = useState('');
  const [textComparison, setTextComparison] = useState(false);
  const [comparisonPresent, setComparisonPresent] = useState(false);
  const ownLane = origin === 'mobile' ? 'mobile' : 'pc', otherLane = ownLane === 'pc' ? 'mobile' : 'pc';
  const laneName = (lane) => lane === 'pc' ? 'PC' : '휴대폰';
  const readingAnchor = useRef(null);
  const [symptomIds, setSymptomIds] = useState({ body: 'tension', skin: 'dry', tmj: 'masseter' });
  const latest = useRef(state), activeRef = useRef(activeId), api = useRef(notebook), live = useRef(true), pending = useRef(Promise.resolve()), savingRef = useRef(false);
  const durableCheckpoint = useRef(null);
  const captionReviews = useRef(new Map());
  const captionWrites = useRef(Promise.resolve());
  const captionReviewsReadable = useRef(false);
  const [cueFocus, setCueFocus] = useState(null);
  const [managementSnapshot, setManagementSnapshot] = useState(null);
  const managementReceived = useRef(null), managementLive = useRef(null), managementRequest = useRef(null);
  const currentCaptionVisit = useRef(visitId);
  currentCaptionVisit.current = visitId;
  const editor = useRef(null), scroller = useRef(null), nodes = useRef(new Map()), dates = useRef(new Map()), carets = useRef(new Map()), actions = useRef({});
  const [surveyOpen,setSurveyOpen]=useState(false),[printSnapshot,setPrintSnapshot]=useState(null);
  const surveyReturn=useRef(null),surveyLive=useRef(null),printLive=useRef(null);
  const chartPrintReady=loaded&&chartPrintActive&&!saving;
  surveyLive.current={active:activeSession&&surveyActive,scope:surveyScope};
  printLive.current={active:chartPrintReady,scope:chartPrintScope,customerId:customer.id,activeId,
    restricted:customerUseRestrictedIds(customerUseControls,customer.id,'chartSessions')};
  function openSurveyHistory(){
    if(!surveyApi||!surveyLive.current.active)return;
    if(!surveyOpen){const text=scroller.current?.querySelector('.dn-document');surveyReturn.current={scope:surveyScope,top:scroller.current?.scrollTop??0,left:scroller.current?.scrollLeft??0,textTop:text?.scrollTop??0,textLeft:text?.scrollLeft??0,selection:editor.current?.capture(),id:activeRef.current};}
    setPrintSnapshot(null);setSurveyOpen(true);
  }
  useLayoutEffect(()=>{
    if(surveyOpen)return;const saved=surveyReturn.current;if(!saved)return;surveyReturn.current=null;
    const owns=()=>saved.id===activeRef.current&&surveyLive.current.active&&saved.scope===surveyLive.current.scope;
    const restoreScroll=()=>{if(!owns()||!scroller.current)return;scroller.current.scrollTop=saved.top;scroller.current.scrollLeft=saved.left;const text=scroller.current.querySelector('.dn-document');if(text){text.scrollTop=saved.textTop;text.scrollLeft=saved.textLeft;}};
    let settled;const frame=requestAnimationFrame(()=>{if(!owns())return;if(['text','both'].includes(mode)&&saved.selection)editor.current?.focus(saved.selection);restoreScroll();settled=requestAnimationFrame(restoreScroll);});
    return()=>{cancelAnimationFrame(frame);cancelAnimationFrame(settled);};
  },[surveyOpen]);
  useEffect(()=>setSurveyOpen(false),[surveyScope,surveyActive]);
  useEffect(()=>setPrintSnapshot(null),[chartPrintScope,chartPrintActive,activeSession]);
  function capturePrint(blank=false){
    if(!printLive.current.active)return;
    const row=latest.current.records.find(value=>value.id===activeRef.current)??null;
    if((activeRef.current&&!row)||(row&&(printLive.current.restricted.has(row.id)||(row.trashed&&!hasLocalDraft(row)))))return;
    setPrintSnapshot({owner:{scope:chartPrintScope,customerId:customer.id,activeId:activeRef.current,fingerprint:JSON.stringify(row)},
      paper:{customer:blank?{}:structuredClone(customer),record:blank?null:row?structuredClone(row):null,visits:blank?[]:structuredClone(visits),
        programs:blank?[]:structuredClone(programs),storeName:blank?'':storeName,blank:blank||!row}});
  }
  function printIsCurrent(owner){
    const current=printLive.current;
    return current.active&&!surveyOpen&&current.scope===owner.scope&&current.customerId===owner.customerId&&current.activeId===owner.activeId
      &&!current.restricted.has(owner.activeId)&&JSON.stringify(latest.current.records.find(value=>value.id===owner.activeId)??null)===owner.fingerprint;
  }

  latest.current = state; activeRef.current = activeId; api.current = notebook;
  const restrictedIds = customerUseRestrictedIds(customerUseControls, customer.id, 'chartSessions');
  const liveChart = useLiveChart({customerId:customer.id, actorId:actor.id, active:loaded && customer.source !== 'customer-import',
    ready:draftStorage === 'saved', records:state.records.filter(record => !restrictedIds.has(record.id) && !isManagementCaseRecordId(record.id)), client:liveChartClient});
  for (const id of liveChart.restrictedRecordIds ?? []) restrictedIds.add(id);
  printLive.current.restricted=restrictedIds;
  const managementReady = managementAvailable && loaded && chartPrintActive && !customer.deletedAt
    && (!customer.storeId || customer.storeId === actor.storeId) && captionVisit?.customerId === customer.id
    && (!captionVisit?.storeId || captionVisit.storeId === actor.storeId);
  const managementScope = managementAvailable
    ? JSON.stringify([chartPrintScope, actor.id, actor.storeId, actor.authGrantId, actor.authorizationVersion, actor.role, customer.id, visitId, managementReady])
    : null;
  const managementBlocked = !managementTab || !managementReady || saving || surveyOpen || Boolean(modal || printSnapshot || voice?.recording);
  managementLive.current = { key: managementScope, ready: managementReady, blocked: managementBlocked, storeId: actor.storeId,
    customerId: customer.id, visitId, visit: captionVisit, restrictedIds };
  const receiveManagement = useCallback(source => {
    const current = managementLive.current;
    if (current.key !== managementScope) return;
    const next = current.ready && isManagementCaseSource(source, current)
      ? { key: current.key, source, revision: source.revision } : null;
    const prior = managementReceived.current;
    if (prior === next || next && prior?.key === next.key && prior.source === next.source && prior.revision === next.revision) return;
    managementReceived.current = next;
    setManagementSnapshot(next);
  }, [managementScope]);
  const managementSource = managementReady && managementSnapshot?.key === managementScope
    && !managementRestricted(managementSnapshot.source, restrictedIds) ? managementSnapshot.source : null;
  const visibleSideTab = !managementTab && sideTab === 'management' ? 'history' : sideTab;
  const visibleState = { records: state.records.filter(record => !restrictedIds.has(record.id) && (!record.trashed || hasLocalDraft(record))) };
  const trashRecords = state.records.filter(record => !restrictedIds.has(record.id) && isRestorableChart(record.saved))
    .sort((a, b) => b.saved.deletedAt.localeCompare(a.saved.deletedAt));
  const previewRows = liveChart.previews.filter(row => !restrictedIds.has(row.recordId)).map(row => ({...row, id:`live:${row.previewId}`, livePreview:true,
    draft:{content:{blocks:row.blocks, drawings:{}}}}));
  const active = visibleState.records.find(record => record.id === activeId);
  const drafts = visibleState.records.filter(hasLocalDraft);
  const sharingStatus = PC_STT_PREVIEW && (managementSource || drafts.some(row => isManagementCaseRecordId(row.id)))
    ? '상담 자막·보조 초안은 공유 제외 · ' + (liveChart.state === 'live' ? '일반 차트 입력 공유 중' : liveChartMessage(liveChart.state))
    : liveChartMessage(liveChart.state);
  const count = drafts.length;
  const reducedHistory = visibleState.records.length > CHART_HISTORY_PAGE_SIZE;
  const history = chartHistoryPage(visibleState.records, {
    ...historyPage, keep: [activeId, spotlight, ...readRecordIds, ...drafts.map(record => record.id)],
  });
  const days = groups({ records: [...history.displayed, ...previewRows] });
  const readingDatesKey = days.map(day => day.date).join('|');
  const visitDate = visits.find(visit => visit.id === visitId)?.date;
  const surveyChartDay = active?.date || (visitDate && shopDateKey(visitDate)) || chartDay();
  const domainKey = id => JSON.stringify([surveyScope, id]);
  const surveyReferenceActive = Boolean(surveyApi && activeSession && surveyActive && mode !== 'text' && !surveyOpen && (active || drawingRequested));
  const surveyReference = useChartSurveyReference({ api: surveyApi, active: surveyReferenceActive, scope: surveyScope,
    customerId: customer.id, storeId: actor.storeId, chartDate: surveyChartDay, recordId: activeId });
  const savedView = active && !active.legacy ? chartViews.find(item => active.draft.content.drawings[item.id]?.length) : null;
  const domain = domainOverride?.key === domainKey(activeId) ? domainOverride.value
    : suggestedSurveyDrawing(surveyReference.form) ?? savedView?.domain ?? 'body';
  const referenceRecords = useMemo(() => savedChartReferences(chartSessions, { customerId: customer.id, activeId, restrictedIds, visits }),
    [chartSessions, customer.id, activeId, customerUseControls, liveChart.restrictedRecordIds, visits]);
  const referenceIds = useMemo(() => new Set(referenceRecords.map(record => record.id)), [referenceRecords]);
  const reference = referenceRecords.find(record => record.id === referenceId)
    ?? ((workspaceSidebar || referenceDock) && !referenceId ? referenceRecords[0] : null);
  const sideVisible = sideOpen && loaded && activeSession;
  const showReference = origin !== 'mobile' && loaded && (referenceDock ? referenceDockVisible :
    workspaceSidebar ? sideVisible && visibleSideTab === 'history' : mode === 'text' && referenceOpen);
  const drawingText = active?.draft.pendingDrawingText ?? '', pendingDrawingCount = visibleState.records.filter(hasPendingDrawingText).length;
  const matches = findText(visibleState, search);
  const found = modal === 'find' ? findText(visibleState, query) : EMPTY_RECORDS;
  const bookmarks = modal === 'date' ? findDates(visibleState, query) : EMPTY_RECORDS;
  const view = chartViews.find((item) => item.id === viewIds[domain]), palette = symptomPalettes[domain], symptom = palette.find((item) => item.id === symptomIds[domain]) ?? palette[0];
  const context = () => macroContext({ visitDate: active?.date ?? chartDay(), customer: customer.name, author: actor.displayName ?? actor.name ?? '' });
  const conflict = visibleState.records.find((row) => row.id === conflictId);
  const syncPresentation = describeCustomerSaveSync(customerSyncRow, { connected: syncConnected, activity: syncActivity, dirty: count > 0 });
  const mobile = origin === 'mobile';
  const { writing, enter: enterWriting, leave: leaveWriting } = useMobileChartWriting({ enabled: mobile && loaded && mode === 'text' && !!active, suspended: !!modal, editor, scroller });
  const shownComparison = textComparison && !writing && mode !== 'both';
  const focusLane = (writing || mode === 'both') && active ? active.origin : ownLane;
  const shortStatus = error || draftStorage === 'failed' ? '저장 확인 필요' : saving || draftStorage === 'saving' ? '저장 중' : pendingDrawingCount ? '그림 메모 배치 전' : count ? '저장 전' : syncPresentation?.label ?? (message ? '기기 저장됨' : '변경 없음');
  useEffect(() => {
    const media = window.matchMedia('(min-width:1100px)');
    const changed = () => { setWide(media.matches); if (!media.matches) setMode(value => value === 'both' ? 'text' : value); };
    media.addEventListener('change', changed); return () => media.removeEventListener('change', changed);
  }, []);
  useEffect(() => {
    if (!pcCompact || !pcToolsOpen) return;
    const close = event => {
      if (event.type === 'keydown' && event.key === 'Escape') { setPcToolsOpen(false); pcToolsButton.current?.focus(); }
      else if (event.type === 'pointerdown' && !pcToolsPanel.current?.contains(event.target) && !pcToolsButton.current?.contains(event.target)) setPcToolsOpen(false);
    };
    document.addEventListener('keydown', close); document.addEventListener('pointerdown', close);
    return () => { document.removeEventListener('keydown', close); document.removeEventListener('pointerdown', close); };
  }, [pcCompact, pcToolsOpen]);

  function persistCaptionReviews() {
    const records = [...captionReviews.current.values()].filter(record => readCaptionReview(record));
    const storage = api.current;
    setCaptionStorage('saving');
    const write = captionWrites.current.catch(() => {}).then(() => storage.save(customer.id, actor, { version: 1, records }, CAPTION_REVIEW_SCOPE));
    captionWrites.current = write;
    write.then(() => {
      if (live.current && write === captionWrites.current) setCaptionStorage('saved');
    }, () => {
      if (live.current && write === captionWrites.current) setCaptionStorage('failed');
    });
    return write;
  }
  function persist(next) {
    const sequence = ++persistenceSequence.current;
    const snapshot = checkpoint(next), storage = api.current;
    setDraftStorage('saving');
    const task = Promise.resolve().then(() => storage.save(customer.id, actor, snapshot)); pending.current = task;
    task.then(() => {
      if (sequence === persistenceSequence.current) durableCheckpoint.current = JSON.stringify(snapshot);
      if (live.current && sequence === persistenceSequence.current) setDraftStorage('saved');
    }, () => {
      if (live.current && sequence === persistenceSequence.current) {
        setDraftStorage('failed');
        setError('초안을 기기에 보관하지 못했습니다. 다시 저장하거나, 전체 종료에서 보관 상태를 확인해 주세요.');
      }
    });
    return task;
  }
  useExitDraftPreparation(onPrepareExitChange, async () => {
    // Await the write already authorised by the editing employee. A lock must
    // not require reauthentication or convert a draft into a clinical record.
    const write = pending.current, captionWrite = captionWrites.current;
    await Promise.all([write, captionWrite]);
    return write === pending.current && captionWrite === captionWrites.current && !savingRef.current
      && durableCheckpoint.current === JSON.stringify(checkpoint(latest.current));
  });
  function replace(next, keep = true) { latest.current = next; setState(next); if (loaded && keep) { setMessage(''); void persist(next); } }
  useEffect(() => {
    live.current = true; let cancelled = false; setLoaded(false); setError('');
    captionReviewsReadable.current = false;
    Promise.resolve().then(() => Promise.all([api.current.load(customer.id, actor), api.current.load(customer.id, actor, 'macros'),
      api.current.loadTrash?.(customer.id, actor) ?? [],
      LOCAL_DISTRIBUTION ? { readable: true } : Promise.resolve().then(() => api.current.load(customer.id, actor, CAPTION_REVIEW_SCOPE))
        .then(value => ({ value, readable: true }), () => ({ readable: false }))])).then(([saved, preferences, trash, reviewLoad]) => {
      if (cancelled) return;
      const next = restoreCheckpoint(receiveRecords(latest.current, trash, customer.id, visits), saved); latest.current = next; setState(next);
      captionReviewsReadable.current = reviewLoad.readable;
      setCaptionStorage(reviewLoad.readable ? 'saved' : 'unavailable');
      const reviews = reviewLoad.value;
      const reviewed = reviews?.version === 1 && Array.isArray(reviews.records) ? reviews.records.filter(row => row?.captionReview) : [];
      captionReviews.current = new Map(reviewed.filter(record => readCaptionReview(record)
        && !next.records.some(chart => chart.id === record.id)).map(record => [record.visitId, record]));
      if (reviewed.length !== captionReviews.current.size) void persistCaptionReviews();
      durableCheckpoint.current = saved?.version === 1 ? JSON.stringify(checkpoint(next)) : null;
      if (saved?.version === 1 && Array.isArray(saved.records) && hasAcknowledgedDraft(saved, next)) void persist(next);
      if (Array.isArray(preferences)) setMacros(preferences);
      const recent = next.records.find((record) => hasLocalDraft(record) && !record.legacy && record.origin === ownLane);
      setActiveId(recent?.id ?? null); setLoaded(true);
      if (recent) setMessage('이 기기에 보관한 작성 중 내용을 복구했습니다.');
    }).catch(() => { if (!cancelled) setError('보관한 초안을 열지 못했습니다. 기존 자료를 지우지 않고 다시 확인해 주세요.'); });
    return () => { cancelled = true; live.current = false; };
  }, [customer.id, actor.id, loadAttempt]);
  useEffect(() => {
    let cancelled = false;
    const apply = trash => {
      if (cancelled) return;
      const previous = latest.current, next = receiveRecords(previous, [...chartSessions, ...trash], customer.id, visits);
      latest.current = next; setState(next);
      if (loaded && hasAcknowledgedDraft(previous, next)) void persist(next);
    };
    if (loaded && api.current.loadTrash) Promise.resolve().then(() => api.current.loadTrash(customer.id, actor)).then(apply)
      .catch(() => { if (!cancelled) setError('차트 휴지통을 확인하지 못했습니다. 작성 중 내용은 유지됩니다. 고객을 다시 열어 확인해 주세요.'); });
    else apply([]);
    return () => { cancelled = true; };
  }, [chartSessions, customer.id, visits, loaded]);
  useEffect(() => {
    const checkpointPending = draftStorage === 'saving' || draftStorage === 'failed' || captionStorage === 'saving' || captionStorage === 'failed';
    onDirtyChange?.(count > 0 || checkpointPending || saving || captionDraftDirty);
    const before = (event) => { if (latest.current.records.some(hasLocalDraft) || checkpointPending || saving || captionDraftDirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', before); return () => { window.removeEventListener('beforeunload', before); onDirtyChange?.(false); };
  }, [count, draftStorage, captionStorage, saving, captionDraftDirty, onDirtyChange]);
  useEffect(() => {
    const resize = () => {
      const root = scroller.current, document = root?.querySelector('.dn-document');
      if (!root || !document) return;
      root.style.setProperty('--dn-reader-height', `${root.clientHeight}px`);
      const style = getComputedStyle(document);
      // The incoming text has its final readable width while its lane is revealed.
      // Letting it wrap inside a near-zero animated track makes every date jump.
      const width = (Math.min(root.clientWidth, 1130) - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 18) / 2;
      root.style.setProperty('--dn-other-reading-width', `${Math.max(0, width)}px`);
    };
    const observer = new ResizeObserver(resize);
    resize();
    observer.observe(scroller.current); return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (textComparison) { setComparisonPresent(true); return; }
    const timer = setTimeout(() => setComparisonPresent(false), window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 360);
    return () => clearTimeout(timer);
  }, [textComparison]);
  useLayoutEffect(() => {
    if (mode === 'image') return;
    const root = mode === 'both' ? scroller.current.querySelector('.dn-document') : scroller.current;
    const readingDates = readingDatesKey ? readingDatesKey.split('|') : [];
    const updateReadingDate = () => {
      const top = root.getBoundingClientRect().top;
      const visible = readingDates.find(date => (dates.current.get(date)?.getBoundingClientRect().bottom ?? -1) > top + 20);
      if (visible) setCurrentDate(visible);
    };
    // History arrives asynchronously, and a short chart may never scroll.
    // Keep the location label aligned on load and layout changes as well.
    updateReadingDate();
    const observer = new ResizeObserver(updateReadingDate);
    observer.observe(root);
    observer.observe(root.matches('.dn-document') ? root : root.querySelector('.dn-document'));
    root.addEventListener('scroll', updateReadingDate, { passive: true });
    return () => { observer.disconnect(); root.removeEventListener('scroll', updateReadingDate); };
  }, [readingDatesKey, mode]);
  function update(transform) { if (!loaded || !activeRef.current) return; replace(changeRecord(latest.current, activeRef.current, transform)); setMessage(''); }
  function setDrawingText(text) {
    if (!loaded || !activeRef.current) return;
    replace(changePendingDrawingText(latest.current, activeRef.current, text));
  }
  function toggleComparison() {
    const root = scroller.current, top = root?.getBoundingClientRect().top ?? 0;
    const day = days.find(row => (dates.current.get(row.date)?.getBoundingClientRect().bottom ?? -1) > top + 20);
    readingAnchor.current = day ? { date: day.date, offset: dates.current.get(day.date).getBoundingClientRect().top - top } : null;
    if (textComparison && active?.origin === otherLane) {
      if (editor.current) carets.current.set(activeId, editor.current.capture());
      const next = state.records.find(row => row.date === active.date && row.origin === ownLane && !row.legacy);
      setActiveId(next?.id ?? null); activeRef.current = next?.id ?? null;
    }
    setTextComparison(value => !value);
  }
  useLayoutEffect(() => {
    const anchor = readingAnchor.current, root = scroller.current;
    if (!anchor || !root) return;
    const align = () => {
      if (readingAnchor.current !== anchor) return;
      root.scrollTop += (dates.current.get(anchor.date)?.getBoundingClientRect().top ?? root.getBoundingClientRect().top) - root.getBoundingClientRect().top - anchor.offset;
    };
    const release = () => { if (readingAnchor.current === anchor) readingAnchor.current = null; };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(root.querySelector('.dn-document'));
    const timer = setTimeout(release, 420);
    // Never fight a user's scroll or a new find/edit action during the transition.
    for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) root.addEventListener(event, release, { passive: true });
    return () => {
      clearTimeout(timer); observer.disconnect();
      for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) root.removeEventListener(event, release);
    };
  }, [textComparison]);
  function revealChartTarget(target) {
    if (!target) return;
    if (!pcCompact) { target.scrollIntoView({ block: 'start' }); return; }
    const scrollport = target.closest('[data-chart-text-scroll]') ?? scroller.current;
    if (!scrollport?.contains(target)) return;
    const inset = parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
    scrollport.scrollTop += target.getBoundingClientRect().top - scrollport.getBoundingClientRect().top - inset;
  }
  function chartScrollport() {
    return mode === 'both' ? scroller.current?.querySelector('.dn-document') : scroller.current;
  }
  function recordTarget(id, blockId) {
    const node = nodes.current.get(id);
    const block = blockId && [...(node?.querySelectorAll('[data-block-id],[data-note-block]') ?? [])]
      .find(item => item.dataset.blockId === blockId || item.dataset.noteBlock === blockId);
    return { node, block };
  }
  function prepareRecordNavigation(id) {
    readingAnchor.current = null;
    setSpotlight(id);
    if (latest.current.records.find(row => row.id === id)?.origin === otherLane) setTextComparison(true);
  }
  function goTo(id, blockId, focus = false, selection) {
    prepareRecordNavigation(id);
    requestAnimationFrame(() => {
      const { node, block } = recordTarget(id, blockId);
      revealChartTarget(block ?? node);
      if (focus) editor.current?.focus(selection ?? carets.current.get(id)); else node?.focus({ preventScroll: true });
    });
  }
  useLayoutEffect(() => {
    if (!historyNavigation || !loaded || mode === 'image' || surveyOpen) return;
    const frame = requestAnimationFrame(() => {
      const { id, date, blockId, selection, viewport, scrollTop } = historyNavigation;
      const { node, block } = id ? recordTarget(id, blockId) : { node: dates.current.get(date), block: null };
      const scrollport = chartScrollport();
      const restoreScroll = scrollport && scrollTop != null
        && (!viewport || (scrollport.clientWidth === viewport.width && scrollport.clientHeight === viewport.height));
      if (!restoreScroll) revealChartTarget(block ?? node);
      if (selection != null && activeRef.current === id) editor.current?.focus(selection);
      else node?.focus({ preventScroll: true });
      if (restoreScroll) scrollport.scrollTop = scrollTop;
      setHistoryNavigation(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [historyNavigation, loaded, mode, surveyOpen]);
  useEffect(() => {
    if (!loaded || !focusVisit || focusVisit === lastFocusVisit.current || focusVisit.visitId !== visitId || !visitDate) return;
    lastFocusVisit.current = focusVisit;
    const saved = visibleState.records.filter(row => row.visitId === visitId && row.saved && !row.remoteDeleted)
      .sort((left, right) => String(right.at).localeCompare(String(left.at)))[0];
    let record = focusVisit.startDraft ? visibleState.records.find(row => row.visitId === visitId && row.origin === ownLane && !row.saved && !row.trashed && !row.remoteDeleted) ?? saved : saved;
    if (focusVisit.startDraft && !record) {
      const draft = newRecord(latest.current, { actor, origin, visitId, date: visitDate });
      replace(draft.state);
      record = draft.state.records.find(row => row.id === draft.id);
    }
    setVisitFocusResult({ focusVisit, date: visitDate });
    setPrintSnapshot(null); setSurveyOpen(false);
    setActiveId(record?.legacy ? null : record?.id ?? null); activeRef.current = record?.legacy ? null : record?.id ?? null;
    setCurrentDate(visitDate);
    setMode(value => value === 'image' ? 'text' : value);
    if (record) goTo(record.id);
  }, [loaded, focusVisit, visitId, visitDate, visibleState.records, actor, origin, ownLane]);
  function edit(id) {
    if (!loaded) return;
    if (editor.current) carets.current.set(activeRef.current, editor.current.capture());
    const open = () => {
      if (latest.current.records.find(row => row.id === id)?.origin === otherLane) setTextComparison(true);
      setActiveId(id); activeRef.current = id; setTool('pan'); setReturnTo(null);
    };
    const focus = () => editor.current?.focus(carets.current.get(id));
    if (mobile) {
      // Mount the editable field before the mobile tap loses its input gesture.
      flushSync(open);
      focus();
    } else {
      open();
      requestAnimationFrame(focus);
    }
  }
  function showDrawing(id = activeRef.current, viewId = null, nextMode = 'image') {
    setDrawingRequested(true);
    setSurveyOpen(false);setPrintSnapshot(null);
    if (editor.current) carets.current.set(activeRef.current, editor.current.capture());
    const record = visibleState.records.find(row => row.id === id)
      ?? visibleState.records.find(row => !row.legacy && row.origin === ownLane);
    if (record && !record.legacy) {
      const changedRecord = activeRef.current !== record.id;
      setActiveId(record.id); activeRef.current = record.id;
      const target = chartViews.find(item => item.id === viewId);
      if (target) { setDomainOverride({ key: domainKey(record.id), value: target.domain }); setViewIds(values => ({ ...values, [target.domain]: target.id })); }
      if (changedRecord || target) setZoom(1);
    }
    setPictureComparison(false); setTool('pan'); setMode(nextMode);
  }
  function showText() {
    setSurveyOpen(false);setPrintSnapshot(null);
    setMode('text');
    if (pcCompact) setPcToolsOpen(false);
    if (activeRef.current) goTo(activeRef.current, null, true, carets.current.get(activeRef.current));
  }
  function selectedTextToDrawing() {
    const text = editor.current?.selectedText()?.trim();
    if (!text) { setMessage('그림에 쓸 문장을 먼저 선택해 주세요.'); return; }
    const pending = active?.draft.pendingDrawingText ?? '';
    setDrawingText(pending ? `${pending}\n${text}` : text);
    showDrawing(activeRef.current, null, mode === 'both' ? 'both' : 'image');
    setTool('text');
  }
  function copyDrawingTextToNote(text) {
    if (!loaded || !active || active.legacy || !text?.trim()) return;
    if (mode === 'both') goTo(activeRef.current, null, true, carets.current.get(activeRef.current));
    else showText();
    requestAnimationFrame(() => {
      const selection = editor.current?.capture();
      if (!selection) return;
      editor.current.insert(`\n${text}\n`, { start: selection.end, end: selection.end });
      setMessage('그림 메모를 같은 기록의 글에도 넣었습니다. 그림 원본은 유지됩니다.');
    });
  }
  async function changeLifecycle(target, lifecycleAction) {
    if (!loaded || savingRef.current) return;
    const local = latest.current.records.find(row => row.id === target.id);
    if (!local || hasLocalDraft(local) || local.saved?.revision !== target.revision) {
      setError('작성 중이거나 바뀐 기록입니다. 현재 내용을 저장·확인한 뒤 삭제·복구해 주세요.'); return;
    }
    savingRef.current = true; setSaving(true); setError('');
    try {
      await persist(latest.current);
      const saved = await onSaveChartSession({ recordId: target.id, expectedRevision: target.revision, lifecycleAction });
      if (!live.current) return;
      const next = receiveRecords(latest.current, [saved], customer.id, visits);
      replace(next); await pending.current;
      if (lifecycleAction === 'trash') {
        if (activeRef.current === saved.id) { setActiveId(null); activeRef.current = null; }
        setModal(null); setMessage('선택한 차트를 휴지통으로 옮겼습니다. 차트 휴지통에서 복구할 수 있습니다.');
      } else {
        setModal(null); setActiveId(saved.id); activeRef.current = saved.id; setMode('text'); goTo(saved.id);
        setMessage('차트를 원래 날짜와 내용으로 복구했습니다.');
      }
    } catch (failure) { setError(failure.message || '차트 삭제·복구를 마치지 못했습니다. 원본은 유지됩니다.'); }
    finally { savingRef.current = false; if (live.current) setSaving(false); }
  }
  function openReference(id = referenceId) {
    if (!loaded) return;
    if (editor.current) carets.current.set(activeRef.current, editor.current.capture());
    setReferenceId(referenceIds.has(id) ? id : referenceRecords[0]?.id ?? '');
    if (referenceDock) onReferenceDockOpen?.();
    else if (workspaceSidebar) {
      setSideTab('history');
      setSideOpen(true);
    } else {
      setMode('text');
      setReferenceOpen(true);
    }
  }
  function closeReference() {
    if (referenceDock) onReferenceDockClose?.();
    else if (workspaceSidebar) closeSide();
    else setReferenceOpen(false);
    requestAnimationFrame(() => editor.current?.focus(carets.current.get(activeRef.current)));
  }
  function closeSide() {
    setSideOpen(false);
    requestAnimationFrame(() => sideToggle.current?.focus({ preventScroll: true }));
  }
  function openCaptionDock() {
    setSideTab('caption');
    setSideOpen(true);
  }
  function renderReference() {
    return <aside className="dn-reference" aria-label="지난 저장 기록 참고">
      <header><strong>지난 저장 기록 · 읽기 전용</strong>{!workspaceSidebar && <button type="button" onClick={closeReference} aria-label="지난 저장 기록 닫기"><X size={18} /></button>}</header>
      <label>참고할 기록<select aria-label="참고할 저장 기록" value={reference?.id ?? ''} onChange={event => setReferenceId(event.target.value)}>
        <option value="" disabled>기록 선택</option>{referenceRecords.map(record => <option key={record.id} value={record.id}>{showDate(record.date)} · {clock(record.at)} · {record.author} · {record.origin === 'legacy' ? '기존' : laneName(record.origin)}</option>)}
      </select></label>
      <div className="dn-reference-body" tabIndex={0} aria-label="참고 기록 원문">
        {reference ? <><p className="dn-reference-meta">{showDate(reference.date)} · {reference.author} · 저장본 {reference.saved.revision ?? '기존'}<br />{reference.origin === 'legacy' ? '기존 상세 기록' : laneName(reference.origin)} · 작성 중 내용은 포함하지 않음</p><Read content={reference.draft.content} /><SavedImages content={reference.draft.content} /></>
          : <p role="status">{referenceRecords.length ? '선택한 기록을 현재 참고할 수 없습니다. 목록에서 다른 저장 기록을 선택해주세요.' : '참고할 다른 저장 기록이 없습니다.'}</p>}
      </div>
    </aside>;
  }
  function addToday() {
    if (!loaded) return;
    if (editor.current) carets.current.set(activeRef.current, editor.current.capture());
    // A historical visit stays historical. Today's new entry is unscoped unless
    // the selected visit actually occurred today; it never rewrites visit dates.
    const visit = visits.find((item) => item.id === visitId);
    const today = chartDay();
    const todayVisit = visit?.visitedAt && chartDay(visit.visitedAt) === today ? visitId : null;
    const text = startingMacro ? expandMacro(startingMacro.text, macroContext({ visitDate: today, customer: customer.name, author: actor.displayName ?? actor.name ?? '' })).replace(/\r\n?/g, '\n') : '';
    const current = latest.current.records.find(record => record.id === activeRef.current);
    const reusable = current && !current.saved && current.date === today && current.origin === ownLane && current.visitId === todayVisit;
    const sameTemplate = reusable && text && !hasPendingDrawingText(current)
      && textOf(current.draft.content.blocks) === text && !Object.values(current.draft.content.drawings).some(rows => rows.length);
    const content = text ? blank() : null;
    if (content) content.blocks = replaceRange(content.blocks, { start: 0, end: 0 }, text, () => crypto.randomUUID()).blocks;
    const result = reusable && (sameTemplate || content && !hasLocalDraft(current))
      ? { id: current.id, state: sameTemplate ? latest.current : changeRecord(latest.current, current.id, () => content) }
      : newRecord(latest.current, { actor, origin, visitId: todayVisit, date: today, content });
    const firstField = text.match(/^고객이 말한 내용:[ \t]*/m);
    const caret = firstField ? firstField.index + firstField[0].length : text.length;
    replace(result.state);
    setActiveId(result.id); activeRef.current = result.id; setMode(current => pcCompact && wide && current === 'both' ? 'both' : 'text'); setModal(null); setReturnTo(null); setSearch(''); goTo(result.id, null, true, { start: caret, end: caret });
  }
  function rememberCaptionReview(recordingScope, recordingId, lines) {
    if (!loaded || !captionReviewsReadable.current || recordingScope.customerId !== customer.id || recordingScope.visitId !== visitId) return;
    const id = captionChartId(recordingId);
    const visit = visits.find(item => item.id === visitId && !item.deletedAt);
    if (!id || !visit?.visitedAt || restrictedIds.has(id) || latest.current.records.some(record => record.id === id)) return;
    const previous = captionReviews.current.get(visitId);
    const next = captionReviewRecord({ recordingId, visitId, date: chartDay(visit.visitedAt), lines });
    if (next && previous?.id === id && readCaptionReview(previous)
      && JSON.stringify(previous.captionReview.rows) === JSON.stringify(next.captionReview.rows)
      && JSON.stringify(previous.draft.content.blocks) === JSON.stringify(next.draft.content.blocks)) return;
    if (next) captionReviews.current.set(visitId, next);
    else if (previous?.id === id) captionReviews.current.delete(visitId);
    else return;
    void persistCaptionReviews();
  }
  async function addCaptionDraft(text, recordingScope, recordingId) {
    if (recordingScope.customerId !== customer.id || recordingScope.visitId !== visitId) return false;
    const id = captionChartId(recordingId);
    const visit = visits.find(item => item.id === recordingScope.visitId && !item.deletedAt);
    if (!id || !visit?.visitedAt || !activeSession || !loaded || savingRef.current || restrictedIds.has(id)) return false;
    const existing = latest.current.records.find(record => record.id === id);
    if (existing && (existing.visitId !== visit.id || existing.legacy || existing.trashed || existing.remoteDeleted)) return false;
    const needsReviewRemoval = captionReviews.current.get(visitId)?.id === id;
    let selection;
    if (!existing) {
      if (!text.trim()) return false;
      const date = chartDay(visit.visitedAt);
      const content = blank();
      const macro = startingMacro ? expandMacro(startingMacro.text, macroContext({ visitDate: date,
        customer: customer.name, author: actor.displayName ?? actor.name ?? '' })).replace(/\r\n?/g, '\n') : '';
      const body = [macro, text.trim()].filter(Boolean).join('\n\n');
      content.blocks = replaceRange(content.blocks, { start: 0, end: 0 }, body, () => crypto.randomUUID()).blocks;
      replace(newRecord(latest.current, { actor, origin, visitId: visit.id, date, content, recordId: id }).state, false);
      selection = { start: body.length, end: body.length };
    }
    if (!existing || draftStorage === 'failed') await persist(latest.current);
    if (needsReviewRemoval) {
      captionReviews.current.delete(visitId);
      try { await persistCaptionReviews(); }
      catch { setError('반영 후 임시 자막 정리를 마치지 못했습니다. 저장된 차트는 그대로 유지됩니다.'); }
    }
    if (live.current && currentCaptionVisit.current === visit.id) {
      activeRef.current = id; setActiveId(id); setMode('text');
      goTo(id, null, true, selection);
      setMessage(existing ? '이 녹음을 반영한 차트를 열었습니다.' : '확인한 자막을 이 방문의 글 차트 초안에 넣었습니다. 저장하면 기록에 반영됩니다.');
    }
    return true;
  }
  async function openManagementDraft({ source, entries } = {}) {
    const owner = managementLive.current, snapshot = managementReceived.current;
    const current = () => {
      const context = managementLive.current, review = managementReceived.current;
      return live.current && context.key === owner.key && !context.blocked && !savingRef.current
        && review?.key === owner.key && review.source === source && review.revision === source?.revision
        && !managementRestricted(source, context.restrictedIds);
    };
    if (!owner.ready || !snapshot || managementRequest.current || !current() || !managementCaseCanOpen(source)) return false;
    const id = managementCaseRecordId(source.recordingId);
    const opened = openedManagementDrafts.get(notebook) ?? new Set();
    const result = prepareManagementCaseDraft(latest.current, {
      source, entries, currentSource: snapshot.source, actor, customerId: owner.customerId, visit: owner.visit,
      alreadyOpened: opened.has(id), reviewedPc: PC_STT_PREVIEW,
    });
    if (!result) return false;

    const request = {};
    managementRequest.current = request;
    try {
      if (result.created) {
        replace(result.state, false);
        opened.add(id);
        openedManagementDrafts.set(notebook, opened);
        await persist(result.state);
      } else if (!result.record.saved && draftStorage === 'failed') {
        await persist(latest.current);
      }
      if (!current()) return false;
      if (editor.current && activeRef.current) carets.current.set(activeRef.current, editor.current.capture());
      setReturnTo(null); setSearch(''); setCurrentDate(result.record.date);
      setActiveId(id); activeRef.current = id; setMode('text');
      if (!wide) setSideOpen(false);
      prepareRecordNavigation(id);
      const end = textOf(result.record.draft.content.blocks).length;
      setHistoryNavigation({ id, selection: result.created ? { start: end, end } : carets.current.get(id) });
      setMessage(result.created ? '확인한 내용을 이 방문의 관리케이스 초안에 열었습니다.' : '이 녹음의 기존 관리케이스 차트를 열었습니다.');
      return true;
    } catch {
      return false;
    } finally {
      if (managementRequest.current === request) managementRequest.current = null;
    }
  }
  function rememberWritingPosition() {
    if (returnTo || !activeRef.current || !editor.current) return;
    const selection = editor.current.capture();
    carets.current.set(activeRef.current, selection);
    const scrollport = chartScrollport();
    setReturnTo({ id: activeRef.current, selection, mode, page: historyPage,
      viewport: scrollport ? { width: scrollport.clientWidth, height: scrollport.clientHeight } : null,
      scrollTop: scrollport?.scrollTop ?? 0,
    });
  }
  function openFind(type) {
    rememberWritingPosition();
    setFindLimit(FIND_RESULT_LIMIT);
    setQuery('');
    setModal(type);
  }
  function expandRecord(id) {
    const record = visibleState.records.find(row => row.id === id);
    if (!record) return;
    setReadRecordIds(ids => textComparison
      ? [...ids.filter(openId => visibleState.records.some(row => row.id === openId && row.origin !== record.origin)), id]
      : [id]);
  }
  function jump(index, results = matches, term = search) {
    if (!results.length) return;
    const next = (index + results.length) % results.length;
    const { recordId, blockId } = results[next];
    setSearch(term.trim()); setHit(next); setModal(null); setMode('text');
    expandRecord(recordId);
    prepareRecordNavigation(recordId);
    setHistoryNavigation({ id: recordId, blockId });
  }
  function showHistoryDate(date) {
    readingAnchor.current = null;
    setSpotlight(null); setReadRecordIds(EMPTY_RECORDS); setSearch('');
    setHistoryPage({ ...RECENT_HISTORY, date });
    setModal(null); setMode('text');
    setHistoryNavigation({ date });
  }
  function loadOlderHistory() {
    if (!history.nextId) return;
    rememberWritingPosition();
    setHistoryPage(page => ({ ...page, limit: page.limit + CHART_HISTORY_PAGE_SIZE }));
    const next = visibleState.records.find(record => record.id === history.nextId);
    if (!next) return;
    readingAnchor.current = null;
    if (next.origin === focusLane || next.legacy || shownComparison) {
      setSpotlight(next.id);
      setHistoryNavigation({ id: next.id });
    } else {
      setHistoryNavigation({ date: next.date });
    }
  }
  function readRecord(id) {
    rememberWritingPosition();
    setSearch('');
    expandRecord(id);
    prepareRecordNavigation(id);
    setHistoryNavigation({ id });
  }
  function closeRecord(id) {
    setReadRecordIds(ids => ids.filter(openId => openId !== id)); setSpotlight(id); setSearch('');
    requestAnimationFrame(() => nodes.current.get(id)?.querySelector('.dn-record-open')?.focus({ preventScroll: true }));
  }
  function showRecentHistory() {
    setHistoryPage(RECENT_HISTORY); setReadRecordIds(EMPTY_RECORDS); setSpotlight(null); setSearch('');
    setHistoryNavigation({ scrollTop: 0 });
  }
  function returnToWriting() {
    const target = returnTo;
    if (!target || !visibleState.records.some(record => record.id === target.id && !record.legacy)) {
      setReturnTo(null);
      return;
    }
    setHistoryPage(target.page); setSearch(''); setReadRecordIds(EMPTY_RECORDS);
    setActiveId(target.id); activeRef.current = target.id;
    setMode(target.mode === 'both' && wide ? 'both' : 'text');
    prepareRecordNavigation(target.id);
    setHistoryNavigation({ id: target.id, selection: target.selection, viewport: target.viewport, scrollTop: target.scrollTop });
    setReturnTo(null);
  }
  async function save({ navigationCurrent } = {}) {
    if (!loaded || savingRef.current || navigationCurrent && !navigationCurrent()) return false;
    if (navigationCurrent && (captionDraftDirty || pendingDrawingCount > 0)) {
      setError('녹취 초안이나 배치 전 그림 메모를 확인한 뒤 다시 저장해 주세요.');
      return false;
    }
    const saveStartedAt = performance.now(); let preparationMs = 0, commitMs = 0;
    savingRef.current = true; setSaving(true); setError(''); let savedCount = 0, failed = false, conflicted = false;
    const captures = latest.current.records.filter(record => !restrictedIds.has(record.id)).filter(dirty).map((record) => structuredClone(record));
    try {
      await persist(latest.current);
      preparationMs = performance.now() - saveStartedAt;
      for (const record of captures) {
        if (navigationCurrent && !navigationCurrent()) { failed = true; break; }
        if (overlaps(record)) {
          if (!navigationCurrent) { setConflictId(record.id); setModal('conflict'); }
          failed = true; conflicted = true; continue;
        }
        const commitStartedAt = performance.now();
        try {
          const saved = await onSaveChartSession(toSaveDraft(record));
          if (!live.current) return false;
          if (!saved) throw new Error('차팅 저장 결과를 확인하지 못했습니다. 입력은 초안에 유지됩니다.');
          replace(finishSave(latest.current, record.id, record.draft.content, saved)); savedCount++;
        } catch (failure) {
          failed = true;
          if (failure?.code === 'STALE_REVISION') {
            if (!navigationCurrent) { setConflictId(record.id); setModal('conflict'); }
            conflicted = true;
          }
          setError(failure?.message || '저장하지 못했습니다. 입력은 이 기기에 보관했습니다.');
        } finally { commitMs += performance.now() - commitStartedAt; }
      }
      await pending.current;
      if (navigationCurrent) await captionWrites.current;
      if (live.current) {
        const pendingCount = latest.current.records.filter(record => !restrictedIds.has(record.id) && hasPendingDrawingText(record)).length;
        const result = savedCount ? `${savedCount}건 이 기기에 저장했습니다.` : conflicted ? '겹친 수정은 원문 확인 후 저장할 수 있습니다.' : failed ? '저장하지 못한 입력은 초안으로 이 기기에 보관했습니다.' : pendingCount ? '' : '새로 저장할 내용이 없습니다.';
        setMessage([result, pendingCount ? `배치 전 그림 메모 ${pendingCount}건은 초안으로 보관했습니다.` : ''].filter(Boolean).join(' '));
      }
    } catch { failed = true; if (live.current) setError('초안 보관에 실패했습니다. 앱을 닫지 말고 저장을 다시 눌러 주세요.'); }
    finally {
      // One window-local measurement; no customer, text, identifier or error body.
      // Storage denial must not turn a completed chart save into a failure.
      try {
        sessionStorage.setItem('bc-chart-last-save-timing', JSON.stringify({ schema: 1,
          state: !live.current ? 'interrupted' : failed ? 'failed' : savedCount ? 'saved' : 'unchanged',
          recordCount: savedCount, preparationMs: Math.round(preparationMs), commitMs: Math.round(commitMs),
          totalMs: Math.round(performance.now() - saveStartedAt) }));
      } catch { /* Optional timing remains unavailable when session storage is denied. */ }
      savingRef.current = false; if (live.current) setSaving(false);
    }
    return !failed && live.current && (!navigationCurrent || navigationCurrent()
      && !latest.current.records.some(record => !restrictedIds.has(record.id) && hasLocalDraft(record)));
  }
  useLayoutEffect(() => {
    if (!onNavigationSaveChange) return;
    onNavigationSaveChange(navigationCurrent => actions.current.save({ navigationCurrent }));
    return () => onNavigationSaveChange(null);
  }, [onNavigationSaveChange]);
  async function openClassic(record) {
    try { await persist(latest.current); onDirtyChange?.(false); onClassic(record); }
    catch { /* Keep this editor open when its draft cannot be persisted. */ }
  }
  function keepBothOriginals() {
    if (!loaded || !conflict) return;
    const result = newRecord(latest.current, { actor, origin, visitId: conflict.visitId, date: conflict.date, content: conflict.draft.content });
    const withMemo = changePendingDrawingText(result.state, result.id, conflict.draft.pendingDrawingText ?? '');
    const records = withMemo.records.filter((row) => row.id !== conflict.id);
    if (conflict.saved) records.push(projectRecord(conflict.saved));
    replace({ records }); setActiveId(result.id); activeRef.current = result.id; setModal(null);
    setMessage('두 원문을 남겼습니다. 차트 저장을 눌러 별도 작성본을 저장해 주세요.');
  }
  async function changeMacros(updater) {
    const next = typeof updater === 'function' ? updater(macros) : updater;
    try { await api.current.save(customer.id, actor, next, 'macros'); if (live.current) setMacros(next); }
    catch { setError('문구 설정을 보관하지 못했습니다. 다시 저장해 주세요.'); }
  }
  const canBringText = loaded && Boolean(active && !active.legacy && !active.remoteDeleted) && mode !== 'image';
  const bringPreviousText = (record, block) => {
    if (!canBringText || !referenceIds.has(record.id)) return;
    const destination = active.id;
    setModal(null);
    requestAnimationFrame(() => {
      if (live.current && actions.current.loaded && activeRef.current === destination) editor.current?.insert(block.text);
    });
  };
  actions.current = {
    save, addToday, openFind, mode, loaded, surveyOpen, managementOpen: sideVisible && visibleSideTab === 'management',
    openRecordMenu, openClassic, edit, openReference, showDrawing, selectedTextToDrawing, readRecord, closeRecord,
    openConflict(id) { setConflictId(id); setModal('conflict'); },
    trash(saved) { setActionTarget(structuredClone(saved)); setModal('trash-confirm'); },
  };
  useEffect(() => {
    const key = (event) => {
      if (actions.current.surveyOpen || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || document.querySelector('dialog[open],[aria-modal=true]') || !actions.current.loaded || !(event.ctrlKey || event.metaKey)) return;
      const code = event.key.toLowerCase();
      const inManagement = event.target.closest?.('.dn-workbench-management, [data-tab="management"]')
        || actions.current.managementOpen && (event.target === document.body || event.target === document);
      if (inManagement) {
        if (code === 's') event.preventDefault();
        return;
      }
      if (code === 's' && !event.shiftKey) { event.preventDefault(); if (!event.repeat) void actions.current.save(); }
      if (event.target.closest?.('input,textarea,select') || actions.current.mode === 'image') return;
      if (code === 'f') { event.preventDefault(); actions.current.openFind('find'); }
      if (code === 'd' && !event.shiftKey) { event.preventDefault(); actions.current.addToday(); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, []);

  function openRecordMenu(event, record, keyboard = false) {
    if (!pcCompact || mobile || !loaded || saving || event.target.closest('input,textarea,[contenteditable="true"]')) return;
    if (keyboard && event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return;
    if (!keyboard && event.target.closest('.dn-read') && window.getSelection()?.toString()) return;
    const items = [
      { label: record.legacy ? '상세 입력 열기' : '글 차트 이어쓰기', disabled: !!record.remoteDeleted, run: () => record.legacy ? openClassic(record.saved) : edit(record.id) },
      ...(!record.legacy ? [{ label: '같은 기록의 그림 열기', disabled: !!record.remoteDeleted, run: () => showDrawing(record.id) }] : []),
      ...(referenceIds.has(record.id) ? [{ label: '저장본 참고', run: () => openReference(record.id) }] : []),
      ...(record.saved && !record.saved.deletedAt && canManageChartRecord(record.saved, actor) ? [{ label: '차트 삭제', danger: true, disabled: hasLocalDraft(record), run: () => { setActionTarget(structuredClone(record.saved)); setModal('trash-confirm'); } }] : []),
    ];
    const title = `${record.date} ${laneName(record.origin)} 차트 작업`;
    if (keyboard) recordMenu.keyboard(event, title, items); else recordMenu.open(event, title, items);
  }
  function renderRecord(record) {
    if (record.livePreview) return <section key={record.id} className="dn-record dn-live-preview" aria-label={`${record.date} ${laneName(record.origin)} 작성 중 미리보기`}>
      <header className="dn-record-meta"><span>{clock(record.at)}</span><span>{record.author}</span><strong>작성 중 · 아직 저장 안 됨</strong></header>
      <Read content={record.draft.content} />
    </section>;
    const editing = activeId === record.id && !record.legacy && loaded;
    const editorBody = editing ? <DocumentNoteEditor key={record.id} ref={editor} blocks={record.draft.content.blocks} onChange={(blocks) => update((content) => ({ ...content, blocks }))} macros={macros} context={context} toolbarTarget={pcCompact ? mode === 'both' ? null : quickTextToolsHost : toolbarHost} compact={pcCompact} onMacros={() => setModal('macros')} onDate={addToday} onSave={save} onUndo={(direction) => replace(stepRecord(latest.current, record.id, direction))} canUndo={!!record.draft.undo.length} canRedo={!!record.draft.redo.length} initialSelection={carets.current.get(record.id)} onSelection={(selection) => carets.current.set(record.id, selection)} mobile={mobile} saving={saving} onFocus={enterWriting} /> : null;
    return <ChartRecordCard key={record.id} record={record} actor={actor} editing={editing}
      located={spotlight === record.id} mobile={mobile} loaded={loaded} saving={saving} search={search}
      reduced={reducedHistory && record.saved && !record.remoteDeleted && !dirty(record)}
      expanded={readRecordIds.includes(record.id)} editorBody={editorBody}
      canReference={!mobile && referenceIds.has(record.id)} nodes={nodes} actions={actions} />;
  }
  const drawingEditable = Boolean(active && !active.legacy && !active.remoteDeleted);
  const drawingRecords = visibleState.records.filter(row => !row.legacy);
  const drawingMetadata = active && !active.legacy ? `${showDate(active.date)} · ${active.author}` : '';
  const drawingLink = drawingMetadata && <div className="dn-drawing-link">
    <span title={drawingMetadata}>{drawingMetadata}</span>
    <button type="button" onClick={showText}>같은 기록의 글로 돌아가기</button>
  </div>;
  const drawingMode = <div className="dc-mode dn-picture-mode" role="group" aria-label="그림 작업 방식">
    <button type="button" aria-pressed={!pictureComparison} onClick={() => setPictureComparison(false)}>그림 작성</button>
    <button type="button" aria-pressed={pictureComparison} onClick={() => { setPictureComparison(true); setTool('pan'); }}>PC·휴대폰 비교</button>
  </div>;
  const drawingRecord = mode !== 'text' && <div className="dn-image-record">
    <label>기록<select aria-label="그림 기록 선택" disabled={!loaded} value={activeId ?? ''} onChange={event => {
      setActiveId(event.target.value); activeRef.current = event.target.value; setTool('pan');
    }}>
      <option value="" disabled>작성본 선택</option>
      {drawingRecords.map(row => <option key={row.id} value={row.id}>{row.date} · {row.origin === 'pc' ? 'PC' : '휴대폰'} · {clock(row.at)}</option>)}
    </select></label>
    <button type="button" disabled={!loaded} onClick={() => { addToday(); setMode('image'); }}>오늘 새 그림</button>
  </div>;
  const drawingDomains = <div className="dc-domain" role="group" aria-label="관리 목적">
    {chartDomains.map(item => <button key={item.id} type="button" aria-pressed={domain === item.id}
      disabled={!drawingEditable && !surveyReference.form} onClick={() => {
        setDomainOverride({ key: domainKey(activeId), value: item.id }); setTool('pan'); setZoom(1);
      }}>
      {item.id === 'body' ? '체형' : item.id === 'skin' ? '피부' : '턱관절'}
    </button>)}
  </div>;
  const referenceOptions = surveyReference.surveys.length > 0;
  const drawingSurvey = (pcCompact ? Boolean(surveyApi) : surveyReferenceActive && (referenceOptions || surveyReference.loading || surveyReference.error)) &&
    <div className="dc-survey-reference">
      {(pcCompact || referenceOptions) && <label>그림에 표시할 설문 <select value={referenceOptions ? surveyReference.choice : ''}
        disabled={!surveyReferenceActive || !referenceOptions} onChange={event => {
          setDomainOverride(null); surveyReference.choose(event.target.value); setZoom(1);
        }}>
        <option value="">{referenceOptions ? '차팅 날짜까지 가장 최근 설문' : '표시할 설문 없음'}</option>
        {surveyReference.surveys.map(item => <option key={item.id} value={item.id}>{surveyWrittenLabel(item.writtenAt)} · {item.category === 'skin' ? '피부관리' : '체형관리'}</option>)}
        {referenceOptions && <option value="none">설문 표시 끄기</option>}
      </select></label>}
      {surveyReference.error ? <p role="alert" title={surveyReference.error}>{surveyReference.error}</p> : surveyReference.loading ? <small role="status">이 날짜의 설문 확인 중</small>
        : surveyReference.form && <small title="보라색 표시는 설문 원문입니다."><span className="dc-survey-mark-key" aria-hidden="true" />{surveyWrittenLabel(surveyReference.source?.writtenAt)} 설문 · 보라색 표시는 설문 원문입니다.</small>}
    </div>;
  const drawingSettings = (pcCompact || drawingEditable && tool !== 'pan') && <div className="dc-draw-settings">
    <label>표시<select aria-label="그림 증상" value={symptom.id} disabled={!drawingEditable || tool === 'pan'} onChange={event =>
      setSymptomIds(values => ({ ...values, [domain]: event.target.value }))}>
      {palette.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select></label>
    <label>강도<select aria-label="그림 표시 강도" value={severity} disabled={!drawingEditable || tool === 'pan'} onChange={event => setSeverity(Number(event.target.value))}>
      {[1, 2, 3, 4, 5].map(value => <option key={value}>{value}</option>)}
    </select></label>
    {(pcCompact || tool === 'text') && <input className="dn-drawing-memo-input" data-available={tool === 'text'} disabled={!drawingEditable || tool !== 'text'}
      aria-label="그림에 넣을 메모" placeholder="그림 메모" value={drawingText} onChange={event => setDrawingText(event.target.value)} />}
    {!pcCompact && <button type="button" onClick={() => setTool('pan')}>보기로 돌아가기</button>}
  </div>;
  const drawingMemoContents = drawingEditable && <>
    {drawingText.trim() && <div><span>배치 전: {drawingText}</span><button type="button" disabled={!loaded || saving} onClick={() => copyDrawingTextToNote(drawingText)}>배치 전 메모를 글에 복사</button></div>}
    {chartViews.flatMap(item => (active.draft.content.drawings[item.id] ?? []).filter(mark => mark.tool === 'text' && mark.text?.trim())
      .map(mark => <div key={`${item.id}:${mark.id}`}><span>{item.label} · {mark.text}</span><button type="button" disabled={!loaded || saving} onClick={() => copyDrawingTextToNote(mark.text)}>글에 복사</button></div>))}
    {!drawingText.trim() && !Object.values(active.draft.content.drawings).flat().some(mark => mark.tool === 'text' && mark.text?.trim()) && <p>그림에 작성한 메모가 여기에 표시됩니다.</p>}
  </>;
  const drawingMemos = drawingEditable && <details className="dn-drawing-memos" open={drawingMemosOpen} onToggle={event => setDrawingMemosOpen(event.currentTarget.open)}>
    <summary>그림 메모를 글에도 넣기</summary>
    {pcCompact ? <div className="dn-drawing-memos-content">{drawingMemoContents}</div> : drawingMemoContents}
  </details>;
  const menuGroups = [
    { label: '파일', icon: File, items: [
      { label: '오늘 날짜 · 새 기록', shortcut: 'Ctrl+D', run: addToday, disabled: !loaded },
      { label: '차트 저장', shortcut: 'Ctrl+S', allowInInput: true, run: save, disabled: !loaded || saving },
      { label: '상세 입력 열기', run: () => openClassic(null), disabled: !loaded || saving || voice?.recording },
      { label: `차트 휴지통 (${trashRecords.length})`, run: () => setModal('trash'), disabled: !loaded || saving },
    ] },
    { label: '편집', icon: NotePencil, items: [
      { label: '되돌리기', shortcut: 'Ctrl+Z', run: () => replace(stepRecord(latest.current, activeId, 'undo')), disabled: !loaded || !active?.draft.undo.length },
      { label: '다시 실행', shortcut: 'Ctrl+Y', run: () => replace(stepRecord(latest.current, activeId, 'redo')), disabled: !loaded || !active?.draft.redo.length },
      { label: '내용 찾기', shortcut: 'Ctrl+F', run: () => openFind('find') },
      { label: '날짜 찾기', run: () => openFind('date') },
      { label: '이전 기록에서 가져오기', run: () => setModal('previous'), disabled: !canBringText },
    ] },
    { label: '보기', icon: Eye, items: [
      { label: '글 차트', run: showText },
      { label: '그림 차트', run: () => showDrawing() },
      ...(!mobile && wide ? [{ label: '같은 기록의 글·그림 함께 보기', run: () => showDrawing(activeId, null, 'both') }] : []),
      ...(pcCompact ? [{ label: showReference ? '지난 저장 기록 닫기' : '지난 저장 기록 함께 보기', run: () => showReference ? closeReference() : openReference(), disabled: !loaded }] : []),
      { label: textComparison ? '상대 기기 글 차트 닫기' : 'PC·휴대폰 글 차트 비교', run: () => { setMode('text'); toggleComparison(); } },
      { label: '저장·연결 상태', run: () => setModal('status') },
    ] },
    { label: '서식', icon: TextAa, items: [
      { label: '문단 굵게', shortcut: 'Ctrl+B', run: () => editor.current?.toggleBold(), disabled: !loaded || !active || mode === 'image' },
      { label: '문구·매크로', run: () => setModal('macros'), disabled: !loaded },
      { label: '글자 크기·색상', run: () => quickTextToolsHost?.querySelector('input')?.focus(), disabled: !loaded || !active || mode === 'image' },
    ] },
  ];
  return <div className={`chart-document dc-root tl-root dn-root ${pcCompact ? 'dn-pc-compact' : ''} ${mobile ? 'dn-mobile' : ''} ${writing ? 'dn-writing' : ''} ${shownComparison ? 'dn-show-comparison' : 'dn-focus-device'} dn-own-${focusLane} ${restored || error ? 'dn-is-ready' : ''}`}><div className="dc-workspace">
    {pcCompact && <header className="dn-pc-toolbar" aria-label="차팅 작업 도구">
      <div className="dn-pc-command-row">
        <div className="dn-record-actions dn-pc-primary-actions" role="group" aria-label="차팅 주요 작업">
          <ChartToolButton className="dn-pc-find" icon={MagnifyingGlass} label="기록 찾기" disabled={!loaded || saving || surveyOpen} onClick={() => openFind('find')} />
          <ChartToolButton className="dn-pc-new" icon={CalendarPlus} label="오늘 날짜 · 새 기록" title={`오늘 날짜 · 새 기록 (Ctrl+D)${startingMacro ? ` · 기본 문구 ${startingMacro.alias}` : ''}`} disabled={!loaded || saving || surveyOpen} onClick={addToday}>
            <span>새 기록 <small>{chartDay().slice(5).replace('-', '/')}</small></span>
          </ChartToolButton>
          <ChartToolButton icon={Printer} label="차팅 A4 출력" disabled={!chartPrintReady || surveyOpen} onClick={() => capturePrint(false)} />
          <ChartToolButton className="dc-primary dn-pc-save" icon={FloppyDisk} label={saving ? '저장 중…' : '저장'} title="저장 (Ctrl+S)" disabled={!loaded || saving || surveyOpen} onClick={save} />
        </div>
        <div className="dn-pc-context-actions" role="group" aria-label="차팅 보기와 추가 도구">
        {customerPicker ?? <strong>{customer.name}</strong>}
        <WorkspaceMenuBar label="차트 메뉴" groups={menuGroups} enabled={activeSession&&!surveyOpen} />
        {captionSupported && loaded && captionDock && <LiveCaptionPanel key={visitId ?? ''} customerId={customer.id} visitId={visitId} dockHost={captionDock} client={voice.captionClient}
          workspaceDock={workspaceSidebar ? { visible: sideVisible && visibleSideTab === 'caption', open: openCaptionDock, close: closeSide } : undefined}
          {...(LOCAL_DISTRIBUTION && !PC_STT_PREVIEW && origin==='pc' && activeSession && actor.role==='director'
            ? { apiActor:actor, historyVisits:visits, onUse:addCaptionDraft, onDraftChange:setCaptionDraftDirty } : {})}
          recordingEnabled={consultation.recording} transcriptionEnabled={consultation.transcription} microphonePreference={consultation.microphone}
          {...(managementAvailable ? { storeId: actor.storeId, onManagementChange: receiveManagement } : {})}
          {...(PC_STT_PREVIEW ? { onDraftChange: setCaptionDraftDirty, assistanceEnabled:managementTab,
            cueFocus, onAssist:() => setSideTab('management') } : {})}
          visitLabel={captionVisitDate ? `${showDate(chartDay(captionVisitDate))} 방문` : null}
          receiptId={captionVisit?.selfIntakeSource?.id}
          {...(!LOCAL_DISTRIBUTION ? { recovery: readCaptionReview(captionReviews.current.get(visitId)),
            onReviewChange: rememberCaptionReview, reviewStorage: captionStorage, onRetryReview: persistCaptionReviews,
            onUse: addCaptionDraft, onDraftChange: setCaptionDraftDirty } : {})}
          blocked={saving || surveyOpen || voice.recording} />}
        <div className="dc-mode" role="group" aria-label="차트 표시 방식">
          <ChartToolButton icon={TextAlignLeft} label="글 차트" aria-pressed={!surveyOpen && mode === 'text'} onClick={showText} />
          <ChartToolButton icon={ImageSquare} label="그림 차트" aria-pressed={!surveyOpen && mode === 'image'} onClick={() => showDrawing()} />
          {!mobile && wide && <ChartToolButton icon={SidebarSimple} label="글·그림 함께 보기" aria-pressed={!surveyOpen && mode === 'both'} onClick={() => showDrawing(activeId, null, 'both')} />}
          {onSurveyLocked ? <ChartToolButton className="is-public-feature-locked" icon={ClipboardText} label="설문내역 · 유료 기능" title="설문 내역 · 유료 기능" aria-haspopup="dialog" disabled={!activeSession} onClick={onSurveyLocked}>
            <LockKey className="public-feature-lock-mark" size={12} aria-hidden="true" />
          </ChartToolButton> : surveyApi ? <ChartToolButton icon={ClipboardText} label="설문내역" title="설문 내역" aria-pressed={surveyOpen} disabled={!activeSession || !surveyActive} onClick={openSurveyHistory} />
            : <span className="dn-pc-unused-slot" aria-hidden="true" />}
        </div>
        <ChartToolButton icon={Trash} label="차트 휴지통" disabled={!loaded || saving || surveyOpen} onClick={() => setModal('trash')} />
        <button ref={pcToolsButton} type="button" aria-label="추가 차팅 도구" title="추가 차팅 도구" disabled={surveyOpen}
          aria-expanded={!surveyOpen && pcToolsOpen} aria-controls="pc-chart-tools" onClick={() => setPcToolsOpen(value => !value)}><DotsThree size={23} aria-hidden="true" /></button>
        <button className={`dn-pc-status ${error || draftStorage === 'failed' ? 'is-error' : ''}`} aria-label="차트 저장·연결 상태" title={`${shortStatus} · ${sharingStatus}`} onClick={() => setModal('status')}><span className="dn-status-full" aria-live="polite">{shortStatus}</span><span className="dn-status-short" aria-hidden="true">상태</span></button>
        </div>
      </div>
      <div className="dn-pc-options-row" aria-label="차팅 편집 옵션">
        <PcToolStrip onHost={setQuickDrawingToolsHost} className="dn-quick-drawing-tools" label="그림 도구" hidden={surveyOpen || mode === 'text' || pictureComparison} />
        <PcToolStrip onHost={setQuickTextToolsHost} className="dn-quick-text-tools" label="글 서식 도구" hidden={surveyOpen || mode !== 'text'} />
      </div>
    </header>}
    {surveyOpen&&<div className="dn-survey-pane" style={{flex:1,minHeight:0,overflow:'auto'}}><ChartSurveyHistory customer={customer} api={surveyApi}
      active={activeSession&&surveyActive} scopeKey={surveyScope} storeId={actor?.storeId} storeName={storeName}/></div>}
    <div className="dn-chart-pane" hidden={surveyOpen} inert={surveyOpen?true:undefined} style={{display:surveyOpen?'none':'contents'}}>
    {!LOCAL_DISTRIBUTION && !surveyOpen && voice?.supported && voice.platform === 'android' && !voice.recording && activeSession && <LiveCaptionRemoteControl />}
    {mobile && <div className="dn-mobile-context" hidden={mode === 'image'}>
      {writing && <button type="button" onClick={leaveWriting} aria-label="전체 보기로 돌아가기"><ArrowLeft size={18} />전체 보기</button>}
      <div><strong title={customer.name}>{customer.name}</strong><time aria-label={writing ? '현재 작성 날짜' : '현재 읽는 날짜'}>{showDate(writing && active ? active.date : currentDate)}</time></div>
      <button type="button" className={`dn-compact-status ${error ? 'is-error' : ''}`} aria-label="차트 저장·연결 상태" onMouseDown={event => event.preventDefault()} onClick={() => setModal('status')}>{shortStatus}</button>
    </div>}
    <div ref={pcToolsPanel} id="pc-chart-tools" className={`dn-auxiliary-tools${pcToolsOpen ? ' is-open' : ''}`}>
    <header className="dc-header"><div className="dc-customer"><UserCircle size={36} /><div><h1>{customer.name}</h1><small>{laneName(ownLane)} 글 차트 · 날짜순으로 이어 보기</small></div></div><button className="dn-details" disabled={!loaded || saving || voice?.recording} onClick={() => openClassic(null)}>상세 입력·녹음</button><div className="dc-mode" role="group" aria-label="차트 표시 방식"><button aria-pressed={!surveyOpen && mode === 'text'} onClick={() => { showText(); }}>글 차트</button><button aria-pressed={!surveyOpen && mode === 'image'} onClick={() => { showDrawing(); }}>그림 차트</button>{!mobile && wide && <button aria-pressed={!surveyOpen && mode === 'both'} onClick={() => showDrawing(activeId, null, 'both')}>글·그림 함께</button>}</div><button type="button" disabled={!loaded || saving} aria-label="차트 휴지통" onClick={() => setModal('trash')}><Trash size={18} />휴지통 {trashRecords.length || ''}</button></header>
    <div className={`dn-live-status is-${liveChart.state}`} role="status">{sharingStatus}{liveChart.previews.length > 0 && !textComparison && <button onClick={() => setTextComparison(true)}>상대 기기 작성 중 {liveChart.previews.length}건 보기</button>}</div>
    <div className="dn-navigation" hidden={mode === 'image'}><div className="dn-location"><CalendarBlank size={18} /><time aria-label="현재 읽는 날짜">{showDate(currentDate)}</time></div><button onClick={() => openFind('date')}><CalendarBlank size={18} />날짜 찾기</button><button onClick={() => openFind('find')}><MagnifyingGlass size={18} />내용 찾기</button><button className="dn-return" disabled={!returnTo} onClick={returnToWriting}>작성하던 곳으로</button>{!!search && <div className="dn-match-nav"><span>{search} · {matches.length ? hit + 1 : 0}/{matches.length}</span><button aria-label="이전 검색 결과" onClick={() => jump(hit - 1)} disabled={!matches.length}><CaretUp /></button><button aria-label="다음 검색 결과" onClick={() => jump(hit + 1)} disabled={!matches.length}><CaretDown /></button><button aria-label="검색 닫기" onClick={() => setSearch('')}><X /></button></div>}</div>
    <div className="dn-comparison-switch" hidden={mode === 'image'}><span>{textComparison ? 'PC · 휴대폰 원문 비교' : `${laneName(ownLane)} 기록에 집중`}</span><button aria-expanded={textComparison} onClick={toggleComparison}>{otherLane === 'pc' ? <Desktop size={18} /> : <DeviceMobile size={18} />}{textComparison ? `${laneName(otherLane)} 차트 닫기` : `${laneName(otherLane)} 차트 함께 보기`}</button></div>
    <div ref={setToolbarHost} className="dn-toolbar-host" hidden={mode === 'image'}>{!active && <div className="tl-format"><button className="dc-date-macro" disabled={!loaded} onClick={addToday}><CalendarPlus size={20} />오늘 날짜 · 새 기록<kbd>Ctrl+D</kbd></button></div>}</div>
    </div>
    {focusVisit && visitFocusResult?.focusVisit === focusVisit && (!active || visitFocusResult.date === active.date) && <div className="dn-visit-focus" role="status">
      <CalendarBlank size={17} aria-hidden="true" /> {showDate(visitFocusResult.date)} 방문{!visibleState.records.some(row => row.visitId === visitId && row.saved && !row.remoteDeleted) && ' · 저장된 차팅 없음'}
    </div>}
    {error && <p className="dn-error" role="alert">{error}{!loaded && <button onClick={() => setLoadAttempt((value) => value + 1)}>다시 확인</button>}</p>}
    {mode !== 'image' && (historyPage.date || (reducedHistory && !pcToolsOpen && pcCompact && (returnTo || search))) && <div className="dn-history-context">
      {historyPage.date && <>
        <span>{showDate(historyPage.date)} 기록</span>
        <button type="button" onClick={showRecentHistory}>최근 기록으로</button>
      </>}
      {pcCompact && !pcToolsOpen && search && <div className="dn-match-nav">
        <span>{search} · {matches.length ? hit + 1 : 0}/{matches.length}</span>
        <button type="button" aria-label="이전 검색 결과" onClick={() => jump(hit - 1)} disabled={!matches.length}><CaretUp /></button>
        <button type="button" aria-label="다음 검색 결과" onClick={() => jump(hit + 1)} disabled={!matches.length}><CaretDown /></button>
        <button type="button" aria-label="검색 닫기" onClick={() => setSearch('')}><X /></button>
      </div>}
      {pcCompact && !pcToolsOpen && returnTo && <button type="button" onClick={returnToWriting}>작성하던 곳으로</button>}
    </div>}
    <div className={`dn-reading-layout${workspaceSidebar ? ' has-workbench-rail' : showReference && !referenceDock ? ' has-reference' : ''}`}
      data-panel={workspaceSidebar && sideVisible ? 'open' : undefined}>
    <main ref={scroller} className={`tl-main dn-main ${mode === 'image' ? 'tl-image-mode' : mode === 'both' ? 'dn-together' : ''}`}>
      <section className="dn-document" data-chart-text-scroll={mode === 'both' ? true : undefined} hidden={mode === 'image'} aria-label="날짜 책갈피가 있는 연속 글 차트">{!days.length && <div className="dn-empty">‘오늘 날짜 · 새 기록’을 눌러 글이나 그림을 작성하세요. 저장한 기록은 날짜순으로 이어 보입니다.</div>}{days.map((day) => <section className="dn-day" key={day.date} tabIndex={-1} ref={(node) => { if (node) dates.current.set(day.date, node); else dates.current.delete(day.date); }}><div className="dn-date-line"><h2>{showDate(day.date)}</h2>{!textComparison && !!day[otherLane].length && <button className="dn-other-presence" onClick={() => { setTextComparison(true); goTo(day[otherLane][0].id); }}>{laneName(otherLane)} 기록 {day[otherLane].length}건 보기</button>}</div>{!!day.legacy.length && <div className="dn-legacy">{day.legacy.map(renderRecord)}</div>}<div className="dn-device-columns">{['pc', 'mobile'].map((lane) => <section key={lane} hidden={!shownComparison && (writing || !comparisonPresent) && lane !== focusLane} inert={!shownComparison && lane !== focusLane} aria-hidden={!shownComparison && lane !== focusLane ? true : undefined} className={`dn-device-column dn-lane-${lane} ${lane === focusLane ? 'dn-local-lane' : 'dn-remote-lane'} ${day[lane].length ? '' : 'is-empty'}`}><div className="dn-lane-content"><h3 className="dn-device-title">{lane === 'pc' ? <Desktop size={16} /> : <DeviceMobile size={16} />}{laneName(lane)}<span className="dn-lane-purpose">{lane === ownLane ? '이 기기 기록' : '다른 기기 기록'}</span></h3>{day[lane].length ? day[lane].map(renderRecord) : <p className="dn-empty-column">작성된 기록 없음</p>}</div></section>)}</div></section>)}
        {historyPage.date && !history.scopedCount && <p className="dn-empty">이 날짜에 표시할 기록이 없습니다.</p>}
        {!!history.remaining && <footer className="dn-history-more">
          <button type="button" onClick={loadOlderHistory}>{historyPage.date ? '이 날짜 기록 더 보기' : '이전 기록 더 보기'}</button>
          <span>{history.remaining}건 더 있음</span>
        </footer>}
      </section>
      <section className="dc-image-panel tl-image-panel" aria-label="그림 차트 작업" hidden={mode === 'text'}>
        {pcCompact ? <div className="dn-pc-drawing-context">
          <div className="dn-pc-drawing-record-row">
            {drawingMode}
            <div className="dn-pc-drawing-record-slot" data-comparing={pictureComparison}>{!pictureComparison && drawingRecord}</div>
            <div className="dn-pc-drawing-link-slot">{drawingLink}</div>
          </div>
          {!pictureComparison && <>
            <div className="dn-pc-drawing-view-row">
              {drawingDomains}
              <div ref={setPcDrawingViewHost} className="dn-pc-drawing-view-slot" />
              <div className="dn-pc-drawing-memo-slot">{drawingMemos}</div>
            </div>
            <div className="dn-pc-drawing-setting-row">{drawingSettings}{drawingSurvey}</div>
          </>}
        </div> : <>{drawingLink}{drawingMode}</>}
        <div className="dn-image-body" hidden={pictureComparison}>
          {!pcCompact && <>{drawingRecord}{(drawingEditable || surveyReference.form) && drawingDomains}{drawingSurvey}</>}
          {drawingEditable ? <DocumentDrawingWorkspace key={active.id} pairedBodyViews={pcCompact && mode === 'both'}
            toolsTarget={pcCompact && mode !== 'text' && !pictureComparison ? quickDrawingToolsHost : null}
            controlsTarget={pcCompact && mode !== 'text' && !pictureComparison ? pcDrawingViewHost : null}
            views={chartViews.filter(item => item.domain === domain)} view={view} onSelectView={id => setViewIds(values => ({ ...values, [domain]: id }))}
            content={active.draft.content} change={update} tool={loaded ? tool : 'pan'} setTool={setTool} symptom={symptom} severity={severity}
            textDraft={drawingText} onTextPlaced={() => setDrawingText('')} zoom={zoom} setZoom={setZoom} surveyForm={surveyReference.form} />
            : surveyReference.form ? <div className="dc-survey-drawing-preview" aria-label="설문 그림 미리보기">
              {chartViews.filter(item => domain === 'body' ? item.id === 'front' || item.id === 'back' : item.id === view.id).map(item =>
                <Drawing key={item.id} view={item} content={{ drawings: {} }} tool="pan" zoom={1} surveyForm={surveyReference.form} />)}
            </div> : <p className="dn-empty">작성본을 선택하거나 ‘오늘 새 그림’을 누르세요. 기존 그림은 글 차트의 ‘그림 표시 보기’와 ‘상세 입력’에서 확인할 수 있습니다.</p>}
          {!pcCompact && <>{drawingSettings}{drawingMemos}</>}
        </div>
        {pictureComparison && <DrawingComparison records={drawingRecords} views={chartViews} currentView={view} />}
      </section>
    </main>
    {recordMenu.element}
    {showReference && referenceDock && createPortal(renderReference(), referenceDock)}
    {showReference && !referenceDock && !workspaceSidebar && renderReference()}
    {workspaceSidebar ? <>
      <div className="chart-panel-rail">
        {loaded && activeSession && <ChartPanelToggle open={sideVisible} controls={sideId} buttonRef={sideToggle}
          onToggle={() => sideVisible ? closeSide() : setSideOpen(true)} />}
      </div>
      <aside id={sideId} className="dn-workbench-dock" aria-label="차트 참고 패널" aria-hidden={!sideVisible} inert={!sideVisible}
        onKeyDown={event => {
          if (event.key === 'Escape' && !event.defaultPrevented && !event.target.closest('textarea, input, select')) {
            event.preventDefault();
            closeSide();
          }
        }}>
        <div className="dn-workbench-tabs" role="tablist" aria-label="차트 참고"
          style={managementTab ? { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' } : undefined}
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            const tabs = [...event.currentTarget.querySelectorAll('[role="tab"]:not(:disabled)')];
            if (tabs.length < 2) return;
            const current = tabs.findIndex(tab => tab.dataset.tab === visibleSideTab);
            const offset = event.key === 'ArrowLeft' ? -1 : 1;
            const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + offset + tabs.length) % tabs.length;
            event.preventDefault();
            setSideTab(tabs[index].dataset.tab);
            tabs[index].focus();
          }}>
          <button type="button" role="tab" data-tab="caption" id={`${sideId}-caption-tab`} aria-controls={`${sideId}-caption`}
            aria-selected={visibleSideTab === 'caption'} tabIndex={visibleSideTab === 'caption' ? 0 : -1} disabled={!captionSupported} onClick={openCaptionDock}>
            <Waveform size={17} aria-hidden="true" />{LOCAL_DISTRIBUTION ? '상담 녹음' : '상담 녹취'}
          </button>
          <button type="button" role="tab" data-tab="history" id={`${sideId}-history-tab`} aria-controls={`${sideId}-history`}
            aria-selected={visibleSideTab === 'history'} tabIndex={visibleSideTab === 'history' ? 0 : -1} onClick={() => setSideTab('history')}>
            <ClockCounterClockwise size={17} aria-hidden="true" />지난 기록
          </button>
          {managementTab && <button type="button" role="tab" data-tab="management" id={sideId + '-management-tab'} aria-controls={sideId + '-management'}
            aria-selected={visibleSideTab === 'management'} tabIndex={visibleSideTab === 'management' ? 0 : -1} onClick={() => setSideTab('management')}>
            {PC_STT_PREVIEW ? '상담 보조' : '관리케이스'}
          </button>}
        </div>
        <div role="tabpanel" id={`${sideId}-caption`} aria-labelledby={`${sideId}-caption-tab`}
          hidden={visibleSideTab !== 'caption'} className="dn-workbench-caption" ref={setCaptionDock} />
        <div role="tabpanel" id={`${sideId}-history`} aria-labelledby={`${sideId}-history-tab`} hidden={visibleSideTab !== 'history'}>
          {showReference && renderReference()}
        </div>
        {managementAvailable && <div role="tabpanel" id={sideId + '-management'} aria-labelledby={managementTab ? sideId + '-management-tab' : undefined}
          hidden={visibleSideTab !== 'management'} className="dn-workbench-caption dn-workbench-management"
          onKeyDownCapture={event => {
            if (event.ctrlKey || event.metaKey) {
              if (event.key.toLowerCase() === 's') event.preventDefault();
              event.stopPropagation();
            }
          }}>
          <Suspense fallback={<p role="status">관리케이스를 여는 중입니다.</p>}>
            <ManagementCasePanel source={managementSource}
              onFindLine={id => {
                if (!managementSource?.lines.some(row=>row.id===id)) return;
                setCueFocus({id,recordingId:managementSource.recordingId}); openCaptionDock();
              }}
              existing={PC_STT_PREVIEW && !!managementSource && state.records.some(r => r.id === managementCaseRecordId(managementSource.recordingId))}
              enabled={managementTab} disabled={managementBlocked} onOpenDraft={openManagementDraft} onOpenTranscript={openCaptionDock} />
          </Suspense>
        </div>}
      </aside>
    </> : pcCompact && captionSupported && <aside className="live-caption-dock" ref={setCaptionDock} aria-label={LOCAL_DISTRIBUTION ? '상담 녹음 패널' : '상담 녹음과 자막 패널'} />}
    </div>
    <footer className="dc-footer dn-footer">{message && <p className="dc-feedback" role="status">{message}</p>}<div className="dc-footer-main"><span className={`dc-save-status tone-${draftStorage === 'failed' ? 'danger' : syncPresentation?.tone ?? 'attention'}`} role="status" title={syncPresentation?.detail}>{count ? `작성 중 ${count}건 · ${draftStorage === 'failed' ? '초안 보관 실패' : draftStorage === 'saving' ? '초안 보관 중' : '초안 기기 보관'}` : syncPresentation?.label ?? '저장할 변경 없음 · PC 확인 전'}</span><button className="dc-primary" disabled={!loaded || saving} onClick={save}><FloppyDisk size={20} />{saving ? '저장 중…' : '차트 저장'}<kbd>Ctrl+S</kbd></button></div></footer>
    {modal && <Modal title={{ date: '날짜 책갈피', find: '차트 내용 찾기', macros: '매크로 · 문구와 자동 정보', previous: '이전 기록에서 가져오기', conflict: '겹친 수정 · 원문 확인', status: '차트 저장·연결 상태', trash: '차트 휴지통', 'trash-confirm': '차트 삭제' }[modal]} wide={modal === 'conflict' && conflict} onClose={() => { if (!saving) setModal(null); }} footer={modal === 'trash-confirm' && actionTarget ? <><button disabled={saving} onClick={() => setModal(null)}>취소</button><button className="dc-primary" disabled={!loaded || saving} onClick={() => changeLifecycle(actionTarget, 'trash')}>휴지통으로 이동</button></> : modal === 'conflict' && conflict && conflict ? <><button onClick={() => setModal(null)}>나중에 확인</button><button className="dc-primary" disabled={!loaded} onClick={keepBothOriginals}>내 내용도 별도 작성본으로 보관</button></> : null}>
      {['trash', 'trash-confirm'].includes(modal) && error && <p className="dn-error" role="alert">{error}</p>}
      {modal === 'trash-confirm' && actionTarget && <div className="dn-trash-confirm"><p><strong>{customer.name} · {showDate(projectRecord(actionTarget, visits).date)}</strong></p><p>이 차트의 글·그림을 함께 휴지통으로 옮깁니다. 예약·수납·이용권은 유지되며, 차트 휴지통에서 복구할 수 있습니다.</p><Read content={projectRecord(actionTarget, visits).draft.content} /><p>작성 중인 내용이 있으면 먼저 저장해 주세요.</p></div>}
      {modal === 'trash' && <div className="dn-trash-list"><p>이 고객의 삭제한 차트입니다. 자동으로 영구 삭제하지 않습니다.</p>
        {!trashRecords.length && <p role="status">휴지통이 비어 있습니다.</p>}
        {trashRecords.map(record => <section key={record.id} data-trash-record-id={record.id}><header><strong>{showDate(record.date)} · {record.author}</strong><small>{showDate(chartDay(record.saved.deletedAt))} 삭제</small></header>
          <div><button type="button" aria-expanded={trashPreviewId === record.id} onClick={() => setTrashPreviewId(value => value === record.id ? null : record.id)}>내용 확인</button>
            <button type="button" disabled={!loaded || saving || hasLocalDraft(record) || !canManageChartRecord(record.saved, actor)} onClick={() => changeLifecycle(record.saved, 'restore')}>차트 복구</button>
            {hasLocalDraft(record) && <button type="button" onClick={() => { setConflictId(record.id); setModal('conflict'); }}>겹친 초안 확인</button>}</div>
          {trashPreviewId === record.id && <><Read content={projectRecord(record.saved).draft.content} /><SavedImages content={projectRecord(record.saved).draft.content} /></>}
        </section>)}
      </div>}
      {modal === 'status' && <div className="dn-status-details"><p>{error || (count ? `작성 중 ${count}건 · ${draftStorage === 'saving' ? '초안 보관 중' : '아직 차트 저장 전'}` : syncPresentation?.label ?? '저장할 변경 없음 · PC 확인 전')}</p>{message && <p>{message}</p>}{pendingDrawingCount > 0 && <p>그림에 아직 배치하지 않은 메모 {pendingDrawingCount}건이 있습니다. 기기 초안 보관이 완료되면 다시 열어 이어 쓸 수 있습니다. 그림에 배치한 뒤 차트를 저장해야 정식 기록에 포함됩니다.</p>}<p>{sharingStatus}</p><p>{syncPresentation?.detail}</p>{liveChart.previews.length > 0 && <button onClick={() => { setModal(null); leaveWriting(); setTextComparison(true); }}>상대 기기 작성 중 {liveChart.previews.length}건 보기</button>}</div>}
      {['date', 'find'].includes(modal) && <div className="dn-finder">
        <div className="dn-find-modes" role="group" aria-label="기록 찾는 방법">
          <button type="button" aria-pressed={modal === 'find'} onClick={() => openFind('find')}>내용</button>
          <button type="button" aria-pressed={modal === 'date'} onClick={() => openFind('date')}>날짜</button>
        </div>
        <label>{modal === 'date' ? '날짜 또는 연·월' : '찾을 내용'}<input key={modal} autoFocus aria-label={modal === 'date' ? '날짜 책갈피 검색' : '차트 내용 검색'}
          placeholder={modal === 'date' ? '2026-09 또는 20260924' : '예: 어깨'} value={query}
          onChange={event => { setQuery(event.target.value); setFindLimit(FIND_RESULT_LIMIT); }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            if (modal === 'find' && found.length) { event.preventDefault(); jump(0, found, query); }
            else if (modal === 'date' && bookmarks.length === 1) { event.preventDefault(); showHistoryDate(bookmarks[0].date); }
          }} /></label>
        {modal === 'find' && <p role="status">{query.trim() ? `${found.length}개 결과` : '기록에 들어 있는 일부 단어를 입력해 보세요.'}</p>}
        <div className="dn-result-list">
          {modal === 'date' ? bookmarks.slice(0, findLimit).map(day => <button type="button" key={day.date} onClick={() => showHistoryDate(day.date)}>{showDate(day.date)}</button>)
            : found.slice(0, findLimit).map((result, index) => <button type="button" key={`${result.recordId}:${result.blockId}:${result.start}`} onClick={() => jump(index, found, query)}>
              <small>{showDate(result.date)}</small><span><Highlight text={result.text.slice(Math.max(0, result.start - 25), result.start + query.length + 65)} term={query} /></span>
            </button>)}
        </div>
        {(modal === 'date' ? bookmarks.length : found.length) > findLimit &&
          <button type="button" onClick={() => setFindLimit(value => value + FIND_RESULT_LIMIT)}>검색 결과 더 보기</button>}
        {(modal === 'date' || query.trim()) && !(modal === 'date' ? bookmarks.length : found.length) && <p>일치하는 기록이 없습니다.</p>}
      </div>}
      {modal === 'macros' && <DocumentMacroPanel macros={macros} setMacros={changeMacros} context={context} canInsert={canBringText} onPrevious={() => setModal('previous')} onInsert={(text) => { setModal(null); requestAnimationFrame(() => editor.current?.insert(text)); }} onDate={addToday} startingMacro={startingMacro} />}
      {modal === 'previous' && <PreviousChartText records={referenceRecords.filter(record => record.date <= active?.date)} onChoose={bringPreviousText} />}
      {modal === 'conflict' && conflict && (conflict ? <><p>같은 작성본의 수정이 겹쳤습니다. 내 내용을 별도 작성본으로 보관할 수 있습니다.</p><div className="dn-comparison"><section><h3>작성 중인 내 내용</h3><Read content={conflict.draft.content} /><SavedImages content={conflict.draft.content} /></section><section><h3>현재 저장된 내용</h3>{conflict.saved && <><Read content={projectRecord(conflict.saved).draft.content} /><SavedImages content={projectRecord(conflict.saved).draft.content} /></>}</section></div></> : <p>기록을 새로 받은 뒤 다시 확인해 주세요. 작성한 내용은 기기에 보관됩니다.</p>)}
    </Modal>}
    </div>
    {printSnapshot&&<ChartRecordPrintPreview snapshot={printSnapshot.paper} active={chartPrintReady&&!surveyOpen}
      isCurrent={()=>printIsCurrent(printSnapshot.owner)} onClose={()=>setPrintSnapshot(null)} onBlank={()=>capturePrint(true)}/>}
  </div></div>;
}
