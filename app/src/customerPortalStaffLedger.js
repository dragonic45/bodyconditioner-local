import { availableCustomerChoices, matchesCustomerIdentity } from './domain/customerIdentityLabel.js';
import { permitsTerminalLedgerEntry, STAFF_LEDGER_PORTAL, validateLedgerEvent } from './domain/customerLedger.js';

const invalid = message => Object.assign(new Error(message), { code: 'CUSTOMER_PORTAL_LEDGER_INVALID' });
const id = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 256;
const exact = (value, key) => value && Object.keys(value).length === 1 && Object.hasOwn(value, key);
const project = (row, keys) => Object.fromEntries(keys.filter(key => row[key] !== undefined).map(key => [key, row[key]]));

function customerChoice(customer) {
  const digits = String(customer.phone || customer.phoneNormalized || '').replace(/\D/g, '');
  return {
    id: customer.id, storeId: customer.storeId, name: customer.name ?? '', revision: customer.revision ?? 0,
    phone: digits ? `연락처 끝 ${digits.slice(-4)}` : '',
    birth: customer.birth || customer.birthDate || customer.birthdate || '',
  };
}

function ledgerView(ledger, customer, storeId) {
  if (ledger?.customer?.id !== customer.id || ledger.customer.storeId !== storeId
    || !Array.isArray(ledger.charges) || !Array.isArray(ledger.prepaidAccounts) || !Array.isArray(ledger.prepaidEntries)) {
    throw invalid('선택한 고객의 장부와 잔금을 확인해 주세요.');
  }
  return {
    customer: project(ledger.customer, ['id', 'storeId', 'name', 'revision']),
    revision: ledger.revision, totals: ledger.totals,
    ledgerTopups: ledger.ledgerTopups.map(row => project(row, ['id', 'accountId', 'date', 'amount', 'method', 'refundableAmount'])),
    charges: ledger.charges.map(row => project(row, ['id', 'date', 'label', 'status', 'visitId', 'amount', 'benefitApplied', 'cashApplied', 'outstanding'])),
    prepaidAccounts: ledger.prepaidAccounts.map(row => project(row,
      ['id', 'type', 'unit', 'name', 'status', 'currentValue', 'revision', 'validFrom', 'validUntil', 'createdAt', 'syncWritable'])),
    prepaidEntries: ledger.prepaidEntries.map(row => project(row, ['accountId', 'delta', 'occurredAt', 'createdAt', 'deletedAt'])),
    ledgerVisits: ledger.visits.map(({ id, date }) => ({ id, date, storeId, customerId: customer.id })),
  };
}

export async function runStaffLedgerPortal(job, current) {
  const { operation, payload, source } = job;
  const terminal = source.customerTerminal === true;
  const terminalApproved = terminal && source.customerTerminalLedger === true && source.pcDeviceId === current.binding.deviceId;
  const requireLedger = () => {
    const runtime = current.check();
    if (runtime.staffLedgerEnabled !== true || source.platform !== 'android' || terminal && !terminalApproved
      || runtime.actor.role !== 'director' || runtime.actor.storeId !== current.binding.storeId) {
      throw Object.assign(new Error('직원용 기기와 연결된 매장 PC에서 같은 매장의 관리자로 로그인해 주세요.'), { code: 'CUSTOMER_PORTAL_FORBIDDEN' });
    }
    return runtime;
  };
  const runtime = requireLedger();
  const storeId = current.binding.storeId;
  const people = availableCustomerChoices(runtime.clinic.customers, { storeId, includeArchived: false })
    .filter(customer => customer.storeId === storeId);
  if (operation === STAFF_LEDGER_PORTAL.search) {
    if (!exact(payload, 'query') || typeof payload.query !== 'string' || !payload.query.trim() || payload.query.length > 80) {
      throw invalid('고객 이름이나 전화번호를 입력해 주세요.');
    }
    const matching = people.filter(customer => matchesCustomerIdentity(customer, payload.query));
    matching.sort((left, right) => (left.name ?? '').localeCompare(right.name ?? '', 'ko', { numeric: true }) || left.id.localeCompare(right.id));
    requireLedger();
    return { customers: matching.slice(0, 20).map(customerChoice), more: matching.length > 20 };
  }

  const input = operation === STAFF_LEDGER_PORTAL.save ? payload?.input : payload;
  const customer = people.find(row => row.id === input?.customerId);
  if (!id(input?.customerId) || !customer) throw invalid('현재 매장의 사용 중인 고객을 다시 선택해 주세요.');
  let ledger;
  if (operation === STAFF_LEDGER_PORTAL.read) {
    if (!exact(payload, 'customerId')) throw invalid('장부를 읽을 고객 한 명을 선택해 주세요.');
    ledger = await runtime.clinic.readCustomerSettlement(customer.id, runtime.actor);
  } else {
    if (!exact(payload, 'input') || input.storeId !== storeId) throw invalid('현재 매장 고객의 장부 입력을 확인해 주세요.');
    if (terminal && !permitsTerminalLedgerEntry(input)) throw invalid('반환과 정정은 매장 PC에서 진행해 주세요.');
    validateLedgerEvent(input);
    ledger = await runtime.clinic.recordCustomerLedger(input, runtime.actor);
  }
  requireLedger();
  const workspace = ledgerView(ledger, customer, storeId);
  if (operation === STAFF_LEDGER_PORTAL.save) runtime.onStaffLedgerSaved?.(customer.id);
  return { workspace };
}
