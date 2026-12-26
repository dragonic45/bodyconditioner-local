import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { issueEmployeeDataAccess, prepareEmployeeDataAccess } from "./employeeDataAccessDb.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { employeeAccessDocumentFile, EMPLOYEE_ACCESS_FORMATS } from "../domain/employeeAccessDocuments.js";
import { accessFileFail as fail, accessFileOperationId, accessFileHash, validateAccessFileDescriptor, validateAccessFileSnapshot, sameAccessFile,
  accessFileSnapshot, accessFileFormat, accessFileName, MANAGED_ACCESS_FILE_SCHEMA, MANAGED_ACCESS_FILE_BUSINESS_READ_SCHEMA, MANAGED_ACCESS_DOCUMENT_SCHEMA, MANAGED_ACCESS_CHUNK_BYTES } from "../domain/employeeAccessFiles.js";

const kind = "employee-managed-access-file", same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const key = (storeId, id) => `${kind}:${JSON.stringify([storeId, id])}`;
const locks = new Map();
async function bytesHash(bytes) { return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(value => value.toString(16).padStart(2, "0")).join(""); }
const base64 = bytes => { let text = ""; for (let offset = 0; offset < bytes.length; offset += 8192) text += String.fromCharCode(...bytes.subarray(offset, offset + 8192)); return btoa(text); };
const fromBase64 = text => Uint8Array.from(atob(text), value => value.charCodeAt(0));
const issuedBytes = (issued, prepared, format) => format === "txt" ? new TextEncoder().encode(`\uFEFF${issued.text}`)
  : employeeAccessDocumentFile(prepared.document, issued.receipt.at, format).bytes;
async function run(db, context, mode, work) {
  const actor = assertSettlementActor(context); context.assertCurrent?.(); if (!db) fail("ACCESS_FILE_UNAVAILABLE");
  const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx.objectStore(S.businessOperations), actor); context.assertCurrent?.(); await done; context.assertCurrent?.(); return result; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
async function caseRow(db, caseId, context) {
  return run(db, context, "readonly", async (store, actor) => {
    const rows = await requestToPromise(store.index("storeId").getAll(actor.storeId));
    const request = rows.find(row => row.kind === "employee-data-case" && row.value?.id === caseId)?.value;
    if (!request || request.requestKind !== "access" || request.storeId !== actor.storeId) fail("ACCESS_FILE_SCOPE_MISMATCH"); return request;
  });
}
const load = (db, operationId, context) => run(db, context, "readonly", (store, actor) => requestToPromise(store.get(key(actor.storeId, operationId))));
const put = (db, row, context) => run(db, context, "readwrite", store => requestToPromise(store.put(row)));
function validateResult(result, descriptor) {
  if (!result || result.operationId !== descriptor.operationId || !same(result.descriptor, descriptor)
    || !["writing", "saved", "disposing", "disposed"].includes(result.state) || result.fileName !== accessFileName(descriptor)
    || typeof result.path !== "string" || !result.path.endsWith(result.fileName) || !result.current
    || !["available", "partial", "changed", "unsafe", "failed", "missing", "unexpected_present"].includes(result.current.status)) fail("ACCESS_FILE_RESULT_MISMATCH");
  if (result.current.verified && ["available", "partial"].includes(result.current.status)) validateAccessFileSnapshot(accessFileSnapshot(result.current));
  if (result.state === "saved" && result.current.status === "available" && (!result.current.verified || result.current.byteHash !== descriptor.byteHash || result.current.byteLength !== descriptor.byteLength)) fail("ACCESS_FILE_RESULT_MISMATCH");
  if (result.state === "disposed" && result.current.verified && (result.current.status !== "missing" || result.current.absent !== true)) fail("ACCESS_FILE_RESULT_MISMATCH");
  return result;
}
async function exchangeFile(input, context, nativeExchange) {
  const actor = assertSettlementActor(context); context.assertCurrent?.(); if (typeof nativeExchange !== "function") fail("ACCESS_FILE_UNAVAILABLE", "관리 파일 저장은 현재 매장 PC의 연결이 필요합니다.");
  const result = await nativeExchange({ action: "employee.access.files", storeId: actor.storeId, ...input }); context.assertCurrent?.(); return result;
}
async function syncResult(db, result, descriptor, context) {
  validateResult(result, descriptor); const request = await caseRow(db, descriptor.caseId, context);
  if (request.staffId !== descriptor.staffId) fail("ACCESS_FILE_SCOPE_MISMATCH");
  const actor = context.actor, old = await load(db, descriptor.operationId, context);
  if (old && !same(old.descriptor, descriptor)) fail("ACCESS_FILE_ID_REUSED");
  const row = { ...(old ?? {}), id: key(actor.storeId, descriptor.operationId), kind, storeId: actor.storeId, operationId: descriptor.operationId,
    caseId: descriptor.caseId, actorId: result.actorId, descriptor, state: result.state, native: result };
  await put(db, row, context); return row;
}
async function exclusive(db, id, work) {
  const lock = `${db?.name}:${id}`; if (locks.has(lock)) fail("ACCESS_FILE_BUSY", "같은 파일 요청을 처리 중입니다. 결과를 확인한 뒤 다시 진행해주세요.");
  const pending = work(); locks.set(lock, pending); try { return await pending; } finally { if (locks.get(lock) === pending) locks.delete(lock); }
}
async function storeBytes(db, row, issued, context, options) {
  const descriptor = row.descriptor, bytes = issuedBytes(issued, options.issueInput.prepared, accessFileFormat(descriptor));
  if (bytes.length !== descriptor.byteLength || await bytesHash(bytes) !== descriptor.byteHash) fail("ACCESS_FILE_SOURCE_CHANGED", "이미 검토한 열람본의 원문이 바뀌었습니다. 저장 요청을 조회하고 남은 파일부터 확인해주세요.");
  let result = await exchangeFile({ operation: "begin", operationId: row.operationId, descriptor }, context, options.nativeExchange);
  validateResult(result, descriptor);
  if (result.state !== "writing") return syncResult(db, result, descriptor, context);
  const completed = result.current.byteLength;
  if (!result.current.verified || result.current.status !== "partial" || !Number.isSafeInteger(completed) || completed < 0 || completed > bytes.length
    || completed !== bytes.length && completed % MANAGED_ACCESS_CHUNK_BYTES !== 0
    || result.current.byteHash !== await bytesHash(bytes.subarray(0, completed))) fail("ACCESS_FILE_RESULT_MISMATCH");
  for (let offset = completed; offset < bytes.length; offset += MANAGED_ACCESS_CHUNK_BYTES) {
    const data = bytes.subarray(offset, offset + MANAGED_ACCESS_CHUNK_BYTES);
    result = await exchangeFile({ operation: "upload", operationId: row.operationId, offset, data: base64(data), afterHash: await bytesHash(bytes.subarray(0, offset + data.length)) }, context, options.nativeExchange);
    validateResult(result, descriptor);
  }
  // Long/chunked uploads do not make an old source review current. Recheck the
  // original request, manager, staff and all selected sources before release.
  const fresh = await issueEmployeeDataAccess(db, { ...options.issueInput, operationId: row.operationId }, context, { now: descriptor.generatedAt, exchange: options.exchange });
  if (await bytesHash(issuedBytes(fresh, options.issueInput.prepared, accessFileFormat(descriptor))) !== descriptor.byteHash) fail("ACCESS_FILE_SOURCE_CHANGED");
  result = await exchangeFile({ operation: "finish", operationId: row.operationId }, context, options.nativeExchange);
  return syncResult(db, result, descriptor, context);
}
export async function saveManagedEmployeeAccess(db, input, context, options = {}) {
  const format = input.format ?? "txt";
  if (!accessFileOperationId(input.operationId) || typeof format !== "string" || !Object.hasOwn(EMPLOYEE_ACCESS_FORMATS, format)) fail("ACCESS_FILE_INVALID");
  return exclusive(db, input.operationId, async () => {
    const old = await load(db, input.operationId, context);
    if (old) {
      if (!input.prepared?.document || old.descriptor.documentHash !== input.prepared.hash || old.caseId !== input.prepared.document.caseId || accessFileFormat(old.descriptor) !== format) fail("ACCESS_FILE_ID_REUSED");
      const result = await exchangeFile({ operation: "status", operationId: input.operationId }, context, options.nativeExchange);
      if (result.state !== "writing") return syncResult(db, result, old.descriptor, context);
    }
    const issued = await issueEmployeeDataAccess(db, input, context, { now: old?.descriptor.generatedAt ?? options.now ?? new Date().toISOString(), exchange: options.exchange });
    const document = input.prepared.document, bytes = issuedBytes(issued, input.prepared, format);
    const descriptor = old?.descriptor ?? validateAccessFileDescriptor({ schema: format !== "txt" ? MANAGED_ACCESS_DOCUMENT_SCHEMA : document.centralBusinessReads ? MANAGED_ACCESS_FILE_BUSINESS_READ_SCHEMA : MANAGED_ACCESS_FILE_SCHEMA, operationId: input.operationId,
      caseId: document.caseId, caseRevision: document.caseRevision, staffId: document.subject.id, selection: document.selection, documentHash: input.prepared.hash,
      byteHash: await bytesHash(bytes), byteLength: bytes.length, generatedAt: issued.receipt.at, counts: issued.receipt.counts, centralNoticesSelected: !!document.centralNotices,
      ...(format !== "txt" ? { format, centralBusinessReadsSelected: !!document.centralBusinessReads } : document.centralBusinessReads ? { centralBusinessReadsSelected: true } : {}) });
    const actor = assertSettlementActor(context);
    const row = old ?? { id: key(actor.storeId, input.operationId), kind, storeId: actor.storeId, operationId: input.operationId,
      caseId: descriptor.caseId, actorId: actor.id, descriptor, state: "writing", native: null };
    await put(db, row, context);
    return storeBytes(db, row, issued, context, { ...options, issueInput: input });
  });
}
export async function loadManagedEmployeeAccessFiles(db, caseId, context, nativeExchange) {
  const request = await caseRow(db, caseId, context), result = await exchangeFile({ operation: "list", caseId }, context, nativeExchange);
  if (!result || typeof result.directory !== "string" || !Array.isArray(result.items)) fail("ACCESS_FILE_RESULT_MISMATCH");
  const items = [];
  for (const item of result.items) {
    const descriptor = validateAccessFileDescriptor(item.descriptor);
    if (descriptor.caseId !== caseId || descriptor.staffId !== request.staffId) fail("ACCESS_FILE_SCOPE_MISMATCH");
    items.push(await syncResult(db, item, descriptor, context));
  }
  // Include browser requests persisted before a native reply/operation existed.
  const local = await run(db, context, "readonly", async (store, actor) => (await requestToPromise(store.index("storeId").getAll(actor.storeId))).filter(row => row.kind === kind && row.caseId === caseId));
  return { directory: result.directory, items: [...items, ...local.filter(row => !items.some(item => item.operationId === row.operationId))] };
}
export async function confirmManagedEmployeeAccess(db, operationId, context, nativeExchange) {
  const row = await load(db, operationId, context); if (!row) fail("ACCESS_FILE_SCOPE_MISMATCH");
  try { const result = await exchangeFile({ operation: "status", operationId }, context, nativeExchange); return syncResult(db, result, row.descriptor, context); }
  catch (error) { if (error.code !== "ACCESS_FILE_SCOPE_MISMATCH" || row.state !== "writing") throw error; return { ...row, native: null }; }
}
export async function resumeManagedEmployeeAccess(db, operationId, context, options = {}) {
  const row = await load(db, operationId, context); if (!row) fail("ACCESS_FILE_SCOPE_MISMATCH");
  try { const status = await exchangeFile({ operation: "status", operationId }, context, options.nativeExchange);
    if (status.state !== "writing") return syncResult(db, status, row.descriptor, context);
  } catch (error) { if (error.code !== "ACCESS_FILE_SCOPE_MISMATCH") throw error; }
  const descriptor = row.descriptor, prepared = await prepareEmployeeDataAccess(db, { id: descriptor.caseId, expectedRevision: descriptor.caseRevision,
    selection: descriptor.selection, includeCentralNotices: descriptor.centralNoticesSelected, includeCentralBusinessReads: descriptor.centralBusinessReadsSelected === true }, context, options.exchange);
  if (prepared.hash !== descriptor.documentHash) fail("ACCESS_FILE_SOURCE_CHANGED", "원문이나 접수 검토가 바뀌어 이전 저장 요청을 재발급하지 않습니다. 현재 관리 파일을 확인해주세요.");
  return saveManagedEmployeeAccess(db, { operationId, prepared, format: accessFileFormat(descriptor) }, context, options);
}
export async function readManagedEmployeeAccess(db, input, context, nativeExchange) {
  validateAccessFileSnapshot(input.expected); const row = await confirmManagedEmployeeAccess(db, input.operationId, context, nativeExchange);
  if (!row.native.current.verified || !sameAccessFile(row.native.current, input.expected)) fail("ACCESS_FILE_CHANGED");
  const parts = []; let offset = 0;
  while (offset < input.expected.byteLength) {
    const result = await exchangeFile({ operation: "read", operationId: input.operationId, expected: input.expected, offset }, context, nativeExchange);
    if (!sameAccessFile(result, input.expected) || result.offset !== offset || typeof result.data !== "string") fail("ACCESS_FILE_RESULT_MISMATCH");
    const bytes = fromBase64(result.data); if (!bytes.length || bytes.length > MANAGED_ACCESS_CHUNK_BYTES || offset + bytes.length > input.expected.byteLength) fail("ACCESS_FILE_RESULT_MISMATCH");
    parts.push(bytes); offset += bytes.length;
  }
  const bytes = new Uint8Array(input.expected.byteLength); let start = 0; for (const part of parts) { bytes.set(part, start); start += part.length; }
  const format = accessFileFormat(row.descriptor);
  if (await bytesHash(bytes) !== input.expected.byteHash || (format === "txt" && input.expected.byteLength >= 3 && (bytes[0] !== 239 || bytes[1] !== 187 || bytes[2] !== 191))) fail("ACCESS_FILE_CHANGED");
  return { row, format, bytes, mimeType: EMPLOYEE_ACCESS_FORMATS[format].mimeType, filename: accessFileName(row.descriptor),
    ...(format === "txt" ? { text: new TextDecoder("utf-8", { fatal: row.native.state === "saved" }).decode(bytes) } : {}) };
}
export async function revealManagedEmployeeAccess(db, input, context, nativeExchange) {
  validateAccessFileSnapshot(input.expected);
  const row = await confirmManagedEmployeeAccess(db, input.operationId, context, nativeExchange), current = row.native?.current;
  if (row.state !== "saved" || current?.status !== "available" || !current.verified || !sameAccessFile(current, input.expected)) fail("ACCESS_FILE_CHANGED");
  const result = await exchangeFile({ operation: "reveal", operationId: input.operationId, expected: input.expected }, context, nativeExchange);
  return syncResult(db, result, row.descriptor, context);
}
export async function cancelAbsentManagedEmployeeAccess(db, input, context, nativeExchange) {
  if (!accessFileOperationId(input.disposalId) || input.confirmed !== true) fail("ACCESS_FILE_CONFIRM_REQUIRED");
  return exclusive(db, input.operationId, async () => {
    const row = await load(db, input.operationId, context); if (!row) fail("ACCESS_FILE_SCOPE_MISMATCH");
    if (row.state !== "writing" && row.native?.disposalOutcome !== "cancelled_absent") fail("ACCESS_FILE_CHANGED");
    const result = await exchangeFile({ operation: "cancel", operationId: input.operationId, descriptor: row.descriptor, disposalId: input.disposalId, confirmed: true }, context, nativeExchange);
    return syncResult(db, result, row.descriptor, context);
  });
}
export async function disposeManagedEmployeeAccess(db, input, context, nativeExchange) {
  if (!accessFileOperationId(input.disposalId) || input.confirmed !== true) fail("ACCESS_FILE_CONFIRM_REQUIRED"); validateAccessFileSnapshot(input.expected);
  return exclusive(db, input.operationId, async () => {
    const row = await load(db, input.operationId, context); if (!row) fail("ACCESS_FILE_SCOPE_MISMATCH");
    if (row.disposal && (row.disposal.id !== input.disposalId || !sameAccessFile(row.disposal.expected, input.expected))) fail("ACCESS_FILE_ID_REUSED");
    const current = await confirmManagedEmployeeAccess(db, input.operationId, context, nativeExchange);
    if (current.native.state !== "disposed" && (!current.native.current.verified || !sameAccessFile(current.native.current, input.expected))) fail("ACCESS_FILE_CHANGED");
    row.disposal = { id: input.disposalId, expected: input.expected }; await put(db, row, context);
    const result = await exchangeFile({ operation: "dispose", operationId: input.operationId, disposalId: input.disposalId, expected: input.expected, confirmed: true }, context, nativeExchange);
    return syncResult(db, result, row.descriptor, context);
  });
}
