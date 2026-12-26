import { STORE_NAMES as S } from '../domain/clinic.js';
import { requireCustomerDataRequestDirector } from '../domain/customerDataRequestLedger.js';
import { applyLocalCustomerDeletion, makeLocalCleanupMetaId } from './customerDataRequestLocalCleanupDb.js';
import { prepareLocalCustomerDeletionSource } from './customerDataRequestDb.js';
import { requestToPromise, transactionDone } from './clinicDb.js';

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
/** Canonical PC-only erasure. No remote lookup, customer enrolment, synthetic
 * conversion or provider receipt is needed for originals owned by this PC. */
export async function deleteCustomerLocally(db, input, context) {
  const identity = requireCustomerDataRequestDirector(context.actor);
  if (!['desktop_client', 'windows_tablet'].includes(context.deviceKind) || !context.deviceId || typeof context.assertCurrent !== 'function')
    fail('CUSTOMER_DELETE_PC_REQUIRED', '매장 PC의 관리자로 고객 삭제를 확인해주세요.');
  if (!input || Object.keys(input).sort().join() !== 'confirmedTargetHash,customerId,requestId' || !input.requestId || !input.customerId)
    fail('CUSTOMER_DELETE_INPUT', '삭제할 고객과 확인한 요청을 선택해주세요.');
  context.assertCurrent();
  const tx = db.transaction([S.customerDataRequests, S.syncMeta], 'readonly'), done = transactionDone(tx);
  const [request, applied] = await Promise.all([
    requestToPromise(tx.objectStore(S.customerDataRequests).get(input.requestId)),
    requestToPromise(tx.objectStore(S.syncMeta).get(makeLocalCleanupMetaId(input.requestId))),
  ]); await done; context.assertCurrent();
  if (!request || request.deletedAt || request.scope?.kind !== 'all_customer' || request.storeId !== identity.storeId
    || request.customerId !== input.customerId || request.targetHash !== input.confirmedTargetHash)
    fail('CUSTOMER_DELETE_REQUEST_MISMATCH', '현재 고객의 삭제 확인 내용과 요청이 다릅니다.');
  const signature = applied?.state === 'applied' && applied.requestHash === request.requestHash && applied.targetHash === request.targetHash
    ? 'already-applied' : await prepareLocalCustomerDeletionSource(db, request, context);
  context.assertCurrent();
  return applyLocalCustomerDeletion(db, request, { ...context, localDeletionSourceSignature: signature });
}
