import { createEmployeeCleanupContract, cleanupExact } from "./employeeCleanupContract.js";
import { documentHashValid } from "./headquartersDocuments.js";
import { validDataCaseTime, dataCaseFail } from "./employeeDataCases.js";

export const BUSINESS_READ_CLEANUP = "employeeData.businessReadCleanup.";
export const BUSINESS_READ_CLEANUP_SCHEMA = "BC-EMPLOYEE-BUSINESS-READ-CLEANUP-1";
const count = value => Number.isSafeInteger(value) && value >= 0;
export const businessReadCleanupContract = createEmployeeCleanupContract({ prefix: BUSINESS_READ_CLEANUP,
  schema: BUSINESS_READ_CLEANUP_SCHEMA, policyGroup: "business_read_history", rowKind: "employee-business-read-cleanup",
  errorPrefix: "BUSINESS_READ_CLEANUP", label: "직원 실적 조회 기록", itemKey: item => item.keyHash,
  validateItem: item => cleanupExact(item, ["keyHash", "sourceHash", "at", "action", "staffLinks", "confirmerLinks"])
    && [item.keyHash, item.sourceHash].every(documentHashValid) && validDataCaseTime(item.at)
    && ["closes.list", "reports.list"].includes(item.action) && count(item.staffLinks) && count(item.confirmerLinks)
    && item.staffLinks + item.confirmerLinks > 0,
});
export const { validateRequest: validateBusinessReadCleanupRequest, validatePlan: validateBusinessReadCleanupPlan,
  validateResult: validateBusinessReadCleanupResult } = businessReadCleanupContract;
export function validateBusinessReadCleanupVerification(value) {
  if (!cleanupExact(value, ["checkedAt", "absent", "reappeared", "markersMissing", "remaining"])
    || !validDataCaseTime(value.checkedAt) || typeof value.absent !== "boolean"
    || !count(value.reappeared) || !count(value.markersMissing) || value.remaining !== null && !count(value.remaining)
    || value.absent !== (value.reappeared === 0 && value.markersMissing === 0 && value.remaining !== null))
    dataCaseFail("직원 실적 조회 기록의 현재 정리 상태를 확인할 수 없습니다.", "BUSINESS_READ_CLEANUP_VERIFICATION_INVALID");
  return value;
}
