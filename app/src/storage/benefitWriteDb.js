import { STORE_NAMES as S } from "../domain/clinic.js";
import { canonicalizeJson as json, sha256Base64Url } from "../domain/deviceSync.js";
import { normalizeActor } from "../domain/returnCyclesBenefits.js";
import { buildBenefitReplicaView, failBenefitReplica as fail } from "../domain/benefitSyncReplica.js";
import { benefitBasisAnchor, findBenefitBasisReceipt, materializeBenefitWriteBasis } from "../domain/benefitWriteBasis.js";

const preparations = new WeakMap();
const receiveStores = [S.benefitSyncReceipts, S.benefitSyncHeads, S.benefitSyncEvents, S.benefitSyncState];
const hash = async value => `sha256:${await sha256Base64Url(json(value))}`;
const actorKey = actor => json({ ...normalizeActor(actor), authGrantId: actor.authGrantId ?? null });
const same = (a, b) => json(a) === json(b);
const snapshot = loaded => json({ ...loaded, state: loaded.state ?? null });
const checked = fn => {
  const value = fn?.();
  if (value?.then) { Promise.resolve(value).catch(() => undefined); fail("BENEFIT_CURRENT_SESSION_REQUIRED"); }
  if (value === false) fail("BENEFIT_CURRENT_SESSION_REQUIRED");
};

// Receipt-only ACKs can be ahead of the contiguous feed. Do not use such a
// balance for new work: it might already include an uncollected local ACK.
// Preserve offline work on the last complete prefix, without a network wait.
function receivedPrefix(loaded) {
  const ids = new Set(loaded.events.filter(e => e.sequence <= (loaded.state?.cursor ?? 0)).map(e => e.receiptId));
  const receipts = loaded.receipts.filter(r => ids.has(r.id)), heads = new Map();
  for (const row of receipts) for (const projection of row.receipt.projections) {
    if ((heads.get(projection.accountId)?.projection.serverRevision ?? 0) < projection.serverRevision) {
      heads.set(projection.accountId, { accountId: projection.accountId, projection, receiptId: row.id });
    }
  }
  return { ...loaded, receipts, heads: [...heads.values()] };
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

export async function prepareBenefitWrite({ db, identity, scope, loaded, current, actor, readCurrent }) {
  current();
  const original = structuredClone(loaded), prefix = receivedPrefix(original);
  const view = buildBenefitReplicaView({ scope, ...prefix, complete: true });
  const accounts = [], bases = [], blockedAccounts = [], history = new Map(view.projectedEntries.map(e => [e.id, e]));
  const originals = new Map(prefix.receipts.flatMap(r => r.kind === "transaction" ? [[r.original.id, { transaction: r.original, cleanup: r.cleanupRepresentation ?? null }]]
    : (r.selected?.transactions ?? []).map(t => [t.id, { transaction: t, cleanup: receiptTransactionCleanup(r, t) }])));
  for (const tx of prefix.transactions) if (!originals.has(tx.id)) originals.set(tx.id, { transaction: tx, cleanup: null });
  const transactionFor = id => originals.get(id)?.transaction;
  const fingerprintFor = async ({ transaction, cleanup }) => cleanup?.proof?.originalFingerprint ?? await hash(transaction);
  const fingerprints = new Map(await Promise.all([...originals].map(async ([id, original]) => [id, await fingerprintFor(original)])));
  // A locally stored v2 journal is never treated as safe just because its math
  // matches. Check its exact referenced hashes before continuing from it.
  for (const tx of prefix.transactions) for (const basis of tx.writeBases ?? []) {
    if (!findBenefitBasisReceipt(prefix.receipts, basis.anchor)
      || basis.pending.some(ref => fingerprints.get(ref.transactionId) !== ref.fingerprint)) fail("BENEFIT_WRITE_BASIS_MISMATCH");
  }
  for (const value of view.accounts) {
    const local = prefix.accounts.find(a => a.id === value.accountId);
    const ownPending = view.localProjectionOrder.map(transactionFor).filter(t => t?.mutations.some(m => m.accountId === value.accountId));
    const ownLast = ownPending.at(-1)?.mutations.find(m => m.accountId === value.accountId)?.after;
    if (value.serverValue === null && !value.issues.length && ownLast?.currentValue === value.provisionalValue) {
      accounts.push(structuredClone(ownLast)); continue;
    }
    if (value.serverValue === null && local && !original.heads.some(h => h.accountId === value.accountId)) {
      // Legacy device-local history remains usable while explicit adoption is
      // outstanding. It is NOT described as a confirmed/shared balance.
      accounts.push(structuredClone(local));
      prefix.entries.filter(e => e.accountId === value.accountId).forEach(e => history.set(e.id, e));
      continue;
    }
    if (value.issues.length || value.provisionalValue === null || value.serverValue === null) {
      blockedAccounts.push({ accountId: value.accountId, codes: value.issues.length ? value.issues : ["BENEFIT_FEED_REQUIRED"] }); continue;
    }
    const pending = ownPending;
    const last = pending.at(-1)?.mutations.find(m => m.accountId === value.accountId)?.after;
    if (last && last.currentValue === value.provisionalValue) {
      // Ordinary offline continuation uses the preceding exact original. Do
      // not grow a proof on every offline save or impose an elapsed-time limit.
      accounts.push(structuredClone(last)); continue;
    }
    const head = prefix.heads.find(h => h.accountId === value.accountId);
    const row = prefix.receipts.find(r => r.id === head.receiptId);
    const account = materializeBenefitWriteBasis(head.projection, pending);
    if (account.currentValue !== value.provisionalValue) fail("BENEFIT_WRITE_BASIS_MISMATCH");
    accounts.push(account);
    bases.push({ accountId: account.id, anchor: benefitBasisAnchor(row),
      pending: pending.map(t => ({ transactionId: t.id, fingerprint: fingerprints.get(t.id) })) });
  }
  current();
  const purchases = new Map(view.acceptedPurchases.map(p => [p.id, p]));
  const keptOnPc = new Set(view.resolutions.filter(row => row.resolution.choice === "keep-pc").map(row => row.transactionId));
  for (const original of prefix.transactions) if (original.purchase && !keptOnPc.has(original.id)) {
    if (purchases.has(original.purchase.id) && !same(purchases.get(original.purchase.id), original.purchase)) fail("BENEFIT_ORIGINAL_MISMATCH");
    purchases.set(original.purchase.id, original.purchase);
  }
  const prepared = { accounts: structuredClone(accounts), entries: structuredClone([...history.values()]), purchases: structuredClone([...purchases.values()]), blockedAccounts,
    baselineRequired: view.baselineRequired, cursor: prefix.state?.cursor ?? 0 };
  preparations.set(prepared, { db, identity, scope, stamp: snapshot(original), current, readCurrent, actor: actorKey(actor),
    accounts, entries: [...history.values()], purchases: [...purchases.values()], bases });
  return prepared;
}

export const benefitWriteStores = prepared => prepared ? receiveStores : [];
export function guardBenefitWrite(prepared, assertCurrent) {
  return () => {
    checked(assertCurrent);
    if (prepared) {
      const state = preparations.get(prepared);
      if (!state) fail("BENEFIT_WRITE_PREPARATION_REQUIRED");
      state.current();
    }
  };
}

// Called inside the SAME write transaction as the new ledger and journal.
// Rechecks all local/pull state, scope and session; public returned objects are
// not authority and mutating them cannot change the writing snapshot.
export async function beginBenefitWrite(tx, prepared, { db, customerId, deviceId, actor }) {
  if (!prepared) return null;
  const state = preparations.get(prepared);
  if (!state || state.db !== db || state.scope.customerId !== customerId || state.identity.deviceId !== deviceId
    || state.actor !== actorKey(actor)) fail("BENEFIT_WRITE_PREPARATION_REQUIRED");
  state.current();
  if (snapshot(await state.readCurrent(tx)) !== state.stamp) fail("BENEFIT_WRITE_VIEW_CHANGED");
  state.current();
  const entryMap = new Map(state.entries.map(e => [e.id, e]));
  return {
    account(id) { const account = state.accounts.find(a => a.id === id); if (!account) fail("BENEFIT_ACCOUNT_REVIEW_REQUIRED"); return structuredClone(account); },
    entry: id => structuredClone(entryMap.get(id)),
    linked: id => structuredClone(state.entries.filter(e => e.originalEntryId === id)),
    history: id => structuredClone(state.entries.filter(e => e.accountId === id)),
    purchases: () => structuredClone(state.purchases),
    bases(accounts) { const ids = new Set(accounts.map(a => a.id)), bases = state.bases.filter(b => ids.has(b.accountId));
      return bases.length ? structuredClone(bases) : undefined; },
  };
}
