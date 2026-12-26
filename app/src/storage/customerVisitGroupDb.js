import { STORE_NAMES as S } from '../domain/clinic.js';
import { getStaffWorkRole } from '../domain/masterStoreAccess.js';
import { isCustomerListArchived } from '../domain/customerListArchive.js';
import { activeCustomerUseTargets } from '../domain/customerDataUseControl.js';
import { assertShopWriteAllowed } from '../shopPrivacy.js';
import { requestToPromise, transactionDone } from './clinicDb.js';
import { customerUseControlRows } from './customerDataUseControlDb.js';
import { assertStrictTransaction } from './durableTransactions.js';

export const CUSTOMER_VISIT_GROUP_KIND = 'local-customer-visit-group-v1';
const prefix = storeId => `${CUSTOMER_VISIT_GROUP_KIND}:${encodeURIComponent(storeId)}:`;
const groupKey = (storeId, id) => prefix(storeId) + id;
const validGroupId = id => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
const validId = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 512;
export const CUSTOMER_VISIT_GROUP_NOTE_LIMIT = 600;

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const unavailable = () => fail('VISIT_GROUP_CUSTOMER', '현재 매장에서 사용할 수 있는 고객을 두 명 이상 선택해 주세요.');
const stale = () => fail('VISIT_GROUP_STALE', '다른 창에서 동반 방문 기록이 바뀌었습니다. 목록을 다시 확인해 주세요.');

function authorize(db, context) {
  const actor = context.actor;
  if (!db || context.edition !== 'store' || typeof context.assertCurrent !== 'function'
    || actor?.authenticated !== true || !validId(actor.id) || !validId(actor.storeId)
    || !['director', 'therapist'].includes(getStaffWorkRole(actor))
    || !['desktop_client', 'windows_tablet'].includes(context.deviceKind)) {
    fail('VISIT_GROUP_AUTH', '매장 PC에서 직원으로 로그인한 뒤 동반 방문을 확인해 주세요.');
  }
  context.assertCurrent();
  assertShopWriteAllowed([S.customers]);
  return actor.storeId;
}

function visitDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value;
}

function validMembers(ids) {
  return Array.isArray(ids) && ids.length >= 2 && ids.every(validId) && new Set(ids).size === ids.length;
}

export function isStoredCustomerVisitGroup(row, storeId) {
  return row?.kind === CUSTOMER_VISIT_GROUP_KIND && row.storeId === storeId && validGroupId(row.groupId)
    && row.id === groupKey(storeId, row.groupId) && validMembers(row.memberIds) && visitDate(row.date)
    && typeof row.note === 'string' && row.note.length <= CUSTOMER_VISIT_GROUP_NOTE_LIMIT
    && Number.isSafeInteger(row.revision) && row.revision > 0 && typeof row.revisedAt === 'string';
}

export function isAvailableVisitGroupCustomer(row, storeId) {
  return row?.storeId === storeId && !row.deletedAt && !row.archivedAt && !isCustomerListArchived(row);
}

const view = row => ({ id: row.groupId, memberIds: row.memberIds, date: row.date, note: row.note, revision: row.revision });

async function availableMembers(tx, ids, storeId, metaRows, realmId) {
  const restrictions = activeCustomerUseTargets(customerUseControlRows(metaRows, realmId), { storeId });
  const withheld = new Set(restrictions.filter(item => item.storeName === S.customers && item.field == null).map(item => item.recordId));
  const customers = tx.objectStore(S.customers);
  const rows = await Promise.all([...new Set(ids)].map(id => requestToPromise(customers.get(id))));
  return new Set(rows.filter(row => isAvailableVisitGroupCustomer(row, storeId) && !withheld.has(row.id)).map(row => row.id));
}

export async function listCustomerVisitGroups(db, customerId, context) {
  const storeId = authorize(db, context);
  if (!validId(customerId)) unavailable();
  const tx = db.transaction([S.customers, S.syncMeta], 'readonly'), done = transactionDone(tx);
  done.catch(() => {});
  const metadata = await requestToPromise(tx.objectStore(S.syncMeta).getAll());
  const groups = metadata.filter(row => isStoredCustomerVisitGroup(row, storeId) && row.memberIds.includes(customerId));
  const members = await availableMembers(tx, [customerId, ...groups.flatMap(row => row.memberIds)], storeId, metadata, context.realmId);
  await done;
  authorize(db, context);
  if (!members.has(customerId)) return [];
  return groups.filter(row => row.memberIds.every(id => members.has(id)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.revisedAt.localeCompare(a.revisedAt))
    .map(view);
}

// Keep updates atomic with reading the current member rows. A group stores
// references and its own memo, with no changes to charts, visits or balances.
export async function writeCustomerVisitGroup(db, input, context) {
  const storeId = authorize(db, context), remove = input?.action === 'remove';
  const { id, customerId, expectedRevision } = input ?? {};
  if (!validGroupId(id) || !validId(customerId) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0
    || (remove && expectedRevision < 1) || (!remove && (input?.action !== 'save' || !validMembers(input.memberIds)
      || !input.memberIds.includes(customerId) || !visitDate(input.date)
      || typeof input.note !== 'string' || input.note.length > CUSTOMER_VISIT_GROUP_NOTE_LIMIT))) {
    fail('VISIT_GROUP_INPUT', '방문일, 동반 고객과 주의사항을 확인해 주세요.');
  }
  const tx = db.transaction([S.customers, S.syncMeta], 'readwrite', { durability: 'strict' }), done = transactionDone(tx);
  done.catch(() => {});
  try {
    assertStrictTransaction(tx);
    const meta = tx.objectStore(S.syncMeta), key = groupKey(storeId, id);
    const [previous, metadata] = await Promise.all([requestToPromise(meta.get(key)), requestToPromise(meta.getAll())]);
    if (previous && (!isStoredCustomerVisitGroup(previous, storeId) || !previous.memberIds.includes(customerId))) stale();
    const ids = remove ? [customerId] : input.memberIds;
    const members = await availableMembers(tx, ids, storeId, metadata, context.realmId);
    authorize(db, context);
    if (!ids.every(member => members.has(member))) unavailable();
    if (remove) {
      if (previous && previous.revision !== expectedRevision) stale();
      if (previous) meta.delete(key);
      await done;
      authorize(db, context);
      return null;
    }
    const memberIds = [...input.memberIds].sort();
    const note = input.note.trim(), date = input.date;
    if (previous?.revision === expectedRevision + 1 && previous.date === date && previous.note === note
      && JSON.stringify(previous.memberIds) === JSON.stringify(memberIds)) {
      await done; authorize(db, context);
      return view(previous);
    }
    if ((previous?.revision ?? 0) !== expectedRevision || expectedRevision >= Number.MAX_SAFE_INTEGER) stale();
    const at = new Date().toISOString();
    const row = { id: key, kind: CUSTOMER_VISIT_GROUP_KIND, groupId: id, storeId, memberIds, date, note, revision: expectedRevision + 1,
      createdAt: previous?.createdAt ?? at, revisedAt: at, revisedBy: context.actor.id };
    meta.put(row);
    await done;
    authorize(db, context);
    return view(row);
  } catch (error) {
    try { tx.abort(); } catch { /* Already settled. */ }
    await done.catch(() => {});
    throw error;
  }
}

// Called inside the existing confirmed full-customer cleanup transaction.
// A shared note may mention the deleted member. Keep only the remaining
// group/date when at least two customers still belong to that visit.
export async function unlinkDeletedCustomerFromVisitGroups(meta, { storeId, customerId, processedAt, actorId }) {
  const rows = await requestToPromise(meta.getAll());
  for (const row of rows) {
    if (!isStoredCustomerVisitGroup(row, storeId) || !row.memberIds.includes(customerId)) continue;
    const memberIds = row.memberIds.filter(id => id !== customerId);
    if (memberIds.length < 2) meta.delete(row.id);
    else meta.put({ ...row, memberIds, note: '', revision: row.revision + 1, revisedAt: processedAt, revisedBy: actorId });
  }
}
