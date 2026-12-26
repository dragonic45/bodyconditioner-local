import { STORE_NAMES as S } from "../domain/clinic.js";
import { canonicalizeJson as json } from "../domain/deviceSync.js";
import {
  BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION,
  prepareBenefitMemoCleanupAreaReceipt,
  prepareBenefitMemoCleanupReceipt,
  projectBenefitMemoCleanupValue,
  publicBenefitMemoCleanupTarget,
  benefitMemoCleanupCandidate,
  benefitMemoSelectionStore,
} from "../domain/benefitCustomerMemoCleanup.js";
import { benefitReplicaScopeKey } from "../domain/benefitSyncReplica.js";
import { customerDataRequestMemoHashPayload } from "../domain/customerDataRequestLedger.js";
import { dailyCloseTextHash } from "../domain/dailyCloseSourceBasis.js";
import { requestToPromise as req, transactionDone } from "./clinicDb.js";

const STORES = [S.customers, S.benefitAccounts, S.benefitLedgerEntries, S.benefitTransactions, S.benefitBaselineReviews,
  S.bundlePurchases, S.bundleEvents,
  S.benefitSyncReceipts, S.benefitSyncHeads, S.benefitSyncEvents, S.benefitSyncState, S.syncOutbox, S.syncMeta];
const same = (a, b) => json(a) === json(b);
const checkSync = fn => {
  const result = fn?.();
  if (result?.then) { Promise.resolve(result).catch(() => undefined); throw new Error("BENEFIT_CLEANUP_CURRENT_SESSION_REQUIRED"); }
  if (result === false) throw new Error("BENEFIT_CLEANUP_CURRENT_SESSION_REQUIRED");
};
const scoped = (tx, name, scopeKey) => req(tx.objectStore(name).index("scopeKey").getAll(scopeKey));
const local = (tx, name, customerId) => req(tx.objectStore(name).index("customerId").getAll(customerId));
const targetKey = target => `${target.recordId}\u0000${target.field}\u0000${target.hash}`;
const selectionKey = selection => `${selection.recordId}\u0000${selection.field}\u0000${selection.targetHash}`;
const targetFromSelection = selection => publicBenefitMemoCleanupTarget({
  storeName: benefitMemoSelectionStore(selection),
  kind: "memo",
  recordId: selection.recordId,
  field: selection.field,
  hash: selection.targetHash,
});

function inScopeRecord(record, scope) {
  return record?.storeId === scope.storeId && record?.customerId === scope.customerId;
}

function shouldScrubObject(input, selection, scope) {
  const candidate = benefitMemoCleanupCandidate(input, selection, scope);
  return candidate && (!Number.isSafeInteger(selection.revision) || (candidate.record.revision ?? 0) === selection.revision);
}

function hasNewerObject(input, selection, scope) {
  const candidate = benefitMemoCleanupCandidate(input, selection, scope);
  return candidate && candidate.value != null && Number.isSafeInteger(selection.revision) && (candidate.record.revision ?? 0) !== selection.revision;
}

function scanValue(value, checked, scope) {
  const processed = new Set(), pending = new Set();
  function visit(input, inherited = scope) {
    if (Array.isArray(input)) { input.forEach(child => visit(child, inherited)); return; }
    if (!input || typeof input !== "object") return;
    const here = { storeId: input.storeId ?? inherited.storeId, customerId: input.customerId ?? inherited.customerId };
    for (const selection of checked.proof.selections) {
      if (shouldScrubObject(input, selection, here)) {
        const candidate = benefitMemoCleanupCandidate(input, selection, here);
        if (candidate.value != null && memoHash(customerDataRequestMemoHashPayload(benefitMemoSelectionStore(selection),
          candidate.record, selection.field, { customerStoreId: selection.storeId })) !== selection.targetHash) pending.add(selectionKey(selection));
        else processed.add(selectionKey(selection));
      } else if (hasNewerObject(input, selection, here)) pending.add(selectionKey(selection));
    }
    Object.values(input).forEach(child => visit(child, here));
  }
  visit(value);
  return { processed, pending };
}

function projectRow(row, checked, scope) {
  const scan = scanValue(row, checked, scope);
  // A receipt for the old text is not permission to remove a changed copy,
  // including one whose revision was not advanced. Keep that selection pending.
  const projected = projectBenefitMemoCleanupValue(row, { ...checked.proof,
    selections: checked.proof.selections.filter(selection => !scan.pending.has(selectionKey(selection))) });
  return { row: projected, changed: !same(row, projected), processed: scan.processed, pending: scan.pending };
}

function mergeOutcome(outcome, result) {
  for (const key of result.processed) outcome.processed.add(key);
  for (const key of result.pending) outcome.pending.add(key);
}

function publicTargetsFromKeys(keys, checked, reason = null) {
  const selections = new Map(checked.proof.selections.map(selection => [selectionKey(selection), selection]));
  return [...keys].sort().map(key => publicBenefitMemoCleanupTarget(targetFromSelection(selections.get(key)), reason));
}
function targetMap(targets = []) {
  return new Map(targets.map(target => [targetKey(target), target]));
}

function memoHash(value) {
  const hex = dailyCloseTextHash(json(value));
  return `sha256:${btoa(String.fromCharCode(...hex.match(/../g).map(part => parseInt(part, 16))))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
}
function matchesKnownOriginal(original, candidate, fingerprint, cleanup, checked, scope) {
  if (!candidate || !/^sha256:[A-Za-z0-9_-]{43}$/.test(fingerprint ?? "")
    || (cleanup?.proof?.originalFingerprint && cleanup.proof.originalFingerprint !== fingerprint)) return false;
  const proof = { selections: [...(cleanup?.proof?.selections ?? []), ...checked.proof.selections] };
  // Compare all retained financial/author fields, and only ignore a selected
  // memo when its exact requested value is still present or already removed.
  let valid = true;
  function visit(value) {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== "object") return;
    for (const selection of proof.selections) if (shouldScrubObject(value, selection, scope)) {
      const candidate = benefitMemoCleanupCandidate(value, selection, scope);
      if (candidate.value != null && memoHash(customerDataRequestMemoHashPayload(benefitMemoSelectionStore(selection), candidate.record, selection.field,
        { customerStoreId: scope.storeId })) !== selection.targetHash) valid = false;
    }
    Object.values(value).forEach(visit);
  }
  visit(original);
  return valid && same(projectBenefitMemoCleanupValue(candidate, proof), projectBenefitMemoCleanupValue(original, proof));
}
function hasKnownOriginal(kind, original, receipts, checked, scope) {
  return receipts.some(row => {
    if (row.kind === kind && row.original?.id === original.id) {
      return matchesKnownOriginal(original, row.original, row.receipt?.fingerprint, row.cleanupRepresentation, checked, scope);
    }
    if (kind !== "transaction" || row.kind !== "baseline") return false;
    const covered = row.receipt?.coveredTransactions?.find(value => value.transactionId === original.id);
    const candidate = row.selected?.transactions?.find(value => value.id === original.id);
    const cleanup = row.cleanupRepresentation ? { proof: { ...row.cleanupRepresentation.proof, originalFingerprint: covered?.fingerprint } } : null;
    return covered && matchesKnownOriginal(original, candidate, covered.fingerprint, cleanup, checked, scope);
  });
}

async function cleanCommonCopies(tx, checked, scope, outcome) {
  const [outbox, meta] = await Promise.all([req(tx.objectStore(S.syncOutbox).getAll()), req(tx.objectStore(S.syncMeta).getAll())]);
  for (const copy of outbox) {
    if (![S.benefitAccounts, S.benefitLedgerEntries, S.bundlePurchases, S.bundleEvents].includes(copy.storeName) || copy.storeId !== scope.storeId) continue;
    const next = projectRow(copy.payload, checked, scope); mergeOutcome(outcome, next);
    if (!next.changed) continue;
    // The common outbox is not the benefit journal transport. Its cleaned copy
    // must never masquerade as the immutable original or gain send permission.
    await req(tx.objectStore(S.syncOutbox).put({ ...copy, payload: next.row,
      customerDataRequestCleanupPending: true, customerDataRequestCleanupRequestId: checked.requestId,
      customerDataRequestCleanupUpdatedAt: checked.processedAt,
      automaticTransmissionAllowed: false, transmissionBlockedReason: "customer_data_request_cleanup_pending",
      status: ["pending", "staged"].includes(copy.status) ? "blocked_customer_data_request" : copy.status,
    }));
  }
  for (const copy of meta) {
    if (!String(copy.id).startsWith("das-edit:") || !copy.result || typeof copy.result !== "object") continue;
    const next = projectRow(copy.result, checked, scope); mergeOutcome(outcome, next);
    if (!next.changed) continue;
    await req(tx.objectStore(S.syncMeta).put({ ...copy,
      // Keep the original edit identity/digest. Existing DAS acknowledgement
      // guards require reopening the current record for a cleaned old result.
      result: { ...next.row, customerDataRequestRedacted: true },
      customerDataRequestCleanupPending: true, customerDataRequestCleanupRequestId: checked.requestId,
      customerDataRequestCleanupUpdatedAt: checked.processedAt,
    }));
  }
}

async function applyCheckedInTransaction(tx, checked, scope, assertCurrent) {
  checkSync(assertCurrent);
  const scopeKey = benefitReplicaScopeKey(scope), outcome = { processed: new Set(), pending: new Set() };
  const [accounts, entries, transactions, reviews, receipts, heads, purchases, bundleEvents] = await Promise.all([
    local(tx, S.benefitAccounts, scope.customerId),
    local(tx, S.benefitLedgerEntries, scope.customerId),
    local(tx, S.benefitTransactions, scope.customerId),
    local(tx, S.benefitBaselineReviews, scope.customerId),
    scoped(tx, S.benefitSyncReceipts, scopeKey),
    scoped(tx, S.benefitSyncHeads, scopeKey),
    local(tx, S.bundlePurchases, scope.customerId),
    req(tx.objectStore(S.bundleEvents).index("storeId").getAll(scope.storeId)),
  ]);
  // A durable PC ACK (including baseline coverage) permits the same selected
  // projection in authored storage. Unknown originals remain retryable.
  const accountStore = tx.objectStore(S.benefitAccounts), entryStore = tx.objectStore(S.benefitLedgerEntries),
    receiptStore = tx.objectStore(S.benefitSyncReceipts), headStore = tx.objectStore(S.benefitSyncHeads);
  for (const account of accounts.filter(row => inScopeRecord(row, scope))) {
    const next = projectRow(account, checked, scope); mergeOutcome(outcome, next);
    if (next.changed) await req(accountStore.put(next.row));
  }
  for (const entry of entries.filter(row => inScopeRecord(row, scope))) {
    const next = projectRow(entry, checked, scope); mergeOutcome(outcome, next);
    if (next.changed) await req(entryStore.put(next.row));
  }
  for (const [name, records] of [[S.bundlePurchases, purchases.filter(row => inScopeRecord(row, scope))], [S.bundleEvents, bundleEvents]]) {
    for (const record of records) {
      const next = projectRow(record, checked, scope); mergeOutcome(outcome, next);
      if (next.changed) await req(tx.objectStore(name).put(next.row));
    }
  }
  for (const head of heads) {
    const next = projectRow(head, checked, scope); mergeOutcome(outcome, next);
    if (next.changed) await req(headStore.put(next.row));
  }
  for (const [kind, name, records] of [["transaction", S.benefitTransactions, transactions], ["baseline", S.benefitBaselineReviews, reviews]]) {
    for (const original of records.filter(row => inScopeRecord(row, scope))) {
      const next = projectRow(original, checked, scope);
      if (!next.changed) { mergeOutcome(outcome, next); continue; }
      const affected = checked.proof.selections.filter(selection => !same(original,
        projectBenefitMemoCleanupValue(original, { selections: [selection] }))).map(selectionKey);
      if (hasKnownOriginal(kind, original, receipts, checked, scope)) {
        await req(tx.objectStore(name).put(next.row)); mergeOutcome(outcome, next);
        affected.forEach(key => outcome.processed.add(key));
      } else {
        affected.forEach(key => outcome.pending.add(key));
        next.pending.forEach(key => outcome.pending.add(key));
      }
    }
  }
  for (const receipt of receipts) {
    let next = receipt;
    const original = projectRow(receipt.original, checked, scope); mergeOutcome(outcome, original);
    const body = projectRow(receipt.receipt, checked, scope); mergeOutcome(outcome, body);
    if (body.changed) next = { ...next, receipt: body.row };
    if (original.changed) {
      const prior = receipt.cleanupRepresentation?.proof;
      if (prior?.originalFingerprint && prior.originalFingerprint !== receipt.receipt?.fingerprint) throw new Error("BENEFIT_CLEANUP_ORIGINAL_CHANGED");
      const selections = new Map([...(prior?.selections ?? []), ...checked.proof.selections]
        .map(selection => [json([selection.requestId, selectionKey(selection)]), selection]));
      next = { ...next, original: original.row, cleanupRepresentation: {
        representation: BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION,
        // Local projection evidence keeps the original receipt hash and every
        // applied selection. A previous wire projectionHash would be stale.
        proof: { realmId: scope.realmId, storeId: scope.storeId, customerId: scope.customerId,
          kind: receipt.kind, recordId: receipt.original?.id, originalFingerprint: receipt.receipt?.fingerprint,
          selections: [...selections.values()] },
      } };
    }
    if (next.selected) {
      const selected = { ...next.selected }, changed = [];
      for (const field of ["accounts", "entries", "transactions", "purchases"]) {
        if (!Array.isArray(next.selected[field])) continue;
        selected[field] = next.selected[field].map(value => {
          const projected = projectRow(value, checked, scope); mergeOutcome(outcome, projected);
          if (projected.changed) changed.push(true);
          return projected.row;
        });
      }
      if (changed.length) next = { ...next, selected };
    }
    if (!same(next, receipt)) await req(receiptStore.put(next));
  }
  await cleanCommonCopies(tx, checked, scope, outcome);
  for (const selection of checked.proof.selections) {
    const key = selectionKey(selection);
    if (!outcome.pending.has(key)) outcome.processed.add(key);
  }
  const processedTargets = targetMap(checked.processedTargets), pendingTargets = targetMap(checked.pendingTargets);
  for (const target of publicTargetsFromKeys(outcome.pending, checked, "local_changed")) {
    pendingTargets.set(targetKey(target), target);
    processedTargets.delete(targetKey(target));
  }
  for (const target of publicTargetsFromKeys(outcome.processed, checked)) {
    if (!pendingTargets.has(targetKey(target))) processedTargets.set(targetKey(target), target);
  }
  checkSync(assertCurrent);
  const result = {
    state: pendingTargets.size ? "partial" : "applied",
    requestId: checked.requestId,
    requestHash: checked.requestHash,
    targetHash: checked.targetHash,
    storeId: scope.storeId,
    customerId: scope.customerId,
    processedTargets: [...processedTargets.values()].sort((a, b) => targetKey(a).localeCompare(targetKey(b))),
    pendingTargets: [...pendingTargets.values()].sort((a, b) => targetKey(a).localeCompare(targetKey(b))),
  };
  if (scope.deviceId) await req(tx.objectStore(S.syncMeta).put({ id: `customer-data-request-benefit-cleanup:${checked.requestId}`,
    kind: "customer-data-request-benefit-cleanup", ...result, realmId: scope.realmId, deviceId: scope.deviceId, summary: result }));
  return result;
}

export async function applyBenefitMemoCleanupReceiptInTransaction(tx, { receipt, scope, request = null, assertCurrent } = {}) {
  const checked = request ? prepareBenefitMemoCleanupReceipt({ request, receipt, realmId: scope.realmId, storeId: scope.storeId, customerId: scope.customerId })
    : prepareBenefitMemoCleanupAreaReceipt({ receipt, realmId: scope.realmId, storeId: scope.storeId, customerId: scope.customerId });
  if (!checked) return null;
  return applyCheckedInTransaction(tx, checked, scope, assertCurrent);
}

export async function applyBenefitMemoCleanupCheckedInTransaction(tx, { checked, scope, assertCurrent } = {}) {
  if (!checked) return null;
  return applyCheckedInTransaction(tx, checked, scope, assertCurrent);
}

export async function applyBenefitMemoCleanupReceipt(db, { request = null, receipt } = {}, context = {}) {
  const scope = { realmId: context.realmId ?? receipt?.proof?.realmId, storeId: context.storeId ?? receipt?.storeId, customerId: context.customerId ?? receipt?.customerId, deviceId: context.deviceId };
  const checked = request ? prepareBenefitMemoCleanupReceipt({ request, receipt, realmId: scope.realmId, storeId: scope.storeId, customerId: scope.customerId })
    : prepareBenefitMemoCleanupAreaReceipt({ receipt, realmId: scope.realmId, storeId: scope.storeId, customerId: scope.customerId });
  const tx = db.transaction(STORES, "readwrite"), done = transactionDone(tx); done.catch(() => undefined);
  try {
    const result = await applyBenefitMemoCleanupCheckedInTransaction(tx, { checked, scope, assertCurrent: context.assertCurrent });
    checkSync(context.assertCurrent);
    await done;
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* Already complete/aborted. */ }
    try { await done; } catch { /* Preserve original failure. */ }
    throw error;
  }
}
