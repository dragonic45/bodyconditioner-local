import { shopDateKey } from '../shopDate.js';
import { validateBenefitConsumption } from './returnCyclesBenefits.js';

export const LEDGER_LABELS = Object.freeze({ topup: '충전금', balance: '잔금', charge: '관리금', outstanding: '미수금' });
export const STAFF_LEDGER_PORTAL = Object.freeze({
  search: 'staff-ledger-search',
  read: 'staff-ledger-read',
  save: 'staff-ledger-save',
});
export const isStaffLedgerPortalOperation = value => Object.values(STAFF_LEDGER_PORTAL).includes(value);
export const permitsTerminalLedgerEntry = input => ['management', 'topup', 'apply-prepaid'].includes(input?.operation)
  && !Object.hasOwn(input, 'kind') && (input.operation !== 'topup' || input.openingBalance === false);
export const ledgerFailure = (code, message) => Object.assign(new Error(message), { code: `CUSTOMER_LEDGER_${code}`, ledgerRejected: true });
const fail = (code, message) => { throw ledgerFailure(code, message); };
export const ledgerAmount = value => Number.isSafeInteger(value) && value >= 0;
export function isZeroManagementRecord(input) {
  return input?.operation === 'management' && input.amount === 0 && input.cashAmount === 0
    && Array.isArray(input.sources) && input.sources.length === 0;
}
export function ledgerDate(value) {
  const date = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '') || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) fail('INPUT', '장부 날짜를 확인해 주세요.');
  return value;
}
const add = (a, b) => { const result = a + b; if (!Number.isSafeInteger(result)) fail('AMOUNT', '금액의 계산 범위를 확인해 주세요.'); return result; };

// Later top-ups must not fund an earlier day or make intervening balances negative.
export function spendableLedgerBalance(account, entries, date) {
  if (account.type !== 'balance' || account.unit !== 'amount' || !ledgerAmount(account.currentValue)) return null;
  const future = new Map();
  for (const row of entries.filter(row => row.accountId === account.id && !row.deletedAt)) {
    const day = shopDateKey(row.occurredAt ?? row.createdAt);
    if (!day || !Number.isSafeInteger(row.delta)) return null;
    if (day > date) future.set(day, add(future.get(day) ?? 0, row.delta));
  }
  let before = account.currentValue;
  for (const delta of future.values()) before = add(before, -delta);
  let minimum = before;
  for (const day of [...future.keys()].sort()) { before = add(before, future.get(day)); minimum = Math.min(minimum, before); }
  return Math.max(0, Math.min(account.currentValue, minimum));
}

export function planLedgerFunding({ accounts = [], entries = [], amount, date, cashAmount = 0, usePrepaid = true }) {
  ledgerDate(date);
  if (!ledgerAmount(amount) || !ledgerAmount(cashAmount) || cashAmount > amount) fail('AMOUNT', '관리금과 별도로 받은 금액을 확인해 주세요.');
  const ordered = accounts.filter(account => account.type === 'balance' && !account.deletedAt)
    .sort((a, b) => String(a.validUntil || '9999-12-31').localeCompare(String(b.validUntil || '9999-12-31')) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || a.id.localeCompare(b.id));
  const sources = [], unavailable = [];
  let needed = amount - cashAmount, totalBalance = 0, availableBalance = 0;
  for (const account of ordered) {
    if (account.unit !== 'amount' || !ledgerAmount(account.currentValue) || !Number.isSafeInteger(account.revision) || account.revision < 1) fail('BALANCE', '충전 잔금을 확인하지 못했습니다. 새로고침 후 확인해 주세요.');
    totalBalance = add(totalBalance, account.currentValue);
    const available = spendableLedgerBalance(account, entries, date);
    let reason = '';
    try { validateBenefitConsumption(account, { quantity: 1, occurredAt: date }); }
    catch (error) { reason = error.message; }
    if (account.syncWritable === false) reason = '충전금의 최신 잔금 확인이 필요합니다.';
    if (available === null) reason = '충전 내역의 날짜·금액 확인이 필요합니다.';
    if (reason) { unavailable.push({ accountId: account.id, name: account.name, reason }); continue; }
    availableBalance = add(availableBalance, available);
    const used = usePrepaid ? Math.min(available, needed) : 0;
    if (used > 0) { sources.push({ accountId: account.id, expectedRevision: account.revision, amount: used }); needed -= used; }
  }
  const prepaidUsed = sources.reduce((sum, row) => add(sum, row.amount), 0);
  return { sources, prepaidUsed, cashPaid: cashAmount, outstanding: needed, totalBalance, availableBalance, balanceAfter: totalBalance - prepaidUsed, unavailable };
}

export function validateLedgerEvent(input) {
  const common = ['requestId', 'storeId', 'customerId', 'customerRevision', 'expectedRevision', 'confirmed', 'operation'];
  const fields = { topup: ['date', 'amount', 'accountId', 'expectedAccountRevision', 'method', 'openingBalance'],
    'refund-topup': ['date', 'amount', 'receiptId', 'expectedAccountRevision', 'method', 'reason'],
    management: ['date', 'amount', 'label', 'visitId', 'sources', 'cashAmount', 'method'],
    'apply-prepaid': ['date', 'chargeId', 'sources', 'cashAmount', 'method'] }[input?.operation];
  if (!fields || !input || Object.keys(input).sort().join() !== [...common, ...fields].sort().join()
    || !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(input.requestId ?? '')
    || [input.storeId, input.customerId].some(id => typeof id !== 'string' || !id || id.length > 256)
    || !ledgerAmount(input.customerRevision) || !ledgerAmount(input.expectedRevision) || input.confirmed !== true) fail('INPUT', '장부의 고객과 입력 내용을 확인해 주세요.');
  ledgerDate(input.date);
  if (!['card', 'cash', 'transfer'].includes(input.method)) fail('INPUT', '받은 돈의 수단을 선택해 주세요.');
  if (input.operation === 'refund-topup') {
    if (!ledgerAmount(input.amount) || input.amount === 0 || typeof input.receiptId !== 'string' || !input.receiptId
      || !Number.isSafeInteger(input.expectedAccountRevision) || input.expectedAccountRevision < 1
      || typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 120 || /[\u0000-\u001f\u007f]/.test(input.reason)) fail('INPUT', '돌려줄 충전금과 반환 사유를 확인해 주세요.');
  } else if (input.operation === 'topup') {
    if (!ledgerAmount(input.amount) || input.amount === 0 || typeof input.openingBalance !== 'boolean'
      || (input.accountId === null ? input.expectedAccountRevision !== null : typeof input.accountId !== 'string' || !input.accountId || !Number.isSafeInteger(input.expectedAccountRevision) || input.expectedAccountRevision < 1)) fail('INPUT', '충전할 금액과 잔금을 확인해 주세요.');
  } else {
    if (!ledgerAmount(input.cashAmount) || !Array.isArray(input.sources) || input.sources.length > 30
      || new Set(input.sources.map(row => row?.accountId)).size !== input.sources.length
      || input.sources.some(row => !row || Object.keys(row).sort().join() !== 'accountId,amount,expectedRevision' || typeof row.accountId !== 'string' || !row.accountId
        || !Number.isSafeInteger(row.expectedRevision) || row.expectedRevision < 1 || !ledgerAmount(row.amount) || row.amount === 0)) fail('INPUT', '사용할 충전금과 별도로 받은 금액을 확인해 주세요.');
    if (input.operation === 'management' && (!ledgerAmount(input.amount) || typeof input.label !== 'string' || !input.label.trim() || input.label.length > 120
      || /[\u0000-\u001f\u007f]/.test(input.label) || input.visitId !== null && (typeof input.visitId !== 'string' || !input.visitId))) fail('INPUT', '관리 날짜·내용·관리금을 확인해 주세요.');
    if (input.operation === 'apply-prepaid' && (typeof input.chargeId !== 'string' || !input.chargeId || !input.sources.length && !input.cashAmount)) fail('INPUT', '미수금을 정리할 내역과 금액을 선택해 주세요.');
  }
  return input;
}

// Only NEW balance-use entries carry this explicit, store-scoped reference.
export function validLedgerChargeReference(entry) {
  if (typeof entry.ledgerChargeId !== 'string' || !entry.ledgerChargeId.startsWith('settlement:') || entry.benefitType !== 'balance' || entry.unit !== 'amount') return false;
  try {
    const tuple = JSON.parse(entry.ledgerChargeId.slice('settlement:'.length));
    return Array.isArray(tuple) && tuple.length === 2 && tuple[0] === entry.storeId
      && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(tuple[1]);
  } catch { return false; }
}

export function ledgerAcknowledgmentSnapshot(workspace, chargeId) {
  const charge = workspace.charges.find(row => row.id === chargeId && row.status !== 'void');
  const accounts = workspace.prepaidAccounts;
  if (!charge || !Array.isArray(accounts) || typeof workspace.signatureGuardianRequired !== 'boolean' || [charge.amount, charge.cashApplied, charge.benefitApplied, charge.outstanding].some(value => !ledgerAmount(value))
    || accounts.some(row => row.unit !== 'amount' || !ledgerAmount(row.currentValue))) fail('SIGNATURE', '현재 장부 금액과 잔금을 확인한 뒤 서명을 준비해 주세요.');
  const remainingBalance = accounts.reduce((sum, row) => add(sum, row.currentValue), 0);
  return validateLedgerAcknowledgmentSnapshot({ schema: 'customer-ledger-ack-v1', storeId: workspace.customer.storeId,
    customer: { id: workspace.customer.id, name: workspace.customer.name }, chargeId, ledgerRevision: workspace.revision,
    date: charge.date, label: charge.label, managementAmount: charge.amount, balanceUsed: charge.benefitApplied,
    cashPaid: charge.cashApplied, outstanding: charge.outstanding, remainingBalance, retentionBasis: workspace.signatureRetentionBasis ?? { lastManagementDate: charge.date, benefitEndDate: null }, requiresGuardian: workspace.signatureGuardianRequired === true });
}

export function ledgerGuardianRequired(customer, today = shopDateKey()) {
  if (customer.birth) {
    const raw = String(customer.birth), birth = /^\d{8}$/.test(raw) ? `${raw.slice(0,4)}-${raw.slice(4,6)}-${raw.slice(6)}` : raw;
    try { ledgerDate(birth); } catch { return null; }
    if (birth > today) return null;
    const age = Number(today.slice(0,4)) - Number(birth.slice(0,4)) - (today.slice(5) < birth.slice(5) ? 1 : 0);
    return age < 14;
  }
  return Number.isFinite(customer.age) && customer.age >= 0 && customer.age < 14;
}

export function validateLedgerAcknowledgmentSnapshot(value) {
  const fields = ['schema','storeId','customer','chargeId','ledgerRevision','date','label','managementAmount','balanceUsed','cashPaid','outstanding','remainingBalance','requiresGuardian','retentionBasis'];
  if (!value || Object.keys(value).sort().join() !== fields.sort().join() || value.schema !== 'customer-ledger-ack-v1'
    || typeof value.storeId !== 'string' || !value.storeId || typeof value.chargeId !== 'string' || !value.chargeId
    || !value.customer || Object.keys(value.customer).sort().join() !== 'id,name'
    || typeof value.customer.id !== 'string' || !value.customer.id || typeof value.customer.name !== 'string' || !value.customer.name.trim() || value.customer.name.length > 200
    || typeof value.label !== 'string' || !value.label.trim() || value.label.length > 120
    || typeof value.requiresGuardian !== 'boolean' || !ledgerAmount(value.ledgerRevision) || ['managementAmount','balanceUsed','cashPaid','outstanding','remainingBalance'].some(key => !ledgerAmount(value[key]))
    || add(add(value.balanceUsed, value.cashPaid), value.outstanding) !== value.managementAmount) fail('SIGNATURE', '확정한 장부의 금액과 고객을 확인해 주세요.');
  ledgerDate(value.date);
  if (!value.retentionBasis || Object.keys(value.retentionBasis).sort().join() !== 'benefitEndDate,lastManagementDate') fail('SIGNATURE', '서명 보관 기준일을 확인해 주세요.');
  for (const day of Object.values(value.retentionBasis)) if (day !== null) ledgerDate(day);
  return structuredClone(value);
}
