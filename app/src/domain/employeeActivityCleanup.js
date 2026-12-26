import { createEmployeeCleanupContract, cleanupExact, cleanupOpaque } from "./employeeCleanupContract.js";
import { documentHashValid } from "./headquartersDocuments.js";
import { validDataCaseTime } from "./employeeDataCases.js";

export const ACTIVITY_CLEANUP = "employeeData.activityCleanup.";
export const ACTIVITY_CLEANUP_SCHEMA = "BC-EMPLOYEE-ACTIVITY-CLEANUP-1";
export const ACTIVITY_CATEGORIES = Object.freeze({ authentication: "중앙 로그인·인증 이력", business: "중앙 업무 실행 이력" });
export const activityActionLabel = action => ({
  "session.login": "중앙 로그인", "session.logout": "중앙 로그아웃", "credential.initialized": "중앙 비밀번호 최초 설정",
  "credential.changed": "중앙 비밀번호 변경", "credential.recovered": "중앙 비밀번호 복구",
  "close.push": "일별 마감 전달", "catalog.share": "매장 설정 공유", "report.push": "실적 보고 전달",
  "policy.decision": "본사 제안 확인", "documents.respond": "운영 안내 확인", "documents.publish": "운영 안내 게시",
  "employee.documents.acknowledge": "직원 안내 읽음 확인", "employeeData.result": "직원자료 처리 결과 알림",
}[action] ?? "기타 중앙 업무 실행");
export const activityCleanupContract = createEmployeeCleanupContract({ prefix: ACTIVITY_CLEANUP, schema: ACTIVITY_CLEANUP_SCHEMA,
  policyGroup: "activity_history", rowKind: "employee-activity-cleanup", errorPrefix: "ACTIVITY_CLEANUP", label: "로그인·업무 이력",
  itemKey: item => item.keyHash,
  validateItem: item => cleanupExact(item, ["keyHash", "sourceHash", "at", "category", "action"])
    && [item.keyHash, item.sourceHash].every(documentHashValid) && validDataCaseTime(item.at)
    && Object.hasOwn(ACTIVITY_CATEGORIES, item.category) && cleanupOpaque(item.action),
});
export const { validateRequest: validateActivityCleanupRequest, validatePlan: validateActivityCleanupPlan,
  validateResult: validateActivityCleanupResult } = activityCleanupContract;
