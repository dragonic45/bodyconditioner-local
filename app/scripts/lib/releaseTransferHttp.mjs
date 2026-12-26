import { RELEASE_TRANSFER_CHUNK_BYTES, releaseTransferExact as exact, releaseTransferFail as fail,
  validateReleaseTransferFile } from "./releaseTransferFiles.mjs";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";

const TUS = "1.0.0", ENDPOINT = "/storage/v1/upload/resumable";
const integer = value => typeof value === "string" && /^(?:0|[1-9][0-9]*)$/u.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
const mime = file => file.kind === "windows_installer" ? "application/vnd.microsoft.portable-executable" : "application/vnd.android.package-archive";
const stamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const segment = value => typeof value === "string" && value.length > 0 && value.length <= 256
  && !/[\\/%\u0000-\u0020\u007f?#:]/u.test(value) && value !== "." && value !== "..";
const objectPath = value => typeof value === "string" && value.length <= 2048 && value.split("/").every(segment);
export function validateReleaseTransferOrigin(value) {
  let url; try { url = new URL(value); } catch { fail("HQ_RELEASE_TRANSFER_ORIGIN_INVALID"); }
  if (url.origin !== value || url.username || url.password || url.hash || url.search || url.pathname !== "/"
    || url.protocol !== "https:") fail("HQ_RELEASE_TRANSFER_ORIGIN_INVALID");
  return value;
}
export function validateReleaseTransferObject(value, allowedOrigins, options = {}) {
  if (!exact(value, ["provider", "origin", "bucket", "objectPath"]) || value.provider !== "supabase" || !Array.isArray(allowedOrigins)
    || !allowedOrigins.includes(value.origin) || !segment(value.bucket) || !objectPath(value.objectPath)) fail("HQ_RELEASE_TRANSFER_OBJECT_INVALID");
  validateReleaseTransferOrigin(value.origin, options); return value;
}
const pathOf = object => `/storage/v1/object/sign/${encodeURIComponent(object.bucket)}/${object.objectPath.split("/").map(encodeURIComponent).join("/")}`;
const tusOriginFor = origin => /^https:\/\/[a-z]{20}\.supabase\.co$/u.test(origin) ? origin.replace(".supabase.co", ".storage.supabase.co") : origin;
function approvedUrl(value, object, kind, endpoint) {
  let url; try { url = new URL(value); } catch { fail("HQ_RELEASE_TRANSFER_URL_INVALID"); }
  if (url.origin !== (kind === "download" ? object.origin : tusOriginFor(object.origin))
    || url.username || url.password || url.hash || /[\\\u0000-\u0020\u007f]/u.test(value)) fail("HQ_RELEASE_TRANSFER_URL_INVALID");
  if (kind === "download") {
    const params = [...url.searchParams.keys()];
    if (url.pathname !== pathOf(object) || params.length !== 1 || params[0] !== "token" || !url.searchParams.get("token")) fail("HQ_RELEASE_TRANSFER_URL_INVALID");
  } else if (url.search || (kind === "endpoint" ? url.pathname !== ENDPOINT : !url.pathname.startsWith(`${ENDPOINT}/`)
    || !url.pathname.slice(ENDPOINT.length + 1).split("/").every(part => /^[A-Za-z0-9_.~=-]+$/u.test(part) && part !== "." && part !== ".."))) fail("HQ_RELEASE_TRANSFER_URL_INVALID");
  if (endpoint && new URL(endpoint).origin !== url.origin) fail("HQ_RELEASE_TRANSFER_URL_INVALID");
  return url.href;
}
function capability(value, direction, object, allowedOrigins, options) {
  validateReleaseTransferObject(object, allowedOrigins, options);
  if (!exact(value, direction === "upload" ? ["kind", "endpoint", "token", "expiresAt", "chunkBytes", "object"] : ["kind", "url", "expiresAt", "object"])
    || !stamp(value.expiresAt) || Date.parse(value.expiresAt) <= Date.now() || canonicalizeJson(value.object) !== canonicalizeJson(object)) fail("HQ_RELEASE_TRANSFER_CAPABILITY_INVALID");
  if (direction === "upload") {
    if (value.kind !== "tus" || value.chunkBytes !== RELEASE_TRANSFER_CHUNK_BYTES || typeof value.token !== "string"
      || !value.token || value.token.length > 16384 || /[\s\u0000-\u001f\u007f]/u.test(value.token)) fail("HQ_RELEASE_TRANSFER_CAPABILITY_INVALID");
    if (!allowedOrigins.includes(tusOriginFor(object.origin))) fail("HQ_RELEASE_TRANSFER_ORIGIN_INVALID");
    approvedUrl(value.endpoint, object, "endpoint");
  } else if (value.kind !== "download") fail("HQ_RELEASE_TRANSFER_CAPABILITY_INVALID");
  else approvedUrl(value.url, object, "download");
  return value;
}
function safeCode(error) { return /^HQ_RELEASE_TRANSFER_[A-Z_]+$/u.test(error?.code ?? "") ? error.code : "HQ_RELEASE_TRANSFER_NETWORK_FAILED"; }

// No credentials from this transport reach logs or a browser response. Exact
// origins come from managed native configuration, never renderer arguments.
export function createReleaseTransferHttp({ allowedOrigins, timeoutMs = 90000 } = {}) {
  if (!Array.isArray(allowedOrigins) || !allowedOrigins.length || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000) fail("HQ_RELEASE_TRANSFER_HTTP_CONFIGURATION_REQUIRED");
  const options = {};
  allowedOrigins = [...new Set(allowedOrigins.map(origin => validateReleaseTransferOrigin(origin, options)))];
  const request = async (url, init, signal, work) => {
    const abort = new AbortController(), timeout = setTimeout(() => abort.abort(), timeoutMs);
    const stop = () => abort.abort(); signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) abort.abort();
    let response;
    try {
      response = await fetch(url, { ...init, redirect: "error", signal: abort.signal });
      if (response.redirected || response.url !== url) fail("HQ_RELEASE_TRANSFER_REDIRECT_REJECTED");
      return await work(response);
    } catch (error) {
      fail(signal?.aborted ? "HQ_RELEASE_TRANSFER_CANCELLED" : abort.signal.aborted ? "HQ_RELEASE_TRANSFER_TIMEOUT" : safeCode(error));
    } finally {
      clearTimeout(timeout); signal?.removeEventListener("abort", stop);
      try { if (response?.body && !response.body.locked) await response.body.cancel(); } catch { /* body already consumed */ }
    }
  };
  const responseStatus = (r, accepted) => {
    if (!accepted.includes(r.status)) fail([401, 403].includes(r.status) ? "HQ_RELEASE_TRANSFER_CAPABILITY_EXPIRED"
      : [404, 410].includes(r.status) ? "HQ_RELEASE_TRANSFER_UPLOAD_EXPIRED" : r.status === 409 ? "HQ_RELEASE_TRANSFER_CONFLICT" : "HQ_RELEASE_TRANSFER_HTTP_FAILED");
  };
  const checkTus = r => { if (r.headers.get("tus-resumable") !== TUS) fail("HQ_RELEASE_TRANSFER_TUS_INVALID"); };
  return Object.freeze({
    async upload({ source, file, object, capability: grant, uploadUrl = null, signal, checkpoint = async () => {}, assertCurrent = async () => {} }) {
      file = validateReleaseTransferFile(file); grant = capability(grant, "upload", object, allowedOrigins, options);
      await assertCurrent(); await source.assertCurrent();
      const headers = { "tus-resumable": TUS, "x-signature": grant.token, "x-upsert": "false" };
      const current = async () => {
        if (Date.parse(grant.expiresAt) <= Date.now()) fail("HQ_RELEASE_TRANSFER_CAPABILITY_EXPIRED");
        if (signal?.aborted) fail("HQ_RELEASE_TRANSFER_CANCELLED"); await assertCurrent(); await source.assertCurrent();
      };
      let offset = 0;
      if (uploadUrl !== null) {
        uploadUrl = approvedUrl(uploadUrl, object, "upload", grant.endpoint);
        await current();
        offset = await request(uploadUrl, { method: "HEAD", headers }, signal, r => {
          if ([404, 410].includes(r.status)) return null;
          responseStatus(r, [200, 204]); checkTus(r);
          const at = integer(r.headers.get("upload-offset")), length = integer(r.headers.get("upload-length"));
          if (at === null || at > file.bytes || length !== file.bytes) fail("HQ_RELEASE_TRANSFER_TUS_INVALID");
          return at;
        });
        if (offset === null) { uploadUrl = null; offset = 0; }
      }
      if (uploadUrl === null) {
        const metadata = Object.entries({ bucketName: object.bucket, objectName: object.objectPath, contentType: mime(file), cacheControl: "0" })
          .map(([key, value]) => `${key} ${Buffer.from(value).toString("base64")}`).join(",");
        await current();
        uploadUrl = await request(approvedUrl(grant.endpoint, object, "endpoint"), { method: "POST",
          headers: { ...headers, "upload-length": String(file.bytes), "upload-metadata": metadata, "content-length": "0" }, body: Buffer.alloc(0) }, signal, r => {
          responseStatus(r, [201]); checkTus(r);
          const location = r.headers.get("location");
          if (!location) fail("HQ_RELEASE_TRANSFER_TUS_INVALID");
          return approvedUrl(new URL(location, grant.endpoint).href, object, "upload", grant.endpoint);
        });
        // Persist the exact resumable URL before any data PATCH. It is private
        // custody state; unlike a signed token it never enters the public DTO.
        await checkpoint({ uploadUrl, bytes: 0 });
      }
      await checkpoint({ uploadUrl, bytes: offset });
      while (offset < file.bytes) {
        await current(); const body = await source.read(offset, Math.min(RELEASE_TRANSFER_CHUNK_BYTES, file.bytes - offset));
        const next = await request(uploadUrl, { method: "PATCH", headers: { ...headers, "content-type": "application/offset+octet-stream",
          "content-length": String(body.length), "upload-offset": String(offset) }, body }, signal, r => {
          responseStatus(r, [204]); checkTus(r); const at = integer(r.headers.get("upload-offset"));
          if (at !== offset + body.length) fail("HQ_RELEASE_TRANSFER_TUS_INVALID"); return at;
        });
        offset = next; await checkpoint({ uploadUrl, bytes: offset });
      }
      await current(); await source.verify();
      return { method: "native_whole_file_sha256", bytes: file.bytes, sha256: file.sha256 };
    },
    async download({ destination, file, object, capability: grant, signal, checkpoint = async () => {}, assertCurrent = async () => {} }) {
      file = validateReleaseTransferFile(file); grant = capability(grant, "download", object, allowedOrigins, options);
      await assertCurrent(); await destination.assertCurrent();
      if (destination.completed) {
        await destination.verify(); await assertCurrent(); return { method: "native_whole_file_sha256", bytes: file.bytes, sha256: file.sha256 };
      }
      const offset = destination.bytes;
      if (offset < file.bytes) await request(approvedUrl(grant.url, object, "download"), { method: "GET",
        headers: { "accept-encoding": "identity", ...(offset ? { range: `bytes=${offset}-` } : {}) } }, signal, async r => {
        responseStatus(r, offset ? [206] : [200, 206]);
        if (r.headers.get("content-encoding") && r.headers.get("content-encoding") !== "identity") fail("HQ_RELEASE_TRANSFER_RANGE_INVALID");
        const remaining = file.bytes - offset;
        if (integer(r.headers.get("content-length")) !== remaining) fail("HQ_RELEASE_TRANSFER_SIZE_MISMATCH");
        if (r.status === 206 && r.headers.get("content-range") !== `bytes ${offset}-${file.bytes - 1}/${file.bytes}`) fail("HQ_RELEASE_TRANSFER_RANGE_INVALID");
        if (!r.body) fail("HQ_RELEASE_TRANSFER_HTTP_FAILED");
        let saved = offset;
        try {
          for await (const bytes of r.body) {
            await destination.write(bytes);
            if (destination.bytes - saved >= RELEASE_TRANSFER_CHUNK_BYTES) {
              await assertCurrent(); const point = await destination.checkpoint(); await checkpoint(point); saved = point.bytes;
            }
          }
        } finally {
          // A failed response preserves only the bytes durably committed here.
          const point = await destination.checkpoint(); await checkpoint(point);
        }
        if (destination.bytes !== file.bytes) fail("HQ_RELEASE_TRANSFER_SIZE_MISMATCH");
      });
      await assertCurrent(); const verification = await destination.finish(); await assertCurrent(); return verification;
    },
  });
}
