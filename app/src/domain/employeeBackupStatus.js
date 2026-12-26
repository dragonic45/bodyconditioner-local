import { directoryId, directoryError as fail } from "./headquartersDirectory.js";
import { validDataCaseId, validDataCaseTime } from "./employeeDataCases.js";
import { cleanupOpaque } from "./employeeCleanupContract.js";
import { documentHashValid } from "./headquartersDocuments.js";

export const EMPLOYEE_BACKUP_STATUS_SCHEMA = "BC-EMPLOYEE-BACKUP-STATUS-1";
export const EMPLOYEE_BACKUP_STATUS_ACTIONS = Object.freeze({
  notice: "employeeData.noticeCleanup.backupStatus", activity: "employeeData.activityCleanup.backupStatus",
  account: "employeeData.accountCleanup.backupStatus", daily: "employeeData.dailyCloseCleanup.backupStatus",
  monthly: "employeeData.monthlyReportCleanup.backupStatus",
  readAudit: "employeeData.businessReadCleanup.backupStatus",
});
export const employeeBackupStatusSource = action => Object.keys(EMPLOYEE_BACKUP_STATUS_ACTIONS).find(source => EMPLOYEE_BACKUP_STATUS_ACTIONS[source] === action) ?? null;
const exact = (v, keys) => !!v && typeof v === "object" && !Array.isArray(v)
  && Reflect.ownKeys(v).length === keys.length && keys.every(key => Object.hasOwn(v, key));
const invalid = () => fail("HQ_EMPLOYEE_BACKUP_STATUS_INVALID");
const maybeHash = v => v === null || documentHashValid(v);
const count = v => Number.isSafeInteger(v) && v >= 0;
const code = v => v === null || typeof v === "string" && /^HQ_[A-Z_]+$/.test(v);
export function validateEmployeeBackupStatusRequest(request) {
  if (!exact(request, ["action", "storeId", "localStoreId", "staffId", "operationId", "requestHash", "resultHash", "observationId"])
    || !employeeBackupStatusSource(request.action) || !directoryId(request.storeId)
    || !cleanupOpaque(request.localStoreId) || !cleanupOpaque(request.staffId) || !validDataCaseId(request.operationId)
    || !maybeHash(request.requestHash) || !maybeHash(request.resultHash) || request.requestHash === null && request.resultHash === null
    || request.observationId !== null && !validDataCaseId(request.observationId)) invalid();
  return request;
}
export function validateEmployeeBackupStatus(value, request) {
  validateEmployeeBackupStatusRequest(request);
  if (!exact(value, ["schema", "source", "operationId", "requestHash", "resultHash", "observationId", "state", "checkedAt", "central", "copies", "coverage", "complete", "physicalErasureVerified", "code"])
    || value.schema !== EMPLOYEE_BACKUP_STATUS_SCHEMA || value.source !== employeeBackupStatusSource(request.action) || value.operationId !== request.operationId
    || !maybeHash(value.requestHash) || !maybeHash(value.resultHash)
    || request.requestHash !== null && value.requestHash !== request.requestHash || request.resultHash !== null && value.resultHash !== request.resultHash
    || value.observationId !== null && !validDataCaseId(value.observationId)
    || !["not_confirmed", "checking", "processing", "checked", "unverified"].includes(value.state)
    || value.checkedAt !== null && !validDataCaseTime(value.checkedAt) || !code(value.code) || value.physicalErasureVerified !== false
    || typeof value.complete !== "boolean" || !Array.isArray(value.copies) || new Set(value.copies.map(copy => copy.id)).size !== value.copies.length) invalid();
  const c = value.central, coverage = value.coverage;
  if (!exact(c, ["confirmed", "independentVerified", "at", "removed"])
    || typeof c.confirmed !== "boolean" || typeof c.independentVerified !== "boolean"
    || c.at !== null && !validDataCaseTime(c.at) || c.removed !== null && !count(c.removed)
    || c.independentVerified && !c.confirmed
    || !exact(coverage, ["listingVerified", "unknownEntries", "intermediateFiles", "unfinishedRequests"])
    || typeof coverage.listingVerified !== "boolean" || ![coverage.unknownEntries, coverage.intermediateFiles, coverage.unfinishedRequests].every(count)) invalid();
  for (const copy of value.copies) if (!exact(copy, ["id", "createdAt", "state", "scopeCovered", "targetVerifiedAbsent", "unitsApplied", "historyVerified", "code"])
    || !validDataCaseId(copy.id) || !["applied", "target_absent", "pending", "failed", "unverified"].includes(copy.state)
    || copy.createdAt !== null && !validDataCaseTime(copy.createdAt)
    || ![copy.scopeCovered, copy.targetVerifiedAbsent, copy.historyVerified].every(v => typeof v === "boolean")
    || copy.unitsApplied !== null && !count(copy.unitsApplied) || !code(copy.code)
    || ["applied", "target_absent"].includes(copy.state) && (!copy.scopeCovered || !copy.targetVerifiedAbsent)) invalid();
  if (value.state === "checked" && (!value.observationId || !value.checkedAt)
    || value.complete && (value.state !== "checked" || !c.independentVerified || !coverage.listingVerified
      || coverage.unknownEntries || coverage.intermediateFiles || coverage.unfinishedRequests
      || value.copies.some(copy => !copy.scopeCovered || !copy.targetVerifiedAbsent || !copy.historyVerified || !["applied", "target_absent"].includes(copy.state)))) invalid();
  return value;
}
