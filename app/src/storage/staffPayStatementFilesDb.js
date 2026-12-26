import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertStaffPayStatementCurrent } from "./staffPayStatementDb.js";
import { prepareStaffPayStatementFile } from "./staffPayStatementDocumentsDb.js";
import { STAFF_PAY_STATEMENT_FORMATS } from "../domain/staffPayStatementDocuments.js";
import { assertBusinessWorkEntitlement } from "./businessWorkEntitlementGate.js";
import { accessFileOperationId, accessFileStaffId, validateAccessFileSnapshot, sameAccessFile, accessFileSnapshot,
  MANAGED_ACCESS_CHUNK_BYTES } from "../domain/employeeAccessFiles.js";
import { STAFF_PAY_STATEMENT_FILE_SCHEMA, STAFF_PAY_STATEMENT_FILE_ACTION, staffPayStatementFileSource,
  validateStaffPayStatementFileDescriptor, validateStaffPayStatementFileSelection, staffPayStatementFileName,
  staffPayStatementFileFail as fail } from "../domain/staffPayStatementFiles.js";

const kind = "staff-pay-statement-file", key = (storeId, id) => `${kind}:${JSON.stringify([storeId, id])}`;
const locks = new WeakMap(), same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const actorKey = actor => ({ id: actor.id, role: actor.role, storeId: actor.storeId });
const exact = (value, required, optional = []) => !!value && typeof value === "object" && !Array.isArray(value)
  && required.every(key => Object.hasOwn(value, key))
  && Reflect.ownKeys(value).every(key => typeof key === "string" && [...required, ...optional].includes(key));
async function bytesHash(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(value => value.toString(16).padStart(2, "0")).join("");
}
const base64 = bytes => {
  let text = ""; for (let offset = 0; offset < bytes.length; offset += 8192) text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(text);
};
const fromBase64 = text => Uint8Array.from(atob(text), value => value.charCodeAt(0));
const preparedHash = prepared => documentHash({ schema: prepared.schema, actual: prepared.actual, display: prepared.display });

function session(context) {
  const actor = assertSettlementActor(context), initial = actorKey(actor);
  return { context, actor, current() {
    if (!same(actorKey(assertSettlementActor(context)), initial)) fail("ACCESS_FILE_SESSION_CHANGED", "현재 매장관리자로 관리 파일을 다시 확인해주세요.");
  } };
}
async function run(db, s, mode, work) {
  s.current(); if (!db) fail("ACCESS_FILE_UNAVAILABLE");
  const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx.objectStore(S.businessOperations)); s.current(); await done; s.current(); return result; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
function validateRow(row, s) {
  if (row) {
    const descriptor = validateStaffPayStatementFileDescriptor(row.descriptor);
    if (row.kind !== kind || row.id !== key(s.actor.storeId, descriptor.operationId) || row.operationId !== descriptor.operationId
      || row.storeId !== s.actor.storeId || descriptor.storeId !== s.actor.storeId) fail("ACCESS_FILE_SCOPE_MISMATCH");
  }
  return row;
}
const load = async (db, id, s) => {
  if (!accessFileOperationId(id)) fail("ACCESS_FILE_INVALID");
  return validateRow(await run(db, s, "readonly", store => requestToPromise(store.get(key(s.actor.storeId, id)))), s);
};
const put = (db, row, s) => run(db, s, "readwrite", store => requestToPromise(store.put(row)));
async function exchangeFile(input, s, nativeExchange) {
  s.current(); if (typeof nativeExchange !== "function") fail("ACCESS_FILE_UNAVAILABLE", "명세서 파일 관리는 현재 매장 PC의 연결이 필요합니다.");
  const result = await nativeExchange({ action: STAFF_PAY_STATEMENT_FILE_ACTION, storeId: s.actor.storeId, ...input }); s.current(); return result;
}
function validateResult(result, descriptor, s) {
  validateStaffPayStatementFileDescriptor(descriptor);
  if (!exact(result, ["operationId", "descriptor", "actorId", "state", "fileName", "path", "disposedAt", "disposalId", "disposalOutcome", "current"])
    || descriptor.storeId !== s.actor.storeId || result.operationId !== descriptor.operationId || !same(result.descriptor, descriptor)
    || !accessFileStaffId(result.actorId) || !["writing", "saved", "disposing", "disposed"].includes(result.state)
    || result.fileName !== staffPayStatementFileName(descriptor) || typeof result.path !== "string"
    || !result.path.endsWith(`\\${result.fileName}`) && !result.path.endsWith(`/${result.fileName}`)
    || !exact(result.current, ["status", "verified"], ["fileId", "byteHash", "byteLength", "uploadActive", "absent", "code"])
    || typeof result.current.verified !== "boolean"
    || !["available", "partial", "changed", "unsafe", "failed", "missing", "unexpected_present"].includes(result.current.status)) fail("ACCESS_FILE_RESULT_MISMATCH");
  if (result.current.verified && ["available", "partial"].includes(result.current.status)) validateAccessFileSnapshot(accessFileSnapshot(result.current));
  if (result.state === "saved" && result.current.status === "available"
    && (!result.current.verified || result.current.byteHash !== descriptor.byteHash || result.current.byteLength !== descriptor.byteLength)) fail("ACCESS_FILE_RESULT_MISMATCH");
  if (result.state === "disposed" && result.current.verified && (result.current.status !== "missing" || result.current.absent !== true)) fail("ACCESS_FILE_RESULT_MISMATCH");
  return result;
}
async function syncResult(db, result, descriptor, s) {
  validateResult(result, descriptor, s);
  return run(db, s, "readwrite", async store => {
    const old = validateRow(await requestToPromise(store.get(key(s.actor.storeId, descriptor.operationId))), s);
    if (old && !same(old.descriptor, descriptor)) fail("ACCESS_FILE_ID_REUSED");
    // Keep only source/file metadata. No display facts, document, amounts or
    // employee-access case are copied into the browser or native state row.
    const row = { ...(old ?? {}), id: key(s.actor.storeId, descriptor.operationId), kind, storeId: s.actor.storeId,
      operationId: descriptor.operationId, descriptor, state: result.state, native: result,
      sourceState: "kept_version_not_currently_reverified" };
    await requestToPromise(store.put(row)); return row;
  });
}
async function exclusive(db, id, work) {
  if (!db) fail("ACCESS_FILE_UNAVAILABLE");
  let active = locks.get(db); if (!active) { active = new Set(); locks.set(db, active); }
  if (active.has(id)) fail("ACCESS_FILE_BUSY", "같은 저장 요청을 처리 중입니다. 현재 상태를 확인한 뒤 다시 진행해주세요.");
  active.add(id); try { return await work(); } finally { active.delete(id); }
}
async function confirm(db, operationId, s, nativeExchange) {
  const old = await load(db, operationId, s);
  try {
    const result = await exchangeFile({ operation: "status", operationId }, s, nativeExchange);
    const descriptor = old?.descriptor ?? validateStaffPayStatementFileDescriptor(result?.descriptor);
    return syncResult(db, result, descriptor, s);
  } catch (error) {
    if (error.code !== "ACCESS_FILE_SCOPE_MISMATCH" || old?.state !== "writing") throw error;
    return { ...old, native: null };
  }
}
async function upload(db, row, prepared, file, s, nativeExchange) {
  const descriptor = row.descriptor, bytes = file.bytes;
  if (bytes.length !== descriptor.byteLength || await bytesHash(bytes) !== descriptor.byteHash) fail("ACCESS_FILE_SOURCE_CHANGED"); s.current();
  let result = await exchangeFile({ operation: "begin", operationId: row.operationId, descriptor }, s, nativeExchange);
  validateResult(result, descriptor, s);
  if (result.state !== "writing") return syncResult(db, result, descriptor, s);
  const completed = result.current.byteLength;
  if (!result.current.verified || result.current.status !== "partial" || !Number.isSafeInteger(completed) || completed < 0 || completed > bytes.length
    || completed !== bytes.length && completed % MANAGED_ACCESS_CHUNK_BYTES !== 0
    || result.current.byteHash !== await bytesHash(bytes.subarray(0, completed))) fail("ACCESS_FILE_RESULT_MISMATCH");
  s.current();
  for (let offset = completed; offset < bytes.length; offset += MANAGED_ACCESS_CHUNK_BYTES) {
    const data = bytes.subarray(offset, offset + MANAGED_ACCESS_CHUNK_BYTES), afterHash = await bytesHash(bytes.subarray(0, offset + data.length)); s.current();
    result = await exchangeFile({ operation: "upload", operationId: row.operationId, offset, data: base64(data), afterHash }, s, nativeExchange);
    validateResult(result, descriptor, s);
    if (result.state !== "writing" || !result.current.verified || result.current.status !== "partial"
      || result.current.byteLength !== offset + data.length || result.current.byteHash !== afterHash) fail("ACCESS_FILE_RESULT_MISMATCH");
  }
  // This is the last current-source check before the native release, not an
  // atomic lock across IndexedDB and the filesystem. A stopped pending upload
  // may be removed by the existing guard; exact retry then starts at zero.
  await assertStaffPayStatementCurrent(db, prepared, s.context); s.current();
  result = await exchangeFile({ operation: "finish", operationId: row.operationId }, s, nativeExchange);
  return syncResult(db, result, descriptor, s);
}

export async function saveManagedStaffPayStatement(db, input, context, options = {}) {
  const s = session(context);
  if (!exact(input, ["operationId"], ["prepared", "format"]) || !accessFileOperationId(input.operationId)) fail("ACCESS_FILE_INVALID");
  return exclusive(db, input.operationId, async () => {
    const old = await load(db, input.operationId, s), format = input.format ?? old?.descriptor.format ?? "docx";
    if (typeof format !== "string" || !Object.hasOwn(STAFF_PAY_STATEMENT_FORMATS, format)) fail("ACCESS_FILE_INVALID");
    if (old) {
      if (format !== old.descriptor.format || input.prepared && (!same(staffPayStatementFileSource(input.prepared.source), staffPayStatementFileSource(old.descriptor))
        || await preparedHash(input.prepared) !== old.descriptor.documentHash)) fail("ACCESS_FILE_ID_REUSED"); s.current();
      const current = await confirm(db, input.operationId, s, options.nativeExchange);
      if (current.state !== "writing") return current;
    } else if (!input.prepared) {
      // A completed native operation can be recovered even if its last local
      // metadata write/reply was lost. This path never reconstructs a document.
      return confirm(db, input.operationId, s, options.nativeExchange);
    }
    if (!input.prepared) fail("PAY_STATEMENT_PREPARATION_REQUIRED", "미완성 저장은 현재 원자료와 같은 명세서 준비 결과가 필요합니다.");
    const file = await prepareStaffPayStatementFile(db, { prepared: input.prepared, format }, context); s.current();
    const descriptor = validateStaffPayStatementFileDescriptor({ schema: STAFF_PAY_STATEMENT_FILE_SCHEMA, operationId: input.operationId,
      ...staffPayStatementFileSource(input.prepared.source), documentHash: await preparedHash(input.prepared),
      byteHash: await bytesHash(file.bytes), byteLength: file.bytes.length, format,
      generatedAt: old?.descriptor.generatedAt ?? (typeof options.now === "function" ? options.now() : options.now) ?? new Date().toISOString() }); s.current();
    if (descriptor.storeId !== s.actor.storeId) fail("ACCESS_FILE_SCOPE_MISMATCH");
    if (old && !same(old.descriptor, descriptor)) fail("ACCESS_FILE_ID_REUSED");
    if (!old) assertBusinessWorkEntitlement(context, "staff-pay-statement-file", s.actor);
    const row = old ?? { id: key(s.actor.storeId, input.operationId), kind, storeId: s.actor.storeId, operationId: input.operationId,
      descriptor, state: "writing", native: null, sourceState: "kept_version_not_currently_reverified" };
    await put(db, row, s);
    return upload(db, row, input.prepared, file, s, options.nativeExchange);
  });
}
export async function confirmManagedStaffPayStatement(db, operationId, context, nativeExchange) {
  return confirm(db, operationId, session(context), nativeExchange);
}
export async function resumeManagedStaffPayStatement(db, { operationId, prepared } = {}, context, options = {}) {
  return saveManagedStaffPayStatement(db, { operationId, ...(prepared ? { prepared } : {}) }, context, options);
}
export async function loadManagedStaffPayStatementFiles(db, selection, context, nativeExchange) {
  validateStaffPayStatementFileSelection(selection); const s = session(context);
  const result = await exchangeFile({ operation: "list", ...selection }, s, nativeExchange);
  if (!exact(result, ["directory", "items"]) || typeof result.directory !== "string" || !Array.isArray(result.items)) fail("ACCESS_FILE_RESULT_MISMATCH");
  const matches = descriptor => descriptor.staffId === selection.staffId && descriptor.settlementMonth === selection.settlementMonth
    && (!Object.hasOwn(selection, "paymentId") || descriptor.paymentId === selection.paymentId);
  const items = [], ids = new Set();
  for (const item of result.items) {
    const descriptor = validateStaffPayStatementFileDescriptor(item.descriptor);
    if (!matches(descriptor) || ids.has(descriptor.operationId)) fail("ACCESS_FILE_SCOPE_MISMATCH"); ids.add(descriptor.operationId);
    items.push(await syncResult(db, item, descriptor, s));
  }
  const local = await run(db, s, "readonly", store => requestToPromise(store.index("storeId").getAll(s.actor.storeId)));
  for (const row of local.filter(row => row.kind === kind)) {
    validateRow(row, s);
    if (matches(row.descriptor) && !ids.has(row.operationId)) items.push({ ...row, native: null });
  }
  return { directory: result.directory, items };
}
export async function readManagedStaffPayStatement(db, input, context, nativeExchange) {
  if (!exact(input, ["operationId", "expected"])) fail("ACCESS_FILE_INVALID"); validateAccessFileSnapshot(input.expected);
  const s = session(context), row = await confirm(db, input.operationId, s, nativeExchange), current = row.native?.current;
  if (row.state !== "saved" || current?.status !== "available" || !current.verified || !sameAccessFile(current, input.expected)) fail("ACCESS_FILE_CHANGED");
  const parts = []; let offset = 0;
  while (offset < input.expected.byteLength) {
    const result = await exchangeFile({ operation: "read", operationId: input.operationId, expected: input.expected, offset }, s, nativeExchange);
    if (!sameAccessFile(result, input.expected) || result.offset !== offset || typeof result.data !== "string") fail("ACCESS_FILE_RESULT_MISMATCH");
    const bytes = fromBase64(result.data);
    if (!bytes.length || bytes.length > MANAGED_ACCESS_CHUNK_BYTES || offset + bytes.length > input.expected.byteLength) fail("ACCESS_FILE_RESULT_MISMATCH");
    parts.push(bytes); offset += bytes.length;
  }
  const bytes = new Uint8Array(input.expected.byteLength); let start = 0; for (const part of parts) { bytes.set(part, start); start += part.length; }
  if (await bytesHash(bytes) !== input.expected.byteHash) fail("ACCESS_FILE_CHANGED"); s.current();
  return { row, format: row.descriptor.format, bytes, mimeType: STAFF_PAY_STATEMENT_FORMATS[row.descriptor.format].mimeType,
    filename: staffPayStatementFileName(row.descriptor) };
}
export async function revealManagedStaffPayStatement(db, input, context, nativeExchange) {
  if (!exact(input, ["operationId", "expected"])) fail("ACCESS_FILE_INVALID"); validateAccessFileSnapshot(input.expected);
  const s = session(context), row = await confirm(db, input.operationId, s, nativeExchange), current = row.native?.current;
  if (row.state !== "saved" || current?.status !== "available" || !current.verified || !sameAccessFile(current, input.expected)) fail("ACCESS_FILE_CHANGED");
  return syncResult(db, await exchangeFile({ operation: "reveal", ...input }, s, nativeExchange), row.descriptor, s);
}
export async function disposeManagedStaffPayStatement(db, input, context, nativeExchange) {
  if (!exact(input, ["operationId", "disposalId", "expected", "confirmed"]) || !accessFileOperationId(input.disposalId) || input.confirmed !== true) fail("ACCESS_FILE_CONFIRM_REQUIRED");
  validateAccessFileSnapshot(input.expected); const s = session(context);
  return exclusive(db, input.operationId, async () => {
    const row = await confirm(db, input.operationId, s, nativeExchange);
    if (row.disposal && (row.disposal.id !== input.disposalId || !sameAccessFile(row.disposal.expected, input.expected))) fail("ACCESS_FILE_ID_REUSED");
    if (row.native?.state !== "disposed" && (!row.native?.current.verified || !sameAccessFile(row.native.current, input.expected))) fail("ACCESS_FILE_CHANGED");
    row.disposal = { id: input.disposalId, expected: input.expected }; await put(db, row, s);
    return syncResult(db, await exchangeFile({ operation: "dispose", ...input }, s, nativeExchange), row.descriptor, s);
  });
}
export async function cancelAbsentManagedStaffPayStatement(db, input, context, nativeExchange) {
  if (!exact(input, ["operationId", "disposalId", "confirmed"]) || !accessFileOperationId(input.disposalId) || input.confirmed !== true) fail("ACCESS_FILE_CONFIRM_REQUIRED");
  const s = session(context);
  return exclusive(db, input.operationId, async () => {
    const row = await load(db, input.operationId, s); if (!row) fail("ACCESS_FILE_SCOPE_MISMATCH");
    if (row.state !== "writing" && row.native?.disposalOutcome !== "cancelled_absent") fail("ACCESS_FILE_CHANGED");
    return syncResult(db, await exchangeFile({ operation: "cancel", ...input, descriptor: row.descriptor }, s, nativeExchange), row.descriptor, s);
  });
}
