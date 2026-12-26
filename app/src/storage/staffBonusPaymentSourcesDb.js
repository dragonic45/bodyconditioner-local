import { STORE_NAMES as S } from "../domain/clinic.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { buildStaffPaymentReference, validateStaffPaymentHistory } from "../domain/staffPaymentRecords.js";
import { settlementCleanupKey } from "../domain/employeeRetention.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { STAFF_BONUS_PAYMENT_SOURCES_SCHEMA, STAFF_BONUS_PAYMENT_LOOKUP_MEANING, staffBonusPaymentFail as fail,
  validateStaffBonusPaymentQuery, staffBonusPaymentMonths, staffBonusPaymentEqual as same,
  projectStaffBonusPayment, sumSelectedStaffBonusPayments } from "../domain/staffBonusPaymentSources.js";

const stores = [S.businessOperations, S.staffMembers];

// The writer uses this same synchronous projection inside its readwrite
// transaction. Whole source rows stay in runtime evidence, never a receipt.
export function collectStaffBonusPaymentSources(rows, staff, actor, input) {
    const query = validateStaffBonusPaymentQuery(input);
    const member = staff.find(row => row.id === query.staffId && row.storeId === actor.storeId);
    if (!member) fail("BONUS_PAYMENT_STAFF_MISSING", "현재 매장의 직원 연결을 확인할 수 없습니다.");
    const byId = new Map(rows.map(row => [row.id, row])), byMonth = new Map();
    for (const row of rows.filter(row => row.kind === "staff-payment-record" && row.storeId === actor.storeId
      && row.staffId === query.staffId && row.month >= query.fromMonth && row.month <= query.toMonth)) {
      if (!byMonth.has(row.month)) byMonth.set(row.month, []);
      byMonth.get(row.month).push(row);
    }
    const months = [], records = [], evidence = [];
    for (const month of staffBonusPaymentMonths(query.fromMonth, query.toMonth)) {
      const marker = byId.get(settlementCleanupKey(actor.storeId, query.staffId, month));
      if (marker) {
        months.push({ month, state: "cleaned", historyCount: null, recordCount: null, eligibleCount: null });
        evidence.push({ month, marker }); continue;
      }
      const history = (byMonth.get(month) ?? []).sort((a, b) => a.expectedVersion - b.expectedVersion);
      if (!history.length) {
        months.push({ month, state: "missing", historyCount: null, recordCount: null, eligibleCount: null }); continue;
      }
      const latest = validateStaffPaymentHistory(history), originals = new Map();
      for (const row of history) {
        const sheet = byId.get(row.reference.settlementId);
        if (!sheet || !same(buildStaffPaymentReference(sheet), row.reference))
          fail("BONUS_PAYMENT_REFERENCE_CHANGED", "실제 지급 기록이 참조한 확정 정산표의 원문을 확인할 수 없습니다.");
        originals.set(sheet.id, sheet);
      }
      const values = [...latest.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
        .map(row => projectStaffBonusPayment(row, query.paidThrough, originals.get(row.reference.settlementId)));
      months.push({ month, state: "available", historyCount: history.length, recordCount: values.length,
        eligibleCount: values.filter(row => row.eligibility === "eligible").length });
      records.push(...values);
      evidence.push({ month, history, originals: [...originals.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) });
    }
    const body = { schema: STAFF_BONUS_PAYMENT_SOURCES_SCHEMA, status: "candidate", storeId: actor.storeId, staffId: query.staffId,
      staffName: member.displayName || member.name || "이름 미등록",
      selection: { fromMonth: query.fromMonth, toMonth: query.toMonth, paidThrough: query.paidThrough,
        meaning: STAFF_BONUS_PAYMENT_LOOKUP_MEANING }, months, records };
    return { body, evidence };
}

export async function loadStaffBonusPaymentSources(db, input, context) {
  const actor = assertSettlementActor(context), query = validateStaffBonusPaymentQuery(input);
  const current = () => {
    const fresh = assertSettlementActor(context);
    if (fresh.id !== actor.id || fresh.storeId !== actor.storeId || fresh.role !== actor.role)
      fail("BONUS_PAYMENT_SESSION_CHANGED", "현재 매장관리자와 직원 연결로 지급 후보를 다시 읽어주세요.");
  };
  if (!db) fail("BONUS_PAYMENT_STORAGE_WAIT", "PC 저장소가 준비된 뒤 실제 지급 기록을 확인해주세요.");
  const tx = db.transaction(stores, "readonly"), done = transactionDone(tx); done.catch(() => {});
  let body, evidence;
  try {
    const [rows, localStaff] = await Promise.all(stores.map(name => requestToPromise(tx.objectStore(name).getAll())));
    current();
    ({ body, evidence } = collectStaffBonusPaymentSources(rows, context.staffMembers ?? localStaff, actor, query));
    current(); await done; current();
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
  // The digest binds the exact locally read histories and referenced originals;
  // it is not authorization or proof that these amounts are statutory S/C/N.
  const sourceHash = await documentHash({ body, evidence }); current();
  return { ...body, sourceHash };
}

// `prepared` is the candidate returned by sumSelectedStaffBonusPayments. This
// read-only check gives the next caller current source/selection evidence. It
// does not apply taxes, lock later writes, establish wages or certify coverage.
export async function assertStaffBonusPaymentSourcesCurrent(db, prepared, context) {
  assertSettlementActor(context);
  if (!prepared?.selection || !Array.isArray(prepared.recordIds) || !prepared.sourceHash)
    fail("BONUS_PAYMENT_SOURCE_INVALID", "명시 선택한 실제 지급 후보를 다시 준비해주세요.");
  const sources = await loadStaffBonusPaymentSources(db, { staffId: prepared.staffId, ...prepared.selection }, context);
  if (sources.storeId !== prepared.storeId || sources.sourceHash !== prepared.sourceHash)
    fail("BONUS_PAYMENT_STALE", "지급 기록·정정·취소 또는 정리 상태가 바뀌었습니다. 현재 후보를 다시 선택해주세요.");
  const current = sumSelectedStaffBonusPayments(sources, { recordIds: prepared.recordIds });
  if (!same(current, prepared)) fail("BONUS_PAYMENT_STALE", "선택한 실제 기록과 합계 후보가 달라졌습니다. 다시 확인해주세요.");
  assertSettlementActor(context); return current;
}
