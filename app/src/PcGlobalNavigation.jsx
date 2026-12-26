import { UserManualButton } from './UserManualButton.jsx';
import { UserCircle } from '@phosphor-icons/react';
import './pcGlobalNavigation.css';

/** Reuses the same role-filtered routes and leave-page guards as the sidebar. */
export function PcGlobalNavigation({ edition, label, staffName, items, active, onNavigate, inert, planLabel, directOffice }) {
  return <header className="pc-global-navigation" role="banner" aria-label={edition === 'headquarters' ? '본사 공통 메뉴' : '매장 공통 메뉴'} inert={inert}>
    <div className="pc-global-location"><strong>바디컨디셔너</strong>{planLabel}<span>{edition === 'headquarters' ? '본사관리' : '매장 업무'} · {label}</span></div>
    <nav aria-label="주요 업무 바로가기">{items.filter(item => ['appointments', 'customers', 'receipts', 'programs'].includes(item.id)).map(({ id, label: name, Icon }) =>
      <button key={id} type="button" aria-label={`${name} 바로가기`} aria-current={active(id) ? 'page' : undefined} onClick={() => onNavigate(id)}>{Icon && <Icon size={19} aria-hidden="true" />}<span>{name}</span></button>)}</nav>
    <div className="pc-global-utilities">{directOffice}<span className="pc-global-identity" title="이 PC의 현재 업무 계정"><UserCircle size={20} aria-hidden="true" />{staffName}</span><UserManualButton /></div>
  </header>;
}
