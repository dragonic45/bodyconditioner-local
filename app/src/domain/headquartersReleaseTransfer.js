import { canonicalizeJson } from "./deviceSync.js";
import { directoryId, directoryName } from "./headquartersDirectory.js";
import { releaseCatalogReferenceValid } from "./headquartersReleaseCatalog.js";
import { releaseRegistrationExact as exact, releaseRegistrationHashValid as hash, assertReleaseRegistrationSize } from "./headquartersReleaseRegistration.js";
import { validateUpdateReviewPrincipal, validateUpdateReviewRelease } from "./headquartersUpdateReview.js";
import { validateAndroidInstallationEvidence } from "./headquartersAndroidInstallation.js";
import { validateReleaseInstallationEvidence } from "./headquartersReleaseInstallation.js";

export const RELEASE_TRANSFER_ACTIONS = Object.freeze(["release.transfer.list", "release.transfer.get", "release.transfer.prepareUpload", "release.transfer.completeUpload", "release.transfer.prepareDownload", "release.transfer.completeDownload", "release.transfer.installEvidence", "release.transfer.androidInstallEvidence"]);
export const RELEASE_TRANSFER_WRITE_ACTIONS = Object.freeze(["release.transfer.prepareUpload", "release.transfer.completeUpload", "release.transfer.prepareDownload", "release.transfer.completeDownload"]);
export const RELEASE_TRANSFER_PAGE_SIZE = 4;
export const RELEASE_TRANSFER_SEMANTICS = Object.freeze({ purpose: "file_transfer_only", installationApproval: "not_recorded", savedWork: "not_checked", installation: "not_checked" });
export const releaseTransferSame = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
export const releaseTransferError = (code = "HQ_RELEASE_TRANSFER_INVALID") => { throw Object.assign(new Error(code), { code }); };
const bad = () => releaseTransferError("HQ_RELEASE_TRANSFER_RESPONSE_INVALID");
const stamp = v => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const positive = v => Number.isSafeInteger(v) && v > 0 && v < Number.MAX_SAFE_INTEGER;
const name = v => typeof v === "string" && v.length > 0 && v.length <= 255 && v.trim() === v && !/[\\/:\u0000-\u001f\u007f]/u.test(v) && ![".", ".."].includes(v);
const type = action => ({ "release.transfer.prepareUpload": "upload_prepared", "release.transfer.completeUpload": "uploaded", "release.transfer.prepareDownload": "download_prepared", "release.transfer.completeDownload": "received_verified" })[action];
export const releaseTransferFileValid = f => exact(f, ["kind", "name", "bytes", "sha256"]) && ["windows_installer", "android_apk"].includes(f.kind) && name(f.name) && positive(f.bytes) && hash(f.sha256);
export const releaseTransferVerificationValid = (v, file) => exact(v, ["method", "bytes", "sha256"]) && v.method === "native_whole_file_sha256" && v.bytes === file.bytes && v.sha256 === file.sha256;
const origin = value => { try { const u = new URL(value); return u.protocol === "https:" && !u.username && !u.password && u.origin === value; } catch { return false; } };
export const releaseTransferObjectValid = o => exact(o, ["provider", "origin", "bucket", "objectPath"]) && o.provider === "supabase" && origin(o.origin)
  && typeof o.bucket === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/u.test(o.bucket)
  && typeof o.objectPath === "string" && o.objectPath.length <= 1024 && o.objectPath.split("/").every(p => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(p) && ![".", ".."].includes(p));
const fields = { "release.transfer.list": ["cursor"], "release.transfer.get": ["transferId", "beforeRevision"],
  "release.transfer.installEvidence": ["transferId", "receiveId", "jobId"],
  "release.transfer.androidInstallEvidence": ["transferId", "receiveId", "jobId"],
  "release.transfer.prepareUpload": ["transferId", "operationId", "jobId", "release", "reviewRevision"],
  "release.transfer.completeUpload": ["transferId", "operationId", "jobId", "file", "verification"],
  "release.transfer.prepareDownload": ["transferId", "receiveId", "operationId", "jobId", "reviewRevision"],
  "release.transfer.completeDownload": ["transferId", "receiveId", "operationId", "jobId", "file", "verification"] };
export function validateReleaseTransferRequest(r) {
  if (!Object.hasOwn(fields, r?.action ?? "") || !exact(r, ["action", "storeId", "requestId", ...fields[r.action]]) || !directoryId(r.storeId) || !directoryId(r.requestId)) releaseTransferError();
  for (const key of ["transferId", "receiveId", "operationId", "jobId"]) if (key in r && !directoryId(r[key])) releaseTransferError();
  if ("cursor" in r && r.cursor !== null && !directoryId(r.cursor) || "beforeRevision" in r && r.beforeRevision !== null && !positive(r.beforeRevision)
    || "reviewRevision" in r && !positive(r.reviewRevision) || "release" in r && !releaseCatalogReferenceValid(r.release)
    || "file" in r && (!releaseTransferFileValid(r.file) || !releaseTransferVerificationValid(r.verification, r.file))) releaseTransferError();
  assertReleaseRegistrationSize(r); return r;
}
export function validateReleaseTransferCapability(c, receipt) {
  const upload = receipt.type === "upload_prepared";
  if (!exact(c, upload ? ["kind", "endpoint", "token", "expiresAt", "chunkBytes", "object"] : ["kind", "url", "expiresAt", "object"])
    || !releaseTransferObjectValid(c.object) || !releaseTransferSame(c.object, receipt.object) || !stamp(c.expiresAt)) bad();
  let url; try { url = new URL(upload ? c.endpoint : c.url); } catch { bad(); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) bad();
  const project = /^https:\/\/([a-z]{20})\.supabase\.co$/u.exec(c.object.origin);
  if (!project) bad();
  if (upload ? c.kind !== "tus" || c.chunkBytes !== 6291456 || typeof c.token !== "string" || !c.token || c.token.length > 16384
    || !/^[A-Za-z0-9._-]+$/u.test(c.token) || url.href !== `https://${project[1]}.storage.supabase.co/storage/v1/upload/resumable`
    : c.kind !== "download" || url.origin !== c.object.origin
      || url.pathname !== `/storage/v1/object/sign/${encodeURIComponent(c.object.bucket)}/${c.object.objectPath.split("/").map(encodeURIComponent).join("/")}`
      || [...url.searchParams.keys()].some(k => k !== "token") || url.searchParams.getAll("token").length !== 1
      || !/^[A-Za-z0-9._-]{1,16384}$/u.test(url.searchParams.get("token") ?? "")) bad();
  return c;
}
export function validateReleaseTransferReceipt(r) {
  if (!exact(r, ["organizationId", "storeId", "requestId", "transferId", "receiveId", "operationId", "jobId", "revision", "type", "at", "actor", "pc", "release", "file", "object", "verification", "semantics", "requestHash"])
    || !["organizationId", "storeId", "requestId", "transferId", "operationId", "jobId"].every(k => directoryId(r[k])) || !positive(r.revision) || !stamp(r.at)
    || !["upload_prepared", "uploaded", "download_prepared", "received_verified"].includes(r.type) || !releaseCatalogReferenceValid(r.release)
    || !releaseTransferFileValid(r.file) || !releaseTransferObjectValid(r.object) || !hash(r.requestHash) || !releaseTransferSame(r.semantics, RELEASE_TRANSFER_SEMANTICS)) bad();
  const upload = ["upload_prepared", "uploaded"].includes(r.type), done = ["uploaded", "received_verified"].includes(r.type);
  if (upload ? r.receiveId !== null : !directoryId(r.receiveId)) bad();
  if (done ? !releaseTransferVerificationValid(r.verification, r.file) : r.verification !== null) bad();
  validateUpdateReviewPrincipal({ organizationId: r.organizationId, storeId: r.storeId, effectiveRole: upload ? "hq" : "director", actor: r.actor, pc: r.pc });
  return r;
}
export function releaseTransferPublicEvent(r) {
  validateReleaseTransferReceipt(r);
  return { revision: r.revision, type: r.type, at: r.at, actor: { name: r.actor.name }, pc: { id: r.pc.id, role: r.pc.role },
    verification: r.verification === null ? null : { ...r.verification }, semantics: { ...RELEASE_TRANSFER_SEMANTICS } };
}
function summary(v) {
  if (!exact(v, ["transferId", "file", "release", "upload", "receivedCount", "currentTrust", "semantics"]) || !directoryId(v.transferId) || !releaseTransferFileValid(v.file)
    || !exact(v.upload, ["status", "preparedAt", "completedAt"]) || !["pending", "uploaded"].includes(v.upload.status) || !stamp(v.upload.preparedAt)
    || (v.upload.status === "pending" ? v.upload.completedAt !== null : !stamp(v.upload.completedAt)) || !Number.isSafeInteger(v.receivedCount) || v.receivedCount < 0
    || !exact(v.currentTrust, ["status", "observedAt"]) || !["trusted", "unavailable"].includes(v.currentTrust.status) || !stamp(v.currentTrust.observedAt)
    || !releaseTransferSame(v.semantics, RELEASE_TRANSFER_SEMANTICS)) bad();
  validateUpdateReviewRelease(v.release);
  if (v.file.kind !== (v.release.product.platform === "android" ? "android_apk" : "windows_installer")
    || v.upload.completedAt !== null && v.upload.completedAt < v.upload.preparedAt) bad();
}
export function validateReleaseTransferResponse(request, result, { capability = true } = {}) {
  validateReleaseTransferRequest(request);
  if (request.action === "release.transfer.androidInstallEvidence") return validateAndroidInstallationEvidence(request, result);
  if (request.action === "release.transfer.installEvidence") return validateReleaseInstallationEvidence(request, result);
  if (RELEASE_TRANSFER_WRITE_ACTIONS.includes(request.action)) {
    const prepare = request.action.includes(".prepare"), keys = ["acknowledged", "operationId", "receipt", ...(prepare && capability ? ["capability"] : [])];
    if (!exact(result, keys) || result.acknowledged !== true || result.operationId !== request.operationId) bad();
    const r = validateReleaseTransferReceipt(result.receipt);
    if (["storeId", "requestId", "transferId", "operationId", "jobId"].some(k => r[k] !== request[k]) || r.receiveId !== (request.receiveId ?? null)
      || r.type !== type(request.action) || request.release && !releaseTransferSame(r.release, request.release)
      || request.file && (!releaseTransferSame(r.file, request.file) || !releaseTransferSame(r.verification, request.verification))) bad();
    if (prepare && capability) validateReleaseTransferCapability(result.capability, r);
  } else if (request.action === "release.transfer.list") {
    if (!exact(result, ["storeId", "requestId", "items", "nextCursor"]) || result.storeId !== request.storeId || result.requestId !== request.requestId
      || !Array.isArray(result.items) || result.items.length > RELEASE_TRANSFER_PAGE_SIZE) bad();
    let previous = request.cursor;
    for (const item of result.items) { summary(item); if (previous !== null && item.transferId <= previous) bad(); previous = item.transferId; }
    if (result.nextCursor !== null && (result.items.length !== RELEASE_TRANSFER_PAGE_SIZE || result.nextCursor !== previous)) bad();
  } else {
    if (!exact(result, ["storeId", "requestId", "transfer", "events", "nextBeforeRevision"]) || result.storeId !== request.storeId || result.requestId !== request.requestId
      || result.transfer?.transferId !== request.transferId || !Array.isArray(result.events) || result.events.length > RELEASE_TRANSFER_PAGE_SIZE) bad();
    summary(result.transfer); let previous = request.beforeRevision;
    for (const e of result.events) {
      if (!exact(e, ["revision", "type", "at", "actor", "pc", "verification", "semantics"]) || !positive(e.revision) || previous !== null && e.revision !== previous - 1
        || !["upload_prepared", "uploaded", "download_prepared", "received_verified"].includes(e.type) || !stamp(e.at) || !exact(e.actor, ["name"]) || !directoryName(e.actor.name)
        || !exact(e.pc, ["id", "role"]) || !directoryId(e.pc.id) || !["hq", "store"].includes(e.pc.role)
        || e.pc.role !== (["upload_prepared", "uploaded"].includes(e.type) ? "hq" : "store")
        || (e.type === "uploaded" || e.type === "received_verified" ? !releaseTransferVerificationValid(e.verification, result.transfer.file) : e.verification !== null)
        || !releaseTransferSame(e.semantics, RELEASE_TRANSFER_SEMANTICS)) bad(); previous = e.revision;
    }
    if (result.nextBeforeRevision !== (previous > 1 && result.events.length === RELEASE_TRANSFER_PAGE_SIZE ? previous : null)) bad();
  }
  assertReleaseRegistrationSize(result); return result;
}
