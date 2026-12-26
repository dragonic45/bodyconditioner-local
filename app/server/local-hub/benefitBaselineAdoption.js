import { buildBenefitBaselineReview, prepareBenefitBaselineReview } from "../../src/domain/benefitBaselineReview.js";
import { makeBenefitAccount } from "../../src/domain/returnCyclesBenefits.js";
import {
  BenefitLedgerError, benefitAccountTerms, benefitHash, benefitJson, sameBenefitValue, validateReceivedBenefitTransaction,
} from "./benefitLedgerValidation.js";

const fail = (code = "INVALID_BENEFIT_BASELINE") => { throw new BenefitLedgerError(code); };
const requireValid = condition => { if (!condition) fail(); };

// Structural validation only. The caller must independently authenticate the
// manager AND every exact source snapshot before adoption, then again at commit.
// A local prepared review, its role string or authenticated flag is no proof.
export function validateBenefitBaselineAdoption(input) {
  try {
    const json = benefitJson(input);
    requireValid(Buffer.byteLength(json, "utf8") <= 5 * 1024 * 1024);
    const review = JSON.parse(json);
    const prefix = "BENEFIT-BASELINE-REVIEW-";
    requireValid(review?.id?.startsWith(prefix));
    const [idStore, intentId, ...extra] = JSON.parse(review.id.slice(prefix.length));
    requireValid(idStore === review.storeId && !extra.length);
    const comparison = buildBenefitBaselineReview(review.originals);
    const manager = { ...review.reviewer, storeId: review.storeId, authenticated: true,
      authGrantId: review.reviewer?.authorizationId };
    const reconstructed = prepareBenefitBaselineReview(review.originals, {
      signature: comparison.signature, intentId, reason: review.reason, originalsConfirmed: true,
      choices: Object.fromEntries(review.selections.map(s => [s.accountId, s.status === "prepared" ? s.sourceId : "later"])),
    }, { actor: manager, deviceId: review.deviceId, now: review.createdAt });
    requireValid(sameBenefitValue(review, reconstructed));
    requireValid(review.originals.sources.some(s => s.deviceId === review.deviceId));
    const selected = review.selections.filter(s => s.status === "prepared");
    if (!selected.length) fail("BENEFIT_BASELINE_EMPTY_SELECTION");
    const accounts = [], entries = new Map(), bases = new Map(), covered = new Map(), owners = new Map();
    const addBase = account => {
      if (account) bases.set(benefitJson([account.id, benefitHash(account)]), { accountId: account.id, fingerprint: benefitHash(account) });
    };
    for (const selection of selected) {
      const group = comparison.groups.find(g => g.accountId === selection.accountId);
      const chosen = group.variants.find(v => v.sourceId === selection.sourceId);
      const account = chosen.account;
      // Validate legacy terms without replacing the original author/metadata.
      const normalized = makeBenefitAccount({ ...account, intentId, actor: manager }, { deviceId: review.deviceId, now: review.createdAt });
      for (const key of ["type", "unit", "name", "status", "initialValue", "programIds", "validFrom", "validUntil", "monthlyLimit", "periodLimit", "extraCareRule"]) {
        requireValid(sameBenefitValue(normalized[key], account[key]));
      }
      accounts.push(account);
      for (const entry of chosen.entries) {
        if (entries.has(entry.id) && !sameBenefitValue(entries.get(entry.id), entry)) fail("BENEFIT_BASELINE_ENTRY_ID_REUSED");
        entries.set(entry.id, entry);
      }
      // Every present variant is a complete exact subset of the selected one.
      // These observed states, not guessed revisions, can anchor later work.
      for (const variant of group.variants.filter(v => v.account)) addBase(variant.account);
    }
    const adopted = new Map(accounts.map(account => [account.id, account]));
    for (const source of review.originals.sources) for (const original of source.transactions) {
      if (!original.mutations.some(m => adopted.has(m.accountId))) continue;
      if (original.mutations.some(m => !adopted.has(m.accountId))) fail("BENEFIT_BASELINE_PARTIAL_TRANSACTION");
      // Old records without journals are allowed. A PRESENT journal must still
      // satisfy the full original contract; manager review cannot fix its author.
      const validated = validateReceivedBenefitTransaction(original), tx = validated.transaction;
      if (tx.entries.some(e => !entries.has(e.id) || !sameBenefitValue(entries.get(e.id), e))
        || tx.references.some(e => !entries.has(e.id) || !sameBenefitValue(entries.get(e.id), e))) fail("BENEFIT_BASELINE_TRANSACTION_MISMATCH");
      if (tx.purchase && !source.purchases.some(p => sameBenefitValue(p, tx.purchase))) fail("BENEFIT_BASELINE_TRANSACTION_MISMATCH");
      for (const entry of tx.entries) {
        if (owners.has(entry.id) && owners.get(entry.id) !== tx.id) fail("BENEFIT_BASELINE_ENTRY_ID_REUSED");
        owners.set(entry.id, tx.id);
      }
      for (const mutation of tx.mutations) {
        requireValid(sameBenefitValue(benefitAccountTerms(mutation.after), benefitAccountTerms(adopted.get(mutation.accountId))));
        addBase(mutation.before); addBase(mutation.after);
      }
      if (covered.has(tx.id) && covered.get(tx.id).fingerprint !== validated.fingerprint) fail("BENEFIT_TRANSACTION_ID_REUSED");
      covered.set(tx.id, validated);
    }
    return { review, json, fingerprint: benefitHash(review), accounts, entries: [...entries.values()],
      bases: [...bases.values()], covered: [...covered.values()],
      reversals: [...entries.values()].filter(e => ["cancel", "restore"].includes(e.action)).map(e => e.originalEntryId) };
  } catch (error) {
    if (error instanceof BenefitLedgerError) throw error;
    fail();
  }
}
