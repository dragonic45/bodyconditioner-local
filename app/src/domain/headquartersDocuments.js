import { canonicalizeJson } from "./deviceSync.js";
import { directoryId } from "./headquartersDirectory.js";
import { validateCommunication } from "./headquartersCommunications.js";
import { COMMUNICATION_SCHEDULE_ACTIONS, validateCommunicationScheduleRequest } from "./headquartersCommunicationSchedule.js";
import { SCHEDULED_NOTICE_PREVIEW_ACTIONS, validateScheduledNoticePreviewRequest } from "./scheduledNoticePreview.js";

export const DOCUMENT_SCHEMA = "BC-HQ-DOCUMENT-1";
export const DOCUMENT_CATEGORIES = Object.freeze({ notice: "운영 안내", terms: "서비스 이용 조건", privacy: "개인정보 처리 안내",
  employee_notice: "직원 정보 처리 안내", store_processing: "본사·매장 처리 약정", subscription: "구독 조건", licenses: "저작권·외부 구성요소 안내" });
export const documentError = (code = "HQ_DOCUMENT_INVALID") => { throw Object.assign(new Error(code), { code }); };
const exact = (v, keys) => v && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const text = (v, n) => typeof v === "string" && v.trim().length > 0 && v.length <= n && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v);
export const documentHashValid = v => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const rev = v => Number.isSafeInteger(v) && v > 0;
const stamp = v => typeof v === "string" && Number.isFinite(Date.parse(v));
export async function documentHash(value) {
  const bytes = new TextEncoder().encode(canonicalizeJson(value));
  return [...new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes))].map(b => b.toString(16).padStart(2, "0")).join("");
}
export function validateDocument(document) {
  if (!exact(document, ["schema", "id", "revision", "previousHash", "title", "category", "body", "items", ...(Object.hasOwn(document ?? {}, "communication") ? ["communication"] : [])])
    || document.schema !== DOCUMENT_SCHEMA || !directoryId(document.id) || !rev(document.revision)
    || (document.revision === 1 ? document.previousHash !== null : !documentHashValid(document.previousHash))
    || !text(document.title, 120) || !Object.hasOwn(DOCUMENT_CATEGORIES, document.category) || !text(document.body, 48000)
    || !Array.isArray(document.items) || document.items.length > 12) documentError();
  if (Object.hasOwn(document, "communication")) {
    validateCommunication(document.communication);
    if (document.category !== "notice" || document.items.length) documentError();
  }
  const ids = new Set();
  for (const item of document.items) {
    if (!exact(item, ["id", "label", "required"]) || !directoryId(item.id) || ids.has(item.id)
      || !text(item.label, 1000) || typeof item.required !== "boolean") documentError();
    ids.add(item.id);
  }
  // Store representatives may acknowledge delivery of employee/privacy notices,
  // but cannot give an employee's or customer's individual consent by proxy.
  if (["privacy", "employee_notice", "licenses", "notice"].includes(document.category) && document.items.length) documentError("HQ_DOCUMENT_PERSONAL_CONSENT_UNSUPPORTED");
  return document;
}
const fields = {
  "documents.list": ["afterId"], "documents.history": ["id", "beforeRevision"],
  "documents.get": ["id", "revision", "hash"], "documents.responses": ["id", "revision", "hash", "beforeSequence"],
  "documents.delivery": ["id", "revision", "hash"],
  "documents.receive": ["operationId", "id", "revision", "hash"],
  "documents.employeeReads": ["id", "revision", "hash", "afterAccountId"],
  "documents.publish": ["operationId", "confirmed", "document"],
  "documents.respond": ["operationId", "id", "revision", "hash", "previousReceiptHash", "acknowledged", "choices"],
};
export function validateDocumentRequest(request) {
  if (SCHEDULED_NOTICE_PREVIEW_ACTIONS.includes(request?.action)) return validateScheduledNoticePreviewRequest(request);
  if (COMMUNICATION_SCHEDULE_ACTIONS.includes(request?.action)) return validateCommunicationScheduleRequest(request);
  const keys = Object.hasOwn(fields, request?.action ?? "") ? fields[request.action] : null;
  if (!keys || !exact(request, ["action", "storeId", ...keys]) || !directoryId(request.storeId)) documentError();
  if ("id" in request && !directoryId(request.id) || "revision" in request && !rev(request.revision)
    || "hash" in request && !documentHashValid(request.hash)) documentError();
  if (request.action === "documents.list" && request.afterId !== null && !directoryId(request.afterId)) documentError();
  if (request.action === "documents.employeeReads" && request.afterAccountId !== null && !directoryId(request.afterAccountId)) documentError();
  for (const key of ["beforeRevision", "beforeSequence"]) if (key in request && request[key] !== null && !rev(request[key])) documentError();
  if ("operationId" in request && !directoryId(request.operationId)) documentError();
  if (request.action === "documents.publish") { if (request.confirmed !== true) documentError("HQ_DOCUMENT_CONFIRM_REQUIRED"); validateDocument(request.document); }
  if (request.action === "documents.respond") {
    if (request.acknowledged !== true || request.previousReceiptHash !== null && !documentHashValid(request.previousReceiptHash)
      || !Array.isArray(request.choices) || request.choices.length > 12) documentError();
    const ids = new Set();
    for (const choice of request.choices) {
      if (!exact(choice, ["id", "value"]) || !directoryId(choice.id) || ids.has(choice.id) || !["accept", "decline"].includes(choice.value)) documentError();
      ids.add(choice.id);
    }
  }
  return request;
}
export function validateDocumentChoices(document, choices) {
  if (!Array.isArray(choices) || choices.length !== document.items.length || document.items.some((item, i) => !exact(choices[i], ["id", "value"]) || choices[i]?.id !== item.id
    || !["accept", "decline"].includes(choices[i]?.value))) documentError("HQ_DOCUMENT_CHOICES_REQUIRED");
}
const masterActorValid = actor => actor?.role === "hq" && actor.accountId === actor.localStaffId && typeof actor.masterSessionId === "string" && /^[a-f0-9]{64}$/.test(actor.masterSessionId);
const actorValid = actor => exact(actor, ["accountId", "name", "role", "localStaffId", ...(Object.hasOwn(actor ?? {}, "masterSessionId") ? ["masterSessionId"] : [])]) && directoryId(actor.accountId)
  && text(actor.name, 80) && ["hq", "director"].includes(actor.role) && directoryId(actor.localStaffId)
  && (!Object.hasOwn(actor, "masterSessionId") || masterActorValid(actor));
export async function validateDocumentPublication(value) {
  if (!exact(value, ["document", "hash", "publishedAt", "publishedBy"]) || !stamp(value.publishedAt) || !actorValid(value.publishedBy)
    || value.publishedBy.role !== "hq" || Object.hasOwn(value.publishedBy, "masterSessionId")) documentError("HQ_DOCUMENT_RESPONSE_INVALID");
  validateDocument(value.document);
  if (value.hash !== await documentHash(value.document)) documentError("HQ_DOCUMENT_RESPONSE_INVALID");
  return value;
}
export async function validateDocumentReceipt(value, publication) {
  if (!exact(value, ["schema", "operationId", "documentId", "revision", "documentHash", "sequence", "previousReceiptHash", "actor", "capacity", "acknowledged", "choices", "receivedAt", "hash"])
    || value.schema !== "BC-HQ-DOCUMENT-RECEIPT-1" || !directoryId(value.operationId) || !actorValid(value.actor)
    || (value.capacity === "hq_master_store_representative" ? !masterActorValid(value.actor) : value.capacity !== "store_representative" || value.actor.role !== "director")
    || value.acknowledged !== true || !stamp(value.receivedAt) || !rev(value.sequence)
    || (value.sequence === 1 ? value.previousReceiptHash !== null : !documentHashValid(value.previousReceiptHash))
    || value.documentId !== publication.document.id || value.revision !== publication.document.revision || value.documentHash !== publication.hash
    || !Array.isArray(value.choices)) documentError("HQ_DOCUMENT_RESPONSE_INVALID");
  validateDocumentChoices(publication.document, value.choices);
  const { hash, ...body } = value;
  if (hash !== await documentHash(body)) documentError("HQ_DOCUMENT_RESPONSE_INVALID");
  return value;
}

// A PC reports that it preserved this exact published original. This is neither
// a person's reading acknowledgement nor a publication/consent event.
export async function validateDocumentDelivery(value, publication) {
  if (!exact(value, ["schema", "operationId", "documentId", "revision", "documentHash", "pcId", "actor", "capacity", "receivedAt", "hash"])
    || value.schema !== "BC-HQ-DOCUMENT-DELIVERY-1" || !directoryId(value.operationId) || !directoryId(value.pcId) || !actorValid(value.actor)
    || (value.capacity === "hq_master_store_representative" ? !masterActorValid(value.actor) : value.capacity !== "store_representative" || value.actor.role !== "director")
    || publication.document.category !== "notice" || !stamp(value.receivedAt) || value.documentId !== publication.document.id || value.revision !== publication.document.revision
    || value.documentHash !== publication.hash) documentError("HQ_DOCUMENT_RESPONSE_INVALID");
  const { hash, ...body } = value;
  if (hash !== await documentHash(body)) documentError("HQ_DOCUMENT_RESPONSE_INVALID");
  return value;
}
