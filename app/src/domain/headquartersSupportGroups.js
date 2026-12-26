import { canonicalizeJson } from "./deviceSync.js";
import { directoryId } from "./headquartersDirectory.js";
import { supportCapacity } from "./headquartersSupport.js";

export const SUPPORT_GROUP_PAGE_SIZE = 25;
export const SUPPORT_GROUP_ACTIONS = Object.freeze([
  "support.group.list", "support.group.get", "support.group.history", "support.group.create",
  "support.group.rename", "support.group.link", "support.group.unlink",
]);
export const SUPPORT_GROUP_WRITE_ACTIONS = Object.freeze(SUPPORT_GROUP_ACTIONS.slice(3));
export const supportGroupError = (code = "HQ_SUPPORT_GROUP_INVALID") => { throw Object.assign(new Error(code), { code }); };
const exact = (value, keys) => !!value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Object.keys(value).sort().join() === [...keys].sort().join();
const revision = value => Number.isSafeInteger(value) && value > 0;
const nameValid = value => typeof value === "string" && value.length > 0 && value.length <= 120 && value === value.trim()
  && !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(value);
const stamp = value => {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
};
export const supportGroupReferenceValid = value => exact(value, ["storeId", "ticketId"])
  && directoryId(value.storeId) && directoryId(value.ticketId);
export const compareSupportGroupReferences = (left, right) => left.storeId < right.storeId ? -1 : left.storeId > right.storeId ? 1
  : left.ticketId < right.ticketId ? -1 : left.ticketId > right.ticketId ? 1 : 0;
const fields = Object.freeze({
  "support.group.list": ["cursor"],
  "support.group.get": ["groupId", "cursor"],
  "support.group.history": ["groupId", "beforeRevision"],
  "support.group.create": ["operationId", "groupId", "name"],
  "support.group.rename": ["operationId", "groupId", "expectedRevision", "name"],
  "support.group.link": ["operationId", "groupId", "expectedRevision", "ticketId"],
  "support.group.unlink": ["operationId", "groupId", "expectedRevision", "ticketId"],
});
export function validateSupportGroupRequest(request) {
  const extra = Object.hasOwn(fields, request?.action ?? "") ? fields[request.action] : null;
  if (!extra || !exact(request, ["action", "storeId", ...extra]) || !directoryId(request.storeId)) supportGroupError();
  for (const key of ["groupId", "operationId", "ticketId"]) if (key in request && !directoryId(request[key])) supportGroupError();
  if ("name" in request && !nameValid(request.name)) supportGroupError();
  if ("expectedRevision" in request && (!revision(request.expectedRevision) || request.expectedRevision === Number.MAX_SAFE_INTEGER)) supportGroupError();
  if ("beforeRevision" in request && request.beforeRevision !== null && !revision(request.beforeRevision)) supportGroupError();
  if (request.action === "support.group.list" && request.cursor !== null && !directoryId(request.cursor)) supportGroupError();
  if (request.action === "support.group.get" && request.cursor !== null && !supportGroupReferenceValid(request.cursor)) supportGroupError();
  return request;
}
const invalidResponse = () => supportGroupError("HQ_SUPPORT_GROUP_RESPONSE_INVALID");
export function validateSupportGroup(group) {
  if (!exact(group, ["groupId", "name", "revision", "createdAt", "updatedAt"]) || !directoryId(group.groupId)
    || !nameValid(group.name) || !revision(group.revision) || !stamp(group.createdAt) || !stamp(group.updatedAt)
    || group.createdAt > group.updatedAt || group.revision === 1 && group.createdAt !== group.updatedAt) invalidResponse();
  return group;
}
const eventTypes = Object.freeze({ "support.group.create": "created", "support.group.rename": "renamed",
  "support.group.link": "linked", "support.group.unlink": "unlinked" });
export function validateSupportGroupReceipt(receipt) {
  const named = ["created", "renamed"].includes(receipt?.type), linked = ["linked", "unlinked"].includes(receipt?.type);
  if (!named && !linked || !exact(receipt, ["type", "operationId", "groupId", "storeId", "revision", "at", "actor", "capacity", named ? "name" : "ticketId"])
    || !directoryId(receipt.operationId) || !directoryId(receipt.groupId) || !directoryId(receipt.storeId)
    || !revision(receipt.revision) || !stamp(receipt.at) || receipt.capacity !== "headquarters"
    || supportCapacity(receipt.actor, "hq") !== "headquarters"
    || receipt.type === "created" && receipt.revision !== 1 || receipt.type !== "created" && receipt.revision < 2
    || named && !nameValid(receipt.name) || linked && !directoryId(receipt.ticketId)) invalidResponse();
  return receipt;
}

// Group revisions are concurrency tokens, not visible member/event counts.
// History may skip revisions whose store is outside the caller's current scope.
export function validateSupportGroupResponse(request, result) {
  validateSupportGroupRequest(request);
  const group = value => { validateSupportGroup(value); if (request.groupId && value.groupId !== request.groupId) invalidResponse(); };
  if (request.action === "support.group.list") {
    if (!exact(result, ["items", "nextCursor"]) || !Array.isArray(result.items) || result.items.length > SUPPORT_GROUP_PAGE_SIZE) invalidResponse();
    let previous = request.cursor;
    for (const item of result.items) { group(item); if (previous !== null && item.groupId <= previous) invalidResponse(); previous = item.groupId; }
    if (result.nextCursor !== null && (result.items.length !== SUPPORT_GROUP_PAGE_SIZE || result.nextCursor !== previous)) invalidResponse();
  } else if (request.action === "support.group.get") {
    if (!exact(result, ["group", "members", "nextCursor"]) || !Array.isArray(result.members) || result.members.length > SUPPORT_GROUP_PAGE_SIZE) invalidResponse();
    group(result.group); let previous = request.cursor;
    for (const member of result.members) {
      if (!supportGroupReferenceValid(member) || previous !== null && compareSupportGroupReferences(member, previous) <= 0) invalidResponse();
      previous = member;
    }
    if (result.nextCursor !== null && (result.members.length !== SUPPORT_GROUP_PAGE_SIZE
      || !supportGroupReferenceValid(result.nextCursor) || canonicalizeJson(result.nextCursor) !== canonicalizeJson(previous))) invalidResponse();
  } else if (request.action === "support.group.history") {
    if (!exact(result, ["group", "events", "nextBeforeRevision"]) || !Array.isArray(result.events) || result.events.length > SUPPORT_GROUP_PAGE_SIZE) invalidResponse();
    group(result.group); let previous = request.beforeRevision ?? Infinity;
    for (const event of result.events) {
      validateSupportGroupReceipt(event);
      if (event.groupId !== request.groupId || event.revision >= previous || event.revision > result.group.revision) invalidResponse();
      previous = event.revision;
    }
    if (result.nextBeforeRevision !== null && (result.events.length !== SUPPORT_GROUP_PAGE_SIZE || result.nextBeforeRevision !== previous)) invalidResponse();
  } else {
    if (!exact(result, ["acknowledged", "operationId", "receipt"]) || result.acknowledged !== true || result.operationId !== request.operationId) invalidResponse();
    const receipt = validateSupportGroupReceipt(result.receipt);
    if (receipt.type !== eventTypes[request.action] || receipt.operationId !== request.operationId || receipt.groupId !== request.groupId
      || receipt.storeId !== request.storeId || receipt.revision !== (request.action === "support.group.create" ? 1 : request.expectedRevision + 1)
      || "name" in request && receipt.name !== request.name || "ticketId" in request && receipt.ticketId !== request.ticketId) invalidResponse();
  }
  return result;
}
