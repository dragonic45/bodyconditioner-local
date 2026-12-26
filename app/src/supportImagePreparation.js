import { createUuidV4 } from "./domain/clinic.js";
import { SUPPORT_ATTACHMENT_MAX_BYTES, SUPPORT_ATTACHMENT_CHUNK_BYTES, SUPPORT_ATTACHMENT_MAX_DIMENSION,
  SUPPORT_ATTACHMENT_MAX_PIXELS, SUPPORT_ATTACHMENT_MEDIA_TYPES, validateSupportAttachmentDescriptor,
  validateSupportAttachmentChunk, supportAttachmentChunkSize } from "./domain/headquartersSupportAttachments.js";

const fail = (code = "HQ_SUPPORT_IMAGE_INVALID") => { throw Object.assign(new Error(code), { code }); };
const ascii = (bytes, from, length) => String.fromCharCode(...bytes.subarray(from, from + length));
const dimensions = (width, height) => {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
    || width > SUPPORT_ATTACHMENT_MAX_DIMENSION || height > SUPPORT_ATTACHMENT_MAX_DIMENSION
    || width * height > SUPPORT_ATTACHMENT_MAX_PIXELS) fail("HQ_SUPPORT_IMAGE_DIMENSIONS");
  return { width, height };
};

// Inspect the bounded file before asking a browser decoder to allocate pixels.
// Metadata may be present in the selected source, but is never copied to output.
export function inspectSupportImage(bytes, declaredType) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > SUPPORT_ATTACHMENT_MAX_BYTES) fail("HQ_SUPPORT_ATTACHMENT_LIMIT");
  if (!SUPPORT_ATTACHMENT_MEDIA_TYPES.includes(declaredType)) fail("HQ_SUPPORT_IMAGE_FORMAT");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let size, mediaType;
  if (bytes.length >= 33 && bytes[0] === 137 && ascii(bytes, 1, 7) === "PNG\r\n\x1a\n") {
    mediaType = "image/png";
    let offset = 8, ended = false;
    while (offset + 12 <= bytes.length) {
      const length = view.getUint32(offset), name = ascii(bytes, offset + 4, 4);
      if (length > bytes.length - offset - 12) fail();
      if (["acTL", "fcTL", "fdAT"].includes(name)) fail("HQ_SUPPORT_IMAGE_ANIMATED");
      if (offset === 8) {
        if (name !== "IHDR" || length !== 13) fail();
        size = dimensions(view.getUint32(offset + 8), view.getUint32(offset + 12));
      } else if (name === "IHDR") fail();
      offset += length + 12;
      if (name === "IEND") { if (length !== 0 || offset !== bytes.length) fail(); ended = true; break; }
    }
    if (!ended || !size) fail();
  } else if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    mediaType = "image/webp";
    if (view.getUint32(4, true) + 8 !== bytes.length) fail();
    let offset = 12, frames = 0;
    while (offset + 8 <= bytes.length) {
      const name = ascii(bytes, offset, 4), length = view.getUint32(offset + 4, true), start = offset + 8;
      if (length > bytes.length - start) fail();
      if (["ANIM", "ANMF"].includes(name)) fail("HQ_SUPPORT_IMAGE_ANIMATED");
      if (name === "VP8X") {
        if (length !== 10) fail();
        if (bytes[start] & 2) fail("HQ_SUPPORT_IMAGE_ANIMATED");
        size = dimensions(1 + bytes[start + 4] + bytes[start + 5] * 256 + bytes[start + 6] * 65536,
          1 + bytes[start + 7] + bytes[start + 8] * 256 + bytes[start + 9] * 65536);
      }
      if (name === "VP8 ") {
        if (++frames > 1) fail("HQ_SUPPORT_IMAGE_ANIMATED");
        if (length < 10 || ascii(bytes, start + 3, 3) !== "\x9d\x01\x2a") fail();
        const frame = dimensions(view.getUint16(start + 6, true) & 16383, view.getUint16(start + 8, true) & 16383);
        if (size && (size.width !== frame.width || size.height !== frame.height)) fail();
        size = frame;
      }
      if (name === "VP8L") {
        if (++frames > 1) fail("HQ_SUPPORT_IMAGE_ANIMATED");
        if (length < 5 || bytes[start] !== 47) fail();
        const frame = dimensions(1 + bytes[start + 1] + ((bytes[start + 2] & 63) << 8),
          1 + (bytes[start + 2] >> 6) + (bytes[start + 3] << 2) + ((bytes[start + 4] & 15) << 10));
        if (size && (size.width !== frame.width || size.height !== frame.height)) fail();
        size = frame;
      }
      offset = start + length + (length % 2);
    }
    if (offset !== bytes.length || frames !== 1 || !size) fail();
  } else if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216) {
    mediaType = "image/jpeg";
    let offset = 2, frames = 0, ended = false;
    while (offset < bytes.length) {
      if (bytes[offset++] !== 255) fail();
      while (offset < bytes.length && bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 217) { ended = offset === bytes.length; break; }
      if (marker === 216 || marker === 0 || marker === undefined) fail();
      if (marker === 1 || marker >= 208 && marker <= 215) continue;
      if (offset + 2 > bytes.length) fail();
      const length = view.getUint16(offset);
      if (length < 2 || length > bytes.length - offset) fail();
      if (marker === 226 && ascii(bytes, offset + 2, 4) === "MPF\0") fail("HQ_SUPPORT_IMAGE_ANIMATED");
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
        if (++frames > 1) fail("HQ_SUPPORT_IMAGE_ANIMATED");
        if (length < 8) fail();
        size = dimensions(view.getUint16(offset + 5), view.getUint16(offset + 3));
      }
      offset += length;
      if (marker === 218) {
        while (offset < bytes.length) {
          if (bytes[offset] !== 255) { offset++; continue; }
          if (bytes[offset + 1] === 0 || bytes[offset + 1] >= 208 && bytes[offset + 1] <= 215) { offset += 2; continue; }
          break;
        }
      }
    }
    if (!ended || frames !== 1 || !size) fail();
  } else fail("HQ_SUPPORT_IMAGE_FORMAT");
  if (mediaType !== declaredType) fail("HQ_SUPPORT_IMAGE_FORMAT");
  return { mediaType, ...size };
}

const digest = async bytes => Array.from(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes)), x => x.toString(16).padStart(2, "0")).join("");
const encode64 = bytes => {
  let text = "";
  for (let offset = 0; offset < bytes.length; offset += 16384) text += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return btoa(text);
};
const decode64 = data => Uint8Array.from(atob(data), char => char.charCodeAt(0));

export async function supportUploadFromBlob(blob, id = createUuidV4()) {
  if (!(blob instanceof Blob) || blob.size > SUPPORT_ATTACHMENT_MAX_BYTES) fail("HQ_SUPPORT_ATTACHMENT_LIMIT");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  inspectSupportImage(bytes, blob.type);
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += SUPPORT_ATTACHMENT_CHUNK_BYTES) chunks.push(encode64(bytes.subarray(offset, offset + SUPPORT_ATTACHMENT_CHUNK_BYTES)));
  const attachment = validateSupportAttachmentDescriptor({ id, mediaType: blob.type, size: bytes.length, sha256: await digest(bytes), chunkCount: chunks.length });
  return { attachment, chunks };
}

export async function supportUploadBlob(upload) {
  const attachment = validateSupportAttachmentDescriptor(upload?.attachment);
  if (!Array.isArray(upload.chunks) || upload.chunks.length !== attachment.chunkCount) fail("HQ_SUPPORT_ATTACHMENT_INVALID");
  const bytes = new Uint8Array(attachment.size);
  upload.chunks.forEach((data, index) => {
    validateSupportAttachmentChunk(data, supportAttachmentChunkSize(attachment, index));
    bytes.set(decode64(data), index * SUPPORT_ATTACHMENT_CHUNK_BYTES);
  });
  if (await digest(bytes) !== attachment.sha256) fail("HQ_SUPPORT_ATTACHMENT_HASH_MISMATCH");
  inspectSupportImage(bytes, attachment.mediaType);
  return new Blob([bytes], { type: attachment.mediaType });
}

async function decodeImage(blob) {
  if (typeof globalThis.createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
  const url = URL.createObjectURL(blob), img = new Image();
  try {
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(Object.assign(new Error("HQ_SUPPORT_IMAGE_INVALID"), { code: "HQ_SUPPORT_IMAGE_INVALID" })); img.src = url; });
    return { image: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (error) { URL.revokeObjectURL(url); throw error; }
}

export function supportRedactionPixels(rect, width, height) {
  dimensions(width, height);
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
    || rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0
    || rect.x + rect.width > 100 || rect.y + rect.height > 100) fail("HQ_SUPPORT_IMAGE_REDACTION_INVALID");
  const x = Math.floor(rect.x / 100 * width), y = Math.floor(rect.y / 100 * height);
  return { x, y, width: Math.ceil((rect.x + rect.width) / 100 * width) - x, height: Math.ceil((rect.y + rect.height) / 100 * height) - y };
}

async function normalize(blob, rectangles = []) {
  inspectSupportImage(new Uint8Array(await blob.arrayBuffer()), blob.type);
  const decoded = await decodeImage(blob);
  try {
    dimensions(decoded.width, decoded.height);
    const canvas = document.createElement("canvas"); canvas.width = decoded.width; canvas.height = decoded.height;
    try {
      const context = canvas.getContext("2d"); if (!context) fail("HQ_SUPPORT_IMAGE_UNAVAILABLE");
      context.drawImage(decoded.image, 0, 0);
      context.fillStyle = "#000000";
      for (const rect of rectangles) { const area = supportRedactionPixels(rect, decoded.width, decoded.height); context.fillRect(area.x, area.y, area.width, area.height); }
      const result = await new Promise(resolve => canvas.toBlob(resolve, blob.type, 0.92));
      if (!result) fail("HQ_SUPPORT_IMAGE_UNAVAILABLE");
      return await supportUploadFromBlob(result);
    } finally { canvas.width = 0; canvas.height = 0; }
  } finally { decoded.close(); }
}

// The selected File is read only. Only the newly encoded raster enters a draft.
export const prepareSupportImage = file => normalize(file);
export const redactSupportImage = async (upload, rectangles) => {
  if (!Array.isArray(rectangles) || rectangles.length === 0) fail("HQ_SUPPORT_IMAGE_REDACTION_INVALID");
  return normalize(await supportUploadBlob(upload), rectangles);
};

export async function readSupportAttachment({ attachment, ticketId, read, isCurrent = () => true }) {
  validateSupportAttachmentDescriptor(attachment);
  const chunks = [];
  for (let chunkIndex = 0; chunkIndex < attachment.chunkCount; chunkIndex++) {
    if (!isCurrent()) fail("HQ_SUPPORT_CONTEXT_CHANGED");
    const result = await read({ attachmentId: attachment.id, chunkIndex });
    if (!isCurrent()) fail("HQ_SUPPORT_CONTEXT_CHANGED");
    if (result?.ok !== true || result.ticketId !== ticketId || result.chunkIndex !== chunkIndex
      || ["id", "mediaType", "size", "sha256", "chunkCount"].some(key => result.attachment?.[key] !== attachment[key])) fail("HQ_SUPPORT_ATTACHMENT_INVALID");
    validateSupportAttachmentChunk(result.data, supportAttachmentChunkSize(attachment, chunkIndex)); chunks.push(result.data);
  }
  const blob = await supportUploadBlob({ attachment, chunks });
  if (!isCurrent()) fail("HQ_SUPPORT_CONTEXT_CHANGED");
  return blob;
}
