import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { businessBinding, businessOwnership, businessRowVisible, requireBusinessRow, requireBusinessBinding, businessCacheId, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { validDataCaseId, validDataCaseTime, dataCaseFail as fail } from "../domain/employeeDataCases.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { retentionEqual, validateRetentionPolicy } from "../domain/employeeRetention.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

function defaultVerification(v) {
  if (!v || Object.keys(v).sort().join() !== "absent,checkedAt,markersMissing,reappeared,remaining"
    || !validDataCaseTime(v.checkedAt) || ![v.reappeared, v.markersMissing, v.remaining].every(n => Number.isSafeInteger(n) && n >= 0)
    || v.absent !== (v.reappeared === 0 && v.markersMissing === 0)) fail("정리 후 재조회 결과가 올바르지 않습니다.");
  return v;
}
export function createEmployeeCentralCleanupStorage(contract, { validateVerification = defaultVerification, pendingKinds = [contract.rowKind] } = {}) {
  if (contract.caseGroup === "performance") pendingKinds=[...new Set([...pendingKinds,"employee-daily-close-cleanup","employee-daily-local-cleanup","employee-monthly-report-cleanup","employee-monthly-copies-cleanup"])];
  const { prefix: NOTICE_CLEANUP, rowKind, policyGroup, caseGroup, errorPrefix, validateRequest: validateNoticeCleanupRequest,
    validatePlan: validateNoticeCleanupPlan, validateResult: validateNoticeCleanupResult } = contract;
  function access(context) {
    const actor = assertSettlementActor(context), c = context.centralBusiness; context.assertCurrent?.();
    if (!businessBinding(context) || c?.role !== "director" || !c.storeIds.includes(c.storeId)) fail("이 매장의 중앙 관리자 계정으로 연결해주세요.");
    return actor;
  }
  async function run(db, context, mode, work) {
    const actor = access(context); if (!db) fail("매장 PC 저장소를 준비해주세요.");
    const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
    try { const value = await work(tx.objectStore(S.businessOperations), actor); context.assertCurrent?.(); await done; context.assertCurrent?.(); return value; }
    catch (e) { try { tx.abort(); } catch {} await done.catch(() => {}); throw e; }
  }
  async function reviewed(store, actor, input) {
    if (!validDataCaseId(input.caseId)) fail("검토한 요청을 선택해주세요.");
    const row = (await requestToPromise(store.get(`employee-data-case:${JSON.stringify([actor.storeId, input.caseId])}`)))?.value;
    if (!row || row.storeId !== actor.storeId || row.revision !== input.expectedRevision || row.state !== "reviewed" || row.review?.decision !== "proceed"
      || !["erasure", "retention"].includes(row.requestKind) || !row.groups.includes(caseGroup))
      fail("이력 정리 범위를 매장관리자가 먼저 검토해주세요.", `${errorPrefix}_REVIEW_REQUIRED`);
    return row;
  }
  function scope(result, context) {
    context.assertCurrent?.(); const s = validateBusinessScope(result?.scope, context, context.centralBusiness.storeId);
    if (s.sourceStoreId !== context.actor.storeId) fail("본사와 매장 자료의 연결이 바뀌었습니다.");
  }
  async function loadEmployeeNoticeCleanup(db, caseId, context) {
    if (!validDataCaseId(caseId)) fail("요청을 선택해주세요.");
    return run(db, context, "readonly", async (store, actor) => (await requestToPromise(store.index("storeId").getAll(actor.storeId)))
      .filter(r => r.kind === rowKind && r.caseId === caseId && businessRowVisible(r, context)));
  }
  async function prepareEmployeeNoticeCleanup(db, input, context, exchange) {
    const actor = access(context);
    if (input.noExceptions !== true || typeof input.anchorEvidence !== "string" || !input.anchorEvidence.trim() || input.anchorEvidence.length > 2000)
      fail("기준일 근거와 별도 보존 예외가 없는지 확인해주세요.");
    const row = await run(db, context, "readonly", store => reviewed(store, actor, input));
    const request = validateNoticeCleanupRequest({ action: `${NOTICE_CLEANUP}preview`, storeId: context.centralBusiness.storeId,
      localStoreId: actor.storeId, staffId: row.staffId, fromMonth: input.fromMonth, toMonth: input.toMonth, anchorDate: input.anchorDate });
    const result = await exchange(request); scope(result, context);
    await validateNoticeCleanupPlan(result.plan); await validateRetentionPolicy(result.policy, businessBinding(context).organizationId, policyGroup);
    const p = result.plan;
    if (p.organizationId !== businessBinding(context).organizationId || p.storeId !== request.storeId || p.target.localStoreId !== actor.storeId
      || p.target.staffId !== row.staffId || p.policyHash !== result.policy.hash || ["fromMonth", "toMonth", "anchorDate"].some(k => p[k] !== input[k])) fail("미리 확인한 대상이 요청과 다릅니다.");
    const latest = await run(db, context, "readonly", store => reviewed(store, actor, input));
    if (!retentionEqual(latest, row)) fail("매장 검토 내용이 바뀌었습니다.");
    return { input: structuredClone(input), binding: structuredClone(businessBinding(context)), actorId: actor.id, caseProof: await documentHash(row), ...result };
  }
  async function executeEmployeeNoticeCleanup(db, input, context, exchange) {
    const actor = access(context), p = input.prepared;
    if (!p || p.actorId !== actor.id || input.confirmed !== true || input.copiesUnderstood !== true || !validDataCaseId(input.operationId)) fail("정리 대상과 남는 사본을 확인해주세요.");
    requireBusinessBinding(p.binding, context); await validateNoticeCleanupPlan(p.plan);
    const request = validateNoticeCleanupRequest({ action: `${NOTICE_CLEANUP}execute`, storeId: context.centralBusiness.storeId,
      localStoreId: actor.storeId, staffId: p.plan.target.staffId, operationId: input.operationId, plan: p.plan, confirmed: true, noExceptions: p.input.noExceptions });
    const id = businessCacheId(rowKind, context, input.operationId);
    const source = await run(db, context, "readonly", store => reviewed(store, actor, p.input));
    if (await documentHash(source) !== p.caseProof || source.staffId !== request.staffId) fail("매장의 검토 내용이 바뀌었습니다.");
    await run(db, context, "readwrite", async store => {
      const current = await reviewed(store, actor, p.input); if (!retentionEqual(source, current)) fail("검토 내용이 바뀌었습니다.");
      const old = await requestToPromise(store.get(id));
      if (old) { requireBusinessRow(old, context); if (!retentionEqual(old.request, request)) fail("기존 정리 요청과 다릅니다."); return; }
      const all = await requestToPromise(store.index("storeId").getAll(actor.storeId));
      if (all.some(r => pendingKinds.includes(r.kind) && r.caseId === source.id && r.state === "pending")) fail("이 요청의 이전 정리 결과를 먼저 확인해주세요.");
      store.add({ id, kind: rowKind, storeId: actor.storeId, targetStoreId: request.storeId, ...businessOwnership(context),
        caseId: source.id, caseRevision: source.revision, caseProof: p.caseProof, anchorEvidence: p.input.anchorEvidence.trim(),
        request, state: "pending", at: new Date().toISOString() });
    });
    return confirmEmployeeNoticeCleanup(db, id, context, exchange, true);
  }
  async function confirmEmployeeNoticeCleanup(db, id, context, exchange, allowExecute = false) {
    const actor = access(context);
    const row = await run(db, context, "readonly", store => requestToPromise(store.get(id)));
    if (!row || row.kind !== rowKind) fail("정리 요청을 찾을 수 없습니다.");
    requireBusinessRow(row, context);
    const { storeId, localStoreId, staffId, operationId } = row.request;
    const query = validateNoticeCleanupRequest({ action: `${NOTICE_CLEANUP}status`, storeId, localStoreId, staffId, operationId });
    let response = await exchange(query); scope(response, context);
    if (response.result === null && response.verification === null && allowExecute && row.state === "pending") {
      const current = await run(db, context, "readonly", store => reviewed(store, actor, { caseId: row.caseId, expectedRevision: row.caseRevision }));
      if (await documentHash(current) !== row.caseProof || current.staffId !== staffId) fail("매장 검토가 바뀌었습니다. 결과 확인만 가능합니다.");
      context.assertCurrent?.();
      try { response = await exchange(row.request); }
      catch (e) {
        // A definite non-execution rejection may release the local case for a new
        // review. Transport/permission/unknown errors retain the durable request.
        if (["CHANGED", "NOT_DUE", "ANCHOR_INVALID", "POLICY_REQUIRED", "SOURCE_INVALID", "PENDING_RECOVERY"].map(reason => `${errorPrefix}_${reason}`).includes(e.code)) {
          const check = await exchange(query); scope(check, context);
          if (check.result) response = check;
          else if (check.result === null && check.verification === null) {
            await run(db, context, "readwrite", async store => { const latest = await requestToPromise(store.get(id)); requireBusinessRow(latest, context);
              if (latest.state === "pending" && retentionEqual(latest.request, row.request)) store.put({ ...latest, state: "rejected", rejection: e.code }); });
            throw e;
          } else throw e;
        } else throw e;
      }
      scope(response, context);
    }
    if (response.result === null && response.verification === null) return { ...row, verification: null };
    await validateNoticeCleanupResult(response.result, row.request); context.assertCurrent?.();
    const v = validateVerification(response.verification);
    if (response.result.organizationId !== businessBinding(context).organizationId) fail("정리 후 재조회 결과가 올바르지 않습니다.");
    return run(db, context, "readwrite", async store => {
      const latest = await requestToPromise(store.get(id)); requireBusinessRow(latest, context);
      if (!retentionEqual(latest.request, row.request)) fail("보관한 정리 요청이 달라졌습니다.");
      // No original employee read-receipt or document-title cache after ACK.
      const next = { ...latest, request: query, state: "confirmed", result: response.result, verification: v };
      store.put(next); return next;
    });
  }
  return { load: loadEmployeeNoticeCleanup, prepare: prepareEmployeeNoticeCleanup, execute: executeEmployeeNoticeCleanup, confirm: confirmEmployeeNoticeCleanup };
}
