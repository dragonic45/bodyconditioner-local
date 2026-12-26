import { STORE_NAMES as S } from "../domain/clinic.js";
import { createEmployeeCentralCleanupStorage } from "./employeeCentralCleanupDb.js";
import { createEmployeeCleanupContract, cleanupExact, cleanupOpaque, cleanupRevision } from "../domain/employeeCleanupContract.js";
import { directoryId } from "../domain/headquartersDirectory.js";
import { assertBusinessActor } from "../domain/businessOperations.js";
import { monthlyCleanupItemValid, monthlyReportCleanupContract, monthlyReportData, retainedMonthlyReportBody, validateRetainedMonthlyReportHash } from "../domain/employeeMonthlyReportCleanup.js";
import { validateDailyCloseCleanupVerification } from "../domain/employeeDailyCloseCleanup.js";
import { validateMonthlyReport } from "../domain/monthlyReport.js";
import { documentHash } from "../domain/headquartersDocuments.js";
import { businessBinding, validateBusinessScope } from "../domain/headquartersBusinessScope.js";
import { retentionEqual, validateRetentionPolicy } from "../domain/employeeRetention.js";
import { dataCaseFail as fail } from "../domain/employeeDataCases.js";
import { shopDateKey } from "../shopDate.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

export const monthlyCopiesContract = createEmployeeCleanupContract({ prefix: "employeeData.monthlyLocalCopies.", schema: "BC-EMPLOYEE-MONTHLY-PC-CLEANUP-1",
  policyGroup: "monthly_report", rowKind: "employee-monthly-copies-cleanup", caseGroup: "performance", errorPrefix: "MONTHLY_COPY_CLEANUP", label: "이 PC의 월별 보고 사본",
  itemKey: i => i.month, validateItem: monthlyCleanupItemValid });
const storage = createEmployeeCentralCleanupStorage(monthlyCopiesContract, { validateVerification: validateDailyCloseCleanupVerification, pendingKinds: [monthlyReportCleanupContract.rowKind, monthlyCopiesContract.rowKind] });
export const localMonthlyFenceId = (storeId, month) => `local-monthly-cleanup-fence:${JSON.stringify([storeId, month])}`;
const opId = (context, id) => `local-monthly-cleanup-result:${JSON.stringify([context.actor.storeId, businessBinding(context).organizationId, context.centralBusiness.storeId, id])}`;
const changed = () => fail("이 PC의 보고·직원 연결·검토 또는 본사 기준이 바뀌었습니다. 대상을 다시 확인해주세요.", "MONTHLY_COPY_CLEANUP_CHANGED");
async function records(db, context) {
  const tx = db.transaction(S.businessOperations, "readonly"), done = transactionDone(tx);
  const rows = await requestToPromise(tx.objectStore(S.businessOperations).index("storeId").getAll(context.actor.storeId)); await done; context.assertCurrent?.(); return rows;
}
export async function validateLocalMonthlyFences(rows) {
  for (const row of rows.filter(r => r.kind === "local-monthly-cleanup-fence")) {
    const { hash, ...body } = row;
    if (row.id !== localMonthlyFenceId(row.storeId, row.month) || !Number.isSafeInteger(row.cleanupRevision) || row.cleanupRevision < 1
      || !Array.isArray(row.targets) || !row.targets.length || new Set(row.targets.map(t => t.staffId)).size !== row.targets.length
      || row.targets.some(t => !t.staffId || !t.accountId) || await documentHash(body) !== hash) changed();
  }
}
export function localMonthlyReadable(row, rows) {
  const data = monthlyReportData(row), f = rows.find(r => r.id === localMonthlyFenceId(row.storeId, data?.month));
  return !f || !!row.retainedView && row.retainedView.cleanupRevision >= f.cleanupRevision && !data.staff.some(p => f.targets.some(t => t.staffId === p.staffId));
}
export async function protectLocalMonthlyReport(row, rows, context) {
  const actor = assertBusinessActor(context);
  if (row.kind !== "report" || row.storeId !== actor.storeId || row.report?.storeId !== actor.storeId) changed();
  await validateLocalMonthlyFences(rows);
  const fence = rows.find(r => r.id === localMonthlyFenceId(row.storeId, row.report.month));
  if (!fence) return { row, fence: null };
  // This is protection of a new LOCAL copy under an already executed same-PC
  // fence, not a new cleanup decision, remote send or authority fallback.
  // Local report creation has never required a central human login.
  const binding = businessBinding(context);
  if (binding && (fence.organizationId !== binding.organizationId || fence.sourceStoreId !== context.centralBusiness.storeId)) changed();
  const source = { ...row, hash: await documentHash(row.report), receivedAt: row.createdAt }, body = retainedMonthlyReportBody(source, fence.cleanupRevision, fence.targets);
  const { report, ...rest } = row; return { row: { ...rest, retainedView: { ...body, hash: await documentHash(body) }, variant: "retained", hash: await documentHash(body) }, fence };
}
async function capture(rows, selection, context) {
  await validateLocalMonthlyFences(rows); const groups = new Map();
  for (const row of rows.filter(r => r.kind === "report")) {
    const data = monthlyReportData(row); if (!data || data.storeId !== context.actor.storeId) changed();
    if (row.retainedView) await validateRetainedMonthlyReportHash(row.retainedView); else validateMonthlyReport(data);
    if (!localMonthlyReadable(row, rows)) changed();
    if (data.month < selection.fromMonth || data.month > selection.toMonth) continue;
    const unit = groups.get(data.month) ?? { month: data.month, fence: rows.find(r => r.id === localMonthlyFenceId(context.actor.storeId, data.month)) ?? null, records: [] };
    unit.records.push(row); groups.set(data.month, unit);
  }
  return [...groups.values()].filter(u => u.records.some(r => monthlyReportData(r).staff.some(p => p.staffId === selection.target.staffId))).sort((a, b) => a.month.localeCompare(b.month));
}
async function localPlan(rows, central, context) {
  const c = central.plan, units = await capture(rows, c, context);
  if (units.some(u => u.records.some(r => shopDateKey(monthlyReportData(r).generatedAt) > c.anchorDate))) fail("기준일 이후 생성한 PC 보고가 있습니다.", "MONTHLY_COPY_CLEANUP_ANCHOR_INVALID");
  const items = await Promise.all(units.slice(0, 100).map(async u => ({ month: u.month, sourceHash: await documentHash(u), reports: u.records.length,
    cleanupRevision: u.fence?.cleanupRevision ?? 0, at: new Date(u.records.map(r => monthlyReportData(r).generatedAt).sort().at(-1)).toISOString() })));
  const { hash: _hash, ...body } = { ...c, schema: monthlyCopiesContract.schema, total: units.length, items };
  return { ...body, hash: await documentHash(body) };
}
async function verifyLocal(rows, operation, target, context) {
  if (!operation) return { result: null, verification: null };
  const result = operation.result; await monthlyCopiesContract.validateResult(result, operation.query);
  if (!target || target.accountId !== result.accountId || target.staffId !== result.staffId || target.localStoreId !== result.localStoreId) changed();
  let reappeared = 0, markersMissing = 0, remaining = null;
  for (const proof of operation.monthProofs) {
    const fence = rows.find(r => r.id === localMonthlyFenceId(result.localStoreId, proof.month));
    try { await validateLocalMonthlyFences(fence ? [fence] : []);
      if (!fence || fence.cleanupRevision < proof.cleanupRevision || !fence.targets.some(t => t.staffId === target.staffId && t.accountId === target.accountId)) markersMissing++;
    } catch { markersMissing++; }
    for (const ref of proof.originals) {
      const row = rows.find(r => r.id === ref.id);
      try { await validateRetainedMonthlyReportHash(row?.retainedView);
        if (row.retainedView.originalRef.hash !== ref.hash || !localMonthlyReadable(row, rows) || monthlyReportData(row).staff.some(p => p.staffId === target.staffId)) reappeared++;
      } catch { reappeared++; }
    }
  }
  try { remaining = (await capture(rows, { ...result, target }, context)).length; } catch {}
  return { result, verification: { checkedAt: new Date().toISOString(), absent: reappeared === 0 && markersMissing === 0 && remaining !== null, reappeared, markersMissing, remaining } };
}
function localExchange(db, context, exchange) {
  return async request => {
    monthlyCopiesContract.validateRequest(request); const prefix = monthlyReportCleanupContract.prefix;
    if (request.action.endsWith("status")) {
      const remote = await exchange({ ...request, action: `${prefix}status` }), target = remote?.target;
      const scope = validateBusinessScope(remote?.scope, context, request.storeId); context.assertCurrent?.();
      if (scope.sourceStoreId !== context.actor.storeId || !cleanupExact(target, ["localStoreId", "staffId", "accountId", "linkRevision", "accountRevision", "authorizationVersion"])
        || target.localStoreId !== request.localStoreId || target.staffId !== request.staffId || ![target.localStoreId, target.staffId].every(cleanupOpaque)
        || !directoryId(target.accountId) || ![target.linkRevision, target.accountRevision, target.authorizationVersion].every(cleanupRevision)) changed();
      const rows = await records(db, context), operation = rows.find(r => r.id === opId(context, request.operationId));
      return { ...await verifyLocal(rows, operation, remote.target, context), scope: remote.scope };
    }
    const selection = request.plan ?? request;
    const remote = await exchange({ action: `${prefix}preview`, storeId: request.storeId, localStoreId: request.localStoreId, staffId: request.staffId,
      fromMonth: selection.fromMonth, toMonth: selection.toMonth, anchorDate: selection.anchorDate });
    if (validateBusinessScope(remote?.scope, context, request.storeId).sourceStoreId !== context.actor.storeId) changed(); await monthlyReportCleanupContract.validatePlan(remote.plan);
    await validateRetentionPolicy(remote.policy, businessBinding(context).organizationId, "monthly_report"); context.assertCurrent?.();
    if (remote.plan.target.localStoreId !== request.localStoreId || remote.plan.target.staffId !== request.staffId || remote.plan.policyHash !== remote.policy.hash
      || ["fromMonth", "toMonth", "anchorDate"].some(k => remote.plan[k] !== selection[k])) changed();
    const rows = await records(db, context), plan = await localPlan(rows, remote, context); await monthlyCopiesContract.validatePlan(plan);
    if (request.action.endsWith("preview")) return { plan, policy: remote.policy, scope: remote.scope };
    if (!retentionEqual(plan, request.plan)) changed();
    const units = (await capture(rows, plan, context)).slice(0, 100), writes = [], monthProofs = [], at = new Date().toISOString();
    for (const unit of units) {
      const targets = [...(unit.fence?.targets ?? []), { staffId: plan.target.staffId, accountId: plan.target.accountId }], cleanupRevision = (unit.fence?.cleanupRevision ?? 0) + 1;
      if (new Set(targets.map(t => t.staffId)).size !== targets.length) changed();
      const body = { id: localMonthlyFenceId(context.actor.storeId, unit.month), kind: "local-monthly-cleanup-fence", storeId: context.actor.storeId,
        month: unit.month, organizationId: plan.organizationId, sourceStoreId: plan.storeId, targets, cleanupRevision, operationId: request.operationId, at };
      writes.push({ ...body, hash: await documentHash(body) }); const originals = [];
      for (const row of unit.records) {
        const raw = row.retainedView ? row : { ...row, hash: await documentHash(row.report), receivedAt: row.createdAt };
        const body = retainedMonthlyReportBody(raw, cleanupRevision, targets), view = { ...body, hash: await documentHash(body) };
        const { report, retainedView, ...rest } = row; writes.push({ ...rest, retainedView: view, hash: view.hash, variant: "retained" });
        originals.push({ id: row.id, hash: view.originalRef.hash });
      }
      monthProofs.push({ month: unit.month, cleanupRevision, originals });
    }
    const body = { schema: monthlyCopiesContract.schema, operationId: request.operationId, organizationId: plan.organizationId, storeId: plan.storeId,
      localStoreId: plan.target.localStoreId, staffId: plan.target.staffId, accountId: plan.target.accountId, planHash: plan.hash, policyHash: plan.policyHash, policyRevision: plan.policyRevision,
      fromMonth: plan.fromMonth, toMonth: plan.toMonth, anchorDate: plan.anchorDate, deadline: plan.deadline, removed: plan.items.length, remainingAtExecution: plan.total - plan.items.length, at };
    const operation = { id: opId(context, request.operationId), kind: "local-monthly-cleanup-result", storeId: context.actor.storeId,
      query: { action: `${monthlyCopiesContract.prefix}status`, storeId: request.storeId, localStoreId: request.localStoreId, staffId: request.staffId, operationId: request.operationId },
      requestHash: await documentHash(request), result: { ...body, hash: await documentHash(body) }, monthProofs };
    const pending = rows.find(r => r.kind === monthlyCopiesContract.rowKind && r.request?.operationId === request.operationId);
    const capturedCase = rows.find(r => r.id === `employee-data-case:${JSON.stringify([context.actor.storeId, pending?.caseId])}`)?.value;
    if (!pending || !capturedCase || await documentHash(capturedCase) !== pending.caseProof) changed();
    const pendingId = pending.id;
    const check = await exchange({ action: `${prefix}preview`, storeId: request.storeId, localStoreId: request.localStoreId, staffId: request.staffId,
      fromMonth: selection.fromMonth, toMonth: selection.toMonth, anchorDate: selection.anchorDate });
    if (validateBusinessScope(check?.scope, context, request.storeId).sourceStoreId !== context.actor.storeId) changed(); await monthlyReportCleanupContract.validatePlan(check.plan);
    await validateRetentionPolicy(check.policy, businessBinding(context).organizationId, "monthly_report");
    if (!retentionEqual(check.plan.target, plan.target) || check.policy.hash !== plan.policyHash || check.plan.policyHash !== check.policy.hash || check.plan.deadline !== plan.deadline) changed();
    context.assertCurrent?.();
    const tx = db.transaction(S.businessOperations, "readwrite"), done = transactionDone(tx); done.catch(() => {});
    try {
      const store = tx.objectStore(S.businessOperations), current = await requestToPromise(store.index("storeId").getAll(context.actor.storeId));
      const relevant = r => r.kind === "report" || r.kind === "local-monthly-cleanup-fence" || r.id.startsWith("employee-data-case:");
      if (!retentionEqual(current.filter(relevant), rows.filter(relevant))) changed();
      const pending = current.find(r => r.id === pendingId), caseRow = current.find(r => r.id === `employee-data-case:${JSON.stringify([context.actor.storeId, pending?.caseId])}`)?.value;
      if (!pending || pending.state !== "pending" || !retentionEqual(pending.request, request) || caseRow?.revision !== pending.caseRevision
        || caseRow.state !== "reviewed" || caseRow.review?.decision !== "proceed" || caseRow.staffId !== request.staffId) changed();
      const old = current.find(r => r.id === operation.id);
      if (old) { if (old.requestHash !== operation.requestHash) changed(); }
      else { for (const row of writes) store.put(row); store.add(operation); }
      context.assertCurrent?.(); await done;
    } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
    return { ...await verifyLocal(await records(db, context), operation, plan.target, context), scope: remote.scope };
  };
}
export const loadEmployeeMonthlyCopiesCleanup = storage.load;
export const prepareEmployeeMonthlyCopiesCleanup = (db, input, context, exchange) => storage.prepare(db, input, context, localExchange(db, context, exchange));
export const executeEmployeeMonthlyCopiesCleanup = (db, input, context, exchange) => storage.execute(db, input, context, localExchange(db, context, exchange));
export const confirmEmployeeMonthlyCopiesCleanup = (db, id, context, exchange, retry = false) => storage.confirm(db, id, context, localExchange(db, context, exchange), retry);
