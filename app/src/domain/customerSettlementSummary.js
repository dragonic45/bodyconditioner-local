import { activeCashEntries, summarizeCashLedger } from './cashLedger.js';
import { getBenefitAvailability } from '../benefits.js';
import { shopDateKey } from '../shopDate.js';

const present = row => !row.deletedAt && !row.dataRequestRedacted && !row.customerDataRequestRedacted;
const latest = dates => dates.filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '')).sort().at(-1) ?? null;
export function customerSettlementSummary({ storeId, customer, visits = [], cashEntries = [], benefitAccounts = null, benefitEntries = [], today = shopDateKey() }) {
  const local = rows => rows.filter(row => row.storeId === storeId && row.customerId === customer.id && present(row));
  const cash = local(cashEntries), activeCash = activeCashEntries(cash);
  let receipt = 0, refund = 0, net = 0;
  try {
    if (activeCash.some(row => !['receipt', 'refund'].includes(row.kind) || !Number.isSafeInteger(row.amount) || row.amount <= 0)) throw new Error('Invalid cash');
    for (const total of Object.values(summarizeCashLedger(cash))) { receipt += total.receipt; refund += total.refund; }
    net = receipt - refund;
    if (![receipt, refund, net].every(Number.isSafeInteger)) throw new Error('Unsafe total');
  } catch { receipt = null; refund = null; net = null; }
  return { receipt, refund, net, lastVisit: latest(local(visits).map(row => row.date)),
    lastReceipt: latest(activeCash.filter(row => row.kind === 'receipt').map(row => row.date)),
    // Null means unavailable, never an empty/zero balance. Amounts and sessions stay per account.
    benefits: benefitAccounts === null ? null : local(benefitAccounts).map(account => {
      const expectedUnit = { balance: 'amount', pass: 'session', membership: 'session', mileage: 'point' }[account.type];
      const known = !!expectedUnit && (!account.unit || account.unit === expectedUnit) && Number.isFinite(account.currentValue)
        && Math.abs(account.currentValue) <= Number.MAX_SAFE_INTEGER && (expectedUnit !== 'amount' || Number.isSafeInteger(account.currentValue));
      const availability = known ? getBenefitAvailability(account, { occurredAt: today, ledgerEntries: local(benefitEntries) }).label : '잔여 확인 필요';
      return { id: account.id, name: account.name || '이용권', type: account.type, unit: account.unit || expectedUnit,
        currentValue: known ? account.currentValue : null, availability, validUntil: account.validUntil || null };
    }) };
}
