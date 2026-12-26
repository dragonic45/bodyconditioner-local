import { STORE_NAMES as S } from '../domain/clinic.js';
import { assertBusinessActor } from '../domain/businessOperations.js';
import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { canonicalizeJson } from '../domain/deviceSync.js';
import { businessBinding, businessCacheId, businessOwnership, requireBusinessBinding, requireBusinessRow, validateBusinessScope } from '../domain/headquartersBusinessScope.js';
import { buildCashSummary, cashSummaryError, cashSummaryHash, cashSummaryRange, validateCashSummaryRequest, validateCashSummaryResponse } from '../domain/cashSummary.js';
import { shopDateKey } from '../shopDate.js';
import { requestToPromise as read, transactionDone } from './clinicDb.js';
import { assertStrictTransaction } from './durableTransactions.js';

const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const fail = (code, message) => { throw cashSummaryError(code, message); };
function authority(context, hq = false) {
  const identity = JSON.stringify([context.actor?.id, context.actor?.storeId, context.actor?.authGrantId, context.centralBusiness]);
  return () => {
    assertBusinessActor(context, { hq });
    if (typeof context.assertCurrent !== 'function' || !businessBinding(context)
      || context.centralBusiness.role !== (hq ? 'hq' : 'director')
      || !hq && (getStaffWorkRole(context.actor) !== 'director' || !context.deviceId)
      || identity !== JSON.stringify([context.actor?.id, context.actor?.storeId, context.actor?.authGrantId, context.centralBusiness]))
      fail('CASH_SUMMARY_AUTH', '현재 PC의 관리자와 본사 연결을 확인해주세요.');
    if (!hq && !context.centralBusiness.storeIds.includes(context.centralBusiness.storeId)) fail('CASH_SUMMARY_AUTH');
    context.assertCurrent();
  };
}
const outboxId = (context, date) => businessCacheId('cash-summary-outbox', context, context.centralBusiness.storeId, date);
function checkOutbox(row, context) {
  if (!row) return;
  requireBusinessRow(row, context); validateCashSummaryRequest(row.request);
  if (row.kind !== 'cash-summary-outbox' || !['pending', 'acknowledged', 'rejected'].includes(row.state)
    || row.request.action !== 'cash.summary.push' || row.request.storeId !== context.centralBusiness.storeId
    || row.request.summary.storeId !== context.actor.storeId || row.id !== outboxId(context, row.request.summary.businessDate)) fail('CASH_SUMMARY_OUTBOX_INVALID');
}
async function readLocal(db, date, context, check) {
  check();
  const tx = db.transaction([S.cashLedgerEntries, S.syncMeta], 'readonly'), done = transactionDone(tx);
  const entries = read(tx.objectStore(S.cashLedgerEntries).index('storeId').getAll(context.actor.storeId));
  const pending = read(tx.objectStore(S.syncMeta).get(outboxId(context, date)));
  const [rows, outbox] = await Promise.all([entries, pending]); await done; check(); checkOutbox(outbox, context);
  return { summary: buildCashSummary(rows, context.actor.storeId, date), outbox };
}
async function checkResponse(request, response, context, check) {
  check(); validateCashSummaryResponse(request, response, businessBinding(context).organizationId);
  validateBusinessScope(response.scope, context, request.storeId);
  if (request.action === 'cash.summary.push') {
    if (await cashSummaryHash(request.summary) !== response.hash) fail('CASH_SUMMARY_RESPONSE_INVALID');
  } else for (const row of response.days) if (await cashSummaryHash(row.summary) !== row.hash) fail('CASH_SUMMARY_RESPONSE_INVALID');
  check(); return response;
}

// Read the server's revision before preparing a replacement. Missing is not zero.
export async function previewCashSummary(db, businessDate, context, exchange) {
  const check = authority(context); check(); cashSummaryRange(businessDate, businessDate);
  if (businessDate > shopDateKey(new Date(context.now ?? Date.now()))) fail('CASH_SUMMARY_FUTURE', '오늘 이후 날짜의 합계는 전달할 수 없습니다.');
  let local = await readLocal(db, businessDate, context, check);
  if (local.outbox?.state === 'pending') return { schema: 'BC-CASH-SUMMARY-PREVIEW-1', businessBinding: structuredClone(businessBinding(context)),
    request: structuredClone(local.outbox.request), previous: local.outbox.previous, pending: true,
    localChanged: !same(local.summary, local.outbox.request.summary), unchanged: false };
  const request = { action: 'cash.summary.list', storeId: context.centralBusiness.storeId, from: businessDate, to: businessDate };
  const response = await checkResponse(request, await exchange(request), context, check);
  if (response.scope.sourceStoreId !== context.actor.storeId) fail('CASH_SUMMARY_SCOPE_CHANGED');
  local = await readLocal(db, businessDate, context, check);
  // A parallel window may have sent while the head was being read. Do not replace its pending request.
  if (local.outbox?.state === 'pending') return previewCashSummary(db, businessDate, context, exchange);
  const previous = response.days[0] ?? null;
  return { schema: 'BC-CASH-SUMMARY-PREVIEW-1', businessBinding: structuredClone(businessBinding(context)),
    request: { action: 'cash.summary.push', storeId: request.storeId, operationId: crypto.randomUUID(), expectedRevision: previous?.revision ?? 0, summary: local.summary },
    previous, pending: false, localChanged: false, unchanged: previous ? same(local.summary, previous.summary) : false };
}

export async function sendCashSummary(db, prepared, context, exchange) {
  const check = authority(context); check();
  if (prepared?.schema !== 'BC-CASH-SUMMARY-PREVIEW-1') fail('CASH_SUMMARY_PREVIEW_REQUIRED', '전달할 합계를 먼저 확인해주세요.');
  requireBusinessBinding(prepared.businessBinding, context);
  const request = structuredClone(prepared.request); validateCashSummaryRequest(request);
  if (request.action !== 'cash.summary.push' || request.storeId !== context.centralBusiness.storeId || request.summary.storeId !== context.actor.storeId)
    fail('CASH_SUMMARY_SCOPE_CHANGED');
  const id = outboxId(context, request.summary.businessDate);
  const tx = db.transaction([S.cashLedgerEntries, S.syncMeta], 'readwrite'), done = transactionDone(tx); done.catch(() => {});
  let outbox;
  try {
    assertStrictTransaction(tx);
    const store = tx.objectStore(S.syncMeta); outbox = await read(store.get(id)); checkOutbox(outbox, context);
    if (outbox?.request.operationId === request.operationId) {
      if (!same(outbox.request, request)) fail('CASH_SUMMARY_OPERATION_REUSED');
      if (outbox.state === 'rejected') fail('CASH_SUMMARY_STALE', '본사의 최신 합계를 다시 조회하고 전달 내용을 확인해주세요.');
    } else {
      if (outbox?.state === 'pending' || prepared.pending) fail('CASH_SUMMARY_PENDING', '먼저 이전 전송 결과를 확인해주세요.');
      const rows = await read(tx.objectStore(S.cashLedgerEntries).index('storeId').getAll(context.actor.storeId));
      if (!same(buildCashSummary(rows, context.actor.storeId, request.summary.businessDate), request.summary))
        fail('CASH_SUMMARY_LOCAL_CHANGED', '미리보기 이후 장부가 바뀌었습니다. 합계를 다시 확인해주세요.');
      outbox = { id, kind: 'cash-summary-outbox', state: 'pending', request, previous: structuredClone(prepared.previous ?? null),
        targetStoreId: request.storeId, ...businessOwnership(context) };
      check(); store.put(outbox);
    }
    check(); await done; check();
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
  if (outbox.state === 'acknowledged') return checkResponse(request, outbox.receipt, context, check);
  let receipt;
  try { receipt = await checkResponse(request, await exchange(request), context, check); }
  catch (error) {
    // Only a verified compare-and-swap refusal proves that this operation did not commit.
    if (error.code === 'CASH_SUMMARY_STALE') await settle('rejected', null);
    throw error;
  }
  await settle('acknowledged', receipt); return receipt;
  async function settle(state, response) {
    check();
    const write = db.transaction(S.syncMeta, 'readwrite'), complete = transactionDone(write); complete.catch(() => {});
    try {
      assertStrictTransaction(write);
      const store = write.objectStore(S.syncMeta), current = await read(store.get(id)); checkOutbox(current, context);
      if (!current || !same(current.request, request)) fail('CASH_SUMMARY_OUTBOX_CHANGED');
      check(); store.put({ ...current, state, ...(response ? { receipt: structuredClone(response) } : {}) });
      await complete; check();
    } catch (error) { try { write.abort(); } catch {} await complete.catch(() => {}); throw error; }
  }
}

// HQ reads only its currently authorized stores. Partial failures stay explicit.
export async function readHeadquartersCashSummaries({ from, to }, context, exchange) {
  const check = authority(context, true); check(); cashSummaryRange(from, to);
  const stores = context.centralBusiness.stores.filter(store => context.centralBusiness.storeIds.includes(store.id));
  const results = new Array(stores.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(3, stores.length) }, async () => {
    while (next < stores.length) {
      const index = next++, store = stores[index]; check();
      try {
        const request = { action: 'cash.summary.list', storeId: store.id, from, to };
        const response = await checkResponse(request, await exchange(request), context, check);
        results[index] = { id: store.id, name: store.name, state: 'received', days: response.days };
      } catch (error) {
        check();
        if (/AUTH|FORBIDDEN|SCOPE|LOGIN|SESSION|PERMISSION/.test(error.code ?? '')) throw error;
        results[index] = { id: store.id, name: store.name, state: 'unavailable', message: '이 매장의 수납 합계를 확인하지 못했습니다. 다시 조회해주세요.' };
      }
    }
  }));
  check(); return { from, to, businessBinding: structuredClone(businessBinding(context)), stores: results, checkedAt: new Date().toISOString() };
}
