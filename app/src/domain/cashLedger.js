export const CASH_METHODS = Object.freeze({ card: '카드', cash: '현금', transfer: '계좌이체' });
export const CASH_KINDS = Object.freeze({ receipt: '수납', refund: '환급', void: '기록 취소' });
export function cashLedgerError(code, message) { return Object.assign(new Error(message), { code }); }
export function activeCashEntries(entries) {
  const voided = new Set(entries.filter(row => row.kind === 'void').map(row => row.referenceId));
  return entries.filter(row => row.kind !== 'void' && !voided.has(row.id));
}
export function refundableCashAmount(entries, receiptId) {
  const rows = activeCashEntries(entries), receipt = rows.find(row => row.id === receiptId && row.kind === 'receipt');
  return receipt ? receipt.amount - rows.filter(row => row.kind === 'refund' && row.referenceId === receiptId).reduce((sum, row) => sum + row.amount, 0) : 0;
}
export function summarizeCashLedger(entries, { from = '', to = '', customerId = '' } = {}) {
  const methods = Object.fromEntries(Object.keys(CASH_METHODS).map(method => [method, { receipt: 0, refund: 0, net: 0 }]));
  for (const row of activeCashEntries(entries)) {
    if (from && row.date < from || to && row.date > to || customerId && row.customerId !== customerId) continue;
    const target = methods[row.method];
    if (!target) throw cashLedgerError('CASH_DATA', '장부의 수납 수단을 확인해주세요.');
    target[row.kind] += row.amount; target.net = target.receipt - target.refund;
    if (!Number.isSafeInteger(target[row.kind]) || !Number.isSafeInteger(target.net)) throw cashLedgerError('CASH_TOTAL', '합계가 계산 범위를 넘었습니다. 조회 기간을 줄여주세요.');
  }
  return methods;
}
