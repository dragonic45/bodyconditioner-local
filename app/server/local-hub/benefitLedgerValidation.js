import { createHash } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { makeBenefitTransaction } from "../../src/domain/benefitTransactions.js";
import { makeBenefitAccount } from "../../src/domain/returnCyclesBenefits.js";
import { benefitAccountTerms } from "../../src/domain/benefitAccountTerms.js";
import { validLedgerChargeReference } from "../../src/domain/customerLedger.js";
export { benefitAccountTerms } from "../../src/domain/benefitAccountTerms.js";

export const BENEFIT_RECEIVER_MAX_BYTES = 512 * 1024;
export const BENEFIT_RECEIVER_MAX_ACCOUNTS = 32;

export class BenefitLedgerError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = "BenefitLedgerError";
    this.code = code;
  }
}

export const benefitJson = canonicalizeJson;
export const benefitHash = value => `sha256:${createHash("sha256").update(benefitJson(value)).digest("base64url")}`;
export const sameBenefitValue = (a, b) => benefitJson(a) === benefitJson(b);
export const finiteBenefitValue = value => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;

const fromReference = (author, storeId) => ({ ...author, storeId, authGrantId: author.authorizationId });
const validId = value => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 2048;
const validTime = value => typeof value === "string" && Number.isFinite(Date.parse(value));
function requireValid(condition) {
  if (!condition) throw new BenefitLedgerError("INVALID_BENEFIT_TRANSACTION");
}

// Structural and arithmetic validation is NOT authentication. The receiver also
// requires a trusted, separately supplied authorizer bound to the entire hash.
export function validateReceivedBenefitTransaction(input) {
  try {
    const json = benefitJson(input);
    requireValid(Buffer.byteLength(json, "utf8") <= BENEFIT_RECEIVER_MAX_BYTES);
    const tx = JSON.parse(json);
    requireValid(tx && typeof tx === "object" && !Array.isArray(tx));
    for (const key of ["id", "storeId", "customerId", "intentId", "groupId", "deviceId"]) requireValid(validId(tx[key]));
    requireValid(validTime(tx.createdAt) && typeof tx.requestFingerprint === "string" && tx.requestFingerprint.length > 0);
    requireValid(Array.isArray(tx.mutations) && tx.mutations.length > 0 && tx.mutations.length <= BENEFIT_RECEIVER_MAX_ACCOUNTS);
    requireValid(Array.isArray(tx.entries) && tx.entries.length > 0 && tx.entries.length <= BENEFIT_RECEIVER_MAX_ACCOUNTS * 2);
    requireValid(Array.isArray(tx.references) && tx.references.length <= BENEFIT_RECEIVER_MAX_ACCOUNTS);
    for (const author of [tx.author, tx.negativeApprovalAuthor].filter(Boolean)) {
      requireValid(validId(author.id) && validId(author.authorizationId) && author.authenticated === true);
      requireValid(author.authorizationSource !== "unverified-role-claim");
    }
    requireValid(tx.author);
    const reconstructed = makeBenefitTransaction({
      customer: { id: tx.customerId, storeId: tx.storeId }, intentId: tx.intentId,
      beforeAccounts: tx.mutations.map(m => m.before).filter(Boolean),
      accounts: tx.mutations.map(m => m.after), entries: tx.entries, references: tx.references, purchase: tx.purchase, writeBases: tx.writeBases, usagePolicy: tx.usagePolicy,
    }, {
      actor: fromReference(tx.author, tx.storeId), deviceId: tx.deviceId, now: tx.createdAt,
      negativeApproval: tx.negativeApprovalAuthor ? { approver: fromReference(tx.negativeApprovalAuthor, tx.storeId) } : null,
    });
    requireValid(sameBenefitValue(reconstructed, tx));
    requireValid(Boolean(tx.negativeApprovalAuthor) === tx.entries.some(entry => entry.approval));
    for (const [index, { accountId, before, after }] of tx.mutations.entries()) {
      requireValid(validId(accountId) && after.id === accountId && after.storeId === tx.storeId);
      requireValid(Number.isSafeInteger(after.revision) && after.revision > 0 && finiteBenefitValue(after.currentValue));
      const expectedIntent = tx.purchase && !before ? `${tx.intentId}-${index}` : tx.intentId;
      requireValid(after.updatedAt === tx.createdAt && after.deviceId === tx.deviceId && after.lastIntentId === expectedIntent
        && after.lastActorId === tx.author.id && after.lastActorRole === tx.author.role && after.actorAuthenticated === true
        && after.deletedAt === null && validTime(after.createdAt));
      if (before) {
        requireValid(before.id === accountId && before.storeId === tx.storeId && before.deletedAt === null
          && Number.isSafeInteger(before.revision) && before.revision > 0);
        // A usage/correction event cannot quietly change expiry, programs,
        // initial value, purchase terms or other non-balance settings.
        requireValid(sameBenefitValue(benefitAccountTerms(before), benefitAccountTerms(after)));
      } else {
        const normalized = makeBenefitAccount({ ...after, intentId: tx.intentId, actor: fromReference(tx.author, tx.storeId) },
          { deviceId: tx.deviceId, now: tx.createdAt });
        for (const key of ["type", "unit", "name", "status", "initialValue", "programIds", "validFrom", "validUntil", "monthlyLimit", "periodLimit", "extraCareRule"]) {
          requireValid(sameBenefitValue(normalized[key], after[key]));
        }
        requireValid(finiteBenefitValue(after.initialValue) && after.initialValue >= 0);
      }
    }
    for (const entry of tx.entries) {
      requireValid(validId(entry.id) && entry.storeId === tx.storeId && entry.createdAt === tx.createdAt
        && entry.updatedAt === tx.createdAt && entry.revision === 1 && validTime(entry.occurredAt));
      if (["register", "grant", "adjust"].includes(entry.action)) {
        requireValid(entry.usageDelta === 0 && entry.originalEntryId === null);
      }
      if (entry.action === "register") requireValid(entry.delta >= 0);
      if (entry.action === "grant") requireValid(entry.delta > 0);
      if (entry.action === "adjust") requireValid(entry.delta !== 0);
      if (entry.action === "consume") {
        requireValid(entry.delta < 0 && entry.usageDelta === -entry.delta && entry.originalEntryId === null
          && (entry.ledgerChargeId === undefined ? validId(entry.programId) && validId(entry.visitId)
            : validLedgerChargeReference(entry) && entry.reasonCode === 'ledger-charge-use'
              && (entry.visitId === null || validId(entry.visitId)) && (entry.programId === null || validId(entry.programId))));
      }
      if (entry.action === "correct") requireValid(entry.delta !== 0 && entry.usageDelta >= 0);
      if (["adjust", "cancel", "restore", "correct"].includes(entry.action)) {
        requireValid(Boolean(entry.reasonCode || entry.reasonNote?.trim()));
      }
      if (entry.approval) requireValid(entry.approval.approverAuthenticated === true && Boolean(entry.approval.reason?.trim()));
    }
    if (["register", "consume"].includes(tx.type)) {
      requireValid(tx.entries.length === tx.mutations.length && new Set(tx.entries.map(e => e.accountId)).size === tx.mutations.length);
    }
    if (tx.purchase) {
      const purchase = tx.purchase;
      requireValid(["register", "exchange"].includes(tx.type) && purchase.actorId === tx.author.id && purchase.actorRole === tx.author.role
        && purchase.requestFingerprint === tx.requestFingerprint && purchase.createdAt === tx.createdAt && purchase.revision === 1);
      requireValid(new Set(purchase.lines.map(line => line.benefitAccountId)).size === tx.mutations.filter(m => !m.before).length);
      for (const line of purchase.lines) {
        const account = tx.mutations.find(m => m.accountId === line.benefitAccountId).after;
        requireValid(account.bundlePurchaseId === purchase.id && account.bundleSlotId === line.slotId
          && account.type === "pass" && account.initialValue === line.quantity && sameBenefitValue(account.programIds, [line.programId]));
      }
    } else requireValid(tx.type !== "register" || tx.mutations.every(m => !m.after.bundlePurchaseId));
    return { transaction: tx, json, fingerprint: benefitHash(tx) };
  } catch (error) {
    if (error instanceof BenefitLedgerError) throw error;
    throw new BenefitLedgerError("INVALID_BENEFIT_TRANSACTION");
  }
}
