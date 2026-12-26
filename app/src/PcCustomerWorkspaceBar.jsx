import { LockKey } from '@phosphor-icons/react';
import { CustomerQuickSwitch } from './CustomerQuickSwitch.jsx';
import { customerContactLabel } from './domain/customerIdentityLabel.js';

const workPages = [
  ['customers', '고객정보'], ['chart', '차팅'], ['records', '방문 이력'],
  ['receipts', '장부'], ['appointments', '예약'],
];

// View navigation only. The owning workspace checks permissions and unsaved work.
export function PcCustomerWorkspaceBar({ customer, customers, storeId, pages, lockedPages = [], active, disabled, onSelect, onNavigate, onOpenSurveys, onOpenVisitHistory, visitGroupControl, planLabel, directOffice }) {
  if (!customer) return null;
  return <section className="pc-customer-workbar" aria-label="현재 고객 업무">
    <div className="pc-customer-context">
      {planLabel}
      <CustomerQuickSwitch compact customers={customers} customer={customer} storeId={storeId} includeArchived={false} disabled={disabled} onSelect={onSelect} />
      <span className="pc-customer-contact">{customerContactLabel(customer)}</span>
    </div>
    <nav aria-label="현재 고객의 업무 바로가기">
      {[...workPages.filter(([id]) => pages.includes(id)), ...(onOpenSurveys ? [['surveys', '설문']] : [])].map(([id, label]) => {
        const locked = lockedPages.includes(id);
        return <button type="button" key={id} disabled={disabled} aria-current={active === id ? 'page' : undefined}
          className={locked ? 'is-public-feature-locked' : undefined}
          aria-label={locked ? `${label} · 유료 기능` : undefined} aria-haspopup={locked ? 'dialog' : undefined}
          onClick={() => id === 'surveys' ? onOpenSurveys(customer)
            : id === 'records' && onOpenVisitHistory ? onOpenVisitHistory(customer)
            : (active !== id || id === 'receipts') && onNavigate(customer, id)}>
          {label}{locked && <LockKey size={13} aria-hidden="true" />}
        </button>;
      })}
      {visitGroupControl}
      {directOffice}
    </nav>
  </section>;
}
