import { directoryId } from "./headquartersDirectory.js";
import { documentError as fail, documentHash, documentHashValid } from "./headquartersDocuments.js";
import { scheduleStampValid, validateCommunicationSchedule } from "./headquartersCommunicationSchedule.js";

export const SCHEDULED_NOTICE_PREVIEW_ACTIONS = Object.freeze(["documents.schedulePreviewList", "documents.schedulePreviewGet"]);
const exact = (v, keys) => v && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const revision = v => Number.isSafeInteger(v) && v > 0;
// Approved native IDs are opaque; preserve the existing business-scope contract.
const sourceStoreIdValid = value => typeof value === "string" && value === value.trim()
  && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
export function validateScheduledNoticePreviewRequest(request) {
  const keys = request?.action === SCHEDULED_NOTICE_PREVIEW_ACTIONS[0] ? ["afterId"]
    : request?.action === SCHEDULED_NOTICE_PREVIEW_ACTIONS[1] ? ["scheduleId"] : null;
  if (!keys || !exact(request, ["action", "storeId", ...keys]) || !directoryId(request.storeId)
    || "afterId" in request && request.afterId !== null && !directoryId(request.afterId)
    || "scheduleId" in request && !directoryId(request.scheduleId)) fail("HQ_SCHEDULE_INVALID");
  return request;
}
function validateContext(value, expectedScope) {
  const s = value.scope;
  if (!exact(s, ["schema", "organizationId", "storeId", "sourceStoreId"]) || s.schema !== "BC-HQ-BUSINESS-SCOPE-1"
    || ![s.organizationId, s.storeId].every(directoryId) || !sourceStoreIdValid(s.sourceStoreId) || !scheduleStampValid(value.checkedAt)
    || expectedScope && ["organizationId", "storeId", "sourceStoreId"].some(key => s[key] !== expectedScope[key])) fail("HQ_SCHEDULE_RESPONSE_INVALID");
}
export function validateScheduledNoticePreviewList(value, expectedScope) {
  if (!exact(value, ["scope", "checkedAt", "items", "nextAfterId"]) || !Array.isArray(value.items) || value.items.length > 25
    || value.nextAfterId !== null && !directoryId(value.nextAfterId)) fail("HQ_SCHEDULE_RESPONSE_INVALID");
  validateContext(value, expectedScope);
  let previous = null;
  for (const item of value.items) {
    if (!exact(item, ["scheduleId", "revision", "state", "publishAt", "documentId", "documentRevision", "documentHash", "scheduleHash", "previewAvailable"])
      || !directoryId(item.scheduleId) || !directoryId(item.documentId) || !revision(item.documentRevision) || !revision(item.revision)
      || !["scheduled", "published", "cancelled", "held"].includes(item.state) || (item.state === "scheduled" ? item.revision !== 1 : item.revision < 2)
      || typeof item.previewAvailable !== "boolean" || item.state !== "scheduled" && item.previewAvailable
      || !scheduleStampValid(item.publishAt) || !documentHashValid(item.documentHash) || !documentHashValid(item.scheduleHash)
      || previous !== null && item.scheduleId <= previous) fail("HQ_SCHEDULE_RESPONSE_INVALID");
    previous = item.scheduleId;
  }
  if (value.nextAfterId !== null && (value.items.length !== 25 || value.nextAfterId !== previous)) fail("HQ_SCHEDULE_RESPONSE_INVALID");
  return value;
}
export async function validateScheduledNoticePreviewGet(value, expectedScope) {
  if (!exact(value, ["scope", "checkedAt", "schedule", "scheduleHash", "documentHash"])) fail("HQ_SCHEDULE_RESPONSE_INVALID");
  validateContext(value, expectedScope);
  await validateCommunicationSchedule(value.schedule);
  if (value.schedule.storeId !== value.scope.storeId || value.schedule.state !== "scheduled"
    || value.schedule.document.communication?.kind !== "notice" || value.scheduleHash !== await documentHash(value.schedule)
    || value.documentHash !== await documentHash(value.schedule.document)) fail("HQ_SCHEDULE_RESPONSE_INVALID");
  return value;
}
