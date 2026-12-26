import { STORE_NAMES as S } from "../domain/clinic.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { assertSettlementActor, settlementId } from "../domain/staffSettlement.js";
import { settlementCleanupKey } from "../domain/employeeRetention.js";
import { assertBusinessWorkEntitlement } from "./businessWorkEntitlementGate.js";
import { STAFF_PAYMENT_SCHEMA, staffPaymentFail as fail, staffPaymentRecordId, buildStaffPaymentReference,
  buildStaffPaymentInsuranceReference,
  validateStaffPaymentReference, validateStaffPaymentFacts, validateStaffPaymentRecord, validateStaffPaymentHistory,
  staffPaymentNeedsReason, staffPaymentPaidFactsMatch } from "../domain/staffPaymentRecords.js";

const equal = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const stores = [S.businessOperations, S.staffMembers];

async function run(db, mode, context, work) {
  const actor = assertSettlementActor(context);
  const current = () => {
    const fresh = assertSettlementActor(context);
    if (fresh.id !== actor.id || fresh.storeId !== actor.storeId || fresh.role !== actor.role)
      fail("STAFF_PAYMENT_SESSION_CHANGED", "로그인 직원이나 매장이 바뀌었습니다. 현재 권한으로 다시 확인해주세요.");
  };
  if (!db) fail("STAFF_PAYMENT_STORAGE_WAIT", "PC 저장소가 준비된 뒤 다시 시도해주세요.");
  const tx = db.transaction(stores, mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx, actor, current); current(); await done; current(); return result; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}

async function read(tx, context, current) {
  const [rows, staff] = await Promise.all(stores.map(name => requestToPromise(tx.objectStore(name).getAll())));
  current(); return { rows, staff: context.staffMembers ?? staff };
}
function assertNotCleaned(rows, reference) {
  if (rows.some(row => row.id === settlementCleanupKey(reference.storeId, reference.staffId, reference.month)))
    fail("STAFF_PAYMENT_CLEANED", "정리한 직원·월의 지급자료입니다. 이전 창이나 같은 저장 요청으로 다시 만들지 않습니다.");
}
export function referenceState(sources, settlementId, actor, submitted = null) {
  if (submitted) { validateStaffPaymentReference(submitted); assertNotCleaned(sources.rows, submitted); }
  const sheet = sources.rows.find(row => row.id === settlementId);
  if (!sheet) {
    const previous = sources.rows.find(row => row.kind === "staff-payment-record" && row.reference?.settlementId === settlementId && row.storeId === actor.storeId);
    if (previous) assertNotCleaned(sources.rows, previous.reference);
    fail("STAFF_PAYMENT_REFERENCE_MISSING", "참고할 확정 정산표가 없습니다. 정산표와 정리 이력을 확인해주세요.");
  }
  if (sheet.storeId !== actor.storeId) fail("STAFF_PAYMENT_SCOPE_INVALID", "현재 매장의 확정 정산표를 선택해주세요.");
  const reference = buildStaffPaymentReference(sheet); assertNotCleaned(sources.rows, reference);
  if (!sources.staff.some(row => row.id === reference.staffId && row.storeId === actor.storeId))
    fail("STAFF_PAYMENT_STAFF_MISSING", "현재 매장의 직원 연결을 확인할 수 없습니다.");
  if (submitted && !equal(submitted, reference)) fail("STAFF_PAYMENT_REFERENCE_CHANGED", "참고 확정표가 달라졌습니다. 원문을 다시 확인해주세요.");
  const records = sources.rows.filter(row => row.kind === "staff-payment-record" && row.storeId === actor.storeId
    && row.staffId === reference.staffId && row.month === reference.month).sort((a, b) => a.expectedVersion - b.expectedVersion);
  const latest = validateStaffPaymentHistory(records);
  for (const row of records) {
    const original = sources.rows.find(item => item.id === row.reference.settlementId);
    if (!original || !equal(buildStaffPaymentReference(original), row.reference))
      fail("STAFF_PAYMENT_REFERENCE_CHANGED", "지급 기록이 참조한 확정 정산표를 확인할 수 없습니다.");
  }
  return { reference, records, version: records.length, latest };
}

export function loadStaffPaymentRecords(db, { settlementId } = {}, context) {
  return run(db, "readonly", context, async (tx, actor, current) => {
    if (typeof settlementId !== "string" || !settlementId.trim() || settlementId.length > 1024)
      fail("STAFF_PAYMENT_REFERENCE_INVALID", "확정 정산표를 선택해주세요.");
    const sources = await read(tx, context, current), state = referenceState(sources, settlementId, actor);
    return { reference: state.reference, records: state.records, version: state.version,
      insuranceReference: buildStaffPaymentInsuranceReference(sources.rows.find(row => row.id === settlementId)) };
  });
}

export function saveStaffPaymentRecord(db, input, context, { now = new Date().toISOString() } = {}) {
  return run(db, "readwrite", context, async (tx, actor, current) => {
    settlementId(input?.intentId);
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0)
      fail("STAFF_PAYMENT_STALE", "최신 지급 기록을 확인한 뒤 저장해주세요.");
    const action = input.action ?? "record", correctsId = input.correctsId ?? null;
    if (!["record", "void"].includes(action) || action === "void" && !correctsId
      || correctsId !== null && (typeof correctsId !== "string" || !correctsId.trim() || correctsId.length > 1024))
      fail("STAFF_PAYMENT_CORRECTION_INVALID", "정정·취소할 실제 지급 기록의 최신본을 선택해주세요.");
    validateStaffPaymentReference(input.reference);
    const sources = await read(tx, context, current), state = referenceState(sources, input.reference.settlementId, actor, input.reference);
    const facts = validateStaffPaymentFacts(input.facts, { now,
      requireReason: !!correctsId || action === "void" || staffPaymentNeedsReason(state.reference, input.facts ?? {}) });
    const id = staffPaymentRecordId(actor.storeId, input.intentId), status = action === "void" ? "voided" : "recorded";
    const existing = sources.rows.find(row => row.id === id);
    if (existing) {
      validateStaffPaymentRecord(existing);
      if (existing.recordedBy !== actor.id || existing.previousId !== correctsId
        || existing.status !== status || !equal(existing.reference, state.reference) || !equal(existing.facts, facts))
        fail("STAFF_PAYMENT_INTENT_REUSED", "같은 저장 요청에 다른 지급 사실이 들어 있습니다. 원래 기록은 그대로 보존합니다.");
      current(); return existing;
    }
    if (input.expectedVersion !== state.version) fail("STAFF_PAYMENT_STALE", "다른 창에서 지급 기록을 저장했습니다. 최신 기록을 확인한 뒤 다시 저장해주세요.");
    const previous = correctsId ? state.records.find(row => row.id === correctsId) : null;
    if (correctsId && (!previous || state.latest.get(previous.paymentId)?.id !== previous.id))
      fail("STAFF_PAYMENT_STALE", "정정·취소 대상이 현재 직원·월의 최신 지급 기록인지 다시 확인해주세요.");
    if (previous && !equal(previous.reference, state.reference))
      fail("STAFF_PAYMENT_CORRECTION_INVALID", "정정·취소는 원래 지급 건이 참고한 확정 정산표를 유지합니다.");
    if (previous && action === "void" && !staffPaymentPaidFactsMatch(previous.facts, facts))
      fail("STAFF_PAYMENT_CORRECTION_INVALID", "취소는 원래 지급일·금액·보험별 공제 내역을 유지하고 취소 사유만 새로 기록합니다.");
    assertBusinessWorkEntitlement(context, "staff-payment-record", actor);
    const recordedAt = new Date(now).toISOString();
    const row = { schema: STAFF_PAYMENT_SCHEMA, id, kind: "staff-payment-record", storeId: actor.storeId,
      staffId: state.reference.staffId, month: state.reference.month, intentId: input.intentId, expectedVersion: input.expectedVersion,
      reference: structuredClone(state.reference), facts, paymentId: previous?.paymentId ?? id,
      revision: (previous?.revision ?? 0) + 1, previousId: previous?.id ?? null, status, recordedBy: actor.id, recordedAt };
    validateStaffPaymentRecord(row); current(); tx.objectStore(S.businessOperations).add(row);
    // This local immutable row is never enqueued, sent to the HQ, or used to
    // rewrite the confirmed_not_paid settlement snapshot.
    return row;
  });
}
