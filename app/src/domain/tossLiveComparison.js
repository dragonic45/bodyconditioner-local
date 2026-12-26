const fail = () => { throw Object.assign(new Error('실제 토스 조회 자료를 확인하지 못했습니다. 이전 조회와 장부는 유지합니다.'), { code: 'TOSS_LIVE_DATA' }); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const keys = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key));
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);
const ref = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
const time = value => typeof value === 'string' && value.length <= 40
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})?$/.test(value) && Number.isFinite(Date.parse(value));
const zoned = value => time(value) && /(?:Z|[+-]\d{2}:\d{2})$/.test(value);
const methods = ['CASH', 'CARD', 'PREPAID_VALUE', 'ACCOUNT_TRANSFER', 'BARCODE', 'EXTERNAL', 'UNDEFINED'];
const paymentId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(value);
const paymentKeys = ['id', 'merchantId', 'orderId', 'state', 'sourceType', 'amount', 'approvedAt', 'cancelledAt', 'updatedAt'];

export function tossLiveComparisonRange(day, start = '00:00', end = '24:00') {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(day ?? '') ? Date.parse(`${day}T00:00:00+09:00`) : NaN;
  if (!Number.isFinite(base) || new Date(base + 9 * 3600000).toISOString().slice(0, 10) !== day) throw new Error('조회 날짜를 확인해주세요.');
  const minute = value => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value ?? '') ? Number(value.slice(0, 2)) * 60 + Number(value.slice(3)) : null;
  const fromMinute = minute(start), toMinute = end === '24:00' ? 1440 : minute(end);
  if (fromMinute === null || toMinute === null || toMinute <= fromMinute) throw new Error('시각은 09:00처럼 입력하고, 종료를 시작보다 늦게 정해주세요. 하루 끝은 24:00입니다.');
  return { from: new Date(base + fromMinute * 60000).toISOString(), to: new Date(base + toMinute * 60000).toISOString() };
}

// This contract has no receipt/refund commands, customer links or card details.
// A CANCELLED state never proves a cancellation amount or remaining balance.
export function validateTossLiveComparison(value) {
  if (!keys(value, ['schema', 'organizationId', 'storeId', 'merchantId', 'configured', 'version', 'lastSyncedAt', 'from', 'to',
    'payments', 'cancellationAmount', 'providerNet', 'scope']) || value.schema !== 'BC-TOSS-COMPARISON-1'
    || !ref(value.organizationId) || !ref(value.storeId) || typeof value.configured !== 'boolean'
    || !Number.isSafeInteger(value.version) || value.version < 0 || !Array.isArray(value.payments) || value.payments.length > 100
    || value.cancellationAmount !== null || value.providerNet !== null
    || value.lastSyncedAt !== null && (!zoned(value.lastSyncedAt) || !/Z$/.test(value.lastSyncedAt))
    || value.from !== null && !zoned(value.from) || value.to !== null && !zoned(value.to)
    || (value.from === null) !== (value.to === null)
    || value.from !== null && (Date.parse(value.from) >= Date.parse(value.to) || Date.parse(value.to) - Date.parse(value.from) > 86400000)
    || value.configured && (!id(value.merchantId) || value.merchantId === '723968')
    || !value.configured && (value.merchantId !== null || value.payments.length || value.version !== 0 || value.lastSyncedAt !== null || value.from !== null)
    || value.version === 0 && (value.payments.length || value.lastSyncedAt !== null || value.from !== null)
    || value.version > 0 && (!value.lastSyncedAt || !value.from)) fail();
  const payments = validateTossLivePayments(value.payments, value.merchantId);
  return { schema: value.schema, organizationId: value.organizationId, storeId: value.storeId, merchantId: value.merchantId,
    configured: value.configured, version: value.version, lastSyncedAt: value.lastSyncedAt, from: value.from, to: value.to,
    payments, cancellationAmount: null, providerNet: null };
}

export function validateTossLivePayments(payments, merchantId) {
  if (!Array.isArray(payments) || payments.length > 100) fail();
  const seen = new Set();
  return payments.map(payment => {
    if (!keys(payment, paymentKeys) || paymentKeys.some(key => !Object.hasOwn(payment, key))
      || !paymentId(payment.id) || seen.has(payment.id) || payment.merchantId !== merchantId || !paymentId(payment.orderId)
      || !['APPROVED', 'CANCELLED'].includes(payment.state) || !methods.includes(payment.sourceType)
      || !Number.isSafeInteger(payment.amount) || payment.amount < 0
      || payment.approvedAt !== null && !time(payment.approvedAt)
      || payment.cancelledAt !== null && !time(payment.cancelledAt)
      || !time(payment.updatedAt) || payment.state === 'APPROVED' && !payment.approvedAt
      || payment.state === 'CANCELLED' && !payment.cancelledAt) fail();
    seen.add(payment.id);
    return Object.fromEntries(paymentKeys.map(key => [key, payment[key]]));
  });
}

export function buildTossLiveComparison({ comparison, storeId }) {
  if (!comparison || comparison.storeId !== storeId || comparison.kind !== 'toss-live-comparison'
    || typeof comparison.configured !== 'boolean' || !Number.isSafeInteger(comparison.version) || comparison.version < 0
    || !Array.isArray(comparison.payments) || comparison.cancellationAmount !== null || comparison.providerNet !== null) fail();
  if (!comparison.organizationId && !comparison.centralStoreId && comparison.merchantId === null && !comparison.payments.length) {
    if (comparison.configured || comparison.version !== 0 || comparison.lastSyncedAt !== null || comparison.from !== null || comparison.to !== null) fail();
    return { ...comparison, totals: { count: 0, approved: 0, cancelled: 0, cancellationAmount: null, providerNet: null } };
  }
  const normalized = validateTossLiveComparison({ schema: 'BC-TOSS-COMPARISON-1', organizationId: comparison.organizationId,
    storeId: comparison.centralStoreId, merchantId: comparison.merchantId, configured: comparison.merchantId !== null,
    version: comparison.version, lastSyncedAt: comparison.lastSyncedAt, from: comparison.from, to: comparison.to,
    payments: comparison.payments, cancellationAmount: null, providerNet: null });
  return { ...normalized, storeId, configured: comparison.configured,
    totals: { count: normalized.payments.length, approved: normalized.payments.filter(payment => payment.state === 'APPROVED').length,
      cancelled: normalized.payments.filter(payment => payment.state === 'CANCELLED').length, cancellationAmount: null, providerNet: null } };
}
