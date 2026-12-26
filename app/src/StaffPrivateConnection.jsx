import { useId } from 'react';
import { LockKey } from '@phosphor-icons/react';
import './staffPrivateConnection.css';

const errors = {
  STAFF_PRIVATE_NOT_APPROVED: '매장 PC에서 이 기기와 직원의 외부 사용을 승인해 주세요.',
  STAFF_PRIVATE_VPN_REQUIRED: '매장 밖에서는 휴대폰의 직원용 WireGuard 연결을 확인해 주세요.',
  STAFF_PRIVATE_OFFLINE: '매장 PC에 연결하지 못했습니다. PC 프로그램이 켜져 있는지 확인해 주세요.',
  STAFF_PRIVATE_SIGN_IN_REQUIRED: '이 휴대폰에서 본인의 직원 계정으로 간편로그인해 주세요.',
  STAFF_PRIVATE_INVALID_ADDRESS: '이 기기를 승인한 뒤 매장 Wi‑Fi에서 차팅을 한 번 열어 주세요.',
  STAFF_PRIVATE_UNAVAILABLE: '비공개 연결을 확인하지 못했습니다. 잠시 뒤 자동으로 다시 확인합니다.',
};

export default function StaffPrivateConnection({ status }) {
  const titleId = useId();
  const code = status?.errorCode;
  const connected = status?.connected === true;
  const relay = status?.relayConfigured === true;
  const stateLabel = connected ? (status.transport === 'https-relay' ? '차팅 전용 연결됨' : '비공개 연결됨')
    : code === 'STAFF_PRIVATE_NOT_APPROVED' ? '관리자 승인 필요'
      : code === 'STAFF_PRIVATE_SIGN_IN_REQUIRED' ? '직원 로그인 필요'
        : status?.configured ? '자동 연결 대기' : '연결 준비 중';
  const message = !connected && code
    ? (Object.hasOwn(errors, code) ? errors[code] : errors.STAFF_PRIVATE_UNAVAILABLE)
    : null;
  const deviceCode = /^[A-Z0-9]{6}$/.test(status?.deviceCode ?? '') ? status.deviceCode : null;
  const showBankingHelp = status?.transport === 'vpn' || !relay && (status?.configured === true || code === 'STAFF_PRIVATE_VPN_REQUIRED');

  return <section className="staff-private-connection" aria-labelledby={titleId}>
    <header>
      <LockKey size={21} aria-hidden="true" />
      <h2 id={titleId}>매장 밖 비공개 연결</h2>
    </header>
    {deviceCode && <p>기기 확인 번호 <strong>{deviceCode}</strong></p>}
    <p className="staff-private-state" role="status">{stateLabel}</p>
    {message && <p>{message}</p>}
    {showBankingHelp && <details className="staff-private-help">
      <summary>은행 앱이 열리지 않을 때</summary>
      <p>WireGuard의 앱 목록에는 직원 차팅 앱만 포함해 주세요.</p>
      <p>그래도 막히면 차트를 기기에 저장한 뒤 직원용 WireGuard 연결을 끄고 은행 앱을 열어 주세요. 차팅으로 돌아올 때 같은 연결을 켜 주세요.</p>
    </details>}
  </section>;
}
