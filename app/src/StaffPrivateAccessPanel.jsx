import { useEffect, useRef, useState } from 'react';
import { LockKey } from '@phosphor-icons/react';
import { pairedHubClient } from './native/pairedHubClient.js';
import StaffPrivateConnection from './StaffPrivateConnection.jsx';

export function MobileStaffPrivateAccess({ onStatusChange }) {
  const [status, setStatus] = useState(null);
  const onChange = useRef(onStatusChange);
  onChange.current = onStatusChange;
  useEffect(() => {
    let live = true;
    let timer;
    let connected = false;
    const notifyConnectionChange = () => {
      Promise.resolve().then(() => { if (live) return onChange.current?.(); }).catch(() => {});
    };
    async function refresh() {
      try {
        const value = await pairedHubClient.staffPrivate({ action: 'status' });
        if (!live || !value) return;
        const changed = connected !== (value.connected === true);
        connected = value.connected === true;
        setStatus(value);
        if (changed) notifyConnectionChange();
      } catch {
        if (!live) return;
        if (connected) notifyConnectionChange();
        connected = false;
        setStatus(previous => previous && { ...previous, connected: false, errorCode: 'STAFF_PRIVATE_UNAVAILABLE' });
      } finally {
        if (live) timer = setTimeout(refresh, 5_000);
      }
    }
    void refresh();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);
  return status ? <StaffPrivateConnection status={status} /> : null;
}

export function DesktopStaffPrivateAccess() {
  const [access, setAccess] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const approvalUpdate = useRef({ running: false, version: 0 });

  useEffect(() => {
    let live = true;
    let timer;
    async function refresh() {
      const { running, version } = approvalUpdate.current;
      if (!running) {
        try {
          const value = await pairedHubClient.staffPrivate({ action: 'list' });
          if (live && version === approvalUpdate.current.version) {
            setAccess(value);
            setError(false);
          }
        } catch {
          if (live && version === approvalUpdate.current.version) setError(true);
        }
      }
      if (live) timer = setTimeout(refresh, 5_000);
    }
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, []);

  async function update(entry) {
    if (approvalUpdate.current.running || (!access.available && !entry.approved)) return;
    approvalUpdate.current.running = true;
    approvalUpdate.current.version += 1;
    setBusy(true);
    setError(false);
    try {
      setAccess(await pairedHubClient.staffPrivate({ action: entry.approved ? 'revoke' : 'allow', approvalId: entry.approvalId }));
    } catch { setError(true); }
    finally {
      approvalUpdate.current.running = false;
      setBusy(false);
    }
  }

  const transportLabel = {
    background_running: '비공개 연결 서비스가 백그라운드에서 실행 중입니다.',
    background_starting: '비공개 연결 서비스를 시작하고 있습니다.',
    background_stopped: '비공개 연결 서비스가 중지돼 있습니다.',
    previous_tunnel_running: '이전 비공개 연결이 실행 중입니다.',
    previous_tunnel_stopped: '이전 비공개 연결이 중지돼 있습니다.',
    not_registered: '이 PC의 최초 비공개 연결 등록이 필요합니다.',
  }[access?.transport?.state];

  return <section className="staff-private-connection" aria-label="직원 외부 접속 관리">
    <header><LockKey size={21} aria-hidden="true" /><h2>직원 외부 접속 관리</h2></header>
    <p>매장 Wi‑Fi에서 연결한 휴대폰과 직원 계정을 승인합니다. 등록한 비공개 네트워크를 사용할 수 있으면 승인된 휴대폰에서 자동으로 연결을 확인합니다.</p>
    {transportLabel && <p role="status">{transportLabel}</p>}
    {error && <p role="alert">외부 접속 설정을 처리하지 못했습니다. 매장관리자 로그인과 기기 연결을 확인해 주세요.</p>}
    {access && !access.available && <p role="status">이 PC에서 비공개 접속을 준비하지 못했습니다.</p>}
    {access?.entries?.length === 0 && <p>매장 Wi‑Fi에서 직원 휴대폰을 연결하고 본인 계정을 확인하면 여기에 표시됩니다.</p>}
    {access?.entries?.length > 0 && <ul className="staff-private-device-list">
      {access.entries.map(entry => <li key={entry.approvalId}>
        <span><strong>{entry.staffName}</strong> · {entry.deviceName} · {entry.deviceCode}</span>
        <button className="secondary-button" type="button" disabled={busy || (!access.available && !entry.approved)}
          aria-label={`${entry.staffName} ${entry.deviceName} ${entry.approved ? '외부 접속 승인 회수' : '외부 접속 승인'}`}
          onClick={() => void update(entry)}>{entry.approved ? '승인 회수' : '외부 접속 승인'}</button>
      </li>)}
    </ul>}
  </section>;
}
