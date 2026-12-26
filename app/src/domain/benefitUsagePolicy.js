// Explicit, hashed policy on NEW usage journals. Never reinterpret an old
// journal or relax identity, exact bases, references, terms or arithmetic.
export const BENEFIT_USAGE_WARNING_POLICY = "usage-warning-v1";
export const BENEFIT_USAGE_WARNING_CODES = new Set(["INSUFFICIENT_BENEFIT", "LIMIT_EXCEEDED"]);
export const isBenefitUsageEntry = e => ["consume", "correct"].includes(e?.action) && e.delta < 0 && e.usageDelta === -e.delta;

export function isBenefitUsageTransaction({ type, entries = [], references = [] } = {}) {
  if (type === "consume") return entries.length > 0 && entries.every(e => e.action === "consume" && e.delta < 0 && e.usageDelta === -e.delta);
  const used = isBenefitUsageEntry;
  if (["restore", "cancel"].includes(type)) return entries.length === 1
    && used(references.find(e => e.id === entries[0].originalEntryId));
  if (type === "correct") return entries.length === 2 && entries[0].action === "cancel" && entries[1].action === "correct"
    && entries[1].delta < 0 && entries[1].usageDelta === -entries[1].delta
    && used(references.find(e => e.id === entries[1].originalEntryId));
  return false;
}

export function usesBenefitWarningPolicy(transaction) {
  return transaction?.version === 3 && transaction.usagePolicy === BENEFIT_USAGE_WARNING_POLICY
    && isBenefitUsageTransaction(transaction);
}

// Legacy shortages may be explicitly accepted/left unposted by the same
// authorised staff who can record usage. Other integrity conflicts still use
// the existing privileged review; they are never made warnings by this test.
export function canReviewBenefitUsageWarning(candidate) {
  return isBenefitUsageTransaction(candidate?.transaction) && candidate?.receipt?.status === "review"
    && !candidate.receipt.resolution && candidate.receipt.issues?.length > 0
    && candidate.receipt.issues.every(issue => BENEFIT_USAGE_WARNING_CODES.has(issue.code));
}

export function benefitRemaining(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return { remaining: null, excess: null };
  return { remaining: Math.max(0, value), excess: Math.max(0, -value) };
}
