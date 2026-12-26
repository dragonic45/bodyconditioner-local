import { useEffect, useId, useRef, useState } from 'react';
import { createUuidV4 } from './domain/clinic.js';
import { directoryId, directoryName } from './domain/headquartersDirectory.js';
import { directoryWorkRole, directoryWorkStoreId } from './domain/masterStoreAccess.js';
import { validateSocialSignupManagementRequest, validateSocialSignupManagementResult } from './domain/socialSignupRequests.js';
import './socialStaffInvitations.css';

const states = { pending: '초대 대기', expired: '기간 만료', accepted: '연결 완료', revoked: '초대 취소' };
const deliveryStates = { sending: '안내메일 전송 중', sent: '안내메일 전송 완료', failed: '안내메일 전송 실패' };
const knownErrors = {
  INPUT_INVALID: '직원 이름과 이메일을 다시 확인해주세요.',
  TARGET_CHANGED: '선택한 직원 정보가 바뀌었습니다. 직원 목록을 새로 확인한 뒤 선택해주세요.',
  REVISION_CHANGED: '초대 상태가 바뀌었습니다. 목록을 새로고침한 뒤 다시 확인해주세요.',
  USED: '이미 처리되었거나 취소된 초대입니다. 목록을 새로고침해주세요.',
  EXPIRED: '초대 기간이 끝났습니다. 목록에서 재안내를 선택해주세요.',
  EXISTING_LINK: '이미 연결된 직원입니다. 새 초대를 만들지 않고 현재 직원 상태를 확인해주세요.',
  REQUEST_REUSED: '이 요청의 내용이 이전 요청과 다릅니다. 목록을 새로 확인해주세요.',
  ALREADY_PENDING: '이 직원에게 보낸 초대가 있습니다. 목록에서 현재 초대를 확인하거나 재안내해주세요.',
  LIMIT_REACHED: '대기 중인 초대가 많아 새 초대를 만들지 못했습니다. 목록에서 완료 여부를 확인하거나 필요 없는 초대를 취소해주세요.',
  TRY_LATER: '잠시 뒤 다시 확인해주세요. 재안내는 마지막 안내 후 1분이 지나야 보낼 수 있습니다.',
  DAILY_LIMIT: '오늘의 메일 발송 한도에 도달했습니다. 한국 시간 다음 오전 9시 이후 같은 요청으로 다시 시도해주세요.',
  MONTHLY_LIMIT: '최근 31일의 메일 발송 한도에 도달했습니다. 시간이 지나 이전 발송분이 한도에서 빠지면 같은 요청으로 다시 시도해주세요.',
  DELIVERY_FAILED: '안내메일을 보내지 못했습니다. 같은 요청으로 처리 결과를 확인해주세요.',
  FORBIDDEN: '현재 매장관리자 계정의 권한을 다시 확인해주세요.',
  SOURCE_CHANGED: '로그인 계정이나 PC 연결이 바뀌었습니다. 현재 연결을 다시 확인해주세요.',
};
const definitive = new Set(['INPUT_INVALID', 'TARGET_CHANGED', 'REVISION_CHANGED', 'USED', 'EXPIRED', 'EXISTING_LINK', 'REQUEST_REUSED', 'ALREADY_PENDING', 'LIMIT_REACHED']);
const errorSuffix = error => String(error?.code ?? '').replace(/^HQ_CENTRAL_(?:SOCIAL_INVITATION|EMAIL)_/, '');
const errorText = error => knownErrors[errorSuffix(error)]
  ?? '처리 결과를 확인하지 못했습니다. 새 초대를 만들지 말고 같은 요청을 다시 확인해주세요.';
const dateText = value => new Date(value).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const candidateDate = value => Number.isFinite(Date.parse(value)) ? dateText(Date.parse(value)) : '등록 시각 미확인';
const eligible = (account, storeId) => directoryId(account?.id) && account.storeId === storeId && account.role === 'therapist'
  && account.employmentState === 'active' && account.identityState === 'pending_activation' && directoryName(account.displayName)
  && Number.isSafeInteger(account.revision) && account.revision > 0;

export function SocialStaffInvitationsPanel({ api, connection, storeId, storeName, accounts = [], disabled = false, onDirtyChange, onChanged }) {
  const titleId = useId(), formId = useId(), mounted = useRef(false), generation = useRef(0), working = useRef(false);
  const callbacks = useRef({ api, onDirtyChange, onChanged }); callbacks.current = { api, onDirtyChange, onChanged };
  const scope = JSON.stringify([connection?.organizationId, connection?.destinationId, connection?.account?.id,
    connection?.account?.authorizationVersion, connection?.account?.revision, connection?.access ?? null, storeId]);
  const scopeRef = useRef(scope); scopeRef.current = scope;
  const role = directoryWorkRole(connection);
  const authorized = connection?.authenticated === true && directoryId(storeId) && typeof api?.socialSignupRequests === 'function'
    && (role === 'director' && directoryWorkStoreId(connection) === storeId
      || role === 'hq' && (connection.account?.scope?.allStores || connection.account?.scope?.storeIds?.includes(storeId)));
  const [viewScope, setViewScope] = useState(scope), [invalidated, setInvalidated] = useState(false);
  const [items, setItems] = useState([]), [nextAfterId, setNextAfterId] = useState(null), [loaded, setLoaded] = useState(false);
  const [busyAction, setBusyAction] = useState(null), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const busy = busyAction !== null;
  const [selected, setSelected] = useState(''), [displayName, setDisplayName] = useState(''), [email, setEmail] = useState('');
  const [pending, setPending] = useState(null), [revokeTarget, setRevokeTarget] = useState(null);
  const pendingRef = useRef(null), confirmRef = useRef(null), revokeTrigger = useRef(null);
  const candidates = accounts.filter(account => eligible(account, storeId));
  const selectedAccount = candidates.find(account => account.id === selected);
  const currentView = viewScope === scope && !invalidated;
  const locked = disabled || busy || !!pending || !authorized || !currentView;
  const formLocked = locked || !!revokeTarget;
  const formDirty = !!selected || !!displayName || !!email;
  const current = (ticket, binding) => mounted.current && generation.current === ticket && scopeRef.current === binding;
  const operationId = () => `SOCIALINV-${createUuidV4()}`;

  async function readPage(afterId = null, automatic = false) {
    if (working.current || !authorized || !automatic && (disabled || viewScope !== scope)) return;
    working.current = true; setBusyAction('read'); setError('');
    const ticket = generation.current, binding = scope, client = callbacks.current.api;
    try {
      const request = validateSocialSignupManagementRequest({ action: 'inviteList', storeId, afterId });
      const response = await client.socialSignupRequests({ connection, ...request });
      if (!current(ticket, binding)) return;
      const result = validateSocialSignupManagementResult(request, response);
      setInvalidated(false); setViewScope(binding);
      setItems(previous => {
        const merged = new Map((afterId === null ? [] : previous).map(item => [item.invitationId, item]));
        for (const item of result.items) merged.set(item.invitationId, item);
        return [...merged.values()];
      });
      setNextAfterId(result.nextAfterId); setLoaded(true);
    } catch (failure) {
      if (current(ticket, binding)) setError('초대 목록을 확인하지 못했습니다. 연결 상태를 확인한 뒤 새로고침해주세요.');
    } finally {
      if (current(ticket, binding)) { working.current = false; setBusyAction(null); }
    }
  }

  useEffect(() => {
    mounted.current = true;
    const invalidate = () => {
      generation.current++; working.current = false; pendingRef.current = null;
      setInvalidated(true); setBusyAction(null); setPending(null); setItems([]); setLoaded(false); setNextAfterId(null);
      setSelected(''); setDisplayName(''); setEmail(''); setRevokeTarget(null); setNotice('');
      setError('로그인 계정이 바뀌었습니다. 현재 계정의 직원 목록을 다시 확인해주세요.');
    };
    window.addEventListener('bc-business-identity-changed', invalidate);
    return () => { mounted.current = false; generation.current++; window.removeEventListener('bc-business-identity-changed', invalidate); callbacks.current.onDirtyChange?.(false); };
  }, []);
  useEffect(() => {
    generation.current++; working.current = false; pendingRef.current = null;
    setViewScope(scope); setInvalidated(false); setBusyAction(null); setPending(null); setItems([]); setLoaded(false); setNextAfterId(null);
    setSelected(''); setDisplayName(''); setEmail(''); setRevokeTarget(null); setError(''); setNotice('');
    if (authorized) void readPage(null, true);
  }, [scope, authorized]);
  // A list read must not lock the parent directory or prevent store switching.
  // Drafts/writes still block navigation; late reads are scoped by generation.
  useEffect(() => { callbacks.current.onDirtyChange?.(busyAction === 'write' || !!pending || !!revokeTarget || formDirty); }, [busyAction, pending, revokeTarget, formDirty]);
  useEffect(() => {
    if (revokeTarget) confirmRef.current?.focus();
    else if (revokeTrigger.current?.isConnected && !revokeTrigger.current.disabled) revokeTrigger.current.focus();
  }, [revokeTarget]);

  async function perform(saved) {
    if (!saved || working.current || disabled || !authorized || !currentView) return;
    working.current = true; setBusyAction('write'); setError(''); setNotice('');
    pendingRef.current = saved; setPending(saved);
    const ticket = generation.current, binding = scope, client = callbacks.current.api;
    try {
      const response = await client.socialSignupRequests({ connection, ...saved.request });
      if (!current(ticket, binding)) return;
      const result = validateSocialSignupManagementResult(saved.request, response);
      setItems(previous => [result, ...previous.filter(item => item.invitationId !== result.invitationId)]);
      pendingRef.current = null; setPending(null); setRevokeTarget(null);
      if (saved.request.action === 'inviteCreate') { setSelected(''); setDisplayName(''); setEmail(''); }
      setNotice(result.state === 'revoked' ? `${result.displayName}님의 초대를 취소했습니다. 직원 계정과 기존 기록은 유지됩니다.`
        : result.deliveryState === 'failed' ? `${result.displayName}님의 초대는 준비됐지만 안내메일을 보내지 못했습니다. 1분 뒤 목록에서 재안내해주세요.`
          : result.deliveryState === 'sending' ? `${result.displayName}님의 초대 안내를 보내는 중입니다. 목록을 새로고침해 전송 상태를 확인해주세요.`
            : `${result.displayName}님에게 초대 안내메일을 보냈습니다.`);
      // The mutation is already confirmed. Parent refresh failure must not turn
      // it back into an uncertain mutation or generate a second operation.
      try { await callbacks.current.onChanged?.(result); }
      catch { if (current(ticket, binding)) setError('초대 처리는 확인했습니다. 직원 목록을 다시 새로고침해주세요.'); }
    } catch (failure) {
      if (!current(ticket, binding)) return;
      setError(errorText(failure));
      if (definitive.has(errorSuffix(failure))) { pendingRef.current = null; setPending(null); setRevokeTarget(null); }
    } finally {
      if (current(ticket, binding)) { working.current = false; setBusyAction(null); }
    }
  }
  function create(event) {
    event.preventDefault(); if (formLocked || working.current || pendingRef.current) return;
    try {
      if (selected && !selectedAccount) throw { code: 'HQ_CENTRAL_SOCIAL_INVITATION_TARGET_CHANGED' };
      const request = validateSocialSignupManagementRequest({ action: 'inviteCreate', storeId, managementOperationId: operationId(),
        displayName: (selectedAccount?.displayName ?? displayName).trim(), email: email.trim(),
        accountId: selectedAccount?.id ?? null, expectedAccountRevision: selectedAccount?.revision ?? null });
      void perform({ request, label: `${request.displayName}님 직원 초대` });
    } catch (failure) { setError(knownErrors[errorSuffix(failure)] ?? knownErrors.INPUT_INVALID); }
  }
  function invitationAction(action, item) {
    if (locked || working.current || pendingRef.current) return;
    const request = validateSocialSignupManagementRequest({ action, storeId, invitationId: item.invitationId,
      expectedRevision: item.revision, managementOperationId: operationId() });
    void perform({ request, label: `${item.displayName}님 ${action === 'inviteResend' ? '초대 재안내' : '초대 취소'}` });
  }

  return <section className="social-staff-invitations" aria-labelledby={titleId} aria-busy={busy}>
    <header className="ssi-heading"><div><h4 id={titleId}>직원 초대</h4><p>{storeName}의 직원에게 로그인 안내를 보내세요.</p></div>
      <button type="button" className="secondary-button" disabled={disabled || busy || !authorized || viewScope !== scope}
        onClick={() => void readPage()}>초대 목록 새로고침</button></header>
    {!authorized ? <p role="status">이 매장의 중앙 관리 계정으로 로그인한 뒤 직원을 초대할 수 있습니다.</p>
      : !currentView ? <p role="status">현재 계정의 연결과 직원 목록을 다시 확인해주세요.</p> : <>
        <p className="ssi-guide">직원은 이 매장 PC에서 Google·Naver로 로그인한 뒤, 초대받은 이메일을 확인하고 자기 계정을 선택합니다. 기존 직원의 PIN과 작성 기록은 유지됩니다.</p>
        <form id={formId} className="ssi-form" onSubmit={create}>
          {candidates.length > 0 && <label className="ssi-target">등록할 직원<select aria-label="초대할 직원 선택" value={selected} disabled={formLocked} onChange={event => {
            const id = event.target.value, person = candidates.find(account => account.id === id);
            setSelected(id); setDisplayName(person?.displayName ?? ''); setEmail(''); setError(''); setNotice('');
          }}><option value="">새 직원 계정 만들기</option>{candidates.map((account, index) => <option key={account.id} value={account.id}
            disabled={items.some(item => item.accountId === account.id && ['pending', 'expired', 'accepted'].includes(item.state))}>
            {account.displayName} · 등록 대기 {index + 1} · {candidateDate(account.createdAt)}</option>)}</select>
            <small>이미 등록한 직원은 목록에서 선택합니다. 이름이 같아도 자동으로 합치지 않습니다.</small></label>}
          <label>직원 이름<input aria-label="초대할 직원 이름" value={displayName} maxLength={80} required autoComplete="off"
            disabled={formLocked} readOnly={!!selected} onChange={event => { setDisplayName(event.target.value); setError(''); }} /></label>
          <label>직원 이메일<input aria-label="직원 초대 이메일" type="email" value={email} maxLength={254} required autoComplete="off"
            disabled={formLocked} onChange={event => { setEmail(event.target.value); setError(''); }} /></label>
          <div className="ssi-form-actions"><button type="submit" className="primary-button" disabled={formLocked || !displayName.trim() || !email.trim()}>직원 초대 보내기</button>
            {formDirty && !pending && <button type="button" className="secondary-button" disabled={formLocked} onClick={() => {
              setSelected(''); setDisplayName(''); setEmail(''); setError('');
            }}>입력 지우기</button>}</div>
        </form>
        {pending && <div className="ssi-pending" role="status"><strong>{pending.label} · {busy ? '처리 중' : '처리 결과 확인 필요'}</strong>
          {!busy && <><p>같은 요청을 다시 확인합니다. 중복 초대를 만들지 않습니다.</p><button type="button" className="primary-button" disabled={disabled}
            onClick={() => void perform(pendingRef.current)}>같은 요청 다시 확인</button></>}</div>}
        {notice && <p className="ssi-notice" role="status">{notice}</p>}
        {error && <p className="ssi-error" role="alert">{error}</p>}
        <div className="ssi-list-heading"><h5>초대 현황</h5><small>{loaded ? `${items.length}건 확인` : '목록 확인 중'}</small></div>
        {!loaded && !busy && <p>초대 목록을 확인하지 못했습니다. 새로고침해주세요.</p>}
        {loaded && items.length === 0 && <p className="ssi-empty">아직 만든 초대가 없습니다. 위에서 직원 이름과 이메일을 입력해주세요.</p>}
        <ul className="ssi-list">{items.map(item => <li className="ssi-row" key={item.invitationId}>
          <div className="ssi-person"><strong>{item.displayName}</strong><span>{item.maskedEmail}</span></div>
          <div className="ssi-state"><span className={`ssi-badge is-${item.state}`}>{states[item.state]}</span>
            {item.state !== 'accepted' && item.state !== 'revoked' && <small>{deliveryStates[item.deliveryState]}<br />기한 {dateText(item.expiresAt)}</small>}</div>
          {['pending', 'expired'].includes(item.state) && <div className="ssi-row-actions">
            <button type="button" className="secondary-button" aria-label={`${item.displayName} 초대 재안내`} disabled={locked || !!revokeTarget}
              onClick={() => invitationAction('inviteResend', item)}>재안내</button>
            <button type="button" className="secondary-button" aria-label={`${item.displayName} 초대 취소`} disabled={locked || !!revokeTarget}
              onClick={event => { revokeTrigger.current = event.currentTarget; setRevokeTarget(item.invitationId); setError(''); }}>초대 취소</button></div>}
          {revokeTarget === item.invitationId && <div className="ssi-revoke"><p>{item.displayName}님의 초대를 취소할까요? 직원 계정과 기존 기록은 유지됩니다.</p>
            <button type="button" className="secondary-button" disabled={locked} onClick={() => setRevokeTarget(null)}>돌아가기</button>
            <button type="button" className="primary-button" ref={confirmRef} disabled={locked} onClick={() => invitationAction('inviteRevoke', item)}>초대 취소 확정</button></div>}
        </li>)}</ul>
        {nextAfterId !== null && <button type="button" className="secondary-button" disabled={disabled || busy || !!pending}
          onClick={() => void readPage(nextAfterId)}>초대 내역 더 보기</button>}
      </>}
  </section>;
}
