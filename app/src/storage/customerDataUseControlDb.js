import { STORE_NAMES } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { CUSTOMER_USE_META_PREFIX, CUSTOMER_USE_SCHEMA, validateCustomerUseControl, validCustomerUseAck,
  activeCustomerUseTargets, failCustomerUse as fail } from "../domain/customerDataUseControl.js";
import { isLocalCustomerNoteUseControlRow, readLocalCustomerNoteUseControlRow } from "./customerDataUseControlLocalNoteDb.js";

const request = input => new Promise((resolve, reject) => {
  input.onsuccess = () => resolve(input.result); input.onerror = () => reject(input.error);
});
const done = tx => new Promise((resolve, reject) => {
  tx.oncomplete = resolve; tx.onabort = () => reject(tx.error ?? new Error("CUSTOMER_USE_STORAGE_FAILED")); tx.onerror = () => reject(tx.error);
});
const id = control => `${CUSTOMER_USE_META_PREFIX}${control.realmId}:${control.requestId}`;
export function customerUseControlRows(rows, realmId = null) {
  return rows.filter(row => isLocalCustomerNoteUseControlRow(row)
    || row?.kind === CUSTOMER_USE_SCHEMA && (!realmId || row.realmId === realmId))
    .map(row => isLocalCustomerNoteUseControlRow(row) ? readLocalCustomerNoteUseControlRow(row) : row.control);
}

export async function readCustomerUseControls(db) {
  const tx = db.transaction([STORE_NAMES.syncMeta, STORE_NAMES.syncState], "readonly"), completion = done(tx);
  const profile = await request(tx.objectStore(STORE_NAMES.syncState).get("device-sync-state"));
  const rows = await request(tx.objectStore(STORE_NAMES.syncMeta).getAll()); await completion;
  return customerUseControlRows(rows, profile?.realmId ?? null);
}

/** Called only for the captured authenticated PC/native transport response.
 * A committed control affects all ordinary source reads, independently of UI. */
export async function applyCustomerUseControls(db, controls, context) {
  if (!Array.isArray(controls) || !context.realmId || !context.storeId || typeof context.assertCurrent !== "function")
    fail("CUSTOMER_USE_RECEIPT_INVALID");
  const checked = await Promise.all(controls.map(value => validateCustomerUseControl(value, context)));
  // The PC transport cannot grant authority over a note owned only by this DB.
  if (checked.some(control => control.selection.targets.some(target => target.storeName === STORE_NAMES.syncMeta)))
    fail("CUSTOMER_USE_RECEIPT_INVALID");
  const tx = db.transaction([STORE_NAMES.syncMeta, STORE_NAMES.syncState], "readwrite"), completion = done(tx); completion.catch(() => {});
  try {
    const store = tx.objectStore(STORE_NAMES.syncMeta);
    const profile = await request(tx.objectStore(STORE_NAMES.syncState).get("device-sync-state"));
    if (context.expectedSyncProfile && (!profile || profile.realmId !== context.realmId || profile.deviceId !== context.deviceId
      || profile.transport !== context.expectedSyncProfile.transport
      || profile.profileChangedAt !== context.expectedSyncProfile.profileChangedAt
      || profile.recoveryRegistrationId !== context.expectedSyncProfile.recoveryRegistrationId)) fail("CUSTOMER_USE_PROFILE_CHANGED");
    for (const control of checked) {
      const previous = await request(store.get(id(control)));
      if (previous && (canonicalizeJson(control.selection) !== canonicalizeJson(previous.control.selection)
        || control.createdAt !== previous.control.createdAt || control.revision < previous.control.revision
        || control.revision === previous.control.revision && canonicalizeJson(control) !== canonicalizeJson(previous.control)))
        fail("CUSTOMER_USE_SUPERSEDED");
      context.assertCurrent();
      if (!previous || control.revision > previous.control.revision) {
        store.put({ id: id(control), kind: CUSTOMER_USE_SCHEMA,
          realmId: control.realmId, storeId: control.storeId, customerId: control.customerId, control,
          acknowledgedHash: null, acknowledgedBindingHash: null });
        const metaId = `customer-workspace:${control.customerId}`, meta = await request(store.get(metaId));
        if (meta) store.put({ ...meta, customerUseRefreshRequired: true });
      }
    }
    context.assertCurrent(); await completion;
  } catch (error) { try { tx.abort(); } catch {} await completion.catch(() => {}); throw error; }
}

export async function pendingCustomerUseAcks(db, context, bindingHash) {
  const tx = db.transaction(STORE_NAMES.syncMeta, "readonly"), completion = done(tx);
  const rows = await request(tx.objectStore(STORE_NAMES.syncMeta).getAll()); await completion;
  const pending = rows.filter(row => !isLocalCustomerNoteUseControlRow(row)
    && row.kind === CUSTOMER_USE_SCHEMA && row.realmId === context.realmId && row.storeId === context.storeId
    && (row.acknowledgedHash !== row.control.authorityHash || row.acknowledgedBindingHash !== bindingHash)).map(({ control }) => ({
      schema: "customer-data-use-ack-v1", requestId: control.requestId, customerId: control.customerId, storeId: control.storeId,
      realmId: control.realmId, deviceId: context.deviceId, bindingHash, revision: control.revision, authorityHash: control.authorityHash,
    }));
  if (pending.length) context.assertCurrent();
  return pending;
}

export async function acknowledgeCustomerUseControls(db, submitted, acknowledgements, context) {
  if (!Array.isArray(acknowledgements)) fail("CUSTOMER_USE_ACK_INVALID");
  if (!acknowledgements.length) return;
  const tx = db.transaction(STORE_NAMES.syncMeta, "readwrite"), completion = done(tx); completion.catch(() => {});
  try {
    const store = tx.objectStore(STORE_NAMES.syncMeta);
    for (const received of acknowledgements) {
      const { receivedAt, ...ack } = received;
      if (!validCustomerUseAck(ack) || !Number.isFinite(Date.parse(receivedAt))
        || !submitted.some(sent => canonicalizeJson(sent) === canonicalizeJson(ack))) fail("CUSTOMER_USE_ACK_INVALID");
      const previous = await request(store.get(id(ack)));
      if (!previous || isLocalCustomerNoteUseControlRow(previous)
        || previous.control.revision !== ack.revision || previous.control.authorityHash !== ack.authorityHash)
        fail("CUSTOMER_USE_SUPERSEDED");
      context.assertCurrent(); store.put({ ...previous, acknowledgedHash: ack.authorityHash, acknowledgedBindingHash: ack.bindingHash, receivedAt });
    }
    context.assertCurrent(); await completion;
  } catch (error) { try { tx.abort(); } catch {} await completion.catch(() => {}); throw error; }
}

export async function assertCustomerUseWriteAllowed(tx, target) {
  const rows = await request(tx.objectStore(STORE_NAMES.syncMeta).getAll());
  const matched = activeCustomerUseTargets(customerUseControlRows(rows), target).find(item =>
    item.storeName === target.storeName && item.recordId === target.recordId
    && (target.field == null || item.field == null || item.field === target.field));
  if (matched) fail("CUSTOMER_USE_RESTRICTED", "활용 중단한 건강 기록입니다. 일반 상담·차팅에서 수정할 수 없습니다.");
}
