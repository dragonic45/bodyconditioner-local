import { STORE_NAMES as S } from "../domain/clinic.js";
import { buildCustomerDataRequestPreview, requireCustomerDataRequestDirector } from "../domain/customerDataRequestLedger.js";
import { createCustomerUseSelection, validateCustomerUseSelection, failCustomerUse as fail } from "../domain/customerDataUseControl.js";
import { hashHeadquartersCustomerValue as hash } from "../domain/headquartersCustomerScope.js";
import { requestToPromise as request, transactionDone } from "./clinicDb.js";
import { loadDeviceSyncState, DEVICE_SYNC_STATE_ID } from "./deviceSyncDb.js";

const schema = "customer-use-local-coordination-v1";
const keyFor = (storeId, customerId, requestId) => `customer-use-coordination:${JSON.stringify([storeId, customerId, requestId])}`;
const childId = (requestId, owner) => `use-part.${owner}.${hash({ requestId, owner }).slice(7)}`;
export const customerUsePcProfileBinding = profile => Object.fromEntries([
  "realmId", "deviceId", "transport", "profileChangedAt", "recoveryRegistrationId", "authorityInstanceId",
].map(key => [key, profile?.[key] ?? null]));
const current = context => {
  const actor = requireCustomerDataRequestDirector(context?.actor);
  if (!context.deviceId || typeof context.assertCurrent !== "function") fail("CUSTOMER_USE_AUTH_REQUIRED");
  const checked = context.assertCurrent();
  if (checked === false || checked?.then) fail("CUSTOMER_USE_AUTH_REQUIRED");
  return { ...requireCustomerDataRequestDirector(context.actor), deviceId: context.deviceId };
};
const fence = (context, identity) => { if (hash(current(context)) !== hash(identity)) fail("CUSTOMER_USE_CURRENT_CHANGED"); };
const belongs = (row, context) => {
  const identity = current(context);
  if (row.storeId !== identity.storeId || row.actorId !== identity.actorId || row.deviceId !== identity.deviceId
    || row.role !== identity.role) fail("CUSTOMER_USE_AUTH_REQUIRED");
};
function checked(row) {
  if (!row || row.schema !== schema || row.id !== keyFor(row.storeId, row.customerId, row.requestId)
    || row.fingerprint !== hash(row.body) || row.body.storeId !== row.storeId || row.body.customerId !== row.customerId
    || row.body.requestId !== row.requestId || row.body.actorId !== row.actorId || row.body.deviceId !== row.deviceId
    || row.body.role !== row.role || !Array.isArray(row.body.parts) || row.body.parts.length !== 2
    || !row.body.pcBinding || ["realmId", "deviceId", "transport", "profileChangedAt", "recoveryRegistrationId", "authorityInstanceId"]
      .some(key => !Object.hasOwn(row.body.pcBinding, key) || row.body.pcBinding[key] !== null && typeof row.body.pcBinding[key] !== "string")
    || row.body.parts.map(part => part.owner).join(",") !== "local,pc") fail("CUSTOMER_USE_STORAGE_INVALID");
  for (const part of row.body.parts) if (part.requestId !== childId(row.requestId, part.owner)
    || part.selection.requestId !== part.requestId || part.selection.customerId !== row.customerId
    || part.selection.storeId !== row.storeId || part.selection.requestedBy.actorId !== row.actorId
    || part.selection.deviceId !== row.deviceId || !["pending", "applied", "unverified"].includes(part.state)
    || part.selection.targets.some(target => (target.storeName === S.syncMeta) !== (part.owner === "local")))
    fail("CUSTOMER_USE_STORAGE_INVALID");
  return row;
}
async function run(db, context, work) {
  const identity = current(context), tx = db.transaction([S.syncMeta, S.syncState], "readwrite"), completion = transactionDone(tx);
  completion.catch(() => {});
  try {
    const profile = await request(tx.objectStore(S.syncState).get(DEVICE_SYNC_STATE_ID));
    const result = await work(tx.objectStore(S.syncMeta), identity, () => fence(context, identity), customerUsePcProfileBinding(profile));
    fence(context, identity); await completion; fence(context, identity); return result;
  } catch (error) { try { tx.abort(); } catch {} await completion.catch(() => {}); throw error; }
}

/** Only exact references/hashes and attribution are persisted; labels and raw
 * health/note bodies never enter this retry metadata. Each child owns authority. */
export async function prepareCustomerUseCoordination(db, input, context, original = null) {
  const identity = current(context), key = keyFor(identity.storeId, input.customerId, input.requestId);
  const pcBinding = customerUsePcProfileBinding(await loadDeviceSyncState(db));
  let candidate = null;
  if (original) {
    if (original.customerId !== input.customerId || original.storeId !== identity.storeId) fail("CUSTOMER_USE_SCOPE_INVALID");
    const parts = [];
    for (const owner of ["local", "pc"]) {
      const targets = original.targets.filter(target => (target.storeName === S.syncMeta) === (owner === "local"))
        .map(target => ({ ...target, label: null }));
      if (!targets.length) fail("CUSTOMER_USE_SCOPE_INVALID");
      const memoTargets = targets.filter(target => target.field).map(({ storeName, recordId, field, hash }) => ({ storeName, recordId, field, hash }));
      const scope = owner === "local" ? { kind: "selected", visitIds: [], chartSessionIds: [], memoTargets }
        : { ...original.scope, memoTargets };
      const preview = await buildCustomerDataRequestPreview({ customer: { id: input.customerId, storeId: identity.storeId },
        scope, targets, actor: context.actor, deviceId: identity.deviceId, now: context.now ?? new Date() });
      const requestId = childId(input.requestId, owner);
      parts.push({ owner, requestId, state: "pending", code: null,
        selection: await createCustomerUseSelection(preview, { actor: context.actor, deviceId: identity.deviceId, requestId }) });
    }
    const body = { requestId: input.requestId, customerId: input.customerId, storeId: identity.storeId,
      actorId: identity.actorId, role: identity.role, deviceId: identity.deviceId,
      originalTargetHash: original.targetHash, pcBinding, parts };
    candidate = { id: key, schema, requestId: input.requestId, customerId: input.customerId, storeId: identity.storeId,
      actorId: identity.actorId, role: identity.role, deviceId: identity.deviceId, body, fingerprint: hash(body) };
  }
  const row = await run(db, context, async (store, actor, assertCurrent, actualBinding) => {
    if (hash(actualBinding) !== hash(pcBinding)) fail("CUSTOMER_USE_PROFILE_CHANGED");
    const previous = await request(store.get(key));
    if (previous) {
      checked(previous); belongs(previous, context);
      if (hash(previous.body.pcBinding) !== hash(actualBinding)) fail("CUSTOMER_USE_PROFILE_CHANGED");
      if (candidate && previous.body.originalTargetHash !== candidate.body.originalTargetHash) fail("CUSTOMER_USE_REQUEST_REUSED");
      return previous;
    }
    if (!candidate) fail("CUSTOMER_USE_NOT_FOUND");
    checked(candidate); assertCurrent(); await request(store.add(candidate)); assertCurrent(); return candidate;
  });
  for (const part of row.body.parts) await validateCustomerUseSelection(part.selection);
  fence(context, identity); return structuredClone(row);
}

export async function recordCustomerUseCoordinationPart(db, row, owner, state, code, context) {
  return run(db, context, async (store, identity, assertCurrent, actualBinding) => {
    const previous = checked(await request(store.get(row.id))); belongs(previous, context);
    if (previous.body.originalTargetHash !== row.body.originalTargetHash) fail("CUSTOMER_USE_REQUEST_REUSED");
    if (hash(previous.body.pcBinding) !== hash(actualBinding)) fail("CUSTOMER_USE_PROFILE_CHANGED");
    const body = { ...previous.body, parts: previous.body.parts.map(part => part.owner === owner
      ? { ...part, state, code: code ?? null } : part) };
    const next = { ...previous, body, fingerprint: hash(body) }; checked(next);
    assertCurrent(); await request(store.put(next)); assertCurrent(); return next;
  });
}

export async function readPendingCustomerUseCoordinations(db, customerId, context) {
  return run(db, context, async (store, identity, assertCurrent, actualBinding) => {
    const rows = await request(store.getAll());
    return rows.filter(row => row.schema === schema && row.customerId === customerId && row.storeId === identity.storeId)
      .map(checked).filter(row => row.body.parts.some(part => part.state !== "applied"))
      .map(row => ({ requestId: row.requestId, profileChanged: hash(row.body.pcBinding) !== hash(actualBinding),
        retryAllowed: row.actorId === identity.actorId && row.role === identity.role
        && row.deviceId === identity.deviceId && hash(row.body.pcBinding) === hash(actualBinding),
        parts: row.body.parts.map(({ owner, requestId, state, code, selection }) => ({ owner, requestId, state, code,
          count: selection.targets.length })) }));
  });
}
