import { directoryId } from "./headquartersDirectory.js";
import { documentHashValid } from "./headquartersDocuments.js";
import { validDataCaseTime } from "./employeeDataCases.js";
import { createEmployeeCleanupContract, cleanupExact, cleanupRevision } from "./employeeCleanupContract.js";

export const NOTICE_CLEANUP = "employeeData.noticeCleanup.";
export const NOTICE_CLEANUP_SCHEMA = "BC-EMPLOYEE-NOTICE-CLEANUP-1";
export const NOTICE_CLEANUP_LIMIT = 100;
export const noticeReceiptKey = (accountId, ref) => `employee-document-read:${JSON.stringify([accountId, ref.id, ref.revision, ref.hash])}`;
export const noticeRetiredKey = (accountId, ref) => `employee-document-read-retired:${JSON.stringify([accountId, ref.id, ref.revision, ref.hash])}`;
export const noticeCleanupContract = createEmployeeCleanupContract({ prefix: NOTICE_CLEANUP, schema: NOTICE_CLEANUP_SCHEMA,
  policyGroup: "notice_receipts", rowKind: "employee-notice-cleanup", errorPrefix: "NOTICE_CLEANUP", label: "안내 읽음 기록",
  itemKey: item => item.receiptHash,
  validateItem: item => cleanupExact(item, ["documentId", "revision", "documentHash", "receiptHash", "sourceHash", "receivedAt", "title"])
    && directoryId(item.documentId) && cleanupRevision(item.revision) && [item.documentHash, item.receiptHash, item.sourceHash].every(documentHashValid)
    && validDataCaseTime(item.receivedAt) && typeof item.title === "string" && !!item.title.trim() && item.title.length <= 120,
});
export const { validateRequest: validateNoticeCleanupRequest, validatePlanShape: validateNoticeCleanupPlanShape,
  validatePlan: validateNoticeCleanupPlan, validateResult: validateNoticeCleanupResult } = noticeCleanupContract;
