import { cleanupExact, cleanupOpaque, cleanupRevision } from "./employeeCleanupContract.js";
import { documentHash, documentHashValid } from "./headquartersDocuments.js";
import { validDataCaseId, validDataCaseTime } from "./employeeDataCases.js";
import { validateRetainedMonthlyReportHash } from "./employeeMonthlyReportCleanup.js";
import { validateRetainedDailyCloseHash } from "./employeeDailyCloseCleanup.js";
export const FINANCIAL_PROOF_SCHEMA = "BC-FINANCIAL-CLEANUP-PROOF-1";
export const FINANCIAL_PROOF_ACTIONS = Object.freeze({ monthly: "employeeData.monthlyCopies.proof", daily: "employeeData.dailyCopies.proof" });
export const financialCopyFenceId = (pcStoreId, org, storeId, sourceStoreId, kind, period) => `financial-copy-fence:${JSON.stringify([pcStoreId, org, storeId, sourceStoreId, kind, period])}`;
const fail = () => { throw Object.assign(new Error("금융 사본 정리의 실행 증명·출처·검증값을 확인해주세요."), { code: "FINANCIAL_COPY_PROOF_INVALID" }); };
export function validateFinancialProofRequest(request) {
  if (!cleanupExact(request, ["action", "storeId", "afterKey"]) || !Object.values(FINANCIAL_PROOF_ACTIONS).includes(request.action) || !cleanupOpaque(request.storeId)
    || request.afterKey !== null && !documentHashValid(request.afterKey)) fail(); return request;
}
export async function validateFinancialCleanupProof(proof, organizationId, storeId, kind) {
  if (!cleanupExact(proof, ["schema", "organizationId", "storeId", "kind", "checkedAt", "units", "unverified", "nextAfterKey", "hash"])
    || proof.schema !== FINANCIAL_PROOF_SCHEMA || proof.organizationId !== organizationId || proof.storeId !== storeId || proof.kind !== kind || !validDataCaseTime(proof.checkedAt)
    || !Array.isArray(proof.units) || proof.units.length > 100 || !Number.isSafeInteger(proof.unverified) || proof.unverified < 0
    || proof.nextAfterKey !== null && !documentHashValid(proof.nextAfterKey) || !documentHashValid(proof.hash)) fail();
  const seen = new Set();
  for (const unit of proof.units) {
    if (!cleanupExact(unit, ["kind", "sourceStoreId", "period", "cleanupRevision", "targets", "operationId", "at", "views", "hash"])
      || unit.kind !== kind || !cleanupOpaque(unit.sourceStoreId) || !(kind === "monthly" ? /^\d{4}-(0[1-9]|1[0-2])$/ : /^\d{4}-\d\d-\d\d$/).test(unit.period)
      || !cleanupRevision(unit.cleanupRevision) || !validDataCaseId(unit.operationId) || !validDataCaseTime(unit.at)
      || !Array.isArray(unit.targets) || !unit.targets.length || unit.targets.some(t => !cleanupExact(t, ["staffId", "accountId"]) || !cleanupOpaque(t.staffId) || !cleanupOpaque(t.accountId))
      || new Set(unit.targets.map(t => t.staffId)).size !== unit.targets.length || !Array.isArray(unit.views) || !unit.views.length || !documentHashValid(unit.hash)) fail();
    const key = JSON.stringify([unit.sourceStoreId, unit.period]); if (seen.has(key)) fail(); seen.add(key);
    const refs = new Set();
    for (const view of unit.views) {
      if (kind === "monthly") await validateRetainedMonthlyReportHash(view); else await validateRetainedDailyCloseHash(view);
      const staff = kind === "monthly" ? view.report.staff : view.snapshot.staff;
      if (view.storeId !== unit.sourceStoreId || (view.month ?? view.businessDate) !== unit.period || view.cleanupRevision !== unit.cleanupRevision
        || staff.some(p => unit.targets.some(t => t.staffId === p.staffId))
        || kind === "daily" && view.confirmedBy && unit.targets.some(t => [t.staffId, t.accountId].includes(view.confirmedBy.accountId)) || refs.has(view.originalRef.id)) fail();
      refs.add(view.originalRef.id);
    }
    const { hash, ...body } = unit; if (await documentHash(body) !== hash) fail();
  }
  const { hash, ...body } = proof; if (await documentHash(body) !== hash) fail(); return proof;
}
