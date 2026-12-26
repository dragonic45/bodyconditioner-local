import { canonicalizeJson } from "./deviceSync.js";
import { normalizeCleanupRequest, customerDataRequestAdmissionHash } from "./customerDataRequestCleanup.js";
import { stableHash } from "./customerDataRequestLedger.js";

export const CUSTOMER_DATA_REQUEST_SYNC_SCHEMA = "customer-data-request-sync-v1";
export const CUSTOMER_DATA_REQUEST_REDACTED_ACK = "redacted_by_customer_request";
export const CUSTOMER_SALES_MANAGED_COPIES_SCHEMA = "customer-sales-managed-copies-v1";
const HASH = /^sha256:[A-Za-z0-9_-]{43}$/;
const key = target => JSON.stringify([target.storeName, target.recordId, target.field ?? null, target.hash]);
const positive = value => Number.isSafeInteger(value) && value > 0;
const fail = () => { throw Object.assign(new Error("고객정보 정리 근거의 매장·대상·처리 결과를 확인하지 못했습니다."), { code: "CUSTOMER_DATA_REQUEST_SYNC_INVALID" }); };

// This authorizes only exact, already-received managed copies. A sales target
// can remain pending in the workspace receipt: it is not a sales-ledger result.
function managedSalesCopies(source) {
  const targets = source.targets.filter(item => item.kind === "memoField"
    && item.customerId === source.customerId && (item.storeId == null || item.storeId === source.storeId)
    && positive(item.revision) && (item.storeName === "salesProposals" ? item.field === "decisionReason"
      : item.storeName === "salesLedgerEntries" && ["note", "reasonNote"].includes(item.field)))
    .map(({ storeName, recordId, field, revision, hash }) => ({ storeName, recordId, field, revision, hash }));
  return targets.length ? { schema: CUSTOMER_SALES_MANAGED_COPIES_SCHEMA,
    evidenceSource: "pc-request-manifest", managedCopiesOnly: true,
    requestId: source.requestId, requestHash: source.requestHash, targetHash: source.targetHash, targets } : null;
}

/** Only called with a stored authority request and its committed receipt.
 * No PIN, grant token, customer text or historical workspace is published. */
export function createCustomerDataRequestSyncBundle({ realmId, request, receipt, includeManagedSalesCopies = false }) {
  const source = normalizeCleanupRequest(request);
  const publicRequest = { ...source, requestedBy: {
    actorId: source.requestedBy.actorId, storeId: source.requestedBy.storeId, role: source.requestedBy.role,
  } };
  const target = item => ({ storeName: item.storeName, recordId: item.recordId, field: item.field ?? null,
    hash: item.hash, ...(item.reason ? { reason: item.reason } : {}) });
  const summary = receipt.summary;
  const salesCopies = includeManagedSalesCopies === true ? managedSalesCopies(source) : null;
  return {
    schema: CUSTOMER_DATA_REQUEST_SYNC_SCHEMA, realmId,
    storeId: source.storeId, customerId: source.customerId, request: publicRequest,
    ...(salesCopies ? { managedSalesCopies: salesCopies } : {}),
    receipt: {
      requestId: receipt.requestId, storeId: receipt.storeId, customerId: receipt.customerId,
      targetHash: receipt.targetHash, status: receipt.status, operationId: receipt.operationId,
      recordRevision: receipt.recordRevision, serverSeq: receipt.serverSeq,
      payloadHash: receipt.payloadHash, processedAtHub: receipt.processedAtHub,
      summary: {
        requestId: summary.requestId, storeId: summary.storeId, customerId: summary.customerId,
        targetHash: summary.targetHash, state: summary.state, processedCount: summary.processedCount,
        pendingCount: summary.pendingCount, processedTargets: summary.processedTargets.map(target),
        pendingTargets: summary.pendingTargets.map(target),
      },
    },
  };
}

/** Evidence arrives only through the authenticated sync/PC transport. Hashes
 * bind that evidence to its exact targets; they are not authorization alone. */
export async function validateCustomerDataRequestSyncBundle(bundle, expected = {}) {
  if (!bundle || bundle.schema !== CUSTOMER_DATA_REQUEST_SYNC_SCHEMA
    || !expected.realmId || !expected.storeId || bundle.realmId !== expected.realmId
    || bundle.storeId !== expected.storeId
    || (expected.customerId && bundle.customerId !== expected.customerId)
    || new TextEncoder().encode(canonicalizeJson(bundle)).byteLength > 1024 * 1024) fail();
  let request;
  try { request = normalizeCleanupRequest(bundle.request); } catch { fail(); }
  const receipt = bundle.receipt, summary = receipt?.summary;
  if (request.storeId !== bundle.storeId || request.customerId !== bundle.customerId
    || request.requestedBy.storeId !== request.storeId
    || receipt?.requestId !== request.requestId || receipt.storeId !== request.storeId
    || receipt.customerId !== request.customerId || receipt.targetHash !== request.targetHash
    || !["processed", "partial"].includes(receipt.status)
    || !positive(receipt.recordRevision) || !positive(receipt.serverSeq)
    || typeof receipt.operationId !== "string" || !receipt.operationId.trim()
    || !HASH.test(receipt.payloadHash) || !Number.isFinite(Date.parse(receipt.processedAtHub))
    || summary?.requestId !== request.requestId || summary.storeId !== request.storeId
    || summary.customerId !== request.customerId || summary.targetHash !== request.targetHash
    || summary.state !== receipt.status || !Array.isArray(summary.processedTargets)
    || !Array.isArray(summary.pendingTargets)
    || summary.processedCount !== summary.processedTargets.length
    || summary.pendingCount !== summary.pendingTargets.length
    || (receipt.status === "processed") !== (summary.pendingCount === 0)) fail();
  const targets = new Set(request.targets.map(key)), seen = new Set();
  for (const target of [...summary.processedTargets, ...summary.pendingTargets]) {
    const id = key(target);
    if (!targets.has(id) || seen.has(id)) fail();
    seen.add(id);
  }
  if (seen.size !== targets.size) fail();
  if (request.targetHash !== await stableHash({ version: 1, storeId: request.storeId,
    customerId: request.customerId, scope: request.scope, targets: request.targets })
    || request.requestHash !== await customerDataRequestAdmissionHash(request, request.requestedBy, request.deviceId)) fail();
  const hasSalesCopies = Object.hasOwn(bundle, "managedSalesCopies");
  if (hasSalesCopies) {
    const expectedCopies = managedSalesCopies(request);
    if (!expectedCopies || canonicalizeJson(bundle.managedSalesCopies) !== canonicalizeJson(expectedCopies)) fail();
  }
  // An old peer's missing proof must remain missing, even when its request
  // contains sales targets. Validation cannot grant new cleanup authority.
  return createCustomerDataRequestSyncBundle({ realmId: bundle.realmId, request, receipt,
    includeManagedSalesCopies: hasSalesCopies });
}

export function customerDataRequestIds(value) {
  const ids = value?.customerDataRequestIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => typeof id !== "string" || !id.trim())
    || new Set(ids).size !== ids.length) fail();
  return ids;
}
