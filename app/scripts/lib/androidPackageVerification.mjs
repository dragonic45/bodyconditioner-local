import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { watchAndroidVerificationFile } from "./androidApkVerification.mjs";
import { androidPackageIdentityValid } from "../../src/domain/headquartersAndroidRelease.js";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const hash = v => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
const exact = (v, keys) => !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
export function validateAndroidPackageTools(tools) {
  if (!exact(tools, ["aaptPath", "aaptSha256"]) || typeof tools.aaptPath !== "string" || !isAbsolute(tools.aaptPath)
    || /[\u0000-\u001f\u007f]/u.test(tools.aaptPath) || !hash(tools.aaptSha256)) fail("RELEASE_ANDROID_PACKAGE_TOOLS_INVALID");
  return tools;
}
export async function pinAndroidPackageTools({ aaptPath }) {
  const tool = await watchAndroidVerificationFile(aaptPath, 64 * 1024 * 1024);
  try { await tool.assertUnchanged(); return { aaptPath, aaptSha256: tool.sha256 }; } finally { await tool.close(); }
}
export function parseAndroidPackageBadging(stdout) {
  if (typeof stdout !== "string" || stdout.length > 1024 * 1024 || /[\u0000\u2028\u2029]/u.test(stdout)) fail("RELEASE_ANDROID_PACKAGE_UNCONFIRMED");
  const lines = stdout.split(/\r?\n/u), packages = lines.filter(s => s.startsWith("package:")), native = lines.filter(s => s.startsWith("native-code:"));
  if (packages.length !== 1 || native.length !== 1) fail("RELEASE_ANDROID_PACKAGE_UNCONFIRMED");
  const attributes = new Map(); let rest = packages[0].slice("package:".length);
  while (rest.trim()) {
    const match = /^\s+([A-Za-z][A-Za-z0-9]*)='([^'\r\n]*)'/u.exec(rest);
    if (!match || attributes.has(match[1])) fail("RELEASE_ANDROID_PACKAGE_UNCONFIRMED");
    attributes.set(match[1], match[2]); rest = rest.slice(match[0].length);
  }
  const code = attributes.get("versionCode");
  if (!/^[1-9][0-9]*$/u.test(code ?? "") || !/^native-code: 'arm64-v8a'\s*$/u.test(native[0])) fail("RELEASE_ANDROID_PACKAGE_UNCONFIRMED");
  const identity = { packageId: attributes.get("name"), versionName: attributes.get("versionName"), versionCode: Number(code), abi: ["arm64-v8a"] };
  if (!androidPackageIdentityValid(identity)) fail("RELEASE_ANDROID_PACKAGE_UNCONFIRMED");
  return identity;
}
export async function inspectAndroidPackage({ apkPath, expectedBytes, expectedSha256, expectedIdentity, tools }) {
  validateAndroidPackageTools(tools);
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || !hash(expectedSha256) || !androidPackageIdentityValid(expectedIdentity)) fail("RELEASE_ANDROID_PACKAGE_EXPECTATION_INVALID");
  const files = [];
  try {
    const apk = await watchAndroidVerificationFile(apkPath, 1024 * 1024 * 1024); files.push(apk);
    const aapt = await watchAndroidVerificationFile(tools.aaptPath, 64 * 1024 * 1024); files.push(aapt);
    if (apk.bytes !== expectedBytes || apk.sha256 !== expectedSha256) fail("RELEASE_ANDROID_PACKAGE_FILE_MISMATCH");
    if (aapt.sha256 !== tools.aaptSha256) fail("RELEASE_ANDROID_PACKAGE_TOOL_MISMATCH");
    const result = await new Promise(resolve => execFile(aapt.path, ["dump", "badging", apk.path],
      { windowsHide: true, encoding: "utf8", timeout: 30000, maxBuffer: 1024 * 1024 }, (error, stdout) => resolve({ error, stdout })));
    for (const file of files) await file.assertUnchanged();
    if (result.error) fail("RELEASE_ANDROID_PACKAGE_TOOL_FAILED");
    const identity = parseAndroidPackageBadging(result.stdout);
    if (["packageId", "versionName", "versionCode"].some(key => identity[key] !== expectedIdentity[key])
      || JSON.stringify(identity.abi) !== JSON.stringify(expectedIdentity.abi)) fail("RELEASE_ANDROID_PACKAGE_IDENTITY_MISMATCH");
    return { method: "aapt_dump_badging", apkSha256: apk.sha256, identity,
      tools: { aapt: { bytes: aapt.bytes, sha256: aapt.sha256 } } };
  } finally { await Promise.all(files.map(file => file.close())); }
}
