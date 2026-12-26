import { STORE_NAMES as S } from "../domain/clinic.js";
import { canonicalizeJson as json } from "../domain/deviceSync.js";
import { normalizeActor } from "../domain/returnCyclesBenefits.js";
import { createBenefitMemoCleanupRepresentation, projectBenefitMemoCleanupValue, sameBenefitValueAfterMemoCleanup } from "../domain/benefitCustomerMemoCleanup.js";
import { benefitReplicaScopeKey, benefitReplicaRecordKey, benefitReplicaHead, prepareBenefitReplicaResponse,
  buildBenefitReplicaView, failBenefitReplica as fail } from "../domain/benefitSyncReplica.js";
import { requestToPromise as req, transactionDone } from "./clinicDb.js";
import { prepareBenefitWrite } from "./benefitWriteDb.js";
import { applyBenefitMemoCleanupCheckedInTransaction } from "./benefitCustomerMemoCleanupDb.js";

const receiveStores = [S.benefitSyncReceipts, S.benefitSyncHeads, S.benefitSyncEvents, S.benefitSyncState];
const localStores = [S.customers, S.benefitAccounts, S.benefitLedgerEntries, S.benefitTransactions, S.benefitBaselineReviews, S.bundlePurchases, S.bundleEvents];
const same = (a, b) => json(a) === json(b);
const scoped = (tx, name, scopeKey) => req(tx.objectStore(name).index("scopeKey").getAll(scopeKey));
const local = (tx, name, customerId) => req(tx.objectStore(name).index("customerId").getAll(customerId));
const scopeFor = (identity, customerId) => ({ realmId: identity.realmId, storeId: identity.storeId, customerId });
const checkSync = fn => {
  const result = fn();
  if (result?.then) { Promise.resolve(result).catch(() => undefined); fail("BENEFIT_CURRENT_SESSION_REQUIRED"); }
  if (result === false) fail("BENEFIT_CURRENT_SESSION_REQUIRED");
};
const bindingKey = "benefit-replica-profile";
async function checkBinding(tx, identity, create = false) {
  const store = tx.objectStore(S.benefitSyncState), saved = await req(store.get(bindingKey));
  if (saved && !same(saved.identity, identity)) fail("BENEFIT_REPLICA_PROFILE_CHANGED");
  if (!saved && create) await req(store.add({ id: bindingKey, scopeKey: "@profile", kind: "benefit-profile", identity }));
}

async function loadState(tx, scope) {
  const key = benefitReplicaScopeKey(scope);
  const [heads, receipts, state, transactions, accounts, entries, events] = await Promise.all([
    scoped(tx, S.benefitSyncHeads, key), scoped(tx, S.benefitSyncReceipts, key), req(tx.objectStore(S.benefitSyncState).get(key)),
    local(tx, S.benefitTransactions, scope.customerId), local(tx, S.benefitAccounts, scope.customerId), local(tx, S.benefitLedgerEntries, scope.customerId),
    scoped(tx, S.benefitSyncEvents, key),
  ]);
  return { heads, receipts, state, transactions, accounts, entries, events };
}
function view(scope, loaded) {
  return { ...buildBenefitReplicaView({ scope, ...loaded, complete: loaded.state?.complete === true }),
    cursor: loaded.state?.cursor ?? 0, highWater: loaded.state?.highWater ?? 0 };
}
async function checkCustomer(tx, scope) {
  const customer = await req(tx.objectStore(S.customers).get(scope.customerId));
  if (!customer || customer.deletedAt || customer.storeId !== scope.storeId || customer.synthetic !== true) fail("BENEFIT_CUSTOMER_NOT_READY");
}
function receiptTransactionCleanup(row, tx) {
  const covered = row?.receipt?.coveredTransactions?.find(value => value.transactionId === tx?.id);
  if (!row?.cleanupRepresentation || !covered) return null;
  return { representation: row.cleanupRepresentation.representation, proof: {
    ...row.cleanupRepresentation.proof,
    kind: "transaction",
    recordId: tx.id,
    originalFingerprint: covered.fingerprint,
  } };
}

function cleanupForOutboundReceipt(row, kind, original) {
  if (!row?.cleanupRepresentation) return null;
  if (row.kind === kind && row.original?.id === original?.id) return row.cleanupRepresentation;
  if (kind === "transaction" && row.kind === "baseline"
    && row.selected?.transactions?.some(value => value.id === original?.id)) return receiptTransactionCleanup(row, original);
  return null;
}

async function outboundRecordFromReceipt(row, kind, original, scope) {
  const cleanup = cleanupForOutboundReceipt(row, kind, original);
  if (!cleanup) return null;
  return createBenefitMemoCleanupRepresentation(original, {
    cleanup,
    realmId: scope.realmId,
    storeId: scope.storeId,
    customerId: scope.customerId,
    kind,
    recordId: original.id,
    fingerprint: cleanup.proof.originalFingerprint ?? row.receipt?.fingerprint,
  });
}

async function withOutboundCleanup(scope, original, kind, receipts) {
  for (const row of receipts) {
    const envelope = await outboundRecordFromReceipt(row, kind, original, scope);
    if (envelope) return envelope;
  }
  return original;
}

function checkOriginals(rows, transactions, reviews, cleanup = null) {
  const known = new Map(), cleanups = new Map();
  const put = (kind, original, cleanup = null) => {
    const key = json([kind, original.id]);
    if (known.has(key) && !sameBenefitValueAfterMemoCleanup(known.get(key), original, cleanups.get(key) ?? null)
      && !sameBenefitValueAfterMemoCleanup(original, known.get(key), cleanup)) fail("BENEFIT_ORIGINAL_MISMATCH");
    known.set(key, original);
    if (cleanup) cleanups.set(key, cleanup);
  };
  transactions.forEach(tx => put("transaction", tx)); reviews.forEach(review => put("baseline", review));
  for (const row of rows) {
    put(row.kind, row.original, row.cleanupRepresentation ?? null);
    row.selected?.transactions.forEach(tx => put("transaction", tx, receiptTransactionCleanup(row, tx)));
  }
  // A terminal decision cannot be revoked by a later arrival or reused number.
  const decisions = new Map();
  for (const row of rows.filter(r => r.kind === "transaction")) {
    if (!decisions.has(row.original.id)) decisions.set(row.original.id, []);
    decisions.get(row.original.id).push(row.receipt);
  }
  for (const receipts of decisions.values()) {
    const sorted = receipts.sort((a, b) => a.decisionSeq - b.decisionSeq);
    for (let index = 1; index < sorted.length; index += 1) {
      const before = sorted[index - 1], after = sorted[index];
      if (before.receivedSeq !== after.receivedSeq || (before.decisionSeq === after.decisionSeq
          && !same(projectBenefitMemoCleanupValue(before, cleanup), projectBenefitMemoCleanupValue(after, cleanup)))
        || (before.decisionSeq < after.decisionSeq && before.status !== "waiting"
          && !(before.status === "review" && !before.resolution && after.resolution?.previousDecisionSeq === before.decisionSeq))) fail("BENEFIT_RECEIPT_CHANGED");
    }
  }
}

function sameReceiptRecord(existing, record, responseCleanup = null) {
  if (same(existing, record)) return true;
  if (!existing || !record || existing.kind !== record.kind) return false;
  const existingCleanup = existing.cleanupRepresentation ?? null;
  const recordCleanup = record.cleanupRepresentation ?? null;
  if (!sameBenefitValueAfterMemoCleanup(existing.original, record.original, existingCleanup)
    && !sameBenefitValueAfterMemoCleanup(record.original, existing.original, recordCleanup)) return false;
  const strip = (row, cleanup = null) => {
    const { original: _original, cleanupRepresentation: _cleanupRepresentation, selected, ...rest } = row;
    return projectBenefitMemoCleanupValue(selected ? { ...rest, selected } : rest, cleanup);
  };
  return same(strip(existing, existingCleanup), strip(record, existingCleanup))
    || same(strip(existing, recordCleanup), strip(record, recordCleanup))
    || same(strip(existing, responseCleanup), strip(record, responseCleanup));
}

async function commitResponse(db, identity, scope, prepared, current) {
  checkSync(current);
  const tx = db.transaction([...receiveStores, ...localStores, S.syncOutbox, S.syncMeta], "readwrite"), done = transactionDone(tx);
  done.catch(() => undefined);
  try {
    checkSync(current); await checkBinding(tx, identity, true); await checkCustomer(tx, scope);
    const loaded = await loadState(tx, scope), key = benefitReplicaScopeKey(scope);
    const reviews = await local(tx, S.benefitBaselineReviews, scope.customerId);
    const cleanup = { proof: { selections: [
      ...(prepared.cleanupReceipts ?? []).flatMap(receipt => receipt.proof.selections),
      ...[...loaded.receipts, ...prepared.rows].flatMap(row => row.cleanupRepresentation?.proof?.selections ?? []),
    ] } };
    checkOriginals([...loaded.receipts, ...prepared.rows], loaded.transactions, reviews, cleanup);
    const cursor = loaded.state?.cursor ?? 0, page = prepared.page;
    if (page && page.after > cursor) fail("BENEFIT_CURSOR_GAP");
    if (page && page.after !== cursor && page.nextCursor > cursor) fail("BENEFIT_CURSOR_CHANGED");
    if (page && page.after === cursor && page.highWater < (loaded.state?.highWater ?? 0)) fail("BENEFIT_CURSOR_RESET_REQUIRED");
    const receiptsStore = tx.objectStore(S.benefitSyncReceipts), headStore = tx.objectStore(S.benefitSyncHeads);
    for (const row of prepared.rows) {
      // Sequence is a separate immutable feed key, not part of an ACK. Direct
      // ACK then feed, or feed then lost-ACK retry, stores the same receipt once.
      const { sequence, ...record } = row;
      const existing = await req(receiptsStore.get(record.id));
      if (existing && !sameReceiptRecord(existing, record, cleanup)) fail("BENEFIT_RECEIPT_CHANGED");
      if (!existing) await req(receiptsStore.add(record));
      else if (record.cleanupRepresentation && !same(existing, record)) await req(receiptsStore.put(record));
      for (const projection of row.receipt.projections) {
        const head = benefitReplicaHead(projection), headId = benefitReplicaRecordKey(scope, "account", head.accountId);
        const previous = await req(headStore.get(headId));
        if (previous) {
          if (!same(projectBenefitMemoCleanupValue(previous.projection.registrationAccount, cleanup), projectBenefitMemoCleanupValue(head.registrationAccount, cleanup))
            || (previous.projection.baselineReviewId ?? null) !== (head.baselineReviewId ?? null)) fail("BENEFIT_PROJECTION_CHANGED");
          if (previous.projection.serverRevision > head.serverRevision) continue;
          if (previous.projection.serverRevision === head.serverRevision) {
            if (!same(projectBenefitMemoCleanupValue(previous.projection, cleanup), projectBenefitMemoCleanupValue(head, cleanup))) fail("BENEFIT_PROJECTION_CHANGED");
            continue;
          }
        }
        await req(headStore.put({ id: headId, scopeKey: key, ...scope, accountId: head.accountId, projection: head, receiptId: row.id }));
      }
      if (sequence !== undefined) {
        const event = { id: json([key, "change", sequence]), scopeKey: key, ...scope, sequence, receiptId: row.id };
        const store = tx.objectStore(S.benefitSyncEvents), previous = await req(store.get(event.id));
        if (previous && !same(previous, event)) fail("BENEFIT_CHANGE_SEQUENCE_REUSED");
        if (!previous && sequence <= cursor) fail("BENEFIT_CHANGE_HISTORY_MISSING");
        if (!previous) await req(store.add(event));
      }
    }
    for (const receipt of prepared.cleanupReceipts ?? []) {
      await applyBenefitMemoCleanupCheckedInTransaction(tx, { checked: receipt, scope: { ...scope, deviceId: identity.deviceId }, assertCurrent: current });
    }
    if (page && page.after === cursor) {
      await req(tx.objectStore(S.benefitSyncState).put({ id: key, scopeKey: key, ...scope, kind: "benefit-pull", cursor: page.nextCursor,
        highWater: Math.max(loaded.state?.highWater ?? 0, page.highWater), complete: !page.hasMore }));
    }
    // Reading the materialized result inside this transaction catches conflicting
    // local originals too. Quota/storage/session failure leaves cursor AND all
    // receipts/heads unchanged. Authored history changes only by the separately
    // verified memo projection above; all financial fields remain original.
    const result = view(scope, await loadState(tx, scope));
    checkSync(current); await done;
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* Already complete/aborted. */ }
    try { await done; } catch { /* Keep the original failure. */ }
    throw error;
  }
}

/** Internal adapter, not a new UI RPC. exchange must be the native pinned TLS
 * / capability-protected PC bridge. getContext captures the current device,
 * hub profile and session generation; assertCurrent must reject late results.
 * No generic fetch, role-string authorization, or queue-success fallback. */
export function createBenefitSyncReplica({ db, realmId, storeId, deviceId, getContext, exchange }) {
  if (!db || typeof getContext !== "function" || typeof exchange !== "function" || !deviceId) fail("BENEFIT_NATIVE_TRANSPORT_REQUIRED");
  const identity = { realmId, storeId, deviceId };
  benefitReplicaScopeKey(scopeFor(identity, "scope-check"));
  function capture() {
    const context = getContext(), actor = normalizeActor(context?.actor);
    if (context?.realmId !== realmId || context?.storeId !== storeId || context?.deviceId !== deviceId
      || !actor.authenticated || !["therapist", "director", "hq"].includes(actor.role) || actor.storeId !== storeId
      || typeof context.assertCurrent !== "function") fail("BENEFIT_CURRENT_SESSION_REQUIRED");
    const current = () => checkSync(context.assertCurrent);
    current(); return current;
  }
  async function read(customerId, current) {
    current(); const scope = scopeFor(identity, customerId);
    const tx = db.transaction([...receiveStores, ...localStores], "readonly"), done = transactionDone(tx);
    done.catch(() => undefined);
    try {
      await checkBinding(tx, identity); await checkCustomer(tx, scope); const loaded = await loadState(tx, scope);
      await done; current(); return view(scope, loaded);
    } catch (error) { try { await done; } catch { /* Retain reason. */ } throw error; }
  }
  async function exchangeAndCommit(action, request, current) {
    const scope = scopeFor(identity, request.customerId);
    const originalRequest = JSON.parse(json(request)); current();
    const response = await exchange(action, structuredClone(originalRequest), { ...identity });
    current();
    const prepared = await prepareBenefitReplicaResponse(scope, action, originalRequest, response);
    current(); return commitResponse(db, identity, scope, prepared, current);
  }
  async function send(kind, recordId, customerId) {
    const current = capture(), scope = scopeFor(identity, customerId);
    const name = kind === "transaction" ? S.benefitTransactions : S.benefitBaselineReviews;
    const tx = db.transaction([S.customers, S.benefitSyncState, S.benefitSyncReceipts, name], "readonly"), done = transactionDone(tx); done.catch(() => undefined);
    let original, receipts;
    try {
      await checkBinding(tx, identity); await checkCustomer(tx, scope);
      original = await req(tx.objectStore(name).get(recordId));
      receipts = await scoped(tx, S.benefitSyncReceipts, benefitReplicaScopeKey(scope));
      await done;
    } catch (error) { try { await done; } catch { /* Retain reason. */ } throw error; }
    if (!original || original.deviceId !== deviceId || original.storeId !== storeId || original.customerId !== customerId) fail("BENEFIT_LOCAL_ORIGINAL_REQUIRED");
    const outbound = await withOutboundCleanup(scope, original, kind, receipts);
    current();
    return exchangeAndCommit(kind === "transaction" ? "push" : "adopt", { customerId,
      [kind === "transaction" ? "transaction" : "review"]: outbound }, current);
  }
  async function resolve(request) {
    const current = capture(), scope = scopeFor(identity, request.customerId);
    let receipts;
    const tx = db.transaction([S.customers, S.benefitSyncState, S.benefitSyncReceipts], "readonly"), done = transactionDone(tx); done.catch(() => undefined);
    try {
      await checkBinding(tx, identity); await checkCustomer(tx, scope);
      receipts = await scoped(tx, S.benefitSyncReceipts, benefitReplicaScopeKey(scope));
      await done;
    } catch (error) { try { await done; } catch { /* Retain reason. */ } throw error; }
    const outbound = request.transaction ? await withOutboundCleanup(scope, request.transaction, "transaction", receipts) : request.transaction;
    current();
    return exchangeAndCommit("resolve", { ...request, transaction: outbound }, current);
  }
  return Object.freeze({
    async prepareCustomerWrite(customerId) {
      const current = capture(), actor = structuredClone(getContext().actor), scope = scopeFor(identity, customerId);
      const readCurrent = async tx => { current(); await checkBinding(tx, identity); await checkCustomer(tx, scope); return loadState(tx, scope); };
      const tx = db.transaction([...receiveStores, ...localStores], "readonly"), done = transactionDone(tx);
      done.catch(() => undefined);
      let loaded;
      try { loaded = await readCurrent(tx); await done; } catch (error) { try { await done; } catch { /* Retain reason. */ } throw error; }
      return prepareBenefitWrite({ db, identity, scope, loaded, current, actor, readCurrent });
    },
    readCustomer: customerId => read(customerId, capture()),
    async acceptNativeResult(action, request, response) {
      const current = capture(), scope = scopeFor(identity, request.customerId);
      const prepared = await prepareBenefitReplicaResponse(scope, action, request, response);
      current(); return commitResponse(db, identity, scope, prepared, current);
    },
    pushTransaction: (transactionId, customerId) => send("transaction", transactionId, customerId),
    adoptReview: (reviewId, customerId) => send("baseline", reviewId, customerId),
    resolveReview: request => resolve(request),
    async pullCustomer(customerId, { limit = 20 } = {}) {
      const current = capture(), before = await read(customerId, current);
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) fail("INVALID_BENEFIT_CURSOR");
      return exchangeAndCommit("pull", { customerId, after: before.cursor, limit }, current);
    },
  });
}
