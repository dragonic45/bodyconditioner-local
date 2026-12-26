import { STORE_NAMES as S } from '../domain/clinic.js';
import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { assertAppointmentActor } from '../domain/localAppointments.js';
import { isCustomerListArchived } from '../domain/customerListArchive.js';
import { canonicalizeJson } from '../domain/deviceSync.js';
import { validateBusinessScope } from '../domain/headquartersBusinessScope.js';
import { reconcileTossReceipts, assignTossReceipt, planTossCashEntries } from '../domain/tossPlaceReceipts.js';
import { requestToPromise as request, transactionDone } from './clinicDb.js';
import { assertStrictTransaction } from './durableTransactions.js';
import { assertCustomerDataRequestWriteAllowed } from './customerDataRequestWriteGuard.js';
import { loadCashLedger, saveCashLedgerEntry } from './cashLedgerDb.js';

const MAX_ROWS = 5000;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const inboxId = storeId => `toss-receipt-inbox:${storeId}`;
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const ref = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\s\u0000-\u001f\u007f]/.test(value);
function authority(context) {
  const captured = JSON.stringify([context.actor?.id, context.actor?.storeId, context.actor?.role, context.actor?.authGrantId]);
  return () => {
    assertAppointmentActor(context.actor, { deviceKind: context.deviceKind });
    if (getStaffWorkRole(context.actor) !== 'director' || !['desktop_client', 'windows_tablet'].includes(context.deviceKind)
      || !context.deviceId || typeof context.assertCurrent !== 'function'
      || captured !== JSON.stringify([context.actor.id, context.actor.storeId, context.actor.role, context.actor.authGrantId]))
      fail('TOSS_RECEIPT_AUTH', '매장 PC의 현재 관리자 로그인을 확인해주세요.');
    context.assertCurrent();
  };
}
const empty = storeId => ({ id: inboxId(storeId), kind: 'toss-receipt-inbox', storeId, organizationId: null,
  centralStoreId: null, merchantId: null, version: 0, lastSyncedAt: null, configured: false, rows: [] });

// Provider cache only: no names, chart contents, card details or API credentials.
// Stable central request IDs survive cache loss; local links never leave this PC.
export async function loadTossReceiptInbox(db, context) {
  const check = authority(context); check();
  const tx = db.transaction(S.syncMeta, 'readonly'), done = transactionDone(tx);
  const saved = await request(tx.objectStore(S.syncMeta).get(inboxId(context.actor.storeId)));
  await done; check();
  return saved ?? empty(context.actor.storeId);
}

export async function receiveTossReceiptInbox(db, received, context) {
  const check = authority(context); check();
  const central = context.centralBusiness;
  if (!central?.binding || central.role !== 'director' || !central.storeId) fail('TOSS_RECEIPT_SCOPE', '이 PC의 중앙 매장 연결을 확인해주세요.');
  validateBusinessScope(received?.scope, context, central.storeId);
  if (received.scope.sourceStoreId !== context.actor.storeId || received.schema !== 'BC-TOSS-INBOX-1'
    || received.organizationId !== central.binding.organizationId || received.storeId !== central.storeId
    || typeof received.configured !== 'boolean' || !Array.isArray(received.rows) || received.rows.length > MAX_ROWS
    || !Number.isSafeInteger(received.version) || received.version < 0
    || received.lastSyncedAt !== null && (!/Z$/.test(received.lastSyncedAt ?? '') || !Number.isFinite(Date.parse(received.lastSyncedAt)))
    || received.configured && !ref(received.merchantId) || !received.configured && (received.merchantId !== null || received.rows.length))
    fail('TOSS_RECEIPT_RESPONSE', '매장 연결 또는 수신 내역을 확인하지 못했습니다. 기존 목록은 유지합니다.');
  const incoming = structuredClone(received), remoteIds = new Set(), paymentIds = new Set();
  for (const item of incoming.rows) {
    if (!item?.payment || ![null, 'CHANGED_PAYMENT'].includes(item.reviewReason)
      || Object.keys(item).some(key => !['payment', 'receiptRequestId', 'refundRequestId', 'reviewReason'].includes(key))
      || Object.keys(item.payment).some(key => !['id', 'merchantId', 'orderId', 'state', 'sourceType', 'amount', 'approvedAt', 'cancelledAt', 'updatedAt'].includes(key))
      || !UUID.test(item.receiptRequestId) || !UUID.test(item.refundRequestId)
      || remoteIds.has(item.receiptRequestId) || remoteIds.has(item.refundRequestId) || item.receiptRequestId === item.refundRequestId
      || paymentIds.has(item.payment.id)) fail('TOSS_RECEIPT_RESPONSE', '중복되거나 잘못된 수납 번호입니다. 기존 목록은 유지합니다.');
    remoteIds.add(item.receiptRequestId); remoteIds.add(item.refundRequestId); paymentIds.add(item.payment.id);
  }
  const tx = db.transaction(S.syncMeta, 'readwrite'), done = transactionDone(tx); done.catch(() => {});
  try {
    assertStrictTransaction(tx);
    const store = tx.objectStore(S.syncMeta), previous = await request(store.get(inboxId(context.actor.storeId))) ?? empty(context.actor.storeId);
    if (previous.organizationId && (previous.organizationId !== incoming.organizationId || previous.centralStoreId !== incoming.storeId
      || incoming.configured && previous.merchantId && previous.merchantId !== incoming.merchantId)) fail('TOSS_RECEIPT_SCOPE', '기존 수납의 매장 연결이 다릅니다. 연결 대상을 확인해주세요.');
    if (!incoming.configured) {
      const offline = { ...previous, organizationId: incoming.organizationId, centralStoreId: incoming.storeId, configured: false };
      check(); store.put(offline); await done; check(); return offline;
    }
    const remote = incoming.rows.map(item => ({ payment: item.payment, receiptRequestId: item.receiptRequestId,
      refundRequestId: item.refundRequestId, reviewReason: item.reviewReason }));
    const fingerprint = canonicalizeJson(remote);
    if (previous.remoteFingerprint && (incoming.version < previous.version
      || incoming.version === previous.version && fingerprint !== previous.remoteFingerprint))
      fail('TOSS_RECEIPT_STALE', '수신 중 내역이 바뀌었습니다. 저장된 내역을 유지하고 다시 확인해주세요.');
    if (previous.rows.some(row => !paymentIds.has(row.payment.id))) fail('TOSS_RECEIPT_RESPONSE', '기존 수납이 빠진 응답입니다. 일부 내역으로 목록을 바꾸지 않았습니다.');
    const scope = { storeId: context.actor.storeId, merchantId: incoming.merchantId };
    // Seed new rows with the server's immutable IDs, then use the same reconciliation
    // rules as the receiver. Do not copy remote customer or actor fields.
    const seeds = [...previous.rows];
    for (const item of remote) {
      const old = seeds.find(row => row.payment.id === item.payment.id);
      if (old && (old.receiptRequestId !== item.receiptRequestId || old.refundRequestId !== item.refundRequestId))
        fail('TOSS_RECEIPT_RESPONSE', '기존 결제의 수납 번호가 달라졌습니다. 장부를 변경하지 않았습니다.');
      if (!old) {
        const ids = [item.receiptRequestId, item.refundRequestId];
        seeds.push(...reconcileTossReceipts([], { merchantId: scope.merchantId, payments: [item.payment] }, scope, () => ids.shift()));
      }
    }
    const rows = reconcileTossReceipts(seeds, { merchantId: scope.merchantId, payments: remote.map(item => item.payment) }, scope)
      .map(row => remote.find(item => item.payment.id === row.payment.id)?.reviewReason === 'CHANGED_PAYMENT' ? { ...row, reviewReason: 'CHANGED_PAYMENT' } : row);
    const next = { ...previous, organizationId: incoming.organizationId, centralStoreId: incoming.storeId, merchantId: incoming.merchantId,
      configured: true, version: incoming.version, lastSyncedAt: incoming.lastSyncedAt, rows, remoteFingerprint: fingerprint };
    check(); store.put(next); await done; check(); return next;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}

async function preparePosting(db, input, context) {
  const check = authority(context); check();
  if (!input || Object.keys(input).some(key => !['key', 'customerId', 'visitId', 'existingReceiptId', 'expectedPayment'].includes(key))
    || typeof input.key !== 'string' || !input.expectedPayment) fail('TOSS_RECEIPT_INPUT', '반영할 내역과 고객을 선택해주세요.');
  const tx = db.transaction([S.syncMeta, S.customers, S.visits, S.cashLedgerEntries], 'readwrite'), done = transactionDone(tx); done.catch(() => {});
  try {
    assertStrictTransaction(tx);
    const store = tx.objectStore(S.syncMeta), inbox = await request(store.get(inboxId(context.actor.storeId)));
    const row = inbox?.rows.find(value => value.key === input.key);
    if (!row || !same(row.payment, input.expectedPayment)) fail('TOSS_RECEIPT_STALE', '결제 내역이 바뀌었습니다. 목록에서 다시 확인해주세요.');
    const linked = assignTossReceipt(row, { customerId: input.customerId, actorId: context.actor.id,
      visitId: input.visitId ?? null, existingReceiptId: input.existingReceiptId ?? null });
    const customer = await request(tx.objectStore(S.customers).get(linked.customerId));
    if (!customer || customer.storeId !== context.actor.storeId || customer.deletedAt || isCustomerListArchived(customer))
      fail('CASH_CUSTOMER', '현재 매장의 사용 가능한 고객을 선택해주세요.');
    if (linked.visitId) {
      const visit = await request(tx.objectStore(S.visits).get(linked.visitId));
      if (!visit || visit.storeId !== customer.storeId || visit.customerId !== customer.id || visit.deletedAt) fail('CASH_VISIT', '연결할 방문을 다시 확인해주세요.');
    }
    const receiptId = linked.existingReceiptId ?? `cash:${context.actor.storeId}:${linked.receiptRequestId}`;
    if (inbox.rows.some(value => value.key !== row.key && (value.existingReceiptId ?? `cash:${value.storeId}:${value.receiptRequestId}`) === receiptId))
      fail('TOSS_RECEIPT_MANUAL_MATCH', '이미 다른 토스 결제에 연결한 수납입니다. 원수납을 다시 선택해주세요.');
    // Both receipt screens claim money under the same syncMeta read/write
    // transaction. The cumulative-history screen reserves its entry before
    // saving, so prepared and posted links must both prevent a second claim.
    const historyClaim = (await request(store.getAll())).some(value => value.kind === 'toss-live-receipt-link'
      && value.storeId === context.actor.storeId && value.entryId === receiptId);
    if (historyClaim) fail('TOSS_RECEIPT_MANUAL_MATCH', '토스 누적 내역에서 이미 연결한 수납입니다. 기존 연결을 확인해주세요.');
    const entries = await request(tx.objectStore(S.cashLedgerEntries).index('storeId').getAll(context.actor.storeId));
    const commands = planTossCashEntries(linked, { storeId: context.actor.storeId, merchantId: inbox.merchantId, actorId: context.actor.id, existingEntries: entries });
    for (const command of commands) await assertCustomerDataRequestWriteAllowed(tx, { storeName: S.cashLedgerEntries,
      recordId: `cash:${command.storeId}:${command.requestId}`, customerId: customer.id, storeId: customer.storeId });
    check(); store.put({ ...inbox, rows: inbox.rows.map(value => value.key === row.key ? linked : value) });
    await done; check(); return { row: linked, commands };
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}

// Each cash command goes through the existing durable cash edit journal in the
// installed app. An interruption after the receipt is safe to retry: request IDs
// are stable and recorded refunds are not repeated. No external payment action.
export async function postTossReceipt(db, input, context, save = command => saveCashLedgerEntry(db, command, context)) {
  const prepared = await preparePosting(db, input, context);
  for (const command of prepared.commands) { context.assertCurrent(); await save(command); context.assertCurrent(); }
  const ledger = await loadCashLedger(db, context), inbox = await loadTossReceiptInbox(db, context);
  return { inbox, entries: ledger.entries, added: prepared.commands.length };
}
