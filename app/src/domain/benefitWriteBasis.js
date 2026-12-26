import { canonicalizeJson as json } from "./deviceSync.js";

// A reference to a historical, immutable PC receipt, plus exact local originals
// not included in that receipt. This is evidence, never a permission/grant.
const id = v => typeof v === "string" && v.length > 0 && v.length <= 2048 && v.trim() === v;
const fingerprint = v => typeof v === "string" && /^sha256:[A-Za-z0-9_-]{43}$/.test(v);
const exact = (v, keys) => v && typeof v === "object" && !Array.isArray(v)
  && json(Object.keys(v).sort()) === json([...keys].sort());
export class BenefitWriteBasisError extends Error {
  constructor(code) { super(code); this.code = code; this.name = "BenefitWriteBasisError"; }
}
const requireValue = (ok, code = "INVALID_BENEFIT_WRITE_BASIS") => { if (!ok) throw new BenefitWriteBasisError(code); };

export function validateBenefitWriteBases(input, mutations) {
  requireValue(Array.isArray(input) && input.length > 0 && input.length <= 32);
  requireValue(new Set(input.map(b => b.accountId)).size === input.length);
  for (const basis of input) {
    requireValue(exact(basis, ["accountId", "anchor", "pending"]) && id(basis.accountId)
      && mutations.some(m => m.accountId === basis.accountId && m.before));
    const anchor = basis.anchor;
    requireValue(exact(anchor, ["kind", "id", "fingerprint", "decisionSeq"])
      && ["baseline", "transaction"].includes(anchor.kind) && id(anchor.id) && fingerprint(anchor.fingerprint)
      && (anchor.kind === "baseline" ? anchor.decisionSeq === null : Number.isSafeInteger(anchor.decisionSeq) && anchor.decisionSeq > 0));
    requireValue(Array.isArray(basis.pending) && new Set(basis.pending.map(p => p.transactionId)).size === basis.pending.length);
    for (const pending of basis.pending) requireValue(exact(pending, ["transactionId", "fingerprint"])
      && id(pending.transactionId) && fingerprint(pending.fingerprint));
  }
  return structuredClone(input);
}

export function benefitBasisAnchor(row) {
  return { kind: row.kind, id: row.original.id, fingerprint: row.receipt.fingerprint,
    decisionSeq: row.kind === "transaction" ? row.receipt.decisionSeq : null };
}

export function findBenefitBasisReceipt(receipts, anchor) {
  return receipts.find(row => json(benefitBasisAnchor(row)) === json(anchor));
}

// Deterministic writing snapshot; it does NOT rewrite the registration or any
// transaction. The caller must verify receipt identity and dependency hashes.
export function materializeBenefitWriteBasis(projection, transactions) {
  requireValue(projection && Number.isSafeInteger(projection.serverRevision) && projection.serverRevision > 0);
  const account = structuredClone(projection.registrationAccount);
  requireValue(account?.id === projection.accountId && account.customerId === projection.customerId);
  account.currentValue = projection.currentValue;
  account.revision += projection.serverRevision - 1;
  for (const tx of transactions) {
    requireValue(tx.customerId === account.customerId && tx.storeId === account.storeId
      && tx.mutations.some(m => m.accountId === account.id && m.before));
    for (const entry of tx.entries.filter(e => e.accountId === account.id)) account.currentValue += entry.delta;
    account.revision += 1;
  }
  requireValue(Number.isSafeInteger(account.revision) && account.revision > 0
    && Number.isFinite(account.currentValue) && Math.abs(account.currentValue) <= Number.MAX_SAFE_INTEGER);
  return account;
}
