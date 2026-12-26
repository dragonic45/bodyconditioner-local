import { STORE_NAMES as S } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { dataCaseFail as fail, validDataCaseId, validDataCaseTime } from "../domain/employeeDataCases.js";
import { buildEmployeeDataAccess, employeeDataAccessText, withEmployeeNoticeAccess, withEmployeeBusinessReadAccess } from "../domain/employeeDataAccess.js";
import { collectEmployeeNoticeAccess } from "./employeeNoticeAccessDb.js";
import { collectEmployeeBusinessReadAccess } from "./employeeBusinessReadAccessDb.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

const stores = [S.businessOperations, S.staffMembers, S.salesLedgerEntries, S.visits, S.careRecords];
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
async function transaction(db, context, mode, work) {
  const actor = assertSettlementActor(context); context.assertCurrent?.();
  if (!db) fail("PC 저장소가 준비된 뒤 다시 확인해주세요.");
  const tx = db.transaction(stores, mode), done = transactionDone(tx); done.catch(() => {});
  try {
    const values = await Promise.all(stores.map(name => requestToPromise(tx.objectStore(name).getAll())));
    const [operations, localStaff, sales, visits, careRecords] = values;
    const sources = { actor, operations, sales, visits, careRecords, staff: context.staffMembers ?? localStaff };
    const result = work(tx.objectStore(S.businessOperations), sources);
    context.assertCurrent?.(); await done; context.assertCurrent?.(); return result;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
function read(sources, input) {
  const row = sources.operations.find(row => row.kind === "employee-data-case" && row.storeId === sources.actor.storeId && row.value?.id === input.id);
  if (!validDataCaseId(input.id) || !row || row.value.revision !== input.expectedRevision) fail("열람 요청이 바뀌었습니다. 최신 접수·검토 내용을 확인해주세요.", "DATA_CASE_STALE");
  return buildEmployeeDataAccess({ ...sources, request: row.value }, input.selection);
}
export async function prepareEmployeeDataAccess(db, input, context, exchange) {
  let document = await transaction(db, context, "readonly", (_, sources) => read(sources, input));
  const centralNotices = input.includeCentralNotices === true ? await collectEmployeeNoticeAccess(document, context, exchange) : null;
  const centralBusinessReads = input.includeCentralBusinessReads === true ? await collectEmployeeBusinessReadAccess(document, context, exchange) : null;
  if (centralNotices || centralBusinessReads) {
    const current = await transaction(db, context, "readonly", (_, sources) => read(sources, input));
    if (!same(current, document)) fail("조회 중 접수·직원·PC 자료가 바뀌었습니다. 다시 준비해주세요.", "DATA_ACCESS_STALE");
    if (centralNotices && centralBusinessReads && (!same(centralNotices.binding, centralBusinessReads.binding)
      || !same(centralNotices.history.target, centralBusinessReads.history.target)))
      fail("중앙 기록 조회 중 직원 또는 로그인 연결이 바뀌었습니다. 다시 준비해주세요.", "DATA_ACCESS_STALE");
    if (centralNotices) document = withEmployeeNoticeAccess(document, centralNotices);
    if (centralBusinessReads) document = withEmployeeBusinessReadAccess(document, centralBusinessReads);
  }
  const hash = await documentHash(document); context.assertCurrent?.();
  return { document, hash };
}
export async function issueEmployeeDataAccess(db, input, context, { now = new Date().toISOString(), exchange } = {}) {
  assertSettlementActor(context); context.assertCurrent?.();
  if (!validDataCaseId(input.operationId) || !validDataCaseTime(now)
    || !input.prepared?.document || await documentHash(input.prepared.document) !== input.prepared.hash) fail("열람본의 대상·범위와 내용을 다시 준비해주세요.");
  context.assertCurrent?.();
  let centralNotices = null, centralBusinessReads = null;
  if (input.prepared.document.centralNotices || input.prepared.document.centralBusinessReads) {
    const supplied = input.prepared.document;
    const fresh = await prepareEmployeeDataAccess(db, { id: supplied.caseId, expectedRevision: supplied.caseRevision,
      selection: supplied.selection, includeCentralNotices: !!supplied.centralNotices, includeCentralBusinessReads: !!supplied.centralBusinessReads }, context, exchange);
    if (!same(fresh.document, supplied)) fail("중앙 기록·연결·PC 자료가 바뀌었습니다. 새 열람본을 검토해주세요.", "DATA_ACCESS_STALE");
    centralNotices = fresh.document.centralNotices;
    centralBusinessReads = fresh.document.centralBusinessReads;
  }
  return transaction(db, context, "readwrite", (store, sources) => {
    const supplied = input.prepared.document;
    let current = read(sources, { id: supplied.caseId, expectedRevision: supplied.caseRevision, selection: supplied.selection });
    if (centralNotices) current = withEmployeeNoticeAccess(current, centralNotices);
    if (centralBusinessReads) current = withEmployeeBusinessReadAccess(current, centralBusinessReads);
    if (!same(current, supplied)) fail("검토 중 직원정보·실적·정산표가 바뀌었습니다. 최신 열람본을 다시 준비해주세요.", "DATA_ACCESS_STALE");
    if (current.sections.every(part => part.status === "not_collected")) fail("선택한 자료는 이 PC에서 수집하지 않았습니다. 해당 보관처에서 먼저 확인해주세요.");
    const id = `employee-data-access-export:${JSON.stringify([sources.actor.storeId, input.operationId])}`;
    const old = sources.operations.find(row => row.id === id);
    if (old && (old.kind !== "employee-data-access-export" || old.actorId !== sources.actor.id || old.caseId !== current.caseId || old.hash !== input.prepared.hash)) fail("같은 파일 준비 요청의 내용이 바뀌었습니다.", "DATA_CASE_ID_REUSED");
    const receipt = old ?? { id, kind: "employee-data-access-export", storeId: sources.actor.storeId, caseId: current.caseId, caseRevision: current.caseRevision,
      actorId: sources.actor.id, at: now, hash: input.prepared.hash, selection: current.selection,
      counts: current.sections.map(part => ({ group: part.group, status: part.status, rows: part.rows.length })), status: "file_prepared_not_delivery" };
    if (!old) store.add(receipt);
    // Audit only metadata, not another copy of payroll or private original text.
    // No syncOutbox/business transport entry and no conclusion mutation.
    return { receipt, text: employeeDataAccessText(current, receipt.at), filename: `바디컨디셔너-직원열람-${receipt.at.slice(0, 10)}-${input.operationId.slice(0, 8)}.txt` };
  });
}
