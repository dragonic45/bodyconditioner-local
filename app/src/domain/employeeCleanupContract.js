import { directoryId } from "./headquartersDirectory.js";
import { documentHash, documentHashValid } from "./headquartersDocuments.js";
import { validDataCaseId, validDataCaseTime, dataCaseFail } from "./employeeDataCases.js";
import { retentionDeadline } from "./employeeRetention.js";

export const cleanupExact = (v, keys) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).sort().join() === [...keys].sort().join();
export const cleanupOpaque = v => typeof v === "string" && !!v.trim() && v.length <= 256 && !/[\u0000-\u001f\u007f]/.test(v);
export const cleanupRevision = v => Number.isSafeInteger(v) && v > 0;
const month = v => typeof v === "string" && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(v);

// Shared mechanics, but each purpose retains a distinct action, schema, policy
// and strict item shape. A notice plan can never authorize an activity cleanup.
export function createEmployeeCleanupContract({ prefix, schema, policyGroup, rowKind, caseGroup = "receipts", errorPrefix, label, validateItem, itemKey }) {
  const limit = 100, invalid = () => dataCaseFail(`${label} 정리의 대상·기준·결과를 확인할 수 없습니다.`, `${errorPrefix}_INVALID`);
  const selection = v => { if (!month(v.fromMonth) || !month(v.toMonth) || v.fromMonth > v.toMonth) invalid(); retentionDeadline(v.anchorDate, 0); };
  function validatePlanShape(p) {
    if (!cleanupExact(p, ["schema", "organizationId", "storeId", "target", "fromMonth", "toMonth", "anchorDate", "deadline", "policyHash", "policyRevision", "total", "items", "hash"])
      || p.schema !== schema || !directoryId(p.organizationId) || !directoryId(p.storeId)
      || !cleanupExact(p.target, ["localStoreId", "staffId", "accountId", "linkRevision", "accountRevision", "authorizationVersion"])
      || !cleanupOpaque(p.target.localStoreId) || !cleanupOpaque(p.target.staffId) || !directoryId(p.target.accountId)
      || ![p.target.linkRevision, p.target.accountRevision, p.target.authorizationVersion, p.policyRevision].every(cleanupRevision)
      || !documentHashValid(p.policyHash) || !documentHashValid(p.hash) || !Number.isSafeInteger(p.total) || p.total < 0
      || !Array.isArray(p.items) || p.items.length !== Math.min(p.total, limit)) invalid();
    selection(p); retentionDeadline(p.deadline, 0);
    let previous = null;
    for (const item of p.items) {
      if (!validateItem(item) || previous !== null && itemKey(item) <= previous) invalid();
      previous = itemKey(item);
    }
    return p;
  }
  function validateRequest(v) {
    const fields = { preview: ["fromMonth", "toMonth", "anchorDate"], execute: ["operationId", "plan", "confirmed", "noExceptions"], status: ["operationId"] };
    const action = v?.action?.slice(prefix.length);
    if (!v?.action?.startsWith(prefix) || !Object.hasOwn(fields, action)
      || !cleanupExact(v, ["action", "storeId", "localStoreId", "staffId", ...fields[action]])
      || !directoryId(v.storeId) || !cleanupOpaque(v.localStoreId) || !cleanupOpaque(v.staffId)) invalid();
    if (action === "preview") selection(v); else if (!validDataCaseId(v.operationId)) invalid();
    if (action === "execute") {
      validatePlanShape(v.plan);
      if (v.confirmed !== true || v.noExceptions !== true || v.plan.storeId !== v.storeId
        || v.plan.target.localStoreId !== v.localStoreId || v.plan.target.staffId !== v.staffId || !v.plan.items.length) invalid();
    }
    return v;
  }
  async function validatePlan(p) { validatePlanShape(p); const { hash, ...body } = p; if (await documentHash(body) !== hash) invalid(); return p; }
  async function validateResult(r, request) {
    if (!cleanupExact(r, ["schema", "operationId", "organizationId", "storeId", "localStoreId", "staffId", "accountId", "planHash", "policyHash", "policyRevision", "fromMonth", "toMonth", "anchorDate", "deadline", "removed", "remainingAtExecution", "at", "hash"])
      || r.schema !== schema || r.operationId !== request.operationId || r.storeId !== request.storeId
      || r.localStoreId !== request.localStoreId || r.staffId !== request.staffId || !directoryId(r.organizationId) || !directoryId(r.accountId)
      || !cleanupRevision(r.policyRevision) || ![r.planHash, r.policyHash, r.hash].every(documentHashValid) || !validDataCaseTime(r.at)
      || !cleanupRevision(r.removed) || r.removed > limit || !Number.isSafeInteger(r.remainingAtExecution) || r.remainingAtExecution < 0) invalid();
    selection(r); retentionDeadline(r.deadline, 0);
    const { hash, ...body } = r; if (await documentHash(body) !== hash) invalid();
    if (request.plan && (r.planHash !== request.plan.hash || r.removed !== request.plan.items.length)) invalid();
    return r;
  }
  return Object.freeze({ prefix, schema, policyGroup, rowKind, caseGroup, errorPrefix, label, limit, validateRequest, validatePlanShape, validatePlan, validateResult });
}
