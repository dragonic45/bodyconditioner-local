import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { getStaffWorkRole } from "../domain/masterStoreAccess.js";
import { directoryId } from "../domain/headquartersDirectory.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { businessBinding, businessOwnership, businessCacheId, businessRowVisible, requireBusinessBinding,
  requireBusinessRow, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { CLOSE_REDELIVERY_ACTIONS, closeRedeliveryError as fail, validateCloseRedeliveryCandidate,
  validateCloseRedeliveryRequest, validateCloseRedeliveryResponse } from "../domain/headquartersCloseRedelivery.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

const kind = "close-redelivery-request";
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Object.keys(value).sort().join() === [...keys].sort().join();
const same = (left, right) => canonicalizeJson(left) === canonicalizeJson(right);
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const key = (context, request) => businessCacheId(kind, context, request.storeId, request.operationId);
const getRequest = request => ({ action: "closeRedelivery.get", storeId: request.storeId, operationId: request.operationId });
const safeCodes = new Set([
  "HQ_CLOSE_REDELIVERY_INVALID", "HQ_CLOSE_REDELIVERY_RESPONSE_INVALID", "HQ_CLOSE_REDELIVERY_RECORD_INVALID",
  "HQ_CLOSE_REDELIVERY_NOT_FOUND", "HQ_CLOSE_REDELIVERY_REPORT_CHANGED", "HQ_CLOSE_REDELIVERY_SOURCE_CHANGED",
  "HQ_CLOSE_REDELIVERY_CLEANUP_BLOCKED", "HQ_CLOSE_REDELIVERY_UNSUPPORTED_VARIANT", "HQ_CLOSE_REDELIVERY_UNAVAILABLE",
  "HQ_CLOSE_REDELIVERY_REQUESTER_CHANGED", "HQ_CLOSE_REDELIVERY_RETRY_REQUIRED", "HQ_ID_REUSED", "HQ_FORBIDDEN",
  "HQ_AUTH_FORBIDDEN", "HQ_AUTH_LOGIN_REQUIRED", "HQ_DIRECTORY_LOGIN_REQUIRED", "HQ_AUTHORITY_REVIEW_CHANGED",
  "HQ_BUSINESS_SCOPE_CHANGED", "HQ_CONNECTION_FAILED", "HQ_NOT_CONFIGURED", "HQ_PC_REQUEST_HOST_CHANGED",
  "HQ_FEATURE_CONFIGURATION_INVALID", "HQ_SOURCE_AUTHORITY_CHANGED", "HQ_CLOSE_DESTINATION_CHANGED", "HQ_AUTHORITY_LINK_REQUIRED",
]);
const safeCode = error => safeCodes.has(error?.code) ? error.code : "HQ_CLOSE_REDELIVERY_RETRY_REQUIRED";
const invalid = () => fail("HQ_CLOSE_REDELIVERY_RECORD_INVALID");

function localHeadquarters(context) {
  assertBusinessActor(context);
  if (getStaffWorkRole(context.actor) !== "hq") fail("HQ_FORBIDDEN");
  if (typeof context.assertCurrent !== "function") fail("HQ_BUSINESS_SCOPE_CHANGED");
}
function access(context, request = null) {
  localHeadquarters(context);
  const binding = businessBinding(context), central = context.centralBusiness;
  if (!binding) fail("HQ_DIRECTORY_LOGIN_REQUIRED");
  if (central.role !== "hq") fail("HQ_FORBIDDEN");
  if (!exact(binding, ["organizationId", "accountId", "authorizationVersion", "destinationId"])
    || ![binding.organizationId, binding.accountId].every(directoryId) || !Number.isSafeInteger(binding.authorizationVersion)
    || binding.authorizationVersion < 1 || !/^[a-f0-9]{64}$/.test(binding.destinationId)
    || !Array.isArray(central.storeIds) || !central.storeIds.every(directoryId)) fail("HQ_BUSINESS_SCOPE_CHANGED");
  if (request) {
    validateCloseRedeliveryRequest(request);
    if (!CLOSE_REDELIVERY_ACTIONS.includes(request.action)) fail();
    if (!central.storeIds.includes(request.storeId)) fail("HQ_FORBIDDEN");
  }
}
function checkpoint(context, expected, request = null) {
  access(context, request); requireBusinessBinding(expected, context);
  const binding = structuredClone(expected), identity = { id: context.actor.id, storeId: context.actor.storeId, deviceKind: context.deviceKind };
  return () => {
    access(context, request); requireBusinessBinding(binding, context);
    if (identity.id !== context.actor.id || identity.storeId !== context.actor.storeId || identity.deviceKind !== context.deviceKind)
      fail("HQ_BUSINESS_SCOPE_CHANGED");
  };
}
async function current(check, promise) {
  try { return await promise; } finally { check(); }
}
async function run(db, check, mode, work) {
  check(); const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
  try {
    const value = await current(check, work(tx.objectStore(S.businessOperations)));
    await current(check, done); return value;
  } catch (error) {
    try { tx.abort(); } catch {}
    await current(check, done.catch(() => {})); throw error;
  }
}
function candidateFor(request, report, context) {
  validateCloseRedeliveryCandidate(report);
  if (report.organizationId !== businessBinding(context).organizationId || report.storeId !== request.storeId) fail("HQ_BUSINESS_SCOPE_CHANGED");
  if (request.action === "closeRedelivery.request" && (request.reportId !== report.reportId || request.expectedReportHash !== report.reportHash)) fail("HQ_CLOSE_REDELIVERY_REPORT_CHANGED");
  return report;
}
function commandFor(command, row, context) {
  const report = row.report;
  if (command.organizationId !== businessBinding(context).organizationId || command.storeId !== row.request.storeId) fail("HQ_BUSINESS_SCOPE_CHANGED");
  if (command.operationId !== row.request.operationId || command.reportId !== report.reportId || command.reportHash !== report.reportHash
    || command.sourceHash !== report.sourceHash || !same(command.target, report.target) || !same(command.reference, report.reference)
    || command.recipient.deviceId !== report.deviceId || command.recipient.localStoreId !== report.localStoreId)
    fail("HQ_CLOSE_REDELIVERY_RESPONSE_INVALID");
}
function checkResult(request, response, context, row = null) {
  validateCloseRedeliveryResponse(request, response);
  if (request.action === "closeRedelivery.candidates") {
    for (const item of response.items) candidateFor(request, item.report, context);
  } else {
    if (response.request.organizationId !== businessBinding(context).organizationId) fail("HQ_BUSINESS_SCOPE_CHANGED");
    if (row) commandFor(response.request, row, context);
  }
  return response;
}
function responseBody(request, response, context) {
  // The business session verifies the same authenticated envelope. Requiring
  // it here also prevents an unscoped JSON body becoming a stored central ACK.
  validateBusinessScope(response?.scope, context, request.storeId);
  const { scope, ...body } = response; return structuredClone(body);
}
function assertRow(row, context) {
  if (!row || row.kind !== kind) fail("HQ_CLOSE_REDELIVERY_NOT_FOUND");
  requireBusinessRow(row, context); access(context, row.request);
  if (!exact(row, ["id", "kind", "storeId", "targetStoreId", "businessBinding", "businessActorId", "request", "report",
    "requestAck", "observation", "observedAt", "state", "code", "createdAt", "updatedAt"])
    || row.id !== key(context, row.request) || row.storeId !== context.actor.storeId || row.targetStoreId !== row.request.storeId
    || row.request.action !== "closeRedelivery.request" || !["pending", "request_saved"].includes(row.state)
    || row.code !== null && !safeCodes.has(row.code) || !stamp(row.createdAt) || !stamp(row.updatedAt)
    || row.observedAt !== null && !stamp(row.observedAt)) invalid();
  candidateFor(row.request, row.report, context);
  if (row.requestAck !== null) checkResult(row.request, row.requestAck, context, row);
  if (row.observation !== null) {
    checkResult(getRequest(row.request), row.observation, context, row);
    if (row.observedAt === null || row.requestAck && !same(row.requestAck.request, row.observation.request)) invalid();
  } else if (row.observedAt !== null) invalid();
  if ((row.state === "request_saved") !== (row.requestAck !== null || row.observation !== null)) invalid();
  return row;
}
async function loadRow(db, id, context, check) {
  if (typeof id !== "string" || !id) fail();
  const row = await current(check, run(db, check, "readonly", store => current(check, requestToPromise(store.get(id)))));
  return assertRow(row, context);
}
async function changeRow(db, original, context, check, change) {
  return run(db, check, "readwrite", async store => {
    const saved = assertRow(await current(check, requestToPromise(store.get(original.id))), context);
    if (!same(saved.request, original.request) || !same(saved.report, original.report)
      || original.requestAck && !same(saved.requestAck, original.requestAck)) fail("HQ_ID_REUSED");
    const patch = change(saved); if (!patch) return saved;
    const next = { ...saved, ...patch, updatedAt: new Date().toISOString() };
    assertRow(next, context); check(); await current(check, requestToPromise(store.put(next))); return next;
  });
}
function consistentObservation(previous, next) {
  // Append-only server evidence cannot legitimately regress when two reads
  // finish in the opposite order. Current cleanup/source observations remain
  // separate from the immutable PC receipt and execution result.
  if (previous && (!same(previous.request, next.request)
    || previous.pcReceivedAt !== null && previous.pcReceivedAt !== next.pcReceivedAt
    || previous.result !== null && !same(previous.result, next.result))) fail("HQ_CLOSE_REDELIVERY_RESPONSE_INVALID");
}
async function rememberObservation(db, row, result, context, check) {
  checkResult(getRequest(row.request), result, context, row);
  return changeRow(db, row, context, check, saved => {
    if (saved.requestAck && !same(saved.requestAck.request, result.request)) fail("HQ_CLOSE_REDELIVERY_RESPONSE_INVALID");
    consistentObservation(saved.observation, result);
    return { state: "request_saved", observation: structuredClone(result), observedAt: new Date().toISOString(), code: null };
  });
}
async function recordFailure(db, row, context, check, error) {
  check(); const code = safeCode(error);
  if (row) await current(check, changeRow(db, row, context, check, saved => {
    if (!same(saved.requestAck, row.requestAck) || !same(saved.observation, row.observation) || saved.observedAt !== row.observedAt) return null;
    return { code };
  }));
  fail(code);
}

export async function loadCloseRedeliveries(db, context) {
  localHeadquarters(context);
  if (!businessBinding(context)) return { available: false, binding: null, role: null, stores: [], requests: [] };
  const check = checkpoint(context, businessBinding(context));
  const rows = await current(check, run(db, check, "readonly", store => current(check,
    requestToPromise(store.index("storeId").getAll(context.actor.storeId)))));
  const requests = rows.filter(row => row.kind === kind && businessRowVisible(row, context)).map(row => assertRow(row, context));
  check(); return { available: true, binding: structuredClone(businessBinding(context)), role: "hq",
    stores: structuredClone(context.centralBusiness.stores), requests: structuredClone(requests) };
}

export async function prepareCloseRedelivery(db, input, context) {
  if (!exact(input, ["binding", "request", "report"])) fail();
  const request = structuredClone(input.request), report = structuredClone(input.report), check = checkpoint(context, input.binding, request);
  if (request.action !== "closeRedelivery.request") fail();
  candidateFor(request, report, context);
  // This prepares exactly one explicit HQ request. It neither sends nor creates
  // operation IDs, replacement reports, new approvals or remote execution.
  return run(db, check, "readwrite", async store => {
    const id = key(context, request), old = await current(check, requestToPromise(store.get(id)));
    if (old) {
      assertRow(old, context); if (!same(old.request, request) || !same(old.report, report)) fail("HQ_ID_REUSED"); return old;
    }
    const at = new Date().toISOString(), row = { id, kind, storeId: context.actor.storeId, targetStoreId: request.storeId,
      ...businessOwnership(context), request, report, requestAck: null, observation: null, observedAt: null,
      state: "pending", code: null, createdAt: at, updatedAt: at };
    assertRow(row, context); check(); await current(check, requestToPromise(store.add(row))); return row;
  });
}

export async function readCloseRedelivery(db, input, context, exchange) {
  if (!exact(input, ["binding", "request"])) fail();
  const request = structuredClone(input.request), check = checkpoint(context, input.binding, request);
  if (!["closeRedelivery.candidates", "closeRedelivery.get"].includes(request.action)) fail();
  let row = null;
  if (request.action === "closeRedelivery.get") {
    const saved = await current(check, run(db, check, "readonly", store => current(check, requestToPromise(store.get(key(context, request))))));
    if (saved) row = assertRow(saved, context);
  }
  try {
    const response = await current(check, exchange(structuredClone(request)));
    const result = checkResult(request, responseBody(request, response, context), context, row);
    if (row) await current(check, rememberObservation(db, row, result, context, check));
    check(); return structuredClone(result);
  } catch (error) { return recordFailure(db, row, context, check, error); }
}

export async function settleCloseRedelivery(db, input, context, exchange) {
  if (!exact(input, ["binding", "id"])) fail();
  const check = checkpoint(context, input.binding);
  let row = await current(check, loadRow(db, input.id, context, check));
  const checkRequest = () => { check(); access(context, row.request); };
  if (!row.requestAck) {
    try {
      checkRequest(); const response = await current(checkRequest, exchange(structuredClone(row.request)));
      const result = checkResult(row.request, responseBody(row.request, response, context), context, row);
      row = await current(checkRequest, changeRow(db, row, context, checkRequest, saved => {
        if (saved.requestAck && !same(saved.requestAck, result) || saved.observation && !same(saved.observation.request, result.request))
          fail("HQ_CLOSE_REDELIVERY_RESPONSE_INVALID");
        return saved.requestAck ? null : { state: "request_saved", requestAck: structuredClone(result), code: null };
      }));
    } catch (error) { return recordFailure(db, row, context, checkRequest, error); }
  }
  // request_saved means central admission only. Even after admission or a
  // completed PC result, an explicit settle only refreshes that same request.
  try {
    checkRequest(); const request = getRequest(row.request), response = await current(checkRequest, exchange(request));
    const result = checkResult(request, responseBody(request, response, context), context, row);
    return await current(checkRequest, rememberObservation(db, row, result, context, checkRequest));
  } catch (error) { return recordFailure(db, row, context, checkRequest, error); }
}
