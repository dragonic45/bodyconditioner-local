import { formatBenefitRemaining } from './benefits.js';

const groups = [
  { id: 'balance', title: '충전 잔액', types: ['balance'], empty: '등록된 충전 잔액이 없습니다.' },
  { id: 'usage', title: '이용 횟수·기간', types: ['pass', 'membership'], empty: '등록된 횟수·기간 이용권이 없습니다.' },
  { id: 'points', title: '적립 포인트', types: ['mileage'], empty: '등록된 포인트가 없습니다.' },
];
const expectedUnits = { balance: 'amount', pass: 'session', membership: 'session', mileage: 'point' };

function balanceLabel(account) {
  const unit = expectedUnits[account.type];
  if (!unit || account.unit !== unit || typeof account.currentValue !== 'number' || !Number.isFinite(account.currentValue)) return '확인 필요';
  return formatBenefitRemaining(account, account.currentValue);
}

// Read the already-scoped summary. No balance calculation, conversion or writes.
export function CustomerSettlementBalances({ benefits, onManage, navigationDisabled = false, needsRefresh = false }) {
  const known = Array.isArray(benefits), accounts = known ? benefits : [];
  const unknownTypes = accounts.filter(account => !Object.hasOwn(expectedUnits, account.type));
  const visibleGroups = unknownTypes.length ? [...groups, { id: 'other', title: '확인할 이용 잔여', types: [], empty: '' }] : groups;
  return <section className="customer-settlement-balances" aria-label="고객 현재 충전·이용권·포인트">
    <div className="customer-settlement-balances-heading"><div><h4>현재 충전·이용권·포인트</h4><p>고객 전체의 현재 잔여입니다. 각 이용권의 사용 조건과 기한을 확인해 주세요.</p></div>
      {onManage && <button type="button" disabled={navigationDisabled} onClick={onManage}>충전·이용권·포인트 관리</button>}
    </div>
    {needsRefresh && <p className="customer-settlement-balance-review">최신 잔여 확인이 필요합니다. 진행 중인 저장 또는 새로고침 결과를 확인해 주세요.</p>}
    <div className="customer-settlement-balance-groups">{visibleGroups.map(group => {
      const rows = group.id === 'other' ? unknownTypes : accounts.filter(account => group.types.includes(account.type));
      return <section className="customer-settlement-balance-group" key={group.id} aria-label={group.title}>
        <header><h5>{group.title}</h5>{known && <span>{rows.length}개</span>}</header>
        {!known ? <p className="customer-settlement-balance-empty"><strong>확인 필요</strong><span>현재 잔여 자료를 확인하지 못했습니다.</span></p>
          : rows.length === 0 ? <p className="customer-settlement-balance-empty">{group.empty}</p>
            : <ul>{rows.map(account => <li className="customer-benefit-balance" key={account.id}>
              <div className="customer-benefit-balance-main"><strong>{account.name}</strong><b>{balanceLabel(account)}</b></div>
              <div className="customer-benefit-balance-condition"><span>{account.availability || '사용 조건 확인 필요'}</span>{account.validUntil && <span>기한 {account.validUntil}</span>}</div>
            </li>)}</ul>}
      </section>;
    })}</div>
  </section>;
}
