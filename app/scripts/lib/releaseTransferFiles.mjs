import { constants } from "node:fs";
import { open, lstat, realpath, link, unlink, statfs } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, parse, resolve } from "node:path";
import { createHash } from "node:crypto";
import { inspectEmployeeBackupPrivatePath, flushEmployeeBackupDirectory } from "../../server/headquarters/employeeBackupPrivateStorage.js";

export const RELEASE_TRANSFER_CHUNK_BYTES = 6 * 1024 * 1024;
export const releaseTransferFail = code => { throw Object.assign(new Error(code), { code }); };
export const releaseTransferHash = value => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
export const releaseTransferExact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype
  && Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
const fail = releaseTransferFail;
const sameIdentity = (a, b) => a.dev === b.dev && a.ino === b.ino;
const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const emptyHash = () => createHash("sha256").digest("hex");
export function validateReleaseTransferFile(file) {
  if (!releaseTransferExact(file, ["kind", "name", "bytes", "sha256"])
    || !["windows_installer", "android_apk"].includes(file.kind) || !Number.isSafeInteger(file.bytes) || file.bytes < 1
    || !releaseTransferHash(file.sha256) || typeof file.name !== "string" || !file.name || file.name.length > 255
    || file.name !== file.name.trim() || /[\\/:<>"|?*\u0000-\u001f\u007f]/u.test(file.name) || file.name.endsWith(".")
    || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/iu.test(file.name)
    || extname(file.name).toLowerCase() !== (file.kind === "windows_installer" ? ".exe" : ".apk")) fail("HQ_RELEASE_TRANSFER_FILE_INVALID");
  return structuredClone(file);
}

// Public release binaries need not be secret, but their complete namespace is
// pinned. No links, network paths, devices, or extra hard links are accepted.
async function namespace(filename) {
  if (typeof filename !== "string" || !isAbsolute(filename) || filename !== resolve(filename)
    || filename.startsWith("\\\\") || filename.includes("\0")) fail("HQ_RELEASE_TRANSFER_PATH_INVALID");
  const nodes = [];
  for (let name = dirname(filename);; name = dirname(name)) {
    const info = await lstat(name, { bigint: true });
    if (!info.isDirectory() || info.isSymbolicLink() || !samePath(await realpath(name), name)) fail("HQ_RELEASE_TRANSFER_PATH_INVALID");
    nodes.push({ name, info }); if (name === parse(name).root) break;
  }
  return async () => {
    for (const item of nodes) {
      const now = await lstat(item.name, { bigint: true });
      if (!now.isDirectory() || now.isSymbolicLink() || !sameIdentity(now, item.info)
        || !samePath(await realpath(item.name), item.name)) fail("HQ_RELEASE_TRANSFER_FILE_CHANGED");
    }
  };
}
async function binaryHeader(handle, bytes, kind) {
  const b = Buffer.alloc(Math.min(bytes, 64)); await handle.read(b, 0, b.length, 0);
  if (kind === "android_apk") { if (b.length < 4 || !b.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))) fail("HQ_RELEASE_TRANSFER_FILE_INVALID"); }
  else {
    if (b.length < 64 || b[0] !== 0x4d || b[1] !== 0x5a) fail("HQ_RELEASE_TRANSFER_FILE_INVALID");
    const offset = b.readUInt32LE(60), pe = Buffer.alloc(4);
    if (offset < 64 || offset > bytes - 4) fail("HQ_RELEASE_TRANSFER_FILE_INVALID");
    const read = await handle.read(pe, 0, 4, offset);
    if (read.bytesRead !== 4 || !pe.equals(Buffer.from([0x50, 0x45, 0, 0]))) fail("HQ_RELEASE_TRANSFER_FILE_INVALID");
  }
}
async function hashHandle(handle, bytes, check, signal) {
  const digest = createHash("sha256"), chunk = Buffer.allocUnsafe(1024 * 1024);
  for (let offset = 0; offset < bytes;) {
    if (signal?.aborted) fail("HQ_RELEASE_TRANSFER_CANCELLED");
    const read = await handle.read(chunk, 0, Math.min(chunk.length, bytes - offset), offset);
    if (!read.bytesRead) fail("HQ_RELEASE_TRANSFER_FILE_CHANGED");
    digest.update(chunk.subarray(0, read.bytesRead)); offset += read.bytesRead;
  }
  await check(); return digest;
}
export async function openReleaseTransferSource(filename, descriptor, { signal } = {}) {
  const file = validateReleaseTransferFile(descriptor), checkNamespace = await namespace(filename);
  const before = await lstat(filename, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || before.size !== BigInt(file.bytes)) fail("HQ_RELEASE_TRANSFER_FILE_CHANGED");
  const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); let closed = false;
  const check = async () => {
    if (closed) fail("HQ_RELEASE_TRANSFER_CLOSED"); await checkNamespace();
    const [opened, named] = await Promise.all([handle.stat({ bigint: true }), lstat(filename, { bigint: true })]);
    if (!opened.isFile() || named.isSymbolicLink() || opened.nlink !== 1n || !sameIdentity(opened, before) || !sameIdentity(named, before)
      || opened.size !== before.size || opened.mtimeNs !== before.mtimeNs || opened.ctimeNs !== before.ctimeNs) fail("HQ_RELEASE_TRANSFER_FILE_CHANGED");
  };
  try {
    await check(); await binaryHeader(handle, file.bytes, file.kind);
    if ((await hashHandle(handle, file.bytes, check, signal)).digest("hex") !== file.sha256) fail("HQ_RELEASE_TRANSFER_HASH_MISMATCH");
    return { bytes: file.bytes, file,
      async read(offset, length) {
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > RELEASE_TRANSFER_CHUNK_BYTES || offset + length > file.bytes) fail("HQ_RELEASE_TRANSFER_RANGE_INVALID");
        await check(); const chunk = Buffer.allocUnsafe(length); let received = 0;
        while (received < length) {
          const value = await handle.read(chunk, received, length - received, offset + received);
          if (!value.bytesRead) fail("HQ_RELEASE_TRANSFER_FILE_CHANGED"); received += value.bytesRead;
        }
        await check(); return chunk;
      },
      async verify() { await check(); if ((await hashHandle(handle, file.bytes, check, signal)).digest("hex") !== file.sha256) fail("HQ_RELEASE_TRANSFER_HASH_MISMATCH"); },
      assertCurrent: check,
      async close() { if (!closed) { closed = true; await handle.close(); } },
    };
  } catch (error) { closed = true; await handle.close(); throw error; }
}

// Read-only boundary for a previously received release file. Unlike opening a
// download destination, this never creates/truncates/promotes a partial file.
// A successful check is an observation, not an execution grant or future lock.
export async function openReceivedWindowsReleaseFile({ directory, jobId, file, signal }) {
  file = validateReleaseTransferFile(file);
  if (!releaseTransferHash(jobId) || file.kind !== "windows_installer") fail("HQ_RELEASE_TRANSFER_WINDOWS_RECEIPT_REQUIRED");
  return openReceivedReleaseFile({ directory, jobId, file, signal });
}
export async function openReceivedReleaseFile({ directory, jobId, file, signal }) {
  file = validateReleaseTransferFile(file);
  if (!releaseTransferHash(jobId)) fail("HQ_RELEASE_TRANSFER_JOB_INVALID");
  const root = inspectEmployeeBackupPrivatePath(directory, { directory: true }); root.assertCurrent();
  let source;
  try { source = await openReleaseTransferSource(join(root.path, `${jobId}${file.kind === "android_apk" ? ".apk" : ".exe"}`), file, { signal }); }
  catch (error) { if (error.code === "ENOENT") fail("HQ_RELEASE_TRANSFER_FILE_MISSING"); throw error; }
  return {
    bytes: source.bytes, file: structuredClone(source.file),
    async read(offset, length) {
      root.assertCurrent(); const bytes = await source.read(offset, length); root.assertCurrent(); return bytes;
    },
    assertCurrent: async () => { root.assertCurrent(); await source.assertCurrent(); root.assertCurrent(); }, close: source.close,
  };
}
const maybeStat = async name => { try { return await lstat(name, { bigint: true }); } catch (error) { if (error.code === "ENOENT") return null; throw error; } };

// Only the configured private receiver directory is used. Original names are
// display metadata; a stable managed job ID determines both on-disk names.
export async function openReleaseTransferDestination({ directory, jobId, file, checkpoint = null, signal }) {
  file = validateReleaseTransferFile(file);
  if (!releaseTransferHash(jobId)) fail("HQ_RELEASE_TRANSFER_JOB_INVALID");
  const root = inspectEmployeeBackupPrivatePath(directory, { directory: true });
  const partial = join(root.path, `${jobId}.part`), completed = join(root.path, `${jobId}${file.kind === "windows_installer" ? ".exe" : ".apk"}`);
  root.assertCurrent();
  let p = await maybeStat(partial), final = await maybeStat(completed);
  // Recover a crash between atomic exclusive promotion (link) and unlink. Both
  // names must be precisely our same inode; arbitrary hard links stay rejected.
  if (p && final && sameIdentity(p, final) && p.nlink === 2n && final.nlink === 2n && p.isFile() && !p.isSymbolicLink() && !final.isSymbolicLink()) {
    await unlink(partial); flushEmployeeBackupDirectory(root.path); p = null; final = await maybeStat(completed);
  }
  if (final) {
    if (p) fail("HQ_RELEASE_TRANSFER_FILE_CHANGED");
    const source = await openReleaseTransferSource(completed, file, { signal });
    return { completed: true, bytes: file.bytes, checkpoint: () => ({ bytes: file.bytes, sha256: file.sha256 }),
      assertCurrent: source.assertCurrent, verify: source.verify, close: source.close };
  }
  if (checkpoint !== null && (!releaseTransferExact(checkpoint, ["bytes", "sha256"]) || !Number.isSafeInteger(checkpoint.bytes)
    || checkpoint.bytes < 0 || checkpoint.bytes > file.bytes || !releaseTransferHash(checkpoint.sha256))) fail("HQ_RELEASE_TRANSFER_CHECKPOINT_INVALID");
  const saved = checkpoint ?? { bytes: 0, sha256: emptyHash() };
  if (!p && saved.bytes > 0 || p && (!p.isFile() || p.isSymbolicLink() || p.nlink !== 1n || p.size < BigInt(saved.bytes) || p.size > BigInt(file.bytes))) fail("HQ_RELEASE_TRANSFER_PART_CHANGED");
  const free = await statfs(root.path);
  if (free.bavail * free.bsize < file.bytes - saved.bytes + 16 * 1024 * 1024) fail("HQ_RELEASE_TRANSFER_SPACE_LOW");
  root.assertCurrent();
  const handle = await open(partial, constants.O_RDWR | (p ? 0 : constants.O_CREAT | constants.O_EXCL) | (constants.O_NOFOLLOW ?? 0), 0o600);
  let closed = false, offset = saved.bytes; const identity = await handle.stat({ bigint: true });
  const check = async () => {
    if (closed) fail("HQ_RELEASE_TRANSFER_CLOSED"); root.assertCurrent();
    const [opened, named] = await Promise.all([handle.stat({ bigint: true }), lstat(partial, { bigint: true })]);
    if (!opened.isFile() || named.isSymbolicLink() || opened.nlink !== 1n || !sameIdentity(opened, identity) || !sameIdentity(named, identity)) fail("HQ_RELEASE_TRANSFER_PART_CHANGED");
  };
  try {
    await check(); if (p && !sameIdentity(identity, p)) fail("HQ_RELEASE_TRANSFER_PART_CHANGED");
    const digest = await hashHandle(handle, saved.bytes, check, signal);
    if (digest.copy().digest("hex") !== saved.sha256) fail("HQ_RELEASE_TRANSFER_PART_CHANGED");
    // Only bytes never committed as a checkpoint are discarded. The last
    // durable prefix remains available after network/parent/process failure.
    await handle.truncate(saved.bytes); await handle.sync();
    return { completed: false, get bytes() { return offset; },
      async write(chunk) {
        if (signal?.aborted) fail("HQ_RELEASE_TRANSFER_CANCELLED");
        if (!(chunk instanceof Uint8Array) || offset + chunk.length > file.bytes) fail("HQ_RELEASE_TRANSFER_SIZE_MISMATCH");
        await check(); let written = 0;
        while (written < chunk.length) {
          const value = await handle.write(chunk, written, chunk.length - written, offset + written);
          if (!value.bytesWritten) fail("HQ_RELEASE_TRANSFER_STORAGE_FAILED"); written += value.bytesWritten;
        }
        digest.update(chunk); offset += chunk.length; await check();
      },
      async checkpoint() { await check(); await handle.sync(); return { bytes: offset, sha256: digest.copy().digest("hex") }; },
      async finish() {
        await check(); await handle.sync();
        if (offset !== file.bytes) fail("HQ_RELEASE_TRANSFER_SIZE_MISMATCH");
        // Re-read every byte: a progress hash alone does not verify the file
        // now stored on disk, even when every HTTP chunk was acknowledged.
        await binaryHeader(handle, file.bytes, file.kind);
        if ((await hashHandle(handle, file.bytes, check, signal)).digest("hex") !== file.sha256) fail("HQ_RELEASE_TRANSFER_HASH_MISMATCH");
        await handle.close(); closed = true; root.assertCurrent();
        const current = await lstat(partial, { bigint: true });
        if (!sameIdentity(current, identity) || current.isSymbolicLink() || current.nlink !== 1n || current.size !== BigInt(file.bytes)) fail("HQ_RELEASE_TRANSFER_PART_CHANGED");
        // link is an exclusive atomic publication: it cannot overwrite an
        // existing installer. A same-directory rename could overwrite it.
        try { await link(partial, completed); } catch (error) { if (error.code === "EEXIST") fail("HQ_RELEASE_TRANSFER_DESTINATION_EXISTS"); throw error; }
        await unlink(partial); flushEmployeeBackupDirectory(root.path); root.assertCurrent();
        const verified = await openReleaseTransferSource(completed, file, { signal }); await verified.close();
        return { method: "native_whole_file_sha256", bytes: file.bytes, sha256: file.sha256 };
      },
      assertCurrent: check,
      async close() { if (!closed) { closed = true; await handle.close(); } },
    };
  } catch (error) { if (!closed) await handle.close(); throw error; }
}
