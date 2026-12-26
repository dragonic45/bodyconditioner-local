import { WorkspaceMenuBar } from './WorkspaceMenuBar.jsx';
import './customerWorkflow.css';

// Navigation only: no appointment, visit, sale or benefit is created here.
export function CustomerWorkflowMenu({ customer, visitId = null, visitDate = null, compact = false, active, onNavigate, disabled = false, canBook = true, canReceive = false, canUseLedger = true }) {
  if (!customer || !onNavigate) return null;
  const menu = <WorkspaceMenuBar label="고객 업무 연결" enabled={!disabled} groups={[{ label: '연결 업무', items: [
    { label: '고객 정보', disabled: active === 'customers', run: () => onNavigate(customer, 'customers', visitId) },
    { label: '차팅', disabled: active === 'chart', run: () => onNavigate(customer, 'chart', visitId) },
    { label: '방문 이력', disabled: active === 'records', run: () => onNavigate(customer, 'records', visitId) },
    ...(canUseLedger ? [{ label: '장부', disabled: active === (canReceive ? 'receipts' : 'benefits'), run: () => onNavigate(customer, canReceive ? 'receipts' : 'benefits', visitId) }] : []),
    ...(canBook ? [{ label: '다음 예약 작성', run: () => onNavigate(customer, 'appointments', visitId) }] : []),
  ] }]} />;
  return compact ? <nav className="customer-workflow-mobile" aria-label="선택 고객의 연결 업무"><span><strong>{customer.name || '선택한 고객'}</strong><small>{visitDate ? `${visitDate} 방문` : visitId ? '선택한 방문' : '방문 선택 전'}</small></span>{menu}</nav> : menu;
}
