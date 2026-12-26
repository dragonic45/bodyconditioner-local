import { STORE_NAMES as S, createUuidV4 } from "../domain/clinic.js";
import { getStaffWorkRole } from "../domain/masterStoreAccess.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { businessBinding, businessOwnership, businessCacheId, businessRowVisible, requireBusinessBinding,
  validateBusinessScope, validateBusinessOrigin } from "../domain/headquartersBusinessScope.js";
import { DOCUMENT_SCHEMA, validateDocumentPublication, validateDocumentReceipt, validateDocumentDelivery, validateDocumentRequest, documentHash } from "../domain/headquartersDocuments.js";
import { validateDailyClose } from "../domain/dailyCloseContract.js";
import { validateRetainedDailyCloseHash } from "../domain/employeeDailyCloseCleanup.js";
import { COMMUNICATION_SCHEMA, COMMUNICATION_BASIS_SCHEMA, communicationError as fail, communicationExact as exact,
  communicationSame as same, communicationHash, validateCommunicationDraft, validateCommunicationBasis,
  communicationThroughDate, communicationCloseReference } from "../domain/headquartersCommunications.js";
import { readDocuments } from "./headquartersDocumentsDb.js";
import { validateCommunicationSchedule } from "../domain/headquartersCommunicationSchedule.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

const draftKey = (context, id) => businessCacheId("communication-draft", context, id);
const batchKey = (context, id) => businessCacheId("communication-batch", context, id);
const owned = (row, context) => businessRowVisible(row, context)
  && (row.draft?.targetStoreIds ?? row.targets?.map(target => target.storeId) ?? []).every(id => context.centralBusiness.storeIds.includes(id));
const access = (context, targets = []) => {
  assertBusinessActor(context, { hq: true });
  if (!businessBinding(context)) fail("HQ_DOCUMENT_CENTRAL_REQUIRED");
  if (context.centralBusiness.role !== "hq" || getStaffWorkRole(context.actor) !== "hq"
    || targets.some(id => !context.centralBusiness.storeIds.includes(id))) fail("HQ_FORBIDDEN");
};
const inputCheck = (input, context, fields) => {
  if (!exact(input, ["binding", ...fields])) fail();
  requireBusinessBinding(input.binding, context); access(context);
};
const requireOwned = (row, context) => { if (!row || !owned(row, context)) fail("HQ_BUSINESS_SCOPE_CHANGED"); };
async function run(db, context, mode, work) {
  access(context);
  const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx.objectStore(S.businessOperations)); access(context); await done; context.assertCurrent?.(); return structuredClone(result); }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
const all = (store, context) => requestToPromise(store.index("storeId").getAll(context.actor.storeId));
const latestBatch = (rows, draftId, context) => rows.filter(row => row.kind === "communication-batch" && row.draft.id === draftId && owned(row, context))
  .sort((a, b) => b.batchRevision - a.batchRevision)[0] ?? null;
const pending = row => row?.targets.some(target => ["pending", "scheduled"].includes(target.state));
export async function loadCommunicationsWorkspace(db, context, connectionStatus) {
  assertBusinessActor(context);
  if (!businessBinding(context) && connectionStatus?.code) fail(connectionStatus.code);
  if (!businessBinding(context)) return { available: false, stores: [], drafts: [], batches: [] };
  access(context);
  const rows = await run(db, context, "readonly", store => all(store, context));
  return { available: true, binding: structuredClone(businessBinding(context)), stores: structuredClone(context.centralBusiness.stores),
    drafts: rows.filter(row => row.kind === "communication-draft" && row.state === "draft" && owned(row, context)),
    batches: rows.filter(row => row.kind === "communication-batch" && owned(row, context)).sort((a, b) => b.approvedAt.localeCompare(a.approvedAt)) };
}
export async function saveCommunicationDraft(db, input, context) {
  inputCheck(input, context, ["draft", "expectedRevision"]);
  const draft = structuredClone(validateCommunicationDraft(input.draft)); access(context, draft.targetStoreIds);
  if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) fail();
  return run(db, context, "readwrite", async store => {
    const id = draftKey(context, draft.id), old = await requestToPromise(store.get(id));
    if (old) requireOwned(old, context);
    if ((old?.revision ?? 0) !== input.expectedRevision) fail("HQ_COMMUNICATION_DRAFT_CHANGED");
    const latest = latestBatch(await all(store, context), draft.id, context);
    if (draft.previousBatchId !== (latest?.batchId ?? null) || pending(latest)) fail("HQ_COMMUNICATION_PENDING");
    if (old?.state === "draft" && same(old.draft, draft)) return old;
    const row = { id, kind: "communication-draft", storeId: context.actor.storeId, ...businessOwnership(context),
      draft, revision: (old?.revision ?? 0) + 1, state: "draft", review: null, updatedAt: new Date().toISOString() };
    store.put(row); return row;
  });
}
async function readFeedbackBasis(draft, context, exchange, observedAt) {
  if (draft.kind !== "feedback") return null;
  const storeId = draft.targetStoreIds[0], throughDate = communicationThroughDate(draft.month, observedAt);
  const result = await exchange({ action: "closes.list", storeId }); access(context, [storeId]);
  validateBusinessScope(result?.scope, context, storeId);
  if (!Array.isArray(result.days)) fail("HQ_COMMUNICATION_SOURCE_CHANGED");
  const seen = new Set(), days = [];
  for (const day of result.days) {
    const retained = day.variant === "retained";
    if (retained ? !day.retainedView || Object.hasOwn(day, "current") : day.variant !== undefined && day.variant !== "original" || Object.hasOwn(day, "retainedView")) fail("HQ_COMMUNICATION_SOURCE_CHANGED");
    const data = retained ? await validateRetainedDailyCloseHash(day.retainedView) : validateDailyClose(day.current);
    validateBusinessOrigin(day.origin, context, storeId, data.storeId, day.hash);
    if (day.businessDate !== data.businessDate || seen.has(day.businessDate)
      || day.hash !== (retained ? data.hash : await documentHash(data))
      || retained && day.receivedAt !== data.originalRef.receivedAt) fail("HQ_COMMUNICATION_SOURCE_CHANGED");
    seen.add(day.businessDate);
    if (day.businessDate.startsWith(`${draft.month}-`) && day.businessDate <= throughDate) {
      days.push(communicationCloseReference(retained ? { retainedView: data } : { close: data, hash: day.hash, receivedAt: day.receivedAt }));
    }
  }
  access(context, [storeId]);
  return validateCommunicationBasis({ schema: COMMUNICATION_BASIS_SCHEMA, storeId, month: draft.month, throughDate, observedAt,
    days: days.sort((a, b) => a.businessDate.localeCompare(b.businessDate)) });
}
export async function reviewCommunicationDraft(db, input, context, exchange) {
  inputCheck(input, context, ["draftId", "revision"]);
  const row = await run(db, context, "readonly", store => requestToPromise(store.get(draftKey(context, input.draftId))));
  requireOwned(row, context);
  if (row.state !== "draft" || row.revision !== input.revision) fail("HQ_COMMUNICATION_DRAFT_CHANGED");
  const draft = validateCommunicationDraft(row.draft, { complete: true }); access(context, draft.targetStoreIds);
  if (draft.publishAt && Date.parse(draft.publishAt) <= Date.now()) fail("HQ_SCHEDULE_TIME_INVALID");
  const latest = await run(db, context, "readonly", async store => latestBatch(await all(store, context), draft.id, context));
  if (pending(latest) || (latest?.batchId ?? null) !== draft.previousBatchId) fail("HQ_COMMUNICATION_PENDING");
  const batchId = createUuidV4(), batchRevision = (latest?.batchRevision ?? 0) + 1, reviewedAt = new Date().toISOString();
  const basis = await readFeedbackBasis(draft, context, exchange, reviewedAt), targets = [];
  for (const storeId of draft.targetStoreIds) {
    const history = await readDocuments(db, { binding: input.binding, request: { action: "documents.history", storeId, id: draft.id, beforeRevision: null } }, context, exchange);
    validateBusinessScope(history.scope, context, storeId);
    let previous = null;
    if (history.items.length) {
      const head = history.items[0], result = await readDocuments(db, { binding: input.binding, request: { action: "documents.get", storeId,
        id: draft.id, revision: head.revision, hash: head.hash } }, context, exchange);
      validateBusinessScope(result.scope, context, storeId); previous = result.publication;
      if (result.currentHash !== previous.hash || !previous.document.communication || previous.document.communication.batchRevision >= batchRevision) fail("HQ_DOCUMENT_STALE");
    }
    const document = { schema: DOCUMENT_SCHEMA, id: draft.id, revision: (previous?.document.revision ?? 0) + 1, previousHash: previous?.hash ?? null,
      title: draft.title, category: "notice", body: draft.body, items: [],
      communication: { schema: COMMUNICATION_SCHEMA, kind: draft.kind, batchId, batchRevision, basis } };
    const request = { action: draft.publishAt ? "documents.schedule" : "documents.publish", storeId,
      operationId: createUuidV4(), confirmed: true, document, ...(draft.publishAt ? { publishAt: draft.publishAt } : {}) };
    validateDocumentRequest(request); access(context, [storeId]);
    targets.push({ storeId, name: context.centralBusiness.stores.find(store => store.id === storeId)?.name ?? "매장", request });
  }
  const body = { draft: structuredClone(draft), draftRevision: row.revision, batchId, batchRevision, reviewedAt, targets };
  const review = { ...body, hash: await communicationHash(body) }; access(context, draft.targetStoreIds);
  return run(db, context, "readwrite", async store => {
    const current = await requestToPromise(store.get(row.id)); requireOwned(current, context);
    if (!same(current, row)) fail("HQ_COMMUNICATION_DRAFT_CHANGED");
    const next = { ...current, review }; store.put(next); return next;
  });
}
export async function prepareCommunicationBatch(db, input, context) {
  inputCheck(input, context, ["draftId", "revision", "reviewHash", "confirmed"]);
  if (input.confirmed !== true) fail("HQ_DOCUMENT_CONFIRM_REQUIRED");
  const rows = await run(db, context, "readonly", store => all(store, context));
  const existing = rows.find(row => row.kind === "communication-batch" && row.draft.id === input.draftId
    && row.draftRevision === input.revision && row.reviewHash === input.reviewHash && owned(row, context));
  if (existing) return existing;
  const draftRow = rows.find(row => row.id === draftKey(context, input.draftId)); requireOwned(draftRow, context);
  const review = draftRow.review;
  if (draftRow.state !== "draft" || draftRow.revision !== input.revision || !review || review.hash !== input.reviewHash
    || !same(review.draft, draftRow.draft) || review.draftRevision !== draftRow.revision) fail("HQ_COMMUNICATION_REVIEW_REQUIRED");
  const { hash, ...body } = review;
  if (await communicationHash(body) !== hash) fail("HQ_COMMUNICATION_REVIEW_REQUIRED");
  access(context, draftRow.draft.targetStoreIds);
  const row = { id: batchKey(context, review.batchId), kind: "communication-batch", storeId: context.actor.storeId, ...businessOwnership(context),
    batchId: review.batchId, batchRevision: review.batchRevision, draft: structuredClone(review.draft), draftRevision: draftRow.revision,
    reviewHash: hash, reviewedAt: review.reviewedAt, approvedAt: new Date().toISOString(),
    targets: review.targets.map(target => ({ ...structuredClone(target), state: "pending", result: null, lastAttempt: null,
      receipt: null, receiptCheckedAt: null, receiptCheckFailed: false,
      deliveryReceipt: null, deliveryCheckedAt: null, deliveryCheckFailed: false })) };
  // Every target and exact request is committed together before ANY caller can send.
  return run(db, context, "readwrite", async store => {
    const old = await requestToPromise(store.get(row.id));
    if (old) { requireOwned(old, context); if (old.reviewHash !== hash) fail("HQ_ID_REUSED"); return old; }
    const current = await requestToPromise(store.get(draftRow.id)); requireOwned(current, context);
    if (!same(current, draftRow) || pending(latestBatch(await all(store, context), row.draft.id, context))) fail("HQ_COMMUNICATION_DRAFT_CHANGED");
    store.add(row); store.put({ ...current, state: "published" }); return row;
  });
}
async function targetRow(db, input, context) {
  inputCheck(input, context, ["batchId", "targetStoreId"]);
  const row = await run(db, context, "readonly", store => requestToPromise(store.get(batchKey(context, input.batchId))));
  requireOwned(row, context); access(context, row.targets.map(target => target.storeId));
  const target = row.targets.find(item => item.storeId === input.targetStoreId);
  if (!target) fail("HQ_FORBIDDEN"); return { row, target };
}
async function updateTarget(db, row, target, context, change) {
  return run(db, context, "readwrite", async store => {
    const current = await requestToPromise(store.get(row.id)); requireOwned(current, context);
    if (current.reviewHash !== row.reviewHash) fail("HQ_ID_REUSED");
    const old = current.targets.find(item => item.storeId === target.storeId);
    if (!old || !same(old.request, target.request)) fail("HQ_ID_REUSED");
    const nextTarget = change(old), next = { ...current, targets: current.targets.map(item => item.storeId === target.storeId ? nextTarget : item) };
    store.put(next); return next;
  });
}
export async function settleCommunicationTarget(db, input, context, exchange) {
  const { row, target } = await targetRow(db, input, context);
  if (target.state !== "pending") return row;
  try {
    // Send a copy: neither a transport nor its response may rewrite the original.
    const result = structuredClone(await exchange(structuredClone(target.request))); access(context, [target.storeId]);
    validateBusinessScope(result?.scope, context, target.storeId);
    if (target.request.action === "documents.schedule") return await acceptScheduleResult(db, row, target, context, result);
    if (result.acknowledged !== true || result.operationId !== target.request.operationId) fail("HQ_DOCUMENT_RESPONSE_INVALID");
    await validateDocumentPublication(result.publication);
    if (!same(result.publication.document, target.request.document) || result.publication.publishedBy.accountId !== businessBinding(context).accountId) fail("HQ_DOCUMENT_RESPONSE_INVALID");
    return await updateTarget(db, row, target, context, old => {
      if (old.state === "acknowledged") { if (!same(old.result, result)) fail("HQ_DOCUMENT_RESPONSE_INVALID"); return old; }
      if (old.state !== "pending") fail("HQ_DOCUMENT_RESPONSE_INVALID");
      return { ...old, state: "acknowledged", result, lastAttempt: { at: new Date().toISOString(), outcome: "registered" } };
    });
  } catch (error) {
    context.assertCurrent?.();
    const held = ["HQ_DOCUMENT_STALE", "HQ_ID_REUSED", "HQ_COMMUNICATION_SOURCE_CHANGED", "HQ_SCHEDULE_TIME_INVALID"].includes(error.code);
    await updateTarget(db, row, target, context, old => old.state !== "pending" ? old : { ...old, state: held ? "held" : "pending",
      lastAttempt: { at: new Date().toISOString(), outcome: held ? "held" : "unconfirmed", ...(held ? { code: error.code } : {}) } });
    throw error;
  }
}
async function acceptScheduleResult(db, row, target, context, result) {
  access(context, [target.storeId]); validateBusinessScope(result?.scope, context, target.storeId);
  const schedule = structuredClone(await validateCommunicationSchedule(result.schedule));
  if (target.request.action !== "documents.schedule" || schedule.scheduleId !== target.request.operationId
    || schedule.storeId !== target.storeId || schedule.publishAt !== target.request.publishAt
    || !same(schedule.document, target.request.document) || schedule.approvedBy.accountId !== businessBinding(context).accountId) fail("HQ_DOCUMENT_RESPONSE_INVALID");
  return updateTarget(db, row, target, context, old => {
    if (old.schedule) {
      const prior = old.schedule;
      if (!same(prior.approvedBy, schedule.approvedBy) || prior.createdAt !== schedule.createdAt) fail("HQ_DOCUMENT_RESPONSE_INVALID");
      if (prior.revision > schedule.revision) return old; // A late query cannot undo a confirmed publication/cancellation.
      if (prior.revision === schedule.revision && !same(prior, schedule)) fail("HQ_DOCUMENT_RESPONSE_INVALID");
      if (prior.state !== "scheduled" && !(prior.state === "held" && schedule.state === "cancelled") && !same(prior, schedule)) fail("HQ_DOCUMENT_RESPONSE_INVALID");
    }
    return { ...old, schedule, state: schedule.state === "published" ? "acknowledged" : schedule.state,
      result: schedule.publishedResult ? { ...schedule.publishedResult, scope: structuredClone(result.scope) } : null,
      scheduleCheckFailed: false,
      lastAttempt: { at: new Date().toISOString(), outcome: ["scheduled", "held"].includes(schedule.state) && old.cancelRequest
        ? "cancel_unconfirmed" : schedule.state } };
  });
}
export async function refreshCommunicationSchedule(db, input, context, exchange) {
  const { row, target } = await targetRow(db, input, context);
  if (target.request.action !== "documents.schedule") fail("HQ_COMMUNICATION_INVALID");
  try {
    const result = structuredClone(await exchange({ action: "documents.scheduleGet", storeId: target.storeId,
      scheduleId: target.request.operationId }));
    return await acceptScheduleResult(db, row, target, context, result);
  } catch (error) {
    context.assertCurrent?.();
    await updateTarget(db, row, target, context, old => ({ ...old, scheduleCheckFailed: true }));
    throw error;
  }
}
export async function cancelCommunicationSchedule(db, input, context, exchange) {
  const { row, target } = await targetRow(db, input, context);
  if (target.request.action !== "documents.schedule") fail("HQ_COMMUNICATION_INVALID");
  if (target.state === "cancelled") return row;
  if (!["scheduled", "held"].includes(target.state) || !target.schedule) fail(target.state === "acknowledged" ? "HQ_SCHEDULE_ALREADY_PUBLISHED" : "HQ_COMMUNICATION_REGISTRATION_REQUIRED");
  // Commit the cancellation identity before sending. A lost response must never generate a different cancellation.
  const prepared = await updateTarget(db, row, target, context, old => {
    if (!["scheduled", "held"].includes(old.state) || !old.schedule) fail("HQ_COMMUNICATION_DRAFT_CHANGED");
    return old.cancelRequest ? old : { ...old, cancelRequest: { action: "documents.scheduleCancel", storeId: target.storeId,
      scheduleId: target.request.operationId, operationId: createUuidV4(), confirmed: true } };
  });
  const saved = prepared.targets.find(item => item.storeId === target.storeId);
  try {
    const result = structuredClone(await exchange(structuredClone(saved.cancelRequest)));
    return await acceptScheduleResult(db, prepared, saved, context, result);
  } catch (error) {
    context.assertCurrent?.();
    await updateTarget(db, prepared, saved, context, old => !["scheduled", "held"].includes(old.state) ? old : { ...old,
      scheduleCheckFailed: true, lastAttempt: { at: new Date().toISOString(), outcome: "cancel_unconfirmed" } });
    throw error;
  }
}
export async function refreshCommunicationReceipts(db, input, context, exchange) {
  const { row, target } = await targetRow(db, input, context);
  if (target.state !== "acknowledged") fail("HQ_COMMUNICATION_REGISTRATION_REQUIRED");
  const publication = target.result.publication;
  await validateDocumentPublication(publication);
  const reference = { storeId: target.storeId, id: publication.document.id, revision: publication.document.revision, hash: publication.hash };
  async function readReceipt() {
    try {
      const result = structuredClone(await exchange({ action: "documents.get", ...reference }));
      access(context, [target.storeId]); validateBusinessScope(result?.scope, context, target.storeId);
      await validateDocumentPublication(result.publication);
      if (!same(result.publication, publication) || !/^[a-f0-9]{64}$/.test(result.currentHash ?? "")) fail("HQ_DOCUMENT_RESPONSE_INVALID");
      if (result.latestReceipt !== null) await validateDocumentReceipt(result.latestReceipt, publication);
      return await updateTarget(db, row, target, context, old => {
        if ((old.receipt?.sequence ?? 0) > (result.latestReceipt?.sequence ?? 0)
          || old.receipt && old.receipt.sequence === result.latestReceipt?.sequence && !same(old.receipt, result.latestReceipt)) fail("HQ_DOCUMENT_RESPONSE_INVALID");
        return { ...old, receipt: result.latestReceipt, receiptCheckedAt: new Date().toISOString(), receiptCheckFailed: false };
      });
    } catch (error) {
      context.assertCurrent?.();
      await updateTarget(db, row, target, context, old => ({ ...old, receiptCheckFailed: true }));
      throw error;
    }
  }
  async function deliveryReceipt() {
    try {
      const result = structuredClone(await exchange({ action: "documents.delivery", ...reference }));
      access(context, [target.storeId]); validateBusinessScope(result?.scope, context, target.storeId);
      if (!/^[a-f0-9]{64}$/.test(result.currentHash ?? "")) fail("HQ_DOCUMENT_RESPONSE_INVALID");
      if (result.latestDelivery !== null) await validateDocumentDelivery(result.latestDelivery, publication);
      return await updateTarget(db, row, target, context, old => {
        const prior = old.deliveryReceipt, received = result.latestDelivery;
        if (prior && received && prior.operationId === received.operationId && !same(prior, received)) fail("HQ_DOCUMENT_RESPONSE_INVALID");
        // Server chooses the greatest receivedAt, then operationId. A delayed
        // earlier snapshot cannot remove or replace already confirmed evidence.
        const keepPrior = prior && (!received || prior.receivedAt.localeCompare(received.receivedAt) > 0
          || prior.receivedAt === received.receivedAt && prior.operationId.localeCompare(received.operationId) > 0);
        return { ...old, deliveryReceipt: keepPrior ? prior : received, deliveryCheckedAt: new Date().toISOString(), deliveryCheckFailed: false };
      });
    } catch (error) {
      context.assertCurrent?.();
      await updateTarget(db, row, target, context, old => ({ ...old, deliveryCheckFailed: true }));
      throw error;
    }
  }
  const outcomes = await Promise.allSettled([readReceipt(), deliveryReceipt()]);
  const failed = outcomes.find(result => result.status === "rejected");
  if (failed) throw failed.reason;
  return run(db, context, "readonly", store => requestToPromise(store.get(row.id)));
}
