import { STORE_NAMES as S } from '../domain/clinic.js';
import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { assertAppointmentActor } from '../domain/localAppointments.js';
import { isCustomerListArchived } from '../domain/customerListArchive.js';
import { canonicalizeJson } from '../domain/deviceSync.js';
import { getActiveSaleRecords } from '../domain/salesAnalytics.js';
import { CUSTOMER_SETTLEMENT_SCHEMA, settlementEntryId, settlementError, validateSettlementInput, buildCustomerSettlement,
  settlementCashBasis, settlementBenefitBasis, settlementSaleBasis, settlementSaleRootId } from '../domain/customerSettlement.js';
import { requestToPromise as request, transactionDone } from './clinicDb.js';
import { assertStrictTransaction } from './durableTransactions.js';
import { readEditReceipt, writeEditReceipt } from './storageEditReceipt.js';
import { assertCustomerDataRequestWriteAllowed } from './customerDataRequestWriteGuard.js';
import { assertBusinessVerificationWriteAllowed } from './businessVerificationWriteGuard.js';

const STORES = [S.customers, S.visits, S.salesLedgerEntries, S.cashLedgerEntries, S.benefitLedgerEntries, S.customerSettlementEntries, S.benefitAccounts, S.syncMeta];
const fail = (suffix, message) => { throw settlementError(suffix, message); };
export { authority as customerSettlementAuthority, readData as readCustomerSettlementData };
function authority(context) {
  const identity = JSON.stringify([context.actor?.id, context.actor?.storeId, context.actor?.role, context.actor?.authGrantId]);
  return () => {
    assertAppointmentActor(context.actor, { deviceKind: context.deviceKind });
    if (getStaffWorkRole(context.actor) !== 'director' || !['desktop_client', 'windows_tablet'].includes(context.deviceKind)
      || !context.deviceId || typeof context.assertCurrent !== 'function'
      || identity !== JSON.stringify([context.actor.id, context.actor.storeId, context.actor.role, context.actor.authGrantId])) fail('AUTH', '현재 매장 PC의 관리자 로그인을 확인해주세요.');
    context.assertCurrent();
  };
}
async function readData(tx, storeId, customerId) {
  const [customer, visits, sales, cashEntries, benefitEntries, entries, benefitAccounts] = await Promise.all([
    request(tx.objectStore(S.customers).get(customerId)),
    ...[S.visits, S.salesLedgerEntries, S.cashLedgerEntries, S.benefitLedgerEntries, S.customerSettlementEntries, S.benefitAccounts]
      .map(name => request(tx.objectStore(name).index('customerId').getAll(customerId))),
  ]);
  if (!customer || customer.storeId !== storeId || customer.deletedAt || isCustomerListArchived(customer)) fail('CUSTOMER', '현재 매장의 사용 중인 고객을 선택해주세요.');
  return { storeId, customer, visits, sales, cashEntries, benefitEntries, entries, benefitAccounts };
}
export async function loadCustomerSettlement(db, input, context) {
  const check = authority(context); check();
  if (!input || Object.keys(input).join() !== 'customerId' || typeof input.customerId !== 'string' || !input.customerId) fail('INPUT', '정산을 확인할 고객 한 명을 선택해주세요.');
  const tx = db.transaction(STORES, 'readonly'), done = transactionDone(tx); done.catch(() => {});
  try { const data = await readData(tx, context.actor.storeId, input.customerId); const workspace = buildCustomerSettlement(data); await done; check(); return workspace; }
  catch (error) { await done.catch(() => {}); throw error; }
}

export async function loadCustomerSettlementCharges(db, context) {
  const check = authority(context); check();
  const tx = db.transaction(STORES, 'readonly'), done = transactionDone(tx); done.catch(() => {});
  const storeId = context.actor.storeId;
  try {
    const [customers, visits, sales, cashEntries, benefitEntries, entries] = await Promise.all(
      [S.customers, S.visits, S.salesLedgerEntries, S.cashLedgerEntries, S.benefitLedgerEntries, S.customerSettlementEntries]
        .map(name => request(tx.objectStore(name).index('storeId').getAll(storeId))));
    const ids = new Set(entries.map(row => row.customerId));
    const charges = customers.filter(customer => ids.has(customer.id) && (customer.deletedAt || !isCustomerListArchived(customer)))
      .flatMap(customer => buildCustomerSettlement({ storeId, customer, visits, sales, cashEntries, benefitEntries, entries }, { includeDeletedCustomer: true }).charges
        .map(charge => ({ ...charge, customerId: customer.id })));
    await done; check(); return { charges };
  } catch (error) { await done.catch(() => {}); throw error; }
}

/** Append references only. Actual cash/benefit originals are never mutated. */
export async function saveCustomerSettlementEntry(db, untrusted, context) {
  const check = authority(context); check(); validateSettlementInput(untrusted);
  assertBusinessVerificationWriteAllowed(context, "customer-settlement");
  const input = structuredClone(untrusted), storeId = context.actor.storeId, id = settlementEntryId(storeId, input.requestId), original = canonicalizeJson(input);
  if (input.storeId !== storeId) fail('AUTH', '현재 매장의 정산만 저장할 수 있습니다.');
  const tx = db.transaction(STORES, 'readwrite', { durability: 'strict' }), done = transactionDone(tx); done.catch(() => {});
  const rejectionId = `settlement-rejection:${id}`; let admitted = false, previous;
  try {
    assertStrictTransaction(tx);
    const data = await readData(tx, storeId, input.customerId), workspace = buildCustomerSettlement(data), store = tx.objectStore(S.customerSettlementEntries);
    if (workspace.customer.revision !== input.customerRevision) fail('STALE', '고객 정보가 변경되거나 복구되었습니다. 현재 고객에서 정산을 다시 확인해주세요.');
    await assertCustomerDataRequestWriteAllowed(tx, { storeName: S.customers, recordId: input.customerId, customerId: input.customerId, storeId, baseRevision: input.customerRevision });
    await assertCustomerDataRequestWriteAllowed(tx, { storeName: S.customerSettlementEntries, recordId: id, customerId: input.customerId, storeId });
    previous = await request(store.get(id));
    const rejected = await request(tx.objectStore(S.syncMeta).get(rejectionId)), acknowledged = await readEditReceipt(tx, context.storageReceipt);
    if (rejected) {
      if (rejected.actorId !== context.actor.id || rejected.original !== original) fail('DUPLICATE', '이전에 처리한 정산 요청과 내용이 다릅니다.');
      throw Object.assign(new Error(rejected.message), { code: rejected.code, settlementRejected: true });
    }
    if (previous && (previous.original !== original || previous.actorId !== context.actor.id) || acknowledged && (!previous || acknowledged.result?.id !== previous.id))
      fail('DUPLICATE', '이미 처리한 요청은 고객·금액·원문을 바꿀 수 없습니다.');
    if (previous) { check(); writeEditReceipt(tx, context.storageReceipt, previous); await done; check(); return { ...workspace, entry: previous, idempotent: true }; }
    admitted = true;
    if (workspace.revision !== input.expectedRevision) fail('STALE', '다른 창에서 정산이 바뀌었습니다. 현재 내역을 확인한 뒤 다시 저장해주세요.');
    let basis = {};
    if (input.kind === 'charge') {
      const manual = input.visitId === null && input.saleEntryId === null;
      const sale = input.saleEntryId ? getActiveSaleRecords(data.sales.filter(row => row.storeId === storeId && row.customerId === input.customerId)).find(row => row.id === input.saleEntryId) : null;
      if (input.saleEntryId && (!sale || sale.deletedAt)) fail('BASIS', '현재 유효한 판매 원기록을 선택해주세요.');
      const visitId = input.visitId ?? sale?.visitId ?? null;
      const visit = visitId ? data.visits.find(row => row.id === visitId && row.storeId === storeId && row.customerId === input.customerId && !row.deletedAt) : null;
      if (visitId && !visit || sale?.visitId && visitId !== sale.visitId || !visit && !sale && !manual) fail('BASIS', '연결한 방문·판매가 현재 고객의 유효한 기록인지 확인해주세요.');
      const saleRootId = sale ? settlementSaleRootId(sale, data.sales.filter(row => row.storeId === storeId && row.customerId === input.customerId)) : null;
      if (!manual && workspace.charges.some(row => row.status !== 'void' && (visitId ? row.visitId === visitId
        : data.entries.find(entry => entry.id === row.id)?.basis.saleRootId === saleRootId)))
        fail('DUPLICATE', '이 방문·판매의 확정 청구가 이미 있습니다. 원기록을 정정한 뒤 다시 확인해주세요.');
      basis = { visitId, sale: sale ? settlementSaleBasis(sale) : null, saleRootId, ...(manual ? { manual: true } : {}) };
      for (const [name, source] of [[S.visits, visit], [S.salesLedgerEntries, sale]]) if (source)
        await assertCustomerDataRequestWriteAllowed(tx, { storeName: name, recordId: source.id, customerId: input.customerId, storeId });
    } else if (['cash', 'benefit'].includes(input.kind)) {
      const charge = workspace.charges.find(row => row.id === input.chargeId && row.status !== 'void');
      if (!charge || charge.outstanding === null) fail('SOURCE', '현재 유효한 확정 청구와 원기록을 먼저 확인해주세요.');
      if (input.amount > charge.outstanding) fail('EXCESS', '남은 청구액보다 많이 충당할 수 없습니다.');
      let source, name;
      if (input.kind === 'cash') {
        const available = workspace.availableCash.find(row => row.id === input.cashEntryId);
        if (!available || available.reviewRequired || available.available <= 0) fail('SOURCE', '취소·환급·배분을 확인한 실제 수납을 선택해주세요.');
        if (input.amount > available.available) fail('EXCESS', '수납에서 아직 배분하지 않은 금액보다 많이 충당할 수 없습니다.');
        source = data.cashEntries.find(row => row.id === input.cashEntryId); name = S.cashLedgerEntries; basis = { source: settlementCashBasis(source) };
      } else {
        const available = workspace.availableBenefits.find(row => row.id === input.benefitEntryId);
        const usage = data.benefitEntries.find(row => row.id === input.benefitEntryId);
        const sameCharge = usage?.ledgerChargeId === charge.id;
        if (!available?.available || (usage?.ledgerChargeId !== undefined ? !sameCharge : !charge.visitId || available.visitId !== charge.visitId)) fail('SOURCE', '이 관리에 실제로 사용한 충전금·횟수권 내역을 선택해 주세요.');
        if (available.availableAmount !== null && input.amount > available.availableAmount) fail('EXCESS', '충전금에서 실제 사용한 금액보다 많이 충당할 수 없습니다.');
        source = data.benefitEntries.find(row => row.id === input.benefitEntryId); name = S.benefitLedgerEntries; basis = { source: settlementBenefitBasis(source) };
      }
      await assertCustomerDataRequestWriteAllowed(tx, { storeName: name, recordId: source.id, customerId: input.customerId, storeId });
    } else {
      const source = data.entries.find(row => row.id === input.originalEntryId && row.storeId === storeId && row.customerId === input.customerId);
      if (!source || source.kind === 'reverse' || data.entries.some(row => row.kind === 'reverse' && row.command.originalEntryId === source.id)) fail('REVERSED', '이미 취소됐거나 확인되지 않는 정산 원기록입니다.');
      if (source.kind === 'charge' && data.entries.some(row => ['cash', 'benefit'].includes(row.kind) && row.command.chargeId === source.id
        && !data.entries.some(reverse => reverse.kind === 'reverse' && reverse.command.originalEntryId === row.id))) fail('SOURCE', '청구를 취소하기 전에 연결한 충당 기록을 먼저 취소해주세요. 수납·이용권 원문은 유지됩니다.');
      basis = { originalEntryId: source.id };
    }
    const row = { schema: CUSTOMER_SETTLEMENT_SCHEMA, id, requestId: input.requestId, storeId, customerId: input.customerId, kind: input.kind,
      command: input, original, basis, immutable: true, revision: 1, actorId: context.actor.id, deviceId: context.deviceId,
      createdAt: new Date(context.now ?? Date.now()).toISOString() };
    row.fingerprint = canonicalizeJson(row);
    const result = buildCustomerSettlement({ ...data, entries: [...data.entries, row] });
    check(); store.add(row); writeEditReceipt(tx, context.storageReceipt, row); await done; check();
    return { ...result, entry: row, idempotent: false };
  } catch (error) {
    if (admitted && !previous && /^CUSTOMER_SETTLEMENT_(STALE|BASIS|SOURCE|EXCESS|DUPLICATE|REVERSED)$/.test(error?.code ?? '')) {
      try { check(); tx.objectStore(S.syncMeta).put({ id: rejectionId, actorId: context.actor.id, original, code: error.code, message: error.message }); await done; error.settlementRejected = true; }
      catch { try { tx.abort(); } catch {} await done.catch(() => {}); throw settlementError('UNCONFIRMED', '정산 요청의 결과를 확인하지 못했습니다. 같은 요청에서 결과를 확인해주세요.'); }
    } else { try { tx.abort(); } catch {} await done.catch(() => {}); }
    throw error;
  }
}
