import { constants, mkdirSync, openSync, closeSync, fsyncSync, fstatSync, lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { types } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { createHeadquartersStorageInspector } from "./storageInspection.js";

export const backupCleanupCanonical = value => JSON.stringify(sort(value));
const sort = value => Array.isArray(value) ? value.map(sort) : value && typeof value === "object"
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sort(value[key])])) : value;
export const backupCleanupDigest = value => createHash("sha256").update(backupCleanupCanonical(value)).digest("hex");
export const backupCleanupHash = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
// Preserve the exact native bigint label. On this Windows volume Node can
// expose an inode with a negative sign; Number/absolute-value conversion would
// lose or conflate its physical identity. Other numeric fields remain unsigned.
export const backupCleanupInode = value => typeof value === "string" && /^(0|-?[1-9][0-9]{0,99})$/.test(value);
export const backupCleanupUuid = value => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
export const backupCleanupFail = suffix => { throw Object.assign(new Error("HQ_EMPLOYEE_BACKUP_" + suffix), { code: "HQ_EMPLOYEE_BACKUP_" + suffix }); };
export function backupCleanupSync(action, ...args) {
  if (typeof action !== "function" || types.isAsyncFunction(action)) backupCleanupFail("SYNCHRONOUS_REQUIRED");
  const result = action(...args);
  if (result && typeof result.then === "function") { Promise.resolve(result).catch(() => {}); backupCleanupFail("SYNCHRONOUS_REQUIRED"); }
  return result;
}
export function backupCleanupExact(value, expected) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) backupCleanupFail("INPUT_INVALID");
  const names = Reflect.ownKeys(value), keys = [...expected].sort();
  if (names.length !== keys.length || names.some(key => typeof key !== "string")
    || names.sort().some((key, index) => key !== keys[index])
    || names.some(key => !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), "value"))) backupCleanupFail("INPUT_INVALID");
}
export function backupCleanupBinding(value) {
  backupCleanupExact(value, ["ledgerId", "audienceId", "organizationIds", "databaseGenerationId", "initialSetupHash"]);
  const id = v => typeof v === "string" && v.length > 0 && v.length <= 160 && !/[\u0000-\u0020\u007f]/.test(v);
  if (!backupCleanupUuid(value.ledgerId) || !backupCleanupUuid(value.databaseGenerationId)
    || !id(value.audienceId) || !backupCleanupHash(value.initialSetupHash) || !Array.isArray(value.organizationIds)
    || !value.organizationIds.length || value.organizationIds.length > 100 || value.organizationIds.some(v => !id(v))
    || new Set(value.organizationIds).size !== value.organizationIds.length) backupCleanupFail("INPUT_INVALID");
  return { ...value, organizationIds: [...value.organizationIds].sort() };
}
export function backupCleanupDirectory(directory, inspect = createHeadquartersStorageInspector(), missing = false) {
  if (typeof directory !== "string" || !isAbsolute(directory) || /^[/\\]{2}/.test(directory)) backupCleanupFail("PATH_INVALID");
  const path = resolve(directory), checked = inspect(path, { directory: true, allowMissing: missing });
  const existing = checked.info ? path : dirname(path), actual = realpathSync(existing);
  const samePath = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (!samePath(actual, existing) || lstatSync(existing).isSymbolicLink()) backupCleanupFail("PATH_CHANGED");
  return { path, ...checked };
}
export function flushBackupCleanupDirectory(path) {
  if (process.platform !== "linux") return;
  for (const name of [path, dirname(path)]) {
    const fd = openSync(name, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }
}

// Local-file classification and identity checks are not an ACL/ownership proof.
// Production preparation must protect this directory and every writable parent.
export function backupCleanupDatabase({ directory, filename, create = false, inspectStorage = createHeadquartersStorageInspector() }) {
  const checked = backupCleanupDirectory(directory, inspectStorage, create), path = checked.path;
  if (create) {
    if (checked.info) backupCleanupFail("PATH_EXISTS");
    mkdirSync(path, { mode: 0o700 });
  }
  const root = lstatSync(path, { bigint: true }), file = join(path, filename);
  let fd, db, closed = false;
  const check = () => {
    if (closed || !db?.isOpen) backupCleanupFail("CLOSED");
    backupCleanupDirectory(path, inspectStorage);
    const parent = lstatSync(path, { bigint: true }), opened = fstatSync(fd, { bigint: true }), named = lstatSync(file, { bigint: true });
    if (root.dev !== parent.dev || root.ino !== parent.ino || parent.isSymbolicLink()
      || !opened.isFile() || named.isSymbolicLink() || opened.nlink !== 1n
      || opened.dev !== named.dev || opened.ino !== named.ino) backupCleanupFail("FILE_CHANGED");
  };
  const close = () => {
    if (closed) return; closed = true;
    try { if (db?.isOpen) db.close(); } finally { if (fd !== undefined) closeSync(fd); }
  };
  try {
    fd = openSync(file, (create ? constants.O_CREAT | constants.O_EXCL | constants.O_RDWR : constants.O_RDWR)
      | (constants.O_NOFOLLOW ?? 0), 0o600);
    const opened = fstatSync(fd, { bigint: true }), named = lstatSync(file, { bigint: true });
    if (!opened.isFile() || named.isSymbolicLink() || opened.nlink !== 1n || opened.dev !== named.dev || opened.ino !== named.ino) backupCleanupFail("FILE_CHANGED");
    db = new DatabaseSync(file, { timeout: 0, allowExtension: false });
    db.exec("PRAGMA busy_timeout=0; PRAGMA synchronous=FULL;");
    if (create) db.exec("PRAGMA journal_mode=DELETE;");
    if (db.prepare("PRAGMA journal_mode").get().journal_mode !== "delete") backupCleanupFail("CONTROL_DATABASE_INVALID");
    check();
    return { db, path, file, check, close, identity() {
      check(); const stat = fstatSync(fd, { bigint: true }), normalized = process.platform === "win32" ? file.toLowerCase() : file;
      return { pathHash: createHash("sha256").update(normalized).digest("hex"), dev: String(stat.dev), ino: String(stat.ino) };
    }, flush() { check(); fsyncSync(fd); if (create) flushBackupCleanupDirectory(path); } };
  } catch (error) { close(); throw error; }
}
