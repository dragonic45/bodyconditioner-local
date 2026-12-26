import { directoryId } from "./headquartersDirectory.js";
import { cleanupExact, cleanupOpaque, cleanupRevision } from "./employeeCleanupContract.js";
import { documentHashValid } from "./headquartersDocuments.js";
import { dataCaseFail, validDataCaseId, validDataCaseTime } from "./employeeDataCases.js";
import { validateRetentionPolicy } from "./employeeRetention.js";

export const ACCOUNT_COPY_CHECK = "employeeData.accountCopies.check";
export const ACCOUNT_COPY_KIND = "employee-account-copy-cleanup";
export const DIRECTORY_COPY_RETIRED_KIND = "directory-request-retired";
export const directoryCopyRetiredKey = id => `directory-copy-retired:${id}`;
export function validateAccountCopyCheck(v) {
  if (!cleanupExact(v, ["action", "storeId", "localStoreId", "staffId", "copies"]) || v.action !== ACCOUNT_COPY_CHECK
    || !directoryId(v.storeId) || !cleanupOpaque(v.localStoreId) || !cleanupOpaque(v.staffId)
    || !Array.isArray(v.copies) || v.copies.length > 100 || new Set(v.copies.map(r => r.operationId)).size !== v.copies.length
    || v.copies.some(r => !cleanupExact(r, ["operationId", "requestHash", "ownerAccountId"])
      || !directoryId(r.operationId) || !documentHashValid(r.requestHash) || !directoryId(r.ownerAccountId)))
    dataCaseFail("PC 사본의 요청번호·연결 범위를 확인해주세요.", "ACCOUNT_COPY_CHECK_INVALID");
  return v;
}
export async function validateAccountCopyProof(v, request, org) {
  const t = v?.target;
  if (!cleanupExact(v, ["action", "target", "policy", "checkedAt", "copies", "scope"]) || v.action !== ACCOUNT_COPY_CHECK
    || !cleanupExact(t, ["localStoreId", "staffId", "accountId", "linkRevision", "accountRevision", "authorizationVersion"])
    || t.localStoreId !== request.localStoreId || t.staffId !== request.staffId || !directoryId(t.accountId)
    || ![t.linkRevision, t.accountRevision, t.authorizationVersion].every(cleanupRevision) || !validDataCaseTime(v.checkedAt)
    || !Array.isArray(v.copies) || v.copies.length !== request.copies.length
    || v.copies.some((r, i) => !cleanupExact(r, ["operationId", "requestHash", "ownerAccountId", "retired", "retirement"])
      || ["operationId", "requestHash", "ownerAccountId"].some(k => r[k] !== request.copies[i][k]) || typeof r.retired !== "boolean"
      || (r.retired ? !cleanupExact(r.retirement, ["at", "cleanupId"]) || !validDataCaseTime(r.retirement.at) || !validDataCaseId(r.retirement.cleanupId) : r.retirement !== null)))
    dataCaseFail("본사에서 PC 사본의 정리 상태를 확인하지 못했습니다.", "ACCOUNT_COPY_PROOF_INVALID");
  if (v.policy !== null) await validateRetentionPolicy(v.policy, org, "account_history");
  return v;
}
