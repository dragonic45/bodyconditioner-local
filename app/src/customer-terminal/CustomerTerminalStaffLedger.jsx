import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChartUtilityDialog } from '../ChartUtilityDialog.jsx';
import { TabletCustomerLedger } from '../TabletCustomerLedger.jsx';
import { createCustomerPortalClient } from '../native/customerPortalClient.js';
import './terminalLedgerApproval.css';

const ledgerWork = (client, operation, payload, requestId = crypto.randomUUID()) =>
  client.terminalLedgerWork({ requestId, operation, payload });
const revoke = (client, token) => { if (token) void ledgerWork(client, 'lock', { token }).catch(() => {}); };

const approvalErrors = {
  CUSTOMER_TERMINAL_LEDGER_CODE: '승인 번호를 확인해 주세요. 다섯 번 틀리면 PC에서 다시 승인해야 합니다.',
  CUSTOMER_TERMINAL_LEDGER_EXPIRED: '매장 PC에서 새 장부 작성 승인 번호를 만들어 주세요.',
  CUSTOMER_TERMINAL_LEDGER_PASSWORD_INVALID: '장부 비밀번호를 다시 확인해 주세요.',
  CUSTOMER_TERMINAL_LEDGER_PASSWORD_TRY_LATER: '다섯 번 틀렸습니다. 30초 뒤 다시 입력해 주세요.',
  CUSTOMER_TERMINAL_LEDGER_PASSWORD_UNAVAILABLE: '매장 PC에서 이 태블릿의 장부 비밀번호를 먼저 설정해 주세요.',
  CUSTOMER_TERMINAL_LEDGER_PASSWORD_BUSY: '장부 비밀번호를 확인하고 있습니다. 잠시 뒤 다시 시도해 주세요.',
  CUSTOMER_TERMINAL_PC_ACCOUNT_REQUIRED: '매장 PC에서 관리자 로그인 상태를 확인해 주세요.',
  CUSTOMER_TERMINAL_DEVICE_BUSY: '작성 중인 설문이나 서명을 먼저 마쳐 주세요.',
  CUSTOMER_SIGNATURE_HANDOFF_REQUIRED: '작성 중인 설문이나 서명을 먼저 마쳐 주세요.',
};

export function CustomerTerminalStaffLedger({ client, onClose }) {
  const [code, setCode] = useState(''), [error, setError] = useState('');
  const [permit, setPermit] = useState(null), [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false), [pending, setPending] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const active = useRef(false), unlockAttempt = useRef(null), permission = useRef(null);
  const hasPending = useRef(false);
  hasPending.current = pending;
  const validEntry = /^(?:\d{6}|\d{8,12})$/.test(code);
  const close = useCallback((notice = '') => {
    active.current = false;
    revoke(client, permission.current?.token);
    permission.current = null;
    onClose(notice);
  }, [client, onClose]);
  useEffect(() => {
    active.current = true;
    const hide = () => {
      if (document.hidden && active.current) close(hasPending.current
        ? '직원 화면을 닫았습니다. 저장 중이던 내역은 매장 PC에서 먼저 확인해 주세요.'
        : '직원 화면을 닫았습니다.');
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      active.current = false;
      revoke(client, permission.current?.token);
      permission.current = null;
    };
  }, [client, close]);

  useEffect(() => {
    if (!permit) return;
    const expire = () => {
      if (active.current && permission.current === permit) close(hasPending.current
        ? '직원 장부 작성 시간이 끝났습니다. 저장 중이던 내역은 매장 PC에서 먼저 확인해 주세요.'
        : '직원 장부 작성이 종료됐습니다. 계속 작성하려면 매장 PC에서 승인해 주세요.');
    };
    const timer = setTimeout(expire, Math.max(0, permit.deadline - performance.now()));
    let checking = false;
    const check = setInterval(async () => {
      if (checking || !active.current || permission.current !== permit) return;
      checking = true;
      try {
        const result = await ledgerWork(client, 'check', { token: permit.token });
        if (!(result.validForMs > 0)) expire();
      } catch { expire(); }
      finally { checking = false; }
    }, 5000);
    return () => { clearTimeout(timer); clearInterval(check); };
  }, [client, close, permit]);

  const api = useMemo(() => permit ? createCustomerPortalClient({ client: {
    portalRequest: ({ operation, payload, requestId }) => ledgerWork(client, operation, { token: permit.token, input: payload }, requestId),
    portalStatus: requestId => ledgerWork(client, 'status', { token: permit.token }, requestId),
  } }) : null, [client, permit]);

  async function unlock(event) {
    event.preventDefault();
    if (!validEntry || !active.current || unlockAttempt.current?.busy) return;
    const attempt = unlockAttempt.current?.code === code ? unlockAttempt.current : { code, requestId: crypto.randomUUID() };
    unlockAttempt.current = attempt;
    attempt.busy = true;
    setError(''); setBusy(true);
    try {
      const result = await ledgerWork(client, 'unlock', code.length === 6 ? { code } : { password: code }, attempt.requestId);
      if (!active.current) { revoke(client, result.token); return; }
      if (!result.token || !result.actorId || !result.storeId || !Number.isFinite(result.validForMs)
        || result.validForMs <= 0 || result.validForMs > 600000) {
        revoke(client, result.token);
        throw new Error('현재 태블릿의 장부 작성 승인을 확인하지 못했습니다.');
      }
      const session = {
        token: result.token, deadline: performance.now() + result.validForMs,
        actor: { id: result.actorId, storeId: result.storeId, role: 'director', authenticated: true },
      };
      permission.current = session;
      unlockAttempt.current = null;
      setCode(''); setPermit(session);
    } catch (failure) {
      if (active.current) setError(approvalErrors[failure.code] || '승인 결과를 확인하지 못했습니다. 매장 PC 연결을 확인해 주세요.');
    } finally {
      attempt.busy = false;
      if (active.current) setBusy(false);
    }
  }

  if (!permit) return <ChartUtilityDialog title="직원 장부 작성" onClose={() => close()}>
    <p>매장 PC에서 설정한 장부 비밀번호 또는 일회용 6자리 승인 번호를 입력하세요.</p>
    <form className="terminal-ledger-approval-form" onSubmit={unlock}>
      <label>장부 비밀번호 또는 승인 번호<input type="password" inputMode="numeric" autoComplete="off" maxLength={12} pattern="[0-9]{6}|[0-9]{8,12}"
        value={code} disabled={busy} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 12))} required /></label>
      <button type="submit" className="primary-button" disabled={busy || !validEntry}>{busy ? '확인 중…' : '장부 작성 열기'}</button>
    </form>
    {error && <p role="alert" className="form-error">{error}</p>}
  </ChartUtilityDialog>;

  return <main className="terminal-staff-ledger" aria-label="승인된 직원 장부 작성">
    <div className="terminal-staff-ledger-header">
      <div><strong>직원 장부 작성</strong><p>승인 시간은 10분입니다. 작성이 끝나면 고객 대기로 돌아가세요.</p></div>
      <button type="button" disabled={pending} onClick={() => dirty ? setConfirmClose(true) : close('직원 장부 작성을 마쳤습니다.')}>고객 대기로 돌아가기</button>
    </div>
    {pending && <p role="status">매장 PC의 저장 결과를 확인한 뒤 돌아갈 수 있습니다.</p>}
    <TabletCustomerLedger api={api} actor={permit.actor} programs={[]} active connected terminalCapture
      onDirtyChange={setDirty} onPendingChange={setPending} />
    {confirmClose && <ChartUtilityDialog title="작성 중인 장부를 닫을까요?" onClose={() => setConfirmClose(false)}>
      <p>아직 저장하지 않은 입력은 지워집니다.</p>
      <button type="button" onClick={() => setConfirmClose(false)}>계속 작성</button>
      <button type="button" onClick={() => close('직원 장부 작성을 닫았습니다.')}>입력 지우고 고객 대기로</button>
    </ChartUtilityDialog>}
  </main>;
}
