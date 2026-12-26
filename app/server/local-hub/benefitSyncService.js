import { createHash } from "node:crypto";
import { createBenefitLedger, BENEFIT_LEDGER_SCHEMA_VERSION } from "./benefitLedger.js";
import { createCustomerDataRequestService } from "./customerDataRequestService.js";
import { cleanupRequestFingerprint } from "../../src/domain/customerDataRequestCleanup.js";
import { isBenefitCustomerMemoTarget } from "../../src/domain/benefitCustomerMemoCleanup.js";
import { BenefitLedgerError, benefitHash, benefitJson, sameBenefitValue } from "./benefitLedgerValidation.js";
import { makeBenefitTransactionId } from "../../src/domain/benefitTransactions.js";
import { shopDateKey } from "../../src/shopDate.js";
import {
  BENEFIT_SYNC_VERSION, BENEFIT_SYNC_PATHS, BENEFIT_SYNC_REQUEST_MAX_BYTES, BENEFIT_SYNC_RESPONSE_MAX_BYTES, isBenefitSyncBody,
} from "../../src/domain/benefitSyncProtocol.js";

const STAFF = ["therapist", "director", "hq"], MANAGERS = ["director", "hq"];
const fail = code => { throw new BenefitLedgerError(code); };
const checked = result => { if (!result?.ok) fail(result?.errorCode ?? "BENEFIT_AUTHORIZATION_REQUIRED"); return result; };
const publicSource = ({ deviceBinding: _binding, ...value }) => value;
const sourceBody = source => source?.representation === "benefit-memo-projection-v1" ? source.projection : source;

/** One instance is shared by the desktop bridge and all pinned TLS listeners.
 * No authority is accepted from JSON booleans or caller-supplied authorizers.
 * Synthetic boundary remains explicit until the separate production gate.
 */
export function createBenefitSyncService({ hub, securityStore, databasePathPrefix = null, now = () => new Date() } = {}) {
  if (!hub?.realmId || hub.realmId !== securityStore?.realmId || typeof hub.getRecordHead !== "function"
    || ["verifySignedRequest", "verifyAuthGrant", "verifyAttributionGrant", "verifyOfflineAuthorEntitlement", "getDeviceAuthorizationBinding"]
      .some(name => typeof securityStore[name] !== "function")) fail("BENEFIT_AUTHORIZER_REQUIRED");
  const realmId = hub.realmId, ledgers = new Map(), contexts = new WeakSet(), cleanupContexts = new WeakSet();
  let closed = false;

  function binding(deviceId, storeId) {
    const value = securityStore.getDeviceAuthorizationBinding(deviceId);
    if (!value || value.realmId !== realmId || value.storeId !== storeId || value.status !== "active") fail("BENEFIT_DEVICE_AUTHORIZATION_REQUIRED");
    return value;
  }

  function current(context, manager = false) {
    if (!contexts.has(context)) fail("BENEFIT_AUTHORIZATION_REQUIRED");
    const { body } = context;
    const grant = checked(securityStore.verifyAuthGrant({ authGrantId: body.requestAuthGrantId, deviceId: body.deviceId,
      staffId: body.requestActorId, storeId: body.storeId, requiredRoles: manager ? MANAGERS : STAFF }));
    const device = binding(body.deviceId, body.storeId);
    if (!sameBenefitValue(device, context.deviceBinding)) fail("BENEFIT_DEVICE_AUTHORIZATION_REQUIRED");
    const head = hub.getRecordHead("customerWorkspaces", body.request.customerId), payload = head?.payload;
    if (!head || head.tombstone || payload?.synthetic !== true || payload.customerId !== body.request.customerId
      || payload.storeId !== body.storeId || payload.customer?.id !== body.request.customerId
      || payload.customer.storeId !== body.storeId || payload.customer.synthetic !== true || payload.customer.deletedAt) {
      fail("BENEFIT_CUSTOMER_NOT_READY");
    }
    return grant;
  }

  function originalAuthor(author, deviceId, storeId, createdAt, manager = false) {
    const base = { deviceId, staffId: author.id, storeId, createdAtClient: createdAt };
    const verified = checked(author.authorizationId.startsWith("offline_author_")
      ? securityStore.verifyOfflineAuthorEntitlement({ ...base, offlineAuthorizationId: author.authorizationId })
      : securityStore.verifyAttributionGrant({ ...base, authGrantId: author.authorizationId, requiredRoles: null }));
    if (verified.role !== author.role || !(manager ? MANAGERS : STAFF).includes(verified.role)) fail("ROLE_NOT_ALLOWED");
  }

  function transactionAuthors(tx) {
    originalAuthor(tx.author, tx.deviceId, tx.storeId, tx.createdAt);
    if (tx.negativeApprovalAuthor) originalAuthor(tx.negativeApprovalAuthor, tx.deviceId, tx.storeId, tx.createdAt, true);
  }

  function currentCleanup(context) {
    if (closed) fail("BENEFIT_SERVICE_CLOSED");
    if (!cleanupContexts.has(context)) fail("BENEFIT_AUTHORIZATION_REQUIRED");
    const { body } = context;
    context.assertCurrent();
    const grant = checked(securityStore.verifyAuthGrant({ authGrantId: body.requestAuthGrantId, deviceId: body.deviceId,
      staffId: body.requestActorId, storeId: body.storeId, requiredRoles: ["director"] }));
    const device = binding(body.deviceId, body.storeId);
    if (!["pc", "windows"].includes(device.platform) || !sameBenefitValue(device, context.deviceBinding)) {
      fail("BENEFIT_DEVICE_AUTHORIZATION_REQUIRED");
    }
    const head = hub.getRecordHead("customerWorkspaces", body.request.customerId), payload = head?.payload;
    if (!head || head.tombstone || payload?.synthetic !== true || payload.customerId !== body.request.customerId
      || payload.storeId !== body.storeId || payload.customer?.id !== body.request.customerId
      || payload.customer.storeId !== body.storeId || payload.customer.synthetic !== true) {
      fail("BENEFIT_CUSTOMER_NOT_READY");
    }
    if (payload.customer.deletedAt) {
      // Resume only the exact cleanup that this PC already committed. Normal
      // benefit access still requires an active customer in current().
      const receipt = hub.customerDataRequestStatus({ requestId: body.request.requestId,
        storeId: body.storeId, customerId: body.request.customerId }).receipt;
      const redaction = payload.customer.dataRequestRedaction;
      if (!receipt || receipt.status !== "processed" || payload.customer.dataRequestRedacted !== true
        || redaction?.requestId !== receipt.requestId || redaction.targetHash !== receipt.targetHash
        || (body.request.action === "process" && body.request.targetHash !== receipt.targetHash)) {
        fail("BENEFIT_CUSTOMER_NOT_READY");
      }
    }
    return grant;
  }

  function getLedger(storeId) {
    if (closed) fail("BENEFIT_SERVICE_CLOSED");
    if (!ledgers.has(storeId)) {
      // A verified store ID never becomes a path segment supplied by a client.
      const databasePath = databasePathPrefix
        ? `${databasePathPrefix}.${createHash("sha256").update(storeId).digest("hex")}.sqlite` : ":memory:";
      const ledger = createBenefitLedger({ realmId, storeId, databasePath, now,
        authorizeCleanup({ request, ...proof }, context) {
          currentCleanup(context);
          const expected = context.body.request;
          const sameRequest = expected.action === "status"
            ? request.requestId === expected.requestId && request.storeId === expected.storeId && request.customerId === expected.customerId
            : cleanupRequestFingerprint(request) === cleanupRequestFingerprint(expected);
          if (proof.realmId !== realmId || proof.storeId !== storeId || proof.customerId !== context.body.request.customerId
            || !sameRequest) {
            fail("BENEFIT_CLEANUP_REQUEST_MISMATCH");
          }
          return proof;
        },
        authorize({ transaction, ...proof }, context) {
          current(context);
          if (proof.customerId !== context.body.request.customerId || proof.deviceId !== context.body.deviceId) fail("DEVICE_SESSION_MISMATCH");
          transactionAuthors(transaction);
          return proof;
        },
        authorizeSource({ source, ...proof }, context) {
          current(context);
          if (source.deviceId !== context.body.deviceId || source.customerId !== context.body.request.customerId) fail("DEVICE_SESSION_MISMATCH");
          const deviceBinding = binding(source.deviceId, storeId);
          const kind = ["pc", "windows"].includes(deviceBinding.platform) ? "pc"
            : ["android", "foldable"].includes(deviceBinding.platform) ? "mobile" : null;
          if (source.kind !== kind) fail("BENEFIT_SOURCE_DEVICE_KIND_MISMATCH");
          return { ...proof, deviceBinding };
        },
        authorizeBaseline({ review, ...proof }, context) {
          current(context, true);
          if (review.deviceId !== context.body.deviceId || review.customerId !== context.body.request.customerId) fail("DEVICE_SESSION_MISMATCH");
          originalAuthor(review.reviewer, review.deviceId, storeId, review.createdAt, true);
          // An exact lost-ACK retry must survive a newer publication. The
          // earlier accepted review is already immutable and fully attested.
          const accepted = ledger.getBaselineReceipt(review.id);
          if (accepted?.fingerprint === proof.fingerprint) return proof;
          for (const source of review.originals.sources) {
            const stored = ledger.getLatestSource(source.deviceId, review.customerId);
            const projected = stored?.source?.representation === "benefit-memo-projection-v1" ? stored.source : null;
            const matches = projected
              ? projected.proof.originalFingerprint === stored.fingerprint && projected.proof.projectionHash === benefitHash(projected.projection)
                && projected.proof.kind === "source" && projected.proof.recordId === source.sourceId
                && projected.proof.customerId === review.customerId && projected.proof.storeId === storeId
              : Boolean(stored && sameBenefitValue(stored.source, source));
            if (!stored || stored.fingerprint !== benefitHash(source) || !matches) {
              fail("BENEFIT_SOURCE_REFRESH_REQUIRED");
            }
            if (!sameBenefitValue(stored.deviceBinding, binding(source.deviceId, storeId))) fail("BENEFIT_SOURCE_REFRESH_REQUIRED");
            // Missing legacy journals remain missing; a present journal cannot
            // bypass its original author/approval checks through a review.
            for (const tx of source.transactions) transactionAuthors(tx);
          }
          // A valid signature for one source cannot hide another already
          // published device's legacy use. Require the whole known source set
          // and check it again at commit, including newly discovered devices.
          const reviewed = proof.sourceFingerprints.map(({ kind: _kind, ...value }) => value).sort((a, b) => a.deviceId.localeCompare(b.deviceId));
          const known = ledger.getSourceManifest(review.customerId).sort((a, b) => a.deviceId.localeCompare(b.deviceId));
          if (!sameBenefitValue(reviewed, known)) fail("BENEFIT_SOURCE_SET_CHANGED");
          return proof;
        },
        authorizeResolution({ resolution, ...proof }, context) {
          current(context, resolution.version !== 2);
          if (resolution.deviceId !== context.body.deviceId || resolution.customerId !== context.body.request.customerId) fail("DEVICE_SESSION_MISMATCH");
          originalAuthor(resolution.reviewer, resolution.deviceId, storeId, resolution.createdAt, resolution.version !== 2); return proof;
        },
      });
      ledgers.set(storeId, ledger);
    }
    return ledgers.get(storeId);
  }

  function handle(action, signedRequest) {
    if (closed) fail("BENEFIT_SERVICE_CLOSED");
    const path = Object.hasOwn(BENEFIT_SYNC_PATHS, action) ? BENEFIT_SYNC_PATHS[action] : null;
    if (!path || signedRequest?.method !== "POST" || (signedRequest.path && signedRequest.path !== path)) fail("INVALID_BENEFIT_REQUEST");
    let json;
    try { json = benefitJson(signedRequest.body); } catch { fail("INVALID_BENEFIT_REQUEST"); }
    if (typeof json !== "string") fail("INVALID_BENEFIT_REQUEST");
    if (Buffer.byteLength(json) > BENEFIT_SYNC_REQUEST_MAX_BYTES) fail("BENEFIT_REQUEST_TOO_LARGE");
    const body = JSON.parse(json);
    if (!isBenefitSyncBody(action, body) || body.realmId !== realmId) fail("INVALID_BENEFIT_REQUEST");
    // Consume the nonce once, here, not again in the TLS/desktop wrappers.
    const signed = checked(securityStore.verifySignedRequest({ deviceId: signedRequest.deviceId, requestRealmId: signedRequest.requestRealmId,
      nonce: signedRequest.nonce, timestamp: signedRequest.timestamp, method: "POST", path, body,
      bodySha256: signedRequest.bodySha256, signature: signedRequest.signature }));
    if (signed.deviceId !== body.deviceId) fail("DEVICE_SESSION_MISMATCH");
    const context = { body, deviceBinding: binding(body.deviceId, body.storeId) };
    contexts.add(context);
    try {
      const managerRequired = action === "adopt" || (action === "resolve" && body.request.resolution?.version !== 2);
      current(context, managerRequired);
      const ledger = getLedger(body.storeId), request = body.request;
      let data;
      if (action === "snapshot") data = publicSource(ledger.publishSource(request.source, context));
      if (action === "sources") {
        data = ledger.listSources(request.customerId, request);
        data.items = data.items.map(item => {
          const currentBinding = securityStore.getDeviceAuthorizationBinding(sourceBody(item.source).deviceId);
          return { ...publicSource(item), authorizationCurrent: sameBenefitValue(currentBinding, item.deviceBinding) && currentBinding?.status === "active" };
        });
      }
      if (action === "adopt") data = ledger.adoptBaseline(request.review, context);
      if (action === "push") data = ledger.receive(request.transaction, context);
      if (action === "resolve") data = ledger.resolveReview(request.transaction, request.resolution, context);
      if (action === "pull") data = ledger.pull(request.customerId, request);
      const cleanupReceipts = ledger.customerDataRequestReceipts(request.customerId);
      current(context, managerRequired);
      const response = { ok: true, contractVersion: BENEFIT_SYNC_VERSION, realmId, storeId: body.storeId,
        customerId: request.customerId, syntheticDataOnly: true, realCustomerDataAllowed: false, data,
        ...(cleanupReceipts.length ? { cleanupReceipts } : {}) };
      if (Buffer.byteLength(benefitJson(response)) > BENEFIT_SYNC_RESPONSE_MAX_BYTES) fail("BENEFIT_RESPONSE_TOO_LARGE");
      return response;
    } finally { contexts.delete(context); }
  }

  // Only the signed customer-request service can create this private authority.
  // Ordinary benefit transport privileges (including HQ/mobile) cannot erase.
  async function withCleanupAuthority(request, authority, process) {
    const context = { ...authority };
    cleanupContexts.add(context);
    try {
      currentCleanup(context);
      if (process && !request.targets.some(isBenefitCustomerMemoTarget)) return null;
      const ledger = getLedger(request.storeId);
      const result = process
        ? await ledger.processCustomerDataRequest(request, context)
        : ledger.customerDataRequestStatus(request, context);
      currentCleanup(context);
      return result;
    } finally { cleanupContexts.delete(context); }
  }
  const customerRequests = createCustomerDataRequestService({ hub, securityStore, benefitCleanup: {
    process: (request, authority) => withCleanupAuthority(request, authority, true),
    status: (request, authority) => withCleanupAuthority(request, authority, false),
  } });
  const customerDataRequests = Object.freeze({ realmId, handle(signedRequest) {
    if (closed) fail("BENEFIT_SERVICE_CLOSED");
    return customerRequests.handle(signedRequest);
  }, planManagedEdit(signedRequest, edit, localContext = {}) {
    if (closed) fail("BENEFIT_SERVICE_CLOSED");
    return customerRequests.planManagedEdit(signedRequest, edit, localContext);
  }, recordNativeResult(signedRequest, inventory) {
    if (closed) fail("BENEFIT_SERVICE_CLOSED");
    return customerRequests.recordNativeResult(signedRequest, inventory);
  }, close() {} });

  // Internal read-only source for the store-PC signature service. Never receive,
  // resolve or reapply a transaction when a customer acknowledges an existing use.
  function readSignatureBasis(input) {
    if (closed) fail("BENEFIT_SERVICE_CLOSED");
    if (!input || Object.keys(input).sort().join() !== "customerId,entryIds,storeId"
      || typeof input.storeId !== "string" || !input.storeId || typeof input.customerId !== "string" || !input.customerId
      || !Array.isArray(input.entryIds) || !input.entryIds.length || input.entryIds.length > 30
      || input.entryIds.some(id => typeof id !== "string" || !id || id.length > 512)
      || new Set(input.entryIds).size !== input.entryIds.length) fail("BENEFIT_SIGNATURE_INPUT_INVALID");
    const { storeId, customerId, entryIds } = input;
    const head = hub.getRecordHead("customerWorkspaces", customerId), workspace = head?.payload;
    if (!head || head.tombstone || workspace?.customerId !== customerId
      || workspace.storeId !== storeId || workspace.customer?.id !== customerId
      || workspace.customer.storeId !== storeId || workspace.customer.deletedAt) fail("BENEFIT_CUSTOMER_NOT_READY");
    const ledger = getLedger(storeId), items = [], proof = [], ends = [], careDates = [];
    for (const entryId of entryIds) {
      const entry = ledger.getEntry(entryId);
      if (!entry || entry.customerId !== customerId || entry.storeId !== storeId
        || !["consume", "correct"].includes(entry.action) || entry.deletedAt
        || !(entry.delta < 0 || entry.usageDelta > 0)) fail("BENEFIT_SIGNATURE_USAGE_NOT_CONFIRMED");
      const account = ledger.getAccount(entry.accountId), history = ledger.getEntries(entry.accountId);
      if (!account || account.customerId !== customerId || account.registrationAccount?.storeId !== storeId
        || history.some(row => row.originalEntryId === entry.id && ["cancel", "correct"].includes(row.action))) fail("BENEFIT_SIGNATURE_USAGE_CHANGED");
      const transactionId = makeBenefitTransactionId(storeId, entry.intentId);
      const wrappedOriginal = ledger.getOriginal(transactionId), original = sourceBody(wrappedOriginal), receipt = ledger.getReceipt(transactionId);
      // A baseline-adopted entry can be confirmed before its old journal arrives.
      // Its exact stored entry and current ledger head still form the evidence.
      if (original && (original.customerId !== customerId || original.storeId !== storeId
        || receipt?.status !== "applied" || !original.entries?.some(row => row.id === entryId))) fail("BENEFIT_SIGNATURE_USAGE_NOT_CONFIRMED");
      let balanceBefore = entry.balanceBefore, balanceAfter = entry.balanceAfter;
      const projection = receipt?.projections?.find(row => row.accountId === entry.accountId);
      if (original && receipt.code !== "BASELINE_COVERED") {
        if (!projection || typeof projection.beforeValue !== "number" || !Number.isFinite(projection.beforeValue)) fail("BENEFIT_SIGNATURE_USAGE_NOT_CONFIRMED");
        let current = projection.beforeValue;
        for (const row of original.entries.filter(row => row.accountId === entry.accountId)) {
          const previous = current; current += row.delta;
          if (row.id === entryId) { balanceBefore = previous; balanceAfter = current; }
        }
        if (current !== projection.currentValue) fail("BENEFIT_SIGNATURE_USAGE_NOT_CONFIRMED");
      }
      const registered = account.registrationAccount;
      if (registered.validUntil) ends.push(registered.validUntil);
      const visit = workspace.visits?.find(row => row.id === entry.visitId && row.customerId === customerId && row.storeId === storeId && !row.deletedAt);
      const careDate = visit?.date ?? shopDateKey(entry.occurredAt ?? entry.createdAt ?? "");
      if (careDate) careDates.push(careDate);
      items.push({ entryId, accountId: entry.accountId, accountName: registered.name, benefitType: entry.benefitType,
        unit: entry.unit, programName: entry.programNameSnapshot ?? null, occurredAt: entry.occurredAt ?? entry.createdAt,
        delta: entry.delta, usageDelta: entry.usageDelta ?? 0, balanceBefore, balanceAfter });
      proof.push({ entry, account, receipt, original, historyHash: benefitHash(history), careDate });
    }
    return { storeId, customerId, entryIds: [...entryIds], items, lastManagementDate: careDates.sort().at(-1) ?? null,
      benefitEndDate: ends.sort().at(-1) ?? null, proof: { entries: proof } };
  }

  return Object.freeze({ realmId, handle, customerDataRequests, readSignatureBasis, readConfirmedUsage: readSignatureBasis,
    readSchemaVersion() {
      if (closed) fail("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE");
      // Untouched stores have no ledger. Report this executing module's format
      // without opening one; any already-open ledger must match its real meta.
      for (const ledger of ledgers.values()) {
        if (typeof ledger.readSchemaVersion !== "function" || ledger.readSchemaVersion() !== BENEFIT_LEDGER_SCHEMA_VERSION) fail("HQ_RELEASE_INSTALL_FORMATS_UNAVAILABLE");
      }
      return BENEFIT_LEDGER_SCHEMA_VERSION;
    },
    close() { if (!closed) { closed = true; for (const ledger of ledgers.values()) ledger.close(); ledgers.clear(); } } });
}
