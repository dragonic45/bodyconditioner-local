import { createHash } from "node:crypto";
import { canonicalizeJson } from "../../src/domain/deviceSync.js";
import { customerDataRequestReplayFingerprint } from "../../src/domain/customerDataRequestFingerprint.js";
import { customerDataRequestMemoHashPayload } from "../../src/domain/customerDataRequestLedger.js";
import { projectOtherCustomerDataRequestEdit } from "./customerDataRequestManagedProjection.js";
import {
  BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION,
  BUNDLE_CUSTOMER_MEMO_STORE,
} from "../../src/domain/benefitCustomerMemoCleanup.js";

const FIELD = "exchange.reason";
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string" && value.length > 0;
const digest = value => typeof value === "string" && /^sha256:[A-Za-z0-9_-]{43}$/.test(value);
const replayDigest = value => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
const hash = value => `sha256:${createHash("sha256").update(canonicalizeJson(value)).digest("base64url")}`;
const pending = reason => ({ state: "pending", reason });
const unaffected = reason => ({ state: "unaffected", reason });
const isTarget = (value, id) => record(value) && value.storeName === BUNDLE_CUSTOMER_MEMO_STORE
  && value.recordId === id && value.field === FIELD;

// The caller must supply the PC status response obtained through the existing
// authenticated customer-data-request exchange. These hashes bind that trusted
// response to one input; they do not authenticate a renderer-supplied response.
// The returned edit is a retained projection, never a new replay/ACK payload.
export function projectCustomerDataRequestEdit(edit, authority, localContext = {}, storedRequest = null) {
  try {
    return projectEdit(edit, authority, localContext, storedRequest);
  } catch {
    // Invalid JSON/proofs must not expose a source memo in an error or log.
    return pending("invalid_projection_input");
  }
}

function projectEdit(edit, authority, localContext, storedRequest) {
  if (!record(edit)) return pending("invalid_edit");
  if (edit.kind !== "bundle-exchange") return projectOtherCustomerDataRequestEdit(edit, authority, localContext, storedRequest);
  if (![edit.id, edit.actorId, edit.storeId, edit.database].every(text)
    || !record(edit.payload) || !Array.isArray(edit.payload.args) || !record(edit.payload.args[0])) {
    return pending("invalid_edit");
  }
  // Use the same JSON number/Unicode rules as the original immutable input.
  canonicalizeJson(edit);
  const input = edit.payload.args[0];
  if (!/^[a-zA-Z0-9-]{8,100}$/.test(input.intentId ?? "")) return pending("invalid_intent");
  if (input.reason == null) return unaffected("no_memo");
  if (typeof input.reason !== "string" || !input.reason.trim()) return pending("invalid_memo");

  const data = authority?.data, receipt = data?.receipt;
  if (authority?.ok !== true || authority.contractVersion !== 1 || !text(authority.realmId)
    || !text(authority.storeId) || !record(data) || data.contractVersion !== 1
    || data.realmId !== authority.realmId || data.storeId !== authority.storeId
    || data.status !== "known" || !text(data.requestId) || !text(data.customerId)) {
    return pending("authority_unavailable");
  }
  if (authority.storeId !== edit.storeId
    || (input.storeId != null && input.storeId !== edit.storeId)
    || (input.customerId != null && input.customerId !== data.customerId)) return unaffected("scope_mismatch");
  if (!record(receipt) || !["processed", "partial"].includes(receipt.status)
    || receipt.requestId !== data.requestId || receipt.storeId !== edit.storeId
    || receipt.customerId !== data.customerId || !digest(receipt.targetHash)) {
    return pending("request_receipt_unconfirmed");
  }

  const area = data.areaReceipts?.benefitLedger;
  if (!record(area)) return pending("benefit_receipt_missing");
  if (area.representation !== BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION
    || !["processed", "partial"].includes(area.state)
    || !Array.isArray(area.processedTargets) || !Array.isArray(area.pendingTargets)
    || !digest(area.requestHash)) return pending("benefit_receipt_unconfirmed");
  if (area.requestId !== data.requestId || area.storeId !== edit.storeId
    || area.customerId !== data.customerId || area.targetHash !== receipt.targetHash) {
    return pending("benefit_receipt_mismatch");
  }
  const proof = area.proof;
  if (!record(proof) || proof.realmId !== authority.realmId || proof.storeId !== area.storeId
    || proof.customerId !== area.customerId || proof.requestId !== area.requestId
    || proof.targetHash !== area.targetHash || !Array.isArray(proof.passes)
    || proof.passes.some(pass => !record(pass) || !Array.isArray(pass.selections))) {
    return pending("benefit_proof_mismatch");
  }

  const recordId = `BUNDLE-PURCHASE-${input.intentId}`;
  const processed = area.processedTargets.filter(target => isTarget(target, recordId));
  const selected = proof.passes.flatMap(pass => pass.selections).filter(selection => isTarget(selection, recordId));
  if (area.pendingTargets.some(target => isTarget(target, recordId))) return pending("target_not_processed");
  if (!processed.length && !selected.length) return unaffected("target_not_selected");
  if (!processed.length || processed.some(target => target.kind !== "memoField" || !digest(target.hash))
    || new Set(processed.map(target => target.hash)).size !== 1) return pending("target_not_processed");
  if (!selected.length) return pending("unknown_original");

  const targetHash = processed[0].hash;
  const fingerprint = canonicalizeJson({ ...input, actorId: edit.actorId });
  const replayFingerprint = customerDataRequestReplayFingerprint(fingerprint);
  // prepareBundleExchange stores a trimmed reason. The *complete raw input*
  // fingerprint above still binds whitespace, other fields, intent and author.
  const value = input.reason.trim();
  const valueHash = hash(value);
  for (const selection of selected) {
    if (selection.storeId !== area.storeId || selection.customerId !== area.customerId
      || selection.intentId !== input.intentId || selection.targetHash !== targetHash
      || !Number.isSafeInteger(selection.revision) || selection.revision < 0) {
      return pending("selection_mismatch");
    }
    if (!matchesFingerprint(selection, fingerprint, replayFingerprint)) return pending("unknown_original");
    if (selection.valueHash !== valueHash || targetHash !== hash(customerDataRequestMemoHashPayload(
      BUNDLE_CUSTOMER_MEMO_STORE,
      { id: recordId, revision: selection.revision, exchange: { reason: value } }, FIELD,
    ))) return pending("memo_mismatch");
  }

  const projection = structuredClone(edit);
  projection.payload.args[0].reason = null;
  return {
    state: "projected",
    projection,
    selections: [{
      requestId: area.requestId, requestHash: area.requestHash, cleanupTargetHash: area.targetHash,
      storeName: BUNDLE_CUSTOMER_MEMO_STORE, recordId, field: FIELD,
      targetHash, valueHash, replayFingerprint,
    }],
  };
}

function matchesFingerprint(selection, fingerprint, replayFingerprint) {
  const savedHash = selection.requestFingerprintHash, savedReplay = selection.replayFingerprint;
  if (savedHash == null && savedReplay == null) return false;
  if (savedHash != null && (!digest(savedHash)
    || ![hash(fingerprint), hash(replayFingerprint)].includes(savedHash))) return false;
  if (savedReplay != null && (!replayDigest(savedReplay) || savedReplay !== replayFingerprint)) return false;
  return true;
}
