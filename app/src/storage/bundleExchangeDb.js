import { STORE_NAMES as S, createUuidV4 } from "../domain/clinic.js";
import { assertBundleActor, BundleError } from "../domain/programBundles.js";
import { prepareBundleExchange } from "../domain/bundleExchange.js";
import { makeBenefitAccount, makeBenefitLedgerEntry } from "../domain/returnCyclesBenefits.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { matchesCustomerDataRequestReplayFingerprint } from "../domain/customerDataRequestFingerprint.js";
import { requestToPromise as req, transactionDone } from "./clinicDb.js";
import { appendBenefitTransaction } from "./benefitTransactionsDb.js";
import { beginBenefitWrite, benefitWriteStores, guardBenefitWrite } from "./benefitWriteDb.js";
import { readEditReceipt, writeEditReceipt } from './storageEditReceipt.js';
import { markCustomerRetentionDirtyInTransaction } from "./customerRetentionLinkDb.js";
import { assertBusinessVerificationWriteAllowed } from "./businessVerificationWriteGuard.js";

export async function exchangeBundlePurchase(db, input, context) {
  const actor = assertBundleActor(context.actor, { ...context, manager: true });
  assertBusinessVerificationWriteAllowed(context, "bundle-exchange", actor);
  const current = guardBenefitWrite(context.benefitWrite, context.assertCurrent); current();
  if (!/^[a-zA-Z0-9-]{8,100}$/.test(input.intentId ?? "")) throw new BundleError("INTENT", "변경 창을 다시 열어주세요.");
  const id = `BUNDLE-PURCHASE-${input.intentId}`, fingerprint = canonicalizeJson({ ...input, actorId: actor.id });
  const tx = db.transaction([S.bundlePurchases, S.bundleEvents, S.customers, S.programs, S.benefitAccounts,
    S.benefitLedgerEntries, S.benefitTransactions, S.syncMeta, ...benefitWriteStores(context.benefitWrite)], "readwrite"), done = transactionDone(tx);
  done.catch(() => undefined);
  try {
    const acknowledged = await readEditReceipt(tx, context.storageReceipt);
    if (acknowledged) { current(); await done; return acknowledged.result; }
    const previous = await req(tx.objectStore(S.bundlePurchases).get(id));
    if (previous) {
      if (!matchesCustomerDataRequestReplayFingerprint(previous.requestFingerprint, fingerprint) || previous.storeId !== actor.storeId) throw new BundleError("INTENT", "이미 저장된 변경과 내용이 다릅니다.");
      const result = { purchase: previous, idempotent: true };
      current(); writeEditReceipt(tx, context.storageReceipt, result); await done; return result;
    }
    // Received purchases stay in the authenticated replica, not in the local
    // original store. Resolve them only from the opaque, rechecked write basis.
    const localPurchase = await req(tx.objectStore(S.bundlePurchases).get(input.purchaseId));
    const customerId = localPurchase?.customerId ?? input.customerId;
    const writing = await beginBenefitWrite(tx, context.benefitWrite, { db, customerId, deviceId: context.deviceId, actor: context.actor });
    const receivedPurchases = writing?.purchases() ?? [];
    const purchase = localPurchase ?? receivedPurchases.find(p => p.id === input.purchaseId);
    if (!purchase || purchase.storeId !== actor.storeId) throw new BundleError("STORE", "구매 내역을 다시 확인해주세요.");
    const all = await req(tx.objectStore(S.bundlePurchases).index("customerId").getAll(purchase.customerId));
    if ([...all, ...receivedPurchases].some(p => p.exchange?.previousPurchaseId === purchase.id)) throw new BundleError("STALE", "이미 구성을 바꾼 구매입니다. 최신 내역을 열어주세요.");
    const accounts = await Promise.all(purchase.lines.map(l => writing ? writing.account(l.benefitAccountId) : req(tx.objectStore(S.benefitAccounts).get(l.benefitAccountId))));
    const programs = await req(tx.objectStore(S.programs).getAll());
    const plan = prepareBundleExchange(purchase, input, accounts, programs, actor.storeId);
    const now = context.now ?? new Date().toISOString(), options = { now, deviceId: context.deviceId };
    const beforeAccounts = plan.before.filter(a => a.currentValue > 0);
    const closed = beforeAccounts.map(a => ({ ...a, currentValue: 0, revision: a.revision + 1, updatedAt: now, deviceId: context.deviceId,
      lastIntentId: input.intentId, lastActorId: actor.id, lastActorRole: actor.role, actorAuthenticated: true, authorizationSource: actor.authorizationSource }));
    const created = plan.lines.map((line, index) => ({ ...makeBenefitAccount({ customerId: purchase.customerId, type: "pass",
      name: `${purchase.bundleName} · ${line.name}`, initialValue: line.quantity, programIds: [line.programId],
      intentId: `${input.intentId}-${closed.length + index}`, actor }, options), bundlePurchaseId: id, bundleSlotId: line.slotId, requestFingerprint: fingerprint }));
    const next = { ...purchase, id, intentId: input.intentId, actorId: actor.id, actorRole: actor.role, revision: 1, createdAt: now,
      requestFingerprint: fingerprint, immutable: true, agreedPrice: purchase.agreedPrice + plan.priceDifference,
      exchange: { previousPurchaseId: purchase.id, priceDifference: plan.priceDifference, reason: plan.reason,
        retiredAccounts: beforeAccounts.map(a => ({ accountId: a.id, revision: a.revision, remaining: a.currentValue })) },
      lines: plan.lines.map((line, index) => ({ ...line, benefitAccountId: created[index].id })) };
    if (next.agreedPrice < 0) throw new BundleError("PRICE", "변경 후 약정 금액은 0원 이상이어야 합니다.");
    const entries = [...closed, ...created].map((account, index) => {
      const old = beforeAccounts[index], isOld = index < closed.length, before = isOld ? old.currentValue : 0;
      return makeBenefitLedgerEntry({ id: `BUNDLE-EXCHANGE-${input.intentId}-${index}`, intentId: input.intentId, groupId: id,
        customerId: purchase.customerId, account, action: isOld ? "adjust" : "register", delta: isOld ? -before : account.currentValue,
        balanceBefore: before, balanceAfter: account.currentValue, actor, reasonCode: "bundle-exchange", reasonNote: plan.reason,
        requestFingerprint: fingerprint }, options);
    });
    const customer = await req(tx.objectStore(S.customers).get(purchase.customerId));
    for (const a of [...closed, ...created]) await req(tx.objectStore(S.benefitAccounts).put(a));
    for (const e of entries) await req(tx.objectStore(S.benefitLedgerEntries).add(e));
    await req(tx.objectStore(S.bundlePurchases).add(next));
    await req(tx.objectStore(S.bundleEvents).add({ id: createUuidV4(), storeId: actor.storeId, purchaseId: id,
      action: "exchange", actorId: actor.id, occurredAt: now, before: purchase, after: next, reason: plan.reason }));
    await appendBenefitTransaction(tx, { customer, intentId: input.intentId, beforeAccounts, accounts: [...closed, ...created], entries, purchase: next,
      writeBases: writing?.bases(beforeAccounts) }, { actor: context.actor, ...options });
    await markCustomerRetentionDirtyInTransaction(tx, { customerId: purchase.customerId, storeId: actor.storeId,
      storeName: S.bundlePurchases, recordId: next.id });
    const result = { purchase: next, idempotent: false };
    current(); writeEditReceipt(tx, context.storageReceipt, result); await done; return result;
  } catch (error) { try { tx.abort(); } catch {} try { await done; } catch {} throw error; }
}
