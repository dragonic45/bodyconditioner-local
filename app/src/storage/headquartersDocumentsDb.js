import { getStaffWorkRole } from "../domain/masterStoreAccess.js";
import { STORE_NAMES as S, createUuidV4 } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { directoryId } from "../domain/headquartersDirectory.js";
import { validateDocumentRequest, validateDocumentPublication, validateDocumentReceipt, validateDocumentDelivery, validateDocumentChoices,
  documentHashValid, DOCUMENT_CATEGORIES, documentError as fail } from "../domain/headquartersDocuments.js";
import { businessBinding, businessOwnership, businessCacheId, businessRowVisible, requireBusinessBinding, requireBusinessRow } from "../domain/headquartersBusinessScope.js";
import { validateEmployeeReadReceipt } from "../domain/employeeDocuments.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

const writes = new Set(["documents.publish", "documents.respond"]);
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
function access(context, request = null) {
  assertBusinessActor(context);
  if (!businessBinding(context)) fail("HQ_DOCUMENT_CENTRAL_REQUIRED");
  if (request) {
    validateDocumentRequest(request);
    if (!context.centralBusiness.storeIds.includes(request.storeId)) fail("HQ_FORBIDDEN");
    if (writes.has(request.action)) {
      const role = request.action === "documents.publish" ? "hq" : "director";
      if (getStaffWorkRole(context.actor) !== role || context.centralBusiness.role !== role) fail("HQ_FORBIDDEN");
    }
  }
}
async function run(db, context, mode, work) {
  access(context);
  context.assertCurrent?.();
  const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx.objectStore(S.businessOperations)); context.assertCurrent?.(); await done; context.assertCurrent?.(); return result; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
const copyId = (context, request) => businessCacheId("document-copy", context, request.storeId, request.id, request.revision, request.hash);
const deviceKnown = context => typeof context.deviceId === "string" && context.deviceId.length > 0 && context.deviceId.length <= 256
  && !/[\u0000-\u001f\u007f]/.test(context.deviceId);
const deliveryView = row => row.state === "acknowledged" ? { state: "acknowledged", receivedAt: row.result.delivery.receivedAt }
  : { state: row.state === "held" ? "held" : "pending" };

// A delivery report is independent of a person's explicit read/consent outbox.
// Persist the exact source and request only AFTER the publication copy commits.
async function acknowledgeStoredNotice(db, request, publication, context, exchange, retryForbiddenHeld = false) {
  if (publication.document.category !== "notice" || context.centralBusiness.role !== "director" || getStaffWorkRole(context.actor) !== "director") return null;
  if (!deviceKnown(context) || context.centralBusiness.storeId !== request.storeId) return { state: "unconfirmed" };
  const id = businessCacheId("document-delivery-request", context, context.deviceId, request.storeId, request.id, request.revision, request.hash);
  let row;
  try {
    row = await run(db, context, "readwrite", async store => {
      const copy = await requestToPromise(store.get(copyId(context, request)));
      if (!copy || !same(copy.publication, publication)) fail("HQ_DOCUMENT_READ_REQUIRED");
      requireBusinessRow(copy, context);
      const old = await requestToPromise(store.get(id));
      if (old) {
        requireBusinessRow(old, context);
        if (old.kind !== "document-delivery-request" || old.deviceId !== context.deviceId || !same(old.publication, publication)) fail("HQ_ID_REUSED");
        if (retryForbiddenHeld && old.state === "held" && old.code === "HQ_FORBIDDEN") {
          const { code, ...retry } = old;
          const next = { ...retry, state: "pending" }; store.put(next); return next;
        }
        return old;
      }
      const receive = { action: "documents.receive", storeId: request.storeId, operationId: createUuidV4(), id: request.id, revision: request.revision, hash: request.hash };
      validateDocumentRequest(receive);
      const next = { id, kind: "document-delivery-request", storeId: context.actor.storeId, targetStoreId: request.storeId,
        ...businessOwnership(context), deviceId: context.deviceId, request: receive, publication: structuredClone(publication),
        state: "pending", queuedAt: new Date().toISOString() };
      store.add(next); return next;
    });
  } catch { context.assertCurrent?.(); return { state: "unconfirmed" }; }
  if (row.state !== "pending") return deliveryView(row);
  const update = patch => run(db, context, "readwrite", async store => {
    const current = await requestToPromise(store.get(id));
    if (!current || !same(current.request, row.request) || current.deviceId !== context.deviceId) fail("HQ_ID_REUSED");
    requireBusinessRow(current, context);
    if (current.state !== "pending") return current;
    const next = { ...current, ...patch }; store.put(next); return next;
  });
  try {
    const result = await exchange(structuredClone(row.request)); context.assertCurrent?.();
    if (result?.acknowledged !== true || result.operationId !== row.request.operationId) fail("HQ_DOCUMENT_RESPONSE_INVALID");
    await validateDocumentDelivery(result.delivery, publication);
    if (result.delivery.operationId !== row.request.operationId || result.delivery.actor.accountId !== businessBinding(context).accountId) fail("HQ_DOCUMENT_RESPONSE_INVALID");
    return deliveryView(await update({ state: "acknowledged", result: structuredClone(result) }));
  } catch (error) {
    context.assertCurrent?.();
    if (["HQ_ID_REUSED", "HQ_DOCUMENT_NOT_FOUND"].includes(error.code)) {
      try { return deliveryView(await update({ state: "held", code: error.code })); }
      catch { context.assertCurrent?.(); }
    }
    // The independently committed document remains readable even if reporting
    // delivery fails. Reopening retries the same request, never the read action.
    return { state: "pending" };
  }
}
export async function loadDocumentsWorkspace(db, context) {
  assertBusinessActor(context);
  if (!businessBinding(context)) return { available: false, requests: [], stores: [] };
  const rows = await run(db, context, "readonly", store => requestToPromise(store.index("storeId").getAll(context.actor.storeId)));
  return { available: true, binding: businessBinding(context), role: context.centralBusiness.role, storeId: context.centralBusiness.storeId,
    stores: context.centralBusiness.stores, requests: rows.filter(row => row.kind === "document-request" && businessRowVisible(row, context)) };
}

// One authenticated page, without navigation or a person's reading action.
// The caller owns the session-local cursor and advances it only on success.
export async function receivePublishedNotices(db, { binding, afterId = null }, context, exchange) {
  requireBusinessBinding(binding, context); access(context); context.assertCurrent?.();
  if (context.deviceKind !== "desktop_client" || !deviceKnown(context) || context.centralBusiness.role !== "director"
    || getStaffWorkRole(context.actor) !== "director" || !directoryId(context.centralBusiness.storeId)
    || !context.centralBusiness.storeIds.includes(context.centralBusiness.storeId)) fail("HQ_FORBIDDEN");
  const storeId = context.centralBusiness.storeId;
  const list = { action: "documents.list", storeId, afterId };
  validateDocumentRequest(list);
  let authorityError = null;
  const checkedExchange = async request => {
    context.assertCurrent?.();
    try {
      const result = await exchange(request);
      context.assertCurrent?.();
      return result;
    } catch (error) {
      // Reporting normally preserves a pending copy on network failure. Loss
      // of the current authority must instead stop this background page.
      if (error.code === "HQ_FORBIDDEN" || error.code === "HQ_BUSINESS_SCOPE_CHANGED"
        || /^HQ_(AUTH|SESSION)(_|$)/.test(error.code ?? "")) authorityError = error;
      throw error;
    }
  };
  const ownRows = () => run(db, context, "readonly", async store => {
    const rows = await requestToPromise(store.index("storeId").getAll(context.actor.storeId));
    const copies = new Map(rows.filter(row => row.kind === "document-copy" && businessRowVisible(row, context)
      && row.sourceStoreId === storeId && row.publication?.document.category === "notice").map(row => [row.id, row]));
    const reports = rows.filter(row => row.kind === "document-delivery-request" && businessRowVisible(row, context)
      && row.deviceId === context.deviceId && row.targetStoreId === storeId && row.publication?.document.category === "notice"
      && copies.has(copyId(context, row.request)) && same(copies.get(copyId(context, row.request)).publication, row.publication));
    return { copies, reports };
  });
  const before = await ownRows();
  const pending = before.reports.filter(row => row.state === "pending" || row.state === "held" && row.code === "HQ_FORBIDDEN")
    .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.id.localeCompare(b.id)).slice(0, 25);
  for (const row of pending) {
    context.assertCurrent?.();
    validateDocumentRequest(row.request); await validateDocumentPublication(row.publication);
    await acknowledgeStoredNotice(db, row.request, row.publication, context, checkedExchange, true);
    if (authorityError) throw authorityError;
  }
  const page = await readDocuments(db, { binding, request: list }, context, checkedExchange);
  let addedCount = 0;
  for (const item of page.items.filter(item => item.category === "notice")) {
    context.assertCurrent?.();
    const request = { action: "documents.get", storeId, id: item.id, revision: item.revision, hash: item.hash };
    const current = await ownRows(), copy = current.copies.get(copyId(context, request));
    if (copy) {
      await validateDocumentPublication(copy.publication);
      if (copy.publication.document.id !== item.id || copy.publication.document.revision !== item.revision || copy.publication.hash !== item.hash) fail("HQ_DOCUMENT_RESPONSE_INVALID");
      const report = current.reports.find(row => same(row.publication, copy.publication));
      if (report?.state === "acknowledged") {
        await validateDocumentDelivery(report.result?.delivery, copy.publication);
        if (report.result.operationId !== report.request.operationId || report.result.delivery.operationId !== report.request.operationId
          || report.result.delivery.actor.accountId !== businessBinding(context).accountId) fail("HQ_DOCUMENT_RESPONSE_INVALID");
      } else if (!report) {
        await acknowledgeStoredNotice(db, request, copy.publication, context, checkedExchange);
        if (authorityError) throw authorityError;
      }
      continue;
    }
    await readDocuments(db, { binding, request }, context, checkedExchange);
    if (authorityError) throw authorityError;
    addedCount++;
  }
  const after = await ownRows(); context.assertCurrent?.();
  return { available: true, checkedAt: new Date().toISOString(), storedCount: new Set(after.reports.map(row => row.request.id)).size,
    addedCount, pendingCount: after.reports.filter(row => row.state === "pending").length, nextAfterId: page.nextAfterId };
}
function summaryValid(item) {
  return item && Object.keys(item).sort().join() === "category,hash,id,publishedAt,revision,title" && directoryId(item.id)
    && Number.isSafeInteger(item.revision) && item.revision > 0 && documentHashValid(item.hash) && typeof item.title === "string"
    && item.title.length > 0 && item.title.length <= 120 && Object.hasOwn(DOCUMENT_CATEGORIES, item.category) && Number.isFinite(Date.parse(item.publishedAt));
}
export async function readDocuments(db, input, context, exchange) {
  requireBusinessBinding(input.binding, context); const { request } = input; access(context, request);
  if (writes.has(request.action) || request.action === "documents.receive") fail();
  const result = await exchange(request); context.assertCurrent?.();
  if (request.action === "documents.get") {
    const publication = await validateDocumentPublication(result?.publication);
    if (publication.document.id !== request.id || publication.document.revision !== request.revision || publication.hash !== request.hash
      || !documentHashValid(result.currentHash)) fail("HQ_DOCUMENT_RESPONSE_INVALID");
    if (result.latestReceipt !== null) await validateDocumentReceipt(result.latestReceipt, publication);
    await run(db, context, "readwrite", async store => {
      const id = copyId(context, request), old = await requestToPromise(store.get(id));
      if (old && (!same(old.publication, publication) || (old.latestReceipt?.sequence ?? 0) > (result.latestReceipt?.sequence ?? 0)
        || old.latestReceipt?.sequence === result.latestReceipt?.sequence && !same(old.latestReceipt, result.latestReceipt))) fail("HQ_DOCUMENT_RESPONSE_INVALID");
      store.put({ id, kind: "document-copy", storeId: context.actor.storeId, sourceStoreId: request.storeId, ...businessOwnership(context),
        publication, latestReceipt: result.latestReceipt, currentHash: result.currentHash });
    });
    const delivery = await acknowledgeStoredNotice(db, request, publication, context, exchange);
    context.assertCurrent?.();
    return delivery ? { ...result, delivery } : result;
  } else if (request.action === "documents.employeeReads") {
    const copy = await run(db, context, "readonly", store => requestToPromise(store.get(copyId(context, request))));
    if (!copy || copy.publication.document.category !== "employee_notice" || !Array.isArray(result?.items)
      || result.items.length > 25 || result.nextAfterAccountId !== null && !directoryId(result.nextAfterAccountId)) fail("HQ_DOCUMENT_RESPONSE_INVALID");
    requireBusinessRow(copy, context);
    let after = request.afterAccountId;
    for (const item of result.items) {
      if (!directoryId(item?.accountId) || typeof item.staffId !== "string" || !item.staffId || item.staffId.length > 256
        || /[\u0000-\u001f\u007f]/.test(item.staffId) || after !== null && item.accountId <= after) fail("HQ_DOCUMENT_RESPONSE_INVALID");
      await validateEmployeeReadReceipt(item, request, { accountId: item.accountId, staffId: item.staffId });
      after = item.accountId;
    }
    if (result.nextAfterAccountId !== null && (result.items.length !== 25 || result.nextAfterAccountId !== after)) fail("HQ_DOCUMENT_RESPONSE_INVALID");
    // No new local employee roster/cache: the authenticated page is kept only
    // in the current view and is discarded on an account/store/version change.
  } else if (request.action === "documents.responses") {
    const copy = await run(db, context, "readonly", store => requestToPromise(store.get(copyId(context, request))));
    if (!copy || !Array.isArray(result?.items) || result.items.length > 25) fail("HQ_DOCUMENT_RESPONSE_INVALID");
    let before = request.beforeSequence ?? Infinity;
    for (const item of result.items) {
      await validateDocumentReceipt(item, copy.publication);
      if (item.sequence >= before) fail("HQ_DOCUMENT_RESPONSE_INVALID"); before = item.sequence;
    }
    if (result.nextBeforeSequence !== null && (result.items.length !== 25 || result.nextBeforeSequence !== before)) fail("HQ_DOCUMENT_RESPONSE_INVALID");
  } else {
    if (!Array.isArray(result?.items) || result.items.length > 25 || !result.items.every(summaryValid)) fail("HQ_DOCUMENT_RESPONSE_INVALID");
    let before = request.beforeRevision ?? Infinity, after = request.afterId ?? "";
    for (const item of result.items) {
      if (request.action === "documents.history") {
        if (item.id !== request.id || item.revision >= before) fail("HQ_DOCUMENT_RESPONSE_INVALID"); before = item.revision;
      } else { if (item.id <= after) fail("HQ_DOCUMENT_RESPONSE_INVALID"); after = item.id; }
    }
    const cursor = request.action === "documents.history" ? result.nextBeforeRevision : result.nextAfterId;
    if (cursor !== null && (result.items.length !== 25 || cursor !== (request.action === "documents.history" ? before : after))) fail("HQ_DOCUMENT_RESPONSE_INVALID");
  }
  context.assertCurrent?.(); return result;
}
export async function queueDocumentRequest(db, input, context) {
  requireBusinessBinding(input.binding, context); const request = structuredClone(input.request); access(context, request);
  if (!writes.has(request.action)) fail();
  return run(db, context, "readwrite", async store => {
    const id = businessCacheId("document-request", context, request.operationId), old = await requestToPromise(store.get(id));
    if (old) { requireBusinessRow(old, context); if (!same(old.request, request)) fail("HQ_ID_REUSED"); return old; }
    const rows = await requestToPromise(store.index("storeId").getAll(context.actor.storeId));
    if (rows.some(row => row.kind === "document-request" && row.state === "pending" && businessRowVisible(row, context))) fail("HQ_DOCUMENT_PENDING");
    let publication = null;
    if (request.action === "documents.respond") {
      const copy = await requestToPromise(store.get(copyId(context, request)));
      if (!copy) fail("HQ_DOCUMENT_READ_REQUIRED");
      requireBusinessRow(copy, context);
      if (copy.currentHash !== request.hash || (copy.latestReceipt?.hash ?? null) !== request.previousReceiptHash) fail("HQ_DOCUMENT_STALE");
      publication = copy.publication; validateDocumentChoices(publication.document, request.choices);
    }
    const row = { id, kind: "document-request", storeId: context.actor.storeId, targetStoreId: request.storeId, ...businessOwnership(context),
      request, publication, state: "pending", queuedAt: new Date().toISOString() };
    store.add(row); return row;
  });
}
export async function settleDocumentRequest(db, input, context, exchange) {
  requireBusinessBinding(input.binding, context); access(context);
  const row = await run(db, context, "readonly", store => requestToPromise(store.get(input.id)));
  if (!row || row.kind !== "document-request") fail("HQ_DOCUMENT_NOT_FOUND");
  requireBusinessRow(row, context); access(context, row.request);
  if (row.state !== "pending") return row;
  const update = patch => run(db, context, "readwrite", async store => {
    const current = await requestToPromise(store.get(row.id));
    if (!current || !same(current.request, row.request)) fail("HQ_ID_REUSED");
    requireBusinessRow(current, context);
    if (current.state !== "pending") return current;
    const next = { ...current, ...patch }; store.put(next); return next;
  });
  try {
    const result = await exchange(row.request); context.assertCurrent?.();
    if (result?.acknowledged !== true || result.operationId !== row.request.operationId) fail("HQ_DOCUMENT_RESPONSE_INVALID");
    if (row.request.action === "documents.publish") {
      await validateDocumentPublication(result.publication);
      if (!same(result.publication.document, row.request.document) || result.publication.publishedBy.accountId !== businessBinding(context).accountId) fail("HQ_DOCUMENT_RESPONSE_INVALID");
    } else {
      await validateDocumentReceipt(result.receipt, row.publication);
      if (result.receipt.operationId !== row.request.operationId || result.receipt.actor.accountId !== businessBinding(context).accountId
        || result.receipt.previousReceiptHash !== row.request.previousReceiptHash || !same(result.receipt.choices, row.request.choices)) fail("HQ_DOCUMENT_RESPONSE_INVALID");
    }
    return update({ state: "acknowledged", result });
  } catch (error) {
    // Only terminal, authenticated server rejections are held. Network/lost ACK
    // keeps the exact approved request; no automatic rebase, consent or retarget.
    if (["HQ_DOCUMENT_STALE", "HQ_DOCUMENT_RESPONSE_STALE", "HQ_ID_REUSED", "HQ_DOCUMENT_NOT_FOUND"].includes(error.code)) {
      await update({ state: "held", code: error.code });
    }
    throw error;
  }
}
