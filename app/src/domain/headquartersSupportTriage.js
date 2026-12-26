import { canonicalizeJson } from "./deviceSync.js";
import { directoryId } from "./headquartersDirectory.js";
import { SUPPORT_PAGE_SIZE, supportCapacity, supportAssigneeValid, supportAssigneeCandidateValid } from "./headquartersSupport.js";

export const SUPPORT_PRIORITIES = Object.freeze({ low: "낮음", normal: "보통", high: "높음", urgent: "긴급" });
export const SUPPORT_TRIAGE_ACTIONS = Object.freeze(["support.defaults.get", "support.defaults.candidates", "support.defaults.set", "support.triage.get", "support.triage.note", "support.triage.priority"]);
export const SUPPORT_TRIAGE_WRITE_ACTIONS = Object.freeze(["support.defaults.set", "support.triage.note", "support.triage.priority"]);
export const SUPPORT_TRIAGE_KIND = "support-triage-event";
export const SUPPORT_DEFAULT_KINDS = Object.freeze(["support-default-assignee-event", "support-default-assignee-audit"]);
export const supportTriageError = (code = "HQ_SUPPORT_TRIAGE_INVALID") => { throw Object.assign(new Error(code), { code }); };
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Object.keys(value).sort().join() === [...keys].sort().join();
const revision = value => Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
const stamp = value => typeof value === "string" && Number.isFinite(new Date(value).getTime()) && new Date(value).toISOString() === value;
const priority = value => typeof value === "string" && Object.hasOwn(SUPPORT_PRIORITIES, value);
const note = value => typeof value === "string" && value.trim().length > 0 && value.length <= 4000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
const fields = { "support.defaults.get": [], "support.defaults.candidates": ["cursor"],
  "support.defaults.set": ["operationId", "expectedRevision", "assigneeAccountId"], "support.triage.get": ["ticketId"],
  "support.triage.note": ["operationId", "ticketId", "expectedRevision", "body"],
  "support.triage.priority": ["operationId", "ticketId", "expectedRevision", "priority"] };
export function validateSupportTriageRequest(request) {
  const keys = Object.hasOwn(fields, request?.action ?? "") ? [...fields[request.action]] : null;
  if (!keys) supportTriageError();
  if (request.action === "support.triage.get" && Object.hasOwn(request, "beforeRevision")) keys.push("beforeRevision");
  if (!exact(request, ["action", "storeId", ...keys]) || !directoryId(request.storeId)) supportTriageError();
  for (const key of ["ticketId", "operationId", "assigneeAccountId"]) if (Object.hasOwn(request, key) && !directoryId(request[key])) supportTriageError();
  if ("expectedRevision" in request && !revision(request.expectedRevision) || "cursor" in request && request.cursor !== null && !directoryId(request.cursor)
    || "beforeRevision" in request && request.beforeRevision !== null && (!revision(request.beforeRevision) || request.beforeRevision === 0)
    || request.action === "support.triage.note" && !note(request.body) || request.action === "support.triage.priority" && !priority(request.priority)) supportTriageError();
  return request;
}
const invalid = () => supportTriageError("HQ_SUPPORT_TRIAGE_RESPONSE_INVALID");
export function validateSupportTriageState(value) {
  if (!exact(value, ["storeId", "ticketId", "revision", "priority", "updatedAt", "updatedBy"]) || !directoryId(value.storeId)
    || !directoryId(value.ticketId) || !revision(value.revision) || !priority(value.priority)
    || (value.revision === 0 ? value.priority !== "normal" || value.updatedAt !== null || value.updatedBy !== null
      : !stamp(value.updatedAt) || supportCapacity(value.updatedBy, "hq") !== "headquarters")) invalid();
  return value;
}
export function validateSupportDefaultSettings(value) {
  if (!exact(value, ["organizationId", "revision", "assignee", "updatedAt", "updatedBy"]) || !directoryId(value.organizationId) || !revision(value.revision)
    || (value.revision === 0 ? value.assignee !== null || value.updatedAt !== null || value.updatedBy !== null
      : !supportAssigneeValid(value.assignee) || !stamp(value.updatedAt) || supportCapacity(value.updatedBy, "hq") !== "headquarters")) invalid();
  return value;
}
export function validateSupportTriageReceipt(value) {
  const defaults = value?.type === "default-assignee", change = value?.type === "priority";
  if (!exact(value, ["type", "storeId", "operationId", "revision", "at", "actor", "capacity", ...(defaults ? ["organizationId", "assignee"] : ["ticketId", change ? "priority" : "body"])])
    || !["default-assignee", "note", "priority"].includes(value.type) || !directoryId(value.storeId) || !directoryId(value.operationId)
    || !revision(value.revision) || value.revision === 0 || !stamp(value.at) || value.capacity !== "headquarters" || supportCapacity(value.actor, "hq") !== "headquarters"
    || (defaults ? !directoryId(value.organizationId) || !supportAssigneeValid(value.assignee)
      : !directoryId(value.ticketId) || (change ? !priority(value.priority) : !note(value.body)))) invalid();
  return value;
}
export function validateSupportTriageResponse(request, result) {
  validateSupportTriageRequest(request);
  if (request.action === "support.defaults.candidates") {
    if (!exact(result, ["items", "nextCursor"]) || !Array.isArray(result.items) || result.items.length > SUPPORT_PAGE_SIZE) invalid();
    let previous = request.cursor;
    for (const item of result.items) { if (!supportAssigneeCandidateValid(item) || previous !== null && item.accountId <= previous) invalid(); previous = item.accountId; }
    if (result.nextCursor !== null && (result.items.length !== SUPPORT_PAGE_SIZE || result.nextCursor !== previous)) invalid();
  } else if (request.action === "support.defaults.get") {
    if (!exact(result, ["settings", "availability", "canEdit"]) || typeof result.canEdit !== "boolean") invalid();
    validateSupportDefaultSettings(result.settings);
    if (result.settings.revision === 0 ? result.availability !== "not_configured" : !["eligible", "ineligible"].includes(result.availability)) invalid();
  } else if (request.action === "support.triage.get") {
    if (!exact(result, ["triage", "events", "nextBeforeRevision"]) || !Array.isArray(result.events)) invalid();
    validateSupportTriageState(result.triage);
    if (result.triage.storeId !== request.storeId || result.triage.ticketId !== request.ticketId) invalid();
    let previous = Math.min(request.beforeRevision ?? Number.MAX_SAFE_INTEGER, result.triage.revision + 1);
    const remaining = Math.max(0, previous - 1);
    if (result.events.length !== Math.min(SUPPORT_PAGE_SIZE, remaining)) invalid();
    for (const event of result.events) {
      validateSupportTriageReceipt(event);
      if (event.type === "default-assignee" || event.storeId !== request.storeId || event.ticketId !== request.ticketId || event.revision !== previous - 1) invalid();
      previous = event.revision;
    }
    if (result.nextBeforeRevision !== (remaining > SUPPORT_PAGE_SIZE ? previous : null)) invalid();
    if (result.events[0]?.revision === result.triage.revision && (result.events[0].at !== result.triage.updatedAt
      || canonicalizeJson(result.events[0].actor) !== canonicalizeJson(result.triage.updatedBy))) invalid();
    const latest = result.events.find(event => event.type === "priority");
    if (latest && result.events[0].revision === result.triage.revision && latest.priority !== result.triage.priority) invalid();
  } else {
    const defaults = request.action === "support.defaults.set", key = defaults ? "settings" : "triage";
    if (!exact(result, ["acknowledged", "operationId", key, "receipt"]) || result.acknowledged !== true || result.operationId !== request.operationId) invalid();
    const value = result[key], receipt = validateSupportTriageReceipt(result.receipt);
    if (defaults) validateSupportDefaultSettings(value); else validateSupportTriageState(value);
    const type = defaults ? "default-assignee" : request.action === "support.triage.note" ? "note" : "priority";
    if (receipt.type !== type || receipt.storeId !== request.storeId || receipt.operationId !== request.operationId
      || receipt.revision !== request.expectedRevision + 1 || receipt.revision !== value.revision || receipt.at !== value.updatedAt
      || canonicalizeJson(receipt.actor) !== canonicalizeJson(value.updatedBy)) invalid();
    if (defaults ? receipt.organizationId !== value.organizationId || receipt.assignee.accountId !== request.assigneeAccountId
      || canonicalizeJson(receipt.assignee) !== canonicalizeJson(value.assignee)
      : value.storeId !== request.storeId || value.ticketId !== request.ticketId || receipt.ticketId !== request.ticketId
        || type === "note" && receipt.body !== request.body || type === "priority" && (receipt.priority !== request.priority || value.priority !== request.priority)) invalid();
  }
  return result;
}
