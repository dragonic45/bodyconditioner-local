import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CustomerSelfIntakeReportPreview } from './CustomerSelfIntakeReport.jsx';
import { closeDesktopSurveyWindow, getWorkWindowContext, listenDesktopSurveySelection, openDesktopSurveyWindow } from './desktopWorkWindow.js';
import { surveyWrittenAt, surveyWrittenLabel } from './domain/surveyIntakeDates.js';

/** One authorized original, independently re-read. No draft/save/write API. */
export function CustomerSelfIntakeViewer({ selection, api, active, scopeKey, storeId, storeName = '', customers = [], onClose, ownerDocument = document, inline = false }) {
  const key = JSON.stringify([scopeKey, selection?.requestId, selection?.intakeId, selection?.customerId, storeId]);
  const [result, setResult] = useState(null);
  const current = useRef(null), owner = useRef(null), heading = useRef(null), body = useRef(null);
  current.current = { key, api, active };
  useEffect(() => {
    setResult(null);
    if (!active || !selection?.intakeId || !api?.readIntake) return;
    const request = { key, api }; owner.current = request;
    let alive = true;
    Promise.resolve().then(() => api.readIntake(selection.intakeId)).then(value => {
      if (!alive || owner.current !== request || !current.current.active || current.current.key !== key || current.current.api !== api) return;
      if (value?.id !== selection.intakeId || (value.customerId ?? null) !== (selection.customerId ?? null)
        || value.receipt?.retainedOn !== 'store_pc' || value.receipt?.storeId !== storeId || !value.form) {
        throw Error('현재 고객과 설문 연결을 다시 확인해 주세요. 목록에서 다시 선택할 수 있습니다.');
      }
      setResult({ key, api, record: value });
    }).catch(failure => {
      if (alive && owner.current === request && current.current.key === key && current.current.active && current.current.api === api)
        setResult({ key, api, error: failure.message || '설문 원문을 확인하지 못했습니다.' });
    });
    return () => { alive = false; if (owner.current === request) owner.current = null; };
  }, [key, api, active]);
  const selectedResult = active && result?.key === key && result.api === api ? result : null;
  const { record, error } = selectedResult ?? {};
  const linkedName = record?.customerId ? customers.find(row => row.id === record.customerId && row.storeId === storeId)?.name || '연결 고객' : '고객 연결 전';
  const at = surveyWrittenAt(record?.document?.webSource?.receivedAt, record?.receipt?.savedAt, record?.document?.createdAt);
  useLayoutEffect(() => {
    if (!inline) ownerDocument.title = record ? `${linkedName} · 설문 조회` : '설문 조회';
  }, [record, linkedName, ownerDocument, inline]);
  useLayoutEffect(() => {
    body.current?.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [key, api, active]);
  useEffect(() => {
    const cancel = event => { if (event.key === 'Escape') { event.preventDefault(); onClose?.(); } };
    ownerDocument.addEventListener('keydown', cancel);
    return () => ownerDocument.removeEventListener('keydown', cancel);
  }, [ownerDocument, onClose]);
  const Container = inline ? 'section' : 'main';
  return <Container className={`customer-survey-viewer ${inline ? 'is-inline' : 'is-window'}`}>
    <header className="customer-survey-viewer-heading">
      <div><h1 ref={heading} tabIndex={-1}>설문 조회</h1>
        {record && <p className="customer-survey-viewer-context">{linkedName} · {record.form.profile?.name || '설문 기재 이름 없음'}{at && <> · <time dateTime={at}>{surveyWrittenLabel(at)}</time></>}</p>}</div>
      <button type="button" onClick={onClose}>{inline ? '목록으로' : '조회 창 닫기'}</button>
    </header>
    <div className="customer-survey-viewer-body" role="region" aria-label="설문 내용" ref={body} tabIndex={0}>
      {!active ? <p role="status">직원 확인 후 목록에서 설문을 다시 선택해 주세요.</p>
        : !selection ? <p role="status">목록에서 확인할 설문을 선택해 주세요.</p>
        : error ? <p role="alert">{error}</p>
        : !record ? <p role="status">선택한 설문 원문을 확인하고 있습니다.</p>
        : <CustomerSelfIntakeReportPreview key={key} record={record} api={api} active={active} storeId={storeId}
          storeName={storeName} onClose={onClose} windowMode ownerDocument={ownerDocument} />}
    </div>
  </Container>;
}

/** Browser fallback has its own document; native windows use their own App gate. */
export function useCustomerSurveyViewer({ api, active, scopeKey, storeId, storeName, customers }) {
  const [target, setTarget] = useState(null), [error, setError] = useState('');
  const popup = useRef(null), opener = useRef(null), live = useRef(null), popupName = useRef(null);
  if (!popupName.current) popupName.current = `bodyconditioner-survey-${crypto.randomUUID()}`;
  live.current = { active, scopeKey, api };
  const close = useCallback(() => {
    const owned = popup.current; popup.current = null; setTarget(null);
    if (owned && !owned.closed) owned.close();
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => { close(); setError(''); return close; }, [scopeKey, active, api, close]);
  useEffect(() => {
    if (!target) return;
    const timer = setInterval(() => { if (popup.current?.closed) close(); }, 200);
    return () => clearInterval(timer);
  }, [target, close]);
  const open = useCallback(({ intakeId, customerId = null }) => {
    if (!live.current.active || !api) return false;
    setError(''); opener.current = document.activeElement;
    if (getWorkWindowContext().available) {
      void openDesktopSurveyWindow({ intakeId, customerId }).catch(failure => {
        if (live.current.active && live.current.scopeKey === scopeKey && live.current.api === api) {
          const code = ['WORK_WINDOW_AUTH_REQUIRED', 'WORK_WINDOW_BUSY', 'WORK_WINDOW_DATABASE_FORMAT_UNAVAILABLE',
            'WORK_WINDOW_EXIT_STALE', 'WORK_WINDOW_INVALID', 'WORK_WINDOW_OPEN_FAILED'].find(value => value === failure?.code);
          setError(`설문 조회 창을 열지 못했습니다.${code ? ` 문제번호 ${code}` : ''}`);
        }
      });
      return true;
    }
    if (globalThis.__TAURI_INTERNALS__ || globalThis.__TAURI__) { setError('현재 PC에서 설문 조회 창을 열지 못했습니다. 프로그램 버전과 연결을 확인해 주세요.'); return false; }
    try {
      let child = popup.current;
      if (!child || child.closed) {
        child = window.open('about:blank', popupName.current, 'popup,width=1100,height=850');
        if (!child) throw Error('조회 창이 차단되었습니다. 이 화면의 팝업을 허용한 뒤 다시 선택해 주세요.');
        child.document.title = '설문 조회';
        child.document.documentElement.lang = 'ko';
        for (const style of document.querySelectorAll('style,link[rel="stylesheet"]')) child.document.head.append(style.cloneNode(true));
        child.document.body.style.margin = '0';
        popup.current = child;
      }
      const selection = { intakeId, customerId, requestId: crypto.randomUUID() };
      setTarget({ selection, scopeKey, child }); child.focus(); return true;
    } catch (failure) { setError(failure.message); return false; }
  }, [api, scopeKey]);
  const visible = active && target?.scopeKey === scopeKey && target.child === popup.current && !target.child.closed;
  return { open, error, content: visible ? createPortal(<CustomerSelfIntakeViewer selection={target.selection} api={api} active={active}
    scopeKey={scopeKey} storeId={storeId} storeName={storeName} customers={customers} ownerDocument={target.child.document} onClose={close} />, target.child.document.body) : null };
}

export function CustomerSelfIntakeViewerWindow({ api, active, scopeKey, actor, storeId, storeName, customers }) {
  const [selection, setSelection] = useState(() => getWorkWindowContext().surveySelection ?? null);
  const [error, setError] = useState('');
  const current = useRef(null), seen = useRef(null), ignored = useRef(new Set()), closeEpoch = useRef(0);
  current.current = selection;
  const close = useCallback(() => {
    const id = current.current?.requestId;
    const epoch = ++closeEpoch.current;
    if (id) ignored.current.add(id);
    current.current = null; setSelection(null);
    void closeDesktopSurveyWindow(id).catch(failure => { if (closeEpoch.current === epoch) setError(failure.message); });
  }, []);
  useEffect(() => {
    let stopped = false, release;
    listenDesktopSurveySelection(value => {
      if (!stopped && (!value || !ignored.current.has(value.requestId))) { closeEpoch.current++; setError(''); setSelection(value); }
    }).then(dispose => { if (stopped) dispose(); else release = dispose; }).catch(failure => { if (!stopped) setError(failure.message); });
    return () => { stopped = true; release?.(); };
  }, []);
  useLayoutEffect(() => {
    if (seen.current && (!active || seen.current !== scopeKey)) close();
    if (active) seen.current = scopeKey;
  }, [active, scopeKey, close]);
  const authorized = active && selection?.actorId === actor?.id && selection?.storeId === storeId && selection?.role === actor?.role;
  useEffect(() => {
    if (!selection) return;
    const url = new URL(location.href); url.searchParams.set('intake', selection.intakeId);
    if (selection.customerId) url.searchParams.set('customer', selection.customerId); else url.searchParams.delete('customer');
    history.replaceState({}, '', url);
  }, [selection]);
  return <>{error && <p role="alert">{error}</p>}<CustomerSelfIntakeViewer selection={authorized ? selection : null} api={api}
    active={authorized} scopeKey={scopeKey} storeId={storeId} storeName={storeName} customers={customers} onClose={close} /></>;
}
