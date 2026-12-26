import { canonicalizeJson, sha256Base64Url } from "./deviceSync.js";
import { normalizeCleanupRequest } from "./customerDataRequestCleanup.js";
import { customerDataRequestReplayFingerprint } from "./customerDataRequestFingerprint.js";
import { CUSTOMER_DATA_REQUEST_ERROR_CODES } from "./customerDataRequestLedger.js";

export const BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION = "benefit-memo-projection-v1";
export const BENEFIT_CUSTOMER_MEMO_CLEANUP_FIELDS = Object.freeze(["note", "reasonNote"]);
export const BENEFIT_CUSTOMER_MEMO_STORE = "benefitLedgerEntries";
export const BUNDLE_CUSTOMER_MEMO_STORE = "bundlePurchases";
export const isBenefitCustomerMemoTarget = target => [BENEFIT_CUSTOMER_MEMO_STORE, BUNDLE_CUSTOMER_MEMO_STORE].includes(target?.storeName);
export const benefitMemoSelectionStore = selection => selection.storeName ?? BENEFIT_CUSTOMER_MEMO_STORE;
const allowedField = (storeName, field) => storeName === BUNDLE_CUSTOMER_MEMO_STORE
  ? field === "exchange.reason" : storeName === BENEFIT_CUSTOMER_MEMO_STORE && BENEFIT_CUSTOMER_MEMO_CLEANUP_FIELDS.includes(field);

// Only these two record shapes are memo originals. An exchange event's reason
// is a copy of its exact after-purchase, not a reason belonging to every entry.
export function benefitMemoCleanupCandidate(input, selection, inherited = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const storeName = benefitMemoSelectionStore(selection);
  const storeId = input.storeId ?? inherited.storeId, customerId = input.customerId ?? inherited.customerId;
  if (storeId !== selection.storeId) return null;
  if (storeName === BUNDLE_CUSTOMER_MEMO_STORE && input.action === "exchange" && input.purchaseId === selection.recordId
    && input.after?.id === selection.recordId && input.after.storeId === selection.storeId
    && input.after.customerId === selection.customerId && (customerId == null || customerId === selection.customerId)
    && Array.isArray(input.after.lines) && input.after.exchange && Object.hasOwn(input, "reason")) {
    return { record: { ...input.after, exchange: { ...input.after.exchange, reason: input.reason } }, value: input.reason, path: ["reason"] };
  }
  if (customerId !== selection.customerId || input.id !== selection.recordId) return null;
  if (storeName === BUNDLE_CUSTOMER_MEMO_STORE && selection.field === "exchange.reason"
    && Array.isArray(input.lines) && input.exchange && Object.hasOwn(input.exchange, "reason")) {
    return { record: input, value: input.exchange.reason, path: ["exchange", "reason"] };
  }
  if (storeName === BENEFIT_CUSTOMER_MEMO_STORE && typeof input.accountId === "string" && typeof input.action === "string"
    && Object.hasOwn(input, selection.field)) return { record: input, value: input[selection.field], path: [selection.field] };
  return null;
}

export class BenefitCustomerMemoCleanupError extends Error {
  constructor(code, message = code, details = {}) {
    super(message);
    this.name = "BenefitCustomerMemoCleanupError";
    this.code = code;
    this.details = details;
  }
}

function fail(code, message = code, details = {}) {
  throw new BenefitCustomerMemoCleanupError(code, message, details);
}

export function normalizeBenefitCustomerMemoCleanupRequest(request = {}) {
  const normalized = normalizeCleanupRequest(request);
  const benefitTargets = normalized.targets.filter(isBenefitCustomerMemoTarget);
  if (!benefitTargets.length) {
    fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_NO_TARGETS", "정리할 혜택 원장 메모 대상이 없습니다.");
  }
  for (const target of benefitTargets) {
    if (!allowedField(target.storeName, target.field)) {
      fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, "정리할 수 없는 혜택 원장 메모 항목입니다.", { target });
    }
  }
  return { ...normalized, benefitTargets };
}

export function publicBenefitMemoCleanupTarget(target, reason = null) {
  return {
    storeName: target.storeName ?? BENEFIT_CUSTOMER_MEMO_STORE,
    kind: target.kind,
    recordId: target.recordId,
    field: target.field,
    hash: target.hash,
    ...(reason ? { reason } : {}),
  };
}

export function benefitMemoCleanupReceipt({ request, state, processedTargets, pendingTargets, projection, proof, processedAt }) {
  return {
    representation: BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION,
    state,
    requestId: request.requestId,
    storeId: request.storeId,
    customerId: request.customerId,
    targetHash: request.targetHash,
    requestHash: request.requestHash,
    processedTargets,
    pendingTargets,
    processedAt,
    projection,
    proof,
  };
}


const text = value => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 2048 && !/[\u0000-\u001f\u007f]/u.test(value);
const same = (a, b) => canonicalizeJson(a) === canonicalizeJson(b);
const clone = value => JSON.parse(canonicalizeJson(value));
const hash = async value => `sha256:${await sha256Base64Url(canonicalizeJson(value))}`;

function assertText(value, field) {
  if (!text(value)) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_INVALID_RECEIPT", `혜택 정리 ${field} 값이 올바르지 않습니다.`);
  return value;
}

function normalizeCleanupSelection(selection = {}) {
  const field = assertText(selection.field, "field");
  if (!allowedField(benefitMemoSelectionStore(selection), field)) {
    fail(CUSTOMER_DATA_REQUEST_ERROR_CODES.INVALID_INPUT, "정리할 수 없는 혜택 원장 메모 항목입니다.", { field });
  }
  return {
    ...(selection.storeName != null ? { storeName: selection.storeName } : {}),
    requestId: assertText(selection.requestId, "requestId"),
    requestHash: assertText(selection.requestHash, "requestHash"),
    cleanupTargetHash: assertText(selection.cleanupTargetHash, "cleanupTargetHash"),
    storeId: assertText(selection.storeId, "storeId"),
    customerId: assertText(selection.customerId, "customerId"),
    recordId: assertText(selection.recordId ?? selection.entryId, "recordId"),
    field,
    targetHash: assertText(selection.targetHash ?? selection.hash, "targetHash"),
    ...(Number.isSafeInteger(selection.revision) && selection.revision >= 0 ? { revision: selection.revision } : {}),
    ...(text(selection.accountId) ? { accountId: selection.accountId } : {}),
    ...(text(selection.intentId) ? { intentId: selection.intentId } : {}),
    ...(text(selection.groupId) ? { groupId: selection.groupId } : {}),
    ...(text(selection.requestFingerprintHash) ? { requestFingerprintHash: selection.requestFingerprintHash } : {}),
    ...(text(selection.replayFingerprint) ? { replayFingerprint: selection.replayFingerprint } : {}),
  };
}

function normalizeCleanupProof(proof = {}, { realmId = null, storeId, customerId, kind = null, recordId = null, fingerprint = null, fallback = null } = {}) {
  if (!proof || typeof proof !== "object" || Array.isArray(proof)) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_INVALID_RECEIPT");
  if (text(proof.realmId) && realmId && proof.realmId !== realmId) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
  if (assertText(proof.storeId, "storeId") !== storeId || assertText(proof.customerId, "customerId") !== customerId) {
    fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
  }
  if (kind && assertText(proof.kind, "kind") !== kind) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
  if (recordId && assertText(proof.recordId, "recordId") !== recordId) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
  if (fingerprint && assertText(proof.originalFingerprint, "originalFingerprint") !== fingerprint) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
  const rawSelections = Array.isArray(proof.selections) ? proof.selections
    : Array.isArray(proof.passes) ? proof.passes.flatMap(pass => (Array.isArray(pass?.selections) ? pass.selections : []).map(selection => ({
      ...selection,
      requestId: selection.requestId ?? proof.requestId ?? fallback?.requestId,
      requestHash: selection.requestHash ?? fallback?.requestHash,
      cleanupTargetHash: selection.cleanupTargetHash ?? proof.targetHash ?? fallback?.targetHash,
    }))) : null;
  if (!Array.isArray(rawSelections) || rawSelections.length === 0) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_INVALID_RECEIPT");
  const selections = rawSelections.map(normalizeCleanupSelection);
  for (const selection of selections) {
    if (selection.storeId !== storeId || selection.customerId !== customerId) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
  }
  return {
    ...(text(proof.realmId) ? { realmId: proof.realmId } : {}),
    storeId,
    customerId,
    kind: kind ?? proof.kind,
    recordId: recordId ?? proof.recordId,
    originalFingerprint: assertText(proof.originalFingerprint, "originalFingerprint"),
    projectionHash: assertText(proof.projectionHash, "projectionHash"),
    selections,
  };
}

export async function prepareBenefitMemoCleanupRepresentation(value, { realmId = null, storeId, customerId, kind, recordId, fingerprint } = {}) {
  if (!value || typeof value !== "object" || value.representation !== BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION) {
    return { value: clone(value), cleanup: null, originalFingerprint: await hash(value) };
  }
  const proof = normalizeCleanupProof(value.proof, { realmId, storeId, customerId, kind, recordId, fingerprint });
  const projection = clone(value.projection);
  if (await hash(projection) !== proof.projectionHash) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_INVALID_RECEIPT");
  return {
    value: projection,
    cleanup: { representation: BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION, proof },
    originalFingerprint: proof.originalFingerprint,
  };
}

// Only the replica's authenticated, durable receipt supplies cleanup/fingerprint.
// This creates a transport representation, not evidence that an unseen original
// was accepted. The receiving ledger must resolve the original itself.
export async function createBenefitMemoCleanupRepresentation(value, { cleanup, realmId, storeId, customerId, kind, recordId, fingerprint } = {}) {
  if (cleanup?.representation !== BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION
    || !["transaction", "baseline"].includes(kind) || !fingerprint || value?.id !== recordId
    || value?.storeId !== storeId || value?.customerId !== customerId) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
  const source = cleanup.proof;
  if ((source?.kind && source.kind !== kind) || (source?.recordId && source.recordId !== recordId)
    || (source?.originalFingerprint && source.originalFingerprint !== fingerprint)) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
  const checked = normalizeAreaReceiptProof(source, { realmId, storeId, customerId });
  if (!checked.selections.length) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_INVALID_RECEIPT");
  const projection = projectBenefitMemoCleanupValue(value, checked);
  const envelope = { representation: BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION, projection, proof: {
    ...checked, realmId, kind, recordId, originalFingerprint: fingerprint, projectionHash: await hash(projection),
  } };
  await prepareBenefitMemoCleanupRepresentation(envelope, { realmId, storeId, customerId, kind, recordId, fingerprint });
  return envelope;
}

function applySelections(value, selections = []) {
  function visit(input, scope = {}) {
    if (Array.isArray(input)) return input.map(item => visit(item, scope));
    if (!input || typeof input !== "object") return input;
    const here = { storeId: input.storeId ?? scope.storeId, customerId: input.customerId ?? scope.customerId };
    const output = Object.fromEntries(Object.entries(input).map(([key, child]) => [key, visit(child, here)]));
    for (const selection of selections) {
      const candidate = benefitMemoCleanupCandidate(input, selection, scope);
      const revisionMatches = candidate && (!Number.isSafeInteger(selection.revision)
        || !Object.hasOwn(candidate.record, "revision") || candidate.record.revision === selection.revision);
      if (revisionMatches) {
        let parent = output;
        for (const key of candidate.path.slice(0, -1)) parent = parent[key];
        parent[candidate.path.at(-1)] = null;
      }
      if (here.storeId !== selection.storeId || here.customerId !== selection.customerId) continue;
      const sameIntent = selection.intentId && [input.intentId, input.lastIntentId, input.requestIntentId].includes(selection.intentId);
      const sameGroup = selection.groupId && input.groupId === selection.groupId;
      const sameAccountFingerprint = input.id === selection.accountId && typeof input.requestFingerprint === "string"
        && (customerDataRequestReplayFingerprint(input.requestFingerprint) === selection.replayFingerprint
          || (selection.requestFingerprintHash && selection.requestFingerprintHash === customerDataRequestReplayFingerprint(input.requestFingerprint)));
      const sameBundleFingerprint = benefitMemoSelectionStore(selection) === BUNDLE_CUSTOMER_MEMO_STORE
        && input.bundlePurchaseId === selection.recordId && typeof input.requestFingerprint === "string"
        && customerDataRequestReplayFingerprint(input.requestFingerprint) === selection.replayFingerprint;
      if ((sameIntent || sameGroup || sameAccountFingerprint || sameBundleFingerprint) && typeof input.requestFingerprint === "string"
        && customerDataRequestReplayFingerprint(input.requestFingerprint) === selection.replayFingerprint) {
        output.requestFingerprint = customerDataRequestReplayFingerprint(input.requestFingerprint);
      }
    }
    return output;
  }
  return visit(value);
}

export function projectBenefitMemoCleanupValue(value, cleanup = null) {
  const proof = cleanup?.proof ?? cleanup;
  if (!proof?.selections) return clone(value);
  return applySelections(clone(value), proof.selections);
}

export function sameBenefitValueAfterMemoCleanup(storedValue, incomingValue, cleanup = null) {
  if (same(storedValue, incomingValue)) return true;
  if (!cleanup) return false;
  return same(storedValue, projectBenefitMemoCleanupValue(incomingValue, cleanup));
}

function normalizeAreaReceiptProof(proof = {}, { realmId = null, storeId, customerId, fallback = null } = {}) {
  if (!proof || typeof proof !== "object" || Array.isArray(proof)) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_INVALID_RECEIPT");
  if (text(proof.realmId) && realmId && proof.realmId !== realmId) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
  if (assertText(proof.storeId, "storeId") !== storeId || assertText(proof.customerId, "customerId") !== customerId) {
    fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
  }
  const rawPasses = Array.isArray(proof.passes) ? proof.passes : null;
  const rawSelections = Array.isArray(proof.selections) ? proof.selections
    : rawPasses ? rawPasses.flatMap(pass => (Array.isArray(pass?.selections) ? pass.selections : []).map(selection => ({
      ...selection,
      requestId: selection.requestId ?? proof.requestId ?? fallback?.requestId,
      requestHash: selection.requestHash ?? fallback?.requestHash,
      cleanupTargetHash: selection.cleanupTargetHash ?? proof.targetHash ?? fallback?.targetHash,
    }))) : [];
  const selections = rawSelections.map(normalizeCleanupSelection);
  for (const selection of selections) {
    if (selection.storeId !== storeId || selection.customerId !== customerId) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
  }
  return {
    ...(text(proof.realmId) ? { realmId: proof.realmId } : {}),
    storeId,
    customerId,
    selections,
    ...(rawPasses ? { passes: rawPasses.map(pass => ({
      ...(text(pass?.processedAt) ? { processedAt: pass.processedAt } : {}),
      selectionCount: Array.isArray(pass?.selections) ? pass.selections.length : 0,
    })) } : {}),
  };
}

function normalizeReceiptTargets(targets, reason = null) {
  if (!Array.isArray(targets)) return [];
  return targets.map(target => publicBenefitMemoCleanupTarget(target, reason ?? target.reason ?? null));
}

export function prepareBenefitMemoCleanupAreaReceipt({ receipt, realmId = null, storeId, customerId, request = null } = {}) {
  const normalized = request ? normalizeBenefitCustomerMemoCleanupRequest(request) : null;
  const expectedStoreId = normalized?.storeId ?? storeId;
  const expectedCustomerId = normalized?.customerId ?? customerId;
  if (!expectedStoreId || !expectedCustomerId) fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
  if (!receipt || receipt.representation !== BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION) return null;
  if (receipt.storeId !== expectedStoreId || receipt.customerId !== expectedCustomerId
    || (normalized && (receipt.requestId !== normalized.requestId || receipt.targetHash !== normalized.targetHash || receipt.requestHash !== normalized.requestHash))) {
    fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
  }
  const fallback = normalized ?? { requestId: receipt.requestId, requestHash: receipt.requestHash, targetHash: receipt.targetHash };
  const proof = normalizeAreaReceiptProof(receipt.proof, { realmId, storeId: expectedStoreId, customerId: expectedCustomerId, fallback });
  if (normalized) {
    const allowed = new Set(normalized.benefitTargets.map(target => `${target.recordId}\u0000${target.field}\u0000${target.hash}`));
    for (const selection of proof.selections) {
      if (!allowed.has(`${selection.recordId}\u0000${selection.field}\u0000${selection.targetHash}`)) {
        fail("BENEFIT_CUSTOMER_MEMO_CLEANUP_SCOPE_MISMATCH");
      }
    }
  }
  return {
    representation: BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION,
    state: receipt.state === "partial" ? "partial" : "processed",
    requestId: assertText(receipt.requestId, "requestId"),
    storeId: expectedStoreId,
    customerId: expectedCustomerId,
    targetHash: assertText(receipt.targetHash, "targetHash"),
    requestHash: assertText(receipt.requestHash, "requestHash"),
    processedTargets: normalizeReceiptTargets(receipt.processedTargets),
    pendingTargets: normalizeReceiptTargets(receipt.pendingTargets, "pending"),
    processedAt: text(receipt.processedAt) ? receipt.processedAt : null,
    projection: receipt.projection ?? null,
    proof,
  };
}

export function prepareBenefitMemoCleanupReceipt({ request, receipt, realmId = null, storeId, customerId } = {}) {
  return prepareBenefitMemoCleanupAreaReceipt({ request, receipt, realmId, storeId, customerId });
}
