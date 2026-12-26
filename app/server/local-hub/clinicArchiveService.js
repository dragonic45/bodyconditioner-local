import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, openSync, closeSync, writeSync, renameSync, statSync, rmSync, fsyncSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { createClinicRecoveryService } from "./clinicRecoveryService.js";

const LIMIT = 256 * 1024 * 1024, CHUNK = 384 * 1024, TTL = 15 * 60 * 1000;
const FILES = Object.freeze({ hub: "hub.sqlite", security: "security.sqlite", benefits: "benefits.sqlite", appointments: "appointments.sqlite",
  closeRequests: "close-requests.sqlite", closeCustody: "close-custody.sqlite",
  audio: "audio.sqlite", legacy: "legacy-workroom.sqlite", identity: "desktop-device.json", pepper: "security-pepper.bin", certificate: "certificate.pem", key: "private-key.pem" });
const digest = value => createHash("sha256").update(value).digest("hex");
const fail = code => { throw Object.assign(new Error(code), { code, errorCode: code }); };
const bindingKey = binding => JSON.stringify(binding);
function privateRoot(path) {
  const root = resolve(path);
  if (/^[/\\]{2}/.test(root)) fail("ARCHIVE_LOCAL_PATH_REQUIRED");
  mkdirSync(root, { recursive: true, mode: 0o700 }); return root;
}
function validManifest(manifest) {
  return manifest?.format === "BC-PC-AUTHORITY-1" && ["store", "headquarters"].includes(manifest.edition)
    && typeof manifest.storeId === "string" && typeof manifest.realmId === "string" && typeof manifest.deviceId === "string"
    && Array.isArray(manifest.files) && manifest.files.length > 0 && manifest.files.length <= Object.keys(FILES).length
    && new Set(manifest.files.map(file => file.id)).size === manifest.files.length
    && manifest.files.every(file => Object.hasOwn(FILES, file.id) && Number.isSafeInteger(file.bytes) && file.bytes > 0 && file.bytes <= LIMIT && /^[a-f0-9]{64}$/.test(file.sha256))
    && manifest.files.reduce((sum, file) => sum + file.bytes, 0) <= LIMIT;
}

// Source paths are supplied only by the trusted launcher. The webview never
// supplies source/destination paths. Recovery is quarantined, never activated.
export function createClinicArchiveService({ root, edition, realmId, sources, recovery = null }) {
  const recoveryService = recovery ? createClinicRecoveryService({ ...recovery, archiveRoot: root, edition, realmId }) : null;
  const jobs = new Map();
  let timer;
  const drop = id => {
    const job = jobs.get(id); if (!job) return;
    job.assets?.forEach(bytes => bytes.fill(0));
    if (job.fd !== undefined) { closeSync(job.fd); job.fd = undefined; }
    // Only generated, incomplete job directories/files under this service root.
    if (job.temporaryDirectory) rmSync(job.temporaryDirectory, { recursive: true, force: true });
    if (job.temporaryFile && existsSync(job.temporaryFile)) unlinkSync(job.temporaryFile);
    jobs.delete(id);
  };
  const expire = () => { for (const [id, job] of jobs) if (job.expiresAt < Date.now()) drop(id); };
  const add = (binding, job) => {
    expire(); if (jobs.size >= 3) fail("ARCHIVE_BUSY");
    const id = randomUUID(); jobs.set(id, { ...job, binding: bindingKey(binding), expiresAt: Date.now() + TTL }); return id;
  };
  const get = (id, binding, kind) => {
    expire(); const job = jobs.get(id);
    if (!job || job.binding !== bindingKey(binding) || (kind && job.kind !== kind)) fail("ARCHIVE_SESSION_CHANGED");
    job.expiresAt = Date.now() + TTL; return job;
  };
  function capture(binding) {
    expire(); if (jobs.size >= 3) fail("ARCHIVE_BUSY");
    const assets = new Map(), files = [], capturedAt = new Date().toISOString(); let total = 0;
    const work = join(privateRoot(root), `capture-${randomUUID()}`); mkdirSync(work, { mode: 0o700 });
    try {
      // Deliberately synchronous: other mutation callbacks in this helper cannot
      // run between these SQLite snapshots. Never copy live WAL database bytes.
      for (const source of sources(binding.storeId)) {
        if (!Object.hasOwn(FILES, source.id) || assets.has(source.id)) fail("ARCHIVE_SOURCE_INVALID");
        if (!existsSync(source.path)) { if (source.required) fail("ARCHIVE_SOURCE_MISSING"); continue; }
        let target = source.path;
        if (source.sqlite) {
          target = join(work, FILES[source.id]);
          const db = new DatabaseSync(source.path, { readOnly: true });
          try { db.prepare("VACUUM INTO ?").run(target); } finally { db.close(); }
        }
        const size = statSync(target).size;
        if (!size || total + size > LIMIT) fail("ARCHIVE_TOO_LARGE");
        const bytes = readFileSync(target); total += bytes.length; assets.set(source.id, bytes);
        files.push({ id: source.id, bytes: bytes.length, sha256: digest(bytes) });
      }
      const manifest = { format: "BC-PC-AUTHORITY-1", edition, realmId, storeId: binding.storeId, deviceId: binding.deviceId, capturedAt, files };
      if (!validManifest(manifest)) fail("ARCHIVE_SOURCE_INVALID");
      return { id: add(binding, { kind: "capture", assets, manifest }), manifest };
    } catch (error) { assets.forEach(bytes => bytes.fill(0)); throw error; }
    finally { rmSync(work, { recursive: true, force: true }); }
  }
  function beginRecovery(manifest, binding) {
    if (!validManifest(manifest) || manifest.edition !== edition) fail("ARCHIVE_EDITION_MISMATCH");
    const id = add(binding, { kind: "restore", manifest, offsets: {}, hashes: {} });
    const directory = join(privateRoot(root), `recovery-${id}`), job = jobs.get(id);
    try { mkdirSync(directory, { mode: 0o700 }); job.temporaryDirectory = directory; return { id }; }
    catch (error) { drop(id); throw error; }
  }
  function writeRecovery(request, binding) {
    const job = get(request.id, binding, "restore"), file = job.manifest.files.find(file => file.id === request.fileId);
    if (!file || !Number.isSafeInteger(request.offset) || request.offset !== (job.offsets[file.id] ?? 0)) fail("ARCHIVE_OFFSET_INVALID");
    const bytes = decodeChunk(request.data);
    if (!bytes.length || request.offset + bytes.length > file.bytes) fail("ARCHIVE_CHUNK_INVALID");
    const path = join(job.temporaryDirectory, FILES[file.id]);
    writeFileSync(path, bytes, { flag: request.offset === 0 ? "wx" : "a", mode: 0o600 });
    (job.hashes[file.id] ??= createHash("sha256")).update(bytes);
    job.offsets[file.id] = request.offset + bytes.length; return { offset: job.offsets[file.id] };
  }
  function finishRecovery(id, binding) {
    const job = get(id, binding, "restore");
    try {
      for (const file of job.manifest.files) {
        if (job.offsets[file.id] !== file.bytes || job.hashes[file.id]?.digest("hex") !== file.sha256) fail("ARCHIVE_HASH_MISMATCH");
        const stored = join(job.temporaryDirectory, FILES[file.id]), fd = openSync(stored, "r+");
        try { fsyncSync(fd); } finally { closeSync(fd); }
        if (digest(readFileSync(stored)) !== file.sha256) fail("ARCHIVE_HASH_MISMATCH");
        if (FILES[file.id].endsWith(".sqlite")) {
          const db = new DatabaseSync(join(job.temporaryDirectory, FILES[file.id]), { readOnly: true });
          try { if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok") fail("ARCHIVE_DATABASE_INVALID"); }
          finally { db.close(); }
        }
      }
      const result = { manifest: job.manifest, active: false, originalPreserved: true, restoredAt: new Date().toISOString() };
      const metadata = openSync(join(job.temporaryDirectory, "recovery.json"), "wx", 0o600);
      try { writeFileSync(metadata, JSON.stringify(result)); fsyncSync(metadata); } finally { closeSync(metadata); }
      const directory = job.temporaryDirectory; job.temporaryDirectory = null; drop(id);
      return { id, directory, active: false, originalPreserved: true };
    } catch (error) { drop(id); throw error; }
  }
  function beginExport(request, binding) {
    if (!Number.isSafeInteger(request.bytes) || request.bytes < 100 || request.bytes > Math.ceil(LIMIT * 4 / 3) + 4096 || !/^[a-f0-9]{64}$/.test(request.sha256)) fail("ARCHIVE_EXPORT_INVALID");
    const id = add(binding, { kind: "export", bytes: request.bytes, sha256: request.sha256, offset: 0, hash: createHash("sha256") });
    const dir = privateRoot(join(root, "exports")), job = jobs.get(id);
    try {
      job.temporaryFile = join(dir, `${id}.partial`); job.finalFile = join(dir, `BodyConditioner-${new Date().toISOString().slice(0, 10)}-${id}.bcbackup`);
      job.fd = openSync(job.temporaryFile, "wx", 0o600); return { id };
    } catch (error) { drop(id); throw error; }
  }
  function writeExport(request, binding) {
    const job = get(request.id, binding, "export"), bytes = decodeChunk(request.data);
    if (!bytes.length || request.offset !== job.offset || job.offset + bytes.length > job.bytes) fail("ARCHIVE_OFFSET_INVALID");
    let written = 0;
    while (written < bytes.length) written += writeSync(job.fd, bytes, written, bytes.length - written);
    job.offset += bytes.length; job.hash.update(bytes); return { offset: job.offset };
  }
  function finishExport(id, binding) {
    const job = get(id, binding, "export");
    try {
      if (job.offset !== job.bytes || job.hash.digest("hex") !== job.sha256) fail("ARCHIVE_HASH_MISMATCH");
      fsyncSync(job.fd); closeSync(job.fd); job.fd = undefined;
      // Only authenticated, encrypted archive envelopes can be published here.
      const stored = readFileSync(job.temporaryFile);
      if (stored.length !== job.bytes || digest(stored) !== job.sha256) fail("ARCHIVE_HASH_MISMATCH");
      const envelope = JSON.parse(stored.toString("utf8"));
      if (envelope.format !== "BC-CLINIC-ARCHIVE-1" || envelope.kdf !== "PBKDF2-SHA256" || envelope.iterations !== 600000 || typeof envelope.data !== "string") fail("ARCHIVE_EXPORT_INVALID");
      renameSync(job.temporaryFile, job.finalFile); job.temporaryFile = null;
      const path = job.finalFile; drop(id); return { path, bytes: job.bytes, encrypted: true };
    } catch (error) { drop(id); throw error; }
  }
  timer = setInterval(expire, 60_000); timer.unref();
  return {
    async handle(request, binding) {
      if (request.action?.startsWith("recovery.")) {
        if (!recoveryService) fail("ARCHIVE_UNAVAILABLE");
        return recoveryService.handle(request, binding);
      }
      switch (request.action) {
        case "capture": return capture(binding);
        case "read": {
          const job = get(request.id, binding, "capture"), bytes = job.assets.get(request.fileId);
          if (!bytes || !Number.isSafeInteger(request.offset) || request.offset < 0 || request.offset >= bytes.length) fail("ARCHIVE_OFFSET_INVALID");
          return { offset: request.offset, data: bytes.subarray(request.offset, request.offset + CHUNK).toString("base64") };
        }
        case "release": get(request.id, binding); drop(request.id); return { released: true };
        case "restore-begin": return beginRecovery(request.manifest, binding);
        case "restore-chunk": return writeRecovery(request, binding);
        case "restore-finish": return finishRecovery(request.id, binding);
        case "export-begin": return beginExport(request, binding);
        case "export-chunk": return writeExport(request, binding);
        case "export-finish": return finishExport(request.id, binding);
        case "open-folder": {
          const directory = privateRoot(join(root, "exports"));
          if (process.platform === "win32") { const child = spawn("explorer.exe", [directory], { windowsHide: true, detached: true, stdio: "ignore" }); child.on("error", () => {}); child.unref(); }
          return { directory };
        }
        default: fail("ARCHIVE_ACTION_INVALID");
      }
    },
    close() { clearInterval(timer); for (const id of [...jobs.keys()]) drop(id); },
  };
}
function decodeChunk(value) {
  if (typeof value !== "string" || value.length > CHUNK * 4 / 3 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) fail("ARCHIVE_CHUNK_INVALID");
  return Buffer.from(value, "base64");
}

export function authorityArchiveSources({ databasePath, securityDatabasePath, pepperFile, identityPath, certPath, keyPath, audioDatabasePath }) {
  return storeId => [
    { id: "hub", path: databasePath, sqlite: true, required: true },
    { id: "security", path: securityDatabasePath, sqlite: true, required: true },
    { id: "identity", path: identityPath ?? `${securityDatabasePath}.desktop-device.json`, required: true },
    { id: "pepper", path: pepperFile, required: true },
    { id: "closeRequests", path: `${databasePath}.close-requests.sqlite`, sqlite: true },
    { id: "closeCustody", path: `${identityPath ?? `${securityDatabasePath}.desktop-device.json`}.headquarters-outbox.sqlite`, sqlite: true },
    ...(certPath ? [{ id: "certificate", path: certPath, required: true }, { id: "key", path: keyPath, required: true },
      { id: "benefits", path: `${databasePath}.benefits.${digest(storeId)}.sqlite`, sqlite: true },
      { id: "appointments", path: `${databasePath}.appointments.sqlite`, sqlite: true },
      { id: "audio", path: audioDatabasePath ?? `${securityDatabasePath}.audio.sqlite`, sqlite: true },
      { id: "legacy", path: `${databasePath}.workroom.sqlite`, sqlite: true }] : []),
  ];
}
