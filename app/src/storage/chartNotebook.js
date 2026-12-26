import { STORE_NAMES } from '../domain/clinic.js';
import { requestToPromise, transactionDone, abortTransaction } from './clinicDb.js';
import { normalizeWorkWindowLabel } from '../desktopWorkWindow.js';
import { readEditReceipt, writeEditReceipt } from './storageEditReceipt.js';
import { redactValueForCustomerDataRequestCleanup } from './customerDataRequestWriteGuard.js';
import { customerUseControlRows } from './customerDataUseControlDb.js';
import { customerUseRestrictedIds } from '../domain/customerDataUseControl.js';
import { CAPTION_REVIEW_SCOPE } from '../domain/liveCaption.js';

const isCustomerNotebook = scope => scope === 'drafts' || scope === CAPTION_REVIEW_SCOPE;

function key({ actor, deviceId, realmId = 'local', customerId, scope = 'drafts', windowId = 'main' }) {
  if (!actor?.id || actor.authenticated !== true || !deviceId || (isCustomerNotebook(scope) && !customerId)) {
    throw Object.assign(new Error('로그인한 직원과 기기를 확인해 주세요. 초안은 그대로 보관됩니다.'), { code: 'STAFF_AUTH_REQUIRED' });
  }
  const label = normalizeWorkWindowLabel(windowId);
  const parts = [scope, realmId, actor.storeId ?? '', actor.id, deviceId, isCustomerNotebook(scope) ? customerId : ''];
  // Preserve existing main-window keys, and share only macro preferences.
  if (isCustomerNotebook(scope) && label !== 'main') parts.push(label);
  return `chart-notebook:v1:${JSON.stringify(parts)}`;
}
export async function loadChartNotebook(db, context) {
  return readNotebook(db.transaction([STORE_NAMES.syncMeta], 'readonly'), context);
}

async function readNotebook(tx, context) {
  const store = tx.objectStore(STORE_NAMES.syncMeta);
  const controls = customerUseControlRows(await requestToPromise(store.getAll()), context.realmId);
  const value = (await requestToPromise(store.get(key(context))))?.value ?? null;
  if (!isCustomerNotebook(context.scope ?? 'drafts') || !Array.isArray(value?.records)) return value;
  const blocked = customerUseRestrictedIds(controls, context.customerId, 'chartSessions');
  return { ...value, records: value.records.filter(record => !blocked.has(record.id)) };
}
export async function saveChartNotebook(db, context, value) {
  const id = key(context);
  const tx = db.transaction([STORE_NAMES.syncMeta], 'readwrite');
  try {
    await putNotebook(tx, id, context, value);
    await transactionDone(tx);
  } catch (error) { await abortTransaction(tx); throw error; }
}

// The extra stores are read only for validating assignment. The one write is
// still a private syncMeta checkpoint, never a shared workspace notification.
export async function updatePrivateChartDraft(db, context, stores, update, beforeCommit) {
  const id = key(context);
  const tx = db.transaction(stores, 'readwrite');
  const finished = new Promise(resolve => {
    tx.oncomplete = () => resolve(null);
    tx.onabort = () => resolve(tx.error ?? new Error('초안 보관을 완료하지 못했습니다.'));
  });
  try {
    const prior = await readNotebook(tx, context);
    const value = await update(tx, prior);
    await putNotebook(tx, id, context, value, beforeCommit);
  } catch (error) {
    try { tx.abort(); } catch { /* The database may already have aborted. */ }
    await finished;
    throw error;
  }
  const failure = await finished;
  if (failure) throw failure;
}

async function putNotebook(tx, id, context, value, beforeCommit) {
  const acknowledged = await readEditReceipt(tx, context.storageReceipt);
  if (acknowledged) return;
  const projected = await redactValueForCustomerDataRequestCleanup(tx, value, {
    customerId: context.customerId,
    storeId: context.actor?.storeId,
    storeName: STORE_NAMES.chartSessions,
    now: context.stagedAt ?? new Date(),
    actorId: context.actor?.id ?? null,
    deviceId: context.deviceId ?? null,
  });
  const snapshot = structuredClone(projected.value);
  if (isCustomerNotebook(context.scope ?? 'drafts') && Array.isArray(snapshot?.records)) {
    const controls = customerUseControlRows(await requestToPromise(tx.objectStore(STORE_NAMES.syncMeta).getAll()), context.realmId);
    const blocked = customerUseRestrictedIds(controls, context.customerId, 'chartSessions');
    const stored = await requestToPromise(tx.objectStore(STORE_NAMES.syncMeta).get(id));
    // A filtered ordinary load must not delete the preserved private draft
    // when another, unrestricted draft is subsequently saved.
    const missing = (stored?.value?.records ?? []).filter(record => blocked.has(record.id) && !snapshot.records.some(row => row.id === record.id));
    snapshot.records.push(...structuredClone(missing));
  }
  if (context.storageReceipt) {
    const current = await requestToPromise(tx.objectStore(STORE_NAMES.syncMeta).get(id));
    if (!context.stagedAt || (current?.updatedAt && current.updatedAt > context.stagedAt)) {
      throw Object.assign(new Error('더 최근 초안이 있어 자동으로 바꾸지 않았습니다. 임시 원본도 보관합니다.'), { code: 'STORAGE_EDIT_NEWER_DRAFT' });
    }
  }
  beforeCommit?.();
  tx.objectStore(STORE_NAMES.syncMeta).put({ id, value: snapshot, localOnly: true, updatedAt: context.stagedAt ?? new Date().toISOString() });
  writeEditReceipt(tx, context.storageReceipt, { saved: true, ...(projected.changed ? { customerDataRequestRedacted: true, redactedTargets: projected.redactedTargets } : {}) });
}
