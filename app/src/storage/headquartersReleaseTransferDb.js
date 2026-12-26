import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { getStaffWorkRole, isMasterStoreActor } from "../domain/masterStoreAccess.js";
import { directoryId } from "../domain/headquartersDirectory.js";
import { releaseRegistrationExact as exact, releaseRegistrationHashValid as hash } from "../domain/headquartersReleaseRegistration.js";
import { validateReleaseTransferRequest, validateReleaseTransferResponse, releaseTransferSame as same, releaseTransferError as fail } from "../domain/headquartersReleaseTransfer.js";
import { businessBinding, businessOwnership, businessCacheId, businessRowVisible, requireBusinessBinding, requireBusinessRow, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { validateReceivedFileVerification, RECEIVED_FILE_VERIFICATION_TERMINAL_STATES } from "../domain/headquartersReceivedFileVerification.js";

const kind = "release-transfer-job";
const current = async (context, promise) => { try { return await promise; } finally { context.assertCurrent?.(); } };
function access(context, request = null, direction = null) {
  assertBusinessActor(context);
  const role = getStaffWorkRole(context.actor), central = context.centralBusiness;
  if (!businessBinding(context)) fail("HQ_DIRECTORY_LOGIN_REQUIRED");
  if (!["hq", "director"].includes(role) || central.role !== role) fail("HQ_FORBIDDEN");
  if (request && (!central.storeIds.includes(request.storeId) || role === "director" && central.storeId !== request.storeId
    || request.release && !central.storeIds.includes(request.release.storeId))) fail("HQ_FORBIDDEN");
  if (direction && (direction === "upload" ? role !== "hq" : role !== "director")) fail("HQ_FORBIDDEN");
}
const owner = context => ({ role: context.centralBusiness.role, master: isMasterStoreActor(context.actor) });
function validateStart(value) {
  if (!exact(value, ["direction", "request", ...(value?.direction === "upload" ? ["verificationJobId", "candidateId"] : [])])
    || !["upload", "download"].includes(value.direction)) fail();
  const action = value.direction === "upload" ? "release.transfer.prepareUpload" : "release.transfer.prepareDownload";
  if (Object.hasOwn(value.request ?? {}, "action") || Object.hasOwn(value.request ?? {}, "jobId")) fail();
  validateReleaseTransferRequest({ ...value.request, action, jobId: "journal-pending-job" });
  if (value.direction === "upload" && (!hash(value.verificationJobId) || !directoryId(value.candidateId))) fail();
  return value;
}
function checkInput(input, fields, context) {
  if (!exact(input, ["binding", ...fields])) fail(); requireBusinessBinding(input.binding, context); access(context);
}
async function run(db, context, mode, work) {
  access(context); const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
  try { const value = await current(context, work(tx.objectStore(S.businessOperations))); await current(context, done); return value; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); context.assertCurrent?.(); throw error; }
}
function owned(row, context) {
  requireBusinessRow(row, context);
  validateStart(row.input);
  if (row.kind !== kind || row.storeId !== context.actor.storeId || row.targetStoreId !== row.input.request.storeId
    || row.sourceStoreId !== (row.input.request.release?.storeId ?? null) || !same(row.actorSnapshot, owner(context))
    || row.id !== businessCacheId(kind, context, row.input.request.operationId) || row.jobId !== null && !hash(row.jobId)) fail("HQ_BUSINESS_SCOPE_CHANGED");
  access(context, row.input.request, row.input.direction);
  if (Object.hasOwn(row, "checks")) {
    if (!Array.isArray(row.checks) || row.input.direction !== "download" || !hash(row.jobId)) fail("HQ_RELEASE_TRANSFER_INVALID");
    const seen = new Set();
    for (const check of row.checks) {
      if (!exact(check, ["operationId", "queuedAt", "result"]) || !directoryId(check.operationId) || seen.has(check.operationId)
        || typeof check.queuedAt !== "string" || !Number.isFinite(Date.parse(check.queuedAt)) || new Date(check.queuedAt).toISOString() !== check.queuedAt) fail("HQ_RELEASE_TRANSFER_INVALID");
      seen.add(check.operationId);
      if (check.result !== null) validateReceivedFileVerification(check.result, { jobId: row.jobId, operationId: check.operationId });
    }
  }
  return row;
}
const rowsFor = (store, context) => current(context, requestToPromise(store.index("storeId").getAll(context.actor.storeId)));

export async function loadReleaseTransferWorkspace(db, context) {
  assertBusinessActor(context);
  if (!businessBinding(context)) return { available: false, binding: null, role: null, storeId: null, stores: [], jobs: [] };
  const rows = await run(db, context, "readonly", store => rowsFor(store, context));
  const jobs = rows.filter(row => row.kind === kind && businessRowVisible(row, context)).map(row => structuredClone(owned(row, context)));
  return { available: true, binding: structuredClone(businessBinding(context)), role: context.centralBusiness.role,
    storeId: context.centralBusiness.storeId, stores: structuredClone(context.centralBusiness.stores), jobs };
}
export async function readReleaseTransfer(_db, input, context, exchange) {
  checkInput(input, ["request"], context); const request = structuredClone(input.request);
  validateReleaseTransferRequest(request); access(context, request);
  if (!["release.transfer.list", "release.transfer.get"].includes(request.action)) fail();
  const value = await current(context, exchange(request));
  validateBusinessScope(value?.scope, context, request.storeId); const { scope: _scope, ...result } = value;
  validateReleaseTransferResponse(request, result); context.assertCurrent?.(); return structuredClone(result);
}
export async function queueReleaseTransferJob(db, input, context) {
  const fields = ["direction", "request", ...(input?.direction === "upload" ? ["verificationJobId", "candidateId"] : [])];
  checkInput(input, fields, context); const { binding: _binding, ...value } = structuredClone(input); validateStart(value); access(context, value.request, value.direction);
  return run(db, context, "readwrite", async store => {
    const id = businessCacheId(kind, context, value.request.operationId), old = await current(context, requestToPromise(store.get(id)));
    if (old) { owned(old, context); if (!same(old.input, value)) fail("HQ_ID_REUSED"); return structuredClone(old); }
    const rows = await rowsFor(store, context);
    if (rows.some(row => row.kind === kind && businessRowVisible(row, context) && row.input?.request.transferId === value.request.transferId
      && row.input.direction === value.direction && (value.direction === "upload" || row.input.request.receiveId === value.request.receiveId))) fail("HQ_ID_REUSED");
    const row = { id, kind, storeId: context.actor.storeId, targetStoreId: value.request.storeId, sourceStoreId: value.request.release?.storeId ?? null,
      ...businessOwnership(context), actorSnapshot: owner(context), input: value, jobId: null, queuedAt: new Date().toISOString() };
    context.assertCurrent?.(); store.add(row); return structuredClone(row);
  });
}
export async function rememberReleaseTransferJob(db, input, context) {
  checkInput(input, ["id", "jobId"], context); if (typeof input.id !== "string" || !hash(input.jobId)) fail();
  return run(db, context, "readwrite", async store => {
    const row = await current(context, requestToPromise(store.get(input.id))); if (!row) fail("HQ_RELEASE_TRANSFER_NOT_FOUND"); owned(row, context);
    if (row.jobId !== null && row.jobId !== input.jobId) fail("HQ_ID_REUSED");
    const next = { ...row, jobId: input.jobId }; context.assertCurrent?.(); store.put(next); return structuredClone(next);
  });
}

export async function queueReleaseTransferFileVerification(db, input, context) {
  checkInput(input, ["id", "operationId"], context);
  if (typeof input.id !== "string" || !directoryId(input.operationId)) fail("HQ_RELEASE_TRANSFER_INVALID");
  return run(db, context, "readwrite", async store => {
    const row = await current(context, requestToPromise(store.get(input.id))); if (!row) fail("HQ_RELEASE_TRANSFER_NOT_FOUND"); owned(row, context);
    if (row.input.direction !== "download" || !hash(row.jobId)) fail("HQ_FORBIDDEN");
    if ((row.checks ?? []).some(check => check.operationId === input.operationId)) return structuredClone(row);
    const rows = await rowsFor(store, context);
    if (rows.some(other => other.kind === kind && businessRowVisible(other, context) && (other.checks ?? []).some(check => check.operationId === input.operationId))) fail("HQ_ID_REUSED");
    const next = { ...row, checks: [...(row.checks ?? []), { operationId: input.operationId, queuedAt: new Date().toISOString(), result: null }] };
    context.assertCurrent?.(); store.put(next); return structuredClone(next);
  });
}

export async function rememberReleaseTransferFileVerification(db, input, context, verification) {
  checkInput(input, ["id", "operationId"], context);
  if (typeof input.id !== "string" || !directoryId(input.operationId) || typeof verification?.fileVerificationResult !== "function") fail("HQ_RELEASE_TRANSFER_INVALID");
  const row = await run(db, context, "readonly", async store => {
    const value = await current(context, requestToPromise(store.get(input.id))); if (!value) fail("HQ_RELEASE_TRANSFER_NOT_FOUND"); return structuredClone(owned(value, context));
  });
  if (row.input.direction !== "download" || !row.checks?.some(check => check.operationId === input.operationId)) fail("HQ_FORBIDDEN");
  // The renderer supplies only identity. A fresh authenticated native read owns
  // the observed result; renderer-provided success or paths cannot be persisted.
  const result = structuredClone(await current(context, verification.fileVerificationResult({ binding: structuredClone(businessBinding(context)), jobId: row.jobId, operationId: input.operationId })));
  validateReceivedFileVerification(result, { jobId: row.jobId, operationId: input.operationId });
  return run(db, context, "readwrite", async store => {
    const saved = await current(context, requestToPromise(store.get(input.id))); if (!saved) fail("HQ_RELEASE_TRANSFER_NOT_FOUND"); owned(saved, context);
    if (saved.jobId !== row.jobId) fail("HQ_ID_REUSED");
    const check = saved.checks?.find(item => item.operationId === input.operationId); if (!check) fail("HQ_FORBIDDEN");
    if (check.result && (check.result.checkId !== result.checkId || check.result.startedAt !== result.startedAt || !same(check.result.file, result.file)
      || RECEIVED_FILE_VERIFICATION_TERMINAL_STATES.includes(check.result.state) && !same(check.result, result))) fail("HQ_RECEIVED_FILE_VERIFICATION_RESPONSE_INVALID");
    const next = { ...saved, checks: saved.checks.map(item => item.operationId === input.operationId ? { ...item, result } : item) };
    context.assertCurrent?.(); store.put(next); return structuredClone(next);
  });
}
