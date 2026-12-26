import { STORE_NAMES as S, normalizePhone } from "../domain/clinic.js";
import { makeBenefitAccountId, makeBenefitLedgerEntryId } from "../domain/returnCyclesBenefits.js";
import { staffPaymentRecordId } from "../domain/staffPaymentRecords.js";

const get = (store, key) => new Promise((resolve, reject) => {
  const request = store.get(key);
  request.onsuccess = () => resolve(request.result ?? null);
  request.onerror = () => reject(request.error);
});
const allByIndex = (store, index, key) => new Promise((resolve, reject) => {
  const request = store.index(index).getAll(key);
  request.onsuccess = () => resolve(request.result ?? []);
  request.onerror = () => reject(request.error);
});
const customerBasicRequestKey = requestId => `customer-basic-request:${requestId}`;
const canon = value => JSON.stringify(stable(value));
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
}
function basicCandidate(customer) {
  return { id: customer.id, name: customer.name, birth: customer.birth ?? "", phone: customer.phone ?? "", revision: customer.revision ?? 0 };
}
function validIntent(value) {
  const text = String(value ?? "").trim();
  return text ? text : null;
}

export async function shouldStageBusinessWorkEntitlement(db, edit, context = {}) {
  if (!db || !edit?.payload || edit.payload.businessWorkEntitlementProof) return false;
  const input = edit.payload.args?.[0] ?? null, actor = context.actor ?? {};
  // Existing appointment edits and immutable ledger retries retain their
  // product preflight semantics. The registration-policy caller separately
  // checks every nonbasic write, including those existing edits.
  if (["program", "program-delete", "sale-proposal", "sale-record", "sale-reverse", "sale-correct", "cash-ledger", "customer-settlement", "benefit-use"].includes(edit.kind)) return true;
  switch (edit.kind) {
    case "appointment":
      return !input?.id;
    case "appointment-settings":
    case "benefit-reverse":
    case "benefit-correct":
    case "bundle-exchange":
      return false;
    case "customer-basic":
      return shouldStageCustomerBasic(db, input, actor);
    case "benefit-register":
      return shouldStageBenefitRegister(db, input);
    case "benefit-adjust":
      return shouldStageBenefitAdjustment(db, input);
    case "bundle-purchase":
      return shouldStageBundlePurchase(db, input);
    case "bundle":
      return shouldStageProgramBundle(db, input);
    case "staff-payment-record":
      return shouldStageBusinessRow(db, staffPaymentRecordId(actor.storeId, input?.intentId));
    case "staff-settlement":
      return shouldStageBusinessRow(db, `staff-settlement:${[actor.storeId, input?.intentId].map(encodeURIComponent).join(":")}`);
    case "staff-pay-statement-file":
      return shouldStageBusinessRow(db, `${"staff-pay-statement-file"}:${JSON.stringify([actor.storeId, input?.operationId])}`);
    case "intake":
    case "chart":
    case "care":
    case "care-complete":
      return true;
    default:
      return false;
  }
}

async function shouldStageCustomerBasic(db, input, actor) {
  if (!input?.requestId) return true;
  const tx = db.transaction([S.syncMeta, S.customers], "readonly");
  const prior = await get(tx.objectStore(S.syncMeta), customerBasicRequestKey(input.requestId));
  if (prior) return false;
  const phone = normalizePhone(input.phone);
  const candidates = (await allByIndex(tx.objectStore(S.customers), "phoneNormalized", phone))
    .filter(customer => !customer.deletedAt && customer.storeId === actor.storeId)
    .map(basicCandidate).sort((a, b) => a.id.localeCompare(b.id));
  if (!candidates.length) return true;
  if (!input.sharedPhoneReviewId) return false;
  const review = await get(tx.objectStore(S.syncMeta), customerBasicRequestKey(input.sharedPhoneReviewId));
  const details = canon({ name: input.name, birth: input.birth, phone: input.phone,...(input.selfIntakeSource?{selfIntakeSource:input.selfIntakeSource}:{}) });
  return review?.actorId === actor.id && review?.storeId === actor.storeId && review?.details === details
    && review?.result?.status === "phone_candidates" && canon(review.result.candidates) === canon(candidates);
}
async function shouldStageBenefitRegister(db, input) {
  const intentId = validIntent(input?.intentId);
  if (!intentId) return true;
  const tx = db.transaction(S.benefitAccounts, "readonly");
  return !await get(tx.objectStore(S.benefitAccounts), makeBenefitAccountId(intentId));
}
async function shouldStageBenefitAdjustment(db, input) {
  const intentId = validIntent(input?.intentId), accountId = validIntent(input?.accountId), action = String(input?.action ?? "");
  if (!intentId || !accountId || !["grant", "adjust"].includes(action)) return true;
  const tx = db.transaction(S.benefitLedgerEntries, "readonly");
  return !await get(tx.objectStore(S.benefitLedgerEntries), makeBenefitLedgerEntryId(intentId, accountId, action));
}
async function shouldStageProgramBundle() {
  return true;
}
async function shouldStageBundlePurchase(db, input) {
  const intentId = validIntent(input?.intentId);
  if (!intentId) return true;
  const tx = db.transaction(S.bundlePurchases, "readonly");
  return !await get(tx.objectStore(S.bundlePurchases), `BUNDLE-PURCHASE-${intentId}`);
}
async function shouldStageBusinessRow(db, id) {
  if (!id || id.includes("undefined")) return true;
  const tx = db.transaction(S.businessOperations, "readonly");
  return !await get(tx.objectStore(S.businessOperations), id);
}
