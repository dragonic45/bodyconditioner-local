import { createEmployeeCleanupContract, cleanupExact, cleanupOpaque, cleanupRevision } from "./employeeCleanupContract.js";
import { documentHashValid } from "./headquartersDocuments.js";
import { validDataCaseTime } from "./employeeDataCases.js";

export const ACCOUNT_CLEANUP = "employeeData.accountCleanup.";
export const ACCOUNT_CLEANUP_SCHEMA = "BC-EMPLOYEE-ACCOUNT-CLEANUP-1";
export const ACCOUNT_HISTORY_CATEGORIES = Object.freeze({ account: "계정 변경과 결과 사본", pin_recovery: "종료된 PIN 복구", password_recovery: "종료된 중앙 비밀번호 설정·복구" });
export const accountHistoryActionLabel = action => ({ "directory.account.create": "계정 발급", "directory.account.update": "계정 정보 변경",
  completed: "적용 완료", cancelled: "요청 취소", rejected: "승인하지 않음" }[action] ?? "계정 처리 이력");
export const accountCleanupContract = createEmployeeCleanupContract({ prefix: ACCOUNT_CLEANUP, schema: ACCOUNT_CLEANUP_SCHEMA,
  policyGroup: "account_history", rowKind: "employee-account-cleanup", caseGroup: "account", errorPrefix: "ACCOUNT_CLEANUP", label: "계정 변경·복구 이력",
  itemKey: item => item.keyHash,
  validateItem: item => cleanupExact(item, ["keyHash", "sourceHash", "at", "category", "action", "records"])
    && [item.keyHash, item.sourceHash].every(documentHashValid) && validDataCaseTime(item.at)
    && Object.hasOwn(ACCOUNT_HISTORY_CATEGORIES, item.category) && cleanupOpaque(item.action) && cleanupRevision(item.records),
});
export const { validateRequest: validateAccountCleanupRequest, validatePlan: validateAccountCleanupPlan,
  validateResult: validateAccountCleanupResult } = accountCleanupContract;
