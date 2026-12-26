import { canonicalizeJson } from "./deviceSync.js";
import { directoryId } from "./headquartersDirectory.js";
import { validateAndroidCompiledFormats, validateAndroidCompiledFormatReport } from "./headquartersAndroidFormats.js";
import { validateClientFormats } from "./headquartersClientFormats.js";
import { validateAndroidClientFormatReport } from "./headquartersAndroidClientFormats.js";

export const ANDROID_RELEASE_EVIDENCE_SCHEMA = "BC-HQ-ANDROID-RELEASE-EVIDENCE-1";
export const ANDROID_RELEASE_BASELINE_FILES = Object.freeze(["src-tauri/platform-release.json",
  "src-tauri/resources/paired-hub/server/android-package/app.apk", "src-tauri/resources/paired-hub/server/android-package/manifest.json"]);
const exact = (v, keys) => !!v && typeof v === "object" && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v))
  && Object.keys(v).sort().join() === [...keys].sort().join();
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const hash = v => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
const text = v => typeof v === "string" && v.length > 0 && v.length <= 160 && v.trim() === v && !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(v);
const path = v => typeof v === "string" && v.length > 0 && v.length <= 2048 && !/[\\:\u0000-\u001f\u007f]/u.test(v)
  && v.split("/").every(part => part && part !== "." && part !== "..");
const file = v => exact(v, ["path", "bytes", "sha256"]) && path(v.path) && Number.isSafeInteger(v.bytes) && v.bytes > 0 && hash(v.sha256);
const tool = v => exact(v, ["bytes", "sha256"]) && Number.isSafeInteger(v.bytes) && v.bytes > 0 && hash(v.sha256);
const fail = (code = "HQ_RELEASE_EVIDENCE_INVALID") => { throw Object.assign(new Error(code), { code }); };
export const androidReleaseProductValid = p => exact(p, ["id", "edition", "platform", "version"])
  && p.id === "bodyconditioner-charting-demo" && p.edition === "store" && p.platform === "android" && text(p.version);
export const androidPackageIdentityValid = value => exact(value, ["packageId", "versionName", "versionCode", "abi"])
  && value.packageId === "kr.co.bodyconditioner.charting.demo.debug" && text(value.versionName)
  && Number.isSafeInteger(value.versionCode) && value.versionCode > 0 && value.versionCode <= 2147483647
  && Array.isArray(value.abi) && value.abi.length === 1 && value.abi[0] === "arm64-v8a";
export function validateAndroidReleaseProfile(p) {
  const invalid = () => fail("HQ_RELEASE_REGISTRATION_INVALID");
  if (!exact(p, ["profileId", "product", "toolFingerprintSha256", "baselineSha256", "nodeVersion", "probe",
    "androidApkVerification", "androidPackageVerification", "androidCompiledFormats", ...(Object.hasOwn(p ?? {}, "clientFormats") ? ["clientFormats"] : [])])
    || !directoryId(p.profileId) || !androidReleaseProductValid(p.product) || !hash(p.toolFingerprintSha256) || !hash(p.baselineSha256)
    || !text(p.nodeVersion) || p.probe !== false || !exact(p.androidApkVerification, ["javaSha256", "apksignerSha256"])
    || !Object.values(p.androidApkVerification).every(hash) || !exact(p.androidPackageVerification, ["aaptSha256"]) || !hash(p.androidPackageVerification.aaptSha256)
    || !exact(p.androidCompiledFormats, ["formats", "dexdumpSha256", "sevenZipSha256", "sevenZipLibrarySha256"])
    || !["dexdumpSha256", "sevenZipSha256", "sevenZipLibrarySha256"].every(key => hash(p.androidCompiledFormats[key]))) invalid();
  try { validateAndroidCompiledFormats(p.androidCompiledFormats.formats); } catch { invalid(); }
  if (Object.hasOwn(p, "clientFormats")) try { validateClientFormats(p.clientFormats); } catch { invalid(); }
  return p;
}
export function androidReleaseChecksValid(c) {
  return exact(c, ["packageIdentity", "androidApkSignature", "androidCompiledFormats", "runtimeProbe", "installation", "deploymentApproval",
    ...(Object.hasOwn(c ?? {}, "androidClientFormats") ? ["androidClientFormats"] : [])])
    && [c.packageIdentity, c.androidApkSignature, c.androidCompiledFormats].every(v => v === "passed")
    && (!Object.hasOwn(c, "androidClientFormats") || c.androidClientFormats === "passed")
    && c.runtimeProbe === "not_checked" && c.installation === "not_checked" && c.deploymentApproval === "not_recorded";
}
export function validateAndroidReleaseEvidence(e) {
  if (!exact(e, ["schema", "provenance", "checkedAt", "product", "artifact", "androidPackage", "comparison", "tool", "checks",
    "packageVerification", "signatureVerification", "androidCompiledFormatVerification",
    ...(Object.hasOwn(e ?? {}, "androidClientFormatVerification") ? ["androidClientFormatVerification"] : [])])
    || e.schema !== ANDROID_RELEASE_EVIDENCE_SCHEMA || !androidReleaseProductValid(e.product)
    || !exact(e.provenance, ["kind", "remoteAttestation"]) || e.provenance.kind !== "local_file_verification" || e.provenance.remoteAttestation !== "not_provided"
    || typeof e.checkedAt !== "string" || !Number.isFinite(Date.parse(e.checkedAt)) || new Date(e.checkedAt).toISOString() !== e.checkedAt) fail();
  const a = e.artifact;
  if (!exact(a, ["kind", "files", "inventorySha256"]) || a.kind !== "android_apk" || !Array.isArray(a.files) || a.files.length !== 1
    || !file(a.files[0]) || a.files[0].path.includes("/") || !hash(a.inventorySha256)) fail();
  const apk = a.files[0], p = e.androidPackage;
  if (!exact(p, ["packageId", "versionName", "versionCode", "abi", "declaredSignerSha256"]) || !hash(p.declaredSignerSha256)) fail();
  const { declaredSignerSha256, ...identity } = p;
  if (!androidPackageIdentityValid(identity) || identity.versionName !== e.product.version) fail();
  const c = e.comparison;
  if (!exact(c, ["status", "baselines", "baselineSha256"]) || c.status !== "passed" || !hash(c.baselineSha256)
    || !Array.isArray(c.baselines) || c.baselines.length !== ANDROID_RELEASE_BASELINE_FILES.length) fail();
  for (const [index, b] of c.baselines.entries()) {
    if (!exact(b, ["source", "path", "bytes", "sha256"]) || b.source !== "project" || b.path !== ANDROID_RELEASE_BASELINE_FILES[index]
      || !file({ path: b.path, bytes: b.bytes, sha256: b.sha256 })) fail();
  }
  const baseline = c.baselines.find(b => b.path.endsWith("/app.apk"));
  if (baseline.bytes !== apk.bytes || baseline.sha256 !== apk.sha256) fail();
  const t = e.tool;
  if (!exact(t, ["nodeVersion", "files", "fingerprintSha256"]) || !text(t.nodeVersion) || !hash(t.fingerprintSha256)
    || !Array.isArray(t.files) || !t.files.length || !t.files.every((f, i) => file(f) && (i === 0 || t.files[i - 1].path < f.path))
    || !androidReleaseChecksValid(e.checks)) fail();
  const v = e.packageVerification;
  if (!exact(v, ["method", "apkSha256", "identity", "tools"]) || v.method !== "aapt_dump_badging" || v.apkSha256 !== apk.sha256
    || !same(v.identity, identity) || !exact(v.tools, ["aapt"]) || !tool(v.tools.aapt)) fail();
  const s = e.signatureVerification;
  if (!exact(s, ["method", "signerCount", "apkSha256", "verifiedSignerSha256", "tools"]) || s.method !== "apksigner_verify" || s.signerCount !== 1
    || s.apkSha256 !== apk.sha256 || s.verifiedSignerSha256 !== declaredSignerSha256 || !exact(s.tools, ["java", "apksigner"])
    || !Object.values(s.tools).every(tool)) fail();
  try { validateAndroidCompiledFormatReport(e.androidCompiledFormatVerification, apk.sha256); } catch { fail(); }
  const client = Object.hasOwn(e, "androidClientFormatVerification");
  if (client !== Object.hasOwn(e.checks, "androidClientFormats")) fail();
  if (client) {
    try { validateAndroidClientFormatReport(e.androidClientFormatVerification, apk.sha256); } catch { fail(); }
    if (["sevenZip", "library"].some(key => !same(e.androidClientFormatVerification.tools[key], e.androidCompiledFormatVerification.tools[key]))) fail();
  }
  return e;
}
