import { STORE_NAMES as S } from "../domain/clinic.js";
import { canonicalizeJson as json } from "../domain/deviceSync.js";
import { normalizeCleanupRequest } from "../domain/customerDataRequestCleanup.js";
import { customerDataRequestMemoHashPayload, requireCustomerDataRequestDirector } from "../domain/customerDataRequestLedger.js";
import { customerDataRequestReplayFingerprint } from "../domain/customerDataRequestFingerprint.js";
import { dailyCloseTextHash } from "../domain/dailyCloseSourceBasis.js";
import { summarizeCustomerDataRequestPcAreas } from "../domain/customerDataRequestAreaSummary.js";
import { requestToPromise as req, transactionDone } from "./clinicDb.js";

const stores = [S.customers, S.customerDataRequests, S.salesProposals, S.salesLedgerEntries, S.syncOutbox, S.syncMeta];
const salesStores = new Set([S.salesProposals, S.salesLedgerEntries]);
const key = target => json([target.storeName, target.recordId, target.field, target.hash]);
const same = (a, b) => json(a) === json(b);
const fail = code => { throw Object.assign(new Error("판매 메모의 요청 대상과 처리 근거를 다시 확인해주세요."), { code }); };
const minimal = (target, reason = null) => ({ storeName: target.storeName, recordId: target.recordId, field: target.field, hash: target.hash,
  ...(reason ? { reason } : {}) });
const inScope = (row, request) => row?.storeId === request.storeId && row?.customerId === request.customerId;
const metaId = requestId => `customer-data-request-sales-cleanup:${requestId}`;
function current(context, request) {
  const actor = requireCustomerDataRequestDirector(context.actor);
  if (actor.storeId !== request.storeId || !context.realmId || !context.deviceId || typeof context.assertCurrent !== "function") {
    fail("CUSTOMER_DATA_REQUEST_CURRENT_PC_REQUIRED");
  }
  const result = context.assertCurrent();
  if (result?.then) { Promise.resolve(result).catch(() => undefined); fail("CUSTOMER_DATA_REQUEST_CURRENT_PC_REQUIRED"); }
  if (result === false) fail("CUSTOMER_DATA_REQUEST_CURRENT_PC_REQUIRED");
  return actor;
}
function memoHash(record, target, request) {
  const hex = dailyCloseTextHash(json(customerDataRequestMemoHashPayload(target.storeName, record, target.field,
    { customerStoreId: request.storeId })));
  return `sha256:${btoa(String.fromCharCode(...hex.match(/../g).map(part => parseInt(part, 16))))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
}
function projectRecord(record, targets) {
  const next = { ...record };
  for (const target of targets) next[target.field] = null;
  if (typeof next.requestFingerprint === "string") next.requestFingerprint = customerDataRequestReplayFingerprint(next.requestFingerprint);
  return next;
}

// Only exact selected record copies are projected. Related corrections have
// their own IDs and new reasons; they are not descendants to erase wholesale.
function projectCopy(value, targets, request, storeName = null) {
  const pending = new Set();
  let changed = false;
  function visit(node, inherited = {}) {
    if (Array.isArray(node)) return node.map(child => visit(child, inherited));
    if (!node || typeof node !== "object") return node;
    const scope = { storeId: node.storeId ?? inherited.storeId, customerId: node.customerId ?? inherited.customerId,
      storeName: node.storeName ?? inherited.storeName };
    let next = { ...node };
    for (const target of targets) {
      const recordShape = target.storeName === S.salesProposals ? typeof node.status === "string" : typeof node.action === "string";
      if (!recordShape || node.id !== target.recordId || !inScope(scope, request)
        || (scope.storeName && scope.storeName !== target.storeName) || !Object.hasOwn(node, target.field)) continue;
      if (node[target.field] != null && memoHash(node, target, request) !== target.hash) { pending.add(key(target)); continue; }
      const projected = projectRecord(next, [target]);
      if (!same(projected, next)) changed = true;
      next = projected;
    }
    for (const [field, child] of Object.entries(next)) {
      if (["dataRequestRedaction", "dataRequestRedactions"].includes(field)) continue;
      next[field] = visit(child, scope);
    }
    return next;
  }
  return { value: visit(value, { storeName }), changed, pending };
}

/** A frozen manager request acknowledged by the PC authorizes this separate
 * local sales area. The workspace receipt never claims the sales rows changed.
 * Originals, common copies, replay guards and the local result commit together. */
export async function applyCustomerDataRequestSalesCleanup(db, { request, receipt, workspaceLocal } = {}, context = {}) {
  const normalized = normalizeCleanupRequest(request);
  const targets = normalized.targets.filter(target => salesStores.has(target.storeName));
  if (!targets.length) return null;
  const actor = current(context, normalized);
  const processedAt = new Date(context.now ?? Date.now()).toISOString();
  const tx = db.transaction(stores, "readwrite"), done = transactionDone(tx); done.catch(() => undefined);
  try {
    const requests = tx.objectStore(S.customerDataRequests), meta = tx.objectStore(S.syncMeta);
    const [latest, customer, prior] = await Promise.all([
      req(requests.get(normalized.requestId)), req(tx.objectStore(S.customers).get(normalized.customerId)), req(meta.get(metaId(normalized.requestId))),
    ]);
    if (!latest || latest.deletedAt || !same(normalizeCleanupRequest(latest), normalized)
      || latest.executionRealmId !== context.realmId || customer?.storeId !== normalized.storeId || customer.deletedAt
      || !receipt || receipt.requestId !== normalized.requestId || receipt.targetHash !== normalized.targetHash
      || receipt.storeId !== normalized.storeId || receipt.customerId !== normalized.customerId
      || !same(latest.result?.pcHubReceipt, receipt)) fail("CUSTOMER_DATA_REQUEST_SALES_AUTHORITY_INVALID");
    if (prior && (prior.requestHash !== normalized.requestHash || prior.targetHash !== normalized.targetHash
      || prior.realmId !== context.realmId || prior.storeId !== normalized.storeId || prior.customerId !== normalized.customerId)) {
      fail("CUSTOMER_DATA_REQUEST_REQUEST_REUSED");
    }
    current(context, normalized);
    const originalDone = new Map((prior?.summary?.processedRequestTargets ?? []).map(target => [key(target), target]));
    const pending = new Map(), groups = new Map();
    for (const target of targets) {
      const id = json([target.storeName, target.recordId]);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(target);
    }
    for (const group of groups.values()) {
      const store = tx.objectStore(group[0].storeName), record = await req(store.get(group[0].recordId));
      const ready = [];
      for (const target of group) {
        if (!record || !inScope(record, normalized)) {
          if (!originalDone.has(key(target))) pending.set(key(target), minimal(target, record ? "scope_mismatch" : "not_in_ledger"));
          continue;
        }
        if (originalDone.has(key(target)) && record[target.field] == null) continue;
        if (!Object.hasOwn(record, target.field) || memoHash(record, target, normalized) !== target.hash) {
          pending.set(key(target), minimal(target, "target_stale")); continue;
        }
        ready.push(target); originalDone.set(key(target), { ...target, revision: record.revision ?? 0 });
      }
      if (ready.length) await req(store.put(projectRecord(record, ready)));
    }

    const readyTargets = targets.filter(target => originalDone.has(key(target)));
    const [outbox, editResults] = await Promise.all([req(tx.objectStore(S.syncOutbox).getAll()), req(meta.getAll())]);
    for (const row of outbox) {
      if (!salesStores.has(row.storeName) || row.storeId !== normalized.storeId) continue;
      const projected = projectCopy(row.payload, readyTargets, normalized, row.storeName);
      for (const id of projected.pending) pending.set(id, minimal(originalDone.get(id), "copy_changed"));
      if (!projected.changed) continue;
      await req(tx.objectStore(S.syncOutbox).put({ ...row, payload: projected.value, automaticTransmissionAllowed: false,
        transmissionBlockedReason: "customer_data_request_cleanup_pending",
        status: ["pending", "staged"].includes(row.status) ? "blocked_customer_data_request" : row.status,
        customerDataRequestCleanupPending: true, customerDataRequestCleanupRequestId: normalized.requestId,
        customerDataRequestCleanupUpdatedAt: processedAt }));
    }
    for (const row of editResults) {
      if (!String(row.id).startsWith("das-edit:") || !row.result) continue;
      const projected = projectCopy(row.result, readyTargets, normalized);
      for (const id of projected.pending) pending.set(id, minimal(originalDone.get(id), "copy_changed"));
      if (!projected.changed) continue;
      await req(meta.put({ ...row, result: { ...projected.value, customerDataRequestRedacted: true },
        customerDataRequestCleanupPending: true, customerDataRequestCleanupRequestId: normalized.requestId,
        customerDataRequestCleanupUpdatedAt: processedAt }));
    }
    const local = { state: pending.size ? "partial" : "applied", requestId: normalized.requestId, requestHash: normalized.requestHash,
      targetHash: normalized.targetHash, storeId: normalized.storeId, customerId: normalized.customerId, processedAt,
      processedTargets: targets.filter(target => !pending.has(key(target))).map(target => minimal(target)), pendingTargets: [...pending.values()] };
    local.processedCount = local.processedTargets.length; local.pendingCount = local.pendingTargets.length;
    await req(meta.put({ id: metaId(normalized.requestId), kind: "customer-data-request-sales-cleanup", ...local,
      realmId: context.realmId, actorId: actor.actorId, deviceId: context.deviceId,
      // Original cleanup remains a write guard even while a copy is pending.
      summary: { ...local, processedRequestTargets: [...originalDone.values()] } }));
    const summary = summarizeCustomerDataRequestPcAreas(normalized, workspaceLocal, latest.result?.localBenefitCleanup, local);
    await req(requests.put({ ...latest, state: "pending", completedAt: null, updatedAt: processedAt,
      result: { ...latest.result, state: "pending", localSalesCleanup: local,
        indexedDbAreaSummary: summary, indexedDbState: summary.pendingCount ? "partial" : "applied",
        localStoreState: "pending", connectedDeviceState: latest.result?.connectedDeviceState ?? "unverified" } }));
    current(context, normalized); await done;
    return local;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => undefined); throw error; }
}
