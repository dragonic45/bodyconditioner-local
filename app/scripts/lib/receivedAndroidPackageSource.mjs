import { createHash } from "node:crypto";
import { validateAndroidInstallationEvidence } from "../../src/domain/headquartersAndroidInstallation.js";
import { releaseTransferExact as exact, releaseTransferFail as fail } from "./releaseTransferFiles.mjs";

export const RECEIVED_ANDROID_PACKAGE_CHUNK_BYTES = 512 * 1024;
const copy = value => structuredClone(value);
const hash = bytes => createHash("sha256").update(bytes).digest("hex").toUpperCase();

// Internal source only. The host supplies an owned, completed receipt and a
// freshly validated central observation, never a renderer-selected path/URL.
// Keeping this source open is not permission to serve it to a device/install.
export function createReceivedAndroidPackageSource({ source, evidence, assertCurrent, signal, onClose = () => {} }) {
  evidence = copy(evidence);
  const request = { action: "release.transfer.androidInstallEvidence", ...Object.fromEntries(
    ["storeId", "requestId", "transferId", "receiveId", "jobId"].map(key => [key, evidence[key]])) };
  validateAndroidInstallationEvidence(request, evidence);
  if (typeof source?.read !== "function" || typeof source?.assertCurrent !== "function" || typeof source?.close !== "function"
    || typeof assertCurrent !== "function" || source.file?.kind !== "android_apk"
    || source.file.name !== evidence.apkFile.path || source.bytes !== evidence.apkFile.bytes || source.file.sha256 !== evidence.apkFile.sha256)
    fail("HQ_RELEASE_TRANSFER_RECEIPT_CHANGED");
  const identity = evidence.androidPackage, chunkSize = RECEIVED_ANDROID_PACKAGE_CHUNK_BYTES;
  const chunkCount = Math.ceil(evidence.apkFile.bytes / chunkSize);
  const metadata = { ok: true, available: true, packageId: identity.packageId, versionName: identity.versionName,
    versionCode: identity.versionCode, bytes: evidence.apkFile.bytes, sha256: evidence.apkFile.sha256.toUpperCase(),
    signerSha256: evidence.expectedSignerSha256.toUpperCase(), abi: copy(identity.abi), fileName: "app.apk", chunkSize, chunkCount,
    syntheticDataOnly: true, realCustomerDataAllowed: false };
  let closed = false, closeCode = "HQ_RELEASE_TRANSFER_CLOSED", closing;
  const alive = () => { if (signal?.aborted) fail("HQ_RELEASE_TRANSFER_CANCELLED"); if (closed) fail(closeCode); };
  const check = async () => {
    alive(); await assertCurrent(); alive(); await source.assertCurrent(); alive(); await assertCurrent(); alive();
  };
  const close = () => {
    if (closing) return closing;
    closed = true; signal?.removeEventListener("abort", aborted);
    closing = Promise.resolve().then(() => source.close()).finally(onClose); return closing;
  };
  const aborted = () => { closeCode = "HQ_RELEASE_TRANSFER_CANCELLED"; close().catch(() => {}); };
  signal?.addEventListener("abort", aborted, { once: true });
  if (signal?.aborted) aborted();
  return Object.freeze({
    get evidence() { return copy(evidence); },
    async status() { await check(); const value = copy(metadata); await check(); return value; },
    async chunk(input) {
      // Copy selectors before the first await, so a caller cannot retarget an
      // in-flight read by changing its input object.
      input = copy(input);
      if (!exact(input, ["packageId", "index", ...(Object.hasOwn(input ?? {}, "versionCode") ? ["versionCode"] : [])]))
        fail("ANDROID_PACKAGE_INVALID_REQUEST");
      if (input.packageId !== identity.packageId) fail("ANDROID_PACKAGE_STALE");
      if (Object.hasOwn(input, "versionCode")) {
        if (!Number.isSafeInteger(input.versionCode) || input.versionCode < 1) fail("ANDROID_PACKAGE_INVALID_REQUEST");
        if (input.versionCode !== identity.versionCode) fail("ANDROID_PACKAGE_STALE");
      }
      if (!Number.isSafeInteger(input.index) || input.index < 0 || input.index >= chunkCount) fail("ANDROID_PACKAGE_CHUNK_OUT_OF_RANGE");
      await check();
      const offset = input.index * chunkSize, length = Math.min(chunkSize, metadata.bytes - offset);
      const bytes = await source.read(offset, length);
      await check();
      return { ok: true, packageId: identity.packageId, index: input.index, offset, size: bytes.length,
        dataBase64: bytes.toString("base64"), chunkSha256: hash(bytes), totalSha256: metadata.sha256,
        syntheticDataOnly: true, realCustomerDataAllowed: false };
    },
    close,
  });
}
