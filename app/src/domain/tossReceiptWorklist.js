export const TOSS_WORK_FILTERS = Object.freeze({ all: '전체', attention: '처리할 내역', unlinked: '고객 미연결', pending: '저장 확인 대기', review: '변경·취소 확인', posted: '기록됨' });
export function tossReceiptWorkState(payment, link) {
  if (payment.state === 'CANCELLED' || payment.cancelledAt) return { state: 'review', reason: '취소 금액을 POS에서 확인한 뒤 환급 장부와 대조하세요.' };
  if (link?.state === 'changed') return { state: 'review', reason: '기존 수납이 정정·정리되었습니다. 원기록을 확인하세요.' };
  if (link?.reviewRequired) return { state: 'review', reason: '승인 금액 또는 원내역이 바뀌었는지 다시 대조하세요.' };
  if (link?.state === 'posted') return { state: 'posted', reason: '고객 수납 장부에 연결된 내역입니다.' };
  if (link) return { state: 'pending', reason: '새 수납을 만들지 말고 같은 기록의 저장 결과를 확인하세요.' };
  if (payment.state !== 'APPROVED' || !Number.isSafeInteger(payment.amount) || payment.amount <= 0
    || !['CARD', 'CASH', 'ACCOUNT_TRANSFER'].includes(payment.sourceType) || !/(?:Z|[+-]\d\d:\d\d)$/.test(payment.approvedAt ?? ''))
    return { state: 'review', reason: '수단·금액·승인 시각을 직접 확인해야 합니다.' };
  return { state: 'unlinked', reason: '고객·방문과 이미 적은 수납을 확인한 뒤 연결하세요.' };
}
// The provider paginates first. These counts always describe this loaded page only.
export function buildTossReceiptWorklist(payments, links, { filter = 'all', query = '' } = {}) {
  const rows = payments.map(payment => {
    const link = links.find(row => row.paymentId === payment.id && row.merchantId === payment.merchantId);
    return { payment, link, ...tossReceiptWorkState(payment, link) };
  });
  const counts = { all: rows.length, attention: 0, unlinked: 0, pending: 0, review: 0, posted: 0 };
  for (const row of rows) { counts[row.state]++; if (row.state !== 'posted') counts.attention++; }
  const needle = query.trim().toLocaleLowerCase('ko-KR');
  return { counts, rows: rows.filter(row => (filter === 'all' || filter === 'attention' && row.state !== 'posted' || row.state === filter)
    && (!needle || [row.payment.id, row.payment.orderId, row.link?.customerId, row.link?.visitId].some(value => String(value ?? '').toLocaleLowerCase('ko-KR').includes(needle)))) };
}
