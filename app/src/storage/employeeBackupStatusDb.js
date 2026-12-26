import { isStoreManagerActor } from "../domain/masterStoreAccess.js";
import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { businessBinding, businessRowVisible, requireBusinessRow, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { validDataCaseId, dataCaseFail as fail } from "../domain/employeeDataCases.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { EMPLOYEE_BACKUP_STATUS_ACTIONS, validateEmployeeBackupStatusRequest, validateEmployeeBackupStatus } from "../domain/employeeBackupStatus.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

const sources = { "employee-notice-cleanup": "notice", "employee-activity-cleanup": "activity", "employee-account-cleanup": "account",
  "employee-daily-close-cleanup": "daily", "employee-monthly-report-cleanup": "monthly", "employee-business-read-cleanup": "readAudit" };
function access(context) {
  const actor = assertSettlementActor(context), central = context.centralBusiness;
  context.assertCurrent?.();
  if (!businessBinding(context) || !isStoreManagerActor(actor) || central?.role !== "director" || !central.storeIds.includes(central.storeId))
    fail("이 매장의 중앙 관리자 계정으로 연결해주세요.");
  return actor;
}
async function records(db, caseId, context) {
  const actor = access(context);
  if (!db || !validDataCaseId(caseId)) fail("직원자료 접수를 선택해주세요.");
  const tx = db.transaction([S.businessOperations], "readonly"), done = transactionDone(tx); done.catch(() => {});
  try {
    const store = tx.objectStore(S.businessOperations), row = (await requestToPromise(store.get(`employee-data-case:${JSON.stringify([actor.storeId, caseId])}`)))?.value;
    if (!row || row.id !== caseId || row.storeId !== actor.storeId || !["erasure", "retention"].includes(row.requestKind)) fail("중앙 정리에 연결된 접수를 선택해주세요.");
    const entries = (await requestToPromise(store.index("storeId").getAll(actor.storeId)))
      .filter(entry => Object.hasOwn(sources, entry.kind) && entry.caseId === caseId && businessRowVisible(entry, context));
    for (const entry of entries) {
      requireBusinessRow(entry, context);
      if (entry.request.localStoreId !== actor.storeId || entry.request.staffId !== row.staffId || entry.request.storeId !== context.centralBusiness.storeId
        || !validDataCaseId(entry.request.operationId)) fail("접수와 중앙 정리 작업의 연결을 확인할 수 없습니다.");
    }
    context.assertCurrent?.(); await done; context.assertCurrent?.(); return { row, entries };
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
const job = entry => ({ id: entry.id, source: sources[entry.kind], operationId: entry.request.operationId, state: entry.state,
  fromMonth: entry.result?.fromMonth ?? entry.request.plan?.fromMonth ?? null, toMonth: entry.result?.toMonth ?? entry.request.plan?.toMonth ?? null,
  executedAt: entry.result?.at ?? null, removed: entry.result?.removed ?? null });
export async function loadEmployeeBackupJobs(db, caseId, context) {
  const { entries } = await records(db, caseId, context); return entries.map(job).sort((a, b) => a.operationId.localeCompare(b.operationId));
}
export async function readEmployeeBackupJobStatus(db, input, context, exchange) {
  const { row, entries } = await records(db, input.caseId, context), entry = entries.find(entry => entry.id === input.jobId);
  if (!entry) fail("이 접수에 저장된 중앙 정리 작업을 선택해주세요.");
  // Confirmed local records intentionally retain the status request instead of
  // an old plaintext plan. Their original RESULT hash binds this read; pending
  // entries still have the exact EXECUTE body and use its request hash.
  const request = validateEmployeeBackupStatusRequest({ action: EMPLOYEE_BACKUP_STATUS_ACTIONS[sources[entry.kind]],
    storeId: entry.request.storeId, localStoreId: entry.request.localStoreId, staffId: entry.request.staffId, operationId: entry.request.operationId,
    requestHash: entry.request.action.endsWith(".execute") ? await documentHash(entry.request) : null,
    resultHash: entry.result?.hash ?? null, observationId: input.observationId ?? null });
  const before = await documentHash(entry); context.assertCurrent?.();
  const response = await exchange(request); context.assertCurrent?.();
  const scope = validateBusinessScope(response?.scope, context, request.storeId);
  if (scope.sourceStoreId !== row.storeId) fail("본사와 매장 자료의 연결이 바뀌었습니다.");
  const status = validateEmployeeBackupStatus(response.status, request);
  const current = await records(db, input.caseId, context), latest = current.entries.find(item => item.id === entry.id);
  if (current.row.id !== row.id || current.row.staffId !== row.staffId || !latest || await documentHash(latest) !== before) fail("저장된 중앙 정리 작업이 바뀌었습니다. 다시 확인해주세요.");
  context.assertCurrent?.(); return status;
}
