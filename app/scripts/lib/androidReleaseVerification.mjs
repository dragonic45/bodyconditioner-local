import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createReleaseFileSnapshot } from "./releaseVerification.mjs";
import { watchAndroidVerificationFile, verifyAndroidApkSignature } from "./androidApkVerification.mjs";
import { inspectAndroidCompiledFormats } from "./androidCompiledFormats.mjs";
import { inspectAndroidClientFormats } from "./androidClientFormats.mjs";
import { validateClientFormats } from "../../src/domain/headquartersClientFormats.js";
import { inspectAndroidPackage } from "./androidPackageVerification.mjs";
import { ANDROID_RELEASE_EVIDENCE_SCHEMA, ANDROID_RELEASE_BASELINE_FILES, androidPackageIdentityValid,
  validateAndroidReleaseEvidence } from "../../src/domain/headquartersAndroidRelease.js";

const hash = bytes => createHash("sha256").update(bytes).digest("hex"), digest = value => hash(Buffer.from(JSON.stringify(value)));
const fail = code => { throw Object.assign(new Error(code), { code }); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const toolRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TOOL_FILES = Object.freeze(["scripts/lib/androidReleaseVerification.mjs", "scripts/lib/androidPackageVerification.mjs", "scripts/lib/androidApkVerification.mjs",
  "scripts/lib/androidCompiledFormats.mjs", "scripts/lib/androidClientFormats.mjs", "scripts/lib/nsisExtractionVerification.mjs", "scripts/lib/releaseVerification.mjs",
  "src/domain/headquartersAndroidRelease.js", "src/domain/headquartersAndroidFormats.js", "src/domain/headquartersAndroidClientFormats.js",
  "src/domain/headquartersClientFormats.js"].sort());

// A standalone APK is compared with the managed, already-prepared Android
// baseline. Windows NSIS/source extraction and device installation are absent.
export async function verifyStandaloneAndroidApk(packageRoot, options) {
  if (!options || Object.keys(options).sort().join() !== ["androidApkVerification", "androidCompiledFormats", "androidPackageVerification", "installerFile", "probe", "projectRoot",
    ...(Object.hasOwn(options, "clientFormats") ? ["clientFormats"] : [])].sort().join()
    || options.probe !== false || ![packageRoot, options.projectRoot, options.installerFile].every(value => typeof value === "string" && isAbsolute(value))
    || !samePath(resolve(packageRoot), dirname(resolve(options.installerFile)))) fail("RELEASE_ANDROID_OPTIONS_INVALID");
  const clientFormats = Object.hasOwn(options, "clientFormats") ? structuredClone(validateClientFormats(options.clientFormats)) : null;
  const tools = await createReleaseFileSnapshot(toolRoot), watched = [], baselines = [];
  try {
  const metadata = new Map();
  for (const path of ANDROID_RELEASE_BASELINE_FILES) {
    const apk = path.endsWith("/app.apk"), file = await watchAndroidVerificationFile(join(options.projectRoot, path), apk ? 1024 * 1024 * 1024 : 1024 * 1024);
    watched.push(file); baselines.push({ source: "project", path, bytes: file.bytes, sha256: file.sha256 });
    if (!apk) {
      const bytes = await readFile(file.path);
      await file.assertUnchanged();
      if (bytes.length !== file.bytes || hash(bytes) !== file.sha256) fail("RELEASE_ANDROID_BASELINE_INVALID");
      metadata.set(path, JSON.parse(bytes.toString("utf8")));
    }
  }
  const platform = metadata.get(ANDROID_RELEASE_BASELINE_FILES[0]), manifest = metadata.get(ANDROID_RELEASE_BASELINE_FILES[2]), baseline = baselines[1];
  const declared = platform?.android, identity = declared && { packageId: declared.packageId, versionName: declared.versionName, versionCode: declared.versionCode, abi: declared.abi };
  if (!androidPackageIdentityValid(identity) || !Number.isSafeInteger(declared.bytes) || declared.bytes < 1 || declared.bytes > 1024 * 1024 * 1024
    || !/^[a-fA-F0-9]{64}$/u.test(declared.sha256 ?? "") || !/^[a-fA-F0-9]{64}$/u.test(declared.signerSha256 ?? "")
    || manifest.fileName !== "app.apk" || ["packageId", "versionName", "versionCode", "abi", "bytes"].some(key => !same(manifest[key], declared[key]))
    || ["sha256", "signerSha256"].some(key => typeof manifest[key] !== "string" || manifest[key].toLowerCase() !== declared[key].toLowerCase())
    || baseline.bytes !== declared.bytes || baseline.sha256 !== declared.sha256.toLowerCase()) fail("RELEASE_ANDROID_BASELINE_INVALID");
  for (const name of TOOL_FILES) await tools.read(name);
  const candidate = await watchAndroidVerificationFile(options.installerFile, 1024 * 1024 * 1024); watched.push(candidate);
    if (candidate.bytes !== declared.bytes || candidate.sha256 !== declared.sha256.toLowerCase()) fail("RELEASE_ANDROID_BASELINE_MISMATCH");
    const input = { apkPath: candidate.path, expectedBytes: candidate.bytes, expectedSha256: candidate.sha256 };
    const packageVerification = await inspectAndroidPackage({ ...input, expectedIdentity: identity, tools: options.androidPackageVerification });
    const signatureVerification = await verifyAndroidApkSignature({ ...input, expectedSignerSha256: declared.signerSha256.toLowerCase(), tools: options.androidApkVerification });
    const androidCompiledFormatVerification = await inspectAndroidCompiledFormats({ ...input, expectedFormats: options.androidCompiledFormats.formats, tools: options.androidCompiledFormats.tools });
    const androidClientFormatVerification = clientFormats ? await inspectAndroidClientFormats({ ...input, expectedFormats: clientFormats,
      tools: Object.fromEntries(["sevenZipPath", "sevenZipSha256", "sevenZipLibrarySha256"].map(key => [key, options.androidCompiledFormats.tools[key]])) }) : null;
    for (const file of watched) await file.assertUnchanged();
    await tools.assertUnchanged();
    const files = [{ path: basename(candidate.path), bytes: candidate.bytes, sha256: candidate.sha256 }];
    const toolFiles = tools.inventory();
    const releaseEvidence = validateAndroidReleaseEvidence({ schema: ANDROID_RELEASE_EVIDENCE_SCHEMA,
      provenance: { kind: "local_file_verification", remoteAttestation: "not_provided" }, checkedAt: new Date().toISOString(),
      product: { id: "bodyconditioner-charting-demo", edition: "store", platform: "android", version: identity.versionName },
      artifact: { kind: "android_apk", files, inventorySha256: digest(files) }, androidPackage: { ...identity, declaredSignerSha256: declared.signerSha256.toLowerCase() },
      comparison: { status: "passed", baselines, baselineSha256: digest(baselines) },
      tool: { nodeVersion: process.version, files: toolFiles, fingerprintSha256: digest(toolFiles) },
      checks: { packageIdentity: "passed", androidApkSignature: "passed", androidCompiledFormats: "passed", runtimeProbe: "not_checked", installation: "not_checked", deploymentApproval: "not_recorded",
        ...(androidClientFormatVerification ? { androidClientFormats: "passed" } : {}) },
      packageVerification, signatureVerification, androidCompiledFormatVerification,
      ...(androidClientFormatVerification ? { androidClientFormatVerification } : {}) });
    return { releaseEvidence };
  } finally { await Promise.all(watched.map(file => file.close())); }
}
