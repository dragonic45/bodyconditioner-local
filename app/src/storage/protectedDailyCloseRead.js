import { assertBusinessActor } from "../domain/businessOperations.js";
import { FINANCIAL_PROOF_ACTIONS } from "../domain/financialCleanupProof.js";
import { receiveDailyCloses } from "./dailyCloseDb.js";
import { withFinancialCleanupProofs } from "./financialCopiesCleanupDb.js";
import { validateBusinessScope } from "../domain/headquartersBusinessScope.js";

const invalidBatch = () => { throw Object.assign(new Error("매장별 마감 응답을 확인하지 못했습니다. 다시 확인해주세요."), { code: "HQ_BUSINESS_RESPONSE_INVALID" }); };
const batchKeys = value => value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value).sort().join() : "";
export function validateDailyCloseBatch(response, storeIds, context) {
  if (batchKeys(response) !== "schema,stores" || response.schema !== "BC-HQ-DAILY-CLOSE-BATCH-1"
    || !Array.isArray(response.stores) || response.stores.length !== storeIds.length) invalidBatch();
  for (let index = 0; index < storeIds.length; index++) {
    const item = response.stores[index];
    if (batchKeys(item) !== "dailyCleanupProof,days,scope" || !Array.isArray(item.days)) invalidBatch();
    validateBusinessScope(item.scope, context, storeIds[index]);
  }
  return response.stores;
}

export async function receiveProtectedDailyClosesForStores(db, storeIds, context, exchange) {
  assertBusinessActor(context, { hq: true });
  let received = 0;
  if (!context.centralBusiness || storeIds.length < 2) {
    for (const storeId of storeIds) received += await receiveProtectedDailyCloses(db, storeId, context, exchange);
    return received;
  }
  for (let offset = 0; offset < storeIds.length; offset += 3) {
    const group = storeIds.slice(offset, offset + 3);
    received += await withFinancialCleanupProofs(db, group, context, "daily", async receiveProof => {
      let batch;
      const readBatch = async () => {
        let response;
        try { response = await exchange({ action: "closes.list", storeId: group[0], storeIds: group }); }
        catch (error) {
          context.assertCurrent?.();
          // Only explicit protocol support/size results permit fresh single
          // reads. Never retry authorization, CAS or an uncertain transport.
          if (["HQ_CLOSE_BATCH_UNSUPPORTED", "HQ_CLOSE_BATCH_TOO_LARGE"].includes(error.code)) return null;
          throw error;
        }
        context.assertCurrent?.();
        return validateDailyCloseBatch(response, group, context);
      };
      const groupedExchange = async request => {
        context.assertCurrent?.();
        if (request.action === "closes.list" && group.includes(request.storeId)) {
          batch ??= readBatch();
          const stores = await batch; context.assertCurrent?.();
          if (stores) return stores[group.indexOf(request.storeId)];
        }
        return exchange(request);
      };
      let count = 0;
      for (const storeId of group) {
        count += await receiveProtectedDailyClosesLocked(db, storeId, context, groupedExchange, receiveProof);
        context.assertCurrent?.();
      }
      return count;
    });
  }
  return received;
}

// One response belongs only to this read. All proof validation, local cleanup
// CAS, original/hash checks and identity checks remain in the existing paths.
export async function receiveProtectedDailyCloses(db, storeId, context, exchange) {
  assertBusinessActor(context, { hq: true });
  if (!context.centralBusiness) return receiveDailyCloses(db, storeId, context, exchange);
  return withFinancialCleanupProofs(db, [storeId], context, "daily", receiveProof =>
    receiveProtectedDailyClosesLocked(db, storeId, context, exchange, receiveProof));
}
async function receiveProtectedDailyClosesLocked(db, storeId, context, exchange, receiveProof) {
  let first = true, bundled = null;
  const proofExchange = async request => {
    context.assertCurrent?.();
    if (first && request.action === FINANCIAL_PROOF_ACTIONS.daily && request.storeId === storeId && request.afterKey === null) {
      first = false;
      const response = await exchange({ action: "closes.list", storeId }); context.assertCurrent?.();
      if (Object.hasOwn(response ?? {}, "dailyCleanupProof")) {
        bundled = structuredClone(response);
        return { proof: bundled.dailyCleanupProof, scope: bundled.scope };
      }
      // A legacy server has no combined proof. Discard its earlier rows and
      // retain the original proof -> fresh closes ordering, without using an
      // absent/malformed proof as permission to accept originals.
    }
    return exchange(request);
  };
  try {
    // Start inside the existing serialized proof path, including its failed
    // attempt receipt. No close can be accepted before every proof page passes.
    await receiveProof(storeId, proofExchange); context.assertCurrent?.();
    return await receiveDailyCloses(db, storeId, context, request => {
      context.assertCurrent?.();
      if (bundled && request.action === "closes.list" && request.storeId === storeId) {
        const response = bundled; bundled = null; return response;
      }
      return exchange(request);
    });
  } finally { bundled = null; }
}
