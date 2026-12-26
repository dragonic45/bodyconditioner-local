import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath, mkdtemp, readdir, unlink, rmdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { pinNsisExtractionTools, validateNsisExtractionTools } from "./nsisExtractionVerification.mjs";

const PREFIX = "RELEASE_ANDROID_COMPILED_";
const fail = code => { throw Object.assign(new Error(PREFIX + code), { code: PREFIX + code }); };
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).sort().join() === [...keys].sort().join();
const hashValid = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const pathValid = value => typeof value === "string" && isAbsolute(value) && !/[\u0000-\u001f\u007f]/u.test(value);
const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const identity = info => [info.dev, info.ino, info.nlink, info.size, info.mtimeNs, info.ctimeNs].map(String).join(":");
const positiveInt = value => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
const FORMAT_FIELDS = Object.freeze({
  PairedHubProtocol: ["pairedHubProtocol", "CONTRACT_VERSION"],
  PairedSyncQueueStore: ["syncQueueDocument", "DOCUMENT_VERSION"],
  LocalOfflineAuthStoreKt: ["localOfflineAuth", "LOCAL_AUTH_VERSION"],
});
const FORMAT_KEYS = Object.values(FORMAT_FIELDS).map(([key]) => key);
const MAX_DEX_BYTES = 64 * 1024 * 1024, MAX_TOTAL_DEX_BYTES = 256 * 1024 * 1024;
const MAX_APK_BYTES = 1024 * 1024 * 1024, MAX_XML_BYTES = 128 * 1024 * 1024;
const MAX_NATIVE_BYTES = 256 * 1024 * 1024;
const safeFailure = error => {
  if (/^RELEASE_ANDROID_COMPILED_[A-Z_]+$/u.test(error?.code ?? "")) throw error;
  fail("UNAVAILABLE");
};

// Hold the opened file and every ancestor identity through the observation.
// Full fingerprints bookend the operation; each subprocess also checks identity.
async function watchFile(filename, limit = MAX_APK_BYTES) {
  if (!pathValid(filename)) fail("PATH_REJECTED");
  const absolute = resolve(filename), parents = [];
  for (let current = dirname(absolute);; current = dirname(current)) {
    const info = await lstat(current, { bigint: true });
    if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(current), current)) fail("PATH_REJECTED");
    parents.push([current, info]); if (current === dirname(current)) break;
  }
  const before = await lstat(absolute, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.nlink < 1n || before.size < 1n || before.size > BigInt(limit)
    || !samePath(await realpath(absolute), absolute)) fail("PATH_REJECTED");
  const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const assertIdentity = async () => {
    try {
      const named = await lstat(absolute, { bigint: true }), opened = await handle.stat({ bigint: true });
      if (!named.isFile() || named.isSymbolicLink() || identity(named) !== identity(before) || identity(opened) !== identity(before)
        || !samePath(await realpath(absolute), absolute)) fail("FILE_CHANGED");
      for (const [name, initial] of parents) {
        const current = await lstat(name, { bigint: true });
        if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== initial.dev || current.ino !== initial.ino
          || !samePath(await realpath(name), name)) fail("FILE_CHANGED");
      }
    } catch { fail("FILE_CHANGED"); }
  };
  const digest = async () => {
    await assertIdentity(); const value = createHash("sha256"), buffer = Buffer.allocUnsafe(1024 * 1024); let offset = 0;
    for (;;) { const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset); if (!bytesRead) break; value.update(buffer.subarray(0, bytesRead)); offset += bytesRead; }
    await assertIdentity(); if (BigInt(offset) !== before.size) fail("FILE_CHANGED"); return value.digest("hex");
  };
  try {
    const sha256 = await digest();
    return { path: absolute, bytes: Number(before.size), sha256, assertIdentity,
      async assertUnchanged() { if (await digest() !== sha256) fail("FILE_CHANGED"); },
      async read(offset, length) {
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > Number(before.size)) fail("ZIP_INVALID");
        const buffer = Buffer.alloc(length); let done = 0;
        while (done < length) { const { bytesRead } = await handle.read(buffer, done, length - done, offset + done); if (!bytesRead) fail("FILE_CHANGED"); done += bytesRead; }
        return buffer;
      }, close: () => handle.close() };
  } catch (error) { await handle.close(); throw error; }
}

export function validateAndroidCompiledFormatTools(tools) {
  if (!exact(tools, ["dexdumpPath", "dexdumpSha256", "sevenZipPath", "sevenZipSha256", "sevenZipLibrarySha256"])
    || !pathValid(tools.dexdumpPath) || !hashValid(tools.dexdumpSha256)) fail("TOOL_CONFIGURATION_INVALID");
  try { validateNsisExtractionTools({ sevenZipPath: tools.sevenZipPath, sevenZipSha256: tools.sevenZipSha256, sevenZipLibrarySha256: tools.sevenZipLibrarySha256 }); }
  catch { fail("TOOL_CONFIGURATION_INVALID"); }
  return tools;
}

export async function pinAndroidCompiledFormatTools(input) {
  if (!exact(input, ["dexdumpPath", "sevenZipPath"]) || !pathValid(input.dexdumpPath) || !pathValid(input.sevenZipPath)) fail("TOOL_CONFIGURATION_INVALID");
  const paths = structuredClone(input); let dexdump;
  try {
    dexdump = await watchFile(paths.dexdumpPath);
    const zip = await pinNsisExtractionTools({ sevenZipPath: paths.sevenZipPath });
    await dexdump.assertUnchanged();
    return { dexdumpPath: dexdump.path, dexdumpSha256: dexdump.sha256, ...zip };
  } catch (error) { safeFailure(error); }
  finally { await dexdump?.close(); }
}

function memberName(bytes) {
  let name;
  try { name = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { fail("ZIP_MEMBER_REJECTED"); }
  if (!name || name.length > 2048 || /[\\:\u0000-\u001f\u007f<>"|?*]/u.test(name) || name.startsWith("/")) fail("ZIP_MEMBER_REJECTED");
  const directory = name.endsWith("/"), parts = (directory ? name.slice(0, -1) : name).split("/");
  for (const part of parts) if (!part || part === "." || part === ".." || /[. ]$/u.test(part)
    || /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3])(?:\.|$)/iu.test(part)) fail("ZIP_MEMBER_REJECTED");
  return { name, directory, normalized: parts.join("/").normalize("NFC").toLowerCase() };
}

function checkZipExtra(bytes) {
  let cursor = 0; const seen = new Set();
  while (cursor < bytes.length) {
    // zipalign may use zero padding in a local extra area.
    if (bytes.subarray(cursor).every(value => value === 0)) return;
    if (cursor + 4 > bytes.length) fail("ZIP_INVALID");
    const id = bytes.readUInt16LE(cursor), length = bytes.readUInt16LE(cursor + 2); cursor += 4;
    if (cursor + length > bytes.length || seen.has(id)) fail("ZIP_INVALID");
    // Unicode-path overrides can make the decoder select a different entry;
    // ZIP64 and encrypted payload extensions are outside this bounded contract.
    if ([0x7075, 0x0001, 0x9901].includes(id)) fail("ZIP_MEMBER_REJECTED");
    seen.add(id); cursor += length;
  }
}

// APK-only ZIP inventory, not an extraction implementation. Read bounded central
// metadata, reject ambiguous paths, then let the pinned 7-Zip decode an exact member.
async function apkInventory(apk, nativeMember = null) {
  const tail = await apk.read(Math.max(0, apk.bytes - 65557), Math.min(apk.bytes, 65557)), ends = [];
  for (let i = 0; i + 22 <= tail.length; i++) if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tail.length) ends.push(i);
  if (ends.length !== 1) fail("ZIP_INVALID");
  const end = ends[0], count = tail.readUInt16LE(end + 10), size = tail.readUInt32LE(end + 12), offset = tail.readUInt32LE(end + 16);
  const endOffset = apk.bytes - tail.length + end;
  if (tail.readUInt16LE(end + 4) || tail.readUInt16LE(end + 6) || tail.readUInt16LE(end + 8) !== count || !count || count > 50000
    || size < 46 || size > 16 * 1024 * 1024 || offset + size !== endOffset) fail("ZIP_INVALID");
  const central = await apk.read(offset, size), names = new Map(), offsets = new Set(), ranges = [], dex = []; let cursor = 0, total = 0, native = null;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > central.length || central.readUInt32LE(cursor) !== 0x02014b50) fail("ZIP_INVALID");
    const nameLength = central.readUInt16LE(cursor + 28), extraLength = central.readUInt16LE(cursor + 30), commentLength = central.readUInt16LE(cursor + 32);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > central.length || central.readUInt16LE(cursor + 34)) fail("ZIP_INVALID");
    checkZipExtra(central.subarray(cursor + 46 + nameLength, cursor + 46 + nameLength + extraLength));
    const rawName = central.subarray(cursor + 46, cursor + 46 + nameLength), member = memberName(rawName);
    const flags = central.readUInt16LE(cursor + 8), method = central.readUInt16LE(cursor + 10), packed = central.readUInt32LE(cursor + 20), bytes = central.readUInt32LE(cursor + 24);
    const attributes = central.readUInt32LE(cursor + 38), kind = (attributes >>> 16) & 0xf000, local = central.readUInt32LE(cursor + 42);
    if (flags & ~0x080e || ![0, 8].includes(method) || ![0, 0x4000, 0x8000].includes(kind)
      || kind === 0x4000 && !member.directory || kind === 0x8000 && member.directory || (attributes & 0x10) && !member.directory
      || names.has(member.normalized) || offsets.has(local) || local + 30 > offset || packed > apk.bytes || bytes === 0xffffffff) fail("ZIP_MEMBER_REJECTED");
    names.set(member.normalized, member.directory); offsets.add(local);
    const header = await apk.read(local, 30);
    if (header.readUInt32LE(0) !== 0x04034b50 || header.readUInt16LE(6) !== flags || header.readUInt16LE(8) !== method || header.readUInt16LE(26) !== nameLength) fail("ZIP_INVALID");
    const localExtraLength = header.readUInt16LE(28), dataOffset = local + 30 + nameLength + localExtraLength;
    if (dataOffset + packed > offset || !(await apk.read(local + 30, nameLength)).equals(rawName) || method === 0 && packed !== bytes) fail("ZIP_INVALID");
    checkZipExtra(await apk.read(local + 30 + nameLength, localExtraLength));
    for (const [position, expected] of [[14, central.readUInt32LE(cursor + 16)], [18, packed], [22, bytes]]) {
      const actual = header.readUInt32LE(position);
      if (actual !== expected && (!(flags & 8) || actual !== 0)) fail("ZIP_INVALID");
    }
    ranges.push([local, dataOffset + packed]);
    if (nativeMember !== null && member.name === nativeMember) {
      if (member.directory || bytes < 1 || bytes > MAX_NATIVE_BYTES) fail("NATIVE_INVENTORY_INVALID");
      native = { path: member.name, bytes };
    }
    if (!member.directory && !member.name.includes("/") && /\.dex$/iu.test(member.name)) {
      const match = /^classes(?:(2|3|4|5|6|7|8|9|[1-9]\d+))?\.dex$/u.exec(member.name);
      const number = match ? Number(match[1] ?? 1) : 0;
      if (!number || number > 64 || dex.length >= 64 || bytes < 1 || bytes > MAX_DEX_BYTES || (total += bytes) > MAX_TOTAL_DEX_BYTES) fail("DEX_INVENTORY_INVALID");
      dex.push({ path: member.name, bytes, number });
    }
    cursor = next;
  }
  if (cursor !== central.length) fail("ZIP_INVALID");
  ranges.sort((a, b) => a[0] - b[0]);
  if (ranges.some((range, index) => index && range[0] < ranges[index - 1][1])) fail("ZIP_INVALID");
  for (const name of names.keys()) { const parts = name.split("/"); parts.pop(); while (parts.length) { if (names.get(parts.join("/")) === false) fail("ZIP_MEMBER_REJECTED"); parts.pop(); } }
  dex.sort((a, b) => a.number - b.number);
  if (!dex.length || dex.some((item, index) => item.number !== index + 1)) fail("DEX_INVENTORY_INVALID");
  if (nativeMember !== null) {
    if (!native) fail("NATIVE_MEMBER_MISSING");
    return native;
  }
  return dex.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

// Read one fixed native library into memory. Nothing is installed or written to
// an extraction directory; the APK and decoding tools remain pinned throughout.
export async function readAndroidNativeLibrary({ apkPath, expectedBytes, expectedSha256, memberPath, tools }) {
  const pinned = structuredClone(validateNsisExtractionTools(tools));
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > MAX_APK_BYTES || !hashValid(expectedSha256)
    || memberPath !== "lib/arm64-v8a/libbodyconditioner_charting_demo_lib.so") fail("EXPECTATION_INVALID");
  const files = [];
  try {
    const apk = await watchFile(apkPath); files.push(apk);
    if (apk.bytes !== expectedBytes || apk.sha256 !== expectedSha256) fail("APK_MISMATCH");
    const sevenZip = await watchFile(pinned.sevenZipPath); files.push(sevenZip);
    const library = await watchFile(join(dirname(sevenZip.path), "7z.dll")); files.push(library);
    if (sevenZip.sha256 !== pinned.sevenZipSha256 || library.sha256 !== pinned.sevenZipLibrarySha256) fail("TOOL_MISMATCH");
    const member = await apkInventory(apk, memberPath);
    for (const file of files) await file.assertIdentity();
    const payload = await runTool(sevenZip.path, ["x", "-so", "-bso0", "-bsp0", "-spd", "-tzip", "--", apk.path, member.path], member.bytes);
    if (payload.length !== member.bytes) fail("NATIVE_SIZE_MISMATCH");
    for (const file of files) await file.assertUnchanged();
    return { payload, apkSha256: apk.sha256,
      library: { path: member.path, bytes: payload.length, sha256: createHash("sha256").update(payload).digest("hex") },
      tools: { sevenZip: { bytes: sevenZip.bytes, sha256: sevenZip.sha256 }, library: { bytes: library.bytes, sha256: library.sha256 } } };
  } catch (error) { safeFailure(error); }
  finally { await Promise.all(files.map(file => file.close())); }
}

function runTool(file, args, maxBytes) {
  return new Promise((resolveResult, reject) => {
    let child, bytes = 0, reason = null; const chunks = [];
    const stop = code => { reason ??= code; child?.kill(); };
    const timer = setTimeout(() => stop("TIMEOUT"), 30000);
    try { child = spawn(file, args, { cwd: dirname(file), windowsHide: true, stdio: ["ignore", "pipe", "pipe"], shell: false }); }
    catch { clearTimeout(timer); try { fail("TOOL_FAILED"); } catch (error) { reject(error); } return; }
    child.on("error", () => { reason ??= "TOOL_FAILED"; });
    child.stdout.on("data", data => { bytes += data.length; if (bytes > maxBytes) stop("OUTPUT_LIMIT"); else chunks.push(data); });
    child.stderr.on("data", () => stop("TOOL_FAILED"));
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (reason || code !== 0 || signal) { try { fail(reason ?? "TOOL_FAILED"); } catch (error) { reject(error); } }
      else resolveResult(Buffer.concat(chunks));
    });
  });
}

function xmlValue(raw) {
  if (/[<\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(raw)) fail("XML_INVALID");
  return raw.replace(/&([^;]*);|&/gu, (whole, name) => {
    const predefined = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    if (Object.hasOwn(predefined, name)) return predefined[name];
    let value;
    if (/^#[0-9]+$/u.test(name ?? "")) value = Number(name.slice(1));
    else if (/^#x[0-9a-fA-F]+$/u.test(name ?? "")) value = Number.parseInt(name.slice(2), 16);
    else fail("XML_INVALID");
    if (!Number.isSafeInteger(value) || !([9, 10, 13].includes(value) || value >= 32 && value <= 0xd7ff || value >= 0xe000 && value <= 0xfffd || value >= 0x10000 && value <= 0x10ffff)) fail("XML_INVALID");
    return String.fromCodePoint(value);
  });
}

// Deliberately restricted to dexdump's element/attribute XML. There is no DTD,
// entity loader, namespace, processing instruction, text node or recovery mode.
function observeXml(buffer, observations) {
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(buffer); } catch { fail("XML_INVALID"); }
  let offset = 0, roots = 0, nodes = 0; const stack = [], namePattern = /[A-Za-z_][A-Za-z0-9_.-]*/uy;
  const whitespace = () => { const start = offset; while (/[\t\n\r ]/u.test(text[offset] ?? "!") && offset < text.length) offset++; return offset > start; };
  const name = () => { namePattern.lastIndex = offset; const value = namePattern.exec(text); if (!value) fail("XML_INVALID"); offset = namePattern.lastIndex; return value[0]; };
  while (offset < text.length) {
    whitespace(); if (offset === text.length) break;
    if (text[offset++] !== "<" || ++nodes > 2000000) fail("XML_INVALID");
    if (text[offset] === "/") {
      offset++; const tag = name(); whitespace(); if (text[offset++] !== ">" || stack.pop()?.tag !== tag) fail("XML_INVALID"); continue;
    }
    const tag = name(), attributes = Object.create(null); let selfClosing = false;
    for (;;) {
      const separated = whitespace();
      if (text[offset] === ">") { offset++; break; }
      if (text.slice(offset, offset + 2) === "/>") { offset += 2; selfClosing = true; break; }
      if (!separated) fail("XML_INVALID");
      const key = name(); whitespace(); if (text[offset++] !== "=") fail("XML_INVALID"); whitespace();
      const quote = text[offset++]; if (quote !== '"' && quote !== "'") fail("XML_INVALID");
      const end = text.indexOf(quote, offset); if (end < 0 || Object.hasOwn(attributes, key)) fail("XML_INVALID");
      attributes[key] = xmlValue(text.slice(offset, end)); offset = end + 1;
    }
    if (!stack.length && (tag !== "api" || ++roots !== 1)) fail("XML_INVALID");
    if (stack.length >= 16) fail("XML_INVALID");
    const parent = stack.at(-1); let target = null;
    if (tag === "class" && stack.length === 2 && parent.tag === "package" && parent.attributes.name === "kr.co.bodyconditioner.charting.demo"
      && Object.hasOwn(FORMAT_FIELDS, attributes.name)) {
      target = attributes.name;
      if (observations.classes.has(target)) fail("DECLARATION_DUPLICATE"); observations.classes.add(target);
    }
    if (tag === "field" && stack.length === 3 && parent.target !== null) {
      const [key, field] = FORMAT_FIELDS[parent.target];
      if (attributes.name === field) {
        if (Object.hasOwn(observations.formats, key)) fail("DECLARATION_DUPLICATE");
        if (attributes.type !== "int" || attributes.static !== "true" || attributes.final !== "true"
          || !/^[1-9]\d*$/u.test(attributes.value ?? "") || !positiveInt(Number(attributes.value))) fail("DECLARATION_INVALID");
        observations.formats[key] = Number(attributes.value);
      }
    }
    if (!selfClosing) stack.push({ tag, attributes, target });
  }
  if (roots !== 1 || stack.length) fail("XML_INVALID");
}

export async function inspectAndroidCompiledFormats({ apkPath, expectedBytes, expectedSha256, expectedFormats, tools }) {
  const pinned = structuredClone(validateAndroidCompiledFormatTools(tools));
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > MAX_APK_BYTES || !hashValid(expectedSha256)
    || !exact(expectedFormats, FORMAT_KEYS) || !FORMAT_KEYS.every(key => positiveInt(expectedFormats[key]))) fail("EXPECTATION_INVALID");
  const expected = structuredClone(expectedFormats), files = [], outputs = [], created = []; let temporary, temporaryBase, temporaryIdentity;
  const identities = async () => { for (const file of [...files, ...outputs]) await file.assertIdentity(); };
  try {
    const apk = await watchFile(apkPath); files.push(apk);
    if (apk.bytes !== expectedBytes || apk.sha256 !== expectedSha256) fail("APK_MISMATCH");
    const sevenZip = await watchFile(pinned.sevenZipPath); files.push(sevenZip);
    const library = await watchFile(join(dirname(sevenZip.path), "7z.dll")); files.push(library);
    const dexdump = await watchFile(pinned.dexdumpPath); files.push(dexdump);
    if (sevenZip.sha256 !== pinned.sevenZipSha256 || library.sha256 !== pinned.sevenZipLibrarySha256 || dexdump.sha256 !== pinned.dexdumpSha256) fail("TOOL_MISMATCH");
    const inventory = await apkInventory(apk); await identities();
    temporaryBase = await realpath(tmpdir());
    if (!/^[\x20-\x7e]+$/u.test(temporaryBase)) fail("TEMP_PATH_REJECTED");
    temporary = await mkdtemp(join(temporaryBase, "bc-android-dex-")); temporaryIdentity = await lstat(temporary, { bigint: true });
    if (!temporaryIdentity.isDirectory() || temporaryIdentity.isSymbolicLink() || !samePath(await realpath(temporary), temporary)) fail("PATH_REJECTED");
    const observations = { classes: new Set(), formats: Object.create(null) }, dexFiles = []; let totalXml = 0;
    for (const item of inventory) {
      await identities();
      const payload = await runTool(sevenZip.path, ["x", "-so", "-bso0", "-bsp0", "-spd", "-tzip", "--", apk.path, item.path], item.bytes);
      await identities(); if (payload.length !== item.bytes) fail("DEX_SIZE_MISMATCH");
      const extracted = join(temporary, item.path), handle = await open(extracted, "wx", 0o600);
      try { const info = await handle.stat({ bigint: true }); created.push([extracted, info]); await handle.writeFile(payload); } finally { await handle.close(); }
      const dex = await watchFile(extracted, MAX_DEX_BYTES); outputs.push(dex);
      if (dex.bytes !== item.bytes || dex.sha256 !== createHash("sha256").update(payload).digest("hex")) fail("FILE_CHANGED");
      await identities();
      const xml = await runTool(dexdump.path, ["-l", "xml", dex.path], Math.min(MAX_XML_BYTES, 65536 + item.bytes * 64));
      await identities(); totalXml += xml.length; if (totalXml > 512 * 1024 * 1024) fail("OUTPUT_LIMIT");
      observeXml(xml, observations); dexFiles.push({ path: item.path, bytes: dex.bytes, sha256: dex.sha256 });
    }
    if (!FORMAT_KEYS.every(key => Object.hasOwn(observations.formats, key))) fail("DECLARATION_MISSING");
    if (FORMAT_KEYS.some(key => observations.formats[key] !== expected[key])) fail("FORMAT_MISMATCH");
    for (const file of [...files, ...outputs]) await file.assertUnchanged();
    return { method: "dexdump_static_fields", apkSha256: apk.sha256, formats: { ...observations.formats }, dexFiles,
      tools: { sevenZip: { bytes: sevenZip.bytes, sha256: sevenZip.sha256 }, library: { bytes: library.bytes, sha256: library.sha256 }, dexdump: { bytes: dexdump.bytes, sha256: dexdump.sha256 } } };
  } catch (error) { safeFailure(error); }
  finally {
    await Promise.all([...files, ...outputs].map(file => file.close()));
    if (temporary) {
      try {
        const current = await lstat(temporary, { bigint: true });
        if (!samePath(dirname(resolve(temporary)), temporaryBase) || !basename(temporary).startsWith("bc-android-dex-") || current.isSymbolicLink()
          || !samePath(await realpath(temporary), temporary) || current.dev !== temporaryIdentity.dev || current.ino !== temporaryIdentity.ino) fail("TEMP_CHANGED");
        const entries = await readdir(temporary);
        if (entries.length !== created.length || entries.some(name => !created.some(([path]) => basename(path) === name))) fail("TEMP_CHANGED");
        for (const [path, initial] of created) {
          const file = await lstat(path, { bigint: true });
          if (!file.isFile() || file.isSymbolicLink() || file.dev !== initial.dev || file.ino !== initial.ino || !samePath(await realpath(path), path)) fail("TEMP_CHANGED");
        }
        for (const [path] of created) await unlink(path);
        await rmdir(temporary);
      } catch { fail("TEMP_CLEANUP_FAILED"); }
    }
  }
}
