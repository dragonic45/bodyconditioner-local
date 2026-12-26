// Read-only Toss Place pilot. The persisted inbox is separate from the cash ledger.
// A production receiver must save the whole reconciled batch before acknowledging it
// or advancing its query checkpoint. Never regenerate request IDs while applying it.
import { activeCashEntries } from './cashLedger.js';

const METHODS = Object.freeze({ CARD: 'card', CASH: 'cash', ACCOUNT_TRANSFER: 'transfer' });
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const id = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\s\x00-\x1f\x7f]/.test(value);
const zoned = value => typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value);
const stamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)?$/.test(value) && Number.isFinite(Date.parse(value));
const kstDate = value => new Date(Date.parse(value) + 9 * 3600000).toISOString().slice(0, 10);
const keyOf = (merchantId, paymentId) => JSON.stringify(['toss-place', merchantId, paymentId]);

function payment(source, merchantId) {
  if (!source || !id(source.id) || source.merchantId !== merchantId || !id(source.orderId)
    || !Number.isSafeInteger(source.amount) || source.amount < 0 || !stamp(source.updatedAt)
    || !['APPROVED', 'CANCELLED', 'UNDEFINED'].includes(source.state)
    || typeof source.sourceType !== 'string'
    || (source.approvedAt != null && !stamp(source.approvedAt))
    || (source.cancelledAt != null && !stamp(source.cancelledAt))) {
    fail('TOSS_RECEIPT_INPUT', '결제 원문이나 연결 매장이 맞지 않습니다. 장부에 반영하지 않았습니다.');
  }
  // Explicit allowlist: card details, payer/customer data and raw response are dropped.
  return { id: source.id, merchantId, orderId: source.orderId, state: source.state,
    sourceType: source.sourceType, amount: source.amount, approvedAt: source.approvedAt ?? null,
    cancelledAt: source.cancelledAt ?? null, updatedAt: source.updatedAt };
}

function reviewReason(row) {
  if (row.reviewReason === 'CHANGED_PAYMENT') return row.reviewReason;
  const p = row.payment;
  if ([p.updatedAt, p.approvedAt, p.cancelledAt].some(value => value && !zoned(value))) return 'UNKNOWN_TIMEZONE';
  if (!METHODS[p.sourceType]) return 'UNSUPPORTED_METHOD';
  if (!p.amount) return 'ZERO_AMOUNT';
  if (!p.approvedAt || p.state === 'UNDEFINED') return 'MISSING_APPROVAL';
  if (Date.parse(p.approvedAt) > Date.parse(p.updatedAt)) return 'INVALID_TIME_ORDER';
  if (p.state === 'CANCELLED' && (!p.cancelledAt || Date.parse(p.cancelledAt) < Date.parse(p.approvedAt)
    || Date.parse(p.cancelledAt) > Date.parse(p.updatedAt))) return 'MISSING_CANCELLATION';
  if (p.state === 'APPROVED' && p.cancelledAt) return 'STATE_CONFLICT';
  return null;
}

export function reconcileTossReceipts(previous, batch, scope, newId = () => crypto.randomUUID()) {
  if (!id(scope?.storeId) || !id(scope?.merchantId) || batch?.merchantId !== scope.merchantId
    || !Array.isArray(previous) || !Array.isArray(batch.payments)) fail('TOSS_RECEIPT_SCOPE', '수납 연결 대상을 확인해주세요.');
  const rows = new Map();
  for (const row of previous) {
    if (row.storeId !== scope.storeId || row.merchantId !== scope.merchantId
      || row.key !== keyOf(scope.merchantId, row.payment?.id) || rows.has(row.key)
      || !UUID.test(row.receiptRequestId) || !UUID.test(row.refundRequestId) || row.receiptRequestId === row.refundRequestId) {
      fail('TOSS_RECEIPT_SCOPE', '보관한 수납 연결 자료를 확인해주세요.');
    }
    rows.set(row.key, { ...structuredClone(row), payment: payment(row.payment, scope.merchantId) });
  }
  for (const source of batch.payments) {
    const next = payment(source, scope.merchantId), key = keyOf(scope.merchantId, next.id), old = rows.get(key);
    if (!old) {
      const receiptRequestId = newId(), refundRequestId = newId();
      if (!UUID.test(receiptRequestId) || !UUID.test(refundRequestId) || receiptRequestId === refundRequestId) fail('TOSS_RECEIPT_ID', '수납 요청 번호를 만들지 못했습니다.');
      rows.set(key, { key, storeId: scope.storeId, merchantId: scope.merchantId, payment: next,
        receiptRequestId, refundRequestId, customerId: null, actorId: null, reviewReason: null });
      continue;
    }
    const before = old.payment;
    // Some reference examples omit the zone. Preserve these for review; never
    // compare them using whichever timezone happens to be set on the PC/server.
    if (!zoned(next.updatedAt) || !zoned(before.updatedAt)) {
      if (JSON.stringify(next) !== JSON.stringify(before)) rows.set(key, { ...old, reviewReason: 'CHANGED_PAYMENT' });
      continue;
    }
    if (Date.parse(next.updatedAt) < Date.parse(before.updatedAt)) continue;
    const changedIdentity = ['orderId', 'sourceType', 'amount', 'approvedAt'].some(field => before[field] !== next[field]);
    const sameTimeConflict = next.updatedAt === before.updatedAt && JSON.stringify(next) !== JSON.stringify(before);
    const revived = before.state === 'CANCELLED' && next.state !== 'CANCELLED';
    const changedCancellation = before.state === 'CANCELLED' && next.cancelledAt !== before.cancelledAt;
    if (changedIdentity || sameTimeConflict || revived || changedCancellation) {
      rows.set(key, { ...old, reviewReason: 'CHANGED_PAYMENT' });
    } else rows.set(key, { ...old, payment: next });
  }
  const result = [...rows.values()].map(row => ({ ...row, reviewReason: reviewReason(row) }));
  const requestIds = result.flatMap(row => [row.receiptRequestId, row.refundRequestId]);
  if (new Set(requestIds).size !== requestIds.length) fail('TOSS_RECEIPT_ID', '수납 요청 번호가 중복됩니다. 장부에 반영하지 않았습니다.');
  return result;
}

export function assignTossReceipt(row, { customerId, actorId, visitId = null, existingReceiptId = null }) {
  if (!id(customerId) || !id(actorId)) fail('TOSS_RECEIPT_CUSTOMER', '관리자와 연결할 고객을 선택해주세요.');
  if (visitId !== null && !id(visitId) || existingReceiptId !== null && !id(existingReceiptId)) fail('TOSS_RECEIPT_CUSTOMER', '고객의 방문·기존 수납을 확인해주세요.');
  if (row.customerId && (row.customerId !== customerId || (row.visitId ?? null) !== visitId || (row.existingReceiptId ?? null) !== existingReceiptId)) {
    fail('TOSS_RECEIPT_LINK_CHANGED', '이미 확인한 고객·담당자 연결은 자동으로 바꾸지 않습니다. 기존 연결을 확인해주세요.');
  }
  return { ...structuredClone(row), customerId, actorId: row.actorId ?? actorId, visitId, existingReceiptId };
}

export function tossReceiptMatchesCash(row, entry) {
  const p = row.payment;
  return !!entry && entry.storeId === row.storeId && entry.kind === 'receipt' && entry.customerId === row.customerId
    && entry.date === kstDate(p.approvedAt) && entry.amount === p.amount && entry.method === METHODS[p.sourceType]
    && (entry.visitId ?? null) === (row.visitId ?? null);
}

export function planTossCashEntries(row, { storeId, merchantId, actorId, existingEntries = [] }) {
  if (row.storeId !== storeId || row.merchantId !== merchantId || !id(storeId) || !id(merchantId)) fail('TOSS_RECEIPT_SCOPE', '다른 매장의 결제는 반영할 수 없습니다.');
  payment(row.payment, merchantId);
  if (row.key !== keyOf(merchantId, row.payment.id) || !UUID.test(row.receiptRequestId) || !UUID.test(row.refundRequestId)
    || row.receiptRequestId === row.refundRequestId) fail('TOSS_RECEIPT_ID', '보관한 수납 요청 번호를 확인해주세요.');
  if (!id(row.customerId) || !id(row.actorId) || !id(actorId)) fail('TOSS_RECEIPT_CUSTOMER', '확인한 관리자와 고객 연결이 필요합니다.');
  const reason = reviewReason(row);
  if (reason) fail('TOSS_RECEIPT_REVIEW', `결제 확인이 필요합니다 (${reason}). 자동 반영하지 않았습니다.`);
  const p = row.payment, receiptId = row.existingReceiptId ?? `cash:${storeId}:${row.receiptRequestId}`;
  const sameScope = existingEntries.filter(entry => entry.storeId === storeId);
  const active = activeCashEntries(sameScope), saved = sameScope.find(entry => entry.id === receiptId);
  if (saved && (!tossReceiptMatchesCash(row, saved) || !active.some(entry => entry.id === saved.id)))
    fail('TOSS_RECEIPT_CASH_CHANGED', '연결된 수납이 정정되었거나 내용이 다릅니다. 기존 장부를 확인해주세요.');
  if (row.existingReceiptId && !saved) fail('TOSS_RECEIPT_CASH_CHANGED', '연결할 기존 수납을 다시 확인해주세요.');
  if (row.existingReceiptId && active.some(entry => entry.kind === 'refund' && entry.referenceId === receiptId
    && entry.id !== `cash:${storeId}:${row.refundRequestId}`))
    fail('TOSS_RECEIPT_CASH_CHANGED', '기존 수납에 다른 환급 기록이 있습니다. 환급 내역을 먼저 대조해주세요.');
  if (!saved && row.actorId !== actorId) fail('TOSS_RECEIPT_CUSTOMER', '수납 반영을 시작한 관리자 계정에서 저장 결과를 먼저 확인해주세요.');
  const receipt = { requestId: row.receiptRequestId, storeId, kind: 'receipt', customerId: row.customerId,
    ...(row.visitId ? { visitId: row.visitId } : {}), date: kstDate(p.approvedAt), amount: p.amount, method: METHODS[p.sourceType], referenceId: null, memo: '토스 승인 내역 연결' };
  const possibleDuplicate = active.some(entry => entry.id !== receiptId && entry.kind === 'receipt'
    && entry.customerId === row.customerId && entry.date === receipt.date && entry.amount === p.amount && entry.method === receipt.method);
  if (!sameScope.some(entry => entry.id === receiptId) && possibleDuplicate) fail('TOSS_RECEIPT_MANUAL_MATCH', '같은 고객·날짜·금액·수단의 기존 수납이 있습니다. 수동 기록과 먼저 대조해주세요.');
  // Preserve the original author's immutable record. A different current manager
  // may record a later cancellation, but may not rewrite or revive the receipt.
  const entries = saved ? [] : [receipt];
  if (p.state === 'CANCELLED') {
    const refund = { requestId: row.refundRequestId, storeId, kind: 'refund', customerId: row.customerId,
      ...(row.visitId ? { visitId: row.visitId } : {}), date: kstDate(p.cancelledAt), amount: p.amount, method: receipt.method,
      referenceId: receiptId, memo: '토스 취소 내역 연결' };
    const previous = sameScope.find(entry => entry.id === `cash:${storeId}:${row.refundRequestId}`);
    if (previous) {
      if (!active.some(entry => entry.id === previous.id) || Object.entries(refund).some(([key, value]) => previous[key] !== value))
        fail('TOSS_RECEIPT_CASH_CHANGED', '연결된 환급이 정정되었거나 내용이 다릅니다. 기존 장부를 확인해주세요.');
    } else entries.push(refund);
  }
  return entries;
}
