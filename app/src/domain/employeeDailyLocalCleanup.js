import { createEmployeeCleanupContract, cleanupExact, cleanupRevision } from "./employeeCleanupContract.js";
import { documentHashValid } from "./headquartersDocuments.js";
import { businessDateValid, closeIdValid } from "./dailyCloseContract.js";
import { validDataCaseTime, validDataCaseId } from "./employeeDataCases.js";
import { dailyCloseBasisFingerprintValid } from "./dailyCloseSourceBasis.js";
import { directoryId } from "./headquartersDirectory.js";

export const DAILY_LOCAL_CLEANUP = "employeeData.dailyLocalCleanup.";
export const NATIVE_DAILY_CLEANUP = "close.custody.cleanup.";
export const dailyLocalCleanupContract = createEmployeeCleanupContract({ prefix: DAILY_LOCAL_CLEANUP, schema: "BC-EMPLOYEE-DAILY-LOCAL-CLEANUP-1",
  policyGroup: "daily_close", rowKind: "employee-daily-local-cleanup", caseGroup: "performance", errorPrefix: "DAILY_LOCAL_CLEANUP", label: "이 PC의 일별 마감",
  itemKey: item => item.businessDate,
  validateItem: item => cleanupExact(item, ["businessDate", "sourceHash", "nativeSourceHash", "versions", "revision", "cleanupRevision", "at"])
    && businessDateValid(item.businessDate) && [item.sourceHash,item.nativeSourceHash].every(documentHashValid)
    && Number.isSafeInteger(item.versions) && item.versions >= 0 && cleanupRevision(item.revision)
    && Number.isSafeInteger(item.cleanupRevision) && item.cleanupRevision >= 0 && validDataCaseTime(item.at),
});
const fail = () => { throw Object.assign(new Error("PC 마감 정리의 범위·정확한 요청을 다시 확인해주세요."), { code: "DAILY_LOCAL_CLEANUP_INVALID" }); };
const count = n => Number.isSafeInteger(n) && n >= 0;
export function validateNativeDailyCleanupRequest(request) {
  const preview = request?.action === `${NATIVE_DAILY_CLEANUP}preview`, status = request?.action === `${NATIVE_DAILY_CLEANUP}status`;
  if (!cleanupExact(request, preview ? ["action","storeId","selection"] : status ? ["action","storeId","selection","operationId"]
    : ["action","storeId","selection","operationId","nativePlan","businessDates","requestHash","confirmed"])
    || ![`${NATIVE_DAILY_CLEANUP}preview`,`${NATIVE_DAILY_CLEANUP}status`,`${NATIVE_DAILY_CLEANUP}execute`].includes(request.action) || !closeIdValid(request.storeId)) fail();
  const s = request.selection;
  if (!cleanupExact(s, ["organizationId","centralStoreId","binding","target","fromMonth","toMonth","anchorDate","policyHash"])
    || !directoryId(s.organizationId) || !directoryId(s.centralStoreId)
    || !cleanupExact(s.binding,["organizationId","accountId","authorizationVersion","destinationId"])
    || s.binding.organizationId !== s.organizationId || !directoryId(s.binding.accountId) || !cleanupRevision(s.binding.authorizationVersion) || !documentHashValid(s.binding.destinationId)
    || !cleanupExact(s.target,["localStoreId","staffId","accountId","linkRevision","accountRevision","authorizationVersion"])
    || s.target.localStoreId !== request.storeId || !closeIdValid(s.target.staffId) || !directoryId(s.target.accountId)
    || ![s.target.linkRevision,s.target.accountRevision,s.target.authorizationVersion].every(cleanupRevision)
    || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(s.fromMonth) || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(s.toMonth)
    || s.fromMonth > s.toMonth || !businessDateValid(s.anchorDate) || !documentHashValid(s.policyHash)) fail();
  if (!preview && !validDataCaseId(request.operationId)) fail();
  if (!preview && !status && (request.confirmed !== true || !documentHashValid(request.requestHash) || !Array.isArray(request.businessDates)
    || !request.businessDates.length || request.businessDates.length > 100 || request.businessDates.some(d => !businessDateValid(d) || d.slice(0,7) < s.fromMonth || d.slice(0,7) > s.toMonth)
    || new Set(request.businessDates).size !== request.businessDates.length)) fail();
  if (!preview && !status) validateNativeDailyCleanupPlan(request.nativePlan, request.storeId); return request;
}
export function validateNativeDailyCleanupPlan(plan, storeId) {
  if (!cleanupExact(plan, ["schema","storeId","units","unverified","hash"]) || plan.schema !== "BC-NATIVE-DAILY-CLEANUP-PLAN-1" || plan.storeId !== storeId
    || !Array.isArray(plan.units) || !count(plan.unverified) || !documentHashValid(plan.hash)) fail();
  for (const unit of plan.units) if (!cleanupExact(unit, ["businessDate","sourceHash","copies","approvals","revision","at","eligible"])
    || !businessDateValid(unit.businessDate) || !documentHashValid(unit.sourceHash) || ![unit.copies,unit.approvals].every(count)
    || !cleanupRevision(unit.revision) || !validDataCaseTime(unit.at) || typeof unit.eligible !== "boolean") fail();
  if (new Set(plan.units.map(u => u.businessDate)).size !== plan.units.length || plan.units.some((u,i)=>i>0&&u.businessDate<=plan.units[i-1].businessDate)) fail(); return plan;
}
export function dailyLocalTargetPresent(row, target) {
  const close = row.retainedView ?? row.close;
  if (close?.snapshot.staff.some(person => person.staffId === target.staffId) || close?.confirmedBy && [target.staffId,target.accountId].includes(close.confirmedBy.accountId)) return true;
  if (dailyCloseBasisFingerprintValid(row.sourceBasis)) return false;
  try { return JSON.parse(row.sourceBasis).sales?.some(s => [s.responsibleStaffId,s.salesStaffId].includes(target.staffId)) ?? false; }
  catch { fail(); }
}
export const dailyLocalFenceId = (storeId,date) => `daily-local-cleanup-fence:${JSON.stringify([storeId,date])}`;
