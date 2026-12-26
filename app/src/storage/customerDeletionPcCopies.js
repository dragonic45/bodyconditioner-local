import { STORE_NAMES } from '../domain/clinic.js';
import { requireCustomerDataRequestDirector, summarizeCustomerDataRequestRow } from '../domain/customerDataRequestLedger.js';
import { requestToPromise, transactionDone } from './clinicDb.js';
import { reviewCustomerDataRequestExecution, exchangeCustomerDataRequestExecution } from './customerDataRequestExecutionDb.js';

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };

async function recordPcCopyState(db, input, context, state) {
  const actor = requireCustomerDataRequestDirector(context.actor);
  context.assertCurrent();
  const tx = db.transaction(STORE_NAMES.customerDataRequests, 'readwrite'), done = transactionDone(tx);
  try {
    const store = tx.objectStore(STORE_NAMES.customerDataRequests);
    const row = await requestToPromise(store.get(input.requestId));
    if (!row || row.deletedAt || row.storeId !== actor.storeId || row.customerId !== input.customerId
      || row.scope?.kind !== 'all_customer' || row.targetHash !== input.confirmedTargetHash) {
      fail('CUSTOMER_DELETE_REQUEST_MISMATCH', '현재 고객의 삭제 요청을 다시 확인해주세요.');
    }
    context.assertCurrent();
    const updated = { ...row, result: { ...row.result, pcSyncCopyCleanup: {
      state, realmId: context.realmId, targetHash: row.targetHash, checkedAt: new Date().toISOString(),
    } } };
    store.put(updated); await done;
    return summarizeCustomerDataRequestRow(updated);
  } catch (error) {
    try { tx.abort(); } catch { /* A failed transaction may already be closed. */ }
    await done.catch(() => {}); throw error;
  }
}

/** Keep the durable app deletion, then finish the same confirmed request in
 * this PC's authenticated sync service. A retry also repairs older app-only
 * deletions without recreating the customer or changing financial records. */
export async function deleteCustomerWithPcCopies(db, input, context, { deleteLocal, exchange, cleanNativeCopies, cleanCustomerIntakes } = {}) {
  const command = structuredClone(input);
  context.assertCurrent();
  await deleteLocal(command);
  context.assertCurrent();
  // Browser/local-only storage still works without inventing a hub receipt.
  if (!exchange) return null;
  const reviewed = await reviewCustomerDataRequestExecution(db, command, context);
  if (reviewed.scope?.kind !== 'all_customer' || reviewed.targetHash !== command.confirmedTargetHash) {
    fail('CUSTOMER_DELETE_REQUEST_MISMATCH', '확인한 고객 전체 삭제 요청으로 사본을 정리해주세요.');
  }
  try {
    // New customer-authored originals belong to this same deletion workflow.
    // A failed/lost local receipt must keep the existing request retryable,
    // including imported customers with no ordinary hub workspace copy.
    await cleanCustomerIntakes?.(command);
    context.assertCurrent();
    const status = await exchange({ action: 'status', requestId: command.requestId,
      customerId: command.customerId, storeId: reviewed.storeId });
    context.assertCurrent();
    if (status?.realmId !== context.realmId || status.storeId !== reviewed.storeId
      || status.requestId !== command.requestId || status.customerId !== command.customerId) {
      fail('CUSTOMER_DATA_REQUEST_RECEIPT_INVALID', '현재 PC의 동기화 사본 확인 결과가 일치하지 않습니다.');
    }
    if (status.status === 'pending' && status.head === null && status.receipt === null) {
      // Absence comes from the authenticated, store-scoped PC service, never
      // from a timeout or an empty/unsupported response.
      return recordPcCopyState(db, command, context, 'no_copy');
    }
    const result = await exchangeCustomerDataRequestExecution(db,
      { ...command, action: status.receipt ? 'status' : 'process' }, { ...context, cleanNativeCopies }, exchange);
    context.assertCurrent();
    return recordPcCopyState(db, command, context,
      result.result?.pcHubReceipt?.status === 'processed' ? 'complete' : 'pending');
  } catch (error) {
    context.assertCurrent();
    await recordPcCopyState(db, command, context, 'pending');
    throw error;
  }
}
