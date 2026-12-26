import { directoryId } from "./headquartersDirectory.js";
import { closeIdValid, businessDateValid } from "./dailyCloseContract.js";
import { validateCloseDeliveryTarget } from "./dailyCloseDelivery.js";
import { canonicalizeJson } from "./deviceSync.js";
import { dailyCloseTextHash } from "./dailyCloseSourceBasis.js";

export const CLOSE_REDELIVERY_CANDIDATE_SCHEMA = "BC-HQ-CLOSE-REDELIVERY-CANDIDATE-1";
export const CLOSE_REDELIVERY_REQUEST_SCHEMA = "BC-HQ-CLOSE-REDELIVERY-REQUEST-1";
export const CLOSE_REDELIVERY_RESULT_SCHEMA = "BC-HQ-CLOSE-REDELIVERY-RESULT-1";
export const CLOSE_REDELIVERY_PC_SCHEMA = "BC-HQ-CLOSE-REDELIVERY-PC-1";
export const CLOSE_REDELIVERY_PAGE_SIZE = 25;
export const CLOSE_REDELIVERY_ACTIONS = Object.freeze(["closeRedelivery.candidates", "closeRedelivery.request", "closeRedelivery.get"]);
export const CLOSE_REDELIVERY_PC_ACTIONS = Object.freeze(["report", "pull", "received", "result"]);
export const CLOSE_REDELIVERY_REFERENCE_STATES = Object.freeze(["current", "source_changed", "cleanup_blocked", "unsupported_variant", "unavailable"]);
export const closeRedeliveryError = (code = "HQ_CLOSE_REDELIVERY_INVALID") => { throw Object.assign(new Error(code), { code }); };
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join();
const hash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
// Original local authority IDs follow the existing snapshot's opaque contract;
// only central directory IDs use the narrower directoryId syntax.
const sourceId = value => typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
const stamp = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
const positive = value => Number.isSafeInteger(value) && value > 0;
const equal = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const fail = closeRedeliveryError;
export const closeRedeliveryHash = value => dailyCloseTextHash(canonicalizeJson(value));
const codes = new Set([
  "HQ_CLOSE_REDELIVERY_UNAVAILABLE", "HQ_CLOSE_REDELIVERY_EXECUTION_UNKNOWN", "HQ_CLOSE_REDELIVERY_REQUESTER_CHANGED",
  "HQ_CLOSE_REDELIVERY_RESULT_RECORDED", "HQ_CLOSE_REDELIVERY_SOURCE_CHANGED", "HQ_CLOSE_REDELIVERY_CLEANUP_BLOCKED",
  "HQ_CLOSE_REDELIVERY_UNSUPPORTED_VARIANT", "HQ_CUSTODY_BUSY", "HQ_CLOSE_PREDECESSOR_REQUIRED", "HQ_CUSTODY_CLOSED",
  "HQ_CUSTODY_MISSING", "HQ_CUSTODY_ORIGINAL_UNAVAILABLE", "HQ_CUSTODY_APPROVAL_CHANGED", "HQ_DAILY_SEND_FENCED",
  "HQ_CLOSE_DESTINATION_CHANGED", "HQ_CUSTODY_INTEGRITY_FAILED", "HQ_CUSTODY_PERSISTENCE_FAILED", "HQ_CONNECTION_FAILED",
  "HQ_NOT_CONFIGURED", "HQ_CUSTODY_UNAVAILABLE", "DAILY_CLOSE_RECEIPT_MISMATCH", "HQ_CUSTODY_CENTRAL_REVIEW_REQUIRED",
  "HQ_CUSTODY_ORIGINAL_REAPPEARED", "HQ_RETAINED_DELIVERY_REVIEW_REQUIRED", "HQ_DAILY_RETAINED_REQUIRED",
  "HQ_SOURCE_AUTHORITY_CHANGED", "HQ_AUTHORITY_REVIEW_CHANGED", "HQ_AUTH_FORBIDDEN", "HQ_FORBIDDEN",
  "HQ_AUTHORITY_LINK_REQUIRED", "HQ_DIRECTORY_LOGIN_REQUIRED", "HQ_CLOSE_AUTHOR_CHANGED", "HQ_CLOSE_SIGNATURE_INVALID",
]);
export const safeCloseRedeliveryCode = code => code == null ? null : codes.has(code) ? code : "HQ_CLOSE_REDELIVERY_UNAVAILABLE";
const codeValid = value => value === null || codes.has(value);
function target(value, organizationId, storeId) {
  try { validateCloseDeliveryTarget(value); } catch { fail(); }
  if (value.organizationId !== organizationId || value.storeId !== storeId) fail();
}
export function validateCloseRedeliveryRecipient(value) {
  if (!exact(value, ["pcId", "deviceId", "localStoreId"]) || !directoryId(value.pcId) || ![value.deviceId, value.localStoreId].every(sourceId)) fail();
  return value;
}
export function validateCloseRedeliveryReference(value) {
  if (!exact(value, ["closeId", "businessDate", "revision", "originalHash", "approvalHash"])
    || !closeIdValid(value.closeId) || !businessDateValid(value.businessDate) || !positive(value.revision)
    || !hash(value.originalHash) || !hash(value.approvalHash)) fail();
  return value;
}
function validateHashed(value, field) {
  const { [field]: digest, ...body } = value;
  if (!hash(digest) || closeRedeliveryHash(body) !== digest) fail();
}
export function validateCloseRedeliveryCandidate(value) {
  if (!exact(value, ["schema", "reportId", "observedAt", "organizationId", "storeId", "deviceId", "localStoreId", "sourceHash", "target", "reference", "observation", "reportHash"])
    || value.schema !== CLOSE_REDELIVERY_CANDIDATE_SCHEMA || ![value.reportId, value.organizationId, value.storeId].every(directoryId)
    || ![value.deviceId, value.localStoreId].every(sourceId)
    || !stamp(value.observedAt) || !hash(value.sourceHash)) fail();
  target(value.target, value.organizationId, value.storeId); validateCloseRedeliveryReference(value.reference);
  const o = value.observation;
  if (!exact(o, ["state", "attempts", "code", "nextAttemptAt"]) || !["pending", "failed", "held", "acknowledged"].includes(o.state)
    || !Number.isSafeInteger(o.attempts) || o.attempts < 0 || !codeValid(o.code) || o.nextAttemptAt !== null && !stamp(o.nextAttemptAt)
    || o.state === "acknowledged" && o.code !== null) fail();
  validateHashed(value, "reportHash"); return value;
}
export function validateCloseRedeliveryCommand(value) {
  if (!exact(value, ["schema", "operationId", "organizationId", "storeId", "reportId", "reportHash", "sourceHash", "target", "reference", "recipient", "requestedAt", "requestHash"])
    || value.schema !== CLOSE_REDELIVERY_REQUEST_SCHEMA || ![value.operationId, value.organizationId, value.storeId, value.reportId].every(directoryId)
    || ![value.reportHash, value.sourceHash].every(hash) || !stamp(value.requestedAt)) fail();
  target(value.target, value.organizationId, value.storeId); validateCloseRedeliveryReference(value.reference); validateCloseRedeliveryRecipient(value.recipient);
  validateHashed(value, "requestHash"); return value;
}
export function validateCloseRedeliveryReceipt(value, command) {
  const ref = command.reference, dest = command.target;
  if (!exact(value, ["acknowledged", "id", "revision", "hash", "receivedAt", "delivery"]) || value.acknowledged !== true
    || value.id !== ref.closeId || value.revision !== ref.revision || value.hash !== ref.originalHash || !stamp(value.receivedAt)
    || !exact(value.delivery, ["organizationId", "storeId", "audienceId", "approvalHash"])
    || value.delivery.organizationId !== dest.organizationId || value.delivery.storeId !== dest.storeId
    || value.delivery.audienceId !== dest.audienceId || value.delivery.approvalHash !== ref.approvalHash) fail();
  return value;
}
export function validateCloseRedeliveryResult(value, command = null) {
  if (!exact(value, ["schema", "operationId", "requestHash", "recipient", "sourceHash", "closeId", "approvalHash", "target", "finishedAt", "state", "attempted", "code", "receipt", "resultHash"])
    || value.schema !== CLOSE_REDELIVERY_RESULT_SCHEMA || !directoryId(value.operationId) || !closeIdValid(value.closeId)
    || ![value.requestHash, value.sourceHash, value.approvalHash].every(hash) || !stamp(value.finishedAt)
    || !["acknowledged", "pending", "failed", "execution_unknown"].includes(value.state) || !codeValid(value.code)) fail();
  validateCloseRedeliveryRecipient(value.recipient);
  try { validateCloseDeliveryTarget(value.target); } catch { fail(); }
  if (value.state === "execution_unknown" ? value.attempted !== null || value.code !== "HQ_CLOSE_REDELIVERY_EXECUTION_UNKNOWN"
    : typeof value.attempted !== "boolean") fail();
  if (value.state === "acknowledged" ? value.receipt === null || value.code !== null : value.receipt !== null) fail();
  // These outcomes occur before any additional send; a transport outcome may
  // never be rewritten to one of them to hide that execution already started.
  if (["HQ_CUSTODY_BUSY", "HQ_CLOSE_PREDECESSOR_REQUIRED"].includes(value.code) && (value.state !== "pending" || value.attempted !== false)) fail();
  if (command) {
    validateCloseRedeliveryCommand(command);
    if (value.operationId !== command.operationId || value.requestHash !== command.requestHash || value.sourceHash !== command.sourceHash
      || !equal(value.recipient, command.recipient) || value.closeId !== command.reference.closeId || value.approvalHash !== command.reference.approvalHash
      || !equal(value.target, command.target)) fail();
  }
  if (value.receipt !== null) validateCloseRedeliveryReceipt(value.receipt, command ?? {
    reference: { closeId: value.closeId, revision: value.receipt?.revision, originalHash: value.receipt?.hash, approvalHash: value.approvalHash }, target: value.target,
  });
  if (value.receipt !== null && (!positive(value.receipt.revision) || !hash(value.receipt.hash))) fail();
  validateHashed(value, "resultHash"); return value;
}
export function validateCloseRedeliveryRequest(request) {
  const hqFields = {
    "closeRedelivery.candidates": ["cursor"], "closeRedelivery.request": ["operationId", "reportId", "expectedReportHash", "confirmed"],
    "closeRedelivery.get": ["operationId"],
  };
  if (CLOSE_REDELIVERY_ACTIONS.includes(request?.action)) {
    if (!exact(request, ["action", "storeId", ...hqFields[request.action]]) || !directoryId(request.storeId)) fail();
    if (request.action === "closeRedelivery.candidates") { if (request.cursor !== null && !directoryId(request.cursor)) fail(); }
    else if (!directoryId(request.operationId)) fail();
    if (request.action === "closeRedelivery.request" && (!directoryId(request.reportId) || !hash(request.expectedReportHash) || request.confirmed !== true)) fail();
  } else {
    const fields = { report: ["report"], pull: ["operationId", "cursor"], received: ["operationId", "requestHash"], result: ["result"] };
    if (!CLOSE_REDELIVERY_PC_ACTIONS.includes(request?.action) || !exact(request, ["schema", "action", "organizationId", "storeId", "deviceId", "localStoreId", "sourceHash", ...fields[request.action]])
      || request.schema !== CLOSE_REDELIVERY_PC_SCHEMA || ![request.organizationId, request.storeId].every(directoryId)
      || ![request.deviceId, request.localStoreId].every(sourceId) || !hash(request.sourceHash)) fail();
    if (request.action === "report") {
      validateCloseRedeliveryCandidate(request.report);
      if (["organizationId", "storeId", "deviceId", "localStoreId", "sourceHash"].some(key => request[key] !== request.report[key])) fail();
    } else if (request.action === "result") {
      validateCloseRedeliveryResult(request.result);
      if (request.result.target.organizationId !== request.organizationId || request.result.target.storeId !== request.storeId
        || request.result.recipient.deviceId !== request.deviceId || request.result.recipient.localStoreId !== request.localStoreId || request.result.sourceHash !== request.sourceHash) fail();
    } else if (request.action === "received") {
      if (!directoryId(request.operationId) || !hash(request.requestHash)) fail();
    } else if ((request.operationId !== null && !directoryId(request.operationId)) || (request.cursor !== null && !directoryId(request.cursor))
      || request.operationId !== null && request.cursor !== null) fail();
  }
  return request;
}
export function validateCloseRedeliveryInspection(value, command) {
  if (!exact(value, ["state", "receipt"]) || !CLOSE_REDELIVERY_REFERENCE_STATES.includes(value.state)) fail();
  if (value.receipt !== null) validateCloseRedeliveryReceipt(value.receipt, command);
  return value;
}
export function validateCloseRedeliveryView(value) {
  if (!exact(value, ["request", "pcReceivedAt", "result", "execution", "central"])) fail();
  const command = validateCloseRedeliveryCommand(value.request);
  if (value.pcReceivedAt !== null && !stamp(value.pcReceivedAt)) fail();
  if (!exact(value.execution, ["allowed", "code"]) || typeof value.execution.allowed !== "boolean" || !codeValid(value.execution.code)
    || value.execution.allowed && value.execution.code !== null || !value.execution.allowed && value.execution.code === null) fail();
  validateCloseRedeliveryInspection(value.central, command);
  if (value.result !== null) {
    if (!exact(value.result, ["result", "receivedAt", "centralConfirmed"]) || !stamp(value.result.receivedAt) || typeof value.result.centralConfirmed !== "boolean") fail();
    validateCloseRedeliveryResult(value.result.result, command);
    if (value.pcReceivedAt === null || value.execution.allowed || value.result.centralConfirmed && value.result.result.state !== "acknowledged") fail();
  }
  return value;
}
export function validateCloseRedeliveryResponse(request, response) {
  validateCloseRedeliveryRequest(request);
  try {
    if (request.action === "closeRedelivery.candidates") {
      if (!exact(response, ["items", "nextCursor"]) || !Array.isArray(response.items) || response.items.length > CLOSE_REDELIVERY_PAGE_SIZE) fail();
      let after = request.cursor ?? "";
      for (const item of response.items) {
        if (!exact(item, ["report", "receivedAt"]) || !stamp(item.receivedAt)) fail();
        validateCloseRedeliveryCandidate(item.report);
        if (item.report.storeId !== request.storeId || item.report.reportId <= after) fail(); after = item.report.reportId;
      }
      if (response.nextCursor !== null && (response.items.length !== CLOSE_REDELIVERY_PAGE_SIZE || response.nextCursor !== after)) fail();
    } else if (request.action === "closeRedelivery.request") {
      if (!exact(response, ["acknowledged", "state", "request"]) || response.acknowledged !== true || response.state !== "request_saved") fail();
      const c = validateCloseRedeliveryCommand(response.request);
      if (c.storeId !== request.storeId || c.operationId !== request.operationId || c.reportId !== request.reportId || c.reportHash !== request.expectedReportHash) fail();
    } else if (request.action === "closeRedelivery.get") {
      validateCloseRedeliveryView(response);
      if (response.request.storeId !== request.storeId || response.request.operationId !== request.operationId) fail();
    } else if (request.action === "report") {
      if (!exact(response, ["acknowledged", "state", "reportId", "reportHash", "receivedAt"]) || response.acknowledged !== true || response.state !== "report_saved"
        || response.reportId !== request.report.reportId || response.reportHash !== request.report.reportHash || !stamp(response.receivedAt)) fail();
    } else if (request.action === "pull") {
      if (!exact(response, ["items", "nextCursor"]) || !Array.isArray(response.items) || response.items.length > (request.operationId === null ? CLOSE_REDELIVERY_PAGE_SIZE : 1)) fail();
      let after = request.cursor ?? "";
      for (const item of response.items) {
        validateCloseRedeliveryView(item); const c = item.request;
        if (c.organizationId !== request.organizationId || c.storeId !== request.storeId || c.recipient.deviceId !== request.deviceId
          || c.recipient.localStoreId !== request.localStoreId || c.sourceHash !== request.sourceHash || c.operationId <= after
          || request.operationId !== null && c.operationId !== request.operationId) fail(); after = c.operationId;
      }
      if (response.nextCursor !== null && (request.operationId !== null || response.items.length !== CLOSE_REDELIVERY_PAGE_SIZE || response.nextCursor !== after)) fail();
    } else {
      const isResult = request.action === "result", operationId = isResult ? request.result.operationId : request.operationId;
      if (!exact(response, ["acknowledged", "state", "operationId", "requestHash", ...(isResult ? ["resultHash", "centralConfirmed"] : []), "receivedAt"])
        || response.acknowledged !== true || response.state !== (isResult ? "result_recorded" : "pc_received") || response.operationId !== operationId
        || response.requestHash !== (isResult ? request.result.requestHash : request.requestHash) || !stamp(response.receivedAt)) fail();
      if (isResult && (response.resultHash !== request.result.resultHash || typeof response.centralConfirmed !== "boolean"
        || response.centralConfirmed && request.result.state !== "acknowledged")) fail();
    }
    return response;
  } catch { fail("HQ_CLOSE_REDELIVERY_RESPONSE_INVALID"); }
}
