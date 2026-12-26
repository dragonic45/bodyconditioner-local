import { STORE_NAMES as S } from "../domain/clinic.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { referenceState } from "./staffPaymentRecordsDb.js";
import { buildStaffPayStatement, staffPayStatementEqual as same, staffPayStatementFail as fail } from "../domain/staffPayStatement.js";

const stores = [S.businessOperations, S.staffMembers], issued = new WeakMap();
const validId = value => typeof value === "string" && !!value.trim() && value.length <= 1024 && !/[\u0000-\u001f\u007f]/.test(value);
const actorKey = actor => ({ id: actor.id, storeId: actor.storeId, role: actor.role });

async function capture(db, recordId, context) {
  const actor = assertSettlementActor(context);
  if (!validId(recordId)) fail("PAY_STATEMENT_RECORD_REQUIRED", "최신 실제 지급 기록 한 건을 선택해주세요.");
  if (!db) fail("PAY_STATEMENT_STORAGE_WAIT", "매장 PC 저장소가 준비된 뒤 다시 읽어주세요.");
  const current = () => {
    const fresh = assertSettlementActor(context);
    if (!same(actorKey(fresh), actorKey(actor))) fail("PAY_STATEMENT_SESSION_CHANGED", "현재 매장관리자 권한으로 자료를 다시 준비해주세요.");
  };
  const tx = db.transaction(stores, "readonly"), done = transactionDone(tx); done.catch(() => {});
  let payment, sheet, evidence, source;
  try {
    const [rows, localStaff] = await Promise.all(stores.map(name => requestToPromise(tx.objectStore(name).getAll())));
    current();
    payment = rows.find(row => row.id === recordId && row.kind === "staff-payment-record");
    if (!payment) fail("PAY_STATEMENT_RECORD_REQUIRED", "실제 지급 원기록을 확인할 수 없습니다.");
    if (payment.storeId !== actor.storeId) fail("PAY_STATEMENT_SCOPE_INVALID", "현재 매장의 실제 지급 기록을 선택해주세요.");
    const staff = context.staffMembers ?? localStaff, state = referenceState({ rows, staff }, payment.reference?.settlementId, actor);
    if (state.latest.get(payment.paymentId)?.id !== payment.id)
      fail("PAY_STATEMENT_STALE", "정정된 지급의 최신 원기록을 다시 선택해주세요.");
    if (payment.status !== "recorded") fail("PAY_STATEMENT_PAYMENT_VOIDED", "취소된 지급 기록은 유효한 원자료가 아닙니다.");
    sheet = rows.find(row => row.id === state.reference.settlementId);
    const subject = staff.find(row => row.id === payment.staffId && row.storeId === actor.storeId);
    // Complete rows are local, temporary evidence only. No new issuance row,
    // sync event, actual payment, profile or file is written by this service.
    evidence = structuredClone({ staff: subject, records: state.records,
      sheets: [...new Set(state.records.map(row => row.reference.settlementId))].sort().map(id => rows.find(row => row.id === id)) });
    source = { storeId: actor.storeId, staffId: payment.staffId, settlementMonth: payment.month, recordId: payment.id,
      paymentId: payment.paymentId, paymentRevision: payment.revision, paymentHistoryLength: state.version,
      settlementId: sheet.id, settlementRevision: sheet.revision };
    current(); await done; current();
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
  // IDB is finished before the asynchronous hash. This is a source fingerprint,
  // not authority, tamper-proof storage or a lock spanning later file saving.
  const sourceHash = await documentHash(evidence); current();
  if (context.staffMembers && !same(context.staffMembers.find(row => row.id === source.staffId && row.storeId === actor.storeId), evidence.staff))
    fail("PAY_STATEMENT_STALE", "대상 직원 연결이 달라졌습니다. 다시 준비해주세요.");
  return { payment, sheet, evidence, actor: actorKey(actor), current, source: { ...source, sourceHash } };
}

export async function prepareStaffPayStatement(db, { recordId, facts = {} } = {}, context) {
  const captured = await capture(db, recordId, context), result = { ...buildStaffPayStatement(captured, facts), source: captured.source };
  captured.current();
  issued.set(result, { db, actor: captured.actor, source: structuredClone(captured.source), result: structuredClone(result) });
  return result;
}

export async function assertStaffPayStatementCurrent(db, prepared, context) {
  const actor = actorKey(assertSettlementActor(context)), proof = prepared && issued.get(prepared);
  if (!proof || proof.db !== db || !same(proof.actor, actor))
    fail("PAY_STATEMENT_PREPARATION_REQUIRED", "현재 직원의 명세서 자료를 다시 준비해주세요.");
  if (!same(prepared, proof.result)) fail("PAY_STATEMENT_PREPARATION_CHANGED", "준비한 금액·항목·표시 자료가 바뀌었습니다. 다시 준비해주세요.");
  const current = await capture(db, proof.source.recordId, context);
  if (!same(current.source, proof.source)) fail("PAY_STATEMENT_STALE", "지급·확정표·직원 원자료가 달라졌습니다. 최신 자료를 다시 준비해주세요.");
  current.current(); return prepared;
}
