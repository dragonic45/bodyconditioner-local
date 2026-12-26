import { useEffect, useRef, useState } from 'react';
import { createUuidV4 } from './domain/clinic.js';
import { directoryWorkRole, directoryWorkStoreId } from './domain/masterStoreAccess.js';
import { inspectSupportImage } from './supportImagePreparation.js';
import { STORE_BUSINESS_VERIFICATION_SCHEMA, STORE_BUSINESS_VERIFICATION_MAX_BYTES, STORE_BUSINESS_VERIFICATION_CHUNK_BYTES,
  validateStoreBusinessVerificationInput, validateStoreBusinessVerificationResult } from './domain/storeBusinessVerification.js';
import './storeBusinessVerification.css';

const labels = { unsubmitted: '서류 제출 전', submitted: '본사 확인 중', 'needs-changes': '보완 요청', approved: '확인 완료' };
const canAccessStore = (connection, storeId) => directoryWorkRole(connection) === 'hq'
  ? connection.account?.scope?.allStores === true || connection.account?.scope?.storeIds?.includes(storeId)
  : directoryWorkRole(connection) === 'director' && directoryWorkStoreId(connection) === storeId;
const sameDocument = (left, right) => left && right && ['id', 'mediaType', 'size', 'sha256', 'chunkCount'].every(key => left[key] === right[key]);
const fail = () => { throw Object.assign(new Error('BUSINESS_DOCUMENT_INVALID'), { code: 'BUSINESS_DOCUMENT_INVALID' }); };
const encode = bytes => {
  let value = ''; for (let offset = 0; offset < bytes.length; offset += 16384) value += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return btoa(value);
};
const hash = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('');
const bounded = async promise => {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject({ code: 'UNCONFIRMED' }), 30000); })]); }
  finally { clearTimeout(timer); }
};
function inspect(bytes, mediaType) {
  if (mediaType === 'application/pdf') {
    if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') fail();
  } else inspectSupportImage(bytes, mediaType);
}
function failureText(failure, writing) {
  if (/FORBIDDEN|SESSION|AUTHORIZATION|LOGIN_REQUIRED/.test(failure?.code ?? '')) return '현재 계정의 권한을 확인하지 못했습니다. 다시 로그인한 뒤 서류 상태를 확인해주세요.';
  if (/REVISION_CONFLICT|STATE_INVALID/.test(failure?.code ?? '')) return '서류 상태가 변경되었습니다. 현재 상태를 다시 확인해주세요.';
  return writing ? '처리 결과를 확인하지 못했습니다. 같은 요청으로 다시 확인하거나 현재 상태를 읽어주세요.' : '서류를 확인하지 못했습니다. 잠시 후 다시 확인해주세요.';
}
function Preview({ preview, checked, onChecked, disabled }) {
  const [visible, setVisible] = useState(false), [failed, setFailed] = useState(false);
  return <section className="business-verification-preview" aria-label="사업자 서류 확인">
    <div><strong>{preview.name}</strong><span>{(preview.document.size / 1024).toFixed(1)} KB · {preview.document.mediaType === 'application/pdf' ? 'PDF' : '이미지'}</span></div>
    {preview.document.mediaType !== 'application/pdf' ? <img src={preview.url} alt="선택한 사업자등록증" onLoad={() => setVisible(true)} onError={() => { setFailed(true); setVisible(false); }} />
      : <p>PDF는 파일로 저장해 내용을 확인해주세요. 프로그램 안에서 자동으로 열지 않습니다.</p>}
    {failed && <p role="alert">이미지를 표시하지 못했습니다. 읽을 수 있는 파일로 다시 선택해주세요.</p>}
    <a className="business-verification-download" href={preview.url} download={preview.name} onClick={() => { if (preview.document.mediaType === 'application/pdf') setVisible(true); }}>문서 파일 저장</a>
    <label className="business-verification-check"><input type="checkbox" checked={checked} disabled={disabled || !visible} onChange={event => onChecked(event.target.checked)} />
      <span>이 매장의 사업자등록증 내용을 확인했습니다.</span></label>
  </section>;
}

function VerificationDetails({ api, connection, storeId, storeName, disabled = false, onDirtyChange, onChanged, initiallyOpen = false }) {
  const hq = directoryWorkRole(connection) === 'hq';
  const [opened, setOpened] = useState(initiallyOpen), [record, setRecord] = useState(null), [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(null), [checked, setChecked] = useState(false), [attempt, setAttempt] = useState(null);
  const [decision, setDecision] = useState(null), [note, setNote] = useState(''), [error, setError] = useState(''), [message, setMessage] = useState('');
  const [progress, setProgress] = useState('');
  const alive = useRef(false), gate = useRef(null), url = useRef(null), callbacks = useRef({});
  callbacks.current = { onDirtyChange, onChanged };
  const clearPreview = () => { if (url.current) URL.revokeObjectURL(url.current); url.current = null; setPreview(null); setChecked(false); };
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; gate.current = null; if (url.current) URL.revokeObjectURL(url.current); callbacks.current.onDirtyChange?.(false); };
  }, []);
  useEffect(() => { callbacks.current.onDirtyChange?.(busy || !!attempt || !!decision || preview?.source === 'local'); }, [busy, attempt, decision, preview]);
  useEffect(() => { if (initiallyOpen) void readStatus(); }, []);
  const current = token => alive.current && gate.current === token;
  async function call(command) {
    validateStoreBusinessVerificationInput({ schema: STORE_BUSINESS_VERIFICATION_SCHEMA, ...command });
    return validateStoreBusinessVerificationResult(await bounded(api.businessVerification({ connection, ...command })));
  }
  function accept(value) {
    if (value.organizationId !== connection.organizationId || value.storeId !== storeId || typeof value.state !== 'string') fail();
    setRecord(value); return value;
  }
  function confirmed(value, operation) {
    return operation.kind === 'submission'
      ? value.submission?.submissionId === operation.submissionId && sameDocument(value.submission?.document, operation.document)
      : value.revision > operation.command.expectedRevision && value.state === operation.command.state && value.review?.note === operation.command.note;
  }
  function finish(value, text) {
    setAttempt(null); setDecision(null); setNote(''); clearPreview(); setMessage(text); callbacks.current.onChanged?.(value);
  }
  async function readStatus() {
    if (disabled || gate.current) return;
    const token = {}; gate.current = token; setBusy(true); setError(''); setProgress('서류 상태를 확인하고 있습니다…');
    try {
      const value = await call({ action: 'status', storeId }); if (!current(token)) return;
      accept(value);
      if (attempt && confirmed(value, attempt)) finish(value, '현재 서류 상태를 확인했습니다: ' + labels[value.state]);
      else if (attempt && value.revision > attempt.expectedRevision) finish(value, '다른 처리가 반영되었습니다. 현재 서류 상태를 확인해주세요.');
      else if (attempt?.rejected && ['unsubmitted', 'needs-changes'].includes(value.state)) {
        setAttempt(null); clearPreview(); setMessage('현재 상태를 확인했습니다. 제출할 서류를 다시 선택해주세요.');
      }
      else if (preview?.source === 'server' && (value.submission?.submissionId !== preview.submissionId || value.revision !== preview.revision)) { clearPreview(); setDecision(null); }
    } catch (failure) { if (current(token)) setError(failureText(failure, false)); }
    finally { if (current(token)) { gate.current = null; setBusy(false); } }
  }
  async function selectFile(event) {
    const file = event.target.files?.[0]; event.target.value = '';
    if (!file || disabled || gate.current || attempt || !record || !['unsubmitted', 'needs-changes'].includes(record.state)) return;
    const token = {}; gate.current = token; setBusy(true); setError(''); setMessage(''); clearPreview();
    setProgress('선택한 서류를 확인하고 있습니다…');
    try {
      if (!['application/pdf', 'image/png', 'image/jpeg'].includes(file.type) || file.size < 1 || file.size > STORE_BUSINESS_VERIFICATION_MAX_BYTES) fail();
      const bytes = new Uint8Array(await file.arrayBuffer()); inspect(bytes, file.type);
      const sha256 = await hash(bytes); if (!current(token)) return;
      const document = { id: createUuidV4(), mediaType: file.type, size: bytes.length, sha256, chunkCount: Math.ceil(bytes.length / STORE_BUSINESS_VERIFICATION_CHUNK_BYTES) };
      url.current = URL.createObjectURL(new Blob([bytes], { type: file.type }));
      setPreview({ source: 'local', name: file.name, document, bytes, url: url.current });
    } catch { if (current(token)) setError('PDF·PNG·JPEG 파일 1개를 선택해주세요. 최대 5 MB이며 파일 내용을 읽을 수 있어야 합니다.'); }
    finally { if (current(token)) { gate.current = null; setBusy(false); } }
  }
  async function readDocument() {
    if (disabled || gate.current || attempt || !record?.submission) return;
    const token = {}, submission = record.submission; gate.current = token; setBusy(true); setError(''); clearPreview(); setDecision(null);
    try {
      const chunks = [];
      for (let chunkIndex = 0; chunkIndex < submission.document.chunkCount; chunkIndex++) {
        setProgress(`서류를 불러오고 있습니다… ${chunkIndex + 1}/${submission.document.chunkCount}`);
        const value = await call({ action: 'document', storeId, submissionId: submission.submissionId, chunkIndex });
        if (!current(token)) return;
        if (value.submissionId !== submission.submissionId || value.chunkIndex !== chunkIndex || !sameDocument(value.document, submission.document)) fail();
        chunks.push(Uint8Array.from(atob(value.data), char => char.charCodeAt(0)));
      }
      const bytes = new Uint8Array(submission.document.size); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      if (offset !== bytes.length || await hash(bytes) !== submission.document.sha256) fail();
      inspect(bytes, submission.document.mediaType); if (!current(token)) return;
      url.current = URL.createObjectURL(new Blob([bytes], { type: submission.document.mediaType }));
      const extension = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' }[submission.document.mediaType];
      setPreview({ source: 'server', document: submission.document, submissionId: submission.submissionId, revision: record.revision,
        name: '사업자등록증.' + extension, url: url.current });
    } catch (failure) { if (current(token)) setError(failureText(failure, false)); }
    finally { if (current(token)) { gate.current = null; setBusy(false); } }
  }
  async function submit(retry = false) {
    if (disabled || gate.current || hq || (retry ? attempt?.kind !== 'submission' : attempt || !checked || preview?.source !== 'local')) return;
    const operation = retry ? attempt : { kind: 'submission', expectedRevision: record.revision, submissionId: createUuidV4(), document: preview.document,
      bytes: preview.bytes, nextChunk: 0, uploadIds: Array.from({ length: preview.document.chunkCount }, () => createUuidV4()), operationId: createUuidV4() };
    const token = {}; gate.current = token; setBusy(true); setError(''); setMessage(''); setAttempt(operation);
    try {
      for (let chunkIndex = operation.nextChunk; chunkIndex < operation.document.chunkCount; chunkIndex++) {
        setProgress(`서류를 전송하고 있습니다… ${chunkIndex + 1}/${operation.document.chunkCount}`);
        const data = encode(operation.bytes.subarray(chunkIndex * STORE_BUSINESS_VERIFICATION_CHUNK_BYTES, (chunkIndex + 1) * STORE_BUSINESS_VERIFICATION_CHUNK_BYTES));
        const value = await call({ action: 'upload', storeId, operationId: operation.uploadIds[chunkIndex], expectedRevision: operation.expectedRevision,
          submissionId: operation.submissionId, document: operation.document, chunkIndex, data });
        if (!current(token)) return;
        if (value.submissionId !== operation.submissionId || value.chunkIndex !== chunkIndex || value.chunkCount !== operation.document.chunkCount) fail();
        operation.nextChunk = chunkIndex + 1;
      }
      setProgress('본사 제출 결과를 확인하고 있습니다…');
      const value = await call({ action: 'submit', storeId, operationId: operation.operationId, expectedRevision: operation.expectedRevision,
        submissionId: operation.submissionId, document: operation.document });
      if (!current(token)) return;
      if (!confirmed(value, operation)) fail(); accept(value); finish(value, '사업자등록증을 제출했습니다. 본사에서 확인한 결과를 이곳에서 볼 수 있습니다.');
    } catch (failure) { if (current(token)) {
      if (/HQ_STORE_VERIFICATION_(DOCUMENT_INVALID|HASH_MISMATCH|DOCUMENT_INCOMPLETE)$/.test(failure?.code ?? '')) {
        setAttempt(null); clearPreview(); setError('서버에서 파일 내용을 확인하지 못해 제출을 받지 않았습니다. 읽을 수 있는 사업자등록증 파일을 다시 선택해주세요.');
      } else {
        if (failure?.code === 'HQ_STORE_VERIFICATION_OPERATION_REUSED') setAttempt({ ...operation, rejected: true });
        setError(failureText(failure, true));
      }
    } }
    finally { if (current(token)) { gate.current = null; setBusy(false); } }
  }
  async function review(retry = false) {
    if (disabled || gate.current || !hq || (retry ? attempt?.kind !== 'review' : attempt || !checked || !decision || preview?.source !== 'server'
      || preview.revision !== record.revision || preview.submissionId !== record.submission?.submissionId)) return;
    const operation = retry ? attempt : { kind: 'review', expectedRevision: record.revision, command: { action: 'review', storeId,
      operationId: createUuidV4(), expectedRevision: record.revision, state: decision, note: note.trim() } };
    try { validateStoreBusinessVerificationInput({ schema: STORE_BUSINESS_VERIFICATION_SCHEMA, ...operation.command }); }
    catch { setError('보완 내용과 안내문을 다시 확인해주세요. 안내문은 1,000자 이내로 입력할 수 있습니다.'); return; }
    const token = {}; gate.current = token; setBusy(true); setError(''); setMessage(''); setAttempt(operation); setProgress('본사 확인 결과를 저장하고 있습니다…');
    try {
      const value = await call(operation.command); if (!current(token)) return;
      if (!confirmed(value, operation)) fail(); accept(value); finish(value, operation.command.state === 'approved' ? '사업자 확인을 완료했습니다.' : '매장에 보완을 요청했습니다.');
    } catch (failure) { if (current(token)) setError(failureText(failure, true)); }
    finally { if (current(token)) { gate.current = null; setBusy(false); } }
  }
  return <section className="business-verification" aria-label="매장 사업자 확인">
    <header><div><h3>사업자 확인</h3><p>{storeName} · 사업자등록증 제출과 본사 확인</p></div>
      <button type="button" disabled={disabled || busy || !!attempt || preview?.source === 'local' || !!decision} aria-expanded={opened}
        onClick={() => { if (!opened) { setOpened(true); void readStatus(); } else { setOpened(false); clearPreview(); } }}>{opened ? '사업자 확인 닫기' : '사업자 확인 열기'}</button></header>
    {opened && <div className="business-verification-body">
      {busy && <p role="status">{progress}</p>}{error && <p role="alert" className="business-verification-error">{error}</p>}
      {message && <p role="status" className="business-verification-message">{message}</p>}
      {record && <>
        <div className="business-verification-state"><strong>{labels[record.state]}</strong><span>{record.storeName}</span></div>
        {record.policyId === null ? <p>현재 매장은 기존 이용 범위를 유지합니다. 사업자등록증을 새로 제출할 필요가 없습니다.</p>
          : <><p className="business-verification-help">{record.restricted
            ? '확인 전에도 고객 기본정보·문진·차트·관리기록을 사용할 수 있습니다. 직원 설정도 별도로 이용할 수 있습니다.'
            : '본사 사업자 확인이 완료되었습니다. 이용 가능한 기능은 매장 설정에 따라 표시됩니다.'}</p>
            {record.review?.note && <div className="business-verification-note"><strong>본사 안내</strong><p>{record.review.note}</p></div>}
            {!hq && ['unsubmitted', 'needs-changes'].includes(record.state) && <div className="business-verification-upload">
              <h4>{record.state === 'needs-changes' ? '보완한 서류 제출' : '사업자등록증 제출'}</h4>
              <p>이 매장의 사업자등록증만 선택해주세요. 고객 자료·문진·차트 파일은 첨부하지 마세요.</p>
              <label>사업자등록증 파일 <small>PDF·PNG·JPEG 1개, 최대 5 MB</small>
                <input type="file" accept="application/pdf,image/png,image/jpeg" disabled={disabled || busy || !!attempt} onChange={selectFile} /></label>
            </div>}
            {record.submission && !preview && <button type="button" disabled={disabled || busy || !!attempt} onClick={() => void readDocument()}>제출한 서류 확인</button>}
          </>}
      </>}
      {preview && <><Preview key={preview.url} preview={preview} checked={checked} onChecked={setChecked} disabled={disabled || busy || !!attempt} />
        {!attempt && <div className="business-verification-actions">
          <button type="button" disabled={disabled || busy} onClick={() => { clearPreview(); setDecision(null); }}>{preview.source === 'local' ? '파일 선택 취소' : '서류 닫기'}</button>
          {preview.source === 'local' && <button type="button" className="business-verification-primary" disabled={disabled || busy || !checked} onClick={() => void submit()}>이 문서를 본사에 제출</button>}
          {hq && preview.source === 'server' && record?.state === 'submitted' && !decision && <>
            <button type="button" disabled={disabled || busy || !checked} onClick={() => { setDecision('needs-changes'); setNote(''); }}>보완 요청</button>
            <button type="button" className="business-verification-primary" disabled={disabled || busy || !checked} onClick={() => { setDecision('approved'); setNote(''); }}>사업자 확인 승인</button>
          </>}
        </div>}</>}
      {decision && !attempt && <form className="business-verification-review" aria-label="사업자 확인 최종 검토" onSubmit={event => { event.preventDefault(); void review(); }}>
        <h4>{decision === 'approved' ? '이 매장의 사업자 확인을 완료할까요?' : '이 매장에 보완을 요청할까요?'}</h4><p>{record.storeName}</p>
        <label>{decision === 'approved' ? '매장에 전할 안내 (선택)' : '보완이 필요한 내용'}<textarea rows={3} maxLength={1000} required={decision === 'needs-changes'} value={note} disabled={disabled || busy} onChange={event => setNote(event.target.value)} /></label>
        <div className="business-verification-actions"><button type="button" disabled={disabled || busy} onClick={() => setDecision(null)}>돌아가기</button>
          <button className="business-verification-primary" disabled={disabled || busy || decision === 'needs-changes' && !note.trim()}>{decision === 'approved' ? '확인하고 승인 완료' : '확인하고 보완 요청'}</button></div>
      </form>}
      {attempt && <div className="business-verification-unconfirmed"><strong>{attempt.kind === 'submission' ? '서류 제출' : '본사 확인'} 결과 확인 중</strong>
        <p>결과를 확인할 때까지 파일이나 요청 내용을 바꾸지 않습니다.</p>
        <button type="button" disabled={disabled || busy} onClick={() => void (attempt.kind === 'submission' ? submit(true) : review(true))}>같은 요청 결과 다시 확인</button></div>}
      <button type="button" disabled={disabled || busy || !!decision && !attempt} onClick={() => void readStatus()}>현재 서류 상태 다시 확인</button>
    </div>}
  </section>;
}

function VerificationOverview(props) {
  const { api, connection, disabled, onDirtyChange } = props;
  const [opened, setOpened] = useState(false), [rows, setRows] = useState(null), [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false), [dirty, setDirty] = useState(false), [error, setError] = useState('');
  const alive = useRef(false), gate = useRef(false), callbacks = useRef({}); callbacks.current = { onDirtyChange };
  useEffect(() => { alive.current = true; return () => { alive.current = false; callbacks.current.onDirtyChange?.(false); }; }, []);
  useEffect(() => { callbacks.current.onDirtyChange?.(busy || dirty); }, [busy, dirty]);
  async function list() {
    if (disabled || gate.current || dirty) return;
    gate.current = true; setBusy(true); setError('');
    try {
      const result = validateStoreBusinessVerificationResult(await bounded(api.businessVerification({ connection, action: 'list' })));
      if (!alive.current) return;
      if (result.organizationId !== connection.organizationId || !Array.isArray(result.stores)) fail();
      if (result.stores.some(row => !canAccessStore(connection, row.storeId)) || new Set(result.stores.map(row => row.storeId)).size !== result.stores.length) fail();
      setRows(result.stores);
    } catch (failure) { if (alive.current) setError(failureText(failure, false)); }
    finally { if (alive.current) { gate.current = false; setBusy(false); } }
  }
  return <section className="business-verification" aria-label="본사 사업자 확인 목록">
    <header><div><h3>매장 사업자 확인</h3><p>관리 범위에 있는 신규 매장의 제출 상태를 확인합니다.</p></div><button type="button" disabled={disabled || busy || dirty}
      aria-expanded={opened} onClick={() => { setOpened(!opened); if (!opened) void list(); }}>{opened ? '확인 목록 닫기' : '사업자 확인 목록 열기'}</button></header>
    {opened && <div className="business-verification-body">{error && <p role="alert">{error}</p>}{busy && <p role="status">매장 확인 목록을 읽고 있습니다…</p>}
      <ul className="business-verification-list">{rows?.map(row => <li key={row.storeId}><button type="button" disabled={disabled || busy || dirty} aria-pressed={selected?.storeId === row.storeId}
        onClick={() => setSelected(row)}><strong>{row.storeName}</strong><span>{labels[row.state]}</span></button></li>)}</ul>
      {rows?.length === 0 && <p>현재 사업자 확인 대상 매장이 없습니다. 기존 매장의 이용 범위는 유지됩니다.</p>}
      <button type="button" disabled={disabled || busy || dirty} onClick={() => void list()}>확인 목록 새로고침</button>
      {selected && <VerificationDetails {...props} key={selected.storeId} storeId={selected.storeId} storeName={selected.storeName} initiallyOpen
        onDirtyChange={setDirty} onChanged={value => { setRows(previous => previous?.map(row => row.storeId === value.storeId ? value : row)); props.onChanged?.(value); }} />}
    </div>}
  </section>;
}

export function StoreBusinessVerificationPanel(props) {
  const { api, connection, storeId } = props, role = directoryWorkRole(connection);
  const scope = JSON.stringify([connection?.organizationId, connection?.destinationId, connection?.account?.id,
    connection?.account?.authorizationVersion, connection?.account?.revision, connection?.access, role, storeId, connection?.authenticated]);
  const [invalidated, setInvalidated] = useState(false);
  useEffect(() => { const invalidate = () => setInvalidated(true); window.addEventListener('bc-business-identity-changed', invalidate);
    return () => window.removeEventListener('bc-business-identity-changed', invalidate); }, []);
  useEffect(() => { setInvalidated(false); }, [scope]);
  if (!connection?.authenticated || !['hq', 'director'].includes(role) || typeof api?.businessVerification !== 'function'
    || (storeId ? !canAccessStore(connection, storeId) : role !== 'hq')) return null;
  if (invalidated) return <section className="business-verification"><p role="status">로그인 계정이 바뀌었습니다. 관리 화면을 새로고침한 뒤 서류 상태를 확인해주세요.</p></section>;
  return storeId ? <VerificationDetails {...props} key={scope} /> : <VerificationOverview {...props} key={scope} />;
}
