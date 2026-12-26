import { directoryId } from "./headquartersDirectory.js";
import { releaseCatalogReferenceValid } from "./headquartersReleaseCatalog.js";
import { releaseRegistrationExact as exact, releaseRegistrationHashValid as hash, assertReleaseRegistrationSize } from "./headquartersReleaseRegistration.js";
import { androidReleaseProductValid, androidPackageIdentityValid } from "./headquartersAndroidRelease.js";
import { validateAndroidCompiledFormatReport } from "./headquartersAndroidFormats.js";
import { validateAndroidClientFormatReport } from "./headquartersAndroidClientFormats.js";
import { releaseEvidenceApkVerificationValid } from "./headquartersReleaseEvidence.js";
import { canonicalizeJson } from "./deviceSync.js";
import { dailyCloseTextHash } from "./dailyCloseSourceBasis.js";

export const ANDROID_INSTALLATION_EVIDENCE_SCHEMA = "BC-HQ-ANDROID-INSTALL-EVIDENCE-1";
export const ANDROID_INSTALLATION_EVIDENCE_SEMANTICS = Object.freeze({ purpose: "registered_installation_evidence_only",
  installationApproval: "not_recorded", currentDevicePackage: "not_checked", installation: "not_checked" });
const fail = () => { throw Object.assign(new Error("HQ_RELEASE_ANDROID_INSTALL_EVIDENCE_INVALID"), { code: "HQ_RELEASE_ANDROID_INSTALL_EVIDENCE_INVALID" }); };
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const tool = value => exact(value, ["bytes", "sha256"]) && Number.isSafeInteger(value.bytes) && value.bytes > 0 && hash(value.sha256);
// Registered APK facts only; no phone installation, current package trust or
// WebView/clinic database compatibility is certified by this DTO.
export function validateAndroidInstallationEvidence(request, value) {
  if (!exact(request, ["action", "storeId", "requestId", "transferId", "receiveId", "jobId"])
    || request.action !== "release.transfer.androidInstallEvidence"
    || !["storeId", "requestId", "transferId", "receiveId", "jobId"].every(key => directoryId(request[key]))
    || !exact(value, ["schema", "organizationId", "storeId", "requestId", "transferId", "receiveId", "jobId", "observedAt", "registration", "product",
      "apkFile", "inventorySha256", "androidPackage", "expectedSignerSha256", "packageVerification", "signatureVerification", "androidCompiledFormatVerification", "semantics",
      ...(Object.hasOwn(value ?? {}, "androidClientFormatVerification") ? ["androidClientFormatVerification"] : [])])
    || value.schema !== ANDROID_INSTALLATION_EVIDENCE_SCHEMA || !directoryId(value.organizationId)
    || ["storeId", "requestId", "transferId", "receiveId", "jobId"].some(key => value[key] !== request[key])
    || typeof value.observedAt !== "string" || !Number.isFinite(Date.parse(value.observedAt)) || new Date(value.observedAt).toISOString() !== value.observedAt
    || !releaseCatalogReferenceValid(value.registration) || !androidReleaseProductValid(value.product)
    || !exact(value.apkFile, ["path", "bytes", "sha256"])
    || typeof value.apkFile.path !== "string" || value.apkFile.path.length > 255 || value.apkFile.path.trim() !== value.apkFile.path
    || /[\\/:\u0000-\u001f\u007f]/u.test(value.apkFile.path) || !/^.+\.apk$/iu.test(value.apkFile.path)
    || !Number.isSafeInteger(value.apkFile.bytes) || value.apkFile.bytes < 1 || !hash(value.apkFile.sha256)
    || !hash(value.inventorySha256) || !hash(value.expectedSignerSha256)
    || !exact(value.androidPackage, ["packageId", "versionName", "versionCode", "abi", "declaredSignerSha256"])
    || value.androidPackage.declaredSignerSha256 !== value.expectedSignerSha256
    || value.androidPackage.versionName !== value.product.version
    || !same(value.semantics, ANDROID_INSTALLATION_EVIDENCE_SEMANTICS)) fail();
  const { declaredSignerSha256, ...identity } = value.androidPackage;
  if (!androidPackageIdentityValid(identity)
    || dailyCloseTextHash(JSON.stringify([{ path: value.apkFile.path, bytes: value.apkFile.bytes, sha256: value.apkFile.sha256 }])) !== value.inventorySha256
    || !releaseEvidenceApkVerificationValid(value.signatureVerification, { sha256: value.apkFile.sha256, declaredSignerSha256 })) fail();
  const observed = value.packageVerification;
  if (!exact(observed, ["method", "apkSha256", "identity", "tools"]) || observed.method !== "aapt_dump_badging"
    || observed.apkSha256 !== value.apkFile.sha256 || !same(observed.identity, identity)
    || !exact(observed.tools, ["aapt"]) || !tool(observed.tools.aapt)) fail();
  try { validateAndroidCompiledFormatReport(value.androidCompiledFormatVerification, value.apkFile.sha256); } catch { fail(); }
  if (Object.hasOwn(value, "androidClientFormatVerification")) {
    try { validateAndroidClientFormatReport(value.androidClientFormatVerification, value.apkFile.sha256); } catch { fail(); }
    if (["sevenZip", "library"].some(key => !same(value.androidClientFormatVerification.tools[key], value.androidCompiledFormatVerification.tools[key]))) fail();
  }
  assertReleaseRegistrationSize(value); return value;
}
