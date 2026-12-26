import { STORE_NAMES as S } from '../domain/clinic.js';
import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { assertAppointmentActor } from '../domain/localAppointments.js';
import { isCustomerListArchived } from '../domain/customerListArchive.js';
import { canonicalizeJson } from '../domain/deviceSync.js';
import { validateTossLivePayments } from '../domain/tossLiveComparison.js';
import { validateTossLiveHistory } from '../domain/tossLiveHistory.js';
import { activeCashEntries } from '../domain/cashLedger.js';
import { requestToPromise as request, transactionDone } from './clinicDb.js';
import { assertStrictTransaction } from './durableTransactions.js';
import { assertCustomerDataRequestWriteAllowed } from './customerDataRequestWriteGuard.js';
import { loadCashLedger, saveCashLedgerEntry } from './cashLedgerDb.js';
import { loadTossLiveHistory } from './tossLiveHistoryDb.js';

const KIND = 'toss-live-receipt-link', SCHEMA = 'BC-TOSS-LIVE-RECEIPT-1';
const methods = { CARD: 'card', CASH: 'cash', ACCOUNT_TRANSFER: 'transfer' };
const uuid = value => /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value ?? '');
const ref = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
const same = (left, right) => canonicalizeJson(left) === canonicalizeJson(right);
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const linkId = (storeId, requestId) => `toss-live-receipt:${storeId}:${requestId}`;
const pageId = (storeId, offset, limit) => `toss-live-history:${storeId}:page:${offset}:${limit}`;
const identity = context => JSON.stringify([context.actor?.id, context.actor?.storeId, context.actor?.role, context.actor?.authGrantId,
  context.centralBusiness?.storeId, context.centralBusiness?.binding]);
function authority(context) {
  const captured = identity(context);
  return () => {
    assertAppointmentActor(context.actor, { deviceKind: context.deviceKind });
    const central = context.centralBusiness;
    if (getStaffWorkRole(context.actor) !== 'director' || !['desktop_client', 'windows_tablet'].includes(context.deviceKind)
      || !context.deviceId || typeof context.assertCurrent !== 'function' || identity(context) !== captured
      || central?.role !== 'director' || !ref(central.binding?.organizationId) || !ref(central.storeId)
      || !central.storeIds?.includes(central.storeId) || !/^[a-f0-9]{64}$/.test(central.binding.destinationId ?? ''))
      fail('TOSS_LIVE_RECEIPT_AUTH', '현재 매장관리자와 중앙 매장 연결을 확인해주세요.');
    context.assertCurrent();
  };
}
const sourceScope = (context, merchantId, paymentId) => ({ organizationId: context.centralBusiness.binding.organizationId,
  centralStoreId: context.centralBusiness.storeId, storeId: context.actor.storeId,
  destinationId: context.centralBusiness.binding.destinationId, merchantId, paymentId });
const immutable = value => ({ schema: value.schema, source: value.source, requestId: value.requestId, entryId: value.entryId,
  actorId: value.actorId, expectedPayment: value.expectedPayment, command: value.command,
  ...(value.existingReceiptId ? { existingReceiptId: value.existingReceiptId } : {}) });
function validateLink(value, scope = null) {
  if (!value || value.kind !== KIND || value.schema !== SCHEMA || !uuid(value.requestId)
    || value.id !== linkId(value.source?.storeId, value.requestId) || value.storeId !== value.source?.storeId
    || (value.existingReceiptId ? !ref(value.existingReceiptId) || value.entryId !== value.existingReceiptId
      : value.entryId !== `cash:${value.storeId}:${value.requestId}`) || !ref(value.actorId)
    || !['prepared', 'posted'].includes(value.state) || value.original !== canonicalizeJson(immutable(value))
    || Object.keys(value.source).sort().join() !== 'centralStoreId,destinationId,merchantId,organizationId,paymentId,storeId'
    || Object.values(value.source).some(item => !ref(item)) || scope && !same(value.source, scope))
    fail('TOSS_LIVE_RECEIPT_DATA', '보관한 토스 수납 연결을 확인하지 못했습니다. 기존 기록을 유지합니다.');
  try { validateTossLivePayments([value.expectedPayment], value.source.merchantId); }
  catch { fail('TOSS_LIVE_RECEIPT_DATA', '보관한 승인 원문을 다시 확인해주세요.'); }
  if (value.expectedPayment.id !== value.source.paymentId || (!value.existingReceiptId && value.command.requestId !== value.requestId)
    || value.command.storeId !== value.storeId || !ref(value.command.customerId))
    fail('TOSS_LIVE_RECEIPT_DATA', '보관한 고객·수납 요청 연결을 확인해주세요.');
  return value;
}

// Stable even if a page/link cache is lost. This UUID-shaped command identifier
// names one provider payment; it never depends on the current actor/customer.
async function receiptRequestId(scope) {
  const { destinationId: _destination, ...stableScope } = scope;
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalizeJson({ schema: SCHEMA, ...stableScope }))));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes.slice(0, 16), value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function receiptCommand(payment, context, customerId, requestId, visitId = null) {
  if (payment.state !== 'APPROVED' || payment.cancelledAt !== null || !Object.hasOwn(methods, payment.sourceType)
    || !Number.isSafeInteger(payment.amount) || payment.amount <= 0 || !/(?:Z|[+-]\d\d:\d\d)$/.test(payment.approvedAt ?? '')
    || !Number.isFinite(Date.parse(payment.approvedAt)))
    fail('TOSS_LIVE_RECEIPT_REVIEW', '금액·승인 시각이 확인된 카드·현금·계좌이체 승인만 수납으로 기록할 수 있습니다.');
  return { requestId, storeId: context.actor.storeId, kind: 'receipt', customerId,
    date: new Date(Date.parse(payment.approvedAt) + 9 * 3600000).toISOString().slice(0, 10),
    amount: payment.amount, method: methods[payment.sourceType], referenceId: null, memo: '토스 POS 확인 후 수납 기록',
    ...(visitId ? { visitId } : {}) };
}
function existingReceipt(link, entries) {
  const entry = entries.find(row => row.id === link.entryId);
  if (!entry) {
    if (link.state === 'posted') fail('TOSS_LIVE_RECEIPT_CASH_CHANGED', '기록한 수납이 정리되었습니다. 다시 생성하지 않고 기존 장부를 확인합니다.');
    return null;
  }
  if (entry.original !== canonicalizeJson(link.command) || entry.storeId !== link.storeId || entry.customerId !== link.command.customerId
    || entry.kind !== 'receipt' || entry.deletedAt || entry.dataRequestRedacted || entry.customerDataRequestRedacted
    || !activeCashEntries(entries).some(row => row.id === entry.id))
    fail('TOSS_LIVE_RECEIPT_CASH_CHANGED', '연결한 수납이 정정되었거나 내용이 다릅니다. 기존 장부를 확인해주세요.');
  return entry;
}
function validateInput(input) {
  if (!input || Object.keys(input).some(key => !['paymentId', 'expectedPayment', 'customerId', 'visitId', 'existingReceiptId', 'confirmed', 'offset', 'limit'].includes(key))
    || !ref(input.paymentId) || !ref(input.customerId) || input.confirmed !== true || !input.expectedPayment
    || input.visitId != null && !ref(input.visitId) || input.existingReceiptId != null && !ref(input.existingReceiptId)
    || !Number.isSafeInteger(input.offset) || input.offset < 0 || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100)
    fail('TOSS_LIVE_RECEIPT_INPUT', 'POS 내역과 고객을 확인한 뒤 수납 기록을 선택해주세요.');
}

async function prepare(db, input, context) {
  const check = authority(context); check(); validateInput(input);
  const history = await loadTossLiveHistory(db, context, input); check();
  if (!history?.configured || history.connectionAvailable === false)
    fail('TOSS_LIVE_RECEIPT_SCOPE', '연결된 매장의 누적 내역을 먼저 확인해주세요.');
  const scope = sourceScope(context, history.merchantId, input.paymentId), requestId = await receiptRequestId(scope); check();
  const key = linkId(context.actor.storeId, requestId), tx = db.transaction([S.syncMeta, S.customers, S.visits, S.cashLedgerEntries], 'readwrite');
  const done = transactionDone(tx); done.catch(() => {});
  try {
    assertStrictTransaction(tx);
    const store = tx.objectStore(S.syncMeta), meta = await request(store.get(`toss-live-history:${context.actor.storeId}`));
    const page = await request(store.get(pageId(context.actor.storeId, input.offset, input.limit)));
    const { connectionAvailable: _available, ...expectedPage } = history;
    if (!meta || meta.connectionAvailable === false || meta.version !== history.version || meta.organizationId !== scope.organizationId || meta.centralStoreId !== scope.centralStoreId
      || meta.destinationId !== scope.destinationId || !page || !same(page.history, expectedPage))
      fail('TOSS_LIVE_RECEIPT_STALE', '조회 목록이 바뀌었습니다. 현재 목록에서 다시 확인해주세요.');
    const current = history.payments.find(payment => payment.id === input.paymentId);
    const entries = await request(tx.objectStore(S.cashLedgerEntries).index('storeId').getAll(context.actor.storeId));
    let link = await request(store.get(key));
    if (link) {
      validateLink(link, scope);
      if (link.command.customerId !== input.customerId || (link.command.visitId ?? null) !== (input.visitId ?? null)
        || (link.existingReceiptId ?? null) !== (input.existingReceiptId ?? null) || !same(link.expectedPayment, input.expectedPayment)
        && (!current || !same(current, input.expectedPayment)))
        fail('TOSS_LIVE_RECEIPT_LINK_CHANGED', '이 결제에 확인한 고객·원문은 바꾸지 않습니다. 기존 연결을 확인해주세요.');
      const existing = existingReceipt(link, entries);
      if (existing) { check(); await done; check(); return { link, entry: existing, entries, reviewRequired: !current || !same(current, link.expectedPayment) }; }
      if (link.actorId !== context.actor.id) fail('TOSS_LIVE_RECEIPT_PENDING_ACTOR', '반영을 시작한 관리자 계정에서 저장 결과를 먼저 확인해주세요.');
    }
    if (!current || !same(current, input.expectedPayment)) fail('TOSS_LIVE_RECEIPT_STALE', '승인 내역이 바뀌었습니다. 현재 목록을 다시 확인해주세요.');
    let command = receiptCommand(current, context, input.customerId, requestId, input.visitId);
    const customer = await request(tx.objectStore(S.customers).get(input.customerId));
    if (!customer || customer.storeId !== context.actor.storeId || customer.deletedAt || isCustomerListArchived(customer))
      fail('CASH_CUSTOMER', '현재 매장의 사용 가능한 고객을 선택해주세요.');
    if (input.visitId) {
      const visit = await request(tx.objectStore(S.visits).get(input.visitId));
      if (!visit || visit.deletedAt || visit.storeId !== customer.storeId || visit.customerId !== customer.id)
        fail('CASH_VISIT', '선택한 고객의 현재 방문 기록을 확인해주세요.');
      await assertCustomerDataRequestWriteAllowed(tx, { storeName: S.visits, recordId: visit.id, customerId: customer.id, storeId: customer.storeId });
    }
    // A prior cleanup may refer to the same deterministic cash ID under its
    // original customer, so inspect the record fence independently of selection.
    await assertCustomerDataRequestWriteAllowed(tx, { storeName: S.cashLedgerEntries, recordId: `cash:${context.actor.storeId}:${requestId}`, storeId: context.actor.storeId });
    await assertCustomerDataRequestWriteAllowed(tx, { storeName: S.cashLedgerEntries, recordId: `cash:${context.actor.storeId}:${requestId}`,
      customerId: customer.id, storeId: customer.storeId });
    if (!link) {
      const existing = entries.find(entry => entry.id === (input.existingReceiptId ?? `cash:${context.actor.storeId}:${requestId}`));
      if (input.existingReceiptId) {
        if (!existing || existing.kind !== 'receipt' || existing.storeId !== customer.storeId || existing.customerId !== customer.id
          || existing.date !== command.date || existing.amount !== command.amount || existing.method !== command.method
          || (existing.visitId ?? null) !== (input.visitId ?? null) || existing.referenceId != null
          || entries.some(entry => entry.kind === 'refund' && entry.referenceId === existing.id && activeCashEntries(entries).some(row => row.id === entry.id)))
          fail('TOSS_LIVE_RECEIPT_MANUAL_MATCH', '선택한 기존 수납의 고객·방문·날짜·금액·수단·환급 상태를 확인해주세요.');
        try { command = JSON.parse(existing.original); } catch { fail('TOSS_LIVE_RECEIPT_CASH_CHANGED', '기존 수납의 원문을 확인해주세요.'); }
        if (!same(command, Object.fromEntries(Object.entries(existing).filter(([key]) => !['id', 'original', 'actorId', 'deviceId', 'createdAt', 'revision'].includes(key)))))
          fail('TOSS_LIVE_RECEIPT_CASH_CHANGED', '기존 수납의 원문과 현재 기록이 다릅니다.');
        await assertCustomerDataRequestWriteAllowed(tx, { storeName: S.cashLedgerEntries, recordId: existing.id, customerId: customer.id, storeId: customer.storeId });
      }
      link = { id: key, kind: KIND, schema: SCHEMA, storeId: scope.storeId, source: scope, requestId,
        entryId: input.existingReceiptId ?? `cash:${scope.storeId}:${requestId}`, actorId: existing?.actorId ?? context.actor.id,
        ...(input.existingReceiptId ? { existingReceiptId: input.existingReceiptId } : {}),
        expectedPayment: current, command, state: existing ? 'posted' : 'prepared', createdAt: new Date(context.now ?? Date.now()).toISOString() };
      link.original = canonicalizeJson(immutable(link)); validateLink(link, scope);
      if (existing) existingReceipt(link, entries);
      const storedLinks = await request(store.getAll());
      const alreadyLinked = new Set(storedLinks.filter(row => row.kind === KIND && row.storeId === scope.storeId).map(row => row.entryId));
      // The older selected-period inbox can also own a manual receipt. Do not
      // let the new history screen claim that same amount a second time.
      for (const inbox of storedLinks.filter(row => row.kind === 'toss-receipt-inbox' && row.storeId === scope.storeId))
        for (const row of inbox.rows ?? []) if (row.customerId)
          alreadyLinked.add(row.existingReceiptId ?? `cash:${scope.storeId}:${row.receiptRequestId}`);
      if (input.existingReceiptId && alreadyLinked.has(input.existingReceiptId))
        fail('TOSS_LIVE_RECEIPT_MANUAL_MATCH', '이 수납은 이미 다른 토스 결제에 연결되어 있습니다.');
      if (!existing && entries.some(entry => entry.kind === 'receipt' && !alreadyLinked.has(entry.id)
        && entry.customerId === customer.id && entry.date === command.date && entry.amount === command.amount && entry.method === command.method))
        fail('TOSS_LIVE_RECEIPT_MANUAL_MATCH', '같은 고객·날짜·금액·수단의 수납이 있습니다. 기존 수동 기록과 먼저 대조해주세요.');
      check(); store.put(link);
    } else if (!same(link.command, command)) fail('TOSS_LIVE_RECEIPT_LINK_CHANGED', '이미 확인한 수납 요청은 바꾸지 않습니다.');
    check(); await done; check(); return { link, entry: existingReceipt(link, entries), entries, reviewRequired: false };
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}

async function markPosted(db, link, context) {
  const tx = db.transaction(S.syncMeta, 'readwrite'), done = transactionDone(tx); done.catch(() => {});
  try {
    assertStrictTransaction(tx); const store = tx.objectStore(S.syncMeta), current = await request(store.get(link.id));
    validateLink(current, link.source);
    if (current.original !== link.original) fail('TOSS_LIVE_RECEIPT_DATA', '수납의 원래 요청과 보관 상태를 확인해주세요.');
    const first = current.state !== 'posted';
    context.assertCurrent(); store.put({ ...current, state: 'posted' }); await done; context.assertCurrent(); return first;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}

export async function postTossLiveReceipt(db, input, context, save = command => saveCashLedgerEntry(db, command, context)) {
  const check = authority(context); check(); validateInput(input); input = structuredClone(input);
  let prepared = await prepare(db, input, context), added = 0, reviewRequired = prepared.reviewRequired;
  if (!prepared.entry) {
    // Recheck the cache/customer/cleanup fence immediately before entering the
    // existing durable native cash journal. It records the reviewed snapshot.
    prepared = await prepare(db, input, context); check();
    if (!prepared.entry) { await save(structuredClone(prepared.link.command)); check(); }
  }
  const ledger = await loadCashLedger(db, context), entry = existingReceipt(prepared.link, ledger.entries);
  if (!entry) fail('TOSS_LIVE_RECEIPT_RESULT_UNCONFIRMED', '수납 저장 결과를 확인하지 못했습니다. 같은 내역에서 결과를 다시 확인해주세요.');
  added = prepared.entry ? 0 : 1;
  try { const first = await markPosted(db, prepared.link, context); added = !prepared.entry && first ? 1 : 0; }
  catch { check(); reviewRequired = true; }
  try {
    const latest = await loadTossLiveHistory(db, context, input); check();
    const current = latest?.payments.find(payment => payment.id === input.paymentId);
    if (!current || !same(current, prepared.link.expectedPayment)) reviewRequired = true;
  } catch { check(); reviewRequired = true; }
  return { entries: ledger.entries, added, entry, reviewRequired,
    notice: reviewRequired ? '수납 기록은 저장되어 있습니다. 이후 바뀐 토스 내역·보관 상태를 다시 대조해주세요. 환급은 자동 기록하지 않습니다.' : null };
}

export async function loadTossLiveReceiptLinks(db, context) {
  const check = authority(context); check(); const central = context.centralBusiness;
  const tx = db.transaction([S.syncMeta, S.cashLedgerEntries], 'readonly'), done = transactionDone(tx);
  const rows = await request(tx.objectStore(S.syncMeta).getAll());
  const entries = await request(tx.objectStore(S.cashLedgerEntries).index('storeId').getAll(context.actor.storeId));
  await done; check();
  const history = rows.find(row => row.id === `toss-live-history:${context.actor.storeId}`);
  if (!history) return { links: [] };
  if (history.organizationId !== central.binding.organizationId || history.centralStoreId !== central.storeId
    || history.destinationId !== central.binding.destinationId)
    fail('TOSS_LIVE_RECEIPT_SCOPE', '현재 연결된 매장의 수납 연결을 다시 확인해주세요.');
  const currentPayments = new Map(), ambiguousPayments = new Set();
  if (history.connectionAvailable !== false) for (const page of rows) {
    if (page.kind !== 'toss-live-history-page' || page.storeId !== history.storeId || page.version !== history.version
      || page.organizationId !== history.organizationId || page.centralStoreId !== history.centralStoreId
      || page.destinationId !== history.destinationId || page.merchantId !== history.merchantId) continue;
    try {
      const current = validateTossLiveHistory(page.history);
      const metadata = Object.fromEntries(Object.entries(current).filter(([key]) => !['payments', 'offset', 'limit', 'nextOffset'].includes(key)));
      if (page.id !== pageId(history.storeId, current.offset, current.limit) || canonicalizeJson(metadata) !== history.fingerprint) continue;
      for (const payment of current.payments) {
        const previous = currentPayments.get(payment.id);
        if (previous && !same(previous, payment)) ambiguousPayments.add(payment.id);
        currentPayments.set(payment.id, payment);
      }
    } catch { /* Missing or invalid current source is reported as review required. */ }
  }
  const links = rows.filter(row => row.kind === KIND && row.storeId === context.actor.storeId
    && row.source?.organizationId === central.binding.organizationId && row.source?.centralStoreId === central.storeId
    && row.source?.destinationId === central.binding.destinationId && row.source?.merchantId === history.merchantId).map(row => {
      validateLink(row); let state = row.state;
      try { if (existingReceipt(row, entries)) state = 'posted'; } catch { state = 'changed'; }
      const payment = currentPayments.get(row.source.paymentId);
      return { paymentId: row.source.paymentId, merchantId: row.source.merchantId, customerId: row.command.customerId,
        visitId: row.command.visitId ?? null, existingReceiptId: row.existingReceiptId ?? null,
        entryId: row.entryId, state, reviewRequired: state === 'changed' || !payment || ambiguousPayments.has(row.source.paymentId)
          || !same(payment, row.expectedPayment) };
    });
  return { links };
}
