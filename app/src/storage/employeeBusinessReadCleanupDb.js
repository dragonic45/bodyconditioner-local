import { createEmployeeCentralCleanupStorage } from "./employeeCentralCleanupDb.js";
import { businessReadCleanupContract, validateBusinessReadCleanupVerification } from "../domain/employeeBusinessReadCleanup.js";
import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { validDataCaseId, dataCaseFail } from "../domain/employeeDataCases.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

export const { load: loadEmployeeBusinessReadCleanup, prepare: prepareEmployeeBusinessReadCleanup,
  execute: executeEmployeeBusinessReadCleanup, confirm: confirmEmployeeBusinessReadCleanup } = createEmployeeCentralCleanupStorage(
  businessReadCleanupContract, { validateVerification: validateBusinessReadCleanupVerification });

export async function hasPendingEmployeeBusinessReadCleanup(db, caseId, context) {
  const actor = assertSettlementActor(context); context.assertCurrent?.();
  if (!validDataCaseId(caseId) || !db) dataCaseFail("매장 PC의 요청 저장소를 확인해주세요.");
  const tx = db.transaction(S.businessOperations, "readonly"), done = transactionDone(tx); done.catch(() => {});
  const rows = await requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(actor.storeId));
  await done; context.assertCurrent?.();
  return rows.some(row => row.kind === businessReadCleanupContract.rowKind && row.caseId === caseId && row.state === "pending");
}
