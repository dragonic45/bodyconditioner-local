import { canonicalizeJson as json, sha256Base64Url } from "./deviceSync.js";
import { makeBenefitTransaction } from "./benefitTransactions.js";
import { buildBenefitBaselineReview, prepareBenefitBaselineReview } from "./benefitBaselineReview.js";
import { calculateBenefitUsage } from "./benefitUsage.js";
import { validateBenefitConsumption } from "./returnCyclesBenefits.js";
import { BENEFIT_SYNC_RESPONSE_MAX_BYTES } from "./benefitSyncProtocol.js";
import { benefitAccountTerms as terms } from "./benefitAccountTerms.js";
import { findBenefitBasisReceipt, materializeBenefitWriteBasis } from "./benefitWriteBasis.js";
import { validateBenefitResolution } from "./benefitResolution.js";
import { usesBenefitWarningPolicy } from "./benefitUsagePolicy.js";
import { buildBenefitUsageSummary } from "./benefitUsageSummary.js";
import { prepareBenefitMemoCleanupAreaReceipt, prepareBenefitMemoCleanupRepresentation, projectBenefitMemoCleanupValue, sameBenefitValueAfterMemoCleanup, benefitMemoCleanupCandidate } from "./benefitCustomerMemoCleanup.js";

export class BenefitReplicaError extends Error {
  constructor(code) { super(code); this.name = "BenefitReplicaError"; this.code = code; }
}
export const failBenefitReplica = code => { throw new BenefitReplicaError(code); };
const requireValue = (condition, code = "INVALID_BENEFIT_RESPONSE") => { if (!condition) failBenefitReplica(code); };
const same = (a, b) => json(a) === json(b);
const id = v => typeof v === "string" && v.trim() === v && v.length > 0 && v.length <= 2048;
const integer = (v, min = 0) => Number.isSafeInteger(v) && v >= min;
const finite = v => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER;
const time = v => typeof v === "string" && Number.isFinite(Date.parse(v));
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v)
  && same(Object.keys(v).sort(), [...keys].sort());
const hash = async value => `sha256:${await sha256Base64Url(json(value))}`;

export function benefitReplicaScopeKey(scope) {
  requireValue([scope?.realmId, scope?.storeId, scope?.customerId].every(id), "INVALID_BENEFIT_SCOPE");
  return json([scope.realmId, scope.storeId, scope.customerId]);
}
export function benefitReplicaRecordKey(scope, kind, recordId) {
  return json([benefitReplicaScopeKey(scope), kind, recordId]);
}
function inScope(value, scope, { realm = false, customer = true } = {}) {
  requireValue(value?.storeId === scope.storeId && (!realm || value.realmId === scope.realmId)
    && (!customer || value.customerId === scope.customerId), "BENEFIT_RESPONSE_SCOPE_MISMATCH");
}

function reconstructTransaction(original, scope, cleanup = null) {
  inScope(original, scope);
  requireValue(new TextEncoder().encode(json(original)).length <= 512 * 1024);
  requireValue(Array.isArray(original.mutations) && original.mutations.length > 0 && original.mutations.length <= 32);
  const author = value => value ? { ...value, storeId: scope.storeId, authGrantId: value.authorizationId } : null;
  const removedReason = original.purchase?.exchange?.reason === null && cleanup?.proof?.selections?.some(selection => {
    const candidate = benefitMemoCleanupCandidate(original.purchase, selection, scope);
    return selection.storeName === "bundlePurchases" && selection.field === "exchange.reason" && candidate
      && (!Number.isSafeInteger(selection.revision) || selection.revision === (candidate.record.revision ?? 0));
  });
  // Validate every retained transaction field with the normal authoring rules.
  // The nonempty reason exists only for this validation call and is immediately
  // projected back to null; ordinary new writes still require an actual reason.
  const validationPurchase = removedReason ? { ...original.purchase,
    exchange: { ...original.purchase.exchange, reason: "customer-request-removed" } } : original.purchase;
  const normalized = makeBenefitTransaction({ customer: { id: scope.customerId, storeId: scope.storeId },
    intentId: original.intentId, beforeAccounts: original.mutations.map(m => m.before).filter(Boolean),
    accounts: original.mutations.map(m => m.after), entries: original.entries, references: original.references, purchase: validationPurchase, writeBases: original.writeBases, usagePolicy: original.usagePolicy,
  }, { actor: author(original.author), deviceId: original.deviceId, now: original.createdAt,
    negativeApproval: original.negativeApprovalAuthor ? { approver: author(original.negativeApprovalAuthor) } : null });
  if (removedReason) normalized.purchase.exchange.reason = null;
  requireValue(same(normalized, original));
  return original;
}

export function benefitBaselineSelected(review) {
  const accounts = [], entries = new Map(), transactions = new Map(), purchases = new Map();
  const selected = new Set(review.selections.filter(s => s.status === "prepared").map(s => s.accountId));
  for (const selection of review.selections.filter(s => s.status === "prepared")) {
    const source = review.originals.sources.find(s => s.sourceId === selection.sourceId);
    const account = source?.accounts.find(a => a.id === selection.accountId);
    requireValue(account); accounts.push(account);
    for (const entry of source.entries.filter(e => e.accountId === account.id)) {
      if (entries.has(entry.id)) requireValue(same(entries.get(entry.id), entry));
      entries.set(entry.id, entry);
    }
    if (account.bundlePurchaseId) {
      const purchase = source.purchases.find(p => p.id === account.bundlePurchaseId);
      requireValue(purchase); purchases.set(purchase.id, purchase);
    }
  }
  for (const source of review.originals.sources) for (const original of source.transactions) {
    if (!original.mutations.some(m => selected.has(m.accountId))) continue;
    requireValue(original.mutations.every(m => selected.has(m.accountId)));
    requireValue([...original.entries, ...original.references].every(e => entries.has(e.id) && same(entries.get(e.id), e)));
    if (transactions.has(original.id)) requireValue(same(transactions.get(original.id), original));
    transactions.set(original.id, original);
  }
  return { accounts, entries: [...entries.values()], transactions: [...transactions.values()], purchases: [...purchases.values()] };
}

function reconstructReview(review, scope, cleanup = null) {
  inScope(review, scope, { realm: true });
  requireValue(new TextEncoder().encode(json(review)).length <= 5 * 1024 * 1024);
  const prefix = "BENEFIT-BASELINE-REVIEW-";
  requireValue(typeof review.id === "string" && review.id.startsWith(prefix));
  const parts = JSON.parse(review.id.slice(prefix.length));
  requireValue(parts.length === 2 && parts[0] === scope.storeId);
  const comparison = buildBenefitBaselineReview(review.originals);
  const normalized = prepareBenefitBaselineReview(review.originals, { intentId: parts[1], signature: comparison.signature,
    reason: review.reason, originalsConfirmed: true,
    choices: Object.fromEntries(review.selections.map(s => [s.accountId, s.status === "prepared" ? s.sourceId : "later"])),
  }, { actor: { ...review.reviewer, storeId: scope.storeId, authenticated: true, authGrantId: review.reviewer.authorizationId },
    deviceId: review.deviceId, now: review.createdAt });
  requireValue(same(normalized, review));
  const selected = benefitBaselineSelected(review);
  requireValue(selected.accounts.length > 0);
  selected.transactions.forEach(tx => reconstructTransaction(tx, scope, cleanup));
  return selected;
}

export function benefitReplicaHead(projection) {
  const { beforeValue: _beforeValue, ...head } = projection;
  return head;
}
function transactionCleanupForReceipt(row, tx) {
  const covered = row?.receipt?.coveredTransactions?.find(value => value.transactionId === tx?.id);
  if (!row?.cleanupRepresentation || !covered) return null;
  return { representation: row.cleanupRepresentation.representation, proof: {
    ...row.cleanupRepresentation.proof,
    kind: "transaction",
    recordId: tx.id,
    originalFingerprint: covered.fingerprint,
  } };
}

function validateHead(projection, scope, beforeRequired) {
  const keys = ["accountId", "customerId", "registrationAccount", "currentValue", "serverRevision"];
  if (Object.hasOwn(projection ?? {}, "baselineReviewId")) keys.push("baselineReviewId");
  if (beforeRequired) keys.push("beforeValue");
  requireValue(exact(projection, keys));
  const account = projection.registrationAccount;
  inScope(account, scope);
  requireValue(id(projection.accountId) && account.id === projection.accountId && projection.customerId === scope.customerId
    && finite(projection.currentValue) && integer(projection.serverRevision, 1) && finite(account.currentValue)
    && integer(account.revision, 1) && account.deletedAt === null
    && (!Object.hasOwn(projection, "baselineReviewId") || id(projection.baselineReviewId)));
  if (beforeRequired) requireValue(projection.beforeValue === null || finite(projection.beforeValue));
}

/** A transport response is not its own authentication. Only the replica's
 * pinned/native exchange adapter may provide it. Validation is also repeated
 * against durable originals and the captured current session at commit. */
async function prepareReceipt(kind, original, receipt, scope, cleanupReceipts = []) {
  inScope(receipt, scope, { realm: true, customer: false });
  const preparedOriginal = await prepareBenefitMemoCleanupRepresentation(original, {
    realmId: scope.realmId, storeId: scope.storeId, customerId: scope.customerId, kind, recordId: original?.proof?.recordId ?? original?.id, fingerprint: receipt?.fingerprint,
  });
  original = preparedOriginal.value;
  const cleanupRepresentation = preparedOriginal.cleanup;
  const comparisonCleanup = cleanupRepresentation ?? { proof: { selections: cleanupReceipts.flatMap(value => value.proof.selections) } };
  requireValue(receipt.version === 1 && receipt.fingerprint === preparedOriginal.originalFingerprint);
  let selected = null;
  if (kind === "transaction") {
    reconstructTransaction(original, scope, cleanupRepresentation);
    const keys = ["version", "realmId", "storeId", "transactionId", "fingerprint", "receivedSeq", "decisionSeq", "decidedAt",
      "status", "code", "issues", "projections", "comparedAccounts"];
    if (Object.hasOwn(receipt, "baselineReviewId")) keys.push("baselineReviewId");
    if (Object.hasOwn(receipt, "resolution")) {
      keys.push("resolution");
      const resolution = validateBenefitResolution(receipt.resolution, original);
      const keptCode = resolution.version === 2 ? "USAGE_KEPT_PC" : "MANAGER_KEPT_PC";
      const appliedCode = resolution.version === 2 ? "USAGE_ACCEPTED" : "MANAGER_ACCEPTED";
      requireValue(resolution.transactionFingerprint === receipt.fingerprint && resolution.previousDecisionSeq < receipt.decisionSeq
        && (resolution.choice === "keep-pc" ? receipt.status === "review" && receipt.code === keptCode : receipt.status === "applied" && receipt.code === appliedCode));
    }
    requireValue(exact(receipt, keys) && receipt.transactionId === original.id && integer(receipt.receivedSeq, 1)
      && integer(receipt.decisionSeq, 1) && time(receipt.decidedAt) && ["applied", "waiting", "review"].includes(receipt.status)
      && Array.isArray(receipt.issues) && Array.isArray(receipt.projections) && Array.isArray(receipt.comparedAccounts));
    for (const issue of receipt.issues) requireValue(exact(issue, ["code", "accountId", "originalEntryId"])
      && id(issue.code) && (issue.accountId === null || original.mutations.some(m => m.accountId === issue.accountId))
      && (issue.originalEntryId === null || original.references.some(e => e.id === issue.originalEntryId)));
    for (const compared of receipt.comparedAccounts) {
      requireValue(exact(compared, ["accountId", "head", "knownBase"]) && typeof compared.knownBase === "boolean"
        && original.mutations.some(m => m.accountId === compared.accountId));
      if (compared.head) { validateHead(compared.head, scope, false); requireValue(compared.head.accountId === compared.accountId); }
    }
    if (receipt.status === "applied") {
      requireValue(receipt.issues.length === 0 && receipt.comparedAccounts.length === 0 && ["NONE", "BASELINE_COVERED", "MANAGER_ACCEPTED", "USAGE_ACCEPTED"].includes(receipt.code));
      requireValue(["MANAGER_ACCEPTED", "USAGE_ACCEPTED"].includes(receipt.code) === Boolean(receipt.resolution));
      requireValue((receipt.code === "BASELINE_COVERED") === id(receipt.baselineReviewId));
      requireValue(receipt.projections.length === original.mutations.length && new Set(receipt.projections.map(p => p.accountId)).size === original.mutations.length);
      for (const projection of receipt.projections) {
        validateHead(projection, scope, true);
        if (receipt.resolution) {
          const reviewed = receipt.resolution.heads.find(row => row.accountId === projection.accountId)?.head;
          requireValue(reviewed && projection.beforeValue === reviewed.currentValue && projection.serverRevision === reviewed.serverRevision + 1);
          requireValue(projection.currentValue >= 0 || receipt.resolution.allowNegative);
        }
        const mutation = original.mutations.find(m => m.accountId === projection.accountId);
        requireValue(mutation && sameBenefitValueAfterMemoCleanup(terms(projection.registrationAccount), terms(mutation.after), comparisonCleanup));
        if (receipt.code === "BASELINE_COVERED") {
          requireValue(projection.beforeValue === projection.currentValue && projection.baselineReviewId === receipt.baselineReviewId);
        } else if (mutation.before === null) {
          requireValue(projection.beforeValue === null && projection.serverRevision === 1 && sameBenefitValueAfterMemoCleanup(projection.registrationAccount, mutation.after, comparisonCleanup)
            && projection.currentValue === mutation.after.initialValue);
        } else {
          requireValue(finite(projection.beforeValue) && original.entries.filter(e => e.accountId === projection.accountId)
            .reduce((v, e) => v + e.delta, projection.beforeValue) === projection.currentValue);
        }
      }
    } else requireValue(receipt.projections.length === 0 && receipt.issues.length > 0
      && receipt.code === receipt.issues[0].code && !Object.hasOwn(receipt, "baselineReviewId"));
  } else {
    requireValue(kind === "baseline"); selected = reconstructReview(original, scope, cleanupRepresentation);
    requireValue(exact(receipt, ["version", "realmId", "storeId", "reviewId", "fingerprint", "adoptedAt", "status", "projections", "coveredTransactions", "deferredAccountIds"])
      && receipt.reviewId === original.id && receipt.status === "adopted" && time(receipt.adoptedAt));
    requireValue(Array.isArray(receipt.projections) && receipt.projections.length === selected.accounts.length
      && new Set(receipt.projections.map(p => p.accountId)).size === selected.accounts.length);
    for (const projection of receipt.projections) {
      validateHead(projection, scope, false);
      const account = selected.accounts.find(a => a.id === projection.accountId);
      requireValue(account && same(account, projection.registrationAccount) && projection.currentValue === account.currentValue
        && projection.serverRevision === 1 && projection.baselineReviewId === original.id);
    }
    const sorted = values => [...values].sort((a, b) => a.transactionId.localeCompare(b.transactionId));
    requireValue(Array.isArray(receipt.coveredTransactions));
    const covered = await Promise.all(selected.transactions.map(async tx => {
      const clean = cleanupRepresentation ? transactionCleanupForReceipt({ receipt, cleanupRepresentation }, tx) : null;
      return { transactionId: tx.id, fingerprint: clean?.proof.originalFingerprint ?? await hash(tx) };
    }));
    requireValue(same(sorted(covered), sorted(receipt.coveredTransactions)));
    requireValue(same(receipt.deferredAccountIds, original.selections.filter(s => s.status === "deferred").map(s => s.accountId)));
  }
  const scopeKey = benefitReplicaScopeKey(scope), recordKey = benefitReplicaRecordKey(scope, kind, original.id);
  return { id: json([recordKey, kind === "transaction" ? receipt.decisionSeq : "adopted"]), scopeKey, recordKey,
    ...scope, kind, original, receipt, selected, ...(cleanupRepresentation ? { cleanupRepresentation } : {}) };
}

export async function prepareBenefitReplicaResponse(scope, action, request, input) {
  try {
    benefitReplicaScopeKey(scope);
    const serialized = json(input);
    requireValue(new TextEncoder().encode(serialized).length <= BENEFIT_SYNC_RESPONSE_MAX_BYTES, "BENEFIT_RESPONSE_TOO_LARGE");
    // Snapshot before WebCrypto awaits, including a caller-owned request.
    const response = JSON.parse(serialized), expected = JSON.parse(json(request));
    const responseKeys = ["ok", "contractVersion", "realmId", "storeId", "customerId", "syntheticDataOnly", "realCustomerDataAllowed", "data"];
    if (Object.hasOwn(response, "cleanupReceipts")) responseKeys.push("cleanupReceipts");
    requireValue(exact(response, responseKeys)
      && response.ok === true && response.contractVersion === 1 && response.syntheticDataOnly === true && response.realCustomerDataAllowed === false);
    inScope(response, scope, { realm: true });
    requireValue(expected.customerId === scope.customerId);
    const cleanupReceipts = Object.hasOwn(response, "cleanupReceipts") ? response.cleanupReceipts : undefined;
    if (cleanupReceipts !== undefined) requireValue(Array.isArray(cleanupReceipts));
    const preparedCleanupReceipts = cleanupReceipts === undefined ? undefined
      : await Promise.all(cleanupReceipts.map(receipt => prepareBenefitMemoCleanupAreaReceipt({
        receipt, realmId: scope.realmId, storeId: scope.storeId, customerId: scope.customerId,
      })));
    if (action === "resolve") {
      const resolutionCleanup = preparedCleanupReceipts?.length ? { proof: { selections: preparedCleanupReceipts.flatMap(value => value.proof.selections) } } : null;
      requireValue(same(response.data.resolution, expected.resolution)
        || sameBenefitValueAfterMemoCleanup(response.data.resolution, expected.resolution, resolutionCleanup)
        || sameBenefitValueAfterMemoCleanup(expected.resolution, response.data.resolution, resolutionCleanup));
      return { rows: [await prepareReceipt("transaction", expected.transaction, response.data, scope, preparedCleanupReceipts)], page: null, cleanupReceipts: preparedCleanupReceipts };
    }
    if (action === "push" || action === "adopt") {
      return { rows: [await prepareReceipt(action === "push" ? "transaction" : "baseline", expected.transaction ?? expected.review, response.data, scope, preparedCleanupReceipts)], page: null, cleanupReceipts: preparedCleanupReceipts };
    }
    requireValue(action === "pull");
    const page = response.data;
    requireValue(exact(page, ["realmId", "storeId", "customerId", "after", "highWater", "nextCursor", "hasMore", "items"]));
    inScope(page, scope, { realm: true });
    requireValue(page.after === expected.after && integer(page.after) && integer(page.highWater, page.after)
      && integer(page.nextCursor, page.after) && page.nextCursor <= page.highWater && typeof page.hasMore === "boolean"
      && page.hasMore === (page.nextCursor < page.highWater) && Array.isArray(page.items) && page.items.length <= expected.limit
      && integer(expected.limit, 1) && expected.limit <= 50);
    let previous = page.after;
    for (const item of page.items) {
      requireValue(exact(item, ["sequence", "kind", "original", "receipt"]) && integer(item.sequence, previous + 1) && item.sequence <= page.highWater);
      previous = item.sequence;
    }
    requireValue(page.nextCursor === previous && (!page.hasMore || page.items.length > 0));
    const rows = await Promise.all(page.items.map(async item => ({ ...await prepareReceipt(item.kind, item.original, item.receipt, scope, preparedCleanupReceipts), sequence: item.sequence })));
    return { rows, page: { after: page.after, highWater: page.highWater, nextCursor: page.nextCursor, hasMore: page.hasMore }, cleanupReceipts: preparedCleanupReceipts };
  } catch (error) {
    if (error instanceof BenefitReplicaError) throw error;
    failBenefitReplica("INVALID_BENEFIT_RESPONSE");
  }
}

/** Read model only. It NEVER rewrites authored accounts/journals, invents a
 * server-accepted write baseline, or labels a native queue acceptance as ACK. */
export function buildBenefitReplicaView({ scope, heads = [], receipts = [], transactions = [], accounts = [], entries = [], complete = false }) {
  const acceptedEntries = new Map(), acceptedEntryCleanups = new Map(), acceptedTransactions = new Map(), acceptedTransactionCleanups = new Map(), acceptedPurchases = new Map(), latest = new Map();
  const revisions = new Map();
  const cleanups = receipts.map(row => row.cleanupRepresentation).filter(Boolean);
  const basisKey = value => json(cleanups.reduce((projected, cleanup) => projectBenefitMemoCleanupValue(projected, cleanup), value));
  const knownBases = new Set(heads.map(row => basisKey(row.projection.registrationAccount)));
  const putExact = (map, value, cleanupMap = null, cleanup = null) => {
    const previous = map.get(value.id);
    const previousCleanup = cleanupMap?.get(value.id) ?? null;
    if (previous && !sameBenefitValueAfterMemoCleanup(previous, value, previousCleanup)
      && !sameBenefitValueAfterMemoCleanup(value, previous, cleanup)) failBenefitReplica("BENEFIT_ORIGINAL_MISMATCH");
    map.set(value.id, value);
    if (cleanup && cleanupMap) cleanupMap.set(value.id, cleanup);
  };
  for (const row of receipts) {
    for (const projection of row.receipt.projections) {
      if (!revisions.has(projection.accountId)) revisions.set(projection.accountId, new Set());
      revisions.get(projection.accountId).add(projection.serverRevision);
    }
    if (row.kind === "baseline") {
      const selected = row.selected ?? benefitBaselineSelected(row.original);
      const txCleanups = new Map(selected.transactions.map(tx => [tx.id, transactionCleanupForReceipt(row, tx)]));
      const entryCleanups = new Map();
      for (const tx of selected.transactions) for (const entry of tx.entries) if (txCleanups.get(tx.id)) entryCleanups.set(entry.id, txCleanups.get(tx.id));
      selected.entries.forEach(e => putExact(acceptedEntries, e, acceptedEntryCleanups, entryCleanups.get(e.id) ?? null));
      selected.transactions.forEach(tx => putExact(acceptedTransactions, tx, acceptedTransactionCleanups, txCleanups.get(tx.id) ?? null));
      selected.purchases.forEach(p => putExact(acceptedPurchases, p));
      const adopted = new Set(selected.accounts.map(account => account.id));
      for (const source of row.original.originals.sources) {
        source.accounts.filter(account => adopted.has(account.id)).forEach(account => knownBases.add(basisKey(account)));
      }
    } else {
      const previous = latest.get(row.original.id);
      if (!previous || previous.receipt.decisionSeq < row.receipt.decisionSeq) latest.set(row.original.id, row);
      if (row.receipt.status === "applied") {
        putExact(acceptedTransactions, row.original, acceptedTransactionCleanups, row.cleanupRepresentation ?? null);
        row.original.entries.forEach(e => putExact(acceptedEntries, e, acceptedEntryCleanups, row.cleanupRepresentation ?? null));
        if (row.original.purchase) putExact(acceptedPurchases, row.original.purchase);
      }
    }
  }
  for (const tx of acceptedTransactions.values()) for (const mutation of tx.mutations) {
    if (mutation.before) knownBases.add(basisKey(mutation.before));
    knownBases.add(basisKey(mutation.after));
  }
  const originals = transactions.filter(tx => tx.storeId === scope.storeId && tx.customerId === scope.customerId);
  const values = new Map(heads.map(row => [row.accountId, { accountId: row.accountId, originalAccount: row.projection.registrationAccount,
    serverValue: row.projection.currentValue, provisionalValue: row.projection.currentValue, serverRevision: row.projection.serverRevision,
    localValue: null, pendingTransactionIds: [], issues: [] }]));
  const transactionStates = [], pending = [], projectedEntries = new Map(acceptedEntries), projectedEntryCleanups = new Map(acceptedEntryCleanups);
  for (const account of accounts.filter(a => a.storeId === scope.storeId && a.customerId === scope.customerId)) {
    if (!values.has(account.id)) values.set(account.id, { accountId: account.id, originalAccount: account, serverValue: null, provisionalValue: null,
      serverRevision: null, localValue: account.currentValue, pendingTransactionIds: [], issues: [] });
    else values.get(account.id).localValue = account.currentValue;
  }
  const mark = (tx, code) => {
    for (const mutation of tx.mutations) {
      if (!values.has(mutation.accountId)) values.set(mutation.accountId, { accountId: mutation.accountId, originalAccount: mutation.after,
        serverValue: null, provisionalValue: null, serverRevision: null, localValue: null, pendingTransactionIds: [], issues: [] });
      const value = values.get(mutation.accountId);
      value.provisionalValue = null;
      if (!value.issues.includes(code)) value.issues.push(code);
    }
  };
  for (const tx of originals) {
    const accepted = acceptedTransactions.get(tx.id), row = latest.get(tx.id);
    if (row?.receipt.resolution?.choice === "keep-pc") {
      requireValue(sameBenefitValueAfterMemoCleanup(row.original, tx, row.cleanupRepresentation ?? acceptedTransactionCleanups.get(tx.id)), "BENEFIT_ORIGINAL_MISMATCH");
      transactionStates.push({ transactionId: tx.id, state: "resolved", code: row.receipt.code }); continue;
    }
    if (accepted) {
      requireValue(sameBenefitValueAfterMemoCleanup(accepted, tx, acceptedTransactionCleanups.get(tx.id)), "BENEFIT_ORIGINAL_MISMATCH");
      transactionStates.push({ transactionId: tx.id, state: "confirmed", code: row?.receipt.code ?? "BASELINE_COVERED" }); continue;
    }
    if (row) requireValue(sameBenefitValueAfterMemoCleanup(row.original, tx, row.cleanupRepresentation ?? acceptedTransactionCleanups.get(tx.id)), "BENEFIT_ORIGINAL_MISMATCH");
    // Legacy baseline may already cover events without having had their journal.
    // Do not double-deduct; still send that journal to obtain its exact receipt.
    const coveredCount = tx.entries.filter(e => acceptedEntries.has(e.id)
      && sameBenefitValueAfterMemoCleanup(acceptedEntries.get(e.id), e, acceptedEntryCleanups.get(e.id))).length;
    const covered = coveredCount === tx.entries.length && tx.references.every(e => acceptedEntries.has(e.id)
      && sameBenefitValueAfterMemoCleanup(acceptedEntries.get(e.id), e, acceptedEntryCleanups.get(e.id)))
      && (!tx.purchase || same(acceptedPurchases.get(tx.purchase.id) ?? null, tx.purchase));
    const state = row?.receipt.status ?? (covered ? "awaiting-receipt" : "pending");
    const stateRow = { transactionId: tx.id, state, code: row?.receipt.code ?? "NONE" }; transactionStates.push(stateRow);
    for (const mutation of tx.mutations) {
      if (values.has(mutation.accountId)) values.get(mutation.accountId).pendingTransactionIds.push(tx.id);
    }
    if (covered && !row) continue;
    if (state === "review" || state === "waiting") { mark(tx, row.receipt.code); continue; }
    if (coveredCount) { stateRow.state = "review"; stateRow.code = "BENEFIT_PARTIAL_COVERAGE"; mark(tx, stateRow.code); continue; }
    pending.push({ tx, stateRow });
  }
  // Causality comes from exact original before/after snapshots and references,
  // not phone clocks. An earlier timestamp cannot jump ahead of its dependency.
  const dependencies = new Map(), afterOwners = new Map(), entryOwners = new Map();
  const owner = (map, key, transactionId) => { if (!map.has(key)) map.set(key, new Set()); map.get(key).add(transactionId); };
  for (const { tx } of pending) {
    tx.mutations.forEach(m => owner(afterOwners, basisKey(m.after), tx.id));
    tx.entries.forEach(e => owner(entryOwners, e.id, tx.id));
  }
  for (const { tx } of pending) {
    const needed = new Set();
    for (const mutation of tx.mutations) if (mutation.before) {
      for (const other of afterOwners.get(basisKey(mutation.before)) ?? []) if (other !== tx.id) needed.add(other);
    }
    for (const entry of tx.references) for (const other of entryOwners.get(entry.id) ?? []) if (other !== tx.id) needed.add(other);
    for (const basis of tx.writeBases ?? []) for (const ref of basis.pending) if (!acceptedTransactions.has(ref.transactionId)) needed.add(ref.transactionId);
    dependencies.set(tx.id, needed);
  }
  const done = new Set(), localProjectionOrder = []; let remaining = [...pending];
  while (remaining.length) {
    const ready = remaining.filter(item => [...dependencies.get(item.tx.id)].every(key => done.has(key)));
    if (!ready.length) { remaining.forEach(({ tx, stateRow }) => { stateRow.state = "review"; stateRow.code = "BENEFIT_PENDING_DEPENDENCY"; mark(tx, stateRow.code); }); break; }
    for (const { tx, stateRow } of ready) {
      let code = null; const changes = new Map(), workingEntries = new Map(projectedEntries), workingEntryCleanups = new Map(projectedEntryCleanups);
      // Local algebra only. Sending/authoring also verifies the hashes; the PC
      // independently resolves every immutable receipt and dependency.
      for (const basis of tx.writeBases ?? []) {
        try {
          const row = findBenefitBasisReceipt(receipts, basis.anchor);
          const projection = row?.receipt.projections.find(p => p.accountId === basis.accountId);
          const dependencies = basis.pending.map(ref => acceptedTransactions.get(ref.transactionId)
            ?? originals.find(t => t.id === ref.transactionId && localProjectionOrder.includes(t.id)));
          const account = materializeBenefitWriteBasis(projection, dependencies);
          const before = tx.mutations.find(m => m.accountId === basis.accountId)?.before;
          if (basisKey(account) !== basisKey(before)) throw new Error("basis mismatch");
          knownBases.add(basisKey(before));
        } catch { code = "ACCOUNT_BASELINE_NOT_READY"; }
      }
      for (const reference of tx.references) {
        if (!workingEntries.has(reference.id)
          || !sameBenefitValueAfterMemoCleanup(workingEntries.get(reference.id), reference, workingEntryCleanups.get(reference.id))) code = "ORIGINAL_ENTRY_NOT_READY";
        if ([...workingEntries.values()].some(e => ["cancel", "restore"].includes(e.action) && e.originalEntryId === reference.id)) code = "ALREADY_REVERSED";
      }
      for (const mutation of tx.mutations) {
        const value = values.get(mutation.accountId);
        if (!value || value.issues.length || basisKey(terms(value.originalAccount)) !== basisKey(terms(mutation.after))) { code = "BENEFIT_PENDING_DEPENDENCY"; continue; }
        if (mutation.before === null && value.serverValue !== null) { code = "ACCOUNT_ALREADY_REGISTERED"; continue; }
        if (mutation.before && value.provisionalValue === null) { code = "ACCOUNT_BASELINE_NOT_READY"; continue; }
        if (mutation.before && !knownBases.has(basisKey(mutation.before))) { code = "ACCOUNT_BASELINE_NOT_READY"; continue; }
        let balance = mutation.before ? value.provisionalValue : 0;
        for (const entry of tx.entries.filter(e => e.accountId === mutation.accountId)) {
          if (workingEntries.has(entry.id)) { code = "ENTRY_ID_REUSED"; continue; }
          if (["consume", "correct"].includes(entry.action) && entry.usageDelta > 0) {
            try {
              const usage = calculateBenefitUsage([...workingEntries.values()], mutation.accountId, entry.occurredAt);
              validateBenefitConsumption(value.originalAccount, { quantity: entry.usageDelta, occurredAt: entry.occurredAt,
                programId: entry.programId, monthlyUsed: usage.monthly, periodUsed: usage.period, usageWarning: usesBenefitWarningPolicy(tx) });
            } catch (error) { code = error.code ?? "INVALID_BENEFIT_TRANSACTION"; }
          }
          balance += entry.delta; workingEntries.set(entry.id, entry); workingEntryCleanups.delete(entry.id);
        }
        if (!finite(balance)) code = "BENEFIT_VALUE_OUT_OF_RANGE";
        if (balance < 0 && !usesBenefitWarningPolicy(tx) && (!tx.entries.some(e => e.accountId === mutation.accountId && e.approval) || balance < mutation.after.currentValue)) code = "INSUFFICIENT_BENEFIT";
        changes.set(mutation.accountId, balance);
      }
      if (code) { stateRow.state = "review"; stateRow.code = code; mark(tx, code); }
      else {
        for (const [accountId, balance] of changes) values.get(accountId).provisionalValue = balance;
        for (const entry of tx.entries) { projectedEntries.set(entry.id, entry); projectedEntryCleanups.delete(entry.id); }
        tx.mutations.forEach(m => knownBases.add(basisKey(m.after)));
        localProjectionOrder.push(tx.id);
      }
      done.add(tx.id);
    }
    remaining = remaining.filter(item => !done.has(item.tx.id));
  }
  const knownLocalEntries = new Set(originals.flatMap(tx => tx.entries.map(e => e.id)));
  for (const entry of entries.filter(e => e.storeId === scope.storeId && e.customerId === scope.customerId)) {
    const accepted = acceptedEntries.get(entry.id);
    if (accepted && !sameBenefitValueAfterMemoCleanup(accepted, entry, acceptedEntryCleanups.get(entry.id))) failBenefitReplica("BENEFIT_ORIGINAL_MISMATCH");
    if (!accepted && !knownLocalEntries.has(entry.id)) {
      const value = values.get(entry.accountId);
      if (value) { value.provisionalValue = null; if (!value.issues.includes("BENEFIT_LEGACY_REVIEW_REQUIRED")) value.issues.push("BENEFIT_LEGACY_REVIEW_REQUIRED"); }
    }
  }
  const attention = new Map([...latest.values()].filter(row => row.receipt.status !== "applied" && !row.receipt.resolution && !acceptedTransactions.has(row.original.id))
    .map(row => [row.original.id, { transactionId: row.original.id, state: row.receipt.status, code: row.receipt.code,
      deviceId: row.original.deviceId, accountIds: row.original.mutations.map(m => m.accountId) }]));
  for (const state of transactionStates.filter(tx => tx.state === "review" || tx.state === "waiting")) {
    const tx = originals.find(tx => tx.id === state.transactionId);
    attention.set(state.transactionId, { ...state, deviceId: tx.deviceId, accountIds: tx.mutations.map(m => m.accountId) });
  }
  const baselineRequired = [...values.values()].filter(value => value.issues.includes("BENEFIT_LEGACY_REVIEW_REQUIRED")
    || (value.serverValue === null && value.pendingTransactionIds.length === 0)).map(value => value.accountId);
  for (const value of values.values()) {
    // A later direct ACK can already contain an earlier local save whose ACK
    // was lost. Without every preceding receipt, adding that local delta again
    // is not a reliable estimate. Keep its original pending, show collection
    // pending, and let the writer use the last contiguous feed prefix instead.
    value.receiptCollectionPending = Boolean(value.pendingTransactionIds.length && value.serverRevision
      && (revisions.get(value.accountId)?.size ?? 0) < value.serverRevision);
    if (value.receiptCollectionPending) value.provisionalValue = null;
  }
  return { ...scope, complete, accounts: [...values.values()].map(value => ({ ...value,
    usageSummary: buildBenefitUsageSummary(value, { receipts, transactions: originals, latest, projectedIds: new Set(localProjectionOrder), projectedEntries: [...projectedEntries.values()], complete }),
    state: value.issues.length ? "review" : value.receiptCollectionPending ? "receiving" : value.pendingTransactionIds.length ? "pending" : value.serverValue === null ? "baseline-required" : complete ? "confirmed" : "receiving" })),
    transactions: transactionStates, attention: [...attention.values()], baselineRequired, acceptedEntries: [...acceptedEntries.values()],
    acceptedPurchases: [...acceptedPurchases.values()],
    reviewItems: [...latest.values()].filter(row => row.receipt.status === "review" && !row.receipt.resolution).map(row => ({ transaction: row.original, receipt: row.receipt,
      heads: row.original.mutations.map(mutation => ({ accountId: mutation.accountId, head: heads.find(head => head.accountId === mutation.accountId)?.projection ?? null })) })),
    resolutions: [...latest.values()].filter(row => row.receipt.resolution).map(row => ({ transactionId: row.original.id, resolution: row.receipt.resolution, receipt: row.receipt })),
    pending: transactionStates.filter(tx => !["confirmed", "resolved"].includes(tx.state)).length,
    review: attention.size, localProjectionOrder, projectedEntries: [...projectedEntries.values()] };
}
