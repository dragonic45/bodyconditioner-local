import { createEmployeeCentralCleanupStorage } from "./employeeCentralCleanupDb.js";
import { dailyCloseCleanupContract, validateDailyCloseCleanupVerification } from "../domain/employeeDailyCloseCleanup.js";
import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { validDataCaseId, dataCaseFail } from "../domain/employeeDataCases.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

export const { load: loadEmployeeDailyCloseCleanup, prepare: prepareEmployeeDailyCloseCleanup,
  execute: executeEmployeeDailyCloseCleanup, confirm: confirmEmployeeDailyCloseCleanup } = createEmployeeCentralCleanupStorage(
  dailyCloseCleanupContract, { validateVerification: validateDailyCloseCleanupVerification });

// Case editing is a LOCAL workflow. Protect pending requests from every old
// connection/manager without requiring a central login or exposing their plans.
export async function hasPendingEmployeeDailyCloseCleanup(db, caseId, context) {
  const actor = assertSettlementActor(context); context.assertCurrent?.();
  if (!validDataCaseId(caseId) || !db) dataCaseFail("매장 PC의 요청 저장소를 확인해주세요.");
  const tx = db.transaction([S.businessOperations], "readonly"), done = transactionDone(tx); done.catch(() => {});
  try {
    const rows = await requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(actor.storeId));
    const pending = rows.some(row => [dailyCloseCleanupContract.rowKind,"employee-daily-local-cleanup"].includes(row.kind) && row.caseId === caseId && row.state === "pending");
    context.assertCurrent?.(); await done; context.assertCurrent?.(); return pending;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
