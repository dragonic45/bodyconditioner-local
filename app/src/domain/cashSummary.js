import { businessDateValid, closeIdValid } from './dailyCloseContract.js';
import { CASH_METHODS, activeCashEntries } from './cashLedger.js';
import { canonicalizeJson } from './deviceSync.js';

export const CASH_SUMMARY_ACTIONS = Object.freeze(['cash.summary.push', 'cash.summary.list']);
const methods = Object.keys(CASH_METHODS);
const exact = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...fields].sort().join();
const integer = value => Number.isSafeInteger(value) && value >= 0 && value <= 1e12;
const uuid = value => /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value ?? '');
const hash = value => /^[a-f0-9]{64}$/.test(value ?? '');
const timestamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export const cashSummaryError = (code, message = '수납 합계와 연결 대상을 다시 확인해주세요.') => Object.assign(new Error(message), { code });
const fail = code => { throw cashSummaryError(code); };

export function cashSummaryTotals(summary) {
  const total = { receipt: 0, refund: 0, receiptCount: 0, refundCount: 0 };
  for (const method of methods) for (const field of Object.keys(total)) {
    total[field] += summary.methods[method][field];
    if (!integer(total[field])) fail('CASH_SUMMARY_TOTAL_INVALID');
  }
  return { ...total, net: total.receipt - total.refund };
}

export function validateCashSummary(summary) {
  if (!exact(summary, ['schema', 'storeId', 'businessDate', 'basis', 'scope', 'methods'])
    || summary.schema !== 'BC-CASH-SUMMARY-1' || !closeIdValid(summary.storeId)
    || !businessDateValid(summary.businessDate) || summary.basis !== 'recorded_cash_ledger'
    || summary.scope !== 'this_pc_records' || !exact(summary.methods, methods)) fail('CASH_SUMMARY_INVALID');
  for (const method of methods) {
    const row = summary.methods[method];
    if (!exact(row, ['receipt', 'refund', 'receiptCount', 'refundCount']) || !Object.values(row).every(integer)
      || (row.receipt === 0) !== (row.receiptCount === 0) || (row.refund === 0) !== (row.refundCount === 0)
      || row.receipt < row.receiptCount || row.refund < row.refundCount) fail('CASH_SUMMARY_INVALID');
  }
  cashSummaryTotals(summary);
  return summary;
}

export function cashSummaryRange(from, to) {
  if (!businessDateValid(from) || !businessDateValid(to) || from > to
    || (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 >= 31) fail('CASH_SUMMARY_RANGE_INVALID');
  return { from, to };
}

export function validateCashSummaryRequest(request) {
  if (!closeIdValid(request?.storeId)) fail('CASH_SUMMARY_REQUEST_INVALID');
  if (request.action === 'cash.summary.push') {
    if (!exact(request, ['action', 'storeId', 'operationId', 'expectedRevision', 'summary'])
      || !uuid(request.operationId) || !integer(request.expectedRevision)) fail('CASH_SUMMARY_REQUEST_INVALID');
    validateCashSummary(request.summary);
  } else if (request.action === 'cash.summary.list') {
    if (!exact(request, ['action', 'storeId', 'from', 'to'])) fail('CASH_SUMMARY_REQUEST_INVALID');
    cashSummaryRange(request.from, request.to);
  } else fail('CASH_SUMMARY_REQUEST_INVALID');
  return request;
}

export function validateCashSummaryResponse(request, response, organizationId = null) {
  validateCashSummaryRequest(request);
  const scope = response?.scope;
  if (!exact(scope, ['schema', 'organizationId', 'storeId', 'sourceStoreId']) || scope.schema !== 'BC-HQ-BUSINESS-SCOPE-1'
    || !closeIdValid(scope.organizationId) || !closeIdValid(scope.sourceStoreId) || scope.storeId !== request.storeId
    || organizationId !== null && scope.organizationId !== organizationId) fail('CASH_SUMMARY_RESPONSE_INVALID');
  if (request.action === 'cash.summary.push') {
    if (!exact(response, ['schema', 'scope', 'operationId', 'businessDate', 'revision', 'hash', 'receivedAt'])
      || response.schema !== 'BC-CASH-SUMMARY-RECEIPT-1' || response.operationId !== request.operationId
      || response.businessDate !== request.summary.businessDate || response.revision !== request.expectedRevision + 1
      || !hash(response.hash) || !timestamp(response.receivedAt) || scope.sourceStoreId !== request.summary.storeId)
      fail('CASH_SUMMARY_RESPONSE_INVALID');
  } else {
    if (!exact(response, ['schema', 'scope', 'from', 'to', 'days']) || response.schema !== 'BC-CASH-SUMMARY-LIST-1'
      || response.from !== request.from || response.to !== request.to || !Array.isArray(response.days) || response.days.length > 31)
      fail('CASH_SUMMARY_RESPONSE_INVALID');
    let previous = '';
    for (const row of response.days) {
      if (!exact(row, ['businessDate', 'revision', 'summary', 'hash', 'receivedAt']) || !integer(row.revision) || row.revision < 1
        || !hash(row.hash) || !timestamp(row.receivedAt) || row.businessDate < request.from || row.businessDate > request.to
        || row.businessDate <= previous) fail('CASH_SUMMARY_RESPONSE_INVALID');
      validateCashSummary(row.summary);
      if (row.summary.businessDate !== row.businessDate || row.summary.storeId !== scope.sourceStoreId) fail('CASH_SUMMARY_RESPONSE_INVALID');
      previous = row.businessDate;
    }
  }
  return response;
}

export function buildCashSummary(entries, storeId, businessDate) {
  if (!Array.isArray(entries) || !closeIdValid(storeId) || !businessDateValid(businessDate)) fail('CASH_SUMMARY_INVALID');
  const mine = entries.filter(row => row.storeId === storeId), ids = new Set(), byId = new Map(mine.map(row => [row.id, row]));
  for (const row of mine) {
    if (typeof row.id !== 'string' || !row.id || ids.has(row.id) || !['receipt', 'refund', 'void'].includes(row.kind)
      || !businessDateValid(row.date) || row.deletedAt) fail('CASH_SUMMARY_LEDGER_INVALID');
    ids.add(row.id);
    if (row.kind !== 'void' && (!methods.includes(row.method) || !integer(row.amount) || row.amount < 1)) fail('CASH_SUMMARY_LEDGER_INVALID');
    if (row.kind !== 'receipt') {
      const source = byId.get(row.referenceId);
      if (!source || source.kind === 'void' || source.date > row.date || row.kind === 'refund' && source.kind !== 'receipt') fail('CASH_SUMMARY_LEDGER_INVALID');
    }
  }
  const summary = { schema: 'BC-CASH-SUMMARY-1', storeId, businessDate, basis: 'recorded_cash_ledger', scope: 'this_pc_records',
    methods: Object.fromEntries(methods.map(method => [method, { receipt: 0, refund: 0, receiptCount: 0, refundCount: 0 }])) };
  // Apply all correction links first. A later void changes the original day;
  // actual refunds keep their own recorded date and may make a day's net negative.
  for (const row of activeCashEntries(mine)) if (row.date === businessDate) {
    summary.methods[row.method][row.kind] += row.amount;
    summary.methods[row.method][`${row.kind}Count`] += 1;
  }
  return validateCashSummary(summary);
}

export async function cashSummaryHash(summary) {
  validateCashSummary(summary);
  const bytes = new TextEncoder().encode(canonicalizeJson(summary));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
