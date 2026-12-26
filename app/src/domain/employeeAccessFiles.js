import { validDataCaseId, validDataCaseTime, DATA_CASE_GROUPS } from "./employeeDataCases.js";

export const MANAGED_ACCESS_FILE_SCHEMA = "BC-EMPLOYEE-MANAGED-TXT-1";
export const MANAGED_ACCESS_FILE_BUSINESS_READ_SCHEMA = "BC-EMPLOYEE-MANAGED-TXT-2";
export const MANAGED_ACCESS_DOCUMENT_SCHEMA = "BC-EMPLOYEE-MANAGED-DOCUMENT-1";
const documentFormats = ["hwpx", "docx", "xlsx"];
export const accessFileFormat = descriptor => descriptor?.schema === MANAGED_ACCESS_DOCUMENT_SCHEMA ? descriptor.format : "txt";
export const accessFileName = descriptor => `access-${descriptor.operationId}.${accessFileFormat(descriptor)}`;
export const MANAGED_ACCESS_CHUNK_BYTES = 131072;
export const accessFileFail = (code, message = "관리 열람 파일의 대상과 현재 상태를 다시 확인해주세요.") => { throw Object.assign(new Error(message), { code }); };
export const accessFileOperationId = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
export const accessFileHash = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
export const accessFileStaffId = value => typeof value === "string" && !!value.trim() && value.length <= 160 && !/[\u0000-\u001f]/.test(value);
export const sameAccessFile = (a, b) => !!a && !!b && a.fileId === b.fileId && a.byteHash === b.byteHash && a.byteLength === b.byteLength;
const exact = (value, keys) => !!value && Object.keys(value).sort().join() === [...keys].sort().join();
export function validateAccessFileDescriptor(value) {
  const officeDocument = value?.schema === MANAGED_ACCESS_DOCUMENT_SCHEMA;
  const withBusinessReads = value?.schema === MANAGED_ACCESS_FILE_BUSINESS_READ_SCHEMA || officeDocument && value.centralBusinessReadsSelected === true;
  if (!exact(value, ["schema", "operationId", "caseId", "caseRevision", "staffId", "selection", "documentHash", "byteHash", "byteLength", "generatedAt", "counts", "centralNoticesSelected", ...(withBusinessReads || officeDocument ? ["centralBusinessReadsSelected"] : []), ...(officeDocument ? ["format"] : [])])
    || ![MANAGED_ACCESS_FILE_SCHEMA, MANAGED_ACCESS_FILE_BUSINESS_READ_SCHEMA, MANAGED_ACCESS_DOCUMENT_SCHEMA].includes(value.schema) || !accessFileOperationId(value.operationId)
    || officeDocument && (!documentFormats.includes(value.format) || typeof value.centralBusinessReadsSelected !== "boolean")
    || !validDataCaseId(value.caseId) || !accessFileStaffId(value.staffId) || !Number.isSafeInteger(value.caseRevision) || value.caseRevision < 1
    || !accessFileHash(value.documentHash) || !accessFileHash(value.byteHash) || !Number.isSafeInteger(value.byteLength) || value.byteLength < 3
    || !validDataCaseTime(value.generatedAt) || typeof value.centralNoticesSelected !== "boolean"
    || withBusinessReads && value.centralBusinessReadsSelected !== true) accessFileFail("ACCESS_FILE_INVALID");
  const selection = value.selection;
  if (!exact(selection, ["fromMonth", "toMonth", "groups"]) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(selection.fromMonth) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(selection.toMonth)
    || selection.fromMonth.startsWith("0000") || selection.toMonth.startsWith("0000") || selection.fromMonth > selection.toMonth
    || !Array.isArray(selection.groups) || !selection.groups.length || new Set(selection.groups).size !== selection.groups.length
    || selection.groups.some(group => !Object.hasOwn(DATA_CASE_GROUPS, group))) accessFileFail("ACCESS_FILE_INVALID");
  const statuses = ["local_scope", "not_collected", "central_notices", ...(withBusinessReads ? ["central_business_reads", "central_notices_and_business_reads"] : [])];
  if (!Array.isArray(value.counts) || value.counts.length !== selection.groups.length || value.counts.some(item => !exact(item, ["group", "status", "rows"])
    || !selection.groups.includes(item.group) || !statuses.includes(item.status) || !Number.isSafeInteger(item.rows) || item.rows < 0)
    || new Set(value.counts.map(item => item.group)).size !== value.counts.length) accessFileFail("ACCESS_FILE_INVALID");
  if (withBusinessReads && (!selection.groups.includes("receipts")
    || value.counts.some(item => item.group === "receipts"
      ? item.status !== (value.centralNoticesSelected ? "central_notices_and_business_reads" : "central_business_reads")
      : !["local_scope", "not_collected"].includes(item.status)))) accessFileFail("ACCESS_FILE_INVALID");
  return value;
}
export function validateAccessFileSnapshot(value) {
  if (!exact(value, ["fileId", "byteHash", "byteLength"]) || typeof value.fileId !== "string" || !/^[0-9a-f]{8}:[0-9a-f]{16}:[0-9a-f]{16}$/.test(value.fileId)
    || !accessFileHash(value.byteHash) || !Number.isSafeInteger(value.byteLength) || value.byteLength < 0) accessFileFail("ACCESS_FILE_INVALID");
  return value;
}
export const accessFileSnapshot = value => ({ fileId: value.fileId, byteHash: value.byteHash, byteLength: value.byteLength });
