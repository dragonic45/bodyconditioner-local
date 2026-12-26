import { STORE_NAMES as S, createUuidV4 } from "../domain/clinic.js";
import { requireCustomerDataRequestDirector } from "../domain/customerDataRequestLedger.js";
import { CUSTOMER_PAPER_WORDING_VERSION } from "../domain/customerPaper.js";
import { validatePaperPolicyView } from "../domain/customerPaperPolicy.js";
import { shopDateKey } from "../shopDate.js";
import { requestToPromise as req, transactionDone } from "./clinicDb.js";
import { beginBenefitWrite, benefitWriteStores } from "./benefitWriteDb.js";
import { CUSTOMER_RETENTION_LINK_SCHEMA, normalizeCustomerRetentionInput, calculateCustomerRetentionLink,
  relatedRetentionVisits, customerRetentionKey, customerRetentionRecordKey, customerRetentionFingerprint as hash,
  retentionLinkFail as fail } from "../domain/customerRetentionLink.js";

const originals = [S.intakes, S.returnCheckIns, S.careRecords, S.chartSessions, S.sharedNotes];
const stores = [S.customers, S.visits, S.careEpisodes, S.benefitAccounts, S.benefitLedgerEntries, S.bundlePurchases,
  ...originals, S.syncMeta, S.benefitSyncHeads, S.benefitSyncState, S.benefitSyncReceipts, S.benefitSyncEvents, S.benefitTransactions];
export const INTERNAL_CUSTOMER_RETENTION_READ_STORES = Object.freeze([...stores]);
const same = (a, b) => hash(a) === hash(b);
const benefitKey = (storeId, customerId) => `customer-retention-benefit-facts:${JSON.stringify([storeId, customerId])}`;
const check = context => {
  const identity = requireCustomerDataRequestDirector(context?.actor);
  if (typeof context.assertCurrent !== "function") fail("CUSTOMER_RETENTION_CURRENT_REQUIRED");
  const value = context.assertCurrent();
  if (value === false || value?.then) fail("CUSTOMER_RETENTION_CURRENT_REQUIRED");
  return identity;
};
const fence = (context, identity) => { if (!same(check(context), identity)) fail("CUSTOMER_RETENTION_CURRENT_CHANGED"); };
const own = (row, customerId, storeId) => {
  if (row.customerId !== customerId || row.storeId !== storeId) fail("CUSTOMER_RETENTION_RELATION_MISMATCH");
  return row;
};
const children = async (tx, name, customerId, storeId) => (await req(tx.objectStore(name).index("customerId").getAll(customerId)))
  .map(row => own(row, customerId, storeId));
const benefitSignature = async (tx, realmId, storeId, customerId) => {
  const key = JSON.stringify([realmId, storeId, customerId]);
  const [heads, receipts, events, state, accounts, entries, purchases, transactions] = await Promise.all([
    ...[S.benefitSyncHeads, S.benefitSyncReceipts, S.benefitSyncEvents].map(name => req(tx.objectStore(name).index("scopeKey").getAll(key))),
    req(tx.objectStore(S.benefitSyncState).get(key)),
    ...[S.benefitAccounts, S.benefitLedgerEntries, S.bundlePurchases, S.benefitTransactions].map(name => req(tx.objectStore(name).index("customerId").getAll(customerId))),
  ]);
  return hash({ heads, receipts, events, state: state ?? null, accounts, entries, purchases, transactions });
};

async function modelInTransaction(tx, customerId, identity, context, sourceRecords) {
  const customer = sourceRecords ? sourceRecords.customers[0] : await req(tx.objectStore(S.customers).get(customerId));
  if (!customer || customer.deletedAt || customer.storeId !== identity.storeId) fail("CUSTOMER_RETENTION_CUSTOMER_UNAVAILABLE");
  const rows = await Promise.all([S.visits, S.careEpisodes, S.benefitAccounts, S.benefitLedgerEntries, S.bundlePurchases, ...originals]
    .map(name => sourceRecords?.[name] ?? children(tx, name, customerId, identity.storeId)));
  const [visits, episodes, localAccounts, entries, localPurchases, ...sourceRows] = rows;
  const cached = await req(tx.objectStore(S.syncMeta).get(benefitKey(identity.storeId, customerId)));
  const accounts = localAccounts.map(row => ({ ...row })), purchases = [...localPurchases];
  if (cached) {
    const current = cached.realmId === context.realmId && cached.signature === await benefitSignature(tx, cached.realmId, identity.storeId, customerId);
    for (const row of cached.accounts) {
      own(row, customerId, identity.storeId);
      const index = accounts.findIndex(a => a.id === row.id);
      const value = { ...row, name: index >= 0 ? accounts[index].name : undefined,
        deletedAt: index >= 0 ? accounts[index].deletedAt ?? null : null, syncWritable: current && row.syncWritable };
      if (index < 0) accounts.push(value); else accounts[index] = value;
    }
    for (const row of cached.purchases) if (!purchases.some(p => p.id === row.id)) purchases.push(row);
  }
  const refs = sourceRows.flatMap((values, index) => values.map(row => ({ key: customerRetentionRecordKey(originals[index], row.id),
    storeName: originals[index], recordId: row.id, revision: row.revision ?? null, fingerprint: hash(row),
    visitId: row.visitId ?? row.sourceVisitId ?? null, episodeId: row.episodeId ?? null, deletedAt: row.deletedAt ?? null })));
  const model = { customer, visits, episodes, accounts, entries, purchases, careRecords: sourceRows[2], originals: refs };
  model.fingerprint = hash({ visits, episodes, accounts, purchases, originals: refs });
  return model;
}

const validateSaved = (row, customerId, identity) => {
  if (!row) return;
  if (row.schema !== CUSTOMER_RETENTION_LINK_SCHEMA || row.customerId !== customerId || row.storeId !== identity.storeId
    || !Array.isArray(row.links)) fail("CUSTOMER_RETENTION_STORAGE_INVALID");
};
const currentDay = context => shopDateKey(context.now ?? new Date());
const candidates = context => {
  if (!context.paperPolicyView) return [];
  const view = validatePaperPolicyView(context.paperPolicyView);
  if (!view.status?.policy) return [];
  return [{ id: `received-paper-${view.status.revision}`, label: `현재 받은 종이 안내 설정 · ${CUSTOMER_PAPER_WORDING_VERSION}`,
    wordingVersion: CUSTOMER_PAPER_WORDING_VERSION, revision: view.status.revision,
    checkedAt: view.status.checkedAt, freshness: view.freshness, hqPurpose: "excluded" }];
};

async function run(db, customerId, context, work) {
  const identity = check(context);
  const tx = db.transaction(stores, "readwrite"), done = transactionDone(tx); done.catch(() => {});
  try {
    const model = await modelInTransaction(tx, customerId, identity, context);
    const store = tx.objectStore(S.syncMeta), key = customerRetentionKey(identity.storeId, customerId);
    const saved = await req(store.get(key)); validateSaved(saved, customerId, identity);
    const result = await work({ tx, store, key, saved, model, identity });
    fence(context, identity); await done; fence(context, identity); return result;
  } catch (error) {
    try { tx.abort(); } catch { /* Completed or already aborted. */ }
    await done.catch(() => {}); throw error;
  }
}

function reconciled(saved, model, context) {
  if (!saved) return null;
  const links = saved.links.map(link => {
    const calculation = calculateCustomerRetentionLink(link, model, currentDay(context));
    return same(calculation, link.calculation) ? link : { ...link, calculation,
      calculationRevision: (link.calculationRevision ?? 0) + 1, recalculatedAt: new Date(context.now ?? Date.now()).toISOString() };
  });
  return { ...saved, links, dirty: false };
}

/** INTERNAL transaction participant. The owner keeps this transaction alive,
 * verifies the source records and fences the trusted session through completion.
 * Recomputes local facts only; never writes/clears dirty or issues HQ policy. */
export async function readInternalCustomerRetentionLinksInTransaction(tx, { customerId, sourceRecords }, context) {
  const identity = check(context);
  const model = await modelInTransaction(tx, customerId, identity, context, sourceRecords);
  const saved = await req(tx.objectStore(S.syncMeta).get(customerRetentionKey(identity.storeId, customerId)));
  validateSaved(saved, customerId, identity);
  const links = (saved?.links ?? []).map(link => ({ link,
    calculation: calculateCustomerRetentionLink(link, model, currentDay(context)) }));
  fence(context, identity);
  return { modelFingerprint: model.fingerprint, links, dirty: saved?.dirty ?? null };
}

export async function reconcileCustomerRetentionLinks(db, { customerId } = {}, context = {}) {
  return run(db, customerId, context, async ({ saved, model, store }) => {
    const updated = reconciled(saved, model, context);
    if (updated && !same(updated, saved)) await req(store.put(updated));
    return updated?.links ?? [];
  });
}

export async function loadCustomerRetentionLinkWorkspace(db, { customerId } = {}, context = {}) {
  return run(db, customerId, context, async ({ saved, model, store }) => {
    const updated = reconciled(saved, model, context);
    if (updated && !same(updated, saved)) await req(store.put(updated));
    return { customer: { id: model.customer.id, storeId: model.customer.storeId, name: model.customer.name ?? "" },
      modelFingerprint: model.fingerprint, links: updated?.links ?? [], policyCandidates: candidates(context),
      episodes: model.episodes.filter(row => !row.deletedAt).map(row => ({ id: row.id, status: row.status, startedAt: row.startedAt,
        completedAt: row.completedAt, reopenedAt: row.reopenedAt, revision: row.revision })),
      visits: model.visits.filter(row => !row.deletedAt).map(row => ({ id: row.id, episodeId: row.episodeId ?? null, date: row.date,
        revision: row.revision, careStatus: model.careRecords.find(r => r.visitId === row.id && !r.deletedAt)?.status ?? null })),
      accounts: model.accounts.filter(row => !row.deletedAt && row.type === "pass").map(row => ({ id: row.id, name: row.name,
        type: row.type, validUntil: row.validUntil ?? null, status: row.status, revision: row.revision,
        needsCurrentReview: row.syncState && row.syncWritable !== true,
        usedVisitIds: [...new Set(model.entries.filter(e => e.accountId === row.id && !e.deletedAt).map(e => e.visitId).filter(Boolean))] })),
      originals: model.originals.filter(row => !row.deletedAt),
    };
  });
}

export async function saveCustomerRetentionLink(db, input, context = {}) {
  const normalized = normalizeCustomerRetentionInput(input);
  return run(db, normalized.customerId, context, async ({ model, saved, store, key, identity }) => {
    const fingerprint = hash(normalized), replay = saved?.receipts?.find(row => row.intentId === normalized.intentId);
    if (replay) {
      if (replay.fingerprint !== fingerprint) fail("CUSTOMER_RETENTION_INTENT_REUSED");
      return { linkId: replay.linkId, revision: replay.revision, duplicate: true };
    }
    if (model.fingerprint !== normalized.modelFingerprint) fail("CUSTOMER_RETENTION_SOURCE_CHANGED");
    const previous = saved?.links.find(row => row.id === normalized.linkId);
    if (normalized.linkId && (!previous || previous.revision !== normalized.expectedRevision)) fail("CUSTOMER_RETENTION_REVISION_CONFLICT");
    for (const episodeId of normalized.episodeIds) if (!model.episodes.some(row => row.id === episodeId && !row.deletedAt)) fail("CUSTOMER_RETENTION_RELATION_MISMATCH");
    for (const visitId of normalized.visitIds) if (!model.visits.some(row => row.id === visitId && !row.deletedAt)) fail("CUSTOMER_RETENTION_RELATION_MISMATCH");
    for (const recordKey of normalized.originalRecordKeys) if (!model.originals.some(row => row.key === recordKey && !row.deletedAt)) fail("CUSTOMER_RETENTION_RELATION_MISMATCH");
    for (const accountId of normalized.accountIds) if (!model.accounts.some(row => row.id === accountId && row.type === "pass" && !row.deletedAt)) fail("CUSTOMER_RETENTION_RELATION_MISMATCH");
    const visits = relatedRetentionVisits(normalized, model);
    const careFacts = normalized.careFacts.map(fact => {
      const visit = visits.find(row => row.id === fact.visitId);
      if (!visit || !model.careRecords.some(r => r.visitId === visit.id && r.status === "complete" && !r.deletedAt)
        || fact.serviceDate > currentDay(context)) fail("CUSTOMER_RETENTION_SERVICE_FACT_INVALID");
      return { ...fact, visitDate: visit.date, visitRevision: visit.revision ?? null };
    });
    const passFacts = normalized.passFacts.map(fact => {
      const account = model.accounts.find(row => row.id === fact.accountId);
      if (fact.state === "closed" && fact.date > currentDay(context)) fail("CUSTOMER_RETENTION_PASS_FACT_INVALID");
      if (fact.dateBasis === "valid_until" && (!account.validUntil || fact.state === "closed" && fact.date !== account.validUntil)) fail("CUSTOMER_RETENTION_PASS_FACT_INVALID");
      return { ...fact, validUntil: account.validUntil ?? null, accountStatus: account.status, accountRevision: account.revision ?? null };
    });
    if (normalized.noticeEvidence.policyCandidateId !== null) fail("CUSTOMER_RETENTION_NOTICE_HQ_EXCLUDED");
    if (normalized.noticeEvidence.appliedDate && normalized.noticeEvidence.appliedDate > currentDay(context)) fail("CUSTOMER_RETENTION_NOTICE_FACT_INVALID");
    const now = new Date(context.now ?? Date.now()).toISOString();
    const link = { id: previous?.id ?? createUuidV4(), revision: (previous?.revision ?? 0) + 1,
      episodeIds: normalized.episodeIds, visitIds: normalized.visitIds, originalRecordKeys: normalized.originalRecordKeys,
      accountIds: normalized.accountIds, passRelation: normalized.passRelation, careFacts, passFacts,
      passObservedEntryIds: model.entries.filter(e => !e.deletedAt && visits.some(v => v.id === e.visitId)).map(e => e.id),
      noticeEvidence: normalized.noticeEvidence, confirmedByActorId: identity.actorId, confirmedAt: now,
      history: [...(previous?.history ?? []), ...(previous ? [{ revision: previous.revision, episodeIds: previous.episodeIds,
        visitIds: previous.visitIds, originalRecordKeys: previous.originalRecordKeys, accountIds: previous.accountIds,
        passRelation: previous.passRelation, careFacts: previous.careFacts, passFacts: previous.passFacts,
        noticeEvidence: previous.noticeEvidence, confirmedByActorId: previous.confirmedByActorId, confirmedAt: previous.confirmedAt }] : [])],
      calculationRevision: previous?.calculationRevision ?? 0, recalculatedAt: now };
    link.calculation = calculateCustomerRetentionLink(link, model, currentDay(context)); link.calculationRevision += 1;
    const links = (saved?.links ?? []).filter(row => row.id !== link.id).concat(link);
    await req(store.put({ id: key, schema: CUSTOMER_RETENTION_LINK_SCHEMA, customerId: normalized.customerId,
      storeId: identity.storeId, links, dirty: false, receipts: [...(saved?.receipts ?? []),
        { intentId: normalized.intentId, fingerprint, linkId: link.id, revision: link.revision }] }));
    return { linkId: link.id, revision: link.revision, duplicate: false };
  });
}

// Called inside the original's transaction: no body, queue or HQ operation.
export async function markCustomerRetentionDirtyInTransaction(tx, { customerId, storeId, storeName, recordId }) {
  // The shared deterministic IDB fixture exposes storeNames instead of the
  // browser's DOMStringList; both represent the transaction's fixed stores.
  const includesMeta = tx.objectStoreNames?.contains(S.syncMeta) ?? tx.storeNames?.includes(S.syncMeta);
  const monitored = [S.customers, S.visits, S.careEpisodes, ...originals, S.benefitAccounts, S.benefitLedgerEntries, S.bundlePurchases];
  if (!customerId || !storeId || includesMeta === false || !monitored.includes(storeName)) return;
  try {
    const store = tx.objectStore(S.syncMeta), key = customerRetentionKey(storeId, customerId), row = await req(store.get(key));
    if (!row || row.schema !== CUSTOMER_RETENTION_LINK_SCHEMA) return;
    await req(store.put({ ...row, dirty: true, lastChange: { storeName, recordId } }));
  } catch (error) {
    // A synchronous metadata write failure must not commit the original while
    // losing its durable recalculation marker.
    try { tx.abort(); } catch { /* Already aborted. */ }
    throw error;
  }
}

// Only the existing checked benefit workspace calls this. It is a local fact
// cache, re-bound to the exact stored head/state on every retention read.
export async function rememberCustomerRetentionBenefitFacts(db, { customerId, identity, accounts, benefitWrite }, context) {
  const current = () => {
    if (context.actor?.authenticated !== true || context.actor.storeId !== identity.storeId
      || context.realmId !== identity.realmId || typeof context.assertCurrent !== "function") fail("CUSTOMER_RETENTION_CURRENT_REQUIRED");
    const result = context.assertCurrent();
    if (result === false || result?.then) fail("CUSTOMER_RETENTION_CURRENT_REQUIRED");
  };
  current();
  if (!benefitWrite) fail("CUSTOMER_RETENTION_BENEFIT_PREPARATION_REQUIRED");
  const tx = db.transaction([...new Set([S.syncMeta, S.customers, S.benefitAccounts, S.benefitLedgerEntries,
    S.benefitTransactions, S.benefitBaselineReviews, S.bundlePurchases, S.bundleEvents, ...benefitWriteStores(benefitWrite)])], "readwrite"), done = transactionDone(tx); done.catch(() => {});
  try {
    const store = tx.objectStore(S.syncMeta), key = customerRetentionKey(identity.storeId, customerId), link = await req(store.get(key));
    const checked = await beginBenefitWrite(tx, benefitWrite, { db, customerId, deviceId: identity.deviceId, actor: context.actor });
    {
      const headers = accounts.map(value => {
        const a = value.syncWritable === true ? checked.account(value.id) : value;
        return { id: a.id, customerId: a.customerId, storeId: a.storeId, type: a.type,
          validUntil: a.validUntil ?? null, status: a.status, revision: a.revision ?? null,
          syncState: value.syncState, syncWritable: value.syncWritable === true };
      });
      const exchanges = checked.purchases().map(p => ({ id: p.id, customerId: p.customerId, storeId: p.storeId,
        exchange: p.exchange ? { previousPurchaseId: p.exchange.previousPurchaseId,
          retiredAccounts: p.exchange.retiredAccounts?.map(a => ({ accountId: a.accountId })) ?? [] } : null }));
      for (const row of [...headers, ...exchanges]) own(row, customerId, identity.storeId);
      const value = { id: benefitKey(identity.storeId, customerId), realmId: identity.realmId,
        accounts: headers, purchases: exchanges, signature: await benefitSignature(tx, identity.realmId, identity.storeId, customerId) };
      const previous = await req(store.get(value.id));
      if (!same(previous ?? null, value)) {
        await req(store.put(value));
        if (link) await req(store.put({ ...link, dirty: true }));
      }
    }
    current(); await done;
  } catch (error) { try { tx.abort(); } catch {} await done.catch(() => {}); throw error; }
}
