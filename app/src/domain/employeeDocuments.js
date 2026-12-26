import { directoryId } from "./headquartersDirectory.js";
import { documentHash, documentHashValid, validateDocumentPublication, documentError as fail } from "./headquartersDocuments.js";
import { validDataCaseId } from "./employeeDataCases.js";

export const EMPLOYEE_DOCUMENT_SCHEMA = "BC-EMPLOYEE-DOCUMENT-1";
export const EMPLOYEE_RECEIPT_SCHEMA = "BC-EMPLOYEE-READ-RECEIPT-1";
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
const revision = v => Number.isSafeInteger(v) && v > 0;
const stamp = v => typeof v === "string" && Number.isFinite(Date.parse(v));
const opaque = v => typeof v === "string" && v.length > 0 && v.length <= 256 && !/[\u0000-\u001f\u007f]/.test(v);
export function validateEmployeeDocumentInput(input) {
  const fields = { list: ["afterId"], history: ["id", "beforeRevision"], get: ["id", "revision", "hash"], acknowledge: ["id", "revision", "hash", "readConfirmed"] };
  if (!Object.hasOwn(fields, input?.action ?? "") || !exact(input, ["action", ...fields[input.action]])) fail("HQ_EMPLOYEE_DOCUMENT_INVALID");
  if (input.action === "list") {
    if (input.afterId !== null && !directoryId(input.afterId)) fail("HQ_EMPLOYEE_DOCUMENT_INVALID");
  } else if (input.action === "history") {
    if (!directoryId(input.id) || input.beforeRevision !== null && !revision(input.beforeRevision)) fail("HQ_EMPLOYEE_DOCUMENT_INVALID");
  } else if (!directoryId(input.id) || !revision(input.revision) || !documentHashValid(input.hash)
    || input.action === "acknowledge" && input.readConfirmed !== true) fail("HQ_EMPLOYEE_DOCUMENT_INVALID");
  return input;
}
export function validateEmployeeDocumentEnvelope(body) {
  if (!exact(body, ["schema", "organizationId", "storeId", "proof"]) || body.schema !== EMPLOYEE_DOCUMENT_SCHEMA
    || !directoryId(body.organizationId) || !directoryId(body.storeId) || !exact(body.proof, ["payload", "signature"])
    || typeof body.proof.signature !== "string" || !/^[A-Za-z0-9+/]{80,200}={0,2}$/.test(body.proof.signature)) fail("HQ_EMPLOYEE_DOCUMENT_INVALID");
  const p = body.proof.payload, masterAuthor = Object.hasOwn(p?.author ?? {}, "masterSessionId");
  if (!exact(p, ["schema", "audienceId", "organizationId", "storeId", "destinationId", "source", "author", "linkRevision", "issuedAt", "input"])
    || p.schema !== EMPLOYEE_DOCUMENT_SCHEMA || p.organizationId !== body.organizationId || p.storeId !== body.storeId
    || !directoryId(p.audienceId) || !documentHashValid(p.destinationId) || !revision(p.linkRevision) || !stamp(p.issuedAt)
    || !exact(p.source, ["realmId", "authorityInstanceId", "localStoreId", "deviceId", "grantEpoch", "keyFingerprint"])
    || ![p.source.realmId, p.source.authorityInstanceId, p.source.localStoreId, p.source.deviceId].every(opaque)
    || !revision(p.source.grantEpoch) || !/^sha256:[A-Za-z0-9_-]{43}$/.test(p.source.keyFingerprint)
    || !exact(p.author, ["staffId", "accountId", "authorizationVersion", ...(masterAuthor ? ["masterSessionId"] : [])]) || !opaque(p.author.staffId)
    || masterAuthor && (p.author.staffId !== p.author.accountId || typeof p.author.masterSessionId !== "string" || !/^[a-f0-9]{64}$/.test(p.author.masterSessionId))
    || !directoryId(p.author.accountId) || !revision(p.author.authorizationVersion)) fail("HQ_EMPLOYEE_DOCUMENT_INVALID");
  validateEmployeeDocumentInput(p.input); return body;
}
export async function validateEmployeeReadReceipt(receipt, reference, scope) {
  const master = receipt?.capacity === "hq_master_read_acknowledgement";
  if (!exact(receipt, ["schema", "documentId", "revision", "documentHash", "accountId", "staffId", "name", "authorizationVersion", "capacity", "receivedAt", "hash", ...(master ? ["role", "masterSessionId"] : [])])
    || receipt.schema !== EMPLOYEE_RECEIPT_SCHEMA || receipt.documentId !== reference.id || receipt.revision !== reference.revision
    || receipt.documentHash !== reference.hash || receipt.accountId !== scope.accountId || receipt.staffId !== scope.staffId
    || typeof receipt.name !== "string" || !receipt.name.trim() || receipt.name.length > 120
    || !revision(receipt.authorizationVersion) || (master ? receipt.role !== "hq" || receipt.staffId !== receipt.accountId || typeof receipt.masterSessionId !== "string" || !/^[a-f0-9]{64}$/.test(receipt.masterSessionId)
      : receipt.capacity !== "employee_read_acknowledgement") || !stamp(receipt.receivedAt)) fail("HQ_EMPLOYEE_RECEIPT_INVALID");
  const { hash, ...body } = receipt;
  if (!documentHashValid(hash) || await documentHash(body) !== hash) fail("HQ_EMPLOYEE_RECEIPT_INVALID");
  return receipt;
}
export async function validateEmployeeDocumentResult(result, input) {
  validateEmployeeDocumentInput(input);
  const isHistory = input.action === "history";
  const keys = input.action === "list" ? ["items", "nextAfterId"] : isHistory ? ["items", "nextBeforeRevision"]
    : input.action === "get" ? ["publication", "currentHash", "receipt"] : ["receipt"];
  if (input.action === "get" && Object.hasOwn(result ?? {}, "retirement")) {
    keys.push("retirement");
    if (!exact(result.retirement, ["at", "cleanupId"]) || !stamp(result.retirement.at)
      || !validDataCaseId(result.retirement.cleanupId) || result.receipt !== null) fail("HQ_EMPLOYEE_DOCUMENT_INVALID");
  }
  if (!exact(result, ["scope", ...keys]) || !exact(result.scope, ["organizationId", "storeId", "staffId", "accountId", "requestHash"])
    || !directoryId(result.scope.organizationId) || !directoryId(result.scope.storeId) || !opaque(result.scope.staffId)
    || !directoryId(result.scope.accountId) || result.scope.requestHash !== await documentHash(input)) fail("HQ_EMPLOYEE_DOCUMENT_INVALID");
  if (input.action === "list" || isHistory) {
    const next = isHistory ? result.nextBeforeRevision : result.nextAfterId;
    if (!Array.isArray(result.items) || result.items.length > 25 || next !== null && !(isHistory ? revision(next) : directoryId(next))) fail("HQ_EMPLOYEE_DOCUMENT_INVALID");
    let previous = isHistory ? input.beforeRevision : input.afterId;
    for (const item of result.items) {
      const itemKeys = ["id", "revision", "hash", "title", "publishedAt", "readAt"];
      if (Object.hasOwn(item, "retiredAt")) {
        itemKeys.push("retiredAt");
        if (!stamp(item.retiredAt) || item.readAt !== null) fail("HQ_EMPLOYEE_DOCUMENT_INVALID");
      }
      if (!exact(item, itemKeys) || !directoryId(item.id)
        || !revision(item.revision) || !documentHashValid(item.hash)
        || (isHistory ? item.id !== input.id || previous !== null && item.revision >= previous : previous !== null && item.id <= previous)
        || typeof item.title !== "string" || !item.title.trim() || item.title.length > 120 || !stamp(item.publishedAt)
        || item.readAt !== null && !stamp(item.readAt)) fail("HQ_EMPLOYEE_DOCUMENT_INVALID");
      previous = isHistory ? item.revision : item.id;
    }
    if (next !== null && (result.items.length !== 25 || next !== previous)) fail("HQ_EMPLOYEE_DOCUMENT_INVALID");
  } else {
    if (input.action === "get") {
      await validateDocumentPublication(result.publication);
      const { document, hash } = result.publication;
      if (document.category !== "employee_notice" || document.id !== input.id || document.revision !== input.revision
        || hash !== input.hash || !documentHashValid(result.currentHash)) fail("HQ_EMPLOYEE_DOCUMENT_INVALID");
    }
    if (result.receipt !== null) await validateEmployeeReadReceipt(result.receipt, input, result.scope);
    else if (input.action === "acknowledge") fail("HQ_EMPLOYEE_RECEIPT_INVALID");
  }
  return result;
}
