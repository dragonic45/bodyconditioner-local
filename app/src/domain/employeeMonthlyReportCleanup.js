import { createEmployeeCleanupContract, cleanupExact, cleanupRevision, cleanupOpaque } from "./employeeCleanupContract.js";
import { documentHash, documentHashValid } from "./headquartersDocuments.js";
import { validDataCaseTime } from "./employeeDataCases.js";
import { validateMonthlyReport } from "./monthlyReport.js";
export const MONTHLY_REPORT_CLEANUP = "employeeData.monthlyReportCleanup.";
export const RETAINED_MONTHLY_REPORT_SCHEMA = "BC-HQ-MONTHLY-RETAINED-1";
export const RETAINED_MONTHLY_DATA_SCHEMA = "BC-HQ-AGGREGATE-RETAINED-1";
const month = v => typeof v === "string" && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(v);
const fail = () => { throw Object.assign(new Error("월별 보고 정리본의 범위·원본 참조·검증값을 확인해주세요."), { code: "MONTHLY_REPORT_RETAINED_INVALID" }); };
export const monthlyCleanupItemValid = item => cleanupExact(item, ["month", "sourceHash", "reports", "cleanupRevision", "at"])
  && month(item.month) && documentHashValid(item.sourceHash) && cleanupRevision(item.reports) && Number.isSafeInteger(item.cleanupRevision) && item.cleanupRevision >= 0 && validDataCaseTime(item.at);
export const monthlyReportCleanupContract = createEmployeeCleanupContract({ prefix: MONTHLY_REPORT_CLEANUP, schema: "BC-EMPLOYEE-MONTHLY-CLEANUP-1",
  policyGroup: "monthly_report", rowKind: "employee-monthly-report-cleanup", caseGroup: "performance", errorPrefix: "MONTHLY_REPORT_CLEANUP", label: "월별 보고의 개인 연결",
  itemKey: item => item.month, validateItem: monthlyCleanupItemValid });
export const { validateRequest: validateMonthlyReportCleanupRequest, validatePlan: validateMonthlyReportCleanupPlan,
  validateResult: validateMonthlyReportCleanupResult } = monthlyReportCleanupContract;
export const monthlyReportData = row => row?.retainedView?.report ?? row?.report;
export const monthlyReportCleanupRevision = row => row?.retainedView?.cleanupRevision ?? 0;
export function validateRetainedMonthlyReport(view) {
  const ref = view?.originalRef;
  if (!cleanupExact(view, ["schema", "storeId", "month", "cleanupRevision", "originalRef", "report", "hash"])
    || view.schema !== RETAINED_MONTHLY_REPORT_SCHEMA || !cleanupOpaque(view.storeId) || !month(view.month) || !cleanupRevision(view.cleanupRevision)
    || !cleanupExact(ref, ["id", "hash", "generatedAt", "receivedAt"]) || !cleanupOpaque(ref.id) || !documentHashValid(ref.hash)
    || !Number.isFinite(Date.parse(ref.generatedAt)) || !Number.isFinite(Date.parse(ref.receivedAt)) || !documentHashValid(view.hash)
    || view.report?.schema !== RETAINED_MONTHLY_DATA_SCHEMA || view.report.storeId !== view.storeId || view.report.month !== view.month || view.report.generatedAt !== ref.generatedAt) fail();
  validateMonthlyReport({ ...view.report, schema: "BC-HQ-AGGREGATE-1" }); return view;
}
export async function validateRetainedMonthlyReportHash(view) {
  validateRetainedMonthlyReport(view); const { hash, ...body } = view; if (await documentHash(body) !== hash) fail(); return view;
}
export function retainedMonthlyReportBody(row, cleanupRevision, targets) {
  const old = row.retainedView, data = old?.report ?? validateMonthlyReport(row.report);
  const originalRef = old?.originalRef ?? { id: row.id, hash: row.hash, generatedAt: data.generatedAt, receivedAt: row.receivedAt };
  return { schema: RETAINED_MONTHLY_REPORT_SCHEMA, storeId: data.storeId, month: data.month, cleanupRevision,
    originalRef: structuredClone(originalRef), report: { ...structuredClone(data), schema: RETAINED_MONTHLY_DATA_SCHEMA,
      staff: data.staff.filter(person => !targets.some(target => person.staffId === target.staffId)).map(person => structuredClone(person)) } };
}
