import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertSettlementActor } from "../domain/staffSettlement.js";
import { businessMonth } from "../domain/businessOperations.js";
import { businessBinding, businessOwnership, businessRowVisible, requireBusinessRow, requireBusinessBinding, businessCacheId, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { ACCOUNT_COPY_CHECK, ACCOUNT_COPY_KIND, DIRECTORY_COPY_RETIRED_KIND, directoryCopyRetiredKey, validateAccountCopyProof } from "../domain/employeeAccountCopies.js";
import { validateDirectoryRequest, directoryId } from "../domain/headquartersDirectory.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { validDataCaseId, validDataCaseTime, dataCaseFail as fail } from "../domain/employeeDataCases.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { retentionEqual, retentionDeadline } from "../domain/employeeRetention.js";
import { shopDateKey } from "../shopDate.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

function access(context) {
  const actor = assertSettlementActor(context), c = context.centralBusiness; context.assertCurrent?.();
  if (!businessBinding(context) || c?.role !== "director" || !c.storeIds.includes(c.storeId)) fail("이 매장의 중앙 관리자 연결을 확인해주세요.");
  return actor;
}
async function run(db, context, mode, work) {
  const actor = access(context); if (!db) fail("PC 저장소를 준비해주세요.");
  const tx = db.transaction(S.businessOperations, mode), done = transactionDone(tx); done.catch(() => {});
  try { const v = await work(tx.objectStore(S.businessOperations), actor); context.assertCurrent?.(); await done; context.assertCurrent?.(); return v; }
  catch (e) { try { tx.abort(); } catch {} await done.catch(() => {}); throw e; }
}
async function collect(store, actor, input, context) {
  if (!validDataCaseId(input.caseId) || !Number.isSafeInteger(input.expectedRevision)) fail("검토한 직원 요청을 선택해주세요.");
  businessMonth(input.fromMonth); businessMonth(input.toMonth);
  if (input.fromMonth > input.toMonth) fail("사본의 발생 월 범위를 확인해주세요.");
  const row = (await requestToPromise(store.get(`employee-data-case:${JSON.stringify([actor.storeId, input.caseId])}`)))?.value;
  if (!row || row.storeId !== actor.storeId || row.revision !== input.expectedRevision || row.state !== "reviewed" || row.review?.decision !== "proceed"
    || !["retention", "erasure"].includes(row.requestKind) || !row.groups.includes("account")) fail("계정자료 정리 범위를 먼저 검토해주세요.");
  const binding = businessBinding(context);
  const all = (await requestToPromise(store.index("storeId").getAll(actor.storeId))).filter(r => r.kind === "directory-request"
    && r.organizationId === binding.organizationId && r.destinationId === binding.destinationId
    && ["directory.account.create", "directory.account.update"].includes(r.request?.action));
  const records = all.filter(r => {
    validateDirectoryRequest(r.request);
    if (r.request.organizationId !== binding.organizationId || !directoryId(r.accountId) || !validDataCaseTime(r.createdAt) || !validDataCaseTime(r.updatedAt)
      || r.sourceApproval || r.id !== `hq-directory:${JSON.stringify([actor.storeId, r.actorId, r.organizationId, r.accountId, r.destinationId, r.request.operationId])}`)
      fail("계정 변경 사본의 연결·저장 정보를 먼저 확인해주세요.", "ACCOUNT_COPY_SOURCE_INVALID");
    const month = shopDateKey(r.updatedAt).slice(0, 7); return month >= input.fromMonth && month <= input.toMonth;
  }).sort((a, b) => a.id.localeCompare(b.id));
  return { row, records };
}
async function checked(context, exchange, row, records) {
  const request = { action: ACCOUNT_COPY_CHECK, storeId: context.centralBusiness.storeId, localStoreId: context.actor.storeId, staffId: row.staffId, copies: [] };
  const copies = await Promise.all(records.map(async r => ({ operationId: r.request.operationId, requestHash: await documentHash(r.request), ownerAccountId: r.accountId })));
  let response; const proofs = [];
  for (let i = 0; i < Math.max(1, copies.length); i += 100) {
    const query = { ...request, copies: copies.slice(i, i + 100) }, next = await exchange(query);
    context.assertCurrent?.(); validateBusinessScope(next?.scope, context, request.storeId);
    if (next.scope.sourceStoreId !== context.actor.storeId) fail("PC와 본사의 매장 연결이 다릅니다.");
    await validateAccountCopyProof(next, query, businessBinding(context).organizationId); context.assertCurrent?.();
    if (response && (!retentionEqual(response.target, next.target) || !retentionEqual(response.policy, next.policy))) fail("조회 중 직원 연결·기준이 바뀌었습니다. 다시 확인해주세요.");
    response = next; proofs.push(...next.copies);
  }
  return { ...response, copies: proofs };
}
function selection(input, proof, records) {
  if (input.noExceptions !== true || typeof input.anchorEvidence !== "string" || !input.anchorEvidence.trim() || input.anchorEvidence.length > 2000)
    fail("기준일 근거와 보존 예외를 확인해주세요.");
  if (!proof.policy || proof.policy.terms.status !== "active") fail("본사의 계정 이력 보관 기준이 필요합니다.");
  const deadline = retentionDeadline(input.anchorDate, proof.policy.terms.months);
  if (deadline >= shopDateKey(proof.checkedAt)) fail("본사 기준의 보관기간이 지나지 않았습니다.", "ACCOUNT_COPY_NOT_DUE");
  const candidates = records.filter((r, i) => proof.copies[i].retired && ["applied", "retired"].includes(r.state));
  if (candidates.some(r => shopDateKey(r.updatedAt) > input.anchorDate)) fail("기준일 이후 처리된 사본이 있습니다. 기준일을 다시 검토해주세요.");
  return { deadline, candidates, held: records.length - candidates.length };
}
export async function prepareEmployeeAccountCopies(db, input, context, exchange) {
  const { row, records } = await run(db, context, "readonly", (store, actor) => collect(store, actor, input, context));
  const proof = await checked(context, exchange, row, records), selected = selection(input, proof, records);
  const latest = await run(db, context, "readonly", (store, actor) => collect(store, actor, input, context));
  if (!retentionEqual(latest, { row, records })) fail("검토 중 PC 사본이나 직원 요청이 바뀌었습니다.", "ACCOUNT_COPY_CHANGED");
  const sourceIds = selected.candidates.slice(0, 100).map(r => r.id);
  return { schema: "BC-PC-ACCOUNT-COPY-PREVIEW-1", input: structuredClone(input), actorId: context.actor.id,
    binding: structuredClone(businessBinding(context)), caseProof: await documentHash(row), caseCanonical: canonicalizeJson(row), sourceProof: canonicalizeJson(records), sourceIds,
    candidateIds: selected.candidates.map(r => r.id),
    target: proof.target, policy: proof.policy, preparedDay: shopDateKey(proof.checkedAt), held: selected.held,
    plan: { deadline: selected.deadline, total: selected.candidates.length, items: await Promise.all(selected.candidates.slice(0, 100).map(async r => ({
      keyHash: await documentHash(r.id), at: r.updatedAt, category: "account", action: r.request.action, records: r.receipt ? 2 : 1 }))) } };
}
export async function loadEmployeeAccountCopies(db, caseId, context) {
  if (!validDataCaseId(caseId)) fail("직원 요청을 선택해주세요.");
  return run(db, context, "readonly", async (store, actor) => (await requestToPromise(store.index("storeId").getAll(actor.storeId)))
    .filter(r => r.kind === ACCOUNT_COPY_KIND && r.caseId === caseId && businessRowVisible(r, context)));
}
export async function confirmEmployeeAccountCopies(db, id, context) {
  const entry = await run(db, context, "readonly", store => requestToPromise(store.get(id)));
  if (entry?.kind !== ACCOUNT_COPY_KIND) fail("PC 사본 정리 결과를 찾을 수 없습니다."); requireBusinessRow(entry, context);
  return run(db, context, "readwrite", async store => {
    const latest = await requestToPromise(store.get(id)); requireBusinessRow(latest, context);
    if (!retentionEqual(latest.result, entry.result) || !retentionEqual(latest.markers, entry.markers)) fail("정리 결과가 바뀌었습니다.");
    let reappeared = 0, markersMissing = 0, remaining = 0;
    for (let i = 0; i < entry.markers.length; i++) {
      const marker = entry.markers[i]; if (await requestToPromise(store.get(marker.sourceId))) reappeared++;
      const current = await requestToPromise(store.get(marker.id));
      // Exact comparison is synchronous inside the IDB transaction.
      if (!retentionEqual(current, marker)) markersMissing++;
    }
    for (const sourceId of entry.candidateIds) if (await requestToPromise(store.get(sourceId))) remaining++;
    const verification = { checkedAt: new Date().toISOString(), absent: !reappeared && !markersMissing, reappeared, markersMissing, remaining };
    const next = { ...latest, verification }; store.put(next); return next;
  });
}
export async function executeEmployeeAccountCopies(db, input, context, exchange) {
  const actor = access(context), p = input.prepared;
  if (p?.schema !== "BC-PC-ACCOUNT-COPY-PREVIEW-1" || p.actorId !== actor.id || !validDataCaseId(input.operationId)
    || input.confirmed !== true || input.copiesUnderstood !== true) fail("PC 사본과 남는 범위를 확인해주세요.");
  requireBusinessBinding(p.binding, context);
  const id = businessCacheId(ACCOUNT_COPY_KIND, context, input.operationId), proofHash = await documentHash(p);
  const old = await run(db, context, "readonly", store => requestToPromise(store.get(id)));
  if (old) { requireBusinessRow(old, context); if (old.proofHash !== proofHash) fail("기존 정리 요청과 다릅니다."); return confirmEmployeeAccountCopies(db, id, context); }
  const fresh = await prepareEmployeeAccountCopies(db, p.input, context, exchange);
  if (!retentionEqual(fresh, p) || !p.sourceIds.length) fail("PC 사본·직원 연결·보관 기준이 바뀌었습니다. 대상을 다시 확인해주세요.", "ACCOUNT_COPY_CHANGED");
  const at = new Date().toISOString(), source = JSON.parse(p.sourceProof), markers = [];
  for (const sourceId of p.sourceIds) {
    const r = source.find(item => item.id === sourceId);
    markers.push({ id: directoryCopyRetiredKey(sourceId), kind: DIRECTORY_COPY_RETIRED_KIND, storeId: actor.storeId, sourceId,
      organizationId: r.organizationId, destinationId: r.destinationId, requestHash: await documentHash(r.request), operationId: r.request.operationId,
      previousState: r.state, cleanupId: input.operationId, at });
  }
  await run(db, context, "readwrite", async store => {
    const current = await collect(store, actor, p.input, context);
    if (canonicalizeJson(current.records) !== p.sourceProof) fail("PC 사본이 바뀌었습니다.");
    // The reviewed case is checked again in this same atomic deletion write.
    if (canonicalizeJson(current.row) !== p.caseCanonical) fail("매장 검토 내용이 바뀌었습니다.");
    const existing = await requestToPromise(store.get(id));
    if (existing) { if (existing.proofHash !== proofHash) fail("기존 정리 요청과 다릅니다."); return; }
    for (const marker of markers) { store.delete(marker.sourceId); store.put(marker); }
    store.add({ id, kind: ACCOUNT_COPY_KIND, storeId: actor.storeId, targetStoreId: context.centralBusiness.storeId, ...businessOwnership(context),
      caseId: p.input.caseId, caseRevision: p.input.expectedRevision, proofHash, state: "confirmed", markers, candidateIds: p.candidateIds,
      anchorEvidence: p.input.anchorEvidence.trim(), result: { at, fromMonth: p.input.fromMonth, toMonth: p.input.toMonth,
        removed: markers.length, remainingAtExecution: p.plan.total - markers.length, policyRevision: p.policy.revision, policyHash: p.policy.hash, deadline: p.plan.deadline } });
  });
  return confirmEmployeeAccountCopies(db, id, context);
}
