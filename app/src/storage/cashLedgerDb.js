import { STORE_NAMES as S } from '../domain/clinic.js';
import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { assertAppointmentActor, dateKey } from '../domain/localAppointments.js';
import { isCustomerListArchived } from '../domain/customerListArchive.js';
import { canonicalizeJson } from '../domain/deviceSync.js';
import { CASH_METHODS, cashLedgerError, activeCashEntries, refundableCashAmount } from '../domain/cashLedger.js';
import { requestToPromise, transactionDone } from './clinicDb.js';
import { readEditReceipt, writeEditReceipt } from './storageEditReceipt.js';
import { assertCustomerDataRequestWriteAllowed } from './customerDataRequestWriteGuard.js';
import { assertBusinessVerificationWriteAllowed } from './businessVerificationWriteGuard.js';

function authority(context) {
  const { actor, deviceKind } = context;
  const identity = JSON.stringify([actor?.id, actor?.storeId, actor?.role, actor?.authGrantId]);
  return () => {
    assertAppointmentActor(actor, { deviceKind });
    if (getStaffWorkRole(actor) !== 'director' || !['desktop_client', 'windows_tablet'].includes(deviceKind)
      || typeof context.assertCurrent !== 'function' || !context.deviceId
      || identity !== JSON.stringify([actor.id, actor.storeId, actor.role, actor.authGrantId])) {
      throw cashLedgerError('CASH_AUTH', '매장 PC의 현재 관리자 로그인을 확인해주세요.');
    }
    context.assertCurrent();
  };
}
export async function loadCashLedger(db, context, selection = null) {
  const check = authority(context); check();
  if (selection !== null && (!selection || Object.keys(selection).some(key => key !== 'customerId') || typeof selection.customerId !== 'string' || !selection.customerId)) {
    throw cashLedgerError('CASH_CUSTOMER', '내역서를 확인할 고객을 선택해주세요.');
  }
  const tx = db.transaction(selection ? [S.cashLedgerEntries, S.customers] : S.cashLedgerEntries, 'readonly'), done = transactionDone(tx);
  const customerRequest = selection ? requestToPromise(tx.objectStore(S.customers).get(selection.customerId)) : null;
  const entries = await requestToPromise(tx.objectStore(S.cashLedgerEntries).index('storeId').getAll(context.actor.storeId));
  const customer = customerRequest ? await customerRequest : null;
  await done; check();
  if (selection) {
    if (!customer || customer.storeId !== context.actor.storeId || customer.deletedAt || isCustomerListArchived(customer)) {
      throw cashLedgerError('CASH_CUSTOMER', '현재 매장의 사용 가능한 고객을 선택해주세요.');
    }
    return { customer: { id: customer.id, storeId: customer.storeId, name: customer.name }, entries: entries.filter(row => row.customerId === customer.id) };
  }
  return { entries: entries.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)) };
}
// Local, append-only bookkeeping. No payment provider, sales, benefit or HQ write.
export async function saveCashLedgerEntry(db, input, context) {
  const check = authority(context); check();
  assertBusinessVerificationWriteAllowed(context, "cash-ledger");
  const fail = (code, message) => { throw Object.assign(cashLedgerError(code, message), { cashRejected: true }); };
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !['requestId', 'storeId', 'kind', 'customerId', 'visitId', 'date', 'method', 'amount', 'referenceId', 'memo'].includes(key))
    || !/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(input.requestId ?? '')
    || !['receipt', 'refund', 'void'].includes(input.kind) || input.storeId !== context.actor.storeId
    || typeof input.customerId !== 'string' || !input.customerId
    || typeof input.memo !== 'string' || input.memo.length > 500 || /[\u0000-\u001f\u007f]/.test(input.memo)) fail('CASH_INPUT', '수납 대상과 입력 내용을 확인해주세요.');
  try { dateKey(input.date); } catch { fail('CASH_INPUT', '기록 날짜를 확인해주세요.'); }
  if (input.kind === 'void' ? !input.memo.trim() || input.amount !== undefined || input.method !== undefined || input.visitId !== undefined
    : !Object.hasOwn(CASH_METHODS, input.method) || !Number.isSafeInteger(input.amount) || input.amount <= 0
      || input.visitId != null && (typeof input.visitId !== 'string' || !input.visitId)) fail('CASH_INPUT', '금액·수단·취소 사유를 확인해주세요.');
  if (input.kind === 'receipt' ? input.referenceId != null : typeof input.referenceId !== 'string' || !input.referenceId) fail('CASH_INPUT', '원수납 또는 취소할 기록을 확인해주세요.');
  input = structuredClone(input);
  const id = `cash:${context.actor.storeId}:${input.requestId}`, original = canonicalizeJson(input);
  const tx = db.transaction([S.cashLedgerEntries, S.customers, S.visits, S.syncMeta], 'readwrite');
  const done = transactionDone(tx); done.catch(() => {});
  const rejectionKey = `cash-rejection:${id}`;
  let previous, rejection;
  try {
    const store = tx.objectStore(S.cashLedgerEntries);
    previous = await requestToPromise(store.get(id));
    rejection = await requestToPromise(tx.objectStore(S.syncMeta).get(rejectionKey));
    if (rejection) {
      if (rejection.original !== original || rejection.actorId !== context.actor.id) fail('CASH_REQUEST_CHANGED', '이미 처리한 요청과 내용이 다릅니다. 새 입력으로 다시 확인해주세요.');
      fail(rejection.code, rejection.message);
    }
    const receipt = await readEditReceipt(tx, context.storageReceipt);
    if (previous && (previous.original !== original || previous.actorId !== context.actor.id)) fail('CASH_REQUEST_CHANGED', '이미 저장한 요청과 내용이 다릅니다. 기존 기록을 확인해주세요.');
    if (receipt && (!previous || receipt.result?.id !== previous.id)) fail('CASH_RECEIPT', '장부 저장 확인을 다시 확인해주세요.');
    if (previous) { check(); writeEditReceipt(tx, context.storageReceipt, previous); await done; check(); return previous; }
    const customer = await requestToPromise(tx.objectStore(S.customers).get(input.customerId));
    if (!customer || customer.storeId !== context.actor.storeId || customer.deletedAt || isCustomerListArchived(customer)) fail('CASH_CUSTOMER', '현재 매장의 사용 가능한 고객을 선택해주세요.');
    if (input.visitId) {
      const visit = await requestToPromise(tx.objectStore(S.visits).get(input.visitId));
      if (!visit || visit.deletedAt || visit.customerId !== customer.id || visit.storeId !== context.actor.storeId) fail('CASH_VISIT', '연결할 방문 기록을 다시 확인해주세요.');
      await assertCustomerDataRequestWriteAllowed(tx, { storeName: S.visits,
        recordId: visit.id, customerId: customer.id, storeId: customer.storeId });
    }
    const entries = await requestToPromise(store.index('storeId').getAll(context.actor.storeId));
    if (input.kind !== 'receipt') {
      const reference = activeCashEntries(entries).find(row => row.id === input.referenceId && row.customerId === customer.id);
      if (!reference) fail('CASH_REFERENCE', '원기록이 없거나 이미 취소되었습니다. 장부를 다시 확인해주세요.');
      if (reference.ledgerPurpose === 'prepaid-topup') fail('CASH_TOPUP_LINKED', '충전금은 잔금과 함께 반환해야 합니다. 고객 장부의 충전 내역에서 반환해 주세요.');
      if (input.date < reference.date) fail('CASH_INPUT', '원기록보다 이른 날짜로 환급·기록 취소를 남길 수 없습니다.');
      if (input.kind === 'refund' && (reference.kind !== 'receipt' || input.amount > refundableCashAmount(entries, reference.id)
        || input.date < reference.date)) fail('CASH_REFUND', '원수납의 남은 금액과 환급 날짜를 확인해주세요.');
      if (input.kind === 'void' && reference.kind === 'receipt' && activeCashEntries(entries).some(row => row.kind === 'refund' && row.referenceId === reference.id)) fail('CASH_HAS_REFUND', '연결된 환급 기록을 먼저 확인해주세요. 환급이 있는 수납 기록은 바로 취소할 수 없습니다.');
    }
    const row = { ...input, id, original, actorId: context.actor.id, deviceId: context.deviceId,
      createdAt: new Date(context.now ?? Date.now()).toISOString(), revision: 1 };
    await assertCustomerDataRequestWriteAllowed(tx, { storeName: S.cashLedgerEntries,
      recordId: id, customerId: customer.id, storeId: customer.storeId });
    check(); store.add(row); writeEditReceipt(tx, context.storageReceipt, row);
    await done; check(); return row;
  } catch (error) {
    if (error.cashRejected === true && !previous && !rejection) {
      // Commit the refusal before reporting it as definitive. A failed native
      // retention, restart or later balance correction must not revive it.
      try {
        check();
        tx.objectStore(S.syncMeta).put({ id: rejectionKey, actorId: context.actor.id, original,
          code: error.code, message: error.message });
        await done; check();
      } catch (cause) {
        try { tx.abort(); } catch { /* already settled */ }
        await done.catch(() => {});
        throw Object.assign(new Error('장부 요청의 처리 결과를 다시 확인해주세요.'), { code: 'CASH_RESULT_UNCONFIRMED', cause });
      }
    } else { try { tx.abort(); } catch { /* already settled */ } await done.catch(() => {}); }
    throw error;
  }
}
