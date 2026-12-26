import {
  BENEFIT_CUSTOMER_MEMO_CLEANUP_REPRESENTATION as REPRESENTATION,
  BENEFIT_CUSTOMER_MEMO_STORE as MEMO_STORE,
  BUNDLE_CUSTOMER_MEMO_STORE,
  benefitMemoCleanupCandidate,
  benefitMemoSelectionStore,
  benefitMemoCleanupReceipt,
  normalizeBenefitCustomerMemoCleanupRequest,
  publicBenefitMemoCleanupTarget,
} from "../../src/domain/benefitCustomerMemoCleanup.js";
import { customerDataRequestMemoHashPayload, customerDataRequestMemoValue } from "../../src/domain/customerDataRequestLedger.js";
import { benefitBaselineSelected } from "../../src/domain/benefitSyncReplica.js";
import { customerDataRequestReplayFingerprint } from "../../src/domain/customerDataRequestFingerprint.js";
import { BenefitLedgerError, benefitHash, benefitJson, sameBenefitValue } from "./benefitLedgerValidation.js";

const JSON_TABLES = Object.freeze([
  { table: "benefit_received", keys: ["transaction_id"], columns: ["json"] },
  { table: "benefit_decisions", keys: ["decision_seq"], columns: ["json"] },
  { table: "benefit_heads", keys: ["account_id"], columns: ["json"] },
  { table: "benefit_entries", keys: ["entry_id"], columns: ["json"] },
  { table: "benefit_baselines", keys: ["review_id"], columns: ["json", "receipt_json"] },
  { table: "benefit_baseline_entries", keys: ["entry_id"], columns: ["json"] },
  { table: "benefit_baseline_covered", keys: ["transaction_id"], columns: ["json"] },
  { table: "benefit_sources", keys: ["source_seq"], columns: ["json"] },
  { table: "benefit_changes", keys: ["kind", "record_id"], columns: ["json"] },
]);
const fail = code => { throw new BenefitLedgerError(code); };
const targetKey = target => benefitJson([target.storeName, target.recordId, target.field]);

export function createBenefitCustomerMemoCleanup({ db, realmId, storeId, authorizeCleanup, now = () => new Date(), runAtomic, authorizeUpdates }) {
  if (!db || typeof authorizeUpdates !== "function" || typeof runAtomic !== "function") fail("BENEFIT_CLEANUP_LEDGER_REQUIRED");
  function authorize(request, evidence) {
    if (typeof authorizeCleanup !== "function") fail("BENEFIT_CLEANUP_AUTHORIZER_REQUIRED");
    const expected = { realmId, storeId, customerId: request.customerId, requestId: request.requestId,
      requestHash: request.requestHash, targetHash: request.targetHash, targetCount: request.benefitTargets.length };
    const verified = authorizeCleanup({ ...expected, request: structuredClone(request) }, evidence);
    if (!verified || typeof verified.then === "function" || !sameBenefitValue(verified, expected)) fail("BENEFIT_CLEANUP_AUTHORIZATION_REQUIRED");
  }
  function status(input = {}, evidence) {
    if (input.storeId && input.storeId !== storeId) fail("BENEFIT_CLEANUP_REQUEST_REUSED");
    const row = db.prepare("SELECT * FROM benefit_customer_memo_cleanups WHERE request_id = ?").get(requiredText(input.requestId));
    if (!row) return null;
    if (row.customer_id !== requiredText(input.customerId)) fail("BENEFIT_CLEANUP_REQUEST_REUSED");
    const stored = JSON.parse(row.json);
    authorize(normalizeBenefitCustomerMemoCleanupRequest(stored.request), evidence);
    return stored.areaReceipt;
  }
  function process(input, evidence) {
    const request = normalizeBenefitCustomerMemoCleanupRequest(input);
    if (request.storeId !== storeId) fail("BENEFIT_CLEANUP_REQUEST_REUSED");
    verifyRequestHashes(request);
    authorize(request, evidence);
    return runAtomic(db, () => {
      const oldReceiptRow = db.prepare("SELECT * FROM benefit_customer_memo_cleanups WHERE request_id = ?").get(request.requestId);
      const previous = oldReceiptRow ? JSON.parse(oldReceiptRow.json) : null;
      if (previous && !sameBenefitValue(previous.request, storedRequest(request))) fail("BENEFIT_CLEANUP_REQUEST_REUSED");
      if (previous?.areaReceipt.state === "processed") { authorize(request, evidence); return previous.areaReceipt; }
      const done = new Set((previous?.areaReceipt.processedTargets ?? []).map(targetKey));
      const checked = request.benefitTargets.filter(target => !done.has(targetKey(target))).map(target => {
        const entry = target.storeName === BUNDLE_CUSTOMER_MEMO_STORE ? findPurchase(db, target.recordId, request.customerId)
          : parseRow(db.prepare("SELECT json FROM benefit_entries WHERE entry_id = ? UNION ALL SELECT json FROM benefit_baseline_entries WHERE entry_id = ?").get(target.recordId, target.recordId));
        if (!entry) return { target, reason: "not_in_ledger" };
        if (entry.customerId !== request.customerId || entry.storeId !== storeId) return { target, reason: "scope_mismatch" };
        if (customerDataRequestMemoValue(target.storeName, entry, target.field) === undefined
          || targetFieldHash(entry, target.field, target.storeName) !== target.hash) return { target, reason: "target_stale" };
        return { target, entry };
      });
      const ready = checked.filter(item => item.entry), pendingTargets = checked.filter(item => !item.entry)
        .map(item => publicBenefitMemoCleanupTarget(item.target, item.reason));
      if (previous && !ready.length && sameBenefitValue(previous.areaReceipt.pendingTargets, pendingTargets)) {
        authorize(request, evidence); return previous.areaReceipt;
      }
      const processedAt = new Date(now()).toISOString();
      const selections = ready.map(({ target, entry }) => ({ storeId, customerId: request.customerId,
        ...(target.storeName === BUNDLE_CUSTOMER_MEMO_STORE ? { storeName: target.storeName } : {}),
        recordId: entry.id, field: target.field, targetHash: target.hash, revision: entry.revision ?? 0,
        valueHash: benefitHash(customerDataRequestMemoValue(target.storeName, entry, target.field)),
        intentId: entry.intentId ?? null, groupId: entry.groupId ?? (target.storeName === BUNDLE_CUSTOMER_MEMO_STORE ? entry.id : null),
        ...(entry.accountId ? { accountId: entry.accountId } : {}),
        requestFingerprintHash: typeof entry.requestFingerprint === "string" ? benefitHash(entry.requestFingerprint) : null,
        replayFingerprint: typeof entry.requestFingerprint === "string" ? customerDataRequestReplayFingerprint(entry.requestFingerprint) : null,
        entryHash: benefitHash(entry) }));
      const updates = [];
      for (const spec of ready.length ? JSON_TABLES : []) {
        for (const row of db.prepare("SELECT * FROM " + spec.table).all()) {
          const next = { ...row }, columns = [];
          for (const column of spec.columns) {
            const original = JSON.parse(row[column]), projected = projectValue(original, selections);
            if (sameBenefitValue(original, projected.value)) continue;
            next[column] = benefitJson(projected.value);
            columns.push({ column, originalHash: benefitHash(original), projectionHash: benefitHash(projected.value),
              retainedContentHash: retainedHash(original, projected.edits), edits: projected.edits });
            if (retainedHash(projected.value, projected.edits) !== columns.at(-1).retainedContentHash) fail("BENEFIT_CLEANUP_RETAINED_CONTENT_CHANGED");
          }
          if (columns.length) updates.push({ ...spec, oldRow: { ...row }, newRow: next, proof: {
            table: spec.table, keys: Object.fromEntries(spec.keys.map(key => [key, row[key]])),
            originalFingerprint: row.fingerprint ?? null, columns } });
        }
      }
      const processedTargets = [...(previous?.areaReceipt.processedTargets ?? []), ...ready.map(item => publicBenefitMemoCleanupTarget(item.target))];
      const proof = { realmId, storeId, customerId: request.customerId, requestId: request.requestId, targetHash: request.targetHash,
        passes: [...(previous?.areaReceipt.proof.passes ?? []), { processedAt, selections, changes: updates.map(update => update.proof) }] };
      const areaReceipt = benefitMemoCleanupReceipt({ request, state: pendingTargets.length ? "partial" : "processed",
        processedTargets, pendingTargets, processedAt, proof, projection: {
          targetCount: request.benefitTargets.length, processedCount: processedTargets.length, pendingCount: pendingTargets.length,
          updatedTables: updates.reduce((counts, item) => ({ ...counts, [item.table]: (counts[item.table] ?? 0) + 1 }), {}),
        } });
      const stored = { representation: REPRESENTATION, request: storedRequest(request), areaReceipt };
      const newReceiptRow = { request_id: request.requestId, customer_id: request.customerId, target_hash: request.targetHash,
        request_hash: request.requestHash, state: areaReceipt.state, json: benefitJson(stored), created_at: processedAt };
      // Heads are already mutable derived balances. Their exact projection is
      // checked above and committed in the same transaction, without granting
      // a new ordinary UPDATE privilege to any immutable table.
      const writes = [...updates.filter(update => update.table !== "benefit_heads"),
        { table: "benefit_customer_memo_cleanups", oldRow: oldReceiptRow ? { ...oldReceiptRow } : null, newRow: newReceiptRow }];
      authorizeUpdates(writes, () => {
        for (const update of updates) {
          const names = update.proof.columns.map(item => item.column);
          db.prepare("UPDATE " + update.table + " SET " + names.map(name => name + " = ?").join(", ")
            + " WHERE " + update.keys.map(key => key + " = ?").join(" AND "))
            .run(...names.map(name => update.newRow[name]), ...update.keys.map(key => update.oldRow[key]));
        }
        if (oldReceiptRow) db.prepare("UPDATE benefit_customer_memo_cleanups SET state = ?, json = ?, created_at = ? WHERE request_id = ?")
          .run(areaReceipt.state, newReceiptRow.json, processedAt, request.requestId);
        else db.prepare("INSERT INTO benefit_customer_memo_cleanups(request_id, customer_id, target_hash, request_hash, state, json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .run(...Object.values(newReceiptRow));
        authorize(request, evidence);
      });
      return areaReceipt;
    });
  }
  // A normal benefit pull must carry cleanup evidence even when its financial
  // cursor is already current. Do not repeat SQL-row edit history on the wire.
  function list(customerId) {
    requiredText(customerId);
    return db.prepare("SELECT json FROM benefit_customer_memo_cleanups WHERE customer_id = ? ORDER BY request_id").all(customerId).map(row => {
      const receipt = JSON.parse(row.json).areaReceipt;
      const selections = receipt.proof.passes.flatMap(pass => pass.selections.map(selection => ({ ...selection,
        realmId, requestId: receipt.requestId, requestHash: receipt.requestHash, cleanupTargetHash: receipt.targetHash })));
      return { representation: REPRESENTATION, requestId: receipt.requestId, requestHash: receipt.requestHash,
        targetHash: receipt.targetHash, storeId, customerId, state: receipt.state, processedAt: receipt.processedAt,
        processedTargets: receipt.processedTargets, pendingTargets: receipt.pendingTargets,
        proof: { realmId, storeId, customerId, selections } };
    });
  }
  return { process, status, list };
}

function selectedProofs(db, customerId = null) {
  return db.prepare("SELECT json FROM benefit_customer_memo_cleanups WHERE (? IS NULL OR customer_id = ?)").all(customerId, customerId)
    .map(row => JSON.parse(row.json).areaReceipt)
    .flatMap(receipt => receipt.proof.passes.flatMap(pass => pass.selections.map(selection => ({ ...selection,
      realmId: receipt.proof.realmId, requestId: receipt.requestId, requestHash: receipt.requestHash, cleanupTargetHash: receipt.targetHash }))));
}

/** Applies only prior, durably authorized removals. No wildcard ignored fields. */
export function projectBenefitValueForCleanup(db, value, customerId = null) {
  return projectValue(value, selectedProofs(db, customerId)).value;
}
export function benefitValueMatchesCleanupProof(db, storedValue, incomingValue, customerId = null) {
  if (sameBenefitValue(storedValue, incomingValue)) return true;
  try { return sameBenefitValue(storedValue, projectBenefitValueForCleanup(db, incomingValue, customerId)); }
  catch { return false; }
}

/** Explicit wire representation: its projection never claims the original SHA. */
export function benefitCleanupRepresentation(db, value, { customerId, kind, recordId, fingerprint } = {}) {
  const selections = selectedProofs(db, customerId), projected = projectValue(value, selections);
  if (!projected.matched.length) return value;
  const used = [...new Map(projected.matched.map(item => [benefitJson([item.requestId, item.recordId, item.field]), item])).values()];
  return { representation: REPRESENTATION, projection: projected.value, proof: {
    kind, recordId, originalFingerprint: fingerprint, projectionHash: benefitHash(projected.value),
    realmId: used[0].realmId, storeId: used[0].storeId, customerId: used[0].customerId, selections: used,
  } };
}

/** Resolve a replay from a previously validated ledger row, never from a client
 * claim that a new body once had a different hash. No new original is admitted. */
export function validateBenefitCleanupReplay(db, envelope, { realmId, storeId, kind, stored, fingerprint } = {}) {
  const proof = envelope?.proof, customerId = stored?.customerId, recordId = stored?.id;
  if (!stored || envelope?.representation !== REPRESENTATION
    || Object.keys(envelope).sort().join() !== "projection,proof,representation"
    || !proof || proof.realmId !== realmId || proof.storeId !== storeId || proof.customerId !== customerId
    || proof.kind !== kind || proof.recordId !== recordId || proof.originalFingerprint !== fingerprint
    || envelope.projection?.id !== recordId || envelope.projection?.storeId !== storeId || envelope.projection?.customerId !== customerId
    || proof.projectionHash !== benefitHash(envelope.projection)
    || !Array.isArray(proof.selections) || !proof.selections.length) fail("BENEFIT_CLEANUP_REPLAY_MISMATCH");
  const registered = selectedProofs(db, customerId);
  const core = ["requestId", "requestHash", "cleanupTargetHash", "storeId", "customerId", "storeName", "recordId", "field", "targetHash"];
  const supplied = new Set();
  for (const selection of proof.selections) {
    const key = benefitJson(core.map(field => selection?.[field] ?? null));
    if (supplied.has(key) || !registered.some(candidate => core.every(field => selection?.[field] === candidate[field])
      && Object.keys(selection).every(field => Object.hasOwn(candidate, field) && sameBenefitValue(selection[field], candidate[field])))) {
      fail("BENEFIT_CLEANUP_REPLAY_MISMATCH");
    }
    supplied.add(key);
  }
  const current = benefitCleanupRepresentation(db, stored, { customerId, kind, recordId, fingerprint });
  if (current.representation !== REPRESENTATION
    || !benefitValueMatchesCleanupProof(db, current.projection, envelope.projection, customerId)) fail("BENEFIT_CLEANUP_REPLAY_MISMATCH");
  return { value: current.projection, fingerprint, json: benefitJson(current.projection) };
}

function projectValue(value, selections) {
  const edits = [], matched = [];
  function visit(input, path = [], scope = {}) {
    if (Array.isArray(input)) return input.map((item, i) => visit(item, [...path, i], scope));
    if (!input || typeof input !== "object") return input;
    const here = { storeId: input.storeId ?? scope.storeId, customerId: input.customerId ?? scope.customerId };
    const output = Object.fromEntries(Object.entries(input).map(([key, child]) => [key, visit(child, [...path, key], here)]));
    for (const item of selections) {
      const candidate = benefitMemoCleanupCandidate(input, item, scope);
      if (candidate) {
        if (candidate.value !== null && targetFieldHash(candidate.record, item.field, benefitMemoSelectionStore(item)) !== item.targetHash) fail("BENEFIT_CLEANUP_SOURCE_CHANGED");
        matched.push(item);
        if (candidate.value !== null) {
          edits.push({ path: [...path, ...candidate.path], originalHash: benefitHash(candidate.value), replacement: null });
          let parent = output;
          for (const key of candidate.path.slice(0, -1)) parent = parent[key];
          parent[candidate.path.at(-1)] = null;
        }
      }
      if (here.customerId !== item.customerId || here.storeId !== item.storeId) continue;
      const sameIntent = item.intentId && [input.intentId, input.lastIntentId, input.requestIntentId].includes(item.intentId);
      const sameGroup = item.groupId && input.groupId === item.groupId;
      // Account snapshots keep the registration fingerprint when a later use
      // changes lastIntentId. Bind that copy to the exact account and digest.
      const sameAccountFingerprint = input.id === item.accountId && typeof input.requestFingerprint === "string"
        && (benefitHash(input.requestFingerprint) === item.requestFingerprintHash || input.requestFingerprint === item.replayFingerprint);
      const sameBundleFingerprint = benefitMemoSelectionStore(item) === BUNDLE_CUSTOMER_MEMO_STORE
        && input.bundlePurchaseId === item.recordId && typeof input.requestFingerprint === "string"
        && customerDataRequestReplayFingerprint(input.requestFingerprint) === item.replayFingerprint;
      if ((sameIntent || sameGroup || sameAccountFingerprint || sameBundleFingerprint) && typeof input.requestFingerprint === "string"
        && customerDataRequestReplayFingerprint(input.requestFingerprint) === item.replayFingerprint) {
        const replacement = customerDataRequestReplayFingerprint(input.requestFingerprint);
        matched.push(item);
        if (replacement !== input.requestFingerprint) {
          output.requestFingerprint = replacement;
          if (!edits.some(edit => sameBenefitValue(edit.path, [...path, "requestFingerprint"]))) {
            edits.push({ path: [...path, "requestFingerprint"], originalHash: benefitHash(input.requestFingerprint), replacement });
          }
        }
      }
    }
    return output;
  }
  return { value: visit(value), edits, matched };
}
function retainedHash(value, edits) {
  const result = structuredClone(value);
  for (const edit of edits) {
    let parent = result;
    for (const part of edit.path.slice(0, -1)) parent = parent[part];
    parent[edit.path.at(-1)] = { removedByCustomerRequest: true };
  }
  return benefitHash(result);
}
function storedRequest({ benefitTargets: _targets, ...request }) { return request; }
function verifyRequestHashes(request) {
  if (benefitHash({ version: 1, storeId: request.storeId, customerId: request.customerId, scope: request.scope, targets: request.targets }) !== request.targetHash) fail("BENEFIT_CLEANUP_TARGET_HASH_MISMATCH");
  if (benefitHash({ version: 1, requestId: request.requestId, schema: "customer-data-request-v1", kind: request.kind,
    storeId: request.storeId, customerId: request.customerId, scope: request.scope, targetHash: request.targetHash,
    targets: request.targets, actorId: request.requestedBy.actorId, deviceId: request.deviceId }) !== request.requestHash) fail("BENEFIT_CLEANUP_REQUEST_HASH_MISMATCH");
}
function targetFieldHash(entry, field, storeName = MEMO_STORE) {
  return benefitHash(customerDataRequestMemoHashPayload(storeName, entry, field, { customerStoreId: entry.storeId }));
}
const parseRow = row => row ? JSON.parse(row.json) : null;
function findPurchase(db, id, customerId) {
  // Received-but-unapplied requests and unselected source snapshots are not
  // purchase authority. Use applied transactions or explicitly adopted sources.
  const candidates = db.prepare("SELECT DISTINCT r.json FROM benefit_received r JOIN benefit_entries e ON e.transaction_id = r.transaction_id WHERE json_extract(r.json, '$.purchase.id') = ?")
    .all(id).map(row => JSON.parse(row.json).purchase);
  for (const row of db.prepare("SELECT json FROM benefit_baselines WHERE customer_id = ?").all(customerId)) {
    candidates.push(...benefitBaselineSelected(JSON.parse(row.json)).purchases.filter(purchase => purchase.id === id));
  }
  if (candidates.some(candidate => !sameBenefitValue(candidate, candidates[0]))) fail("BENEFIT_CLEANUP_SOURCE_CHANGED");
  return candidates[0] ?? null;
}
function requiredText(value) {
  if (typeof value !== "string" || !value || value !== value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) fail("BENEFIT_CLEANUP_INVALID_REQUEST");
  return value;
}
