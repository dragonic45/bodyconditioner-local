import { STORE_NAMES as S } from "../domain/clinic.js";
import { canonicalizeJson as json, sha256Base64Url } from "../domain/deviceSync.js";
import { buildBenefitBaselineReview, validateBenefitBaselineSources } from "../domain/benefitBaselineReview.js";
import { createBenefitSyncReplica } from "./benefitSyncReplicaDb.js";
import { loadBenefitBaselineSource, saveBenefitBaselineReview } from "./benefitBaselineReviewsDb.js";
import { getAll, requestToPromise as req, transactionDone } from "./clinicDb.js";
import { makeBenefitResolution } from "../domain/benefitResolution.js";
import { rememberCustomerRetentionBenefitFacts } from "./customerRetentionLinkDb.js";

const fail = code => { throw Object.assign(new Error(code), { code }); };
const hash = async value => `sha256:${await sha256Base64Url(json(value))}`;
// A local projection can detect an overlap before PC has received the original.
// Only an exact PC receipt may stop transmission, not that local warning.
const receivedTransactions = view => new Set([
  ...view.transactions.filter(row => ["confirmed", "resolved"].includes(row.state)).map(row => row.transactionId),
  ...view.reviewItems.map(row => row.transaction.id),
]);

/** App orchestration. IDB originals are the durable PC outbox; Android also
 * copies them to its encrypted background queue. Neither queue is an ACK. */
export function createBenefitWorkspace({ db, identity, kind, getContext, exchange, queue = null, ensureCustomer = async () => {} }) {
  const replica = createBenefitSyncReplica({ db, ...identity, getContext, exchange });
  const scope = customerId => ({ realmId: identity.realmId, storeId: identity.storeId, customerId });
  const sourceDescriptor = customerId => ({ ...scope(customerId), deviceId: identity.deviceId,
    sourceId: `benefit-source:${identity.deviceId}:${customerId}`, label: kind === "pc" ? "PC" : "휴대폰", kind });
  const running = new Map(), last = new Map();
  const cacheKey = customerId => `benefit-sources:${json([identity.realmId, identity.storeId, identity.deviceId, customerId])}`;
  async function data(customerId) {
    const context = getContext(); context.assertCurrent();
    const [view, writing] = await Promise.all([replica.readCustomer(customerId), replica.prepareCustomerWrite(customerId)]);
    context.assertCurrent();
    const usable = new Map(writing.accounts.map(a => [a.id, a]));
    const accounts = view.accounts.map(value => ({ ...(usable.get(value.accountId) ?? value.originalAccount),
      syncState: value.state, syncWritable: usable.has(value.accountId),
      // An uncertain received amount is never displayed as zero or as spendable.
      ...(usable.has(value.accountId) ? {} : { currentValue: null }),
      pcValue: value.serverValue, localRecordedValue: value.localValue }));
    const tx = db.transaction(S.benefitSyncState, "readonly"), done = transactionDone(tx);
    const cache = await req(tx.objectStore(S.benefitSyncState).get(cacheKey(customerId))); await done; context.assertCurrent();
    await rememberCustomerRetentionBenefitFacts(db, { customerId, identity, accounts,
      benefitWrite: writing }, context);
    const status = last.get(customerId) ?? { running: false, code: null, checkedAt: null };
    return { accounts, entries: writing.entries, view, ...status,
      reviewCount: view.review + view.baselineRequired.length,
      comparison: cache?.input ?? null, comparisonAt: cache?.receivedAt ?? null,
      deviceKinds: Object.fromEntries([...(cache?.input?.sources ?? []).map(source => [source.deviceId, source.kind]), [identity.deviceId, kind]]),
      state: status.running ? "sending" : view.review || view.baselineRequired.length ? "review"
        : status.code ? "waiting" : view.pending ? "pending" : view.complete ? "confirmed" : "local" };
  }
  async function pull(customerId) {
    for (let page = 0; page < 50; page += 1) {
      const view = await replica.pullCustomer(customerId);
      if (view.complete) return view;
    }
    fail("BENEFIT_FEED_REQUIRED");
  }
  async function originals(customerId) {
    const context = getContext(); context.assertCurrent();
    const [transactions, reviews, states] = await Promise.all([getAll(db, S.benefitTransactions), getAll(db, S.benefitBaselineReviews), getAll(db, S.benefitSyncState)]);
    context.assertCurrent();
    const own = value => value.deviceId === identity.deviceId && value.storeId === identity.storeId && value.customerId === customerId;
    return { transactions: transactions.filter(own), reviews: reviews.filter(own), resolutions: states.filter(row => row.kind === "benefit-resolution-intent" && own(row)) };
  }
  async function cacheSources(customerId, input, context) {
    const tx = db.transaction(S.benefitSyncState, "readwrite"), done = transactionDone(tx); done.catch(() => undefined);
    try {
      context.assertCurrent(); await req(tx.objectStore(S.benefitSyncState).put({ id: cacheKey(customerId),
        scopeKey: json([identity.realmId, identity.storeId, customerId]), kind: "benefit-sources", input, receivedAt: new Date().toISOString() }));
      context.assertCurrent(); await done;
    } catch (error) { try { tx.abort(); } catch {} try { await done; } catch {} throw error; }
  }
  async function updateComparison(customerId) {
    const context = getContext(); context.assertCurrent();
    // Export only unadopted originals. Received/provisional balances are never
    // turned into new baseline snapshots with only this device's history.
    const own = await loadBenefitBaselineSource(db, sourceDescriptor(customerId), { ...context, unadoptedOnly: true });
    await exchange("snapshot", { customerId, source: own }, identity); context.assertCurrent();
    const byDevice = new Map(); let after = 0;
    for (let count = 0; count < 50; count += 1) {
      const response = await exchange("sources", { customerId, after, limit: 8 }, identity), page = response.data;
      context.assertCurrent();
      if (!Array.isArray(page?.items) || page.after !== after || !Number.isSafeInteger(page.nextCursor)
        || page.nextCursor < after || (page.hasMore && page.nextCursor <= after)) fail("BENEFIT_RESPONSE_INVALID");
      for (const row of page.items) {
        if (!row.authorizationCurrent || row.fingerprint !== await hash(row.source)) fail("BENEFIT_SOURCE_CHANGED");
        const validated = validateBenefitBaselineSources({ ...scope(customerId), sources: [row.source] }).sources[0];
        byDevice.set(validated.deviceId, validated);
      }
      after = page.nextCursor;
      if (!page.hasMore) break;
      if (count === 49) fail("BENEFIT_SOURCE_CHANGED");
    }
    if (json(byDevice.get(identity.deviceId)) !== json(own)) fail("BENEFIT_SOURCE_CHANGED");
    const input = validateBenefitBaselineSources({ ...scope(customerId), sources: [...byDevice.values()] });
    await cacheSources(customerId, input, context);
    return input;
  }
  async function transfer(customerId) {
    const context = getContext(); context.assertCurrent();
    last.set(customerId, { running: true, code: null, checkedAt: null });
    try {
      if (queue) await queue.collect((...args) => replica.acceptNativeResult(...args));
      const stored = await originals(customerId);
      let view = await replica.readCustomer(customerId);
      const received = receivedTransactions(view);
      // A durable Android copy is made before any network work. Offline saves
      // remain transferable even if the WebView is then suspended.
      if (queue) {
        for (const transaction of stored.transactions) if (!received.has(transaction.id)) {
          await queue.enqueue("push", { customerId, transaction });
        }
        const receipts = await getAll(db, S.benefitSyncReceipts); context.assertCurrent();
        for (const review of stored.reviews) if (review.selections.some(s => s.status === "prepared")
          && !receipts.some(r => r.kind === "baseline" && r.original.id === review.id)) await queue.enqueue("adopt", { customerId, review });
      }
      await ensureCustomer(customerId); context.assertCurrent();
      view = await pull(customerId);
      const changedReviews = new Set();
      for (const row of stored.resolutions) {
        const selected = row.request.resolution;
        if (view.resolutions.some(item => item.transactionId === selected.transactionId)) continue;
        const candidate = view.reviewItems.find(item => item.transaction.id === selected.transactionId);
        if (!candidate || candidate.receipt.decisionSeq !== selected.previousDecisionSeq
          || candidate.receipt.fingerprint !== selected.transactionFingerprint || json(candidate.heads) !== json(selected.heads)) {
          // Preserve the stale choice as evidence, but do not let it prevent a
          // newly reviewed choice or an unrelated saved transaction from sending.
          changedReviews.add(selected.transactionId); continue;
        }
        try {
          if (queue) await queue.enqueue("resolve", row.request);
          else view = await replica.resolveReview(row.request);
        } catch (error) {
          if (error.code !== "BENEFIT_REVIEW_CHANGED") throw error;
          changedReviews.add(selected.transactionId); view = await pull(customerId);
        }
        context.assertCurrent();
      }
      if (!queue) {
        const confirmed = receivedTransactions(view);
        for (const transaction of stored.transactions) if (!confirmed.has(transaction.id)) {
          await replica.pushTransaction(transaction.id, customerId); context.assertCurrent();
        }
      }
      // Legacy comparison is separate from ordinary new transactions.
      // Publish empty sources too, so another device can review first adoption.
      const input = await updateComparison(customerId);
      if (!queue) {
        const receipts = await getAll(db, S.benefitSyncReceipts); context.assertCurrent();
        for (const review of stored.reviews) if (review.selections.some(s => s.status === "prepared")
          && !receipts.some(r => r.kind === "baseline" && r.original.id === review.id)) {
          if (json(review.originals) !== json(input)) fail("BENEFIT_SOURCE_CHANGED");
          await replica.adoptReview(review.id, customerId);
        }
      } else {
        await queue.retry();
        await queue.collect((...args) => replica.acceptNativeResult(...args));
        view = await replica.readCustomer(customerId);
        await queue.enqueue("pull", { customerId, after: view.cursor, limit: 20 });
      }
      view = await pull(customerId); context.assertCurrent();
      const needsNewChoice = view.reviewItems.some(item => changedReviews.has(item.transaction.id));
      last.set(customerId, { running: false, code: needsNewChoice ? "BENEFIT_REVIEW_CHANGED" : null, checkedAt: new Date().toISOString() });
    } catch (error) {
      // Saved originals are never rolled back on a connection failure.
      last.set(customerId, { running: false, code: error.code ?? "BENEFIT_EXCHANGE_FAILED", checkedAt: new Date().toISOString() });
    }
    return data(customerId);
  }
  return Object.freeze({
    read: data, prepareWrite: customerId => replica.prepareCustomerWrite(customerId),
    sync(customerId) {
      if (!running.has(customerId)) running.set(customerId, transfer(customerId).finally(() => running.delete(customerId)));
      return running.get(customerId);
    },
    async prepareReview(customerId, input, decision) {
      const context = getContext(); context.assertCurrent();
      if (input.customerId !== customerId) fail("BENEFIT_RESPONSE_SCOPE_MISMATCH");
      buildBenefitBaselineReview(input);
      return saveBenefitBaselineReview(db, input, decision, { ...context, unadoptedOnly: true });
    },
    async prepareResolution(customerId, candidate, input) {
      const context = getContext(); context.assertCurrent();
      if (candidate.transaction.customerId !== customerId) fail("BENEFIT_RESPONSE_SCOPE_MISMATCH");
      const current = await replica.readCustomer(customerId);
      if (!current.reviewItems.some(row => json(row) === json(candidate))) fail("BENEFIT_REVIEW_CHANGED");
      const resolution = makeBenefitResolution(candidate, input, context);
      const tx = db.transaction([S.benefitSyncState, S.benefitSyncReceipts, S.benefitSyncHeads], "readwrite"), done = transactionDone(tx); done.catch(() => {});
      try {
        context.assertCurrent();
        const states = tx.objectStore(S.benefitSyncState), rows = await req(tx.objectStore(S.benefitSyncReceipts).getAll());
        const latest = rows.filter(row => row.scopeKey === json([identity.realmId, identity.storeId, customerId]) && row.original.id === candidate.transaction.id)
          .sort((a, b) => b.receipt.decisionSeq - a.receipt.decisionSeq)[0];
        const heads = await req(tx.objectStore(S.benefitSyncHeads).getAll());
        const compared = candidate.transaction.mutations.map(m => ({ accountId: m.accountId,
          head: heads.find(row => row.scopeKey === json([identity.realmId, identity.storeId, customerId]) && row.accountId === m.accountId)?.projection ?? null }));
        if (json(latest?.receipt) !== json(candidate.receipt) || json(compared) !== json(candidate.heads)) fail("BENEFIT_REVIEW_CHANGED");
        const row = { id: resolution.id, scopeKey: json([identity.realmId, identity.storeId, customerId]), kind: "benefit-resolution-intent", ...identity, customerId,
          request: { customerId, transaction: candidate.transaction, resolution } };
        const existing = await req(states.get(row.id));
        if (existing && json(existing) !== json(row)) fail("BENEFIT_RESOLUTION_ID_REUSED");
        if (!existing) await req(states.add(row));
        context.assertCurrent(); await done; return row;
      } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
    },
  });
}
