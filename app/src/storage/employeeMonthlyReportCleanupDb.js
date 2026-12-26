import { createEmployeeCentralCleanupStorage } from "./employeeCentralCleanupDb.js";
import { monthlyReportCleanupContract } from "../domain/employeeMonthlyReportCleanup.js";
import { validateDailyCloseCleanupVerification } from "../domain/employeeDailyCloseCleanup.js";
import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { validDataCaseId, dataCaseFail } from "../domain/employeeDataCases.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

export const { load: loadEmployeeMonthlyReportCleanup, prepare: prepareEmployeeMonthlyReportCleanup,
  execute: executeEmployeeMonthlyReportCleanup, confirm: confirmEmployeeMonthlyReportCleanup } = createEmployeeCentralCleanupStorage(
  monthlyReportCleanupContract, { validateVerification: validateDailyCloseCleanupVerification, pendingKinds: [monthlyReportCleanupContract.rowKind, "employee-monthly-copies-cleanup"] });

export async function hasPendingEmployeeMonthlyCleanup(db, caseId, context) {
  const actor = assertSettlementActor(context); context.assertCurrent?.();
  if (!validDataCaseId(caseId) || !db) dataCaseFail("매장 PC의 요청 저장소를 확인해주세요.");
  const tx = db.transaction(S.businessOperations, "readonly"), done = transactionDone(tx);
  const rows = await requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(actor.storeId)); await done; context.assertCurrent?.();
  return rows.some(row => [monthlyReportCleanupContract.rowKind, "employee-monthly-copies-cleanup"].includes(row.kind) && row.caseId === caseId && row.state === "pending");
}
