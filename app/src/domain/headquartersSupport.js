import { canonicalizeJson } from "./deviceSync.js";
import { directoryId, directoryName, directoryLogin } from "./headquartersDirectory.js";
import { validateSupportAttachmentDescriptors as validateSupportAttachments } from "./headquartersSupportAttachments.js";
import { validateSupportDiagnostics } from "./headquartersSupportDiagnostics.js";

export const SUPPORT_CATEGORIES = Object.freeze({ bug: "오류", suggestion: "제안", inconvenience: "불편" });
export const SUPPORT_STATUSES = Object.freeze({ received: "접수됨", awaiting_confirmation: "매장 확인 대기", unresolved: "미해결", resolved: "해결 확인" });
export const SUPPORT_PAGE_SIZE = 25;
// Four original registrations plus the guarded authority/ticket scopes fit
// within the existing eight-scope Supabase transaction limit.
export const SUPPORT_RELEASE_INFO_PAGE_SIZE = 4;
export const SUPPORT_RELEASE_INFO_ACTION = "support.releaseInfo";
export const SUPPORT_RECORD_KIND = "support-event";
export const SUPPORT_CONTEXT_LIMITS = Object.freeze({ impact: 1000, reproductionSteps: 2000, attemptedActions: 2000 });
export const supportError = (code = "HQ_SUPPORT_INVALID") => { throw Object.assign(new Error(code), { code }); };
const record = value => !!value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => record(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const text = (value, max, empty = false) => typeof value === "string" && value.length <= max
  && (empty || value.trim().length > 0) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
const contextKeys = value => Object.keys(SUPPORT_CONTEXT_LIMITS).filter(key => Object.hasOwn(value ?? {}, key));
const contextValid = value => contextKeys(value).every(key => text(value[key], SUPPORT_CONTEXT_LIMITS[key], true));
const revision = value => Number.isSafeInteger(value) && value > 0;
const localId = value => typeof value === "string" && value === value.trim() && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value);
const stamp = value => {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
};
const filtersValid = filters => exact(filters, ["query", "category", "status", "assignment"])
  && typeof filters.query === "string" && filters.query.length <= 120 && filters.query === filters.query.trim()
  && !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(filters.query)
  && (filters.category === null || typeof filters.category === "string" && Object.hasOwn(SUPPORT_CATEGORIES, filters.category))
  && (filters.status === null || typeof filters.status === "string" && Object.hasOwn(SUPPORT_STATUSES, filters.status))
  && ["all", "assigned", "unassigned"].includes(filters.assignment);
const searchText = value => value.normalize("NFC").toLowerCase();

// Both sides compare only the public summary. Search never normalizes stored
// text or examines original bodies, replies, diagnostics or account IDs.
export function supportMatchesFilters(summary, filters) {
  if (filters === undefined) return true;
  if (!filtersValid(filters)) supportError();
  if (filters.category !== null && summary.category !== filters.category || filters.status !== null && summary.status !== filters.status
    || filters.assignment === "assigned" && !summary.assignee || filters.assignment === "unassigned" && !!summary.assignee) return false;
  const query = searchText(filters.query);
  return !query || [summary.title, summary.receiptNumber, summary.assignee?.name ?? ""].some(value => searchText(value).includes(query));
}
const fields = Object.freeze({
  "support.list": ["cursor"],
  "support.assignees": ["cursor"],
  "support.get": ["ticketId"],
  [SUPPORT_RELEASE_INFO_ACTION]: ["ticketId", "cursor"],
  "support.submit": ["operationId", "ticketId", "category", "title", "body", "attachments", "diagnostics"],
  "support.reply": ["operationId", "ticketId", "expectedRevision", "body"],
  "support.confirm": ["operationId", "ticketId", "expectedRevision", "resolved"],
  "support.assign": ["operationId", "ticketId", "expectedRevision", "assigneeAccountId"],
});

export function validateSupportRequest(request) {
  const extra = Object.hasOwn(fields, request?.action ?? "") ? [...fields[request.action]] : null;
  if (!extra) supportError();
  if (request.action === "support.list" && Object.hasOwn(request, "filters")) extra.push("filters");
  if (request.action === "support.get" && Object.hasOwn(request, "beforeRevision")) extra.push("beforeRevision");
  if (request.action === "support.confirm" && Object.hasOwn(request, "body")) extra.push("body");
  if (request.action === "support.submit") extra.push(...contextKeys(request));
  if (!exact(request, ["action", "storeId", ...extra]) || !directoryId(request.storeId)) supportError();
  for (const key of ["ticketId", "operationId", "assigneeAccountId"]) if (key in request && !directoryId(request[key])) supportError();
  if ("cursor" in request && request.cursor !== null && !directoryId(request.cursor)) supportError();
  if (request.action === SUPPORT_RELEASE_INFO_ACTION && request.cursor !== null && !/^[a-f0-9]{64}$/u.test(request.cursor)) supportError();
  if (Object.hasOwn(request, "filters") && !filtersValid(request.filters)) supportError();
  if ("beforeRevision" in request && request.beforeRevision !== null && !revision(request.beforeRevision)) supportError();
  if ("expectedRevision" in request && (!revision(request.expectedRevision) || request.expectedRevision === Number.MAX_SAFE_INTEGER)) supportError();
  if (request.action === "support.submit") {
    if (typeof request.category !== "string" || !Object.hasOwn(SUPPORT_CATEGORIES, request.category) || !text(request.title, 120) || /[\r\n\t]/u.test(request.title) || !text(request.body, 8000) || !contextValid(request)) supportError();
    validateSupportAttachments(request.attachments);
    validateSupportDiagnostics(request.diagnostics);
  }
  if (request.action === "support.reply" && !text(request.body, 8000)) supportError();
  if (request.action === "support.confirm" && (typeof request.resolved !== "boolean" || "body" in request && !text(request.body, 2000, true))) supportError();
  return request;
}

export function supportActorValid(actor) {
  return exact(actor, ["accountId", "name", "role", ...(Object.hasOwn(actor ?? {}, "localStaffId") ? ["localStaffId"] : []),
    ...(Object.hasOwn(actor ?? {}, "masterSessionId") ? ["masterSessionId"] : [])])
    && directoryId(actor.accountId) && directoryName(actor.name) && ["hq", "director"].includes(actor.role)
    && (!Object.hasOwn(actor, "localStaffId") || localId(actor.localStaffId))
    && (!Object.hasOwn(actor, "masterSessionId") || actor.role === "hq" && actor.localStaffId === actor.accountId
      && typeof actor.masterSessionId === "string" && /^[a-f0-9]{64}$/u.test(actor.masterSessionId));
}

export const supportAssigneeValid = value => exact(value, ["accountId", "name"])
  && directoryId(value.accountId) && directoryName(value.name);
export const supportAssigneeCandidateValid = value => exact(value, ["accountId", "name", "loginName"])
  && directoryId(value.accountId) && directoryName(value.name) && directoryLogin(value.loginName);

// The caller has verified the session. Preserve that actor while distinguishing
// a headquarters operator from the same account acting at its registered store.
export function supportCapacity(actor, effectiveRole) {
  if (!supportActorValid(actor)) return null;
  const master = Object.hasOwn(actor, "masterSessionId");
  if (effectiveRole === "hq" && actor.role === "hq" && !master) return "headquarters";
  if (effectiveRole === "director" && actor.role === "director" && !master) return "store_representative";
  if (effectiveRole === "director" && master) return "hq_master_store_representative";
  return null;
}

const capacityValid = (actor, capacity) => ["headquarters", "store_representative", "hq_master_store_representative"].includes(capacity)
  && supportCapacity(actor, capacity === "headquarters" ? "hq" : "director") === capacity;
const summaryKeys = ["storeId", "ticketId", "receiptNumber", "category", "title", "status", "revision", "submittedAt", "updatedAt", "submittedBy", "submissionCapacity"];
const responseError = () => supportError("HQ_SUPPORT_RESPONSE_INVALID");
export function validateSupportReleaseInfo(request, result) {
  const sha256 = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
  if (request.action !== SUPPORT_RELEASE_INFO_ACTION || !exact(result, ["storeId", "ticketId", "revision", "observedAt", "items", "nextCursor"])
    || result.storeId !== request.storeId || result.ticketId !== request.ticketId || !Number.isSafeInteger(result.revision) || result.revision < 0
    || !stamp(result.observedAt) || !Array.isArray(result.items) || result.items.length > SUPPORT_RELEASE_INFO_PAGE_SIZE) responseError();
  let previous = request.cursor;
  for (const item of result.items) {
    const android = item?.product?.platform === "android";
    if (!exact(item, ["id", "connection", "product", "registeredAt", "checkedAt", "file", "checks", "currentTrust"])
      || !sha256(item.id) || previous !== null && item.id <= previous
      || !exact(item.connection, ["state", "changedAt"]) || !["linked", "unlinked"].includes(item.connection.state) || !stamp(item.connection.changedAt)
      || !exact(item.product, ["edition", "platform", "version", ...(android ? ["versionCode"] : [])])
      || !(android ? item.product.edition === "store" && Number.isSafeInteger(item.product.versionCode) && item.product.versionCode > 0 && item.product.versionCode <= 2147483647
        : ["store", "headquarters"].includes(item.product.edition) && item.product.platform === "windows")
      || !text(item.product.version, 160) || item.product.version !== item.product.version.trim() || /[\r\n\t]/u.test(item.product.version)
      || !stamp(item.registeredAt) || !stamp(item.checkedAt) || !["trusted", "unavailable"].includes(item.currentTrust)) responseError();
    if (item.file !== null && (!exact(item.file, ["bytes", "sha256"]) || !Number.isSafeInteger(item.file.bytes) || item.file.bytes < 0 || !sha256(item.file.sha256))) responseError();
    const c = item.checks;
    if (android) {
      if (!item.file || item.file.bytes < 1 || !exact(c, ["content", "packageIdentity", "androidSignature", "androidCompiledFormats", "installation", "deploymentApproval"])
        || ![c.content, c.packageIdentity, c.androidSignature, c.androidCompiledFormats].every(value => value === "passed")
        || c.installation !== "not_checked" || c.deploymentApproval !== "not_recorded") responseError();
    } else if (!exact(c, ["content", "extractionBinding", "windowsSignature", "installation", "deploymentApproval"]) || c.content !== "passed"
      || !["passed", "not_checked"].includes(c.extractionBinding) || !["passed", "not_checked"].includes(c.windowsSignature)
      || c.installation !== "not_checked" || c.deploymentApproval !== "not_recorded") responseError();
    previous = item.id;
  }
  if (result.revision === 0 && result.items.length || result.nextCursor !== null
    && (!sha256(result.nextCursor) || result.items.length !== SUPPORT_RELEASE_INFO_PAGE_SIZE || result.nextCursor !== previous)) responseError();
  return result;
}
export function validateSupportTicket(ticket, { summary = false } = {}) {
  const optional = contextKeys(ticket).filter(key => !summary || key === "impact");
  const assigned = Object.hasOwn(ticket ?? {}, "assignee");
  if (assigned) optional.push("assignee");
  if (!exact(ticket, [...summaryKeys, ...optional, ...(summary ? [] : ["body", "attachments", "diagnostics"])])
    || !directoryId(ticket.storeId) || !directoryId(ticket.ticketId) || ticket.receiptNumber !== `SUP-${ticket.ticketId}`
    || typeof ticket.category !== "string" || !Object.hasOwn(SUPPORT_CATEGORIES, ticket.category) || !text(ticket.title, 120) || /[\r\n\t]/u.test(ticket.title)
    || !revision(ticket.revision) || typeof ticket.status !== "string" || !Object.hasOwn(SUPPORT_STATUSES, ticket.status)
    || ticket.revision === 1 && ticket.status !== "received"
    || ticket.revision > 1 && ticket.status === "received" && !assigned
    || assigned && !supportAssigneeValid(ticket.assignee)
    || !stamp(ticket.submittedAt) || !stamp(ticket.updatedAt) || ticket.submissionCapacity === "headquarters"
    || !capacityValid(ticket.submittedBy, ticket.submissionCapacity) || !contextValid(ticket)) responseError();
  if (!summary) {
    if (!text(ticket.body, 8000)) responseError();
    try { validateSupportAttachments(ticket.attachments); validateSupportDiagnostics(ticket.diagnostics); }
    catch { responseError(); }
  }
  return ticket;
}

export function validateSupportReceipt(receipt) {
  const confirmation = receipt?.type === "confirmation", assignment = receipt?.type === "assignment";
  const initialAssignment = receipt?.type === "submission" && Object.hasOwn(receipt, "assignee");
  if (!exact(receipt, ["type", "operationId", "ticketId", "receiptNumber", "revision", "status", "at", "actor", "capacity", "body",
    ...(confirmation ? ["resolved"] : []), ...(assignment || initialAssignment ? ["assignee"] : [])])
    || !["submission", "reply", "confirmation", "assignment"].includes(receipt.type) || !directoryId(receipt.operationId) || !directoryId(receipt.ticketId)
    || receipt.receiptNumber !== `SUP-${receipt.ticketId}` || !revision(receipt.revision) || !stamp(receipt.at)
    || !capacityValid(receipt.actor, receipt.capacity) || !text(receipt.body, confirmation ? 2000 : 8000, confirmation || assignment)) responseError();
  if (receipt.type === "submission" && (receipt.revision !== 1 || receipt.status !== "received" || receipt.capacity === "headquarters" || initialAssignment && !supportAssigneeValid(receipt.assignee))
    || receipt.type === "reply" && (receipt.revision < 2 || receipt.status !== "awaiting_confirmation" || receipt.capacity !== "headquarters")
    || confirmation && (receipt.revision < 3 || typeof receipt.resolved !== "boolean" || receipt.status !== (receipt.resolved ? "resolved" : "unresolved") || receipt.capacity === "headquarters")
    || assignment && (receipt.revision < 2 || receipt.capacity !== "headquarters" || receipt.body !== "" || !supportAssigneeValid(receipt.assignee)
      || !Object.hasOwn(SUPPORT_STATUSES, receipt.status) || receipt.revision === 2 && receipt.status !== "received")) responseError();
  return receipt;
}

// Adapter scope envelopes are checked separately; no hidden fields, stored
// request hashes or authentication material are accepted in this public DTO.
export function validateSupportResponse(request, result) {
  validateSupportRequest(request);
  if (request.action === SUPPORT_RELEASE_INFO_ACTION) return validateSupportReleaseInfo(request, result);
  const checkTicket = (ticket, summary = false) => {
    validateSupportTicket(ticket, { summary });
    if (ticket.storeId !== request.storeId || request.ticketId && ticket.ticketId !== request.ticketId) responseError();
  };
  if (request.action === "support.assignees") {
    if (!exact(result, ["items", "nextCursor"]) || !Array.isArray(result.items) || result.items.length > SUPPORT_PAGE_SIZE) responseError();
    let previous = request.cursor;
    for (const item of result.items) {
      if (!supportAssigneeCandidateValid(item) || previous !== null && item.accountId <= previous) responseError();
      previous = item.accountId;
    }
    if (result.nextCursor !== null && (result.items.length !== SUPPORT_PAGE_SIZE || result.nextCursor !== previous)) responseError();
    return result;
  }
  if (request.action === "support.list") {
    if (!exact(result, ["items", "nextCursor"]) || !Array.isArray(result.items) || result.items.length > SUPPORT_PAGE_SIZE) responseError();
    let previous = request.cursor;
    for (const item of result.items) {
      checkTicket(item, true);
      if (previous !== null && item.ticketId <= previous || !supportMatchesFilters(item, request.filters)) responseError();
      previous = item.ticketId;
    }
    if (result.nextCursor !== null && (result.items.length !== SUPPORT_PAGE_SIZE || result.nextCursor !== previous)) responseError();
    return result;
  }
  if (request.action === "support.get") {
    if (!exact(result, ["ticket", "events", "nextBeforeRevision"]) || !Array.isArray(result.events) || result.events.length > SUPPORT_PAGE_SIZE) responseError();
    checkTicket(result.ticket);
    let previous = Math.min(request.beforeRevision ?? Number.MAX_SAFE_INTEGER, result.ticket.revision + 1);
    const remaining = Math.max(0, previous - 2);
    if (result.events.length !== Math.min(SUPPORT_PAGE_SIZE, remaining)) responseError();
    for (const [index, event] of result.events.entries()) {
      validateSupportReceipt(event);
      if (event.type === "submission" || event.ticketId !== request.ticketId || event.revision !== previous - 1) responseError();
      if (result.ticket.status === "received" && (event.type !== "assignment" || event.status !== "received")) responseError();
      if (event.type === "assignment" && (!result.ticket.assignee
        || result.events[index + 1] && event.status !== result.events[index + 1].status)) responseError();
      previous = event.revision;
    }
    if (result.nextBeforeRevision !== (remaining > SUPPORT_PAGE_SIZE ? previous : null)) responseError();
    if (result.events[0]?.revision === result.ticket.revision
      && (result.events[0].status !== result.ticket.status || result.events[0].at !== result.ticket.updatedAt)) responseError();
    if (result.events[0]?.revision === result.ticket.revision) {
      const latest = result.events.find(event => event.type === "assignment");
      if (latest && canonicalizeJson(latest.assignee) !== canonicalizeJson(result.ticket.assignee)) responseError();
    }
    return result;
  }
  if (!exact(result, ["acknowledged", "operationId", "ticket", "receipt"]) || result.acknowledged !== true || result.operationId !== request.operationId) responseError();
  checkTicket(result.ticket); validateSupportReceipt(result.receipt);
  const receipt = result.receipt, type = { "support.submit": "submission", "support.reply": "reply", "support.confirm": "confirmation", "support.assign": "assignment" }[request.action];
  if (receipt.type !== type || receipt.operationId !== request.operationId || receipt.ticketId !== request.ticketId
    || receipt.revision !== (type === "submission" ? 1 : request.expectedRevision + 1) || receipt.revision !== result.ticket.revision
    || receipt.status !== result.ticket.status || receipt.at !== result.ticket.updatedAt || receipt.body !== (request.body ?? "")
    || type === "confirmation" && receipt.resolved !== request.resolved) responseError();
  if (type === "assignment" && (receipt.assignee.accountId !== request.assigneeAccountId
    || canonicalizeJson(receipt.assignee) !== canonicalizeJson(result.ticket.assignee))) responseError();
  if (type === "submission" && (result.ticket.category !== request.category || result.ticket.title !== request.title || result.ticket.body !== request.body
    || Object.hasOwn(receipt, "assignee") !== Object.hasOwn(result.ticket, "assignee")
    || canonicalizeJson(receipt.assignee ?? null) !== canonicalizeJson(result.ticket.assignee ?? null)
    || result.ticket.submittedAt !== receipt.at || canonicalizeJson(result.ticket.submittedBy) !== canonicalizeJson(receipt.actor)
    || result.ticket.submissionCapacity !== receipt.capacity || canonicalizeJson(result.ticket.attachments) !== canonicalizeJson(request.attachments)
    || canonicalizeJson(result.ticket.diagnostics) !== canonicalizeJson(request.diagnostics)
    || Object.keys(SUPPORT_CONTEXT_LIMITS).some(key => Object.hasOwn(request, key) !== Object.hasOwn(result.ticket, key)
      || request[key] !== result.ticket[key]))) responseError();
  return result;
}
