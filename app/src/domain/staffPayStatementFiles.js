import { validDataCaseTime } from "./employeeDataCases.js";
import { accessFileFail, accessFileHash, accessFileOperationId, accessFileStaffId } from "./employeeAccessFiles.js";

export const STAFF_PAY_STATEMENT_FILE_SCHEMA = "BC-STAFF-PAY-STATEMENT-MANAGED-DOCUMENT-1";
export const STAFF_PAY_STATEMENT_FILE_ACTION = "staff.payStatement.files";
export const STAFF_PAY_STATEMENT_FILE_SOURCE_KEYS = Object.freeze([
  "storeId", "staffId", "settlementMonth", "paymentId", "recordId", "paymentRevision", "settlementId", "settlementRevision", "sourceHash",
]);
export const staffPayStatementFileFail = (code, message = "명세서 관리 파일의 원자료와 현재 상태를 다시 확인해주세요.") => accessFileFail(code, message);
const object = value => !!value && typeof value === "object" && !Array.isArray(value);
const exact = (value, keys) => object(value) && Reflect.ownKeys(value).every(key => typeof key === "string" && keys.includes(key))
  && keys.every(key => Object.hasOwn(value, key));
const referenceId = value => typeof value === "string" && !!value.trim() && value.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(value);
const month = value => typeof value === "string" && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value);
const revision = value => Number.isSafeInteger(value) && value >= 1;

// These identifiers link a kept file to its original version. They contain no
// document text, amounts, personal display names or employee-access case ID.
export function staffPayStatementFileSource(source) {
  if (!object(source) || !accessFileStaffId(source.storeId) || !accessFileStaffId(source.staffId) || !month(source.settlementMonth)
    || !referenceId(source.paymentId) || !referenceId(source.recordId) || !referenceId(source.settlementId)
    || !revision(source.paymentRevision) || !revision(source.settlementRevision) || !accessFileHash(source.sourceHash))
    staffPayStatementFileFail("ACCESS_FILE_INVALID");
  return Object.fromEntries(STAFF_PAY_STATEMENT_FILE_SOURCE_KEYS.map(key => [key, source[key]]));
}
export function validateStaffPayStatementFileDescriptor(value) {
  if (!exact(value, ["schema", "operationId", ...STAFF_PAY_STATEMENT_FILE_SOURCE_KEYS, "documentHash", "byteHash", "byteLength", "format", "generatedAt"])
    || value.schema !== STAFF_PAY_STATEMENT_FILE_SCHEMA || !accessFileOperationId(value.operationId)
    || !["hwpx", "docx", "xlsx"].includes(value.format) || !accessFileHash(value.documentHash) || !accessFileHash(value.byteHash)
    || !Number.isSafeInteger(value.byteLength) || value.byteLength < 1 || !validDataCaseTime(value.generatedAt))
    staffPayStatementFileFail("ACCESS_FILE_INVALID");
  staffPayStatementFileSource(value); return value;
}
export function validateStaffPayStatementFileSelection(value) {
  if (!exact(value, ["staffId", "settlementMonth", ...(Object.hasOwn(value ?? {}, "paymentId") ? ["paymentId"] : [])])
    || !accessFileStaffId(value.staffId) || !month(value.settlementMonth)
    || Object.hasOwn(value, "paymentId") && !referenceId(value.paymentId)) staffPayStatementFileFail("ACCESS_FILE_INVALID");
  return value;
}
export const staffPayStatementFileName = descriptor => `pay-statement-${descriptor.operationId}.${descriptor.format}`;
