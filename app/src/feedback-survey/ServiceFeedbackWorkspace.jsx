import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ChartUtilityDialog } from '../ChartUtilityDialog.jsx';
import { useExitDraftPreparation } from '../useExitDraftPreparation.js';
import { useServiceFeedbackSurveys } from '../useServiceFeedbackSurveys.js';
import { emptyServiceFeedbackAnswers, SERVICE_FEEDBACK_QUESTIONS, SERVICE_FEEDBACK_QUESTION_VERSION, makeServiceFeedbackCommand } from '../domain/serviceFeedbackSurvey.js';
import { ServiceFeedbackPaper } from './ServiceFeedbackPaper.jsx';
import './serviceFeedbackWorkspace.css';

const fingerprint = editor => JSON.stringify([editor.answers, editor.pendingCommand]);
const when = at => new Date(at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });
export function ServiceFeedbackWorkspace({ api, active, scopeKey, ownerKey, programs = [], onClose, onDirtyChange, onPrepareExitChange, print = () => window.print() }) {
  const operations = useServiceFeedbackSurveys({ api, active, scopeKey });
  const [stage, setStage] = useState('list'), [list, setList] = useState(null), [editor, setEditor] = useState(null), [restorable, setRestorable] = useState(null);
  const [websiteList, setWebsiteList] = useState(null);
  const [preview, setPreview] = useState(null), [ready, setReady] = useState(false), [blocked, setBlocked] = useState(false), [message, setMessage] = useState(''), [printHint,setPrintHint]=useState('');
  const live = useRef(null), heading = useRef(null), allowedPrint = useRef(null), recordSequence = useRef(0);
  const dirty = !!editor && fingerprint(editor) !== editor.checkpoint;
  const ownEditor = editor?.ownerKey === ownerKey ? editor : null;
  const previewKey = preview ? JSON.stringify([preview.scopeKey, preview.ownerKey, preview.website === true, preview.record?.id ?? 'blank']) : null;
  live.current = { api, active, scopeKey, ownerKey, editor, preview, ready, previewKey, print };
  const currentPreview = () => { const now = live.current; return now.active && now.preview && now.preview.scopeKey === now.scopeKey && now.preview.ownerKey === now.ownerKey && now.preview.api === now.api; };
  const showPreview = !!currentPreview();
  useLayoutEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const block = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', block); return () => window.removeEventListener('beforeunload', block);
  }, [dirty]);
  async function load() {
    const result = await operations.run('load', async source => ({ items: await source.list(), draft: await source.loadDraft() }));
    if (result.current && !result.error) { setList({ scopeKey, api, items: result.value.items }); setRestorable(result.value.draft); }
  }
  useEffect(() => { recordSequence.current++; allowedPrint.current = null; setPreview(null); setWebsiteList(null); setReady(false); setStage('list'); setBlocked(false); setPrintHint(''); setMessage(''); if (active) void load(); }, [api, active, scopeKey, ownerKey]);
  useLayoutEffect(() => { const dialog=heading.current?.closest('dialog');if(dialog)dialog.scrollTop=0;heading.current?.focus({ preventScroll: true }); }, [stage]);
  async function prepareExit() {
    const now = live.current, value = now.editor;
    if (!value || fingerprint(value) === value.checkpoint) return true;
    if (operations.busy) return false;
    if (!now.active || value.ownerKey !== now.ownerKey) return false;
    const source = { ...value, answers: structuredClone(value.answers), pendingCommand: value.pendingCommand ? structuredClone(value.pendingCommand) : null };
    const result = await operations.run('checkpoint', currentApi => currentApi.saveDraft({ answers: source.answers, questions: SERVICE_FEEDBACK_QUESTIONS,
      questionVersion: SERVICE_FEEDBACK_QUESTION_VERSION, pendingCommand: source.pendingCommand }));
    if (!result.current || result.error || live.current.editor !== value) return false;
    flushSync(() => setEditor({ ...value, checkpoint: fingerprint(value) })); return true;
  }
  useExitDraftPreparation(onPrepareExitChange, prepareExit);
  async function close() {
    if (operations.busy) { operations.setError('보관 결과를 확인하는 중입니다. 잠시 뒤 닫아주세요.'); return; }
    if (dirty) {
      if (!ownEditor || !active) { operations.setError('작성했던 직원과 매장을 확인한 뒤 후기를 보관하거나 닫아주세요.'); return; }
      if (!window.confirm('보관하지 않은 후기 답변이 있습니다. 작성 중인 답변을 버리고 닫을까요?')) return;
      const result = await operations.run('discard', source => source.clearDraft());
      if (!result.current || result.error) return;
    }
    setEditor(null); allowedPrint.current = null; setPreview(null); onClose();
  }
  function start(resume = false) {
    if (!active || operations.busy) return;
    if (dirty && !ownEditor) { operations.setError('이전 직원의 미보관 후기가 있습니다. 해당 직원으로 돌아가 보관해주세요.'); return; }
    const draft = resume ? restorable : null;
    if(draft&&(draft.questionVersion!==SERVICE_FEEDBACK_QUESTION_VERSION||JSON.stringify(draft.questions)!==JSON.stringify(SERVICE_FEEDBACK_QUESTIONS))){operations.setError('이전 양식의 초안입니다. 질문 원문을 덮어쓰지 않았습니다.');return;}
    if (!resume && (ownEditor || draft || restorable) && !window.confirm('작성 중인 후기 대신 새 후기를 작성할까요? 보관된 후기는 변경하지 않습니다.')) return;
    if (resume && ownEditor) { setStage('edit'); return; }
    const value = { ownerKey, answers: draft ? structuredClone(draft.answers) : emptyServiceFeedbackAnswers(), pendingCommand: draft?.pendingCommand ?? null, checkpoint: '' };
    value.checkpoint = fingerprint(value); setEditor(value); setStage('edit'); setMessage('');
  }
  function change(id, answer) {
    if (!ownEditor || !active || operations.busy || ownEditor.pendingCommand) return;
    setEditor({ ...ownEditor, answers: { ...ownEditor.answers, [id]: answer } });
  }
  async function loadWebsite(cursor) {
    if (!active || !api?.listWeb || operations.busy) return;
    const sequence = ++recordSequence.current;
    setWebsiteList(null); setMessage(''); setStage('website');
    const result = await operations.run('web-list', source => source.listWeb(cursor));
    if (result.current && !result.error && sequence === recordSequence.current) setWebsiteList({ scopeKey, ownerKey, api, data: result.value });
  }
  async function openRecord(id, website = false) {
    const sequence = ++recordSequence.current;
    const result = await operations.run('read', source => website ? source.readWeb(id) : source.read(id));
    if (result.current && !result.error && sequence === recordSequence.current) {
      if (!result.value) { operations.setError('이 후기의 보관 결과를 확인하지 못했습니다. 목록을 다시 확인해주세요.'); return; }
      setPreview({ record: result.value, blank: false, scopeKey, ownerKey, api, website }); setReady(false); setBlocked(false); setStage('preview');
    }
  }
  async function save() {
    if (!ownEditor || !active || operations.busy) return;
    let command = ownEditor.pendingCommand;
    try { command ??= makeServiceFeedbackCommand(ownEditor.answers); } catch (error) { operations.setError(error.message); return; }
    const value = { ...ownEditor, pendingCommand: command }; setEditor(value);
    const result = await operations.run('save', async source => { const stored = await source.save(command); await source.clearDraft(); return stored; });
    if (!result.current || result.error) return;
    setEditor(null); setRestorable(null); setMessage('후기를 이 매장 PC에 보관했습니다.');
    setPreview({ record: result.value, blank: false, scopeKey, ownerKey, api }); setReady(false); setBlocked(false); setStage('preview');
    void load();
  }
  async function editAfterFailure() {
    if (!ownEditor?.pendingCommand) return;
    const result = await operations.run('check-result', async source => { const record=await source.read(ownEditor.pendingCommand.id); if(record)await source.clearDraft();return record; });
    if (!result.current || result.error) return;
    if (result.value) { setEditor(null); setRestorable(null); setPreview({ record: result.value, blank: false, scopeKey, ownerKey, api }); setStage('preview'); setMessage('앞선 답변이 이미 보관되어 있습니다. 같은 후기를 새로 만들지 않았습니다.'); }
    else setEditor({ ...ownEditor, pendingCommand: null });
  }
  useEffect(() => {
    if(!active||stage!=='preview'||!currentPreview())return;
    const before = () => {
      if(!currentPreview())return;
      if (!currentPreview() || !live.current.ready || allowedPrint.current !== live.current.previewKey) {
        document.body.dataset.serviceFeedbackPrintBlocked = 'true';
        flushSync(() => { setBlocked(true); setPrintHint('후기 창의 인쇄 버튼으로 보관 내용과 출력 준비를 확인해주세요.'); });
      }
    };
    const after = () => { allowedPrint.current = null; delete document.body.dataset.serviceFeedbackPrintBlocked; if (currentPreview()) setBlocked(false); };
    window.addEventListener('beforeprint', before); window.addEventListener('afterprint', after);
    return () => { allowedPrint.current = null; delete document.body.dataset.serviceFeedbackPrintBlocked; window.removeEventListener('beforeprint', before); window.removeEventListener('afterprint', after); };
  }, [active,stage,previewKey,api]);
  async function requestPrint() {
    const chosen = live.current.preview;
    if (!showPreview || !ready || operations.busy) return;
    const result = await operations.run('print', async (source, current) => {
      if (chosen.blank) await source.checkCurrent();
      else {
        const stored = await (chosen.website ? source.readWeb(chosen.record.id) : source.read(chosen.record.id));
        if (JSON.stringify(stored) !== JSON.stringify(chosen.record)) throw Error('보관 원문이 바뀌었습니다. 목록에서 다시 확인해주세요.');
      }
      await document.fonts.ready;
      if (!current() || !currentPreview() || live.current.preview !== chosen || !live.current.ready) return;
      allowedPrint.current = live.current.previewKey; delete document.body.dataset.serviceFeedbackPrintBlocked; live.current.print();
    });
    if (result.current && result.error) allowedPrint.current = null;
  }
  const shownList = active && list?.scopeKey === scopeKey && list.api === api ? list.items : [];
  const shownWebsiteList = active && websiteList?.scopeKey === scopeKey && websiteList.ownerKey === ownerKey && websiteList.api === api ? websiteList.data : null;
  const paperRecord = preview?.website ? { ...preview.record, status: 'saved', inputMode: 'website' } : preview?.record;
  const readyFor = previewKey;
  const onReady = value => { if (live.current.previewKey === readyFor && currentPreview()) { setReady(value === true); if(value===true)setPrintHint(''); } };
  if (!active) return null;
  return <><ChartUtilityDialog title="관리 이용 후기" onClose={() => void close()}>
    <div className="service-feedback-workspace">
      <header><h3 ref={heading} tabIndex={-1}>매장 확인·보관용</h3><p>서비스에 대한 의견을 남겨주세요. 이 매장 PC에 보관하며 외부에 공개하지 않습니다.</p></header>
      {operations.error && <p role="alert">{operations.error}</p>}{printHint&&<p role="alert">{printHint}</p>}{message && <p role="status">{message}</p>}
      {stage === 'list' && <><div className="service-feedback-actions"><button type="button" disabled={operations.busy} onClick={() => start()}>새 후기 작성</button>
        {api?.listWeb && <button type="button" disabled={operations.busy} onClick={() => void loadWebsite()}>웹 접수 후기</button>}
        {(restorable || ownEditor) && <button type="button" disabled={operations.busy} onClick={() => start(true)}>작성 중인 후기 이어쓰기</button>}
        <button type="button" disabled={operations.busy} onClick={() => void load()}>목록 새로 확인</button>
        <button type="button" disabled={operations.busy} onClick={() => { setPreview({ record: { questions: SERVICE_FEEDBACK_QUESTIONS }, blank: true, scopeKey, ownerKey, api }); setReady(false); setBlocked(false); setStage('preview'); }}>빈 후기 양식</button></div>
        {!operations.busy && !operations.error && list?.scopeKey===scopeKey && list.api===api && !shownList.length && <p>아직 보관된 이용 후기가 없습니다.</p>}
        <div className="service-feedback-list">{shownList.map(record => <button type="button" key={record.id} disabled={operations.busy} onClick={() => void openRecord(record.id)}><strong>{record.answers.serviceUsed || '이용 관리 미응답'}</strong><span>{when(record.savedAt)} · 입력·보관 담당 {record.operator.displayName || '표시 이름 없음'}</span></button>)}</div></>}
      {stage === 'website' && <section aria-label="웹 접수 후기">
        <div className="service-feedback-actions">
          <button type="button" disabled={operations.busy} onClick={() => { operations.setError(''); setStage('list'); }}>PC 보관 후기로</button>
          <button type="button" disabled={operations.busy} onClick={() => void loadWebsite()}>목록 새로 확인</button>
        </div>
        <p>이 매장에 접수된 후기입니다. 사이트의 보관 기간 안에서 열 수 있습니다.</p>
        {operations.busy && !shownWebsiteList && <p role="status">웹 접수 후기를 불러오고 있습니다.</p>}
        {shownWebsiteList?.state === 'not_configured' && <p>선택한 매장 PC의 사이트 연결을 먼저 확인해 주세요.</p>}
        {shownWebsiteList?.state === 'connected' && !shownWebsiteList.items.length && <p>아직 웹으로 접수된 후기가 없습니다.</p>}
        <div className="service-feedback-list">{shownWebsiteList?.items.map(record => (
          <button type="button" key={record.id} disabled={operations.busy} onClick={() => void openRecord(record.id, true)}>
            <strong>웹 접수 후기</strong><span>{when(record.receivedAt)}</span>
          </button>))}
        </div>
        {shownWebsiteList?.nextCursor && <button type="button" disabled={operations.busy} onClick={() => void loadWebsite(shownWebsiteList.nextCursor)}>이전 후기 보기</button>}
      </section>}
      {stage === 'edit' && ownEditor && <form onSubmit={event => { event.preventDefault(); void save(); }}>
        <p className="service-feedback-status">{dirty ? '아직 보관하지 않은 답변이 있습니다.' : '작성 중인 후기입니다. 보관 버튼을 눌러 완료해주세요.'}</p>
        {SERVICE_FEEDBACK_QUESTIONS.map(question => <fieldset key={question.id} disabled={operations.busy || !!ownEditor.pendingCommand}><legend>{question.label}</legend>
          {question.kind === 'text' ? question.id === 'serviceUsed' ? <><input aria-label={question.label} maxLength={500} list="service-feedback-programs" value={ownEditor.answers[question.id]} onChange={event => change(question.id, event.target.value)}/><datalist id="service-feedback-programs">{programs.filter(program => !program.deletedAt).map(program => <option key={program.id} value={program.name}/>)}</datalist></>
            : <textarea aria-label={question.label} rows={3} maxLength={4000} value={ownEditor.answers[question.id]} onChange={event => change(question.id, event.target.value)}/>
            : <div className="service-feedback-options">{question.options.map(option => <label key={option.value}><input type="radio" name={question.id} checked={ownEditor.answers[question.id] === option.value} onChange={() => change(question.id, option.value)}/>{option.label}</label>)}<button type="button" onClick={() => change(question.id, null)}>선택 지우기</button></div>}
        </fieldset>)}
        <div className="service-feedback-actions"><button className="primary-button" type="submit" disabled={operations.busy}>매장에 보관·A4 보기</button>
          {ownEditor.pendingCommand && <button type="button" disabled={operations.busy} onClick={() => void editAfterFailure()}>보관 결과 확인·답변 수정</button>}
          <button type="button" disabled={operations.busy} onClick={async () => { if (await prepareExit()) { setStage('list'); setMessage('작성 중인 후기는 이 직원의 초안으로 보관했습니다.'); void load(); } }}>초안 보관·목록으로</button></div>
      </form>}
      {stage === 'preview' && showPreview && <><div className="service-feedback-actions"><span>{preview.blank ? '빈 후기 양식' : preview.website ? '웹 접수 후기 · A4' : '보관된 후기 · A4'}</span>
        <button type="button" disabled={operations.busy} onClick={() => { recordSequence.current++; allowedPrint.current = null; setPreview(null); setReady(false); setStage(preview.website ? 'website' : 'list'); }}>목록으로</button>
        <button type="button" className="primary-button" disabled={!ready || operations.busy} onClick={() => void requestPrint()}>인쇄·PDF 저장</button></div>
        <div className="service-feedback-paper-preview"><ServiceFeedbackPaper value={paperRecord} blank={preview.blank}/></div></>}
    </div>
  </ChartUtilityDialog>
    {stage === 'preview' && showPreview && !blocked && createPortal(<div id="service-feedback-print-document"><ServiceFeedbackPaper value={paperRecord} blank={preview.blank} onReady={onReady}/></div>, document.body)}
  </>;
}
