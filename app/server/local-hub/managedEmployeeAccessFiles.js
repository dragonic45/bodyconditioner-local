import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { accessFileFail as fail, accessFileOperationId, accessFileHash, validateAccessFileDescriptor, validateAccessFileSnapshot,
  sameAccessFile, accessFileSnapshot, accessFileName, MANAGED_ACCESS_CHUNK_BYTES } from "../../src/domain/employeeAccessFiles.js";
import { createManagedEmployeeAccessFileGuard } from "./managedEmployeeAccessFileGuard.js";
import { STAFF_PAY_STATEMENT_FILE_ACTION, validateStaffPayStatementFileDescriptor, validateStaffPayStatementFileSelection,
  staffPayStatementFileName } from "../../src/domain/staffPayStatementFiles.js";

const emptyHash = createHash("sha256").update(Buffer.alloc(0)).digest("hex");
const exact = (input, keys) => Object.keys(input ?? {}).sort().join() === [...keys].sort().join();
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const accessContract = Object.freeze({ directory: "employee-access-files-v1", action: "employee.access.files",
  descriptor: validateAccessFileDescriptor, name: accessFileName,
  list(input) { if (!exact(input, ["action", "storeId", "operation", "caseId"])) fail("ACCESS_FILE_INVALID"); },
  matches: (row, input) => row.descriptor.caseId === input.caseId });
const payStatementContract = Object.freeze({ directory: "staff-pay-statement-files-v1", action: STAFF_PAY_STATEMENT_FILE_ACTION,
  descriptor: validateStaffPayStatementFileDescriptor, name: staffPayStatementFileName,
  list(input) {
    const keys = ["staffId", "settlementMonth", ...(Object.hasOwn(input, "paymentId") ? ["paymentId"] : [])];
    if (!exact(input, ["action", "storeId", "operation", ...keys])) fail("ACCESS_FILE_INVALID");
    validateStaffPayStatementFileSelection(Object.fromEntries(keys.map(key => [key, input[key]])));
  },
  matches: (row, input) => row.descriptor.staffId === input.staffId && row.descriptor.settlementMonth === input.settlementMonth
    && (!Object.hasOwn(input, "paymentId") || row.descriptor.paymentId === input.paymentId) });
const revealInExplorer = path => new Promise((resolve, reject) => {
  const child = spawn(join(process.env.SystemRoot || "C:\\Windows", "explorer.exe"), ["/select,", path], { windowsHide: false, stdio: "ignore" });
  child.once("error", () => reject(Object.assign(new Error("파일 위치를 열지 못했습니다. 표시된 관리 폴더에서 파일을 확인해주세요."), { code: "ACCESS_FILE_REVEAL_FAILED" })));
  child.once("spawn", () => { child.unref(); resolve(); });
});
function createManagedFiles({ directory, now = () => new Date().toISOString(), getStaff, createGuard = createManagedEmployeeAccessFileGuard, revealFile = revealInExplorer }, contract) {
  const root = join(directory, contract.directory); let guard, db, ready, tail = Promise.resolve(), closed = false;
  const descriptorFor = (value, actor) => {
    const descriptor = contract.descriptor(value);
    if (contract === payStatementContract && descriptor.storeId !== actor.storeId) fail("ACCESS_FILE_SCOPE_MISMATCH");
    return descriptor;
  };
  async function initialize() {
    if (!ready) ready = (async () => { guard = createGuard(root); await guard.ready;
      db = new DatabaseSync(join(root, "metadata.sqlite")); db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS managed_access_files (operation_id TEXT PRIMARY KEY, store_id TEXT NOT NULL, value TEXT NOT NULL)"); })();
    return ready;
  }
  const save = row => db.prepare("INSERT INTO managed_access_files(operation_id,store_id,value) VALUES(?,?,?) ON CONFLICT(operation_id) DO UPDATE SET value=excluded.value")
    .run(row.operationId, row.storeId, JSON.stringify(row));
  const stored = id => { const result = db.prepare("SELECT value FROM managed_access_files WHERE operation_id=?").get(id); return result ? JSON.parse(result.value) : null; };
  const requireRow = (id, actor) => { const row = stored(id); if (!row || row.storeId !== actor.storeId) fail("ACCESS_FILE_SCOPE_MISMATCH"); return row; };
  async function current(row) {
    try {
      const actual = await guard.request({ action: "inspect", name: row.fileName });
      if (row.state === "disposed") return { status: "unexpected_present", ...accessFileSnapshot(actual), verified: false };
      if (actual.fileId !== row.fileId) return { status: "changed", ...accessFileSnapshot(actual), verified: false };
      if (row.pendingChunk && actual.byteHash === row.pendingChunk.afterHash && actual.byteLength === row.pendingChunk.end) {
        row.writtenHash = actual.byteHash; row.writtenBytes = actual.byteLength; row.pendingChunk = null; save(row);
      }
      const expected = row.state === "saved" ? row.descriptor : { byteHash: row.writtenHash, byteLength: row.writtenBytes };
      const verified = actual.byteHash === expected.byteHash && actual.byteLength === expected.byteLength;
      return { status: verified ? row.state === "saved" ? "available" : "partial" : "changed", ...accessFileSnapshot(actual), verified, uploadActive: actual.uploadActive };
    } catch (error) {
      if (error.code === "ACCESS_FILE_MISSING") {
        if (row.disposal?.expected && await guard.request({ action: "disposal-proof", name: row.fileName, disposalId: row.disposal.id, ...row.disposal.expected })) {
          row.state = "disposed"; row.disposalOutcome = "disposed_file"; row.disposedAt ??= now(); save(row);
        }
        return { status: "missing", verified: row.state === "disposed", absent: true };
      }
      return { status: error.code === "ACCESS_FILE_UNSAFE" ? "unsafe" : "failed", verified: false, code: error.code };
    }
  }
  const project = async row => { const state = await current(row); return { operationId: row.operationId, descriptor: row.descriptor, actorId: row.actorId, state: row.state,
    fileName: row.fileName, path: join(root, row.fileName), disposedAt: row.disposedAt ?? null, disposalId: row.disposal?.id ?? null,
    disposalOutcome: row.disposalOutcome ?? null, current: state }; };
  async function handle(input, context) {
    const actor = context.assertCurrent();
    if (!actor || actor.role !== "director" || actor.storeId !== input.storeId || context.headquarters || input.action !== contract.action) fail("ACCESS_FILE_MANAGER_REQUIRED", "현재 매장 PC의 매장관리자로 확인해주세요.");
    await initialize(); context.assertCurrent();
    const operation = input.operation;
    if (operation === "list") {
      contract.list(input);
      const rows = db.prepare("SELECT value FROM managed_access_files WHERE store_id=?").all(actor.storeId).map(item => JSON.parse(item.value)).filter(row => contract.matches(row, input));
      const items = []; for (const row of rows) { context.assertCurrent(); items.push(await project(row)); }
      return { directory: root, items };
    }
    if (!accessFileOperationId(input.operationId)) fail("ACCESS_FILE_INVALID");
    let row = stored(input.operationId);
    if (operation === "cancel") {
      if (!exact(input, ["action", "storeId", "operation", "operationId", "descriptor", "disposalId", "confirmed"]) || input.confirmed !== true || !accessFileOperationId(input.disposalId)) fail("ACCESS_FILE_INVALID");
      const descriptor = descriptorFor(input.descriptor, actor);
      if (descriptor.operationId !== input.operationId || row && (row.storeId !== actor.storeId || !same(row.descriptor, descriptor))) fail("ACCESS_FILE_ID_REUSED");
      if (row?.state === "disposed") return project(row);
      if (row && row.state !== "writing") fail("ACCESS_FILE_CHANGED");
      const fileName = contract.name(descriptor);
      try { await guard.request({ action: "inspect", name: fileName }); fail("ACCESS_FILE_CHANGED"); }
      catch (error) { if (error.code !== "ACCESS_FILE_MISSING") throw error; }
      context.assertCurrent();
      row ??= { operationId: input.operationId, storeId: actor.storeId, actorId: actor.id, descriptor, fileName, fileId: null, writtenBytes: 0, writtenHash: emptyHash };
      row.state = "disposed"; row.disposal = { id: input.disposalId, expected: null }; row.disposalOutcome = "cancelled_absent"; row.disposedAt = now(); save(row); return project(row);
    }
    if (operation === "begin") {
      if (!exact(input, ["action", "storeId", "operation", "operationId", "descriptor"]) || input.operationId !== input.descriptor?.operationId) fail("ACCESS_FILE_INVALID");
      const descriptor = descriptorFor(input.descriptor, actor);
      if (row && (row.storeId !== actor.storeId || row.actorId !== actor.id || !same(row.descriptor, descriptor))) fail("ACCESS_FILE_ID_REUSED");
      if (row?.state === "disposed") fail("ACCESS_FILE_DISPOSED", "이미 폐기한 저장 요청으로 파일을 다시 만들지 않습니다.");
      if (row?.state === "saved" || row?.state === "disposing") return project(row);
      const staff = getStaff(descriptor.staffId); if (!staff || staff.storeId !== actor.storeId) fail("ACCESS_FILE_SUBJECT_MISSING");
      if (!row) { row = { operationId: input.operationId, storeId: actor.storeId, actorId: actor.id, descriptor,
        fileName: contract.name(descriptor), state: "writing", fileId: null, writtenBytes: 0, writtenHash: emptyHash, pendingChunk: null }; save(row); }
      let actual;
      try { actual = await guard.request({ action: "inspect", name: row.fileName }); }
      catch (error) { if (error.code !== "ACCESS_FILE_MISSING") throw error; }
      if (actual) {
        await current(row);
        if (!sameAccessFile(actual, { fileId: row.fileId, byteHash: row.writtenHash, byteLength: row.writtenBytes })) fail("ACCESS_FILE_CHANGED");
        if (!actual.uploadActive) actual = await guard.request({ action: "resume", name: row.fileName, ...accessFileSnapshot(actual) });
      } else { actual = await guard.request({ action: "start", name: row.fileName }); row.pendingChunk = null; row.writtenBytes = 0; row.writtenHash = emptyHash; }
      row.fileId = actual.fileId; save(row); context.assertCurrent(); return project(row);
    }
    row = requireRow(input.operationId, actor);
    if (operation === "status") { if (!exact(input, ["action", "storeId", "operation", "operationId"])) fail("ACCESS_FILE_INVALID"); return project(row); }
    if (operation === "reveal") {
      if (!exact(input, ["action", "storeId", "operation", "operationId", "expected"])) fail("ACCESS_FILE_INVALID");
      validateAccessFileSnapshot(input.expected);
      const state = await current(row);
      if (row.state !== "saved" || state.status !== "available" || !state.verified || !sameAccessFile(state, input.expected)) fail("ACCESS_FILE_CHANGED");
      context.assertCurrent(); await revealFile(join(root, contract.name(descriptorFor(row.descriptor, actor))));
      context.assertCurrent(); return project(row);
    }
    if (operation === "upload") {
      if (!exact(input, ["action", "storeId", "operation", "operationId", "offset", "data", "afterHash"]) || row.state !== "writing" || row.actorId !== actor.id
        || !Number.isSafeInteger(input.offset) || input.offset < 0 || typeof input.data !== "string" || input.data.length > Math.ceil(MANAGED_ACCESS_CHUNK_BYTES / 3) * 4
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.data) || !accessFileHash(input.afterHash)) fail("ACCESS_FILE_INVALID");
      const bytes = Buffer.from(input.data, "base64"), end = input.offset + bytes.length;
      if (!bytes.length || bytes.length > MANAGED_ACCESS_CHUNK_BYTES || end > row.descriptor.byteLength || ![input.offset, end].includes(row.writtenBytes)) fail("ACCESS_FILE_INVALID");
      if (row.writtenBytes === input.offset) {
        const next = { offset: input.offset, end, afterHash: input.afterHash };
        if (row.pendingChunk && !same(row.pendingChunk, next)) fail("ACCESS_FILE_ID_REUSED"); row.pendingChunk = next; save(row);
      }
      context.assertCurrent();
      const actual = await guard.request({ action: "append", name: row.fileName, fileId: row.fileId, offset: input.offset, beforeHash: row.writtenHash, afterHash: input.afterHash, data: input.data });
      row.writtenBytes = actual.byteLength; row.writtenHash = actual.byteHash; row.pendingChunk = null; save(row); context.assertCurrent(); return project(row);
    }
    if (operation === "finish") {
      if (!exact(input, ["action", "storeId", "operation", "operationId"])) fail("ACCESS_FILE_INVALID");
      if (row.state === "disposed") fail("ACCESS_FILE_DISPOSED"); if (row.state === "saved") return project(row);
      if (row.state !== "writing" || row.actorId !== actor.id || row.writtenBytes !== row.descriptor.byteLength || row.writtenHash !== row.descriptor.byteHash) fail("ACCESS_FILE_INCOMPLETE");
      context.assertCurrent();
      const actual = await guard.request({ action: "inspect", name: row.fileName });
      if (!sameAccessFile(actual, { fileId: row.fileId, byteHash: row.descriptor.byteHash, byteLength: row.descriptor.byteLength })) fail("ACCESS_FILE_CHANGED");
      if (actual.uploadActive) await guard.request({ action: "commit", name: row.fileName, ...accessFileSnapshot(actual) });
      row.state = "saved"; save(row); context.assertCurrent(); return project(row);
    }
    if (operation === "read") {
      if (!exact(input, ["action", "storeId", "operation", "operationId", "expected", "offset"])) fail("ACCESS_FILE_INVALID"); validateAccessFileSnapshot(input.expected);
      const state = await current(row); if (!state.verified || !sameAccessFile(state, input.expected) || row.state === "disposed") fail("ACCESS_FILE_CHANGED");
      context.assertCurrent(); return guard.request({ action: "read", name: row.fileName, ...input.expected, offset: input.offset, count: MANAGED_ACCESS_CHUNK_BYTES });
    }
    if (operation === "dispose") {
      if (!exact(input, ["action", "storeId", "operation", "operationId", "disposalId", "expected", "confirmed"]) || !accessFileOperationId(input.disposalId) || input.confirmed !== true) fail("ACCESS_FILE_INVALID");
      validateAccessFileSnapshot(input.expected);
      if (row.disposal && (row.disposal.id !== input.disposalId || !sameAccessFile(row.disposal.expected, input.expected))) fail("ACCESS_FILE_ID_REUSED");
      await current(row); if (row.state === "disposed") return project(row);
      const state = await current(row); if (!state.verified || !sameAccessFile(state, input.expected)) fail("ACCESS_FILE_CHANGED");
      row.disposal = { id: input.disposalId, expected: input.expected }; row.state = "disposing"; save(row); context.assertCurrent();
      await guard.request({ action: "dispose", name: row.fileName, ...input.expected, disposalId: input.disposalId });
      row.state = "disposed"; row.disposalOutcome = "disposed_file"; row.disposedAt = now(); save(row); context.assertCurrent(); return project(row);
    }
    fail("ACCESS_FILE_INVALID");
  }
  return { root, handle(input, context) { const result = tail.then(async () => { if (closed) fail("ACCESS_FILE_UNAVAILABLE");
    const value = await handle(input, context); context.assertCurrent(); return value; }); tail = result.catch(() => {}); return result; },
    async close() { closed = true; await tail; db?.close(); await guard?.close(); }, get workerPid() { return guard?.pid ?? null; } };
}
export const createManagedEmployeeAccessFiles = options => createManagedFiles(options, accessContract);
export const createManagedStaffPayStatementFileEngine = options => createManagedFiles(options, payStatementContract);
