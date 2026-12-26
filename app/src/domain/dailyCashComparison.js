import { activeCashEntries, CASH_METHODS, summarizeCashLedger } from './cashLedger.js';
import { dateKey } from './localAppointments.js';

const fail = message => { throw Object.assign(new Error(message), { code: 'CASH_COMPARISON_DATA' }); };
const sum = values => values.reduce((total, value) => {
  if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(total + value)) fail('금액 합계가 계산 범위를 넘었습니다. 원기록을 확인해주세요.');
  return total + value;
}, 0);
const confirmedAmount = value => {
  if (value == null) return null;
  if (!Number.isSafeInteger(value) || value < 0) fail('확인 금액은 0 이상의 정수로 입력해주세요.');
  return value;
};

// Provider-independent, read-only control totals. Blank is not zero and an equal
// net alone is not a match. The caller obtains entries through the existing
// authenticated local ledger read; no source/payment/ledger mutation occurs here.
export function compareDailyCash({ storeId, day, entries, confirmed = {} }) {
  if (typeof storeId !== 'string' || !storeId || !Array.isArray(entries) || !confirmed || typeof confirmed !== 'object') fail('대조할 매장과 자료를 확인해주세요.');
  try { dateKey(day); } catch { fail('대조 날짜를 정확히 선택해주세요.'); }
  const local = entries.filter(entry => entry.storeId === storeId);
  if (new Set(local.map(entry => entry.id)).size !== local.length) fail('중복된 장부 기록이 있습니다. 원기록을 확인해주세요.');
  // Apply corrections before selecting the day: a later void still cancels the
  // original entry. Other stores' voids cannot remove this store's entries.
  const active = activeCashEntries(local).filter(entry => entry.date === day);
  if (active.some(entry => !['receipt', 'refund'].includes(entry.kind) || !Object.hasOwn(CASH_METHODS, entry.method)
    || !Number.isSafeInteger(entry.amount) || entry.amount <= 0)) fail('장부 금액·수단을 확인하지 못했습니다. 0원으로 처리하지 않습니다.');
  const totals = summarizeCashLedger(local, { from: day, to: day });
  const rows = Object.keys(CASH_METHODS).map(method => {
    const receipt = confirmedAmount(confirmed[method]?.receipt), refund = confirmedAmount(confirmed[method]?.refund);
    const receiptDifference = receipt == null ? null : receipt - totals[method].receipt;
    const refundDifference = refund == null ? null : refund - totals[method].refund;
    const differences = [receiptDifference, refundDifference];
    return { method, ledger: { ...totals[method] }, confirmed: { receipt, refund, net: receipt == null || refund == null ? null : receipt - refund },
      counts: { receipt: active.filter(entry => entry.method === method && entry.kind === 'receipt').length,
        refund: active.filter(entry => entry.method === method && entry.kind === 'refund').length },
      receiptDifference, refundDifference,
      status: differences.some(value => value !== null && value !== 0) ? 'DIFFERENT' : differences.includes(null) ? 'UNCONFIRMED' : 'MATCHED' };
  });
  const ledger = { receipt: sum(rows.map(row => row.ledger.receipt)), refund: sum(rows.map(row => row.ledger.refund)) };
  ledger.net = ledger.receipt - ledger.refund;
  const checked = { receipt: rows.some(row => row.confirmed.receipt == null) ? null : sum(rows.map(row => row.confirmed.receipt)),
    refund: rows.some(row => row.confirmed.refund == null) ? null : sum(rows.map(row => row.confirmed.refund)) };
  checked.net = checked.receipt == null || checked.refund == null ? null : checked.receipt - checked.refund;
  return { day, rows, ledger, confirmed: checked,
    status: rows.some(row => row.status === 'DIFFERENT') ? 'DIFFERENT' : rows.some(row => row.status === 'UNCONFIRMED') ? 'UNCONFIRMED' : 'MATCHED' };
}
