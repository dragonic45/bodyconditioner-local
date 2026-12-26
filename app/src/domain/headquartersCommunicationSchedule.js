import { directoryId } from "./headquartersDirectory.js";
import { canonicalizeJson } from "./deviceSync.js";
import { validateDocument, validateDocumentPublication, documentError as fail } from "./headquartersDocuments.js";

export const COMMUNICATION_SCHEDULE_SCHEMA = "BC-HQ-COMMUNICATION-SCHEDULE-1";
export const COMMUNICATION_SCHEDULE_ACTIONS = Object.freeze(["documents.schedule", "documents.scheduleGet", "documents.scheduleCancel", "documents.scheduleList"]);
const exact = (value, keys) => value && !Array.isArray(value) && Object.keys(value).sort().join() === [...keys].sort().join();
export const scheduleStampValid = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export function validateCommunicationScheduleRequest(request) {
  const fields = { "documents.schedule": ["operationId", "confirmed", "publishAt", "document"],
    "documents.scheduleGet": ["scheduleId"], "documents.scheduleCancel": ["scheduleId", "operationId", "confirmed"], "documents.scheduleList": ["afterId"] };
  const keys = fields[request?.action];
  if (!keys || !exact(request, ["action", "storeId", ...keys]) || !directoryId(request.storeId)
    || "operationId" in request && !directoryId(request.operationId) || "scheduleId" in request && !directoryId(request.scheduleId)
    || "afterId" in request && request.afterId !== null && !directoryId(request.afterId)) fail("HQ_SCHEDULE_INVALID");
  if ("confirmed" in request && request.confirmed !== true) fail("HQ_DOCUMENT_CONFIRM_REQUIRED");
  if (request.action === "documents.schedule") {
    if (!scheduleStampValid(request.publishAt)) fail("HQ_SCHEDULE_TIME_INVALID");
    validateDocument(request.document);
    if (!request.document.communication || request.document.category !== "notice") fail("HQ_SCHEDULE_INVALID");
  }
  return request;
}
export async function validateCommunicationSchedule(value) {
  if (!exact(value, ["schema", "scheduleId", "storeId", "publishAt", "document", "approvedBy", "createdAt", "revision", "state", "publishedResult", "cancelledAt", "heldCode"])
    || value.schema !== COMMUNICATION_SCHEDULE_SCHEMA || !directoryId(value.scheduleId) || !directoryId(value.storeId)
    || !scheduleStampValid(value.publishAt) || !scheduleStampValid(value.createdAt) || value.publishAt <= value.createdAt
    || !Number.isSafeInteger(value.revision) || value.revision < 1 || !["scheduled", "published", "cancelled", "held"].includes(value.state)
    || !exact(value.approvedBy, ["accountId", "name", "role", "localStaffId"]) || !directoryId(value.approvedBy.accountId)
    || !directoryId(value.approvedBy.localStaffId) || value.approvedBy.role !== "hq" || typeof value.approvedBy.name !== "string"
    || !value.approvedBy.name.trim() || value.approvedBy.name.length > 80) fail("HQ_SCHEDULE_RESPONSE_INVALID");
  validateCommunicationScheduleRequest({ action: "documents.schedule", storeId: value.storeId, operationId: value.scheduleId,
    confirmed: true, publishAt: value.publishAt, document: value.document });
  if (value.state === "scheduled" ? value.revision !== 1 : value.revision < 2) fail("HQ_SCHEDULE_RESPONSE_INVALID");
  if (value.state === "cancelled" ? !scheduleStampValid(value.cancelledAt) || value.cancelledAt < value.createdAt : value.cancelledAt !== null) fail("HQ_SCHEDULE_RESPONSE_INVALID");
  if (value.state === "held" ? !/^HQ_[A-Z0-9_]{1,96}$/.test(value.heldCode ?? "") : value.heldCode !== null) fail("HQ_SCHEDULE_RESPONSE_INVALID");
  if (value.state === "published") {
    const result = value.publishedResult;
    if (!exact(result, ["acknowledged", "operationId", "publication"]) || result.acknowledged !== true || result.operationId !== value.scheduleId) fail("HQ_SCHEDULE_RESPONSE_INVALID");
    await validateDocumentPublication(result.publication);
    if (canonicalizeJson(result.publication.document) !== canonicalizeJson(value.document)
      || canonicalizeJson(result.publication.publishedBy) !== canonicalizeJson(value.approvedBy)
      || result.publication.publishedAt < value.publishAt) fail("HQ_SCHEDULE_RESPONSE_INVALID");
  } else if (value.publishedResult !== null) fail("HQ_SCHEDULE_RESPONSE_INVALID");
  return value;
}
