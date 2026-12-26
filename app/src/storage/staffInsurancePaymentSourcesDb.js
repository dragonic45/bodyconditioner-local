import { STORE_NAMES as S } from "../domain/clinic.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { documentHash, documentHashValid } from "../domain/headquartersDocuments.js";
import { STAFF_INSURANCE_PAYMENT_SOURCES_SCHEMA, collectStaffInsurancePaymentSources, validateStaffInsurancePaymentQuery,
  staffInsurancePaymentEqual as same, staffInsurancePaymentFail as fail } from "../domain/staffInsurancePaymentSources.js";

const stores = [S.businessOperations, S.staffMembers];

export async function loadStaffInsurancePaymentSources(db, input, context) {
  const actor = assertSettlementActor(context), query = validateStaffInsurancePaymentQuery(input);
  const current = () => {
    const fresh = assertSettlementActor(context);
    if (fresh.id !== actor.id || fresh.storeId !== actor.storeId || fresh.role !== actor.role)
      fail("INSURANCE_PAYMENT_SESSION_CHANGED", "현재 매장관리자와 직원 연결로 보험 공제 자료를 다시 읽어주세요.");
  };
  if (!db) fail("INSURANCE_PAYMENT_STORAGE_WAIT", "PC 저장소가 준비된 뒤 실제 공제 기록을 확인해주세요.");
  const tx = db.transaction(stores, "readonly"), done = transactionDone(tx); done.catch(() => {});
  let body, evidence;
  try {
    const [rows, localStaff] = await Promise.all(stores.map(name => requestToPromise(tx.objectStore(name).getAll())));
    current();
    ({ body, evidence } = collectStaffInsurancePaymentSources(rows, context.staffMembers ?? localStaff, actor, query));
    current(); await done; current();
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
  // Hashing starts after the readonly transaction has completed. Whole original
  // rows are not projected, and this digest is neither authority nor a write lock.
  const sourceHash = await documentHash({ body, evidence }); current();
  return { ...body, sourceHash };
}

// Reread at use time: edits, new payments, voids, original-reference changes and
// cleanup invalidate the old subtotal. A later settlement write still needs its
// own current authorization and source comparison in that write transaction.
export async function assertStaffInsurancePaymentSourcesCurrent(db, prepared, context) {
  assertSettlementActor(context);
  if (!prepared || prepared.schema !== STAFF_INSURANCE_PAYMENT_SOURCES_SCHEMA || prepared.status !== "candidate"
    || !documentHashValid(prepared.sourceHash) || !prepared.selection)
    fail("INSURANCE_PAYMENT_SOURCE_INVALID", "현재 직원의 실제 보험 공제 자료를 다시 읽어주세요.");
  const current = await loadStaffInsurancePaymentSources(db, { staffId: prepared.staffId,
    coverageMonth: prepared.selection.coverageMonth, paidThrough: prepared.selection.paidThrough }, context);
  if (current.storeId !== prepared.storeId || current.sourceHash !== prepared.sourceHash || !same(current, prepared))
    fail("INSURANCE_PAYMENT_STALE", "지급·보험 내역·정정·취소·정리 상태 또는 확인 소계가 바뀌었습니다. 다시 읽어주세요.");
  assertSettlementActor(context); return current;
}
