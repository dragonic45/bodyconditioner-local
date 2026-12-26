import { isStoreManagerActor } from "../domain/masterStoreAccess.js";
import { STORE_NAMES as S } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { newDataCase, reviewDataCase, concludeDataCase, projectDataCaseResult, validateDataCaseResult, validateDataCaseRequest, validDataCaseId, validDataCaseTime, dataCaseFail as fail } from "../domain/employeeDataCases.js";
import { businessBinding, businessOwnership, businessRowVisible, requireBusinessBinding, requireBusinessRow, businessCacheId } from "../domain/headquartersBusinessScope.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
function assertDataCaseManager(context) {
  const actor = assertBusinessActor(context);
  if (!isStoreManagerActor(actor) || context.edition === "headquarters") fail("직원 요청은 해당 매장 PC에서 매장관리자가 처리합니다.", "DATA_CASE_MANAGER_REQUIRED");
  return actor;
}
const key = (context, id) => `employee-data-case:${JSON.stringify([context.actor.storeId, id])}`;
async function run(db, context, mode, work, central = false) {
  if (central) assertBusinessActor(context); else assertDataCaseManager(context);
  context.assertCurrent?.();
  if (!db) fail("PC 저장소가 준비된 뒤 다시 확인해주세요.");
  const tx = db.transaction([S.businessOperations, S.staffMembers], mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx.objectStore(S.businessOperations), tx.objectStore(S.staffMembers)); context.assertCurrent?.(); await done; context.assertCurrent?.(); return result; }
  catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
export async function loadEmployeeDataCases(db, context) {
  return run(db, context, "readonly", async (store, staffStore) => {
    const rows = await requestToPromise(store.index("storeId").getAll(context.actor.storeId));
    const staff = (context.staffMembers ?? await requestToPromise(staffStore.getAll())).filter(row => row.storeId === context.actor.storeId);
    return { cases: rows.filter(row => row.kind === "employee-data-case").map(row => row.value).sort((a, b) => b.openedAt.localeCompare(a.openedAt)),
      staff: staff.map(row => ({ id: row.id, name: row.displayName || row.name || "이름 미등록" })),
      exports: rows.filter(row => row.kind === "employee-data-access-export").sort((a, b) => b.at.localeCompare(a.at)),
      cleanups: rows.filter(row => row.kind === "employee-settlement-cleanup").sort((a, b) => b.at.localeCompare(a.at)) };
  });
}
export async function changeEmployeeDataCase(db, input, context, { now = new Date().toISOString() } = {}) {
  const actor = assertDataCaseManager(context);
  if (!validDataCaseId(input.operationId) || !validDataCaseId(input.id) || !["create", "review", "conclude"].includes(input.action)
    || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) fail("요청과 검토 버전을 확인해주세요.");
  return run(db, context, "readwrite", async (store, staffStore) => {
    const id = key(context, input.id), eventId = `employee-data-case-operation:${JSON.stringify([actor.storeId, input.operationId])}`;
    const previous = await requestToPromise(store.get(eventId));
    if (previous) {
      if (previous.actorId !== actor.id || !same(previous.input, input)) fail("같은 요청 번호의 내용이 달라졌습니다.", "DATA_CASE_ID_REUSED");
      return previous.result;
    }
    const old = await requestToPromise(store.get(id)), current = old?.value;
    if (input.action !== "create") {
      const records = await requestToPromise(store.index("storeId").getAll(actor.storeId));
      if (records.some(row => row.kind === "employee-notice-cleanup" && row.caseId === input.id && row.state === "pending"))
        fail("안내 기록 정리 요청의 실행 여부를 먼저 확인해주세요. 결과가 불명확한 상태에서는 검토 내용을 바꾸거나 요청을 끝내지 않습니다.", "NOTICE_CLEANUP_PENDING");
      if (records.some(row => row.kind === "employee-activity-cleanup" && row.caseId === input.id && row.state === "pending"))
        fail("로그인·업무 이력 정리의 처리 여부를 먼저 확인해주세요. 확인 전에는 검토 내용을 바꾸거나 요청을 끝내지 않습니다.", "ACTIVITY_CLEANUP_PENDING");
      if (records.some(row => row.kind === "employee-business-read-cleanup" && row.caseId === input.id && row.state === "pending"))
        fail("실적 조회 기록의 직원 연결 정리 여부를 먼저 확인해주세요. 확인 전에는 검토 내용을 바꾸거나 요청을 끝내지 않습니다.", "BUSINESS_READ_CLEANUP_PENDING");
      if (records.some(row => row.kind === "employee-account-cleanup" && row.caseId === input.id && row.state === "pending"))
        fail("계정 변경·복구 이력 정리의 처리 여부를 먼저 확인해주세요. 확인 전에는 검토 내용을 바꾸거나 요청을 끝내지 않습니다.", "ACCOUNT_CLEANUP_PENDING");
      if (records.some(row => ["employee-daily-close-cleanup","employee-daily-local-cleanup"].includes(row.kind) && row.caseId === input.id && row.state === "pending"))
        fail("일별 마감 개인 연결 정리의 처리 여부를 먼저 확인해주세요. 확인 전에는 검토 내용을 바꾸거나 요청을 끝내지 않습니다.", "DAILY_CLOSE_CLEANUP_PENDING");
      if (records.some(row => ["employee-monthly-report-cleanup", "employee-monthly-copies-cleanup"].includes(row.kind) && row.caseId === input.id && row.state === "pending"))
        fail("월별 보고·PC 사본 정리의 처리 여부를 먼저 확인해주세요. 확인 전에는 검토 내용을 바꾸거나 요청을 끝내지 않습니다.", "MONTHLY_REPORT_CLEANUP_PENDING");
    }
    if ((current?.revision ?? 0) !== input.expectedRevision || input.action !== "create" && !current || input.action === "create" && current) fail("다른 창에서 요청이 변경되었습니다. 최신 내용을 확인해주세요.", "DATA_CASE_STALE");
    let next;
    if (input.action === "create") {
      const staff = context.staffMembers ?? await requestToPromise(staffStore.getAll());
      next = newDataCase(input, actor, staff, now);
    } else next = input.action === "review" ? reviewDataCase(current, input, actor, now) : concludeDataCase(current, input, actor, now);
    context.assertCurrent?.();
    store.put({ id, kind: "employee-data-case", storeId: actor.storeId, value: next });
    store.add({ id: eventId, kind: "employee-data-case-operation", storeId: actor.storeId, actorId: actor.id, input: structuredClone(input), result: next });
    return next;
  });
}
function centralAccess(context) {
  assertBusinessActor(context);
  if (!businessBinding(context)) fail("본사 결과 공유는 중앙 계정 연결 후 가능합니다. 매장 접수·검토는 계속할 수 있습니다.");
}
export async function loadEmployeeDataReporting(db, context) {
  assertBusinessActor(context);
  if (!businessBinding(context)) return { available: false, requests: [], stores: [] };
  const rows = await run(db, context, "readonly", store => requestToPromise(store.index("storeId").getAll(context.actor.storeId)), true);
  return { available: true, binding: businessBinding(context), role: context.centralBusiness.role, storeId: context.centralBusiness.storeId,
    stores: context.centralBusiness.stores, requests: rows.filter(row => row.kind === "employee-data-result-request" && businessRowVisible(row, context)) };
}
export async function queueEmployeeDataResult(db, input, context) {
  assertDataCaseManager(context); centralAccess(context); requireBusinessBinding(input.binding, context);
  if (context.centralBusiness.role !== "director" || !context.centralBusiness.storeIds.includes(context.centralBusiness.storeId)) fail("현재 매장의 중앙 관리자로 연결해주세요.");
  return run(db, context, "readwrite", async store => {
    const current = (await requestToPromise(store.get(key(context, input.id))))?.value;
    if (!current || current.revision !== input.expectedRevision || current.storeId !== context.actor.storeId) fail("현재 요청의 결과를 다시 확인해주세요.", "DATA_CASE_STALE");
    const report = projectDataCaseResult(current);
    if (input.confirmed !== true || !same(input.report, report)) fail("본사에 보낼 항목을 확인해주세요. 요청 상세·직원 이름·금액은 보내지 않습니다.");
    const id = businessCacheId("employee-data-result-request", context, current.id), old = await requestToPromise(store.get(id));
    if (old) { requireBusinessRow(old, context); if (!same(old.request.report, report)) fail("기존 결과 알림과 내용이 다릅니다."); return old; }
    const row = { id, kind: "employee-data-result-request", storeId: context.actor.storeId, targetStoreId: context.centralBusiness.storeId,
      ...businessOwnership(context), request: { action: "employeeData.result", storeId: context.centralBusiness.storeId, report }, state: "pending" };
    store.add(row); return row;
  });
}
export async function sendEmployeeDataResult(db, input, context, exchange) {
  assertDataCaseManager(context); centralAccess(context); requireBusinessBinding(input.binding, context);
  const row = await run(db, context, "readonly", store => requestToPromise(store.get(input.id)));
  if (!row || row.kind !== "employee-data-result-request") fail("전달할 결과를 찾을 수 없습니다.");
  requireBusinessRow(row, context);
  validateDataCaseRequest(row.request);
  if (row.request.action !== "employeeData.result" || row.request.storeId !== row.targetStoreId || !["pending", "acknowledged"].includes(row.state)) fail("전달할 결과의 매장과 상태를 확인해주세요.");
  if (row.state === "acknowledged") return row;
  const result = await exchange(row.request); context.assertCurrent?.();
  validateDataCaseResult(result?.report);
  if (result.acknowledged !== true || !same(result.report, row.request.report) || !validDataCaseTime(result.receivedAt)) fail("본사가 확인한 결과가 다릅니다. 전송 대기 원본을 유지합니다.");
  return run(db, context, "readwrite", async store => {
    const latest = await requestToPromise(store.get(row.id));
    if (!latest || latest.kind !== "employee-data-result-request") fail("전달 대기 원본을 다시 확인해주세요.");
    requireBusinessRow(latest, context);
    if (!same(latest.request, row.request)) fail("전달 대기 원본이 바뀌었습니다.");
    if (latest.state === "acknowledged") return latest;
    const next = { ...latest, state: "acknowledged", receivedAt: result.receivedAt }; store.put(next); return next;
  });
}
export async function readEmployeeDataResults(input, context, exchange) {
  centralAccess(context); requireBusinessBinding(input.binding, context);
  if (!context.centralBusiness.storeIds.includes(input.storeId)) fail("허용된 매장을 선택해주세요.");
  const request = { action: "employeeData.results", storeId: input.storeId, afterId: input.afterId ?? null };
  validateDataCaseRequest(request);
  const result = await exchange(request); context.assertCurrent?.();
  if (!Array.isArray(result?.items) || result.items.length > 25) fail("본사 결과 목록이 올바르지 않습니다.");
  let after = request.afterId;
  for (const item of result.items) {
    validateDataCaseResult(item?.report);
    if (Object.keys(item).sort().join() !== "receivedAt,report" || !validDataCaseTime(item.receivedAt) || after !== null && item.report.caseId <= after) fail("본사 결과 순서가 올바르지 않습니다.");
    after = item.report.caseId;
  }
  if (result.nextAfterId !== null && (result.items.length !== 25 || result.nextAfterId !== after)) fail("본사 결과의 다음 위치가 다릅니다.");
  return { items: result.items, nextAfterId: result.nextAfterId };
}
