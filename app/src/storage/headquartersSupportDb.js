import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { directoryId } from "../domain/headquartersDirectory.js";
import { getStaffWorkRole, isMasterStoreActor } from "../domain/masterStoreAccess.js";
import { SUPPORT_CATEGORIES, SUPPORT_CONTEXT_LIMITS, SUPPORT_RELEASE_INFO_ACTION, supportCapacity, supportError as fail, validateSupportRequest, validateSupportResponse } from "../domain/headquartersSupport.js";
import { SUPPORT_TRIAGE_ACTIONS, SUPPORT_TRIAGE_WRITE_ACTIONS, validateSupportTriageRequest, validateSupportTriageResponse } from "../domain/headquartersSupportTriage.js";
import { SUPPORT_GROUP_ACTIONS, SUPPORT_GROUP_WRITE_ACTIONS, validateSupportGroupRequest, validateSupportGroupResponse } from "../domain/headquartersSupportGroups.js";
import { RELEASE_CATALOG_ACTIONS, RELEASE_CATALOG_WRITE_ACTIONS, validateReleaseCatalogRequest, validateReleaseCatalogResponse } from "../domain/headquartersReleaseCatalog.js";
import { SUPPORT_ATTACHMENT_ACTIONS, validateSupportAttachmentDescriptors, validateSupportAttachmentRequest,
  validateSupportAttachmentResponse, supportAttachmentChunkSize, validateSupportAttachmentChunk } from "../domain/headquartersSupportAttachments.js";
import { validateSupportDiagnostics } from "../domain/headquartersSupportDiagnostics.js";
import { businessBinding, businessOwnership, businessCacheId, businessRowVisible, requireBusinessBinding,
  requireBusinessRow, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

const groupActions = new Set(SUPPORT_GROUP_ACTIONS);
const releaseActions = new Set(RELEASE_CATALOG_ACTIONS);
const triageActions = new Set(SUPPORT_TRIAGE_ACTIONS);
const writes = new Set(["support.submit", "support.reply", "support.confirm", "support.assign", ...SUPPORT_GROUP_WRITE_ACTIONS, ...RELEASE_CATALOG_WRITE_ACTIONS, ...SUPPORT_TRIAGE_WRITE_ACTIONS]);
const headquartersOnly = new Set(["support.reply", "support.assign", "support.assignees", ...SUPPORT_GROUP_ACTIONS, ...RELEASE_CATALOG_ACTIONS, ...SUPPORT_TRIAGE_ACTIONS]);
const groupRejections = new Set(["HQ_SUPPORT_GROUP_STALE", "HQ_SUPPORT_GROUP_EXISTS", "HQ_SUPPORT_GROUP_LINK_EXISTS",
  "HQ_SUPPORT_GROUP_LINK_NOT_FOUND", "HQ_SUPPORT_GROUP_NOT_FOUND", "HQ_SUPPORT_NOT_FOUND", "HQ_ID_REUSED"]);
const releaseRejections = new Set(["HQ_RELEASE_LINK_STALE", "HQ_RELEASE_LINK_EXISTS", "HQ_RELEASE_LINK_NOT_FOUND",
  "HQ_RELEASE_LINK_REFERENCE_CHANGED", "HQ_RELEASE_CURRENT_TRUST_REQUIRED", "HQ_RELEASE_CATALOG_NOT_FOUND", "HQ_SUPPORT_NOT_FOUND"]);
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Object.keys(value).sort().join() === [...keys].sort().join();
const text = (value, max) => typeof value === "string" && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
const safeErrors = new Set([
  "HQ_SUPPORT_TRIAGE_INVALID", "HQ_SUPPORT_TRIAGE_RESPONSE_INVALID", "HQ_SUPPORT_TRIAGE_RECORD_INVALID", "HQ_SUPPORT_TRIAGE_SERVICE_REQUIRED", "HQ_SUPPORT_TRIAGE_STALE", "HQ_SUPPORT_TRIAGE_PENDING",
  "HQ_SUPPORT_INVALID", "HQ_SUPPORT_RESPONSE_INVALID", "HQ_SUPPORT_STALE", "HQ_SUPPORT_NOT_FOUND", "HQ_SUPPORT_TICKET_EXISTS",
  "HQ_SUPPORT_REPLY_REQUIRED", "HQ_SUPPORT_RECORD_INVALID", "HQ_SUPPORT_CLOCK_INVALID", "HQ_SUPPORT_SERVICE_REQUIRED", "HQ_SUPPORT_ASSIGNEE_INVALID", "HQ_ID_REUSED",
  "HQ_SUPPORT_ATTACHMENT_INVALID", "HQ_SUPPORT_ATTACHMENT_LIMIT", "HQ_SUPPORT_ATTACHMENT_CHUNK_INVALID", "HQ_SUPPORT_ATTACHMENT_RESPONSE_INVALID",
  "HQ_SUPPORT_ATTACHMENT_CONTENT_INVALID", "HQ_SUPPORT_ATTACHMENT_DIMENSIONS_INVALID", "HQ_SUPPORT_ATTACHMENT_ANIMATION_UNSUPPORTED",
  "HQ_SUPPORT_ATTACHMENT_HASH_MISMATCH", "HQ_SUPPORT_ATTACHMENT_INCOMPLETE", "HQ_SUPPORT_ATTACHMENT_CONFLICT",
  "HQ_SUPPORT_ATTACHMENT_ALREADY_SUBMITTED", "HQ_SUPPORT_ATTACHMENT_NOT_FOUND", "HQ_SUPPORT_ATTACHMENT_OWNER_CHANGED", "HQ_SUPPORT_ATTACHMENT_REFERENCE_INVALID",
  "HQ_FORBIDDEN", "HQ_AUTH_LOGIN_REQUIRED", "HQ_DIRECTORY_LOGIN_REQUIRED", "HQ_CONNECTION_FAILED", "HQ_BUSINESS_SCOPE_CHANGED",
  ...groupRejections, "HQ_SUPPORT_GROUP_INVALID", "HQ_SUPPORT_GROUP_RESPONSE_INVALID", "HQ_SUPPORT_GROUP_RECORD_INVALID",
  "HQ_SUPPORT_GROUP_CLOCK_INVALID", "HQ_SUPPORT_GROUP_SERVICE_REQUIRED",
  ...releaseRejections, "HQ_RELEASE_CATALOG_INVALID", "HQ_RELEASE_CATALOG_RESPONSE_INVALID", "HQ_RELEASE_CATALOG_RECORD_INVALID",
  "HQ_RELEASE_CATALOG_INDEX_REQUIRED", "HQ_RELEASE_CLOCK_INVALID", "HQ_RELEASE_REGISTRATION_RESPONSE_INVALID", "HQ_RELEASE_REGISTRATION_TOO_LARGE",
]);

function access(context, request = null) {
  assertBusinessActor(context);
  if (!businessBinding(context)) fail("HQ_SUPPORT_CENTRAL_REQUIRED");
  const role = getStaffWorkRole(context.actor), central = context.centralBusiness;
  if (!["hq", "director"].includes(role) || central.role !== role) fail("HQ_FORBIDDEN");
  if (request) {
    if (triageActions.has(request.action)) validateSupportTriageRequest(request);
    else if (groupActions.has(request.action)) validateSupportGroupRequest(request);
    else if (releaseActions.has(request.action)) validateReleaseCatalogRequest(request);
    else if (Object.values(SUPPORT_ATTACHMENT_ACTIONS).includes(request.action)) validateSupportAttachmentRequest(request);
    else validateSupportRequest(request);
    if (!central.storeIds.includes(request.storeId) || role === "director" && central.storeId !== request.storeId) fail("HQ_FORBIDDEN");
    if (request.action === "support.group.get" && request.cursor !== null && !central.storeIds.includes(request.cursor.storeId)) fail("HQ_FORBIDDEN");
    if (releaseActions.has(request.action) && request.release && !central.storeIds.includes(request.release.storeId)) fail("HQ_FORBIDDEN");
    if (headquartersOnly.has(request.action)) { if (role !== "hq") fail("HQ_FORBIDDEN"); }
    else if ((writes.has(request.action) || request.action === SUPPORT_ATTACHMENT_ACTIONS.put) && role !== "director") fail("HQ_FORBIDDEN");
  }
}

async function current(context, promise) {
  try { return await promise; } finally { context.assertCurrent?.(); }
}
async function run(db, context, mode, work) {
  access(context);
  const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
  try {
    const result = await current(context, work(tx.objectStore(S.businessOperations)));
    await current(context, done); return result;
  } catch (error) {
    try { tx.abort(); } catch {}
    await current(context, done.catch(() => {})); throw error;
  }
}
const rowsFor = (store, context) => current(context, requestToPromise(store.index("storeId").getAll(context.actor.storeId)));
const draftId = (context, storeId) => businessCacheId("support-draft", context, storeId);
const requestKind = request => triageActions.has(request?.action) ? "support-triage-request" : groupActions.has(request?.action) ? "support-group-request"
  : releaseActions.has(request?.action) ? "support-release-request" : "support-request";
const requestId = (context, request) => businessCacheId(requestKind(request), context,
  ...(requestKind(request) === "support-request" ? [request.storeId, request.operationId] : [request.operationId]));
const pendingFor = (rows, context, storeId, ticketId) => rows.some(row => row.kind === "support-request" && row.state === "pending"
  && row.targetStoreId === storeId && row.request?.ticketId === ticketId && businessRowVisible(row, context));
// A different request store cannot bypass an unresolved operation on the same
// group. This ownership-only conflict check never exposes or authorizes a row.
const pendingGroup = (rows, context, groupId) => rows.some(row => row.kind === "support-group-request" && row.state === "pending"
  && row.request?.groupId === groupId && row.storeId === context.actor.storeId && row.businessActorId === context.actor.id
  && same(row.businessBinding, businessBinding(context)));
// Release connections have their own ticket revision. Preserve an unresolved
// operation even when its source release is temporarily outside current scope.
const pendingRelease = (rows, context, request) => rows.some(row => row.kind === "support-release-request" && row.state === "pending"
  && row.targetStoreId === request.storeId && row.request?.ticketId === request.ticketId
  && row.storeId === context.actor.storeId && row.businessActorId === context.actor.id && same(row.businessBinding, businessBinding(context)));
const pendingTriage = (rows, context, request) => rows.some(row => row.kind === "support-triage-request" && row.state === "pending"
  && row.storeId === context.actor.storeId && row.businessActorId === context.actor.id && same(row.businessBinding, businessBinding(context))
  && (request.action === "support.defaults.set" ? row.request?.action === request.action
    : row.request?.action !== "support.defaults.set" && row.targetStoreId === request.storeId && row.request?.ticketId === request.ticketId));

async function hashBytes(bytes, context) {
  const hash = await current(context, globalThis.crypto.subtle.digest("SHA-256", bytes));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
function imageSignature(bytes, mediaType) {
  const matches = mediaType === "image/png" ? bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)
    : mediaType === "image/jpeg" ? bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      : bytes.length >= 12 && [82, 73, 70, 70].every((byte, i) => bytes[i] === byte)
        && [87, 69, 66, 80].every((byte, i) => bytes[i + 8] === byte);
  if (!matches) fail("HQ_SUPPORT_ATTACHMENT_CONTENT_INVALID");
}
async function validateUploads(uploads, context, attachments = null) {
  if (!Array.isArray(uploads) || uploads.some(upload => !exact(upload, ["attachment", "chunks"]))) fail("HQ_SUPPORT_ATTACHMENT_INVALID");
  const descriptors = validateSupportAttachmentDescriptors(uploads.map(upload => upload.attachment));
  if (attachments !== null && !same(descriptors, attachments)) fail("HQ_SUPPORT_ATTACHMENT_REFERENCE_INVALID");
  for (const { attachment, chunks } of uploads) {
    if (!Array.isArray(chunks) || chunks.length !== attachment.chunkCount) fail("HQ_SUPPORT_ATTACHMENT_INCOMPLETE");
    const bytes = new Uint8Array(attachment.size); let offset = 0;
    for (let index = 0; index < chunks.length; index++) {
      validateSupportAttachmentChunk(chunks[index], supportAttachmentChunkSize(attachment, index));
      const binary = globalThis.atob(chunks[index]);
      for (let byte = 0; byte < binary.length; byte++) bytes[offset++] = binary.charCodeAt(byte);
    }
    if (offset !== attachment.size) fail("HQ_SUPPORT_ATTACHMENT_INCOMPLETE");
    if (await current(context, hashBytes(bytes, context)) !== attachment.sha256) fail("HQ_SUPPORT_ATTACHMENT_HASH_MISMATCH");
    imageSignature(bytes, attachment.mediaType);
  }
  context.assertCurrent?.(); return uploads;
}
async function validateDraft(draft, context) {
  const optional = Object.keys(SUPPORT_CONTEXT_LIMITS).filter(key => Object.hasOwn(draft ?? {}, key));
  if (!exact(draft, ["ticketId", "operationId", "category", "title", "body", "uploads", "diagnostics", ...optional])
    || !directoryId(draft.ticketId) || !directoryId(draft.operationId) || !Object.hasOwn(SUPPORT_CATEGORIES, draft.category)
    || !text(draft.title, 120) || /[\r\n\t]/u.test(draft.title) || !text(draft.body, 8000)
    || optional.some(key => !text(draft[key], SUPPORT_CONTEXT_LIMITS[key]))) fail("HQ_SUPPORT_DRAFT_INVALID");
  validateSupportDiagnostics(draft.diagnostics);
  await current(context, validateUploads(draft.uploads, context)); return draft;
}
function actorSnapshot(context) {
  const master = isMasterStoreActor(context.actor), role = master ? "hq" : context.centralBusiness.role;
  const accountId = businessBinding(context).accountId;
  return { accountId, localStaffId: role === "hq" ? accountId : context.actor.id, role,
    capacity: master ? "hq_master_store_representative" : role === "hq" ? "headquarters" : "store_representative",
    ...(master ? { masterSessionId: context.actor.masterStoreContext.centralSessionId } : {}) };
}
function sameActor(actor, snapshot) {
  return actor?.accountId === snapshot.accountId && actor.localStaffId === snapshot.localStaffId && actor.role === snapshot.role;
}
function requireRequestOwner(row, context) {
  requireBusinessRow(row, context);
  const actor = actorSnapshot(context);
  if (!row.actorSnapshot || !sameActor(row.actorSnapshot, actor) || row.actorSnapshot.capacity !== actor.capacity
    || row.targetStoreId !== row.request?.storeId || row.storeId !== context.actor.storeId
    || releaseActions.has(row.request?.action) && row.sourceStoreId !== row.request.release?.storeId) fail("HQ_BUSINESS_SCOPE_CHANGED");
}
function responseBody(request, response, context) {
  context.assertCurrent?.();
  if (response && Object.hasOwn(response, "scope")) {
    validateBusinessScope(response.scope, context, request.storeId);
    const { scope, ...body } = response; return body;
  }
  return response;
}
function validateGroupResponse(request, result, context) {
  validateSupportGroupResponse(request, result);
  const references = [...(result.members ?? []), ...(result.events ?? []), ...(result.receipt ? [result.receipt] : []),
    ...(request.action === "support.group.get" && result.nextCursor !== null ? [result.nextCursor] : [])];
  if (references.some(reference => !context.centralBusiness.storeIds.includes(reference.storeId))) fail("HQ_BUSINESS_SCOPE_CHANGED");
  return result;
}
function validateTriageResponse(request, result, context) {
  validateSupportTriageResponse(request, result);
  if (result.settings && result.settings.organizationId !== businessBinding(context).organizationId
    || result.receipt?.organizationId && result.receipt.organizationId !== businessBinding(context).organizationId) fail("HQ_BUSINESS_SCOPE_CHANGED");
  return result;
}
async function validateReleaseResponse(request, result, context) {
  validateReleaseCatalogResponse(request, result);
  const receipts = [...(result.events ?? []), ...(result.receipt ? [result.receipt] : []),
    ...(result.registration ? [result.registration.receipt] : [])];
  const references = [...(result.items ?? []), ...(result.entry ? [result.entry] : []), ...receipts,
    ...receipts.filter(receipt => receipt.release).map(receipt => receipt.release)];
  if (receipts.some(receipt => receipt.organizationId !== businessBinding(context).organizationId)
    || references.some(reference => !context.centralBusiness.storeIds.includes(reference.storeId))) fail("HQ_BUSINESS_SCOPE_CHANGED");
  if (request.action === "release.catalog.get"
    && await current(context, hashBytes(new TextEncoder().encode(canonicalizeJson(result.registration)), context)) !== result.entry.resultHash)
    fail("HQ_RELEASE_CATALOG_RESPONSE_INVALID");
  context.assertCurrent?.();
  return result;
}

export async function loadSupportWorkspace(db, context) {
  assertBusinessActor(context);
  if (!businessBinding(context)) return { available: false, binding: null, role: null, storeId: null, stores: [], drafts: [], requests: [], groupRequests: [], releaseRequests: [], triageRequests: [] };
  const rows = await current(context, run(db, context, "readonly", store => rowsFor(store, context)));
  const visible = rows.filter(row => businessRowVisible(row, context));
  return { available: true, binding: structuredClone(businessBinding(context)), role: context.centralBusiness.role,
    storeId: context.centralBusiness.storeId, stores: structuredClone(context.centralBusiness.stores),
    drafts: visible.filter(row => row.kind === "support-draft"), requests: visible.filter(row => row.kind === "support-request"),
    groupRequests: context.centralBusiness.role === "hq" ? visible.filter(row => row.kind === "support-group-request") : [],
    triageRequests: context.centralBusiness.role === "hq" ? visible.filter(row => row.kind === "support-triage-request") : [],
    releaseRequests: context.centralBusiness.role === "hq" ? visible.filter(row => row.kind === "support-release-request") : [] };
}

export async function saveSupportDraft(db, input, context) {
  requireBusinessBinding(input.binding, context);
  const storeId = input.storeId;
  access(context, { action: "support.list", storeId, cursor: null });
  if (context.centralBusiness.role !== "director") fail("HQ_FORBIDDEN");
  const draft = structuredClone(input.draft); await current(context, validateDraft(draft, context));
  return run(db, context, "readwrite", async store => {
    const rows = await rowsFor(store, context);
    if (pendingFor(rows, context, storeId, draft.ticketId)) fail("HQ_SUPPORT_PENDING");
    const id = draftId(context, storeId), old = rows.find(row => row.id === id);
    if (old) {
      requireBusinessRow(old, context);
      if (old.draft.ticketId !== draft.ticketId || old.draft.operationId !== draft.operationId) fail("HQ_SUPPORT_DRAFT_EXISTS");
    }
    const row = { id, kind: "support-draft", storeId: context.actor.storeId, targetStoreId: storeId,
      ...businessOwnership(context), draft, savedAt: new Date().toISOString() };
    context.assertCurrent?.(); store.put(row); return row;
  });
}

export async function readSupport(db, input, context, exchange) {
  requireBusinessBinding(input.binding, context);
  const request = structuredClone(input.request); access(context, request);
  if (writes.has(request.action) || request.action === SUPPORT_ATTACHMENT_ACTIONS.put) fail();
  const response = await current(context, exchange(structuredClone(request)));
  if (request.action === SUPPORT_RELEASE_INFO_ACTION && !Object.hasOwn(response ?? {}, "scope")) fail("HQ_BUSINESS_SCOPE_CHANGED");
  const result = responseBody(request, response, context);
  if (triageActions.has(request.action)) validateTriageResponse(request, result, context);
  else if (groupActions.has(request.action)) validateGroupResponse(request, result, context);
  else if (releaseActions.has(request.action)) await current(context, validateReleaseResponse(request, result, context));
  else if (request.action === SUPPORT_ATTACHMENT_ACTIONS.get) validateSupportAttachmentResponse(request, result);
  else validateSupportResponse(request, result);
  context.assertCurrent?.(); return structuredClone(result);
}

export async function queueSupportRequest(db, input, context) {
  requireBusinessBinding(input.binding, context);
  const request = structuredClone(input.request), uploads = structuredClone(input.uploads ?? []); access(context, request);
  if (!writes.has(request.action)) fail();
  await current(context, validateUploads(uploads, context, request.action === "support.submit" ? request.attachments : []));
  return run(db, context, "readwrite", async store => {
    const id = requestId(context, request), old = await current(context, requestToPromise(store.get(id)));
    if (old) {
      requireRequestOwner(old, context);
      if (old.kind !== requestKind(request) || !same(old.request, request) || !same(old.uploads, uploads)) fail("HQ_ID_REUSED");
      return old;
    }
    const rows = await rowsFor(store, context);
    if (triageActions.has(request.action)) {
      if (pendingTriage(rows, context, request)) fail("HQ_SUPPORT_TRIAGE_PENDING");
    } else if (groupActions.has(request.action)) {
      if (pendingGroup(rows, context, request.groupId)) fail("HQ_SUPPORT_GROUP_PENDING");
    } else if (releaseActions.has(request.action)) {
      if (pendingRelease(rows, context, request)) fail("HQ_RELEASE_LINK_PENDING");
    } else if (pendingFor(rows, context, request.storeId, request.ticketId)) fail("HQ_SUPPORT_PENDING");
    if (request.action === "support.submit" && rows.some(row => row.kind === "support-request" && businessRowVisible(row, context)
      && row.targetStoreId === request.storeId && row.request.action === "support.submit" && row.request.ticketId === request.ticketId)) fail("HQ_SUPPORT_TICKET_EXISTS");
    const row = { id, kind: requestKind(request), storeId: context.actor.storeId, targetStoreId: request.storeId,
      ...(releaseActions.has(request.action) ? { sourceStoreId: request.release.storeId } : {}),
      ...businessOwnership(context), request, uploads, actorSnapshot: actorSnapshot(context), state: "pending", queuedAt: new Date().toISOString() };
    const draft = rows.find(item => item.id === draftId(context, request.storeId));
    context.assertCurrent?.(); store.add(row);
    if (request.action === "support.submit" && draft?.draft.ticketId === request.ticketId) {
      requireBusinessRow(draft, context); context.assertCurrent?.(); store.delete(draft.id);
    }
    return row;
  });
}

export async function settleSupportRequest(db, input, context, exchange) {
  requireBusinessBinding(input.binding, context); access(context);
  const row = await current(context, run(db, context, "readonly", store => current(context, requestToPromise(store.get(input.id)))));
  if (!row || !["support-request", "support-group-request", "support-release-request", "support-triage-request"].includes(row.kind)) fail("HQ_SUPPORT_NOT_FOUND");
  if (row.kind !== requestKind(row.request)) fail("HQ_SUPPORT_INVALID");
  requireRequestOwner(row, context); access(context, row.request);
  if (["acknowledged", "rejected"].includes(row.state)) return row;
  if (row.state !== "pending" || !writes.has(row.request.action)) fail("HQ_SUPPORT_INVALID");
  const update = patch => run(db, context, "readwrite", async store => {
    const saved = await current(context, requestToPromise(store.get(row.id)));
    if (!saved || saved.kind !== row.kind || !same(saved.request, row.request) || !same(saved.uploads, row.uploads)
      || !same(saved.actorSnapshot, row.actorSnapshot)) fail("HQ_ID_REUSED");
    requireRequestOwner(saved, context);
    if (["acknowledged", "rejected"].includes(saved.state)) return saved;
    if (saved.state !== "pending") fail("HQ_SUPPORT_INVALID");
    const next = { ...saved, ...patch };
    if (next.state === "acknowledged") delete next.code;
    context.assertCurrent?.(); store.put(next); return next;
  });
  try {
    await current(context, validateUploads(row.uploads, context, row.request.action === "support.submit" ? row.request.attachments : []));
    for (const { attachment, chunks } of row.uploads) {
      for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
        const digest = await current(context, hashBytes(new TextEncoder().encode(canonicalizeJson([
          row.request.storeId, row.request.ticketId, row.request.operationId, attachment.id, attachment.sha256, chunkIndex,
        ])), context));
        const operationId = `support-image-${digest}`;
        if (operationId.length > 128 || !directoryId(operationId)) fail("HQ_SUPPORT_ATTACHMENT_INVALID");
        const request = { action: SUPPORT_ATTACHMENT_ACTIONS.put, storeId: row.request.storeId, operationId,
          ticketId: row.request.ticketId, attachment, chunkIndex, data: chunks[chunkIndex] };
        access(context, request);
        const response = await current(context, exchange(structuredClone(request)));
        validateSupportAttachmentResponse(request, responseBody(request, response, context));
      }
    }
    access(context, row.request);
    const response = await current(context, exchange(structuredClone(row.request))), result = responseBody(row.request, response, context);
    if (triageActions.has(row.request.action)) validateTriageResponse(row.request, result, context);
    else if (groupActions.has(row.request.action)) validateGroupResponse(row.request, result, context);
    else if (releaseActions.has(row.request.action)) await current(context, validateReleaseResponse(row.request, result, context));
    else validateSupportResponse(row.request, result);
    if (!sameActor(result.receipt.actor, row.actorSnapshot)
      || supportCapacity(result.receipt.actor, context.centralBusiness.role) !== row.actorSnapshot.capacity) fail("HQ_SUPPORT_RESPONSE_INVALID");
    // A renewed verified master session may recover an older receipt. Preserve
    // its original session proof; current authority is checked by the exchange.
    return await current(context, update({ state: "acknowledged", result: structuredClone(result) }));
  } catch (error) {
    context.assertCurrent?.();
    const code = safeErrors.has(error?.code) ? error.code : "HQ_SUPPORT_RETRY_REQUIRED";
    // Only authenticated, terminal revision/assignee/reference rejections are
    // final. Fresh review and explicit approval create a different operation.
    const rejected = triageActions.has(row.request.action) ? code === "HQ_SUPPORT_TRIAGE_STALE" || code === "HQ_SUPPORT_NOT_FOUND"
      || code === "HQ_SUPPORT_ASSIGNEE_INVALID" && row.request.action === "support.defaults.set"
      : groupActions.has(row.request.action) ? groupRejections.has(code)
      : releaseActions.has(row.request.action) ? releaseRejections.has(code)
      : code === "HQ_SUPPORT_STALE" && ["support.reply", "support.confirm", "support.assign"].includes(row.request.action)
        || code === "HQ_SUPPORT_ASSIGNEE_INVALID" && row.request.action === "support.assign";
    await current(context, update({ code, ...(rejected ? { state: "rejected" } : {}) })); fail(code);
  }
}
