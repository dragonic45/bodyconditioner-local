import { getStaffWorkRole } from "../domain/masterStoreAccess.js";
import { STORE_NAMES as S } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { directoryId } from "../domain/headquartersDirectory.js";
import { documentError as fail, validateDocumentPublication } from "../domain/headquartersDocuments.js";
import { validateScheduledNoticePreviewList, validateScheduledNoticePreviewGet } from "../domain/scheduledNoticePreview.js";
import { businessBinding, businessOwnership, businessCacheId, businessRowVisible, requireBusinessBinding, requireBusinessRow,
  validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const deviceKnown = value => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
function access(context) {
  assertBusinessActor(context); context.assertCurrent?.();
  const central = context.centralBusiness;
  if (context.deviceKind !== "desktop_client" || !deviceKnown(context.deviceId) || !deviceKnown(context.nativeDeviceId)
    || !businessBinding(context) || getStaffWorkRole(context.actor) !== "director" || central.role !== "director"
    || !directoryId(central.storeId) || !central.storeIds.includes(central.storeId)
    || central.sourceStoreId !== context.actor.storeId) fail("HQ_FORBIDDEN");
}
async function run(db, context, mode, work) {
  access(context);
  const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
  try {
    const result = await work(tx.objectStore(S.businessOperations)); context.assertCurrent?.();
    await done; context.assertCurrent?.(); return result;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
const idFor = (context, scheduleId) => businessCacheId("scheduled-notice-copy", context,
  context.nativeDeviceId, context.deviceId, context.centralBusiness.storeId, scheduleId);
const own = (row, context) => row.kind === "scheduled-notice-copy" && businessRowVisible(row, context)
  && row.deviceId === context.deviceId && row.nativeDeviceId === context.nativeDeviceId
  && row.sourceStoreId === context.centralBusiness.storeId && row.localSourceStoreId === context.actor.storeId;
const rowsFor = (db, context) => run(db, context, "readonly", store => requestToPromise(store.index("storeId").getAll(context.actor.storeId)));
const immutableSummary = ({ previewAvailable, ...value }) => value;
const expectedScope = context => ({ organizationId: businessBinding(context).organizationId,
  storeId: context.centralBusiness.storeId, sourceStoreId: context.actor.storeId });

// These are preparations, not publications, deliveries or a person's reading.
// A full scan includes cancelled/held rows; absence from one page is not a
// cancellation. Failed pages retain committed copies and the caller's cursor.
export async function receiveScheduledNotices(db, { binding, afterId = null }, context, exchange) {
  requireBusinessBinding(binding, context); access(context);
  const storeId = context.centralBusiness.storeId;
  const page = await exchange({ action: "documents.schedulePreviewList", storeId, afterId }); context.assertCurrent?.();
  validateScheduledNoticePreviewList(page, expectedScope(context)); validateBusinessScope(page.scope, context, storeId);
  let after = afterId ?? "";
  for (const summary of page.items) {
    if (summary.scheduleId <= after) fail("HQ_SCHEDULE_RESPONSE_INVALID");
    after = summary.scheduleId;
  }
  if (page.nextAfterId !== null && (page.items.length !== 25 || page.nextAfterId !== after)) fail("HQ_SCHEDULE_RESPONSE_INVALID");
  for (const summary of page.items) {
    const id = idFor(context, summary.scheduleId);
    const old = await run(db, context, "readonly", store => requestToPromise(store.get(id)));
    if (old) {
      requireBusinessRow(old, context);
      if (!own(old, context)) fail("HQ_BUSINESS_SCOPE_CHANGED");
      if (old.summary.revision > summary.revision || old.checkedAt > page.checkedAt) fail("HQ_SCHEDULE_PREVIEW_STALE");
      if (old.summary.revision === summary.revision && !same(immutableSummary(old.summary), immutableSummary(summary))) fail("HQ_SCHEDULE_RESPONSE_INVALID");
    }
    let copy = old?.copy ?? null, available = summary.previewAvailable;
    if (available && summary.state === "scheduled" && copy?.scheduleHash !== summary.scheduleHash) {
      try {
        copy = await exchange({ action: "documents.schedulePreviewGet", storeId, scheduleId: summary.scheduleId }); context.assertCurrent?.();
        await validateScheduledNoticePreviewGet(copy, expectedScope(context)); context.assertCurrent?.();
        validateBusinessScope(copy.scope, context, storeId);
        if (copy.schedule.scheduleId !== summary.scheduleId || copy.schedule.revision !== summary.revision
          || copy.schedule.state !== "scheduled" || copy.schedule.publishAt !== summary.publishAt
          || copy.schedule.document.id !== summary.documentId || copy.schedule.document.revision !== summary.documentRevision
          || copy.documentHash !== summary.documentHash || copy.scheduleHash !== summary.scheduleHash || copy.checkedAt < page.checkedAt) fail("HQ_SCHEDULE_RESPONSE_INVALID");
      } catch (error) {
        context.assertCurrent?.();
        if (error.code !== "HQ_SCHEDULE_PREVIEW_UNAVAILABLE") throw error;
        available = false; copy = old?.copy ?? null;
      }
    }
    await run(db, context, "readwrite", async store => {
      const current = await requestToPromise(store.get(id));
      // A slower poll cannot undo a newer cancellation or account transition.
      if (!same(current ?? null, old ?? null)) fail("HQ_SCHEDULE_PREVIEW_STALE");
      store.put({ id, kind: "scheduled-notice-copy", storeId: context.actor.storeId,
        sourceStoreId: storeId, localSourceStoreId: context.actor.storeId, ...businessOwnership(context),
        deviceId: context.deviceId, nativeDeviceId: context.nativeDeviceId,
        scope: structuredClone(page.scope), summary: structuredClone(summary), available,
        checkedAt: page.checkedAt, copy: copy ? structuredClone(copy) : null });
    });
  }
  const rows = (await rowsFor(db, context)).filter(row => own(row, context));
  return { available: true, storedCount: rows.filter(row => row.copy).length, pendingCount: 0,
    checkedAt: page.checkedAt, nextAfterId: page.nextAfterId };
}

// Caller obtains the scope from the CURRENT native PIN grant + last applied
// directory authority, without contacting headquarters or requiring login.
export async function loadScheduledNoticeCopies(db, context, { now = Date.now() } = {}) {
  access(context);
  if (!Number.isFinite(now)) fail("HQ_SCHEDULE_TIME_INVALID");
  const rows = await rowsFor(db, context), items = [], future = [];
  const publications = rows.filter(row => row.kind === "document-copy" && businessRowVisible(row, context)
    && row.sourceStoreId === context.centralBusiness.storeId && row.publication?.document.category === "notice");
  for (const row of rows.filter(value => own(value, context))) {
    const { summary, copy } = row;
    validateScheduledNoticePreviewList({ scope: row.scope, checkedAt: row.checkedAt, items: [summary], nextAfterId: null }, expectedScope(context));
    const preparing = summary.state === "scheduled" && row.available && summary.previewAvailable;
    // A published status is not proof that the ordinary document downloader
    // saved the original. The same guarded reader also opens its stored publication.
    const publishedFallback = summary.state === "published";
    if (!copy || !preparing && !publishedFallback) continue;
    await validateScheduledNoticePreviewGet(copy, expectedScope(context)); context.assertCurrent?.();
    if (copy.documentHash !== summary.documentHash || copy.schedule.scheduleId !== summary.scheduleId
      || copy.schedule.document.id !== summary.documentId || copy.schedule.document.revision !== summary.documentRevision
      || copy.schedule.publishAt !== summary.publishAt
      || preparing && (copy.scheduleHash !== summary.scheduleHash || copy.schedule.revision !== summary.revision)
      || publishedFallback && copy.schedule.revision >= summary.revision) fail("HQ_SCHEDULE_RESPONSE_INVALID");
    let publication = null, superseded = false;
    for (const stored of publications.filter(value => value.publication.document.id === summary.documentId
      && value.publication.document.revision >= summary.documentRevision)) {
      await validateDocumentPublication(stored.publication); context.assertCurrent?.();
      if (stored.publication.document.revision > summary.documentRevision) { superseded = true; continue; }
      if (stored.publication.hash !== summary.documentHash || !same(stored.publication.document, copy.schedule.document)) fail("HQ_SCHEDULE_RESPONSE_INVALID");
      publication = stored.publication;
    }
    // Never revive an older scheduled body after receiving its replacement.
    // An exact publication keeps this offline entry instead of forcing a
    // network-only documents.get. The prefetched row still binds both PC IDs.
    if (superseded) continue;
    if (Date.parse(summary.publishAt) > now) { future.push(summary.publishAt); continue; }
    items.push({ scheduleId: summary.scheduleId, revision: summary.revision, state: summary.state,
      publishAt: summary.publishAt, checkedAt: row.checkedAt, source: publication ? "publication" : "prefetch",
      document: structuredClone(publication?.document ?? copy.schedule.document) });
  }
  context.assertCurrent?.();
  items.sort((a, b) => a.publishAt.localeCompare(b.publishAt) || a.scheduleId.localeCompare(b.scheduleId));
  future.sort();
  return { available: true, items, nextPublishAt: future[0] ?? null };
}
