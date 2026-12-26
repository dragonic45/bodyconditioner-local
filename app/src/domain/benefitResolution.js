import { canonicalizeJson as json } from "./deviceSync.js";
import { normalizeActor } from "./returnCyclesBenefits.js";
import { isBenefitUsageTransaction, canReviewBenefitUsageWarning } from "./benefitUsagePolicy.js";
const fail = () => { throw Object.assign(new Error("혜택 원본·담당자·조정 내용을 다시 확인해주세요."), { code: "INVALID_BENEFIT_RESOLUTION" }); };
export function validateBenefitResolution(value, transaction) {
  const fields = ["id", "version", "kind", "storeId", "customerId", "deviceId", "createdAt", "reviewer", "transactionId", "transactionFingerprint", "previousDecisionSeq", "heads", "choice", "allowNegative", "reason"];
  if (!value || Object.keys(value).sort().join() !== fields.sort().join() || ![1, 2].includes(value.version) || value.kind !== "benefit-resolution"
    || (value.version === 2 && !isBenefitUsageTransaction(transaction))
    || !/^BENEFIT-RESOLUTION-[a-f0-9-]{36}$/i.test(value.id) || value.storeId !== transaction.storeId || value.customerId !== transaction.customerId
    || value.transactionId !== transaction.id || !/^sha256:[A-Za-z0-9_-]{43}$/.test(value.transactionFingerprint)
    || !Number.isSafeInteger(value.previousDecisionSeq) || value.previousDecisionSeq < 1 || !value.deviceId || !Number.isFinite(Date.parse(value.createdAt))
    || !["keep-pc", "apply"].includes(value.choice) || typeof value.allowNegative !== "boolean" || (value.choice === "keep-pc" && value.allowNegative)
    || typeof value.reason !== "string" || (value.version === 1 && !value.reason.trim()) || value.reason.length > 500
    || !Array.isArray(value.heads) || value.heads.length !== transaction.mutations.length
    || new Set(value.heads.map(row => row.accountId)).size !== value.heads.length
    || value.heads.some(row => Object.keys(row).sort().join() !== "accountId,head" || !transaction.mutations.some(m => m.accountId === row.accountId)
      || (row.head && (row.head.accountId !== row.accountId || row.head.customerId !== value.customerId)))) fail();
  const author = value.reviewer;
  if (!author || Object.keys(author).sort().join() !== "authenticated,authorizationId,authorizationSource,id,role"
    || author.authenticated !== true || !(value.version === 2 ? ["therapist", "director", "hq"] : ["director", "hq"]).includes(author.role) || !author.id || !author.authorizationId
    || !author.authorizationSource || author.authorizationSource === "unverified-role-claim") fail();
  return structuredClone(value);
}
export function makeBenefitResolution(candidate, input, context) {
  const usageReview = input.usageWarning === true && canReviewBenefitUsageWarning(candidate);
  const actor = normalizeActor(context.actor, { managerOnly: !usageReview });
  if (!actor.authenticated || actor.storeId !== candidate.transaction.storeId || input.confirmed !== true || candidate.receipt.status !== "review" || candidate.receipt.resolution) fail();
  return validateBenefitResolution({ id: `BENEFIT-RESOLUTION-${input.intentId}`, version: usageReview ? 2 : 1, kind: "benefit-resolution",
    storeId: actor.storeId, customerId: candidate.transaction.customerId, deviceId: context.deviceId, createdAt: new Date(context.now ?? Date.now()).toISOString(),
    reviewer: { id: actor.id, role: actor.role, authenticated: actor.authenticated, authorizationSource: actor.authorizationSource, authorizationId: context.actor.authGrantId },
    transactionId: candidate.transaction.id, transactionFingerprint: candidate.receipt.fingerprint, previousDecisionSeq: candidate.receipt.decisionSeq,
    heads: candidate.heads, choice: input.choice, allowNegative: input.allowNegative === true, reason: String(input.reason ?? "").trim() }, candidate.transaction);
}
export const sameBenefitResolution = (a, b) => json(a) === json(b);
