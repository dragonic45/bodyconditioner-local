import { activeCashEntries } from './cashLedger.js';
import { reconcileTossReceipts } from './tossPlaceReceipts.js';

const methods = { CARD: 'card', CASH: 'cash', ACCOUNT_TRANSFER: 'transfer' };
const fail = () => { throw Object.assign(new Error('대조할 매장·금액·기록을 확인하지 못했습니다. 기존 자료는 그대로입니다.'), { code: 'TOSS_COMPARISON_DATA' }); };
const dateOf = value => new Date(Date.parse(value) + 9 * 3600000).toISOString().slice(0, 10);
const sum = values => values.reduce((total, value) => {
  if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(total + value)) fail();
  return total + value;
}, 0);

// Projection only: no receipt commands, customer details, persistence or provider
// calls. A CANCELLED payment's amount is NOT a confirmed cancellation amount.
export function buildTossReceiptComparison({ inbox, entries, storeId }) {
  if (!storeId || inbox?.storeId !== storeId || !Array.isArray(inbox.rows) || !Array.isArray(entries)
    || typeof inbox.configured !== 'boolean' || !Number.isSafeInteger(inbox.version) || inbox.version < 0
    || (inbox.rows.length && (!inbox.merchantId || !inbox.lastSyncedAt))
    || (inbox.lastSyncedAt != null && (!/Z$/.test(inbox.lastSyncedAt) || !Number.isFinite(Date.parse(inbox.lastSyncedAt))))) fail();
  const source = inbox.rows.length ? reconcileTossReceipts(inbox.rows,
    { merchantId: inbox.merchantId, payments: [] }, { storeId, merchantId: inbox.merchantId }) : [];
  const local = entries.filter(entry => entry.storeId === storeId);
  if (new Set(local.map(entry => entry.id)).size !== local.length) fail();
  const cash = activeCashEntries(local);
  const claims = new Set();
  for (const row of source) {
    const claim = row.existingReceiptId ?? `cash:${storeId}:${row.receiptRequestId}`;
    if (claims.has(claim)) fail();
    claims.add(claim);
  }
  const linked = new Set();
  const rows = source.map(row => {
    const p = row.payment, method = methods[p.sourceType];
    const receiptId = row.existingReceiptId ?? `cash:${storeId}:${row.receiptRequestId}`;
    const saved = local.find(entry => entry.id === receiptId);
    const receipt = row.customerId && cash.find(entry => entry.id === receiptId && entry.kind === 'receipt'
      && entry.customerId === row.customerId && (entry.visitId ?? null) === (row.visitId ?? null));
    let cashReceipt = null, cashRefund = null, difference = null, candidates = 0, refundMethods = [];
    let status = row.customerId || saved ? 'LEDGER_CHANGED' : 'UNLINKED';
    if (receipt) {
      const refunds = cash.filter(entry => entry.kind === 'refund' && entry.referenceId === receipt.id);
      if (!Object.values(methods).includes(receipt.method) || refunds.some(entry => entry.customerId !== receipt.customerId
        || !Object.values(methods).includes(entry.method))) fail();
      refundMethods = [...new Set(refunds.map(entry => entry.method))];
      cashReceipt = sum([receipt.amount]); cashRefund = sum(refunds.map(entry => entry.amount));
      if (cashRefund > cashReceipt) fail();
      linked.add(receipt.id);
      if (!row.reviewReason) {
        difference = p.amount - cashReceipt;
        status = difference === 0 && receipt.method === method && receipt.date === dateOf(p.approvedAt)
          ? cashRefund ? 'REFUND_REVIEW' : 'AMOUNT_MATCHED' : 'LEDGER_CHANGED';
      }
    } else if (!row.customerId && !row.reviewReason) {
      candidates = cash.filter(entry => entry.kind === 'receipt' && !claims.has(entry.id) && entry.amount === p.amount
        && entry.method === method && entry.date === dateOf(p.approvedAt)).length;
      if (candidates) status = 'MANUAL_CANDIDATE';
    }
    // Even a full-looking cancellation must wait for Toss's partial-cancel
    // contract. Local refunds cannot be used as evidence of the provider amount.
    if (p.state === 'CANCELLED') status = 'CANCELLATION_UNCONFIRMED';
    if (row.reviewReason) status = 'SOURCE_REVIEW';
    return { key: row.key, paymentId: p.id, orderId: p.orderId, method: method ?? null, state: p.state,
      approvedAt: p.approvedAt, cancelledAt: p.cancelledAt, amount: p.amount,
      reviewReason: row.reviewReason, status, cashReceipt, cashRefund, refundMethods,
      approvalDifference: row.reviewReason ? null : difference, candidates,
      cancellationAmount: null, providerNet: null };
  });
  return {
    merchantId: inbox.merchantId, configured: inbox.configured, version: inbox.version,
    lastSyncedAt: inbox.lastSyncedAt, rows,
    totals: { count: rows.length, amountMatched: rows.filter(row => row.status === 'AMOUNT_MATCHED').length,
      review: rows.filter(row => row.status !== 'AMOUNT_MATCHED').length,
      sourceAmount: sum(rows.filter(row => !row.reviewReason).map(row => row.amount)),
      sourceExcluded: rows.filter(row => row.reviewReason).length,
      linkedReceipt: sum(rows.map(row => row.cashReceipt ?? 0)), linkedRefund: sum(rows.map(row => row.cashRefund ?? 0)),
      unlinkedReceipts: cash.filter(entry => entry.kind === 'receipt' && !linked.has(entry.id)).length,
      cancelled: rows.filter(row => row.state === 'CANCELLED').length,
      cancellationAmount: null, providerNet: null },
  };
}
