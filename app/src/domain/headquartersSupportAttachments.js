import { directoryId, directoryError as fail } from "./headquartersDirectory.js";

// Transport/decoder safety defaults, not subscription or product entitlements.
// Keep the browser, central service and final submission on this one contract.
export const SUPPORT_ATTACHMENT_MAX_COUNT = 5;
export const SUPPORT_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
export const SUPPORT_ATTACHMENT_CHUNK_BYTES = 256 * 1024;
export const SUPPORT_ATTACHMENT_MAX_DIMENSION = 16384;
export const SUPPORT_ATTACHMENT_MAX_PIXELS = 40_000_000;
export const SUPPORT_ATTACHMENT_MEDIA_TYPES = Object.freeze(["image/png", "image/jpeg", "image/webp"]);
export const SUPPORT_ATTACHMENT_ACTIONS = Object.freeze({ put: "support.attachment.put", get: "support.attachment.get" });

const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Object.keys(value).sort().join() === [...keys].sort().join();
const base64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function validateSupportAttachmentDescriptor(value) {
  if (!exact(value, ["id", "mediaType", "size", "sha256", "chunkCount"]) || !directoryId(value.id)
    || !SUPPORT_ATTACHMENT_MEDIA_TYPES.includes(value.mediaType) || !Number.isSafeInteger(value.size) || value.size < 1
    || value.size > SUPPORT_ATTACHMENT_MAX_BYTES || typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256)
    || !Number.isSafeInteger(value.chunkCount) || value.chunkCount !== Math.ceil(value.size / SUPPORT_ATTACHMENT_CHUNK_BYTES))
    fail("HQ_SUPPORT_ATTACHMENT_INVALID");
  return value;
}

export function validateSupportAttachmentDescriptors(values) {
  if (!Array.isArray(values) || values.length > SUPPORT_ATTACHMENT_MAX_COUNT) fail("HQ_SUPPORT_ATTACHMENT_LIMIT");
  const ids = new Set();
  for (const value of values) {
    validateSupportAttachmentDescriptor(value);
    if (ids.has(value.id)) fail("HQ_SUPPORT_ATTACHMENT_INVALID");
    ids.add(value.id);
  }
  return values;
}
export const validateSupportAttachments = validateSupportAttachmentDescriptors;

export function supportAttachmentChunkSize(attachment, chunkIndex) {
  validateSupportAttachmentDescriptor(attachment);
  if (!Number.isSafeInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= attachment.chunkCount)
    fail("HQ_SUPPORT_ATTACHMENT_INVALID");
  return Math.min(SUPPORT_ATTACHMENT_CHUNK_BYTES, attachment.size - chunkIndex * SUPPORT_ATTACHMENT_CHUNK_BYTES);
}

// Reject alternate encodings, whitespace, URL-safe characters and nonzero pad
// bits before a server decoder can silently normalize them. This is browser safe.
export function validateSupportAttachmentChunk(data, expectedBytes) {
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > SUPPORT_ATTACHMENT_CHUNK_BYTES
    || typeof data !== "string" || data.length !== 4 * Math.ceil(expectedBytes / 3)
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
    fail("HQ_SUPPORT_ATTACHMENT_CHUNK_INVALID");
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  if (data.length / 4 * 3 - padding !== expectedBytes
    || padding === 2 && (base64Alphabet.indexOf(data.at(-3)) & 15) !== 0
    || padding === 1 && (base64Alphabet.indexOf(data.at(-2)) & 3) !== 0)
    fail("HQ_SUPPORT_ATTACHMENT_CHUNK_INVALID");
  return data;
}

export function validateSupportAttachmentRequest(request) {
  const put = request?.action === SUPPORT_ATTACHMENT_ACTIONS.put;
  const fields = put ? ["operationId", "ticketId", "attachment", "chunkIndex", "data"]
    : request?.action === SUPPORT_ATTACHMENT_ACTIONS.get ? ["ticketId", "attachmentId", "chunkIndex"] : null;
  if (!fields || !exact(request, ["action", "storeId", ...fields]) || !directoryId(request.storeId) || !directoryId(request.ticketId))
    fail("HQ_SUPPORT_ATTACHMENT_INVALID");
  if (put) {
    if (!directoryId(request.operationId)) fail("HQ_SUPPORT_ATTACHMENT_INVALID");
    validateSupportAttachmentChunk(request.data, supportAttachmentChunkSize(request.attachment, request.chunkIndex));
  } else if (!directoryId(request.attachmentId) || !Number.isSafeInteger(request.chunkIndex) || request.chunkIndex < 0
    || request.chunkIndex >= Math.ceil(SUPPORT_ATTACHMENT_MAX_BYTES / SUPPORT_ATTACHMENT_CHUNK_BYTES))
    fail("HQ_SUPPORT_ATTACHMENT_INVALID");
  return request;
}

export function validateSupportAttachmentResponse(request, result) {
  validateSupportAttachmentRequest(request);
  try {
    if (request.action === SUPPORT_ATTACHMENT_ACTIONS.put) {
      if (!exact(result, ["ok", "ticketId", "attachmentId", "chunkIndex", "chunkCount", "replayed"]) || result.ok !== true
        || result.ticketId !== request.ticketId || result.attachmentId !== request.attachment.id
        || result.chunkIndex !== request.chunkIndex || result.chunkCount !== request.attachment.chunkCount || typeof result.replayed !== "boolean")
        fail("HQ_SUPPORT_ATTACHMENT_RESPONSE_INVALID");
    } else {
      if (!exact(result, ["ok", "ticketId", "attachment", "chunkIndex", "data"]) || result.ok !== true
        || result.ticketId !== request.ticketId || result.attachment?.id !== request.attachmentId || result.chunkIndex !== request.chunkIndex)
        fail("HQ_SUPPORT_ATTACHMENT_RESPONSE_INVALID");
      validateSupportAttachmentChunk(result.data, supportAttachmentChunkSize(result.attachment, result.chunkIndex));
    }
  } catch { fail("HQ_SUPPORT_ATTACHMENT_RESPONSE_INVALID"); }
  return result;
}
