import { directoryId } from "./headquartersDirectory.js";
import { centralTokenValid } from "./headquartersAuthentication.js";
import { validateSupportAttachmentChunk } from "./headquartersSupportAttachments.js";

export const STORE_BUSINESS_VERIFICATION_SCHEMA = "BC-STORE-BUSINESS-VERIFICATION-1";
export const STORE_BUSINESS_VERIFICATION_POLICY = "business-registration-v1";
export const STORE_BUSINESS_VERIFICATION_MAX_BYTES = 5 * 1024 * 1024;
export const STORE_BUSINESS_VERIFICATION_CHUNK_BYTES = 256 * 1024;
export const storeBusinessVerificationError = code => { throw Object.assign(new Error(code), { code }); };
const fail = storeBusinessVerificationError;
const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...fields].sort().join();

export function validateStoreBusinessVerificationDocument(value) {
  if (!exact(value, ["id", "mediaType", "size", "sha256", "chunkCount"]) || !directoryId(value.id)
    || !["application/pdf", "image/png", "image/jpeg"].includes(value.mediaType)
    || !Number.isSafeInteger(value.size) || value.size < 1 || value.size > STORE_BUSINESS_VERIFICATION_MAX_BYTES
    || !/^[a-f0-9]{64}$/.test(value.sha256) || value.chunkCount !== Math.ceil(value.size / STORE_BUSINESS_VERIFICATION_CHUNK_BYTES))
    fail("HQ_STORE_VERIFICATION_DOCUMENT_INVALID");
  return value;
}
export function storeBusinessVerificationChunkSize(document, chunkIndex) {
  validateStoreBusinessVerificationDocument(document);
  if (!Number.isSafeInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= document.chunkCount) fail("HQ_STORE_VERIFICATION_DOCUMENT_INVALID");
  return Math.min(STORE_BUSINESS_VERIFICATION_CHUNK_BYTES, document.size - chunkIndex * STORE_BUSINESS_VERIFICATION_CHUNK_BYTES);
}
function validateRequest(value, withToken) {
  const actions = { status: ["storeId"], list: [],
    upload: ["storeId", "operationId", "expectedRevision", "submissionId", "document", "chunkIndex", "data"],
    submit: ["storeId", "operationId", "expectedRevision", "submissionId", "document"],
    review: ["storeId", "operationId", "expectedRevision", "state", "note"],
    document: ["storeId", "submissionId", "chunkIndex"] };
  const fields = Object.hasOwn(actions, value?.action) ? actions[value.action] : null;
  if (!fields || !exact(value, ["schema", "action", ...(withToken ? ["sessionToken"] : []), ...fields])
    || value.schema !== STORE_BUSINESS_VERIFICATION_SCHEMA || withToken && !centralTokenValid(value.sessionToken)
    || fields.includes("storeId") && !directoryId(value.storeId)
    || fields.includes("operationId") && !directoryId(value.operationId)
    || fields.includes("expectedRevision") && (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 1)
    || fields.includes("submissionId") && !directoryId(value.submissionId)) fail("HQ_STORE_VERIFICATION_INVALID");
  if (fields.includes("document")) validateStoreBusinessVerificationDocument(value.document);
  if (value.action === "upload") validateSupportAttachmentChunk(value.data, storeBusinessVerificationChunkSize(value.document, value.chunkIndex));
  if (value.action === "document" && (!Number.isSafeInteger(value.chunkIndex) || value.chunkIndex < 0)) fail("HQ_STORE_VERIFICATION_INVALID");
  if (value.action === "review" && (!["approved", "needs-changes"].includes(value.state)
    || typeof value.note !== "string" || value.note.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value.note)
    || value.state === "needs-changes" && !value.note.trim())) fail("HQ_STORE_VERIFICATION_INVALID");
  return value;
}
export const validateStoreBusinessVerificationRequest = value => validateRequest(value, true);
export const validateStoreBusinessVerificationInput = value => validateRequest(value, false);

export function validateStoreBusinessVerificationResult(value) {
  if (!value || value.ok !== true) fail("HQ_STORE_VERIFICATION_RESPONSE_INVALID");
  const status = row => {
    const fields = ["ok", "schema", "organizationId", "storeId", "storeName", "policyId", "state", "revision", "submission", "review", "restricted", "checkedAt"];
    if (!exact(row, [...fields, ...(Object.hasOwn(row, "replayed") ? ["replayed"] : [])])
      || row.ok !== true || row.schema !== STORE_BUSINESS_VERIFICATION_SCHEMA || !directoryId(row.organizationId) || !directoryId(row.storeId)
      || typeof row.storeName !== "string" || ![null, STORE_BUSINESS_VERIFICATION_POLICY].includes(row.policyId)
      || !["unsubmitted", "submitted", "needs-changes", "approved"].includes(row.state)
      || !Number.isSafeInteger(row.revision) || row.revision < 0 || typeof row.restricted !== "boolean"
      || typeof row.checkedAt !== "string" || !Number.isFinite(Date.parse(row.checkedAt))
      || row.restricted !== (row.policyId !== null && row.state !== "approved")
      || Object.hasOwn(row, "replayed") && typeof row.replayed !== "boolean") fail("HQ_STORE_VERIFICATION_RESPONSE_INVALID");
    if (row.submission !== null) {
      if (!exact(row.submission, ["submissionId", "document", "submittedAt", "submittedBy"]) || !directoryId(row.submission.submissionId)
        || !directoryId(row.submission.submittedBy) || !Number.isFinite(Date.parse(row.submission.submittedAt))) fail("HQ_STORE_VERIFICATION_RESPONSE_INVALID");
      validateStoreBusinessVerificationDocument(row.submission.document);
    }
    if (row.review !== null && (!exact(row.review, ["state", "note", "at", "by"]) || row.review.state !== row.state
      || !["approved", "needs-changes"].includes(row.review.state) || typeof row.review.note !== "string"
      || !directoryId(row.review.by) || !Number.isFinite(Date.parse(row.review.at)))) fail("HQ_STORE_VERIFICATION_RESPONSE_INVALID");
    if (row.policyId !== null && row.state !== "unsubmitted" && !row.submission) fail("HQ_STORE_VERIFICATION_RESPONSE_INVALID");
    return row;
  };
  if (Object.hasOwn(value, "stores")) {
    if (!exact(value, ["ok", "schema", "organizationId", "stores"]) || value.schema !== STORE_BUSINESS_VERIFICATION_SCHEMA
      || !directoryId(value.organizationId) || !Array.isArray(value.stores)) fail("HQ_STORE_VERIFICATION_RESPONSE_INVALID");
    for (const row of value.stores) { status(row); if (row.organizationId !== value.organizationId) fail("HQ_STORE_VERIFICATION_RESPONSE_INVALID"); }
  } else if (Object.hasOwn(value, "state")) status(value);
  else if (Object.hasOwn(value, "data")) {
    if (!exact(value, ["ok", "submissionId", "document", "chunkIndex", "data"]) || !directoryId(value.submissionId)) fail("HQ_STORE_VERIFICATION_RESPONSE_INVALID");
    validateSupportAttachmentChunk(value.data, storeBusinessVerificationChunkSize(value.document, value.chunkIndex));
  } else if (!exact(value, ["ok", "submissionId", "chunkIndex", "chunkCount", "replayed"]) || !directoryId(value.submissionId)
    || !Number.isSafeInteger(value.chunkIndex) || !Number.isSafeInteger(value.chunkCount) || value.chunkCount < 1 || value.chunkCount > 20
    || value.chunkIndex < 0 || value.chunkIndex >= value.chunkCount || typeof value.replayed !== "boolean") fail("HQ_STORE_VERIFICATION_RESPONSE_INVALID");
  return value;
}
