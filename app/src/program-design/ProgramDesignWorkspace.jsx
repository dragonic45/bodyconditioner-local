import { LOCAL_DISTRIBUTION } from "../domain/appEdition.js";
import { useEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { WorkspaceMenuBar } from '../WorkspaceMenuBar.jsx';
import { useExitDraftPreparation } from '../useExitDraftPreparation.js';
import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { createDesign, validateDesign, programDesignItem, bundleDesignItem, exportTemplate, importTemplate, designSourceWarnings, refreshDesignSources, getDesignAppearance, designAppearancePreset, formatDesignPrice } from './model.js';
import { createDesignDraftStore } from './draftStore.js';
import { DESIGN_FORMATS, prepareDesignImage, prepareDesignLayout, renderDesignPage, canvasPng, downloadDesignFile, designFilename } from './render.js';
import './programDesign.css';
import { ProgramCopyPanel } from './ProgramCopyPanel.jsx';

const scopeOf = (actor, edition, scopeKey) => JSON.stringify([edition, scopeKey, actor?.storeId, actor?.id, actor?.authGrantId, getStaffWorkRole(actor)]);
const ownerOf = (actor, edition, scopeKey) => JSON.stringify([edition, scopeKey, actor?.storeId, actor?.id, getStaffWorkRole(actor)]);
const allowed = (actor, edition) => actor?.authenticated === true && (edition === 'headquarters' ? getStaffWorkRole(actor) === 'hq' : ['director', 'hq'].includes(getStaffWorkRole(actor)));
const jsonBlob = value => new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });

function PointSize({ label, value, onChange }) {
  const [input, setInput] = useState(String(Math.round(value * 10) / 10));
  useEffect(() => setInput(String(Math.round(value * 10) / 10)), [value]);
  const commit = () => {
    const next = Number(input);
    if (input.trim() && Number.isFinite(next) && next >= 6 && next <= 144) {
      if (next !== Math.round(value * 10) / 10) onChange(next);
    } else setInput(String(Math.round(value * 10) / 10));
  };
  return <label>{label}<span className="program-design-point"><input aria-label={`${label} 크기(pt)`} type="number" min="6" max="144" step="1" value={input} onChange={event => setInput(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commit(); } }} /><span>pt</span></span></label>;
}

export function ProgramDesignWorkspace(props) {
  const { actor, edition = 'store', active = true, scopeKey = '' } = props;
  if (!allowed(actor, edition)) return <p role="status">로그인한 관리자 화면에서 제작물을 열어주세요.</p>;
  // A lock or renewed grant must not discard this account's in-memory edits.
  // A different account/store still receives a separate editor and draft scope.
  return <DesignEditor key={ownerOf(actor, edition, scopeKey)} {...props} edition={edition} active={active} scopeKey={scopeKey} />;
}

function DesignEditor({ actor, edition, active, scopeKey, programs = [], bundleApi = null, programCopyApi = null, adviceSummaryClient = null, programCopyConnection = null, storeName = '', onDirtyChange, onClose, onPrepareExitChange, dbName }) {
  const [documentValue, setDocumentValue] = useState(() => createDesign({ brand: storeName }));
  const [saved, setSaved] = useState(() => JSON.stringify(documentValue)), [revision, setRevision] = useState(0);
  const [drafts, setDrafts] = useState([]), [draftId, setDraftId] = useState(''), [bundles, setBundles] = useState([]);
  const [bundleError, setBundleError] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('');
  const [layout, setLayout] = useState(null), [layoutError, setLayoutError] = useState(''), [previewBusy, setPreviewBusy] = useState(false), [page, setPage] = useState(0);
  const [printImages, setPrintImages] = useState(null), [sourceSelection, setSourceSelection] = useState('');
  const [selectedItem, setSelectedItem] = useState(''), [history, setHistory] = useState([]);
  const [copyOpen, setCopyOpen] = useState(false);
  const [editorTab, setEditorTab] = useState('programs'), [previewZoom, setPreviewZoom] = useState('page');
  const root = useRef(null), canvasHost = useRef(null), fileInput = useRef(null), current = useRef(), mounted = useRef(false), working = useRef(false);
  const scope = scopeOf(actor, edition, scopeKey), dirty = JSON.stringify(documentValue) !== saved;
  current.current = { actor, active, scope, documentValue, revision, dirty, programs, bundles };
  const assertOwner = () => { if (!mounted.current || current.current.scope !== scope || !allowed(current.current.actor, edition)) throw new Error('계정이나 작업 화면이 바뀌었습니다. 현재 화면에서 다시 열어주세요.'); };
  const assertCurrent = () => { assertOwner(); if (!current.current.active) throw new Error('잠금을 해제한 뒤 작업을 이어주세요.'); };
  const store = useRef(null);
  const valid = () => mounted.current && current.current.active && current.current.scope === scope;
  const edit = patch => {
    if (working.current || !valid()) return;
    setHistory(previous => [...previous.slice(-19), documentValue]);
    setDocumentValue(value => ({ ...value, ...patch })); setMessage(''); setError('');
  };
  const replace = (value, nextRevision = 0, isSaved = false) => {
    setDocumentValue(value); setRevision(nextRevision); setSaved(isSaved ? JSON.stringify(value) : ''); setHistory([]); setPage(0); setSelectedItem(value.items[0]?.id ?? '');
  };
  const undo = () => {
    if (working.current || !valid() || !history.length) return;
    const previous = history.at(-1);
    setDocumentValue(previous); setHistory(values => values.slice(0, -1)); setMessage('직전 편집을 되돌렸습니다.'); setError('');
    if (!previous.items.some(row => row.id === selectedItem)) setSelectedItem(previous.items[0]?.id ?? '');
  };
  const task = async (action, preserveDraft = false) => {
    if (working.current) return false;
    working.current = true; setBusy(true); setError(''); setMessage('');
    try { preserveDraft ? assertOwner() : assertCurrent(); await action(); return true; }
    catch (failure) { if (valid()) setError(failure.message || '처리하지 못했습니다. 편집 내용은 유지됩니다.'); return false; }
    finally { working.current = false; if (mounted.current) setBusy(false); }
  };
  const refreshList = async () => { const next = await store.current.list(); if (valid()) setDrafts(next); };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    let cancelled = false, opened;
    try {
      opened = createDesignDraftStore({ actor, edition, scopeKey, assertCurrent: assertOwner, ...(dbName ? { dbName } : {}) }); store.current = opened;
      void opened.list().then(rows => { if (!cancelled && valid()) setDrafts(rows); })
        .catch(failure => { if (!cancelled && valid()) setError(failure.message); });
    } catch (failure) { setError(failure.message); }
    return () => { cancelled = true; opened?.close(); };
  }, [scope]);
  useEffect(() => { if (!active) setPrintImages(null); }, [active]);
  useEffect(() => {
    if (!bundleApi || !active) return;
    let cancelled = false;
    bundleApi.load().then(result => { if (!cancelled && valid()) { setBundles(result.bundles ?? []); setBundleError(''); } })
      .catch(() => { if (!cancelled && valid()) setBundleError('결합상품을 읽지 못했습니다. 단일 프로그램이나 직접 입력은 사용할 수 있습니다.'); });
    return () => { cancelled = true; };
  }, [bundleApi, scope, active]);
  useEffect(() => { onDirtyChange?.(dirty || busy); return () => onDirtyChange?.(false); }, [dirty, busy, onDirtyChange]);
  useEffect(() => {
    if (!dirty) return;
    const before = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', before); return () => window.removeEventListener('beforeunload', before);
  }, [dirty]);
  const save = (preserveDraft = false) => task(async () => {
    const original = current.current.documentValue;
    const result = await store.current.save(original, current.current.revision); assertOwner();
    setRevision(result.revision); setSaved(JSON.stringify(original)); await refreshList();
    setMessage('이 PC의 내 제작물에 저장했습니다. 다시 열어 계속 편집할 수 있습니다.');
  }, preserveDraft === true);
  // Locking prevents editing/exporting, but normal exit may preserve this
  // same account's existing local draft without changing any catalog record.
  useExitDraftPreparation(onPrepareExitChange, async () => !current.current.dirty || await save(true));
  useEffect(() => {
    let cancelled = false; setPreviewBusy(true); setLayoutError('');
    const timer = setTimeout(() => {
      prepareDesignLayout(documentValue).then(result => { if (!cancelled) { setLayout(result); setPage(index => Math.min(index, result.pages.length - 1)); } })
        .catch(failure => { if (!cancelled) { setLayout(null); setLayoutError(failure.message); } })
        .finally(() => { if (!cancelled) setPreviewBusy(false); });
    }, 160);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [documentValue]);
  useEffect(() => {
    const host = canvasHost.current; if (!host) return;
    host.replaceChildren(); if (!layout) return;
    try { const canvas = renderDesignPage(layout, page); canvas.setAttribute('aria-label', `제작물 ${page + 1}쪽 미리보기`); canvas.setAttribute('role', 'img'); host.appendChild(canvas); }
    catch (failure) { setLayoutError(failure.message); }
  }, [layout, page]);
  useEffect(() => { const done = () => setPrintImages(null); window.addEventListener('afterprint', done); return () => window.removeEventListener('afterprint', done); }, []);

  const confirmReplace = () => !dirty || window.confirm('저장하지 않은 제작물 변경이 있습니다. 현재 편집을 닫고 다른 제작물을 열까요?');
  const makeNew = () => { if (!working.current && confirmReplace()) replace(createDesign({ brand: storeName })); };
  const loadDraft = () => { if (!draftId || !confirmReplace()) return; void task(async () => { const result = await store.current.load(draftId); assertCurrent(); if (!result) throw new Error('이 제작물을 찾지 못했습니다. 현재 편집은 유지됩니다.'); replace(result.document, result.revision, true); setMessage('저장한 제작물을 열었습니다.'); }); };
  const openFile = async file => {
    if (!file || !confirmReplace()) return;
    await task(async () => {
      if (file.size > 8 * 1024 * 1024) throw new Error('8MB 이하의 제작물·서식 파일을 선택해주세요.');
      const raw = JSON.parse(await file.text()); assertCurrent();
      const template = raw.kind === 'bodyconditioner.program-template';
      let next = template ? { ...importTemplate(raw), brand: storeName } : validateDesign(raw);
      if (next.items.some(item => item.source && item.source.storeId !== actor.storeId)) throw new Error('다른 매장의 제작물입니다. 공통 서식 파일로 받아 현재 매장의 프로그램을 적용해주세요.');
      // Imported image pixels are decoded before adoption. Never adopt a partial file.
      await prepareDesignLayout(next); assertCurrent();
      next = { ...next, id: crypto.randomUUID() }; replace(next);
      setMessage(template ? '공통 서식을 열었습니다. 항목마다 현재 매장 프로그램을 연결하거나 가격을 직접 입력해주세요.' : '제작물 사본을 열었습니다. 내 제작물에 새로 저장할 수 있습니다.');
    });
  };
  const addSource = replaceId => {
    if (!sourceSelection) return;
    try {
      const [kind, ...rest] = sourceSelection.split(':'); const id = rest.join(':');
      const next = kind === 'program' ? programDesignItem(programs.find(row => row.id === id), actor.storeId) : bundleDesignItem(bundles.find(row => row.id === id), actor.storeId);
      const prior = documentValue.items.find(row => row.id === replaceId);
      const sameSource = prior?.source && ['kind', 'id', 'storeId'].every(key => prior.source[key] === next.source[key]);
      const item = { ...next, id: replaceId || next.id, description: prior?.description || next.description,
        ...(sameSource && Object.hasOwn(prior, 'priceDisplay') ? { priceDisplay: prior.priceDisplay } : {}) };
      edit({ items: replaceId ? documentValue.items.map(row => row.id === replaceId ? item : row) : [...documentValue.items, item] }); setSelectedItem(item.id);
    } catch (failure) { setError(failure.message); }
  };
  const addManual = () => { const item = { id: crypto.randomUUID(), name: '새 프로그램', category: '', description: '', priceKRW: null, durationMinutes: null, priceLabel: documentValue.layout === 'bundle' ? '결합상품 총액' : '1회', source: null }; edit({ items: [...documentValue.items, item] }); setSelectedItem(item.id); };
  const updateItem = patch => edit({ items: documentValue.items.map(item => item.id === selectedItem ? { ...item, ...patch } : item) });
  const item = documentValue.items.find(row => row.id === selectedItem);
  const appearance = getDesignAppearance(documentValue);
  const changeAppearance = patch => edit({ appearance: { ...appearance, ...patch } });
  const moveItem = delta => {
    if (!item) return;
    const index = documentValue.items.indexOf(item), target = index + delta;
    if (target < 0 || target >= documentValue.items.length) return;
    const items = [...documentValue.items]; [items[index], items[target]] = [items[target], items[index]]; edit({ items });
  };
  let warnings = [];
  try { warnings = designSourceWarnings(documentValue, programs, bundles, actor.storeId); }
  catch (failure) { warnings = [{ itemId: '', message: failure.message }]; }
  const copySourceError = item?.source ? warnings.find(warning => !warning.itemId || warning.itemId === item.id)?.message ?? '' : '';
  const copyContext = JSON.stringify([scope, documentValue.id, selectedItem, item, documentValue.title, copySourceError]);
  const checkCopySource = async () => {
    assertCurrent();
    const original = current.current.documentValue, selected = original.items.find(row => row.id === selectedItem);
    if (!selected) throw Object.assign(new Error('문구를 제안할 항목을 다시 선택해주세요.'), { code: 'PROGRAM_COPY_SOURCE_CHANGED' });
    if (!selected.source) return;
    let currentBundles = current.current.bundles;
    if (selected.source.kind === 'bundle' && bundleApi) {
      const latest = await bundleApi.load(); assertCurrent(); currentBundles = latest.bundles ?? []; setBundles(currentBundles);
    }
    if (current.current.documentValue !== original || designSourceWarnings({ ...original, items: [selected] }, current.current.programs, currentBundles, actor.storeId).length)
      throw Object.assign(new Error('연결한 프로그램의 원본이 바뀌었거나 사용할 수 없습니다. 최신 정보를 적용한 뒤 다시 확인해주세요.'), { code: 'PROGRAM_COPY_SOURCE_CHANGED' });
  };
  const freshSources = () => {
    try { const result = refreshDesignSources(documentValue, programs, bundles, actor.storeId); edit(result.document); setMessage(result.warnings.length ? '갱신할 수 없는 항목이 있습니다. 표시된 내용을 확인해주세요.' : '연결한 프로그램의 최신 정보로 갱신했습니다.'); }
    catch (failure) { setError(failure.message); }
  };
  const assertOutputSources = (value, currentBundles = current.current.bundles) => {
    assertCurrent();
    const issues = designSourceWarnings(value, current.current.programs, currentBundles, actor.storeId);
    if (issues.length) throw new Error('가격 미입력 또는 원본 변경 항목을 확인한 뒤 저장·출력해주세요.');
  };
  const confirmOutputSources = async value => {
    // Bundles have a separate loader; reread only when this output uses them.
    if (value.items.some(row => row.source?.kind === 'bundle') && bundleApi) {
      const latest = await bundleApi.load(); assertCurrent();
      const rows = latest.bundles ?? []; setBundles(rows); assertOutputSources(value, rows);
    } else assertOutputSources(value);
  };
  const prepareOutput = async () => {
    const value = validateDesign(current.current.documentValue);
    if (!value.brand.trim() || !value.title.trim() || !value.items.length || value.items.some(row => !row.name.trim())) throw new Error('매장명·제목과 출력할 프로그램을 입력해주세요.');
    await confirmOutputSources(value);
    const result = await prepareDesignLayout(value); assertCurrent(); return { value, result };
  };
  const exportPng = () => task(async () => {
    const { value, result } = await prepareOutput(), index = Math.min(page, result.pages.length - 1);
    const canvas = renderDesignPage(result, index, result.format.width), blob = await canvasPng(canvas); canvas.width = canvas.height = 1; assertCurrent();
    await confirmOutputSources(value);
    downloadDesignFile(blob, `${designFilename(value.name)}-${index + 1}.png`); setMessage('현재 쪽의 PNG 저장을 요청했습니다. 다운로드 폴더를 확인해주세요.');
  });
  const print = () => task(async () => {
    const { value, result } = await prepareOutput(), images = [];
    for (let index = 0; index < result.pages.length; index++) {
      assertCurrent(); const canvas = renderDesignPage(result, index, result.format.width); images.push(canvas.toDataURL('image/png')); canvas.width = canvas.height = 1;
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    assertCurrent(); flushSync(() => setPrintImages({ images, mm: result.format.mm }));
    try {
      await Promise.all([...document.querySelectorAll('.program-design-print img')].map(image => image.decode()));
      await confirmOutputSources(value);
      window.print(); setMessage('인쇄 창에서 PDF 저장 또는 프린터를 선택해주세요. A3 용지·배율 100%·여백 없음·머리글/바닥글 해제를 확인해주세요.');
    } catch (failure) { setPrintImages(null); throw failure; }
  });
  const exportJson = template => task(async () => {
    const value = template ? exportTemplate(documentValue) : validateDesign(documentValue); assertCurrent();
    downloadDesignFile(jsonBlob(value), `${designFilename(documentValue.name)}.${template ? 'bctemplate' : 'bcdesign'}.json`);
    setMessage(template ? '공통 서식 파일 저장을 요청했습니다. 가격·출처·매장명은 제외하며 문구·로고·사진은 포함합니다. 매장에서 ‘서식·제작물 열기’로 불러올 수 있습니다.' : '편집 가능한 제작물 파일 저장을 요청했습니다.');
  });
  const addImage = (key, file) => task(async () => { const value = await prepareDesignImage(file, { logo: key === 'logo' }); assertCurrent(); setHistory(previous => [...previous.slice(-19), documentValue]); setDocumentValue(previous => ({ ...previous, [key]: value })); });
  const close = async () => { if (working.current) return; if (dirty && !await save()) return; onClose?.(); };
  return <section ref={root} className="program-design-workspace" hidden={!active} inert={!active ? true : undefined} aria-label="포스터·메뉴판 제작">
    <header className="program-design-heading"><h1>{edition === 'headquarters' ? '공통 서식·포스터 제작' : '포스터·메뉴판 만들기'}</h1><span role="status">{busy ? '처리 중…' : dirty ? '편집 중 · 저장 전' : '저장된 상태'}</span>{onClose && <button onClick={close} disabled={busy}>저장하고 목록으로</button>}</header>
    <WorkspaceMenuBar label="제작 도구 메뉴" enabled={active && !busy} groups={[
      { label: '파일', items: [ { label: '새 제작물', run: makeNew }, { label: '내 제작물 저장', shortcut: 'Ctrl+s', allowInInput: true, run: save }, { label: '서식·제작물 열기', run: () => fileInput.current.click() }, { label: '편집 파일 저장', run: () => exportJson(false) }, { label: '공통 서식 파일 저장', run: () => exportJson(true) } ] },
      { label: '편집', items: [ { label: '되돌리기', disabled: !history.length, run: undo }, { label: '직접 입력 항목 추가', disabled: documentValue.items.length >= 50, run: () => { setEditorTab('programs'); addManual(); } }, { label: '연결한 프로그램 최신 정보 적용', run: freshSources } ] },
      { label: '출력', items: [ { label: '현재 쪽 PNG 저장', run: exportPng }, { label: '전체 인쇄·PDF 저장', run: print } ] },
    ]} />
    <div className="program-design-toolbar">
      <label>서식<select aria-label="서식" value={documentValue.layout} disabled={busy} onChange={event => edit({ layout: event.target.value })}><option value="menu">전체 메뉴판</option><option value="poster">프로그램 포스터</option><option value="bundle">결합상품 안내</option></select></label>
      <label>크기<select aria-label="크기" value={documentValue.format} disabled={busy} onChange={event => edit({ format: event.target.value })}>{Object.entries(DESIGN_FORMATS).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}</select></label>
      <button onClick={() => setEditorTab('style')} aria-pressed={editorTab === 'style'}>글자·배치</button>
      <label>강조색<input aria-label="강조색" type="color" value={documentValue.accent} disabled={busy} onChange={event => edit({ accent: event.target.value })} /></label>
      <button onClick={save} disabled={busy}>초안 저장</button><button onClick={exportPng} disabled={busy || previewBusy || !!layoutError}>PNG 저장</button><button onClick={print} disabled={busy || previewBusy || !!layoutError}>인쇄·PDF</button>
      {!LOCAL_DISTRIBUTION && programCopyApi && <button onClick={() => setCopyOpen(true)} disabled={busy || !item}>AI 문구 제안</button>}
      {!LOCAL_DISTRIBUTION && programCopyConnection?.pending && <span role="status">문구 AI 연결 확인 중…</span>}
      {!LOCAL_DISTRIBUTION && programCopyConnection?.message && <button onClick={programCopyConnection.retry} disabled={busy}>문구 AI 연결 다시 확인</button>}
      <button onClick={undo} disabled={busy || !history.length}>되돌리기</button>
    </div>
    <input ref={fileInput} type="file" accept=".json,.bctemplate,.bcdesign" hidden onChange={event => { const file = event.target.files[0]; event.target.value = ''; void openFile(file); }} />
    {error && <p className="program-design-error" role="alert">{error}</p>}{message && <p className="program-design-message" role="status">{message}</p>}
    {!LOCAL_DISTRIBUTION && programCopyConnection?.message && <p className="program-design-message" role="status">{programCopyConnection.message}</p>}
    {!LOCAL_DISTRIBUTION && programCopyApi && <ProgramCopyPanel api={programCopyApi} actor={actor} edition={edition} summaryClient={adviceSummaryClient} open={copyOpen} active={active && !busy} item={item} currentTitle={documentValue.title} contextKey={copyContext} sourceError={copySourceError} onCheckSource={checkCopySource} onClose={() => setCopyOpen(false)} onApply={proposal => {
      if (!valid() || working.current || proposal.contextKey !== copyContext) return false;
      edit({ ...(proposal.title !== undefined ? { title: proposal.title } : {}), ...(proposal.description !== undefined ? { items: documentValue.items.map(row => row.id === selectedItem ? { ...row, description: proposal.description } : row) } : {}) });
      setEditorTab(proposal.description !== undefined ? 'programs' : 'style');
      setMessage('선택한 문구를 반영했습니다. 상단 ‘되돌리기’로 취소할 수 있습니다. 원래 프로그램은 바뀌지 않습니다.'); return true;
    }} />}
    <div className="program-design-body">
      <aside className="program-design-editor" aria-label="제작물 편집">
        <div className="program-design-tabs" role="tablist" aria-label="편집 항목">{[['programs', '프로그램'], ['style', '문구·배치'], ['files', '파일']].map(([key, label], index, tabs) => <button key={key} id={`design-tab-${key}`} role="tab" aria-selected={editorTab === key} aria-controls={`design-panel-${key}`} tabIndex={editorTab === key ? 0 : -1} onClick={() => setEditorTab(key)} onKeyDown={event => {
          const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
          if (next !== null) { event.preventDefault(); setEditorTab(tabs[next][0]); event.currentTarget.parentElement.children[next].focus(); }
        }}>{label}</button>)}</div>
        <div id="design-panel-files" role="tabpanel" aria-labelledby="design-tab-files" hidden={editorTab !== 'files'}>
        <fieldset disabled={busy}><legend>제작물과 서식</legend>
          <label>내 제작물<select aria-label="저장된 제작물" value={draftId} onChange={event => setDraftId(event.target.value)}><option value="">저장한 제작물 선택</option>{drafts.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
          <div className="program-design-buttons"><button onClick={loadDraft} disabled={!draftId}>선택한 제작물 열기</button><button onClick={makeNew}>새로 만들기</button></div>
          <button onClick={() => fileInput.current.click()}>서식·제작물 열기</button>
          <button onClick={() => exportJson(true)}>공통 서식 파일 저장</button>
          <small>로고·사진·문구를 포함합니다. 매장 가격은 전달하지 않습니다.</small>
          <label>제작물 이름<input value={documentValue.name} maxLength={100} onChange={event => edit({ name: event.target.value })} /></label>
        </fieldset></div>
        <div id="design-panel-style" role="tabpanel" aria-labelledby="design-tab-style" hidden={editorTab !== 'style'}>
        <fieldset disabled={busy}><legend>글자 크기와 배치</legend>
          <button onClick={() => edit({ appearance: designAppearancePreset(documentValue.layout) })}>현재 서식의 추천 배치</button>
          <div className="program-design-grid">{[['titlePt', '큰 제목'], ['namePt', '프로그램명'], ['bodyPt', '설명'], ['pricePt', '가격']].map(([key, label]) => <PointSize key={key} label={label} value={appearance[key]} onChange={value => changeAppearance({ [key]: value })} />)}</div>
          <small>출력물의 글자 크기입니다(6–144pt). 숫자를 입력하고 Enter 또는 다른 항목을 누르면 반영됩니다.</small>
          <div className="program-design-grid"><label>문구 정렬<select aria-label="문구 정렬" value={appearance.align} onChange={event => changeAppearance({ align: event.target.value })}><option value="left">왼쪽</option><option value="center">가운데</option></select></label><label>항목 간격<select aria-label="항목 간격" value={appearance.spacing} onChange={event => changeAppearance({ spacing: event.target.value })}><option value="compact">좁게</option><option value="normal">기본</option><option value="roomy">넓게</option></select></label></div>
          {!documentValue.appearance && <label>기존 서식 전체 배율<select aria-label="글자 배율" value={documentValue.fontScale} onChange={event => edit({ fontScale: Number(event.target.value) })}>{[...new Set([.8, 1, 1.2, 1.4, documentValue.fontScale])].sort((a,b) => a-b).map(value => <option key={value} value={value}>{Math.round(value * 100)}%</option>)}</select></label>}
        </fieldset>
        <fieldset disabled={busy}><legend>제목과 안내</legend>
          <label>매장명<input value={documentValue.brand} maxLength={100} onChange={event => edit({ brand: event.target.value })} /></label>
          <label>큰 제목<textarea aria-label="큰 제목" rows={2} value={documentValue.title} maxLength={140} onChange={event => edit({ title: event.target.value })} /></label>
          <label>소개 문구<textarea aria-label="소개 문구" rows={2} value={documentValue.subtitle} maxLength={500} onChange={event => edit({ subtitle: event.target.value })} /></label>
          <label>하단 안내<textarea aria-label="하단 안내" rows={2} value={documentValue.footer} maxLength={500} onChange={event => edit({ footer: event.target.value })} /></label>
          <details><summary>로고·사진</summary>{['logo', 'photo'].map(key => <label key={key}>{key === 'logo' ? '로고' : '소개 사진'}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={event => { const file = event.target.files[0]; event.target.value = ''; if (file) void addImage(key, file); }} />{documentValue[key] && <button onClick={() => edit({ [key]: null })}>이 이미지 빼기</button>}</label>)}</details>
        </fieldset></div>
        <div id="design-panel-programs" role="tabpanel" aria-labelledby="design-tab-programs" hidden={editorTab !== 'programs'}>
        <fieldset disabled={busy}><legend>출력할 프로그램</legend>
          <label>등록된 항목<select aria-label="등록된 프로그램·결합상품" value={sourceSelection} onChange={event => setSourceSelection(event.target.value)}><option value="">프로그램 선택</option>{programs.filter(row => row.storeId === actor.storeId && !row.deletedAt && row.active !== false).map(row => <option key={`p:${row.id}`} value={`program:${row.id}`}>{row.name} · 1회</option>)}{bundles.filter(row => row.storeId === actor.storeId && !row.deletedAt && row.active !== false).map(row => <option key={`b:${row.id}`} value={`bundle:${row.id}`}>{row.name} · 결합상품</option>)}</select></label>
          <div className="program-design-buttons"><button disabled={!sourceSelection || documentValue.items.length >= 50} onClick={() => addSource(null)}>선택 항목 추가</button><button disabled={documentValue.items.length >= 50} onClick={addManual}>직접 입력</button></div>
          {bundleError && <p role="status">{bundleError}</p>}
          <ol className="program-design-items">{documentValue.items.map((row, index) => <li key={row.id}><button aria-pressed={row.id === selectedItem} onClick={() => setSelectedItem(row.id)}>{index + 1}. {row.name || '이름 입력'}</button></li>)}</ol>
          {item && <div className="program-design-item-editor">
            <div className="program-design-buttons"><button onClick={() => moveItem(-1)} disabled={documentValue.items[0] === item}>위로</button><button onClick={() => moveItem(1)} disabled={documentValue.items.at(-1) === item}>아래로</button><button onClick={() => { const remaining = documentValue.items.filter(row => row.id !== item.id); edit({ items: remaining }); setSelectedItem(remaining[0]?.id ?? ''); }}>제작물에서 빼기</button></div>
            <label>항목 이름<input value={item.name} maxLength={120} readOnly={!!item.source} onChange={event => updateItem({ name: event.target.value })} /></label>
            <label>항목 설명<textarea aria-label="항목 설명" rows={4} maxLength={2000} value={item.description} onChange={event => updateItem({ description: event.target.value })} /></label>
            <label>가격 표시<select aria-label="가격 표시" value={item.priceDisplay?.mode === 'range' ? 'range' : 'fixed'} onChange={event => updateItem({ priceDisplay:event.target.value === 'range'
              ? { mode:'range', minKRW:item.priceKRW ?? null, maxKRW:item.priceKRW ?? null } : null })}><option value="fixed">고정 금액</option><option value="range">가격대</option></select></label>
            <small>이 제작물에만 적용되며 판매·수납 금액은 바뀌지 않습니다.</small>
            <div className="program-design-grid">
            {item.priceDisplay?.mode === 'range' && <div className="program-design-grid program-design-price-range">
              <label>최저 금액(원)<input inputMode="numeric" type="number" min="0" step="1" value={item.priceDisplay.minKRW ?? ''} onChange={event => updateItem({ priceDisplay:{ ...item.priceDisplay, minKRW:event.target.value === '' ? null : Number(event.target.value) } })} /></label>
              <label>최고 금액(원)<input inputMode="numeric" type="number" min="0" step="1" value={item.priceDisplay.maxKRW ?? ''} onChange={event => updateItem({ priceDisplay:{ ...item.priceDisplay, maxKRW:event.target.value === '' ? null : Number(event.target.value) } })} /></label>
            </div>}
            <label>분류<input value={item.category} maxLength={60} readOnly={!!item.source} onChange={event => updateItem({ category: event.target.value })} /></label>
            {item.priceDisplay?.mode !== 'range' && <label>금액(원)<input inputMode="numeric" type="number" min="0" step="1" value={item.priceKRW ?? ''} readOnly={!!item.source} onChange={event => updateItem({ priceKRW: event.target.value === '' ? null : Number(event.target.value) })} /></label>}
            <label>금액 기준<select aria-label="금액 기준" value={item.priceLabel} disabled={!!item.source} onChange={event => updateItem({ priceLabel: event.target.value })}><option>1회</option><option>결합상품 총액</option><option>직접 입력</option></select></label>
            <label>시간(분)<input inputMode="numeric" type="number" min="0" step="1" value={item.durationMinutes ?? ''} readOnly={!!item.source} onChange={event => updateItem({ durationMinutes: event.target.value === '' ? null : Number(event.target.value) })} /></label>
            </div>
            {(item.composition || documentValue.layout === 'bundle') && <label>구성 안내<textarea aria-label="구성 안내" rows={2} maxLength={2000} value={item.composition ?? ''} readOnly={!!item.source} onChange={event => updateItem({ composition: event.target.value })} /></label>}
            <button disabled={!sourceSelection} onClick={() => addSource(item.id)}>선택한 프로그램으로 적용</button>
            {item.source && <small>연결한 상품의 이름·고정 금액·시간은 유지합니다. 설명과 홍보용 가격대를 편집할 수 있으며 실제 상품은 바꾸지 않습니다.</small>}
          </div>}
          {warnings.length > 0 && <div className="program-design-warnings" role="status"><strong>출력 전 확인</strong><ul>{warnings.map((warning, index) => <li key={index}>{warning.message}</li>)}</ul><button onClick={freshSources}>연결한 프로그램 최신 정보 적용</button></div>}
        </fieldset></div>
      </aside>
      <div className={`program-design-preview program-design-preview-${previewZoom}`} aria-label="제작물 미리보기">
        <div className="program-design-preview-toolbar"><button disabled={!page} onClick={() => setPage(value => value - 1)}>이전 쪽</button><span role="status">{previewBusy ? '미리보기 만드는 중…' : layout ? `${page + 1} / ${layout.pages.length}쪽` : '미리보기 확인 필요'}</span><button disabled={!layout || page >= layout.pages.length - 1} onClick={() => setPage(value => value + 1)}>다음 쪽</button><label>보기<select aria-label="미리보기 확대" value={previewZoom} onChange={event => setPreviewZoom(event.target.value)}><option value="page">전체 쪽</option><option value="width">너비 맞춤</option></select></label></div>
        {layoutError && <p role="alert">{layoutError}</p>}<div ref={canvasHost} className="program-design-canvas" aria-busy={previewBusy} />
        <details className="program-design-readable"><summary>출력 내용 글로 확인</summary><h2>{documentValue.title}</h2><p>{documentValue.subtitle}</p>{documentValue.items.map(row => <p key={row.id}>{row.name} · {formatDesignPrice(row)} · {row.priceLabel}<br />{row.composition && <>{row.composition}<br /></>}{row.description}</p>)}<p>{documentValue.footer}</p></details>
      </div>
    </div>
    {printImages && createPortal(<div className="program-design-print" style={{ '--program-design-print-width': printImages.mm.split(' ')[0], '--program-design-print-height': printImages.mm.split(' ')[1] }}><style>{`@page { size: ${printImages.mm}; margin: 0; }`}</style>{printImages.images.map((image, index) => <div key={index} className="program-design-print-page"><img src={image} alt={`제작물 ${index + 1}쪽`} /></div>)}</div>, document.body)}
  </section>;
}
