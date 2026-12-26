import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { execFile } from "node:child_process";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join();
const hashValid = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const identity = info => [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String).join(":");
const pathValid = value => typeof value === "string" && isAbsolute(value) && !/[\u0000-\u001f\u007f]/u.test(value);

// Keep the exact files open and re-hash them after the subprocess. These pins
// describe the Java launcher and apksigner JAR, not the entire JDK dependency
// tree. Selecting/maintaining that managed runtime remains an operator trust.
async function watchFile(filename, limit = Number.MAX_SAFE_INTEGER) {
  if (!pathValid(filename)) fail("RELEASE_APK_TOOL_CONFIGURATION_INVALID");
  const absolute = resolve(filename), parents = [];
  for (let current = dirname(absolute);; current = dirname(current)) {
    const info = await lstat(current, { bigint: true });
    if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(current), current)) fail("RELEASE_APK_PATH_REJECTED");
    parents.push([current, info]); if (current === dirname(current)) break;
  }
  const before = await lstat(absolute, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.size <= 0n || before.size > BigInt(limit)) fail("RELEASE_APK_PATH_REJECTED");
  const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const assertIdentity = async () => {
    const named = await lstat(absolute, { bigint: true }), opened = await handle.stat({ bigint: true });
    if (identity(named) !== identity(before) || identity(opened) !== identity(before) || named.isSymbolicLink() || named.nlink !== 1n
      || !samePath(await realpath(absolute), absolute)) fail("RELEASE_APK_FILE_CHANGED");
    for (const [name, initial] of parents) {
      const current = await lstat(name, { bigint: true });
      if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== initial.dev || current.ino !== initial.ino
        || !samePath(await realpath(name), name)) fail("RELEASE_APK_FILE_CHANGED");
    }
  };
  const readHash = async () => {
    await assertIdentity(); const hash = createHash("sha256"), buffer = Buffer.allocUnsafe(1024 * 1024); let position = 0;
    for (;;) { const { bytesRead } = await handle.read(buffer, 0, buffer.length, position); if (!bytesRead) break; hash.update(buffer.subarray(0, bytesRead)); position += bytesRead; }
    await assertIdentity(); if (BigInt(position) !== before.size) fail("RELEASE_APK_FILE_CHANGED"); return hash.digest("hex");
  };
  try {
    const sha256 = await readHash();
    return { path: absolute, bytes: Number(before.size), sha256, async assertUnchanged() {
      if (await readHash() !== sha256) fail("RELEASE_APK_FILE_CHANGED");
    }, close: () => handle.close() };
  } catch (error) { await handle.close(); throw error; }
}
export { watchFile as watchAndroidVerificationFile };

export function validateAndroidApkTools(tools) {
  if (!exact(tools, ["javaPath", "apksignerPath", "javaSha256", "apksignerSha256"])
    || !pathValid(tools.javaPath) || !pathValid(tools.apksignerPath) || !hashValid(tools.javaSha256) || !hashValid(tools.apksignerSha256)) fail("RELEASE_APK_TOOL_CONFIGURATION_INVALID");
  return tools;
}

// Build/operator preparation only. The managed producer accepts already fixed
// pins; it never learns acceptable pins from a candidate or a renderer request.
export async function pinAndroidApkTools({ javaPath, apksignerPath }) {
  const files = [];
  try {
    const java = await watchFile(javaPath, 64 * 1024 * 1024); files.push(java);
    const signer = await watchFile(apksignerPath, 64 * 1024 * 1024); files.push(signer);
    for (const file of files) await file.assertUnchanged();
    return { javaPath, apksignerPath, javaSha256: java.sha256, apksignerSha256: signer.sha256 };
  } finally { await Promise.all(files.map(file => file.close())); }
}

export function parseAndroidApkSignerOutput(stdout) {
  if (typeof stdout !== "string" || stdout.length > 1024 * 1024) fail("RELEASE_APK_SIGNER_UNCONFIRMED");
  const lines = stdout.split(/\r?\n/u).map(line => line.trim());
  const verifies = lines.filter(line => line === "Verifies"), counts = lines.filter(line => line.startsWith("Number of signers:"));
  if (verifies.length !== 1 || counts.length !== 1 || !/^Number of signers: [1-9]\d*$/u.test(counts[0])) fail("RELEASE_APK_SIGNER_UNCONFIRMED");
  if (counts[0] !== "Number of signers: 1") fail("RELEASE_APK_MULTIPLE_SIGNERS");
  const signerLines = lines.filter(line => /^Signer #\d+ certificate SHA-256 digest:/u.test(line));
  if (signerLines.length !== 1 || !/^Signer #1 certificate SHA-256 digest: [a-fA-F0-9]{64}$/u.test(signerLines[0])
    || lines.some(line => /^Signer #/u.test(line) && !/^Signer #1 /u.test(line))) fail("RELEASE_APK_SIGNER_UNCONFIRMED");
  return signerLines[0].slice("Signer #1 certificate SHA-256 digest: ".length).toLowerCase();
}

export async function verifyAndroidApkSignature({ apkPath, expectedBytes, expectedSha256, expectedSignerSha256, tools }) {
  validateAndroidApkTools(tools);
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || !hashValid(expectedSha256)
    || expectedSignerSha256 !== null && !hashValid(expectedSignerSha256)) fail("RELEASE_APK_EXPECTATION_INVALID");
  const files = [];
  try {
    const apk = await watchFile(apkPath); files.push(apk);
    const java = await watchFile(tools.javaPath, 64 * 1024 * 1024); files.push(java);
    const signer = await watchFile(tools.apksignerPath, 64 * 1024 * 1024); files.push(signer);
    if (apk.bytes !== expectedBytes || apk.sha256 !== expectedSha256) fail("RELEASE_APK_FILE_MISMATCH");
    if (java.sha256 !== tools.javaSha256 || signer.sha256 !== tools.apksignerSha256) fail("RELEASE_APK_TOOL_MISMATCH");
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (["JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS", "_JAVA_OPTIONS", "CLASSPATH", "JAVA_OPTS"].includes(key.toUpperCase())) delete env[key];
    // No min/max SDK override: apksigner verifies the manifest's platform range.
    // Child diagnostics can include absolute paths, so expose only error codes.
    const result = await new Promise(resolveResult => {
      execFile(java.path, ["-jar", signer.path, "verify", "--verbose", "--print-certs", apk.path],
        { env, windowsHide: true, encoding: "utf8", timeout: 30000, maxBuffer: 1024 * 1024 },
        (error, stdout) => resolveResult({ error, stdout }));
    });
    for (const file of files) await file.assertUnchanged();
    if (result.error) fail("RELEASE_APK_SIGNATURE_INVALID");
    const verifiedSignerSha256 = parseAndroidApkSignerOutput(result.stdout);
    if (expectedSignerSha256 !== null && verifiedSignerSha256 !== expectedSignerSha256) fail("RELEASE_APK_SIGNER_MISMATCH");
    return { method: "apksigner_verify", signerCount: 1, apkSha256: apk.sha256, verifiedSignerSha256,
      tools: { java: { bytes: java.bytes, sha256: java.sha256 }, apksigner: { bytes: signer.bytes, sha256: signer.sha256 } } };
  } finally { await Promise.all(files.map(file => file.close())); }
}
