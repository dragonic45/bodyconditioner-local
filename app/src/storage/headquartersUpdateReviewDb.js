import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { getStaffWorkRole, isMasterStoreActor } from "../domain/masterStoreAccess.js";
import { supportCapacity } from "../domain/headquartersSupport.js";
import { releaseRegistrationExact as exact } from "../domain/headquartersReleaseRegistration.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { UPDATE_REVIEW_WRITE_ACTIONS, validateUpdateReviewRequest, validateUpdateReviewResponse,
  updateReviewSame as same, updateReviewError as fail } from "../domain/headquartersUpdateReview.js";
import { businessBinding, businessOwnership, businessCacheId, businessRowVisible, requireBusinessBinding,
  requireBusinessRow, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

const kind = "update-review-request";
const terminal = new Set(["HQ_UPDATE_REVIEW_STALE", "HQ_UPDATE_REVIEW_EXISTS", "HQ_UPDATE_REVIEW_NOT_FOUND", "HQ_UPDATE_REVIEW_REFERENCE_CHANGED", "HQ_UPDATE_REVIEW_CURRENT_TRUST_REQUIRED", "HQ_ID_REUSED"]);
const access = (context, request = null) => {
  assertBusinessActor(context);
  const role = getStaffWorkRole(context.actor), central = context.centralBusiness;
  if (!businessBinding(context)) fail("HQ_DIRECTORY_LOGIN_REQUIRED");
  if (!["hq", "director"].includes(role) || central.role !== role) fail("HQ_FORBIDDEN");
  if (request) {
    validateUpdateReviewRequest(request);
    if (!central.storeIds.includes(request.storeId) || role === "director" && central.storeId !== request.storeId
      || request.action === "update.review.create" && (role !== "hq" || !central.storeIds.includes(request.release.storeId))
      || request.action === "update.review.respond" && role !== "director") fail("HQ_FORBIDDEN");
  }
};
const owner = context => {
  const master = isMasterStoreActor(context.actor), role = master ? "hq" : context.centralBusiness.role, accountId = businessBinding(context).accountId;
  return { accountId, localStaffId: role === "hq" ? accountId : context.actor.id, role,
    capacity: master ? "hq_master_store_representative" : role === "hq" ? "headquarters" : "store_representative" };
};
const current = async (context, work) => { try { return await work; } finally { context.assertCurrent?.(); } };
async function run(db, context, mode, work) {
  access(context); const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await current(context, work(tx.objectStore(S.businessOperations))); await current(context, done); return result; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); context.assertCurrent?.(); throw error; }
}
const rowsFor = (store, context) => current(context, requestToPromise(store.index("storeId").getAll(context.actor.storeId)));
function owned(row, context) {
  requireBusinessRow(row, context);
  if (row.kind !== kind || !same(row.actorSnapshot, owner(context)) || row.storeId !== context.actor.storeId
    || row.targetStoreId !== row.request.storeId || row.sourceStoreId !== (row.request.action === "update.review.create" ? row.request.release.storeId : null)) fail("HQ_BUSINESS_SCOPE_CHANGED");
  access(context, row.request);
}
function inputValid(input, fields, context) {
  if (!exact(input, ["binding", ...fields])) fail(); requireBusinessBinding(input.binding, context); access(context);
}
async function response(request, value, context) {
  context.assertCurrent?.();
  if (!Object.hasOwn(value ?? {}, "scope")) fail("HQ_BUSINESS_SCOPE_CHANGED");
  validateBusinessScope(value.scope, context, request.storeId); const { scope: _scope, ...result } = value;
  validateUpdateReviewResponse(request, result);
  if (result.receipt) {
    const r = result.receipt, who = owner(context);
    const bytes = await current(context, globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalizeJson(request))));
    const hash = [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
    if (r.organizationId !== businessBinding(context).organizationId || r.requestHash !== hash
      || !["accountId", "localStaffId", "role"].every(key => r.actor[key] === who[key])
      || supportCapacity(r.actor, context.centralBusiness.role) !== who.capacity) fail("HQ_UPDATE_REVIEW_RESPONSE_INVALID");
  }
  if (request.action === "update.review.get") {
    if (context.centralBusiness.role === "director" ? result.releaseReference !== null
      : !result.releaseReference || !context.centralBusiness.storeIds.includes(result.releaseReference.storeId)) fail("HQ_BUSINESS_SCOPE_CHANGED");
  }
  context.assertCurrent?.(); return structuredClone(result);
}

export async function loadUpdateReviewWorkspace(db, context) {
  assertBusinessActor(context);
  if (!businessBinding(context)) return { available: false, binding: null, role: null, storeId: null, stores: [], requests: [] };
  const rows = await run(db, context, "readonly", store => rowsFor(store, context));
  return { available: true, binding: structuredClone(businessBinding(context)), role: context.centralBusiness.role, storeId: context.centralBusiness.storeId,
    stores: structuredClone(context.centralBusiness.stores), requests: rows.filter(row => row.kind === kind && businessRowVisible(row, context)).map(row => structuredClone(row)) };
}
export async function readUpdateReview(_db, input, context, exchange) {
  inputValid(input, ["request"], context); const request = structuredClone(input.request); access(context, request);
  if (UPDATE_REVIEW_WRITE_ACTIONS.includes(request.action)) fail();
  const value = await current(context, exchange(request)); return response(request, value, context);
}
export async function queueUpdateReviewRequest(db, input, context) {
  inputValid(input, ["request"], context); const request = structuredClone(input.request); access(context, request);
  if (!UPDATE_REVIEW_WRITE_ACTIONS.includes(request.action)) fail();
  return run(db, context, "readwrite", async store => {
    const id = businessCacheId(kind, context, request.operationId), old = await current(context, requestToPromise(store.get(id)));
    if (old) { owned(old, context); if (!same(old.request, request)) fail("HQ_ID_REUSED"); return structuredClone(old); }
    const rows = await rowsFor(store, context);
    if (rows.some(row => row.kind === kind && row.state === "pending" && row.storeId === context.actor.storeId
      && row.businessActorId === context.actor.id && same(row.businessBinding, businessBinding(context))
      && row.targetStoreId === request.storeId && row.request?.requestId === request.requestId)) fail("HQ_UPDATE_REVIEW_PENDING");
    const row = { id, kind, storeId: context.actor.storeId, targetStoreId: request.storeId,
      sourceStoreId: request.action === "update.review.create" ? request.release.storeId : null,
      ...businessOwnership(context), actorSnapshot: owner(context), request, state: "pending", queuedAt: new Date().toISOString() };
    context.assertCurrent?.(); store.add(row); return structuredClone(row);
  });
}
export async function settleUpdateReviewRequest(db, input, context, exchange) {
  inputValid(input, ["id"], context);
  const row = await run(db, context, "readonly", store => current(context, requestToPromise(store.get(input.id))));
  if (!row || row.kind !== kind) fail("HQ_UPDATE_REVIEW_NOT_FOUND"); owned(row, context);
  if (["acknowledged", "rejected"].includes(row.state)) return structuredClone(row);
  if (row.state !== "pending" || !UPDATE_REVIEW_WRITE_ACTIONS.includes(row.request.action)) fail();
  const update = patch => run(db, context, "readwrite", async store => {
    const saved = await current(context, requestToPromise(store.get(row.id)));
    if (!saved || !same(saved.request, row.request) || !same(saved.actorSnapshot, row.actorSnapshot)) fail("HQ_ID_REUSED");
    owned(saved, context);
    if (["acknowledged", "rejected"].includes(saved.state)) return structuredClone(saved);
    if (saved.state !== "pending") fail();
    const next = { ...saved, ...patch }; if (next.state === "acknowledged") delete next.code;
    context.assertCurrent?.(); store.put(next); return structuredClone(next);
  });
  try {
    const result = await response(row.request, await current(context, exchange(structuredClone(row.request))), context);
    return await update({ state: "acknowledged", result });
  } catch (error) {
    context.assertCurrent?.();
    const code = /^(?:HQ_UPDATE_REVIEW_|HQ_(?:FORBIDDEN|AUTH_|DIRECTORY_|BUSINESS_SCOPE_CHANGED|AUTHORITY_|FEATURE_|PC_|ID_REUSED|SUPABASE_))/u.test(error?.code ?? "")
      ? error.code : "HQ_UPDATE_REVIEW_RETRY_REQUIRED";
    await update({ code, ...(terminal.has(code) ? { state: "rejected" } : {}) }); fail(code);
  }
}
