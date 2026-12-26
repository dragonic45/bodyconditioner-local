import { validateTossLivePayments } from './tossLiveComparison.js';

const fail = () => { throw Object.assign(new Error('누적 조회의 범위와 보관 상태를 확인하지 못했습니다. 기존 자료는 유지합니다.'), { code: 'TOSS_HISTORY_DATA' }); };
const ref = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
const stamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value) && Number.isFinite(Date.parse(value));
const fields = ['schema', 'organizationId', 'storeId', 'merchantId', 'configured', 'version', 'lastSyncedAt',
  'coverageFrom', 'coveredThrough', 'syncPending', 'totalCount', 'offset', 'limit', 'nextOffset', 'payments', 'cancellationAmount', 'providerNet'];

// A page describes collected payment states, never historical daily sales or a refund amount.
export function validateTossLiveHistory(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || fields.some(key => !Object.hasOwn(value, key))
    || Object.keys(value).some(key => ![...fields, 'scope'].includes(key)) || value.schema !== 'BC-TOSS-HISTORY-1'
    || !ref(value.organizationId) || !ref(value.storeId) || typeof value.configured !== 'boolean'
    || typeof value.syncPending !== 'boolean' || !Number.isSafeInteger(value.version) || value.version < 0
    || !Number.isSafeInteger(value.totalCount) || value.totalCount < 0
    || !Number.isSafeInteger(value.offset) || value.offset < 0 || !Number.isSafeInteger(value.limit) || value.limit < 1 || value.limit > 100
    || !Array.isArray(value.payments) || value.payments.length > value.limit
    || value.payments.length !== Math.min(value.limit, Math.max(0, value.totalCount - value.offset))
    || value.nextOffset !== (value.offset + value.payments.length < value.totalCount ? value.offset + value.payments.length : null)
    || value.cancellationAmount !== null || value.providerNet !== null
    || value.lastSyncedAt !== null && !stamp(value.lastSyncedAt)
    || (value.coverageFrom === null) !== (value.coveredThrough === null)
    || value.coverageFrom !== null && (!stamp(value.coverageFrom) || !stamp(value.coveredThrough)
      || Date.parse(value.coverageFrom) >= Date.parse(value.coveredThrough))
    || value.syncPending && value.coveredThrough === null
    || value.configured && (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value.merchantId ?? '') || value.merchantId === '723968')
    || !value.configured && (value.merchantId !== null || value.version !== 0 || value.totalCount !== 0 || value.lastSyncedAt !== null
      || value.coverageFrom !== null || value.syncPending)
    || value.version === 0 && (value.totalCount || value.lastSyncedAt !== null || value.coverageFrom !== null || value.syncPending)
    || value.version > 0 && !value.lastSyncedAt) fail();
  const payments = validateTossLivePayments(value.payments, value.merchantId);
  return { ...Object.fromEntries(fields.map(key => [key, value[key]])), payments };
}
