import { STORE_NAMES as S } from "../domain/clinic.js";
import { canonicalizeJson } from "../domain/deviceSync.js";
import { prepareBenefitBaselineReview, validateBenefitBaselineSources } from "../domain/benefitBaselineReview.js";
import { ClinicDataError, DATA_ERROR_CODES, normalizeActor } from "../domain/returnCyclesBenefits.js";
import { requestToPromise, transactionDone } from "./clinicDb.js";

const dataStores = { accounts: S.benefitAccounts, entries: S.benefitLedgerEntries, transactions: S.benefitTransactions, purchases: S.bundlePurchases };
const fail = (code, message) => { throw new ClinicDataError(code, message); };
function assertScope(scope, context) {
  const actor = normalizeActor(context.actor);
  if (!actor.authenticated || actor.storeId !== scope.storeId || !context.deviceId || typeof context.assertCurrent !== "function") {
    fail(DATA_ERROR_CODES.FORBIDDEN, "현재 매장·직원·기기 확인이 필요합니다.");
  }
  context.assertCurrent();
}
async function readSource(tx, descriptor, context = {}) {
  const rows = {};
  for (const [key, store] of Object.entries(dataStores)) {
    rows[key] = await requestToPromise(tx.objectStore(store).index("customerId").getAll(descriptor.customerId));
  }
  if (context.unadoptedOnly) {
    const heads = await requestToPromise(tx.objectStore(S.benefitSyncHeads).getAll());
    const adopted = new Set(heads.filter(h => h.realmId === descriptor.realmId && h.storeId === descriptor.storeId
      && h.customerId === descriptor.customerId).map(h => h.accountId));
    // Do not split a linked usage/purchase group to manufacture a baseline.
    for (const record of [...rows.transactions.map(t => t.mutations.map(m => m.accountId)), ...rows.purchases.map(p => p.lines.map(l => l.benefitAccountId))]) {
      if (record.some(id => adopted.has(id)) && record.some(id => !adopted.has(id))) fail(DATA_ERROR_CODES.STALE_REVISION, "연결된 혜택 이력을 먼저 받아주세요.");
    }
    rows.accounts = rows.accounts.filter(a => !adopted.has(a.id));
    rows.entries = rows.entries.filter(e => !adopted.has(e.accountId));
    rows.transactions = rows.transactions.filter(t => t.mutations.every(m => !adopted.has(m.accountId)));
    rows.purchases = rows.purchases.filter(p => p.lines.every(l => !adopted.has(l.benefitAccountId)));
  }
  return { ...descriptor, ...rows };
}

/** Internal snapshot/preparation only. A future transport must authenticate each
 * foreign snapshot; no caller may use a prepared-local review as a signed ACK. */
export async function loadBenefitBaselineSource(db, descriptor, context) {
  assertScope(descriptor, context);
  if (descriptor.deviceId !== context.deviceId) fail(DATA_ERROR_CODES.FORBIDDEN, "현재 기기의 원본만 읽을 수 있습니다.");
  const tx = db.transaction([...Object.values(dataStores), ...(context.unadoptedOnly ? [S.benefitSyncHeads] : [])], "readonly"), done = transactionDone(tx);
  const source = await readSource(tx, descriptor, context);
  await done; context.assertCurrent();
  return validateBenefitBaselineSources({ realmId: descriptor.realmId, storeId: descriptor.storeId, customerId: descriptor.customerId, sources: [source] }).sources[0];
}

export async function saveBenefitBaselineReview(db, input, decision, context) {
  assertScope(input, context);
  // Deep snapshot before any asynchronous work; UI changes cannot mutate this save.
  const prepared = prepareBenefitBaselineReview(input, decision, context);
  const local = prepared.originals.sources.find(source => source.deviceId === context.deviceId);
  if (!local) fail(DATA_ERROR_CODES.FORBIDDEN, "현재 기기의 비교 원본이 필요합니다.");
  const tx = db.transaction([...Object.values(dataStores), S.benefitBaselineReviews, ...(context.unadoptedOnly ? [S.benefitSyncHeads] : [])], "readwrite"), done = transactionDone(tx);
  done.catch(() => undefined);
  try {
    context.assertCurrent();
    const store = tx.objectStore(S.benefitBaselineReviews);
    const existing = await requestToPromise(store.get(prepared.id));
    if (existing) {
      // An exact retry reads a durable prior decision; it is not a new write
      // against today's balances. New/changed decisions still recheck all data.
      const withoutTime = value => ({ ...value, createdAt: null });
      if (canonicalizeJson(withoutTime(existing)) !== canonicalizeJson(withoutTime(prepared))) {
        fail(DATA_ERROR_CODES.IDEMPOTENCY_CONFLICT, "이미 보관한 검토와 다른 내용입니다. 새 검토로 진행해주세요.");
      }
      context.assertCurrent(); await done; return existing;
    }
    const descriptor = Object.fromEntries(Object.entries(local).filter(([key]) => !(key in dataStores)));
    const current = await readSource(tx, descriptor, context);
    const sorted = validateBenefitBaselineSources({ realmId: input.realmId, storeId: input.storeId, customerId: input.customerId, sources: [current] }).sources[0];
    if (canonicalizeJson(sorted) !== canonicalizeJson(local)) {
      fail(DATA_ERROR_CODES.STALE_REVISION, "확인한 뒤 이 기기의 혜택 기록이 바뀌었습니다. 다시 비교해주세요.");
    }
    await requestToPromise(store.add(prepared));
    context.assertCurrent();
    await done;
    return prepared;
  } catch (error) {
    try { tx.abort(); } catch { /* It may already be aborted. */ }
    try { await done; } catch { /* Keep the original reason. */ }
    throw error;
  }
}
