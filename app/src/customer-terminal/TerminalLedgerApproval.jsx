import { useEffect, useRef, useState } from 'react';
import { ChartUtilityDialog } from '../ChartUtilityDialog.jsx';
import './terminalLedgerApproval.css';

export function TerminalLedgerApproval({ api, available, disabled }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!available) setOpen(false); }, [available]);
  if (!available || !api?.approveTerminalLedger) return null;
  return <>
    <button type="button" disabled={disabled} onClick={() => setOpen(true)}>태블릿 장부 설정</button>
    {open && <ApprovalDialog api={api} onClose={() => setOpen(false)} />}
  </>;
}

function ApprovalDialog({ api, onClose }) {
  const [devices, setDevices] = useState(null);
  const [target, setTarget] = useState('');
  const [approval, setApproval] = useState(null);
  const [configured, setConfigured] = useState(null);
  const [password, setPassword] = useState(''), [confirmation, setConfirmation] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false), sending = useRef(false);
  useEffect(() => {
    active.current = true;
    let cancelled = false;
    api.devices().then(result => {
      if (cancelled) return;
      const tablets = (result.devices ?? []).filter(device => device.customerOnly === true && device.platform === 'android');
      setDevices(tablets);
      if (tablets.length === 1) setTarget(tablets[0].deviceId);
    }).catch(() => { if (!cancelled) setError('매장에 등록된 고객용 태블릿을 불러오지 못했습니다. PC 연결을 다시 확인해 주세요.'); });
    return () => { cancelled = true; active.current = false; };
  }, [api]);
  useEffect(() => {
    if (!target || !api.terminalLedgerPassword) return;
    let cancelled = false;
    api.terminalLedgerPassword({ targetDeviceId: target, operation: 'status' }).then(result => {
      if (cancelled) return;
      if (result.deviceId !== target || typeof result.configured !== 'boolean') throw new Error();
      setConfigured(result.configured);
    }).catch(() => { if (!cancelled) setError('이 태블릿의 비밀번호 설정 상태를 읽지 못했습니다.'); });
    return () => { cancelled = true; };
  }, [api, target]);
  useEffect(() => {
    if (!approval) return;
    const timer = setTimeout(() => {
      setApproval(null);
      setError('승인 번호 표시 시간이 지났습니다. 번호가 필요하면 다시 발급해 주세요.');
    }, approval.validForSeconds * 1000);
    return () => clearTimeout(timer);
  }, [approval]);

  async function approve(event) {
    event.preventDefault();
    if (sending.current || !devices?.some(device => device.deviceId === target)) return;
    sending.current = true;
    setApproval(null); setError(''); setBusy(true);
    try {
      const result = await api.approveTerminalLedger(target);
      if (!active.current) return;
      if (result.deviceId !== target || typeof result.code !== 'string' || !/^\d{6}$/.test(result.code) || result.validForSeconds !== 120) {
        throw new Error('선택한 태블릿의 승인 번호를 확인하지 못했습니다.');
      }
      setApproval(result);
    } catch (failure) {
      if (active.current) setError(failure.code === 'CUSTOMER_TERMINAL_DEVICE_BUSY'
        ? '태블릿에 열린 설문이나 서명을 먼저 마쳐 주세요.'
        : failure.message || '현재 매장 PC의 관리자 로그인과 태블릿 연결을 확인해 주세요.');
    } finally {
      sending.current = false;
      if (active.current) setBusy(false);
    }
  }
  async function changePassword(operation) {
    if (sending.current || !target) return;
    if (operation === 'set' && (!/^\d{8,12}$/.test(password) || confirmation !== password)) {
      setError('숫자 8~12자리와 비밀번호 확인을 맞춰 주세요.');
      return;
    }
    sending.current = true;
    setBusy(true); setNotice(''); setError('');
    try {
      const result = await api.terminalLedgerPassword({ targetDeviceId: target, operation,
        ...(operation === 'set' ? { password } : {}) });
      if (!active.current) return;
      if (result.deviceId !== target || result.configured !== (operation === 'set')) throw Error();
      setConfigured(result.configured);
      setApproval(null);
      setNotice(result.configured ? '저장했습니다. 이제 이 태블릿에서 장부 비밀번호로 열 수 있습니다.' : '장부 비밀번호 사용을 해제했습니다.');
    } catch {
      if (active.current) setError('장부 비밀번호 변경을 확인하지 못했습니다. 현재 매장 PC의 관리자 로그인을 확인해 주세요.');
    } finally {
      sending.current = false;
      if (active.current) { setBusy(false); setPassword(''); setConfirmation(''); }
    }
  }

  return <ChartUtilityDialog title="태블릿 장부 설정" onClose={() => { if (!sending.current) onClose(); }}>
    {devices === null && !error && <p role="status">등록된 고객용 태블릿을 찾고 있습니다.</p>}
    {devices?.length === 0 && <p>이 매장에 등록된 고객용 태블릿이 없습니다.</p>}
    {!!devices?.length && <label>고객용 태블릿<select value={target} disabled={busy} required onChange={event => {
      setTarget(event.target.value); setApproval(null); setConfigured(null); setPassword(''); setConfirmation(''); setError(''); setNotice('');
    }}>
        <option value="">태블릿 선택</option>
        {devices.map((device, index) => <option value={device.deviceId} key={device.deviceId}>{device.displayName || `고객용 태블릿 ${index + 1}`}</option>)}
      </select></label>}
    {target && api.terminalLedgerPassword && <section className="terminal-ledger-setting-section" aria-labelledby="terminal-ledger-password-title">
      <h3 id="terminal-ledger-password-title">직원용 장부 비밀번호</h3>
      <p>이 태블릿의 <strong>직원 장부 작성</strong>에서 사용할 번호를 한 번 설정하세요. 작성하려면 매장 PC에 관리자 로그인이 필요합니다.</p>
      <p role="status">{configured === null ? '설정 상태 확인 중' : configured ? '비밀번호 사용 중' : '비밀번호 미설정'}</p>
      <form className="terminal-ledger-password-fields" onSubmit={event => { event.preventDefault(); void changePassword('set'); }}>
        <label>장부 비밀번호<input type="password" inputMode="numeric" autoComplete="new-password" minLength={8} maxLength={12} pattern="[0-9]{8,12}"
          value={password} disabled={busy} onChange={event => setPassword(event.target.value)} placeholder="숫자 8~12자리" required /></label>
        <label>비밀번호 확인<input type="password" inputMode="numeric" autoComplete="new-password" minLength={8} maxLength={12} pattern="[0-9]{8,12}"
          value={confirmation} disabled={busy} onChange={event => setConfirmation(event.target.value)} required /></label>
        <div className="terminal-ledger-setting-actions">
          <button type="submit" className="primary-button" disabled={busy || password.length < 8 || confirmation.length < 8}>비밀번호 저장</button>
          {configured && <button type="button" disabled={busy} onClick={() => void changePassword('clear')}>비밀번호 사용 해제</button>}
        </div>
      </form>
    </section>}
    {!!devices?.length && <section className="terminal-ledger-setting-section" aria-labelledby="terminal-ledger-one-time-title">
      <h3 id="terminal-ledger-one-time-title">일회용 승인 번호</h3>
      <form onSubmit={approve}><button type="submit" disabled={!target || busy || !!approval}>승인 번호 만들기</button></form>
    </section>}
    {approval && <section className="terminal-ledger-issued-code" aria-label="태블릿 장부 승인 번호">
      <p>직원에게만 번호를 보여 주세요. 번호는 2분 동안 한 번 사용할 수 있습니다.</p>
      <strong aria-label="6자리 승인 번호">{approval.code}</strong>
    </section>}
    {notice && <p className="success-note" role="status">{notice}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </ChartUtilityDialog>;
}
