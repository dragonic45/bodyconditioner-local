import { STORE_NAMES as S } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { businessMonth } from "../domain/businessOperations.js";
import { businessBinding } from "../domain/headquartersBusinessScope.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { validDataCaseId } from "../domain/employeeDataCases.js";
import { retentionDeadline, retentionEqual, settlementCleanupKey, retentionFail as fail } from "../domain/employeeRetention.js";
import { shopDateKey } from "../shopDate.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { readEmployeeRetentionPolicy } from "./employeeRetentionDb.js";
import { staffInsuranceProfileHistory, staffInsuranceProfileIntersects, staffInsuranceProfileMonths,
  retainStaffInsuranceProfile } from "../domain/staffInsuranceProfile.js";

const kinds = new Set(["staff-settlement", "staff-settlement-draft", "staff-payment-record", "staff-insurance-profile"]);
const profile = record => record.kind === "staff-insurance-profile";
const recordTime = record => ["staff-payment-record", "staff-insurance-profile"].includes(record.kind) ? record.recordedAt : record.confirmedAt ?? record.updatedAt;
const recordDescription = record => ({ id: record.id, kind: record.kind, ...(profile(record) ? { effectivePeriods: record.effectivePeriods } : { month: record.month }), revision: record.revision, at: recordTime(record) });
const matches = (record, staffId, from, through) => kinds.has(record.kind) && record.staffId === staffId
  && (profile(record) ? staffInsuranceProfileIntersects(record, from, through) : record.month >= from && record.month <= through);
const resultKey = (storeId, id) => `employee-settlement-cleanup:${JSON.stringify([storeId, id])}`;
async function run(db, context, mode, work) {
  const actor = assertSettlementActor(context); context.assertCurrent?.();
  if (!db) fail("매장 PC 저장소를 준비해주세요.");
  const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx.objectStore(S.businessOperations), actor); context.assertCurrent?.(); await done; context.assertCurrent?.(); return result; }
  catch (e) { try { tx.abort(); } catch {} await done.catch(() => {}); throw e; }
}
async function collect(store, actor, input, now) {
  if (!validDataCaseId(input.caseId) || !Number.isSafeInteger(input.expectedRevision)) fail("검토한 요청을 선택해주세요.");
  businessMonth(input.fromMonth); businessMonth(input.toMonth);
  if (input.fromMonth > input.toMonth || input.toMonth > shopDateKey(now).slice(0, 7)) fail("정리할 정산 월 범위를 확인해주세요.");
  const row = (await requestToPromise(store.get(`employee-data-case:${JSON.stringify([actor.storeId, input.caseId])}`)))?.value;
  if (!row || row.revision !== input.expectedRevision || row.storeId !== actor.storeId || row.state !== "reviewed" || row.review?.decision !== "proceed"
    || !["erasure", "retention"].includes(row.requestKind) || !row.groups.includes("settlement")) fail("해당 직원의 정산자료를 매장관리자가 먼저 검토해주세요.", "EMPLOYEE_CLEANUP_REVIEW_REQUIRED");
  const all = await requestToPromise(store.index("storeId").getAll(actor.storeId));
  staffInsuranceProfileHistory(all, actor.storeId, row.staffId);
  const records = all.filter(r => matches(r, row.staffId, input.fromMonth, input.toMonth)).sort((a, b) => a.id.localeCompare(b.id));
  return { row, records };
}
function validateSelection(input, policy, records, now) {
  if (!policy || policy.terms.status !== "active") fail("본사의 적용 중인 정산자료 보관 기준이 필요합니다. 임의의 기간으로 정리하지 않습니다.");
  if (input.noException !== true || typeof input.anchorEvidence !== "string" || !input.anchorEvidence.trim() || input.anchorEvidence.length > 2000) fail("기준일 근거와 별도 보존 예외가 없는지 확인해주세요.");
  const deadline = retentionDeadline(input.anchorDate, policy.terms.months), today = shopDateKey(now);
  if (deadline >= today) fail(`보관 종료일(${deadline})까지는 이 정리 기능을 실행할 수 없습니다.`, "EMPLOYEE_RETENTION_NOT_DUE");
  if (!records.length) fail("선택한 범위에 정리할 정산표·초안·실제 지급 기록·직원 보험 기준이 없습니다.");
  if (records.some(r => { const date = recordTime(r); return !date || !Number.isFinite(Date.parse(date)) || shopDateKey(date) > input.anchorDate; }))
    fail("기준일 이후 작성·정정된 자료가 있습니다. 기간을 나누거나 기준일을 다시 검토해주세요.", "EMPLOYEE_RETENTION_ANCHOR_BEFORE_RECORD");
  return deadline;
}
export async function prepareEmployeeSettlementCleanup(db, input, context, exchange, { now = new Date().toISOString() } = {}) {
  const actor = assertSettlementActor(context), latest = await readEmployeeRetentionPolicy(context, exchange);
  const { row, records } = await run(db, context, "readonly", store => collect(store, actor, input, now));
  const deadline = validateSelection(input, latest.policy, records, now);
  return { schema: "BC-SETTLEMENT-CLEANUP-PREVIEW-1", actorId: actor.id, storeId: actor.storeId, binding: latest.binding,
    input: structuredClone(input), policy: latest.policy, deadline, preparedDay: shopDateKey(now), subjectName: row.subjectName,
    sourceProof: canonicalizeJson(records), records: records.map(recordDescription) };
}
export async function executeEmployeeSettlementCleanup(db, input, context, exchange, { now = new Date().toISOString() } = {}) {
  const actor = assertSettlementActor(context), p = input.prepared;
  if (!validDataCaseId(input.operationId) || input.confirmed !== true || input.copiesUnderstood !== true || !p
    || p.schema !== "BC-SETTLEMENT-CLEANUP-PREVIEW-1" || p.actorId !== actor.id || p.storeId !== actor.storeId
    || !retentionEqual(p.binding, businessBinding(context))) fail("정리할 원본·초안·이전본과 남는 사본을 다시 확인해주세요.");
  const proofHash = await documentHash(p); context.assertCurrent?.();
  const previous = await run(db, context, "readonly", store => requestToPromise(store.get(resultKey(actor.storeId, input.operationId))));
  if (previous) {
    if (previous.proofHash !== proofHash || previous.actorId !== actor.id) fail("기존 정리 요청과 내용이 다릅니다.");
    return verifyEmployeeSettlementCleanup(db, previous.operationId, context);
  }
  const latest = await readEmployeeRetentionPolicy(context, exchange);
  if (!retentionEqual(latest.policy, p.policy) || p.preparedDay !== shopDateKey(now)) fail("보관 기준이나 날짜가 바뀌었습니다. 대상을 다시 확인해주세요.", "EMPLOYEE_RETENTION_STALE");
  return run(db, context, "readwrite", async (store, currentActor) => {
    const { row, records } = await collect(store, currentActor, p.input, now);
    validateSelection(p.input, latest.policy, records, now);
    if (canonicalizeJson(records) !== p.sourceProof || !retentionEqual(records.map(recordDescription), p.records))
      fail("검토 후 정산표가 변경되었습니다. 최신 대상을 다시 확인해주세요.", "EMPLOYEE_CLEANUP_SOURCE_CHANGED");
    const months = [...new Set(records.flatMap(r => profile(r) ? staffInsuranceProfileMonths(r, p.input.fromMonth, p.input.toMonth) : [r.month]))].sort();
    const insuranceProfiles = [];
    for (const record of records) {
      if (profile(record)) {
        const retained = retainStaffInsuranceProfile(record, p.input.fromMonth, p.input.toMonth, input.operationId);
        insuranceProfiles.push({ id: record.id, revision: record.revision, remainingPeriods: retained?.effectivePeriods ?? [] });
        if (retained) store.put(retained); else store.delete(record.id);
      } else store.delete(record.id);
    }
    for (const month of months) store.put({ id: settlementCleanupKey(actor.storeId, row.staffId, month), kind: "employee-settlement-cleaned", storeId: actor.storeId,
      staffId: row.staffId, month, operationId: input.operationId, at: now });
    const receipt = { id: resultKey(actor.storeId, input.operationId), kind: "employee-settlement-cleanup", storeId: actor.storeId,
      operationId: input.operationId, caseId: row.id, caseRevision: row.revision, actorId: actor.id, staffId: row.staffId, months, at: now,
      policy: { organizationId: latest.policy.organizationId, revision: latest.policy.revision, hash: latest.policy.hash },
      anchorDate: p.input.anchorDate, anchorEvidence: p.input.anchorEvidence.trim(), deadline: p.deadline, proofHash,
      counts: { confirmed: records.filter(r => r.kind === "staff-settlement").length, drafts: records.filter(r => r.kind === "staff-settlement-draft").length,
        ...(records.some(r => r.kind === "staff-payment-record") ? { paymentRecords: records.filter(r => r.kind === "staff-payment-record").length } : {}),
        ...(insuranceProfiles.length ? { insuranceProfiles: insuranceProfiles.length } : {}) },
      ...(insuranceProfiles.length ? { insuranceProfiles } : {}),
      status: "local_records_removed", remaining: ["exported_files_unverified", "external_backups_unverified", "other_record_groups_not_processed", "minimal_case_and_cleanup_evidence_retained"] };
    store.add(receipt);
    const after = await requestToPromise(store.index("storeId").getAll(actor.storeId));
    if (after.some(r => months.some(month => matches(r, row.staffId, month, month)))) fail("정리 결과를 확인하지 못했습니다. 변경 전체를 취소합니다.");
    return { ...receipt, verification: "no_matching_local_records", verifiedAt: now };
  });
}
export async function verifyEmployeeSettlementCleanup(db, operationId, context, { now = new Date().toISOString() } = {}) {
  if (!validDataCaseId(operationId)) fail("정리 결과를 선택해주세요.");
  return run(db, context, "readonly", async (store, actor) => {
    const receipt = await requestToPromise(store.get(resultKey(actor.storeId, operationId)));
    if (!receipt || receipt.kind !== "employee-settlement-cleanup") fail("정리 결과를 찾을 수 없습니다.");
    const rows = await requestToPromise(store.index("storeId").getAll(actor.storeId));
    const remainingLocal = rows.filter(r => receipt.months.some(month => matches(r, receipt.staffId, month, month))).length;
    return { ...receipt, verification: remainingLocal ? "local_records_reappeared" : "no_matching_local_records", remainingLocal, verifiedAt: now };
  });
}
