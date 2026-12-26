import { canonicalizeJson } from "./deviceSync.js";
import { stableHash } from "./customerDataRequestLedger.js";
import { isBenefitCustomerMemoTarget } from "./benefitCustomerMemoCleanup.js";

const SALES_STORES = new Set(["salesProposals", "salesLedgerEntries"]);
const key = target => canonicalizeJson([target.storeName, target.recordId, target.field ?? null, target.hash]);
const same = (left, right) => canonicalizeJson(left) === canonicalizeJson(right);
const fail = () => { throw Object.assign(new Error("요청 대상과 영역별 처리 근거가 일치하지 않습니다."), { code: "CUSTOMER_DATA_REQUEST_AREA_RECEIPT_INVALID" }); };
const changed = () => { throw Object.assign(new Error("기존 영역별 처리 근거를 되돌리는 결과입니다."), { code: "CUSTOMER_DATA_REQUEST_AREA_RECEIPT_CHANGED" }); };
const minimal = target => ({ storeName: target.storeName, recordId: target.recordId, field: target.field ?? null, hash: target.hash,
  ...(target.reason ? { reason: ["not_in_ledger", "target_stale", "scope_mismatch"].includes(target.reason) ? target.reason : "pending" } : {}) });

/** The caller validates the financial proof through its own authority contract.
 * Store a small summary separately from the workspace revision and payload hash. */
export async function summarizeCustomerDataRequestBenefitArea(request, receipt) {
  if (receipt == null) return null;
  const scope = ["requestId", "storeId", "customerId", "targetHash", "requestHash"];
  if (scope.some(field => receipt[field] !== request[field]) || !["partial", "processed"].includes(receipt.state)
    || !Array.isArray(receipt.processedTargets) || !Array.isArray(receipt.pendingTargets)
    || !Array.isArray(receipt.proof?.passes) || !receipt.proof.passes.length
    || typeof receipt.processedAt !== "string" || !Number.isFinite(Date.parse(receipt.processedAt))) fail();
  const targets = new Set(request.targets.filter(isBenefitCustomerMemoTarget).map(key));
  const seen = new Set();
  for (const target of [...receipt.processedTargets, ...receipt.pendingTargets]) {
    const id = key(target);
    if (!targets.has(id) || seen.has(id)) fail();
    seen.add(id);
  }
  if (!targets.size || seen.size !== targets.size || (receipt.state === "processed") !== (receipt.pendingTargets.length === 0)) fail();
  return { ...Object.fromEntries(scope.map(field => [field, request[field]])), state: receipt.state,
    processedAt: receipt.processedAt, processedTargets: receipt.processedTargets.map(minimal), pendingTargets: receipt.pendingTargets.map(minimal),
    proofPassHashes: await Promise.all(receipt.proof.passes.map(pass => stableHash(pass))) };
}

/** Partial results may grow by appending proven passes. Older concurrent
 * responses and a missing area never replace a newer durable result. */
export function mergeCustomerDataRequestBenefitArea(previous, incoming) {
  if (!previous) return incoming;
  if (!incoming) changed();
  if (same(previous, incoming)) return previous;
  if (["requestId", "storeId", "customerId", "targetHash", "requestHash"].some(field => previous[field] !== incoming[field])) changed();
  const prefix = (first, second) => Array.isArray(first) && Array.isArray(second) && first.length <= second.length
    && first.every((hash, index) => hash === second[index]);
  const previousDone = new Set(previous.processedTargets.map(key)), incomingDone = new Set(incoming.processedTargets.map(key));
  if (prefix(incoming.proofPassHashes, previous.proofPassHashes)
    && [...incomingDone].every(id => previousDone.has(id))) return previous;
  if (previous.state === "processed" || !prefix(previous.proofPassHashes, incoming.proofPassHashes)
    || incoming.proofPassHashes.length <= previous.proofPassHashes.length
    || [...previousDone].some(id => !incomingDone.has(id))) changed();
  return incoming;
}

/** Completion in one authority is not evidence for another store. Local and
 * connected-device completion are intentionally not derived here. */
export function summarizeCustomerDataRequestPcAreas(request, workspaceReceipt, benefitReceipt, localSalesReceipt = null) {
  const workspaceDone = new Map((workspaceReceipt?.processedTargets ?? []).map(target => [key(target), target]));
  if ([...workspaceDone.values()].some(target => isBenefitCustomerMemoTarget(target) || SALES_STORES.has(target.storeName))) fail();
  const benefitDone = new Map((benefitReceipt?.processedTargets ?? []).map(target => [key(target), target]));
  const workspacePending = new Map((workspaceReceipt?.pendingTargets ?? []).map(target => [key(target), target]));
  const benefitPending = new Map((benefitReceipt?.pendingTargets ?? []).map(target => [key(target), target]));
  const salesDone = new Map((localSalesReceipt?.processedTargets ?? []).map(target => [key(target), target]));
  const salesPending = new Map((localSalesReceipt?.pendingTargets ?? []).map(target => [key(target), target]));
  const processedTargets = [], pendingTargets = [];
  for (const target of request.targets) {
    const isBenefit = isBenefitCustomerMemoTarget(target), isSales = SALES_STORES.has(target.storeName), id = key(target);
    const processed = (isSales ? salesDone : isBenefit ? benefitDone : workspaceDone).get(id);
    if (processed) processedTargets.push(minimal(processed));
    else {
      const pending = (isSales ? salesPending : isBenefit ? benefitPending : workspacePending).get(id);
      pendingTargets.push({ ...minimal(target), reason: pending?.reason ?? "area_unverified" });
    }
  }
  return { state: pendingTargets.length ? "partial" : "processed", processedCount: processedTargets.length,
    pendingCount: pendingTargets.length, processedTargets, pendingTargets };
}
