import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";

const SCRIPT = fileURLToPath(new URL("./windowsAuthenticodeVerification.ps1", import.meta.url));
const fail = code => { throw Object.assign(new Error(code), { code }); };
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join();
const hashValid = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const pathValid = value => typeof value === "string" && isAbsolute(value) && !/[\u0000-\u001f\u007f]/u.test(value);
const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const identity = info => [info.dev, info.ino, info.nlink, info.size, info.mtimeNs, info.ctimeNs].map(String).join(":");
const safeFailure = error => {
  if (/^RELEASE_WINDOWS_[A-Z_]+$/u.test(error?.code ?? "")) throw error;
  fail("RELEASE_WINDOWS_VERIFICATION_UNAVAILABLE");
};

// Pins bind the selected launcher and this fixed script, not all PowerShell/OS
// libraries, the Windows trust store, or hardware execution. A managed executor
// supplies the installer path, expected signer and trusted tool pin. Neither a
// renderer nor a candidate chooses the baseline or supplies a success report.
async function watchFile(filename, limit = Number.MAX_SAFE_INTEGER) {
  if (!pathValid(filename)) fail("RELEASE_WINDOWS_PATH_REJECTED");
  const absolute = resolve(filename), parents = [];
  for (let current = dirname(absolute);; current = dirname(current)) {
    const info = await lstat(current, { bigint: true });
    if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(current), current)) fail("RELEASE_WINDOWS_PATH_REJECTED");
    parents.push([current, info]); if (current === dirname(current)) break;
  }
  const before = await lstat(absolute, { bigint: true });
  // Windows system binaries can legitimately have several hard links. Preserve
  // the observed link count/inode and bytes, rather than requiring nlink === 1.
  if (!before.isFile() || before.isSymbolicLink() || before.nlink < 1n || before.size < 1n || before.size > BigInt(limit)
    || !samePath(await realpath(absolute), absolute)) fail("RELEASE_WINDOWS_PATH_REJECTED");
  const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const assertIdentity = async () => {
    const named = await lstat(absolute, { bigint: true }), opened = await handle.stat({ bigint: true });
    if (!named.isFile() || named.isSymbolicLink() || identity(named) !== identity(before) || identity(opened) !== identity(before)
      || !samePath(await realpath(absolute), absolute)) fail("RELEASE_WINDOWS_FILE_CHANGED");
    for (const [name, initial] of parents) {
      const current = await lstat(name, { bigint: true });
      if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== initial.dev || current.ino !== initial.ino
        || !samePath(await realpath(name), name)) fail("RELEASE_WINDOWS_FILE_CHANGED");
    }
  };
  const digest = async () => {
    try {
      await assertIdentity(); const value = createHash("sha256"), buffer = Buffer.allocUnsafe(1024 * 1024); let offset = 0;
      for (;;) { const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset); if (!bytesRead) break; value.update(buffer.subarray(0, bytesRead)); offset += bytesRead; }
      await assertIdentity(); if (BigInt(offset) !== before.size) fail("RELEASE_WINDOWS_FILE_CHANGED"); return value.digest("hex");
    } catch { fail("RELEASE_WINDOWS_FILE_CHANGED"); }
  };
  try {
    const sha256 = await digest();
    return { path: absolute, bytes: Number(before.size), sha256,
      async assertUnchanged() { if (await digest() !== sha256) fail("RELEASE_WINDOWS_FILE_CHANGED"); }, close: () => handle.close() };
  } catch (error) { await handle.close(); throw error; }
}

export function validateWindowsAuthenticodeTools(tools) {
  if (!exact(tools, ["powershellPath", "powershellSha256"]) || !pathValid(tools.powershellPath) || !hashValid(tools.powershellSha256))
    fail("RELEASE_WINDOWS_TOOL_CONFIGURATION_INVALID");
  return tools;
}

// Build/operator preparation only. Production profiles already have these pins;
// they never learn an acceptable runtime hash from the installer being checked.
export async function pinWindowsAuthenticodeTools(input) {
  if (!exact(input, ["powershellPath"]) || !pathValid(input.powershellPath)) fail("RELEASE_WINDOWS_TOOL_CONFIGURATION_INVALID");
  let tool;
  try {
    tool = await watchFile(input.powershellPath, 64 * 1024 * 1024); await tool.assertUnchanged();
    return { powershellPath: input.powershellPath, powershellSha256: tool.sha256 };
  } catch (error) { safeFailure(error); }
  finally { await tool?.close(); }
}

// Fixed-script output only; this parser is not a caller-supplied evidence API.
export function parseWindowsAuthenticodeOutput(stdout) {
  if (typeof stdout !== "string" || stdout.length > 16 * 1024) fail("RELEASE_WINDOWS_SIGNER_UNCONFIRMED");
  let value; const text = stdout.trim();
  try { value = JSON.parse(text); } catch { fail("RELEASE_WINDOWS_SIGNER_UNCONFIRMED"); }
  // The fixed ordered ASCII output has one representation. In particular,
  // duplicate JSON keys or prefixed/trailing "success" output are not accepted.
  if (!exact(value, ["schema", "status", "signatureType", "signerSha256"]) || JSON.stringify(value) !== text
    || value.schema !== "BC-WINDOWS-AUTHENTICODE-1" || typeof value.status !== "string" || typeof value.signatureType !== "string")
    fail("RELEASE_WINDOWS_SIGNER_UNCONFIRMED");
  if (value.status !== "Valid") fail("RELEASE_WINDOWS_SIGNATURE_INVALID");
  if (value.signatureType !== "Authenticode") fail("RELEASE_WINDOWS_EMBEDDED_SIGNATURE_REQUIRED");
  if (!hashValid(value.signerSha256)) fail("RELEASE_WINDOWS_SIGNER_UNCONFIRMED");
  return value.signerSha256;
}

export async function verifyWindowsAuthenticode({ filePath, expectedBytes, expectedSha256, expectedSignerSha256, tools }) {
  validateWindowsAuthenticodeTools(tools);
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || !hashValid(expectedSha256) || !hashValid(expectedSignerSha256))
    fail("RELEASE_WINDOWS_EXPECTATION_INVALID");
  if (process.platform !== "win32") fail("RELEASE_WINDOWS_PLATFORM_UNAVAILABLE");
  const files = [];
  try {
    const installer = await watchFile(filePath); files.push(installer);
    const powershell = await watchFile(tools.powershellPath, 64 * 1024 * 1024); files.push(powershell);
    const script = await watchFile(SCRIPT, 1024 * 1024); files.push(script);
    if (installer.bytes !== expectedBytes || installer.sha256 !== expectedSha256) fail("RELEASE_WINDOWS_FILE_MISMATCH");
    if (powershell.sha256 !== tools.powershellSha256) fail("RELEASE_WINDOWS_TOOL_MISMATCH");
    const env = { ...process.env };
    // Ignore external module/profiler/startup-hook injection. Execution policy
    // and OS certificate policy are deliberately inherited, never bypassed.
    for (const name of Object.keys(env)) if (["PSMODULEPATH", "DOTNET_STARTUP_HOOKS", "DOTNET_ADDITIONAL_DEPS", "DOTNET_SHARED_STORE"].includes(name.toUpperCase())
      || /^(?:COR|CORECLR|COMPLUS)_(?:ENABLE_PROFILING|PROFILER|PROFILER_PATH(?:_32|_64)?)$/u.test(name.toUpperCase())) delete env[name];
    const result = await new Promise(resolveResult => {
      execFile(powershell.path, ["-NoProfile", "-NonInteractive", "-File", script.path, "-LiteralPath", installer.path],
        { env, windowsHide: true, encoding: "utf8", timeout: 30000, maxBuffer: 16 * 1024 },
        (error, stdout) => resolveResult({ error, stdout }));
    });
    for (const file of files) await file.assertUnchanged();
    if (result.error) fail(result.error.killed || result.error.code === "ETIMEDOUT" ? "RELEASE_WINDOWS_VERIFICATION_TIMEOUT" : "RELEASE_WINDOWS_VERIFICATION_FAILED");
    const verifiedSignerSha256 = parseWindowsAuthenticodeOutput(result.stdout);
    if (verifiedSignerSha256 !== expectedSignerSha256) fail("RELEASE_WINDOWS_SIGNER_MISMATCH");
    return { method: "windows_authenticode", fileSha256: installer.sha256, verifiedSignerSha256, signatureType: "authenticode", trustStatus: "valid",
      tools: { powershell: { bytes: powershell.bytes, sha256: powershell.sha256 }, script: { bytes: script.bytes, sha256: script.sha256 } } };
  } catch (error) { safeFailure(error); }
  finally { await Promise.all(files.map(file => file.close())); }
}
