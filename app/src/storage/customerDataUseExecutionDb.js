import { createCustomerUseSelection, failCustomerUse } from "../domain/customerDataUseControl.js";
import { requireCustomerDataRequestDirector } from "../domain/customerDataRequestLedger.js";
import { hashHeadquartersCustomerValue as hash } from "../domain/headquartersCustomerScope.js";
import { isStoreManagerActor } from "../domain/masterStoreAccess.js";
import { loadDeviceSyncState } from "./deviceSyncDb.js";
import { applyCustomerUseControls, pendingCustomerUseAcks, acknowledgeCustomerUseControls, readCustomerUseControls } from "./customerDataUseControlDb.js";
import { exchangeLocalCustomerNoteUseControl } from "./customerDataUseControlLocalNoteDb.js";
import { prepareCustomerUseCoordination, recordCustomerUseCoordinationPart,
  readPendingCustomerUseCoordinations, customerUsePcProfileBinding } from "./customerDataUseCoordinationDb.js";

async function exchangePc(db, input, context, exchange, expectedBinding = null) {
  const profile = await loadDeviceSyncState(db);
  context.assertCurrent();
  if (expectedBinding && hash(customerUsePcProfileBinding(profile)) !== hash(expectedBinding))
    failCustomerUse("CUSTOMER_USE_PROFILE_CHANGED");
  if (!isStoreManagerActor(context.actor) || !profile?.realmId || profile.deviceId !== context.deviceId)
    failCustomerUse("CUSTOMER_USE_AUTH_REQUIRED");
  const request = { ...input, storeId: context.actor.storeId };
  if (request.action === "use-restrict" && !request.selection) {
    request.selection = await createCustomerUseSelection(request.preview, { actor: context.actor, deviceId: context.deviceId, requestId: request.requestId });
    delete request.preview;
  }
  const bound = { realmId: profile.realmId, storeId: context.actor.storeId, deviceId: context.deviceId,
    customerId: input.customerId, expectedSyncProfile: profile, assertCurrent: context.assertCurrent };
  let data = await exchange(request, { expectedSyncProfile: profile }); context.assertCurrent();
  if (data.customerId !== input.customerId || data.storeId !== context.actor.storeId || data.realmId !== profile.realmId)
    failCustomerUse("CUSTOMER_USE_RECEIPT_INVALID");
  await applyCustomerUseControls(db, data.controls, bound);
  const acks = await pendingCustomerUseAcks(db, bound, data.bindingHash);
  for (const ack of acks.filter(value => value.customerId === input.customerId)) {
    const response = await exchange({ action: "use-ack", requestId: ack.requestId, customerId: ack.customerId,
      storeId: ack.storeId, acknowledgement: ack }, { expectedSyncProfile: profile });
    context.assertCurrent();
    if (response.customerId !== input.customerId || response.storeId !== context.actor.storeId || response.realmId !== profile.realmId)
      failCustomerUse("CUSTOMER_USE_RECEIPT_INVALID");
    await acknowledgeCustomerUseControls(db, [ack], response.acknowledgements, bound);
    data = { ...response, ...(data.records ? { records: data.records } : {}) };
  }
  return data;
}

const localControl = control => control.owner === "local_customer_note";
const errorCode = error => /^[A-Z0-9_]{1,100}$/.test(error?.code ?? "") ? error.code : "CUSTOMER_USE_UNCONFIRMED";

/** Local-only work does not depend on hub connectivity. Mixed requests retain
 * exact child selections for retry; the children keep separate authorities. */
export async function exchangeCustomerUseControl(db, input, context, { exchange, refresh }) {
  const actor = requireCustomerDataRequestDirector(context?.actor), deviceId = context.deviceId;
  const assertCurrent = () => {
    const checked = context.assertCurrent?.();
    if (typeof context.assertCurrent !== "function" || checked === false || checked?.then
      || hash(requireCustomerDataRequestDirector(context.actor)) !== hash(actor) || context.deviceId !== deviceId)
      failCustomerUse("CUSTOMER_USE_CURRENT_CHANGED");
  };
  assertCurrent();
  if (input.storeId != null && input.storeId !== actor.storeId || input.owner != null && !["local", "pc"].includes(input.owner))
    failCustomerUse("CUSTOMER_USE_AUTH_REQUIRED");
  const { owner, ...request } = input;
  const bound = { ...context, assertCurrent };
  const localList = () => exchangeLocalCustomerNoteUseControl(db,
    { action: "use-list", requestId: "use-status", customerId: input.customerId }, bound);
  const storedPc = async () => (await readCustomerUseControls(db)).filter(control => !localControl(control)
    && control.customerId === input.customerId && control.storeId === actor.storeId);
  const finish = async (data, { localOnly, pcState, parts = [] }) => {
    assertCurrent();
    return { ...data, localOnly, pcState, parts,
      pendingRequests: await readPendingCustomerUseCoordinations(db, input.customerId, bound) };
  };
  const local = async value => {
    const data = await exchangeLocalCustomerNoteUseControl(db, value, bound);
    return finish({ ...data, controls: [...data.controls, ...await storedPc()] }, { localOnly: true, pcState: "unverified" });
  };
  const pc = async value => {
    const data = await exchangePc(db, value, bound, exchange), notes = await localList();
    return finish({ ...data, controls: [...data.controls, ...notes.controls] }, { localOnly: false, pcState: "confirmed" });
  };
  try {
    if (request.action === "use-list") {
      if (owner === "local") return await local(request);
      if (owner === "pc") return await pc(request);
      const notes = await localList();
      try { return await pc(request); }
      catch (error) {
        assertCurrent();
        return finish({ ...notes, requestId: input.requestId, controls: [...notes.controls, ...await storedPc()] },
          { localOnly: true, pcState: "unverified", parts: [{ owner: "pc", state: "unverified", code: errorCode(error) }] });
      }
    }
    if (request.action === "use-restrict") {
      let original = null;
      if (request.preview) {
        original = await createCustomerUseSelection(request.preview, { actor: context.actor, deviceId, requestId: request.requestId });
        assertCurrent();
        if (original.customerId !== request.customerId) failCustomerUse("CUSTOMER_USE_SCOPE_INVALID");
        const targets = original.targets;
        if (targets.every(target => target.storeName === "syncMeta")) return await local(request);
        if (targets.every(target => target.storeName !== "syncMeta")) return await pc(request);
      }
      let row = await prepareCustomerUseCoordination(db, request, bound, original);
      const parts = [];
      let pcResult = null;
      for (const part of row.body.parts) {
        assertCurrent();
        if (part.state === "applied") { parts.push({ owner: part.owner, requestId: part.requestId, state: "applied" }); continue; }
        try {
          const child = { action: "use-restrict", requestId: part.requestId, customerId: input.customerId, selection: part.selection };
          if (part.owner === "local") await exchangeLocalCustomerNoteUseControl(db, child, bound);
          else pcResult = await exchangePc(db, child, bound, exchange, row.body.pcBinding);
          assertCurrent();
          row = await recordCustomerUseCoordinationPart(db, row, part.owner, "applied", null, bound);
          parts.push({ owner: part.owner, requestId: part.requestId, state: "applied" });
        } catch (error) {
          assertCurrent();
          row = await recordCustomerUseCoordinationPart(db, row, part.owner, "unverified", errorCode(error), bound);
          parts.push({ owner: part.owner, requestId: part.requestId, state: "unverified", code: errorCode(error) });
        }
      }
      const notes = await localList(), controls = [...notes.controls, ...await storedPc()];
      return await finish({ ...notes, requestId: input.requestId, authoritySource: "separate_owners", controls,
        devices: pcResult?.devices ?? [], acknowledgements: pcResult?.acknowledgements ?? [] },
        { localOnly: false, pcState: pcResult ? "confirmed" : "unverified", parts });
    }
    const notes = await localList();
    if (owner === "local" || owner !== "pc" && notes.controls.some(control => control.requestId === request.requestId))
      return await local(request);
    return await pc(request);
  } finally {
    // A transport failure may follow a committed change. Refresh projections
    // even when only one owner completed; never restore ordinary raw reads.
    await refresh();
  }
}
