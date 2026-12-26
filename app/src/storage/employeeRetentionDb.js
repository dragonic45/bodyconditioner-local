import { isHeadquartersActor } from "../domain/masterStoreAccess.js";
import { STORE_NAMES as S } from "../domain/clinic.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { businessBinding, businessCacheId, businessOwnership, requireBusinessRow, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { validateRetentionPolicy, validateRetentionRequest, retentionGroup, retentionEqual, retentionFail as fail } from "../domain/employeeRetention.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

function access(context, storeId) {
  assertBusinessActor(context); context.assertCurrent?.();
  if (!businessBinding(context) || !context.centralBusiness.storeIds.includes(storeId)) fail("중앙 관리에 연결한 뒤 공통 보관 기준을 확인해주세요.");
}
async function local(db, context, mode, work) {
  if (!db) fail("PC 저장소를 준비한 뒤 다시 확인해주세요.");
  context.assertCurrent?.(); const tx = db.transaction([S.businessOperations], mode), done = transactionDone(tx); done.catch(() => {});
  try { const result = await work(tx.objectStore(S.businessOperations)); context.assertCurrent?.(); await done; context.assertCurrent?.(); return result; }
  catch (e) { try { tx.abort(); } catch {} await done.catch(() => {}); throw e; }
}
export async function readEmployeeRetentionPolicy(context, exchange, storeId = context.centralBusiness?.storeId, group = "settlement") {
  access(context, storeId);
  const result = await exchange({ action: "employeeRetention.get", storeId, ...(group === "settlement" ? {} : { group }) }); context.assertCurrent?.();
  const scope = validateBusinessScope(result?.scope, context, storeId);
  if (context.centralBusiness.role === "director" && scope.sourceStoreId !== context.actor.storeId) fail("매장의 자료 연결이 다릅니다.");
  if (typeof result.canPublish !== "boolean" || !Object.hasOwn(result, "policy")) fail("본사 기준 응답을 확인할 수 없습니다.");
  if (result.policy !== null) await validateRetentionPolicy(result.policy, businessBinding(context).organizationId, group);
  context.assertCurrent?.();
  return { policy: result.policy, canPublish: result.canPublish, binding: structuredClone(businessBinding(context)), storeId };
}
const pendingId = (context, group = "settlement") => businessCacheId("employee-retention-pending", context, ...(group === "settlement" ? [] : [group]));
export async function loadEmployeeRetention(db, context, exchange, group = "settlement") {
  assertBusinessActor(context); context.assertCurrent?.();
  if (!businessBinding(context)) return { available: false, stores: [], policy: null, pending: null };
  const storeId = context.centralBusiness.storeId ?? context.centralBusiness.storeIds[0];
  if (!storeId) return { available: false, stores: [], policy: null, pending: null };
  const pending = await local(db, context, "readonly", store => requestToPromise(store.get(pendingId(context, group))));
  if (pending) requireBusinessRow(pending, context);
  const latest = await readEmployeeRetentionPolicy(context, exchange, storeId, group);
  return { ...latest, available: true, pending: pending?.request ?? null };
}
export async function publishEmployeeRetention(db, input, context, exchange) {
  const storeId = input.request.storeId; access(context, storeId);
  if (!isHeadquartersActor(context.actor) || context.centralBusiness.role !== "hq") fail("본사 계정에서 공통 기준을 게시해주세요.");
  if (!retentionEqual(input.binding, businessBinding(context))) fail("연결 계정이 바뀌었습니다.");
  const request = structuredClone(validateRetentionRequest(input.request));
  const group = retentionGroup(request);
  if (request.action !== "employeeRetention.publish") fail("게시 요청을 확인해주세요.");
  await local(db, context, "readwrite", async store => {
    const id = pendingId(context, group), prior = await requestToPromise(store.get(id));
    if (prior) { requireBusinessRow(prior, context); if (!retentionEqual(prior.request, request)) fail("이전 게시의 수신 확인을 먼저 마쳐주세요."); return; }
    store.add({ id, kind: "employee-retention-pending", storeId: context.actor.storeId, targetStoreId: storeId, ...businessOwnership(context), request });
  });
  let result;
  try { result = await exchange(request); context.assertCurrent?.(); }
  catch (error) {
    // This definite CAS rejection occurs only before a publication is written.
    // Unknown failures keep the exact request for an idempotent receipt retry.
    if (error.code === "EMPLOYEE_RETENTION_STALE") await local(db, context, "readwrite", async store => {
      const prior = await requestToPromise(store.get(pendingId(context, group)));
      if (prior && retentionEqual(prior.request, request)) { requireBusinessRow(prior, context); store.delete(prior.id); }
    });
    throw error;
  }
  validateBusinessScope(result?.scope, context, storeId);
  await validateRetentionPolicy(result?.policy, businessBinding(context).organizationId, group); context.assertCurrent?.();
  if (result.policy.revision !== request.expectedRevision + 1 || !retentionEqual(result.policy.terms, request.terms)) fail("게시 결과가 요청과 다릅니다. 다시 수신을 확인해주세요.");
  await local(db, context, "readwrite", async store => {
    const id = pendingId(context, group), prior = await requestToPromise(store.get(id));
    if (!prior || !retentionEqual(prior.request, request)) fail("대기 중인 게시가 달라졌습니다.");
    requireBusinessRow(prior, context); store.delete(id);
  });
  return result.policy;
}
