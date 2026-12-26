import { STORE_NAMES as S, createUuidV4 } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { CUSTOMER_DATA_REQUEST_SCHEMA, customerDataRequestMemoHashPayload,
  requireCustomerDataRequestDirector } from "../domain/customerDataRequestLedger.js";
import { CUSTOMER_USE_SCHEMA, CUSTOMER_USE_META_PREFIX, CUSTOMER_USE_KIND, createCustomerUseSelection,
  validateCustomerUseSelection, validCustomerUseExchange, validCustomerUseConfirmation,
  failCustomerUse as fail } from "../domain/customerDataUseControl.js";
import { isCustomerHeadquartersRequestMemoTarget as isTarget,
  isCustomerHeadquartersRequestRevision as isRevision } from "../domain/customerHeadquartersRequestDraft.js";
import { hashHeadquartersCustomerValue as hash, customerCopyId as validId,
  customerCopyStamp as validStamp } from "../domain/headquartersCustomerScope.js";
import { requestToPromise as request, transactionDone } from "./clinicDb.js";

export const LOCAL_CUSTOMER_NOTE_USE_OWNER = "local_customer_note";
export const LOCAL_CUSTOMER_NOTE_USE_SCHEMA = "customer-local-note-use-control-v1";
const eventKind = "customer-local-note-use-event-v1";
const controlId = (realmId, requestId) => `${CUSTOMER_USE_META_PREFIX}${realmId}:${requestId}`;
const eventId = (realmId, actionId) => `customer-local-note-use-event:${realmId}:${actionId}`;
const same = (left, right) => canonicalizeJson(left) === canonicalizeJson(right);
const realmFor = (db, storeId) => `local-note.${hash({ database: db.name, storeId }).slice(7)}`;

/** Separate local ownership; never an authenticated PC receipt or device ACK. */
export function isLocalCustomerNoteUseControlRow(row) {
  return row?.owner === LOCAL_CUSTOMER_NOTE_USE_OWNER && row.id?.startsWith(CUSTOMER_USE_META_PREFIX);
}

export function readLocalCustomerNoteUseControlRow(row) {
  if (!isLocalCustomerNoteUseControlRow(row)) return null;
  const c = row.control, selection = c?.selection, scope = { customerId: row.customerId, storeId: row.storeId };
  if (row.kind !== CUSTOMER_USE_SCHEMA || c?.schema !== LOCAL_CUSTOMER_NOTE_USE_SCHEMA
    || c.owner !== row.owner || c.authoritySource !== "local_database" || c.realmId !== row.realmId
    || !c.realmId?.startsWith("local-note.") || c.customerId !== row.customerId || c.storeId !== row.storeId
    || row.id !== controlId(c.realmId, c.requestId) || ![c.customerId, c.storeId, c.requestId, c.actorId, c.deviceId].every(validId)
    || !validStamp(c.createdAt) || !validStamp(c.updatedAt)
    || (c.state === "restricted" ? c.revision !== 1 || c.confirmation !== null
      : c.state !== "resumed" || c.revision !== 2 || !validCustomerUseConfirmation(c.confirmation))
    || selection?.kind !== CUSTOMER_USE_KIND || selection.requestId !== c.requestId
    || selection.customerId !== c.customerId || selection.storeId !== c.storeId
    || !selection.targets?.length || selection.targets.some(target => !isTarget(target, scope))
    || selection.targetHash !== hash({ version: 1, storeId: c.storeId, customerId: c.customerId,
      scope: selection.scope, targets: selection.targets })
    || selection.requestHash !== hash({ version: 1, requestId: c.requestId, schema: CUSTOMER_DATA_REQUEST_SCHEMA,
      kind: selection.kind, storeId: c.storeId, customerId: c.customerId, scope: selection.scope,
      targetHash: selection.targetHash, targets: selection.targets, actorId: selection.requestedBy?.actorId,
      deviceId: selection.deviceId ?? null })) fail("CUSTOMER_USE_STORAGE_INVALID");
  const { authorityHash, ...body } = c;
  if (authorityHash !== hash(body)) fail("CUSTOMER_USE_STORAGE_INVALID");
  return structuredClone(c);
}

function current(context) {
  const identity = requireCustomerDataRequestDirector(context?.actor);
  if (!validId(context.deviceId) || typeof context.assertCurrent !== "function") fail("CUSTOMER_USE_AUTH_REQUIRED");
  const result = context.assertCurrent();
  if (result === false || result?.then) fail("CUSTOMER_USE_AUTH_REQUIRED");
  return { ...requireCustomerDataRequestDirector(context.actor), deviceId: context.deviceId };
}
function fence(context, identity) {
  if (!same(current(context), identity)) fail("CUSTOMER_USE_CURRENT_CHANGED");
}
function noteRow(row, scope) {
  if (!isRevision(row, scope) || row.customerId !== scope.customerId || row.storeId !== scope.storeId
    || row.fingerprint !== hash(row.draft)
    || (row.draft.note === null ? !row.dataRequestRedactions?.some(marker => marker.storeName === S.syncMeta
      && marker.recordId === row.id && marker.field === "draft.note") : typeof row.draft.note !== "string"))
    fail("CUSTOMER_USE_TARGET_CHANGED");
  return row;
}
function noteHash(row) {
  return hash(customerDataRequestMemoHashPayload(S.syncMeta, row, "draft.note", { customerStoreId: row.storeId }));
}
function requireHead(control, input) {
  if (!control) fail("CUSTOMER_USE_NOT_FOUND");
  if (control.revision !== input.expectedRevision || control.authorityHash !== input.authorityHash)
    fail("CUSTOMER_USE_SUPERSEDED");
  return control;
}

/** Exact local memo primitive. The caller coordinates mixed PC/local requests;
 * this function never transmits, signs a PC authority or acknowledges a device.
 * Restrict accepts a current preview, or a separately hashed validated selection. */
export async function exchangeLocalCustomerNoteUseControl(db, input, context) {
  const identity = current(context);
  if (typeof db.name !== "string" || !db.name || input?.storeId != null && input.storeId !== identity.storeId)
    fail("CUSTOMER_USE_AUTH_REQUIRED");
  const checked = { ...input, storeId: identity.storeId };
  if (checked.action === "use-restrict") {
    if (checked.preview && checked.selection) fail("CUSTOMER_USE_SCOPE_INVALID");
    checked.selection = checked.preview
      ? await createCustomerUseSelection(checked.preview, { actor: context.actor, deviceId: identity.deviceId, requestId: checked.requestId })
      : await validateCustomerUseSelection(checked.selection);
    delete checked.preview;
    const s = checked.selection;
    if (s.requestedBy.actorId !== identity.actorId || s.requestedBy.role !== identity.role
      || s.requestedBy.storeId !== identity.storeId || s.deviceId !== identity.deviceId) fail("CUSTOMER_USE_AUTH_REQUIRED");
    if (s.targets.some(target => !isTarget(target, { customerId: checked.customerId, storeId: identity.storeId })))
      fail("CUSTOMER_USE_LOCAL_SCOPE_INVALID");
  }
  if (checked.action === "use-ack" || !validCustomerUseExchange(checked)) fail("CUSTOMER_USE_SCOPE_INVALID");
  fence(context, identity);
  const realmId = realmFor(db, identity.storeId), scope = { customerId: checked.customerId, storeId: identity.storeId };
  const time = new Date(context.now ?? Date.now()).toISOString();
  const tx = db.transaction([S.customers, S.syncMeta], "readwrite"), completion = transactionDone(tx);
  completion.catch(() => {});
  try {
    const customer = await request(tx.objectStore(S.customers).get(scope.customerId));
    if (!customer || customer.deletedAt || customer.storeId !== scope.storeId) fail("CUSTOMER_USE_NOT_FOUND");
    const store = tx.objectStore(S.syncMeta), key = controlId(realmId, checked.requestId);
    const stored = await request(store.get(key));
    if (stored && !isLocalCustomerNoteUseControlRow(stored)) fail("CUSTOMER_USE_STORAGE_INVALID");
    let control = stored ? readLocalCustomerNoteUseControlRow(stored) : null;
    if (control && (control.customerId !== scope.customerId || control.storeId !== scope.storeId)) fail("CUSTOMER_USE_NOT_FOUND");
    let records, auditId;
    const writeControl = async next => {
      fence(context, identity);
      await request(store.put({ id: key, kind: CUSTOMER_USE_SCHEMA, owner: LOCAL_CUSTOMER_NOTE_USE_OWNER,
        realmId, ...scope, control: next }));
      fence(context, identity);
      control = next;
    };
    const addEvent = async (actionId, event) => {
      fence(context, identity);
      await request(store.add({ id: eventId(realmId, actionId), kind: eventKind, owner: LOCAL_CUSTOMER_NOTE_USE_OWNER,
        authoritySource: "local_database", realmId, ...scope, requestId: checked.requestId,
        actor: identity, occurredAt: time, ...event }));
      fence(context, identity);
    };
    if (checked.action === "use-restrict") {
      if (control) {
        if (!same(control.selection, checked.selection)) fail("CUSTOMER_USE_REQUEST_REUSED");
      } else {
        for (const target of checked.selection.targets) {
          const source = noteRow(await request(store.get(target.recordId)), scope);
          if (source.draft.note === null || source.draft.revision !== target.revision || noteHash(source) !== target.hash)
            fail("CUSTOMER_USE_TARGET_CHANGED");
        }
        const body = { schema: LOCAL_CUSTOMER_NOTE_USE_SCHEMA, owner: LOCAL_CUSTOMER_NOTE_USE_OWNER,
          authoritySource: "local_database", realmId, ...scope, requestId: checked.requestId,
          selection: checked.selection, revision: 1, state: "restricted", actorId: identity.actorId,
          deviceId: identity.deviceId, createdAt: time, updatedAt: time, confirmation: null };
        await writeControl({ ...body, authorityHash: hash(body) });
        await addEvent(`restrict.${checked.requestId}`, { action: "restrict", revision: 1,
          targetHash: checked.selection.targetHash, authorityHash: control.authorityHash });
      }
    } else if (checked.action === "use-resume") {
      const previous = await request(store.get(eventId(realmId, `resume.${checked.actionId}`)));
      const fingerprint = hash({ input: checked, actor: identity });
      if (previous) {
        if (previous.kind !== eventKind || previous.customerId !== scope.customerId || previous.storeId !== scope.storeId
          || previous.requestId !== checked.requestId || previous.fingerprint !== fingerprint) fail("CUSTOMER_USE_REQUEST_REUSED");
      } else {
        requireHead(control, checked);
        if (control.state !== "restricted" || Date.parse(checked.confirmation.confirmedAt) < Date.parse(control.createdAt)
          || Date.parse(checked.confirmation.confirmedAt) > Date.parse(time) + 300_000) fail("CUSTOMER_USE_CONFIRMATION_REQUIRED");
        const { authorityHash: oldHash, ...body } = control;
        Object.assign(body, { state: "resumed", revision: 2, updatedAt: time, actorId: identity.actorId,
          deviceId: identity.deviceId, confirmation: structuredClone(checked.confirmation) });
        await writeControl({ ...body, authorityHash: hash(body) });
        await addEvent(`resume.${checked.actionId}`, { action: "resume", revision: 2, confirmation: body.confirmation,
          authorityHash: control.authorityHash, fingerprint });
      }
    } else if (checked.action === "use-review") {
      requireHead(control, checked);
      if (control.state !== "restricted") fail("CUSTOMER_USE_NOT_RESTRICTED");
      records = [];
      for (const target of control.selection.targets) {
        const source = noteRow(await request(store.get(target.recordId)), scope);
        if (source.draft.note !== null && (source.draft.revision !== target.revision || noteHash(source) !== target.hash))
          fail("CUSTOMER_USE_TARGET_CHANGED");
        records.push({ target: { storeName: target.storeName, recordId: target.recordId, field: target.field },
          record: source.draft.note === null ? null : { id: source.id, "draft.note": source.draft.note },
          noteState: source.draft.note === null ? "redacted" : "restricted" });
      }
      auditId = createUuidV4();
      await addEvent(`review.${auditId}`, { action: "review", revision: control.revision,
        purpose: checked.purpose, authorityHash: control.authorityHash, targetHash: control.selection.targetHash, auditId });
    }
    const rows = await request(store.getAll());
    const controls = rows.filter(row => isLocalCustomerNoteUseControlRow(row)
      && row.realmId === realmId && row.customerId === scope.customerId && row.storeId === scope.storeId)
      .map(readLocalCustomerNoteUseControlRow).sort((a, b) => a.requestId.localeCompare(b.requestId));
    fence(context, identity); await completion; fence(context, identity);
    return { contractVersion: 1, authoritySource: "local_database", localOnly: true,
      realmId, ...scope, requestId: checked.requestId, controls, devices: [], acknowledgements: [],
      ...(records ? { records, auditId } : {}) };
  } catch (error) {
    try { tx.abort(); } catch {}
    await completion.catch(() => {}); throw error;
  }
}
