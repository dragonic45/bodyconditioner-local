import { STORE_NAMES as S, createUuidV4, createDeviceId } from "../domain/clinic.js";
import { makeBenefitAccount, makeBenefitLedgerEntry } from "../domain/returnCyclesBenefits.js";
import { assertBundleActor, BundleError, normalizeBundle, prepareBundlePurchase, bundleIntentFingerprint } from "../domain/programBundles.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";
import { appendBenefitTransaction } from "./benefitTransactionsDb.js";
import { createBenefitSyncReplica } from "./benefitSyncReplicaDb.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { matchesCustomerDataRequestReplayFingerprint } from "../domain/customerDataRequestFingerprint.js";
import { getAll } from "./clinicDb.js";
import { readEditReceipt, writeEditReceipt } from './storageEditReceipt.js';
import { assertBusinessWorkEntitlement } from "./businessWorkEntitlementGate.js";

const bundleStores = [S.programBundles, S.bundlePurchases, S.bundleEvents];
async function run(db, mode, extra, context, work) {
  const actor = assertBundleActor(context.actor, context);
  context.assertCurrent?.();
  if (!db) throw new BundleError("STORAGE", "저장소 준비 후 다시 시도해주세요.");
  const receipt = mode === 'readwrite' ? context.storageReceipt : null;
  const tx = db.transaction([...new Set([...bundleStores, ...extra, ...(receipt ? [S.syncMeta] : [])])], mode), done = transactionDone(tx);
  done.catch(() => {});
  try {
    const previous = await readEditReceipt(tx, receipt);
    if (previous) { await done; return previous.result; }
    const result = await work(tx, actor); context.assertCurrent?.(); writeEditReceipt(tx, receipt, result); await done; return result;
  }
  catch (error) { try { tx.abort(); } catch { /* settled */ } await done.catch(() => {}); throw error; }
}
const rows = (tx, store, storeId) => requestToPromise(tx.objectStore(store).index("storeId").getAll(storeId));
export async function loadProgramBundles(db, context) {
  const local = await run(db, "readonly", [S.benefitAccounts], { ...context, readOnly: true }, async (tx, actor) => ({
    bundles: await rows(tx, S.programBundles, actor.storeId), purchases: await rows(tx, S.bundlePurchases, actor.storeId),
    benefitAccounts: await rows(tx, S.benefitAccounts, actor.storeId),
  }));
  if (!context.realmId) return local;
  const replica = createBenefitSyncReplica({ db, realmId: context.realmId, storeId: context.actor.storeId, deviceId: context.deviceId,
    getContext: () => ({ ...context, storeId: context.actor.storeId }), exchange: () => { throw new Error("Read-only bundle projection"); } });
  const customers = (await getAll(db, S.customers)).filter(c => c.storeId === context.actor.storeId && c.synthetic === true && !c.deletedAt);
  const purchases = new Map(local.purchases.map(p => [p.id, p])), accounts = new Map();
  const blockedAccounts = [];
  for (const customer of customers) {
    context.assertCurrent();
    const prepared = await replica.prepareCustomerWrite(customer.id);
    for (const purchase of prepared.purchases) {
      if (purchases.has(purchase.id) && canonicalizeJson(purchases.get(purchase.id)) !== canonicalizeJson(purchase)) {
        throw new BundleError("ORIGINAL_MISMATCH", "같은 구매의 원문이 달라 자동으로 합치지 않았습니다.");
      }
      purchases.set(purchase.id, purchase);
    }
    prepared.accounts.forEach(account => accounts.set(account.id, account));
    blockedAccounts.push(...prepared.blockedAccounts);
  }
  context.assertCurrent();
  return { ...local, purchases: [...purchases.values()], benefitAccounts: [...accounts.values()], blockedAccounts };
}
export function saveProgramBundle(db, draft, context) {
  return run(db, "readwrite", [S.programs], { ...context, manager: true }, async (tx, actor) => {
    const [previous, programs] = await Promise.all([requestToPromise(tx.objectStore(S.programBundles).get(draft.id)), requestToPromise(tx.objectStore(S.programs).getAll())]);
    const bundle = normalizeBundle(draft, previous, programs, actor.storeId), now = context.now ?? new Date().toISOString();
    context.assertCurrent?.(); assertBusinessWorkEntitlement(context, "program-bundle-save", actor);
    tx.objectStore(S.programBundles).put({ ...bundle, createdAt: previous?.createdAt ?? now, updatedAt: now, updatedBy: actor.id });
    tx.objectStore(S.bundleEvents).add({ id: createUuidV4(), storeId: actor.storeId, bundleId: bundle.id, action: previous ? "edit" : "create",
      actorId: actor.id, occurredAt: now, before: previous ?? null, after: structuredClone(bundle) });
    return bundle;
  });
}
export function registerBundlePurchase(db, input, context) {
  return run(db, "readwrite", [S.programs, S.customers, S.benefitAccounts, S.benefitLedgerEntries, S.benefitTransactions], context, async (tx, actor) => {
    if (!/^[a-zA-Z0-9-]{8,100}$/.test(input.intentId ?? "")) throw new BundleError("INTENT", "등록 창을 다시 열어주세요.");
    const id = `BUNDLE-PURCHASE-${input.intentId}`, fingerprint = bundleIntentFingerprint(input, actor.id);
    const previous = await requestToPromise(tx.objectStore(S.bundlePurchases).get(id));
    if (previous) {
      if (previous.storeId !== actor.storeId || !matchesCustomerDataRequestReplayFingerprint(previous.requestFingerprint, fingerprint)) throw new BundleError("INTENT", "이미 처리된 등록과 내용이 다릅니다. 등록 내역을 확인해주세요.");
      return { purchase: previous, idempotent: true };
    }
    const [bundle, programs, customer] = await Promise.all([
      requestToPromise(tx.objectStore(S.programBundles).get(input.bundleId)), requestToPromise(tx.objectStore(S.programs).getAll()),
      requestToPromise(tx.objectStore(S.customers).get(input.customerId)),
    ]);
    const snapshot = prepareBundlePurchase(bundle, input, programs, customer, actor.storeId), now = context.now ?? new Date().toISOString();
    const options = { now, deviceId: context.deviceId ?? createDeviceId() };
    const accounts = snapshot.lines.map((line, index) => {
      const account = makeBenefitAccount({ customerId: customer.id, type: "pass", name: `${bundle.name} · ${line.name}`, initialValue: line.quantity,
        programIds: [line.programId], intentId: `${input.intentId}-${index}`, actor }, options);
      return { ...account, storeId: actor.storeId, bundlePurchaseId: id, bundleSlotId: line.slotId, requestFingerprint: fingerprint };
    });
    const purchase = { ...snapshot, id, intentId: input.intentId, actorId: actor.id, actorRole: actor.role, createdAt: now, revision: 1,
      requestFingerprint: fingerprint, immutable: true, lines: snapshot.lines.map((line, i) => ({ ...line, benefitAccountId: accounts[i].id })) };
    context.assertCurrent?.(); assertBusinessWorkEntitlement(context, "bundle-purchase-register", actor);
    const entries = accounts.map((account, index) => {
      const line = purchase.lines[index];
      const entry = makeBenefitLedgerEntry({ id: `BUNDLE-ENTRY-${input.intentId}-${index}`, intentId: input.intentId, groupId: id,
        customerId: customer.id, account, action: "register", delta: line.quantity, balanceBefore: 0, balanceAfter: line.quantity,
        programId: line.programId, programNameSnapshot: line.name, categorySnapshot: line.category, actor,
        reasonCode: "bundle-registration", reasonNote: `${bundle.name} 구성 등록`, requestFingerprint: fingerprint }, options);
      tx.objectStore(S.benefitAccounts).add(account);
      tx.objectStore(S.benefitLedgerEntries).add({ ...entry, storeId: actor.storeId, bundlePurchaseId: id });
      return entry;
    });
    tx.objectStore(S.bundlePurchases).add(purchase);
    tx.objectStore(S.bundleEvents).add({ id: createUuidV4(), storeId: actor.storeId, bundleId: bundle.id, purchaseId: id,
      action: "register", actorId: actor.id, occurredAt: now, after: structuredClone(purchase) });
    await appendBenefitTransaction(tx, { customer, intentId: input.intentId, accounts, entries, purchase }, { actor: context.actor, ...options });
    return { purchase, idempotent: false };
  });
}
