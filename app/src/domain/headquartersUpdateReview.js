import { canonicalizeJson } from "./deviceSync.js";
import { directoryId, directoryName } from "./headquartersDirectory.js";
import { supportActorValid, supportCapacity } from "./headquartersSupport.js";
import { releaseCatalogReferenceValid } from "./headquartersReleaseCatalog.js";
import { releaseRegistrationExact as exact, releaseRegistrationHashValid as hash, assertReleaseRegistrationSize } from "./headquartersReleaseRegistration.js";

export const UPDATE_REVIEW_ACTIONS = Object.freeze(["update.review.list", "update.review.get", "update.review.history", "update.review.create", "update.review.respond"]);
export const UPDATE_REVIEW_WRITE_ACTIONS = Object.freeze(["update.review.create", "update.review.respond"]);
export const UPDATE_REVIEW_PAGE_SIZE = 4;
export const UPDATE_REVIEW_SEMANTICS = Object.freeze({ purpose: "review_only", fileDelivery: "not_provided", targetDevice: "not_selected",
  installationApproval: "not_recorded", savedWork: "not_checked", installation: "not_checked" });
export const updateReviewError = (code = "HQ_UPDATE_REVIEW_INVALID") => { throw Object.assign(new Error(code), { code }); };
export const updateReviewSame = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const bad = () => updateReviewError("HQ_UPDATE_REVIEW_RESPONSE_INVALID");
const revision = n => Number.isSafeInteger(n) && n > 0 && n < Number.MAX_SAFE_INTEGER;
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const text = (value, max) => typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value);
const fingerprint = value => typeof value === "string" && /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/u.test(value);
const semantics = value => updateReviewSame(value, UPDATE_REVIEW_SEMANTICS);
const publicPc = value => exact(value, ["id", "role"]) && directoryId(value.id) && ["hq", "store"].includes(value.role);
const publicActor = value => exact(value, ["name", "capacity"]) && directoryName(value.name)
  && ["headquarters", "store_representative", "hq_master_store_representative"].includes(value.capacity);
const fields = { "update.review.list": ["cursor"], "update.review.get": ["requestId"], "update.review.history": ["requestId", "beforeRevision"],
  "update.review.create": ["requestId", "operationId", "release", "title", "body"], "update.review.respond": ["requestId", "operationId", "expectedRevision", "decision"] };

export function validateUpdateReviewRequest(r) {
  if (!Object.hasOwn(fields, r?.action ?? "") || !exact(r, ["action", "storeId", ...fields[r.action]]) || !directoryId(r.storeId)) updateReviewError();
  for (const key of ["requestId", "operationId"]) if (key in r && !directoryId(r[key])) updateReviewError();
  if ("cursor" in r && r.cursor !== null && !directoryId(r.cursor)
    || "beforeRevision" in r && r.beforeRevision !== null && !revision(r.beforeRevision)
    || "expectedRevision" in r && (!revision(r.expectedRevision) || r.expectedRevision >= Number.MAX_SAFE_INTEGER - 1)) updateReviewError();
  if (r.action === "update.review.create" && (!releaseCatalogReferenceValid(r.release) || !text(r.title, 120) || /[\r\n\t]/u.test(r.title) || !text(r.body, 8000))) updateReviewError();
  if (r.action === "update.review.respond" && !["confirmed", "deferred"].includes(r.decision)) updateReviewError();
  assertReleaseRegistrationSize(r); return r;
}
export function validateUpdateReviewPrincipal(p) {
  if (!exact(p, ["organizationId", "storeId", "effectiveRole", "actor", "pc"]) || !directoryId(p.organizationId) || !directoryId(p.storeId)
    || !supportActorValid(p.actor) || !supportCapacity(p.actor, p.effectiveRole) || !Object.hasOwn(p.actor, "localStaffId")
    || !exact(p.pc, ["id", "role", "fingerprint256"]) || !publicPc({ id: p.pc.id, role: p.pc.role }) || !fingerprint(p.pc.fingerprint256)
    || p.pc.role !== (p.effectiveRole === "hq" ? "hq" : "store")) updateReviewError("HQ_FORBIDDEN");
  return p;
}
export function validateUpdateReviewRelease(r) {
  const android = r?.product?.platform === "android", p = r?.product;
  if (!exact(r, ["product", "checkedAt", "registeredAt", "content", "signature"])
    || !exact(p, ["edition", "platform", "version", ...(android ? ["versionCode"] : [])]) || p.edition !== "store"
    || !["windows", "android"].includes(p.platform) || !text(p.version, 80) || /[\r\n\t]/u.test(p.version)
    || android && (!Number.isSafeInteger(p.versionCode) || p.versionCode < 1 || p.versionCode > 2147483647)
    || !stamp(r.checkedAt) || !stamp(r.registeredAt) || r.content !== "passed" || !(android ? r.signature === "passed" : ["passed", "not_checked"].includes(r.signature))) bad();
  return r;
}
export function validateUpdateReviewReceipt(r) {
  if (!exact(r, ["organizationId", "storeId", "requestId", "operationId", "revision", "type", "decision", "at", "actor", "pc", "capacity", "semantics", "requestHash"])
    || !["organizationId", "storeId", "requestId", "operationId"].every(key => directoryId(r[key])) || !revision(r.revision) || !stamp(r.at)
    || !hash(r.requestHash) || !semantics(r.semantics) || !["requested", "responded"].includes(r.type)
    || (r.type === "requested" ? r.revision !== 1 || r.decision !== "awaiting" || r.capacity !== "headquarters"
      : r.revision < 2 || !["confirmed", "deferred"].includes(r.decision) || !["store_representative", "hq_master_store_representative"].includes(r.capacity))) bad();
  validateUpdateReviewPrincipal({ organizationId: r.organizationId, storeId: r.storeId, effectiveRole: r.type === "requested" ? "hq" : "director", actor: r.actor, pc: r.pc });
  if (r.capacity !== supportCapacity(r.actor, r.type === "requested" ? "hq" : "director")) bad();
  return r;
}
export function updateReviewPublicEvent(r) {
  validateUpdateReviewReceipt(r);
  return { revision: r.revision, type: r.type, decision: r.decision, at: r.at,
    actor: { name: r.actor.name, capacity: r.capacity }, pc: { id: r.pc.id, role: r.pc.role }, semantics: { ...UPDATE_REVIEW_SEMANTICS } };
}
function validatePublicEvent(e) {
  if (!exact(e, ["revision", "type", "decision", "at", "actor", "pc", "semantics"]) || !revision(e.revision) || !stamp(e.at)
    || !publicActor(e.actor) || !publicPc(e.pc) || !semantics(e.semantics)
    || (e.type === "requested" ? e.revision !== 1 || e.decision !== "awaiting" || e.actor.capacity !== "headquarters" || e.pc.role !== "hq"
      : e.type !== "responded" || e.revision < 2 || !["confirmed", "deferred"].includes(e.decision) || e.actor.capacity === "headquarters" || e.pc.role !== "store")) bad();
  return e;
}
function trust(t) { return exact(t, ["status", "observedAt"]) && ["trusted", "unavailable"].includes(t.status) && stamp(t.observedAt); }
function state(r) { return revision(r.revision) && (r.revision === 1 ? r.decision === "awaiting" : ["confirmed", "deferred"].includes(r.decision)); }
export function validateUpdateReviewResponse(request, result) {
  validateUpdateReviewRequest(request);
  if (UPDATE_REVIEW_WRITE_ACTIONS.includes(request.action)) {
    if (!exact(result, ["acknowledged", "operationId", "receipt"]) || result.acknowledged !== true || result.operationId !== request.operationId) bad();
    const r = validateUpdateReviewReceipt(result.receipt), create = request.action === "update.review.create";
    if (r.storeId !== request.storeId || r.requestId !== request.requestId || r.operationId !== request.operationId
      || r.type !== (create ? "requested" : "responded") || r.revision !== (create ? 1 : request.expectedRevision + 1)
      || r.decision !== (create ? "awaiting" : request.decision)) bad();
  } else if (request.action === "update.review.list") {
    if (!exact(result, ["storeId", "items", "nextCursor"]) || result.storeId !== request.storeId || !Array.isArray(result.items) || result.items.length > UPDATE_REVIEW_PAGE_SIZE) bad();
    let previous = request.cursor;
    for (const item of result.items) {
      if (!exact(item, ["requestId", "title", "release", "requestedAt", "revision", "decision", "currentTrust"]) || !directoryId(item.requestId)
        || previous !== null && item.requestId <= previous || !text(item.title, 120) || !stamp(item.requestedAt) || !state(item) || !trust(item.currentTrust)) bad();
      validateUpdateReviewRelease(item.release); previous = item.requestId;
    }
    if (result.nextCursor !== null && (result.items.length !== UPDATE_REVIEW_PAGE_SIZE || result.nextCursor !== previous)) bad();
  } else if (request.action === "update.review.get") {
    if (!exact(result, ["review", "revision", "decision", "lastResponse", "currentTrust", "releaseReference"]) || !state(result) || !trust(result.currentTrust)) bad();
    const r = result.review;
    if (!exact(r, ["requestId", "storeId", "title", "body", "release", "requestedAt", "requestedBy", "requestPc", "semantics"])
      || r.requestId !== request.requestId || r.storeId !== request.storeId || !text(r.title, 120) || !text(r.body, 8000) || !stamp(r.requestedAt)
      || !publicActor(r.requestedBy) || r.requestedBy.capacity !== "headquarters" || !publicPc(r.requestPc) || r.requestPc.role !== "hq" || !semantics(r.semantics)
      || result.releaseReference !== null && !releaseCatalogReferenceValid(result.releaseReference)) bad();
    validateUpdateReviewRelease(r.release);
    if (result.revision === 1 ? result.lastResponse !== null : result.lastResponse === null) bad();
    if (result.lastResponse !== null) { validatePublicEvent(result.lastResponse);
      if (result.lastResponse.revision !== result.revision || result.lastResponse.decision !== result.decision || result.lastResponse.at < r.requestedAt) bad(); }
  } else {
    if (!exact(result, ["storeId", "requestId", "revision", "events", "nextBeforeRevision"]) || result.storeId !== request.storeId
      || result.requestId !== request.requestId || !revision(result.revision) || !Array.isArray(result.events) || result.events.length > UPDATE_REVIEW_PAGE_SIZE) bad();
    let previous = request.beforeRevision ?? result.revision + 1;
    for (const e of result.events) { validatePublicEvent(e); if (e.revision !== previous - 1 || e.revision > result.revision) bad(); previous = e.revision; }
    const remaining = previous > 1;
    if (result.nextBeforeRevision !== (remaining && result.events.length === UPDATE_REVIEW_PAGE_SIZE ? previous : null)
      || remaining && result.events.length < UPDATE_REVIEW_PAGE_SIZE && previous <= result.revision) bad();
  }
  assertReleaseRegistrationSize(result); return result;
}
