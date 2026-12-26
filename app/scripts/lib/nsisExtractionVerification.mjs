import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, mkdtemp, readdir, rm } from "node:fs/promises";
import { dirname, isAbsolute, resolve, join, basename } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join();
const hash = value => createHash("sha256").update(value).digest("hex");
const hashValid = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const pathValid = value => typeof value === "string" && isAbsolute(value) && !/[\u0000-\u001f\u007f]/u.test(value);
const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const identity = info => [info.dev, info.ino, info.nlink, info.size, info.mtimeNs, info.ctimeNs].map(String).join(":");
const safeFailure = error => { if (/^RELEASE_NSIS_[A-Z_]+$/u.test(error?.code ?? "")) throw error; fail("RELEASE_NSIS_UNAVAILABLE"); };

async function watchFile(filename, { empty = false, limit = Number.MAX_SAFE_INTEGER } = {}) {
  if (!pathValid(filename)) fail("RELEASE_NSIS_PATH_REJECTED");
  const absolute = resolve(filename), parents = [];
  for (let current = dirname(absolute);; current = dirname(current)) {
    const info = await lstat(current, { bigint: true });
    if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(current), current)) fail("RELEASE_NSIS_PATH_REJECTED");
    parents.push([current, info]); if (current === dirname(current)) break;
  }
  const before = await lstat(absolute, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.nlink < 1n || before.size < (empty ? 0n : 1n) || before.size > BigInt(limit)
    || !samePath(await realpath(absolute), absolute)) fail("RELEASE_NSIS_PATH_REJECTED");
  const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const assertIdentity = async () => {
    const named = await lstat(absolute, { bigint: true }), opened = await handle.stat({ bigint: true });
    if (!named.isFile() || named.isSymbolicLink() || identity(named) !== identity(before) || identity(opened) !== identity(before)
      || !samePath(await realpath(absolute), absolute)) fail("RELEASE_NSIS_FILE_CHANGED");
    for (const [name, initial] of parents) {
      const current = await lstat(name, { bigint: true });
      if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== initial.dev || current.ino !== initial.ino
        || !samePath(await realpath(name), name)) fail("RELEASE_NSIS_FILE_CHANGED");
    }
  };
  const digest = async () => {
    try {
      await assertIdentity(); const value = createHash("sha256"), buffer = Buffer.allocUnsafe(1024 * 1024); let offset = 0;
      for (;;) { const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset); if (!bytesRead) break; value.update(buffer.subarray(0, bytesRead)); offset += bytesRead; }
      await assertIdentity(); if (BigInt(offset) !== before.size) fail("RELEASE_NSIS_FILE_CHANGED"); return value.digest("hex");
    } catch { fail("RELEASE_NSIS_FILE_CHANGED"); }
  };
  try {
    const sha256 = await digest();
    return { path: absolute, bytes: Number(before.size), sha256,
      async assertUnchanged() { if (await digest() !== sha256) fail("RELEASE_NSIS_FILE_CHANGED"); }, close: () => handle.close() };
  } catch (error) { await handle.close(); throw error; }
}

export function validateNsisExtractionTools(tools) {
  if (!exact(tools, ["sevenZipPath", "sevenZipSha256", "sevenZipLibrarySha256"]) || !pathValid(tools.sevenZipPath)
    || !hashValid(tools.sevenZipSha256) || !hashValid(tools.sevenZipLibrarySha256)) fail("RELEASE_NSIS_TOOL_CONFIGURATION_INVALID");
  return tools;
}

// Operator preparation only. A production profile already pins both files at
// their actual location; it does not discover trust from the candidate or PATH.
export async function pinNsisExtractionTools(input) {
  if (!exact(input, ["sevenZipPath"]) || !pathValid(input.sevenZipPath)) fail("RELEASE_NSIS_TOOL_CONFIGURATION_INVALID");
  const files = [];
  try {
    const tool = await watchFile(input.sevenZipPath); files.push(tool);
    const library = await watchFile(join(dirname(tool.path), "7z.dll")); files.push(library);
    for (const file of files) await file.assertUnchanged();
    return { sevenZipPath: tool.path, sevenZipSha256: tool.sha256, sevenZipLibrarySha256: library.sha256 };
  } catch (error) { safeFailure(error); }
  finally { await Promise.all(files.map(file => file.close())); }
}

function memberPath(value) {
  if (typeof value !== "string" || !value || value.length > 2048 || /[\\:\u0000-\u001f\u007f<>"|?*]/u.test(value) || value.startsWith("/")) fail("RELEASE_NSIS_MEMBER_REJECTED");
  for (const part of value.split("/")) {
    if (!part || part === "." || part === ".." || /[. ]$/u.test(part)
      || /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3])(?:\.|$)/iu.test(part)) fail("RELEASE_NSIS_MEMBER_REJECTED");
  }
  return value;
}
function uniquePaths(paths) {
  const names = new Set();
  for (const name of paths) {
    const normalized = memberPath(name).normalize("NFC").toLowerCase();
    if (names.has(normalized)) fail("RELEASE_NSIS_MEMBER_REJECTED"); names.add(normalized);
  }
  for (const name of names) {
    const parts = name.split("/"); parts.pop();
    while (parts.length) { if (names.has(parts.join("/"))) fail("RELEASE_NSIS_MEMBER_REJECTED"); parts.pop(); }
  }
}
function inventory(input) {
  if (!Array.isArray(input) || !input.length) fail("RELEASE_NSIS_EXPECTATION_INVALID");
  let total = 0, previous = null;
  for (const item of input) {
    if (!exact(item, ["path", "bytes", "sha256"]) || !Number.isSafeInteger(item.bytes) || item.bytes < 0 || !hashValid(item.sha256)
      || typeof item.path !== "string" || previous !== null && previous >= item.path) fail("RELEASE_NSIS_EXPECTATION_INVALID");
    memberPath(item.path); total += item.bytes; previous = item.path;
    if (!Number.isSafeInteger(total)) fail("RELEASE_NSIS_EXPECTATION_INVALID");
  }
  uniquePaths(input.map(item => item.path)); return { files: structuredClone(input), total };
}
const decimal = value => typeof value === "string" && /^(?:0|[1-9]\d*)$/u.test(value) && Number.isSafeInteger(Number(value));
function properties(block) {
  const result = Object.create(null);
  for (const line of block.split("\n")) {
    const index = line.indexOf(" = ");
    if (index < 1) fail("RELEASE_NSIS_LISTING_UNCONFIRMED");
    const name = line.slice(0, index), value = line.slice(index + 3);
    if (Object.hasOwn(result, name)) fail("RELEASE_NSIS_LISTING_UNCONFIRMED"); result[name] = value;
  }
  return result;
}

// Only the pinned tool's technical NSIS listing is parsed. For solid archives,
// 7-Zip's Size may be blank or EstimatedSize (next data offset minus this offset
// minus 4), which includes intervening unlisted data. The listing does not say
// which kind it is, so only decoded totals and per-file bytes establish sizes.
export function parseNsisExtractionListing(stdout, { installerPath, expectedBytes, expectedFiles }) {
  const expected = inventory(expectedFiles).files;
  if (typeof stdout !== "string" || /[\u0000\u000b\u000c]/u.test(stdout)) fail("RELEASE_NSIS_LISTING_UNCONFIRMED");
  const text = stdout.replaceAll("\r\n", "\n");
  if (text.includes("\r")) fail("RELEASE_NSIS_LISTING_UNCONFIRMED");
  const groups = text.split("\n----------\n");
  if (groups.length !== 2) fail("RELEASE_NSIS_LISTING_UNCONFIRMED");
  const before = groups[0].split("\n--\n");
  if (before.length !== 2 || !/^\n?7-Zip /u.test(before[0])) fail("RELEASE_NSIS_LISTING_UNCONFIRMED");
  const header = properties(before[1].trim());
  const headerKeys = ["Path", "Type", "Physical Size", "Method", "Solid", "Headers Size", "Embedded Stub Size", "SubType", "Offset", "Tail Size"];
  if (Object.keys(header).some(name => !headerKeys.includes(name)) || header.Type !== "Nsis" || !samePath(header.Path ?? "", installerPath)
    || !decimal(header["Physical Size"]) || Number(header["Physical Size"]) < 1 || Number(header["Physical Size"]) > expectedBytes
    || !["+", "-"].includes(header.Solid) || !/^NSIS-/u.test(header.SubType ?? "")) fail("RELEASE_NSIS_LISTING_UNCONFIRMED");
  for (const name of ["Headers Size", "Embedded Stub Size", "Offset", "Tail Size"]) if (header[name] !== undefined
    && (!decimal(header[name]) || Number(header[name]) > expectedBytes)) fail("RELEASE_NSIS_LISTING_UNCONFIRMED");
  const records = groups[1].trim().split(/\n\n+/u).map(properties);
  if (records.length !== expected.length) fail("RELEASE_NSIS_INVENTORY_MISMATCH");
  const members = records.map(record => {
    const allowed = ["Path", "Size", "Packed Size", "Modified", "Attributes", "Method", "Solid", "Offset", "CRC", "Folder"];
    if (Object.keys(record).some(name => !allowed.includes(name)) || !["Path", "Size", "Attributes", "Method", "Solid"].every(name => Object.hasOwn(record, name))
      || !/^[ARHS]*$/u.test(record.Attributes) || !["+", "-"].includes(record.Solid) || record.Folder !== undefined && record.Folder !== "-") fail("RELEASE_NSIS_MEMBER_REJECTED");
    const path = memberPath(record.Path.replaceAll("\\", "/"));
    for (const name of ["Size", "Packed Size", "Offset"]) if (record[name] !== undefined && record[name] !== "" && !decimal(record[name])) fail("RELEASE_NSIS_LISTING_UNCONFIRMED");
    return { path, bytes: header.Solid === "+" || record.Size === "" ? null : Number(record.Size) };
  });
  uniquePaths(members.map(item => item.path)); members.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  members.forEach((item, index) => {
    if (item.path !== expected[index].path || item.bytes !== null && item.bytes !== expected[index].bytes) fail("RELEASE_NSIS_INVENTORY_MISMATCH");
  });
  return members;
}

// stdout is either a small listing, discarded bounded payload bytes, or empty.
// No archive member path is ever interpreted by a shell or supplied as code.
function runTool(file, args, { maxBytes, collect = false, payload = false }) {
  return new Promise((resolveResult, reject) => {
    let child, bytes = 0, stderrBytes = 0, reason = null; const chunks = [];
    const stop = code => { reason ??= code; child?.kill(); };
    const timer = setTimeout(() => stop("RELEASE_NSIS_TIMEOUT"), 30000);
    try { child = spawn(file, args, { cwd: dirname(file), env: { ...process.env }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], shell: false }); }
    catch { clearTimeout(timer); return reject(Object.assign(new Error("RELEASE_NSIS_TOOL_FAILED"), { code: "RELEASE_NSIS_TOOL_FAILED" })); }
    child.on("error", () => { reason ??= "RELEASE_NSIS_TOOL_FAILED"; });
    child.stdout.on("data", data => {
      bytes += data.length;
      if (bytes > maxBytes) { stop(payload ? "RELEASE_NSIS_SIZE_MISMATCH" : "RELEASE_NSIS_OUTPUT_UNCONFIRMED"); return; }
      if (collect) chunks.push(data);
    });
    child.stderr.on("data", data => { stderrBytes += data.length; stop("RELEASE_NSIS_TOOL_FAILED"); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (reason || code !== 0 || signal || stderrBytes) {
        const failure = reason ?? "RELEASE_NSIS_TOOL_FAILED"; reject(Object.assign(new Error(failure), { code: failure }));
      } else resolveResult({ bytes, stdout: collect ? Buffer.concat(chunks).toString("utf8") : null });
    });
  });
}

async function extractedFiles(root, directories, prefix = "") {
  const current = join(root, prefix), info = await lstat(current, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(current), current)) fail("RELEASE_NSIS_PATH_REJECTED");
  directories.push([current, info]); const files = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name; memberPath(name);
    if (entry.isSymbolicLink()) fail("RELEASE_NSIS_PATH_REJECTED");
    if (entry.isDirectory()) files.push(...await extractedFiles(root, directories, name));
    else if (entry.isFile()) files.push(name); else fail("RELEASE_NSIS_PATH_REJECTED");
  }
  return files.sort();
}

export async function verifyNsisExtractionBinding({ installerPath, expectedBytes, expectedSha256, expectedFiles, tools }) {
  validateNsisExtractionTools(tools);
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || !hashValid(expectedSha256)) fail("RELEASE_NSIS_EXPECTATION_INVALID");
  const expected = inventory(expectedFiles), files = [], outputFiles = []; let temporary = null, temporaryBase, temporaryIdentity;
  const unchanged = async () => { for (const file of files) await file.assertUnchanged(); };
  try {
    const installer = await watchFile(installerPath); files.push(installer);
    const sevenZip = await watchFile(tools.sevenZipPath); files.push(sevenZip);
    const library = await watchFile(join(dirname(sevenZip.path), "7z.dll")); files.push(library);
    if (installer.bytes !== expectedBytes || installer.sha256 !== expectedSha256) fail("RELEASE_NSIS_INSTALLER_MISMATCH");
    if (sevenZip.sha256 !== tools.sevenZipSha256 || library.sha256 !== tools.sevenZipLibrarySha256) fail("RELEASE_NSIS_TOOL_MISMATCH");
    const listing = await runTool(sevenZip.path, ["l", "-slt", "-sccUTF-8", "-tNsis", "--", installer.path],
      { maxBytes: 65536 + expected.files.reduce((sum, item) => sum + 4096 + Buffer.byteLength(item.path, "utf8"), 0), collect: true });
    await unchanged(); parseNsisExtractionListing(listing.stdout, { installerPath: installer.path, expectedBytes, expectedFiles: expected.files });
    // NSIS solid listings omit or estimate sizes, and `7z t` can report 0 even
    // for nonempty payloads. Decode once to stdout, discard bytes with a strict
    // expected-total ceiling, and require exact total before creating output.
    const measured = await runTool(sevenZip.path, ["x", "-so", "-bso0", "-bsp0", "-tNsis", "--", installer.path],
      { maxBytes: expected.total, payload: true });
    await unchanged(); if (measured.bytes !== expected.total) fail("RELEASE_NSIS_SIZE_MISMATCH");
    temporaryBase = await realpath(tmpdir()); temporary = await mkdtemp(join(temporaryBase, "bc-nsis-extract-"));
    temporaryIdentity = await lstat(temporary, { bigint: true });
    if (!temporaryIdentity.isDirectory() || temporaryIdentity.isSymbolicLink() || !samePath(await realpath(temporary), temporary)) fail("RELEASE_NSIS_PATH_REJECTED");
    await unchanged();
    await runTool(sevenZip.path, ["x", "-bso0", "-bsp0", "-tNsis", "-y", `-o${temporary}`, "--", installer.path], { maxBytes: 0 });
    await unchanged();
    const directories = [], actual = await extractedFiles(temporary, directories);
    if (JSON.stringify(actual) !== JSON.stringify(expected.files.map(item => item.path))) fail("RELEASE_NSIS_INVENTORY_MISMATCH");
    uniquePaths(actual);
    for (const item of expected.files) {
      const file = await watchFile(join(temporary, item.path), { empty: true }); outputFiles.push(file);
      if (file.bytes !== item.bytes || file.sha256 !== item.sha256) fail("RELEASE_NSIS_FILE_MISMATCH");
    }
    const after = [];
    if (JSON.stringify(await extractedFiles(temporary, after)) !== JSON.stringify(actual)) fail("RELEASE_NSIS_FILE_CHANGED");
    for (const [name, initial] of directories) {
      const current = await lstat(name, { bigint: true });
      if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== initial.dev || current.ino !== initial.ino) fail("RELEASE_NSIS_FILE_CHANGED");
    }
    for (const file of outputFiles) await file.assertUnchanged();
    await unchanged();
    return { method: "nsis_extract_compare", installerSha256: installer.sha256, inventorySha256: hash(JSON.stringify(expected.files)), fileCount: expected.files.length,
      tools: { sevenZip: { bytes: sevenZip.bytes, sha256: sevenZip.sha256 }, library: { bytes: library.bytes, sha256: library.sha256 } } };
  } catch (error) { safeFailure(error); }
  finally {
    await Promise.all([...files, ...outputFiles].map(file => file.close()));
    if (temporary !== null) {
      try {
        const current = await lstat(temporary, { bigint: true });
        if (dirname(resolve(temporary)) !== resolve(temporaryBase) || !basename(temporary).startsWith("bc-nsis-extract-") || current.isSymbolicLink()
          || !samePath(await realpath(temporary), temporary) || current.dev !== temporaryIdentity.dev || current.ino !== temporaryIdentity.ino) fail("RELEASE_NSIS_TEMP_CHANGED");
        await rm(temporary, { recursive: true, force: true });
      } catch { fail("RELEASE_NSIS_TEMP_CLEANUP_FAILED"); }
    }
  }
}
