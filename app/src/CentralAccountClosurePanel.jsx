import { useEffect, useRef, useState } from 'react';
import { validatePcAccountClosureResult } from './domain/pcAccountLifecycle.js';
import { PcPolicyLinks } from './PcSignupConsent.jsx';
import './centralAccountClosure.css';

export async function nativeAccountClosure(action, input = {}) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke('desktop_first_run', { action: 'account-closure', input: { action, ...input } });
}
const nativeAvailable = () => Boolean(globalThis.__TAURI_INTERNALS__ || globalThis.__TAURI__);
const message = error => ({
  HQ_ACCOUNT_CLOSURE_FORBIDDEN: '이메일 또는 간편로그인으로 현재 매장 계정에 로그인한 뒤 다시 확인해주세요.',
  HQ_AUTH_LOGIN_REQUIRED: '중앙 로그인 확인이 필요합니다. 아직 해지 완료로 확인되지 않았습니다.',
  HQ_ACCOUNT_CLOSURE_CHANGED: '계정이나 연결 상태가 바뀌었습니다. 처리 결과를 확인한 뒤 현재 계정으로 다시 준비해주세요.',
  HQ_ACCOUNT_CLOSURE_LAST_DIRECTOR_ACK_REQUIRED: '마지막 관리자의 자료 보관·인계 안내를 확인해주세요.',
  HQ_ACCOUNT_CLOSURE_STORAGE_INVALID: '이 PC의 해지 확인 정보를 안전하게 읽거나 저장하지 못했습니다. 고객 자료는 삭제하지 않았습니다.',
  HQ_ACCOUNT_CLOSURE_BUSY: '이전 요청을 확인하고 있습니다. 잠시 후 처리 결과를 확인해주세요.',
}[error?.code] || '처리 결과를 아직 확인하지 못했습니다. 연결을 확인한 뒤 같은 요청의 결과를 다시 확인해주세요.');
function checked(value) {
  if (value?.schema === 'BC-CENTRAL-ACCOUNT-CLOSURE-1') return validatePcAccountClosureResult(value);
  if (value?.schema === 'BC-PC-ACCOUNT-CLOSURE-1' && value.state === 'idle') return value;
  if (value?.schema === 'BC-PC-ACCOUNT-CLOSURE-1' && ['pending', 'rejected'].includes(value.state) && typeof value.operationId === 'string') {
    validatePcAccountClosureResult({ schema: 'BC-CENTRAL-ACCOUNT-CLOSURE-1', state: 'prepared', operationId: null,
      account: value.account, lastDirector: value.lastDirector, requestedAt: null, completedAt: null, preservesBusinessRecords: value.preservesBusinessRecords });
    return value;
  }
  throw Object.assign(new Error('Invalid closure response'), { code: 'HQ_ACCOUNT_CLOSURE_RESPONSE_INVALID' });
}

export function CentralAccountClosurePanel({ api = nativeAccountClosure, sessionKey = '', disabled = false,
  recoveryOnly = false, onDirtyChange = null, onSessionChanged = null }) {
  const [result, setResult] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false), [lastAcknowledged, setLastAcknowledged] = useState(false);
  const current = useRef({}), locked = useRef(false), operation = useRef(null), callbacks = useRef({});
  callbacks.current = { onDirtyChange, onSessionChanged };
  const available = api !== nativeAccountClosure || nativeAvailable();
  useEffect(() => {
    const owner = {}; current.current = owner; locked.current = false; operation.current = null;
    setResult(null); setError(''); setBusy(false); setConfirmed(false); setLastAcknowledged(false);
    if (available) {
      locked.current = true; setBusy(true);
      Promise.resolve().then(() => api('status')).then(value => {
        if (current.current === owner) { const next = checked(value); setResult(next); operation.current = next.operationId ?? null; }
      }).catch(() => { if (current.current === owner) setError('이 PC에 남은 해지 요청을 확인하지 못했습니다. 연결 후 다시 확인해주세요.'); })
        .finally(() => { if (current.current === owner) { locked.current = false; setBusy(false); } });
    }
    return () => { if (current.current === owner) current.current = {}; callbacks.current.onDirtyChange?.(false); };
  }, [api, sessionKey, available]);
  useEffect(() => { callbacks.current.onDirtyChange?.(!recoveryOnly && (busy || ['prepared', 'pending'].includes(result?.state))); }, [busy, recoveryOnly, result]);
  async function run(action, input = {}) {
    if (locked.current || disabled || !available) return;
    const owner = current.current; locked.current = true; setBusy(true); setError('');
    try {
      const next = checked(await api(action, input)); if (current.current !== owner) return;
      setResult(next); operation.current = next.operationId ?? null;
      if (next.state === 'prepared') { setConfirmed(false); setLastAcknowledged(false); }
    } catch (failure) {
      if (current.current !== owner) return;
      setError(message(failure));
      if (action === 'close') setResult(previous => ({ ...previous, schema: 'BC-PC-ACCOUNT-CLOSURE-1', state: 'pending', operationId: input.operationId }));
    } finally {
      if (current.current === owner) {
        locked.current = false; setBusy(false);
        if (['close', 'retry'].includes(action)) void Promise.resolve().then(() => callbacks.current.onSessionChanged?.()).catch(() => {
          if (current.current === owner) setError('계정 처리 결과와 별도로 이 PC의 로그인 상태를 새로 확인하지 못했습니다. 로그인 화면에서 처리 결과를 확인해주세요.');
        });
      }
    }
  }
  function close() {
    if (result?.state !== 'prepared' || !confirmed || result.lastDirector && !lastAcknowledged || disabled || locked.current) return;
    const operationId = operation.current ?? crypto.randomUUID(); operation.current = operationId;
    void run('close', { operationId, expectedAccountRevision: result.account.revision, confirmed: true, lastDirectorAcknowledged: lastAcknowledged });
  }
  if (!available || recoveryOnly && !error && !['pending', 'completed', 'rejected'].includes(result?.state)) return null;
  const state = result?.state ?? 'idle';
  return <section className="settings-card central-account-closure" aria-label="내 매장 계정 해지">
    <h2>{recoveryOnly ? '계정 해지 처리 확인' : '내 매장 계정 해지'}</h2>
    {result?.account && <p className="closure-account"><strong>{result.account.displayName}</strong><span>{result.account.storeName} · {result.account.role === 'director' ? '매장관리자' : '직원'}</span></p>}
    <p>계정 해지 시 로그인과 계정 연결이 중지되고, 완료되면 이메일·간편로그인 연결이 삭제됩니다.</p>
    <p className="closure-preserves">고객 원본과 업무 기록은 자동으로 삭제하지 않습니다. 필요한 자료 보관과 관리자 인계를 먼저 마쳐주세요.</p>
    {!recoveryOnly && <PcPolicyLinks />}
    {disabled && <p role="status">다른 화면의 작성·녹음 작업을 마친 뒤 진행해주세요.</p>}
    {!recoveryOnly && state === 'idle' && <><p>현재 매장 계정으로 이메일 또는 간편로그인한 상태에서 준비할 수 있습니다.</p>
      <button type="button" className="secondary-button" disabled={busy || disabled || Boolean(error)} onClick={() => void run('prepare')}>내 계정 해지 준비</button></>}
    {state === 'prepared' && !recoveryOnly && <div className="closure-confirmation">
      {result.lastDirector && <div className="closure-last-director"><strong>현재 매장의 마지막 관리자입니다.</strong><p>먼저 ‘자료 보관·복구’에서 보관본을 확인하고, 매장 업무를 계속할 경우 다른 관리자에게 인계를 마쳐주세요. 해지는 고객 자료 삭제나 다른 관리자 생성으로 대신 처리되지 않습니다.</p>
        <label><input type="checkbox" checked={lastAcknowledged} disabled={busy || disabled} onChange={event => setLastAcknowledged(event.target.checked)} /><span>자료 보관과 관리자 인계 안내를 확인했습니다.</span></label></div>}
      <label><input type="checkbox" checked={confirmed} disabled={busy || disabled} onChange={event => setConfirmed(event.target.checked)} /><span>위 계정의 로그인·연결 중지와 해지를 확인합니다.</span></label>
      <div className="closure-actions"><button type="button" className="danger-button" disabled={busy || disabled || !confirmed || result.lastDirector && !lastAcknowledged} onClick={close}>이 계정 해지 확정</button>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => { setResult({ state: 'idle' }); setError(''); operation.current = null; }}>돌아가기</button></div>
    </div>}
    {state === 'pending' && <><p role="status">해지 요청의 처리 결과를 확인하고 있습니다. 이 계정으로 업무를 다시 시작하기 전에 결과를 확인해주세요.</p>
      <div className="closure-actions"><button type="button" className="secondary-button" disabled={busy || disabled} onClick={() => void run('status', { operationId: result.operationId })}>처리 결과 다시 확인</button>
        <button type="button" className="secondary-button" disabled={busy || disabled} onClick={() => void run('retry', { operationId: result.operationId })}>같은 해지 요청 다시 보내기</button></div></>}
    {state === 'completed' && <><p role="status">계정 해지가 완료되었습니다. 이메일·간편로그인 연결이 삭제되었습니다. 고객 원본과 업무 기록은 보존되어 있습니다.</p>
      <button type="button" className="secondary-button" disabled={busy || disabled} onClick={() => void run('acknowledge', { operationId: result.operationId })}>완료 안내 확인</button></>}
    {state === 'rejected' && <><p role="status">이 요청으로 계정이 해지되지 않았음을 확인했습니다. 현재 계정으로 다시 로그인한 뒤 새로 준비해주세요.</p>
      <button type="button" className="secondary-button" disabled={busy || disabled} onClick={() => void run('acknowledge', { operationId: result.operationId })}>안내 확인</button></>}
    {error && <p role="alert">{error}</p>}
    {error && state === 'idle' && <button type="button" className="secondary-button" disabled={busy || disabled} onClick={() => void run('status')}>해지 요청 다시 확인</button>}
    {busy && <p role="status">계정 상태를 확인하고 있습니다…</p>}
  </section>;
}
