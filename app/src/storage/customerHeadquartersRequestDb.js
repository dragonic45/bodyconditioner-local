import { STORE_NAMES as S, createUuidV4 } from "../domain/clinic.js";
import { requireCustomerDataRequestDirector } from "../domain/customerDataRequestLedger.js";
import { customerCopyId as id, customerCopyExact as exact, hashHeadquartersCustomerValue as hash,
  customerCopyStamp as stamp } from "../domain/headquartersCustomerScope.js";
import { CUSTOMER_HEADQUARTERS_REQUEST_DRAFT_SCHEMA as schema, customerHeadquartersRequestDraftKey as keyFor,
  normalizeCustomerHeadquartersRequestDraftInput as normalize, customerHeadquartersRequestDraftFail as fail } from "../domain/customerHeadquartersRequestDraft.js";
import { requestToPromise as req, transactionDone } from "./clinicDb.js";
import { CUSTOMER_USE_SCHEMA } from "../domain/customerDataUseControl.js";
import { DEVICE_SYNC_STATE_ID } from "./deviceSyncDb.js";
import { assertCustomerDataRequestWriteAllowed } from "./customerDataRequestWriteGuard.js";
import { assertCustomerUseWriteAllowed } from "./customerDataUseControlDb.js";

const stores = [S.customers, S.syncMeta, S.syncState];
const revisionKey = (key, revision) => `${key}:revision:${revision}`;
const receiptKey = (key, intentId) => `${key}:intent:${JSON.stringify(intentId)}`;
const check = context => {
  requireCustomerDataRequestDirector(context?.actor);
  if (typeof context.assertCurrent !== "function") fail("CUSTOMER_HQ_REQUEST_CURRENT_REQUIRED");
  const value = context.assertCurrent();
  if (value === false || value?.then) fail("CUSTOMER_HQ_REQUEST_CURRENT_REQUIRED");
  return requireCustomerDataRequestDirector(context.actor);
};
const fence = (context, identity) => {
  if (hash(check(context)) !== hash(identity)) fail("CUSTOMER_HQ_REQUEST_CURRENT_CHANGED");
};
const draftKeys = ["id", "revision", "state", "customerId", "storeId", "note", "purposes", "episodeIds", "visitIds",
  "independentChartIds", "dataCategories", "trigger", "modelFingerprint", "intentId", "savedBy", "savedAt", "selectedRecordRefs"];
async function assertDraftSourcesAllowed(storeTx, draft) {
  for (const ref of draft.selectedRecordRefs) await assertCustomerDataRequestWriteAllowed(storeTx, { ...ref,
    customerId: draft.customerId, storeId: draft.storeId, baseRevision: ref.revision });
}
async function publicDraft(tx, key, draft) {
  if (!draft) return null;
  const display = { ...draft, episodeIds: [], visitIds: [], independentChartIds: [], dataCategories: [], selectedRecordRefs: [],
    contentMode: "message_only", sourceSelectionDeferred: draft.selectedRecordRefs.length > 0 };
  if (draft.note === null) return { ...display, noteState: "redacted" };
  try {
    await assertCustomerUseWriteAllowed(tx, { storeName: S.syncMeta, recordId: revisionKey(key, draft.revision),
      customerId: draft.customerId, storeId: draft.storeId, field: "draft.note" });
    await assertDraftSourcesAllowed(tx, draft);
    return { ...display, noteState: "current" };
  } catch (error) {
    if (!["CUSTOMER_USE_RESTRICTED", "CUSTOMER_DATA_REQUEST_CLEANUP_STALE_WRITE"].includes(error.code)) throw error;
    return { ...display, note: null, noteState: error.code === "CUSTOMER_USE_RESTRICTED" ? "restricted" : "source_redacted" };
  }
}
/** INTERNAL ordinary-read projection for the existing memo candidate owner.
 * It returns only a state; restricted or old source bodies stay private. */
export async function readInternalCustomerHeadquartersRequestNoteStateInTransaction(tx, row) {
  const key = keyFor(row.storeId, row.customerId);
  const draft = validateVersion(row, key, { customerId: row.customerId, storeId: row.storeId,
    draftId: row.draft?.id, revision: row.draft?.revision });
  return (await publicDraft(tx, key, draft)).noteState;
}

function validateHead(head, key, customerId, storeId) {
  if (head && (!exact(head, ["id", "schema", "customerId", "storeId", "draftId", "revision"])
    || head.id !== key || head.schema !== schema || head.customerId !== customerId || head.storeId !== storeId
    || !id(head.draftId) || !Number.isSafeInteger(head.revision) || head.revision < 1)) fail("CUSTOMER_HQ_REQUEST_STORAGE_INVALID");
}
function validateVersion(row, key, head) {
  const allowedKeys = ["id", "schema", "kind", "customerId", "storeId", "draft", "fingerprint",
    ...["dataRequestRedactions", "updatedAt", "dataRequestLocalCleanup"].filter(name => Object.hasOwn(row ?? {}, name))];
  if (!exact(row, allowedKeys) || !exact(row.draft, draftKeys)
    || row.id !== revisionKey(key, head.revision) || row.schema !== schema || row.kind !== "revision"
    || row.draft?.id !== head.draftId || row.draft.revision !== head.revision || row.draft.state !== "local_draft"
    || row.customerId !== head.customerId || row.storeId !== head.storeId
    || row.draft.customerId !== head.customerId || row.draft.storeId !== head.storeId
    || row.fingerprint !== hash(row.draft)) fail("CUSTOMER_HQ_REQUEST_STORAGE_INVALID");
  const { draft } = row;
  normalize({ customerId: draft.customerId, storeId: draft.storeId, expectedRevision: draft.revision - 1,
    modelFingerprint: draft.modelFingerprint, intentId: draft.intentId, note: draft.note === null ? "정리된 메모" : draft.note, purposes: draft.purposes,
    episodeIds: draft.episodeIds, visitIds: draft.visitIds, independentChartIds: draft.independentChartIds,
    dataCategories: draft.dataCategories, trigger: draft.trigger }, { readLegacy: true });
  if (!stamp(draft.savedAt) || !exact(draft.savedBy, ["actorId", "role", "storeId", "authGrantId", "authorizationSource"])
    || !id(draft.savedBy.actorId) || draft.savedBy.storeId !== head.storeId) fail("CUSTOMER_HQ_REQUEST_STORAGE_INVALID");
  if (!Array.isArray(draft.selectedRecordRefs) || draft.selectedRecordRefs.some(ref => !exact(ref, ["storeName", "recordId", "field", "revision"])
    || ![S.visits, S.careEpisodes, S.careRecords, S.chartSessions, S.intakes, S.returnCheckIns].includes(ref.storeName)
    || !id(ref.recordId) || (ref.storeName === S.careEpisodes ? !["goals", "bodyAreas"].includes(ref.field) : ref.field !== null)
    || ref.revision !== null && (!Number.isSafeInteger(ref.revision) || ref.revision < 0))) fail("CUSTOMER_HQ_REQUEST_STORAGE_INVALID");
  if (draft.note === null && !row.dataRequestRedactions?.some(marker => marker.storeName === S.syncMeta && marker.recordId === row.id && marker.field === "draft.note"))
    fail("CUSTOMER_HQ_REQUEST_STORAGE_INVALID");
  return draft;
}

async function run(db, customerId, context, mode, work) {
  if (!id(customerId)) fail("CUSTOMER_HQ_REQUEST_INPUT_INVALID");
  const identity = check(context), now = new Date(context.now ?? Date.now()).toISOString();
  const tx = db.transaction(stores, mode), done = transactionDone(tx); done.catch(() => {});
  try {
    const customer = await req(tx.objectStore(S.customers).get(customerId));
    if (!customer || customer.deletedAt || customer.storeId !== identity.storeId) fail("HQ_CUSTOMER_SOURCE_CUSTOMER_NOT_FOUND");
    const rows = await req(tx.objectStore(S.syncMeta).getAll());
    const controls = rows.filter(row => [CUSTOMER_USE_SCHEMA, "customer-data-request-local-cleanup"].includes(row?.kind)
      && (row.customerId ?? row.summary?.customerId) === customerId && (row.storeId ?? row.summary?.storeId) === identity.storeId);
    const deviceSyncState = await req(tx.objectStore(S.syncState).get(DEVICE_SYNC_STATE_ID));
    // An inquiry does not inspect or bind chart/intake/retention bodies. Only
    // customer identity and current protection/profile changes fence its save.
    const identityCustomer = { id: customer.id, storeId: customer.storeId, name: customer.name ?? "" };
    const modelFingerprint = hash({ customer: identityCustomer, controls, deviceSyncState: deviceSyncState ?? null });
    const store = tx.objectStore(S.syncMeta), key = keyFor(identity.storeId, customerId);
    const head = await req(store.get(key)); validateHead(head, key, customerId, identity.storeId);
    const draft = head ? validateVersion(await req(store.get(revisionKey(key, head.revision))), key, head) : null;
    fence(context, identity);
    const result = await work({ tx, customer: identityCustomer, controls, modelFingerprint, store, key, head, draft, identity, now });
    fence(context, identity); await done; fence(context, identity); return result;
  } catch (error) {
    try { tx.abort(); } catch { /* Completed or already aborted. */ }
    await done.catch(() => {}); throw error;
  }
}

/** Manager-only local preparation. Never returns a source health body or HQ authority. */
export async function loadCustomerHeadquartersRequestWorkspace(db, { customerId } = {}, context = {}) {
  return run(db, customerId, context, "readonly", async ({ tx, key, customer, controls, modelFingerprint, draft }) => {
    return { state: "local_draft", contentMode: "message_only", customer, modelFingerprint,
      episodes: [], visits: [], independentCharts: [],
      draft: await publicDraft(tx, key, draft), savedRevision: draft?.revision ?? 0, sourceChanged: Boolean(draft && draft.modelFingerprint !== modelFingerprint),
      restrictionsPresent: controls.some(row => row.control?.state === "restricted"
        || row.kind === "customer-data-request-local-cleanup" && row.state !== "completed") };
  });
}

/** Writes only syncMeta. Each revision and intent receipt is add-only. No queue or send.
 * Exact note cleanup/use restrictions are preserved. Historical source refs
 * remain local protection metadata only; no new source selection is accepted. */
export async function saveCustomerHeadquartersRequestDraft(db, input, context = {}) {
  const normalized = normalize(input);
  return run(db, normalized.customerId, context, "readwrite", async ({ tx, modelFingerprint, store, key, head, draft: previous, identity, now }) => {
    if (normalized.storeId !== identity.storeId) fail("CUSTOMER_HQ_REQUEST_RELATION_MISMATCH");
    const intentFingerprint = hash({ ...normalized, actor: identity });
    const receiptId = receiptKey(key, normalized.intentId), receipt = await req(store.get(receiptId));
    if (receipt) {
      if (!exact(receipt, ["id", "schema", "kind", "customerId", "storeId", "draftId", "revision", "intentFingerprint"])
        || receipt.id !== receiptId || receipt.schema !== schema || receipt.kind !== "intent_receipt"
        || receipt.customerId !== normalized.customerId || receipt.storeId !== identity.storeId)
        fail("CUSTOMER_HQ_REQUEST_STORAGE_INVALID");
      if (receipt.intentFingerprint !== intentFingerprint) fail("CUSTOMER_HQ_REQUEST_INTENT_REUSED");
      const replayHead = { customerId: receipt.customerId, storeId: receipt.storeId, draftId: receipt.draftId, revision: receipt.revision };
      const draft = validateVersion(await req(store.get(revisionKey(key, receipt.revision))), key, replayHead);
      return { state: "local_draft", draft: await publicDraft(tx, key, draft), revision: draft.revision, duplicate: true };
    }
    if (normalized.expectedRevision !== (head?.revision ?? 0)) fail("CUSTOMER_HQ_REQUEST_REVISION_CONFLICT");
    if (normalized.modelFingerprint !== modelFingerprint) fail("CUSTOMER_HQ_REQUEST_SOURCE_CHANGED");
    if (previous) {
      await assertCustomerUseWriteAllowed(tx, { storeName: S.syncMeta, recordId: revisionKey(key, previous.revision),
        customerId: normalized.customerId, storeId: identity.storeId, field: "draft.note" });
      await assertDraftSourcesAllowed(tx, previous);
    }
    const draft = { id: head?.draftId ?? createUuidV4(), revision: (head?.revision ?? 0) + 1, state: "local_draft",
      customerId: normalized.customerId, storeId: identity.storeId, note: normalized.note, purposes: normalized.purposes,
      episodeIds: normalized.episodeIds, visitIds: normalized.visitIds, independentChartIds: normalized.independentChartIds,
      dataCategories: normalized.dataCategories, trigger: normalized.trigger, modelFingerprint,
      intentId: normalized.intentId, savedBy: identity, savedAt: now, selectedRecordRefs: structuredClone(previous?.selectedRecordRefs ?? []) };
    await assertDraftSourcesAllowed(tx, draft);
    await req(store.add({ id: revisionKey(key, draft.revision), schema, kind: "revision", customerId: draft.customerId,
      storeId: draft.storeId, draft, fingerprint: hash(draft) }));
    fence(context, identity);
    await req(store.add({ id: receiptId, schema, kind: "intent_receipt", customerId: normalized.customerId, storeId: identity.storeId,
      draftId: draft.id, revision: draft.revision, intentFingerprint }));
    fence(context, identity);
    await req(store.put({ id: key, schema, customerId: normalized.customerId, storeId: identity.storeId,
      draftId: draft.id, revision: draft.revision }));
    return { state: "local_draft", draft: await publicDraft(tx, key, draft), revision: draft.revision, duplicate: false };
  });
}
